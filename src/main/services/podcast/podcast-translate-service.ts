import { getDb } from '../../db/connection'
import { AppError } from '../../../shared/errors'
import { IPC } from '../../../shared/ipc'
import {
  BATCH,
  KEYWORD_BATCH,
  REMAIN_AHEAD,
  SEGMENT_SIZE,
  TRANSLATE_MAX_TOKENS,
  TRANSLATE_TEMPERATURE,
  buildKeywordMessages,
  buildTranslationMessages,
} from '../../../shared/podcast/prompts'
import { alignCached, textHash } from '../../../shared/podcast/translation-align'
import { parseKeywordArray, parseTranslationArray } from '../../../shared/podcast/translate-parse'
import type {
  Cue,
  TranslateDelta,
  TranslateDone,
  TranslateStartRequest,
  TranslationKind,
} from '../../../shared/podcast/types'
import { log } from '../logger'
import { getSettings } from '../settings-service'
import * as wm from '../../windows/window-manager'
import { resolveChatRuntime, streamChat, type ChatRuntime } from './podcast-llm'

/** 流式分段翻译 / 关键词标注（M8，见 docs/04-contracts.md §10.5、02 §11.4.4） */

const BATCH_TIMEOUT_MS = 60_000
const BATCH_ATTEMPTS = 2

interface CachedRow {
  original: string
  payload: string
}

const active = new Map<string, AbortController>()

function taskKey(episodeId: string, kind: TranslationKind): string {
  return `${episodeId}:${kind}`
}

function loadCues(episodeId: string): Cue[] {
  const episode = getDb().prepare('SELECT id FROM episodes WHERE id = ?').get(episodeId) as unknown as
    | { id: string }
    | undefined
  if (!episode) throw new AppError('E_VALIDATION', '单集不存在')
  const row = getDb().prepare('SELECT cues_json FROM episode_transcripts WHERE episode_id = ?').get(episodeId) as unknown as
    | { cues_json: string }
    | undefined
  if (!row) throw new AppError('E_VALIDATION', '这一集还没有字幕，请先加载字幕或 AI 识别')
  let cues: Cue[]
  try {
    cues = JSON.parse(row.cues_json) as Cue[]
  } catch {
    cues = []
  }
  if (!Array.isArray(cues) || cues.length === 0) {
    throw new AppError('E_VALIDATION', '这一集还没有字幕，请先加载字幕或 AI 识别')
  }
  return cues
}

function readCachedLines(episodeId: string, kind: TranslationKind, cues: Cue[]): string[] {
  const rows = getDb()
    .prepare(
      'SELECT original, payload FROM episode_translations WHERE episode_id = ? AND kind = ? ORDER BY created_at ASC, rowid ASC',
    )
    .all(episodeId, kind) as unknown as CachedRow[]
  const aligned = alignCached(
    rows.map((row) => ({ original: row.original, text: row.payload })),
    cues,
  )
  if (aligned.length === cues.length) return aligned
  return new Array<string>(cues.length).fill('')
}

function saveLine(episodeId: string, kind: TranslationKind, cue: Cue, payload: string): void {
  getDb()
    .prepare(
      `INSERT INTO episode_translations (episode_id, kind, text_hash, original, payload, created_at)
       VALUES (?, ?, ?, ?, ?, ?)
       ON CONFLICT(episode_id, kind, text_hash) DO UPDATE SET
         original = excluded.original,
         payload = excluded.payload,
         created_at = excluded.created_at`,
    )
    .run(episodeId, kind, textHash(cue.text), cue.text, payload, new Date().toISOString())
}

function emitDelta(delta: TranslateDelta): void {
  wm.broadcast(IPC.podcastTranslateDelta, delta)
}

function emitDone(done: TranslateDone): void {
  wm.broadcast(IPC.podcastTranslateDone, done)
}

function countPending(lines: string[], fromIndex: number): number {
  let count = 0
  for (let i = fromIndex; i < lines.length; i++) if (lines[i] === '') count += 1
  return count
}

/** 读缓存并对齐到当前字幕（`podcast:translation`）；没有字幕返回空数组 */
export function getTranslation(episodeId: string, kind: TranslationKind): { lines: string[] } {
  const db = getDb()
  const row = db.prepare('SELECT cues_json FROM episode_transcripts WHERE episode_id = ?').get(episodeId) as unknown as
    | { cues_json: string }
    | undefined
  if (!row) return { lines: [] }
  let cues: Cue[]
  try {
    cues = JSON.parse(row.cues_json) as Cue[]
  } catch {
    return { lines: [] }
  }
  if (!Array.isArray(cues) || cues.length === 0) return { lines: [] }
  return { lines: readCachedLines(episodeId, kind, cues) }
}

interface RunArgs {
  episodeId: string
  kind: TranslationKind
  cues: Cue[]
  runtime: ChatRuntime
  fromIndex: number
  controller: AbortController
}

