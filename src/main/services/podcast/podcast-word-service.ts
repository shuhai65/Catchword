import { getDb } from '../../db/connection'
import { AppError } from '../../../shared/errors'
import { formatMeaning } from '../../../shared/meaning-format'
import type { PodcastWordAddRequest } from '../../../shared/podcast/types'
import { normalizePos } from '../../../shared/word-format'
import { log } from '../logger'
import { resolveWordbookMeaning } from '../word-service'

/**
 * 播客生词入共享生词本（`podcast:wordAdd`，见 docs/02 D55 / 04 §10.2）：
 * words upsert（lookups + 1，词典优先释义）+ episode_words 快照（surface/lemma/pos/释义/例句/start_ms）。
 */
export function addPodcastWord(req: PodcastWordAddRequest): { saved: true; wordId: number } {
  const db = getDb()
  const episode = db.prepare('SELECT id FROM episodes WHERE id = ?').get(req.episodeId) as unknown as
    | { id: string }
    | undefined
  if (!episode) throw new AppError('E_VALIDATION', '单集不存在')

  const surface = req.surface.trim()
  const lemma = (req.lemma.trim() || surface).toLowerCase()
  if (lemma === '') throw new AppError('E_VALIDATION', '单词不能为空')

  const now = new Date().toISOString()
  db.exec('BEGIN')
  try {
    const existing = db.prepare('SELECT id, phonetic, pos FROM words WHERE lemma = ?').get(lemma) as unknown as
      | { id: number; phonetic: string; pos: string }
      | undefined
    const resolved = resolveWordbookMeaning(lemma, req.meaning)
    const phonetic = req.phonetic.trim() !== '' ? req.phonetic.trim() : (existing?.phonetic ?? resolved.phonetic)
    const pos =
      req.pos.trim() !== '' ? normalizePos(req.pos.trim()) : (existing?.pos ?? resolved.pos)

    let wordId: number
    if (existing) {
      db.prepare(
        'UPDATE words SET lookups = lookups + 1, last_seen_at = ?, word = ?, phonetic = ?, pos = ?, meaning_zh = ? WHERE id = ?',
      ).run(now, surface || lemma, phonetic, pos, resolved.meaning, existing.id)
      wordId = existing.id
    } else {
      const res = db
        .prepare(
          `INSERT INTO words (lemma, word, phonetic, pos, meaning_zh, lookups, first_seen_at, last_seen_at)
           VALUES (?, ?, ?, ?, ?, 1, ?, ?)`,
        )
        .run(lemma, surface || lemma, phonetic, pos, resolved.meaning, now, now)
      wordId = Number(res.lastInsertRowid)
    }

    db.prepare(
      `INSERT INTO episode_words (episode_id, word_id, surface, lemma, phonetic, pos, context_meaning, example, start_ms, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    ).run(
      req.episodeId,
      wordId,
      surface || lemma,
      lemma,
      phonetic,
      pos,
      formatMeaning(req.meaning),
      req.example.trim(),
      Math.max(0, Math.round(req.startMs)),
      now,
    )
    db.exec('COMMIT')
    return { saved: true, wordId }
  } catch (err) {
    db.exec('ROLLBACK')
    if (err instanceof AppError) throw err
    log.error('addPodcastWord failed', { episodeId: req.episodeId, err: String(err) })
    throw new AppError('E_DB')
  }
}
