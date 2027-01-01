import { app, BrowserWindow, clipboard, ipcMain } from 'electron'
import { IPC } from '../../shared/ipc'
import { fail, ok } from '../../shared/errors'
import type { IpcResult } from '../../shared/errors'
import {
  CaptureSelectionSchema,
  DictLookupSchema,
  ExportRunSchema,
  FilePathSchema,
  IdSchema,
  IdsSchema,
  NoteDraftSchema,
  NoteListSchema,
  ReviewGradeSchema,
  ReviewUndoSchema,
  SettingsPatchSchema,
  TranslateRequestSchema,
  WordListSchema,
  WordsAddSchema,
} from '../../shared/schemas'
import { formatAccelerator, isValidAccelerator } from '../../shared/hotkey'
import type {
  AppInfo,
  DictionaryLookupResult,
  DictionaryStatus,
  NoteDetail,
  NoteSummary,
  ResultUpdate,
  ReviewGradeResult,
  ReviewOverview,
  ReviewQueue,
  ReviewUndoResult,
  Settings,
  TranslateResult,
  WordRecord,
} from '../../shared/types'
import * as wm from '../windows/window-manager'
import { log } from '../services/logger'
import {
  cleanupOrphanScreenshots,
  getLastResult,
  handleSelection,
  revealCapture,
  startCapture,
} from '../services/capture-service'
import { exportData } from '../services/export-service'
import { getHotkeyState, registerHotkey } from '../services/hotkey-service'
import { getSettings, updateSettings } from '../services/settings-service'
import { setTrayHotkey, setTraySelectionTranslate } from '../services/tray-service'
import {
  cancelSelectionIcon,
  startSelectionHelper,
  stopSelectionHelper,
  triggerSelectionTranslate,
} from '../services/selection-service'
import { runTranslate, testLlmConnection } from '../services/translate-service'
import { deleteNote, deleteNotes, getNote, listNotes, saveNote } from '../services/note-service'
import {
  addWords,
  deleteWord,
  deleteWords,
  listWords,
  refreshWordMeaningsFromDictionary,
} from '../services/word-service'
import {
  buildReviewQueue,
  getReviewOverview,
  gradeReview,
  undoReview,
} from '../services/review-service'
import { getOcrLangs } from '../services/ocr-service'
import { warmUpPpocr } from '../services/ppocr-engine'
import {
  downloadDictionary,
  hasInstalledDictionary,
  listDictionaries,
  lookupWord,
  removeDictionary,
} from '../services/dictionary-service'
import { startPodcastRefreshScheduler } from '../services/podcast/podcast-scheduler'
import { setAutoCheck } from '../services/update-service'
import { toFailure } from './helpers'

