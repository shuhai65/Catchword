import { useCallback, useEffect, useState } from 'react'
import type {
  DownloadRecord,
  Episode,
  Podcast,
  PodcastFeedPreview,
} from '../../shared/podcast/types'
import { RECOMMENDATION_CATEGORIES } from '../../shared/podcast/recommendations'
import type { PodcastRecommendationView } from '../../shared/podcast/recommendations'
import { formatDate, formatDuration } from './format'
import { useAsrJob } from './podcast/asr-job'
import { PlayerPage } from './podcast/PlayerPage'
import { closePage, playEpisode, togglePlay, usePlayer } from './podcast/player'

type Message = { kind: 'ok' | 'error'; text: string }

function downloadPercent(record: DownloadRecord): number {
  if (record.totalBytes <= 0) return 0
  return Math.min(100, Math.round((record.bytesDownloaded / record.totalBytes) * 100))
}

function PodcastCover({ url, title }: { url: string; title: string }): React.JSX.Element {
  const [broken, setBroken] = useState(false)
  if (url === '' || broken) {
    const letter = (title.trim().charAt(0) || '播').toUpperCase()
    return <span className="podcast-cover podcast-cover-fallback">{letter}</span>
  }
  return (
    <img
      className="podcast-cover"
      src={url}
      alt=""
      loading="lazy"
      onError={() => setBroken(true)}
    />
  )
}

/**
 * 播客页（M5：订阅、刷新、节目与单集列表；见 docs/01-product.md §8.3）。
 * 播放页 / 字幕 / 翻译在 M6–M8 接入，本页只负责订阅与列表。
 */
