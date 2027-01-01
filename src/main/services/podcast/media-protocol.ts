import { createReadStream, statSync } from 'node:fs'
import { extname } from 'node:path'
import { Readable } from 'node:stream'
import { protocol } from 'electron'
import { log } from '../logger'
import { resolveLocalMediaPath } from './download-service'

const MIME_BY_EXT: Record<string, string> = {
  '.mp3': 'audio/mpeg',
  '.m4a': 'audio/mp4',
  '.aac': 'audio/aac',
  '.ogg': 'audio/ogg',
  '.opus': 'audio/ogg',
  '.flac': 'audio/flac',
  '.wav': 'audio/wav',
}

/** 必须在 app ready 之前调用（见 docs/04-contracts.md §10.8） */
export function registerMediaScheme(): void {
  protocol.registerSchemesAsPrivileged([
    { scheme: 'catchword', privileges: { standard: true, secure: true, supportFetchAPI: true, stream: true } },
  ])
}

/** app ready 后注册协议处理器：catchword://media/<episodeId> 只放行 DB 中已下载完成的单集 */
export function registerMediaProtocol(): void {
  protocol.handle('catchword', (request) => handleMediaRequest(request))
}

function handleMediaRequest(request: Request): Response {
  const url = new URL(request.url)
  if (url.host !== 'media') return new Response('not found', { status: 404 })
  const episodeId = decodeURIComponent(url.pathname.replace(/^\//, ''))
  const filePath = episodeId === '' ? null : resolveLocalMediaPath(episodeId)
  if (!filePath) return new Response('not found', { status: 404 })

  try {
    const size = statSync(filePath).size
    const mime = MIME_BY_EXT[extname(filePath).toLowerCase()] ?? 'application/octet-stream'
    const range = request.headers.get('range')
    if (range) {
      const matched = /^bytes=(\d*)-(\d*)$/.exec(range.trim())
      if (matched) {
        let start = matched[1] === '' ? Number.NaN : Number(matched[1])
        let end = matched[2] === '' ? Number.NaN : Number(matched[2])
        if (Number.isNaN(start) && Number.isNaN(end)) {
          // 非法 Range：忽略，返回完整文件
        } else {
          if (Number.isNaN(start)) {
            start = Math.max(0, size - end)
            end = size - 1
          } else if (Number.isNaN(end)) {
            end = size - 1
          }
          if (start < 0) start = 0
          if (end >= size) end = size - 1
          if (start > end || start >= size) {
            return new Response(null, { status: 416, headers: { 'Content-Range': `bytes */${size}` } })
          }
          const partial = Readable.toWeb(createReadStream(filePath, { start, end })) as unknown as ReadableStream<Uint8Array>
          return new Response(partial, {
            status: 206,
            headers: {
              'Content-Type': mime,
              'Content-Length': String(end - start + 1),
              'Content-Range': `bytes ${start}-${end}/${size}`,
              'Accept-Ranges': 'bytes',
            },
          })
        }
      }
    }
    const stream = Readable.toWeb(createReadStream(filePath)) as unknown as ReadableStream<Uint8Array>
    return new Response(stream, {
      status: 200,
      headers: { 'Content-Type': mime, 'Content-Length': String(size), 'Accept-Ranges': 'bytes' },
    })
  } catch (err) {
    log.warn('media protocol failed', { episodeId, err: String(err) })
    return new Response('not found', { status: 404 })
  }
}