async function runTranslateTask(args: RunArgs): Promise<void> {
  const { episodeId, kind, cues, runtime, controller } = args
  const settings = getSettings()
  const level = settings.podcast.keywordLevel
  const autoExtend = settings.podcast.autoExtend
  const lines = readCachedLines(episodeId, kind, cues)
  const batchSize = kind === 'keyword' ? KEYWORD_BATCH : BATCH
  let cursor = args.fromIndex

  try {
    while (cursor < cues.length) {
      if (controller.signal.aborted) {
        emitDone({ episodeId, kind, done: false })
        return
      }
      const segEnd = Math.min(cues.length, cursor + SEGMENT_SIZE)
      const pending: number[] = []
      for (let i = cursor; i < segEnd; i++) if (lines[i] === '') pending.push(i)

      for (let start = 0; start < pending.length; start += batchSize) {
        if (controller.signal.aborted) {
          emitDone({ episodeId, kind, done: false })
          return
        }
        const batchIndices = pending.slice(start, start + batchSize)
        const texts = batchIndices.map((index) => cues[index].text)
        const messages = kind === 'keyword' ? buildKeywordMessages(texts, level) : buildTranslationMessages(texts)

        let content = ''
        let lastError: AppError | null = null
        for (let attempt = 0; attempt < BATCH_ATTEMPTS; attempt++) {
          try {
            content = await streamChat(runtime, messages, {
              temperature: TRANSLATE_TEMPERATURE,
              maxTokens: TRANSLATE_MAX_TOKENS,
              timeoutMs: BATCH_TIMEOUT_MS,
              signal: controller.signal,
            })
            lastError = null
            break
          } catch (err) {
            if (controller.signal.aborted) {
              emitDone({ episodeId, kind, done: false })
              return
            }
            lastError = err instanceof AppError ? err : new AppError('E_UNKNOWN')
          }
        }
        if (lastError) {
          log.warn('podcast translate batch failed', { episodeId, kind, code: lastError.code })
          emitDone({ episodeId, kind, done: false, error: { code: lastError.code, message: lastError.message } })
          return
        }

        const parsed =
          kind === 'keyword' ? parseKeywordArray(content, texts.length) : parseTranslationArray(content, texts.length)
        const items: { index: number; text: string }[] = []
        batchIndices.forEach((cueIndex, i) => {
          const text = (parsed[i] ?? '').trim()
          if (text === '') return
          lines[cueIndex] = text
          saveLine(episodeId, kind, cues[cueIndex], text)
          items.push({ index: cueIndex, text })
        })
        if (items.length > 0) emitDelta({ episodeId, kind, items })
      }

      cursor = segEnd
      const remaining = countPending(lines, segEnd)
      if (remaining === 0) {
        emitDone({ episodeId, kind, done: true })
        return
      }
      if (!(remaining <= REMAIN_AHEAD && autoExtend)) {
        emitDone({ episodeId, kind, done: false })
        return
      }
    }
    emitDone({ episodeId, kind, done: true })
  } catch (err) {
    if (controller.signal.aborted) {
      emitDone({ episodeId, kind, done: false })
      return
    }
    const appError = err instanceof AppError ? err : new AppError('E_UNKNOWN')
    log.warn('podcast translate failed', { episodeId, kind, err: String(err) })
    emitDone({ episodeId, kind, done: false, error: { code: appError.code, message: appError.message } })
  }
}

/**
 * 开始（或继续）翻译 / 关键词标注：后台任务，立即返回；增量走 `podcast:translateDelta`，结束走 `podcast:translateDone`。
 * 从 fromIndex 起按 45 句一段、12 句（关键词 10 句）一批串行请求；段尾剩余 ≤ 12 句且开启自动续段时自动继续。
 */
export function startTranslate(req: TranslateStartRequest): { started: true } {
  const kind: TranslationKind = req.mode === 'keyword' ? 'keyword' : 'translation'
  const cues = loadCues(req.episodeId)
  const runtime = resolveChatRuntime()
  const key = taskKey(req.episodeId, kind)
  if (active.has(key)) return { started: true }

  const controller = new AbortController()
  active.set(key, controller)
  const fromIndex = Math.max(0, Math.min(Math.floor(req.fromIndex), cues.length - 1))
  const task = runTranslateTask({ episodeId: req.episodeId, kind, cues, runtime, fromIndex, controller })
  void task
    .catch((err: unknown) => {
      log.warn('podcast translate task crashed', { episodeId: req.episodeId, kind, err: String(err) })
    })
    .finally(() => {
      if (active.get(key) === controller) active.delete(key)
    })
  log.info('podcast translate started', { episodeId: req.episodeId, kind, fromIndex, cues: cues.length })
  return { started: true }
}

/** 取消该单集进行中的翻译 / 关键词任务（已落库批次保留） */
export function cancelTranslate(episodeId: string): { cancelled: true } {
  for (const [key, controller] of active) {
    if (key.startsWith(`${episodeId}:`)) controller.abort()
  }
  return { cancelled: true }
}
