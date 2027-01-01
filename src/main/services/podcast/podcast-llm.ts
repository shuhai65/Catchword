import { isLocalBaseUrl } from '../../../shared/endpoint'
import { AppError } from '../../../shared/errors'
import type { ChatMessage } from '../../../shared/podcast/prompts'
import { httpFetch } from '../http'
import { log } from '../logger'
import { getLlmRuntime } from '../settings-service'

/** 播客翻译 / 总结共用的 LLM HTTP 调用（OpenAI 兼容，见 docs/04-contracts.md §10.5） */

export interface ChatRuntime {
  baseUrl: string
  model: string
  apiKey: string
}

export interface ChatCallOptions {
  temperature: number
  maxTokens?: number
  timeoutMs: number
  signal?: AbortSignal
}

/** 取当前 AI 服务商运行时；未配置 / 非本地地址缺 Key 报 E_SETTINGS_NO_KEY */
export function resolveChatRuntime(): ChatRuntime {
  const runtime = getLlmRuntime()
  const baseUrl = runtime.baseUrl.trim().replace(/\/+$/, '')
  if (baseUrl === '') throw new AppError('E_SETTINGS_NO_KEY', '请先在设置里配置 AI 服务商')
  const apiKey = runtime.apiKey.trim()
  if (apiKey === '' && !isLocalBaseUrl(baseUrl)) throw new AppError('E_SETTINGS_NO_KEY')
  return { baseUrl, model: runtime.model.trim(), apiKey }
}

export function mapLlmHttpError(status: number, body: string): AppError {
  if (status === 401 || status === 403) {
    return new AppError('E_LLM_HTTP', `模型服务返回错误（${status}），请检查 API Key`, status)
  }
  if (status === 404) {
    return new AppError('E_LLM_HTTP', '模型服务返回错误（404），请检查模型名是否正确', status)
  }
  if (status === 429) return new AppError('E_LLM_HTTP', '请求被限流（HTTP 429），请稍后再试', status)
  if (status >= 500) return new AppError('E_LLM_HTTP', `模型服务返回错误（${status}），请稍后再试`, status)
  return new AppError('E_LLM_HTTP', `模型服务返回错误（${status}）：${body.slice(0, 120)}`, status)
}

function buildBody(
  runtime: ChatRuntime,
  messages: ChatMessage[],
  options: ChatCallOptions,
  stream: boolean,
): string {
  const body: Record<string, unknown> = {
    model: runtime.model,
    temperature: options.temperature,
    ...(options.maxTokens !== undefined ? { max_tokens: options.maxTokens } : {}),
    ...(stream ? { stream: true } : {}),
    messages,
  }
  // 智谱 GLM 是混合思考模型：关掉思考既省 token 也避免正文被挤压或格式漂移（仅智谱域名下发）
  if (runtime.baseUrl.includes('bigmodel.cn')) body['thinking'] = { type: 'disabled' }
  return JSON.stringify(body)
}

interface OpenResult {
  response: Response
  controller: AbortController
  cleanup: () => void
  didTimeout: () => boolean
}

async function openChat(
  runtime: ChatRuntime,
  messages: ChatMessage[],
  options: ChatCallOptions,
  stream: boolean,
): Promise<OpenResult> {
  const controller = new AbortController()
  let timedOut = false
  const timer = setTimeout(() => {
    timedOut = true
    controller.abort()
  }, options.timeoutMs)
  const onAbort = (): void => controller.abort()
  if (options.signal) {
    if (options.signal.aborted) controller.abort()
    else options.signal.addEventListener('abort', onAbort, { once: true })
  }
  const cleanup = (): void => {
    clearTimeout(timer)
    options.signal?.removeEventListener('abort', onAbort)
  }
  try {
    const response = await httpFetch(`${runtime.baseUrl}/chat/completions`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        ...(runtime.apiKey !== '' ? { Authorization: `Bearer ${runtime.apiKey}` } : {}),
      },
      body: buildBody(runtime, messages, options, stream),
      signal: controller.signal,
    })
    if (!response.ok) {
      const body = await response.text().catch(() => '')
      throw mapLlmHttpError(response.status, body)
    }
    return { response, controller, cleanup, didTimeout: () => timedOut }
  } catch (err) {
    cleanup()
    if (err instanceof AppError) throw err
    if (options.signal?.aborted) throw new AppError('E_LLM_NETWORK', '已取消')
    if (timedOut) throw new AppError('E_LLM_TIMEOUT', '模型响应超时，请稍后重试')
    log.warn('podcast llm network error', { err: String(err) })
    throw new AppError('E_LLM_NETWORK')
  }
}

