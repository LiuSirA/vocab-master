#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""词海 · NAS 本地服务（受保护的 HTTP API，仅用 Python 3 标准库）

用途：让 WorkBuddy 定时任务/自动化或 MCP 适配器在拿不到 NAS 文件系统时，
通过一个带令牌的 HTTPS 接口触发抓取、读取本次新增条目与板块统计；
抓取与写入始终发生在 NAS 本地（news.json / science.json 落在词海 Web 目录）。

接口（除 /health 外均需请求头 Authorization: Bearer <令牌>）：
  GET  /health                         存活检查（无需令牌，不含路径/统计）
  GET  /api/v1/status                  词海目录、各板块文章数/来源/更新时间、上次抓取结果
  POST /api/v1/refresh                 运行 fetch_feeds.py 抓取并合并写入词海，返回本次新增报告
                                       可选 JSON 请求体 {"timeout": 12}（单源超时 5~30 秒）
  GET  /api/v1/latest                  最近一次新增报告（newCount / new / groups）
  GET  /api/v1/articles?section=news&limit=10
                                       某板块最近文章元数据（不含正文），section=news|science

用法：
  python3 vocab_hub.py --dir /volume1/web/vocab --config /volume1/vocab-tools/feeds.planb.json --port 8787
  # 令牌：环境变量 VOCAB_HUB_TOKEN 优先；否则读 --token-file（默认 ~/.vocab_hub_token），不存在时自动生成
  # 默认只监听 127.0.0.1；要让局域网访问加 --host 0.0.0.0，要让 WorkBuddy 云端/手机访问需经
  # Cloudflare Tunnel / Tailscale Funnel / 反向代理等 HTTPS 入口，不要把明文端口直接暴露公网。

安全性：
  - 所有写操作只有「触发抓取」一种，且只按配置文件写入固定词海目录，不接受客户端传入路径；
  - 令牌比较使用 hmac.compare_digest；请求体上限 4KB；同一时间只允许一个抓取任务（并发返回 409）；
  - 响应带 Cache-Control: no-store、X-Content-Type-Options: nosniff；不返回配置文件里的 headers/凭据；
  - 日志只记录方法/路径/状态码/耗时，不记录令牌。
