import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { _electron as electron, expect, test } from '@playwright/test'
import { mainWindow } from './helpers'
import type { CatchwordApi } from '../../src/shared/api'
import type { UpdateState } from '../../src/shared/update'

/**
 * 软件更新 E2E（M11）：
 * 设置页「软件更新」分区（当前版本 / 开发模式提示 / 按钮状态 / 自动检查开关持久化）
 * + IPC 状态与检查在未打包环境下安全返回（不抛错、不触发下载）。
 * 真实「检查 → 下载 → 重启安装」需要安装版 + GitHub Release，由 H11 真机验收。
 */

const pkg = JSON.parse(readFileSync(join(process.cwd(), 'package.json'), 'utf8')) as {
  version: string
}

test('软件更新：设置分区、开发模式状态与自动检查开关持久化', async () => {
  const root = mkdtempSync(join(tmpdir(), 'catchword-update-e2e-'))
  const userData = join(root, 'userdata')
  mkdirSync(userData, { recursive: true })
  writeFileSync(
    join(userData, 'config.json'),
    JSON.stringify(
      { version: 4, closeToTray: false, podcast: { refreshOnStart: false, autoRefreshHours: 0 } },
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

    // 顶栏显示当前版本；开发模式不出现更新提示胶囊
    await expect(page.locator('.topbar .version')).toHaveText(`v${pkg.version}`)
    await expect(page.locator('.update-pill')).toHaveCount(0)

    // 进入 设置 → 软件更新
    await page.locator('.tabs .tab', { hasText: '设置' }).click()
    await page.waitForSelector('.settings-nav')
    await page.locator('.settings-nav-btn', { hasText: '软件更新' }).click()
    const section = page.locator('#settings-update')
    await expect(section).toBeVisible()
    await expect(section).toContainText(`当前版本`)
    await expect(section).toContainText(`v${pkg.version}`)
    await expect(section).toContainText('开发模式（未打包）不支持自动更新')

    // 未打包：检查更新按钮禁用，发布页按钮可用
    await expect(section.locator('button', { hasText: '检查更新' })).toBeDisabled()
    await expect(section.locator('button', { hasText: '打开发布页' })).toBeEnabled()

    // IPC：状态与检查在开发模式安全返回 unsupported
    const stateRes = await page.evaluate(async () => {
      const api = (globalThis as unknown as { api: CatchwordApi }).api
      return api.update.state()
    })
    expect(stateRes.ok).toBe(true)
    if (stateRes.ok) {
      const state = stateRes.data as UpdateState
      expect(state.phase).toBe('unsupported')
      expect(state.packaged).toBe(false)
      expect(state.currentVersion).toBe(pkg.version)
      expect(state.autoCheck).toBe(true)
    }
    const checkRes = await page.evaluate(async () => {
      const api = (globalThis as unknown as { api: CatchwordApi }).api
      return api.update.check()
    })
    expect(checkRes.ok).toBe(true)
    if (checkRes.ok) expect((checkRes.data as UpdateState).phase).toBe('unsupported')

    // 自动检查开关默认开启，关闭后写入 config.json（v5）并可跨 IPC 读回
    const toggle = section.locator('input[type="checkbox"]')
    await expect(toggle).toBeChecked()
    await toggle.uncheck()
    await expect
      .poll(() => {
        try {
          const saved = JSON.parse(readFileSync(join(userData, 'config.json'), 'utf8')) as {
            version: number
            update?: { autoCheck?: boolean }
          }
          return `${saved.version}:${String(saved.update?.autoCheck)}`
        } catch {
          return 'missing'
        }
      })
      .toBe('5:false')

    const settingsRes = await page.evaluate(async () => {
      const api = (globalThis as unknown as { api: CatchwordApi }).api
      return api.settings.get()
    })
    expect(settingsRes.ok).toBe(true)
    if (settingsRes.ok) expect(settingsRes.data.update.autoCheck).toBe(false)

    // 更新状态里的 autoCheck 同步为 false（settings:update → setAutoCheck）
    const afterRes = await page.evaluate(async () => {
      const api = (globalThis as unknown as { api: CatchwordApi }).api
      return api.update.state()
    })
    expect(afterRes.ok).toBe(true)
    if (afterRes.ok) expect((afterRes.data as UpdateState).autoCheck).toBe(false)
  } finally {
    await app.close()
    rmSync(root, { recursive: true, force: true })
  }
})
