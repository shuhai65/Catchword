/**
 * 释义格式清洗（纯函数）：
 * 本地 ECDICT 词典、翻译引擎（Google / DeepL）与 AI 模型返回的单词释义格式不统一，
 * 直接展示会出现「n. 激怒, 刺激, 挑拨\n[医] 激发[作用]」这类原始格式：
 * - ECDICT 用字面 "\n" 分行，每行带词性前缀（n. / vt. / vi. / a. ...）与领域标签（[医] [经] [网络] ...）
 * - 半角逗号/分号/括号、括号内多余空格（如 "挑衅( provocation的复数形式 )"）、中文与英文之间缺空格
 * 整理规则（保留每个词性分组，方便区分多词性义项）：
 * - 词性前缀保留并规范化（a. → adj.，ad. → adv.，如 `vt. 加强，增援；vi. 求援；n. 加固材料`）
 * - 领域标签去掉；同一词性下的领域补充义项并入该词性组（如 `n. 激怒，刺激，挑拨，激发（作用）`）
 * - 其余方括号改中文括号（激发[作用] → 激发（作用）），半角标点转全角，中英之间补空格
 * - 义项去重、限长 80 字；重复清洗结果不变（幂等）
 */

const POS_TOKENS = [
  'n', 'v', 'vt', 'vi', 'a', 'adj', 'ad', 'adv', 'prep', 'conj', 'pron', 'num',
  'art', 'int', 'interj', 'aux', 'pl', 'sing', 'abbr', 'det', 'modal', 'phr',
  'pref', 'suf', 'comb',
]
const POS_ABBR_RE = new RegExp(`^(${POS_TOKENS.join('|')})\\.\\s*`, 'i')

const POS_ALIAS: Record<string, string> = {
  a: 'adj.',
  ad: 'adv.',
}

/** 常见领域/语体标签：直接去掉（如 [医] [经] [网络] [口] [pl.]） */
const DOMAIN_TAGS = new Set([
  '医', '经', '计', '化', '法', '机', '电', '网络', '计算机', '口', '俚', '美', '英', '古', '诗',
  '罕', '生', '贬', '褒', '谑', '粗', '方', '哲', '宗', '数', '物', '动', '植', '地', '天', '海',
  '军', '体', '音', '剧', '影', '摄', '印', '纺', '食', '建', '汽', '船', '航', '无', '自', '心',
  '语', '逻', '统', '管', '金', '财', '商', '贸', '农', '牧', '渔', '林', '矿', '冶', '能', '环',
  '气', '测', '信', '邮', '广', '戏', '舞', 'pl', 'pl.', 'sing', 'sing.', '常pl.', 'U', 'C',
  'U,C', 'C,U',
])

interface PrefixInfo {
  /** 行首出现过的 [标签] */
  tags: string[]
  /** 规范化后的词性前缀（可能为空；多个词性用 " & " 连接，如 "adj. & n."） */
  pos: string
  rest: string
}

/** 拆出行首的 [标签] 与词性前缀（两者可交替出现，如 "n. [常pl.] ..."） */
function parsePrefix(raw: string): PrefixInfo {
  let rest = raw.trim()
  const tags: string[] = []
  const posTokens: string[] = []
  for (let i = 0; i < 8; i += 1) {
    const tagMatch = /^\[([^\]]{1,8})\]\s*/.exec(rest)
    if (tagMatch) {
      tags.push(tagMatch[1])
      rest = rest.slice(tagMatch[0].length)
      continue
    }
    const posMatch = POS_ABBR_RE.exec(rest)
    if (posMatch) {
      const token = posMatch[1].toLowerCase()
      posTokens.push(POS_ALIAS[token] ?? `${token}.`)
      rest = rest.slice(posMatch[0].length).replace(/^[,，&/]\s*/, '')
      continue
    }
    break
  }
  return { tags, pos: posTokens.join(' & '), rest }
}

