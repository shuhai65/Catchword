import type { Rect } from './types'

export interface Bounds {
  x: number
  y: number
  width: number
  height: number
}

export interface Point {
  x: number
  y: number
}

/**
 * 结果窗定位：左上角与选区左上角对齐（弹窗留在截屏的原位置），
 * 只有超出工作区时才以最小幅度向内平移，绝不跳边。
 * 坐标均为 DIP；sel 相对显示器 bounds 左上角。
 */
export function computeAnchoredBounds(
  workArea: Bounds,
  displayOrigin: Point,
  sel: Rect,
  win: { width: number; height: number },
): Point {
  const selX = displayOrigin.x + sel.x
  const selY = displayOrigin.y + sel.y
  const maxX = workArea.x + workArea.width - win.width
  const maxY = workArea.y + workArea.height - win.height
  const x = Math.max(workArea.x, Math.min(selX, maxX))
  const y = Math.max(workArea.y, Math.min(selY, maxY))
  return { x: Math.round(x), y: Math.round(y) }
}
