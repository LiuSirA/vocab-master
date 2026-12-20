import React, { useMemo, useState, useEffect } from 'react'
import { ChevronRight, Flame, Target, Clock, BookOpen, BookOpenCheck, Sparkles, CalendarDays, Trophy, Library, BookMarked, Layers3, Mic, MessagesSquare } from 'lucide-react'
import { useStore, store, todayStr } from '../lib/store.js'
import { EXAMS, GROUPS, STAGE_OVERVIEW, useExamData } from '../lib/data.js'
import { isNew, isDue, mastery, isWeak } from '../lib/fsrs.js'
import READ from '../data/reading.json'

function daysUntil(dateStr) {
  if (!dateStr) return null
  const now = new Date(); now.setHours(0, 0, 0, 0)
  const target = new Date(dateStr + 'T00:00:00')
  return Math.ceil((target - now) / 86400000)
}

export default function HomeView({ onNavigate }) {
  const state = useStore()
  const activeKey = state.activeExam
  const exam = EXAMS.find((e) => e.key === activeKey)
  const { data } = useExamData(activeKey)
  const progress = state.progress[activeKey] || {}

  const stats = useMemo(() => {
    const words = data?.words || []
    let learning = 0, mastered = 0, due = 0, weak = 0
    const now = Date.now()
    for (const w of words) {
      const c = progress[w.w]
      if (!c || c.reps === 0) continue
      learning++
      if (mastery(c) >= 80) mastered++
      if (isDue(c, now)) due++
      if (isWeak(c)) weak++
    }
    const totalNew = words.length
    const untouched = totalNew - learning
    return { learning, mastered, due, untouched, totalNew, weak }
  }, [data, progress])

  const today = state.daily[todayStr()] || { new: 0, review: 0, speak: 0, total: 0 }
  const todaySpeak = today.speak || 0
  const todayDone = (today.new || 0) + (today.review || 0) + todaySpeak
  const goal = state.settings.dailyGoal
  const goalPct = Math.min(100, Math.round((todayDone / goal) * 100))
  const dleft = daysUntil(state.examDates[activeKey])
  const me = store.getActiveUser()

  // 各教材版本词汇量面板：默认跟随当前选中的中小学学段
  const K12_KEYS = ['primary', 'junior', 'senior']
  const [verStage, setVerStage] = useState(K12_KEYS.includes(activeKey) ? activeKey : 'primary')
  useEffect(() => {
    if (K12_KEYS.includes(activeKey)) setVerStage(activeKey)
  }, [activeKey])
  const verStageInfo = STAGE_OVERVIEW.find((s) => s.key === verStage)

  return (
    <div className="view home-view">
      <header className="topbar">
        <div className="brand">
          <div className="brand-mark"><BookOpen size={22} color="#fff" /></div>
          <div>
            <div className="brand-title">词海</div>
            <div className="brand-sub">Vocab Master</div>
          </div>
        </div>
        <div className="topbar-right">
          <div className="streak-badge">
            <Flame size={16} fill="#fb923c" color="#fb923c" />
            <span>{state.streak.current || 0}</span>
          </div>
          <button className="user-chip" onClick={() => onNavigate('settings')} title={`当前账户：${me.name}（点击管理账户）`}>
            <span className="user-avatar">{me.emoji}</span>
            <span className="user-name">{me.name}</span>
          </button>
        </div>
      </header>

      {/* 词库切换：按学段分组 */}
      <div className="exam-switcher grouped">
        {GROUPS.map((g) => (
          <div className="exam-group" key={g.key}>
            <span className="exam-group-label">{g.name}</span>
            <div className="exam-group-chips">
              {EXAMS.filter((e) => e.group === g.key).map((e) => (
                <button
                  key={e.key}
                  className={`exam-chip ${activeKey === e.key ? 'active' : ''}`}
                  style={{ '--chip': e.color }}
                  onClick={() => store.setActiveExam(e.key)}
                >
                  {e.name}
                </button>
              ))}
            </div>
          </div>
        ))}
      </div>

      {/* 当前考试卡片 */}
      <section className="hero-card" style={{ '--accent': exam.color }}>
        <div className="hero-top">
          <div>
            <div className="hero-label">当前词库</div>
            <div className="hero-title">{exam.full}</div>
            <div className="hero-desc">{exam.desc}</div>
          </div>
          <div className="hero-icon"><BookOpen size={30} /></div>
        </div>

        {dleft !== null && (
          <div className="countdown">
            <Clock size={15} /> <span>距考试还有</span>
            <strong>{dleft >= 0 ? `${dleft} 天` : '已过考试日'}</strong>
          </div>
        )}

        <div className="hero-stats">
          <div><strong>{stats.totalNew}</strong><span>总词数</span></div>
          <div><strong>{stats.learning}</strong><span>学习中</span></div>
          <div><strong>{stats.mastered}</strong><span>已掌握</span></div>
          <div><strong>{stats.due}</strong><span>待复习</span></div>
        </div>

        <button className="primary-btn" onClick={() => onNavigate('study')}>
          <Sparkles size={18} /> 开始今日学习
          {stats.due > 0 && <span className="btn-badge">{stats.due} 待复习</span>}
        </button>
      </section>

      {/* 学段词汇总览（综合各版本去重） */}
      <section className="stage-overview">
        <div className="stage-overview-head">
          <Layers3 size={16} /> <strong>学段词汇总览</strong>
          <span>各版本综合去重</span>
        </div>
        <div className="stage-overview-grid">
          {STAGE_OVERVIEW.map((s) => (
            <button
              key={s.key}
              className={`stage-tile ${activeKey === s.key ? 'active' : ''}`}
              style={{ '--sc': s.color }}
              onClick={() => store.setActiveExam(s.key)}
            >
              <span className="stage-emoji">{s.icon}</span>
              <strong>{s.name}</strong>
              <span className="stage-count">{s.count.toLocaleString()} <small>词</small></span>
              <span className="stage-ver">{s.versions} 个版本</span>
            </button>
          ))}
        </div>
      </section>

      {/* 各教材版本的词汇量（分别显示） */}
      {verStageInfo && (
        <section className="panel stage-versions-panel">
          <div className="sv-head">
            <div className="panel-title"><Layers3 size={17} /> 各教材词汇量</div>
            <div className="sv-tabs">
              {STAGE_OVERVIEW.map((s) => (
                <button
                  key={s.key}
                  className={`sv-tab ${verStage === s.key ? 'active' : ''}`}
                  style={{ '--sc': s.color }}
                  onClick={() => setVerStage(s.key)}
                >
                  {s.name}
                </button>
              ))}
            </div>
          </div>
          <div className="sv-sub">
            {verStageInfo.name}英语 · {verStageInfo.versions} 个教材版本 · 综合去重 <b>{verStageInfo.count.toLocaleString()}</b> 词
          </div>
          <div className="sv-grid">
            {verStageInfo.versionList.map((v) => (
              <div className={`sv-item ${v.curriculum ? 'kb' : ''}`} key={v.key}>
                <span>{v.name}</span>
                <strong>{v.count.toLocaleString()}<small> 词</small></strong>
              </div>
            ))}
          </div>
        </section>
      )}

      {/* 今日目标 */}
      <section className="panel">
        <div className="panel-head">
          <div className="panel-title"><Target size={17} /> 今日目标</div>
          <button className="link-btn" onClick={() => onNavigate('stats')}>查看详情 <ChevronRight size={14} /></button>
        </div>
        <div className="goal-row">
          <div className="goal-ring" style={{ '--pct': goalPct }}>
            <div className="goal-ring-inner">
              <strong>{todayDone}</strong>
              <span>/ {goal} 词</span>
            </div>
          </div>
          <div className="goal-info">
            <div className="goal-line"><span className="dot blue" /> 新学 <b>{today.new}</b> 词</div>
            <div className="goal-line"><span className="dot purple" /> 复习 <b>{today.review}</b> 词</div>
            <div className="goal-line"><span className="dot green" /> 跟读 <b>{todaySpeak}</b> 词</div>
            <div className="goal-tip">
              {goalPct >= 100 ? <><Trophy size={14} /> 今日目标已达成，太棒了！</> : <>加油，再学 {Math.max(0, goal - todayDone)} 个词就达标</>}
            </div>
          </div>
        </div>
      </section>

      {/* 快捷入口 */}
      <section className="quick-grid">
        <button className="quick-card" onClick={() => onNavigate('study')}>
          <div className="quick-icon blue"><BookOpen size={20} /></div>
          <div><strong>卡片学习</strong><span>间隔重复记忆</span></div>
          <ChevronRight size={16} />
        </button>
        <button className="quick-card" onClick={() => onNavigate('study', 'speak')}>
          <div className="quick-icon violet"><Mic size={20} /></div>
          <div><strong>口语跟读</strong><span>录音跟读 · 本地分析</span></div>
          <ChevronRight size={16} />
        </button>
        <button className="quick-card" onClick={() => onNavigate('conversation')}>
          <div className="quick-icon violet"><MessagesSquare size={20} /></div>
          <div><strong>口语对话</strong><span>场景对话 · 本地/AI 陪练</span></div>
          <ChevronRight size={16} />
        </button>
        <button className="quick-card" onClick={() => onNavigate('wordbook')}>
          <div className="quick-icon teal"><Library size={20} /></div>
          <div><strong>浏览词库</strong><span>按层级筛选</span></div>
          <ChevronRight size={16} />
        </button>
        <button className="quick-card" onClick={() => onNavigate('study')}>
          <div className="quick-icon rose"><BookMarked size={20} /></div>
          <div><strong>我的难词本</strong><span>{stats.weak > 0 ? `${stats.weak} 个反复记不住的词，集中攻克` : '暂时没有难词，继续学习吧'}</span></div>
          {stats.weak > 0 && <span className="weak-badge">{stats.weak}</span>}
          <ChevronRight size={16} />
        </button>
        <button className="quick-card quick-wide" onClick={() => onNavigate('reading')}>
          <div className="quick-icon amber"><BookOpenCheck size={20} /></div>
          <div><strong>名著阅读</strong><span>{READ.articles.length} 篇公版原著 · 英语新闻/科技科普导入 · 点词查义 · AI 逐句讲解</span></div>
          <ChevronRight size={16} />
        </button>
      </section>

      <p className="footer-note">{store.isRemote() ? '学习记录已同步到 NAS 局域网账户 · 也支持离线本机模式' : '数据仅保存在本机 · 支持离线使用'}</p>
    </div>
  )
}