"""
import argparse
import base64
import datetime
import hmac
import json
import os
import re
import secrets
import signal
import subprocess
import sys
import threading
import time
import urllib.error
import urllib.request
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from urllib.parse import parse_qs, urlparse

_THIS_DIR = os.path.dirname(os.path.abspath(__file__))
if _THIS_DIR not in sys.path:
    sys.path.insert(0, _THIS_DIR)
from vocab_auth import AccountStore, AuthError

SERVICE = 'vocab-hub'
VERSION = '1.1'
HERE = os.path.dirname(os.path.abspath(__file__))
MAX_BODY = 4096
AUTH_MAX_BODY = 8192
STATE_MAX_BODY = 8 * 1024 * 1024
ASR_MAX_BODY = 8 * 1024 * 1024      # /api/asr 音频上限（与状态一致）
ASR_TIMEOUT = 40                    # 转发到语音识别服务的超时秒数
ASSESS_MAX_BODY = 8 * 1024 * 1024   # /api/assess 音频上限（与状态一致）
ASSESS_TIMEOUT = 60                 # 转发到音素级评测服务的超时秒数（模型推理较慢）
DEFAULT_REFRESH_TIMEOUT = 12
SECTIONS = ('news', 'science')
AUTH_MAX_FAILS = 8       # 同一客户端 IP 在窗口内允许的令牌失败次数
AUTH_WINDOW = 60         # 失败计数窗口（秒）
AUTH_LOCKOUT = 60        # 超限后锁定（秒）；期间即使携带正确令牌也返回 429


def utc_now():
    return datetime.datetime.now(datetime.timezone.utc).strftime('%Y-%m-%dT%H:%M:%SZ')


def load_json(path, default=None):
    try:
        with open(path, 'r', encoding='utf-8') as f:
            return json.load(f)
    except Exception:
        return default


def log(msg):
    print(f'[hub] {msg}', file=sys.stderr, flush=True)


def resolve_token(token_file, env=os.environ):
    """返回 (token, 来源描述, 是否新生成)。优先环境变量，其次令牌文件（不存在则生成 0600 文件）。"""
    env_tok = (env.get('VOCAB_HUB_TOKEN') or '').strip()
    if env_tok:
        return env_tok, '环境变量 VOCAB_HUB_TOKEN', False
    path = os.path.abspath(os.path.expanduser(token_file))
    if os.path.exists(path):
        try:
            with open(path, 'r', encoding='utf-8') as f:
                tok = f.read().strip()
            if tok:
                return tok, path, False
        except OSError:
            pass
    tok = secrets.token_urlsafe(32)
    parent = os.path.dirname(path)
    if parent:
        os.makedirs(parent, exist_ok=True)
    fd = os.open(path, os.O_WRONLY | os.O_CREAT | os.O_TRUNC, 0o600)
    with os.fdopen(fd, 'w', encoding='utf-8') as f:
        f.write(tok + '\n')
    try:
        os.chmod(path, 0o600)
    except OSError:
        pass
    return tok, path, True


def resolve_report_path(config_path, cfg):
    """按 fetch_feeds.py 的规则解析 report 路径：配置里的相对路径相对配置文件目录。"""
    base = os.path.dirname(os.path.abspath(config_path))
    raw = cfg.get('report') if isinstance(cfg, dict) else ''
    if raw:
        raw = os.path.expanduser(str(raw))
        return raw if os.path.isabs(raw) else os.path.normpath(os.path.join(base, raw))
    return os.path.join(base, 'new-items.json')


class Hub(object):
    """持有词海目录、抓取配置与刷新锁，供 HTTP 处理器调用。"""

    def __init__(self, vocab_dir, config, fetch_script, report_path, token,
                 job_timeout=240, refresh_timeout=DEFAULT_REFRESH_TIMEOUT,
                 token_source='env', token_file='', auth_max_fails=AUTH_MAX_FAILS,
                 data_dir='~/.vocab_hub', asr_url='', assess_url=''):
        self.asr_url = self._normalize_asr_url(asr_url)
        self.assess_url = self._normalize_assess_url(assess_url)
        self.vocab_dir = os.path.abspath(vocab_dir)
        self.config = os.path.abspath(config)
        self.fetch_script = os.path.abspath(fetch_script)
        self.report_path = os.path.abspath(report_path)
        self.token = token
        self.token_source = 'file' if token_source == 'file' else 'env'
        self.token_file = os.path.abspath(token_file) if token_file else ''
        self.job_timeout = int(job_timeout)
        self.refresh_timeout = int(refresh_timeout)
        self._lock = threading.Lock()
        self._refreshing = False
        self.auth_max_fails = max(1, int(auth_max_fails))
        self.auth_window = AUTH_WINDOW
        self.auth_lockout = AUTH_LOCKOUT
        self._auth_lock = threading.Lock()
        self._auth_fails = {}
        # 局域网账户（密码哈希/会话/学习状态），独立于上面的抓取访问令牌
        self.data_dir = os.path.abspath(os.path.expanduser(data_dir))
        self.accounts = AccountStore(self.data_dir)

    @staticmethod
    def _normalize_asr_url(raw):
        """把 ASR 基址归一为 Speaches 的 transcriptions 端点；空值表示未启用。
        支持传 http://host:8000 或 http://host:8000/v1 或完整 /v1/audio/transcriptions。"""
        s = str(raw or '').strip()
        if not s:
            return ''
        s = s.rstrip('/')
        if s.endswith('/audio/transcriptions'):
            return s
        if s.endswith('/v1'):
            return s + '/audio/transcriptions'
        return s + '/v1/audio/transcriptions'

    def asr_status(self):
        return {'available': bool(self.asr_url)}

    def asr_transcribe(self, audio_bytes, filename='utterance.webm', mime='audio/webm', language='en-US'):
        """把音频转发到本地语音识别服务（OpenAI 兼容 /v1/audio/transcriptions）。
        使用标准库构造 multipart/form-data；返回识别出的文本。"""
        if not self.asr_url:
            raise ValueError('未配置语音识别服务（--asr-url）')
        boundary = '----VocabAsr' + secrets.token_hex(8)
        parts = []
        def add_field(name, value):
            parts.append(
                ('--' + boundary + '\r\n'
                 'Content-Disposition: form-data; name="' + name + '"\r\n\r\n'
                 + str(value) + '\r\n').encode('utf-8')
            )
        add_field('model', 'Systran/faster-whisper-base')
        add_field('language', str(language or 'en-US').split('-')[0][:2])
        parts.append(
            ('--' + boundary + '\r\n'
             'Content-Disposition: form-data; name="file"; filename="' + str(filename or 'utterance.webm') + '"\r\n'
             'Content-Type: ' + str(mime or 'audio/webm') + '\r\n\r\n').encode('utf-8')
        )
        parts.append(audio_bytes)
        parts.append(('\r\n--' + boundary + '--\r\n').encode('utf-8'))
        body = b''.join(parts)
        req = urllib.request.Request(
            self.asr_url, data=body, method='POST',
            headers={'Content-Type': 'multipart/form-data; boundary=' + boundary},
        )
        try:
            with urllib.request.urlopen(req, timeout=ASR_TIMEOUT) as resp:
                raw = resp.read().decode('utf-8', 'replace')
        except urllib.error.HTTPError as e:
            detail = ''
            try:
                detail = e.read().decode('utf-8', 'replace')[:160]
            except Exception:
                pass
            raise RuntimeError(f'语音识别服务返回 HTTP {e.code}' + (f'：{detail}' if detail else ''))
        except Exception as e:
            raise RuntimeError('无法连接语音识别服务：' + (e.reason if hasattr(e, 'reason') else str(e)))
        # Speaches/OpenAI 兼容响应既可能是 {"text": "..."} 也可能是纯文本
        try:
            j = json.loads(raw)
            text = j.get('text') if isinstance(j, dict) else (j if isinstance(j, str) else '')
        except Exception:
            text = raw
        return str(text or '').strip()

    @staticmethod
    def _normalize_assess_url(raw):
        """把音素级评测基址归一为 /assess 端点；空值表示未启用（档位3可选）。
        支持 http://host:8791、http://host:8791/ 或完整 /assess。"""
        s = str(raw or '').strip()
        if not s:
            return ''
        s = s.rstrip('/')
        if s.endswith('/assess'):
            return s
        return s + '/assess'

    def assess_status(self):
        return {'available': bool(self.assess_url)}

    def assess_transcribe(self, audio_bytes, text, mime='audio/webm', language='en'):
        """把音频与参考文本转发到本地音素级评测服务（/assess，JSON 协议），返回归一化结果字典。"""
        if not self.assess_url:
            raise ValueError('未配置音素级评测服务（--assess-url）')
        payload = {
            'audio': base64.b64encode(audio_bytes).decode('ascii'),
            'text': str(text or ''),
            'lang': str(language or 'en')[:8],
            'mime': str(mime or 'audio/webm'),
        }
        body = json.dumps(payload).encode('utf-8')
        req = urllib.request.Request(
            self.assess_url, data=body, method='POST',
            headers={'Content-Type': 'application/json'},
        )
        try:
            with urllib.request.urlopen(req, timeout=ASSESS_TIMEOUT) as resp:
                raw = resp.read().decode('utf-8', 'replace')
        except urllib.error.HTTPError as e:
            detail = ''
            try:
                detail = e.read().decode('utf-8', 'replace')[:160]
            except Exception:
                pass
            raise RuntimeError(f'评测服务返回 HTTP {e.code}' + (f'：{detail}' if detail else ''))
        except Exception as e:
            raise RuntimeError('无法连接音素级评测服务：' + (e.reason if hasattr(e, 'reason') else str(e)))
        try:
            j = json.loads(raw)
        except Exception:
            raise RuntimeError('评测服务返回了非 JSON 响应')
        if not isinstance(j, dict) or j.get('ok') is False:
            raise RuntimeError(str(j.get('message') or '评测失败')[:160] if isinstance(j, dict) else '评测失败')
        return j

    def reload_token(self):
        """SIGHUP/轮换：令牌来自文件时重新读取；环境变量来源不热更新。"""
        if self.token_source != 'file' or not self.token_file:
            return False
        try:
            with open(self.token_file, 'r', encoding='utf-8') as f:
                tok = f.read().strip()
        except OSError:
            return False
        if not tok or tok == self.token:
            return False
        self.token = tok
        self._auth_lock.acquire()
        try:
            self._auth_fails.clear()
        finally:
            self._auth_lock.release()
        return True

    def auth_blocked(self, ip):
        """返回剩余锁定秒数（0 表示未被限速）。"""
        now = time.time()
        with self._auth_lock:
            rec = self._auth_fails.get(ip)
            if not rec:
                return 0
            if rec.get('until', 0) > now:
                return max(1, int(rec['until'] - now) + 1)
            if rec.get('until') or now - rec.get('first', 0) > self.auth_window:
                del self._auth_fails[ip]
            return 0

    def record_auth_fail(self, ip):
        """登记一次令牌失败；超过阈值后进入锁定并返回锁定秒数（未超限返回 0）。"""
        now = time.time()
        with self._auth_lock:
            if len(self._auth_fails) > 512:
                for k, v in list(self._auth_fails.items()):
                    if v.get('until', 0) <= now and now - v.get('first', 0) > self.auth_window:
                        self._auth_fails.pop(k, None)
            rec = self._auth_fails.get(ip)
            if not rec or now - rec.get('first', 0) > self.auth_window:
                rec = {'count': 0, 'first': now, 'until': 0}
            rec['count'] += 1
            if rec['count'] > self.auth_max_fails:
                rec['until'] = now + self.auth_lockout
                self._auth_fails[ip] = rec
                return self.auth_lockout
            self._auth_fails[ip] = rec
            return 0

    def record_auth_ok(self, ip):
        with self._auth_lock:
            self._auth_fails.pop(ip, None)

    # ---------- 只读 ----------
    @property
    def refreshing(self):
        return self._refreshing

    def status(self):
        sections = {}
        for sec in SECTIONS:
            data = load_json(os.path.join(self.vocab_dir, sec + '.json'))
            if not isinstance(data, dict) or not isinstance(data.get('articles'), list):
                sections[sec] = {'exists': False, 'count': 0}
                continue
            arts = data['articles']
            sources = {}
            newest = ''
            for a in arts:
                if not isinstance(a, dict):
                    continue
                name = a.get('source') or '未标注来源'
                sources[name] = sources.get(name, 0) + 1
                pub = a.get('publishedDate') or a.get('published') or ''
                if isinstance(pub, str) and pub > newest:
                    newest = pub
            stats = data.get('stats') if isinstance(data.get('stats'), dict) else {}
            sections[sec] = {
                'exists': True,
                'count': len(arts),
                'generatedAt': data.get('generatedAt'),
                'latestPublished': newest or None,
                'sources': sources,
                'feedsOk': stats.get('feedsOk'),
                'feedsFail': stats.get('feedsFail'),
            }
        rep = self.latest()
        return {
            'ok': True,
            'service': SERVICE,
            'version': VERSION,
            'time': utc_now(),
            'vocabDir': self.vocab_dir,
            'config': os.path.basename(self.config),
            'tokenReloadable': self.token_source == 'file',
            'refreshing': self.refreshing,
            'lanAccounts': self.accounts.status(),
            'sections': sections,
            'lastReport': {'generatedAt': rep.get('generatedAt'), 'newCount': rep.get('newCount', 0),
                           'degraded': bool(rep.get('degraded'))},
        }

    def latest(self):
        rep = load_json(self.report_path)
        if not isinstance(rep, dict):
            return {'version': 1, 'generatedAt': None, 'newCount': 0, 'new': [],
                    'degraded': False, 'failedFeeds': [], 'groups': []}
        new = rep.get('new') if isinstance(rep.get('new'), list) else []
        groups = rep.get('groups') if isinstance(rep.get('groups'), list) else []
        failed = rep.get('failedFeeds') if isinstance(rep.get('failedFeeds'), list) else []
        return {
            'version': rep.get('version', 1),
            'generatedAt': rep.get('generatedAt'),
            'newCount': rep.get('newCount', len(new)),
            'new': new,
            'degraded': bool(rep.get('degraded')),
            'failedFeeds': failed,
            'groups': groups,
        }

    def articles(self, section, limit):
        if section not in SECTIONS:
            raise ValueError('section 只能是 news 或 science')
        try:
            limit = int(limit)
        except (TypeError, ValueError):
            limit = 10
        limit = max(1, min(30, limit))
        data = load_json(os.path.join(self.vocab_dir, section + '.json'))
        arts = data.get('articles') if isinstance(data, dict) and isinstance(data.get('articles'), list) else []
        items = []
        for a in arts[:limit]:
            if not isinstance(a, dict):
                continue
            summary = str(a.get('summary') or '')
            if len(summary) > 500:
                summary = summary[:500].rstrip() + '…'
            items.append({
                'id': a.get('id', ''),
                'title': a.get('title', ''),
                'source': a.get('source', ''),
                'url': a.get('sourceUrl', ''),
                'published': a.get('publishedDate') or a.get('published') or '',
                'summary': summary,
                'license': a.get('license') or 'unknown',
                'partial': bool(a.get('partial')),
            })
        return {'ok': True, 'section': section, 'total': len(arts), 'items': items}

    # ---------- 写操作：触发抓取 ----------
    def refresh(self, timeout=None):
        try:
            t = int(timeout) if timeout is not None else self.refresh_timeout
        except (TypeError, ValueError):
            t = self.refresh_timeout
        t = max(5, min(30, t))
        if not self._lock.acquire(blocking=False):
            return 409, {'ok': False, 'error': 'busy', 'message': '已有抓取任务在运行，请稍后再试'}
        t0 = time.time()
        self._refreshing = True
        try:
            cmd = [
                sys.executable, self.fetch_script,
                '--config', self.config,
                '--vocab-dir', self.vocab_dir,
                '--timeout', str(t),
                '--report', self.report_path,
            ]
            try:
                r = subprocess.run(
                    cmd, cwd=os.path.dirname(self.fetch_script), capture_output=True,
                    text=True, errors='replace', timeout=self.job_timeout,
                )
            except subprocess.TimeoutExpired:
                return 504, {'ok': False, 'error': 'timeout',
                             'message': f'抓取超过 {self.job_timeout} 秒未完成，已终止'}
            out = (r.stdout or '') + (r.stderr or '')
            failed = [ln[6:].strip() for ln in out.splitlines() if ln.startswith('[fail]')]
            rep = self.latest()
            failed_feeds = rep.get('failedFeeds') or []
            degraded = r.returncode == 3 or bool(rep.get('degraded'))
            payload = {
                'ok': r.returncode == 0,
                'exitCode': r.returncode,
                'degraded': degraded,
                'elapsedMs': int((time.time() - t0) * 1000),
                'generatedAt': rep.get('generatedAt'),
                'newCount': rep.get('newCount', 0),
                'new': rep.get('new', []),
                'groups': rep.get('groups', []),
                'failed': failed,
                'failedFeeds': failed_feeds,
            }
            if r.returncode == 3:
                payload['error'] = 'degraded'
                payload['message'] = '全部订阅源抓取失败，已保留原有内容未改动；请检查网络或订阅源配置'
                payload['logTail'] = out[-2000:]
                log(f'refresh degraded rc=3 new=0 failed={len(failed_feeds)} '
                    f'elapsed={payload["elapsedMs"]}ms')
                return 503, payload
            if r.returncode != 0:
                payload['error'] = 'fetch_failed'
                payload['message'] = '抓取失败，请查看 logTail 与 failed'
                payload['logTail'] = out[-2000:]
            log(f'refresh done rc={r.returncode} new={payload["newCount"]} failed={len(failed)} '
                f'elapsed={payload["elapsedMs"]}ms')
            return (200 if r.returncode == 0 else 502), payload
        except Exception as e:  # 不把堆栈泄露给客户端
            log(f'refresh internal error: {type(e).__name__}: {e}')
            return 500, {'ok': False, 'error': 'internal', 'message': '服务内部错误'}
        finally:
            self._refreshing = False
            self._lock.release()


