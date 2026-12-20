// 外部内容导入纯函数单元测试：HTML 清洗、RSS/Atom/OPML 解析、书签脚本 JSON、规范化与去重
import test from 'node:test'
import assert from 'node:assert/strict'
import {
  BOOKMARKLET, LICENSE_LABELS, MAX_BODY_CHARS, MAX_IMPORTED, decodeEntities, stripHtml, htmlToParagraphs,
  textToParagraphs, parseDate, parseFeed, parseOpml, extractFromHtml, parseImportPayload, normalizeImported,
  mergeImported, syncDataToImported, dedupKey, safeUrl,
} from '../../src/lib/feed.js'

const RSS = `<?xml version="1.0" encoding="UTF-8"?>
<rss version="2.0" xmlns:content="http://purl.org/rss/1.0/modules/content/" xmlns:dc="http://purl.org/dc/elements/1.1/">
  <channel>
    <title>VOA Learning English</title>
    <link>https://learningenglish.voanews.com</link>
    <description>Learning English news</description>
    <item>
      <title><![CDATA[How Do You Make a Difference?]]></title>
      <link>https://learningenglish.voanews.com/a/difference/123.html</link>
      <guid isPermaLink="false">voa-123</guid>
      <pubDate>Fri, 18 Dec 2026 12:00:00 GMT</pubDate>
      <dc:creator>Anna Smith</dc:creator>
      <category>As It Is</category>
      <description><![CDATA[<p>First paragraph from the summary.</p>]]></description>
      <content:encoded><![CDATA[<p>First <b>paragraph</b> of the story with enough words to read.</p><p>Second paragraph &amp; more details to make this a full article body for testing purposes.</p><p>Third paragraph adds a little more length so the item is not marked as a short abstract, and it keeps going with additional sentences to comfortably exceed the short-summary threshold used by the importer. This sentence exists only to extend the test fixture beyond that threshold so the item is treated as a full article rather than an abstract.</p><script>bad()</script>]]></content:encoded>
    </item>
    <item>
      <title>Short Item</title>
      <link>https://learningenglish.voanews.com/a/short/124.html</link>
      <description>Only a short summary is provided here.</description>
    </item>
  </channel>
</rss>`

const ATOM = `<?xml version="1.0" encoding="utf-8"?>
<feed xmlns="http://www.w3.org/2005/Atom">
  <title>NASA Science</title>
  <link href="https://science.nasa.gov/" rel="alternate" type="text/html"/>
  <entry>
    <title>New Telescope Image</title>
    <link rel="alternate" type="text/html" href="https://science.nasa.gov/telescope"/>
    <id>urn:uuid:abc-1</id>
    <updated>2026-12-19T08:30:00Z</updated>
    <author><name>NASA Team</name></author>
    <summary><![CDATA[A short summary of the telescope image.]]></summary>
    <content type="html"><![CDATA[<p>Paragraph one about the telescope.</p><p>Paragraph two with details.</p>]]></content>
    <category term="Astronomy">Astronomy</category>
  </entry>
</feed>`

const OPML = `<?xml version="1.0"?>
<opml version="2.0"><head><title>My Feeds</title></head><body>
  <outline text="News">
    <outline type="rss" text="VOA Learning English" title="VOA Learning English" xmlUrl="https://learningenglish.voanews.com/podcast/?zoneId=4456" htmlUrl="https://learningenglish.voanews.com"/>
    <outline text="VOA Duplicate" xmlUrl="https://learningenglish.voanews.com/podcast/?zoneId=4456"/>
  </outline>
  <outline text="Science">
    <outline type="rss" text="NASA" xmlUrl="https://science.nasa.gov/feed/"/>
  </outline>
</body></opml>`

test('实体解码与 HTML 清洗：CDATA、转义 HTML、脚本去除、分段', () => {
  assert.equal(decodeEntities('A &amp; B &#8212; &#x4E2D;'), 'A & B — 中')
  assert.equal(stripHtml('<p>Hello&nbsp;<b>world</b></p><script>alert(1)</script><p>Next</p>'), 'Hello world\n\nNext')
  assert.deepEqual(htmlToParagraphs('<p>One</p><ul><li>Two</li></ul><br>Three'), ['One', 'Two', 'Three'])
  assert.deepEqual(htmlToParagraphs('&lt;p&gt;Escaped &lt;b&gt;HTML&lt;/b&gt;&lt;/p&gt;&lt;p&gt;Next&lt;/p&gt;'), ['Escaped HTML', 'Next'])
  assert.deepEqual(textToParagraphs('Line one.\n\nLine two.\n\n\nLine three.'), ['Line one.', 'Line two.', 'Line three.'])
  assert.deepEqual(textToParagraphs('Short line one\nShort line two'), ['Short line one', 'Short line two'])
})

