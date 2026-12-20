// 本地持久化存储（localStorage），完全离线，数据只存在用户设备
// 多用户结构：账户列表（管理员/成员）+ 每个账户独立的学习状态
import { useState, useEffect } from 'react'
import { mastery, isWeak } from './fsrs.js'
import { dedupKey, MAX_IMPORTED } from './feed.js'
import { calcMetrics, estimateMinutes } from './reading.js'
import * as remote from './remote.js'

const LEGACY_KEY = 'cihai_vocab_state_v1'
const ACCOUNTS_KEY = 'cihai_vocab_accounts_v1'
const STATE_PREFIX = 'cihai_vocab_state_u1_'

export const AI_DEFAULT = {
  provider: 'local', endpoint: '', apiKey: '', model: '',
  // 助记风格（见 aiCore.AI_STYLES）、模型参数与练习增强开关
  style: 'root', temperature: 0.6, timeoutSec: 30, systemPrompt: '', aiQuiz: false,
}
export const THEME_DEFAULT = 'auto'

const DEFAULT_SETTINGS = {
  dailyGoal: 30,
  speechRate: 0.85,
  autoPlayAudio: true,
  accentMode: 'auto',
  spellingMode: 'as-is',
  theme: THEME_DEFAULT,
  ai: { ...AI_DEFAULT },
}

const DEFAULT_STATE = {
  activeExam: 'cet4',
  // 每个考试的倒计时日期
  examDates: {},
  // 每个考试的学习记录: { [word]: { stability, difficulty, reps, lapses, due, last, interval } }
  progress: {},
  // 收藏: { [exam]: [word,...] }
  favorites: {},
  // 每日统计: { 'YYYY-MM-DD': { new: n, review: n, correct: n, total: n } }
  daily: {},
  settings: { ...DEFAULT_SETTINGS, ai: { ...AI_DEFAULT } },
  // 连续打卡
  streak: { current: 0, last: '' },
  // 口语跟读记录：total 累计次数，best 最佳流畅度，days 每日次数
  speak: { total: 0, best: 0, days: {} },
  // AI 结果缓存（仅 OpenAI 兼容服务生成的内容）：{ [key]: { t: 文本, u: 用量, at: 时间戳, p: 来源 } }
  mnemonics: {},
  // 阅读进度（独立于背词 FSRS，不计入每日目标/正确率）：
  // done: { [articleId]: { done: true, at } }；last: 上次阅读位置；fontSize/translation: 阅读偏好
  // imported: 本机导入的新闻/科普文章（含正文，本机保存，可单篇/全部删除）
  // time: { 'YYYY-MM-DD': 秒 } 阅读时长；autoSyncMin: 自动同步节流分钟数
  reading: { done: {}, last: null, fontSize: 17, translation: true, imported: [], autoSync: true, autoSyncMin: 10, time: {} },
  // 阅读生词本：点词时主动加入的词（词库内外均可），{ [小写词]: { w, ph, t, from, at } }
  customWords: {},
}

const MNEMONIC_MAX = 300          // 本地保留上限（LRU 淘汰最旧）
const MNEMONIC_BACKUP_MAX = 100   // 导出备份时只保留最近 100 条，避免备份文件过大

