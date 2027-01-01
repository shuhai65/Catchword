import { describe, expect, it } from 'vitest'
import { isTranslatableSelectionText } from '../../src/shared/selection-text'

describe('isTranslatableSelectionText（划词过滤）', () => {
  it('英文单词、短语、句子都触发', () => {
    expect(isTranslatableSelectionText('cling')).toBe(true)
    expect(isTranslatableSelectionText('The quick brown fox jumps over the lazy dog.')).toBe(true)
    expect(isTranslatableSelectionText('  take off  ')).toBe(true)
  })

  it('空文本、超长文本不触发', () => {
    expect(isTranslatableSelectionText('')).toBe(false)
    expect(isTranslatableSelectionText('   ')).toBe(false)
    expect(isTranslatableSelectionText('a'.repeat(4001))).toBe(false)
  })

  it('纯中文、纯数字、纯符号不触发', () => {
    expect(isTranslatableSelectionText('这是一段中文')).toBe(false)
    expect(isTranslatableSelectionText('1234567890')).toBe(false)
    expect(isTranslatableSelectionText('--- *** ---')).toBe(false)
  })

  it('中英混排含英文时触发', () => {
    expect(isTranslatableSelectionText('把 consensus 这个词记下来')).toBe(true)
  })
})
