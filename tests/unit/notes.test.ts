import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { closeDb, getDb, initDb } from '../../src/main/db/connection'
import {
  deleteNote,
  deleteNotes,
  getNote,
  listNotes,
  listNotesForExport,
  saveNote,
} from '../../src/main/services/note-service'
import {
  addWords,
  deleteWord,
  deleteWords,
  listWords,
  listWordsForExport,
  normalizeStoredMeanings,
} from '../../src/main/services/word-service'
import type { NoteDraft, WordItem } from '../../src/shared/types'

function word(surface: string, lemma: string, meaning: string, keyRank: number): WordItem {
  return { surface, lemma, phonetic: '/x/', pos: 'n.', meaning, example: `Example of ${surface}.`, keyRank }
}

function draft(overrides: Partial<NoteDraft> = {}): NoteDraft {
  return {
    source: 'input',
    originalText: 'The quick brown fox jumps over the lazy dog.',
    correctedText: 'The quick brown fox jumps over the lazy dog.',
    translatedText: '敏捷的棕色狐狸跳过了懒狗。',
    model: 'test-model',
    elapsedMs: 123,
    words: [word('quick', 'quick', '敏捷的', 0), word('jumps', 'jump', '跳', 1)],
    ...overrides,
  }
}

beforeEach(() => {
  initDb(':memory:')
})

afterEach(() => {
  closeDb()
})

describe('noteService', () => {
  it('保存后可以按 id 读出完整笔记与生词', () => {
    const { id } = saveNote(draft())
    const note = getNote(id)
    expect(note.originalText).toBe(draft().originalText)
    expect(note.translatedText).toBe(draft().translatedText)
    expect(note.model).toBe('test-model')
    expect(note.words).toHaveLength(2)
    expect(note.words[0]).toMatchObject({ surface: 'quick', lemma: 'quick', meaning: '敏捷的', keyRank: 0 })
    expect(note.createdAt).toMatch(/^\d{4}-\d{2}-\d{2}T/)
  })

  it('列表按时间倒序，并支持关键字搜索', () => {
    saveNote(draft())
    saveNote(
      draft({
        originalText: 'Hello world',
        correctedText: 'Hello world',
        translatedText: '你好世界',
        words: [],
      }),
    )
    const all = listNotes({ limit: 10, offset: 0 })
    expect(all.total).toBe(2)
    expect(all.items[0].originalText).toBe('Hello world')

    const searched = listNotes({ query: 'fox', limit: 10, offset: 0 })
    expect(searched.total).toBe(1)
    expect(searched.items[0].originalText).toContain('fox')
  })

  it('重复保存同一生词时合并：lookups 递增、note_words 不重复建词', () => {
    saveNote(draft())
    saveNote(draft())
    const words = listWords({ limit: 50, offset: 0 })
    expect(words.total).toBe(2)
    expect(words.items.every((w) => w.lookups === 2)).toBe(true)
    const noteWords = getDb().prepare('SELECT COUNT(*) AS c FROM note_words').get() as unknown as { c: number }
    expect(Number(noteWords.c)).toBe(4)
  })

  it('同一 lemma 的不同词形合并为一条，并更新最近语境义', () => {
    saveNote(draft())
    saveNote(draft({ words: [word('jumped', 'jump', '跳跃', 0)] }))
    const words = listWords({ query: 'jump', limit: 10, offset: 0 })
    expect(words.total).toBe(1)
    expect(words.items[0]).toMatchObject({ lemma: 'jump', word: 'jumped', meaningZh: '跳跃', lookups: 2 })
  })

  it('删除笔记：只删笔记与关联快照，生词本里的单词保留且次数不变', () => {
    const first = saveNote(draft())
    const second = saveNote(draft())

    deleteNote(first.id)
    expect(listNotes({ limit: 10, offset: 0 }).total).toBe(1)
    const afterFirst = listWords({ limit: 50, offset: 0 })
    expect(afterFirst.total).toBe(2)
    expect(afterFirst.items.every((w) => w.lookups === 2)).toBe(true)

    deleteNote(second.id)
    expect(listNotes({ limit: 10, offset: 0 }).total).toBe(0)
    // 笔记删光了，生词本依然保留
    expect(listWords({ limit: 50, offset: 0 }).total).toBe(2)
    expect(listWords({ limit: 50, offset: 0 }).items.every((w) => w.lookups === 2)).toBe(true)
    expect(() => getNote(first.id)).toThrow()
  })

  it('删除不存在的笔记会抛出业务错误', () => {
    expect(() => deleteNote(999)).toThrow(/笔记不存在/)
  })

  it('批量删除笔记：返回实际删除条数，生词本不受影响', () => {
    const a = saveNote(draft())
    const b = saveNote(draft())
    saveNote(draft())
    expect(deleteNotes([a.id, b.id, 999])).toEqual({ deleted: 2 })
    expect(listNotes({ limit: 10, offset: 0 }).total).toBe(1)
    expect(listWords({ limit: 50, offset: 0 }).total).toBe(2)
  })
})

