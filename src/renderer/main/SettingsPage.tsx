import { useCallback, useEffect, useRef, useState } from 'react'
import { acceleratorFromCombo, formatAccelerator, isModifierOnlyKey } from '../../shared/hotkey'
import { isLocalBaseUrl } from '../../shared/endpoint'
import { ENGLISH_LEVELS, DEFAULT_LEVEL } from '../../shared/levels'
import {
  CLOUD_ASR_PRESETS,
  findCloudAsrPreset,
  type CloudAsrPreset,
  type CloudAsrProviderId,
} from '../../shared/podcast/cloud-asr'
import { LLM_PRESETS, findPresetById, type LlmPreset } from '../../shared/llm-presets'
import { levelListCounts } from '../../shared/level-words'
import { UPDATE_REPO, formatBytes } from '../../shared/update'
import { useUpdateState } from './update-store'
import type {
  AppInfo,
  DictProgress,
  DictionaryStatus,
  EnglishLevel,
  OcrEngine,
  PodcastSettings,
  Settings,
  SettingsPatch,
  TranslateProvider,
} from '../../shared/types'
import type {
  AsrDownloadProgress,
  AsrModelId,
  AsrStatus,
  DownloadDirInfo,
} from '../../shared/podcast/types'

const PROVIDERS: Array<{ value: TranslateProvider; label: string }> = [
  { value: 'ai', label: 'AI 大模型（翻译 + 纠错 + 语境生词）' },
  { value: 'deepl', label: 'DeepL 翻译引擎' },
  { value: 'google', label: 'Google 翻译引擎（可免 Key 走网页接口）' },
]

const ENGINE_NAMES: Record<Exclude<TranslateProvider, 'ai'>, string> = {
  deepl: 'DeepL',
  google: 'Google 翻译',
}

const OCR_ENGINE_OPTIONS: Array<{ value: OcrEngine; label: string; hint: string }> = [
  {
    value: 'auto',
    label: '自动择优',
    hint: '先用系统 OCR（快），识别差或小字时自动改用 PP-OCR 重识别并取更好结果',
  },
  {
    value: 'system',
    label: 'Windows 系统 OCR',
    hint: '速度最快，依赖系统语言包；浅色字幕/复杂背景偶有乱码',
  },
  {
    value: 'ppocr',
    label: 'PP-OCR 端侧引擎',
    hint: '内置 PP-OCRv4 模型（离线），小字、复杂背景、中英混排更稳，速度稍慢',
  },
]

const ENGINE_HINTS: Record<Exclude<TranslateProvider, 'ai'>, string> = {
  deepl: 'DeepL API Key：免费版以 :fx 结尾（自动走 api-free.deepl.com），付费版走 api.deepl.com',
  google:
    'API Key 留空即走 Google 免 Key 网页接口（实验性：可能被限流或失效，需能访问 Google）；填写 Google Cloud Translation v2 API Key 则走官方接口',
}

interface SettingsPageProps {
  info: AppInfo | null
  onChanged: () => void
  /** 外部（顶栏更新提示）要求滚动到的分区；nonce 变化即触发 */
  focusSection?: { id: string; nonce: number } | null
}

function formatUpdateTime(iso: string | null): string {
  if (!iso) return ''
  const date = new Date(iso)
  if (Number.isNaN(date.getTime())) return ''
  return date.toLocaleString('zh-CN', {
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
  })
}

const SETTINGS_SECTIONS: Array<{ id: string; label: string }> = [
  { id: 'settings-hotkey', label: '截屏热键' },
  { id: 'settings-selection', label: '划词翻译' },
  { id: 'settings-window', label: '窗口与截图' },
  { id: 'settings-ocr', label: 'OCR' },
  { id: 'settings-translate', label: '翻译方式' },
  { id: 'settings-podcast', label: '播客' },
  { id: 'settings-cloud-asr', label: '云端转写' },
  { id: 'settings-local-asr', label: '本机 Whisper' },
  { id: 'settings-export', label: '数据导出' },
  { id: 'settings-dict', label: '词典' },
  { id: 'settings-update', label: '软件更新' },
]

type Message = { kind: 'ok' | 'error'; text: string }

