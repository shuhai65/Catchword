/**
 * 单词词性 / 释义格式统一与摘要（纯函数）：
 * - normalizePos：把 AI/词典的各种词性写法归一为固定标签（n. / v. / adj. / adv. / phr. / prep. / conj. / pron. / num. / int.）
 * - stripPosPrefixFromMeaning：去掉与卡片词性标签重复的行首词性前缀（"n. 侵略" → "侵略"）
 * - parseMeaningGroups：把清洗后的释义拆成「词性分组 + 义项列表」
 * - summarizeMeaning：生词卡片默认只显示 1–2 个核心义项（不含词性前缀），其余义项折叠为「更多释义」
 */

const POS_ALIASES: Record<string, string> = {
  n: 'n.',
  noun: 'n.',
  v: 'v.',
  verb: 'v.',
  vt: 'v.',
  vi: 'v.',
  a: 'adj.',
  adj: 'adj.',
  adjective: 'adj.',
  ad: 'adv.',
  adv: 'adv.',
  adverb: 'adv.',
  prep: 'prep.',
  preposition: 'prep.',
  conj: 'conj.',
  conjunction: 'conj.',
  pron: 'pron.',
  pronoun: 'pron.',
  num: 'num.',
  numeral: 'num.',
  int: 'int.',
  interj: 'int.',
  interjection: 'int.',
  phr: 'phr.',
  phrase: 'phr.',
  idiom: 'phr.',
  aux: 'aux.',
  art: 'art.',
  det: 'det.',
}

/** 规范词性标签；无法识别时保留原样（补点号），空串返回空串 */
export function normalizePos(raw: string): string {
  const cleaned = raw.trim().toLowerCase().replace(/\s+/g, ' ')
  if (cleaned === '') return ''
  const first = cleaned.split(/\s*[&/,，；;]\s*/)[0] ?? cleaned
  const key = first.replace(/\.$/, '')
  if (POS_ALIASES[key]) return POS_ALIASES[key]
  return key === '' ? '' : `${key}.`
}

const POS_TOKEN = '(?:n|v|vt|vi|a|adj|ad|adv|prep|conj|pron|num|art|int|interj|aux|pl|sing|abbr|det|modal|phr|pref|suf|comb)\\.'
const LEADING_POS_RE = new RegExp(`^(?:${POS_TOKEN}\\s*(?:&\\s*)?)+\\s*`, 'i')
const LEADING_POS_CAPTURE_RE = new RegExp(`^((?:${POS_TOKEN}\\s*(?:&\\s*)?)+)\\s*`, 'i')
const SINGLE_POS_RE = new RegExp(`^(${POS_TOKEN})\\s*`, 'i')

/** 提取释义开头的词性标签（规范化后），没有返回空串 */
export function extractLeadingPos(meaning: string): string {
  const match = SINGLE_POS_RE.exec(meaning.trim())
  return match ? normalizePos(match[1]) : ''
}

/** 去掉释义开头的词性前缀（与卡片词性标签重复时用）；多词性分组释义（含「；」）保留不动 */
export function stripPosPrefixFromMeaning(meaning: string): string {
  const text = meaning.trim()
  if (text === '') return ''
  if (/[;；]/.test(text)) return text
  return text.replace(LEADING_POS_RE, '').trim() || text
}

export interface MeaningGroup {
  /** 规范化后的词性标签（如 n. / v. / adj.），没有则为空串 */
  pos: string
  senses: string[]
}

/** 把释义拆成词性分组：按「；」分组，组首可选词性前缀，组内按逗号/顿号拆义项 */
export function parseMeaningGroups(meaning: string): MeaningGroup[] {
  const text = meaning.trim()
  if (text === '') return []
  const groups: MeaningGroup[] = []
  for (const chunk of text.split(/[;；]/)) {
    let rest = chunk.trim()
    if (rest === '') continue
    let pos = ''
    const posMatch = LEADING_POS_CAPTURE_RE.exec(rest)
    if (posMatch) {
      pos = normalizePos(posMatch[1])
      rest = rest.slice(posMatch[0].length).trim()
    }
    const senses = rest
      .split(/[,，、]/)
      .map((sense) =>
        sense
          .trim()
          .replace(/^[：，,;；。.\s]+/, '')
          .replace(/[：，,;；。.\s]+$/, ''),
      )
      .filter((sense) => sense !== '')
    if (senses.length > 0) groups.push({ pos, senses })
  }
  if (groups.length === 0) return [{ pos: '', senses: [text] }]
  return groups
}

export interface MeaningSummary {
  /** 卡片默认显示的简短释义（1–2 个核心义项，不含词性前缀，用「；」分隔） */
  primary: string
  /** 主释义所在分组的词性（可能为空） */
  primaryPos: string
  /** 完整清洗后释义（原文） */
  full: string
  /** 展开时显示的多行分组释义（带词性标签，每行一个词性组） */
  fullText: string
  /** 是否还有更多义项/词性可展开 */
  hasMore: boolean
  /** 折叠起来的义项数量 */
  extraCount: number
}

/**
 * 生成卡片展示用的释义摘要：
 * - 优先选与卡片词性（posHint）匹配的分组，否则第一个分组/无词性分组
 * - 只取前 maxSenses 个义项（默认 2），总长超过 maxLength 截断加省略号
 * - 其余义项与词性分组折叠为「更多释义」
 */
export function summarizeMeaning(
  meaning: string,
  posHint = '',
  maxSenses = 2,
  maxLength = 30,
): MeaningSummary {
  const full = meaning.trim()
  if (full === '') {
    return { primary: '', primaryPos: '', full: '', fullText: '', hasMore: false, extraCount: 0 }
  }
  const groups = parseMeaningGroups(full)
  const targetPos = normalizePos(posHint)
  let target = groups.find((group) => group.pos !== '' && normalizePos(group.pos) === targetPos)
  if (!target) target = groups.find((group) => group.pos === '') ?? groups[0]

  const primarySenses = target.senses.slice(0, maxSenses)
  let primary = primarySenses.join('；')
  if (primary.length > maxLength) primary = `${primary.slice(0, maxLength - 1)}…`

  const totalSenses = groups.reduce((sum, group) => sum + group.senses.length, 0)
  const extraCount = Math.max(0, totalSenses - primarySenses.length)
  const hasMore = extraCount > 0 || groups.length > 1
  const fullText = groups
    .map((group) => `${group.pos !== '' ? `${group.pos} ` : ''}${group.senses.join('，')}`)
    .join('\n')

  return { primary, primaryPos: target.pos, full, fullText, hasMore, extraCount }
}
