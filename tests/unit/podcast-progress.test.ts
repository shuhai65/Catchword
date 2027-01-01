import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { closeDb, getDb, initDb } from '../../src/main/db/connection'
import {
  addQueue,
  listQueue,
  removeQueue,
  saveProgress,
} from '../../src/main/services/podcast/progress-service'
import { AppError } from '../../src/shared/errors'

let dir = ''

function setup(): void {
  dir = mkdtempSync(join(tmpdir(), 'catchword-progress-'))
  initDb(join(dir, 'catchword.db'))
  const db = getDb()
  db.prepare(
    "INSERT INTO podcasts (id, feed_url, title) VALUES ('p1', 'https://example.com/feed.xml', 'Test Show')",
  ).run()
  const insert = db.prepare(
    'INSERT INTO episodes (id, podcast_id, title, audio_url, duration_sec, published_at) VALUES (?, ?, ?, ?, ?, ?)',
  )
  insert.run('e1', 'p1', 'Ep 1', 'https://cdn.example.com/1.mp3', 100, '2026-01-03T00:00:00.000Z')
  insert.run('e2', 'p1', 'Ep 2', 'https://cdn.example.com/2.mp3', 100, '2026-01-02T00:00:00.000Z')
  insert.run('e3', 'p1', 'Ep 3', 'https://cdn.example.com/3.mp3', 100, '2026-01-01T00:00:00.000Z')
}

afterEach(() => {
  closeDb()
  if (dir !== '') {
    rmSync(dir, { recursive: true, force: true })
    dir = ''
  }
})

function playedOf(episodeId: string): number {
  const row = getDb().prepare('SELECT played FROM episodes WHERE id = ?').get(episodeId) as unknown as { played: number }
  return row.played
}

describe('播放进度与已听状态（progress-service）', () => {
  it('保存进度：写入 episode_progress；进度 < 95% 不标已听', () => {
    setup()
    const res = saveProgress({ episodeId: 'e1', positionSec: 30, durationSec: 100 })
    expect(res).toEqual({ saved: true, played: false, playedChanged: false })
    const row = getDb()
      .prepare('SELECT position_sec, duration_sec FROM episode_progress WHERE episode_id = ?')
      .get('e1') as unknown as { position_sec: number; duration_sec: number }
    expect(row.position_sec).toBe(30)
    expect(row.duration_sec).toBe(100)
    expect(playedOf('e1')).toBe(0)
  })

  it('进度 ≥ 95% 自动标已听，并只广播一次变化（再次保存不重复变化）', () => {
    setup()
    const first = saveProgress({ episodeId: 'e1', positionSec: 95, durationSec: 100 })
    expect(first.played).toBe(true)
    expect(first.playedChanged).toBe(true)
    expect(playedOf('e1')).toBe(1)
    const playedAt = (
      getDb().prepare('SELECT played_at FROM episodes WHERE id = ?').get('e1') as unknown as { played_at: string }
    ).played_at
    expect(playedAt).not.toBe('')

    const second = saveProgress({ episodeId: 'e1', positionSec: 96, durationSec: 100 })
    expect(second.played).toBe(true)
    expect(second.playedChanged).toBe(false)
  })

  it('显式 played: true / false 覆盖自动判定；position 被钳制到 duration 内', () => {
    setup()
    expect(saveProgress({ episodeId: 'e2', positionSec: 10, durationSec: 100, played: true }).played).toBe(true)
    expect(playedOf('e2')).toBe(1)
    expect(saveProgress({ episodeId: 'e2', positionSec: 10, durationSec: 100, played: false }).played).toBe(false)
    expect(playedOf('e2')).toBe(0)

    saveProgress({ episodeId: 'e3', positionSec: 500, durationSec: 100 })
    const row = getDb()
      .prepare('SELECT position_sec FROM episode_progress WHERE episode_id = ?')
      .get('e3') as unknown as { position_sec: number }
    expect(row.position_sec).toBe(100)
  })

  it('未知单集报 E_VALIDATION', () => {
    setup()
    expect(() => saveProgress({ episodeId: 'missing', positionSec: 1, durationSec: 10 })).toThrowError(AppError)
  })
})

describe('稍后听队列（progress-service）', () => {
  it('加入按追加顺序、重复加入幂等；移除后重排 position', () => {
    setup()
    expect(listQueue()).toEqual([])
    addQueue('e2')
    addQueue('e1')
    addQueue('e3')
    addQueue('e2')
    expect(listQueue().map((item) => item.episodeId)).toEqual(['e2', 'e1', 'e3'])
    expect(listQueue().map((item) => item.position)).toEqual([0, 1, 2])
    expect(listQueue()[0]).toMatchObject({ title: 'Ep 2', podcastTitle: 'Test Show', durationSec: 100 })

    const afterRemove = removeQueue('e2')
    expect(afterRemove.map((item) => item.episodeId)).toEqual(['e1', 'e3'])
    expect(afterRemove.map((item) => item.position)).toEqual([0, 1])
    expect(removeQueue('missing').map((item) => item.episodeId)).toEqual(['e1', 'e3'])
  })

  it('加入不存在的单集报 E_VALIDATION', () => {
    setup()
    expect(() => addQueue('missing')).toThrowError(AppError)
  })
})
