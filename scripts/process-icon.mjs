// 从二次元立绘原图生成应用图标与托盘图标（无第三方依赖，仅用项目已有 pngjs）：
//   node scripts/process-icon.mjs
// 输入：resources/icon-source.png（用户提供的原图，带白色外边距与白色圆角外区域）
// 输出：resources/icon.png（512×512，裁掉白边、圆角外透明）、resources/tray.png（32×32，同一裁切）
import { readFileSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { PNG } from 'pngjs'

const root = join(dirname(fileURLToPath(import.meta.url)), '..')
const srcPath = join(root, 'resources', 'icon-source.png')
const iconOut = join(root, 'resources', 'icon.png')
const trayOut = join(root, 'resources', 'tray.png')

const ICON_SIZE = 512
const TRAY_SIZE = 32

/** 近白且低饱和（白底 / 圆角外白区）判定 */
function isNearWhite(r, g, b) {
  const max = Math.max(r, g, b)
  const min = Math.min(r, g, b)
  return min >= 228 && max - min <= 20
}

/** 从图像边缘向内洪水填充近白像素为透明（保留圆角内侧的浅色高光） */
function makeOutsideTransparent(png) {
  const { width: w, height: h, data } = png
  const visited = new Uint8Array(w * h)
  const stack = []
  const push = (x, y) => {
    if (x < 0 || y < 0 || x >= w || y >= h) return
    const p = y * w + x
    if (visited[p]) return
    const i = p * 4
    if (!isNearWhite(data[i], data[i + 1], data[i + 2])) return
    visited[p] = 1
    stack.push(p)
  }
  for (let x = 0; x < w; x += 1) {
    push(x, 0)
    push(x, h - 1)
  }
  for (let y = 0; y < h; y += 1) {
    push(0, y)
    push(w - 1, y)
  }
  while (stack.length > 0) {
    const p = stack.pop()
    const i = p * 4
    data[i + 3] = 0
    const x = p % w
    const y = (p - x) / w
    push(x + 1, y)
    push(x - 1, y)
    push(x, y + 1)
    push(x, y - 1)
  }
  return png
}

/** 非白内容的外接矩形（裁掉白色外边距） */
function contentBounds(png) {
  const { width: w, height: h, data } = png
  let minX = w
  let minY = h
  let maxX = -1
  let maxY = -1
  for (let y = 0; y < h; y += 1) {
    for (let x = 0; x < w; x += 1) {
      const i = (y * w + x) * 4
      if (data[i + 3] === 0) continue
      if (data[i] < 240 || data[i + 1] < 240 || data[i + 2] < 240) {
        if (x < minX) minX = x
        if (x > maxX) maxX = x
        if (y < minY) minY = y
        if (y > maxY) maxY = y
      }
    }
  }
  return { minX, minY, maxX, maxY }
}

/** 裁出正方形区域（以内容中心为准，四周留少量透明安全边，避免贴边） */
function cropSquare(png, bounds) {
  const { width: w, height: h, data } = png
  const bw = bounds.maxX - bounds.minX + 1
  const bh = bounds.maxY - bounds.minY + 1
  const pad = Math.max(8, Math.round(Math.max(bw, bh) * 0.012))
  const size = Math.max(bw, bh) + pad * 2
  const cx = (bounds.minX + bounds.maxX) / 2
  const cy = (bounds.minY + bounds.maxY) / 2
  let x0 = Math.round(cx - size / 2)
  let y0 = Math.round(cy - size / 2)
  x0 = Math.max(0, Math.min(w - size, x0))
  y0 = Math.max(0, Math.min(h - size, y0))
  const out = new PNG({ width: size, height: size })
  for (let y = 0; y < size; y += 1) {
    for (let x = 0; x < size; x += 1) {
      const si = ((y0 + y) * w + (x0 + x)) * 4
      const di = (y * size + x) * 4
      out.data[di] = data[si]
      out.data[di + 1] = data[si + 1]
      out.data[di + 2] = data[si + 2]
      out.data[di + 3] = data[si + 3]
    }
  }
  return out
}

/** 从源图裁出头部特写（托盘图标在 16–32px 下更易辨认） */
function cropRegion(png, x0, y0, size) {
  const { width: w, height: h, data } = png
  const out = new PNG({ width: size, height: size })
  for (let y = 0; y < size; y += 1) {
    for (let x = 0; x < size; x += 1) {
      const sx = Math.min(w - 1, Math.max(0, x0 + x))
      const sy = Math.min(h - 1, Math.max(0, y0 + y))
      const si = (sy * w + sx) * 4
      const di = (y * size + x) * 4
      out.data[di] = data[si]
      out.data[di + 1] = data[si + 1]
      out.data[di + 2] = data[si + 2]
      out.data[di + 3] = data[si + 3]
    }
  }
  return out
}

/** 给正方形图标套圆角透明遮罩（4×4 子采样抗锯齿） */
function applyRoundedMask(png, radius) {
  const { width: w, height: h, data } = png
  const r = Math.min(radius, w / 2, h / 2)
  const inside = (px, py) => {
    const nx = Math.min(Math.max(px, r), w - r)
    const ny = Math.min(Math.max(py, r), h - r)
    const dx = px - nx
    const dy = py - ny
    return dx * dx + dy * dy <= r * r
  }
  for (let y = 0; y < h; y += 1) {
    for (let x = 0; x < w; x += 1) {
      let hits = 0
      for (let sy = 0; sy < 4; sy += 1) {
        for (let sx = 0; sx < 4; sx += 1) {
          if (inside(x + (sx + 0.5) / 4, y + (sy + 0.5) / 4)) hits += 1
        }
      }
      const i = (y * w + x) * 4
      data[i + 3] = Math.round((data[i + 3] * hits) / 16)
    }
  }
  return png
}

/** 高质量缩小（盒式滤波 + 预乘 alpha 平均，避免透明边缘发白） */
function downscale(png, dw, dh) {
  const { width: sw, height: sh, data } = png
  const out = new PNG({ width: dw, height: dh })
  const scaleX = sw / dw
  const scaleY = sh / dh
  for (let y = 0; y < dh; y += 1) {
    const sy0 = y * scaleY
    const sy1 = Math.min(sh, (y + 1) * scaleY)
    for (let x = 0; x < dw; x += 1) {
      const sx0 = x * scaleX
      const sx1 = Math.min(sw, (x + 1) * scaleX)
      let r = 0
      let g = 0
      let b = 0
      let a = 0
      let weight = 0
      const iy0 = Math.floor(sy0)
      const iy1 = Math.min(sh - 1, Math.ceil(sy1) - 1)
      const ix0 = Math.floor(sx0)
      const ix1 = Math.min(sw - 1, Math.ceil(sx1) - 1)
      for (let sy = iy0; sy <= iy1; sy += 1) {
        const wy = Math.min(sy + 1, sy1) - Math.max(sy, sy0)
        if (wy <= 0) continue
        for (let sx = ix0; sx <= ix1; sx += 1) {
          const wx = Math.min(sx + 1, sx1) - Math.max(sx, sx0)
          if (wx <= 0) continue
          const wgt = wx * wy
          const si = (sy * sw + sx) * 4
          const alpha = data[si + 3] / 255
          r += data[si] * alpha * wgt
          g += data[si + 1] * alpha * wgt
          b += data[si + 2] * alpha * wgt
          a += alpha * wgt
          weight += wgt
        }
      }
      const di = (y * dw + x) * 4
      if (a > 0) {
        out.data[di] = Math.round(r / a)
        out.data[di + 1] = Math.round(g / a)
        out.data[di + 2] = Math.round(b / a)
        out.data[di + 3] = Math.round((a / weight) * 255)
      } else {
        out.data[di] = 0
        out.data[di + 1] = 0
        out.data[di + 2] = 0
        out.data[di + 3] = 0
      }
    }
  }
  return out
}

const source = PNG.sync.read(readFileSync(srcPath))
const bounds = contentBounds(source)
const transparent = makeOutsideTransparent(source)
const cropped = cropSquare(transparent, bounds)
const icon = downscale(cropped, ICON_SIZE, ICON_SIZE)
// 托盘图标：裁头部特写（脸 + 耳机 + 词卡）并套圆角，16–32px 下比整图更易辨认
// 取景在圆角方块内部（不含方块外透明角），再统一套圆角遮罩
const trayCrop = cropRegion(transparent, 100, 80, 1040)
const tray = applyRoundedMask(downscale(trayCrop, TRAY_SIZE, TRAY_SIZE), 6)
writeFileSync(iconOut, PNG.sync.write(icon))
writeFileSync(trayOut, PNG.sync.write(tray))
console.log(
  `source ${source.width}x${source.height} → crop ${cropped.width}x${cropped.height} ` +
    `(bbox ${bounds.minX},${bounds.minY}–${bounds.maxX},${bounds.maxY}) → icon ${ICON_SIZE}, tray ${TRAY_SIZE}`,
)
