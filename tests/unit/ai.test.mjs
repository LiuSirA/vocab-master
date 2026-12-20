// AI 纯函数核心单元测试：提示词、本地引擎、结构化解析、SSE 与用量
import test from 'node:test'
import assert from 'node:assert/strict'
import {
  AI_STYLES, styleInfo, ENGINE_VERSION, CONFUSABLES, localMnemonic, splitWord, syllables,
  buildMessages, buildDistractorMessages, buildStoryMessages, buildDiagnosisMessages,
  parseMnemonic, parseDistractorText, cleanText, normalizeContent, normalizeUsage,
  estimateTokens, splitSseLines, parseSseLine, shortHash,
  buildExplainMessages, parseExplainText, localExplainText, normalizeSentence,
} from '../../src/lib/aiCore.js'

test('五种风格齐全且 styleInfo 兜底', () => {
  assert.equal(AI_STYLES.length, 5)
  assert.deepEqual(AI_STYLES.map((s) => s.key), ['root', 'sound', 'story', 'confuse', 'sentences'])
  assert.equal(styleInfo('confuse').label, '易混辨析')
  assert.equal(styleInfo('unknown').key, 'root')
  assert.ok(ENGINE_VERSION >= 2)
})

test('提示词：包含风格固定标签、单词信息与自定义要求', () => {
  const word = { w: 'focus', t: ['v. 集中；n. 焦点'], ph: 'ˈfəʊkəs', exs: [['Focus on your goal.', '专注于你的目标。']] }
  const msgs = buildMessages(word, 'root', '例句贴近考试')
  assert.equal(msgs.length, 2)
  assert.equal(msgs[0].role, 'system')
  for (const tag of ['【记忆方法】', '【同根联想】', '【易混辨析】', '【场景例句】']) {
    assert.ok(msgs[0].content.includes(tag), `缺少标签 ${tag}`)
  }
  assert.ok(msgs[0].content.includes('例句贴近考试'))
  assert.ok(msgs[1].content.includes('focus') && msgs[1].content.includes('专注于你的目标'))

  const sound = buildMessages(word, 'sound')[0].content
  assert.ok(sound.includes('【谐音联想】') && sound.includes('【拼读记忆】'))
  const sentences = buildMessages(word, 'sentences')[0].content
  assert.ok(sentences.includes('【场景例句】') && sentences.includes('3 个不同场景'))
  // 自定义提示词截断 300 字
  const long = buildMessages(word, 'root', '甲'.repeat(500))[0].content
  assert.ok(long.includes('甲'.repeat(300)) && !long.includes('甲'.repeat(301)))
})

test('其他任务提示词：干扰项、词串故事、学习诊断', () => {
  const d = buildDistractorMessages({ w: 'focus', t: ['v. 集中'] })
  assert.ok(d[0].content.includes('3 个') && d[1].content.includes('focus'))
  const s = buildStoryMessages([{ w: 'focus', t: ['v. 集中'] }, { w: 'goal', t: ['n. 目标'] }])
  assert.ok(s[0].content.includes('80-120') && s[1].content.includes('focus') && s[1].content.includes('goal'))
  const g = buildDiagnosisMessages('【学习统计】已学 10 词')
  assert.ok(g[0].content.includes('改进建议') && g[1].content.includes('已学 10 词'))
})

test('词形拆分置信度：命中词根为 high，弱前缀为 low，无拆分为空', () => {
  assert.deepEqual(splitWord('transport'), { seq: ['trans-（跨越/转移）', 'port（搬运）'], confidence: 'high' })
  assert.equal(splitWord('predict').confidence, 'high')
  assert.equal(splitWord('return').confidence, 'low')
  assert.deepEqual(splitWord('focus').seq, [])
  assert.equal(CONFUSABLES.affect.with, 'effect')
  assert.ok(syllables('environment').length >= 2)
})

test('本地离线引擎：词根风格含核心释义与拼读分块，并可关联同根词', () => {
  const idx = new Map([
    ['transport', { w: 'transport', t: ['n. 运输'] }],
    ['portable', { w: 'portable', t: ['adj. 便携的'] }],
  ])
  const word = { w: 'transport', t: ['n. 运输；v. 运送'], ph: 'trænsˈpɔːt', exs: [['Public transport is cheap.', '公共交通很便宜。']] }
  const txt = localMnemonic(word, { index: idx })
  for (const tag of ['【核心释义】', '【拼读分块】', '【词形拆分】', '【同根联想】', '【场景例句】', '【说明】']) {
    assert.ok(txt.includes(tag), `缺少 ${tag}`)
  }
  assert.ok(txt.includes('portable'))
  assert.ok(txt.includes('命中词根'))
  assert.ok(txt.includes('不联网'))
})

