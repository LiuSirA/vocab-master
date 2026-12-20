// 外部内容导入纯函数：RSS/Atom/OPML/HTML/JSON 解析、清洗、规范化与去重（不依赖 DOM / React，可 Node 直接单测）
import { calcMetrics, estimateLevel, estimateMinutes } from './reading.js'

export const MAX_IMPORTED = 60           // 本机最多保留的导入文章数（超出按发布时间淘汰最旧）
export const MAX_BODY_CHARS = 16000      // 单篇正文上限（字符），避免撑大 localStorage

export const BOARDS = [
  { key: 'world', name: '世界名著', desc: '内置公版原著' },
  { key: 'news', name: '英语新闻', desc: 'VOA Learning English 等学习型新闻' },
  { key: 'science', name: '科技科普', desc: 'NASA / NOAA 等开放内容' },
]

export const SECTION_META = {
  news: {
    key: 'news', name: '英语新闻', formName: '新闻',
    sub: '本机导入 · 支持 RSS/Atom/OPML、粘贴网页/书签脚本、NAS 定时同步 news.json',
    syncFile: 'news.json',
  },
  science: {
    key: 'science', name: '科技科普', formName: '科普',
    sub: '本机导入 · 支持 RSS/Atom/OPML、粘贴网页/书签脚本、NAS 定时同步 science.json',
    syncFile: 'science.json',
  },
}

export const LICENSE_LABELS = {
  'public-domain': '公有领域',
  cc: 'CC 开放许可',
  personal: '个人学习导入',
  unknown: '未标注许可',
}

export const LICENSE_NOTES = {
  'public-domain': '美国政府作品等不受版权保护，转载须注明来源；配图版权归原权利人',
  cc: '以原站标注为准，使用时请保留署名',
  personal: '仅供自己学习，请勿再分发',
  unknown: '请自行核实原站条款，仅供个人学习',
}

const NAMED_ENTITIES = {
  amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ',
  ndash: '–', mdash: '—', hellip: '…', lsquo: '‘', rsquo: '’', ldquo: '“', rdquo: '”',
  copy: '©', reg: '®', trade: '™', middot: '·', bull: '•', sect: '§', deg: '°',
  eacute: 'é', egrave: 'è', agrave: 'à', ccedil: 'ç', uuml: 'ü', ouml: 'ö', auml: 'ä', szlig: 'ß',
}

export function decodeEntities(s) {
  return String(s == null ? '' : s).replace(/&(#x[0-9a-f]+|#\d+|[a-z][a-z0-9]*);/gi, (m, code) => {
    if (code[0] === '#') {
      const n = code[1] === 'x' || code[1] === 'X' ? parseInt(code.slice(2), 16) : parseInt(code.slice(1), 10)
      if (!Number.isFinite(n) || n <= 0 || n > 0x10ffff) return m
      try { return String.fromCodePoint(n) } catch { return m }
    }
    const v = NAMED_ENTITIES[code.toLowerCase()]
    return v == null ? m : v
  })
}

function unwrapCdata(raw) {
  return String(raw == null ? '' : raw).replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, '$1')
}

// HTML → 纯文本（段落之间用换行分隔）
export function stripHtml(html) {
  let s = unwrapCdata(html)
  s = s.replace(/<!--[\s\S]*?-->/g, ' ')
  s = s.replace(/<(script|style|noscript|template)\b[^>]*>[\s\S]*?<\/\1>/gi, ' ')
  s = s.replace(/<br\s*\/?>/gi, '\n')
  s = s.replace(/<\/(p|div|section|article|h[1-6]|li|ul|ol|blockquote|tr|table|figure|figcaption|header|footer|pre)>/gi, '\n\n')
  s = s.replace(/<(p|div|section|article|h[1-6]|li|ul|ol|blockquote|tr|table|figure|figcaption|header|footer|pre)\b[^>]*>/gi, '\n')
  s = s.replace(/<li\b[^>]*>/gi, '• ')
  s = s.replace(/<[^>]+>/g, ' ')
  s = decodeEntities(s)
  // 部分 RSS 的 description 把 HTML 再转义了一层（&lt;p&gt;…）
  if (/<\/?(p|div|br|span|a|strong|b|em|i|h[1-6]|li|ul|ol|blockquote|article|section)\b/i.test(s)) {
    s = s.replace(/<br\s*\/?>/gi, '\n')
    s = s.replace(/<\/(p|div|section|article|h[1-6]|li|ul|ol|blockquote)>/gi, '\n\n')
    s = s.replace(/<(p|div|section|article|h[1-6]|li|ul|ol|blockquote)\b[^>]*>/gi, '\n')
    s = s.replace(/<[^>]+>/g, ' ')
    s = decodeEntities(s)
  }
  s = s.replace(/\u00a0/g, ' ').replace(/\r\n?/g, '\n')
  s = s.replace(/[ \t\f\v]+/g, ' ').replace(/ *\n */g, '\n').replace(/\n{3,}/g, '\n\n')
  s = s.replace(/ +([,.;:!?%])/g, '$1')
  return s.trim()
}

