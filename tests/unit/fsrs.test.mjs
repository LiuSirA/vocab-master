// FSRS 间隔重复算法单元测试（纯函数，固定时间戳，无随机）
import test from 'node:test'
import assert from 'node:assert/strict'
import {
  newCard, knownCard, retrievability, schedule, mastery, isDue, isNew, isWeak,
} from '../../src/lib/fsrs.js'

const DAY = 86400000
const T0 = 1700000000000

test('新卡片：默认字段与 isNew/isDue', () => {
  const c = newCard()
  assert.deepEqual(c, { stability: 0, difficulty: 0, reps: 0, lapses: 0, due: 0, last: 0, interval: 0 })
  assert.equal(isNew(c), true)
  assert.equal(isNew(undefined), true)
  assert.equal(isDue(c, T0), false)
  assert.equal(mastery(c), 0)
  assert.equal(isWeak(c), false)
})

test('首次评分：稳定性/难度/间隔/到期时间符合评分档位', () => {
  const c1 = schedule(newCard(), 1, T0) // 忘记
  assert.equal(c1.reps, 1)
  assert.equal(c1.lapses, 1)
  assert.equal(c1.stability, 0.6)
  assert.equal(c1.difficulty, 8)
  assert.equal(c1.interval, 1)
  assert.equal(c1.due, T0 + DAY)

  const c4 = schedule(newCard(), 4, T0) // 简单
  assert.equal(c4.stability, 4.2)
  assert.equal(c4.difficulty, 2)
  assert.equal(c4.interval, 4)
  assert.equal(c4.due, T0 + 4 * DAY)
  assert.equal(c4.lapses, 0)
})

test('再次复习：记住时稳定度上升、间隔变长；到期后 isDue 为真', () => {
  const c1 = schedule(newCard(), 3, T0) // S=2.5 → 间隔 3 天
  assert.equal(c1.stability, 2.5)
  assert.equal(c1.interval, 3)
  assert.equal(isDue(c1, T0 + 3 * DAY - 1), false)
  assert.equal(isDue(c1, T0 + 3 * DAY), true)

  const c2 = schedule(c1, 4, T0 + 3 * DAY)
  assert.equal(c2.reps, 2)
  assert.ok(c2.stability > c1.stability, `stability ${c2.stability} 应大于 ${c1.stability}`)
  assert.ok(c2.interval > c1.interval, `interval ${c2.interval} 应大于 ${c1.interval}`)
  assert.ok(c2.difficulty < c1.difficulty, '简单评分应降低难度')
  assert.equal(c2.last, T0 + 3 * DAY)
})

test('遗忘评分：稳定度大跌、难度上升、次日重来', () => {
  const c1 = schedule(newCard(), 3, T0)
  const c2 = schedule(schedule(c1, 3, T0 + DAY), 3, T0 + 2 * DAY)
  const lapsed = schedule(c2, 1, T0 + 3 * DAY)
  assert.equal(lapsed.lapses, 1)
  assert.equal(lapsed.interval, 1)
  assert.equal(lapsed.due, T0 + 4 * DAY)
  assert.ok(lapsed.stability < c2.stability, '忘记应显著降低稳定度')
  assert.ok(lapsed.difficulty > c2.difficulty, '忘记应提高难度')
  assert.ok(lapsed.stability >= 0.4, '稳定度下限 0.4')
})

test('可提取性：新卡为 0，随时间单调衰减', () => {
  const c = schedule(newCard(), 4, T0) // S=4.2
  assert.equal(retrievability(newCard(), T0), 0)
  const r0 = retrievability(c, T0)
  const r1 = retrievability(c, T0 + 2 * DAY)
  const r2 = retrievability(c, T0 + 10 * DAY)
  assert.equal(r0, 1)
  assert.ok(r1 > r2 && r2 > 0, `应单调衰减: ${r0} ${r1} ${r2}`)
  const t = 10
  assert.ok(Math.abs(r2 - Math.pow(1 + (0.9 * t) / 4.2, -1)) < 1e-12)
})

test('掌握度与难词判定：熟悉卡高分、多次遗忘判为难词', () => {
  const k = knownCard(T0)
  assert.equal(k.known, true)
  assert.equal(k.interval, 60)
  assert.equal(k.due, T0 + 60 * DAY)
  assert.ok(mastery(k) >= 60 && mastery(k) <= 100, `掌握度 ${mastery(k)}`)
  assert.equal(isWeak(k), false)
  assert.equal(isDue(k, T0 + 59 * DAY), false)
  assert.equal(isDue(k, T0 + 60 * DAY), true)

  // 新学一次且记住：掌握度不高，判为难词（<40）
  const once = schedule(newCard(), 3, T0)
  assert.ok(mastery(once) < 40, `一次性卡片掌握度 ${mastery(once)}`)
  assert.equal(isWeak(once), true)

  // 遗忘两次必为难词
  const twice = { ...once, lapses: 2 }
  assert.equal(isWeak(twice), true)
})

test('稳定度封顶 365 天，重复熟练学习不会溢出', () => {
  let c = schedule(newCard(), 4, T0)
  for (let i = 1; i <= 30; i++) c = schedule(c, 4, T0 + i * 30 * DAY)
  assert.ok(c.stability <= 365, `stability=${c.stability}`)
  assert.ok(c.interval <= 365, `interval=${c.interval}`)
  assert.ok(Number.isFinite(c.due))
})
