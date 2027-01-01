import { getLevelOption } from '../levels'
import type { EnglishLevel } from '../types'
import type { Cue } from './types'

/** 播客翻译 / 关键词 / 总结的 prompt 与常量（见 docs/04-contracts.md §10.5 / §10.6） */

export const SEGMENT_SIZE = 45
export const BATCH = 12
export const KEYWORD_BATCH = 10
export const REMAIN_AHEAD = 12
export const TRANSLATE_TEMPERATURE = 0.2
export const TRANSLATE_MAX_TOKENS = 2048

export interface ChatMessage {
  role: 'system' | 'user'
  content: string
}

const FULL_TRANSLATE_SYSTEM =
  '你是播客字幕翻译引擎。把用户给出的每条字幕逐条翻译成简体中文，保持口语、简洁、连贯。' +
  '只输出一个 JSON 字符串数组，元素数量必须与输入条数完全一致，不要解释、不要加序号。' +
  '每个元素就是一句译文：不要在里面换行，不要使用英文双引号。'

function numbered(texts: string[]): string {
  return texts.map((text, index) => `${index + 1}. ${text.replace(/\s*\n\s*/g, ' ')}`).join('\n')
}

/** 完整翻译（mode = full） */
export function buildTranslationMessages(texts: string[]): ChatMessage[] {
  const count = texts.length
  return [
    { role: 'system', content: FULL_TRANSLATE_SYSTEM },
    {
      role: 'user',
      content: `把下面 ${count} 条字幕逐条翻译成简体中文，输出长度为 ${count} 的 JSON 数组。\n\n${numbered(texts)}`,
    },
  ]
}

/** 关键词标注（mode = keyword）：只标超出所选英语水平的生词，复用考试体系水平选项 */
export function buildKeywordMessages(texts: string[], level: EnglishLevel): ChatMessage[] {
  const option = getLevelOption(level)
  const count = texts.length
  const system =
    `你是英语生词标注引擎，服务对象是练听力的中国学习者，当前词汇层级为「${option.label}」（${option.vocabHint}；该层级及以下的常见词不算生词）。规则：\n` +
    '1) 只标注超出该层级的词（比它更难一档及以上的词），层级内的常见词、专有名词、人名地名一律不标；\n' +
    '2) 每条字幕输出一个字符串：「序号|生词列表」，序号必须与输入编号一致；' +
    '生词列表格式为 `word 词性. /音标/ 中文释义`，多个用「；」分隔，每条最多 3 个；音标用国际音标，拿不准就留空，不许编；\n' +
    '3) 每条字幕都要有对应元素，没有超纲词就输出「序号|」，后面留空；\n' +
    '4) 释义只用中文写，不要照抄英文原词；\n' +
    '5) 人名、地名、公司名、产品名、软件名、代号缩写一律不标；\n' +
    '6) 宁可漏标也不要凑数。\n' +
    '示例：["1|installer n. /ɪnˈstɔːlər/ 安装程序","2|","3|junkware n. /ˈdʒʌŋkweə/ 捆绑垃圾软件"]\n' +
    '只输出这个 JSON 字符串数组，不要解释。'
  const user = `标注下面 ${count} 条字幕里超出「${option.label}」层级的生词，按「序号|生词释义」输出 ${count} 个元素，序号要与下面编号一致。\n\n${numbered(texts)}`
  return [
    { role: 'system', content: system },
    { role: 'user', content: user },
  ]
}

/** 本集总结：分段提炼要点（notes） */
export function buildSummaryNotesMessages(text: string, index: number, total: number): ChatMessage[] {
  return [
    {
      role: 'system',
      content:
        '你是播客字幕整理助手。把用户给的一段播客字幕压成要点清单，服务对象是想快速抓住重点的中文听众。规则：\n' +
        '1) 只保留观点、结论、数字、案例、人名/产品/书名、明确的反对意见；\n' +
        '2) 去掉寒暄、开场白、广告口播、感谢赞助；\n' +
        '3) 中文，每条一句话，最多 10 条，用「- 」开头；\n' +
        '4) 不要写「这段讲了」「总的来说」这类过场话，直接给内容。',
    },
    { role: 'user', content: `这是第 ${index}/${total} 段字幕：\n\n${text}` },
  ]
}

/** 本集总结：合成三段式（final）；focus / userPrompt 只作用于最后一步 */
export function buildSummaryFinalMessages(input: {
  showTitle: string
  episodeTitle: string
  material: string
  focus: string
  userPrompt: string
}): ChatMessage[] {
  const extraParts: string[] = []
  if (input.focus.trim() !== '') extraParts.push(`请侧重：${input.focus.trim()}`)
  if (input.userPrompt.trim() !== '') extraParts.push(input.userPrompt.trim())
  const extra =
    extraParts.length > 0
      ? `\n用户额外要求（最高优先级；如果和上面的格式冲突，就按用户要求改结构，但仍保持分点、短句）：${extraParts.join('；')}`
      : ''
  return [
    {
      role: 'system',
      content:
        '你是播客内容整理助手，服务对象是没时间完整听、又想抓住重点的中文听众。' +
        '语言用简洁的中文口语，短句为主；不要「本文」「综上所述」「在这个信息爆炸的时代」这类套话，' +
        '也不要用「绝对值得一听」这种营销腔；不确定的地方不要编，字幕里没有的信息不要补。',
    },
    {
      role: 'user',
      content:
        `节目：${input.showTitle}\n单集：${input.episodeTitle}\n\n【字幕要点】\n${input.material}\n\n` +
        '请严格按下面三段格式输出，不要加别的段落：\n' +
        '【一句话】这集到底在讲什么、值不值得听（只写一句话，平实，不吹）\n' +
        '【要点】3–6 条，每条一行、以「· 」开头，先给结论再用一两句话解释；有数字、产品、书名、人名就带上\n' +
        '【能拿走的】1–3 条，每条一行、以「· 」开头：能马上做的做法、判断标准，或值得进一步去找的东西\n' +
        `不要复述开场白和广告，不要逐句翻译字幕。${extra}`,
    },
  ]
}

/** 统一模型输出的项目符号：行首 `- -` / `--` / `*` 等收成一个 `· ` */
export function tidyBullets(text: string): string {
  return text
    .split('\n')
    .map((line) => {
      const matched = /^\s*[-–—·*]\s*(?:[-–—·*]\s*)*/.exec(line)
      if (matched && matched[0].trim() !== '') {
        return `· ${line.slice(matched[0].length).trimStart()}`
      }
      return line
    })
    .join('\n')
    .trim()
}

/** 字幕 → 给总结用的带时间戳文本行（[mm:ss] 句子） */
export function formatCueForSummary(cue: Cue): string {
  const total = Math.max(0, Math.floor(cue.startMs / 1000))
  const minutes = Math.floor(total / 60)
  const seconds = total % 60
  const pad = (value: number): string => String(value).padStart(2, '0')
  return `[${pad(minutes)}:${pad(seconds)}] ${cue.text}`
}
