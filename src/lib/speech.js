// 浏览器内置语音合成（无需联网、无需音频文件），支持英式/美式发音切换
import { store } from './store.js'

// 各词库默认口音：中小学/雅思偏英音，托福/四六级听力以美音为主
const EXAM_DEFAULT_ACCENT = {
  primary: 'uk',
  junior: 'uk',
  senior: 'uk',
  ielts: 'uk',
  toefl: 'us',
  cet4: 'us',
  cet6: 'us',
}

export const ACCENT_LABEL = { uk: '英式', us: '美式' }

// 计算当前生效口音：手动指定优先，否则按考试自动匹配
export function getEffectiveAccent(state) {
  if (!state) return 'us'
  const mode = state.settings?.accentMode || 'auto'
  if (mode === 'uk' || mode === 'us') return mode
  return EXAM_DEFAULT_ACCENT[state.activeExam] || 'us'
}

// 探测设备上可用的英语语音包
export function detectVoices() {
  if (!('speechSynthesis' in window)) return { uk: [], us: [], other: [], all: [] }
  const voices = window.speechSynthesis.getVoices() || []
  const all = voices.filter((v) => /^en/i.test(v.lang))
  return {
    uk: all.filter((v) => /^en[-_]gb/i.test(v.lang)),
    us: all.filter((v) => /^en[-_]us/i.test(v.lang)),
    other: all.filter((v) => !/^en[-_]gb|^en[-_]us/i.test(v.lang)),
    all,
  }
}

// 朗读单词。accent 可显式传入；不传则读取全局设置自动判断
export function speak(text, rate = 0.85, accent) {
  if (!('speechSynthesis' in window) || !text) return null
  const acc = accent || getEffectiveAccent(store.get())
  const targetLang = acc === 'uk' ? 'en-GB' : 'en-US'

  window.speechSynthesis.cancel()
  const u = new SpeechSynthesisUtterance(text)
  u.lang = targetLang
  u.rate = rate
  u.pitch = 1

  // 精确匹配目标口音的语音包，逐级降级
  const voices = window.speechSynthesis.getVoices() || []
  const lower = targetLang.toLowerCase()
  let voice =
    voices.find((v) => v.lang.toLowerCase() === lower) ||
    voices.find((v) => v.lang.toLowerCase().startsWith(acc === 'uk' ? 'en-gb' : 'en-us')) ||
    voices.find((v) => v.lang.toLowerCase().startsWith('en'))
  if (voice) u.voice = voice

  window.speechSynthesis.speak(u)
  return { accent: acc, lang: targetLang, voice: voice?.name || '系统默认' }
}

export function speechSupported() {
  return 'speechSynthesis' in window
}
