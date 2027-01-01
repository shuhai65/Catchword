import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'

vi.mock('electron', () => ({
  app: { isPackaged: false, getAppPath: () => process.cwd() },
  BrowserWindow: { getAllWindows: () => [] },
  nativeImage: { createFromPath: () => ({ isEmpty: () => true }) },
  safeStorage: {
    isEncryptionAvailable: () => true,
    encryptString: (plain: string) => Buffer.from(`enc:${plain}`, 'utf8'),
    decryptString: (buf: Buffer) => buf.toString('utf8').replace(/^enc:/, ''),
  },
}))

import { closeDb, getDb, initDb } from '../../src/main/db/connection'
import { setHttpFetchForTest, type HttpFetch } from '../../src/main/services/http'
import { ensureDirs } from '../../src/main/services/paths'
import { initSettings, updateSettings } from '../../src/main/services/settings-service'
import { getEpisodeDetail } from '../../src/main/services/podcast/feed-service'
import {
  cancelDownload,
  extensionForUrl,
  getDownloadDirInfo,
  getDownloadRecord,
  listDownloads,
  removeDownload,
  resolveDownloadDir,
  resolveLocalMediaPath,
  startDownload,
} from '../../src/main/services/podcast/download-service'
import type { DownloadRecord, DownloadState } from '../../src/shared/podcast/types'

let root = ''

const extraDirs: string[] = []

/** 独立临时目录（用于在 setup 之前就需要确定的下载目录，随 afterEach 清理） */
function makeTempDir(prefix: string): string {
  const dir = mkdtempSync(join(tmpdir(), prefix))
  extraDirs.push(dir)
  return dir
}

function setup(fetchImpl: HttpFetch, downloadDir = ''): string {
  root = mkdtempSync(join(tmpdir(), 'catchword-dl-'))
  const paths = ensureDirs(root)
  initDb(join(paths.data, 'catchword.db'))
  initSettings(root)
  if (downloadDir !== '') updateSettings({ podcast: { downloadDir } })
  setHttpFetchForTest(fetchImpl)
  const db = getDb()
  db.prepare(
    "INSERT INTO podcasts (id, feed_url, title) VALUES ('p1', 'https://example.com/feed.xml', 'Test')",
  ).run()
  db.prepare(
    "INSERT INTO episodes (id, podcast_id, title, audio_url) VALUES ('e1', 'p1', 'Ep 1', 'https://cdn.example.com/audio.mp3')",
  ).run()
  db.prepare(
    "INSERT INTO episodes (id, podcast_id, title, audio_url) VALUES ('e2', 'p1', 'Empty', '')",
  ).run()
  return root
}

async function waitState(
  episodeId: string,
  states: DownloadState[],
  timeoutMs = 4000,
): Promise<DownloadRecord> {
  const started = Date.now()
  for (;;) {
    const record = getDownloadRecord(episodeId)
    if (record && states.includes(record.state)) return record
    if (Date.now() - started > timeoutMs) {
      throw new Error(
        `timeout waiting ${states.join('/')} for ${episodeId}, got ${record?.state ?? 'null'}`,
      )
    }
    await new Promise((resolve) => setTimeout(resolve, 10))
  }
}

afterEach(() => {
  setHttpFetchForTest(null)
  closeDb()
  if (root !== '') {
    rmSync(root, { recursive: true, force: true })
    root = ''
  }
  while (extraDirs.length > 0) {
    const dir = extraDirs.pop()
    if (dir) rmSync(dir, { recursive: true, force: true })
  }
})

describe('下载目录与文件名（download-service）', () => {
  it('扩展名白名单：mp3 / m4a / 未知扩展名回退 mp3', () => {
    expect(extensionForUrl('https://cdn.example.com/a/b.MP3?token=1')).toBe('mp3')
    expect(extensionForUrl('https://cdn.example.com/a/b.m4a')).toBe('m4a')
    expect(extensionForUrl('https://cdn.example.com/a/b.php?file=x.mp3')).toBe('mp3')
    expect(extensionForUrl('not a url')).toBe('mp3')
  })

  it('默认下载目录为 userData/downloads；设置 downloadDir 后生效并自动创建', () => {
    setup(async () => new Response('x'))
    expect(getDownloadDirInfo()).toEqual({ configured: '', effective: join(root, 'downloads') })
    expect(resolveDownloadDir()).toBe(join(root, 'downloads'))
    expect(existsSync(join(root, 'downloads'))).toBe(true)

    const custom = join(root, 'my-media', 'podcasts')
    updateSettings({ podcast: { downloadDir: custom } })
    expect(getDownloadDirInfo()).toEqual({ configured: custom, effective: custom })
    expect(resolveDownloadDir()).toBe(custom)
    expect(existsSync(custom)).toBe(true)
  })
})

