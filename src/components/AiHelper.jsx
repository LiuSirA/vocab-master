import React, { useRef, useState, useEffect } from 'react'
import { Sparkles, Square } from 'lucide-react'
import { useStore } from '../lib/store.js'
import { getAIConfig, getAIStatus, askAI } from '../lib/ai.js'

// 在单词详情 / 卡片背面使用的 AI 助记面板
export default function AiHelper({ word, compact = false }) {
  const state = useStore()
  const cfg = getAIConfig(state)
  const status = getAIStatus(cfg)
  const [open, setOpen] = useState(false)
  const [text, setText] = useState('')
  const [busy, setBusy] = useState(false)
  const [err, setErr] = useState('')
  const aborter = useRef(null)
  const aliveRef = useRef(true)

  // 卸载（关闭弹窗、切词、切标签）时中止在途请求，避免流式读取与状态更新继续
  useEffect(() => {
    aliveRef.current = true
    return () => {
      aliveRef.current = false
      try { aborter.current?.abort() } catch { /* ignore */ }
    }
  }, [])

  const providerLabel = cfg.provider === 'local' ? '本地离线引擎' : (cfg.model || 'OpenAI 兼容')
  const providerTag = cfg.provider === 'local' ? '本地离线引擎' : `OpenAI 兼容 · ${cfg.model || ''}`

  async function run() {
    if (busy) return
    setOpen(true)
    setErr('')
    setText('')
    setBusy(true)
    const ctrl = new AbortController()
    aborter.current = ctrl
    try {
      await askAI({
        word,
        config: cfg,
        signal: ctrl.signal,
        onDelta: (_delta, full) => { if (aliveRef.current) setText(full) },
      })
    } catch (e) {
      if (e?.name !== 'AbortError' && aliveRef.current) setErr(e?.message || '生成失败，请稍后重试')
    } finally {
      if (aliveRef.current) {
        setBusy(false)
        aborter.current = null
      }
    }
  }

  function stop() {
    try { aborter.current?.abort() } catch { /* ignore */ }
    setBusy(false)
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
        <button className="ai-trigger" onClick={run} disabled={busy}>
          <Sparkles size={14} /> {busy ? '生成中…' : text ? '重新生成助记' : 'AI 助记'}
        </button>
        <span className="ai-tag">{providerTag}</span>
        {busy && (
          <button className="ai-stop" onClick={stop}><Square size={11} fill="currentColor" /> 停止</button>
        )}
      </div>
      {open && (
        <div className="ai-panel">
          {err && <div className="ai-error">{err}</div>}
          {text && <div className="ai-text">{cleanText(text)}</div>}
          {busy && !text && <div className="ai-loading"><span className="spinner small" /> 正在生成助记…</div>}
          {text && !busy && (
            <div className="ai-foot">由 {providerLabel} 生成 · 内容仅供记忆参考</div>
          )}
        </div>
      )}
    </div>
  )
}

function cleanText(t) {
  return String(t)
    .replace(/\*\*/g, '')
    .replace(/^#{1,6}\s*/gm, '')
    .replace(/`/g, '')
    .trim()
}
