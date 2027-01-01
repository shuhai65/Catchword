import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { _electron as electron, expect, test } from '@playwright/test'
import { mainWindow } from './helpers'
import type { CatchwordApi } from '../../src/shared/api'
import {
  PODCAST_RECOMMENDATIONS,
  RECOMMENDATION_CATEGORIES,
} from '../../src/shared/podcast/recommendations'

/**
 * 推荐订阅 E2E（M9 · T-906）：
 * 空态自动展示「推荐订阅」面板（分类分组 / 推荐卡片 / 一键订阅按钮 / 已订阅状态接口），不依赖外网。
 * 真实一键订阅海外源需要系统代理，由真机 / 探针验证。
 */

test('推荐订阅：空态展示推荐面板、分类分组与订阅状态接口', async () => {
  const root = mkdtempSync(join(tmpdir(), 'catchword-recommend-e2e-'))
  const userData = join(root, 'userdata')
  mkdirSync(userData, { recursive: true })
  writeFileSync(
    join(userData, 'config.json'),
    JSON.stringify(
      { version: 5, closeToTray: false, podcast: { refreshOnStart: false, autoRefreshHours: 0 } },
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

    await page.locator('.tabs .tab', { hasText: '播客' }).click()

    // 空态：推荐面板默认展开，不显示头部切换按钮
    const panel = page.locator('[data-testid="podcast-recommend-panel"]')
    await expect(panel).toBeVisible()
    await expect(page.locator('[data-testid="recommend-toggle"]')).toHaveCount(0)
    await expect(panel).toContainText('推荐订阅')
    await expect(page.locator('.placeholder')).toContainText('还没有订阅播客')

    // 分类分组标题
    for (const category of RECOMMENDATION_CATEGORIES) {
      await expect(
        panel.locator('.recommend-group-title', { hasText: category.label }),
      ).toBeVisible()
    }

    // 推荐卡片数量与首项内容
    const cards = panel.locator('.recommend-card')
    await expect(cards).toHaveCount(PODCAST_RECOMMENDATIONS.length)
    const first = PODCAST_RECOMMENDATIONS[0]
    expect(first).toBeDefined()
    if (first) {
      const card = page.locator(`[data-testid="recommend-card-${first.id}"]`)
      await expect(card).toContainText(first.title)
      await expect(card).toContainText(first.publisher)
      await expect(card).toContainText(first.accent)
      const button = card.locator('button', { hasText: '订阅' })
      await expect(button).toBeEnabled()
      await expect(button).not.toHaveText('已订阅')
    }

    // IPC：推荐列表带订阅状态（当前全部未订阅）
    const res = await page.evaluate(async () => {
      const api = (globalThis as unknown as { api: CatchwordApi }).api
      return api.podcast.recommendations()
    })
    expect(res.ok).toBe(true)
    if (res.ok) {
      expect(res.data).toHaveLength(PODCAST_RECOMMENDATIONS.length)
      expect(res.data.every((item) => !item.subscribed && item.podcastId === null)).toBe(true)
      expect(res.data[0]?.feedUrl).toBe(first?.feedUrl)
    }
  } finally {
    await app.close()
    rmSync(root, { recursive: true, force: true })
  }
})
