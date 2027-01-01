import { AppError, fail } from '../../shared/errors'
import type { IpcResult } from '../../shared/errors'
import { log } from '../services/logger'

/** IPC handler 统一错误转换：AppError → 对应错误码；其余记日志后返回 E_UNKNOWN */
export function toFailure(err: unknown, context: string): IpcResult<never> {
  if (err instanceof AppError) return fail(err.code, err.message)
  log.error('ipc handler failed', { context, err: String(err) })
  return fail('E_UNKNOWN')
}
