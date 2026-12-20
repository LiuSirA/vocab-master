"""R17 口语对话的语音输入三级降级：前端浏览器闭环。

覆盖四条真实浏览器链路：
  A. 局域网 Hub 提供 ASR  → 通道①：录音转写后填入输入框，可编辑再发送
  B. 本机模式、无 ASR     → 通道③：麦克风按钮禁用/提示，文字输入始终可用
  C. Hub ASR 报错(500)    → 转写失败提示，文字输入仍可用（不阻断对话）
  D. 浏览器原生识别可用   → 通道②：走 SpeechRecognition，识别结果填入输入框

ASR 服务用 mock（不下载模型），验证的是前端通道选择、录音→转写→填表与失败兜底。
"""
import http.server
import json
import os
import shutil
import socket
import subprocess
import sys
import tempfile
import threading
import time
import urllib.request
from pathlib import Path

from playwright.sync_api import sync_playwright

sys.path.insert(0, str(Path(__file__).parent))
from _common import CHROMIUM, DIST  # noqa: E402

errs = []
fails = []


def check(name, cond, extra=''):
    print(('PASS' if cond else 'FAIL'), '-', name, ('| ' + str(extra) if extra else ''))
    if not cond:
        fails.append(name)


def free_port():
    s = socket.socket()
    s.bind(('127.0.0.1', 0))
    p = s.getsockname()[1]
    s.close()
    return p


td = Path(tempfile.mkdtemp(prefix='asr-ui-test-'))
web = td / 'web'
tools = td / 'tools'
web.mkdir()
tools.mkdir()

shutil.copyfile(DIST, web / 'index.html')
cfg = tools / 'feeds.json'
cfg.write_text(json.dumps({'vocabDir': str(web), 'outputs': []}, ensure_ascii=False), encoding='utf-8')

ROOT = Path(__file__).resolve().parent.parent
HUB = ROOT / 'tools' / 'vocab_hub.py'
FETCH = ROOT / 'tools' / 'fetch_feeds.py'

web_port = free_port()
ok_asr_port = free_port()
fail_asr_port = free_port()
hub_a_port = free_port()
hub_c_port = free_port()

hub_a_base = f'http://127.0.0.1:{hub_a_port}'
hub_c_base = f'http://127.0.0.1:{hub_c_port}'

TRANSCRIPT = 'I want a coffee'
asr_calls = []

# ---------------- mock ASR 服务 ----------------
class AsrOK(http.server.BaseHTTPRequestHandler):
    def _cors(self):
        self.send_header('Access-Control-Allow-Origin', '*')
        self.send_header('Access-Control-Allow-Headers', '*')
        self.send_header('Access-Control-Allow-Methods', 'POST, OPTIONS')

    def do_OPTIONS(self):
        self.send_response(204)
        self._cors()
        self.end_headers()

    def do_POST(self):
        n = int(self.headers.get('Content-Length') or 0)
        raw = self.rfile.read(n)
        asr_calls.append({'path': self.path, 'ctype': self.headers.get('Content-Type', ''),
                          'len': len(raw)})
        payload = json.dumps({'text': TRANSCRIPT}).encode('utf-8')
        self.send_response(200)
        self.send_header('Content-Type', 'application/json')
        self.send_header('Content-Length', str(len(payload)))
        self._cors()
        self.end_headers()
        self.wfile.write(payload)

    def log_message(self, *a):
        pass


class AsrFail(AsrOK):
    def do_POST(self):
        payload = json.dumps({'error': 'mock asr failure'}).encode('utf-8')
        self.send_response(500)
        self.send_header('Content-Type', 'application/json')
        self.send_header('Content-Length', str(len(payload)))
        self._cors()
        self.end_headers()
        self.wfile.write(payload)


ok_httpd = http.server.ThreadingHTTPServer(('127.0.0.1', ok_asr_port), AsrOK)
threading.Thread(target=ok_httpd.serve_forever, daemon=True).start()
fail_httpd = http.server.ThreadingHTTPServer(('127.0.0.1', fail_asr_port), AsrFail)
threading.Thread(target=fail_httpd.serve_forever, daemon=True).start()


