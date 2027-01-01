import { spawn } from 'node:child_process'
import type { ChildProcessWithoutNullStreams } from 'node:child_process'
import { AppError } from '../../../shared/errors'
import { ASR_MODELS, asrModelModelName } from '../../../shared/podcast/asr-models'
import { AsrSidecarMessageSchema } from '../../../shared/podcast/schemas'
import type { AsrModelId, AsrProgress, Cue } from '../../../shared/podcast/types'
import { log } from '../logger'
import { asrModelsDir, asrRuntimeDir, asrRuntimeNode } from './asr-assets'

const READY_TIMEOUT_MS = 30_000
/** 单块 25s 音频允许的最长处理时间（无进度即视为卡死）；不设总时长上限，长音频可后台持续识别 */
const CHUNK_STALL_TIMEOUT_MS = 3 * 60_000
const MAX_STDOUT_BUFFER = 4 * 1024 * 1024

interface ActiveJob {
  cancel: () => void
}

interface RunSidecarOptions {
  episodeId: string
  wavPath: string
  model: AsrModelId
  sidecarPath: string
  onProgress: (progress: AsrProgress) => void
}

const activeJobs = new Map<string, ActiveJob>()

function killChild(child: ChildProcessWithoutNullStreams): void {
  if (child.exitCode === null && !child.killed) {
    try {
      child.kill()
    } catch {
      // 已退出
    }
  }
}