export function PodcastPage(): React.JSX.Element {
  const [podcasts, setPodcasts] = useState<Podcast[]>([])
  const [selectedId, setSelectedId] = useState<string | null>(null)
  const [episodes, setEpisodes] = useState<Episode[]>([])
  const [listError, setListError] = useState<string | null>(null)
  const [episodeError, setEpisodeError] = useState<string | null>(null)
  const [tick, setTick] = useState(0)

  const [addOpen, setAddOpen] = useState(false)
  const [input, setInput] = useState('')
  const [preview, setPreview] = useState<PodcastFeedPreview | null>(null)
  const [previewInput, setPreviewInput] = useState('')
  const [previewBusy, setPreviewBusy] = useState(false)
  const [addBusy, setAddBusy] = useState(false)
  const [addMessage, setAddMessage] = useState<Message | null>(null)

  const [refreshBusy, setRefreshBusy] = useState(false)
  const [refreshMessage, setRefreshMessage] = useState<Message | null>(null)
  const [confirmRemoveId, setConfirmRemoveId] = useState<string | null>(null)
  const [localOpen, setLocalOpen] = useState(false)
  const [localBusy, setLocalBusy] = useState<'folder' | 'files' | null>(null)
  const [localMessage, setLocalMessage] = useState<Message | null>(null)
  const [recommendOpen, setRecommendOpen] = useState(false)
  const [recommendations, setRecommendations] = useState<PodcastRecommendationView[]>([])
  const [recommendLoaded, setRecommendLoaded] = useState(false)
  const [recommendBusyId, setRecommendBusyId] = useState<string | null>(null)
  const [recommendMessage, setRecommendMessage] = useState<Message | null>(null)
  const [downloads, setDownloads] = useState<Record<string, DownloadRecord>>({})
  const [episodeQuery, setEpisodeQuery] = useState('')
  const [visibleCount, setVisibleCount] = useState(60)
  const player = usePlayer()
  const asrJob = useAsrJob()

  const reload = useCallback(() => setTick((value) => value + 1), [])

  useEffect(() => {
    window.api.podcast.onChanged(reload)
    window.api.podcast.onDownloadProgress((record) => {
      setDownloads((prev) => ({ ...prev, [record.episodeId]: record }))
      if (record.state === 'completed' || record.state === 'failed' || record.state === 'cancelled')
        reload()
    })
    void window.api.podcast.downloadList().then((res) => {
      if (!res.ok) return
      const map: Record<string, DownloadRecord> = {}
      for (const record of res.data) map[record.episodeId] = record
      setDownloads(map)
    })
  }, [reload])

  useEffect(() => {
    let cancelled = false
    void window.api.podcast.list().then((res) => {
      if (cancelled) return
      if (!res.ok) {
        setListError(res.error.message)
        return
      }
      setListError(null)
      setPodcasts(res.data)
      setSelectedId((prev) => {
        if (prev && res.data.some((item) => item.id === prev)) return prev
        return res.data[0]?.id ?? null
      })
    })
    return () => {
      cancelled = true
    }
  }, [tick])

  useEffect(() => {
    let cancelled = false
    void window.api.podcast.recommendations().then((res) => {
      if (cancelled) return
      setRecommendLoaded(true)
      if (!res.ok) return
      setRecommendations(res.data)
    })
    return () => {
      cancelled = true
    }
  }, [tick])

  useEffect(() => {
    setEpisodeQuery('')
    setVisibleCount(60)
    if (!selectedId) {
      setEpisodes([])
      return
    }
    let cancelled = false
    void window.api.podcast.episodes(selectedId).then((res) => {
      if (cancelled) return
      if (!res.ok) {
        setEpisodeError(res.error.message)
        setEpisodes([])
        return
      }
      setEpisodeError(null)
      setEpisodes(res.data)
    })
    return () => {
      cancelled = true
    }
  }, [selectedId, tick])

  async function runPreview(): Promise<void> {
    const text = input.trim()
    if (text === '') {
      setAddMessage({ kind: 'error', text: '请输入播客链接' })
      return
    }
    setPreviewBusy(true)
    setAddMessage(null)
    setPreview(null)
    const res = await window.api.podcast.previewFeed(text)
    setPreviewBusy(false)
    if (!res.ok) {
      setAddMessage({ kind: 'error', text: res.error.message })
      return
    }
    setPreview(res.data)
    setPreviewInput(text)
  }

  async function runAdd(): Promise<void> {
    if (previewInput === '') return
    setAddBusy(true)
    const res = await window.api.podcast.add(previewInput)
    setAddBusy(false)
    if (!res.ok) {
      setAddMessage({ kind: 'error', text: res.error.message })
      return
    }
    setAddOpen(false)
    setInput('')
    setPreview(null)
    setPreviewInput('')
    setAddMessage(null)
    setRefreshMessage(null)
    setSelectedId(res.data.id)
    reload()
  }

  async function runImportLocal(kind: 'folder' | 'files'): Promise<void> {
    if (localBusy !== null) return
    setLocalBusy(kind)
    setLocalMessage(null)
    const res =
      kind === 'folder'
        ? await window.api.podcast.importLocalFolder()
        : await window.api.podcast.importLocalFiles()
    setLocalBusy(null)
    if (!res.ok) {
      setLocalMessage({ kind: 'error', text: res.error.message })
      return
    }
    if (res.data.canceled) return
    const summary = res.data.summary
    const first = summary.podcasts[0]
    if (!first) {
      setLocalMessage({ kind: 'error', text: '没有找到可导入的音频文件' })
      return
    }
    const more = summary.podcasts.length > 1 ? `（共 ${summary.podcasts.length} 个文件夹）` : ''
    setLocalMessage({
      kind: 'ok',
      text: `已导入「${first.title}」${summary.totalEpisodes} 集，其中 ${summary.totalWithTranscript} 集带字幕${more}`,
    })
    setLocalOpen(false)
    setSelectedId(first.podcastId)
    reload()
  }

  async function runRecommendSubscribe(item: PodcastRecommendationView): Promise<void> {
    if (recommendBusyId !== null || item.subscribed) return
    setRecommendBusyId(item.id)
    setRecommendMessage(null)
    const res = await window.api.podcast.add(item.feedUrl)
    setRecommendBusyId(null)
    if (!res.ok) {
      setRecommendMessage({
        kind: 'error',
        text: `订阅「${item.title}」失败：${res.error.message}`,
      })
      return
    }
    setRecommendMessage({
      kind: 'ok',
      text: `已订阅「${res.data.title}」（${res.data.episodeCount} 集）`,
    })
    // 从空态一键订阅后保持推荐面板展开，方便看到「已订阅」状态与继续订阅其他节目
    setRecommendOpen(true)
    setRefreshMessage(null)
    setSelectedId(res.data.id)
    reload()
  }

  async function runRefresh(podcastId?: string): Promise<void> {
    setRefreshBusy(true)
    setRefreshMessage(null)
    const res = await window.api.podcast.refresh(podcastId)
    setRefreshBusy(false)
    if (!res.ok) {
      setRefreshMessage({ kind: 'error', text: res.error.message })
      return
    }
    setRefreshMessage({
      kind: 'ok',
      text: res.data.updated > 0 ? `已更新 ${res.data.updated} 个节目` : '已是最新',
    })
    reload()
  }

  async function runRemove(podcastId: string): Promise<void> {
    const res = await window.api.podcast.remove(podcastId)
    setConfirmRemoveId(null)
    if (!res.ok) {
      setRefreshMessage({ kind: 'error', text: res.error.message })
      return
    }
    setRefreshMessage({ kind: 'ok', text: '已取消订阅' })
    if (selectedId === podcastId) setSelectedId(null)
    reload()
  }

  async function runDownload(episodeId: string): Promise<void> {
    const res = await window.api.podcast.downloadStart(episodeId)
    if (!res.ok) {
      setRefreshMessage({ kind: 'error', text: res.error.message })
      return
    }
    setDownloads((prev) => ({ ...prev, [episodeId]: res.data }))
  }

  async function runCancelDownload(episodeId: string): Promise<void> {
    await window.api.podcast.downloadCancel(episodeId)
  }

  async function runRemoveDownload(episodeId: string): Promise<void> {
    const res = await window.api.podcast.downloadRemove(episodeId)
    if (!res.ok) {
      setRefreshMessage({ kind: 'error', text: res.error.message })
      return
    }
    setDownloads((prev) => {
      const next = { ...prev }
      delete next[episodeId]
      return next
    })
    reload()
  }

  const selected = podcasts.find((item) => item.id === selectedId) ?? null
  const episodeKeyword = episodeQuery.trim().toLowerCase()
  const filteredEpisodes =
    episodeKeyword === ''
      ? episodes
      : episodes.filter(
          (ep) =>
            ep.title.toLowerCase().includes(episodeKeyword) ||
            ep.description.toLowerCase().includes(episodeKeyword),
        )
  const visibleEpisodes = filteredEpisodes.slice(0, visibleCount)

  // 推荐订阅面板：没有订阅时默认展开（空态推荐），已有订阅时由头部「推荐订阅」按钮展开
  const showRecommend = recommendOpen || podcasts.length === 0
  const recommendPanel = showRecommend ? (
    <div className="podcast-panel podcast-recommend" data-testid="podcast-recommend-panel">
      <div className="recommend-head">
        <div>
          <strong>推荐订阅</strong>
          <span className="meta-text">
            精选英文播客，点「订阅」即可一键订阅（无需粘贴链接）；BBC 等海外源需要可用的系统代理
          </span>
        </div>
      </div>
      {recommendMessage && (
        <p className={recommendMessage.kind === 'ok' ? 'msg ok' : 'msg warn'}>
          {recommendMessage.text}
        </p>
      )}
      {RECOMMENDATION_CATEGORIES.map((category) => {
        const items = recommendations.filter((item) => item.category === category.id)
        if (items.length === 0) return null
        return (
          <div key={category.id} className="recommend-group">
            <div className="recommend-group-head">
              <span className="recommend-group-title">{category.label}</span>
              <span className="meta-text">{category.hint}</span>
            </div>
            <div className="recommend-grid">
              {items.map((item) => {
                const busy = recommendBusyId === item.id
                return (
                  <div
                    key={item.id}
                    className={item.subscribed ? 'recommend-card subscribed' : 'recommend-card'}
                    data-testid={`recommend-card-${item.id}`}
                  >
                    <div className="recommend-card-main">
                      <div className="recommend-card-head">
                        <PodcastCover url="" title={item.title} />
                        <div className="recommend-card-title">
                          <strong>{item.title}</strong>
                          <span className="meta-text">{item.publisher}</span>
                        </div>
                      </div>
                      <div className="recommend-tags">
                        <span className="badge">{item.accent}</span>
                        <span className="badge">{item.level}</span>
                        <span className="meta-text">{item.format}</span>
                      </div>
                      <p className="recommend-desc">{item.description}</p>
                    </div>
                    <button
                      type="button"
                      className={item.subscribed ? 'btn active' : 'btn primary'}
                      disabled={item.subscribed || recommendBusyId !== null}
                      onClick={() => void runRecommendSubscribe(item)}
                    >
                      {item.subscribed ? '已订阅' : busy ? '订阅中…' : '订阅'}
                    </button>
                  </div>
                )
              })}
            </div>
          </div>
        )
      })}
      {!recommendLoaded && <p className="meta-text">正在加载推荐…</p>}
      {recommendLoaded && recommendations.length === 0 && (
        <p className="meta-text">暂无推荐内容。</p>
      )}
    </div>
  ) : null

  if (player.pageOpen) {
    return <PlayerPage onBack={closePage} />
  }

  return (
    <section className="podcast-page">
      <div className="podcast-head">
        <div>
          <h1>播客</h1>
          <span className="meta-text">
            订阅英文播客或导入本地音频，支持后台播放、双语字幕、点词入生词本与本集总结
          </span>
        </div>
        <div className="head-actions">
          <button
            className="btn primary"
            onClick={() => {
              setAddOpen((value) => !value)
              setAddMessage(null)
            }}
          >
            {addOpen ? '收起' : '订阅播客'}
          </button>
          {podcasts.length > 0 && (
            <button
              className="btn"
              data-testid="recommend-toggle"
              onClick={() => {
                setRecommendOpen((value) => !value)
                setRecommendMessage(null)
              }}
            >
              {recommendOpen ? '收起推荐' : '推荐订阅'}
            </button>
          )}
          <button
            className="btn"
            onClick={() => {
              setLocalOpen((value) => !value)
              setLocalMessage(null)
            }}
          >
            {localOpen ? '收起导入' : '导入本地'}
          </button>
          <button
            className="btn"
            disabled={refreshBusy || podcasts.length === 0}
            onClick={() => void runRefresh()}
          >
            {refreshBusy ? '刷新中…' : '刷新全部'}
          </button>
        </div>
      </div>

      {refreshMessage && (
        <p className={refreshMessage.kind === 'ok' ? 'msg ok' : 'msg warn'}>
          {refreshMessage.text}
        </p>
      )}
      {localMessage && (
        <p className={localMessage.kind === 'ok' ? 'msg ok' : 'msg warn'}>{localMessage.text}</p>
      )}

      {localOpen && (
        <div className="podcast-panel podcast-add" data-testid="local-import-panel">
          <p className="setting-desc">
            导入本地音频（mp3 / m4a / aac / ogg / opus / flac / wav）与同目录同名字幕（.lrc / .srt /
            .vtt / .json）。文件夹导入会把该文件夹下的音频归为一个本地节目并自动配对同名 LRC
            等字幕；音频文件留在原位置，不复制不修改。
          </p>
          <div className="actions-row left">
            <button
              className="btn primary"
              data-testid="local-import-folder"
              disabled={localBusy !== null}
              onClick={() => void runImportLocal('folder')}
            >
              {localBusy === 'folder' ? '导入中…' : '选择文件夹…'}
            </button>
            <button
              className="btn"
              data-testid="local-import-files"
              disabled={localBusy !== null}
              onClick={() => void runImportLocal('files')}
            >
              {localBusy === 'files' ? '导入中…' : '选择文件（可多选）…'}
            </button>
          </div>
        </div>
      )}

      {addOpen && (
        <div className="podcast-panel podcast-add">
          <div className="podcast-add-row">
            <input
              className="input"
              placeholder="粘贴 RSS / Apple Podcasts / 小宇宙 链接"
              value={input}
              onChange={(event) => setInput(event.target.value)}
              onKeyDown={(event) => {
                if (event.key === 'Enter') void runPreview()
              }}
            />
            <button className="btn" disabled={previewBusy} onClick={() => void runPreview()}>
              {previewBusy ? '解析中…' : '解析'}
            </button>
          </div>
          <p className="field-hint">
            支持 RSS 直链、Apple Podcasts 与 小宇宙 的节目链接；单个视频暂不支持。
          </p>
          {preview && (
            <div className="podcast-preview">
              <PodcastCover url={preview.artworkUrl} title={preview.title} />
              <div className="podcast-preview-main">
                <strong>{preview.title}</strong>
                <span className="meta-text">
                  {preview.author} · {preview.episodeCount} 集
                </span>
                {preview.description !== '' && (
                  <p className="podcast-desc">{preview.description}</p>
                )}
              </div>
              <button className="btn primary" disabled={addBusy} onClick={() => void runAdd()}>
                {addBusy ? '订阅中…' : '确认订阅'}
              </button>
            </div>
          )}
          {addMessage && (
            <p className={addMessage.kind === 'ok' ? 'msg ok' : 'msg warn'}>{addMessage.text}</p>
          )}
        </div>
      )}

      {listError && <p className="msg warn">{listError}</p>}

      {podcasts.length === 0 ? (
        <>
          <div className="placeholder">
            还没有订阅播客或导入本地音频。可以从下方「推荐订阅」一键订阅英文播客，或点右上角「订阅播客」粘贴
            RSS / Apple Podcasts / 小宇宙 链接，或点「导入本地」选择本地 MP3 文件夹（自动配对同名
            LRC 等字幕）。
          </div>
          {recommendPanel}
        </>
      ) : (
        <>
          {recommendPanel}
          <div className="podcast-layout">
            <aside className="podcast-panel podcast-list">
              {podcasts.map((item) => (
                <button
                  key={item.id}
                  className={item.id === selectedId ? 'podcast-item active' : 'podcast-item'}
                  onClick={() => setSelectedId(item.id)}
                >
                  <PodcastCover url={item.artworkUrl} title={item.title} />
                  <span className="podcast-item-main">
                    <span className="podcast-item-title">{item.title}</span>
                    <span className="meta-text">{item.author || '未知作者'}</span>
                  </span>
                  {item.unplayedCount > 0 && <span className="badge">{item.unplayedCount}</span>}
                </button>
              ))}
            </aside>

            <div className="podcast-panel episode-panel">
              {selected && (
                <div className="episode-head">
                  <div>
                    <h2>{selected.title}</h2>
                    <span className="meta-text">
                      {selected.episodeCount} 集 · 未听 {selected.unplayedCount}
                    </span>
                  </div>
                  <div className="head-actions">
                    {selected.source !== 'local' && (
                      <button
                        className="btn"
                        disabled={refreshBusy}
                        onClick={() => void runRefresh(selected.id)}
                      >
                        {refreshBusy ? '刷新中…' : '刷新'}
                      </button>
                    )}
                    {confirmRemoveId === selected.id ? (
                      <>
                        <button className="btn danger" onClick={() => void runRemove(selected.id)}>
                          {selected.source === 'local' ? '确认移除' : '确认取消订阅'}
                        </button>
                        <button className="btn" onClick={() => setConfirmRemoveId(null)}>
                          返回
                        </button>
                      </>
                    ) : (
                      <button className="btn" onClick={() => setConfirmRemoveId(selected.id)}>
                        取消订阅
                      </button>
                    )}
                  </div>
                </div>
              )}
              {episodeError && <p className="msg warn">{episodeError}</p>}
              {episodes.length > 0 && (
                <div className="episode-filter">
                  <input
                    className="input episode-search"
                    value={episodeQuery}
                    onChange={(event) => {
                      setEpisodeQuery(event.target.value)
                      setVisibleCount(60)
                    }}
                    placeholder="筛选单集标题…"
                    aria-label="筛选单集"
                    spellCheck={false}
                  />
                  {episodeQuery !== '' && (
                    <button
                      type="button"
                      className="link-btn"
                      onClick={() => {
                        setEpisodeQuery('')
                        setVisibleCount(60)
                      }}
                    >
                      清空
                    </button>
                  )}
                  <span className="meta-text episode-count">
                    {episodeKeyword === ''
                      ? `共 ${episodes.length} 集`
                      : `匹配 ${filteredEpisodes.length} / ${episodes.length} 集`}
                  </span>
                </div>
              )}
              {episodes.length === 0 ? (
                <div className="placeholder">这个节目还没有单集。</div>
              ) : filteredEpisodes.length === 0 ? (
                <div className="placeholder">没有匹配「{episodeQuery.trim()}」的单集。</div>
              ) : (
                <ul className="episode-list">
                  {visibleEpisodes.map((ep) => {
                    const record = downloads[ep.id]
                    const isCurrent = player.episode?.id === ep.id
                    const isPlaying = isCurrent && player.playing
                    const downloading =
                      record !== undefined &&
                      (record.state === 'downloading' || record.state === 'queued')
                    const downloaded = ep.downloaded || record?.state === 'completed'
                    const failed = record?.state === 'failed'
                    const asrHere = asrJob?.episodeId === ep.id ? asrJob : null
                    const asrRunning = asrHere?.status === 'running'
                    return (
                      <li
                        key={ep.id}
                        className={isCurrent ? 'episode-item active' : 'episode-item'}
                      >
                        <div className="episode-main">
                          <span className="episode-title">{ep.title}</span>
                          <span className="episode-meta meta-text">
                            {ep.localFile
                              ? '本地音频'
                              : ep.publishedAt !== ''
                                ? formatDate(ep.publishedAt)
                                : '日期未知'}
                            {ep.durationSec > 0 ? ` · ${formatDuration(ep.durationSec)}` : ''}
                          </span>
                          <div className="episode-tags">
                            {ep.hasTranscript && <span className="badge">有字幕</span>}
                            {ep.played && <span className="badge">已听</span>}
                            {ep.localFile && <span className="badge">本地</span>}
                            {!ep.localFile && downloaded && <span className="badge">已下载</span>}
                            {asrRunning && (
                              <span
                                className="badge badge-running"
                                data-testid={`asr-job-${ep.id}`}
                              >
                                本机识别中{' '}
                                {asrHere.phase === 'preparing'
                                  ? '准备音频'
                                  : asrHere.total > 0
                                    ? `${Math.min(99, Math.round((asrHere.done / asrHere.total) * 100))}%`
                                    : '启动中'}
                              </span>
                            )}
                          </div>
                        </div>
                        <div className="episode-actions">
                          <button
                            className={isCurrent ? 'btn primary' : 'btn'}
                            aria-label={isPlaying ? '暂停' : '播放'}
                            onClick={() => {
                              if (isCurrent) togglePlay()
                              else void playEpisode(ep, selected?.title ?? '')
                            }}
                          >
                            {isPlaying ? '⏸ 暂停' : '▶ 播放'}
                          </button>
                          {ep.localFile ? null : downloading ? (
                            <button
                              className="btn"
                              title="点击取消下载"
                              onClick={() => void runCancelDownload(ep.id)}
                            >
                              下载中 {record ? downloadPercent(record) : 0}%
                            </button>
                          ) : downloaded ? (
                            <button
                              className="btn"
                              title="删除本地下载文件"
                              onClick={() => void runRemoveDownload(ep.id)}
                            >
                              删除下载
                            </button>
                          ) : (
                            <button
                              className="btn"
                              disabled={ep.audioUrl === ''}
                              onClick={() => void runDownload(ep.id)}
                            >
                              {failed ? '重试下载' : '下载'}
                            </button>
                          )}
                        </div>
                      </li>
                    )
                  })}
                </ul>
              )}
              {filteredEpisodes.length > visibleCount && (
                <div className="episode-more-row">
                  <button
                    type="button"
                    className="btn"
                    onClick={() => setVisibleCount((value) => value + 60)}
                  >
                    显示更多（还有 {filteredEpisodes.length - visibleCount} 集）
                  </button>
                </div>
              )}
            </div>
          </div>
        </>
      )}
    </section>
  )
}
