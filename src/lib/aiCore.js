// AI 助记的纯函数核心：词根词缀规则、本地离线引擎、提示词、结构化解析、SSE/用量处理
// 不依赖浏览器或词库 JSON，可在 Node 中直接做单元测试（见 tests/unit/ai.test.mjs）
import { tokens, wordForms, wordKey } from './reading.js'

export const ENGINE_VERSION = 2

// 助记风格（默认 root；settings.ai.style 持久化）
export const AI_STYLES = [
  { key: 'root', label: '词根词缀', short: '词根', desc: '拆词根词缀 + 同根词' },
  { key: 'sound', label: '谐音联想', short: '谐音', desc: '音节分块 + 谐音/节奏联想' },
  { key: 'story', label: '场景故事', short: '故事', desc: '小场景串起词义与用法' },
  { key: 'confuse', label: '易混辨析', short: '辨析', desc: '形近/近义词对比 + 口诀' },
  { key: 'sentences', label: '多场景例句', short: '例句', desc: '3 个不同场景例句' },
]

export function styleInfo(style) {
  return AI_STYLES.find((s) => s.key === style) || AI_STYLES[0]
}

/* ======================= 词根词缀规则表 ======================= */

const PREFIXES = [
  ['inter', '在…之间/相互'], ['trans', '跨越/转移'], ['super', '超过/在上'], ['under', '在…下/不足'],
  ['over', '过度/在上'], ['micro', '微小'], ['multi', '多'], ['semi', '半'], ['anti', '反对'],
  ['auto', '自动/自己'], ['tele', '远'], ['mis', '错误'], ['pre', '预先'], ['pro', '向前/支持'],
  ['con', '共同/加强'], ['com', '共同/加强'], ['dis', '否定/分开'], ['un', '不/否定'], ['in', '不/向内'],
  ['im', '不/向内'], ['re', '再/回'], ['de', '向下/去除'], ['ex', '向外/前任'], ['sub', '在下/次级'],
  ['non', '非'], ['post', '后'], ['bi', '双'], ['co', '共同'], ['en', '使…'], ['em', '使…'],
  ['fore', '前'], ['uni', '单一'], ['mono', '单一'], ['poly', '多'], ['vice', '副'], ['out', '超出/向外'],
  ['up', '向上'], ['ab', '离开'], ['ad', '向'], ['be', '使…'], ['as', '向/加强'], ['se', '分开'],
  ['circum', '环绕'], ['contra', '相反'], ['counter', '反对/相反'], ['extra', '超出/额外'],
  ['hyper', '过度/超'], ['hypo', '在下/次'], ['infra', '在下/基础'], ['intra', '在内'],
  ['meta', '超越/变化'], ['para', '旁边/辅助'], ['per', '贯穿/完全'], ['peri', '周围'],
  ['sym', '共同'], ['syn', '共同'], ['ultra', '极端/超'], ['mal', '坏/不良'], ['bene', '好/善'],
].sort((a, b) => b[0].length - a[0].length)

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
  soci: '同伴/联合', spect: '看', spec: '看', spic: '看', port: '搬运', dict: '说', duc: '引导', duct: '引导',
  struct: '建造', scrib: '写', script: '写', cred: '相信', mit: '送', miss: '送', vis: '看', vid: '看',
  aud: '听', bio: '生命', geo: '地', graph: '写/画', log: '言语/学科', meter: '测量', phon: '声音',
  photo: '光', therm: '热', hydr: '水', chron: '时间', cycl: '圆/环', fact: '做', fect: '做', form: '形状',
  gener: '产生', gen: '出生/产生', grad: '步/级', gress: '走', jur: '法律', jud: '判断', lect: '选择/读',
  leg: '法律/读', loc: '地方', man: '手', mar: '海', mob: '移动', mot: '移动', mov: '移动', nat: '出生',
  nom: '名字/规则', nym: '名字', nov: '新', oper: '工作', opt: '选择', part: '部分', path: '感觉/疾病',
  ped: '脚', pod: '脚', pel: '推', puls: '推', pend: '挂/称', pens: '挂/称', pos: '放', pon: '放',
  press: '压', prim: '第一', prot: '第一', rupt: '破', sci: '知道', sect: '切', seg: '切', sens: '感觉',
  sent: '感觉', sequ: '跟随', secut: '跟随', serv: '服务', simil: '相似', simul: '相似', sist: '站立',
  sta: '站立', stat: '站立', stit: '站立', sol: '独自/太阳', spir: '呼吸', tain: '持', ten: '持', tin: '持',
  termin: '界限', tract: '拉', vert: '转', vers: '转', voc: '叫', vok: '叫', volv: '卷', volut: '卷',
  cess: '走', ceed: '走', ced: '走', cept: '拿', capt: '拿', ceiv: '拿', clud: '关闭', clus: '关闭',
  cur: '跑', curr: '跑', curs: '跑', fer: '带', fin: '结束', flu: '流', fract: '破', frag: '破',
  grat: '感谢', ject: '投', junct: '连接', min: '小', mut: '改变', popul: '人民', rect: '直',
  sign: '记号', tend: '伸展', tens: '伸展', tent: '伸展', urb: '城市', ven: '来', vent: '来',
  ver: '真实', veri: '真实', viv: '活', vit: '活', cord: '心', corp: '身体', anim: '生命/精神',
  ann: '年', aqua: '水', art: '技艺', cid: '切/落下', cide: '切/杀', cap: '拿/头', manu: '手',
  medic: '医', memor: '记忆', norm: '标准', numer: '数字', ord: '顺序', polit: '城市/政治',
  solv: '松开', solut: '松开', temp: '时间', tempor: '时间', terr: '土地', uni: '一', val: '价值',
  vari: '变化', vol: '意愿', volunt: '意愿', brev: '短', carn: '肉', centr: '中心', cert: '确定',
  circ: '圆', civ: '公民', clar: '清楚', clin: '倾斜', cogn: '知道', commun: '共同', crat: '统治',
  cracy: '统治', curat: '关心', dem: '人民', dent: '牙', derm: '皮肤', domin: '支配', don: '给予',
  dorm: '睡', dur: '持久', equ: '相等', fid: '信任', firm: '坚定', flect: '弯曲', flex: '弯曲',
  fund: '基础', found: '基础', gest: '带', grav: '重', hab: '拥有/居住', liber: '自由',
  liter: '文字', luc: '光', lum: '光', magn: '大', mand: '命令', medi: '中间', ment: '心智',
  merg: '沉浸', mers: '沉浸', migr: '迁移', mir: '惊奇', mon: '警告', mor: '死', morph: '形状',
  nav: '船', neg: '否定', pact: '紧', par: '准备/显现', pass: '忍受', pati: '忍受', pater: '父亲',
  patr: '父亲', plic: '折叠', ply: '折叠', pot: '能力', prehens: '抓', priv: '私人', prob: '证明',
  prov: '证明', psych: '心理', punct: '点', quer: '寻求/问', quir: '寻求/问', quis: '寻求/问',
  rad: '根/刮', ras: '刮', reg: '统治/直', sacr: '神圣', sanct: '神圣', sal: '盐', sid: '坐',
  sed: '坐', son: '声音', soph: '智慧', sper: '希望', strict: '拉紧', string: '拉紧', suas: '劝',
  sumpt: '拿', tact: '接触', tang: '接触', test: '证明', text: '编织', tort: '扭曲', trib: '给予',
  trus: '推', turb: '扰乱', vac: '空', vad: '走', vas: '走', verb: '词', vest: '衣服', vict: '征服',
  vinc: '征服', vor: '吃',
}

