/**
 * 云端语音转写（AI 字幕模型）服务商预设（见 docs/04-contracts.md §10.4.1）：
 * 设置页「云端语音转写」芯片用，点一下即切换服务商（Base URL、模型与该服务商自己的 API Key 一起切换）。
 * 每个服务商 Key 独立加密保存；`follow` 表示沿用当前 AI 服务商的 Base URL 与 Key（不单独保存 Key）。
 */

export type CloudAsrProviderId = 'follow' | 'openai' | 'groq' | 'siliconflow' | 'custom'

export interface CloudAsrModelOption {
  model: string
  label: string
  note: string
  recommended?: boolean
}

export interface CloudAsrPreset {
  id: CloudAsrProviderId
  label: string
  /** 服务商固定的 OpenAI 兼容 Base URL；follow 为空（跟随当前 AI 服务商） */
  baseUrl: string
  /** 默认模型名 */
  model: string
  hint: string
  /** API Key 获取提示（follow 为空） */
  keyHint: string
  modelOptions: CloudAsrModelOption[]
}

export const CLOUD_ASR_PROVIDER_IDS: readonly CloudAsrProviderId[] = [
  'follow',
  'openai',
  'groq',
  'siliconflow',
  'custom',
]

export const CLOUD_ASR_PRESETS: readonly CloudAsrPreset[] = [
  {
    id: 'follow',
    label: '跟随当前 AI 服务商',
    baseUrl: '',
    model: 'whisper-1',
    hint: '复用上方「翻译方式与英语水平」里当前 AI 服务商的 Base URL 与 API Key（不单独保存 Key）；模型名需填该服务商支持的语音转写模型（如硅基流动填 FunAudioLLM/SenseVoiceSmall）',
    keyHint: '',
    modelOptions: [
      {
        model: 'whisper-1',
        label: 'whisper-1',
        note: 'OpenAI Whisper：返回逐句时间戳（适合当前服务商为 OpenAI 或兼容代理）',
      },
      {
        model: 'whisper-large-v3',
        label: 'whisper-large-v3',
        note: 'Groq Whisper：返回逐句时间戳（适合当前服务商为 Groq）',
      },
      {
        model: 'FunAudioLLM/SenseVoiceSmall',
        label: 'SenseVoiceSmall',
        note: '硅基流动免费模型：只返回整段文本，会自动清洗并按句拆分、估算时间轴',
      },
    ],
  },
  {
    id: 'openai',
    label: 'OpenAI Whisper',
    baseUrl: 'https://api.openai.com/v1',
    model: 'whisper-1',
    hint: 'OpenAI 官方语音转写：英文准确度高、返回逐句时间戳；需要 OpenAI API Key，且需能访问外网（可配置系统代理）',
    keyHint: '在 platform.openai.com 创建 API Key（sk- 开头）',
    modelOptions: [
      {
        model: 'whisper-1',
        label: 'whisper-1',
        note: 'Whisper 模型（推荐）：返回 verbose_json 逐句时间戳，按音频时长计费',
        recommended: true,
      },
    ],
  },
  {
    id: 'groq',
    label: 'Groq Whisper',
    baseUrl: 'https://api.groq.com/openai/v1',
    model: 'whisper-large-v3',
    hint: 'Groq 推理速度快、有免费额度；需要 Groq API Key（gsk_ 开头），需能访问外网',
    keyHint: '在 console.groq.com/keys 创建 API Key',
    modelOptions: [
      {
        model: 'whisper-large-v3',
        label: 'whisper-large-v3',
        note: '准确度高、返回逐句时间戳（推荐）',
        recommended: true,
      },
      {
        model: 'whisper-large-v3-turbo',
        label: 'whisper-large-v3-turbo',
        note: '更快更便宜，英文播客够用',
      },
    ],
  },
  {
    id: 'siliconflow',
    label: '硅基流动 SenseVoice',
    baseUrl: 'https://api.siliconflow.cn/v1',
    model: 'FunAudioLLM/SenseVoiceSmall',
    hint: '国内直连、免费；只返回整段文本，会自动清洗并按句拆分、估算时间轴（准确度与时间轴不如 Whisper 类模型）',
    keyHint: '在 cloud.siliconflow.cn 创建 API Key（可与翻译用的硅基流动 Key 相同，这里单独保存）',
    modelOptions: [
      {
        model: 'FunAudioLLM/SenseVoiceSmall',
        label: 'SenseVoiceSmall',
        note: '硅基流动免费语音转写（不返回逐句时间戳，自动分句估算时间轴）',
        recommended: true,
      },
    ],
  },
  {
    id: 'custom',
    label: '自定义转写接口',
    baseUrl: '',
    model: 'whisper-1',
    hint: '任意 OpenAI 兼容的 /audio/transcriptions 接口：Base URL 填到 /v1，模型名按服务商文档填写；本地 / 局域网地址 API Key 可留空',
    keyHint: '本地 / 局域网地址（localhost、127.0.0.1、192.168.x 等）可留空 API Key',
    modelOptions: [
      { model: 'whisper-1', label: 'whisper-1', note: '常见默认模型名' },
      { model: 'whisper-large-v3', label: 'whisper-large-v3', note: 'Groq / 其他服务商的 Whisper 大模型' },
    ],
  },
]

export function isCloudAsrProvider(value: unknown): value is CloudAsrProviderId {
  return (
    typeof value === 'string' && (CLOUD_ASR_PROVIDER_IDS as readonly string[]).includes(value)
  )
}

export function findCloudAsrPreset(id: string): CloudAsrPreset | null {
  return CLOUD_ASR_PRESETS.find((preset) => preset.id === id) ?? null
}
