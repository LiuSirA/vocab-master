// 学习诊断：基于本机学习记录生成规则化诊断与“可发送给 AI 的汇总摘要”
// 纯函数，不读取浏览器存储，便于单元测试
import { mastery, isWeak, isDue } from './fsrs.js'

const DAY = 86400000

function fmtDate(d) {
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`
}

export function lastNDays(n, now = Date.now()) {
  const arr = []
  for (let i = n - 1; i >= 0; i--) arr.push(fmtDate(new Date(now - i * DAY)))
  return arr
}

/**
 * @param {object} p
 * @param {object} p.progress 当前词库 { [word]: card }
 * @param {object} p.daily    { 'YYYY-MM-DD': { new, review, correct, total, speak } }
 * @param {object} p.speak    { total, best, days }
 * @param {object} p.streak   { current, last }
 * @param {number} p.goal     每日目标词数
 * @param {Array}  p.words    当前词库词条（用于给难词补释义）
 * @param {string} p.examFull 当前词库名称
 * @param {number} p.now
 */
export function buildDiagnosis({ progress = {}, daily = {}, speak = {}, streak = {}, goal = 30, words = [], examFull = '', now = Date.now() } = {}) {
  const meaning = new Map()
  for (const w of words) if (w && w.w) meaning.set(w.w, (w.t && w.t[0]) || '')

  let studied = 0, mastered = 0
  const weakCards = []
  let dueNow = 0
  for (const [w, card] of Object.entries(progress || {})) {
    if (!card || !card.reps) continue
    studied++
    if (mastery(card) >= 80) mastered++
    if (isDue(card, now)) dueNow++
    if (isWeak(card)) weakCards.push({ w, card })
  }
  const weakCount = weakCards.length
  weakCards.sort((a, b) => (b.card.lapses || 0) - (a.card.lapses || 0) || (a.card.stability || 0) - (b.card.stability || 0) || (a.w < b.w ? -1 : 1))
  const weakTop = weakCards.slice(0, 8).map(({ w, card }) => ({
    w,
    meaning: meaning.get(w) || '',
    lapses: card.lapses || 0,
    stability: Math.round((card.stability || 0) * 10) / 10,
  }))

  const week = lastNDays(7, now)
  let wTotal = 0, wCorrect = 0, wDays = 0, wSpeak = 0
  for (const d of week) {
    const rec = daily[d] || {}
    const t = (rec.total || 0) + (rec.speak || 0)
    if (t > 0) wDays++
    wTotal += rec.total || 0
    wCorrect += rec.correct || 0
    wSpeak += rec.speak || 0
  }
  const accuracy = wTotal ? Math.round((wCorrect / wTotal) * 100) : 0
  const last7 = { total: wTotal, correct: wCorrect, accuracy, studyDays: wDays, speak: wSpeak }
  const streakDays = streak?.current || 0
  const speakTotal = speak?.total || 0
  const masteredPct = studied ? Math.round((mastered / studied) * 100) : 0
  const weakPct = studied ? Math.round((weakCount / studied) * 100) : 0

  const suggestions = []
  if (studied === 0) {
    suggestions.push('还没有学习记录：先从「学习 → 卡片记忆」开始一轮，系统会按记忆曲线安排复习。')
  } else {
    if (weakCount >= 5) {
      suggestions.push(`有 ${weakCount} 个难词反复遗忘（占已学 ${weakPct}%），建议到「学习 → 我的难词本」集中攻克，并用「批量助记」补上记忆线索。`)
    } else if (weakCount > 0) {
      suggestions.push(`有 ${weakCount} 个难词待攻克，建议今天优先在难词本里过一遍。`)
    }
    if (dueNow > goal) {
      suggestions.push(`今天有 ${dueNow} 个词到期，超过每日目标 ${goal}：先清到期复习，新词可适当减量。`)
    } else if (dueNow > 0) {
      suggestions.push(`今天有 ${dueNow} 个词到期，按计划复习即可。`)
    }
    if (wTotal >= 10 && accuracy < 65) {
      suggestions.push(`近 7 天正确率 ${accuracy}% 偏低：适当放慢新词速度，把时间放在复习与错词上。`)
    } else if (wTotal >= 10 && accuracy >= 85) {
      suggestions.push(`近 7 天正确率 ${accuracy}%，状态不错，可以保持节奏并适当加入新词。`)
    }
    if (streakDays >= 3) suggestions.push(`已连续打卡 ${streakDays} 天，继续保持这个节奏。`)
    if (wDays === 0) suggestions.push('近 7 天还没有学习记录：先完成今天的一轮学习，把节奏找回来。')
    if (speakTotal === 0 && studied >= 10) suggestions.push('还没有口语跟读记录：每天抽 5 分钟做「口语跟读」，听力和发音一起提升。')
    if (masteredPct >= 60) suggestions.push(`已学词中 ${masteredPct}% 达到掌握（80 分以上），基础不错。`)
  }
  const picked = suggestions.slice(0, 4)

  // 仅包含聚合统计与前 8 个难词，供用户主动触发 AI 诊断时发送
  const topText = weakTop.length ? weakTop.map((x) => `${x.w}${x.meaning ? `（${x.meaning}）` : ''}`).join('；') : '无'
  const summaryText = [
    `【学习统计】词库：${examFull || '当前词库'}；已学 ${studied} 词，已掌握 ${mastered} 词（${masteredPct}%）；难词 ${weakCount} 词（${weakPct}%）。`,
    `【近期情况】今日待复习 ${dueNow} 词；近 7 天学习 ${wTotal} 词次（${wDays} 天有学习），正确率 ${wTotal ? accuracy + '%' : '暂无'}；连续打卡 ${streakDays} 天；口语跟读累计 ${speakTotal} 次，最佳流畅度 ${speak.best || '—'}。`,
    `【最需要攻克的难词（最多 8 个）】${topText}`,
  ].join('\n')

  return {
    studied, mastered, masteredPct, weakCount, weakPct, dueNow,
    last7, streakDays, speakTotal, weakTop, suggestions: picked, summaryText,
  }
}
