import { memo, useCallback, useEffect, useRef, useState } from 'react'
import { findActiveCueIndex } from '../../../shared/podcast/transcript-parser'
import { parseKeywordEntries } from '../../../shared/podcast/translate-parse'
import type {
  AsrStatus,
  Cue,
  PodcastTranslationMode,
  SubtitleDisplay,
  TranscriptResult,
  TranslationKind,
} from '../../../shared/podcast/types'
import { formatDuration } from '../format'
import { cancelLocalAsrJob, getAsrJob, startLocalAsrJob, useAsrJob } from './asr-job'
import { LocalModelPicker } from './LocalModelPicker'
import { seekTo } from './player'

interface TranscriptViewProps {
  episodeId: string
  /** 当前播放位置（秒） */
  currentTimeSec: number
}

const DISPLAY_OPTIONS: Array<{ value: SubtitleDisplay; label: string }> = [
  { value: 'original', label: '原文' },
  { value: 'translated', label: '译文' },
  { value: 'bilingual', label: '双语' },
]

interface WordCardState {
  word: string
  pos: string
  phonetic: string
  meaning: string
  example: string
  startMs: number
  status: 'idle' | 'saving' | 'saved'
  message?: string
}

function sourceLabel(transcript: TranscriptResult): string {
  if (transcript.source === 'feed') {
    return transcript.format === 'lrc' ? '本地字幕 · LRC' : '官方字幕'
  }
  if (transcript.source === 'asr') {
    if (transcript.format === 'local') {
      return transcript.model !== '' ? `本机识别 · ${transcript.model}` : '本机识别'
    }
    return transcript.model !== '' ? `AI 识别 · ${transcript.model}` : 'AI 识别'
  }
  return ''
}

type WordCardSeed = Omit<WordCardState, 'status'>

interface CueListProps {
  cues: Cue[]
  activeIndex: number
  display: SubtitleDisplay
  translations: string[]
  keywords: string[]
  listRef: React.RefObject<HTMLDivElement | null>
  activeRef: React.RefObject<HTMLDivElement | null>
  onSeek: (startMs: number) => void
  onWordClick: (seed: WordCardSeed) => void
  onUserScroll: () => void
}

/**
 * 字幕列表（memo）：播放时 currentTimeSec 每 ~250ms 更新一次，但只有 activeIndex 变化时才重渲染，
 * 避免几百句字幕每次 timeupdate 都全量 diff 导致滚动卡顿。
 */
const CueList = memo(function CueList({
  cues,
  activeIndex,
  display,
  translations,
  keywords,
  listRef,
  activeRef,
  onSeek,
  onWordClick,
  onUserScroll,
}: CueListProps): React.JSX.Element {
  return (
    <div
      className="transcript-list"
      ref={listRef}
      onWheel={onUserScroll}
      onTouchMove={onUserScroll}
      onPointerDown={(event) => {
        // 点击词片 / 按钮不暂停跟随（点击字幕句由 onClick 重新开启跟随）
        if ((event.target as HTMLElement).closest('button')) return
        onUserScroll()
      }}
    >
      {cues.map((cue, index) => {
        const translatedLine = (translations[index] ?? '').trim()
        const keywordEntry = (keywords[index] ?? '').trim()
        const keywordItems = keywordEntry !== '' ? parseKeywordEntries(keywordEntry) : []
        const showOriginal = display !== 'translated' || translatedLine === ''
        const showTranslation = display !== 'original'
        return (
          <div
            key={`${cue.startMs}-${index}`}
            ref={index === activeIndex ? activeRef : undefined}
            className={index === activeIndex ? 'cue-item active' : 'cue-item'}
            data-testid="cue-item"
            onClick={() => onSeek(cue.startMs)}
          >
            <span className="cue-time">{formatDuration(cue.startMs / 1000) || '0:00'}</span>
            <div className="cue-text">
              {showOriginal && <div className="cue-original">{cue.text}</div>}
              {showTranslation && (translatedLine !== '' || display === 'translated') && (
                <div
                  className={translatedLine !== '' ? 'cue-trans' : 'cue-trans cue-trans-pending'}
                >
                  {translatedLine}
                </div>
              )}
              {keywordItems.length > 0 && (
                <div className="cue-keywords">
                  {keywordItems.map((item) => (
                    <button
                      key={`${item.word}-${item.meaning}`}
                      type="button"
                      className="kw-chip"
                      onClick={(event) => {
                        event.stopPropagation()
                        onWordClick({
                          word: item.word,
                          pos: item.pos,
                          phonetic: item.phonetic,
                          meaning: item.meaning,
                          example: cue.text,
                          startMs: cue.startMs,
                        })
                      }}
                    >
                      {item.word}
                      {item.pos !== '' && <span className="kw-chip-pos">{item.pos}</span>}
                    </button>
                  ))}
                </div>
              )}
            </div>
          </div>
        )
      })}
    </div>
  )
})

