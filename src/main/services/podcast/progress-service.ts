import { getDb } from '../../db/connection'
import { AppError } from '../../../shared/errors'
import { shouldAutoMarkPlayed } from '../../../shared/podcast/playback'
import type { QueueEntry } from '../../../shared/podcast/types'
import { log } from '../logger'

interface EpisodeStateRow {
  id: string
  played: number
}

interface QueueRow {
  episode_id: string
  position: number
  added_at: string
  title: string
  podcast_title: string
  artwork_url: string
  duration_sec: number
}

function nowIso(): string {
  return new Date().toISOString()
}

export interface SaveProgressInput {
  episodeId: string
  positionSec: number
  durationSec: number
  played?: boolean
}

/**
 * 保存播放进度并更新已听状态（见 docs/04-contracts.md §10.2 `podcast:progressSave`）：
 * - episode_progress upsert（position / duration / updated_at）
 * - played === true → 标已听；played === false → 标未听；未指定时按 ≥ 95% 自动标已听（不自动取消已听）
 * 返回 { saved: true, played }（played 为保存后的状态）。
 */
export function saveProgress(input: SaveProgressInput): { saved: true; played: boolean; playedChanged: boolean } {
  const db = getDb()
  const row = db.prepare('SELECT id, played FROM episodes WHERE id = ?').get(input.episodeId) as unknown as
    | EpisodeStateRow
    | undefined
  if (!row) throw new AppError('E_VALIDATION', '单集不存在')

  const durationSec = Math.max(0, input.durationSec)
  let positionSec = Math.max(0, input.positionSec)
  if (durationSec > 0) positionSec = Math.min(positionSec, durationSec)

  const now = nowIso()
  let nextPlayed = row.played !== 0
  if (input.played === true) nextPlayed = true
  else if (input.played === false) nextPlayed = false
  else if (shouldAutoMarkPlayed(positionSec, durationSec, false)) nextPlayed = true

  const playedChanged = nextPlayed !== (row.played !== 0)
  db.exec('BEGIN')
  try {
    db.prepare(
      `INSERT INTO episode_progress (episode_id, position_sec, duration_sec, updated_at)
       VALUES (?, ?, ?, ?)
       ON CONFLICT(episode_id) DO UPDATE SET
         position_sec = excluded.position_sec,
         duration_sec = excluded.duration_sec,
         updated_at = excluded.updated_at`,
    ).run(input.episodeId, positionSec, durationSec, now)
    if (playedChanged) {
      db.prepare('UPDATE episodes SET played = ?, played_at = ? WHERE id = ?').run(
        nextPlayed ? 1 : 0,
        nextPlayed ? now : '',
        input.episodeId,
      )
    }
    db.exec('COMMIT')
  } catch (err) {
    db.exec('ROLLBACK')
    log.error('saveProgress failed', { episodeId: input.episodeId, err: String(err) })
    throw new AppError('E_DB')
  }
  return { saved: true, played: nextPlayed, playedChanged }
}

const QUEUE_SELECT = `
  SELECT q.episode_id, q.position, q.added_at, e.title, e.artwork_url, e.duration_sec,
         p.title AS podcast_title
  FROM episode_queue q
  JOIN episodes e ON e.id = q.episode_id
  JOIN podcasts p ON p.id = e.podcast_id
  ORDER BY q.position ASC`

export function listQueue(): QueueEntry[] {
  const rows = getDb().prepare(QUEUE_SELECT).all() as unknown as QueueRow[]
  return rows.map((row) => ({
    episodeId: row.episode_id,
    position: row.position,
    addedAt: row.added_at,
    title: row.title,
    podcastTitle: row.podcast_title,
    artworkUrl: row.artwork_url,
    durationSec: row.duration_sec,
  }))
}

function assertEpisodeExists(episodeId: string): void {
  const found = getDb().prepare('SELECT 1 AS found FROM episodes WHERE id = ?').get(episodeId) as unknown as
    | { found: number }
    | undefined
  if (!found) throw new AppError('E_VALIDATION', '单集不存在')
}

/** 加入稍后听（已在队列中则不变）；返回最新队列 */
export function addQueue(episodeId: string): QueueEntry[] {
  assertEpisodeExists(episodeId)
  const db = getDb()
  const existing = db.prepare('SELECT 1 AS found FROM episode_queue WHERE episode_id = ?').get(episodeId) as unknown as
    | { found: number }
    | undefined
  if (!existing) {
    const next = db.prepare('SELECT COALESCE(MAX(position), -1) + 1 AS next FROM episode_queue').get() as unknown as {
      next: number
    }
    db.prepare('INSERT INTO episode_queue (episode_id, position, added_at) VALUES (?, ?, ?)').run(
      episodeId,
      next.next,
      nowIso(),
    )
  }
  return listQueue()
}

/** 移出稍后听并重排 position（保持 0..n-1 连续）；返回最新队列 */
export function removeQueue(episodeId: string): QueueEntry[] {
  const db = getDb()
  db.exec('BEGIN')
  try {
    db.prepare('DELETE FROM episode_queue WHERE episode_id = ?').run(episodeId)
    const rows = db.prepare('SELECT episode_id FROM episode_queue ORDER BY position ASC, added_at ASC').all() as unknown as {
      episode_id: string
    }[]
    const update = db.prepare('UPDATE episode_queue SET position = ? WHERE episode_id = ?')
    rows.forEach((row, index) => update.run(index, row.episode_id))
    db.exec('COMMIT')
  } catch (err) {
    db.exec('ROLLBACK')
    log.error('removeQueue failed', { episodeId, err: String(err) })
    throw new AppError('E_DB')
  }
  return listQueue()
}