describe('wordService', () => {
  it('删除生词只删生词本条目，笔记详情里的关键词快照保留', () => {
    const { id } = saveNote(draft())
    const words = listWords({ limit: 50, offset: 0 })
    expect(words.total).toBe(2)

    deleteWord(words.items[0].id)
    expect(listWords({ limit: 50, offset: 0 }).total).toBe(1)
    const note = getNote(id)
    expect(note.words).toHaveLength(2)
    expect(note.words[0]).toMatchObject({ surface: 'quick', lemma: 'quick', meaning: '敏捷的' })
  })

  it('批量删除生词：只删生词本条目，笔记关键词快照保留', () => {
    const { id } = saveNote(draft())
    const words = listWords({ limit: 50, offset: 0 })
    expect(deleteWords(words.items.map((w) => w.id))).toEqual({ deleted: 2 })
    expect(listWords({ limit: 50, offset: 0 }).total).toBe(0)
    expect(getNote(id).words).toHaveLength(2)
  })

  it('只保存单词（addWords）：写入生词本但不创建笔记', () => {
    const res = addWords([word('quick', 'quick', '敏捷的', 0), word('jumps', 'jump', '跳', 1)])
    expect(res).toEqual({ saved: 2 })
    expect(listWords({ limit: 50, offset: 0 }).total).toBe(2)
    expect(listNotes({ limit: 10, offset: 0 }).total).toBe(0)

    // 再次保存同一词：lookups 递增，不重复建词
    addWords([word('quick', 'quick', '敏捷的', 0)])
    const quick = listWords({ query: 'quick', limit: 10, offset: 0 })
    expect(quick.total).toBe(1)
    expect(quick.items[0].lookups).toBe(2)
  })

  it('保存笔记时 addToWordbook=false：只记录关键词快照，不改动生词本', () => {
    addWords([word('quick', 'quick', '敏捷的', 0)])
    const { id } = saveNote(draft({ addToWordbook: false }))
    const note = getNote(id)
    expect(note.words).toHaveLength(2)
    expect(note.words[1]).toMatchObject({ surface: 'jumps', lemma: 'jump', meaning: '跳' })
    // 生词本里仍只有之前单独保存的 quick，且次数没有因保存笔记而增加
    const words = listWords({ limit: 50, offset: 0 })
    expect(words.total).toBe(1)
    expect(words.items[0]).toMatchObject({ lemma: 'quick', lookups: 1 })
  })

  it('导出数据：笔记含关键词快照，生词含最近例句', () => {
    const { id } = saveNote(draft())
    const notes = listNotesForExport()
    expect(id).toBeGreaterThan(0)
    expect(notes).toHaveLength(1)
    expect(notes[0]).toMatchObject({ source: 'input', originalText: draft().originalText })
    expect(notes[0].words).toEqual([
      { lemma: 'quick', meaning: '敏捷的' },
      { lemma: 'jump', meaning: '跳' },
    ])
    const words = listWordsForExport()
    expect(words.map((w) => w.lemma).sort()).toEqual(['jump', 'quick'])
    expect(words.find((w) => w.lemma === 'quick')?.example).toBe('Example of quick.')
  })

  it('保存笔记时清洗释义，生词本与笔记详情读出统一格式', () => {    const raw = 'n. 激怒, 刺激, 挑拨\\n[医] 激发[作用]'
    const { id } = saveNote(draft({ words: [word('provocations', 'provocation', raw, 0)] }))
    expect(getNote(id).words[0].meaning).toBe('n. 激怒，刺激，挑拨，激发（作用）')
    expect(listWords({ limit: 10, offset: 0 }).items[0].meaningZh).toBe('n. 激怒，刺激，挑拨，激发（作用）')
  })

  it('normalizeStoredMeanings 清洗历史原始释义（幂等）', () => {    const raw = 'n. 激怒, 刺激, 挑拨\\n[医] 激发[作用]'
    saveNote(draft({ words: [word('provocations', 'provocation', '激怒', 0)] }))
    const db = getDb()
    db.prepare('UPDATE words SET meaning_zh = ?').run(raw)
    db.prepare('UPDATE note_words SET context_meaning = ?').run(raw)

    expect(normalizeStoredMeanings()).toBe(2)
    expect(normalizeStoredMeanings()).toBe(0)
    expect(listWords({ limit: 10, offset: 0 }).items[0].meaningZh).toBe('n. 激怒，刺激，挑拨，激发（作用）')
    expect(getNote(1).words[0].meaning).toBe('n. 激怒，刺激，挑拨，激发（作用）')
  })
})

