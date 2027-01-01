import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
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
import { setHttpFetchForTest } from '../../src/main/services/http'
import { ensureDirs } from '../../src/main/services/paths'
import { initSettings, updateSettings } from '../../src/main/services/settings-service'
import { getTranscript, transcribeEpisode } from '../../src/main/services/podcast/transcript-service'
import { AppError } from '../../src/shared/errors'
import {
  cleanAsrText,
  estimateCuesFromText,
  findActiveCueIndex,
  parseLrc,
  parseTranscript,
  parseTranscriptionResponse,
  splitLongCues,
  splitSentences,
} from '../../src/shared/podcast/transcript-parser'
import type { Cue } from '../../src/shared/podcast/types'

const VTT = `WEBVTT

00:00:00.000 --> 00:00:02.500
Hello <b>world</b>.

00:00:02.500 --> 00:00:05.000
Second line
continues here.

1
00:00:05.000 --> 00:00:07.000
Third.
`

const SRT = `1
00:00:01,000 --> 00:00:02,000
First cue

2
00:00:03,500 --> 00:00:04,500
Second cue
`

let root = ''

function setup(fetchImpl: Parameters<typeof setHttpFetchForTest>[0]): string {
  root = mkdtempSync(join(tmpdir(), 'catchword-transcript-'))
  const paths = ensureDirs(root)
  initDb(join(paths.data, 'catchword.db'))
  initSettings(root)
  setHttpFetchForTest(fetchImpl)
  const db = getDb()
  db.prepare("INSERT INTO podcasts (id, feed_url, title) VALUES ('p1', 'https://example.com/feed.xml', 'Test')").run()
  const insert = db.prepare(
    'INSERT INTO episodes (id, podcast_id, title, audio_url, transcript_url, transcript_type) VALUES (?, ?, ?, ?, ?, ?)',
  )
  insert.run('e1', 'p1', 'With VTT', 'https://cdn.example.com/a.mp3', 'https://example.com/sub.vtt', 'text/vtt')
  insert.run('e2', 'p1', 'No transcript', 'https://cdn.example.com/b.mp3', '', '')
  insert.run('e3', 'p1', 'Broken transcript', 'https://cdn.example.com/c.mp3', 'https://example.com/missing.vtt', 'text/vtt')
  return root
}

afterEach(() => {
  setHttpFetchForTest(null)
  closeDb()
  if (root !== '') {
    rmSync(root, { recursive: true, force: true })
    root = ''
  }
})

function expectCode(fn: () => unknown, code: string): void {
  try {
    fn()
  } catch (err) {
    expect(err).toBeInstanceOf(AppError)
    expect((err as AppError).code).toBe(code)
    return
  }
  throw new Error(`expected AppError ${code}`)
}

