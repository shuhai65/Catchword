import { existsSync, readFileSync, renameSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { safeStorage } from 'electron'
import type {
  EnglishLevel,
  LlmProfileView,
  OcrEngine,
  PodcastSettings,
  PodcastSettingsView,
  Settings,
  SettingsPatch,
  TranslateProvider,
} from '../../shared/types'
import type { CloudAsrProviderId } from '../../shared/podcast/cloud-asr'
import { isCloudAsrProvider } from '../../shared/podcast/cloud-asr'
import type { PodcastTranslationMode, SubtitleDisplay } from '../../shared/podcast/types'
import { isValidAccelerator } from '../../shared/hotkey'
import { DEFAULT_LEVEL, normalizeLevel } from '../../shared/levels'
import { findPresetById, findPresetByBaseUrl } from '../../shared/llm-presets'
import { maskApiKey } from '../../shared/security'
import { DEFAULT_NEW_PER_DAY } from '../../shared/review'
import { log } from './logger'

export const DEFAULT_HOTKEY = 'CommandOrControl+Alt+D'
export const DEFAULT_BASE_URL = 'https://api.deepseek.com/v1'
export const DEFAULT_MODEL = 'deepseek-chat'
export const DEFAULT_PRESET_ID = 'deepseek'

export type EngineProvider = 'deepl' | 'google'

interface StoredLlmProfile {
  baseUrl: string
  model: string
  apiKeyEnc: string
}

interface StoredLlm {
  /** 当前选中的服务商预设 id（'custom' 表示自定义地址） */
  presetId: string
  /** 各服务商各自的配置与 Key：切换服务商时一起切换 */
  profiles: Record<string, StoredLlmProfile>
}

interface StoredEngines {
  deeplEnc: string
  googleEnc: string
}

/** 落盘的播客分区：在视图字段之外额外保存云端转写各服务商的加密 API Key */
interface StoredPodcast extends PodcastSettings {
  cloudAsrKeys: Record<string, string>
}

interface StoredConfig {
  version: number
  hotkey: string
  englishLevel: EnglishLevel
  selectionTranslate: boolean
  /** 截屏 OCR 引擎（auto 自动择优 / system / ppocr） */
  ocrEngine: OcrEngine
  /** 截屏原图是否归档保存 */
  saveScreenshot: boolean
  /** 关闭主窗口是否驻留托盘 */
  closeToTray: boolean
  provider: TranslateProvider
  llm: StoredLlm
  engines: StoredEngines
  podcast: StoredPodcast
  review: { newPerDay: number }
  /** 软件更新（M11，config v5）：启动 / 定时自动检查更新 */
  update: { autoCheck: boolean }
}

const DEFAULT_PROFILE: StoredLlmProfile = {
  baseUrl: DEFAULT_BASE_URL,
  model: DEFAULT_MODEL,
  apiKeyEnc: '',
}

const PODCAST_SPEEDS = [0.75, 1, 1.25, 1.5, 1.75, 2, 2.5]
const SUBTITLE_DISPLAYS: SubtitleDisplay[] = ['original', 'translated', 'bilingual']
const TRANSLATION_MODES: PodcastTranslationMode[] = ['full', 'keyword']
const ASR_MODELS = ['', 'tiny', 'base', 'small']

const DEFAULT_PODCAST: PodcastSettings = {
  autoRefreshHours: 6,
  defaultSpeed: 1,
  autoNext: true,
  autoExtend: true,
  subtitleDisplay: 'bilingual',
  translationMode: 'full',
  keywordLevel: DEFAULT_LEVEL,
  asrModel: '',
  refreshOnStart: true,
  downloadDir: '',
  cloudAsrModel: 'whisper-1',
  cloudAsrProvider: 'follow',
  cloudAsrBaseUrl: '',
}

const DEFAULTS: StoredConfig = {
  version: 5,
  hotkey: DEFAULT_HOTKEY,
  englishLevel: DEFAULT_LEVEL,
  selectionTranslate: false,
  ocrEngine: 'auto',
  saveScreenshot: true,
  closeToTray: true,
  provider: 'ai',
  llm: { presetId: DEFAULT_PRESET_ID, profiles: { [DEFAULT_PRESET_ID]: { ...DEFAULT_PROFILE } } },
  engines: { deeplEnc: '', googleEnc: '' },
  podcast: { ...DEFAULT_PODCAST, cloudAsrKeys: {} },
  review: { newPerDay: DEFAULT_NEW_PER_DAY },
  update: { autoCheck: true },
}

const PROVIDERS: TranslateProvider[] = ['ai', 'deepl', 'google']
const OCR_ENGINES: OcrEngine[] = ['auto', 'system', 'ppocr']

let configPath = ''
let config: StoredConfig = clone(DEFAULTS)
/** safeStorage 不可用时（极少数环境）只在内存里保留本次会话的 Key，不落盘；key 为 secret 名 */
const memorySecrets = new Map<string, string>()

function clone(value: StoredConfig): StoredConfig {
  const profiles: Record<string, StoredLlmProfile> = {}
  for (const [id, profile] of Object.entries(value.llm.profiles)) profiles[id] = { ...profile }
  return {
    ...value,
    llm: { presetId: value.llm.presetId, profiles },
    engines: { ...value.engines },
    podcast: { ...value.podcast, cloudAsrKeys: { ...value.podcast.cloudAsrKeys } },
    review: { ...value.review },
    update: { ...value.update },
  }
}

/** 校验并补全 podcast 分区：合法字段覆盖 fallback，缺失或非法的字段沿用 fallback */
function normalizePodcastSettings(raw: unknown, fallback: PodcastSettings): PodcastSettings {
  const out: PodcastSettings = { ...fallback }
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return out
  const obj = raw as Record<string, unknown>
  if (typeof obj.autoRefreshHours === 'number' && Number.isFinite(obj.autoRefreshHours)) {
    out.autoRefreshHours = Math.min(168, Math.max(0, Math.round(obj.autoRefreshHours)))
  }
  if (typeof obj.defaultSpeed === 'number' && PODCAST_SPEEDS.includes(obj.defaultSpeed)) {
    out.defaultSpeed = obj.defaultSpeed
  }
  if (typeof obj.autoNext === 'boolean') out.autoNext = obj.autoNext
  if (typeof obj.autoExtend === 'boolean') out.autoExtend = obj.autoExtend
  if (
    typeof obj.subtitleDisplay === 'string' &&
    SUBTITLE_DISPLAYS.includes(obj.subtitleDisplay as SubtitleDisplay)
  ) {
    out.subtitleDisplay = obj.subtitleDisplay as SubtitleDisplay
  }
  if (
    typeof obj.translationMode === 'string' &&
    TRANSLATION_MODES.includes(obj.translationMode as PodcastTranslationMode)
  ) {
    out.translationMode = obj.translationMode as PodcastTranslationMode
  }
  if (typeof obj.keywordLevel === 'string') out.keywordLevel = normalizeLevel(obj.keywordLevel)
  if (typeof obj.asrModel === 'string' && ASR_MODELS.includes(obj.asrModel))
    out.asrModel = obj.asrModel
  if (typeof obj.refreshOnStart === 'boolean') out.refreshOnStart = obj.refreshOnStart
  if (typeof obj.downloadDir === 'string') out.downloadDir = obj.downloadDir.trim().slice(0, 500)
  if (typeof obj.cloudAsrModel === 'string')
    out.cloudAsrModel = obj.cloudAsrModel.trim().slice(0, 100) || 'whisper-1'
  if (isCloudAsrProvider(obj.cloudAsrProvider)) out.cloudAsrProvider = obj.cloudAsrProvider
  if (typeof obj.cloudAsrBaseUrl === 'string')
    out.cloudAsrBaseUrl = obj.cloudAsrBaseUrl.trim().slice(0, 500)
  return out
}

function isValidProfileId(id: string): boolean {
  return id === 'custom' || findPresetById(id) !== null
}

function defaultProfileFor(id: string): StoredLlmProfile {
  const preset = findPresetById(id)
  if (preset) return { baseUrl: preset.baseUrl, model: preset.model, apiKeyEnc: '' }
  return { ...DEFAULT_PROFILE }
}

/** 读取存储的 llm 段：新结构 { presetId, profiles }，或旧版扁平结构 { baseUrl, model, apiKeyEnc }（迁移） */
function parseStoredLlm(raw: unknown): { llm: StoredLlm; migrated: boolean } | null {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null
  const obj = raw as Record<string, unknown>

  if (obj.profiles && typeof obj.profiles === 'object' && !Array.isArray(obj.profiles)) {
    const profiles: Record<string, StoredLlmProfile> = {}
    for (const [id, value] of Object.entries(obj.profiles as Record<string, unknown>)) {
      if (!isValidProfileId(id) || !value || typeof value !== 'object') continue
      const p = value as Record<string, unknown>
      if (typeof p.baseUrl !== 'string' || p.baseUrl.trim() === '') continue
      const fallbackModel = findPresetById(id)?.model ?? DEFAULT_MODEL
      profiles[id] = {
        baseUrl: p.baseUrl,
        model: typeof p.model === 'string' && p.model.trim() !== '' ? p.model : fallbackModel,
        apiKeyEnc: typeof p.apiKeyEnc === 'string' ? p.apiKeyEnc : '',
      }
    }
    const presetId =
      typeof obj.presetId === 'string' && isValidProfileId(obj.presetId)
        ? obj.presetId
        : DEFAULT_PRESET_ID
    return { llm: { presetId, profiles }, migrated: false }
  }

  // 旧版扁平结构：按 baseUrl 推断服务商，Key 归到该服务商名下
  if (typeof obj.baseUrl === 'string' && obj.baseUrl.trim() !== '') {
    const preset = findPresetByBaseUrl(obj.baseUrl)
    const id = preset?.id ?? 'custom'
    const profile: StoredLlmProfile = {
      baseUrl: obj.baseUrl,
      model:
        typeof obj.model === 'string' && obj.model.trim() !== ''
          ? obj.model
          : (preset?.model ?? DEFAULT_MODEL),
      apiKeyEnc: typeof obj.apiKeyEnc === 'string' ? obj.apiKeyEnc : '',
    }
    return { llm: { presetId: id, profiles: { [id]: profile } }, migrated: true }
  }
  return null
}

export function initSettings(userData: string): Settings {
  configPath = join(userData, 'config.json')
  const stored = readConfig()
  const merged = clone(DEFAULTS)
  merged.hotkey =
    typeof stored.hotkey === 'string' && isValidAccelerator(stored.hotkey)
      ? stored.hotkey
      : DEFAULTS.hotkey
  // 兼容旧版 CEFR 取值（A2–C2 自动映射为新选项），未知值回退默认
  merged.englishLevel = normalizeLevel(stored.englishLevel)
  if (typeof stored.selectionTranslate === 'boolean') {
    merged.selectionTranslate = stored.selectionTranslate
  }
  if (typeof stored.ocrEngine === 'string' && OCR_ENGINES.includes(stored.ocrEngine)) {
    merged.ocrEngine = stored.ocrEngine
  }
  if (typeof stored.saveScreenshot === 'boolean') merged.saveScreenshot = stored.saveScreenshot
  if (typeof stored.closeToTray === 'boolean') merged.closeToTray = stored.closeToTray
  if (typeof stored.provider === 'string' && PROVIDERS.includes(stored.provider)) {
    merged.provider = stored.provider
  }
  const parsedLlm = parseStoredLlm(stored.llm)
  let llmMigrated = false
  if (parsedLlm) {
    merged.llm = parsedLlm.llm
    llmMigrated = parsedLlm.migrated
  }
  if (!merged.llm.profiles[merged.llm.presetId]) {
    merged.llm.profiles[merged.llm.presetId] = defaultProfileFor(merged.llm.presetId)
  }
  if (stored.engines && typeof stored.engines === 'object') {
    const e = stored.engines
    if (typeof e.deeplEnc === 'string') merged.engines.deeplEnc = e.deeplEnc
    if (typeof e.googleEnc === 'string') merged.engines.googleEnc = e.googleEnc
  }
  const rawPodcast: unknown = stored.podcast
  const normalizedPodcast = normalizePodcastSettings(rawPodcast, {
    ...DEFAULT_PODCAST,
    keywordLevel: merged.englishLevel,
  })
  const cloudAsrKeys: Record<string, string> = {}
  if (rawPodcast && typeof rawPodcast === 'object' && !Array.isArray(rawPodcast)) {
    const rawKeys = (rawPodcast as Record<string, unknown>).cloudAsrKeys
    if (rawKeys && typeof rawKeys === 'object' && !Array.isArray(rawKeys)) {
      for (const [key, value] of Object.entries(rawKeys as Record<string, unknown>)) {
        if (
          isCloudAsrProvider(key) &&
          key !== 'follow' &&
          typeof value === 'string' &&
          value !== ''
        ) {
          cloudAsrKeys[key] = value
        }
      }
    }
  }
  merged.podcast = { ...normalizedPodcast, cloudAsrKeys }
  const rawReview: unknown = stored.review
  if (rawReview && typeof rawReview === 'object' && !Array.isArray(rawReview)) {
    const newPerDay = (rawReview as Record<string, unknown>).newPerDay
    if (typeof newPerDay === 'number' && Number.isFinite(newPerDay)) {
      merged.review.newPerDay = Math.min(100, Math.max(0, Math.round(newPerDay)))
    }
  }
  const rawUpdate: unknown = stored.update
  if (rawUpdate && typeof rawUpdate === 'object' && !Array.isArray(rawUpdate)) {
    const autoCheck = (rawUpdate as Record<string, unknown>).autoCheck
    if (typeof autoCheck === 'boolean') merged.update.autoCheck = autoCheck
  }
  if (stored.hotkey !== undefined && merged.hotkey !== stored.hotkey) {
    log.warn('config hotkey invalid, fallback to default')
  }
  config = merged
  // 旧配置里的历史取值（CEFR 的 B1、旧版扁平 llm 段）在内存里已归一，顺手写回文件，避免配置与界面不一致
  const needsWrite =
    llmMigrated ||
    stored.version !== DEFAULTS.version ||
    (stored.englishLevel !== undefined && stored.englishLevel !== merged.englishLevel) ||
    (stored.hotkey !== undefined && stored.hotkey !== merged.hotkey)
  if (needsWrite) {
    try {
      writeConfig(merged)
    } catch (err) {
      log.warn('config normalize write failed', { err: String(err) })
    }
  }
  return getSettings()
}

function readConfig(): Partial<StoredConfig> {
  if (!existsSync(configPath)) return {}
  try {
    const parsed: unknown = JSON.parse(readFileSync(configPath, 'utf8'))
    if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
      return parsed as Partial<StoredConfig>
    }
    return {}
  } catch (err) {
    log.warn('config.json parse failed, backup and rebuild', { err: String(err) })
    try {
      renameSync(configPath, `${configPath}.bak`)
    } catch {
      // 备份失败不阻塞启动
    }
    return {}
  }
}

