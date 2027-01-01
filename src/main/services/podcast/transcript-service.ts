import { existsSync, readFileSync } from 'node:fs'
import { extname } from 'node:path'
import { getDb } from '../../db/connection'
import { AppError } from '../../../shared/errors'
import {
  parseTranscript,
  parseTranscriptionResponse,
} from '../../../shared/podcast/transcript-parser'
import type { Cue, TranscriptResult, TranscriptSource } from '../../../shared/podcast/types'
import { httpFetch } from '../http'
import { log } from '../logger'
import { getCloudAsrRuntime, getSettings } from '../settings-service'
import { isLocalBaseUrl } from '../../../shared/endpoint'
import { resolveLocalMediaPath } from './download-service'

const USER_AGENT = 'Catchword/0.1 (podcast client)'
const FETCH_TIMEOUT_MS = 20_000
const AUDIO_FETCH_TIMEOUT_MS = 60_000
const TRANSCRIBE_TIMEOUT_MS = 120_000
const MAX_AUDIO_BYTES = 30 * 1024 * 1024

interface EpisodeRow {
  id: string
  audio_url: string
  transcript_url: string
  transcript_type: string
  duration_sec: number
}

interface TranscriptRow {
  source: string
  format: string
  cues_json: string
  model: string
}

interface AudioPayload {
  bytes: Buffer
  filename: string
  mime: string
}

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

const EMPTY_RESULT: TranscriptResult = { cues: [], source: null, format: '', model: '' }

function getEpisode(episodeId: string): EpisodeRow {
  const row = getDb()
    .prepare(
      'SELECT id, audio_url, transcript_url, transcript_type, duration_sec FROM episodes WHERE id = ?',
    )
    .get(episodeId) as unknown as EpisodeRow | undefined
  if (!row) throw new AppError('E_VALIDATION', '单集不存在')
  return row
}

/** WAV（RIFF）时长解析（秒）；非 WAV 或无法解析返回 0 */
function probeWavDuration(bytes: Buffer): number {
  if (bytes.length < 44) return 0
  if (bytes.toString('ascii', 0, 4) !== 'RIFF' || bytes.toString('ascii', 8, 12) !== 'WAVE')
    return 0
  const byteRate = bytes.readUInt32LE(28)
  if (byteRate <= 0) return 0
  let offset = 12
  while (offset + 8 <= bytes.length) {
    const id = bytes.toString('ascii', offset, offset + 4)
    const size = bytes.readUInt32LE(offset + 4)
    if (id === 'data') return size / byteRate
    offset += 8 + size + (size % 2)
  }
  return 0
}

function readCached(episodeId: string): TranscriptResult | null {
  const row = getDb()
    .prepare(
      'SELECT source, format, cues_json, model FROM episode_transcripts WHERE episode_id = ?',
    )
    .get(episodeId) as unknown as TranscriptRow | undefined
  if (!row) return null
  try {
    const cues = JSON.parse(row.cues_json) as Cue[]
    if (!Array.isArray(cues)) return null
    return { cues, source: row.source as TranscriptSource, format: row.format, model: row.model }
  } catch {
    return null
  }
}

function saveTranscript(
  episodeId: string,
  source: TranscriptSource,
  format: string,
  cues: Cue[],
  model: string,
): void {
  getDb()
    .prepare(
      `INSERT INTO episode_transcripts (episode_id, source, format, cues_json, model, created_at)
       VALUES (?, ?, ?, ?, ?, ?)
       ON CONFLICT(episode_id) DO UPDATE SET
         source = excluded.source,
         format = excluded.format,
         cues_json = excluded.cues_json,
         model = excluded.model,
         created_at = excluded.created_at`,
    )
    .run(episodeId, source, format, JSON.stringify(cues), model, new Date().toISOString())
}

/** 本机 ASR 完成后写统一字幕缓存（source='asr'、format='local'） */
export function cacheLocalAsrTranscript(
  episodeId: string,
  model: string,
  cues: Cue[],
): TranscriptResult {
  getEpisode(episodeId)
  saveTranscript(episodeId, 'asr', 'local', cues, model)
  log.info('local transcript cached', { episodeId, cues: cues.length, model })
  return { cues, source: 'asr', format: 'local', model }
}

function detectFormat(raw: string): string {
  const text = raw.trimStart()
  if (text.includes('-->')) return /^WEBVTT/i.test(text) ? 'vtt' : 'srt'
  if (/^\[\d{1,3}:\d{2}(?:[.:]\d{1,3})?\]/m.test(text)) return 'lrc'
  if (text.startsWith('{') || text.startsWith('[')) return 'json'
  return ''
}

