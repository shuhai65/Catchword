import { BrowserWindow, dialog, ipcMain } from 'electron'
import { fail, ok } from '../../shared/errors'
import type { IpcResult } from '../../shared/errors'
import { IPC } from '../../shared/ipc'
import {
  AsrModelPayloadSchema,
  AsrRunPayloadSchema,
  EpisodeIdPayloadSchema,
  FeedInputPayloadSchema,
  PlayerStatePayloadSchema,
  PodcastIdPayloadSchema,
  PodcastRefreshPayloadSchema,
  PodcastWordAddPayloadSchema,
  ProgressSavePayloadSchema,
  SummaryRunPayloadSchema,
  TranslateStartPayloadSchema,
  TranslationPayloadSchema,
} from '../../shared/podcast/schemas'
import type {
  AsrAudioPayload,
  AsrStatus,
  DownloadDirInfo,
  DownloadRecord,
  Episode,
  EpisodeDetail,
  LocalImportOutcome,
  Podcast,
  PodcastFeedPreview,
  PodcastSummary,
  QueueEntry,
  TranscriptResult,
} from '../../shared/podcast/types'
import type { PodcastRecommendationView } from '../../shared/podcast/recommendations'
import {
  cancelLocalAsr,
  downloadAsrModel,
  getAsrStatus,
  loadAsrAudio,
  removeAsrModel,
  runLocalAsr,
  selectAsrModel,
} from '../services/podcast/asr-service'
import {
  addPodcast,
  getEpisodeDetail,
  listEpisodes,
  listPodcasts,
  previewFeed,
  refreshPodcasts,
  removePodcast,
} from '../services/podcast/feed-service'
import {
  cancelDownload,
  getDownloadDirInfo,
  listDownloads,
  removeDownload,
  startDownload,
} from '../services/podcast/download-service'
import {
  addQueue,
  listQueue,
  removeQueue,
  saveProgress,
} from '../services/podcast/progress-service'
import { getTranscript, transcribeEpisode } from '../services/podcast/transcript-service'
import { importLocalPaths } from '../services/podcast/local-service'
import { listRecommendations } from '../services/podcast/recommendation-service'
import {
  cancelTranslate,
  getTranslation,
  startTranslate,
} from '../services/podcast/podcast-translate-service'
import { addPodcastWord } from '../services/podcast/podcast-word-service'
import { getSummary, runSummary } from '../services/podcast/summary-service'
import { setTrayPlayerState } from '../services/tray-service'
import * as wm from '../windows/window-manager'
import { toFailure } from './helpers'

function broadcastFeedChanged(): void {
  wm.broadcast(IPC.podcastChanged, { reason: 'feed' })
}

