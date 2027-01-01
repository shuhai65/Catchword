import { execFile } from 'node:child_process'
import { readFileSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { app, nativeImage } from 'electron'
import { AppError } from '../../shared/errors'
import {
  averageConfidence,
  evaluateOcrLines,
  isLowConfidence,
  isPoorOcr,
  medianLineHeight,
  needsOcrRetry,
  ocrScore,
  smallTextScale,
} from '../../shared/ocr-quality'
import type { OcrEngine, OcrLine } from '../../shared/types'
import { enhanceForOcr } from './image-enhance'
import type { OcrPolarity } from './image-enhance'
import { getPaths } from './paths'
import { log } from './logger'
import { getSettings } from './settings-service'
import { recognizeWithPpocr } from './ppocr-engine'

const OCR_TIMEOUT_MS = 8000
/** 选区整体高度小于该值视为小字选区（触发增强 / PP-OCR 择优） */
const SMALL_SELECTION_HEIGHT = 50
/** 单行高中位数小于该值视为小字（auto 模式追加 PP-OCR 候选） */
const SMALL_LINE_HEIGHT = 14

let cachedLangs: string[] = []

export function getOcrLangs(): string[] {
  return [...cachedLangs]
}

/** 打包后脚本在 resources/ocr-helper/，开发时在项目 native/ocr-helper/（见 electron-builder.yml extraResources） */
function helperScriptPath(): string {
  return app.isPackaged
    ? join(process.resourcesPath, 'ocr-helper', 'ocr-helper.ps1')
    : join(app.getAppPath(), 'native', 'ocr-helper', 'ocr-helper.ps1')
}

interface HelperJson {
  ok: boolean
  lines?: OcrLine[]
  image?: { width: number; height: number }
  lang?: string
  languages?: string[]
  error?: { code?: string; message?: string; available?: string[] }
}

interface ExecOutcome {
  stdout: string
  stderr: string
  timedOut: boolean
}

function execHelper(extraArgs: string[]): Promise<ExecOutcome> {
  return new Promise((resolve) => {
    execFile(
      'powershell.exe',
      [
        '-NoProfile',
        '-NonInteractive',
        '-ExecutionPolicy',
        'Bypass',
        '-File',
        helperScriptPath(),
        ...extraArgs,
      ],
      {
        timeout: OCR_TIMEOUT_MS,
        windowsHide: true,
        maxBuffer: 16 * 1024 * 1024,
        encoding: 'utf8',
      },
      (error, stdout, stderr) => {
        if (error) {
          const err = error as NodeJS.ErrnoException & { killed?: boolean }
          const timedOut = err.killed === true || err.code === 'ETIMEDOUT'
          resolve({ stdout: stdout ?? '', stderr: stderr ?? '', timedOut })
        } else {
          resolve({ stdout, stderr, timedOut: false })
        }
      },
    )
  })
}

function parseJson(stdout: string): HelperJson | null {
  const lines = stdout
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter((line) => line.startsWith('{'))
  const last = lines[lines.length - 1]
  if (!last) return null
  try {
    return JSON.parse(last) as HelperJson
  } catch {
    return null
  }
}

async function runHelper(args: string[]): Promise<HelperJson> {
  const outcome = await execHelper(args)
  if (outcome.timedOut) throw new AppError('E_OCR_TIMEOUT')
  const json = parseJson(outcome.stdout)
  if (!json) {
    log.warn('ocr helper returned non-json', {
      stdoutLength: outcome.stdout.length,
      stderrLength: outcome.stderr.length,
    })
    throw new AppError('E_OCR_FAILED')
  }
  if (!json.ok) {
    const code = json.error?.code
    if (code === 'LANG_NOT_AVAILABLE') {
      cachedLangs = json.error?.available ?? cachedLangs
      throw new AppError('E_OCR_LANG_MISSING')
    }
    log.warn('ocr helper failed', { code: code ?? 'unknown', messageLength: json.error?.message?.length ?? 0 })
    throw new AppError('E_OCR_FAILED')
  }
  return json
}

/** 启动时调用：缓存系统可用的 OCR 语言（app:info.ocrLangs） */
export async function refreshOcrLangs(): Promise<string[]> {
  try {
    const json = await runHelper(['-ListLangs'])
    cachedLangs = json.languages ?? []
  } catch (err) {
    log.warn('ocr list-langs failed', { err: String(err) })
    cachedLangs = []
  }
  return getOcrLangs()
}

interface RecognizeResult {
  lines: OcrLine[]
  width: number
  height: number
  lang: string
  warnings: string[]
}

async function recognizeOnce(imagePath: string, lang: string): Promise<RecognizeResult> {
  const json = await runHelper(['-ImagePath', imagePath, '-Lang', lang])
  return {
    lines: json.lines ?? [],
    width: json.image?.width ?? 0,
    height: json.image?.height ?? 0,
    lang: json.lang ?? lang,
    warnings: [],
  }
}

type Variant = 'original' | 'enhanced' | 'upscaled' | 'ppocr' | 'ppocr-upscaled'

interface Candidate {
  res: RecognizeResult
  variant: Variant
}

/**
 * a 是否严格优于 b：
 * 净得分（有效词 − 2×乱码词）高优先；打平看乱码率低；再打平看平均置信度高；仍打平保留先出现的
 */
function betterThan(a: OcrLine[], b: OcrLine[]): boolean {
  const scoreA = ocrScore(a)
  const scoreB = ocrScore(b)
  if (scoreA > scoreB + 1e-9) return true
  if (scoreA < scoreB - 1e-9) return false
  const ratioA = evaluateOcrLines(a).ratio
  const ratioB = evaluateOcrLines(b).ratio
  if (ratioA < ratioB - 1e-9) return true
  if (ratioA > ratioB + 1e-9) return false
  const confA = averageConfidence(a)
  const confB = averageConfidence(b)
  return confA !== null && confB !== null && confA > confB + 1e-9
}

function pickBest(candidates: Candidate[]): Candidate {
  let best = candidates[0]
  for (const candidate of candidates.slice(1)) {
    if (betterThan(candidate.res.lines, best.res.lines)) best = candidate
  }
  return best
}

async function tryEnhanced(imagePath: string, polarity: OcrPolarity): Promise<RecognizeResult | null> {
  const tmpPath = join(getPaths().tmp, `ocr-enhanced-${polarity}-${Date.now()}.png`)
  try {
    writeFileSync(tmpPath, enhanceForOcr(readFileSync(imagePath), polarity))
    return await recognizeOnce(tmpPath, 'en')
  } catch (err) {
    log.warn('ocr enhance failed', { err: String(err) })
    return null
  } finally {
    try {
      rmSync(tmpPath, { force: true })
    } catch {
      // 清理失败忽略
    }
  }
}

/** 生成 scale 倍放大的临时图并交给指定识别函数处理，结束后清理临时文件（单边上限 8000px） */
async function withScaledImage<T>(
  imagePath: string,
  scale: number,
  run: (tmpPath: string) => Promise<T>,
): Promise<T | null> {
  const tmpPath = join(
    getPaths().tmp,
    `ocr-upscale-${scale}x-${Date.now()}-${Math.random().toString(36).slice(2, 8)}.png`,
  )
  try {
    const image = nativeImage.createFromPath(imagePath)
    const size = image.getSize()
    if (size.width === 0 || size.height === 0) return null
    const big = image.resize({
      width: Math.min(Math.round(size.width * scale), 8000),
      height: Math.min(Math.round(size.height * scale), 8000),
      quality: 'best',
    })
    writeFileSync(tmpPath, big.toPNG())
    return await run(tmpPath)
  } catch (err) {
    log.warn('ocr upscale failed', { err: String(err) })
    return null
  } finally {
    try {
      rmSync(tmpPath, { force: true })
    } catch {
      // 清理失败忽略
    }
  }
}

/** 重试放大倍数：小字程度优先（2x/3x），否则 2x */
function retryScaleFor(lines: OcrLine[]): number {
  const small = smallTextScale(lines)
  return small > 1 ? small : 2
}

/**
 * Windows 系统 OCR 管线：
 * 1) 先对原图跑系统英文 OCR
 * 2) 质量差（乱码率高 / 无有效词）或选区过矮 → 追加「局部对比度增强 + 二值化」变体再识别
 * 3) 仍差且（选区过矮或行高很小）→ 按小字程度放大 2x/3x 再试一次
 * 在候选里择优；采用增强 / 放大结果时写入 warnings
 */
async function recognizeSystem(imagePath: string, croppedHeight: number): Promise<RecognizeResult> {
  const candidates: Candidate[] = [{ res: await recognizeOnce(imagePath, 'en'), variant: 'original' }]
  let best = pickBest(candidates)

  if (isPoorOcr(best.res.lines) || croppedHeight < 60) {
    // 先按最常见的「浅色文字」增强；仍差再试「深色文字」极性
    const bright = await tryEnhanced(imagePath, 'bright')
    if (bright) {
      candidates.push({ res: bright, variant: 'enhanced' })
      best = pickBest(candidates)
    }
    if (isPoorOcr(best.res.lines)) {
      const dark = await tryEnhanced(imagePath, 'dark')
      if (dark) {
        candidates.push({ res: dark, variant: 'enhanced' })
        best = pickBest(candidates)
      }
    }
  }

  if (isPoorOcr(best.res.lines) && (croppedHeight < 60 || smallTextScale(best.res.lines) > 1)) {
    const scale = retryScaleFor(best.res.lines)
    const upscaled = await withScaledImage(imagePath, scale, (tmp) => recognizeOnce(tmp, 'en'))
    if (upscaled) {
      candidates.push({ res: upscaled, variant: 'upscaled' })
      best = pickBest(candidates)
    }
  }

  const warnings: string[] = []
  if (best.variant === 'enhanced') warnings.push('已增强对比度识别')
  if (best.variant === 'upscaled') warnings.push(`已自动放大 ${retryScaleFor(best.res.lines)} 倍重识别`)
  return { ...best.res, warnings }
}

/**
 * PP-OCR 端侧引擎管线（置信度驱动）：
 * 原图识别（带置信度）→ 乱码率高 / 平均置信度低（< 0.85）/ 低置信度行占比高（> 25%）时，
 * 按小字程度放大 2x/3x 重识别并择优（打平看置信度）
 */
async function recognizePpocr(imagePath: string): Promise<RecognizeResult> {
  const base: RecognizeResult = {
    lines: await recognizeWithPpocr(imagePath),
    width: 0,
    height: 0,
    lang: 'ppocr',
    warnings: [],
  }
  let best: Candidate = { res: base, variant: 'ppocr' }
  let retryScale = 2

  if (needsOcrRetry(base.lines)) {
    retryScale = retryScaleFor(base.lines)
    const upscaledLines = await withScaledImage(imagePath, retryScale, (tmp) => recognizeWithPpocr(tmp))
    if (upscaledLines) {
      const upscaled: RecognizeResult = {
        lines: upscaledLines,
        width: 0,
        height: 0,
        lang: 'ppocr',
        warnings: [],
      }
      const picked = pickBest([best, { res: upscaled, variant: 'ppocr-upscaled' }])
      if (picked.variant === 'ppocr-upscaled') best = picked
    }
  }

  const warnings: string[] = []
  if (best.variant === 'ppocr-upscaled') warnings.push(`已自动放大 ${retryScale} 倍重识别（PP-OCR）`)
  return { ...best.res, warnings }
}

/** 最终结果兜底提示：重试后置信度仍偏低（< 0.75）时提醒核对原文 */
function finalizeResult(res: RecognizeResult): RecognizeResult {
  if (isLowConfidence(res.lines) && !res.warnings.some((w) => w.includes('置信度偏低'))) {
    res.warnings.push('OCR 置信度偏低，建议核对原文后再翻译')
  }
  return res
}

/** auto 模式是否需要追加 PP-OCR 候选：系统结果差 / 小字选区（整体矮或行高很小） */
function shouldTryPpocr(systemLines: OcrLine[], croppedHeight: number): boolean {
  if (needsOcrRetry(systemLines)) return true
  if (croppedHeight < SMALL_SELECTION_HEIGHT) return true
  const lineHeight = medianLineHeight(systemLines)
  return lineHeight > 0 && lineHeight < SMALL_LINE_HEIGHT
}

/**
 * 识别一张 PNG（见 docs/04-contracts.md §5.3）：
 * - system：Windows 系统 OCR + 增强/放大兜底
 * - ppocr：PP-OCR 端侧引擎（带置信度）；低置信度放大重试，仍低置信度/不可用时回退系统 OCR 择优
 * - auto（默认）：先跑系统 OCR（快）；质量差或小字选区时再用 PP-OCR 重识别并按净得分/乱码率/置信度择优；
 *   最终置信度仍偏低时在 warnings 提示核对原文
 */
export async function recognizeImage(
  imagePath: string,
  croppedHeight: number,
  engine: OcrEngine = getSettings().ocrEngine,
): Promise<RecognizeResult> {
  if (engine === 'ppocr') {
    let ppocr: RecognizeResult
    try {
      ppocr = await recognizePpocr(imagePath)
    } catch (err) {
      log.warn('ppocr recognize failed, fallback to system', { err: String(err) })
      const fallback = await recognizeSystem(imagePath, croppedHeight)
      fallback.warnings.push('PP-OCR 引擎不可用，已回退系统 OCR')
      return finalizeResult(fallback)
    }
    // 置信度仍低 / 质量仍差：换系统 OCR 重试一次，谁更好用谁
    if (needsOcrRetry(ppocr.lines)) {
      try {
        const system = await recognizeSystem(imagePath, croppedHeight)
        if (betterThan(system.lines, ppocr.lines)) {
          system.warnings.push('PP-OCR 置信度偏低，已改用系统 OCR 结果')
          return finalizeResult(system)
        }
      } catch (err) {
        log.warn('system fallback failed, keep ppocr result', { err: String(err) })
      }
    }
    return finalizeResult(ppocr)
  }

  const system = await recognizeSystem(imagePath, croppedHeight)
  if (engine === 'system') return finalizeResult(system)

  if (!shouldTryPpocr(system.lines, croppedHeight)) return finalizeResult(system)

  try {
    const ppocr = await recognizePpocr(imagePath)
    if (betterThan(ppocr.lines, system.lines)) {
      ppocr.warnings.push('已用 PP-OCR 端侧引擎重新识别')
      return finalizeResult(ppocr)
    }
    return finalizeResult(system)
  } catch (err) {
    log.warn('ppocr recognize failed, keep system result', { err: String(err) })
    system.warnings.push('PP-OCR 引擎不可用，已使用系统 OCR')
    return finalizeResult(system)
  }
}