// 常见易混词对（本地引擎直接给出区分提示，不依赖模型）
const CONFUSABLE_PAIRS = [
  ['affect', 'effect', 'affect 多作动词“影响”；effect 多作名词“效果、影响”'],
  ['adapt', 'adopt', 'adapt 适应/改编；adopt 采用/收养'],
  ['advice', 'advise', 'advice 是名词“建议”；advise 是动词“建议”'],
  ['accept', 'except', 'accept 接受；except 除…之外'],
  ['access', 'excess', 'access 进入/使用权；excess 过量/超过'],
  ['altar', 'alter', 'altar 是名词“祭坛”；alter 是动词“改变”'],
  ['breath', 'breathe', 'breath 是名词“呼吸”；breathe 是动词“呼吸”'],
  ['cite', 'site', 'cite 引用；site 地点/网站'],
  ['complement', 'compliment', 'complement 补充/补足；compliment 赞美'],
  ['conscious', 'conscience', 'conscious 有意识的；conscience 良心'],
  ['desert', 'dessert', 'desert 沙漠/抛弃；dessert 甜点（多一个 s 更甜）'],
  ['expect', 'except', 'expect 期待；except 除…之外'],
  ['loose', 'lose', 'loose 松的（形容词）；lose 丢失（动词）'],
  ['quiet', 'quite', 'quiet 安静的；quite 相当/十分'],
  ['than', 'then', 'than 用于比较；then 然后/那时'],
  ['principal', 'principle', 'principal 主要的/校长；principle 原则'],
  ['personal', 'personnel', 'personal 个人的；personnel 人员/人事'],
  ['stationary', 'stationery', 'stationary 静止的；stationery 文具'],
  ['later', 'latter', 'later 后来；latter 后者'],
  ['weather', 'whether', 'weather 天气；whether 是否'],
  ['lay', 'lie', 'lay 放置（及物，过去式 laid）；lie 躺/说谎（不及物）'],
  ['raise', 'rise', 'raise 举起/提高（及物）；rise 上升（不及物）'],
  ['borrow', 'lend', 'borrow 借入；lend 借出'],
  ['bring', 'take', 'bring 带来（朝说话人）；take 带走（远离说话人）'],
  ['sensible', 'sensitive', 'sensible 明智的；sensitive 敏感的'],
  ['economic', 'economical', 'economic 经济的；economical 节俭的/实惠的'],
  ['historic', 'historical', 'historic 有历史意义的；historical 历史相关的'],
  ['imaginary', 'imaginative', 'imaginary 虚构的；imaginative 富有想象力的'],
  ['respectful', 'respective', 'respectful 恭敬的；respective 各自的'],
  ['industrial', 'industrious', 'industrial 工业的；industrious 勤勉的'],
  ['familiar', 'similar', 'familiar 熟悉的（常搭 with）；similar 相似的（常搭 to）'],
  ['comprise', 'compose', 'comprise 包含/由…组成；compose 组成/创作'],
]

