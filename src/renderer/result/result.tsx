import { StrictMode, useCallback, useEffect, useRef, useState } from 'react'
import { createRoot } from 'react-dom/client'
import type { ResultUpdate, TranslateResult } from '../../shared/types'
import { KeywordCard } from '../shared/KeywordCard'
import { KeywordText } from '../shared/KeywordText'
import './result.css'

function wordKey(lemma: string): string {
  return lemma.trim().toLowerCase()
}

const STAGE_TEXT: Record<string, string> = {
  capture: '正在截取画面…',
  ocr: '正在识别文字…',
  selection: '正在读取选中的文字…',
}

function Result(): React.JSX.Element {
  const [update, setUpdate] = useState<ResultUpdate | null>(null)
  const [ocrText, setOcrText] = useState('')
  const [translation, setTranslation] = useState<TranslateResult | null>(null)
  const [translating, setTranslating] = useState(false)
  const [actionError, setActionError] = useState<string | null>(null)
  const [saving, setSaving] = useState(false)
  const [savedId, setSavedId] = useState<number | null>(null)
  /** 只保存单词（不建笔记）：已存入生词本的词数；null 表示尚未单独保存 */
  const [savedWordsCount, setSavedWordsCount] = useState<number | null>(null)
  const [savingWords, setSavingWords] = useState(false)
  const [copied, setCopied] = useState(false)
  const [zoomed, setZoomed] = useState(false)
  /** 用户取消勾选的关键词（小写 lemma）：保存笔记时不收入生词本 */
  const [excluded, setExcluded] = useState<ReadonlySet<string>>(() => new Set())
  const appliedRef = useRef(false)
  const autoTranslatedRef = useRef<ResultUpdate | null>(null)
  const dragRef = useRef<{ startX: number; startY: number; winX: number; winY: number } | null>(null)
  const pendingMoveRef = useRef<{ x: number; y: number } | null>(null)
  const rafRef = useRef<number | null>(null)

  // 手动拖拽标题栏：rAF 合并 mousemove 后发 IPC 让主进程 setPosition，比 -webkit-app-region 在无边框置顶窗上更跟手
  useEffect(() => {
    const flush = (): void => {
      rafRef.current = null
      const target = pendingMoveRef.current
      if (!target) return
      pendingMoveRef.current = null
      window.api.window.moveTo(target.x, target.y)
    }
    const onMove = (event: MouseEvent): void => {
      const drag = dragRef.current
      if (!drag) return
      pendingMoveRef.current = {
        x: drag.winX + (event.screenX - drag.startX),
        y: drag.winY + (event.screenY - drag.startY),
      }
      if (rafRef.current === null) rafRef.current = window.requestAnimationFrame(flush)
    }
    const onUp = (): void => {
      dragRef.current = null
    }
    window.addEventListener('mousemove', onMove)
    window.addEventListener('mouseup', onUp)
    return () => {
      window.removeEventListener('mousemove', onMove)
      window.removeEventListener('mouseup', onUp)
      if (rafRef.current !== null) window.cancelAnimationFrame(rafRef.current)
    }
  }, [])

  function startDrag(event: React.MouseEvent): void {
    if (event.button !== 0) return
    if ((event.target as HTMLElement).closest('button')) return
    const startX = event.screenX
    const startY = event.screenY
    void window.api.window.getBounds().then((res) => {
      if (!res.ok) return
      dragRef.current = { startX, startY, winX: res.data.x, winY: res.data.y }
    })
  }

  const applyUpdate = useCallback((next: ResultUpdate): void => {
    setUpdate(next)
    setActionError(null)
    setCopied(false)
    setZoomed(false)
    setExcluded(new Set())
    if (next.status === 'ocr' || next.status === 'text') {
      setOcrText(next.status === 'ocr' ? next.ocrText : next.text)
      setTranslation(null)
      setSavedId(null)
      setSavedWordsCount(null)
      setSaving(false)
      setSavingWords(false)
      setTranslating(false)
    }
  }, [])

  useEffect(() => {
    window.api.result.onUpdate((next) => {
      appliedRef.current = true
      applyUpdate(next)
    })
    void window.api.result.latest().then((res) => {
      if (!appliedRef.current && res.ok && res.data) applyUpdate(res.data)
    })
  }, [applyUpdate])

  const translate = useCallback(async (): Promise<void> => {
    if (!update || (update.status !== 'ocr' && update.status !== 'text') || translating) return
    const text = ocrText.trim()
    if (text === '') {
      setActionError('原文不能为空')
      return
    }
    setTranslating(true)
    setActionError(null)
    setSavedId(null)
    const res = await window.api.translate.run(
      update.status === 'ocr'
        ? { text, source: 'screenshot', ocrText: text, screenshotPath: update.imagePath }
        : { text, source: update.source },
    )
    setTranslating(false)
    if (res.ok) {
      setExcluded(new Set())
      setSavedWordsCount(null)
      setTranslation(res.data)
    } else {
      setActionError(res.error.message)
    }
  }, [update, ocrText, translating])

  function toggleWord(lemma: string): void {
    const key = wordKey(lemma)
    setExcluded((prev) => {
      const next = new Set(prev)
      if (next.has(key)) next.delete(key)
      else next.add(key)
      return next
    })
    // 勾选变化后允许重新「只保存单词」（之前保存过的仍保留在生词本里）
    if (savedId === null) setSavedWordsCount(null)
  }

  function toggleAllWords(): void {
    if (!translation) return
    const allSelected = translation.words.every((word) => !excluded.has(wordKey(word.lemma)))
    setExcluded(allSelected ? new Set(translation.words.map((word) => wordKey(word.lemma))) : new Set())
    if (savedId === null) setSavedWordsCount(null)
  }

  function selectedWords(): TranslateResult['words'] {
    if (!translation) return []
    return translation.words.filter((word) => !excluded.has(wordKey(word.lemma)))
  }

  // 划词/剪贴板来源：收到文本后自动翻译一次（截屏来源仍由用户点「翻译」）
  useEffect(() => {
    if (update?.status === 'text' && autoTranslatedRef.current !== update) {
      autoTranslatedRef.current = update
      void translate()
    }
  }, [update, translate])

  async function save(): Promise<void> {
    if (!update || (update.status !== 'ocr' && update.status !== 'text') || !translation) return
    if (saving || savedId !== null) return
    const text = ocrText.trim()
    if (text === '') {
      setActionError('原文不能为空')
      return
    }
    setSaving(true)
    setActionError(null)
    const isScreenshot = update.status === 'ocr'
    const words = selectedWords()
    const res = await window.api.notes.save({
      source: isScreenshot ? 'screenshot' : 'clipboard',
      originalText: text,
      ...(isScreenshot
        ? { ocrText: text, ...(update.imagePath !== '' ? { screenshotPath: update.imagePath } : {}) }
        : {}),
      correctedText: translation.corrected,
      translatedText: translation.translation,
      model: translation.model,
      elapsedMs: translation.elapsedMs,
      words,
      // 生词已经单独保存过时，只记录笔记关键词快照，避免重复计数
      addToWordbook: savedWordsCount === null,
    })
    setSaving(false)
    if (res.ok) {
      setSavedId(res.data.id)
      if (words.length > 0) setSavedWordsCount(words.length)
    } else setActionError(res.error.message)
  }

  async function saveWordsOnly(): Promise<void> {
    if (!translation || savingWords || savedWordsCount !== null) return
    const words = selectedWords()
    if (words.length === 0) return
    setSavingWords(true)
    setActionError(null)
    const res = await window.api.words.add(words)
    setSavingWords(false)
    if (res.ok) setSavedWordsCount(res.data.saved)
    else setActionError(res.error.message)
  }

  function copyTranslation(): void {
    if (!translation) return
    window.api.clipboard.write(translation.translation)
    setCopied(true)
    window.setTimeout(() => setCopied(false), 1500)
  }

  const screenshot = update?.status === 'ocr' ? update : null
  const textOnly = update?.status === 'text' ? update : null
  const ready = screenshot !== null || textOnly !== null
  const editedSinceTranslate =
    translation !== null && translation.original.trim() !== ocrText.trim()
  const selectedWordCount = translation
    ? translation.words.filter((word) => !excluded.has(wordKey(word.lemma))).length
    : 0
  const allWordsSelected = translation ? selectedWordCount === translation.words.length : true

  return (
    <div className="shell">
      <header className="titlebar" onMouseDown={startDrag}>
        <div className="title-wrap">
          <span className="title">Catchword · {textOnly ? '划词翻译' : '截屏翻译'}</span>
          {ready && (
            <span className="steps">
              <span className="step done">1 {textOnly ? '原文' : '识别原文'}</span>
              <span className="step-arrow">→</span>
              <span className={translation ? 'step done' : 'step active'}>2 译文与生词</span>
            </span>
          )}
        </div>
        <button className="close-btn" aria-label="关闭" onClick={() => window.api.result.close()}>
          ✕
        </button>
      </header>

      {!update && (
        <main className="body">按截屏热键框选英文区域，或开启划词翻译后复制英文，这里会显示译文和生词</main>
      )}
      {update?.status === 'loading' && (
        <main className="body">
          <div className="spinner" />
          <span>{STAGE_TEXT[update.stage ?? 'capture'] ?? '处理中…'}</span>
        </main>
      )}
      {update?.status === 'error' && <main className="body error">{update.message}</main>}

      {ready && (
        <main className="result-body">
          {screenshot && (
            <section className="shot-card">
              <img
                className="shot"
                src={screenshot.imageDataUrl}
                alt="截屏原图"
                title="点击放大查看"
                onClick={() => setZoomed(true)}
              />
              <div className="shot-bar">
                <span>
                  {screenshot.width} × {screenshot.height} 像素 · 点击图片放大
                  {screenshot.imagePath === '' ? ' · 未保存原图' : ''}
                </span>
                {screenshot.imagePath !== '' && (
                  <button
                    className="link-btn"
                    onClick={() => window.api.capture.reveal(screenshot.imagePath)}
                  >
                    在文件夹中显示
                  </button>
                )}
              </div>
            </section>
          )}

          <section className="panel">
            <div className="panel-head">
              <span className="panel-title">{textOnly ? '原文' : '识别到的原文'}</span>
              <span className="meta-text">
                {textOnly ? '来自剪贴板 · ' : ''}
                {ocrText.trim().length} 字符 · 可直接修改
              </span>
            </div>
            <textarea
              className="ocr-textarea"
              value={ocrText}
              onChange={(event) => {
                setOcrText(event.target.value)
                setSavedId(null)
              }}
              rows={textOnly ? 3 : 4}
              spellCheck={false}
              placeholder={textOnly ? '复制的英文会显示在这里' : '识别到的英文会显示在这里，可先修改再翻译'}
            />
            {screenshot && screenshot.warnings.length > 0 && (
              <p className="warning-text">{screenshot.warnings.join('；')}</p>
            )}
          </section>

          {translating && !translation && (
            <div className="inline-note">
              <span className="spinner small" />
              <span>正在翻译并提取生词…</span>
            </div>
          )}

          {translation && (
            <section className="panel panel-translation">
              <div className="panel-head">
                <span className="panel-title">译文</span>
                <span className="meta-text">
                  {translation.model} · {translation.elapsedMs} ms
                </span>
              </div>
              <p className="translation">{translation.translation}</p>
            </section>
          )}

          {translation && translation.corrected !== translation.original.trim() && (
            <section className="panel">
              <div className="panel-head">
                <span className="panel-title">纠正后的原文</span>
                <span className="meta-text">加粗高亮的词为关键词</span>
              </div>
              <p className="corrected-text">
                <KeywordText text={translation.corrected} words={translation.words} excluded={excluded} />
              </p>
            </section>
          )}

          {translation && translation.words.length > 0 && (
            <section className="panel">
              <div className="panel-head">
                <span className="panel-title">关键词</span>
                <span className="panel-head-right">
                  <span className="count-pill">
                    已选 {selectedWordCount} / {translation.words.length}
                  </span>
                  <button className="link-btn" onClick={toggleAllWords}>
                    {allWordsSelected ? '全不选' : '全选'}
                  </button>
                </span>
              </div>
              <p className="panel-hint">勾选的关键词保存笔记时会收入生词本，取消勾选的不会保存。</p>
              <div className="word-list">
                {translation.words.map((word) => (
                  <KeywordCard
                    key={word.lemma}
                    word={word}
                    selected={!excluded.has(wordKey(word.lemma))}
                    onToggle={() => toggleWord(word.lemma)}
                  />
                ))}
              </div>
            </section>
          )}

          {translation && translation.warnings.length > 0 && (
            <p className="warning-text">{translation.warnings.join('；')}</p>
          )}

          {editedSinceTranslate && (
            <div className="dirty-note">原文已修改，点「重译」可按新原文更新译文</div>
          )}

          {actionError && <div className="action-error">{actionError}</div>}

          <footer className="action-bar">
            {translation ? (
              <>
                <button className="btn" onClick={copyTranslation}>
                  {copied ? '已复制' : '复制译文'}
                </button>
                <button
                  className="btn"
                  onClick={() => void translate()}
                  disabled={translating || ocrText.trim() === ''}
                >
                  {translating ? '重译中…' : '重译'}
                </button>
                <span className="spacer" />
                {savedId !== null ? (
                  <span className="saved">
                    已保存为笔记 #{savedId}
                    {savedWordsCount !== null && translation.words.length > 0
                      ? ` · ${savedWordsCount} 个生词`
                      : ''}
                  </span>
                ) : (
                  <>
                    {savedWordsCount === null ? (
                      <button
                        className="btn"
                        onClick={() => void saveWordsOnly()}
                        disabled={savingWords || selectedWordCount === 0}
                        title="只把勾选的单词存入生词本，不保存句子笔记"
                      >
                        {savingWords ? '保存中…' : '只保存单词'}
                      </button>
                    ) : (
                      <span className="saved">已存 {savedWordsCount} 个生词</span>
                    )}
                    <button className="btn primary" onClick={() => void save()} disabled={saving}>
                      {saving ? '保存中…' : '保存笔记'}
                    </button>
                  </>
                )}
              </>
            ) : (
              <>
                <span className="hint-text">确认原文无误后开始翻译</span>
                <span className="spacer" />
                <button
                  className="btn primary"
                  onClick={() => void translate()}
                  disabled={translating || ocrText.trim() === ''}
                >
                  {translating ? '翻译中…' : '翻译'}
                </button>
              </>
            )}
          </footer>
        </main>
      )}

      {zoomed && screenshot && (
        <div className="zoom-mask" onClick={() => setZoomed(false)}>
          <img src={screenshot.imageDataUrl} alt="截屏原图放大" />
        </div>
      )}
    </div>
  )
}

createRoot(document.getElementById('root') as HTMLElement).render(
  <StrictMode>
    <Result />
  </StrictMode>,
)
