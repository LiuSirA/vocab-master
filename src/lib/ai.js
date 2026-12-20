// AI 能力入口：本地离线引擎 + OpenAI 兼容协议
// 支持：助记风格、结构化输出、超时/重试、用量统计、结果缓存（按 单词+服务+模型+风格）、
// 以及 干扰项 / 词串故事 / 学习诊断 等任务。纯算法在 aiCore.js。
import { getWordIndex, getExamples } from './data.js'
import { AI_DEFAULT, store } from './store.js'
import {
  ENGINE_VERSION, AI_STYLES, styleInfo, localMnemonic as localMnemonicCore,
  buildMessages, buildDistractorMessages, buildStoryMessages, buildDiagnosisMessages,
  parseMnemonic, cleanText, normalizeContent, parseDistractorText, normalizeUsage,
  splitSseLines, parseSseLine, shortHash, estimateTokens,
  buildExplainMessages, parseExplainText, localExplainText, normalizeSentence,
} from './aiCore.js'

export { AI_STYLES, styleInfo, parseMnemonic, parseExplainText, cleanText, estimateTokens }

export const AI_PRESETS = [
  { key: 'doubao', name: '豆包（火山方舟）', endpoint: 'https://ark.cn-beijing.volces.com/api/v3', model: 'doubao-seed-1-6-lite-251015', needsKey: true },
  { key: 'openai', name: 'OpenAI', endpoint: 'https://api.openai.com/v1', model: 'gpt-4o-mini', needsKey: true },
  { key: 'deepseek', name: 'DeepSeek', endpoint: 'https://api.deepseek.com/v1', model: 'deepseek-chat', needsKey: true },
  { key: 'moonshot', name: 'Kimi', endpoint: 'https://api.moonshot.cn/v1', model: 'moonshot-v1-8k', needsKey: true },
  { key: 'siliconflow', name: '硅基流动', endpoint: 'https://api.siliconflow.cn/v1', model: 'Qwen/Qwen2.5-7B-Instruct', needsKey: true },
  { key: 'ollama', name: 'Ollama 本地', endpoint: 'http://localhost:11434/v1', model: 'qwen2.5:7b', needsKey: false },
  { key: 'lmstudio', name: 'LM Studio 本地', endpoint: 'http://localhost:1234/v1', model: 'local-model', needsKey: false },
]

export const PROVIDER_LABEL = { local: '本地离线引擎', openai: 'OpenAI 兼容服务' }

export function getAIConfig(state) {
  return { ...AI_DEFAULT, ...(state?.settings?.ai || {}) }
}

export function getAIStatus(cfg) {
  if (!cfg || cfg.provider === 'local') return { ok: true, label: '本地离线引擎' }
  if (cfg.provider === 'openai') {
    if (!String(cfg.endpoint || '').trim()) return { ok: false, error: '请填写接口地址（Base URL）' }
    if (!String(cfg.model || '').trim()) return { ok: false, error: '请填写模型名称' }
    return { ok: true, label: cfg.model }
  }
  return { ok: false, error: 'AI 未启用' }
}

function aiParams(cfg) {
  const t = Number(cfg.temperature)
  const temperature = Number.isFinite(t) ? Math.min(2, Math.max(0, t)) : AI_DEFAULT.temperature
  const ts = Number(cfg.timeoutSec)
  const timeoutMs = (Number.isFinite(ts) ? Math.min(180, Math.max(5, ts)) : AI_DEFAULT.timeoutSec) * 1000
  const systemPrompt = String(cfg.systemPrompt || '').trim().slice(0, 300)
  return { temperature, timeoutMs, systemPrompt }
}

/* ======================= 缓存键 ======================= */

// 仅 OpenAI 兼容服务的结果进入缓存；模型、自定义提示词或引擎版本变化时自动失效
export function cacheScope(cfg) {
  if (cfg.provider === 'local') return `local:v${ENGINE_VERSION}`
  const custom = String(cfg.systemPrompt || '').trim()
  return `openai:${String(cfg.model || '').trim().toLowerCase()}${custom ? ':c' + shortHash(custom) : ''}`
}

export function mnemonicKey(word, cfg, style) {
  return `mn|${String(word?.w || '').toLowerCase()}|${styleInfo(style || cfg.style).key}|${cacheScope(cfg)}`
}

