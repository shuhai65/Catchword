import { createServer, type Server } from 'node:http'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { _electron as electron, expect, test } from '@playwright/test'
import { mainWindow } from './helpers'

/**
 * T-309 冒烟 E2E：启动 → 输入 → mock LLM 翻译 → 保存笔记 → 笔记/生词本列表出现
 * - 本地起一个 OpenAI 兼容 mock 服务（/v1/chat/completions），不联网
 * - 用临时 CATCHWORD_USER_DATA 目录与独立 config.json（provider=ai、baseUrl 指向 mock），不污染真实用户数据
 * - 需要先 `npm run build`（`npm run test:e2e` 已包含）
 */

const MOCK_RESULT = {
  detected_lang: 'en',
  corrected: 'The quick brown fox jumps over the lazy dog.',
  translation: '敏捷的棕色狐狸跳过了懒狗。',
  words: [
    {
      surface: 'quick',
      lemma: 'quick',
      phonetic: '/kwɪk/',
      pos: 'adj.',
      meaning: '敏捷的',
      example: 'The quick fox.',
    },
  ],
}

function startMockLlm(): Promise<{ server: Server; port: number }> {
  return new Promise((resolve) => {
    const server = createServer((req, res) => {
      if (req.method === 'POST' && req.url?.includes('/chat/completions')) {
        req.resume()
        res.writeHead(200, { 'Content-Type': 'application/json' })
        res.end(
          JSON.stringify({
            choices: [{ message: { content: JSON.stringify(MOCK_RESULT) } }],
          }),
        )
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

test('输入翻译 → mock 翻译 → 保存笔记 → 笔记与生词本出现', async () => {
  const { server, port } = await startMockLlm()
  const userData = mkdtempSync(join(tmpdir(), 'catchword-e2e-'))
  writeFileSync(
    join(userData, 'config.json'),
    JSON.stringify(
      {
        version: 2,
        hotkey: 'CommandOrControl+Alt+D',
        englishLevel: 'cet4',
        selectionTranslate: false,
        ocrEngine: 'system',
        saveScreenshot: true,
        closeToTray: true,
        provider: 'ai',
        llm: {
          presetId: 'custom',
          profiles: {
            custom: {
              baseUrl: `http://127.0.0.1:${port}/v1`,
              model: 'mock-model',
              apiKeyEnc: '',
            },
          },
        },
        engines: { deeplEnc: '', googleEnc: '' },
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

    // 输入原文并点击翻译（mock LLM 返回固定译文与生词）
    await page.locator('textarea.textarea').fill('The quick brown fox jumps over the lazy dog.')
    await page.locator('.form-actions button.primary').click()
    await expect(page.locator('.result-card .translation')).toHaveText(MOCK_RESULT.translation)
    await expect(page.locator('.result-card .kw-card')).toHaveCount(1)

    // 保存笔记（同时保存勾选的生词）
    await page.locator('.result-card').getByRole('button', { name: '保存笔记' }).click()
    await expect(page.locator('.result-card .ok')).toContainText('已保存为笔记')

    // 笔记列表出现该条记录
    await page.locator('.tabs').getByRole('button', { name: '笔记', exact: true }).click()
    await expect(page.locator('.note-item .note-original').first()).toContainText(
      'The quick brown fox jumps over the lazy dog.',
    )

    // 生词本出现该关键词；点击卡片可查词典（临时目录未安装词典 → 提示去设置下载）
    await page.locator('.tabs').getByRole('button', { name: '生词本', exact: true }).click()
    await expect(page.locator('.wordbook-card .word-surface').first()).toHaveText('quick')
    await page.locator('.wordbook-card').first().click()
    await expect(page.locator('.dict-modal')).toContainText('尚未安装离线词典')
    await page.locator('.dict-modal').getByRole('button', { name: '关闭' }).click()
    await expect(page.locator('.dict-modal')).toHaveCount(0)
  } finally {
    await app.close().catch(() => {})
    await new Promise<void>((resolve) => server.close(() => resolve()))
    rmSync(userData, { recursive: true, force: true })
  }
})
