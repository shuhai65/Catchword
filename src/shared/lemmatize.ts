import lemmatizer from 'wink-lemmatizer'

/** 词形清理：小写、压缩空白、去掉首尾标点 */
export function cleanTerm(raw: string): string {
  return raw
    .toLowerCase()
    .replace(/\s+/g, ' ')
    .replace(/^[^a-z0-9]+|[^a-z0-9]+$/g, '')
    .trim()
}

/** 不规则复数（不以 s 结尾，但仍需还原） */
const IRREGULAR_PLURALS = new Set([
  'children',
  'men',
  'women',
  'feet',
  'teeth',
  'mice',
  'geese',
  'people',
  'oxen',
  'lives',
  'wives',
  'knives',
  'leaves',
  'halves',
  'wolves',
  'shelves',
  'thieves',
  'calves',
])

/** 不规则比较级/最高级 */
const IRREGULAR_COMPARATIVES = new Set([
  'better',
  'best',
  'worse',
  'worst',
  'more',
  'most',
  'less',
  'least',
  'further',
  'farther',
  'furthest',
  'farthest',
])

/**
 * 按词性做本地还原，只处理「看起来像变形」的词，避免误伤原形：
 * - 动词：-ing / -ed / -s 及不规则变化（clinging → cling、went → go、clings → cling）
 * - 名词：仅以 s 结尾或已知不规则复数（cities → city、children → child）；避免 data → datum、physics → physic 这类误伤
 * - 形容词：仅 -er / -est 或已知不规则比较级（bigger → big、better → good）
 */
function localBase(word: string, posRaw: string): string {
  const pos = posRaw.toLowerCase()
  try {
    if (pos.startsWith('v')) {
      return cleanTerm(lemmatizer.verb(word))
    }
    if (pos.startsWith('n')) {
      const looksPlural =
        (word.endsWith('s') && !/(ss|us|is|ics)$/.test(word)) || IRREGULAR_PLURALS.has(word)
      if (!looksPlural) return word
      return cleanTerm(lemmatizer.noun(word))
    }
    if (pos.startsWith('adj')) {
      if (!word.endsWith('er') && !word.endsWith('est') && !IRREGULAR_COMPARATIVES.has(word)) {
        return word
      }
      return cleanTerm(lemmatizer.adjective(word))
    }
  } catch {
    // 还原失败按原词处理
  }
  return word
}

/**
 * 归一化 lemma（单词或短语的原形）：
 * - 短语（含空格或连字符）：信任模型给出的原形（如 took off → take off）
 * - 单词：先看模型给的 lemma 是否仍是变形（如 clinging、clings、clung），是则按句中词性本地还原；
 *   模型已给出原形（如 cling）则保留；模型漏还原（lemma === surface）时同样本地兜底
 */
export function normalizeLemma(surfaceRaw: string, posRaw: string, lemmaRaw: string): string {
  const surface = cleanTerm(surfaceRaw)
  const modelLemma = cleanTerm(lemmaRaw)
  if (surface === '') return modelLemma
  if (surface.includes(' ') || surface.includes('-')) return modelLemma !== '' ? modelLemma : surface

  const base = modelLemma !== '' ? modelLemma : surface
  const fromModelLemma = localBase(base, posRaw)
  if (fromModelLemma !== '' && fromModelLemma !== base) return fromModelLemma

  if (base === surface) {
    const fromSurface = localBase(surface, posRaw)
    if (fromSurface !== '' && fromSurface !== surface) return fromSurface
  }
  return base
}
