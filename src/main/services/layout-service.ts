import type { OcrBox, OcrLine, OcrWord } from '../../shared/types'

export type { OcrBox, OcrLine, OcrWord }

export interface LayoutResult {
  text: string
  paragraphs: string[]
}

/** 版面还原可调参数（默认值见 docs/04-contracts.md §6） */
export interface LayoutOptions {
  /** 两行中心 y 差在此范围内（× 行高中位数）视为同一视觉行，默认 0.5 */
  sameLineTol?: number
  /** 两框垂直重叠比例超过此值且水平相邻 → 合并，默认 0.5 */
  mergeOverlap?: number
  /** 同行合并允许的最大水平间距（× 行高中位数），默认 1.5 */
  mergeGap?: number
  /** 词间水平间距超过此值（× 行高中位数）补一个空格，默认 0.25 */
  gapSpace?: number
  /** 行间距超过此值（× 行高中位数）另起一段，默认 1.6 */
  paraGap?: number
  /** 分栏空白带最小宽度（× 行高中位数），默认 1.5 */
  gutterWidth?: number
  /** 表格单元格之间的大间距阈值（× 行高中位数），默认 2.0 */
  tableGap?: number
}

const CJK_CLASS = '[\\u3000-\\u303f\\u3400-\\u4dbf\\u4e00-\\u9fff\\uff00-\\uffef]'
const CJK_SPACE_RE = new RegExp(`(?<=${CJK_CLASS})\\s+(?=${CJK_CLASS})`, 'g')
const HAS_CONTENT_RE = /[\p{L}\p{N}]/u
const STARTS_WITH_CJK_RE = new RegExp(`^${CJK_CLASS}`)
const ENDS_WITH_CJK_RE = new RegExp(`${CJK_CLASS}$`)
const CJK_CHAR_RE = new RegExp(`^${CJK_CLASS}$`)
const STARTS_LOWER_RE = /^[a-z]/

function median(values: number[]): number {
  if (values.length === 0) return 0
  const sorted = [...values].sort((a, b) => a - b)
  const mid = Math.floor(sorted.length / 2)
  return sorted.length % 2 === 0 ? (sorted[mid - 1] + sorted[mid]) / 2 : sorted[mid]
}

function cy(box: OcrBox): number {
  return box.y + box.h / 2
}

function cx(box: OcrBox): number {
  return box.x + box.w / 2
}

/** 行文本清理：压缩空白、去掉中文之间的多余空格 */
export function normalizeLineText(raw: string): string {
  return raw.replace(/\s+/g, ' ').trim().replace(CJK_SPACE_RE, '')
}

function isNoiseLine(line: OcrLine): boolean {
  if (line.text === '') return true
  if (line.box.h < 6 || line.box.w <= 0) return true
  return !HAS_CONTENT_RE.test(line.text)
}

function verticalOverlapRatio(a: OcrBox, b: OcrBox): number {
  const top = Math.max(a.y, b.y)
  const bottom = Math.min(a.y + a.h, b.y + b.h)
  if (bottom <= top) return 0
  return (bottom - top) / Math.min(a.h, b.h)
}

function joinTexts(left: string, right: string): string {
  if (left === '') return right
  if (right === '') return left
  if (ENDS_WITH_CJK_RE.test(left) || STARTS_WITH_CJK_RE.test(right)) return left + right
  return `${left} ${right}`
}

function unionBox(a: OcrBox, b: OcrBox): OcrBox {
  const x = Math.min(a.x, b.x)
  const y = Math.min(a.y, b.y)
  const right = Math.max(a.x + a.w, b.x + b.w)
  const bottom = Math.max(a.y + a.h, b.y + b.h)
  return { x, y, w: right - x, h: bottom - y }
}

interface Row {
  cy: number
  items: OcrLine[]
}

type ResolvedOptions = Required<LayoutOptions>

