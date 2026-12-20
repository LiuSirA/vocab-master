import React from 'react'
import {
  ChevronLeft, Info, Database, ShieldCheck, BookOpen, Sparkles, Layers, User,
  Code2, Scale, Feather, Server, Wifi, Heart, Brain,
} from 'lucide-react'
import { store } from '../lib/store.js'

const APP_VERSION = '1.2.0'
const APP_DATE = '2026-12-20'

const STATS = [
  { num: '7', label: '个词库' },
  { num: '35,000+', label: '词条' },
  { num: '20,000+', label: '双语例句' },
  { num: '40', label: '篇公版全本' },
]

const FEATURES = [
  { icon: Brain, title: '间隔重复记忆', desc: 'FSRS 调度卡片复习，配合词义选择、拼写、听音辨词与口语跟读五种练习。' },
  { icon: Layers, title: '词库归属标签', desc: '四级大纲、六级新增、雅思、托福与中小学学段标签，查词时一眼看清归属。' },
  { icon: BookOpen, title: '阅读与 AI 讲解', desc: '40 篇公版名著全文、双语参考译文、点词查义与逐句讲解；新闻/科普支持导入与 NAS 同步。' },
  { icon: Sparkles, title: 'AI 可选、可离线', desc: '默认本地离线引擎，零配置不联网；需要时再接入 OpenAI 兼容服务，只发送当前任务最小内容。' },
  { icon: Server, title: '局域网多成员账户', desc: 'NAS 上运行 vocab_hub.py 即可多人登录、管理员管理成员与开放注册，学习记录跨设备恢复。' },
  { icon: ShieldCheck, title: '隐私优先', desc: '默认数据只存本机浏览器；口语录音只在本机分析不上传；AI API Key 不会同步到 NAS。' },
]

const SOURCES = [
  ['四六级词表', '教育部《全国大学英语四、六级考试大纲（2016 年修订版）》，整理自 exam-data/CETVocabulary（CC BY-NC-SA 4.0）'],
  ['中小学教材', 'DictionaryData 开源教材词表，按出版社版本整理（非官方授权）'],
  ['中小学课标词汇', '教育部《义务教育英语课程标准（2022 年版）》与《普通高中英语课程标准（2017 年版 2020 年修订）》词汇表；整理自 kebiao-english、english-vocab-cn（MIT）'],
  ['雅思 / 托福', '无官方大纲，采用 ECDICT 开源高频词库'],
  ['音标 / 释义 / 词形', 'ECDICT（MIT）'],
  ['双语例句', 'open-learner-dict（CC BY-SA 4.0）等公开语料'],
  ['世界名著原文', 'Project Gutenberg 公有领域作品（作者逝世超过 50 年且 1930 年前出版）；中文参考译文为项目编译或机器翻译整理，仅供个人学习参考'],
  ['开源组件', 'React 18（MIT）、Vite 6（MIT）、lucide-react（ISC）；本地服务仅使用 Python 3 标准库'],
]

