import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'

vi.mock('electron', () => ({
  app: { isPackaged: false, getAppPath: () => process.cwd() },
  BrowserWindow: { getAllWindows: () => [] },
  nativeImage: { createFromPath: () => ({ isEmpty: () => true }) },
  safeStorage: {
    isEncryptionAvailable: () => true,
    encryptString: (plain: string) => Buffer.from(`enc:${plain}`, 'utf8'),
    decryptString: (buf: Buffer) => buf.toString('utf8').replace(/^enc:/, ''),
  },
}))

import { closeDb, getDb, initDb } from '../../src/main/db/connection'
import { setHttpFetchForTest, type HttpFetch } from '../../src/main/services/http'
import { ensureDirs } from '../../src/main/services/paths'
import { initSettings, updateSettings } from '../../src/main/services/settings-service'
import {
  cancelTranslate,
  getTranslation,
  startTranslate,
} from '../../src/main/services/podcast/podcast-translate-service'
import { addPodcastWord } from '../../src/main/services/podcast/podcast-word-service'
import { saveNote } from '../../src/main/services/note-service'
import { listWords } from '../../src/main/services/word-service'
import { AppError } from '../../src/shared/errors'
import {
  buildKeywordMessages,
  buildSummaryFinalMessages,
  buildSummaryNotesMessages,
  buildTranslationMessages,
  tidyBullets,
} from '../../src/shared/podcast/prompts'
import { splitSummaryChunks } from '../../src/shared/podcast/summary-chunks'
import { alignCached, normText, textHash } from '../../src/shared/podcast/translation-align'
import {
  parseKeywordArray,
  parseKeywordEntries,
  parseKeywordEntry,
  parseTranslationArray,
} from '../../src/shared/podcast/translate-parse'
import type { Cue } from '../../src/shared/podcast/types'

function jsonResponse(data: unknown, status = 200): Response {
  return new Response(JSON.stringify(data), { status, headers: { 'content-type': 'application/json' } })
}

function sseResponse(chunks: string[]): Response {
  const encoder = new TextEncoder()
  const stream = new ReadableStream<Uint8Array>({
    start(controller) {
      for (const chunk of chunks) {
        controller.enqueue(
          encoder.encode(`data: ${JSON.stringify({ choices: [{ delta: { content: chunk } }] })}\n\n`),
        )
      }
      controller.enqueue(encoder.encode('data: [DONE]\n\n'))
      controller.close()
    },
  })
  return new Response(stream, { status: 200, headers: { 'content-type': 'text/event-stream' } })
}

let root = ''

function makeLlmFetch(state: { lastBody?: Record<string, unknown> }): HttpFetch {
  return async (_url, init) => {
    const body = JSON.parse(String(init?.body ?? '{}')) as {
      stream?: boolean
      model?: string
      messages?: Array<{ role: string; content: string }>
    }
    state.lastBody = body as Record<string, unknown>
    const system = body.messages?.[0]?.content ?? ''
    const user = body.messages?.[1]?.content ?? ''
    if (body.stream) {
      if (system.includes('生词标注引擎')) {
        const count = Number(/输出 (\d+) 个元素/.exec(user)?.[1] ?? '1')
        const arr = Array.from({ length: count }, (_, i) =>
          i === 0 ? '1|ephemeral adj. /ɪˈfemərəl/ 短暂的' : `${i + 1}|`,
        )
        const text = JSON.stringify(arr)
        return sseResponse([text.slice(0, 12), text.slice(12)])
      }
      const count = Number(/输出长度为 (\d+) 的 JSON 数组/.exec(user)?.[1] ?? '1')
      const arr = Array.from({ length: count }, (_, i) => `译文${i + 1}`)
      const text = JSON.stringify(arr)
      return sseResponse([text.slice(0, 10), text.slice(10)])
    }
    if (system.includes('字幕整理助手')) {
      return jsonResponse({ choices: [{ message: { content: '- 要点一\n- 要点二' } }] })
    }
    return jsonResponse({ choices: [{ message: { content: '【一句话】测试总结\n- - 要点甲\n-- 要点乙\n* 能拿走的甲' } }] })
  }
}

function cuesJson(count: number): string {
  const cues: Cue[] = Array.from({ length: count }, (_, i) => ({
    startMs: i * 1000,
    endMs: i * 1000 + 900,
    text: `Line number ${i + 1}.`,
  }))
  return JSON.stringify(cues)
}

