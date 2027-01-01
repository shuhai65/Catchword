import { randomUUID } from 'node:crypto'
import { existsSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { extname, join } from 'node:path'
import { app } from 'electron'
import { AppError } from '../../../shared/errors'
import { parseAsrWav } from '../../../shared/podcast/asr-audio'
import {
  ASR_MAX_AUDIO_BYTES,
  ASR_MODEL_IDS,
  asrModelModelName,
  isAsrModelId,
} from '../../../shared/podcast/asr-models'
import { cleanAsrText, splitLongCues } from '../../../shared/podcast/transcript-parser'
import type {
  AsrAudioPayload,
  AsrDownloadProgress,
  AsrModelId,
  AsrProgress,
  AsrStatus,
  TranscriptResult,
} from '../../../shared/podcast/types'
import { getDb } from '../../db/connection'
import { httpFetch } from '../http'
import { getPaths } from '../paths'
import { getSettings, updateSettings } from '../settings-service'
import {
  asrModelDir,
  installAsrModel,
  isAsrModelInstalled,
  isAsrRuntimeReady,
  listAsrStatus,
  removeAsrModelFiles,
} from './asr-assets'
import { cancelAllAsrRuns, cancelAsrRun, runAsrSidecar } from './asr-runner'
import { resolveLocalMediaPath } from './download-service'
import { cacheLocalAsrTranscript } from './transcript-service'

const AUDIO_FETCH_TIMEOUT_MS = 5 * 60_000
const USER_AGENT = 'Catchword/0.1 (podcast client)'
const downloading = new Set<AsrModelId>()

const MIME_BY_EXT: Record<string, string> = {
  '.mp3': 'audio/mpeg',
  '.m4a': 'audio/mp4',
  '.aac': 'audio/aac',
  '.ogg': 'audio/ogg',
  '.opus': 'audio/ogg',
  '.flac': 'audio/flac',
  '.wav': 'audio/wav',
  '.webm': 'audio/webm',
}

interface EpisodeAudioRow {
  id: string
  audio_url: string
}

function activeModel(): string {
  return getSettings().podcast.asrModel
}

function status(): AsrStatus {
  return listAsrStatus(activeModel(), downloading)
}

export function getAsrStatus(): AsrStatus {
  return status()
}

export async function downloadAsrModel(
  model: AsrModelId,
  onProgress?: (progress: AsrDownloadProgress) => void,
): Promise<AsrStatus> {
  if (!downloadable(model)) throw new AppError('E_VALIDATION', '本机 ASR 模型无效')
  if (downloading.has(model)) return status()
  if (downloading.size > 0) throw new AppError('E_PODCAST_ASR', '已有模型正在下载，请等待完成')
  downloading.add(model)
  let last: AsrDownloadProgress | null = null
  let lastEmitAt = 0
  const report = (progress: AsrDownloadProgress): void => {
    last = progress
    if (!onProgress) return
    const now = Date.now()
    if (progress.percent !== 100 && now - lastEmitAt < 120) return
    lastEmitAt = now
    onProgress(progress)
  }
  try {
    await installAsrModel(model, (progress) => report({ model, ...progress }))
    updateSettings({ podcast: { asrModel: model } })
    if (last) report({ ...(last as AsrDownloadProgress), percent: 100 })
  } finally {
    downloading.delete(model)
  }
  return status()
}

/** 切换到已下载完成的本机 ASR 模型（不触发下载）；未安装时返回业务错误 */
export function selectAsrModel(model: AsrModelId): AsrStatus {
  if (!downloadable(model)) throw new AppError('E_VALIDATION', '本机 ASR 模型无效')
  if (downloading.has(model)) throw new AppError('E_PODCAST_ASR', '模型正在下载，完成后再切换')
  if (!isAsrRuntimeReady() || !isAsrModelInstalled(model)) {
    throw new AppError('E_PODCAST_ASR', `本机 ASR 模型 ${model}.en 尚未下载，请先下载`)
  }
  updateSettings({ podcast: { asrModel: model } })
  return status()
}

export function removeAsrModel(model: AsrModelId): AsrStatus {
  if (!downloadable(model)) throw new AppError('E_VALIDATION', '本机 ASR 模型无效')
  if (downloading.size > 0) throw new AppError('E_PODCAST_ASR', '模型正在下载，完成后再删除')
  cancelAllAsrRuns()
  removeAsrModelFiles(model)
  if (activeModel() === model) {
    const next = ASR_MODEL_IDS.find((item) => isAsrModelInstalled(item)) ?? ''
    updateSettings({ podcast: { asrModel: next } })
  }
  return status()
}

function downloadable(value: unknown): value is AsrModelId {
  return isAsrModelId(value)
}

function mimeForExt(ext: string): string {
  return MIME_BY_EXT[ext.toLowerCase()] ?? 'audio/mpeg'
}

function extForRemoteAudio(audioUrl: string): string {
  try {
    const ext = extname(new URL(audioUrl).pathname).toLowerCase()
    return MIME_BY_EXT[ext] !== undefined ? ext : '.mp3'
  } catch {
    return '.mp3'
  }
}

function getEpisodeAudio(episodeId: string): EpisodeAudioRow {
  const row = getDb()
    .prepare('SELECT id, audio_url FROM episodes WHERE id = ?')
    .get(episodeId) as unknown as EpisodeAudioRow | undefined
  if (!row) throw new AppError('E_VALIDATION', '单集不存在')
  return row
}

/** 取本机 ASR 所需音频字节：本地已下载文件优先，远程请求在主进程走 net.fetch */
export async function loadAsrAudio(episodeId: string): Promise<AsrAudioPayload> {
  const episode = getEpisodeAudio(episodeId)
  const local = resolveLocalMediaPath(episodeId)
  if (local !== null && existsSync(local)) {
    const size = statSync(local).size
    if (size > ASR_MAX_AUDIO_BYTES)
      throw new AppError('E_PODCAST_ASR', '音频超过 600MB，暂不支持本机识别')
    const ext = extname(local).toLowerCase() || '.mp3'
    return {
      bytes: new Uint8Array(readFileSync(local)),
      filename: `${episode.id}${ext}`,
      mime: mimeForExt(ext),
    }
  }

  const audioUrl = episode.audio_url.trim()
  if (audioUrl === '') throw new AppError('E_VALIDATION', '这一集没有音频地址，无法识别')
  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), AUDIO_FETCH_TIMEOUT_MS)
  let response: Response
  try {
    response = await httpFetch(audioUrl, {
      signal: controller.signal,
      redirect: 'follow',
      headers: { 'User-Agent': USER_AGENT },
    })
  } catch {
    if (controller.signal.aborted) throw new AppError('E_PODCAST_ASR', '下载音频超时，请稍后重试')
    throw new AppError('E_LLM_NETWORK')
  } finally {
    clearTimeout(timer)
  }
  if (!response.ok) throw new AppError('E_PODCAST_ASR', `音频下载失败（HTTP ${response.status}）`)
  const length = Number(response.headers.get('content-length') ?? '0')
  if (Number.isFinite(length) && length > ASR_MAX_AUDIO_BYTES) {
    throw new AppError('E_PODCAST_ASR', '音频超过 600MB，暂不支持本机识别')
  }
  const bytes = new Uint8Array(await response.arrayBuffer())
  if (bytes.byteLength > ASR_MAX_AUDIO_BYTES) {
    throw new AppError('E_PODCAST_ASR', '音频超过 600MB，暂不支持本机识别')
  }
  const ext = extForRemoteAudio(audioUrl)
  return { bytes, filename: `${episode.id}${ext}`, mime: mimeForExt(ext) }
}

