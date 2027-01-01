import { formatCueForSummary } from './prompts'
import type { Cue } from './types'

/** 本集总结的字幕分块（纯函数，见 docs/04-contracts.md §10.6） */

export interface SummaryChunk {
  /** 起始句下标（含） */
  startIndex: number
  /** 结束句下标（含） */
  endIndex: number
  text: string
}

/**
 * 按句边界切块，每块不超过 maxChars 字符（单句超长时单独成块）；
 * 每行格式 `[mm:ss] 句子`，块内按原顺序拼接。
 */
export function splitSummaryChunks(cues: Cue[], maxChars = 6000): SummaryChunk[] {
  const chunks: SummaryChunk[] = []
  let startIndex = 0
  let lines: string[] = []
  let length = 0

  const flush = (endIndex: number): void => {
    if (lines.length === 0) return
    chunks.push({ startIndex, endIndex, text: lines.join('\n') })
    lines = []
    length = 0
  }

  cues.forEach((cue, index) => {
    const line = formatCueForSummary(cue)
    const extra = (lines.length > 0 ? 1 : 0) + line.length
    if (lines.length > 0 && length + extra > maxChars) {
      flush(index - 1)
      startIndex = index
    }
    lines.push(line)
    length += extra
  })
  if (lines.length > 0) flush(cues.length - 1)
  return chunks
}
