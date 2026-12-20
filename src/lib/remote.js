// 局域网账户：会话管理、API 调用与学习状态同步（NAS 上的 vocab_hub.py）
// 说明：这是可选的「局域网账户模式」。未配置/连接不到服务时，应用仍按原来的本机账户模式运行。
const AUTH_KEY = 'cihai_vocab_lan_auth_v1'
const HUB_KEY = 'cihai_vocab_lan_hub_v1'
const SYNC_DELAY = 800
const SYNC_TIMEOUT = 15000
const RETRY_MAX = 3

function normalizeHubUrl(raw) {
  let s = String(raw || '').trim()
  if (!s) return ''
  if (!/^https?:\/\//i.test(s)) s = 'http://' + s
  return s.replace(/\/+$/, '')
}

function resolveHubBase() {
  if (typeof window === 'undefined') return ''
  try {
    const q = new URLSearchParams(window.location.search).get('hub')
    if (q) {
      const v = normalizeHubUrl(q)
      if (v) { localStorage.setItem(HUB_KEY, v); return v }
    }
    const saved = localStorage.getItem(HUB_KEY)
    if (saved) return normalizeHubUrl(saved)
  } catch { /* ignore */ }
  // 未显式配置时，在 NAS 的局域网地址上默认探测同主机的 8787 端口；
  // 本机 localhost 不自动探测（开发/离线场景避免多余请求与报错），需要时用 ?hub= 或保存地址。
  const host = window.location.hostname
  if ((window.location.protocol === 'http:' || window.location.protocol === 'https:')
      && host && !['localhost', '127.0.0.1', '::1', '[::1]'].includes(host)) {
    return `${window.location.protocol}//${host}:8787`
  }
  return ''
}

let hubBase = resolveHubBase()

function loadSession() {
  try {
    const raw = localStorage.getItem(AUTH_KEY)
    if (!raw) return null
    const s = JSON.parse(raw)
    if (!s || !s.token || !s.user) return null
    return s
  } catch { return null }
}

let session = loadSession()

// 同步状态（供设置/账户页展示）
let syncState = { status: 'idle', message: '', at: 0 }
let pendingState = null
let pendingTimer = null
let inflight = null
let retryCount = 0
let lastSyncedAt = 0

function setSync(status, message = '') {
  syncState = { status, message, at: Date.now() }
  try { window.dispatchEvent(new CustomEvent('cihai-lan-sync', { detail: syncState })) } catch { /* ignore */ }
}

export function getSyncStatus() {
  return { ...syncState, lastSyncedAt }
}

export function getHubBase() {
  return hubBase
}

export function setHubBase(raw) {
  const next = normalizeHubUrl(raw)
  hubBase = next
  try {
    if (next) localStorage.setItem(HUB_KEY, next)
    else localStorage.removeItem(HUB_KEY)
  } catch { /* ignore */ }
  if (session && session.hubBase !== next) {
    clearSession()
  }
  return hubBase
}

export function getSession() {
  return session ? { ...session, user: { ...session.user } } : null
}

export function getToken() {
  return session?.token || ''
}

export function clearSession() {
  session = null
  try { localStorage.removeItem(AUTH_KEY) } catch { /* ignore */ }
  pendingState = null
  if (pendingTimer) { clearTimeout(pendingTimer); pendingTimer = null }
}

export function setSession(token, user) {
  session = { hubBase, token, user }
  try { localStorage.setItem(AUTH_KEY, JSON.stringify(session)) } catch { /* ignore */ }
}

export function updateSessionUser(user) {
  if (!session) return
  session = { ...session, user }
  try { localStorage.setItem(AUTH_KEY, JSON.stringify(session)) } catch { /* ignore */ }
}

async function request(path, opts = {}) {
  const { method = 'GET', body, timeout = 8000, token = null, auth = true } = opts
  const base = hubBase
  if (!base) throw new Error('未配置局域网账户服务地址')
  const headers = {}
  if (body !== undefined) headers['Content-Type'] = 'application/json'
  const tk = token !== null ? token : (auth ? session?.token : '')
  if (tk) headers.Authorization = 'Bearer ' + tk
  const ctrl = typeof AbortController !== 'undefined' ? new AbortController() : null
  const timer = ctrl ? setTimeout(() => ctrl.abort(), timeout) : null
  let res
  try {
    res = await fetch(base + path, {
      method, headers,
      body: body !== undefined ? JSON.stringify(body) : undefined,
      signal: ctrl?.signal,
    })
  } catch (e) {
    if (timer) clearTimeout(timer)
    if (e?.name === 'AbortError') throw new Error('连接局域网账户服务超时')
    throw new Error('无法连接局域网账户服务')
  }
  if (timer) clearTimeout(timer)
  let data = null
  try { data = await res.json() } catch { /* ignore */ }
  if (!res.ok || !data || data.ok === false) {
    const err = new Error((data && data.message) || `请求失败（${res.status}）`)
    err.status = res.status
    err.code = (data && data.error) || 'error'
    if (data && data.retryAfter) err.retryAfter = data.retryAfter
    throw err
  }
  return data
}

export async function probeStatus(base = hubBase, timeout = 2000) {
  if (!base) throw new Error('未配置局域网账户服务地址')
  const saved = hubBase
  if (base !== hubBase) hubBase = normalizeHubUrl(base)
  try {
    return await request('/api/auth/status', { auth: false, timeout })
  } finally {
    if (base !== saved) hubBase = saved
  }
}

// 启动探测：优先沿用已保存的服务地址；自动探测（同主机 :8787）失败时安静回退本机模式
export async function bootstrap() {
  let saved = ''
  let base = hubBase
  try { saved = localStorage.getItem(HUB_KEY) || '' } catch { /* ignore */ }
  if (!base) return { mode: 'local' }
  let status
  try {
    status = await probeStatus(base, 2000)
  } catch (e) {
    if (saved) return { mode: 'lan', phase: 'offline', hubBase: base, error: e.message || '无法连接局域网账户服务' }
    return { mode: 'local' }
  }
  if (!status || !status.ok) return { mode: 'local' }
  if (session && session.hubBase === base && session.token) {
    try {
      const me = await request('/api/auth/me', { timeout: 4000 })
      const st = await request('/api/state', { timeout: 8000 })
      updateSessionUser(me.user)
      return { mode: 'lan', phase: 'app', hubBase: base, user: me.user, state: st.state }
    } catch (e) {
      if (e.status === 401 || e.status === 403) {
        clearSession()
        return { mode: 'lan', phase: status.needsSetup ? 'setup' : 'login', hubBase: base, status }
      }
      return { mode: 'lan', phase: 'offline', hubBase: base, status, error: e.message || '无法连接局域网账户服务' }
    }
  }
  return { mode: 'lan', phase: status.needsSetup ? 'setup' : 'login', hubBase: base, status }
}

export async function authSetup(username, name, password) {
  const r = await request('/api/auth/setup', { method: 'POST', auth: false, body: { username, name, password }, timeout: 12000 })
  return { token: r.token, user: r.user }
}

export async function authRegister(username, name, password) {
  const r = await request('/api/auth/register', { method: 'POST', auth: false, body: { username, name, password }, timeout: 12000 })
  return { token: r.token, user: r.user }
}

export async function authLogin(username, password) {
  const r = await request('/api/auth/login', { method: 'POST', auth: false, body: { username, password }, timeout: 12000 })
  return { token: r.token, user: r.user }
}

// 登录/注册成功后拉取该账户在 NAS 上的学习状态，并保存会话
export async function enterLan(token, user) {
  const st = await request('/api/state', { token, timeout: 10000 })
  setSession(token, user)
  retryCount = 0
  setSync('saved')
  return { user, state: st.state }
}

export async function logoutLan() {
  const tok = session?.token
  try { await flushState() } catch { /* 即使同步失败也允许退出 */ }
  if (tok) {
    try { await request('/api/auth/logout', { method: 'POST', token: tok, body: {}, timeout: 4000 }) } catch { /* ignore */ }
  }
  clearSession()
  setSync('idle')
}

export async function fetchMe() {
  const r = await request('/api/auth/me', { timeout: 4000 })
  updateSessionUser(r.user)
  return r.user
}

export async function changePassword(current, newPassword) {
  await request('/api/auth/password', { method: 'POST', body: { current, newPassword }, timeout: 12000 })
}

export async function updateProfile(patch) {
  const r = await request('/api/auth/profile', { method: 'PATCH', body: patch, timeout: 6000 })
  updateSessionUser(r.user)
  return r.user
}

/* ---------- 管理员接口 ---------- */
export async function adminListUsers() {
  const r = await request('/api/admin/users', { timeout: 6000 })
  return r.users || []
}

export async function adminCreateUser(payload) {
  const r = await request('/api/admin/users', { method: 'POST', body: payload, timeout: 12000 })
  return r.user
}

export async function adminUpdateUser(id, patch) {
  const r = await request(`/api/admin/users/${encodeURIComponent(id)}`, { method: 'PATCH', body: patch, timeout: 12000 })
  if (session && r.user && session.user.id === r.user.id) updateSessionUser(r.user)
  return r.user
}

export async function adminDeleteUser(id) {
  await request(`/api/admin/users/${encodeURIComponent(id)}`, { method: 'DELETE', timeout: 6000 })
}

export async function adminGetUserState(id) {
  const r = await request(`/api/admin/users/${encodeURIComponent(id)}/state`, { timeout: 8000 })
  return r.state
}

export async function adminResetUserState(id) {
  await request(`/api/admin/users/${encodeURIComponent(id)}/reset`, { method: 'POST', body: {}, timeout: 6000 })
}

export async function adminSetRegistration(open) {
  const r = await request('/api/admin/settings', { method: 'PATCH', body: { registrationOpen: !!open }, timeout: 6000 })
  return !!r.registrationOpen
}

/* ---------- 学习状态同步（防抖保存；localStorage 仍作本机缓存） ---------- */
function sanitizeState(st) {
  // API Key 不上传 NAS，仅保留在本机浏览器
  const settings = (st && st.settings) || {}
  const ai = (settings.ai) || {}
  return {
    ...st,
    settings: { ...settings, ai: { ...ai, apiKey: '' } },
  }
}

export function queueStateSave(state) {
  if (!session?.token) return
  pendingState = state
  setSync('saving')
  if (pendingTimer) clearTimeout(pendingTimer)
  pendingTimer = setTimeout(() => { flushState().catch(() => {}) }, SYNC_DELAY)
}

export function flushState() {
  if (pendingTimer) { clearTimeout(pendingTimer); pendingTimer = null }
  if (!session?.token) return Promise.resolve()
  if (inflight) return inflight.then(() => flushState())
  if (!pendingState) return Promise.resolve()
  const snapshot = pendingState
  pendingState = null
  const token = session.token
  setSync('saving')
  inflight = request('/api/state', { method: 'PUT', token, body: { state: sanitizeState(snapshot) }, timeout: SYNC_TIMEOUT })
    .then(() => {
      retryCount = 0
      lastSyncedAt = Date.now()
      if (pendingState) {
        setSync('saving')
        if (!pendingTimer) pendingTimer = setTimeout(() => { flushState().catch(() => {}) }, SYNC_DELAY)
      } else {
        setSync('saved')
      }
    })
    .catch((e) => {
      if (!pendingState) pendingState = snapshot
      setSync('error', e.message || '同步失败')
      if (e.status === 401 || e.status === 403) {
        try { window.dispatchEvent(new CustomEvent('cihai-lan-auth-expired')) } catch { /* ignore */ }
      } else if (retryCount < RETRY_MAX) {
        retryCount += 1
        if (pendingTimer) clearTimeout(pendingTimer)
        pendingTimer = setTimeout(() => { flushState().catch(() => {}) }, 3000 * retryCount)
      }
      throw e
    })
    .finally(() => { inflight = null })
  return inflight
}

// 页面关闭/切后台时尽力把待同步数据发出去（keepalive 可在页面卸载后完成）
export function flushOnLeave() {
  if (!session?.token || !pendingState) return
  const snapshot = pendingState
  pendingState = null
  try {
    fetch(hubBase + '/api/state', {
      method: 'PUT',
      keepalive: true,
      headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + session.token },
      body: JSON.stringify({ state: sanitizeState(snapshot) }),
    }).catch(() => {})
  } catch { /* ignore */ }
}
