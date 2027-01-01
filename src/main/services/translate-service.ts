import { randomUUID } from 'node:crypto'
import { isLocalBaseUrl } from '../../shared/endpoint'
import { AppError } from '../../shared/errors'
import { LlmParseError, parseLlmResult } from '../../shared/llm-parse'
import { formatMeaning } from '../../shared/meaning-format'
import { extractLeadingPos } from '../../shared/word-format'
import { buildSystemPrompt } from '../../shared/prompts'
import type { TranslateRequest, TranslateResult, WordItem } from '../../shared/types'
import {
  getEnglishLevel,
  getEngineRuntime,
  getLlmRuntime,
  getProvider,
} from './settings-service'
import type { EngineProvider } from './settings-service'
import {
  engineTranslate,
  shouldUseGoogleFree,
  testEngineConnection,
} from './engine-service'
import { httpFetch } from './http'
import { lookupWord } from './dictionary-service'
import { extractVocabCandidates } from './vocab-extract'
import { log } from './logger'

const TRANSLATE_TIMEOUT_MS = 30_000
const TEST_TIMEOUT_MS = 15_000

interface ChatMessage {
  role: 'system' | 'user' | 'assistant'
  content: string
}

interface ChatOptions {
  baseUrl: string
  apiKey: string
  model: string
  messages: ChatMessage[]
  jsonMode: boolean
  timeoutMs: number
  maxTokens?: number
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolveSleep) => setTimeout(resolveSleep, ms))
}

function extractContent(data: unknown): string | null {
  if (!data || typeof data !== 'object') return null
  const choices = (data as { choices?: unknown }).choices
  if (!Array.isArray(choices) || choices.length === 0) return null
  const first = choices[0] as { message?: { content?: unknown } }
  const content = first?.message?.content
  return typeof content === 'string' ? content : null
}

async function requestChat(options: ChatOptions): Promise<string> {
  const url = `${options.baseUrl.replace(/\/+$/, '')}/chat/completions`
  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), options.timeoutMs)
  let response: Response
  try {
    response = await httpFetch(url, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        ...(options.apiKey !== '' ? { Authorization: `Bearer ${options.apiKey}` } : {}),
      },
      body: JSON.stringify({
        model: options.model,
        temperature: 0.2,
        ...(options.jsonMode ? { response_format: { type: 'json_object' } } : {}),
        ...(options.maxTokens !== undefined ? { max_tokens: options.maxTokens } : {}),
        messages: options.messages,
      }),
      signal: controller.signal,
    })
  } catch (err) {
    if (err instanceof Error && err.name === 'AbortError') {
      throw new AppError('E_LLM_TIMEOUT')
    }
    log.warn('llm network error', { err: String(err) })
    throw new AppError('E_LLM_NETWORK')
  } finally {
    clearTimeout(timer)
  }

  if (!response.ok) {
    const body = await response.text().catch(() => '')
    log.warn('llm http error', { status: response.status, bodyLength: body.length })
    const hint =
      response.status === 401 || response.status === 403
        ? `模型服务返回错误（${response.status}），请检查 API Key`
        : `模型服务返回错误（${response.status}）`
    throw new AppError('E_LLM_HTTP', hint, response.status)
  }

  const data: unknown = await response.json().catch(() => null)
  const content = extractContent(data)
  if (content === null) throw new AppError('E_LLM_BAD_JSON', '模型响应中没有文本内容')
  return content
}

function isRetryable(err: AppError): boolean {
  if (err.code === 'E_LLM_NETWORK') return true
  if (err.code === 'E_LLM_HTTP') {
    const status = err.httpStatus ?? 0
    return status === 429 || status >= 500
  }
  return false
}

/**
 * 翻译入口：按设置里的翻译方式分发
 * - ai：大模型一次调用返回纠错原文 + 译文 + 语境生词（见 §4.1–4.5）
 * - deepl / google：引擎翻译 + 本地词表提取生词（见 §4.6）；Google 未填 Key 时走免 Key 网页接口
 */
export async function runTranslate(req: TranslateRequest): Promise<TranslateResult> {
  const provider = getProvider()
  if (provider === 'ai') return runAiTranslate(req)
  return runEngineTranslate(req, provider)
}

