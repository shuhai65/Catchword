import type { EnglishLevel } from './types'

export interface LevelOption {
  value: EnglishLevel
  label: string
  /** 给模型与用户看的参考词汇量 */
  vocabHint: string
}

/** 英语水平选项：按国内用户熟悉的考试体系命名（见 docs/01-product.md §4.7） */
export const ENGLISH_LEVELS: LevelOption[] = [
  { value: 'junior', label: '初中', vocabHint: '约 1600 词' },
  { value: 'senior', label: '高中', vocabHint: '约 3500 词' },
  { value: 'cet4', label: '大学四级', vocabHint: '约 4500 词' },
  { value: 'cet6', label: '大学六级', vocabHint: '约 5500 词' },
  { value: 'postgrad', label: '考研', vocabHint: '约 5500 词' },
  { value: 'ielts', label: '雅思 / 托福', vocabHint: '约 8000 词' },
  { value: 'native', label: '接近母语', vocabHint: '15000 词以上' },
]

export const DEFAULT_LEVEL: EnglishLevel = 'cet4'

/** 旧版 CEFR 取值 → 新选项（兼容已保存的 config.json） */
export const LEGACY_LEVEL_MAP: Record<string, EnglishLevel> = {
  A2: 'junior',
  B1: 'cet4',
  B2: 'cet6',
  C1: 'ielts',
  C2: 'native',
}

export function getLevelOption(level: EnglishLevel): LevelOption {
  return ENGLISH_LEVELS.find((item) => item.value === level) ?? ENGLISH_LEVELS[2]
}

/** 把配置里的水平值归一成合法选项：未知值回退默认，旧 CEFR 值自动映射 */
export function normalizeLevel(value: unknown): EnglishLevel {
  if (typeof value === 'string') {
    if (ENGLISH_LEVELS.some((item) => item.value === value)) return value as EnglishLevel
    if (value in LEGACY_LEVEL_MAP) return LEGACY_LEVEL_MAP[value]
  }
  return DEFAULT_LEVEL
}