function normalizePunctuation(text: string): string {
  return text
    .replace(/\(/g, '（')
    .replace(/\)/g, '）')
    .replace(/（\s+/g, '（')
    .replace(/\s+）/g, '）')
    .replace(/（\s*）/g, '')
    .replace(/:/g, '：')
    .replace(/\s+/g, ' ')
    .trim()
}

/** 中文与英文/数字之间补空格（如 "shoot的过去式" → "shoot 的过去式"） */
function spaceCjkLatin(text: string): string {
  return text
    .replace(/([A-Za-z0-9])([\u4e00-\u9fff])/g, '$1 $2')
    .replace(/([\u4e00-\u9fff])([A-Za-z0-9])/g, '$1 $2')
}

/** 清洗词性之后的正文：去领域标签、方括号改中文括号、统一标点，拆成义项数组 */
function cleanSenses(rest: string): string[] {
  let text = rest.replace(/\[([^\]]{1,8})\]/g, (_whole, tag: string) =>
    DOMAIN_TAGS.has(tag) ? ' ' : `（${tag}）`,
  )
  text = normalizePunctuation(text)
  const senses: string[] = []
  for (const part of text.split(/[,，、]/)) {
    const sense = part
      .trim()
      .replace(/^[：，,;；。.\s]+/, '')
      .replace(/[：，,;；。.\s]+$/, '')
    if (sense !== '') senses.push(sense)
  }
  return senses
}

interface MeaningGroup {
  pos: string
  senses: string[]
}

/**
 * 把释义整理成统一格式：
 * 每个词性一组（`vt. 义1，义2；vi. 义3；n. 义4`），无词性的行各自成组用「；」连接，去重并限长。
 * 空输入返回空串；清洗后为空时回退到原文（压缩空白）。
 */
export function formatMeaning(raw: string, maxLength = 80): string {
  if (raw.trim() === '') return ''
  const normalizedRaw = raw
    .replace(/\\r/g, '')
    .replace(/\\n/g, '\n')
    .replace(/\\t/g, ' ')
    .replace(/<br\s*\/?>/gi, '\n')

  const groups: MeaningGroup[] = []
  const seen = new Set<string>()

  const appendSenses = (group: MeaningGroup, senses: string[]): void => {
    for (const sense of senses) {
      const key = sense.replace(/\s+/g, '').toLowerCase()
      if (key === '' || seen.has(key)) continue
      seen.add(key)
      group.senses.push(spaceCjkLatin(sense))
    }
  }

  for (const rawLine of normalizedRaw.split(/\r?\n/)) {
    const line = rawLine.trim()
    if (line === '') continue
    // 全角「；」是组间分隔（不继承词性）；半角「;」是同一词性下的义项分隔（沿用当前组）
    for (const chunk of line.split('；')) {
      let chunkGroup: MeaningGroup | null = null
      chunk.split(';').forEach((rawSegment, index) => {
        const segment = rawSegment.trim()
        if (segment === '') return
        const { tags, pos, rest } = parsePrefix(segment)
        const senses = cleanSenses(rest)
        if (senses.length === 0) return

        let target: MeaningGroup
        if (pos !== '') {
          target = { pos, senses: [] }
          groups.push(target)
        } else if (index > 0 && chunkGroup) {
          target = chunkGroup
        } else if (index === 0 && tags.length > 0 && groups.length > 0) {
          target = groups[groups.length - 1]
        } else {
          target = { pos: '', senses: [] }
          groups.push(target)
        }
        chunkGroup = target
        appendSenses(target, senses)
      })
    }
  }

  let result = groups
    .filter((group) => group.senses.length > 0)
    .map((group) => {
      const body = group.senses.join('，')
      return group.pos !== '' ? `${group.pos} ${body}` : body
    })
    .join('；')

  if (result === '') result = raw.trim().replace(/\s+/g, ' ')
  if (maxLength > 0 && result.length > maxLength) {
    const head = result.slice(0, maxLength - 1)
    const cut = Math.max(head.lastIndexOf('；'), head.lastIndexOf('，'))
    result = `${cut >= maxLength * 0.5 ? head.slice(0, cut) : head}…`
  }
  return result
}
