import { describe, expect, it } from 'vitest'
import { computeAnchoredBounds } from '../../src/shared/geometry'

const workArea = { x: 0, y: 0, width: 1920, height: 1040 }
const win = { width: 420, height: 580 }

describe('computeAnchoredBounds（结果窗定位）', () => {
  it('常规选区：左上角与选区左上角对齐', () => {
    expect(computeAnchoredBounds(workArea, { x: 0, y: 0 }, { x: 535, y: 333, w: 691, h: 443 }, win)).toEqual({
      x: 535,
      y: 333,
    })
  })

  it('选区贴近右下角：只做最小幅度内移，窗口完整落在工作区内', () => {
    const pos = computeAnchoredBounds(workArea, { x: 0, y: 0 }, { x: 1800, y: 1000, w: 100, h: 40 }, win)
    expect(pos).toEqual({ x: 1500, y: 460 })
  })

  it('副屏负坐标：按显示器原点换算', () => {
    const area = { x: -1920, y: 0, width: 1920, height: 1040 }
    expect(
      computeAnchoredBounds(area, { x: -1920, y: 0 }, { x: 200, y: 100, w: 300, h: 80 }, win),
    ).toEqual({ x: -1720, y: 100 })
  })

  it('工作区带任务栏偏移：不越过工作区上边界', () => {
    const area = { x: 0, y: 40, width: 1920, height: 1000 }
    expect(computeAnchoredBounds(area, { x: 0, y: 0 }, { x: 100, y: 0, w: 300, h: 60 }, win)).toEqual({
      x: 100,
      y: 40,
    })
  })
})
