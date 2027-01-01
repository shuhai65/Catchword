import type { CloudAsrProviderId } from './podcast/cloud-asr'
import type { ReviewRating, ReviewState } from './review'
import type { UpdateSettings } from './update'
import type { PodcastTranslationMode, SubtitleDisplay } from './podcast/types'

export type { UpdateSettings }

export type SourceType = 'screenshot' | 'input' | 'clipboard'

/** 自评英语水平（考试体系选项，见 shared/levels.ts），决定生词数量与难度 */
export type EnglishLevel = 'junior' | 'senior' | 'cet4' | 'cet6' | 'postgrad' | 'ielts' | 'native'

/** 生词数量安全上限：数量由模型按水平决定，代码只防失控 */
export const MAX_WORDS = 12

export type Lang = 'en' | 'zh' | 'unknown'

export interface Rect {
  x: number
  y: number
  w: number
  h: number
}

export interface CaptureSelection {
  displayId: number
  /** DIP，相对该显示器 bounds 左上角 */
  rect: Rect
}

export interface AppInfo {
  version: string
  hotkey: string
  hotkeyRegistered: boolean
  ocrLangs: string[]
}

export interface WordItem {
  surface: string
  lemma: string
  phonetic: string
  pos: string
  meaning: string
  example: string
  keyRank: number
}

export interface TranslateRequest {
  text: string
  source: SourceType
  ocrText?: string
  screenshotPath?: string
}

export interface TranslateResult {
  requestId: string
  source: SourceType
  original: string
  corrected: string
  translation: string
  detectedLang: Lang
  words: WordItem[]
  model: string
  elapsedMs: number
  warnings: string[]
}

export interface NoteDraft {
  source: SourceType
  originalText: string
  ocrText?: string
  correctedText: string
  translatedText: string
  screenshotPath?: string
  model?: string
  elapsedMs?: number
  words: WordItem[]
  /** 是否把 words 同步进生词本（默认 true；生词已单独保存过时传 false，只记录笔记关键词快照） */
  addToWordbook?: boolean
}

export interface NoteSummary {
  id: number
  source: SourceType
  originalText: string
  translatedText: string
  wordCount: number
  createdAt: string
}

export interface NoteDetail {
  id: number
  source: SourceType
  sourceLang: string
  targetLang: string
  originalText: string
  ocrText: string | null
  correctedText: string
  translatedText: string
  screenshotPath: string | null
  model: string | null
  elapsedMs: number | null
  createdAt: string
  words: WordItem[]
}

export interface WordRecord {
  id: number
  lemma: string
  word: string
  phonetic: string
  pos: string
  meaningZh: string
  /** 最近一次笔记里的例句（可能为空） */
  example: string
  lookups: number
  lastSeenAt: string
  /** 来源：出现在笔记关键词里 */
  hasNote: boolean
  /** 来源：出现在播客生词里 */
  hasPodcast: boolean
  /** 播客来源的最近例句（可点回原集时间点） */
  podcastExample: {
    episodeId: string
    episodeTitle: string
    example: string
    startMs: number
  } | null
  /** 单词卡片复习状态（M10） */
  review: WordReviewSummary
}

export type WordReviewState = 'new' | 'due' | 'scheduled' | 'mastered'

export interface WordReviewSummary {
  dueAt: string | null
  intervalDays: number
  reps: number
  state: WordReviewState
}

/** 单词卡片复习（M10，见 docs/04-contracts.md §11） */
export interface ReviewCard {
  word: WordRecord
  /** null = 新词（尚未复习过） */
  state: ReviewState | null
}

export interface ReviewOverview {
  totalWords: number
  dueCount: number
  newCount: number
  newAvailable: number
  newPerDay: number
  /** 今日已学新词数（0–newPerDay） */
  newLearnedToday: number
  reviewedToday: number
  masteredCount: number
  nextDueAt: string | null
  /** 连续复习天数（今天未复习时从昨天往前算） */
  streakDays: number
  /** 近 7 个本地自然日的复习量（从早到晚，最后一项为今天） */
  last7Days: Array<{ date: string; count: number }>
}

export interface ReviewQueue {
  cards: ReviewCard[]
  overview: ReviewOverview
}

