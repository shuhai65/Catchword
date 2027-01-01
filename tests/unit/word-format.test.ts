import { describe, expect, it } from 'vitest'
import {
  extractLeadingPos,
  normalizePos,
  parseMeaningGroups,
  stripPosPrefixFromMeaning,
  summarizeMeaning,
} from '../../src/shared/word-format'

describe('normalizePos（词性归一）', () => {
  it('常见别名映射到固定标签', () => {
    expect(normalizePos('n.')).toBe('n.')
    expect(normalizePos('noun')).toBe('n.')
    expect(normalizePos('vt.')).toBe('v.')
    expect(normalizePos('vi')).toBe('v.')
    expect(normalizePos('v.')).toBe('v.')
    expect(normalizePos('a.')).toBe('adj.')
    expect(normalizePos('adjective')).toBe('adj.')
    expect(normalizePos('ad.')).toBe('adv.')
    expect(normalizePos('phrase')).toBe('phr.')
    expect(normalizePos('interj.')).toBe('int.')
  })

  it('组合词性取第一个；空串返回空；未知值补点号', () => {
    expect(normalizePos('n.& v.')).toBe('n.')
    expect(normalizePos('')).toBe('')
    expect(normalizePos('  ')).toBe('')
    expect(normalizePos('modal')).toBe('modal.')
  })
})

describe('stripPosPrefixFromMeaning / extractLeadingPos', () => {
  it('去掉与卡片词性重复的行首词性前缀', () => {
    expect(stripPosPrefixFromMeaning('n. 侵略')).toBe('侵略')
    expect(stripPosPrefixFromMeaning('vt. 加强，增援')).toBe('加强，增援')
    expect(stripPosPrefixFromMeaning('adj.& n. 杂色的')).toBe('杂色的')
    expect(stripPosPrefixFromMeaning('侵略')).toBe('侵略')
    expect(stripPosPrefixFromMeaning('')).toBe('')
  })

  it('多词性分组释义（含分号）保持原样，交给分组解析处理', () => {
    const raw = 'n. 激怒，刺激；vt. 激怒'
    expect(stripPosPrefixFromMeaning(raw)).toBe(raw)
  })

  it('extractLeadingPos 提取行首词性并归一', () => {
    expect(extractLeadingPos('n. 激怒，刺激')).toBe('n.')
    expect(extractLeadingPos('vt. 加强，增援')).toBe('v.')
    expect(extractLeadingPos('加强，增援')).toBe('')
  })
})

describe('parseMeaningGroups / summarizeMeaning（释义摘要）', () => {
  it('解析多词性分组与义项', () => {
    expect(parseMeaningGroups('n. 激怒，刺激，挑拨；vt. 加强，增援；n. 加固材料')).toEqual([
      { pos: 'n.', senses: ['激怒', '刺激', '挑拨'] },
      { pos: 'v.', senses: ['加强', '增援'] },
      { pos: 'n.', senses: ['加固材料'] },
    ])
    expect(parseMeaningGroups('侵略')).toEqual([{ pos: '', senses: ['侵略'] }])
  })

  it('词典多义词：按卡片词性选主释义，只显示 2 个义项，其余折叠', () => {
    const meaning =
      'n. 发射，炮弹，射击，射手，投篮；vt. 装弹，使成颗粒状；adj. 杂色的，交织着的，破旧的'
    const summary = summarizeMeaning(meaning, 'n.')
    expect(summary.primary).toBe('发射；炮弹')
    expect(summary.primaryPos).toBe('n.')
    expect(summary.hasMore).toBe(true)
    expect(summary.extraCount).toBe(8)
    expect(summary.fullText).toBe(
      'n. 发射，炮弹，射击，射手，投篮\nv. 装弹，使成颗粒状\nadj. 杂色的，交织着的，破旧的',
    )
  })

  it('AI 简洁释义：无词性前缀，显示 1–2 个义项，不折叠', () => {
    expect(summarizeMeaning('侵略', 'n.')).toMatchObject({
      primary: '侵略',
      hasMore: false,
      extraCount: 0,
    })
    expect(summarizeMeaning('鲁莽的，不顾后果的', 'adj.')).toMatchObject({
      primary: '鲁莽的；不顾后果的',
      hasMore: false,
    })
    expect(summarizeMeaning('升级，加剧', 'v.')).toMatchObject({ primary: '升级；加剧', hasMore: false })
  })

  it('词性不匹配时回退到第一个分组；单组多义项也可展开', () => {
    const summary = summarizeMeaning('n. 跑，赛跑，奔跑，奔跑的路程，趋向', 'adj.')
    expect(summary.primary).toBe('跑；赛跑')
    expect(summary.hasMore).toBe(true)
    expect(summary.extraCount).toBe(3)
    // 词典里动词组为 vt./vi.，卡片词性 v. 能匹配到 v.
    const vSummary = summarizeMeaning('vt. 加强，增援；vi. 求援；n. 加固材料', 'v.')
    expect(vSummary.primary).toBe('加强；增援')
    expect(vSummary.primaryPos).toBe('v.')
  })

  it('超长主释义截断加省略号；空释义返回空摘要', () => {
    const long = summarizeMeaning(
      'n. 一个非常非常非常非常非常非常长的义项描述，第二个也很长的义项描述',
      'n.',
    )
    expect(long.primary.length).toBeLessThanOrEqual(30)
    expect(long.primary.endsWith('…')).toBe(true)
    expect(summarizeMeaning('', 'n.')).toEqual({
      primary: '',
      primaryPos: '',
      full: '',
      fullText: '',
      hasMore: false,
      extraCount: 0,
    })
  })
})
