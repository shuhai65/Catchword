import type { EnglishLevel } from './types'
import { LEVEL_WORD_LISTS, type LevelListId } from './data/level-words'

/**
 * 内置考纲词表（见 docs/01-product.md §4.7 / docs/04-contracts.md §4.6）：
 * 各考试级别词表按难度递增累加；「用户水平」= 该水平及以下所有词表并集。
 * 引擎模式据此判断某个词是否「超出用户当前水平」，决定是否加入生词本。
 */

export const LEVEL_LIST_ORDER: LevelListId[] = [
  'junior',
  'senior',
  'cet4',
  'cet6',
  'postgrad',
  'ielts',
]

/** 每个水平包含的词表数量（累加）：接近母语包含全部考纲词表，只挑考纲外的词 */
const LEVEL_UP_TO: Record<EnglishLevel, number> = {
  junior: 1,
  senior: 2,
  cet4: 3,
  cet6: 4,
  postgrad: 5,
  ielts: 6,
  native: 6,
}

/** 水平序号：junior 0 … ielts 5，native 6（高于所有考纲） */
export const LEVEL_INDEX: Record<EnglishLevel, number> = {
  junior: 0,
  senior: 1,
  cet4: 2,
  cet6: 3,
  postgrad: 4,
  ielts: 5,
  native: 6,
}

let introMap: Map<string, number> | null = null

/**
 * 词首次出现的考纲级别（0 初中 … 5 托福；6 表示不在任何考纲词表内）。
 * 用于区分「本级别/更低级别的考纲词」与「更高级别/超纲词」。
 */
export function introLevelOf(lemma: string): number {
  if (!introMap) {
    introMap = new Map<string, number>()
    for (let i = LEVEL_LIST_ORDER.length - 1; i >= 0; i -= 1) {
      const list = LEVEL_WORD_LISTS[LEVEL_LIST_ORDER[i]]
      if (!list) continue
      for (const word of list.split(' ')) introMap.set(word, i)
    }
  }
  return introMap.get(lemma.toLowerCase()) ?? 6
}

const cache = new Map<EnglishLevel, Set<string>>()

export function knownWordsForLevel(level: EnglishLevel): Set<string> {
  const cached = cache.get(level)
  if (cached) return cached
  const set = new Set<string>()
  const upTo = LEVEL_UP_TO[level]
  for (let i = 0; i < upTo; i += 1) {
    const list = LEVEL_WORD_LISTS[LEVEL_LIST_ORDER[i]]
    if (!list) continue
    for (const word of list.split(' ')) set.add(word)
  }
  cache.set(level, set)
  return set
}

/** 该词是否在用户当前水平的考纲范围内（已掌握，不应当作生词） */
export function isWithinLevel(lemma: string, level: EnglishLevel): boolean {
  return knownWordsForLevel(level).has(lemma.toLowerCase())
}

/** 每个词表自身的词数（去重后，用于设置页展示） */
export function levelListCounts(): Record<LevelListId, number> {
  const counts = {} as Record<LevelListId, number>
  for (const id of LEVEL_LIST_ORDER) {
    counts[id] = LEVEL_WORD_LISTS[id] === '' ? 0 : LEVEL_WORD_LISTS[id].split(' ').length
  }
  return counts
}