def start_hub(port, data_name, asr_url=None):
    env = dict(os.environ)
    env['VOCAB_HUB_TOKEN'] = 'asr-ui-hub-token'
    args = [sys.executable, str(HUB), '--dir', str(web), '--config', str(cfg),
            '--fetch-script', str(FETCH), '--host', '127.0.0.1', '--port', str(port),
            '--data-dir', str(td / data_name)]
    if asr_url:
        args += ['--asr-url', asr_url]
    return subprocess.Popen(args, env=env, stdout=subprocess.PIPE, stderr=subprocess.PIPE, text=True)


hub_a = start_hub(hub_a_port, 'hub-a', f'http://127.0.0.1:{ok_asr_port}')
hub_c = start_hub(hub_c_port, 'hub-c', f'http://127.0.0.1:{fail_asr_port}')


class StaticHandler(http.server.SimpleHTTPRequestHandler):
    def __init__(self, *a, **kw):
        super().__init__(*a, directory=str(web), **kw)

    def log_message(self, *a):
        pass


httpd = http.server.ThreadingHTTPServer(('127.0.0.1', web_port), StaticHandler)
threading.Thread(target=httpd.serve_forever, daemon=True).start()


def wait_up(base, tries=100):
    for _ in range(tries):
        try:
            urllib.request.urlopen(base + '/health', timeout=1)
            return True
        except Exception:
            time.sleep(0.1)
    return False


def read_json(base, path):
    try:
        with urllib.request.urlopen(base + path, timeout=5) as r:
            return json.loads(r.read().decode('utf-8'))
    except Exception:
        return {}


FAKE_SR = """
(() => {
  class FakeSpeechRecognition {
    constructor() { this.lang = ''; this.continuous = false; this.interimResults = false; this.maxAlternatives = 1; }
    start() {
      setTimeout(() => {
        const item = { 0: { transcript: 'I want a coffee' }, isFinal: true, length: 1 };
        const results = [item];
        if (this.onresult) this.onresult({ resultIndex: 0, results: results });
        if (this.onend) this.onend();
      }, 500);
    }
    stop() { if (this.onend) this.onend(); }
  }
  window.SpeechRecognition = FakeSpeechRecognition;
})();
"""

# 模拟"浏览器完全不支持语音识别"（如 Firefox）：把两个入口都置为不可用
NO_BROWSER_ASR = """
(() => {
  try {
    Object.defineProperty(window, 'SpeechRecognition', { get: () => undefined, configurable: true });
    Object.defineProperty(window, 'webkitSpeechRecognition', { get: () => undefined, configurable: true });
  } catch (e) { /* ignore */ }
})();
"""

