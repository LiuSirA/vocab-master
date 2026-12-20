import React, { useState, useEffect, useMemo, useRef, useCallback } from 'react'
import {
  ChevronLeft, ChevronRight, Volume2, Star, X, Check, RotateCcw, Keyboard,
  Layers, PenLine, Headphones, ListChecks, Lightbulb, Sparkles, BookMarked, Mic, BookOpen,
} from 'lucide-react'
import { useStore, store } from '../lib/store.js'
import { EXAMS, useExamData, parseExchange, filterByVersion } from '../lib/data.js'
import { schedule, newCard, isNew, isDue, mastery, isWeak } from '../lib/fsrs.js'
import { speak } from '../lib/speech.js'
import { toSpelling, spellingEqual } from '../lib/spelling.js'
import AiHelper from '../components/AiHelper.jsx'
import SpeakPractice from '../components/SpeakPractice.jsx'
import BatchMnemonic from '../components/BatchMnemonic.jsx'
import StoryModal from '../components/StoryModal.jsx'
import BankTags from '../components/BankTags.jsx'
import { getAIConfig, askDistractors } from '../lib/ai.js'

const MODES = [
  { key: 'flash', label: '卡片记忆', icon: Layers, desc: '看词 → 回忆 → 评分' },
  { key: 'choice', label: '词义选择', icon: ListChecks, desc: '四选一辨认词义' },
  { key: 'spell', label: '拼写练习', icon: PenLine, desc: '看中文拼单词' },
  { key: 'listen', label: '听音辨词', icon: Headphones, desc: '听发音选单词' },
  { key: 'speak', label: '口语跟读', icon: Mic, desc: '跟读录音 → 本地流畅度分析' },
]

const RATINGS = [
  { r: 1, label: '忘记', sub: '明天再来', cls: 'again' },
  { r: 2, label: '困难', sub: '加强复习', cls: 'hard' },
  { r: 3, label: '良好', sub: '正常间隔', cls: 'good' },
  { r: 4, label: '简单', sub: '拉长间隔', cls: 'easy' },
]

