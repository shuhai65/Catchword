import { describe, expect, it } from 'vitest'
import {
  LEVEL_WORD_LIMIT,
  extractVocabCandidates,
  getWordRank,
} from '../../src/main/services/vocab-extract'
import { isWithinLevel } from '../../src/shared/level-words'

const SENTENCE =
  'The committee reached a unanimous consensus that the proposed regulations would inevitably exacerbate existing disparities in access to healthcare.'

describe('extractVocabCandidates（引擎模式本地生词提取，按内置考纲词表判断水平）', () => {
  it('四级水平：考纲内偏难词与超纲词混合入选，原形归一、带词性与原句', () => {
    const list = extractVocabCandidates(SENTENCE, 'cet4')
    const lemmas = list.map((item) => item.lemma)
    expect(lemmas).toHaveLength(LEVEL_WORD_LIMIT.cet4)
    // 考纲外词
    expect(lemmas).toContain('exacerbate')
    expect(lemmas).toContain('disparity')
    // 考纲内但偏难的词（propose/consensus/exist 都在四级及以下考纲，但词频不高，仍会被选中）
    expect(lemmas).toContain('propose')
    expect(lemmas).toContain('consensus')
    expect(lemmas).toContain('exist')
    expect(lemmas.filter((lemma) => isWithinLevel(lemma, 'cet4')).length).toBeGreaterThan(0)
    expect(lemmas.filter((lemma) => !isWithinLevel(lemma, 'cet4')).length).toBeGreaterThan(0)
    // 高频基础词（committee / access）不应出现
    expect(lemmas).not.toContain('committee')
    expect(lemmas).not.toContain('access')
    for (const item of list) {
      expect(['n.', 'v.', 'adj.', 'adv.']).toContain(item.pos)
      expect(item.sentence).toContain('committee')
    }
    const ex = list.find((item) => item.lemma === 'exacerbate')
    expect(ex).toMatchObject({ surface: 'exacerbate', pos: 'v.' })
    const disp = list.find((item) => item.lemma === 'disparity')
    expect(disp).toMatchObject({ surface: 'disparities', pos: 'n.' })
  })

  it('水平越高，选出的词越少、越难；接近母语只留考纲外词', () => {
    const junior = extractVocabCandidates(SENTENCE, 'junior')
    const native = extractVocabCandidates(SENTENCE, 'native')
    expect(junior).toHaveLength(LEVEL_WORD_LIMIT.junior)
    expect(native).toHaveLength(LEVEL_WORD_LIMIT.native)
    // 初中水平会选到考纲内偏难的 junior 词（reach）与大量超纲词
    expect(junior.map((item) => item.lemma)).toContain('reach')
    expect(junior.map((item) => item.lemma)).toContain('exacerbate')
    // 接近母语只保留考纲外词，且不含较常见的四级/六级词
    for (const item of native) {
      expect(isWithinLevel(item.lemma, 'native')).toBe(false)
    }
    expect(native.map((item) => item.lemma)).not.toContain('consensus')
    expect(native.map((item) => item.lemma)).not.toContain('propose')
    expect(native.map((item) => item.lemma)).toContain('exacerbate')
  })

  it('动词 -ing 与名词复数按原形去重', () => {
    const text = 'She kept clinging to the habit. The disparities grew; other disparities remain.'
    const list = extractVocabCandidates(text, 'junior')
    const lemmas = list.map((item) => item.lemma)
    expect(lemmas).toContain('cling')
    expect(lemmas.filter((lemma) => lemma === 'disparity')).toHaveLength(1)
    const cling = list.find((item) => item.lemma === 'cling')
    expect(cling).toMatchObject({ surface: 'clinging', pos: 'v.' })
  })

  it('数量不超过该水平上限', () => {
    const text =
      'Ubiquitous serendipity exacerbates quintessential ephemeral phenomena. ' +
      'Obstreperous recalcitrant obfuscation proliferates inexorably. ' +
      'Perspicacious magnanimity ameliorates intransigence.'
    for (const level of ['junior', 'cet4', 'native'] as const) {
      const list = extractVocabCandidates(text, level)
      expect(list.length).toBeLessThanOrEqual(LEVEL_WORD_LIMIT[level])
      expect(list.length).toBeGreaterThan(0)
    }
  })

  it('空文本、纯中文、纯符号返回空数组', () => {
    expect(extractVocabCandidates('', 'cet4')).toEqual([])
    expect(extractVocabCandidates('这是一段中文文本', 'cet4')).toEqual([])
    expect(extractVocabCandidates('123 456 --- !!!', 'cet4')).toEqual([])
  })

  it('getWordRank：常见词排名靠前，生僻词记为未知排名', () => {
    expect(getWordRank('the')).toBeLessThan(10)
    expect(getWordRank('committee')).toBeGreaterThan(0)
    expect(getWordRank('unanimous')).toBe(20000)
  })
})