function writeConfig(next: StoredConfig): void {
  const tmp = `${configPath}.tmp`
  writeFileSync(tmp, `${JSON.stringify(next, null, 2)}\n`, 'utf8')
  renameSync(tmp, configPath)
}

function encryptSecret(name: string, plain: string): string {
  if (plain === '') return ''
  if (safeStorage.isEncryptionAvailable()) {
    memorySecrets.delete(name)
    return safeStorage.encryptString(plain).toString('base64')
  }
  memorySecrets.set(name, plain)
  log.warn('safeStorage unavailable, secret kept in memory only', { name })
  return ''
}

/** 主进程内部使用：取明文 Key（永不返回给渲染层） */
function decryptSecret(name: string, enc: string): string {
  if (enc !== '') {
    try {
      return safeStorage.decryptString(Buffer.from(enc, 'base64'))
    } catch (err) {
      log.warn('secret decrypt failed', { name, err: String(err) })
      return ''
    }
  }
  return memorySecrets.get(name) ?? ''
}

function llmSecretName(presetId: string): string {
  return `llm:${presetId}`
}

function cloudAsrKeyName(providerId: string): string {
  return `podcast:cloudAsr:${providerId}`
}

function podcastView(podcast: StoredPodcast): PodcastSettingsView {
  const rest: PodcastSettings = { ...podcast }
  delete (rest as { cloudAsrKeys?: Record<string, string> }).cloudAsrKeys
  const provider = podcast.cloudAsrProvider
  const activeKey =
    provider === 'follow'
      ? ''
      : decryptSecret(cloudAsrKeyName(provider), podcast.cloudAsrKeys[provider] ?? '')
  const keyedProviders = Object.keys(podcast.cloudAsrKeys).filter(
    (id) =>
      isCloudAsrProvider(id) &&
      id !== 'follow' &&
      decryptSecret(cloudAsrKeyName(id), podcast.cloudAsrKeys[id] ?? '') !== '',
  )
  return {
    ...rest,
    cloudAsrHasApiKey: activeKey !== '',
    cloudAsrApiKeyMask: maskApiKey(activeKey),
    cloudAsrKeyedProviders: keyedProviders,
  }
}

