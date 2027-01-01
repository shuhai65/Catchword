/**
 * 软件更新服务（M11，见 docs/02-architecture.md §12 / D67、docs/04-contracts.md §12）：
 * 基于 electron-updater + GitHub Releases（shuhai65/Catchword）：
 * 检查更新 → 用户确认下载（差分 / 全量，sha512 校验）→ 重启并静默安装（NSIS）。
 * 状态机为 shared/update.ts 的纯函数，这里只负责把 electron-updater 事件映射成事件并广播给渲染层。
 */
import { app, shell } from 'electron'
import { autoUpdater, CancellationToken } from 'electron-updater'
import type { ProgressInfo, UpdateDownloadedEvent, UpdateInfo } from 'electron-updater'
import { z } from 'zod'
import { IPC } from '../../shared/ipc'
import {
  RELEASES_API_LATEST,
  RELEASES_URL,
  UPDATE_REPO,
  createInitialUpdateState,
  describeUpdateError,
  normalizeReleaseNotes,
  reduceUpdateState,
} from '../../shared/update'
import type { UpdateErrorLike, UpdateEvent, UpdateState } from '../../shared/update'
import { log } from './logger'
import { httpFetch } from './http'
import * as wm from '../windows/window-manager'

/** 启动后首次自动检查的延迟（避开启动高峰） */
const AUTO_CHECK_DELAY_MS = 10_000
/** 自动检查间隔（6 小时） */
const AUTO_CHECK_INTERVAL_MS = 6 * 60 * 60 * 1000
/** 单次检查的超时保护（45 秒） */
const CHECK_TIMEOUT_MS = 45_000
/** 退出并安装的延迟：让 IPC 响应先回到渲染层 */
const INSTALL_DELAY_MS = 150
/** 拉取 Release 说明（GitHub API）的超时 */
const RELEASE_META_TIMEOUT_MS = 8_000

const ReleaseSchema = z.object({
  tag_name: z.string(),
  name: z.string().nullable().optional(),
  body: z.string().nullable().optional(),
  html_url: z.string(),
  published_at: z.string().nullable().optional(),
})

let state: UpdateState = createInitialUpdateState('0.0.0', true, false)
let initialized = false
let firstCheckTimer: NodeJS.Timeout | null = null
let intervalTimer: NodeJS.Timeout | null = null
let checkTimeout: NodeJS.Timeout | null = null
let downloadToken: CancellationToken | null = null

export function getUpdateState(): UpdateState {
  return state
}

function broadcastState(): void {
  try {
    wm.broadcast(IPC.updateStateChanged, state)
  } catch (err) {
    log.warn('update state broadcast failed', { err: String(err) })
  }
}

function setState(event: UpdateEvent, nowMs: number = Date.now()): void {
  const prevPhase = state.phase
  const next = reduceUpdateState(state, event, nowMs)
  if (next === state) return
  state = next
  broadcastState()
  if (event.type === 'progress') return
  log.info('update state changed', {
    from: prevPhase,
    to: state.phase,
    latest: state.latestVersion,
    error: state.error,
  })
}

function toErrorLike(err: unknown): UpdateErrorLike {
  if (err && typeof err === 'object') {
    const obj = err as { code?: unknown; message?: unknown; statusCode?: unknown; name?: unknown }
    return {
      code: typeof obj.code === 'string' ? obj.code : undefined,
      message: typeof obj.message === 'string' ? obj.message : String(err),
      statusCode: typeof obj.statusCode === 'number' ? obj.statusCode : undefined,
      name: typeof obj.name === 'string' ? obj.name : undefined,
    }
  }
  return { message: String(err) }
}

function isCancellation(err: unknown): boolean {
  return Boolean(
    err && typeof err === 'object' && (err as { name?: unknown }).name === 'CancellationError',
  )
}

function handleUpdaterError(err: unknown): void {
  if (isCancellation(err)) {
    downloadToken = null
    setState({ type: 'cancelled' })
    return
  }
  const message = describeUpdateError(toErrorLike(err))
  if (state.phase === 'error' && state.error === message) return
  const stage = state.phase === 'downloading' ? 'download' : 'check'
  log.warn('update failed', { stage, message })
  clearCheckTimeout()
  downloadToken = null
  setState({ type: 'error', message, stage })
}

