import { useMemo } from 'react'
import { splitByKeywords } from '../../shared/keyword-highlight'

interface KeywordTextProps {
  text: string
  words: readonly { surface: string; lemma: string }[]
  /** 已取消勾选的关键词（小写 lemma）：保留标记但不再加粗强调 */
  excluded?: ReadonlySet<string>
}

/** 原文中把命中的关键词加粗高亮（<mark class="kw-mark">），未勾选的关键词淡化 */
export function KeywordText({ text, words, excluded }: KeywordTextProps): React.JSX.Element {
  const segments = useMemo(() => splitByKeywords(text, words), [text, words])
  return (
    <>
      {segments.map((segment, index) =>
        segment.key === null ? (
          <span key={index}>{segment.text}</span>
        ) : (
          <mark
            key={index}
            className={excluded?.has(segment.key) ? 'kw-mark kw-off' : 'kw-mark'}
            title={excluded?.has(segment.key) ? '已取消选中该关键词' : undefined}
          >
            {segment.text}
          </mark>
        ),
      )}
    </>
  )
}
