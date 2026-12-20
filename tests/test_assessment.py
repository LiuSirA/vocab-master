"""档位3可选音素级评测：Hub 代理层 + 评测服务归一化层测试。
不下载真实模型：用 mock /assess 服务验证协议、鉴权、降级；
评测服务的 normalize_assessment 是纯函数，直接导入验证。"""
import base64
import http.server
import importlib.util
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

HERE = Path(__file__).resolve().parent
ROOT = HERE.parent
HUB = ROOT / 'tools' / 'vocab_hub.py'
FETCH = ROOT / 'tools' / 'fetch_feeds.py'
SERVICE_PY = ROOT / 'tools' / 'pronunciation_service.py'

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


# ---------- 1) 评测服务归一化（纯函数，不依赖 openpronounce） ----------
spec = importlib.util.spec_from_file_location('pron_service', SERVICE_PY)
pmod = importlib.util.module_from_spec(spec)
try:
    spec.loader.exec_module(pmod)
    norm = pmod.normalize_assessment

    r = norm({
        'score': 82.4,
        'scores': {'total': 82.4, 'accuracy': 78, 'fluency': 85, 'prosodic': 80},
        'reliable': True, 'reasons': [], 'transcribe': 'the', 'feedback': 'good', 'language': 'en',
        'differences': {'phoneme_error_rate': 0.12, 'word_error_rate': 0,
                        'errors': [{'word': 'the', 'expected': 'ðə', 'actual': 'də', 'confidence': 0.9}]},
    })
    check('归一化：总分/维度/音素错误映射正确',
          r['score'] == 82 and r['accuracy'] == 78 and r['phonemeErrorRate'] == 0.12
          and r['wordsWithErrors'][0]['word'] == 'the', r)
    check('归一化：无 scores 时回退到 score',
          norm({'score': 70, 'reliable': True})['score'] == 70)
    check('归一化：reliable=false 原样透传',
          norm({'score': 60, 'reliable': False, 'reasons': ['recording too short']})['reliable'] is False)
    check('归一化：非法值收敛为 None',
          pmod._clamp_score('nan') is None and pmod._clamp_score(150) is None and norm(None) is None)

    # 真实引擎结构（OpenPronounce 1.1.0）：错误信息在 differences.words[]，
    # 而非 differences.errors（后者在该版本恒为空数组）
    r_real = norm({
        'score': 23, 'scores': {'total': 23, 'accuracy': 20, 'fluency': 25, 'prosodic': 22},
        'reliable': False, 'reasons': ['the recording does not match the sentence'],
        'language': 'en',
        'differences': {
            'phoneme_error_rate': None, 'word_error_rate': None,
            'errors': [], 'words_with_errors': [],
            'words': [
                {'position': 0, 'word': 'yellow', 'expected': ['j', 'ɛ', 'l', 'oʊ'],
                 'actual': ['s', 'ə', 'l', 'ɑ'], 'confidence': 0.467, 'mispronounced': True,
                 'phones': [{'expected': 'j', 'heard': 's', 'confidence': 0.811},
                            {'expected': 'ɛ', 'heard': 'ə', 'confidence': 0.708},
                            {'expected': 'l', 'heard': 'l', 'confidence': 0.5},
                            {'expected': 'oʊ', 'heard': 'ɑ', 'confidence': 0.629}]},
                {'position': 1, 'word': 'world', 'expected': ['w', 'ɚ', 'l', 'd'],
                 'actual': ['w', 'ɚ', 'l', 'd'], 'confidence': 0.4, 'mispronounced': False,
                 'phones': [{'expected': 'w', 'heard': 'w', 'confidence': 0.9}]},
            ],
        },
    })
    check('归一化（真实结构）：从 differences.words 提取错读词',
          len(r_real['wordsWithErrors']) == 1 and r_real['wordsWithErrors'][0]['word'] == 'yellow',
          r_real['wordsWithErrors'])
    check('归一化（真实结构）：标准/实际音素串拼接正确',
          r_real['wordsWithErrors'][0]['expected'] == 'j ɛ l oʊ'
          and r_real['wordsWithErrors'][0]['heard'] == 's ə l ɑ',
          r_real['wordsWithErrors'][0])
    check('归一化（真实结构）：逐音素错读明细只含 expected!=heard',
          [p['expected'] for p in r_real['wordsWithErrors'][0]['phones']] == ['j', 'ɛ', 'oʊ'],
          r_real['wordsWithErrors'][0]['phones'])
    check('归一化（真实结构）：读对的词不进入错词列表', 'world' not in [w['word'] for w in r_real['wordsWithErrors']])
    check('归一化（真实结构）：引擎英文原因转为中文提示',
          r_real['reasons'] == ['录音与目标单词/句子不匹配，可能读成了别的词'], r_real['reasons'])
except Exception as e:
    check('评测服务模块可导入且归一化可用', False, repr(e))


# ---------- 2) mock 评测服务 ----------
assess_port = free_port()
assess_base = 'http://127.0.0.1:' + str(assess_port)
assess_calls = []