function setup(fetchImpl: HttpFetch): void {
  root = mkdtempSync(join(tmpdir(), 'catchword-translate-'))
  const paths = ensureDirs(root)
  initDb(join(paths.data, 'catchword.db'))
  initSettings(root)
  updateSettings({ llm: { baseUrl: 'https://api.example.com/v1', model: 'mock-llm', apiKey: 'sk-test' } })
  setHttpFetchForTest(fetchImpl)
  const db = getDb()
  db.prepare("INSERT INTO podcasts (id, feed_url, title) VALUES ('p1', 'https://example.com/feed.xml', 'Test Show')").run()
  const insertEp = db.prepare(
    'INSERT INTO episodes (id, podcast_id, title, audio_url, duration_sec, published_at) VALUES (?, ?, ?, ?, ?, ?)',
  )
  const insertTr = db.prepare(
    'INSERT INTO episode_transcripts (episode_id, source, format, cues_json, model) VALUES (?, ?, ?, ?, ?)',
  )
  insertEp.run('e1', 'p1', 'Ep 1', 'https://cdn.example.com/1.mp3', 30, '2026-01-03T00:00:00.000Z')
  insertTr.run('e1', 'feed', 'vtt', cuesJson(3), '')
  insertEp.run('e2', 'p1', 'Ep 2', 'https://cdn.example.com/2.mp3', 60, '2026-01-02T00:00:00.000Z')
  insertTr.run('e2', 'feed', 'vtt', cuesJson(50), '')
  insertEp.run('e3', 'p1', 'Ep 3', 'https://cdn.example.com/3.mp3', 60, '2026-01-01T00:00:00.000Z')
  insertTr.run('e3', 'feed', 'vtt', cuesJson(50), '')
  insertEp.run('e4', 'p1', 'No transcript', 'https://cdn.example.com/4.mp3', 60, '2025-12-31T00:00:00.000Z')
}

async function waitFor(condition: () => boolean, timeoutMs = 4000): Promise<void> {
  const started = Date.now()
  while (!condition()) {
    if (Date.now() - started > timeoutMs) throw new Error('waitFor timeout')
    await new Promise((resolve) => setTimeout(resolve, 10))
  }
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms))
}

afterEach(() => {
  cancelTranslate('e1')
  cancelTranslate('e2')
  cancelTranslate('e3')
  cancelTranslate('e4')
  setHttpFetchForTest(null)
  closeDb()
  if (root !== '') {
    rmSync(root, { recursive: true, force: true })
    root = ''
  }
})

