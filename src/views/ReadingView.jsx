import React, { useEffect, useMemo, useRef, useState } from 'react'
import {
  BookOpen, CheckCircle2, ChevronDown, ChevronRight, ChevronUp, Clock, FileText,
  RefreshCw, RotateCcw, Search, SlidersHorizontal, Trash2, Upload, X,
} from 'lucide-react'
import { useStore, store } from '../lib/store.js'
import { useExamData, EXAMS } from '../lib/data.js'
import {
  bankStats, collectionProgress, filterArticles, filterImported, labelOf, lengthTier, overallStats,
  readingSummary, sortArticles, LEVELS, FORMS, THEMES, REGIONS, ERAS, LENGTH_TIERS, SORTS,
} from '../lib/reading.js'
import { BOARDS, LICENSE_LABELS, SECTION_META, syncDataToImported } from '../lib/feed.js'
import ArticleReader from '../components/ArticleReader.jsx'
import ImportDialog from '../components/ImportDialog.jsx'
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

  const reading = state.reading || { done: {}, last: null, fontSize: 17, translation: true, imported: [], autoSync: true, autoSyncMin: 10, time: {} }
  const done = reading.done || {}
  const imported = useMemo(() => (Array.isArray(reading.imported) ? reading.imported : []), [reading.imported])
  const autoSyncOn = reading.autoSync !== false
  const autoSyncMin = reading.autoSyncMin || 10
  const progress = state.progress[examKey] || {}
  const favorites = state.favorites[examKey] || []

  const [board, setBoard] = useState('world')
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
  const [impQuery, setImpQuery] = useState('')
  const [impSource, setImpSource] = useState('')
  const [impStatus, setImpStatus] = useState('')
  const [impSort, setImpSort] = useState('new')
  const [impOpen, setImpOpen] = useState(false)
  const [syncing, setSyncing] = useState(false)
  const [pendingDel, setPendingDel] = useState(null)
  const [confirmClear, setConfirmClear] = useState(false)
  const [msg, setMsg] = useState('')
  const listY = useRef(0)
  const backTimer = useRef(null)
  const msgTimer = useRef(null)
  const syncingRef = useRef(false)
  const autoTried = useRef({})
  const boardRef = useRef(board)
  boardRef.current = board

  // 个人生词率：按当前词库实时计算（不落盘）
  const statsById = useMemo(() => {
    const out = {}
    for (const a of [...articles, ...imported]) out[a.id] = bankStats(a, bankSet)
    return out
  }, [bankSet, imported])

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

  const boardImported = useMemo(
    () => (board === 'world' ? [] : imported.filter((a) => a.section === board)),
    [board, imported]
  )
  const boardList = board === 'world' ? articles : boardImported
  const impOverall = useMemo(() => overallStats(boardImported, done), [boardImported, done])
  const rsum = useMemo(() => readingSummary(reading), [reading])
  const impSources = useMemo(
    () => [...new Set(boardImported.map((a) => a.source).filter(Boolean))].sort((a, b) => a.localeCompare(b)),
    [boardImported]
  )
  const impSorted = useMemo(
    () => filterImported(boardImported, { query: impQuery, source: impSource, status: impStatus, sort: impSort }, done),
    [boardImported, impQuery, impSource, impStatus, impSort, done]
  )
  const impFiltered = !!(impQuery || impSource || impStatus || impSort !== 'new')

  const moreCount = [theme, region, era, length, collection, unread ? '1' : ''].filter(Boolean).length
  const anyFilter = !!(query || level || form || theme || region || era || collection || length || unread)

  function toast(text) {
    setMsg(text)
    if (msgTimer.current) clearTimeout(msgTimer.current)
    msgTimer.current = setTimeout(() => setMsg(''), 3200)
  }

  function clearAll() {
    setQuery(''); setLevel(''); setForm(''); setTheme(''); setRegion(''); setEra('')
    setCollection(''); setLength(''); setUnread(false)
  }

  function switchBoard(key) {
    if (key === board) return
    setActiveId(null)
    setBoard(key)
    setImpQuery('')
    setImpSource('')
    setImpStatus('')
    setImpSort('new')
    setMsg('')
  }

  function clearImpFilters() {
    setImpQuery('')
    setImpSource('')
    setImpStatus('')
    setImpSort('new')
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

  function handleImport(items) {
    const res = store.addReadingImported(items)
    if (res.added) {
      let t = `已导入 ${res.added} 篇`
      if (res.skipped) t += `，跳过 ${res.skipped} 篇已存在`
      if (res.dropped) t += `，超出上限淘汰 ${res.dropped} 篇较旧内容`
      toast(t)
    }
    return res
  }

  async function syncBoard(opts = {}) {
    const auto = !!opts.auto
    if (syncingRef.current || board === 'world') return
    const target = board
    const file = SECTION_META[target]?.syncFile || `${target}.json`
    // 自动同步仅在 HTTP(S) 部署（NAS）下进行；file:// 下静默跳过，保留手动导入
    if (auto && (typeof location === 'undefined' || location.protocol === 'file:')) return
    syncingRef.current = true
    setSyncing(true)
    try {
      if (typeof location !== 'undefined' && location.protocol === 'file:') {
        const err = new Error('FILE')
        err.code = 'FILE'
        throw err
      }
      const ctrl = typeof AbortController !== 'undefined' ? new AbortController() : null
      const timer = setTimeout(() => { try { ctrl?.abort() } catch { /* ignore */ } }, 8000)
      let res
      try {
        res = await fetch(`./${file}?t=${Date.now()}`, { cache: 'no-store', signal: ctrl?.signal })
      } finally { clearTimeout(timer) }
      if (!res.ok) throw new Error(`HTTP ${res.status}`)
      const data = await res.json()
      const { items, invalid } = syncDataToImported(data, { section: target })
      if (!items.length) throw new Error(invalid ? '同步文件中没有有效文章' : '同步文件为空')
      const r = store.addReadingImported(items)
      const stillHere = boardRef.current === target
      if (r.added && stillHere) {
        toast(`${auto ? '已自动同步' : '同步成功'}：新增 ${r.added} 篇${r.skipped ? `，跳过 ${r.skipped} 篇已存在` : ''}${invalid ? `（${invalid} 条无效）` : ''}`)
      } else if (!auto && stillHere) {
        toast(`已是最新：${r.skipped} 篇均已存在`)
      }
    } catch (e) {
      if (auto) return // 自动同步失败保持静默（不提示、不打断阅读）
      if (boardRef.current !== target) return // 已切换板块：不把旧板块的同步结果提示到新板块
      if (e?.code === 'FILE' || (typeof location !== 'undefined' && location.protocol === 'file:')) {
        toast(`file:// 下浏览器禁止读取本地 ${file}：请部署到 NAS/HTTP 后同步，或改用「导入」选择该文件`)
      } else if (e?.name === 'AbortError') {
        toast('同步超时（8 秒），请检查 NAS 服务或网络')
      } else {
        toast(`同步失败：${e?.message || `请确认应用同目录存在 ${file}`}`)
      }
    } finally {
      syncingRef.current = false
      setSyncing(false)
    }
  }

  function doDelete() {
    if (!pendingDel) return
    store.removeReadingImported(pendingDel.id)
    setPendingDel(null)
    toast('已删除 1 篇导入文章')
  }

  function doClear() {
    store.clearReadingImported(board)
    setConfirmClear(false)
    setImpQuery('')
    toast('已清空本板块导入文章')
  }

  // 进入「英语新闻 / 科技科普」时自动同步同目录 JSON（HTTP(S) 部署且开启自动同步；默认 10 分钟内不重复，可配置）
  useEffect(() => {
    if (board === 'world' || activeId || !autoSyncOn) return
    if (typeof location === 'undefined' || !/^https?:$/.test(location.protocol)) return
    const now = Date.now()
    if (now - (autoTried.current[board] || 0) < autoSyncMin * 60 * 1000) return
    autoTried.current[board] = now
    syncBoard({ auto: true })
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [board, activeId, autoSyncOn, autoSyncMin])

  useEffect(() => () => {
    if (backTimer.current) clearTimeout(backTimer.current)
    if (msgTimer.current) clearTimeout(msgTimer.current)
  }, [])

  const active = activeId ? boardList.find((a) => a.id === activeId) : null
  if (active) {
    const idx = boardList.findIndex((a) => a.id === active.id)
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
          customWords={state.customWords || {}}
          onBack={backToList}
          prev={idx > 0 ? boardList[idx - 1] : null}
          next={idx < boardList.length - 1 ? boardList[idx + 1] : null}
          onOpen={openArticle}
        />
      </div>
    )
  }

  const boardTabs = (
    <div className="rd-boards" role="tablist" aria-label="阅读板块">
      {BOARDS.map((b) => {
        const n = b.key === 'world' ? articles.length : imported.filter((a) => a.section === b.key).length
        return (
          <button
            key={b.key}
            type="button"
            role="tab"
            aria-selected={board === b.key}
            className={`rd-board ${board === b.key ? 'active' : ''}`}
            onClick={() => switchBoard(b.key)}
            title={b.desc}
          >
            <b>{b.name}</b><span>{n}</span>
          </button>
        )
      })}
    </div>
  )

  const modals = (
    <>
      {msg && !impOpen && !pendingDel && !confirmClear && <div className="rd-toast" role="status">{msg}</div>}
      {impOpen && (
        <ImportDialog
          section={board === 'science' ? 'science' : 'news'}
          onClose={() => setImpOpen(false)}
          onImport={handleImport}
        />
      )}
      {pendingDel && (
        <div className="rd-sheet-backdrop" onClick={() => setPendingDel(null)}>
          <div className="rd-sheet rd-confirm-sheet" role="dialog" aria-label="确认删除导入文章" onClick={(e) => e.stopPropagation()}>
            <button className="modal-close" onClick={() => setPendingDel(null)} aria-label="关闭"><X size={20} /></button>
            <h3>删除这篇导入文章？</h3>
            <p className="rd-confirm-text">《{pendingDel.title}》将从本机删除，同时清除它的已读记录与续读位置，操作不可恢复。</p>
            <div className="rd-confirm-actions">
              <button type="button" className="rd-sheet-btn" onClick={() => setPendingDel(null)}>取消</button>
              <button type="button" className="rd-sheet-btn danger rd-confirm-ok" onClick={doDelete}><Trash2 size={14} /> 删除</button>
            </div>
          </div>
        </div>
      )}
      {confirmClear && (
        <div className="rd-sheet-backdrop" onClick={() => setConfirmClear(false)}>
          <div className="rd-sheet rd-confirm-sheet" role="dialog" aria-label="确认清空导入文章" onClick={(e) => e.stopPropagation()}>
            <button className="modal-close" onClick={() => setConfirmClear(false)} aria-label="关闭"><X size={20} /></button>
            <h3>清空「{SECTION_META[board]?.name}」导入文章？</h3>
            <p className="rd-confirm-text">将删除本机保存的 {boardImported.length} 篇导入文章及其已读记录、续读位置，操作不可恢复。内置名著与其它板块不受影响。</p>
            <div className="rd-confirm-actions">
              <button type="button" className="rd-sheet-btn" onClick={() => setConfirmClear(false)}>取消</button>
              <button type="button" className="rd-sheet-btn danger rd-confirm-clear" onClick={doClear}><Trash2 size={14} /> 清空</button>
            </div>
          </div>
        </div>
      )}
    </>
  )

  // ===================== 导入板块：英语新闻 / 科技科普 =====================
  if (board !== 'world') {
    const meta = SECTION_META[board] || SECTION_META.news
    return (
      <div className="view reading-view">
        {boardTabs}
        <header className="view-header">
          <h1>{meta.name}</h1>
          <p className="sub">{meta.sub}</p>
        </header>

        <section className="panel rd-imp-bar">
          <div className="rd-imp-overview">
            <div><strong>{impOverall.done}<small> / {impOverall.total}</small></strong><span>已读篇数</span></div>
            <div><strong>{(impOverall.words || 0).toLocaleString()}</strong><span>已读词数</span></div>
            <div><strong>{imported.length}</strong><span>本机导入总数</span></div>
            <div><strong>{rsum.totalMin}</strong><span>阅读分钟</span></div>
          </div>
          <div className="rd-imp-actions">
            <button type="button" className="rd-imp-btn primary" onClick={() => setImpOpen(true)}><Upload size={15} /> 导入</button>
            <button type="button" className="rd-imp-btn" disabled={syncing} onClick={() => syncBoard()}>
              <RefreshCw size={15} className={syncing ? 'spin' : ''} /> {syncing ? '同步中…' : `同步 ${meta.syncFile}`}
            </button>
            <label
              className="rd-autosync"
              title={`通过 NAS/HTTP 访问时，进入本板块自动读取同目录 ${meta.syncFile}（默认 10 分钟内最多一次，可改间隔；仅新增条目入库）；file:// 打开时需手动导入`}
            >
              <input
                type="checkbox"
                checked={autoSyncOn}
                onChange={(e) => store.setReadingPref({ autoSync: e.target.checked })}
              />
              <span>自动同步</span>
            </label>
            {autoSyncOn && (
              <select
                className="rd-autosync-min"
                aria-label="自动同步间隔"
                value={autoSyncMin}
                onChange={(e) => store.setReadingPref({ autoSyncMin: Number(e.target.value) })}
              >
                <option value={5}>每 5 分钟</option>
                <option value={10}>每 10 分钟</option>
                <option value={30}>每 30 分钟</option>
                <option value={60}>每 60 分钟</option>
              </select>
            )}
            {boardImported.length > 0 && (
              <button type="button" className="rd-imp-btn danger" onClick={() => setConfirmClear(true)}><Trash2 size={15} /> 清空</button>
            )}
          </div>
        </section>

        {boardImported.length > 0 && (
          <div className="panel rd-filters">
            <div className="search-box rd-search">
              <Search size={18} />
              <input value={impQuery} onChange={(e) => setImpQuery(e.target.value)} placeholder="搜索标题、来源或摘要…" aria-label="搜索导入文章" />
              {impQuery && <button onClick={() => setImpQuery('')} aria-label="清空搜索"><X size={16} /></button>}
            </div>
            <div className="rd-imp-filter-row">
              <select
                className="rd-imp-source"
                aria-label="按来源筛选"
                value={impSource}
                onChange={(e) => setImpSource(e.target.value)}
              >
                <option value="">全部来源</option>
                {impSources.map((s) => <option key={s} value={s}>{s}</option>)}
              </select>
              <div className="rd-facet-chips">
                {[['', '全部'], ['unread', '未读'], ['done', '已读']].map(([k, label]) => (
                  <button
                    key={k}
                    type="button"
                    className={`f-chip rd-imp-status ${impStatus === k ? 'active' : ''}`}
                    onClick={() => setImpStatus(k)}
                  >{label}</button>
                ))}
              </div>
              <select
                className="rd-imp-sort"
                aria-label="导入文章排序"
                value={impSort}
                onChange={(e) => setImpSort(e.target.value)}
              >
                <option value="new">最新优先</option>
                <option value="old">最早优先</option>
              </select>
              {impFiltered && (
                <button type="button" className="f-chip rd-imp-reset" onClick={clearImpFilters}>
                  <RotateCcw size={12} /> 清空筛选
                </button>
              )}
            </div>
            <div className="rd-sort-row">
              <span className="rd-result">{impSorted.length} / {boardImported.length} 篇</span>
              <span className="rd-sort-hint">最多保留 60 篇 · 可按来源、未读/已读筛选</span>
            </div>
          </div>
        )}

        <div className="rd-list">
          {impSorted.map((a) => {
            const st = statsById[a.id] || { rate: 0 }
            const isDone = !!done[a.id]
            const lv = LEVELS.find((l) => l.key === a.level)
            return (
              <div
                key={a.id}
                className={`rd-card imp-card ${isDone ? 'done' : ''}`}
                role="button"
                tabIndex={0}
                onClick={() => openArticle(a.id)}
                onKeyDown={(ev) => {
                  if (ev.key === 'Enter' || ev.key === ' ') { ev.preventDefault(); openArticle(a.id) }
                }}
              >
                <div className="rd-card-top">
                  <span className={`rd-level lv-${a.level}`} title="参考难度（估算）">{lv ? `${lv.code} ${lv.name}` : a.level}</span>
                  <span className="rd-tag">{meta.formName}</span>
                  {a.partial && <span className="rd-tag excerpt" title="仅含订阅源提供的摘要或节选">摘要/节选</span>}
                  <span className="rd-tag lic">{LICENSE_LABELS[a.license] || '未标注许可'}</span>
                  <span className="rd-card-spacer" />
                  {isDone && <span className="rd-done-tag"><CheckCircle2 size={12} /> 已读</span>}
                  <button
                    type="button"
                    className="rd-imp-del"
                    aria-label={`删除 ${a.title}`}
                    title="删除这篇导入文章"
                    onClick={(e) => { e.stopPropagation(); setPendingDel(a) }}
                  ><Trash2 size={15} /></button>
                </div>
                <div className="rd-card-title">{a.title}</div>
                <div className="rd-card-by">
                  {a.source}{a.published ? ` · ${a.published}` : ''}{a.author && a.author !== a.source ? ` · ${a.author}` : ''}{a.origin === 'sync' ? ' · 同步' : ''}
                </div>
                {a.summary && <p className="rd-card-sum">{a.summary}</p>}
                <div className="rd-card-meta">
                  <span><FileText size={13} /> {a.metrics.words} 词</span>
                  <span><Clock size={13} /> 约 {a.metrics.minutes} 分钟</span>
                  <span className={`rd-rate ${st.rate >= 15 ? 'hard' : st.rate <= 6 ? 'easy' : ''}`} title={`按当前词库「${exam?.name || ''}」估算：不认识的词占全文比例`}>生词率 {st.rate}%</span>
                  {reading.last && reading.last.id === a.id && reading.last.para > 0 && (
                    <span className="rd-resume">续读 · 第 {reading.last.para + 1} 段</span>
                  )}
                  <span className="rd-card-go"><ChevronRight size={16} /></span>
                </div>
              </div>
            )
          })}
          {impSorted.length === 0 && (
            <div className="empty rd-empty rd-imp-empty">
              {boardImported.length > 0 ? (
                <>
                  <b>没有符合当前筛选条件的导入文章</b>
                  <p>已导入 {boardImported.length} 篇，可调整来源、已读状态或关键词后重试。</p>
                  <div className="rd-imp-empty-actions">
                    <button type="button" className="rd-imp-btn" onClick={clearImpFilters}><RotateCcw size={15} /> 清空筛选</button>
                  </div>
                </>
              ) : (
                <>
                  <b>还没有导入的{meta.name}文章</b>
                  <p>支持 RSS/Atom 文件、粘贴网页或书签脚本、NAS 定时生成的 {meta.syncFile}；内容只保存在本机浏览器，可点词查义、朗读、加入生词本与 AI 逐句讲解。</p>
                  <div className="rd-imp-empty-actions">
                    <button type="button" className="rd-imp-btn primary" onClick={() => setImpOpen(true)}><Upload size={15} /> 导入第一篇文章</button>
                    <button type="button" className="rd-imp-btn" onClick={() => syncBoard()}><RefreshCw size={15} /> 同步 {meta.syncFile}</button>
                  </div>
                  <p className="rd-imp-legal">VOA Learning English 文本属美国政府作品（公有领域，须注明 learningenglish.voanews.com）；商业媒体内容仅供你个人学习导入，请勿再分发。</p>
                </>
              )}
            </div>
          )}
        </div>

        <p className="rd-foot-note">
          <BookOpen size={13} /> 导入内容版权归原作者与原站所有，仅保存在本机供你个人学习，请遵守来源许可并保留出处链接；应用不会自动联网抓取或上传你导入的文章。
        </p>
        {modals}
      </div>
    )
  }

  // ===================== 世界名著（内置公版） =====================
  return (
    <div className="view reading-view">
      {boardTabs}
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
        <div className="rd-read-sum">
          累计阅读 {rsum.totalMin} 分钟 · 阅读 {rsum.days} 天 · 连续 {rsum.streak} 天（独立统计，不计入背词目标）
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
      {modals}
    </div>
  )
}
