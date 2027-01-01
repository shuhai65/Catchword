import { describe, expect, it } from 'vitest'
import {
  normalizeLineText,
  reconstructLayout,
  type OcrLine,
} from '../../src/main/services/layout-service'

function line(text: string, x: number, y: number, w: number, h = 20): OcrLine {
  return { text, box: { x, y, w, h } }
}

describe('reconstructLayout（版面还原）', () => {
  it('单行文本原样输出', () => {
    const result = reconstructLayout([line('Hello world', 0, 0, 200)])
    expect(result.text).toBe('Hello world')
    expect(result.paragraphs).toEqual(['Hello world'])
  })

  it('空输入返回空结果', () => {
    expect(reconstructLayout([])).toEqual({ text: '', paragraphs: [] })
  })

  it('同段多行按行保留换行，不产生空段', () => {
    const result = reconstructLayout([
      line('The quick brown fox', 0, 0, 300),
      line('jumps over the lazy dog.', 0, 28, 320),
      line('It keeps running.', 0, 56, 200),
    ])
    expect(result.paragraphs).toHaveLength(1)
    expect(result.text).toBe('The quick brown fox\njumps over the lazy dog.\nIt keeps running.')
  })

  it('行距大于 1.6 倍行高时另起一段', () => {
    const result = reconstructLayout([
      line('First paragraph line one.', 0, 0, 300),
      line('First paragraph line two.', 0, 28, 300),
      line('Second paragraph starts here.', 0, 120, 320),
    ])
    expect(result.paragraphs).toEqual([
      'First paragraph line one.\nFirst paragraph line two.',
      'Second paragraph starts here.',
    ])
    expect(result.text).toContain('\n\n')
  })

  it('过滤噪声：过矮、空文本、纯符号行被丢弃', () => {
    const result = reconstructLayout([
      line('Real text line.', 0, 0, 200),
      line('x', 0, 30, 40, 4),
      line('', 0, 60, 100),
      line('--- ===', 0, 90, 100),
      line('Another real line.', 0, 28, 200),
    ])
    expect(result.text).toBe('Real text line.\nAnother real line.')
  })

  it('行尾连字符 + 下行小写开头 → 合并断词', () => {
    const result = reconstructLayout([
      line('This is an exam-', 0, 0, 240),
      line('ple of line breaking.', 0, 28, 280),
    ])
    expect(result.text).toBe('This is an example of line breaking.')
  })

  it('同一视觉行被切成多个框时合并为一行', () => {
    const result = reconstructLayout([
      line('world', 100, 0, 80),
      line('Hello', 0, 2, 84),
    ])
    expect(result.paragraphs).toHaveLength(1)
    expect(result.text).toBe('Hello world')
  })

  it('输入行乱序时按 y 坐标重新排序', () => {
    const result = reconstructLayout([
      line('Third line.', 0, 56, 200),
      line('First line.', 0, 0, 200),
      line('Second line.', 0, 28, 200),
    ])
    expect(result.text).toBe('First line.\nSecond line.\nThird line.')
  })

  it('中文行去掉字间多余空格', () => {
    expect(normalizeLineText('上 角 与 选 区 ， 覆 盖 在 刚 框 选 的 位 置')).toBe(
      '上角与选区，覆盖在刚框选的位置',
    )
    const result = reconstructLayout([line('全 部 通 过 测 试 。', 0, 0, 200)])
    expect(result.text).toBe('全部通过测试。')
  })
})

