import React, { useEffect, useMemo, useRef, useState } from 'react'
import {
  BookOpen, CheckCircle2, ChevronDown, ChevronRight, ChevronUp, Clock, FileText,
  RotateCcw, Search, SlidersHorizontal, X,
} from 'lucide-react'
import { useStore } from '../lib/store.js'
import { useExamData, EXAMS } from '../lib/data.js'
import {
  bankStats, collectionProgress, filterArticles, labelOf, lengthTier, overallStats, sortArticles,
  LEVELS, FORMS, THEMES, REGIONS, ERAS, LENGTH_TIERS, SORTS,
} from '../lib/reading.js'
import ArticleReader from '../components/ArticleReader.jsx'
import READ from '../data/reading.json'

const { articles, collections } = READ
const COLLECTION_MAP = Object.fromEntries((collections || []).map((c) => [c.key, c.name]))

function FacetRow({ label, value, onChange, options, counts }) {
  return (
    <div className="rd-facet-row">
      <span className="rd-facet-label">{label}</span>
      <div className="rd-facet-chips">
        <button className={`f-chip ${!value ? 'active' : ''}`} onClick={() => onChange('')}>全部</button>
        {options.filter((o) => counts[o.key]).map((o) => (
          <button
            key={o.key}
            className={`f-chip ${value === o.key ? 'active' : ''}`}
            onClick={() => onChange(value === o.key ? '' : o.key)}
          >{o.name} <small>{counts[o.key]}</small></button>
        ))}
      </div>
    </div>
  )
}

