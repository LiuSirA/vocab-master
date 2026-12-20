import React, { useMemo, useState, useRef, useEffect } from 'react'
import { Flame, Target, TrendingUp, CalendarDays, CheckCircle2, Brain, AlertTriangle, BarChart3, Mic, ClipboardList, Sparkles, BookOpen } from 'lucide-react'
import { useStore, todayStr } from '../lib/store.js'
import { readingSummary } from '../lib/reading.js'
import { EXAMS, useExamData } from '../lib/data.js'
import { mastery, retrievability } from '../lib/fsrs.js'
import { buildDiagnosis } from '../lib/diagnosis.js'
import { getAIConfig, getAIStatus, askDiagnosis, cleanText } from '../lib/ai.js'

function lastNDays(n) {
  const arr = []
  for (let i = n - 1; i >= 0; i--) {
    const d = new Date(Date.now() - i * 86400000)
    arr.push(`${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`)
  }
  return arr
}

export default function StatsView() {
  const state = useStore()
  const examKey = state.activeExam
  const exam = EXAMS.find((e) => e.key === examKey)
  const progress = state.progress[examKey] || {}
  const { data } = useExamData(examKey)
  const cfg = getAIConfig(state)
  const aiReady = cfg.provider === 'openai' && getAIStatus(cfg).ok
  const [diagText, setDiagText] = useState('')
  const [diagErr, setDiagErr] = useState('')
  const [diagBusy, setDiagBusy] = useState(false)
  const [diagCached, setDiagCached] = useState(false)
  const diagAbort = useRef(null)
  const diagAlive = useRef(true)

  useEffect(() => {
    diagAlive.current = true
    return () => {
      diagAlive.current = false
      try { diagAbort.current?.abort() } catch { /* ignore */ }
    }
  }, [])

  const totals = useMemo(() => {
    let learning = 0, mastered = 0, totalCorrect = 0, totalReviews = 0, lapses = 0
    for (const w of Object.values(progress)) {
      if (w.reps > 0) learning++
      const m = mastery(w)
      if (m >= 80) mastered++
      if (w.reps > 0) { totalReviews += w.reps; totalCorrect += Math.max(0, w.reps - (w.lapses || 0)) }
      lapses += w.lapses || 0
    }
    const accuracy = totalReviews ? Math.round((totalCorrect / totalReviews) * 100) : 0
    return { learning, mastered, totalReviews, lapses, accuracy }
  }, [progress])

  // 三种记忆模型
  const memory = useMemo(() => {
    const cards = Object.values(progress).filter((w) => w.reps > 0 && w.stability > 0)
    const now = Date.now()
    const DAY = 86400000

    // 模型1：记忆强度（按 FSRS 稳定度 stability 分层，单位：天）
    const strength = [
      { label: '脆弱 <1天', value: 0, color: '#ef4444' },
      { label: '初步 1-3天', value: 0, color: '#f59e0b' },
      { label: '巩固 3-10天', value: 0, color: '#3b82f6' },
      { label: '牢固 10-30天', value: 0, color: '#14b8a6' },
      { label: '长期 >30天', value: 0, color: '#10b981' },
    ]
    // 模型2：遗忘风险（当前可提取性 R，越高越记得牢）
    const risk = [
      { label: '高风险 <60%', value: 0, color: '#ef4444' },
      { label: '需复习 60-80%', value: 0, color: '#f59e0b' },
      { label: '较稳 80-95%', value: 0, color: '#3b82f6' },
      { label: '牢固 >95%', value: 0, color: '#10b981' },
    ]
    // 模型3：未来7天复习负载预测
    const forecast = []
    for (let i = 0; i < 7; i++) {
      const dayStart = now + i * DAY
      const dayEnd = dayStart + DAY
      let n = 0
      for (const w of cards) if (w.due >= dayStart && w.due < dayEnd) n++
      forecast.push({ label: i === 0 ? '今天' : `${i + 1}天后`, value: n })
    }

    for (const w of cards) {
      const s = w.stability
      if (s < 1) strength[0].value++
      else if (s < 3) strength[1].value++
      else if (s < 10) strength[2].value++
      else if (s < 30) strength[3].value++
      else strength[4].value++

      const r = retrievability(w, now)
      if (r < 0.6) risk[0].value++
      else if (r < 0.8) risk[1].value++
      else if (r < 0.95) risk[2].value++
      else risk[3].value++
    }
    return { strength, risk, forecast, learned: cards.length }
  }, [progress])

  // 复习效率：近7天每天投入(词数) vs 正确率
  const efficiency = useMemo(() => {
    return lastNDays(7).map((d) => {
      const rec = state.daily[d] || {}
      const total = rec.total || 0
      const correct = rec.correct || 0
      return { date: d, total, acc: total ? Math.round((correct / total) * 100) : 0 }
    })
  }, [state.daily])

  const days = lastNDays(35)
  const rs = useMemo(() => readingSummary(state.reading), [state.reading])
  const dayCount = (d) => (state.daily[d]?.total || 0) + (state.daily[d]?.speak || 0)
  const maxStudy = Math.max(1, ...days.map(dayCount))
  const week = lastNDays(7)
  const weekTotal = week.reduce((s, d) => s + dayCount(d), 0)
  const speak = state.speak || { total: 0, best: 0, days: {} }
  const speakToday = (speak.days || {})[todayStr()] || 0
  const speakDays = Object.keys(speak.days || {}).length

  // 学习诊断：本地规则统计；summaryText 仅在用户主动点击 AI 诊断时发送
  const diag = useMemo(() => buildDiagnosis({
    progress,
    daily: state.daily || {},
    speak,
    streak: state.streak || {},
    goal: state.settings?.dailyGoal || 30,
    words: data?.words || [],
    examFull: exam?.full || '',
  }), [progress, state.daily, speak, state.streak, state.settings?.dailyGoal, data, exam])

  async function runDiag(force = false) {
    if (diagBusy || !aiReady) return
    setDiagBusy(true); setDiagErr('')
    const ctrl = new AbortController()
    diagAbort.current = ctrl
    try {
      const r = await askDiagnosis({
        summaryText: diag.summaryText,
        config: cfg,
        signal: ctrl.signal,
        force,
        onDelta: (_d, full) => { if (diagAlive.current) setDiagText(full) },
      })
      if (diagAlive.current) { setDiagText(r.text); setDiagCached(!!r.cached) }
    } catch (e) {
      if (e?.name !== 'AbortError' && diagAlive.current) setDiagErr(e?.message || '诊断失败，请稍后重试')
    } finally {
      if (diagAlive.current) { setDiagBusy(false); diagAbort.current = null }
    }
  }
  function stopDiag() {
    try { diagAbort.current?.abort() } catch { /* ignore */ }
    setDiagBusy(false)
  }

  return (
    <div className="view stats-view">
      <header className="view-header">
        <h1>学习统计</h1>
        <p className="sub">坚持记录，看见自己的进步</p>
      </header>

      <div className="stat-cards">
        <div className="stat-card orange">
          <div className="stat-icon"><Flame size={20} /></div>
          <strong>{state.streak.current || 0}</strong>
          <span>连续打卡(天)</span>
        </div>
        <div className="stat-card green">
          <div className="stat-icon"><CheckCircle2 size={20} /></div>
          <strong>{totals.mastered}</strong>
          <span>已掌握</span>
        </div>
        <div className="stat-card blue">
          <div className="stat-icon"><TrendingUp size={20} /></div>
          <strong>{totals.accuracy}%</strong>
          <span>正确率</span>
        </div>
        <div className="stat-card purple">
          <div className="stat-icon"><Target size={20} /></div>
          <strong>{weekTotal}</strong>
          <span>本周学习</span>
        </div>
      </div>

      <section className="panel rd-stat-panel">
        <div className="panel-head">
          <div className="panel-title"><BookOpen size={17} /> 阅读统计</div>
          <span className="panel-hint">独立记录 · 不计入背词目标</span>
        </div>
        <p className="model-note">阅读器内停留且页面可见时按天累计时长；读完篇数来自阅读器的「已读」标记（含导入文章）。</p>
        <div className="overview-grid rd-stat-grid">
          <div><span>累计阅读</span><strong>{rs.totalMin} 分钟</strong></div>
          <div><span>今日阅读</span><strong>{rs.todayMin} 分钟</strong></div>
          <div><span>阅读天数</span><strong>{rs.days} 天</strong></div>
          <div><span>连续阅读</span><strong>{rs.streak} 天</strong></div>
          <div><span>读完篇数</span><strong>{rs.doneCount} 篇</strong></div>
          <div><span>本周阅读</span><strong>{rs.weekMin} 分钟</strong></div>
        </div>
      </section>

      <section className="panel">
        <div className="panel-head">
          <div className="panel-title"><CalendarDays size={17} /> 学习热力图</div>
          <span className="panel-hint">近 5 周</span>
        </div>
        <div className="heatmap">
          {days.map((d) => {
            const n = dayCount(d)
            const level = n === 0 ? 0 : n < maxStudy * 0.25 ? 1 : n < maxStudy * 0.5 ? 2 : n < maxStudy * 0.75 ? 3 : 4
            return <div key={d} className={`heat-cell lv${level}`} title={`${d}：${n} 词`} />
          })}
        </div>
        <div className="heatmap-legend">
          <span>少</span>
          {[0, 1, 2, 3, 4].map((l) => <i key={l} className={`heat-cell lv${l}`} />)}
          <span>多</span>
        </div>
      </section>

      {/* 学习诊断：本地规则 + 可选 AI 解读 */}
      <section className="panel diag-panel">
        <div className="panel-head">
          <div className="panel-title"><ClipboardList size={17} /> 学习诊断</div>
          <span className="panel-hint">本地统计 · 不联网</span>
        </div>
        <p className="model-note">根据当前词库的学习记录自动生成建议；只有点击「AI 深度诊断」才会发送汇总统计。</p>
        <div className="overview-grid diag-grid">
          <div><span>已学词</span><strong>{diag.studied}</strong></div>
          <div><span>难词</span><strong>{diag.weakCount}</strong></div>
          <div><span>今日待复习</span><strong>{diag.dueNow}</strong></div>
          <div><span>近 7 天正确率</span><strong>{diag.last7.total ? `${diag.last7.accuracy}%` : '—'}</strong></div>
        </div>
        {diag.weakTop.length > 0 && (
          <div className="diag-weak"><b>重点难词：</b>{diag.weakTop.map((x) => `${x.w}${x.meaning ? `（${x.meaning}）` : ''}`).join(' · ')}</div>
        )}
        <ul className="diag-suggest">
          {diag.suggestions.map((sug, i) => <li key={i}>{sug}</li>)}
        </ul>
        <div className="diag-ai-row">
          {aiReady ? (
            <>
              <button className="mini-btn primary" onClick={() => runDiag(diagText !== '')} disabled={diagBusy}>
                <Sparkles size={13} /> {diagBusy ? '诊断中…' : diagText ? '重新诊断' : 'AI 深度诊断'}
              </button>
              {diagBusy && <button className="mini-btn" onClick={stopDiag}>停止</button>}
              <span className="diag-ai-hint">仅发送上面的汇总统计与最多 8 个难词</span>
            </>
          ) : (
            <span className="diag-ai-hint">在设置中启用 OpenAI 兼容服务后，可让 AI 基于上述汇总给出一周学习安排（只发送汇总统计与最多 8 个难词，不含账户与录音）。</span>
          )}
        </div>
        {diagErr && <div className="ai-error">{diagErr}</div>}
        {diagText && (
          <div className="ai-panel diag-ai-box">
            <div className="diag-ai-text">{cleanText(diagText)}</div>
            <div className="ai-foot">{diagCached ? '已缓存 · ' : ''}由 {cfg.model || 'AI'} 生成 · 仅发送了汇总统计与最多 8 个难词</div>
          </div>
        )}
      </section>

      <section className="panel">
        <div className="panel-head">
          <div className="panel-title"><BarChart3 size={17} /> 词汇掌握分布</div>
        </div>
        <p className="model-note">按掌握度分数把单词分成 4 档，看整体进度。</p>
        <MasteryDist progress={progress} />
      </section>

      {/* 模型 1：记忆强度 */}
      <section className="panel">
        <div className="panel-head">
          <div className="panel-title"><Brain size={17} /> 记忆强度分布</div>
          <span className="panel-hint">{memory.learned} 个已学词</span>
        </div>
        <p className="model-note">记忆强度＝大脑能记住这个词的"天数"。隔得越久还记得，说明记得越牢。多复习能把它从"脆弱"推向"长期"。</p>
        <DistBars data={memory.strength} total={memory.learned} />
      </section>

      {/* 模型 2：遗忘风险 */}
      <section className="panel">
        <div className="panel-head">
          <div className="panel-title"><AlertTriangle size={17} /> 遗忘风险</div>
          <span className="panel-hint">基于遗忘曲线</span>
        </div>
        <p className="model-note">根据艾宾浩斯遗忘曲线估算：现在还能想起来的概率。低于 60% 的词建议尽快复习，否则就要重新学了。</p>
        <DistBars data={memory.risk} total={memory.learned} />
      </section>

      {/* 模型 3：复习负载预测 */}
      <section className="panel">
        <div className="panel-head">
          <div className="panel-title"><CalendarDays size={17} /> 未来 7 天复习量</div>
          <span className="panel-hint">提前安排</span>
        </div>
        <p className="model-note">算法安排每天该复习多少词。提前知道哪天任务重，好分配时间。</p>
        <ForecastChart data={memory.forecast} />
      </section>

      {/* 复习效率 */}
      <section className="panel">
        <div className="panel-head">
          <div className="panel-title"><TrendingUp size={17} /> 近 7 天复习效率</div>
          <span className="panel-hint">投入 vs 产出</span>
        </div>
        <p className="model-note">柱子是当天学习量，折线是正确率。理想状态是量稳步、正确率保持高位。</p>
        <EfficiencyChart data={efficiency} />
      </section>

      <section className="panel">
        <div className="panel-head">
          <div className="panel-title"><Target size={17} /> 学习概览</div>
          <span className="panel-hint">{exam.full}</span>
        </div>
        <div className="overview-grid">
          <div><span>累计学习词次</span><strong>{totals.totalReviews}</strong></div>
          <div><span>累计遗忘次数</span><strong>{totals.lapses}</strong></div>
          <div><span>已学习单词</span><strong>{totals.learning}</strong></div>
          <div><span>总体正确率</span><strong>{totals.accuracy}%</strong></div>
        </div>
      </section>

      <section className="panel">
        <div className="panel-head">
          <div className="panel-title"><Mic size={17} /> 口语跟读</div>
          <span className="panel-hint">本地录音 · 流畅度参考</span>
        </div>
        <div className="overview-grid">
          <div><span>累计跟读(次)</span><strong>{speak.total || 0}</strong></div>
          <div><span>今日跟读(次)</span><strong>{speakToday}</strong></div>
          <div><span>练习天数</span><strong>{speakDays}</strong></div>
          <div><span>最佳流畅度</span><strong>{speak.best || '—'}</strong></div>
        </div>
      </section>
    </div>
  )
}

