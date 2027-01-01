import { useSyncExternalStore } from 'react'
import {
  createSleepTimer,
  normalizeSpeed,
  pickNextFromQueue,
  pickNextInPodcast,
  pickPreviousInPodcast,
  resumePosition,
  type SleepTimerState,
} from '../../../shared/podcast/playback'
import type { Episode } from '../../../shared/podcast/types'

/**
 * 播客播放器（M6，见 docs/02-architecture.md §11.3 / D50、D64）：
 * 模块级 store + 常驻 Audio 元素，组件通过 usePlayer()（useSyncExternalStore）订阅；
 * 进度每 5s 保存（以及暂停 / 切集 / 播完时）；媒体键走 navigator.mediaSession（Windows SMTC）。
 */

export interface PlayerSnapshot {
  episode: Episode | null
  podcastTitle: string
  playing: boolean
  buffering: boolean
  currentTime: number
  duration: number
  speed: number
  error: string | null
  sleepTimer: SleepTimerState | null
  pageOpen: boolean
  /** 当前单集所属节目的单集列表（发布时间倒序），用于上一集/下一集 */
  episodes: Episode[]
  autoNext: boolean
}

const INITIAL: PlayerSnapshot = {
  episode: null,
  podcastTitle: '',
  playing: false,
  buffering: false,
  currentTime: 0,
  duration: 0,
  speed: 1,
  error: null,
  sleepTimer: null,
  pageOpen: false,
  episodes: [],
  autoNext: true,
}

let state: PlayerSnapshot = INITIAL
const listeners = new Set<() => void>()
const audio = new Audio()
audio.preload = 'metadata'

let pendingStartAt = 0
let lastProgressSave = 0
let lastPlayerStateKey = ''
let sleepTimeout: ReturnType<typeof setTimeout> | null = null
let bridgeInitialized = false

function syncPlayerState(): void {
  const episode = state.episode
  const payload = {
    playing: state.playing,
    hasEpisode: episode !== null,
    title: episode ? `${episode.title}${state.podcastTitle !== '' ? ` — ${state.podcastTitle}` : ''}` : '',
  }
  const key = `${payload.playing}|${payload.hasEpisode}|${payload.title}`
  if (key === lastPlayerStateKey) return
  lastPlayerStateKey = key
  window.api.podcast.playerState(payload)
}

function setState(patch: Partial<PlayerSnapshot>): void {
  const prev = state
  state = { ...state, ...patch }
  for (const listener of listeners) listener()
  if (prev.playing !== state.playing || prev.episode !== state.episode) syncPlayerState()
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener)
  return () => {
    listeners.delete(listener)
  }
}

function getSnapshot(): PlayerSnapshot {
  return state
}

export function usePlayer(): PlayerSnapshot {
  return useSyncExternalStore(subscribe, getSnapshot, getSnapshot)
}

/** 播放地址：已下载单集与本地导入单集走本地协议，否则走远程音频地址 */
export function mediaUrlFor(episode: Episode): string {
  return episode.downloaded || episode.localFile
    ? `catchword://media/${episode.id}`
    : episode.audioUrl
}

async function persistProgress(markPlayed: boolean): Promise<void> {
  const episode = state.episode
  if (!episode) return
  const duration = Number.isFinite(audio.duration) && audio.duration > 0 ? audio.duration : state.duration
  const position = Number.isFinite(audio.currentTime) ? audio.currentTime : state.currentTime
  lastProgressSave = Date.now()
  await window.api.podcast.saveProgress({
    episodeId: episode.id,
    positionSec: Math.max(0, position),
    durationSec: Math.max(0, duration),
    ...(markPlayed ? { played: true } : {}),
  })
}

function updateMediaSession(): void {
  const ms = navigator.mediaSession
  const episode = state.episode
  if (!ms || !episode) return
  try {
    ms.metadata = new MediaMetadata({
      title: episode.title,
      artist: state.podcastTitle,
      album: 'Catchword',
      artwork: episode.artworkUrl !== '' ? [{ src: episode.artworkUrl }] : [],
    })
    ms.playbackState = state.playing ? 'playing' : 'paused'
  } catch {
    // 某些环境不支持 MediaMetadata，忽略
  }
}

function updatePositionState(): void {
  const ms = navigator.mediaSession
  if (!ms || typeof ms.setPositionState !== 'function') return
  const duration = Number.isFinite(audio.duration) && audio.duration > 0 ? audio.duration : state.duration
  if (duration <= 0) return
  try {
    ms.setPositionState({
      duration,
      position: Math.min(Math.max(0, audio.currentTime), duration),
      playbackRate: audio.playbackRate > 0 ? audio.playbackRate : 1,
    })
  } catch {
    // 忽略非法位置状态
  }
}

