import type { AsrModelId } from './types'

export const ASR_MODEL_IDS = ['tiny', 'base', 'small'] as const
export const ASR_SAMPLE_RATE = 16_000
export const ASR_MAX_AUDIO_BYTES = 600 * 1024 * 1024
export const ASR_MAX_WAV_BYTES = 1024 * 1024 * 1024
export const ASR_CHUNK_SECONDS = 25

export interface AsrDownloadAsset {
  name: string
  sizeBytes: number
  sha256: string
  urls: readonly string[]
}

export interface AsrModelDefinition {
  id: AsrModelId
  label: string
  description: string
  approxSizeMb: number
  prefix: string
  files: readonly AsrDownloadAsset[]
}

const NODE_VERSION = '22.23.4'
const SHERPA_VERSION = '2.0.4'

export const ASR_RUNTIME_NODE: AsrDownloadAsset = {
  name: 'node.exe',
  sizeBytes: 87_034_184,
  sha256: 'dccc52de28d8df2ee22d2062424f8c563070d95d8ad70c54c4bf01d590dec14f',
  urls: [
    `https://npmmirror.com/mirrors/node/v${NODE_VERSION}/win-x64/node.exe`,
    `https://nodejs.org/dist/v${NODE_VERSION}/win-x64/node.exe`,
  ],
}

export const ASR_RUNTIME_PACKAGES: readonly (AsrDownloadAsset & { packageName: string })[] = [
  {
    name: `sherpa-onnx-node-${SHERPA_VERSION}.tgz`,
    packageName: 'sherpa-onnx-node',
    sizeBytes: 15_399,
    sha256: '0e843137db4beaf61519041dbb3e319055e1c5e6f89f89f47fe69f8f3a806c8a',
    urls: [
      `https://registry.npmmirror.com/sherpa-onnx-node/-/sherpa-onnx-node-${SHERPA_VERSION}.tgz`,
      `https://registry.npmjs.org/sherpa-onnx-node/-/sherpa-onnx-node-${SHERPA_VERSION}.tgz`,
    ],
  },
  {
    name: `sherpa-onnx-win-x64-${SHERPA_VERSION}.tgz`,
    packageName: 'sherpa-onnx-win-x64',
    sizeBytes: 9_321_134,
    sha256: 'c06fd841b2b3c62b2c4f31b47a5262c4924d30872c2f4b6ba415f8cc40e44cee',
    urls: [
      `https://registry.npmmirror.com/sherpa-onnx-win-x64/-/sherpa-onnx-win-x64-${SHERPA_VERSION}.tgz`,
      `https://registry.npmjs.org/sherpa-onnx-win-x64/-/sherpa-onnx-win-x64-${SHERPA_VERSION}.tgz`,
    ],
  },
]

const TOKENS: AsrDownloadAsset = {
  name: 'tokens.txt',
  sizeBytes: 835_554,
  sha256: '306cd27f03c1a714eca7108e03d66b7dc042abe8c258b44c199a7ed9838dd930',
  urls: [],
}

function modelFiles(id: AsrModelId, prefix: string): readonly AsrDownloadAsset[] {
  const repo = `csukuangfj/sherpa-onnx-whisper-${prefix}`
  const files = [
    {
      suffix: 'encoder.int8.onnx',
      sizeBytes: id === 'tiny' ? 12_937_772 : id === 'base' ? 29_120_534 : 112_442_483,
      sha256:
        id === 'tiny'
          ? '0ce578b827c94a961aacb8fa14b02f096504b337e5c94be37c36238cbe3e8bc6'
          : id === 'base'
            ? 'ef6b936f4c9b1d90a3b68634b60c4ed8576b26172b33c2535ec0e933c9edb823'
            : '8bdac288f369aa94ee2194059238c465ed82ea9d47ee8fa4a8c0a891873e462f',
    },
    {
      suffix: 'decoder.int8.onnx',
      sizeBytes: id === 'tiny' ? 89_853_865 : id === 'base' ? 130_669_978 : 262_223_042,
      sha256:
        id === 'tiny'
          ? '06c0e6ff6348d427e51839219d1c886c18cfdf411e629e33f5e1679bff9c1527'
          : id === 'base'
            ? 'f7162ad6db2dbef16cfaeaa7f945b9d7dd9c1b8d472f6aca82f2273d185e4d41'
            : '710ccf890e10f3faa15f51ec346081a2723c9f3adb6e4da81c6573a5a6f877fb',
    },
  ]
  return [
    ...files.map((file) => {
      const name = `${prefix}-${file.suffix}`
      const encoded = encodeURIComponent(name)
      return {
        name,
        sizeBytes: file.sizeBytes,
        sha256: file.sha256,
        urls: [
          `https://hf-mirror.com/${repo}/resolve/main/${encoded}?download=true`,
          `https://huggingface.co/${repo}/resolve/main/${encoded}`,
        ],
      }
    }),
    {
      ...TOKENS,
      name: `${prefix}-${TOKENS.name}`,
      urls: [
        `https://hf-mirror.com/${repo}/resolve/main/${prefix}-${TOKENS.name}?download=true`,
        `https://huggingface.co/${repo}/resolve/main/${prefix}-${TOKENS.name}`,
      ],
    },
  ]
}

export const ASR_MODELS: Record<AsrModelId, AsrModelDefinition> = {
  tiny: {
    id: 'tiny',
    label: 'Tiny（最快）',
    description: '英文 int8 模型，下载最快；适合快速试听与低配置电脑。',
    approxSizeMb: 104,
    prefix: 'tiny.en',
    files: modelFiles('tiny', 'tiny.en'),
  },
  base: {
    id: 'base',
    label: 'Base（均衡）',
    description: '英文 int8 模型，准确度与速度平衡；推荐大多数电脑使用。',
    approxSizeMb: 161,
    prefix: 'base.en',
    files: modelFiles('base', 'base.en'),
  },
  small: {
    id: 'small',
    label: 'Small（最准）',
    description: '英文 int8 模型，识别更准但下载与推理明显更慢。',
    approxSizeMb: 376,
    prefix: 'small.en',
    files: modelFiles('small', 'small.en'),
  },
}

export function isAsrModelId(value: unknown): value is AsrModelId {
  return typeof value === 'string' && (ASR_MODEL_IDS as readonly string[]).includes(value)
}

export function asrModelModelName(id: AsrModelId): string {
  return ASR_MODELS[id].prefix
}