export function todayStr() {
  const d = new Date()
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`
}

function defaultState() {
  return structuredClone(DEFAULT_STATE)
}

// 兼容旧数据 / 缺省字段的合并
function mergeState(parsed) {
  if (!parsed || typeof parsed !== 'object') return defaultState()
  const s = parsed.settings || {}
  const base = defaultState()
  return {
    ...base,
    ...parsed,
    settings: {
      ...base.settings,
      ...s,
      ai: { ...AI_DEFAULT, ...(s.ai || {}) },
    },
    streak: { ...base.streak, ...(parsed.streak || {}) },
    speak: { ...base.speak, ...(parsed.speak || {}), days: { ...(parsed.speak?.days || {}) } },
    mnemonics: parsed.mnemonics && typeof parsed.mnemonics === 'object' && !Array.isArray(parsed.mnemonics)
      ? { ...parsed.mnemonics }
      : {},
    reading: mergeReading(parsed.reading),
    customWords: cleanCustomWords(parsed.customWords),
  }
}

const CUSTOM_WORDS_MAX = 500
const AUTO_SYNC_MIN_OPTIONS = [5, 10, 30, 60]

// 校验阅读生词本（词库外的词也可收藏，仅本机保存）
function cleanCustomWords(raw) {
  const out = {}
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return out
  for (const [k, v] of Object.entries(raw)) {
    if (!v || typeof v !== 'object') continue
    const w = String(v.w || k || '').trim().slice(0, 60)
    if (!w) continue
    const key = w.toLowerCase()
    const t = (Array.isArray(v.t) ? v.t : (v.t ? [v.t] : []))
      .filter((x) => typeof x === 'string' && x.trim())
      .slice(0, 6)
      .map((x) => x.trim().slice(0, 200))
    out[key] = {
      w,
      ph: String(v.ph || '').trim().slice(0, 80),
      t,
      from: String(v.from || '').trim().slice(0, 120),
      at: Number(v.at) || 0,
    }
    if (Object.keys(out).length >= CUSTOM_WORDS_MAX) break
  }
  return out
}

// 阅读状态校验合并（容错旧备份/手工改坏的数据）
function mergeReading(raw) {
  const r = raw && typeof raw === 'object' && !Array.isArray(raw) ? raw : {}
  const done = {}
  if (r.done && typeof r.done === 'object' && !Array.isArray(r.done)) {
    for (const [id, v] of Object.entries(r.done)) {
      if (v && typeof v === 'object' && v.done) done[String(id)] = { done: true, at: Number(v.at) || 0 }
      else if (v) done[String(id)] = { done: true, at: 0 }
    }
  }
  const last = r.last && typeof r.last === 'object' && r.last.id
    ? { id: String(r.last.id), para: Math.max(0, parseInt(r.last.para, 10) || 0), at: Number(r.last.at) || 0 }
    : null
  const fontSize = [15, 16, 17, 18, 19, 20, 22].includes(Number(r.fontSize)) ? Number(r.fontSize) : 17
  const imported = []
  if (Array.isArray(r.imported)) {
    const seen = new Set()
    for (const raw of r.imported) {
      const a = cleanImported(raw)
      if (!a || seen.has(a.id)) continue
      seen.add(a.id)
      imported.push(a)
      if (imported.length >= MAX_IMPORTED) break
    }
  }
  const time = {}
  if (r.time && typeof r.time === 'object' && !Array.isArray(r.time)) {
    for (const [d, v] of Object.entries(r.time)) {
      if (!/^\d{4}-\d{2}-\d{2}$/.test(d)) continue
      const sec = Math.max(0, Math.min(86400, Math.floor(Number(v) || 0)))
      if (sec > 0) time[d] = sec
    }
  }
  const autoSyncMin = AUTO_SYNC_MIN_OPTIONS.includes(Number(r.autoSyncMin)) ? Number(r.autoSyncMin) : 10
  return { done, last, fontSize, translation: r.translation !== false, imported,
    autoSync: r.autoSync !== false, autoSyncMin, time }
}

// 校验单篇导入文章（容错旧备份 / 手工改坏的数据）
function cleanImported(raw) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null
  const id = String(raw.id || '').trim().slice(0, 80)
  if (!/^imp-[\w-]+$/.test(id)) return null
  const body = (Array.isArray(raw.body) ? raw.body : [])
    .filter((x) => typeof x === 'string' && x.trim())
    .slice(0, 400)
    .map((x) => x.slice(0, 6000))
  if (!body.length) return null
  const cut = (v, n) => String(v == null ? '' : v).replace(/\s+/g, ' ').trim().slice(0, n)
  const section = raw.section === 'science' ? 'science' : 'news'
  const level = ['A2', 'B1', 'B2', 'C1', 'C2'].includes(raw.level) ? raw.level : ''
  const m = raw.metrics && typeof raw.metrics === 'object' ? raw.metrics : calcMetrics(body)
  const words = Math.max(0, parseInt(m.words, 10) || 0)
  const metrics = {
    words,
    uniqueWords: Math.max(0, parseInt(m.uniqueWords, 10) || 0),
    sentences: Math.max(0, parseInt(m.sentences, 10) || 0),
    avgSentenceLen: Number(m.avgSentenceLen) || 0,
    longSentences: Math.max(0, parseInt(m.longSentences, 10) || 0),
    longPct: Number(m.longPct) || 0,
    ttr: Number(m.ttr) || 0,
    minutes: Math.max(1, parseInt(m.minutes, 10) || estimateMinutes(words)),
  }
  const url = cut(raw.sourceUrl, 1000)
  return {
    id,
    section,
    title: cut(raw.title, 300) || '未命名文章',
    titleZh: cut(raw.titleZh, 200),
    work: '', workZh: '',
    author: cut(raw.author, 100) || cut(raw.source, 120) || '未知来源',
    authorZh: '',
    authorDeath: '',
    published: cut(raw.published, 40),
    publishedDate: cut(raw.publishedDate, 10),
    source: cut(raw.source, 120) || '未标注来源',
    sourceUrl: /^https?:\/\//i.test(url) ? url : '',
    license: ['public-domain', 'cc', 'personal', 'unknown'].includes(raw.license) ? raw.license : 'unknown',
    region: '', era: '',
    form: section,
    themes: [], collection: '', excerpt: false,
    partial: !!raw.partial,
    truncated: !!raw.truncated,
    level: level || 'B1',
    levelAuto: ['A2', 'B1', 'B2', 'C1', 'C2'].includes(raw.levelAuto) ? raw.levelAuto : (level || 'B1'),
    summary: cut(raw.summary, 500),
    body,
    translation: [], notes: [], hard: [],
    metrics,
    guid: cut(raw.guid, 300),
    origin: cut(raw.origin, 20) || 'import',
    importedAt: Number(raw.importedAt) || 0,
  }
}

// 只保留最近 max 条缓存
function capMnemonics(map, max) {
  const keys = Object.keys(map || {})
  if (keys.length <= max) return map || {}
  keys.sort((a, b) => ((map[a]?.at || 0) - (map[b]?.at || 0)))
  const out = {}
  for (const k of keys.slice(keys.length - max)) out[k] = map[k]
  return out
}

function safeParse(raw) {
  try { return JSON.parse(raw) } catch { return null }
}

function uid() {
  return 'u' + Date.now().toString(36) + Math.random().toString(36).slice(2, 7)
}

// 导出备份前去掉 API Key，避免分享备份文件时泄露密钥（导入后需重新填写）
function stateForBackup(st) {
  const s = mergeState(st)
  return {
    ...s,
    settings: {
      ...s.settings,
      ai: { ...AI_DEFAULT, ...(s.settings.ai || {}), apiKey: '' },
    },
    mnemonics: capMnemonics(s.mnemonics, MNEMONIC_BACKUP_MAX),
  }
}

/* ======================= 账户 ======================= */

function normalizeAccounts(obj) {
  const users = Array.isArray(obj?.users) ? obj.users.filter((u) => u && u.id) : []
  if (users.length === 0) return null
  const clean = users.map((u) => ({
    id: String(u.id),
    name: String(u.name || '未命名').slice(0, 16),
    role: u.role === 'admin' ? 'admin' : 'member',
    emoji: u.emoji || (u.role === 'admin' ? '👑' : '🙂'),
    pin: u.pin ? String(u.pin).slice(0, 6) : '',
    createdAt: u.createdAt || Date.now(),
  }))
  // 至少保证有一个管理员
  if (!clean.some((u) => u.role === 'admin')) clean[0].role = 'admin'
  const activeId = clean.some((u) => u.id === obj.activeId) ? obj.activeId : clean[0].id
  return { version: 1, activeId, users: clean }
}

function loadAccounts() {
  try {
    const raw = localStorage.getItem(ACCOUNTS_KEY)
    if (raw) {
      const acc = normalizeAccounts(safeParse(raw))
      if (acc) return acc
    }
  } catch { /* ignore */ }

  // 首次启动（或从旧版单用户升级）：把旧数据迁移为管理员账户
  const id = uid()
  const acc = {
    version: 1,
    activeId: id,
    users: [{ id, name: '我', role: 'admin', emoji: '👑', pin: '', createdAt: Date.now() }],
  }
  try {
    const legacy = localStorage.getItem(LEGACY_KEY)
    if (legacy) {
      localStorage.setItem(STATE_PREFIX + id, legacy)
      localStorage.removeItem(LEGACY_KEY)
    }
    localStorage.setItem(ACCOUNTS_KEY, JSON.stringify(acc))
  } catch (e) { console.warn('账户初始化失败', e) }
  return acc
}

function persistAccounts() {
  try {
    localStorage.setItem(ACCOUNTS_KEY, JSON.stringify(accounts))
  } catch (e) { console.warn('账户保存失败', e) }
}

function loadUserState(id) {
  try {
    const raw = localStorage.getItem(STATE_PREFIX + id)
    if (!raw) return defaultState()
    return mergeState(JSON.parse(raw))
  } catch {
    return defaultState()
  }
}

let accounts = loadAccounts()
let activeId = accounts.activeId
if (!accounts.users.some((u) => u.id === activeId)) {
  activeId = accounts.users[0].id
  accounts.activeId = activeId
}
let state = loadUserState(activeId)
let remoteUser = null // 局域网账户模式下的当前登录用户（null = 本机账户模式）
let localActiveId = activeId
let quotaWarned = false

function saveStateFor(id, next) {
  try {
    localStorage.setItem(STATE_PREFIX + id, JSON.stringify(next))
    return true
  } catch (e) {
    console.warn('存储失败', e)
    if (!quotaWarned) {
      quotaWarned = true
      setTimeout(() => {
        try { window.alert('本机存储空间不足，本次修改可能未保存。请先在「设置 → 数据管理」导出备份，再清理不需要的账户或浏览器数据。') } catch { /* ignore */ }
      }, 0)
    }
    return false
  }
}

function save(stateObj) {
  const ok = saveStateFor(activeId, stateObj)
  // 局域网账户模式下，学习状态在写入本机缓存的同时同步到 NAS
  if (remoteUser) remote.queueStateSave(stateObj)
  return ok
}

// 全局单例状态（用订阅模式驱动 React 更新）
const listeners = new Set()

function notify() {
  listeners.forEach((l) => l(state))
}

function setState(updater) {
  const next = typeof updater === 'function' ? updater(state) : updater
  state = next
  save(state)
  notify()
}

export function useStore() {
  const [, force] = useState(0)
  useEffect(() => {
    const l = () => force((x) => x + 1)
    listeners.add(l)
    return () => listeners.delete(l)
  }, [])
  return state
}

function currentUser() {
  if (remoteUser) return remoteUser
  return accounts.users.find((u) => u.id === activeId) || accounts.users[0]
}

function isAdmin() {
  return currentUser()?.role === 'admin'
}

function getUserState(id) {
  if (id === activeId) return state
  return loadUserState(id)
}

// 账户学习情况汇总（供家长管理面板使用）
function summarize(st, examKeySet) {
  let studied = 0, mastered = 0, weak = 0
  const perExam = []
  for (const [exam, cards] of Object.entries(st.progress || {})) {
    let es = 0, em = 0, ew = 0
    for (const card of Object.values(cards || {})) {
      if (!card || !card.reps) continue
      es++
      if (mastery(card) >= 80) em++
      if (isWeak(card)) ew++
    }
    studied += es; mastered += em; weak += ew
    perExam.push({ exam, studied: es, mastered: em, weak: ew })
  }
  perExam.sort((a, b) => b.studied - a.studied)
  let correct = 0, total = 0, activeDays = 0, lastDate = ''
  for (const [d, rec] of Object.entries(st.daily || {})) {
    correct += rec.correct || 0
    total += rec.total || 0
    if ((rec.total || 0) > 0 || (rec.speak || 0) > 0) {
      activeDays++
      if (d > lastDate) lastDate = d
    }
  }
  const today = st.daily?.[todayStr()] || { new: 0, review: 0, speak: 0, total: 0, correct: 0 }
  return {
    studied, mastered, weak, correct, total,
    accuracy: total ? Math.round((correct / total) * 100) : 0,
    activeDays, lastDate, today,
    goal: st.settings?.dailyGoal || 30,
    streak: st.streak?.current || 0,
    activeExam: st.activeExam || 'cet4',
    perExam,
    daily: st.daily || {},
  }
}

// 供局域网管理员面板汇总其他成员状态
export function summarizeState(raw) {
  return summarize(mergeState(raw))
}

// 备份文件校验
export function classifyBackup(data) {
  if (!data || typeof data !== 'object') return null
  if (data.app === 'cihai-vocab' && data.kind === 'full-backup' && Array.isArray(data.accounts?.users)) {
    return { kind: 'full', users: data.accounts.users.length, exportedAt: data.exportedAt }
  }
  if (data.app === 'cihai-vocab' && data.kind === 'user-backup' && data.state) {
    return { kind: 'user', name: data.user?.name || '未命名', exportedAt: data.exportedAt, state: data.state }
  }
  // 旧版单账户备份（直接是 state 对象）
  if (data.progress || data.settings || data.daily) {
    return { kind: 'user', name: '旧版备份', exportedAt: null, state: data, legacy: true }
  }
  return null
}

export const store = {
  get: () => state,
  set: setState,

  /* ---------- 局域网账户模式 ---------- */
  isRemote: () => !!remoteUser,
  getRemoteUser: () => (remoteUser ? { ...remoteUser } : null),
  enterRemoteUser(user, stateObj) {
    const rid = 'srv:' + user.id
    let nextState
    if (stateObj && typeof stateObj === 'object') {
      nextState = mergeState(stateObj)
      // 同浏览器缓存的 AI Key 不上传 NAS，重新登录时保留在本机
      const cached = loadUserState(rid)
      const apiKey = cached?.settings?.ai?.apiKey
      if (apiKey) nextState = { ...nextState, settings: { ...nextState.settings, ai: { ...nextState.settings.ai, apiKey } } }
    } else {
      nextState = defaultState()
    }
    if (!remoteUser) localActiveId = activeId
    remoteUser = {
      id: rid,
      serverId: user.id,
      username: user.username,
      name: user.name,
      emoji: user.emoji || (user.role === 'admin' ? '👑' : '🙂'),
      role: user.role === 'admin' ? 'admin' : 'member',
      pin: '',
    }
    activeId = rid
    state = nextState
    saveStateFor(activeId, state)
    notify()
  },
  updateRemoteUser(user) {
    if (!remoteUser || !user) return
    remoteUser = {
      ...remoteUser,
      username: user.username || remoteUser.username,
      name: user.name || remoteUser.name,
      emoji: user.emoji || remoteUser.emoji,
      role: user.role === 'admin' ? 'admin' : 'member',
    }
    notify()
  },
  exitRemoteMode() {
    if (!remoteUser) return
    remoteUser = null
    activeId = accounts.users.some((u) => u.id === localActiveId) ? localActiveId : accounts.users[0].id
    state = loadUserState(activeId)
    notify()
  },

  /* ---------- 账户相关（本机模式） ---------- */
  getUsers: () => (remoteUser ? [{ ...remoteUser }] : accounts.users.map((u) => ({ ...u }))),
  getActiveId: () => activeId,
  getActiveUser: () => ({ ...currentUser() }),
  isAdmin,

  switchUser(id, pin) {
    if (remoteUser) return { ok: false, error: '局域网账户模式下请先退出登录再切换账户' }
    const u = accounts.users.find((x) => x.id === id)
    if (!u) return { ok: false, error: '账户不存在' }
    if (u.pin && u.pin !== String(pin ?? '')) return { ok: false, error: 'PIN 码不正确' }
    if (id === activeId) return { ok: true }
    activeId = id
    accounts.activeId = id
    persistAccounts()
    state = loadUserState(id)
    notify()
    return { ok: true }
  },

  addUser({ name, role = 'member', emoji = '🙂', pin = '' }) {
    if (remoteUser) return { ok: false, error: '局域网账户模式下请使用账户管理' }
    if (!isAdmin()) return { ok: false, error: '仅管理员可添加账户' }
    const nm = String(name || '').trim()
    if (!nm) return { ok: false, error: '请输入账户名称' }
    if (accounts.users.some((u) => u.name === nm)) return { ok: false, error: '已存在同名账户' }
    if (accounts.users.length >= 20) return { ok: false, error: '最多支持 20 个账户' }
    const user = {
      id: uid(), name: nm.slice(0, 16),
      role: role === 'admin' ? 'admin' : 'member',
      emoji: emoji || '🙂',
      pin: pin ? String(pin).replace(/\D/g, '').slice(0, 6) : '',
      createdAt: Date.now(),
    }
    accounts.users.push(user)
    persistAccounts()
    saveStateFor(user.id, defaultState())
    notify()
    return { ok: true, user }
  },

  updateUser(id, patch) {
    if (remoteUser) return { ok: false, error: '局域网账户模式下请使用账户管理' }
    const u = accounts.users.find((x) => x.id === id)
    if (!u) return { ok: false, error: '账户不存在' }
    if (id !== activeId && !isAdmin()) return { ok: false, error: '仅管理员可修改其他账户' }
    const next = { ...u }
    if (patch.name !== undefined) {
      const nm = String(patch.name).trim().slice(0, 16)
      if (!nm) return { ok: false, error: '名称不能为空' }
      if (accounts.users.some((x) => x.id !== id && x.name === nm)) return { ok: false, error: '已存在同名账户' }
      next.name = nm
    }
    if (patch.emoji !== undefined) next.emoji = patch.emoji || next.emoji
    if (patch.pin !== undefined) next.pin = String(patch.pin).replace(/\D/g, '').slice(0, 6)
    if (patch.role !== undefined) {
      const role = patch.role === 'admin' ? 'admin' : 'member'
      if (role === 'member' && u.role === 'admin' && accounts.users.filter((x) => x.role === 'admin').length <= 1) {
        return { ok: false, error: '至少需要保留一个管理员账户' }
      }
      next.role = role
    }
    Object.assign(u, next)
    persistAccounts()
    notify()
    return { ok: true }
  },

  removeUser(id) {
    if (remoteUser) return { ok: false, error: '局域网账户模式下请使用账户管理' }
    if (!isAdmin()) return { ok: false, error: '仅管理员可删除账户' }
    const u = accounts.users.find((x) => x.id === id)
    if (!u) return { ok: false, error: '账户不存在' }
    if (id === activeId) return { ok: false, error: '不能删除当前正在使用的账户，请先切换到其他账户' }
    if (u.role === 'admin' && accounts.users.filter((x) => x.role === 'admin').length <= 1) {
      return { ok: false, error: '至少需要保留一个管理员账户' }
    }
    accounts.users = accounts.users.filter((x) => x.id !== id)
    persistAccounts()
    try { localStorage.removeItem(STATE_PREFIX + id) } catch { /* ignore */ }
    notify()
    return { ok: true }
  },

  // 清空某账户的学习数据（保留账户本身与设置外的学习记录）
  resetUserData(id) {
    if (remoteUser) return { ok: false, error: '局域网账户模式下请使用账户管理' }
    if (id !== activeId && !isAdmin()) return { ok: false, error: '仅管理员可操作' }
    if (!accounts.users.some((x) => x.id === id)) return { ok: false, error: '账户不存在' }
    if (id === activeId) {
      state = defaultState()
      save(state)
      notify()
    } else {
      try { localStorage.removeItem(STATE_PREFIX + id) } catch { /* ignore */ }
    }
    return { ok: true }
  },

  getUserSummary(id) {
    return summarize(getUserState(id))
  },

  /* ---------- 备份 / 恢复 ---------- */
  buildUserBackup() {
    const u = currentUser()
    return {
      app: 'cihai-vocab',
      kind: 'user-backup',
      version: 2,
      exportedAt: new Date().toISOString(),
      user: { name: u.name, emoji: u.emoji },
      state: stateForBackup(state),
    }
  },

  buildUserBackupFor(id) {
    const u = accounts.users.find((x) => x.id === id)
    if (!u) return null
    return {
      app: 'cihai-vocab',
      kind: 'user-backup',
      version: 2,
      exportedAt: new Date().toISOString(),
      user: { name: u.name, emoji: u.emoji },
      state: stateForBackup(id === activeId ? state : loadUserState(id)),
    }
  },

  buildFullBackup() {
    const states = {}
    for (const u of accounts.users) {
      states[u.id] = stateForBackup(u.id === activeId ? state : loadUserState(u.id))
    }
    return {
      app: 'cihai-vocab',
      kind: 'full-backup',
      version: 2,
      exportedAt: new Date().toISOString(),
      accounts: structuredClone(accounts),
      states,
    }
  },

  // 恢复单账户备份：mode='overwrite' 覆盖当前账户；mode='new' 新建独立账户
  restoreUserBackup(data, mode = 'overwrite') {
    if (remoteUser && mode === 'new') return { ok: false, error: '局域网账户模式下不支持恢复为新账户' }
    const info = classifyBackup(data)
    if (!info || info.kind !== 'user') return { ok: false, error: '不是有效的账户备份文件' }
    const nextState = mergeState(info.state)
    if (mode === 'new') {
      const baseName = (info.name || '恢复账户').replace(/（恢复）$/, '').slice(0, 12)
      let name = `${baseName}（恢复）`
      let n = 2
      while (accounts.users.some((u) => u.name === name)) { name = `${baseName}（恢复${n++}）` }
      const user = {
        id: uid(), name: name.slice(0, 16), role: 'member', emoji: info.state?.userEmoji || '📦',
        pin: '', createdAt: Date.now(),
      }
      accounts.users.push(user)
      persistAccounts()
      saveStateFor(user.id, nextState)
      notify()
      return { ok: true, userId: user.id, name: user.name }
    }
    state = nextState
    save(state)
    notify()
    return { ok: true }
  },

  // 恢复全量备份：覆盖本机全部账户与数据
  restoreFullBackup(data) {
    if (remoteUser) return { ok: false, error: '局域网账户模式下不支持恢复全量账户备份' }
    const info = classifyBackup(data)
    if (!info || info.kind !== 'full') return { ok: false, error: '不是有效的全量备份文件' }
    const acc = normalizeAccounts({ ...data.accounts, activeId: data.accounts?.activeId })
    if (!acc) return { ok: false, error: '备份中的账户数据已损坏' }
    const states = data.states || {}
    // 待写入内容先全部序列化好，避免写到一半才失败
    const pending = acc.users.map((u) => [STATE_PREFIX + u.id, JSON.stringify(mergeState(states[u.id]))])
    pending.push([ACCOUNTS_KEY, JSON.stringify(acc)])
    // 记录旧数据用于失败回滚：删旧→写新中途失败时不能丢失原账户数据
    const backup = new Map()
    try {
      for (let i = 0; i < localStorage.length; i++) {
        const k = localStorage.key(i)
        if (k && (k.startsWith(STATE_PREFIX) || k === ACCOUNTS_KEY)) backup.set(k, localStorage.getItem(k))
      }
    } catch (e) {
      return { ok: false, error: '读取本机存储失败' }
    }
    try {
      const keep = new Set(pending.map(([k]) => k))
      const stale = []
      for (let i = 0; i < localStorage.length; i++) {
        const k = localStorage.key(i)
        if (k && k.startsWith(STATE_PREFIX) && !keep.has(k)) stale.push(k)
      }
      for (const k of stale) localStorage.removeItem(k)
      for (const [k, v] of pending) localStorage.setItem(k, v)
    } catch (e) {
      // 回滚：删除本次新增的键，恢复覆盖/删除前的旧键值
      // 逐个键容错：某个键写不回（如仍受配额限制）不阻塞其余键的恢复；值未变的键跳过
      let rollbackFailed = false
      try {
        const added = []
        for (let i = 0; i < localStorage.length; i++) {
          const k = localStorage.key(i)
          if (k && (k.startsWith(STATE_PREFIX) || k === ACCOUNTS_KEY) && !backup.has(k)) added.push(k)
        }
        for (const k of added) localStorage.removeItem(k)
      } catch (e2) {
        rollbackFailed = true
        console.warn('恢复回滚失败（清理新增键）', e2)
      }
      for (const [k, v] of backup) {
        if (v == null) continue
        try {
          if (localStorage.getItem(k) !== v) localStorage.setItem(k, v)
        } catch (e2) {
          rollbackFailed = true
          console.warn('恢复回滚失败（恢复键 ' + k + '）', e2)
        }
      }
      console.warn('恢复失败', e)
      return {
        ok: false,
        error: rollbackFailed
          ? '写入本机存储失败（可能空间不足），部分旧数据未能恢复'
          : '写入本机存储失败（可能空间不足），已恢复原数据',
      }
    }
    accounts = acc
    activeId = acc.activeId
    state = loadUserState(activeId)
    notify()
    return { ok: true, activeId }
  },

  /* ---------- 学习进度 ---------- */
  // 更新某个考试的复习进度
  setProgress(exam, word, card) {
    setState((s) => ({
      ...s,
      progress: {
        ...s.progress,
        [exam]: { ...(s.progress[exam] || {}), [word]: card },
      },
    }))
  },
  // 批量更新进度
  setProgressBatch(exam, updates) {
    setState((s) => ({
      ...s,
      progress: {
        ...s.progress,
        [exam]: { ...(s.progress[exam] || {}), ...updates },
      },
    }))
  },
  getProgress(exam) {
    return state.progress[exam] || {}
  },
  setActiveExam(exam) {
    setState((s) => ({ ...s, activeExam: exam }))
  },
  setExamDate(exam, date) {
    setState((s) => ({ ...s, examDates: { ...s.examDates, [exam]: date } }))
  },
  toggleFavorite(exam, word) {
    setState((s) => {
      const list = s.favorites[exam] || []
      const next = list.includes(word) ? list.filter((w) => w !== word) : [...list, word]
      return { ...s, favorites: { ...s.favorites, [exam]: next } }
    })
  },
  updateSettings(patch) {
    setState((s) => ({ ...s, settings: { ...s.settings, ...patch } }))
  },
  updateAI(patch) {
    setState((s) => ({ ...s, settings: { ...s.settings, ai: { ...AI_DEFAULT, ...(s.settings.ai || {}), ...patch } } }))
  },
  /* ---------- AI 结果缓存（按 单词+服务+模型+风格 存取） ---------- */
  getMnemonic(key) {
    const e = (state.mnemonics || {})[key]
    return e && e.t ? e : null
  },
  saveMnemonic(key, entry) {
    setState((s) => {
      const cur = { ...(s.mnemonics || {}), [key]: { ...entry, at: entry.at || Date.now() } }
      return { ...s, mnemonics: capMnemonics(cur, MNEMONIC_MAX) }
    })
  },
  clearMnemonics() {
    setState((s) => ({ ...s, mnemonics: {} }))
  },
  mnemonicCount() {
    return Object.keys(state.mnemonics || {}).length
  },
  // 记录一次口语跟读：记练习次数与流畅度，不写入 FSRS 记忆调度；
  // 有效跟读（有录音分析分数）同时计入每日目标与连续打卡（daily.speak 单独计数，不影响正确率口径）
  recordSpeak(score) {
    const today = todayStr()
    const valid = typeof score === 'number' && Number.isFinite(score)
    setState((s) => {
      const prev = s.speak || { total: 0, best: 0, days: {} }
      const sc = Math.max(0, Math.min(100, Number(score) || 0))
      const next = {
        ...s,
        speak: {
          total: (prev.total || 0) + 1,
          best: Math.max(prev.best || 0, sc),
          days: { ...(prev.days || {}), [today]: ((prev.days || {})[today] || 0) + 1 },
        },
      }
      if (!valid) return next
      const d = s.daily?.[today] || { new: 0, review: 0, correct: 0, total: 0 }
      const nd = {
        new: d.new || 0,
        review: d.review || 0,
        correct: d.correct || 0,
        total: d.total || 0,
        speak: (d.speak || 0) + 1,
      }
      let streak = s.streak || { current: 0, last: '' }
      if (streak.last !== today) {
        const yesterday = new Date(Date.now() - DAY)
        const ys = `${yesterday.getFullYear()}-${String(yesterday.getMonth() + 1).padStart(2, '0')}-${String(yesterday.getDate()).padStart(2, '0')}`
        streak = { current: streak.last === ys ? streak.current + 1 : 1, last: today }
      }
      return { ...next, daily: { ...(s.daily || {}), [today]: nd }, streak }
    })
  },
  // 记录一次学习行为
  recordStudy({ type, correct }) {
    const today = todayStr()
    setState((s) => {
      const d = s.daily[today] || { new: 0, review: 0, correct: 0, total: 0 }
      const nd = {
        new: d.new + (type === 'new' ? 1 : 0),
        review: d.review + (type === 'review' ? 1 : 0),
        correct: d.correct + (correct ? 1 : 0),
        total: d.total + 1,
      }
      // 更新连续打卡
      let streak = s.streak
      if (streak.last !== today) {
        const yesterday = new Date(Date.now() - DAY)
        const ys = `${yesterday.getFullYear()}-${String(yesterday.getMonth() + 1).padStart(2, '0')}-${String(yesterday.getDate()).padStart(2, '0')}`
        streak = {
          current: streak.last === ys ? streak.current + 1 : 1,
          last: today,
        }
      }
      return { ...s, daily: { ...s.daily, [today]: nd }, streak }
    })
  },
  // 标记单词为"已熟悉/已掌握"（跳过学习队列）
  markKnown(exam, words) {
    const list = Array.isArray(words) ? words : [words]
    setState((s) => {
      const cur = s.progress[exam] || {}
      const updates = {}
      const now = Date.now()
      for (const w of list) {
        updates[w] = {
          stability: 60, difficulty: 2, reps: 3, lapses: 0,
          due: now + 60 * 86400000, last: now, interval: 60, known: true,
        }
      }
      return { ...s, progress: { ...s.progress, [exam]: { ...cur, ...updates } } }
    })
  },
  // 取消熟悉标记（恢复为未学习）
  unmarkKnown(exam, words) {
    const list = Array.isArray(words) ? words : [words]
    setState((s) => {
      const cur = { ...(s.progress[exam] || {}) }
      for (const w of list) delete cur[w]
      return { ...s, progress: { ...s.progress, [exam]: cur } }
    })
  },
  /* ---------- 阅读进度（独立统计，不进入 FSRS 学习队列，也不计入每日目标与正确率） ---------- */
  setReadingDone(id, done) {
    if (!id) return
    setState((s) => {
      const cur = mergeReading(s.reading)
      const next = { ...cur.done }
      if (done) next[id] = { done: true, at: Date.now() }
      else delete next[id]
      return { ...s, reading: { ...cur, done: next } }
    })
  },
  setReadingLast(id, para) {
    if (!id) return
    setState((s) => {
      const cur = mergeReading(s.reading)
      const p = Math.max(0, parseInt(para, 10) || 0)
      if (cur.last && cur.last.id === id && cur.last.para === p) return s
      return { ...s, reading: { ...cur, last: { id, para: p, at: Date.now() } } }
    })
  },
  // 累计阅读时长（秒）：按本地日期计入 reading.time，独立于背词统计
  addReadingTime(sec) {
    const n = Math.floor(Number(sec) || 0)
    if (n <= 0) return
    const add = Math.max(1, Math.min(600, n))
    const day = todayStr()
    setState((s) => {
      const cur = mergeReading(s.reading)
      const prev = cur.time[day] || 0
      const next = Math.min(86400, prev + add)
      if (next === prev) return s
      return { ...s, reading: { ...cur, time: { ...cur.time, [day]: next } } }
    })
  },
  // 导入文章（自动按原文链接/标题去重，最多保留 MAX_IMPORTED 篇）
  addReadingImported(list) {
    const items = Array.isArray(list) ? list : []
    const cur = mergeReading(state.reading)
    const seen = new Set()
    for (const a of cur.imported) { seen.add(dedupKey(a)); seen.add(a.id) }
    let added = 0, skipped = 0
    const merged = [...cur.imported]
    for (const a of items) {
      if (!a || !a.id || !Array.isArray(a.body) || !a.body.length) { skipped++; continue }
      const k = dedupKey(a)
      if (seen.has(k) || seen.has(a.id)) { skipped++; continue }
      seen.add(k); seen.add(a.id)
      merged.push(a)
      added++
    }
    const before = merged.length
    if (added) {
      merged.sort((x, y) => {
        const xd = x.publishedDate || (x.importedAt ? new Date(x.importedAt).toISOString().slice(0, 10) : '')
        const yd = y.publishedDate || (y.importedAt ? new Date(y.importedAt).toISOString().slice(0, 10) : '')
        if (xd !== yd) return yd.localeCompare(xd)
        return (y.importedAt || 0) - (x.importedAt || 0)
      })
      const kept = merged.slice(0, MAX_IMPORTED)
      setState((s) => ({ ...s, reading: { ...mergeReading(s.reading), imported: kept } }))
      return { added, skipped, dropped: Math.max(0, before - kept.length) }
    }
    return { added: 0, skipped, dropped: 0 }
  },
  removeReadingImported(id) {
    if (!id) return
    setState((s) => {
      const cur = mergeReading(s.reading)
      if (!cur.imported.some((a) => a.id === id)) return s
      const imported = cur.imported.filter((a) => a.id !== id)
      const done = { ...cur.done }
      delete done[id]
      const last = cur.last && cur.last.id === id ? null : cur.last
      return { ...s, reading: { ...cur, imported, done, last } }
    })
  },
  // section 为空则清空全部导入文章；同时清理对应已读记录与续读位置
  clearReadingImported(section) {
    setState((s) => {
      const cur = mergeReading(s.reading)
      const removed = cur.imported.filter((a) => !section || a.section === section)
      if (!removed.length) return s
      const ids = new Set(removed.map((a) => a.id))
      const imported = cur.imported.filter((a) => !ids.has(a.id))
      const done = { ...cur.done }
      for (const id of ids) delete done[id]
      const last = cur.last && ids.has(cur.last.id) ? null : cur.last
      return { ...s, reading: { ...cur, imported, done, last } }
    })
  },
  setReadingPref(patch) {
    setState((s) => {
      const cur = mergeReading(s.reading)
      const next = { ...cur }
      if (patch && Number(patch.fontSize)) {
        const fs = Number(patch.fontSize)
        next.fontSize = Math.max(15, Math.min(22, fs))
      }
      if (patch && patch.translation !== undefined) next.translation = !!patch.translation
      if (patch && patch.autoSync !== undefined) next.autoSync = !!patch.autoSync
      if (patch && patch.autoSyncMin !== undefined && AUTO_SYNC_MIN_OPTIONS.includes(Number(patch.autoSyncMin))) {
        next.autoSyncMin = Number(patch.autoSyncMin)
      }
      return { ...s, reading: next }
    })
  },
  /* ---------- 阅读生词本（仅本机，含词库外词汇） ---------- */
  addCustomWord(entry) {
    if (!entry || !String(entry.w || '').trim()) return false
    const w = String(entry.w).trim().slice(0, 60)
    const key = w.toLowerCase()
    setState((s) => {
      const cur = s.customWords && typeof s.customWords === 'object' ? s.customWords : {}
      if (cur[key]) return s
      const item = {
        w,
        ph: String(entry.ph || '').trim().slice(0, 80),
        t: (Array.isArray(entry.t) ? entry.t : (entry.t ? [entry.t] : []))
          .filter((x) => typeof x === 'string' && x.trim()).slice(0, 6).map((x) => x.trim().slice(0, 200)),
        from: String(entry.from || '').trim().slice(0, 120),
        at: Date.now(),
      }
      const merged = cleanCustomWords({ ...cur, [key]: item })
      return { ...s, customWords: merged }
    })
    return true
  },
  removeCustomWord(key) {
    const k = String(key || '').trim().toLowerCase()
    if (!k) return
    setState((s) => {
      const cur = s.customWords && typeof s.customWords === 'object' ? { ...s.customWords } : {}
      if (!cur[k]) return s
      delete cur[k]
      return { ...s, customWords: cur }
    })
  },
  clearCustomWords() {
    setState((s) => (Object.keys(s.customWords || {}).length ? { ...s, customWords: {} } : s))
  },
  resetExam(exam) {
    setState((s) => {
      const progress = { ...s.progress }
      delete progress[exam]
      const favorites = { ...s.favorites }
      delete favorites[exam]
      const examDates = { ...s.examDates }
      delete examDates[exam]
      return { ...s, progress, favorites, examDates }
    })
  },
}

const DAY = 86400000
