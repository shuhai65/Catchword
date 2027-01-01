// 生成内置考纲词表 src/shared/data/level-words.ts
// 数据来源：KyleBing/english-vocabulary（BSD-3-Clause，基于公开考试词表整理）
// 用法：node scripts/build-level-words.mjs <目录，含 lw_*.txt>（仅开发时运行，产物已提交）
import { readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { createRequire } from 'node:module'

const require = createRequire(import.meta.url)
const lemmatizer = require('wink-lemmatizer')

const dir = process.argv[2] ?? '/tmp'
const files = {
  junior: 'lw_junior.txt',
  senior: 'lw_senior.txt',
  cet4: 'lw_cet4.txt',
  cet6: 'lw_cet6.txt',
  postgrad: 'lw_postgrad.txt',
  ielts: 'lw_ielts.txt',
}

function safeLemma(kind, word) {
  try {
    const out = lemmatizer[kind](word)
    return typeof out === 'string' ? out : word
  } catch {
    return word
  }
}

const result = {}
for (const [key, file] of Object.entries(files)) {
  const lines = readFileSync(join(dir, file), 'utf8').split(/\r?\n/)
  const set = new Set()
  for (const line of lines) {
    const raw = line.split('\t')[0]?.trim().toLowerCase() ?? ''
    if (!/^[a-z][a-z'-]*$/.test(raw)) continue
    set.add(raw)
    for (const kind of ['noun', 'verb', 'adjective']) {
      const lemma = safeLemma(kind, raw)
      if (lemma.length > 1 && /^[a-z][a-z'-]*$/.test(lemma)) set.add(lemma)
    }
  }
  result[key] = [...set].sort()
}

const header = `// 内置考纲词表（单词原形，小写；已包含常见词形还原变体）。
// 数据来源：KyleBing/english-vocabulary（BSD-3-Clause），基于公开考试大纲词表整理。
// junior 初中 / senior 高中 / cet4 大学四级 / cet6 大学六级 / postgrad 考研 / ielts 托福（用于雅思/托福档）
// 由 scripts/build-level-words.mjs 生成，请勿手改。
export type LevelListId = 'junior' | 'senior' | 'cet4' | 'cet6' | 'postgrad' | 'ielts'

export const LEVEL_WORD_LISTS: Record<LevelListId, string> = {
`
let out = header
for (const [key, words] of Object.entries(result)) {
  out += `  ${key}: ${JSON.stringify(words.join(' '))},\n`
  console.log(key, words.length)
}
out += '}\n'
writeFileSync('src/shared/data/level-words.ts', out)
console.log('bytes', out.length)