function clearCheckTimeout(): void {
  if (checkTimeout) {
    clearTimeout(checkTimeout)
    checkTimeout = null
  }
}

function armCheckTimeout(): void {
  clearCheckTimeout()
  checkTimeout = setTimeout(() => {
    checkTimeout = null
    if (state.phase !== 'checking') return
    log.warn('update check timed out')
    setState({ type: 'error', message: '检查更新超时，请检查网络或代理设置后重试', stage: 'check' })
  }, CHECK_TIMEOUT_MS)
}

/** 拉取 GitHub Release 正文（更新说明）与发布页链接；失败不影响更新流程 */
async function loadReleaseMeta(version: string): Promise<void> {
  try {
    const res = await httpFetch(RELEASES_API_LATEST, {
      headers: {
        Accept: 'application/vnd.github+json',
        'User-Agent': 'Catchword-Updater',
      },
      signal: AbortSignal.timeout(RELEASE_META_TIMEOUT_MS),
    })
    if (!res.ok) return
    const parsed = ReleaseSchema.safeParse(await res.json())
    if (!parsed.success) return
    const release = parsed.data
    const tagVersion = release.tag_name.trim().replace(/^v/i, '')
    if (tagVersion !== version) return
    setState({
      type: 'meta',
      releaseName: release.name?.trim() || null,
      releaseNotes: normalizeReleaseNotes(release.body),
      releaseUrl: release.html_url,
      publishedAt: release.published_at ?? null,
    })
  } catch {
    // 说明拉取失败不提示：版本信息已由 latest.yml 给出，发布页回退为仓库 Releases 列表
  }
}

function attachListeners(): void {
  autoUpdater.on('checking-for-update', () => {
    setState({ type: 'checking' })
  })
  autoUpdater.on('update-available', (info: UpdateInfo) => {
    clearCheckTimeout()
    setState({
      type: 'available',
      version: info.version,
      releaseName: info.releaseName ?? null,
      releaseNotes: normalizeReleaseNotes(info.releaseNotes),
      releaseUrl: `${RELEASES_URL}/tag/v${info.version}`,
    })
    void loadReleaseMeta(info.version)
  })
  autoUpdater.on('update-not-available', (info: UpdateInfo) => {
    clearCheckTimeout()
    setState({ type: 'not-available', version: info.version })
  })
  autoUpdater.on('download-progress', (progress: ProgressInfo) => {
    setState({
      type: 'progress',
      percent: progress.percent,
      transferred: progress.transferred,
      total: progress.total,
      bytesPerSecond: progress.bytesPerSecond,
    })
  })
  autoUpdater.on('update-downloaded', (info: UpdateDownloadedEvent) => {
    downloadToken = null
    setState({ type: 'downloaded', version: info.version })
  })
  autoUpdater.on('error', (err: Error) => {
    handleUpdaterError(err)
  })
}

function clearAutoTimers(): void {
  if (firstCheckTimer) {
    clearTimeout(firstCheckTimer)
    firstCheckTimer = null
  }
  if (intervalTimer) {
    clearInterval(intervalTimer)
    intervalTimer = null
  }
}

function scheduleAutoCheck(enabled: boolean): void {
  clearAutoTimers()
  if (!app.isPackaged || !enabled) return
  firstCheckTimer = setTimeout(() => {
    firstCheckTimer = null
    void checkForUpdates(false)
  }, AUTO_CHECK_DELAY_MS)
  intervalTimer = setInterval(() => {
    void checkForUpdates(false)
  }, AUTO_CHECK_INTERVAL_MS)
}

