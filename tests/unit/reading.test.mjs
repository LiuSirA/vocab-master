// 阅读模块纯函数与数据完整性单元测试
import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import {
  LEVELS, FORMS, THEMES, REGIONS, ERAS, SORTS, LENGTH_TIERS,
  labelOf, lengthTier, wordKey, tokens, tokenize, wordForms, isCovered,
  articleText, calcMetrics, calcCoverage, estimateLevel, estimateMinutes,
  bankStats, collectionProgress, overallStats, filterArticles, sortArticles, splitSentences,
  readingSummary, filterImported,
} from '../../src/lib/reading.js'

const READ = JSON.parse(fs.readFileSync(new URL('../../src/data/reading.json', import.meta.url), 'utf8'))
const ARTICLES = READ.articles

test('分词与词形还原：缩写、不规则变化、比较级、双写辅音', () => {
  assert.equal(wordKey('Don’t'), "don't")
  assert.deepEqual(tokens("It's a well-known fact, isn't it?"), ["It's", 'a', 'well-known', 'fact', "isn't", 'it'])
  const segs = tokenize('Hello, world! It’s fine.')
  assert.equal(segs.filter((s) => s.type === 'word').length, 4)
  assert.equal(segs.filter((s) => s.type === 'text').map((s) => s.text).join(''), ', !  .')
  assert.ok(wordForms('was').includes('be'))
  assert.ok(wordForms('children').includes('child'))
  assert.ok(wordForms("isn't").includes('is') && wordForms("isn't").includes('be'))
  assert.ok(wordForms("I've").includes('i'))
  assert.ok(wordForms('stopped').includes('stop'))
  assert.ok(wordForms('sitting').includes('sit'))
  assert.ok(wordForms('larger').includes('large'))
  assert.ok(wordForms('largest').includes('large'))
  assert.ok(wordForms('gentlemen').includes('gentleman'))
  assert.ok(wordForms('shone').includes('shine'))
  assert.ok(wordForms('mattresses').includes('mattress'))
})

test('isCovered：功能词恒已知、词库变形匹配、连字符复合词逐段判断', () => {
  const bank = new Set(['fox', 'grapes', 'stop', 'child', 'large'])
  assert.equal(isCovered('of', bank), true)          // 功能词，不依赖词库
  assert.equal(isCovered('was', new Set()), true)    // be 的变形
  assert.equal(isCovered("don't", bank), true)       // 缩写
  assert.equal(isCovered('foxes', bank), true)       // 规则复数
  assert.equal(isCovered('stopped', bank), true)
  assert.equal(isCovered('children', bank), true)
  assert.equal(isCovered('larger', bank), true)
  assert.equal(isCovered('fox-grapes', bank), true)
  assert.equal(isCovered('fox-wolves', bank), false)
  assert.equal(isCovered('famished', bank), false)
  assert.equal(isCovered('', bank), false)
})

test('calcMetrics：词数、去重、句长、长句占比、词形多样性', () => {
  const m = calcMetrics(['The cat sat. The cat ran fast!', 'A short one?'])
  assert.equal(m.words, 10)
  assert.equal(m.uniqueWords, 8)
  assert.equal(m.sentences, 3)
  assert.equal(m.longSentences, 0)
  assert.equal(m.longPct, 0)
  assert.ok(m.avgSentenceLen > 3 && m.avgSentenceLen < 4.5)
  assert.ok(m.ttr >= 0.8)
  const empty = calcMetrics([])
  assert.deepEqual([empty.words, empty.sentences, empty.avgSentenceLen, empty.ttr], [0, 0, 0, 0])
})

test('calcCoverage：按词库集合计算覆盖率', () => {
  const sets = { cet4: new Set(['cat', 'sat']), cet6: new Set(['cat', 'sat', 'ran']) }
  const cov = calcCoverage(['The cat sat on the mat.'], sets)
  // 功能词 the/on 视为已知；cat/sat 在四级内；mat 不在
  assert.ok(cov.cet4 > 0.6 && cov.cet4 < 1)
  assert.ok(cov.cet6 >= cov.cet4)
})