class HubServer(ThreadingHTTPServer):
    daemon_threads = True
    allow_reuse_address = True

    def __init__(self, addr, handler, hub):
        super().__init__(addr, handler)
        self.hub = hub


class HubHandler(BaseHTTPRequestHandler):
    server_version = 'VocabHub/' + VERSION
    sys_version = ''

    # ---------- 基础设施 ----------
    def log_message(self, fmt, *args):
        # 默认访问日志只记录方法/路径/状态（不记录请求头/令牌）
        log(f'{self.address_string()} {fmt % args}')

    def _send(self, code, obj, extra_headers=None):
        body = json.dumps(obj, ensure_ascii=False).encode('utf-8')
        self.send_response(code)
        self.send_header('Content-Type', 'application/json; charset=utf-8')
        self.send_header('Content-Length', str(len(body)))
        self.send_header('Cache-Control', 'no-store')
        self.send_header('X-Content-Type-Options', 'nosniff')
        # 允许词海页面（可能由 NAS Web Station 在不同端口提供）跨源调用；
        # 认证用 Authorization: Bearer，不使用 Cookie，因此这里用 * 不会带来 CSRF。
        self.send_header('Access-Control-Allow-Origin', '*')
        for k, v in (extra_headers or {}).items():
            self.send_header(k, v)
        self.end_headers()
        try:
            self.wfile.write(body)
        except (BrokenPipeError, ConnectionResetError):
            pass

    def _serve_static(self, path):
        """提供词海单文件页面与静态 JSON（Docker 部署时 Hub 兼作 Web 服务）。
        只服务词海目录内的白名单文件，防止路径穿越；鉴权接口/api 不在白名单。"""
        vocab_dir = self.server.hub.vocab_dir
        name = path.lstrip('/') or 'index.html'
        if name in ('', 'index.html'):
            name = 'index.html'
        # 仅允许白名单：单页与抓取报告 JSON，禁止子目录与 ..
        allowed = {'index.html', 'news.json', 'science.json'}
        if name not in allowed or '/' in name or '\\' in name or '..' in name:
            return self._send(404, {'ok': False, 'error': 'not_found', 'message': '文件不存在'})
        full = os.path.join(vocab_dir, name)
        if not os.path.isfile(full):
            return self._send(404, {'ok': False, 'error': 'not_found', 'message': '文件不存在'})
        try:
            with open(full, 'rb') as f:
                data = f.read()
        except OSError:
            return self._send(404, {'ok': False, 'error': 'not_found', 'message': '文件不存在'})
        ctype = 'text/html; charset=utf-8' if name.endswith('.html') else 'application/json; charset=utf-8'
        self.send_response(200)
        self.send_header('Content-Type', ctype)
        self.send_header('Content-Length', str(len(data)))
        self.send_header('Cache-Control', 'no-store')
        self.send_header('X-Content-Type-Options', 'nosniff')
        self.send_header('Access-Control-Allow-Origin', '*')
        self.end_headers()
        try:
            self.wfile.write(data)
        except (BrokenPipeError, ConnectionResetError):
            pass

    def _bearer_token(self):
        header = self.headers.get('Authorization', '')
        prefix = 'Bearer '
        if not header.startswith(prefix):
            return ''
        return header[len(prefix):].strip()

    def _authorized(self):
        given = self._bearer_token()
        if not given:
            return False
        return hmac.compare_digest(given.encode('utf-8'), self.server.hub.token.encode('utf-8'))

    def _require_auth(self):
        """原有 /api/v1/* 接口：使用服务访问令牌（静态 Bearer token）。"""
        hub = self.server.hub
        ip = (self.client_address[0] if self.client_address else 'unknown')
        wait = hub.auth_blocked(ip)
        if wait:
            self._send(429, {'ok': False, 'error': 'too_many_attempts',
                             'message': f'令牌验证失败次数过多，请 {wait} 秒后再试', 'retryAfter': wait},
                       {'Retry-After': str(wait), 'WWW-Authenticate': 'Bearer'})
            return False
        if self._authorized():
            hub.record_auth_ok(ip)
            return True
        locked = hub.record_auth_fail(ip)
        if locked:
            self._send(429, {'ok': False, 'error': 'too_many_attempts',
                             'message': f'令牌验证失败次数过多，请 {locked} 秒后再试', 'retryAfter': locked},
                       {'Retry-After': str(locked), 'WWW-Authenticate': 'Bearer'})
        else:
            self._send(401, {'ok': False, 'error': 'unauthorized', 'message': '缺少或错误的访问令牌'},
                       {'WWW-Authenticate': 'Bearer'})
        return False

    def _require_session(self):
        """局域网账户接口：使用登录后签发的会话令牌。"""
        tok = self._bearer_token()
        user = self.server.hub.accounts.authenticate(tok) if tok else None
        if not user:
            self._send(401, {'ok': False, 'error': 'unauthorized', 'message': '请先登录'},
                       {'WWW-Authenticate': 'Bearer'})
            return None, None
        return user, tok

    def _require_admin(self):
        user, tok = self._require_session()
        if not user:
            return None, None
        if user.get('role') != 'admin':
            self._send(403, {'ok': False, 'error': 'forbidden', 'message': '仅管理员可执行该操作'})
            return None, None
        return user, tok

    def _limit_key(self, kind):
        ip = (self.client_address[0] if self.client_address else 'unknown')
        return kind + ':' + ip

    def _limit_blocked(self, key):
        wait = self.server.hub.auth_blocked(key)
        if wait:
            self._send(429, {'ok': False, 'error': 'too_many_attempts',
                             'message': f'尝试次数过多，请 {wait} 秒后再试', 'retryAfter': wait},
                       {'Retry-After': str(wait)})
            return True
        return False

    def _limit_fail(self, key):
        return self.server.hub.record_auth_fail(key)

    def _limit_ok(self, key):
        self.server.hub.record_auth_ok(key)

    def _read_json_body(self, required=False, limit=MAX_BODY):
        """读取可选 JSON 请求体；返回 (data, error_response)。"""
        raw_len = self.headers.get('Content-Length', '')
        if raw_len == '':
            if required:
                return None, (400, {'ok': False, 'error': 'bad_request', 'message': '缺少请求体'})
            return {}, None
        try:
            length = int(raw_len)
        except ValueError:
            return None, (400, {'ok': False, 'error': 'bad_request', 'message': 'Content-Length 无效'})
        if length < 0 or length > limit:
            return None, (413, {'ok': False, 'error': 'too_large', 'message': '请求体过大'})
        if length == 0:
            return {}, None
        raw = self.rfile.read(length)
        try:
            data = json.loads(raw.decode('utf-8'))
        except Exception:
            return None, (400, {'ok': False, 'error': 'bad_request', 'message': '请求体不是合法 JSON'})
        if not isinstance(data, dict):
            return None, (400, {'ok': False, 'error': 'bad_request', 'message': '请求体应为 JSON 对象'})
        return data, None

    def _send_body_error(self, err):
        return self._send(err[0], err[1])

    def _auth_login(self, path, body):
        """setup / register / login：统一限速并签发会话令牌。"""
        accounts = self.server.hub.accounts
        kind = path.rsplit('/', 1)[-1]
        key = self._limit_key(kind)
        if self._limit_blocked(key):
            return
        try:
            if kind == 'setup':
                user, tok = accounts.setup(body.get('username'), body.get('name'), body.get('password'))
            elif kind == 'register':
                user, tok = accounts.register(body.get('username'), body.get('name'), body.get('password'))
            else:
                user, tok = accounts.login(body.get('username'), body.get('password'))
        except AuthError as e:
            locked = self._limit_fail(key)
            if locked:
                return self._send(429, {'ok': False, 'error': 'too_many_attempts',
                                        'message': f'尝试次数过多，请 {locked} 秒后再试', 'retryAfter': locked},
                                  {'Retry-After': str(locked)})
            raise
        self._limit_ok(key)
        return self._send(200, {'ok': True, 'token': tok, 'user': user})

    # ---------- 路由 ----------
    def do_GET(self):
        try:
            self._handle_get()
        except AuthError as e:
            self._send(e.status, {'ok': False, 'error': e.code, 'message': e.message})
        except Exception as e:
            log(f'GET internal error: {type(e).__name__}: {e}')
            self._send(500, {'ok': False, 'error': 'internal', 'message': '服务内部错误'})

    def _handle_get(self):
        parsed = urlparse(self.path)
        path = parsed.path.rstrip('/') or '/'
        hub = self.server.hub
        accounts = hub.accounts

        if path == '/health':
            return self._send(200, {'ok': True, 'service': SERVICE, 'version': VERSION, 'time': utc_now()})

        if path == '/api/asr/status':
            # 是否启用局域网语音识别（配置了 --asr-url）。无需鉴权，供前端选择输入通道。
            return self._send(200, {'ok': True, **hub.asr_status()})

        if path == '/api/assess/status':
            # 是否启用可选音素级评测（配置了 --assess-url）。无需鉴权，供前端决定是否显示增强评分。
            return self._send(200, {'ok': True, **hub.assess_status()})

        if path == '/api/auth/status':
            st = accounts.status()
            return self._send(200, {'ok': True, 'needsSetup': st['needsSetup'],
                                    'registrationOpen': st['registrationOpen'],
                                    'userCount': st['userCount'],
                                    'service': SERVICE, 'version': VERSION})
        if path == '/api/auth/me':
            user, _tok = self._require_session()
            if not user:
                return
            return self._send(200, {'ok': True, 'user': user})
        if path == '/api/state':
            user, _tok = self._require_session()
            if not user:
                return
            data = accounts.state_get(user['id'])
            return self._send(200, {'ok': True, 'state': data['state'], 'updatedAt': data['updatedAt']})
        if path == '/api/admin/users':
            user, _tok = self._require_admin()
            if not user:
                return
            return self._send(200, {'ok': True, 'users': accounts.list_users(user['id'])})
        m = re.match(r'^/api/admin/users/([^/]+)/state$', path)
        if m:
            user, _tok = self._require_admin()
            if not user:
                return
            data = accounts.admin_state_get(user['id'], m.group(1))
            return self._send(200, {'ok': True, 'state': data['state'], 'updatedAt': data['updatedAt']})

        if path.startswith('/api/v1'):
            if not self._require_auth():
                return
            if path == '/api/v1/status':
                return self._send(200, hub.status())
            if path == '/api/v1/latest':
                return self._send(200, hub.latest())
            if path == '/api/v1/articles':
                qs = parse_qs(parsed.query)
                section = (qs.get('section') or ['news'])[0]
                limit = (qs.get('limit') or ['10'])[0]
                try:
                    return self._send(200, hub.articles(section, limit))
                except ValueError as e:
                    return self._send(400, {'ok': False, 'error': 'bad_request', 'message': str(e)})
            if path == '/api/v1/refresh':
                return self._send(405, {'ok': False, 'error': 'method_not_allowed', 'message': '请使用 POST'},
                                  {'Allow': 'POST'})
            return self._send(404, {'ok': False, 'error': 'not_found', 'message': '接口不存在'})

        # 非 /api 路径：提供词海单文件页面（Docker 部署时 Hub 兼作 Web 服务）
        if not path.startswith('/api'):
            return self._serve_static(path)
        return self._send(404, {'ok': False, 'error': 'not_found', 'message': '接口不存在'})

    def do_POST(self):
        try:
            self._handle_post()
        except AuthError as e:
            self._send(e.status, {'ok': False, 'error': e.code, 'message': e.message})
        except Exception as e:
            log(f'POST internal error: {type(e).__name__}: {e}')
            self._send(500, {'ok': False, 'error': 'internal', 'message': '服务内部错误'})

    def _handle_post(self):
        path = urlparse(self.path).path.rstrip('/') or '/'
        hub = self.server.hub
        accounts = hub.accounts

        if path in ('/api/auth/setup', '/api/auth/register', '/api/auth/login'):
            body, err = self._read_json_body(required=True, limit=AUTH_MAX_BODY)
            if err:
                return self._send_body_error(err)
            return self._auth_login(path, body)

        if path == '/api/asr':
            user, _tok = self._require_session()
            if not user:
                return
            body, err = self._read_json_body(required=True, limit=ASR_MAX_BODY)
            if err:
                return self._send_body_error(err)
            if not hub.asr_url:
                return self._send(503, {'ok': False, 'error': 'asr_not_configured',
                                        'message': '未配置语音识别服务，请改用文字输入'})
            audio_b64 = str(body.get('audio') or '')
            if not audio_b64:
                return self._send(400, {'ok': False, 'error': 'bad_request', 'message': '缺少音频内容'})
            try:
                audio_bytes = base64.b64decode(audio_b64, validate=True)
            except Exception:
                return self._send(400, {'ok': False, 'error': 'bad_request', 'message': '音频内容不是合法 base64'})
            if not audio_bytes or len(audio_bytes) > ASR_MAX_BODY:
                return self._send(413, {'ok': False, 'error': 'too_large', 'message': '音频过大'})
            try:
                text = hub.asr_transcribe(audio_bytes, filename=body.get('filename') or 'utterance.webm',
                                          mime=body.get('mime') or 'audio/webm', language=body.get('language') or 'en-US')
            except Exception as e:
                return self._send(502, {'ok': False, 'error': 'asr_failed', 'message': str(e)[:200]})
            return self._send(200, {'ok': True, 'text': text})

        if path == '/api/assess':
            user, _tok = self._require_session()
            if not user:
                return
            body, err = self._read_json_body(required=True, limit=ASSESS_MAX_BODY)
            if err:
                return self._send_body_error(err)
            if not hub.assess_url:
                return self._send(503, {'ok': False, 'error': 'assess_not_configured',
                                        'message': '未配置音素级评测服务，将使用本地流畅度分'})
            audio_b64 = str(body.get('audio') or '')
            text = str(body.get('text') or '').strip()
            if not audio_b64:
                return self._send(400, {'ok': False, 'error': 'bad_request', 'message': '缺少音频内容'})
            if not text:
                return self._send(400, {'ok': False, 'error': 'bad_request', 'message': '缺少参考文本'})
            try:
                audio_bytes = base64.b64decode(audio_b64, validate=True)
            except Exception:
                return self._send(400, {'ok': False, 'error': 'bad_request', 'message': '音频内容不是合法 base64'})
            if not audio_bytes or len(audio_bytes) > ASSESS_MAX_BODY:
                return self._send(413, {'ok': False, 'error': 'too_large', 'message': '音频过大'})
            try:
                result = hub.assess_transcribe(
                    audio_bytes, text, mime=body.get('mime') or 'audio/webm',
                    language=body.get('language') or 'en',
                )
            except Exception as e:
                return self._send(502, {'ok': False, 'error': 'assess_failed', 'message': str(e)[:200]})
            return self._send(200, result)

        if path == '/api/auth/logout':
            user, tok = self._require_session()
            if not user:
                return
            accounts.logout(tok)
            return self._send(200, {'ok': True})

        if path == '/api/auth/password':
            user, tok = self._require_session()
            if not user:
                return
            body, err = self._read_json_body(required=True, limit=AUTH_MAX_BODY)
            if err:
                return self._send_body_error(err)
            accounts.change_password(user['id'], body.get('current'), body.get('newPassword'), keep_token=tok)
            return self._send(200, {'ok': True})

        if path == '/api/admin/users':
            user, _tok = self._require_admin()
            if not user:
                return
            body, err = self._read_json_body(required=True, limit=AUTH_MAX_BODY)
            if err:
                return self._send_body_error(err)
            created = accounts.create_user(user['id'], body.get('username'), body.get('name'),
                                           body.get('password'), body.get('role'), body.get('emoji'))
            return self._send(200, {'ok': True, 'user': created})

        m = re.match(r'^/api/admin/users/([^/]+)/reset$', path)
        if m:
            user, _tok = self._require_admin()
            if not user:
                return
            accounts.admin_state_reset(user['id'], m.group(1))
            return self._send(200, {'ok': True})

        if path == '/api/admin/settings':
            user, _tok = self._require_admin()
            if not user:
                return
            body, err = self._read_json_body(required=True, limit=AUTH_MAX_BODY)
            if err:
                return self._send_body_error(err)
            if not isinstance(body.get('registrationOpen'), bool):
                raise AuthError('bad_request', 'registrationOpen 应为布尔值')
            opened = accounts.set_registration(user['id'], body.get('registrationOpen'))
            return self._send(200, {'ok': True, 'registrationOpen': opened})

        if path.startswith('/api/v1'):
            if not self._require_auth():
                return
            if path != '/api/v1/refresh':
                if path in ('/api/v1/status', '/api/v1/latest', '/api/v1/articles'):
                    return self._send(405, {'ok': False, 'error': 'method_not_allowed'}, {'Allow': 'GET'})
                return self._send(404, {'ok': False, 'error': 'not_found', 'message': '接口不存在'})
            body, err = self._read_json_body()
            if err:
                return self._send_body_error(err)
            code, payload = hub.refresh(body.get('timeout'))
            return self._send(code, payload)

        if path == '/api/state':
            return self._send(405, {'ok': False, 'error': 'method_not_allowed', 'message': '请使用 PUT'},
                              {'Allow': 'PUT'})
        if path in ('/api/auth/status', '/api/auth/me', '/api/admin/users'):
            return self._send(405, {'ok': False, 'error': 'method_not_allowed'}, {'Allow': 'GET'})
        return self._send(404, {'ok': False, 'error': 'not_found', 'message': '接口不存在'})

    def do_PUT(self):
        try:
            self._handle_put()
        except AuthError as e:
            self._send(e.status, {'ok': False, 'error': e.code, 'message': e.message})
        except Exception as e:
            log(f'PUT internal error: {type(e).__name__}: {e}')
            self._send(500, {'ok': False, 'error': 'internal', 'message': '服务内部错误'})

    def _handle_put(self):
        path = urlparse(self.path).path.rstrip('/') or '/'
        if path == '/api/state':
            user, _tok = self._require_session()
            if not user:
                return
            body, err = self._read_json_body(required=True, limit=STATE_MAX_BODY)
            if err:
                return self._send_body_error(err)
            state = body.get('state')
            if not isinstance(state, dict):
                raise AuthError('bad_request', 'state 应为 JSON 对象')
            ts = self.server.hub.accounts.state_put(user['id'], state)
            return self._send(200, {'ok': True, 'updatedAt': ts})
        return self._send(405, {'ok': False, 'error': 'method_not_allowed'}, {'Allow': 'GET, POST'})

    def do_PATCH(self):
        try:
            self._handle_patch()
        except AuthError as e:
            self._send(e.status, {'ok': False, 'error': e.code, 'message': e.message})
        except Exception as e:
            log(f'PATCH internal error: {type(e).__name__}: {e}')
            self._send(500, {'ok': False, 'error': 'internal', 'message': '服务内部错误'})

    def _handle_patch(self):
        path = urlparse(self.path).path.rstrip('/') or '/'
        accounts = self.server.hub.accounts
        if path == '/api/auth/profile':
            user, _tok = self._require_session()
            if not user:
                return
            body, err = self._read_json_body(required=True, limit=AUTH_MAX_BODY)
            if err:
                return self._send_body_error(err)
            updated = accounts.update_profile(user['id'], {'name': body.get('name', user['name']),
                                                           'emoji': body.get('emoji', user['emoji'])})
            return self._send(200, {'ok': True, 'user': updated})
        if path == '/api/admin/settings':
            user, _tok = self._require_admin()
            if not user:
                return
            body, err = self._read_json_body(required=True, limit=AUTH_MAX_BODY)
            if err:
                return self._send_body_error(err)
            if not isinstance(body.get('registrationOpen'), bool):
                raise AuthError('bad_request', 'registrationOpen 应为布尔值')
            opened = accounts.set_registration(user['id'], body.get('registrationOpen'))
            return self._send(200, {'ok': True, 'registrationOpen': opened})
        m = re.match(r'^/api/admin/users/([^/]+)$', path)
        if m:
            user, tok = self._require_admin()
            if not user:
                return
            body, err = self._read_json_body(required=True, limit=AUTH_MAX_BODY)
            if err:
                return self._send_body_error(err)
            updated = accounts.update_user(user['id'], m.group(1), body, actor_token=tok)
            return self._send(200, {'ok': True, 'user': updated})
        return self._send(405, {'ok': False, 'error': 'method_not_allowed'}, {'Allow': 'GET, POST, PUT, DELETE'})

    def do_DELETE(self):
        try:
            self._handle_delete()
        except AuthError as e:
            self._send(e.status, {'ok': False, 'error': e.code, 'message': e.message})
        except Exception as e:
            log(f'DELETE internal error: {type(e).__name__}: {e}')
            self._send(500, {'ok': False, 'error': 'internal', 'message': '服务内部错误'})

    def _handle_delete(self):
        path = urlparse(self.path).path.rstrip('/') or '/'
        m = re.match(r'^/api/admin/users/([^/]+)$', path)
        if m:
            user, _tok = self._require_admin()
            if not user:
                return
            self.server.hub.accounts.delete_user(user['id'], m.group(1))
            return self._send(200, {'ok': True})
        return self._send(405, {'ok': False, 'error': 'method_not_allowed'}, {'Allow': 'GET, POST, PUT, PATCH'})

    def do_OPTIONS(self):
        # CORS 预检（浏览器发送 Authorization 前先发 OPTIONS，不带凭据）
        self.send_response(204)
        self.send_header('Access-Control-Allow-Origin', '*')
        self.send_header('Access-Control-Allow-Methods', 'GET, POST, PUT, PATCH, DELETE, OPTIONS')
        self.send_header('Access-Control-Allow-Headers', 'Authorization, Content-Type')
        self.send_header('Access-Control-Max-Age', '600')
        self.send_header('Content-Length', '0')
        self.end_headers()


