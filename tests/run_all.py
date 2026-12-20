#!/usr/bin/env python3
"""词海自动化回归测试入口（npm test）。

用法：
  npm test                                        # 先构建 + 跑单元测试 + 全部 E2E 用例
  python3 tests/run_all.py                        # 直接跑全部用例（需已有 dist/index.html）
  python3 tests/run_all.py round5 e2e_findings    # 只跑名称包含关键字的用例

说明：算法单元测试在 tests/unit/（Node 内置测试运行器，npm test 第一步执行）。

依赖：
  Python 3 + playwright（pip install playwright && python3 -m playwright install chromium）
  自动探测系统 Chromium（/usr/bin/chromium 等）；找不到时使用 Playwright 自带浏览器。
"""
import os
import subprocess
import sys
import time

from _common import HERE, DIST, TMP

CASES = [
    ('round3', 'test_round3.py'),            # 多账户/备份/暗黑/AI 等综合回归
    ('cet_versions', 'test_cet_versions.py'),  # 大纲词库与各教材词汇量
    ('reading', 'test_reading.py'),            # 名著阅读：书单/筛选/点词查义/译文/进度
    ('reading_ai', 'test_reading_ai.py'),      # 阅读 AI 逐句讲解：离线降级/流式/缓存/重新生成
    ('reading_import', 'test_reading_import.py'),  # 阅读导入：英语新闻/科技科普、RSS/OPML/粘贴/书签脚本、NAS 同步
    ('feed_tools', 'test_feed_tools.py'),      # NAS 抓取脚本：RSS/Atom/OPML 生成同步 JSON、去重合并
    ('vocab_hub', 'test_vocab_hub.py'),        # NAS 本地服务：HTTP API 鉴权/状态/刷新/并发锁/局域网账户接口 + 可选 MCP 适配器
    ('lan_auth', 'test_lan_auth.py'),          # 局域网账户：首次初始化管理员、登录/注册开关、管理员管理成员、跨设备状态同步
    ('conversation', 'test_conversation.py'),  # 口语对话：场景脚本/本地脚本对话、AI 流式+纠错点评、Hub 静态托管与 ASR 代理
    ('assessment', 'test_assessment.py'),      # 可选音素级发音评测（档位3）：归一化纯函数、Hub 代理/鉴权/降级、本地流畅度分不受影响
    ('assessment_ui', 'test_assessment_ui.py'),  # 音素评测前端闭环：探测→录音→双轨卡片→降级
    ('asr_ui', 'test_asr_ui.py'),            # 语音输入三级降级前端闭环：Hub/浏览器/文字通道与失败兜底
    ('round5', 'test_round5.py'),            # 口语并入学习页
    ('review_fixes', 'test_review_fixes.py'),  # 备份脱敏/恢复回滚/麦克风竞态
    ('e2e_findings', 'test_e2e_findings.py'),  # 审查发现 P2-1/P3-1/P3-2/P3-3 复现与修复回归
    ('ai_enhance', 'test_ai_enhance.py'),      # AI 增强：缓存/批量/风格/重试/干扰项/诊断/故事/练习单
    ('cross_browser', 'test_cross_browser.py'),  # Firefox / WebKit 跨浏览器冒烟（未安装时自动跳过）
]


def main():
    if not os.path.exists(DIST):
        print('未找到 dist/index.html，请先执行 npm run build')
        return 2
    try:
        import playwright  # noqa: F401
    except Exception:
        print('缺少 playwright：pip install playwright && python3 -m playwright install chromium')
        return 2
    keys = sys.argv[1:]
    selected = [(k, f) for k, f in CASES if not keys or any(a in k or a == f for a in keys)]
    if not selected:
        print('未匹配到用例：', keys)
        return 2
    print(f'构建产物：{DIST}\n临时输出：{TMP}\n用例：{", ".join(k for k, _ in selected)}\n')
    failed = []
    for key, fname in selected:
        t0 = time.time()
        print(f'===== {key} ({fname}) =====', flush=True)
        r = subprocess.run([sys.executable, os.path.join(HERE, fname)])
        dur = time.time() - t0
        print(f'----- {key}: {"通过" if r.returncode == 0 else "失败"} ({dur:.1f}s)\n', flush=True)
        if r.returncode != 0:
            failed.append(key)
    print('汇总：', '全部通过' if not failed else f'失败用例 {failed}', f'（共 {len(selected)} 组）')
    return 1 if failed else 0


if __name__ == '__main__':
    sys.exit(main())
