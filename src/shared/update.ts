/**
 * 软件更新（M11，见 docs/04-contracts.md §12、docs/02-architecture.md §12 / D67）：
 * 纯类型与纯函数（不依赖 electron / node），供主进程更新服务与渲染层共用，便于单测。
 */

/** 更新源仓库（GitHub Releases，公开仓库，无需 Token） */
export const UPDATE_REPO = { owner: 'shuhai65', repo: 'Catchword' } as const
export const RELEASES_URL = `https://github.com/${UPDATE_REPO.owner}/${UPDATE_REPO.repo}/releases`
export const RELEASES_API_LATEST = `https://api.github.com/repos/${UPDATE_REPO.owner}/${UPDATE_REPO.repo}/releases/latest`

/** 更新状态机阶段 */
export type UpdatePhase =
  /** 未打包（开发模式）：不支持自动更新 */
  | 'unsupported'
  /** 尚未检查 */
  | 'idle'
  /** 正在检查更新 */
  | 'checking'
  /** 发现新版本，等待用户确认下载 */
  | 'available'
  /** 已是最新版本 */
  | 'not-available'
  /** 正在下载安装包 */
  | 'downloading'
  /** 安装包已下载，等待重启安装 */
  | 'downloaded'
  /** 检查或下载失败 */
  | 'error'

export type UpdateErrorStage = 'check' | 'download'

/** 推送给渲染层的更新状态（update:getState / update:stateChanged） */
export interface UpdateState {
  phase: UpdatePhase
  currentVersion: string
  latestVersion: string | null
  releaseName: string | null
  releaseNotes: string | null
  releaseUrl: string | null
  publishedAt: string | null
  /** 下载进度 0–100 */
  percent: number
  transferred: number
  total: number
  bytesPerSecond: number
  error: string | null
  /** 失败发生在检查阶段还是下载阶段（决定「重试」按钮行为） */
  errorStage: UpdateErrorStage | null
  /** 上次检查完成时间（ISO） */
  checkedAt: string | null
  /** 安装包下载完成时间（ISO） */
  downloadedAt: string | null
  autoCheck: boolean
  /** 是否打包运行（开发模式为 false） */
  packaged: boolean
}

/** 更新状态机事件（主进程把 electron-updater 事件映射为以下事件） */
export type UpdateEvent =
  | { type: 'checking' }
  | {
      type: 'available'
      version: string
      releaseName?: string | null
      releaseNotes?: string | null
      releaseUrl?: string | null
      publishedAt?: string | null
    }
  | {
      type: 'meta'
      releaseName?: string | null
      releaseNotes?: string | null
      releaseUrl?: string | null
      publishedAt?: string | null
    }
  | { type: 'not-available'; version: string }
  | { type: 'progress'; percent: number; transferred: number; total: number; bytesPerSecond: number }
  | { type: 'downloaded'; version: string }
  | { type: 'cancelled' }
  | { type: 'error'; message: string; stage?: UpdateErrorStage }
  | { type: 'autoCheck'; enabled: boolean }

/** 更新设置（config.json 的 update 分区） */
export interface UpdateSettings {
  /** 启动后与定时自动检查更新（默认 true） */
  autoCheck: boolean
}

export function createInitialUpdateState(
  currentVersion: string,
  autoCheck: boolean,
  packaged: boolean,
): UpdateState {
  return {
    phase: packaged ? 'idle' : 'unsupported',
    currentVersion,
    latestVersion: null,
    releaseName: null,
    releaseNotes: null,
    releaseUrl: null,
    publishedAt: null,
    percent: 0,
    transferred: 0,
    total: 0,
    bytesPerSecond: 0,
    error: null,
    errorStage: null,
    checkedAt: null,
    downloadedAt: null,
    autoCheck,
    packaged,
  }
}

function isoNow(nowMs: number): string {
  return new Date(nowMs).toISOString()
}

function clampPercent(value: number): number {
  if (!Number.isFinite(value)) return 0
  return Math.min(100, Math.max(0, Math.round(value * 10) / 10))
}

/**
 * 更新状态机（纯函数）：
 * - 检查中 / 下载中 / 已下载时忽略重复的 checking 事件；
 * - 取消下载回到 available（保留已知版本信息），无版本信息时回 idle；
 * - 错误记录失败阶段（检查 / 下载），供界面决定「重试」行为。
 */
