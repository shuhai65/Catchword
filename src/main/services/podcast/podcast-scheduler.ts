import { IPC } from '../../../shared/ipc'
import { getSettings } from '../settings-service'
import { log } from '../logger'
import * as wm from '../../windows/window-manager'
import { refreshPodcasts } from './feed-service'

const STARTUP_REFRESH_DELAY_MS = 4000

let intervalTimer: NodeJS.Timeout | null = null
let startupTimer: NodeJS.Timeout | null = null

async function runRefresh(): Promise<void> {
  try {
    const res = await refreshPodcasts()
    if (res.updated > 0) wm.broadcast(IPC.podcastChanged, { reason: 'feed' })
  } catch (err) {
    log.warn('scheduled podcast refresh failed', { err: String(err) })
  }
}

/**
 * 启动/设置变更时（重新）安排订阅刷新（见 docs/01-product.md §8.3.2）：
 * 启动后延迟 4s 刷新一次（refreshOnStart），之后每 autoRefreshHours 小时刷新一次（0 = 不自动刷新）。
 */
export function startPodcastRefreshScheduler(): void {
  stopPodcastRefreshScheduler()
  const { podcast } = getSettings()
  if (podcast.refreshOnStart) {
    startupTimer = setTimeout(() => {
      startupTimer = null
      void runRefresh()
    }, STARTUP_REFRESH_DELAY_MS)
  }
  if (podcast.autoRefreshHours > 0) {
    intervalTimer = setInterval(() => void runRefresh(), podcast.autoRefreshHours * 3600 * 1000)
  }
}

export function stopPodcastRefreshScheduler(): void {
  if (startupTimer) {
    clearTimeout(startupTimer)
    startupTimer = null
  }
  if (intervalTimer) {
    clearInterval(intervalTimer)
    intervalTimer = null
  }
}