/** 播客模块 IPC（M5：订阅 / 刷新 / 列表；M6：进度 / 队列 / 下载 / 播放状态；见 docs/04-contracts.md §10.2） */
export function registerPodcastIpc(): void {
  ipcMain.handle(IPC.podcastList, (): IpcResult<Podcast[]> => {
    try {
      return ok(listPodcasts())
    } catch (err) {
      return toFailure(err, 'podcast:list')
    }
  })

  ipcMain.handle(IPC.podcastRecommendations, (): IpcResult<PodcastRecommendationView[]> => {
    try {
      return ok(listRecommendations())
    } catch (err) {
      return toFailure(err, 'podcast:recommendations')
    }
  })

  ipcMain.handle(
    IPC.podcastPreview,
    async (_event, raw: unknown): Promise<IpcResult<PodcastFeedPreview>> => {
      const parsed = FeedInputPayloadSchema.safeParse(raw)
      if (!parsed.success)
        return fail('E_VALIDATION', parsed.error.issues[0]?.message ?? '请输入播客链接')
      try {
        return ok(await previewFeed(parsed.data.input))
      } catch (err) {
        return toFailure(err, 'podcast:preview')
      }
    },
  )

  ipcMain.handle(IPC.podcastAdd, async (_event, raw: unknown): Promise<IpcResult<Podcast>> => {
    const parsed = FeedInputPayloadSchema.safeParse(raw)
    if (!parsed.success)
      return fail('E_VALIDATION', parsed.error.issues[0]?.message ?? '请输入播客链接')
    try {
      const podcast = await addPodcast(parsed.data.input)
      broadcastFeedChanged()
      return ok(podcast)
    } catch (err) {
      return toFailure(err, 'podcast:add')
    }
  })

  ipcMain.handle(
    IPC.podcastImportLocalFolder,
    async (event): Promise<IpcResult<LocalImportOutcome>> => {
      try {
        const win = BrowserWindow.fromWebContents(event.sender)
        const options: Electron.OpenDialogOptions = {
          title: '选择本地音频文件夹（MP3 + 同名 LRC/SRT/VTT 字幕）',
          properties: ['openDirectory'],
        }
        const result = win
          ? await dialog.showOpenDialog(win, options)
          : await dialog.showOpenDialog(options)
        const dir = result.canceled || result.filePaths.length === 0 ? null : result.filePaths[0]
        if (!dir) return ok({ canceled: true })
        const summary = importLocalPaths([dir])
        broadcastFeedChanged()
        return ok({ canceled: false, summary })
      } catch (err) {
        return toFailure(err, 'podcast:importLocalFolder')
      }
    },
  )

  ipcMain.handle(
    IPC.podcastImportLocalFiles,
    async (event): Promise<IpcResult<LocalImportOutcome>> => {
      try {
        const win = BrowserWindow.fromWebContents(event.sender)
        const options: Electron.OpenDialogOptions = {
          title: '选择本地音频 / 字幕文件（可多选）',
          properties: ['openFile', 'multiSelections'],
          filters: [
            {
              name: '音频与字幕',
              extensions: [
                'mp3',
                'm4a',
                'aac',
                'ogg',
                'opus',
                'flac',
                'wav',
                'lrc',
                'srt',
                'vtt',
                'json',
              ],
            },
            { name: '所有文件', extensions: ['*'] },
          ],
        }
        const result = win
          ? await dialog.showOpenDialog(win, options)
          : await dialog.showOpenDialog(options)
        if (result.canceled || result.filePaths.length === 0) return ok({ canceled: true })
        const summary = importLocalPaths(result.filePaths)
        broadcastFeedChanged()
        return ok({ canceled: false, summary })
      } catch (err) {
        return toFailure(err, 'podcast:importLocalFiles')
      }
    },
  )

  ipcMain.handle(IPC.podcastRemove, (_event, raw: unknown): IpcResult<{ removed: true }> => {
    const parsed = PodcastIdPayloadSchema.safeParse(raw)
    if (!parsed.success) return fail('E_VALIDATION')
    try {
      const res = removePodcast(parsed.data.podcastId)
      broadcastFeedChanged()
      return ok(res)
    } catch (err) {
      return toFailure(err, 'podcast:remove')
    }
  })

  ipcMain.handle(
    IPC.podcastRefresh,
    async (_event, raw: unknown): Promise<IpcResult<{ updated: number }>> => {
      const parsed = PodcastRefreshPayloadSchema.safeParse(raw ?? {})
      if (!parsed.success) return fail('E_VALIDATION')
      try {
        const res = await refreshPodcasts(parsed.data.podcastId)
        broadcastFeedChanged()
        return ok(res)
      } catch (err) {
        return toFailure(err, 'podcast:refresh')
      }
    },
  )

  ipcMain.handle(IPC.podcastEpisodes, (_event, raw: unknown): IpcResult<Episode[]> => {
    const parsed = PodcastIdPayloadSchema.safeParse(raw)
    if (!parsed.success) return fail('E_VALIDATION')
    try {
      return ok(listEpisodes(parsed.data.podcastId))
    } catch (err) {
      return toFailure(err, 'podcast:episodes')
    }
  })

  ipcMain.handle(IPC.podcastEpisode, (_event, raw: unknown): IpcResult<EpisodeDetail> => {
    const parsed = EpisodeIdPayloadSchema.safeParse(raw)
    if (!parsed.success) return fail('E_VALIDATION')
    try {
      return ok(getEpisodeDetail(parsed.data.episodeId))
    } catch (err) {
      return toFailure(err, 'podcast:episode')
    }
  })

  ipcMain.handle(
    IPC.podcastProgressSave,
    (_event, raw: unknown): IpcResult<{ saved: true; played: boolean }> => {
      const parsed = ProgressSavePayloadSchema.safeParse(raw)
      if (!parsed.success) return fail('E_VALIDATION')
      try {
        const res = saveProgress(parsed.data)
        if (res.playedChanged) wm.broadcast(IPC.podcastChanged, { reason: 'progress' })
        return ok({ saved: true, played: res.played })
      } catch (err) {
        return toFailure(err, 'podcast:progressSave')
      }
    },
  )

  ipcMain.handle(IPC.podcastQueueList, (): IpcResult<QueueEntry[]> => {
    try {
      return ok(listQueue())
    } catch (err) {
      return toFailure(err, 'podcast:queueList')
    }
  })

  ipcMain.handle(IPC.podcastQueueAdd, (_event, raw: unknown): IpcResult<QueueEntry[]> => {
    const parsed = EpisodeIdPayloadSchema.safeParse(raw)
    if (!parsed.success) return fail('E_VALIDATION')
    try {
      return ok(addQueue(parsed.data.episodeId))
    } catch (err) {
      return toFailure(err, 'podcast:queueAdd')
    }
  })

  ipcMain.handle(IPC.podcastQueueRemove, (_event, raw: unknown): IpcResult<QueueEntry[]> => {
    const parsed = EpisodeIdPayloadSchema.safeParse(raw)
    if (!parsed.success) return fail('E_VALIDATION')
    try {
      return ok(removeQueue(parsed.data.episodeId))
    } catch (err) {
      return toFailure(err, 'podcast:queueRemove')
    }
  })

  ipcMain.handle(IPC.podcastDownloadStart, (_event, raw: unknown): IpcResult<DownloadRecord> => {
    const parsed = EpisodeIdPayloadSchema.safeParse(raw)
    if (!parsed.success) return fail('E_VALIDATION')
    try {
      return ok(startDownload(parsed.data.episodeId))
    } catch (err) {
      return toFailure(err, 'podcast:downloadStart')
    }
  })

  ipcMain.handle(
    IPC.podcastDownloadCancel,
    (_event, raw: unknown): IpcResult<{ cancelled: true }> => {
      const parsed = EpisodeIdPayloadSchema.safeParse(raw)
      if (!parsed.success) return fail('E_VALIDATION')
      try {
        return ok(cancelDownload(parsed.data.episodeId))
      } catch (err) {
        return toFailure(err, 'podcast:downloadCancel')
      }
    },
  )

  ipcMain.handle(
    IPC.podcastDownloadRemove,
    async (_event, raw: unknown): Promise<IpcResult<{ removed: true }>> => {
      const parsed = EpisodeIdPayloadSchema.safeParse(raw)
      if (!parsed.success) return fail('E_VALIDATION')
      try {
        return ok(await removeDownload(parsed.data.episodeId))
      } catch (err) {
        return toFailure(err, 'podcast:downloadRemove')
      }
    },
  )

  ipcMain.handle(IPC.podcastDownloadList, (): IpcResult<DownloadRecord[]> => {
    try {
      return ok(listDownloads())
    } catch (err) {
      return toFailure(err, 'podcast:downloadList')
    }
  })

  ipcMain.handle(IPC.podcastDownloadDir, (): IpcResult<DownloadDirInfo> => ok(getDownloadDirInfo()))

  ipcMain.handle(
    IPC.podcastChooseDownloadDir,
    async (event): Promise<IpcResult<{ dir: string | null }>> => {
      const win = BrowserWindow.fromWebContents(event.sender)
      const options: Electron.OpenDialogOptions = {
        title: '选择播客下载目录',
        properties: ['openDirectory', 'createDirectory'],
      }
      const result = win
        ? await dialog.showOpenDialog(win, options)
        : await dialog.showOpenDialog(options)
      const dir = result.canceled || result.filePaths.length === 0 ? null : result.filePaths[0]
      return ok({ dir })
    },
  )

  ipcMain.on(IPC.podcastPlayerState, (_event, raw: unknown) => {
    const parsed = PlayerStatePayloadSchema.safeParse(raw)
    if (!parsed.success) return
    wm.setThumbarButtons(parsed.data)
    setTrayPlayerState(parsed.data)
  })

  ipcMain.handle(
    IPC.podcastTranscriptGet,
    async (_event, raw: unknown): Promise<IpcResult<TranscriptResult>> => {
      const parsed = EpisodeIdPayloadSchema.safeParse(raw)
      if (!parsed.success) return fail('E_VALIDATION')
      try {
        return ok(await getTranscript(parsed.data.episodeId))
      } catch (err) {
        return toFailure(err, 'podcast:transcriptGet')
      }
    },
  )

  ipcMain.handle(
    IPC.podcastTranscribeStart,
    async (_event, raw: unknown): Promise<IpcResult<TranscriptResult>> => {
      const parsed = EpisodeIdPayloadSchema.safeParse(raw)
      if (!parsed.success) return fail('E_VALIDATION')
      try {
        const result = await transcribeEpisode(parsed.data.episodeId)
        wm.broadcast(IPC.podcastChanged, { reason: 'episode' })
        return ok(result)
      } catch (err) {
        return toFailure(err, 'podcast:transcribeStart')
      }
    },
  )

  ipcMain.handle(IPC.podcastTranslation, (_event, raw: unknown): IpcResult<{ lines: string[] }> => {
    const parsed = TranslationPayloadSchema.safeParse(raw)
    if (!parsed.success) return fail('E_VALIDATION')
    try {
      return ok(getTranslation(parsed.data.episodeId, parsed.data.kind))
    } catch (err) {
      return toFailure(err, 'podcast:translation')
    }
  })

  ipcMain.handle(
    IPC.podcastTranslateStart,
    (_event, raw: unknown): IpcResult<{ started: true }> => {
      const parsed = TranslateStartPayloadSchema.safeParse(raw)
      if (!parsed.success) return fail('E_VALIDATION')
      try {
        return ok(startTranslate(parsed.data))
      } catch (err) {
        return toFailure(err, 'podcast:translateStart')
      }
    },
  )

  ipcMain.handle(
    IPC.podcastTranslateCancel,
    (_event, raw: unknown): IpcResult<{ cancelled: true }> => {
      const parsed = EpisodeIdPayloadSchema.safeParse(raw)
      if (!parsed.success) return fail('E_VALIDATION')
      try {
        return ok(cancelTranslate(parsed.data.episodeId))
      } catch (err) {
        return toFailure(err, 'podcast:translateCancel')
      }
    },
  )

  ipcMain.handle(
    IPC.podcastWordAdd,
    (_event, raw: unknown): IpcResult<{ saved: true; wordId: number }> => {
      const parsed = PodcastWordAddPayloadSchema.safeParse(raw)
      if (!parsed.success) {
        return fail('E_VALIDATION', parsed.error.issues[0]?.message ?? '生词数据不完整')
      }
      try {
        const res = addPodcastWord(parsed.data)
        wm.broadcast(IPC.notesChanged)
        return ok(res)
      } catch (err) {
        return toFailure(err, 'podcast:wordAdd')
      }
    },
  )

  ipcMain.handle(
    IPC.podcastSummaryGet,
    (_event, raw: unknown): IpcResult<PodcastSummary | null> => {
      const parsed = EpisodeIdPayloadSchema.safeParse(raw)
      if (!parsed.success) return fail('E_VALIDATION')
      try {
        return ok(getSummary(parsed.data.episodeId))
      } catch (err) {
        return toFailure(err, 'podcast:summaryGet')
      }
    },
  )

  ipcMain.handle(
    IPC.podcastSummaryRun,
    async (_event, raw: unknown): Promise<IpcResult<PodcastSummary>> => {
      const parsed = SummaryRunPayloadSchema.safeParse(raw)
      if (!parsed.success) return fail('E_VALIDATION')
      try {
        return ok(
          await runSummary(parsed.data.episodeId, parsed.data.focus, parsed.data.userPrompt),
        )
      } catch (err) {
        return toFailure(err, 'podcast:summaryRun')
      }
    },
  )

  ipcMain.handle(IPC.podcastAsrStatus, (): IpcResult<AsrStatus> => {
    try {
      return ok(getAsrStatus())
    } catch (err) {
      return toFailure(err, 'podcast:asrStatus')
    }
  })

  ipcMain.handle(
    IPC.podcastAsrDownload,
    async (_event, raw: unknown): Promise<IpcResult<AsrStatus>> => {
      const parsed = AsrModelPayloadSchema.safeParse(raw)
      if (!parsed.success)
        return fail('E_VALIDATION', parsed.error.issues[0]?.message ?? '模型无效')
      try {
        // 开始下载即广播，让设置页 / 字幕区的状态（downloading）及时同步
        wm.broadcast(IPC.settingsChanged)
        const result = await downloadAsrModel(parsed.data.model, (progress) => {
          wm.broadcast(IPC.podcastAsrDownloadProgress, progress)
        })
        wm.broadcast(IPC.settingsChanged)
        return ok(result)
      } catch (err) {
        wm.broadcast(IPC.settingsChanged)
        return toFailure(err, 'podcast:asrDownload')
      }
    },
  )

  ipcMain.handle(IPC.podcastAsrRemove, (_event, raw: unknown): IpcResult<AsrStatus> => {
    const parsed = AsrModelPayloadSchema.safeParse(raw)
    if (!parsed.success) return fail('E_VALIDATION', parsed.error.issues[0]?.message ?? '模型无效')
    try {
      const result = removeAsrModel(parsed.data.model)
      wm.broadcast(IPC.settingsChanged)
      return ok(result)
    } catch (err) {
      return toFailure(err, 'podcast:asrRemove')
    }
  })

  ipcMain.handle(IPC.podcastAsrSelect, (_event, raw: unknown): IpcResult<AsrStatus> => {
    const parsed = AsrModelPayloadSchema.safeParse(raw)
    if (!parsed.success) return fail('E_VALIDATION', parsed.error.issues[0]?.message ?? '模型无效')
    try {
      const result = selectAsrModel(parsed.data.model)
      wm.broadcast(IPC.settingsChanged)
      return ok(result)
    } catch (err) {
      return toFailure(err, 'podcast:asrSelect')
    }
  })

  ipcMain.handle(
    IPC.podcastAsrAudio,
    async (_event, raw: unknown): Promise<IpcResult<AsrAudioPayload>> => {
      const parsed = EpisodeIdPayloadSchema.safeParse(raw)
      if (!parsed.success) return fail('E_VALIDATION')
      try {
        return ok(await loadAsrAudio(parsed.data.episodeId))
      } catch (err) {
        return toFailure(err, 'podcast:asrAudio')
      }
    },
  )

  ipcMain.handle(
    IPC.podcastAsrRun,
    async (_event, raw: unknown): Promise<IpcResult<TranscriptResult>> => {
      const parsed = AsrRunPayloadSchema.safeParse(raw)
      if (!parsed.success)
        return fail('E_VALIDATION', parsed.error.issues[0]?.message ?? '音频数据异常')
      try {
        const result = await runLocalAsr(parsed.data.episodeId, parsed.data.wav, (progress) => {
          wm.broadcast(IPC.podcastAsrProgress, progress)
        })
        wm.broadcast(IPC.podcastChanged, { reason: 'episode' })
        return ok(result)
      } catch (err) {
        return toFailure(err, 'podcast:asrRun')
      }
    },
  )

  ipcMain.handle(
    IPC.podcastAsrCancel,
    (_event, raw: unknown): IpcResult<{ cancelled: boolean }> => {
      const parsed = EpisodeIdPayloadSchema.safeParse(raw)
      if (!parsed.success) return fail('E_VALIDATION')
      try {
        return ok(cancelLocalAsr(parsed.data.episodeId))
      } catch (err) {
        return toFailure(err, 'podcast:asrCancel')
      }
    },
  )
}
