import { describe, expect, it, vi } from 'vitest'

vi.mock('electron', () => ({
  safeStorage: {
    isEncryptionAvailable: () => true,
    encryptString: (plain: string) => Buffer.from(`enc:${plain}`, 'utf8'),
    decryptString: (buf: Buffer) => buf.toString('utf8').replace(/^enc:/, ''),
  },
}))

import {
  isTranslationOnlyModel,
  parseWordMeaningLines,
  supportsJsonMode,
} from '../../src/main/services/translate-service'

describe('翻译专用模型适配', () => {
  it('识别 Hunyuan-MT 并关闭其 JSON 模式；GLM-4-9B 也不用 response_format', () => {
    expect(isTranslationOnlyModel('tencent/Hunyuan-MT-7B')).toBe(true)
    expect(isTranslationOnlyModel('THUDM/GLM-4-9B-0414')).toBe(false)
    expect(supportsJsonMode('tencent/Hunyuan-MT-7B')).toBe(false)
    expect(supportsJsonMode('THUDM/GLM-4-9B-0414')).toBe(false)
    expect(supportsJsonMode('deepseek-chat')).toBe(true)
    expect(supportsJsonMode('Qwen/Qwen2.5-7B-Instruct')).toBe(true)
  })

  it('解析「原词=释义」行：兼容括号释义、编号、冒号', () => {
    const raw = [
      'exacerbate（使）恶化；加剧',
      '2. disparity（差异；不平等）',
      '- unanimous = 一致的',
      'consensus: 共识',
      '无关的一行',
    ].join('\n')
    const parsed = parseWordMeaningLines(raw, [
      'exacerbate',
      'disparity',
      'unanimous',
      'consensus',
      'healthcare',
    ])
    expect(parsed.get('exacerbate')).toBe('使恶化；加剧')
    expect(parsed.get('disparity')).toBe('差异；不平等')
    expect(parsed.get('unanimous')).toBe('一致的')
    expect(parsed.get('consensus')).toBe('共识')
    expect(parsed.has('healthcare')).toBe(false)
  })
})