function sidecarPath(): string {
  return app.isPackaged
    ? join(process.resourcesPath, 'asr-sidecar', 'main.js')
    : join(app.getAppPath(), 'native', 'asr-sidecar', 'main.js')
}

function normalizeLocalCues(cues: TranscriptResult['cues']): TranscriptResult['cues'] {
  return splitLongCues(
    cues
      .map((cue) => ({
        startMs: Math.max(0, Math.round(cue.startMs)),
        endMs: Math.max(0, Math.round(cue.endMs)),
        text: cleanAsrText(cue.text),
      }))
      .filter((cue) => cue.text !== '' && cue.endMs > cue.startMs),
    12_000,
  )
}

/**
 * 本机 Whisper 识别（T-901）：校验 WAV → 写受控临时文件 → Node 22 sidecar → 清洗/切句 → 缓存字幕。
 * 渲染层只传 WAV 字节，不能指定任意文件路径。
 */
export async function runLocalAsr(
  episodeId: string,
  wav: Uint8Array,
  onProgress: (progress: AsrProgress) => void,
): Promise<TranscriptResult> {
  getEpisodeAudio(episodeId)
  const model = activeModel()
  if (!isAsrModelId(model)) {
    throw new AppError('E_PODCAST_ASR', '请先在「设置 → 播客 → 本机 Whisper」下载模型')
  }
  if (!isAsrRuntimeReady() || !isAsrModelInstalled(model)) {
    throw new AppError('E_PODCAST_ASR', '本机 ASR 运行时或模型未安装完整，请到设置重新下载')
  }
  if (!parseAsrWav(wav)) {
    throw new AppError('E_VALIDATION', '音频必须是 16kHz 单声道 16bit WAV')
  }
  if (!existsSync(asrModelDir(model))) {
    throw new AppError('E_PODCAST_ASR', '本机 ASR 模型缺失，请到设置重新下载')
  }

  const tmpPath = join(getPaths().tmp, `asr-${episodeId}-${randomUUID()}.wav`)
  writeFileSync(tmpPath, wav)
  try {
    const rawCues = await runAsrSidecar({
      episodeId,
      wavPath: tmpPath,
      model,
      sidecarPath: sidecarPath(),
      onProgress,
    })
    const cues = normalizeLocalCues(rawCues)
    if (cues.length === 0) throw new AppError('E_PODCAST_ASR', '本机识别没有识别出内容')
    return cacheLocalAsrTranscript(episodeId, asrModelModelName(model), cues)
  } finally {
    rmSync(tmpPath, { force: true, maxRetries: 10, retryDelay: 150 })
  }
}

export function cancelLocalAsr(episodeId: string): { cancelled: boolean } {
  return { cancelled: cancelAsrRun(episodeId) }
}
