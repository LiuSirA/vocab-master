// 口语对话核心纯函数单元测试：场景完整性、分支匹配、本地推进、AI 提示词、评论拆分、ASR 通道
import test from 'node:test'
import assert from 'node:assert/strict'
import {
  SCENARIOS, DIFFICULTIES, scenarioStats, getScenario, matchBranch, localReply,
  openingTurn, buildConversationMessages, splitCoachReply, pickAsrChannel, ASR_CHANNEL_LABEL,
} from '../../src/lib/conversation.js'

test('场景脚本：至少 8 个、等级齐全、结构合法', () => {
  const st = scenarioStats()
  assert.ok(st.total >= 8, `场景过少：${st.total}`)
  assert.ok(st.byLevel.A2 >= 1 && st.byLevel.B1 >= 1 && st.byLevel.B2 >= 1)
  assert.equal(DIFFICULTIES.length, 3)
  const ids = new Set()
  for (const s of SCENARIOS) {
    assert.ok(s.id && s.title && s.emoji && s.desc, `场景缺字段：${s.id}`)
    assert.ok(!ids.has(s.id), `重复 id：${s.id}`)
    ids.add(s.id)
    assert.ok(s.turns[s.start], `${s.id} 缺少 start 节点`)
    const keys = Object.keys(s.turns)
    for (const k of keys) {
      const node = s.turns[k]
      assert.ok(node.bot, `${s.id}.${k} 缺 bot`)
      for (const b of node.branches || []) {
        assert.ok(keys.includes(b.to) || b.to === 'end', `${s.id}.${k} 分支指向不存在的 ${b.to}`)
      }
      if (node.default) assert.ok(keys.includes(node.default) || node.default === 'end', `${s.id}.${k} 默认指向不存在的 ${node.default}`)
    }
  }
})

test('getScenario 兜底到首个场景', () => {
  assert.equal(getScenario('not-exist').id, SCENARIOS[0].id)
  assert.equal(getScenario('cafe').id, 'cafe')
})

test('matchBranch：关键词命中、无命中走 default、无 default 返回 null', () => {
  const cafe = getScenario('cafe')
  assert.equal(matchBranch(cafe, 'greet', 'I would like a latte please'), 'size')
  assert.equal(matchBranch(cafe, 'greet', 'Can I see the menu?'), 'menu')
  assert.equal(matchBranch(cafe, 'greet', 'hello there'), cafe.turns.greet.default)
  assert.equal(matchBranch(cafe, 'pay', 'anything'), 'end')
  assert.equal(matchBranch(cafe, 'pay'), 'end')
  assert.equal(matchBranch(cafe, 'unknown-node', 'x'), null)
})

test('localReply：开场与推进、结束节点、hints 携带', () => {
  const cafe = getScenario('cafe')
  const open = openingTurn(cafe)
  assert.equal(open.nodeId, 'greet')
  assert.ok(open.reply.includes('cafe'))
  assert.ok(open.hints.length >= 1)
  const r1 = localReply(cafe, 'greet', 'a coffee please')
  assert.equal(r1.nodeId, 'size')
  assert.equal(r1.done, false)
  assert.ok(r1.reply.includes('size'))
  const end = localReply(cafe, 'pay', 'thank you')
  assert.equal(end.nodeId, 'end')
  assert.equal(end.done, true)
  assert.ok(end.reply.includes('See you'))
})

test('每个场景都能从开场走到 end（分支完整性）', () => {
  for (const s of SCENARIOS) {
    let node = openingTurn(s)
    let guard = 0
    while (!node.done && guard++ < 30) {
      // 用该节点第一条 hints 或 default 触发推进
      const hint = node.hints?.[0] || ''
      node = localReply(s, node.nodeId, hint)
    }
    assert.equal(node.done, true, `场景 ${s.id} 无法结束（可能死循环）`)
    assert.ok(guard < 30, `场景 ${s.id} 步数过多`)
  }
})

test('AI 提示词：角色/难度/场景/纠错开关与历史截断', () => {
  const cafe = getScenario('cafe')
  const history = Array.from({ length: 20 }, (_, i) => ({ role: i % 2 ? 'assistant' : 'user', content: 'msg' + i }))
  const msgs = buildConversationMessages({ scenario: cafe, difficulty: 'B2', history, userText: 'I want coffee', correction: true })
  assert.equal(msgs[0].role, 'system')
  assert.ok(msgs[0].content.includes('B2'))
  assert.ok(msgs[0].content.includes('咖啡馆'))
  assert.ok(msgs[0].content.includes('点评'))
  assert.ok(msgs.length <= 14, `历史未截断：${msgs.length}`)
  assert.equal(msgs[msgs.length - 1].content, 'I want coffee')
  const noCorrection = buildConversationMessages({ difficulty: 'A2', userText: 'hi', correction: false })
  assert.ok(noCorrection[0].content.includes('不要输出中文点评'))
})

test('splitCoachReply：中英拆分与无点评兜底', () => {
  const a = splitCoachReply('Sure, here is your coffee.\n点评：可以说 Here you are 更自然。')
  assert.equal(a.speech, 'Sure, here is your coffee.')
  assert.ok(a.correction.includes('Here you are'))
  const b = splitCoachReply('Great job! Keep going.')
  assert.equal(b.correction, '')
  assert.ok(b.speech.includes('Great job'))
  const c = splitCoachReply('Nice.\nTip: Try "I would like" instead of "I want".')
  assert.equal(c.speech, 'Nice.')
  assert.ok(c.correction.includes('I would like'))
})

test('pickAsrChannel：hub > browser > text，标签齐全', () => {
  assert.equal(pickAsrChannel({ hubAsr: true, browserAsr: true }), 'hub')
  assert.equal(pickAsrChannel({ hubAsr: false, browserAsr: true }), 'browser')
  assert.equal(pickAsrChannel({ hubAsr: false, browserAsr: false }), 'text')
  assert.equal(pickAsrChannel(), 'text')
  for (const k of ['hub', 'browser', 'text']) assert.ok(ASR_CHANNEL_LABEL[k])
})
