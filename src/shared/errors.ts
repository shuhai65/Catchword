export type ErrorCode =
  | 'E_VALIDATION'
  | 'E_SETTINGS_NO_KEY'
  | 'E_LLM_NETWORK'
  | 'E_LLM_TIMEOUT'
  | 'E_LLM_HTTP'
  | 'E_LLM_BAD_JSON'
  | 'E_OCR_LANG_MISSING'
  | 'E_OCR_FAILED'
  | 'E_OCR_TIMEOUT'
  | 'E_CAPTURE_FAILED'
  | 'E_HOTKEY_CONFLICT'
  | 'E_DB'
  | 'E_DICT_NOT_FOUND'
  | 'E_DICT_FAILED'
  | 'E_FEED_NOT_RSS'
  | 'E_FEED_PARSE'
  | 'E_FEED_NETWORK'
  | 'E_PODCAST_TRANSCRIPT'
  | 'E_PODCAST_ASR'
  | 'E_PODCAST_DOWNLOAD'
  | 'E_UNKNOWN'

export const ERROR_MESSAGES: Record<ErrorCode, string> = {
  E_VALIDATION: '数据格式异常，请重试',
  E_SETTINGS_NO_KEY: '请先在设置中填写大模型 API Key（本地模型地址可留空）',
  E_LLM_NETWORK: '网络异常，请检查网络或代理设置',
  E_LLM_TIMEOUT: '翻译超时，请重试',
  E_LLM_HTTP: '模型服务返回错误',
  E_LLM_BAD_JSON: '模型输出异常，请重试',
  E_OCR_LANG_MISSING: '系统未安装英文 OCR 语言包，请安装后重试',
  E_OCR_FAILED: '文字识别失败，请重试或改用文本输入',
  E_OCR_TIMEOUT: '文字识别超时，请重试',
  E_CAPTURE_FAILED: '截屏失败，请重试',
  E_HOTKEY_CONFLICT: '热键被其他程序占用，请到设置更换',
  E_DB: '本地数据读写失败',
  E_DICT_NOT_FOUND: '词典不存在',
  E_DICT_FAILED: '词典下载或安装失败，请检查网络后重试',
  E_FEED_NOT_RSS: '这个源已失效或不是播客 RSS，请换一个来源',
  E_FEED_PARSE: '播客源解析失败，请换一个来源',
  E_FEED_NETWORK: '网络异常，请检查网络或代理设置',
  E_PODCAST_TRANSCRIPT: '字幕获取失败，请稍后重试',
  E_PODCAST_ASR: '本机语音识别失败，请重试或改用官方字幕',
  E_PODCAST_DOWNLOAD: '下载失败，请重试',
  E_UNKNOWN: '发生未知错误',
}

export interface IpcError {
  code: ErrorCode
  message: string
}

export type IpcResult<T> = { ok: true; data: T } | { ok: false; error: IpcError }

export function ok<T>(data: T): IpcResult<T> {
  return { ok: true, data }
}

export function fail(code: ErrorCode, message?: string): IpcResult<never> {
  return { ok: false, error: { code, message: message ?? ERROR_MESSAGES[code] } }
}

/** 主进程内部抛出的业务错误；IPC 层统一转成 IpcResult */
export class AppError extends Error {
  readonly code: ErrorCode
  /** 仅 E_LLM_HTTP 使用：上游 HTTP 状态码 */
  readonly httpStatus?: number

  constructor(code: ErrorCode, message?: string, httpStatus?: number) {
    super(message ?? ERROR_MESSAGES[code])
    this.name = 'AppError'
    this.code = code
    this.httpStatus = httpStatus
  }
}
