import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { _electron as electron, expect, test } from '@playwright/test'
import { mainWindow } from './helpers'
import type { CatchwordApi } from '../../src/shared/api'

/**
 * 单词卡片复习 E2E（M10）：生词本单词 → 复习概览 → 翻面评分 → 忘记重排 → 本轮结束统计 → 生词本状态徽标与入口
 */

test('单词卡片复习：新词翻面评分、忘记重排、概览统计与生词本徽标', async () => {
  const root = mkdtempSync(join(tmpdir(), 'catchword-review-e2e-'))
  const userData = join(root, 'userdata')
  mkdirSync(userData, { recursive: true })
  writeFileSync(
    join(userData, 'config.json'),
    JSON.stringify(
      { version: 3, closeToTray: false, podcast: { refreshOnStart: false, autoRefreshHours: 0 } },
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

    // 通过 IPC 写入 3 个生词（走真实 word:add → words 表）
    const saved = await page.evaluate(async () => {
      const api = (globalThis as unknown as { api: CatchwordApi }).api
      const res = await api.words.add([
        {
          surface: 'ephemeral',
          lemma: 'ephemeral',
          phonetic: '/ɪˈfemərəl/',
          pos: 'adj.',
          meaning: '短暂的',
          example: 'Fame is ephemeral.',
          keyRank: 0,
        },
        {
          surface: 'ubiquitous',
          lemma: 'ubiquitous',
          phonetic: '/juːˈbɪkwɪtəs/',
          pos: 'adj.',
          meaning: '无处不在的',
          example: 'Phones are ubiquitous.',
          keyRank: 1,
        },
        {
          surface: 'lucid',
          lemma: 'lucid',
          phonetic: '/ˈluːsɪd/',
          pos: 'adj.',
          meaning: '清晰易懂的',
          example: 'She gave a lucid explanation.',
          keyRank: 2,
        },
      ])
      return res.ok ? res.data.saved : -1
    })
    expect(saved).toBe(3)

    await page.locator('.tabs').getByRole('button', { name: '复习', exact: true }).click()
    const stats = page.getByTestId('review-stats')
    await expect(stats).toContainText('新词')
    await expect(stats).toContainText('今日还可学 3')
    await expect(page.getByTestId('review-streak')).toContainText('连续复习 0 天')
    await expect(page.locator('.review-week-col')).toHaveCount(7)
    await expect(page.getByTestId('review-start')).toHaveText('开始复习（3 张）')

    // 开始本轮：正面显示单词，点击「显示答案」翻面
    await page.getByTestId('review-start').click()
    await expect(page.getByTestId('review-progress')).toContainText('剩余 3 张')
    const firstWord = await page.getByTestId('review-word').innerText()
    expect(firstWord.trim()).not.toBe('')
    await expect(page.getByTestId('review-answer')).toHaveCount(0)
    await page.getByTestId('review-flip').click()
    await expect(page.getByTestId('review-answer')).toBeVisible()
    await expect(page.getByTestId('review-rates')).toBeVisible()
    await expect(page.getByTestId('review-rate-again')).toContainText('10 分钟')
    await expect(page.getByTestId('review-rate-good')).toContainText('1 天')
    await expect(page.getByTestId('review-rate-easy')).toContainText('3 天')

    // 评「记得」→ 进入下一张；撤销上一张 → 回到原卡片并恢复进度
    await page.getByTestId('review-rate-good').click()
    await expect(page.getByTestId('review-progress')).toContainText('已完成 1 张')
    await expect(page.getByTestId('review-progress')).toContainText('剩余 2 张')
    await page.getByTestId('review-undo').click()
    await expect(page.getByTestId('review-progress')).toContainText('已完成 0 张')
    await expect(page.getByTestId('review-progress')).toContainText('剩余 3 张')
    await expect(page.getByTestId('review-word')).toHaveText(firstWord)

    // 重新评「记得」→ 进入下一张
    await page.getByTestId('review-flip').click()
    await page.getByTestId('review-rate-good').click()
    await expect(page.getByTestId('review-progress')).toContainText('已完成 1 张')
    await expect(page.getByTestId('review-progress')).toContainText('剩余 2 张')

    // 第二张翻面后按快捷键 1（忘记）→ 该卡重排回队列，剩余仍为 2 张
    await page.getByTestId('review-flip').click()
    await page.keyboard.press('1')
    await expect(page.getByTestId('review-progress')).toContainText('已完成 2 张')
    await expect(page.getByTestId('review-progress')).toContainText('剩余 2 张')

    // 结束本轮回到概览：今日已复习 2、新词剩 1
    await page.getByRole('button', { name: '← 结束本轮' }).click()
    await expect(stats).toContainText('今日已复习')
    const statsText = (await stats.innerText()).replace(/\s+/g, ' ')
    expect(statsText).toMatch(/新词 1/)
    expect(statsText).toMatch(/今日已复习 2/)
    await expect(page.getByTestId('review-streak')).toContainText('连续复习 1 天')
    await expect(page.locator('.review-week-col.today')).toContainText('今天')

    // 每日新词上限设为 0：无到期卡片时不能开始复习
    await page.getByLabel('每日新词上限').selectOption('0')
    await expect(page.getByTestId('review-start')).toBeDisabled()
    await page.getByLabel('每日新词上限').selectOption('20')
    await expect(page.getByTestId('review-start')).toBeEnabled()

    // 生词本：显示复习状态徽标；「卡片复习」按钮切回复习标签
    await page.locator('.tabs').getByRole('button', { name: '生词本', exact: true }).click()
    const card = page.locator('.wordbook-card').first()
    await expect(card).toBeVisible()
    await expect(card).toContainText('已安排')
    await expect(card).toContainText('复习间隔')
    await page.getByRole('button', { name: '卡片复习' }).click()
    await expect(page.locator('.review-page')).toBeVisible()
  } finally {
    await app.close().catch(() => {})
    rmSync(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 })
  }
})
