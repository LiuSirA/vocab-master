// 口语对话核心（纯函数，不依赖浏览器/词库，可在 Node 中直接单测）
// 本地模式：内置场景脚本，按关键词/选项匹配分支推进，给出参考表达；
// AI 模式：构建系统提示词（角色/难度/纠错/简洁），由调用方交给 OpenAI 兼容服务流式生成。
// 说明：本地回复是"脚本化教材"，不是语义理解；录音流畅度仍由 audio.js 本地分析，不评音素准确度。

export const DIFFICULTIES = [
  { key: 'A2', label: '入门 A2', desc: '短句、日常高频词' },
  { key: 'B1', label: '进阶 B1', desc: '常用表达、完整句' },
  { key: 'B2', label: '熟练 B2', desc: '连贯表达、地道用法' },
]

// 场景脚本：每条 turn 有 bot（机器人说的话）、可选 hints（参考表达）、
// 以及 branches：按用户话里的关键词匹配到下一节点；default 为兜底分支。
// 结构刻意简单，便于内联、便于用户扩展。
export const SCENARIOS = [
  {
    id: 'cafe', title: '咖啡馆点单', emoji: '☕', level: 'A2',
    desc: '练习点单、询问价格与口味',
    start: 'greet',
    turns: {
      greet: {
        bot: 'Good morning! Welcome to our cafe. What can I get for you?',
        zh: '早上好！欢迎光临，您要点什么？',
        hints: ['I would like a coffee, please.', 'Can I have a latte?'],
        branches: [
          { test: /coffee|latte|espresso|tea|water/i, to: 'size' },
          { test: /menu|what.*have|recommend/i, to: 'menu' },
        ],
        default: 'size',
      },
      menu: {
        bot: 'Sure! We have coffee, latte, espresso, tea and fresh juice. What would you like?',
        zh: '我们有咖啡、拿铁、浓缩、茶和鲜榨果汁，您想要哪个？',
        hints: ['I will have a latte.', 'A cup of tea, please.'],
        branches: [
          { test: /coffee|latte|espresso|tea|juice|water/i, to: 'size' },
        ],
        default: 'size',
      },
      size: {
        bot: 'Great choice. What size would you like — small, medium or large?',
        zh: '不错的选择。您要什么杯型——小、中还是大？',
        hints: ['A medium one, please.', 'Large, please.'],
        branches: [
          { test: /small|medium|large|big|cup/i, to: 'extra' },
        ],
        default: 'extra',
      },
      extra: {
        bot: 'Would you like anything else, like milk or a cookie?',
        zh: '还需要别的吗，比如牛奶或曲奇？',
        hints: ['No, thank you.', 'Can I have some milk, please?'],
        branches: [
          { test: /no|nothing|thank|that.*all/i, to: 'pay' },
          { test: /milk|cookie|yes|sugar/i, to: 'pay' },
        ],
        default: 'pay',
      },
      pay: {
        bot: 'Alright. That is four dollars and fifty cents. Here is your drink. Enjoy!',
        zh: '好的，一共四美元五十分。这是您的饮品，请慢用！',
        hints: ['Here you are.', 'Thank you very much.'],
        branches: [],
        default: 'end',
      },
    },
  },
  {
    id: 'directions', title: '问路指路', emoji: '🧭', level: 'A2',
    desc: '练习问路、听懂方位与距离',
    start: 'greet',
    turns: {
      greet: {
        bot: 'Excuse me, I think you look lost. Can I help you?',
        zh: '打扰一下，您好像迷路了，需要帮忙吗？',
        hints: ['Yes, how can I get to the train station?', 'Is there a museum nearby?'],
        branches: [
          { test: /station|museum|hotel|library|airport|bank/i, to: 'route' },
          { test: /yes|help|lost/i, to: 'ask' },
        ],
        default: 'ask',
      },
      ask: {
        bot: 'Of course. Where would you like to go?',
        zh: '当然，您想去哪里？',
        hints: ['I want to go to the train station.', 'How do I get to the museum?'],
        branches: [
          { test: /station|museum|hotel|library|airport|bank/i, to: 'route' },
        ],
        default: 'route',
      },
      route: {
        bot: 'Go straight for two blocks, then turn left. It is about five minutes on foot.',
        zh: '直走两个街区，然后左转。步行大约五分钟。',
        hints: ['Thank you so much!', 'Is it far from here?'],
        branches: [
          { test: /thank|far|here|left|right/i, to: 'end' },
        ],
        default: 'end',
      },
    },
  },
  {
    id: 'restaurant', title: '餐厅用餐', emoji: '🍽️', level: 'B1',
    desc: '点菜、询问推荐与结账',
    start: 'greet',
    turns: {
      greet: {
        bot: 'Good evening. Do you have a reservation?',
        zh: '晚上好，请问有预订吗？',
        hints: ['Yes, I have a reservation.', 'No, table for two, please.'],
        branches: [
          { test: /reservation|book|yes/i, to: 'order' },
          { test: /no|table|two/i, to: 'order' },
        ],
        default: 'order',
      },
      order: {
        bot: 'Please take a seat. Here is the menu. What would you like to order?',
        zh: '请坐，这是菜单。您想点什么？',
        hints: ['I will have the grilled salmon.', 'What do you recommend?'],
        branches: [
          { test: /recommend|suggest|popular/i, to: 'recommend' },
          { test: /have|order|want|like/i, to: 'drink' },
        ],
        default: 'drink',
      },
      recommend: {
        bot: 'Our grilled salmon is very popular, and the pasta is also delicious.',
        zh: '我们的烤三文鱼很受欢迎，意面也很不错。',
        hints: ['Then I will try the salmon.', 'I would like the pasta, please.'],
        branches: [
          { test: /salmon|pasta|try|have/i, to: 'drink' },
        ],
        default: 'drink',
      },
      drink: {
        bot: 'Would you like something to drink with your meal?',
        zh: '用餐时要来点喝的吗？',
        hints: ['A glass of water, please.', 'Red wine, please.'],
        branches: [
          { test: /water|wine|juice|tea|coffee|no/i, to: 'end' },
        ],
        default: 'end',
      },
    },
  },
  {
    id: 'hotel', title: '酒店入住', emoji: '🏨', level: 'B1',
    desc: '办理入住、询问设施与退房',
    start: 'greet',
    turns: {
      greet: {
        bot: 'Hello, welcome to the Grand Hotel. How may I help you?',
        zh: '您好，欢迎入住大酒店。有什么可以帮您？',
        hints: ['I have a booking under my name.', 'I would like to check in.'],
        branches: [
          { test: /check.?in|booking|reservation|name/i, to: 'details' },
        ],
        default: 'details',
      },
      details: {
        bot: 'May I see your passport and booking confirmation, please?',
        zh: '可以出示您的护照和预订确认吗？',
        hints: ['Here you are.', 'Sure, here is my passport.'],
        branches: [
          { test: /here|passport|yes|sure/i, to: 'facilities' },
        ],
        default: 'facilities',
      },
      facilities: {
        bot: 'Your room is on the fifth floor. Breakfast is from seven to ten. Any questions?',
        zh: '您的房间在五楼，早餐七点到十点。还有问题吗？',
        hints: ['Is there free Wi-Fi?', 'What time is check-out?'],
        branches: [
          { test: /wi.?fi|wifi|check.?out|breakfast|pool|gym/i, to: 'end' },
          { test: /no|thank/i, to: 'end' },
        ],
        default: 'end',
      },
    },
  },
  {
    id: 'shopping', title: '商场购物', emoji: '🛍️', level: 'B1',
    desc: '询问价格、尺码与退换货',
    start: 'greet',
    turns: {
      greet: {
        bot: 'Hi there! Can I help you find anything?',
        zh: '您好！需要我帮您找什么吗？',
        hints: ['I am looking for a jacket.', 'How much is this shirt?'],
        branches: [
          { test: /how much|price|cost/i, to: 'price' },
          { test: /looking for|jacket|shirt|shoes|size/i, to: 'size' },
        ],
        default: 'size',
      },
      size: {
        bot: 'What size are you looking for? We have small, medium and large.',
        zh: '您要什么尺码？我们有小、中、大号。',
        hints: ['Medium, please.', 'Do you have a larger size?'],
        branches: [
          { test: /small|medium|large|size/i, to: 'price' },
        ],
        default: 'price',
      },
      price: {
        bot: 'This one is forty-nine dollars. It is on sale today.',
        zh: '这件四十九美元，今天特价。',
        hints: ['That is a bit expensive.', 'Can I try it on?'],
        branches: [
          { test: /try|expensive|discount|cheaper/i, to: 'end' },
          { test: /take|buy|yes/i, to: 'end' },
        ],
        default: 'end',
      },
    },
  },
  {
    id: 'interview', title: '求职面试', emoji: '💼', level: 'B2',
    desc: '自我介绍、经验与动机表达',
    start: 'greet',
    turns: {
      greet: {
        bot: 'Nice to meet you. Could you please introduce yourself briefly?',
        zh: '很高兴见到您，请简单做个自我介绍。',
        hints: ['I am a marketing graduate with two years of experience.', 'My name is Li and I love data analysis.'],
        branches: [
          { test: /i am|my name|experience|graduate|years/i, to: 'strength' },
        ],
        default: 'strength',
      },
      strength: {
        bot: 'What would you say is your greatest strength?',
        zh: '您认为自己最大的优势是什么？',
        hints: ['I am a fast learner and a good team player.', 'I pay close attention to detail.'],
        branches: [
          { test: /strength|fast learner|team|detail|patient|responsible/i, to: 'why' },
        ],
        default: 'why',
      },
      why: {
        bot: 'Why do you want to work for our company?',
        zh: '您为什么想加入我们公司？',
        hints: ['I admire your products and culture.', 'This role matches my skills and interests.'],
        branches: [
          { test: /because|admir|role|skills|interest|culture|grow/i, to: 'end' },
        ],
        default: 'end',
      },
    },
  },
  {
    id: 'doctor', title: '看病就医', emoji: '🩺', level: 'B1',
    desc: '描述症状、听懂医嘱',
    start: 'greet',
    turns: {
      greet: {
        bot: 'Good morning. What seems to be the problem?',
        zh: '早上好，您哪里不舒服？',
        hints: ['I have a headache and a sore throat.', 'I have felt tired for three days.'],
        branches: [
          { test: /headache|throat|fever|cough|tired|pain|sick/i, to: 'duration' },
        ],
        default: 'duration',
      },
      duration: {
        bot: 'How long have you had these symptoms?',
        zh: '这些症状持续多久了？',
        hints: ['For about two days.', 'Since yesterday evening.'],
        branches: [
          { test: /day|week|since|yesterday|hour/i, to: 'advice' },
        ],
        default: 'advice',
      },
      advice: {
        bot: 'I see. Please take this medicine twice a day and drink plenty of water. Get some rest.',
        zh: '了解了。请每天两次服用这个药，多喝水，注意休息。',
        hints: ['Thank you, doctor.', 'How often should I take it?'],
        branches: [],
        default: 'end',
      },
    },
  },
  {
    id: 'airport', title: '机场值机', emoji: '✈️', level: 'B1',
    desc: '值机、行李与登机口',
    start: 'greet',
    turns: {
      greet: {
        bot: 'Good afternoon. May I see your ticket and passport?',
        zh: '下午好，请出示机票和护照。',
        hints: ['Here they are.', 'Sure, here is my ticket.'],
        branches: [
          { test: /here|ticket|passport|sure/i, to: 'luggage' },
        ],
        default: 'luggage',
      },
      luggage: {
        bot: 'Do you have any bags to check in?',
        zh: '您有行李需要托运吗？',
        hints: ['Yes, one suitcase.', 'I only have a carry-on.'],
        branches: [
          { test: /yes|suitcase|bag|one/i, to: 'seat' },
          { test: /carry.?on|no|only/i, to: 'seat' },
        ],
        default: 'seat',
      },
      seat: {
        bot: 'Would you prefer a window or an aisle seat?',
        zh: '您想要靠窗还是过道的座位？',
        hints: ['A window seat, please.', 'Aisle, please.'],
        branches: [
          { test: /window|aisle|seat/i, to: 'end' },
        ],
        default: 'end',
      },
    },
  },
  {
    id: 'smalltalk', title: '日常寒暄', emoji: '💬', level: 'A2',
    desc: '打招呼、聊天气与周末',
    start: 'greet',
    turns: {
      greet: {
        bot: 'Hey! How is it going?',
        zh: '嘿！最近怎么样？',
        hints: ['Pretty good, thanks!', 'Not bad, how about you?'],
        branches: [
          { test: /good|great|fine|not bad|ok/i, to: 'topic' },
        ],
        default: 'topic',
      },
      topic: {
        bot: 'The weather is nice today. Do you have any plans for the weekend?',
        zh: '今天天气不错，周末有什么计划吗？',
        hints: ['I plan to go hiking.', 'Nothing much, maybe watch a movie.'],
        branches: [
          { test: /hiking|movie|weekend|plan|go|stay|visit/i, to: 'end' },
        ],
        default: 'end',
      },
    },
  },
  {
    id: 'phone', title: '电话沟通', emoji: '📞', level: 'B2',
    desc: '预约、留言与确认信息',
    start: 'greet',
    turns: {
      greet: {
        bot: 'Hello, this is Bright Studio. How can I help you?',
        zh: '您好，这里是明亮工作室，有什么可以帮您？',
        hints: ['I would like to make an appointment.', 'Can I speak to Mr. Smith?'],
        branches: [
          { test: /appointment|speak|talk|schedule|book/i, to: 'when' },
        ],
        default: 'when',
      },
      when: {
        bot: 'Certainly. What day and time would work for you?',
        zh: '当然。您方便哪一天、什么时间？',
        hints: ['Tuesday afternoon would be great.', 'How about Friday at ten?'],
        branches: [
          { test: /monday|tuesday|wednesday|thursday|friday|weekend|morning|afternoon|\d/i, to: 'confirm' },
        ],
        default: 'confirm',
      },
      confirm: {
        bot: 'Let me confirm: Tuesday at two p.m. Is that correct?',
        zh: '我确认一下：周二下午两点，对吗？',
        hints: ['Yes, that is correct.', 'Actually, could we make it later?'],
        branches: [],
        default: 'end',
      },
    },
  },
]