async function fetchWithTimeout(
  url: string,
  init: RequestInit,
  timeoutMs: number,
): Promise<Response> {
  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), timeoutMs)
  try {
    return await httpFetch(url, { ...init, signal: controller.signal })
  } finally {
    clearTimeout(timer)
  }
}

/**
 * 获取单集字幕（`podcast:transcriptGet`，见 docs/04-contracts.md §10.4）：
 * 命中 `episode_transcripts` 缓存直接返回；否则抓取官方字幕（`podcast:transcript` URL）→ 解析 → 缓存；
 * 无字幕地址 / 抓取失败 / 解析为空都返回空结果（不抛错，由 UI 引导「AI 识别字幕」）。
 */
export async function getTranscript(episodeId: string): Promise<TranscriptResult> {
  const episode = getEpisode(episodeId)
  const cached = readCached(episodeId)
  if (cached) return cached

  const url = episode.transcript_url.trim()
  if (url === '') return { ...EMPTY_RESULT }

  try {
    const res = await fetchWithTimeout(
      url,
      {
        method: 'GET',
        redirect: 'follow',
        headers: {
          'User-Agent': USER_AGENT,
          Accept: 'text/vtt, application/srt, application/json, text/plain, */*',
        },
      },
      FETCH_TIMEOUT_MS,
    )
    if (!res.ok) {
      log.warn('transcript fetch failed', { episodeId, status: res.status })
      return { ...EMPTY_RESULT }
    }
    const raw = await res.text()
    const cues = parseTranscript(raw)
    if (cues.length === 0) {
      log.warn('transcript empty or unsupported', { episodeId, format: episode.transcript_type })
      return { ...EMPTY_RESULT }
    }
    const format = detectFormat(raw)
    saveTranscript(episodeId, 'feed', format, cues, '')
    log.info('transcript cached', { episodeId, cues: cues.length, format })
    return { cues, source: 'feed', format, model: '' }
  } catch (err) {
    log.warn('transcript fetch error', { episodeId, err: String(err) })
    return { ...EMPTY_RESULT }
  }
}

function extForAudio(audioUrl: string): string {
  try {
    const ext = extname(new URL(audioUrl).pathname).toLowerCase()
    return ext !== '' && MIME_BY_EXT[ext] !== undefined ? ext : '.mp3'
  } catch {
    return '.mp3'
  }
}

function mimeForExt(ext: string): string {
  return MIME_BY_EXT[ext.toLowerCase()] ?? 'audio/mpeg'
}

async function loadEpisodeAudio(episode: EpisodeRow): Promise<AudioPayload> {
  const local = resolveLocalMediaPath(episode.id)
  if (local !== null && existsSync(local)) {
    const bytes = readFileSync(local)
    if (bytes.length > MAX_AUDIO_BYTES) {
      throw new AppError('E_PODCAST_TRANSCRIPT', '音频超过 30MB，暂不支持云端转写，可改用本机识别')
    }
    const ext = extname(local).toLowerCase() || '.mp3'
    return { bytes, filename: `${episode.id}${ext}`, mime: mimeForExt(ext) }
  }

  const audioUrl = episode.audio_url.trim()
  if (audioUrl === '') throw new AppError('E_VALIDATION', '这一集没有音频地址，无法识别')

  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), AUDIO_FETCH_TIMEOUT_MS)
  let res: Response
  try {
    res = await httpFetch(audioUrl, {
      method: 'GET',
      redirect: 'follow',
      signal: controller.signal,
      headers: { 'User-Agent': USER_AGENT },
    })
  } catch {
    if (controller.signal.aborted) throw new AppError('E_LLM_TIMEOUT', '下载音频超时，请稍后重试')
    throw new AppError('E_LLM_NETWORK')
  } finally {
    clearTimeout(timer)
  }
  if (!res.ok) throw new AppError('E_FEED_NETWORK', `音频下载失败（HTTP ${res.status}）`)
  const lengthHeader = res.headers.get('content-length')
  if (lengthHeader !== null && Number(lengthHeader) > MAX_AUDIO_BYTES) {
    throw new AppError('E_PODCAST_TRANSCRIPT', '音频超过 30MB，暂不支持云端转写，可改用本机识别')
  }
  const bytes = Buffer.from(await res.arrayBuffer())
  if (bytes.length > MAX_AUDIO_BYTES) {
    throw new AppError('E_PODCAST_TRANSCRIPT', '音频超过 30MB，暂不支持云端转写，可改用本机识别')
  }
  const ext = extForAudio(audioUrl)
  return { bytes, filename: `${episode.id}${ext}`, mime: mimeForExt(ext) }
}

interface TranscribeResponse {
  ok: boolean
  status: number
  body: string
}

