import { normalizePos } from '../word-format'

/** 播客翻译 / 关键词输出解析（纯函数，见 docs/04-contracts.md §10.5） */

function stripFence(content: string): string {
  return content
    .trim()
    .replace(/^```(?:json)?\s*/i, '')
    .replace(/\s*```$/, '')
    .trim()
}

/** 去掉模型带出来的前导序号（「12. 译文」「3、译文」等） */
function trimNumbering(text: string): string {
  return text.trim().replace(/^\s*\d{1,4}\s*[.．、)）|]\s*/, '')
}

/**
 * 把模型回复拆成「一条一个字符串」，顺序：
 * 1) 严格 JSON 数组；2) 数组里有裸换行/裸引号导致 JSON 非法时，扫出所有双引号片段；3) 按行切。
 * 关键：永远不让整段回复塞进第一条。
 */
function splitElements(cleaned: string): string[] {
  const start = cleaned.indexOf('[')
  const end = cleaned.lastIndexOf(']')
  if (start >= 0 && end > start) {
    try {
      const parsed: unknown = JSON.parse(cleaned.slice(start, end + 1))
      if (Array.isArray(parsed)) {
        const list = parsed.map((item) => (typeof item === 'string' ? item : item == null ? '' : String(item)))
        if (list.some((item) => item.trim() !== '')) return list
      }
    } catch {
      // 继续降级
    }
  }
  const quoted = [...cleaned.matchAll(/"([^"]*)"/g)].map((matched) => (matched[1] ?? '').trim())
  // 不过滤空元素：模型偶尔把某条翻成 ""，过滤会让后面所有条目整体前移一位
  if (quoted.filter((item) => item !== '').length >= 2) return quoted
  return cleaned
    .split('\n')
    .map((line) => line.trim().replace(/^[-*]\s*/, ''))
    .filter((line) => line !== '')
}

/** 完整翻译输出解析：返回长度 = expected 的译文数组（不足补空串） */
export function parseTranslationArray(content: string, expected: number): string[] {
  const cleaned = stripFence(content)
  const parts = splitElements(cleaned)
  const out: string[] = []
  for (let i = 0; i < expected; i++) {
    out.push(trimNumbering((parts[i] ?? '').trim()).trim())
  }
  return out
}

function countChinese(text: string): number {
  const matched = text.match(/[\u4e00-\u9fff]/g)
  return matched ? matched.length : 0
}

/** 去掉模型带出来的引号、逗号、括号等包装，并去掉重复释义段 */
function cleanEntry(raw: string): string {
  const junk = new Set(`"'，,；;、:：|[]{}（）() \n`.split(''))
  let cleaned = raw.trim()
  while (cleaned !== '' && junk.has(cleaned[0])) cleaned = cleaned.slice(1)
  while (cleaned !== '' && junk.has(cleaned[cleaned.length - 1])) cleaned = cleaned.slice(0, -1)
  cleaned = cleaned.replace(/[；;]+$/g, '').trim()
  const parts = cleaned
    .split(/[；;]/)
    .map((part) => part.trim())
    .filter((part) => part !== '')
  if (parts.length <= 1) return cleaned.slice(0, 120)
  const seen = new Set<string>()
  const unique: string[] = []
  for (const part of parts) {
    if (!seen.has(part)) {
      seen.add(part)
      unique.push(part)
    }
  }
  return unique.join('；').replace(/[；;]+$/g, '').slice(0, 120)
}

/**
 * 关键词输出解析：按「序号|内容」对齐（模型漏条、多给、顺序乱都不会错位到别的字幕上）。
 * 有的模型会把多条塞进一个 JSON 元素里（`36|a n. 甲|2|b n. 乙`），所以不按元素切，而是扫全文的「数字|」标记。
 */
export function parseKeywordArray(content: string, expected: number): string[] {
  const cleaned = stripFence(content)
  const out = new Array<string>(expected).fill('')
  const parts = splitElements(cleaned)
  const text = parts.length > 1 ? parts.join('\n') : cleaned
  const markers = [...text.matchAll(/(\d{1,4})\s*\|/g)]

  if (markers.length === 0) {
    // 没有「序号|」：逐条对齐而不是整段塞第一条；太长的（像整句译文）直接丢，生词槽只收短条目
    parts.slice(0, expected).forEach((line, index) => {
      const body = cleanEntry(line)
      if (body !== '' && body.length <= 60 && countChinese(body) >= 2) out[index] = body
    })
    return out
  }

  markers.forEach((marker, i) => {
    const index = Number(marker[1])
    const bodyStart = (marker.index ?? 0) + marker[0].length
    const bodyEnd = markers[i + 1]?.index ?? text.length
    if (!Number.isInteger(index) || index < 1 || index > expected) return
    const body = cleanEntry(text.slice(bodyStart, bodyEnd))
    if (body !== '' && countChinese(body) >= 2 && out[index - 1] === '') out[index - 1] = body
  })
  return out
}

export interface KeywordEntry {
  word: string
  pos: string
  phonetic: string
  meaning: string
}

/** 解析一条关键词条目：`word pos. /ipa/ 释义`（pos / 音标可缺省） */
export function parseKeywordEntry(raw: string): KeywordEntry {
  let rest = raw.trim()
  let word: string
  let pos = ''
  const posMatched = /^([A-Za-z][A-Za-z'’\- ]*?)\s+((?:n|v|vt|vi|adj|adv|phr|prep|conj|pron|num|int|art)\.)\s*(.*)$/.exec(
    rest,
  )
  if (posMatched) {
    word = (posMatched[1] ?? '').trim()
    pos = normalizePos(posMatched[2] ?? '')
    rest = (posMatched[3] ?? '').trim()
  } else {
    const matched = /^(\S+)\s*(.*)$/.exec(rest)
    word = (matched?.[1] ?? rest).trim()
    rest = (matched?.[2] ?? '').trim()
  }
  let phonetic = ''
  const ipaMatched = /^(\/[^/]+\/|\[[^\]]+\])\s*(.*)$/.exec(rest)
  if (ipaMatched) {
    phonetic = ipaMatched[1] ?? ''
    rest = (ipaMatched[2] ?? '').trim()
  }
  return { word, pos, phonetic, meaning: rest.trim() }
}

/** 把一条关键词字符串（`word pos. /ipa/ 释义；word2 …`）拆成词条数组 */
export function parseKeywordEntries(entry: string): KeywordEntry[] {
  if (entry.trim() === '') return []
  return entry
    .split(/[；;]/)
    .map((part) => part.trim())
    .filter((part) => part !== '')
    .map(parseKeywordEntry)
    .filter((item) => item.word !== '')
}
