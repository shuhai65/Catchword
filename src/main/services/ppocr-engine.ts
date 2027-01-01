import type { OcrLine } from '../../shared/types'
import { ppocrTextsToLines } from '../../shared/ocr-ppocr'
import { log } from './logger'

/**
 * PP-OCR 端侧引擎（@gutenye/ocr-node：PaddleOCR PP-OCRv4 检测 + 识别模型，ONNX Runtime 推理）：
 * - 模型随依赖内置（@gutenye/ocr-models），完全离线，不上传图片
 * - 首次调用懒加载（动态 import + 加载 ONNX 模型约 1s），应用启动后会后台预热
 * - 返回带置信度的 OcrLine[]，坐标与输入图片像素一致
 */

interface PpocrInstance {
  detect(imagePath: string): Promise<{
    texts?: Array<{ text?: string; mean?: number; score?: number; box?: number[][] }>
  }>
}

let enginePromise: Promise<PpocrInstance> | null = null

async function createEngine(): Promise<PpocrInstance> {
  const mod = await import('@gutenye/ocr-node')
  const created = await mod.default.create()
  log.info('ppocr engine loaded')
  return created
}

function getEngine(): Promise<PpocrInstance> {
  if (!enginePromise) {
    enginePromise = createEngine()
    enginePromise.catch(() => {
      // 加载失败允许下次重试
      enginePromise = null
    })
  }
  return enginePromise
}

/** 后台预热：提前加载模块与 ONNX 模型，首次需要 PP-OCR 时不必再等初始化 */
export async function warmUpPpocr(): Promise<void> {
  try {
    await getEngine()
  } catch (err) {
    log.warn('ppocr warmup failed', { err: String(err) })
  }
}

/** 用 PP-OCR 端侧引擎识别一张图片，返回带置信度的行（原图像素坐标） */
export async function recognizeWithPpocr(imagePath: string): Promise<OcrLine[]> {
  const engine = await getEngine()
  const result = await engine.detect(imagePath)
  return ppocrTextsToLines(result.texts ?? [])
}
