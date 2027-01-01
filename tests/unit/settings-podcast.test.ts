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
  getCloudAsrRuntime,
  initSettings,
  updateSettings,
} from '../../src/main/services/settings-service'
import { SettingsPatchSchema } from '../../src/shared/schemas'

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

describe('config v3/v4：播客与复习设置分区', () => {
  it('首次启动：写入 version 5 与默认 podcast / review / update 分区', () => {
    const dir = freshDir()
    const settings = initSettings(dir)
    expect(settings.podcast).toEqual({
      autoRefreshHours: 6,
      defaultSpeed: 1,
      autoNext: true,
      autoExtend: true,
      subtitleDisplay: 'bilingual',
      translationMode: 'full',
      keywordLevel: 'cet4',
      asrModel: '',
      refreshOnStart: true,
      downloadDir: '',
      cloudAsrModel: 'whisper-1',
      cloudAsrProvider: 'follow',
      cloudAsrBaseUrl: '',
      cloudAsrHasApiKey: false,
      cloudAsrApiKeyMask: '',
      cloudAsrKeyedProviders: [],
    })
    const stored = JSON.parse(readFileSync(join(dir, 'config.json'), 'utf8')) as {
      version: number
      podcast: { autoRefreshHours: number }
    }
    expect(stored.version).toBe(5)
    expect(stored.podcast.autoRefreshHours).toBe(6)
    expect(settings.review).toEqual({ newPerDay: 20 })
    expect(settings.update).toEqual({ autoCheck: true })
  })

  it('旧版 version 2 配置升级：补齐 podcast 分区，关键词水平跟随 englishLevel，其余设置保留', () => {
    const dir = freshDir()
    writeFileSync(
      join(dir, 'config.json'),
      JSON.stringify({
        version: 2,
        hotkey: 'CommandOrControl+Alt+D',
        englishLevel: 'cet6',
        selectionTranslate: true,
        ocrEngine: 'ppocr',
        saveScreenshot: false,
        closeToTray: false,
        provider: 'google',
        llm: {
          presetId: 'deepseek',
          profiles: {
            deepseek: {
              baseUrl: 'https://api.deepseek.com/v1',
              model: 'deepseek-chat',
              apiKeyEnc: '',
            },
          },
        },
        engines: { deeplEnc: '', googleEnc: '' },
      }),
      'utf8',
    )
    const settings = initSettings(dir)
    expect(settings.englishLevel).toBe('cet6')
    expect(settings.selectionTranslate).toBe(true)
    expect(settings.ocrEngine).toBe('ppocr')
    expect(settings.saveScreenshot).toBe(false)
    expect(settings.closeToTray).toBe(false)
    expect(settings.provider).toBe('google')
    expect(settings.podcast.keywordLevel).toBe('cet6')
    expect(settings.podcast.autoRefreshHours).toBe(6)
    const stored = JSON.parse(readFileSync(join(dir, 'config.json'), 'utf8')) as {
      version: number
      podcast: { keywordLevel: string }
    }
    expect(stored.version).toBe(5)
    expect(stored.podcast.keywordLevel).toBe('cet6')
    expect(settings.review.newPerDay).toBe(20)
  })

  it('review.newPerDay 局部更新并钳制到 0–100', () => {
    const dir = freshDir()
    initSettings(dir)
    expect(updateSettings({ review: { newPerDay: 35 } }).review.newPerDay).toBe(35)
    expect(updateSettings({ review: { newPerDay: 999 } }).review.newPerDay).toBe(100)
    expect(updateSettings({ review: { newPerDay: -5 } }).review.newPerDay).toBe(0)
    const stored = JSON.parse(readFileSync(join(dir, 'config.json'), 'utf8')) as {
      version: number
      review: { newPerDay: number }
    }
    expect(stored.version).toBe(5)
    expect(stored.review.newPerDay).toBe(0)
    expect(SettingsPatchSchema.safeParse({ review: { newPerDay: 20 } }).success).toBe(true)
    expect(SettingsPatchSchema.safeParse({ review: { newPerDay: 101 } }).success).toBe(false)
  })

  it('局部更新持久化；非法值忽略；越界值钳制', () => {
    const dir = freshDir()
    initSettings(dir)
    let settings = updateSettings({
      podcast: {
        autoRefreshHours: 12,
        defaultSpeed: 1.5,
        subtitleDisplay: 'original',
        translationMode: 'keyword',
        refreshOnStart: false,
      },
    })
    expect(settings.podcast.autoRefreshHours).toBe(12)
    expect(settings.podcast.defaultSpeed).toBe(1.5)
    expect(settings.podcast.subtitleDisplay).toBe('original')
    expect(settings.podcast.translationMode).toBe('keyword')
    expect(settings.podcast.refreshOnStart).toBe(false)
    expect(settings.podcast.autoNext).toBe(true)

    settings = initSettings(dir)
    expect(settings.podcast.autoRefreshHours).toBe(12)
    expect(settings.podcast.defaultSpeed).toBe(1.5)

    // 不在档位内的倍速忽略（保留原值）
    settings = updateSettings({ podcast: { defaultSpeed: 1.3 } })
    expect(settings.podcast.defaultSpeed).toBe(1.5)

    // 越界自动刷新小时数被钳制到上限
    settings = updateSettings({ podcast: { autoRefreshHours: 999 } })
    expect(settings.podcast.autoRefreshHours).toBe(168)

    // 下载目录：绝对路径持久化；恢复默认（空串）
    settings = updateSettings({ podcast: { downloadDir: 'D:\\PodcastMedia' } })
    expect(settings.podcast.downloadDir).toBe('D:\\PodcastMedia')
    settings = initSettings(dir)
    expect(settings.podcast.downloadDir).toBe('D:\\PodcastMedia')
    settings = updateSettings({ podcast: { downloadDir: '' } })
    expect(settings.podcast.downloadDir).toBe('')
  })

  it('云端语音转写：服务商 / Base URL / 模型 / 独立 API Key 加密保存，切换服务商 Key 互不覆盖', () => {
    const dir = freshDir()
    initSettings(dir)
    let settings = updateSettings({
      podcast: {
        cloudAsrProvider: 'groq',
        cloudAsrBaseUrl: 'https://api.groq.com/openai/v1',
        cloudAsrModel: 'whisper-large-v3',
        cloudAsrApiKey: 'gsk-test-key',
      },
    })
    expect(settings.podcast.cloudAsrProvider).toBe('groq')
    expect(settings.podcast.cloudAsrBaseUrl).toBe('https://api.groq.com/openai/v1')
    expect(settings.podcast.cloudAsrModel).toBe('whisper-large-v3')
    expect(settings.podcast.cloudAsrHasApiKey).toBe(true)
    expect(settings.podcast.cloudAsrApiKeyMask).not.toContain('gsk-test-key')
    expect(settings.podcast.cloudAsrKeyedProviders).toEqual(['groq'])
    expect(getCloudAsrRuntime()).toEqual({
      provider: 'groq',
      baseUrl: 'https://api.groq.com/openai/v1',
      apiKey: 'gsk-test-key',
      model: 'whisper-large-v3',
    })

    // 落盘不出现明文 Key；重新加载后仍可解密
    const raw = readFileSync(join(dir, 'config.json'), 'utf8')
    expect(raw).not.toContain('gsk-test-key')
    expect(raw).not.toContain('cloudAsrHasApiKey')

    // 切到 OpenAI 并保存另一把 Key：Groq 的 Key 保留，视图显示当前服务商的 Key 状态
    settings = updateSettings({
      podcast: {
        cloudAsrProvider: 'openai',
        cloudAsrBaseUrl: 'https://api.openai.com/v1',
        cloudAsrModel: 'whisper-1',
        cloudAsrApiKey: 'sk-test-key',
      },
    })
    expect(settings.podcast.cloudAsrKeyedProviders.sort()).toEqual(['groq', 'openai'])
    expect(settings.podcast.cloudAsrHasApiKey).toBe(true)
    const switched = updateSettings({ podcast: { cloudAsrProvider: 'groq' } })
    expect(switched.podcast.cloudAsrHasApiKey).toBe(true)
    expect(getCloudAsrRuntime().apiKey).toBe('gsk-test-key')

    // 跟随当前 AI 服务商：不读转写专用 Key
    updateSettings({ podcast: { cloudAsrProvider: 'follow', cloudAsrModel: 'whisper-1' } })
    const follow = getCloudAsrRuntime()
    expect(follow.provider).toBe('follow')
    expect(follow.model).toBe('whisper-1')

    settings = initSettings(dir)
    expect(settings.podcast.cloudAsrProvider).toBe('follow')
    expect(settings.podcast.cloudAsrKeyedProviders.sort()).toEqual(['groq', 'openai'])
  })

  it('SettingsPatchSchema 校验 podcast 字段', () => {
    expect(
      SettingsPatchSchema.safeParse({
        podcast: {
          autoRefreshHours: 6,
          defaultSpeed: 1.25,
          subtitleDisplay: 'bilingual',
          translationMode: 'full',
          keywordLevel: 'cet4',
          cloudAsrProvider: 'groq',
          cloudAsrBaseUrl: 'https://api.groq.com/openai/v1',
          cloudAsrModel: 'whisper-large-v3',
          cloudAsrApiKey: 'gsk-x',
        },
      }).success,
    ).toBe(true)
    expect(SettingsPatchSchema.safeParse({ podcast: { cloudAsrProvider: 'nope' } }).success).toBe(
      false,
    )
    expect(SettingsPatchSchema.safeParse({ podcast: { subtitleDisplay: 'both' } }).success).toBe(
      false,
    )
    expect(SettingsPatchSchema.safeParse({ podcast: { autoRefreshHours: -1 } }).success).toBe(false)
    expect(SettingsPatchSchema.safeParse({ podcast: { translationMode: 'x' } }).success).toBe(false)
    expect(SettingsPatchSchema.safeParse({ podcast: { defaultSpeed: 3 } }).success).toBe(false)
  })

  it('update.autoCheck 局部更新持久化，默认开启，非法值拒绝', () => {
    const dir = freshDir()
    const initial = initSettings(dir)
    expect(initial.update.autoCheck).toBe(true)

    const off = updateSettings({ update: { autoCheck: false } })
    expect(off.update.autoCheck).toBe(false)
    const stored = JSON.parse(readFileSync(join(dir, 'config.json'), 'utf8')) as {
      version: number
      update: { autoCheck: boolean }
    }
    expect(stored.version).toBe(5)
    expect(stored.update.autoCheck).toBe(false)

    // 重新加载仍保持关闭；再次开启写回 true
    expect(initSettings(dir).update.autoCheck).toBe(false)
    expect(updateSettings({ update: { autoCheck: true } }).update.autoCheck).toBe(true)

    expect(SettingsPatchSchema.safeParse({ update: { autoCheck: false } }).success).toBe(true)
    expect(SettingsPatchSchema.safeParse({ update: { autoCheck: 'yes' } }).success).toBe(false)
  })
})
