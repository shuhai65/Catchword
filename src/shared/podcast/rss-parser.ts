import { XMLParser } from 'fast-xml-parser'
import { AppError } from '../errors'
import { sha1Hex } from './hash'
import type { ParsedEpisode, ParsedFeed, PodcastSource } from './types'

/** 单次刷新最多入库的单集数（超出截断，见 docs/04-contracts.md §10.3） */
export const MAX_EPISODES_PER_FEED = 500

const XML_OPTIONS = {
  ignoreAttributes: false,
  attributeNamePrefix: '@_',
  textNodeName: '#text',
  trimValues: true,
  parseTagValue: false,
  parseAttributeValue: false,
  processEntities: true,
} as const

const parser = new XMLParser(XML_OPTIONS)

/** 稳定 id：sha1(key) 前 16 位（纯函数，见 docs/03-data-model.md §10） */
export function stableId(key: string): string {
  return sha1Hex(key).slice(0, 16)
}

export function stripHtml(html: string): string {
  if (!html) return ''
  return html
    .replace(/<(script|style)[^>]*>[\s\S]*?<\/\1>/gi, '')
    .replace(/<br\s*\/?>/gi, '\n')
    .replace(/<\/p>/gi, '\n')
    .replace(/<[^>]+>/g, '')
    .replace(/&nbsp;/g, ' ')
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/\n{3,}/g, '\n\n')
    .trim()
}

/** itunes:duration：纯秒数（可带小数）或 HH:MM:SS / MM:SS */
export function parseDuration(raw: unknown): number {
  const text = textOf(raw).trim()
  if (text === '') return 0
  if (/^\d+(\.\d+)?$/.test(text)) return Math.round(Number(text))
  const parts = text.split(':').map((part) => Number(part))
  if (parts.some((part) => !Number.isFinite(part))) return 0
  if (parts.length === 3) return Math.round(parts[0] * 3600 + parts[1] * 60 + parts[2])
  if (parts.length === 2) return Math.round(parts[0] * 60 + parts[1])
  return 0
}

/** pubDate（RFC 822）/ published / updated（ISO 8601）→ ISO 8601 UTC；解析失败返回空串 */
export function parseDate(raw: unknown): string {
  const text = textOf(raw).trim()
  if (text === '') return ''
  // 不带时区的 ISO 日期按 UTC 处理，避免跟随本机时区漂移
  const normalized = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(:\d{2}(\.\d+)?)?$/.test(text) ? `${text}Z` : text
  const ms = Date.parse(normalized)
  if (Number.isNaN(ms)) return ''
  return new Date(ms).toISOString()
}

/**
 * 解析 RSS 2.0 / Atom → ParsedFeed（纯函数，见 docs/04-contracts.md §10.3）。
 * 返回网页 HTML（源失效/被拦）→ E_FEED_NOT_RSS；结构不是 feed → E_FEED_PARSE。
 */
export function parseFeed(xml: string, opts: { source: PodcastSource; feedUrl: string }): ParsedFeed {
  const head = xml.trimStart().slice(0, 200).toLowerCase()
  if (head.startsWith('<!doctype') || head.startsWith('<html')) {
    throw new AppError('E_FEED_NOT_RSS')
  }
  let doc: Record<string, unknown>
  try {
    doc = parser.parse(xml) as Record<string, unknown>
  } catch {
    throw new AppError('E_FEED_PARSE')
  }
  if (!doc || typeof doc !== 'object') throw new AppError('E_FEED_PARSE')

  const podcastId = stableId(opts.feedUrl)
  const rss = asRecord(doc['rss'])
  const channel = rss ? asRecord(firstOf(rss['channel'])) : null
  const atom = asRecord(doc['feed'])

  if (channel) {
    const items = asArray(channel['item'])
    const title = textOf(channel.title).trim() || '未命名节目'
    const author = textOf(channel['itunes:author']).trim() || textOf(channel.author).trim()
    const description = stripHtml(
      textOf(channel.description) || textOf(channel.subtitle) || textOf(channel['itunes:summary']),
    )
    const siteUrl = linkOf(channel.link)
    const language = textOf(channel.language).trim()
    const artwork = readArtwork(channel) || readArtwork(items[0])
    const episodes = buildEpisodes(items, podcastId, artwork, opts.source)
    return {
      podcastId,
      feedUrl: opts.feedUrl,
      source: opts.source,
      title,
      author: author || opts.source,
      description,
      artworkUrl: artwork || episodes[0]?.artworkUrl || '',
      siteUrl,
      language,
      episodes,
    }
  }

  if (atom) {
    const entries = asArray(atom['entry'])
    const title = textOf(atom.title).trim() || '未命名节目'
    const authorNode = firstOf(atom.author)
    const author = (textOf(asRecord(authorNode)?.name) || textOf(atom.author)).trim()
    const description = stripHtml(textOf(atom.subtitle) || textOf(atom.tagline))
    const siteUrl = atomLinkOf(atom.link)
    const language = (attrOf(atom, 'xml:lang') || '').trim()
    const artwork = textOf(atom.logo).trim() || textOf(atom.icon).trim() || readArtwork(entries[0])
    const episodes = buildEpisodes(entries, podcastId, artwork, opts.source)
    return {
      podcastId,
      feedUrl: opts.feedUrl,
      source: opts.source,
      title,
      author: author || opts.source,
      description,
      artworkUrl: artwork || episodes[0]?.artworkUrl || '',
      siteUrl,
      language,
      episodes,
    }
  }

  throw new AppError('E_FEED_PARSE')
}

