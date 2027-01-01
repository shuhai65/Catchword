import { describe, expect, it } from 'vitest'
import {
  averageConfidence,
  evaluateOcrLines,
  isLowConfidence,
  isPoorOcr,
  lowConfidenceShare,
  medianLineHeight,
  needsOcrRetry,
  ocrScore,
  smallTextScale,
} from '../../src/shared/ocr-quality'

describe('evaluateOcrLines（OCR 质量评估）', () => {
  it('干净文本乱码率为 0', () => {
    const lines = [{ text: 'Some who had lost their families came together.' }]
    const q = evaluateOcrLines(lines)
    expect(q).toMatchObject({ tokens: 8, good: 8, bad: 0, ratio: 0 })
    expect(isPoorOcr(lines)).toBe(false)
  })

  it('带引号、连字符、标点的词算有效词', () => {
    const q = evaluateOcrLines([
      { text: 'real-time updates, "When\'s Mommy home?" He had no answer.' },
    ])
    expect(q.bad).toBe(0)
    expect(q.good).toBe(9)
  })

  it('乱码词被计数并判为质量差', () => {
    const lines = [
      { text: 'Some øwho>had lost the!r frjéndS •forced Ito watch drj@h @Jnovie' },
    ]
    const q = evaluateOcrLines(lines)
    expect(q.bad).toBeGreaterThanOrEqual(6)
    expect(q.ratio).toBeGreaterThan(0.15)
    expect(isPoorOcr(lines)).toBe(true)
  })

  it('空结果或纯符号判为质量差', () => {
    expect(evaluateOcrLines([]).ratio).toBe(1)
    expect(isPoorOcr([])).toBe(true)
    expect(isPoorOcr([{ text: '--- ...' }])).toBe(true)
  })

  it('净得分：整段少量乱码的候选优于只识别出一行的干净候选', () => {
    // 原图式结果：约 80 个有效词、26 个乱码词
    const whole = [{ text: 'Some Of. -the wöunded made it to hospitals by looking at real±time updates oh the web OtherS saqv Oeople' }]
    // 只识别出一行：8 个有效词、1 个乱码词
    const sparse = [{ text: "The young were hit the hardest, and before '1" }]
    const q1 = evaluateOcrLines(whole)
    const q2 = evaluateOcrLines(sparse)
    expect(q1.ratio).toBeGreaterThan(q2.ratio)
    expect(ocrScore(whole)).toBeGreaterThan(ocrScore(sparse))
  })
})

describe('置信度与重试策略（T-403）', () => {
  const box = (h: number) => ({ x: 0, y: 0, w: 100, h })

  it('averageConfidence：无置信度返回 null，混合时只统计带置信度的行', () => {
    expect(averageConfidence([{ text: 'hello' }])).toBeNull()
    expect(
      averageConfidence([
        { text: 'hello', confidence: 0.9 },
        { text: 'world', confidence: 0.7 },
        { text: 'plain' },
      ]),
    ).toBeCloseTo(0.8, 5)
  })

  it('lowConfidenceShare：低置信度行占比', () => {
    const lines = [
      { text: 'a', confidence: 0.95 },
      { text: 'b', confidence: 0.6 },
      { text: 'c', confidence: 0.79 },
      { text: 'd', confidence: 0.9 },
    ]
    expect(lowConfidenceShare(lines)).toBe(0.5)
    expect(lowConfidenceShare(lines, 0.5)).toBe(0)
    expect(lowConfidenceShare([{ text: 'x' }])).toBe(0)
  })

  it('medianLineHeight 与 smallTextScale：按行高中位数决定放大倍数', () => {
    expect(medianLineHeight([{ text: 'a', box: box(10) }, { text: 'b', box: box(30) }])).toBe(20)
    expect(medianLineHeight([])).toBe(0)
    expect(smallTextScale([{ text: 'a', box: box(8) }])).toBe(3)
    expect(smallTextScale([{ text: 'a', box: box(14) }])).toBe(2)
    expect(smallTextScale([{ text: 'a', box: box(24) }])).toBe(1)
    expect(smallTextScale([{ text: 'no-box' }])).toBe(1)
  })

  it('needsOcrRetry：乱码率高直接重试；有置信度时看平均置信度与低置信度占比', () => {
    // 无置信度（系统 OCR）：只按乱码率启发式
    expect(needsOcrRetry([{ text: 'clean english sentence here' }])).toBe(false)
    expect(needsOcrRetry([{ text: 'øwho>had the!r frjéndS' }])).toBe(true)

    // 高置信度干净结果不重试
    expect(
      needsOcrRetry([
        { text: 'clean english sentence', confidence: 0.96 },
        { text: 'another clean line', confidence: 0.94 },
      ]),
    ).toBe(false)

    // 平均置信度 < 0.85 → 重试
    expect(
      needsOcrRetry([
        { text: 'clean english sentence', confidence: 0.8 },
        { text: 'another clean line', confidence: 0.82 },
      ]),
    ).toBe(true)

    // 平均置信度够高（0.86）但低置信度行占比 > 25%（1/3）→ 重试
    expect(
      needsOcrRetry([
        { text: 'clean english sentence', confidence: 0.99 },
        { text: 'clean line two', confidence: 0.99 },
        { text: 'garbled snere', confidence: 0.6 },
      ]),
    ).toBe(true)

    // 阈值可调
    expect(
      needsOcrRetry([{ text: 'clean english sentence', confidence: 0.84 }], { minAvgConfidence: 0.8 }),
    ).toBe(false)
  })

  it('isLowConfidence：重试后平均置信度仍 < 0.75 才提示核对原文', () => {
    expect(isLowConfidence([{ text: 'x', confidence: 0.7 }])).toBe(true)
    expect(isLowConfidence([{ text: 'x', confidence: 0.8 }])).toBe(false)
    expect(isLowConfidence([{ text: 'no confidence' }])).toBe(false)
  })
})
