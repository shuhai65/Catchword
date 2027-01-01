import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { _electron as electron, expect, test } from '@playwright/test'
import { mainWindow } from './helpers'

/**
 * 本地音频导入 E2E：选择本地文件夹（MP3/WAV + 同名 LRC）→ 建本地节目与单集 → 本地字幕加载 → 本地播放
 * - 主进程 dialog.showOpenDialog 用 evaluate 替换为返回临时目录，不弹真实对话框
 */

function makeWav(seconds: number): Buffer {
  const sampleRate = 16000
  const samples = sampleRate * seconds
  const data = Buffer.alloc(samples * 2)
  for (let i = 0; i < samples; i++)
    data.writeInt16LE(Math.round(Math.sin((2 * Math.PI * 220 * i) / sampleRate) * 6000), i * 2)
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

const LRC = `[al:Local Course]
[ti:Lesson One]
[00:00.50]Lesson 1
[00:01.20]Hello from the local LRC subtitle.
[00:02.10]Third cue.
`

test('导入本地文件夹：配对 LRC 字幕、按文件名排序、本地播放', async () => {
  const root = mkdtempSync(join(tmpdir(), 'catchword-local-e2e-'))
  const userData = join(root, 'userdata')
  const mediaDir = join(root, 'My Course (MP3+LRC)')
  mkdirSync(userData, { recursive: true })
  mkdirSync(mediaDir, { recursive: true })
  writeFileSync(
    join(userData, 'config.json'),
    JSON.stringify(
      { version: 3, closeToTray: false, podcast: { refreshOnStart: false, autoRefreshHours: 0 } },
      null,
      2,
    ),
    'utf8',
  )
  writeFileSync(join(mediaDir, '01－Lesson One.wav'), makeWav(3))
  writeFileSync(join(mediaDir, '01－Lesson One.lrc'), LRC, 'utf8')
  writeFileSync(join(mediaDir, '02－Lesson Two.wav'), makeWav(3))
  writeFileSync(join(mediaDir, 'notes.txt'), 'ignored')

  const env: Record<string, string> = {}
  for (const [key, value] of Object.entries(process.env)) {
    if (typeof value === 'string' && key !== 'ELECTRON_RUN_AS_NODE') env[key] = value
  }
  env.CATCHWORD_USER_DATA = userData

  const app = await electron.launch({ args: ['.'], env })
  try {
    await app.evaluate(async ({ dialog }, dir) => {
      dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [dir] })
    }, mediaDir)
    const page = await mainWindow(app)
    await page.waitForSelector('textarea.textarea')

    await page.locator('.tabs').getByRole('button', { name: '播客', exact: true }).click()
    await page.getByRole('button', { name: '导入本地', exact: true }).click()
    await expect(page.getByTestId('local-import-panel')).toBeVisible()
    await page.getByTestId('local-import-folder').click()

    await expect(page.locator('.podcast-page > p.msg')).toContainText(
      '已导入「My Course (MP3+LRC)」2 集，其中 1 集带字幕',
    )
    await expect(page.locator('.podcast-item')).toHaveCount(1)
    await expect(page.locator('.podcast-item')).toContainText('My Course (MP3+LRC)')
    await expect(page.locator('.episode-item')).toHaveCount(2)
    await expect(page.locator('.episode-item .episode-title').first()).toHaveText('Lesson One')
    await expect(page.locator('.episode-item .episode-title').nth(1)).toHaveText('Lesson Two')
    await expect(page.locator('.episode-item').first()).toContainText('有字幕')
    await expect(page.locator('.episode-item').first()).toContainText('本地')
    // 本地文件不显示下载 / 删除下载按钮
    await expect(page.locator('.episode-item').first()).not.toContainText('下载')

    // 单集筛选：按标题过滤并清空恢复
    await page.getByLabel('筛选单集').fill('Lesson Two')
    await expect(page.locator('.episode-item')).toHaveCount(1)
    await expect(page.locator('.episode-item .episode-title').first()).toHaveText('Lesson Two')
    await page.locator('.episode-filter').getByRole('button', { name: '清空' }).click()
    await expect(page.locator('.episode-item')).toHaveCount(2)

    // 播放本地文件：走 catchword://media 协议 + 本地 LRC 字幕
    await page
      .locator('.episode-item')
      .first()
      .getByRole('button', { name: '播放', exact: true })
      .click()
    await page.waitForTimeout(400)
    await page
      .locator('[data-testid="player-bar"]')
      .getByRole('button', { name: '展开播放页', exact: true })
      .click()
    await expect(page.locator('.cue-item')).toHaveCount(3)
    await expect(page.getByTestId('transcript-source')).toContainText('本地字幕 · LRC')
    await expect(page.locator('.cue-item').nth(1)).toContainText(
      'Hello from the local LRC subtitle.',
    )
    await page.waitForTimeout(1500)
    const progress = await page.locator('.player-bar-time').innerText()
    expect(progress).not.toMatch(/^0:00 /)
  } finally {
    await app.close().catch(() => {})
    rmSync(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 150 })
  }
})