// 内置场景数量/等级（供界面与测试断言）
export function scenarioStats() {
  return {
    total: SCENARIOS.length,
    byLevel: SCENARIOS.reduce((acc, s) => { acc[s.level] = (acc[s.level] || 0) + 1; return acc }, {}),
  }
}

export function getScenario(id) {
  return SCENARIOS.find((s) => s.id === id) || SCENARIOS[0]
}

// 在场景中根据用户输入匹配下一节点 id；无匹配时返回 default（若无则 null 表示结束）
export function matchBranch(scenario, nodeId, userText) {
  const node = scenario?.turns?.[nodeId]
  if (!node) return null
  const text = String(userText || '')
  for (const b of node.branches || []) {
    if (b.test instanceof RegExp ? b.test.test(text) : (typeof b.test === 'string' && text.toLowerCase().includes(b.test.toLowerCase()))) {
      return b.to
    }
  }
  return node.default || null
}

// 本地模式：推进一轮对话，返回 { reply, zh, hints, nodeId, done }
export function localReply(scenario, nodeId, userText) {
  const to = matchBranch(scenario, nodeId, userText)
  if (!to || to === 'end') {
    return { reply: 'Great talking with you! See you next time.', zh: '和你聊天很愉快！下次见。', hints: [], nodeId: 'end', done: true }
  }
  const node = scenario.turns[to]
  if (!node) {
    return { reply: 'Great talking with you! See you next time.', zh: '和你聊天很愉快！下次见。', hints: [], nodeId: 'end', done: true }
  }
  return { reply: node.bot, zh: node.zh || '', hints: node.hints || [], nodeId: to, done: false }
}

