import React, { useState, useEffect, useRef } from 'react'
import {
  ArrowLeft, Mic, Send, Volume2, Square, RotateCcw, Sparkles, BookOpen,
  Keyboard, ShieldCheck, Activity, ChevronDown, Loader2,
} from 'lucide-react'
import { store, AI_DEFAULT } from '../lib/store.js'
import { speak } from '../lib/speech.js'
import { analyzeSpeech, scoreFeedback } from '../lib/audio.js'
import {
  SCENARIOS, DIFFICULTIES, getScenario, openingTurn, localReply,
  splitCoachReply, buildConversationMessages, ASR_CHANNEL_LABEL,
} from '../lib/conversation.js'
import {
  detectAsr, transcribeViaHub, createBrowserRecognizer, createRecorder,
} from '../lib/asr.js'
import { getAIStatus, askConversation } from '../lib/ai.js'

// 口语对话舞台：本地脚本模式（离线、无需 Key）与 AI 模式（OpenAI 兼容/豆包/Ollama）共用同一界面。
// 语音输入三级降级：局域网 Hub（Speaches）→ 浏览器识别 → 文字输入。
export default function ConversationView({ onBack }) {
  const state = store.get()
  const aiCfg = { ...AI_DEFAULT, ...(state.settings?.ai || {}) }
  const aiStatus = getAIStatus(aiCfg)

  const [mode, setMode] = useState('local')          // 'local' | 'ai'
  const [scenarioId, setScenarioId] = useState(SCENARIOS[0].id)
  const [difficulty, setDifficulty] = useState('B1')
  const [messages, setMessages] = useState([])        // { role:'bot'|'me', text, zh, correction, hints }
  const [nodeId, setNodeId] = useState(SCENARIOS[0].start)
  const [input, setInput] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [done, setDone] = useState(false)

  const [asr, setAsr] = useState({ channel: 'text', hub: false, browser: false })
  const [recording, setRecording] = useState(false)
  const [interim, setInterim] = useState('')
  const [analysis, setAnalysis] = useState(null)
  const [showScenario, setShowScenario] = useState(true)

  const abortRef = useRef(null)
  const aliveRef = useRef(true)
  const bottomRef = useRef(null)
  const recorderRef = useRef(null)
  const browserRecRef = useRef(null)

  useEffect(() => {
    aliveRef.current = true
    detectAsr().then((r) => { if (aliveRef.current) setAsr(r) }).catch(() => {})
    const onInterim = (e) => { if (aliveRef.current) setInterim(e.detail?.text || '') }
    window.addEventListener('cihai-asr-interim', onInterim)
    return () => {
      aliveRef.current = false
      window.removeEventListener('cihai-asr-interim', onInterim)
      try { abortRef.current?.abort() } catch { /* ignore */ }
      try { recorderRef.current?.cancel() } catch { /* ignore */ }
      try { browserRecRef.current?.stop() } catch { /* ignore */ }
    }
  }, [])

  useEffect(() => { bottomRef.current?.scrollIntoView({ behavior: 'smooth' }) }, [messages, interim, busy])

  const scenario = getScenario(scenarioId)

  function reset(initialId = scenarioId, nextMode = mode) {
    try { abortRef.current?.abort() } catch { /* ignore */ }
    const sc = getScenario(initialId)
    const open = openingTurn(sc)
    setScenarioId(initialId)
    setNodeId(open.nodeId)
    setMessages([{ role: 'bot', text: open.reply, zh: open.zh, hints: open.hints }])
    setInput('')
    setError('')
    setBusy(false)
    setDone(false)
    setAnalysis(null)
    setShowScenario(nextMode === 'local')
    speak(open.reply, 0.9)
  }

  // 首次进入用开场白初始化
  useEffect(() => { reset(SCENARIOS[0].id, 'local') /* eslint-disable-next-line react-hooks/exhaustive-deps */ }, [])

  function switchMode(next) {
    if (next === mode) return
    setMode(next)
    reset(scenarioId, next)
  }

  function changeScenario(id) {
    setShowScenario(false)
    reset(id, mode)
  }

  async function send(text) {
    const content = String(text || '').trim()
    if (!content || busy) return
    setInput('')
    setError('')
    setAnalysis(null)
    setMessages((m) => [...m, { role: 'me', text: content }])
    setBusy(true)

    if (mode === 'local') {
      const r = localReply(scenario, nodeId, content)
      setMessages((m) => [...m, { role: 'bot', text: r.reply, zh: r.zh, hints: r.hints }])
      setNodeId(r.nodeId)
      setDone(r.done)
      setBusy(false)
      speak(r.reply, 0.9)
      if (r.done) store.recordSpeak(undefined)
      return
    }

    // AI 模式
    if (aiCfg.provider !== 'openai' || !aiStatus.ok) {
      setError('请先在「设置 → AI 服务」配置对话模型（豆包 / OpenAI / Ollama 等）')
      setBusy(false)
      return
    }
    try {
      const ctrl = typeof AbortController !== 'undefined' ? new AbortController() : null
      abortRef.current = ctrl
      const history = messages.map((m) => ({ role: m.role === 'me' ? 'user' : 'assistant', content: m.text }))
      const msgs = buildConversationMessages({ scenario, difficulty, history, userText: content, correction: true })
      const idx = messages.length + 1
      setMessages((m) => [...m, { role: 'bot', text: '', streaming: true }])
      let full = ''
      const r = await askConversation({
        messages: msgs, config: aiCfg, signal: ctrl?.signal,
        onDelta: (delta, acc) => {
          full = acc
          if (aliveRef.current) setMessages((m) => m.map((x, i) => i === idx ? { ...x, text: acc } : x))
        },
      })
      const parsed = splitCoachReply(r.text || full)
      if (aliveRef.current) {
        setMessages((m) => m.map((x, i) => i === idx ? { role: 'bot', text: parsed.speech, correction: parsed.correction } : x))
        speak(parsed.speech, 0.9)
      }
    } catch (e) {
      if (e?.name === 'AbortError') {
        setMessages((m) => m.map((x) => x.streaming ? { ...x, text: x.text || '（已停止）', streaming: false } : x))
      } else {
        setError(e?.message || 'AI 对话失败，请重试')
        setMessages((m) => m.filter((x) => !x.streaming))
      }
    } finally {
      setBusy(false)
      abortRef.current = null
    }
  }

  async function toggleRecord() {
    if (recording) {
      if (asr.channel === 'browser') browserRecRef.current?.stop()
      else recorderRef.current?.stop()
      setRecording(false)
      return
    }
    setError('')
    setAnalysis(null)
    if (asr.channel === 'text') {
      setError('当前没有可用的语音识别：请在设置里配置局域网服务，或改用文字输入')
      return
    }
    setRecording(true)
    setInterim('')
    try {
      if (asr.channel === 'browser') {
        const rec = createBrowserRecognizer('en-US')
        browserRecRef.current = rec
        const text = await rec.start()
        setRecording(false)
        setInterim('')
        if (text && aliveRef.current) setInput(text)
      } else {
        const rec = createRecorder()
        recorderRef.current = rec
        const blob = await rec.start() // 等待 stop
        if (!aliveRef.current) return
        // 本地流畅度参考分（用当前场景的参考句作期望文本）
        try {
          const expected = scenario.turns[nodeId]?.hints?.[0] || ''
          const a = await analyzeSpeech(blob, expected)
          if (aliveRef.current) setAnalysis(a)
        } catch { /* 分析失败不阻塞转写 */ }
        setBusy(true)
        try {
          const text = await transcribeViaHub(blob, { language: 'en-US' })
          if (aliveRef.current) setInput(text)
        } finally {
          if (aliveRef.current) setBusy(false)
        }
      }
    } catch (e) {
      setRecording(false)
      setInterim('')
      if (aliveRef.current) setError(e?.message || '语音识别失败，请改用文字输入')
    }
  }

  const speaking = busy || recording

  return (
    <div className="conversation-view">
      <div className="conv-head">
        <button className="acct-head-icon" onClick={onBack} title="返回"><ArrowLeft size={20} /></button>
        <div className="conv-head-title">
          <h1>口语对话</h1>
          <span>本地脚本 · AI 陪练 · 语音输入</span>
        </div>
        <button className="conv-reset" onClick={() => reset()} title="重新开始"><RotateCcw size={17} /></button>
      </div>

      {/* 模式切换 */}
      <div className="conv-mode-switch">
        <button className={mode === 'local' ? 'active' : ''} onClick={() => switchMode('local')}>
          <BookOpen size={16} /> 本地模式
        </button>
        <button className={mode === 'ai' ? 'active' : ''} onClick={() => switchMode('ai')}>
          <Sparkles size={16} /> AI 模式
        </button>
      </div>

      {/* 设置条：场景 / 难度 */}
      <div className="conv-config">
        <button className="conv-config-btn" onClick={() => setShowScenario((v) => !v)}>
          <span className="conv-config-emoji">{scenario.emoji}</span>
          <span>{scenario.title}</span>
          <small>{scenario.level}</small>
          <ChevronDown size={14} className={showScenario ? 'flip' : ''} />
        </button>
        {mode === 'ai' && (
          <div className="conv-difficulty">
            {DIFFICULTIES.map((d) => (
              <button key={d.key} className={difficulty === d.key ? 'active' : ''} onClick={() => setDifficulty(d.key)} title={d.desc}>{d.key}</button>
            ))}
          </div>
        )}
        <span className={`conv-ai-state ${aiCfg.provider === 'openai' && aiStatus.ok ? 'ok' : ''}`}>
          {mode === 'ai' ? (aiStatus.ok ? (aiCfg.model || 'AI 已配置') : 'AI 未配置') : '离线可用'}
        </span>
      </div>

      {showScenario && (
        <div className="conv-scenarios">
          {SCENARIOS.map((s) => (
            <button key={s.id} className={`conv-scenario ${s.id === scenarioId ? 'active' : ''}`} onClick={() => changeScenario(s.id)}>
              <span className="cs-emoji">{s.emoji}</span>
              <span className="cs-text"><strong>{s.title}</strong><small>{s.desc}</small></span>
              <span className="cs-level">{s.level}</span>
            </button>
          ))}
        </div>
      )}

      {/* 消息列表 */}
      <div className="conv-thread">
        {messages.map((m, i) => (
          <div key={i} className={`conv-msg ${m.role}`}>
            <div className="conv-msg-avatar">{m.role === 'bot' ? scenario.emoji : '我'}</div>
            <div className="conv-msg-body">
              <div className="conv-msg-text">
                {m.text}
                {m.streaming && <span className="conv-caret" />}
                {m.text && <button className="conv-speak" onClick={() => speak(m.text, 0.9)} title="朗读"><Volume2 size={14} /></button>}
              </div>
              {m.zh && <div className="conv-msg-zh">{m.zh}</div>}
              {m.correction && <div className="conv-msg-correction"><strong>点评：</strong>{m.correction}</div>}
              {m.hints?.length > 0 && (
                <div className="conv-hints">
                  <span>参考表达：</span>
                  {m.hints.map((h, j) => (
                    <button key={j} onClick={() => setInput(h)}>{h}</button>
                  ))}
                </div>
              )}
            </div>
          </div>
        ))}
        {interim && <div className="conv-msg bot"><div className="conv-msg-avatar">{scenario.emoji}</div><div className="conv-msg-body"><div className="conv-msg-text conv-interim">{interim}…</div></div></div>}
        {busy && mode === 'ai' && messages.length && !messages.some((m) => m.streaming) && (
          <div className="conv-thinking"><Loader2 size={15} className="spin" /> AI 正在思考…</div>
        )}
        <div ref={bottomRef} />
      </div>

      {done && <div className="conv-done">本场景对话完成！可以换个场景继续练习。</div>}
      {error && <div className="conv-error">{error}</div>}

      {analysis && (
        <div className="conv-analysis">
          <Activity size={15} />
          <span>流畅度参考分 <strong>{analysis.score}</strong> · {scoreFeedback(analysis.score).text}</span>
          <button onClick={() => setAnalysis(null)}>收起</button>
        </div>
      )}

      {recording && <div className="conv-recording"><span className="pulse-dot" /> 正在听你说，说完点停止…</div>}

      {/* 输入区 */}
      <div className="conv-input-row">
        <button
          className={`conv-mic ${recording ? 'recording' : ''} ${asr.channel === 'text' ? 'disabled' : ''}`}
          onClick={toggleRecord}
          title={ASR_CHANNEL_LABEL[asr.channel]}
        >
          {recording ? <Square size={18} fill="currentColor" /> : <Mic size={19} />}
        </button>
        <input
          className="conv-input"
          value={input}
          onChange={(e) => setInput(e.target.value)}
          onKeyDown={(e) => { if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); send(input) } }}
          placeholder={asr.channel === 'text' ? '输入英文句子…（当前无语音识别）' : '输入英文，或点麦克风说出来…'}
          disabled={speaking}
        />
        <button className="conv-send" onClick={() => send(input)} disabled={!input.trim() || speaking} title="发送">
          {busy ? <Loader2 size={18} className="spin" /> : <Send size={18} />}
        </button>
        {busy && mode === 'ai' && <button className="conv-stop" onClick={() => abortRef.current?.abort()} title="停止生成"><Square size={14} /></button>}
      </div>

      <div className="conv-asr-line">
        <span className={`conv-asr-dot ${asr.channel}`} />
        {ASR_CHANNEL_LABEL[asr.channel]}
        {asr.channel === 'browser' && <em>（零配置；Chrome 可能把音频发给浏览器厂商）</em>}
        {asr.channel === 'hub' && <em>（音频不出局域网）</em>}
      </div>

      <div className="privacy-banner conv-privacy">
        <ShieldCheck size={14} />
        <span>本地模式完全离线；AI 模式只在你主动发送时把对话文本发给所选服务。{asr.channel === 'hub' ? '录音经你的局域网服务转写，不出局域网。' : ''}API Key 仅存本机，不同步到 NAS。</span>
      </div>
    </div>
  )
}
