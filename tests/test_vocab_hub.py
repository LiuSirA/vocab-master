# 测试词海 NAS 本地服务 tools/vocab_hub.py：鉴权、状态/文章/最新报告、触发抓取写入、并发锁、报告路径解析
import http.client
import http.server
import importlib.util
import json
import os
import signal
import socket
import stat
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
MCP = ROOT / 'tools' / 'vocab_mcp.py'
TOKEN = 'hub-test-token-9f3a'

fails = []


def check(name, cond, extra=''):
    print(('PASS' if cond else 'FAIL') + ' - ' + name + (f' | {extra}' if extra else ''))
    if not cond:
        fails.append(name)


RSS = '''<?xml version="1.0" encoding="UTF-8"?>
<rss version="2.0">
<channel>
  <title>VOA Learning English</title>
  <link>https://learningenglish.voanews.com</link>
  <item>
    <title>Hub Test Story One</title>
    <link>https://learningenglish.voanews.com/a/hub-one/100.html</link>
    <pubDate>Fri, 18 Dec 2026 12:00:00 GMT</pubDate>
    <description><![CDATA[<p>First hub paragraph with enough English words for reading practice.</p><p>Second paragraph.</p>]]></description>
  </item>
  <item>
    <title>Hub Test Story Two</title>
    <link>https://learningenglish.voanews.com/a/hub-two/101.html</link>
    <pubDate>Sat, 19 Dec 2026 08:00:00 GMT</pubDate>
    <description><![CDATA[<p>Another hub story body with several English words.</p>]]></description>
  </item>
</channel>
</rss>'''

ATOM = '''<?xml version="1.0" encoding="utf-8"?>
<feed xmlns="http://www.w3.org/2005/Atom">
  <title>NASA</title>
  <link href="https://www.nasa.gov/" rel="alternate"/>
  <entry>
    <title>Hub Test NASA Update</title>
    <link rel="alternate" href="https://www.nasa.gov/hub-test-update"/>
    <id>urn:uuid:hub-nasa-1</id>
    <updated>2026-12-19T09:00:00Z</updated>
    <summary>NASA summary for the hub test.</summary>
    <content type="html"><![CDATA[<p>NASA paragraph one about the mission.</p><p>NASA paragraph two with details.</p>]]></content>
  </entry>
</feed>'''


class FeedHandler(http.server.BaseHTTPRequestHandler):
    def log_message(self, *a):
        pass

    def do_GET(self):
        if self.path.startswith('/slow'):
            time.sleep(1.5)
            data = RSS.encode('utf-8')
            ctype = 'application/rss+xml; charset=utf-8'
        elif self.path.startswith('/atom'):
            data = ATOM.encode('utf-8')
            ctype = 'application/atom+xml; charset=utf-8'
        else:
            data = RSS.encode('utf-8')
            ctype = 'application/rss+xml; charset=utf-8'
        self.send_response(200)
        self.send_header('Content-Type', ctype)
        self.send_header('Content-Length', str(len(data)))
        self.end_headers()
        try:
            self.wfile.write(data)
        except (BrokenPipeError, ConnectionResetError):
            pass


def free_port():
    s = socket.socket()
    s.bind(('127.0.0.1', 0))
    port = s.getsockname()[1]
    s.close()
    return port


def load_hub_module():
    spec = importlib.util.spec_from_file_location('vocab_hub_under_test', str(HUB))
    mod = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(mod)
    return mod


td = Path(tempfile.mkdtemp(prefix='vocab-hub-test-'))
web = td / 'web'
tools = td / 'tools'
web.mkdir()
tools.mkdir()

feed_srv = http.server.ThreadingHTTPServer(('127.0.0.1', 0), FeedHandler)
feed_port = feed_srv.server_address[1]
threading.Thread(target=feed_srv.serve_forever, daemon=True).start()

# ---------- 纯函数：报告路径解析与令牌文件 ----------
mod = load_hub_module()
cfg_path = tools / 'feeds.json'
report_cfg = mod.resolve_report_path(str(cfg_path), {'report': 'reports/new-items.json'})
check('resolve_report_path 相对配置文件目录解析', report_cfg == str((tools / 'reports' / 'new-items.json').resolve()) or report_cfg == os.path.normpath(str(tools / 'reports' / 'new-items.json')), report_cfg)
report_default = mod.resolve_report_path(str(cfg_path), {})
check('resolve_report_path 缺省落在配置目录 new-items.json', report_default == os.path.join(str(tools), 'new-items.json'), report_default)