/** 云端语音转写运行时：follow 复用当前 AI 服务商；其余服务商用各自的 Base URL / 加密 Key / 模型 */
export function getCloudAsrRuntime(): {
  provider: CloudAsrProviderId
  baseUrl: string
  apiKey: string
  model: string
} {
  const podcast = config.podcast
  const provider = podcast.cloudAsrProvider
  const model = podcast.cloudAsrModel.trim() || 'whisper-1'
  if (provider === 'follow') {
    const llm = getLlmRuntime()
    return {
      provider,
      baseUrl: llm.baseUrl.trim().replace(/\/+$/, ''),
      apiKey: llm.apiKey.trim(),
      model,
    }
  }
  const keyEnc = podcast.cloudAsrKeys[provider] ?? ''
  return {
    provider,
    baseUrl: podcast.cloudAsrBaseUrl.trim().replace(/\/+$/, ''),
    apiKey: decryptSecret(cloudAsrKeyName(provider), keyEnc).trim(),
    model,
  }
}

function activeProfile(): StoredLlmProfile {
  const id = config.llm.presetId
  let profile = config.llm.profiles[id]
  if (!profile) {
    profile = defaultProfileFor(id)
    config.llm.profiles[id] = profile
  }
  return profile
}

export function getApiKey(): string {
  const profile = activeProfile()
  return decryptSecret(llmSecretName(config.llm.presetId), profile.apiKeyEnc)
}

