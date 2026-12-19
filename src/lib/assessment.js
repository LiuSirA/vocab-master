// 词汇水平评测算法（教育测量学标准方法，全部本地计算）
// 方法：CEFR 分层抽样 → 猜测率校正 → Wilson 置信区间 → 连续通过定级 + 词汇量估算
import bank from '../data/assessment.json' with { type: 'json' }

export const LEVELS = ['A1', 'A2', 'B1', 'B2', 'C1', 'C2']
export const LEVEL_DESC = {
  A1: '入门 · 基础生存词汇',
  A2: '初级 · 日常简单交流',
  B1: '中级 · 独立表达观点',
  B2: '中高级 · 流利阅读写作',
  C1: '高级 · 学术专业语境',
  C2: '精通 · 接近母语水平',
}
export const EXAM_TARGET = {
  A1: '小学低年级', A2: '小学高年级 / 初中', B1: '中考 / 四级基础',
  B2: '四级 / 六级 / 雅思5.5-6.5', C1: '六级 / 雅思7-8 / 托福90+', C2: '雅思8+ / 托福100+',
}

// 每层抽题数（总题数 = 6 × 5 = 30）
const PER_LEVEL = 5
// 4 选 1 的随机猜中率
const GUESS_RATE = 0.25
// 通过阈值：校正后正确率达到该值视为"掌握该级"
const PASS_THRESHOLD = 0.6

// 洗牌
function shuffle(arr) {
  const a = [...arr]
  for (let i = a.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1))
    ;[a[i], a[j]] = [a[j], a[i]]
  }
  return a
}

// 生成一份测试卷：每个 CEFR 级别抽 PER_LEVEL 题，每题 4 选 1
// 干扰项从"相邻级别"抽取，保证难度接近、不至于一眼看出
export function generateTest() {
  const questions = []
  for (const level of LEVELS) {
    const pool = bank[level] || []
    const picked = shuffle(pool).slice(0, PER_LEVEL)
    for (const q of picked) {
      // 干扰项：同级别随机取 3 个不同的词
      const distractors = shuffle(pool.filter((x) => x.w !== q.w)).slice(0, 3)
      const options = shuffle([q, ...distractors].map((o) => ({ w: o.w, zh: o.zh })))
      questions.push({
        level,
        word: q.w,
        answer: q.zh,
        options,
      })
    }
  }
  return shuffle(questions)
}

// Wilson 置信区间（二项分布比例的稳健区间，n 小时比正态近似可靠）
function wilsonCI(k, n, z = 1.96) {
  if (n === 0) return [0, 0]
  const p = k / n
  const denom = 1 + (z * z) / n
  const center = (p + (z * z) / (2 * n)) / denom
  const margin = (z * Math.sqrt((p * (1 - p)) / n + (z * z) / (4 * n * n))) / denom
  return [Math.max(0, center - margin), Math.min(1, center + margin)]
}

// 猜测率校正：真实掌握率 = (观察正确率 - 猜中率) / (1 - 猜中率)
function correctForGuessing(observed) {
  return Math.max(0, (observed - GUESS_RATE) / (1 - GUESS_RATE))
}

// 评分：输入答案记录 [{level, correct}], 输出完整评估结果
export function evaluate(answers) {
  // 按级别统计
  const byLevel = {}
  for (const lv of LEVELS) byLevel[lv] = { k: 0, n: 0 }
  for (const a of answers) {
    if (!byLevel[a.level]) continue
    byLevel[a.level].n++
    if (a.correct) byLevel[a.level].k++
  }

  // 各级观察正确率 + 校正掌握率 + 置信区间
  const levels = LEVELS.map((lv) => {
    const { k, n } = byLevel[lv]
    const observed = n ? k / n : 0
    const mastery = correctForGuessing(observed)
    const [lo, hi] = wilsonCI(k, n)
    return {
      level: lv, k, n,
      observed: Math.round(observed * 100),
      mastery: Math.round(mastery * 100),
      ciLo: Math.round(lo * 100),
      ciHi: Math.round(hi * 100),
    }
  })

  // 连续通过定级：从低到高，找到第一个未达阈值的级别，用户水平=该级（表示介于前一级与此级之间）
  // 用猜测率校正后的掌握率判断
  let reached = 0 // index into LEVELS
  for (let i = 0; i < levels.length; i++) {
    const L = levels[i]
    if (L.mastery / 100 >= PASS_THRESHOLD) reached = i + 1
    else break
  }
  reached = Math.min(reached, LEVELS.length - 1)
  const level = LEVELS[reached]

  // 词汇量估算：累计各"已通过"级别的代表词数
  // 采用学界常用量级（A1~C2 累计）：约 1000/2000/3000/4000/6000/8000+
  const CUMULATIVE = { A1: 1000, A2: 2000, B1: 3000, B2: 4000, C1: 6000, C2: 8000 }
  const vocabFloor = CUMULATIVE[LEVELS[Math.max(0, reached - 1)]] || 500
  const vocabCeil = CUMULATIVE[level]
  const vocabEstimate = Math.round((vocabFloor + vocabCeil) / 2 / 100) * 100

  // 整体正确率 + 置信区间
  const totalK = answers.filter((a) => a.correct).length
  const totalN = answers.length
  const [gLo, gHi] = wilsonCI(totalK, totalN)
  const overallAcc = Math.round((totalK / totalN) * 100)

  return {
    level,
    levelDesc: LEVEL_DESC[level],
    examTarget: EXAM_TARGET[level],
    vocabEstimate,
    vocabRange: [vocabFloor, vocabCeil],
    overallAcc,
    ci: [Math.round(gLo * 100), Math.round(gHi * 100)],
    levels,
    totalQuestions: totalN,
    // 置信度标签：样本足够且区间窄 → 高
    confidence: (gHi - gLo) <= 0.2 ? '较高' : (gHi - gLo) <= 0.3 ? '中等' : '较低',
  }
}

// 暴露算法参数，供 UI 透明展示（体现"可审计"）
export const ALGORITHM = {
  name: 'CEFR 分层抽样 + 猜测率校正 + Wilson 置信区间',
  perLevel: PER_LEVEL,
  totalQuestions: PER_LEVEL * LEVELS.length,
  guessRate: GUESS_RATE,
  passThreshold: PASS_THRESHOLD,
  ciMethod: 'Wilson score interval (95%)',
}