function resolveOptions(options: LayoutOptions): ResolvedOptions {
  return {
    sameLineTol: options.sameLineTol ?? 0.5,
    mergeOverlap: options.mergeOverlap ?? 0.5,
    mergeGap: options.mergeGap ?? 1.5,
    gapSpace: options.gapSpace ?? 0.25,
    paraGap: options.paraGap ?? 1.6,
    gutterWidth: options.gutterWidth ?? 1.5,
    tableGap: options.tableGap ?? 2.0,
  }
}

// ---------------------------------------------------------------------------
// 竖排文本（T-405）
// ---------------------------------------------------------------------------

/**
 * 竖排判定：多数行是「高而窄」的竖排行框（PP-OCR 竖排）或单个 CJK 字符（系统 OCR 逐字输出），
 * 且横排宽行（宽 ≥ 1.5 倍高且多字符）占比很低。
 */
function isVerticalLayout(lines: OcrLine[]): boolean {
  if (lines.length === 0) return false
  let verticalLike = 0
  let horizontalWide = 0
  for (const line of lines) {
    const compact = line.text.replace(/\s+/g, '')
    const tall = line.box.h >= 1.5 * line.box.w
    const singleCjk = compact.length === 1 && CJK_CHAR_RE.test(compact)
    if (tall || singleCjk) verticalLike += 1
    if (line.box.w >= 1.5 * line.box.h && compact.length >= 2) horizontalWide += 1
  }
  return verticalLike / lines.length >= 0.6 && horizontalWide / lines.length < 0.25
}

/**
 * 竖排还原：按 x 中心聚类成列 → 列内按 y 从上到下拼接 → 列按传统竖排从右到左读取 →
 * 列间距大于 paraGap × 字宽时另起一段。
 */
function reconstructVertical(lines: OcrLine[], options: ResolvedOptions): LayoutResult {
  const charSize = median(lines.map((line) => Math.min(line.box.w, line.box.h)))
  const medianW = median(lines.map((line) => line.box.w))
  const tol = Math.max(medianW * 0.6, 4)

  const sorted = [...lines].sort((a, b) => cx(a.box) - cx(b.box))
  const columns: Array<{ cx: number; items: OcrLine[] }> = []
  for (const line of sorted) {
    const centerX = cx(line.box)
    const last = columns[columns.length - 1]
    if (last && Math.abs(centerX - last.cx) <= tol) {
      last.items.push(line)
      last.cx = (last.cx * (last.items.length - 1) + centerX) / last.items.length
    } else {
      columns.push({ cx: centerX, items: [line] })
    }
  }

  const blocks = columns.map((column) => {
    const items = [...column.items].sort((a, b) => a.box.y - b.box.y)
    let text = ''
    for (const item of items) text = text === '' ? item.text : joinTexts(text, item.text)
    const box = items.map((item) => item.box).reduce((acc, b) => unionBox(acc, b))
    return { text, box, cx: column.cx }
  })
  // 竖排从右到左读列
  blocks.sort((a, b) => b.cx - a.cx)

  const paraGap = options.paraGap * (charSize > 0 ? charSize : 20)
  const paragraphs: string[] = []
  let current: string[] = []
  let prevLeft: number | null = null
  for (const block of blocks) {
    if (block.text === '') continue
    const gap = prevLeft === null ? 0 : prevLeft - (block.box.x + block.box.w)
    if (prevLeft !== null && gap > paraGap) {
      paragraphs.push(current.join('\n'))
      current = [block.text]
    } else {
      current.push(block.text)
    }
    prevLeft = block.box.x
  }
  if (current.length > 0) paragraphs.push(current.join('\n'))
  return { text: paragraphs.join('\n\n'), paragraphs }
}

// ---------------------------------------------------------------------------
// 多栏检测（T-405）
// ---------------------------------------------------------------------------

/**
 * 在若干行里找一条「纵向空白带」（分栏缝）：空白带宽度 ≥ minGutter，两侧各至少 2 行，
 * 左右两侧纵向范围有重叠且至少 2 行互相交错（同一高度左右都有文字），避免把单栏短句误判为多栏。
 * 找到就按中心 x 把行分到左右两栏并递归继续拆（支持 3 栏及以上），否则返回单栏。
 */
