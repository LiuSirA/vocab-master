#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""词海 · 阅读板块 NAS 定时同步脚本（仅用 Python 3 标准库）

功能：抓取 RSS/Atom 订阅源（VOA Learning English、NASA 等），清洗 HTML 为正文字段，
生成应用「英语新闻 / 科技科普」板块可同步的 news.json / science.json。

用法示例：
  # 1) 推荐：用配置一次抓取 news.json + science.json（可逐源设来源/许可/篇数）
  python3 fetch_feeds.py --config feeds.json

  # 2) 直接抓取 VOA Learning English 示例源（请先在浏览器确认 RSS 地址可用）
  python3 fetch_feeds.py --voa --section news --out news.json --merge

  # 3) 抓取你自己的订阅源 / OPML 导出文件
  python3 fetch_feeds.py --feed https://example.com/rss.xml --section science --out science.json --merge
  python3 fetch_feeds.py --opml feeds.opml --section news --out news.json --merge

  # 4) 本地测试（file:// 可用）
  python3 fetch_feeds.py --feed file:///tmp/sample.rss --section news --out /tmp/news.json --dry-run

  # 5) 方案 B（WorkBuddy 定时任务）：直接写入词海目录并输出本次新增报告
  python3 fetch_feeds.py --config feeds.planb.json --timeout 12

  --vocab-dir / 配置 vocabDir：相对 out 路径写入词海 Web 目录（index.html 所在目录）；
  --report / 配置 report：把本次新增条目写到 JSON（空列表也会写），供自动化生成简报/推送。

定时任务（群晖/威联通 NAS，每天 07:30 抓取；配置与输出可放同目录）：
  30 7 * * * cd /volume1/web/vocab && /usr/bin/python3 fetch_feeds.py --config feeds.json >> fetch.log 2>&1

配置示例见同目录 feeds.example.json（VOA/NASA 等）、feeds.commercial.example.json（商业媒体官方 RSS，
仅限个人学习，须逐源核实许可与条款）与 feeds.personal.example.json（登录态 / 个人 Token 订阅示例）。
脚本只抓取订阅源提供的内容，不绕过登录/付费墙/反爬，也不做账号密码自动登录。

登录态支持：配置中 feeds[].headers 可传自定义请求头（如 Authorization / Cookie），仅用于你已合法订阅、
能正常访问的 RSS/Atom 源；凭据只存在于你的 NAS 配置文件（建议放 Web 根目录之外并 chmod 600）。
跨域名重定向时脚本会自动剥离 Authorization / Cookie，避免把凭据带给第三方主机。