describe('字幕解析（transcript-parser）', () => {
  it('解析 VTT：去标签、多行合并、时间换算', () => {
    const cues = parseTranscript(VTT)
    expect(cues).toHaveLength(3)
    expect(cues[0]).toEqual({ startMs: 0, endMs: 2500, text: 'Hello world.' })
    expect(cues[1]).toEqual({ startMs: 2500, endMs: 5000, text: 'Second line continues here.' })
    expect(cues[2]).toEqual({ startMs: 5000, endMs: 7000, text: 'Third.' })
  })

  it('解析 SRT（逗号毫秒）与 JSON（segments / 数组 / startTime 字段）', () => {
    expect(parseTranscript(SRT)).toEqual([
      { startMs: 1000, endMs: 2000, text: 'First cue' },
      { startMs: 3500, endMs: 4500, text: 'Second cue' },
    ])
    expect(
      parseTranscript('{"segments":[{"startTime":0,"endTime":1.5,"body":"Hi"},{"start":2,"end":3,"text":"Bye"}]}'),
    ).toEqual([
      { startMs: 0, endMs: 1500, text: 'Hi' },
      { startMs: 2000, endMs: 3000, text: 'Bye' },
    ])
    expect(parseTranscript('[{"start":1,"end":2,"text":"Array form"}]')).toEqual([
      { startMs: 1000, endMs: 2000, text: 'Array form' },
    ])
  })

  it('排序、去重、空输入与无法识别的内容', () => {
    const messy = `00:00:05.000 --> 00:00:06.000
Later

00:00:01.000 --> 00:00:02.000
Earlier

00:00:01.000 --> 00:00:02.000
Earlier
`
    expect(parseTranscript(messy).map((cue) => cue.text)).toEqual(['Earlier', 'Later'])
    expect(parseTranscript('')).toEqual([])
    expect(parseTranscript('<html>not a transcript</html>')).toEqual([])
  })

  it('解析 LRC：忽略元数据、支持一行多时间标签与不同精度，结束时间取下一条开始时间', () => {
    const lrc = `[al:新概念英语（三）]
[ti:A Puma at Large]
[00:00.68]Lesson 1
[00:02.36]A puma at large
[00:09.81][00:20.00]Repeated line
[01:02.5]Half second precision
[01:05.250]Millisecond precision
`
    const cues = parseLrc(lrc)
    expect(cues).toHaveLength(6)
    expect(cues[0]).toMatchObject({ startMs: 680, endMs: 2360, text: 'Lesson 1' })
    expect(cues[1]).toMatchObject({ startMs: 2360, endMs: 9810, text: 'A puma at large' })
    expect(cues[2]).toMatchObject({ startMs: 9810, endMs: 20000, text: 'Repeated line' })
    expect(cues[3]).toMatchObject({ startMs: 20000, endMs: 62500, text: 'Repeated line' })
    expect(cues[4]).toMatchObject({ startMs: 62500, endMs: 65250, text: 'Half second precision' })
    expect(cues[5]).toMatchObject({ startMs: 65250, text: 'Millisecond precision' })
    // 最后一条结束时间按文本长度估算（1.5–12 秒）
    const last = cues[cues.length - 1]
    expect(last.endMs - last.startMs).toBeGreaterThanOrEqual(1500)
    expect(last.endMs - last.startMs).toBeLessThanOrEqual(12_000)
    expect(parseTranscript(lrc).length).toBe(cues.length)
    expect(parseLrc('[ar:only metadata]')).toEqual([])
  })

  it('findActiveCueIndex：返回 startMs <= timeMs 的最后一条', () => {
    const cues: Cue[] = [
      { startMs: 0, endMs: 1000, text: 'a' },
      { startMs: 1000, endMs: 2000, text: 'b' },
      { startMs: 2000, endMs: 3000, text: 'c' },
    ]
    expect(findActiveCueIndex(cues, -1)).toBe(-1)
    expect(findActiveCueIndex(cues, 0)).toBe(0)
    expect(findActiveCueIndex(cues, 999)).toBe(0)
    expect(findActiveCueIndex(cues, 1000)).toBe(1)
    expect(findActiveCueIndex(cues, 2500)).toBe(2)
    expect(findActiveCueIndex(cues, 99_999)).toBe(2)
    expect(findActiveCueIndex([], 100)).toBe(-1)
  })

  it('splitLongCues：长段按句子切分并按字符比例分配时间；短段不变', () => {
    const long: Cue = {
      startMs: 0,
      endMs: 30_000,
      text: 'First sentence is here. Second sentence is here too. Third sentence is also here.',
    }
    const split = splitLongCues([long])
    expect(split.length).toBe(3)
    expect(split[0].startMs).toBe(0)
    expect(split[split.length - 1].endMs).toBe(30_000)
    for (let i = 1; i < split.length; i++) {
      expect(split[i].startMs).toBe(split[i - 1].endMs)
      expect(split[i].startMs).toBeLessThan(split[i].endMs)
    }
    const short: Cue = { startMs: 0, endMs: 5000, text: 'Short cue.' }
    expect(splitLongCues([short])).toEqual([short])
  })

  it('cleanAsrText：去特殊 token / 表情 / 噪音标签，修正标点后缺空格', () => {
    const dirty = "<|HAPPY|>absolutely.Reject, but the language 😡 is.Pretty strong.And at these protests [laughter] they don't know."
    expect(cleanAsrText(dirty)).toBe(
      "absolutely. Reject, but the language is. Pretty strong. And at these protests they don't know.",
    )
    expect(cleanAsrText('  a  ,  b  ')).toBe('a, b')
    expect(cleanAsrText('')).toBe('')
  })

  it('splitSentences：按句末标点切句；短句并入相邻句；超长句再切', () => {
    expect(splitSentences('First sentence here. Second sentence here. Third one.')).toEqual([
      'First sentence here.',
      'Second sentence here. Third one.',
    ])
    // 过短片段并入上一句
    expect(splitSentences('This is a longer sentence. Yes. Another longer sentence here.')).toEqual([
      'This is a longer sentence. Yes.',
      'Another longer sentence here.',
    ])
    const long = `${'word '.repeat(40)}end.`
    const parts = splitSentences(long, 160)
    expect(parts.length).toBeGreaterThan(1)
    expect(parts.every((part) => part.length <= 160)).toBe(true)
  })

  it('estimateCuesFromText：按句拆分；给定时长按字数占比分配，未给定时长按字符速度估算', () => {
    const text =
      'First sentence is here and fine. Second sentence is a bit longer than the first one. Third sentence is also here.'
    const withDuration = estimateCuesFromText(text, 60)
    expect(withDuration).toHaveLength(3)
    expect(withDuration[0].startMs).toBe(0)
    expect(withDuration[2].endMs).toBe(60_000)
    for (let i = 1; i < withDuration.length; i++) {
      expect(withDuration[i].startMs).toBe(withDuration[i - 1].endMs)
    }
    // 更长的句子分到更长时间
    expect(withDuration[1].endMs - withDuration[1].startMs).toBeGreaterThan(
      withDuration[0].endMs - withDuration[0].startMs,
    )

    const withoutDuration = estimateCuesFromText(text)
    expect(withoutDuration).toHaveLength(3)
    expect(withoutDuration[0].startMs).toBe(0)
    expect(withoutDuration[2].endMs).toBeGreaterThan(withoutDuration[1].endMs)
    for (const cue of withoutDuration) expect(cue.endMs - cue.startMs).toBeGreaterThanOrEqual(1500)
  })

  it('parseTranscriptionResponse：verbose_json / srt 文本 / 纯文本清洗分句兜底 / 非法内容', () => {
    const verbose = parseTranscriptionResponse(
      JSON.stringify({ text: 'Hello world', segments: [{ start: 0, end: 2.5, text: 'Hello' }, { start: 2.5, end: 5, text: 'world' }] }),
    )
    expect(verbose.cues).toEqual([
      { startMs: 0, endMs: 2500, text: 'Hello' },
      { startMs: 2500, endMs: 5000, text: 'world' },
    ])
    expect(verbose.warning).toBe('')

    const srt = parseTranscriptionResponse(SRT)
    expect(srt.cues).toHaveLength(2)

    // 只有 text（如 SenseVoice）：清洗 + 分句 + 按 durationSec 估算时间轴 + warning
    const plain = parseTranscriptionResponse(
      JSON.stringify({
        text: "<|HAPPY|>absolutely.Reject, but the language 😡 is.Pretty strong.And at these protests [laughter] they don't know.",
      }),
      { durationSec: 30 },
    )
    expect(plain.cues.length).toBeGreaterThanOrEqual(2)
    expect(plain.cues[0].text).toBe('absolutely. Reject, but the language is.')
    expect(plain.cues.map((cue) => cue.text).join(' ')).not.toMatch(/<\|[^|]*\|>|\[laughter\]|😡/)
    expect(plain.cues[plain.cues.length - 1].endMs).toBe(30_000)
    expect(plain.warning).toContain('未返回时间戳')

    expectCode(() => parseTranscriptionResponse(''), 'E_PODCAST_TRANSCRIPT')
    expectCode(() => parseTranscriptionResponse('{"foo":1}'), 'E_PODCAST_TRANSCRIPT')
  })
})

