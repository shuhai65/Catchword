import { AppError } from '../../shared/errors'
import {
  DEFAULT_NEW_PER_DAY,
  MASTERED_INTERVAL_DAYS,
  REVIEW_RATINGS,
  nextReviewState,
  startOfLocalDay,
} from '../../shared/review'
import type { ReviewRating, ReviewState } from '../../shared/review'
import type {
  ReviewCard,
  ReviewGradeResult,
  ReviewOverview,
  ReviewQueue,
  ReviewUndoResult,
} from '../../shared/types'
import { getDb } from '../db/connection'
import { log } from './logger'
import { getWordRecordsByIds } from './word-service'

export interface ReviewQueryOptions {
  now?: Date
  newPerDay?: number
}

interface ReviewRow {
  word_id: number
  ease: number
  interval_days: number
  reps: number
  lapses: number
  due_at: string
  last_reviewed_at: string
  last_rating: ReviewRating
}

function clampNewPerDay(value: number | undefined): number {
  if (value === undefined || !Number.isFinite(value)) return DEFAULT_NEW_PER_DAY
  return Math.min(100, Math.max(0, Math.round(value)))
}

function mapState(row: ReviewRow): ReviewState {
  return {
    ease: Number(row.ease),
    intervalDays: Number(row.interval_days),
    reps: Number(row.reps),
    lapses: Number(row.lapses),
    dueAt: row.due_at,
    lastReviewedAt: row.last_reviewed_at,
    lastRating: row.last_rating,
  }
}

function localDateKey(date: Date): string {
  const y = date.getFullYear()
  const m = String(date.getMonth() + 1).padStart(2, '0')
  const d = String(date.getDate()).padStart(2, '0')
  return `${y}-${m}-${d}`
}

function localNoon(date: Date, offsetDays: number): Date {
  return new Date(date.getFullYear(), date.getMonth(), date.getDate() + offsetDays, 12, 0, 0, 0)
}

function parseStoredState(raw: string): ReviewState | null {
  if (raw === '') return null
  try {
    const parsed: unknown = JSON.parse(raw)
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return null
    const obj = parsed as Record<string, unknown>
    if (
      typeof obj.ease !== 'number' ||
      typeof obj.intervalDays !== 'number' ||
      typeof obj.reps !== 'number' ||
      typeof obj.lapses !== 'number' ||
      typeof obj.dueAt !== 'string' ||
      typeof obj.lastReviewedAt !== 'string' ||
      typeof obj.lastRating !== 'string' ||
      !REVIEW_RATINGS.includes(obj.lastRating as ReviewRating)
    ) {
      return null
    }
    return {
      ease: obj.ease,
      intervalDays: obj.intervalDays,
      reps: obj.reps,
      lapses: obj.lapses,
      dueAt: obj.dueAt,
      lastReviewedAt: obj.lastReviewedAt,
      lastRating: obj.lastRating as ReviewRating,
    }
  } catch {
    return null
  }
}

