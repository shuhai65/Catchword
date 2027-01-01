import { describe, expect, it } from 'vitest'
import { cleanTerm, normalizeLemma } from '../../src/shared/lemmatize'

describe('normalizeLemma（词形还原兜底）', () => {
  it('名词复数 → 单数（模型未还原时）', () => {
    expect(normalizeLemma('cities', 'n.', 'cities')).toBe('city')
    expect(normalizeLemma('children', 'n.', 'children')).toBe('child')
    expect(normalizeLemma('boxes', 'n.', 'boxes')).toBe('box')
  })

  it('动词时态 → 不定式（模型未还原时）', () => {
    expect(normalizeLemma('running', 'v.', 'running')).toBe('run')
    expect(normalizeLemma('went', 'v.', 'went')).toBe('go')
    expect(normalizeLemma('studies', 'v.', 'studies')).toBe('study')
    expect(normalizeLemma('clinging', 'v.', 'clinging')).toBe('cling')
    expect(normalizeLemma('clung', 'v.', 'clung')).toBe('cling')
    expect(normalizeLemma('clings', 'v.', 'clings')).toBe('cling')
  })

  it('模型给的 lemma 仍是变形时也会被还原（clinging → cling）', () => {
    expect(normalizeLemma('clinging', 'v.', 'clinging')).toBe('cling')
    expect(normalizeLemma('clung', 'v.', 'clinging')).toBe('cling')
  })

  it('模型已还原时保留原形', () => {
    expect(normalizeLemma('clinging', 'v.', 'cling')).toBe('cling')
    expect(normalizeLemma('studies', 'n.', 'study')).toBe('study')
    expect(normalizeLemma('went', 'v.', 'go')).toBe('go')
  })

  it('名词不做过度还原（data / physics 保持原样）', () => {
    expect(normalizeLemma('data', 'n.', 'data')).toBe('data')
    expect(normalizeLemma('physics', 'n.', 'physics')).toBe('physics')
    expect(normalizeLemma('news', 'n.', 'news')).toBe('news')
    expect(normalizeLemma('meeting', 'n.', 'meeting')).toBe('meeting')
  })

  it('形容词比较级/最高级 → 原级', () => {
    expect(normalizeLemma('bigger', 'adj.', 'bigger')).toBe('big')
    expect(normalizeLemma('best', 'adj.', 'best')).toBe('good')
  })

  it('短语信任模型给出的原形', () => {
    expect(normalizeLemma('took off', 'phr.', 'take off')).toBe('take off')
    expect(normalizeLemma('took off', 'phr.', 'took off')).toBe('took off')
  })

  it('未知词性保留模型 lemma', () => {
    expect(normalizeLemma('very', 'adv.', 'very')).toBe('very')
  })

  it('大小写、空白与标点被清理', () => {
    expect(normalizeLemma('  Running ', 'v.', '  Running ')).toBe('run')
    expect(cleanTerm('  Take   Off! ')).toBe('take off')
  })
})