export function htmlToParagraphs(html) {
  return stripHtml(html).split(/\n+/).map((x) => x.trim()).filter(Boolean)
}

export function textToParagraphs(text) {
  const s = String(text || '').replace(/\r\n?/g, '\n').replace(/\u00a0/g, ' ').trim()
  if (!s) return []
  let parts = s.split(/\n\s*\n+/).map((x) => x.trim()).filter(Boolean)
  if (parts.length === 1 && /\n/.test(parts[0])) {
    parts = parts[0].split(/\n+/).map((x) => x.trim()).filter(Boolean)
  }
  return parts.map((x) => x.replace(/[ \t]+/g, ' '))
}

function escRe(s) {
  return String(s).replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
}

function tagRe(name) {
  const ns = name.includes(':') ? '' : '(?:[\\w.-]+:)?'
  // 允许同名自闭合/成对出现；限定非贪婪
  return new RegExp(`<${ns}${escRe(name)}(?:\\s[^>]*)?>([\\s\\S]*?)<\\/${ns}${escRe(name)}>`, 'i')
}

function pickRaw(block, names) {
  for (const name of names) {
    const m = tagRe(name).exec(block)
    if (m && m[1] && m[1].trim()) return m[1]
  }
  return ''
}

function cleanInline(raw) {
  return decodeEntities(unwrapCdata(raw).replace(/<[^>]+>/g, ' ')).replace(/\s+/g, ' ').trim()
}

function pickText(block, names) {
  for (const name of names) {
    const raw = pickRaw(block, [name])
    const t = cleanInline(raw)
    if (t) return t
  }
  return ''
}

function attrsOf(tag) {
  const out = {}
  const re = /([\w:-]+)\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'>/]+))/g
  let m
  while ((m = re.exec(tag))) out[m[1].toLowerCase()] = decodeEntities(m[2] ?? m[3] ?? m[4] ?? '')
  return out
}

