# 测试 NAS 抓取脚本 tools/fetch_feeds.py：本地 fixture RSS/Atom/OPML 生成同步 JSON、清洗、去重与合并
import json
import os
import socket
import subprocess
import sys
import tempfile
import threading
import time
import http.server
from pathlib import Path

try:
    import fcntl
except ImportError:  # pragma: no cover
    fcntl = None

HERE = Path(__file__).resolve().parent
ROOT = HERE.parent
SCRIPT = ROOT / 'tools' / 'fetch_feeds.py'

fails = []


def check(name, cond, extra=''):
    print(('PASS' if cond else 'FAIL') + ' - ' + name + (f' | {extra}' if extra else ''))
    if not cond:
        fails.append(name)


RSS = '''<?xml version="1.0" encoding="UTF-8"?>
<rss version="2.0" xmlns:content="http://purl.org/rss/1.0/modules/content/" xmlns:dc="http://purl.org/dc/elements/1.1/">
<channel>
  <title>VOA Learning English</title>
  <link>https://learningenglish.voanews.com</link>
  <item>
    <title><![CDATA[Test Story One]]></title>
    <link>https://learningenglish.voanews.com/a/test-one/100.html</link>
    <guid>voa-100</guid>
    <pubDate>Fri, 18 Dec 2026 12:00:00 GMT</pubDate>
    <dc:creator>Anna Smith</dc:creator>
    <content:encoded><![CDATA[<p>First paragraph of the test story with plenty of words for reading.</p><p>Second paragraph &amp; more text; script tags should be removed.</p><script>alert("x")</script>]]></content:encoded>
  </item>
  <item>
    <title>Test Story Two</title>
    <link>https://learningenglish.voanews.com/a/test-two/101.html</link>
    <description><![CDATA[<p>Short second story body with a few words.</p>]]></description>
  </item>
</channel>
</rss>'''

ATOM = '''<?xml version="1.0" encoding="utf-8"?>
<feed xmlns="http://www.w3.org/2005/Atom">
  <title>NASA Science</title>
  <link href="https://science.nasa.gov/" rel="alternate" type="text/html"/>
  <entry>
    <title>NASA Telescope Update</title>
    <link rel="alternate" type="text/html" href="https://science.nasa.gov/telescope-update"/>
    <id>urn:uuid:nasa-1</id>
    <updated>2026-12-19T09:00:00Z</updated>
    <author><name>NASA Team</name></author>
    <summary>A short summary.</summary>
    <content type="html"><![CDATA[<p>NASA paragraph one about the telescope.</p><p>NASA paragraph two with details.</p>]]></content>
  </entry>
</feed>'''


class Quiet(http.server.SimpleHTTPRequestHandler):
    def log_message(self, *a):
        pass


def make_auth_handler(port_b, seen):
    class AuthHandler(http.server.BaseHTTPRequestHandler):
        def log_message(self, *a):
            pass

        def do_GET(self):
            if self.path == '/redir':
                self.send_response(302)
                self.send_header('Location', f'http://127.0.0.1:{port_b}/target.xml')
                self.end_headers()
                return
            if self.path != '/auth.xml':
                self.send_response(404)
                self.end_headers()
                return
            seen.append({k.lower(): v for k, v in self.headers.items()})
            if self.headers.get('Authorization') != 'Bearer secret-token' or self.headers.get('Cookie') != 'sid=abc123':
                self.send_response(401)
                self.send_header('WWW-Authenticate', 'Bearer')
                self.end_headers()
                self.wfile.write(b'unauthorized')
                return
            data = RSS.encode('utf-8')
            self.send_response(200)
            self.send_header('Content-Type', 'application/rss+xml; charset=utf-8')
            self.send_header('Content-Length', str(len(data)))
            self.end_headers()
            self.wfile.write(data)
    return AuthHandler