describe('字幕服务（transcript-service）', () => {
  it('getTranscript：抓取官方 VTT → 解析 → 缓存；再次获取不再请求', async () => {
    let fetches = 0
    setup(async (url) => {
      fetches += 1
      if (url === 'https://example.com/sub.vtt') return new Response(VTT, { status: 200 })
      return new Response('not found', { status: 404 })
    })
    const first = await getTranscript('e1')
    expect(first.source).toBe('feed')
    expect(first.format).toBe('vtt')
    expect(first.model).toBe('')
    expect(first.cues).toHaveLength(3)
    expect(fetches).toBe(1)

    const second = await getTranscript('e1')
    expect(second.cues).toHaveLength(3)
    expect(fetches).toBe(1)

    const row = getDb()
      .prepare('SELECT source, format, model FROM episode_transcripts WHERE episode_id = ?')
      .get('e1') as unknown as { source: string; format: string; model: string }
    expect(row).toEqual({ source: 'feed', format: 'vtt', model: '' })
  })

  it('没有字幕地址 / 抓取失败都返回空结果（不抛错）', async () => {
    let fetches = 0
    setup(async () => {
      fetches += 1
      return new Response('nope', { status: 404 })
    })
    expect(await getTranscript('e2')).toEqual({ cues: [], source: null, format: '', model: '' })
    expect(fetches).toBe(0)

    const broken = await getTranscript('e3')
    expect(broken).toEqual({ cues: [], source: null, format: '', model: '' })
    expect(fetches).toBe(1)
  })

  it('transcribeEpisode：调用 /audio/transcriptions（multipart：model / response_format / file）并写缓存', async () => {
    let audioFetches = 0
    const seenForms: Array<{ model: string | null; format: string | null; hasFile: boolean; auth: string }> = []
    setup(async (url, init) => {
      if (url === 'https://cdn.example.com/b.mp3') {
        audioFetches += 1
        return new Response(new Uint8Array([1, 2, 3, 4]), { status: 200 })
      }
      if (url.endsWith('/audio/transcriptions')) {
        const form = init?.body as FormData
        const headers = (init?.headers ?? {}) as Record<string, string>
        seenForms.push({
          model: form.get('model') as string | null,
          format: form.get('response_format') as string | null,
          hasFile: form.get('file') instanceof Blob,
          auth: headers['Authorization'] ?? '',
        })
        return new Response(
          JSON.stringify({
            text: 'AI line one AI line two',
            segments: [
              { start: 0, end: 2, text: 'AI line one' },
              { start: 2, end: 4, text: 'AI line two' },
            ],
          }),
          { status: 200, headers: { 'content-type': 'application/json' } },
        )
      }
      return new Response('not found', { status: 404 })
    })
    updateSettings({ llm: { apiKey: 'sk-test-key' } })

    const result = await transcribeEpisode('e2')
    expect(result.source).toBe('asr')
    expect(result.format).toBe('cloud')
    expect(result.model).toBe('whisper-1')
    expect(result.cues).toEqual([
      { startMs: 0, endMs: 2000, text: 'AI line one' },
      { startMs: 2000, endMs: 4000, text: 'AI line two' },
    ])
    expect(audioFetches).toBe(1)
    expect(seenForms).toEqual([{ model: 'whisper-1', format: 'verbose_json', hasFile: true, auth: 'Bearer sk-test-key' }])

    // 结果已缓存：getTranscript 直接返回（不再请求）
    const cached = await getTranscript('e2')
    expect(cached.source).toBe('asr')
    expect(cached.model).toBe('whisper-1')
    expect(cached.cues).toHaveLength(2)
  })

  it('transcribeEpisode：使用设置里的 cloudAsrModel；已下载的单集读本地文件不重复下载', async () => {
    let audioFetches = 0
    let seenModel = ''
    setup(async (url, init) => {
      if (url === 'https://cdn.example.com/b.mp3') audioFetches += 1
      if (url.endsWith('/audio/transcriptions')) {
        seenModel = (init?.body as FormData).get('model') as string
        return new Response(JSON.stringify({ segments: [{ start: 0, end: 1, text: 'Local audio' }] }), { status: 200 })
      }
      return new Response('not found', { status: 404 })
    })
    updateSettings({ podcast: { cloudAsrModel: 'whisper-large-v3' } })
    const localFile = join(root, 'e2.mp3')
    writeFileSync(localFile, Buffer.from([9, 9, 9]))
    getDb()
      .prepare(
        "INSERT INTO episode_downloads (episode_id, file_path, state, bytes_downloaded, total_bytes) VALUES ('e2', ?, 'completed', 3, 3)",
      )
      .run(localFile)

    const result = await transcribeEpisode('e2')
    expect(seenModel).toBe('whisper-large-v3')
    expect(result.model).toBe('whisper-large-v3')
    expect(audioFetches).toBe(0)
    expect(result.cues[0].text).toBe('Local audio')
  })

  it('transcribeEpisode：模型只返回整段 text（SenseVoice 类）时自动清洗、按句拆分并估算时间轴，返回 warning', async () => {
    setup(async (url) => {
      if (url.startsWith('https://cdn.example.com/')) return new Response(new Uint8Array([1]), { status: 200 })
      if (url.endsWith('/audio/transcriptions')) {
        return new Response(
          JSON.stringify({
            text: "<|NEUTRAL|>First sentence is here.Really.Second sentence is a bit longer than the first one 😡.Third [laughter] one.",
          }),
          { status: 200 },
        )
      }
      return new Response('not found', { status: 404 })
    })
    getDb().prepare("UPDATE episodes SET duration_sec = 60 WHERE id = 'e2'").run()

    const result = await transcribeEpisode('e2')
    expect(result.cues.length).toBeGreaterThanOrEqual(2)
    expect(result.cues[0].text).toBe('First sentence is here. Really.')
    expect(result.cues.map((cue) => cue.text).join(' ')).not.toMatch(/<\|[^|]*\|>|😡|\[laughter\]/)
    expect(result.cues[result.cues.length - 1].endMs).toBe(60_000)
    expect(result.warning).toContain('未返回时间戳')

    // 缓存里保存的是分句后的 cues（重新打开不再请求）
    const cached = await getTranscript('e2')
    expect(cached.cues).toHaveLength(result.cues.length)
    expect(cached.warning).toBeUndefined()
  })

  it('transcribeEpisode：400 时降级 response_format=srt 重试；401 映射为 E_LLM_HTTP', async () => {
    const formats: string[] = []
    setup(async (url, init) => {
      if (url === 'https://cdn.example.com/b.mp3') return new Response(new Uint8Array([1]), { status: 200 })
      if (url.endsWith('/audio/transcriptions')) {
        const format = (init?.body as FormData).get('response_format') as string
        formats.push(format)
        if (format === 'verbose_json') return new Response('bad request', { status: 400 })
        return new Response(SRT, { status: 200 })
      }
      return new Response('not found', { status: 404 })
    })
    const result = await transcribeEpisode('e2')
    expect(formats).toEqual(['verbose_json', 'srt'])
    expect(result.cues).toHaveLength(2)

    setHttpFetchForTest(async (url) => {
      if (url.startsWith('https://cdn.example.com/')) return new Response(new Uint8Array([1]), { status: 200 })
      return new Response('unauthorized', { status: 401 })
    })
    await expect(transcribeEpisode('e3')).rejects.toMatchObject({ code: 'E_LLM_HTTP' })
  })
})