export default function AboutView({ onBack }) {
  const remoteMode = store.isRemote()

  return (
    <div className="view account-view about-view">
      <header className="view-header acct-head">
        <button className="icon-btn" onClick={onBack} title="返回设置"><ChevronLeft size={20} /></button>
        <div>
          <h1>关于词海</h1>
          <p className="sub">应用介绍、作者与数据来源</p>
        </div>
      </header>

      {/* 品牌与作者 */}
      <section className="panel about-hero">
        <div className="about-hero-top">
          <div className="lan-logo about-logo">词</div>
          <div className="about-hero-title">
            <h2>词海 <span>Vocab Master</span></h2>
            <p>单文件 · 离线优先 · 隐私友好</p>
          </div>
          <span className="about-ver">v{APP_VERSION}</span>
        </div>
        <p className="about-intro">
          词海是一个面向英语学习者的背单词与阅读应用：把词库、例句、名著全文与练习打包进一个 HTML 文件，
          双击即可使用，也可以放在 NAS 上供家庭或小团队通过局域网账户一起学习。
        </p>
        <div className="about-author">
          <div className="about-avatar"><User size={17} /></div>
          <div>
            <strong>作者：liusir</strong>
            <span>设计与开发 · 独立维护</span>
          </div>
        </div>
      </section>

      {/* 数据速览 */}
      <div className="about-stats">
        {STATS.map((s) => (
          <div className="about-stat" key={s.label}>
            <strong>{s.num}</strong>
            <span>{s.label}</span>
          </div>
        ))}
      </div>

      {/* 主要特性 */}
      <section className="panel">
        <div className="panel-head"><div className="panel-title"><Info size={17} /> 主要特性</div></div>
        <ul className="about-features">
          {FEATURES.map((f) => {
            const Icon = f.icon
            return (
              <li key={f.title}>
                <span className="about-feat-icon"><Icon size={16} /></span>
                <div>
                  <strong>{f.title}</strong>
                  <p>{f.desc}</p>
                </div>
              </li>
            )
          })}
        </ul>
      </section>

      {/* 版本与运行信息 */}
      <section className="panel">
        <div className="panel-head"><div className="panel-title"><Code2 size={17} /> 版本与运行信息</div></div>
        <div className="about-kv">
          <div><span>应用版本</span><strong>v{APP_VERSION}</strong></div>
          <div><span>更新日期</span><strong>{APP_DATE}</strong></div>
          <div><span>当前模式</span><strong>{remoteMode ? '局域网账户（已连接 NAS）' : '本机离线模式'}</strong></div>
          <div><span>构建形态</span><strong>单文件静态页（React 18 + Vite 6）</strong></div>
          <div><span>数据存储</span><strong>{remoteMode ? 'NAS 账户数据目录 + 本机缓存' : '当前浏览器 localStorage'}</strong></div>
          <div><span>可选本地服务</span><strong>vocab_hub.py · Python 3 标准库</strong></div>
        </div>
        <p className="setting-note about-note-line">
          应用本体不联网，只有你主动配置并触发 AI 请求时才会访问所填写的服务地址；局域网账户与新闻同步分别通过你在 NAS 上部署的本地服务完成。
        </p>
      </section>

      {/* 数据与隐私 */}
      <section className="panel">
        <div className="panel-head"><div className="panel-title"><ShieldCheck size={17} /> 数据与隐私</div></div>
        <ul className="about-list">
          <li><strong>本机优先</strong>：默认学习进度、收藏、阅读记录与导入文章只保存在当前浏览器；换设备前建议先在设置里导出备份。</li>
          <li><strong>局域网账户</strong>：启用后学习状态同步到你自己 NAS 的账户数据目录，仍只在你自己的局域网内；AI Key 留在本机、不上传。</li>
          <li><strong>口语录音</strong>：只在浏览器本机用 Web Audio 分析流畅度，绝不上传、不保存。</li>
          <li><strong>AI 数据最小化</strong>：只发送当前单词、句子、所选词或汇总统计，不发送账户信息、原始答题记录与录音；缓存与备份自动去除 API Key。</li>
          <li><strong>账户密码</strong>：局域网账户密码仅以 PBKDF2-HMAC-SHA256 加盐哈希保存在 NAS，不存明文、不写日志。</li>
        </ul>
      </section>

      {/* 数据来源与许可 */}
      <section className="panel">
        <div className="panel-head"><div className="panel-title"><Scale size={17} /> 数据来源与许可</div></div>
        <ul className="about-sources">
          {SOURCES.map(([name, desc]) => (
            <li key={name}><b>{name}</b><span>{desc}</span></li>
          ))}
        </ul>
        <p className="setting-note">
          以上第三方词表、例句与公版原著遵循各自许可；本应用仅供个人学习使用，不内置商业媒体全文，不提供绕过付费墙或反爬的抓取。
        </p>
      </section>

      {/* 使用提示与免责声明 */}
      <section className="panel">
        <div className="panel-head"><div className="panel-title"><Feather size={17} /> 使用提示与免责声明</div></div>
        <ul className="about-list">
          <li><strong>估算结果</strong>：词汇水平评测的 CEFR 等级与词汇量、阅读难度与生词率均为算法估算，不是权威考试分数或官方分级。</li>
          <li><strong>AI 内容</strong>：助记、干扰项、故事、诊断与逐句讲解由模型或本地规则生成，可能有误，仅供学习参考。</li>
          <li><strong>参考译文</strong>：名著中文译文为项目编译或机器翻译整理，并非出版译本，若用于公开展示或商业用途请自行核实并替换。</li>
          <li><strong>导入内容</strong>：商业媒体、RSS 与网页导入内容仅限个人学习，请保留来源链接并遵守原站条款与当地法律。</li>
          <li><strong>数据备份</strong>：清理浏览器站点数据、更换访问地址或卸载 NAS 数据目录前，请先导出账户备份或备份 NAS 的 <code>--data-dir</code>。</li>
        </ul>
      </section>

      {/* 页脚 */}
      <div className="about-foot">
        <div className="about-foot-brand"><Heart size={13} /> 词海 Vocab Master</div>
        <p>© 2026 liusir · 保留所有权利</p>
        <p className="about-foot-sub">
          <Database size={12} /> 数据默认留在你的设备 · <Wifi size={12} /> 无强制联网
        </p>
      </div>
    </div>
  )
}
