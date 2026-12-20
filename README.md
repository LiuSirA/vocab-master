# 词海 Vocab Master

单文件、离线可用的英语背单词应用：7 个词库、间隔重复（FSRS）、原著阅读与 AI 逐句讲解，支持 NAS 局域网多成员账户。作者：**liusir**。

构建产物是一个自包含的 `index.html`（词库、名著、脚本与样式全部内联，约 17 MB），零后端即可使用；需要多设备同步时再启动可选的 NAS 本地服务。

## 主要特性

- **7 个词库**：中考、高考、四级、六级、考研、雅思、托福，词条标注归属，四六级重叠词会明确显示
- **间隔重复**：基于 FSRS 的复习调度，支持每日目标与考试倒计时
- **原著阅读**：40 篇公版全本（含《福尔摩斯》等），点词查询、生词自动入本机词库
- **AI 讲解（可选）**：逐句翻译、语法讲解、口语跟读评测；未配置 API Key 时全部功能仍可离线使用，Key 只保存在本机浏览器
- **口语对话**：10 个生活/职场场景，支持「本地脚本模式」（完全离线，无需任何大模型）与「AI 模式」（豆包 / Ollama / 任意 OpenAI 兼容接口），AI 模式还会给中文纠错点评
- **语音输入三级降级**：局域网自托管识别服务 → 浏览器原生识别 → 文字输入；音频可不出内网
- **发音评测双轨**：默认「流畅度参考分」纯本地计算；可选自托管音素级评测（音素级 GOP）给出准确度与逐音素错误，**默认不启用，未部署时无感降级**
- **本机多账户**：同一浏览器内可创建多个学习档案（家长 PIN），支持导出/导入备份
- **局域网多成员账户**：在 NAS 上运行 `vocab_hub.py` 后，成员用「用户名 + 密码」登录，学习记录实时同步到 NAS，同局域网换设备登录自动恢复；管理员可管理成员、重置密码、查看/清空学习情况，并决定是否开放自助注册
- **隐私优先**：无账号体系也能用；无统计埋点；AI API Key 不上传

## 快速开始

### 本机离线使用

```bash
pnpm install
pnpm build          # 生成 dist/index.html
```

把 `dist/index.html` 拷到任意位置双击打开，或放到任意静态站点即可。

### NAS 局域网多成员

部署包内包含所需的 Python 标准库脚本（无需安装依赖）：

```bash
python3 vocab_hub.py --host 0.0.0.0 --port 8787 --data-dir /volume1/vocab-data
```

浏览器打开 `http://<NAS地址>:8787/index.html`（或用 `?hub=http://<NAS地址>:8787` 指定服务地址）。

- **没有默认管理员，也没有默认密码**：首次访问由第一位用户创建管理员账户
- **开放注册默认关闭**，仅管理员可在「设置 → 账户管理」中开启；自助注册的账户角色固定为学习成员
- 账户与学习状态保存在 `--data-dir`（`users.json` 与 `states/<uid>.json`），密码以 PBKDF2-HMAC-SHA256（20 万次迭代、随机盐）存哈希
- 连不上服务时自动回退本机离线模式，也可在登录页手动选择「暂不登录，使用本机离线模式」
- 仅面向可信局域网，不要把端口映射到公网

完整的安装、升级、备份与常见问题见 [部署说明.md](./部署说明.md)。

### 可选服务（Docker，默认不启用）

仓库自带 `Dockerfile` 与 `docker-compose.yml`，可把词海与局域网服务一起跑起来：

```bash
docker compose up -d                      # 仅词海（静态托管 + 局域网账户）
docker compose --profile asr up -d        # 追加本地语音识别服务（Speaches）
docker compose --profile llm up -d        # 追加本地对话大模型（Ollama）
docker compose --profile assess up -d     # 追加可选音素级发音评测（OpenPronounce）
```

服务说明：