function countBy(progress, bucket) {
  let n = 0
  for (const w of Object.values(progress)) {
    const m = mastery(w)
    if (bucket === 0 && m === 0) n++
    else if (bucket === 1 && m > 0 && m < 40) n++
    else if (bucket === 2 && m >= 40 && m < 80) n++
    else if (bucket === 3 && m >= 80) n++
  }
  return n
}

function MasteryDist({ progress }) {
  const buckets = [
    { label: '未学习', value: countBy(progress, 0), color: '#cbd5e1' },
    { label: '初步认识', value: countBy(progress, 1), color: '#f59e0b' },
    { label: '熟悉', value: countBy(progress, 2), color: '#3b82f6' },
    { label: '已掌握', value: countBy(progress, 3), color: '#10b981' },
  ]
  const max = Math.max(1, ...buckets.map((b) => b.value))
  return (
    <div className="mastery-dist">
      {buckets.map((b) => (
        <div className="mastery-row" key={b.label}>
          <span className="mr-label">{b.label}</span>
          <div className="mr-track"><div style={{ width: `${(b.value / max) * 100}%`, background: b.color }} /></div>
          <span className="mr-value">{b.value}</span>
        </div>
      ))}
    </div>
  )
}

// 通用分布条形图（带占比）
function DistBars({ data, total }) {
  const max = Math.max(1, ...data.map((b) => b.value))
  return (
    <div className="mastery-dist">
      {data.map((b) => (
        <div className="mastery-row" key={b.label}>
          <span className="mr-label">{b.label}</span>
          <div className="mr-track"><div style={{ width: `${(b.value / max) * 100}%`, background: b.color }} /></div>
          <span className="mr-value">{b.value}{total > 0 && <em> {Math.round(b.value / total * 100)}%</em>}</span>
        </div>
      ))}
      {total === 0 && <div className="empty-mini">还没有学习数据，先去背几个词吧</div>}
    </div>
  )
}