test('estimateLevel：覆盖优先、诗歌/早期英语直接挑战、短寓言下调', () => {
  const easy = { words: 80, avgSentenceLen: 12, longPct: 0, coverage: { cet4: 0.97, cet6: 0.98 } }
  assert.equal(estimateLevel(easy, { form: 'fable' }), 'A2')
  assert.equal(estimateLevel({ ...easy, words: 1200 }, { form: 'short' }), 'A2')
  assert.equal(estimateLevel(easy, { form: 'poem' }), 'C2')
  assert.equal(estimateLevel(easy, { era: 'early' }), 'C2')
  assert.equal(estimateLevel(easy, { levelOverride: 'B2', form: 'poem' }), 'B2')
  const hard = { words: 1500, avgSentenceLen: 38, longPct: 0.55, coverage: { cet4: 0.86, cet6: 0.88 } }
  assert.equal(estimateLevel(hard, { form: 'novel', era: '19c' }), 'C2')
  // 同级文本：句长越长分数越高（高一级或同级的单调性）
  const mid = { words: 800, avgSentenceLen: 19, longPct: 0.2, coverage: { cet4: 0.9, cet6: 0.91 } }
  const rank = { A2: 0, B1: 1, B2: 2, C1: 3, C2: 4 }
  const lv1 = estimateLevel({ ...mid, form: 'short', era: '20c' }, {})
  const lv2 = estimateLevel({ ...mid, avgSentenceLen: 24, form: 'short', era: '20c' }, {})
  assert.ok(rank[lv2] >= rank[lv1])
})

test('时长估算、个人生词率与文章文本合并', () => {
  assert.equal(estimateMinutes(0), 1)
  assert.equal(estimateMinutes(56), 1)
  assert.equal(estimateMinutes(240), 2)
  const art = { body: ['The fox saw ripe grapes. He jumped, but could not reach them.'] }
  assert.ok(articleText(art).includes('grapes'))
  const st = bankStats(art, new Set(['fox', 'grape', 'jump', 'reach']))
  assert.equal(st.total, 12)
  assert.ok(st.rate > 0 && st.rate < 100)
  assert.ok(st.unknownWords.includes('ripe') || st.unknownWords.includes('saw'))
  const st2 = bankStats(art, new Set())
  assert.equal(st2.unknown, st2.total - st2.known)
  assert.ok(st2.rate >= st.rate)
})

test('合集进度与总览统计', () => {
  const arts = [
    { id: 'a1', collection: 'c1', metrics: { words: 100 } },
    { id: 'a2', collection: 'c1', metrics: { words: 240 } },
    { id: 'a3', collection: null, metrics: { words: 130 } },
  ]
  const cols = [{ key: 'c1', name: '合集一', desc: '' }, { key: 'c2', name: '空合集', desc: '' }]
  const prog = collectionProgress(arts, cols, { a1: { done: true, at: 1 } })
  assert.equal(prog.length, 1)            // 空合集不显示
  assert.equal(prog[0].total, 2)
  assert.equal(prog[0].done, 1)
  const ov = overallStats(arts, { a1: { done: true, at: 1 }, a2: { done: true, at: 2 } })
  assert.deepEqual({ total: ov.total, done: ov.done, words: ov.words, minutes: ov.minutes }, { total: 3, done: 2, words: 340, minutes: 3 })
})

