import React, { useEffect, useRef, useState } from 'react'
import { Sparkles, Square, Volume2, Copy, RefreshCw } from 'lucide-react'
import { useStore, store } from '../lib/store.js'
import { AI_STYLES, getAIConfig, getAIStatus, getMnemonic, mnemonicKey, cleanText } from '../lib/ai.js'
import { speak } from '../lib/speech.js'
import MnemonicSections from './MnemonicSections.jsx'

function plainText(text) {
  return cleanText(text).replace(/【[^】]*】/g, ' ').replace(/[ \t]+/g, ' ').trim()
}

function usageText(u) {
  if (!u || !u.total) return ''
  return u.estimated ? ` · 用量约 ${u.total} tokens` : ` · 用量 ${u.total} tokens（输入 ${u.prompt} / 输出 ${u.completion}）`
}

// 在单词详情 / 卡片背面使用的 AI 助记面板：风格切换、结构化分段、缓存、朗读与复制
export default function AiHelper({ word, compact = false }) {
  const state = useStore()
  const cfg = getAIConfig(state)
  const status = getAIStatus(cfg)
  const [style, setStyle] = useState(() => cfg.style || 'root')
  const [open, setOpen] = useState(false)
  const [text, setText] = useState('')
  const [usage, setUsage] = useState(null)
  const [busy, setBusy] = useState(false)
  const [err, setErr] = useState('')
  const [fromCache, setFromCache] = useState(false)
  const [copied, setCopied] = useState(false)
  const aborter = useRef(null)
  const aliveRef = useRef(true)
  const runSeq = useRef(0)

  // 卸载（关闭弹窗、切词、切标签）时中止在途请求，避免流式读取与状态更新继续
  useEffect(() => {
    aliveRef.current = true
    return () => {
      aliveRef.current = false
      runSeq.current++
      try { aborter.current?.abort() } catch { /* ignore */ }
    }
  }, [])

  const cacheKey = cfg.provider === 'openai' && status.ok ? mnemonicKey(word, cfg, style) : null

  // 切词 / 切风格 / 切服务：中止在途请求并尝试读取缓存
  useEffect(() => {
    try { aborter.current?.abort() } catch { /* ignore */ }
    aborter.current = null
    runSeq.current++
    setBusy(false)
    setErr('')
    setCopied(false)
    const hit = cacheKey ? store.getMnemonic(cacheKey) : null
    setText(hit?.t || '')
    setUsage(hit?.u || null)
    setFromCache(!!hit)
    setOpen(false)
  }, [word.w, style, cfg.provider, cfg.model, cacheKey])

  const providerLabel = cfg.provider === 'local' ? '本地离线引擎' : (cfg.model || 'OpenAI 兼容')
  const providerTag = cfg.provider === 'local' ? '本地离线引擎' : `OpenAI 兼容 · ${cfg.model || ''}`

  async function run(force = false) {
    if (busy) return
    setOpen(true)
    setErr('')
    setCopied(false)
    setBusy(true)
    setFromCache(false)
    const seq = ++runSeq.current
    const ctrl = new AbortController()
    aborter.current = ctrl
    const live = () => aliveRef.current && runSeq.current === seq
    try {
      const r = await getMnemonic({
        word,
        config: cfg,
        style,
        force,
        signal: ctrl.signal,
        onDelta: (_delta, full) => { if (live()) setText(full) },
      })
      if (!live()) return
      setText(r.text)
      setUsage(r.usage || null)
      setFromCache(!!r.cached)
    } catch (e) {
      if (e?.name !== 'AbortError' && live()) setErr(e?.message || '生成失败，请稍后重试')
    } finally {
      if (live()) {
        setBusy(false)
        aborter.current = null
      }
    }
  }

  function onTrigger() {
    if (busy) return
    if (text && !open) { setOpen(true); return }
    // 已有结果时点击「重新生成」强制绕过缓存（换一版）
    run(!!text)
  }

  function stop() {
    runSeq.current++
    try { aborter.current?.abort() } catch { /* ignore */ }
    aborter.current = null
    setBusy(false)
  }

  function changeStyle(k) {
    if (k === style) return
    if (busy) stop()
    setStyle(k)
    try { store.updateAI({ style: k }) } catch { /* ignore */ }
  }

  function speakText() {
    try { speak(plainText(text), 0.95) } catch { /* ignore */ }
  }

  async function copyText() {
    const t = cleanText(text)
    try {
      if (navigator.clipboard?.writeText) await navigator.clipboard.writeText(t)
      else throw new Error('no clipboard')
    } catch {
      try {
        const ta = document.createElement('textarea')
        ta.value = t
        ta.style.position = 'fixed'
        ta.style.opacity = '0'
        document.body.appendChild(ta)
        ta.select()
        document.execCommand('copy')
        ta.remove()
      } catch { /* ignore */ }
    }
    setCopied(true)
    setTimeout(() => { if (aliveRef.current) setCopied(false) }, 1500)
  }

  if (!status.ok) {
    return (
      <div className={`ai-helper ${compact ? 'compact' : ''}`}>
        <button className="ai-trigger" onClick={() => setOpen((v) => !v)}>
          <Sparkles size={14} /> AI 助记
        </button>
        {open && (
          <div className="ai-panel">
            <div className="ai-error">AI 服务还未配置好：{status.error}。请到「设置 → AI 助手」完成配置，或改用本地离线引擎。</div>
          </div>
        )}
      </div>
    )
  }

  return (
    <div className={`ai-helper ${compact ? 'compact' : ''}`}>
      <div className="ai-bar">
        <button className="ai-trigger" onClick={onTrigger} disabled={busy}>
          <Sparkles size={14} /> {busy ? '生成中…' : text ? (open ? '重新生成' : '查看助记') : 'AI 助记'}
        </button>
        <span className="ai-tag">{providerTag}</span>
        {busy && (
          <button className="ai-stop" onClick={stop}><Square size={11} fill="currentColor" /> 停止</button>
        )}
      </div>
      <div className="ai-styles" role="group" aria-label="助记风格">
        {AI_STYLES.map((s) => (
          <button
            key={s.key}
            type="button"
            className={`ai-style-chip ${style === s.key ? 'active' : ''}`}
            title={s.desc}
            aria-pressed={style === s.key}
            onClick={() => changeStyle(s.key)}
          >{s.short}</button>
        ))}
      </div>
      {open && (
        <div className="ai-panel">
          {err && <div className="ai-error">{err}</div>}
          {text && <div className="ai-text"><MnemonicSections text={text} /></div>}
          {busy && !text && <div className="ai-loading"><span className="spinner small" /> 正在生成助记…</div>}
          {text && (
            <div className="ai-actions">
              <button className="ai-act" onClick={speakText}><Volume2 size={13} /> 朗读</button>
              <button className="ai-act" onClick={copyText}><Copy size={13} /> {copied ? '已复制' : '复制'}</button>
              {!busy && <button className="ai-act" onClick={() => run(true)}><RefreshCw size={13} /> 换一版</button>}
            </div>
          )}
          {text && !busy && (
            <div className="ai-foot">
              {fromCache ? '已缓存 · ' : ''}由 {providerLabel} 生成{usageText(usage)} · 内容仅供记忆参考
            </div>
          )}
        </div>
      )}
    </div>
  )
}