/** 复习概览：待复习 / 新词 / 今日已复习 / 今日已学新词 / 已掌握 / 下次到期 / 连续天数 / 近 7 天（见 docs/04-contracts.md §11.2） */
export function getReviewOverview(options: ReviewQueryOptions = {}): ReviewOverview {
  const db = getDb()
  const now = options.now ?? new Date()
  const nowIso = now.toISOString()
  const dayStartIso = startOfLocalDay(now).toISOString()
  const newPerDay = clampNewPerDay(options.newPerDay)

  const count = (sql: string, ...args: Array<string | number>): number => {
    const row = db.prepare(sql).get(...args) as unknown as { c: number } | undefined
    return Number(row?.c ?? 0)
  }

  const totalWords = count('SELECT COUNT(*) AS c FROM words')
  const dueCount = count(
    `SELECT COUNT(*) AS c FROM word_reviews r JOIN words w ON w.id = r.word_id WHERE r.due_at <= ?`,
    nowIso,
  )
  const newCount = count(
    `SELECT COUNT(*) AS c FROM words w WHERE NOT EXISTS (SELECT 1 FROM word_reviews r WHERE r.word_id = w.id)`,
  )
  const reviewedToday = count(
    'SELECT COUNT(*) AS c FROM review_logs WHERE reviewed_at >= ?',
    dayStartIso,
  )
  const introducedToday = count(
    'SELECT COUNT(*) AS c FROM review_logs WHERE was_new = 1 AND reviewed_at >= ?',
    dayStartIso,
  )
  const masteredCount = count(
    `SELECT COUNT(*) AS c FROM word_reviews r JOIN words w ON w.id = r.word_id WHERE r.interval_days >= ?`,
    MASTERED_INTERVAL_DAYS,
  )
  const nextRow = db
    .prepare(
      `SELECT MIN(r.due_at) AS next FROM word_reviews r JOIN words w ON w.id = r.word_id WHERE r.due_at > ?`,
    )
    .get(nowIso) as unknown as { next: string | null } | undefined

  // 近 7 天（从早到晚，最后一项为今天）与连续复习天数（今天未复习时从昨天往前算）
  // 一次查询近 366 天的日志，同时用于 7 天柱状图与连续天数，避免重复扫描 review_logs
  const streakRows = db
    .prepare('SELECT reviewed_at FROM review_logs WHERE reviewed_at >= ?')
    .all(startOfLocalDay(localNoon(now, -366)).toISOString()) as unknown as Array<{
    reviewed_at: string
  }>
  const countsByDay = new Map<string, number>()
  for (const row of streakRows) {
    const key = localDateKey(new Date(row.reviewed_at))
    countsByDay.set(key, (countsByDay.get(key) ?? 0) + 1)
  }
  const last7Days: Array<{ date: string; count: number }> = []
  for (let offset = -6; offset <= 0; offset += 1) {
    const date = localDateKey(localNoon(now, offset))
    last7Days.push({ date, count: countsByDay.get(date) ?? 0 })
  }

  let streakDays = 0
  let cursor = countsByDay.has(localDateKey(now)) ? 0 : -1
  while (countsByDay.has(localDateKey(localNoon(now, cursor)))) {
    streakDays += 1
    cursor -= 1
  }

  return {
    totalWords,
    dueCount,
    newCount,
    newAvailable: Math.max(0, Math.min(newCount, newPerDay - introducedToday)),
    newPerDay,
    newLearnedToday: Math.min(introducedToday, newPerDay),
    reviewedToday,
    masteredCount,
    nextDueAt: nextRow?.next ?? null,
    streakDays,
    last7Days,
  }
}

/** 构建本轮队列：到期复习卡（due_at 升序）在前，新词（last_seen_at 倒序，最多 newAvailable 张）在后 */
export function buildReviewQueue(options: ReviewQueryOptions = {}): ReviewQueue {
  const db = getDb()
  const now = options.now ?? new Date()
  const nowIso = now.toISOString()
  const overview = getReviewOverview(options)

  const dueRows = db
    .prepare(
      `SELECT r.word_id FROM word_reviews r JOIN words w ON w.id = r.word_id
       WHERE r.due_at <= ? ORDER BY r.due_at ASC, r.word_id ASC LIMIT 200`,
    )
    .all(nowIso) as unknown as Array<{ word_id: number }>
  const dueIds = dueRows.map((row) => Number(row.word_id))

  let newIds: number[] = []
  if (overview.newAvailable > 0) {
    const rows = db
      .prepare(
        `SELECT w.id FROM words w WHERE NOT EXISTS (SELECT 1 FROM word_reviews r WHERE r.word_id = w.id)
         ORDER BY w.last_seen_at DESC, w.id DESC LIMIT ?`,
      )
      .all(overview.newAvailable) as unknown as Array<{ id: number }>
    newIds = rows.map((row) => Number(row.id))
  }

  const stateRows = dueIds.length
    ? (db
        .prepare(
          `SELECT word_id, ease, interval_days, reps, lapses, due_at, last_reviewed_at, last_rating
           FROM word_reviews WHERE word_id IN (${dueIds.map(() => '?').join(',')})`,
        )
        .all(...dueIds) as unknown as ReviewRow[])
    : []
  const states = new Map<number, ReviewState>()
  for (const row of stateRows) states.set(Number(row.word_id), mapState(row))

  const records = new Map(
    getWordRecordsByIds([...dueIds, ...newIds], now.getTime()).map((word) => [word.id, word]),
  )

  const cards: ReviewCard[] = []
  for (const id of dueIds) {
    const word = records.get(id)
    const state = states.get(id)
    if (word && state) cards.push({ word, state })
  }
  for (const id of newIds) {
    const word = records.get(id)
    if (word) cards.push({ word, state: null })
  }
  return { cards, overview }
}

