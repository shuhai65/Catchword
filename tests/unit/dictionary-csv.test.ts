import { describe, expect, it } from 'vitest'
import { CsvStreamParser, parseEcdictRow } from '../../src/main/services/dictionary-csv'

describe('CsvStreamParser', () => {
  it('解析普通行、CRLF 与字段内换行/转义引号', () => {
    const csv =
      'word,phonetic,definition,translation,pos,collins,oxford,tag,bnc,frq,exchange,detail,audio\r\n' +
      'hello,həˈləʊ,,"int. 你好\nn. 问候",,,,,,,,,\r\n' +
      '"say ""hi""",seɪ,"to speak","v. 说",,,,,,,,,\r\n'
    const parser = new CsvStreamParser()
    const rows = [...parser.push(csv), ...parser.end()]
    expect(rows).toHaveLength(3)
    expect(rows[1][0]).toBe('hello')
    expect(rows[1][3]).toBe('int. 你好\nn. 问候')
    expect(rows[2][0]).toBe('say "hi"')
    expect(rows[2][3]).toBe('v. 说')
  })

  it('分块推送与一次性推送结果一致（含引号跨块边界）', () => {
    const csv = 'a,b,"c ""x""\nd",e\nf,g,h,i\n'
    const whole = new CsvStreamParser()
    const wholeRows = [...whole.push(csv), ...whole.end()]
    const chunked = new CsvStreamParser()
    const chunkedRows: string[][] = []
    for (let i = 0; i < csv.length; i += 2) {
      chunkedRows.push(...chunked.push(csv.slice(i, i + 2)))
    }
    chunkedRows.push(...chunked.end())
    expect(chunkedRows).toEqual(wholeRows)
    expect(chunkedRows).toHaveLength(2)
  })

  it('parseEcdictRow 只保留 word/phonetic/translation/tag，跳过表头与空行', () => {
    const header = ['word', 'phonetic', 'definition', 'translation', 'pos', 'collins', 'oxford', 'tag']
    expect(parseEcdictRow(header)).toBeNull()
    const row = ['Hello', 'həˈləʊ', '', 'int. 你好', '', '', '', 'zk gk']
    expect(parseEcdictRow(row)).toEqual({
      word: 'hello',
      phonetic: 'həˈləʊ',
      translation: 'int. 你好',
      tag: 'zk gk',
    })
    expect(parseEcdictRow(['only', 'two'])).toBeNull()
    expect(parseEcdictRow(['empty', '', '', '', '', '', '', ''])).toBeNull()
  })
})
