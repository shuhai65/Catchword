import { getDb } from '../../db/connection'
import { AppError } from '../../../shared/errors'
import {
  appleLookupUrl,
  classifyFeedInput,
  extractApplePodcastId,
  extractXiaoyuzhouFeedUrl,
  extractYoutubeChannelId,
  youtubeChannelFeedUrl,
  youtubeFeedUrl,
} from '../../../shared/podcast/feed-resolver'
import { parseFeed } from '../../../shared/podcast/rss-parser'
import type {
  Episode,
  EpisodeDetail,
  EpisodeProgress,
  ParsedEpisode,
  ParsedFeed,
  Podcast,
  PodcastFeedPreview,
  PodcastSource,
} from '../../../shared/podcast/types'
import { httpFetch } from '../http'
import { log } from '../logger'

const FETCH_TIMEOUT_MS = 20_000
const USER_AGENT = 'Catchword/0.1 (podcast client)'
const FEED_ACCEPT = 'application/rss+xml, application/atom+xml, application/xml, text/xml, */*'
const HTML_ACCEPT = 'text/html,application/xhtml+xml'
const SOURCES: PodcastSource[] = ['rss', 'apple', 'xyz', 'youtube', 'local']

interface FetchTextResult {
  status: number
  text: string
  etag: string
  lastModified: string
}

interface ResolvedFeed {
  feedUrl: string
  source: PodcastSource
}

interface ConditionalHeaders {
  etag: string
  lastModified: string
}

type FetchFeedResult =
  | { notModified: true; etag: string; lastModified: string }
  | { notModified: false; feed: ParsedFeed; etag: string; lastModified: string }

interface PodcastRow {
  id: string
  feed_url: string
  title: string
  author: string
  description: string
  artwork_url: string
  site_url: string
  language: string
  source: string
  last_fetched_at: string
  episode_count: number
  unplayed_count: number
}

interface EpisodeRow {
  id: string
  podcast_id: string
  guid: string
  title: string
  description: string
  audio_url: string
  page_url: string
  artwork_url: string
  duration_sec: number
  published_at: string
  transcript_url: string
  transcript_type: string
  played: number
  played_at: string
  has_cached_transcript?: number
  downloaded?: number
  is_local?: number
}

interface RefreshRow {
  id: string
  feed_url: string
  source: string
  etag: string
  last_modified: string
}

function toSource(value: string): PodcastSource {
  return SOURCES.includes(value as PodcastSource) ? (value as PodcastSource) : 'rss'
}

async function fetchText(
  url: string,
  options: { headers?: Record<string, string>; timeoutMs?: number } = {},
): Promise<FetchTextResult> {
  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), options.timeoutMs ?? FETCH_TIMEOUT_MS)
  try {
    let res: Response
    try {
      res = await httpFetch(url, {
        method: 'GET',
        redirect: 'follow',
        signal: controller.signal,
        headers: { 'User-Agent': USER_AGENT, ...options.headers },
      })
    } catch {
      if (controller.signal.aborted) {
        throw new AppError('E_FEED_NETWORK', '抓取超时，请检查网络或代理设置')
      }
      throw new AppError('E_FEED_NETWORK')
    }
    const etag = res.headers.get('etag') ?? ''
    const lastModified = res.headers.get('last-modified') ?? ''
    if (res.status === 304) return { status: 304, text: '', etag, lastModified }
    if (!res.ok) {
      throw new AppError('E_FEED_NETWORK', `源返回错误（HTTP ${res.status}），请检查链接或稍后重试`)
    }
    return { status: res.status, text: await res.text(), etag, lastModified }
  } finally {
    clearTimeout(timer)
  }
}

