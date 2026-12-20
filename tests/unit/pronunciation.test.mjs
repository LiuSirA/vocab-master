// 可选音素级评测（档位3）前端纯函数单测：结果归一化兜底、降级安全性。
// pronunciation.js 顶层 import remote.js，后者对 Node 环境有 typeof window 保护，可安全导入。
import test from 'node:test'
import assert from 'node:assert/strict'
import { normalizeAssessmentResult } from '../../src/lib/pronunciation.js'

test('归一化：完整结果字段齐全，分数四舍五入', () => {
  const r = normalizeAssessmentResult({
    score: 88.4, accuracy: 90.2, fluency: 86, prosodic: 87,
    reliable: true, reasons: [], phonemeErrorRate: 0.05,
    wordsWithErrors: [{ word: 'the', expected: 'ðə' }],
    transcript: 'the', feedback: 'Good', language: 'en',
  })
  assert.equal(r.score, 88)
  assert.equal(r.accuracy, 90)
  assert.equal(r.fluency, 86)
  assert.equal(r.prosodic, 87)
  assert.equal(r.reliable, true)
  assert.equal(r.phonemeErrorRate, 0.05)
  assert.equal(r.wordsWithErrors.length, 1)
  assert.equal(r.transcript, 'the')
})

test('归一化：reliable=false 时保留原因，供前端提示而非直接展示分数', () => {
  const r = normalizeAssessmentResult({ score: 60, reliable: false, reasons: ['recording too short'] })
  assert.equal(r.reliable, false)
  assert.deepEqual(r.reasons, ['recording too short'])
})

test('归一化：缺失/非法字段兜底，保证前端渲染不崩', () => {
  const r = normalizeAssessmentResult({ score: 'bad', accuracy: null })
  assert.equal(r.score, null)
  assert.equal(r.accuracy, null)
  assert.equal(r.reliable, true) // 未明确 false 视为可靠
  assert.deepEqual(r.wordsWithErrors, [])
  assert.deepEqual(r.reasons, [])
  assert.equal(normalizeAssessmentResult(null), null)
})

test('归一化：NaN/Infinity 不进入 UI', () => {
  const r = normalizeAssessmentResult({ score: NaN, accuracy: Infinity, fluency: -1 })
  assert.equal(r.score, null)
  assert.equal(r.accuracy, null)
  assert.equal(r.fluency, null)
})

test('归一化：逐音素错读明细（phones）随错词一并透传', () => {
  const r = normalizeAssessmentResult({
    score: 23, reliable: false,
    reasons: ['录音与目标单词/句子不匹配，可能读成了别的词'],
    wordsWithErrors: [
      { word: 'the', expected: 'ðə', heard: 'də', position: 0, confidence: 0.47,
        phones: [{ expected: 'ð', heard: 'd', confidence: 0.81 }] },
    ],
  })
  assert.equal(r.wordsWithErrors[0].phones.length, 1)
  assert.equal(r.wordsWithErrors[0].phones[0].expected, 'ð')
  assert.equal(r.wordsWithErrors[0].phones[0].heard, 'd')
  assert.equal(r.reliable, false)
  assert.equal(r.reasons.length, 1)
})
