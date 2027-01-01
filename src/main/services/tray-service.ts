import { app, Menu, nativeImage, Tray } from 'electron'
import { join } from 'node:path'
import type { PlayerState } from '../../shared/podcast/types'
import { log } from './logger'

let tray: Tray | null = null
let trayActions: TrayActions | null = null
let hotkeyLabel = ''
let selectionTranslate = false
let playerState: PlayerState = { playing: false, hasEpisode: false, title: '' }

export interface TrayActions {
  onCapture: () => void
  onShowMain: () => void
  onToggleSelectionTranslate: () => void
  onTogglePlay: () => void
  onNext: () => void
  onPrevious: () => void
}

function buildMenu(actions: TrayActions): Menu {
  const items: Electron.MenuItemConstructorOptions[] = [
    { label: `截屏翻译 (${hotkeyLabel})`, click: actions.onCapture },
    { label: '显示主窗口', click: actions.onShowMain },
    { type: 'separator' },
    {
      label: '划词翻译（选中文字显示图标）',
      type: 'checkbox',
      checked: selectionTranslate,
      click: actions.onToggleSelectionTranslate,
    },
  ]
  if (playerState.hasEpisode) {
    const title = playerState.title.length > 36 ? `${playerState.title.slice(0, 35)}…` : playerState.title
    items.push(
      { type: 'separator' },
      { label: title || '正在播放', enabled: false },
      { label: playerState.playing ? '暂停' : '播放', click: actions.onTogglePlay },
      { label: '下一集', click: actions.onNext },
      { label: '上一集', click: actions.onPrevious },
    )
  }
  items.push({ type: 'separator' }, { label: '退出', click: () => app.quit() })
  return Menu.buildFromTemplate(items)
}

export function createTray(
  actions: TrayActions,
  hotkeyDisplay: string,
  selectionTranslateEnabled: boolean,
): Tray {
  trayActions = actions
  hotkeyLabel = hotkeyDisplay
  selectionTranslate = selectionTranslateEnabled

  const iconPath = app.isPackaged
    ? join(process.resourcesPath, 'tray.png')
    : join(app.getAppPath(), 'resources', 'tray.png')
  const image = nativeImage.createFromPath(iconPath)

  tray = new Tray(image.isEmpty() ? nativeImage.createEmpty() : image)
  tray.setToolTip('Catchword — 截屏翻译与生词笔记')
  tray.setContextMenu(buildMenu(actions))
  tray.on('click', () => actions.onShowMain())
  return tray
}

/** 热键修改后刷新托盘菜单里的显示文字 */
export function setTrayHotkey(hotkeyDisplay: string): void {
  hotkeyLabel = hotkeyDisplay
  if (tray && trayActions) tray.setContextMenu(buildMenu(trayActions))
}

/** 划词翻译开关变化后刷新托盘菜单勾选状态 */
export function setTraySelectionTranslate(enabled: boolean): void {
  selectionTranslate = enabled
  if (tray && trayActions) tray.setContextMenu(buildMenu(trayActions))
}

/** 播放状态变化后刷新托盘菜单（播放/暂停、下一集、上一集、当前单集标题） */
export function setTrayPlayerState(state: PlayerState): void {
  const same =
    playerState.playing === state.playing &&
    playerState.hasEpisode === state.hasEpisode &&
    playerState.title === state.title
  if (same) return
  playerState = { ...state }
  if (tray && trayActions) tray.setContextMenu(buildMenu(trayActions))
}

export function showBalloon(title: string, content: string): void {
  try {
    tray?.displayBalloon({ title, content })
  } catch (err) {
    log.warn('tray balloon failed', { err: String(err) })
  }
}
