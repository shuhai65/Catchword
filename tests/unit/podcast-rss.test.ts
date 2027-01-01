import { createHash } from 'node:crypto'
import { describe, expect, it } from 'vitest'
import {
  appleLookupUrl,
  classifyFeedInput,
  extractApplePodcastId,
  extractXiaoyuzhouFeedUrl,
  extractYoutubeChannelId,
  youtubeChannelFeedUrl,
  youtubeFeedUrl,
} from '../../src/shared/podcast/feed-resolver'
import { sha1Hex } from '../../src/shared/podcast/hash'
import { parseDate, parseDuration, parseFeed, stableId, stripHtml } from '../../src/shared/podcast/rss-parser'
import { AppError } from '../../src/shared/errors'

const RSS = `<?xml version="1.0" encoding="UTF-8"?>
<rss version="2.0" xmlns:itunes="http://www.itunes.com/dtds/podcast-1.0.dtd" xmlns:podcast="https://podcastindex.org/namespace/1.0" xmlns:media="http://search.yahoo.com/mrss/">
  <channel>
    <title>Test Show</title>
    <itunes:author>Jane Doe</itunes:author>
    <description><![CDATA[<p>A show about <b>testing</b>.</p>]]></description>
    <link>https://example.com/show</link>
    <language>en</language>
    <itunes:image href="https://example.com/cover.jpg" />
    <item>
      <title>Episode One</title>
      <description>First &amp; best</description>
      <enclosure url="https://cdn.example.com/ep1.mp3" type="audio/mpeg" length="12345" />
      <guid isPermaLink="false">ep-001</guid>
      <pubDate>Tue, 10 Jun 2025 12:00:00 GMT</pubDate>
      <itunes:duration>1:02:03</itunes:duration>
      <link>https://example.com/ep1</link>
      <podcast:transcript url="https://example.com/ep1.vtt" type="text/vtt" />
    </item>
    <item>
      <title>Episode Two</title>
      <enclosure url="https://cdn.example.com/ep2.mp3" type="audio/mpeg" />
      <itunes:duration>305</itunes:duration>
      <pubDate>2025-06-17T08:30:00Z</pubDate>
    </item>
  </channel>
</rss>`

const ATOM = `<?xml version="1.0" encoding="utf-8"?>
<feed xmlns="http://www.w3.org/2005/Atom">
  <title>Atom Show</title>
  <subtitle>Atom description</subtitle>
  <author><name>Atom Author</name></author>
  <logo>https://example.com/logo.png</logo>
  <link rel="alternate" href="https://example.com/atom" />
  <entry>
    <id>tag:example.com,2025:1</id>
    <title>Atom Episode</title>
    <published>2025-05-01T00:00:00Z</published>
    <summary>Summary text</summary>
    <link rel="enclosure" type="audio/mpeg" href="https://cdn.example.com/a.mp3" />
  </entry>
</feed>`

const YOUTUBE = `<?xml version="1.0"?>
<feed xmlns="http://www.w3.org/2005/Atom" xmlns:media="http://search.yahoo.com/mrss/">
  <title>YT Channel</title>
  <entry>
    <id>yt:video:1</id>
    <title>Full video</title>
    <published>2025-01-01T00:00:00Z</published>
    <link rel="alternate" href="https://www.youtube.com/watch?v=1" />
    <media:content url="https://cdn.example.com/1.m4a" type="audio/mp4" />
  </entry>
  <entry>
    <id>yt:video:2</id>
    <title>Short</title>
    <published>2025-01-02T00:00:00Z</published>
    <link rel="alternate" href="https://www.youtube.com/shorts/2" />
    <media:content url="https://cdn.example.com/2.m4a" type="audio/mp4" />
  </entry>
</feed>`

function expectCode(fn: () => unknown, code: string): void {
  try {
    fn()
  } catch (err) {
    expect(err).toBeInstanceOf(AppError)
    expect((err as AppError).code).toBe(code)
    return
  }
  throw new Error(`expected AppError ${code}`)
}

describe('sha1Hex（纯 JS 哈希）', () => {
  it('与标准向量一致', () => {
    expect(sha1Hex('')).toBe('da39a3ee5e6b4b0d3255bfef95601890afd80709')
    expect(sha1Hex('abc')).toBe('a9993e364706816aba3e25717850c26c9cd0d89d')
    expect(sha1Hex('abcdbcdecdefdefgefghfghighijhijkijkljklmklmnlmnomnopnopq')).toBe(
      '84983e441c3bd26ebaae4aa1f95129e5e54670f1',
    )
  })

  it('多字节 UTF-8 与 Node crypto 一致', () => {
    for (const text of ['中文测试', 'Catchword — 听与读，都摘下来', 'a'.repeat(200)]) {
      const expected = createHash('sha1').update(text, 'utf8').digest('hex')
      expect(sha1Hex(text)).toBe(expected)
    }
  })
})

