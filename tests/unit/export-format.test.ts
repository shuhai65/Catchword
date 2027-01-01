import { mkdirSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { removeOrphanPngs } from '../../src/main/services/paths'
import {
  buildAnkiTxt,
  buildNotesCsv,
  csvEscape,
  exportFilename,
} from '../../src/shared/export-format'

describe('export-format（笔记 CSV / 生词 Anki）', () => {
  it('csvEscape：含逗号、引号、换行时加引号并转义双引号', () => {
    expect(csvEscape('plain')).toBe('plain')
    expect(csvEscape('a,b')).toBe('"a,b"')
    expect(csvEscape('say "hi"')).toBe('"say ""hi"""')
    expect(csvEscape('line1\nline2')).toBe('"line1\nline2"')
  })

  it('buildNotesCsv：UTF-8 BOM、表头、来源中文标签、关键词拼接、字段转义', () => {
    const csv = buildNotesCsv([
      {
        createdAt: '2026-12-27T03:04:05.000Z',
        source: 'screenshot',
        originalText: 'Hello, "world"',
        translatedText: '你好，世界',
        screenshotPath: '/path/a.png',
        words: [
          { lemma: 'hello', meaning: '你好' },
          { lemma: 'world', meaning: '世界' },
        ],
      },
    ])
    expect(csv.startsWith('\uFEFF')).toBe(true)
    const lines = csv.slice(1).trimEnd().split('\r\n')
    expect(lines).toHaveLength(2)
    expect(lines[0]).toBe('时间,来源,原文,译文,关键词,截图路径')
    expect(lines[1]).toContain('截屏')
    expect(lines[1]).toContain('"Hello, ""world"""')
    expect(lines[1]).toContain('hello: 你好; world: 世界')
    expect(lines[1]).toContain('/path/a.png')
    // 时间格式化为本地 YYYY-MM-DD HH:mm:ss
    expect(lines[1]).toMatch(/^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2},/)
  })

  it('buildAnkiTxt：制表符分隔，正反面格式与音标斜杠，清理换行/制表符', () => {
    const txt = buildAnkiTxt([
      {
        word: 'provocation',
        lemma: 'provocation',
        phonetic: 'ˌprɒvəˈkeɪʃn',
        pos: 'n.',
        meaningZh: '激怒，刺激',
        example: 'They\nprovoked us.',
      },
      {
        word: 'quick',
        lemma: 'quick',
        phonetic: '/kwɪk/',
        pos: '',
        meaningZh: '快的',
        example: '',
      },
    ])
    const lines = txt.trimEnd().split('\r\n')
    expect(lines).toHaveLength(2)
    expect(lines[0]).toBe(
      'provocation /ˌprɒvəˈkeɪʃn/\tn. 激怒，刺激<br>They provoked us.',
    )
    expect(lines[1]).toBe('quick /kwɪk/\t快的')
  })

  it('exportFilename：按格式与日期生成文件名', () => {
    const now = new Date(2026, 11, 27, 9, 5)
    expect(exportFilename('csv', now)).toBe('Catchword-笔记-20261227-0905.csv')
    expect(exportFilename('anki', now)).toBe('Catchword-生词-20261227-0905.txt')
  })
})

describe('removeOrphanPngs（清理孤儿截图）', () => {
  const dirs: string[] = []
  afterEach(() => {
    while (dirs.length > 0) {
      const dir = dirs.pop()
      if (dir) rmSync(dir, { recursive: true, force: true })
    }
  })

  it('只删除未被引用的 .png（递归子目录），保留被引用的与非 png 文件', () => {
    const root = mkdtempSync(join(tmpdir(), 'catchword-clean-'))
    dirs.push(root)
    const sub = join(root, '2026-12')
    mkdirSync(sub, { recursive: true })
    const keep = join(sub, 'keep.png')
    const orphan1 = join(sub, 'orphan1.png')
    const orphan2 = join(root, 'orphan2.png')
    const other = join(root, 'note.txt')
    for (const file of [keep, orphan1, orphan2, other]) writeFileSync(file, 'x')

    const removed = removeOrphanPngs(root, new Set([resolve(keep)]))
    expect(removed).toBe(2)
    expect(readdirSync(sub)).toEqual(['keep.png'])
    expect(readdirSync(root).sort()).toEqual(['2026-12', 'note.txt'])
  })
})
