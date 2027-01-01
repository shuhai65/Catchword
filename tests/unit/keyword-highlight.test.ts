import { describe, expect, it } from 'vitest'
import { splitByKeywords } from '../../src/shared/keyword-highlight'

const words = [
  { surface: 'aggression', lemma: 'aggression' },
  { surface: 'neighbourhood', lemma: 'neighbourhood' },
  { surface: 'condemned', lemma: 'condemn' },
  { surface: 'take off', lemma: 'take off' },
]

function markedKeys(text: string, list = words): string[] {
  return splitByKeywords(text, list)
    .filter((segment) => segment.key !== null)
    .map((segment) => `${segment.text}=${segment.key}`)
}

describe('splitByKeywords（原文关键词标注）', () => {
  it('空文本或无关键词时原样返回', () => {
    expect(splitByKeywords('', words)).toEqual([{ text: '', key: null }])
    expect(splitByKeywords('hello world', [])).toEqual([{ text: 'hello world', key: null }])
  })

  it('命中关键词并切分前后片段，拼回等于原文', () => {
    const text = 'They condemned the aggression.'
    const segments = splitByKeywords(text, words)
    expect(segments.map((segment) => segment.text).join('')).toBe(text)
    expect(markedKeys(text)).toEqual(['condemned=condemn', 'aggression=aggression'])
  })

  it('忽略大小写，且整词匹配不误伤词内片段', () => {
    const text = 'Aggression is not progressive; act now.'
    expect(markedKeys(text)).toEqual(['Aggression=aggression'])
    expect(markedKeys('The neighbourhoods are quiet.')).toEqual([])
  })

  it('原形也能在文中命中（surface 是变形时）', () => {
    expect(markedKeys('We condemn the act.', words)).toEqual(['condemn=condemn'])
  })

  it('短语优先于其中的单词，并允许跨空白匹配', () => {
    const list = [
      { surface: 'take', lemma: 'take' },
      { surface: 'take off', lemma: 'take off' },
    ]
    expect(markedKeys('Planes take off at noon.', list)).toEqual(['take off=take off'])
    expect(markedKeys('Planes take\noff at noon.', list)).toEqual(['take\noff=take off'])
  })

  it('关键词含正则特殊字符时按字面匹配', () => {
    const list = [{ surface: 'c++', lemma: 'c++' }]
    expect(markedKeys('I write c++ and c.', list)).toEqual(['c++=c++'])
    expect(markedKeys('I write cxx today.', list)).toEqual([])
  })

  it('不修改输入数组且重复词只命中一次', () => {
    const list = [
      { surface: 'Aggression', lemma: 'aggression' },
      { surface: 'aggression', lemma: 'aggression' },
    ]
    expect(markedKeys('Aggression and aggression.', list)).toEqual([
      'Aggression=aggression',
      'aggression=aggression',
    ])
    expect(list).toHaveLength(2)
  })
})
