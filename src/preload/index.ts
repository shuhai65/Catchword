import { contextBridge, ipcRenderer } from 'electron'
import { IPC } from '../shared/ipc'
import type { CatchwordApi } from '../shared/api'
import type {
  AsrDownloadProgress,
  AsrProgress,
  DownloadRecord,
  PlayerCommand,
  PlayerState,
  PodcastWordAddRequest,
  SummaryProgress,
  TranslateDelta,
  TranslateDone,
  TranslateStartRequest,
} from '../shared/podcast/types'
import type {
  CaptureSelection,
  DictProgress,
  ExportFormat,
  NoteDraft,
  NoteListParams,
  ResultUpdate,
  ReviewGradeRequest,
  SettingsPatch,
  TranslateRequest,
  WordItem,
} from '../shared/types'
import type { UpdateState } from '../shared/update'

let resultUpdateHandler: ((update: ResultUpdate) => void) | null = null
let notesChangedHandler: (() => void) | null = null
let settingsChangedHandler: (() => void) | null = null
let dictProgressHandler: ((progress: DictProgress) => void) | null = null
let selectionShowHandler: (() => void) | null = null
let podcastChangedHandler: (() => void) | null = null
let podcastPlayerCommandHandler: ((cmd: PlayerCommand) => void) | null = null
let podcastDownloadProgressHandler: ((record: DownloadRecord) => void) | null = null
let podcastTranslateDeltaHandler: ((delta: TranslateDelta) => void) | null = null
let podcastTranslateDoneHandler: ((done: TranslateDone) => void) | null = null
let podcastSummaryProgressHandler: ((progress: SummaryProgress) => void) | null = null
let podcastAsrProgressHandler: ((progress: AsrProgress) => void) | null = null
const podcastAsrDownloadProgressHandlers = new Set<(progress: AsrDownloadProgress) => void>()
const updateStateHandlers = new Set<(state: UpdateState) => void>()

ipcRenderer.on(IPC.resultUpdate, (_event, payload: ResultUpdate) => {
  resultUpdateHandler?.(payload)
})

ipcRenderer.on(IPC.notesChanged, () => {
  notesChangedHandler?.()
})

ipcRenderer.on(IPC.settingsChanged, () => {
  settingsChangedHandler?.()
})

ipcRenderer.on(IPC.dictProgress, (_event, payload: DictProgress) => {
  dictProgressHandler?.(payload)
})

ipcRenderer.on(IPC.selectionShow, () => {
  selectionShowHandler?.()
})

ipcRenderer.on(IPC.podcastChanged, () => {
  podcastChangedHandler?.()
})

ipcRenderer.on(IPC.podcastPlayerCommand, (_event, payload: PlayerCommand) => {
  podcastPlayerCommandHandler?.(payload)
})

ipcRenderer.on(IPC.podcastDownloadProgress, (_event, payload: DownloadRecord) => {
  podcastDownloadProgressHandler?.(payload)
})

ipcRenderer.on(IPC.podcastTranslateDelta, (_event, payload: TranslateDelta) => {
  podcastTranslateDeltaHandler?.(payload)
})

ipcRenderer.on(IPC.podcastTranslateDone, (_event, payload: TranslateDone) => {
  podcastTranslateDoneHandler?.(payload)
})

ipcRenderer.on(IPC.podcastSummaryProgress, (_event, payload: SummaryProgress) => {
  podcastSummaryProgressHandler?.(payload)
})

ipcRenderer.on(IPC.podcastAsrProgress, (_event, payload: AsrProgress) => {
  podcastAsrProgressHandler?.(payload)
})

ipcRenderer.on(IPC.podcastAsrDownloadProgress, (_event, payload: AsrDownloadProgress) => {
  for (const handler of podcastAsrDownloadProgressHandlers) handler(payload)
})

ipcRenderer.on(IPC.updateStateChanged, (_event, payload: UpdateState) => {
  for (const handler of updateStateHandlers) handler(payload)
})

