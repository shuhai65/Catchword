import { existsSync, unlinkSync } from 'node:fs'
import { resolve, sep } from 'node:path'
import { AppError } from '../../shared/errors'
import { formatMeaning } from '../../shared/meaning-format'
import type {
  NoteDetail,
  NoteDraft,
  NoteSummary,
  SourceType,
  WordItem,
} from '../../shared/types'
import { MAX_WORDS } from '../../shared/types'
import { getDb } from '../db/connection'
import { getPaths } from './paths'
import { log } from './logger'
import { resolveWordbookMeaning } from './word-service'

interface NoteRow {
  id: number
  source: string
  source_lang: string
  target_lang: string
  original_text: string
  ocr_text: string | null
  corrected_text: string
  translated_text: string
  screenshot_path: string | null
  model: string | null
  elapsed_ms: number | null
  created_at: string
}

interface NoteSummaryRow {
  id: number
  source: string
  original_text: string
  translated_text: string
  created_at: string
  word_count: number
}

interface NoteWordRow {
  surface: string
  lemma: string
  phonetic: string
  pos: string
  context_meaning: string
  example: string
  key_rank: number
}

interface ExistingWordRow {
  id: number
  phonetic: string
  pos: string
}

function nowIso(): string {
  return new Date().toISOString()
}

/**
 * 保存一条笔记（单事务，见 docs/03-data-model.md §6）：
 * notes → 逐词 upsert（lookups +1，可关闭）→ note_words 关键词快照。
 * addToWordbook=false 时只写笔记关键词快照，不改动生词本（用于生词已单独保存过的情况）。
 */
export function saveNote(draft: NoteDraft): { id: number } {
  const db = getDb()
  const now = nowIso()
  const words = draft.words.slice(0, MAX_WORDS)
  const addToWordbook = draft.addToWordbook !== false

  db.exec('BEGIN')
  try {
    const inserted = db
      .prepare(
        `INSERT INTO notes (source, original_text, ocr_text, corrected_text, translated_text, screenshot_path, model, elapsed_ms, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        draft.source,
        draft.originalText,
        draft.ocrText ?? null,
        draft.correctedText,
        draft.translatedText,
        draft.screenshotPath ?? null,
        draft.model ?? null,
        draft.elapsedMs ?? null,
        now,
        now,
      )
    const noteId = Number(inserted.lastInsertRowid)

    const findWord = db.prepare('SELECT id, phonetic, pos FROM words WHERE lemma = ?')
    const insertWord = db.prepare(
      `INSERT INTO words (lemma, word, phonetic, pos, meaning_zh, lookups, first_seen_at, last_seen_at)
       VALUES (?, ?, ?, ?, ?, 1, ?, ?)`,
    )
    const touchWord = db.prepare(
      'UPDATE words SET lookups = lookups + 1, last_seen_at = ?, word = ?, phonetic = ?, pos = ?, meaning_zh = ? WHERE id = ?',
    )
    const insertNoteWord = db.prepare(
      `INSERT INTO note_words (note_id, word_id, surface, lemma, phonetic, pos, context_meaning, example, key_rank)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    )

    for (const item of words) {
      const lemma = item.lemma.trim().toLowerCase()
      if (lemma === '') continue
      // 笔记关键词快照保留本句语境义（AI/引擎给出的释义）；生词本按「词典优先」写入
      const contextMeaning = formatMeaning(item.meaning)
      const existing = findWord.get(lemma) as unknown as ExistingWordRow | undefined
      let wordId: number | null = existing ? existing.id : null
      if (addToWordbook) {
        const resolved = resolveWordbookMeaning(lemma, item.meaning)
        const phonetic = item.phonetic !== '' ? item.phonetic : resolved.phonetic
        const pos = item.pos !== '' ? item.pos : resolved.pos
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
          const res = insertWord.run(lemma, item.surface, phonetic, pos, resolved.meaning, now, now)
          wordId = Number(res.lastInsertRowid)
        }
      }
      // 关键词快照独立于生词本：删除生词或删除笔记都不会破坏另一侧的数据
      insertNoteWord.run(
        noteId,
        wordId,
        item.surface,
        lemma,
        item.phonetic,
        item.pos,
        contextMeaning,
        item.example,
        item.keyRank,
      )
    }

    db.exec('COMMIT')
    return { id: noteId }
  } catch (err) {
    db.exec('ROLLBACK')
    log.error('saveNote failed', { err: String(err) })
    throw new AppError('E_DB')
  }
}

export function listNotes(params: {
  query?: string
  limit: number
  offset: number
}): { items: NoteSummary[]; total: number } {
  const db = getDb()
  const query = params.query?.trim() ?? ''
  const where = query === '' ? '' : 'WHERE (n.original_text LIKE ? OR n.corrected_text LIKE ? OR n.translated_text LIKE ?)'
  const args = query === '' ? [] : [`%${query}%`, `%${query}%`, `%${query}%`]

  const totalRow = db
    .prepare(`SELECT COUNT(*) AS total FROM notes n ${where}`)
    .get(...args) as unknown as { total: number } | undefined
  const rows = db
    .prepare(
      `SELECT n.id, n.source, n.original_text, n.translated_text, n.created_at,
              (SELECT COUNT(*) FROM note_words nw WHERE nw.note_id = n.id) AS word_count
       FROM notes n ${where}
       ORDER BY n.created_at DESC, n.id DESC
       LIMIT ? OFFSET ?`,
    )
    .all(...args, params.limit, params.offset) as unknown as NoteSummaryRow[]

  return {
    total: totalRow?.total ?? 0,
    items: rows.map((row) => ({
      id: row.id,
      source: row.source as SourceType,
      originalText: row.original_text,
      translatedText: row.translated_text,
      wordCount: Number(row.word_count),
      createdAt: row.created_at,
    })),
  }
}

