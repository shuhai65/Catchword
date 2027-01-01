/**
 * 播客推荐订阅（M9 · T-906，见 docs/01-product.md §8.3、docs/04-contracts.md §10.1）：
 * 内置精选英文播客（RSS 直链），用户在播客页一键订阅，无需自己找链接。
 * 纯数据与纯函数（不依赖 electron / node），供主进程计算订阅状态与渲染层展示共用。
 */

export type RecommendationCategoryId = 'learning' | 'news' | 'speaking'

export interface RecommendationCategory {
  id: RecommendationCategoryId
  label: string
  hint: string
}

export interface PodcastRecommendation {
  id: string
  title: string
  publisher: string
  category: RecommendationCategoryId
  /** 口音：英音 / 美音 / 多口音 */
  accent: string
  /** 难度（CEFR 近似）：如 B1–B2 */
  level: string
  /** 单集时长与更新频率 */
  format: string
  /** 中文简介（一句话，说明适合练什么） */
  description: string
  /** RSS 直链（2027-01-01 实测可用，返回 200 且含最新单集） */
  feedUrl: string
}

/** 推荐订阅视图：附带该播客是否已订阅与对应节目 id */
export interface PodcastRecommendationView extends PodcastRecommendation {
  subscribed: boolean
  podcastId: string | null
}

export const RECOMMENDATION_CATEGORIES: readonly RecommendationCategory[] = [
  {
    id: 'learning',
    label: '教学精听',
    hint: 'BBC Learning English 系列：短小清晰、英音标准，适合每天精听',
  },
  { id: 'news', label: '新闻泛听', hint: '真实新闻与深度报道，语速更快，适合进阶磨耳朵' },
  { id: 'speaking', label: '口语与兴趣', hint: '地道口语、演讲与长谈，保持学习兴趣' },
]

