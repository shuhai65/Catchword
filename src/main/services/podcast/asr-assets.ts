import { createHash } from 'node:crypto'
import {
  createReadStream,
  createWriteStream,
  existsSync,
  mkdirSync,
  readdirSync,
  renameSync,
  rmSync,
  statSync,
} from 'node:fs'
import { dirname, join } from 'node:path'
import { AppError } from '../../../shared/errors'
import {
  ASR_MODELS,
  ASR_MODEL_IDS,
  ASR_RUNTIME_NODE,
  ASR_RUNTIME_PACKAGES,
  type AsrDownloadAsset,
} from '../../../shared/podcast/asr-models'
import type { AsrModelId, AsrStatus } from '../../../shared/podcast/types'
import { httpFetch } from '../http'
import { log } from '../logger'
import { getPaths } from '../paths'
import { extractTarGz } from './asr-archive'

const DOWNLOAD_TIMEOUT_MS = 20 * 60_000
const USER_AGENT = 'Catchword/0.1 (local ASR)'

/** 本机 ASR 下载进度（不含 model 字段，由 asr-service 补全后广播） */
export interface AsrAssetProgress {
  phase: 'runtime' | 'model'
  asset: string
  receivedBytes: number
  totalBytes: number
  percent: number
}

export type AsrAssetProgressHandler = (progress: AsrAssetProgress) => void

export interface ProgressReporter {
  run<T>(
    phase: AsrAssetProgress['phase'],
    asset: string,
    sizeBytes: number,
    task: (onBytes: (received: number) => void) => Promise<T>,
  ): Promise<T>
}

/** 把本次任务所有待下载文件（运行时 + 模型）的总字节数折算成单一百分比 */
function createReporter(totalBytes: number, onProgress?: AsrAssetProgressHandler): ProgressReporter {
  let completedBytes = 0
  return {
    async run(phase, asset, sizeBytes, task) {
      const emit = (received: number): void => {
        if (!onProgress || totalBytes <= 0) return
        const clamped = Math.min(Math.max(0, received), sizeBytes)
        const percent = Math.min(99, Math.floor(((completedBytes + clamped) / totalBytes) * 100))
        onProgress({
          phase,
          asset,
          receivedBytes: completedBytes + clamped,
          totalBytes,
          percent,
        })
      }
      emit(0)
      const result = await task(emit)
      completedBytes += sizeBytes
      return result
    },
  }
}

function asrRoot(): string {
  return getPaths().asr
}

export function asrRuntimeDir(): string {
  return join(asrRoot(), 'runtime')
}

export function asrRuntimeNode(): string {
  return join(asrRuntimeDir(), 'node.exe')
}

export function asrModelsDir(): string {
  return join(asrRoot(), 'models')
}

export function asrModelDir(id: AsrModelId): string {
  return join(asrModelsDir(), id)
}

function matchesAsset(file: string, asset: AsrDownloadAsset): boolean {
  try {
    return existsSync(file) && statSync(file).isFile() && statSync(file).size === asset.sizeBytes
  } catch {
    return false
  }
}

function packageInstalled(packageName: string): boolean {
  const base = join(asrRuntimeDir(), 'node_modules', packageName)
  if (packageName === 'sherpa-onnx-node') return existsSync(join(base, 'sherpa-onnx.js'))
  if (packageName === 'sherpa-onnx-win-x64') {
    return existsSync(join(base, 'index.js')) && existsSync(join(base, 'sherpa-onnx.node'))
  }
  return false
}

export function isAsrRuntimeReady(): boolean {
  return (
    matchesAsset(asrRuntimeNode(), ASR_RUNTIME_NODE) &&
    ASR_RUNTIME_PACKAGES.every((item) => packageInstalled(item.packageName))
  )
}

export function isAsrModelInstalled(id: AsrModelId): boolean {
  const dir = asrModelDir(id)
  return ASR_MODELS[id].files.every((file) => matchesAsset(join(dir, file.name), file))
}

function directoryBytes(dir: string): number {
  if (!existsSync(dir)) return 0
  let total = 0
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const file = join(dir, entry.name)
    try {
      if (entry.isDirectory()) total += directoryBytes(file)
      else if (entry.isFile()) total += statSync(file).size
    } catch {
      // 单文件统计失败不影响其余状态
    }
  }
  return total
}