function extractNonStreamContent(text: string): string {
  try {
    const data = JSON.parse(text) as { choices?: Array<{ message?: { content?: unknown } }> }
    const content = data.choices?.[0]?.message?.content
    if (typeof content === 'string' && content.trim() !== '') return content
  } catch {
    // 落到下方统一报错
  }
  throw new AppError('E_LLM_BAD_JSON', '模型响应中没有文本内容')
}

/** 非流式 chat completion，返回文本内容（总结 notes / final 用） */
export async function chatOnce(runtime: ChatRuntime, messages: ChatMessage[], options: ChatCallOptions): Promise<string> {
  const opened = await openChat(runtime, messages, options, false)
  try {
    const text = await opened.response.text()
    return extractNonStreamContent(text)
  } catch (err) {
    if (err instanceof AppError) throw err
    if (options.signal?.aborted) throw new AppError('E_LLM_NETWORK', '已取消')
    if (opened.didTimeout()) throw new AppError('E_LLM_TIMEOUT', '模型响应超时，请稍后重试')
    log.warn('podcast llm read error', { err: String(err) })
    throw new AppError('E_LLM_NETWORK')
  } finally {
    opened.cleanup()
  }
}

/**
 * 流式 chat completion（SSE），返回拼接后的完整文本。
 * 服务商忽略 stream 参数直接返回普通 JSON 时也能解析；取消 / 超时统一映射错误码。
 */
export async function streamChat(
  runtime: ChatRuntime,
  messages: ChatMessage[],
  options: ChatCallOptions,
): Promise<string> {
  const opened = await openChat(runtime, messages, options, true)
  const { response } = opened
  try {
    const contentType = response.headers.get('content-type') ?? ''
    if (!contentType.includes('text/event-stream') || !response.body) {
      const text = await response.text()
      return extractNonStreamContent(text)
    }
    const reader = response.body.getReader()
    const decoder = new TextDecoder()
    let buffer = ''
    let content = ''
    for (;;) {
      const { done, value } = await reader.read()
      if (done) break
      buffer += decoder.decode(value, { stream: true })
      const lines = buffer.split('\n')
      buffer = lines.pop() ?? ''
      for (const rawLine of lines) {
        const line = rawLine.trim()
        if (!line.startsWith('data:')) continue
        const data = line.slice(5).trim()
        if (data === '' || data === '[DONE]') continue
        try {
          const parsed = JSON.parse(data) as { choices?: Array<{ delta?: { content?: unknown } }> }
          const delta = parsed.choices?.[0]?.delta?.content
          if (typeof delta === 'string') content += delta
        } catch {
          // 忽略非 JSON 行（注释 / 心跳）
        }
      }
    }
    return content
  } catch (err) {
    if (err instanceof AppError) throw err
    if (options.signal?.aborted) throw new AppError('E_LLM_NETWORK', '已取消')
    if (opened.didTimeout()) throw new AppError('E_LLM_TIMEOUT', '模型响应超时，请稍后重试')
    log.warn('podcast llm stream error', { err: String(err) })
    throw new AppError('E_LLM_NETWORK')
  } finally {
    opened.cleanup()
  }
}