/** 引擎翻译模式：引擎负责译文；生词由内置考纲词表 + 本地规则提取，音标/释义优先查本地词典（未安装词典或查不到时由引擎翻译） */
async function runEngineTranslate(req: TranslateRequest, provider: EngineProvider): Promise<TranslateResult> {
  const startedAt = Date.now()
  const runtime = getEngineRuntime(provider)
  const text = req.text
  const [translated] = await engineTranslate(provider, runtime, [text])

  const candidates = extractVocabCandidates(text, getEnglishLevel())
  const warnings: string[] = ['引擎翻译模式：不做 OCR 纠错；生词按内置考纲词表判断水平提取']
  if (provider === 'google' && shouldUseGoogleFree(runtime)) {
    warnings.push('Google 使用免 Key 网页接口（实验性，可能被限流或失效）')
  }
  let words: WordItem[] = []
  if (candidates.length > 0) {
    const dictHits = candidates.map((candidate) => lookupWord(candidate.lemma))
    const meanings = candidates.map((_, index) => dictHits[index]?.translation ?? '')
    const missing = candidates.filter((_, index) => meanings[index] === '')
    if (missing.length > 0) {
      try {
        const translatedMeanings = await engineTranslate(
          provider,
          runtime,
          missing.map((candidate) => candidate.lemma),
        )
        let cursor = 0
        for (let index = 0; index < candidates.length; index += 1) {
          if (meanings[index] === '') {
            meanings[index] = translatedMeanings[cursor] ?? ''
            cursor += 1
          }
        }
      } catch (err) {
        warnings.push('部分生词释义获取失败（可下载离线词典后重试）')
        log.warn('engine word translate failed', { provider, err: String(err) })
      }
    }
    if (dictHits.some((hit) => hit !== null)) {
      warnings.push('已用本地词典补全音标与释义')
    }
    words = candidates.map((candidate, index) => ({
      surface: candidate.surface,
      lemma: candidate.lemma,
      phonetic: dictHits[index]?.phonetic ?? '',
      pos: candidate.pos,
      meaning: formatMeaning(meanings[index] ?? ''),
      example: candidate.sentence,
      keyRank: index,
    }))
  } else {
    warnings.push('未提取到超出当前水平的生词')
  }

  return {
    requestId: randomUUID(),
    source: req.source,
    original: text,
    corrected: text,
    translation: translated,
    detectedLang: 'en',
    words,
    model: `engine:${provider}`,
    elapsedMs: Date.now() - startedAt,
    warnings,
  }
}

/**
 * 纯翻译模型（如 tencent/Hunyuan-MT-7B）：不遵循复杂 JSON schema，
 * 改用「纯文本翻译 + 本地考纲规则提生词 + 词典/批量释义」的专用路径
 */
export function isTranslationOnlyModel(model: string): boolean {
  return /hunyuan-mt/i.test(model)
}

/** 解析模型返回的「原词=释义」行（兼容 = : ： 或 原词（释义）等写法） */
export function parseWordMeaningLines(raw: string, expected: string[]): Map<string, string> {
  const map = new Map<string, string>()
  const lines = raw
    .split(/\r?\n/)
    .map((line) => line.trim().replace(/^\s*\d+[.)、]\s*/, '').replace(/^[-*•]\s*/, ''))
    .filter((line) => line !== '')
  for (const line of lines) {
    const lower = line.toLowerCase()
    for (const word of expected) {
      const key = word.toLowerCase()
      if (!lower.startsWith(key)) continue
      let rest = line.slice(word.length).replace(/^[\s=:：\-–—]+/, '').trim()
      const wrapped = /^[（(](.*)[）)]$/.exec(rest)
      if (wrapped) rest = wrapped[1].trim()
      rest = rest.replace(/[（）()]/g, '').replace(/\s+/g, ' ').trim()
      if (rest !== '') map.set(key, rest)
      break
    }
  }
  return map
}

/** 纯文本聊天请求（翻译模型专用路径）：可重试一次网络/5xx/429 */
async function requestPlainChat(
  runtime: { baseUrl: string; apiKey: string; model: string },
  messages: ChatMessage[],
  timeoutMs: number,
): Promise<string> {
  let attempts = 0
  let lastError: AppError = new AppError('E_UNKNOWN')
  while (attempts < 2) {
    attempts += 1
    try {
      return await requestChat({
        baseUrl: runtime.baseUrl,
        apiKey: runtime.apiKey,
        model: runtime.model,
        messages,
        jsonMode: false,
        timeoutMs,
      })
    } catch (err) {
      const appErr = err instanceof AppError ? err : new AppError('E_UNKNOWN')
      if (isRetryable(appErr) && attempts < 2) {
        await sleep(appErr.httpStatus === 429 ? 2000 : 800)
        lastError = appErr
        continue
      }
      throw appErr
    }
  }
  throw lastError
}

