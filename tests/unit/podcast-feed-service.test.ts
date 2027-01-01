import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { closeDb, getDb, initDb } from '../../src/main/db/connection'
import { setHttpFetchForTest, type HttpFetch } from '../../src/main/services/http'
import {
  addPodcast,
  getEpisodeDetail,
  listEpisodes,
  listPodcasts,
  previewFeed,
  refreshPodcasts,
  removePodcast,
  resolveFeed,
} from '../../src/main/services/podcast/feed-service'
import { AppError } from '../../src/shared/errors'

const FEED_URL = 'https://example.com/feed.xml'
const APPLE_URL = 'https://podcasts.apple.com/cn/podcast/id42?i=1'

interface FeedEpisode {
  guid: string
  title: string
  date: string
  transcript?: boolean
}

function rssXml(episodes: FeedEpisode[]): string {
  const items = episodes
    .map(
      (ep) =>
        `<item><title>${ep.title}</title><guid>${ep.guid}</guid>` +
        `<enclosure url="https://cdn.example.com/${ep.guid}.mp3" type="audio/mpeg"/>` +
        `<pubDate>${ep.date}</pubDate>` +
        (ep.transcript ? `<podcast:transcript url="https://example.com/${ep.guid}.vtt" type="text/vtt"/>` : '') +
        `</item>`,
    )
    .join('')
  return (
    `<?xml version="1.0"?><rss version="2.0" xmlns:itunes="http://www.itunes.com/dtds/podcast-1.0.dtd" ` +
    `xmlns:podcast="https://podcastindex.org/namespace/1.0"><channel><title>Test Show</title>` +
    `<itunes:author>Jane</itunes:author>${items}</channel></rss>`
  )
}

const EP1: FeedEpisode = { guid: 'g1', title: 'Ep 1', date: 'Tue, 10 Jun 2025 12:00:00 GMT', transcript: true }
const EP2: FeedEpisode = { guid: 'g2', title: 'Ep 2', date: 'Tue, 17 Jun 2025 12:00:00 GMT' }
const EP3: FeedEpisode = { guid: 'g3', title: 'Ep 3', date: 'Tue, 24 Jun 2025 12:00:00 GMT' }

let dir = ''

function setup(fetchImpl: HttpFetch): void {
  dir = mkdtempSync(join(tmpdir(), 'catchword-feed-'))
  initDb(join(dir, 'catchword.db'))
  setHttpFetchForTest(fetchImpl)
}

afterEach(() => {
  setHttpFetchForTest(null)
  closeDb()
  if (dir !== '') {
    rmSync(dir, { recursive: true, force: true })
    dir = ''
  }
})

