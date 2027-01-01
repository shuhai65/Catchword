/**
 * 原文关键词标注（纯函数，主进程/渲染层/单测共用）：
 * 把原文按关键词切分成片段，命中的片段带关键词的 lemma（小写），
 * 渲染层据此加粗高亮，并随用户勾选状态切换强调/淡化。
 */

export interface HighlightSegment {
  text: string
  /** 命中的关键词 lemma（小写）；未命中为 null */
  key: string | null
}

interface KeywordLike {
  surface: string
  lemma: string
}

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
}

/** 短语内的空白允许匹配原文中的任意空白（空格/换行） */
function termPattern(term: string): string {
  return term
    .trim()
    .split(/\s+/)
    .map(escapeRegExp)
    .join('\\s+')
}

/**
 * 把 text 按 words（surface 与 lemma 都算关键词，忽略大小写、整词匹配）切分。
 * 相邻片段不重叠；较长的词优先匹配（短语优先于其中的单词）。
 */
export function splitByKeywords(text: string, words: readonly KeywordLike[]): HighlightSegment[] {
  if (text === '' || words.length === 0) return [{ text, key: null }]

  const keyByTerm = new Map<string, string>()
  for (const word of words) {
    const key = word.lemma.trim().toLowerCase()
    if (key === '') continue
    for (const raw of [word.surface, word.lemma]) {
      const term = raw.trim().toLowerCase().replace(/\s+/g, ' ')
      if (term !== '' && !keyByTerm.has(term)) keyByTerm.set(term, key)
    }
  }
  if (keyByTerm.size === 0) return [{ text, key: null }]

  const terms = [...keyByTerm.keys()].sort((a, b) => b.length - a.length)
  const pattern = new RegExp(
    `(?<![A-Za-z0-9])(${terms.map(termPattern).join('|')})(?![A-Za-z0-9])`,
    'gi',
  )

  const segments: HighlightSegment[] = []
  let last = 0
  for (const match of text.matchAll(pattern)) {
    const index = match.index ?? 0
    if (index > last) segments.push({ text: text.slice(last, index), key: null })
    const matched = match[0]
    const normalized = matched.toLowerCase().replace(/\s+/g, ' ')
    const key = keyByTerm.get(normalized) ?? keyByTerm.get(matched.toLowerCase()) ?? null
    segments.push({ text: matched, key })
    last = index + matched.length
  }
  if (last < text.length) segments.push({ text: text.slice(last), key: null })
  if (segments.length === 0) return [{ text, key: null }]
  return segments
}
