import { createWriteStream, existsSync, mkdirSync, rmSync, statSync } from 'node:fs'
import { once } from 'node:events'
import { extname, join } from 'node:path'
import { getDb } from '../../db/connection'
import { AppError } from '../../../shared/errors'
import { IPC } from '../../../shared/ipc'
import type { DownloadDirInfo, DownloadRecord, DownloadState } from '../../../shared/podcast/types'
import { httpFetch } from '../http'
import { log } from '../logger'
import { getPaths } from '../paths'
import { getSettings } from '../settings-service'
import * as wm from '../../windows/window-manager'

const USER_AGENT = 'Catchword/0.1 (podcast client)'
const PROGRESS_INTERVAL_MS = 300
const AUDIO_EXTS = ['mp3', 'm4a', 'aac', 'ogg', 'opus', 'flac', 'wav']

interface DownloadRow {
  episode_id: string
  file_path: string
  state: string
  bytes_downloaded: number
  total_bytes: number
}

interface EpisodeAudioRow {
  id: string
  audio_url: string
}

const STATES: DownloadState[] = ['queued', 'downloading', 'paused', 'completed', 'failed', 'cancelled']

const active = new Map<string, { controller: AbortController; task: Promise<void> }>()

function toState(value: string): DownloadState {
  return STATES.includes(value as DownloadState) ? (value as DownloadState) : 'failed'
}

function mapDownload(row: DownloadRow): DownloadRecord {
  return {
    episodeId: row.episode_id,
    filePath: row.file_path,
    state: toState(row.state),
    bytesDownloaded: row.bytes_downloaded,
    totalBytes: row.total_bytes,
  }
}

function getRow(episodeId: string): DownloadRow | undefined {
  return getDb()
    .prepare('SELECT episode_id, file_path, state, bytes_downloaded, total_bytes FROM episode_downloads WHERE episode_id = ?')
    .get(episodeId) as unknown as DownloadRow | undefined
}

function upsertRow(
  episodeId: string,
  filePath: string,
  state: DownloadState,
  bytesDownloaded: number,
  totalBytes: number,
): void {
  getDb()
    .prepare(
      `INSERT INTO episode_downloads (episode_id, file_path, state, bytes_downloaded, total_bytes, updated_at)
       VALUES (?, ?, ?, ?, ?, ?)
       ON CONFLICT(episode_id) DO UPDATE SET
         file_path = excluded.file_path,
         state = excluded.state,
         bytes_downloaded = excluded.bytes_downloaded,
         total_bytes = excluded.total_bytes,
         updated_at = excluded.updated_at`,
    )
    .run(episodeId, filePath, state, bytesDownloaded, totalBytes, new Date().toISOString())
}

function emitProgress(record: DownloadRecord): void {
  wm.broadcast(IPC.podcastDownloadProgress, record)
}

export function getDownloadRecord(episodeId: string): DownloadRecord | null {
  const row = getRow(episodeId)
  return row ? mapDownload(row) : null
}

export function listDownloads(): DownloadRecord[] {
  const rows = getDb()
    .prepare('SELECT episode_id, file_path, state, bytes_downloaded, total_bytes FROM episode_downloads ORDER BY updated_at DESC')
    .all() as unknown as DownloadRow[]
  return rows.map(mapDownload)
}

/** 音频 URL 的扩展名（白名单内取小写；无法识别时用 mp3） */
export function extensionForUrl(audioUrl: string): string {
  try {
    const ext = extname(new URL(audioUrl).pathname).replace(/^\./, '').toLowerCase()
    return AUDIO_EXTS.includes(ext) ? ext : 'mp3'
  } catch {
    return 'mp3'
  }
}

/** 生效的下载目录：用户配置的绝对路径，或默认 userData/downloads（确保存在） */
export function resolveDownloadDir(): string {
  const configured = getSettings().podcast.downloadDir.trim()
  const dir = configured !== '' ? configured : join(getPaths().root, 'downloads')
  mkdirSync(dir, { recursive: true })
  return dir
}

