import React, { useState, useMemo } from 'react'
import { Search, Star, Volume2, X, Filter, Check, CheckCheck, Sparkles, FileText, BookOpen, Trash2 } from 'lucide-react'
import { useStore, store, todayStr } from '../lib/store.js'
import { EXAMS, useExamData, parseExchange, filterByVersion } from '../lib/data.js'
import { mastery, isWeak } from '../lib/fsrs.js'
import { speak } from '../lib/speech.js'
import { toSpelling } from '../lib/spelling.js'
import AiHelper from '../components/AiHelper.jsx'
import BatchMnemonic from '../components/BatchMnemonic.jsx'
import StoryModal from '../components/StoryModal.jsx'
import BankTags from '../components/BankTags.jsx'
import { buildWorksheetHtml } from '../lib/worksheet.js'

export default function WordbookView() {
  const state = useStore()
  const examKey = state.activeExam
  const exam = EXAMS.find((e) => e.key === examKey)
  const { data, loading } = useExamData(examKey)
  const progress = state.progress[examKey] || {}
  const favorites = state.favorites[examKey] || []
  const customList = useMemo(
    () => Object.values(state.customWords || {}).sort((a, b) => (b.at || 0) - (a.at || 0)),
    [state.customWords]
  )

  const [query, setQuery] = useState('')
  const [level, setLevel] = useState(0)
  const [onlyFav, setOnlyFav] = useState(false)
  const [status, setStatus] = useState(0) // 0全部 1未学 2学习中 3已掌握
  const [version, setVersion] = useState('') // 教材版本，空=全版本综合
  const [detail, setDetail] = useState(null)
  const [limit, setLimit] = useState(60)
  const [msg, setMsg] = useState('')
  const [batchOpen, setBatchOpen] = useState(false)
  const [storyOpen, setStoryOpen] = useState(false)

  const isK12 = exam?.group === 'k12'

  // 切换词库时重置版本筛选
  React.useEffect(() => { setVersion(''); setLevel(0); setLimit(60) }, [examKey])

  const filtered = useMemo(() => {
    let list = data?.words || []
    if (version) list = filterByVersion(list, version, examKey)
    if (query.trim()) {
      const q = query.trim().toLowerCase()
      list = list.filter((w) => w.w.toLowerCase().includes(q) || w.t.some((t) => t.toLowerCase().includes(q)))
    }
    if (level) list = list.filter((w) => w.lv === level)
    if (onlyFav) list = list.filter((w) => favorites.includes(w.w))
    if (status) {
      list = list.filter((w) => {
        const c = progress[w.w]
        const m = mastery(c)
        if (status === 1) return m === 0
        if (status === 2) return m > 0 && m < 80
        if (status === 3) return m >= 80
        if (status === 4) return isWeak(c)
        return true
      })
    }
    return list
  }, [data, query, level, onlyFav, status, favorites, progress, version, examKey])

  const shown = filtered.slice(0, limit)
  const weakAll = useMemo(() => (data?.words || []).filter((w) => isWeak(progress[w.w])), [data, progress])

  // 错词专项练习单：优先用当前筛选结果（如「难词」筛选），否则用当前词库全部难词；在新窗口打开可打印预览
  function makeWorksheet() {
    const src = status === 4 ? filtered : weakAll
    if (!src.length) {
      setMsg('当前词库还没有难词，先去学习几轮或把易错词标出来')
      setTimeout(() => setMsg(''), 2200)
      return
    }
    const html = buildWorksheetHtml(src, { examName: exam?.full || '', dateStr: todayStr() })
    let win = null
    try { win = window.open('', '_blank') } catch { win = null }
    if (!win) {
      setMsg('浏览器拦截了新窗口，请允许弹窗后重试')
      setTimeout(() => setMsg(''), 2200)
      return
    }
    win.document.open()
    win.document.write(html)
    win.document.close()
  }

  return (
    <div className="view wordbook-view">
      <header className="view-header">
        <h1>词库浏览</h1>
        <p className="sub">
          {exam.full} · {isK12 ? `全版本综合 ${data?.count || 0} 词` : `共 ${data?.count || 0} 词`}
        </p>
        {exam.source && <p className="source-note">词库来源：{exam.source}</p>}
      </header>

      {customList.length > 0 && (
        <section className="panel custom-word-panel">
          <div className="panel-head">
            <div className="panel-title"><BookOpen size={17} /> 阅读生词本</div>
            <span className="panel-hint">{customList.length} 词 · 来自阅读点词</span>
          </div>
          <div className="custom-word-list">
            {customList.map((w) => {
              const key = w.w.toLowerCase()
              return (
                <div className="custom-word-item" key={key}>
                  <div className="cw-main">
                    <div className="cw-head">
                      <strong>{toSpelling(w.w)}</strong>
                      {w.ph && <span className="cw-ph">/{w.ph}/</span>}
                      <BankTags word={w.w} max={2} className="cw-banks" />
                    </div>
                    <div className="cw-def">{(w.t && w.t.length) ? w.t.join('；') : '（词典未收录，可结合原文理解）'}</div>
                    {w.from && <div className="cw-from">来自《{w.from}》</div>}
                  </div>
                  <div className="cw-actions">
                    <button onClick={() => speak(w.w, state.settings.speechRate)} aria-label={`朗读 ${w.w}`} title="朗读"><Volume2 size={15} /></button>
                    <button className="custom-word-del" onClick={() => store.removeCustomWord(key)} aria-label={`移出生词本 ${w.w}`} title="移出生词本"><Trash2 size={15} /></button>
                  </div>
                </div>
              )
            })}
          </div>
          <div className="cw-foot">
            <span>仅保存在本机；词库内的词仍可在下方词库中学习。</span>
            <button
              className="mini-btn custom-word-clear"
              onClick={() => {
                if (window.confirm(`清空阅读生词本中的 ${customList.length} 个词？`)) store.clearCustomWords()
              }}
            >清空生词本</button>
          </div>
        </section>
      )}

      {isK12 && data?.versions?.length > 0 && (
        <div className="version-panel">
          <div className="version-head">
            <Filter size={14} /> <strong>教材版本</strong>
            <span>共 {data.versions.length} 个版本 · 综合去重 {data.count} 词</span>
          </div>
          <div className="version-scroll">
            <button
              className={`ver-chip ${version === '' ? 'active' : ''}`}
              onClick={() => { setVersion(''); setLimit(60) }}
            >
              全版本综合 <b>{data.count} 词</b>
            </button>
            {(data.allVersions || data.versions).map((v) => (
              <button
                key={v.key}
                className={`ver-chip ${v.curriculum ? 'kb' : ''} ${version === v.key ? 'active' : ''}`}
                onClick={() => { setVersion(v.key); setLimit(60) }}
              >
                {v.name} <b>{v.count} 词</b>
              </button>
            ))}
          </div>
          {version === '课标' && data?.curriculum?.note && (
            <p className="source-note kb-note">课标说明：{data.curriculum.note}</p>
          )}
        </div>
      )}

      <div className="search-box">
        <Search size={18} />
        <input value={query} onChange={(e) => { setQuery(e.target.value); setLimit(60) }} placeholder="搜索单词或释义…" />
        {query && <button onClick={() => setQuery('')}><X size={16} /></button>}
      </div>

      <div className="filter-row">
        <div className="filter-chips">
          {[[0, '全部'], [1, '核心'], [2, '进阶'], [3, '拔高']].map(([v, l]) => (
            <button key={v} className={`f-chip ${level === v ? 'active' : ''}`} onClick={() => { setLevel(v); setLimit(60) }}>{l}</button>
          ))}
        </div>
        <button className={`fav-toggle ${onlyFav ? 'active' : ''}`} onClick={() => setOnlyFav(!onlyFav)}>
          <Star size={15} fill={onlyFav ? 'currentColor' : 'none'} /> 收藏
        </button>
      </div>

      <div className="filter-row">
        <div className="filter-chips">
          {[[0, '全部状态'], [1, '未学习'], [2, '学习中'], [3, '已掌握'], [4, '难词']].map(([v, l]) => (
            <button key={v} className={`f-chip ${status === v ? 'active' : ''}`} onClick={() => { setStatus(v); setLimit(60) }}>{l}</button>
          ))}
        </div>
        <div className="result-actions">
          <span className="result-count">{filtered.length} 条</span>
          <button
            className="batch-known-btn"
            title="为当前筛选出的单词批量生成 AI 助记（最多 20 个，已缓存的自动跳过）"
            disabled={filtered.length === 0}
            onClick={() => setBatchOpen(true)}
          ><Sparkles size={14} /> 批量助记</button>
          <button
            className="batch-known-btn"
            title={`用${status === 4 ? '当前筛选的' : '当前词库的'}难词生成可打印练习单（看中文写单词 / 词义选择 / 例句填空，含答案）`}
            onClick={makeWorksheet}
          ><FileText size={14} /> 错词练习单</button>
          <button
            className="batch-known-btn"
            title="用当前筛选的前几个词生成英文小故事（需在设置中配置 OpenAI 兼容服务）"
            disabled={filtered.length < 2}
            onClick={() => setStoryOpen(true)}
          ><BookOpen size={14} /> 词串故事</button>
          <button
            className="batch-known-btn"
            title="把当前筛选出的单词全部标记为熟悉"
            onClick={() => {
              const unKnown = filtered.filter((w) => !(progress[w.w] && progress[w.w].known)).map((w) => w.w)
              if (!unKnown.length) { setMsg('当前结果都已标记熟悉'); setTimeout(() => setMsg(''), 2000); return }
              if (window.confirm(`把当前筛选的 ${unKnown.length} 个单词全部标记为"熟悉"？标记后将从学习队列移除。`)) {
                store.markKnown(examKey, unKnown)
                setMsg(`已标记 ${unKnown.length} 个熟悉词`); setTimeout(() => setMsg(''), 2000)
              }
            }}
          ><CheckCheck size={14} /> 批量熟悉</button>
        </div>
      </div>
      {msg && <div className="toast-msg">{msg}</div>}

      {loading ? (
        <div className="center"><div className="spinner" /></div>
      ) : (
        <div className="word-list">
          {shown.map((w) => {
            const m = mastery(progress[w.w])
            const isFav = favorites.includes(w.w)
            const isKnown = !!(progress[w.w] && progress[w.w].known)
            return (
              <div className={`word-item ${isKnown ? 'known' : ''}`} key={w.w}>
                <button className="wi-open" onClick={() => setDetail(w)} aria-label={`查看 ${toSpelling(w.w)} 的释义与例句`}>
                  <span className="wi-left">
                    <span className="wi-word">{toSpelling(w.w)}</span>
                    <span className="wi-ph">{w.ph && `/${w.ph}/`}</span>
                  </span>
                  <span className="wi-mid">
                    <span className="wi-mean">{w.t[0]}</span>
                    {isK12 && w.v && w.v.length > 0 && (
                      <span className="wi-vers">{w.v.slice(0, 3).join('·')}{w.v.length > 3 ? ` +${w.v.length - 3}` : ''}</span>
                    )}
                    <BankTags word={w.w} max={2} className="wi-banks" />
                    {m > 0 && <span className="wi-mastery"><span style={{ width: `${m}%` }} /></span>}
                  </span>
                </button>
                <div className="wi-right">
                  <button onClick={() => speak(w.w, state.settings.speechRate)} aria-label={`朗读 ${w.w}`} title="朗读发音"><Volume2 size={17} /></button>
                  <button className={isFav ? 'on' : ''} onClick={() => store.toggleFavorite(examKey, w.w)} aria-label={isFav ? `取消收藏 ${w.w}` : `收藏 ${w.w}`} title={isFav ? '取消收藏' : '收藏'}><Star size={17} fill={isFav ? 'currentColor' : 'none'} /></button>
                  <button className={isKnown ? 'known' : ''} aria-label={isKnown ? `取消熟悉 ${w.w}` : `标记熟悉 ${w.w}`} title={isKnown ? '取消熟悉' : '标记熟悉'} onClick={() => isKnown ? store.unmarkKnown(examKey, w.w) : store.markKnown(examKey, w.w)}><Check size={17} /></button>
                </div>
              </div>
            )
          })}
          {shown.length === 0 && <div className="empty">没有找到符合条件的单词</div>}
          {limit < filtered.length && (
            <button className="load-more" onClick={() => setLimit((l) => l + 60)}>加载更多（还有 {filtered.length - limit} 条）</button>
          )}
        </div>
      )}

      {detail && <WordModal word={detail} progress={progress[detail.w]} onClose={() => setDetail(null)} rate={state.settings.speechRate} />}
      {batchOpen && <BatchMnemonic words={filtered} onClose={() => setBatchOpen(false)} />}
      {storyOpen && <StoryModal words={filtered} onClose={() => setStoryOpen(false)} />}
    </div>
  )
}