function mergeLines(
  prev: string[],
  items: { index: number; text: string }[],
  total: number,
): string[] {
  const next = new Array<string>(
    Math.max(total, prev.length, ...items.map((item) => item.index + 1)),
  ).fill('')
  for (let i = 0; i < prev.length; i++) next[i] = prev[i] ?? ''
  for (const item of items) next[item.index] = item.text
  return next
}

/**
 * 字幕视图（M7 / M8，见 docs/01-product.md §8.3.3 / 05 §8.3–8.4）：
 * 官方字幕（缓存 → 抓取）逐句展示；当前句高亮跟随并自动滚动；点句跳转；
 * 原文 / 译文 / 双语三态；完整翻译与关键词标注（流式、可停可续、关键词词片点击加入生词本）；
 * 无字幕时提供「AI 识别字幕（云端）」与「本机识别（Whisper）」（旁侧快速选择本机模型）。
 */
export function TranscriptView({
  episodeId,
  currentTimeSec,
}: TranscriptViewProps): React.JSX.Element {
  const [transcript, setTranscript] = useState<TranscriptResult | null>(null)
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState<string | null>(null)
  const [transcribing, setTranscribing] = useState(false)
  const [transcribeMessage, setTranscribeMessage] = useState<string | null>(null)
  const [asrStatus, setAsrStatus] = useState<AsrStatus | null>(null)
  const [modelBusy, setModelBusy] = useState(false)
  const [display, setDisplay] = useState<SubtitleDisplay>('bilingual')
  const [mode, setMode] = useState<PodcastTranslationMode>('full')
  const [translations, setTranslations] = useState<string[]>([])
  const [keywords, setKeywords] = useState<string[]>([])
  const [translating, setTranslating] = useState(false)
  const [translateMessage, setTranslateMessage] = useState<string | null>(null)
  const [wordCard, setWordCard] = useState<WordCardState | null>(null)
  const [nowMs, setNowMs] = useState(() => Date.now())
  const [toolsOpen, setToolsOpen] = useState(false)

  const activeRef = useRef<HTMLDivElement | null>(null)
  const listRef = useRef<HTMLDivElement | null>(null)
  const followRef = useRef(true)
  const [followPaused, setFollowPaused] = useState(false)
  const episodeRef = useRef(episodeId)
  const cuesCountRef = useRef(0)
  const handledJobRef = useRef('')

  const asrJob = useAsrJob()
  const activeJob = asrJob && asrJob.episodeId === episodeId ? asrJob : null
  const localRunning = activeJob?.status === 'running'
  const cues = transcript?.cues ?? []
  cuesCountRef.current = cues.length
  const localModel = asrStatus?.models.find((item) => item.active && item.installed)?.id ?? ''

  useEffect(() => {
    episodeRef.current = episodeId
  }, [episodeId])

  const load = useCallback(async (): Promise<void> => {
    setLoading(true)
    setError(null)
    setTranscript(null)
    setTranslations([])
    setKeywords([])
    setTranslateMessage(null)
    setWordCard(null)
    setTranslating(false)
    setTranscribing(false)
    setTranscribeMessage(null)
    followRef.current = true
    setFollowPaused(false)
    const res = await window.api.podcast.transcriptGet(episodeId)
    setLoading(false)
    if (!res.ok) {
      setError(res.error.message)
      return
    }
    setTranscript(res.data)
  }, [episodeId])

  const loadCached = useCallback(
    async (kind: TranslationKind): Promise<void> => {
      const res = await window.api.podcast.translation(episodeId, kind)
      if (!res.ok) return
      if (kind === 'keyword') setKeywords(res.data.lines)
      else setTranslations(res.data.lines)
    },
    [episodeId],
  )

  useEffect(() => {
    void load()
    void (async () => {
      const res = await window.api.settings.get()
      if (!res.ok) return
      setDisplay(res.data.podcast.subtitleDisplay)
      const nextMode = res.data.podcast.translationMode
      setMode(nextMode)
      await loadCached(nextMode === 'keyword' ? 'keyword' : 'translation')
    })()
    void (async () => {
      const res = await window.api.podcast.asrStatus()
      if (res.ok) setAsrStatus(res.data)
    })()
    return () => {
      // 只取消翻译；本机识别由后台任务 store 持有，离开本页 / 切换单集不取消
      void window.api.podcast.translateCancel(episodeId)
    }
  }, [episodeId, load, loadCached])

  useEffect(() => {
    window.api.podcast.onTranslateDelta((delta) => {
      if (delta.episodeId !== episodeRef.current) return
      if (delta.kind === 'keyword') {
        setKeywords((prev) => mergeLines(prev, delta.items, cuesCountRef.current))
      } else {
        setTranslations((prev) => mergeLines(prev, delta.items, cuesCountRef.current))
      }
    })
    window.api.podcast.onTranslateDone((done) => {
      if (done.episodeId !== episodeRef.current) return
      setTranslating(false)
      if (done.error) setTranslateMessage(done.error.message)
      else if (!done.done) setTranslateMessage('已停在段尾，点「继续翻译」继续')
      else setTranslateMessage(null)
    })
  }, [])

  const activeIndex = findActiveCueIndex(cues, Math.round(currentTimeSec * 1000))

  const scrollToActive = useCallback((behavior: ScrollBehavior = 'smooth'): void => {
    const list = listRef.current
    const el = activeRef.current
    if (!list || !el) return
    const listRect = list.getBoundingClientRect()
    const elRect = el.getBoundingClientRect()
    const target =
      list.scrollTop + (elRect.top - listRect.top) - (listRect.height - elRect.height) / 2
    list.scrollTo({ top: Math.max(0, target), behavior })
  }, [])

  // 只滚动字幕列表内部，不能调用 scrollIntoView（会连带滚动外层 .content 页面，导致播放时页面被拽回字幕区）
  useEffect(() => {
    if (!followRef.current || activeIndex < 0) return
    scrollToActive()
  }, [activeIndex, scrollToActive])

  // 用户手动滚动字幕列表后保持暂停跟随，直到点「回到当前句」/ 点击某句 / 切集；否则每切句都会被拉回当前句，看起来像滑不动
  const pauseFollow = useCallback((): void => {
    if (!followRef.current) return
    followRef.current = false
    setFollowPaused(true)
  }, [])

  const resumeFollow = useCallback((): void => {
    followRef.current = true
    setFollowPaused(false)
    scrollToActive()
  }, [scrollToActive])

  const seekCue = useCallback((startMs: number): void => {
    // 点击某句跳转后恢复自动跟随（activeIndex 变化时由上面的 effect 滚到该句）
    followRef.current = true
    setFollowPaused(false)
    seekTo(startMs / 1000)
  }, [])

  const jumpCue = useCallback(
    (delta: number): void => {
      if (cues.length === 0) return
      const base = activeIndex < 0 ? 0 : activeIndex
      const target = Math.min(cues.length - 1, Math.max(0, base + delta))
      followRef.current = true
      setFollowPaused(false)
      seekTo(cues[target].startMs / 1000)
    },
    [activeIndex, cues],
  )

  const openWordCard = useCallback((seed: WordCardSeed): void => {
    setWordCard({ ...seed, status: 'idle' })
  }, [])

  async function changeDisplay(value: SubtitleDisplay): Promise<void> {
    setDisplay(value)
    await window.api.settings.update({ podcast: { subtitleDisplay: value } })
  }

  async function changeMode(value: PodcastTranslationMode): Promise<void> {
    setMode(value)
    setTranslateMessage(null)
    await window.api.settings.update({ podcast: { translationMode: value } })
    await loadCached(value === 'keyword' ? 'keyword' : 'translation')
  }

  async function runCloudTranscribe(): Promise<void> {
    setTranscribing(true)
    setTranscribeMessage(null)
    try {
      const res = await window.api.podcast.transcribeStart(episodeId)
      if (!res.ok) {
        setTranscribeMessage(res.error.message)
        return
      }
      setTranscript(res.data)
      void loadCached(mode === 'keyword' ? 'keyword' : 'translation')
    } finally {
      setTranscribing(false)
    }
  }

  async function runLocalTranscribe(): Promise<void> {
    if (localModel === '') {
      setTranscribeMessage('请先在「设置 → 播客 → 本机 Whisper」下载模型')
      return
    }
    setTranscribeMessage(null)
    const started = await startLocalAsrJob(episodeId, localModel)
    if (!started.started) setTranscribeMessage(started.error)
  }

  async function cancelLocalTranscribe(): Promise<void> {
    await cancelLocalAsrJob()
  }

  // 进入本集时：若已有历史结束态任务（完成 / 失败 / 取消），不重复弹出旧提示
  useEffect(() => {
    const existing = getAsrJob()
    handledJobRef.current =
      existing && existing.episodeId === episodeId && existing.status !== 'running'
        ? `${existing.startedAt}:${existing.status}`
        : ''
  }, [episodeId])

  // 后台识别进度计时（仅当前单集的任务运行中每秒刷新已用时）
  useEffect(() => {
    if (!localRunning) return
    setNowMs(Date.now())
    const timer = setInterval(() => setNowMs(Date.now()), 1000)
    return () => clearInterval(timer)
  }, [localRunning])

  // 后台任务结束（完成 / 失败 / 取消）时回填字幕与提示；任务状态在 store 里，离开本页也会跑完
  useEffect(() => {
    if (!activeJob || activeJob.status === 'running') return
    const key = `${activeJob.startedAt}:${activeJob.status}`
    if (handledJobRef.current === key) return
    handledJobRef.current = key
    if (activeJob.status === 'done') {
      setTranscribeMessage(null)
      if (activeJob.transcript) setTranscript(activeJob.transcript)
      void loadCached(mode === 'keyword' ? 'keyword' : 'translation')
    } else if (activeJob.status === 'error') {
      setTranscribeMessage(activeJob.error ?? '本机语音识别失败，请重试')
    } else {
      setTranscribeMessage('已取消本机识别')
    }
  }, [activeJob, loadCached, mode])

  const kind: TranslationKind = mode === 'keyword' ? 'keyword' : 'translation'
  const activeLines = kind === 'keyword' ? keywords : translations
  const anyFilled = cues.some((_, index) => (activeLines[index] ?? '') !== '')
  const firstPending = cues.findIndex((_, index) => (activeLines[index] ?? '') === '')
  const allDone = cues.length > 0 && firstPending === -1

  async function startTranslate(): Promise<void> {
    if (cues.length === 0) return
    const fromIndex = anyFilled ? Math.max(firstPending, 0) : Math.max(activeIndex, 0)
    setTranslateMessage(null)
    setTranslating(true)
    const res = await window.api.podcast.translateStart({ episodeId, fromIndex, mode })
    if (!res.ok) {
      setTranslating(false)
      setTranslateMessage(res.error.message)
    }
  }

  async function stopTranslate(): Promise<void> {
    await window.api.podcast.translateCancel(episodeId)
  }

  async function saveWord(): Promise<void> {
    if (!wordCard) return
    const current = wordCard
    setWordCard({ ...current, status: 'saving', message: undefined })
    const res = await window.api.podcast.wordAdd({
      episodeId,
      surface: current.word,
      lemma: current.word.toLowerCase(),
      pos: current.pos,
      phonetic: current.phonetic,
      meaning: current.meaning !== '' ? current.meaning : current.word,
      example: current.example,
      startMs: current.startMs,
    })
    if (!res.ok) {
      setWordCard((prev) => (prev ? { ...prev, status: 'idle', message: res.error.message } : prev))
      return
    }
    setWordCard((prev) => (prev ? { ...prev, status: 'saved' } : prev))
  }

  const hintText = (() => {
    if (translateMessage !== null) return translateMessage
    if (mode === 'keyword') return '超出所选水平的生词会高亮，点词片加入生词本'
    if (display !== 'original' && !anyFilled && !translating) {
      return '还没有译文：点「翻译」从当前句开始流式翻译'
    }
    if (allDone) return '本集已全部翻译'
    return '点「翻译」从当前句开始流式翻译，点任意字幕句跳转'
  })()

  return (
    <div className="transcript-section">
      <div className="transcript-head">
        <div className="transcript-toolbar">
          <div className="segmented" role="group" aria-label="字幕显示">
            {DISPLAY_OPTIONS.map((item) => (
              <button
                key={item.value}
                type="button"
                className={display === item.value ? 'seg-btn active' : 'seg-btn'}
                data-testid={`display-${item.value}`}
                onClick={() => void changeDisplay(item.value)}
              >
                {item.label}
              </button>
            ))}
          </div>
          <div className="segmented" role="group" aria-label="翻译模式">
            <button
              type="button"
              className={mode === 'full' ? 'seg-btn active' : 'seg-btn'}
              data-testid="mode-full"
              onClick={() => void changeMode('full')}
            >
              完整翻译
            </button>
            <button
              type="button"
              className={mode === 'keyword' ? 'seg-btn active' : 'seg-btn'}
              data-testid="mode-keyword"
              onClick={() => void changeMode('keyword')}
            >
              关键词
            </button>
          </div>
          {cues.length > 0 && (
            <div className="transcript-actions">
              {translating ? (
                <button className="btn btn-sm" onClick={() => void stopTranslate()}>
                  停止翻译
                </button>
              ) : (
                <button
                  className="btn primary btn-sm"
                  disabled={allDone}
                  onClick={() => void startTranslate()}
                >
                  {allDone
                    ? mode === 'keyword'
                      ? '关键词已标注'
                      : '已翻译完成'
                    : anyFilled
                      ? '继续翻译'
                      : mode === 'keyword'
                        ? '标关键词'
                        : '翻译'}
                </button>
              )}
            </div>
          )}
          <span className="transcript-toolbar-spacer" />
          {cues.length > 0 && (
            <div className="cue-nav" role="group" aria-label="切换字幕句">
              <button
                type="button"
                className="icon-btn"
                data-testid="cue-prev"
                title="上一句"
                aria-label="上一句"
                disabled={activeIndex <= 0}
                onClick={() => jumpCue(-1)}
              >
                ‹
              </button>
              <button
                type="button"
                className="icon-btn"
                data-testid="cue-next"
                title="下一句"
                aria-label="下一句"
                disabled={activeIndex < 0 || activeIndex >= cues.length - 1}
                onClick={() => jumpCue(1)}
              >
                ›
              </button>
            </div>
          )}
        </div>

        <div className="transcript-meta-row">
          {transcript && transcript.source !== null ? (
            <span className="badge" data-testid="transcript-source">
              {sourceLabel(transcript)}
            </span>
          ) : (
            <span className="field-label">字幕</span>
          )}
          {cues.length > 0 && (
            <span
              className={
                translateMessage !== null
                  ? 'msg warn inline transcript-hint'
                  : 'meta-text transcript-hint'
              }
              title={hintText}
            >
              {hintText}
            </span>
          )}
          {transcript && transcript.source !== null && cues.length > 0 && (
            <button
              type="button"
              className="link-btn transcript-tools-toggle"
              data-testid="asr-tools-toggle"
              aria-expanded={toolsOpen}
              onClick={() => setToolsOpen((value) => !value)}
            >
              {toolsOpen ? '收起识别设置 ▴' : '识别设置 ▾'}
            </button>
          )}
        </div>

        {toolsOpen && transcript && transcript.source !== null && cues.length > 0 && (
          <div className="transcript-head-tools">
            {asrStatus && (
              <LocalModelPicker
                status={asrStatus}
                disabled={transcribing || localRunning}
                compact
                onBusyChange={setModelBusy}
                onChanged={(next) => {
                  setAsrStatus(next)
                  setTranscribeMessage(null)
                }}
              />
            )}
            <div className="transcript-rerun-buttons">
              <button
                className="link-btn"
                data-testid="local-rerun-button"
                disabled={transcribing || localRunning || modelBusy || localModel === ''}
                title={
                  localModel === ''
                    ? '请先选择并下载本机模型'
                    : `用本机模型 ${localModel}.en 重新识别本集（后台运行）`
                }
                onClick={() => void runLocalTranscribe()}
              >
                {localRunning
                  ? '本机识别中…'
                  : transcript.format === 'local'
                    ? '重新识别（本机）'
                    : '本机重新识别'}
              </button>
              <button
                className="link-btn"
                data-testid="cloud-rerun-button"
                disabled={transcribing || localRunning}
                onClick={() => void runCloudTranscribe()}
              >
                {transcribing
                  ? '云端识别中…'
                  : transcript.format === 'cloud'
                    ? '重新识别（云端）'
                    : '云端重新识别'}
              </button>
            </div>
          </div>
        )}
      </div>

      {transcript?.warning && <p className="meta-text transcript-warning">{transcript.warning}</p>}
      {transcribeMessage && <p className="msg warn">{transcribeMessage}</p>}
      {activeJob?.status === 'running' && (
        <div className="actions-row left transcript-asr-progress">
          <span className="meta-text transcript-warning" data-testid="local-asr-progress">
            {activeJob.phase === 'preparing'
              ? '正在准备音频（抓取、解码并重采样为 16kHz）… 可离开本页，后台继续'
              : activeJob.total > 0
                ? `正在本机识别：${activeJob.done} / ${activeJob.total} 块（${Math.min(99, Math.floor((activeJob.done / activeJob.total) * 100))}%）· 已用 ${formatDuration(Math.max(1, Math.round((nowMs - activeJob.startedAt) / 1000)))} · 可离开本页，后台继续`
                : `正在本机识别（模型加载中）… 已用 ${formatDuration(Math.max(1, Math.round((nowMs - activeJob.startedAt) / 1000)))} · 可离开本页，后台继续`}
          </span>
          <button
            className="btn btn-sm"
            data-testid="local-asr-cancel"
            onClick={() => void cancelLocalTranscribe()}
          >
            取消本机识别
          </button>
        </div>
      )}

      {loading && <p className="meta-text">正在加载字幕…</p>}
      {error && <p className="msg warn">{error}</p>}

      {!loading && !error && cues.length === 0 && (
        <div className="transcript-empty">
          <p>这一集没有官方字幕。</p>
          <div className="actions-row left">
            <button
              className="btn primary"
              disabled={transcribing || localRunning}
              onClick={() => void runCloudTranscribe()}
            >
              {transcribing ? '正在识别（会上传音频）…' : 'AI 识别字幕（云端）'}
            </button>
            <button
              className="btn"
              data-testid="local-asr-button"
              disabled={transcribing || localRunning || modelBusy || localModel === ''}
              onClick={() => void runLocalTranscribe()}
            >
              {localRunning ? '正在本机识别…' : '本机识别（Whisper）'}
            </button>
          </div>
          {asrStatus && (
            <LocalModelPicker
              status={asrStatus}
              disabled={transcribing || localRunning}
              onBusyChange={setModelBusy}
              onChanged={(next) => {
                setAsrStatus(next)
                setTranscribeMessage(null)
              }}
            />
          )}
          <p className="setting-desc">
            会用当前 AI 服务商的语音转写接口（<code>/audio/transcriptions</code>
            ）把本集音频上传并生成逐句字幕，模型可在「设置 → 播客 →
            云端语音转写」修改。本机识别不会上传音频，需先在「设置 → 播客 → 本机 Whisper」下载模型。
          </p>
          <p className="setting-desc">
            {localModel === ''
              ? '尚未下载本机模型：先在上面选一个模型并点「下载并使用」（音频不出本机，首次会先安装运行时）。'
              : `本机模型已就绪：${localModel}.en（音频不出本机）。`}
          </p>
        </div>
      )}

      {!loading && !error && cues.length > 0 && (
        <>
          <div className="transcript-list-wrap">
            <CueList
              cues={cues}
              activeIndex={activeIndex}
              display={display}
              translations={translations}
              keywords={keywords}
              listRef={listRef}
              activeRef={activeRef}
              onSeek={seekCue}
              onWordClick={openWordCard}
              onUserScroll={pauseFollow}
            />
            {followPaused && (
              <div className="transcript-follow-bar" data-testid="follow-paused-bar">
                <span>已暂停自动跟随</span>
                <button
                  className="btn primary btn-sm"
                  data-testid="follow-current-btn"
                  onClick={resumeFollow}
                >
                  回到当前句
                </button>
              </div>
            )}
          </div>

          {wordCard && (
            <div className="word-pop" data-testid="word-pop">
              <div className="word-pop-head">
                <span className="word-surface">{wordCard.word}</span>
                {wordCard.phonetic !== '' && (
                  <span className="word-phonetic">{wordCard.phonetic}</span>
                )}
                {wordCard.pos !== '' && <span className="word-pos">{wordCard.pos}</span>}
                <button className="link-btn" onClick={() => setWordCard(null)}>
                  关闭
                </button>
              </div>
              <div className="word-meaning">{wordCard.meaning}</div>
              {wordCard.example !== '' && <div className="word-example">{wordCard.example}</div>}
              <div className="actions-row left">
                <button
                  className="btn primary btn-sm"
                  disabled={wordCard.status === 'saving' || wordCard.status === 'saved'}
                  onClick={() => void saveWord()}
                >
                  {wordCard.status === 'saved'
                    ? '已加入生词本'
                    : wordCard.status === 'saving'
                      ? '保存中…'
                      : '加入生词本'}
                </button>
                {wordCard.message && <span className="msg warn inline">{wordCard.message}</span>}
              </div>
            </div>
          )}
        </>
      )}
    </div>
  )
}
