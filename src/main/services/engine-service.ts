import { AppError } from '../../shared/errors'
import type { EngineProvider } from './settings-service'
import { httpFetch } from './http'
import { log } from './logger'

/** 传统翻译引擎适配（DeepL / Google），见 docs/04-contracts.md §4.6 */

export const ENGINE_LABELS: Record<EngineProvider, string> = {
  deepl: 'DeepL',
  google: 'Google 翻译',
}

export interface EngineRuntime {
  apiKey: string
}

export interface EngineRequest {
  url: string
  headers: Record<string, string>
  body: unknown
}

const ENGINE_TIMEOUT_MS = 20_000

/**
 * Google 免 Key 网页接口（参考 Readest 的实现）：
 * - 端点 translate_a/single 是 Google 自家翻译客户端背后的接口，不需要 Key；
 * - 以 Chrome 词典扩展身份请求（client=dict-chrome-ex），旧的 client=gtx 已容易被拒；
 * - 单次只翻一段文本，模块级并发上限 4，避免被判定为自动化流量而返回 429；
 * - 偶发 500 页面，服务端错误重试一次。
 */
export const GOOGLE_FREE_URL = 'https://translate.googleapis.com/translate_a/single'
export const GOOGLE_FREE_MAX_CONCURRENT = 4

let activeGoogleRequests = 0
const googleQueue: Array<() => void> = []

async function withGoogleLimit<T>(task: () => Promise<T>): Promise<T> {
  if (activeGoogleRequests < GOOGLE_FREE_MAX_CONCURRENT) {
    activeGoogleRequests += 1
  } else {
    await new Promise<void>((resolve) => googleQueue.push(resolve))
  }
  try {
    return await task()
  } finally {
    const next = googleQueue.shift()
    if (next) next()
    else activeGoogleRequests -= 1
  }
}

/** Google 是否走免 Key 网页接口：未填 API Key 时走网页接口，填了 Key 走官方 Cloud Translation */
export function shouldUseGoogleFree(runtime: EngineRuntime): boolean {
  return runtime.apiKey === ''
}

export function buildGoogleFreeUrl(text: string): string {
  const url = new URL(GOOGLE_FREE_URL)
  url.searchParams.append('client', 'dict-chrome-ex')
  url.searchParams.append('dt', 't')
  url.searchParams.append('sl', 'en')
  url.searchParams.append('tl', 'zh-CN')
  url.searchParams.append('q', text)
  return url.toString()
}

/** 解析免 Key 接口返回：[[["译文片段","原文",...], ...], ...]，把所有片段拼成整段译文 */
export function parseGoogleFreeResponse(data: unknown): string {
  if (!Array.isArray(data) || !Array.isArray(data[0])) {
    throw new AppError('E_LLM_BAD_JSON', 'Google 翻译返回了无法解析的结果')
  }
  const text = (data[0] as unknown[])
    .filter((segment): segment is unknown[] => Array.isArray(segment) && typeof segment[0] === 'string')
    .map((segment) => segment[0] as string)
    .join('')
  if (text.trim() === '') {
    throw new AppError('E_LLM_BAD_JSON', 'Google 翻译返回内容为空')
  }
  return text
}

/** DeepL：免费 Key 以 :fx 结尾走 api-free，付费 Key 走 api */
export function buildDeepLRequest(runtime: EngineRuntime, texts: string[]): EngineRequest {
  const host = runtime.apiKey.endsWith(':fx') ? 'https://api-free.deepl.com' : 'https://api.deepl.com'
  return {
    url: `${host}/v2/translate`,
    headers: { 'Content-Type': 'application/json', Authorization: `DeepL-Auth-Key ${runtime.apiKey}` },
    body: { text: texts, target_lang: 'ZH', source_lang: 'EN' },
  }
}

export function buildGoogleRequest(runtime: EngineRuntime, texts: string[]): EngineRequest {
  return {
    url: `https://translation.googleapis.com/language/translate/v2?key=${encodeURIComponent(runtime.apiKey)}`,
    headers: { 'Content-Type': 'application/json' },
    body: { q: texts, source: 'en', target: 'zh-CN', format: 'text' },
  }
}

export function buildEngineRequest(
  provider: EngineProvider,
  runtime: EngineRuntime,
  texts: string[],
): EngineRequest {
  if (provider === 'deepl') return buildDeepLRequest(runtime, texts)
  return buildGoogleRequest(runtime, texts)
}