def make_target_handler(seen):
    class TargetHandler(http.server.BaseHTTPRequestHandler):
        def log_message(self, *a):
            pass

        def do_GET(self):
            seen.append({k.lower(): v for k, v in self.headers.items()})
            data = RSS.encode('utf-8')
            self.send_response(200)
            self.send_header('Content-Type', 'application/rss+xml; charset=utf-8')
            self.send_header('Content-Length', str(len(data)))
            self.end_headers()
            self.wfile.write(data)
    return TargetHandler


COMMERCIAL = '''<?xml version="1.0" encoding="UTF-8"?>
<rss version="2.0"><channel>
  <title>Daily Example</title>
  <link>https://example.com</link>
  <item>
    <title>Commercial Story</title>
    <link>https://example.com/news/1</link>
    <pubDate>Sat, 19 Dec 2026 08:00:00 GMT</pubDate>
    <description><![CDATA[<p>Commercial excerpt paragraph one with enough English words to read.</p><p>Second paragraph of the excerpt for reading practice.</p>]]></description>
  </item>
</channel></rss>'''

# 模拟真实源（如 science.nasa.gov/feed/）常见的不合规 XML：标签内属性之间缺少空格 + 控制字符 + CDATA 内裸 &
MALFORMED = '''<?xml version="1.0" encoding="UTF-8"?><rss version="2.0"
\txmlns:content="http://purl.org/rss/1.0/modules/content/"
\txmlns:atom="http://www.w3.org/2005/Atom"xmlns:dc="http://purl.org/dc/elements/1.1/">
<channel><title>Malformed Feed</title><link>https://example.com</link>
  <item>
    <title>Repaired Story</title>
    <link>https://example.com/repaired</link>
    <pubDate>Sun, 20 Dec 2026 08:00:00 GMT</pubDate>
    <description><![CDATA[<p>Body with A & B inside CDATA kept as text and enough English words for reading.</p>]]></description>
  </item>
</channel></rss>'''