tok_file = td / 'nested' / 'token'
tok, src, created = mod.resolve_token(str(tok_file), env={})
mode = stat.S_IMODE(os.stat(tok_file).st_mode) if tok_file.exists() else None
check('令牌文件不存在时自动生成且权限 600', created and len(tok) >= 30 and mode == 0o600 and src == str(tok_file), (len(tok), oct(mode) if mode is not None else None))
tok2, _, created2 = mod.resolve_token(str(tok_file), env={})
env_tok, _, created3 = mod.resolve_token(str(tok_file), env={'VOCAB_HUB_TOKEN': 'env-token'})
check('再次读取同一令牌文件；环境变量优先', tok2 == tok and not created2 and env_tok == 'env-token' and not created3)

# ---------- 启动 Hub ----------
plan = {
    'vocabDir': str(web),
    'report': 'reports/new-items.json',
    'outputs': [
        {'out': 'news.json', 'section': 'news', 'merge': True, 'max': 60, 'feeds': [
            {'url': f'http://127.0.0.1:{feed_port}/rss.xml', 'source': 'VOA Learning English',
             'license': 'public-domain', 'limit': 5},
        ]},
        {'out': 'science.json', 'section': 'science', 'merge': True, 'max': 60, 'feeds': [
            {'url': f'http://127.0.0.1:{feed_port}/atom.xml', 'source': 'NASA',
             'license': 'public-domain', 'limit': 5},
        ]},
    ],
}
cfg_path.write_text(json.dumps(plan, ensure_ascii=False), encoding='utf-8')
report_file = tools / 'reports' / 'new-items.json'

port = free_port()
base = f'http://127.0.0.1:{port}'
env = dict(os.environ)
env['VOCAB_HUB_TOKEN'] = TOKEN
env.pop('VOCAB_HUB_TOKEN_FILE', None)
proc = subprocess.Popen(
    [sys.executable, str(HUB), '--dir', str(web), '--config', str(cfg_path),
     '--fetch-script', str(FETCH), '--host', '127.0.0.1', '--port', str(port), '--job-timeout', '30',
     '--data-dir', str(td / 'hub-data')],
    env=env, stdout=subprocess.PIPE, stderr=subprocess.PIPE, text=True,
)


def req(method, path, token=TOKEN, body=None, raw=None, timeout=20):
    data = None
    if raw is not None:
        data = raw if isinstance(raw, bytes) else raw.encode('utf-8')
    elif body is not None:
        data = json.dumps(body).encode('utf-8')
    r = urllib.request.Request(base + path, data=data, method=method)
    if token is not None:
        r.add_header('Authorization', 'Bearer ' + token)
    if data is not None:
        r.add_header('Content-Type', 'application/json')
    try:
        with urllib.request.urlopen(r, timeout=timeout) as resp:
            text = resp.read().decode('utf-8')
            return resp.status, dict(resp.headers), (json.loads(text) if text else {})
    except urllib.error.HTTPError as e:
        try:
            text = e.read().decode('utf-8')
            payload = json.loads(text) if text else {}
        except Exception:
            payload = {}
        return e.code, dict(e.headers), payload


