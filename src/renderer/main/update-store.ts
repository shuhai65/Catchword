import { useSyncExternalStore } from 'react'
import type { UpdateState } from '../../shared/update'

/**
 * 更新状态桥（M11）：主进程通过 update:stateChanged 推送，渲染层多个组件（顶栏提示胶囊 / 设置页）共享同一份快照。
 * 模块级 store + useSyncExternalStore，与播客播放器（player.ts）风格一致，不引入额外状态库。
 */
let state: UpdateState | null = null
const listeners = new Set<() => void>()
let started = false

function emit(): void {
  for (const listener of listeners) listener()
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener)
  return () => {
    listeners.delete(listener)
  }
}

function getSnapshot(): UpdateState | null {
  return state
}

/** 应用启动时调用一次：注册主进程推送并拉取初始状态 */
export function initUpdateBridge(): void {
  if (started) return
  started = true
  window.api.update.onStateChanged((next) => {
    state = next
    emit()
  })
  void window.api.update.state().then((res) => {
    if (!res.ok) return
    state = res.data
    emit()
  })
}

export function useUpdateState(): UpdateState | null {
  return useSyncExternalStore(subscribe, getSnapshot)
}
