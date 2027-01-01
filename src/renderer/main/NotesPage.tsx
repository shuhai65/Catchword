import { useCallback, useEffect, useState } from 'react'
import type { NoteDetail, NoteSummary } from '../../shared/types'
import { KeywordCard } from '../shared/KeywordCard'
import { KeywordText } from '../shared/KeywordText'
import { SOURCE_LABEL, formatTime } from './format'

interface NotesPageProps {
  version: number
}

/** 每页条数：与生词本一致分页加载，避免笔记多时一次挂载上百张卡片 */
const PAGE_SIZE = 20

export function NotesPage({ version }: NotesPageProps): React.JSX.Element {
  const [query, setQuery] = useState('')
  const [page, setPage] = useState(1)
  const [items, setItems] = useState<NoteSummary[]>([])
  const [total, setTotal] = useState(0)
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState<string | null>(null)
  const [expandedId, setExpandedId] = useState<number | null>(null)
  const [details, setDetails] = useState<Record<number, NoteDetail>>({})
  /** 批量管理模式：显示勾选框，可多选后批量删除 */
  const [selecting, setSelecting] = useState(false)
  const [selected, setSelected] = useState<ReadonlySet<number>>(() => new Set())
  const [batchBusy, setBatchBusy] = useState(false)

  const load = useCallback(async (keyword: string, targetPage: number): Promise<void> => {
    setLoading(true)
    setError(null)
    const trimmed = keyword.trim()
    const queryParam = trimmed === '' ? undefined : trimmed
    const fetchPage = (pageNumber: number) =>
      window.api.notes.list({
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
    // 数据刷新后移除已不存在的选中项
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

  const totalPages = Math.max(1, Math.ceil(total / PAGE_SIZE))

  function submitSearch(): void {
    if (page === 1) void load(query, 1)
    else setPage(1)
  }

  function clearSearch(): void {
    setQuery('')
    if (page === 1) void load('', 1)
    else setPage(1)
  }

  function goPage(next: number): void {
    if (next < 1 || next > totalPages || next === page) return
    setPage(next)
  }

  async function toggle(id: number): Promise<void> {
    if (expandedId === id) {
      setExpandedId(null)
      return
    }
    setExpandedId(id)
    if (!details[id]) {
      const res = await window.api.notes.get(id)
      if (res.ok) setDetails((prev) => ({ ...prev, [id]: res.data }))
    }
  }

  async function remove(id: number): Promise<void> {
    if (!window.confirm('删除这条笔记？生词本里的单词会保留，不受影响。')) return
    const res = await window.api.notes.remove(id)
    if (res.ok) {
      setExpandedId(null)
      setDetails((prev) => {
        const next = { ...prev }
        delete next[id]
        return next
      })
    } else {
      setError(res.error.message)
    }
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
    if (!window.confirm(`删除所选 ${selected.size} 条笔记？生词本里的单词会保留，不受影响。`))
      return
    setBatchBusy(true)
    const res = await window.api.notes.removeMany([...selected])
    setBatchBusy(false)
    if (res.ok) {
      setSelected(new Set())
      setExpandedId(null)
      setSelecting(false)
      if (page === 1) void load(query, 1)
      else setPage(1)
    } else {
      setError(res.error.message)
    }
  }

  const keyword = query.trim()

  return (
    <div className="page">
      <div className="page-head wordbook-head">
        <div className="page-head-main">
          <h1>笔记</h1>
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
              placeholder="搜索原文或译文…"
              spellCheck={false}
            />
            {query !== '' && (
              <button type="button" className="link-btn search-clear" onClick={clearSearch}>
                清空
              </button>
            )}
            <button className="btn" type="submit">
              搜索
            </button>
          </form>
          <button
            className={selecting ? 'btn active' : 'btn'}
            onClick={toggleSelecting}
            disabled={items.length === 0}
            title="批量选择并删除笔记"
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
            ? '还没有笔记。在「翻译」页翻译一段英文并点「保存笔记」，这里就会出现记录。'
            : `没有找到包含「${keyword}」的笔记`}
        </div>
      )}

      {!error && items.length > 0 && (
        <div className="note-list">
          {items.map((note) => {
            const detail = details[note.id]
            const expanded = expandedId === note.id
            const checked = selected.has(note.id)
            return (
              <article
                className={`note-item${checked ? ' is-selected' : ''}`}
                key={note.id}
                onClick={() => {
                  if (selecting) toggleSelect(note.id)
                }}
              >
                <header className="note-head">
                  {selecting && (
                    <input
                      type="checkbox"
                      className="batch-check"
                      checked={checked}
                      onChange={() => toggleSelect(note.id)}
                      onClick={(event) => event.stopPropagation()}
                      aria-label={`选择笔记 ${note.id}`}
                    />
                  )}
                  <span className="badge">{SOURCE_LABEL[note.source] ?? note.source}</span>
                  <span className="meta-text">{formatTime(note.createdAt)}</span>
                  <span className="meta-text">{note.wordCount} 个关键词</span>
                  <span className="spacer" />
                  {!selecting && (
                    <>
                      <button
                        className="link-btn"
                        onClick={(event) => {
                          event.stopPropagation()
                          void toggle(note.id)
                        }}
                      >
                        {expanded ? '收起' : '展开'}
                      </button>
                      <button
                        className="btn-danger-ghost compact"
                        title="删除这条笔记"
                        onClick={(event) => {
                          event.stopPropagation()
                          void remove(note.id)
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
                    </>
                  )}
                </header>
                <p className="note-original">
                  {detail && detail.words.length > 0 ? (
                    <KeywordText text={note.originalText} words={detail.words} />
                  ) : (
                    note.originalText
                  )}
                </p>
                {!expanded && <p className="note-translated">{note.translatedText}</p>}

                {expanded && !selecting && (
                  <div className="note-detail">
                    <div className="result-label">译文</div>
                    <p className="translation">{note.translatedText}</p>
                    {detail ? (
                      <>
                        {detail.correctedText !== detail.originalText && (
                          <>
                            <div className="result-label">
                              纠正后的原文
                              {detail.words.length > 0 && (
                                <span className="label-hint">加粗高亮的词为关键词</span>
                              )}
                            </div>
                            <p className="source-text">
                              <KeywordText text={detail.correctedText} words={detail.words} />
                            </p>
                          </>
                        )}
                        {detail.words.length > 0 && (
                          <>
                            <div className="result-label">关键词（{detail.words.length}）</div>
                            <div className="word-list compact">
                              {detail.words.map((word) => (
                                <KeywordCard key={word.lemma} word={word} />
                              ))}
                            </div>
                          </>
                        )}
                      </>
                    ) : (
                      <p className="meta-text">加载详情…</p>
                    )}
                  </div>
                )}
              </article>
            )
          })}
        </div>
      )}

      {!error && total > PAGE_SIZE && (
        <div className="pager">
          <span className="meta-text">
            第 {page} / {totalPages} 页 · 每页 {PAGE_SIZE} 条
          </span>
          <span className="spacer" />
          <button className="btn" disabled={page <= 1 || loading} onClick={() => goPage(page - 1)}>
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
    </div>
  )
}
