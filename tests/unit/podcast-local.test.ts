import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'

vi.mock('electron', () => ({
  app: { isPackaged: false, getAppPath: () => process.cwd() },
  BrowserWindow: { getAllWindows: () => [] },
  safeStorage: {
    isEncryptionAvailable: () => true,
    encryptString: (plain: string) => Buffer.from(`enc:${plain}`, 'utf8'),
    decryptString: (buf: Buffer) => buf.toString('utf8').replace(/^enc:/, ''),
  },
}))
vi.mock('../../src/main/windows/window-manager', () => ({ broadcast: () => undefined }))

import { closeDb, initDb } from '../../src/main/db/connection'
import { listEpisodes, listPodcasts } from '../../src/main/services/podcast/feed-service'
import { resolveLocalMediaPath } from '../../src/main/services/podcast/download-service'
import {
  importLocalPaths,
  localEpisodeTitle,
} from '../../src/main/services/podcast/local-service'
import { getTranscript } from '../../src/main/services/podcast/transcript-service'
import { AppError } from '../../src/shared/errors'

let root = ''

function setup(): string {
  root = mkdtempSync(join(tmpdir(), 'catchword-local-'))
  initDb(join(root, 'catchword.db'))
  return root
}

afterEach(() => {
  closeDb()
  if (root !== '') {
    rmSync(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 })
    root = ''
  }
})

const LRC = `[al:新概念英语（三）]
[00:00.68]Lesson 1
[00:02.36]A puma at large
[00:09.81]Where must the puma have come from?
`

const SRT = `1
00:00:01,000 --> 00:00:03,000
Thirteen equals one.

2
00:00:03,500 --> 00:00:05,000
Second cue.
`

describe('本地音频导入（local-service）', () => {
  it('文件夹导入：按目录建本地节目，音频配对同名 LRC/SRT 并缓存字幕，按文件名顺序排列', async () => {
    const dir = setup()
    const folder = join(dir, 'NCE3-美音-(MP3+LRC)')
    mkdirSync(folder, { recursive: true })
    writeFileSync(join(folder, '01－A Puma at Large.mp3'), Buffer.from('fake-mp3-1'))
    writeFileSync(join(folder, '01－A Puma at Large.lrc'), LRC, 'utf8')
    writeFileSync(join(folder, '02－Thirteen Equals One.mp3'), Buffer.from('fake-mp3-2'))
    writeFileSync(join(folder, '02－Thirteen Equals One.srt'), SRT, 'utf8')
    writeFileSync(join(folder, '03－No Subtitle.mp3'), Buffer.from('fake-mp3-3'))
    writeFileSync(join(folder, 'readme.txt'), 'ignored')

    const summary = importLocalPaths([folder])
    expect(summary).toMatchObject({ totalEpisodes: 3, totalWithTranscript: 2 })
    expect(summary.podcasts).toHaveLength(1)
    expect(summary.podcasts[0]).toMatchObject({
      title: 'NCE3-美音-(MP3+LRC)',
      episodes: 3,
      withTranscript: 2,
    })

    const podcasts = listPodcasts()
    expect(podcasts).toHaveLength(1)
    expect(podcasts[0]).toMatchObject({
      source: 'local',
      title: 'NCE3-美音-(MP3+LRC)',
      author: '本地文件',
      episodeCount: 3,
      unplayedCount: 3,
    })

    const episodes = listEpisodes(podcasts[0].id)
    expect(episodes.map((ep) => ep.title)).toEqual([
      'A Puma at Large',
      'Thirteen Equals One',
      'No Subtitle',
    ])
    expect(episodes.every((ep) => ep.localFile && !ep.downloaded)).toBe(true)
    expect(episodes.map((ep) => ep.hasTranscript)).toEqual([true, true, false])
    expect(episodes[0].durationSec).toBeGreaterThan(0)

    // 播放路径：本地导入单集走 catchword://media 协议时解析到真实音频文件
    expect(resolveLocalMediaPath(episodes[0].id)).toBe(join(folder, '01－A Puma at Large.mp3'))

    const lrcTranscript = await getTranscript(episodes[0].id)
    expect(lrcTranscript).toMatchObject({ source: 'feed', format: 'lrc' })
    expect(lrcTranscript.cues[0]).toMatchObject({ startMs: 680, endMs: 2360, text: 'Lesson 1' })
    expect(lrcTranscript.cues).toHaveLength(3)

    const srtTranscript = await getTranscript(episodes[1].id)
    expect(srtTranscript).toMatchObject({ source: 'feed', format: 'srt' })
    expect(srtTranscript.cues).toHaveLength(2)

    const noSub = await getTranscript(episodes[2].id)
    expect(noSub.cues).toEqual([])
    expect(noSub.source).toBeNull()

    // 重复导入同一目录：更新而不重复建节目 / 单集，保留已听状态
    const again = importLocalPaths([folder])
    expect(again.totalEpisodes).toBe(3)
    expect(listPodcasts()).toHaveLength(1)
    expect(listEpisodes(podcasts[0].id)).toHaveLength(3)
  })

  it('只选音频文件时也会自动配对同目录同名 LRC；多个目录各建一个节目', () => {
    const dir = setup()
    const folderA = join(dir, 'A')
    const folderB = join(dir, 'B')
    mkdirSync(folderA)
    mkdirSync(folderB)
    writeFileSync(join(folderA, 'lesson-01.mp3'), Buffer.from('a'))
    writeFileSync(join(folderA, 'lesson-01.lrc'), LRC, 'utf8')
    writeFileSync(join(folderB, 'track.mp3'), Buffer.from('b'))

    const summary = importLocalPaths([join(folderA, 'lesson-01.mp3'), join(folderB, 'track.mp3')])
    expect(summary.podcasts).toHaveLength(2)
    expect(summary.totalEpisodes).toBe(2)
    expect(summary.totalWithTranscript).toBe(1)
    expect(listPodcasts().map((item) => item.source)).toEqual(['local', 'local'])
  })

  it('本地标题去掉开头序号；没有音频时报 E_VALIDATION', () => {
    expect(localEpisodeTitle('01－A Puma at Large.mp3')).toBe('A Puma at Large')
    expect(localEpisodeTitle('12 - Life on a Desert Island.flac')).toBe('Life on a Desert Island')
    expect(localEpisodeTitle('No Prefix.mp3')).toBe('No Prefix')

    const dir = setup()
    const empty = join(dir, 'empty')
    mkdirSync(empty)
    writeFileSync(join(empty, 'notes.txt'), 'x')
    let error: unknown = null
    try {
      importLocalPaths([empty])
    } catch (err) {
      error = err
    }
    expect(error).toBeInstanceOf(AppError)
    expect((error as AppError).code).toBe('E_VALIDATION')
  })
})