function buildEpisodes(
  items: unknown[],
  podcastId: string,
  showArtwork: string,
  source: PodcastSource,
): ParsedEpisode[] {
  const episodes: ParsedEpisode[] = []
  for (const item of items) {
    const ep = readItem(item, podcastId, showArtwork)
    if (ep) episodes.push(ep)
  }
  // YouTube 官方频道 feed 混有 Shorts（几十秒一条），直接剔除
  const visible = source === 'youtube' ? episodes.filter((ep) => !ep.pageUrl.includes('/shorts/')) : episodes
  return visible.slice(0, MAX_EPISODES_PER_FEED)
}

function readItem(item: unknown, podcastId: string, fallbackArtwork: string): ParsedEpisode | null {
  const obj = asRecord(item)
  if (!obj) return null
  const rawTitle = textOf(obj.title)
  const audioUrl = pickAudioUrl(obj)
  if (rawTitle.trim() === '' && audioUrl === '') return null

  const description = stripHtml(
    textOf(obj.description) ||
      textOf(obj['itunes:summary']) ||
      textOf(obj['content:encoded']) ||
      textOf(obj.summary) ||
      textOf(obj.content),
  )
  const pageUrl = linkOf(obj.link)
  const guid = textOf(obj.guid).trim() || textOf(obj.id).trim()
  const title = stripHtml(rawTitle) || '未命名单集'
  const key = guid || audioUrl || pageUrl || title
  const transcript = readTranscript(obj['podcast:transcript'])
  const artworkUrl = readArtwork(obj)

  return {
    id: stableId(`${podcastId}|${key}`),
    guid,
    title,
    description,
    audioUrl,
    pageUrl,
    artworkUrl: artworkUrl || fallbackArtwork,
    durationSec: parseDuration(obj['itunes:duration']),
    publishedAt: parseDate(obj.pubDate ?? obj.published ?? obj.updated),
    transcriptUrl: transcript.url,
    transcriptType: transcript.type,
  }
}

function pickAudioUrl(obj: Record<string, unknown>): string {
  const enclosure = asRecord(obj.enclosure)
  const enclosureUrl = attrOf(enclosure, 'url')
  if (enclosureUrl) return enclosureUrl

  for (const media of asArray(obj['media:content'])) {
    const node = asRecord(media)
    const url = attrOf(node, 'url')
    const type = attrOf(node, 'type')
    if (url && type.toLowerCase().startsWith('audio')) return url
  }

  // Atom：<link rel="enclosure" type="audio/..." href="...">
  for (const link of asArray(obj.link)) {
    const node = asRecord(link)
    if (!node) continue
    const rel = attrOf(node, 'rel').toLowerCase()
    const type = attrOf(node, 'type').toLowerCase()
    const href = attrOf(node, 'href')
    if (href && rel === 'enclosure' && (type.startsWith('audio') || /\.(mp3|m4a|aac|ogg|opus|flac|wav)(\?|$)/i.test(href))) {
      return href
    }
  }
  return ''
}

function readTranscript(node: unknown): { url: string; type: string } {
  for (const entry of asArray(node)) {
    const obj = asRecord(entry)
    const url = attrOf(obj, 'url')
    if (url) return { url, type: attrOf(obj, 'type') }
  }
  return { url: '', type: '' }
}

function readArtwork(node: unknown): string {
  const obj = asRecord(node)
  if (!obj) return ''
  const itunes = attrOf(obj['itunes:image'], 'href')
  if (itunes) return itunes
  for (const thumb of asArray(obj['media:thumbnail'])) {
    const url = attrOf(thumb, 'url')
    if (url) return url
  }
  const image = asRecord(obj.image)
  return image ? textOf(image.url).trim() : ''
}

/** <link> 文本 / Atom 的 <link href="..."> / 数组取第一个 */
function linkOf(node: unknown): string {
  const first = firstOf(node)
  if (typeof first === 'string') return first.trim()
  const obj = asRecord(first)
  if (!obj) return ''
  const href = attrOf(obj, 'href')
  return href || textOf(obj).trim()
}

/** Atom feed 顶层 link：优先 rel="alternate"，否则第一个带 href 的 */
function atomLinkOf(node: unknown): string {
  const links = asArray(node)
  let fallback = ''
  for (const link of links) {
    const obj = asRecord(link)
    const href = attrOf(obj, 'href')
    if (!href) continue
    const rel = attrOf(obj, 'rel').toLowerCase()
    if (rel === '' || rel === 'alternate') return href
    if (!fallback) fallback = href
  }
  return fallback
}

function asRecord(value: unknown): Record<string, unknown> | null {
  if (value && typeof value === 'object' && !Array.isArray(value)) return value as Record<string, unknown>
  return null
}

function asArray(value: unknown): unknown[] {
  if (value === undefined || value === null) return []
  return Array.isArray(value) ? value : [value]
}

function firstOf(value: unknown): unknown {
  if (Array.isArray(value)) return value[0]
  return value
}

function attrOf(node: unknown, name: string): string {
  const obj = asRecord(firstOf(node))
  if (!obj) return ''
  const value = obj[`@_${name}`]
  return typeof value === 'string' ? value.trim() : ''
}

function textOf(node: unknown): string {
  if (node === undefined || node === null) return ''
  if (typeof node === 'string') return node
  if (typeof node === 'number' || typeof node === 'boolean') return String(node)
  if (Array.isArray(node)) return node.length > 0 ? textOf(node[0]) : ''
  const obj = asRecord(node)
  if (!obj) return ''
  if (obj['#text'] !== undefined) return textOf(obj['#text'])
  return ''
}