describe('RSS / Atom 解析（parseFeed）', () => {
  it('解析 RSS 2.0：节目与单集字段、稳定 id、字幕地址', () => {
    const feed = parseFeed(RSS, { source: 'rss', feedUrl: 'https://example.com/feed.xml' })
    expect(feed.podcastId).toBe(stableId('https://example.com/feed.xml'))
    expect(feed.title).toBe('Test Show')
    expect(feed.author).toBe('Jane Doe')
    expect(feed.artworkUrl).toBe('https://example.com/cover.jpg')
    expect(feed.description).toBe('A show about testing.')
    expect(feed.siteUrl).toBe('https://example.com/show')
    expect(feed.language).toBe('en')
    expect(feed.episodes).toHaveLength(2)

    const first = feed.episodes[0]
    expect(first.id).toBe(stableId(`${feed.podcastId}|ep-001`))
    expect(first.title).toBe('Episode One')
    expect(first.description).toBe('First & best')
    expect(first.audioUrl).toBe('https://cdn.example.com/ep1.mp3')
    expect(first.pageUrl).toBe('https://example.com/ep1')
    expect(first.durationSec).toBe(3723)
    expect(first.publishedAt).toBe('2025-06-10T12:00:00.000Z')
    expect(first.transcriptUrl).toBe('https://example.com/ep1.vtt')
    expect(first.transcriptType).toBe('text/vtt')
    expect(first.artworkUrl).toBe('https://example.com/cover.jpg')

    const second = feed.episodes[1]
    expect(second.id).toBe(stableId(`${feed.podcastId}|https://cdn.example.com/ep2.mp3`))
    expect(second.durationSec).toBe(305)
    expect(second.publishedAt).toBe('2025-06-17T08:30:00.000Z')
    expect(second.artworkUrl).toBe('https://example.com/cover.jpg')
  })

  it('同一 feed 重复解析得到相同 id（稳定）', () => {
    const a = parseFeed(RSS, { source: 'rss', feedUrl: 'https://example.com/feed.xml' })
    const b = parseFeed(RSS, { source: 'rss', feedUrl: 'https://example.com/feed.xml' })
    expect(a.episodes.map((ep) => ep.id)).toEqual(b.episodes.map((ep) => ep.id))
  })

  it('解析 Atom：作者、封面、单集与 enclosure 音频地址', () => {
    const feed = parseFeed(ATOM, { source: 'rss', feedUrl: 'https://example.com/atom.xml' })
    expect(feed.title).toBe('Atom Show')
    expect(feed.author).toBe('Atom Author')
    expect(feed.artworkUrl).toBe('https://example.com/logo.png')
    expect(feed.description).toBe('Atom description')
    expect(feed.siteUrl).toBe('https://example.com/atom')
    expect(feed.episodes).toHaveLength(1)
    expect(feed.episodes[0].title).toBe('Atom Episode')
    expect(feed.episodes[0].audioUrl).toBe('https://cdn.example.com/a.mp3')
    expect(feed.episodes[0].publishedAt).toBe('2025-05-01T00:00:00.000Z')
    expect(feed.episodes[0].id).toBe(stableId(`${feed.podcastId}|tag:example.com,2025:1`))
  })

  it('YouTube 源过滤 Shorts 条目', () => {
    const feed = parseFeed(YOUTUBE, { source: 'youtube', feedUrl: 'https://www.youtube.com/feeds/videos.xml?channel_id=x' })
    expect(feed.episodes).toHaveLength(1)
    expect(feed.episodes[0].title).toBe('Full video')
    expect(feed.episodes[0].audioUrl).toBe('https://cdn.example.com/1.m4a')
  })

  it('字段缺失容错：默认标题、无音频条目跳过、无日期为空串', () => {
    const xml = `<rss><channel><title></title><item><enclosure url="https://x/a.mp3"/></item><item><title>No audio</title></item><item></item></channel></rss>`
    const feed = parseFeed(xml, { source: 'rss', feedUrl: 'https://x/feed' })
    expect(feed.title).toBe('未命名节目')
    expect(feed.author).toBe('rss')
    expect(feed.episodes.map((ep) => ep.title)).toEqual(['未命名单集', 'No audio'])
    expect(feed.episodes[0].publishedAt).toBe('')
  })

  it('返回网页 HTML → E_FEED_NOT_RSS；非 feed 结构 → E_FEED_PARSE', () => {
    expectCode(() => parseFeed('<html><body>403</body></html>', { source: 'rss', feedUrl: 'https://x' }), 'E_FEED_NOT_RSS')
    expectCode(() => parseFeed('<!DOCTYPE html><p>x</p>', { source: 'rss', feedUrl: 'https://x' }), 'E_FEED_NOT_RSS')
    expectCode(() => parseFeed('<notafeed><x/></notafeed>', { source: 'rss', feedUrl: 'https://x' }), 'E_FEED_PARSE')
    expectCode(() => parseFeed('', { source: 'rss', feedUrl: 'https://x' }), 'E_FEED_PARSE')
  })
})