test('筛选：难度/体裁/题材/地区/时代/合集/篇幅/未读/搜索可叠加', () => {
  const arts = [
    { id: '1', title: 'The Fox and the Grapes', titleZh: '狐狸和葡萄', author: 'Aesop', authorZh: '伊索', work: '', workZh: '', level: 'A2', form: 'fable', themes: ['wisdom'], region: 'ancient', era: 'ancient', collection: 'aesop', metrics: { words: 56 } },
    { id: '2', title: 'The Tell-Tale Heart', titleZh: '泄密的心', author: 'Edgar Allan Poe', authorZh: '爱伦·坡', work: '', workZh: '', level: 'B2', form: 'short', themes: ['mystery', 'society'], region: 'america', era: '19c', collection: null, metrics: { words: 2146 } },
    { id: '3', title: 'Alice', titleZh: '爱丽丝', author: 'Lewis Carroll', authorZh: '卡罗尔', work: 'Alice’s Adventures in Wonderland', workZh: '爱丽丝漫游奇境', level: 'B2', form: 'novel', themes: ['fantasy'], region: 'britain', era: '19c', collection: null, metrics: { words: 2143 } },
  ]
  const done = { '2': { done: true, at: 1 } }
  const ids = (f, d = done) => filterArticles(arts, f, d).map((a) => a.id)
  assert.deepEqual(ids({}), ['1', '2', '3'])
  assert.deepEqual(ids({ level: 'B2' }), ['2', '3'])
  assert.deepEqual(ids({ level: 'B2', form: 'novel' }), ['3'])
  assert.deepEqual(ids({ theme: 'society' }), ['2'])
  assert.deepEqual(ids({ region: 'britain', era: '19c' }), ['3'])
  assert.deepEqual(ids({ collection: 'aesop' }), ['1'])
  assert.deepEqual(ids({ length: 'micro' }), ['1'])      // 56 词 → 微篇
  assert.deepEqual(ids({ length: 'short' }), [])
  assert.deepEqual(ids({ length: 'long' }), ['2', '3'])
  assert.deepEqual(ids({ unread: true }), ['1', '3'])
  assert.deepEqual(ids({ query: '爱伦' }), ['2'])
  assert.deepEqual(ids({ query: 'wonderland' }), ['3'])
  assert.deepEqual(ids({ query: 'aesop' }), ['1'])
  assert.deepEqual(ids({ level: 'B2', unread: true }), ['3'])
  assert.deepEqual(ids({ level: 'C2' }), [])
})

test('排序：默认保持原序、篇幅短→长、生词率低→高', () => {
  const arts = [{ id: 'b', metrics: { words: 500 } }, { id: 'a', metrics: { words: 900 } }, { id: 'c', metrics: { words: 100 } }]
  assert.deepEqual(sortArticles(arts, 'default').map((a) => a.id), ['b', 'a', 'c'])
  assert.deepEqual(sortArticles(arts, 'short').map((a) => a.id), ['c', 'b', 'a'])
  const rates = { a: 3, b: 12, c: 7 }
  assert.deepEqual(sortArticles(arts, 'unknown', (x) => rates[x.id]).map((a) => a.id), ['a', 'c', 'b'])
  assert.deepEqual(arts.map((a) => a.id), ['b', 'a', 'c'])   // 不修改原数组
})

test('栏目常量完整且篇幅分档正确', () => {
  assert.equal(LEVELS.length, 5)
  assert.equal(FORMS.length, 6)
  assert.equal(REGIONS.length, 4)
  assert.equal(ERAS.length, 4)
  assert.equal(SORTS.length, 3)
  assert.equal(LENGTH_TIERS.length, 4)
  assert.equal(labelOf(LEVELS, 'C2'), '挑战')
  assert.equal(labelOf(FORMS, 'nope'), 'nope')
  assert.equal(lengthTier(56), 'micro')
  assert.equal(lengthTier(401), 'short')
  assert.equal(lengthTier(900), 'short')
  assert.equal(lengthTier(901), 'medium')
  assert.equal(lengthTier(2146), 'long')
})

test('分句 splitSentences：缩写/引号/省略号不误切、保留原文', () => {
  const s = 'Mr. Smith went to St. Louis. He said, "Really?" Then he left! Wait... what happened? (It was 3.5 p.m. on Jan. 1, 2020.)'
  const arr = splitSentences(s)
  assert.ok(arr.includes('Mr. Smith went to St. Louis.'), JSON.stringify(arr))
  assert.ok(arr.includes('He said, "Really?"'), JSON.stringify(arr))
  assert.ok(arr.includes('Then he left!'), JSON.stringify(arr))
  assert.ok(arr.some((x) => x.includes('3.5 p.m. on Jan. 1, 2020.')), JSON.stringify(arr))
  assert.equal(arr.join(' ').replace(/\s+/g, ' '), s.replace(/\s+/g, ' '))
  assert.deepEqual(splitSentences(''), [])
  assert.deepEqual(splitSentences('  Hello\nworld  '), ['Hello\nworld'])
  // 全部篇目分句后不丢文本
  for (const a of ARTICLES) {
    for (const p of a.body) {
      const norm = p.replace(/\s+/g, ' ').trim()
      assert.equal(splitSentences(p).join(' ').replace(/\s+/g, ' ').trim(), norm, `${a.id} 分句丢文本`)
    }
  }
})

