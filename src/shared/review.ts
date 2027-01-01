/**
 * 单词卡片复习的间隔重复（简化 SM-2）纯函数（见 docs/01-product.md §9.3 / 04 §11.1）。
 * 不依赖 Electron / Node，渲染层与主进程共用；所有时间以传入的 now 计算，便于单测。
 */

export type ReviewRating = 'again' | 'hard' | 'good' | 'easy'

export const REVIEW_RATINGS: readonly ReviewRating[] = ['again', 'hard', 'good', 'easy']

export const DEFAULT_EASE = 2.5
export const MIN_EASE = 1.3
export const MAX_EASE = 3.0
export const AGAIN_DELAY_MINUTES = 10
export const MASTERED_INTERVAL_DAYS = 21
export const MAX_INTERVAL_DAYS = 365
export const DEFAULT_NEW_PER_DAY = 20

export interface ReviewState {
  ease: number
  intervalDays: number
  reps: number
  lapses: number
  dueAt: string
  lastReviewedAt: string
  lastRating: ReviewRating
}

const DAY_MS = 24 * 60 * 60 * 1000
const AGAIN_DELAY_MS = AGAIN_DELAY_MINUTES * 60 * 1000

function clampEase(value: number): number {
  return Math.min(MAX_EASE, Math.max(MIN_EASE, Math.round(value * 100) / 100))
}

/** 按 01 §9.3 调度表计算下一次复习状态；prev 为 null 表示新词 */
export function nextReviewState(
  prev: ReviewState | null,
  rating: ReviewRating,
  now: Date = new Date(),
): ReviewState {
  const easeBefore = prev?.ease ?? DEFAULT_EASE
  const intervalBefore = prev?.intervalDays ?? 0
  const reps = (prev?.reps ?? 0) + 1
  const learning = prev === null || intervalBefore < 1

  let ease = easeBefore
  let lapses = prev?.lapses ?? 0
  let intervalDays: number
  let dueMs = now.getTime()

  if (rating === 'again') {
    if (!learning) {
      lapses += 1
      ease = clampEase(ease - 0.2)
    }
    intervalDays = 0
    dueMs += AGAIN_DELAY_MS
  } else if (rating === 'hard') {
    ease = clampEase(ease - 0.15)
    intervalDays = learning ? 1 : Math.max(1, Math.round(intervalBefore * 1.2))
    dueMs += intervalDays * DAY_MS
  } else if (rating === 'good') {
    intervalDays = learning ? 1 : Math.max(1, Math.round(intervalBefore * ease))
    dueMs += intervalDays * DAY_MS
  } else {
    intervalDays = learning ? 3 : Math.max(2, Math.round(intervalBefore * easeBefore * 1.3))
    ease = clampEase(easeBefore + 0.15)
    dueMs += intervalDays * DAY_MS
  }

  intervalDays = Math.min(MAX_INTERVAL_DAYS, intervalDays)

  return {
    ease,
    intervalDays,
    reps,
    lapses,
    dueAt: new Date(dueMs).toISOString(),
    lastReviewedAt: now.toISOString(),
    lastRating: rating,
  }
}

function trimNumber(value: number): string {
  const rounded = Math.round(value * 10) / 10
  return Number.isInteger(rounded) ? String(rounded) : rounded.toFixed(1)
}

/** 间隔天数 → 按钮预览文案（10 分钟 / N 天 / N 周 / N 个月 / N 年） */
export function formatReviewInterval(days: number): string {
  if (!Number.isFinite(days) || days < 1) return `${AGAIN_DELAY_MINUTES} 分钟`
  if (days < 14) return `${Math.round(days)} 天`
  if (days < 30) return `${trimNumber(days / 7)} 周`
  if (days < MAX_INTERVAL_DAYS) return `${trimNumber(days / 30)} 个月`
  return `${trimNumber(days / 365)} 年`
}

/** 四个评分按钮的下次间隔预览 */
export function previewReviewIntervals(
  prev: ReviewState | null,
  now: Date = new Date(),
): Record<ReviewRating, string> {
  const out = {} as Record<ReviewRating, string>
  for (const rating of REVIEW_RATINGS) {
    const next = nextReviewState(prev, rating, now)
    out[rating] =
      rating === 'again' ? `${AGAIN_DELAY_MINUTES} 分钟` : formatReviewInterval(next.intervalDays)
  }
  return out
}

export function isMastered(intervalDays: number): boolean {
  return intervalDays >= MASTERED_INTERVAL_DAYS
}

/** 本地自然日零点（用于今日已复习 / 今日已学新词统计） */
export function startOfLocalDay(now: Date = new Date()): Date {
  return new Date(now.getFullYear(), now.getMonth(), now.getDate())
}