export const CONFUSABLES = {}
for (const [a, b, tip] of CONFUSABLE_PAIRS) {
  CONFUSABLES[a] = { with: b, tip }
  CONFUSABLES[b] = { with: a, tip }
}

function isVowel(c) {
  return 'aeiouy'.includes(c)
}

// 简化音节分块：按“元音群 + 后续辅音”切分，仅用于辅助拼读
export function syllables(word) {
  const w = String(word || '').toLowerCase()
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

// 拆词：返回 { seq, confidence }；confidence=high 表示命中词根，medium 仅命中词缀，low 为弱推测
export function splitWord(word) {
  let rest = String(word || '').toLowerCase()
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
    for (const r of Object.keys(ROOTS)) {
      if (r.length >= 4 && rest.includes(r)) { rootKey = r; break }
    }
  }
  if (!prefix && !suffix && !rootKey) return { seq: [], confidence: 'low' }
  const seq = []
  if (prefix) seq.push(`${prefix.text}-（${prefix.meaning}）`)
  if (rootKey) {
    const idx = rest.indexOf(rootKey)
    const before = rest.slice(0, idx)
    const after = rest.slice(idx + rootKey.length)
    seq.push(`${before}${rootKey}（${ROOTS[rootKey]}）${after}`)
  } else if (rest) seq.push(rest)
  if (suffix) seq.push(`-${suffix.text}（${suffix.meaning}）`)
  let confidence = 'low'
  if (rootKey) confidence = 'high'
  else if ((prefix && prefix.text.length >= 3) || (suffix && suffix.text.length >= 4)) confidence = 'medium'
  return { seq, confidence }
}

