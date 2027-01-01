import { mkdirSync, mkdtempSync, rmSync, truncateSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { gzipSync } from 'node:zlib'
import { afterEach, describe, expect, it, vi } from 'vitest'

vi.mock('electron', () => ({
  app: { isPackaged: false, getAppPath: () => process.cwd() },
  safeStorage: {
    isEncryptionAvailable: () => true,
    encryptString: (plain: string) => Buffer.from(`enc:${plain}`, 'utf8'),
    decryptString: (buf: Buffer) => buf.toString('utf8').replace(/^enc:/, ''),
  },
}))
vi.mock('../../src/main/windows/window-manager', () => ({}))

import { AppError } from '../../src/shared/errors'
import { extractTarBuffer, extractTarGz } from '../../src/main/services/podcast/asr-archive'
import {
  installAsrModel,
  isAsrModelInstalled,
  isAsrRuntimeReady,
  listAsrStatus,
} from '../../src/main/services/podcast/asr-assets'
import { runAsrSidecar } from '../../src/main/services/podcast/asr-runner'
import { selectAsrModel } from '../../src/main/services/podcast/asr-service'
import { ensureDirs, type AppPaths } from '../../src/main/services/paths'
import { getSettings, initSettings } from '../../src/main/services/settings-service'
import { encodeWavPcm16, parseAsrWav, parseWav } from '../../src/shared/podcast/asr-audio'
import {
  ASR_MODELS,
  ASR_MODEL_IDS,
  ASR_RUNTIME_NODE,
  ASR_RUNTIME_PACKAGES,
} from '../../src/shared/podcast/asr-models'
import type { AsrModelId } from '../../src/shared/podcast/types'
import { AsrSidecarMessageSchema } from '../../src/shared/podcast/schemas'

interface TarEntry {
  name: string
  content?: Buffer | string
  type?: '0' | '5'
}

function octal(value: number, width: number): string {
  return `${Math.max(0, value)
    .toString(8)
    .padStart(width - 1, '0')}\0`
}

function makeTar(entries: TarEntry[]): Buffer {
  const blocks: Buffer[] = []
  for (const entry of entries) {
    const data = Buffer.isBuffer(entry.content)
      ? entry.content
      : Buffer.from(entry.content ?? '', 'utf8')
    const header = Buffer.alloc(512)
    header.write(entry.name, 0, 100, 'utf8')
    header.write(octal(0o644, 8), 100, 8, 'ascii')
    header.write(octal(0, 8), 108, 8, 'ascii')
    header.write(octal(0, 8), 116, 8, 'ascii')
    header.write(octal(data.length, 12), 124, 12, 'ascii')
    header.write(octal(0, 12), 136, 12, 'ascii')
    header.fill(0x20, 148, 156)
    header.write(entry.type ?? '0', 156, 1, 'ascii')
    header.write('ustar\0', 257, 6, 'ascii')
    header.write('00', 263, 2, 'ascii')
    blocks.push(header, data, Buffer.alloc((512 - (data.length % 512)) % 512))
  }
  blocks.push(Buffer.alloc(1024))
  return Buffer.concat(blocks)
}

let tempRoot = ''

function createRuntimeFiles(paths: AppPaths): void {
  const runtime = join(paths.asr, 'runtime')
  const nodeFile = join(runtime, 'node.exe')
  const nodePkg = join(runtime, 'node_modules', 'sherpa-onnx-node')
  const winPkg = join(runtime, 'node_modules', 'sherpa-onnx-win-x64')
  mkdirSync(nodePkg, { recursive: true })
  mkdirSync(winPkg, { recursive: true })
  writeFileSync(nodeFile, '')
  truncateSync(nodeFile, ASR_RUNTIME_NODE.sizeBytes)
  writeFileSync(join(nodePkg, 'sherpa-onnx.js'), '')
  writeFileSync(join(winPkg, 'index.js'), '')
  writeFileSync(join(winPkg, 'sherpa-onnx.node'), '')
}

function createModelFiles(paths: AppPaths, id: AsrModelId): void {
  const dir = join(paths.asr, 'models', id)
  mkdirSync(dir, { recursive: true })
  for (const file of ASR_MODELS[id].files) {
    const target = join(dir, file.name)
    writeFileSync(target, '')
    truncateSync(target, file.sizeBytes)
  }
}

afterEach(() => {
  if (tempRoot !== '') {
    rmSync(tempRoot, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 })
    tempRoot = ''
  }
})

