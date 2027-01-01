import { getDb } from '../../db/connection'
import { AppError } from '../../../shared/errors'
import { IPC } from '../../../shared/ipc'
import {
  buildSummaryFinalMessages,
  buildSummaryNotesMessages,
  tidyBullets,
} from '../../../shared/podcast/prompts'
import { splitSummaryChunks } from '../../../shared/podcast/summary-chunks'
import type { Cue, PodcastSummary } from '../../../shared/podcast/types'
import { log } from '../logger'
import * as wm from '../../windows/window-manager'
import { chatOnce, resolveChatRuntime, type ChatRuntime } from './podcast-llm'

/** 本集总结（M8，见 docs/04-contracts.md §10.6、02 §11.4.6） */

const NOTES_TIMEOUT_MS = 90_000
const FINAL_TIMEOUT_MS = 120_000
const NOTES_CONCURRENCY = 2
const MAX_CHARS_PER_CHUNK = 6000

interface EpisodeRow {
  id: string
  title: string
  show_title: string
}

interface SummaryRow {
  episode_id: string
  focus: string
  content: string
  model: string
  created_at: string
}

export function getSummary(episodeId: string): PodcastSummary | null {
  const row = getDb()
    .prepare('SELECT episode_id, focus, content, model, created_at FROM episode_summaries WHERE episode_id = ?')
    .get(episodeId) as unknown as SummaryRow | undefined
  if (!row) return null
  return {
    episodeId: row.episode_id,
    focus: row.focus,
    content: row.content,
    model: row.model,
    createdAt: row.created_at,
  }
}

function loadSummaryCues(episodeId: string): Cue[] {
  const row = getDb().prepare('SELECT cues_json FROM episode_transcripts WHERE episode_id = ?').get(episodeId) as unknown as
    | { cues_json: string }
    | undefined
  if (!row) return []
  try {
    const cues = JSON.parse(row.cues_json) as Cue[]
    return Array.isArray(cues) ? cues : []
  } catch {
    return []
  }
}

async function runNotes(runtime: ChatRuntime, chunks: { text: string }[], episodeId: string): Promise<string[]> {
  const notes = new Array<string>(chunks.length).fill('')
  let done = 0
  let next = 0
  const worker = async (): Promise<void> => {
    for (;;) {
      const index = next
      next += 1
      if (index >= chunks.length) return
      const content = await chatOnce(runtime, buildSummaryNotesMessages(chunks[index].text, index + 1, chunks.length), {
        temperature: 0.3,
        maxTokens: 700,
        timeoutMs: NOTES_TIMEOUT_MS,
      })
      notes[index] = content.trim()
      done += 1
      wm.broadcast(IPC.podcastSummaryProgress, { episodeId, done, total: chunks.length })
    }
  }
  const workers = Array.from({ length: Math.min(NOTES_CONCURRENCY, chunks.length) }, () => worker())
  await Promise.all(workers)
  return notes
}

/**
 * 生成并缓存本集总结：字幕按 ≤ 6000 字符分块 → 并发 2 路 notes → final 三段式（focus / userPrompt 只作用于 final）。
 * 结果写入 episode_summaries（同集再次生成覆盖）；进度走 `podcast:summaryProgress`。
 */
export async function runSummary(episodeId: string, focus: string, userPrompt: string): Promise<PodcastSummary> {
  const db = getDb()
  const episode = db
    .prepare(
      `SELECT e.id, e.title, p.title AS show_title
       FROM episodes e JOIN podcasts p ON p.id = e.podcast_id WHERE e.id = ?`,
    )
    .get(episodeId) as unknown as EpisodeRow | undefined
  if (!episode) throw new AppError('E_VALIDATION', '单集不存在')

  const cues = loadSummaryCues(episodeId)
  const chunks = splitSummaryChunks(cues, MAX_CHARS_PER_CHUNK)
  if (chunks.length === 0) throw new AppError('E_VALIDATION', '这一集还没有字幕，无法生成总结')

  const runtime = resolveChatRuntime()
  const notes = await runNotes(runtime, chunks, episodeId)
  const material = notes
    .map((note, index) => (note === '' ? '' : `【第 ${index + 1} 段要点】\n${note}`))
    .filter((item) => item !== '')
    .join('\n\n')
  if (material === '') throw new AppError('E_LLM_BAD_JSON', '模型没有返回要点内容')

  const finalRaw = await chatOnce(
    runtime,
    buildSummaryFinalMessages({
      showTitle: episode.show_title,
      episodeTitle: episode.title,
      material,
      focus,
      userPrompt,
    }),
    { temperature: 0.4, maxTokens: 1800, timeoutMs: FINAL_TIMEOUT_MS },
  )
  const content = tidyBullets(finalRaw)
  if (content === '') throw new AppError('E_LLM_BAD_JSON', '模型没有返回总结内容')

  const now = new Date().toISOString()
  db.prepare(
    `INSERT INTO episode_summaries (episode_id, focus, user_prompt, content, model, created_at)
     VALUES (?, ?, ?, ?, ?, ?)
     ON CONFLICT(episode_id) DO UPDATE SET
       focus = excluded.focus,
       user_prompt = excluded.user_prompt,
       content = excluded.content,
       model = excluded.model,
       created_at = excluded.created_at`,
  ).run(episodeId, focus.trim(), userPrompt.trim(), content, runtime.model, now)
  log.info('podcast summary saved', { episodeId, chunks: chunks.length, model: runtime.model })
  return { episodeId, focus: focus.trim(), content, model: runtime.model, createdAt: now }
}