export function distractorKey(word, cfg) {
  return `dx|${String(word?.w || '').toLowerCase()}|${cacheScope(cfg)}`
}

export function storyKey(words, cfg) {
  return `st|${words.map((w) => String(w.w || '').toLowerCase()).join(',')}|${cacheScope(cfg)}`
}

export function diagnosisKey(summaryText, cfg) {
  return `dg|${shortHash(summaryText)}|${cacheScope(cfg)}`
}

// 逐句讲解缓存键：句子（归一化）+ 服务/模型/自定义提示词
export function explainKey(sentence, cfg) {
  return `ex|${shortHash(normalizeSentence(sentence))}|${cacheScope(cfg)}`
}

/* ======================= 本地离线引擎 ======================= */

export function localMnemonic(word, style = 'root') {
  let examples = []
  try { examples = getExamples(word.w) || [] } catch { /* ignore */ }
  return localMnemonicCore(word, { style: styleInfo(style).key, index: getWordIndex(), extraExamples: examples })
}

function enrichWord(word) {
  if (word?.exs?.length) return word
  try {
    const ex = getExamples(word.w) || []
    return ex.length ? { ...word, exs: ex.slice(0, 2) } : word
  } catch {
    return word
  }
}

/* ======================= OpenAI 兼容协议 ======================= */

function httpError(status, bodyText) {
  let detail = ''
  try {
    const j = JSON.parse(bodyText)
    detail = j?.error?.message || j?.message || ''
  } catch { /* ignore */ }
  const map = {
    400: '请求参数有误', 401: 'API Key 无效或未授权', 403: '没有访问权限（Key 无效或模型不可用）',
    404: '接口地址或模型名不正确', 408: '请求超时', 429: '请求过于频繁或额度不足', 500: 'AI 服务内部错误',
    502: 'AI 服务网关错误', 503: 'AI 服务暂不可用', 504: 'AI 服务网关超时',
  }
  const err = new Error(`${map[status] || `请求失败（HTTP ${status}）`}${detail ? `：${String(detail).slice(0, 160)}` : ''}`)
  err.status = status
  return err
}

function chatUrl(endpoint) {
  const base = String(endpoint || '').trim().replace(/\/+$/, '')
  return base.endsWith('/chat/completions') ? base : `${base}/chat/completions`
}

function abortError() {
  const e = new Error('已停止')
  e.name = 'AbortError'
  return e
}

function sleep(ms, signal) {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) return reject(abortError())
    const t = setTimeout(() => {
      signal?.removeEventListener('abort', onAbort)
      resolve()
    }, ms)
    function onAbort() {
      clearTimeout(t)
      reject(abortError())
    }
    signal?.addEventListener('abort', onAbort, { once: true })
  })
}