test('本地离线引擎：各风格输出对应标签且不编造谐音', () => {
  const word = { w: 'affect', t: ['v. 影响'], exs: [['Smoking affects health.', '吸烟影响健康。']] }
  const sound = localMnemonic(word, { style: 'sound' })
  assert.ok(sound.includes('【谐音联想（规则提示）】') && sound.includes('不会编造谐音'))
  const confuse = localMnemonic(word, { style: 'confuse' })
  assert.ok(confuse.includes('【易混辨析】') && confuse.includes('effect'))
  const sentences = localMnemonic({
    ...word,
    exs: [['A affects B.', '甲影响乙。'], ['B affects C.', '乙影响丙。']],
  }, { style: 'sentences', extraExamples: [['C affects D.', '丙影响丁。']] })
  assert.ok(sentences.includes('1) A affects B.') && sentences.includes('3) C affects D.'))
  const story = localMnemonic(word, { style: 'story' })
  assert.ok(story.includes('【场景例句】') && story.includes('OpenAI 兼容服务'))
})

test('结构化解析：按【标签】分段、支持多行正文、无标签时退回编号分点或单段', () => {
  const secs = parseMnemonic('【记忆方法】trans- 跨越 + port 搬运\n第二行补充\n【场景例句】Public transport is cheap.\n公共交通很便宜。')
  assert.equal(secs.length, 2)
  assert.equal(secs[0].title, '记忆方法')
  assert.equal(secs[0].body, 'trans- 跨越 + port 搬运\n第二行补充')
  assert.equal(secs[1].title, '场景例句')
  const numbered = parseMnemonic('1. 词根：trans 跨越\n2. 例句：Transport is easy.')
  assert.equal(numbered.length, 2)
  assert.equal(numbered[0].title, '要点 1')
  const plain = parseMnemonic('**只记得这个词** 与 focus 有关')
  assert.equal(plain.length, 1)
  assert.equal(plain[0].title, '')
  assert.equal(plain[0].body, '只记得这个词 与 focus 有关')
})

test('cleanText 去除 Markdown 标记但保留标签与正文', () => {
  assert.equal(cleanText('## 标题\n**加粗** `code`'), '标题\n加粗 code')
  assert.equal(cleanText('【记忆方法】abc'), '【记忆方法】abc')
  assert.equal(cleanText(null), '')
})

test('干扰项解析：去编号/项目符号/引号，顿号拆分并最多保留 3 条', () => {
  assert.deepEqual(parseDistractorText('1. 影响\n2. 「效果」\n- 结果；效果'), ['影响', '效果', '结果；效果'])
  assert.deepEqual(parseDistractorText('温暖、寒冷、干燥、潮湿'), ['温暖', '寒冷', '干燥'])
  assert.deepEqual(parseDistractorText('\n\n'), [])
})

test('normalizeContent 兼容字符串、数组与对象 content', () => {
  assert.equal(normalizeContent('abc'), 'abc')
  assert.equal(normalizeContent([{ type: 'text', text: 'ab' }, 'cd', { content: 'ef' }]), 'abcdef')
  assert.equal(normalizeContent({ text: 'xy' }), 'xy')
  assert.equal(normalizeContent(null), '')
})

test('SSE 解析：增量、忽略 reasoning_content、识别 usage 与 [DONE]', () => {
  const chunk = 'data: ' + JSON.stringify({ choices: [{ delta: { content: '你好', reasoning_content: '内部思考' } }] })
  const p = parseSseLine(chunk)
  assert.equal(p.delta, '你好')
  assert.equal(p.reasoning, '内部思考')
  assert.equal(parseSseLine('data: [DONE]').done, true)
  assert.equal(parseSseLine(': keep-alive'), null)
  assert.equal(parseSseLine('data: {bad json').invalid, true)
  const u = parseSseLine('data: ' + JSON.stringify({ choices: [], usage: { prompt_tokens: 1, completion_tokens: 2, total_tokens: 3 } }))
  assert.deepEqual(u.usage, { prompt_tokens: 1, completion_tokens: 2, total_tokens: 3 })

  const { lines, rest } = splitSseLines('data: a\r\n\ndata: b\n残行')
  assert.deepEqual(lines, ['data: a', '', 'data: b'])
  assert.equal(rest, '残行')
})