with tempfile.TemporaryDirectory() as td:
    td = Path(td)
    (td / 'rss.xml').write_text(RSS, encoding='utf-8')
    (td / 'atom.xml').write_text(ATOM, encoding='utf-8')
    (td / 'commercial.xml').write_text(COMMERCIAL, encoding='utf-8')
    (td / 'malformed.xml').write_text(MALFORMED, encoding='utf-8')

    srv = http.server.ThreadingHTTPServer(('127.0.0.1', 0), lambda *a, **k: Quiet(*a, directory=str(td), **k))
    port = srv.server_address[1]
    threading.Thread(target=srv.serve_forever, daemon=True).start()
    try:
        (td / 'feeds.opml').write_text(f'''<?xml version="1.0"?>
<opml version="2.0"><head><title>Feeds</title></head><body>
  <outline text="News">
    <outline text="VOA" xmlUrl="http://127.0.0.1:{port}/rss.xml"/>
  </outline>
  <outline text="Science">
    <outline text="NASA" xmlUrl="http://127.0.0.1:{port}/atom.xml"/>
  </outline>
</body></opml>''', encoding='utf-8')

        def run(args):
            return subprocess.run([sys.executable, str(SCRIPT)] + args, capture_output=True, text=True, timeout=60)

        r = run(['--feed', (td / 'rss.xml').as_uri(), '--section', 'news', '--out', str(td / 'dry.json'), '--dry-run'])
        check('dry-run 成功且不写文件', r.returncode == 0 and 'dry-run' in r.stdout, r.stdout.strip()[-80:])
        check('dry-run 未生成文件', not (td / 'dry.json').exists())

        out = td / 'news.json'
        r = run(['--feed', (td / 'rss.xml').as_uri(), '--section', 'news', '--out', str(out), '--limit', '5'])
        check('RSS file:// 抓取写入成功', r.returncode == 0 and out.exists(), (r.stdout + r.stderr).strip()[-120:])
        data = json.loads(out.read_text(encoding='utf-8'))
        arts = data.get('articles', [])
        check('输出结构符合同步约定', data.get('version') == 1 and data.get('section') == 'news' and isinstance(arts, list), list(data.keys()))
        check('抓到 2 篇且来源/许可正确', len(arts) == 2 and arts[0]['source'] == 'VOA Learning English' and arts[0]['license'] == 'public-domain', [(a["title"], a["license"]) for a in arts])
        a0 = next((a for a in arts if a['title'] == 'Test Story One'), None)
        check('正文清洗掉 HTML 与 script', a0 is not None and len(a0['body']) == 2 and not any('<' in p or 'alert' in p for p in a0['body']), a0['body'] if a0 else None)
        meta_ok = bool(a0) and a0['author'] == 'Anna Smith' and a0['publishedDate'] == '2026-12-18' and a0['sourceUrl'].endswith('/100.html')
        check('作者/日期/链接字段完整', meta_ok, {k: a0.get(k) for k in ('author', 'publishedDate', 'sourceUrl')} if a0 else None)

        # 去重合并：相同源不新增
        r = run(['--feed', (td / 'rss.xml').as_uri(), '--section', 'news', '--out', str(out), '--merge'])
        data2 = json.loads(out.read_text(encoding='utf-8'))
        check('--merge 重复抓取不新增', r.returncode == 0 and len(data2['articles']) == 2, len(data2['articles']))

        # 再合并 Atom 源，新增 1 篇
        r = run(['--feed', f'http://127.0.0.1:{port}/atom.xml', '--section', 'news', '--out', str(out), '--merge'])
        data3 = json.loads(out.read_text(encoding='utf-8'))
        check('--merge 合并新源新增 1 篇', r.returncode == 0 and len(data3['articles']) == 3 and any(a['title'] == 'NASA Telescope Update' for a in data3['articles']), [a['title'] for a in data3['articles']])
        check('按发布日期倒序', data3['articles'][0]['publishedDate'] >= data3['articles'][-1]['publishedDate'], [a['publishedDate'] for a in data3['articles']])

        # OPML 抓取 science 板块
        sci = td / 'science.json'
        r = run(['--opml', str(td / 'feeds.opml'), '--section', 'science', '--out', str(sci), '--max', '2'])
        check('OPML 抓取成功', r.returncode == 0 and sci.exists(), (r.stdout + r.stderr).strip()[-120:])
        sd = json.loads(sci.read_text(encoding='utf-8'))
        check('science 板块与上限 2 生效', sd.get('section') == 'science' and len(sd['articles']) == 2 and all(a['section'] == 'science' for a in sd['articles']), (sd.get('section'), len(sd['articles'])))
        check('NASA 科学源许可自动判为公有领域', any(a['license'] == 'public-domain' for a in sd['articles']), [(a['license'], a['source']) for a in sd['articles']])

        # --config 多输出组：逐源许可/来源、相对 out/opml、组内 limit/max
        cfg = {
            'outputs': [
                {
                    'out': 'cfg_news.json', 'section': 'news', 'merge': True,
                    'feeds': [
                        {'url': (td / 'rss.xml').as_uri(), 'license': 'public-domain', 'limit': 1},
                        {'url': f'http://127.0.0.1:{port}/commercial.xml', 'license': 'personal', 'source': 'Daily Example', 'limit': 5},
                    ],
                },
                {'out': 'cfg_science.json', 'section': 'science', 'opml': 'feeds.opml', 'max': 1},
            ],
        }
        (td / 'feeds.json').write_text(json.dumps(cfg, ensure_ascii=False), encoding='utf-8')
        r = run(['--config', str(td / 'feeds.json')])
        check('--config 一次运行多输出组成功', r.returncode == 0 and (td / 'cfg_news.json').exists() and (td / 'cfg_science.json').exists(), (r.stdout + r.stderr).strip()[-120:])
        cn = json.loads((td / 'cfg_news.json').read_text(encoding='utf-8'))
        titles = [a['title'] for a in cn['articles']]
        check('配置组逐源 limit 生效（VOA 仅 1 篇）', 'Test Story One' in titles and 'Test Story Two' not in titles, titles)
        comm = next((a for a in cn['articles'] if a['title'] == 'Commercial Story'), None)
        check('配置逐源 source/license 覆盖生效', comm is not None and comm['license'] == 'personal' and comm['source'] == 'Daily Example', (comm or {}).get('license'))
        cs = json.loads((td / 'cfg_science.json').read_text(encoding='utf-8'))
        check('配置组 opml 相对路径与 max 生效', cs['section'] == 'science' and len(cs['articles']) == 1 and cs['articles'][0]['license'] == 'public-domain', [(a['title'], a['license']) for a in cs['articles']])

        # 无参数错误提示
        r = run([])
        check('无订阅源时返回用法提示（退出码 2）', r.returncode == 2 and '--feed' in (r.stdout + r.stderr), r.returncode)

        # 登录态 / 个人 Token 订阅：feeds[].headers（Authorization / Cookie）
        seen_auth = []
        seen_redirect = []
        target_srv = http.server.ThreadingHTTPServer(('127.0.0.1', 0), make_target_handler(seen_redirect))
        port_b = target_srv.server_address[1]
        threading.Thread(target=target_srv.serve_forever, daemon=True).start()
        auth_srv = http.server.ThreadingHTTPServer(('127.0.0.1', 0), make_auth_handler(port_b, seen_auth))
        port_a = auth_srv.server_address[1]
        threading.Thread(target=auth_srv.serve_forever, daemon=True).start()
        try:
            personal_cfg = {
                'outputs': [
                    {
                        'out': 'personal.json', 'section': 'news', 'merge': True,
                        'feeds': [
                            {
                                'url': f'http://127.0.0.1:{port_a}/auth.xml', 'source': 'Private Feed', 'license': 'personal',
                                'limit': 5,
                                'headers': {
                                    'Authorization': 'Bearer secret-token',
                                    'Cookie': 'sid=abc123',
                                    'X-Test': 'ok\r\nX-Injected: 1',
                                },
                            },
                            {
                                'url': f'http://127.0.0.1:{port_a}/auth.xml', 'source': 'Private Feed', 'license': 'personal',
                                'limit': 5,
                            },
                        ],
                    },
                    {
                        'out': 'redirect.json', 'section': 'news', 'merge': True,
                        'feeds': [
                            {
                                'url': f'http://127.0.0.1:{port_a}/redir', 'source': 'Redirect Feed', 'license': 'personal',
                                'limit': 5,
                                'headers': {'Authorization': 'Bearer redirect-secret', 'Cookie': 'sid=redirect'},
                            },
                        ],
                    },
                ],
            }
            (td / 'personal_cfg.json').write_text(json.dumps(personal_cfg, ensure_ascii=False), encoding='utf-8')
            r = run(['--config', str(td / 'personal_cfg.json')])
            p_out = td / 'personal.json'
            pdata = json.loads(p_out.read_text(encoding='utf-8')) if p_out.exists() else {}
            check('带请求头的订阅源抓取成功（Authorization + Cookie）',
                  r.returncode == 0 and len(pdata.get('articles', [])) == 2 and pdata.get('stats', {}).get('feedsOk') == 1,
                  (r.stdout + r.stderr).strip()[-140:])
            check('缺少凭据的订阅源 401 失败但不影响其它源与输出组',
                  pdata.get('stats', {}).get('feedsFail') == 1 and 'HTTP 401（需要登录态或凭据已失效' in r.stderr,
                  pdata.get('stats'))
            check('请求头含 CR/LF 被丢弃且不注入额外头',
                  '格式无效' in r.stderr and seen_auth and 'x-injected' not in seen_auth[-1] and 'x-test' not in seen_auth[-1],
                  seen_auth[-1] if seen_auth else None)
            check('日志不泄露凭据（输出文件不含 token/cookie 除外配置）', 'secret-token' not in (r.stdout + r.stderr))
            rdata = json.loads((td / 'redirect.json').read_text(encoding='utf-8')) if (td / 'redirect.json').exists() else {}
            check('跨域名重定向仍可抓取文章', len(rdata.get('articles', [])) == 2, rdata.get('stats'))
            rh = seen_redirect[0] if seen_redirect else {}
            check('跨域名重定向剥离 Authorization / Cookie',
                  bool(seen_redirect) and 'authorization' not in rh and 'cookie' not in rh and 'user-agent' in rh,
                  {k: ('***' if k in ('authorization', 'cookie') else v) for k, v in rh.items()})
        finally:
            auth_srv.shutdown()
            target_srv.shutdown()

        # ==================== 方案 B：XML 容错 / --vocab-dir / 新增报告 ====================
        r = run(['--feed', (td / 'malformed.xml').as_uri(), '--section', 'science', '--out', str(td / 'repaired.json')])
        rep = json.loads((td / 'repaired.json').read_text(encoding='utf-8')) if (td / 'repaired.json').exists() else {}
        rep_a = (rep.get('articles') or [{}])[0]
        check('属性缺空格/控制字符/裸 & 的不合规 XML 可容错解析',
              r.returncode == 0 and rep_a.get('title') == 'Repaired Story' and 'A & B' in ' '.join(rep_a.get('body', [])),
              (r.stdout + r.stderr).strip()[-120:])
        check('容错修复不改动 CDATA 文本', len(rep.get('articles') or []) == 1 and 'A & B inside CDATA kept' in ' '.join(rep_a.get('body', [])),
              rep_a.get('body'))

        # --vocab-dir：相对 out 直接写进词海目录
        web = td / 'web'
        web.mkdir()
        r = run(['--feed', (td / 'rss.xml').as_uri(), '--section', 'news', '--out', 'news.json',
                 '--vocab-dir', str(web), '--merge'])
        pv = json.loads((web / 'news.json').read_text(encoding='utf-8')) if (web / 'news.json').exists() else {}
        check('--vocab-dir 把相对 out 写入词海目录',
              r.returncode == 0 and len(pv.get('articles', [])) == 2,
              (r.stdout + r.stderr).strip()[-100:])
        check('--vocab-dir 输出位置出现在日志中', str(web / 'news.json') in r.stdout, r.stdout.strip()[-100:])
        r = run(['--feed', (td / 'rss.xml').as_uri(), '--out', 'news.json', '--vocab-dir', str(td / 'no-such-web')])
        check('--vocab-dir 不存在时明确报错（退出码 2）',
              r.returncode == 2 and '词海目录不存在' in r.stderr, r.stderr.strip()[-80:])

        # 配置 vocabDir（相对配置文件目录）+ report（本次新增条目）
        cfg_dir = td / 'cfg'
        cfg_dir.mkdir()
        planb_cfg = {
            'vocabDir': '../web',
            'report': 'new-items.json',
            'outputs': [
                {'out': 'planb_news.json', 'section': 'news', 'merge': True,
                 'feeds': [{'url': (td / 'rss.xml').as_uri(), 'license': 'public-domain', 'limit': 5}]},
                {'out': 'planb_science.json', 'section': 'science', 'merge': True,
                 'feeds': [{'url': (td / 'atom.xml').as_uri(), 'limit': 5}]},
            ],
        }
        (cfg_dir / 'feeds.json').write_text(json.dumps(planb_cfg, ensure_ascii=False), encoding='utf-8')
        r = run(['--config', str(cfg_dir / 'feeds.json')])
        report_path = cfg_dir / 'new-items.json'
        report = json.loads(report_path.read_text(encoding='utf-8')) if report_path.exists() else {}
        check('配置 vocabDir 相对配置文件解析并写入词海目录',
              r.returncode == 0 and (web / 'planb_news.json').exists() and (web / 'planb_science.json').exists(),
              (r.stdout + r.stderr).strip()[-120:])
        check('report 记录本次新增条目与分组统计',
              report.get('newCount') == 3 and len(report.get('new', [])) == 3
              and [g.get('new') for g in report.get('groups', [])] == [2, 1],
              {k: report.get(k) for k in ('newCount', 'groups')})
        n0 = next((x for x in report.get('new', []) if x.get('title') == 'Test Story One'), {})
        check('report 条目包含标题/来源/链接/摘要/许可/板块',
              n0.get('section') == 'news' and n0.get('source') == 'VOA Learning English'
              and n0.get('url', '').endswith('/100.html') and n0.get('license') == 'public-domain'
              and 'First paragraph' in n0.get('summary', '') and bool(n0.get('published')),
              n0)

        # 第二次运行：无新增 → report 空列表，文章不重复
        r = run(['--config', str(cfg_dir / 'feeds.json')])
        report2 = json.loads(report_path.read_text(encoding='utf-8'))
        pn = json.loads((web / 'planb_news.json').read_text(encoding='utf-8'))
        check('重复运行无新增：report.new 为空且 newCount=0',
              r.returncode == 0 and report2.get('newCount') == 0 and report2.get('new') == []
              and all(g.get('new') == 0 for g in report2.get('groups', [])),
              (report2.get('newCount'), report2.get('groups')))
        check('重复运行文章数量不变（去重）', len(pn.get('articles', [])) == 2, len(pn.get('articles', [])))

        # 新增一个订阅源：report 只列出新增的那 1 篇
        planb_cfg['outputs'][0]['feeds'].append({'url': f'http://127.0.0.1:{port}/commercial.xml', 'license': 'personal', 'source': 'Daily Example', 'limit': 5})
        (cfg_dir / 'feeds.json').write_text(json.dumps(planb_cfg, ensure_ascii=False), encoding='utf-8')
        r = run(['--config', str(cfg_dir / 'feeds.json')])
        report3 = json.loads(report_path.read_text(encoding='utf-8'))
        pn3 = json.loads((web / 'planb_news.json').read_text(encoding='utf-8'))
        check('再次运行只报告新增的 1 篇', report3.get('newCount') == 1 and [x.get('title') for x in report3.get('new', [])] == ['Commercial Story'],
              [x.get('title') for x in report3.get('new', [])])
        check('新增条目合并进词海 JSON 且保留来源/许可',
              len(pn3.get('articles', [])) == 3 and any(a.get('title') == 'Commercial Story' and a.get('license') == 'personal' and a.get('source') == 'Daily Example' for a in pn3['articles']),
              [(a.get('title'), a.get('license')) for a in pn3.get('articles', [])])

        # CLI --report（无配置）+ dry-run 不写报告
        cli_report = td / 'cli-report.json'
        r = run(['--feed', (td / 'rss.xml').as_uri(), '--vocab-dir', str(web), '--out', 'cli_news.json', '--merge', '--report', str(cli_report)])
        cr = json.loads(cli_report.read_text(encoding='utf-8')) if cli_report.exists() else {}
        check('命令行 --report 写出新增条目', r.returncode == 0 and cr.get('newCount') == 2 and cr.get('groups', [{}])[0].get('out') == str(web / 'cli_news.json'),
              (cr.get('newCount'), cr.get('groups')))
        dry_report = td / 'dry-report.json'
        r = run(['--feed', (td / 'rss.xml').as_uri(), '--dry-run', '--report', str(dry_report)])
        check('--dry-run 不写报告文件', r.returncode == 0 and not dry_report.exists())
        bad_cfg = {'vocabDir': '../missing-web', 'outputs': [{'out': 'x.json', 'feeds': [(td / 'rss.xml').as_uri()]}]}
        (cfg_dir / 'bad.json').write_text(json.dumps(bad_cfg, ensure_ascii=False), encoding='utf-8')
        r = run(['--config', str(cfg_dir / 'bad.json')])
        check('配置 vocabDir 不存在时明确报错（退出码 2）',
              r.returncode == 2 and 'vocabDir' in r.stderr and '不存在' in r.stderr, r.stderr.strip()[-100:])

        # ==================== 稳定性：跨进程锁 / 降级退出码 / 5xx 重试 ====================
        if fcntl is not None:
            lock_out = td / 'locked.json'
            lock_path = str(lock_out) + '.lock'
            lfd = os.open(lock_path, os.O_CREAT | os.O_RDWR, 0o600)
            fcntl.flock(lfd, fcntl.LOCK_EX | fcntl.LOCK_NB)
            p = subprocess.Popen(
                [sys.executable, str(SCRIPT), '--feed', (td / 'rss.xml').as_uri(), '--out', str(lock_out)],
                stdout=subprocess.PIPE, stderr=subprocess.PIPE, text=True,
            )
            try:
                time.sleep(0.7)
                waited = p.poll() is None and not lock_out.exists()
                fcntl.flock(lfd, fcntl.LOCK_UN)
            finally:
                os.close(lfd)
                try:
                    p.communicate(timeout=20)
                except Exception:
                    p.kill()
            check('写入持有跨进程文件锁：锁被占用时等待，释放后才落盘',
                  waited and p.returncode == 0 and lock_out.exists(), (waited, p.returncode))
        else:
            print('SKIP - 跨进程文件锁（当前平台无 fcntl）')

        # 全部源失败：保留旧文件、退出码 3、报告 degraded/failedFeeds
        deg_out = td / 'degraded.json'
        r = run(['--feed', (td / 'rss.xml').as_uri(), '--section', 'news', '--out', str(deg_out)])
        before = deg_out.read_bytes() if deg_out.exists() else b''
        ds = socket.socket(); ds.bind(('127.0.0.1', 0)); dead_port = ds.getsockname()[1]; ds.close()
        deg_rep = td / 'degraded-report.json'
        r = run(['--feed', f'http://127.0.0.1:{dead_port}/missing.xml', '--section', 'news', '--out', str(deg_out),
                 '--timeout', '1', '--retries', '0', '--report', str(deg_rep)])
        after = deg_out.read_bytes() if deg_out.exists() else b''
        drep = json.loads(deg_rep.read_text(encoding='utf-8')) if deg_rep.exists() else {}
        check('全部订阅源失败时保留旧文件并返回降级退出码 3',
              r.returncode == 3 and before == after and '[degraded]' in r.stderr,
              (r.returncode, r.stderr.strip().splitlines()[-1] if r.stderr.strip() else ''))
        check('降级报告标记 degraded/failedFeeds、新增为 0、分组 code=3',
              drep.get('degraded') is True and drep.get('newCount') == 0 and len(drep.get('failedFeeds', [])) == 1
              and (drep.get('groups') or [{}])[0].get('code') == 3 and len((drep.get('groups') or [{}])[0].get('failedFeeds', [])) == 1,
              {k: drep.get(k) for k in ('degraded', 'newCount', 'failedFeeds')})

        # 5xx 自动重试 1 次
        flaky_hits = []

        class FlakyHandler(http.server.BaseHTTPRequestHandler):
            def log_message(self, *a):
                pass

            def do_GET(self):
                flaky_hits.append(self.path)
                if len(flaky_hits) == 1:
                    self.send_response(503)
                    self.send_header('Content-Length', '0')
                    self.end_headers()
                    return
                data = RSS.encode('utf-8')
                self.send_response(200)
                self.send_header('Content-Type', 'application/rss+xml; charset=utf-8')
                self.send_header('Content-Length', str(len(data)))
                self.end_headers()
                self.wfile.write(data)

        flaky_srv = http.server.ThreadingHTTPServer(('127.0.0.1', 0), FlakyHandler)
        flaky_port = flaky_srv.server_address[1]
        threading.Thread(target=flaky_srv.serve_forever, daemon=True).start()
        try:
            flaky_out = td / 'flaky.json'
            r = run(['--feed', f'http://127.0.0.1:{flaky_port}/rss.xml', '--out', str(flaky_out),
                     '--retries', '1', '--timeout', '5'])
            check('HTTP 503 自动重试 1 次后抓取成功',
                  r.returncode == 0 and len(flaky_hits) == 2 and flaky_out.exists(),
                  (r.returncode, len(flaky_hits), r.stderr.strip()[-80:]))
        finally:
            flaky_srv.shutdown()
    finally:
        srv.shutdown()

print('失败项:', fails)
sys.exit(1 if fails else 0)
