import { StrictMode, useCallback, useEffect, useState } from 'react'
import { createRoot } from 'react-dom/client'
import type { AppInfo } from '../../shared/types'
import { SettingsPage } from './SettingsPage'
import { TranslatePage } from './TranslatePage'
import { NotesPage } from './NotesPage'
import { PodcastPage } from './PodcastPage'
import { ReviewPage } from './ReviewPage'
import { WordbookPage } from './WordbookPage'
import { PlayerBar } from './podcast/PlayerBar'
import { initAsrJobBridge } from './podcast/asr-job'
import { initPlayerBridge, openPage, playEpisodeById } from './podcast/player'
import { initUpdateBridge, useUpdateState } from './update-store'
import './index.css'

const TABS = ['翻译', '笔记', '播客', '生词本', '复习', '设置'] as const

function App(): React.JSX.Element {
  const [tab, setTab] = useState<(typeof TABS)[number]>('翻译')
  /** 首次切换到某标签页时才挂载其内容（之后常驻保留状态），避免启动时同时加载四个页面 */
  const [visited, setVisited] = useState<ReadonlySet<string>>(() => new Set(['翻译']))
  const [info, setInfo] = useState<AppInfo | null>(null)
  const [notesVersion, setNotesVersion] = useState(0)
  /** 顶栏更新提示点击后要求设置页滚动到的分区（nonce 变化即触发） */
  const [settingsFocus, setSettingsFocus] = useState<{ id: string; nonce: number } | null>(null)
  const update = useUpdateState()

  function selectTab(name: (typeof TABS)[number]): void {
    setTab(name)
    setVisited((prev) => {
      if (prev.has(name)) return prev
      const next = new Set(prev)
      next.add(name)
      return next
    })
  }

  const refreshInfo = useCallback(() => {
    void window.api.app.info().then((res) => {
      if (res.ok) setInfo(res.data)
    })
  }, [])

  useEffect(() => {
    refreshInfo()
    window.api.notes.onChanged(() => setNotesVersion((value) => value + 1))
  }, [refreshInfo])

  useEffect(() => {
    // 托盘播放指令监听 + 媒体键（SMTC）处理器 + 本机识别进度桥接 + 更新状态桥接只注册一次
    initPlayerBridge()
    initAsrJobBridge()
    initUpdateBridge()
  }, [])

  const updatePill =
    update && (update.phase === 'available' || update.phase === 'downloading' || update.phase === 'downloaded')
      ? update.phase === 'available'
        ? `发现新版本 v${update.latestVersion ?? ''}`
        : update.phase === 'downloading'
          ? `更新下载 ${Math.round(update.percent)}%`
          : '重启以更新'
      : null

  return (
    <div className="app">
      <header className="topbar">
        <div className="logo">C</div>
        <div className="brand">Catchword</div>
        {info && <div className="version">v{info.version}</div>}
        {updatePill && (
          <button
            type="button"
            className={`update-pill update-pill-${update?.phase ?? 'idle'}`}
            title="查看软件更新"
            onClick={() => {
              selectTab('设置')
              setSettingsFocus({ id: 'settings-update', nonce: Date.now() })
            }}
          >
            {updatePill}
          </button>
        )}
        <nav className="tabs">
          {TABS.map((name) => (
            <button
              key={name}
              className={tab === name ? 'tab active' : 'tab'}
              onClick={() => selectTab(name)}
            >
              {name}
            </button>
          ))}
        </nav>
      </header>

      <main className="content">
        {/* 面板常驻、仅切换显示：切换标签页时保留输入、结果与列表状态；未访问过的面板不挂载 */}
        <div className={tab === '翻译' ? 'tab-panel' : 'tab-panel is-hidden'}>
          <TranslatePage
            onSaved={() => setNotesVersion((value) => value + 1)}
            onGoSettings={() => selectTab('设置')}
          />
        </div>

        <div className={tab === '笔记' ? 'tab-panel' : 'tab-panel is-hidden'}>
          {visited.has('笔记') && <NotesPage version={notesVersion} />}
        </div>
        <div className={tab === '播客' ? 'tab-panel' : 'tab-panel is-hidden'}>
          {visited.has('播客') && <PodcastPage />}
        </div>
        <div className={tab === '生词本' ? 'tab-panel' : 'tab-panel is-hidden'}>
          {visited.has('生词本') && (
            <WordbookPage
              version={notesVersion}
              onGoReview={() => selectTab('复习')}
              onOpenEpisode={(episodeId, startMs) => {
                selectTab('播客')
                openPage()
                void playEpisodeById(episodeId, startMs / 1000)
              }}
            />
          )}
        </div>
        <div className={tab === '复习' ? 'tab-panel' : 'tab-panel is-hidden'}>
          {visited.has('复习') && (
            <ReviewPage
              version={notesVersion}
              onGoWordbook={() => selectTab('生词本')}
              onOpenEpisode={(episodeId, startMs) => {
                selectTab('播客')
                openPage()
                void playEpisodeById(episodeId, startMs / 1000)
              }}
            />
          )}
        </div>
        <div className={tab === '设置' ? 'tab-panel' : 'tab-panel is-hidden'}>
          {visited.has('设置') && (
            <SettingsPage info={info} onChanged={refreshInfo} focusSection={settingsFocus} />
          )}
        </div>
      </main>

      <PlayerBar
        onExpand={() => {
          selectTab('播客')
          openPage()
        }}
      />
    </div>
  )
}

createRoot(document.getElementById('root') as HTMLElement).render(
  <StrictMode>
    <App />
  </StrictMode>,
)