export function getLlmRuntime(): { baseUrl: string; model: string; apiKey: string } {
  const profile = activeProfile()
  return { baseUrl: profile.baseUrl, model: profile.model, apiKey: getApiKey() }
}

export function getProvider(): TranslateProvider {
  return config.provider
}

export function getEngineRuntime(engine: EngineProvider): { apiKey: string } {
  const enc = engine === 'deepl' ? config.engines.deeplEnc : config.engines.googleEnc
  return { apiKey: decryptSecret(engine, enc) }
}

export function getEnglishLevel(): EnglishLevel {
  return config.englishLevel
}

function profileView(id: string, profile: StoredLlmProfile): LlmProfileView {
  const key = decryptSecret(llmSecretName(id), profile.apiKeyEnc)
  return {
    baseUrl: profile.baseUrl,
    model: profile.model,
    hasApiKey: key !== '',
    apiKeyMask: maskApiKey(key),
  }
}

/** 返回给渲染层的设置视图：只有掩码，没有明文 Key */
export function getSettings(): Settings {
  const deeplKey = decryptSecret('deepl', config.engines.deeplEnc)
  const googleKey = decryptSecret('google', config.engines.googleEnc)
  const profiles: Record<string, LlmProfileView> = {}
  for (const [id, profile] of Object.entries(config.llm.profiles)) {
    profiles[id] = profileView(id, profile)
  }
  const active = profileView(config.llm.presetId, activeProfile())
  return {
    hotkey: config.hotkey,
    englishLevel: config.englishLevel,
    selectionTranslate: config.selectionTranslate,
    ocrEngine: config.ocrEngine,
    saveScreenshot: config.saveScreenshot,
    closeToTray: config.closeToTray,
    provider: config.provider,
    llm: {
      presetId: config.llm.presetId,
      ...active,
      profiles,
    },
    engines: {
      deepl: { hasApiKey: deeplKey !== '', apiKeyMask: maskApiKey(deeplKey) },
      google: { hasApiKey: googleKey !== '', apiKeyMask: maskApiKey(googleKey) },
    },
    podcast: podcastView(config.podcast),
    review: { ...config.review },
    update: { ...config.update },
  }
}