版权：VOA Learning English 文本/音频属美国政府作品（公有领域），转载须注明 learningenglish.voanews.com；
配图可能来自 AP/Reuters 等第三方，不在本脚本抓取范围内。其它来源请遵守各自许可，输出仅供个人学习。
"""
import argparse
import concurrent.futures
import contextlib
import datetime
import email.utils
import hashlib
import html
import json
import os
import re
import sys
import time
import urllib.error
import urllib.request
from html.parser import HTMLParser
from urllib.parse import urlparse, urlunparse
import xml.etree.ElementTree as ET

try:
    import fcntl  # POSIX 跨进程文件锁；Windows 下降级为无锁
except ImportError:  # pragma: no cover
    fcntl = None

DEFAULT_WORKERS = 4
DEFAULT_RETRIES = 1

VOA_FEEDS = [
    ('VOA Learning English · Everyday Grammar', 'https://learningenglish.voanews.com/podcast/?zoneId=4456'),
    ('VOA Learning English · Ask a Teacher', 'https://learningenglish.voanews.com/podcast/?zoneId=5535'),
]

BLOCK_TAGS = {'p', 'div', 'section', 'article', 'h1', 'h2', 'h3', 'h4', 'h5', 'h6', 'li', 'ul', 'ol',
              'blockquote', 'tr', 'table', 'figure', 'figcaption', 'header', 'footer', 'pre'}

# 凭据类请求头：跨域名重定向时剥离，避免泄露给第三方主机
SENSITIVE_HEADERS = {'authorization', 'cookie', 'proxy-authorization'}
HEADER_NAME_RE = re.compile(r"^[!#$%&'*+.^_`|~0-9A-Za-z-]+$")
FORBIDDEN_HEADERS = {'host', 'content-length', 'transfer-encoding', 'connection'}


class _SafeRedirectHandler(urllib.request.HTTPRedirectHandler):
    """跨域名重定向时去掉 Authorization / Cookie 等凭据头。"""

    def redirect_request(self, req, fp, code, msg, headers, newurl):
        new = super().redirect_request(req, fp, code, msg, headers, newurl)
        if new is None:
            return None
        old_host = (urlparse(req.full_url).netloc or '').lower()
        new_host = (urlparse(new.full_url).netloc or '').lower()
        if old_host != new_host:
            for attr in ('headers', 'unredirected_hdrs'):
                hdrs = getattr(new, attr, None)
                if isinstance(hdrs, dict):
                    setattr(new, attr, {k: v for k, v in hdrs.items() if k.lower() not in SENSITIVE_HEADERS})
        return new


class _HTMLText(HTMLParser):
    def __init__(self):
        super().__init__(convert_charrefs=True)
        self.parts = []
        self.skip = 0

    def handle_starttag(self, tag, attrs):
        t = tag.lower()
        if t in ('script', 'style', 'noscript', 'template'):
            self.skip += 1
        elif self.skip:
            return
        elif t == 'br':
            self.parts.append('\n')
        elif t in BLOCK_TAGS:
            self.parts.append('\n')

    def handle_startendtag(self, tag, attrs):
        if tag.lower() == 'br':
            self.parts.append('\n')

    def handle_endtag(self, tag):
        t = tag.lower()
        if t in ('script', 'style', 'noscript', 'template'):
            if self.skip:
                self.skip -= 1
        elif self.skip:
            return
        elif t in BLOCK_TAGS:
            self.parts.append('\n\n')

    def handle_data(self, data):
        if not self.skip:
            self.parts.append(data)


def strip_html(raw):
    """HTML → 纯文本（保留换行分段）。"""
    if not raw:
        return ''
    s = str(raw)
    s = re.sub(r'<!\[CDATA\[([\s\S]*?)\]\]>', r'\1', s)
    parser = _HTMLText()
    try:
        parser.feed(s)
        parser.close()
        text = ''.join(parser.parts)
    except Exception:
        text = html.unescape(re.sub(r'<[^>]+>', ' ', s))
    text = html.unescape(text)
    # 处理 RSS 中把 HTML 转义了两层的情况
    if re.search(r'</?(p|div|br|span|a|strong|em|h[1-6]|li|ul|ol)\b', text, re.I):
        p2 = _HTMLText()
        try:
            p2.feed(text)
            p2.close()
            text = ''.join(p2.parts)
            text = html.unescape(text)
        except Exception:
            pass
    return text.replace('\xa0', ' ').replace('\r\n', '\n').replace('\r', '\n')


def html_to_paragraphs(raw):
    text = strip_html(raw)
    out = []
    for line in text.split('\n'):
        line = re.sub(r'[ \t\f\v]+', ' ', line).strip()
        if line:
            out.append(line)
    return out


def inline_text(raw):
    s = strip_html(raw)
    return re.sub(r'\s+', ' ', s).strip()


def lname(tag):
    return str(tag).split('}')[-1].lower()


def elem_inner(el):
    parts = [el.text or '']
    for c in list(el):
        parts.append(ET.tostring(c, encoding='unicode'))
    return ''.join(parts)


def find_child(el, names):
    wanted = {str(n).lower() for n in names}
    for c in list(el):
        if lname(c.tag) in wanted:
            return c
    return None


def child_text(el, names):
    c = find_child(el, names)
    if c is None:
        return ''
    return ''.join(c.itertext()).strip()


def child_raw(el, names):
    c = find_child(el, names)
    if c is None:
        return ''
    return elem_inner(c)


def parse_date(s):
    s = (s or '').strip()
    if not s:
        return '', 0
    dt = None
    try:
        dt = email.utils.parsedate_to_datetime(s)
    except Exception:
        dt = None
    if dt is None:
        try:
            dt = datetime.datetime.fromisoformat(s.replace('Z', '+00:00'))
        except Exception:
            m = re.match(r'^(\d{4})[-/](\d{1,2})[-/](\d{1,2})', s)
            if m:
                try:
                    dt = datetime.datetime(int(m.group(1)), int(m.group(2)), int(m.group(3)), tzinfo=datetime.timezone.utc)
                except Exception:
                    dt = None
    if dt is None:
        return '', 0
    if dt.tzinfo is None:
        dt = dt.replace(tzinfo=datetime.timezone.utc)
    dt = dt.astimezone(datetime.timezone.utc)
    return dt.strftime('%Y-%m-%d'), int(dt.timestamp())


def pick_link(el):
    # RSS: <link>https://…</link>；Atom: <link rel="alternate" href="…"/>
    text_link = ''
    atom_best = ''
    atom_any = ''
    for c in list(el):
        if lname(c.tag) != 'link':
            continue
        href = (c.attrib.get('href') or '').strip()
        rel = (c.attrib.get('rel') or '').strip().lower()
        typ = (c.attrib.get('type') or '').strip().lower()
        if href:
            if href.startswith(('http://', 'https://')):
                if rel == 'alternate' and (not typ or 'html' in typ):
                    atom_best = atom_best or href
                elif not rel and (not typ or 'html' in typ):
                    atom_best = atom_best or href
                elif rel not in ('enclosure', 'self', 'replies'):
                    atom_any = atom_any or href
        else:
            t = ''.join(c.itertext()).strip()
            if t.startswith(('http://', 'https://')):
                text_link = text_link or t
    return text_link or atom_best or atom_any


XML_CTRL_RE = re.compile(r'[\x00-\x08\x0b\x0c\x0e-\x1f]')
XML_TAG_RE = re.compile(r'<[^>]+>')
XML_ATTR_GAP_RE = re.compile(r'(["\'])(?=[A-Za-z_][A-Za-z0-9_.:-]*\s*=)')
XML_BARE_AMP_RE = re.compile(r'&(?!(?:[A-Za-z][A-Za-z0-9]{1,8}|#\d+|#x[0-9A-Fa-f]+);)')


def repair_xml(text):
    """容错修复常见不合规订阅 XML：控制字符、标签内属性间缺空格、裸 &（CDATA 内不改）。"""
    s = XML_CTRL_RE.sub('', text)
    s = XML_TAG_RE.sub(lambda m: XML_ATTR_GAP_RE.sub(r'\1 ', m.group(0)), s)
    try:
        ET.fromstring(s)
        return s
    except ET.ParseError:
        pass
    parts = re.split(r'(<!\[CDATA\[[\s\S]*?\]\]>)', s)
    for i in range(0, len(parts), 2):
        parts[i] = XML_BARE_AMP_RE.sub('&amp;', parts[i])
    return ''.join(parts)


def parse_feed_text(xml_text, limit=8):
    """解析 RSS 2.0 / Atom，返回 (feed_info, items)。"""
    text = (xml_text or '').lstrip('\ufeff').strip()
    if not text:
        raise ValueError('内容为空')
    try:
        root = ET.fromstring(text)
    except ET.ParseError as e:
        try:
            root = ET.fromstring(repair_xml(text))
        except ET.ParseError:
            raise ValueError(f'XML 解析失败：{e}')
    rname = lname(root.tag)
    if rname == 'feed':
        feed_el = root
        item_els = [c for c in list(root) if lname(c.tag) == 'entry']
    elif rname == 'rss':
        feed_el = find_child(root, ['channel']) or root
        item_els = [c for c in list(feed_el) if lname(c.tag) == 'item']
    else:
        # RDF / 其它：按 channel/item 直接子节点或递归查找
        feed_el = find_child(root, ['channel']) or root
        item_els = [c for c in list(root) if lname(c.tag) == 'item'] or [c for c in list(feed_el) if lname(c.tag) == 'item']
    if not item_els:
        raise ValueError('未找到 RSS item 或 Atom entry')
    feed_title = inline_text(child_text(feed_el, ['title']))[:160]
    feed_link = pick_link(feed_el)
    items = []
    for el in item_els:
        title = inline_text(''.join((find_child(el, ['title']).itertext() if find_child(el, ['title']) is not None else [])))[:300]
        link = pick_link(el)
        guid = child_text(el, ['guid', 'id'])[:500]
        content_raw = ''
        for nm in ('encoded', 'content', 'description', 'summary', 'body'):
            content_raw = child_raw(el, [nm])
            if inline_text(content_raw):
                break
        body = html_to_paragraphs(content_raw)
        if not body:
            desc_raw = child_raw(el, ['description', 'summary'])
            body = html_to_paragraphs(desc_raw)
        desc_raw = child_raw(el, ['description', 'summary', 'subtitle'])
        summary = inline_text(desc_raw)[:240]
        if len(summary) >= 240:
            summary = summary[:240] + '…'
        if not summary and body:
            summary = body[0][:140]
        author_el = find_child(el, ['creator', 'author', 'itunes:author'])
        author = ''
        if author_el is not None:
            name_el = find_child(author_el, ['name'])
            author = inline_text(''.join(name_el.itertext()) if name_el is not None else ''.join(author_el.itertext()))
        author = author[:80]
        pub_raw = ''
        for nm in ('pubDate', 'published', 'updated', 'date'):
            pub_raw = child_text(el, [nm])
            if pub_raw:
                break
        pub_iso, _ts = parse_date(pub_raw)
        cats = []
        for c in list(el):
            if lname(c.tag) == 'category':
                ct = inline_text(''.join(c.itertext()))[:40]
                if ct and ct not in cats:
                    cats.append(ct)
        source_tag = child_text(el, ['source'])[:120]
        body_text_len = len(' '.join(body))
        items.append({
            'title': title or '未命名文章',
            'sourceUrl': link,
            'guid': guid,
            'author': author,
            'published': pub_iso or pub_raw[:40],
            'publishedDate': pub_iso,
            'summary': summary,
            'body': body,
            'partial': 0 < body_text_len < 420,
            'categories': cats,
            'source': source_tag or feed_title,
            '_word_count': len(re.findall(r"[A-Za-z]+(?:['’\-][A-Za-z]+)*", ' '.join(body))),
        })
        if len(items) >= limit:
            break
    items = [it for it in items if it['body'] and it['_word_count'] > 0]
    return {'title': feed_title, 'link': feed_link}, items


def parse_opml_text(text):
    root = ET.fromstring((text or '').lstrip('\ufeff'))
    feeds = []
    seen = set()

    def walk(el, cat):
        for child in list(el):
            if lname(child.tag) != 'outline':
                walk(child, cat)
                continue
            xml_url = (child.attrib.get('xmlUrl') or child.attrib.get('xmlurl') or '').strip()
            title = (child.attrib.get('title') or child.attrib.get('text') or '').strip()
            if xml_url and xml_url.startswith(('http://', 'https://')) and xml_url not in seen:
                seen.add(xml_url)
                feeds.append({'title': title or xml_url, 'xmlUrl': xml_url, 'category': ' / '.join(cat)})
            if not xml_url:
                walk(child, cat + ([title] if title else []))
            else:
                walk(child, cat)

    walk(root, [])
    return feeds


def fetch_text(url, timeout=20, headers=None):
    if url.startswith('file://'):
        path = urllib.request.url2pathname(urlparse(url).path)
        with open(path, 'rb') as f:
            data = f.read(5 * 1024 * 1024)
        return data.decode('utf-8', errors='replace')
    req = urllib.request.Request(url, headers={
        'User-Agent': 'Mozilla/5.0 (compatible; CihaiVocabFeedFetcher/1.0; personal study)',
        'Accept': 'application/rss+xml, application/atom+xml, application/xml, text/xml, */*',
    })
    for k, v in (headers or {}).items():
        req.add_header(k, v)
    opener = urllib.request.build_opener(_SafeRedirectHandler())
    try:
        with opener.open(req, timeout=timeout) as resp:
            data = resp.read(5 * 1024 * 1024)
            charset = resp.headers.get_content_charset() or 'utf-8'
    except urllib.error.HTTPError as e:
        if e.code in (401, 403):
            raise FetchError(f'HTTP {e.code}（需要登录态或凭据已失效，请更新订阅源 / 请求头）') from None
        raise FetchError(f'HTTP {e.code}', retryable=(e.code >= 500 or e.code == 429)) from None
    except urllib.error.URLError as e:
        reason = getattr(e, 'reason', e)
        if isinstance(reason, TimeoutError) or 'timed out' in str(reason).lower():
            raise FetchError('网络错误：请求超时', retryable=True) from None
        raise FetchError(f'网络错误：{reason}', retryable=True) from None
    except TimeoutError:
        raise FetchError('网络错误：请求超时', retryable=True) from None
    try:
        return data.decode(charset, errors='replace')
    except LookupError:
        return data.decode('utf-8', errors='replace')


class FetchError(ValueError):
    """抓取失败；retryable=True 表示 5xx/429/网络超时等可重试错误。"""

    def __init__(self, message, retryable=False):
        super().__init__(message)
        self.retryable = bool(retryable)


def fetch_text_retry(url, timeout=20, headers=None, retries=DEFAULT_RETRIES):
    """网络错误/5xx/429 时按 retries 重试（默认 1 次）；4xx 与解析错误不重试。"""
    attempts = 1 + max(0, int(retries or 0))
    last = None
    for i in range(attempts):
        try:
            return fetch_text(url, timeout=timeout, headers=headers)
        except FetchError as e:
            last = e
            if not e.retryable or i >= attempts - 1:
                raise
            time.sleep(0.4 * (i + 1))
    raise last  # pragma: no cover


@contextlib.contextmanager
def file_lock(path, timeout=30):
    """跨进程独占文件锁（<out>.lock）：防止 cron 与本地服务并发刷新时丢更新。"""
    if fcntl is None:
        yield
        return
    parent = os.path.dirname(os.path.abspath(path))
    if parent:
        os.makedirs(parent, exist_ok=True)
    fd = os.open(path, os.O_CREAT | os.O_RDWR, 0o600)
    locked = False
    try:
        deadline = time.time() + max(1, float(timeout or 30))
        while True:
            try:
                fcntl.flock(fd, fcntl.LOCK_EX | fcntl.LOCK_NB)
                locked = True
                break
            except OSError:
                if time.time() >= deadline:
                    raise TimeoutError(f'等待文件锁超时（{timeout} 秒）：{path}') from None
                time.sleep(0.05)
        yield
    finally:
        if locked:
            try:
                fcntl.flock(fd, fcntl.LOCK_UN)
            except OSError:
                pass
        os.close(fd)


def clean_headers(raw, label=''):
    """校验配置里的自定义请求头：拒绝 CR/LF 注入、Host/长度等敏感头；只返回合法键值。"""
    if not raw:
        return {}
    if not isinstance(raw, dict):
        print(f'[warn] {label or "订阅源"} 的 headers 需为对象，已忽略。', file=sys.stderr)
        return {}
    out = {}
    for k, v in raw.items():
        if not isinstance(k, str) or not isinstance(v, (str, int, float)):
            continue
        name = k.strip()
        val = str(v).strip()
        if not name or not HEADER_NAME_RE.match(name) or '\r' in val or '\n' in val:
            print(f'[warn] {label or "订阅源"} 的请求头「{name[:20]}」格式无效，已忽略。', file=sys.stderr)
            continue
        if name.lower() in FORBIDDEN_HEADERS:
            print(f'[warn] {label or "订阅源"} 的请求头「{name}」不允许在配置中设置，已忽略。', file=sys.stderr)
            continue
        if len(val) > 4096:
            print(f'[warn] {label or "订阅源"} 的请求头「{name}」过长，已忽略。', file=sys.stderr)
            continue
        out[name] = val
    return out


def norm_url(u):
    u = (u or '').strip()
    if not u:
        return ''
    try:
        p = urlparse(u)
        return urlunparse((p.scheme, p.netloc.lower(), p.path.rstrip('/'), '', '', ''))
    except Exception:
        return u.lower()


def dedup_key(a):
    u = norm_url(a.get('sourceUrl') or '')
    if u:
        return 'u:' + u.lower()
    g = (a.get('guid') or '').strip().lower()
    if g:
        return 'g:' + g
    return 't:' + (a.get('title') or '').strip().lower() + '|' + (a.get('source') or '').strip().lower()


def make_article(item, section, license_name, source_default, now_iso):
    body = [re.sub(r'[ \t]+', ' ', p).strip() for p in item.get('body', []) if p and p.strip()]
    if not body:
        return None
    title = (item.get('title') or '未命名文章').strip()[:300]
    source = (item.get('source') or source_default or '未标注来源').strip()[:120]
    source_url = item.get('sourceUrl') or ''
    if not re.match(r'^https?://', source_url, re.I):
        source_url = ''
    key = (norm_url(source_url) or title).lower() + '|' + section
    aid = 'imp-' + hashlib.sha1(key.encode('utf-8')).hexdigest()[:10]
    pub_date = item.get('publishedDate') or ''
    published = pub_date or (item.get('published') or '')[:20]
    return {
        'id': aid,
        'section': section,
        'title': title,
        'author': (item.get('author') or source)[:80],
        'published': published,
        'publishedDate': pub_date,
        'source': source,
        'sourceUrl': source_url,
        'license': license_name,
        'summary': (item.get('summary') or '')[:320],
        'body': body,
        'partial': bool(item.get('partial')),
        'guid': (item.get('guid') or '')[:300],
        'origin': 'sync',
        'importedAt': int(time.time() * 1000),
        'fetchedAt': now_iso,
    }


def load_existing(path):
    if not path or not os.path.exists(path):
        return [], None
    try:
        with open(path, 'r', encoding='utf-8') as f:
            data = json.load(f)
        arts = data.get('articles') if isinstance(data, dict) else (data if isinstance(data, list) else [])
        return [a for a in (arts or []) if isinstance(a, dict)], data if isinstance(data, dict) else None
    except Exception as e:
        print(f'[warn] 读取已有文件失败（将重新生成）：{path}：{e}', file=sys.stderr)
        return [], None


def merge_articles(existing, incoming, max_items=60):
    seen = set()
    merged = []
    for a in existing + incoming:
        k = dedup_key(a)
        if k in seen:
            continue
        seen.add(k)
        merged.append(a)
    merged.sort(key=lambda a: ((a.get('publishedDate') or '')[:10], a.get('fetchedAt') or a.get('published') or ''), reverse=True)
    merged = merged[:max_items]
    # 清理脚本内部字段，避免输出冗余
    for a in merged:
        a.pop('_word_count', None)
    return merged


def guess_license(url, info, label=''):
    """按来源域名/标题判断默认许可（可在配置中逐源覆盖）。"""
    host = (urlparse(url).netloc or '').lower()
    hay = ' '.join([host, (info.get('title') or ''), (label or '')]).lower()
    if 'voanews.com' in host or re.search(r'\bvoa\b', hay):
        return 'public-domain'
    if host.endswith('.gov') or host.endswith('.mil') or re.search(r'\b(nasa|noaa|smithsonian)\b', hay):
        return 'public-domain'
    return 'unknown'


ALLOWED_LICENSES = ('public-domain', 'cc', 'personal', 'unknown')


def collect_group_feeds(group, base_dir=''):
    """把配置组整理为 feed 条目列表：{label, url, source, license, limit}"""
    feeds = []
    if group.get('voa'):
        for label, url in VOA_FEEDS:
            feeds.append({'label': label, 'url': url})
    opml_path = group.get('opml')
    if opml_path:
        cand = opml_path if os.path.isabs(opml_path) else (os.path.join(base_dir, opml_path) if base_dir else opml_path)
        if not os.path.exists(cand) and os.path.exists(opml_path):
            cand = opml_path
        try:
            with open(cand, 'r', encoding='utf-8') as f:
                opml_feeds = parse_opml_text(f.read())
            feeds.extend({'label': f['title'], 'url': f['xmlUrl']} for f in opml_feeds)
            print(f'[opml] 读取到 {len(opml_feeds)} 个订阅源：{cand}')
        except Exception as e:
            print(f'[error] 读取 OPML 失败：{e}', file=sys.stderr)
    for raw in group.get('feeds') or []:
        if isinstance(raw, str):
            if raw.strip():
                feeds.append({'label': '', 'url': raw.strip()})
        elif isinstance(raw, dict):
            if raw.get('enabled') is False:
                continue
            u = str(raw.get('url') or '').strip()
            if not u:
                continue
            lic = str(raw.get('license') or '').strip()
            if lic and lic not in ALLOWED_LICENSES:
                print(f'[warn] 未知许可标记「{lic}」（{u}），已忽略，将自动判断。', file=sys.stderr)
                lic = ''
            feeds.append({
                'label': str(raw.get('title') or raw.get('label') or ''),
                'url': u,
                'source': str(raw.get('source') or '').strip(),
                'license': lic,
                'limit': raw.get('limit'),
                'headers': clean_headers(raw.get('headers'), u),
            })
    return feeds


def resolve_out_path(out_path, base_dir='', vocab_dir=''):
    """相对 out 路径：优先落到词海目录（vocabDir），否则保持旧行为相对配置文件目录。"""
    if not out_path or os.path.isabs(out_path):
        return out_path
    if vocab_dir:
        return os.path.join(vocab_dir, out_path)
    if base_dir:
        return os.path.join(base_dir, out_path)
    return out_path


def report_item(article):
    return {
        'id': article.get('id', ''),
        'section': article.get('section', ''),
        'title': article.get('title', ''),
        'source': article.get('source', ''),
        'url': article.get('sourceUrl', ''),
        'published': article.get('publishedDate') or article.get('published') or '',
        'summary': article.get('summary') or '',
        'license': article.get('license') or 'unknown',
        'partial': bool(article.get('partial')),
    }


def group_result(code, out_path, section, **kw):
    res = {'code': code, 'out': out_path, 'section': section, 'fetched': 0, 'new': 0,
           'total': 0, 'feedsOk': 0, 'feedsFail': 0, 'degraded': False,
           'failedFeeds': [], 'newItems': []}
    res.update(kw)
    return res


def write_report(path, new_items, groups, generated_at):
    failed_all = []
    for g in groups:
        for f in (g.get('failedFeeds') or []):
            failed_all.append(f)
    payload = {
        'version': 1,
        'generatedAt': generated_at,
        'newCount': len(new_items),
        'new': new_items,
        'degraded': any(g.get('degraded') for g in groups),
        'failedFeeds': failed_all,
        'groups': groups,
    }
    parent = os.path.dirname(os.path.abspath(path))
    if parent:
        os.makedirs(parent, exist_ok=True)
    tmp = path + '.tmp'
    with open(tmp, 'w', encoding='utf-8') as f:
        json.dump(payload, f, ensure_ascii=False, indent=1)
    os.replace(tmp, path)
    print(f'[report] 本次新增 {len(new_items)} 篇 → {path}')


def maybe_write_report(report_path, results, dry_run=False):
    if not report_path or dry_run:
        return 0
    new_items = []
    for res in results:
        new_items.extend(res.get('newItems') or [])
    stats = [{k: res.get(k) for k in ('out', 'section', 'code', 'fetched', 'new', 'total',
                                      'feedsOk', 'feedsFail', 'degraded', 'failedFeeds')}
             for res in results]
    now_iso = datetime.datetime.now(datetime.timezone.utc).strftime('%Y-%m-%dT%H:%M:%SZ')
    try:
        write_report(report_path, new_items, stats, now_iso)
        return 0
    except Exception as e:
        print(f'[error] 写入新增报告失败：{report_path}：{e}', file=sys.stderr)
        return 1


def fetch_feed_articles(feed, group, opts, section, default_limit, timeout, now_iso, retries):
    """抓取并解析单个订阅源；返回结果字典（不抛异常，便于并发执行）。"""
    label, url = feed.get('label') or '', feed.get('url') or ''
    try:
        xml_text = fetch_text_retry(url, timeout=timeout, headers=feed.get('headers'), retries=retries)
        limit = int(feed.get('limit') or default_limit)
        info, items = parse_feed_text(xml_text, limit=max(1, limit))
        lic = feed.get('license') or group.get('license') or opts.get('license') or guess_license(url, info, label)
        src_override = feed.get('source') or group.get('source') or opts.get('source')
        if src_override:
            src_default = src_override
        elif guess_license(url, info, label) == 'public-domain' and 'voa' in (url + ' ' + label + ' ' + (info.get('title') or '')).lower() and not info.get('title'):
            src_default = 'VOA Learning English'
        else:
            src_default = info.get('title') or label or urlparse(url).netloc or '未标注来源'
        articles = []
        for it in items:
            art = make_article(it, section, lic, src_default, now_iso)
            if art:
                articles.append(art)
        return {'ok': True, 'label': label, 'url': url, 'feed_title': info.get('title') or label or url,
                'articles': articles, 'error': ''}
    except Exception as e:
        return {'ok': False, 'label': label, 'url': url, 'error': str(e)}


def run_group(group, opts, base_dir=''):
    """抓取一个输出组并写入 JSON，返回结果字典（code 0 成功，1 失败，2 配置错误，3 全部源失败降级）。"""
    section = group.get('section', 'news')
    if section not in ('news', 'science'):
        section = 'news'
    out_path = group.get('out') or ('news.json' if section == 'news' else 'science.json')
    out_path = resolve_out_path(out_path, base_dir, opts.get('vocab_dir') or '')
    merge = bool(group['merge']) if 'merge' in group else True
    max_items = int(group.get('max') or opts.get('max') or 60)
    default_limit = int(group.get('limit') or opts.get('limit') or 8)
    timeout = int(opts.get('timeout') or 20)
    dry_run = bool(opts.get('dry_run'))
    workers = max(1, min(8, int(group.get('workers') or opts.get('workers') or DEFAULT_WORKERS)))
    raw_retries = group.get('retries') if group.get('retries') is not None else opts.get('retries')
    retries = max(0, min(5, int(raw_retries if raw_retries is not None else DEFAULT_RETRIES)))

    feeds = collect_group_feeds(group, base_dir)
    if not feeds:
        print(f'[error] {out_path}：没有可抓取的订阅源（检查 feeds / opml / voa 配置）。', file=sys.stderr)
        return group_result(2, out_path, section)

    now_iso = datetime.datetime.now(datetime.timezone.utc).strftime('%Y-%m-%dT%H:%M:%SZ')
    if workers > 1 and len(feeds) > 1:
        with concurrent.futures.ThreadPoolExecutor(max_workers=min(workers, len(feeds))) as ex:
            fetched = list(ex.map(
                lambda f: fetch_feed_articles(f, group, opts, section, default_limit, timeout, now_iso, retries),
                feeds,
            ))
    else:
        fetched = [fetch_feed_articles(f, group, opts, section, default_limit, timeout, now_iso, retries)
                   for f in feeds]

    incoming = []
    ok_feeds = 0
    fail_feeds = 0
    failed_feeds = []
    for r in fetched:
        if r.get('ok'):
            ok_feeds += 1
            incoming.extend(r.get('articles') or [])
            print(f'[ok] {r.get("feed_title") or r.get("label") or r.get("url")}：{len(r.get("articles") or [])} 篇（来源 {r.get("url")}）')
        else:
            fail_feeds += 1
            failed_feeds.append({'label': r.get('label') or r.get('url') or '', 'url': r.get('url') or '',
                                 'error': r.get('error') or '抓取失败'})
            print(f'[fail] {r.get("label") or r.get("url")}：{r.get("error")}', file=sys.stderr)

    def finalize():
        existing_prev, old_meta = load_existing(out_path)
        existing = existing_prev if merge else []
        if not incoming and not existing_prev:
            print(f'[error] {out_path}：没有抓取到任何文章，未生成文件。', file=sys.stderr)
            return group_result(1, out_path, section, feedsOk=ok_feeds, feedsFail=fail_feeds,
                                failedFeeds=failed_feeds)
        # 所有订阅源都失败且已有旧文件：不覆盖旧内容，标记 degraded（退出码 3）
        if ok_feeds == 0 and fail_feeds > 0:
            print(f'[degraded] {out_path}：全部 {fail_feeds} 个订阅源抓取失败，保留原有 {len(existing_prev)} 篇未改动',
                  file=sys.stderr)
            return group_result(3, out_path, section, fetched=0, new=0, total=len(existing_prev),
                                feedsOk=0, feedsFail=fail_feeds, degraded=True, failedFeeds=failed_feeds)

        merged = merge_articles(existing, incoming, max_items=max(1, max_items))
        existing_keys = {dedup_key(a) for a in existing}
        new_articles = [a for a in merged if dedup_key(a) not in existing_keys]
        new_items = [report_item(a) for a in new_articles]
        lics = {a.get('license') for a in merged if a.get('license')}
        payload_license = next(iter(lics)) if len(lics) == 1 else 'unknown'
        srcs = {a.get('source') for a in merged if a.get('source')}
        payload = {
            'version': 1,
            'generatedAt': now_iso,
            'section': section,
            'license': payload_license,
            'source': (next(iter(srcs)) if len(srcs) == 1 else ((old_meta or {}).get('source') or '多个来源')),
            'articles': merged,
            'stats': {'feedsOk': ok_feeds, 'feedsFail': fail_feeds, 'fetched': len(incoming), 'total': len(merged)},
        }
        res = group_result(0, out_path, section, fetched=len(incoming), new=len(new_articles),
                           total=len(merged), feedsOk=ok_feeds, feedsFail=fail_feeds,
                           failedFeeds=failed_feeds, newItems=new_items)
        if dry_run:
            print(f'[dry-run] {out_path}：抓取到 {len(incoming)} 篇，新增 {len(new_articles)} 篇，合并后共 {len(merged)} 篇（不写文件）')
            return res
        tmp = out_path + '.tmp'
        with open(tmp, 'w', encoding='utf-8') as f:
            json.dump(payload, f, ensure_ascii=False, indent=1)
        os.replace(tmp, out_path)
        print(f'[done] 写入 {out_path}：抓取 {len(incoming)} 篇，新增 {len(new_articles)} 篇，合并后 {len(merged)} 篇（成功源 {ok_feeds}，失败源 {fail_feeds}）')
        return res

    if dry_run:
        return finalize()
    try:
        with file_lock(out_path + '.lock', timeout=int(opts.get('lock_timeout') or 30)):
            return finalize()
    except TimeoutError as e:
        print(f'[error] {out_path}：{e}', file=sys.stderr)
        return group_result(1, out_path, section, feedsOk=ok_feeds, feedsFail=fail_feeds,
                            failedFeeds=failed_feeds)


def main(argv=None):
    ap = argparse.ArgumentParser(description='抓取 RSS/Atom 生成词海阅读板块同步文件（news.json / science.json）')
    ap.add_argument('--config', default='', help='JSON 配置：一次运行多个输出组（news/science、逐源许可/来源/请求头），out/opml 相对配置文件目录')
    ap.add_argument('--section', choices=['news', 'science'], default='news', help='输出板块（默认 news）')
    ap.add_argument('--out', default='', help='输出文件（默认 news.json 或 science.json）')
    ap.add_argument('--vocab-dir', default='', help='词海 Web 目录（index.html 所在目录）：设置后相对 out 路径写入该目录，直接供应用自动同步')
    ap.add_argument('--report', default='', help='把本次新增条目写到 JSON（空列表也会写），供自动化生成简报/推送')
    ap.add_argument('--feed', action='append', default=[], help='RSS/Atom 地址（可多次指定，支持 file://）')
    ap.add_argument('--opml', default='', help='OPML 订阅列表文件（读取其中所有 xmlUrl）')
    ap.add_argument('--voa', action='store_true', help='加入 VOA Learning English 示例源（请先在浏览器确认地址可用）')
    ap.add_argument('--limit', type=int, default=8, help='每个订阅源最多抓取篇数（默认 8）')
    ap.add_argument('--max', type=int, default=60, help='输出文件最多保留篇数（默认 60）')
    ap.add_argument('--timeout', type=int, default=20, help='单个请求超时秒数（默认 20）')
    ap.add_argument('--workers', type=int, default=DEFAULT_WORKERS, help='并发抓取订阅源数量（默认 4，1 为串行）')
    ap.add_argument('--retries', type=int, default=DEFAULT_RETRIES, help='网络错误/5xx 重试次数（默认 1，0 为不重试）')
    ap.add_argument('--license', default='', help='许可标记：public-domain / cc / personal / unknown（默认自动判断）')
    ap.add_argument('--source', default='', help='覆盖来源名称（默认使用订阅源标题）')
    ap.add_argument('--merge', action='store_true', help='与已有输出文件合并（按原文链接/标题去重）')
    ap.add_argument('--dry-run', action='store_true', help='只抓取并打印统计，不写文件')
    args = ap.parse_args(argv)

    opts = {
        'dry_run': args.dry_run, 'timeout': args.timeout, 'limit': args.limit,
        'max': args.max, 'license': args.license, 'source': args.source, 'merge': args.merge,
        'workers': args.workers, 'retries': args.retries,
    }

    cli_vocab = ''
    if args.vocab_dir:
        cli_vocab = os.path.abspath(os.path.expanduser(args.vocab_dir))
        if not os.path.isdir(cli_vocab):
            print(f'[error] 词海目录不存在：{cli_vocab}（--vocab-dir 应为 index.html 所在目录）', file=sys.stderr)
            return 2

    if args.config:
        try:
            with open(args.config, 'r', encoding='utf-8') as f:
                cfg = json.load(f)
        except Exception as e:
            print(f'[error] 读取配置失败：{args.config}：{e}', file=sys.stderr)
            return 2
        groups = cfg.get('outputs') if isinstance(cfg, dict) else None
        if groups is None and isinstance(cfg, dict) and any(k in cfg for k in ('feeds', 'opml', 'voa')):
            groups = [cfg]
        if not isinstance(groups, list) or not groups:
            print('[error] 配置文件需要包含非空的 "outputs" 数组（或单个输出组）。', file=sys.stderr)
            return 2
        base_dir = os.path.dirname(os.path.abspath(args.config))
        vocab_dir = cli_vocab
        if not vocab_dir and isinstance(cfg, dict) and cfg.get('vocabDir'):
            v = os.path.expanduser(str(cfg.get('vocabDir') or ''))
            vocab_dir = v if os.path.isabs(v) else os.path.normpath(os.path.join(base_dir, v))
            if not os.path.isdir(vocab_dir):
                print(f'[error] 配置 vocabDir 指向的词海目录不存在：{vocab_dir}', file=sys.stderr)
                return 2
        opts['vocab_dir'] = vocab_dir
        report_path = ''
        if args.report:
            report_path = os.path.abspath(os.path.expanduser(args.report))
        elif isinstance(cfg, dict) and cfg.get('report'):
            rp = os.path.expanduser(str(cfg.get('report') or ''))
            report_path = rp if os.path.isabs(rp) else os.path.normpath(os.path.join(base_dir, rp))
        results = []
        code = 0
        for idx, g in enumerate(groups):
            if not isinstance(g, dict):
                print(f'[error] outputs[{idx}] 不是对象，已跳过。', file=sys.stderr)
                code = max(code, 1)
                continue
            res = run_group(g, opts, base_dir=base_dir)
            results.append(res)
            if res['code']:
                code = max(code, res['code'])
        if maybe_write_report(report_path, results, dry_run=opts['dry_run']):
            code = max(code, 1)
        return code

    group = {
        'section': args.section, 'out': args.out, 'merge': args.merge,
        'voa': args.voa, 'opml': args.opml, 'feeds': args.feed,
        'limit': args.limit, 'max': args.max, 'license': args.license, 'source': args.source,
    }
    if not args.feed and not args.opml and not args.voa:
        ap.print_help()
        print('\n[error] 请至少指定 --config 配置文件、--feed URL、--opml 文件 或 --voa。', file=sys.stderr)
        return 2
    opts['vocab_dir'] = cli_vocab
    res = run_group(group, opts)
    report_path = os.path.abspath(os.path.expanduser(args.report)) if args.report else ''
    code = res['code']
    if maybe_write_report(report_path, [res], dry_run=opts['dry_run']):
        code = max(code, 1)
    return code


if __name__ == '__main__':
    sys.exit(main())