try:
    up = False
    for _ in range(80):
        try:
            s, h, j = req('GET', '/health', token=None)
            if s == 200 and j.get('ok'):
                up = True
                break
        except Exception:
            time.sleep(0.1)
    check('服务启动且 /health 无需令牌', up)
    if not up:
        raise SystemExit('hub failed to start')

    # 鉴权
    s0, h0, j0 = req('GET', '/api/v1/status', token=None)
    s1, h1, j1 = req('GET', '/api/v1/status', token='wrong-token')
    check('/api/v1/status 无令牌与错误令牌均 401 且带 WWW-Authenticate',
          s0 == 401 and s1 == 401 and 'Bearer' in (h0.get('WWW-Authenticate') or h1.get('WWW-Authenticate') or ''),
          (s0, s1, h0.get('WWW-Authenticate')))
    check('未授权响应不泄露词海目录', 'vocabDir' not in j0 and 'vocabDir' not in j1, j0)
    s, h, j = req('POST', '/api/v1/status', token=None)
    check('写方法未授权也先返回 401', s == 401, s)

    # 初始空状态
    s, h, j = req('GET', '/api/v1/status')
    check('初始 status：news/science 均不存在、lastReport 为 0',
          s == 200 and j.get('ok') and j.get('sections', {}).get('news', {}).get('exists') is False
          and j['sections']['news']['count'] == 0 and j['sections']['science']['count'] == 0
          and j.get('lastReport', {}).get('newCount') == 0,
          j.get('sections'))
    s, h, j = req('GET', '/api/v1/latest')
    check('初始 latest 返回空报告结构', s == 200 and j.get('newCount') == 0 and j.get('new') == [] and j.get('groups') == [], j)
    s, h, j = req('GET', '/api/v1/articles?section=news&limit=5')
    check('初始 articles 返回空列表', s == 200 and j.get('total') == 0 and j.get('items') == [], j)

    # 触发抓取
    t0 = time.time()
    s, h, j = req('POST', '/api/v1/refresh', body={'timeout': 8}, timeout=40)
    dt = time.time() - t0
    news = json.loads((web / 'news.json').read_text(encoding='utf-8')) if (web / 'news.json').exists() else {}
    sci = json.loads((web / 'science.json').read_text(encoding='utf-8')) if (web / 'science.json').exists() else {}
    check('POST /api/v1/refresh 成功并写入 news.json / science.json',
          s == 200 and j.get('ok') and j.get('exitCode') == 0 and len(news.get('articles', [])) == 2
          and len(sci.get('articles', [])) == 1, (s, j.get('newCount'), j.get('groups')))
    check('refresh 报告：newCount=3、分板块 new=[2,1]、包含标题/链接/摘要/许可',
          j.get('newCount') == 3 and [g.get('new') for g in j.get('groups', [])] == [2, 1]
          and {x.get('title') for x in j.get('new', [])} == {'Hub Test Story One', 'Hub Test Story Two', 'Hub Test NASA Update'}
          and all(x.get('url') and x.get('summary') and x.get('source') and x.get('published') for x in j.get('new', []))
          and all(x.get('license') == 'public-domain' for x in j.get('new', [])),
          [(x.get('title'), x.get('source')) for x in j.get('new', [])])
    check('refresh 返回 failed 为空与耗时', j.get('failed') == [] and isinstance(j.get('elapsedMs'), int)
          and 0 <= j.get('elapsedMs') < 30000, (j.get('failed'), j.get('elapsedMs'), round(dt, 2)))
    check('报告文件按配置相对路径写入 tools/reports/new-items.json', report_file.exists()
          and json.loads(report_file.read_text(encoding='utf-8')).get('newCount') == 3, str(report_file))
    check('响应带 no-store 与 nosniff', 'no-store' in (h.get('Cache-Control') or '') and (h.get('X-Content-Type-Options') or '') == 'nosniff', h)

    s, h, j = req('GET', '/api/v1/latest')
    check('latest 与本次 refresh 一致', s == 200 and j.get('newCount') == 3 and len(j.get('new', [])) == 3, j.get('newCount'))
    s, h, j = req('GET', '/api/v1/status')
    ns = j.get('sections', {}).get('news', {})
    ss = j.get('sections', {}).get('science', {})
    check('status 反映各板块数量/来源/统计',
          s == 200 and ns.get('exists') and ns.get('count') == 2 and ns.get('sources') == {'VOA Learning English': 2}
          and ns.get('feedsOk') == 1 and ss.get('count') == 1 and ss.get('sources') == {'NASA': 1}
          and j.get('lastReport', {}).get('newCount') == 3,
          (ns, ss))
    s, h, j = req('GET', '/api/v1/articles?section=news&limit=1')
    it = (j.get('items') or [{}])[0]
    check('articles 支持 limit 且只返回元数据（不含正文）',
          s == 200 and j.get('total') == 2 and len(j.get('items', [])) == 1
          and set(it.keys()) == {'id', 'title', 'source', 'url', 'published', 'summary', 'license', 'partial'}
          and bool(it.get('title')) and bool(it.get('url')) and len(it.get('summary', '')) <= 501,
          sorted(it.keys()))
    s, h, j = req('GET', '/api/v1/articles?section=bad')
    check('非法 section 返回 400', s == 400 and j.get('error') == 'bad_request', (s, j))
    s, h, j = req('GET', '/api/v1/articles?section=science&limit=99')
    check('limit 超限被钳制到 30 以内不报错', s == 200 and j.get('total') == 1, s)

    # 重复抓取：无新增
    s, h, j = req('POST', '/api/v1/refresh', timeout=40)
    news2 = json.loads((web / 'news.json').read_text(encoding='utf-8'))
    check('重复 refresh：newCount=0、new=[]、文章不重复', s == 200 and j.get('newCount') == 0 and j.get('new') == []
          and len(news2.get('articles', [])) == 2 and all(g.get('new') == 0 for g in j.get('groups', [])),
          (j.get('newCount'), len(news2.get('articles', [])), j.get('groups')))

    # 错误请求
    s, h, j = req('POST', '/api/v1/refresh', raw='{bad json')
    check('非法 JSON 请求体返回 400', s == 400 and j.get('error') == 'bad_request', (s, j))
    s, h, j = req('POST', '/api/v1/refresh', raw='x' * 5000)
    check('超大请求体返回 413', s == 413 and j.get('error') == 'too_large', (s, j))
    s, h, j = req('GET', '/api/v1/refresh')
    check('GET /refresh 返回 405 与 Allow', s == 405 and j.get('error') == 'method_not_allowed' and h.get('Allow') == 'POST', (s, h.get('Allow')))
    s, h, j = req('POST', '/api/v1/status')
    check('POST /status 返回 405 与 Allow', s == 405 and h.get('Allow') == 'GET', s)
    s, h, j = req('GET', '/api/v1/nope')
    check('未知接口返回 404 JSON', s == 404 and j.get('error') == 'not_found', s)
    s, h, j = req('PUT', '/api/v1/refresh')
    check('不支持的 PUT 返回 405', s == 405, s)

    # 并发锁：把 news 源换成慢接口（内容相同，不会新增）
    plan['outputs'][0]['feeds'] = [
        {'url': f'http://127.0.0.1:{feed_port}/slow.xml', 'source': 'VOA Learning English',
         'license': 'public-domain', 'limit': 5},
    ]
    cfg_path.write_text(json.dumps(plan, ensure_ascii=False), encoding='utf-8')
    results = {}

    def call_refresh(tag):
        results[tag] = req('POST', '/api/v1/refresh', timeout=40)

    th = threading.Thread(target=call_refresh, args=('a',))
    th.start()
    time.sleep(0.35)
    s_busy, _, j_busy = req('POST', '/api/v1/refresh', timeout=10)
    th.join(timeout=20)
    s_a, _, j_a = results.get('a', (0, {}, {}))
    check('并发触发抓取：第二个请求返回 409 busy，首个最终成功',
          s_busy == 409 and j_busy.get('error') == 'busy' and s_a == 200 and j_a.get('ok') is True
          and j_a.get('newCount') == 0,
          (s_busy, j_busy.get('error'), s_a, j_a.get('newCount')))

    # ---------- 可选：MCP 适配器（需要 mcp 包） ----------
    try:
        import anyio
        from mcp.client.session import ClientSession
        from mcp.client.stdio import StdioServerParameters, stdio_client
        mcp_ok = True
    except Exception:
        mcp_ok = False
    if mcp_ok:
        async def mcp_check():
            params = StdioServerParameters(
                command=sys.executable,
                args=[str(MCP)],
                env={**os.environ, 'VOCAB_HUB_URL': base, 'VOCAB_HUB_TOKEN': TOKEN},
            )
            async with stdio_client(params) as (read, write):
                async with ClientSession(read, write) as session:
                    await session.initialize()
                    tools = await session.list_tools()
                    names = sorted(t.name for t in tools.tools)
                    res = await session.call_tool('vocab_latest', {})
                    text = ''
                    for c in (getattr(res, 'content', None) or []):
                        if getattr(c, 'text', None):
                            text += c.text
                    res2 = await session.call_tool('vocab_articles', {'section': 'science', 'limit': 5})
                    text2 = ''
                    for c in (getattr(res2, 'content', None) or []):
                        if getattr(c, 'text', None):
                            text2 += c.text
                    return names, text, text2

        try:
            names, text, text2 = anyio.run(mcp_check)
            latest_obj = json.loads(text) if text else {}
            arts_obj = json.loads(text2) if text2 else {}
            check('MCP 适配器暴露 4 个工具（status/latest/articles/refresh）',
                  names == ['vocab_articles', 'vocab_latest', 'vocab_refresh', 'vocab_status'], names)
            check('MCP 调用 vocab_latest / vocab_articles 返回服务端真实数据',
                  latest_obj.get('newCount') == 0 and latest_obj.get('new') == []
                  and len(latest_obj.get('groups', [])) == 2
                  and arts_obj.get('total') == 1 and len(arts_obj.get('items', [])) == 1,
                  (latest_obj.get('newCount'), latest_obj.get('groups'), arts_obj.get('total')))
        except Exception as e:
            check('MCP 适配器 stdio 联调', False, f'{type(e).__name__}: {e}')
    else:
        print('SKIP - MCP 适配器联调（未安装 mcp 包）')

    # ---------- 全源失败降级（退出码 3 → HTTP 503 degraded，不覆盖旧文件） ----------
    news_before = (web / 'news.json').read_bytes() if (web / 'news.json').exists() else b''
    dead = socket.socket(); dead.bind(('127.0.0.1', 0)); dead_port = dead.getsockname()[1]; dead.close()
    plan['outputs'][0]['feeds'] = [
        {'url': f'http://127.0.0.1:{dead_port}/dead.xml', 'source': 'Dead Feed', 'license': 'personal', 'limit': 2},
    ]
    cfg_path.write_text(json.dumps(plan, ensure_ascii=False), encoding='utf-8')
    s, h, j = req('POST', '/api/v1/refresh', timeout=40)
    news_after = (web / 'news.json').read_bytes() if (web / 'news.json').exists() else b''
    check('全部源失败：refresh 返回 503 degraded、保留旧 news.json',
          s == 503 and j.get('ok') is False and j.get('degraded') is True and j.get('error') == 'degraded'
          and news_before == news_after and len(news_after) > 0,
          (s, j.get('error'), j.get('degraded')))
    check('降级响应包含 failedFeeds 与 failed 列表且无新增',
          j.get('newCount') == 0 and j.get('new') == [] and len(j.get('failedFeeds', [])) == 1
          and len(j.get('failed', [])) == 1,
          (j.get('newCount'), j.get('failedFeeds')))
    s, h, j = req('GET', '/api/v1/latest')
    check('latest 反映降级标记与 failedFeeds',
          s == 200 and j.get('degraded') is True and len(j.get('failedFeeds', [])) == 1 and j.get('newCount') == 0,
          {k: j.get(k) for k in ('degraded', 'newCount', 'failedFeeds')})

    # ---------- 局域网账户：初始化 / 登录 / 注册开关 / 管理员管理 / 状态隔离 ----------
    data_dir = td / 'hub-data'

    def areq(method, path, body=None, token=None, raw=None):
        return req(method, path, token=token, body=body, raw=raw)

    s, h, j = areq('GET', '/api/auth/status')
    check('局域网账户初始状态：needsSetup=true、注册默认关闭',
          s == 200 and j.get('needsSetup') is True and j.get('registrationOpen') is False and j.get('userCount') == 0, j)
    check('未登录访问 /api/auth/me 与 /api/state 返回 401',
          areq('GET', '/api/auth/me')[0] == 401 and areq('GET', '/api/state')[0] == 401
          and areq('PUT', '/api/state', {'state': {}})[0] == 401, None)
    check('OPTIONS 预检无需令牌，返回 204 与 CORS 头',
          (lambda r: r[0] == 204 and r[1].get('Access-Control-Allow-Origin') == '*'
           and 'Authorization' in (r[1].get('Access-Control-Allow-Headers') or ''))(
              areq('OPTIONS', '/api/auth/login')), None)

    s, h, j = areq('POST', '/api/auth/setup', {'username': 'parent', 'name': '家长', 'password': '123'})
    check('初始化：过短密码被拒绝', s == 400 and j.get('error') == 'invalid_password', (s, j))
    s, h, j = areq('POST', '/api/auth/setup', {'username': 'parent', 'name': '家长', 'password': 'secret123'})
    admin_tok = j.get('token')
    check('初始化创建管理员（无默认密码）并签发会话令牌',
          s == 200 and j.get('ok') and admin_tok and j['user']['role'] == 'admin'
          and j['user']['username'] == 'parent' and j.get('user', {}).get('password') is None, j)
    users_file = data_dir / 'users.json'
    raw_users = users_file.read_text(encoding='utf-8') if users_file.exists() else ''
    check('users.json 不保存明文密码，权限 600',
          users_file.exists() and 'secret123' not in raw_users and stat.S_IMODE(os.stat(users_file).st_mode) == 0o600
          and '"hash"' in raw_users and 'pbkdf2' in raw_users, raw_users[:80])
    s, h, j = areq('POST', '/api/auth/setup', {'username': 'other', 'name': '别人', 'password': 'secret123'})
    check('重复初始化返回 409 already_initialized', s == 409 and j.get('error') == 'already_initialized', (s, j))
    s, h, j = areq('GET', '/api/auth/status')
    check('初始化后 needsSetup=false、userCount=1、注册仍默认关闭',
          s == 200 and j.get('needsSetup') is False and j.get('userCount') == 1 and j.get('registrationOpen') is False, j)

    s, h, j = areq('POST', '/api/auth/register', {'username': 'kid', 'name': '小明', 'password': 'secret123'})
    check('注册关闭时 register 返回 403 registration_closed', s == 403 and j.get('error') == 'registration_closed', (s, j))
    s, h, j = areq('GET', '/api/admin/users')
    check('管理员接口未登录返回 401', s == 401, s)
    s, h, j = areq('GET', '/api/admin/users', token=admin_tok)
    check('管理员列出账户（1 个）', s == 200 and len(j.get('users', [])) == 1 and j['users'][0]['username'] == 'parent', j)
    s, h, j = areq('POST', '/api/auth/register', {'username': 'kid', 'name': '小明', 'password': 'secret123'})
    check('关闭注册时仍不能自助注册', s == 403, s)

    s, h, j = areq('PATCH', '/api/admin/settings', {'registrationOpen': True}, token=admin_tok)
    check('管理员开放注册', s == 200 and j.get('registrationOpen') is True, j)
    s, h, j = areq('GET', '/api/auth/status')
    check('公开 status 反映注册已开放', j.get('registrationOpen') is True, j)
    s, h, j = areq('POST', '/api/auth/register', {'username': 'kid', 'name': '小明', 'password': 'secret123'})
    kid_tok = j.get('token')
    kid_id = j.get('user', {}).get('id')
    check('开放后可自助注册学习成员并自动登录', s == 200 and kid_tok and j['user']['role'] == 'member' and kid_id, j)
    s, h, j = areq('POST', '/api/auth/register', {'username': 'KID', 'name': '小明二号', 'password': 'secret123'})
    check('用户名大小写不敏感查重', s == 400 and j.get('error') == 'username_taken', (s, j))

    s, h, j = areq('GET', '/api/auth/me', token=kid_tok)
    check('成员会话 /api/auth/me 返回本人信息', s == 200 and j.get('user', {}).get('username') == 'kid', j)
    s, h, j = areq('GET', '/api/admin/users', token=kid_tok)
    check('成员访问管理员接口返回 403', s == 403 and j.get('error') == 'forbidden', s)
    s, h, j = areq('PATCH', '/api/admin/settings', {'registrationOpen': False}, token=kid_tok)
    check('成员不能修改注册开关（403）', s == 403, s)

    s, h, j = areq('POST', '/api/auth/login', {'username': 'kid', 'password': 'wrong-password'})
    check('错误密码登录返回 401 且不泄露细节', s == 401 and j.get('error') == 'invalid_credentials', (s, j))
    s, h, j = areq('POST', '/api/auth/login', {'username': 'KID', 'password': 'secret123'})
    check('正确密码可登录（用户名大小写不敏感）', s == 200 and j.get('token') and j['user']['id'] == kid_id, s)

    # 学习状态：每账户独立保存；>4KB 也允许；管理员可查看/清空；跨用户隔离
    big_state = {'progress': {'cet4': {'abandon': {'reps': 2, 'stability': 10}}}, 'daily': {'2026-12-20': {'total': 5}}, 'pad': 'x' * 6000}
    s, h, j = areq('PUT', '/api/state', {'state': big_state}, token=kid_tok)
    check('成员可写入大于 4KB 的学习状态（/api/state 独立上限）', s == 200 and j.get('updatedAt'), (s, j if s != 200 else 'ok'))
    s, h, j = areq('GET', '/api/state', token=kid_tok)
    check('成员读取自己的学习状态一致', s == 200 and j.get('state') == big_state, (s, len(str(j.get('state')))))
    s, h, j = areq('GET', '/api/state', token=admin_tok)
    check('管理员自己的学习状态相互隔离（尚未写入为 null）', s == 200 and j.get('state') is None, j.get('state'))
    check('成员读取他人状态/管理员状态接口返回 403',
          areq('GET', f'/api/admin/users/{kid_id}/state', token=kid_tok)[0] == 403, None)
    s, h, j = areq('GET', f'/api/admin/users/{kid_id}/state', token=admin_tok)
    check('管理员可查看成员学习状态', s == 200 and j.get('state') == big_state, (s, type(j.get('state')).__name__))
    state_file = data_dir / 'states' / f'{kid_id}.json'
    check('状态文件落盘权限 600、目录 700',
          state_file.exists() and stat.S_IMODE(os.stat(state_file).st_mode) == 0o600
          and stat.S_IMODE(os.stat(data_dir / 'states').st_mode) == 0o700, oct(stat.S_IMODE(os.stat(state_file).st_mode)))
    s, h, j = areq('POST', f'/api/admin/users/{kid_id}/reset', {}, token=admin_tok)
    check('管理员清空成员学习记录', s == 200 and areq('GET', '/api/state', token=kid_tok)[2].get('state') is None, s)

    # 管理员改资料 / 改密 / 角色与删除约束
    s, h, j = areq('PATCH', f'/api/admin/users/{kid_id}', {'username': 'kid2', 'name': '小明2', 'role': 'member', 'password': 'newpass123'}, token=admin_tok)
    check('管理员修改成员用户名/昵称并重置密码', s == 200 and j['user']['username'] == 'kid2' and j['user']['name'] == '小明2', j)
    check('重置密码后旧会话失效、旧密码不可登录、新密码可登录',
          areq('GET', '/api/auth/me', token=kid_tok)[0] == 401
          and areq('POST', '/api/auth/login', {'username': 'kid2', 'password': 'secret123'})[0] == 401
          and areq('POST', '/api/auth/login', {'username': 'kid2', 'password': 'newpass123'})[0] == 200, None)
    s, h, j = areq('PATCH', f'/api/admin/users/{kid_id}', {'role': 'admin'}, token=admin_tok)
    check('管理员可把成员提升为管理员', s == 200 and j['user']['role'] == 'admin', j.get('user'))
    s, h, j = areq('PATCH', f'/api/admin/users/{kid_id}', {'role': 'member'}, token=admin_tok)
    check('管理员可将其他管理员降为成员（仍保留至少一名管理员）', s == 200 and j['user']['role'] == 'member', j.get('user'))
    admin_id = areq('GET', '/api/auth/me', token=admin_tok)[2]['user']['id']
    s, h, j = areq('PATCH', f'/api/admin/users/{admin_id}', {'role': 'member'}, token=admin_tok)
    check('最后一个管理员不能被降级', s == 400 and j.get('error') == 'last_admin', (s, j))
    s, h, j = areq('DELETE', f'/api/admin/users/{admin_id}', token=admin_tok)
    check('管理员不能删除当前登录账户', s == 400 and j.get('error') == 'cannot_delete_self', (s, j))
    s, h, j = areq('DELETE', f'/api/admin/users/{kid_id}', token=admin_tok)
    check('管理员删除成员后其会话失效且状态文件一并删除',
          s == 200 and areq('GET', '/api/auth/me', token=kid_tok)[0] == 401
          and not state_file.exists(), s)

    # 修改密码（本人）
    s, h, j = areq('POST', '/api/auth/password', {'current': 'wrong', 'newPassword': 'adminpass1'}, token=admin_tok)
    check('本人修改密码：当前密码错误被拒绝', s == 400, s)
    s, h, j = areq('POST', '/api/auth/password', {'current': 'secret123', 'newPassword': 'adminpass1'}, token=admin_tok)
    check('本人修改密码成功', s == 200, s)
    check('修改密码后旧密码不可登录、新密码可登录',
          areq('POST', '/api/auth/login', {'username': 'parent', 'password': 'secret123'})[0] == 401
          and areq('POST', '/api/auth/login', {'username': 'parent', 'password': 'adminpass1'})[0] == 200, None)
    s, h, j = areq('PATCH', '/api/auth/profile', {'name': '家长2', 'emoji': '🌟'}, token=admin_tok)
    check('本人可修改昵称与头像', s == 200 and j['user']['name'] == '家长2' and j['user']['emoji'] == '🌟', j)
    check('HTTP 响应包含 CORS 头（供 NAS 页面跨端口调用）',
          (areq('GET', '/api/auth/status')[1].get('Access-Control-Allow-Origin') == '*'), None)

    # 登录失败限速（放在账户测试最后，避免影响上面的正常登录）
    st_codes = []
    for i in range(12):
        code, hh, jj = areq('POST', '/api/auth/login', {'username': 'parent', 'password': f'bad-{i}'})
        st_codes.append(code)
        if code == 429:
            break
    s_lk, h_lk, j_lk = areq('POST', '/api/auth/login', {'username': 'parent', 'password': 'adminpass1'})
    check('连续登录失败超过阈值返回 429 与 Retry-After（锁定期间正确密码也拒绝）',
          st_codes.count(401) == 8 and st_codes[-1] == 429 and s_lk == 429
          and int(h_lk.get('Retry-After') or 0) > 0 and j_lk.get('error') == 'too_many_attempts',
          (st_codes, s_lk, h_lk.get('Retry-After')))

    # ---------- 令牌热轮换（令牌文件 + SIGHUP） ----------
    rot_dir = td / 'rotate'
    rot_web = rot_dir / 'web'
    rot_web.mkdir(parents=True)
    rot_token_file = rot_dir / 'token'
    rot_token_file.write_text('old-rotate-token\n', encoding='utf-8')
    rot_cfg = rot_dir / 'feeds.json'
    rot_cfg.write_text(json.dumps({'vocabDir': str(rot_web), 'outputs': [
        {'out': 'news.json', 'section': 'news', 'merge': True,
         'feeds': [{'url': f'http://127.0.0.1:{feed_port}/rss.xml', 'source': 'VOA Learning English'}]}]},
        ensure_ascii=False), encoding='utf-8')
    rot_port = free_port()
    rot_env = dict(os.environ)
    rot_env.pop('VOCAB_HUB_TOKEN', None)
    rot_env.pop('VOCAB_HUB_TOKEN_FILE', None)
    rot_proc = subprocess.Popen(
        [sys.executable, str(HUB), '--dir', str(rot_web), '--config', str(rot_cfg),
         '--fetch-script', str(FETCH), '--host', '127.0.0.1', '--port', str(rot_port),
         '--token-file', str(rot_token_file)],
        env=rot_env, stdout=subprocess.PIPE, stderr=subprocess.PIPE, text=True,
    )

    def rot_req(token):
        r = urllib.request.Request(f'http://127.0.0.1:{rot_port}/api/v1/status')
        if token is not None:
            r.add_header('Authorization', 'Bearer ' + token)
        try:
            with urllib.request.urlopen(r, timeout=5) as resp:
                return resp.status
        except urllib.error.HTTPError as e:
            return e.code

    try:
        rot_up = False
        for _ in range(80):
            try:
                urllib.request.urlopen(f'http://127.0.0.1:{rot_port}/health', timeout=1)
                rot_up = True
                break
            except Exception:
                time.sleep(0.1)
        check('令牌文件启动的第二个实例可用旧令牌访问（tokenReloadable=true）',
              rot_up and rot_req('old-rotate-token') == 200 and rot_req('wrong') == 401)
        rot_token_file.write_text('new-rotate-token\n', encoding='utf-8')
        rot_proc.send_signal(signal.SIGHUP)
        switched = False
        for _ in range(30):
            if rot_req('new-rotate-token') == 200 and rot_req('old-rotate-token') == 401:
                switched = True
                break
            time.sleep(0.1)
        check('修改令牌文件并 SIGHUP 后：新令牌生效、旧令牌 401',
              switched, (rot_req('new-rotate-token'), rot_req('old-rotate-token')))
    finally:
        rot_proc.terminate()
        try:
            rot_proc.wait(timeout=3)
        except Exception:
            rot_proc.kill()

    # ---------- 鉴权失败限速（放在末尾，避免影响其它请求） ----------
    statuses = []
    for i in range(12):
        s_bad, h_bad, j_bad = req('GET', '/api/v1/status', token=f'bad-{i}')
        statuses.append(s_bad)
        if s_bad == 429:
            break
    s_lock, h_lock, j_lock = req('GET', '/api/v1/status')
    check('连续令牌失败超过阈值返回 429 与 Retry-After，锁定期间正确令牌也被限速',
          statuses.count(401) == 8 and statuses[-1] == 429 and s_lock == 429
          and j_lock.get('error') == 'too_many_attempts' and int(h_lock.get('Retry-After') or 0) > 0,
          (statuses, s_lock, h_lock.get('Retry-After')))

finally:
    proc.terminate()
    try:
        proc.wait(timeout=3)
    except Exception:
        proc.kill()
    feed_srv.shutdown()

# 进程退出：确认服务端未把令牌写进日志
try:
    err_out = proc.stderr.read() if proc.stderr else ''
except Exception:
    err_out = ''
check('服务日志不包含访问令牌', TOKEN not in err_out, err_out[-120:] if TOKEN in err_out else '')

print('失败项:', fails)
sys.exit(1 if fails else 0)