export interface ReviewGradeResult {
  state: ReviewState
  overview: ReviewOverview
  requeue: boolean
}

export interface ReviewUndoResult {
  /** 恢复后的状态；null 表示回到未复习的新词 */
  state: ReviewState | null
  overview: ReviewOverview
}

export interface ReviewGradeRequest {
  wordId: number
  rating: ReviewRating
}

/** 单词卡片复习设置（config.json 的 review 分区） */
export interface ReviewSettings {
  /** 每日新词上限（0–100，默认 20） */
  newPerDay: number
}

/** 导出格式：笔记 CSV / 生词 Anki txt */
export type ExportFormat = 'csv' | 'anki'

/** 翻译方式：AI 大模型 或 传统翻译引擎（DeepL / Google） */
export type TranslateProvider = 'ai' | 'deepl' | 'google'

export interface LlmSettingsView {
  /** 当前服务商预设 id（'deepseek' / 'siliconflow' / 'modelscope' / 'ollama' / 'zhipu' / 'cerebras' / 'custom'） */
  presetId: string
  baseUrl: string
  model: string
  hasApiKey: boolean
  apiKeyMask: string
  /** 各服务商各自保存的配置（Key 独立，切换服务商时一起切换） */
  profiles: Record<string, LlmProfileView>
}

export interface LlmProfileView {
  baseUrl: string
  model: string
  hasApiKey: boolean
  apiKeyMask: string
}

export interface EngineKeyView {
  hasApiKey: boolean
  apiKeyMask: string
}

export interface EnginesSettingsView {
  deepl: EngineKeyView
  google: EngineKeyView
}

/** 设置视图（返回给渲染层，永不包含明文 API Key） */
/** OCR 引擎：auto 自动择优（先系统 OCR，差时用 PP-OCR 重识别）/ system Windows 系统 OCR / ppocr 内置 PP-OCR 端侧引擎 */
export type OcrEngine = 'auto' | 'system' | 'ppocr'

export interface OcrBox {
  x: number
  y: number
  w: number
  h: number
}

export interface OcrWord {
  text: string
  box: OcrBox
}

export interface OcrLine {
  text: string
  box: OcrBox
  words?: OcrWord[]
  /** 识别置信度 0–1（PP-OCR 提供；Windows 系统 OCR 不返回置信度） */
  confidence?: number
}

/** 播客模块设置（config.json 的 podcast 分区，见 docs/03-data-model.md §7） */
export interface PodcastSettings {
  /** 自动刷新间隔（小时），0 = 不自动刷新 */
  autoRefreshHours: number
  /** 默认播放倍速（0.75–2.5） */
  defaultSpeed: number
  /** 播完自动下一集 */
  autoNext: boolean
  /** 段尾自动续段 */
  autoExtend: boolean
  /** 字幕显示：原文 / 译文 / 双语 */
  subtitleDisplay: SubtitleDisplay
  /** 翻译模式：完整翻译 / 关键词 */
  translationMode: PodcastTranslationMode
  /** 关键词模式的词汇水平（默认跟随 englishLevel） */
  keywordLevel: EnglishLevel
  /** 本机 ASR 模型：'' 未下载 / tiny / base / small（M9） */
  asrModel: string
  /** 启动时刷新订阅 */
  refreshOnStart: boolean
  /** 离线下载目录（绝对路径）；空串 = 默认 %APPDATA%\catchword\downloads */
  downloadDir: string
  /** 云端 AI 字幕转写模型名（/audio/transcriptions，默认 whisper-1） */
  cloudAsrModel: string
  /** 云端语音转写服务商：follow 跟随当前 AI 服务商 / openai / groq / siliconflow / custom */
  cloudAsrProvider: CloudAsrProviderId
  /** 云端语音转写 Base URL（非 follow 时使用；选预设自动填入，custom 可改） */
  cloudAsrBaseUrl: string
}

/** 设置视图里的播客分区：额外带上云端转写 API Key 的掩码状态（明文/密文都不下发给渲染层） */
export interface PodcastSettingsView extends PodcastSettings {
  cloudAsrHasApiKey: boolean
  cloudAsrApiKeyMask: string
  /** 已保存过 API Key 的云端转写服务商 id（设置页芯片显示小圆点） */
  cloudAsrKeyedProviders: string[]
}

