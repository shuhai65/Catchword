import { LlmResultSchema } from './schemas'
import { normalizeLemma } from './lemmatize'
import { normalizePos, stripPosPrefixFromMeaning } from './word-format'
import { MAX_WORDS } from './types'
import type { Lang, WordItem } from './types'

export interface ParsedLlmResult {
  detectedLang: Lang
  corrected: string
  translation: string
  words: WordItem[]
  warnings: string[]
}

export class LlmParseError extends Error {
  constructor(message: string) {
    super(message)
    this.name = 'LlmParseError'
  }
}

function stripCodeFence(raw: string): string {
  const trimmed = raw.trim()
  const fence = /^```(?:json)?\s*([\s\S]*?)\s*```$/i.exec(trimmed)
  return fence && fence[1] ? fence[1].trim() : trimmed
}

function hasCjk(text: string): boolean {
  return /[\u4e00-\u9fff]/.test(text)
}

/** 把 JSON 字符串内部的裸换行/制表符转义（部分小模型会输出未转义的换行，导致 JSON.parse 失败） */
function escapeControlCharsInStrings(text: string): string {
  let out = ''
  let inString = false
  let escaped = false
  for (const ch of text) {
    if (inString) {
      if (escaped) {
        out += ch
        escaped = false
        continue
      }
      if (ch === '\\') {
        out += ch
        escaped = true
        continue
      }
      if (ch === '"') {
        inString = false
        out += ch
        continue
      }
      if (ch === '\n') {
        out += '\\n'
        continue
      }
      if (ch === '\r') {
        out += '\\r'
        continue
      }
      if (ch === '\t') {
        out += '\\t'
        continue
      }
      out += ch
      continue
    }
    if (ch === '"') inString = true
    out += ch
  }
  return out
}

/**
 * 修复字符串内未转义的双引号（小模型常把中文译文里的引号直接写成 "）：
 * 若引号后第一个非空白字符是 , } ] : 才视为字符串结束，否则当作普通字符转义为 \"
 */
function fixUnescapedQuotes(text: string): string {
  let out = ''
  let inString = false
  let escaped = false
  for (let i = 0; i < text.length; i += 1) {
    const ch = text[i]
    if (!inString) {
      if (ch === '"') inString = true
      out += ch
      continue
    }
    if (escaped) {
      out += ch
      escaped = false
      continue
    }
    if (ch === '\\') {
      out += ch
      escaped = true
      continue
    }
    if (ch === '"') {
      let j = i + 1
      while (j < text.length && /\s/.test(text[j])) j += 1
      const next = text[j] ?? ''
      if (next === ',' || next === '}' || next === ']' || next === ':') {
        inString = false
        out += ch
      } else {
        out += '\\"'
      }
      continue
    }
    out += ch
  }
  return out
}

/** 尝试修复常见 JSON 小毛病：字符串内裸换行、未转义引号、尾随逗号 */
function repairJson(text: string): string {
  return fixUnescapedQuotes(escapeControlCharsInStrings(text)).replace(/,\s*([}\]])/g, '$1')
}

function tryParse(text: string): { ok: true; value: unknown } | { ok: false } {
  try {
    return { ok: true, value: JSON.parse(text) }
  } catch {
    return { ok: false }
  }
}

/** 尝试解析 JSON：先直接解析；失败则截取首尾花括号并尝试修复（裸换行/尾随逗号），容忍前导 "/n" 等杂质 */
function parseJsonLoose(raw: string): unknown {
  const text = stripCodeFence(raw)
  const direct = tryParse(text)
  if (direct.ok) return direct.value
  const start = text.indexOf('{')
  const end = text.lastIndexOf('}')
  if (start >= 0 && end > start) {
    const slice = text.slice(start, end + 1)
    const first = tryParse(slice)
    if (first.ok) return first.value
    const repaired = tryParse(repairJson(slice))
    if (repaired.ok) return repaired.value
  }
  throw new LlmParseError('输出不是合法 JSON')
}

/**
 * 兼容不同模型对 words 的写法（如 Hunyuan-MT-7B 会返回 [{ "consensus": "共识", ... }] 映射）：
 * - 标准对象 {surface, lemma, phonetic, pos, meaning, example}
 * - 别名对象 {word/text, meaning_zh/translation/zh, part_of_speech, phonetic_uk…}
 * - 单词→释义 映射对象（展开为多条，lemma 留空后续推断）
 * - 缺少 meaning 的条目直接丢弃（避免整段解析失败）
 */