function splitColumns(lines: OcrLine[], minGutter: number, depth = 0): OcrLine[][] {
  if (depth >= 2 || lines.length < 4) return [lines]
  const minX = Math.min(...lines.map((line) => line.box.x))
  const maxX = Math.max(...lines.map((line) => line.box.x + line.box.w))
  const width = maxX - minX
  if (width <= 0) return [lines]

  // 跨栏的宽行（标题/通栏）不参与空白带计算
  const narrow = lines.filter((line) => line.box.w < 0.7 * width)
  if (narrow.length < 4) return [lines]

  const intervals = narrow
    .map((line) => [line.box.x, line.box.x + line.box.w] as [number, number])
    .sort((a, b) => a[0] - b[0])
  const merged: Array<[number, number]> = []
  for (const [start, end] of intervals) {
    const last = merged[merged.length - 1]
    if (last && start <= last[1] + 1) last[1] = Math.max(last[1], end)
    else merged.push([start, end])
  }

  let best: { x1: number; x2: number; score: number } | null = null
  for (let i = 0; i < merged.length - 1; i += 1) {
    const x1 = merged[i][1]
    const x2 = merged[i + 1][0]
    const gap = x2 - x1
    if (gap < minGutter) continue
    const left = lines.filter((line) => line.box.x + line.box.w <= x1 + 1)
    const right = lines.filter((line) => line.box.x >= x2 - 1)
    if (left.length < 2 || right.length < 2) continue
    const leftTop = Math.min(...left.map((line) => line.box.y))
    const leftBottom = Math.max(...left.map((line) => line.box.y + line.box.h))
    const rightTop = Math.min(...right.map((line) => line.box.y))
    const rightBottom = Math.max(...right.map((line) => line.box.y + line.box.h))
    const overlap = Math.min(leftBottom, rightBottom) - Math.max(leftTop, rightTop)
    const minSpan = Math.min(leftBottom - leftTop, rightBottom - rightTop)
    if (minSpan <= 0 || overlap / minSpan < 0.3) continue
    let interleaved = 0
    for (const l of left) {
      if (right.some((r) => verticalOverlapRatio(l.box, r.box) > 0.3)) interleaved += 1
    }
    if (interleaved < 2) continue
    // 表格 vs 多栏：同一高度左右成对出现的框，如果栏缝明显大于单元格宽度（单元格短、间距大），
    // 说明是按列对齐的表格行，应保留按行阅读（交给表格检测），不拆成多栏
    const pairGaps: number[] = []
    const pairWidths: number[] = []
    for (const l of left) {
      let nearest: OcrLine | null = null
      let nearestGap = Number.POSITIVE_INFINITY
      for (const r of right) {
        if (verticalOverlapRatio(l.box, r.box) <= 0.3) continue
        const gapToRight = r.box.x - (l.box.x + l.box.w)
        if (gapToRight < nearestGap) {
          nearestGap = gapToRight
          nearest = r
        }
      }
      if (nearest) {
        pairGaps.push(nearestGap)
        pairWidths.push(l.box.w, nearest.box.w)
      }
    }
    if (pairGaps.length > 0 && median(pairGaps) > 1.2 * median(pairWidths)) continue
    const score = gap * Math.min(left.length, right.length)
    if (!best || score > best.score) best = { x1, x2, score }
  }
  if (!best) return [lines]

  const splitX = (best.x1 + best.x2) / 2
  const leftGroup = lines.filter((line) => cx(line.box) <= splitX)
  const rightGroup = lines.filter((line) => cx(line.box) > splitX)
  if (leftGroup.length === 0 || rightGroup.length === 0) return [lines]
  return [
    ...splitColumns(leftGroup, minGutter, depth + 1),
    ...splitColumns(rightGroup, minGutter, depth + 1),
  ]
}

