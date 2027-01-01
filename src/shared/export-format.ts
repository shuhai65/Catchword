import type { ExportFormat, SourceType } from './types'

/** 导出内容生成（纯函数，见 docs/03-data-model.md §9） */

export interface NoteExportRow {
  createdAt: string
  source: SourceType
  originalText: string
  translatedText: string
  screenshotPath: string
  words: Array<{ lemma: string; meaning: string }>
}

export interface WordExportRow {
  word: string
  lemma: string
  phonetic: string
  pos: string
  meaningZh: string
  example: string
}

const SOURCE_LABEL: Record<SourceType, string> = {
  screenshot: '截屏',
  input: '输入',
  clipboard: '划词',
}

/** CSV 字段转义：含逗号、引号、换行时用双引号包裹，内部引号加倍 */
export function csvEscape(value: string): string {
  if (/[",\r\n]/.test(value)) return `"${value.replace(/"/g, '""')}"`
  return value
}

/** 本地时间 YYYY-MM-DD HH:mm:ss（UTC 字符串转本地时区） */
function formatLocalTime(iso: string): string {
  const date = new Date(iso)
  if (Number.isNaN(date.getTime())) return iso
  const pad = (n: number): string => String(n).padStart(2, '0')
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())} ${pad(date.getHours())}:${pad(date.getMinutes())}:${pad(date.getSeconds())}`
}

/**
 * 笔记 CSV（UTF-8 带 BOM）：
 * 列：时间, 来源, 原文, 译文, 关键词(lemma: 释义; …), 截图路径
 */
export function buildNotesCsv(rows: readonly NoteExportRow[]): string {
  const header = ['时间', '来源', '原文', '译文', '关键词', '截图路径']
  const lines = [header.map(csvEscape).join(',')]
  for (const row of rows) {
    const keywords = row.words.map((word) => `${word.lemma}: ${word.meaning}`).join('; ')
    const cols = [
      formatLocalTime(row.createdAt),
      SOURCE_LABEL[row.source] ?? row.source,
      row.originalText,
      row.translatedText,
      keywords,
      row.screenshotPath,
    ]
    lines.push(cols.map(csvEscape).join(','))
  }
  return `\uFEFF${lines.join('\r\n')}\r\n`
}

/** 清理制表符/换行，避免破坏 Anki 的 TSV 结构 */
function singleLine(value: string): string {
  return value.replace(/[\t\r\n]+/g, ' ').replace(/\s+/g, ' ').trim()
}

function formatPhonetic(raw: string): string {
  const value = singleLine(raw)
  if (value === '') return ''
  return value.startsWith('/') ? value : `/${value}/`
}

/**
 * 生词 Anki txt（制表符分隔，每行一张卡）：
 * 正面 = word + " /phonetic/"；背面 = pos + ". " + meaning + "<br>" + example
 */
export function buildAnkiTxt(rows: readonly WordExportRow[]): string {
  const lines: string[] = []
  for (const row of rows) {
    const head = singleLine(row.word || row.lemma)
    if (head === '') continue
    const phonetic = formatPhonetic(row.phonetic)
    const front = phonetic === '' ? head : `${head} ${phonetic}`
    const pos = singleLine(row.pos)
    const meaning = singleLine(row.meaningZh)
    const example = singleLine(row.example)
    const parts: string[] = []
    if (pos !== '') parts.push(`${pos} ${meaning}`.trim())
    else parts.push(meaning)
    if (example !== '') parts.push(`<br>${example}`)
    const back = parts.join('').trim()
    lines.push(`${front}\t${back}`)
  }
  return `${lines.join('\r\n')}\r\n`
}

export function exportFilename(format: ExportFormat, now = new Date()): string {
  const pad = (n: number): string => String(n).padStart(2, '0')
  const stamp = `${now.getFullYear()}${pad(now.getMonth() + 1)}${pad(now.getDate())}-${pad(now.getHours())}${pad(now.getMinutes())}`
  return format === 'csv' ? `Catchword-笔记-${stamp}.csv` : `Catchword-生词-${stamp}.txt`
}
