import { describe, expect, it } from 'vitest'
import { buildSystemPrompt, PROMPT_VERSION } from '../../src/shared/prompts'
import { ENGLISH_LEVELS, getLevelOption, normalizeLevel } from '../../src/shared/levels'
import { maskApiKey } from '../../src/shared/security'

describe('buildSystemPrompt', () => {
  it('把水平标签与词汇量渲染进提示词，不残留占位符', () => {
    const prompt = buildSystemPrompt('cet4')
    expect(prompt).toContain('用户的英语水平：大学四级（参考词汇量约 4500 词）')
    expect(prompt).not.toContain('{LEVEL_LABEL}')
    expect(prompt).not.toContain('{LEVEL_VOCAB}')
  })

  it('不同水平生成不同提示词，且包含按水平递减的选词数量指引', () => {
    expect(buildSystemPrompt('junior')).not.toBe(buildSystemPrompt('native'))
    expect(buildSystemPrompt('cet6')).toContain('大学六级')
    expect(buildSystemPrompt('postgrad')).toContain('考研')
    expect(buildSystemPrompt('ielts')).toContain('雅思 / 托福')
    const prompt = buildSystemPrompt('cet4')
    expect(prompt).toContain('以该水平的参考词汇量为界')
    expect(prompt).toContain('初中 / 高中 3–8 个')
    expect(prompt).toContain('雅思托福 / 接近母语 1–4 个')
  })

  it('包含关键约束：JSON、原形、词性、短语、去重、上限', () => {
    const prompt = buildSystemPrompt('cet4')
    for (const key of [
      'JSON',
      'corrected',
      'translation',
      'words',
      'surface',
      '最多 10 个',
      '凑数',
      '空数组',
      '短语',
      '原形',
      '复数',
      '词性',
      '只收录一条',
    ]) {
      expect(prompt).toContain(key)
    }
  })

  it('提示词版本为 v5，约束词性标签枚举与释义只写 1–2 个核心义项', () => {
    expect(PROMPT_VERSION).toBe('v5')
    const prompt = buildSystemPrompt('cet4')
    expect(prompt).toContain('只能取以下标签之一')
    expect(prompt).toContain('n. / v. / adj. / adv. / phr. / prep. / conj. / pron. / num. / int.')
    expect(prompt).toContain('最核心的 1–2 个中文义项')
    expect(prompt).toContain('不要写词性前缀')
    expect(prompt).toContain('不要罗列词典里的全部义项')
  })
})

describe('英语水平选项', () => {
  it('按考试体系命名，包含四级、六级等选项', () => {
    expect(ENGLISH_LEVELS.map((item) => item.value)).toEqual([
      'junior',
      'senior',
      'cet4',
      'cet6',
      'postgrad',
      'ielts',
      'native',
    ])
    const labels = ENGLISH_LEVELS.map((item) => item.label)
    expect(labels).toContain('大学四级')
    expect(labels).toContain('大学六级')
    expect(labels).toContain('考研')
  })

  it('旧 CEFR 取值自动映射，未知值回退默认', () => {
    expect(normalizeLevel('A2')).toBe('junior')
    expect(normalizeLevel('B1')).toBe('cet4')
    expect(normalizeLevel('B2')).toBe('cet6')
    expect(normalizeLevel('C1')).toBe('ielts')
    expect(normalizeLevel('C2')).toBe('native')
    expect(normalizeLevel('cet6')).toBe('cet6')
    expect(normalizeLevel('whatever')).toBe('cet4')
    expect(normalizeLevel(undefined)).toBe('cet4')
  })

  it('getLevelOption 返回对应选项', () => {
    expect(getLevelOption('native').vocabHint).toContain('15000')
  })
})

describe('maskApiKey', () => {
  it('短 key 全部打码', () => {
    expect(maskApiKey('')).toBe('')
    expect(maskApiKey('12345678')).toBe('****')
  })

  it('长 key 只保留首 3 尾 4', () => {
    expect(maskApiKey('sk-1234567890abcd')).toBe('sk-****abcd')
  })
})