export function SettingsPage({
  info,
  onChanged,
  focusSection,
}: SettingsPageProps): React.JSX.Element {
  const rootRef = useRef<HTMLDivElement | null>(null)
  const navLockRef = useRef(0)
  const [activeSection, setActiveSection] = useState(SETTINGS_SECTIONS[0]?.id ?? '')
  const [recording, setRecording] = useState(false)
  const [hotkeyMessage, setHotkeyMessage] = useState<Message | null>(null)
  const update = useUpdateState()

  const [settings, setSettings] = useState<Settings | null>(null)
  const [baseUrl, setBaseUrl] = useState('')
  const [model, setModel] = useState('')
  const [apiKeyInput, setApiKeyInput] = useState('')
  const [level, setLevel] = useState<EnglishLevel>(DEFAULT_LEVEL)
  const [ocrEngine, setOcrEngine] = useState<OcrEngine>('auto')
  const [ocrMessage, setOcrMessage] = useState<Message | null>(null)
  const [windowMessage, setWindowMessage] = useState<Message | null>(null)
  const [cleanupBusy, setCleanupBusy] = useState(false)
  const [cleanupMessage, setCleanupMessage] = useState<Message | null>(null)
  const [exportBusy, setExportBusy] = useState<'csv' | 'anki' | null>(null)
  const [exportMessage, setExportMessage] = useState<Message | null>(null)
  const [saving, setSaving] = useState(false)
  const [saveMessage, setSaveMessage] = useState<Message | null>(null)
  const [testing, setTesting] = useState(false)
  const [testMessage, setTestMessage] = useState<Message | null>(null)
  const [watchMessage, setWatchMessage] = useState<Message | null>(null)
  const [provider, setProvider] = useState<TranslateProvider>('ai')
  const [deeplKeyInput, setDeeplKeyInput] = useState('')
  const [googleKeyInput, setGoogleKeyInput] = useState('')
  const [dictionaries, setDictionaries] = useState<DictionaryStatus[]>([])
  const [dictProgress, setDictProgress] = useState<Record<string, DictProgress>>({})
  const [dictBusy, setDictBusy] = useState<string | null>(null)
  const [dictMessage, setDictMessage] = useState<Message | null>(null)
  const [downloadDirInfo, setDownloadDirInfo] = useState<DownloadDirInfo | null>(null)
  const [dirMessage, setDirMessage] = useState<Message | null>(null)
  const [cloudAsrProvider, setCloudAsrProvider] = useState<CloudAsrProviderId>('follow')
  const [cloudAsrBaseUrl, setCloudAsrBaseUrl] = useState('')
  const [cloudAsrModel, setCloudAsrModel] = useState('whisper-1')
  const [cloudAsrKeyInput, setCloudAsrKeyInput] = useState('')
  const [asrModelMessage, setAsrModelMessage] = useState<Message | null>(null)
  const [asrStatus, setAsrStatus] = useState<AsrStatus | null>(null)
  const [localAsrBusy, setLocalAsrBusy] = useState<AsrModelId | null>(null)
  const [localAsrMessage, setLocalAsrMessage] = useState<Message | null>(null)
  const [asrDownloadProgress, setAsrDownloadProgress] = useState<AsrDownloadProgress | null>(null)

  const refreshDownloadDir = useCallback(async (): Promise<void> => {
    const res = await window.api.podcast.downloadDir()
    if (res.ok) setDownloadDirInfo(res.data)
  }, [])

  const loadDictionaries = useCallback(async (): Promise<void> => {
    const res = await window.api.dictionary.status()
    if (res.ok) setDictionaries(res.data)
  }, [])

  const loadAsrStatus = useCallback(async (): Promise<void> => {
    const res = await window.api.podcast.asrStatus()
    if (!res.ok) return
    setAsrStatus(res.data)
    // 没有任何模型在下载时清掉残留进度（下载完成 / 失败 / 被取消）
    if (!res.data.models.some((item) => item.downloading)) setAsrDownloadProgress(null)
  }, [])

  const loadSettings = useCallback(async (): Promise<void> => {
    const res = await window.api.settings.get()
    if (!res.ok) return
    setSettings(res.data)
    setBaseUrl(res.data.llm.baseUrl)
    setModel(res.data.llm.model)
    setLevel(res.data.englishLevel)
    setProvider(res.data.provider)
    setOcrEngine(res.data.ocrEngine)
    setCloudAsrProvider(res.data.podcast.cloudAsrProvider)
    setCloudAsrBaseUrl(res.data.podcast.cloudAsrBaseUrl)
    setCloudAsrModel(res.data.podcast.cloudAsrModel || 'whisper-1')
    setCloudAsrKeyInput('')
  }, [])

  useEffect(() => {
    void loadSettings()
    // 托盘菜单切换划词翻译时同步刷新设置页
    window.api.settings.onChanged(() => {
      void loadSettings()
      void loadAsrStatus()
    })
  }, [loadAsrStatus, loadSettings])

  useEffect(() => {
    void loadDictionaries()
    void loadAsrStatus()
    void refreshDownloadDir()
    window.api.dictionary.onProgress((progress) => {
      setDictProgress((prev) => ({ ...prev, [progress.id]: progress }))
    })
    const offAsrProgress = window.api.podcast.onAsrDownloadProgress((progress) => {
      setAsrDownloadProgress(progress)
    })
    return offAsrProgress
  }, [loadDictionaries, loadAsrStatus, refreshDownloadDir])

  useEffect(() => {
    if (!recording) return
    const onKeyDown = (event: KeyboardEvent): void => {
      event.preventDefault()
      event.stopPropagation()
      if (event.key === 'Escape') {
        setRecording(false)
        setHotkeyMessage(null)
        return
      }
      if (isModifierOnlyKey(event.key)) return
      const accelerator = acceleratorFromCombo({
        ctrl: event.ctrlKey,
        alt: event.altKey,
        shift: event.shiftKey,
        key: event.key,
      })
      if (!accelerator) {
        setHotkeyMessage({
          kind: 'error',
          text: '需要至少一个修饰键（Ctrl / Alt / Shift）加字母、数字、F1–F12 或空格',
        })
        return
      }
      setRecording(false)
      void applyHotkey(accelerator)
    }
    window.addEventListener('keydown', onKeyDown, true)
    return () => window.removeEventListener('keydown', onKeyDown, true)
  }, [recording])

  async function applyHotkey(accelerator: string): Promise<void> {
    const res = await window.api.settings.update({ hotkey: accelerator })
    if (res.ok) {
      setHotkeyMessage({ kind: 'ok', text: `已设为 ${formatAccelerator(res.data.hotkey)}` })
      onChanged()
    } else {
      setHotkeyMessage({ kind: 'error', text: res.error.message })
    }
  }

  async function saveLlm(): Promise<void> {
    if (saving) return
    setSaving(true)
    setSaveMessage(null)
    const engines: NonNullable<SettingsPatch['engines']> = {}
    if (deeplKeyInput.trim() !== '') engines.deepl = { apiKey: deeplKeyInput.trim() }
    if (googleKeyInput.trim() !== '') engines.google = { apiKey: googleKeyInput.trim() }
    const res = await window.api.settings.update({
      englishLevel: level,
      provider,
      llm: {
        baseUrl: baseUrl.trim(),
        model: model.trim(),
        ...(apiKeyInput.trim() !== '' ? { apiKey: apiKeyInput.trim() } : {}),
      },
      engines,
    })
    setSaving(false)
    if (res.ok) {
      setSettings(res.data)
      setApiKeyInput('')
      setDeeplKeyInput('')
      setGoogleKeyInput('')
      setSaveMessage({ kind: 'ok', text: '已保存' })
      onChanged()
    } else {
      setSaveMessage({ kind: 'error', text: res.error.message })
    }
  }

  async function testLlm(): Promise<void> {
    if (testing) return
    setTesting(true)
    setTestMessage(null)
    const res = await window.api.settings.testLlm()
    setTesting(false)
    if (res.ok) {
      setTestMessage({ kind: 'ok', text: `连通成功，耗时 ${res.data.latencyMs} ms` })
    } else {
      setTestMessage({ kind: 'error', text: res.error.message })
    }
  }

  async function downloadDictionary(id: string): Promise<void> {
    if (dictBusy !== null) return
    setDictBusy(id)
    setDictMessage(null)
    const res = await window.api.dictionary.download(id)
    setDictBusy(null)
    setDictProgress((prev) => {
      const next = { ...prev }
      delete next[id]
      return next
    })
    if (res.ok) {
      setDictionaries(res.data)
      setDictMessage({ kind: 'ok', text: '词典已下载并建立索引，引擎模式与 AI 模式会自动使用' })
    } else {
      setDictMessage({ kind: 'error', text: res.error.message })
    }
  }

  async function removeDictionary(id: string): Promise<void> {
    if (dictBusy !== null) return
    setDictMessage(null)
    const res = await window.api.dictionary.remove(id)
    if (res.ok) {
      setDictionaries(res.data)
      setDictMessage({ kind: 'ok', text: '词典已删除' })
    } else {
      setDictMessage({ kind: 'error', text: res.error.message })
    }
  }

  async function toggleWindowSetting(
    key: 'closeToTray' | 'saveScreenshot',
    value: boolean,
  ): Promise<void> {
    setWindowMessage(null)
    const res = await window.api.settings.update({ [key]: value })
    if (!res.ok) {
      setWindowMessage({ kind: 'error', text: res.error.message })
      return
    }
    setSettings(res.data)
    const text =
      key === 'closeToTray'
        ? value
          ? '已开启：关闭主窗口后驻留托盘继续运行（热键与划词仍可用）'
          : '已关闭：关闭主窗口将直接退出应用'
        : value
          ? '已开启：截屏原图会归档到 screenshots/，保存笔记时记录截图路径'
          : '已关闭：截屏原图仅临时预览，识别完成后即删除，不随笔记保存'
    setWindowMessage({ kind: 'ok', text })
  }

  async function cleanupScreenshots(): Promise<void> {
    if (cleanupBusy) return
    setCleanupBusy(true)
    setCleanupMessage(null)
    const res = await window.api.capture.cleanup()
    setCleanupBusy(false)
    if (res.ok) {
      setCleanupMessage({
        kind: 'ok',
        text:
          res.data.removed > 0
            ? `已清理 ${res.data.removed} 张未被笔记引用的截图`
            : '没有需要清理的孤儿截图',
      })
    } else {
      setCleanupMessage({ kind: 'error', text: res.error.message })
    }
  }

  async function runExport(format: 'csv' | 'anki'): Promise<void> {
    if (exportBusy !== null) return
    setExportBusy(format)
    setExportMessage(null)
    const res = await window.api.export.run(format)
    setExportBusy(null)
    if (!res.ok) {
      setExportMessage({ kind: 'error', text: res.error.message })
      return
    }
    setExportMessage(
      res.data.path === null
        ? { kind: 'ok', text: '已取消导出' }
        : {
            kind: 'ok',
            text:
              format === 'csv'
                ? `已导出全部笔记（CSV）：${res.data.path}`
                : `已导出全部生词（Anki 卡片）：${res.data.path}`,
          },
    )
  }

  async function applyOcrEngine(value: OcrEngine): Promise<void> {
    if (value === ocrEngine) return
    setOcrMessage(null)
    const res = await window.api.settings.update({ ocrEngine: value })
    if (res.ok) {
      setSettings(res.data)
      setOcrEngine(res.data.ocrEngine)
      const option = OCR_ENGINE_OPTIONS.find((item) => item.value === res.data.ocrEngine)
      setOcrMessage({ kind: 'ok', text: `已切换为「${option?.label ?? res.data.ocrEngine}」` })
    } else {
      setOcrMessage({ kind: 'error', text: res.error.message })
    }
  }

  async function updatePodcastSetting(patch: Partial<PodcastSettings>): Promise<void> {
    const res = await window.api.settings.update({ podcast: patch })
    if (res.ok) setSettings(res.data)
  }

  async function chooseDownloadDir(): Promise<void> {
    const picked = await window.api.podcast.chooseDownloadDir()
    if (!picked.ok) {
      setDirMessage({ kind: 'error', text: picked.error.message })
      return
    }
    if (picked.data.dir === null) return
    const res = await window.api.settings.update({ podcast: { downloadDir: picked.data.dir } })
    if (!res.ok) {
      setDirMessage({ kind: 'error', text: res.error.message })
      return
    }
    setSettings(res.data)
    await refreshDownloadDir()
    setDirMessage({ kind: 'ok', text: `下载目录已设为 ${picked.data.dir}` })
  }

  async function resetDownloadDir(): Promise<void> {
    const res = await window.api.settings.update({ podcast: { downloadDir: '' } })
    if (!res.ok) {
      setDirMessage({ kind: 'error', text: res.error.message })
      return
    }
    setSettings(res.data)
    await refreshDownloadDir()
    setDirMessage({ kind: 'ok', text: '已恢复默认下载目录' })
  }

  async function applyCloudAsrPreset(preset: CloudAsrPreset): Promise<void> {
    if (cloudAsrProvider === preset.id) return
    setAsrModelMessage(null)
    const res = await window.api.settings.update({
      podcast: {
        cloudAsrProvider: preset.id,
        cloudAsrBaseUrl: preset.baseUrl,
        cloudAsrModel: preset.model,
      },
    })
    if (!res.ok) {
      setAsrModelMessage({ kind: 'error', text: res.error.message })
      return
    }
    setSettings(res.data)
    setCloudAsrProvider(res.data.podcast.cloudAsrProvider)
    setCloudAsrBaseUrl(res.data.podcast.cloudAsrBaseUrl)
    setCloudAsrModel(res.data.podcast.cloudAsrModel)
    setCloudAsrKeyInput('')
    const saved = res.data.podcast.cloudAsrKeyedProviders.includes(preset.id)
    setAsrModelMessage({
      kind: 'ok',
      text:
        preset.id === 'follow'
          ? '已切换为跟随当前 AI 服务商（复用上方配置的 Base URL 与 API Key）'
          : `已切换到 ${preset.label}${
              saved
                ? `，使用已保存的 API Key（${res.data.podcast.cloudAsrApiKeyMask}）`
                : '，请填写 API Key 后点「保存设置」'
            }`,
    })
  }

  async function saveCloudAsr(): Promise<void> {
    const model = cloudAsrModel.trim() || 'whisper-1'
    const baseUrl = cloudAsrProvider === 'follow' ? '' : cloudAsrBaseUrl.trim()
    const key = cloudAsrKeyInput.trim()
    const patch: Partial<PodcastSettings> & { cloudAsrApiKey?: string } = {
      cloudAsrProvider,
      cloudAsrBaseUrl: baseUrl,
      cloudAsrModel: model,
    }
    if (cloudAsrProvider !== 'follow' && key !== '') patch.cloudAsrApiKey = key
    const res = await window.api.settings.update({ podcast: patch })
    if (!res.ok) {
      setAsrModelMessage({ kind: 'error', text: res.error.message })
      return
    }
    setSettings(res.data)
    setCloudAsrProvider(res.data.podcast.cloudAsrProvider)
    setCloudAsrBaseUrl(res.data.podcast.cloudAsrBaseUrl)
    setCloudAsrModel(res.data.podcast.cloudAsrModel)
    setCloudAsrKeyInput('')
    const preset = findCloudAsrPreset(res.data.podcast.cloudAsrProvider)
    const label = preset?.label ?? res.data.podcast.cloudAsrProvider
    const keyNote =
      res.data.podcast.cloudAsrProvider === 'follow'
        ? '使用当前 AI 服务商的 API Key'
        : res.data.podcast.cloudAsrHasApiKey
          ? `API Key 已保存（${res.data.podcast.cloudAsrApiKeyMask}）`
          : '未填写 API Key'
    setAsrModelMessage({
      kind: 'ok',
      text: `云端转写已保存：${label} · ${res.data.podcast.cloudAsrModel}（${keyNote}）`,
    })
  }

  async function downloadLocalAsr(model: AsrModelId): Promise<void> {
    if (localAsrBusy !== null) return
    setLocalAsrBusy(model)
    setLocalAsrMessage(null)
    setAsrDownloadProgress(null)
    try {
      const res = await window.api.podcast.asrDownload(model)
      if (!res.ok) {
        setLocalAsrMessage({ kind: 'error', text: res.error.message })
        return
      }
      setAsrStatus(res.data)
      await loadSettings()
      setLocalAsrMessage({ kind: 'ok', text: `本机 Whisper 模型 ${model}.en 已下载并启用` })
    } finally {
      setAsrDownloadProgress(null)
      setLocalAsrBusy(null)
    }
  }

  async function selectLocalAsr(model: AsrModelId): Promise<void> {
    if (localAsrBusy !== null) return
    setLocalAsrBusy(model)
    setLocalAsrMessage(null)
    const res = await window.api.podcast.asrSelect(model)
    setLocalAsrBusy(null)
    if (!res.ok) {
      setLocalAsrMessage({ kind: 'error', text: res.error.message })
      return
    }
    setAsrStatus(res.data)
    await loadSettings()
    setLocalAsrMessage({ kind: 'ok', text: `已切换到 ${model}.en` })
  }

  async function removeLocalAsr(model: AsrModelId): Promise<void> {
    if (localAsrBusy !== null) return
    setLocalAsrBusy(model)
    setLocalAsrMessage(null)
    const res = await window.api.podcast.asrRemove(model)
    setLocalAsrBusy(null)
    if (!res.ok) {
      setLocalAsrMessage({ kind: 'error', text: res.error.message })
      return
    }
    setAsrStatus(res.data)
    await loadSettings()
    setLocalAsrMessage({
      kind: 'ok',
      text: res.data.ready
        ? `已删除 ${model}.en 模型`
        : `已删除 ${model}.en；没有其他模型，运行时也已移除`,
    })
  }

  async function toggleSelectionTranslate(enabled: boolean): Promise<void> {
    setWatchMessage(null)
    const res = await window.api.settings.update({ selectionTranslate: enabled })
    if (res.ok) {
      setSettings(res.data)
      setWatchMessage({
        kind: 'ok',
        text: enabled ? '已开启：拖选英文后旁边会出现「译」图标，点击即可翻译' : '已关闭划词翻译',
      })
    } else {
      setWatchMessage({ kind: 'error', text: res.error.message })
    }
  }

  const hotkeyParts = info ? formatAccelerator(info.hotkey).split('+') : []
  const localEndpoint = isLocalBaseUrl(baseUrl.trim())
  const activePreset = settings ? findPresetById(settings.llm.presetId) : null
  const activeModelOption = activePreset?.modelOptions?.find(
    (option) => option.model === model.trim(),
  )
  const activeLocalAsr = asrStatus?.models.find((item) => item.active) ?? null
  const activeCloudAsrPreset = findCloudAsrPreset(cloudAsrProvider)
  const cloudAsrKeyedProviders = settings?.podcast.cloudAsrKeyedProviders ?? []
  const cloudAsrModelOptions = activeCloudAsrPreset?.modelOptions ?? []
  const cloudAsrLocalEndpoint =
    cloudAsrProvider === 'custom' && isLocalBaseUrl(cloudAsrBaseUrl.trim())
  useEffect(() => {
    const container = rootRef.current?.closest('.content')
    if (!(container instanceof HTMLElement)) return
    const onScroll = (): void => {
      if (Date.now() < navLockRef.current) return
      // 设置页被隐藏（切到其它标签）时不更新高亮，避免隐藏元素 rect 为 0 导致误判
      if (!rootRef.current || rootRef.current.offsetParent === null) return
      const containerTop = container.getBoundingClientRect().top
      let current = SETTINGS_SECTIONS[0]?.id ?? ''
      if (container.scrollTop + container.clientHeight >= container.scrollHeight - 4) {
        current = SETTINGS_SECTIONS[SETTINGS_SECTIONS.length - 1]?.id ?? current
      } else {
        for (const section of SETTINGS_SECTIONS) {
          const el = document.getElementById(section.id)
          if (!el) continue
          if (el.getBoundingClientRect().top - containerTop <= 140) current = section.id
        }
      }
      setActiveSection((prev) => (prev === current ? prev : current))
    }
    container.addEventListener('scroll', onScroll, { passive: true })
    onScroll()
    return () => container.removeEventListener('scroll', onScroll)
  }, [])

  function scrollToSection(id: string): void {
    const el = document.getElementById(id)
    const container = rootRef.current?.closest('.content')
    if (!el || !(container instanceof HTMLElement)) return
    const containerRect = container.getBoundingClientRect()
    const rect = el.getBoundingClientRect()
    const top = container.scrollTop + (rect.top - containerRect.top) - 68
    navLockRef.current = Date.now() + 700
    container.scrollTo({ top: Math.max(0, top), behavior: 'smooth' })
    setActiveSection(id)
  }

  // 顶栏更新提示点击后跳到「软件更新」分区（首次挂载时等布局稳定再滚）
  useEffect(() => {
    if (!focusSection) return
    const timer = setTimeout(() => scrollToSection(focusSection.id), 60)
    return () => clearTimeout(timer)
  }, [focusSection])

  async function toggleUpdateAutoCheck(enabled: boolean): Promise<void> {
    const res = await window.api.settings.update({ update: { autoCheck: enabled } })
    if (res.ok) setSettings(res.data)
  }

  async function runUpdateAction(action: 'check' | 'download' | 'cancel' | 'install'): Promise<void> {
    if (action === 'check') await window.api.update.check()
    else if (action === 'download') await window.api.update.download()
    else if (action === 'cancel') await window.api.update.cancelDownload()
    else await window.api.update.install()
  }

  const listCounts = levelListCounts()
  const examLists: Array<{ label: string; count: number }> = [
    { label: '初中', count: listCounts.junior },
    { label: '高中', count: listCounts.senior },
    { label: '大学四级', count: listCounts.cet4 },
    { label: '大学六级', count: listCounts.cet6 },
    { label: '考研', count: listCounts.postgrad },
    { label: '托福（雅思/托福档）', count: listCounts.ielts },
  ]

  async function applyPreset(preset: LlmPreset): Promise<void> {
    if (settings?.llm.presetId === preset.id) return
    setSaveMessage(null)
    setTestMessage(null)
    const res = await window.api.settings.update({ llmPreset: preset.id })
    if (!res.ok) {
      setSaveMessage({ kind: 'error', text: res.error.message })
      return
    }
    setSettings(res.data)
    setBaseUrl(res.data.llm.baseUrl)
    setModel(res.data.llm.model)
    setApiKeyInput('')
    setSaveMessage({
      kind: 'ok',
      text: `已切换到 ${preset.label}：${
        res.data.llm.hasApiKey
          ? `使用已保存的 Key（${res.data.llm.apiKeyMask}）`
          : '该服务商尚未保存 Key，请填写后点「保存设置」'
      }`,
    })
    onChanged()
  }

  return (
    <div className="page settings-page" ref={rootRef}>
      <nav className="settings-nav" aria-label="设置分区">
        {SETTINGS_SECTIONS.map((item) => (
          <button
            key={item.id}
            type="button"
            className={activeSection === item.id ? 'settings-nav-btn active' : 'settings-nav-btn'}
            onClick={() => scrollToSection(item.id)}
          >
            {item.label}
          </button>
        ))}
      </nav>
      <section className="card">
        <h1>设置</h1>

        <div className="setting-block" id="settings-hotkey">
          <h2>截屏热键</h2>
          <p className="setting-desc">唤醒截屏选区的全局快捷键，任意应用在前台时都生效。</p>
          <div className="setting-row">
            <span className="hotkey-keys">
              {hotkeyParts.map((part, index) => (
                <span key={`${part}-${index}`} className="hotkey-keys">
                  {index > 0 && <span className="plus">+</span>}
                  <span className="kbd">{part}</span>
                </span>
              ))}
            </span>
            {info && (
              <span className={info.hotkeyRegistered ? 'ok' : 'warn'}>
                {info.hotkeyRegistered ? '已生效' : '注册失败，可能被其他程序占用'}
              </span>
            )}
          </div>

          {recording ? (
            <div className="record-box">
              请直接按下新的组合键…（至少含 Ctrl / Alt / Shift 之一，Esc 取消）
            </div>
          ) : (
            <button
              className="btn"
              onClick={() => {
                setHotkeyMessage(null)
                setRecording(true)
              }}
            >
              录制新热键
            </button>
          )}

          {hotkeyMessage && (
            <p className={hotkeyMessage.kind === 'ok' ? 'msg ok' : 'msg warn'}>
              {hotkeyMessage.text}
            </p>
          )}
        </div>

        <div className="setting-block" id="settings-selection">
          <h2>划词翻译（选中出图标）</h2>
          <p className="setting-desc">
            开启后，在任意应用里拖选英文，选区旁会出现一个「译」小图标，点击即弹出翻译窗并自动翻译（取词时会短暂复制并立即恢复你的剪贴板）。不拖选、不点击就不会翻译。
          </p>
          <label className="switch-row">
            <input
              type="checkbox"
              checked={settings?.selectionTranslate ?? false}
              onChange={(event) => void toggleSelectionTranslate(event.target.checked)}
            />
            <span>开启划词翻译（选中文字后显示图标）</span>
          </label>
          {watchMessage && (
            <p className={watchMessage.kind === 'ok' ? 'msg ok' : 'msg warn'}>
              {watchMessage.text}
            </p>
          )}
        </div>

        <div className="setting-block" id="settings-window">
          <h2>窗口与截图</h2>
          <p className="setting-desc">
            控制关闭主窗口时的行为，以及截屏原图是否归档保存。关闭「保存截屏原图」后，截屏只用于本次识别与预览，不会留在硬盘或笔记里；历史遗留的无引用截图可一键清理。
          </p>
          <label className="switch-row">
            <input
              type="checkbox"
              checked={settings?.closeToTray ?? true}
              onChange={(event) => void toggleWindowSetting('closeToTray', event.target.checked)}
            />
            <span>关闭主窗口时驻留托盘（后台继续运行，热键/划词可用）</span>
          </label>
          <label className="switch-row" style={{ marginTop: 8 }}>
            <input
              type="checkbox"
              checked={settings?.saveScreenshot ?? true}
              onChange={(event) => void toggleWindowSetting('saveScreenshot', event.target.checked)}
            />
            <span>截屏后保存原图到本地（screenshots/，保存笔记时记录路径）</span>
          </label>
          <div className="actions-row left">
            <button
              className="btn"
              disabled={cleanupBusy}
              onClick={() => void cleanupScreenshots()}
            >
              {cleanupBusy ? '清理中…' : '清理未被笔记引用的截图'}
            </button>
            {cleanupMessage && (
              <span className={cleanupMessage.kind === 'ok' ? 'msg ok inline' : 'msg warn inline'}>
                {cleanupMessage.text}
              </span>
            )}
          </div>
          {windowMessage && (
            <p className={windowMessage.kind === 'ok' ? 'msg ok' : 'msg warn'}>
              {windowMessage.text}
            </p>
          )}
        </div>

        <div className="setting-block" id="settings-ocr">
          <h2>截屏文字识别（OCR）</h2>
          <p className="setting-desc">
            截屏后把图片识别成文字。内置 PP-OCR 端侧引擎（PaddleOCR PP-OCRv4，ONNX
            离线推理，不联网、不上传图片），返回每行置信度，对浅色字幕、小字、复杂背景和中英混排更稳；Windows
            系统 OCR 更快但无置信度。
          </p>
          <div className="preset-row">
            {OCR_ENGINE_OPTIONS.map((item) => (
              <button
                key={item.value}
                type="button"
                className={ocrEngine === item.value ? 'preset-chip active' : 'preset-chip'}
                title={item.hint}
                onClick={() => void applyOcrEngine(item.value)}
              >
                {item.label}
              </button>
            ))}
          </div>
          <p className="setting-desc">
            {OCR_ENGINE_OPTIONS.find((item) => item.value === ocrEngine)?.hint ?? ''}
          </p>
          {ocrMessage && (
            <p className={ocrMessage.kind === 'ok' ? 'msg ok' : 'msg warn'}>{ocrMessage.text}</p>
          )}
        </div>

        <div className="setting-block" id="settings-translate">
          <h2>翻译方式与英语水平</h2>
          <p className="setting-desc">
            可以选择用 AI 大模型翻译（同时纠错、按语境释义生词），或改用 DeepL / Google
            翻译引擎（更快、更省，生词改由本地词表按水平提取，释义由引擎翻译）。AI
            模式每个服务商单独保存自己的 API Key，切换服务商时 Base URL、模型和 Key 一起切换；Key
            均用系统加密后存在本地，界面只显示掩码。
          </p>

          <div className="field-grid">
            <label className="field field-wide">
              <span className="field-label">翻译方式</span>
              <select
                className="input"
                value={provider}
                onChange={(event) => setProvider(event.target.value as TranslateProvider)}
              >
                {PROVIDERS.map((item) => (
                  <option key={item.value} value={item.value}>
                    {item.label}
                  </option>
                ))}
              </select>
            </label>

            {provider === 'ai' ? (
              <>
                <div className="field field-wide">
                  <span className="field-label">
                    AI 服务商（点一下即切换：Base URL、模型与该服务商自己的 API Key 一起切换）
                  </span>
                  <div className="preset-row">
                    {LLM_PRESETS.map((preset) => {
                      const saved = settings?.llm.profiles[preset.id]?.hasApiKey ?? false
                      const active = settings?.llm.presetId === preset.id
                      return (
                        <button
                          key={preset.id}
                          type="button"
                          className={active ? 'chip preset-chip active' : 'chip preset-chip'}
                          title={preset.hint}
                          onClick={() => void applyPreset(preset)}
                        >
                          {preset.label}
                          {saved && <span className="preset-dot" title="已保存该服务商的 Key" />}
                        </button>
                      )
                    })}
                  </div>
                  {activePreset && <span className="field-hint">{activePreset.hint}</span>}
                </div>
                <label className="field">
                  <span className="field-label">Base URL</span>
                  <input
                    className="input"
                    value={baseUrl}
                    onChange={(event) => setBaseUrl(event.target.value)}
                    placeholder="https://api.deepseek.com/v1"
                    spellCheck={false}
                  />
                </label>
                <label className="field">
                  <span className="field-label">模型</span>
                  <input
                    className="input"
                    value={model}
                    onChange={(event) => setModel(event.target.value)}
                    placeholder="deepseek-chat"
                    spellCheck={false}
                  />
                </label>
                {activePreset?.modelOptions && (
                  <div className="field field-wide">
                    <span className="field-label">
                      {activePreset.label}{' '}
                      可选模型（点选即填入模型名，选好后点「保存设置」；以平台控制台当前列表为准）
                    </span>
                    <div className="preset-row">
                      {activePreset.modelOptions.map((option) => (
                        <button
                          key={option.model}
                          type="button"
                          className={
                            model.trim() === option.model
                              ? 'chip preset-chip active'
                              : 'chip preset-chip'
                          }
                          title={option.note}
                          onClick={() => setModel(option.model)}
                        >
                          {option.label}
                          {option.recommended ? ' ★' : ''}
                        </button>
                      ))}
                    </div>
                    {activeModelOption && (
                      <span className="field-hint">{activeModelOption.note}</span>
                    )}
                  </div>
                )}
                <label className="field field-wide">
                  <span className="field-label">
                    AI API Key{activePreset ? `（${activePreset.label} 专用）` : ''}
                  </span>
                  <input
                    className="input"
                    type="password"
                    value={apiKeyInput}
                    onChange={(event) => setApiKeyInput(event.target.value)}
                    placeholder={
                      settings?.llm.hasApiKey
                        ? `已保存：${settings.llm.apiKeyMask}（留空表示不修改）`
                        : localEndpoint
                          ? '本地模型可留空 API Key'
                          : `输入 ${activePreset?.label ?? ''} 的 API Key`
                    }
                    autoComplete="off"
                    spellCheck={false}
                  />
                  {localEndpoint && (
                    <span className="field-hint">
                      本地 / 局域网地址：API Key 可留空，适用于 Ollama、LM Studio、llama.cpp 等
                      OpenAI 兼容服务
                    </span>
                  )}
                </label>
              </>
            ) : (
              <>
                <label className="field field-wide">
                  <span className="field-label">
                    {ENGINE_NAMES[provider]} API Key{provider === 'google' ? '（可留空）' : ''}
                  </span>
                  <input
                    className="input"
                    type="password"
                    value={provider === 'deepl' ? deeplKeyInput : googleKeyInput}
                    onChange={(event) => {
                      if (provider === 'deepl') setDeeplKeyInput(event.target.value)
                      else setGoogleKeyInput(event.target.value)
                    }}
                    placeholder={
                      settings?.engines[provider].hasApiKey
                        ? `已保存：${settings.engines[provider].apiKeyMask}（留空表示不修改）`
                        : provider === 'google'
                          ? '留空则使用免 Key 网页接口'
                          : `输入 ${ENGINE_NAMES[provider]} API Key`
                    }
                    autoComplete="off"
                    spellCheck={false}
                  />
                  <span className="field-hint">{ENGINE_HINTS[provider]}</span>
                </label>
              </>
            )}

            <label className="field">
              <span className="field-label">英语水平（决定生词数量与难度）</span>
              <select
                className="input"
                value={level}
                onChange={(event) => setLevel(event.target.value as EnglishLevel)}
              >
                {ENGLISH_LEVELS.map((item) => (
                  <option key={item.value} value={item.value}>
                    {item.label} · {item.vocabHint}
                  </option>
                ))}
              </select>
            </label>
          </div>

          <div className="actions-row left">
            <button className="btn primary" disabled={saving} onClick={() => void saveLlm()}>
              {saving ? '保存中…' : '保存设置'}
            </button>
            <button className="btn" disabled={testing} onClick={() => void testLlm()}>
              {testing ? '测试中…' : '测试连通'}
            </button>
            {saveMessage && (
              <span className={saveMessage.kind === 'ok' ? 'msg ok inline' : 'msg warn inline'}>
                {saveMessage.text}
              </span>
            )}
            {testMessage && (
              <span className={testMessage.kind === 'ok' ? 'msg ok inline' : 'msg warn inline'}>
                {testMessage.text}
              </span>
            )}
          </div>
        </div>

        <div className="setting-block" id="settings-podcast">
          <h2>播客</h2>
          <p className="setting-desc">
            播客的订阅刷新、播放与字幕显示偏好。播客的翻译与总结复用上方「翻译方式与英语水平」里配置的
            AI 服务商（同一个 Key 与模型）。
          </p>
          <div className="field-grid">
            <label className="field">
              <span className="field-label">自动刷新订阅</span>
              <select
                className="input"
                value={settings?.podcast.autoRefreshHours ?? 6}
                onChange={(event) =>
                  void updatePodcastSetting({ autoRefreshHours: Number(event.target.value) })
                }
              >
                <option value={0}>关闭（仅手动刷新）</option>
                <option value={3}>每 3 小时</option>
                <option value={6}>每 6 小时</option>
                <option value={12}>每 12 小时</option>
                <option value={24}>每 24 小时</option>
              </select>
            </label>
            <label className="field">
              <span className="field-label">默认倍速</span>
              <select
                className="input"
                value={settings?.podcast.defaultSpeed ?? 1}
                onChange={(event) =>
                  void updatePodcastSetting({ defaultSpeed: Number(event.target.value) })
                }
              >
                {[0.75, 1, 1.25, 1.5, 1.75, 2, 2.5].map((speed) => (
                  <option key={speed} value={speed}>
                    {speed}x
                  </option>
                ))}
              </select>
            </label>
            <label className="field">
              <span className="field-label">字幕显示</span>
              <select
                className="input"
                value={settings?.podcast.subtitleDisplay ?? 'bilingual'}
                onChange={(event) =>
                  void updatePodcastSetting({
                    subtitleDisplay: event.target.value as PodcastSettings['subtitleDisplay'],
                  })
                }
              >
                <option value="bilingual">双语（原文 + 译文）</option>
                <option value="original">仅原文</option>
                <option value="translated">仅译文</option>
              </select>
            </label>
            <label className="field">
              <span className="field-label">播客翻译模式</span>
              <select
                className="input"
                value={settings?.podcast.translationMode ?? 'full'}
                onChange={(event) =>
                  void updatePodcastSetting({
                    translationMode: event.target.value as PodcastSettings['translationMode'],
                  })
                }
              >
                <option value="full">完整翻译（逐句译文）</option>
                <option value="keyword">关键词（只标超出水平的生词）</option>
              </select>
            </label>
            <label className="field">
              <span className="field-label">播客词汇水平（关键词模式用）</span>
              <select
                className="input"
                value={settings?.podcast.keywordLevel ?? settings?.englishLevel ?? 'cet4'}
                onChange={(event) =>
                  void updatePodcastSetting({ keywordLevel: event.target.value as EnglishLevel })
                }
              >
                {ENGLISH_LEVELS.map((item) => (
                  <option key={item.value} value={item.value}>
                    {item.label}（{item.vocabHint}）
                  </option>
                ))}
              </select>
            </label>
          </div>
          <label className="switch-row" style={{ marginTop: 8 }}>
            <input
              type="checkbox"
              checked={settings?.podcast.refreshOnStart ?? true}
              onChange={(event) =>
                void updatePodcastSetting({ refreshOnStart: event.target.checked })
              }
            />
            <span>启动时刷新全部订阅</span>
          </label>
          <label className="switch-row" style={{ marginTop: 8 }}>
            <input
              type="checkbox"
              checked={settings?.podcast.autoNext ?? true}
              onChange={(event) => void updatePodcastSetting({ autoNext: event.target.checked })}
            />
            <span>播完自动播放下一集</span>
          </label>
          <label className="switch-row" style={{ marginTop: 8 }}>
            <input
              type="checkbox"
              checked={settings?.podcast.autoExtend ?? true}
              onChange={(event) => void updatePodcastSetting({ autoExtend: event.target.checked })}
            />
            <span>字幕翻译自动续段（当前段剩余不足 12 句时自动翻下一段）</span>
          </label>

          <div
            className="cloud-asr-section"
            id="settings-cloud-asr"
            data-testid="cloud-asr-section"
          >
            <div className="asr-section-head">
              <span className="field-label">云端语音转写（AI 字幕模型，无官方字幕时用）</span>
              {cloudAsrProvider === 'follow' ? (
                settings?.llm.hasApiKey && (
                  <span className="ok">使用当前 AI 服务商 Key：{settings.llm.apiKeyMask}</span>
                )
              ) : settings?.podcast.cloudAsrHasApiKey ? (
                <span className="ok">API Key 已保存：{settings.podcast.cloudAsrApiKeyMask}</span>
              ) : (
                <span className="meta-text">尚未保存 API Key</span>
              )}
            </div>
            <p className="setting-desc">
              无官方字幕时点「AI 识别字幕（云端）」会把本集音频（≤30MB）上传到下面所选服务商的{' '}
              <code>/audio/transcriptions</code>；英文播客推荐 Whisper 类模型（返回逐句时间戳），
              SenseVoice 等只返回整段文本的模型也能用，会自动清洗并按句拆分、估算时间轴。
            </p>
            <div className="field field-wide">
              <span className="field-label">
                转写服务商（点一下即切换：Base URL、模型与该服务商自己的 API Key 一起切换）
              </span>
              <div className="preset-row" data-testid="cloud-asr-presets">
                {CLOUD_ASR_PRESETS.map((preset) => {
                  const active = cloudAsrProvider === preset.id
                  const saved = cloudAsrKeyedProviders.includes(preset.id)
                  return (
                    <button
                      key={preset.id}
                      type="button"
                      className={active ? 'chip preset-chip active' : 'chip preset-chip'}
                      title={preset.hint}
                      onClick={() => void applyCloudAsrPreset(preset)}
                    >
                      {preset.label}
                      {saved && <span className="preset-dot" title="已保存该服务商的 API Key" />}
                    </button>
                  )
                })}
              </div>
              {activeCloudAsrPreset && (
                <span className="field-hint">{activeCloudAsrPreset.hint}</span>
              )}
            </div>
            <div className="field-grid">
              <label className="field">
                <span className="field-label">Base URL</span>
                <input
                  className="input"
                  value={cloudAsrProvider === 'follow' ? '' : cloudAsrBaseUrl}
                  disabled={cloudAsrProvider === 'follow'}
                  placeholder={
                    cloudAsrProvider === 'follow'
                      ? `跟随当前 AI 服务商：${baseUrl || '未配置'}`
                      : 'https://api.openai.com/v1'
                  }
                  spellCheck={false}
                  onChange={(event) => setCloudAsrBaseUrl(event.target.value)}
                />
              </label>
              <label className="field">
                <span className="field-label">模型</span>
                <input
                  className="input"
                  value={cloudAsrModel}
                  placeholder="whisper-1"
                  spellCheck={false}
                  onChange={(event) => setCloudAsrModel(event.target.value)}
                />
              </label>
            </div>
            {cloudAsrModelOptions.length > 0 && (
              <div className="field field-wide">
                <span className="field-label">
                  快速选择模型（点选填入模型名，选好后点「保存设置」；以服务商控制台当前列表为准）
                </span>
                <div className="preset-row" data-testid="cloud-asr-model-chips">
                  {cloudAsrModelOptions.map((option) => (
                    <button
                      key={option.model}
                      type="button"
                      className={
                        cloudAsrModel.trim() === option.model
                          ? 'chip preset-chip active'
                          : 'chip preset-chip'
                      }
                      title={option.note}
                      onClick={() => setCloudAsrModel(option.model)}
                    >
                      {option.label}
                      {option.recommended ? ' ★' : ''}
                    </button>
                  ))}
                </div>
                {(() => {
                  const matched = cloudAsrModelOptions.find(
                    (option) => option.model === cloudAsrModel.trim(),
                  )
                  return matched ? <span className="field-hint">{matched.note}</span> : null
                })()}
              </div>
            )}
            {cloudAsrProvider === 'follow' ? (
              <p className="setting-desc">
                复用上方「翻译方式与英语水平」里当前 AI 服务商的 Base URL 与 API
                Key；要单独填写转写服务的 API Key，请点上方 OpenAI / Groq / 硅基流动 / 自定义 芯片。
              </p>
            ) : (
              <label className="field field-wide">
                <span className="field-label">
                  API Key{activeCloudAsrPreset ? `（${activeCloudAsrPreset.label} 专用）` : ''}
                </span>
                <input
                  className="input"
                  type="password"
                  value={cloudAsrKeyInput}
                  onChange={(event) => setCloudAsrKeyInput(event.target.value)}
                  placeholder={
                    settings?.podcast.cloudAsrHasApiKey
                      ? `已保存：${settings.podcast.cloudAsrApiKeyMask}（留空表示不修改）`
                      : cloudAsrLocalEndpoint
                        ? '本地 / 局域网地址可留空 API Key'
                        : `输入 ${activeCloudAsrPreset?.label ?? ''} 的 API Key`
                  }
                  autoComplete="off"
                  spellCheck={false}
                />
                <span className="field-hint">
                  {activeCloudAsrPreset?.keyHint ?? ''}
                  {cloudAsrLocalEndpoint ? '（当前 Base URL 是本地地址，可留空）' : ''}
                </span>
              </label>
            )}
            <div className="actions-row left">
              <button
                className="btn primary"
                data-testid="cloud-asr-save"
                onClick={() => void saveCloudAsr()}
              >
                保存设置
              </button>
              {asrModelMessage && (
                <span
                  className={asrModelMessage.kind === 'ok' ? 'msg ok inline' : 'msg warn inline'}
                >
                  {asrModelMessage.text}
                </span>
              )}
            </div>
          </div>

          <div className="asr-section" id="settings-local-asr">
            <div className="asr-section-head">
              <span className="field-label">本机 Whisper（离线，音频不出本机）</span>
              {asrStatus?.ready ? (
                <span className="ok">
                  运行时已安装 · {(asrStatus.runtimeBytes / 1048576).toFixed(1)} MB
                </span>
              ) : (
                <span className="meta-text">运行时未安装 · 首次下载约 112 MB</span>
              )}
              {activeLocalAsr && (
                <span className="badge" data-testid="asr-active-model">
                  当前模型：{activeLocalAsr.id}.en
                </span>
              )}
            </div>
            <p className="setting-desc">
              独立 Node 22 运行时 + sherpa-onnx 在本机执行英文 Whisper（CPU 2 线程、25
              秒分块）：首次下载模型时会先安装约 112 MB 运行时，全部文件按固定大小与 SHA-256
              校验通过后才会启用。模型仅支持英文（tiny / base / small），保存在本机数据目录的 asr/
              下，可随时删除；播放页字幕区也能直接切换已下载的模型。
            </p>
            {!asrStatus && <p className="meta-text">正在读取本机模型状态…</p>}
            {asrStatus && (
              <div className="asr-model-list">
                {asrStatus.models.map((item) => {
                  const busy = localAsrBusy === item.id || item.downloading
                  const progress =
                    asrDownloadProgress?.model === item.id ? asrDownloadProgress : null
                  return (
                    <div
                      key={item.id}
                      className="dict-card asr-model-card"
                      data-testid={`asr-model-${item.id}`}
                    >
                      <div className="dict-main">
                        <div className="word-head">
                          <span className="word-surface">{item.label}</span>
                          {item.active && <span className="badge">使用中</span>}
                          {item.installed ? (
                            <span className="ok">
                              已下载 · {(item.sizeBytes / 1048576).toFixed(1)} MB
                            </span>
                          ) : (
                            <span className="meta-text">未下载 · 约 {item.approxSizeMb} MB</span>
                          )}
                        </div>
                        <p className="setting-desc">{item.description}</p>
                        {progress && (
                          <div className="dict-progress">
                            <div
                              className="dict-progress-bar"
                              style={{ width: `${progress.percent}%` }}
                            />
                            <span className="dict-progress-text">
                              {progress.phase === 'runtime' ? '安装运行时' : '下载模型'} ·{' '}
                              {progress.asset} · {progress.percent}%
                            </span>
                          </div>
                        )}
                      </div>
                      <div className="dict-actions asr-model-actions">
                        {item.installed ? (
                          <>
                            {!item.active && (
                              <button
                                className="btn primary"
                                disabled={localAsrBusy !== null || busy}
                                onClick={() => void selectLocalAsr(item.id)}
                              >
                                使用
                              </button>
                            )}
                            <button
                              className="btn"
                              disabled={localAsrBusy !== null || busy}
                              onClick={() => void removeLocalAsr(item.id)}
                            >
                              删除
                            </button>
                          </>
                        ) : (
                          <button
                            className="btn primary"
                            disabled={localAsrBusy !== null || busy}
                            onClick={() => void downloadLocalAsr(item.id)}
                          >
                            {busy
                              ? progress
                                ? `下载中 ${progress.percent}%`
                                : '下载中…'
                              : '下载并使用'}
                          </button>
                        )}
                      </div>
                    </div>
                  )
                })}
              </div>
            )}
            {localAsrMessage && (
              <p className={localAsrMessage.kind === 'ok' ? 'msg ok' : 'msg warn'}>
                {localAsrMessage.text}
              </p>
            )}
          </div>

          <div className="setting-row" style={{ marginTop: 14, gap: 8, flexWrap: 'wrap' }}>
            <span className="field-label">下载位置</span>
            <span
              className="meta-text"
              data-testid="download-dir"
              title={downloadDirInfo?.effective ?? ''}
            >
              {downloadDirInfo?.effective ?? '…'}
            </span>
            {downloadDirInfo && downloadDirInfo.configured !== '' && (
              <span className="badge">自定义</span>
            )}
          </div>
          <div className="actions-row left">
            <button className="btn" onClick={() => void chooseDownloadDir()}>
              选择文件夹
            </button>
            <button
              className="btn"
              disabled={(downloadDirInfo?.configured ?? '') === ''}
              onClick={() => void resetDownloadDir()}
            >
              恢复默认
            </button>
            {dirMessage && (
              <span className={dirMessage.kind === 'ok' ? 'msg ok inline' : 'msg warn inline'}>
                {dirMessage.text}
              </span>
            )}
          </div>
          <p className="setting-desc">
            下载的单集音频保存在此目录（文件名「单集
            id.扩展名」）。更改目录后新下载写入新位置，已下载的文件仍按原路径播放与删除。
          </p>
        </div>

        <div className="setting-block" id="settings-export">
          <h2>数据导出</h2>
          <p className="setting-desc">
            把全部笔记导出为 CSV 表格（UTF-8 带
            BOM，含原文、译文、关键词与截图路径），或把生词本导出为 Anki 导入用
            txt（制表符分隔，正面单词+音标，背面词性释义+例句）。
          </p>
          <div className="export-row">
            <button
              className="btn"
              disabled={exportBusy !== null}
              onClick={() => void runExport('csv')}
            >
              {exportBusy === 'csv' ? '导出中…' : '导出笔记 CSV'}
            </button>
            <button
              className="btn"
              disabled={exportBusy !== null}
              onClick={() => void runExport('anki')}
            >
              {exportBusy === 'anki' ? '导出中…' : '导出生词 Anki txt'}
            </button>
          </div>
          {exportMessage && (
            <p className={exportMessage.kind === 'ok' ? 'msg ok' : 'msg warn'}>
              {exportMessage.text}
            </p>
          )}
        </div>

        <div className="setting-block" id="settings-dict">
          <h2>考纲词表与词典</h2>
          <p className="setting-desc">
            内置各考试级别考纲词表（无需下载）：引擎模式据此判断哪些词超出你的水平、值得加入生词本（只挑考纲外的词，水平越高要求越难）。还可以下载开源词典，为生词提供离线音标与中文释义，并给
            AI 模式缺失的音标补齐。
          </p>

          <div className="level-chips">
            {examLists.map((item) => (
              <span key={item.label} className="level-chip">
                {item.label} <b>{item.count.toLocaleString()}</b> 词
              </span>
            ))}
          </div>

          {dictionaries.map((dict) => {
            const progress = dictProgress[dict.id]
            const busy = dictBusy === dict.id || dict.downloading
            return (
              <div key={dict.id} className="dict-card">
                <div className="dict-main">
                  <div className="word-head">
                    <span className="word-surface">{dict.name}</span>
                    <span className="word-pos">{dict.license}</span>
                    {dict.installed ? (
                      <span className="ok">
                        已安装 · {dict.entries.toLocaleString()} 词条 ·{' '}
                        {(dict.sizeBytes / 1048576).toFixed(1)} MB
                      </span>
                    ) : (
                      <span className="meta-text">未安装 · 约 {dict.approxSizeMb} MB</span>
                    )}
                  </div>
                  <p className="setting-desc">{dict.description}</p>
                  <span className="meta-text">来源：{dict.homepage}</span>
                  {progress && (
                    <div className="dict-progress">
                      <div
                        className="dict-progress-bar"
                        style={{ width: `${progress.percent}%` }}
                      />
                      <span className="dict-progress-text">
                        {progress.phase === 'download' ? '下载中' : '建立索引'} {progress.percent}%
                      </span>
                    </div>
                  )}
                </div>
                <div className="dict-actions">
                  {dict.installed ? (
                    <button
                      className="btn"
                      disabled={dictBusy !== null || busy}
                      onClick={() => void removeDictionary(dict.id)}
                    >
                      删除
                    </button>
                  ) : (
                    <button
                      className="btn primary"
                      disabled={dictBusy !== null || busy}
                      onClick={() => void downloadDictionary(dict.id)}
                    >
                      {busy ? '下载中…' : '下载'}
                    </button>
                  )}
                </div>
              </div>
            )
          })}

          {dictMessage && (
            <p className={dictMessage.kind === 'ok' ? 'msg ok' : 'msg warn'}>{dictMessage.text}</p>
          )}
        </div>

        <div className="setting-block" id="settings-update">
          <h2>软件更新</h2>
          <p className="setting-desc">
            从 GitHub Releases（{UPDATE_REPO.owner}/{UPDATE_REPO.repo}
            ）检查新版本：发现更新后可一键下载并重启安装。更新只拉取安装包，不会上传本地数据。
          </p>

          <div className="update-info">
            <span>
              当前版本 <strong>v{update?.currentVersion ?? info?.version ?? '—'}</strong>
            </span>
            {update?.latestVersion && update.phase !== 'not-available' && (
              <span>最新版本 v{update.latestVersion}</span>
            )}
            {update?.checkedAt && (
              <span className="meta-text">上次检查：{formatUpdateTime(update.checkedAt)}</span>
            )}
          </div>

          {update?.phase === 'checking' && <p className="update-status">正在检查更新…</p>}

          {update?.phase === 'not-available' && (
            <p className="msg ok">已是最新版本（v{update.currentVersion}）</p>
          )}

          {update?.phase === 'available' && (
            <div className="update-available">
              <p className="update-status ok">
                发现新版本 v{update.latestVersion}
                {update.publishedAt ? `（发布于 ${formatUpdateTime(update.publishedAt)}）` : ''}
              </p>
              {update.releaseNotes && <pre className="update-notes">{update.releaseNotes}</pre>}
            </div>
          )}

          {update?.phase === 'downloading' && (
            <div className="update-progress">
              <div className="update-progress-bar" style={{ width: `${update.percent}%` }} />
              <span className="update-progress-text">
                下载中 {Math.round(update.percent)}%
                {update.total > 0
                  ? ` · ${formatBytes(update.transferred)} / ${formatBytes(update.total)}`
                  : ''}
                {update.bytesPerSecond > 0 ? ` · ${formatBytes(update.bytesPerSecond)}/s` : ''}
              </span>
            </div>
          )}

          {update?.phase === 'downloaded' && (
            <p className="msg ok">
              新版本 v{update.latestVersion ?? ''} 已下载完成，重启后生效（不点击也会在下次退出应用时自动安装）
            </p>
          )}

          {update?.phase === 'error' && (
            <p className="msg warn">{update.error ?? '更新失败，请稍后重试'}</p>
          )}

          {update?.phase === 'unsupported' && (
            <p className="update-hint">
              开发模式（未打包）不支持自动更新；使用安装版后可用：启动约 10 秒后自动检查，也可以在下方手动检查。
            </p>
          )}

          <div className="update-actions">
            <button
              className="btn"
              disabled={
                !update ||
                update.phase === 'unsupported' ||
                update.phase === 'checking' ||
                update.phase === 'downloading' ||
                update.phase === 'downloaded'
              }
              onClick={() => void runUpdateAction('check')}
            >
              {update?.phase === 'checking'
                ? '检查中…'
                : update?.phase === 'error' && update.errorStage !== 'download'
                  ? '重试检查'
                  : '检查更新'}
            </button>
            {update?.phase === 'available' && (
              <button className="btn primary" onClick={() => void runUpdateAction('download')}>
                下载更新
              </button>
            )}
            {update?.phase === 'error' && update.errorStage === 'download' && update.latestVersion && (
              <button className="btn primary" onClick={() => void runUpdateAction('download')}>
                重试下载
              </button>
            )}
            {update?.phase === 'downloading' && (
              <button className="btn" onClick={() => void runUpdateAction('cancel')}>
                取消下载
              </button>
            )}
            {update?.phase === 'downloaded' && (
              <button className="btn primary" onClick={() => void runUpdateAction('install')}>
                重启并安装
              </button>
            )}
            <button className="btn" onClick={() => void window.api.update.openReleasePage()}>
              打开发布页
            </button>
          </div>

          <label className="switch-row">
            <input
              type="checkbox"
              checked={settings?.update.autoCheck ?? true}
              onChange={(event) => void toggleUpdateAutoCheck(event.target.checked)}
            />
            <span>自动检查更新（启动约 10 秒后检查一次，之后每 6 小时检查；只检查不自动下载）</span>
          </label>
        </div>
      </section>
    </div>
  )
}
