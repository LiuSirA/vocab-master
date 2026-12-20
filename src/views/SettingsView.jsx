import React, { useState, useEffect } from 'react'
import {
  Target, CalendarDays, Volume2, Download, Upload, Trash2, Info, Check, Globe2, PenLine,
  Sun, Moon, Monitor, Sparkles, Users, ChevronRight,
} from 'lucide-react'
import { useStore, store, AI_DEFAULT } from '../lib/store.js'
import { EXAMS } from '../lib/data.js'
import { speak, detectVoices, getEffectiveAccent, ACCENT_LABEL } from '../lib/speech.js'
import { toSpelling } from '../lib/spelling.js'
import { AI_PRESETS, getAIStatus, askAI } from '../lib/ai.js'
import { downloadJSON, backupFilename, parseBackupText } from '../lib/backup.js'
import AccountView from './AccountView.jsx'
import LanAccountView from './LanAccountView.jsx'
import AboutView from './AboutView.jsx'

export default function SettingsView({ onLogout }) {
  const state = useStore()
  const remoteMode = store.isRemote()
  const examKey = state.activeExam
  const exam = EXAMS.find((e) => e.key === examKey)
  const me = store.getActiveUser()
  const [page, setPage] = useState('main')
  const [msg, setMsg] = useState('')
  const [voices, setVoices] = useState({ uk: [], us: [] })
  const [pending, setPending] = useState(null)
  const [aiForm, setAiForm] = useState(() => ({ ...AI_DEFAULT, ...(state.settings.ai || {}) }))
  const [testState, setTestState] = useState({ status: 'idle', msg: '' })
  const [cacheCount, setCacheCount] = useState(() => store.mnemonicCount())
  const [storage, setStorage] = useState(null)

  useEffect(() => {
    let alive = true
    try {
      if (navigator.storage && navigator.storage.estimate) {
        navigator.storage.estimate().then((e) => {
          if (alive) setStorage({ usage: Number(e.usage) || 0, quota: Number(e.quota) || 0 })
        }).catch(() => {})
      } else {
        let chars = 0
        for (let i = 0; i < localStorage.length; i++) {
          const k = localStorage.key(i)
          chars += (k || '').length + (localStorage.getItem(k) || '').length
        }
        setStorage({ usage: chars * 2, quota: 5 * 1024 * 1024, fallback: true })
      }
    } catch { /* ignore */ }
    return () => { alive = false }
  }, [])

  useEffect(() => {
    const load = () => setVoices(detectVoices())
    load()
    if ('speechSynthesis' in window) window.speechSynthesis.addEventListener('voiceschanged', load)
    return () => {
      if ('speechSynthesis' in window) window.speechSynthesis.removeEventListener('voiceschanged', load)
    }
  }, [])

  // AI 配置本地草稿：输入停顿 300ms 后写入存储，避免每次按键都序列化整个进度
  useEffect(() => {
    const t = setTimeout(() => {
      const cur = { ...AI_DEFAULT, ...(store.get().settings.ai || {}) }
      if (JSON.stringify(cur) !== JSON.stringify(aiForm)) store.updateAI(aiForm)
    }, 300)
    return () => clearTimeout(t)
  }, [aiForm])

  function patchAI(patch) {
    const next = { ...aiForm, ...patch }
    setAiForm(next)
    store.updateAI(next)
  }

  const effectiveAccent = getEffectiveAccent(state)
  const theme = state.settings.theme || 'auto'

  function flash(text) {
    setMsg(text)
    setTimeout(() => setMsg((m) => (m === text ? '' : m)), 2400)
  }

  function exportCurrent() {
    downloadJSON(store.buildUserBackup(), backupFilename(`词海备份_${me.name}`))
    flash('当前账户备份已导出')
  }

  function exportAll() {
    if (remoteMode) { flash('局域网账户模式下请逐个导出当前账户备份'); return }
    downloadJSON(store.buildFullBackup(), backupFilename('词海全量备份'))
    flash('全部账户备份已导出')
  }

  function pickImport(e) {
    const file = e.target.files?.[0]
    e.target.value = ''
    if (!file) return
    const reader = new FileReader()
    reader.onload = () => {
      const r = parseBackupText(reader.result)
      if (!r.ok) { flash(r.error); return }
      setPending({ data: r.data, info: r.info })
    }
    reader.readAsText(file)
  }

  function applyImport(mode) {
    if (!pending) return
    const { data, info } = pending
    if (remoteMode && (info.kind === 'full' || mode === 'new')) {
      flash('局域网账户模式下仅支持「覆盖当前账户」恢复，并会同步到 NAS')
      return
    }
    const r = info.kind === 'full' ? store.restoreFullBackup(data) : store.restoreUserBackup(data, mode)
    if (!r.ok) { flash(r.error); return }
    setPending(null)
    flash(info.kind === 'full' ? '全部账户已恢复' : mode === 'new' ? `已恢复为新账户「${r.name}」` : '当前账户数据已恢复')
  }

  async function testAI() {
    const cfg = { ...AI_DEFAULT, ...aiForm }
    const st = getAIStatus(cfg)
    if (!st.ok) { setTestState({ status: 'fail', msg: st.error }); return }
    setTestState({ status: 'testing', msg: '' })
    try {
      // 超时与重试由 askAI 内部统一处理（沿用高级参数中的超时秒数）
      const r = await askAI({ word: { w: 'focus', t: ['v. 集中；n. 焦点'], ph: 'ˈfəʊkəs' }, config: cfg })
      const u = r.usage?.total ? (r.usage.estimated ? `，约 ${r.usage.total} tokens` : `，${r.usage.total} tokens`) : ''
      setTestState({ status: 'ok', msg: `连接成功，返回 ${r.text.length} 字${u}` })
    } catch (e) {
      setTestState({ status: 'fail', msg: e?.name === 'AbortError' ? '已停止' : (e?.message || '连接失败') })
    }
  }

  function resetExam() {
    if (window.confirm(`确定清空「${exam.full}」的全部学习记录吗？此操作不可恢复。`)) {
      store.resetExam(examKey)
      flash('已清空当前词库的学习记录')
    }
  }

  if (page === 'accounts') {
    return remoteMode
      ? <LanAccountView onBack={() => setPage('main')} onLogout={onLogout} />
      : <AccountView onBack={() => setPage('main')} />
  }

  if (page === 'about') {
    return <AboutView onBack={() => setPage('main')} />
  }

  return (
    <div className="view settings-view">
      <header className="view-header">
        <h1>设置</h1>
        <p className="sub">个性化你的学习体验</p>
      </header>

      {/* 账户入口 */}
      <button className="panel account-entry" onClick={() => setPage('accounts')}>
        <div className="me-avatar">{me.emoji}</div>
        <div className="me-info">
          <strong>{me.name}</strong>
          <span>
            {remoteMode
              ? `局域网账户 · ${me.role === 'admin' ? '管理员' : '学习成员'} · 已连接 NAS`
              : (me.role === 'admin' ? '管理员（家长）· 可管理所有账户' : '学习成员')}
          </span>
        </div>
        <span className="link-btn"><Users size={15} /> {remoteMode ? '账户管理' : '账户与家长管理'} <ChevronRight size={14} /></span>
      </button>

      {remoteMode && onLogout && (
        <button className="panel lan-logout-row" onClick={async () => {
          if (!window.confirm(`确定退出账户「${me.name}」的登录吗？未同步的改动会先保存到 NAS。`)) return
          try { await onLogout() } catch (e) { flash(e?.message || '退出失败') }
        }}>
          <span><strong>退出登录</strong><em>当前登录：{me.name}（{me.username || ''}）</em></span>
          <span className="link-btn danger-text">退出登录</span>
        </button>
      )}

      {/* 主题 */}
      <section className="panel">
        <div className="panel-head"><div className="panel-title"><Sun size={17} /> 外观主题</div></div>
        <div className="accent-desc">选择界面配色。深色模式适合夜间学习，减少屏幕亮度刺激。</div>
        <div className="accent-modes">
          {[
            { key: 'light', label: '浅色', sub: '日间', icon: Sun },
            { key: 'dark', label: '深色', sub: '夜间', icon: Moon },
            { key: 'auto', label: '跟随系统', sub: '自动切换', icon: Monitor },
          ].map((m) => {
            const Icon = m.icon
            return (
              <button
                key={m.key}
                className={`accent-mode ${theme === m.key ? 'active' : ''}`}
                onClick={() => store.updateSettings({ theme: m.key })}
              >
                <Icon size={16} />
                <strong>{m.label}</strong><span>{m.sub}</span>
              </button>
            )
          })}
        </div>
      </section>

      <section className="panel">
        <div className="panel-head"><div className="panel-title"><Target size={17} /> 学习目标</div></div>
        <div className="setting-row">
          <div className="setting-info"><strong>每日目标</strong><span>每天计划学习的单词数</span></div>
          <div className="stepper">
            <button onClick={() => store.updateSettings({ dailyGoal: Math.max(5, state.settings.dailyGoal - 5) })}>−</button>
            <span>{state.settings.dailyGoal}</span>
            <button onClick={() => store.updateSettings({ dailyGoal: Math.min(200, state.settings.dailyGoal + 5) })}>+</button>
          </div>
        </div>
      </section>

      <section className="panel">
        <div className="panel-head"><div className="panel-title"><CalendarDays size={17} /> 考试倒计时</div></div>
        <div className="setting-row">
          <div className="setting-info"><strong>{exam.full} 考试日期</strong><span>设置后首页显示倒计时</span></div>
          <input
            type="date"
            className="date-input"
            value={state.examDates[examKey] || ''}
            onChange={(e) => store.setExamDate(examKey, e.target.value)}
          />
        </div>
      </section>

      <section className="panel">
        <div className="panel-head"><div className="panel-title"><Globe2 size={17} /> 口音设置</div></div>
        <div className="accent-desc">选择发音口音。当前词库音标为英式，发音可按需切换。</div>
        <div className="accent-modes">
          {[
            { key: 'auto', label: '自动', sub: '按考试匹配' },
            { key: 'uk', label: '英式', sub: 'en-GB' },
            { key: 'us', label: '美式', sub: 'en-US' },
          ].map((m) => (
            <button
              key={m.key}
              className={`accent-mode ${state.settings.accentMode === m.key ? 'active' : ''}`}
              onClick={() => store.updateSettings({ accentMode: m.key })}
            >
              <strong>{m.label}</strong><span>{m.sub}</span>
            </button>
          ))}
        </div>
        <div className="accent-effective">
          <span>当前生效：<b>{ACCENT_LABEL[effectiveAccent]}发音</b>{state.settings.accentMode === 'auto' && `（${exam.name}默认）`}</span>
          <button className="accent-try" onClick={() => speak('schedule', state.settings.speechRate)}><Volume2 size={15} /> 试听</button>
        </div>
        <div className="voice-status">
          设备语音包：英式 {voices.uk.length} 个 · 美式 {voices.us.length} 个
          {voices.uk.length === 0 && state.settings.accentMode !== 'us' && (
            <div className="voice-warn">未检测到英式语音包，英音可能无法生效。可安装系统英语（英国）语音后重试。</div>
          )}
        </div>
      </section>

      <section className="panel">
        <div className="panel-head"><div className="panel-title"><PenLine size={17} /> 拼写形态</div></div>
        <div className="accent-desc">选择单词显示的拼写形态。拼写练习会同时接受英美两种写法。</div>
        <div className="accent-modes">
          {[
            { key: 'as-is', label: '原样', sub: '词库原形' },
            { key: 'uk', label: '英式', sub: 'colour' },
            { key: 'us', label: '美式', sub: 'color' },
          ].map((m) => (
            <button
              key={m.key}
              className={`accent-mode ${state.settings.spellingMode === m.key ? 'active' : ''}`}
              onClick={() => store.updateSettings({ spellingMode: m.key })}
            >
              <strong>{m.label}</strong><span>{m.sub}</span>
            </button>
          ))}
        </div>
        <div className="accent-effective">
          <span>示例：colour / color → <b>{toSpelling('colour', state.settings.spellingMode)}</b></span>
        </div>
      </section>

      <section className="panel">
        <div className="panel-head"><div className="panel-title"><Volume2 size={17} /> 发音设置</div></div>
        <div className="setting-row">
          <div className="setting-info"><strong>语速</strong><span>单词发音的快慢</span></div>
          <div className="stepper">
            <button onClick={() => store.updateSettings({ speechRate: Math.max(0.5, +(state.settings.speechRate - 0.1).toFixed(1)) })}>−</button>
            <span>{state.settings.speechRate.toFixed(1)}x</span>
            <button onClick={() => store.updateSettings({ speechRate: Math.min(1.3, +(state.settings.speechRate + 0.1).toFixed(1)) })}>+</button>
          </div>
        </div>
        <div className="setting-row">
          <div className="setting-info"><strong>学习时自动发音</strong><span>翻开新词卡片时自动朗读</span></div>
          <button
            className={`toggle ${state.settings.autoPlayAudio ? 'on' : ''}`}
            aria-label="学习时自动发音"
            aria-pressed={!!state.settings.autoPlayAudio}
            onClick={() => store.updateSettings({ autoPlayAudio: !state.settings.autoPlayAudio })}
          ><span /></button>
        </div>
      </section>

      {/* AI 助手 */}
      <section className="panel">
        <div className="panel-head">
          <div className="panel-title"><Sparkles size={17} /> AI 助手</div>
          <span className={`ai-state-pill ${aiForm.provider === 'local' || getAIStatus({ ...AI_DEFAULT, ...aiForm }).ok ? 'ok' : ''}`}>
            {aiForm.provider === 'local' ? '离线可用' : (getAIStatus({ ...AI_DEFAULT, ...aiForm }).ok ? '已配置' : '待配置')}
          </span>
        </div>
        <div className="accent-desc">
          在词库详情和单词卡片提供「AI 助记」。本地离线引擎零配置、不联网；OpenAI 兼容协议可接入 OpenAI、DeepSeek、Kimi 等云端服务，也可接入本机运行的 Ollama / LM Studio 大模型。
        </div>
        <div className="ai-provider-modes">
          <button
            className={`ai-mode ${aiForm.provider === 'local' ? 'active' : ''}`}
            onClick={() => { patchAI({ provider: 'local' }); setTestState({ status: 'idle', msg: '' }) }}
          >
            <strong>本地离线引擎</strong><span>内置词形分析 · 不联网 · 零配置</span>
          </button>
          <button
            className={`ai-mode ${aiForm.provider === 'openai' ? 'active' : ''}`}
            onClick={() => { patchAI({ provider: 'openai' }); setTestState({ status: 'idle', msg: '' }) }}
          >
            <strong>OpenAI 兼容协议</strong><span>云端 API 或本机大模型</span>
          </button>
        </div>

        {aiForm.provider === 'openai' && (
          <div className="ai-config">
            <div className="ai-presets">
              {AI_PRESETS.map((p) => (
                <button
                  key={p.key}
                  className={`ver-chip ${aiForm.endpoint === p.endpoint ? 'active' : ''}`}
                  onClick={() => { patchAI({ endpoint: p.endpoint, model: p.model }); setTestState({ status: 'idle', msg: '' }) }}
                >
                  {p.name}
                </button>
              ))}
            </div>
            <label className="field">
              <span>接口地址（Base URL）</span>
              <input
                className="text-input" value={aiForm.endpoint} placeholder="https://api.openai.com/v1"
                onChange={(e) => setAiForm({ ...aiForm, endpoint: e.target.value })}
                onBlur={() => store.updateAI(aiForm)}
              />
            </label>
            <label className="field">
              <span>模型名称</span>
              <input
                className="text-input" value={aiForm.model} placeholder="gpt-4o-mini / deepseek-chat / qwen2.5:7b"
                onChange={(e) => setAiForm({ ...aiForm, model: e.target.value })}
                onBlur={() => store.updateAI(aiForm)}
              />
            </label>
            <label className="field">
              <span>API Key（本机模型可留空）</span>
              <input
                className="text-input" type="password" value={aiForm.apiKey} placeholder="sk-…"
                autoComplete="off"
                onChange={(e) => setAiForm({ ...aiForm, apiKey: e.target.value })}
                onBlur={() => store.updateAI(aiForm)}
              />
            </label>
            <div className="ai-test-row">
              <button className="mini-btn primary" onClick={testAI} disabled={testState.status === 'testing'}>
                {testState.status === 'testing' ? '测试中…' : '测试连接'}
              </button>
              {testState.status === 'ok' && <span className="ai-test ok">{testState.msg}</span>}
              {testState.status === 'fail' && <span className="ai-test fail">{testState.msg}</span>}
            </div>
            {aiForm.endpoint.startsWith('http://localhost') && (
              <p className="setting-note ai-local-tip">
                连接本机模型需先启动服务并允许跨域：Ollama 设置环境变量 OLLAMA_ORIGINS=* 后重启；LM Studio 在服务设置中开启 CORS。
              </p>
            )}

            <details className="ai-advanced">
              <summary>高级参数与练习增强</summary>
              <div className="ai-adv-grid">
                <label className="field">
                  <span>温度（0-2，越低越稳定）</span>
                  <input
                    className="text-input" type="number" min="0" max="2" step="0.1"
                    value={aiForm.temperature} aria-label="温度"
                    onChange={(e) => { const v = parseFloat(e.target.value); setAiForm({ ...aiForm, temperature: Number.isFinite(v) ? v : 0.6 }) }}
                    onBlur={() => store.updateAI(aiForm)}
                  />
                </label>
                <label className="field">
                  <span>超时（秒，5-180）</span>
                  <input
                    className="text-input" type="number" min="5" max="180" step="5"
                    value={aiForm.timeoutSec} aria-label="请求超时秒数"
                    onChange={(e) => { const v = parseInt(e.target.value, 10); setAiForm({ ...aiForm, timeoutSec: Number.isFinite(v) ? v : 30 }) }}
                    onBlur={() => store.updateAI(aiForm)}
                  />
                </label>
              </div>
              <label className="field">
                <span>自定义提示词（追加到系统提示，最多 300 字）</span>
                <textarea
                  className="text-input ai-prompt-input" rows={2} maxLength={300}
                  value={aiForm.systemPrompt || ''}
                  placeholder="例如：例句尽量贴近考研阅读；谐音联想用普通话发音…"
                  onChange={(e) => setAiForm({ ...aiForm, systemPrompt: e.target.value })}
                  onBlur={() => store.updateAI(aiForm)}
                />
              </label>
              <div className="ai-adv-toggle">
                <div>
                  <strong>练习模式 AI 干扰项</strong>
                  <span>词义选择练习用 AI 生成更贴近的干扰项；仅在已配置 OpenAI 兼容服务时生效，失败自动回退本地干扰项。不影响水平评测。</span>
                </div>
                <button
                  className={`toggle ${aiForm.aiQuiz ? 'on' : ''}`}
                  aria-label="练习模式 AI 干扰项"
                  aria-pressed={!!aiForm.aiQuiz}
                  onClick={() => patchAI({ aiQuiz: !aiForm.aiQuiz })}
                ><span /></button>
              </div>
              <p className="setting-note ai-local-tip">
                超时或网络失败会自动重试 1 次；已生成的内容按「单词 + 模型 + 风格」或「句子 + 模型」（阅读逐句讲解）缓存，重复查看不再发起请求。修改模型或自定义提示词后缓存自动失效。
              </p>
              <div className="ai-cache-row">
                <span>已缓存 {cacheCount} 条 AI 结果（仅存在本机，导出备份时只保留最近 100 条）</span>
                <button className="mini-btn" disabled={!cacheCount} onClick={() => { store.clearMnemonics(); setCacheCount(0); flash('已清除 AI 缓存') }}>清除缓存</button>
              </div>
            </details>
          </div>
        )}
        {aiForm.provider === 'local' && cacheCount > 0 && (
          <div className="ai-cache-row">
            <span>已缓存 {cacheCount} 条 AI 结果（来自之前配置的 OpenAI 兼容服务）</span>
            <button className="mini-btn" onClick={() => { store.clearMnemonics(); setCacheCount(0); flash('已清除 AI 缓存') }}>清除缓存</button>
          </div>
        )}

        <p className="setting-note ai-privacy">
          隐私说明：只有你主动点击「AI 助记」「批量助记」「词串故事」「AI 深度诊断」或阅读器里的「AI 讲解」时，才会把对应的单词、释义、例句、汇总统计或所选句子及相邻上下文发送给所选服务（本地离线引擎不联网）；学习记录、口语录音、阅读进度等其它数据不会被发送给 AI 服务{remoteMode ? '（局域网账户模式下会同步到你的 NAS）' : ''}。API Key 仅保存在本机浏览器，不会同步到 NAS。
        </p>
      </section>

      {/* 数据管理 */}
      <section className="panel">
        <div className="panel-head"><div className="panel-title"><Download size={17} /> 数据管理</div></div>
        <p className="setting-note">
          {remoteMode
            ? '当前为局域网账户模式：学习记录保存在 NAS 的账户数据目录，并缓存到当前浏览器；换设备登录同一账户即可继续。可导出当前账户备份；导入备份仅支持「覆盖当前账户」，恢复后会自动同步到 NAS。'
            : '所有数据仅保存在本机浏览器中。更换设备或清理浏览器数据前，请先导出备份。支持按账户导出、全部账户导出，导入时会自动识别备份类型。'}
        </p>
        {storage && (() => {
          const mb = (n) => (n / 1048576).toFixed(1)
          const pct = storage.quota ? Math.min(100, Math.round((storage.usage / storage.quota) * 100)) : 0
          return (
            <div className={`storage-note ${pct >= 75 ? 'warn' : ''}`}>
              <span>
                本机已用存储约 {mb(storage.usage)} MB
                {storage.quota ? ` / 浏览器配额约 ${mb(storage.quota)} MB（${pct}%）` : ''}
                {storage.fallback ? '（估算）' : ''}
              </span>
              {pct >= 75 && (
                <strong>存储接近上限：建议先导出备份，再删除不需要的账户、AI 缓存或导入文章。</strong>
              )}
            </div>
          )
        })()}
        <div className="data-actions">
          <button className="data-btn" onClick={exportCurrent}><Download size={17} /> 导出当前账户</button>
          {!remoteMode && <button className="data-btn" onClick={exportAll}><Download size={17} /> 导出全部账户</button>}
        </div>
        <label className="data-btn import-btn"><Upload size={17} /> 导入备份并恢复
          <input type="file" accept="application/json,.json" onChange={pickImport} hidden />
        </label>

        {pending && (
          <div className="import-card">
            <div className="import-title">
              {pending.info.kind === 'full'
                ? `全量备份 · ${pending.info.users} 个账户`
                : `账户备份 · ${pending.info.name}`}
            </div>
            <div className="import-sub">
              {pending.info.exportedAt
                ? `导出时间：${new Date(pending.info.exportedAt).toLocaleString('zh-CN', { hour12: false })}`
                : '旧版单账户备份'}
              {pending.info.kind === 'full'
                ? (remoteMode ? ' · 局域网账户模式下不支持恢复全量备份' : ' · 恢复后将覆盖本机全部账户与数据')
                : (remoteMode ? ' · 将覆盖当前登录账户并同步到 NAS' : ' · 请选择恢复方式')}
            </div>
            <div className="import-actions">
              {remoteMode ? (
                pending.info.kind === 'full'
                  ? null
                  : <button className="data-btn" onClick={() => applyImport('overwrite')}>覆盖当前账户并同步</button>
              ) : pending.info.kind === 'full' ? (
                <button className="data-btn danger-soft" onClick={() => applyImport('overwrite')}>覆盖恢复全部账户</button>
              ) : (
                <>
                  <button className="data-btn" onClick={() => applyImport('overwrite')}>覆盖当前账户</button>
                  <button className="data-btn" onClick={() => applyImport('new')}>恢复为新账户</button>
                </>
              )}
              <button className="mini-btn" onClick={() => setPending(null)}>取消</button>
            </div>
          </div>
        )}

        <button className="danger-btn" onClick={resetExam}><Trash2 size={16} /> 清空当前词库学习记录</button>
      </section>

      {/* 词库来源与许可 */}
      <section className="panel">
        <div className="panel-head"><div className="panel-title"><Info size={17} /> 词库来源与许可</div></div>
        <ul className="license-list">
          <li><b>四六级</b>：教育部《全国大学英语四、六级考试大纲（2016年修订版）》词表，整理自 exam-data/CETVocabulary（CC BY-NC-SA 4.0）</li>
          <li><b>中小学教材</b>：DictionaryData 开源教材词表，按出版社版本整理（非官方授权）</li>
          <li><b>中小学课标词汇</b>：教育部《义务教育英语课程标准（2022年版）》附录3 二级/三级词汇表、《普通高中英语课程标准（2017年版2020年修订）》附录2 词汇表（公开文件）；JSON 整理自 kebiao-english、english-vocab-cn（MIT）</li>
          <li><b>雅思 / 托福</b>：无教育部官方大纲，采用 ECDICT 开源高频词库</li>
          <li><b>音标 / 释义 / 词形</b>：ECDICT（MIT）</li>
          <li><b>双语例句</b>：open-learner-dict（CC BY-SA 4.0）等公开语料</li>
        </ul>
        <p className="setting-note">
          {remoteMode
            ? '本应用仅供个人学习使用。局域网账户模式下，学习记录同步到你的 NAS 账户服务（仅局域网内），不会上传互联网；AI API Key 只保存在本机浏览器。'
            : '本应用仅供个人学习使用。学习记录与口语录音只保存在本机浏览器，绝不联网上传。'}
        </p>
      </section>

      <button className="panel about-entry" onClick={() => setPage('about')}>
        <span className="about-entry-icon"><Info size={17} /></span>
        <span className="about-entry-text">
          <strong>关于词海</strong>
          <em>作者 liusir · 版本 1.2.0 · 基于间隔重复算法 · 离线可用</em>
        </span>
        <span className="link-btn">查看 <ChevronRight size={14} /></span>
      </button>

      {msg && <div className="toast"><Check size={16} /> {msg}</div>}
    </div>
  )
}
