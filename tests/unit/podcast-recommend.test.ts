import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { closeDb, getDb, initDb } from '../../src/main/db/connection'
import { setHttpFetchForTest, type HttpFetch } from '../../src/main/services/http'
import { addPodcast } from '../../src/main/services/podcast/feed-service'
import { listRecommendations } from '../../src/main/services/podcast/recommendation-service'
import {
  PODCAST_RECOMMENDATIONS,
  RECOMMENDATION_CATEGORIES,
  isSubscribedFeed,
  normalizeFeedUrl,
} from '../../src/shared/podcast/recommendations'

let dir = ''

function setup(fetchImpl: HttpFetch = async () => new Response('', { status: 500 })): void {
  dir = mkdtempSync(join(tmpdir(), 'catchword-recommend-'))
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

const RSS = `<?xml version="1.0"?><rss version="2.0" xmlns:itunes="http://www.itunes.com/dtds/podcast-1.0.dtd"><channel>
<title>Test Show</title><itunes:author>BBC</itunes:author>
<item><title>Ep 1</title><guid>g1</guid><enclosure url="https://cdn.example.com/g1.mp3" type="audio/mpeg"/><pubDate>Tue, 10 Jun 2025 12:00:00 GMT</pubDate></item>
</channel></rss>`

describe('推荐订阅：内置数据', () => {
  it('推荐项 id / feedUrl 唯一、均为 https 直链，分类与字段完整', () => {
    expect(PODCAST_RECOMMENDATIONS.length).toBeGreaterThanOrEqual(8)
    const ids = PODCAST_RECOMMENDATIONS.map((item) => item.id)
    const feeds = PODCAST_RECOMMENDATIONS.map((item) => item.feedUrl)
    expect(new Set(ids).size).toBe(ids.length)
    expect(new Set(feeds).size).toBe(feeds.length)
    const categoryIds = new Set(RECOMMENDATION_CATEGORIES.map((item) => item.id))
    for (const item of PODCAST_RECOMMENDATIONS) {
      expect(item.feedUrl.startsWith('https://')).toBe(true)
      expect(item.title.trim()).not.toBe('')
      expect(item.publisher.trim()).not.toBe('')
      expect(item.accent.trim()).not.toBe('')
      expect(item.level.trim()).not.toBe('')
      expect(item.format.trim()).not.toBe('')
      expect(item.description.trim()).not.toBe('')
      expect(categoryIds.has(item.category)).toBe(true)
    }
    // 每个分类至少有一个推荐
    for (const category of RECOMMENDATION_CATEGORIES) {
      expect(PODCAST_RECOMMENDATIONS.some((item) => item.category === category.id)).toBe(true)
    }
    // 至少包含 BBC 6 Minute English
    expect(PODCAST_RECOMMENDATIONS.some((item) => item.title === '6 Minute English')).toBe(true)
  })
})

describe('推荐订阅：订阅状态匹配', () => {
  it('normalizeFeedUrl 忽略协议、主机大小写、默认端口与末尾斜杠', () => {
    expect(normalizeFeedUrl('https://Podcasts.Files.BBCI.co.uk/p02pc9tn.rss')).toBe(
      'podcasts.files.bbci.co.uk/p02pc9tn.rss',
    )
    expect(normalizeFeedUrl('http://podcasts.files.bbci.co.uk/p02pc9tn.rss/')).toBe(
      'podcasts.files.bbci.co.uk/p02pc9tn.rss',
    )
    expect(normalizeFeedUrl('https://example.com:443/feed.xml')).toBe('example.com/feed.xml')
    expect(normalizeFeedUrl('https://example.com:8443/feed.xml')).toBe('example.com:8443/feed.xml')
    expect(normalizeFeedUrl('https://example.com/feed?x=1')).toBe('example.com/feed?x=1')
    expect(normalizeFeedUrl('not a url/')).toBe('not a url')
  })

  it('isSubscribedFeed 按归一化地址比较', () => {
    const feed = 'https://podcasts.files.bbci.co.uk/p02pc9tn.rss'
    expect(isSubscribedFeed(feed, [])).toBe(false)
    expect(isSubscribedFeed(feed, ['https://PODCASTS.files.bbci.co.uk/p02pc9tn.rss/'])).toBe(true)
    expect(isSubscribedFeed(feed, ['http://podcasts.files.bbci.co.uk/p02pc9tn.rss'])).toBe(true)
    expect(isSubscribedFeed(feed, ['https://podcasts.files.bbci.co.uk/p02pc9zn.rss'])).toBe(false)
  })

  it('未订阅任何节目时全部 subscribed=false；订阅推荐源后对应项变为已订阅', async () => {
    setup(async () => new Response(RSS, { status: 200 }))
    const first = PODCAST_RECOMMENDATIONS[0]
    expect(first).toBeDefined()
    if (!first) return

    const before = listRecommendations()
    expect(before).toHaveLength(PODCAST_RECOMMENDATIONS.length)
    expect(before.every((item) => !item.subscribed && item.podcastId === null)).toBe(true)

    // 本地导入节目（local://）不参与推荐匹配
    getDb()
      .prepare(
        "INSERT INTO podcasts (id, feed_url, title, source) VALUES ('local-1', 'local://C:/audio', '本地节目', 'rss')",
      )
      .run()

    const podcast = await addPodcast(first.feedUrl)
    const after = listRecommendations()
    const matched = after.find((item) => item.id === first.id)
    expect(matched?.subscribed).toBe(true)
    expect(matched?.podcastId).toBe(podcast.id)
    const others = after.filter((item) => item.id !== first.id)
    expect(others.every((item) => !item.subscribed)).toBe(true)
    expect(after.some((item) => item.podcastId === 'local-1')).toBe(false)

    // 取消订阅后回到未订阅
    getDb().prepare('DELETE FROM podcasts WHERE id = ?').run(podcast.id)
    const removed = listRecommendations().find((item) => item.id === first.id)
    expect(removed?.subscribed).toBe(false)
    expect(removed?.podcastId).toBeNull()
  })
})
