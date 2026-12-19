import React, { useEffect, useRef, useState } from 'react'
import { BookOpen, Square, Volume2, Copy, RefreshCw, X, Check } from 'lucide-react'
import { useStore } from '../lib/store.js'
import { getAIConfig, getAIStatus, askStory, cleanText } from '../lib/ai.js'
import { speak } from '../lib/speech.js'

const MAX_STORY_WORDS = 10

function Highlight({ text, words }) {
  const set = new Set(words.map((w) => String(w.w).toLowerCase()))
  const pat = words
    .map((w) => String(w.w).replace(/[.*+?^${}()|[\]\\]/g, '\\$&'))
    .sort((a, b) => b.length - a.length)
    .join('|')
  const parts = cleanText(text).split(new RegExp(`(${pat})`, 'gi'))
  return (
    <>
      {parts.map((p, i) => (set.has(String(p).toLowerCase()) ? <mark key={i}>{p}</mark> : <span key={i}>{p}</span>))}
    </>
  )
}

async function copyToClipboard(text) {
  try {
    if (navigator.clipboard?.writeText) { await navigator.clipboard.writeText(text); return true }
  } catch { /* fallthrough */ }
  try {
    const ta = document.createElement('textarea')
    ta.value = text
    ta.style.position = 'fixed'
    ta.style.opacity = '0'
    document.body.appendChild(ta)
    ta.select()
    document.execCommand('copy')
    ta.remove()
    return true
  } catch { return false }
}

// 词串故事：把一组单词交给 AI 编成英文短文/对话，目标词高亮，可朗读、复制、换一篇
export default function StoryModal({ words, onClose }) {
  const state = useStore()
  const cfg = getAIConfig(state)
  const status = getAIStatus(cfg)
  const list = (words || []).slice(0, MAX_STORY_WORDS)
  const total = words?.length || 0
  const [text, setText] = useState('')
  const [err, setErr] = useState('')
  const [busy, setBusy] = useState(false)
  const [cached, setCached] = useState(false)
  const [copied, setCopied] = useState(false)
  const aborter = useRef(null)
  const aliveRef = useRef(true)
  const runSeq = useRef(0)
  const startedRef = useRef(false)

  useEffect(() => {
    aliveRef.current = true
    return () => {
      aliveRef.current = false
      runSeq.current++
      try { aborter.current?.abort() } catch { /* ignore */ }
    }
  }, [])

  useEffect(() => {
    if (startedRef.current) return
    startedRef.current = true
    if (list.length >= 2) run(false)
    else setErr('至少需要 2 个单词才能生成词串故事')
  }, [])

  const aiReady = cfg.provider === 'openai' && status.ok

  async function run(force = true) {
    if (busy) return
    if (!aiReady) { setErr(`词串故事需要配置 OpenAI 兼容服务${status.error ? '：' + status.error : '（当前为本地离线引擎）'}`); return }
    setBusy(true); setErr(''); setCopied(false)
    const seq = ++runSeq.current
    const ctrl = new AbortController()
    aborter.current = ctrl
    const live = () => aliveRef.current && runSeq.current === seq
    try {
      if (force) setText('')
      const r = await askStory({
        words: list,
        config: cfg,
        signal: ctrl.signal,
        force,
        onDelta: (_d, full) => { if (live()) setText(full) },
      })
      if (!live()) return
      setText(r.text)
      setCached(!!r.cached)
    } catch (e) {
      if (e?.name !== 'AbortError' && live()) setErr(e?.message || '生成失败，请稍后重试')
    } finally {
      if (live()) { setBusy(false); aborter.current = null }
    }
  }

  function stop() {
    runSeq.current++
    try { aborter.current?.abort() } catch { /* ignore */ }
    aborter.current = null
    setBusy(false)
  }

  async function copyText() {
    if (await copyToClipboard(cleanText(text))) {
      setCopied(true)
      setTimeout(() => { if (aliveRef.current) setCopied(false) }, 1500)
    }
  }

  return (
    <div className="modal-backdrop" onClick={onClose}>
      <div className="modal batch-modal story-modal" role="dialog" aria-modal="true" aria-label="词串故事" onClick={(e) => e.stopPropagation()}>
        <button className="modal-close" onClick={onClose} aria-label="关闭词串故事" title="关闭"><X size={20} /></button>
        <h2 className="batch-title"><BookOpen size={18} /> 词串故事</h2>
        <p className="batch-sub">
          用 {list.length} 个目标词编一段英文小故事{total > list.length ? `（共 ${total} 词，取前 ${list.length} 个）` : ''} · 目标词已高亮
        </p>
        <div className="story-words">
          {list.map((w) => <span className="story-chip" key={w.w}>{w.w}</span>)}
        </div>
        {aiReady && (
          <p className="batch-privacy">将把上面这些单词及释义发送到你的 AI 服务（{cfg.model || 'OpenAI 兼容'}）；学习记录不会发送。</p>
        )}
        {err && <div className="ai-error">{err}</div>}
        {busy && !text && <div className="ai-loading"><span className="spinner small" /> 正在构思故事…</div>}
        {text && (
          <div className="ai-panel story-panel">
            <div className="story-text"><Highlight text={text} words={list} /></div>
            <div className="ai-actions">
              <button className="ai-act" onClick={() => { try { speak(cleanText(text).replace(/\*\*/g, ''), 0.95) } catch { /* ignore */ } }}><Volume2 size={13} /> 朗读</button>
              <button className="ai-act" onClick={copyText}>{copied ? <Check size={13} /> : <Copy size={13} />} {copied ? '已复制' : '复制'}</button>
              {!busy && aiReady && <button className="ai-act" onClick={() => run(true)}><RefreshCw size={13} /> 换一篇</button>}
            </div>
            <div className="ai-foot">{cached ? '已缓存 · ' : ''}由 {cfg.model || 'OpenAI 兼容'} 生成 · 仅供语境记忆参考</div>
          </div>
        )}
        <div className="batch-foot">
          {busy ? (
            <button className="primary-btn" onClick={stop}><Square size={14} /> 停止</button>
          ) : text && aiReady ? (
            <button className="primary-btn" onClick={() => run(true)}><RefreshCw size={14} /> 重新生成</button>
          ) : (
            <button className="primary-btn" onClick={() => run(false)} disabled={list.length < 2}><BookOpen size={14} /> 开始生成</button>
          )}
          <button className="ghost-btn" onClick={onClose}>关闭</button>
        </div>
      </div>
    </div>
  )
}