class AssessHandler(http.server.BaseHTTPRequestHandler):
    def log_message(self, *a):
        pass

    def do_GET(self):
        if self.path == '/health':
            out = json.dumps({'ok': True, 'service': 'vocab-pronunciation'}).encode()
            self.send_response(200)
        else:
            out = json.dumps({'ok': False}).encode()
            self.send_response(404)
        self.send_header('Content-Type', 'application/json')
        self.send_header('Content-Length', str(len(out)))
        self.end_headers()
        self.wfile.write(out)

    def do_POST(self):
        length = int(self.headers.get('Content-Length', 0))
        body = self.rfile.read(length)
        data = json.loads(body)
        assess_calls.append({'path': self.path, 'text': data.get('text'),
                             'audio_len': len(data.get('audio', '')), 'ctype': self.headers.get('Content-Type', '')})
        out = json.dumps({
            'ok': True, 'score': 88, 'accuracy': 90, 'fluency': 86, 'prosodic': 87,
            'reliable': True, 'reasons': [], 'language': 'en',
            'phonemeErrorRate': 0.05, 'wordErrorRate': 0,
            'wordsWithErrors': [], 'transcript': data.get('text'), 'feedback': 'Good pronunciation',
        }, ensure_ascii=False).encode()
        self.send_response(200)
        self.send_header('Content-Type', 'application/json')
        self.send_header('Content-Length', str(len(out)))
        self.end_headers()
        self.wfile.write(out)


assess_httpd = http.server.ThreadingHTTPServer(('127.0.0.1', assess_port), AssessHandler)
threading.Thread(target=assess_httpd.serve_forever, daemon=True).start()


# ---------- 3) 两个 Hub：配置了评测 / 未配置 ----------
td = Path(tempfile.mkdtemp(prefix='assessment-test-'))
web, tools, data = td / 'web', td / 'tools', td / 'data'
web.mkdir(); tools.mkdir(); data.mkdir()
cfg = tools / 'feeds.json'
cfg.write_text(json.dumps({'vocabDir': str(web), 'outputs': []}, ensure_ascii=False), encoding='utf-8')


def start_hub(with_assess):
    port = free_port()
    base = 'http://127.0.0.1:' + str(port)
    env = dict(os.environ)
    env['VOCAB_HUB_TOKEN'] = 'assess-test-token'
    args = [sys.executable, str(HUB), '--dir', str(web), '--config', str(cfg),
            '--fetch-script', str(FETCH), '--host', '127.0.0.1', '--port', str(port),
            '--data-dir', str(data / ('on' if with_assess else 'off'))]
    if with_assess:
        args += ['--assess-url', assess_base]
    proc = subprocess.Popen(args, env=env, stdout=subprocess.PIPE, stderr=subprocess.PIPE, text=True)
    for _ in range(80):
        try:
            urllib.request.urlopen(base + '/health', timeout=1)
            break
        except Exception:
            time.sleep(0.1)
    return base, proc


def api(base, method, path, body=None, token=None, timeout=20):
    headers = {}
    if body is not None:
        headers['Content-Type'] = 'application/json'
    if token:
        headers['Authorization'] = 'Bearer ' + token
    req = urllib.request.Request(base + path, method=method,
                                 data=json.dumps(body).encode() if body is not None else None, headers=headers)
    try:
        with urllib.request.urlopen(req, timeout=timeout) as r:
            return r.status, json.loads(r.read())
    except urllib.error.HTTPError as e:
        return e.code, json.loads(e.read())


on_base, on_proc = start_hub(True)
off_base, off_proc = start_hub(False)

try:
    # 状态探测
    st, j = api(on_base, 'GET', '/api/assess/status')
    check('未登录也能探测评测状态：已配置 available=true', st == 200 and j.get('available') is True, j)
    st, j = api(off_base, 'GET', '/api/assess/status')
    check('未配置评测服务：available=false（前端降级）', st == 200 and j.get('available') is False, j)

    # 初始化会话
    st, j = api(on_base, 'POST', '/api/auth/setup',
                {'username': 'parent', 'name': '家长', 'password': 'secret123'}, token=None)
    sess_on = j.get('token', '')
    check('已配置 Hub：初始化管理员成功', st == 200 and bool(sess_on), st)
    st, j = api(off_base, 'POST', '/api/auth/setup',
                {'username': 'parent', 'name': '家长', 'password': 'secret123'}, token=None)
    sess_off = j.get('token', '')
    check('未配置 Hub：初始化管理员成功', st == 200 and bool(sess_off), st)

    audio_b64 = base64.b64encode(b'fake-webm-bytes').decode()
    payload = {'audio': audio_b64, 'text': 'the', 'mime': 'audio/webm', 'language': 'en'}

    # 未登录被拒
    st, j = api(on_base, 'POST', '/api/assess', payload, token=None)
    check('评测代理：未登录返回 401', st == 401, (st, j))

    # 未配置时降级 503（即使登录）
    st, j = api(off_base, 'POST', '/api/assess', payload, token=sess_off)
    check('未配置评测：POST 返回 503 assess_not_configured（前端降级）',
          st == 503 and j.get('error') == 'assess_not_configured', (st, j))

    # 正常代理
    st, j = api(on_base, 'POST', '/api/assess', payload, token=sess_on)
    check('评测代理：转发音频+文本并返回归一化结果',
          st == 200 and j.get('score') == 88 and j.get('accuracy') == 90, (st, j))
    check('评测代理：透传文本给评测服务',
          any(c.get('text') == 'the' for c in assess_calls), assess_calls)

    # 缺少参考文本
    st, j = api(on_base, 'POST', '/api/assess', {'audio': audio_b64}, token=sess_on)
    check('评测代理：缺少参考文本返回 400', st == 400, (st, j))

finally:
    for proc in (on_proc, off_proc):
        try:
            proc.terminate(); proc.wait(timeout=5)
        except Exception:
            try: proc.kill()
            except Exception: pass
    assess_httpd.shutdown()
    shutil.rmtree(td, ignore_errors=True)

print('\n=== assessment test:', 'ALL PASS' if not fails else f'{len(fails)} FAILED: {fails}')
sys.exit(1 if fails else 0)
