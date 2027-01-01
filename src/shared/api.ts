import type { IpcResult } from './errors'
import type { PodcastRecommendationView } from './podcast/recommendations'
import type { UpdateState } from './update'
import type {
  AsrAudioPayload,
  AsrDownloadProgress,
  AsrModelId,
  AsrProgress,
  AsrStatus,
  DownloadDirInfo,
  DownloadRecord,
  Episode,
  EpisodeDetail,
  LocalImportOutcome,
  PlayerCommand,
  PlayerState,
  Podcast,
  PodcastFeedPreview,
  PodcastSummary,
  PodcastWordAddRequest,
  QueueEntry,
  SummaryProgress,
  TranscriptResult,
  TranslateDelta,
  TranslateDone,
  TranslateStartRequest,
  TranslationKind,
} from './podcast/types'
import type {
  AppInfo,
  CaptureSelection,
  DictProgress,
  DictionaryLookupResult,
  DictionaryStatus,
  ExportFormat,
  NoteDetail,
  NoteDraft,
  NoteListParams,
  NoteSummary,
  ResultUpdate,
  ReviewGradeRequest,
  ReviewGradeResult,
  ReviewOverview,
  ReviewQueue,
  ReviewUndoResult,
  Settings,
  SettingsPatch,
  TranslateRequest,
  TranslateResult,
  WordItem,
  WordRecord,
} from './types'

