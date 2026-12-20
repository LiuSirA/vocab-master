import React, { useMemo, useRef, useState } from 'react'
import {
  AlertTriangle, Bookmark, Check, Clipboard, Copy, FileText, Info, Upload, X,
} from 'lucide-react'
import {
  BOOKMARKLET, LICENSE_LABELS, SECTION_META, normalizeImported, parseImportPayload, textToParagraphs,
} from '../lib/feed.js'

const TABS = [
  { key: 'file', name: '导入文件 / RSS', icon: Upload },
  { key: 'paste', name: '粘贴网页 / 文本', icon: Clipboard },
  { key: 'how', name: '书签脚本 · 说明', icon: Bookmark },
]

function guessLicense(kind, items = []) {
  const hay = items.map((a) => `${a.source || ''} ${a.sourceUrl || ''}`).join(' ').toLowerCase()
  if (/voa|voanews|learningenglish|nasa|noaa|smithsonian|\.gov/.test(hay)) return 'public-domain'
  if (kind === 'feed' || kind === 'sync' || kind === 'list') return 'unknown'
  return 'personal'
}

export default function ImportDialog({ section, onClose, onImport }) {
  const meta = SECTION_META[section] || SECTION_META.news
  const [tab, setTab] = useState('file')
  const [rawText, setRawText] = useState('')
  const [pTitle, setPTitle] = useState('')
  const [pSource, setPSource] = useState('')
  const [pUrl, setPUrl] = useState('')
  const [pAuthor, setPAuthor] = useState('')
  const [pDate, setPDate] = useState('')
  const [pText, setPText] = useState('')
  const [rawItems, setRawItems] = useState(null)
  const [parsedKind, setParsedKind] = useState('')
  const [feedTitle, setFeedTitle] = useState('')
  const [feedsOpml, setFeedsOpml] = useState(null)
  const [license, setLicense] = useState('unknown')
  const [origin, setOrigin] = useState('paste')
  const [parseErr, setParseErr] = useState('')
  const [notice, setNotice] = useState('')
  const [copied, setCopied] = useState('')
  const fileRef = useRef(null)

  const preview = useMemo(() => {
    if (!rawItems) return []
    return rawItems.map((r) => {
      try { return normalizeImported(r, { section, license, origin }) }
      catch (e) { return { error: e?.message || '无法解析' } }
    })
  }, [rawItems, license, origin, section])
  const validItems = preview.filter((x) => !x.error)
  const errorItems = preview.filter((x) => x.error)

  function resetParsed() {
    setRawItems(null)
    setFeedsOpml(null)
    setParsedKind('')
    setFeedTitle('')
    setParseErr('')
    setNotice('')
  }

  function applyParsed(res) {
    setParseErr('')
    setNotice('')
    if (res.kind === 'opml') {
      setFeedsOpml(res.feeds || [])
      setParsedKind('opml')
      setRawItems(null)
      return
    }
    const items = (Array.isArray(res.items) ? res.items : []).slice(0, 80)
    setRawItems(items)
    setParsedKind(res.kind)
    if (res.kind === 'feed' || res.kind === 'sync') {
      setFeedTitle(res.feed?.title || res.meta?.source || '')
      setOrigin(res.kind === 'feed' ? 'rss' : 'sync')
    } else if (res.kind === 'html' || res.kind === 'bookmarklet') {
      setFeedTitle('')
      setOrigin(res.kind)
    } else {
      setFeedTitle('')
      setOrigin('paste')
    }
    setLicense(guessLicense(res.kind, items))
    if (!items.length) setParseErr('没有识别到文章条目')
  }

  function parseFileText(text) {
    resetParsed()
    try {
      applyParsed(parseImportPayload(text))
    } catch (e) {
      setParseErr(e?.message || '解析失败')
    }
  }

  function onPickFile(e) {
    const f = e.target.files && e.target.files[0]
    if (!f) return
    if (f.size > 3 * 1024 * 1024) { setParseErr('文件过大（上限 3MB），请拆分导入或使用 NAS 同步'); return }
    const reader = new FileReader()
    reader.onload = () => {
      const text = String(reader.result || '')
      setRawText(text)
      parseFileText(text)
    }
    reader.onerror = () => setParseErr('读取文件失败')
    reader.readAsText(f)
    e.target.value = ''
  }

  function parsePasteText(override) {
    if (typeof override === 'string') setPText(override)
    resetParsed()
    try {
      const res = buildPasteItemsFrom(override != null ? override : pText)
      applyParsed(res)
      if (res.kind === 'text' || res.kind === 'html' || res.kind === 'bookmarklet') setOrigin('paste')
    } catch (e) {
      setParseErr(e?.message || '解析失败')
    }
  }

  // 使用指定文本（剪贴板）时 pText 状态可能尚未更新，单独取文本构造
  function buildPasteItemsFrom(textValue) {
    const t = String(textValue || '').trim()
    if (!t) throw new Error('请粘贴文章正文、网页 HTML 或书签脚本内容')
    let res
    try { res = parseImportPayload(t) } catch { res = { kind: 'text', items: [{ body: textToParagraphs(t) }] } }
    if (res.kind === 'opml' || res.kind === 'feed' || res.kind === 'sync') return res
    let items = (res.items || []).slice(0, 60)
    if (items.length === 1) {
      const base = items[0] || {}
      items = [{
        ...base,
        title: base.title || pTitle.trim() || '',
        source: base.source || pSource.trim() || '手工粘贴',
        sourceUrl: base.sourceUrl || pUrl.trim() || '',
        author: base.author || pAuthor.trim() || '',
        published: base.published || pDate.trim() || '',
        body: base.body && base.body.length ? base.body : textToParagraphs(t),
      }]
    }
    return { ...res, items }
  }

  async function readClipboard() {
    setParseErr('')
    try {
      if (!navigator.clipboard || !navigator.clipboard.readText) throw new Error('当前浏览器不支持读取剪贴板')
      const t = await navigator.clipboard.readText()
      if (!t.trim()) throw new Error('剪贴板为空')
      setPText(t)
      parsePasteText(t)
    } catch (e) {
      setParseErr(`无法读取剪贴板：${e?.message || '请手动粘贴到下方文本框'}`)
    }
  }

  async function copyText(text, tag) {
    try {
      await navigator.clipboard.writeText(text)
      setCopied(tag)
      setTimeout(() => setCopied(''), 1500)
    } catch {
      setParseErr('复制失败，请手动选中复制')
    }
  }

  function confirmImport() {
    if (!validItems.length) { setParseErr('没有可导入的文章：请检查正文是否为空'); return }
    const res = onImport(validItems) || { added: 0, skipped: 0 }
    if (!res.added) {
      setParseErr(`未新增：识别到的 ${validItems.length} 篇均已存在`)
      return
    }
    onClose()
  }

  const tabMeta = TABS.find((t) => t.key === tab) || TABS[0]

  return (
    <div className="rd-sheet-backdrop" onClick={onClose}>
      <div className="rd-sheet rd-imp-sheet" role="dialog" aria-label={`导入${meta.name}`} onClick={(e) => e.stopPropagation()}>
        <button className="modal-close" onClick={onClose} aria-label="关闭导入"><X size={20} /></button>
        <div className="imp-head">
          <h3>导入内容 · {meta.name}</h3>
          <p>导入的文章只保存在本机浏览器，可随时删除；请遵守原站条款与版权许可，勿再分发他人内容。</p>
        </div>
        <div className="imp-tabs" role="tablist">
          {TABS.map((t) => {
            const Icon = t.icon
            return (
              <button
                key={t.key}
                type="button"
                role="tab"
                aria-selected={tab === t.key}
                className={`imp-tab ${tab === t.key ? 'active' : ''}`}
                onClick={() => { setTab(t.key); setParseErr(''); setNotice('') }}
              ><Icon size={14} /> {t.name}</button>
            )
          })}
        </div>

        {tab === 'file' && (
          <div className="imp-pane">
            <div className="imp-row">
              <button type="button" className="rd-sheet-btn imp-upload" onClick={() => fileRef.current?.click()}>
                <Upload size={15} /> 选择文件（.xml / .opml / .json）
              </button>
              <input
                ref={fileRef}
                type="file"
                className="imp-file-input"
                accept=".xml,.rss,.atom,.opml,.json,.txt,.html,.htm"
                onChange={onPickFile}
                aria-label="选择 RSS/Atom/OPML/JSON 文件"
              />
              <span className="imp-hint">RSS/Atom 订阅源、OPML 订阅列表或 NAS 生成的 news.json</span>
            </div>
            <textarea
              className="text-input imp-xml-input"
              rows={4}
              value={rawText}
              onChange={(e) => setRawText(e.target.value)}
              placeholder="或直接粘贴 RSS / Atom / OPML / JSON 内容…"
            />
            <button type="button" className="rd-sheet-btn imp-parse-btn" onClick={() => parseFileText(rawText)}>
              <FileText size={14} /> 解析内容
            </button>
          </div>
        )}

        {tab === 'paste' && (
          <div className="imp-pane">
            <button type="button" className="rd-sheet-btn imp-clip" onClick={readClipboard}>
              <Clipboard size={15} /> 从剪贴板粘贴（书签脚本内容）
            </button>
            <div className="imp-grid">
              <label>标题<input className="text-input" value={pTitle} onChange={(e) => setPTitle(e.target.value)} placeholder="可留空，从网页/书签脚本中提取" /></label>
              <label>来源<input className="text-input" value={pSource} onChange={(e) => setPSource(e.target.value)} placeholder="如 VOA Learning English" /></label>
              <label>原文链接<input className="text-input" value={pUrl} onChange={(e) => setPUrl(e.target.value)} placeholder="https://…（可选）" /></label>
              <label>作者<input className="text-input" value={pAuthor} onChange={(e) => setPAuthor(e.target.value)} placeholder="可选" /></label>
              <label>日期<input className="text-input" value={pDate} onChange={(e) => setPDate(e.target.value)} placeholder="YYYY-MM-DD（可选）" /></label>
            </div>
            <textarea
              className="text-input imp-paste-text"
              rows={5}
              value={pText}
              onChange={(e) => setPText(e.target.value)}
              placeholder="粘贴英文正文、网页 HTML，或点击书签脚本后复制的 JSON…"
            />
            <button type="button" className="rd-sheet-btn imp-parse-paste" onClick={() => parsePasteText()}>
              <FileText size={14} /> 解析并预览
            </button>
            <p className="imp-hint">粘贴网页 HTML 或书签脚本内容时，会自动提取标题、来源、作者、日期与正文，上方留空的字段会被自动填充。</p>
          </div>
        )}

        {tab === 'how' && (
          <div className="imp-pane">
            <div className="imp-how-step">
              <b>1. 把书签脚本存为浏览器书签</b>
              <p>新建一个书签，名称随意（如「存入词海」），网址粘贴下面这段脚本。在你已订阅或可正常阅读的文章页点击它，页面正文会复制到剪贴板。</p>
              <div className="imp-bm-box">
                <textarea className="text-input imp-code" readOnly rows={4} value={BOOKMARKLET} aria-label="书签脚本代码" />
                <button type="button" className="rd-sheet-btn imp-copy-bm" onClick={() => copyText(BOOKMARKLET, 'bm')}>
                  {copied === 'bm' ? <Check size={14} /> : <Copy size={14} />} {copied === 'bm' ? '已复制' : '复制书签脚本'}
                </button>
              </div>
            </div>
            <div className="imp-how-step">
              <b>2. 回到词海导入</b>
              <p>切到「粘贴网页 / 文本」，点「从剪贴板粘贴」再点「解析并预览」，确认后导入。文章只保存在本机，可点词查义、朗读、AI 逐句讲解。</p>
            </div>
            <div className="imp-how-step">
              <b>3. 批量获取：RSS / OPML + NAS 同步</b>
              <p>VOA Learning English 等提供 RSS 的站点，可把订阅列表（OPML）或源地址交给 NAS 脚本 <code>fetch_feeds.py</code> 定时抓取，生成 <code>{meta.syncFile}</code> 后在本板块点「同步」；也可在「导入文件 / RSS」直接粘贴 RSS XML。</p>
            </div>
            <div className="imp-warn">
              <AlertTriangle size={14} />
              <span>不支持也不会提供绕过登录、付费墙或反爬的自动抓取。商业媒体文章请在你自己合法访问的页面用书签脚本/复制正文导入，仅作个人学习。</span>
            </div>
          </div>
        )}

        {feedsOpml && (
          <div className="imp-preview">
            <div className="imp-preview-head"><b>识别到 {feedsOpml.length} 个订阅源</b></div>
            <p className="imp-hint">应用离线时不能直接联网抓取 RSS。请把 OPML 交给 NAS 脚本，或在浏览器里打开源地址复制 XML 后导入：</p>
            <pre className="imp-cmd">{`python3 fetch_feeds.py --opml feeds.opml --section ${section} --out ${meta.syncFile}`}</pre>
            <div className="imp-feed-list">
              {feedsOpml.slice(0, 20).map((f) => (
                <div className="imp-feed-item" key={f.xmlUrl}>
                  <div><b>{f.title}</b>{f.category ? <small> · {f.category}</small> : null}</div>
                  <code>{f.xmlUrl}</code>
                  <button type="button" className="mini-btn" onClick={() => copyText(f.xmlUrl, f.xmlUrl)}>
                    {copied === f.xmlUrl ? <Check size={12} /> : <Copy size={12} />}
                  </button>
                </div>
              ))}
            </div>
          </div>
        )}

        {rawItems && preview.length > 0 && (
          <div className="imp-preview">
            <div className="imp-preview-head">
              <b>识别到 {preview.length} 篇</b>
              {feedTitle && <span> · {feedTitle}</span>}
              {validItems.length !== preview.length && <span> · 其中 {errorItems.length} 篇无法导入</span>}
            </div>
            {validItems.length === 1 && (
              <label className="imp-single-title">标题
                <input
                  className="text-input imp-preview-title"
                  value={rawItems[0]?.title || ''}
                  onChange={(e) => setRawItems((list) => list.map((x, i) => (i === 0 ? { ...x, title: e.target.value } : x)))}
                  placeholder="未命名文章"
                />
              </label>
            )}
            <div className="imp-preview-list">
              {preview.slice(0, 8).map((a, i) => (
                <div className="imp-preview-item" key={i}>
                  {a.error ? (
                    <span className="imp-err-line"><AlertTriangle size={12} /> {i + 1}. 无法导入：{a.error}</span>
                  ) : (
                    <>
                      <b>{a.title}</b>
                      <span>{a.source}{a.published ? ` · ${a.published}` : ''} · {a.metrics.words} 词{a.partial ? ' · 摘要/节选' : ''}</span>
                    </>
                  )}
                </div>
              ))}
              {preview.length > 8 && <div className="imp-more">… 以及另外 {preview.length - 8} 篇</div>}
            </div>
            <div className="imp-license-row">
              <label>许可 / 来源标记
                <select className="text-input imp-license" value={license} onChange={(e) => setLicense(e.target.value)}>
                  {Object.entries(LICENSE_LABELS).map(([k, v]) => <option key={k} value={k}>{v}</option>)}
                </select>
              </label>
              <button type="button" className="rd-sheet-btn imp-confirm" disabled={!validItems.length} onClick={confirmImport}>
                <Check size={15} /> 导入 {validItems.length} 篇
              </button>
            </div>
          </div>
        )}

        {parseErr && <div className="imp-error"><AlertTriangle size={14} /><span>{parseErr}</span></div>}
        {notice && <div className="imp-notice"><Info size={14} /><span>{notice}</span></div>}
      </div>
    </div>
  )
}
