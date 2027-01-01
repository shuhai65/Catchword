import { describe, expect, it } from 'vitest'
import { LlmParseError, parseLlmResult } from '../../src/shared/llm-parse'
import { MAX_WORDS } from '../../src/shared/types'

const sentence = 'The quick brown fox jumps over the lazy dog.'

function validPayload(): Record<string, unknown> {
  return {
    detected_lang: 'en',
    corrected: sentence,
    translation: '敏捷的棕色狐狸跳过了懒狗。',
    words: [
      {
        surface: 'quick',
        lemma: 'quick',
        phonetic: '/kwɪk/',
        pos: 'adj.',
        meaning: '敏捷的',
        example: 'She gave a quick answer.',
      },
      {
        surface: 'jumps',
        lemma: 'jump',
        phonetic: '/dʒʌmp/',
        pos: 'v.',
        meaning: '跳',
        example: 'The cat jumps high.',
      },
    ],
  }
}

function payloadWithWords(words: Array<{ surface: string; lemma: string }>): string {
  return JSON.stringify({
    detected_lang: 'en',
    corrected: words.map((w) => w.surface).join(' '),
    translation: '测试译文',
    words: words.map((w) => ({ ...w, phonetic: '', pos: '', meaning: '义项', example: '' })),
  })
}