describe('reconstructLayout 版面增强（T-405：多栏 / 表格 / 竖排）', () => {
  it('双栏：先左栏后右栏，各栏内部按行还原', () => {
    const result = reconstructLayout([
      line('Left column line one.', 0, 0, 180),
      line('Left column line two.', 0, 28, 180),
      line('Right column line one.', 300, 0, 180),
      line('Right column line two.', 300, 28, 180),
    ])
    expect(result.paragraphs).toEqual([
      'Left column line one.\nLeft column line two.',
      'Right column line one.\nRight column line two.',
    ])
    expect(result.text).toBe(
      'Left column line one.\nLeft column line two.\n\nRight column line one.\nRight column line two.',
    )
  })

  it('双栏带通栏标题：标题在最前，随后左栏、右栏', () => {
    const result = reconstructLayout([
      line('Two Column Article Title', 0, -40, 480),
      line('Left column line one.', 0, 0, 180),
      line('Left column line two.', 0, 28, 180),
      line('Right column line one.', 300, 0, 180),
      line('Right column line two.', 300, 28, 180),
    ])
    expect(result.paragraphs).toEqual([
      'Two Column Article Title',
      'Left column line one.\nLeft column line two.',
      'Right column line one.\nRight column line two.',
    ])
  })

  it('三栏：按左→中→右顺序输出', () => {
    const result = reconstructLayout([
      line('Col one a', 0, 0, 100),
      line('Col one b', 0, 28, 100),
      line('Col two a', 150, 0, 100),
      line('Col two b', 150, 28, 100),
      line('Col three a', 300, 0, 100),
      line('Col three b', 300, 28, 100),
    ])
    expect(result.paragraphs).toEqual([
      'Col one a\nCol one b',
      'Col two a\nCol two b',
      'Col three a\nCol three b',
    ])
  })

  it('单栏短句不会误判为多栏', () => {
    const result = reconstructLayout([
      line('A short line.', 0, 0, 200),
      line('Another longer line here.', 0, 28, 400),
      line('Short.', 0, 56, 100),
      line('Final line spans full width of the paragraph.', 0, 84, 480),
    ])
    expect(result.paragraphs).toHaveLength(1)
    expect(result.text).toBe(
      'A short line.\nAnother longer line here.\nShort.\nFinal line spans full width of the paragraph.',
    )
  })

  it('表格：按列对齐的多行用 " | " 分隔单元格，并独立成段', () => {
    const result = reconstructLayout([
      line('Name', 0, 0, 60),
      line('Age', 160, 0, 40),
      line('City', 300, 0, 50),
      line('Alice', 0, 28, 60),
      line('30', 160, 28, 30),
      line('Beijing', 300, 28, 70),
      line('Bob', 0, 56, 40),
      line('25', 160, 56, 30),
      line('Shanghai', 300, 56, 80),
      line('Note: numbers are approximate.', 0, 140, 300),
    ])
    expect(result.paragraphs).toEqual([
      'Name | Age | City\nAlice | 30 | Beijing\nBob | 25 | Shanghai',
      'Note: numbers are approximate.',
    ])
  })

  it('只有一行多单元格（间距大但无对齐行）不按表格处理', () => {
    const result = reconstructLayout([line('Hello', 0, 0, 60), line('world', 200, 0, 60)])
    expect(result.text).toBe('Hello world')
  })

  it('竖排（系统 OCR 逐字输出）：按列从右到左、列内从上到下', () => {
    const result = reconstructLayout([
      line('春', 100, 0, 20, 20),
      line('眠', 100, 22, 20, 20),
      line('不', 100, 44, 20, 20),
      line('觉', 100, 66, 20, 20),
      line('晓', 100, 88, 20, 20),
      line('处', 70, 0, 20, 20),
      line('处', 70, 22, 20, 20),
      line('闻', 70, 44, 20, 20),
      line('啼', 70, 66, 20, 20),
      line('鸟', 70, 88, 20, 20),
    ])
    expect(result.paragraphs).toEqual(['春眠不觉晓\n处处闻啼鸟'])
  })

  it('竖排（高窄竖排行框）：同样按列右到左还原', () => {
    const result = reconstructLayout([
      { text: '春眠不觉晓', box: { x: 100, y: 0, w: 20, h: 100 } },
      { text: '处处闻啼鸟', box: { x: 70, y: 0, w: 20, h: 100 } },
    ])
    expect(result.paragraphs).toEqual(['春眠不觉晓\n处处闻啼鸟'])
  })

  it('竖排列间距过大时另起一段', () => {
    const result = reconstructLayout([
      line('右', 200, 0, 20, 20),
      line('列', 200, 22, 20, 20),
      line('左', 60, 0, 20, 20),
      line('列', 60, 22, 20, 20),
    ])
    expect(result.paragraphs).toEqual(['右列', '左列'])
  })

  it('横排中文不会被误判为竖排', () => {
    const result = reconstructLayout([
      line('第一行横排中文', 0, 0, 160, 20),
      line('第二行横排中文', 0, 28, 160, 20),
    ])
    expect(result.paragraphs).toEqual(['第一行横排中文\n第二行横排中文'])
  })
})
