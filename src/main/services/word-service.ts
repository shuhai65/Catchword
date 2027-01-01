import { AppError } from '../../shared/errors'
import { formatMeaning } from '../../shared/meaning-format'
import { extractLeadingPos } from '../../shared/word-format'
import type { WordItem, WordRecord } from '../../shared/types'
import { MAX_WORDS } from '../../shared/types'
import { isMastered } from '../../shared/review'
import { getDb } from '../db/connection'
import { lookupWord } from './dictionary-service'
import { log } from './logger'

/**
 * 生词本释义优先级：本地词典查得到就用词典释义（完整清洗后的词性分组义项，稳定一致），
 * 查不到（未安装词典或词典无此词）才用传入释义（AI 语境义 / 引擎直译），并统一做格式清洗。
 */
export function resolveWordbookMeaning(
  lemma: string,
  fallbackMeaning: string,
): { meaning: string; phonetic: string; pos: string } {
  const entry = lookupWord(lemma)
  if (entry && entry.translation !== '') {
    return {
      meaning: entry.translation,
      phonetic: entry.phonetic,
      pos: extractLeadingPos(entry.translation),
    }
  }
  return { meaning: formatMeaning(fallbackMeaning), phonetic: '', pos: '' }
}

interface WordRow {
  id: number
  lemma: string
  word: string
  phonetic: string
  pos: string
  meaning_zh: string
  example: string | null
  lookups: number
  last_seen_at: string
  has_note: number
  has_podcast: number
  podcast_episode_id: string | null
  podcast_episode_title: string | null
  podcast_example: string | null
  podcast_start_ms: number | null
  review_due_at: string | null
  review_interval_days: number | null
  review_reps: number | null
}

const WORD_SELECT = `
  SELECT w.id, w.lemma, w.word, w.phonetic, w.pos, w.meaning_zh, w.lookups, w.last_seen_at,
         (SELECT example FROM note_words nw WHERE nw.word_id = w.id AND nw.example <> ''
          ORDER BY nw.note_id DESC, nw.id DESC LIMIT 1) AS example,
         EXISTS(SELECT 1 FROM note_words nw2 WHERE nw2.word_id = w.id
           OR (nw2.word_id IS NULL AND nw2.lemma = w.lemma)) AS has_note,
         EXISTS(SELECT 1 FROM episode_words ew WHERE ew.word_id = w.id) AS has_podcast,
         (SELECT ew.episode_id FROM episode_words ew WHERE ew.word_id = w.id AND ew.example <> ''
          ORDER BY ew.id DESC LIMIT 1) AS podcast_episode_id,
         (SELECT e.title FROM episode_words ew JOIN episodes e ON e.id = ew.episode_id
          WHERE ew.word_id = w.id AND ew.example <> '' ORDER BY ew.id DESC LIMIT 1) AS podcast_episode_title,
         (SELECT ew.example FROM episode_words ew WHERE ew.word_id = w.id AND ew.example <> ''
          ORDER BY ew.id DESC LIMIT 1) AS podcast_example,
         (SELECT ew.start_ms FROM episode_words ew WHERE ew.word_id = w.id AND ew.example <> ''
          ORDER BY ew.id DESC LIMIT 1) AS podcast_start_ms,
         r.due_at AS review_due_at,
         r.interval_days AS review_interval_days,
         r.reps AS review_reps
  FROM words w
  LEFT JOIN word_reviews r ON r.word_id = w.id`

function mapWordRow(row: WordRow, nowMs: number = Date.now()): WordRecord {
  const dueAt = row.review_due_at ?? null
  const intervalDays = Number(row.review_interval_days ?? 0)
  const reps = Number(row.review_reps ?? 0)
  let reviewState: WordRecord['review']['state'] = 'new'
  if (dueAt !== null) {
    const dueMs = Date.parse(dueAt)
    if (Number.isFinite(dueMs) && dueMs <= nowMs) reviewState = 'due'
    else if (isMastered(intervalDays)) reviewState = 'mastered'
    else reviewState = 'scheduled'
  }
  return {
    id: row.id,
    lemma: row.lemma,
    word: row.word,
    phonetic: row.phonetic,
    pos: row.pos,
    meaningZh: formatMeaning(row.meaning_zh),
    example: row.example ?? '',
    lookups: Number(row.lookups),
    lastSeenAt: row.last_seen_at,
    hasNote: (row.has_note ?? 0) > 0,
    hasPodcast: (row.has_podcast ?? 0) > 0,
    podcastExample:
      row.podcast_episode_id !== null &&
      row.podcast_episode_id !== '' &&
      (row.podcast_example ?? '') !== ''
        ? {
            episodeId: row.podcast_episode_id,
            episodeTitle: row.podcast_episode_title ?? '',
            example: row.podcast_example ?? '',
            startMs: Number(row.podcast_start_ms ?? 0),
          }
        : null,
    review: { dueAt, intervalDays, reps, state: reviewState },
  }
}