test('阅读统计：按天时长、连续天数、读完篇数（含导入）', () => {
  const now = new Date(2026, 11, 20, 12, 0, 0).getTime()
  const r = {
    time: { '2026-12-20': 600, '2026-12-19': 300, '2026-12-18': 120, '2026-12-16': 60, bad: 50 },
    done: { 'aesop-fox-grapes': { done: true }, 'imp-1': { done: true }, x: {} },
  }
  const s = readingSummary(r, now)
  assert.equal(s.totalSec, 1080)
  assert.equal(s.totalMin, 18)
  assert.equal(s.days, 4)
  assert.equal(s.todayMin, 10)
  assert.equal(s.weekMin, 18)
  assert.equal(s.streak, 3)
  assert.equal(s.doneCount, 2)
  assert.equal(s.classicsDone, 1)
  assert.equal(s.importedDone, 1)
  assert.equal(readingSummary({ time: { '2026-12-19': 120 } }, now).streak, 1)
  assert.equal(readingSummary({ time: { '2026-12-17': 120 } }, now).streak, 0)
  assert.equal(readingSummary({}, now).totalMin, 0)
})

test('导入文章筛选与排序：来源、已读状态、关键词、最新/最早', () => {
  const list = [
    { id: 'a', title: 'Alpha Story', source: 'VOA', author: 'Ann', summary: 'fox', publishedDate: '2026-12-18', importedAt: 1000 },
    { id: 'b', title: 'Beta Report', source: 'NASA', author: 'Bob', summary: 'mars', publishedDate: '2026-12-20', importedAt: 2000 },
    { id: 'c', title: 'Gamma Note', source: 'VOA', author: 'Cid', summary: 'moon', publishedDate: '2026-12-19', importedAt: 3000 },
  ]
  const done = { b: { done: true } }
  assert.deepEqual(filterImported(list, {}, done).map((a) => a.id), ['b', 'c', 'a'])
  assert.deepEqual(filterImported(list, { sort: 'old' }, done).map((a) => a.id), ['a', 'c', 'b'])
  assert.deepEqual(filterImported(list, { source: 'VOA' }, done).map((a) => a.id), ['c', 'a'])
  assert.deepEqual(filterImported(list, { status: 'unread' }, done).map((a) => a.id), ['c', 'a'])
  assert.deepEqual(filterImported(list, { status: 'done' }, done).map((a) => a.id), ['b'])
  assert.deepEqual(filterImported(list, { query: 'MARS', source: 'NASA', status: 'done' }, done).map((a) => a.id), ['b'])
  assert.deepEqual(filterImported(list, { query: 'zzz' }, done), [])
})

