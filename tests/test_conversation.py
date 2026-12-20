import base64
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
import urllib.error
import urllib.request
from pathlib import Path

from playwright.sync_api import sync_playwright
from _common import DIST, TMP, CHROMIUM

HERE = Path(__file__).resolve().parent
ROOT = HERE.parent
HUB = ROOT / 'tools' / 'vocab_hub.py'
FETCH = ROOT / 'tools' / 'fetch_feeds.py'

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


td = Path(tempfile.mkdtemp(prefix='conversation-test-'))
web = td / 'web'
tools = td / 'tools'
data = td / 'hub-data'
web.mkdir()
tools.mkdir()

shutil.copyfile(DIST, web / 'index.html')
cfg = tools / 'feeds.json'
cfg.write_text(json.dumps({'vocabDir': str(web), 'outputs': []}, ensure_ascii=False), encoding='utf-8')

# ---- mock Speaches：OpenAI 兼容 /v1/audio/transcriptions ----
asr_port = free_port()
asr_base = 'http://127.0.0.1:' + str(asr_port)
asr_calls = []


class AsrHandler(http.server.BaseHTTPRequestHandler):
    def log_message(self, *a):
        pass

    def do_POST(self):
        length = int(self.headers.get('Content-Length', 0))
        body = self.rfile.read(length)
        asr_calls.append({'path': self.path, 'len': length, 'ctype': self.headers.get('Content-Type', '')})
        out = json.dumps({'text': 'I would like a latte please'}, ensure_ascii=False).encode()
        self.send_response(200)
        self.send_header('Content-Type', 'application/json')
        self.send_header('Content-Length', str(len(out)))
        self.end_headers()
        self.wfile.write(out)


asr_httpd = http.server.ThreadingHTTPServer(('127.0.0.1', asr_port), AsrHandler)
threading.Thread(target=asr_httpd.serve_forever, daemon=True).start()

# ---- mock OpenAI 兼容对话：SSE 流式，返回英文 + 中文点评 ----
ai_port = free_port()
ai_base = 'http://127.0.0.1:' + str(ai_port) + '/v1'


class AiHandler(http.server.BaseHTTPRequestHandler):
    def log_message(self, *a):
        pass

    def _cors(self):
        self.send_header('Access-Control-Allow-Origin', '*')
        self.send_header('Access-Control-Allow-Headers', 'Authorization, Content-Type')
        self.send_header('Access-Control-Allow-Methods', 'POST, OPTIONS')

    def do_OPTIONS(self):
        self.send_response(204)
        self._cors()
        self.send_header('Content-Length', '0')
        self.end_headers()

    def do_POST(self):
        length = int(self.headers.get('Content-Length', 0))
        self.rfile.read(length)
        chunks = ['Sure, ', 'here is your ', 'latte.\n', '点评：', '可以说 Here you are 更自然。']
        self.send_response(200)
        self._cors()
        self.send_header('Content-Type', 'text/event-stream')
        self.end_headers()
        for c in chunks:
            payload = json.dumps({'choices': [{'delta': {'content': c}}]}, ensure_ascii=False)
            self.wfile.write(('data: ' + payload + '\n\n').encode())
            self.wfile.flush()
        self.wfile.write(b'data: [DONE]\n\n')
        self.wfile.flush()


ai_httpd = http.server.ThreadingHTTPServer(('127.0.0.1', ai_port), AiHandler)
threading.Thread(target=ai_httpd.serve_forever, daemon=True).start()

# ---- Hub（带 ASR，静态托管）----
hub_port = free_port()
hub_base = 'http://127.0.0.1:' + str(hub_port)
TOKEN = 'conv-test-token'
env = dict(os.environ)
env['VOCAB_HUB_TOKEN'] = TOKEN
hub_proc = subprocess.Popen(
    [sys.executable, str(HUB), '--dir', str(web), '--config', str(cfg),
     '--fetch-script', str(FETCH), '--host', '127.0.0.1', '--port', str(hub_port),
     '--data-dir', str(data), '--asr-url', asr_base + '/v1'],
    env=env, stdout=subprocess.PIPE, stderr=subprocess.PIPE, text=True,
)


def api(method, path, body=None, token=None, timeout=20):
    headers = {}
    if body is not None:
        headers['Content-Type'] = 'application/json'
    if token:
        headers['Authorization'] = 'Bearer ' + token
    req = urllib.request.Request(hub_base + path, method=method,
        data=json.dumps(body).encode() if body is not None else None, headers=headers)
    try:
        with urllib.request.urlopen(req, timeout=timeout) as r:
            raw = r.read()
            try:
                return r.status, json.loads(raw)
            except Exception:
                return r.status, raw
    except urllib.error.HTTPError as e:
        raw = e.read()
        try:
            return e.code, json.loads(raw)
        except Exception:
            return e.code, raw


