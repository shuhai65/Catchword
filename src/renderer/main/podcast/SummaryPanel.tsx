import { memo, useCallback, useEffect, useRef, useState } from 'react'
import type { PodcastSummary, SummaryProgress } from '../../../shared/podcast/types'

const FOCUS_OPTIONS: Array<{ value: string; label: string }> = [
  { value: '', label: '侧重：默认（一句话 + 要点 + 能拿走的）' },
  { value: '要点速览', label: '要点速览' },
  { value: '观点与论证', label: '观点与论证' },
  { value: '事实与数字', label: '事实与数字' },
  { value: '行动建议', label: '行动建议' },
]

/**
 * 本集总结（M8，见 docs/01-product.md §8.3.3 / 04 §10.6）：
 * 长字幕分块并行 notes → final 三段式；按集缓存；可重新生成；侧重与额外要求只作用于最后一步。
 */
export const SummaryPanel = memo(function SummaryPanel({
  episodeId,
}: {
  episodeId: string
}): React.JSX.Element {
  const [summary, setSummary] = useState<PodcastSummary | null>(null)
  const [loading, setLoading] = useState(true)
  const [running, setRunning] = useState(false)
  const [progress, setProgress] = useState<SummaryProgress | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [focus, setFocus] = useState('')
  const [userPrompt, setUserPrompt] = useState('')
  const [optionsOpen, setOptionsOpen] = useState(false)
  const [collapsed, setCollapsed] = useState(false)
  const contentRef = useRef<HTMLDivElement | null>(null)
  const scrollAfterRunRef = useRef(false)

  const load = useCallback(async (): Promise<void> => {
    setLoading(true)
    setError(null)
    setSummary(null)
    const res = await window.api.podcast.summaryGet(episodeId)
    setLoading(false)
    if (!res.ok) {
      setError(res.error.message)
      return
    }
    setSummary(res.data)
    if (res.data) setFocus(res.data.focus)
  }, [episodeId])

  useEffect(() => {
    void load()
  }, [load])

  useEffect(() => {
    window.api.podcast.onSummaryProgress((item) => {
      if (item.episodeId === episodeId) setProgress(item)
    })
  }, [episodeId])

  async function run(): Promise<void> {
    setRunning(true)
    setError(null)
    setProgress(null)
    const res = await window.api.podcast.summaryRun(episodeId, focus, userPrompt)
    setRunning(false)
    if (!res.ok) {
      setError(res.error.message)
      return
    }
    scrollAfterRunRef.current = true
    setSummary(res.data)
  }

  // 生成完成后把总结滚动到可视区域（只滚外层 .content，不依赖 scrollIntoView 以免误滚其他容器）
  useEffect(() => {
    if (!summary || !scrollAfterRunRef.current) return
    scrollAfterRunRef.current = false
    requestAnimationFrame(() => {
      const el = contentRef.current
      const container = el?.closest('.content')
      if (!el || !(container instanceof HTMLElement)) return
      const rect = el.getBoundingClientRect()
      const containerRect = container.getBoundingClientRect()
      const top = container.scrollTop + (rect.top - containerRect.top) - 12
      container.scrollTo({ top: Math.max(0, top), behavior: 'smooth' })
    })
  }, [summary])

  return (
    <div className="summary-section">
      <div className="summary-head">
        <span className="field-label">本集总结</span>
        {summary && summary.model !== '' && <span className="badge">{summary.model}</span>}
        {loading && <span className="meta-text">加载中…</span>}
        <span className="summary-head-spacer" />
        <button className="btn primary btn-sm" disabled={running} onClick={() => void run()}>
          {running
            ? `生成中…${progress !== null ? `（${progress.done}/${progress.total}）` : ''}`
            : summary
              ? '重新生成'
              : '生成总结'}
        </button>
      </div>
      {summary && (
        <div className="summary-subrow">
          <button
            type="button"
            className="link-btn"
            data-testid="summary-options-toggle"
            onClick={() => setOptionsOpen((value) => !value)}
          >
            {optionsOpen ? '收起选项' : '调整选项'}
          </button>
          <button
            type="button"
            className="link-btn"
            data-testid="summary-collapse-toggle"
            onClick={() => setCollapsed((value) => !value)}
          >
            {collapsed ? '展开总结' : '收起总结'}
          </button>
        </div>
      )}

      {(!summary || optionsOpen) && (
        <div className="summary-controls">
          <select
            className="input"
            aria-label="总结侧重"
            value={focus}
            onChange={(event) => setFocus(event.target.value)}
          >
            {FOCUS_OPTIONS.map((item) => (
              <option key={item.value} value={item.value}>
                {item.label}
              </option>
            ))}
          </select>
          <input
            className="input summary-prompt"
            placeholder="额外要求（可选，例如：多列数字 / 用更口语的说法）"
            value={userPrompt}
            onChange={(event) => setUserPrompt(event.target.value)}
          />
        </div>
      )}

      {error && <p className="msg warn">{error}</p>}
      {summary && !collapsed && (
        <div className="summary-content" data-testid="summary-content" ref={contentRef}>
          {summary.content}
        </div>
      )}
      {summary && collapsed && (
        <button type="button" className="summary-collapsed-bar" onClick={() => setCollapsed(false)}>
          已收起总结，点击展开
        </button>
      )}
    </div>
  )
})
