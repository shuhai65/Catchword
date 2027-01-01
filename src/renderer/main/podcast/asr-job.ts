import { useSyncExternalStore } from 'react'
import type {
  AsrModelId,
  AsrProgress,
  TranscriptResult,
} from '../../../shared/podcast/types'
import { prepareLocalAsrWav } from './asr-audio'

/**
 * 本机 Whisper 识别任务（M9，见 docs/01-product.md §8.3.3）：
 * 模块级 store 脱离组件生命周期，离开播放页 / 切换单集 / 切换标签页后识别继续在后台跑；
 * 主进程 sidecar 的进度事件（podcast:asrProgress）写进 store，播放页、单集列表与播放条共同订阅。
 */

export type AsrJobPhase = 'preparing' | 'recognizing'
export type AsrJobStatus = 'running' | 'done' | 'error' | 'cancelled'

export interface AsrJobSnapshot {
  episodeId: string
  model: AsrModelId
  /** preparing：抓取音频 + 解码 / 重采样；recognizing：sidecar 逐块识别 */
  phase: AsrJobPhase
  done: number
  total: number
  startedAt: number
  finishedAt: number | null
  status: AsrJobStatus
  error: string | null
  /** 仅 status === 'done' 时非空 */
  transcript: TranscriptResult | null
}

let job: AsrJobSnapshot | null = null
const listeners = new Set<() => void>()
let bridgeInitialized = false

function emit(): void {
  for (const listener of listeners) listener()
}

function setJob(next: AsrJobSnapshot | null): void {
  job = next
  emit()
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener)
  return () => {
    listeners.delete(listener)
  }
}

function getSnapshot(): AsrJobSnapshot | null {
  return job
}

export function useAsrJob(): AsrJobSnapshot | null {
  return useSyncExternalStore(subscribe, getSnapshot, getSnapshot)
}

export function getAsrJob(): AsrJobSnapshot | null {
  return job
}

/** 应用启动时调用一次：进度事件写入 store（不依赖任何组件挂载） */
export function initAsrJobBridge(): void {
  if (bridgeInitialized) return
  bridgeInitialized = true
  window.api.podcast.onAsrProgress((progress: AsrProgress) => {
    const current = job
    if (!current || current.status !== 'running' || current.episodeId !== progress.episodeId) return
    setJob({ ...current, phase: 'recognizing', done: progress.done, total: progress.total })
  })
}

export type StartAsrJobResult = { started: true } | { started: false; error: string }

/** 启动后台本机识别（同一时间只跑一集，避免 CPU 争抢）；立即返回，不阻塞调用方 */
export async function startLocalAsrJob(
  episodeId: string,
  model: AsrModelId,
): Promise<StartAsrJobResult> {
  initAsrJobBridge()
  if (job && job.status === 'running') {
    return {
      started: false,
      error:
        job.episodeId === episodeId
          ? '这一集正在本机识别中，请等待完成或先取消'
          : '另一集正在本机识别中，可在单集列表查看进度，或先取消后再开始',
    }
  }
  const startedAt = Date.now()
  const base: AsrJobSnapshot = {
    episodeId,
    model,
    phase: 'preparing',
    done: 0,
    total: 0,
    startedAt,
    finishedAt: null,
    status: 'running',
    error: null,
    transcript: null,
  }
  setJob(base)
  const stillRunning = (): AsrJobSnapshot | null => {
    const current = job
    if (!current || current.startedAt !== startedAt || current.status !== 'running') return null
    return current
  }
  try {
    const wav = await prepareLocalAsrWav(episodeId)
    const beforeRun = stillRunning()
    if (!beforeRun) return { started: true }
    setJob({ ...beforeRun, phase: 'recognizing' })
    const res = await window.api.podcast.asrRun(episodeId, wav)
    const afterRun = stillRunning()
    if (!afterRun) return { started: true }
    if (!res.ok) {
      setJob({ ...afterRun, status: 'error', error: res.error.message, finishedAt: Date.now() })
      return { started: true }
    }
    setJob({
      ...afterRun,
      status: 'done',
      transcript: res.data,
      finishedAt: Date.now(),
    })
    return { started: true }
  } catch (err) {
    const current = stillRunning()
    if (!current) return { started: true }
    setJob({
      ...current,
      status: 'error',
      error: err instanceof Error ? err.message : '本机语音识别失败，请重试',
      finishedAt: Date.now(),
    })
    return { started: true }
  }
}

/** 取消当前任务：准备阶段直接作废；识别阶段通知主进程终止 sidecar 并清理临时 WAV */
export async function cancelLocalAsrJob(): Promise<void> {
  const current = job
  if (!current || current.status !== 'running') return
  setJob({ ...current, status: 'cancelled', error: null, finishedAt: Date.now() })
  await window.api.podcast.asrCancel(current.episodeId)
}