test('RSS 2.0 解析：标题/链接/作者/日期/正文段落与摘要标记', () => {
  const { feed, items } = parseFeed(RSS)
  assert.equal(feed.title, 'VOA Learning English')
  assert.equal(items.length, 2)
  const a = items[0]
  assert.equal(a.title, 'How Do You Make a Difference?')
  assert.equal(a.sourceUrl, 'https://learningenglish.voanews.com/a/difference/123.html')
  assert.equal(a.guid, 'voa-123')
  assert.equal(a.author, 'Anna Smith')
  assert.equal(a.publishedDate, '2026-12-18')
  assert.equal(a.source, 'VOA Learning English')
  assert.equal(a.body.length, 3)
  assert.equal(a.body[0], 'First paragraph of the story with enough words to read.')
  assert.equal(a.body[1], 'Second paragraph & more details to make this a full article body for testing purposes.')
  assert.ok(!a.body.join(' ').includes('bad()'))
  assert.equal(a.partial, false)
  assert.deepEqual(a.categories, ['As It Is'])
  const b = items[1]
  assert.equal(b.title, 'Short Item')
  assert.deepEqual(b.body, ['Only a short summary is provided here.'])
  assert.equal(b.partial, true)
})

test('Atom 解析：link href、author/name、updated、content/summary', () => {
  const { feed, items } = parseFeed(ATOM)
  assert.equal(feed.title, 'NASA Science')
  assert.equal(items.length, 1)
  const a = items[0]
  assert.equal(a.title, 'New Telescope Image')
  assert.equal(a.sourceUrl, 'https://science.nasa.gov/telescope')
  assert.equal(a.guid, 'urn:uuid:abc-1')
  assert.equal(a.author, 'NASA Team')
  assert.equal(a.publishedDate, '2026-12-19')
  assert.equal(a.body.length, 2)
  assert.match(a.body[0], /telescope/)
  assert.match(a.summary, /short summary/)
  assert.deepEqual(a.categories, ['Astronomy'])
})

test('OPML 解析：嵌套分类与 URL 去重', () => {
  const feeds = parseOpml(OPML)
  assert.equal(feeds.length, 2)
  assert.equal(feeds[0].title, 'VOA Learning English')
  assert.equal(feeds[0].category, 'News')
  assert.equal(feeds[0].xmlUrl, 'https://learningenglish.voanews.com/podcast/?zoneId=4456')
  assert.equal(feeds[1].title, 'NASA')
  assert.equal(feeds[1].category, 'Science')
})

test('日期解析：RFC822、ISO、纯日期与非法值', () => {
  assert.equal(parseDate('Fri, 18 Dec 2026 12:00:00 GMT').iso, '2026-12-18')
  assert.equal(parseDate('2026-12-19T08:30:00Z').iso, '2026-12-19')
  assert.equal(parseDate('2026-12-20').iso, '2026-12-20')
  assert.equal(parseDate('not a date').iso, '')
})

test('网页 HTML 提取：og 元信息与 article 正文', () => {
  const page = `<!doctype html><html><head>
    <title>Fallback Title</title>
    <meta property="og:title" content="Article Title">
    <meta property="og:site_name" content="Example News">
    <meta name="author" content="Jane Doe">
    <meta property="article:published_time" content="2026-12-17T09:00:00Z">
    <link rel="canonical" href="https://example.com/story/1">
  </head><body><nav>Menu</nav><article><h1>Article Title</h1><p>First body paragraph with enough words.</p><p>Second body paragraph.</p></article><footer>Footer</footer></body></html>`
  const a = extractFromHtml(page)
  assert.equal(a.title, 'Article Title')
  assert.equal(a.source, 'Example News')
  assert.equal(a.author, 'Jane Doe')
  assert.equal(a.sourceUrl, 'https://example.com/story/1')
  assert.equal(a.publishedDate, '2026-12-17')
  assert.deepEqual(a.body, ['First body paragraph with enough words.', 'Second body paragraph.'])
})

test('parseImportPayload 识别 RSS / Atom / OPML / HTML / 书签脚本 JSON / 纯文本 / 同步文件', () => {
  assert.equal(parseImportPayload(RSS).kind, 'feed')
  assert.equal(parseImportPayload(ATOM).items.length, 1)
  assert.equal(parseImportPayload(OPML).kind, 'opml')
  assert.equal(parseImportPayload(OPML).feeds.length, 2)
  const plain = parseImportPayload('Paragraph one.\n\nParagraph two.')
  assert.equal(plain.kind, 'text')
  assert.deepEqual(plain.items[0].body, ['Paragraph one.', 'Paragraph two.'])
  const html = parseImportPayload('<!doctype html><html><body><main><h1>T</h1><p>Body text here.</p></main></body></html>')
  assert.equal(html.kind, 'html')
  assert.equal(html.items[0].title, 'T')
  const bm = parseImportPayload(JSON.stringify({
    title: 'Bookmark Title', url: 'https://example.com/a', source: 'Example', author: 'Bob',
    published: '2026-12-16', html: '<article><p>Saved <b>paragraph</b>.</p><p>Another one.</p></article>',
  }))
  assert.equal(bm.kind, 'bookmarklet')
  assert.equal(bm.items[0].title, 'Bookmark Title')
  assert.equal(bm.items[0].sourceUrl, 'https://example.com/a')
  assert.deepEqual(bm.items[0].body, ['Saved paragraph.', 'Another one.'])
  const sync = parseImportPayload(JSON.stringify({ version: 1, articles: [{ title: 'X', body: ['Hello world'] }] }))
  assert.equal(sync.kind, 'sync')
  assert.equal(sync.items.length, 1)
  assert.throws(() => parseImportPayload(''), /内容为空/)
  assert.throws(() => parseImportPayload('{bad json'), /JSON 解析失败/)
  assert.match(BOOKMARKLET, /^javascript:/)
  assert.match(BOOKMARKLET, /navigator\.clipboard\.writeText/)
})