export const PODCAST_RECOMMENDATIONS: readonly PodcastRecommendation[] = [
  {
    id: 'bbc-6-minute-english',
    title: '6 Minute English',
    publisher: 'BBC Learning English',
    category: 'learning',
    accent: '英音',
    level: 'B1–B2',
    format: '约 6 分钟/集 · 每周更新',
    description:
      '每集围绕一个话题聊 6 分钟，英音清晰、语速适中，是 BBC 最经典的英语学习播客，适合每日精听。',
    feedUrl: 'https://podcasts.files.bbci.co.uk/p02pc9tn.rss',
  },
  {
    id: 'bbc-learning-english-from-the-news',
    title: 'Learning English from the News',
    publisher: 'BBC Learning English',
    category: 'learning',
    accent: '英音',
    level: 'B1–B2',
    format: '约 8 分钟/集 · 每周更新',
    description: '用真实新闻讲关键词和表达，比纯教学更有信息量，适合在时事语境里记词。',
    feedUrl: 'https://podcasts.files.bbci.co.uk/p05hw4bq.rss',
  },
  {
    id: 'bbc-learning-english-conversations',
    title: 'Learning English Conversations（原 The English We Speak）',
    publisher: 'BBC Learning English',
    category: 'learning',
    accent: '英音',
    level: 'B1',
    format: '约 3 分钟/集 · 每周更新',
    description: '每集 3 分钟讲一个地道口语表达或俚语，碎片时间就能听完。',
    feedUrl: 'https://podcasts.files.bbci.co.uk/p02pc9zn.rss',
  },
  {
    id: 'bbc-learning-english-vocabulary',
    title: 'Learning English Vocabulary',
    publisher: 'BBC Learning English',
    category: 'learning',
    accent: '英音',
    level: 'B1–B2',
    format: '约 5 分钟/集 · 每周更新',
    description: '构词法、易混词与学术词汇，适合系统补词汇短板。',
    feedUrl: 'https://podcasts.files.bbci.co.uk/p02pc9xz.rss',
  },
  {
    id: 'bbc-learning-english-for-work',
    title: 'Learning English For Work',
    publisher: 'BBC Learning English',
    category: 'learning',
    accent: '英音',
    level: 'B1–B2',
    format: '约 5 分钟/集 · 每周更新',
    description: '职场场景英语：会议、邮件、面试里的常用表达。',
    feedUrl: 'https://podcasts.files.bbci.co.uk/p0h6ffwg.rss',
  },
  {
    id: 'bbc-global-news-podcast',
    title: 'Global News Podcast',
    publisher: 'BBC World Service',
    category: 'news',
    accent: '英音',
    level: 'B2–C1',
    format: '约 30 分钟/集 · 每日更新',
    description: '每天一集全球新闻合集，信息密度高，适合进阶泛听。',
    feedUrl: 'https://podcasts.files.bbci.co.uk/p02nq0gn.rss',
  },
  {
    id: 'npr-up-first',
    title: 'Up First',
    publisher: 'NPR',
    category: 'news',
    accent: '美音',
    level: 'B2',
    format: '约 15 分钟/集 · 工作日更新',
    description: '每早 15 分钟速览美国与全球头条，美音清晰，节奏明快。',
    feedUrl: 'https://feeds.npr.org/510318/podcast.xml',
  },
  {
    id: 'nyt-the-daily',
    title: 'The Daily',
    publisher: 'The New York Times',
    category: 'news',
    accent: '美音',
    level: 'B2–C1',
    format: '约 25 分钟/集 · 工作日更新',
    description: '每集深挖一个新闻故事，叙事性强，适合练长段听力。',
    feedUrl: 'https://feeds.simplecast.com/54nAGcIl',
  },
  {
    id: 'all-ears-english',
    title: 'All Ears English Podcast',
    publisher: 'All Ears English',
    category: 'speaking',
    accent: '美音',
    level: 'B1–B2',
    format: '约 15 分钟/集 · 每日更新',
    description: '美式日常口语与地道表达，双人对话轻松，适合练口语反应。',
    feedUrl: 'https://feeds.megaphone.fm/allearsenglish',
  },
  {
    id: 'ted-talks-daily',
    title: 'TED Talks Daily',
    publisher: 'TED',
    category: 'speaking',
    accent: '多口音',
    level: 'B2–C1',
    format: '约 10–20 分钟/集 · 每日更新',
    description: '各领域演讲，练不同口音与观点表达，拓展表达素材。',
    feedUrl: 'https://feeds.acast.com/public/shows/67587e77c705e441797aff96',
  },
  {
    id: 'lukes-english-podcast',
    title: "Luke's English Podcast",
    publisher: 'Luke Thompson',
    category: 'speaking',
    accent: '英音',
    level: 'B2+',
    format: '约 30–60 分钟/集 · 每周更新',
    description: '英音长谈，幽默随性，适合通勤或做家务时磨耳朵。',
    feedUrl: 'https://feeds.acast.com/public/shows/62b0ada25c7ea10012f541cb',
  },
  {
    id: 'culips-everyday-english',
    title: 'Culips Everyday English Podcast',
    publisher: 'Culips',
    category: 'speaking',
    accent: '北美口音',
    level: 'B1–B2',
    format: '约 20 分钟/集 · 每周更新',
    description: '分难度等级的日常对话讲解，先聊再拆解地道表达。',
    feedUrl: 'https://esl.culips.com/feed/podcast/',
  },
]

/**
 * 归一化 feed 地址用于比较是否已订阅：
 * 忽略协议（http/https）、主机大小写、默认端口、末尾斜杠差异。
 */
export function normalizeFeedUrl(url: string): string {
  const trimmed = url.trim()
  try {
    const parsed = new URL(trimmed)
    const host = parsed.hostname.toLowerCase()
    const port =
      parsed.port && parsed.port !== '80' && parsed.port !== '443' ? `:${parsed.port}` : ''
    const pathname = parsed.pathname.replace(/\/+$/, '')
    return `${host}${port}${pathname}${parsed.search}`.toLowerCase()
  } catch {
    return trimmed.replace(/\/+$/, '').toLowerCase()
  }
}

/** 给定 feed 地址是否已存在于已订阅列表（按归一化地址比较） */
export function isSubscribedFeed(feedUrl: string, subscribedFeedUrls: readonly string[]): boolean {
  const target = normalizeFeedUrl(feedUrl)
  return subscribedFeedUrls.some((item) => normalizeFeedUrl(item) === target)
}
