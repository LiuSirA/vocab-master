// 语音识别统一层：把"说一句话 → 文字"封装成三种通道，按可用性降级。
// ① hub：录音后 POST 到词海 Hub 的 /api/asr（Hub 代理到局域网 Speaches，音频不出局域网）；
// ② browser：浏览器 SpeechRecognition（零配置，但 Chrome 可能把音频发给浏览器厂商，界面需提示）；
// ③ text：不支持时返回空，界面退化成文字输入（始终可用）。
// 本模块依赖浏览器环境；通道选择逻辑在 conversation.js（纯函数，可单测）。

import * as remote from './remote.js'
import { pickAsrChannel } from './conversation.js'

// 浏览器是否具备 SpeechRecognition（含 webkit 前缀）
export function browserAsrAvailable() {
  if (typeof window === 'undefined') return false
  return !!(window.SpeechRecognition || window.webkitSpeechRecognition)
}

// 探测 Hub 是否提供 /api/asr（Speaches 已部署）。不抛错，失败返回 false。
export async function probeHubAsr(timeout = 2500) {
  const base = remote.getHubBase()
  if (!base) return false
  try {
    const ctrl = typeof AbortController !== 'undefined' ? new AbortController() : null
    const timer = ctrl ? setTimeout(() => ctrl.abort(), timeout) : null
    const res = await fetch(base + '/api/asr/status', { signal: ctrl?.signal })
    if (timer) clearTimeout(timer)
    if (!res.ok) return false
    const data = await res.json().catch(() => null)
    return !!(data && data.ok && data.available)
  } catch {
    return false
  }
}

// 统一探测：返回当前选择的通道 { channel, hub, browser }
export async function detectAsr() {
  const hub = await probeHubAsr()
  const browser = browserAsrAvailable()
  return { channel: pickAsrChannel({ hubAsr: hub, browserAsr: browser }), hub, browser }
}

// 通道①：上传录音到 Hub（base64 JSON，避免 multipart 边界问题），返回转写文字。
// 需要会话令牌（局域网账户模式下 /api/asr 走会话鉴权）。
export async function transcribeViaHub(blob, { language = 'en-US', timeout = 30000 } = {}) {
  if (!blob) throw new Error('没有录音内容')
  const base = remote.getHubBase()
  if (!base) throw new Error('未配置局域网账户服务地址')
  const arrayBuffer = await blob.arrayBuffer()
  // 分块转 base64，避免一次性字符串拼接过大（8MB 上限由 Hub 校验）
  const bytes = new Uint8Array(arrayBuffer)
  let binary = ''
  const chunk = 0x8000
  for (let i = 0; i < bytes.length; i += chunk) {
    binary += String.fromCharCode.apply(null, Array.from(bytes.subarray(i, i + chunk)))
  }
  const audio = btoa(binary)
  const ctrl = typeof AbortController !== 'undefined' ? new AbortController() : null
  const timer = ctrl ? setTimeout(() => ctrl.abort(), timeout) : null
  const headers = { 'Content-Type': 'application/json' }
  const token = remote.getToken()
  if (token) headers.Authorization = 'Bearer ' + token
  let res
  try {
    res = await fetch(base + '/api/asr', {
      method: 'POST', headers, signal: ctrl?.signal,
      body: JSON.stringify({ audio, mime: blob.type || 'audio/webm', language, filename: 'utterance.webm' }),
    })
  } catch (e) {
    if (e?.name === 'AbortError') throw new Error('语音识别超时，请重试或改用文字输入')
    throw new Error('无法连接局域网语音识别服务')
  } finally {
    if (timer) clearTimeout(timer)
  }
  let data = null
  try { data = await res.json() } catch { /* ignore */ }
  if (!res.ok || !data || data.ok === false) {
    const err = new Error((data && data.message) || `语音识别失败（${res.status}）`)
    err.status = res.status
    err.code = data?.error || 'asr_error'
    if (err.status === 401 || err.status === 403) {
      try { window.dispatchEvent(new CustomEvent('cihai-lan-auth-expired')) } catch { /* ignore */ }
    }
    throw err
  }
  return String(data.text || '').trim()
}