export function listWords(params: { query?: string; limit: number; offset: number }): {
  items: WordRecord[]
  total: number
} {
  const db = getDb()
  const query = params.query?.trim() ?? ''
  const where = query === '' ? '' : 'WHERE (w.lemma LIKE ? OR w.meaning_zh LIKE ?)'
  const args = query === '' ? [] : [`%${query}%`, `%${query}%`]

  const totalRow = db
    .prepare(`SELECT COUNT(*) AS total FROM words w ${where}`)
    .get(...args) as unknown as { total: number } | undefined
  const rows = db
    .prepare(`${WORD_SELECT} ${where} ORDER BY w.last_seen_at DESC, w.id DESC LIMIT ? OFFSET ?`)
    .all(...args, params.limit, params.offset) as unknown as WordRow[]

  const nowMs = Date.now()
  return {
    total: totalRow?.total ?? 0,
    items: rows.map((row) => mapWordRow(row, nowMs)),
  }
}

/** 按给定 id 顺序取生词记录（复习队列用；不存在的 id 忽略） */
export function getWordRecordsByIds(ids: number[], nowMs: number = Date.now()): WordRecord[] {
  if (ids.length === 0) return []
  const db = getDb()
  const placeholders = ids.map(() => '?').join(',')
  const rows = db
    .prepare(`${WORD_SELECT} WHERE w.id IN (${placeholders})`)
    .all(...ids) as unknown as WordRow[]
  const byId = new Map<number, WordRecord>()
  for (const row of rows) byId.set(row.id, mapWordRow(row, nowMs))
  return ids.map((id) => byId.get(id)).filter((item): item is WordRecord => item !== undefined)
}

/** 导出用：全部生词（含最近例句），按最近出现倒序 */
export function listWordsForExport(): WordRecord[] {
  return listWords({ limit: 100000, offset: 0 }).items
}

/**
 * 用本地词典刷新生词本释义：所有能查到的单词改为词典释义（词性分组义项），
 * 缺失的音标/词性顺带补全；查不到或未安装词典时保持原样。启动时与词典下载完成后调用。
 */
export function refreshWordMeaningsFromDictionary(): { updated: number } {
  const db = getDb()
  let updated = 0
  try {
    const rows = db
      .prepare('SELECT id, lemma, phonetic, pos, meaning_zh FROM words')
      .all() as unknown as Array<{
      id: number
      lemma: string
      phonetic: string
      pos: string
      meaning_zh: string
    }>
    const update = db.prepare('UPDATE words SET meaning_zh = ?, phonetic = ?, pos = ? WHERE id = ?')
    db.exec('BEGIN')
    try {
      for (const row of rows) {
        const entry = lookupWord(row.lemma)
        if (!entry || entry.translation === '') continue
        const meaning = entry.translation
        const phonetic = row.phonetic !== '' ? row.phonetic : entry.phonetic
        const pos = row.pos !== '' ? row.pos : extractLeadingPos(entry.translation)
        if (meaning === row.meaning_zh && phonetic === row.phonetic && pos === row.pos) continue
        update.run(meaning, phonetic, pos, row.id)
        updated += 1
      }
      db.exec('COMMIT')
    } catch (err) {
      db.exec('ROLLBACK')
      throw err
    }
  } catch (err) {
    log.warn('refreshWordMeaningsFromDictionary failed', { err: String(err) })
  }
  if (updated > 0) log.info('word meanings refreshed from dictionary', { updated })
  return { updated }
}

/**
 * 启动时清洗历史词条释义：旧版直接把 ECDICT 原始格式（字面 \n、词性前缀、[医] 标签）
 * 存进 words.meaning_zh / note_words.context_meaning，这里统一改写为通顺格式（幂等）。
 */
