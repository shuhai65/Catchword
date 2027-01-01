import { PNG } from 'pngjs'

const HP_GAIN = 1.4
/** 判定文字像素时相对 128 的最小偏离：背景有细纹理/噪点时 Otsu 阈值偏低，需要靠它过滤噪点 */
const TEXT_MARGIN = 20

function boxBlur(gray: Float32Array, width: number, height: number, radius: number): Float32Array {
  const integral = new Float64Array((width + 1) * (height + 1))
  for (let y = 0; y < height; y++) {
    let rowSum = 0
    for (let x = 0; x < width; x++) {
      rowSum += gray[y * width + x]
      integral[(y + 1) * (width + 1) + (x + 1)] = integral[y * (width + 1) + (x + 1)] + rowSum
    }
  }
  const out = new Float32Array(width * height)
  for (let y = 0; y < height; y++) {
    const y0 = Math.max(0, y - radius)
    const y1 = Math.min(height - 1, y + radius)
    for (let x = 0; x < width; x++) {
      const x0 = Math.max(0, x - radius)
      const x1 = Math.min(width - 1, x + radius)
      const sum =
        integral[(y1 + 1) * (width + 1) + (x1 + 1)] -
        integral[y0 * (width + 1) + (x1 + 1)] -
        integral[(y1 + 1) * (width + 1) + x0] +
        integral[y0 * (width + 1) + x0]
      out[y * width + x] = sum / ((y1 - y0 + 1) * (x1 - x0 + 1))
    }
  }
  return out
}

/** Otsu 阈值（0–255 直方图最大类间方差） */
export function otsuThreshold(values: ArrayLike<number>): number {
  const hist = new Array<number>(256).fill(0)
  for (let i = 0; i < values.length; i++) {
    const v = Math.max(0, Math.min(255, Math.round(values[i])))
    hist[v] += 1
  }
  const total = values.length
  let sum = 0
  for (let i = 0; i < 256; i++) sum += i * hist[i]
  let sumB = 0
  let wB = 0
  let maxVar = -1
  let thresh = 128
  for (let t = 0; t < 256; t++) {
    wB += hist[t]
    if (wB === 0) continue
    const wF = total - wB
    if (wF === 0) break
    sumB += t * hist[t]
    const mB = sumB / wB
    const mF = (sum - sumB) / wF
    const v = wB * wF * (mB - mF) ** 2
    if (v > maxVar) {
      maxVar = v
      thresh = t
    }
  }
  return thresh
}

export type OcrPolarity = 'bright' | 'dark'

/**
 * OCR 预处理（纯函数，见 docs/04-contracts.md §5.3）：
 * 灰度 → 局部均值高通（半径随图尺寸 8–24px，增益 2.4）→ Otsu 二值化 → 文字为黑、背景为白。
 * polarity：'bright' 表示浅色文字（字幕 / 深色主题 / 花哨背景），'dark' 表示深色文字（白底文档）。
 * 用于 Windows OCR 直接识别效果差的低对比度 / 花哨背景场景。
 */
export function enhanceForOcr(input: Buffer, polarity: OcrPolarity = 'bright'): Buffer {
  const src = PNG.sync.read(input)
  const { width, height, data } = src
  const gray = new Float32Array(width * height)
  for (let p = 0; p < width * height; p++) {
    const i = p * 4
    gray[p] = 0.299 * data[i] + 0.587 * data[i + 1] + 0.114 * data[i + 2]
  }

  const radius = Math.max(8, Math.min(24, Math.round(Math.min(width, height) / 40)))
  const mean = boxBlur(gray, width, height, radius)
  const hp = new Float32Array(width * height)
  for (let p = 0; p < width * height; p++) {
    hp[p] = Math.max(0, Math.min(255, 128 + (gray[p] - mean[p]) * HP_GAIN))
  }

  const otsu = otsuThreshold(hp)
  // 浅字：文字在 hp 高位（高于 128 + 余量）；深字：文字在 hp 低位（低于 128 - 余量）。
  // 背景有细纹理/噪点时 Otsu 会偏低甚至退化为 0，用上下限把阈值钳在合理区间内。
  const cut =
    polarity === 'bright'
      ? Math.min(Math.max(otsu, 128 + TEXT_MARGIN), 128 + 80)
      : Math.max(Math.min(otsu, 128 - TEXT_MARGIN), 128 - 60)

  const out = new PNG({ width, height })
  for (let p = 0; p < width * height; p++) {
    const isText = polarity === 'bright' ? hp[p] > cut : hp[p] < cut
    const v = isText ? 0 : 255
    out.data[p * 4] = v
    out.data[p * 4 + 1] = v
    out.data[p * 4 + 2] = v
    out.data[p * 4 + 3] = 255
  }
  return PNG.sync.write(out)
}
