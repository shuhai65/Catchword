import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { afterEach, describe, expect, it } from 'vitest'
import { closeDb, getDb, initDb } from '../../src/main/db/connection'
import { migrations } from '../../src/main/db/migrations'

const PODCAST_TABLES = [
  'podcasts',
  'episodes',
  'episode_progress',
  'episode_transcripts',
  'episode_translations',
  'episode_summaries',
  'episode_queue',
  'episode_downloads',
  'episode_words',
  'listen_daily',
]

function tableNames(): string[] {
  const rows = getDb()
    .prepare("SELECT name FROM sqlite_master WHERE type = 'table'")
    .all() as unknown as { name: string }[]
  return rows.map((row) => row.name)
}

function count(table: string): number {
  const row = getDb().prepare(`SELECT COUNT(*) AS c FROM ${table}`).get() as unknown as {
    c: number
  }
  return row.c
}

afterEach(() => {
  closeDb()
})

describe('DB 迁移（v3 播客模块 / v4 单词卡片复习）', () => {
  it('新库直接迁移到 v5，并建好 10 张播客表与 2 张复习表（含撤销快照列）', () => {
    initDb(':memory:')
    const version = getDb().prepare('PRAGMA user_version').get() as unknown as {
      user_version: number
    }
    expect(version.user_version).toBe(5)
    const names = tableNames()
    for (const table of PODCAST_TABLES) expect(names).toContain(table)
    for (const table of ['word_reviews', 'review_logs']) expect(names).toContain(table)
    const logCols = getDb().prepare('PRAGMA table_info(review_logs)').all() as unknown as {
      name: string
    }[]
    expect(logCols.map((col) => col.name)).toContain('prev_state')
    // 摘词既有表仍在
    for (const table of ['notes', 'words', 'note_words']) expect(names).toContain(table)
  })

  it('v2 库升级到 v3：保留既有笔记与生词，播客表可用且级联删除', () => {
    const dir = mkdtempSync(join(tmpdir(), 'catchword-podcast-mig-'))
    const dbPath = join(dir, 'catchword.db')
    try {
      const legacy = new DatabaseSync(dbPath)
      legacy.exec('PRAGMA foreign_keys = ON')
      for (const migration of migrations.filter((item) => item.version <= 2))
        legacy.exec(migration.up)
      legacy.exec('PRAGMA user_version = 2')
      legacy
        .prepare(
          "INSERT INTO words (lemma, word, phonetic, pos, meaning_zh) VALUES ('quick', 'quick', '/kwɪk/', 'adj.', '快的')",
        )
        .run()
      legacy
        .prepare(
          "INSERT INTO notes (source, original_text, corrected_text, translated_text) VALUES ('input', 'The quick fox.', 'The quick fox.', '这只敏捷的狐狸。')",
        )
        .run()
      legacy
        .prepare(
          "INSERT INTO note_words (note_id, word_id, surface, lemma, phonetic, pos, context_meaning) VALUES (1, 1, 'quick', 'quick', '/kwɪk/', 'adj.', '敏捷的')",
        )
        .run()
      legacy.close()

      initDb(dbPath)
      const version = getDb().prepare('PRAGMA user_version').get() as unknown as {
        user_version: number
      }
      expect(version.user_version).toBe(5)
      expect(count('notes')).toBe(1)
      expect(count('words')).toBe(1)
      expect(count('note_words')).toBe(1)
      for (const table of PODCAST_TABLES) expect(tableNames()).toContain(table)

      getDb()
        .prepare(
          "INSERT INTO podcasts (id, feed_url, title) VALUES ('p1', 'https://example.com/feed.xml', 'Test')",
        )
        .run()
      getDb()
        .prepare(
          "INSERT INTO episodes (id, podcast_id, title, audio_url) VALUES ('e1', 'p1', 'Ep 1', 'https://x/1.mp3')",
        )
        .run()
      getDb()
        .prepare("INSERT INTO episode_progress (episode_id, position_sec) VALUES ('e1', 12.5)")
        .run()
      getDb().prepare("DELETE FROM podcasts WHERE id = 'p1'").run()
      expect(count('episodes')).toBe(0)
      expect(count('episode_progress')).toBe(0)
    } finally {
      closeDb()
      rmSync(dir, { recursive: true, force: true })
    }
  })
})