// 开场白
export function openingTurn(scenario) {
  const node = scenario.turns[scenario.start]
  return { reply: node.bot, zh: node.zh || '', hints: node.hints || [], nodeId: scenario.start, done: false }
}

// AI 模式系统提示词：设定角色、难度、简洁、逐轮纠错（纠错放在中文点评里，不破坏英文对话）
export function buildConversationMessages({ scenario, difficulty, history, userText, correction = true }) {
  const level = DIFFICULTIES.find((d) => d.key === difficulty) || DIFFICULTIES[0]
  const sys = [
    '你是一位耐心的英语口语陪练。用户用英文和你对话，你只用英文回复（简短自然，2-4 句）。',
    `当前难度 ${level.key}（${level.desc}）：请控制词汇与句式难度。`,
    scenario ? `场景：${scenario.title}（${scenario.desc}）。请自然推进这个场景的对话。` : '自由对话：围绕用户的话题自然交流。',
    correction ? '在英文回复后，另起一行用「点评：」开头，用简体中文指出用户上一句的一处可改进表达并给出更地道的说法；若用户上一句没问题，就简短肯定。点评最多两句。' : '不要输出中文点评。',
    '不要输出 Markdown 标题或项目符号；不要替用户写台词。',
  ].filter(Boolean).join('\n')
  const msgs = [{ role: 'system', content: sys }]
  for (const h of (history || []).slice(-12)) {
    if (h.role === 'user' || h.role === 'assistant') msgs.push({ role: h.role, content: String(h.content || '').slice(0, 600) })
  }
  msgs.push({ role: 'user', content: String(userText || '').slice(0, 600) })
  return msgs
}