/** 启动时初始化更新服务（config.update.autoCheck）；打包版才启用 electron-updater */
export function initUpdater(autoCheck: boolean): void {
  const packaged = app.isPackaged
  if (initialized) {
    setState({ type: 'autoCheck', enabled: autoCheck })
    scheduleAutoCheck(autoCheck)
    return
  }
  initialized = true
  state = createInitialUpdateState(app.getVersion(), autoCheck, packaged)
  if (!packaged) {
    log.info('auto update disabled: app is not packaged')
    return
  }
  autoUpdater.autoDownload = false
  autoUpdater.autoInstallOnAppQuit = true
  autoUpdater.allowPrerelease = false
  autoUpdater.allowDowngrade = false
  autoUpdater.logger = {
    info: (message?: unknown) => log.info('[updater]', stringify(message)),
    warn: (message?: unknown) => log.warn('[updater]', stringify(message)),
    error: (message?: unknown) => log.error('[updater]', stringify(message)),
    debug: (message?: unknown) => log.info('[updater:debug]', stringify(message)),
  }
  autoUpdater.setFeedURL({
    provider: 'github',
    owner: UPDATE_REPO.owner,
    repo: UPDATE_REPO.repo,
  })
  attachListeners()
  scheduleAutoCheck(autoCheck)
  log.info('updater initialized', { version: state.currentVersion, autoCheck })
}

function stringify(value: unknown): string {
  if (typeof value === 'string') return value
  if (value instanceof Error) return value.message
  try {
    return JSON.stringify(value)
  } catch {
    return String(value)
  }
}

/** 自动检查开关变化：同步状态并重排定时器（重新开启时立即检查一次） */
export function setAutoCheck(enabled: boolean): void {
  setState({ type: 'autoCheck', enabled })
  scheduleAutoCheck(enabled)
  if (
    enabled &&
    app.isPackaged &&
    (state.phase === 'idle' || state.phase === 'not-available' || state.phase === 'error')
  ) {
    void checkForUpdates(false)
  }
}

/** 检查更新（manual=true 为用户点击；false 为自动检查） */
export async function checkForUpdates(manual = true): Promise<UpdateState> {
  if (!app.isPackaged) return state
  if (state.phase === 'checking' || state.phase === 'downloading' || state.phase === 'downloaded') {
    return state
  }
  log.info('checking for updates', { manual })
  setState({ type: 'checking' })
  armCheckTimeout()
  try {
    await autoUpdater.checkForUpdates()
  } catch (err) {
    handleUpdaterError(err)
  } finally {
    clearCheckTimeout()
  }
  return state
}

/** 下载已发现的新版本（不自动下载，用户确认后才下载） */
export async function downloadUpdate(): Promise<UpdateState> {
  if (!app.isPackaged) return state
  if (state.phase !== 'available' && !(state.phase === 'error' && state.latestVersion)) {
    return state
  }
  log.info('downloading update', { version: state.latestVersion })
  setState({ type: 'progress', percent: 0, transferred: 0, total: 0, bytesPerSecond: 0 })
  downloadToken = new CancellationToken()
  try {
    await autoUpdater.downloadUpdate(downloadToken)
  } catch (err) {
    handleUpdaterError(err)
  } finally {
    downloadToken = null
  }
  return state
}

/** 取消正在进行的下载 */
export function cancelDownload(): UpdateState {
  if (state.phase !== 'downloading') return state
  log.info('cancelling update download')
  downloadToken?.cancel()
  return state
}

/** 退出并静默安装已下载的更新，安装完成后自动重启应用 */
export function installUpdate(): { installing: boolean } {
  if (!app.isPackaged || state.phase !== 'downloaded') return { installing: false }
  log.info('installing update', { version: state.latestVersion })
  setTimeout(() => {
    try {
      autoUpdater.quitAndInstall(true, true)
    } catch (err) {
      handleUpdaterError(err)
    }
  }, INSTALL_DELAY_MS)
  return { installing: true }
}

function isAllowedReleaseUrl(url: string): boolean {
  try {
    const parsed = new URL(url)
    return (
      parsed.protocol === 'https:' &&
      parsed.hostname === 'github.com' &&
      parsed.pathname.startsWith(`/${UPDATE_REPO.owner}/${UPDATE_REPO.repo}/`)
    )
  } catch {
    return false
  }
}

/** 在系统浏览器打开 GitHub 发布页（仅允许本项目仓库地址） */
export async function openReleasePage(): Promise<void> {
  const url = state.releaseUrl && isAllowedReleaseUrl(state.releaseUrl) ? state.releaseUrl : RELEASES_URL
  await shell.openExternal(url)
}

/** 退出前清理定时器 */
export function stopUpdater(): void {
  clearAutoTimers()
  clearCheckTimeout()
}
