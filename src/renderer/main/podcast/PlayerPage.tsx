import { useCallback, useEffect, useRef, useState } from 'react'
import { PLAYBACK_SPEEDS, sleepTimerRemainingMs } from '../../../shared/podcast/playback'
import type { QueueEntry } from '../../../shared/podcast/types'
import { formatDate, formatDuration } from '../format'
import { SummaryPanel } from './SummaryPanel'
import { TranscriptView } from './TranscriptView'
import {
  closePage,
  next,
  playEpisode,
  previous,
  seekBy,
  seekTo,
  setSleepTimer,
  setSpeed,
  togglePlay,
  usePlayer,
} from './player'

interface PlayerPageProps {
  onBack: () => void
}

const SPLIT_STORAGE_KEY = 'catchword.player.split'
const SPLIT_DEFAULT = 58
const SPLIT_MIN = 36
const SPLIT_MAX = 72

function clampSplit(value: number): number {
  return Math.min(SPLIT_MAX, Math.max(SPLIT_MIN, value))
}

function loadSplit(): number {
  try {
    const raw = window.localStorage.getItem(SPLIT_STORAGE_KEY)
    if (raw === null) return SPLIT_DEFAULT
    const parsed = Number(raw)
    return Number.isFinite(parsed) ? clampSplit(parsed) : SPLIT_DEFAULT
  } catch {
    return SPLIT_DEFAULT
  }
}

const SLEEP_OPTIONS: Array<{ value: string; label: string }> = [
  { value: '', label: '关' },
  { value: '15', label: '15 分钟' },
  { value: '30', label: '30 分钟' },
  { value: '45', label: '45 分钟' },
  { value: '60', label: '60 分钟' },
  { value: 'end', label: '播完本集' },
]

function sleepOptionValue(
  timer: { mode: 'minutes' | 'end'; endsAt: number | null } | null,
): string {
  if (!timer) return ''
  if (timer.mode === 'end') return 'end'
  if (timer.endsAt === null) return ''
  const minutes = Math.round((timer.endsAt - Date.now()) / 60_000)
  const matched = SLEEP_OPTIONS.find(
    (item) =>
      item.value !== '' && item.value !== 'end' && Math.abs(Number(item.value) - minutes) <= 1,
  )
  return matched ? matched.value : ''
}

