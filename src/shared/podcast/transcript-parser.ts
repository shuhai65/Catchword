import { AppError } from '../errors'
import type { Cue } from './types'

/** 字幕解析纯函数（见 docs/04-contracts.md §10.4） */

const TIMING = /(\d{1,2}:)?\d{1,2}:\d{2}[.,]\d{3}\s*-->\s*(\d{1,2}:)?\d{1,2}:\d{2}[.,]\d{3}/
const LRC_TIME_RE = /\[(\d{1,3}):(\d{2})(?:[.:](\d{1,3}))?\]/g
const LRC_LINE_RE = /^\[\d{1,3}:\d{2}(?:[.:]\d{1,3})?\]/m

/** 解析字幕：VTT / SRT / LRC / JSON → Cue[]（去标签、排序、去重）；无法识别返回空数组 */
export function parseTranscript(raw: string): Cue[] {
  const text = raw.trim()
  if (text === '') return []
  if (text.includes('-->')) return parseVttSrt(text)
  if (LRC_LINE_RE.test(text)) return parseLrc(text)
  if (text.startsWith('{') || text.startsWith('[')) return parseJsonCues(text)
  return []
}

/**
 * 解析 LRC 歌词字幕（本地音频同名 .lrc，见 docs/04-contracts.md §10.4）：
 * 支持 `[mm:ss.xx]` / `[mm:ss.xxx]` / `[mm:ss]` 与一行多个时间标签；忽略 `[ar:...]` 等元数据；
 * 结束时间取下一条开始时间，最后一条按文本长度估算（1.5–12 秒）。
 */
export function parseLrc(raw: string): Cue[] {
  const text = raw.replace(/^\uFEFF/, '').replace(/\r\n?/g, '\n')
  const entries: { startMs: number; text: string }[] = []
  for (const line of text.split('\n')) {
    const trimmed = line.trim()
    if (trimmed === '') continue
    const times: number[] = []
    LRC_TIME_RE.lastIndex = 0
    let match: RegExpExecArray | null
    while ((match = LRC_TIME_RE.exec(trimmed)) !== null) {
      const minutes = Number(match[1])
      const seconds = Number(match[2])
      const frac = match[3] ?? ''
      const fracMs =
        frac.length === 1
          ? Number(frac) * 100
          : frac.length === 2
            ? Number(frac) * 10
            : frac.length === 3
              ? Number(frac)
              : 0
      times.push((minutes * 60 + seconds) * 1000 + fracMs)
    }
    if (times.length === 0) continue
    const content = trimmed.replace(/\[(\d{1,3}):(\d{2})(?:[.:](\d{1,3}))?\]/g, '').trim()
    if (content === '') continue
    for (const startMs of times) entries.push({ startMs, text: content })
  }
  if (entries.length === 0) return []
  entries.sort((a, b) => a.startMs - b.startMs || a.text.localeCompare(b.text))
  const merged: { startMs: number; text: string }[] = []
  for (const entry of entries) {
    const last = merged[merged.length - 1]
    if (last && last.startMs === entry.startMs) {
      if (!last.text.includes(entry.text)) last.text = `${last.text} ${entry.text}`
    } else {
      merged.push({ ...entry })
    }
  }
  const cues: Cue[] = []
  for (let index = 0; index < merged.length; index++) {
    const current = merged[index]
    const next = merged[index + 1]
    const estimated = Math.max(1500, Math.min(12_000, current.text.length * 80))
    const endMs = next ? Math.max(current.startMs + 1, next.startMs) : current.startMs + estimated
    cues.push({ startMs: current.startMs, endMs, text: current.text })
  }
  return normalizeCues(cues)
}

function parseJsonCues(raw: string): Cue[] {
  try {
    const parsed: unknown = JSON.parse(raw)
    const root: Record<string, unknown> = Array.isArray(parsed)
      ? { segments: parsed }
      : parsed && typeof parsed === 'object'
        ? (parsed as Record<string, unknown>)
        : {}
    const segments = root['segments'] ?? root['transcript']
    if (!Array.isArray(segments)) return []
    const cues: Cue[] = []
    for (const item of segments) {
      if (!item || typeof item !== 'object') continue
      const seg = item as Record<string, unknown>
      const startRaw = seg['startTime'] ?? seg['start']
      if (typeof startRaw !== 'number' || !Number.isFinite(startRaw) || startRaw < 0) continue
      const endRaw = seg['endTime'] ?? seg['end'] ?? startRaw
      const end = typeof endRaw === 'number' && Number.isFinite(endRaw) ? endRaw : startRaw
      const body = typeof seg['body'] === 'string' && seg['body'] !== '' ? seg['body'] : seg['text']
      const content = typeof body === 'string' ? body.trim() : ''
      if (content === '') continue
      cues.push({ startMs: Math.round(startRaw * 1000), endMs: Math.round(end * 1000), text: content })
    }
    return normalizeCues(cues)
  } catch {
    return []
  }
}

