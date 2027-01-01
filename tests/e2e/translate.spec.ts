import { createServer, type Server } from 'node:http'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { _electron as electron, expect, test } from '@playwright/test'
import { mainWindow } from './helpers'

/**
 * M8 冒烟 E2E：mock LLM（SSE 流式翻译 + 非流式总结）
 * 字幕翻译（双语显示）→ 本集总结（三段式 + 项目符号清洗）→ 关键词模式 → 词片加入生词本 → 生词本显示来源并可「去听原句」
 */

const VTT = `WEBVTT

00:00:00.000 --> 00:00:02.500
Hello from the official subtitle.

00:00:02.500 --> 00:00:05.000
This is the second cue.

00:00:05.000 --> 00:00:07.500
And the third cue.
`

function makeWav(seconds: number): Buffer {
  const sampleRate = 8000
  const samples = sampleRate * seconds
  const data = Buffer.alloc(samples * 2)
  const header = Buffer.alloc(44)
  header.write('RIFF', 0)
  header.writeUInt32LE(36 + data.length, 4)
  header.write('WAVE', 8)
  header.write('fmt ', 12)
  header.writeUInt32LE(16, 16)
  header.writeUInt16LE(1, 20)
  header.writeUInt16LE(1, 22)
  header.writeUInt32LE(sampleRate, 24)
  header.writeUInt32LE(sampleRate * 2, 28)
  header.writeUInt16LE(2, 32)
  header.writeUInt16LE(16, 34)
  header.write('data', 36)
  header.writeUInt32LE(data.length, 40)
  return Buffer.concat([header, data])
}

const WAV = makeWav(30)

function startServer(): Promise<{ server: Server; port: number }> {
  return new Promise((resolve) => {
    const server = createServer((req, res) => {
      const address = server.address()
      const port = typeof address === 'object' && address ? address.port : 0
      if (req.method === 'GET' && req.url === '/feed.xml') {
        const xml = `<?xml version="1.0" encoding="UTF-8"?>
<rss version="2.0" xmlns:itunes="http://www.itunes.com/dtds/podcast-1.0.dtd" xmlns:podcast="https://podcastindex.org/namespace/1.0">
  <channel>
    <title>Translate Show</title>
    <itunes:author>Jane</itunes:author>
    <item>
      <title>Episode One</title>
      <guid>ep-1</guid>
      <enclosure url="http://127.0.0.1:${port}/ep1.wav" type="audio/wav" />
      <pubDate>Tue, 10 Jun 2025 12:00:00 GMT</pubDate>
      <itunes:duration>30</itunes:duration>
      <podcast:transcript url="http://127.0.0.1:${port}/sub.vtt" type="text/vtt" />
    </item>
  </channel>
</rss>`
        res.writeHead(200, { 'Content-Type': 'application/rss+xml; charset=utf-8' })
        res.end(xml)
        return
      }
      if (req.method === 'GET' && req.url === '/sub.vtt') {
        res.writeHead(200, { 'Content-Type': 'text/vtt; charset=utf-8' })
        res.end(VTT)
        return
      }
      if (req.method === 'GET' && req.url === '/ep1.wav') {
        res.writeHead(200, {
          'Content-Type': 'audio/wav',
          'Content-Length': String(WAV.length),
          'Accept-Ranges': 'bytes',
        })
        res.end(WAV)
        return
      }
      if (req.method === 'POST' && req.url === '/v1/chat/completions') {
        let raw = ''
        req.on('data', (chunk: Buffer) => {
          raw += chunk.toString('utf8')
        })
        req.on('end', () => {
          const body = JSON.parse(raw) as {
            stream?: boolean
            messages?: Array<{ role: string; content: string }>
          }
          const system = body.messages?.[0]?.content ?? ''
          const user = body.messages?.[1]?.content ?? ''
          if (body.stream) {
            let content: string
            if (system.includes('生词标注引擎')) {
              const count = Number(/输出 (\d+) 个元素/.exec(user)?.[1] ?? '1')
              const arr = Array.from({ length: count }, (_, i) =>
                i === 0
                  ? '1|ephemeral adj. /ɪˈfemərəl/ 短暂的'
                  : i === 2
                    ? '3|installer n. /ɪnˈstɔːlər/ 安装程序'
                    : `${i + 1}|`,
              )
              content = JSON.stringify(arr)
            } else {
              const count = Number(/输出长度为 (\d+) 的 JSON 数组/.exec(user)?.[1] ?? '1')
              content = JSON.stringify(
                Array.from({ length: count }, (_, i) => `第${i + 1}句译文。`),
              )
            }
            res.writeHead(200, { 'Content-Type': 'text/event-stream; charset=utf-8' })
            const mid = Math.ceil(content.length / 2)
            for (const piece of [content.slice(0, mid), content.slice(mid)]) {
              res.write(`data: ${JSON.stringify({ choices: [{ delta: { content: piece } }] })}\n\n`)
            }
            res.write('data: [DONE]\n\n')
            res.end()
            return
          }
          const content = system.includes('字幕整理助手')
            ? '- 要点一\n- 要点二'
            : '【一句话】一句话总结。\n- - 要点甲\n-- 要点乙\n* 能拿走的甲'
          res.writeHead(200, { 'Content-Type': 'application/json' })
          res.end(JSON.stringify({ choices: [{ message: { content } }] }))
        })
        return
      }
      res.writeHead(404)
      res.end('not found')
    })
    server.listen(0, '127.0.0.1', () => {
      const address = server.address()
      const port = typeof address === 'object' && address ? address.port : 0
      resolve({ server, port })
    })
  })
}