describe('prompt 与输出解析（纯函数）', () => {
  it('buildTranslationMessages / buildKeywordMessages / buildSummaryFinalMessages / tidyBullets', () => {
    const full = buildTranslationMessages(['Hello.', 'World.'])
    expect(full[0].content).toContain('播客字幕翻译引擎')
    expect(full[1].content).toContain('输出长度为 2 的 JSON 数组')
    expect(full[1].content).toContain('1. Hello.\n2. World.')

    const keyword = buildKeywordMessages(['Hello world.'], 'cet4')
    expect(keyword[0].content).toContain('英语生词标注引擎')
    expect(keyword[0].content).toContain('大学四级')
    expect(keyword[0].content).toContain('约 4500 词')
    expect(keyword[1].content).toContain('输出 1 个元素')

    const notes = buildSummaryNotesMessages('[00:00] Hi', 1, 2)
    expect(notes[1].content).toContain('这是第 1/2 段字幕')

    const final = buildSummaryFinalMessages({
      showTitle: 'Show',
      episodeTitle: 'Ep',
      material: '- a',
      focus: '要点速览',
      userPrompt: '多列数字',
    })
    expect(final[1].content).toContain('节目：Show')
    expect(final[1].content).toContain('请侧重：要点速览')
    expect(final[1].content).toContain('多列数字')
    expect(tidyBullets('- - a\n-- b\n* c\n正常')).toBe('· a\n· b\n· c\n正常')
  })

  it('parseTranslationArray：JSON / 围栏 / 缺条补齐 / 去序号 / 裸引号降级 / 按行降级', () => {
    expect(parseTranslationArray('["甲","乙"]', 2)).toEqual(['甲', '乙'])
    expect(parseTranslationArray('```json\n["甲","乙"]\n```', 2)).toEqual(['甲', '乙'])
    expect(parseTranslationArray('["甲"]', 3)).toEqual(['甲', '', ''])
    expect(parseTranslationArray('["1. 甲","2、乙"]', 2)).toEqual(['甲', '乙'])
    // JSON 非法（字符串里带裸换行）：扫出双引号片段，保持位置不整体前移
    expect(parseTranslationArray('["甲\n乙", "丙"]', 2)).toEqual(['甲\n乙', '丙'])
    expect(parseTranslationArray('甲\n- 乙', 2)).toEqual(['甲', '乙'])
  })

  it('parseKeywordArray：序号对齐 / 乱序 / 漏条 / 多条塞一个元素 / 中文校验 / 无标记降级', () => {
    expect(
      parseKeywordArray('["1|installer n. /ɪnˈstɔːlər/ 安装程序","2|","3|junkware n. /ˈdʒʌŋkweə/ 捆绑垃圾软件"]', 3),
    ).toEqual(['installer n. /ɪnˈstɔːlər/ 安装程序', '', 'junkware n. /ˈdʒʌŋkweə/ 捆绑垃圾软件'])
    // 乱序 + 多条塞一个元素
    expect(parseKeywordArray('["3|foo n. 甲类","1|bar n. 乙类|2|baz n. 丙类"]', 3)).toEqual([
      'bar n. 乙类',
      'baz n. 丙类',
      'foo n. 甲类',
    ])
    // 无中文的条目丢弃
    expect(parseKeywordArray('["1|hello","2|installer n. 安装程序"]', 2)).toEqual(['', 'installer n. 安装程序'])
    // 无「序号|」：按行收短条目，整句译文丢弃
    expect(parseKeywordArray('["installer n. 安装程序","This is a long translated sentence that should be dropped because it is too long and has no keyword"]', 2)).toEqual([
      'installer n. 安装程序',
      '',
    ])
  })

  it('parseKeywordEntry / parseKeywordEntries：词、词性、音标、释义', () => {
    expect(parseKeywordEntry('installer n. /ɪnˈstɔːlər/ 安装程序')).toEqual({
      word: 'installer',
      pos: 'n.',
      phonetic: '/ɪnˈstɔːlər/',
      meaning: '安装程序',
    })
    expect(parseKeywordEntry('ephemeral adj. 短暂的')).toEqual({
      word: 'ephemeral',
      pos: 'adj.',
      phonetic: '',
      meaning: '短暂的',
    })
    expect(parseKeywordEntry('junkware /ˈdʒʌŋkweə/ 捆绑垃圾软件')).toEqual({
      word: 'junkware',
      pos: '',
      phonetic: '/ˈdʒʌŋkweə/',
      meaning: '捆绑垃圾软件',
    })
    expect(parseKeywordEntries('a n. /eɪ/ 甲；b v. 乙；')).toHaveLength(2)
    expect(parseKeywordEntries('')).toEqual([])
  })

  it('translation-align：normText / textHash / alignCached 规则', () => {
    expect(normText('Hello, World!')).toBe('helloworld')
    expect(normText('你好，世界！')).toBe('你好世界')
    expect(textHash('Hello, World!')).toBe(textHash('hello world'))

    const cues: Cue[] = [
      { startMs: 0, endMs: 1000, text: 'Hello world.' },
      { startMs: 1000, endMs: 2000, text: 'Second line.' },
    ]
    // 条数相等且原文命中 → 按位置直接返回
    expect(
      alignCached(
        [
          { original: 'Hello world.', text: '甲' },
          { original: 'Second line.', text: '乙' },
        ],
        cues,
      ),
    ).toEqual(['甲', '乙'])
    // 条数相等但原文对不上且按原文也匹配不足 60% → 返回空（由 UI 提示重新翻译）
    expect(
      alignCached(
        [
          { original: 'Hello world. Second line.', text: '合并译文' },
          { original: 'Other.', text: '其他' },
        ],
        cues,
      ),
    ).toEqual([])
    // 条数不等但带原文：按原文逐行匹配
    expect(
      alignCached(
        [
          { original: 'Hello world.', text: '甲' },
          { original: 'Second line.', text: '乙' },
          { original: 'Extra.', text: '丙' },
        ],
        cues,
      ),
    ).toEqual(['甲', '乙'])
    // 无原文且条数不等 → 返回空
    expect(alignCached([{ original: '', text: '甲' }], cues)).toEqual([])
    expect(alignCached([], cues)).toEqual([])
  })

  it('splitSummaryChunks：按句边界切块、带时间戳行、每块不超过上限', () => {
    const cues: Cue[] = [
      { startMs: 0, endMs: 1000, text: '第一句。' },
      { startMs: 65_000, endMs: 66_000, text: '第二句。' },
    ]
    const chunks = splitSummaryChunks(cues, 6000)
    expect(chunks).toHaveLength(1)
    expect(chunks[0]).toEqual({
      startIndex: 0,
      endIndex: 1,
      text: '[00:00] 第一句。\n[01:05] 第二句。',
    })

    const many: Cue[] = Array.from({ length: 30 }, (_, i) => ({
      startMs: i * 1000,
      endMs: i * 1000 + 500,
      text: `Sentence number ${i + 1} with some words.`,
    }))
    const small = splitSummaryChunks(many, 200)
    expect(small.length).toBeGreaterThan(1)
    expect(small[0].startIndex).toBe(0)
    expect(small[small.length - 1].endIndex).toBe(29)
    for (let i = 1; i < small.length; i++) {
      expect(small[i].startIndex).toBe(small[i - 1].endIndex + 1)
    }
    for (const chunk of small) expect(chunk.text.length).toBeLessThanOrEqual(200)
  })
})