function parseVttSrt(raw: string): Cue[] {
  const lines = raw.replace(/\r\n/g, '\n').split('\n')
  const cues: Cue[] = []
  let index = 0
  while (index < lines.length) {
    const line = lines[index]
    if (!TIMING.test(line)) {
      index += 1
      continue
    }
    const [startPart = '', endPart = ''] = line.split('-->')
    const startMs = parseTimestamp(startPart.trim())
    const endToken = endPart.trim().split(/\s+/)[0] ?? ''
    const endMs = parseTimestamp(endToken)
    const textLines: string[] = []
    index += 1
    while (index < lines.length && lines[index].trim() !== '' && !TIMING.test(lines[index])) {
      textLines.push(lines[index].replace(/<[^>]+>/g, '').trim())
      index += 1
    }
    const content = textLines.filter((item) => item !== '').join(' ').trim()
    if (content !== '') cues.push({ startMs, endMs: Math.max(startMs, endMs), text: content })
  }
  return normalizeCues(cues)
}

function parseTimestamp(value: string): number {
  const parts = value.replace(',', '.').split(':')
  let hours = 0
  let minutes = 0
  let seconds: number
  if (parts.length === 3) {
    hours = Number(parts[0]) || 0
    minutes = Number(parts[1]) || 0
    seconds = Number(parts[2]) || 0
  } else if (parts.length === 2) {
    minutes = Number(parts[0]) || 0
    seconds = Number(parts[1]) || 0
  } else {
    seconds = Number(parts[0]) || 0
  }
  return Math.round((hours * 3600 + minutes * 60 + seconds) * 1000)
}

function normalizeCues(cues: Cue[]): Cue[] {
  const sorted = [...cues].sort((a, b) => a.startMs - b.startMs || a.endMs - b.endMs)
  const seen = new Set<string>()
  const out: Cue[] = []
  for (const cue of sorted) {
    const key = `${cue.startMs}|${cue.endMs}|${cue.text}`
    if (seen.has(key)) continue
    seen.add(key)
    out.push(cue)
  }
  return out
}

/** 当前播放位置对应的字幕句下标：startMs <= timeMs 的最后一条；没有则 -1 */
export function findActiveCueIndex(cues: Cue[], timeMs: number): number {
  let low = 0
  let high = cues.length - 1
  let result = -1
  while (low <= high) {
    const mid = (low + high) >> 1
    if (cues[mid].startMs <= timeMs) {
      result = mid
      low = mid + 1
    } else {
      high = mid - 1
    }
  }
  return result
}

/**
 * ASR 长段切句：单条 cue 超过 maxMs 或文本过长时按句末标点 / 逗号切分，
 * 按字符数比例分配时间区间，保证时间单调、不越界。
 */
export function splitLongCues(cues: Cue[], maxMs = 12_000): Cue[] {
  const out: Cue[] = []
  for (const cue of cues) {
    const span = cue.endMs - cue.startMs
    if (span <= maxMs && cue.text.length <= 140) {
      out.push(cue)
      continue
    }
    const pieces = splitText(cue.text)
    if (pieces.length <= 1) {
      out.push(cue)
      continue
    }
    const total = pieces.reduce((sum, piece) => sum + piece.length, 0) || 1
    let cursor = cue.startMs
    pieces.forEach((piece, index) => {
      const startMs = cursor
      const share = Math.round((span * piece.length) / total)
      const endMs =
        index === pieces.length - 1 ? cue.endMs : Math.min(cue.endMs, startMs + Math.max(1, share))
      out.push({ startMs, endMs: Math.max(startMs, endMs), text: piece })
      cursor = endMs
    })
  }
  return out
}