/** 翻译专用模型路径：整段纯文本翻译 + 本地规则提生词 + 词典/逐词翻译补释义 */
async function runTranslationModel(
  req: TranslateRequest,
  model: string,
): Promise<TranslateResult> {
  const startedAt = Date.now()
  const runtime = getLlmRuntime()
  if (runtime.apiKey === '' && !isLocalBaseUrl(runtime.baseUrl)) throw new AppError('E_SETTINGS_NO_KEY')
  const text = req.text
  const translation = (
    await requestPlainChat(
      runtime,
      [
        {
          role: 'system',
          content:
            '你是专业翻译。把用户给的英文完整翻译成简体中文，逐段翻译，保留原意与语气，不要漏译、概括或添加解释。只输出译文。',
        },
        { role: 'user', content: text },
      ],
      TRANSLATE_TIMEOUT_MS,
    )
  ).trim()
  if (translation === '') throw new AppError('E_LLM_BAD_JSON', '模型返回了空译文')

  const warnings: string[] = ['翻译专用模型：不做 OCR 纠错；生词由内置考纲规则提取，释义来自本地词典或翻译请求']
  const candidates = extractVocabCandidates(text, getEnglishLevel())
  let words: WordItem[] = []
  if (candidates.length > 0) {
    const dictHits = candidates.map((candidate) => lookupWord(candidate.lemma))
    const meanings = candidates.map((_, index) => dictHits[index]?.translation ?? '')
    const missing = candidates.filter((_, index) => meanings[index] === '')
    if (missing.length > 0) {
      try {
        const raw = await requestPlainChat(
          runtime,
          [
            {
              role: 'system',
              content:
                '你是词典助手。把用户给的英文单词或短语逐个翻译成简体中文，每行输出一个，格式为：原词=中文释义。不要编号，不要解释，不要漏项。',
            },
            { role: 'user', content: missing.map((candidate) => candidate.lemma).join('\n') },
          ],
          TEST_TIMEOUT_MS,
        )
        const parsed = parseWordMeaningLines(
          raw,
          missing.map((candidate) => candidate.lemma),
        )
        for (let index = 0; index < candidates.length; index += 1) {
          if (meanings[index] === '') {
            meanings[index] = parsed.get(candidates[index].lemma.toLowerCase()) ?? ''
          }
        }
      } catch (err) {
        warnings.push('部分生词释义获取失败')
        log.warn('translation model word meanings failed', { model, err: String(err) })
      }
    }
    if (dictHits.some((hit) => hit !== null)) warnings.push('已用本地词典补全音标与释义')
    words = candidates.map((candidate, index) => ({
      surface: candidate.surface,
      lemma: candidate.lemma,
      phonetic: dictHits[index]?.phonetic ?? '',
      pos: candidate.pos,
      meaning: formatMeaning(meanings[index] ?? ''),
      example: candidate.sentence,
      keyRank: index,
    }))
    if (words.some((word) => word.meaning === '')) warnings.push('部分生词未获取到释义')
  } else {
    warnings.push('未提取到超出当前水平的生词')
  }

  return {
    requestId: randomUUID(),
    source: req.source,
    original: text,
    corrected: text,
    translation,
    detectedLang: 'en',
    words,
    model,
    elapsedMs: Date.now() - startedAt,
    warnings,
  }
}

/**
 * 部分小模型/翻译模型在 response_format=json_object 下会截断译文或循环重复（实测 Hunyuan-MT-7B、GLM-4-9B）：
 * 对这些模型不传 response_format，改由 prompt 约束 + 解析层容错（去围栏/宽松提取/修复裸换行与未转义引号）
 */
export function supportsJsonMode(model: string): boolean {
  return !/hunyuan-mt|glm-4-9b/i.test(model)
}

/**
 * AI 翻译 + 生词提取（一次调用，见 docs/04-contracts.md §4）：
 * 网络/5xx/429 重试 1 次；JSON 非法附带错误信息重试 1 次；response_format 不被支持时去掉重试
 */