describe('迁移 v2（note_words 关键词快照）', () => {
  it('从 v1 升级时保留既有笔记关键词的 lemma/音标/词性快照', () => {
    const dir = mkdtempSync(join(tmpdir(), 'catchword-mig-'))
    const file = join(dir, 'test.db')
    try {
      // 构造一个 v1 结构的库并写入一条笔记 + 一个生词
      const raw = new DatabaseSync(file)
      raw.exec(`
        CREATE TABLE notes (
          id INTEGER PRIMARY KEY AUTOINCREMENT, source TEXT NOT NULL, source_lang TEXT NOT NULL DEFAULT 'en',
          target_lang TEXT NOT NULL DEFAULT 'zh-CN', original_text TEXT NOT NULL, ocr_text TEXT,
          corrected_text TEXT NOT NULL, translated_text TEXT NOT NULL, screenshot_path TEXT, model TEXT,
          elapsed_ms INTEGER, starred INTEGER NOT NULL DEFAULT 0, created_at TEXT NOT NULL DEFAULT 'x',
          updated_at TEXT NOT NULL DEFAULT 'x'
        );
        CREATE TABLE words (
          id INTEGER PRIMARY KEY AUTOINCREMENT, lemma TEXT NOT NULL UNIQUE, word TEXT NOT NULL,
          phonetic TEXT NOT NULL DEFAULT '', pos TEXT NOT NULL DEFAULT '', meaning_zh TEXT NOT NULL,
          lookups INTEGER NOT NULL DEFAULT 1, first_seen_at TEXT NOT NULL DEFAULT 'x', last_seen_at TEXT NOT NULL DEFAULT 'x'
        );
        CREATE TABLE note_words (
          note_id INTEGER NOT NULL REFERENCES notes(id) ON DELETE CASCADE,
          word_id INTEGER NOT NULL REFERENCES words(id) ON DELETE CASCADE,
          surface TEXT NOT NULL, context_meaning TEXT NOT NULL, example TEXT NOT NULL DEFAULT '',
          key_rank INTEGER NOT NULL DEFAULT 0, PRIMARY KEY (note_id, word_id)
        );
        INSERT INTO notes (id, source, original_text, corrected_text, translated_text) VALUES (1, 'input', 'The quick fox', 'The quick fox', '敏捷的狐狸');
        INSERT INTO words (id, lemma, word, phonetic, pos, meaning_zh) VALUES (1, 'quick', 'quick', '/kwik/', 'adj.', '敏捷的');
        INSERT INTO note_words (note_id, word_id, surface, context_meaning, example, key_rank) VALUES (1, 1, 'quick', '敏捷的', 'The quick fox', 0);
        PRAGMA user_version = 1;
      `)
      raw.close()

      initDb(file)
      const note = getNote(1)
      expect(note.words).toHaveLength(1)
      expect(note.words[0]).toMatchObject({
        surface: 'quick',
        lemma: 'quick',
        phonetic: '/kwik/',
        pos: 'adj.',
        meaning: '敏捷的',
      })
      // 删除生词后快照仍在
      deleteWord(1)
      expect(getNote(1).words[0]).toMatchObject({ lemma: 'quick', meaning: '敏捷的' })
    } finally {
      closeDb()
      rmSync(dir, { recursive: true, force: true })
    }
  })
})