// ---------------------------------------------------------------------------
// 表格行检测（T-405）
// ---------------------------------------------------------------------------

/** 判断若干「多单元格行」是否按列对齐（至少 2 列在 ≥ 2 行里出现且 x 起点接近） */
function hasAlignedColumns(rows: OcrLine[][], tol: number): boolean {
  const clusters: Array<{ x: number; rows: Set<number> }> = []
  rows.forEach((cells, rowIndex) => {
    for (const cell of cells) {
      const hit = clusters.find((cluster) => Math.abs(cluster.x - cell.box.x) <= tol)
      if (hit) hit.rows.add(rowIndex)
      else clusters.push({ x: cell.box.x, rows: new Set([rowIndex]) })
    }
  })
  return clusters.filter((cluster) => cluster.rows.size >= 2).length >= 2
}

/** 找出连续的多单元格行中按列对齐的表格区块，返回这些行的下标集合 */
function detectTableRows(rowCells: OcrLine[][], medianH: number, tableGap: number): Set<number> {
  const multiCell = rowCells.map((cells) => {
    if (cells.length < 2) return false
    let maxGap = 0
    for (let i = 1; i < cells.length; i += 1) {
      const gap = cells[i].box.x - (cells[i - 1].box.x + cells[i - 1].box.w)
      maxGap = Math.max(maxGap, gap)
    }
    return maxGap >= tableGap
  })
  const tableRows = new Set<number>()
  let i = 0
  while (i < rowCells.length) {
    if (!multiCell[i]) {
      i += 1
      continue
    }
    let j = i
    while (j + 1 < rowCells.length && multiCell[j + 1]) j += 1
    if (j - i + 1 >= 2 && hasAlignedColumns(rowCells.slice(i, j + 1), Math.max(0.75 * medianH, 4))) {
      for (let k = i; k <= j; k += 1) tableRows.add(k)
    }
    i = j + 1
  }
  return tableRows
}

// ---------------------------------------------------------------------------
// 单栏横排还原（原有逻辑 + 表格行处理）
// ---------------------------------------------------------------------------

/**
 * 单栏横排管线：清洗 → 同行合并 → 行聚类 → 行内拼接（表格行用 " | " 分隔单元格）→ 分段 → 断词合并 → 输出
 */