export function asrRuntimeBytes(): number {
  return isAsrRuntimeReady() ? directoryBytes(asrRuntimeDir()) : 0
}

export function asrModelBytes(id: AsrModelId): number {
  return isAsrModelInstalled(id) ? directoryBytes(asrModelDir(id)) : 0
}

export function listAsrStatus(
  activeModel: string,
  downloading: ReadonlySet<string> = new Set(),
): AsrStatus {
  return {
    ready: isAsrRuntimeReady(),
    runtimeBytes: asrRuntimeBytes(),
    models: ASR_MODEL_IDS.map((id) => {
      const definition = ASR_MODELS[id]
      const installed = isAsrModelInstalled(id)
      return {
        id,
        label: definition.label,
        description: definition.description,
        approxSizeMb: definition.approxSizeMb,
        installed,
        // 只有模型真正安装完整才算「使用中」，避免配置残留导致「使用中 + 未下载」矛盾状态
        active: activeModel === id && installed,
        downloading: downloading.has(id),
        sizeBytes: asrModelBytes(id),
      }
    }),
  }
}

async function sha256File(file: string): Promise<string> {
  return await new Promise<string>((resolve, reject) => {
    const hash = createHash('sha256')
    const stream = createReadStream(file)
    stream.on('data', (chunk) => hash.update(chunk))
    stream.on('error', reject)
    stream.on('end', () => resolve(hash.digest('hex')))
  })
}

async function fetchToFile(
  url: string,
  target: string,
  onBytes?: (received: number) => void,
): Promise<void> {
  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), DOWNLOAD_TIMEOUT_MS)
  let response: Response
  try {
    response = await httpFetch(url, {
      signal: controller.signal,
      redirect: 'follow',
      headers: { 'User-Agent': USER_AGENT },
    })
  } catch (err) {
    clearTimeout(timer)
    if (controller.signal.aborted) {
      throw new AppError('E_PODCAST_ASR', '本机 ASR 组件下载超时，请检查网络后重试')
    }
    throw new AppError('E_PODCAST_ASR', `本机 ASR 组件下载失败：${String(err).slice(0, 120)}`)
  }
  try {
    if (!response.ok) {
      throw new AppError('E_PODCAST_ASR', `本机 ASR 组件下载失败（HTTP ${response.status}）`)
    }
    const out = createWriteStream(target)
    try {
      if (response.body) {
        const reader = response.body.getReader()
        let received = 0
        for (;;) {
          const { done, value } = await reader.read()
          if (done) break
          if (value) {
            received += value.byteLength
            onBytes?.(received)
            if (!out.write(value)) {
              await new Promise<void>((resolve) => out.once('drain', () => resolve()))
            }
          }
        }
      } else {
        const buffer = Buffer.from(await response.arrayBuffer())
        onBytes?.(buffer.byteLength)
        out.write(buffer)
      }
      await new Promise<void>((resolve, reject) => {
        out.end(() => resolve())
        out.on('error', reject)
      })
    } catch (err) {
      out.destroy()
      throw err
    }
  } finally {
    clearTimeout(timer)
  }
}

async function downloadAsset(
  asset: AsrDownloadAsset,
  target: string,
  onBytes?: (received: number) => void,
): Promise<void> {
  mkdirSync(dirname(target), { recursive: true })
  const part = `${target}.part`
  let lastError: unknown = null
  for (const url of asset.urls) {
    rmSync(part, { force: true })
    try {
      await fetchToFile(url, part, onBytes)
      const size = statSync(part).size
      const hash = await sha256File(part)
      if (size !== asset.sizeBytes || hash.toLowerCase() !== asset.sha256.toLowerCase()) {
        throw new Error(`sha256/size mismatch (${size} bytes, ${hash.slice(0, 12)})`)
      }
      rmSync(target, { force: true })
      renameSync(part, target)
      return
    } catch (err) {
      lastError = err
      rmSync(part, { force: true })
      log.warn('asr asset source failed', { name: asset.name, url, err: String(err).slice(0, 160) })
    }
  }
  log.warn('asr asset download failed', { name: asset.name, err: String(lastError).slice(0, 160) })
  throw new AppError('E_PODCAST_ASR', `下载 ${asset.name} 失败（校验未通过或网络异常），请重试`)
}

