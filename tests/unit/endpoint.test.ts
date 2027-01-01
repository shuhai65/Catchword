import { describe, expect, it } from 'vitest'
import { isLocalBaseUrl } from '../../src/shared/endpoint'

describe('isLocalBaseUrl（本地模型判定）', () => {
  it('本机地址返回 true', () => {
    expect(isLocalBaseUrl('http://localhost:11434/v1')).toBe(true)
    expect(isLocalBaseUrl('http://127.0.0.1:1234/v1')).toBe(true)
    expect(isLocalBaseUrl('http://[::1]:8080/v1')).toBe(true)
    expect(isLocalBaseUrl('http://foo.localhost/v1')).toBe(true)
  })

  it('局域网私有网段返回 true', () => {
    expect(isLocalBaseUrl('http://192.168.1.10:11434/v1')).toBe(true)
    expect(isLocalBaseUrl('http://10.0.0.8:8000/v1')).toBe(true)
    expect(isLocalBaseUrl('http://172.16.5.4:11434/v1')).toBe(true)
    expect(isLocalBaseUrl('http://172.31.0.1/v1')).toBe(true)
  })

  it('公网地址返回 false', () => {
    expect(isLocalBaseUrl('https://api.deepseek.com/v1')).toBe(false)
    expect(isLocalBaseUrl('https://api.openai.com/v1')).toBe(false)
    expect(isLocalBaseUrl('http://172.32.0.1/v1')).toBe(false)
    expect(isLocalBaseUrl('http://8.8.8.8/v1')).toBe(false)
  })

  it('非法地址返回 false', () => {
    expect(isLocalBaseUrl('')).toBe(false)
    expect(isLocalBaseUrl('not a url')).toBe(false)
  })
})