export function stemCandidates(word) {
  const w = String(word || '').toLowerCase()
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

export function editDistance(a, b, max) {
  if (Math.abs(a.length - b.length) > max) return max + 1
  const prev = Array.from({ length: b.length + 1 }, (_, i) => i)
  for (let i = 1; i <= a.length; i++) {
    const cur = [i]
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

// index: Map<小写单词, word对象>
export function relatedWords(word, index) {
  if (!index || !index.size) return []
  const lower = String(typeof word === 'string' ? word : word.w).toLowerCase()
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

export function similarWords(word, index) {
  if (!index || !index.size) return []
  const lower = String(typeof word === 'string' ? word : word.w).toLowerCase()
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

function exList(word, extra) {
  const out = []
  const seen = new Set()
  const push = (p) => {
    if (!Array.isArray(p) || !p[0]) return
    const k = String(p[0]).toLowerCase()
    if (seen.has(k)) return
    seen.add(k)
    out.push(p)
  }
  for (const p of word.exs || []) push(p)
  for (const p of extra || []) push(p)
  return out
}

function meaningShort(w) {
  return String(w?.t?.[0] || '').replace(/^[a-z]+\.\s*/i, '').slice(0, 12)
}

// 本地离线引擎：纯规则生成，不联网；按风格输出带【标签】的文本
export function localMnemonic(word, { style = 'root', index = null, extraExamples = [] } = {}) {
  const lower = String(word.w || '').toLowerCase()
  const t = (word.t || []).slice(0, 2).join('；')
  const ph = word.ph ? `音标 /${word.ph}/` : ''
  const syl = syllables(lower)
  const split = splitWord(lower)
  const rel = relatedWords(lower, index)
  const sim = similarWords(lower, index)
  const conf = CONFUSABLES[lower]
  const exs = exList(word, extraExamples)
  const secs = []
  const add = (title, body) => { if (body) secs.push(`【${title}】${body}`) }

  add('核心释义', t || '—')

  if (style === 'sound') {
    add('拼读分块', `${syl.join(' · ')}（共 ${lower.length} 个字母${ph ? '；' + ph : ''}）`)
    add('谐音联想（规则提示）', `按音节 ${syl.join(' / ')} 分块朗读，把每块读音与释义“${meaningShort(word) || '词义'}”连成一句自己的画面；规则引擎不会编造谐音，谐音请按自己的发音习惯补充`)
    add('形近词辨析', sim.length ? sim.map((w) => `${w.w}（${meaningShort(w)}）`).join(' · ') : '')
    if (conf) add('易混辨析', `${conf.tip}（对比 ${conf.with}）`)
    if (exs[0]) add('场景例句', `${exs[0][0]}\n　${exs[0][1]}`)
  } else if (style === 'story') {
    add('拼读分块', `${syl.join(' · ')}（共 ${lower.length} 个字母${ph ? '；' + ph : ''}）`)
    if (exs[0]) add('场景例句', `${exs[0][0]}\n　${exs[0][1]}`)
    add('联想串记（规则提示）', `把“${lower}”放进一个具体场景里：想象自己说出「${exs[0] ? exs[0][0] : lower}」的时刻；规则引擎不生成虚构故事，可切换到 OpenAI 兼容服务生成小故事`)
    if (conf) add('易混辨析', conf.tip)
  } else if (style === 'confuse') {
    if (conf) add('易混辨析', `${lower} ↔ ${conf.with}：${conf.tip}`)
    if (sim.length) add('形近词', sim.map((w) => `${w.w}（${meaningShort(w)}）`).join(' · '))
    if (rel.length) add('同根词', rel.map((w) => `${w.w}（${meaningShort(w)}）`).join(' · '))
    add('拼读分块', `${syl.join(' · ')}（共 ${lower.length} 个字母${ph ? '；' + ph : ''}）`)
    if (exs[0]) add('场景例句', `${exs[0][0]}\n　${exs[0][1]}`)
  } else if (style === 'sentences') {
    if (exs.length) add('场景例句', exs.slice(0, 3).map((p, i) => `${i + 1}) ${p[0]}\n　 ${p[1]}`).join('\n'))
    add('用法提示', `常见搭配可在词形变化与例句中体会：${(word.t || []).slice(1, 2).join('；') || t || '—'}`)
    add('拼读分块', `${syl.join(' · ')}${ph ? '；' + ph : ''}`)
  } else {
    // root（默认）
    add('拼读分块', `${syl.join(' · ')}（共 ${lower.length} 个字母${ph ? '；' + ph : ''}）`)
    if (split.seq.length) {
      const tag = split.confidence === 'high' ? '命中词根，较可靠' : split.confidence === 'medium' ? '规则推测' : '仅供参考，未必是真实词源'
      add('词形拆分', `${split.seq.join(' + ')}（${tag}）`)
    }
    if (rel.length) add('同根联想', rel.map((w) => `${w.w}（${meaningShort(w)}）`).join(' · '))
    if (conf) add('易混辨析', `${conf.tip}（对比 ${conf.with}）`)
    if (sim.length) add('形近词', sim.map((w) => `${w.w}（${meaningShort(w)}）`).join(' · '))
    if (exs[0]) add('场景例句', `${exs[0][0]}\n　${exs[0][1]}`)
  }

  secs.push('【说明】本地规则引擎根据词形与词库自动生成，不联网，仅作联想参考')
  return secs.join('\n')
}

/* ======================= 提示词 ======================= */

const STYLE_TAGS = {
  root: ['记忆方法', '同根联想', '易混辨析', '场景例句'],
  sound: ['拼读记忆', '谐音联想', '易混辨析', '场景例句'],
  story: ['场景故事', '关键词用法', '场景例句'],
  confuse: ['易混辨析', '辨析口诀', '场景例句'],
  sentences: ['场景例句', '用法提示'],
}

const STYLE_INSTRUCTIONS = {
  root: '侧重点：用词根词缀或构词法拆解帮助记忆；给出 1-3 个同根词；辨析 1-2 组形近/近义词；最后给 1 个例句及翻译。不确定词源时改用拼读分块或谐音联想，不要编造词源。',
  sound: '侧重点：按音节分块并标出重读；给出中文谐音或节奏联想（注明“谐音仅供联想”）；辨析 1 组易混词；最后给 1 个例句及翻译。',
  story: '侧重点：编一个 60 字以内的中文生活/职场小场景，把单词的拼写或读音自然嵌进去；给出常见搭配或句型；最后给 1 个例句及翻译。',
  confuse: '侧重点：挑出 2 组最容易混的形近/近义/同音词，用一句话说清区别；再给一句好记的辨析口诀；最后分别用本词和一个易混词各造 1 个英语例句（共 2 句，带翻译）。',
  sentences: '侧重点：给出 3 个不同场景（如生活、学习、职场）的英文例句，每个例句单独一行并接中文翻译，用 1) 2) 3) 编号；最后给出常见搭配或用法提示。',
}

export function buildMessages(word, style = 'root', customPrompt = '') {
  const st = styleInfo(style).key
  const tags = STYLE_TAGS[st] || STYLE_TAGS.root
  const t = (word.t || []).join('；')
  const ex = word.exs?.[0] ? `例句：${word.exs[0][0]}（${word.exs[0][1]}）` : ''
  const system = [
    '你是一名英语词汇记忆助手，用简体中文回答。',
    '用户会给出一个英语单词及其释义、音标，有时带例句。请输出简洁的分点助记，总字数 260 字以内。',
    `输出格式要求（严格遵守）：每个分点必须以【标签】开头并独占行首，标签固定使用：${tags.map((x) => `【${x}】`).join('')}，每个标签只出现一次，正文紧跟在标签后。`,
    '不要输出 Markdown 标题、加粗符号（**）或多余的客套话。',
    STYLE_INSTRUCTIONS[st] || STYLE_INSTRUCTIONS.root,
    customPrompt ? `用户附加要求（在不违反以上格式的前提下优先满足）：${String(customPrompt).slice(0, 300)}` : '',
  ].filter(Boolean).join('\n')
  const user = `请为下面的单词生成记忆助记：\n单词：${word.w}\n音标：/${word.ph || ''}/\n释义：${t}${ex ? '\n' + ex : ''}`
  return [
    { role: 'system', content: system },
    { role: 'user', content: user },
  ]
}

export function buildDistractorMessages(word) {
  const t = (word.t || []).slice(0, 2).join('；')
  return [
    {
      role: 'system',
      content: '你是英语词汇练习出题助手。给定一个英语单词及正确释义，请生成 3 个“看起来合理但实际错误”的中文释义干扰项，要求：与正确释义词性相同或相近、长度相近、意思不能与正确释义等价或包含关系、不能重复。只输出 3 行，每行一个中文释义，不要编号、不要解释。',
    },
    { role: 'user', content: `单词：${word.w}\n正确释义：${t}` },
  ]
}

export function buildStoryMessages(words) {
  const list = words.map((w) => `${w.w}（${(w.t || [])[0] || ''}）`).join('；')
  return [
    {
      role: 'system',
      content: '你是英语词汇记忆助手。请用用户给出的目标单词编一段 80-120 词的英文小故事或对话，尽量自然、贴近考试与生活场景。要求：所有目标单词必须原样出现并用 **目标词** 标出；故事后另起一行写“中文大意：”并用简体中文概括（100 字以内）。不要输出标题和客套话。',
    },
    { role: 'user', content: `目标单词：${list}` },
  ]
}

export function buildDiagnosisMessages(summaryText) {
  return [
    {
      role: 'system',
      content: '你是英语学习规划助手。根据用户主动提交的学习统计（仅汇总数据与少量难词），用简体中文给出 3-5 条具体、可执行的改进建议，再给一份未来 7 天的简要学习安排。总字数 300 字以内，分点输出，不要编造未提供的数据，不要输出 Markdown 标题。',
    },
    { role: 'user', content: summaryText },
  ]
}

/* ======================= 输出清理 / 结构化解析 ======================= */

export function cleanText(t) {
  return String(t || '')
    .replace(/\*\*/g, '')
    .replace(/^#{1,6}\s*/gm, '')
    .replace(/`/g, '')
    .trim()
}

// 把带【标签】的助记文本解析为分段；无标签时退回单个段落
export function parseMnemonic(text) {
  const src = cleanText(text)
  if (!src) return []
  const lines = src.split(/\r?\n/)
  const sections = []
  let cur = null
  const tagRe = /^\s*【([^】]{1,16})】\s*(.*)$/
  for (const raw of lines) {
    const line = raw.replace(/\s+$/, '')
    const m = line.match(tagRe)
    if (m) {
      cur = { title: m[1].trim(), body: m[2] ? [m[2].trim()] : [] }
      sections.push(cur)
    } else if (cur) {
      if (line.trim()) cur.body.push(line.trim())
    } else if (line.trim()) {
      cur = { title: '', body: [line.trim()] }
      sections.push(cur)
    }
  }
  let out = sections.map((s) => ({ title: s.title, body: s.body.join('\n') })).filter((s) => s.title || s.body)
  // 模型偶尔不写【标签】而用 1. 2. 3. 分点：按编号拆成分段
  if (out.length <= 1 && /^\s*\d+[.、)]\s+/m.test(src)) {
    const parts = []
    let acc = null
    for (const line of lines) {
      const m = line.match(/^\s*(\d+)[.、)]\s*(.*)$/)
      if (m) {
        acc = { title: `要点 ${m[1]}`, body: m[2] ? [m[2].trim()] : [] }
        parts.push(acc)
      } else if (acc && line.trim()) {
        acc.body.push(line.trim())
      }
    }
    if (parts.length > 0) out = parts.map((p) => ({ title: p.title, body: p.body.join('\n') }))
  }
  return out
}

// 兼容 OpenAI 流式增量 content 为字符串或数组（多模态/新格式）
export function normalizeContent(c) {
  if (typeof c === 'string') return c
  if (Array.isArray(c)) {
    return c.map((p) => (typeof p === 'string' ? p : (p?.text || p?.content || ''))).join('')
  }
  if (c && typeof c === 'object') return c.text || c.content || ''
  return ''
}

// 解析干扰项文本：去掉编号/引号/空行，最多 3 条
export function parseDistractorText(text) {
  const out = []
  for (const raw of String(text || '').split(/\r?\n/)) {
    let line = raw.trim().replace(/^[-*•]\s*/, '').replace(/^\d+[.、)]\s*/, '').replace(/^["“”'‘’「」『』]+|["“”'‘’「」『』]+$/g, '').trim()
    if (!line) continue
    if (line.includes('、') && !line.includes('；')) {
      // 模型偶尔把 3 个干扰项写在同一行，用顿号/分号拆开
      const parts = line.split(/[、；;]/).map((s) => s.trim()).filter(Boolean)
      if (parts.length >= 2) { for (const p of parts) out.push(p); continue }
    }
    out.push(line)
    if (out.length >= 3) break
  }
  return out.slice(0, 3)
}

// 估算 token 数（无服务端 usage 时使用）：中文约 1 字 1 token，英文约 4 字符 1 token
export function estimateTokens(text) {
  const s = String(text || '')
  const cjk = (s.match(/[\u4e00-\u9fff]/g) || []).length
  const other = s.length - cjk
  return Math.max(1, Math.round(cjk + other / 4))
}

export function normalizeUsage(raw, text, promptText = '') {
  if (raw && typeof raw === 'object') {
    const p = Number(raw.prompt_tokens) || 0
    const c = Number(raw.completion_tokens) || 0
    const t = Number(raw.total_tokens) || p + c
    if (t > 0) return { prompt: p, completion: c, total: t, estimated: false }
  }
  const completion = estimateTokens(text)
  const prompt = promptText ? estimateTokens(promptText) : 0
  return { prompt, completion, total: completion + prompt, estimated: true }
}

// 增量解析 SSE 文本缓冲：返回完整行与剩余半行，便于单元测试
export function splitSseLines(buffer) {
  const lines = []
  let rest = String(buffer || '')
  let idx
  while ((idx = rest.indexOf('\n')) >= 0) {
    lines.push(rest.slice(0, idx).replace(/\r$/, ''))
    rest = rest.slice(idx + 1)
  }
  return { lines, rest }
}

// 解析单条 data: 负载；返回 { delta, content, usage, reasoning } 或 null
export function parseSseLine(line) {
  const s = String(line || '').trim()
  if (!s.startsWith('data:')) return null
  const data = s.slice(5).trim()
  if (!data || data === '[DONE]') return { done: true }
  try {
    const j = JSON.parse(data)
    const choice = j.choices?.[0]
    const delta = normalizeContent(choice?.delta?.content)
    const content = normalizeContent(choice?.message?.content) || normalizeContent(choice?.text)
    const reasoning = normalizeContent(choice?.delta?.reasoning_content || choice?.delta?.reasoning)
    return { delta, content, reasoning, usage: j.usage || null, done: false }
  } catch {
    return { invalid: true }
  }
}

// 稳定短哈希（用于缓存键包含自定义提示词）
export function shortHash(str) {
  let h = 5381
  const s = String(str || '')
  for (let i = 0; i < s.length; i++) h = ((h << 5) + h + s.charCodeAt(i)) >>> 0
  return h.toString(36)
}


/* ======================= 阅读：逐句讲解 ======================= */

// 句子空白归一（用于提示词、缓存键、展示）
export function normalizeSentence(s) {
  return String(s || '').replace(/\s+/g, ' ').trim()
}

// 逐句讲解提示词：固定【直译】【结构】【词汇】【点拨】四段，便于结构化渲染与流式增量解析
export function buildExplainMessages(payload = {}) {
  const { sentence = '', prev = '', next = '', title = '', titleZh = '', author = '' } = payload
  const system = [
    '你是一名英语阅读精讲助手，用简体中文逐句讲解英文原文。',
    '用户会给出篇目、上一句、本句、下一句。请只讲解「本句」，结合上下文判断指代与语气。',
    '输出格式要求（严格遵守）：每个分点必须以【标签】开头并独占行首，标签固定使用：【直译】【结构】【词汇】【点拨】，每个标签只出现一次，正文紧跟在标签后。',
    '【直译】给本句自然准确的中文翻译；【结构】用一两句话讲清主干、从句、非谓语或特殊句式；【词汇】挑 1-3 个关键词或短语，写成“词/短语 = 含义”；【点拨】给一句理解要点或仿写提示。总字数 260 字以内。',
    '不要输出 Markdown 标题、加粗符号（**）或客套话；不确定的地方直说，不要编造。',
  ].join('\n')
  const name = titleZh && title ? `《${titleZh}》（${title}）` : (titleZh || title || '')
  const user = [
    `篇目：${name}${author ? ` · ${author}` : ''}`,
    `上一句：${prev ? normalizeSentence(prev) : '（无）'}`,
    `本句：${normalizeSentence(sentence)}`,
    `下一句：${next ? normalizeSentence(next) : '（无）'}`,
    '请讲解「本句」。',
  ].join('\n')
  return [
    { role: 'system', content: system },
    { role: 'user', content: user },
  ]
}

// 把讲解文本解析为分段（复用【标签】解析；纯文本时归为「讲解」）
export function parseExplainText(text) {
  const sections = parseMnemonic(text)
  if (!sections.length) return []
  return sections.map((s) => ({ title: s.title || '讲解', body: s.body || '' }))
}

// 本地离线讲解（降级模式）：按词典列出重点词 + 规则化句式提示，不联网、不调用模型
const EXPLAIN_SKIP = new Set((
  'this that these those have has had been being were was are with from they them their there here what when where which while would could should about after before because through during without between another other every still just only also very much many some more most such even ever never always often shall must might ought into onto upon over under again then than himself herself itself myself yourself themselves ourselves ' +
  'the and for but not all any can may did does too her his its she him you your our out off who whom whose why how now yet nor per via'
).split(/\s+/))

export function localExplainText(sentence, lookup) {
  const s = normalizeSentence(sentence)
  const toks = tokens(s)
  const seen = new Set()
  const items = []
  for (const t of toks) {
    if (t.length < 3) continue
    const k = wordKey(t)
    if (seen.has(k) || EXPLAIN_SKIP.has(k)) continue
    seen.add(k)
    let hit = null
    // 优先查词形还原后的原形，再退回表面形式（避免 saw 被释为“锯子”）
    const forms = wordForms(t)
    for (const f of [...forms.slice(1), ...forms.slice(0, 1)]) {
      const e = typeof lookup === 'function' ? lookup(f) : null
      if (e) { hit = e; break }
    }
    if (!hit) continue
    const word = hit.w || k
    const ph = hit.ph ? ` /${hit.ph}/` : ''
    const t0 = Array.isArray(hit.t) ? hit.t[0] : (hit.t || '')
    items.push(`${word}${ph}：${String(t0).split(/[；;]/)[0]}`)
    if (items.length >= 6) break
  }
  const lower = s.toLowerCase()
  const hints = []
  if (toks.length >= 22) hints.push('句子较长：先找出主语和谓语，再把从句、插入语单独拎出来。')
  if (/(^|[\s,;])(which|that|who|whom|whose)\b/.test(lower)) hints.push('含关系（定语）从句：留意 which/that/who 指代前面的哪个词。')
  if (/^(if|when|while|although|though|because|since|unless|whether)\b/.test(lower)) hints.push('句首是从属连词引导的状语从句，主句在后面。')
  if (/\b(be|is|are|was|were|been|being)\s+\w+(ed|en)\b/.test(lower)) hints.push('含被动语态（be + 过去分词）。')
  if (/[—–]/.test(s)) hints.push('破折号后面是对前面的补充说明或语气转折。')
  if (/\b(not|never|nothing|nobody|hardly|scarcely)\b/.test(lower)) hints.push('含否定词：注意否定的范围和语气。')
  if (!hints.length) hints.push('按“主语—谓语—宾语/表语”的顺序读，留意时态和固定搭配。')
  return [
    '【重点词汇】',
    items.length ? items.join('\n') : '本句没有需要特别标注的词汇。',
    '【句式提示】',
    ...hints.slice(0, 2).map((h, i) => `${i + 1}. ${h}`),
    '【说明】',
    '当前为本地离线引擎，仅提供词汇与句式提示；在「设置 → AI 服务」配置 OpenAI 兼容服务后，可获得逐句参考译文与语法精讲。',
  ].join('\n')
}
