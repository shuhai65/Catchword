import { useCallback, useState } from 'react'
import type { TranslateResult } from '../../shared/types'
import { KeywordCard } from '../shared/KeywordCard'
import { KeywordText } from '../shared/KeywordText'

function wordKey(lemma: string): string {
  return lemma.trim().toLowerCase()
}

const SAMPLE_TEXTS: Array<{ label: string; text: string }> = [
  {
    label: '新闻',
    text: 'The central bank kept interest rates unchanged on Wednesday, citing persistent inflation and a slowdown in manufacturing.',
  },
  {
    label: '学术',
    text: 'Recent studies suggest that spaced repetition significantly improves long-term retention compared with massed practice.',
  },
  {
    label: '日常',
    text: "Could you send me the slides before tomorrow's meeting? I'd like to review the numbers tonight.",
  },
]

interface TranslatePageProps {
  onSaved: () => void
  onGoSettings: () => void
}

export function TranslatePage({ onSaved, onGoSettings }: TranslatePageProps): React.JSX.Element {
  const [text, setText] = useState('')
  const [loading, setLoading] = useState(false)
  const [result, setResult] = useState<TranslateResult | null>(null)
  const [error, setError] = useState<{ code: string; message: string } | null>(null)
  const [saving, setSaving] = useState(false)
  const [savedId, setSavedId] = useState<number | null>(null)
  const [saveError, setSaveError] = useState<string | null>(null)
  /** 只保存单词（不建笔记）：已存入生词本的词数；null 表示尚未单独保存 */
  const [savedWordsCount, setSavedWordsCount] = useState<number | null>(null)
  const [savingWords, setSavingWords] = useState(false)
  /** 用户取消勾选的关键词（小写 lemma）：保存笔记时不收入生词本 */
  const [excluded, setExcluded] = useState<ReadonlySet<string>>(() => new Set())

  const run = useCallback(async (): Promise<void> => {
    const trimmed = text.trim()
    if (trimmed === '' || loading) return
    setLoading(true)
    setError(null)
    setResult(null)
    setSavedId(null)
    setSaveError(null)
    setSavedWordsCount(null)
    setSavingWords(false)
    setExcluded(new Set())
    const res = await window.api.translate.run({ text: trimmed, source: 'input' })
    setLoading(false)
    if (res.ok) setResult(res.data)
    else setError(res.error)
  }, [text, loading])

  function toggleWord(lemma: string): void {
    const key = wordKey(lemma)
    setExcluded((prev) => {
      const next = new Set(prev)
      if (next.has(key)) next.delete(key)
      else next.add(key)
      return next
    })
    // 勾选变化后允许重新「只保存单词」（之前保存过的仍保留在生词本里）
    setSavedWordsCount(null)
  }

  function toggleAllWords(): void {
    if (!result) return
    const allSelected = result.words.every((word) => !excluded.has(wordKey(word.lemma)))
    setExcluded(allSelected ? new Set(result.words.map((word) => wordKey(word.lemma))) : new Set())
    setSavedWordsCount(null)
  }

  function selectedWords(): TranslateResult['words'] {
    if (!result) return []
    return result.words.filter((word) => !excluded.has(wordKey(word.lemma)))
  }

  async function save(): Promise<void> {
    if (!result || saving || savedId !== null) return
    setSaving(true)
    setSaveError(null)
    const words = selectedWords()
    const res = await window.api.notes.save({
      source: 'input',
      originalText: result.original,
      correctedText: result.corrected,
      translatedText: result.translation,
      model: result.model,
      elapsedMs: result.elapsedMs,
      words,
      // 生词已经单独保存过时，只记录笔记关键词快照，避免重复计数
      addToWordbook: savedWordsCount === null,
    })
    setSaving(false)
    if (res.ok) {
      setSavedId(res.data.id)
      if (words.length > 0) setSavedWordsCount(words.length)
      onSaved()
    } else {
      setSaveError(res.error.message)
    }
  }

  async function saveWordsOnly(): Promise<void> {
    if (!result || savingWords || savedWordsCount !== null) return
    const words = selectedWords()
    if (words.length === 0) return
    setSavingWords(true)
    setSaveError(null)
    const res = await window.api.words.add(words)
    setSavingWords(false)
    if (res.ok) setSavedWordsCount(res.data.saved)
    else setSaveError(res.error.message)
  }

  const selectedWordCount = result
    ? result.words.filter((word) => !excluded.has(wordKey(word.lemma))).length
    : 0
  const allWordsSelected = result ? selectedWordCount === result.words.length : true

  return (
    <div className="page">
      <section className="card">
        <h1>输入翻译</h1>
        <p>粘贴或输入一段英文，按 Ctrl+Enter 翻译；译文和关键生词会一起返回，可保存为笔记。</p>
        <textarea
          className="textarea"
          value={text}
          onChange={(event) => setText(event.target.value)}
          onKeyDown={(event) => {
            if (event.key === 'Enter' && (event.ctrlKey || event.metaKey)) {
              event.preventDefault()
              void run()
            }
          }}
          placeholder="Paste or type English text here…"
          rows={5}
          maxLength={4000}
          spellCheck={false}
        />
        <div className="sample-row">
          <span className="meta-text">试试示例：</span>
          {SAMPLE_TEXTS.map((sample) => (
            <button
              key={sample.label}
              type="button"
              className="sample-chip"
              onClick={() => setText(sample.text)}
            >
              {sample.label}
            </button>
          ))}
        </div>
        <div className="form-actions">
          <span className="char-count">{text.length} / 4000</span>
          <div className="form-actions-right">
            {text !== '' && (
              <button
                type="button"
                className="link-btn"
                disabled={loading}
                onClick={() => setText('')}
              >
                清空
              </button>
            )}
            <button
              className="btn primary"
              disabled={loading || text.trim() === ''}
              onClick={() => void run()}
            >
              {loading ? '翻译中…' : '翻译'}
            </button>
          </div>
        </div>

        {error && (
          <div className="error-box">
            <span>{error.message}</span>
            {error.code === 'E_SETTINGS_NO_KEY' && (
              <button className="btn" onClick={onGoSettings}>
                去设置
              </button>
            )}
          </div>
        )}
      </section>

      {result && (
        <section className="card result-card">
          <div className="result-head">
            <h2>译文</h2>
            <span className="meta-text">
              {result.model} · {result.elapsedMs} ms
            </span>
          </div>
          <p className="translation">{result.translation}</p>

          <div className="result-section">
            <div className="result-label">
              原文{result.corrected !== result.original ? '（已按上下文纠正）' : ''}
              {result.words.length > 0 && <span className="label-hint">加粗高亮的词为关键词</span>}
            </div>
            <p className="source-text">
              <KeywordText text={result.corrected} words={result.words} excluded={excluded} />
            </p>
          </div>

          {result.words.length > 0 && (
            <div className="result-section">
              <div className="result-label result-label-row">
                <span>关键词（{result.words.length}）</span>
                <span className="panel-head-right">
                  <span className="count-pill">
                    已选 {selectedWordCount} / {result.words.length}
                  </span>
                  <button className="link-btn" onClick={toggleAllWords}>
                    {allWordsSelected ? '全不选' : '全选'}
                  </button>
                </span>
              </div>
              <p className="panel-hint">勾选的关键词保存笔记时会收入生词本，取消勾选的不会保存。</p>
              <div className="word-list">
                {result.words.map((word) => (
                  <KeywordCard
                    key={word.lemma}
                    word={word}
                    selected={!excluded.has(wordKey(word.lemma))}
                    onToggle={() => toggleWord(word.lemma)}
                  />
                ))}
              </div>
            </div>
          )}

          {result.warnings.length > 0 && (
            <p className="meta-text warning-text">{result.warnings.join('；')}</p>
          )}

          <div className="actions-row">
            {saveError && <span className="warn">{saveError}</span>}
            {savedId !== null ? (
              <span className="ok">已保存为笔记 #{savedId}</span>
            ) : (
              <>
                {savedWordsCount !== null && (
                  <span className="ok">已保存 {savedWordsCount} 个生词到生词本</span>
                )}
                {savedWordsCount === null && (
                  <button
                    className="btn"
                    disabled={savingWords || selectedWordCount === 0}
                    onClick={() => void saveWordsOnly()}
                    title="只把勾选的单词存入生词本，不保存句子笔记"
                  >
                    {savingWords ? '保存中…' : '只保存单词'}
                  </button>
                )}
                <button className="btn primary" disabled={saving} onClick={() => void save()}>
                  {saving ? '保存中…' : '保存笔记'}
                </button>
              </>
            )}
          </div>
        </section>
      )}
    </div>
  )
}
