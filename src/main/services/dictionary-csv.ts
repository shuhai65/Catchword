/** 流式 CSV 解析器（支持带引号字段、字段内换行、转义双引号、CRLF），用于解析 ECDICT 的 ecdict.csv */
export class CsvStreamParser {
  private field = ''
  private row: string[] = []
  private inQuotes = false
  private quotePending = false

  /** 送入一段文本，返回其中已经完整的行 */
  push(chunk: string): string[][] {
    const rows: string[][] = []
    let i = 0
    const n = chunk.length
    while (i < n) {
      if (this.quotePending) {
        this.quotePending = false
        if (chunk[i] === '"') {
          this.field += '"'
          i += 1
          continue
        }
        this.inQuotes = false
      }
      const ch = chunk[i]
      if (this.inQuotes) {
        if (ch === '"') {
          if (i + 1 < n) {
            if (chunk[i + 1] === '"') {
              this.field += '"'
              i += 2
              continue
            }
            this.inQuotes = false
            i += 1
            continue
          }
          this.quotePending = true
          i += 1
          continue
        }
        this.field += ch
        i += 1
        continue
      }
      if (ch === '"') {
        this.inQuotes = true
        i += 1
        continue
      }
      if (ch === ',') {
        this.row.push(this.field)
        this.field = ''
        i += 1
        continue
      }
      if (ch === '\n') {
        this.row.push(this.field)
        this.field = ''
        rows.push(this.row)
        this.row = []
        i += 1
        continue
      }
      if (ch === '\r') {
        i += 1
        continue
      }
      this.field += ch
      i += 1
    }
    return rows
  }

  /** 结束解析，返回最后未以换行结尾的一行 */
  end(): string[][] {
    const rows: string[][] = []
    if (this.field !== '' || this.row.length > 0) {
      this.row.push(this.field)
      this.field = ''
      rows.push(this.row)
      this.row = []
    }
    return rows
  }
}

export interface EcdictRow {
  word: string
  phonetic: string
  translation: string
  tag: string
}

/**
 * 解析 ECDICT CSV 行：列顺序 word,phonetic,definition,translation,pos,collins,oxford,tag,bnc,frq,exchange,detail,audio
 * 只保留 word / phonetic / translation / tag；跳过表头与无词条名的行
 */
export function parseEcdictRow(row: string[]): EcdictRow | null {
  if (row.length < 8) return null
  const word = row[0].trim().toLowerCase()
  if (word === '' || word === 'word') return null
  const translation = row[3].trim()
  const phonetic = row[1].trim()
  if (translation === '' && phonetic === '') return null
  return { word, phonetic, translation, tag: row[7].trim() }
}
