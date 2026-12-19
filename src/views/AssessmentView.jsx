import React, { useState } from 'react'
import { Gauge, Play, RotateCcw, Info, ShieldCheck } from 'lucide-react'
import { speak } from '../lib/speech.js'
import { generateTest, evaluate, ALGORITHM } from '../lib/assessment.js'

const STATE = { INTRO: 0, QUIZ: 1, RESULT: 2 }

export default function AssessmentView() {
  const [phase, setPhase] = useState(STATE.INTRO)
  const [questions, setQuestions] = useState([])
  const [idx, setIdx] = useState(0)
  const [answers, setAnswers] = useState([])
  const [picked, setPicked] = useState(null)
  const [result, setResult] = useState(null)

  function start() {
    const qs = generateTest()
    setQuestions(qs)
    setIdx(0)
    setAnswers([])
    setPicked(null)
    setPhase(STATE.QUIZ)
  }

  function choose(opt) {
    if (picked !== null) return
    setPicked(opt)
    const q = questions[idx]
    const next = [...answers, { level: q.level, correct: opt.zh === q.answer }]
    setAnswers(next)
    setTimeout(() => {
      if (idx + 1 < questions.length) {
        setIdx(idx + 1)
        setPicked(null)
      } else {
        setResult(evaluate(next))
        setPhase(STATE.RESULT)
      }
    }, 480)
  }

  // ---- 介绍页 ----
  if (phase === STATE.INTRO) {
    return (
      <div className="view assess-view">
        <header className="view-header">
          <h1>词汇水平评测</h1>
          <p className="sub">科学抽样，估算你的真实词汇水平</p>
        </header>

        <div className="assess-hero">
          <div className="assess-hero-icon"><Gauge size={34} /></div>
          <h2>测测你的英语词汇量</h2>
          <p>30 道题，约 5 分钟。从 A1 到 C2 分层抽样，结果给出 CEFR 等级、词汇量估算和可信区间。</p>
          <button className="primary-btn" onClick={start}><Play size={18} /> 开始评测</button>
        </div>

        <section className="panel">
          <div className="panel-head"><div className="panel-title"><ShieldCheck size={17} /> 结果为什么可信？</div></div>
          <div className="trust-grid">
            <div><strong>分层抽样</strong><span>按 CEFR 六个等级各抽 {ALGORITHM.perLevel} 题，避免只测某个难度段。</span></div>
            <div><strong>猜测率校正</strong><span>4 选 1 有 25% 蒙对概率，算法会扣除，避免虚高。</span></div>
            <div><strong>置信区间</strong><span>用 Wilson 区间给出误差范围，并标注结果可信度。</span></div>
            <div><strong>透明可审计</strong><span>每级正确率、掌握率、区间全部展示，算法完全公开。</span></div>
          </div>
        </section>

        <section className="panel">
          <div className="panel-head"><div className="panel-title"><Info size={17} /> 如实说明</div></div>
          <p className="model-note">
            这是<strong>基于抽样的词汇量估算</strong>，不是权威考试分数。词汇能力只是英语水平的一部分，听力、语法、阅读同样重要。
            抽样测试本身存在误差，结果会附带置信区间——区间越窄，说明估计越稳。想更准确，可保持专注、不要猜测作答。
          </p>
        </section>
      </div>
    )
  }

  // ---- 答题页 ----
  if (phase === STATE.QUIZ) {
    const q = questions[idx]
    const progress = Math.round((idx / questions.length) * 100)
    return (
      <div className="view assess-view">
        <div className="quiz-progress">
          <div className="qp-bar"><div style={{ width: `${progress}%` }} /></div>
          <span>第 {idx + 1} / {questions.length} 题 · {q.level}</span>
        </div>

        <div className="assess-question">
          <div className="aq-label">这个单词的意思是？</div>
          <div className="aq-word-row">
            <h2>{q.word}</h2>
            <button className="audio-btn" onClick={() => speak(q.word, 0.85)} title="发音"><VolumeIcon /></button>
          </div>
          <div className="aq-options">
            {q.options.map((opt, i) => {
              let cls = ''
              if (picked) {
                if (opt.zh === q.answer) cls = 'correct'
                else if (opt === picked) cls = 'wrong'
              }
              return (
                <button
                  key={i}
                  className={`aq-option ${cls}`}
                  onClick={() => choose(opt)}
                  disabled={picked !== null}
                >
                  <span className="opt-key">{String.fromCharCode(65 + i)}</span>
                  <span>{opt.zh}</span>
                </button>
              )
            })}
          </div>
        </div>
        <p className="quiz-hint">选一个你认为正确的中文释义</p>
      </div>
    )
  }

  // ---- 结果页 ----
  const r = result
  return (
    <div className="view assess-view">
      <header className="view-header">
        <h1>评测结果</h1>
        <p className="sub">你的词汇水平画像</p>
      </header>

      <div className="result-hero">
        <div className="result-level">{r.level}</div>
        <div className="result-level-desc">{r.levelDesc}</div>
        <div className="result-target">对应水平：{r.examTarget}</div>
        <div className="result-vocab">
          <span>估算词汇量</span>
          <strong>约 {r.vocabEstimate.toLocaleString()} 词</strong>
          <em>合理范围 {r.vocabRange[0].toLocaleString()} – {r.vocabRange[1].toLocaleString()}</em>
        </div>
      </div>

      <div className="result-summary">
        <div><span>整体正确率</span><strong>{r.overallAcc}%</strong></div>
        <div><span>95% 置信区间</span><strong>{r.ci[0]}%–{r.ci[1]}%</strong></div>
        <div><span>结果可信度</span><strong className={`conf-${r.confidence}`}>{r.confidence}</strong></div>
      </div>

      <section className="panel">
        <div className="panel-head"><div className="panel-title"><BarChartIcon /> 各级别表现</div></div>
        <p className="model-note">"掌握率"已扣除猜测因素；灰色区间是置信范围。达到 60% 视为掌握该级。</p>
        <div className="level-results">
          {r.levels.map((L) => (
            <div className="level-row" key={L.level}>
              <span className="lr-level">{L.level}</span>
              <div className="lr-track">
                <div className="lr-ci" style={{ left: `${L.ciLo}%`, width: `${L.ciHi - L.ciLo}%` }} />
                <div className="lr-fill" style={{ width: `${L.mastery}%` }} />
              </div>
              <span className="lr-val">{L.k}/{L.n}</span>
            </div>
          ))}
        </div>
      </section>

      <section className="panel">
        <div className="panel-head"><div className="panel-title"><Info size={17} /> 方法说明</div></div>
        <p className="model-note">
          {ALGORITHM.name}。共 {ALGORITHM.totalQuestions} 题，每级 {ALGORITHM.perLevel} 题；
          扣除 {Math.round(ALGORITHM.guessRate * 100)}% 猜测率；置信水平 95%。
          <br/>此结果为词汇量估算，仅供参考。
        </p>
      </section>

      <button className="primary-btn result-retry" onClick={start}><RotateCcw size={18} /> 重新评测</button>
    </div>
  )
}

// 小图标包装（避免与 Gauge 重复）
function VolumeIcon() {
  return <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"><polygon points="11 5 6 9 2 9 2 15 6 15 11 19 11 5"/><path d="M15.54 8.46a5 5 0 0 1 0 7.07"/><path d="M19.07 4.93a10 10 0 0 1 0 14.14"/></svg>
}
function BarChartIcon() {
  return <svg width="17" height="17" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"><line x1="12" y1="20" x2="12" y2="10"/><line x1="18" y1="20" x2="18" y2="4"/><line x1="6" y1="20" x2="6" y2="16"/></svg>
}
