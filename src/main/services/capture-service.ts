import { desktopCapturer, screen, shell } from 'electron'
import { mkdirSync, rmSync, writeFileSync } from 'node:fs'
import { join, resolve, sep } from 'node:path'
import { AppError, ERROR_MESSAGES } from '../../shared/errors'
import { IPC } from '../../shared/ipc'
import type { CaptureSelection, Rect, ResultUpdate } from '../../shared/types'
import { getPaths, removeOrphanPngs } from './paths'
import { log } from './logger'
import * as wm from '../windows/window-manager'
import { recognizeImage } from './ocr-service'
import { reconstructLayout } from './layout-service'
import { getSettings } from './settings-service'
import { listReferencedScreenshotPaths } from './note-service'

const HIDE_SETTLE_MS = 200

let lastResult: ResultUpdate | null = null

function sleep(ms: number): Promise<void> {
  return new Promise((resolveSleep) => setTimeout(resolveSleep, ms))
}

function clamp(value: number, min: number, max: number): number {
  return Math.min(Math.max(value, min), max)
}

export function getLastResult(): ResultUpdate | null {
  return lastResult
}

/** 唤醒截屏：每个显示器弹出遮罩 */
export function startCapture(): void {
  wm.openOverlays()
}

/** 划词 / 剪贴板触发：推送纯文本结果（无截图），结果窗收到后自动翻译 */
export function showTextResult(text: string, source: 'clipboard'): void {
  pushResult({ status: 'text', text, source })
  wm.showResultAtCursor()
}

/** 点击「译」图标后先弹结果窗 loading（正在读取选中文字），取到文本后再推 text 自动翻译 */
export function showSelectionLoading(): void {
  pushResult({ status: 'loading', stage: 'selection' })
  wm.showResultAtCursor()
}

/** 划词取词失败：结果窗展示错误提示 */
export function showResultError(message: string): void {
  wm.showResultAtCursor()
  pushResult({ status: 'error', message })
}

/**
 * 选区确认后的链路（两步式，M2.5）：
 * 关遮罩 → 隐藏旧结果窗 → 等画面稳定 → 截屏裁剪 → 弹出结果窗（loading）→ OCR → 版面还原
 * → 推 `ocr` 状态给结果窗（展示原图与原文）；翻译由用户在结果窗点「翻译」后调用 translate:run 完成
 */
export async function handleSelection(selection: CaptureSelection): Promise<void> {
  const startedAt = Date.now()
  wm.closeOverlays()
  // 先隐藏可能还开着的旧结果窗，再截屏：任何自家窗口都不能出现在截取画面里
  wm.hideResultWindow()
  pushResult({ status: 'loading', stage: 'capture' })
  let resultShown = false

  try {
    await sleep(HIDE_SETTLE_MS)
    const shot = await grabSelection(selection.displayId, selection.rect)

    // 截屏完成后再弹出结果窗：否则结果窗正好盖住选区，截到的就不是用户框选的内容
    wm.showResultNear(selection.displayId, selection.rect)
    resultShown = true

    pushResult({ status: 'loading', stage: 'ocr' })
    let ocr
    try {
      ocr = await recognizeImage(shot.filePath, shot.height)
    } finally {
      // 未开启「保存截屏原图」时，识别完成后即删除临时图（结果窗仍用内存中的 base64 预览）
      if (shot.filePath !== shot.imagePath) removeFile(shot.filePath)
    }
    const layout = reconstructLayout(ocr.lines)
    const ocrText = layout.text.trim()
    if (ocrText === '') {
      throw new AppError('E_OCR_FAILED', '没有识别到文字，请重新框选或改用文本输入')
    }

    pushResult({
      status: 'ocr',
      imageDataUrl: shot.imageDataUrl,
      imagePath: shot.imagePath,
      width: shot.width,
      height: shot.height,
      ocrText,
      warnings: ocr.warnings,
    })
    log.info('capture ocr done', {
      width: shot.width,
      height: shot.height,
      chars: ocrText.length,
      elapsedMs: Date.now() - startedAt,
    })
  } catch (err) {
    const message = err instanceof AppError ? err.message : ERROR_MESSAGES.E_CAPTURE_FAILED
    if (!resultShown) wm.showResultNear(selection.displayId, selection.rect)
    pushResult({ status: 'error', message })
    log.warn('capture pipeline failed', { err: String(err) })
  }
}

