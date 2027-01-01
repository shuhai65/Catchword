import { AppError } from '../errors'
import type { PodcastFeedInput } from './types'

/**
 * 播客链接分类与解析的纯函数部分（见 docs/04-contracts.md §10.3）。
 * 需要联网的解析（Apple lookup、小宇宙页面、YouTube 频道页）在 main/services/podcast/feed-service.ts 里编排。
 */

/** 把用户粘贴的内容分类为 Apple / 小宇宙 / YouTube / RSS 直链 */
export function classifyFeedInput(raw: string): PodcastFeedInput {
  const input = raw.trim()
  if (input === '') throw new AppError('E_VALIDATION', '请输入播客链接')
  if (input.startsWith('@')) {
    return { kind: 'youtube', url: `https://www.youtube.com/${input}` }
  }
  if (!/^https?:\/\//i.test(input)) {
    throw new AppError('E_VALIDATION', '请粘贴完整链接（http/https 开头）')
  }
  if (input.includes('podcasts.apple.com')) return { kind: 'apple', url: input }
  if (input.includes('xiaoyuzhoufm.com')) return { kind: 'xiaoyuzhou', url: input }
  if (input.includes('youtube.com') || input.includes('youtu.be')) {
    return { kind: 'youtube', url: input }
  }
  return { kind: 'rss', url: input }
}

/** Apple Podcasts 链接里的节目 id（`/id123456` 或 `?id=123456`） */
export function extractApplePodcastId(url: string): string | null {
  const matched = /[?&/]id=?(?:\/)?(\d+)/.exec(url)
  return matched ? matched[1] : null
}

export function appleLookupUrl(id: string): string {
  return `https://itunes.apple.com/lookup?id=${id}&entity=podcast`
}

/** 从小宇宙节目页 HTML 里提取 RSS 地址（feed.xyzfm.space/<token>） */
export function extractXiaoyuzhouFeedUrl(html: string): string | null {
  const matched = /https:\/\/feed\.xyzfm\.space\/[A-Za-z0-9_-]+/.exec(html)
  return matched ? matched[0] : null
}

/** 从 YouTube 频道页 HTML 里提取频道 id（UC 开头 24 位） */
export function extractYoutubeChannelId(html: string): string | null {
  const patterns = [
    /"channelId":"(UC[\w-]{22})"/,
    /itemprop="channelId"\s+content="(UC[\w-]{22})"/,
    /\/channel\/(UC[\w-]{22})/,
  ]
  for (const pattern of patterns) {
    const matched = pattern.exec(html)
    if (matched) return matched[1]
  }
  return null
}

export type YoutubeFeedResult =
  | { feedUrl: string }
  | { needsChannelPage: true }
  | { error: 'single-video' }

/** YouTube 链接 → 官方频道/播放列表 feed；单个视频暂不支持，频道主页链接需要再抓一次 HTML */
export function youtubeFeedUrl(url: string): YoutubeFeedResult {
  const playlist = /[?&]list=(PL[\w-]+)/.exec(url)
  if (playlist) {
    return { feedUrl: `https://www.youtube.com/feeds/videos.xml?playlist_id=${playlist[1]}` }
  }
  const channel = /\/channel\/(UC[\w-]{22})/.exec(url)
  if (channel) {
    return { feedUrl: `https://www.youtube.com/feeds/videos.xml?channel_id=${channel[1]}` }
  }
  if (url.includes('watch?v=') || url.includes('youtu.be/')) {
    return { error: 'single-video' }
  }
  return { needsChannelPage: true }
}

export function youtubeChannelFeedUrl(channelId: string): string {
  return `https://www.youtube.com/feeds/videos.xml?channel_id=${channelId}`
}
