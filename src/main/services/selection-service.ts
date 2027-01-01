import { spawn } from 'node:child_process'
import type { ChildProcess } from 'node:child_process'
import { createInterface } from 'node:readline'
import { join } from 'node:path'
import { app } from 'electron'
import { IPC } from '../../shared/ipc'
import { isTranslatableSelectionText } from '../../shared/selection-text'
import { getSettings, updateSettings } from './settings-service'
import { setTraySelectionTranslate } from './tray-service'
import { showResultError, showSelectionLoading, showTextResult } from './capture-service'
import * as wm from '../windows/window-manager'
import { log } from './logger'

/** 点击「译」后等待助手回传选中文字的兜底超时（正常 10–40ms 内返回） */
const CAPTURE_TIMEOUT_MS = 2000

let child: ChildProcess | null = null
let restartTimer: NodeJS.Timeout | null = null
/** 等待助手回传 captured 文本的回调（同一时刻只会有一次取词） */
let captureResolve: ((text: string) => void) | null = null

function helperScriptPath(): string {
  return app.isPackaged
    ? join(process.resourcesPath, 'selection-helper', 'selection-helper.ps1')
    : join(app.getAppPath(), 'native', 'selection-helper', 'selection-helper.ps1')
}

/** 切换划词翻译：写配置 + 同步托盘勾选 + 通知窗口刷新 + 启停鼠标监听助手 */
export function setSelectionTranslate(enabled: boolean): boolean {
  updateSettings({ selectionTranslate: enabled })
  setTraySelectionTranslate(enabled)
  wm.broadcast(IPC.settingsChanged)
  if (enabled) startSelectionHelper()
  else stopSelectionHelper()
  log.info('selection translate toggled', { enabled })
  return enabled
}

/** 启动划词助手（全局鼠标钩子；选中时只报位置，点击图标后才模拟 Ctrl+C 取词），只在开启划词翻译时运行 */
export function startSelectionHelper(): void {
  if (child) return
  // 预热「译」图标窗：窗口与渲染页提前加载好，首次划词即可立即显示
  wm.ensureSelectionIconWindow()
  const exe = ['power', 'shell.exe'].join('')
  const proc = spawn(
    exe,
    ['-STA', '-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-File', helperScriptPath()],
    { windowsHide: true },
  )
  child = proc

  if (proc.stdout) {
    const rl = createInterface({ input: proc.stdout })
    rl.on('line', (line) => handleLine(line))
  }
  proc.stderr?.on('data', (data) => {
    log.warn('selection helper stderr', { chars: String(data).length })
  })
  proc.on('exit', (code) => {
    if (child === proc) child = null
    settleCapture('')
    log.warn('selection helper exited', { code })
    // 仍处于开启状态时 2 秒后重启一次（避免无限刷日志）
    if (getSettings().selectionTranslate && !restartTimer) {
      restartTimer = setTimeout(() => {
        restartTimer = null
        if (getSettings().selectionTranslate) startSelectionHelper()
      }, 2000)
    }
  })
  proc.on('error', (err) => {
    log.warn('selection helper spawn error', { err: String(err) })
  })
}

function settleCapture(text: string): void {
  const resolve = captureResolve
  captureResolve = null
  resolve?.(text)
}

/** 请助手模拟 Ctrl+C 读取当前选中文字（点击「译」图标之后才调用） */
function captureSelectedText(): Promise<string> {
  settleCapture('')
  const proc = child
  const stdin = proc?.stdin
  if (!proc || !stdin || stdin.destroyed) return Promise.resolve('')
  return new Promise((resolve) => {
    let settled = false
    const timer = setTimeout(() => {
      if (settled) return
      settled = true
      captureResolve = null
      resolve('')
    }, CAPTURE_TIMEOUT_MS)
    captureResolve = (text) => {
      if (settled) return
      settled = true
      clearTimeout(timer)
      resolve(text)
    }
    try {
      stdin.write('capture\n')
    } catch {
      settleCapture('')
    }
  })
}

function handleLine(line: string): void {
  const trimmed = line.trim()
  if (!trimmed.startsWith('{')) return
  let msg: { type?: string; x?: number; y?: number; text?: string }
  try {
    msg = JSON.parse(trimmed) as typeof msg
  } catch {
    return
  }
  if (msg.type === 'ready') {
    log.info('selection helper ready')
    return
  }
  // 任意鼠标按下（左/右键）：点不在图标上 → 视为取消选区，隐藏图标
  if (msg.type === 'pointerdown' && typeof msg.x === 'number' && typeof msg.y === 'number') {
    if (!wm.isPointInSelectionIcon(msg.x, msg.y)) {
      cancelSelectionIcon()
    }
    return
  }
  // 助手回传 Ctrl+C 读到的选中文字（点击图标后才会来）
  if (msg.type === 'captured' && typeof msg.text === 'string') {
    settleCapture(msg.text)
    return
  }
  // 选中结束：立即显示图标（不等待剪贴板读取）
  if (msg.type === 'selection' && typeof msg.x === 'number' && typeof msg.y === 'number') {
    if (!getSettings().selectionTranslate) return
    if (wm.hasOpenOverlay()) return
    wm.showSelectionIcon(msg.x, msg.y)
  }
}

export function stopSelectionHelper(): void {
  if (restartTimer) {
    clearTimeout(restartTimer)
    restartTimer = null
  }
  wm.hideSelectionIcon()
  settleCapture('')
  if (child) {
    const proc = child
    child = null
    try {
      proc.stdin?.write('quit\n')
    } catch {
      // 忽略
    }
    try {
      proc.kill()
    } catch {
      // 忽略
    }
  }
}

/** 点击「译」图标：隐藏图标 → 结果窗 loading → 请助手取词 → 取到文本后自动翻译；失败则提示重新划词 */
export function triggerSelectionTranslate(): void {
  const startedAt = Date.now()
  wm.hideSelectionIcon()
  showSelectionLoading()
  void captureSelectedText().then((raw) => {
    const text = raw.trim()
    if (text === '' || !isTranslatableSelectionText(text)) {
      log.info('selection capture empty', { elapsedMs: Date.now() - startedAt })
      showResultError('未读取到选中的文字，请重新划词后再点「译」')
      return
    }
    log.info('selection captured', { chars: text.length, elapsedMs: Date.now() - startedAt })
    showTextResult(text, 'clipboard')
  })
}

export function cancelSelectionIcon(): void {
  wm.hideSelectionIcon()
}
