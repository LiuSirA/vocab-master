// 错词专项练习单：根据难词生成可打印的 HTML（看中文写单词 / 词义选择 / 例句填空 / 错词回顾 + 答案）
// 纯函数，确定性（固定种子），不联网，可在 Node 中单元测试

export function escapeHtml(s) {
  return String(s ?? '')
    .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;').replace(/'/g, '&#39;')
}

function escapeRegExp(s) {
  return String(s).replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
}

function mulberry32(seed) {
  let a = seed >>> 0
  return function () {
    a |= 0
    a = (a + 0x6D2B79F5) | 0
    let t = Math.imul(a ^ (a >>> 15), 1 | a)
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296
  }
}

function shuffle(arr, rng) {
  const a = [...arr]
  for (let i = a.length - 1; i > 0; i--) {
    const j = Math.floor(rng() * (i + 1))
    ;[a[i], a[j]] = [a[j], a[i]]
  }
  return a
}

const LETTERS = 'ABCDEFGH'

export function buildWorksheet(words, { examName = '', dateStr = '', title = '错词专项练习单', max = 10 } = {}) {
  const list = (words || []).filter((w) => w && w.w && w.t && w.t[0]).slice(0, max)
  if (!list.length) return null
  const rng = mulberry32(20261220 + list.length)
  const items = list.map((w) => {
    const pair = (w.exs && w.exs[0]) || []
    let blank = ''
    let hasEx = false
    if (pair[0]) {
      const re = new RegExp(`\\b${escapeRegExp(w.w)}\\b`, 'i')
      if (re.test(pair[0])) {
        blank = pair[0].replace(new RegExp(`\\b${escapeRegExp(w.w)}\\b`, 'i'), '______')
        hasEx = true
      }
    }
    if (!hasEx) blank = `（用「${w.t[0]}」写一个英文句子）________________________________`
    return {
      word: w.w,
      ph: w.ph || '',
      meaning: w.t[0],
      ex: hasEx ? pair[0] : '',
      exZh: hasEx ? (pair[1] || '') : '',
      blank,
    }
  })

  const quiz = items.map((it, idx) => {
    const others = items.filter((_, j) => j !== idx).map((x) => x.meaning)
    const wrong = shuffle(others, rng).slice(0, 3)
    const opts = shuffle([{ text: it.meaning, correct: true }, ...wrong.map((t) => ({ text: t, correct: false }))], rng)
    return { word: it.word, options: opts, answer: opts.findIndex((o) => o.correct) }
  })

  return { title, examName, dateStr, count: items.length, items, quiz }
}

export function buildWorksheetHtml(words, opts = {}) {
  const d = buildWorksheet(words, opts)
  if (!d) return ''
  const esc = escapeHtml
  const meta = [d.examName, d.dateStr, `共 ${d.count} 词`].filter(Boolean).join(' · ')
  const hasBlank = d.items.some((it) => it.ex)
  return `<!doctype html>
<html lang="zh-CN">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${esc(d.title)}</title>
<style>
  * { box-sizing: border-box; }
  body { font-family: "PingFang SC", "Microsoft YaHei", "Segoe UI", sans-serif; color: #111827; background: #f1f5f9; margin: 0; padding: 18px; }
  .toolbar { max-width: 760px; margin: 0 auto 12px; display: flex; align-items: center; gap: 12px; flex-wrap: wrap; }
  .toolbar button { background: #4f46e5; color: #fff; border: 0; border-radius: 8px; padding: 9px 18px; font-size: 14px; cursor: pointer; }
  .toolbar span { font-size: 12px; color: #64748b; }
  .worksheet { max-width: 760px; margin: 0 auto; background: #fff; padding: 34px 38px; border-radius: 8px; box-shadow: 0 2px 12px rgba(15,23,42,.08); line-height: 1.75; }
  h1 { font-size: 22px; text-align: center; margin: 0 0 4px; }
  .meta { text-align: center; color: #64748b; font-size: 12px; margin-bottom: 20px; }
  h2 { font-size: 15px; margin: 22px 0 10px; padding-left: 8px; border-left: 4px solid #4f46e5; }
  ol { margin: 0; padding-left: 22px; }
  li { margin-bottom: 10px; }
  .line { display: inline-block; min-width: 160px; border-bottom: 1px solid #94a3b8; margin-left: 8px; height: 18px; }
  .ph { color: #64748b; font-size: 12px; }
  .opts { display: grid; grid-template-columns: 1fr 1fr; gap: 2px 14px; font-size: 13px; margin-top: 2px; }
  .blank .zh { color: #64748b; font-size: 12px; }
  .review { width: 100%; border-collapse: collapse; font-size: 13px; }
  .review td { border-bottom: 1px solid #e2e8f0; padding: 5px 6px; vertical-align: top; }
  .review .w { font-weight: 700; width: 130px; }
  .review .p { color: #64748b; width: 130px; }
  .answers-title { border-left-color: #94a3b8; color: #475569; }
  .answers-group { font-size: 12px; color: #475569; margin-bottom: 6px; }
  @media print {
    body { background: #fff; padding: 0; }
    .toolbar { display: none; }
    .worksheet { box-shadow: none; padding: 8mm 10mm; max-width: none; }
  }
</style>
</head>
<body>
  <div class="toolbar">
    <button type="button" onclick="window.print()">打印 / 另存为 PDF</button>
    <span>预览确认后打印；关闭本页即可返回词海。</span>
  </div>
  <main class="worksheet">
    <h1>${esc(d.title)}</h1>
    <div class="meta">${esc(meta)}</div>

    <h2>一、看中文写单词</h2>
    <ol class="spell">
      ${d.items.map((it) => `<li><span>${esc(it.meaning)}</span><span class="line"></span></li>`).join('\n      ')}
    </ol>

    <h2>二、词义选择（选出与单词对应的中文释义）</h2>
    <ol class="quiz">
      ${d.quiz.map((q) => {
        const it = d.items.find((x) => x.word === q.word)
        return `<li><b>${esc(q.word)}</b>${it && it.ph ? ` <span class="ph">/${esc(it.ph)}/</span>` : ''}<div class="opts">${q.options.map((o, i) => `<span>${LETTERS[i]}. ${esc(o.text)}</span>`).join('')}</div></li>`
      }).join('\n      ')}
    </ol>

    ${hasBlank ? `<h2>三、例句填空</h2>
    <ol class="blank">
      ${d.items.map((it) => it.ex
        ? `<li>${esc(it.blank)}${it.exZh ? `<div class="zh">${esc(it.exZh)}</div>` : ''}</li>`
        : `<li>${esc(it.blank)}</li>`).join('\n      ')}
    </ol>` : ''}

    <h2>四、错词回顾</h2>
    <table class="review">
      ${d.items.map((it) => `<tr><td class="w">${esc(it.word)}</td><td class="p">${it.ph ? `/${esc(it.ph)}/` : ''}</td><td>${esc(it.meaning)}</td></tr>`).join('\n      ')}
    </table>

    <h2 class="answers-title">参考答案</h2>
    <div class="answers-group">一、拼写：${d.items.map((it, i) => `${i + 1}. ${esc(it.word)}`).join('　')}</div>
    <div class="answers-group">二、选择：${d.quiz.map((q, i) => `${i + 1}. ${LETTERS[q.answer] || '?'}`).join('　')}</div>
    ${hasBlank ? `<div class="answers-group">三、填空：${d.items.map((it, i) => `${i + 1}. ${esc(it.word)}`).join('　')}</div>` : ''}
  </main>
</body>
</html>`
}