describe('本机 ASR 资产清单', () => {
  it('固定 Node 22、sherpa 包与三档英文模型的版本、大小和 SHA-256', () => {
    expect(ASR_MODEL_IDS).toEqual(['tiny', 'base', 'small'])
    expect(ASR_RUNTIME_NODE.urls[0]).toContain('npmmirror')
    expect(ASR_RUNTIME_NODE.sha256).toMatch(/^[a-f0-9]{64}$/)
    expect(ASR_RUNTIME_PACKAGES).toHaveLength(2)
    expect(ASR_RUNTIME_PACKAGES.map((item) => item.packageName)).toEqual([
      'sherpa-onnx-node',
      'sherpa-onnx-win-x64',
    ])
    for (const id of ASR_MODEL_IDS) {
      const model = ASR_MODELS[id]
      expect(model.files).toHaveLength(3)
      expect(model.files[0]?.urls[0]).toContain('hf-mirror.com')
      expect(model.files[0]?.urls[1]).toContain('huggingface.co')
      for (const file of model.files) {
        expect(file.sha256).toMatch(/^[a-f0-9]{64}$/)
        expect(file.sizeBytes).toBeGreaterThan(0)
      }
      const totalMb = model.files.reduce((sum, file) => sum + file.sizeBytes, 0) / 1_000_000
      expect(Math.round(totalMb)).toBe(model.approxSizeMb)
    }
  })

  it('按精确文件大小识别已安装状态，未安装时 ready=false', () => {
    tempRoot = mkdtempSync(join(tmpdir(), 'catchword-asr-status-'))
    const paths = ensureDirs(tempRoot)
    expect(listAsrStatus('').ready).toBe(false)

    createRuntimeFiles(paths)
    createModelFiles(paths, 'tiny')

    const status = listAsrStatus('tiny', new Set(['base']))
    expect(status.ready).toBe(true)
    expect(status.runtimeBytes).toBeGreaterThanOrEqual(ASR_RUNTIME_NODE.sizeBytes)
    expect(status.models.find((item) => item.id === 'tiny')).toMatchObject({
      installed: true,
      active: true,
      downloading: false,
    })
    expect(status.models.find((item) => item.id === 'base')).toMatchObject({
      installed: false,
      downloading: true,
    })
    // 配置里残留的模型名指向未安装模型时，不能显示为「使用中」
    const stale = listAsrStatus('small')
    expect(stale.models.find((item) => item.id === 'small')).toMatchObject({
      installed: false,
      active: false,
    })
    expect(stale.models.find((item) => item.id === 'tiny')?.active).toBe(false)
  })

  it('asrSelect 只切换到已安装模型，未下载时报 E_PODCAST_ASR 且保持原模型', () => {
    tempRoot = mkdtempSync(join(tmpdir(), 'catchword-asr-select-'))
    const paths = ensureDirs(tempRoot)
    initSettings(tempRoot)
    createRuntimeFiles(paths)
    createModelFiles(paths, 'tiny')

    const selected = selectAsrModel('tiny')
    expect(selected.models.find((item) => item.id === 'tiny')).toMatchObject({
      installed: true,
      active: true,
    })
    expect(getSettings().podcast.asrModel).toBe('tiny')

    let error: unknown = null
    try {
      selectAsrModel('base')
    } catch (err) {
      error = err
    }
    expect(error).toBeInstanceOf(AppError)
    expect((error as AppError).code).toBe('E_PODCAST_ASR')
    expect(getSettings().podcast.asrModel).toBe('tiny')
  })
})

describe('本机 ASR WAV 编码与校验', () => {
  it('Float32 → 16k 单声道 16bit WAV → 解析 roundtrip', () => {
    const samples = new Float32Array([-1, -0.5, 0, 0.5, 1])
    const wav = encodeWavPcm16(samples, 16_000)
    expect(wav.byteLength).toBe(44 + samples.length * 2)
    const info = parseAsrWav(wav)
    expect(info).toMatchObject({
      audioFormat: 1,
      channels: 1,
      sampleRate: 16_000,
      bitsPerSample: 16,
      dataSize: 10,
    })
    expect(info?.durationSec).toBeCloseTo(5 / 16_000)
    const view = new DataView(wav.buffer, wav.byteOffset, wav.byteLength)
    expect(view.getInt16(44, true)).toBe(-32768)
    expect(view.getInt16(52, true)).toBe(32767)
  })

  it('拒绝非 16k / 非 16bit / 非 WAV 数据', () => {
    const wav = encodeWavPcm16(new Float32Array([0, 0.25]), 16_000)
    const wrongRate = new Uint8Array(wav)
    new DataView(wrongRate.buffer).setUint32(24, 44_100, true)
    expect(parseWav(wrongRate)?.sampleRate).toBe(44_100)
    expect(parseAsrWav(wrongRate)).toBeNull()
    expect(parseAsrWav(new Uint8Array([1, 2, 3]))).toBeNull()
  })
})

