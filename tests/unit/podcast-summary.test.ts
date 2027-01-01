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
import { getSummary, runSummary } from '../../src/main/services/podcast/summary-service'
import type { Cue } from '../../src/shared/podcast/types'

let root = ''

function setup(fetchImpl: HttpFetch): void {
  root = mkdtempSync(join(tmpdir(), 'catchword-summary-'))
  const paths = ensureDirs(root)
  initDb(join(paths.data, 'catchword.db'))
  initSettings(root)
  updateSettings({ llm: { baseUrl: 'https://api.example.com/v1', model: 'mock-llm', apiKey: 'sk-test' } })
  setHttpFetchForTest(fetchImpl)
  const db = getDb()
  db.prepare("INSERT INTO podcasts (id, feed_url, title) VALUES ('p1', 'https://example.com/feed.xml', 'Test Show')").run()
  db.prepare(
    "INSERT INTO episodes (id, podcast_id, title, audio_url, duration_sec, published_at) VALUES ('e1', 'p1', 'Ep 1', 'https://cdn.example.com/1.mp3', 30, '2026-01-03T00:00:00.000Z')",
  ).run()
  const cues: Cue[] = [
    { startMs: 0, endMs: 1000, text: 'First sentence here.' },
    { startMs: 1000, endMs: 2000, text: 'Second sentence here.' },
  ]
  db.prepare(
    "INSERT INTO episode_transcripts (episode_id, source, format, cues_json, model) VALUES ('e1', 'feed', 'vtt', ?, '')",
  ).run(JSON.stringify(cues))
  db.prepare(
    "INSERT INTO episodes (id, podcast_id, title, audio_url, duration_sec, published_at) VALUES ('e2', 'p1', 'No transcript', 'https://cdn.example.com/2.mp3', 30, '2026-01-02T00:00:00.000Z')",
  ).run()
}

afterEach(() => {
  setHttpFetchForTest(null)
  closeDb()
  if (root !== '') {
    rmSync(root, { recursive: true, force: true })
    root = ''
  }
})

describe('本集总结（summary-service）', () => {
  it('notes 并发 + final 三段式 + tidyBullets + 按集缓存；focus / userPrompt 只进 final', async () => {
    const requests: Array<{ system: string; user: string; temperature: number; maxTokens: number }> = []
    setup(async (_url, init) => {
      const body = JSON.parse(String(init?.body ?? '{}')) as {
        stream?: boolean
        temperature?: number
        max_tokens?: number
        messages: Array<{ role: string; content: string }>
      }
      const system = body.messages[0]?.content ?? ''
      const user = body.messages[1]?.content ?? ''
      requests.push({ system, user, temperature: body.temperature ?? 0, maxTokens: body.max_tokens ?? 0 })
      if (system.includes('字幕整理助手')) {
        return new Response(JSON.stringify({ choices: [{ message: { content: '- 要点一\n- 要点二' } }] }), {
          status: 200,
          headers: { 'content-type': 'application/json' },
        })
      }
      return new Response(
        JSON.stringify({
          choices: [{ message: { content: '【一句话】测试总结\n- - 要点甲\n-- 要点乙\n* 能拿走的甲' } }],
        }),
        { status: 200, headers: { 'content-type': 'application/json' } },
      )
    })

    expect(getSummary('e1')).toBeNull()
    const summary = await runSummary('e1', '要点速览', '多列数字')
    expect(summary.episodeId).toBe('e1')
    expect(summary.focus).toBe('要点速览')
    expect(summary.model).toBe('mock-llm')
    expect(summary.content).toBe('【一句话】测试总结\n· 要点甲\n· 要点乙\n· 能拿走的甲')

    // 请求：1 次 notes（2 句一篇文章只有 1 块）+ 1 次 final；notes 不含 focus，final 含
    const notesReq = requests.find((item) => item.system.includes('字幕整理助手'))
    const finalReq = requests.find((item) => !item.system.includes('字幕整理助手'))
    expect(notesReq?.user).toContain('这是第 1/1 段字幕')
    expect(notesReq?.user).toContain('[00:00] First sentence here.')
    expect(notesReq?.maxTokens).toBe(700)
    expect(finalReq?.user).toContain('节目：Test Show')
    expect(finalReq?.user).toContain('单集：Ep 1')
    expect(finalReq?.user).toContain('【第 1 段要点】')
    expect(finalReq?.user).toContain('请侧重：要点速览')
    expect(finalReq?.user).toContain('多列数字')
    expect(finalReq?.maxTokens).toBe(1800)

    // 缓存：再次读取直接返回；重新生成覆盖
    expect(getSummary('e1')).toEqual(summary)
    const regenerated = await runSummary('e1', '', '')
    expect(regenerated.focus).toBe('')
    expect(getSummary('e1')?.focus).toBe('')
  })

  it('长字幕按块并行 notes（每块 ≤ 6000 字符），进度总数 = 块数', async () => {
    let notesCalls = 0
    let finalUser = ''
    setup(async (_url, init) => {
      const body = JSON.parse(String(init?.body ?? '{}')) as { messages: Array<{ content: string }> }
      const system = body.messages[0]?.content ?? ''
      if (system.includes('字幕整理助手')) {
        notesCalls += 1
        return new Response(JSON.stringify({ choices: [{ message: { content: '- 块要点' } }] }), { status: 200 })
      }
      finalUser = body.messages[1]?.content ?? ''
      return new Response(JSON.stringify({ choices: [{ message: { content: '【一句话】x\n· 要点' } }] }), { status: 200 })
    })
    const longCues: Cue[] = Array.from({ length: 200 }, (_, i) => ({
      startMs: i * 1000,
      endMs: i * 1000 + 900,
      text: `This is sentence number ${i + 1} and it is long enough to fill the chunk. `.repeat(2),
    }))
    getDb()
      .prepare("UPDATE episode_transcripts SET cues_json = ? WHERE episode_id = 'e1'")
      .run(JSON.stringify(longCues))

    await runSummary('e1', '', '')
    expect(notesCalls).toBeGreaterThan(1)
    expect(finalUser).toContain('【第 1 段要点】')
    expect(finalUser).toContain(`【第 ${notesCalls} 段要点】`)
  })

  it('没有字幕 / 未知单集 / 模型报错', async () => {
    setup(async () => new Response('bad', { status: 500 }))
    await expect(runSummary('e2', '', '')).rejects.toMatchObject({ code: 'E_VALIDATION' })
    await expect(runSummary('missing', '', '')).rejects.toMatchObject({ code: 'E_VALIDATION' })
    await expect(runSummary('e1', '', '')).rejects.toMatchObject({ code: 'E_LLM_HTTP' })
    expect(getSummary('e1')).toBeNull()
  })
})