/** 记录一次评分：更新 word_reviews 并追加 review_logs；返回新状态、最新概览与是否需要本轮重排 */
export function gradeReview(
  wordId: number,
  rating: ReviewRating,
  options: ReviewQueryOptions = {},
): ReviewGradeResult {
  if (!REVIEW_RATINGS.includes(rating)) throw new AppError('E_VALIDATION', '评分无效')
  const db = getDb()
  const now = options.now ?? new Date()
  const word = db.prepare('SELECT id FROM words WHERE id = ?').get(wordId) as unknown as
    { id: number } | undefined
  if (!word) throw new AppError('E_VALIDATION', '单词不存在')

  const prevRow = db
    .prepare(
      `SELECT word_id, ease, interval_days, reps, lapses, due_at, last_reviewed_at, last_rating
       FROM word_reviews WHERE word_id = ?`,
    )
    .get(wordId) as unknown as ReviewRow | undefined
  const prev = prevRow ? mapState(prevRow) : null
  const next = nextReviewState(prev, rating, now)

  db.exec('BEGIN')
  try {
    db.prepare(
      `INSERT INTO word_reviews
         (word_id, ease, interval_days, reps, lapses, due_at, last_reviewed_at, last_rating)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?)
       ON CONFLICT(word_id) DO UPDATE SET
         ease = excluded.ease,
         interval_days = excluded.interval_days,
         reps = excluded.reps,
         lapses = excluded.lapses,
         due_at = excluded.due_at,
         last_reviewed_at = excluded.last_reviewed_at,
         last_rating = excluded.last_rating`,
    ).run(
      wordId,
      next.ease,
      next.intervalDays,
      next.reps,
      next.lapses,
      next.dueAt,
      next.lastReviewedAt,
      next.lastRating,
    )
    db.prepare(
      `INSERT INTO review_logs
         (word_id, rating, was_new, interval_before, interval_after, ease_after, reviewed_at, prev_state)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
    ).run(
      wordId,
      rating,
      prev === null ? 1 : 0,
      prev?.intervalDays ?? 0,
      next.intervalDays,
      next.ease,
      now.toISOString(),
      prev === null ? '' : JSON.stringify(prev),
    )
    db.exec('COMMIT')
  } catch (err) {
    db.exec('ROLLBACK')
    log.error('gradeReview failed', { err: String(err) })
    throw new AppError('E_DB')
  }

  return {
    state: next,
    overview: getReviewOverview(options),
    requeue: rating === 'again',
  }
}

/** 撤销该单词最近一次评分：删除对应日志并恢复评分前的复习状态（或回到新词） */
export function undoReview(wordId: number, options: ReviewQueryOptions = {}): ReviewUndoResult {
  const db = getDb()
  const word = db.prepare('SELECT id FROM words WHERE id = ?').get(wordId) as unknown as
    { id: number } | undefined
  if (!word) throw new AppError('E_VALIDATION', '单词不存在')
  const logRow = db
    .prepare(
      'SELECT id, was_new, prev_state FROM review_logs WHERE word_id = ? ORDER BY id DESC LIMIT 1',
    )
    .get(wordId) as unknown as { id: number; was_new: number; prev_state: string } | undefined
  if (!logRow) throw new AppError('E_VALIDATION', '没有可撤销的评分')
  const prev = parseStoredState(logRow.prev_state)
  if (logRow.prev_state !== '' && prev === null) {
    throw new AppError('E_VALIDATION', '评分记录损坏，无法撤销')
  }
  if (logRow.prev_state === '' && Number(logRow.was_new) !== 1) {
    throw new AppError('E_VALIDATION', '该评分记录较早，无法撤销')
  }

  db.exec('BEGIN')
  try {
    db.prepare('DELETE FROM review_logs WHERE id = ?').run(logRow.id)
    if (prev === null) {
      db.prepare('DELETE FROM word_reviews WHERE word_id = ?').run(wordId)
    } else {
      db.prepare(
        `INSERT INTO word_reviews
           (word_id, ease, interval_days, reps, lapses, due_at, last_reviewed_at, last_rating)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT(word_id) DO UPDATE SET
           ease = excluded.ease,
           interval_days = excluded.interval_days,
           reps = excluded.reps,
           lapses = excluded.lapses,
           due_at = excluded.due_at,
           last_reviewed_at = excluded.last_reviewed_at,
           last_rating = excluded.last_rating`,
      ).run(
        wordId,
        prev.ease,
        prev.intervalDays,
        prev.reps,
        prev.lapses,
        prev.dueAt,
        prev.lastReviewedAt,
        prev.lastRating,
      )
    }
    db.exec('COMMIT')
  } catch (err) {
    db.exec('ROLLBACK')
    log.error('undoReview failed', { err: String(err) })
    throw new AppError('E_DB')
  }

  return { state: prev, overview: getReviewOverview(options) }
}