function normalizeWords(raw: unknown): unknown[] {
  if (!Array.isArray(raw)) return []
  const out: unknown[] = []
  for (const item of raw) {
    if (typeof item === 'string') continue
    if (!item || typeof item !== 'object' || Array.isArray(item)) continue
    const record = item as Record<string, unknown>
    const structuredKeys = ['surface', 'word', 'text', 'lemma', 'meaning', 'meaning_zh', 'translation', 'zh']
    const isStructured = structuredKeys.some((key) => key in record)
    if (isStructured) {
      const surface = String(record.surface ?? record.word ?? record.text ?? '').trim()
      const meaning = String(
        record.meaning ?? record.meaning_zh ?? record.translation ?? record.zh ?? '',
      ).trim()
      if (surface === '' || meaning === '') continue
      out.push({
        surface,
        lemma: String(record.lemma ?? '').trim() || surface,
        phonetic: String(record.phonetic ?? record.phonetic_uk ?? record.phonetic_us ?? '').trim(),
        pos: String(record.pos ?? record.part_of_speech ?? '').trim(),
        meaning,
        example: String(record.example ?? record.example_sentence ?? '').trim(),
      })
      continue
    }
    // {单词: 释义} 映射形式（如 Hunyuan-MT-7B：key 可能是下划线连接的短语或专有名词）
    for (const [key, value] of Object.entries(record)) {
      const surface = key.trim().replace(/_/g, ' ')
      // 跳过专有名词（首字母大写）与不符合词形的内容
      if (!/^[A-Za-z][A-Za-z'’ -]*$/.test(surface)) continue
      if (/^[A-Z]/.test(surface)) continue
      if (typeof value !== 'string' && typeof value !== 'number') continue
      const meaning = String(value).trim()
      if (meaning === '') continue
      out.push({ surface, lemma: surface, phonetic: '', pos: '', meaning, example: '' })
    }
  }
  return out
}

/** 模型漏了 lemma（或给的是变形）时推断原形：有词性按词性，无词性按词尾猜 */
function inferLemma(surface: string, posRaw: string, lemmaRaw: string): string {
  const lemma = lemmaRaw.trim()
  const pos = posRaw.trim()
  const base = lemma !== '' ? lemma : surface
  if (pos !== '') return normalizeLemma(surface, pos, base)
  const lower = surface.toLowerCase()
  if (/(ing|ed)$/.test(lower)) return normalizeLemma(surface, 'v.', base)
  if (/s$/.test(lower) && !/(ss|us|is|ics)$/.test(lower)) {
    return normalizeLemma(surface, 'n.', base)
  }
  if (/(er|est)$/.test(lower)) return normalizeLemma(surface, 'adj.', base)
  return normalizeLemma(surface, '', base)
}

function normalizeSpaces(text: string): string {
  return text.replace(/\s+/g, ' ').trim()
}

function toLang(value: string): Lang {
  const lower = value.toLowerCase()
  if (lower.startsWith('zh')) return 'zh'
  if (lower.startsWith('en')) return 'en'
  return 'unknown'
}

/**
 * 解析并校验大模型输出（纯函数，见 docs/04-contracts.md §4.4）：
 * 去代码围栏 → 宽松提取 JSON → 兼容 words 写法 → zod → corrected 兜底 → lemma 归一 → surface 防幻觉 → 去重 → 截断到 MAX_WORDS
 * original 为送入模型的原文：部分小模型（如 Hunyuan-MT-7B）会把中文译文填进 corrected，此时改回原文
 */
export function parseLlmResult(raw: string, original?: string): ParsedLlmResult {
  const json = parseJsonLoose(raw)
  const originalText = (original ?? '').trim()
  const normalized = (() => {
    if (!json || typeof json !== 'object' || Array.isArray(json)) return json
    const obj = { ...(json as Record<string, unknown>) }
    if ('words' in obj) obj.words = normalizeWords(obj.words)
    const correctedRaw = typeof obj.corrected === 'string' ? obj.corrected.trim() : ''
    const translationRaw = typeof obj.translation === 'string' ? obj.translation.trim() : ''
    // corrected 缺失：用原文兜底
    if (correctedRaw === '') {
      obj.corrected = originalText !== '' ? originalText : translationRaw
    }
    // translation 缺失：部分小模型把中文译文只填进 corrected，此时用 corrected 当译文并还原 corrected
    if (translationRaw === '') {
      if (correctedRaw !== '' && hasCjk(correctedRaw) && (originalText === '' || !hasCjk(originalText))) {
        obj.translation = correctedRaw
        obj.corrected = originalText !== '' ? originalText : correctedRaw
      }
    }
    return obj
  })()

  const parsed = LlmResultSchema.safeParse(normalized)
  if (!parsed.success) {
    const issue = parsed.error.issues[0]
    throw new LlmParseError(`输出不符合约定结构（${issue ? issue.path.join('.') : 'unknown'}）`)
  }

  const data = parsed.data
  const warnings: string[] = []
  let corrected = data.corrected
  // 模型把译文填到 corrected（中文填进英文原文栏）时改回原文，否则防幻觉校验会把所有词丢掉
  if (
    originalText !== '' &&
    hasCjk(corrected) &&
    !hasCjk(originalText)
  ) {
    warnings.push('模型把译文填到了 corrected，已改用原文')
    corrected = originalText
  }
  const correctedLower = normalizeSpaces(corrected.toLowerCase())
  const seen = new Set<string>()
  const words: WordItem[] = []

  for (const item of data.words) {
    const surface = normalizeSpaces(item.surface)
    // 词性归一（vt./vi. → v.、a. → adj. 等），原形归一时按归一后的词性处理
    const pos = normalizePos(item.pos)
    // 原形归一：模型已还原则信任；未还原/缺失时按句中词性或词尾本地兜底
    const lemma = inferLemma(surface, pos, item.lemma)
    if (lemma === '') continue
    if (!correctedLower.includes(normalizeSpaces(surface.toLowerCase()))) {
      warnings.push(`已丢弃原文中不存在的词：${surface}`)
      continue
    }
    if (seen.has(lemma)) continue
    seen.add(lemma)
    // 释义统一：去掉与卡片词性标签重复的行首词性前缀（"n. 侵略" → "侵略"），压缩空白
    const meaning = normalizeSpaces(stripPosPrefixFromMeaning(item.meaning))
    words.push({
      surface,
      lemma,
      phonetic: item.phonetic,
      pos,
      meaning: meaning || item.meaning,
      example: item.example,
      keyRank: words.length,
    })
  }

  if (words.length > MAX_WORDS) {
    warnings.push(`生词过多，已截断为 ${MAX_WORDS} 个`)
    words.splice(MAX_WORDS)
  }

  return {
    detectedLang: toLang(data.detected_lang),
    corrected,
    translation: data.translation,
    words,
    warnings,
  }
}
