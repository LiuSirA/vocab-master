// 学习诊断单元测试：聚合统计、难词排序、规则建议与发送摘要
import test from 'node:test'
import assert from 'node:assert/strict'
import { buildDiagnosis, lastNDays } from '../../src/lib/diagnosis.js'

const NOW = new Date(2026, 11, 20, 10, 0, 0).getTime()
const DAY = 86400000

function fmt(d) {
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`
}
const TODAY = fmt(new Date(NOW))
const YDAY = fmt(new Date(NOW - DAY))

test('lastNDays：返回连续 n 天并含今天', () => {
  const days = lastNDays(7, NOW)
  assert.equal(days.length, 7)
  assert.equal(days[6], TODAY)
  assert.equal(days[5], YDAY)
})

test('聚合统计：已学/掌握/难词/到期与近 7 天正确率', () => {
  const progress = {
    alpha: { stability: 60, difficulty: 2, reps: 10, lapses: 0, due: NOW + DAY, last: NOW - DAY, interval: 60, known: true },
    beta: { stability: 1, difficulty: 8, reps: 2, lapses: 3, due: NOW - DAY, last: NOW - 2 * DAY, interval: 1 },
    gamma: { stability: 2, difficulty: 7, reps: 1, lapses: 0, due: NOW - 1000, last: NOW - DAY, interval: 2 },
    untouched: { stability: 0, difficulty: 0, reps: 0, lapses: 0, due: 0, last: 0, interval: 0 },
  }
  const daily = {
    [TODAY]: { new: 10, review: 10, correct: 16, total: 20, speak: 2 },
    [YDAY]: { new: 5, review: 5, correct: 8, total: 10 },
    '2000-01-01': { total: 99, correct: 99 }, // 不在近 7 天
  }
  const speak = { total: 5, best: 88, days: {} }
  const words = [
    { w: 'beta', t: ['n. 测试乙'] },
    { w: 'gamma', t: ['n. 测试丙'] },
    { w: 'alpha', t: ['adj. 测试甲'] },
  ]
  const d = buildDiagnosis({ progress, daily, speak, streak: { current: 4, last: TODAY }, goal: 30, words, examFull: '大学英语四级', now: NOW })
  assert.equal(d.studied, 3)
  assert.equal(d.mastered, 1)
  assert.equal(d.masteredPct, 33)
  assert.equal(d.weakCount, 2)
  assert.equal(d.dueNow, 2)
  assert.equal(d.last7.total, 30)
  assert.equal(d.last7.correct, 24)
  assert.equal(d.last7.accuracy, 80)
  assert.equal(d.last7.studyDays, 2)
  assert.equal(d.last7.speak, 2)
  assert.equal(d.streakDays, 4)
  // 难词按遗忘次数优先：beta(3) 在 gamma(0) 前，并带出释义
  assert.equal(d.weakTop[0].w, 'beta')
  assert.equal(d.weakTop[0].meaning, 'n. 测试乙')
  assert.equal(d.weakTop[1].w, 'gamma')
  assert.equal(d.weakTop[0].lapses, 3)
  assert.ok(d.suggestions.some((s) => s.includes('难词') && s.includes('2 个')))
  assert.ok(d.suggestions.some((s) => s.includes('连续打卡 4 天')))
  assert.ok(d.suggestions.length <= 4)
  assert.ok(d.summaryText.includes('已学 3 词') && d.summaryText.includes('难词 2 词'))
  assert.ok(d.summaryText.includes('beta（n. 测试乙）'))
  assert.ok(d.summaryText.includes('近 7 天学习 30 词次') && d.summaryText.includes('正确率 80%'))
  assert.ok(!d.summaryText.includes('2000-01-01'))
  assert.ok(!d.summaryText.includes('stability'))
})

test('规则建议：低正确率、到期超目标、无口语记录', () => {
  const progress = {
    a: { stability: 1, difficulty: 8, reps: 1, lapses: 0, due: NOW - 1000, last: NOW - DAY, interval: 1 },
    b: { stability: 1, difficulty: 8, reps: 1, lapses: 0, due: NOW - 1000, last: NOW - DAY, interval: 1 },
  }
  const days = lastNDays(3, NOW)
  const daily = {}
  for (const d of days) daily[d] = { total: 7, correct: 3 } // 近 7 天 21 次，43%
  const r = buildDiagnosis({ progress, daily, speak: { total: 0 }, streak: { current: 0 }, goal: 1, words: [], now: NOW })
  assert.equal(r.last7.accuracy, 43)
  assert.ok(r.suggestions.some((s) => s.includes('正确率 43%') && s.includes('偏低')))
  assert.ok(r.suggestions.some((s) => s.includes('今天有 2 个词到期') && s.includes('超过每日目标 1')))
  // 已学 2 < 10，不出现口语建议
  assert.ok(!r.suggestions.some((s) => s.includes('口语跟读')))
})

test('空进度：给出起步建议且不报错', () => {
  const d = buildDiagnosis({ now: NOW })
  assert.equal(d.studied, 0)
  assert.equal(d.weakCount, 0)
  assert.equal(d.suggestions.length, 1)
  assert.ok(d.suggestions[0].includes('还没有学习记录'))
  assert.ok(d.summaryText.includes('已学 0 词'))
})
