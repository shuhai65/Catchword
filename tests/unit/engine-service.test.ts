import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  buildDeepLRequest,
  buildEngineRequest,
  buildGoogleFreeUrl,
  buildGoogleRequest,
  engineTranslate,
  parseEngineResponse,
  parseGoogleFreeResponse,
  shouldUseGoogleFree,
} from '../../src/main/services/engine-service'

const runtime = { apiKey: 'sk-test' }

afterEach(() => {
  vi.unstubAllGlobals()
})

describe('翻译引擎请求构造', () => {
  it('DeepL：免费 Key（:fx）走 api-free，付费 Key 走 api', () => {
    const free = buildDeepLRequest({ apiKey: 'abc:fx' }, ['hello', 'world'])
    expect(free.url).toBe('https://api-free.deepl.com/v2/translate')
    expect(free.headers.Authorization).toBe('DeepL-Auth-Key abc:fx')
    expect(free.body).toEqual({ text: ['hello', 'world'], target_lang: 'ZH', source_lang: 'EN' })

    const pro = buildDeepLRequest({ apiKey: 'abc' }, ['hello'])
    expect(pro.url).toBe('https://api.deepl.com/v2/translate')
  })

  it('Google 官方：key 放在查询串，q 为文本数组', () => {
    const req = buildGoogleRequest(runtime, ['hello', 'world'])
    expect(req.url).toContain('https://translation.googleapis.com/language/translate/v2?key=sk-test')
    expect(req.body).toEqual({ q: ['hello', 'world'], source: 'en', target: 'zh-CN', format: 'text' })
  })

  it('Google 免 Key：未填 Key 时走网页接口，填了走官方接口', () => {
    expect(shouldUseGoogleFree({ apiKey: '' })).toBe(true)
    expect(shouldUseGoogleFree({ apiKey: 'sk-test' })).toBe(false)
    expect(buildGoogleFreeUrl('hello world')).toContain(
      'https://translate.googleapis.com/translate_a/single',
    )
  })

  it('Google 免 Key URL：dict-chrome-ex + dt=t + 语言与文本参数', () => {
    const url = new URL(buildGoogleFreeUrl('hello world'))
    expect(url.searchParams.get('client')).toBe('dict-chrome-ex')
    expect(url.searchParams.get('dt')).toBe('t')
    expect(url.searchParams.get('sl')).toBe('en')
    expect(url.searchParams.get('tl')).toBe('zh-CN')
    expect(url.searchParams.get('q')).toBe('hello world')
  })

  it('按 provider 分发', () => {
    expect(buildEngineRequest('deepl', runtime, ['a']).url).toContain('deepl.com')
    expect(buildEngineRequest('google', runtime, ['a']).url).toContain('googleapis.com')
  })
})

describe('翻译引擎响应解析', () => {
  it('DeepL 响应', () => {
    expect(
      parseEngineResponse('deepl', { translations: [{ text: '你好' }, { text: '世界' }] }, 2),
    ).toEqual(['你好', '世界'])
  })

  it('Google 官方响应', () => {
    expect(
      parseEngineResponse('google', { data: { translations: [{ translatedText: '你好' }] } }, 1),
    ).toEqual(['你好'])
  })

  it('Google 免 Key 响应：拼接多个译文片段', () => {
    expect(
      parseGoogleFreeResponse([
        [
          ['你好，', 'Hello, ', null, null, 10],
          ['世界！', 'world!', null, null, 10],
        ],
        null,
        'en',
      ]),
    ).toBe('你好，世界！')
  })

  it('结构不对抛出错误', () => {
    expect(() => parseEngineResponse('google', null, 1)).toThrow()
    expect(() => parseGoogleFreeResponse(null)).toThrow()
    expect(() => parseGoogleFreeResponse([[], null])).toThrow()
    expect(() => parseGoogleFreeResponse({ foo: 1 })).toThrow()
  })
})

describe('engineTranslate 参数校验与免 Key 路径', () => {
  it('DeepL 缺少 API Key 时直接报 E_SETTINGS_NO_KEY', async () => {
    await expect(engineTranslate('deepl', { apiKey: '' }, ['hello'])).rejects.toThrow(/API Key/)
  })

  it('Google 未填 Key：逐段请求免 Key 接口并解析结果', async () => {
    const calls: string[] = []
    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: string) => {
        calls.push(String(input))
        return new Response(
          JSON.stringify([
            [
              ['你好', 'hello', null, null, 10],
              ['世界', 'world', null, null, 10],
            ],
          ]),
          { status: 200 },
        )
      }),
    )
    const out = await engineTranslate('google', { apiKey: '' }, ['hello', 'world'])
    expect(out).toEqual(['你好世界', '你好世界'])
    expect(calls).toHaveLength(2)
    for (const url of calls) {
      expect(url).toContain('client=dict-chrome-ex')
      expect(url).toContain('translate_a/single')
    }
  })

  it('Google 免 Key：5xx 重试一次后成功', async () => {
    let count = 0
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => {
        count += 1
        if (count === 1) return new Response('err', { status: 500 })
        return new Response(JSON.stringify([[['好', 'ok', null, null, 10]]]), { status: 200 })
      }),
    )
    const out = await engineTranslate('google', { apiKey: '' }, ['ok'])
    expect(out).toEqual(['好'])
    expect(count).toBe(2)
  })

  it('Google 免 Key：429 给出限流提示', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => new Response('too many', { status: 429 })),
    )
    await expect(engineTranslate('google', { apiKey: '' }, ['hello'])).rejects.toThrow(/限流/)
  })
})