export function reduceUpdateState(
  prev: UpdateState,
  event: UpdateEvent,
  nowMs: number = Date.now(),
): UpdateState {
  switch (event.type) {
    case 'checking': {
      if (prev.phase === 'downloading' || prev.phase === 'downloaded') return prev
      if (prev.phase === 'checking') return prev
      return {
        ...prev,
        phase: 'checking',
        error: null,
        errorStage: null,
        percent: 0,
        transferred: 0,
        total: 0,
        bytesPerSecond: 0,
      }
    }
    case 'available': {
      return {
        ...prev,
        phase: 'available',
        latestVersion: event.version,
        releaseName: event.releaseName ?? null,
        releaseNotes: normalizeReleaseNotes(event.releaseNotes),
        releaseUrl: event.releaseUrl ?? null,
        publishedAt: event.publishedAt ?? null,
        error: null,
        errorStage: null,
        checkedAt: isoNow(nowMs),
        percent: 0,
        transferred: 0,
        total: 0,
        bytesPerSecond: 0,
        downloadedAt: null,
      }
    }
    case 'meta': {
      if (
        prev.phase !== 'available' &&
        prev.phase !== 'downloading' &&
        prev.phase !== 'downloaded' &&
        prev.phase !== 'error'
      ) {
        return prev
      }
      return {
        ...prev,
        releaseName: event.releaseName ?? prev.releaseName,
        releaseNotes: normalizeReleaseNotes(event.releaseNotes) ?? prev.releaseNotes,
        releaseUrl: event.releaseUrl ?? prev.releaseUrl,
        publishedAt: event.publishedAt ?? prev.publishedAt,
      }
    }
    case 'not-available': {
      return {
        ...prev,
        phase: 'not-available',
        latestVersion: event.version,
        releaseName: null,
        releaseNotes: null,
        releaseUrl: null,
        publishedAt: null,
        error: null,
        errorStage: null,
        checkedAt: isoNow(nowMs),
        percent: 0,
        transferred: 0,
        total: 0,
        bytesPerSecond: 0,
        downloadedAt: null,
      }
    }
    case 'progress': {
      return {
        ...prev,
        phase: 'downloading',
        percent: clampPercent(event.percent),
        transferred: Math.max(0, Math.round(event.transferred)),
        total: Math.max(0, Math.round(event.total)),
        bytesPerSecond: Math.max(0, Math.round(event.bytesPerSecond)),
        error: null,
        errorStage: null,
      }
    }
    case 'downloaded': {
      return {
        ...prev,
        phase: 'downloaded',
        latestVersion: event.version || prev.latestVersion,
        percent: 100,
        transferred: prev.total > 0 ? prev.total : prev.transferred,
        bytesPerSecond: 0,
        error: null,
        errorStage: null,
        downloadedAt: isoNow(nowMs),
      }
    }
    case 'cancelled': {
      if (prev.phase !== 'downloading') return prev
      return {
        ...prev,
        phase: prev.latestVersion ? 'available' : 'idle',
        percent: 0,
        transferred: 0,
        total: 0,
        bytesPerSecond: 0,
        error: null,
        errorStage: null,
      }
    }
    case 'error': {
      const stage: UpdateErrorStage =
        event.stage ?? (prev.phase === 'downloading' ? 'download' : 'check')
      return {
        ...prev,
        phase: 'error',
        error: event.message,
        errorStage: stage,
        bytesPerSecond: 0,
        percent: stage === 'download' ? 0 : prev.percent,
      }
    }
    case 'autoCheck': {
      return { ...prev, autoCheck: event.enabled }
    }
    default:
      return prev
  }
}

/** 解析版本号：去掉 v 前缀与 build 元数据，返回核心数字段与预发布标识 */
function parseVersion(input: string): { core: number[]; pre: string[] } | null {
  if (typeof input !== 'string') return null
  let text = input.trim()
  if (text.startsWith('v') || text.startsWith('V')) text = text.slice(1)
  if (text === '') return null
  const plus = text.indexOf('+')
  if (plus >= 0) text = text.slice(0, plus)
  let pre: string[] = []
  const dash = text.indexOf('-')
  if (dash >= 0) {
    pre = text.slice(dash + 1).split('.')
    text = text.slice(0, dash)
  }
  const parts = text.split('.')
  if (parts.length === 0 || parts.length > 4) return null
  const core: number[] = []
  for (const part of parts) {
    if (!/^\d+$/.test(part)) return null
    core.push(Number(part))
  }
  while (core.length < 3) core.push(0)
  return { core, pre }
}

/**
 * 比较两个版本号（semver 风格）：
 * 返回 > 0 表示 a 更新，< 0 表示 b 更新，0 表示相等；任一版本号非法时返回 0。
 */
export function compareVersions(a: string, b: string): number {
  const va = parseVersion(a)
  const vb = parseVersion(b)
  if (!va || !vb) return 0
  const len = Math.max(va.core.length, vb.core.length)
  for (let i = 0; i < len; i += 1) {
    const diff = (va.core[i] ?? 0) - (vb.core[i] ?? 0)
    if (diff !== 0) return diff > 0 ? 1 : -1
  }
  // 预发布版本低于正式版本：1.0.0-beta < 1.0.0
  if (va.pre.length === 0 && vb.pre.length === 0) return 0
  if (va.pre.length === 0) return 1
  if (vb.pre.length === 0) return -1
  const preLen = Math.max(va.pre.length, vb.pre.length)
  for (let i = 0; i < preLen; i += 1) {
    const pa = va.pre[i]
    const pb = vb.pre[i]
    if (pa === undefined) return -1
    if (pb === undefined) return 1
    if (pa === pb) continue
    const na = /^\d+$/.test(pa)
    const nb = /^\d+$/.test(pb)
    if (na && nb) return Number(pa) > Number(pb) ? 1 : -1
    if (na) return -1
    if (nb) return 1
    return pa > pb ? 1 : -1
  }
  return 0
}

