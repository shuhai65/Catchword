import { describe, expect, it } from 'vitest'
import {
  PLAYBACK_SPEEDS,
  createSleepTimer,
  isPlayedEnough,
  normalizeSpeed,
  pickNextFromQueue,
  pickNextInPodcast,
  pickPreviousInPodcast,
  resumePosition,
  shouldAutoMarkPlayed,
  sleepTimerRemainingMs,
} from '../../src/shared/podcast/playback'
import type { Episode, QueueEntry } from '../../src/shared/podcast/types'

function episode(id: string, publishedAt: string): Episode {
  return {
    id,
    podcastId: 'p1',
    guid: id,
    title: `Ep ${id}`,
    description: '',
    audioUrl: `https://example.com/${id}.mp3`,
    pageUrl: '',
    artworkUrl: '',
    durationSec: 100,
    publishedAt,
    transcriptUrl: '',
    transcriptType: '',
    played: false,
    playedAt: '',
    hasTranscript: false,
    downloaded: false,
    localFile: false,
  }
}

function queueEntry(episodeId: string, position: number): QueueEntry {
  return {
    episodeId,
    position,
    addedAt: '2026-12-27T00:00:00.000Z',
    title: `Ep ${episodeId}`,
    podcastTitle: 'Test',
    artworkUrl: '',
    durationSec: 100,
  }
}

describe('播客播放纯函数（shared/podcast/playback.ts）', () => {
  it('已听判定：≥ 95% 才算，duration 未知或 position 为 0 不算', () => {
    expect(isPlayedEnough(95, 100)).toBe(true)
    expect(isPlayedEnough(94.9, 100)).toBe(false)
    expect(isPlayedEnough(0, 0)).toBe(false)
    expect(isPlayedEnough(50, 0)).toBe(false)
    expect(shouldAutoMarkPlayed(10, 100, true)).toBe(true)
    expect(shouldAutoMarkPlayed(10, 100, false)).toBe(false)
    expect(shouldAutoMarkPlayed(96, 100, false)).toBe(true)
  })

  it('队列优先：取第一个不是当前集的条目（按 position 排序）', () => {
    const queue = [queueEntry('b', 2), queueEntry('a', 0), queueEntry('c', 1)]
    expect(pickNextFromQueue(queue, 'a')).toBe('c')
    expect(pickNextFromQueue(queue, 'c')).toBe('a')
    expect(pickNextFromQueue([queueEntry('a', 0)], 'a')).toBeNull()
    expect(pickNextFromQueue([], 'a')).toBeNull()
  })

  it('同节目下一集 / 上一集：按发布时间倒序列表取相邻条目', () => {
    const episodes = [episode('e3', '2026-01-03'), episode('e2', '2026-01-02'), episode('e1', '2026-01-01')]
    expect(pickNextInPodcast(episodes, 'e3')?.id).toBe('e2')
    expect(pickNextInPodcast(episodes, 'e2')?.id).toBe('e1')
    expect(pickNextInPodcast(episodes, 'e1')).toBeNull()
    expect(pickNextInPodcast(episodes, 'unknown')).toBeNull()
    expect(pickPreviousInPodcast(episodes, 'e1')?.id).toBe('e2')
    expect(pickPreviousInPodcast(episodes, 'e3')).toBeNull()
  })

  it('睡眠定时：分钟模式剩余时间、播完本集停、到点归零', () => {
    const timer = createSleepTimer(15, 1_000_000)
    expect(timer).toEqual({ mode: 'minutes', endsAt: 1_000_000 + 15 * 60_000 })
    expect(sleepTimerRemainingMs(timer, 1_000_000)).toBe(15 * 60_000)
    expect(sleepTimerRemainingMs(timer, timer.endsAt! + 5000)).toBe(0)
    expect(sleepTimerRemainingMs({ mode: 'end', endsAt: null }, 1_000_000)).toBeNull()
    expect(sleepTimerRemainingMs(null, 1_000_000)).toBeNull()
    expect(createSleepTimer(0, 0).endsAt).toBe(60_000)
  })

  it('倍速档位与断点续播位置', () => {
    expect([...PLAYBACK_SPEEDS]).toEqual([0.75, 1, 1.25, 1.5, 1.75, 2, 2.5])
    expect(normalizeSpeed(1.5)).toBe(1.5)
    expect(normalizeSpeed(1.3)).toBe(1)
    expect(resumePosition(null)).toBe(0)
    expect(resumePosition({ positionSec: 42, durationSec: 100 })).toBe(42)
    expect(resumePosition({ positionSec: 96, durationSec: 100 })).toBe(0)
    expect(resumePosition({ positionSec: 42, durationSec: 0 })).toBe(42)
    expect(resumePosition({ positionSec: -3, durationSec: 100 })).toBe(0)
  })
})