describe('订阅解析与入库（feed-service）', () => {
  it('previewFeed 只解析不写库；addPodcast 写入节目与单集，重复订阅幂等', async () => {
    const xml = rssXml([EP1, EP2])
    setup(async () => new Response(xml, { status: 200, headers: { etag: 'W/"v1"' } }))

    const preview = await previewFeed(FEED_URL)
    expect(preview).toMatchObject({ feedUrl: FEED_URL, source: 'rss', title: 'Test Show', author: 'Jane', episodeCount: 2 })
    expect(listPodcasts()).toHaveLength(0)

    const podcast = await addPodcast(FEED_URL)
    expect(podcast.title).toBe('Test Show')
    expect(podcast.episodeCount).toBe(2)
    expect(podcast.unplayedCount).toBe(2)
    expect(listPodcasts()).toHaveLength(1)

    const episodes = listEpisodes(podcast.id)
    expect(episodes.map((ep) => ep.title)).toEqual(['Ep 2', 'Ep 1'])
    const ep1 = episodes.find((ep) => ep.title === 'Ep 1')
    expect(ep1?.hasTranscript).toBe(true)
    expect(episodes[0].hasTranscript).toBe(false)
    expect(episodes[0].played).toBe(false)

    const again = await addPodcast(FEED_URL)
    expect(again.id).toBe(podcast.id)
    expect(listPodcasts()).toHaveLength(1)
    expect(listEpisodes(podcast.id)).toHaveLength(2)
  })

  it('刷新：304 只更新刷新时间；200 合并新单集并保留已听标记', async () => {
    let mode: 'v1' | 'not-modified' | 'v2' = 'v1'
    setup(async (_url, init) => {
      const headers = (init?.headers ?? {}) as Record<string, string>
      if (mode === 'not-modified') {
        expect(headers['If-None-Match']).toBe('W/"v1"')
        return new Response(null, { status: 304 })
      }
      if (mode === 'v2') return new Response(rssXml([EP1, EP2, EP3]), { status: 200, headers: { etag: 'W/"v2"' } })
      return new Response(rssXml([EP1, EP2]), { status: 200, headers: { etag: 'W/"v1"' } })
    })

    const podcast = await addPodcast(FEED_URL)
    const ep1 = listEpisodes(podcast.id).find((ep) => ep.title === 'Ep 1')
    expect(ep1).toBeDefined()
    getDb()
      .prepare("UPDATE episodes SET played = 1, played_at = '2026-12-27T00:00:00.000Z' WHERE id = ?")
      .run(ep1!.id)

    mode = 'not-modified'
    const notModified = await refreshPodcasts()
    expect(notModified.updated).toBe(0)
    expect(listEpisodes(podcast.id)).toHaveLength(2)
    expect(listPodcasts()[0].lastFetchedAt).not.toBe('')

    mode = 'v2'
    const updated = await refreshPodcasts(podcast.id)
    expect(updated.updated).toBe(1)
    const after = listEpisodes(podcast.id)
    expect(after.map((ep) => ep.title)).toEqual(['Ep 3', 'Ep 2', 'Ep 1'])
    const ep1After = after.find((ep) => ep.id === ep1!.id)
    expect(ep1After?.played).toBe(true)
    expect(ep1After?.playedAt).toBe('2026-12-27T00:00:00.000Z')
    expect(listPodcasts()[0].unplayedCount).toBe(2)
  })

  it('Apple Podcasts 链接：lookup 得到 feed 地址，source 记为 apple', async () => {
    const xml = rssXml([EP1])
    setup(async (url) => {
      if (url.startsWith('https://itunes.apple.com/lookup')) {
        return new Response(JSON.stringify({ results: [{ feedUrl: FEED_URL }] }), {
          status: 200,
          headers: { 'content-type': 'application/json' },
        })
      }
      return new Response(xml, { status: 200 })
    })

    await expect(resolveFeed(APPLE_URL)).resolves.toEqual({ feedUrl: FEED_URL, source: 'apple' })
    const podcast = await addPodcast(APPLE_URL)
    expect(podcast.source).toBe('apple')
    expect(podcast.episodeCount).toBe(1)
  })

  it('单集详情：含进度；取消订阅级联删除单集', async () => {
    const xml = rssXml([EP1])
    setup(async () => new Response(xml, { status: 200 }))
    const podcast = await addPodcast(FEED_URL)
    const episode = listEpisodes(podcast.id)[0]
    expect(getEpisodeDetail(episode.id)).toMatchObject({ episode: { id: episode.id, title: 'Ep 1' }, progress: null })

    expect(removePodcast(podcast.id)).toEqual({ removed: true })
    expect(listPodcasts()).toHaveLength(0)
    const left = getDb().prepare('SELECT COUNT(*) AS c FROM episodes').get() as unknown as { c: number }
    expect(left.c).toBe(0)
    expect(() => getEpisodeDetail(episode.id)).toThrowError(AppError)
  })

  it('错误处理：HTML 源 / 网络异常 / HTTP 错误 / 非法链接 / 不存在的节目', async () => {
    setup(async () => new Response('<html>403</html>', { status: 200 }))
    await expect(previewFeed(FEED_URL)).rejects.toMatchObject({ code: 'E_FEED_NOT_RSS' })

    setHttpFetchForTest(async () => {
      throw new TypeError('fetch failed')
    })
    await expect(previewFeed(FEED_URL)).rejects.toMatchObject({ code: 'E_FEED_NETWORK' })

    setHttpFetchForTest(async () => new Response('nope', { status: 404 }))
    await expect(previewFeed(FEED_URL)).rejects.toMatchObject({ code: 'E_FEED_NETWORK' })

    await expect(previewFeed('not a url')).rejects.toMatchObject({ code: 'E_VALIDATION' })
    await expect(refreshPodcasts('missing')).rejects.toMatchObject({ code: 'E_VALIDATION' })
    expect(() => removePodcast('missing')).toThrowError(AppError)
    expect(() => listEpisodes('missing')).toThrowError(AppError)
  })
})
