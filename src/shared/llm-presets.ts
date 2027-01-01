/**
 * 大模型服务商预设（见 docs/04-contracts.md §4.7）：
 * 设置页「服务商」芯片用，点一下即切换当前服务商（Base URL、模型名与各自的 API Key 一起切换）。
 * 每个服务商的 Key 独立保存（见 settings-service 的 profiles），互不覆盖。
 * 免费额度与模型名以各平台控制台为准；模型名失效时直接在输入框改即可。
 */
export interface LlmModelOption {
  model: string
  label: string
  note: string
  recommended?: boolean
}

export interface LlmPreset {
  id: string
  label: string
  baseUrl: string
  model: string
  hint: string
  /** 该服务商当前可选的免费/常用模型（设置页展示为芯片，点选填入模型名；以平台控制台为准） */
  modelOptions?: LlmModelOption[]
}

export const LLM_PRESETS: LlmPreset[] = [
  {
    id: 'deepseek',
    label: 'DeepSeek',
    baseUrl: 'https://api.deepseek.com/v1',
    model: 'deepseek-chat',
    hint: '默认服务商，价格低、JSON 稳定，适合本软件一次调用同时纠错 + 翻译 + 提生词',
  },
  {
    id: 'siliconflow',
    label: '硅基流动',
    baseUrl: 'https://api.siliconflow.cn/v1',
    model: 'tencent/Hunyuan-MT-7B',
    hint: '一个 Key 可切多个开源模型，L0 免费档有多个模型可用；点下方「免费模型」芯片切换模型（以控制台当前列表为准）',
    modelOptions: [
      {
        model: 'tencent/Hunyuan-MT-7B',
        label: 'Hunyuan-MT-7B',
        note: '腾讯混元翻译专用模型（免费）：走纯文本翻译（不做 OCR 纠错），生词由内置考纲规则 + 本地词典/批量翻译提取；译文质量好，约 5–10s',
        recommended: true,
      },
      {
        model: 'THUDM/GLM-4-9B-0414',
        label: 'GLM-4-9B',
        note: '智谱 GLM-4-9B（免费）：不传 response_format，输出完整 JSON（已做引号/换行容错）；综合均衡，长文本约 12–18s，短句约 5–7s',
      },
      {
        model: 'Qwen/Qwen2.5-7B-Instruct',
        label: 'Qwen2.5-7B',
        note: '通义千问 2.5 7B（免费）：稳定，但生词提取偏少（实测 1 个），耗时约 15–20s',
      },
      {
        model: 'Qwen/Qwen3-8B',
        label: 'Qwen3-8B',
        note: '通义千问 3 8B（免费）：带思考过程，响应很慢（实测约 57s，易触发 30s 超时），不太适合交互式翻译',
      },
      {
        model: 'deepseek-ai/DeepSeek-R1-0528-Qwen3-8B',
        label: 'DeepSeek-R1 蒸馏 8B',
        note: 'DeepSeek R1 蒸馏版（免费）：推理型，响应较慢，适合复杂文本',
      },
    ],
  },
  {
    id: 'modelscope',
    label: '魔搭 ModelScope',
    baseUrl: 'https://api-inference.modelscope.cn/v1',
    model: 'Qwen/Qwen2.5-7B-Instruct',
    hint: '魔搭免费推理 API：在 modelscope.cn 绑定阿里云账号获取 API Token 后填入；模型名可换成平台上支持的模型',
  },
  {
    id: 'ollama',
    label: '本地 Ollama',
    baseUrl: 'http://127.0.0.1:11434/v1',
    model: 'qwen2.5:7b',
    hint: '本机模型：模型名填 ollama list 里的名字（默认 qwen2.5:7b），API Key 可留空（先 ollama pull 拉取模型）',
  },
  {
    id: 'zhipu',
    label: '智谱 AI',
    baseUrl: 'https://open.bigmodel.cn/api/paas/v4',
    model: 'glm-4-flash',
    hint: 'GLM Flash 档长期有免费额度，国内直连、中文理解好，纯翻译够用',
  },
  {
    id: 'cerebras',
    label: 'Cerebras',
    baseUrl: 'https://api.cerebras.ai/v1',
    model: 'llama-3.3-70b',
    hint: '推理速度快，有免费额度；需能访问外网，模型名以 Cerebras 控制台为准',
  },
]

export function findPresetById(id: string): LlmPreset | null {
  return LLM_PRESETS.find((preset) => preset.id === id) ?? null
}

/** 根据 baseUrl 找到匹配的预设（用于旧配置迁移与提示） */
export function findPresetByBaseUrl(baseUrl: string): LlmPreset | null {
  const normalized = baseUrl.trim().replace(/\/+$/, '').toLowerCase()
  if (normalized === '') return null
  return (
    LLM_PRESETS.find((preset) => preset.baseUrl.replace(/\/+$/, '').toLowerCase() === normalized) ??
    null
  )
}
