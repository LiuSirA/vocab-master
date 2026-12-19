# E2E 复现审查发现：P2-1 / P3-1 / P3-2 / P3-3
# 断言按“修复后的正确行为”书写：修复前应 FAIL（= 缺陷可复现），修复后应 PASS。
import json, os, subprocess, threading, http.server, time
from playwright.sync_api import sync_playwright
from _common import ROOT as REPO, URL, TMP, CHROMIUM

errs, fails = [], []

def check(name, cond, extra=''):
    print(('PASS' if cond else 'FAIL'), '-', name, ('| ' + str(extra) if extra else ''))
    if not cond: fails.append(name)

# ---------- 慢速流式 mock OpenAI 兼容服务（用于 P3-1） ----------
STATE = {'sent': 0, 'broke': False, 'requests': 0}
class SlowAI(http.server.BaseHTTPRequestHandler):
    def cors(self):
        self.send_header('Access-Control-Allow-Origin', '*')
        self.send_header('Access-Control-Allow-Headers', '*')
        self.send_header('Access-Control-Allow-Methods', 'POST, OPTIONS')
    def do_OPTIONS(self):
        self.send_response(204); self.cors(); self.end_headers()
    def do_POST(self):
        n = int(self.headers.get('Content-Length', '0')); self.rfile.read(n)
        if not self.path.endswith('/chat/completions'):
            self.send_response(404); self.cors(); self.end_headers(); return
        STATE['requests'] += 1; STATE['sent'] = 0; STATE['broke'] = False
        self.send_response(200); self.cors()
        self.send_header('Content-Type', 'text/event-stream'); self.end_headers()
        try:
            for i in range(24):
                chunk = {'choices': [{'delta': {'content': f'第{i}段助记内容。'}}]}
                self.wfile.write(('data: ' + json.dumps(chunk, ensure_ascii=False) + '\n\n').encode())
                self.wfile.flush()
                STATE['sent'] += 1
                time.sleep(0.25)
            self.wfile.write(b'data: [DONE]\n\n'); self.wfile.flush()
        except (BrokenPipeError, ConnectionResetError):
            STATE['broke'] = True
    def log_message(self, *a): pass

srv = http.server.ThreadingHTTPServer(('127.0.0.1', 0), SlowAI)
SLOW_PORT = srv.server_address[1]
threading.Thread(target=srv.serve_forever, daemon=True).start()

launch = dict(headless=True, args=['--no-sandbox', '--use-fake-ui-for-media-stream', '--use-fake-device-for-media-stream'])
if CHROMIUM: launch['executable_path'] = CHROMIUM