async function safePlay(): Promise<void> {
  try {
    await audio.play()
  } catch (err) {
    if (err instanceof DOMException && err.name === 'AbortError') return
    setState({ error: '播放失败：请检查音频地址或稍后重试', playing: false, buffering: false })
  }
}

async function loadPlaybackSettings(): Promise<{ defaultSpeed: number; autoNext: boolean }> {
  const res = await window.api.settings.get()
  if (!res.ok) return { defaultSpeed: normalizeSpeed(state.speed), autoNext: state.autoNext }
  return { defaultSpeed: normalizeSpeed(res.data.podcast.defaultSpeed), autoNext: res.data.podcast.autoNext }
}

async function podcastTitleFor(podcastId: string, fallback: string): Promise<string> {
  const res = await window.api.podcast.list()
  if (!res.ok) return fallback
  return res.data.find((item) => item.id === podcastId)?.title ?? fallback
}

/** 播放指定单集（同一单集再次调用：暂停中则继续播放） */
export async function playEpisode(
  episode: Episode,
  podcastTitle: string,
  options: { startAt?: number } = {},
): Promise<void> {
  if (state.episode?.id === episode.id && state.error === null) {
    if (audio.paused) await safePlay()
    return
  }
  if (state.episode) void persistProgress(false)

  const settings = await loadPlaybackSettings()
  let startAt = options.startAt ?? 0
  if (options.startAt === undefined) {
    const detail = await window.api.podcast.episode(episode.id)
    if (detail.ok) startAt = resumePosition(detail.data.progress)
  }

  let episodes = state.episodes
  if (state.episode?.podcastId !== episode.podcastId || episodes.length === 0) {
    const list = await window.api.podcast.episodes(episode.podcastId)
    episodes = list.ok ? list.data : []
  }

  pendingStartAt = startAt
  lastProgressSave = Date.now()
  setState({
    episode,
    podcastTitle,
    episodes,
    currentTime: startAt,
    duration: episode.durationSec,
    error: null,
    buffering: true,
    speed: settings.defaultSpeed,
    autoNext: settings.autoNext,
    sleepTimer: state.sleepTimer,
  })
  audio.src = mediaUrlFor(episode)
  audio.playbackRate = settings.defaultSpeed
  audio.load()
  updateMediaSession()
  await safePlay()
}

export function togglePlay(): void {
  if (!state.episode) return
  if (audio.paused) void safePlay()
  else audio.pause()
}

export function seekTo(seconds: number): void {
  if (!state.episode) return
  const max = Number.isFinite(audio.duration) && audio.duration > 0 ? audio.duration : state.duration
  const target = Math.min(Math.max(0, seconds), Math.max(0, max))
  try {
    audio.currentTime = target
  } catch {
    return
  }
  setState({ currentTime: target })
  updatePositionState()
}

export function seekBy(deltaSec: number): void {
  if (!state.episode) return
  seekTo(audio.currentTime + deltaSec)
}

export function setSpeed(speed: number): void {
  const next = normalizeSpeed(speed)
  audio.playbackRate = next
  setState({ speed: next })
  void window.api.settings.update({ podcast: { defaultSpeed: next } })
}

/** 下一集：稍后听队列优先，其次同节目的下一集（更早的一集） */
export async function next(): Promise<void> {
  const current = state.episode
  if (!current) return
  const queueRes = await window.api.podcast.queueList()
  const queue = queueRes.ok ? queueRes.data : []
  const queuedId = pickNextFromQueue(queue, current.id)
  if (queuedId) {
    const detail = await window.api.podcast.episode(queuedId)
    if (detail.ok) {
      await window.api.podcast.queueRemove(queuedId)
      const title = await podcastTitleFor(detail.data.episode.podcastId, state.podcastTitle)
      await playEpisode(detail.data.episode, title)
      return
    }
  }
  const nextEpisode = pickNextInPodcast(state.episodes, current.id)
  if (nextEpisode) {
    await playEpisode(nextEpisode, state.podcastTitle)
    return
  }
  audio.pause()
  setState({ playing: false })
}

/** 上一集：同节目的上一集（更新的一集）；没有则回到开头 */
export async function previous(): Promise<void> {
  const current = state.episode
  if (!current) return
  const prevEpisode = pickPreviousInPodcast(state.episodes, current.id)
  if (prevEpisode) {
    await playEpisode(prevEpisode, state.podcastTitle)
    return
  }
  seekTo(0)
}

function clearSleepTimeout(): void {
  if (sleepTimeout !== null) {
    clearTimeout(sleepTimeout)
    sleepTimeout = null
  }
}

