// 阅读模块纯函数：分词、指标计算、难度估算、生词率与筛选（不依赖 React / 浏览器，可 Node 直接单测）

export const WORD_RE = /[A-Za-z]+(?:['’\-][A-Za-z]+)*/g

// 封闭类功能词（冠词、代词、介词、连词、助动词、常用副词等）及其常见变形。
// 这些词几乎所有学习者都认识，但部分大纲词库只收原形/不收功能词，故在「覆盖率 / 生词率」中恒视为已知。
const FUNCTION_WORDS = new Set((
  'a an the ' +
  'i me my mine myself you your yours yourself yourselves he him his himself she her hers herself ' +
  'it its itself we us our ours ourselves they them their theirs themselves one oneself ' +
  'who whom whose which what that this these those all both each every either neither some any no none ' +
  'many much more most few fewer fewest little less least other another others such ' +
  'be am is are was were been being ' +
  'have has had having do does did done doing ' +
  'can could will would shall should may might must ought cannot ' +
  'of in on at to for with by from as into onto upon about above below under over between among ' +
  'through during before after against without within across behind beside besides beyond near off out up down ' +
  'around along until till since than like inside outside toward towards per via ' +
  'and or but nor so yet if because although though while whereas unless whether when where why how ' +
  'not yes too very just only also even still already ever never always often sometimes again here there now then once ' +
  'twice well almost enough perhaps maybe indeed however therefore thus instead anyway somewhat rather quite ' +
  'something anything nothing everything someone anyone everyone nobody somebody anybody everybody ' +
  'first second third last next same own every'
).split(/\s+/).filter(Boolean))

// 常见不规则词形 → 原形（动词、名词复数、比较级）
const IRREGULAR = {
  // be / have / do / say
  was: 'be', were: 'be', been: 'be', being: 'be', am: 'be', is: 'be', are: 'be',
  has: 'have', had: 'have', having: 'have',
  does: 'do', did: 'do', done: 'do', doing: 'do',
  said: 'say', says: 'say',
  // 常见不规则动词过去式 / 过去分词
  made: 'make', went: 'go', gone: 'go', took: 'take', taken: 'take', came: 'come',
  saw: 'see', seen: 'see', knew: 'know', known: 'know', thought: 'think',
  found: 'find', gave: 'give', given: 'give', told: 'tell', felt: 'feel',
  left: 'leave', kept: 'keep', stood: 'stand', brought: 'bring', began: 'begin', begun: 'begin',
  wrote: 'write', written: 'write', spoke: 'speak', spoken: 'speak', broke: 'break', broken: 'break',
  chose: 'choose', chosen: 'choose', drove: 'drive', driven: 'drive', ate: 'eat', eaten: 'eat',
  fell: 'fall', fallen: 'fall', flew: 'fly', flown: 'fly', forgot: 'forget', forgotten: 'forget',
  grew: 'grow', grown: 'grow', heard: 'hear', held: 'hold', lost: 'lose', met: 'meet',
  paid: 'pay', ran: 'run', rose: 'rise', risen: 'rise', sat: 'sit', sent: 'send',
  slept: 'sleep', spent: 'spend', taught: 'teach', understood: 'understand', wore: 'wear', worn: 'wear',
  won: 'win', bought: 'buy', caught: 'catch', fought: 'fight', drank: 'drink', drunk: 'drink',
  sang: 'sing', sung: 'sing', swam: 'swim', swum: 'swim', threw: 'throw', thrown: 'throw',
  shown: 'show', drew: 'draw', drawn: 'draw', bore: 'bear', born: 'bear', borne: 'bear',
  woke: 'wake', woken: 'wake', awoke: 'awake', awoken: 'awake', hid: 'hide', hidden: 'hide',
  bit: 'bite', bitten: 'bite', shook: 'shake', shaken: 'shake', struck: 'strike',
  swept: 'sweep', wept: 'weep', crept: 'creep', leapt: 'leap', dealt: 'deal', dreamt: 'dream',
  meant: 'mean', built: 'build', burnt: 'burn', learnt: 'learn', smelt: 'smell', spelt: 'spell',
  sold: 'sell', hung: 'hang', laid: 'lay', led: 'lead', lit: 'light', fled: 'flee',
  sought: 'seek', slid: 'slide', spun: 'spin', stuck: 'stick', stung: 'sting', strove: 'strive',
  rode: 'ride', ridden: 'ride', rang: 'ring', rung: 'ring', stole: 'steal', stolen: 'steal',
  froze: 'freeze', frozen: 'freeze',
  // 不规则复数
  men: 'man', women: 'woman', children: 'child', feet: 'foot', teeth: 'tooth', geese: 'goose',
  mice: 'mouse', lice: 'louse', oxen: 'ox', lives: 'life', wives: 'wife', knives: 'knife',
  leaves: 'leaf', wolves: 'wolf', shelves: 'shelf', thieves: 'thief', halves: 'half', loaves: 'loaf',
  selves: 'self', elves: 'elf', calves: 'calf',
  // 比较级 / 最高级
  better: 'good', best: 'good', worse: 'bad', worst: 'bad', further: 'far', furthest: 'far',
  farther: 'far', farthest: 'far', elder: 'old', eldest: 'old', less: 'little', least: 'little',
  more: 'many', most: 'many',
  // 其他常见缩略 / 特殊
  cannot: 'can', "can't": 'can', "won't": 'will', "shan't": 'shall', "ain't": 'be',
  lying: 'lie', dying: 'die', tying: 'tie',
  shone: 'shine', arose: 'arise', arisen: 'arise', blew: 'blow', blown: 'blow',
  tore: 'tear', torn: 'tear', flung: 'fling', knelt: 'kneel', undid: 'undo', undone: 'undo',
  bade: 'bid', bidden: 'bid', beheld: 'behold',
  gentlemen: 'gentleman',   // 复合词复数
}

// 参考难度（按词频覆盖率、句长等自动估算，人工仅做少量修正；非权威分级）
export const LEVELS = [
  { key: 'A2', name: '入门', code: 'A2', desc: '短句、常用词为主，约 A2 参考难度' },
  { key: 'B1', name: '初级', code: 'B1', desc: '常见词为主，句子稍长，约 B1 参考难度' },
  { key: 'B2', name: '中级', code: 'B2', desc: '词汇与句式更丰富，约 B2 参考难度' },
  { key: 'C1', name: '进阶', code: 'C1', desc: '长句、书面语与修辞较多，约 C1 参考难度' },
  { key: 'C2', name: '挑战', code: 'C1+', desc: '诗歌、早期现代英语或高文学性文本，远超日常难度' },
]
export const LEVEL_MAP = Object.fromEntries(LEVELS.map((x) => [x.key, x]))

export const FORMS = [
  { key: 'fable', name: '寓言' },
  { key: 'fairy', name: '童话' },
  { key: 'short', name: '短篇小说' },
  { key: 'novel', name: '长篇小说节选' },
  { key: 'poem', name: '诗歌' },
  { key: 'speech', name: '演讲' },
]
export const THEMES = [
  { key: 'adventure', name: '冒险' },
  { key: 'mystery', name: '悬疑探案' },
  { key: 'fantasy', name: '奇幻想象' },
  { key: 'childhood', name: '童年成长' },
  { key: 'love', name: '情感' },
  { key: 'society', name: '社会人性' },
  { key: 'nature', name: '自然动物' },
  { key: 'humor', name: '幽默讽刺' },
  { key: 'wisdom', name: '寓言哲理' },
  { key: 'history', name: '历史' },
]
export const REGIONS = [
  { key: 'britain', name: '英国' },
  { key: 'america', name: '美国' },
  { key: 'europe', name: '欧洲大陆' },
  { key: 'ancient', name: '古希腊罗马' },
]
export const ERAS = [
  { key: 'ancient', name: '古代' },
  { key: 'early', name: '16–18 世纪' },
  { key: '19c', name: '19 世纪' },
  { key: '20c', name: '20 世纪初' },
]
export const SORTS = [
  { key: 'default', name: '默认排序' },
  { key: 'unknown', name: '生词率低→高' },
  { key: 'short', name: '篇幅短→长' },
]
export const LENGTH_TIERS = [
  { key: 'micro', name: '微篇 ≤400 词', max: 400 },
  { key: 'short', name: '短篇 400–900 词', max: 900 },
  { key: 'medium', name: '中篇 900–1800 词', max: 1800 },
  { key: 'long', name: '长篇 >1800 词', max: Infinity },
]

export function labelOf(list, key) {
  const hit = list.find((x) => x.key === key)
  return hit ? hit.name : key || ''
}

export function lengthTier(words) {
  const n = Number(words) || 0
  return (LENGTH_TIERS.find((t) => n <= t.max) || LENGTH_TIERS[LENGTH_TIERS.length - 1]).key
}

export function wordKey(token) {
  return String(token || '').toLowerCase().replace(/’/g, "'")
}

export function tokens(text) {
  const m = String(text || '').match(WORD_RE)
  return m || []
}

// 把段落切成「普通文本 / 可点击单词」片段；连续空白保留在 text 片段中（配合 white-space: pre-line 显示换行）
export function tokenize(text) {
  const str = String(text || '')
  const out = []
  let last = 0
  const re = new RegExp(WORD_RE.source, 'g')
  let m
  while ((m = re.exec(str))) {
    if (m.index > last) out.push({ type: 'text', text: str.slice(last, m.index) })
    out.push({ type: 'word', text: m[0], key: wordKey(m[0]) })
    last = m.index + m[0].length
  }
  if (last < str.length) out.push({ type: 'text', text: str.slice(last) })
  return out
}

// 词形还原的轻量候选（只用于「是否在词库内」的宽松匹配）
export function wordForms(token) {
  const w = wordKey(token)
  const out = [w]
  const add = (x) => { if (x && !out.includes(x)) out.push(x) }
  if (IRREGULAR[w]) add(IRREGULAR[w])
  // 缩略形式：don't / isn't / he'll / we're / they've / I'd / I'm
  if (w.endsWith("n't")) {
    const base = w.slice(0, -3)
    if (base === 'ca') add('can')
    else if (base === 'wo') add('will')
    else if (base === 'sha') add('shall')
    else add(base)
  }
  if (w.endsWith("'ll")) add(w.slice(0, -3))
  if (w.endsWith("'re")) add(w.slice(0, -3))
  if (w.endsWith("'ve")) add(w.slice(0, -3))
  if (w.endsWith("'d")) add(w.slice(0, -2))
  if (w.endsWith("'m")) add(w.slice(0, -2))
  if (w.endsWith("'s")) add(w.slice(0, -2))
  if (w.endsWith("s'")) add(w.slice(0, -2))
  if (w.endsWith('ies')) add(w.slice(0, -3) + 'y')
  if (w.endsWith('ied')) add(w.slice(0, -3) + 'y')
  // 双写辅音：stopped→stop, sitting→sit, planned→plan
  const dbl = w.match(/^(.+?)([bdgmnprt])\2(ed|ing)$/)
  if (dbl) add(dbl[1] + dbl[2])
  if (w.endsWith('es')) add(w.slice(0, -2))
  if (w.endsWith('s')) add(w.slice(0, -1))
  if (w.endsWith('ed')) { add(w.slice(0, -2)); add(w.slice(0, -1)) }
  if (w.endsWith('ing')) { add(w.slice(0, -3)); add(w.slice(0, -3) + 'e') }
  if (w.endsWith('er')) { add(w.slice(0, -2)); add(w.slice(0, -1)) }
  if (w.endsWith('est')) { add(w.slice(0, -3)); add(w.slice(0, -2)) }
  if (w.endsWith('ly')) add(w.slice(0, -2))
  // 候选若为常见不规则形式，再补其原形（如 stopped→… 不涉及；carried 已是规则变化）
  for (const x of [...out]) if (IRREGULAR[x]) add(IRREGULAR[x])
  return out
}

// token 是否被词库集合覆盖：功能词恒已知；复合词（带连字符）逐段判断
export function isCovered(token, set) {
  const raw = String(token || '')
  if (!raw) return false
  if (/[-]/.test(raw) && !raw.startsWith('-') && !raw.endsWith('-')) {
    const parts = raw.split('-').filter((x) => /[A-Za-z]/.test(x))
    if (parts.length > 1) return parts.every((p) => isCovered(p, set))
  }
  const forms = wordForms(raw)
  for (const f of forms) if (FUNCTION_WORDS.has(f)) return true
  if (!set || !set.has) return false
  for (const f of forms) if (set.has(f)) return true
  return false
}

// 文章英文正文合并
export function articleText(article) {
  if (!article) return ''
  return (article.body || []).join('\n')
}

// 静态指标：词数、去重词数、句子数、平均句长、长句占比、词形多样性
export function calcMetrics(paragraphs) {
  const text = (paragraphs || []).join('\n')
  const toks = tokens(text).map(wordKey)
  const words = toks.length
  const uniqueWords = new Set(toks).size
  const clean = text.replace(/\s+/g, ' ').trim()
  const sents = clean ? clean.split(/[.!?]+(?:\s+|$)/).map((s) => tokens(s).length).filter((n) => n > 0) : []
  const sentences = sents.length
  const avgSentenceLen = sentences ? +(sents.reduce((a, b) => a + b, 0) / sentences).toFixed(1) : 0
  const longSentences = sents.filter((n) => n > 28).length
  const longPct = sentences ? +(longSentences / sentences).toFixed(3) : 0
  const ttr = words ? +(uniqueWords / words).toFixed(3) : 0
  return { words, uniqueWords, sentences, avgSentenceLen, longSentences, longPct, ttr }
}

// 对多个词库集合计算词汇覆盖率（命中的 token 占比）
export function calcCoverage(paragraphs, sets) {
  const toks = tokens((paragraphs || []).join(' '))
  const total = toks.length || 1
  const keys = Object.keys(sets || {})
  const hits = Object.fromEntries(keys.map((k) => [k, 0]))
  for (const t of toks) {
    for (const k of keys) if (isCovered(t, sets[k])) hits[k]++
  }
  const out = {}
  for (const k of keys) out[k] = +(hits[k] / total).toFixed(3)
  return out
}

// 规则估算参考难度（估算 + 少量人工复核；可被文章 levelOverride 覆盖；诗歌与早期英语直接挑战）
export function estimateLevel(metrics, article = {}) {
  if (article && article.levelOverride) return article.levelOverride
  if (article && (article.form === 'poem' || article.era === 'early')) return 'C2'
  const m = metrics || {}
  const cov = m.coverage || {}
  const cov4 = typeof cov.cet4 === 'number' ? cov.cet4 : 0.9
  const avg = Math.max(0, Number(m.avgSentenceLen) || 12)
  const longPct = Math.max(0, Number(m.longPct) || 0)
  let score = 0
  // 词汇：四级覆盖率越低越难（功能词与常见变形视为已知）
  score += Math.max(0, Math.min(1.6, (0.97 - cov4) * 12))
  // 句法：平均句长 + 长句占比
  score += Math.min(2.6, avg / 10) + Math.min(1.2, longPct * 1.5)
  // 19 世纪及更早的书面语略难
  if (article && article.era === '19c') score += 0.3
  // 短篇寓言：情节与用词简单，按读本实际难度下调
  if (article && article.form === 'fable' && (Number(m.words) || 0) <= 200) score -= 1.4
  if (score < 1.8) return 'A2'
  if (score < 3.0) return 'B1'
  if (score < 4.0) return 'B2'
  if (score < 5.0) return 'C1'
  return 'C2'
}

export function estimateMinutes(words) {
  return Math.max(1, Math.round((Number(words) || 0) / 120))
}

// 个人生词率：按当前学习词库即时计算本文有多少词不在词库
export function bankStats(article, bankSet) {
  const text = articleText(article)
  const toks = tokens(text)
  const total = toks.length
  let known = 0
  const unknown = new Set()
  for (const t of toks) {
    if (isCovered(t, bankSet)) known++
    else unknown.add(wordKey(t))
  }
  const unk = total - known
  return {
    total,
    known,
    unknown: unk,
    rate: total ? Math.round((unk / total) * 100) : 0,
    unknownWords: [...unknown].sort(),
  }
}

export function collectionProgress(articles, collections, doneMap) {
  const done = doneMap || {}
  return (collections || []).map((c) => {
    const list = (articles || []).filter((a) => a.collection === c.key)
    const finished = list.filter((a) => done[a.id]).length
    return { ...c, total: list.length, done: finished }
  }).filter((c) => c.total > 0)
}

export function overallStats(articles, doneMap) {
  const done = doneMap || {}
  const list = articles || []
  const read = list.filter((a) => done[a.id])
  const words = read.reduce((n, a) => n + (a.metrics?.words || 0), 0)
  return { total: list.length, done: read.length, words, minutes: read.reduce((n, a) => n + estimateMinutes(a.metrics?.words || 0), 0) }
}

// 列表筛选（分面可叠加）
export function filterArticles(articles, filters = {}, doneMap = {}) {
  const f = filters || {}
  const q = String(f.query || '').trim().toLowerCase()
  const done = doneMap || {}
  return (articles || []).filter((a) => {
    if (f.level && a.level !== f.level) return false
    if (f.form && a.form !== f.form) return false
    if (f.theme && !(a.themes || []).includes(f.theme)) return false
    if (f.region && a.region !== f.region) return false
    if (f.era && a.era !== f.era) return false
    if (f.collection && a.collection !== f.collection) return false
    if (f.length && lengthTier(a.metrics?.words) !== f.length) return false
    if (f.unread && done[a.id]) return false
    if (q) {
      const hay = [a.title, a.titleZh, a.author, a.authorZh, a.work, a.workZh].filter(Boolean).join(' ').toLowerCase()
      if (!hay.includes(q)) return false
    }
    return true
  })
}

export function sortArticles(articles, sortKey, rateOf) {
  const list = [...(articles || [])]
  if (sortKey === 'short') {
    return list.sort((a, b) => (a.metrics?.words || 0) - (b.metrics?.words || 0))
  }
  if (sortKey === 'unknown') {
    const r = typeof rateOf === 'function' ? rateOf : () => 0
    return list.sort((a, b) => r(a) - r(b) || (a.metrics?.words || 0) - (b.metrics?.words || 0))
  }
  return list
}

// 把英文段落的句子切分（供「逐句讲解」使用）见下方 splitSentences

// 阅读统计汇总：阅读时长（按天累计）、连续阅读天数、读完篇数（含导入文章，独立于背词目标）
export function readingSummary(reading, now = Date.now()) {
  const r = reading || {}
  const time = r.time && typeof r.time === 'object' && !Array.isArray(r.time) ? r.time : {}
  const done = r.done && typeof r.done === 'object' && !Array.isArray(r.done) ? r.done : {}
  const valid = {}
  let totalSec = 0
  let days = 0
  for (const [k, v] of Object.entries(time)) {
    if (!/^\d{4}-\d{2}-\d{2}$/.test(k)) continue
    const sec = Math.max(0, Math.min(86400, Math.floor(Number(v) || 0)))
    if (sec > 0) {
      valid[k] = sec
      totalSec += sec
      days++
    }
  }
  const fmt = (ms) => {
    const d = new Date(ms)
    return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`
  }
  const noon = (ms) => {
    const d = new Date(ms)
    d.setHours(12, 0, 0, 0)
    return d.getTime()
  }
  const todayMs = noon(now)
  const today = fmt(todayMs)
  const yest = fmt(todayMs - 86400000)
  let streak = 0
  let cursor = valid[today] ? todayMs : (valid[yest] ? todayMs - 86400000 : 0)
  while (cursor) {
    if (!valid[fmt(cursor)]) break
    streak++
    const d = new Date(cursor)
    d.setDate(d.getDate() - 1)
    cursor = d.getTime()
  }
  let weekSec = 0
  for (let i = 0; i < 7; i++) {
    const d = new Date(todayMs)
    d.setDate(d.getDate() - i)
    weekSec += valid[fmt(d.getTime())] || 0
  }
  const doneIds = Object.keys(done).filter((id) => done[id] && (done[id].done || done[id] === true))
  const importedDone = doneIds.filter((id) => id.startsWith('imp-')).length
  return {
    totalSec,
    totalMin: Math.round(totalSec / 60),
    days,
    todayMin: Math.round((valid[today] || 0) / 60),
    weekMin: Math.round(weekSec / 60),
    streak,
    doneCount: doneIds.length,
    classicsDone: doneIds.length - importedDone,
    importedDone,
  }
}

// 导入文章筛选与排序（来源 / 未读·已读 / 关键词 / 最新·最早）
export function filterImported(articles, opts = {}, doneMap = {}) {
  const list = Array.isArray(articles) ? articles : []
  const done = doneMap || {}
  const q = String(opts.query || '').trim().toLowerCase()
  const source = String(opts.source || '')
  const status = opts.status || ''
  const out = list.filter((a) => {
    if (!a) return false
    if (source && (a.source || '') !== source) return false
    if (status === 'unread' && done[a.id]) return false
    if (status === 'done' && !done[a.id]) return false
    if (q) {
      const hay = [a.title, a.source, a.author, a.summary].filter(Boolean).join(' ').toLowerCase()
      if (!hay.includes(q)) return false
    }
    return true
  })
  const score = (a) => {
    const d = a.publishedDate || (a.importedAt ? new Date(a.importedAt).toISOString().slice(0, 10) : '')
    return `${d || '0000-00-00'}|${String(a.importedAt || 0).padStart(16, '0')}`
  }
  const sort = opts.sort || 'new'
  if (sort === 'old') out.sort((a, b) => score(a).localeCompare(score(b)))
  else if (sort === 'new') out.sort((a, b) => score(b).localeCompare(score(a)))
  return out
}

// 句末缩写不切分（Mr. / Dr. / St. / etc. 等）
const ABBREV_RE = /(?:^|[\s("'“‘])(?:mr|mrs|ms|dr|st|prof|sr|jr|rev|gen|col|capt|lt|sgt|no|vol|vs|etc|e\.g|i\.e|a\.m|p\.m|jan|feb|mar|apr|jun|jul|aug|sept|sep|oct|nov|dec)\.$/i

// 把英文段落拆成句子（供「逐句讲解」使用；保留段落内换行，支持诗歌分行）
export function splitSentences(text) {
  const str = String(text || '').replace(/[ \t]+/g, ' ').replace(/ *\n+ */g, '\n').trim()
  if (!str) return []
  const out = []
  let start = 0
  for (let i = 0; i < str.length; i++) {
    const ch = str[i]
    if (ch !== '.' && ch !== '!' && ch !== '?') continue
    let end = i + 1
    // 连续的句末标点（?! / ...）与省略号归入同一句
    while (end < str.length && /[.!?…]/.test(str[end])) end++
    // 紧跟的右引号、右括号归入本句
    let closeEnd = end
    while (closeEnd < str.length && /["'”’)\]]/.test(str[closeEnd])) closeEnd++
    if (closeEnd < str.length && !/\s/.test(str[closeEnd])) { i = closeEnd - 1; continue }
    const piece = str.slice(start, closeEnd).trim()
    const head = piece.replace(/^["'“‘(\[]+/, '')
    // 缩写与单字母首字母不切分
    if (ch === '.' && (ABBREV_RE.test(piece) || /(?:^|\s)[A-Za-z]$/.test(head))) { i = closeEnd - 1; continue }
    if (piece) out.push(piece)
    start = closeEnd
    i = closeEnd - 1
  }
  const tail = str.slice(start).trim()
  if (tail) out.push(tail)
  return out
}