try:
    up = False
    for _ in range(80):
        try:
            urllib.request.urlopen(hub_base + '/health', timeout=1)
            up = True
            break
        except Exception:
            time.sleep(0.1)
    check('测试环境：Hub / mock ASR / mock AI 已启动', up)

    # ================= Hub 层 =================
    st, html = api('GET', '/')
    check('Hub 静态托管：GET / 返回 index.html', st == 200 and b'<html' in (html if isinstance(html, bytes) else b''), st)
    st, j = api('GET', '/api/asr/status')
    check('ASR 状态：已配置时 available=true', st == 200 and j.get('ok') and j.get('available'), j)

    st, j = api('POST', '/api/auth/setup', {'username': 'parent', 'name': '家长', 'password': 'secret123'}, token=None)
    check('初始化管理员成功', st == 200 and j.get('token'), st)
    sess = j.get('token', '')

    st, j = api('POST', '/api/asr', {
        'audio': base64.b64encode(b'fake-audio-bytes').decode(),
        'mime': 'audio/webm', 'language': 'en-US', 'filename': 'u.webm',
    }, token=sess)
    check('ASR 代理：转发音频并返回文字', st == 200 and 'latte' in j.get('text', ''), (st, j))
    check('ASR 代理：mock 服务收到 multipart 请求', len(asr_calls) >= 1 and 'multipart/form-data' in asr_calls[-1]['ctype'], asr_calls[-1:])

    st, j = api('POST', '/api/asr', {'audio': base64.b64encode(b'x').decode()}, token=None)
    check('ASR 代理：未登录返回 401', st == 401, st)

    # ================= 浏览器端 =================
    with sync_playwright() as p:
        browser = p.chromium.launch(executable_path=CHROMIUM, headless=True, args=['--no-sandbox'])
        ctx = browser.new_context(viewport={'width': 390, 'height': 844})
        pg = ctx.new_page()
        pg.on('pageerror', lambda e: errs.append(str(e)))
        pg.on('console', lambda m: errs.append(m.text) if m.type == 'error' and 'Failed to load resource' not in m.text else None)
        pg.on('dialog', lambda d: d.accept())

        # 本机模式：不配 hub（localhost 不自动探测），页面由 Hub 静态托管，直接进应用
        pg.goto(hub_base + '/index.html', wait_until='load')
        pg.wait_for_selector('.bottom-nav', timeout=10000)
        pg.wait_for_timeout(400)

        check('首页有「口语对话」快捷入口', pg.locator('.quick-card', has_text='口语对话').count() == 1)
        pg.locator('.quick-card', has_text='口语对话').click()
        pg.wait_for_selector('.conversation-view', timeout=5000)
        pg.wait_for_timeout(400)

        check('对话页：默认本地模式', pg.locator('.conv-mode-switch button.active').inner_text().strip() == '本地模式')
        check('对话页：开场机器人消息非空', pg.locator('.conv-msg.bot').count() >= 1 and len(pg.locator('.conv-msg-text').first.inner_text()) > 5)
        check('对话页：场景列表可见（>=8）', pg.locator('.conv-scenarios .conv-scenario').count() >= 8)
        check('对话页 390px 无横向溢出', pg.evaluate('document.documentElement.scrollWidth <= window.innerWidth + 1'))

        # 本地模式：点参考表达推进对话
        before = pg.locator('.conv-msg').count()
        if pg.locator('.conv-hints button').count() > 0:
            pg.locator('.conv-hints button').first.click()
        else:
            pg.fill('.conv-input', 'I would like a coffee')
        pg.locator('.conv-send').click()
        pg.wait_for_timeout(400)
        after = pg.locator('.conv-msg').count()
        check('本地模式：发送后机器人继续对话', after >= before + 2, (before, after))

        # 切换场景（本地模式场景列表默认展开）
        if pg.locator('.conv-scenario', has_text='问路指路').count() == 0:
            pg.locator('.conv-config-btn').click()
            pg.wait_for_timeout(200)
        pg.locator('.conv-scenario', has_text='问路指路').click()
        pg.wait_for_timeout(300)
        opening = pg.locator('.conv-msg-text').first.inner_text().lower()
        check('切换场景后开场白更新', 'lost' in opening or 'help' in opening, opening[:60])

        # AI 模式：注入 mock 配置 → 切模式 → 发送 → 验证流式与点评拆分
        pg.evaluate("""(base) => {
            const acc = JSON.parse(localStorage.getItem('cihai_vocab_accounts_v1'));
            const id = acc.activeId;
            const k = 'cihai_vocab_state_u1_' + id;
            const st = JSON.parse(localStorage.getItem(k) || '{}');
            st.settings = st.settings || {};
            st.settings.ai = { provider:'openai', endpoint:base, apiKey:'test-key', model:'doubao-test',
                style:'root', temperature:0.6, timeoutSec:30, systemPrompt:'', aiQuiz:false };
            localStorage.setItem(k, JSON.stringify(st));
        }""", ai_base)
        pg.reload(wait_until='load')
        pg.wait_for_selector('.bottom-nav', timeout=10000)
        pg.locator('.quick-card', has_text='口语对话').click()
        pg.wait_for_selector('.conversation-view', timeout=5000)
        pg.locator('.conv-mode-switch button', has_text='AI 模式').click()
        pg.wait_for_timeout(300)
        check('AI 模式：显示配置好的模型', pg.locator('.conv-ai-state').inner_text().strip() == 'doubao-test', pg.locator('.conv-ai-state').inner_text())
        pg.fill('.conv-input', 'I want coffee')
        pg.locator('.conv-send').click()
        pg.wait_for_timeout(1500)
        texts = pg.locator('.conv-msg-text').all_inner_texts()
        joined = ' '.join(texts)
        check('AI 模式：收到流式英文回复', 'latte' in joined, joined[-120:])
        check('AI 模式：中文点评单独展示', pg.locator('.conv-msg-correction').count() >= 1 and 'Here you are' in pg.locator('.conv-msg-correction').first.inner_text())

        real_errs = [e for e in errs if 'Failed to load resource' not in e]
        check('无 JS 运行时错误', len(real_errs) == 0, real_errs[:3])

        browser.close()
finally:
    try:
        hub_proc.terminate()
        hub_proc.wait(timeout=5)
    except Exception:
        try:
            hub_proc.kill()
        except Exception:
            pass
    try:
        asr_httpd.shutdown()
        ai_httpd.shutdown()
    except Exception:
        pass

print('失败项:', fails)
sys.exit(1 if fails else 0)