test('reading.json 数据完整性：40 篇公版名著全本、字段齐全、译文分段对齐', () => {
  assert.equal(READ.version, 1)
  assert.equal(READ.sections[0].key, 'classics')
  assert.equal(ARTICLES.length, 40)
  const ids = new Set()
  let words = 0
  const levelCount = {}
  for (const a of ARTICLES) {
    assert.ok(!ids.has(a.id), `重复 id ${a.id}`)
    ids.add(a.id)
    assert.equal(a.section, 'classics')
    assert.equal(a.license, 'Public Domain')
    assert.ok(a.title && a.titleZh && a.author && a.authorZh && a.summary, `${a.id} 缺少元数据`)
    assert.ok(a.source && /project gutenberg/i.test(a.source), `${a.id} 缺少来源`)
    assert.ok(/^https:\/\/www\.gutenberg\.org\/ebooks\/\d+/.test(a.sourceUrl), `${a.id} 来源链接无效`)
    assert.ok(a.body.length >= 1 && a.translation.length === a.body.length, `${a.id} 译文段落数不一致`)
    assert.ok(a.body.every((p) => p.trim().length > 0))
    assert.ok(a.translation.every((p) => String(p).trim().length > 0))
    assert.ok(a.notes.length >= 5, `${a.id} 重点词不足`)
    assert.ok(a.notes.every((n) => n.w && n.t), `${a.id} 重点词缺释义`)
    assert.ok(a.hard.length >= 1, `${a.id} 缺少难句注解`)
    assert.ok(a.hard.every((h) => h.en && h.zh))
    assert.ok(LEVELS.some((l) => l.key === a.level), `${a.id} 难度非法`)
    assert.ok(FORMS.some((f) => f.key === a.form), `${a.id} 体裁非法`)
    assert.ok(THEMES.some((t) => t.key === a.themes?.[0]), `${a.id} 题材非法`)
    assert.ok(REGIONS.some((r) => r.key === a.region), `${a.id} 地区非法`)
    assert.ok(ERAS.some((e) => e.key === a.era), `${a.id} 时代非法`)
    const m = a.metrics
    assert.ok(m.words > 0 && m.words === tokens(articleText(a)).length, `${a.id} 词数不一致`)
    assert.ok(m.minutes >= 1)
    for (const k of ['cet4', 'cet6', 'ielts', 'toefl', 'primary', 'junior', 'senior']) {
      assert.ok(typeof m.coverage[k] === 'number' && m.coverage[k] >= 0 && m.coverage[k] <= 1, `${a.id} 覆盖率 ${k}`)
    }
    levelCount[a.level] = (levelCount[a.level] || 0) + 1
    words += m.words
  }
  assert.ok(words > 500000, `总词数偏少：${words}`)
  // 各难度档均有篇目，且以人工复核覆盖自动估算的篇目保留 levelAuto 供对照
  for (const l of LEVELS) assert.ok(levelCount[l.key] >= 1, `难度 ${l.key} 没有篇目`)
  assert.ok(levelCount.A2 >= 5 && levelCount.B1 >= 6 && levelCount.B2 >= 6 && levelCount.C1 >= 5, JSON.stringify(levelCount))
  assert.ok(ARTICLES.some((a) => a.level !== a.levelAuto), '应存在人工复核修正的难度')
  // 合集与词表
  assert.deepEqual(READ.collections.map((c) => c.key), ['aesop', 'andersen', 'grimm'])
  const collCount = {}
  for (const a of ARTICLES) if (a.collection) collCount[a.collection] = (collCount[a.collection] || 0) + 1
  assert.deepEqual(collCount, { aesop: 10, andersen: 3, grimm: 4 }, '合集篇数应与说明一致')
  // 新增篇目覆盖：更多寓言/格林童话/短篇及公版来源链接
  for (const id of ['aesop-crow-pitcher', 'grimm-little-red-cap', 'grimm-hansel-gretel', 'ohenry-after-twenty-years', 'saki-story-teller', 'london-to-build-fire', 'andersen-emperor-clothes',
    'sewell-black-beauty', 'conan-doyle-scandal-bohemia', 'conan-doyle-red-headed-league', 'conan-doyle-blue-carbuncle', 'conan-doyle-speckled-band',
    'wells-time-machine', 'stevenson-jekyll-hyde', 'baum-wizard-oz']) {
    assert.ok(ARTICLES.some((a) => a.id === id), `缺少篇目 ${id}`)
  }
  assert.ok(ARTICLES.some((a) => /ebooks\/2429/.test(a.sourceUrl)), '缺少杰克·伦敦来源链接')
  // 完整版新作与补齐：主要短篇/中篇不再标节选，福尔摩斯与黑骏马为完整全文
  for (const id of ['maupassant-necklace', 'london-to-build-fire', 'carroll-alice-ch1', 'austen-pride-ch1', 'dickens-carol-stave1', 'shelley-frankenstein-ch5', 'stevenson-treasure-ch1',
    'sewell-black-beauty', 'conan-doyle-scandal-bohemia', 'conan-doyle-red-headed-league', 'conan-doyle-blue-carbuncle', 'conan-doyle-speckled-band',
    'wells-time-machine', 'stevenson-jekyll-hyde', 'baum-wizard-oz']) {
    const a = ARTICLES.find((x) => x.id === id)
    assert.ok(a && a.excerpt === false, `${id} 应为完整版`)
  }
  assert.ok(ARTICLES.find((a) => a.id === 'sewell-black-beauty').metrics.words > 50000, '黑骏马应为全本')
  assert.ok(ARTICLES.find((a) => a.id === 'conan-doyle-scandal-bohemia').metrics.words > 7000, '福尔摩斯应为完整短篇')
  assert.ok(ARTICLES.find((a) => a.id === 'austen-pride-ch1').metrics.words > 120000, '傲慢与偏见应为全本')
  assert.ok(ARTICLES.every((a) => a.excerpt === false), '不应再有节选篇目')
  assert.ok(Object.keys(READ.glossary).length > 100)
  const g = Object.values(READ.glossary)[0]
  assert.ok(g && typeof g.t === 'string' && g.t.length > 0)
})
