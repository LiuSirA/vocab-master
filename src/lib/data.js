// 词库加载：静态导入打包进应用，无需 fetch，支持 file:// 双击直接打开
import { useState, useEffect } from 'react'
import cet4 from '../data/cet4.json'
import cet6 from '../data/cet6.json'
import ielts from '../data/ielts.json'
import toefl from '../data/toefl.json'
import primary from '../data/primary.json'
import junior from '../data/junior.json'
import senior from '../data/senior.json'
import examples from '../data/examples.json'
import { buildBankBits, wordBanksFromBits } from './wordBanks.js'

// 给词条附加双语例句（来自 open-learner-dict，CC BY-SA 4.0）
// exs: [[en, zh], ...]  每个词最多 3 句场景例句
for (const bank of [cet4, cet6, ielts, toefl, primary, junior, senior]) {
  for (const w of bank.words) {
    const exs = examples[w.w.toLowerCase()]
    if (exs) w.exs = exs
  }
}

const DATA = { cet4, cet6, ielts, toefl, primary, junior, senior }

// K12「课标词汇」：按学段把 curriculum.words 解析为词条对象（跨词库取词，缺词用 extra 补齐）
// 课标词不计入任何教材版本的 v 列表，也不影响「全版本综合」去重词数；仅在选择「课标」时作为独立词表使用
function buildCurriculum() {
  const idx = new Map()
  for (const bank of Object.values(DATA)) {
    for (const w of bank.words) {
      const k = w.w.toLowerCase()
      if (!idx.has(k)) idx.set(k, w)
    }
  }
  const out = {}
  for (const key of ['primary', 'junior', 'senior']) {
    const cur = DATA[key].curriculum
    if (!cur) continue
    const list = []
    const seen = new Set()
    for (const k of cur.words || []) {
      const w = idx.get(k)
      if (w && !seen.has(w.w)) { seen.add(w.w); list.push(w) }
    }
    for (const x of cur.extra || []) {
      if (seen.has(x.w)) continue
      seen.add(x.w)
      const exs = examples[String(x.w).toLowerCase()]
      list.push(exs ? { ...x, exs } : { ...x })
    }
    out[key] = list
    DATA[key].allVersions = [...DATA[key].versions, { key: cur.key, name: cur.name, count: cur.count, curriculum: true }]
  }
  return out
}
const CURRICULUM = buildCurriculum()

// 取词条例句，返回 [[en, zh], ...]
export function getExamples(word) {
  if (!word) return []
  return examples[word.toLowerCase()] || []
}

// group: 'exam'(考试) | 'k12'(中小学)
// accent: 该词库默认口音
export const EXAMS = [
  // 中小学学段
  { key: 'primary', name: '小学', full: '小学英语', group: 'k12', stage: '小学', color: '#22c55e', desc: '14 版教材 + 课标词汇 · 基础词汇', accent: 'uk', source: '各版本小学英语教材单词表（开源整理）；课标词汇来自教育部课标附录二级词汇表' },
  { key: 'junior', name: '初中', full: '初中英语', group: 'k12', stage: '初中', color: '#14b8a6', desc: '7 版教材 + 课标词汇 · 中考词汇', accent: 'uk', source: '各版本初中英语教材单词表（开源整理）；课标词汇来自教育部课标附录三级词汇表' },
  { key: 'senior', name: '高中', full: '高中英语', group: 'k12', stage: '高中', color: '#0ea5e9', desc: '3 版教材 + 课标词汇 · 高考词汇', accent: 'uk', source: '各版本高中英语教材单词表（开源整理）；课标词汇来自普通高中英语课程标准词汇表' },
  // 大学与留学考试
  { key: 'cet4', name: '四级', full: '大学英语四级', group: 'exam', stage: '大学', color: '#3b82f6', desc: '教育部大纲 4022 词 · 四级必背', accent: 'us', source: '教育部《全国大学英语四、六级考试大纲（2016年修订版）》四级词汇' },
  { key: 'cet6', name: '六级', full: '大学英语六级', group: 'exam', stage: '大学', color: '#8b5cf6', desc: '教育部大纲 5275 词 · 含六级新增 1253', accent: 'us', source: '教育部《全国大学英语四、六级考试大纲（2016年修订版）》六级词汇' },
  { key: 'ielts', name: '雅思', full: 'IELTS 雅思', group: 'exam', stage: '留学', color: '#06b6d4', desc: '学术场景 · 同义替换', accent: 'uk', source: '开源高频词库（雅思无教育部官方大纲）' },
  { key: 'toefl', name: '托福', full: 'TOEFL 托福', group: 'exam', stage: '留学', color: '#f59e0b', desc: '学术词汇 · 听辨结合', accent: 'us', source: '开源高频词库（托福无教育部官方大纲）' },
]

export const GROUPS = [
  { key: 'k12', name: '中小学', desc: '按教材版本同步学习' },
  { key: 'exam', name: '考试 / 留学', desc: '四六级 · 雅思 · 托福' },
]

// 学段词汇总览（综合各版本去重后的总数；versionList 含「课标」选项）
export const STAGE_OVERVIEW = [
  { key: 'primary', name: '小学', color: '#22c55e', count: primary.count, versions: primary.versions.length, icon: '🌱', versionList: primary.allVersions },
  { key: 'junior', name: '初中', color: '#14b8a6', count: junior.count, versions: junior.versions.length, icon: '📚', versionList: junior.allVersions },
  { key: 'senior', name: '高中', color: '#0ea5e9', count: senior.count, versions: senior.versions.length, icon: '🎓', versionList: senior.allVersions },
]

export function loadExam(key) {
  return Promise.resolve(DATA[key])
}

export function useExamData(key) {
  const [data, setData] = useState(null)
  const [loading, setLoading] = useState(true)
  useEffect(() => {
    let alive = true
    setLoading(true)
    loadExam(key).then((d) => {
      if (alive) { setData(d); setLoading(false) }
    })
    return () => { alive = false }
  }, [key])
  return { data, loading }
}

// 按教材版本筛选词条：version 为空表示"全版本综合"；version 为「课标」时返回该学段课标词汇表
export function filterByVersion(words, version, examKey) {
  if (!version) return words
  if (version === '课标') return CURRICULUM[examKey] || []
  return words.filter((w) => w.v && w.v.includes(version))
}

// 全词库索引：单词 -> 词条（供本地离线助记检索同根词 / 形近词）
let _index = null
export function getWordIndex() {
  if (_index) return _index
  _index = new Map()
  for (const bank of Object.values(DATA)) {
    for (const w of bank.words) {
      const k = w.w.toLowerCase()
      if (!_index.has(k)) _index.set(k, w)
    }
  }
  return _index
}

// 词库归属：返回某词的所属词库标签（四级大纲 / 六级新增 / 雅思词库 / 托福词库 / 学段词库）
// 位掩码索引首次调用时构建一次，不落盘、不增加包体积
let _bankBits = null
export function getWordBanks(word) {
  if (!_bankBits) _bankBits = buildBankBits(DATA)
  return wordBanksFromBits(_bankBits.get(String(word || '').toLowerCase()) || 0, EXAMS)
}

// 从 exchange 字段解析词形变化
export function parseExchange(ex) {
  if (!ex) return []
  const map = { p: '过去式', d: '过去分词', i: '现在分词', 3: '第三人称', r: '比较级', t: '最高级', s: '复数' }
  return ex.split('/').map((item) => {
    const [k, v] = item.split(':')
    return { label: map[k] || k, value: v }
  }).filter((x) => x.value)
}
