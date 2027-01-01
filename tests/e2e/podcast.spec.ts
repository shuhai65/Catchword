import { createServer, type Server } from 'node:http'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { _electron as electron, expect, test } from '@playwright/test'
import { mainWindow } from './helpers'

/**
 * M5 冒烟 E2E：本地 mock RSS → 订阅（预览 → 确认）→ 节目与单集列表 → 重启后仍在
 * - 本地 http server 提供 RSS 2.0 feed，不联网
 * - 临时 CATCHWORD_USER_DATA 隔离真实数据；关闭启动/定时刷新避免测试期间发请求
 */

const FEED_XML = `<?xml version="1.0" encoding="UTF-8"?>
<rss version="2.0" xmlns:itunes="http://www.itunes.com/dtds/podcast-1.0.dtd" xmlns:podcast="https://podcastindex.org/namespace/1.0">
  <channel>
    <title>Test Show</title>
    <itunes:author>Jane Doe</itunes:author>
    <description>A show for the smoke test.</description>
    <language>en</language>
    <item>
      <title>Episode One</title>
      <guid>ep-1</guid>
      <enclosure url="https://cdn.example.com/ep1.mp3" type="audio/mpeg" />
      <pubDate>Tue, 10 Jun 2025 12:00:00 GMT</pubDate>
      <itunes:duration>1:02:03</itunes:duration>
      <podcast:transcript url="https://example.com/ep1.vtt" type="text/vtt" />
    </item>
    <item>
      <title>Episode Two</title>
      <guid>ep-2</guid>
      <enclosure url="https://cdn.example.com/ep2.mp3" type="audio/mpeg" />
      <pubDate>Tue, 17 Jun 2025 12:00:00 GMT</pubDate>
      <itunes:duration>305</itunes:duration>
    </item>
  </channel>
</rss>`

function startFeedServer(): Promise<{ server: Server; port: number }> {
  return new Promise((resolve) => {
    const server = createServer((req, res) => {
      if (req.method === 'GET' && req.url === '/feed.xml') {
        res.writeHead(200, { 'Content-Type': 'application/rss+xml; charset=utf-8' })
        res.end(FEED_XML)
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

function launchEnv(userData: string): Record<string, string> {
  const env: Record<string, string> = {}
  for (const [key, value] of Object.entries(process.env)) {
    if (typeof value === 'string' && key !== 'ELECTRON_RUN_AS_NODE') env[key] = value
  }
  env.CATCHWORD_USER_DATA = userData
  return env
}

test('订阅 RSS → 节目与单集列表 → 重启后仍在', async () => {
  const { server, port } = await startFeedServer()
  const userData = mkdtempSync(join(tmpdir(), 'catchword-podcast-e2e-'))
  writeFileSync(
    join(userData, 'config.json'),
    JSON.stringify(
      { version: 3, closeToTray: false, podcast: { refreshOnStart: false, autoRefreshHours: 0 } },
      null,
      2,
    ),
    'utf8',
  )
  const feedUrl = `http://127.0.0.1:${port}/feed.xml`
  const env = launchEnv(userData)

  const app = await electron.launch({ args: ['.'], env })
  try {
    const page = await mainWindow(app)
    await page.waitForSelector('textarea.textarea')

    await page.locator('.tabs').getByRole('button', { name: '播客', exact: true }).click()
    await expect(page.locator('.podcast-page')).toBeVisible()
    await expect(page.locator('.podcast-page .placeholder')).toContainText('还没有订阅播客')

    // 订阅：粘贴链接 → 解析预览 → 确认订阅
    await page.getByRole('button', { name: '订阅播客' }).click()
    await page.locator('.podcast-add input.input').fill(feedUrl)
    await page.getByRole('button', { name: '解析', exact: true }).click()
    await expect(page.locator('.podcast-preview')).toContainText('Test Show')
    await expect(page.locator('.podcast-preview')).toContainText('2 集')
    await page.getByRole('button', { name: '确认订阅' }).click()

    // 节目与单集列表出现（按发布时间倒序）
    await expect(page.locator('.podcast-item')).toHaveCount(1)
    await expect(page.locator('.podcast-item')).toContainText('Test Show')
    await expect(page.locator('.podcast-item .badge')).toHaveText('2')
    await expect(page.locator('.episode-item')).toHaveCount(2)
    await expect(page.locator('.episode-item .episode-title').first()).toHaveText('Episode Two')
    await expect(page.locator('.episode-item').nth(1)).toContainText('有字幕')
  } finally {
    await app.close().catch(() => {})
  }

  // 重启后订阅与单集仍在
  const app2 = await electron.launch({ args: ['.'], env })
  try {
    const page = await mainWindow(app2)
    await page.waitForSelector('textarea.textarea')
    await page.locator('.tabs').getByRole('button', { name: '播客', exact: true }).click()
    await expect(page.locator('.podcast-item')).toHaveCount(1)
    await expect(page.locator('.podcast-item')).toContainText('Test Show')
    await expect(page.locator('.episode-item')).toHaveCount(2)
  } finally {
    await app2.close().catch(() => {})
    await new Promise<void>((resolve) => server.close(() => resolve()))
    rmSync(userData, { recursive: true, force: true })
  }
})