def default_vocab_dir():
    """默认词海目录：环境变量 > 仓库布局 ../dist > 与脚本同目录（扁平解压的部署包）> ../dist。"""
    env = (os.environ.get('VOCAB_HUB_DIR') or '').strip()
    if env:
        return env
    sibling = os.path.normpath(os.path.join(HERE, '..', 'dist'))
    if os.path.isdir(sibling):
        return sibling
    if os.path.isfile(os.path.join(HERE, 'index.html')):
        return HERE
    return sibling


def build_arg_parser():
    ap = argparse.ArgumentParser(description='词海 · NAS 本地服务（带令牌的 HTTP API，仅用标准库）')
    ap.add_argument('--dir', default=default_vocab_dir(),
                    help='词海 Web 目录（index.html、news.json、science.json 所在目录；默认 ../dist，与 index.html 同目录时取脚本目录）')
    ap.add_argument('--config', default=os.environ.get('VOCAB_HUB_CONFIG', os.path.join(HERE, 'feeds.planb.json')),
                    help='fetch_feeds.py 的抓取配置（默认同目录 feeds.planb.json）')
    ap.add_argument('--fetch-script', default=os.path.join(HERE, 'fetch_feeds.py'),
                    help='抓取脚本路径（默认同目录 fetch_feeds.py）')
    ap.add_argument('--host', default='127.0.0.1', help='监听地址（默认 127.0.0.1，仅本机；局域网用 0.0.0.0）')
    ap.add_argument('--port', type=int, default=8787, help='监听端口（默认 8787）')
    ap.add_argument('--token-file', default=os.environ.get('VOCAB_HUB_TOKEN_FILE', '~/.vocab_hub_token'),
                    help='访问令牌文件（默认 ~/.vocab_hub_token；不存在时自动生成，权限 600）')
    ap.add_argument('--data-dir', default=os.environ.get('VOCAB_HUB_DATA_DIR', '~/.vocab_hub'),
                    help='局域网账户与学习数据目录（默认 ~/.vocab_hub；users.json 与 states/ 以 600 权限保存）')
    ap.add_argument('--asr-url', default=os.environ.get('VOCAB_HUB_ASR_URL', ''),
                    help='局域网语音识别服务地址（如 http://speaches:8000/v1；设置后启用 /api/asr 代理）')
    ap.add_argument('--assess-url', default=os.environ.get('VOCAB_HUB_ASSESS_URL', ''),
                    help='可选音素级评测服务地址（如 http://pronunciation:8791；设置后启用 /api/assess 代理，档位3可选）')
    ap.add_argument('--job-timeout', type=int, default=240, help='单次抓取子进程超时秒数（默认 240）')
    ap.add_argument('--refresh-timeout', type=int, default=DEFAULT_REFRESH_TIMEOUT,
                    help='每个订阅源的抓取超时秒数（默认 12，请求体可覆盖 5~30）')
    return ap


