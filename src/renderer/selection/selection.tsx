import { StrictMode, useEffect, useState } from 'react'
import { createRoot } from 'react-dom/client'
import './selection.css'

function SelectionIcon(): React.JSX.Element {
  // 每次图标窗从隐藏变为显示时 seq+1，用 key 重挂载重播弹出动画
  const [seq, setSeq] = useState(0)

  useEffect(() => {
    window.api.selection.onShow(() => setSeq((value) => value + 1))
  }, [])

  return (
    <button
      key={seq}
      className="sel-icon"
      title="点击翻译选中的文字"
      onMouseDown={(event) => event.preventDefault()}
      onClick={() => window.api.selection.trigger()}
      onContextMenu={(event) => {
        event.preventDefault()
        window.api.selection.cancel()
      }}
    >
      <span className="sel-icon-glyph">译</span>
    </button>
  )
}

createRoot(document.getElementById('root') as HTMLElement).render(
  <StrictMode>
    <SelectionIcon />
  </StrictMode>,
)