async function requestTranscription(
  baseUrl: string,
  apiKey: string,
  model: string,
  audio: AudioPayload,
  responseFormat: 'verbose_json' | 'srt',
): Promise<TranscribeResponse> {
  const form = new FormData()
  form.append('file', new Blob([new Uint8Array(audio.bytes)], { type: audio.mime }), audio.filename)
  form.append('model', model)
  form.append('response_format', responseFormat)
  form.append('language', 'en')

  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), TRANSCRIBE_TIMEOUT_MS)
  try {
    const headers: Record<string, string> = { 'User-Agent': USER_AGENT }
    if (apiKey !== '') headers['Authorization'] = `Bearer ${apiKey}`
    const res = await httpFetch(`${baseUrl}/audio/transcriptions`, {
      method: 'POST',
      headers,
      body: form,
      signal: controller.signal,
    })
    const body = await res.text()
    return { ok: res.ok, status: res.status, body }
  } catch {
    if (controller.signal.aborted) throw new AppError('E_LLM_TIMEOUT', '语音转写超时，请稍后重试')
    throw new AppError('E_LLM_NETWORK')
  } finally {
    clearTimeout(timer)
  }
}

function mapHttpError(status: number, body: string): AppError {
  if (status === 401 || status === 403) {
    return new AppError('E_LLM_HTTP', `API Key 无效（HTTP ${status}），请检查设置`, status)
  }
  if (status === 404) {
    return new AppError('E_LLM_HTTP', '服务商不支持语音转写或模型名不对（HTTP 404）', status)
  }
  if (status === 429) return new AppError('E_LLM_HTTP', '请求被限流（HTTP 429），稍后再试', status)
  if (status >= 500)
    return new AppError('E_LLM_HTTP', `服务商出错（HTTP ${status}），稍后再试`, status)
  return new AppError('E_LLM_HTTP', `语音转写失败（HTTP ${status}）：${body.slice(0, 120)}`, status)
}

/**
 * 云端 AI 字幕识别（`podcast:transcribeStart`，无官方字幕时的兜底，见 docs/02 D65 / 04 §10.4.1）：
 * 使用 `podcast.cloudAsrProvider` 指定的服务商（默认 follow 复用当前 AI 服务商；也可选 OpenAI / Groq /
 * 硅基流动 / 自定义并单独保存 API Key）；`POST {baseUrl}/audio/transcriptions`（multipart，model = cloudAsrModel）；
 * 仅在用户主动触发时调用，会把音频上传到该服务商；结果写 `episode_transcripts`（source='asr'、format='cloud'）。
 */
export async function transcribeEpisode(episodeId: string): Promise<TranscriptResult> {
  const episode = getEpisode(episodeId)
  const runtime = getCloudAsrRuntime()
  const baseUrl = runtime.baseUrl
  if (baseUrl === '') {
    throw new AppError(
      'E_VALIDATION',
      runtime.provider === 'follow'
        ? '请先在设置里配置 AI 服务商'
        : '请先在「设置 → 播客 → 云端语音转写」填写 Base URL',
    )
  }
  const apiKey = runtime.apiKey
  // follow 保持旧行为（由服务商返回 401/403 并映射为清晰错误）；专用服务商在本地先给出明确提示
  if (runtime.provider !== 'follow' && apiKey === '' && !isLocalBaseUrl(baseUrl)) {
    throw new AppError(
      'E_SETTINGS_NO_KEY',
      '请先在「设置 → 播客 → 云端语音转写」填写该服务商的 API Key',
    )
  }
  const model = getSettings().podcast.cloudAsrModel.trim() || 'whisper-1'
  const audio = await loadEpisodeAudio(episode)

  let response = await requestTranscription(baseUrl, apiKey, model, audio, 'verbose_json')
  if (!response.ok && response.status === 400) {
    // 部分服务商不支持 verbose_json（如只支持 srt），降级重试一次
    response = await requestTranscription(baseUrl, apiKey, model, audio, 'srt')
  }
  if (!response.ok) throw mapHttpError(response.status, response.body)

  const durationSec =
    episode.duration_sec > 0 ? episode.duration_sec : probeWavDuration(audio.bytes)
  const parsed = parseTranscriptionResponse(response.body, { durationSec })
  if (parsed.cues.length === 0) throw new AppError('E_PODCAST_TRANSCRIPT', '语音转写没有识别出内容')
  saveTranscript(episodeId, 'asr', 'cloud', parsed.cues, model)
  log.info('podcast transcribed', {
    episodeId,
    cues: parsed.cues.length,
    model,
    warning: parsed.warning,
  })
  return {
    cues: parsed.cues,
    source: 'asr',
    format: 'cloud',
    model,
    ...(parsed.warning !== '' ? { warning: parsed.warning } : {}),
  }
}
