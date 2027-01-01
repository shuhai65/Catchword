import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { closeDb, getDb, initDb } from '../../src/main/db/connection'
import { ensureDirs } from '../../src/main/services/paths'
import { setHttpFetchForTest } from '../../src/main/services/http'
import { getNote, saveNote } from '../../src/main/services/note-service'
import { addWords, listWords, refreshWordMeaningsFromDictionary } from '../../src/main/services/word-service'
import {
  cleanDictionaryTranslation,
  closeDictionaryHandles,
  downloadDictionary,
  listDictionaries,
  lookupWord,
  removeDictionary,
} from '../../src/main/services/dictionary-service'

const SAMPLE_CSV =
  'word,phonetic,definition,translation,pos,collins,oxford,tag,bnc,frq,exchange,detail,audio\n' +
  'hello,həˈləʊ,,"int. 你好\nn. 问候",,,,,,,,,,\n' +
  'exacerbate,ɪɡˈzæsəbeɪt,,"vt. 加剧; 恶化\n[网络] 激怒",,,,,,,,,,\n' +
  'no-translation,,, ,,,,,,,,,\n'

const dirs: string[] = []

function setup(): void {
  const root = mkdtempSync(join(tmpdir(), 'catchword-dict-'))
  dirs.push(root)
  ensureDirs(root)
}

afterEach(() => {
  setHttpFetchForTest(null)
  vi.unstubAllGlobals()
  closeDb()
  closeDictionaryHandles()
  while (dirs.length > 0) {
    const dir = dirs.pop()
    if (dir) rmSync(dir, { recursive: true, force: true })
  }
})

describe('词典下载、查询与删除', () => {
  it('初始状态：未安装', () => {
    setup()
    const status = listDictionaries()
    expect(status).toHaveLength(1)
    expect(status[0]).toMatchObject({ id: 'ecdict', installed: false, entries: 0 })
    expect(lookupWord('hello')).toBeNull()
  })

  it('下载并建立索引后可查询音标与释义（多行释义合并并截断）', async () => {
    setup()
    setHttpFetchForTest(async () => new Response(SAMPLE_CSV, { status: 200 }))
    const events: Array<{ phase: string; percent: number }> = []
    const status = await downloadDictionary('ecdict', (p) => events.push({ phase: p.phase, percent: p.percent }))
    expect(status[0]).toMatchObject({ id: 'ecdict', installed: true, entries: 2, downloading: false })
    expect(events.some((e) => e.phase === 'download')).toBe(true)
    expect(events.some((e) => e.phase === 'index')).toBe(true)

    expect(lookupWord('Hello')).toEqual({
      phonetic: '/həˈləʊ/',
      translation: 'int. 你好；n. 问候',
    })
    expect(lookupWord('exacerbate')?.translation).toBe('vt. 加剧，恶化，激怒')
    expect(lookupWord('unknown')).toBeNull()
  })

  it('删除后状态恢复未安装', async () => {
    setup()
    setHttpFetchForTest(async () => new Response(SAMPLE_CSV, { status: 200 }))
    await downloadDictionary('ecdict', () => {})
    expect(lookupWord('hello')).not.toBeNull()
    const status = removeDictionary('ecdict')
    expect(status[0].installed).toBe(false)
    expect(lookupWord('hello')).toBeNull()
  })

  it('HTTP 失败时报错且不留下已安装状态', async () => {
    setup()
    setHttpFetchForTest(async () => new Response('not found', { status: 404 }))
    await expect(downloadDictionary('ecdict', () => {})).rejects.toThrow(/词典下载失败/)
    expect(listDictionaries()[0].installed).toBe(false)
  })

  it('未知词典 id 抛错', async () => {
    setup()
    await expect(downloadDictionary('nope', () => {})).rejects.toThrow(/词典不存在/)
  })

  it('cleanDictionaryTranslation 统一释义格式并限长', () => {
    expect(cleanDictionaryTranslation('a\nb\nc')).toBe('a；b；c')
    expect(cleanDictionaryTranslation('n. 激怒, 刺激\\n[医] 激发[作用]')).toBe('n. 激怒，刺激，激发（作用）')
    expect(cleanDictionaryTranslation('  ')).toBe('')
    expect(cleanDictionaryTranslation('x'.repeat(120)).length).toBeLessThanOrEqual(80)
  })

  it('生词本词典优先：保存时用词典释义，笔记保留语境义，历史词条可刷新', async () => {
    setup()
    setHttpFetchForTest(async () => new Response(SAMPLE_CSV, { status: 200 }))
    await downloadDictionary('ecdict', () => {})
    initDb(':memory:')

    // 只保存单词：即使传入 AI 释义，词典查得到就用词典释义，并补词性
    addWords([
      { surface: 'hello', lemma: 'hello', phonetic: '', pos: '', meaning: 'AI 你好', example: '', keyRank: 0 },
    ])
    let words = listWords({ limit: 10, offset: 0 })
    expect(words.items[0]).toMatchObject({ lemma: 'hello', meaningZh: 'int. 你好；n. 问候', pos: 'int.' })

    // 保存笔记：生词本用词典释义，笔记关键词快照保留本句语境义
    const { id } = saveNote({
      source: 'input',
      originalText: 'Hello world',
      correctedText: 'Hello world',
      translatedText: '你好世界',
      words: [
        {
          surface: 'Hello',
          lemma: 'hello',
          phonetic: '',
          pos: 'int.',
          meaning: '你好',
          example: '',
          keyRank: 0,
        },
      ],
    })
    expect(getNote(id).words[0].meaning).toBe('你好')
    words = listWords({ query: 'hello', limit: 10, offset: 0 })
    expect(words.items[0].meaningZh).toBe('int. 你好；n. 问候')

    // 历史词条刷新：把已有释义改回旧的 AI 释义，再刷新应恢复词典释义
    getDb().prepare("UPDATE words SET meaning_zh = 'AI 你好' WHERE lemma = 'hello'").run()
    expect(refreshWordMeaningsFromDictionary()).toEqual({ updated: 1 })
    expect(listWords({ query: 'hello', limit: 10, offset: 0 }).items[0].meaningZh).toBe('int. 你好；n. 问候')
    // 词典里没有的词保持原样
    addWords([
      { surface: 'unknownword', lemma: 'unknownword', phonetic: '', pos: 'n.', meaning: '未知词', example: '', keyRank: 0 },
    ])
    expect(refreshWordMeaningsFromDictionary()).toEqual({ updated: 0 })
    expect(listWords({ query: 'unknownword', limit: 10, offset: 0 }).items[0].meaningZh).toBe('未知词')
  })
})
