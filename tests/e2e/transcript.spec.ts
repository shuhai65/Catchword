import { createServer, type Server } from 'node:http'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { _electron as electron, expect, test } from '@playwright/test'
import { mainWindow } from './helpers'
import type { CatchwordApi } from '../../src/shared/api'

/**
 * M7 冒烟 E2E：官方字幕（VTT）加载 / 当前句高亮 / 点句跳转；无字幕单集 → 「AI 识别字幕（云端）」→ 云端转写返回逐句字幕
 * - 本地 http server 提供 RSS、WAV 音频、VTT 字幕与 mock /v1/audio/transcriptions
 */

const VTT = `WEBVTT

00:00:00.000 --> 00:00:02.500
Hello from the official subtitle.

00:00:02.500 --> 00:00:05.000
This is the second cue.

00:00:05.000 --> 00:00:07.500
And the third cue.
`

// 模拟 SenseVoice 类模型：只返回整段 text（无 segments / 无时间戳），带特殊 token、表情与噪音标签、标点后缺空格
const TRANSCRIBE_RESULT = {
  text: '<|HAPPY|>AI generated line one.Really.AI generated line two is here 😡.Third one [laughter].',
}

function makeWav(seconds: number): Buffer {
  const sampleRate = 8000
  const samples = sampleRate * seconds
  const data = Buffer.alloc(samples * 2)
  for (let i = 0; i < samples; i++)
    data.writeInt16LE(Math.round(Math.sin((2 * Math.PI * 440 * i) / sampleRate) * 5000), i * 2)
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

const WAV = makeWav(8)

function startServer(): Promise<{ server: Server; port: number }> {
  return new Promise((resolve) => {
    const server = createServer((req, res) => {
      const address = server.address()
      const port = typeof address === 'object' && address ? address.port : 0
      if (req.method === 'GET' && req.url === '/feed.xml') {
        const xml = `<?xml version="1.0" encoding="UTF-8"?>
<rss version="2.0" xmlns:itunes="http://www.itunes.com/dtds/podcast-1.0.dtd" xmlns:podcast="https://podcastindex.org/namespace/1.0">
  <channel>
    <title>Subtitle Show</title>
    <itunes:author>Jane</itunes:author>
    <item>
      <title>Episode One</title>
      <guid>ep-1</guid>
      <enclosure url="http://127.0.0.1:${port}/ep1.wav" type="audio/wav" />
      <pubDate>Tue, 10 Jun 2025 12:00:00 GMT</pubDate>
      <itunes:duration>8</itunes:duration>
      <podcast:transcript url="http://127.0.0.1:${port}/sub.vtt" type="text/vtt" />
    </item>
    <item>
      <title>Episode Two</title>
      <guid>ep-2</guid>
      <enclosure url="http://127.0.0.1:${port}/ep2.wav" type="audio/wav" />
      <pubDate>Tue, 17 Jun 2025 12:00:00 GMT</pubDate>
      <itunes:duration>8</itunes:duration>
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
      if (req.method === 'GET' && (req.url === '/ep1.wav' || req.url === '/ep2.wav')) {
        res.writeHead(200, {
          'Content-Type': 'audio/wav',
          'Content-Length': String(WAV.length),
          'Accept-Ranges': 'bytes',
        })
        res.end(WAV)
        return
      }
      if (req.method === 'POST' && req.url === '/v1/audio/transcriptions') {
        req.resume()
        req.on('end', () => {
          res.writeHead(200, { 'Content-Type': 'application/json' })
          res.end(JSON.stringify(TRANSCRIBE_RESULT))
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

test('官方字幕加载与点句跳转；无字幕单集用 AI 识别字幕', async () => {
  const { server, port } = await startServer()
  const root = mkdtempSync(join(tmpdir(), 'catchword-sub-e2e-'))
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
        podcast: { refreshOnStart: false, autoRefreshHours: 0, cloudAsrModel: 'mock-whisper' },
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
    await expect(page.locator('.podcast-preview')).toContainText('Subtitle Show')
    await page.getByRole('button', { name: '确认订阅' }).click()
    await expect(page.locator('.episode-item')).toHaveCount(2)

    const bar = page.locator('[data-testid="player-bar"]')
    const expand = async (): Promise<void> => {
      await expect(bar).toBeVisible()
      await bar.getByRole('button', { name: '展开播放页', exact: true }).click()
      await expect(page.locator('.player-page')).toBeVisible()
    }

    // 有官方字幕的单集（Episode One，列表第二行）
    await page
      .locator('.episode-item')
      .nth(1)
      .getByRole('button', { name: '播放', exact: true })
      .click()
    await expand()
    await expect(page.locator('[data-testid="transcript-source"]')).toContainText('官方字幕')
    await expect(page.locator('.cue-item')).toHaveCount(3)
    await expect(page.locator('.cue-item.active')).toContainText(
      'Hello from the official subtitle.',
    )

    // 点第二句 → 播放位置跳到该句，当前句高亮跟随
    await page.locator('.cue-item').nth(1).click()
    await expect(page.locator('.cue-item.active')).toContainText('This is the second cue.')

    // 无官方字幕的单集（Episode Two，列表第一行）
    await page.getByRole('button', { name: '← 返回列表' }).click()
    await page
      .locator('.episode-item')
      .nth(0)
      .getByRole('button', { name: '播放', exact: true })
      .click()
    await expand()
    await expect(page.locator('.transcript-empty')).toContainText('这一集没有官方字幕')
    await expect(page.locator('.cue-item')).toHaveCount(0)
    await expect(page.getByTestId('local-asr-button')).toBeDisabled()
    await expect(page.locator('.transcript-empty')).toContainText('尚未下载本机模型')
    const picker = page.getByTestId('local-asr-picker')
    await expect(picker).toBeVisible()
    const modelSelect = picker.getByLabel('本机识别模型')
    await expect(modelSelect).toHaveValue('tiny')
    await expect(modelSelect.locator('option[value="tiny"]')).toContainText('未下载（约 104 MB）')
    await expect(modelSelect.locator('option[value="base"]')).toContainText('未下载（约 161 MB）')
    await expect(modelSelect.locator('option[value="small"]')).toContainText('未下载（约 376 MB）')
    const downloadButton = picker.getByTestId('local-asr-download')
    await expect(downloadButton).toContainText('下载并使用（约 104 MB）')
    await modelSelect.selectOption('base')
    await expect(downloadButton).toContainText('下载并使用（约 161 MB）')
    await expect(picker).toContainText('首次下载会先安装约 112 MB 运行时')
    await modelSelect.selectOption('tiny')
    await expect(downloadButton).toContainText('下载并使用（约 104 MB）')

    // 点「AI 识别字幕（云端）」→ 云端转写只返回整段 text：自动清洗、按句拆分、估算时间轴，并提示可换 Whisper 模型
    await page.getByRole('button', { name: 'AI 识别字幕（云端）' }).click()
    await expect(page.locator('.cue-item')).toHaveCount(2)
    await expect(page.locator('.cue-item').first()).toContainText('AI generated line one. Really.')
    await expect(page.locator('.cue-item').nth(1)).toContainText(
      'AI generated line two is here. Third one.',
    )
    await expect(page.locator('.transcript-warning')).toContainText('未返回时间戳')
    const cueText = (await page.locator('.cue-item').allInnerTexts()).join(' ')
    expect(cueText).not.toContain('<|')
    expect(cueText).not.toContain('[laughter]')
    expect(cueText).not.toContain('😡')
    await expect(page.locator('[data-testid="transcript-source"]')).toContainText('AI 识别')
    await expect(page.locator('[data-testid="transcript-source"]')).toContainText('mock-whisper')
    await expect(page.locator('.transcript-empty')).toHaveCount(0)
    // 识别设置默认收起，展开后可重新识别并选择本机模型
    await page.getByTestId('asr-tools-toggle').click()
    await expect(page.getByRole('button', { name: '重新识别（云端）' })).toBeVisible()
    const headerPicker = page.locator('.transcript-head').getByTestId('local-asr-picker')
    await expect(headerPicker).toBeVisible()
    await expect(headerPicker.getByLabel('本机识别模型')).toHaveValue('tiny')
    await expect(page.getByTestId('local-rerun-button')).toBeDisabled()
    await expect(page.getByTestId('cloud-rerun-button')).toBeEnabled()

    // 验证 Uint8Array WAV 经 preload → IPC → zod 后能抵达 asr 服务；未配置模型时给出业务错误而非数据格式错误
    const localProbe = await page.evaluate(async () => {
      const api = (globalThis as unknown as { api: CatchwordApi }).api
      const podcasts = await api.podcast.list()
      if (!podcasts.ok) return { code: podcasts.error.code, audioOk: false, audioLength: 0 }
      const episodes = await api.podcast.episodes(podcasts.data[0]?.id ?? '')
      if (!episodes.ok) return { code: episodes.error.code, audioOk: false, audioLength: 0 }
      const episodeId = episodes.data[0]?.id ?? ''
      const audio = await api.podcast.asrAudio(episodeId)
      const result = await api.podcast.asrRun(episodeId, new Uint8Array(44))
      const select = await api.podcast.asrSelect('tiny')
      return {
        code: result.ok ? 'ok' : result.error.code,
        audioOk: audio.ok,
        audioLength: audio.ok ? audio.data.bytes.byteLength : 0,
        selectCode: select.ok ? 'ok' : select.error.code,
      }
    })
    expect(localProbe.code).toBe('E_PODCAST_ASR')
    expect(localProbe.audioOk).toBe(true)
    expect(localProbe.audioLength).toBe(WAV.length)
    expect(localProbe.selectCode).toBe('E_PODCAST_ASR')

    // 设置页展示本机运行时与三档 Whisper 模型；未下载时保持不可误触发下载
    await page.locator('.tabs').getByRole('button', { name: '设置', exact: true }).click()
    await expect(page.getByTestId('cloud-asr-section')).toContainText('云端语音转写')
    await expect(page.getByTestId('cloud-asr-presets')).toContainText('OpenAI Whisper')
    await expect(page.getByTestId('cloud-asr-presets')).toContainText('Groq Whisper')
    await expect(page.getByTestId('cloud-asr-model-chips')).toContainText('whisper-1')
    await expect(page.getByTestId('asr-model-tiny')).toContainText('未下载 · 约 104 MB')
    await expect(page.getByTestId('asr-model-base')).toContainText('未下载 · 约 161 MB')
    await expect(page.getByTestId('asr-model-small')).toContainText('未下载 · 约 376 MB')
    // 设置页分区导航：点击「词典」跳到对应区块并高亮
    await page.locator('.settings-nav').getByRole('button', { name: '词典' }).click()
    await expect(page.locator('#settings-dict')).toBeVisible()
    await expect(page.locator('.settings-nav-btn.active')).toHaveText('词典')
  } finally {
    await app.close().catch(() => {})
    await new Promise<void>((resolve) => server.close(() => resolve()))
    rmSync(root, { recursive: true, force: true })
  }
})
