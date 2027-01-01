import { existsSync, readdirSync, readFileSync, statSync, type Dirent } from 'node:fs'
import { basename, dirname, extname, join, resolve } from 'node:path'
import { getDb } from '../../db/connection'
import { AppError } from '../../../shared/errors'
import { sha1Hex } from '../../../shared/podcast/hash'
import { parseTranscript } from '../../../shared/podcast/transcript-parser'
import type {
  Cue,
  LocalImportPodcastSummary,
  LocalImportSummary,
} from '../../../shared/podcast/types'
import { log } from '../logger'

/**
 * 本地音频导入（见 docs/01-product.md §8.3.2 / docs/04-contracts.md §10.3）：
 * 把本地文件夹 / 选中的音频文件导入为「本地节目」（podcasts.feed_url = `local://<目录>`，接口层 source='local'），
 * 每个音频文件对应一集（episodes.audio_url = 绝对路径，播放走 catchword://media/<episodeId>）；
 * 同目录同名（或同前缀）的 .lrc / .srt / .vtt / .json 字幕解析后直接写入 episode_transcripts 缓存。
 */

const AUDIO_EXTS = new Set(['mp3', 'm4a', 'aac', 'ogg', 'opus', 'flac', 'wav'])
const SUBTITLE_EXTS = new Set(['lrc', 'srt', 'vtt', 'json'])
const SUBTITLE_PRIORITY: Record<string, number> = { lrc: 0, srt: 1, vtt: 2, json: 3 }
const MAX_SCAN_FILES = 5000

export const LOCAL_FEED_PREFIX = 'local://'

export function isLocalFeedUrl(feedUrl: string): boolean {
  return feedUrl.startsWith(LOCAL_FEED_PREFIX)
}

function extOf(file: string): string {
  return extname(file).replace(/^\./, '').toLowerCase()
}

function scanPaths(
  paths: string[],
  audio: Set<string>,
  subtitles: Set<string>,
): void {
  let visited = 0
  const visit = (target: string): void => {
    if (visited >= MAX_SCAN_FILES) return
    let stat
    try {
      stat = statSync(target)
    } catch {
      return
    }
    if (stat.isDirectory()) {
      let entries: Dirent[]
      try {
        entries = readdirSync(target, { withFileTypes: true })
      } catch {
        return
      }
      for (const entry of entries) {
        if (entry.isSymbolicLink()) continue
        visit(join(target, entry.name))
      }
      return
    }
    if (!stat.isFile()) return
    visited += 1
    const ext = extOf(target)
    if (AUDIO_EXTS.has(ext)) audio.add(resolve(target))
    else if (SUBTITLE_EXTS.has(ext)) subtitles.add(resolve(target))
  }
  for (const item of paths) visit(resolve(item))
}

function findSubtitle(audioFile: string, subtitles: string[]): string | null {
  const dir = dirname(audioFile).toLowerCase()
  const base = basename(audioFile, extname(audioFile)).toLowerCase()
  let best: { file: string; score: number } | null = null
  for (const sub of subtitles) {
    if (dirname(sub).toLowerCase() !== dir) continue
    const ext = extOf(sub)
    const subBase = basename(sub, extname(sub)).toLowerCase()
    let matchScore: number
    if (subBase === base) matchScore = 0
    else if (subBase.startsWith(`${base}.`) || subBase.startsWith(`${base}_`)) matchScore = 10
    else continue
    const score = matchScore + (SUBTITLE_PRIORITY[ext] ?? 9)
    if (!best || score < best.score) best = { file: sub, score }
  }
  return best?.file ?? null
}

/** 本地单集标题：去掉文件名开头的序号（如 `01－A Puma at Large` → `A Puma at Large`） */
export function localEpisodeTitle(file: string): string {
  const base = basename(file, extname(file)).trim()
  const cleaned = base.replace(/^\s*\d+\s*[-－–—_.、．:：]\s*/, '').trim()
  return cleaned !== '' ? cleaned : base
}

function localPodcastTitle(dir: string): string {
  const name = basename(dir).trim()
  return name !== '' ? name : '本地音频'
}

function parseSubtitleFile(file: string): { format: string; cues: Cue[] } {
  const format = extOf(file)
  try {
    const raw = readFileSync(file, 'utf8')
    const cues = parseTranscript(raw)
    return cues.length > 0 ? { format, cues } : { format: '', cues: [] }
  } catch {
    return { format: '', cues: [] }
  }
}