function removeFile(file: string): void {
  try {
    rmSync(file, { force: true })
  } catch {
    // 清理失败忽略
  }
}

function pushResult(update: ResultUpdate): void {
  lastResult = update
  wm.sendToResult(IPC.resultUpdate, update)
}

async function grabSelection(
  displayId: number,
  rect: Rect,
): Promise<{
  imageDataUrl: string
  /** 对外暴露的原图路径：开启「保存截屏原图」时为归档路径，关闭时为空串（不归档/不写入笔记） */
  imagePath: string
  /** OCR 用的实际文件路径（关闭保存时在 tmp/ 下的临时文件） */
  filePath: string
  width: number
  height: number
}> {
  const displays = screen.getAllDisplays()
  const index = displays.findIndex((d) => d.id === displayId)
  const display = index >= 0 ? displays[index] : screen.getPrimaryDisplay()

  const thumbnailSize = {
    width: Math.round(display.size.width * display.scaleFactor),
    height: Math.round(display.size.height * display.scaleFactor),
  }
  const sources = await desktopCapturer.getSources({ types: ['screen'], thumbnailSize })
  const source =
    sources.find((s) => s.display_id === String(display.id)) ??
    sources[index >= 0 ? index : 0] ??
    sources[0]
  if (!source) throw new AppError('E_CAPTURE_FAILED', '未找到可截取的屏幕')

  const captured = source.thumbnail
  const capturedSize = captured.getSize()
  if (captured.isEmpty() || capturedSize.width === 0 || capturedSize.height === 0) {
    throw new AppError('E_CAPTURE_FAILED', '截屏结果为空')
  }

  // 防御式换算：用实际返回的图宽反算比例，不盲信 scaleFactor（见 docs/06-risks.md §2.1）
  const scale = capturedSize.width / display.size.width
  const x = clamp(Math.round(rect.x * scale), 0, capturedSize.width - 1)
  const y = clamp(Math.round(rect.y * scale), 0, capturedSize.height - 1)
  const width = clamp(Math.round(rect.w * scale), 1, capturedSize.width - x)
  const height = clamp(Math.round(rect.h * scale), 1, capturedSize.height - y)

  const image = captured.crop({ x, y, width, height })
  if (image.isEmpty()) throw new AppError('E_CAPTURE_FAILED', '裁剪结果为空')

  const png = image.toPNG()
  const outSize = image.getSize()
  const now = new Date()
  const saveScreenshot = getSettings().saveScreenshot
  let file: string
  if (saveScreenshot) {
    const month = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}`
    const dir = join(getPaths().screenshots, month)
    mkdirSync(dir, { recursive: true })
    file = join(dir, `capture-${now.getTime()}.png`)
  } else {
    file = join(getPaths().tmp, `capture-${now.getTime()}.png`)
  }
  writeFileSync(file, png)

  return {
    imageDataUrl: `data:image/png;base64,${png.toString('base64')}`,
    imagePath: saveScreenshot ? file : '',
    filePath: file,
    width: outSize.width,
    height: outSize.height,
  }
}

/**
 * 清理 screenshots/ 下未被任何笔记引用的孤儿截图（截屏后未保存笔记、识别失败等遗留）
 * 返回删除数量；只处理 screenshots 目录内的 .png 文件
 */
export function cleanupOrphanScreenshots(): { removed: number } {
  const referenced = new Set(listReferencedScreenshotPaths().map((p) => resolve(p)))
  const removed = removeOrphanPngs(getPaths().screenshots, referenced)
  if (removed > 0) log.info('orphan screenshots cleaned', { removed })
  return { removed }
}

/** 在资源管理器中定位刚截取的图片；只允许打开 screenshots 目录内的文件 */
export function revealCapture(filePath: string): void {
  const root = resolve(getPaths().screenshots)
  const target = resolve(filePath)
  if (target !== root && !target.startsWith(root + sep)) {
    log.warn('reveal rejected: path outside screenshots dir')
    return
  }
  shell.showItemInFolder(target)
}
