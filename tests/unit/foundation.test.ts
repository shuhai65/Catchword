import { describe, expect, it } from 'vitest'
import { AppError, ERROR_MESSAGES, fail, ok } from '../../src/shared/errors'
import { IPC } from '../../src/shared/ipc'
import { CaptureSelectionSchema } from '../../src/shared/schemas'

describe('IPC 结果信封', () => {
  it('ok 包装数据', () => {
    expect(ok({ value: 1 })).toEqual({ ok: true, data: { value: 1 } })
  })

  it('fail 使用默认中文提示', () => {
    const result = fail('E_DB')
    expect(result.ok).toBe(false)
    if (!result.ok) expect(result.error.message).toBe(ERROR_MESSAGES.E_DB)
  })

  it('AppError 携带错误码与默认消息', () => {
    const err = new AppError('E_LLM_TIMEOUT')
    expect(err.code).toBe('E_LLM_TIMEOUT')
    expect(err.message).toBe(ERROR_MESSAGES.E_LLM_TIMEOUT)
  })
})

describe('IPC 通道常量', () => {
  const channels = Object.values(IPC)

  it('无重复通道', () => {
    expect(new Set(channels).size).toBe(channels.length)
  })

  it('符合 域:动作 命名', () => {
    for (const channel of channels) {
      expect(channel).toMatch(/^[a-z]+:[a-zA-Z]+$/)
    }
  })
})

describe('CaptureSelectionSchema', () => {
  it('接受合法选区', () => {
    const parsed = CaptureSelectionSchema.safeParse({
      displayId: 1,
      rect: { x: 10, y: 20, w: 300, h: 80 },
    })
    expect(parsed.success).toBe(true)
  })

  it('拒绝负数尺寸', () => {
    const parsed = CaptureSelectionSchema.safeParse({
      displayId: 1,
      rect: { x: 10, y: 20, w: -1, h: 80 },
    })
    expect(parsed.success).toBe(false)
  })

  it('拒绝非整数 displayId', () => {
    const parsed = CaptureSelectionSchema.safeParse({
      displayId: 1.5,
      rect: { x: 0, y: 0, w: 10, h: 10 },
    })
    expect(parsed.success).toBe(false)
  })
})
