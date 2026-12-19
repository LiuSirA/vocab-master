import React, { useState } from 'react'
import {
  ChevronLeft, Users, Plus, Crown, Shield, KeyRound, Trash2, Download,
  RotateCcw, Eye, EyeOff, Check, LogIn, Pencil,
} from 'lucide-react'
import { useStore, store } from '../lib/store.js'
import { EXAMS } from '../lib/data.js'
import { downloadJSON, backupFilename } from '../lib/backup.js'

const EMOJIS = ['👑', '🧒', '👧', '👦', '🙂', '🦊', '🐼', '🐰', '🌟', '📚', '🎯', '🐯']

function examName(key) {
  return EXAMS.find((e) => e.key === key)?.full || key
}

function dateKey(d) {
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`
}

export default function AccountView({ onBack }) {
  useStore()
  const me = store.getActiveUser()
  const users = store.getUsers()
  const admin = me.role === 'admin'
  const [msg, setMsg] = useState('')
  const [pinFor, setPinFor] = useState(null)
  const [pin, setPin] = useState('')
  const [pinErr, setPinErr] = useState('')
  const [detailId, setDetailId] = useState(null)
  const [editId, setEditId] = useState(null)
  const [editForm, setEditForm] = useState(null)
  const [addOpen, setAddOpen] = useState(false)
  const [addForm, setAddForm] = useState({ name: '', emoji: '🧒', role: 'member', pin: '' })

  const summaries = {}
  for (const u of users) summaries[u.id] = store.getUserSummary(u.id)

  function flash(text) {
    setMsg(text)
    setTimeout(() => setMsg((m) => (m === text ? '' : m)), 2400)
  }

  function askSwitch(u) {
    if (u.id === me.id) return
    if (u.pin) { setPinFor(u.id); setPin(''); setPinErr(''); return }
    const r = store.switchUser(u.id)
    if (!r.ok) flash(r.error)
  }

  function confirmPin(e, u) {
    e.preventDefault()
    const r = store.switchUser(u.id, pin)
    if (!r.ok) { setPinErr(r.error); return }
    setPinFor(null); setPin('')
  }

  function startEdit(u) {
    setEditId(u.id)
    setEditForm({ name: u.name, emoji: u.emoji, role: u.role, pin: u.pin })
  }

  function saveEdit(e) {
    e.preventDefault()
    const r = store.updateUser(editId, editForm)
    if (!r.ok) { flash(r.error); return }
    setEditId(null); setEditForm(null)
    flash('账户信息已保存')
  }

  function removeUser(u) {
    if (window.confirm(`确定删除账户「${u.name}」吗？该账户的学习记录会一并删除且不可恢复，建议先导出备份。`)) {
      const r = store.removeUser(u.id)
      flash(r.ok ? '账户已删除' : r.error)
    }
  }

  function resetData(u) {
    if (window.confirm(`确定清空「${u.name}」的全部学习记录吗？账户本身会保留，此操作不可恢复。`)) {
      const r = store.resetUserData(u.id)
      flash(r.ok ? `已清空「${u.name}」的学习记录` : r.error)
    }
  }

  function exportUser(u) {
    const data = store.buildUserBackupFor(u.id)
    if (!data) { flash('导出失败'); return }
    downloadJSON(data, backupFilename(`词海备份_${u.name}`))
    flash(`已导出「${u.name}」的账户备份`)
  }

  function exportAll() {
    downloadJSON(store.buildFullBackup(), backupFilename('词海全量备份'))
    flash('已导出全部账户备份')
  }

  function addUser(e) {
    e.preventDefault()
    const r = store.addUser(addForm)
    if (!r.ok) { flash(r.error); return }
    setAddOpen(false)
    setAddForm({ name: '', emoji: '🧒', role: 'member', pin: '' })
    flash(`已添加账户「${r.user.name}」`)
  }

  return (
    <div className="view account-view">
      <header className="view-header acct-head">
        <button className="icon-btn" onClick={onBack} title="返回设置"><ChevronLeft size={20} /></button>
        <div>
          <h1>账户与家长管理</h1>
          <p className="sub">多用户独立数据 · 管理员可查看全部成员学习情况</p>
        </div>
      </header>

      <section className="panel me-card">
        <div className="me-avatar">{me.emoji}</div>
        <div className="me-info">
          <strong>{me.name}</strong>
          <span className={`role-badge ${me.role}`}>
            {me.role === 'admin' ? <><Crown size={11} /> 管理员（家长）</> : <><Users size={11} /> 学习成员</>}
          </span>
        </div>
        <button className="mini-btn" onClick={() => startEdit(me)}><Pencil size={13} /> 编辑资料</button>
      </section>

      {editId === me.id && editForm && (
        <EditForm
          form={editForm} setForm={setEditForm} admin={admin}
          onSubmit={saveEdit} onCancel={() => { setEditId(null); setEditForm(null) }}
        />
      )}

      <section className="panel">
        <div className="panel-head">
          <div className="panel-title"><Users size={17} /> 账户列表（{users.length}）</div>
          {admin && (
            <button className="mini-btn primary" onClick={() => setAddOpen((v) => !v)}>
              <Plus size={14} /> 添加账户
            </button>
          )}
        </div>

        {addOpen && admin && (
          <form className="user-form add-form" onSubmit={addUser}>
            <div className="form-row">
              <label>昵称</label>
              <input
                className="text-input" value={addForm.name} maxLength={16}
                placeholder="如：小明"
                onChange={(e) => setAddForm({ ...addForm, name: e.target.value })}
              />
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
            <div className="form-row">
              <label>PIN 码</label>
              <input
                className="text-input" value={addForm.pin} placeholder="4-6 位数字，可留空"
                inputMode="numeric"
                onChange={(e) => setAddForm({ ...addForm, pin: e.target.value.replace(/\D/g, '').slice(0, 6) })}
              />
            </div>
            <div className="form-actions">
              <button className="mini-btn primary" type="submit">添加账户</button>
              <button className="mini-btn" type="button" onClick={() => setAddOpen(false)}>取消</button>
            </div>
          </form>
        )}

        <div className="user-list">
          {users.map((u) => {
            const s = summaries[u.id]
            const isMe = u.id === me.id
            return (
              <div className={`user-card ${isMe ? 'me' : ''}`} key={u.id}>
                <div className="uc-top">
                  <span className="uc-emoji">{u.emoji}</span>
                  <div className="uc-name">
                    <strong>{u.name} {isMe && <em>当前</em>}</strong>
                    <span>
                      {u.role === 'admin' ? '管理员（家长）' : '学习成员'}
                      {u.pin ? ' · 已设 PIN' : ' · 无 PIN'}
                    </span>
                  </div>
                  <div className="uc-actions">
                    {!isMe && (
                      <button className="mini-btn" onClick={() => askSwitch(u)}><LogIn size={13} /> 切换</button>
                    )}
                    {admin && !isMe && (
                      <button className="mini-btn danger" title="删除账户" onClick={() => removeUser(u)}><Trash2 size={13} /></button>
                    )}
                  </div>
                </div>

                <div className="uc-stats">
                  <div><strong>{s.today.total}</strong><span>今日 / {s.goal}</span></div>
                  <div><strong>{s.streak}</strong><span>连续天数</span></div>
                  <div><strong>{s.studied}</strong><span>已学词数</span></div>
                  <div><strong>{s.mastered}</strong><span>已掌握</span></div>
                  <div><strong>{s.weak}</strong><span>薄弱词</span></div>
                  <div><strong>{s.accuracy}%</strong><span>正确率</span></div>
                </div>
                <div className="uc-meta">
                  当前词库：{examName(s.activeExam)} · 最近学习：{s.lastDate || '暂无'}
                </div>

                {pinFor === u.id && (
                  <form className="pin-form" onSubmit={(e) => confirmPin(e, u)}>
                    <KeyRound size={14} />
                    <input
                      autoFocus value={pin} inputMode="numeric"
                      onChange={(e) => { setPin(e.target.value.replace(/\D/g, '').slice(0, 6)); setPinErr('') }}
                      placeholder={`输入「${u.name}」的 PIN`}
                    />
                    <button className="mini-btn primary" type="submit">确认切换</button>
                    <button className="mini-btn" type="button" onClick={() => { setPinFor(null); setPinErr('') }}>取消</button>
                  </form>
                )}
                {pinFor === u.id && pinErr && <div className="form-err">{pinErr}</div>}

                <div className="uc-tools">
                  <button className="link-btn" onClick={() => setDetailId(detailId === u.id ? null : u.id)}>
                    {detailId === u.id ? <EyeOff size={13} /> : <Eye size={13} />}
                    {detailId === u.id ? '收起详情' : '学习详情'}
                  </button>
                  {(admin || isMe) && (
                    <button className="link-btn" onClick={() => startEdit(u)}><Pencil size={13} /> 编辑</button>
                  )}
                  {(admin || isMe) && (
                    <button className="link-btn" onClick={() => exportUser(u)}><Download size={13} /> 导出备份</button>
                  )}
                  {admin && (
                    <button className="link-btn danger-text" onClick={() => resetData(u)}><RotateCcw size={13} /> 清空记录</button>
                  )}
                </div>

                {editId === u.id && editForm && (
                  <EditForm
                    form={editForm} setForm={setEditForm} admin={admin}
                    onSubmit={saveEdit} onCancel={() => { setEditId(null); setEditForm(null) }}
                    inline
                  />
                )}

                {detailId === u.id && <UserDetail s={s} />}
              </div>
            )
          })}
        </div>
      </section>

      {admin ? (
        <section className="panel">
          <div className="panel-head"><div className="panel-title"><Shield size={17} /> 家长提示</div></div>
          <p className="setting-note">
            每个账户的学习进度、收藏、统计完全独立，互不影响。建议给管理员账户设置 PIN 码，避免孩子自行切换到家长账户；
            也可以切换到孩子的账户直接陪学。全部数据只保存在本机浏览器中，不上传云端——更换设备或清理浏览器前请先导出备份。
          </p>
          <div className="data-actions">
            <button className="data-btn" onClick={exportAll}><Download size={16} /> 导出全部账户备份</button>
          </div>
        </section>
      ) : (
        <div className="tip-box">
          <Shield size={16} />
          <span>当前是学习成员账户，家长管理（添加/删除账户、查看全部成员学习情况、清空记录）仅管理员可见。需要管理时请切换到管理员账户；若管理员设置了 PIN，需要输入 PIN 才能切换。</span>
        </div>
      )}

      <div className="about-note">共 {users.length} 个账户 · 数据仅保存在本机</div>

      {msg && <div className="toast"><Check size={16} /> {msg}</div>}
    </div>
  )
}

function EditForm({ form, setForm, admin, onSubmit, onCancel, inline }) {
  return (
    <form className={`user-form ${inline ? 'inline' : 'panel'}`} onSubmit={onSubmit}>
      <div className="form-row">
        <label>昵称</label>
        <input
          className="text-input" value={form.name} maxLength={16}
          onChange={(e) => setForm({ ...form, name: e.target.value })}
        />
      </div>
      <div className="form-row">
        <label>头像</label>
        <div className="emoji-pick">
          {EMOJIS.map((em) => (
            <button type="button" key={em} className={form.emoji === em ? 'active' : ''} onClick={() => setForm({ ...form, emoji: em })}>{em}</button>
          ))}
        </div>
      </div>
      {admin && (
        <div className="form-row">
          <label>身份</label>
          <div className="role-pick">
            <button type="button" className={form.role === 'member' ? 'active' : ''} onClick={() => setForm({ ...form, role: 'member' })}>学习成员</button>
            <button type="button" className={form.role === 'admin' ? 'active' : ''} onClick={() => setForm({ ...form, role: 'admin' })}>管理员</button>
          </div>
        </div>
      )}
      <div className="form-row">
        <label>PIN 码</label>
        <input
          className="text-input" value={form.pin} inputMode="numeric"
          placeholder="4-6 位数字，留空表示不设"
          onChange={(e) => setForm({ ...form, pin: e.target.value.replace(/\D/g, '').slice(0, 6) })}
        />
      </div>
      <div className="form-actions">
        <button className="mini-btn primary" type="submit">保存</button>
        <button className="mini-btn" type="button" onClick={onCancel}>取消</button>
      </div>
    </form>
  )
}

function UserDetail({ s }) {
  const days = []
  for (let i = 6; i >= 0; i--) {
    const d = new Date(Date.now() - i * 86400000)
    const key = dateKey(d)
    const rec = s.daily[key] || { total: 0 }
    days.push({ key, label: `${d.getMonth() + 1}/${d.getDate()}`, total: rec.total || 0 })
  }
  return (
    <div className="uc-detail">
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
    </div>
  )
}
