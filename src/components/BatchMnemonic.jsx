import React, { useEffect, useMemo, useRef, useState } from 'react'
import { Sparkles, Square, Volume2, Copy, RefreshCw, X, Check } from 'lucide-react'
import { useStore } from '../lib/store.js'
import { styleInfo, getAIConfig, getMnemonic, cleanText } from '../lib/ai.js'
import { speak } from '../lib/speech.js'
import MnemonicSections from './MnemonicSections.jsx'

const MAX_BATCH = 20

function plainText(text) {
  return cleanText(text).replace(/【[^】]*】/g, ' ').replace(/[ \t]+/g, ' ').trim()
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

// 批量生成助记：顺序请求、自动跳过缓存、可停止/续跑、失败单列；卸载时中止在途请求
export default function BatchMnemonic({ words, onClose }) {
  const state = useStore()
  const cfg = getAIConfig(state)
  const list = useMemo(() => (words || []).slice(0, MAX_BATCH), [words])
  const total = words?.length || 0
  const [items, setItems] = useState(() => list.map((w) => ({ w, status: 'pending', text: '', err: '', usage: null })))
  const itemsRef = useRef(items)
  const [running, setRunning] = useState(false)
  const [settled, setSettled] = useState(false)
  const [copiedIdx, setCopiedIdx] = useState(-1)
  const abortRef = useRef(null)
  const aliveRef = useRef(true)
  const startedRef = useRef(false)

  useEffect(() => {
    aliveRef.current = true
    return () => {
      aliveRef.current = false
      try { abortRef.current?.abort() } catch { /* ignore */ }
    }
  }, [])

  useEffect(() => { if (!startedRef.current) { startedRef.current = true; startBatch() } }, [])

  function updateItem(i, patch) {
    setItems((prev) => {
      const next = prev.map((it, idx) => (idx === i ? { ...it, ...patch } : it))
      itemsRef.current = next
      return next
    })
  }

  async function startBatch() {
    if (running) return
    setSettled(false)
    setRunning(true)
    const ctrl = new AbortController()
    abortRef.current = ctrl
    const seq = itemsRef.current.map((it) => it.w)
    for (let i = 0; i < seq.length; i++) {
      if (!aliveRef.current || ctrl.signal.aborted) break
      const cur = itemsRef.current[i]
      if (!cur || cur.status === 'done' || cur.status === 'cached') continue
      updateItem(i, { status: 'running', err: '' })
      try {
        const r = await getMnemonic({ word: cur.w, config: cfg, style: cfg.style, signal: ctrl.signal })
        if (!aliveRef.current || ctrl.signal.aborted) break
        updateItem(i, { status: r.cached ? 'cached' : 'done', text: r.text, usage: r.usage || null })
      } catch (e) {
        if (!aliveRef.current || ctrl.signal.aborted || e?.name === 'AbortError') {
          updateItem(i, { status: 'pending' })
          break
        }
        const msg = e?.message || '生成失败'
        updateItem(i, { status: 'error', err: msg })
        // 认证/配置类错误后续请求也无意义，停下让用户修正后再续跑
        if (/API Key|未授权|接口地址|模型名|未配置|没有访问权限|无法连接 AI 服务/.test(msg)) break
      }
    }
    if (aliveRef.current) {
      setRunning(false)
      setSettled(true)
      abortRef.current = null
    }
  }

  function stop() {
    try { abortRef.current?.abort() } catch { /* ignore */ }
    setRunning(false)
  }

  async function copyItem(i, text) {
    const ok = await copyToClipboard(cleanText(text))
    if (!ok) return
    setCopiedIdx(i)
    setTimeout(() => { if (aliveRef.current) setCopiedIdx((v) => (v === i ? -1 : v)) }, 1500)
  }

  const doneCount = items.filter((i) => i.status === 'done' || i.status === 'cached').length
  const cachedCount = items.filter((i) => i.status === 'cached').length
  const errorCount = items.filter((i) => i.status === 'error').length
  const pendingCount = items.length - doneCount
  const pct = items.length ? Math.round((doneCount / items.length) * 100) : 0
  const badge = { pending: '待生成', running: '生成中', done: '已完成', cached: '缓存命中', error: '失败' }

  return (
    <div className="modal-backdrop" onClick={onClose}>
      <div className="modal batch-modal" role="dialog" aria-modal="true" aria-label="批量 AI 助记" onClick={(e) => e.stopPropagation()}>
        <button className="modal-close" onClick={onClose} aria-label="关闭批量助记" title="关闭"><X size={20} /></button>
        <h2 className="batch-title"><Sparkles size={18} /> 批量 AI 助记</h2>
        <p className="batch-sub">
          {total > list.length ? `共 ${total} 个词，本次生成前 ${list.length} 个` : `共 ${list.length} 个词`}
          {' · '}风格：{styleInfo(cfg.style).label}
          {' · '}来源：{cfg.provider === 'local' ? '本地离线引擎（不联网）' : `OpenAI 兼容（${cfg.model || '未填写模型'}）`}
        </p>
        {cfg.provider === 'openai' && (
          <p className="batch-privacy">将依次把每个单词的拼写、释义与例句发送到你的 AI 服务；已生成过的词直接读缓存，不重复请求。可随时停止，下次从断点继续。</p>
        )}
        <div className="batch-progress">
          <div className="progress-bar"><div style={{ width: `${pct}%` }} /></div>
          <span>
            {doneCount} / {items.length}
            {cachedCount > 0 ? `（缓存 ${cachedCount}）` : ''}
            {errorCount > 0 ? ` · 失败 ${errorCount}` : ''}
          </span>
        </div>
        <div className="batch-list">
          {items.map((it, i) => (
            <div className={`batch-item st-${it.status}`} key={it.w.w} data-status={it.status}>
              <div className="batch-item-head">
                <strong className="batch-word">{it.w.w}</strong>
                <span className={`batch-badge ${it.status}`}>{badge[it.status] || it.status}</span>
                <div className="batch-item-actions">
                  {it.text && (
                    <button className="ai-act" onClick={() => { try { speak(plainText(it.text), 0.95) } catch { /* ignore */ } }} aria-label={`朗读 ${it.w.w} 的助记`} title="朗读助记"><Volume2 size={13} /></button>
                  )}
                  {it.text && (
                    <button className="ai-act" onClick={() => copyItem(i, it.text)} aria-label={`复制 ${it.w.w} 的助记`} title="复制">{copiedIdx === i ? <Check size={13} /> : <Copy size={13} />}</button>
                  )}
                  {it.status === 'error' && !running && (
                    <button className="ai-act" onClick={startBatch}><RefreshCw size={13} /> 重试</button>
                  )}
                </div>
              </div>
              {it.err && <div className="ai-error">{it.err}</div>}
              {it.text && <div className="batch-text"><MnemonicSections text={it.text} /></div>}
              {it.status === 'running' && <div className="ai-loading"><span className="spinner small" /> 生成中…</div>}
              {it.status === 'pending' && <div className="batch-pending">{settled ? '未生成（可继续）' : '等待生成'}</div>}
            </div>
          ))}
        </div>
        <div className="batch-foot">
          {running ? (
            <button className="primary-btn" onClick={stop}><Square size={14} /> 停止</button>
          ) : pendingCount > 0 ? (
            <button className="primary-btn" onClick={startBatch}><Sparkles size={14} /> 继续生成（剩余 {pendingCount}）</button>
          ) : (
            <button className="primary-btn" onClick={onClose}><Check size={14} /> 完成</button>
          )}
          <button className="ghost-btn" onClick={onClose}>关闭</button>
        </div>
      </div>
    </div>
  )
}
