import { describe, expect, it } from 'vitest'
import { PNG } from 'pngjs'
import { enhanceForOcr, otsuThreshold } from '../../src/main/services/image-enhance'

type RGB = [number, number, number]

function makePng(
  width: number,
  height: number,
  pixel: (x: number, y: number) => RGB,
): Buffer {
  const png = new PNG({ width, height })
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const [r, g, b] = pixel(x, y)
      const i = (y * width + x) * 4
      png.data[i] = r
      png.data[i + 1] = g
      png.data[i + 2] = b
      png.data[i + 3] = 255
    }
  }
  return PNG.sync.write(png)
}

function readPixel(png: PNG, x: number, y: number): number {
  return png.data[(y * png.width + x) * 4]
}

/** 模拟文字笔画：块内宽 2px 的竖条（而不是实心块），更接近真实细笔画 */
const isStroke = (x: number, y: number): boolean =>
  x >= 10 && x < 50 && y >= 20 && y < 40 && (x - 10) % 6 < 2

describe('enhanceForOcr（OCR 预处理）', () => {
  it('浅色文字 + 中灰背景：文字变黑、背景变白', () => {
    const input = makePng(64, 64, (x, y) => {
      if (isStroke(x, y)) return [245, 245, 245]
      const v = 130 + ((x + y) % 3)
      return [v, v, v]
    })
    const out = PNG.sync.read(enhanceForOcr(input, 'bright'))
    expect(out.width).toBe(64)
    expect(out.height).toBe(64)
    // 笔画内部为黑，远处背景为白
    expect(readPixel(out, 11, 30)).toBe(0)
    expect(readPixel(out, 23, 25)).toBe(0)
    expect(readPixel(out, 5, 5)).toBe(255)
    expect(readPixel(out, 58, 58)).toBe(255)
  })

  it('深色文字 + 浅色背景：同样输出黑字白底', () => {
    const input = makePng(64, 64, (x, y) => {
      if (isStroke(x, y)) return [20, 20, 20]
      return [240, 240, 240]
    })
    const out = PNG.sync.read(enhanceForOcr(input, 'dark'))
    expect(readPixel(out, 11, 30)).toBe(0)
    expect(readPixel(out, 23, 25)).toBe(0)
    expect(readPixel(out, 5, 5)).toBe(255)
  })

  it('输出为纯二值图（只有 0 与 255）', () => {
    const input = makePng(64, 64, (x, y) => {
      if (isStroke(x, y)) return [250, 250, 250]
      return [128, 128, 128]
    })
    const out = PNG.sync.read(enhanceForOcr(input, 'bright'))
    const values = new Set<number>()
    for (let p = 0; p < out.width * out.height; p++) values.add(out.data[p * 4])
    expect([...values].sort((a, b) => a - b)).toEqual([0, 255])
  })
})

describe('otsuThreshold', () => {
  it('双峰分布阈值落在两峰之间', () => {
    const values = [...new Array(100).fill(20), ...new Array(100).fill(230)]
    const t = otsuThreshold(values)
    expect(t).toBeGreaterThanOrEqual(20)
    expect(t).toBeLessThan(230)
  })

  it('全相同值时回退到 128', () => {
    expect(otsuThreshold(new Array(50).fill(100))).toBe(128)
  })
})