describe('播客翻译服务（podcast-translate-service）', () => {
  it('完整翻译：SSE 流式解析、写缓存、按当前字幕对齐', async () => {
    const state: { lastBody?: Record<string, unknown> } = {}
    setup(makeLlmFetch(state))
    expect(getTranslation('e1', 'translation').lines).toEqual(['', '', ''])

    startTranslate({ episodeId: 'e1', fromIndex: 0, mode: 'full' })
    await waitFor(() => getTranslation('e1', 'translation').lines.every((line) => line !== ''))
    expect(getTranslation('e1', 'translation').lines).toEqual(['译文1', '译文2', '译文3'])
    expect(state.lastBody?.['stream']).toBe(true)
    expect(state.lastBody?.['model']).toBe('mock-llm')

    const rows = getDb()
      .prepare("SELECT kind, original, payload FROM episode_translations WHERE episode_id = 'e1' ORDER BY rowid")
      .all() as unknown as Array<{ kind: string; original: string; payload: string }>
    expect(rows).toHaveLength(3)
    expect(rows[0]).toEqual({ kind: 'translation', original: 'Line number 1.', payload: '译文1' })
  })

  it('段尾自动续段：剩余 ≤ 12 句且 autoExtend=true 时自动翻完；关闭后停在段尾', async () => {
    setup(makeLlmFetch({}))
    // e2：50 句 → 第一段 45 句后剩 5 句 ≤ 12，默认自动续段 → 一次翻完
    startTranslate({ episodeId: 'e2', fromIndex: 0, mode: 'full' })
    await waitFor(() => getTranslation('e2', 'translation').lines.every((line) => line !== ''))
    expect(getTranslation('e2', 'translation').lines).toHaveLength(50)

    // e3：关闭自动续段 → 第一次只翻第一段（45 句），剩余 5 句留待「继续翻译」
    updateSettings({ podcast: { autoExtend: false } })
    startTranslate({ episodeId: 'e3', fromIndex: 0, mode: 'full' })
    await waitFor(() => getTranslation('e3', 'translation').lines.slice(0, 45).every((line) => line !== ''))
    await sleep(80)
    expect(getTranslation('e3', 'translation').lines.slice(45).every((line) => line === '')).toBe(true)

    startTranslate({ episodeId: 'e3', fromIndex: 45, mode: 'full' })
    await waitFor(() => getTranslation('e3', 'translation').lines.every((line) => line !== ''))
    expect(getTranslation('e3', 'translation').lines).toHaveLength(50)
  })

  it('关键词模式：解析「序号|生词」条目，只缓存非空条目', async () => {
    setup(makeLlmFetch({}))
    startTranslate({ episodeId: 'e1', fromIndex: 0, mode: 'keyword' })
    await waitFor(() => getTranslation('e1', 'keyword').lines[0] !== '')
    await sleep(50)
    expect(getTranslation('e1', 'keyword').lines).toEqual([
      'ephemeral adj. /ɪˈfemərəl/ 短暂的',
      '',
      '',
    ])
    const count = getDb()
      .prepare("SELECT COUNT(*) AS c FROM episode_translations WHERE episode_id = 'e1' AND kind = 'keyword'")
      .get() as unknown as { c: number }
    expect(count.c).toBe(1)
  })

  it('没有字幕 / 未配置 Key 报错；取消返回 cancelled', async () => {
    setup(makeLlmFetch({}))
    expect(() => startTranslate({ episodeId: 'e4', fromIndex: 0, mode: 'full' })).toThrowError(AppError)
    expect(getTranslation('e4', 'translation').lines).toEqual([])

    updateSettings({ llm: { apiKey: '' } })
    // 默认 deepseek 非本地地址且无 Key → E_SETTINGS_NO_KEY
    expect(() => startTranslate({ episodeId: 'e1', fromIndex: 0, mode: 'full' })).toThrowError(/API Key/)
    expect(cancelTranslate('e1')).toEqual({ cancelled: true })
  })

  it('模型返回 401：任务失败不写缓存，之后可重新开始', async () => {
    setup(async () => new Response('unauthorized', { status: 401 }))
    startTranslate({ episodeId: 'e1', fromIndex: 0, mode: 'full' })
    await sleep(120)
    expect(getTranslation('e1', 'translation').lines).toEqual(['', '', ''])
    // 任务已清理：再次 start 不会抛错
    expect(startTranslate({ episodeId: 'e1', fromIndex: 0, mode: 'full' })).toEqual({ started: true })
  })
})