async function runAiTranslate(req: TranslateRequest): Promise<TranslateResult> {
  const startedAt = Date.now()
  const { baseUrl, model, apiKey } = getLlmRuntime()
  if (apiKey === '' && !isLocalBaseUrl(baseUrl)) throw new AppError('E_SETTINGS_NO_KEY')
  if (isTranslationOnlyModel(model)) return runTranslationModel(req, model)

  const messages: ChatMessage[] = [
    { role: 'system', content: buildSystemPrompt(getEnglishLevel()) },
    { role: 'user', content: req.text },
  ]

  let jsonMode = supportsJsonMode(model)
  let attempts = 0
  let lastError: AppError = new AppError('E_UNKNOWN')

  while (attempts < 2) {
    attempts += 1

    let raw: string
    try {
      raw = await requestChat({
        baseUrl,
        apiKey,
        model,
        messages,
        jsonMode,
        timeoutMs: TRANSLATE_TIMEOUT_MS,
      })
    } catch (err) {
      const appErr = err instanceof AppError ? err : new AppError('E_UNKNOWN')
      // 部分供应商不支持 response_format：去掉后重试，不消耗重试次数
      if (appErr.code === 'E_LLM_HTTP' && appErr.httpStatus === 400 && jsonMode) {
        jsonMode = false
        attempts -= 1
        lastError = appErr
        continue
      }
      if (isRetryable(appErr) && attempts < 2) {
        await sleep(appErr.httpStatus === 429 ? 2000 : 800)
        lastError = appErr
        continue
      }
      throw appErr
    }

    try {
      const parsed = parseLlmResult(raw, req.text)
      // 模型漏了音标/词性时用本地词典补齐（未安装词典则保持空）；释义统一做格式清洗
      const words = parsed.words.map((word) => {
        const meaning = formatMeaning(word.meaning)
        let cleaned = meaning === word.meaning ? word : { ...word, meaning }
        const entry = lookupWord(cleaned.lemma)
        if (entry) {
          const phonetic = cleaned.phonetic !== '' ? cleaned.phonetic : entry.phonetic
          const pos = cleaned.pos !== '' ? cleaned.pos : extractLeadingPos(entry.translation)
          if (phonetic !== cleaned.phonetic || pos !== cleaned.pos) {
            cleaned = { ...cleaned, phonetic, pos }
          }
        }
        return cleaned
      })
      return {
        requestId: randomUUID(),
        source: req.source,
        original: req.text,
        corrected: parsed.corrected,
        translation: parsed.translation,
        detectedLang: parsed.detectedLang,
        words,
        model,
        elapsedMs: Date.now() - startedAt,
        warnings: parsed.warnings,
      }
    } catch (err) {
      if (!(err instanceof LlmParseError)) throw err
      lastError = new AppError('E_LLM_BAD_JSON', `模型输出异常：${err.message}`)
      if (attempts < 2) {
        // JSON 模式可能让部分模型截断/循环：下一次改为普通文本模式再试
        jsonMode = false
        messages.push(
          { role: 'assistant', content: raw },
          {
            role: 'user',
            content: `上次输出不符合要求（${err.message}）。请严格按约定 JSON 结构重新输出，只输出 JSON，不要输出任何解释或 Markdown 代码块。注意：corrected 必须是英文原文（不要填中文译文）；words 必须是数组，每项包含 surface、lemma、phonetic、pos、meaning、example 字段，不能写成 {"单词":"释义"} 的映射。`,
          },
        )
        continue
      }
      throw lastError
    }
  }

  throw lastError
}

/** 设置页「测试连通」：按当前翻译方式发一条最小请求（AI 发 ping，引擎翻译 hello） */
export async function testLlmConnection(): Promise<{ latencyMs: number }> {
  const provider = getProvider()
  if (provider !== 'ai') {
    return testEngineConnection(provider, getEngineRuntime(provider))
  }
  const startedAt = Date.now()
  const { baseUrl, model, apiKey } = getLlmRuntime()
  if (apiKey === '' && !isLocalBaseUrl(baseUrl)) throw new AppError('E_SETTINGS_NO_KEY')
  await requestChat({
    baseUrl,
    apiKey,
    model,
    messages: [{ role: 'user', content: 'ping' }],
    jsonMode: false,
    timeoutMs: TEST_TIMEOUT_MS,
    maxTokens: 1,
  })
  return { latencyMs: Date.now() - startedAt }
}