function reconstructColumn(input: OcrLine[], options: ResolvedOptions): LayoutResult {
  if (input.length === 0) return { text: '', paragraphs: [] }

  const medianH = median(input.map((line) => line.box.h))
  const sameLineTol = options.sameLineTol * medianH
  const mergeGap = options.mergeGap * medianH
  const paraGap = options.paraGap * medianH
  const wordGap = options.gapSpace * medianH

  // 1) 同行合并：垂直重叠 > mergeOverlap 且水平相邻（gap < mergeGap）的框合并为同一片段
  const fragments: OcrLine[] = []
  for (const line of input) {
    const hit = fragments.find((frag) => {
      if (verticalOverlapRatio(frag.box, line.box) <= options.mergeOverlap) return false
      const gap = Math.max(line.box.x - (frag.box.x + frag.box.w), frag.box.x - (line.box.x + line.box.w))
      return gap < mergeGap
    })
    if (!hit) {
      fragments.push({ ...line, box: { ...line.box } })
      continue
    }
    const hitLeft = hit.box.x <= line.box.x
    const first = hitLeft ? hit : line
    const second = hitLeft ? line : hit
    const merged: OcrLine = {
      text: joinTexts(first.text, second.text),
      box: unionBox(hit.box, line.box),
      words: [...(hit.words ?? []), ...(line.words ?? [])],
    }
    fragments[fragments.indexOf(hit)] = merged
  }

  // 2) 行聚类：按中心 y 排序，中心距 ≤ sameLineTol 归为同一视觉行
  const sorted = [...fragments].sort((a, b) => cy(a.box) - cy(b.box))
  const rows: Row[] = []
  for (const frag of sorted) {
    const row = rows.find((item) => Math.abs(cy(frag.box) - item.cy) <= sameLineTol)
    if (row) row.items.push(frag)
    else rows.push({ cy: cy(frag.box), items: [frag] })
  }
  rows.sort((a, b) => a.cy - b.cy)

  // 行内按 x 排序
  const rowCells = rows.map((row) => [...row.items].sort((a, b) => a.box.x - b.box.x))

  // 表格行：同一行多个单元格且按列对齐 → 单元格之间用 " | " 分隔，保持行序
  const tableRows = detectTableRows(rowCells, medianH, options.tableGap * medianH)

  // 3) 行内拼接（普通行：间距 > gapSpace × 行高补空格，CJK 之间不补；表格行：" | " 分隔）
  const rowTexts = rowCells.map((items, index) => {
    if (tableRows.has(index)) return items.map((item) => item.text).join(' | ')
    let text = ''
    let prevRight = 0
    for (const item of items) {
      if (text !== '') {
        const gap = item.box.x - prevRight
        const needSpace = gap > wordGap && !ENDS_WITH_CJK_RE.test(text) && !STARTS_WITH_CJK_RE.test(item.text)
        text = needSpace ? `${text} ${item.text}` : joinTexts(text, item.text)
      } else {
        text = item.text
      }
      prevRight = item.box.x + item.box.w
    }
    return text
  })

  // 4) 分段（行距 > paraGap × 行高另起一段）与断词合并（行尾 - 且下行小写开头）；表格区块独立成段
  const paragraphs: string[] = []
  let current: string[] = []
  let prevCy: number | null = null
  let prevTable = false

  const flush = (): void => {
    if (current.length > 0) {
      paragraphs.push(current.join('\n'))
      current = []
    }
  }

  rows.forEach((row, index) => {
    const text = rowTexts[index]
    const isTable = tableRows.has(index)
    if (isTable) {
      if (!prevTable) {
        flush()
        current = [text]
      } else {
        current.push(text)
      }
      prevCy = row.cy
      prevTable = true
      return
    }
    if (prevTable) {
      flush()
      prevCy = null
      prevTable = false
    }
    const isNewParagraph = prevCy === null || row.cy - prevCy > paraGap
    if (isNewParagraph) {
      flush()
      current = [text]
    } else {
      const last = current[current.length - 1] ?? ''
      if (last.endsWith('-') && !last.endsWith('--') && STARTS_LOWER_RE.test(text)) {
        current[current.length - 1] = last.slice(0, -1) + text
      } else {
        current.push(text)
      }
    }
    prevCy = row.cy
  })
  flush()

  return { text: paragraphs.join('\n\n'), paragraphs }
}

/**
 * 版面还原（纯函数，见 docs/04-contracts.md §6）：
 * 清洗 → 竖排检测（逐字/竖排行框 → 按列右到左还原）→ 多栏检测（纵向空白带拆栏，按栏分别还原）→
 * 单栏内：同行合并 → 行聚类 → 表格行检测（按列对齐 → " | " 分隔）→ 行内拼接 → 分段 → 断词合并 → 输出
 */
export function reconstructLayout(input: OcrLine[], options: LayoutOptions = {}): LayoutResult {
  const opts = resolveOptions(options)
  const lines = input
    .map((line) => ({ ...line, text: normalizeLineText(line.text) }))
    .filter((line) => !isNoiseLine(line))

  if (lines.length === 0) return { text: '', paragraphs: [] }

  if (isVerticalLayout(lines)) return reconstructVertical(lines, opts)

  const medianH = median(lines.map((line) => line.box.h))
  const columns = splitColumns(lines, opts.gutterWidth * medianH)
  if (columns.length === 1) return reconstructColumn(columns[0], opts)

  const paragraphs: string[] = []
  for (const column of columns) {
    paragraphs.push(...reconstructColumn(column, opts).paragraphs)
  }
  return { text: paragraphs.join('\n\n'), paragraphs }
}
