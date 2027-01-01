import { z } from 'zod'

export const RectSchema = z.object({
  x: z.number().finite(),
  y: z.number().finite(),
  w: z.number().finite().min(0),
  h: z.number().finite().min(0),
})

export const CaptureSelectionSchema = z.object({
  displayId: z.number().int(),
  rect: RectSchema,
})

const HttpUrlSchema = z
  .string()
  .trim()
  .min(1)
  .max(300)
  .regex(/^https?:\/\/\S+$/i, 'baseUrl 需以 http:// 或 https:// 开头')

export const EnglishLevelSchema = z.enum([
  'junior',
  'senior',
  'cet4',
  'cet6',
  'postgrad',
  'ielts',
  'native',
])

export const TranslateProviderSchema = z.enum(['ai', 'deepl', 'google'])

export const OcrEngineSchema = z.enum(['auto', 'system', 'ppocr'])

export const SettingsPatchSchema = z.object({
  hotkey: z.string().trim().min(1).max(60).optional(),
  englishLevel: EnglishLevelSchema.optional(),
  selectionTranslate: z.boolean().optional(),
  ocrEngine: OcrEngineSchema.optional(),
  saveScreenshot: z.boolean().optional(),
  closeToTray: z.boolean().optional(),
  provider: TranslateProviderSchema.optional(),
  llmPreset: z.string().trim().min(1).max(40).optional(),
  llm: z
    .object({
      baseUrl: HttpUrlSchema.optional(),
      model: z.string().trim().min(1).max(100).optional(),
      apiKey: z.string().trim().min(1).max(200).optional(),
    })
    .optional(),
  engines: z
    .object({
      deepl: z.object({ apiKey: z.string().trim().min(1).max(200).optional() }).optional(),
      google: z.object({ apiKey: z.string().trim().min(1).max(200).optional() }).optional(),
    })
    .optional(),
  podcast: z
    .object({
      autoRefreshHours: z.number().int().min(0).max(168).optional(),
      defaultSpeed: z.number().min(0.75).max(2.5).optional(),
      autoNext: z.boolean().optional(),
      autoExtend: z.boolean().optional(),
      subtitleDisplay: z.enum(['original', 'translated', 'bilingual']).optional(),
      translationMode: z.enum(['full', 'keyword']).optional(),
      keywordLevel: EnglishLevelSchema.optional(),
      asrModel: z.string().max(20).optional(),
      refreshOnStart: z.boolean().optional(),
      downloadDir: z.string().trim().max(500).optional(),
      cloudAsrModel: z.string().trim().max(100).optional(),
      cloudAsrProvider: z.enum(['follow', 'openai', 'groq', 'siliconflow', 'custom']).optional(),
      cloudAsrBaseUrl: z.string().trim().max(500).optional(),
      cloudAsrApiKey: z.string().trim().max(200).optional(),
    })
    .optional(),
  review: z
    .object({
      newPerDay: z.number().int().min(0).max(100).optional(),
    })
    .optional(),
  update: z
    .object({
      autoCheck: z.boolean().optional(),
    })
    .optional(),
})

export const ReviewGradeSchema = z.object({
  wordId: z.number().int().min(1),
  rating: z.enum(['again', 'hard', 'good', 'easy']),
})

export const ReviewUndoSchema = z.object({
  wordId: z.number().int().min(1),
})

export const FilePathSchema = z.string().min(1).max(500)

export const SourceTypeSchema = z.enum(['screenshot', 'input', 'clipboard'])

export const TranslateRequestSchema = z.object({
  text: z.string().trim().min(1, '请输入要翻译的文本').max(4000, '文本过长（最多 4000 字符）'),
  source: SourceTypeSchema,
  ocrText: z.string().max(8000).optional(),
  screenshotPath: z.string().max(500).optional(),
})

export const WordItemSchema = z.object({
  surface: z.string().trim().min(1).max(60),
  lemma: z.string().trim().min(1).max(60),
  phonetic: z.string().max(80),
  pos: z.string().max(16),
  meaning: z.string().trim().min(1).max(120),
  example: z.string().max(200),
  keyRank: z.number().int().min(0),
})

export const NoteDraftSchema = z.object({
  source: SourceTypeSchema,
  originalText: z.string().trim().min(1).max(8000),
  ocrText: z.string().max(8000).optional(),
  correctedText: z.string().trim().min(1).max(8000),
  translatedText: z.string().trim().min(1).max(8000),
  screenshotPath: z.string().max(500).optional(),
  model: z.string().max(100).optional(),
  elapsedMs: z.number().int().min(0).optional(),
  words: z.array(WordItemSchema).max(30),
  addToWordbook: z.boolean().optional(),
})

export const WordsAddSchema = z.object({
  words: z.array(WordItemSchema).min(1, '请至少选择一个生词').max(30),
})

export const ExportRunSchema = z.object({
  format: z.enum(['csv', 'anki']),
})

export const DictLookupSchema = z.object({
  word: z.string().trim().min(1).max(60),
})

export const NoteListSchema = z.object({
  query: z.string().trim().max(200).optional(),
  limit: z.number().int().min(1).max(200).default(50),
  offset: z.number().int().min(0).default(0),
})

export const IdSchema = z.object({ id: z.number().int().min(1) })

export const IdsSchema = z.object({
  ids: z.array(z.number().int().min(1)).min(1, '请至少选择一项').max(500),
})

export const WordListSchema = z.object({
  query: z.string().trim().max(200).optional(),
  limit: z.number().int().min(1).max(500).default(100),
  offset: z.number().int().min(0).default(0),
})

/** 大模型输出（见 docs/04-contracts.md §4.3） */
export const LlmWordSchema = z.object({
  surface: z.string().trim().min(1).max(60),
  lemma: z.string().trim().min(1).max(60),
  phonetic: z.string().trim().max(80).default(''),
  pos: z.string().trim().max(16).default(''),
  meaning: z.string().trim().min(1).max(60),
  example: z.string().trim().max(200).default(''),
})

export const LlmResultSchema = z.object({
  detected_lang: z.string().trim().default('en'),
  corrected: z.string().trim().min(1),
  translation: z.string().trim().min(1),
  words: z.array(LlmWordSchema).max(20).default([]),
})
