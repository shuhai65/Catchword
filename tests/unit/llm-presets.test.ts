import { describe, expect, it } from 'vitest'
import {
  LLM_PRESETS,
  findPresetById,
  findPresetByBaseUrl,
} from '../../src/shared/llm-presets'
import { SettingsPatchSchema } from '../../src/shared/schemas'

describe('LLM 服务商预设', () => {
  it('只保留 6 个服务商：DeepSeek / 硅基流动 / ModelScope / Ollama / 智谱 / Cerebras', () => {
    expect(LLM_PRESETS.map((p) => p.id)).toEqual([
      'deepseek',
      'siliconflow',
      'modelscope',
      'ollama',
      'zhipu',
      'cerebras',
    ])
    for (const preset of LLM_PRESETS) {
      expect(preset.label.trim().length).toBeGreaterThan(0)
      expect(preset.hint.trim().length).toBeGreaterThan(0)
      expect(preset.model.trim().length).toBeGreaterThan(0)
    }
  })

  it('Base URL 与模型名通过设置校验（可直接保存）', () => {
    for (const preset of LLM_PRESETS) {
      const parsed = SettingsPatchSchema.safeParse({
        llm: { baseUrl: preset.baseUrl, model: preset.model },
      })
      expect(parsed.success, `${preset.id}: ${preset.baseUrl}`).toBe(true)
    }
  })

  it('默认 DeepSeek 预设与常量一致', () => {
    expect(findPresetById('deepseek')).toMatchObject({
      baseUrl: 'https://api.deepseek.com/v1',
      model: 'deepseek-chat',
    })
    expect(findPresetById('nope')).toBeNull()
  })

  it('硅基流动预设默认使用免费模型 Hunyuan-MT-7B，并提供免费模型选项', () => {
    const siliconflow = findPresetById('siliconflow')
    expect(siliconflow?.model).toBe('tencent/Hunyuan-MT-7B')
    const models = (siliconflow?.modelOptions ?? []).map((option) => option.model)
    expect(models).toContain('tencent/Hunyuan-MT-7B')
    expect(models).toContain('THUDM/GLM-4-9B-0414')
    expect(new Set(models).size).toBe(models.length)
    for (const option of siliconflow?.modelOptions ?? []) {
      expect(option.label.trim().length).toBeGreaterThan(0)
      expect(option.note.trim().length).toBeGreaterThan(0)
      expect(
        SettingsPatchSchema.safeParse({ llm: { model: option.model } }).success,
        option.model,
      ).toBe(true)
    }
  })

  it('按 baseUrl 匹配预设：忽略大小写与末尾斜杠（旧配置迁移用）', () => {
    expect(findPresetByBaseUrl('https://api.deepseek.com/v1')?.id).toBe('deepseek')
    expect(findPresetByBaseUrl('  https://API.DEEPSEEK.COM/v1/  ')?.id).toBe('deepseek')
    expect(findPresetByBaseUrl('https://api-inference.modelscope.cn/v1/')?.id).toBe('modelscope')
    expect(findPresetByBaseUrl('https://api.cerebras.ai/v1')?.id).toBe('cerebras')
    expect(findPresetByBaseUrl('http://127.0.0.1:11434/v1')?.id).toBe('ollama')
    expect(findPresetByBaseUrl('https://api.example.com/v1')).toBeNull()
    expect(findPresetByBaseUrl('')).toBeNull()
  })
})