function importDirectory(
  dir: string,
  audioFiles: string[],
  subtitleFiles: string[],
): LocalImportPodcastSummary {
  const db = getDb()
  const feedUrl = `${LOCAL_FEED_PREFIX}${dir.replace(/\\/g, '/')}`
  const title = localPodcastTitle(dir)
  const now = new Date().toISOString()
  let podcastId: string
  let episodes = 0
  let withTranscript = 0

  db.exec('BEGIN')
  try {
    const existing = db.prepare('SELECT id FROM podcasts WHERE feed_url = ?').get(feedUrl) as unknown as
      | { id: string }
      | undefined
    if (existing) {
      podcastId = existing.id
      db.prepare(
        `UPDATE podcasts SET title = ?, author = ?, description = ?, site_url = ?, language = ?,
           source = 'rss', last_fetched_at = ? WHERE id = ?`,
      ).run(title, '本地文件', `本地文件夹：${dir}`, dir, 'en', now, podcastId)
    } else {
      podcastId = sha1Hex(feedUrl).slice(0, 16)
      const order = db
        .prepare('SELECT COALESCE(MAX(sort_order), -1) + 1 AS next FROM podcasts')
        .get() as unknown as { next: number }
      db.prepare(
        `INSERT INTO podcasts (id, feed_url, title, author, description, artwork_url, site_url, language,
           source, etag, last_modified, last_fetched_at, subscribed_at, sort_order)
         VALUES (?, ?, ?, ?, ?, '', ?, 'en', 'rss', '', '', ?, ?, ?)`,
      ).run(podcastId, feedUrl, title, '本地文件', `本地文件夹：${dir}`, dir, now, now, order.next)
    }

    const episodeStmt = db.prepare(
      `INSERT INTO episodes (id, podcast_id, guid, title, description, audio_url, page_url, artwork_url,
         duration_sec, published_at, transcript_url, transcript_type)
       VALUES (?, ?, ?, ?, '', ?, '', '', ?, '', '', ?)
       ON CONFLICT(id) DO UPDATE SET
         podcast_id = excluded.podcast_id,
         guid = excluded.guid,
         title = excluded.title,
         description = excluded.description,
         audio_url = excluded.audio_url,
         page_url = excluded.page_url,
         artwork_url = excluded.artwork_url,
         duration_sec = excluded.duration_sec,
         published_at = excluded.published_at,
         transcript_url = excluded.transcript_url,
         transcript_type = excluded.transcript_type`,
    )
    const transcriptStmt = db.prepare(
      `INSERT INTO episode_transcripts (episode_id, source, format, cues_json, model, created_at)
       VALUES (?, 'feed', ?, ?, '', ?)
       ON CONFLICT(episode_id) DO UPDATE SET
         source = 'feed',
         format = excluded.format,
         cues_json = excluded.cues_json,
         model = '',
         created_at = excluded.created_at`,
    )

    for (const audio of audioFiles) {
      const subtitle = findSubtitle(audio, subtitleFiles)
      const parsed = subtitle ? parseSubtitleFile(subtitle) : { format: '', cues: [] }
      const episodeId = sha1Hex(`local:${audio}`).slice(0, 16)
      const durationSec =
        parsed.cues.length > 0 ? Math.max(1, Math.round(parsed.cues[parsed.cues.length - 1].endMs / 1000)) : 0
      episodeStmt.run(
        episodeId,
        podcastId,
        basename(audio),
        localEpisodeTitle(audio),
        audio,
        durationSec,
        parsed.format,
      )
      if (parsed.cues.length > 0) {
        transcriptStmt.run(episodeId, parsed.format, JSON.stringify(parsed.cues), now)
        withTranscript += 1
      }
      episodes += 1
    }
    db.exec('COMMIT')
  } catch (err) {
    db.exec('ROLLBACK')
    if (err instanceof AppError) throw err
    log.error('local import failed', { dir, err: String(err) })
    throw new AppError('E_DB')
  }
  return { podcastId, title, episodes, withTranscript }
}

/** 导入一组本地路径（文件或文件夹）：按所在目录归为一个本地节目，返回导入摘要 */
export function importLocalPaths(paths: string[]): LocalImportSummary {
  const audioSet = new Set<string>()
  const subtitleSet = new Set<string>()
  scanPaths(paths, audioSet, subtitleSet)
  if (audioSet.size === 0) {
    throw new AppError(
      'E_VALIDATION',
      '没有找到可导入的音频文件（支持 mp3 / m4a / aac / ogg / opus / flac / wav）',
    )
  }

  // 按目录分组（顺序稳定：先按目录名，再按文件名排序）
  const byDir = new Map<string, string[]>()
  for (const audio of [...audioSet].sort((a, b) => a.localeCompare(b, 'en'))) {
    const dir = dirname(audio)
    const list = byDir.get(dir) ?? []
    list.push(audio)
    byDir.set(dir, list)
  }

  // 只选了音频文件时，也自动配对同目录下的同名字幕文件
  for (const dir of byDir.keys()) {
    try {
      for (const name of readdirSync(dir)) {
        const full = join(dir, name)
        if (existsSync(full) && SUBTITLE_EXTS.has(extOf(name))) subtitleSet.add(resolve(full))
      }
    } catch {
      // 目录不可读时忽略字幕配对
    }
  }

  const subtitles = [...subtitleSet].sort((a, b) => a.localeCompare(b, 'en'))
  const podcasts: LocalImportPodcastSummary[] = []
  for (const [dir, files] of byDir) {
    podcasts.push(importDirectory(dir, files, subtitles))
  }
  const summary: LocalImportSummary = {
    podcasts,
    totalEpisodes: podcasts.reduce((sum, item) => sum + item.episodes, 0),
    totalWithTranscript: podcasts.reduce((sum, item) => sum + item.withTranscript, 0),
  }
  log.info('local podcast imported', {
    podcasts: podcasts.length,
    episodes: summary.totalEpisodes,
    withTranscript: summary.totalWithTranscript,
  })
  return summary
}
