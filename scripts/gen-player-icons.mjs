import { PNG } from 'pngjs'
import { writeFileSync } from 'node:fs'
import { join, dirname } from 'node:path'
import { fileURLToPath } from 'node:url'

const resources = join(dirname(fileURLToPath(import.meta.url)), '..', 'resources')
const SIZE = 16

function triangle(x, y, x0, width) {
  if (y < 3 || y > 12) return false
  const t = 1 - Math.abs(y - 7.5) / 5
  return x >= x0 && x <= Math.round(x0 + t * width)
}

const SHAPES = {
  'thumb-play': (x, y) => triangle(x, y, 4, 8),
  'thumb-pause': (x, y) => (x >= 4 && x <= 6 && y >= 3 && y <= 12) || (x >= 9 && x <= 11 && y >= 3 && y <= 12),
  'thumb-prev': (x, y) => (x >= 2 && x <= 4 && y >= 3 && y <= 12) || triangle(15 - x, y, 4, 8),
  'thumb-next': (x, y) => (x >= 11 && x <= 13 && y >= 3 && y <= 12) || triangle(x, y, 2, 8),
}

for (const [name, draw] of Object.entries(SHAPES)) {
  const png = new PNG({ width: SIZE, height: SIZE })
  for (let y = 0; y < SIZE; y++) {
    for (let x = 0; x < SIZE; x++) {
      const i = (SIZE * y + x) * 4
      png.data[i] = 255
      png.data[i + 1] = 255
      png.data[i + 2] = 255
      png.data[i + 3] = draw(x, y) ? 255 : 0
    }
  }
  writeFileSync(join(resources, `${name}.png`), PNG.sync.write(png))
  console.log(`written ${name}.png`)
}
