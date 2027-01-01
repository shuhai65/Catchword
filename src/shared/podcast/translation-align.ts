import { sha1Hex } from './hash'
import type { Cue } from './types'

/** 译文 / 关键词缓存对齐（纯函数，见 docs/04-contracts.md §10.5） */

export interface CachedLine {
  original: string
  text: string
}

/** 原文归一化：小写，只保留字母与数字（中文原样） */
export function normText(raw: string): string {
  return raw.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, '')
}

/** 缓存键：归一化原文的 sha1 前 16 位 */
export function textHash(text: string): string {
  return sha1Hex(normText(text)).slice(0, 16)
}

/**
 * 把缓存行对到当前字幕行上：
 * 1) 条数相等：缓存均无 original（旧格式）直接返回；有 original 时按位置比对命中 ≥ 70% 直接返回；
 * 2) 否则按 norm(original) 建映射逐句匹配，命中 ≥ 1 句即采用（支持翻译进行中的部分缓存 / 重新切句）；
 * 3) 否则返回空数组（由调用方提示「点翻译按当前字幕重翻」）。
 */
export function alignCached(cached: CachedLine[], cues: Cue[]): string[] {
  if (cached.length === 0 || cues.length === 0) return []
  const texts = cached.map((line) => line.text)

  if (cached.length === cues.length) {
    const withOriginal = cached.filter((line) => line.original !== '').length
    if (withOriginal === 0) return texts
    const hit = cues.filter((cue, i) => normText(cached[i].original) === normText(cue.text)).length
    if (hit * 10 >= cues.length * 7) return texts
  }

  const withOriginal = cached.filter((line) => line.original !== '').length
  if (withOriginal * 2 >= cached.length) {
    const byOriginal = new Map<string, string>()
    for (const line of cached) {
      const key = normText(line.original)
      if (key !== '' && !byOriginal.has(key)) byOriginal.set(key, line.text)
    }
    const out = cues.map((cue) => byOriginal.get(normText(cue.text)) ?? '')
    if (out.some((text) => text !== '')) return out
  }
  return []
}