export function getDownloadDirInfo(): DownloadDirInfo {
  const configured = getSettings().podcast.downloadDir.trim()
  const effective = configured !== '' ? configured : join(getPaths().root, 'downloads')
  return { configured, effective }
}

function parseTotalBytes(res: Response, resumeFrom: number): number {
  const range = res.headers.get('content-range')
  if (range) {
    const matched = /\/(\d+)\s*$/.exec(range)
    if (matched) return Number(matched[1])
  }
  const length = res.headers.get('content-length')
  if (length && /^\d+$/.test(length)) {
    return res.status === 206 ? resumeFrom + Number(length) : Number(length)
  }
  return 0
}

function persistAndEmit(
  episodeId: string,
  filePath: string,
  state: DownloadState,
  bytes: number,
  total: number,
): void {
  upsertRow(episodeId, filePath, state, bytes, total)
  const record = getDownloadRecord(episodeId)
  if (record) emitProgress(record)
}

async function runDownload(
  episodeId: string,
  audioUrl: string,
  filePath: string,
  existingSize: number,
  controller: AbortController,
): Promise<void> {
  let downloaded = existingSize
  let total = 0
  let lastEmit = 0
  try {
    const headers: Record<string, string> = { 'User-Agent': USER_AGENT }
    if (existingSize > 0) headers.Range = `bytes=${existingSize}-`
    const res = await httpFetch(audioUrl, {
      method: 'GET',
      redirect: 'follow',
      signal: controller.signal,
      headers,
    })
    if (res.status !== 200 && res.status !== 206) {
      throw new AppError('E_PODCAST_DOWNLOAD', `下载失败（HTTP ${res.status}）`)
    }
    const resumed = res.status === 206 && existingSize > 0
    if (!resumed) downloaded = 0
    total = parseTotalBytes(res, resumed ? existingSize : 0)

    const out = createWriteStream(filePath, { flags: resumed ? 'a' : 'w' })
    const outError = new Promise<never>((_, reject) => {
      out.on('error', reject)
    })
    outError.catch(() => {})
    try {
      if (res.body) {
        const reader = res.body.getReader()
        for (;;) {
          if (controller.signal.aborted) throw new AppError('E_PODCAST_DOWNLOAD', '已取消')
          const { done, value } = await reader.read()
          if (done) break
          if (controller.signal.aborted) throw new AppError('E_PODCAST_DOWNLOAD', '已取消')
          if (value && value.length > 0) {
            downloaded += value.length
            if (!out.write(Buffer.from(value))) await Promise.race([once(out, 'drain'), outError])
            const now = Date.now()
            if (now - lastEmit >= PROGRESS_INTERVAL_MS) {
              lastEmit = now
              persistAndEmit(episodeId, filePath, 'downloading', downloaded, total)
            }
          }
        }
      } else {
        const buffer = Buffer.from(await res.arrayBuffer())
        downloaded = buffer.length
        out.write(buffer)
      }
      out.end()
      await Promise.race([once(out, 'finish'), outError])
    } catch (err) {
      out.destroy()
      throw err
    }

    if (controller.signal.aborted) throw new AppError('E_PODCAST_DOWNLOAD', '已取消')
    const finalTotal = total > 0 ? total : downloaded
    upsertRow(episodeId, filePath, 'completed', downloaded, finalTotal)
    const record = getDownloadRecord(episodeId)
    if (record) emitProgress(record)
    wm.broadcast(IPC.podcastChanged, { reason: 'episode' })
    log.info('podcast downloaded', { episodeId, bytes: downloaded })
  } catch (err) {
    const aborted = controller.signal.aborted
    const state: DownloadState = aborted ? 'cancelled' : 'failed'
    try {
      persistAndEmit(episodeId, filePath, state, downloaded, total)
    } catch (inner) {
      log.warn('podcast download state write failed', { episodeId, err: String(inner) })
    }
    if (!aborted) log.warn('podcast download failed', { episodeId, err: String(err) })
  } finally {
    active.delete(episodeId)
  }
}

