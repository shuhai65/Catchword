/** OCR 结果质量评估（纯函数）：乱码词比例 + 置信度（PP-OCR）驱动重试与择优 */

export interface OcrQuality {
  tokens: number
  good: number
  bad: number
  /** 乱码词占比：bad / tokens（无 token 时为 1） */
  ratio: number
}

/** 质量评估/置信度策略用到的最小行结构（与 OcrLine 兼容） */
export interface OcrQualityLine {
  text: string
  /** 识别置信度 0–1（PP-OCR 提供；系统 OCR 无） */
  confidence?: number
  box?: { x: number; y: number; w: number; h: number }
}

const GOOD_TOKEN_RE = /^[A-Za-z][A-Za-z'’-]*$/

function coreOf(token: string): string {
  return token
    .replace(/^["'([{]+/, '')
    .replace(/["')\]},.;:!?]+$/, '')
}

export function evaluateOcrLines(lines: readonly { text: string }[]): OcrQuality {
  let good = 0
  let bad = 0
  for (const line of lines) {
    for (const token of line.text.split(/\s+/)) {
      if (token === '') continue
      const core = coreOf(token)
      if (core === '') continue
      if (GOOD_TOKEN_RE.test(core)) good += 1
      else bad += 1
    }
  }
  const tokens = good + bad
  return { tokens, good, bad, ratio: tokens === 0 ? 1 : bad / tokens }
}

/** 有效词为 0 或乱码词占比 > 15% 视为识别质量差，需要走增强 / 放大重识别 */
export function isPoorOcr(lines: readonly { text: string }[]): boolean {
  const quality = evaluateOcrLines(lines)
  return quality.good === 0 || quality.ratio > 0.15
}

/**
 * 候选结果打分：有效词越多越好、乱码词扣分（1 个乱码词 = 扣 2 个有效词）。
 * 用「净得分」而不是只看乱码率，避免「只识别出 1 行但没乱码」的候选击败「识别出整段但有少量乱码」的候选。
 */
export function ocrScore(lines: readonly { text: string }[]): number {
  const quality = evaluateOcrLines(lines)
  return quality.good - 2 * quality.bad
}

/** 平均置信度（只统计带 confidence 的行）；没有任何置信度信息时返回 null */
export function averageConfidence(lines: readonly OcrQualityLine[]): number | null {
  let sum = 0
  let count = 0
  for (const line of lines) {
    if (typeof line.confidence === 'number' && Number.isFinite(line.confidence)) {
      sum += line.confidence
      count += 1
    }
  }
  return count === 0 ? null : sum / count
}

/** 低置信度行占比（confidence < threshold 的行 / 带置信度的行）；无置信度返回 0 */
export function lowConfidenceShare(lines: readonly OcrQualityLine[], threshold = 0.8): number {
  let low = 0
  let count = 0
  for (const line of lines) {
    if (typeof line.confidence === 'number' && Number.isFinite(line.confidence)) {
      count += 1
      if (line.confidence < threshold) low += 1
    }
  }
  return count === 0 ? 0 : low / count
}

/** 行高中位数（物理像素）；无有效框返回 0 */
export function medianLineHeight(lines: readonly OcrQualityLine[]): number {
  const heights = lines
    .map((line) => line.box?.h ?? 0)
    .filter((h) => Number.isFinite(h) && h > 0)
    .sort((a, b) => a - b)
  if (heights.length === 0) return 0
  const mid = Math.floor(heights.length / 2)
  return heights.length % 2 === 0 ? (heights[mid - 1] + heights[mid]) / 2 : heights[mid]
}

/** 小字判定 → 重试放大倍数：行高中位数 < 10px 用 3 倍，< 18px 用 2 倍，否则 1 倍（不放大） */
export function smallTextScale(lines: readonly OcrQualityLine[]): 1 | 2 | 3 {
  const height = medianLineHeight(lines)
  if (height <= 0) return 1
  if (height < 10) return 3
  if (height < 18) return 2
  return 1
}

export interface OcrRetryThresholds {
  /** 平均置信度低于该值视为需要重试（默认 0.85） */
  minAvgConfidence?: number
  /** 单行低置信度阈值（默认 0.8） */
  minLineConfidence?: number
  /** 低置信度行占比超过该值视为需要重试（默认 0.25） */
  maxLowShare?: number
}

/**
 * 是否需要重试（T-403 置信度驱动策略）：
 * - 乱码率高 / 无有效词（isPoorOcr）
 * - 有置信度信息时：平均置信度 < 0.85，或低置信度行（< 0.8）占比 > 25%
 * 系统 OCR 不返回置信度，退化为只看乱码率启发式。
 */
export function needsOcrRetry(
  lines: readonly OcrQualityLine[],
  thresholds: OcrRetryThresholds = {},
): boolean {
  if (isPoorOcr(lines)) return true
  const avg = averageConfidence(lines)
  if (avg === null) return false
  if (avg < (thresholds.minAvgConfidence ?? 0.85)) return true
  return lowConfidenceShare(lines, thresholds.minLineConfidence ?? 0.8) > (thresholds.maxLowShare ?? 0.25)
}

/** 重试后置信度仍偏低（提醒用户核对原文）：平均置信度 < threshold（默认 0.75） */
export function isLowConfidence(lines: readonly OcrQualityLine[], threshold = 0.75): boolean {
  const avg = averageConfidence(lines)
  return avg !== null && avg < threshold
}