export function registerIpc(): void {
  ipcMain.handle(IPC.appInfo, (): IpcResult<AppInfo> => {
    const hotkeyState = getHotkeyState()
    return ok({
      version: app.getVersion(),
      hotkey: hotkeyState.accelerator,
      hotkeyRegistered: hotkeyState.registered,
      ocrLangs: getOcrLangs(),
    })
  })

  ipcMain.handle(IPC.settingsGet, (): IpcResult<Settings> => ok(getSettings()))

  ipcMain.handle(IPC.settingsUpdate, (_event, raw: unknown): IpcResult<Settings> => {
    const parsed = SettingsPatchSchema.safeParse(raw)
    if (!parsed.success) {
      return fail('E_VALIDATION', parsed.error.issues[0]?.message ?? '设置参数不正确')
    }
    const patch = parsed.data

    if (patch.hotkey !== undefined) {
      const next = patch.hotkey
      if (!isValidAccelerator(next)) return fail('E_VALIDATION', '热键格式不正确，请重新录制')

      const prev = getHotkeyState().accelerator
      const registered = registerHotkey(next, startCapture)
      if (!registered) {
        // 回滚到旧热键，保证用户不会因为换键失败而失去截屏能力
        if (prev) registerHotkey(prev, startCapture)
        return fail('E_HOTKEY_CONFLICT')
      }
      setTrayHotkey(formatAccelerator(next))
      log.info('hotkey changed', { hotkey: formatAccelerator(next) })
    }

    const nextSettings = updateSettings(patch)
    if (patch.ocrEngine !== undefined && nextSettings.ocrEngine !== 'system') {
      // 切换到 PP-OCR 或自动择优时提前加载模型
      void warmUpPpocr()
    }
    if (patch.selectionTranslate !== undefined) {
      setTraySelectionTranslate(nextSettings.selectionTranslate)
      wm.broadcast(IPC.settingsChanged)
      if (nextSettings.selectionTranslate) startSelectionHelper()
      else stopSelectionHelper()
      log.info('selection translate toggled', { enabled: nextSettings.selectionTranslate })
    }
    if (patch.podcast !== undefined) {
      // 自动刷新间隔 / 启动刷新变化后重新安排定时器
      startPodcastRefreshScheduler()
      wm.broadcast(IPC.settingsChanged)
    }
    if (patch.update?.autoCheck !== undefined) {
      // 自动检查更新开关变化后重新安排定时器（重新开启时立即检查一次）
      setAutoCheck(nextSettings.update.autoCheck)
    }
    return ok(nextSettings)
  })

  ipcMain.handle(IPC.settingsTestLlm, async (): Promise<IpcResult<{ latencyMs: number }>> => {
    try {
      return ok(await testLlmConnection())
    } catch (err) {
      return toFailure(err, 'settings:testLlm')
    }
  })

  ipcMain.handle(
    IPC.translateRun,
    async (_event, raw: unknown): Promise<IpcResult<TranslateResult>> => {
      const parsed = TranslateRequestSchema.safeParse(raw)
      if (!parsed.success) {
        return fail('E_VALIDATION', parsed.error.issues[0]?.message ?? '翻译参数不正确')
      }
      try {
        return ok(await runTranslate(parsed.data))
      } catch (err) {
        return toFailure(err, 'translate:run')
      }
    },
  )

  ipcMain.handle(IPC.noteSave, (_event, raw: unknown): IpcResult<{ id: number }> => {
    const parsed = NoteDraftSchema.safeParse(raw)
    if (!parsed.success) return fail('E_VALIDATION', '笔记数据不完整')
    try {
      const res = saveNote(parsed.data)
      wm.broadcast(IPC.notesChanged)
      return ok(res)
    } catch (err) {
      return toFailure(err, 'note:save')
    }
  })

  ipcMain.handle(
    IPC.noteList,
    (_event, raw: unknown): IpcResult<{ items: NoteSummary[]; total: number }> => {
      const parsed = NoteListSchema.safeParse(raw ?? {})
      if (!parsed.success) return fail('E_VALIDATION')
      try {
        return ok(listNotes(parsed.data))
      } catch (err) {
        return toFailure(err, 'note:list')
      }
    },
  )

  ipcMain.handle(IPC.noteGet, (_event, raw: unknown): IpcResult<NoteDetail> => {
    const parsed = IdSchema.safeParse(raw)
    if (!parsed.success) return fail('E_VALIDATION')
    try {
      return ok(getNote(parsed.data.id))
    } catch (err) {
      return toFailure(err, 'note:get')
    }
  })

  ipcMain.handle(IPC.noteDelete, (_event, raw: unknown): IpcResult<{ deleted: true }> => {
    const parsed = IdSchema.safeParse(raw)
    if (!parsed.success) return fail('E_VALIDATION')
    try {
      const res = deleteNote(parsed.data.id)
      wm.broadcast(IPC.notesChanged)
      return ok(res)
    } catch (err) {
      return toFailure(err, 'note:delete')
    }
  })

  ipcMain.handle(IPC.noteDeleteMany, (_event, raw: unknown): IpcResult<{ deleted: number }> => {
    const parsed = IdsSchema.safeParse(raw)
    if (!parsed.success)
      return fail('E_VALIDATION', parsed.error.issues[0]?.message ?? '参数不正确')
    try {
      const res = deleteNotes(parsed.data.ids)
      wm.broadcast(IPC.notesChanged)
      return ok(res)
    } catch (err) {
      return toFailure(err, 'note:deleteMany')
    }
  })

  ipcMain.handle(
    IPC.wordList,
    (_event, raw: unknown): IpcResult<{ items: WordRecord[]; total: number }> => {
      const parsed = WordListSchema.safeParse(raw ?? {})
      if (!parsed.success) return fail('E_VALIDATION')
      try {
        return ok(listWords(parsed.data))
      } catch (err) {
        return toFailure(err, 'word:list')
      }
    },
  )

  ipcMain.handle(IPC.wordDelete, (_event, raw: unknown): IpcResult<{ deleted: true }> => {
    const parsed = IdSchema.safeParse(raw)
    if (!parsed.success) return fail('E_VALIDATION')
    try {
      const res = deleteWord(parsed.data.id)
      wm.broadcast(IPC.notesChanged)
      return ok(res)
    } catch (err) {
      return toFailure(err, 'word:delete')
    }
  })

  ipcMain.handle(IPC.wordDeleteMany, (_event, raw: unknown): IpcResult<{ deleted: number }> => {
    const parsed = IdsSchema.safeParse(raw)
    if (!parsed.success)
      return fail('E_VALIDATION', parsed.error.issues[0]?.message ?? '参数不正确')
    try {
      const res = deleteWords(parsed.data.ids)
      wm.broadcast(IPC.notesChanged)
      return ok(res)
    } catch (err) {
      return toFailure(err, 'word:deleteMany')
    }
  })

  ipcMain.handle(IPC.wordAdd, (_event, raw: unknown): IpcResult<{ saved: number }> => {
    const parsed = WordsAddSchema.safeParse(raw)
    if (!parsed.success) {
      return fail('E_VALIDATION', parsed.error.issues[0]?.message ?? '生词数据不完整')
    }
    try {
      const res = addWords(parsed.data.words)
      wm.broadcast(IPC.notesChanged)
      return ok(res)
    } catch (err) {
      return toFailure(err, 'word:add')
    }
  })

  ipcMain.handle(IPC.reviewOverview, (): IpcResult<ReviewOverview> => {
    try {
      return ok(getReviewOverview({ newPerDay: getSettings().review.newPerDay }))
    } catch (err) {
      return toFailure(err, 'review:overview')
    }
  })

  ipcMain.handle(IPC.reviewQueue, (): IpcResult<ReviewQueue> => {
    try {
      return ok(buildReviewQueue({ newPerDay: getSettings().review.newPerDay }))
    } catch (err) {
      return toFailure(err, 'review:queue')
    }
  })

  ipcMain.handle(IPC.reviewGrade, (_event, raw: unknown): IpcResult<ReviewGradeResult> => {
    const parsed = ReviewGradeSchema.safeParse(raw)
    if (!parsed.success) return fail('E_VALIDATION', '评分参数不正确')
    try {
      const res = gradeReview(parsed.data.wordId, parsed.data.rating, {
        newPerDay: getSettings().review.newPerDay,
      })
      wm.broadcast(IPC.notesChanged)
      return ok(res)
    } catch (err) {
      return toFailure(err, 'review:grade')
    }
  })

  ipcMain.handle(IPC.reviewUndo, (_event, raw: unknown): IpcResult<ReviewUndoResult> => {
    const parsed = ReviewUndoSchema.safeParse(raw)
    if (!parsed.success) return fail('E_VALIDATION', '撤销参数不正确')
    try {
      const res = undoReview(parsed.data.wordId, {
        newPerDay: getSettings().review.newPerDay,
      })
      wm.broadcast(IPC.notesChanged)
      return ok(res)
    } catch (err) {
      return toFailure(err, 'review:undo')
    }
  })

  ipcMain.on(IPC.captureSelection, (_event, raw: unknown) => {
    const parsed = CaptureSelectionSchema.safeParse(raw)
    if (!parsed.success) {
      log.warn('capture:selection invalid payload')
      wm.closeOverlays()
      return
    }
    // M2 将在此之后接入 OCR；当前阶段完成截屏裁剪与预览
    void handleSelection(parsed.data)
  })

  ipcMain.on(IPC.captureCancel, () => {
    wm.closeOverlays()
    log.info('capture cancelled')
  })

  ipcMain.on(IPC.clipboardWrite, (_event, raw: unknown) => {
    if (typeof raw === 'string' && raw.length <= 20000) {
      void clipboard
        .writeText(raw)
        .catch((err: unknown) => log.warn('clipboard write failed', { err: String(err) }))
    }
  })

  ipcMain.on(IPC.selectionTrigger, () => {
    triggerSelectionTranslate()
  })

  ipcMain.on(IPC.selectionCancel, () => {
    cancelSelectionIcon()
  })

  ipcMain.handle(
    IPC.windowGetBounds,
    (event): IpcResult<{ x: number; y: number; width: number; height: number }> => {
      const win = BrowserWindow.fromWebContents(event.sender)
      if (!win) return fail('E_VALIDATION')
      const bounds = win.getBounds()
      return ok({ x: bounds.x, y: bounds.y, width: bounds.width, height: bounds.height })
    },
  )

  ipcMain.on(IPC.windowMoveTo, (event, raw: unknown) => {
    const win = BrowserWindow.fromWebContents(event.sender)
    if (!win || !raw || typeof raw !== 'object') return
    const { x, y } = raw as { x?: unknown; y?: unknown }
    if (
      typeof x !== 'number' ||
      typeof y !== 'number' ||
      !Number.isFinite(x) ||
      !Number.isFinite(y)
    ) {
      return
    }
    win.setPosition(Math.round(x), Math.round(y))
  })

  ipcMain.handle(
    IPC.exportRun,
    async (_event, raw: unknown): Promise<IpcResult<{ path: string | null }>> => {
      const parsed = ExportRunSchema.safeParse(raw)
      if (!parsed.success) return fail('E_VALIDATION', '导出参数不正确')
      try {
        return ok(await exportData(parsed.data.format))
      } catch (err) {
        return toFailure(err, 'export:run')
      }
    },
  )

  ipcMain.on(IPC.captureReveal, (_event, raw: unknown) => {
    const parsed = FilePathSchema.safeParse(raw)
    if (parsed.success) revealCapture(parsed.data)
  })

  ipcMain.handle(IPC.captureCleanup, (): IpcResult<{ removed: number }> => {
    try {
      return ok(cleanupOrphanScreenshots())
    } catch (err) {
      return toFailure(err, 'capture:cleanup')
    }
  })

  ipcMain.handle(IPC.resultLatest, (): IpcResult<ResultUpdate | null> => ok(getLastResult()))

  ipcMain.on(IPC.resultClose, () => {
    wm.hideResultWindow()
  })

  ipcMain.handle(IPC.dictStatus, (): IpcResult<DictionaryStatus[]> => ok(listDictionaries()))

  ipcMain.handle(IPC.dictLookup, (_event, raw: unknown): IpcResult<DictionaryLookupResult> => {
    const parsed = DictLookupSchema.safeParse(raw)
    if (!parsed.success) return fail('E_VALIDATION', '请输入要查询的单词')
    const word = parsed.data.word
    const entry = lookupWord(word)
    return ok({
      found: entry !== null && entry.translation !== '',
      installed: hasInstalledDictionary(),
      word,
      phonetic: entry?.phonetic ?? '',
      translation: entry?.translation ?? '',
    })
  })

  ipcMain.handle(
    IPC.dictDownload,
    async (_event, raw: unknown): Promise<IpcResult<DictionaryStatus[]>> => {
      const id = readDictId(raw)
      if (id === null) return fail('E_VALIDATION')
      try {
        const next = await downloadDictionary(id, (progress) =>
          wm.broadcast(IPC.dictProgress, progress),
        )
        // 词典安装后立即用词典释义刷新生词本里能查到的单词
        const refreshed = refreshWordMeaningsFromDictionary()
        if (refreshed.updated > 0) wm.broadcast(IPC.notesChanged)
        return ok(next)
      } catch (err) {
        return toFailure(err, 'dictionary download')
      }
    },
  )

  ipcMain.handle(IPC.dictRemove, (_event, raw: unknown): IpcResult<DictionaryStatus[]> => {
    const id = readDictId(raw)
    if (id === null) return fail('E_VALIDATION')
    try {
      return ok(removeDictionary(id))
    } catch (err) {
      return toFailure(err, 'dictionary remove')
    }
  })
}

function readDictId(raw: unknown): string | null {
  if (!raw || typeof raw !== 'object') return null
  const id = (raw as { id?: unknown }).id
  if (typeof id !== 'string') return null
  const trimmed = id.trim()
  return trimmed.length >= 1 && trimmed.length <= 40 ? trimmed : null
}