/**
 * 开始下载（后台任务，立即返回当前记录；进度走 `podcast:downloadProgress` 事件）。
 * 断点续传：已有部分文件时带 Range 续传（206 追加 / 200 覆盖）；同一单集同时只跑一个任务。
 */
export function startDownload(episodeId: string): DownloadRecord {
  const episode = getDb().prepare('SELECT id, audio_url FROM episodes WHERE id = ?').get(episodeId) as unknown as
    | EpisodeAudioRow
    | undefined
  if (!episode) throw new AppError('E_VALIDATION', '单集不存在')
  const audioUrl = episode.audio_url.trim()
  if (audioUrl === '') throw new AppError('E_VALIDATION', '这一集没有可下载的音频地址')
  const localEpisode = getDb()
    .prepare(
      `SELECT 1 AS found FROM episodes e JOIN podcasts p ON p.id = e.podcast_id
       WHERE e.id = ? AND p.feed_url LIKE 'local://%'`,
    )
    .get(episodeId) as unknown as { found: number } | undefined
  if (localEpisode) throw new AppError('E_VALIDATION', '本地导入的音频无需下载')

  const existing = getRow(episodeId)
  if (active.has(episodeId) && existing) return mapDownload(existing)
  if (existing && existing.state === 'completed' && existing.file_path !== '' && existsSync(existing.file_path)) {
    return mapDownload(existing)
  }

  const filePath = join(resolveDownloadDir(), `${episodeId}.${extensionForUrl(audioUrl)}`)
  const existingSize = existsSync(filePath) ? statSync(filePath).size : 0
  upsertRow(episodeId, filePath, 'downloading', existingSize, existing?.total_bytes ?? 0)
  const record = getDownloadRecord(episodeId)
  if (!record) throw new AppError('E_DB')
  emitProgress(record)

  const controller = new AbortController()
  const task = runDownload(episodeId, audioUrl, filePath, existingSize, controller)
  active.set(episodeId, { controller, task })
  return record
}

export function cancelDownload(episodeId: string): { cancelled: true } {
  const entry = active.get(episodeId)
  if (entry) entry.controller.abort()
  return { cancelled: true }
}

/** 删除下载：中止进行中的任务 → 删本地文件 → 删记录 */
export async function removeDownload(episodeId: string): Promise<{ removed: true }> {
  const entry = active.get(episodeId)
  if (entry) {
    entry.controller.abort()
    try {
      await entry.task
    } catch {
      // 任务内部已处理错误
    }
  }
  const row = getRow(episodeId)
  if (row && row.file_path !== '') {
    try {
      rmSync(row.file_path, { force: true })
    } catch {
      // 文件被占用时留给用户稍后清理
    }
  }
  getDb().prepare('DELETE FROM episode_downloads WHERE episode_id = ?').run(episodeId)
  wm.broadcast(IPC.podcastChanged, { reason: 'episode' })
  return { removed: true }
}

/** 本地播放用：已下载完成的单集路径，或本地导入单集（episodes.audio_url 为绝对路径）；供 catchword://media/<id> 协议使用 */
export function resolveLocalMediaPath(episodeId: string): string | null {
  const row = getRow(episodeId)
  if (row && row.state === 'completed' && row.file_path !== '') {
    return existsSync(row.file_path) ? row.file_path : null
  }
  const local = getDb()
    .prepare(
      `SELECT e.audio_url AS path FROM episodes e JOIN podcasts p ON p.id = e.podcast_id
       WHERE e.id = ? AND p.feed_url LIKE 'local://%'`,
    )
    .get(episodeId) as unknown as { path: string } | undefined
  if (!local || local.path === '') return null
  return existsSync(local.path) ? local.path : null
}
