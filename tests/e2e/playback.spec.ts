import { createServer, type Server } from 'node:http'
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { _electron as electron, expect, test } from '@playwright/test'
import { mainWindow } from './helpers'

/**
 * M6 冒烟 E2E：订阅 → 播放（播放条 / 暂停）→ 下载到用户设置的目录 → 本地协议播放 → 播放页 / 队列 → 设置页显示下载目录
 * - 本地 http server 提供 RSS 与 WAV 音频，不联网
 * - 临时 CATCHWORD_USER_DATA + 自定义 downloadDir，隔离真实数据与真实下载目录
 */

function makeWav(seconds: number): Buffer {
  const sampleRate = 8000
  const samples = sampleRate * seconds
  const data = Buffer.alloc(samples * 2)
  for (let i = 0; i < samples; i++)
    data.writeInt16LE(Math.round(Math.sin((2 * Math.PI * 440 * i) / sampleRate) * 6000), i * 2)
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

const WAV = makeWav(6)

function startServer(): Promise<{ server: Server; port: number }> {
  return new Promise((resolve) => {
    const server = createServer((req, res) => {
      const address = server.address()
      const port = typeof address === 'object' && address ? address.port : 0
      if (req.method === 'GET' && req.url === '/feed.xml') {
        const xml = `<?xml version="1.0" encoding="UTF-8"?>
<rss version="2.0" xmlns:itunes="http://www.itunes.com/dtds/podcast-1.0.dtd">
  <channel>
    <title>Playback Show</title>
    <itunes:author>Jane</itunes:author>
    <item>
      <title>Episode One</title>
      <guid>ep-1</guid>
      <enclosure url="http://127.0.0.1:${port}/ep1.wav" type="audio/wav" />
      <pubDate>Tue, 10 Jun 2025 12:00:00 GMT</pubDate>
      <itunes:duration>6</itunes:duration>
    </item>
    <item>
      <title>Episode Two</title>
      <guid>ep-2</guid>
      <enclosure url="http://127.0.0.1:${port}/ep2.wav" type="audio/wav" />
      <pubDate>Tue, 17 Jun 2025 12:00:00 GMT</pubDate>
      <itunes:duration>6</itunes:duration>
    </item>
  </channel>
</rss>`
        res.writeHead(200, { 'Content-Type': 'application/rss+xml; charset=utf-8' })
        res.end(xml)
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

test('播放、下载到自定义目录、本地播放与播放页', async () => {
  const { server, port } = await startServer()
  const root = mkdtempSync(join(tmpdir(), 'catchword-play-e2e-'))
  const userData = join(root, 'userdata')
  const downloadDir = join(root, 'my-media')
  mkdirSync(userData, { recursive: true })
  mkdirSync(downloadDir, { recursive: true })
  writeFileSync(
    join(userData, 'config.json'),
    JSON.stringify(
      {
        version: 3,
        closeToTray: false,
        podcast: { refreshOnStart: false, autoRefreshHours: 0, downloadDir },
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

    // 订阅
    await page.locator('.tabs').getByRole('button', { name: '播客', exact: true }).click()
    await page.getByRole('button', { name: '订阅播客' }).click()
    await page.locator('.podcast-add input.input').fill(`http://127.0.0.1:${port}/feed.xml`)
    await page.getByRole('button', { name: '解析', exact: true }).click()
    await expect(page.locator('.podcast-preview')).toContainText('Playback Show')
    await page.getByRole('button', { name: '确认订阅' }).click()
    await expect(page.locator('.episode-item')).toHaveCount(2)

    const firstEpisode = page.locator('.episode-item').first()
    await expect(firstEpisode.locator('.episode-title')).toHaveText('Episode Two')

    // 播放 → 底部播放条出现，播放中按钮显示「暂停」
    const bar = page.locator('[data-testid="player-bar"]')
    await firstEpisode.getByRole('button', { name: '播放', exact: true }).click()
    await expect(bar).toBeVisible()
    await expect(bar).toContainText('Episode Two')
    await expect(bar.getByRole('button', { name: '暂停', exact: true })).toBeVisible()

    // 暂停
    await bar.getByRole('button', { name: '暂停', exact: true }).click()
    await expect(bar.getByRole('button', { name: '播放', exact: true })).toBeVisible()

    // 下载到自定义目录
    await firstEpisode.getByRole('button', { name: '下载', exact: true }).click()
    await expect(firstEpisode.getByRole('button', { name: '删除下载' })).toBeVisible()
    await expect(firstEpisode.locator('.badge', { hasText: '已下载' })).toBeVisible()
    const files = readdirSync(downloadDir).filter((name) => name.endsWith('.wav'))
    expect(files).toHaveLength(1)
    expect(statSync(join(downloadDir, files[0])).size).toBe(WAV.length)
    expect(existsSync(join(userData, 'downloads'))).toBe(false)

    // 已下载单集用本地协议播放（catchword://media/<id>）：能正常进入播放状态且无错误提示
    await firstEpisode.getByRole('button', { name: '播放', exact: true }).click()
    await expect(bar.getByRole('button', { name: '暂停', exact: true })).toBeVisible()
    await page.waitForTimeout(800)
    await expect(bar.getByRole('button', { name: '暂停', exact: true })).toBeVisible()
    await expect(bar).not.toContainText('播放失败')

    // 展开播放页：标题、稍后听队列
    await bar.getByRole('button', { name: '展开播放页', exact: true }).click()
    await expect(page.locator('.player-page')).toBeVisible()
    await expect(page.locator('.player-title')).toHaveText('Episode Two')
    await page.getByRole('button', { name: '加入稍后听' }).click()
    await expect(page.locator('.player-queue')).toContainText('稍后听队列（1）')
    await page.getByRole('button', { name: '移除', exact: true }).click()
    await expect(page.locator('.player-queue')).toContainText('稍后听队列（0）')
    await page.getByRole('button', { name: '← 返回列表' }).click()
    await expect(page.locator('.episode-item')).toHaveCount(2)

    // 设置页显示自定义下载目录
    await page.locator('.tabs').getByRole('button', { name: '设置', exact: true }).click()
    await expect(page.locator('[data-testid="download-dir"]')).toHaveText(downloadDir)
  } finally {
    await app.close().catch(() => {})
    await new Promise<void>((resolve) => server.close(() => resolve()))
    rmSync(root, { recursive: true, force: true })
  }
})
