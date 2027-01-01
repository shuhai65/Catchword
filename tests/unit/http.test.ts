import { afterEach, describe, expect, it, vi } from 'vitest'
import { httpFetch, setHttpFetchForTest } from '../../src/main/services/http'

afterEach(() => {
  setHttpFetchForTest(null)
  vi.unstubAllGlobals()
})

describe('主进程 HTTP 封装', () => {
  it('非 Electron 环境回退到全局 fetch', async () => {
    const mock = vi.fn(async () => new Response('ok', { status: 200 }))
    vi.stubGlobal('fetch', mock)
    const res = await httpFetch('https://example.com')
    expect(res.status).toBe(200)
    expect(mock).toHaveBeenCalledTimes(1)
  })

  it('可注入测试实现（模拟 Electron net.fetch）', async () => {
    const injected = vi.fn(async () => new Response('net', { status: 201 }))
    setHttpFetchForTest(injected)
    const res = await httpFetch('https://example.com', { method: 'POST' })
    expect(res.status).toBe(201)
    expect(injected).toHaveBeenCalledWith('https://example.com', { method: 'POST' })
  })
})
