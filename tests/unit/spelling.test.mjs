// 英美拼写转换单元测试（确定性词典 + 派生词后缀 + 判定等价）
import test from 'node:test'
import assert from 'node:assert/strict'

// spelling.js 依赖 store.js，在 Node 下先提供内存版 localStorage
const mem = new Map()
globalThis.localStorage = {
  getItem: (k) => (mem.has(k) ? mem.get(k) : null),
  setItem: (k, v) => { mem.set(k, String(v)) },
  removeItem: (k) => { mem.delete(k) },
  key: (i) => [...mem.keys()][i] ?? null,
  get length() { return mem.size },
}

const { toSpelling, spellingEqual } = await import('../../src/lib/spelling.js')

test('整词英美转换（含大小写保留）', () => {
  assert.equal(toSpelling('colour', 'us'), 'color')
  assert.equal(toSpelling('colour', 'uk'), 'colour')
  assert.equal(toSpelling('color', 'uk'), 'colour')
  assert.equal(toSpelling('Colour', 'us'), 'Color')
  assert.equal(toSpelling('centre', 'us'), 'center')
  assert.equal(toSpelling('favourite', 'us'), 'favorite')
  assert.equal(toSpelling('grey', 'us'), 'gray')
  assert.equal(toSpelling('programme', 'us'), 'program')
  assert.equal(toSpelling('analyse', 'us'), 'analyze')
  assert.equal(toSpelling('practise', 'us'), 'practice')
  assert.equal(toSpelling('organise', 'us'), 'organize')
})

test('派生词：剥离后缀后转换词根再拼回', () => {
  assert.equal(toSpelling('travelling', 'us'), 'traveling')
  assert.equal(toSpelling('organisation', 'us'), 'organization')
  assert.equal(toSpelling('Organisation', 'us'), 'Organization')
  assert.equal(toSpelling('colouring', 'us'), 'coloring')
})

test('原样模式与无变化词保持不变', () => {
  assert.equal(toSpelling('colour', 'as-is'), 'colour')
  assert.equal(toSpelling('hello', 'us'), 'hello')
  assert.equal(toSpelling('hello', 'uk'), 'hello')
  assert.equal(toSpelling('', 'us'), '')
})

test('拼写判定：接受英美两种写法，不相等则判错', () => {
  assert.equal(spellingEqual('color', 'colour'), true)
  assert.equal(spellingEqual('COLOUR', 'color'), true)
  assert.equal(spellingEqual('  centre ', 'center'), true)
  assert.equal(spellingEqual('cat', 'dog'), false)
  assert.equal(spellingEqual('', 'colour'), false)
})