describe('parseLlmResult', () => {
  it('解析合法 JSON 并重新编号 keyRank', () => {
    const parsed = parseLlmResult(JSON.stringify(validPayload()))
    expect(parsed.detectedLang).toBe('en')
    expect(parsed.translation).toBe('敏捷的棕色狐狸跳过了懒狗。')
    expect(parsed.words).toHaveLength(2)
    expect(parsed.words.map((w) => w.keyRank)).toEqual([0, 1])
    expect(parsed.words[1].lemma).toBe('jump')
    expect(parsed.warnings).toEqual([])
  })

  it('容忍 Markdown 代码围栏', () => {
    const raw = '```json\n' + JSON.stringify(validPayload()) + '\n```'
    expect(parseLlmResult(raw).words).toHaveLength(2)
  })

  it('非法 JSON 抛出 LlmParseError', () => {
    expect(() => parseLlmResult('not json at all')).toThrow(LlmParseError)
  })

  it('缺少必需字段抛出 LlmParseError', () => {
    const bad = validPayload()
    delete bad.translation
    expect(() => parseLlmResult(JSON.stringify(bad))).toThrow(LlmParseError)
  })

  it('丢弃原文中不存在的词（防幻觉）并记录 warning', () => {
    const bad = validPayload()
    ;(bad.words as Array<Record<string, unknown>>).push({
      surface: 'unicorn',
      lemma: 'unicorn',
      phonetic: '',
      pos: 'n.',
      meaning: '独角兽',
      example: '',
    })
    const parsed = parseLlmResult(JSON.stringify(bad))
    expect(parsed.words.map((w) => w.lemma)).toEqual(['quick', 'jump'])
    expect(parsed.warnings.join('')).toContain('unicorn')
  })

  it('按 lemma 去重，保留排位靠前的词', () => {
    const parsed = parseLlmResult(
      payloadWithWords([
        { surface: 'jumps', lemma: 'jump' },
        { surface: 'jumps', lemma: 'jump' },
      ]),
    )
    expect(parsed.words).toHaveLength(1)
    expect(parsed.words[0].surface).toBe('jumps')
  })

  it('lemma 归一为小写并压缩空白', () => {
    const parsed = parseLlmResult(
      payloadWithWords([{ surface: 'Fox', lemma: '  FOX  ' }]),
    )
    expect(parsed.words[0].lemma).toBe('fox')
  })

  it('超过 MAX_WORDS 时截断并记录 warning', () => {
    const words = Array.from({ length: MAX_WORDS + 2 }, (_, i) => ({
      surface: `word${String.fromCharCode(97 + i)}`,
      lemma: `word${String.fromCharCode(97 + i)}`,
    }))
    const parsed = parseLlmResult(payloadWithWords(words))
    expect(parsed.words).toHaveLength(MAX_WORDS)
    expect(parsed.words.map((w) => w.keyRank)).toEqual(Array.from({ length: MAX_WORDS }, (_, i) => i))
    expect(parsed.warnings.join('')).toContain('截断')
  })

  it('超过 schema 上限（20 个）视为结构错误', () => {
    const words = Array.from({ length: 21 }, (_, i) => ({ surface: `w${i}`, lemma: `w${i}` }))
    expect(() => parseLlmResult(payloadWithWords(words))).toThrow(LlmParseError)
  })

  it('非英文文本 words 为空数组也合法', () => {
    const parsed = parseLlmResult(
      JSON.stringify({ detected_lang: 'zh', corrected: '你好', translation: 'Hello', words: [] }),
    )
    expect(parsed.words).toEqual([])
    expect(parsed.detectedLang).toBe('zh')
  })

  it('缺省 phonetic / pos / example 时补空字符串', () => {
    const parsed = parseLlmResult(
      JSON.stringify({
        corrected: 'hello world',
        translation: '你好世界',
        words: [{ surface: 'hello', lemma: 'hello', meaning: '你好' }],
      }),
    )
    expect(parsed.words[0]).toMatchObject({ phonetic: '', pos: '', example: '' })
    expect(parsed.detectedLang).toBe('en')
  })

  it('复数与单数归一后去重：cities 与 city 只保留一条', () => {
    const parsed = parseLlmResult(
      JSON.stringify({
        detected_lang: 'en',
        corrected: 'The cities are bigger than the city.',
        translation: '这些城市比那座城市大。',
        words: [
          { surface: 'cities', lemma: 'cities', pos: 'n.', meaning: '城市（复数）' },
          { surface: 'city', lemma: 'city', pos: 'n.', meaning: '城市' },
        ],
      }),
    )
    expect(parsed.words).toHaveLength(1)
    expect(parsed.words[0]).toMatchObject({ surface: 'cities', lemma: 'city' })
  })

  it('兼容 Hunyuan-MT-7B 的映射式 words 与中文 corrected，并按原文兜底', () => {
    const original =
      'The committee reached a unanimous consensus that the proposed regulations would inevitably exacerbate existing disparities in access to healthcare.'
    const raw =
      '/n{"detected_lang":"en","corrected":"委员会达成一致共识，认为拟议的法规将不可避免地加剧医疗保健获取方面的现有差距。","translation":"委员会一致认为，拟议的法规将不可避免地加剧医疗资源分配的不平等现象。","words":[{"consensus":"共识","regulations":"法规","disparities":"差距","access":"获取","healthcare":"医疗保健"}]}'
    const parsed = parseLlmResult(raw, original)
    expect(parsed.corrected).toBe(original)
    expect(parsed.warnings.join('')).toContain('corrected')
    expect(parsed.words).toHaveLength(5)
    const bySurface = new Map(parsed.words.map((w) => [w.surface, w]))
    expect(bySurface.get('consensus')).toMatchObject({ lemma: 'consensus', meaning: '共识' })
    expect(bySurface.get('regulations')).toMatchObject({ lemma: 'regulation', meaning: '法规' })
    expect(bySurface.get('disparities')).toMatchObject({ lemma: 'disparity', meaning: '差距' })
    expect(bySurface.get('healthcare')).toMatchObject({ lemma: 'healthcare', meaning: '医疗保健' })
    expect(parsed.words.map((w) => w.keyRank)).toEqual([0, 1, 2, 3, 4])
  })

  it('兼容别名写法（word / meaning_zh），缺少 meaning 的条目跳过而不整段失败', () => {
    const parsed = parseLlmResult(
      JSON.stringify({
        detected_lang: 'en',
        corrected: 'The quick brown fox jumps.',
        translation: '敏捷的棕色狐狸在跳。',
        words: [
          { word: 'jumps', meaning_zh: '跳', part_of_speech: 'v.' },
          { surface: 'quick', lemma: 'quick' },
        ],
      }),
    )
    expect(parsed.words).toHaveLength(1)
    expect(parsed.words[0]).toMatchObject({ surface: 'jumps', lemma: 'jump', pos: 'v.', meaning: '跳' })
  })

  it('有原文时若 corrected 被填成中文则改回原文；无原文时保持原样', () => {
    const payload = JSON.stringify({
      detected_lang: 'en',
      corrected: '你好世界',
      translation: 'Hello world',
      words: [],
    })
    expect(parseLlmResult(payload, 'Hello world').corrected).toBe('Hello world')
    expect(parseLlmResult(payload).corrected).toBe('你好世界')
  })

  it('修复字符串内未转义双引号与尾随逗号（GLM-4-9B 长文本输出）', () => {
    const raw =
      '```json\n{"detected_lang":"en","corrected":"He said, "hello" and left.","translation":"他说，"你好"，然后离开了。","words":[{"surface":"left","lemma":"leave","phonetic":"","pos":"v.","meaning":"离开","example":""},],}\n```'
    const parsed = parseLlmResult(raw, 'He said, "hello" and left.')
    expect(parsed.translation).toBe('他说，"你好"，然后离开了。')
    expect(parsed.words).toHaveLength(1)
    expect(parsed.words[0]).toMatchObject({ surface: 'left', lemma: 'leave', meaning: '离开' })
  })

  it('translation 缺失但 corrected 是中文译文时，用 corrected 当译文并还原 corrected', () => {
    const original = 'The committee reached a consensus.'
    const raw = JSON.stringify({ detected_lang: 'en', corrected: '委员会达成了共识。', words: [] })
    const parsed = parseLlmResult(raw, original)
    expect(parsed.translation).toBe('委员会达成了共识。')
    expect(parsed.corrected).toBe(original)
  })

  it('词性归一（vt. → v.、noun → n.）并去掉释义里重复的词性前缀', () => {
    const original = 'They condemned the aggression.'
    const raw = JSON.stringify({
      detected_lang: 'en',
      corrected: original,
      translation: '他们谴责了这次侵略。',
      words: [
        {
          surface: 'condemned',
          lemma: 'condemn',
          phonetic: '',
          pos: 'vt.',
          meaning: 'vt. 谴责',
          example: '',
        },
        {
          surface: 'aggression',
          lemma: 'aggression',
          phonetic: '',
          pos: 'noun',
          meaning: 'n. 侵略',
          example: '',
        },
      ],
    })
    const parsed = parseLlmResult(raw, original)
    expect(parsed.words[0]).toMatchObject({ lemma: 'condemn', pos: 'v.', meaning: '谴责' })
    expect(parsed.words[1]).toMatchObject({ lemma: 'aggression', pos: 'n.', meaning: '侵略' })
  })
})
