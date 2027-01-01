import { useEffect, useState } from 'react'
import type { AsrDownloadProgress, AsrModelId, AsrStatus } from '../../../shared/podcast/types'

interface LocalModelPickerProps {
  status: AsrStatus
  disabled?: boolean
  compact?: boolean
  onChanged: (status: AsrStatus) => void
  onBusyChange?: (busy: boolean) => void
}

type PickerMessage = { kind: 'ok' | 'warn'; text: string }

function optionLabel(model: AsrStatus['models'][number]): string {
  if (model.active) return `${model.label} · 使用中`
  if (model.installed) return `${model.label} · 已下载`
  return `${model.label} · 未下载（约 ${model.approxSizeMb} MB）`
}

/**
 * 本机 Whisper 模型快速选择（M9，见 docs/01-product.md §8.3.3）：
 * 选择已下载模型立即切换（podcast:asrSelect）；选中未下载模型时提供「下载并使用」（podcast:asrDownload）。
 */
export function LocalModelPicker({
  status,
  disabled = false,
  compact = false,
  onChanged,
  onBusyChange,
}: LocalModelPickerProps): React.JSX.Element {
  const activeId = status.models.find((item) => item.active && item.installed)?.id ?? ''
  const [selected, setSelected] = useState<AsrModelId>(activeId || 'tiny')
  const [busy, setBusy] = useState(false)
  const [message, setMessage] = useState<PickerMessage | null>(null)
  const [progress, setProgress] = useState<AsrDownloadProgress | null>(null)

  useEffect(() => {
    if (activeId !== '') setSelected(activeId)
  }, [activeId])

  useEffect(
    () =>
      window.api.podcast.onAsrDownloadProgress((next) => {
        setProgress(next)
      }),
    [],
  )

  const selectedModel = status.models.find((item) => item.id === selected) ?? status.models[0]
  if (!selectedModel) return <></>
  const needsDownload = !selectedModel.installed
  const runtimeMissing = !status.ready
  const activeProgress = progress?.model === selected ? progress : null

  async function selectModel(id: AsrModelId): Promise<void> {
    setSelected(id)
    setMessage(null)
    if (disabled || busy) return
    const model = status.models.find((item) => item.id === id)
    if (!model || !model.installed) return
    setBusy(true)
    onBusyChange?.(true)
    try {
      const res = await window.api.podcast.asrSelect(id)
      if (!res.ok) {
        setMessage({ kind: 'warn', text: res.error.message })
        setSelected(activeId || 'tiny')
        return
      }
      onChanged(res.data)
      if (!compact) setMessage({ kind: 'ok', text: `已切换到 ${id}.en` })
    } finally {
      setBusy(false)
      onBusyChange?.(false)
    }
  }

  async function downloadSelected(): Promise<void> {
    if (disabled || busy) return
    const target = selectedModel
    setBusy(true)
    setMessage(null)
    setProgress(null)
    onBusyChange?.(true)
    try {
      const res = await window.api.podcast.asrDownload(target.id)
      if (!res.ok) {
        setMessage({ kind: 'warn', text: res.error.message })
        return
      }
      onChanged(res.data)
      if (!compact) setMessage({ kind: 'ok', text: `已下载并启用 ${target.id}.en` })
    } finally {
      setProgress(null)
      setBusy(false)
      onBusyChange?.(false)
    }
  }

  return (
    <div
      className={compact ? 'local-asr-picker compact' : 'local-asr-picker'}
      data-testid="local-asr-picker"
    >
      {!compact && <span className="field-label">本机模型</span>}
      <select
        className="input local-asr-select"
        aria-label="本机识别模型"
        value={selected}
        disabled={disabled || busy}
        onChange={(event) => void selectModel(event.target.value as AsrModelId)}
      >
        {status.models.map((item) => (
          <option key={item.id} value={item.id}>
            {optionLabel(item)}
          </option>
        ))}
      </select>
      {needsDownload && (
        <button
          className="btn"
          data-testid="local-asr-download"
          disabled={disabled || busy}
          onClick={() => void downloadSelected()}
        >
          {busy
            ? runtimeMissing
              ? activeProgress
                ? `正在安装运行时 ${activeProgress.percent}%`
                : '正在安装运行时并下载…'
              : activeProgress
                ? `正在下载模型 ${activeProgress.percent}%`
                : '正在下载模型…'
            : compact
              ? `下载（约 ${selectedModel.approxSizeMb} MB）`
              : `下载并使用（约 ${selectedModel.approxSizeMb} MB）`}
        </button>
      )}
      {busy && needsDownload && activeProgress && (
        <span className="meta-text local-asr-progress-text">
          {activeProgress.phase === 'runtime' ? '安装运行时' : '下载模型'} · {activeProgress.asset}
        </span>
      )}
      {busy && !needsDownload && <span className="meta-text">正在切换模型…</span>}
      {!compact && runtimeMissing && needsDownload && !busy && (
        <span className="meta-text">首次下载会先安装约 112 MB 运行时</span>
      )}
      {message && (
        <span className={message.kind === 'ok' ? 'msg ok inline' : 'msg warn inline'}>
          {message.text}
        </span>
      )}
    </div>
  )
}