export function updateSettings(patch: SettingsPatch): Settings {
  if (patch.englishLevel !== undefined) config.englishLevel = patch.englishLevel
  if (patch.hotkey !== undefined) config.hotkey = patch.hotkey
  if (patch.selectionTranslate !== undefined) config.selectionTranslate = patch.selectionTranslate
  if (patch.ocrEngine !== undefined) config.ocrEngine = patch.ocrEngine
  if (patch.saveScreenshot !== undefined) config.saveScreenshot = patch.saveScreenshot
  if (patch.closeToTray !== undefined) config.closeToTray = patch.closeToTray
  if (patch.provider !== undefined) config.provider = patch.provider
  if (patch.llmPreset !== undefined && isValidProfileId(patch.llmPreset)) {
    config.llm.presetId = patch.llmPreset
    if (!config.llm.profiles[config.llm.presetId]) {
      config.llm.profiles[config.llm.presetId] = defaultProfileFor(config.llm.presetId)
    }
  }
  if (patch.llm) {
    const profile = activeProfile()
    if (patch.llm.baseUrl !== undefined) profile.baseUrl = patch.llm.baseUrl
    if (patch.llm.model !== undefined) profile.model = patch.llm.model
    if (patch.llm.apiKey !== undefined) {
      profile.apiKeyEnc = encryptSecret(llmSecretName(config.llm.presetId), patch.llm.apiKey)
    }
  }
  if (patch.engines) {
    if (patch.engines.deepl?.apiKey !== undefined) {
      config.engines.deeplEnc = encryptSecret('deepl', patch.engines.deepl.apiKey)
    }
    if (patch.engines.google?.apiKey !== undefined) {
      config.engines.googleEnc = encryptSecret('google', patch.engines.google.apiKey)
    }
  }
  if (patch.review?.newPerDay !== undefined) {
    config.review = { newPerDay: Math.min(100, Math.max(0, Math.round(patch.review.newPerDay))) }
  }
  if (patch.update?.autoCheck !== undefined) {
    config.update = { autoCheck: patch.update.autoCheck }
  }
  if (patch.podcast) {
    const { cloudAsrApiKey, ...podcastPatch } = patch.podcast
    const nextPodcast = normalizePodcastSettings(
      { ...config.podcast, ...podcastPatch },
      config.podcast,
    )
    const nextKeys = { ...config.podcast.cloudAsrKeys }
    if (cloudAsrApiKey !== undefined) {
      const provider = nextPodcast.cloudAsrProvider
      if (provider !== 'follow') {
        const trimmed = cloudAsrApiKey.trim()
        if (trimmed === '') delete nextKeys[provider]
        else nextKeys[provider] = encryptSecret(cloudAsrKeyName(provider), trimmed)
      }
    }
    config.podcast = { ...nextPodcast, cloudAsrKeys: nextKeys }
  }
  writeConfig(config)
  return getSettings()
}
