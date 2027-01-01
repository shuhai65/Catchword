/**
 * 推荐订阅服务（M9 · T-906）：把内置推荐列表与数据库里的已订阅节目合并，
 * 返回每个推荐项是否已订阅以及对应节目 id（供播客页「推荐订阅」面板展示）。
 */
import { getDb } from '../../db/connection'
import { PODCAST_RECOMMENDATIONS, normalizeFeedUrl } from '../../../shared/podcast/recommendations'
import type { PodcastRecommendationView } from '../../../shared/podcast/recommendations'

interface PodcastFeedRow {
  id: string
  feed_url: string
}

/** 推荐列表 + 订阅状态（本地导入的 local:// 节目不参与匹配） */
export function listRecommendations(): PodcastRecommendationView[] {
  const rows = getDb()
    .prepare('SELECT id, feed_url FROM podcasts')
    .all() as unknown as PodcastFeedRow[]
  const byFeed = new Map<string, string>()
  for (const row of rows) {
    if (row.feed_url.startsWith('local://')) continue
    byFeed.set(normalizeFeedUrl(row.feed_url), row.id)
  }
  return PODCAST_RECOMMENDATIONS.map((item) => {
    const podcastId = byFeed.get(normalizeFeedUrl(item.feedUrl)) ?? null
    return { ...item, subscribed: podcastId !== null, podcastId }
  })
}
