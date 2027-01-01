import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { closeDb, getDb, initDb } from '../../src/main/db/connection'
import {
  buildReviewQueue,
  getReviewOverview,
  gradeReview,
  undoReview,
} from '../../src/main/services/review-service'
import { addWords, deleteWord, listWords } from '../../src/main/services/word-service'
import {
  AGAIN_DELAY_MINUTES,
  formatReviewInterval,
  isMastered,
  nextReviewState,
  previewReviewIntervals,
  startOfLocalDay,
} from '../../src/shared/review'
import type { ReviewState } from '../../src/shared/review'
import type { WordItem } from '../../src/shared/types'

function word(lemma: string, meaning = '释义'): WordItem {
  return {
    surface: lemma,
    lemma,
    phonetic: '/x/',
    pos: 'n.',
    meaning,
    example: `Example of ${lemma}.`,
    keyRank: 0,
  }
}

const NOW = new Date('2026-12-28T10:00:00.000Z')
const MIN = 60_000
const DAY = 24 * 60 * MIN

beforeEach(() => {
  initDb(':memory:')
})

afterEach(() => {
  closeDb()
})

describe('shared/review 调度纯函数', () => {
  it('新词四档评分：间隔、ease 与到期时间符合 01 §9.3', () => {
    const again = nextReviewState(null, 'again', NOW)
    expect(again).toMatchObject({ intervalDays: 0, reps: 1, lapses: 0, ease: 2.5 })
    expect(Date.parse(again.dueAt) - NOW.getTime()).toBe(AGAIN_DELAY_MINUTES * MIN)

    const hard = nextReviewState(null, 'hard', NOW)
    expect(hard).toMatchObject({ intervalDays: 1, reps: 1, ease: 2.35 })
    expect(Date.parse(hard.dueAt) - NOW.getTime()).toBe(DAY)

    const good = nextReviewState(null, 'good', NOW)
    expect(good).toMatchObject({ intervalDays: 1, reps: 1, ease: 2.5 })

    const easy = nextReviewState(null, 'easy', NOW)
    expect(easy).toMatchObject({ intervalDays: 3, reps: 1, ease: 2.65 })
    expect(Date.parse(easy.dueAt) - NOW.getTime()).toBe(3 * DAY)
  })

  it('已学卡片：记得按 ease 增长、模糊 ×1.2 降 ease、忘记归零并记 lapses、简单 ×ease×1.3', () => {
    const base: ReviewState = {
      ease: 2.5,
      intervalDays: 4,
      reps: 2,
      lapses: 0,
      dueAt: NOW.toISOString(),
      lastReviewedAt: NOW.toISOString(),
      lastRating: 'good',
    }
    expect(nextReviewState(base, 'good', NOW)).toMatchObject({ intervalDays: 10, reps: 3 })
    expect(nextReviewState(base, 'hard', NOW)).toMatchObject({
      intervalDays: 5,
      ease: 2.35,
      reps: 3,
    })
    expect(nextReviewState(base, 'easy', NOW)).toMatchObject({
      intervalDays: 13,
      ease: 2.65,
    })
    const again = nextReviewState(base, 'again', NOW)
    expect(again).toMatchObject({ intervalDays: 0, ease: 2.3, lapses: 1, reps: 3 })
    expect(Date.parse(again.dueAt) - NOW.getTime()).toBe(AGAIN_DELAY_MINUTES * MIN)

    // 学习阶段（interval < 1）忘记不扣 ease / 不加 lapses
    const learning: ReviewState = { ...base, intervalDays: 0, reps: 1 }
    expect(nextReviewState(learning, 'again', NOW)).toMatchObject({
      intervalDays: 0,
      ease: 2.5,
      lapses: 0,
    })
  })

  it('ease 钳制 1.3–3.0，间隔上限 365 天', () => {
    const low: ReviewState = {
      ease: 1.35,
      intervalDays: 100,
      reps: 5,
      lapses: 0,
      dueAt: NOW.toISOString(),
      lastReviewedAt: NOW.toISOString(),
      lastRating: 'good',
    }
    expect(nextReviewState(low, 'hard', NOW).ease).toBe(1.3)
    const high: ReviewState = { ...low, ease: 2.95 }
    expect(nextReviewState(high, 'easy', NOW).ease).toBe(3)
    expect(
      nextReviewState({ ...low, ease: 2.5, intervalDays: 300 }, 'good', NOW).intervalDays,
    ).toBe(365)
  })

  it('预览文案与间隔格式化', () => {
    expect(previewReviewIntervals(null, NOW)).toEqual({
      again: '10 分钟',
      hard: '1 天',
      good: '1 天',
      easy: '3 天',
    })
    expect(formatReviewInterval(0)).toBe('10 分钟')
    expect(formatReviewInterval(3)).toBe('3 天')
    expect(formatReviewInterval(21)).toBe('3 周')
    expect(formatReviewInterval(45)).toBe('1.5 个月')
    expect(formatReviewInterval(400)).toBe('1.1 年')
    expect(isMastered(20)).toBe(false)
    expect(isMastered(21)).toBe(true)
    expect(startOfLocalDay(new Date(2026, 11, 28, 15, 30)).getHours()).toBe(0)
  })
})