/** preload 通过 contextBridge 暴露给渲染层的 API（window.api） */
export interface CatchwordApi {
  app: {
    info(): Promise<IpcResult<AppInfo>>
  }
  settings: {
    get(): Promise<IpcResult<Settings>>
    update(patch: SettingsPatch): Promise<IpcResult<Settings>>
    testLlm(): Promise<IpcResult<{ latencyMs: number }>>
    onChanged(cb: () => void): void
  }
  translate: {
    run(req: TranslateRequest): Promise<IpcResult<TranslateResult>>
  }
  notes: {
    save(draft: NoteDraft): Promise<IpcResult<{ id: number }>>
    list(params?: NoteListParams): Promise<IpcResult<{ items: NoteSummary[]; total: number }>>
    get(id: number): Promise<IpcResult<NoteDetail>>
    remove(id: number): Promise<IpcResult<{ deleted: true }>>
    /** 批量删除笔记（只删笔记与截图，不影响生词本）；返回实际删除条数 */
    removeMany(ids: number[]): Promise<IpcResult<{ deleted: number }>>
    onChanged(cb: () => void): void
  }
  words: {
    list(params?: NoteListParams): Promise<IpcResult<{ items: WordRecord[]; total: number }>>
    remove(id: number): Promise<IpcResult<{ deleted: true }>>
    /** 批量删除生词（笔记里的关键词快照保留）；返回实际删除条数 */
    removeMany(ids: number[]): Promise<IpcResult<{ deleted: number }>>
    /** 只保存单词到生词本（不创建笔记）；返回实际保存的词数 */
    add(words: WordItem[]): Promise<IpcResult<{ saved: number }>>
  }
  review: {
    overview(): Promise<IpcResult<ReviewOverview>>
    queue(): Promise<IpcResult<ReviewQueue>>
    grade(req: ReviewGradeRequest): Promise<IpcResult<ReviewGradeResult>>
    undo(wordId: number): Promise<IpcResult<ReviewUndoResult>>
  }
  clipboard: {
    write(text: string): void
  }
  selection: {
    trigger(): void
    cancel(): void
    /** 图标每次从隐藏变为显示时触发（用于重播出现动画） */
    onShow(cb: () => void): void
  }
  window: {
    getBounds(): Promise<IpcResult<{ x: number; y: number; width: number; height: number }>>
    moveTo(x: number, y: number): void
  }
  capture: {
    select(payload: CaptureSelection): void
    cancel(): void
    reveal(path: string): void
    /** 清理 screenshots/ 下未被任何笔记引用的孤儿截图 */
    cleanup(): Promise<IpcResult<{ removed: number }>>
  }
  export: {
    /** 导出笔记 CSV / 生词 Anki txt（弹系统保存对话框）；返回保存路径，null 表示用户取消 */
    run(format: ExportFormat): Promise<IpcResult<{ path: string | null }>>
  }
  dictionary: {
    status(): Promise<IpcResult<DictionaryStatus[]>>
    download(id: string): Promise<IpcResult<DictionaryStatus[]>>
    remove(id: string): Promise<IpcResult<DictionaryStatus[]>>
    /** 点击单词卡片查本地离线词典 */
    lookup(word: string): Promise<IpcResult<DictionaryLookupResult>>
    onProgress(cb: (progress: DictProgress) => void): void
  }
  result: {
    close(): void
    latest(): Promise<IpcResult<ResultUpdate | null>>
    onUpdate(cb: (update: ResultUpdate) => void): void
  }
  podcast: {
    list(): Promise<IpcResult<Podcast[]>>
    /** 推荐订阅列表（含是否已订阅与对应节目 id） */
    recommendations(): Promise<IpcResult<PodcastRecommendationView[]>>
    /** 解析链接并预览节目信息（不写库） */
    previewFeed(input: string): Promise<IpcResult<PodcastFeedPreview>>
    /** 订阅（已订阅同一 feed 时刷新并返回既有节目） */
    add(input: string): Promise<IpcResult<Podcast>>
    /** 选择本地文件夹（MP3 等音频 + 同名 LRC/SRT/VTT 字幕）并导入为一个本地节目 */
    importLocalFolder(): Promise<IpcResult<LocalImportOutcome>>
    /** 选择本地音频 / 字幕文件（可多选）并导入（按所在目录归为一个本地节目） */
    importLocalFiles(): Promise<IpcResult<LocalImportOutcome>>
    remove(podcastId: string): Promise<IpcResult<{ removed: true }>>
    refresh(podcastId?: string): Promise<IpcResult<{ updated: number }>>
    episodes(podcastId: string): Promise<IpcResult<Episode[]>>
    episode(episodeId: string): Promise<IpcResult<EpisodeDetail>>
    /** 订阅/单集/已听变化时触发 */
    onChanged(cb: () => void): void
    /** 保存播放进度；≥ 95% 或 played=true 自动标已听，played=false 标未听 */
    saveProgress(req: {
      episodeId: string
      positionSec: number
      durationSec: number
      played?: boolean
    }): Promise<IpcResult<{ saved: true; played: boolean }>>
    queueList(): Promise<IpcResult<QueueEntry[]>>
    queueAdd(episodeId: string): Promise<IpcResult<QueueEntry[]>>
    queueRemove(episodeId: string): Promise<IpcResult<QueueEntry[]>>
    downloadStart(episodeId: string): Promise<IpcResult<DownloadRecord>>
    downloadCancel(episodeId: string): Promise<IpcResult<{ cancelled: true }>>
    downloadRemove(episodeId: string): Promise<IpcResult<{ removed: true }>>
    downloadList(): Promise<IpcResult<DownloadRecord[]>>
    /** 下载目录：configured 为用户配置（空串 = 默认），effective 为实际生效目录 */
    downloadDir(): Promise<IpcResult<DownloadDirInfo>>
    /** 弹系统文件夹选择框，返回所选目录（null = 取消）；不直接写配置 */
    chooseDownloadDir(): Promise<IpcResult<{ dir: string | null }>>
    /** 渲染层 → 主进程：同步播放状态（任务栏按钮 / 托盘菜单） */
    playerState(state: PlayerState): void
    /** 主进程 → 渲染层：托盘菜单触发的播放指令 */
    onPlayerCommand(cb: (cmd: PlayerCommand) => void): void
    onDownloadProgress(cb: (record: DownloadRecord) => void): void
    /** 获取单集字幕（缓存 → 官方字幕抓取；没有返回空结果） */
    transcriptGet(episodeId: string): Promise<IpcResult<TranscriptResult>>
    /** 云端 AI 识别字幕（无官方字幕兜底；会上传音频到当前 AI 服务商） */
    transcribeStart(episodeId: string): Promise<IpcResult<TranscriptResult>>
    /** 读取已缓存的译文 / 关键词（按当前字幕对齐，缺失为空串） */
    translation(episodeId: string, kind: TranslationKind): Promise<IpcResult<{ lines: string[] }>>
    /** 开始（或继续）流式翻译 / 关键词标注；增量走 onTranslateDelta，结束走 onTranslateDone */
    translateStart(req: TranslateStartRequest): Promise<IpcResult<{ started: true }>>
    translateCancel(episodeId: string): Promise<IpcResult<{ cancelled: true }>>
    onTranslateDelta(cb: (delta: TranslateDelta) => void): void
    onTranslateDone(cb: (done: TranslateDone) => void): void
    /** 播客生词加入共享生词本 */
    wordAdd(req: PodcastWordAddRequest): Promise<IpcResult<{ saved: true; wordId: number }>>
    summaryGet(episodeId: string): Promise<IpcResult<PodcastSummary | null>>
    summaryRun(
      episodeId: string,
      focus: string,
      userPrompt: string,
    ): Promise<IpcResult<PodcastSummary>>
    onSummaryProgress(cb: (progress: SummaryProgress) => void): void
    /** 本机 ASR 运行时与模型状态 */
    asrStatus(): Promise<IpcResult<AsrStatus>>
    /** 下载并启用本机 ASR 模型（首次会先安装 Node 22 运行时与 sherpa-onnx） */
    asrDownload(model: AsrModelId): Promise<IpcResult<AsrStatus>>
    asrRemove(model: AsrModelId): Promise<IpcResult<AsrStatus>>
    /** 切换到已安装的本机 ASR 模型（不触发下载） */
    asrSelect(model: AsrModelId): Promise<IpcResult<AsrStatus>>
    /** 取单集音频字节（已下载文件优先，否则主进程抓取远程音频） */
    asrAudio(episodeId: string): Promise<IpcResult<AsrAudioPayload>>
    /** 对本机 WAV 字节运行 Whisper；成功后写入字幕缓存并返回 TranscriptResult */
    asrRun(episodeId: string, wav: Uint8Array): Promise<IpcResult<TranscriptResult>>
    asrCancel(episodeId: string): Promise<IpcResult<{ cancelled: boolean }>>
    onAsrProgress(cb: (progress: AsrProgress) => void): void
    /** 本机 ASR 运行时 / 模型下载进度；返回取消订阅函数 */
    onAsrDownloadProgress(cb: (progress: AsrDownloadProgress) => void): () => void
  }
  /** 软件更新（M11，见 docs/04-contracts.md §12） */
  update: {
    /** 当前更新状态（阶段 / 版本 / 进度 / 错误） */
    state(): Promise<IpcResult<UpdateState>>
    /** 手动检查更新（自动检查也走同一状态机） */
    check(): Promise<IpcResult<UpdateState>>
    /** 开始下载已发现的新版本安装包 */
    download(): Promise<IpcResult<UpdateState>>
    /** 取消正在进行的下载（回到「发现新版本」） */
    cancelDownload(): Promise<IpcResult<UpdateState>>
    /** 退出并静默安装已下载的更新，安装完成后自动重启 */
    install(): Promise<IpcResult<{ installing: boolean }>>
    /** 在系统浏览器打开发布页（仅允许本项目 GitHub 地址） */
    openReleasePage(): Promise<IpcResult<{ opened: true }>>
    /** 主进程推送更新状态变化；返回取消订阅函数 */
    onStateChanged(cb: (state: UpdateState) => void): () => void
  }
}
