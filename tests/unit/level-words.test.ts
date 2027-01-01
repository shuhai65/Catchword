import { describe, expect, it } from 'vitest'
import {
  LEVEL_LIST_ORDER,
  introLevelOf,
  isWithinLevel,
  knownWordsForLevel,
  levelListCounts,
} from '../../src/shared/level-words'

describe('内置考纲词表', () => {
  it('六个词表都有内容，词数在合理范围', () => {
    const counts = levelListCounts()
    for (const id of LEVEL_LIST_ORDER) {
      expect(counts[id]).toBeGreaterThan(1500)
    }
    expect(counts.junior).toBeLessThan(counts.senior)
    expect(counts.senior).toBeLessThan(counts.cet4)
  })

  it('水平按词表累加：consensus 属高中词，初中超纲、高中不超纲', () => {
    expect(isWithinLevel('consensus', 'junior')).toBe(false)
    expect(isWithinLevel('consensus', 'senior')).toBe(true)
    expect(isWithinLevel('committee', 'junior')).toBe(false)
    expect(isWithinLevel('committee', 'senior')).toBe(true)
  })

  it('考纲外词对所有水平都超纲（接近母语只挑这些词）', () => {
    for (const level of ['junior', 'cet4', 'ielts', 'native'] as const) {
      expect(isWithinLevel('exacerbate', level)).toBe(false)
      expect(isWithinLevel('disparity', level)).toBe(false)
    }
  })

  it('接近母语的已知词集合包含所有考纲词', () => {
    const all = knownWordsForLevel('native')
    expect(all.size).toBeGreaterThan(knownWordsForLevel('ielts').size - 1)
    expect(all.has('consensus')).toBe(true)
    expect(all.has('exacerbate')).toBe(false)
  })

  it('introLevelOf 返回词首次出现的考纲级别（0 初中 … 5 托福，6 考纲外）', () => {
    expect(introLevelOf('reach')).toBe(0)
    expect(introLevelOf('committee')).toBe(1)
    expect(introLevelOf('propose')).toBe(2)
    expect(introLevelOf('unanimous')).toBe(3)
    expect(introLevelOf('exacerbate')).toBe(6)
    expect(introLevelOf('REACH')).toBe(0)
  })
})