/** latest 是否比 current 更新（版本号非法时按不更新处理） */
export function isNewerVersion(latest: string, current: string): boolean {
  return compareVersions(latest, current) > 0
}

/** 把 Release 的 tag 归一化为版本号（v0.2.0 → 0.2.0） */
export function normalizeTag(tag: string): string {
  const trimmed = tag.trim()
  return trimmed.startsWith('v') || trimmed.startsWith('V') ? trimmed.slice(1) : trimmed
}

/** 字节数格式化（进度 / 速度展示）：B / KB / MB / GB */
export function formatBytes(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return '0 B'
  const units = ['B', 'KB', 'MB', 'GB', 'TB']
  let value = bytes
  let index = 0
  while (value >= 1024 && index < units.length - 1) {
    value /= 1024
    index += 1
  }
  return index === 0 ? `${Math.round(value)} ${units[index]}` : `${value.toFixed(1)} ${units[index]}`
}

const MAX_RELEASE_NOTES_LENGTH = 4000

/**
 * 归一化更新说明：electron-updater 的 releaseNotes 可能是字符串或按版本分组的数组；
 * 统一为纯文本（去首尾空白、限长 4000 字），空则返回 null。
 */
export function normalizeReleaseNotes(raw: unknown): string | null {
  if (raw == null) return null
  let text: string
  if (typeof raw === 'string') {
    text = raw
  } else if (Array.isArray(raw)) {
    const parts: string[] = []
    for (const item of raw) {
      if (typeof item === 'string') {
        parts.push(item)
      } else if (item && typeof item === 'object') {
        const note = (item as { note?: unknown }).note
        if (typeof note === 'string' && note.trim() !== '') parts.push(note)
      }
    }
    text = parts.join('\n\n')
  } else {
    return null
  }
  const trimmed = text.replace(/\r\n/g, '\n').trim()
  if (trimmed === '') return null
  return trimmed.length > MAX_RELEASE_NOTES_LENGTH
    ? `${trimmed.slice(0, MAX_RELEASE_NOTES_LENGTH)}…`
    : trimmed
}

/** 错误对象的最小结构（electron-updater / builder-util-runtime 抛出的错误） */
export interface UpdateErrorLike {
  code?: string
  message?: string
  statusCode?: number
  name?: string
}

function firstLine(message: string): string {
  const line = message.split(/\r?\n/)[0]?.trim() ?? ''
  return line.length > 120 ? `${line.slice(0, 120)}…` : line
}

const NETWORK_HINTS = [
  'net::',
  'ENOTFOUND',
  'ETIMEDOUT',
  'ECONNREFUSED',
  'ECONNRESET',
  'ERR_INTERNET_DISCONNECTED',
  'ERR_CONNECTION',
  'ERR_NAME_NOT_RESOLVED',
  'ERR_PROXY',
  'socket hang up',
  'timed out',
  'timeout',
  'EAI_AGAIN',
  'fetch failed',
]

/** 把 electron-updater 的英文错误映射为面向用户的中文提示（纯函数，便于单测） */
export function describeUpdateError(err: UpdateErrorLike): string {
  if (err.name === 'CancellationError') return '已取消下载'
  const message = err.message ?? ''
  const code = err.code ?? ''
  const lower = message.toLowerCase()
  if (
    code === 'ERR_UPDATER_NO_PUBLISHED_VERSIONS' ||
    lower.includes('no published versions') ||
    lower.includes('no published versions on github')
  ) {
    return '尚未发布可用版本（GitHub 仓库还没有 Release）'
  }
  if (
    lower.includes('latest.yml') ||
    (err.statusCode === 404 && lower.includes('cannot find')) ||
    code === 'ERR_UPDATER_INVALID_RELEASE_FEED'
  ) {
    return '未找到更新清单 latest.yml，请确认 Release 已上传该文件'
  }
  if (code === 'ERR_UPDATER_INVALID_SIGNATURE' || lower.includes('not signed by the application owner')) {
    return '安装包校验失败（发布者签名不匹配），已取消安装'
  }
  if (lower.includes('sha512') || lower.includes('checksum')) {
    return '安装包校验失败（sha512 不匹配），请重试或到发布页手动下载'
  }
  if (code === 'ERR_UPDATER_INVALID_VERSION' || lower.includes('not a valid semver')) {
    return '版本号格式不正确，无法更新'
  }
  if (
    (err.statusCode === 404 || lower.includes('404')) &&
    (lower.includes('http') || lower.includes('cannot find') || lower.includes('getaddrinfo'))
  ) {
    return '更新地址返回 404，请确认 Release 资产已上传完整（安装包 / latest.yml）'
  }
  if (NETWORK_HINTS.some((hint) => lower.includes(hint.toLowerCase()))) {
    return '无法连接 GitHub，请检查网络或代理设置后重试'
  }
  const line = firstLine(message)
  return line === '' ? '更新失败，请稍后重试' : `更新失败：${line}`
}
