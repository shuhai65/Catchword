/** 播客模块共享类型（见 docs/04-contracts.md §10.1） */

export type PodcastSource = 'rss' | 'apple' | 'xyz' | 'youtube' | 'local'

/** 字幕显示：原文 / 译文 / 双语 */
export type SubtitleDisplay = 'original' | 'translated' | 'bilingual'

/** 播客翻译模式：完整翻译 / 关键词（只标超出水平的生词） */
export type PodcastTranslationMode = 'full' | 'keyword'

export type TranscriptSource = 'feed' | 'asr'

export interface Podcast {
  id: string
  feedUrl: string
  title: string
  author: string
  description: string
  artworkUrl: string
  siteUrl: string
  language: string
  source: PodcastSource
  lastFetchedAt: string
  episodeCount: number
  unplayedCount: number
}

export interface Episode {
  id: string
  podcastId: string
  guid: string
  title: string
  description: string
  audioUrl: string
  pageUrl: string
  artworkUrl: string
  durationSec: number
  /** ISO 8601 UTC，可为空串（无日期） */
  publishedAt: string
  transcriptUrl: string
  transcriptType: string
  played: boolean
  playedAt: string
  /** 有官方字幕地址或已缓存字幕 */
  hasTranscript: boolean
  /** 已下载到本地（episode_downloads.state = 'completed'） */
  downloaded: boolean
  /** 本地导入的音频文件（episodes.audio_url 为本地绝对路径，播放走 catchword://media/<id>） */
  localFile: boolean
}

export interface LocalImportPodcastSummary {
  podcastId: string
  title: string
  episodes: number
  withTranscript: number
}

export interface LocalImportSummary {
  podcasts: LocalImportPodcastSummary[]
  totalEpisodes: number
  totalWithTranscript: number
}

export type LocalImportOutcome = { canceled: true } | { canceled: false; summary: LocalImportSummary }

export interface EpisodeProgress {
  episodeId: string
  positionSec: number
  durationSec: number
  updatedAt: string
}

export interface EpisodeDetail {
  episode: Episode
  progress: EpisodeProgress | null
}

/** 稍后听队列项（带展示字段，按 position 升序） */
export interface QueueEntry {
  episodeId: string
  position: number
  addedAt: string
  title: string
  podcastTitle: string
  artworkUrl: string
  durationSec: number
}

export type DownloadState =
  'queued' | 'downloading' | 'paused' | 'completed' | 'failed' | 'cancelled'

export interface DownloadRecord {
  episodeId: string
  filePath: string
  state: DownloadState
  bytesDownloaded: number
  totalBytes: number
}

/** 下载目录信息：configured 为用户配置值（空串 = 默认），effective 为实际生效目录 */
export interface DownloadDirInfo {
  configured: string
  effective: string
}

/** 渲染层 → 主进程的播放状态（任务栏按钮 / 托盘菜单用） */
export interface PlayerState {
  playing: boolean
  hasEpisode: boolean
  title: string
}

/** 主进程 → 渲染层的播放指令（托盘菜单触发） */
export interface PlayerCommand {
  action: 'toggle' | 'next' | 'previous'
}

/** 翻译缓存种类：完整翻译 / 关键词标注 */
export type TranslationKind = 'translation' | 'keyword'

export interface TranslateStartRequest {
  episodeId: string
  /** 起始句序号（0 起），通常是当前播放句 */
  fromIndex: number
  mode: 'full' | 'keyword'
}

export interface TranslateDelta {
  episodeId: string
  kind: TranslationKind
  items: { index: number; text: string }[]
}

export interface TranslateDone {
  episodeId: string
  kind: TranslationKind
  done: boolean
  error?: { code: string; message: string }
}

export interface PodcastWordAddRequest {
  episodeId: string
  surface: string
  lemma: string
  pos: string
  phonetic: string
  meaning: string
  example: string
  startMs: number
}

export interface PodcastSummary {
  episodeId: string
  focus: string
  content: string
  model: string
  createdAt: string
}

export interface SummaryProgress {
  episodeId: string
  done: number
  total: number
}

export interface Cue {
  startMs: number
  endMs: number
  text: string
}

/** podcast:transcriptGet / podcast:transcribeStart 的返回（source 为 null = 没有字幕） */
export interface TranscriptResult {
  cues: Cue[]
  source: TranscriptSource | null
  /** vtt / srt / json / cloud / local */
  format: string
  /** 云端 / 本机识别模型名；官方字幕为空串 */
  model: string
  /** 仅本次识别返回（如「未返回时间戳，已按句拆分并估算时间轴」）；缓存读取时无 */
  warning?: string
}

export type AsrModelId = 'tiny' | 'base' | 'small'

export interface AsrModelStatus {
  id: AsrModelId
  label: string
  description: string
  approxSizeMb: number
  installed: boolean
  active: boolean
  downloading: boolean
  sizeBytes: number
}

export interface AsrStatus {
  /** Node 22 运行时与 sherpa-onnx 包已安装 */
  ready: boolean
  runtimeBytes: number
  models: AsrModelStatus[]
}

export interface AsrProgress {
  episodeId: string
  done: number
  total: number
}

/** 本机 ASR 运行时 / 模型下载进度（`podcast:asrDownloadProgress`，整体百分比含运行时） */
export interface AsrDownloadProgress {
  model: AsrModelId
  /** runtime：安装 Node 22 与 sherpa-onnx；model：下载模型文件 */
  phase: 'runtime' | 'model'
  /** 当前正在处理的文件名（如 node.exe / small.en-encoder.int8.onnx） */
  asset: string
  receivedBytes: number
  totalBytes: number
  /** 本次下载任务整体进度 0–100 */
  percent: number
}

export interface AsrAudioPayload {
  bytes: Uint8Array
  filename: string
  mime: string
}

export interface PodcastFeedPreview {
  feedUrl: string
  source: PodcastSource
  title: string
  author: string
  artworkUrl: string
  description: string
  episodeCount: number
}

/** RSS/Atom 解析后、未入库的单集 */
export interface ParsedEpisode {
  id: string
  guid: string
  title: string
  description: string
  audioUrl: string
  pageUrl: string
  artworkUrl: string
  durationSec: number
  publishedAt: string
  transcriptUrl: string
  transcriptType: string
}

/** RSS/Atom 解析结果 */
export interface ParsedFeed {
  podcastId: string
  feedUrl: string
  source: PodcastSource
  title: string
  author: string
  description: string
  artworkUrl: string
  siteUrl: string
  language: string
  episodes: ParsedEpisode[]
}

/** 链接分类结果（纯函数 classifyFeedInput 的输出） */
export interface PodcastFeedInput {
  kind: 'apple' | 'xiaoyuzhou' | 'youtube' | 'rss'
  url: string
}
