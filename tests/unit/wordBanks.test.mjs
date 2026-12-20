// 词库归属标签单元测试：四六级措辞、跨库归属与学段折叠
import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import { BANK_BITS, buildBankBits, wordBanksFromBits } from '../../src/lib/wordBanks.js'

const KEYS = ['primary', 'junior', 'senior', 'cet4', 'cet6', 'ielts', 'toefl']
const banks = {}
for (const k of KEYS) banks[k] = JSON.parse(fs.readFileSync(new URL(`../../src/data/${k}.json`, import.meta.url), 'utf8'))
const bits = buildBankBits(banks)
const labels = (w) => wordBanksFromBits(bits.get(w) || 0).map((b) => b.label)
const tags = (w) => wordBanksFromBits(bits.get(w) || 0)

test('跨词库归属：四级词汇 100% 被六级收录，命中时只标四级大纲并附说明', () => {
  const c4 = banks.cet4.words.map((w) => w.w.toLowerCase())
  const c6 = new Set(banks.cet6.words.map((w) => w.w.toLowerCase()))
  assert.ok(c4.every((w) => c6.has(w)), '四级词应全部出现在六级词库')
  // 任取一个四级词：出现「四级大纲」，不出现「六级新增」，且 note 提示六级亦收录
  const sample = tags('abandon')
  assert.ok(sample.some((t) => t.label === '四级大纲'))
  assert.ok(!sample.some((t) => t.label === '六级新增'))
  assert.equal(sample.find((t) => t.key === 'cet4').note, '六级大纲亦收录')
})

test('六级新增：只出现在六级的词标「六级新增」，不进四级', () => {
  const only6 = banks.cet6.words.map((w) => w.w.toLowerCase()).filter((w) => bits.get(w) === (bits.get(w) & ~BANK_BITS.cet4))
  assert.ok(only6.length > 1000, `六级新增数量偏少：${only6.length}`)
  const w = only6[0]
  const ls = labels(w)
  assert.ok(ls.includes('六级新增'), `${w} 应标六级新增`)
  assert.ok(!ls.includes('四级大纲'), `${w} 不应标四级大纲`)
  assert.ok(!ls.some((x) => x === '四级大纲' || x.startsWith('六级词库')))
  const only6Plain = only6.find((x) => !(bits.get(x) & (BANK_BITS.ielts | BANK_BITS.toefl | BANK_BITS.primary | BANK_BITS.junior | BANK_BITS.senior)))
  assert.ok(only6Plain, '应存在仅属六级新增的词')
  assert.deepEqual(labels(only6Plain), ['六级新增'])
})

test('雅思/托福标为词库覆盖，不冒充官方大纲', () => {
  const w = banks.toefl.words.map((x) => x.w.toLowerCase()).find((x) => bits.get(x) & BANK_BITS.toefl)
  assert.ok(w)
  const t = tags(w).find((x) => x.key === 'toefl')
  assert.equal(t.label, '托福词库')
  assert.match(t.title, /开源/)
  const wi = banks.ielts.words.map((x) => x.w.toLowerCase()).find((x) => bits.get(x) & BANK_BITS.ielts)
  assert.equal(tags(wi).find((x) => x.key === 'ielts').label, '雅思词库')
})

test('中小学按最高学段只显示一个', () => {
  // 找一个同时属于小学和初中的词，应只显示初中词库
  const w = banks.primary.words.map((x) => x.w.toLowerCase())
    .find((x) => (bits.get(x) & BANK_BITS.primary) && (bits.get(x) & BANK_BITS.junior) && !(bits.get(x) & BANK_BITS.senior))
  assert.ok(w, '应存在同时属于小学与初中的词')
  const k12 = tags(w).filter((t) => t.tone === 'k12')
  assert.equal(k12.length, 1)
  assert.equal(k12[0].label, '初中词库')
  // 高中词优先于初中/小学
  const hs = banks.senior.words.map((x) => x.w.toLowerCase()).find((x) => bits.get(x) & BANK_BITS.junior)
  assert.ok(hs)
  assert.equal(tags(hs).filter((t) => t.tone === 'k12')[0].label, '高中词库')
})

test('未收录词返回空标签', () => {
  assert.deepEqual(wordBanksFromBits(0), [])
  assert.deepEqual(labels('zzzznotaword'), [])
})