export default function StudyView({ initialMode = null, onConsumedInitialMode } = {}) {
  const state = useStore()
  const examKey = state.activeExam
  const exam = EXAMS.find((e) => e.key === examKey)
  const { data, loading } = useExamData(examKey)
  const progress = state.progress[examKey] || {}

  const [mode, setMode] = useState(null) // null = 选模式
  const [level, setLevel] = useState(0) // 0=全部, 1/2/3
  const [version, setVersion] = useState('') // 教材版本，空=全版本综合
  const [session, setSession] = useState([])
  const [idx, setIdx] = useState(0)
  const [flipped, setFlipped] = useState(false)
  const [done, setDone] = useState(false)
  const [stats, setStats] = useState({ count: 0, correct: 0 })
  const [batchOpen, setBatchOpen] = useState(false)
  const [storyOpen, setStoryOpen] = useState(false)

  const words = data?.words || []
  const isK12 = exam?.group === 'k12'
  const pool = useMemo(() => {
    let p = version ? filterByVersion(words, version, examKey) : words
    if (level) p = p.filter((w) => w.lv === level)
    return p
  }, [words, level, version, examKey])
  // 难词列表（当前学习范围内）
  const weakWords = useMemo(
    () => pool.filter((w) => isWeak(progress[w.w])),
    [pool, progress]
  )

  // 切换词库时重置筛选
  useEffect(() => { setVersion(''); setLevel(0); setMode(null) }, [examKey])

  // 从首页快捷入口带模式进入（例如「口语跟读」）
  const initDoneRef = useRef(false)
  useEffect(() => {
    if (!initialMode || initDoneRef.current || loading || !data || mode) return
    initDoneRef.current = true
    start(initialMode)
    onConsumedInitialMode?.()
  }, [initialMode, loading, data, mode])

  // 构建学习队列：优先待复习，其次新词
  function buildQueue() {
    const now = Date.now()
    const due = pool.filter((w) => isDue(progress[w.w], now))
    const fresh = pool.filter((w) => isNew(progress[w.w]))
    // 交错：新词与复习交替，避免连续复习枯燥
    const queue = []
    const max = Math.max(due.length, fresh.length)
    for (let i = 0; i < max; i++) {
      if (due[i]) queue.push({ word: due[i], type: 'review' })
      if (fresh[i]) queue.push({ word: fresh[i], type: 'new' })
    }
    const learned = pool.filter((w) => {
      const c = progress[w.w]
      return c && c.reps > 0 && !isDue(c, now)
    })
    for (const w of learned.slice(0, 10)) queue.push({ word: w, type: 'review' })
    return queue.slice(0, 40)
  }

  function buildWeakQueue() {
    return weakWords.slice(0, 40).map((w) => ({ word: w, type: 'review' }))
  }

  // 口语跟读队列：优先已学过的词（到期复习优先），不足时补充新词，最多 15 个
  function buildSpeakQueue() {
    const learned = pool
      .filter((w) => progress[w.w] && progress[w.w].reps > 0)
      .sort((a, b) => (progress[a.w].due || 0) - (progress[b.w].due || 0))
    const base = learned.length >= 3
      ? learned
      : [...learned, ...pool.filter((w) => isNew(progress[w.w]))]
    return base.slice(0, 15).map((w) => {
      const c = progress[w.w]
      return { word: w, type: c && c.reps > 0 ? 'review' : 'new' }
    })
  }

  function start(m) {
    const q = m === 'weak' ? buildWeakQueue() : m === 'speak' ? buildSpeakQueue() : buildQueue()
    if (q.length === 0) {
      setSession([]); setMode(m); setDone(true)
      return
    }
    setSession(q); setIdx(0); setMode(m); setFlipped(false)
    setDone(false); setStats({ count: 0, correct: 0 })
  }

  function exit() {
    setBatchOpen(false); setStoryOpen(false); setMode(null); setSession([]); setDone(false)
  }

  // 键盘快捷键（桌面端）
  useEffect(() => {
    if (!mode || done) return
    function onKey(e) {
      if (e.target.tagName === 'INPUT' || e.target.tagName === 'TEXTAREA') return
      if (e.key === 'Escape' || e.key === 'ArrowLeft') { exit(); return }
      if (mode === 'flash' || mode === 'weak') {
        if (e.code === 'Space') { e.preventDefault(); if (!flipped) setFlipped(true) }
        else if (flipped && ['1', '2', '3', '4'].includes(e.key)) {
          e.preventDefault()
          onRate(session[idx].word, Number(e.key))
        }
      }
      // choice / listen / spell 的字母键在各自组件内处理
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [mode, done, flipped, idx, session])

  function onRate(word, rating) {
    const card = progress[word.w] || newCard()
    const next = schedule(card, rating)
    store.setProgress(examKey, word.w, next)
    store.recordStudy({ type: 'new', correct: rating >= 3 })
    setStats((s) => ({ count: s.count + 1, correct: s.correct + (rating >= 3 ? 1 : 0) }))
    nextCard()
  }

  function onQuiz(word, correct) {
    const card = progress[word.w] || newCard()
    const rating = correct ? 3 : 1
    const next = schedule(card, rating)
    store.setProgress(examKey, word.w, next)
    store.recordStudy({ type: isNew(card) ? 'new' : 'review', correct })
    setStats((s) => ({ count: s.count + 1, correct: s.correct + (correct ? 1 : 0) }))
    nextCard()
  }

  // 口语跟读：只记录练习次数与流畅度，不写入 FSRS 记忆调度
  function onSpeakNext(word, score) {
    if (score != null) {
      store.recordSpeak(score)
      setStats((s) => ({ ...s, count: s.count + 1 }))
    }
    nextCard()
  }

  function nextCard() {
    if (idx + 1 >= session.length) {
      setDone(true)
    } else {
      setIdx((i) => i + 1)
      setFlipped(false)
    }
  }

  if (loading) return <div className="view center"><div className="spinner" /> 加载词库…</div>

  // 模式选择
  if (!mode) return (
    <div className="view study-view">
      <header className="view-header">
        <h1>选择练习模式</h1>
        <p className="sub">当前词库：<b style={{ color: exam.color }}>{exam.full}</b></p>
        {exam.source && <p className="source-note">词库来源：{exam.source}</p>}
      </header>

      {isK12 && data?.versions?.length > 0 && (
        <div className="level-select version-select">
          <div className="level-label">教材版本 <span className="ver-total">综合 {data.count} 词</span></div>
          <div className="level-chips version-chips">
            <button className={`level-chip ${version === '' ? 'active' : ''}`} onClick={() => setVersion('')}>全版本<small>{data.count}</small></button>
            {(data.allVersions || data.versions).map((v) => (
              <button key={v.key} className={`level-chip ${v.curriculum ? 'kb' : ''} ${version === v.key ? 'active' : ''}`} onClick={() => setVersion(v.key)}>
                {v.name}<small>{v.count}词</small>
              </button>
            ))}
          </div>
        </div>
      )}
      {version === '课标' && isK12 && data?.curriculum?.note && (
        <p className="source-note kb-note">课标说明：{data.curriculum.note}</p>
      )}

      <div className="level-select">
        <div className="level-label">学习范围 <span className="ver-total">当前 {pool.length} 词</span></div>
        <div className="level-chips">
          {[[0, '全部词'], [1, '核心高频'], [2, '进阶必备'], [3, '拔高拓展']].map(([v, label]) => (
            <button key={v} className={`level-chip ${level === v ? 'active' : ''}`} onClick={() => setLevel(v)}>{label}</button>
          ))}
        </div>
      </div>

      <div className="mode-list">
        {MODES.map((m) => {
          const Icon = m.icon
          const dueCount = pool.filter((w) => isDue(progress[w.w])).length
          return (
            <button key={m.key} className="mode-card" onClick={() => start(m.key)}>
              <div className="mode-icon"><Icon size={22} /></div>
              <div className="mode-text">
                <strong>{m.label}</strong>
                <span>{m.desc}</span>
              </div>
              {m.key === 'flash' && dueCount > 0 && <span className="mode-badge">{dueCount} 待复习</span>}
              <ChevronRightBig />
            </button>
          )
        })}
      </div>

      {/* 难词本入口 */}
      <button className={`weak-entry ${weakWords.length === 0 ? 'empty' : ''}`} onClick={() => start('weak')}>
        <div className="weak-icon"><BookMarked size={20} /></div>
        <div className="weak-text">
          <strong>我的难词本</strong>
          <span>{weakWords.length > 0 ? `反复记不住的 ${weakWords.length} 个词，集中攻克` : '暂时没有难词，继续学习吧'}</span>
        </div>
        {weakWords.length > 0 && <span className="weak-count">{weakWords.length}</span>}
        <ChevronRightBig />
      </button>

      <div className="tip-box">
        <Lightbulb size={16} />
        <span>基于间隔重复算法（FSRS），系统会在最佳时机安排复习。<b>桌面端快捷键</b>：空格翻卡、1/2/3/4 评分、Esc 退出。</span>
      </div>
    </div>
  )

  // 完成页
  if (done) {
    const pct = stats.count ? Math.round((stats.correct / stats.count) * 100) : 0
    const isSpeak = mode === 'speak'
    return (
      <>
      <div className="view center session-done">
        <div className="done-icon"><Sparkles size={40} /></div>
        <h2>{isSpeak ? '口语跟读完成！' : '本轮完成！'}</h2>
        <p className="done-sub">{isSpeak ? '多听多读，语流会更自然' : '坚持每一天，词汇量稳步提升'}</p>
        <div className="done-stats">
          {isSpeak ? (
            <>
              <div><strong>{stats.count}</strong><span>已跟读</span></div>
              <div><strong>{session.length}</strong><span>本轮词数</span></div>
            </>
          ) : (
            <>
              <div><strong>{stats.count}</strong><span>已学习</span></div>
              <div><strong>{stats.correct}</strong><span>答对</span></div>
              <div><strong>{pct}%</strong><span>正确率</span></div>
            </>
          )}
        </div>
        <button className="primary-btn" onClick={exit}>返回</button>
        <button className="ghost-btn" onClick={() => start(mode)}>再来一轮 <RotateCcw size={15} /></button>
        {!isSpeak && session.length > 0 && (
          <button className="ghost-btn" onClick={() => setBatchOpen(true)}><Sparkles size={15} /> 批量助记本轮词</button>
        )}
        {!isSpeak && session.length >= 2 && (
          <button className="ghost-btn" onClick={() => setStoryOpen(true)}><BookOpen size={15} /> 词串故事</button>
        )}
      </div>
      {batchOpen && <BatchMnemonic words={session.map((x) => x.word)} onClose={() => setBatchOpen(false)} />}
      {storyOpen && <StoryModal words={session.map((x) => x.word)} onClose={() => setStoryOpen(false)} />}
      </>
    )
  }

  const item = session[idx]
  if (!item) return null

  return (
    <div className="view session-view">
      <div className="session-bar">
        <button className="icon-btn" onClick={exit} aria-label="退出练习" title="退出练习"><ChevronLeft size={22} /></button>
        <div className="progress-bar"><div style={{ width: `${(idx / session.length) * 100}%` }} /></div>
        <span className="progress-text">{idx + 1} / {session.length}</span>
      </div>
      <div className="session-meta">
        <span className={`type-tag ${item.type}`}>{item.type === 'new' ? '新词' : '复习'}</span>
        <span className="mode-tag">{mode === 'weak' ? '难词本' : MODES.find((m) => m.key === mode)?.label}</span>
        {(mode === 'flash' || mode === 'weak') && flipped && (
          <span className="kbd-hint">按 1-4 评分</span>
        )}
        {mode !== 'speak' && session.length > 1 && (
          <button className="session-ai-btn" onClick={() => setBatchOpen(true)}><Sparkles size={12} /> 批量助记</button>
        )}
      </div>

      {(mode === 'flash' || mode === 'weak') && (
        <FlashCard
          key={item.word.w}
          item={item}
          flipped={flipped}
          onFlip={() => setFlipped(true)}
          onRate={(r) => onRate(item.word, r)}
          rate={state.settings.speechRate}
          autoPlay={state.settings.autoPlayAudio}
          favorite={(state.favorites[examKey] || []).includes(item.word.w)}
          onFav={() => store.toggleFavorite(examKey, item.word.w)}
          weak={mode === 'weak'}
          examKey={examKey}
        />
      )}
      {mode === 'choice' && <ChoiceQuiz key={item.word.w} item={item} pool={pool} onAnswer={(c) => onQuiz(item.word, c)} rate={state.settings.speechRate} />}
      {mode === 'spell' && <SpellQuiz key={item.word.w} item={item} onAnswer={(c) => onQuiz(item.word, c)} rate={state.settings.speechRate} />}
      {mode === 'listen' && <ListenQuiz key={item.word.w} item={item} pool={pool} onAnswer={(c) => onQuiz(item.word, c)} rate={state.settings.speechRate} />}
      {mode === 'speak' && (
        <SpeakPractice
          key={item.word.w}
          word={item.word}
          rate={state.settings.speechRate}
          isLast={idx + 1 >= session.length}
          onNext={(score) => onSpeakNext(item.word, score)}
        />
      )}
      {batchOpen && <BatchMnemonic words={session.map((x) => x.word)} onClose={() => setBatchOpen(false)} />}
    </div>
  )
}

function WordHead({ word, rate, favorite, onFav, showPh = true }) {
  const display = toSpelling(word.w)
  return (
    <div className="word-head">
      <div className="word-title-row">
        <h2 className="word-title">{display}</h2>
        <button className="audio-btn" onClick={() => speak(word.w, rate)} title="发音"><Volume2 size={20} /></button>
        <button className={`star-btn ${favorite ? 'on' : ''}`} onClick={onFav} title="收藏"><Star size={19} fill={favorite ? 'currentColor' : 'none'} /></button>
      </div>
      {showPh && word.ph && <div className="word-ph">/{word.ph}/</div>}
      <BankTags word={word.w} max={4} className="word-banks" />
    </div>
  )
}

function FlashCard({ item, flipped, onFlip, onRate, rate, autoPlay, favorite, onFav, weak, examKey }) {
  const word = item.word
  const ex = parseExchange(word.ex)
  useEffect(() => {
    if (autoPlay) { const t = setTimeout(() => speak(word.w, rate), 250); return () => clearTimeout(t) }
  }, [word.w])

  return (
    <div className={`flashcard ${flipped ? 'flipped' : ''}`}>
      <div className="flashcard-inner">
        <div className="flash-face front">
          <div className="face-hint">{weak ? '难词攻克 · 再想想这个词的意思' : '想一想这个词的意思'}</div>
          <WordHead word={word} rate={rate} favorite={favorite} onFav={onFav} />
          {!flipped && <button className="reveal-btn" onClick={onFlip}>显示释义 <Keyboard size={15} /></button>}
        </div>
        <div className="flash-face back">
          <WordHead word={word} rate={rate} favorite={favorite} onFav={onFav} />
          <div className="meanings">
            {word.t.map((t, i) => <div className="meaning-line" key={i}>{t}</div>)}
          </div>
          {word.d && word.d.length > 0 && <div className="english-def">{word.d[0]}</div>}
          {word.exs && word.exs.length > 0 && (
            <div className="flash-example">
              <button className="example-play" onClick={() => speak(word.exs[0][0], rate)} title="朗读例句"><Volume2 size={14} /></button>
              <div><div className="example-en">{word.exs[0][0]}</div><div className="example-zh">{word.exs[0][1]}</div></div>
            </div>
          )}
          {ex.length > 0 && (
            <div className="exchange-row">
              {ex.slice(0, 4).map((e, i) => <span key={i}><b>{e.label}</b> {e.value}</span>)}
            </div>
          )}
          <div className="ai-in-card"><AiHelper word={word} compact /></div>
          <div className="rating-label">你记住了吗？</div>
          <div className="rating-row">
            {RATINGS.map((r) => (
              <button key={r.r} className={`rate-btn ${r.cls}`} onClick={() => onRate(r.r)}>
                <strong>{r.label}</strong><span>{r.sub}</span>
              </button>
            ))}
          </div>
          <button className="mark-known-btn" onClick={() => { if (examKey) store.markKnown(examKey, word.w); onRate(4) }}>✓ 我很熟悉，直接跳过</button>
        </div>
      </div>
    </div>
  )
}

function pickDistractors(pool, word, n = 3) {
  const others = pool.filter((w) => w.w !== word.w && w.t && w.t[0])
  const shuffled = [...others].sort(() => Math.random() - 0.5)
  return shuffled.slice(0, n)
}

function useOptionKeys(options, picked, choose) {
  const chooseRef = useRef(choose)
  chooseRef.current = choose
  const pickedRef = useRef(picked)
  pickedRef.current = picked
  useEffect(() => {
    function onKey(e) {
      if (e.target.tagName === 'INPUT' || e.target.tagName === 'TEXTAREA') return
      const map = { a: 0, b: 1, c: 2, d: 3, '1': 0, '2': 1, '3': 2, '4': 3 }
      const k = e.key.toLowerCase()
      if (k in map && pickedRef.current === null) {
        const opt = options[map[k]]
        if (opt) chooseRef.current(opt)
      }
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [options])
}

function ChoiceQuiz({ item, pool, onAnswer, rate }) {
  const state = useStore()
  const cfg = getAIConfig(state)
  const word = item.word
  const [options, setOptions] = useState([])
  const [picked, setPicked] = useState(null)
  const [aiTag, setAiTag] = useState(false)
  const pickedRef = useRef(null)

  useEffect(() => {
    pickedRef.current = null
    setPicked(null)
    setAiTag(false)
    const correctLabel = word.t?.[0] || '—'
    const distract = pickDistractors(pool, word, 3)
    const base = [...distract.map((w) => ({ label: w.t?.[0] || '—', correct: false })), { label: correctLabel, correct: true }]
    setOptions(base.sort(() => Math.random() - 0.5))
    // 练习增强：开启后异步请求 AI 干扰项并替换错误选项；失败/超时保持本地干扰项
    if (cfg.provider !== 'openai' || !cfg.aiQuiz) return
    const ctrl = new AbortController()
    let alive = true
    askDistractors({ word, config: cfg, signal: ctrl.signal }).then((arr) => {
      if (!alive || !arr || arr.length < 2 || pickedRef.current !== null) return
      const wrong = arr.slice(0, 3).map((label) => ({ label, correct: false }))
      setOptions([{ label: correctLabel, correct: true }, ...wrong].sort(() => Math.random() - 0.5))
      setAiTag(true)
    }).catch(() => { /* 回退本地干扰项，不打扰用户 */ })
    return () => { alive = false; try { ctrl.abort() } catch { /* ignore */ } }
  }, [word.w])

  function choose(opt) {
    if (pickedRef.current !== null) return
    pickedRef.current = opt
    setPicked(opt)
    setTimeout(() => onAnswer(opt.correct), 650)
  }
  useOptionKeys(options, picked, choose)

  return (
    <div className="quiz-card">
      <div className="quiz-question">下列哪个是 <b>{word.w}</b> 的意思？</div>
      {aiTag && <div className="quiz-ai-tag"><Sparkles size={11} /> 干扰项由 AI 生成</div>}
      <button className="quiz-audio" onClick={() => speak(word.w, rate)}><Volume2 size={16} /> 听发音</button>
      <div className="option-list">
        {options.map((o, i) => {
          let cls = ''
          if (picked) {
            if (o.correct) cls = 'correct'
            else if (picked === o) cls = 'wrong'
          }
          return (
            <button key={i} className={`option ${cls}`} onClick={() => choose(o)}>
              <span className="option-key">{String.fromCharCode(65 + i)}</span>
              <span>{o.label}</span>
            </button>
          )
        })}
      </div>
    </div>
  )
}

function SpellQuiz({ item, onAnswer, rate }) {
  const word = item.word
  const [input, setInput] = useState('')
  const [checked, setChecked] = useState(null)
  const inputRef = useRef(null)
  useEffect(() => { inputRef.current?.focus() }, [word.w])

  function submit(e) {
    e.preventDefault()
    if (checked !== null) return
    const ok = spellingEqual(input, word.w)
    setChecked(ok)
    setTimeout(() => onAnswer(ok), 800)
  }

  return (
    <div className="quiz-card">
      <div className="quiz-question">根据释义拼写单词</div>
      <div className="spell-meaning">{word.t[0]}</div>
      <div className="spell-ph">{word.ph && `/${word.ph}/`}</div>
      <form onSubmit={submit}>
        <input
          ref={inputRef}
          className={`spell-input ${checked === true ? 'correct' : checked === false ? 'wrong' : ''}`}
          value={input}
          onChange={(e) => setInput(e.target.value)}
          placeholder="输入英文单词"
          autoComplete="off"
          autoCapitalize="off"
          spellCheck="false"
          disabled={checked !== null}
        />
        <button className="submit-btn" type="submit" disabled={checked !== null}>确认</button>
      </form>
      {checked === false && <div className="spell-answer">正确答案：<b>{toSpelling(word.w)}</b></div>}
      {checked === null && <button className="hint-btn" onClick={() => speak(word.w, rate)}><Volume2 size={14} /> 提示发音</button>}
    </div>
  )
}

function ListenQuiz({ item, pool, onAnswer, rate }) {
  const word = item.word
  const [options, setOptions] = useState([])
  const [picked, setPicked] = useState(null)
  useEffect(() => {
    const distract = pickDistractors(pool, word, 3)
    const opts = [...distract.map((w) => ({ w, correct: false })), { w: word, correct: true }]
    setOptions(opts.sort(() => Math.random() - 0.5))
    setPicked(null)
    const t = setTimeout(() => speak(word.w, rate), 300)
    return () => clearTimeout(t)
  }, [word.w])

  function choose(opt) {
    if (picked !== null) return
    setPicked(opt)
    setTimeout(() => onAnswer(opt.correct), 650)
  }
  useOptionKeys(options, picked, choose)

  return (
    <div className="quiz-card">
      <div className="quiz-question">听发音，选出正确的单词</div>
      <button className="big-audio" onClick={() => speak(word.w, rate)}><Volume2 size={34} /></button>
      <div className="option-list word-options">
        {options.map((o, i) => {
          let cls = ''
          if (picked) {
            if (o.correct) cls = 'correct'
            else if (picked === o) cls = 'wrong'
          }
          return (
            <button key={i} className={`option ${cls}`} onClick={() => choose(o)}>
              <span className="option-key">{String.fromCharCode(65 + i)}</span>
              <span>{o.w.w}</span>
            </button>
          )
        })}
      </div>
    </div>
  )
}

function ChevronRightBig() {
  return <ChevronRight size={18} className="chevron" />
}
