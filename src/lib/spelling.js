// 英美拼写形态转换
// 词库以某一种拼写形态存储；显示时按用户设置转换为英式/美式
// 判定拼写时接受英美两种写法
import { store } from './store.js'

// 确定性词对映射：英式 -> 美式（key=英式, value=美式）
// 覆盖常见规则词与高频例外词
const UK_US = {
  // -our / -or
  colour: 'color', favourite: 'favorite', honour: 'honor', labour: 'labor',
  neighbour: 'neighbor', behaviour: 'behavior', flavour: 'flavor', harbour: 'harbor',
  humour: 'humor', armour: 'armor', tumour: 'tumor', vapour: 'vapor',
  parlour: 'parlor', savour: 'savor', splendour: 'splendor', valour: 'valor',
  vigour: 'vigor', odour: 'odor', ardour: 'ardor', candour: 'candor',
  rigour: 'rigor', rancour: 'rancor',
  // -ise / -ize（英式多用 -ise）
  organise: 'organize', organisation: 'organization', realise: 'realize', realisation: 'realization',
  recognise: 'recognize', recognition: 'recognition', apologise: 'apologize', apology: 'apology',
  memorise: 'memorize', memorisation: 'memorization', summarise: 'summarize', summary: 'summary',
  industrialise: 'industrialize', modernise: 'modernize', generalise: 'generalize',
  emphasise: 'emphasize', emphasis: 'emphasis', memorise: 'memorize', summarise: 'summarize',
  analyse: 'analyze', catalogue: 'catalog', dialogue: 'dialog', programme: 'program',
  // -re / -er
  centre: 'center', theatre: 'theater', metre: 'meter', litre: 'liter',
  fibre: 'fiber', calibre: 'caliber', Spectre: 'Specter', sombre: 'somber',
  // -ogue / -og
  catalogue: 'catalog', dialogue: 'dialog', monologue: 'monolog',
  // -ll- / -l-（过去式/分词）
  travelled: 'traveled', travelling: 'traveling', traveller: 'traveler',
  cancelled: 'canceled', cancelling: 'canceling', labelled: 'labeled', labelling: 'labeling',
  modelled: 'modeled', modelling: 'modeling', compelled: 'compelled',
  // -ce / -se（名词/动词）
  defence: 'defense', offence: 'offense', licence: 'license', practice: 'practice', practise: 'practice',
  // -yse / -yze
  analyse: 'analyze', paralysis: 'paralysis',
  // -ae- / -e-
  archaeology: 'archeology', paediatric: 'pediatric', aesthetic: 'esthetic',
  // 其他常见
  grey: 'gray', judgement: 'judgment', enquiry: 'inquiry', kerb: 'curb',
  tyre: 'tire', pyjamas: 'pajamas', aluminium: 'aluminum', cheque: 'check',
  draught: 'draft', plough: 'plow', storey: 'story', whisky: 'whiskey',
  moustache: 'mustache', manoeuvre: 'maneuver', liaison: 'liaison',
  connection: 'connection', mould: 'mold', smoulder: 'smolder',
  favourite: 'favorite', mischievous: 'mischievous', pharmacist: 'pharmacist',
  // 常见 -ed 双写
  stopped: 'stopped', planned: 'planned',
}

// 反向：美式 -> 英式
const US_UK = {}
for (const [uk, us] of Object.entries(UK_US)) {
  if (!US_UK[us]) US_UK[us] = uk
}

// 规则转换（兜底，覆盖未在词典中的规则词）
// 注意：规则转换有例外，确定性词典优先
// 规则兜底仅保留最可靠的 -ise/-ize 与 -yse/-yze（例外极少）
// our/or、re/er、ogue/og 例外太多，完全依赖上面的确定性词典
function toUsRule(w) {
  let s = w
  s = s.replace(/isation$/i, 'ization')
  s = s.replace(/ise$/i, 'ize')
  s = s.replace(/yse$/i, 'yze')
  return s
}
function toUkRule(w) {
  let s = w
  s = s.replace(/ization$/i, 'isation')
  s = s.replace(/ize$/i, 'ise')
  s = s.replace(/yze$/i, 'yse')
  return s
}

// 当前拼写模式：'as-is'(原样) | 'uk'(英式) | 'us'(美式)
export function getSpellingMode(state) {
  return state?.settings?.spellingMode || 'as-is'
}

// 常见后缀（用于派生词转换：转换词根后拼回后缀）
const SUFFIXES = ['ization', 'isation', 'ational', 'ously', 'fulness', 'lessly',
  'ing', 'edly', 'ness', 'ment', 'ful', 'ous', 'ly', 'er', 'est', 'ed', 'es', 's', 'y', 'al']

// 转换单个词根
function convertBase(lower, m) {
  if (m === 'us') return UK_US[lower] || toUsRule(lower)
  return US_UK[lower] || toUkRule(lower)
}

// 把单词转换到目标形态
export function toSpelling(word, mode) {
  if (!word) return word
  const m = mode || getSpellingMode(store.get())
  if (m === 'as-is') return word
  const lower = word.toLowerCase()
  const cap = word[0] === word[0].toUpperCase()
  // 1) 整词精确匹配
  if (UK_US[lower] || US_UK[lower]) {
    const out = convertBase(lower, m)
    return cap ? out[0].toUpperCase() + out.slice(1) : out
  }
  // 2) 尝试剥离后缀，转换词根后拼回（处理 coloured/colouring/organisation 等派生词）
  for (const suf of SUFFIXES) {
    if (lower.length > suf.length + 2 && lower.endsWith(suf)) {
      const base = lower.slice(0, -suf.length)
      if (UK_US[base] || US_UK[base]) {
        const newBase = convertBase(base, m)
        // 处理 -isation/-ization 后缀在词根转换时的重叠
        const out = newBase + suf
        return cap ? out[0].toUpperCase() + out.slice(1) : out
      }
    }
  }
  // 3) 规则兜底
  const out = convertBase(lower, m)
  return cap ? out[0].toUpperCase() + out.slice(1) : out
}

// 判定用户输入是否与目标词拼写等价（接受英美两种写法）
export function spellingEqual(input, word) {
  if (!input || !word) return false
  const a = input.trim().toLowerCase()
  const b = word.trim().toLowerCase()
  if (a === b) return true
  // 互转后比较
  return toSpelling(a, 'us') === toSpelling(b, 'us') ||
         toSpelling(a, 'uk') === toSpelling(b, 'uk')
}

export const SPELLING_LABEL = { 'as-is': '原样', uk: '英式', us: '美式' }