describe('解析辅助函数', () => {
  it('parseDuration：秒数 / MM:SS / HH:MM:SS / 非法值', () => {
    expect(parseDuration('305')).toBe(305)
    expect(parseDuration('305.6')).toBe(306)
    expect(parseDuration('05:07')).toBe(307)
    expect(parseDuration('1:02:03')).toBe(3723)
    expect(parseDuration('')).toBe(0)
    expect(parseDuration('abc')).toBe(0)
  })

  it('parseDate：RFC 822 / ISO 8601（无时区按 UTC）/ 非法值', () => {
    expect(parseDate('Tue, 10 Jun 2025 12:00:00 GMT')).toBe('2025-06-10T12:00:00.000Z')
    expect(parseDate('2025-06-17T08:30:00Z')).toBe('2025-06-17T08:30:00.000Z')
    expect(parseDate('2025-06-17T08:30:00')).toBe('2025-06-17T08:30:00.000Z')
    expect(parseDate('not a date')).toBe('')
    expect(parseDate('')).toBe('')
  })

  it('stripHtml：去脚本/样式、换行、实体、压缩空行', () => {
    expect(stripHtml('<p>Hello</p><script>x()</script><p>World &amp; more</p>')).toBe('Hello\nWorld & more')
    expect(stripHtml('a<br/>b<br>c&nbsp;d')).toBe('a\nb\nc d')
    expect(stripHtml('')).toBe('')
  })
})

describe('链接分类与解析（纯函数）', () => {
  it('classifyFeedInput：Apple / 小宇宙 / YouTube / RSS / 非法输入', () => {
    expect(classifyFeedInput('https://podcasts.apple.com/cn/podcast/id123?i=1')).toEqual({
      kind: 'apple',
      url: 'https://podcasts.apple.com/cn/podcast/id123?i=1',
    })
    expect(classifyFeedInput('https://www.xiaoyuzhoufm.com/podcast/abc').kind).toBe('xiaoyuzhou')
    expect(classifyFeedInput('https://www.youtube.com/@foo').kind).toBe('youtube')
    expect(classifyFeedInput('@foo')).toEqual({ kind: 'youtube', url: 'https://www.youtube.com/@foo' })
    expect(classifyFeedInput('https://example.com/feed.xml')).toEqual({ kind: 'rss', url: 'https://example.com/feed.xml' })
    expectCode(() => classifyFeedInput(''), 'E_VALIDATION')
    expectCode(() => classifyFeedInput('example.com/feed'), 'E_VALIDATION')
  })

  it('Apple / 小宇宙 / YouTube 解析辅助', () => {
    expect(extractApplePodcastId('https://podcasts.apple.com/cn/podcast/id123456?i=1000')).toBe('123456')
    expect(extractApplePodcastId('https://podcasts.apple.com/cn/podcast/foo')).toBeNull()
    expect(appleLookupUrl('42')).toBe('https://itunes.apple.com/lookup?id=42&entity=podcast')
    expect(extractXiaoyuzhouFeedUrl('<a href="https://feed.xyzfm.space/abcd1234">RSS</a>')).toBe(
      'https://feed.xyzfm.space/abcd1234',
    )
    expect(extractXiaoyuzhouFeedUrl('<html></html>')).toBeNull()
    expect(extractYoutubeChannelId('<script>{"channelId":"UC1234567890123456789012"}</script>')).toBe(
      'UC1234567890123456789012',
    )
    expect(extractYoutubeChannelId('<html></html>')).toBeNull()
    expect(youtubeFeedUrl('https://www.youtube.com/playlist?list=PLabc123')).toEqual({
      feedUrl: 'https://www.youtube.com/feeds/videos.xml?playlist_id=PLabc123',
    })
    expect(youtubeFeedUrl('https://www.youtube.com/channel/UC1234567890123456789012')).toEqual({
      feedUrl: 'https://www.youtube.com/feeds/videos.xml?channel_id=UC1234567890123456789012',
    })
    expect(youtubeFeedUrl('https://www.youtube.com/watch?v=abc')).toEqual({ error: 'single-video' })
    expect(youtubeFeedUrl('https://www.youtube.com/@foo')).toEqual({ needsChannelPage: true })
    expect(youtubeChannelFeedUrl('UC1')).toBe('https://www.youtube.com/feeds/videos.xml?channel_id=UC1')
  })
})
