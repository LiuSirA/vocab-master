import React, { useEffect, useMemo, useRef, useState } from 'react'
import {
  ArrowLeft, BookOpen, Bookmark, Check, CheckCircle2, ChevronRight, Circle, Clock, Copy, FileText,
  Languages, Minus, Plus, RefreshCw, Sparkles, Star, Volume2, X,
} from 'lucide-react'
import { store } from '../lib/store.js'
import { getWordIndex } from '../lib/data.js'
import { speak, getEffectiveAccent } from '../lib/speech.js'
import { askExplain, getAIConfig, cleanText } from '../lib/ai.js'
import {
  LEVEL_MAP, FORMS, THEMES, tokenize, wordKey, wordForms, splitSentences,
} from '../lib/reading.js'
import MnemonicSections from './MnemonicSections.jsx'
import BankTags from './BankTags.jsx'
import { LICENSE_LABELS, LICENSE_NOTES } from '../lib/feed.js'
import READ from '../data/reading.json'

const NAME_MAP = Object.fromEntries([...FORMS, ...THEMES].map((x) => [x.key, x.name]))
const COLLECTION_MAP = Object.fromEntries((READ.collections || []).map((c) => [c.key, c.name]))
const GLOSSARY = READ.glossary || {}

// 单篇阅读器：点词查义（全词库索引 + 阅读补充词表）、逐段朗读、参考译文、重点词、难句注解、阅读进度
export default function ArticleReader({
  article, stats, reading, examName, examKey, rate, progress, favorites, customWords = {}, onBack, prev, next, onOpen,
}) {
  const fontSize = reading.fontSize || 17
  const isImported = article.section !== 'classics'
  const hasTranslation = Array.isArray(article.translation) && article.translation.some(Boolean)
  const showZh = reading.translation !== false && hasTranslation
  const isDone = !!(reading.done && reading.done[article.id])
  const [selected, setSelected] = useState(null)
  const [highlight, setHighlight] = useState(true)
  const [playing, setPlaying] = useState(false)
  const [playIdx, setPlayIdx] = useState(-1)
  const [msg, setMsg] = useState('')
  const [explainMode, setExplainMode] = useState(false)
  const [ex, setEx] = useState(null)
  const [exText, setExText] = useState('')
  const [exBusy, setExBusy] = useState(false)
  const [exErr, setExErr] = useState('')
  const [exCached, setExCached] = useState(false)
  const [exUsage, setExUsage] = useState(null)
  const [exCopied, setExCopied] = useState(false)
  const exCtrl = useRef(null)
  const exSeq = useRef(0)
  const paraRefs = useRef([])
  const runRef = useRef(0)
  const lastSaved = useRef(-1)
  const readyRef = useRef(false)
  const toastTimer = useRef(null)

  const wordIndex = useMemo(() => getWordIndex(), [])
  const noteSet = useMemo(() => new Set((article.notes || []).map((n) => wordKey(n.w))), [article.id])
  const unknownSet = useMemo(() => new Set(stats?.unknownWords || []), [stats])
  const paraTokens = useMemo(() => (article.body || []).map((p) => tokenize(p)), [article.id])
  // 逐句模式：诗歌按行切分，其余按句切分
  const paraSents = useMemo(() => (article.body || []).map((p) => (
    article.form === 'poem' ? p.split('\n').map((x) => x.trim()).filter(Boolean) : splitSentences(p)
  )), [article.id])

  function toast(text) {
    setMsg(text)
    if (toastTimer.current) clearTimeout(toastTimer.current)
    toastTimer.current = setTimeout(() => setMsg(''), 2000)
  }

  function abortExplain() {
    exSeq.current++
    try { exCtrl.current?.abort() } catch { /* ignore */ }
    exCtrl.current = null
    setExBusy(false)
  }

  function closeExplain() {
    abortExplain()
    setEx(null)
    setExText('')
    setExErr('')
    setExCached(false)
    setExUsage(null)
  }

  async function generateExplain(item, force = false, clearFirst = true) {
    if (!item) return
    abortExplain()
    const seq = ++exSeq.current
    const ctrl = typeof AbortController !== 'undefined' ? new AbortController() : null
    exCtrl.current = ctrl
    setExErr('')
    setExCached(false)
    setExUsage(null)
    setExCopied(false)
    setExBusy(true)
    if (clearFirst) setExText('')
    let got = false
    try {
      const cfg = getAIConfig(store.get())
      const r = await askExplain({
        sentence: item.text,
        context: {
          prev: item.prev, next: item.next,
          title: article.title, titleZh: article.titleZh, author: article.authorZh || article.author, glossary: GLOSSARY,
        },
        config: cfg,
        signal: ctrl?.signal,
        force: !!force,
        onDelta: (delta, full) => {
          if (seq !== exSeq.current) return
          got = true
          setExText(full)
        },
      })
      if (seq !== exSeq.current) return
      setExText(r.text)
      setExCached(!!r.cached)
      setExUsage(r.usage || null)
      setExBusy(false)
      if (force) toast('已重新生成讲解')
    } catch (e) {
      if (seq !== exSeq.current) return
      if (e?.name === 'AbortError') { setExBusy(false); return }
      if (!got) setExText('')
      setExErr(e?.message || '生成失败，请稍后重试')
      setExBusy(false)
    }
  }

  function openExplain(text, pIdx, sIdx) {
    const sents = paraSents[pIdx] || []
    const prevSents = pIdx > 0 ? (paraSents[pIdx - 1] || []) : []
    const nextSents = pIdx < paraSents.length - 1 ? (paraSents[pIdx + 1] || []) : []
    const prev = sIdx > 0 ? sents[sIdx - 1] : (prevSents[prevSents.length - 1] || '')
    const next = sIdx < sents.length - 1 ? sents[sIdx + 1] : (nextSents[0] || '')
    const item = { text, prev, next, p: pIdx, s: sIdx }
    setExplainMode(true)
    setEx(null)
    setExText('')
    setExErr('')
    setExCached(false)
    setExUsage(null)
    setExBusy(false)
    setEx(item)
    generateExplain(item, false, true)
  }

  function copyExplain() {
    const plain = cleanText(exText).replace(/【[^】]*】/g, ' ').replace(/[ \t]+/g, ' ').trim()
    if (!plain) return
    try { navigator.clipboard?.writeText(plain) } catch { /* ignore */ }
    setExCopied(true)
    setTimeout(() => setExCopied(false), 1500)
  }

  function toggleExplainMode() {
    if (explainMode) {
      closeExplain()
      setExplainMode(false)
    } else {
      setSelected(null)
      stopSpeech()
      setExplainMode(true)
    }
  }

  function stopSpeech() {
    runRef.current++
    try { if (typeof window !== 'undefined' && window.speechSynthesis) window.speechSynthesis.cancel() } catch { /* ignore */ }
    setPlaying(false)
    setPlayIdx(-1)
  }

  // 切换文章：停止朗读、关闭查词、恢复上次阅读段落（无记录则回到顶部）
  useEffect(() => {
    setSelected(null)
    setPlaying(false)
    setPlayIdx(-1)
    abortExplain()
    setEx(null)
    setExText('')
    setExErr('')
    setExCached(false)
    setExUsage(null)
    runRef.current++
    try { if (typeof window !== 'undefined' && window.speechSynthesis) window.speechSynthesis.cancel() } catch { /* ignore */ }
    lastSaved.current = -1
    readyRef.current = false
    const last = reading.last
    const target = last && last.id === article.id ? last.para : 0
    const timer = setTimeout(() => {
      const el = paraRefs.current[target]
      try {
        if (target > 0 && el) el.scrollIntoView({ block: 'start' })
        else window.scrollTo(0, 0)
      } catch { /* ignore */ }
      lastSaved.current = target
      readyRef.current = true
    }, 80)
    return () => clearTimeout(timer)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [article.id])

  // 离开阅读器 / 卸载时清理朗读与计时器
  useEffect(() => () => {
    runRef.current++
    exSeq.current++
    try { exCtrl.current?.abort() } catch { /* ignore */ }
    try { if (typeof window !== 'undefined' && window.speechSynthesis) window.speechSynthesis.cancel() } catch { /* ignore */ }
    if (toastTimer.current) clearTimeout(toastTimer.current)
  }, [])

  // 累计阅读时长（按本地日期，独立统计）：仅页面可见且停留在阅读器内时计时，约每 15 秒落盘一次
  useEffect(() => {
    let acc = 0
    let last = Date.now()
    const flush = (force) => {
      const now = Date.now()
      const dt = Math.floor((now - last) / 1000)
      last = now
      if (dt > 0) acc += dt
      const whole = Math.floor(acc)
      if (whole > 0 && (force ? whole >= 2 : whole >= 5)) {
        acc -= whole
        store.addReadingTime(whole)
      }
    }
    const onVis = () => {
      if (document.visibilityState === 'hidden') flush(true)
      last = Date.now()
    }
    const timer = setInterval(() => {
      if (document.visibilityState === 'hidden') { last = Date.now(); return }
      flush(false)
    }, 15000)
    document.addEventListener('visibilitychange', onVis)
    return () => {
      clearInterval(timer)
      document.removeEventListener('visibilitychange', onVis)
      if (document.visibilityState !== 'hidden') flush(true)
    }
  }, [article.id])

  // 滚动时记录当前所在段落（防抖，仅在变化时写入）
  useEffect(() => {
    let timer = null
    const onScroll = () => {
      if (!readyRef.current || timer) return
      timer = setTimeout(() => {
        timer = null
        // 长文（整本名著）段落多：用二分查找定位当前段落，避免每次滚动遍历全部段落
        const els = paraRefs.current
        let idx = 0
        let lo = 0
        let hi = els.length - 1
        while (lo <= hi) {
          const mid = (lo + hi) >> 1
          const el = els[mid]
          if (!el) { lo = mid + 1; continue }
          if (el.getBoundingClientRect().top <= 140) { idx = mid; lo = mid + 1 } else hi = mid - 1
        }
        if (idx !== lastSaved.current) {
          lastSaved.current = idx
          store.setReadingLast(article.id, idx)
        }
      }, 450)
    }
    window.addEventListener('scroll', onScroll, { passive: true })
    return () => {
      window.removeEventListener('scroll', onScroll)
      if (timer) clearTimeout(timer)
    }
  }, [article.id])

  function startSpeech() {
    const synth = typeof window !== 'undefined' ? window.speechSynthesis : null
    if (!synth || typeof SpeechSynthesisUtterance === 'undefined') {
      toast('当前浏览器不支持语音朗读')
      return
    }
    try { synth.cancel() } catch { /* ignore */ }
    const runId = ++runRef.current
    const accent = getEffectiveAccent(store.get())
    const lang = accent === 'uk' ? 'en-GB' : 'en-US'
    const voices = synth.getVoices ? (synth.getVoices() || []) : []
    const voice = voices.find((v) => (v.lang || '').toLowerCase().startsWith(accent === 'uk' ? 'en-gb' : 'en-us')) ||
      voices.find((v) => /^en/i.test(v.lang || ''))
    setPlaying(true)
    const step = (i) => {
      if (runRef.current !== runId) return
      if (i >= article.body.length) {
        setPlaying(false)
        setPlayIdx(-1)
        return
      }
      try {
        const u = new SpeechSynthesisUtterance(article.body[i])
        u.lang = lang
        u.rate = Math.max(0.7, Math.min(1.3, Number(rate) || 0.85))
        if (voice) u.voice = voice
        u.onend = () => { if (runRef.current === runId) step(i + 1) }
        u.onerror = () => {
          if (runRef.current === runId) { setPlaying(false); setPlayIdx(-1) }
        }
        setPlayIdx(i)
        synth.speak(u)
      } catch {
        setPlaying(false)
        setPlayIdx(-1)
      }
    }
    step(0)
  }

  function speakWord(text) {
    stopSpeech()
    speak(text, rate)
  }

  // 点词：先按词形还原查全词库索引，再查阅读补充词表（人名、古旧词等）
  function pickWord(raw) {
    const key = wordKey(raw)
    const forms = wordForms(raw)
    let entry = null
    for (const f of forms) {
      if (wordIndex.has(f)) { entry = wordIndex.get(f); break }
    }
    let gloss = GLOSSARY[key] || null
    if (!gloss) {
      for (const f of forms) { if (GLOSSARY[f]) { gloss = GLOSSARY[f]; break } }
    }
    setSelected({ raw, key, entry, gloss })
  }

  const selWord = selected?.entry?.w || null
  const selFav = selWord ? favorites.includes(selWord) : false
  const selKnown = selWord ? !!(progress[selWord] && progress[selWord].known) : false
  const selCustom = selected ? !!customWords[wordKey(selWord || selected.raw)] : false

  function toggleCustom() {
    if (!selected) return
    const w = selWord || selected.raw
    const key = wordKey(w)
    if (customWords[key]) {
      store.removeCustomWord(key)
      toast(`已从生词本移出「${w}」`)
      return
    }
    const t = selected.entry ? selected.entry.t : (selected.gloss?.t ? [selected.gloss.t] : [])
    store.addCustomWord({
      w,
      ph: selected.entry?.ph || selected.gloss?.ph || '',
      t,
      from: article.title,
    })
    toast(`已加入生词本：${w}（可在「词库」页查看）`)
  }
  const level = LEVEL_MAP[article.level] || { code: article.level, name: '' }
  const formName = NAME_MAP[article.form] || (article.form === 'science' ? '科普' : article.form === 'news' ? '新闻' : article.form)
  const byLine = isImported
    ? [article.author, article.published].filter((x, i, arr) => x && arr.indexOf(x) === i).join(' · ')
    : `${article.authorZh}（${article.author}）· ${article.published}`
  const sourceLine = isImported
    ? `${article.source}${article.origin === 'sync' ? ' · 来自 NAS 同步' : article.origin === 'rss' ? ' · 来自 RSS' : ' · 本机导入'}`
    : null

  return (
    <div className="reader" style={{ '--rd-fs': `${fontSize}px` }}>
      <div className="rd-topbar">
        <button className="rd-back" onClick={onBack}><ArrowLeft size={18} /> 书单</button>
        <div className="rd-top-actions">
          <button
            className={`rd-tool ${explainMode ? 'on' : ''}`}
            onClick={toggleExplainMode}
            aria-pressed={explainMode}
            title="逐句讲解：点击句子查看译文、结构与词汇解析"
          ><Sparkles size={15} /> AI 讲解</button>
          {hasTranslation && (
            <button
              className={`rd-tool ${showZh ? 'on' : ''}`}
              onClick={() => store.setReadingPref({ translation: !showZh })}
              aria-pressed={showZh}
              title="显示 / 隐藏中文参考译文"
            ><Languages size={15} /> 译文</button>
          )}
          <button
            className={`rd-tool ${playing ? 'on' : ''}`}
            onClick={() => (playing ? stopSpeech() : startSpeech())}
            title="从开头逐段朗读全文"
          ><Volume2 size={15} /> {playing ? '停止' : '朗读'}</button>
          <button
            className={`rd-tool ${isDone ? 'on' : ''}`}
            onClick={() => store.setReadingDone(article.id, !isDone)}
            title={isDone ? '取消已读标记' : '标记为已读完'}
          >{isDone ? <CheckCircle2 size={15} /> : <Circle size={15} />} {isDone ? '已读' : '标已读'}</button>
        </div>
      </div>

      <div className="rd-fontbar">
        <div className="rd-font-ctl">
          <button onClick={() => store.setReadingPref({ fontSize: fontSize - 1 })} disabled={fontSize <= 15} aria-label="减小字号"><Minus size={14} /></button>
          <span>{fontSize}</span>
          <button onClick={() => store.setReadingPref({ fontSize: fontSize + 1 })} disabled={fontSize >= 22} aria-label="增大字号"><Plus size={14} /></button>
        </div>
        <button
          className={`rd-tool sm ${highlight ? 'on' : ''}`}
          onClick={() => setHighlight((v) => !v)}
          aria-pressed={highlight}
        >生词高亮</button>
        <span className="rd-bank-note">生词率按「{examName}」词库估算：约 {stats?.rate ?? 0}%</span>
      </div>

      {explainMode && (
        <div className="ex-mode-tip">
          <Sparkles size={14} />
          <span>逐句讲解已开启：点击任意句子，查看 AI 译文、结构、词汇与点拨（再点「AI 讲解」可退出）</span>
        </div>
      )}

      <header className="rd-head">
        <div className="rd-badges">
          {article.level && <span className={`rd-level lv-${article.level}`} title={`参考难度（估算）：${level.code} ${level.name}`}>{level.code} {level.name}</span>}
          <span className="rd-tag">{formName}</span>
          {article.collection && <span className="rd-tag coll">{COLLECTION_MAP[article.collection] || article.collection}</span>}
          {article.excerpt && <span className="rd-tag excerpt">节选</span>}
          {isImported && article.partial && <span className="rd-tag excerpt">摘要/节选</span>}
          {isImported && <span className="rd-tag lic">{LICENSE_LABELS[article.license] || '未标注许可'}</span>}
          {(article.themes || []).map((t) => <span className="rd-tag" key={t}>{NAME_MAP[t] || t}</span>)}
        </div>
        <h1 className="rd-title">{article.title}</h1>
        {article.titleZh && <div className="rd-title-zh">{article.titleZh}</div>}
        <div className="rd-by">{byLine}</div>
        <div className="rd-meta-line">
          <span><FileText size={13} /> {article.metrics.words} 词</span>
          <span><Clock size={13} /> 约 {article.metrics.minutes} 分钟</span>
          <span>全文 {article.body.length} 段{hasTranslation && article.body.length !== (article.translation || []).length ? ` · 译文 ${article.translation.length} 段` : ''}</span>
        </div>
      </header>

      {article.summary && <div className="rd-intro">{article.summary}</div>}

      {msg && <div className="rd-toast">{msg}</div>}

      <div className="rd-body">
        {explainMode ? paraSents.map((sents, i) => (
          <div className={`rd-para ${playIdx === i ? 'playing' : ''}`} key={i} ref={(el) => { paraRefs.current[i] = el }}>
            <p className="rd-en rd-en-sent">
              {sents.map((s, j) => (
                <span
                  key={j}
                  className={`rd-sent ${ex && ex.p === i && ex.s === j ? 'active' : ''}`}
                  role="button"
                  tabIndex={0}
                  onClick={() => openExplain(s, i, j)}
                  onKeyDown={(ev) => {
                    if (ev.key === 'Enter' || ev.key === ' ') { ev.preventDefault(); openExplain(s, i, j) }
                  }}
                >{s}{j < sents.length - 1 ? (article.form === 'poem' ? '\n' : ' ') : ''}</span>
              ))}
            </p>
            {showZh && article.translation[i] && <p className="rd-zh">{article.translation[i]}</p>}
          </div>
        )) : paraTokens.map((segs, i) => (
          <div className={`rd-para ${playIdx === i ? 'playing' : ''}`} key={i} ref={(el) => { paraRefs.current[i] = el }}>
            <p className="rd-en">
              {segs.map((seg, j) => {
                if (seg.type !== 'word') return <React.Fragment key={j}>{seg.text}</React.Fragment>
                let cls = 'rd-w'
                if (noteSet.has(seg.key)) cls += ' note'
                if (highlight && unknownSet.has(seg.key)) cls += ' unknown'
                return <span key={j} className={cls} onClick={() => pickWord(seg.text)}>{seg.text}</span>
              })}
            </p>
            {showZh && article.translation[i] && <p className="rd-zh">{article.translation[i]}</p>}
          </div>
        ))}
      </div>

      {article.notes && article.notes.length > 0 && (
        <section className="panel rd-notes">
          <div className="rd-sec-title"><BookOpen size={16} /> 本篇重点词 <small>{article.notes.length}</small></div>
          <div className="rd-note-list">
            {article.notes.map((n) => (
              <div className="rd-note-item" key={n.w}>
                <button className="rd-note-word" onClick={() => pickWord(n.w)}>{n.w}</button>
                {n.ph && <span className="rd-note-ph">/{n.ph}/</span>}
                <span className="rd-note-t">{n.t}</span>
                <button className="rd-note-play" onClick={() => speakWord(n.w)} aria-label={`朗读 ${n.w}`}><Volume2 size={14} /></button>
              </div>
            ))}
          </div>
        </section>
      )}

      {article.hard && article.hard.length > 0 && (
        <section className="panel rd-notes">
          <div className="rd-sec-title">难句注解 <small>{article.hard.length}</small></div>
          {article.hard.map((h, i) => (
            <div className="rd-hard-item" key={i}>
              <div className="rd-hard-en">{h.en}</div>
              <div className="rd-hard-zh">{h.zh}</div>
            </div>
          ))}
        </section>
      )}

      <section className="panel rd-finish">
        <button className={`rd-done-btn ${isDone ? 'on' : ''}`} onClick={() => store.setReadingDone(article.id, !isDone)}>
          {isDone ? <CheckCircle2 size={18} /> : <Circle size={18} />}
          {isDone ? '已读 · 点击取消' : '读完啦，标记已读'}
        </button>
        <div className="rd-nav-row">
          <button className="rd-nav-btn" disabled={!prev} onClick={() => prev && onOpen(prev.id)}><ArrowLeft size={15} /> 上一篇</button>
          <button className="rd-nav-btn" disabled={!next} onClick={() => next && onOpen(next.id)}>下一篇 <ChevronRight size={15} /></button>
        </div>
      </section>

      {isImported ? (
        <p className="rd-source rd-source-imp">
          来源：{sourceLine}
          {article.sourceUrl ? <> · <a href={article.sourceUrl} target="_blank" rel="noreferrer">原文链接</a></> : null}
          {' '}· {LICENSE_LABELS[article.license] || '未标注许可'}（{LICENSE_NOTES[article.license] || LICENSE_NOTES.unknown}）
          {' '}· 导入内容仅保存在本机供个人学习，请勿再分发；难度、生词率为估算，非权威分级。
        </p>
      ) : (
        <p className="rd-source">
          原文：{article.source}（公有领域，Project Gutenberg）· <a href={article.sourceUrl} target="_blank" rel="noreferrer">原始出处</a> · 中文导读、参考译文与注解由本应用编写或整理（部分长文参考译文由机器翻译辅助），仅供学习参考；难度为估算，非权威分级。
        </p>
      )}

      {ex && (
        <div className="rd-sheet-backdrop" onClick={closeExplain}>
          <div className="rd-sheet rd-explain-sheet" onClick={(e) => e.stopPropagation()} role="dialog" aria-label="逐句讲解">
            <button className="modal-close" onClick={closeExplain} aria-label="关闭讲解"><X size={20} /></button>
            <div className="ex-head">
              <span className="ex-tag"><Sparkles size={13} /> 逐句讲解</span>
              <span className="ex-from">{article.titleZh || article.title}</span>
            </div>
            <p className="ex-sentence">{ex.text}</p>
            <div className="ex-actions">
              <button className="rd-sheet-btn" onClick={() => { stopSpeech(); speak(ex.text, rate) }}><Volume2 size={15} /> 朗读本句</button>
              <button className="rd-sheet-btn" disabled={exBusy} onClick={() => generateExplain(ex, true, false)}>
                <RefreshCw size={15} /> {exBusy && exText ? '生成中…' : '重新生成'}
              </button>
              {exText && !exBusy && (
                <button className="rd-sheet-btn" onClick={copyExplain}>{exCopied ? <Check size={15} /> : <Copy size={15} />} {exCopied ? '已复制' : '复制'}</button>
              )}
            </div>
            {exErr && (
              <div className="ex-error">
                <span>{exErr}</span>
                <button onClick={() => generateExplain(ex, true, true)}>重试</button>
              </div>
            )}
            {exText ? (
              <div className="ex-result">
                <MnemonicSections text={exText} />
                {exBusy && <div className="ex-streaming">正在重新生成…</div>}
              </div>
            ) : exBusy ? (
              <div className="ex-loading">AI 正在讲解这句…</div>
            ) : null}
            <div className="ex-meta">
              {exCached && !exBusy ? '本机缓存 · ' : ''}
              {exUsage?.total ? `用量 ${exUsage.total} tokens · ` : ''}
              {getAIConfig(store.get()).provider === 'local'
                ? '当前为本地离线引擎：仅给出重点词汇与句式提示，不联网。'
                : `由 ${getAIConfig(store.get()).model || 'OpenAI 兼容服务'} 生成，可能有误，仅供学习参考。`}
            </div>
            <div className="rd-sheet-hint">讲解按「句子 + 模型」缓存于本机；点「重新生成」可换一版，结果不写入阅读进度与学习统计。</div>
          </div>
        </div>
      )}

      {selected && (
        <div className="rd-sheet-backdrop" onClick={() => setSelected(null)}>
          <div className="rd-sheet" onClick={(e) => e.stopPropagation()} role="dialog" aria-label={`查词：${selected.raw}`}>
            <button className="modal-close" onClick={() => setSelected(null)} aria-label="关闭查词"><X size={20} /></button>
            <div className="rd-sheet-word-row">
              <h3>{selected.entry ? selected.entry.w : selected.raw}</h3>
              <button
                className="audio-btn"
                onClick={() => speakWord(selected.entry ? selected.entry.w : selected.raw)}
                aria-label="朗读单词"
              ><Volume2 size={20} /></button>
            </div>
            {selWord && selWord.toLowerCase() !== selected.key && <div className="rd-sheet-form">原文词形：{selected.raw}</div>}
            {(selected.entry?.ph || selected.gloss?.ph) && (
              <div className="modal-ph">/{selected.entry?.ph || selected.gloss?.ph}/</div>
            )}
            <BankTags word={selWord || selected.raw} max={6} showNote className="rd-sheet-banks" />
            <div className="rd-sheet-defs">
              {selected.entry ? (
                selected.entry.t.map((t, i) => <div className="modal-meaning" key={i}>{t}</div>)
              ) : selected.gloss ? (
                <div className="modal-meaning">{selected.gloss.t || '（该词暂无词典释义）'}</div>
              ) : (
                <div className="rd-sheet-missing">词典未收录（可能是人名、地名或古旧拼写），可结合上下文理解。</div>
              )}
            </div>
            <div className="rd-sheet-actions">
              {selected.entry && (
                <>
                  <button
                    className={`rd-sheet-btn ${selFav ? 'on' : ''}`}
                    onClick={() => store.toggleFavorite(examKey, selWord)}
                  ><Star size={15} fill={selFav ? 'currentColor' : 'none'} /> {selFav ? '已收藏' : '收藏'}</button>
                  <button
                    className={`rd-sheet-btn ${selKnown ? 'on' : ''}`}
                    onClick={() => (selKnown ? store.unmarkKnown(examKey, selWord) : store.markKnown(examKey, selWord))}
                  ><Check size={15} /> {selKnown ? '已标熟悉' : '标为熟悉'}</button>
                </>
              )}
              <button
                className={`rd-sheet-btn rd-sheet-custom ${selCustom ? 'on' : ''}`}
                onClick={toggleCustom}
                title={selCustom ? '点击从阅读生词本移出' : '保存到本机阅读生词本（词库外的词也可加入）'}
              ><Bookmark size={15} fill={selCustom ? 'currentColor' : 'none'} /> {selCustom ? '已在生词本' : '加入生词本'}</button>
            </div>
            <div className="rd-sheet-hint">「收藏 / 标为熟悉」写入当前词库「{examName}」；「加入生词本」保存到本机阅读生词本（在「词库」页查看），词库外的词也可收藏。</div>
          </div>
        </div>
      )}
    </div>
  )
}