test('规范化：ID 稳定、指标估算、许可与 URL 校验、截断与空正文报错', () => {
  const raw = {
    title: '  Test <b>Title</b>  ', source: 'VOA Learning English', sourceUrl: 'https://example.com/x',
    author: 'Anna', publishedDate: '2026-12-18', body: ['<p>Hello world.</p>', 'This is a second paragraph with words.'],
    summary: 'Summary', license: 'public-domain', origin: 'rss', partial: false,
  }
  const a = normalizeImported(raw, { section: 'news', now: 1000 })
  assert.match(a.id, /^imp-[a-z0-9]+$/)
  assert.equal(a.section, 'news')
  assert.equal(a.form, 'news')
  assert.equal(a.title, 'Test Title')
  assert.equal(a.license, 'public-domain')
  assert.equal(a.metrics.words, 9)
  assert.ok(a.metrics.minutes >= 1)
  assert.ok(['A2', 'B1', 'B2', 'C1', 'C2'].includes(a.level))
  assert.deepEqual(a.translation, [])
  assert.deepEqual(a.notes, [])
  assert.equal(a.origin, 'rss')
  const b = normalizeImported({ ...raw, title: 'Test Title', body: ['Hello world.', 'This is a second paragraph with words.'] }, { section: 'news', now: 2000 })
  assert.equal(a.id, b.id)
  assert.notEqual(dedupKey({ sourceUrl: 'https://example.com/x/' }), dedupKey({ sourceUrl: 'https://example.com/y' }))
  const badUrl = normalizeImported({ title: 'T', body: ['Some words here'], sourceUrl: 'javascript:alert(1)' }, { section: 'science' })
  assert.equal(badUrl.sourceUrl, '')
  assert.equal(safeUrl('javascript:alert(1)'), '')
  assert.equal(normalizeImported({ title: 'T', body: ['Some words'], license: 'bogus' }).license, 'unknown')
  assert.throws(() => normalizeImported({ title: 'Empty', body: [] }), /正文为空/)
  assert.throws(() => normalizeImported({ title: 'No English', body: ['12345 67890'] }), /没有英文单词/)
  const long = normalizeImported({ title: 'Long', body: ['word '.repeat(MAX_BODY_CHARS / 4)] }, { section: 'news' })
  assert.equal(long.truncated, true)
  assert.ok(long.body.join(' ').length <= MAX_BODY_CHARS + 2)
})

test('mergeImported：按链接/标题去重、按日期倒序、上限淘汰', () => {
  const mk = (title, url, date) => normalizeImported({ title, sourceUrl: url, publishedDate: date, body: [`${title} body text here.`] }, { section: 'news' })
  const a = mk('A', 'https://e.com/a', '2026-12-15')
  const b = mk('B', 'https://e.com/b', '2026-12-18')
  const c = mk('C', 'https://e.com/c', '2026-12-20')
  const r1 = mergeImported([], [a, b, a])
  assert.equal(r1.added, 2)
  assert.equal(r1.skipped, 1)
  const r2 = mergeImported(r1.articles, [b, c])
  assert.equal(r2.added, 1)
  assert.equal(r2.skipped, 1)
  assert.deepEqual(r2.articles.map((x) => x.title), ['C', 'B', 'A'])
  const r3 = mergeImported(r2.articles, [], { max: 2 })
  assert.equal(r3.articles.length, 2)
  assert.equal(r3.dropped, 1)
  assert.ok(MAX_IMPORTED >= 60)
  assert.ok(LICENSE_LABELS['public-domain'])
})

test('syncDataToImported：同步文件格式校验与无效条目跳过', () => {
  const data = { version: 1, articles: [
    { title: 'Good', source: 'VOA Learning English', sourceUrl: 'https://example.com/1', publishedDate: '2026-12-18', body: ['A good body paragraph.'], license: 'public-domain' },
    { title: 'Bad', body: [] },
    { title: 'No English', body: ['12345'] },
  ] }
  const r = syncDataToImported(data, { section: 'science' })
  assert.equal(r.items.length, 1)
  assert.equal(r.invalid, 2)
  assert.equal(r.items[0].section, 'science')
  assert.equal(r.items[0].origin, 'sync')
  assert.equal(r.items[0].license, 'public-domain')
  assert.throws(() => syncDataToImported({ foo: 1 }), /articles 数组/)
})
