import posTagger from 'wink-pos-tagger'
import { FREQUENCY_WORDS } from '../data/word-frequency'
import { normalizeLemma } from '../../shared/lemmatize'
import { LEVEL_INDEX, introLevelOf } from '../../shared/level-words'
import type { EnglishLevel } from '../../shared/types'

/**
 * 引擎翻译模式下的本地生词提取（纯函数，见 docs/04-contracts.md §4.6）：
 * 词性标注（wink-pos-tagger）→ 保留名词/动词/形容词/副词 → 原形归一 → 停用词过滤
 * → 按考纲级别分组：
 *   - 低于用户水平两个级别以上的词视为已掌握，直接排除；
 *   - 「考纲内但不算高频」的词（本级别及以下，rank > SYLLABUS_MIN_RANK）作为一组；
 *   - 「更高级别 / 考纲外」的词作为另一组；
 *   两组分别按生僻度排序，按约 6:4 配额混合（保证考纲内偏难的词也能被选中），
 *   再按生僻度排序取前 N 个。释义优先查本地词典，缺失时由翻译引擎批量翻译（本模块不联网）。
 */

export interface VocabCandidate {
  surface: string
  lemma: string
  /** 展示用词性：n. / v. / adj. / adv. */
  pos: string
  /** 词频排名（1 = 最常见；未收录视为生僻词，记为 UNKNOWN_RANK） */
  rank: number
  /** 所在原句，作为例句 */
  sentence: string
}

/** 水平 → 词频排名参考阈值（仅用于展示/兼容旧文档；是否超纲以考纲词表为准） */
export const LEVEL_RANK_THRESHOLD: Record<EnglishLevel, number> = {
  junior: 1600,
  senior: 3500,
  cet4: 4500,
  cet6: 5500,
  postgrad: 6000,
  ielts: 8000,
  native: 10000,
}

/** 水平 → 最多提取生词数（与 Prompt 分档一致：初中/高中 3–8，四级/六级/考研 2–6，雅思/母语 1–4） */
export const LEVEL_WORD_LIMIT: Record<EnglishLevel, number> = {
  junior: 6,
  senior: 6,
  cet4: 5,
  cet6: 4,
  postgrad: 4,
  ielts: 3,
  native: 3,
}

const UNKNOWN_RANK = 20000

/** 考纲内词的最低生僻度：词频排名 ≤ 该值（如 reach/access/committee 这类高频基础词）不算生词 */
export const SYLLABUS_MIN_RANK = 1000

/** 配额：考纲内偏难词约占 60%，更高级别/超纲词约占 40%（某一组不够时由另一组补齐） */
const SYLLABUS_QUOTA_RATIO = 0.6

const RANK_MAP: Map<string, number> = (() => {
  const map = new Map<string, number>()
  FREQUENCY_WORDS.split(' ').forEach((word, index) => map.set(word, index + 1))
  return map
})()

/** 功能词与常见副词（词性标注可能误标为实词，统一排除） */
const STOPWORDS = new Set([
  'not', 'very', 'too', 'also', 'just', 'then', 'now', 'here', 'there', 'more', 'most', 'less',
  'least', 'so', 'such', 'only', 'even', 'still', 'well', 'back', 'up', 'down', 'out', 'off',
  'over', 'again', 'once', 'ever', 'never', 'always', 'often', 'sometimes', 'really', 'quite',
  'rather', 'almost', 'about', 'around', 'away', 'many', 'much', 'some', 'any', 'all', 'both',
  'each', 'every', 'other', 'another', 'same', 'own', 'few', 'one', 'two', 'three', 'first',
  'second', 'next', 'last', 'yes', 'no',
])

const POS_MAP: Record<string, string> = {
  NN: 'n.',
  NNS: 'n.',
  VB: 'v.',
  VBD: 'v.',
  VBG: 'v.',
  VBN: 'v.',
  VBP: 'v.',
  VBZ: 'v.',
  JJ: 'adj.',
  JJR: 'adj.',
  JJS: 'adj.',
  RB: 'adv.',
  RBR: 'adv.',
  RBS: 'adv.',
}

const WORD_RE = /^[A-Za-z][A-Za-z'’-]*$/

const tagger = posTagger()

export function getWordRank(word: string): number {
  return RANK_MAP.get(word.toLowerCase()) ?? UNKNOWN_RANK
}

/** 从英文文本中按用户水平挑出生词候选（不含释义，按生僻度从高到低，最多 LEVEL_WORD_LIMIT[level] 个） */
export function extractVocabCandidates(text: string, level: EnglishLevel): VocabCandidate[] {
  const limit = LEVEL_WORD_LIMIT[level]
  const userLevel = LEVEL_INDEX[level]
  const syllabusMaxIntro = Math.min(userLevel, 5)
  const sentences = text
    .split(/(?<=[.!?])\s+|\n+/)
    .map((sentence) => sentence.trim())
    .filter((sentence) => sentence !== '')

  const byLemma = new Map<string, VocabCandidate & { intro: number }>()
  for (const sentence of sentences) {
    const tokens = tagger.tagSentence(sentence)
    for (const token of tokens) {
      const surface = token.value
      if (!WORD_RE.test(surface)) continue
      const pos = POS_MAP[token.pos]
      if (pos === undefined) continue
      const lemma =
        (token.lemma ? token.lemma.toLowerCase() : normalizeLemma(surface, pos, surface)) ||
        surface.toLowerCase()
      if (lemma.length < 2 || STOPWORDS.has(lemma)) continue
      if (byLemma.has(lemma)) continue
      const intro = introLevelOf(lemma)
      // 低于用户水平两个级别及以上的词（如四级用户遇到初中词）视为早已掌握
      if (intro < userLevel - 1) continue
      const rank = getWordRank(lemma)
      // 考纲内的词：只保留不算高频的（基础高频词不算生词）；更高级别/考纲外的词不受此限
      if (intro <= syllabusMaxIntro && rank <= SYLLABUS_MIN_RANK) continue
      byLemma.set(lemma, {
        surface,
        lemma,
        pos,
        rank,
        sentence: sentence.length > 200 ? `${sentence.slice(0, 197)}…` : sentence,
        intro,
      })
    }
  }

  const all = [...byLemma.values()]
  // 接近母语：考纲内只算到托福（5），考纲外（6）单独作为「更高级/超纲」一组
  const syllabus = all
    .filter((item) => item.intro <= syllabusMaxIntro)
    .sort((a, b) => b.rank - a.rank || b.intro - a.intro)
  const above = all
    .filter((item) => item.intro > syllabusMaxIntro)
    .sort((a, b) => b.rank - a.rank || b.intro - a.intro)

  const syllabusQuota = Math.ceil(limit * SYLLABUS_QUOTA_RATIO)
  const picked: Array<VocabCandidate & { intro: number }> = []
  picked.push(...syllabus.slice(0, syllabusQuota))
  picked.push(...above.slice(0, limit - picked.length))
  if (picked.length < limit) {
    picked.push(...syllabus.slice(syllabusQuota, syllabusQuota + (limit - picked.length)))
  }

  return picked
    .sort((a, b) => b.rank - a.rank || b.intro - a.intro)
    .slice(0, limit)
    .map(({ intro: _intro, ...candidate }) => candidate)
}
