import React, { useState, useEffect } from 'react'
import { Home, BookOpen, BookOpenCheck, Library, BarChart3, Gauge, Settings as SettingsIcon } from 'lucide-react'
import { useStore, store } from './lib/store.js'
import HomeView from './views/HomeView.jsx'
import StudyView from './views/StudyView.jsx'
import WordbookView from './views/WordbookView.jsx'
import StatsView from './views/StatsView.jsx'
import AssessmentView from './views/AssessmentView.jsx'
import SettingsView from './views/SettingsView.jsx'
import ReadingView from './views/ReadingView.jsx'
import LanLoginView from './views/LanLoginView.jsx'
import ConversationView from './views/ConversationView.jsx'
import * as remote from './lib/remote.js'
import { RefreshCw } from 'lucide-react'

const TABS = [
  { key: 'home', label: '首页', icon: Home },
  { key: 'study', label: '学习', icon: BookOpen },
  { key: 'reading', label: '阅读', icon: BookOpenCheck },
  { key: 'wordbook', label: '词库', icon: Library },
  { key: 'assess', label: '评测', icon: Gauge },
  { key: 'stats', label: '统计', icon: BarChart3 },
  { key: 'settings', label: '设置', icon: SettingsIcon },
]

export default function App() {
  const state = useStore()
  const activeId = store.getActiveId()
  const [tab, setTab] = useState('home')
  // 从首页快捷入口进入学习页时指定模式（如 'speak' 口语跟读）
  const [studyInit, setStudyInit] = useState(null)
  const theme = state.settings.theme || 'auto'
  // 启动模式：checking（探测局域网账户服务）→ local（本机账户）或 lan 登录/初始化
  const [lan, setLan] = useState({ phase: 'checking', hubBase: '', status: null, error: '' })

  function go(key, mode) {
    setStudyInit(key === 'study' && typeof mode === 'string' ? mode : null)
    setTab(key)
  }

  async function openLogin(extra = {}) {
    const base = remote.getHubBase()
    try {
      const st = await remote.probeStatus(base, 2000)
      setLan({ phase: st.needsSetup ? 'setup' : 'login', hubBase: base, status: st, error: '' })
    } catch (e) {
      setLan({ phase: 'offline', hubBase: base, status: null, error: e?.message || '无法连接局域网账户服务', ...extra })
    }
  }

  useEffect(() => {
    let alive = true
    remote.bootstrap().then((r) => {
      if (!alive) return
      if (r.mode === 'local') {
        setLan({ phase: 'local', hubBase: '', status: null, error: '' })
      } else if (r.phase === 'app') {
        store.enterRemoteUser(r.user, r.state)
        setLan({ phase: 'app', hubBase: r.hubBase, user: r.user, status: null, error: '' })
      } else {
        setLan({ phase: r.phase, hubBase: r.hubBase, status: r.status || null, error: r.error || '' })
      }
    }).catch(() => { if (alive) setLan({ phase: 'local', hubBase: '', status: null, error: '' }) })
    return () => { alive = false }
  }, [])

  async function handleAuthed(token, user) {
    const r = await remote.enterLan(token, user)
    store.enterRemoteUser(r.user, r.state)
    setLan({ phase: 'app', hubBase: remote.getHubBase(), user: r.user, status: null, error: '' })
  }

  function handleLocal() {
    setLan({ phase: 'local', hubBase: '', status: null, error: '' })
  }

  async function handleLogout() {
    await remote.logoutLan()
    store.exitRemoteMode()
    setTab('home')
    await openLogin()
  }

  useEffect(() => {
    const onExpired = () => {
      remote.clearSession()
      store.exitRemoteMode()
      setTab('home')
      openLogin()
    }
    window.addEventListener('cihai-lan-auth-expired', onExpired)
    return () => window.removeEventListener('cihai-lan-auth-expired', onExpired)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  useEffect(() => {
    const onLeave = () => remote.flushOnLeave()
    const onVis = () => { if (document.visibilityState === 'hidden') remote.flushOnLeave() }
    window.addEventListener('pagehide', onLeave)
    document.addEventListener('visibilitychange', onVis)
    return () => {
      window.removeEventListener('pagehide', onLeave)
      document.removeEventListener('visibilitychange', onVis)
    }
  }, [])

  // 主题：light / dark / auto（跟随系统）
  useEffect(() => {
    const mq = window.matchMedia ? window.matchMedia('(prefers-color-scheme: dark)') : null
    const apply = () => {
      const resolved = theme === 'auto' ? (mq?.matches ? 'dark' : 'light') : theme === 'dark' ? 'dark' : 'light'
      document.documentElement.dataset.theme = resolved
      const meta = document.querySelector('meta[name="theme-color"]')
      if (meta) meta.setAttribute('content', resolved === 'dark' ? '#0b1222' : '#f1f5f9')
    }
    apply()
    if (mq?.addEventListener) mq.addEventListener('change', apply)
    return () => { if (mq?.removeEventListener) mq.removeEventListener('change', apply) }
  }, [theme])

  // 切换账户后回到首页，并重新挂载各视图（清空视图内的临时状态）
  useEffect(() => { setTab('home') }, [activeId])

  if (lan.phase === 'checking') {
    return (
      <div className="lan-login">
        <div className="lan-login-card panel">
          <div className="lan-checking"><RefreshCw size={16} className="spin" /> 正在检查局域网账户服务…</div>
        </div>
      </div>
    )
  }

  if (lan.phase === 'login' || lan.phase === 'setup' || lan.phase === 'offline') {
    return <LanLoginView gate={lan} onAuthed={handleAuthed} onLocal={handleLocal} />
  }

  return (
    <div className="app">
      <main className="main-content" key={activeId}>
        {tab === 'home' && <HomeView onNavigate={go} />}
        {tab === 'conversation' && <ConversationView onBack={() => setTab('home')} />}
        {tab === 'study' && <StudyView initialMode={studyInit} onConsumedInitialMode={() => setStudyInit(null)} />}
        {tab === 'reading' && <ReadingView />}
        {tab === 'wordbook' && <WordbookView onNavigate={go} />}
        {tab === 'assess' && <AssessmentView />}
        {tab === 'stats' && <StatsView />}
        {tab === 'settings' && <SettingsView onLogout={handleLogout} />}
      </main>

      <nav className="bottom-nav">
        {TABS.map((t) => {
          const Icon = t.icon
          return (
            <button
              key={t.key}
              className={`nav-item ${tab === t.key ? 'active' : ''}`}
              onClick={() => go(t.key)}
            >
              <Icon size={21} strokeWidth={tab === t.key ? 2.4 : 1.9} />
              <span>{t.label}</span>
            </button>
          )
        })}
      </nav>
    </div>
  )
}