| Profile | 服务 | 作用 | 端口暴露 |
|---|---|---|---|
| `asr` | Speaches | 语音转文字（口语对话的语音输入） | 不映射 |
| `llm` | Ollama | 本地对话大模型（AI 模式的大脑） | 11434 |
| `assess` | OpenPronounce | 音素级发音评测（准确度 / 逐音素错误） | 不映射 |

- 三个可选服务都**只在局域网/容器网络内**暴露，音频与对话内容不出内网；
- 不启用任何 profile 时，应用退回纯浏览器本地模式，功能不受影响；
- 音素级评测首次启动需下载约 1.2GB 模型，CPU 可跑（i7-6700HQ 级别约 1–3 秒/次），不需要显卡；
- 语音识别/评测服务由 Hub 代理（`--asr-url` / `--assess-url`），前端自动探测，**服务不可达时静默降级**，不会报错打断学习。

## 开发与测试

```bash
pnpm dev            # 本地开发
npm test            # 构建 → 81 项单元测试 → 15 组端到端回归（554 项）
npm run release     # 打包 NAS 部署包（词海-NAS部署包.zip，13 个文件，确定性输出）
```

端到端测试使用 Python 3 + Playwright（Chromium，`cross_browser` 组另跑 Firefox/WebKit），覆盖背词、阅读、导入、备份、局域网账户全流程等。

## 项目结构

```text
src/                 前端源码（React 18 + Vite 6）
  lib/               词库、间隔重复、阅读、AI、局域网账户（remote.js）与状态（store.js）、
                     口语对话（conversation.js）、语音识别（asr.js）、发音评测（pronunciation.js）
  views/             首页、学习、阅读、词库、测评、统计、设置、账户、登录、对话、关于
tools/               NAS 本地服务（vocab_hub.py、vocab_auth.py）、可选评测服务
                     （pronunciation_service.py）与打包、抓取脚本
tests/               单元测试（tests/unit）与 E2E（tests/test_*.py）
Dockerfile           词海镜像（静态托管 + 局域网账户）
Dockerfile.pronunciation  可选音素级发音评测镜像
docker-compose.yml   词海 + Speaches（asr）+ Ollama（llm）+ 评测（assess）编排
开发文档.md          需求分析、实现方案、数据契约与决策记录
部署说明.md          使用说明、NAS 部署与 FAQ
```

## 文档

- [部署说明.md](./部署说明.md)：功能一览、使用方式、NAS 部署、局域网账户、备份与 FAQ
- [开发文档.md](./开发文档.md)：架构、模块、数据契约、迭代记录与测试体系

## 数据来源与声明

词库与阅读内容整理自公开来源（四六级大纲、中小学课标与教材、雅思托福词表、ECDICT、open-learner-dict、Project Gutenberg 等），详见应用内「设置 → 词库来源与许可」与「关于词海」。译文与 AI 讲解仅供参考学习，评测与难度为估算，非出版译本。

## 许可

- 本项目**代码**（`src/`、`tools/`、`tests/` 等）采用 [GNU Affero General Public License v3.0](./LICENSE)（AGPL-3.0），© 2026 liusir。你可以自由使用、修改和分发，但分发衍生作品时须以同一许可开源；**如果你修改本项目并通过网络向他人提供服务，须按 AGPL 第 13 条向用户提供对应源码**。源码仓库：https://github.com/LiuSirA/vocab-master
- **词库与阅读内容**（`public/data/`、`src/data/` 中的词表、例句、名著文本等）来自各自公开来源，不适用 AGPL，遵循来源自身的许可与署名要求，详见应用内「设置 → 词库来源与许可」与「关于词海」。
- 抓取的新闻、商业媒体 RSS 仅用于个人学习，不随本项目再分发。
- **可选服务依赖**：可选的音素级发音评测基于 [OpenPronounce](https://github.com/Halleck45/OpenPronounce)（AGPL-3.0-or-later），与本项目许可同族；该服务为**独立进程、独立镜像**，不与本项目代码合并，启用时按 AGPL 遵守其源码提供义务。

## 作者

**liusir** · © 2026 词海 Vocab Master
