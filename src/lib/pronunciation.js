// 可选音素级发音评测客户端（档位3）。
// 与本地流畅度分析（lib/audio.js）并存：本模块只在 Hub 配置了 --assess-url 时启用，
// 未配置 / 服务不可达 / 无会话时一律返回 available=false，前端静默降级到纯本地流畅度分。
//
// 设计原则：
// ① 默认关闭：探测失败不是错误，是可预期的降级；
// ② 音频不出局域网：录音经 Hub 的 /api/assess 转发到本地评测服务；
// ③ 会话鉴权：局域网账户模式下带 Bearer 令牌，401/403 派发 cihai-lan-auth-expired。

import * as remote from './remote.js'

// 探测 Hub 是否提供 /api/assess（配置了 --assess-url）。不抛错，失败返回 false。
export async function probeAssess(timeout = 2500) {
  const base = remote.getHubBase()
  if (!base) return false
  try {
    const ctrl = typeof AbortController !== 'undefined' ? new AbortController() : null
    const timer = ctrl ? setTimeout(() => ctrl.abort(), timeout) : null
    const res = await fetch(base + '/api/assess/status', { signal: ctrl?.signal })
    if (timer) clearTimeout(timer)
    if (!res.ok) return false
    const data = await res.json().catch(() => null)
    return !!(data && data.ok && data.available)
  } catch {
    return false
  }
}

// 提交录音 + 参考文本，返回归一化后的评测结果。
// 失败时抛错（含 status/code），由调用方决定是否降级到流畅度分。
export async function assessPronunciation(blob, text, { language = 'en', timeout = 60000 } = {}) {
  if (!blob) throw new Error('没有录音内容')
  if (!text || !String(text).trim()) throw new Error('缺少参考文本')
  const base = remote.getHubBase()
  if (!base) throw new Error('未配置局域网账户服务地址')

  const arrayBuffer = await blob.arrayBuffer()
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
    res = await fetch(base + '/api/assess', {
      method: 'POST', headers, signal: ctrl?.signal,
      body: JSON.stringify({
        audio, text: String(text).trim(), language,
        mime: blob.type || 'audio/webm',
      }),
    })
  } catch (e) {
    if (e?.name === 'AbortError') throw new Error('发音评测超时，请重试或使用流畅度参考分')
    throw new Error('无法连接局域网发音评测服务')
  } finally {
    if (timer) clearTimeout(timer)
  }

  let data = null
  try { data = await res.json() } catch { /* ignore */ }
  if (!res.ok || !data || data.ok === false) {
    const err = new Error((data && data.message) || `发音评测失败（${res.status}）`)
    err.status = res.status
    err.code = data?.error || 'assess_error'
    if (err.status === 401 || err.status === 403) {
      try { window.dispatchEvent(new CustomEvent('cihai-lan-auth-expired')) } catch { /* ignore */ }
    }
    throw err
  }
  return data
}

// 结果归一化兜底：即使服务端返回结构有差异，也保证前端字段齐全（纯函数，可单测）。
export function normalizeAssessmentResult(raw) {
  if (!raw || typeof raw !== 'object') return null
  const num = (v) => (typeof v === 'number' && isFinite(v) && v >= 0 && v <= 100 ? Math.round(v) : null)
  return {
    score: num(raw.score),
    accuracy: num(raw.accuracy),
    fluency: num(raw.fluency),
    prosodic: num(raw.prosodic),
    reliable: raw.reliable !== false,
    reasons: Array.isArray(raw.reasons) ? raw.reasons : [],
    phonemeErrorRate: typeof raw.phonemeErrorRate === 'number' ? raw.phonemeErrorRate : null,
    wordsWithErrors: Array.isArray(raw.wordsWithErrors) ? raw.wordsWithErrors : [],
    transcript: raw.transcript || null,
    feedback: raw.feedback || null,
    language: raw.language || 'en',
  }
}
