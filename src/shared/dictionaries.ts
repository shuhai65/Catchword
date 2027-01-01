/**
 * 可下载的开源词典目录（见 docs/04-contracts.md §9 / docs/01-product.md §4.9）。
 * 目前只收录开源许可明确、可直接下载的数据源；下载后由 dictionary-service 转为本地 SQLite。
 */
export interface DictionaryCatalogItem {
  id: string
  name: string
  description: string
  license: string
  homepage: string
  url: string
  approxSizeMb: number
  /** 解析格式：目前仅 ecdict-csv（列：word,phonetic,definition,translation,pos,collins,oxford,tag,bnc,frq,exchange,detail,audio） */
  format: 'ecdict-csv'
}

export const DICTIONARIES: DictionaryCatalogItem[] = [
  {
    id: 'ecdict',
    name: 'ECDICT 英汉词典',
    description:
      '开源英汉词典（约 77 万词条）：音标、中文释义、考试标签（中考/高考/四六级/考研/托福/雅思）与词频。安装后，引擎模式的生词可直接查本地词典得到音标与释义，不必再请求引擎；AI 模式缺失的音标也会用词典补齐。',
    license: 'MIT',
    homepage: 'https://github.com/skywind3000/ECDICT',
    url: 'https://raw.githubusercontent.com/skywind3000/ECDICT/master/ecdict.csv',
    approxSizeMb: 63,
    format: 'ecdict-csv',
  },
]

export function findDictionary(id: string): DictionaryCatalogItem | null {
  return DICTIONARIES.find((item) => item.id === id) ?? null
}
