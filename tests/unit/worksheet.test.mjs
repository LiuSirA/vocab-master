// 错词专项练习单单元测试：数据生成、确定性、答案、HTML 转义
import test from 'node:test'
import assert from 'node:assert/strict'
import { buildWorksheet, buildWorksheetHtml, escapeHtml } from '../../src/lib/worksheet.js'

const WORDS = [
  { w: 'abandon', ph: 'əˈbændən', t: ['v. 放弃；抛弃'], exs: [['They had to abandon the plan.', '他们不得不放弃计划。']] },
  { w: 'focus', ph: 'ˈfəʊkəs', t: ['v. 集中；n. 焦点'], exs: [['Focus on your goal.', '专注于你的目标。']] },
  { w: 'benefit', ph: 'ˈbenɪfɪt', t: ['n. 好处；v. 有益'], exs: [['Exercise benefits health.', '运动有益健康。']] },
  { w: 'curious', ph: 'ˈkjʊəriəs', t: ['adj. 好奇的'], exs: [['The sentence has no target word.', '这句话没有目标词。']] },
]

test('练习单数据：题量、选项与答案、例句填空', () => {
  const d = buildWorksheet(WORDS, { examName: '大学英语四级', dateStr: '2026-12-20' })
  assert.equal(d.count, 4)
  assert.equal(d.items[0].word, 'abandon')
  assert.equal(d.items[0].blank, 'They had to ______ the plan.')
  assert.equal(d.items[1].blank, '______ on your goal.')
  // 例句中没有目标词时退回造句提示
  assert.ok(d.items[3].blank.includes('写一个英文句子'))
  assert.equal(d.items[3].ex, '')
  // 选择题每题 4 个不重复选项，恰有一个正确，answer 指向正确项
  for (const q of d.quiz) {
    assert.equal(q.options.length, 4)
    assert.equal(new Set(q.options.map((o) => o.text)).size, 4)
    assert.equal(q.options.filter((o) => o.correct).length, 1)
    assert.equal(q.options[q.answer].correct, true)
  }
})

test('确定性：相同输入生成完全一致的结果', () => {
  const a = buildWorksheet(WORDS, { examName: 'CET4' })
  const b = buildWorksheet(WORDS, { examName: 'CET4' })
  assert.deepEqual(a, b)
  const reversed = buildWorksheet([...WORDS].reverse())
  assert.equal(reversed.quiz.length, 4)
  assert.equal(reversed.items[0].word, 'curious')
})

test('数量上限与空输入', () => {
  const many = Array.from({ length: 15 }, (_, i) => ({ w: 'word' + i, t: ['n. 释义' + i] }))
  assert.equal(buildWorksheet(many).count, 10)
  assert.equal(buildWorksheet([]), null)
  assert.equal(buildWorksheet([{ w: 'x' }]), null)
})

test('HTML：转义、含答案与打印入口', () => {
  assert.equal(escapeHtml('<b>a & "b"</b>'), '&lt;b&gt;a &amp; &quot;b&quot;&lt;/b&gt;')
  const words = [{ w: 'focus', ph: 'ˈfəʊkəs', t: ['v. 集中 <重要>'], exs: [['Focus on <goal>.', '专注目标 & 计划。']] }]
  const html = buildWorksheetHtml(words, { examName: '四级', dateStr: '2026-12-20' })
  assert.ok(html.startsWith('<!doctype html>'))
  assert.ok(html.includes('错词专项练习单'))
  assert.ok(html.includes('window.print()'))
  assert.ok(html.includes('参考答案'))
  assert.ok(html.includes('&lt;重要&gt;') && html.includes('&lt;goal&gt;'))
  assert.ok(!html.includes('v. 集中 <重要>'))
  assert.ok(html.includes('四级 · 2026-12-20 · 共 1 词'))
  assert.equal(buildWorksheetHtml([], {}), '')
})