/** 播放页（M6，见 docs/01-product.md §8.3.3）：封面 / 进度 / 控制 / 睡眠定时 / 稍后听 / 队列 */
export function PlayerPage({ onBack }: PlayerPageProps): React.JSX.Element {
  const player = usePlayer()
  const episode = player.episode
  const [queue, setQueue] = useState<QueueEntry[]>([])
  const [now, setNow] = useState(() => Date.now())
  const [message, setMessage] = useState<string | null>(null)
  const [split, setSplit] = useState<number>(() => loadSplit())
  const [resizing, setResizing] = useState(false)
  const splitRef = useRef(split)
  splitRef.current = split
  const pageRef = useRef<HTMLElement | null>(null)

  const refreshQueue = useCallback(async (): Promise<void> => {
    const res = await window.api.podcast.queueList()
    if (res.ok) setQueue(res.data)
  }, [])

  useEffect(() => {
    void refreshQueue()
  }, [refreshQueue, episode?.id])

  useEffect(() => {
    if (!player.sleepTimer || player.sleepTimer.mode !== 'minutes') return
    const timer = setInterval(() => setNow(Date.now()), 1000)
    return () => clearInterval(timer)
  }, [player.sleepTimer])

  // 进入播放页 / 切换单集时把外层滚动容器回到顶部（列表页滚动位置不复用）
  useEffect(() => {
    const container = pageRef.current?.closest('.content')
    if (container instanceof HTMLElement) container.scrollTop = 0
  }, [episode?.id])

  // 播放快捷键：空格播放/暂停，←/→ ±5 秒，Shift + ←/→ ±15 秒（输入框 / 下拉框聚焦时不拦截）
  useEffect(() => {
    if (!episode) return
    const onKeyDown = (event: KeyboardEvent): void => {
      if (event.defaultPrevented || event.ctrlKey || event.metaKey || event.altKey) return
      const target = event.target as HTMLElement | null
      if (
        target &&
        (target.tagName === 'INPUT' ||
          target.tagName === 'TEXTAREA' ||
          target.tagName === 'SELECT' ||
          target.isContentEditable)
      ) {
        return
      }
      if (event.code === 'Space') {
        event.preventDefault()
        togglePlay()
        return
      }
      if (event.key === 'ArrowLeft') {
        event.preventDefault()
        seekBy(event.shiftKey ? -15 : -5)
        return
      }
      if (event.key === 'ArrowRight') {
        event.preventDefault()
        seekBy(event.shiftKey ? 15 : 5)
      }
    }
    window.addEventListener('keydown', onKeyDown)
    return () => window.removeEventListener('keydown', onKeyDown)
  }, [episode])

  function saveSplit(value: number): void {
    try {
      window.localStorage.setItem(SPLIT_STORAGE_KEY, String(Math.round(value)))
    } catch {
      // 忽略存储失败（隐私模式等），仅本次生效
    }
  }

  function startResize(event: React.PointerEvent<HTMLDivElement>): void {
    event.preventDefault()
    const container = event.currentTarget.parentElement
    if (!container) return
    const rect = container.getBoundingClientRect()
    setResizing(true)
    const onMove = (moveEvent: PointerEvent): void => {
      const next = clampSplit(((rect.right - moveEvent.clientX) / rect.width) * 100)
      setSplit(next)
    }
    const onUp = (): void => {
      setResizing(false)
      saveSplit(splitRef.current)
      window.removeEventListener('pointermove', onMove)
      window.removeEventListener('pointerup', onUp)
    }
    window.addEventListener('pointermove', onMove)
    window.addEventListener('pointerup', onUp)
  }

  function resetSplit(): void {
    setSplit(SPLIT_DEFAULT)
    saveSplit(SPLIT_DEFAULT)
  }

  const back = (): void => {
    closePage()
    onBack()
  }

  if (!episode) {
    return (
      <section className="podcast-page">
        <div className="player-page-head">
          <button className="btn" onClick={back}>
            ← 返回列表
          </button>
        </div>
        <div className="placeholder">还没有正在播放的单集。回到列表点一集的「播放」开始收听。</div>
      </section>
    )
  }

  const duration = player.duration > 0 ? player.duration : episode.durationSec
  const inQueue = queue.some((item) => item.episodeId === episode.id)
  const remainingMs = sleepTimerRemainingMs(player.sleepTimer, now)
  const speeds = PLAYBACK_SPEEDS as readonly number[]

  async function toggleQueue(): Promise<void> {
    if (!episode) return
    const res = inQueue
      ? await window.api.podcast.queueRemove(episode.id)
      : await window.api.podcast.queueAdd(episode.id)
    if (res.ok) setQueue(res.data)
    else setMessage(res.error.message)
  }

  async function playFromQueue(item: QueueEntry): Promise<void> {
    const detail = await window.api.podcast.episode(item.episodeId)
    if (!detail.ok) {
      setMessage(detail.error.message)
      return
    }
    await window.api.podcast.queueRemove(item.episodeId)
    await playEpisode(detail.data.episode, item.podcastTitle)
    void refreshQueue()
  }

  async function removeFromQueue(item: QueueEntry): Promise<void> {
    const res = await window.api.podcast.queueRemove(item.episodeId)
    if (res.ok) setQueue(res.data)
  }

  return (
    <section className="podcast-page player-page" ref={pageRef}>
      <div
        className={resizing ? 'player-layout resizing' : 'player-layout'}
        style={{ gridTemplateColumns: `minmax(0, ${100 - split}fr) 12px minmax(0, ${split}fr)` }}
      >
        <div className="player-main">
          <div className="player-panel">
            <div className="player-topline">
              <button className="btn btn-sm" onClick={back}>
                ← 返回列表
              </button>
              <span className="meta-text">正在播放</span>
            </div>
            <div className="player-hero">
              {episode.artworkUrl !== '' ? (
                <img className="player-cover" src={episode.artworkUrl} alt="" />
              ) : (
                <span className="player-cover player-cover-fallback">播</span>
              )}
              <div className="player-meta">
                <h1 className="player-title">{episode.title}</h1>
                <span className="player-podcast">{player.podcastTitle}</span>
                <span className="meta-text">
                  {episode.localFile
                    ? '本地音频'
                    : episode.publishedAt !== ''
                      ? formatDate(episode.publishedAt)
                      : '日期未知'}
                  {episode.durationSec > 0 ? ` · ${formatDuration(episode.durationSec)}` : ''}
                  {episode.downloaded ? ' · 已下载（本地播放）' : ''}
                </span>
              </div>
            </div>

            <div className="player-transport">
              <div className="player-progress">
                <input
                  className="player-range"
                  type="range"
                  min={0}
                  max={Math.max(1, Math.round(duration))}
                  step={1}
                  value={Math.min(Math.round(player.currentTime), Math.round(duration))}
                  aria-label="播放进度"
                  onChange={(event) => seekTo(Number(event.target.value))}
                />
                <div className="player-times meta-text">
                  <span>{formatDuration(player.currentTime) || '0:00'}</span>
                  <span>
                    {player.buffering ? '缓冲中…' : ''} {formatDuration(duration) || '0:00'}
                  </span>
                </div>
              </div>

              <div className="player-controls">
                <button
                  className="player-icon-btn"
                  aria-label="上一集"
                  title="上一集"
                  onClick={() => void previous()}
                >
                  ⏮
                </button>
                <button
                  className="player-icon-btn"
                  aria-label="后退 15 秒"
                  title="后退 15 秒"
                  onClick={() => seekBy(-15)}
                >
                  -15s
                </button>
                <button
                  className="player-icon-btn primary big"
                  aria-label={player.playing ? '暂停' : '播放'}
                  title={player.playing ? '暂停' : '播放'}
                  onClick={togglePlay}
                >
                  {player.playing ? '⏸' : '▶'}
                </button>
                <button
                  className="player-icon-btn"
                  aria-label="前进 15 秒"
                  title="前进 15 秒"
                  onClick={() => seekBy(15)}
                >
                  +15s
                </button>
                <button
                  className="player-icon-btn"
                  aria-label="下一集"
                  title="下一集"
                  onClick={() => void next()}
                >
                  ⏭
                </button>
              </div>

              <div className="player-options">
                <label className="player-option">
                  <span className="field-label">倍速</span>
                  <select
                    className="input"
                    value={player.speed}
                    onChange={(event) => setSpeed(Number(event.target.value))}
                  >
                    {speeds.map((speed) => (
                      <option key={speed} value={speed}>
                        {speed}x
                      </option>
                    ))}
                  </select>
                </label>
                <label className="player-option">
                  <span className="field-label">
                    睡眠定时
                    {remainingMs !== null
                      ? `（剩余 ${formatDuration(Math.ceil(remainingMs / 1000)) || '0:00'}）`
                      : ''}
                  </span>
                  <select
                    className="input"
                    value={sleepOptionValue(player.sleepTimer)}
                    onChange={(event) => {
                      const value = event.target.value
                      setSleepTimer(value === '' ? null : value === 'end' ? 'end' : Number(value))
                    }}
                  >
                    {SLEEP_OPTIONS.map((item) => (
                      <option key={item.value} value={item.value}>
                        {item.label}
                      </option>
                    ))}
                  </select>
                </label>
                <div className="player-option">
                  <span className="field-label">稍后听</span>
                  <button
                    className={inQueue ? 'btn active' : 'btn'}
                    onClick={() => void toggleQueue()}
                  >
                    {inQueue ? '已在稍后听（点击移出）' : '加入稍后听'}
                  </button>
                </div>
              </div>
              <div className="player-shortcut-hint meta-text">
                空格 播放/暂停 · ←/→ ±5 秒 · Shift+←/→ ±15 秒
              </div>
            </div>

            {player.error && (
              <p className="msg warn">
                {player.error}
                <button
                  className="link-btn"
                  onClick={() =>
                    void playEpisode(episode, player.podcastTitle, { startAt: player.currentTime })
                  }
                >
                  重试
                </button>
              </p>
            )}
            {message && <p className="msg warn">{message}</p>}

            <SummaryPanel episodeId={episode.id} />
          </div>

          <div className="podcast-panel player-queue">
            <h2>稍后听队列（{queue.length}）</h2>
            {queue.length === 0 ? (
              <p className="meta-text">
                队列是空的。在播放页点「加入稍后听」，播完当前集后会优先播放队列里的单集。
              </p>
            ) : (
              <ul className="episode-list">
                {queue.map((item) => (
                  <li key={item.episodeId} className="episode-item">
                    <div className="episode-main">
                      <span className="episode-title">{item.title}</span>
                      <span className="episode-meta meta-text">
                        {item.podcastTitle}
                        {item.durationSec > 0 ? ` · ${formatDuration(item.durationSec)}` : ''}
                      </span>
                    </div>
                    <div className="episode-tags">
                      <button className="btn" onClick={() => void playFromQueue(item)}>
                        播放
                      </button>
                      <button className="btn" onClick={() => void removeFromQueue(item)}>
                        移除
                      </button>
                    </div>
                  </li>
                ))}
              </ul>
            )}
          </div>
        </div>

        <div
          className="player-splitter"
          role="separator"
          aria-orientation="vertical"
          aria-label="调整字幕区宽度（双击恢复默认）"
          title="拖动调整字幕区宽度，双击恢复默认"
          onPointerDown={startResize}
          onDoubleClick={resetSplit}
        >
          <span className="player-splitter-grip" />
        </div>

        <aside className="player-side">
          <div className="podcast-panel player-transcript-panel">
            <TranscriptView episodeId={episode.id} currentTimeSec={player.currentTime} />
          </div>
        </aside>
      </div>
    </section>
  )
}
