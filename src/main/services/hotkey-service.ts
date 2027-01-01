import { globalShortcut } from 'electron'
import { log } from './logger'

export interface HotkeyState {
  accelerator: string
  registered: boolean
}

let state: HotkeyState = { accelerator: '', registered: false }

/** 注册（或切换）全局热键：先注销旧的，再注册新的；返回是否成功 */
export function registerHotkey(accelerator: string, handler: () => void): boolean {
  try {
    globalShortcut.unregisterAll()
    const registered = globalShortcut.register(accelerator, handler)
    state = { accelerator, registered }
    if (!registered) {
      log.warn('hotkey register failed: already in use', { accelerator })
    }
    return registered
  } catch (err) {
    state = { accelerator, registered: false }
    log.error('hotkey register threw', { accelerator, err: String(err) })
    return false
  }
}

export function getHotkeyState(): HotkeyState {
  return { ...state }
}

export function unregisterAllHotkeys(): void {
  globalShortcut.unregisterAll()
  state = { ...state, registered: false }
}
