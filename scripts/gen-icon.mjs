// 【旧版】程序化生成扁平图标脚本（已被 scripts/process-icon.mjs + resources/icon-source.png 取代）。
// 运行本脚本会用旧版扁平图标覆盖 resources/icon.png 与 resources/tray.png；除非要回退到旧图标，否则不要执行。
// 生成应用图标与托盘图标（无第三方依赖）：node scripts/gen-icon.mjs
import { deflateSync } from 'node:zlib'
import { mkdirSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

const root = join(dirname(fileURLToPath(import.meta.url)), '..')
const outDir = join(root, 'resources')
mkdirSync(outDir, { recursive: true })

const CRC_TABLE = (() => {
  const table = new Int32Array(256)
  for (let n = 0; n < 256; n++) {
    let c = n
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1
    table[n] = c
  }
  return table
})()

function crc32(buf) {
  let crc = 0xffffffff
  for (let i = 0; i < buf.length; i++) crc = CRC_TABLE[(crc ^ buf[i]) & 0xff] ^ (crc >>> 8)
  return (crc ^ 0xffffffff) >>> 0
}

function chunk(type, data) {
  const len = Buffer.alloc(4)
  len.writeUInt32BE(data.length)
  const typeBuf = Buffer.from(type, 'ascii')
  const crcBuf = Buffer.alloc(4)
  crcBuf.writeUInt32BE(crc32(Buffer.concat([typeBuf, data])))
  return Buffer.concat([len, typeBuf, data, crcBuf])
}

function encodePng(size, rgba) {
  const sig = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])
  const ihdr = Buffer.alloc(13)
  ihdr.writeUInt32BE(size, 0)
  ihdr.writeUInt32BE(size, 4)
  ihdr[8] = 8
  ihdr[9] = 6
  const stride = size * 4
  const raw = Buffer.alloc((stride + 1) * size)
  for (let y = 0; y < size; y++) {
    raw[y * (stride + 1)] = 0
    rgba.copy(raw, y * (stride + 1) + 1, y * stride, (y + 1) * stride)
  }
  return Buffer.concat([
    sig,
    chunk('IHDR', ihdr),
    chunk('IDAT', deflateSync(raw, { level: 9 })),
    chunk('IEND', Buffer.alloc(0)),
  ])
}

function inRounded(u, v, x, y, w, h, r) {
  const rr = Math.min(r, w / 2, h / 2)
  const cx = Math.min(Math.max(u, x + rr), x + w - rr)
  const cy = Math.min(Math.max(v, y + rr), y + h - rr)
  return Math.hypot(u - cx, v - cy) <= rr
}

const SS = 4
const BG = [0x2f, 0x6f, 0xed]
const WHITE = [255, 255, 255]
const AMBER = [0xff, 0xc5, 0x3d]
const BARS = [
  [0.2, 0.28, 0.44],
  [0.2, 0.46, 0.3],
  [0.2, 0.64, 0.36],
]

function render(size) {
  const W = size * SS
  const out = Buffer.alloc(size * size * 4)
  const dotX = 0.585
  const dotY = 0.5
  for (let py = 0; py < size; py++) {
    for (let px = 0; px < size; px++) {
      let r = 0
      let g = 0
      let b = 0
      let a = 0
      for (let sy = 0; sy < SS; sy++) {
        for (let sx = 0; sx < SS; sx++) {
          const u = (px * SS + sx + 0.5) / W
          const v = (py * SS + sy + 0.5) / W
          let cr = 0
          let cg = 0
          let cb = 0
          let ca = 0
          if (inRounded(u, v, 0.05, 0.05, 0.9, 0.9, 0.2)) {
            ;[cr, cg, cb] = BG
            ca = 1
          }
          for (const [bx, by, bw] of BARS) {
            if (inRounded(u, v, bx, by, bw, 0.08, 0.04)) {
              ;[cr, cg, cb] = WHITE
              ca = 1
            }
          }
          if (Math.hypot(u - dotX, v - dotY) < 0.058) {
            ;[cr, cg, cb] = AMBER
            ca = 1
          }
          r += cr * ca
          g += cg * ca
          b += cb * ca
          a += ca
        }
      }
      const n = SS * SS
      const idx = (py * size + px) * 4
      const alpha = a / n
      out[idx] = alpha > 0 ? Math.round(r / a) : 0
      out[idx + 1] = alpha > 0 ? Math.round(g / a) : 0
      out[idx + 2] = alpha > 0 ? Math.round(b / a) : 0
      out[idx + 3] = Math.round(alpha * 255)
    }
  }
  return out
}

writeFileSync(join(outDir, 'icon.png'), encodePng(256, render(256)))
writeFileSync(join(outDir, 'tray.png'), encodePng(32, render(32)))
console.log('icons written to', outDir)
