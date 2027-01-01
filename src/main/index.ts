import { app } from 'electron'
import { join } from 'node:path'
import { initLogger, log } from './services/logger'
import { ensureDirs, migrateLegacyUserData } from './services/paths'
import { getHotkeyState, registerHotkey, unregisterAllHotkeys } from './services/hotkey-service'
import { createTray, showBalloon } from './services/tray-service'
import { initSettings, getSettings } from './services/settings-service'
import { startCapture } from './services/capture-service'
import {
  setSelectionTranslate,
  startSelectionHelper,
  stopSelectionHelper,
} from './services/selection-service'
import { registerContextMenu } from './services/context-menu'
import { initDb, closeDb } from './db/connection'
import { normalizeStoredMeanings, refreshWordMeaningsFromDictionary } from './services/word-service'
import { closeDictionaryHandles } from './services/dictionary-service'
import { refreshOcrLangs } from './services/ocr-service'
import { warmUpPpocr } from './services/ppocr-engine'
import { formatAccelerator } from '../shared/hotkey'
import { registerIpc } from './ipc'
import { registerPodcastIpc } from './ipc/podcast'
import { registerUpdateIpc } from './ipc/update'
import { initUpdater, stopUpdater } from './services/update-service'
import { cancelAllAsrRuns } from './services/podcast/asr-runner'
import {
  startPodcastRefreshScheduler,
  stopPodcastRefreshScheduler,
} from './services/podcast/podcast-scheduler'
import { registerMediaProtocol, registerMediaScheme } from './services/podcast/media-protocol'
import { IPC } from '../shared/ipc'
import * as wm from './windows/window-manager'

/** 固定使用英文目录名 %APPDATA%\catchword\，避免 productName 与系统路径不一致（见 docs/03-data-model.md §1）；E2E 测试可用 CATCHWORD_USER_DATA 指定临时目录 */
const appDataDir = app.getPath('appData')
const envUserData = process.env['CATCHWORD_USER_DATA']
let legacyUserDataMigrated = false
if (!envUserData) legacyUserDataMigrated = migrateLegacyUserData(appDataDir)
const userData = envUserData || join(appDataDir, 'catchword')
app.setPath('userData', userData)
// 自定义协议必须在 app ready 之前注册（播客已下载单集的本地播放：catchword://media/<episodeId>）
registerMediaScheme()
// 播客自动下一集在无用户手势时也会调用 audio.play()，放开自动播放策略
app.commandLine.appendSwitch('autoplay-policy', 'no-user-gesture-required')

const gotLock = app.requestSingleInstanceLock()

if (!gotLock) {
  app.quit()
} else {
  app.on('second-instance', () => wm.showMainWindow())

  app.on('before-quit', () => {
    wm.setQuitting(true)
    unregisterAllHotkeys()
    stopSelectionHelper()
    stopPodcastRefreshScheduler()
    stopUpdater()
    cancelAllAsrRuns()
    closeDictionaryHandles()
    closeDb()
  })

  // 驻留托盘：主窗口关闭后不退出
  app.on('window-all-closed', () => {
    // no-op
  })

  app.on('activate', () => wm.showMainWindow())

  void app.whenReady().then(bootstrap)
}

function bootstrap(): void {
  initLogger(userData)
  if (legacyUserDataMigrated)
    log.info('legacy userData migrated', { from: 'zhaici', to: 'catchword' })
  registerContextMenu()
  const paths = ensureDirs(userData)
  initDb(join(paths.data, 'catchword.db'))
  registerMediaProtocol()
  const normalizedMeanings = normalizeStoredMeanings()
  if (normalizedMeanings > 0) log.info('stored meanings normalized', { count: normalizedMeanings })
  const settings = initSettings(userData)
  wm.setQuitting(false)

  wm.createMainWindow()
  // 启动优化：结果窗预热与词典释义刷新延后到主窗口就绪后，避免与首屏渲染争抢主进程 / 磁盘
  setTimeout(() => {
    try {
      wm.ensureResultWindow()
    } catch (err) {
      log.warn('result window prewarm failed', { err: String(err) })
    }
  }, 1200)
  setTimeout(() => {
    try {
      // 已安装本地词典时，生词本里能查到的单词统一改用词典释义（含历史词条）
      refreshWordMeaningsFromDictionary()
    } catch (err) {
      log.warn('word meanings refresh failed', { err: String(err) })
    }
  }, 1800)

  createTray(
    {
      onCapture: startCapture,
      onShowMain: () => wm.showMainWindow(),
      onToggleSelectionTranslate: () => {
        setSelectionTranslate(!getSettings().selectionTranslate)
      },
      onTogglePlay: () => wm.broadcast(IPC.podcastPlayerCommand, { action: 'toggle' }),
      onNext: () => wm.broadcast(IPC.podcastPlayerCommand, { action: 'next' }),
      onPrevious: () => wm.broadcast(IPC.podcastPlayerCommand, { action: 'previous' }),
    },
    formatAccelerator(settings.hotkey),
    settings.selectionTranslate,
  )

  const registered = registerHotkey(settings.hotkey, startCapture)
  if (!registered) {
    showBalloon(
      '热键注册失败',
      `${formatAccelerator(settings.hotkey)} 被其他程序占用，请在「设置」里更换`,
    )
  }

  registerIpc()
  registerPodcastIpc()
  registerUpdateIpc()
  startPodcastRefreshScheduler()
  initUpdater(settings.update.autoCheck)
  void refreshOcrLangs()
  // 后台预热 PP-OCR 端侧引擎（模型加载约 1s）：延迟到首屏稳定后，避免拖慢启动
  if (settings.ocrEngine !== 'system') {
    setTimeout(() => {
      void warmUpPpocr()
    }, 6000)
  }
  if (settings.selectionTranslate) startSelectionHelper()
  log.info('app ready', {
    version: app.getVersion(),
    hotkey: formatAccelerator(getHotkeyState().accelerator),
    hotkeyRegistered: registered,
  })
}
