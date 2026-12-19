// AI 助记：支持两种模式
// 1) local  —— 内置离线引擎（词形拆分 + 同根词 + 形近词 + 例句），不联网、零配置
// 2) openai —— OpenAI 兼容协议（OpenAI / DeepSeek / Kimi / 硅基流动 / Ollama 本地模型 / LM Studio 等）
import { getWordIndex, getExamples } from './data.js'
import { AI_DEFAULT } from './store.js'

export const AI_PRESETS = [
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

/* ======================= 离线规则引擎 ======================= */

const PREFIXES = [
  ['inter', '在…之间/相互'], ['trans', '跨越/转移'], ['super', '超过/在上'], ['under', '在…下/不足'],
  ['over', '过度/在上'], ['micro', '微小'], ['multi', '多'], ['semi', '半'], ['anti', '反对'],
  ['auto', '自动/自己'], ['tele', '远'], ['mis', '错误'], ['pre', '预先'], ['pro', '向前/支持'],
  ['con', '共同/加强'], ['com', '共同/加强'], ['dis', '否定/分开'], ['un', '不/否定'], ['in', '不/向内'],
  ['im', '不/向内'], ['re', '再/回'], ['de', '向下/去除'], ['ex', '向外/前任'], ['sub', '在下/次级'],
  ['non', '非'], ['post', '后'], ['bi', '双'], ['co', '共同'], ['en', '使…'], ['em', '使…'],
  ['fore', '前'], ['uni', '单一'], ['mono', '单一'], ['poly', '多'], ['vice', '副'], ['out', '超出/向外'],
  ['up', '向上'], ['ab', '离开'], ['ad', '向'], ['be', '使…'], ['as', '向/加强'], ['se', '分开'],
]

const SUFFIXES = [
  ['ation', '名词后缀：动作/状态'], ['ition', '名词后缀：动作/状态'], ['ment', '名词后缀：行为/结果'],
  ['ness', '名词后缀：性质/状态'], ['ship', '名词后缀：身份/状态'], ['hood', '名词后缀：时期/状态'],
  ['ance', '名词后缀：性质/状态'], ['ence', '名词后缀：性质/状态'], ['able', '形容词后缀：可…的'],
  ['ible', '形容词后缀：可…的'], ['tion', '名词后缀：动作/状态'], ['sion', '名词后缀：动作/状态'],
  ['ical', '形容词后缀：…的'], ['ful', '形容词后缀：充满…的'], ['less', '形容词后缀：没有…的'],
  ['ous', '形容词后缀：有…性质的'], ['ive', '形容词后缀：有…倾向的'], ['ity', '名词后缀：性质'],
  ['ist', '名词后缀：人'], ['ism', '名词后缀：主义/学说'], ['ize', '动词后缀：使…'], ['ise', '动词后缀：使…'],
  ['ify', '动词后缀：使…'], ['ate', '动词/形容词后缀'], ['ary', '形容词/名词后缀'], ['ory', '形容词/名词后缀'],
  ['ing', '动名词/现在分词'], ['ed', '过去式/过去分词'], ['ly', '副词后缀'], ['er', '名词后缀：人/物；比较级'],
  ['or', '名词后缀：人/物'], ['ant', '形容词/名词后缀'], ['ent', '形容词/名词后缀'], ['ward', '方向'],
  ['al', '形容词后缀：…的'], ['ic', '形容词后缀：…的'], ['y', '形容词后缀：…的'],
].sort((a, b) => b[0].length - a[0].length)

const ROOTS = {
  soci: '同伴/联合', spect: '看', spec: '看', port: '搬运', dict: '说', duc: '引导', duct: '引导',
  struct: '建造', scrib: '写', script: '写', cred: '相信', mit: '送', miss: '送', vis: '看', vid: '看',
  aud: '听', bio: '生命', geo: '地', graph: '写/画', log: '言语/学科', meter: '测量', phon: '声音',
  photo: '光', therm: '热', hydr: '水', chron: '时间', cycl: '圆/环', fact: '做', form: '形状',
  gener: '产生', grad: '步/级', gress: '走', jur: '法律', lect: '选择/读', leg: '法律/读', loc: '地方',
  man: '手', mar: '海', mob: '移动', mot: '移动', nat: '出生', nom: '名字/规则', nov: '新', oper: '工作',
  opt: '选择', part: '部分', path: '感觉/疾病', ped: '脚', pel: '推', pend: '挂/称', pos: '放',
  press: '压', prim: '第一', rupt: '破', sci: '知道', sect: '切', sens: '感觉', sequ: '跟随',
  serv: '服务', simil: '相似', sist: '站立', sol: '独自/太阳', spir: '呼吸', sta: '站立', tain: '持',
  ten: '持', termin: '界限', tract: '拉', vert: '转', voc: '叫', volv: '卷', cess: '走', ceed: '走',
  cept: '拿', ceiv: '拿', clud: '关闭', cur: '跑', fer: '带', fin: '结束', flu: '流', fract: '破',
  grat: '感谢', ject: '投', junct: '连接', min: '小', mut: '改变', popul: '人民', rect: '直',
  sign: '记号', tend: '伸展', urb: '城市', ven: '来', ver: '真实', viv: '活', cord: '心', corp: '身体',
  anim: '生命/精神', ann: '年', aqua: '水', art: '技艺', cid: '切/落下', cap: '拿/头', manu: '手',
  medic: '医', memor: '记忆', norm: '标准', numer: '数字', ord: '顺序', polit: '城市/政治', simil: '相似',
  solv: '松开', temp: '时间', terr: '土地', uni: '一', val: '价值', vari: '变化', vol: '意愿',
}

function isVowel(c) {
  return 'aeiouy'.includes(c)
}

// 简化音节分块：按"元音群 + 后续辅音"切分，仅用于辅助拼读
function syllables(word) {
  const w = word.toLowerCase()
  const out = []
  let cur = ''
  for (let i = 0; i < w.length; i++) {
    cur += w[i]
    const next = w[i + 1]
    const next2 = w[i + 2]
    if (isVowel(w[i]) && next && !isVowel(next) && next2 && isVowel(next2)) {
      if (next === next2 && i + 2 < w.length) { cur += next; i++ }
      out.push(cur)
      cur = ''
    }
  }
  if (cur) out.push(cur)
  return out.length ? out : [w]
}

function splitWord(word) {
  let rest = word
  let prefix = null
  let suffix = null
  for (const [p, m] of PREFIXES) {
    if (rest.startsWith(p) && rest.length - p.length >= 4) {
      prefix = { text: p, meaning: m }
      rest = rest.slice(p.length)
      break
    }
  }
  for (const [s, m] of SUFFIXES) {
    if (rest.endsWith(s) && rest.length - s.length >= 3) {
      suffix = { text: s, meaning: m }
      rest = rest.slice(0, -s.length)
      break
    }
  }
  const candidates = [rest, rest.endsWith('e') ? rest.slice(0, -1) : null, rest.endsWith('i') ? rest.slice(0, -1) + 'y' : null]
    .filter((x) => x && x.length >= 3)
  let rootKey = null
  for (const c of candidates) {
    if (ROOTS[c]) { rootKey = c; break }
  }
  if (!rootKey) {
    for (const [r, m] of Object.entries(ROOTS)) {
      if (r.length >= 4 && rest.includes(r)) { rootKey = r; break }
    }
  }
  if (!prefix && !suffix && !rootKey) return []
  // 合并为一行显示
  const seq = []
  if (prefix) seq.push(`${prefix.text}-（${prefix.meaning}）`)
  if (rootKey) {
    const idx = rest.indexOf(rootKey)
    const before = rest.slice(0, idx)
    const after = rest.slice(idx + rootKey.length)
    seq.push(`${before}${rootKey}（${ROOTS[rootKey]}）${after}`)
  } else if (rest) seq.push(rest)
  if (suffix) seq.push(`-${suffix.text}（${suffix.meaning}）`)
  return seq
}

function stemCandidates(word) {
  const w = word.toLowerCase()
  const bases = new Set([w])
  const stripSuffixes = ['ation', 'ition', 'tion', 'sion', 'ment', 'ness', 'ity', 'ance', 'ence', 'able', 'ible',
    'ical', 'ful', 'less', 'ous', 'ive', 'ary', 'ory', 'ist', 'ism', 'ize', 'ise', 'ify', 'ate', 'ing', 'ed', 'ly', 'er', 'or', 'al', 'ic', 'y']
  for (const s of stripSuffixes) {
    if (w.length - s.length >= 4 && w.endsWith(s)) bases.add(w.slice(0, -s.length))
  }
  for (const b of [...bases]) {
    if (b.length >= 5 && b.endsWith('e')) bases.add(b.slice(0, -1))
    if (b.length >= 5 && b.endsWith('i')) bases.add(b.slice(0, -1) + 'y')
  }
  for (const b of [...bases]) {
    for (const [p] of PREFIXES) {
      if (b.startsWith(p) && b.length - p.length >= 4) bases.add(b.slice(p.length))
    }
  }
  return [...bases].filter((b) => b.length >= 4)
}

function relatedWords(word) {
  const index = getWordIndex()
  const lower = word.w.toLowerCase()
  const stems = stemCandidates(lower).sort((a, b) => b.length - a.length)
  const found = new Map()
  for (const stem of stems) {
    for (const [k, w] of index) {
      if (k === lower || found.has(k) || !k.startsWith(stem)) continue
      if (k.length - stem.length > 8) continue
      found.set(k, { stemLen: stem.length, diff: k.length - stem.length, w })
      if (found.size > 60) break
    }
  }
  return [...found.values()]
    .sort((a, b) => b.stemLen - a.stemLen || a.diff - b.diff)
    .slice(0, 6)
    .map((x) => x.w)
}

function editDistance(a, b, max) {
  if (Math.abs(a.length - b.length) > max) return max + 1
  const prev = Array.from({ length: b.length + 1 }, (_, i) => i)
  for (let i = 1; i <= a.length; i++) {
    let cur = [i]
    let rowMin = i
    for (let j = 1; j <= b.length; j++) {
      const cost = a[i - 1] === b[j - 1] ? 0 : 1
      const v = Math.min(prev[j] + 1, cur[j - 1] + 1, prev[j - 1] + cost)
      cur.push(v)
      if (v < rowMin) rowMin = v
    }
    if (rowMin > max) return max + 1
    prev.splice(0, prev.length, ...cur)
  }
  return prev[b.length]
}

function similarWords(word) {
  const lower = word.w.toLowerCase()
  const index = getWordIndex()
  const maxDist = lower.length <= 4 ? 1 : 2
  const res = []
  for (const [k, w] of index) {
    if (k === lower || k[0] !== lower[0]) continue
    if (Math.abs(k.length - lower.length) > 1) continue
    if (editDistance(k, lower, maxDist) <= maxDist) res.push(w)
  }
  res.sort((a, b) => Math.abs(a.w.length - lower.length) - Math.abs(b.w.length - lower.length))
  return res.slice(0, 4)
}

export function localMnemonic(word) {
  const lower = word.w.toLowerCase()
  const out = []
  const t = (word.t || []).slice(0, 2).join('；')
  out.push(`【核心释义】${t || '—'}`)

  const syl = syllables(lower)
  out.push(`【拼读分块】${syl.join(' · ')}（共 ${lower.length} 个字母，按块朗读更好记）`)

  const split = splitWord(lower)
  if (split.length > 0) {
    out.push(`【词形拆分·启发式】${split.join(' + ')}`)
  }

  const rel = relatedWords(word)
  if (rel.length > 0) {
    out.push(`【同根词联想】${rel.map((w) => `${w.w} ${(w.t?.[0] || '').replace(/^[a-z]+\.\s*/, '').slice(0, 10)}`).join(' · ')}`)
  }

  const sim = similarWords(word)
  if (sim.length > 0) {
    out.push(`【形近词辨析】${sim.map((w) => `${w.w}（${(w.t?.[0] || '').replace(/^[a-z]+\.\s*/, '').slice(0, 10)}）`).join(' · ')}`)
  }

  const ex = (word.exs && word.exs[0]) || getExamples(word.w)[0]
  if (ex) out.push(`【场景例句】${ex[0]}\n　　　　　 ${ex[1]}`)

  out.push('—— 由本地规则引擎根据词形与词库自动生成，仅作联想参考')
  return out.join('\n')
}

/* ======================= OpenAI 兼容协议 ======================= */

const SYSTEM_PROMPT = [
  '你是一名英语词汇记忆助手，用简体中文回答。',
  '用户会给出一个英语单词及其释义。请输出简洁的分点助记（总字数 200 字以内），包含：',
  '1. 词根词缀或联想记忆（要准确，不确定词源就不要编造，可用拼读分块/谐音联想代替）；',
  '2. 易混词或近义词辨析（1-2 组）；',
  '3. 一个简单好记的例句及中文翻译。',
  '不要输出 Markdown 标题和多余的客套话，直接分点回答。',
].join('\n')

function wordPrompt(word) {
  const t = (word.t || []).join('；')
  const ex = word.exs?.[0] ? `例句：${word.exs[0][0]}（${word.exs[0][1]}）` : ''
  return `请为下面的单词生成记忆助记：\n单词：${word.w}\n音标：/${word.ph || ''}/\n释义：${t}${ex ? '\n' + ex : ''}`
}

function httpError(status, bodyText) {
  let detail = ''
  try {
    const j = JSON.parse(bodyText)
    detail = j?.error?.message || j?.message || ''
  } catch { /* ignore */ }
  const map = {
    400: '请求参数有误', 401: 'API Key 无效或未授权', 403: '没有访问权限（Key 无效或模型不可用）',
    404: '接口地址或模型名不正确', 429: '请求过于频繁或额度不足', 500: 'AI 服务内部错误',
    502: 'AI 服务网关错误', 503: 'AI 服务暂不可用',
  }
  return new Error(`${map[status] || `请求失败（HTTP ${status}）`}${detail ? `：${String(detail).slice(0, 160)}` : ''}`)
}

function chatUrl(endpoint) {
  const base = String(endpoint || '').trim().replace(/\/+$/, '')
  return base.endsWith('/chat/completions') ? base : `${base}/chat/completions`
}

// 统一入口：返回完整文本；流式增量通过 onDelta(delta, full) 回调
export async function askAI({ word, config, signal, onDelta }) {
  const cfg = { ...AI_DEFAULT, ...(config || {}) }
  if (cfg.provider === 'local') {
    const text = localMnemonic(word)
    onDelta?.(text, text)
    return text
  }
  if (cfg.provider !== 'openai') throw new Error('AI 未启用')

  const status = getAIStatus(cfg)
  if (!status.ok) throw new Error(status.error)

  const headers = { 'Content-Type': 'application/json' }
  if (cfg.apiKey) headers.Authorization = `Bearer ${cfg.apiKey.trim()}`

  let res
  try {
    res = await fetch(chatUrl(cfg.endpoint), {
      method: 'POST',
      headers,
      signal,
      body: JSON.stringify({
        model: cfg.model.trim(),
        messages: [
          { role: 'system', content: SYSTEM_PROMPT },
          { role: 'user', content: wordPrompt(word) },
        ],
        temperature: 0.6,
        max_tokens: 500,
        stream: true,
      }),
    })
  } catch (e) {
    if (e?.name === 'AbortError') throw e
    throw new Error('无法连接 AI 服务：请检查接口地址、网络，以及服务是否允许跨域（Ollama 需设置 OLLAMA_ORIGINS=*）')
  }

  if (!res.ok) {
    let body = ''
    try { body = await res.text() } catch { /* ignore */ }
    throw httpError(res.status, body)
  }

  const ct = (res.headers.get('content-type') || '').toLowerCase()
  if (ct.includes('text/event-stream') && res.body) {
    const reader = res.body.getReader()
    const dec = new TextDecoder()
    let buf = ''
    let full = ''
    while (true) {
      const { value, done } = await reader.read()
      if (done) break
      buf += dec.decode(value, { stream: true })
      let idx
      while ((idx = buf.indexOf('\n')) >= 0) {
        const line = buf.slice(0, idx).trim()
        buf = buf.slice(idx + 1)
        if (!line.startsWith('data:')) continue
        const data = line.slice(5).trim()
        if (!data || data === '[DONE]') continue
        try {
          const j = JSON.parse(data)
          const delta = j.choices?.[0]?.delta?.content ?? j.choices?.[0]?.message?.content ?? ''
          if (delta) {
            full += delta
            onDelta?.(delta, full)
          }
        } catch { /* 忽略非 JSON 行，如心跳 */ }
      }
    }
    if (!full) throw new Error('AI 服务返回了空内容，请检查模型名称是否正确')
    return full
  }

  // 部分服务忽略 stream 参数，直接返回 JSON
  const j = await res.json()
  const text = j?.choices?.[0]?.message?.content ?? j?.choices?.[0]?.text ?? ''
  if (!text) throw new Error('AI 服务返回了空内容，请检查模型名称是否正确')
  onDelta?.(text, text)
  return text
}
