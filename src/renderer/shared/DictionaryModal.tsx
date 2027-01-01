import { useEffect, useState } from 'react'
import type { DictionaryLookupResult } from '../../shared/types'
import { parseMeaningGroups } from '../../shared/word-format'

interface DictionaryModalProps {
  word: string
  onClose: () => void
}

/** 点击单词卡片弹出的离线词典查询弹窗：显示音标 + 按词性分组的完整义项 */
export function DictionaryModal({ word, onClose }: DictionaryModalProps): React.JSX.Element {
  const [loading, setLoading] = useState(true)
  const [result, setResult] = useState<DictionaryLookupResult | null>(null)

  useEffect(() => {
    let cancelled = false
    setLoading(true)
    setResult(null)
    void window.api.dictionary.lookup(word).then((res) => {
      if (cancelled) return
      setLoading(false)
      setResult(
        res.ok
          ? res.data
          : { found: false, installed: false, word, phonetic: '', translation: '' },
      )
    })
    return () => {
      cancelled = true
    }
  }, [word])

  useEffect(() => {
    const onKey = (event: KeyboardEvent): void => {
      if (event.key === 'Escape') onClose()
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [onClose])

  const groups = result && result.translation !== '' ? parseMeaningGroups(result.translation) : []

  return (
    <div
      className="dict-modal-mask"
      onClick={(event) => {
        event.stopPropagation()
        onClose()
      }}
    >
      <div
        className="dict-modal"
        role="dialog"
        aria-label={`词典释义 ${word}`}
        onClick={(event) => event.stopPropagation()}
      >
        <header className="dict-modal-head">
          <div className="word-head">
            <span className="word-surface">{result?.word || word}</span>
            {result?.phonetic && <span className="word-phonetic">{result.phonetic}</span>}
          </div>
          <button className="link-btn" onClick={onClose}>
            关闭
          </button>
        </header>
        {loading && <p className="meta-text">正在查词典…</p>}
        {!loading && result && result.found && (
          <div className="dict-modal-body">
            {groups.map((group, index) => (
              <div className="dict-group" key={index}>
                {group.pos !== '' && <span className="word-pos">{group.pos}</span>}
                <span>{group.senses.join('，')}</span>
              </div>
            ))}
          </div>
        )}
        {!loading && result && !result.found && (
          <p className="meta-text">
            {result.installed
              ? '词典中未找到该词'
              : '尚未安装离线词典：请到「设置 → 考纲词表与词典」下载 ECDICT 词典后再查。'}
          </p>
        )}
      </div>
    </div>
  )
}