describe('单集下载（download-service）', () => {
  it('下载完成：写入默认目录、更新记录与 Episode.downloaded、可被本地播放协议解析', async () => {
    const bytes = new Uint8Array([1, 2, 3, 4, 5, 6])
    setup(async () => new Response(bytes, { status: 200, headers: { 'content-length': '6' } }))
    const started = startDownload('e1')
    expect(started.state).toBe('downloading')

    const done = await waitState('e1', ['completed'])
    expect(done.bytesDownloaded).toBe(6)
    expect(done.totalBytes).toBe(6)
    expect(done.filePath).toBe(join(root, 'downloads', 'e1.mp3'))
    expect([...readFileSync(done.filePath)]).toEqual([1, 2, 3, 4, 5, 6])
    expect(resolveLocalMediaPath('e1')).toBe(done.filePath)
    expect(listDownloads()).toHaveLength(1)
    expect(getEpisodeDetail('e1').episode.downloaded).toBe(true)

    // 已完成的单集再次 start 直接返回 completed，不重复下载
    expect(startDownload('e1').state).toBe('completed')
  })

  it('自定义下载目录：新下载写入用户设置的目录', async () => {
    const custom = makeTempDir('catchword-dl-custom-')
    mkdirSync(custom, { recursive: true })
    setup(async () => new Response(new Uint8Array([9, 8, 7]), { status: 200 }), custom)
    startDownload('e1')
    const done = await waitState('e1', ['completed'])
    expect(done.filePath).toBe(join(custom, 'e1.mp3'))
    expect(existsSync(join(custom, 'e1.mp3'))).toBe(true)
    expect(existsSync(join(root, 'downloads', 'e1.mp3'))).toBe(false)
  })

  it('断点续传：已有部分文件时带 Range 请求，206 追加写并合并为完整文件', async () => {
    const custom = makeTempDir('catchword-dl-resume-')
    mkdirSync(custom, { recursive: true })
    writeFileSync(join(custom, 'e1.mp3'), Buffer.from([1, 2, 3]))
    let seenRange = ''
    setup(async (_url, init) => {
      const headers = (init?.headers ?? {}) as Record<string, string>
      seenRange = headers.Range ?? ''
      return new Response(new Uint8Array([4, 5, 6]), {
        status: 206,
        headers: { 'content-range': 'bytes 3-5/6', 'content-length': '3' },
      })
    }, custom)

    startDownload('e1')
    const done = await waitState('e1', ['completed'])
    expect(seenRange).toBe('bytes=3-')
    expect(done.bytesDownloaded).toBe(6)
    expect(done.totalBytes).toBe(6)
    expect([...readFileSync(done.filePath)]).toEqual([1, 2, 3, 4, 5, 6])
  })

  it('取消下载：保留已下载的部分文件，状态置 cancelled，可再次续传', async () => {
    const custom = makeTempDir('catchword-dl-cancel-')
    mkdirSync(custom, { recursive: true })
    setup((_url, init) => {
      const stream = new ReadableStream<Uint8Array>({
        start(controller) {
          controller.enqueue(new Uint8Array([1, 2, 3]))
          init?.signal?.addEventListener('abort', () => controller.error(new Error('aborted')))
        },
      })
      return Promise.resolve(new Response(stream, { status: 200 }))
    }, custom)

    startDownload('e1')
    await new Promise((resolve) => setTimeout(resolve, 60))
    cancelDownload('e1')
    const cancelled = await waitState('e1', ['cancelled'])
    expect(cancelled.bytesDownloaded).toBe(3)
    expect([...readFileSync(join(custom, 'e1.mp3'))]).toEqual([1, 2, 3])

    // 再次下载：从 3 字节处续传
    let seenRange = ''
    setHttpFetchForTest(async (_url, init) => {
      const headers = (init?.headers ?? {}) as Record<string, string>
      seenRange = headers.Range ?? ''
      return new Response(new Uint8Array([4, 5, 6]), {
        status: 206,
        headers: { 'content-range': 'bytes 3-5/6' },
      })
    })
    startDownload('e1')
    const done = await waitState('e1', ['completed'])
    expect(seenRange).toBe('bytes=3-')
    expect([...readFileSync(done.filePath)]).toEqual([1, 2, 3, 4, 5, 6])
  })

  it('HTTP 错误置 failed；重试成功后可完成', async () => {
    setup(async () => new Response('nope', { status: 404 }))
    startDownload('e1')
    const failed = await waitState('e1', ['failed'])
    expect(failed.state).toBe('failed')

    setHttpFetchForTest(async () => new Response(new Uint8Array([7, 7]), { status: 200 }))
    startDownload('e1')
    const done = await waitState('e1', ['completed'])
    expect([...readFileSync(done.filePath)]).toEqual([7, 7])
  })

  it('删除下载：移除本地文件与记录', async () => {
    const custom = makeTempDir('catchword-dl-remove-')
    mkdirSync(custom, { recursive: true })
    setup(async () => new Response(new Uint8Array([1, 2]), { status: 200 }), custom)
    startDownload('e1')
    const done = await waitState('e1', ['completed'])
    await removeDownload('e1')
    expect(existsSync(done.filePath)).toBe(false)
    expect(getDownloadRecord('e1')).toBeNull()
    expect(resolveLocalMediaPath('e1')).toBeNull()
    expect(getEpisodeDetail('e1').episode.downloaded).toBe(false)
  })

  it('参数校验：未知单集 / 无音频地址报 E_VALIDATION', () => {
    setup(async () => new Response('x'))
    expect(() => startDownload('missing')).toThrowError(/单集不存在/)
    expect(() => startDownload('e2')).toThrowError(/没有可下载的音频地址/)
  })
})
