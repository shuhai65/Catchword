import { app, BrowserWindow, nativeImage, screen } from 'electron'
import { join } from 'node:path'
import { IPC } from '../../shared/ipc'
import type { PlayerState } from '../../shared/podcast/types'
import type { Rect } from '../../shared/types'
import { computeAnchoredBounds } from '../../shared/geometry'
import { getSettings } from '../services/settings-service'

const devServerUrl = process.env['ELECTRON_RENDERER_URL']
const preloadPath = join(__dirname, '../preload/index.js')

let mainWindow: BrowserWindow | null = null
let resultWindow: BrowserWindow | null = null
let selectionIconWindow: BrowserWindow | null = null
const overlayWindows = new Map<number, BrowserWindow>()
let quitting = false

export function setQuitting(value: boolean): void {
  quitting = value
}

function webPreferences(): Electron.WebPreferences {
  return {
    preload: preloadPath,
    contextIsolation: true,
    nodeIntegration: false,
    sandbox: false,
  }
}

function loadPage(win: BrowserWindow, page: string, query?: Record<string, string>): void {
  if (devServerUrl) {
    const qs = query ? `?${new URLSearchParams(query).toString()}` : ''
    void win.loadURL(`${devServerUrl}/${page}/index.html${qs}`)
  } else {
    void win.loadFile(
      join(__dirname, `../renderer/${page}/index.html`),
      query ? { query } : undefined,
    )
  }
}

export function createMainWindow(): BrowserWindow {
  if (mainWindow && !mainWindow.isDestroyed()) return mainWindow

  mainWindow = new BrowserWindow({
    width: 960,
    height: 660,
    minWidth: 800,
    minHeight: 560,
    show: false,
    title: 'Catchword',
    autoHideMenuBar: true,
    backgroundColor: '#ffffff',
    webPreferences: webPreferences(),
  })

  mainWindow.on('ready-to-show', () => mainWindow?.show())
  mainWindow.on('close', (event) => {
    if (quitting) return
    event.preventDefault()
    if (getSettings().closeToTray) {
      // 默认：关闭主窗口驻留托盘继续运行（热键/划词可用）
      mainWindow?.hide()
    } else {
      // 设置关闭「关闭驻留托盘」：直接退出应用（触发 before-quit 清理热键/助手/数据库）
      setQuitting(true)
      app.quit()
    }
  })
  loadPage(mainWindow, 'main')
  return mainWindow
}

export function showMainWindow(): void {
  const win = mainWindow && !mainWindow.isDestroyed() ? mainWindow : createMainWindow()
  if (win.isMinimized()) win.restore()
  win.show()
  win.focus()
}

/** 悬浮结果窗：置顶、不占任务栏、不抢焦点（见 docs/02-architecture.md §5） */
export function ensureResultWindow(): BrowserWindow {
  if (resultWindow && !resultWindow.isDestroyed()) return resultWindow

  resultWindow = new BrowserWindow({
    width: 480,
    height: 720,
    minWidth: 400,
    minHeight: 520,
    show: false,
    frame: false,
    alwaysOnTop: true,
    skipTaskbar: true,
    resizable: true,
    backgroundColor: '#ffffff',
    // 失焦时也不节流渲染：结果窗用 showInactive 显示，拖拽时靠渲染层发位置更新，节流会明显卡顿
    webPreferences: { ...webPreferences(), backgroundThrottling: false },
  })

  resultWindow.on('close', (event) => {
    if (!quitting) {
      event.preventDefault()
      resultWindow?.hide()
    }
  })
  loadPage(resultWindow, 'result')
  return resultWindow
}

export function hideResultWindow(): void {
  if (resultWindow && !resultWindow.isDestroyed()) resultWindow.hide()
}

