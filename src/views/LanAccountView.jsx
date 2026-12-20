import React, { useEffect, useState } from 'react'
import {
  ChevronLeft, Users, Plus, Crown, Shield, Trash2, Check, Pencil, LogOut,
  UserPlus, RefreshCw, KeyRound, Eye, EyeOff, RotateCcw, Wifi,
} from 'lucide-react'
import { useStore, store, summarizeState } from '../lib/store.js'
import { EXAMS } from '../lib/data.js'
import * as remote from '../lib/remote.js'

const EMOJIS = ['👑', '🧒', '👧', '👦', '🙂', '🦊', '🐼', '🐰', '🌟', '📚', '🎯', '🐯']

function examName(key) {
  return EXAMS.find((e) => e.key === key)?.full || key
}

function dateKey(d) {
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`
}

function fmtDate(ts) {
  if (!ts) return '—'
  try { return new Date(ts).toLocaleDateString('zh-CN') } catch { return '—' }
}

// 局域网账户管理：管理员可管理成员账户、重置密码/角色、开关注册；成员可改昵称与密码
export default function LanAccountView({ onBack, onLogout }) {
  useStore()
  const me = store.getActiveUser()
  const admin = me.role === 'admin'
  const [msg, setMsg] = useState('')
  const [err, setErr] = useState('')
  const [users, setUsers] = useState([])
  const [loading, setLoading] = useState(true)
  const [regOpen, setRegOpen] = useState(false)
  const [regBusy, setRegBusy] = useState(false)
  const [addOpen, setAddOpen] = useState(false)
  const [addForm, setAddForm] = useState({ username: '', name: '', password: '', role: 'member', emoji: '🧒' })
  const [editId, setEditId] = useState(null)
  const [editForm, setEditForm] = useState(null)
  const [detailId, setDetailId] = useState(null)
  const [details, setDetails] = useState({})
  const [profileOpen, setProfileOpen] = useState(false)
  const [profile, setProfile] = useState({ name: me.name, emoji: me.emoji })
  const [pwOpen, setPwOpen] = useState(false)
  const [pwForm, setPwForm] = useState({ current: '', next: '', confirm: '' })
  const [sync, setSync] = useState(remote.getSyncStatus())
  const [busy, setBusy] = useState(false)

  function flash(text) {
    setMsg(text)
    setTimeout(() => setMsg((m) => (m === text ? '' : m)), 2600)
  }

  function showErr(e) {
    const text = e?.message || '操作失败，请重试'
    setErr(text)
    setTimeout(() => setErr((x) => (x === text ? '' : x)), 4000)
  }

  async function refresh() {
    setLoading(true)
    try {
      const st = await remote.probeStatus()
      setRegOpen(!!st.registrationOpen)
      if (store.isAdmin()) {
        const list = await remote.adminListUsers()
        setUsers(list)
      } else {
        setUsers([])
      }
    } catch (e) {
      showErr(e)
    } finally {
      setLoading(false)
    }
  }

  useEffect(() => {
    refresh()
    const onSync = (e) => setSync(e.detail || remote.getSyncStatus())
    window.addEventListener('cihai-lan-sync', onSync)
    return () => window.removeEventListener('cihai-lan-sync', onSync)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  async function toggleRegistration() {
    if (regBusy) return
    setRegBusy(true)
    try {
      const next = await remote.adminSetRegistration(!regOpen)
      setRegOpen(next)
      flash(next ? '已开放注册：成员可自行注册学习账户' : '已关闭注册：仅管理员可创建账户')
    } catch (e) { showErr(e) } finally { setRegBusy(false) }
  }

  async function addUser(e) {
    e.preventDefault()
    if (busy) return
    if (addForm.password.length < 6) { showErr(new Error('密码至少 6 位')); return }
    setBusy(true)
    try {
      const u = await remote.adminCreateUser({
        username: addForm.username.trim(),
        name: addForm.name.trim(),
        password: addForm.password,
        role: addForm.role,
        emoji: addForm.emoji,
      })
      setAddOpen(false)
      setAddForm({ username: '', name: '', password: '', role: 'member', emoji: '🧒' })
      await refresh()
      flash(`已添加账户「${u.name}」`)
    } catch (ex) { showErr(ex) } finally { setBusy(false) }
  }

  function startEdit(u) {
    setEditId(u.id)
    setEditForm({ username: u.username, name: u.name, emoji: u.emoji, role: u.role, password: '' })
  }

  async function saveEdit(e, targetId) {
    e.preventDefault()
    if (!editForm || busy) return
    setBusy(true)
    try {
      const patch = {
        username: editForm.username.trim(),
        name: editForm.name.trim(),
        emoji: editForm.emoji,
        role: editForm.role,
      }
      if (editForm.password) patch.password = editForm.password
      const updated = await remote.adminUpdateUser(targetId, patch)
      if (targetId === me.id) store.updateRemoteUser(updated)
      setEditId(null); setEditForm(null)
      await refresh()
      flash('账户信息已保存')
    } catch (ex) { showErr(ex) } finally { setBusy(false) }
  }

  async function removeUser(u) {
    if (!window.confirm(`确定删除账户「${u.name}」（${u.username}）吗？该账户在 NAS 上的学习记录会一并删除且不可恢复，建议先让其导出备份。`)) return
    try {
      await remote.adminDeleteUser(u.id)
      if (detailId === u.id) setDetailId(null)
      await refresh()
      flash('账户已删除')
    } catch (e) { showErr(e) }
  }

  async function resetData(u) {
    if (!window.confirm(`确定清空「${u.name}」在 NAS 上的全部学习记录吗？账户本身会保留，此操作不可恢复。`)) return
    try {
      await remote.adminResetUserState(u.id)
      setDetails((d) => { const n = { ...d }; delete n[u.id]; return n })
      flash(`已清空「${u.name}」的学习记录`)
    } catch (e) { showErr(e) }
  }

  async function toggleDetail(u) {
    if (detailId === u.id) { setDetailId(null); return }
    setDetailId(u.id)
    if (details[u.id]?.loaded) return
    setDetails((d) => ({ ...d, [u.id]: { loading: true } }))
    try {
      const state = await remote.adminGetUserState(u.id)
      setDetails((d) => ({ ...d, [u.id]: { loaded: true, summary: summarizeState(state) } }))
    } catch (e) {
      setDetails((d) => ({ ...d, [u.id]: { loaded: false, error: e.message || '读取失败' } }))
    }
  }

  async function saveProfile(e) {
    e.preventDefault()
    if (busy) return
    setBusy(true)
    try {
      const u = await remote.updateProfile({ name: profile.name.trim(), emoji: profile.emoji })
      store.updateRemoteUser(u)
      setProfileOpen(false)
      flash('个人资料已保存')
    } catch (ex) { showErr(ex) } finally { setBusy(false) }
  }

  async function savePassword(e) {
    e.preventDefault()
    if (busy) return
    if (pwForm.next.length < 6) { showErr(new Error('新密码至少 6 位')); return }
    if (pwForm.next !== pwForm.confirm) { showErr(new Error('两次输入的新密码不一致')); return }
    setBusy(true)
    try {
      await remote.changePassword(pwForm.current, pwForm.next)
      setPwForm({ current: '', next: '', confirm: '' })
      setPwOpen(false)
      flash('密码已修改，其他设备上的登录已退出')
    } catch (ex) { showErr(ex) } finally { setBusy(false) }
  }

  async function doLogout() {
    if (busy) return
    setBusy(true)
    try {
      await onLogout()
    } catch (e) {
      showErr(e)
      setBusy(false)
    }
  }

  const syncText = sync.status === 'saving' ? '保存中…'
    : sync.status === 'error' ? `同步失败：${sync.message || '请检查服务'}`
      : sync.status === 'saved' ? '学习记录已同步到 NAS' : '已连接 NAS 账户服务'

  const detail = detailId ? details[detailId] : null

  return (
    <div className="view account-view lan-account-view">
      <header className="view-header acct-head">
        <button className="icon-btn" onClick={onBack} title="返回设置"><ChevronLeft size={20} /></button>
        <div>
          <h1>账户管理</h1>
          <p className="sub">局域网账户 · 学习记录保存在 NAS，多设备登录同一账户即可继续</p>
        </div>
      </header>

      <section className="panel me-card">
        <div className="me-avatar">{me.emoji}</div>
        <div className="me-info">
          <strong>{me.name}</strong>
          <span className={`role-badge ${me.role}`}>
            {admin ? <><Crown size={11} /> 管理员</> : <><Users size={11} /> 学习成员</>}
          </span>
          <span className="lan-sub">用户名：{me.username || '—'}</span>
        </div>
        <div className="lan-me-actions">
          <button className="mini-btn" onClick={() => { setProfile({ name: me.name, emoji: me.emoji }); setProfileOpen((v) => !v) }}>
            <Pencil size={13} /> 资料
          </button>
          <button className="mini-btn" onClick={() => setPwOpen((v) => !v)}><KeyRound size={13} /> 改密码</button>
        </div>
      </section>

      <div className="lan-sync-line">
        <Wifi size={13} /> {syncText}
      </div>

      {profileOpen && (
        <form className="user-form panel" onSubmit={saveProfile}>
          <div className="form-row">
            <label>昵称</label>
            <input className="text-input" value={profile.name} maxLength={16} onChange={(e) => setProfile({ ...profile, name: e.target.value })} />
          </div>
          <div className="form-row">
            <label>头像</label>
            <div className="emoji-pick">
              {EMOJIS.map((em) => (
                <button type="button" key={em} className={profile.emoji === em ? 'active' : ''} onClick={() => setProfile({ ...profile, emoji: em })}>{em}</button>
              ))}
            </div>
          </div>
          <div className="form-actions">
            <button className="mini-btn primary" type="submit" disabled={busy}>保存资料</button>
            <button className="mini-btn" type="button" onClick={() => setProfileOpen(false)}>取消</button>
          </div>
        </form>
      )}

      {pwOpen && (
        <form className="user-form panel" onSubmit={savePassword}>
          <div className="form-row">
            <label>当前密码</label>
            <input className="text-input" type="password" autoComplete="current-password" value={pwForm.current}
              onChange={(e) => setPwForm({ ...pwForm, current: e.target.value })} />
          </div>
          <div className="form-row">
            <label>新密码</label>
            <input className="text-input" type="password" autoComplete="new-password" placeholder="至少 6 位" value={pwForm.next}
              onChange={(e) => setPwForm({ ...pwForm, next: e.target.value })} />
          </div>
          <div className="form-row">
            <label>确认新密码</label>
            <input className="text-input" type="password" autoComplete="new-password" value={pwForm.confirm}
              onChange={(e) => setPwForm({ ...pwForm, confirm: e.target.value })} />
          </div>
          <div className="form-actions">
            <button className="mini-btn primary" type="submit" disabled={busy}>修改密码</button>
            <button className="mini-btn" type="button" onClick={() => setPwOpen(false)}>取消</button>
          </div>
        </form>
      )}

      {admin && (
        <section className="panel">
          <div className="panel-head">
            <div className="panel-title"><UserPlus size={17} /> 注册设置</div>
            <button
              type="button" role="switch" aria-checked={regOpen}
              className={`lan-switch ${regOpen ? 'on' : ''}`}
              disabled={regBusy}
              onClick={toggleRegistration}
            ><span /></button>
          </div>
          <p className="setting-note">
            {regOpen
              ? '注册已开放：知道服务地址的人可在登录页自行注册「学习成员」账户。'
              : '注册已关闭：登录页不显示注册入口，仅管理员可在下方创建账户。'}
            {' '}管理员账户只能由管理员在账户列表中修改角色，注册用户始终为学习成员。
          </p>
        </section>
      )}

      {admin && (
        <section className="panel">
          <div className="panel-head">
            <div className="panel-title"><Users size={17} /> 账户列表（{users.length}）</div>
            <div className="lan-panel-actions">
              <button className="mini-btn" onClick={refresh} disabled={loading}><RefreshCw size={13} className={loading ? 'spin' : ''} /> 刷新</button>
              <button className="mini-btn primary" onClick={() => setAddOpen((v) => !v)}><Plus size={14} /> 添加账户</button>
            </div>
          </div>

          {addOpen && (
            <form className="user-form add-form" onSubmit={addUser}>
              <div className="form-row">
                <label>用户名</label>
                <input className="text-input" value={addForm.username} autoCapitalize="off" spellCheck={false}
                  placeholder="登录用，2–20 位字母/数字/_ . -"
                  onChange={(e) => setAddForm({ ...addForm, username: e.target.value })} />
              </div>
              <div className="form-row">
                <label>昵称</label>
                <input className="text-input" value={addForm.name} maxLength={16} placeholder="如：小明（可留空，默认同用户名）"
                  onChange={(e) => setAddForm({ ...addForm, name: e.target.value })} />
              </div>
              <div className="form-row">
                <label>初始密码</label>
                <input className="text-input" type="password" autoComplete="new-password" value={addForm.password} placeholder="至少 6 位"
                  onChange={(e) => setAddForm({ ...addForm, password: e.target.value })} />
              </div>
              <div className="form-row">
                <label>头像</label>
                <div className="emoji-pick">
                  {EMOJIS.map((em) => (
                    <button type="button" key={em} className={addForm.emoji === em ? 'active' : ''} onClick={() => setAddForm({ ...addForm, emoji: em })}>{em}</button>
                  ))}
                </div>
              </div>
              <div className="form-row">
                <label>身份</label>
                <div className="role-pick">
                  <button type="button" className={addForm.role === 'member' ? 'active' : ''} onClick={() => setAddForm({ ...addForm, role: 'member' })}>学习成员</button>
                  <button type="button" className={addForm.role === 'admin' ? 'active' : ''} onClick={() => setAddForm({ ...addForm, role: 'admin' })}>管理员</button>
                </div>
              </div>
              <div className="form-actions">
                <button className="mini-btn primary" type="submit" disabled={busy}>添加账户</button>
                <button className="mini-btn" type="button" onClick={() => setAddOpen(false)}>取消</button>
              </div>
            </form>
          )}

          {loading && users.length === 0 ? (
            <div className="empty-mini"><RefreshCw size={14} className="spin" /> 正在读取账户…</div>
          ) : (
            <div className="user-list">
              {users.map((u) => {
                const isMe = u.id === me.id
                return (
                  <div className={`user-card ${isMe ? 'me' : ''}`} key={u.id}>
                    <div className="uc-top">
                      <span className="uc-emoji">{u.emoji}</span>
                      <div className="uc-name">
                        <strong>{u.name} {isMe && <em>当前</em>}</strong>
                        <span>{u.role === 'admin' ? '管理员' : '学习成员'} · 用户名 {u.username} · 创建于 {fmtDate(u.createdAt)}</span>
                      </div>
                      <div className="uc-actions">
                        <button className="mini-btn" onClick={() => startEdit(u)}><Pencil size={13} /> 编辑</button>
                        {!isMe && (
                          <button className="mini-btn danger" title="删除账户" onClick={() => removeUser(u)}><Trash2 size={13} /></button>
                        )}
                      </div>
                    </div>

                    {editId === u.id && editForm && (
                      <form className="user-form inline" onSubmit={(e) => saveEdit(e, u.id)}>
                        <div className="form-row">
                          <label>用户名</label>
                          <input className="text-input" value={editForm.username} autoCapitalize="off" spellCheck={false}
                            onChange={(e) => setEditForm({ ...editForm, username: e.target.value })} />
                        </div>
                        <div className="form-row">
                          <label>昵称</label>
                          <input className="text-input" value={editForm.name} maxLength={16}
                            onChange={(e) => setEditForm({ ...editForm, name: e.target.value })} />
                        </div>
                        <div className="form-row">
                          <label>头像</label>
                          <div className="emoji-pick">
                            {EMOJIS.map((em) => (
                              <button type="button" key={em} className={editForm.emoji === em ? 'active' : ''} onClick={() => setEditForm({ ...editForm, emoji: em })}>{em}</button>
                            ))}
                          </div>
                        </div>
                        <div className="form-row">
                          <label>身份</label>
                          <div className="role-pick">
                            <button type="button" className={editForm.role === 'member' ? 'active' : ''} onClick={() => setEditForm({ ...editForm, role: 'member' })}>学习成员</button>
                            <button type="button" className={editForm.role === 'admin' ? 'active' : ''} onClick={() => setEditForm({ ...editForm, role: 'admin' })}>管理员</button>
                          </div>
                        </div>
                        <div className="form-row">
                          <label>重置密码</label>
                          <input className="text-input" type="password" autoComplete="new-password" value={editForm.password}
                            placeholder="留空表示不修改；至少 6 位"
                            onChange={(e) => setEditForm({ ...editForm, password: e.target.value })} />
                        </div>
                        <div className="form-actions">
                          <button className="mini-btn primary" type="submit" disabled={busy}>保存</button>
                          <button className="mini-btn" type="button" onClick={() => { setEditId(null); setEditForm(null) }}>取消</button>
                        </div>
                      </form>
                    )}

                    <div className="uc-tools">
                      <button className="link-btn" onClick={() => toggleDetail(u)}>
                        {detailId === u.id ? <EyeOff size={13} /> : <Eye size={13} />}
                        {detailId === u.id ? '收起详情' : '学习详情'}
                      </button>
                      {!isMe && (
                        <button className="link-btn danger-text" onClick={() => resetData(u)}><RotateCcw size={13} /> 清空记录</button>
                      )}
                    </div>

                    {detailId === u.id && (
                      <div className="uc-detail">
                        {detail?.loading && <div className="empty-mini">正在读取学习记录…</div>}
                        {detail?.error && <div className="form-err">{detail.error}</div>}
                        {detail?.loaded && <LanUserDetail s={detail.summary} />}
                      </div>
                    )}
                  </div>
                )
              })}
            </div>
          )}
        </section>
      )}

      {!admin && (
        <div className="tip-box">
          <Shield size={16} />
          <span>当前是学习成员账户。添加/删除账户、修改角色与注册开关仅管理员可见；如需帮助请联系管理员。</span>
        </div>
      )}

      <section className="panel">
        <div className="panel-head"><div className="panel-title"><Shield size={17} /> 关于局域网账户</div></div>
        <p className="setting-note">
          账户与学习记录保存在 NAS 的账户数据目录（默认 <code>~/.vocab_hub</code>），密码以 PBKDF2 加盐哈希保存，登录后用会话令牌访问；
          AI API Key 只保存在当前浏览器，不会同步到 NAS。局域网内其他设备打开同一个词海地址并登录，即可继续自己的学习进度。
          管理员可在上方开关「开放注册」：关闭后只能由管理员创建账户。
        </p>
        <div className="data-actions">
          <button className="data-btn danger-soft" onClick={doLogout} disabled={busy}><LogOut size={16} /> 退出登录</button>
        </div>
      </section>

      {msg && <div className="toast"><Check size={16} /> {msg}</div>}
      {err && <div className="toast toast-err">{err}</div>}
    </div>
  )
}

function LanUserDetail({ s }) {
  const days = []
  for (let i = 6; i >= 0; i--) {
    const d = new Date(Date.now() - i * 86400000)
    const key = dateKey(d)
    const rec = s.daily[key] || { total: 0 }
    days.push({ key, label: `${d.getMonth() + 1}/${d.getDate()}`, total: rec.total || 0 })
  }
  return (
    <>
      <div className="uc-stats">
        <div><strong>{s.today.total}</strong><span>今日 / {s.goal}</span></div>
        <div><strong>{s.streak}</strong><span>连续天数</span></div>
        <div><strong>{s.studied}</strong><span>已学词数</span></div>
        <div><strong>{s.mastered}</strong><span>已掌握</span></div>
        <div><strong>{s.weak}</strong><span>薄弱词</span></div>
        <div><strong>{s.accuracy}%</strong><span>正确率</span></div>
      </div>
      <div className="uc-detail-title">各词库学习情况</div>
      {s.perExam.length === 0 ? (
        <div className="empty-mini">还没有学习记录</div>
      ) : (
        <div className="uc-exam-list">
          {s.perExam.map((e) => (
            <div key={e.exam} className="uc-exam-row">
              <span className="uce-name">{examName(e.exam)}</span>
              <span>已学 <b>{e.studied}</b></span>
              <span>掌握 <b>{e.mastered}</b></span>
              <span>薄弱 <b>{e.weak}</b></span>
            </div>
          ))}
        </div>
      )}
      <div className="uc-detail-title">最近 7 天学习量</div>
      <div className="uc-days">
        {days.map((d) => (
          <div key={d.key}><strong>{d.total}</strong><span>{d.label}</span></div>
        ))}
      </div>
      <div className="uc-meta">当前词库：{examName(s.activeExam)} · 最近学习：{s.lastDate || '暂无'}</div>
    </>
  )
}
