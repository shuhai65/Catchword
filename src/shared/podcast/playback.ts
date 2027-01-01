import type { Episode, QueueEntry } from './types'

/** 播放相关纯函数（见 docs/04-contracts.md §10 / 05 §8 M6 T-609） */

export const PLAYBACK_SPEEDS = [0.75, 1, 1.25, 1.5, 1.75, 2, 2.5] as const

/** 已听判定阈值：播放进度 ≥ 95% 视为已听 */
export const PLAYED_RATIO = 0.95

export type SleepTimerMode = 'minutes' | 'end'

export interface SleepTimerState {
  mode: SleepTimerMode
  /** mode = 'minutes' 时的到期时间戳（ms）；mode = 'end' 为 null */
  endsAt: number | null
}

/** 进度是否达到「已听」阈值（duration 未知时不算） */
export function isPlayedEnough(positionSec: number, durationSec: number): boolean {
  if (!Number.isFinite(positionSec) || !Number.isFinite(durationSec) || durationSec <= 0) return false
  if (positionSec <= 0) return false
  return positionSec / durationSec >= PLAYED_RATIO
}

/** 播完后自动标已听：ended 或进度 ≥ 95% */
export function shouldAutoMarkPlayed(positionSec: number, durationSec: number, ended: boolean): boolean {
  return ended || isPlayedEnough(positionSec, durationSec)
}

/** 队列优先：取队列里第一个不是当前正在播的单集 */
export function pickNextFromQueue(queue: QueueEntry[], currentEpisodeId: string): string | null {
  const sorted = [...queue].sort((a, b) => a.position - b.position)
  const found = sorted.find((item) => item.episodeId !== currentEpisodeId)
  return found ? found.episodeId : null
}

/** 同节目下一集：episodes 按发布时间倒序（最新在前），下一集 = 当前集的下一条（更早的一集） */
export function pickNextInPodcast(episodes: Episode[], currentEpisodeId: string): Episode | null {
  const index = episodes.findIndex((ep) => ep.id === currentEpisodeId)
  if (index < 0) return null
  return episodes[index + 1] ?? null
}

/** 同节目上一集：当前集的上一条（更新的一集）；没有则返回 null（由调用方决定回到开头） */
export function pickPreviousInPodcast(episodes: Episode[], currentEpisodeId: string): Episode | null {
  const index = episodes.findIndex((ep) => ep.id === currentEpisodeId)
  if (index <= 0) return null
  return episodes[index - 1] ?? null
}

/** 睡眠定时剩余毫秒：minutes 模式返回 max(0, endsAt - now)；end 模式返回 null（播完本集停） */
export function sleepTimerRemainingMs(timer: SleepTimerState | null, now: number): number | null {
  if (!timer || timer.mode !== 'minutes' || timer.endsAt === null) return null
  return Math.max(0, timer.endsAt - now)
}

/** 新建 minutes 睡眠定时 */
export function createSleepTimer(minutes: number, now: number): SleepTimerState {
  return { mode: 'minutes', endsAt: now + Math.max(1, minutes) * 60_000 }
}

/** 倍速归一：不在档位内回退到 1 */
export function normalizeSpeed(speed: number): number {
  return (PLAYBACK_SPEEDS as readonly number[]).includes(speed) ? speed : 1
}

/** 断点续播位置：进度有效且未到已听阈值时返回 positionSec，否则从 0 开始 */
export function resumePosition(progress: { positionSec: number; durationSec: number } | null): number {
  if (!progress) return 0
  if (!Number.isFinite(progress.positionSec) || progress.positionSec < 0) return 0
  if (progress.durationSec > 0 && isPlayedEnough(progress.positionSec, progress.durationSec)) return 0
  return progress.positionSec
}
