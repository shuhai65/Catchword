import { useState } from 'react'
import type { WordItem } from '../../shared/types'
import { summarizeMeaning } from '../../shared/word-format'
import { DictionaryModal } from './DictionaryModal'

interface KeywordCardProps {
  word: WordItem
  /** 是否选中（保存笔记时收入生词本）；不传 onToggle 时展示为只读卡片 */
  selected?: boolean
  onToggle?: () => void
}

/**
 * 关键词卡片：单词加粗 + 音标/词性 + 释义（默认只显示 1–2 个核心义项，其余可展开）+ 例句；
 * 带勾选框用于选择是否收入生词本
 */
export function KeywordCard({ word, selected = true, onToggle }: KeywordCardProps): React.JSX.Element {
  const [expanded, setExpanded] = useState(false)
  const [lookupWord, setLookupWord] = useState<string | null>(null)
  const summary = summarizeMeaning(word.meaning, word.pos)
  const showLemma = word.lemma !== word.surface.toLowerCase()
  return (
    <div className={selected ? 'word-card kw-card' : 'word-card kw-card is-off'}>
      {onToggle && (
        <label
          className="kw-check"
          title={selected ? '点击取消：保存笔记时不收入生词本' : '点击选中：保存笔记时收入生词本'}
        >
          <input
            type="checkbox"
            checked={selected}
            onChange={onToggle}
            aria-label={`选中关键词 ${word.surface}`}
          />
        </label>
      )}
      <div className="kw-main">
        <div className="word-head">
          <button
            type="button"
            className="word-surface word-surface-link"
            title="点击查词典"
            onClick={() => setLookupWord(word.lemma)}
          >
            {word.surface}
          </button>
          {word.phonetic && <span className="word-phonetic">{word.phonetic}</span>}
          {word.pos && <span className="word-pos">{word.pos}</span>}
          {showLemma && <span className="meta-text">原形：{word.lemma}</span>}
        </div>
        <div className="word-meaning">
          {summary.primary || word.meaning}
          {summary.hasMore && (
            <button
              type="button"
              className="link-btn kw-more-btn"
              onClick={() => setExpanded((value) => !value)}
            >
              {expanded ? '收起释义' : `更多释义（+${summary.extraCount}）`}
            </button>
          )}
        </div>
        {expanded && summary.hasMore && <div className="kw-full-meaning">{summary.fullText}</div>}
        {word.example && <div className="word-example">{word.example}</div>}
      </div>
      {lookupWord !== null && (
        <DictionaryModal word={lookupWord} onClose={() => setLookupWord(null)} />
      )}
    </div>
  )
}
