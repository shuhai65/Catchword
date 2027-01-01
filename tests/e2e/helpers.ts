import type { ElectronApplication, Page } from '@playwright/test'

/**
 * 取主窗口页面：应用启动时同时创建主窗口与隐藏的结果窗，`app.firstWindow()` 偶尔会拿到结果窗。
 * 这里轮询等待 URL 指向主窗渲染页（/renderer/main/）的页面，避免 E2E 因窗口竞态偶发超时。
 */
export async function mainWindow(app: ElectronApplication): Promise<Page> {
  for (let i = 0; i < 200; i += 1) {
    const found = app.windows().find((page) => page.url().includes('/renderer/main/'))
    if (found) return found
    await new Promise((resolve) => setTimeout(resolve, 100))
  }
  return app.firstWindow()
}
