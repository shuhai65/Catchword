import { useCallback, useEffect, useState } from 'react'
import {
  MASTERED_INTERVAL_DAYS,
  formatReviewInterval,
  previewReviewIntervals,
} from '../../shared/review'
import type { ReviewRating } from '../../shared/review'
import type { ReviewCard, ReviewOverview } from '../../shared/types'
import { formatTime } from './format'
import { speakEnglish } from './speak'

interface ReviewPageProps {
  /** 生词数据变化（新增/删除/评分）时递增，用于刷新概览 */
  version: number
  onGoWordbook?: () => void
  /** 播客来源例句「去听原句」 */
  onOpenEpisode?: (episodeId: string, startMs: number) => void
}

const NEW_PER_DAY_OPTIONS = [0, 10, 20, 30, 50, 100]

const RATING_META: Array<{ rating: ReviewRating; label: string; key: string }> = [
  { rating: 'again', label: '忘记', key: '1' },
  { rating: 'hard', label: '模糊', key: '2' },
  { rating: 'good', label: '记得', key: '3' },
  { rating: 'easy', label: '简单', key: '4' },
]

const EMPTY_STATS: Record<ReviewRating, number> = { again: 0, hard: 0, good: 0, easy: 0 }

function cardStatus(card: ReviewCard): string {
  if (card.state === null) return '新词'
  if (card.state.intervalDays >= MASTERED_INTERVAL_DAYS) return '已掌握'
  if (card.state.reps <= 1) return '学习中'
  return '复习中'
}

function weekdayLabel(date: string): string {
  const [y, m, d] = date.split('-').map(Number)
  const value = new Date(y, (m ?? 1) - 1, d ?? 1)
  return ['日', '一', '二', '三', '四', '五', '六'][value.getDay()] ?? ''
}

/**
 * 单词卡片复习（M10，见 docs/01-product.md §9 / 04 §11）：
 * 概览（待复习 / 新词 / 已掌握 / 今日已复习 / 今日新词进度 / 连续天数 / 近 7 天）→ 开始本轮 →
 * 正面回忆 → 翻面看释义与例句 → 四档评分（简化 SM-2）→ 忘记的卡片本轮稍后再次出现 → 完成统计；
 * 支持撤销上一张、系统朗读（P）、键盘快捷键（空格翻面 / 1–4 评分 / S 跳过 / Ctrl+Z 撤销）。
 */
