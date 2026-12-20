// 词库归属：纯函数，不依赖 JSON/React，便于单元测试
// 同一单词可能同时属于多个词库（四级大纲词汇全部被六级大纲收录，约半数词跨库）
// 用位掩码记录每个词命中的词库，首次调用时构建一次，不落盘、不增加包体积
export const BANK_BITS = { primary: 1, junior: 2, senior: 4, cet4: 8, cet6: 16, ielts: 32, toefl: 64 }
const STAGE_KEYS = ['senior', 'junior', 'primary']
const STAGE_NAMES = { senior: '高中', junior: '初中', primary: '小学' }

// banks: { primary: { words: [{ w }] }, ... }
export function buildBankBits(banks) {
  const map = new Map()
  for (const key of Object.keys(BANK_BITS)) {
    const bit = BANK_BITS[key]
    const bank = banks[key]
    if (!bank || !bank.words) continue
    for (const w of bank.words) {
      const k = String(w.w).toLowerCase()
      map.set(k, (map.get(k) || 0) | bit)
    }
  }
  return map
}

// 根据位掩码生成归属标签（按重要度排序）：
// - 命中四级标「四级大纲」（同时被六级大纲收录时附 note 说明，不重复标「六级」）
// - 只在六级出现（不在四级）标「六级新增」
// - 雅思/托福为开源高频词表，标「雅思词库 / 托福词库」
// - 中小学按最高学段只显示一个（小学/初中/高中词库）
export function wordBanksFromBits(bits, exams = []) {
  if (!bits) return []
  const out = []
  const in4 = !!(bits & BANK_BITS.cet4)
  const in6 = !!(bits & BANK_BITS.cet6)
  if (in4) {
    out.push({
      key: 'cet4', tone: 'cet4', label: '四级大纲',
      title: '教育部《全国大学英语四、六级考试大纲》四级词汇',
      note: in6 ? '六级大纲亦收录' : '',
    })
  } else if (in6) {
    out.push({ key: 'cet6', tone: 'cet6', label: '六级新增', title: '六级大纲中超出四级大纲的新增词汇（共 1,253 词）' })
  }
  if (bits & BANK_BITS.ielts) out.push({ key: 'ielts', tone: 'ielts', label: '雅思词库', title: '开源雅思高频词表（雅思无教育部官方大纲，非官方分级）' })
  if (bits & BANK_BITS.toefl) out.push({ key: 'toefl', tone: 'toefl', label: '托福词库', title: '开源托福高频词表（托福无教育部官方大纲，非官方分级）' })
  const stage = STAGE_KEYS.find((k) => bits & BANK_BITS[k])
  if (stage) {
    const ex = exams.find((e) => e.key === stage)
    const name = ex ? ex.name : STAGE_NAMES[stage]
    const full = ex ? ex.full : `${name}英语`
    out.push({ key: stage, tone: 'k12', label: `${name}词库`, title: `${full}词库（各版本教材单词表与课标词汇；同一词命中多个学段时只显示最高学段）` })
  }
  return out
}