describe('review-service 队列与评分', () => {
  it('新词队列受每日上限限制；评分后写状态与日志并更新概览', () => {
    addWords([word('alpha'), word('beta'), word('gamma'), word('delta'), word('epsilon')])
    const overview = getReviewOverview({ now: NOW, newPerDay: 2 })
    expect(overview).toMatchObject({
      totalWords: 5,
      dueCount: 0,
      newCount: 5,
      newAvailable: 2,
      newPerDay: 2,
      newLearnedToday: 0,
      reviewedToday: 0,
      masteredCount: 0,
      streakDays: 0,
    })
    expect(overview.last7Days).toHaveLength(7)
    expect(overview.last7Days[6]).toMatchObject({ count: 0 })

    const queue = buildReviewQueue({ now: NOW, newPerDay: 2 })
    expect(queue.cards).toHaveLength(2)
    expect(queue.cards.every((card) => card.state === null)).toBe(true)

    const first = queue.cards[0]
    const result = gradeReview(first.word.id, 'good', { now: NOW, newPerDay: 2 })
    expect(result.requeue).toBe(false)
    expect(result.state).toMatchObject({ intervalDays: 1, reps: 1 })
    expect(result.overview).toMatchObject({
      reviewedToday: 1,
      newCount: 4,
      newAvailable: 1,
      newLearnedToday: 1,
      dueCount: 0,
      streakDays: 1,
    })
    expect(result.overview.last7Days[6]?.count).toBe(1)

    // 再取队列：剩余 1 张新词（上限 2 − 今日已学 1）
    const nextQueue = buildReviewQueue({ now: NOW, newPerDay: 2 })
    expect(nextQueue.cards).toHaveLength(1)
    expect(nextQueue.cards[0].word.id).not.toBe(first.word.id)

    // 生词本读取带复习状态
    const record = listWords({ query: first.word.lemma, limit: 10, offset: 0 }).items[0]
    expect(record.review).toMatchObject({ intervalDays: 1, reps: 1 })
    expect(record.review.dueAt).toBe(result.state.dueAt)
  })

  it('到期卡片排在前面；忘记返回 requeue 且 10 分钟后再到期', () => {
    addWords([word('alpha'), word('beta')])
    const queue = buildReviewQueue({ now: NOW, newPerDay: 5 })
    const firstId = queue.cards[0].word.id
    gradeReview(firstId, 'good', { now: NOW, newPerDay: 5 })

    const later = new Date(NOW.getTime() + DAY + MIN)
    const laterQueue = buildReviewQueue({ now: later, newPerDay: 5 })
    expect(laterQueue.cards[0].word.id).toBe(firstId)
    expect(laterQueue.cards[0].state).not.toBeNull()
    expect(laterQueue.overview.dueCount).toBe(1)

    const again = gradeReview(firstId, 'again', { now: later, newPerDay: 5 })
    expect(again.requeue).toBe(true)
    expect(again.state).toMatchObject({ intervalDays: 0, lapses: 1, ease: 2.3 })
    expect(Date.parse(again.state.dueAt) - later.getTime()).toBe(AGAIN_DELAY_MINUTES * MIN)
    expect(again.overview.dueCount).toBe(0)
    expect(again.overview.reviewedToday).toBe(1)
  })

  it('跨本地自然日后今日已学新词清零；已掌握按间隔 ≥ 21 天统计', () => {
    addWords([word('alpha'), word('beta')])
    const day1 = new Date(2026, 11, 28, 10, 0)
    const day2 = new Date(2026, 11, 29, 10, 0)
    const q = buildReviewQueue({ now: day1, newPerDay: 1 })
    gradeReview(q.cards[0].word.id, 'good', { now: day1, newPerDay: 1 })
    expect(getReviewOverview({ now: day1, newPerDay: 1 })).toMatchObject({
      newAvailable: 0,
      reviewedToday: 1,
    })
    expect(getReviewOverview({ now: day2, newPerDay: 1 })).toMatchObject({
      newAvailable: 1,
      reviewedToday: 0,
      dueCount: 1,
    })

    // 直接把一条复习记录设为 30 天间隔，验证已掌握统计与生词本状态
    getDb()
      .prepare(
        `INSERT OR REPLACE INTO word_reviews
           (word_id, ease, interval_days, reps, lapses, due_at, last_reviewed_at, last_rating)
         VALUES (?, 2.5, 30, 5, 0, ?, ?, 'good')`,
      )
      .run(
        q.cards[0].word.id,
        new Date(day1.getTime() + 30 * DAY).toISOString(),
        day1.toISOString(),
      )
    const overview = getReviewOverview({ now: day1, newPerDay: 1 })
    expect(overview.masteredCount).toBe(1)
    expect(overview.nextDueAt).toBe(new Date(day1.getTime() + 30 * DAY).toISOString())
    const record = listWords({ query: q.cards[0].word.lemma, limit: 10, offset: 0 }).items[0]
    expect(record.review.state).toBe('mastered')
  })

  it('撤销上一张：删除最近日志并恢复评分前状态（新词回到新词，已学回到旧间隔）', () => {
    addWords([word('alpha')])
    const q = buildReviewQueue({ now: NOW, newPerDay: 5 })
    const id = q.cards[0].word.id

    const first = gradeReview(id, 'good', { now: NOW, newPerDay: 5 })
    const undoneNew = undoReview(id, { now: NOW, newPerDay: 5 })
    expect(undoneNew.state).toBeNull()
    expect(undoneNew.overview).toMatchObject({
      reviewedToday: 0,
      newCount: 1,
      newAvailable: 1,
      newLearnedToday: 0,
      streakDays: 0,
    })
    expect(listWords({ query: 'alpha', limit: 10, offset: 0 }).items[0].review.state).toBe('new')
    expect(
      getDb().prepare('SELECT COUNT(*) AS c FROM review_logs').get() as unknown as { c: number },
    ).toEqual({ c: 0 })
    expect(() => undoReview(id, { now: NOW })).toThrow('没有可撤销的评分')

    // 重新评分后再评一次：撤销只回退最近一次，恢复为上一次的状态
    gradeReview(id, 'good', { now: NOW, newPerDay: 5 })
    const later = new Date(NOW.getTime() + DAY + MIN)
    const second = gradeReview(id, 'easy', { now: later, newPerDay: 5 })
    expect(second.state.intervalDays).toBeGreaterThan(first.state.intervalDays)
    const undone = undoReview(id, { now: later, newPerDay: 5 })
    expect(undone.state).toMatchObject({
      intervalDays: first.state.intervalDays,
      ease: first.state.ease,
      reps: first.state.reps,
      dueAt: first.state.dueAt,
    })
    const record = listWords({ query: 'alpha', limit: 10, offset: 0 }).items[0]
    expect(record.review).toMatchObject({
      intervalDays: first.state.intervalDays,
      reps: first.state.reps,
    })
    expect(
      getDb().prepare('SELECT COUNT(*) AS c FROM review_logs').get() as unknown as { c: number },
    ).toEqual({ c: 1 })
  })

  it('删除生词级联删除复习记录与日志；无效评分 / 不存在单词报错', () => {
    addWords([word('alpha')])
    const q = buildReviewQueue({ now: NOW, newPerDay: 5 })
    const id = q.cards[0].word.id
    gradeReview(id, 'good', { now: NOW, newPerDay: 5 })
    expect(getReviewOverview({ now: NOW })).toMatchObject({ reviewedToday: 1 })

    deleteWord(id)
    expect(getReviewOverview({ now: NOW })).toMatchObject({
      totalWords: 0,
      reviewedToday: 0,
      newCount: 0,
    })
    expect(() => gradeReview(999, 'good', { now: NOW })).toThrow('单词不存在')
  })
})
