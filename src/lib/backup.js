// 账户数据备份 / 恢复的通用工具
import { classifyBackup } from './store.js'

export function backupFilename(prefix, ext = 'json') {
  const d = new Date()
  const stamp = `${d.getFullYear()}${String(d.getMonth() + 1).padStart(2, '0')}${String(d.getDate()).padStart(2, '0')}_${String(d.getHours()).padStart(2, '0')}${String(d.getMinutes()).padStart(2, '0')}`
  return `${prefix}_${stamp}.${ext}`
}

export function downloadJSON(obj, filename) {
  const blob = new Blob([JSON.stringify(obj, null, 2)], { type: 'application/json' })
  const url = URL.createObjectURL(blob)
  const a = document.createElement('a')
  a.href = url
  a.download = filename
  document.body.appendChild(a)
  a.click()
  document.body.removeChild(a)
  setTimeout(() => URL.revokeObjectURL(url), 1000)
}

export function parseBackupText(text) {
  let data
  try {
    data = JSON.parse(text)
  } catch {
    return { ok: false, error: '文件不是有效的 JSON 备份' }
  }
  const info = classifyBackup(data)
  if (!info) return { ok: false, error: '无法识别该文件：不是词海备份文件' }
  return { ok: true, data, info }
}