/** 睡眠定时：null 关闭 / 'end' 播完本集停 / 分钟数（15/30/45/60） */
export function setSleepTimer(option: number | 'end' | null): void {
  clearSleepTimeout()
  if (option === null) {
    setState({ sleepTimer: null })
    return
  }
  if (option === 'end') {
    setState({ sleepTimer: { mode: 'end', endsAt: null } })
    return
  }
  const timer = createSleepTimer(option, Date.now())
  setState({ sleepTimer: timer })
  sleepTimeout = setTimeout(() => {
    sleepTimeout = null
    audio.pause()
    setState({ sleepTimer: null })
  }, option * 60_000)
}

export function openPage(): void {
  setState({ pageOpen: true })
}

export function closePage(): void {
  setState({ pageOpen: false })
}

/** 按单集 id 播放（生词本「去听原句」等入口用）；startAtSec 为起始秒数 */
export async function playEpisodeById(episodeId: string, startAtSec?: number): Promise<void> {
  const detail = await window.api.podcast.episode(episodeId)
  if (!detail.ok) return
  const episode = detail.data.episode
  const title = await podcastTitleFor(episode.podcastId, state.podcastTitle)
  await playEpisode(episode, title, startAtSec !== undefined ? { startAt: startAtSec } : {})
}

async function handleEnded(): Promise<void> {
  await persistProgress(true)
  if (state.sleepTimer?.mode === 'end') {
    clearSleepTimeout()
    setState({ playing: false, sleepTimer: null, currentTime: state.duration })
    return
  }
  if (state.autoNext) {
    await next()
    return
  }
  setState({ playing: false })
}

audio.addEventListener('loadedmetadata', () => {
  const duration = Number.isFinite(audio.duration) ? audio.duration : state.duration
  setState({ duration })
  if (pendingStartAt > 0) {
    const target = duration > 0 ? Math.min(pendingStartAt, Math.max(0, duration - 1)) : pendingStartAt
    try {
      audio.currentTime = target
    } catch {
      // 忽略定位失败
    }
    pendingStartAt = 0
  }
  updatePositionState()
})

audio.addEventListener('durationchange', () => {
  if (Number.isFinite(audio.duration) && audio.duration > 0) setState({ duration: audio.duration })
})

audio.addEventListener('timeupdate', () => {
  const current = Number.isFinite(audio.currentTime) ? audio.currentTime : 0
  setState({ currentTime: current })
  updatePositionState()
  if (!audio.paused && Date.now() - lastProgressSave >= 5000) {
    lastProgressSave = Date.now()
    void persistProgress(false)
  }
})

audio.addEventListener('play', () => {
  setState({ playing: true, buffering: false })
  updateMediaSession()
})

audio.addEventListener('pause', () => {
  setState({ playing: false })
  updateMediaSession()
  if (state.episode && audio.currentTime > 0) void persistProgress(false)
})

audio.addEventListener('waiting', () => setState({ buffering: true }))
audio.addEventListener('playing', () => setState({ buffering: false, error: null }))
audio.addEventListener('ended', () => {
  void handleEnded()
})
audio.addEventListener('error', () => {
  if (!state.episode) return
  setState({ error: '播放失败：音频地址可能已失效或格式不支持', playing: false, buffering: false })
})

function registerMediaSessionHandlers(): void {
  const ms = navigator.mediaSession
  if (!ms) return
  const handlers: Array<[MediaSessionAction, MediaSessionActionHandler]> = [
    ['play', () => void safePlay()],
    ['pause', () => audio.pause()],
    ['seekto', (details) => {
      if (typeof details.seekTime === 'number') seekTo(details.seekTime)
    }],
    ['seekbackward', (details) => seekBy(-(details.seekOffset ?? 15))],
    ['seekforward', (details) => seekBy(details.seekOffset ?? 15)],
    ['nexttrack', () => void next()],
    ['previoustrack', () => void previous()],
  ]
  for (const [action, handler] of handlers) {
    try {
      ms.setActionHandler(action, handler)
    } catch {
      // 个别动作在部分平台不支持
    }
  }
}

/** 应用启动时调用一次：注册托盘播放指令监听与媒体键处理器 */
export function initPlayerBridge(): void {
  if (bridgeInitialized) return
  bridgeInitialized = true
  registerMediaSessionHandlers()
  window.api.podcast.onPlayerCommand((cmd) => {
    if (cmd.action === 'toggle') togglePlay()
    else if (cmd.action === 'next') void next()
    else if (cmd.action === 'previous') void previous()
  })
  window.addEventListener('beforeunload', () => {
    if (state.episode) void persistProgress(false)
  })
}