// 表情与象形符号（含变体选择符、ZWJ、组合键、肤色修饰）；用并列分支而非字符类，避免 no-misleading-character-class
const EMOJI_RE =
  /\p{Extended_Pictographic}|\uFE0F|\u200D|\u20E3|\u{1F3FB}|\u{1F3FC}|\u{1F3FD}|\u{1F3FE}|\u{1F3FF}/gu
const SOUND_TAG_RE =
  /\[(?:music|laughter|applause|silence|noise|inaudible|cheering|coughing|sighing|sigh|laughs?|crosstalk|background noise)[^\]]*\]/gi
// eslint-disable-next-line no-control-regex
const CONTROL_RE = /[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/g

/**
 * ASR 文本清洗（云端 / 本机识别结果，见 docs/04-contracts.md §10.4）：
 * 去特殊 token（<|...|>）、噪音/情绪标签（[laughter] 等）、表情符号与控制字符；
 * 修正标点前空格、标点后缺空格（absolutely.Reject → absolutely. Reject）。
 */
export function cleanAsrText(raw: string): string {
  return raw
    .replace(/<\|[^|]*\|>/g, ' ')
    .replace(SOUND_TAG_RE, ' ')
    .replace(EMOJI_RE, '')
    .replace(CONTROL_RE, ' ')
    .replace(/\s+/g, ' ')
    .replace(/\s+([,.;:!?])/g, '$1')
    .replace(/([,.;:!?])(?=[A-Za-z])/g, '$1 ')
    .replace(/\s+/g, ' ')
    .trim()
}

/** 按句末标点切句；过短片段并入相邻句；超长句（> maxLen）按逗号 / 分号 / 单词边界再切 */
export function splitSentences(text: string, maxLen = 160): string[] {
  const cleaned = text.trim()
  if (cleaned === '') return []
  const raw = cleaned
    .split(/(?<=[.!?。！？])\s+/)
    .map((item) => item.trim())
    .filter((item) => item !== '')
  const merged: string[] = []
  for (const piece of raw) {
    const last = merged[merged.length - 1]
    if (last !== undefined && (piece.length < 12 || last.length < 12)) {
      merged[merged.length - 1] = `${last} ${piece}`
    } else {
      merged.push(piece)
    }
  }
  const out: string[] = []
  for (const sentence of merged) {
    if (sentence.length <= maxLen) out.push(sentence)
    else out.push(...splitByClause(sentence, maxLen))
  }
  return out
}

function splitByClause(sentence: string, maxLen: number): string[] {
  const parts = sentence
    .split(/(?<=[,;:])\s+/)
    .map((item) => item.trim())
    .filter((item) => item !== '')
  const chunks: string[] = []
  let buffer = ''
  const push = (part: string): void => {
    if (buffer !== '' && buffer.length + part.length + 1 > maxLen) {
      chunks.push(buffer)
      buffer = part
    } else {
      buffer = buffer === '' ? part : `${buffer} ${part}`
    }
  }
  if (parts.length > 1) {
    for (const part of parts) push(part)
  } else {
    for (const word of sentence.split(' ')) push(word)
  }
  if (buffer !== '') chunks.push(buffer)
  return chunks
}

const ESTIMATE_CHARS_PER_SECOND = 14

/**
 * 没有时间戳的整段文本 → 逐句字幕（分句 + 估算时间轴，见 docs/04-contracts.md §10.4）：
 * durationSec > 0 时按各句字符数占比分配 [0, durationSec]；为 0 时按约 14 字符/秒逐句累加（每句至少 1.5s）。
 */
export function estimateCuesFromText(text: string, durationSec = 0): Cue[] {
  const sentences = splitSentences(cleanAsrText(text))
  if (sentences.length === 0) return []
  const cues: Cue[] = []
  if (Number.isFinite(durationSec) && durationSec > 0) {
    const totalChars = sentences.reduce((sum, sentence) => sum + sentence.length, 0) || 1
    const totalMs = Math.round(durationSec * 1000)
    let cursor = 0
    sentences.forEach((sentence, index) => {
      const isLast = index === sentences.length - 1
      const end = isLast
        ? totalMs
        : Math.min(totalMs, cursor + Math.max(1, Math.round((totalMs * sentence.length) / totalChars)))
      cues.push({ startMs: cursor, endMs: Math.max(cursor, end), text: sentence })
      cursor = end
    })
    return cues
  }
  let cursor = 0
  for (const sentence of sentences) {
    const span = Math.max(1500, Math.round((sentence.length / ESTIMATE_CHARS_PER_SECOND) * 1000))
    cues.push({ startMs: cursor, endMs: cursor + span, text: sentence })
    cursor += span
  }
  return cues
}

function splitText(text: string): string[] {
  const sentences = text
    .split(/(?<=[.!?。！？])\s+/)
    .map((item) => item.trim())
    .filter((item) => item !== '')
  if (sentences.length > 1) return mergeTiny(sentences, 20)
  if (text.length > 120) {
    const parts = text
      .split(/(?<=[,;，；])\s+/)
      .map((item) => item.trim())
      .filter((item) => item !== '')
    if (parts.length > 1) return mergeTiny(parts, 30)
  }
  return [text]
}

function mergeTiny(parts: string[], minLen: number): string[] {
  const out: string[] = []
  let buffer = ''
  for (const part of parts) {
    buffer = buffer === '' ? part : `${buffer} ${part}`
    if (buffer.length >= minLen) {
      out.push(buffer)
      buffer = ''
    }
  }
  if (buffer !== '') {
    if (out.length > 0) out[out.length - 1] = `${out[out.length - 1]} ${buffer}`
    else out.push(buffer)
  }
  return out
}

const NO_TIMESTAMP_WARNING =
  '当前模型未返回时间戳：已自动清洗并按句拆分，时间轴按字数估算；换用支持 verbose_json 的 Whisper 模型（whisper-1 / whisper-large-v3）可得到准确时间轴与更高准确度'

export interface TranscribeParseOptions {
  /** 音频时长（秒），用于无时间戳时按字数比例估算时间轴；未知传 0 */
  durationSec?: number
}

/**
 * 云端语音转写响应解析（/audio/transcriptions，见 docs/04-contracts.md §10.4.1）：
 * 1) 文本含 `-->`（服务商直接返回 SRT / VTT）→ parseTranscript；
 * 2) JSON `segments[]`（start / end 秒 + text，文本先清洗）→ Cue[] 并切长段；
 * 3) JSON 只有 `text` → 清洗 + 按句拆分 + 估算时间轴（estimateCuesFromText）+ warning；
 * 4) 其他 → 抛 E_PODCAST_TRANSCRIPT。
 */
export function parseTranscriptionResponse(
  body: string,
  options: TranscribeParseOptions = {},
): { cues: Cue[]; warning: string } {
  const text = body.trim()
  if (text === '') throw new AppError('E_PODCAST_TRANSCRIPT', '语音转写返回为空')

  if (text.includes('-->')) {
    const cues = parseTranscript(text)
    if (cues.length > 0) return { cues: splitLongCues(cues), warning: '' }
  }

  try {
    const json = JSON.parse(text) as Record<string, unknown>
    const segments = json['segments']
    if (Array.isArray(segments) && segments.length > 0) {
      const cues: Cue[] = []
      for (const item of segments) {
        if (!item || typeof item !== 'object') continue
        const seg = item as Record<string, unknown>
        const start = typeof seg['start'] === 'number' ? seg['start'] : Number.NaN
        const endRaw = seg['end']
        const end = typeof endRaw === 'number' && Number.isFinite(endRaw) ? endRaw : start
        const content = typeof seg['text'] === 'string' ? cleanAsrText(seg['text']) : ''
        if (!Number.isFinite(start) || content === '') continue
        cues.push({
          startMs: Math.round(start * 1000),
          endMs: Math.round((Number.isFinite(end) ? end : start) * 1000),
          text: content,
        })
      }
      if (cues.length > 0) return { cues: splitLongCues(normalizeCues(cues)), warning: '' }
    }
    const plainRaw = typeof json['text'] === 'string' ? json['text'] : ''
    if (plainRaw.trim() !== '') {
      const cues = estimateCuesFromText(plainRaw, options.durationSec ?? 0)
      if (cues.length > 0) return { cues, warning: NO_TIMESTAMP_WARNING }
    }
  } catch {
    // 非 JSON：继续尝试按字幕文本解析
  }

  const fallback = parseTranscript(text)
  if (fallback.length > 0) return { cues: splitLongCues(fallback), warning: '' }
  throw new AppError('E_PODCAST_TRANSCRIPT', '语音转写返回的内容无法解析')
}