/** 启动一次独立 Node 22 sidecar 任务；stdout 每行消息都经过 zod 校验 */
export async function runAsrSidecar(options: RunSidecarOptions): Promise<Cue[]> {
  if (activeJobs.has(options.episodeId)) {
    throw new AppError('E_PODCAST_ASR', '这一集已有一个本机识别任务正在进行')
  }
  const model = ASR_MODELS[options.model]
  if (!model) throw new AppError('E_VALIDATION', '本机 ASR 模型无效')

  const startedAt = Date.now()
  const child = spawn(asrRuntimeNode(), [options.sidecarPath], {
    stdio: ['pipe', 'pipe', 'pipe'],
    windowsHide: true,
    env: {
      ...process.env,
      CATCHWORD_ASR_RUNTIME: asrRuntimeDir(),
      CATCHWORD_ASR_MODELS: asrModelsDir(),
    },
  })
  child.stdout.setEncoding('utf8')
  child.stderr.setEncoding('utf8')
  let stdoutBuffer = ''
  let stderrBytes = 0
  let ready = false
  let sent = false
  let settled = false
  let stallTimeout: ReturnType<typeof setTimeout> | null = null
  let readyTimeout: ReturnType<typeof setTimeout> | null = null

  const clearTimers = (): void => {
    if (stallTimeout) clearTimeout(stallTimeout)
    if (readyTimeout) clearTimeout(readyTimeout)
    stallTimeout = null
    readyTimeout = null
  }

  child.stderr.on('data', (chunk: string) => {
    stderrBytes += Buffer.byteLength(chunk)
  })
  child.stdin.on('error', () => undefined)

  return await new Promise<Cue[]>((resolve, reject) => {
    const cleanup = (): void => {
      clearTimers()
      activeJobs.delete(options.episodeId)
    }
    const fail = (error: AppError): void => {
      if (settled) return
      settled = true
      cleanup()
      killChild(child)
      reject(error)
    }
    const finish = (cues: Cue[]): void => {
      if (settled) return
      settled = true
      cleanup()
      try {
        child.stdin.write(`${JSON.stringify({ cmd: 'exit' })}\n`)
      } catch {
        // 已退出
      }
      let completed = false
      const complete = (): void => {
        if (completed) return
        completed = true
        clearTimeout(forceTimer)
        log.info('asr sidecar finished', {
          episodeId: options.episodeId,
          model: asrModelModelName(options.model),
          cues: cues.length,
          elapsedMs: Date.now() - startedAt,
        })
        resolve(cues)
      }
      const forceTimer = setTimeout(() => {
        killChild(child)
        complete()
      }, 1500)
      child.once('exit', complete)
      child.once('error', complete)
    }
    const resetStallTimer = (): void => {
      if (stallTimeout) clearTimeout(stallTimeout)
      stallTimeout = setTimeout(() => {
        fail(
          new AppError(
            'E_PODCAST_ASR',
            '本机识别长时间没有进展，已停止（可换更小模型或稍后重试）',
          ),
        )
      }, CHUNK_STALL_TIMEOUT_MS)
    }
    const sendTranscribe = (): void => {
      if (sent) return
      sent = true
      child.stdin.write(
        `${JSON.stringify({
          cmd: 'transcribe',
          wavPath: options.wavPath,
          model: options.model,
          language: 'en',
        })}\n`,
      )
    }
    const handleLine = (line: string): void => {
      const trimmed = line.trim()
      if (trimmed === '') return
      let raw: unknown
      try {
        raw = JSON.parse(trimmed)
      } catch {
        fail(new AppError('E_PODCAST_ASR', '本机 ASR 返回了无法解析的数据'))
        return
      }
      const parsed = AsrSidecarMessageSchema.safeParse(raw)
      if (!parsed.success) {
        fail(new AppError('E_PODCAST_ASR', '本机 ASR 返回了不符合约定的数据'))
        return
      }
      const message = parsed.data
      if (message.type === 'ready') {
        ready = true
        if (readyTimeout) clearTimeout(readyTimeout)
        readyTimeout = null
        log.info('asr sidecar ready', { version: message.version })
        sendTranscribe()
        // 不设总时长上限：每完成一块就重置「卡死」计时，长音频（1 小时+）可后台持续跑
        resetStallTimer()
        return
      }
      if (!ready || !sent) {
        fail(new AppError('E_PODCAST_ASR', '本机 ASR 尚未就绪'))
        return
      }
      if (message.type === 'progress') {
        resetStallTimer()
        options.onProgress({
          episodeId: options.episodeId,
          done: message.done,
          total: message.total,
        })
      } else if (message.type === 'result') {
        finish(message.cues)
      } else {
        fail(new AppError('E_PODCAST_ASR', message.message || '本机语音识别失败，请重试'))
      }
    }

    activeJobs.set(options.episodeId, {
      cancel: () => fail(new AppError('E_PODCAST_ASR', '已取消本机识别')),
    })
    readyTimeout = setTimeout(() => {
      fail(new AppError('E_PODCAST_ASR', '本机 ASR 运行时启动超时，请重新安装运行时'))
    }, READY_TIMEOUT_MS)

    child.stdout.on('data', (chunk: string) => {
      stdoutBuffer += chunk
      if (stdoutBuffer.length > MAX_STDOUT_BUFFER) {
        fail(new AppError('E_PODCAST_ASR', '本机 ASR 输出过大'))
        return
      }
      for (;;) {
        const newline = stdoutBuffer.indexOf('\n')
        if (newline < 0) break
        const line = stdoutBuffer.slice(0, newline)
        stdoutBuffer = stdoutBuffer.slice(newline + 1)
        handleLine(line)
        if (settled) break
      }
    })
    child.on('error', () => {
      fail(new AppError('E_PODCAST_ASR', '无法启动本机 ASR 运行时，请重新安装运行时'))
    })
    child.on('exit', (code) => {
      if (settled) return
      log.warn('asr sidecar exited unexpectedly', {
        episodeId: options.episodeId,
        code: code ?? -1,
        stderrBytes,
      })
      fail(new AppError('E_PODCAST_ASR', '本机 ASR 异常退出，请重试'))
    })
  })
}

export function cancelAsrRun(episodeId: string): boolean {
  const job = activeJobs.get(episodeId)
  if (!job) return false
  job.cancel()
  return true
}

export function cancelAllAsrRuns(): void {
  for (const job of [...activeJobs.values()]) job.cancel()
}