export interface Settings {
  hotkey: string
  englishLevel: EnglishLevel
  llm: LlmSettingsView
  provider: TranslateProvider
  engines: EnginesSettingsView
  /** 划词翻译：拖选文字后显示「译」小图标，点击弹出翻译（默认关闭） */
  selectionTranslate: boolean
  /** 截屏 OCR 引擎选择（默认 auto 自动择优） */
  ocrEngine: OcrEngine
  /** 截屏原图是否归档保存到 screenshots/（关闭后仅临时预览，不随笔记保存路径，默认 true） */
  saveScreenshot: boolean
  /** 关闭主窗口时是否驻留托盘继续运行（关闭则退出应用，默认 true） */
  closeToTray: boolean
  /** 播客模块设置 */
  podcast: PodcastSettingsView
  /** 单词卡片复习设置（M10） */
  review: ReviewSettings
  /** 软件更新设置（M11，config.json 的 update 分区） */
  update: UpdateSettings
}

/** settings:update 的入参（apiKey 明文只在这一次传输中出现） */
export interface SettingsPatch {
  hotkey?: string
  englishLevel?: EnglishLevel
  selectionTranslate?: boolean
  ocrEngine?: OcrEngine
  saveScreenshot?: boolean
  closeToTray?: boolean
  provider?: TranslateProvider
  /** 切换 AI 服务商：把当前配置切到该预设的 profile（Base URL / 模型 / 该服务商自己的 API Key） */
  llmPreset?: string
  llm?: {
    baseUrl?: string
    model?: string
    apiKey?: string
  }
  engines?: {
    deepl?: { apiKey?: string }
    google?: { apiKey?: string }
  }
  /** 播客设置（局部更新；cloudAsrApiKey 明文只在这一次传输中出现，留空/不传表示不修改） */
  podcast?: Partial<PodcastSettings> & { cloudAsrApiKey?: string }
  /** 单词卡片复习设置（局部更新） */
  review?: Partial<ReviewSettings>
  /** 软件更新设置（局部更新） */
  update?: Partial<UpdateSettings>
}

/** 可下载词典的状态（见 docs/04-contracts.md §9） */
export interface DictionaryStatus {
  id: string
  name: string
  description: string
  license: string
  homepage: string
  approxSizeMb: number
  installed: boolean
  /** 已安装词条数 */
  entries: number
  /** 本地数据库占用字节数 */
  sizeBytes: number
  downloading: boolean
}

/** 词典下载/索引进度（M→R 推送） */
export interface DictProgress {
  id: string
  phase: 'download' | 'index'
  received: number
  total: number
  percent: number
}

/** 查词典结果（dict:lookup） */
export interface DictionaryLookupResult {
  /** 是否查到词条 */
  found: boolean
  /** 是否已安装离线词典（用于区分「未安装」与「词典里没有」） */
  installed: boolean
  word: string
  phonetic: string
  translation: string
}

export interface NoteListParams {
  query?: string
  limit?: number
  offset?: number
}

/** 结果窗 loading 阶段：截屏 capture / 识别 ocr / 划词点击后读取选中文字 selection */
export type ResultStage = 'capture' | 'ocr' | 'selection'

/**
 * 推送给结果窗的状态（见 docs/04-contracts.md §2）：
 * - loading：截屏链路加载中（capture / ocr）
 * - ocr：截屏两步式第一步（原图 + 识别原文，等用户点「翻译」）
 * - text：纯文本来源（划词 / 剪贴板监听），无截图；结果窗收到后自动翻译，可编辑重译
 */
export type ResultUpdate =
  | { status: 'loading'; stage?: ResultStage }
  | {
      status: 'ocr'
      imageDataUrl: string
      imagePath: string
      width: number
      height: number
      /** OCR 版面还原后的原文（可在结果窗修改后再翻译） */
      ocrText: string
      warnings: string[]
    }
  | { status: 'text'; text: string; source: 'clipboard' }
  | { status: 'error'; message: string }
