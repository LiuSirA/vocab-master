import React, { useEffect, useState } from 'react'
import { LogIn, UserPlus, ShieldCheck, Server, RefreshCw, WifiOff } from 'lucide-react'
import * as remote from '../lib/remote.js'

// 局域网账户登录 / 首次初始化管理员 / 开放注册
export default function LanLoginView({ gate, onAuthed, onLocal }) {
  const [base, setBase] = useState(gate?.hubBase || remote.getHubBase())
  const [status, setStatus] = useState(gate?.status || null)
  const [mode, setMode] = useState(gate?.phase === 'setup' ? 'setup' : 'login')
  const [checking, setChecking] = useState(!gate?.status)
  const [offline, setOffline] = useState(gate?.phase === 'offline')
  const [err, setErr] = useState(gate?.error || '')
  const [busy, setBusy] = useState(false)
  const [form, setForm] = useState({ username: '', name: '', password: '', confirm: '' })

  async function probe(target = base, save = false) {
    setChecking(true)
    setErr('')
    setOffline(false)
    if (save) setBase(remote.setHubBase(target))
    try {
      const st = await remote.probeStatus(target, 2500)
      setStatus(st)
      setMode(st.needsSetup ? 'setup' : 'login')
      setOffline(false)
    } catch (e) {
      setStatus(null)
      setOffline(true)
      setErr(e?.message || '无法连接局域网账户服务')
    } finally {
      setChecking(false)
    }
  }

  useEffect(() => {
    if (!gate?.status && !gate?.error) probe(gate?.hubBase || base, false)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  function setField(key, value) {
    setForm((f) => ({ ...f, [key]: value }))
    if (err) setErr('')
  }

  function switchMode(next) {
    setMode(next)
    setErr('')
    setForm((f) => ({ ...f, password: '', confirm: '' }))
  }

  async function submit(e) {
    e.preventDefault()
    if (busy || checking) return
    const username = form.username.trim()
    if (!username) { setErr('请输入用户名'); return }
    if (mode !== 'login' && form.password.length < 6) { setErr('密码至少 6 位'); return }
    if (mode !== 'login' && form.password !== form.confirm) { setErr('两次输入的密码不一致'); return }
    if (mode === 'login' && !form.password) { setErr('请输入密码'); return }
    setBusy(true)
    setErr('')
    try {
      const r = mode === 'setup'
        ? await remote.authSetup(username, form.name.trim() || username, form.password)
        : mode === 'register'
          ? await remote.authRegister(username, form.name.trim() || username, form.password)
          : await remote.authLogin(username, form.password)
      await onAuthed(r.token, r.user)
    } catch (ex) {
      setErr(ex?.message || '操作失败，请重试')
    } finally {
      setBusy(false)
    }
  }

  const needSetup = mode === 'setup' || !!status?.needsSetup
  const registerAllowed = !!status && !status.needsSetup && status.registrationOpen

  return (
    <div className="lan-login">
      <div className="lan-login-card panel">
        <div className="lan-brand">
          <div className="lan-logo">词</div>
          <div>
            <h1>词海 · 局域网账户</h1>
            <p>家庭多成员账户 · 学习进度保存在 NAS</p>
          </div>
        </div>

        {checking ? (
          <div className="lan-checking"><RefreshCw size={16} className="spin" /> 正在连接账户服务…</div>
        ) : offline ? (
          <div className="lan-offline">
            <div className="lan-offline-icon"><WifiOff size={26} /></div>
            <h2>无法连接局域网账户服务</h2>
            <p className="lan-hint">{err || '请确认 NAS 上已启动 vocab_hub.py，且地址与端口可访问。'}</p>
            <form className="lan-base-row" onSubmit={(e) => { e.preventDefault(); probe(base, true) }}>
              <input
                className="text-input" value={base} aria-label="账户服务地址"
                placeholder="http://192.168.1.10:8787"
                onChange={(e) => setBase(e.target.value)}
              />
              <button className="mini-btn primary" type="submit">重新连接</button>
            </form>
            <button className="lan-local-link" type="button" onClick={onLocal}>暂不登录，使用本机离线模式</button>
          </div>
        ) : (
          <>
            {status?.needsSetup && (
              <div className="lan-banner">
                <ShieldCheck size={16} />
                <span>首次使用：请先创建管理员账户（没有默认密码）。创建后可在「账户管理」中添加成员、开关注册。</span>
              </div>
            )}

            <div className="lan-mode-tabs" role="tablist">
              {status?.needsSetup ? (
                <button type="button" className="active" role="tab">创建管理员</button>
              ) : (
                <>
                  <button
                    type="button" role="tab" className={mode === 'login' ? 'active' : ''}
                    onClick={() => switchMode('login')}
                  ><LogIn size={14} /> 登录</button>
                  {registerAllowed && (
                    <button
                      type="button" role="tab" className={mode === 'register' ? 'active' : ''}
                      onClick={() => switchMode('register')}
                    ><UserPlus size={14} /> 注册新账户</button>
                  )}
                </>
              )}
            </div>

            <form className="lan-form" onSubmit={submit}>
              <div className="form-row">
                <label htmlFor="lan-username">用户名</label>
                <input
                  id="lan-username" className="text-input" value={form.username}
                  autoComplete="username" autoCapitalize="off" spellCheck={false}
                  placeholder="2–20 位字母、数字、_ . -"
                  onChange={(e) => setField('username', e.target.value)}
                />
              </div>
              {(needSetup || mode === 'register') && (
                <div className="form-row">
                  <label htmlFor="lan-name">昵称（显示在账户列表）</label>
                  <input
                    id="lan-name" className="text-input" value={form.name} maxLength={16}
                    placeholder="如：妈妈 / 小明（可留空，默认同用户名）"
                    onChange={(e) => setField('name', e.target.value)}
                  />
                </div>
              )}
              <div className="form-row">
                <label htmlFor="lan-password">密码</label>
                <input
                  id="lan-password" className="text-input" type="password" value={form.password}
                  autoComplete={mode === 'login' ? 'current-password' : 'new-password'}
                  placeholder={mode === 'login' ? '输入密码' : '至少 6 位'}
                  onChange={(e) => setField('password', e.target.value)}
                />
              </div>
              {mode !== 'login' && (
                <div className="form-row">
                  <label htmlFor="lan-confirm">确认密码</label>
                  <input
                    id="lan-confirm" className="text-input" type="password" value={form.confirm}
                    autoComplete="new-password" placeholder="再输入一次密码"
                    onChange={(e) => setField('confirm', e.target.value)}
                  />
                </div>
              )}
              <button className="primary-btn lan-submit" type="submit" disabled={busy || checking}>
                {busy ? '请稍候…' : needSetup ? '创建管理员并进入' : mode === 'register' ? '注册并进入' : '登录'}
              </button>
            </form>

            {err && <div className="form-err lan-err">{err}</div>}

            {!status?.needsSetup && (
              <div className="lan-register-state">
                {registerAllowed
                  ? <span>管理员已开放注册，可自行创建学习成员账户。</span>
                  : <span>注册已关闭，请联系管理员创建账户。</span>}
              </div>
            )}

            <details className="lan-advanced">
              <summary><Server size={13} /> 服务地址（{base || '未设置'}）</summary>
              <form className="lan-base-row" onSubmit={(e) => { e.preventDefault(); probe(base, true) }}>
                <input
                  className="text-input" value={base} aria-label="账户服务地址"
                  placeholder="http://192.168.1.10:8787"
                  onChange={(e) => setBase(e.target.value)}
                />
                <button className="mini-btn" type="submit">保存并重连</button>
              </form>
            </details>
          </>
        )}

        {!checking && (
          <div className="lan-foot">
            <button className="lan-local-link" type="button" onClick={onLocal}>暂不登录，使用本机离线模式</button>
          </div>
        )}
      </div>
    </div>
  )
}