with sync_playwright() as p:
    b = p.chromium.launch(**launch)
    ctx = b.new_context(viewport={'width': 560, 'height': 1000})
    pg = ctx.new_page()
    pg.on('pageerror', lambda e: errs.append(str(e)))
    pg.on('console', lambda m: errs.append(m.text) if m.type == 'error' else None)
    pg.goto(URL, wait_until='load'); pg.wait_for_timeout(1200)

    # ============ P3-3 仓库内无自动化测试（npm test） ============
    print('\n=== P3-3 npm test / 仓库内测试目录 ===')
    # 本用例在 npm test 内运行时不再递归调用 npm，改为校验入口配置
    pkg = json.load(open(os.path.join(REPO, 'package.json'), encoding='utf-8'))
    test_cmd = (pkg.get('scripts') or {}).get('test', '')
    check('P3-3: 仓库有 tests/ 目录', os.path.isdir(os.path.join(REPO, 'tests')))
    check('P3-3: package.json 提供 test 脚本（npm test）', 'tests/run_all.py' in test_cmd, test_cmd)

    # ============ P3-2 会话返回按钮缺可访问名称 ============
    print('\n=== P3-2 图标按钮可访问名称 ===')
    pg.locator('.nav-item').nth(1).click(); pg.wait_for_timeout(500)
    pg.locator('.mode-card', has_text='卡片记忆').click(); pg.wait_for_timeout(700)
    btn = pg.locator('.session-bar .icon-btn').first
    attrs = btn.evaluate("el => ({aria: el.getAttribute('aria-label'), title: el.getAttribute('title'), text: el.innerText.trim(), hasSvg: !!el.querySelector('svg')})")
    check('P3-2: 会话返回按钮有 aria-label/title 可访问名称', bool(attrs['aria'] or attrs['title']), attrs)
    check('P3-2: 按角色+名称可定位「退出练习」按钮', pg.get_by_role('button', name='退出练习').count() >= 1)
    pg.locator('.session-bar .icon-btn').first.click(); pg.wait_for_timeout(500)

    # 全页纯图标按钮审计（弹窗关闭按钮等）
    pg.locator('.nav-item').nth(2).click(); pg.wait_for_timeout(600)
    pg.locator('.word-item').first.click(); pg.wait_for_timeout(500)
    unnamed_modal = pg.evaluate("""() => [...document.querySelectorAll('button')].filter(el => {
        const t = (el.innerText || '').trim();
        const a = el.getAttribute('aria-label') || el.getAttribute('title') || el.getAttribute('aria-labelledby');
        const imgAlt = [...el.querySelectorAll('img[alt]')].some(i => i.alt.trim());
        return !t && !a && !imgAlt;
    }).map(el => el.className)""")
    check('P3-2: 词库详情弹窗无未命名图标按钮', len(unnamed_modal) == 0, unnamed_modal)
    nested = pg.evaluate("""() => ({
      rows: document.querySelectorAll('.word-item').length,
      open: document.querySelectorAll('.word-item > button.wi-open').length,
      nestedBtns: document.querySelectorAll('.word-item button button').length,
      tags: [...new Set([...document.querySelectorAll('.word-item')].map(e => e.tagName))],
    })""")
    check('P3-2: 词条行已无 button 内嵌 button（外层容器 + 独立详情按钮）', nested['nestedBtns'] == 0 and nested['open'] == nested['rows'] and nested['rows'] > 0 and nested['tags'] == ['DIV'], nested)
    check('P3-2: 词条详情按钮有可访问名称', pg.locator('.word-item .wi-open').first.get_attribute('aria-label') is not None)
    pg.locator('.modal-close').click(); pg.wait_for_timeout(300)

    # ============ P3-1 AI 流式请求在卸载时未中止 ============
    print('\n=== P3-1 AI 请求卸载中止 ===')
    pg.locator('.nav-item').nth(5).click(); pg.wait_for_timeout(500)
    pg.locator('.ai-mode', has_text='OpenAI 兼容协议').click(); pg.wait_for_timeout(200)
    inputs = pg.locator('.ai-config .text-input')
    inputs.nth(0).fill(f'http://127.0.0.1:{SLOW_PORT}/v1')
    inputs.nth(1).fill('mock-model')
    pg.wait_for_timeout(500)
    toggle = pg.evaluate("""() => { const el = document.querySelector('.toggle'); return el ? { label: el.getAttribute('aria-label'), pressed: el.getAttribute('aria-pressed') } : null }""")
    check('P3-2: 设置页自动发音开关有可访问名称与状态', bool(toggle and toggle['label'] and toggle['pressed'] in ('true', 'false')), toggle)
    pg.locator('.nav-item').nth(2).click(); pg.wait_for_timeout(600)
    pg.locator('.word-item').first.click(); pg.wait_for_timeout(500)
    pg.evaluate("""() => {
      const of = window.fetch.bind(window);
      window.__sig = null;
      window.fetch = (...args) => {
        const s = args[1] && args[1].signal;
        if (s && String(args[0]).includes('/chat/completions')) window.__sig = s;
        return of(...args);
      };
    }""")
    pg.locator('.modal .ai-trigger').first.click()
    pg.wait_for_timeout(1100)  # 让流式响应先到达几段
    check('P3-1: 请求已发出且进入流式生成', pg.evaluate("() => !!window.__sig") and pg.locator('.ai-panel .ai-text').count() == 1, f"sent={STATE['sent']}")
    pg.locator('.modal-close').click()
    pg.wait_for_timeout(100)
    sent_unmount = STATE['sent']
    pg.wait_for_timeout(1000)
    aborted = pg.evaluate("() => window.__sig ? window.__sig.aborted : null")
    sent_after_1 = STATE['sent']
    pg.wait_for_timeout(900)
    sent_after_2 = STATE['sent']
    check('P3-1: 弹窗卸载后请求 signal 已 abort', aborted is True, f'aborted={aborted}')
    check('P3-1: 卸载后服务端不再继续推流', sent_after_2 == sent_after_1, f'卸下时={sent_unmount} 1s后={sent_after_1} 1.9s后={sent_after_2} broke={STATE["broke"]}')

    # ============ P2-1 AudioContext 异常路径未关闭 ============
    print('\n=== P2-1 AudioContext 泄漏 ===')
    pg.locator('.nav-item').nth(0).click(); pg.wait_for_timeout(500)
    pg.locator('.quick-card', has_text='口语跟读').click(); pg.wait_for_timeout(1600)
    pg.evaluate("""() => {
      const Orig = window.AudioContext;
      window.__ctx = { created: 0, closed: 0 };
      window.AudioContext = class extends Orig {
        constructor(...a) {
          super(...a);
          window.__ctx.created++;
          const c = this.close.bind(this); let done = false;
          this.close = () => { if (!done) { done = true; window.__ctx.closed++; } return c(); };
        }
      };
      // 模拟损坏/无法解码的录音（真实场景：设备中断、编码损坏）
      Orig.prototype.decodeAudioData = function () {
        return Promise.reject(new DOMException('Unable to decode audio data', 'EncodingError'));
      };
    }""")
    pg.locator('.record-btn').click(); pg.wait_for_timeout(1000)
    pg.locator('.record-btn.recording').click()
    pg.locator('.speak-error').wait_for(timeout=6000)
    pg.wait_for_timeout(600)
    err_txt = pg.locator('.speak-error').inner_text()
    stats = pg.evaluate("() => window.__ctx")
    check('P2-1: 解码失败时向用户给出分析失败提示', '分析失败' in err_txt, err_txt)
    check('P2-1: 解码失败后 AudioContext 已关闭（created==closed）', stats['created'] == 1 and stats['closed'] == 1, stats)

    print('\nJS 错误:', errs)
    print('失败项:', fails)
    b.close()
    srv.shutdown()
    raise SystemExit(1 if fails else 0)