export function getNote(id: number): NoteDetail {
  const db = getDb()
  const row = db.prepare('SELECT * FROM notes WHERE id = ?').get(id) as unknown as NoteRow | undefined
  if (!row) throw new AppError('E_VALIDATION', '笔记不存在')
  const wordRows = db
    .prepare(
      `SELECT surface, lemma, phonetic, pos, context_meaning, example, key_rank
       FROM note_words WHERE note_id = ? ORDER BY key_rank ASC, id ASC`,
    )
    .all(id) as unknown as NoteWordRow[]

  const words: WordItem[] = wordRows.map((w) => ({
    surface: w.surface,
    lemma: w.lemma,
    phonetic: w.phonetic,
    pos: w.pos,
    meaning: formatMeaning(w.context_meaning),
    example: w.example,
    keyRank: Number(w.key_rank),
  }))

  return {
    id: row.id,
    source: row.source as SourceType,
    sourceLang: row.source_lang,
    targetLang: row.target_lang,
    originalText: row.original_text,
    ocrText: row.ocr_text,
    correctedText: row.corrected_text,
    translatedText: row.translated_text,
    screenshotPath: row.screenshot_path,
    model: row.model,
    elapsedMs: row.elapsed_ms,
    createdAt: row.created_at,
    words,
  }
}

/**
 * 删除笔记：级联删 note_words 与截图文件；生词本里的单词不受影响（笔记与生词本已解耦）
 */
export function deleteNote(id: number): { deleted: true } {
  const db = getDb()
  try {
    const row = db.prepare('SELECT screenshot_path FROM notes WHERE id = ?').get(id) as unknown as
      | { screenshot_path: string | null }
      | undefined
    if (!row) throw new AppError('E_VALIDATION', '笔记不存在')

    db.prepare('DELETE FROM notes WHERE id = ?').run(id)
    if (row.screenshot_path) removeScreenshot(row.screenshot_path)
    return { deleted: true }
  } catch (err) {
    if (err instanceof AppError) throw err
    log.error('deleteNote failed', { err: String(err) })
    throw new AppError('E_DB')
  }
}

/** 批量删除笔记（单事务）：只删笔记、关联快照与截图，不影响生词本；返回实际删除条数 */
export function deleteNotes(ids: number[]): { deleted: number } {
  const db = getDb()
  const unique = [...new Set(ids)]
  if (unique.length === 0) return { deleted: 0 }
  let deleted = 0
  const screenshots: string[] = []
  db.exec('BEGIN')
  try {
    const find = db.prepare('SELECT screenshot_path FROM notes WHERE id = ?')
    const del = db.prepare('DELETE FROM notes WHERE id = ?')
    for (const id of unique) {
      const row = find.get(id) as unknown as { screenshot_path: string | null } | undefined
      if (!row) continue
      del.run(id)
      if (row.screenshot_path) screenshots.push(row.screenshot_path)
      deleted += 1
    }
    db.exec('COMMIT')
  } catch (err) {
    db.exec('ROLLBACK')
    log.error('deleteNotes failed', { err: String(err) })
    throw new AppError('E_DB')
  }
  for (const path of screenshots) removeScreenshot(path)
  return { deleted }
}

/** 所有被笔记引用的截图路径（清理孤儿截图用） */
export function listReferencedScreenshotPaths(): string[] {
  const db = getDb()
  const rows = db
    .prepare(
      "SELECT DISTINCT screenshot_path FROM notes WHERE screenshot_path IS NOT NULL AND screenshot_path <> ''",
    )
    .all() as unknown as { screenshot_path: string }[]
  return rows.map((row) => row.screenshot_path)
}

export interface NoteExportRow {
  createdAt: string
  source: SourceType
  originalText: string
  translatedText: string
  screenshotPath: string
  words: Array<{ lemma: string; meaning: string }>
}

/** 导出用：全部笔记（时间倒序）及其关键词（按 key_rank） */
export function listNotesForExport(): NoteExportRow[] {
  const db = getDb()
  const noteRows = db
    .prepare(
      `SELECT id, source, original_text, translated_text, screenshot_path, created_at
       FROM notes ORDER BY created_at DESC, id DESC`,
    )
    .all() as unknown as Array<{
    id: number
    source: string
    original_text: string
    translated_text: string
    screenshot_path: string | null
    created_at: string
  }>
  const wordStmt = db.prepare(
    `SELECT lemma, context_meaning FROM note_words WHERE note_id = ? ORDER BY key_rank ASC, id ASC`,
  )
  return noteRows.map((row) => {
    const words = wordStmt.all(row.id) as unknown as Array<{ lemma: string; context_meaning: string }>
    return {
      createdAt: row.created_at,
      source: row.source as SourceType,
      originalText: row.original_text,
      translatedText: row.translated_text,
      screenshotPath: row.screenshot_path ?? '',
      words: words.map((word) => ({
        lemma: word.lemma,
        meaning: formatMeaning(word.context_meaning),
      })),
    }
  })
}

function removeScreenshot(screenshotPath: string): void {
  try {
    const root = resolve(getPaths().screenshots)
    const target = resolve(screenshotPath)
    if (target !== root && !target.startsWith(root + sep)) return
    if (existsSync(target)) unlinkSync(target)
  } catch (err) {
    log.warn('remove screenshot failed', { err: String(err) })
  }
}