// 把 AI 回复拆成「英文对话」与「中文点评」（点评识别「点评：/纠错：/Tip:」前缀行）
export function splitCoachReply(text) {
  const src = String(text || '').trim()
  const lines = src.split(/\r?\n/)
  const splitAt = lines.findIndex((l) => /^\s*(点评|纠错|提示|Tip|Note)\s*[:：]/i.test(l))
  if (splitAt < 0) return { speech: src, correction: '' }
  const speech = lines.slice(0, splitAt).join('\n').trim()
  const correction = lines.slice(splitAt).map((l, i) => (i === 0 ? l.replace(/^\s*(点评|纠错|提示|Tip|Note)\s*[:：]\s*/i, '') : l)).join('\n').trim()
  return { speech, correction }
}

// ASR 通道优先级判断（纯函数，供 UI 与测试）：
// - hubAsr: Hub /api/asr 是否可用（部署了 Speaches）
// - browserAsr: 浏览器 SpeechRecognition 是否可用
// 返回 'hub' | 'browser' | 'text'
export function pickAsrChannel({ hubAsr, browserAsr } = {}) {
  if (hubAsr) return 'hub'
  if (browserAsr) return 'browser'
  return 'text'
}

export const ASR_CHANNEL_LABEL = { hub: '局域网语音识别（本地）', browser: '浏览器语音识别', text: '文字输入' }