// 单次请求：组合外部 signal 与超时控制，解析 SSE / JSON，兼容数组 content 与 reasoning 模型
async function requestOnce({ cfg, messages, signal, onDelta, params }) {
  const headers = { 'Content-Type': 'application/json' }
  if (cfg.apiKey) headers.Authorization = `Bearer ${String(cfg.apiKey).trim()}`
  const ctrl = new AbortController()
  let timedOut = false
  const timer = setTimeout(() => {
    timedOut = true
    try { ctrl.abort() } catch { /* ignore */ }
  }, params.timeoutMs)
  const onExtAbort = () => { try { ctrl.abort() } catch { /* ignore */ } }
  if (signal) {
    if (signal.aborted) { clearTimeout(timer); throw abortError() }
    signal.addEventListener('abort', onExtAbort, { once: true })
  }
  const cleanup = () => {
    clearTimeout(timer)
    try { signal?.removeEventListener('abort', onExtAbort) } catch { /* ignore */ }
  }
  const timedOutErr = () => {
    const e = new Error(`请求超时（${Math.round(params.timeoutMs / 1000)} 秒），请检查网络或换更快的模型`)
    e.code = 'TIMEOUT'
    return e
  }
  const netErr = () => {
    const e = new Error('无法连接 AI 服务：请检查接口地址、网络，以及服务是否允许跨域（Ollama 需设置 OLLAMA_ORIGINS=*）')
    e.code = 'NETWORK'
    return e
  }
  const mapAbort = (e) => {
    if (signal?.aborted) return abortError()
    if (timedOut) return timedOutErr()
    return e
  }

  let full = ''
  let rawUsage = null
  try {
    let res
    try {
      res = await fetch(chatUrl(cfg.endpoint), {
        method: 'POST',
        headers,
        signal: ctrl.signal,
        body: JSON.stringify({
          model: String(cfg.model || '').trim(),
          messages,
          temperature: params.temperature,
          max_tokens: params.maxTokens || 600,
          stream: true,
        }),
      })
    } catch (e) {
      if (e?.name === 'AbortError') throw mapAbort(e)
      throw netErr()
    }
    if (!res.ok) {
      let body = ''
      try { body = await res.text() } catch { /* ignore */ }
      throw httpError(res.status, body)
    }

    const ct = (res.headers.get('content-type') || '').toLowerCase()
    const readLines = (lines) => {
      for (const line of lines) {
        const p = parseSseLine(line)
        if (!p || p.invalid || p.done) continue
        if (p.usage) rawUsage = p.usage
        const delta = p.delta || p.content
        if (delta) { full += delta; onDelta?.(delta, full) }
      }
    }

    if (ct.includes('text/event-stream') && res.body) {
      const reader = res.body.getReader()
      const dec = new TextDecoder()
      let buf = ''
      try {
        while (true) {
          const { value, done } = await reader.read()
          if (done) break
          buf += dec.decode(value, { stream: true })
          const { lines, rest } = splitSseLines(buf)
          buf = rest
          readLines(lines)
        }
        buf += dec.decode()
        if (buf.trim()) readLines([buf])
      } catch (e) {
        if (signal?.aborted || timedOut) throw mapAbort(e)
        if (full) {
          const err = new Error('生成中断：连接提前断开，已生成内容不完整，请重试')
          err.partial = full
          err.code = 'STREAM'
          throw err
        }
        const err = netErr()
        throw err
      }
      if (!full) throw new Error('AI 服务返回了空内容，请检查模型名称是否正确')
      return { text: full, usage: rawUsage }
    }

    // 非流式响应：部分服务忽略 stream 参数直接返回 JSON（也兼容误标 Content-Type 的 SSE 文本）
    const bodyText = await res.text()
    if (/^\s*data:/.test(bodyText)) {
      const { lines } = splitSseLines(bodyText + '\n')
      readLines(lines)
      if (!full) throw new Error('AI 服务返回了空内容，请检查模型名称是否正确')
      return { text: full, usage: rawUsage }
    }
    let j
    try { j = JSON.parse(bodyText) } catch { throw new Error('AI 服务返回内容无法解析，请检查接口地址是否正确') }
    const text = normalizeContent(j?.choices?.[0]?.message?.content) || normalizeContent(j?.choices?.[0]?.text)
    if (!text) {
      const em = j?.error?.message
      throw new Error(em ? `AI 服务返回错误：${String(em).slice(0, 160)}` : 'AI 服务返回了空内容，请检查模型名称是否正确')
    }
    rawUsage = j.usage || null
    onDelta?.(text, text)
    return { text, usage: rawUsage }
  } finally {
    cleanup()
  }
}

// 带一次自动重试：仅对超时、网络失败、429 与 5xx 重试；已生成部分内容或外部取消不重试
export async function openaiChat({ cfg, messages, signal, onDelta }) {
  const params = aiParams(cfg)
  let lastErr
  for (let attempt = 0; attempt < 2; attempt++) {
    try {
      return await requestOnce({ cfg, messages, signal, onDelta, params })
    } catch (e) {
      lastErr = e
      if (signal?.aborted || e?.name === 'AbortError') throw abortError()
      if (e?.partial) throw e
      const status = e?.status
      const retryable = e?.code === 'TIMEOUT' || e?.code === 'NETWORK' || status === 429 || [500, 502, 503, 504].includes(status)
      if (!retryable || attempt === 1) throw e
      await sleep(600, signal)
    }
  }
  throw lastErr
}

/**
 * 生成助记
 * @returns {Promise<{ text: string, usage: null | { prompt, completion, total, estimated } }>}
 */
export async function askAI({ word, config, signal, onDelta, style }) {
  const cfg = { ...AI_DEFAULT, ...(config || {}) }
  const st = styleInfo(style || cfg.style || 'root').key
  if (cfg.provider === 'local') {
    const text = localMnemonic(word, st)
    onDelta?.(text, text)
    return { text, usage: null }
  }
  if (cfg.provider !== 'openai') throw new Error('AI 未启用')
  const status = getAIStatus(cfg)
  if (!status.ok) throw new Error(status.error)
  const w = enrichWord(word)
  const messages = buildMessages(w, st, aiParams(cfg).systemPrompt)
  const r = await openaiChat({ cfg, messages, signal, onDelta })
  const usage = normalizeUsage(r.usage, r.text, messages.map((m) => m.content).join('\n'))
  return { text: r.text, usage }
}

