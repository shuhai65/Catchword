import { useCallback, useEffect, useRef, useState } from 'react'
import type { WordRecord } from '../../shared/types'
import { formatReviewInterval } from '../../shared/review'
import { summarizeMeaning } from '../../shared/word-format'
import { DictionaryModal } from '../shared/DictionaryModal'
import { formatTime } from './format'

interface WordbookPageProps {
  version: number
  /** 播客来源例句「去听原句」：切到播客页并从该时间点播放 */
  onOpenEpisode?: (episodeId: string, startMs: number) => void
  /** 切到「复习」标签开始卡片复习 */
  onGoReview?: () => void
}

/** 每页条数：分页渲染，避免一次挂载几百张卡片导致切换/滚动卡顿 */
const PAGE_SIZE = 20

export function WordbookPage({
  version,
  onOpenEpisode,
  onGoReview,
}: WordbookPageProps): React.JSX.Element {
  const [query, setQuery] = useState('')
  const [page, setPage] = useState(1)
  const [items, setItems] = useState<WordRecord[]>([])
  const [total, setTotal] = useState(0)
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState<string | null>(null)
  /** 批量管理模式：显示勾选框，可多选后批量删除 */
  const [selecting, setSelecting] = useState(false)
  const [selected, setSelected] = useState<ReadonlySet<number>>(() => new Set())
  const [batchBusy, setBatchBusy] = useState(false)
  /** 展开完整释义的词条 id */
  const [expandedIds, setExpandedIds] = useState<ReadonlySet<number>>(() => new Set())
  /** 点击卡片查词典弹窗对应的词（lemma） */
  const [lookupWord, setLookupWord] = useState<string | null>(null)
  const rootRef = useRef<HTMLDivElement | null>(null)

  const totalPages = Math.max(1, Math.ceil(total / PAGE_SIZE))

  function scrollTop(): void {
    rootRef.current?.closest('.content')?.scrollTo({ top: 0 })
  }

  function toggleExpand(id: number): void {
    setExpandedIds((prev) => {
      const next = new Set(prev)
      if (next.has(id)) next.delete(id)
      else next.add(id)
      return next
    })
  }

  const load = useCallback(async (keyword: string, targetPage: number): Promise<void> => {
    setLoading(true)
    setError(null)
    const trimmed = keyword.trim()
    const queryParam = trimmed === '' ? undefined : trimmed
    const fetchPage = (pageNumber: number) =>
      window.api.words.list({
        query: queryParam,
        limit: PAGE_SIZE,
        offset: (pageNumber - 1) * PAGE_SIZE,
      })
    let res = await fetchPage(targetPage)
    if (!res.ok) {
      setLoading(false)
      setError(res.error.message)
      return
    }
    // 删除后当前页可能越界：回退到最后一页重新加载
    let effectivePage = targetPage
    const pages = Math.max(1, Math.ceil(res.data.total / PAGE_SIZE))
    if (targetPage > pages) {
      effectivePage = pages
      const retry = await fetchPage(effectivePage)
      if (retry.ok) res = retry
    }
    setLoading(false)
    setItems(res.data.items)
    setTotal(res.data.total)
    setPage(effectivePage)
    setSelected((prev) => {
      if (prev.size === 0) return prev
      const ids = new Set(res.data.items.map((item) => item.id))
      const next = new Set([...prev].filter((id) => ids.has(id)))
      return next.size === prev.size ? prev : next
    })
  }, [])

  useEffect(() => {
    // 数据变化（保存/删除）或翻页时按当前搜索关键字刷新
    void load(query, page)
  }, [load, version, page])

  function submitSearch(): void {
    if (page === 1) void load(query, 1)
    else setPage(1)
    scrollTop()
  }

  function goPage(next: number): void {
    if (next < 1 || next > totalPages || next === page) return
    setPage(next)
    scrollTop()
  }

  async function remove(id: number): Promise<void> {
    if (!window.confirm('从生词本删除这个词条？笔记里已记录的关键词会保留。')) return
    const res = await window.api.words.remove(id)
    if (res.ok) void load(query, page)
    else setError(res.error.message)
  }

  function toggleSelecting(): void {
    setSelecting((value) => !value)
    setSelected(new Set())
  }

  function toggleSelect(id: number): void {
    setSelected((prev) => {
      const next = new Set(prev)
      if (next.has(id)) next.delete(id)
      else next.add(id)
      return next
    })
  }

  const allSelected = items.length > 0 && items.every((item) => selected.has(item.id))

  function toggleSelectAll(): void {
    setSelected(allSelected ? new Set() : new Set(items.map((item) => item.id)))
  }

  async function removeSelected(): Promise<void> {
    if (selected.size === 0 || batchBusy) return
    if (!window.confirm(`从生词本删除所选 ${selected.size} 个词条？笔记里已记录的关键词会保留。`))
      return
    setBatchBusy(true)
    const res = await window.api.words.removeMany([...selected])
    setBatchBusy(false)
    if (res.ok) {
      setSelected(new Set())
      setSelecting(false)
      if (page === 1) void load(query, 1)
      else setPage(1)
    } else {
      setError(res.error.message)
    }
  }

  const keyword = query.trim()

  return (
    <div className="page" ref={rootRef}>
      <div className="page-head wordbook-head">
        <div className="page-head-main">
          <h1>生词本</h1>
          <span className="meta-text">
            共 {total} 条{keyword !== '' ? ` · 搜索：${keyword}` : ''}
            {loading && items.length > 0 ? ' · 加载中…' : ''}
          </span>
        </div>
        <div className="head-actions">
          <form
            className="search-form"
            onSubmit={(event) => {
              event.preventDefault()
              submitSearch()
            }}
          >
            <input
              className="input search-input"
              value={query}
              onChange={(event) => setQuery(event.target.value)}
              placeholder="搜索单词或释义…"
              spellCheck={false}
            />
            {query !== '' && (
              <button
                type="button"
                className="link-btn search-clear"
                onClick={() => {
                  setQuery('')
                  if (page === 1) void load('', 1)
                  else setPage(1)
                }}
              >
                清空
              </button>
            )}
            <button className="btn" type="submit">
              搜索
            </button>
          </form>
          {onGoReview && (
            <button className="btn primary" onClick={onGoReview} title="用单词卡片复习生词">
              卡片复习
            </button>
          )}
          <button
            className={selecting ? 'btn active' : 'btn'}
            onClick={toggleSelecting}
            disabled={items.length === 0}
            title="批量选择并删除生词"
          >
            {selecting ? '退出批量' : '批量管理'}
          </button>
        </div>
      </div>

      {selecting && (
        <div className="batch-bar">
          <label className="batch-select-all">
            <input
              type="checkbox"
              className="batch-check"
              checked={allSelected}
              onChange={toggleSelectAll}
              disabled={items.length === 0}
            />
            <span>全选本页（{items.length}）</span>
          </label>
          <span className="meta-text">已选 {selected.size} 条</span>
          <span className="spacer" />
          <button
            className="btn danger"
            disabled={selected.size === 0 || batchBusy}
            onClick={() => void removeSelected()}
          >
            {batchBusy ? '删除中…' : `删除所选${selected.size > 0 ? `（${selected.size}）` : ''}`}
          </button>
        </div>
      )}

      {error && <div className="placeholder warn">{error}</div>}

      {!error && loading && items.length === 0 && <div className="placeholder">加载中…</div>}

      {!error && !loading && items.length === 0 && (
        <div className="placeholder">
          {keyword === ''
            ? '还没有生词。翻译后勾选关键词点「只保存单词」或「保存笔记」，单词会自动收进这里。'
            : `没有找到包含「${keyword}」的词条`}
        </div>
      )}

      {!error && items.length > 0 && (
        <>
          <div className="word-list wordbook-list">
            {items.map((word) => {
              const checked = selected.has(word.id)
              const summary = summarizeMeaning(word.meaningZh, word.pos)
              const expanded = expandedIds.has(word.id)
              const podcastExample = word.podcastExample
              return (
                <div
                  className={`word-card wordbook-card${checked ? ' is-selected' : ''}`}
                  key={word.id}
                  title={selecting ? undefined : '点击卡片查词典'}
                  onClick={() => {
                    if (selecting) toggleSelect(word.id)
                    else setLookupWord(word.lemma)
                  }}
                >
                  {selecting && (
                    <input
                      type="checkbox"
                      className="batch-check"
                      checked={checked}
                      onChange={() => toggleSelect(word.id)}
                      onClick={(event) => event.stopPropagation()}
                      aria-label={`选择生词 ${word.lemma}`}
                    />
                  )}
                  <div className="wordbook-main">
                    <div className="word-head">
                      <span className="word-surface">{word.lemma}</span>
                      {word.phonetic && <span className="word-phonetic">{word.phonetic}</span>}
                      {word.pos && <span className="word-pos">{word.pos}</span>}
                      <span className={`badge review-badge review-badge-${word.review.state}`}>
                        {word.review.state === 'new'
                          ? '新词'
                          : word.review.state === 'due'
                            ? '待复习'
                            : word.review.state === 'mastered'
                              ? '已掌握'
                              : '已安排'}
                      </span>
                    </div>
                    <div className="word-meaning">
                      {summary.primary || word.meaningZh}
                      {summary.hasMore && (
                        <button
                          type="button"
                          className="link-btn kw-more-btn"
                          onClick={(event) => {
                            event.stopPropagation()
                            toggleExpand(word.id)
                          }}
                        >
                          {expanded ? '收起释义' : `更多释义（+${summary.extraCount}）`}
                        </button>
                      )}
                    </div>
                    {expanded && summary.hasMore && (
                      <div className="word-meaning-full">{summary.fullText}</div>
                    )}
                    {word.example && <div className="word-example">{word.example}</div>}
                    {(word.hasNote || word.hasPodcast) && (
                      <div className="word-sources">
                        {word.hasNote && <span className="badge">笔记</span>}
                        {word.hasPodcast && <span className="badge">播客</span>}
                      </div>
                    )}
                    {podcastExample && (
                      <div className="word-example word-podcast-example">
                        <span>{podcastExample.example}</span>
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
                      </div>
                    )}
                    <div className="meta-text">
                      出现 {word.lookups} 次 · 最近 {formatTime(word.lastSeenAt)}
                      {word.word !== word.lemma ? ` · 最近词形：${word.word}` : ''}
                      {word.review.intervalDays > 0
                        ? ` · 复习间隔 ${formatReviewInterval(word.review.intervalDays)}`
                        : ''}
                      {word.review.dueAt !== null
                        ? ` · 下次复习 ${formatTime(word.review.dueAt)}`
                        : ''}
                    </div>
                  </div>
                  {!selecting && (
                    <button
                      className="btn-danger-ghost"
                      title="从生词本删除"
                      onClick={(event) => {
                        event.stopPropagation()
                        void remove(word.id)
                      }}
                    >
                      <svg
                        className="btn-icon"
                        viewBox="0 0 24 24"
                        width="13"
                        height="13"
                        fill="none"
                        stroke="currentColor"
                        strokeWidth="2"
                        strokeLinecap="round"
                        strokeLinejoin="round"
                        aria-hidden="true"
                      >
                        <path d="M3 6h18" />
                        <path d="M8 6V4a1 1 0 0 1 1-1h6a1 1 0 0 1 1 1v2" />
                        <path d="M19 6l-1 14a2 2 0 0 1-2 2H8a2 2 0 0 1-2-2L5 6" />
                        <path d="M10 11v6" />
                        <path d="M14 11v6" />
                      </svg>
                      删除
                    </button>
                  )}
                </div>
              )
            })}
          </div>

          {total > PAGE_SIZE && (
            <div className="pager">
              <span className="meta-text">
                第 {page} / {totalPages} 页 · 每页 {PAGE_SIZE} 条
              </span>
              <span className="spacer" />
              <button
                className="btn"
                disabled={page <= 1 || loading}
                onClick={() => goPage(page - 1)}
              >
                上一页
              </button>
              <button
                className="btn"
                disabled={page >= totalPages || loading}
                onClick={() => goPage(page + 1)}
              >
                下一页
              </button>
            </div>
          )}
        </>
      )}

      {lookupWord !== null && (
        <DictionaryModal word={lookupWord} onClose={() => setLookupWord(null)} />
      )}
    </div>
  )
}