/** 把用户粘贴的链接解析成可抓取的 feed 地址（Apple lookup / 小宇宙页面 / YouTube 频道与播放列表 / 直链 RSS） */
export async function resolveFeed(input: string): Promise<ResolvedFeed> {
  const classified = classifyFeedInput(input)
  if (classified.kind === 'rss') return { feedUrl: classified.url, source: 'rss' }

  if (classified.kind === 'apple') {
    const id = extractApplePodcastId(classified.url)
    if (!id) throw new AppError('E_VALIDATION', 'Apple Podcasts 链接里找不到 id')
    const res = await fetchText(appleLookupUrl(id), { headers: { Accept: 'application/json' } })
    let results: unknown
    try {
      results = (JSON.parse(res.text) as { results?: unknown }).results
    } catch {
      throw new AppError('E_FEED_PARSE', 'Apple 返回的内容无法解析')
    }
    const first = Array.isArray(results) ? (results[0] as { feedUrl?: unknown } | undefined) : undefined
    const feedUrl = typeof first?.feedUrl === 'string' ? first.feedUrl : ''
    if (!/^https?:\/\//i.test(feedUrl)) throw new AppError('E_VALIDATION', '这个播客没有可用的 RSS')
    return { feedUrl, source: 'apple' }
  }

  if (classified.kind === 'xiaoyuzhou') {
    const res = await fetchText(classified.url, { headers: { Accept: HTML_ACCEPT } })
    const feedUrl = extractXiaoyuzhouFeedUrl(res.text)
    if (!feedUrl) throw new AppError('E_VALIDATION', '没识别出小宇宙 RSS，请到节目页复制 RSS 链接')
    return { feedUrl, source: 'xyz' }
  }

  const youtube = youtubeFeedUrl(classified.url)
  if ('error' in youtube) throw new AppError('E_VALIDATION', '暂不支持单个视频，请粘贴频道或播放列表链接')
  if ('feedUrl' in youtube) return { feedUrl: youtube.feedUrl, source: 'youtube' }
  const res = await fetchText(classified.url, { headers: { Accept: HTML_ACCEPT } })
  const channelId = extractYoutubeChannelId(res.text)
  if (!channelId) throw new AppError('E_VALIDATION', '没识别出频道 ID，请改用 youtube.com/channel/UC... 链接')
  return { feedUrl: youtubeChannelFeedUrl(channelId), source: 'youtube' }
}

async function fetchFeed(feedUrl: string, source: PodcastSource, conditional?: ConditionalHeaders): Promise<FetchFeedResult> {
  const headers: Record<string, string> = { Accept: FEED_ACCEPT }
  if (conditional?.etag) headers['If-None-Match'] = conditional.etag
  if (conditional?.lastModified) headers['If-Modified-Since'] = conditional.lastModified
  const res = await fetchText(feedUrl, { headers })
  if (res.status === 304) {
    return {
      notModified: true,
      etag: res.etag || (conditional?.etag ?? ''),
      lastModified: res.lastModified || (conditional?.lastModified ?? ''),
    }
  }
  return { notModified: false, feed: parseFeed(res.text, { source, feedUrl }), etag: res.etag, lastModified: res.lastModified }
}

function upsertEpisodes(podcastId: string, episodes: ParsedEpisode[]): void {
  const db = getDb()
  const stmt = db.prepare(
    `INSERT INTO episodes (id, podcast_id, guid, title, description, audio_url, page_url, artwork_url,
       duration_sec, published_at, transcript_url, transcript_type)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
     ON CONFLICT(id) DO UPDATE SET
       podcast_id = excluded.podcast_id,
       guid = excluded.guid,
       title = excluded.title,
       description = excluded.description,
       audio_url = excluded.audio_url,
       page_url = excluded.page_url,
       artwork_url = excluded.artwork_url,
       duration_sec = excluded.duration_sec,
       published_at = excluded.published_at,
       transcript_url = excluded.transcript_url,
       transcript_type = excluded.transcript_type`,
  )
  for (const ep of episodes) {
    stmt.run(
      ep.id,
      podcastId,
      ep.guid,
      ep.title,
      ep.description,
      ep.audioUrl,
      ep.pageUrl,
      ep.artworkUrl,
      ep.durationSec,
      ep.publishedAt,
      ep.transcriptUrl,
      ep.transcriptType,
    )
  }
}

/** 写入/更新一个 feed（单事务）；已订阅（feed_url 相同）时更新元数据并合并单集，保留 played 与进度 */
function saveFeed(feed: ParsedFeed, etag: string, lastModified: string): string {
  const db = getDb()
  const now = new Date().toISOString()
  db.exec('BEGIN')
  try {
    const existing = db.prepare('SELECT id FROM podcasts WHERE feed_url = ?').get(feed.feedUrl) as unknown as
      | { id: string }
      | undefined
    let podcastId: string
    if (existing) {
      podcastId = existing.id
      db.prepare(
        `UPDATE podcasts SET title = ?, author = ?, description = ?, artwork_url = ?, site_url = ?, language = ?,
           source = ?, etag = ?, last_modified = ?, last_fetched_at = ? WHERE id = ?`,
      ).run(
        feed.title,
        feed.author,
        feed.description,
        feed.artworkUrl,
        feed.siteUrl,
        feed.language,
        feed.source,
        etag,
        lastModified,
        now,
        podcastId,
      )
    } else {
      podcastId = feed.podcastId
      const order = db.prepare('SELECT COALESCE(MAX(sort_order), -1) + 1 AS next FROM podcasts').get() as unknown as {
        next: number
      }
      db.prepare(
        `INSERT INTO podcasts (id, feed_url, title, author, description, artwork_url, site_url, language, source,
           etag, last_modified, last_fetched_at, subscribed_at, sort_order)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      ).run(
        podcastId,
        feed.feedUrl,
        feed.title,
        feed.author,
        feed.description,
        feed.artworkUrl,
        feed.siteUrl,
        feed.language,
        feed.source,
        etag,
        lastModified,
        now,
        now,
        order.next,
      )
    }
    upsertEpisodes(podcastId, feed.episodes)
    db.exec('COMMIT')
    return podcastId
  } catch (err) {
    db.exec('ROLLBACK')
    if (err instanceof AppError) throw err
    log.error('saveFeed failed', { err: String(err) })
    throw new AppError('E_DB')
  }
}

function mapPodcast(row: PodcastRow): Podcast {
  return {
    id: row.id,
    feedUrl: row.feed_url,
    title: row.title,
    author: row.author,
    description: row.description,
    artworkUrl: row.artwork_url,
    siteUrl: row.site_url,
    language: row.language,
    // 本地导入的节目 feed_url 为 local://<目录>；落盘 source 沿用 rss 以满足 v3 CHECK 约束
    source: row.feed_url.startsWith('local://') ? 'local' : toSource(row.source),
    lastFetchedAt: row.last_fetched_at,
    episodeCount: Number(row.episode_count ?? 0),
    unplayedCount: Number(row.unplayed_count ?? 0),
  }
}

function mapEpisode(row: EpisodeRow): Episode {
  return {
    id: row.id,
    podcastId: row.podcast_id,
    guid: row.guid,
    title: row.title,
    description: row.description,
    audioUrl: row.audio_url,
    pageUrl: row.page_url,
    artworkUrl: row.artwork_url,
    durationSec: row.duration_sec,
    publishedAt: row.published_at,
    transcriptUrl: row.transcript_url,
    transcriptType: row.transcript_type,
    played: row.played !== 0,
    playedAt: row.played_at,
    hasTranscript: row.transcript_url !== '' || (row.has_cached_transcript ?? 0) > 0,
    downloaded: (row.downloaded ?? 0) > 0,
    localFile: (row.is_local ?? 0) > 0,
  }
}

const PODCAST_SELECT = `
  SELECT p.id, p.feed_url, p.title, p.author, p.description, p.artwork_url, p.site_url, p.language, p.source,
         p.last_fetched_at,
         (SELECT COUNT(*) FROM episodes e WHERE e.podcast_id = p.id) AS episode_count,
         (SELECT COUNT(*) FROM episodes e WHERE e.podcast_id = p.id AND e.played = 0) AS unplayed_count
  FROM podcasts p`

export function listPodcasts(): Podcast[] {
  const rows = getDb()
    .prepare(`${PODCAST_SELECT} ORDER BY p.sort_order ASC, p.subscribed_at ASC`)
    .all() as unknown as PodcastRow[]
  return rows.map(mapPodcast)
}

function getPodcast(podcastId: string): Podcast {
  const row = getDb().prepare(`${PODCAST_SELECT} WHERE p.id = ?`).get(podcastId) as unknown as PodcastRow | undefined
  if (!row) throw new AppError('E_VALIDATION', '节目不存在')
  return mapPodcast(row)
}

/** 预览链接对应的播客（只解析，不写库） */
export async function previewFeed(input: string): Promise<PodcastFeedPreview> {
  const { feedUrl, source } = await resolveFeed(input)
  const res = await fetchFeed(feedUrl, source)
  if (res.notModified) throw new AppError('E_FEED_PARSE')
  return {
    feedUrl,
    source,
    title: res.feed.title,
    author: res.feed.author,
    artworkUrl: res.feed.artworkUrl,
    description: res.feed.description,
    episodeCount: res.feed.episodes.length,
  }
}

/** 订阅（已订阅同一 feed_url 时刷新并返回既有节目） */
export async function addPodcast(input: string): Promise<Podcast> {
  const { feedUrl, source } = await resolveFeed(input)
  const res = await fetchFeed(feedUrl, source)
  if (res.notModified) throw new AppError('E_FEED_PARSE')
  const podcastId = saveFeed(res.feed, res.etag, res.lastModified)
  log.info('podcast saved', { podcastId, episodes: res.feed.episodes.length })
  return getPodcast(podcastId)
}

export function removePodcast(podcastId: string): { removed: true } {
  const res = getDb().prepare('DELETE FROM podcasts WHERE id = ?').run(podcastId)
  if (Number(res.changes) === 0) throw new AppError('E_VALIDATION', '节目不存在')
  return { removed: true }
}

const EPISODE_SELECT = `
  SELECT e.*,
         EXISTS(SELECT 1 FROM episode_transcripts t WHERE t.episode_id = e.id) AS has_cached_transcript,
         EXISTS(SELECT 1 FROM episode_downloads d WHERE d.episode_id = e.id AND d.state = 'completed') AS downloaded,
         EXISTS(SELECT 1 FROM podcasts p WHERE p.id = e.podcast_id AND p.feed_url LIKE 'local://%') AS is_local
  FROM episodes e`

export function listEpisodes(podcastId: string): Episode[] {
  const db = getDb()
  const exists = db.prepare('SELECT 1 AS found FROM podcasts WHERE id = ?').get(podcastId) as unknown as
    | { found: number }
    | undefined
  if (!exists) throw new AppError('E_VALIDATION', '节目不存在')
  const rows = db
    .prepare(
      `${EPISODE_SELECT} WHERE e.podcast_id = ?
       ORDER BY CASE WHEN e.published_at = '' THEN e.guid END ASC, e.published_at DESC, e.created_at DESC, e.id ASC`,
    )
    .all(podcastId) as unknown as EpisodeRow[]
  return rows.map(mapEpisode)
}

export function getEpisodeDetail(episodeId: string): EpisodeDetail {
  const db = getDb()
  const row = db.prepare(`${EPISODE_SELECT} WHERE e.id = ?`).get(episodeId) as unknown as EpisodeRow | undefined
  if (!row) throw new AppError('E_VALIDATION', '单集不存在')
  const progressRow = db
    .prepare('SELECT episode_id, position_sec, duration_sec, updated_at FROM episode_progress WHERE episode_id = ?')
    .get(episodeId) as unknown as
    | { episode_id: string; position_sec: number; duration_sec: number; updated_at: string }
    | undefined
  const progress: EpisodeProgress | null = progressRow
    ? {
        episodeId: progressRow.episode_id,
        positionSec: progressRow.position_sec,
        durationSec: progressRow.duration_sec,
        updatedAt: progressRow.updated_at,
      }
    : null
  return { episode: mapEpisode(row), progress }
}

function applyRefresh(podcastId: string, feed: ParsedFeed, etag: string, lastModified: string, now: string): void {
  const db = getDb()
  db.exec('BEGIN')
  try {
    db.prepare(
      `UPDATE podcasts SET title = ?, author = ?, description = ?, artwork_url = ?, site_url = ?, language = ?,
         source = ?, etag = ?, last_modified = ?, last_fetched_at = ? WHERE id = ?`,
    ).run(
      feed.title,
      feed.author,
      feed.description,
      feed.artworkUrl,
      feed.siteUrl,
      feed.language,
      feed.source,
      etag,
      lastModified,
      now,
      podcastId,
    )
    upsertEpisodes(podcastId, feed.episodes)
    db.exec('COMMIT')
  } catch (err) {
    db.exec('ROLLBACK')
    if (err instanceof AppError) throw err
    log.error('podcast refresh write failed', { podcastId, err: String(err) })
    throw new AppError('E_DB')
  }
}

/**
 * 刷新订阅（缺省刷新全部）：条件请求，304 只更新 last_fetched_at；200 则合并单集（保留 played 与进度）。
 * 指定 podcastId 时失败直接抛出；刷新全部时单个失败只记日志，不影响其他节目。
 */
export async function refreshPodcasts(podcastId?: string): Promise<{ updated: number }> {
  const db = getDb()
  const rows = (
    podcastId
      ? db.prepare('SELECT id, feed_url, source, etag, last_modified FROM podcasts WHERE id = ?').all(podcastId)
      : db.prepare('SELECT id, feed_url, source, etag, last_modified FROM podcasts').all()
  ) as unknown as RefreshRow[]
  if (podcastId && rows.length === 0) throw new AppError('E_VALIDATION', '节目不存在')

  let updated = 0
  let failed = 0
  for (const row of rows) {
    // 本地导入的节目不联网刷新（文件变化重新导入即可）
    if (row.feed_url.startsWith('local://')) continue
    try {
      const res = await fetchFeed(row.feed_url, toSource(row.source), {
        etag: row.etag,
        lastModified: row.last_modified,
      })
      const now = new Date().toISOString()
      if (res.notModified) {
        db.prepare('UPDATE podcasts SET last_fetched_at = ? WHERE id = ?').run(now, row.id)
        continue
      }
      applyRefresh(row.id, res.feed, res.etag, res.lastModified, now)
      updated += 1
    } catch (err) {
      failed += 1
      if (podcastId) throw err
      log.warn('podcast refresh failed', { podcastId: row.id, err: String(err) })
    }
  }
  if (rows.length > 0) log.info('podcasts refreshed', { total: rows.length, updated, failed })
  return { updated }
}