/**
 * 助记（带缓存）：OpenAI 模式命中缓存直接返回；本地引擎不缓存（即时计算）
 * @returns {Promise<{ text, usage, cached: boolean, key: string|null }>}
 */
export async function getMnemonic({ word, config, signal, onDelta, style, force = false }) {
  const cfg = { ...AI_DEFAULT, ...(config || {}) }
  const st = styleInfo(style || cfg.style || 'root').key
  if (cfg.provider === 'openai') {
    const key = mnemonicKey(word, cfg, st)
    const hit = force ? null : store.getMnemonic(key)
    if (hit?.t) {
      onDelta?.(hit.t, hit.t)
      return { text: hit.t, usage: hit.u || null, cached: true, key }
    }
    const r = await askAI({ word, config: cfg, signal, onDelta, style: st })
    try { store.saveMnemonic(key, { t: r.text, u: r.usage || null, p: cfg.model || 'openai' }) } catch { /* ignore */ }
    return { ...r, cached: false, key }
  }
  const r = await askAI({ word, config: cfg, signal, onDelta, style: st })
  return { ...r, cached: false, key: null }
}

/**
 * 词义练习干扰项：返回 2-3 条中文释义（仅 OpenAI 兼容可用；失败返回 null，由调用方回退本地干扰项）
 */