try:
    check('测试环境：Hub A（ASR 可用）已启动', wait_up(hub_a_base))
    check('测试环境：Hub C（ASR 报错）已启动', wait_up(hub_c_base))
    st_a = read_json(hub_a_base, '/api/asr/status')
    st_c = read_json(hub_c_base, '/api/asr/status')
    check('Hub A 探测到 ASR 可用', st_a.get('available') is True, st_a)
    check('Hub C 已配置 ASR（探测可用，实际会 500）', st_c.get('available') is True, st_c)

    with sync_playwright() as p:
        browser = p.chromium.launch(
            executable_path=CHROMIUM, headless=True,
            args=['--no-sandbox', '--use-fake-ui-for-media-stream', '--use-fake-device-for-media-stream'],
        )

        def new_page(ctx):
            pg = ctx.new_page()
            pg.on('pageerror', lambda e: errs.append('PAGEERROR: ' + str(e)))
            pg.on('console', lambda m: errs.append('CONSOLE: ' + m.text)
                  if m.type == 'error' and 'Failed to load resource' not in m.text else None)
            pg.on('dialog', lambda d: d.accept())
            return pg

        def enter_app(pg, hub_base=None, user='speaker'):
            url = f'http://127.0.0.1:{web_port}/index.html'
            if hub_base:
                url += f'?hub={hub_base}'
            pg.goto(url, wait_until='load')
            pg.wait_for_timeout(900)
            if hub_base:
                pg.wait_for_selector('.lan-login-card', timeout=15000)
                pg.wait_for_timeout(600)
                if pg.locator('#lan-name').count():
                    pg.fill('#lan-username', user)
                    pg.fill('#lan-name', '朗读者')
                    pg.fill('#lan-password', 'asr-pass-1')
                    pg.fill('#lan-confirm', 'asr-pass-1')
                else:
                    pg.fill('#lan-username', user)
                    pg.fill('#lan-password', 'asr-pass-1')
                pg.locator('.lan-submit').click()
                pg.wait_for_selector('.bottom-nav', timeout=20000)
                pg.wait_for_timeout(500)
            else:
                pg.wait_for_selector('.bottom-nav', timeout=15000)
                pg.wait_for_timeout(400)

        def open_conversation(pg):
            pg.locator('.quick-card', has_text='口语对话').click()
            pg.wait_for_selector('.conversation-view', timeout=8000)
            pg.wait_for_timeout(900)   # 等待通道探测完成

        def channel(pg):
            dot = pg.locator('.conv-asr-dot')
            for i in range(dot.count()):
                cls = dot.nth(i).get_attribute('class') or ''
                for c in ('hub', 'browser', 'text'):
                    if c in cls:
                        return c
            return ''

        # ================= A. 局域网 Hub ASR 可用 =================
        ctx_a = browser.new_context(viewport={'width': 560, 'height': 1000})
        pg_a = new_page(ctx_a)
        enter_app(pg_a, hub_a_base)
        open_conversation(pg_a)
        check('A：选中通道①局域网语音识别', channel(pg_a) == 'hub', channel(pg_a))
        label = pg_a.locator('.conv-asr-line').inner_text().replace('\n', ' ')
        check('A：界面标注语音来源为局域网本地服务', '局域网' in label, label[:80])

        pg_a.locator('.conv-mic').click()
        pg_a.wait_for_timeout(1200)
        pg_a.locator('.conv-mic').click()      # 停止录音
        pg_a.wait_for_timeout(2500)
        val = pg_a.locator('.conv-input').input_value()
        check('A：转写结果填入输入框', val.strip() == TRANSCRIPT, repr(val))
        check('A：ASR 服务收到请求', len(asr_calls) >= 1, asr_calls[:1])

        # 转写后可编辑再发送
        pg_a.fill('.conv-input', 'I want a coffee and a cake')
        pg_a.locator('.conv-send').click()
        pg_a.wait_for_timeout(1200)
        texts = pg_a.locator('.conv-msg-text').all_inner_texts()
        check('A：编辑后的文本可正常发送',
              any('coffee and a cake' in t for t in texts), texts[-2:])
        check('A：全程无 JS 错误', len(errs) == 0, errs[:3])
        ctx_a.close()

        # ================= B. 本机模式、无 Hub ASR → 走浏览器原生识别（通道②） =================
        errs.clear()
        ctx_b = browser.new_context(viewport={'width': 560, 'height': 1000})
        pg_b = new_page(ctx_b)
        enter_app(pg_b, None)
        open_conversation(pg_b)
        # Chromium 自带 webkitSpeechRecognition，即使不可用也满足"浏览器支持"判定，
        # 因此无 Hub 时按优先级选通道②（只有浏览器完全不支持时才落到通道③）
        check('B：无 Hub 时优先降级到浏览器识别通道②', channel(pg_b) == 'browser', channel(pg_b))
        pg_b.fill('.conv-input', 'hello there')
        pg_b.locator('.conv-send').click()
        pg_b.wait_for_timeout(900)
        check('B：文字输入始终可用',
              any('hello there' in t for t in pg_b.locator('.conv-msg-text').all_inner_texts()))
        check('B：无 JS 错误', len(errs) == 0, errs[:3])
        ctx_b.close()

        # ================= B2. 浏览器也无识别能力 → 通道③ 纯文字 =================
        errs.clear()
        ctx_b2 = browser.new_context(viewport={'width': 560, 'height': 1000})
        ctx_b2.add_init_script(NO_BROWSER_ASR)
        pg_b2 = new_page(ctx_b2)
        enter_app(pg_b2, None)
        open_conversation(pg_b2)
        check('B2：浏览器也无识别能力时降级为文字输入通道③', channel(pg_b2) == 'text', channel(pg_b2))
        check('B2：麦克风按钮被标记为不可用',
              'disabled' in (pg_b2.locator('.conv-mic').get_attribute('class') or ''),
              pg_b2.locator('.conv-mic').get_attribute('class'))
        pg_b2.locator('.conv-mic').click()
        pg_b2.wait_for_timeout(600)
        msg2 = pg_b2.locator('.conv-error').inner_text() if pg_b2.locator('.conv-error').count() else ''
        check('B2：点击麦克风给出明确提示', '语音识别' in msg2 and ('没有可用' in msg2 or '文字' in msg2), msg2[:80])
        pg_b2.fill('.conv-input', 'still works')
        pg_b2.locator('.conv-send').click()
        pg_b2.wait_for_timeout(900)
        check('B2：文字输入仍可正常对话',
              any('still works' in t for t in pg_b2.locator('.conv-msg-text').all_inner_texts()))
        check('B2：无 JS 错误', len(errs) == 0, errs[:3])
        ctx_b2.close()

        # ================= C. Hub ASR 报错 → 转写失败但可继续 =================
        errs.clear()
        ctx_c = browser.new_context(viewport={'width': 560, 'height': 1000})
        pg_c = new_page(ctx_c)
        enter_app(pg_c, hub_c_base)
        open_conversation(pg_c)
        check('C：仍选中通道①（探测时服务在）', channel(pg_c) == 'hub', channel(pg_c))
        pg_c.locator('.conv-mic').click()
        pg_c.wait_for_timeout(1200)
        pg_c.locator('.conv-mic').click()
        pg_c.wait_for_timeout(2500)
        msg_c = pg_c.locator('.conv-error').inner_text() if pg_c.locator('.conv-error').count() else ''
        check('C：转写失败给出错误提示', bool(msg_c), msg_c[:80])
        check('C：失败后输入框仍可输入', pg_c.locator('.conv-input').is_editable())
        pg_c.fill('.conv-input', 'fallback text')
        pg_c.locator('.conv-send').click()
        pg_c.wait_for_timeout(900)
        check('C：失败后仍可用文字继续对话',
              any('fallback text' in t for t in pg_c.locator('.conv-msg-text').all_inner_texts()))
        check('C：无 JS 错误', len(errs) == 0, errs[:3])
        ctx_c.close()

        # ================= D. 浏览器原生识别可用 → 通道② =================
        errs.clear()
        ctx_d = browser.new_context(viewport={'width': 560, 'height': 1000})
        ctx_d.add_init_script(FAKE_SR)
        pg_d = new_page(ctx_d)
        enter_app(pg_d, None)
        open_conversation(pg_d)
        check('D：浏览器识别可用时选中通道②', channel(pg_d) == 'browser', channel(pg_d))
        pg_d.locator('.conv-mic').click()
        pg_d.wait_for_timeout(1800)
        val_d = pg_d.locator('.conv-input').input_value()
        check('D：浏览器识别结果填入输入框', val_d.strip() == TRANSCRIPT, repr(val_d))
        check('D：无 JS 错误', len(errs) == 0, errs[:3])
        ctx_d.close()

        browser.close()

    print('JS 错误:', errs if errs else [])
    print('失败项:', fails)
    sys.exit(1 if fails else 0)
finally:
    for proc in (hub_a, hub_c):
        try:
            proc.terminate()
            proc.wait(timeout=5)
        except Exception:
            pass
    for srv in (httpd, ok_httpd, fail_httpd):
        try:
            srv.shutdown()
        except Exception:
            pass
