import React from 'react'
import { getWordBanks } from '../lib/data.js'

// 单词的词库归属标签：四级大纲 / 六级新增 / 雅思词库 / 托福词库 / 学段词库
// max 限制最多显示的标签数，其余折叠为 +N；showNote 显示「六级大纲亦收录」等补充说明
export default function BankTags({ word, max = 4, showNote = false, className = '' }) {
  const all = getWordBanks(word)
  if (!all.length) return null
  const shown = all.slice(0, max)
  const rest = all.slice(max)
  const note = showNote ? all.find((b) => b.note)?.note : ''
  return (
    <span className={`bank-tags ${className}`.trim()} aria-label="词库归属">
      {shown.map((b) => (
        <span key={b.key} className={`bank-tag bank-${b.tone}`} title={b.title}>{b.label}</span>
      ))}
      {rest.length > 0 && (
        <span className="bank-tag bank-more" title={rest.map((b) => b.label).join('、')}>+{rest.length}</span>
      )}
      {note && <span className="bank-note">{note}</span>}
    </span>
  )
}