// 未来7天复习负载柱状图
function ForecastChart({ data }) {
  const max = Math.max(1, ...data.map((d) => d.value))
  return (
    <div className="forecast-chart">
      {data.map((d, i) => (
        <div className="fc-col" key={i}>
          <div className="fc-bar-wrap"><div className="fc-bar" style={{ height: `${d.value ? Math.max(6, d.value / max * 100) : 0}%` }}><span>{d.value || ''}</span></div></div>
          <div className="fc-label">{d.label}</div>
        </div>
      ))}
    </div>
  )
}

// 近7天效率：柱=学习量，折线点=正确率
function EfficiencyChart({ data }) {
  const maxTotal = Math.max(1, ...data.map((d) => d.total))
  return (
    <div className="forecast-chart">
      {data.map((d, i) => {
        const day = d.date.slice(5)
        return (
          <div className="fc-col" key={i}>
            <div className="fc-bar-wrap">
              <div className="fc-bar eff" style={{ height: `${d.total ? Math.max(6, d.total / maxTotal * 100) : 0}%` }} />
              <div className="fc-acc" style={{ bottom: `${d.total ? Math.max(6, d.total / maxTotal * 100) : 0}%` }} title={`正确率 ${d.acc}%`}>{d.acc || ''}</div>
            </div>
            <div className="fc-label">{day}</div>
          </div>
        )
      })}
    </div>
  )
}