describe('播客生词入共享生词本（podcast-word-service）', () => {
  it('写入 words + episode_words 快照；同词再次保存 lookups + 1；生词本返回来源与播客例句', () => {
    setup(makeLlmFetch({}))
    const first = addPodcastWord({
      episodeId: 'e1',
      surface: 'ephemeral',
      lemma: 'ephemeral',
      pos: 'adj.',
      phonetic: '/ɪˈfemərəl/',
      meaning: '短暂的',
      example: 'Line number 1.',
      startMs: 0,
    })
    expect(first.saved).toBe(true)
    const second = addPodcastWord({
      episodeId: 'e1',
      surface: 'ephemeral',
      lemma: 'ephemeral',
      pos: 'adj.',
      phonetic: '/ɪˈfemərəl/',
      meaning: '短暂的',
      example: 'Line number 2.',
      startMs: 1000,
    })
    expect(second.wordId).toBe(first.wordId)

    const word = getDb().prepare("SELECT lemma, lookups, meaning_zh FROM words WHERE lemma = 'ephemeral'").get() as unknown as {
      lemma: string
      lookups: number
      meaning_zh: string
    }
    expect(word.lookups).toBe(2)
    expect(word.meaning_zh).toBe('短暂的')

    const snapshots = getDb()
      .prepare("SELECT COUNT(*) AS c FROM episode_words WHERE lemma = 'ephemeral'")
      .get() as unknown as { c: number }
    expect(snapshots.c).toBe(2)

    let item = listWords({ limit: 10, offset: 0 }).items[0]
    expect(item).toMatchObject({ lemma: 'ephemeral', hasPodcast: true, hasNote: false })
    expect(item.podcastExample).toEqual({
      episodeId: 'e1',
      episodeTitle: 'Ep 1',
      example: 'Line number 2.',
      startMs: 1000,
    })

    // 再从笔记保存同一个词：合并为同一条，来源同时含笔记与播客
    saveNote({
      source: 'input',
      originalText: 'Ephemeral thing.',
      correctedText: 'Ephemeral thing.',
      translatedText: '短暂的东西。',
      words: [
        { surface: 'ephemeral', lemma: 'ephemeral', phonetic: '', pos: 'adj.', meaning: '短暂的', example: 'Note sentence.', keyRank: 0 },
      ],
    })
    item = listWords({ limit: 10, offset: 0 }).items[0]
    expect(item.hasNote).toBe(true)
    expect(item.hasPodcast).toBe(true)
    expect(item.lookups).toBe(3)
  })
})
