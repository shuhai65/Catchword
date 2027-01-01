import { describe, expect, it } from 'vitest'
import { ppocrTextsToLines } from '../../src/shared/ocr-ppocr'

describe('ppocrTextsToLines（PP-OCR 结果转换）', () => {
  it('多边形四点框转轴对齐外接矩形，mean 映射为 confidence', () => {
    const lines = ppocrTextsToLines([
      {
        text: '  Hello   world ',
        mean: 0.958,
        box: [
          [37, 7],
          [654, 7],
          [654, 27],
          [37, 27],
        ],
      },
    ])
    expect(lines).toEqual([
      { text: 'Hello world', box: { x: 37, y: 7, w: 617, h: 20 }, confidence: 0.958 },
    ])
  })

  it('兼容 score 字段并钳制置信度到 0–1；无置信度时留空', () => {
    const lines = ppocrTextsToLines([
      { text: 'a', score: 1.2, box: [[0, 0], [10, 0], [10, 5], [0, 5]] },
      { text: 'b', mean: -0.5, box: [[0, 10], [10, 10], [10, 15], [0, 15]] },
      { text: 'c', box: [[0, 20], [10, 20], [10, 25], [0, 25]] },
    ])
    expect(lines.map((l) => l.confidence)).toEqual([1, 0, undefined])
  })

  it('跳过空文本与无效框', () => {
    const lines = ppocrTextsToLines([
      { text: '   ', box: [[0, 0], [10, 0], [10, 5], [0, 5]] },
      { text: 'no-box' },
      { text: 'flat', box: [[0, 0], [0, 0], [0, 0], [0, 0]] },
      { text: 'ok', box: [[1, 2], [11, 2], [11, 9], [1, 9]] },
    ])
    expect(lines).toHaveLength(1)
    expect(lines[0]).toMatchObject({ text: 'ok', box: { x: 1, y: 2, w: 10, h: 7 } })
  })
})