export default function ReadingView() {
  const state = useStore()
  const examKey = state.activeExam
  const exam = EXAMS.find((e) => e.key === examKey)
  const { data } = useExamData(examKey)
  const bankSet = useMemo(() => new Set((data?.words || []).map((w) => w.w.toLowerCase())), [data])

  const reading = state.reading || { done: {}, last: null, fontSize: 17, translation: true }
  const done = reading.done || {}
  const progress = state.progress[examKey] || {}
  const favorites = state.favorites[examKey] || []

  const [activeId, setActiveId] = useState(null)
  const [query, setQuery] = useState('')
  const [level, setLevel] = useState('')
  const [form, setForm] = useState('')
  const [theme, setTheme] = useState('')
  const [region, setRegion] = useState('')
  const [era, setEra] = useState('')
  const [collection, setCollection] = useState('')
  const [length, setLength] = useState('')
  const [unread, setUnread] = useState(false)
  const [sort, setSort] = useState('default')
  const [more, setMore] = useState(false)
  const listY = useRef(0)
  const backTimer = useRef(null)

  // 个人生词率：按当前词库实时计算（不落盘）
  const statsById = useMemo(() => {
    const out = {}
    for (const a of articles) out[a.id] = bankStats(a, bankSet)
    return out
  }, [bankSet])

  // 各分面可选数量的静态统计（与其它筛选维度叠加时仍显示全量分布，便于切换）
  const counts = useMemo(() => {
    const tally = (pick) => {
      const m = {}
      for (const a of articles) {
        const vals = pick(a)
        for (const v of vals) if (v) m[v] = (m[v] || 0) + 1
      }
      return m
    }
    return {
      level: tally((a) => [a.level]),
      form: tally((a) => [a.form]),
      theme: tally((a) => a.themes || []),
      region: tally((a) => [a.region]),
      era: tally((a) => [a.era]),
      collection: tally((a) => [a.collection]),
      length: tally((a) => [lengthTier(a.metrics.words)]),
    }
  }, [])

  const overall = useMemo(() => overallStats(articles, done), [done])
  const colls = useMemo(() => collectionProgress(articles, collections, done), [done])

  const filters = { query, level, form, theme, region, era, collection, length, unread }
  const filtered = useMemo(
    () => filterArticles(articles, filters, done),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [query, level, form, theme, region, era, collection, length, unread, done]
  )
  const sorted = useMemo(
    () => sortArticles(filtered, sort, (a) => statsById[a.id]?.rate || 0),
    [filtered, sort, statsById]
  )

  const moreCount = [theme, region, era, length, collection, unread ? '1' : ''].filter(Boolean).length
  const anyFilter = !!(query || level || form || theme || region || era || collection || length || unread)

  function clearAll() {
    setQuery(''); setLevel(''); setForm(''); setTheme(''); setRegion(''); setEra('')
    setCollection(''); setLength(''); setUnread(false)
  }

  function openArticle(id) {
    if (!activeId) listY.current = (typeof window !== 'undefined' && window.scrollY) || 0
    setActiveId(id)
  }

  function backToList() {
    setActiveId(null)
    if (backTimer.current) clearTimeout(backTimer.current)
    backTimer.current = setTimeout(() => {
      try { window.scrollTo(0, listY.current || 0) } catch { /* ignore */ }
    }, 30)
  }

  useEffect(() => () => { if (backTimer.current) clearTimeout(backTimer.current) }, [])

  const active = activeId ? articles.find((a) => a.id === activeId) : null
  if (active) {
    const idx = articles.findIndex((a) => a.id === active.id)
    return (
      <div className="view reading-view">
        <ArticleReader
          key={active.id}
          article={active}
          stats={statsById[active.id]}
          reading={reading}
          examKey={examKey}
          examName={exam?.name || '当前词库'}
          rate={state.settings.speechRate}
          progress={progress}
          favorites={favorites}
          onBack={backToList}
          prev={idx > 0 ? articles[idx - 1] : null}
          next={idx < articles.length - 1 ? articles[idx + 1] : null}
          onOpen={openArticle}
        />
      </div>
    )
  }

  return (
    <div className="view reading-view">
      <header className="view-header">
        <h1>名著阅读</h1>
        <p className="sub">世界名著 · {articles.length} 篇公版原文 · 点词查义 · 中文参考译文 · AI 逐句讲解</p>
      </header>

      <section className="panel rd-stats">
        <div className="rd-stats-grid">
          <div><strong>{overall.done}<small> / {overall.total}</small></strong><span>已读篇数</span></div>
          <div><strong>{(overall.words || 0).toLocaleString()}</strong><span>已读词数</span></div>
          <div><strong>{overall.minutes || 0}</strong><span>累计分钟</span></div>
          <div><strong>{overall.done ? Math.round((overall.done / overall.total) * 100) : 0}<small>%</small></strong><span>完成度</span></div>
        </div>
        {colls.length > 0 && (
          <div className="rd-colls">
            {colls.map((c) => {
              const on = collection === c.key
              return (
                <button
                  key={c.key}
                  className={`rd-coll ${on ? 'active' : ''}`}
                  onClick={() => setCollection(on ? '' : c.key)}
                  title={`只看「${c.name}」`}
                >
                  <div className="rd-coll-top"><b>{c.name}</b><span>{c.done}/{c.total}</span></div>
                  <div className="rd-coll-bar"><div style={{ width: `${c.total ? Math.round((c.done / c.total) * 100) : 0}%` }} /></div>
                  {c.desc && <span className="rd-coll-desc">{c.desc}</span>}
                </button>
              )
            })}
          </div>
        )}
      </section>

      <div className="rd-filters panel">
        <div className="search-box rd-search">
          <Search size={18} />
          <input value={query} onChange={(e) => setQuery(e.target.value)} placeholder="搜索篇名、作者或作品…" aria-label="搜索阅读篇目" />
          {query && <button onClick={() => setQuery('')} aria-label="清空搜索"><X size={16} /></button>}
        </div>
        <FacetRow label="难度" value={level} onChange={setLevel} options={LEVELS.map((l) => ({ key: l.key, name: `${l.code} ${l.name}` }))} counts={counts.level} />
        <FacetRow label="体裁" value={form} onChange={setForm} options={FORMS} counts={counts.form} />
        <button className={`rd-more-btn ${more ? 'open' : ''}`} onClick={() => setMore((v) => !v)} aria-expanded={more}>
          <SlidersHorizontal size={14} /> 更多筛选{moreCount > 0 ? <em>{moreCount}</em> : null}
          {more ? <ChevronUp size={14} /> : <ChevronDown size={14} />}
        </button>
        {more && (
          <div className="rd-more-panel">
            <FacetRow label="题材" value={theme} onChange={setTheme} options={THEMES} counts={counts.theme} />
            <FacetRow label="地区" value={region} onChange={setRegion} options={REGIONS} counts={counts.region} />
            <FacetRow label="时代" value={era} onChange={setEra} options={ERAS} counts={counts.era} />
            <FacetRow label="篇幅" value={length} onChange={setLength} options={LENGTH_TIERS.map((t) => ({ key: t.key, name: t.name }))} counts={counts.length} />
            <FacetRow label="合集" value={collection} onChange={setCollection} options={collections.map((c) => ({ key: c.key, name: c.name }))} counts={counts.collection} />
            <div className="rd-facet-row">
              <span className="rd-facet-label">状态</span>
              <div className="rd-facet-chips">
                <button className={`f-chip ${unread ? 'active' : ''}`} onClick={() => setUnread((v) => !v)}>仅看未读 <small>{articles.length - overall.done}</small></button>
                {anyFilter && <button className="f-chip rd-reset" onClick={clearAll}><RotateCcw size={12} /> 清空筛选</button>}
              </div>
            </div>
          </div>
        )}
        <div className="rd-sort-row">
          <span className="rd-result">{sorted.length} 篇</span>
          <div className="rd-facet-chips">
            {SORTS.map((s) => (
              <button key={s.key} className={`f-chip ${sort === s.key ? 'active' : ''}`} onClick={() => setSort(s.key)}>{s.name}</button>
            ))}
          </div>
          {anyFilter && (
            <button className="rd-clear-inline" onClick={clearAll}><RotateCcw size={12} /> 清空</button>
          )}
        </div>
      </div>

      <div className="rd-list">
        {sorted.map((a) => {
          const st = statsById[a.id] || { rate: 0 }
          const isDone = !!done[a.id]
          const lv = LEVELS.find((l) => l.key === a.level)
          return (
            <button key={a.id} className={`rd-card ${isDone ? 'done' : ''}`} onClick={() => openArticle(a.id)}>
              <div className="rd-card-top">
                <span className={`rd-level lv-${a.level}`} title="参考难度（估算）">{lv ? `${lv.code} ${lv.name}` : a.level}</span>
                <span className="rd-tag">{labelOf(FORMS, a.form)}</span>
                {a.collection && <span className="rd-tag coll">{COLLECTION_MAP[a.collection] || a.collection}</span>}
                {a.excerpt && <span className="rd-tag excerpt">节选</span>}
                <span className="rd-card-spacer" />
                {isDone ? <span className="rd-done-tag"><CheckCircle2 size={12} /> 已读</span> : null}
              </div>
              <div className="rd-card-title">{a.title}</div>
              <div className="rd-card-zh">{a.titleZh}</div>
              <div className="rd-card-by">{a.authorZh}（{a.author}）· {a.published}</div>
              <p className="rd-card-sum">{a.summary}</p>
              <div className="rd-card-meta">
                <span><FileText size={13} /> {a.metrics.words} 词</span>
                <span><Clock size={13} /> 约 {a.metrics.minutes} 分钟</span>
                <span className={`rd-rate ${st.rate >= 15 ? 'hard' : st.rate <= 6 ? 'easy' : ''}`} title={`按当前词库「${exam?.name || ''}」估算：不认识的词占全文比例`}>生词率 {st.rate}%</span>
                {reading.last && reading.last.id === a.id && reading.last.para > 0 && (
                  <span className="rd-resume">续读 · 第 {reading.last.para + 1} 段</span>
                )}
                <span className="rd-card-go"><ChevronRight size={16} /></span>
              </div>
            </button>
          )
        })}
        {sorted.length === 0 && (
          <div className="empty rd-empty">
            没有符合筛选条件的篇目
            {anyFilter && <div><button className="link-btn rd-empty-btn" onClick={clearAll}><RotateCcw size={13} /> 清空筛选</button></div>}
          </div>
        )}
      </div>

      <p className="rd-foot-note">
        <BookOpen size={13} /> 篇目均取自 Project Gutenberg 的公有领域原文并做清洗；中文导读、参考译文与难句注解由本应用编写，仅供个人学习参考。难度与生词率均为估算，非权威分级；阅读进度独立保存，不计入每日背词目标与正确率。
      </p>
    </div>
  )
}
