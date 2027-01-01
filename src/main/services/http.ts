/**
 * 主进程统一 HTTP 请求封装（见 docs/02-architecture.md D29）：
 * 优先使用 Electron 的 net.fetch（Chromium 网络栈），它会自动遵循操作系统代理设置
 * （Windows 的「系统代理」/ PAC、macOS 网络代理），开着 VPN / 代理软件时无需手动配置；
 * 非 Electron 环境（vitest 单测）或 net 不可用时回退到 Node 全局 fetch。
 */
export type HttpFetch = (url: string, init?: RequestInit) => Promise<Response>

let override: HttpFetch | null = null
let resolved: HttpFetch | null = null

/** 单测用：注入假 fetch；传 null 恢复默认 */
export function setHttpFetchForTest(fn: HttpFetch | null): void {
  override = fn
  resolved = null
}

async function resolveHttpFetch(): Promise<HttpFetch> {
  if (resolved) return resolved
  try {
    const electron = (await import('electron')) as unknown as {
      net?: { fetch?: (input: string, init?: RequestInit) => Promise<Response> }
    }
    const netFetch = electron.net?.fetch
    if (typeof netFetch === 'function') {
      resolved = (url, init) => netFetch(url, init)
      return resolved
    }
  } catch {
    // 非 Electron 环境（如单测）：回退到 Node fetch
  }
  resolved = (url, init) => fetch(url, init)
  return resolved
}

export async function httpFetch(url: string, init?: RequestInit): Promise<Response> {
  if (override) return override(url, init)
  const impl = await resolveHttpFetch()
  return impl(url, init)
}