/** 结果窗留在截屏的原位置：左上角对齐选区左上角，超出工作区才最小幅度内移（见 docs/02-architecture.md §5） */
export function showResultNear(displayId: number, rect: Rect): void {
  const win = ensureResultWindow()
  const display = screen.getAllDisplays().find((d) => d.id === displayId) ?? screen.getPrimaryDisplay()
  const [width, height] = win.getSize()
  const pos = computeAnchoredBounds(display.workArea, display.bounds, rect, { width, height })
  win.setBounds({ x: pos.x, y: pos.y, width, height })
  win.showInactive()
}

/** 给结果窗推送数据（窗口未创建或已销毁时静默忽略） */
export function sendToResult(channel: string, payload: unknown): void {
  if (resultWindow && !resultWindow.isDestroyed()) {
    resultWindow.webContents.send(channel, payload)
  }
}

/** 向所有窗口广播事件（如 notes:changed） */
export function broadcast(channel: string, ...args: unknown[]): void {
  for (const win of BrowserWindow.getAllWindows()) {
    if (!win.isDestroyed()) win.webContents.send(channel, ...args)
  }
}

/** 每个显示器一个全屏透明遮罩窗（见 docs/02-architecture.md §5） */
export function openOverlays(): void {
  closeOverlays()

  const displays = screen.getAllDisplays()
  const cursorDisplay = screen.getDisplayNearestPoint(screen.getCursorScreenPoint())

  for (const display of displays) {
    const win = new BrowserWindow({
      x: display.bounds.x,
      y: display.bounds.y,
      width: display.bounds.width,
      height: display.bounds.height,
      frame: false,
      transparent: true,
      backgroundColor: '#00000000',
      alwaysOnTop: true,
      skipTaskbar: true,
      resizable: false,
      movable: false,
      minimizable: false,
      maximizable: false,
      fullscreenable: false,
      hasShadow: false,
      roundedCorners: false,
      show: false,
      webPreferences: webPreferences(),
    })

    win.setAlwaysOnTop(true, 'screen-saver')
    win.setBounds(display.bounds)

    win.once('ready-to-show', () => {
      win.show()
      if (display.id === cursorDisplay.id) win.focus()
    })
    win.on('closed', () => overlayWindows.delete(display.id))
    overlayWindows.set(display.id, win)
    loadPage(win, 'overlay', { displayId: String(display.id) })
  }
}

export function closeOverlays(): void {
  for (const win of overlayWindows.values()) {
    if (!win.isDestroyed()) win.destroy()
  }
  overlayWindows.clear()
}

export function hasOpenOverlay(): boolean {
  return overlayWindows.size > 0
}

/**
 * 划词「译」小图标窗：置顶、不占任务栏、透明无边框、**不可聚焦**（WS_EX_NOACTIVATE）：
 * 点击图标不会抢走来源窗口的焦点，选中文本保持原样，点击后再模拟 Ctrl+C 才能取到词
 */
export function ensureSelectionIconWindow(): BrowserWindow {
  if (selectionIconWindow && !selectionIconWindow.isDestroyed()) return selectionIconWindow

  selectionIconWindow = new BrowserWindow({
    width: 44,
    height: 44,
    show: false,
    frame: false,
    transparent: true,
    backgroundColor: '#00000000',
    alwaysOnTop: true,
    skipTaskbar: true,
    resizable: false,
    movable: false,
    minimizable: false,
    maximizable: false,
    focusable: false,
    hasShadow: false,
    roundedCorners: false,
    webPreferences: webPreferences(),
  })
  selectionIconWindow.setAlwaysOnTop(true, 'screen-saver')
  selectionIconWindow.on('close', (event) => {
    if (!quitting) {
      event.preventDefault()
      selectionIconWindow?.hide()
    }
  })
  loadPage(selectionIconWindow, 'selection')
  return selectionIconWindow
}