test('字幕翻译 → 本集总结 → 关键词入生词本 → 生词本去听原句', async () => {
  const { server, port } = await startServer()
  const root = mkdtempSync(join(tmpdir(), 'catchword-tr-e2e-'))
  const userData = join(root, 'userdata')
  mkdirSync(userData, { recursive: true })
  writeFileSync(
    join(userData, 'config.json'),
    JSON.stringify(
      {
        version: 3,
        closeToTray: false,
        provider: 'ai',
        llm: {
          presetId: 'custom',
          profiles: {
            custom: { baseUrl: `http://127.0.0.1:${port}/v1`, model: 'mock-llm', apiKeyEnc: '' },
          },
        },
        podcast: {
          refreshOnStart: false,
          autoRefreshHours: 0,
          translationMode: 'full',
          subtitleDisplay: 'bilingual',
        },
      },
      null,
      2,
    ),
    'utf8',
  )
  const env: Record<string, string> = {}
  for (const [key, value] of Object.entries(process.env)) {
    if (typeof value === 'string' && key !== 'ELECTRON_RUN_AS_NODE') env[key] = value
  }
  env.CATCHWORD_USER_DATA = userData

  const app = await electron.launch({ args: ['.'], env })
  try {
    const page = await mainWindow(app)
    await page.waitForSelector('textarea.textarea')

    await page.locator('.tabs').getByRole('button', { name: '播客', exact: true }).click()
    await page.getByRole('button', { name: '订阅播客' }).click()
    await page.locator('.podcast-add input.input').fill(`http://127.0.0.1:${port}/feed.xml`)
    await page.getByRole('button', { name: '解析', exact: true }).click()
    await expect(page.locator('.podcast-preview')).toContainText('Translate Show')
    await page.getByRole('button', { name: '确认订阅' }).click()
    await expect(page.locator('.episode-item')).toHaveCount(1)

    await page
      .locator('.episode-item')
      .first()
      .getByRole('button', { name: '播放', exact: true })
      .click()
    const bar = page.locator('[data-testid="player-bar"]')
    await expect(bar).toBeVisible()
    await bar.getByRole('button', { name: '展开播放页', exact: true }).click()
    await expect(page.locator('.player-page')).toBeVisible()
    await expect(page.locator('.cue-item')).toHaveCount(3)

    // 暂停并回到第一句，保证翻译从第 0 句开始
    const pauseBtn = bar.getByRole('button', { name: '暂停', exact: true })
    if ((await pauseBtn.count()) > 0) await pauseBtn.click()
    await page.locator('.cue-item').first().click()

    // 完整翻译（SSE 流式）→ 三句译文出现在双语字幕里
    const actions = page.locator('.transcript-actions')
    await actions.getByRole('button', { name: '翻译', exact: true }).click()
    await expect(page.locator('.cue-item').first().locator('.cue-trans')).toHaveText('第1句译文。')
    await expect(page.locator('.cue-trans')).toHaveCount(3)
    await expect(page.locator('.cue-trans').nth(1)).toHaveText('第2句译文。')
    await expect(actions.getByRole('button', { name: '已翻译完成' })).toBeDisabled()

    // 本集总结：notes → final，三段式 + 项目符号清洗
    const summary = page.locator('.summary-section')
    await summary.getByRole('button', { name: '生成总结' }).click()
    await expect(page.locator('[data-testid="summary-content"]')).toContainText('一句话总结。')
    await expect(page.locator('[data-testid="summary-content"]')).toContainText('· 要点甲')
    await expect(page.locator('[data-testid="summary-content"]')).toContainText('· 要点乙')
    await expect(page.locator('[data-testid="summary-content"]')).toContainText('· 能拿走的甲')
    await expect(summary.locator('.badge')).toHaveText('mock-llm')
    await expect(summary.getByRole('button', { name: '重新生成' })).toBeVisible()

    // 关键词模式：标关键词 → 词片 → 加入生词本
    await page.getByTestId('mode-keyword').click()
    await actions.getByRole('button', { name: '标关键词' }).click()
    await expect(page.locator('.kw-chip').first()).toContainText('ephemeral')
    await page.locator('.kw-chip').first().click()
    const wordPop = page.locator('[data-testid="word-pop"]')
    await expect(wordPop).toContainText('ephemeral')
    await expect(wordPop).toContainText('短暂的')
    await wordPop.getByRole('button', { name: '加入生词本' }).click()
    await expect(wordPop.getByRole('button', { name: '已加入生词本' })).toBeDisabled()
    await wordPop.getByRole('button', { name: '关闭' }).click()

    // 生词本：出现 ephemeral，来源含「播客」，可「去听原句」跳回播放页
    await page.locator('.tabs').getByRole('button', { name: '生词本', exact: true }).click()
    const card = page.locator('.wordbook-card').first()
    await expect(card).toContainText('ephemeral')
    await expect(card).toContainText('播客')
    await expect(card.locator('.word-podcast-example')).toContainText(
      'Hello from the official subtitle.',
    )
    await card.getByRole('button', { name: '去听原句' }).click()
    await expect(page.locator('.player-page')).toBeVisible()
    await expect(page.locator('.player-title')).toHaveText('Episode One')
  } finally {
    await app.close().catch(() => {})
    await new Promise<void>((resolve) => server.close(() => resolve()))
    rmSync(root, { recursive: true, force: true })
  }
})
