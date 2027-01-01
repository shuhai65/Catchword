import type { OcrLine } from './types'

/**
 * PP-OCR（@gutenye/ocr-node / RapidOCR 同源管线）结果转换（纯函数）：
 * 模型返回多边形四点框 + 置信度 mean，这里转成与系统 OCR 一致的 OcrLine（轴对齐外接矩形 + confidence）。
 */

export interface PpocrRawLine {
  text?: string
  /** 识别置信度（@gutenye/ocr-node 字段名为 mean，兼容 score） */
  mean?: number
  score?: number
  box?: number[][]
}

function clamp01(value: number): number {
  if (!Number.isFinite(value)) return 0
  return Math.min(1, Math.max(0, value))
}

export function ppocrTextsToLines(texts: readonly PpocrRawLine[]): OcrLine[] {
  const lines: OcrLine[] = []
  for (const item of texts) {
    const text = (item.text ?? '').replace(/\s+/g, ' ').trim()
    if (text === '') continue
    const points = Array.isArray(item.box) ? item.box : []
    let minX = Number.POSITIVE_INFINITY
    let minY = Number.POSITIVE_INFINITY
    let maxX = Number.NEGATIVE_INFINITY
    let maxY = Number.NEGATIVE_INFINITY
    for (const point of points) {
      if (!Array.isArray(point) || point.length < 2) continue
      const x = Number(point[0])
      const y = Number(point[1])
      if (!Number.isFinite(x) || !Number.isFinite(y)) continue
      minX = Math.min(minX, x)
      minY = Math.min(minY, y)
      maxX = Math.max(maxX, x)
      maxY = Math.max(maxY, y)
    }
    if (!Number.isFinite(minX) || maxX <= minX || maxY <= minY) continue
    const rawScore = typeof item.mean === 'number' ? item.mean : item.score
    lines.push({
      text,
      box: {
        x: Math.round(minX),
        y: Math.round(minY),
        w: Math.round(maxX - minX),
        h: Math.round(maxY - minY),
      },
      confidence: typeof rawScore === 'number' ? clamp01(rawScore) : undefined,
    })
  }
  return lines
}