/** 在选区结束点附近显示「译」图标（默认右下偏移 14px，越界则翻到左上并贴边）；每次显示通知渲染层重播弹出动画 */
export function showSelectionIcon(x: number, y: number): void {
  const win = ensureSelectionIconWindow()
  const display = screen.getDisplayNearestPoint({ x, y })
  const area = display.workArea
  const [width, height] = win.getSize()
  let px = x + 14
  let py = y + 14
  if (px + width > area.x + area.width) px = x - width - 8
  if (py + height > area.y + area.height) py = y - height - 8
  px = Math.max(area.x, Math.min(px, area.x + area.width - width))
  py = Math.max(area.y, Math.min(py, area.y + area.height - height))
  const wasVisible = win.isVisible()
  win.setBounds({ x: Math.round(px), y: Math.round(py), width, height })
  win.showInactive()
  if (!wasVisible) {
    const notify = (): void => {
      if (!win.isDestroyed()) win.webContents.send(IPC.selectionShow)
    }
    if (win.webContents.isLoading()) win.webContents.once('did-finish-load', notify)
    else notify()
  }
}

export function hideSelectionIcon(): void {
  if (selectionIconWindow && !selectionIconWindow.isDestroyed()) selectionIconWindow.hide()
}

/** 屏幕坐标点是否落在「译」图标窗内（含 4px 容差）；图标未显示时返回 false */
export function isPointInSelectionIcon(x: number, y: number): boolean {
  if (!selectionIconWindow || selectionIconWindow.isDestroyed() || !selectionIconWindow.isVisible()) {
    return false
  }
  const b = selectionIconWindow.getBounds()
  return x >= b.x - 4 && x <= b.x + b.width + 4 && y >= b.y - 4 && y <= b.y + b.height + 4
}

/** 划词/剪贴板结果窗：出现在鼠标位置附近（不抢焦点） */
export function showResultAtCursor(): void {
  const win = ensureResultWindow()
  const cursor = screen.getCursorScreenPoint()
  const display = screen.getDisplayNearestPoint(cursor)
  const [width, height] = win.getSize()
  const rect = { x: cursor.x - display.bounds.x, y: cursor.y - display.bounds.y, w: 0, h: 0 }
  const pos = computeAnchoredBounds(display.workArea, display.bounds, rect, { width, height })
  win.setBounds({ x: pos.x, y: pos.y, width, height })
  win.showInactive()
}

/** 主窗口引用（可能为 null；仅用于弹系统对话框等） */
export function getMainWindow(): BrowserWindow | null {
  return mainWindow && !mainWindow.isDestroyed() ? mainWindow : null
}

const thumbIcons = new Map<string, Electron.NativeImage>()

function thumbIcon(name: string): Electron.NativeImage {
  let image = thumbIcons.get(name)
  if (!image) {
    const file = app.isPackaged
      ? join(process.resourcesPath, `${name}.png`)
      : join(app.getAppPath(), 'resources', `${name}.png`)
    image = nativeImage.createFromPath(file)
    thumbIcons.set(name, image)
  }
  return image
}

/**
 * 任务栏缩略图按钮（Windows，Electron 45 的 API 是 setThumbarButtons，见 docs/02 §9 D58）：
 * 上一集 / 播放暂停 / 下一集；点击后向主窗发送 `podcast:playerCommand`。
 */
export function setThumbarButtons(state: Pick<PlayerState, 'playing' | 'hasEpisode'>): void {
  const win = getMainWindow()
  if (!win || process.platform !== 'win32') return
  if (!state.hasEpisode) {
    win.setThumbarButtons([])
    return
  }
  const send = (action: 'toggle' | 'next' | 'previous'): void => {
    win.webContents.send(IPC.podcastPlayerCommand, { action })
  }
  const buttons = [
    { tooltip: '上一集', icon: thumbIcon('thumb-prev'), click: () => send('previous') },
    {
      tooltip: state.playing ? '暂停' : '播放',
      icon: thumbIcon(state.playing ? 'thumb-pause' : 'thumb-play'),
      click: () => send('toggle'),
    },
    { tooltip: '下一集', icon: thumbIcon('thumb-next'), click: () => send('next') },
  ].filter((button) => !button.icon.isEmpty())
  if (buttons.length > 0) win.setThumbarButtons(buttons)
}