function WordModal({ word, progress, onClose, rate }) {
  const m = mastery(progress)
  const ex = parseExchange(word.ex)
  return (
    <div className="modal-backdrop" onClick={onClose}>
      <div className="modal" onClick={(e) => e.stopPropagation()}>
        <button className="modal-close" onClick={onClose} aria-label="关闭单词详情" title="关闭"><X size={20} /></button>
        <div className="modal-word-row">
          <h2>{toSpelling(word.w)}</h2>
          <button className="audio-btn" onClick={() => speak(word.w, rate)} aria-label="朗读发音" title="朗读发音"><Volume2 size={22} /></button>
        </div>
        {word.ph && <div className="modal-ph">/{word.ph}/</div>}
        <BankTags word={word.w} max={6} showNote className="modal-banks" />
        <div className="modal-section">
          <div className="modal-label">中文释义</div>
          {word.t.map((t, i) => <div className="modal-meaning" key={i}>{t}</div>)}
        </div>
        {word.d && word.d.length > 0 && (
          <div className="modal-section">
            <div className="modal-label">英文释义</div>
            {word.d.map((d, i) => <div className="modal-def" key={i}>{d}</div>)}
          </div>
        )}
        {word.exs && word.exs.length > 0 && (
          <div className="modal-section">
            <div className="modal-label">场景例句 · 点击朗读</div>
            {word.exs.map((pair, i) => (
              <div className="example-item" key={i}>
                <button className="example-play" onClick={() => speak(pair[0], rate)} title="朗读例句"><Volume2 size={15} /></button>
                <div className="example-text">
                  <div className="example-en">{pair[0]}</div>
                  <div className="example-zh">{pair[1]}</div>
                </div>
              </div>
            ))}
          </div>
        )}
        {ex.length > 0 && (
          <div className="modal-section">
            <div className="modal-label">词形变化</div>
            <div className="exchange-row">
              {ex.map((e, i) => <span key={i}><b>{e.label}</b> {e.value}</span>)}
            </div>
          </div>
        )}
        <div className="modal-section">
          <AiHelper word={word} />
        </div>
        <div className="modal-mastery">
          <span>掌握度</span>
          <div className="mastery-bar"><div style={{ width: `${m}%` }} /></div>
          <strong>{m}%</strong>
        </div>
      </div>
    </div>
  )
}