const api: CatchwordApi = {
  app: {
    info: () => ipcRenderer.invoke(IPC.appInfo),
  },
  settings: {
    get: () => ipcRenderer.invoke(IPC.settingsGet),
    update: (patch: SettingsPatch) => ipcRenderer.invoke(IPC.settingsUpdate, patch),
    testLlm: () => ipcRenderer.invoke(IPC.settingsTestLlm),
    onChanged: (cb: () => void) => {
      settingsChangedHandler = cb
    },
  },
  translate: {
    run: (req: TranslateRequest) => ipcRenderer.invoke(IPC.translateRun, req),
  },
  notes: {
    save: (draft: NoteDraft) => ipcRenderer.invoke(IPC.noteSave, draft),
    list: (params?: NoteListParams) => ipcRenderer.invoke(IPC.noteList, params ?? {}),
    get: (id: number) => ipcRenderer.invoke(IPC.noteGet, { id }),
    remove: (id: number) => ipcRenderer.invoke(IPC.noteDelete, { id }),
    removeMany: (ids: number[]) => ipcRenderer.invoke(IPC.noteDeleteMany, { ids }),
    onChanged: (cb: () => void) => {
      notesChangedHandler = cb
    },
  },
  words: {
    list: (params?: NoteListParams) => ipcRenderer.invoke(IPC.wordList, params ?? {}),
    remove: (id: number) => ipcRenderer.invoke(IPC.wordDelete, { id }),
    removeMany: (ids: number[]) => ipcRenderer.invoke(IPC.wordDeleteMany, { ids }),
    add: (words: WordItem[]) => ipcRenderer.invoke(IPC.wordAdd, { words }),
  },
  review: {
    overview: () => ipcRenderer.invoke(IPC.reviewOverview),
    queue: () => ipcRenderer.invoke(IPC.reviewQueue),
    grade: (req: ReviewGradeRequest) => ipcRenderer.invoke(IPC.reviewGrade, req),
    undo: (wordId: number) => ipcRenderer.invoke(IPC.reviewUndo, { wordId }),
  },
  clipboard: {
    write: (text: string) => ipcRenderer.send(IPC.clipboardWrite, text),
  },
  selection: {
    trigger: () => ipcRenderer.send(IPC.selectionTrigger),
    cancel: () => ipcRenderer.send(IPC.selectionCancel),
    onShow: (cb: () => void) => {
      selectionShowHandler = cb
    },
  },
  window: {
    getBounds: () => ipcRenderer.invoke(IPC.windowGetBounds),
    moveTo: (x: number, y: number) => ipcRenderer.send(IPC.windowMoveTo, { x, y }),
  },
  capture: {
    select: (payload: CaptureSelection) => ipcRenderer.send(IPC.captureSelection, payload),
    cancel: () => ipcRenderer.send(IPC.captureCancel),
    reveal: (path: string) => ipcRenderer.send(IPC.captureReveal, path),
    cleanup: () => ipcRenderer.invoke(IPC.captureCleanup),
  },
  export: {
    run: (format: ExportFormat) => ipcRenderer.invoke(IPC.exportRun, { format }),
  },
  dictionary: {
    status: () => ipcRenderer.invoke(IPC.dictStatus),
    download: (id: string) => ipcRenderer.invoke(IPC.dictDownload, { id }),
    remove: (id: string) => ipcRenderer.invoke(IPC.dictRemove, { id }),
    lookup: (word: string) => ipcRenderer.invoke(IPC.dictLookup, { word }),
    onProgress: (cb: (progress: DictProgress) => void) => {
      dictProgressHandler = cb
    },
  },
  result: {
    close: () => ipcRenderer.send(IPC.resultClose),
    latest: () => ipcRenderer.invoke(IPC.resultLatest),
    onUpdate: (cb: (update: ResultUpdate) => void) => {
      resultUpdateHandler = cb
    },
  },
  podcast: {
    list: () => ipcRenderer.invoke(IPC.podcastList),
    recommendations: () => ipcRenderer.invoke(IPC.podcastRecommendations),
    previewFeed: (input: string) => ipcRenderer.invoke(IPC.podcastPreview, { input }),
    add: (input: string) => ipcRenderer.invoke(IPC.podcastAdd, { input }),
    importLocalFolder: () => ipcRenderer.invoke(IPC.podcastImportLocalFolder),
    importLocalFiles: () => ipcRenderer.invoke(IPC.podcastImportLocalFiles),
    remove: (podcastId: string) => ipcRenderer.invoke(IPC.podcastRemove, { podcastId }),
    refresh: (podcastId?: string) =>
      ipcRenderer.invoke(IPC.podcastRefresh, podcastId ? { podcastId } : {}),
    episodes: (podcastId: string) => ipcRenderer.invoke(IPC.podcastEpisodes, { podcastId }),
    episode: (episodeId: string) => ipcRenderer.invoke(IPC.podcastEpisode, { episodeId }),
    onChanged: (cb: () => void) => {
      podcastChangedHandler = cb
    },
    saveProgress: (req: {
      episodeId: string
      positionSec: number
      durationSec: number
      played?: boolean
    }) => ipcRenderer.invoke(IPC.podcastProgressSave, req),
    queueList: () => ipcRenderer.invoke(IPC.podcastQueueList),
    queueAdd: (episodeId: string) => ipcRenderer.invoke(IPC.podcastQueueAdd, { episodeId }),
    queueRemove: (episodeId: string) => ipcRenderer.invoke(IPC.podcastQueueRemove, { episodeId }),
    downloadStart: (episodeId: string) =>
      ipcRenderer.invoke(IPC.podcastDownloadStart, { episodeId }),
    downloadCancel: (episodeId: string) =>
      ipcRenderer.invoke(IPC.podcastDownloadCancel, { episodeId }),
    downloadRemove: (episodeId: string) =>
      ipcRenderer.invoke(IPC.podcastDownloadRemove, { episodeId }),
    downloadList: () => ipcRenderer.invoke(IPC.podcastDownloadList),
    downloadDir: () => ipcRenderer.invoke(IPC.podcastDownloadDir),
    chooseDownloadDir: () => ipcRenderer.invoke(IPC.podcastChooseDownloadDir),
    playerState: (state: PlayerState) => ipcRenderer.send(IPC.podcastPlayerState, state),
    onPlayerCommand: (cb: (cmd: PlayerCommand) => void) => {
      podcastPlayerCommandHandler = cb
    },
    onDownloadProgress: (cb: (record: DownloadRecord) => void) => {
      podcastDownloadProgressHandler = cb
    },
    transcriptGet: (episodeId: string) =>
      ipcRenderer.invoke(IPC.podcastTranscriptGet, { episodeId }),
    transcribeStart: (episodeId: string) =>
      ipcRenderer.invoke(IPC.podcastTranscribeStart, { episodeId }),
    translation: (episodeId: string, kind: 'translation' | 'keyword') =>
      ipcRenderer.invoke(IPC.podcastTranslation, { episodeId, kind }),
    translateStart: (req: TranslateStartRequest) =>
      ipcRenderer.invoke(IPC.podcastTranslateStart, req),
    translateCancel: (episodeId: string) =>
      ipcRenderer.invoke(IPC.podcastTranslateCancel, { episodeId }),
    onTranslateDelta: (cb: (delta: TranslateDelta) => void) => {
      podcastTranslateDeltaHandler = cb
    },
    onTranslateDone: (cb: (done: TranslateDone) => void) => {
      podcastTranslateDoneHandler = cb
    },
    wordAdd: (req: PodcastWordAddRequest) => ipcRenderer.invoke(IPC.podcastWordAdd, req),
    summaryGet: (episodeId: string) => ipcRenderer.invoke(IPC.podcastSummaryGet, { episodeId }),
    summaryRun: (episodeId: string, focus: string, userPrompt: string) =>
      ipcRenderer.invoke(IPC.podcastSummaryRun, { episodeId, focus, userPrompt }),
    onSummaryProgress: (cb: (progress: SummaryProgress) => void) => {
      podcastSummaryProgressHandler = cb
    },
    asrStatus: () => ipcRenderer.invoke(IPC.podcastAsrStatus),
    asrDownload: (model) => ipcRenderer.invoke(IPC.podcastAsrDownload, { model }),
    asrRemove: (model) => ipcRenderer.invoke(IPC.podcastAsrRemove, { model }),
    asrSelect: (model) => ipcRenderer.invoke(IPC.podcastAsrSelect, { model }),
    asrAudio: (episodeId: string) => ipcRenderer.invoke(IPC.podcastAsrAudio, { episodeId }),
    asrRun: (episodeId: string, wav: Uint8Array) =>
      ipcRenderer.invoke(IPC.podcastAsrRun, { episodeId, wav }),
    asrCancel: (episodeId: string) => ipcRenderer.invoke(IPC.podcastAsrCancel, { episodeId }),
    onAsrProgress: (cb: (progress: AsrProgress) => void) => {
      podcastAsrProgressHandler = cb
    },
    onAsrDownloadProgress: (cb: (progress: AsrDownloadProgress) => void) => {
      podcastAsrDownloadProgressHandlers.add(cb)
      return () => {
        podcastAsrDownloadProgressHandlers.delete(cb)
      }
    },
  },
  update: {
    state: () => ipcRenderer.invoke(IPC.updateGetState),
    check: () => ipcRenderer.invoke(IPC.updateCheck),
    download: () => ipcRenderer.invoke(IPC.updateDownload),
    cancelDownload: () => ipcRenderer.invoke(IPC.updateCancelDownload),
    install: () => ipcRenderer.invoke(IPC.updateInstall),
    openReleasePage: () => ipcRenderer.invoke(IPC.updateOpenReleasePage),
    onStateChanged: (cb: (state: UpdateState) => void) => {
      updateStateHandlers.add(cb)
      return () => {
        updateStateHandlers.delete(cb)
      }
    },
  },
}

contextBridge.exposeInMainWorld('api', api)