export function ReviewPage({
  version,
  onGoWordbook,
  onOpenEpisode,
}: ReviewPageProps): React.JSX.Element {
  const [overview, setOverview] = useState<ReviewOverview | null>(null)
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState<string | null>(null)
  const [started, setStarted] = useState(false)
  const [cards, setCards] = useState<ReviewCard[]>([])
  const [flipped, setFlipped] = useState(false)
  const [busy, setBusy] = useState(false)
  const [sessionDone, setSessionDone] = useState(false)
  const [graded, setGraded] = useState(0)
  const [skipped, setSkipped] = useState(0)
  const [stats, setStats] = useState<Record<ReviewRating, number>>({ ...EMPTY_STATS })
  const [lastAction, setLastAction] = useState<{ card: ReviewCard; rating: ReviewRating } | null>(
    null,
  )
  const [message, setMessage] = useState<string | null>(null)

  const loadOverview = useCallback(async (): Promise<void> => {
    setLoading(true)
    const res = await window.api.review.overview()
    setLoading(false)
    if (!res.ok) {
      setError(res.error.message)
      return
    }
    setError(null)
    setOverview(res.data)
  }, [])

  useEffect(() => {
    if (!started) void loadOverview()
  }, [version, started, loadOverview])

  async function changeNewPerDay(value: number): Promise<void> {
    const res = await window.api.settings.update({ review: { newPerDay: value } })
    if (!res.ok) {
      setError(res.error.message)
      return
    }
    setError(null)
    await loadOverview()
  }

  async function startSession(): Promise<void> {
    if (busy) return
    setBusy(true)
    setError(null)
    setMessage(null)
    const res = await window.api.review.queue()
    setBusy(false)
    if (!res.ok) {
      setError(res.error.message)
      return
    }
    setOverview(res.data.overview)
    if (res.data.cards.length === 0) {
      setSessionDone(false)
      setMessage('当前没有需要复习的卡片')
      return
    }
    setCards(res.data.cards)
    setFlipped(false)
    setStarted(true)
    setSessionDone(false)
    setGraded(0)
    setSkipped(0)
    setStats({ ...EMPTY_STATS })
    setLastAction(null)
  }

  const endSession = useCallback((): void => {
    setStarted(false)
    setCards([])
    setFlipped(false)
    setSessionDone(false)
    setLastAction(null)
  }, [])

  const rate = useCallback(
    async (rating: ReviewRating): Promise<void> => {
      if (busy || !flipped || cards.length === 0) return
      const card = cards[0]
      setBusy(true)
      const res = await window.api.review.grade({ wordId: card.word.id, rating })
      setBusy(false)
      if (!res.ok) {
        setError(res.error.message)
        return
      }
      setOverview(res.data.overview)
      setLastAction({ card, rating })
      setStats((prev) => ({ ...prev, [rating]: prev[rating] + 1 }))
      setGraded((value) => value + 1)
      const rest = cards.slice(1)
      if (res.data.requeue) {
        const updated: ReviewCard = { word: card.word, state: res.data.state }
        const position = Math.min(3, rest.length)
        rest.splice(position, 0, updated)
      }
      setCards(rest)
      setFlipped(false)
      if (rest.length === 0) {
        setStarted(false)
        setSessionDone(true)
      }
    },
    [busy, flipped, cards],
  )

  const undoLast = useCallback(async (): Promise<void> => {
    if (busy || lastAction === null) return
    const action = lastAction
    setBusy(true)
    const res = await window.api.review.undo(action.card.word.id)
    setBusy(false)
    if (!res.ok) {
      setError(res.error.message)
      return
    }
    setError(null)
    setOverview(res.data.overview)
    setStats((prev) => ({
      ...prev,
      [action.rating]: Math.max(0, prev[action.rating] - 1),
    }))
    setGraded((value) => Math.max(0, value - 1))
    setCards((prev) => [
      action.card,
      ...prev.filter((item) => item.word.id !== action.card.word.id),
    ])
    setLastAction(null)
    setStarted(true)
    setSessionDone(false)
    setFlipped(false)
  }, [busy, lastAction])

  const skipCard = useCallback((): void => {
    if (busy || cards.length <= 1) return
    const [first, ...rest] = cards
    setCards([...rest, first])
    setFlipped(false)
    setSkipped((value) => value + 1)
  }, [busy, cards])

  useEffect(() => {
    if (!started || sessionDone) return
    const onKeyDown = (event: KeyboardEvent): void => {
      if (event.defaultPrevented) return
      const target = event.target as HTMLElement | null
      if (
        target &&
        (target.tagName === 'INPUT' ||
          target.tagName === 'TEXTAREA' ||
          target.tagName === 'SELECT' ||
          target.tagName === 'BUTTON' ||
          target.isContentEditable)
      ) {
        return
      }
      if (event.ctrlKey || event.metaKey) {
        if (event.key.toLowerCase() === 'z') {
          event.preventDefault()
          void undoLast()
        }
        return
      }
      if (event.altKey) return
      if (event.code === 'Space' || event.key === 'Enter') {
        event.preventDefault()
        if (!flipped) setFlipped(true)
        return
      }
      if (event.key === 'p' || event.key === 'P') {
        event.preventDefault()
        if (cards[0]) speakEnglish(cards[0].word.lemma)
        return
      }
      if (!flipped) return
      if (event.key === '1') {
        event.preventDefault()
        void rate('again')
      } else if (event.key === '2') {
        event.preventDefault()
        void rate('hard')
      } else if (event.key === '3') {
        event.preventDefault()
        void rate('good')
      } else if (event.key === '4') {
        event.preventDefault()
        void rate('easy')
      } else if (event.key === 's' || event.key === 'S') {
        event.preventDefault()
        skipCard()
      }
    }
    window.addEventListener('keydown', onKeyDown)
    return () => window.removeEventListener('keydown', onKeyDown)
  }, [started, sessionDone, flipped, rate, skipCard, undoLast, cards])

  if (started && cards.length > 0) {
    const card = cards[0]
    const word = card.word
    const previews = previewReviewIntervals(card.state)
    const total = graded + cards.length
    const percent = total > 0 ? Math.min(100, Math.round((graded / total) * 100)) : 0
    const podcastExample = word.podcastExample
    return (
      <div className="page review-page">
        <div className="review-session-top">
          <div className="review-session-actions">
            <button type="button" className="link-btn" onClick={endSession}>
              ← 结束本轮
            </button>
            <button
              type="button"
              className="link-btn"
              data-testid="review-undo"
              disabled={busy || lastAction === null}
              title="撤销上一张评分（Ctrl+Z）"
              onClick={() => void undoLast()}
            >
              撤销上一张
              {lastAction
                ? `（${RATING_META.find((item) => item.rating === lastAction.rating)?.label ?? ''}）`
                : ''}
            </button>
          </div>
          <div className="review-progress-info meta-text" data-testid="review-progress">
            已完成 {graded} 张 · 剩余 {cards.length} 张
          </div>
          <div className="review-progress-bar">
            <div className="review-progress-fill" style={{ width: `${percent}%` }} />
          </div>
        </div>

        <div
          key={`${card.word.id}-${graded}`}
          className={flipped ? 'review-card flipped' : 'review-card'}
          data-testid="review-card"
          role="button"
          tabIndex={0}
          aria-label="点击翻面查看释义"
          onClick={() => {
            if (!flipped) setFlipped(true)
          }}
          onKeyDown={(event) => {
            if (event.key === ' ' || event.key === 'Enter') {
              event.preventDefault()
              if (!flipped) setFlipped(true)
            }
          }}
        >
          <div className="review-card-front">
            <div className="review-word-row">
              <span className="review-word" data-testid="review-word">
                {word.lemma}
              </span>
              <button
                type="button"
                className="review-speak-btn"
                data-testid="review-speak"
                title="朗读（P）"
                aria-label="朗读单词"
                onClick={(event) => {
                  event.stopPropagation()
                  speakEnglish(word.lemma)
                }}
              >
                <svg
                  viewBox="0 0 24 24"
                  width="15"
                  height="15"
                  fill="none"
                  stroke="currentColor"
                  strokeWidth="2"
                  strokeLinecap="round"
                  strokeLinejoin="round"
                  aria-hidden="true"
                >
                  <path d="M11 5 6 9H2v6h4l5 4V5z" />
                  <path d="M15.5 8.5a5 5 0 0 1 0 7" />
                  <path d="M18.5 5.5a9 9 0 0 1 0 13" />
                </svg>
                朗读
              </button>
              <span className="badge review-card-status">{cardStatus(card)}</span>
            </div>
            <div className="review-word-meta">
              {word.phonetic !== '' && <span className="word-phonetic">{word.phonetic}</span>}
              {word.pos !== '' && <span className="word-pos">{word.pos}</span>}
              {word.review.state === 'due' && (
                <span className="badge review-badge-due">待复习</span>
              )}
            </div>
            {!flipped && (
              <p className="review-prompt meta-text">
                先回忆词义，点击卡片或按空格 / Enter 查看答案
              </p>
            )}
          </div>

          {flipped && (
            <div className="review-answer" data-testid="review-answer">
              <div className="review-meaning-block">
                <span className="field-label">释义</span>
                <div className="review-meaning">{word.meaningZh}</div>
              </div>
              {word.example !== '' && (
                <div className="review-example">
                  <span className="field-label">例句</span>
                  <p>{word.example}</p>
                </div>
              )}
              {podcastExample && (
                <div className="review-example">
                  <span className="field-label">播客例句</span>
                  <p>
                    {podcastExample.example}
                    {onOpenEpisode && (
                      <button
                        type="button"
                        className="link-btn"
                        onClick={(event) => {
                          event.stopPropagation()
                          onOpenEpisode(podcastExample.episodeId, podcastExample.startMs)
                        }}
                      >
                        去听原句
                      </button>
                    )}
                  </p>
                </div>
              )}
              <div className="review-card-foot">
                <div className="word-sources">
                  {word.hasNote && <span className="badge">笔记</span>}
                  {word.hasPodcast && <span className="badge">播客</span>}
                </div>
                <span className="meta-text">
                  出现 {word.lookups} 次
                  {card.state !== null && card.state.intervalDays > 0
                    ? ` · 当前间隔 ${formatReviewInterval(card.state.intervalDays)}`
                    : ''}
                  {card.state !== null && card.state.reps > 0
                    ? ` · 已复习 ${card.state.reps} 次`
                    : ''}
                </span>
              </div>
            </div>
          )}
        </div>

        {flipped ? (
          <div className="review-rates" data-testid="review-rates">
            {RATING_META.map((item) => (
              <button
                key={item.rating}
                type="button"
                className={`review-rate ${item.rating}`}
                data-testid={`review-rate-${item.rating}`}
                disabled={busy}
                onClick={() => void rate(item.rating)}
              >
                <span className="review-rate-label">
                  {item.label} <kbd>{item.key}</kbd>
                </span>
                <span className="review-rate-interval">{previews[item.rating]}</span>
              </button>
            ))}
          </div>
        ) : (
          <div className="review-flip-row">
            <button
              type="button"
              className="btn primary"
              data-testid="review-flip"
              onClick={() => setFlipped(true)}
            >
              显示答案 <kbd>空格</kbd>
            </button>
            <button
              type="button"
              className="link-btn"
              disabled={cards.length <= 1 || busy}
              onClick={skipCard}
            >
              跳过这张（S）
            </button>
          </div>
        )}

        <p className="review-shortcuts meta-text">
          快捷键：空格 / Enter 翻面 · P 朗读 · 1 忘记 · 2 模糊 · 3 记得 · 4 简单 · S 跳过 · Ctrl+Z
          撤销
        </p>
        {error && <p className="msg warn">{error}</p>}
      </div>
    )
  }

  const dueNow = overview !== null ? overview.dueCount + overview.newAvailable : 0
  const limitOptions =
    overview && !NEW_PER_DAY_OPTIONS.includes(overview.newPerDay)
      ? [...NEW_PER_DAY_OPTIONS, overview.newPerDay].sort((a, b) => a - b)
      : NEW_PER_DAY_OPTIONS
  const newPct =
    overview && overview.newPerDay > 0
      ? Math.min(100, Math.round((overview.newLearnedToday / overview.newPerDay) * 100))
      : 0
  const weekMax = Math.max(1, ...(overview?.last7Days.map((day) => day.count) ?? [1]))
  const accuracy = graded > 0 ? Math.round(((stats.good + stats.easy) / graded) * 100) : 0

  return (
    <div className="page review-page">
      <div className="review-head">
        <div>
          <h1>单词卡片复习</h1>
          <p className="meta-text">
            把生词本里的单词做成卡片，按记忆曲线安排下次复习（全本地，不调用 AI）
          </p>
        </div>
        <div className="review-head-actions">
          <label className="review-limit">
            <span className="field-label">每日新词</span>
            <select
              className="input"
              aria-label="每日新词上限"
              value={overview?.newPerDay ?? 20}
              disabled={loading || overview === null}
              onChange={(event) => void changeNewPerDay(Number(event.target.value))}
            >
              {limitOptions.map((value) => (
                <option key={value} value={value}>
                  {value === 0 ? '不学新词' : `${value} 个`}
                </option>
              ))}
            </select>
          </label>
          <button
            type="button"
            className="btn primary review-start-btn"
            data-testid="review-start"
            disabled={busy || loading || overview === null || dueNow === 0}
            onClick={() => void startSession()}
          >
            {busy ? '准备中…' : `开始复习${dueNow > 0 ? `（${dueNow} 张）` : ''}`}
          </button>
        </div>
      </div>

      {error && <div className="placeholder warn">{error}</div>}

      {sessionDone && (
        <div className="review-done" data-testid="review-done">
          <div className="review-done-head">
            <span className="review-done-check" aria-hidden="true">
              ✓
            </span>
            <div>
              <h2>本轮复习完成</h2>
              <p>
                共评分 {graded} 张 · 记住率 {accuracy}%{skipped > 0 ? ` · 跳过 ${skipped} 张` : ''}
              </p>
            </div>
          </div>
          <div className="review-done-stats">
            {RATING_META.map((item) => (
              <div key={item.rating} className={`review-done-stat ${item.rating}`}>
                <span>{item.label}</span>
                <strong>{stats[item.rating]}</strong>
              </div>
            ))}
          </div>
          <div className="actions-row left">
            {lastAction && (
              <button
                type="button"
                className="btn"
                data-testid="review-undo-done"
                disabled={busy}
                onClick={() => void undoLast()}
              >
                撤销上一张
              </button>
            )}
            <button
              type="button"
              className="btn primary"
              disabled={busy}
              onClick={() => void startSession()}
            >
              再来一轮
            </button>
            <button type="button" className="btn" onClick={() => setSessionDone(false)}>
              返回概览
            </button>
          </div>
        </div>
      )}

      {overview && (
        <div className="review-stats" data-testid="review-stats">
          <div className="review-stat review-stat-due">
            <span>待复习</span>
            <strong>{overview.dueCount}</strong>
            <em>{overview.dueCount > 0 ? '到期卡片优先' : '暂无到期'}</em>
          </div>
          <div className="review-stat review-stat-new">
            <span>新词</span>
            <strong>{overview.newCount}</strong>
            <em>今日还可学 {overview.newAvailable}</em>
          </div>
          <div className="review-stat review-stat-mastered">
            <span>已掌握</span>
            <strong>{overview.masteredCount}</strong>
            <em>间隔 ≥ 21 天</em>
          </div>
          <div className="review-stat review-stat-today">
            <span>今日已复习</span>
            <strong>{overview.reviewedToday}</strong>
            <em>连续 {overview.streakDays} 天</em>
          </div>
        </div>
      )}

      {overview && overview.totalWords > 0 && (
        <div className="review-dashboard">
          <div className="review-plan">
            <div className="review-panel-head">
              <span className="field-label">今日计划</span>
              <span className="badge review-streak-badge" data-testid="review-streak">
                连续复习 {overview.streakDays} 天
              </span>
            </div>
            <div className="review-plan-progress">
              <div className="review-plan-row">
                <span>今日新词</span>
                <strong>
                  {overview.newLearnedToday} / {overview.newPerDay}
                </strong>
              </div>
              <div className="review-progress-bar">
                <div className="review-progress-fill" style={{ width: `${newPct}%` }} />
              </div>
              <div className="review-plan-meta meta-text">
                {overview.nextDueAt
                  ? `下次到期：${formatTime(overview.nextDueAt)}`
                  : '暂无后续到期安排'}
                {overview.dueCount > 0 ? ` · 还有 ${overview.dueCount} 张到期卡片待复习` : ''}
              </div>
            </div>
          </div>

          <div className="review-week" aria-label="近 7 天复习量">
            <div className="review-panel-head">
              <span className="field-label">近 7 天复习量</span>
              <span className="meta-text">
                共 {overview.last7Days.reduce((sum, day) => sum + day.count, 0)} 张
              </span>
            </div>
            <div className="review-week-bars">
              {overview.last7Days.map((day) => {
                const height =
                  day.count > 0 ? Math.max(8, Math.round((day.count / weekMax) * 46)) : 3
                const isToday = day.date === overview.last7Days[overview.last7Days.length - 1]?.date
                return (
                  <div
                    className={isToday ? 'review-week-col today' : 'review-week-col'}
                    key={day.date}
                    title={`${day.date}：${day.count} 张`}
                  >
                    <span className="review-week-count">{day.count > 0 ? day.count : ''}</span>
                    <div className="review-week-bar">
                      <div
                        className={day.count > 0 ? 'review-week-fill has' : 'review-week-fill'}
                        style={{ height: `${height}px` }}
                      />
                    </div>
                    <span className="review-week-label">
                      {isToday ? '今天' : `周${weekdayLabel(day.date)}`}
                    </span>
                  </div>
                )
              })}
            </div>
          </div>
        </div>
      )}

      {message && <p className="msg warn">{message}</p>}

      {!loading && overview && overview.totalWords === 0 && (
        <div className="placeholder review-empty">
          <p>生词本还是空的。先去翻译或播客里把生词收进来，再回来用卡片复习。</p>
          {onGoWordbook && (
            <button type="button" className="btn primary" onClick={onGoWordbook}>
              去生词本
            </button>
          )}
        </div>
      )}

      {!loading && overview && overview.totalWords > 0 && dueNow === 0 && (
        <div className="placeholder review-empty">
          <p>
            当前没有需要复习的卡片。
            {overview.nextDueAt
              ? `下次到期：${formatTime(overview.nextDueAt)}`
              : '今日新词已学完，可调整每日新词上限或明天再来。'}
          </p>
          <button type="button" className="btn" onClick={() => void loadOverview()}>
            刷新
          </button>
        </div>
      )}

      {!loading && overview && dueNow > 0 && (
        <div className="review-tip meta-text">
          本轮将复习 {overview.dueCount} 张到期卡片 + {overview.newAvailable} 张新词（共 {dueNow}{' '}
          张）。新词按每日上限自动选取，评分后按记忆曲线安排下次复习。
        </div>
      )}
    </div>
  )
}
