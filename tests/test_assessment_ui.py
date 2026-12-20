"""档位3 可选音素级评测：前端浏览器闭环（探测 → 录音 → 双轨卡片 → 降级）。

覆盖三条真实浏览器链路：
  A. Hub 配置了 --assess-url 且评测服务可用 → 跟读后出现「音素级评测」卡片（与本地流畅度分并存）
  B. Hub 未配置 --assess-url             → 只有本地流畅度分，完全不出现评测卡片（默认体验不变）
  C. Hub 配置了但评测服务报错(500)       → 静默降级：不出现评测卡片、无 JS 错误

评测服务用 mock（不下载真实模型），验证的是前端协议与降级行为；
真实引擎字段由 tests/test_assessment.py + 引擎级验证脚本覆盖。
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


td = Path(tempfile.mkdtemp(prefix='assessment-ui-test-'))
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
ok_assess_port = free_port()
fail_assess_port = free_port()
hub_a_port = free_port()
hub_b_port = free_port()
hub_c_port = free_port()

hub_a_base = f'http://127.0.0.1:{hub_a_port}'
hub_b_base = f'http://127.0.0.1:{hub_b_port}'
hub_c_base = f'http://127.0.0.1:{hub_c_port}'

# ---------------- mock 评测服务 ----------------
ASSESS_RESULT = {
    'ok': True,
    'score': 82,
    'accuracy': 78,
    'fluency': 85,
    'prosodic': 80,
    'reliable': True,
    'reasons': [],
    'phonemeErrorRate': 0.12,
    'wordsWithErrors': [
        {'word': 'hello', 'expected': 'həˈloʊ', 'actual': 'həˈləʊ', 'position': 0, 'confidence': 0.91},
    ],
    'transcript': 'hello world',
    'feedback': 'good',
    'language': 'en',
}
assess_calls = []
# 评测服务响应模式：ok=正常；unreliable=录音不可靠但仍带错词（对应真实引擎"读成别的词"场景）
ASSESS_STATE = {'mode': 'ok'}
ASSESS_UNRELIABLE = {
    'ok': True,
    'score': 23,
    'accuracy': 20,
    'fluency': 25,
    'prosodic': 22,
    'reliable': False,
    'reasons': ['录音与目标单词/句子不匹配，可能读成了别的词'],
    'phonemeErrorRate': None,
    'wordsWithErrors': [
        {'word': 'the', 'expected': 'ðə', 'heard': 'də', 'position': 0, 'confidence': 0.47,
         'phones': [{'expected': 'ð', 'heard': 'd', 'confidence': 0.81}]},
    ],
    'transcript': None,
    'feedback': '读成了别的词',
    'language': 'en',
}


class AssessOK(http.server.BaseHTTPRequestHandler):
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
        try:
            body = json.loads(raw.decode('utf-8'))
        except Exception:
            body = {}
        assess_calls.append({
            'path': self.path,
            'text': body.get('text'),
            'audio_len': len(str(body.get('audio') or '')),
            'has_auth': bool(self.headers.get('Authorization')),
        })
        payload = json.dumps(
            ASSESS_UNRELIABLE if ASSESS_STATE['mode'] == 'unreliable' else ASSESS_RESULT,
            ensure_ascii=False).encode('utf-8')
        self.send_response(200)
        self.send_header('Content-Type', 'application/json')
        self.send_header('Content-Length', str(len(payload)))
        self._cors()
        self.end_headers()
        self.wfile.write(payload)

    def log_message(self, *a):
        pass


class AssessFail(AssessOK):
    def do_POST(self):
        payload = json.dumps({'ok': False, 'message': 'mock 评测失败'}).encode('utf-8')
        self.send_response(500)
        self.send_header('Content-Type', 'application/json')
        self.send_header('Content-Length', str(len(payload)))
        self._cors()
        self.end_headers()
        self.wfile.write(payload)


ok_httpd = http.server.ThreadingHTTPServer(('127.0.0.1', ok_assess_port), AssessOK)
threading.Thread(target=ok_httpd.serve_forever, daemon=True).start()
fail_httpd = http.server.ThreadingHTTPServer(('127.0.0.1', fail_assess_port), AssessFail)
threading.Thread(target=fail_httpd.serve_forever, daemon=True).start()


def start_hub(port, data_name, assess_url=None):
    env = dict(os.environ)
    env['VOCAB_HUB_TOKEN'] = 'assess-ui-hub-token'
    args = [sys.executable, str(HUB), '--dir', str(web), '--config', str(cfg),
            '--fetch-script', str(FETCH), '--host', '127.0.0.1', '--port', str(port),
            '--data-dir', str(td / data_name)]
    if assess_url:
        args += ['--assess-url', assess_url]
    return subprocess.Popen(args, env=env, stdout=subprocess.PIPE, stderr=subprocess.PIPE, text=True)


hub_a = start_hub(hub_a_port, 'hub-a', f'http://127.0.0.1:{ok_assess_port}')
hub_b = start_hub(hub_b_port, 'hub-b')                       # 未配置评测
hub_c = start_hub(hub_c_port, 'hub-c', f'http://127.0.0.1:{fail_assess_port}')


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


try:
    check('测试环境：静态页面已启动', wait_up(f'http://127.0.0.1:{web_port}', 5) or
          (urllib.request.urlopen(f'http://127.0.0.1:{web_port}/index.html', timeout=5).status == 200))
    check('测试环境：Hub A（带评测）已启动', wait_up(hub_a_base))
    check('测试环境：Hub B（不带评测）已启动', wait_up(hub_b_base))
    check('测试环境：Hub C（评测报错）已启动', wait_up(hub_c_base))

    st_a = read_json(hub_a_base, '/api/assess/status')
    st_b = read_json(hub_b_base, '/api/assess/status')
    st_c = read_json(hub_c_base, '/api/assess/status')
    check('Hub A 探测到评测可用', st_a.get('available') is True, st_a)
    check('Hub B 未配置评测 → available=false', st_b.get('available') is False, st_b)
    check('Hub C 已配置评测 → available=true', st_c.get('available') is True, st_c)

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

        def bootstrap_admin(pg, hub_base, user='teacher', pw='assess-pass-1'):
            """打开带 ?hub= 的页面；首次创建管理员，已有账号则直接登录，进入应用。"""
            url = f'http://127.0.0.1:{web_port}/index.html?hub={hub_base}'
            pg.goto(url, wait_until='load')
            pg.wait_for_selector('.lan-login-card', timeout=15000)
            pg.wait_for_timeout(700)
            if pg.locator('#lan-name').count():
                pg.fill('#lan-username', user)
                pg.fill('#lan-name', '老师')
                pg.fill('#lan-password', pw)
                pg.fill('#lan-confirm', pw)
            else:
                pg.fill('#lan-username', user)
                pg.fill('#lan-password', pw)
            pg.locator('.lan-submit').click()
            pg.wait_for_selector('.bottom-nav', timeout=20000)
            pg.wait_for_timeout(600)

        def open_speak(pg):
            """首页 → 口语跟读 → 进入跟读面板。"""
            pg.locator('.nav-item').nth(0).click()
            pg.wait_for_timeout(500)
            pg.locator('.quick-card', has_text='口语跟读').click()
            pg.wait_for_timeout(1200)

        def record_once(pg):
            """点录音 → 等 1.2s → 停止 → 等分析/评测完成。"""
            pg.locator('.record-btn').click()
            pg.wait_for_timeout(1200)
            pg.locator('.record-btn').click()
            pg.wait_for_timeout(2500)

        # ================= A. 评测可用 → 双轨卡片 =================
        ctx_a = browser.new_context(viewport={'width': 560, 'height': 1000})
        pg_a = new_page(ctx_a)
        bootstrap_admin(pg_a, hub_a_base)
        open_speak(pg_a)
        record_once(pg_a)

        has_pron_a = pg_a.locator('.pron-card').count() > 0
        check('A：探测到评测服务后出现「音素级评测」卡片', has_pron_a)
        if has_pron_a:
            txt = pg_a.locator('.pron-card').inner_text().replace('\n', ' ')
            check('A：评测卡片含总分与准确度', '82' in txt and ('78' in txt or '准确' in txt), txt[:120])
            check('A：评测卡片含音素错误条目', pg_a.locator('.pron-error-row').count() >= 1, txt[:160])
            check('A：评测卡片与本地流畅度分并存（双轨）',
                  pg_a.locator('.analysis-card').count() >= 1 and pg_a.locator('.pron-card').count() == 1,
                  'analysis=%d pron=%d' % (pg_a.locator('.analysis-card').count(), pg_a.locator('.pron-card').count()))
        check('A：评测请求已到达评测服务（路径/参考文本正确）',
              len(assess_calls) >= 1 and assess_calls[0].get('path', '').endswith('/assess')
              and bool(assess_calls[0].get('text')),
              assess_calls[:1])
        check('A：评测请求带 base64 音频', len(assess_calls) >= 1 and assess_calls[0].get('audio_len', 0) > 100,
              assess_calls[:1])
        # Hub 只有在会话鉴权通过后才会转发，因此「能拿到评测结果」即证明前端携带了有效令牌
        # （未带令牌的 POST /api/assess 由 Hub 直接 401 拦截，见 test_assessment.py）
        check('A：Hub 鉴权通过后才转发（间接证明前端带会话令牌）',
              len(assess_calls) >= 1 and pg_a.locator('.pron-card').count() == 1)
        errs_a = list(errs)
        ctx_a.close()

        # ================= D. 评测"不可靠"（读成别的词）→ 仍须提示错词 =================
        errs.clear()
        ASSESS_STATE['mode'] = 'unreliable'
        ctx_d = browser.new_context(viewport={'width': 560, 'height': 1000})
        pg_d = new_page(ctx_d)
        bootstrap_admin(pg_d, hub_a_base, user='teacher')
        open_speak(pg_d)
        record_once(pg_d)
        check('D：不可靠结果仍出现评测卡片', pg_d.locator('.pron-card').count() == 1)
        check('D：不可靠时不显示分数', pg_d.locator('.pron-score').count() == 0)
        check('D：不可靠时给出中文原因提示', pg_d.locator('.pron-reason').count() == 1
              and '不匹配' in pg_d.locator('.pron-reason').inner_text(),
              pg_d.locator('.pron-reason').inner_text() if pg_d.locator('.pron-reason').count() else '')
        check('D：不可靠时仍展示错词信息（识别结果不因分数不可靠而丢失）',
              pg_d.locator('.pron-error-row').count() >= 1,
              pg_d.locator('.pron-card').inner_text()[:120] if pg_d.locator('.pron-card').count() else '')
        check('D：逐音素错读明细可见',
              pg_d.locator('.pron-hint').count() >= 1
              and 'ð' in pg_d.locator('.pron-hint').first.inner_text(),
              pg_d.locator('.pron-hint').first.inner_text() if pg_d.locator('.pron-hint').count() else '')
        check('D：不可靠场景无 JS 错误', len(errs) == 0, errs[:3])
        ctx_d.close()
        ASSESS_STATE['mode'] = 'ok'

        # ================= B. 未配置评测 → 保持原样 =================
        errs.clear()
        ctx_b = browser.new_context(viewport={'width': 560, 'height': 1000})
        pg_b = new_page(ctx_b)
        bootstrap_admin(pg_b, hub_b_base)
        open_speak(pg_b)
        record_once(pg_b)
        check('B：未配置评测时不出现评测卡片（默认体验不变）', pg_b.locator('.pron-card').count() == 0)
        check('B：未配置评测时不出现「不可靠」提示', pg_b.locator('.pron-unreliable').count() == 0)
        check('B：本地流畅度分仍可用（未被评测轨道影响）', pg_b.locator('.analysis-card').count() >= 1)
        check('B：未配置评测时无 JS 错误', len(errs) == 0, errs[:3])
        ctx_b.close()

        # ================= C. 评测服务报错 → 静默降级 =================
        errs.clear()
        ctx_c = browser.new_context(viewport={'width': 560, 'height': 1000})
        pg_c = new_page(ctx_c)
        bootstrap_admin(pg_c, hub_c_base)
        open_speak(pg_c)
        record_once(pg_c)
        check('C：评测服务报错时不显示评测分数卡片', pg_c.locator('.pron-card').count() == 0)
        check('C：评测失败不影响本地流畅度分', pg_c.locator('.analysis-card').count() >= 1)
        check('C：评测失败时无 JS 错误（静默降级）', len(errs) == 0, errs[:3])
        ctx_c.close()

        browser.close()

    print('JS 错误:', errs_a if errs_a else [])
    print('失败项:', fails)
    sys.exit(1 if fails else 0)
finally:
    for proc in (hub_a, hub_b, hub_c):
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