export function parseEngineResponse(provider: EngineProvider, data: unknown, expected: number): string[] {
  if (data === null || typeof data !== 'object') {
    throw new AppError('E_LLM_BAD_JSON', `${ENGINE_LABELS[provider]} 返回了无法解析的结果`)
  }
  if (provider === 'deepl') {
    const arr = (data as { translations?: Array<{ text?: string }> }).translations ?? []
    return arr.slice(0, expected).map((item) => item.text ?? '')
  }
  const arr =
    (data as { data?: { translations?: Array<{ translatedText?: string }> } }).data?.translations ?? []
  return arr.slice(0, expected).map((item) => item.translatedText ?? '')
}

/** 带超时与错误映射的 fetch（官方接口与免 Key 网页接口共用） */
async function fetchWithTimeout(
  label: string,
  url: string,
  init: RequestInit,
): Promise<Response> {
  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), ENGINE_TIMEOUT_MS)
  try {
    return await httpFetch(url, { ...init, signal: controller.signal })
  } catch (err) {
    if (err instanceof Error && err.name === 'AbortError') {
      throw new AppError('E_LLM_TIMEOUT', `${label} 请求超时，请重试`)
    }
    log.warn('engine network error', { label, err: String(err) })
    throw new AppError('E_LLM_NETWORK')
  } finally {
    clearTimeout(timer)
  }
}

async function fetchGoogleFreeLine(label: string, line: string): Promise<Response> {
  const url = buildGoogleFreeUrl(line)
  return withGoogleLimit(async () => {
    const first = await fetchWithTimeout(label, url, { method: 'GET' })
    // 免 Key 接口偶发 500 页面，服务端错误重试一次
    return first.status >= 500 ? fetchWithTimeout(label, url, { method: 'GET' }) : first
  })
}

/** Google 免 Key 网页接口：单次只翻一段，并发上限 4，按原顺序返回 */
async function googleFreeTranslate(texts: string[]): Promise<string[]> {
  const label = ENGINE_LABELS.google
  const results = new Array<string>(texts.length)
  await Promise.all(
    texts.map(async (line, index) => {
      if (line.trim() === '') {
        results[index] = line
        return
      }
      const response = await fetchGoogleFreeLine(label, line)
      if (!response.ok) {
        const body = await response.text().catch(() => '')
        log.warn('google free http error', { status: response.status, bodyLength: body.length })
        const hint =
          response.status === 429
            ? '（免 Key 网页接口被限流，可稍后再试，或在设置里填写 Google API Key 走官方接口）'
            : ''
        throw new AppError('E_LLM_HTTP', `${label}返回错误（${response.status}）${hint}`, response.status)
      }
      const data: unknown = await response.json().catch(() => null)
      results[index] = parseGoogleFreeResponse(data)
    }),
  )
  return results
}

/** 批量翻译（官方引擎一次请求翻译多段文本；Google 免 Key 模式逐段并发请求） */
export async function engineTranslate(
  provider: EngineProvider,
  runtime: EngineRuntime,
  texts: string[],
): Promise<string[]> {
  const label = ENGINE_LABELS[provider]
  if (provider === 'google' && shouldUseGoogleFree(runtime)) {
    return googleFreeTranslate(texts)
  }
  if (runtime.apiKey === '') {
    throw new AppError('E_SETTINGS_NO_KEY', `请先在设置中填写 ${label} 的 API Key`)
  }
  const req = buildEngineRequest(provider, runtime, texts)
  const response = await fetchWithTimeout(label, req.url, {
    method: 'POST',
    headers: req.headers,
    body: JSON.stringify(req.body),
  })

  if (!response.ok) {
    const body = await response.text().catch(() => '')
    log.warn('engine http error', { provider, status: response.status, bodyLength: body.length })
    const keyHint = response.status === 401 || response.status === 403 ? '，请检查 API Key' : ''
    throw new AppError(
      'E_LLM_HTTP',
      `${label}返回错误（${response.status}）${keyHint}`,
      response.status,
    )
  }

  const data: unknown = await response.json().catch(() => null)
  const out = parseEngineResponse(provider, data, texts.length)
  if (out.length < texts.length || out.some((text) => text === '')) {
    throw new AppError('E_LLM_BAD_JSON', `${label}返回内容不完整`)
  }
  return out
}

export async function testEngineConnection(
  provider: EngineProvider,
  runtime: EngineRuntime,
): Promise<{ latencyMs: number }> {
  const startedAt = Date.now()
  await engineTranslate(provider, runtime, ['hello'])
  return { latencyMs: Date.now() - startedAt }
}