function pickLink(block) {
  const textLink = pickText(block, ['link'])
  if (/^https?:\/\//i.test(textLink)) return textLink
  let best = ''
  const re = /<(?:[\w.-]+:)?link\b([^>]*?)\/?>/gi
  let m
  while ((m = re.exec(block))) {
    const a = attrsOf(m[1])
    if (!a.href) continue
    const rel = (a.rel || '').toLowerCase()
    if (rel === 'enclosure' || rel === 'self' || rel === 'replies' || rel === 'alternate' && a.type && !/html/i.test(a.type)) continue
    if (rel === 'alternate' || !rel) return a.href.trim()
    if (!best) best = a.href.trim()
  }
  return best
}

export function parseDate(input) {
  const s = String(input || '').trim()
  if (!s) return { iso: '', ts: 0 }
  let d = new Date(s)
  if (Number.isNaN(d.getTime())) {
    // 2026-12-20 10:00:00 这类无时区字符串按 UTC 处理，避免环境相关
    const m = s.match(/^(\d{4})[-/](\d{1,2})[-/](\d{1,2})(?:[ T](\d{1,2}):(\d{2})(?::(\d{2}))?)?/)
    if (m) d = new Date(Date.UTC(+m[1], +m[2] - 1, +m[3], +(m[4] || 0), +(m[5] || 0), +(m[6] || 0)))
  }
  if (Number.isNaN(d.getTime())) return { iso: '', ts: 0 }
  return { iso: d.toISOString().slice(0, 10), ts: d.getTime() }
}

function pickAuthor(block) {
  const raw = pickRaw(block, ['dc:creator', 'creator', 'author', 'itunes:author'])
  if (!raw) return ''
  const inner = pickText(raw, ['name'])
  if (inner) return inner.slice(0, 80)
  let t = cleanInline(raw)
  const m = t.match(/^[^()\s]+@[^()\s]+\s*\((.+)\)$/)
  if (m) t = m[1]
  return t.slice(0, 80)
}

function blocksOf(xml, names) {
  for (const name of names) {
    const ns = '(?:[\\w.-]+:)?'
    const re = new RegExp(`<${ns}${name}(?:\\s[^>]*)?>([\\s\\S]*?)<\\/${ns}${name}>`, 'gi')
    const out = []
    let m
    while ((m = re.exec(xml))) out.push(m[1])
    if (out.length) return out
  }
  return []
}

// 解析 RSS 2.0 / Atom（返回 feed 元信息与条目原始字段，不做规范化）
export function parseFeed(xml) {
  const src = String(xml || '')
  if (!/<(rss|feed|rdf:RDF)\b/i.test(src)) throw new Error('不是有效的 RSS/Atom 内容')
  const isAtom = /<feed\b/i.test(src) && !/<rss\b/i.test(src)
  const container = isAtom ? (blocksOf(src, ['feed'])[0] || src) : (blocksOf(src, ['channel'])[0] || src)
  const feedTitle = pickText(container, ['title']) || '未命名订阅源'
  const feedLink = pickLink(container) || ''
  const feedDesc = cleanInline(pickRaw(container, ['description', 'subtitle'])).slice(0, 200)
  const rawItems = blocksOf(src, ['item', 'entry'])
  const items = []
  for (const block of rawItems) {
    const title = pickText(block, ['title']).slice(0, 300)
    const link = pickLink(block)
    const guid = pickText(block, ['guid', 'id']).slice(0, 500)
    const contentRaw = pickRaw(block, ['content:encoded', 'content', 'description', 'summary', 'body'])
    let body = contentRaw ? htmlToParagraphs(contentRaw) : []
    if (!body.length) {
      const desc = pickRaw(block, ['description', 'summary'])
      body = desc ? htmlToParagraphs(desc) : []
    }
    const summaryRaw = pickRaw(block, ['description', 'summary', 'subtitle'])
    let summary = cleanInline(summaryRaw)
    const chars = body.join(' ').length
    if (summary.length > 240) summary = summary.slice(0, 240) + '…'
    if (!summary && body.length) summary = body[0].slice(0, 140)
    const publishedRaw = pickText(block, ['pubDate', 'published', 'updated', 'dc:date', 'date'])
    const pub = parseDate(publishedRaw)
    const cats = []
    const cre = new RegExp(`<(?:[\\w.-]+:)?category(?:\\s[^>]*)?>([\\s\\S]*?)<\\/(?:[\\w.-]+:)?category>`, 'gi')
    let cm
    while ((cm = cre.exec(block))) {
      const c = cleanInline(cm[1])
      if (c && !cats.includes(c)) cats.push(c.slice(0, 40))
    }
    const sourceTag = pickText(block, ['source'])
    items.push({
      title, sourceUrl: link, guid,
      author: pickAuthor(block),
      published: pub.iso || publishedRaw,
      publishedDate: pub.iso,
      summary,
      body,
      partial: chars > 0 && chars < 420,
      categories: cats,
      source: sourceTag || feedTitle,
    })
  }
  return { feed: { title: feedTitle, link: feedLink, description: feedDesc }, items }
}

// 解析 OPML 订阅列表（只提取订阅源，不抓取）
export function parseOpml(xml) {
  const src = String(xml || '')
  if (!/<opml\b/i.test(src)) throw new Error('不是有效的 OPML 内容')
  const feeds = []
  const stack = []
  const re = /<(\/?)outline\b([^>]*?)(\/?)>/gi
  let m
  while ((m = re.exec(src))) {
    const closing = m[1] === '/'
    const attrs = attrsOf((m[2] || '').replace(/\/$/, ''))
    const selfClose = m[3] === '/' || /\/\s*$/.test(m[2] || '')
    if (closing) { stack.pop(); continue }
    const label = attrs.title || attrs.text || ''
    if (attrs.xmlurl) {
      const url = attrs.xmlurl.trim()
      if (/^https?:\/\//i.test(url) && !feeds.some((f) => f.xmlUrl === url)) {
        feeds.push({
          title: label || url,
          xmlUrl: url,
          htmlUrl: /^https?:\/\//i.test(attrs.htmlurl || '') ? attrs.htmlurl : '',
          category: stack.filter(Boolean).join(' / '),
        })
      }
    }
    if (!selfClose) stack.push(label)
  }
  return feeds
}

function metaContent(html, keys) {
  for (const key of keys) {
    const re1 = new RegExp(`<meta[^>]+(?:property|name|itemprop)\\s*=\\s*["']${escRe(key)}["'][^>]*>`, 'i')
    const m = re1.exec(html) || (() => {
      const re2 = new RegExp(`<meta[^>]+content\\s*=\\s*["'][^"']*["'][^>]+(?:property|name|itemprop)\\s*=\\s*["']${escRe(key)}["'][^>]*>`, 'i')
      return re2.exec(html)
    })()
    if (!m) continue
    const a = attrsOf(m[0])
    if (a.content) return decodeEntities(a.content).trim()
  }
  return ''
}

// 从网页 HTML 中提取正文（文章/主体区块）
export function extractFromHtml(html) {
  const src = String(html || '')
  const title = metaContent(src, ['og:title', 'twitter:title']) ||
    cleanInline((tagRe('title').exec(src) || [])[1] || '') ||
    cleanInline((/<h1\b[^>]*>([\s\S]*?)<\/h1>/i.exec(src) || [])[1] || '')
  const canonical = (() => {
    const m = /<link[^>]+rel\s*=\s*["']canonical["'][^>]*>/i.exec(src)
    if (!m) return ''
    const a = attrsOf(m[0])
    return /^https?:\/\//i.test(a.href || '') ? a.href : ''
  })()
  const url = canonical || metaContent(src, ['og:url']) || ''
  const source = metaContent(src, ['og:site_name', 'application-name', 'twitter:site'])
  const author = metaContent(src, ['author', 'article:author', 'twitter:creator'])
  const pubRaw = metaContent(src, ['article:published_time', 'date', 'datepublished', 'pubdate'])
  const summary = metaContent(src, ['og:description', 'description', 'twitter:description'])
  const pickBlock = () => {
    for (const re of [
      /<article\b[^>]*>([\s\S]*?)<\/article>/i,
      /<main\b[^>]*>([\s\S]*?)<\/main>/i,
      /<div[^>]+(?:class|id)\s*=\s*["'][^"']*(?:article|content|post|entry)[^"']*["'][^>]*>([\s\S]*?)<\/div>/i,
    ]) {
      const m = re.exec(src)
      if (m && stripHtml(m[1]).length > 80) return m[1]
    }
    const body = /<body\b[^>]*>([\s\S]*?)<\/body>/i.exec(src)
    return body ? body[1] : src
  }
  const cleanup = (h) => String(h || '')
    .replace(/<(nav|footer|aside|header|form)\b[^>]*>[\s\S]*?<\/\1>/gi, ' ')
    .replace(/<h1\b[^>]*>[\s\S]*?<\/h1>/gi, ' ')
  let body = htmlToParagraphs(cleanup(pickBlock()))
  if (!body.length) body = htmlToParagraphs(cleanup(src))
  body = body.filter((p) => p && p.toLowerCase() !== title.trim().toLowerCase())
  const pub = parseDate(pubRaw)
  return {
    title: title.slice(0, 300),
    sourceUrl: url,
    source,
    author: author.slice(0, 80),
    published: pub.iso || pubRaw.slice(0, 40),
    publishedDate: pub.iso,
    summary: summary.slice(0, 300),
    body,
    partial: false,
  }
}

// 统一入口：识别 JSON（书签脚本 / 同步文件）/ OPML / RSS-Atom / HTML / 纯文本
export function parseImportPayload(text) {
  const t = String(text || '').replace(/^\ufeff/, '').trim()
  if (!t) throw new Error('内容为空')
  if (t[0] === '{' || t[0] === '[') {
    let data
    try { data = JSON.parse(t) } catch { throw new Error('JSON 解析失败，请检查内容是否完整') }
    if (Array.isArray(data)) return { kind: 'list', items: data }
    if (Array.isArray(data.articles)) return { kind: 'sync', items: data.articles, meta: data }
    if (data.title || data.html || data.content || data.text) {
      if (data.html) {
        const ex = extractFromHtml(String(data.html))
        if (ex.title || ex.body.length) {
          return {
            kind: 'bookmarklet',
            items: [{
              ...ex,
              title: data.title || ex.title,
              sourceUrl: data.url || ex.sourceUrl,
              source: data.source || ex.source,
              author: data.author || ex.author,
              published: data.published || ex.published,
              publishedDate: data.publishedDate || ex.publishedDate,
            }],
          }
        }
      }
      const body = data.body || textToParagraphs(data.text || data.content || '')
      return { kind: 'bookmarklet', items: [{ ...data, body, html: undefined }] }
    }
    throw new Error('JSON 中没有可识别的文章字段')
  }
  if (/<opml\b/i.test(t)) return { kind: 'opml', feeds: parseOpml(t) }
  if (/<rss\b/i.test(t) || /<feed\b/i.test(t) || /<rdf:RDF\b/i.test(t)) {
    const r = parseFeed(t)
    return { kind: 'feed', items: r.items, feed: r.feed }
  }
  if (/<!doctype\s+html|<html\b|<body\b|<article\b|<main\b/i.test(t)) {
    return { kind: 'html', items: [extractFromHtml(t)] }
  }
  return { kind: 'text', items: [{ title: '', body: textToParagraphs(t) }] }
}

function str(x, max = 300) {
  return String(x == null ? '' : x).replace(/\s+/g, ' ').trim().slice(0, max)
}


export function safeUrl(u) {
  const s = String(u || '').trim()
  return /^https?:\/\//i.test(s) ? s.slice(0, 1000) : ''
}

function hashStr(s) {
  let h = 2166136261
  for (let i = 0; i < s.length; i++) {
    h ^= s.charCodeAt(i)
    h = Math.imul(h, 16777619)
  }
  return (h >>> 0).toString(36)
}

export function dedupKey(a) {
  const url = String(a?.sourceUrl || '').trim().toLowerCase()
    .replace(/[?#].*$/, '').replace(/\/+$/, '')
  if (url) return 'u:' + url
  const guid = str(a?.guid, 300).toLowerCase()
  if (guid && guid !== url) return 'g:' + guid
  return 't:' + str(a?.title, 200).toLowerCase() + '|' + str(a?.source, 80).toLowerCase()
}

// 规范化为一篇可入库的导入文章；正文为空时抛错
export function normalizeImported(raw, opts = {}) {
  const r = raw && typeof raw === 'object' ? raw : {}
  const section = opts.section === 'science' || r.section === 'science' ? 'science' : 'news'
  let paras = []
  const srcBody = Array.isArray(r.body) ? r.body : (Array.isArray(r.paragraphs) ? r.paragraphs : null)
  if (srcBody) {
    for (const p of srcBody) {
      if (typeof p !== 'string') continue
      if (/<[a-z][\s\S]*>/i.test(p)) paras.push(...htmlToParagraphs(p))
      else {
        const t = decodeEntities(p).replace(/[ \t\f\v]+/g, ' ').trim()
        if (t) paras.push(t)
      }
    }
  } else if (r.html) {
    paras = htmlToParagraphs(r.html)
  } else if (r.text) {
    paras = textToParagraphs(r.text)
  }
  paras = paras.filter(Boolean)
  if (!paras.length) throw new Error('正文为空，无法导入')
  // 去除重复空段 / 过长截断
  const body = []
  let total = 0
  let truncated = false
  for (const p of paras) {
    if (total >= MAX_BODY_CHARS) { truncated = true; break }
    const room = MAX_BODY_CHARS - total
    if (p.length > room) {
      body.push(p.slice(0, room).replace(/\s+\S*$/, '') + '…')
      truncated = true
      break
    }
    body.push(p)
    total += p.length
  }
  const metrics = calcMetrics(body)
  if (!metrics.words) throw new Error('正文中没有英文单词，无法导入')
  const sourceUrl = safeUrl(r.sourceUrl || r.url)
  const title = cleanInline(r.title).slice(0, 300).replace(/^[-|–—\s]+|[-|–—\s]+$/g, '') || '未命名文章'
  const source = cleanInline(r.source || r.siteName).slice(0, 120) || '未标注来源'
  const author = cleanInline(r.author).slice(0, 80)
  const publishedRaw = str(r.published, 40)
  const pub = parseDate(r.publishedDate || publishedRaw)
  const publishedDate = pub.iso || ''
  const published = pub.iso || (publishedRaw ? publishedRaw.slice(0, 20) : '')
  const summary = cleanInline(r.summary).slice(0, 320) || (body[0] || '').slice(0, 140)
  const levelAuto = estimateLevel(metrics, { form: section })
  const license = LICENSE_LABELS[r.license] ? r.license : (opts.license && LICENSE_LABELS[opts.license] ? opts.license : 'unknown')
  const origin = str(r.origin || opts.origin || 'paste', 20) || 'paste'
  const base = { title, sourceUrl, source, guid: str(r.guid, 300) }
  const id = 'imp-' + hashStr(dedupKey(base) + '|' + section)
  return {
    id,
    section,
    title,
    titleZh: str(r.titleZh, 200),
    work: '', workZh: '',
    author: author || source,
    authorZh: '',
    authorDeath: '',
    published,
    publishedDate,
    source,
    sourceUrl,
    license,
    region: '', era: '',
    form: section,
    themes: [],
    collection: '',
    excerpt: false,
    partial: !!(r.partial || truncated),
    truncated,
    level: r.level && ['A2', 'B1', 'B2', 'C1', 'C2'].includes(r.level) ? r.level : levelAuto,
    levelAuto,
    summary,
    body,
    translation: [],
    notes: [],
    hard: [],
    metrics: { ...metrics, minutes: estimateMinutes(metrics.words) },
    guid: str(r.guid, 300),
    origin,
    importedAt: Number(opts.now) || Date.now(),
  }
}

const SORT_KEY = (a) => a.publishedDate || (a.importedAt ? new Date(a.importedAt).toISOString().slice(0, 10) : '')

// 合并导入内容：按链接/标题去重，按发布日期倒序，最多保留 max 篇
export function mergeImported(existing, incoming, opts = {}) {
  const max = Number(opts.max) || MAX_IMPORTED
  const list = Array.isArray(existing) ? existing.filter(Boolean) : []
  const seen = new Set()
  for (const a of list) { seen.add(dedupKey(a)); seen.add(a.id) }
  let added = 0
  let skipped = 0
  const out = [...list]
  for (const a of Array.isArray(incoming) ? incoming : []) {
    if (!a || !a.id || !Array.isArray(a.body) || !a.body.length) { skipped++; continue }
    const k = dedupKey(a)
    if (seen.has(k) || seen.has(a.id)) { skipped++; continue }
    seen.add(k); seen.add(a.id)
    out.push(a)
    added++
  }
  out.sort((x, y) => {
    const a = SORT_KEY(x), b = SORT_KEY(y)
    if (a !== b) return b.localeCompare(a)
    return (y.importedAt || 0) - (x.importedAt || 0)
  })
  const kept = out.slice(0, max)
  return { articles: kept, added, skipped, dropped: Math.max(0, out.length - kept.length) }
}

// 把同步 JSON（{articles:[...]} 或数组）转成规范化导入列表
export function syncDataToImported(data, opts = {}) {
  const rawList = Array.isArray(data) ? data : (Array.isArray(data?.articles) ? data.articles : null)
  if (!rawList) throw new Error('JSON 格式不符合同步文件约定（需要 articles 数组）')
  const section = opts.section === 'science' ? 'science' : 'news'
  const out = []
  let invalid = 0
  for (const r of rawList) {
    try {
      const item = normalizeImported(r, {
        section,
        origin: 'sync',
        license: r?.license,
        now: opts.now,
      })
      // 同步文件保留其来源与许可，但标记导入时间
      out.push(item)
    } catch { invalid++ }
  }
  return { items: out, invalid }
}

// 浏览器书签脚本：在文章页一键复制 {title,url,source,author,published,html} 到剪贴板
export const BOOKMARKLET = "javascript:(function(){var d=document,a=d.querySelector('article')||d.querySelector('main')||d.body,mt=function(p,n){var e=d.querySelector('meta[property=\"'+p+'\"]')||d.querySelector('meta[name=\"'+n+'\"]');return e?e.content:''},c=d.querySelector('link[rel=\"canonical\"]'),j=JSON.stringify({title:mt('og:title','title')||d.title,url:(c&&c.href)||location.href,source:mt('og:site_name','application-name')||location.hostname,author:mt('article:author','author'),published:mt('article:published_time','date'),html:a.innerHTML});navigator.clipboard.writeText(j).then(function(){alert('已复制到剪贴板，请到「词海 → 阅读 → 导入 → 粘贴」中粘贴');},function(){window.prompt('请复制以下内容',j);});})()"

// 生成示例同步文件（用于文档 / 测试）
export function sampleSyncPayload() {
  return {
    version: 1,
    generatedAt: new Date().toISOString(),
    section: 'news',
    articles: [],
  }
}
