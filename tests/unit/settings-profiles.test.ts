import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'

vi.mock('electron', () => ({
  safeStorage: {
    isEncryptionAvailable: () => true,
    encryptString: (plain: string) => Buffer.from(`enc:${plain}`, 'utf8'),
    decryptString: (buf: Buffer) => buf.toString('utf8').replace(/^enc:/, ''),
  },
}))

import {
  getLlmRuntime,
  initSettings,
  updateSettings,
} from '../../src/main/services/settings-service'

const dirs: string[] = []

function freshDir(): string {
  const dir = mkdtempSync(join(tmpdir(), 'catchword-settings-'))
  dirs.push(dir)
  return dir
}

afterEach(() => {
  while (dirs.length > 0) {
    const dir = dirs.pop()
    if (dir) rmSync(dir, { recursive: true, force: true })
  }
})

describe('AI 服务商配置（每个服务商独立 Key / URL）', () => {
  it('首次启动：默认 DeepSeek，未保存 Key', () => {
    const settings = initSettings(freshDir())
    expect(settings.llm.presetId).toBe('deepseek')
    expect(settings.llm.baseUrl).toBe('https://api.deepseek.com/v1')
    expect(settings.llm.model).toBe('deepseek-chat')
    expect(settings.llm.hasApiKey).toBe(false)
    expect(getLlmRuntime()).toEqual({
      baseUrl: 'https://api.deepseek.com/v1',
      model: 'deepseek-chat',
      apiKey: '',
    })
  })

  it('切换服务商时 Base URL、模型与 Key 一起切换，互不覆盖', () => {
    const dir = freshDir()
    initSettings(dir)

    updateSettings({ llm: { apiKey: 'sk-deepseek-1234' } })
    expect(getLlmRuntime().apiKey).toBe('sk-deepseek-1234')

    // 切到硅基流动：URL 与模型换成该服务商默认，Key 为空
    let settings = updateSettings({ llmPreset: 'siliconflow' })
    expect(settings.llm.presetId).toBe('siliconflow')
    expect(settings.llm.baseUrl).toBe('https://api.siliconflow.cn/v1')
    expect(settings.llm.model).toBe('tencent/Hunyuan-MT-7B')
    expect(settings.llm.hasApiKey).toBe(false)
    expect(getLlmRuntime().apiKey).toBe('')

    updateSettings({ llm: { apiKey: 'sk-siliconflow-5678' } })
    expect(getLlmRuntime()).toMatchObject({
      baseUrl: 'https://api.siliconflow.cn/v1',
      apiKey: 'sk-siliconflow-5678',
    })

    // 切到智谱：Key 又是空的
    settings = updateSettings({ llmPreset: 'zhipu' })
    expect(settings.llm.baseUrl).toBe('https://open.bigmodel.cn/api/paas/v4')
    expect(settings.llm.hasApiKey).toBe(false)

    // 切回 DeepSeek：URL、模型和原来的 Key 都恢复
    settings = updateSettings({ llmPreset: 'deepseek' })
    expect(settings.llm.hasApiKey).toBe(true)
    expect(settings.llm.apiKeyMask).toBe('sk-****1234')
    expect(getLlmRuntime()).toEqual({
      baseUrl: 'https://api.deepseek.com/v1',
      model: 'deepseek-chat',
      apiKey: 'sk-deepseek-1234',
    })
    // profiles 里两个服务商的 Key 都在
    expect(settings.llm.profiles.deepseek.hasApiKey).toBe(true)
    expect(settings.llm.profiles.siliconflow.hasApiKey).toBe(true)
    expect(settings.llm.profiles.zhipu.hasApiKey).toBe(false)
  })

  it('重启后各服务商的 Key 与当前选择都保留', () => {
    const dir = freshDir()
    initSettings(dir)
    updateSettings({ llm: { apiKey: 'sk-deepseek-1234' } })
    updateSettings({ llmPreset: 'siliconflow' })
    updateSettings({ llm: { apiKey: 'sk-siliconflow-5678', model: 'Qwen/Qwen3-8B' } })
    updateSettings({ llmPreset: 'ollama' })

    const settings = initSettings(dir)
    expect(settings.llm.presetId).toBe('ollama')
    expect(settings.llm.baseUrl).toBe('http://127.0.0.1:11434/v1')
    expect(getLlmRuntime().apiKey).toBe('')

    updateSettings({ llmPreset: 'siliconflow' })
    expect(getLlmRuntime()).toEqual({
      baseUrl: 'https://api.siliconflow.cn/v1',
      model: 'Qwen/Qwen3-8B',
      apiKey: 'sk-siliconflow-5678',
    })
    updateSettings({ llmPreset: 'deepseek' })
    expect(getLlmRuntime().apiKey).toBe('sk-deepseek-1234')
  })

  it('旧版扁平配置自动迁移到对应服务商，Key 不丢', () => {
    const dir = freshDir()
    writeFileSync(
      join(dir, 'config.json'),
      JSON.stringify({
        version: 1,
        hotkey: 'CommandOrControl+Alt+D',
        englishLevel: 'cet4',
        provider: 'ai',
        llm: {
          baseUrl: 'https://api.siliconflow.cn/v1',
          model: 'Qwen/Qwen2.5-7B-Instruct',
          apiKeyEnc: Buffer.from('enc:sk-legacy-9999', 'utf8').toString('base64'),
        },
      }),
      'utf8',
    )

    const settings = initSettings(dir)
    expect(settings.llm.presetId).toBe('siliconflow')
    expect(settings.llm.hasApiKey).toBe(true)
    expect(getLlmRuntime().apiKey).toBe('sk-legacy-9999')

    // 迁移后写回为当前结构（version 5 + profiles + podcast / review / update 默认分区）
    const saved = JSON.parse(readFileSync(join(dir, 'config.json'), 'utf8'))
    expect(saved.version).toBe(5)
    expect(saved.llm.presetId).toBe('siliconflow')
    expect(saved.llm.profiles.siliconflow.baseUrl).toBe('https://api.siliconflow.cn/v1')
    expect(saved.podcast.autoRefreshHours).toBe(6)
  })

  it('忽略未知的服务商 id', () => {
    initSettings(freshDir())
    const settings = updateSettings({ llmPreset: 'unknown-provider' })
    expect(settings.llm.presetId).toBe('deepseek')
  })
})