// 通道②：浏览器 SpeechRecognition（实时识别）。返回 { start, stop, supported }。
// 注意：识别直接读麦克风，不走 MediaRecorder；stop 后等待 onend 拿到最终结果。
export function createBrowserRecognizer(lang = 'en-US') {
  const SR = typeof window !== 'undefined' && (window.SpeechRecognition || window.webkitSpeechRecognition)
  if (!SR) return { supported: false, start: async () => { throw new Error('浏览器不支持语音识别') }, stop: () => {} }
  const rec = new SR()
  rec.lang = lang
  rec.continuous = false
  rec.interimResults = true
  rec.maxAlternatives = 1
  let finalText = ''
  let resolveDone = null
  let rejectDone = null
  let settled = false

  const settle = (ok, value) => {
    if (settled) return
    settled = true
    if (ok) resolveDone?.(value)
    else rejectDone?.(value)
  }

  function start() {
    finalText = ''
    settled = false
    return new Promise((resolve, reject) => {
      resolveDone = resolve
      rejectDone = reject
      rec.onresult = (e) => {
        let interim = ''
        for (let i = e.resultIndex; i < e.results.length; i++) {
          const r = e.results[i]
          if (r.isFinal) finalText += r[0].transcript
          else interim += r[0].transcript
        }
        try {
          window.dispatchEvent(new CustomEvent('cihai-asr-interim', { detail: { text: (finalText + interim).trim() } }))
        } catch { /* ignore */ }
      }
      rec.onerror = (e) => {
        const msg = e.error === 'not-allowed'
          ? '麦克风权限被拒绝，请在浏览器设置中允许'
          : e.error === 'no-speech' ? '没有听到声音，请再说一次'
            : (e.error === 'network' ? '浏览器语音识别需要联网（可能发送到浏览器厂商）' : `语音识别失败：${e.error || '未知错误'}`)
        settle(false, new Error(msg))
      }
      rec.onend = () => settle(true, finalText.trim())
      try { rec.start() } catch (e) { settle(false, new Error(e.message || '无法启动语音识别')) }
    })
  }

  function stop() {
    try { rec.stop() } catch { /* ignore */ }
  }

  return { supported: true, start, stop }
}

// 通道①的录音器：MediaRecorder 收集 blob，stop 后返回 blob（供 transcribeViaHub 或本地流畅度分析）
export function createRecorder() {
  let recorder = null
  let stream = null
  let chunks = []
  let resolveDone = null
  let rejectDone = null

  async function start() {
    if (typeof navigator === 'undefined' || !navigator.mediaDevices?.getUserMedia) throw new Error('当前浏览器不支持录音')
    stream = await navigator.mediaDevices.getUserMedia({ audio: true })
    chunks = []
    recorder = new MediaRecorder(stream)
    recorder.ondataavailable = (e) => { if (e.data.size) chunks.push(e.data) }
    recorder.onstop = () => {
      try { stream?.getTracks().forEach((t) => t.stop()) } catch { /* ignore */ }
      const blob = new Blob(chunks, { type: recorder.mimeType || 'audio/webm' })
      resolveDone?.(blob)
    }
    recorder.start()
    return new Promise((resolve, reject) => { resolveDone = resolve; rejectDone = reject })
  }

  function stop() {
    if (recorder && recorder.state !== 'inactive') recorder.stop()
  }

  function cancel() {
    try { if (recorder && recorder.state !== 'inactive') recorder.stop() } catch { /* ignore */ }
    try { stream?.getTracks().forEach((t) => t.stop()) } catch { /* ignore */ }
    rejectDone?.(new Error('已取消录音'))
  }

  return { start, stop, cancel }
}
