import React from 'react'
import { parseMnemonic } from '../lib/aiCore.js'

// 把结构化助记文本（【标签】正文）渲染为分段卡片
export default function MnemonicSections({ text }) {
  const secs = parseMnemonic(text)
  if (!secs.length) return null
  return (
    <div className="ai-sections">
      {secs.map((s, i) => (
        <div className={`ai-sec ${s.title === '说明' ? 'ai-sec-note' : ''}`} key={i}>
          {s.title && <div className="ai-sec-title">{s.title}</div>}
          {s.body && <div className="ai-sec-body">{s.body}</div>}
        </div>
      ))}
    </div>
  )
}