export function normalizeStoredMeanings(): number {
  const db = getDb()
  let changed = 0
  try {
    const wordRows = db.prepare('SELECT id, meaning_zh FROM words').all() as unknown as {
      id: number
      meaning_zh: string
    }[]
    const noteWordRows = db
      .prepare('SELECT note_id, word_id, context_meaning FROM note_words')
      .all() as unknown as { note_id: number; word_id: number; context_meaning: string }[]
    db.exec('BEGIN')
    try {
      const updateWord = db.prepare('UPDATE words SET meaning_zh = ? WHERE id = ?')
      for (const row of wordRows) {
        const next = formatMeaning(row.meaning_zh)
        if (next !== row.meaning_zh) {
          updateWord.run(next, row.id)
          changed += 1
        }
      }
      const updateNoteWord = db.prepare(
        'UPDATE note_words SET context_meaning = ? WHERE note_id = ? AND word_id = ?',
      )
      for (const row of noteWordRows) {
        const next = formatMeaning(row.context_meaning)
        if (next !== row.context_meaning) {
          updateNoteWord.run(next, row.note_id, row.word_id)
          changed += 1
        }
      }
      db.exec('COMMIT')
    } catch (err) {
      db.exec('ROLLBACK')
      throw err
    }
  } catch (err) {
    log.warn('normalizeStoredMeanings failed', { err: String(err) })
  }
  return changed
}

/** 只保存单词到生词本（不创建笔记）：按 lemma 去重 upsert，已存在的 lookups +1 并更新最近词形/释义 */
export function addWords(items: WordItem[]): { saved: number } {
  const db = getDb()
  const now = new Date().toISOString()
  const words = items.slice(0, MAX_WORDS)
  let saved = 0
  db.exec('BEGIN')
  try {
    const findWord = db.prepare('SELECT id, phonetic, pos FROM words WHERE lemma = ?')
    const insertWord = db.prepare(
      `INSERT INTO words (lemma, word, phonetic, pos, meaning_zh, lookups, first_seen_at, last_seen_at)
       VALUES (?, ?, ?, ?, ?, 1, ?, ?)`,
    )
    const touchWord = db.prepare(
      'UPDATE words SET lookups = lookups + 1, last_seen_at = ?, word = ?, phonetic = ?, pos = ?, meaning_zh = ? WHERE id = ?',
    )
    for (const item of words) {
      const lemma = item.lemma.trim().toLowerCase()
      if (lemma === '') continue
      const resolved = resolveWordbookMeaning(lemma, item.meaning)
      const phonetic = item.phonetic !== '' ? item.phonetic : resolved.phonetic
      const pos = item.pos !== '' ? item.pos : resolved.pos
      const existing = findWord.get(lemma) as unknown as
        { id: number; phonetic: string; pos: string } | undefined
      if (existing) {
        touchWord.run(
          now,
          item.surface,
          phonetic !== '' ? phonetic : existing.phonetic,
          pos !== '' ? pos : existing.pos,
          resolved.meaning,
          existing.id,
        )
      } else {
        insertWord.run(lemma, item.surface, phonetic, pos, resolved.meaning, now, now)
      }
      saved += 1
    }
    db.exec('COMMIT')
    return { saved }
  } catch (err) {
    db.exec('ROLLBACK')
    log.error('addWords failed', { err: String(err) })
    throw new AppError('E_DB')
  }
}

/** 批量删除生词：只删生词本条目，笔记里的关键词快照保留（word_id 置空） */
export function deleteWords(ids: number[]): { deleted: number } {
  const db = getDb()
  const unique = [...new Set(ids)]
  if (unique.length === 0) return { deleted: 0 }
  db.exec('BEGIN')
  try {
    const del = db.prepare('DELETE FROM words WHERE id = ?')
    let deleted = 0
    for (const id of unique) {
      const res = del.run(id)
      deleted += Number(res.changes ?? 0)
    }
    db.exec('COMMIT')
    return { deleted }
  } catch (err) {
    db.exec('ROLLBACK')
    log.error('deleteWords failed', { err: String(err) })
    throw new AppError('E_DB')
  }
}

/** 从生词本删除单词：笔记里已记录的关键词快照保留（note_words.word_id 置空） */
export function deleteWord(id: number): { deleted: true } {
  const db = getDb()
  try {
    db.prepare('DELETE FROM words WHERE id = ?').run(id)
    return { deleted: true }
  } catch (err) {
    log.error('deleteWord failed', { err: String(err) })
    throw new AppError('E_DB')
  }
}
