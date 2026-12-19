// 词汇水平评测算法单元测试（CEFR 分层抽样 → 猜测率校正 → Wilson 区间 → 连续通过定级）
import test from 'node:test'
import assert from 'node:assert/strict'
import { LEVELS, generateTest, evaluate, ALGORITHM } from '../../src/lib/assessment.js'

const answersFor = (spec) => {
  const out = []
  for (const [lv, k, n] of spec) {
    for (let i = 0; i < n; i++) out.push({ level: lv, correct: i < k })
  }
  return out
}

test('抽题：6 个级别 × 5 题，每题 4 个选项且包含正确答案', () => {
  const qs = generateTest()
  assert.equal(qs.length, ALGORITHM.totalQuestions)
  assert.equal(qs.length, 30)
  for (const lv of LEVELS) {
    assert.equal(qs.filter((q) => q.level === lv).length, 5, `${lv} 应有 5 题`)
  }
  for (const q of qs) {
    assert.equal(q.options.length, 4)
    assert.ok(q.options.some((o) => o.zh === q.answer), `正确答案应出现在选项中: ${q.word}`)
    assert.equal(new Set(q.options.map((o) => o.zh)).size, 4, '选项不应重复')
  }
})

test('全对：定级 C2，估算 7000 词，整体正确率 100%', () => {
  const r = evaluate(answersFor(LEVELS.map((lv) => [lv, 5, 5])))
  assert.equal(r.level, 'C2')
  assert.equal(r.vocabEstimate, 7000)
  assert.deepEqual(r.vocabRange, [6000, 8000])
  assert.equal(r.overallAcc, 100)
  assert.equal(r.totalQuestions, 30)
  assert.equal(r.confidence, '较高')
  for (const l of r.levels) {
    assert.equal(l.observed, 100)
    assert.equal(l.mastery, 100)
    assert.ok(l.ciLo <= l.observed && l.observed <= l.ciHi)
  }
})

test('部分通过：A1/A2 全对、B1 三对二错（校正后 47% < 60%）→ 定级 B1', () => {
  // B1: 3/5 观察 60%，校正 (0.6-0.25)/0.75 = 46.7% 未过阈值
  const r = evaluate(answersFor([['A1', 5, 5], ['A2', 5, 5], ['B1', 3, 5], ['B2', 0, 5], ['C1', 0, 5], ['C2', 0, 5]]))
  assert.equal(r.level, 'B1')
  assert.deepEqual(r.vocabRange, [2000, 3000])
  assert.equal(r.vocabEstimate, 2500)
  const b1 = r.levels.find((l) => l.level === 'B1')
  assert.equal(b1.observed, 60)
  assert.equal(b1.mastery, 47)
  assert.equal(r.confidence, '较低') // 整体 13/30，样本偏少区间较宽
})

test('猜测率校正：只答对 1/4 仍视为 0 掌握，未通过任何级别', () => {
  // 每级 5 题，只对 1 题（20%）低于猜测率 25% → 校正为 0
  const r = evaluate(answersFor(LEVELS.map((lv) => [lv, 1, 5])))
  assert.equal(r.level, 'A1')
  assert.equal(r.vocabRange[0], 1000) // 未过任何级别时按 A1 档估算
  assert.equal(r.levels[0].mastery, 0)
})

test('全部答错：定级 A1、低正确率、置信区间不越界', () => {
  const r = evaluate(answersFor(LEVELS.map((lv) => [lv, 0, 5])))
  assert.equal(r.level, 'A1')
  assert.equal(r.overallAcc, 0)
  assert.equal(r.confidence, '较高')
  for (const l of r.levels) {
    assert.ok(l.ciLo >= 0 && l.ciHi <= 100 && l.ciLo <= l.observed && l.observed <= l.ciHi)
  }
})

test('样本分布更稳时区间更窄：置信度随证据增加', () => {
  const small = evaluate(answersFor([['A1', 5, 5], ['A2', 5, 5], ['B1', 0, 5], ['B2', 0, 5], ['C1', 0, 5], ['C2', 0, 5]]))
  const wide = evaluate(answersFor([['A1', 1, 1], ['A2', 1, 1], ['B1', 0, 1], ['B2', 0, 1], ['C1', 0, 1], ['C2', 0, 1]]))
  const width = (ci) => ci[1] - ci[0]
  assert.ok(width(small.ci) < width(wide.ci), `小样本区间 ${wide.ci} 应更宽`)
})