def main(argv=None):
    args = build_arg_parser().parse_args(argv)
    vocab_dir = os.path.abspath(os.path.expanduser(args.dir))
    config = os.path.abspath(os.path.expanduser(args.config))
    fetch_script = os.path.abspath(os.path.expanduser(args.fetch_script))

    if not os.path.isdir(vocab_dir):
        print(f'[error] 词海目录不存在：{vocab_dir}（--dir 应为 index.html 所在目录）', file=sys.stderr)
        return 2
    if not os.path.isfile(config):
        print(f'[error] 抓取配置不存在：{config}', file=sys.stderr)
        return 2
    if not os.path.isfile(fetch_script):
        print(f'[error] 抓取脚本不存在：{fetch_script}', file=sys.stderr)
        return 2
    cfg = load_json(config)
    if not isinstance(cfg, dict):
        print(f'[error] 抓取配置不是合法 JSON 对象：{config}', file=sys.stderr)
        return 2
    report_path = resolve_report_path(config, cfg)

    token, token_src, created = resolve_token(args.token_file)
    token_from_env = bool((os.environ.get('VOCAB_HUB_TOKEN') or '').strip())
    if created:
        print(f'[hub] 已生成访问令牌并保存到 {token_src}（权限 600）：{token}', flush=True)
        print('[hub] 请妥善保存该令牌，之后不再重复显示；可在 WorkBuddy 请求头里用 Authorization: Bearer <令牌>。',
              flush=True)
    hub = Hub(vocab_dir, config, fetch_script, report_path, token,
              job_timeout=args.job_timeout, refresh_timeout=args.refresh_timeout,
              token_source=('env' if token_from_env else 'file'),
              token_file=os.path.abspath(os.path.expanduser(args.token_file)),
              data_dir=os.path.abspath(os.path.expanduser(args.data_dir)),
              asr_url=args.asr_url, assess_url=args.assess_url)
    try:
        httpd = HubServer((args.host, args.port), HubHandler, hub)
    except OSError as e:
        print(f'[error] 无法监听 {args.host}:{args.port}：{e}', file=sys.stderr)
        return 1

    def on_sighup(signum, frame):
        if hub.reload_token():
            log('收到 SIGHUP：已从令牌文件重新加载访问令牌')
        else:
            log('收到 SIGHUP：令牌未变化，或当前令牌来自环境变量（无法热更新）')

    if hasattr(signal, 'SIGHUP'):
        try:
            signal.signal(signal.SIGHUP, on_sighup)
        except Exception:
            pass
    print(f'[hub] 词海本地服务已启动：http://{args.host}:{args.port}', flush=True)
    print(f'[hub] 词海目录：{vocab_dir}', flush=True)
    print(f'[hub] 抓取配置：{config}', flush=True)
    print(f'[hub] 账户数据目录：{hub.data_dir}', flush=True)
    print(f'[hub] 局域网语音识别：' + (hub.asr_url if hub.asr_url else '未配置（前端将降级为浏览器识别/文字输入）'), flush=True)
    print(f'[hub] 音素级发音评测（可选）：' + (hub.assess_url if hub.assess_url else '未配置（前端将只用本地流畅度分）'), flush=True)
    print(f'[hub] 令牌来源：{token_src}'
          + ('（可改令牌文件后发送 SIGHUP 热轮换）' if hub.token_source == 'file' else '（环境变量；轮换需重启）'),
          flush=True)
    if args.host not in ('127.0.0.1', 'localhost', '::1'):
        print('[hub] 提示：当前非本机监听，请放在 HTTPS 入口（Cloudflare Tunnel/Tailscale/反代）之后，'
              '不要把明文端口直接暴露公网。', flush=True)
    try:
        httpd.serve_forever(poll_interval=0.2)
    except KeyboardInterrupt:
        print('\n[hub] 正在退出…', flush=True)
    finally:
        httpd.server_close()
    return 0


if __name__ == '__main__':
    sys.exit(main())