test('用量归一化与 token 估算', () => {
  const real = normalizeUsage({ prompt_tokens: 12, completion_tokens: 30, total_tokens: 42 }, 'x')
  assert.deepEqual(real, { prompt: 12, completion: 30, total: 42, estimated: false })
  const est = normalizeUsage(null, '你好世界abcd', '提示词')
  assert.equal(est.estimated, true)
  assert.ok(est.total > 0 && est.completion > 0 && est.prompt > 0)
  assert.equal(normalizeUsage(null, '你好世界').prompt, 0)
  assert.ok(estimateTokens('中文测试') >= 4)
  assert.ok(estimateTokens('a'.repeat(40)) === 10)
  assert.equal(shortHash('abc'), shortHash('abc'))
  assert.notEqual(shortHash('abc'), shortHash('abd'))
})


test('逐句讲解：提示词限定四段结构并带上下文', () => {
  const msgs = buildExplainMessages({
    sentence: '  The  crow  tried   everything.  ',
    prev: 'A crow was thirsty.',
    next: 'At last it flew away.',
    title: 'The Crow and the Pitcher', titleZh: '乌鸦和水罐', author: '伊索',
  })
  assert.equal(msgs.length, 2)
  assert.equal(msgs[0].role, 'system')
  for (const tag of ['【直译】', '【结构】', '【词汇】', '【点拨】']) assert.ok(msgs[0].content.includes(tag), `缺少标签 ${tag}`)
  const u = msgs[1].content
  assert.ok(u.includes('《乌鸦和水罐》（The Crow and the Pitcher）') && u.includes('伊索'))
  assert.ok(u.includes('上一句：A crow was thirsty.') && u.includes('下一句：At last it flew away.'))
  assert.ok(u.includes('本句：The crow tried everything.'))
  assert.equal(normalizeSentence(' a\n b  c '), 'a b c')
  assert.ok(buildExplainMessages({ sentence: 'Hi.' })[1].content.includes('上一句：（无）'))
})

test('逐句讲解：解析【标签】分段与纯文本兜底', () => {
  const secs = parseExplainText('【直译】乌鸦口渴了。\n【结构】主语 + 谓语。\n【词汇】crow = 乌鸦\n【点拨】注意并列。')
  assert.deepEqual(secs.map((s) => s.title), ['直译', '结构', '词汇', '点拨'])
  assert.equal(secs[0].body, '乌鸦口渴了。')
  const plain = parseExplainText('这是一段没有标签的讲解。')
  assert.equal(plain.length, 1)
  assert.equal(plain[0].title, '讲解')
  assert.deepEqual(parseExplainText(''), [])
})

test('逐句讲解：本地离线降级给出重点词汇与句式提示', () => {
  const dict = {
    crow: { w: 'crow', ph: 'krəʊ', t: ['n. 乌鸦'] },
    pitcher: { w: 'pitcher', ph: 'ˈpɪtʃə', t: ['n. 水罐；投手'] },
    water: { w: 'water', ph: 'ˈwɔːtə', t: ['n. 水'] },
  }
  const text = localExplainText('The crow saw a pitcher, which held a little water.', (w) => dict[w] || null)
  assert.ok(text.includes('【重点词汇】') && text.includes('crow /krəʊ/：n. 乌鸦'))
  assert.ok(text.includes('pitcher') && text.includes('水罐'))
  assert.ok(text.includes('【句式提示】') && text.includes('定语）从句'))
  assert.ok(text.includes('【说明】') && text.includes('OpenAI 兼容服务'))
  const secs = parseExplainText(text)
  assert.deepEqual(secs.map((s) => s.title), ['重点词汇', '句式提示', '说明'])
  // 无词典命中时仍有可读提示
  const none = localExplainText('Zzzz qqqq.', () => null)
  assert.ok(none.includes('本句没有需要特别标注的词汇'))
  const passive = localExplainText('The door was opened by a tall man with a long coat and an old hat.', () => null)
  assert.ok(passive.includes('被动语态'))
})