describe('sidecar tar 安全解压', () => {
  it('解压 npm package/ 顶层并保留嵌套文件', () => {
    tempRoot = mkdtempSync(join(tmpdir(), 'catchword-asr-tar-'))
    const archive = makeTar([
      { name: 'package/', type: '5' },
      { name: 'package/index.js', content: 'module.exports = 1\n' },
      { name: 'package/nested/data.bin', content: Buffer.from([0, 1, 2, 3]) },
    ])
    const dest = join(tempRoot, 'extract')
    expect(extractTarBuffer(archive, dest)).toBe(2)
    expect(extractTarGz(joinFromBuffer(archive), dest)).toBe(2)
  })

  it('拒绝绝对路径、盘符与 .. 路径', () => {
    tempRoot = mkdtempSync(join(tmpdir(), 'catchword-asr-tar-bad-'))
    for (const name of ['/evil.txt', '../evil.txt', 'C:/evil.txt', 'package/../../evil.txt']) {
      expect(() => extractTarBuffer(makeTar([{ name, content: 'x' }]), tempRoot)).toThrow()
    }
  })
})

describe('sidecar JSON 行协议', () => {
  it('校验 ready / progress / result / error', () => {
    expect(AsrSidecarMessageSchema.safeParse({ type: 'ready', version: '2.0.4' }).success).toBe(
      true,
    )
    expect(AsrSidecarMessageSchema.safeParse({ type: 'progress', done: 2, total: 5 }).success).toBe(
      true,
    )
    expect(
      AsrSidecarMessageSchema.safeParse({
        type: 'result',
        cues: [{ startMs: 0, endMs: 1200, text: 'hello' }],
      }).success,
    ).toBe(true)
    expect(
      AsrSidecarMessageSchema.safeParse({ type: 'error', code: 'E_MODEL', message: 'bad' }).success,
    ).toBe(true)
    expect(AsrSidecarMessageSchema.safeParse({ type: 'progress', done: 6, total: 5 }).success).toBe(
      false,
    )
    expect(
      AsrSidecarMessageSchema.safeParse({
        type: 'result',
        cues: [{ startMs: -1, endMs: 1, text: '' }],
      }).success,
    ).toBe(false)
  })
})

describe.skipIf(process.env.CATCHWORD_ASR_INTEGRATION !== '1')(
  '真实下载与 Node 22 sidecar 集成',
  () => {
    it(
      '下载并校验 tiny 模型后，用 sidecar 识别本地 WAV',
      async () => {
        tempRoot = mkdtempSync(join(tmpdir(), 'catchword-asr-real-'))
        const paths = ensureDirs(tempRoot)
        await installAsrModel('tiny')
        expect(isAsrRuntimeReady()).toBe(true)
        expect(isAsrModelInstalled('tiny')).toBe(true)

        const samples = new Float32Array(16_000 * 2)
        for (let index = 0; index < samples.length; index++) {
          samples[index] = Math.sin((2 * Math.PI * 440 * index) / 16_000) * 0.2
        }
        const wavPath = join(paths.tmp, 'integration.wav')
        writeFileSync(wavPath, encodeWavPcm16(samples, 16_000))
        const progress: number[] = []
        const cues = await runAsrSidecar({
          episodeId: 'integration',
          wavPath,
          model: 'tiny',
          sidecarPath: join(process.cwd(), 'native', 'asr-sidecar', 'main.js'),
          onProgress: (item) => progress.push(item.done),
        })
        expect(progress.at(-1)).toBeGreaterThan(0)
        expect(cues.length).toBeGreaterThan(0)
      },
      10 * 60_000,
    )
  },
)

function joinFromBuffer(archive: Buffer): string {
  const file = join(tempRoot, 'fixture.tgz')
  writeFileSync(file, gzipSync(archive))
  return file
}
