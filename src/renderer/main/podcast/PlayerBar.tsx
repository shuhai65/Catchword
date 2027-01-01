import { PLAYBACK_SPEEDS } from '../../../shared/podcast/playback'
import { formatDuration } from '../format'
import { useAsrJob } from './asr-job'
import { next, openPage, previous, setSpeed, togglePlay, usePlayer } from './player'

interface PlayerBarProps {
  /** 展开播放页（由 App 切到「播客」标签并打开播放页） */
  onExpand: () => void
}

/** 主窗底部常驻播放条（M6，见 docs/01-product.md §8.3.1）：有当前单集时显示 */
export function PlayerBar({ onExpand }: PlayerBarProps): React.JSX.Element | null {
  const player = usePlayer()
  const episode = player.episode
  const asrJob = useAsrJob()
  if (!episode) return null

  const duration = player.duration > 0 ? player.duration : episode.durationSec
  const percent = duration > 0 ? Math.min(100, (player.currentTime / duration) * 100) : 0
  const asrRunning = asrJob?.status === 'running'
  const asrLabel =
    asrJob && asrRunning
      ? asrJob.phase === 'preparing'
        ? '本机识别中（准备音频）'
        : asrJob.total > 0
          ? `本机识别中 ${Math.min(99, Math.round((asrJob.done / asrJob.total) * 100))}%`
          : '本机识别中（启动中）'
      : ''
  const speeds = PLAYBACK_SPEEDS as readonly number[]
  const speedIndex = speeds.indexOf(player.speed)
  const cycleSpeed = (): void => {
    setSpeed(speeds[(speedIndex + 1) % speeds.length])
  }

  return (
    <footer className="player-bar" data-testid="player-bar">
      <div className="player-bar-progress">
        <div className="player-bar-progress-fill" style={{ width: `${percent}%` }} />
      </div>
      <button className="player-bar-main" onClick={onExpand} title="展开播放页">
        {episode.artworkUrl !== '' ? (
          <img className="player-bar-cover" src={episode.artworkUrl} alt="" />
        ) : (
          <span className="player-bar-cover player-bar-cover-fallback">播</span>
        )}
        <span className="player-bar-title">
          <span className="player-bar-episode">{episode.title}</span>
          <span className="player-bar-podcast">
            {player.podcastTitle}
            {player.buffering ? ' · 缓冲中…' : ''}
            {asrLabel !== '' ? ` · ${asrLabel}` : ''}
          </span>
        </span>
      </button>
      <span className="player-bar-time meta-text">
        {formatDuration(player.currentTime) || '0:00'} / {formatDuration(duration) || '0:00'}
      </span>
      <div className="player-bar-controls">
        <button className="player-icon-btn" aria-label="上一集" title="上一集" onClick={() => void previous()}>
          ⏮
        </button>
        <button
          className="player-icon-btn primary"
          aria-label={player.playing ? '暂停' : '播放'}
          title={player.playing ? '暂停' : '播放'}
          onClick={togglePlay}
        >
          {player.playing ? '⏸' : '▶'}
        </button>
        <button className="player-icon-btn" aria-label="下一集" title="下一集" onClick={() => void next()}>
          ⏭
        </button>
        <button className="player-speed-btn" title="切换倍速" onClick={cycleSpeed}>
          {player.speed}x
        </button>
        <button className="player-icon-btn" aria-label="展开播放页" title="展开播放页" onClick={() => { openPage(); onExpand() }}>
          ⌃
        </button>
      </div>
    </footer>
  )
}