export async function askDistractors({ word, config, signal }) {
  const cfg = { ...AI_DEFAULT, ...(config || {}) }
  if (cfg.provider !== 'openai' || !getAIStatus(cfg).ok) return null
  const key = distractorKey(word, cfg)
  const hit = store.getMnemonic(key)
  if (hit?.t) {
    try {
      const arr = JSON.parse(hit.t)
      if (Array.isArray(arr) && arr.length >= 2) return arr
    } catch { /* ignore */ }
  }
  const r = await openaiChat({ cfg, messages: buildDistractorMessages(word), signal })
  const norm = (x) => String(x).replace(/^[a-z]+\.\s*/i, '').replace(/[「」『』“”"']/g, '').trim()
  const own = (word.t || []).map(norm).filter(Boolean)
  const arr = parseDistractorText(r.text).filter((x) => {
    if (x.length > 48) return false
    const n = norm(x)
    if (!n) return false
    // 排除与正确释义相同、互相包含的“伪干扰项”
    return !own.some((o) => o === n || o.includes(n) || n.includes(o))
  })
  const unique = [...new Set(arr)]
  if (unique.length < 2) return null
  try { store.saveMnemonic(key, { t: JSON.stringify(unique), u: r.usage ? normalizeUsage(r.usage, r.text) : null, p: cfg.model || 'openai' }) } catch { /* ignore */ }
  return unique
}

/**
 * 词串故事：给定一组单词生成短文/对话（仅 OpenAI 兼容可用；带缓存）
 */
export async function askStory({ words, config, signal, onDelta, force = false }) {
  const cfg = { ...AI_DEFAULT, ...(config || {}) }
  if (cfg.provider !== 'openai') throw new Error('词串故事需要先在设置中配置 OpenAI 兼容服务')
  const status = getAIStatus(cfg)
  if (!status.ok) throw new Error(status.error)
  const key = storyKey(words, cfg)
  const hit = force ? null : store.getMnemonic(key)
  if (hit?.t) {
    onDelta?.(hit.t, hit.t)
    return { text: hit.t, usage: hit.u || null, cached: true }
  }
  const messages = buildStoryMessages(words)
  const r = await openaiChat({ cfg, messages, signal, onDelta })
  const usage = normalizeUsage(r.usage, r.text, messages.map((m) => m.content).join('\n'))
  try { store.saveMnemonic(key, { t: r.text, u: usage, p: cfg.model || 'openai' }) } catch { /* ignore */ }
  return { text: r.text, usage, cached: false }
}

/**
 * 学习诊断：仅发送主动构造的汇总统计文本（调用方负责只放聚合数据），带缓存
 */
export async function askDiagnosis({ summaryText, config, signal, onDelta, force = false }) {
  const cfg = { ...AI_DEFAULT, ...(config || {}) }
  if (cfg.provider !== 'openai') throw new Error('AI 深度诊断需要先在设置中配置 OpenAI 兼容服务')
  const status = getAIStatus(cfg)
  if (!status.ok) throw new Error(status.error)
  const key = diagnosisKey(summaryText, cfg)
  const hit = force ? null : store.getMnemonic(key)
  if (hit?.t) {
    onDelta?.(hit.t, hit.t)
    return { text: hit.t, usage: hit.u || null, cached: true }
  }
  const messages = buildDiagnosisMessages(summaryText)
  const r = await openaiChat({ cfg, messages, signal, onDelta })
  const usage = normalizeUsage(r.usage, r.text, messages.map((m) => m.content).join('\n'))
  try { store.saveMnemonic(key, { t: r.text, u: usage, p: cfg.model || 'openai' }) } catch { /* ignore */ }
  return { text: r.text, usage, cached: false }
}


/**
 * 阅读逐句讲解：
 * - 本地引擎：离线给出重点词汇与句式提示（不联网、不缓存）
 * - OpenAI 兼容服务：流式生成【直译】【结构】【词汇】【点拨】，按 句子+服务+模型 缓存，force 时重新生成
 */
export async function askExplain({ sentence, context, config, signal, onDelta, force = false }) {
  const cfg = { ...AI_DEFAULT, ...(config || {}) }
  const text = normalizeSentence(sentence)
  if (!text) throw new Error('请选择要讲解的句子')
  if (cfg.provider === 'local') {
    const idx = getWordIndex()
    const extra = context?.glossary || null
    const out = localExplainText(text, (w) => idx.get(w) || (extra && extra[w]) || null)
    onDelta?.(out, out)
    return { text: out, usage: null, cached: false, key: null, local: true }
  }
  if (cfg.provider !== 'openai') throw new Error('AI 未启用')
  const status = getAIStatus(cfg)
  if (!status.ok) throw new Error(status.error)
  const key = explainKey(text, cfg)
  const hit = force ? null : store.getMnemonic(key)
  if (hit?.t) {
    onDelta?.(hit.t, hit.t)
    return { text: hit.t, usage: hit.u || null, cached: true, key, local: false }
  }
  const messages = buildExplainMessages({ sentence: text, ...(context || {}) })
  const r = await openaiChat({ cfg, messages, signal, onDelta })
  const usage = normalizeUsage(r.usage, r.text, messages.map((m) => m.content).join('\n'))
  try { store.saveMnemonic(key, { t: r.text, u: usage, p: cfg.model || 'openai' }) } catch { /* ignore */ }
  return { text: r.text, usage, cached: false, key, local: false }
}

/**
 * 口语对话：把已构造好的 messages 交给 OpenAI 兼容服务流式生成。
 * 与助记/讲解共用同一套重试、SSE 解析与用量估算，仅透传 messages。
 * @returns {Promise<{ text: string, usage: null | object }>}
 */
export async function askConversation({ messages, config, signal, onDelta }) {
  const cfg = { ...AI_DEFAULT, ...(config || {}) }
  if (cfg.provider !== 'openai') throw new Error('AI 对话需要先在设置中配置 AI 服务')
  const status = getAIStatus(cfg)
  if (!status.ok) throw new Error(status.error)
  if (!Array.isArray(messages) || !messages.length) throw new Error('对话内容为空')
  // 对话不需要很长的输出：限制 max_tokens 以控制费用，通过 params 覆盖默认值
  const params = { ...aiParams(cfg), maxTokens: 500 }
  let lastErr
  for (let attempt = 0; attempt < 2; attempt++) {
    try {
      const r = await requestOnce({ cfg, messages, signal, onDelta, params })
      const usage = normalizeUsage(r.usage, r.text, messages.map((m) => m.content).join('\n'))
      return { text: r.text, usage }
    } catch (e) {
      lastErr = e
      if (signal?.aborted || e?.name === 'AbortError') throw abortError()
      if (e?.partial) throw e
      const status = e?.status
      const retryable = e?.code === 'TIMEOUT' || e?.code === 'NETWORK' || status === 429 || [500, 502, 503, 504].includes(status)
      if (!retryable || attempt === 1) throw e
      await sleep(600, signal)
    }
  }
  throw lastErr
}
