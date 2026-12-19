// 简化版 FSRS 间隔重复调度算法
// 每张卡片状态: stability(记忆稳定性/天), difficulty(难度1-10), reps(复习次数), lapses(遗忘次数), due(下次到期时间戳), last(上次复习时间戳)
const DAY = 86400000

// 评分 -> 初始稳定性(天)
const INIT_STABILITY = [0, 0.6, 1.4, 2.5, 4.2]
// 评分 -> 初始难度
const INIT_DIFFICULTY = [0, 8, 6, 4, 2]
// 评分 -> 稳定度增长系数 (1=忘记 2=困难 3=良好 4=简单)
const GROWTH = [0, 0.0, 1.2, 2.2, 3.6]
// 评分 -> 难度增量
const DIFF_DELTA = [0, 1.6, 0.8, -0.15, -0.5]

export function newCard() {
  return {
    stability: 0,
    difficulty: 0,
    reps: 0,
    lapses: 0,
    due: 0,
    last: 0,
    interval: 0,
  }
}

// 标记"已熟悉/已掌握"的卡片：高稳定性、长期内不复习
// 用于用户主动标记认识的词，跳过学习队列
export function knownCard(now = Date.now()) {
  const stability = 60 // 约 2 个月的记忆稳定度
  return {
    stability,
    difficulty: 2,
    reps: 3,
    lapses: 0,
    due: now + 60 * DAY,
    last: now,
    interval: 60,
    known: true,
  }
}

// 可提取性 R (遗忘曲线): 时间越久、稳定性越低，R 越小
export function retrievability(card, now = Date.now()) {
  if (!card || card.reps === 0 || card.stability <= 0) return 0
  const t = Math.max(0, (now - card.last) / DAY)
  return Math.pow(1 + (0.9 * t) / card.stability, -1)
}

// 根据评分调度下一次复习
export function schedule(card, rating, now = Date.now()) {
  const c = card || newCard()
  let { stability: S, difficulty: D } = c
  const reps = c.reps || 0

  if (reps === 0) {
    S = INIT_STABILITY[rating]
    D = INIT_DIFFICULTY[rating]
  } else {
    const R = retrievability(c, now)
    if (rating === 1) {
      // 忘记：稳定度大幅下降，难度上升
      S = Math.max(0.4, S * 0.28)
      D = Math.min(10, D + DIFF_DELTA[1])
    } else {
      // 记住：稳定度随"回忆难度"和评分增长
      const recallBoost = 1 + (1 - R) * 1.4
      S = Math.max(0.5, S * GROWTH[rating] * recallBoost)
      D = Math.max(1, Math.min(10, D + DIFF_DELTA[rating]))
    }
  }

  S = Math.min(S, 365)
  let intervalDays = Math.max(1, Math.round(S))
  if (rating === 1) intervalDays = 1 // 忘记的卡片明天再来
  if (rating === 2) intervalDays = Math.max(1, Math.round(intervalDays * 0.8))

  return {
    stability: Math.round(S * 100) / 100,
    difficulty: Math.round(D * 100) / 100,
    reps: reps + 1,
    lapses: (c.lapses || 0) + (rating === 1 ? 1 : 0),
    last: now,
    due: now + intervalDays * DAY,
    interval: intervalDays,
  }
}

// 掌握度: 0-100，综合稳定性与复习次数
export function mastery(card) {
  if (!card || card.reps === 0) return 0
  const sScore = Math.min(100, Math.log2(card.stability + 1) * 22)
  const repScore = Math.min(100, card.reps * 9)
  const lapsePenalty = (card.lapses || 0) * 4
  return Math.max(0, Math.min(100, Math.round(sScore * 0.6 + repScore * 0.4 - lapsePenalty)))
}

export function isDue(card, now = Date.now()) {
  return card && card.reps > 0 && card.due <= now
}

export function isNew(card) {
  return !card || card.reps === 0
}

// 难词判定：遗忘≥2次，或学过但掌握度<40
export function isWeak(card) {
  if (!card || card.reps === 0) return false
  return (card.lapses || 0) >= 2 || mastery(card) < 40
}