function runtimePendingAssets(): AsrDownloadAsset[] {
  const pending: AsrDownloadAsset[] = []
  if (!matchesAsset(asrRuntimeNode(), ASR_RUNTIME_NODE)) pending.push(ASR_RUNTIME_NODE)
  for (const pkg of ASR_RUNTIME_PACKAGES) {
    if (!packageInstalled(pkg.packageName)) pending.push(pkg)
  }
  return pending
}

async function installRuntime(reporter: ProgressReporter): Promise<void> {
  if (isAsrRuntimeReady()) return
  const runtime = asrRuntimeDir()
  mkdirSync(join(runtime, 'node_modules'), { recursive: true })
  const node = asrRuntimeNode()
  if (!matchesAsset(node, ASR_RUNTIME_NODE)) {
    await reporter.run('runtime', ASR_RUNTIME_NODE.name, ASR_RUNTIME_NODE.sizeBytes, (report) =>
      downloadAsset(ASR_RUNTIME_NODE, node, report),
    )
  }

  for (const pkg of ASR_RUNTIME_PACKAGES) {
    if (packageInstalled(pkg.packageName)) continue
    const archive = join(getPaths().tmp, `asr-${pkg.packageName}.tgz`)
    const target = join(runtime, 'node_modules', pkg.packageName)
    try {
      await reporter.run('runtime', pkg.name, pkg.sizeBytes, (report) =>
        downloadAsset(pkg, archive, report),
      )
      rmSync(target, { recursive: true, force: true })
      const files = extractTarGz(archive, target, 'package')
      if (files === 0 || !packageInstalled(pkg.packageName)) {
        throw new Error('archive did not produce expected package files')
      }
    } catch (err) {
      rmSync(target, { recursive: true, force: true })
      if (err instanceof AppError) throw err
      throw new AppError('E_PODCAST_ASR', `安装 ${pkg.packageName} 失败，请重试`)
    } finally {
      rmSync(archive, { force: true })
    }
  }
  if (!isAsrRuntimeReady()) throw new AppError('E_PODCAST_ASR', '本机 ASR 运行时安装不完整，请重试')
  log.info('asr runtime installed', { bytes: asrRuntimeBytes() })
}

let runtimeInstall: Promise<void> | null = null

export async function ensureAsrRuntime(reporter?: ProgressReporter): Promise<void> {
  if (isAsrRuntimeReady()) return
  if (!runtimeInstall) {
    runtimeInstall = installRuntime(reporter ?? createReporter(0)).finally(() => {
      runtimeInstall = null
    })
  }
  await runtimeInstall
}

export async function installAsrModel(
  id: AsrModelId,
  onProgress?: AsrAssetProgressHandler,
): Promise<void> {
  const modelFiles = ASR_MODELS[id].files
  const pendingModelFiles = modelFiles.filter(
    (file) => !matchesAsset(join(asrModelDir(id), file.name), file),
  )
  const pendingRuntime = isAsrRuntimeReady() ? [] : runtimePendingAssets()
  const totalBytes =
    pendingRuntime.reduce((sum, item) => sum + item.sizeBytes, 0) +
    pendingModelFiles.reduce((sum, item) => sum + item.sizeBytes, 0)
  const reporter = createReporter(totalBytes, onProgress)

  await ensureAsrRuntime(reporter)
  const dir = asrModelDir(id)
  mkdirSync(dir, { recursive: true })
  for (const file of modelFiles) {
    const target = join(dir, file.name)
    if (!matchesAsset(target, file)) {
      await reporter.run('model', file.name, file.sizeBytes, (report) =>
        downloadAsset(file, target, report),
      )
    }
  }
  if (!isAsrModelInstalled(id))
    throw new AppError('E_PODCAST_ASR', '本机 ASR 模型安装不完整，请重试')
  log.info('asr model installed', { model: id, bytes: asrModelBytes(id) })
}

export function removeAsrModelFiles(id: AsrModelId): void {
  try {
    rmSync(asrModelDir(id), { recursive: true, force: true, maxRetries: 10, retryDelay: 150 })
    if (!ASR_MODEL_IDS.some((item) => isAsrModelInstalled(item))) {
      rmSync(asrRuntimeDir(), { recursive: true, force: true, maxRetries: 10, retryDelay: 150 })
    }
  } catch {
    throw new AppError('E_PODCAST_ASR', '模型或运行时正在使用，关闭后再删除')
  }
}
