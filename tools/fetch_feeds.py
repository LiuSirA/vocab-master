#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""词海 · 阅读板块 NAS 定时同步脚本（仅用 Python 3 标准库）

功能：抓取 RSS/Atom 订阅源（VOA Learning English、NASA 等），清洗 HTML 为正文字段，
生成应用「英语新闻 / 科技科普」板块可同步的 news.json / science.json。

用法示例：
  # 1) 直接抓取 VOA Learning English 示例源（请先在浏览器确认 RSS 地址可用）
  python3 fetch_feeds.py --voa --section news --out news.json --merge

  # 2) 抓取你自己的订阅源 / OPML 导出文件
  python3 fetch_feeds.py --feed https://example.com/rss.xml --section science --out science.json --merge
  python3 fetch_feeds.py --opml feeds.opml --section news --out news.json --merge

  # 3) 本地测试（file:// 可用）
  python3 fetch_feeds.py --feed file:///tmp/sample.rss --section news --out /tmp/news.json --dry-run

定时任务（群晖/威联通 NAS，每天 07:30 抓取）：
  30 7 * * * cd /volume1/web/vocab && /usr/bin/python3 fetch_feeds.py --voa --section news --out news.json --merge >> fetch.log 2>&1

版权：VOA Learning English 文本/音频属美国政府作品（公有领域），转载须注明 learningenglish.voanews.com；
配图可能来自 AP/Reuters 等第三方，不在本脚本抓取范围内。其它来源请遵守各自许可，输出仅供个人学习。
"""
import argparse
import datetime
import email.utils
import hashlib
import html
import json
import os
import re
import sys
import time
import urllib.request
from html.parser import HTMLParser
from urllib.parse import urlparse, urlunparse
import xml.etree.ElementTree as ET

VOA_FEEDS = [
    ('VOA Learning English · Everyday Grammar', 'https://learningenglish.voanews.com/podcast/?zoneId=4456'),
    ('VOA Learning English · Ask a Teacher', 'https://learningenglish.voanews.com/podcast/?zoneId=5535'),
]

BLOCK_TAGS = {'p', 'div', 'section', 'article', 'h1', 'h2', 'h3', 'h4', 'h5', 'h6', 'li', 'ul', 'ol',
              'blockquote', 'tr', 'table', 'figure', 'figcaption', 'header', 'footer', 'pre'}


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


def parse_feed_text(xml_text, limit=8):
    """解析 RSS 2.0 / Atom，返回 (feed_info, items)。"""
    text = (xml_text or '').lstrip('\ufeff').strip()
    if not text:
        raise ValueError('内容为空')
    try:
        root = ET.fromstring(text)
    except ET.ParseError as e:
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


def fetch_text(url, timeout=20):
    if url.startswith('file://'):
        path = urllib.request.url2pathname(urlparse(url).path)
        with open(path, 'rb') as f:
            data = f.read(5 * 1024 * 1024)
        return data.decode('utf-8', errors='replace')
    req = urllib.request.Request(url, headers={
        'User-Agent': 'Mozilla/5.0 (compatible; CihaiVocabFeedFetcher/1.0; personal study)',
        'Accept': 'application/rss+xml, application/atom+xml, application/xml, text/xml, */*',
    })
    with urllib.request.urlopen(req, timeout=timeout) as resp:
        data = resp.read(5 * 1024 * 1024)
        charset = resp.headers.get_content_charset() or 'utf-8'
    try:
        return data.decode(charset, errors='replace')
    except LookupError:
        return data.decode('utf-8', errors='replace')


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


def main(argv=None):
    ap = argparse.ArgumentParser(description='抓取 RSS/Atom 生成词海阅读板块同步文件（news.json / science.json）')
    ap.add_argument('--section', choices=['news', 'science'], default='news', help='输出板块（默认 news）')
    ap.add_argument('--out', default='', help='输出文件（默认 news.json 或 science.json）')
    ap.add_argument('--feed', action='append', default=[], help='RSS/Atom 地址（可多次指定，支持 file://）')
    ap.add_argument('--opml', default='', help='OPML 订阅列表文件（读取其中所有 xmlUrl）')
    ap.add_argument('--voa', action='store_true', help='加入 VOA Learning English 示例源（请先在浏览器确认地址可用）')
    ap.add_argument('--limit', type=int, default=8, help='每个订阅源最多抓取篇数（默认 8）')
    ap.add_argument('--max', type=int, default=60, help='输出文件最多保留篇数（默认 60）')
    ap.add_argument('--timeout', type=int, default=20, help='单个请求超时秒数（默认 20）')
    ap.add_argument('--license', default='', help='许可标记：public-domain / cc / personal / unknown（默认自动判断）')
    ap.add_argument('--source', default='', help='覆盖来源名称（默认使用订阅源标题）')
    ap.add_argument('--merge', action='store_true', help='与已有输出文件合并（按原文链接/标题去重）')
    ap.add_argument('--dry-run', action='store_true', help='只抓取并打印统计，不写文件')
    args = ap.parse_args(argv)

    out_path = args.out or ('news.json' if args.section == 'news' else 'science.json')
    feeds = []
    if args.opml:
        try:
            with open(args.opml, 'r', encoding='utf-8') as f:
                opml_feeds = parse_opml_text(f.read())
            feeds.extend((f['title'], f['xmlUrl']) for f in opml_feeds)
            print(f'[opml] 读取到 {len(opml_feeds)} 个订阅源：{args.opml}')
        except Exception as e:
            print(f'[error] 读取 OPML 失败：{e}', file=sys.stderr)
    for u in args.feed:
        feeds.append(('', u.strip()))
    if args.voa:
        feeds.extend(VOA_FEEDS)
        print('[warn] --voa 使用内置示例源，VOA 可能改版；请先用浏览器确认 RSS 地址仍可用。', file=sys.stderr)
    if not feeds:
        ap.print_help()
        print('\n[error] 请至少指定 --feed URL、--opml 文件 或 --voa。', file=sys.stderr)
        return 2

    now_iso = datetime.datetime.now(datetime.timezone.utc).strftime('%Y-%m-%dT%H:%M:%SZ')
    existing, old_meta = load_existing(out_path) if args.merge else ([], None)
    incoming = []
    ok_feeds = 0
    fail_feeds = 0
    for label, url in feeds:
        try:
            xml_text = fetch_text(url, timeout=args.timeout)
            info, items = parse_feed_text(xml_text, limit=max(1, args.limit))
            is_voa = 'voanews.com' in (urlparse(url).netloc.lower()) or 'voa' in (info.get('title') or '').lower() or 'voa' in label.lower()
            lic = args.license or ('public-domain' if is_voa else 'unknown')
            if args.source:
                src_default = args.source
            elif is_voa and not info.get('title'):
                src_default = 'VOA Learning English'
            else:
                src_default = info.get('title') or label or urlparse(url).netloc or '未标注来源'
            count = 0
            for it in items:
                art = make_article(it, args.section, lic, src_default, now_iso)
                if art:
                    incoming.append(art)
                    count += 1
            ok_feeds += 1
            print(f'[ok] {info.get("title") or label or url}：{count} 篇（来源 {url}）')
        except Exception as e:
            fail_feeds += 1
            print(f'[fail] {label or url}：{e}', file=sys.stderr)

    if not incoming and not existing:
        print('[error] 没有抓取到任何文章，未生成文件。', file=sys.stderr)
        return 1

    merged = merge_articles(existing, incoming, max_items=max(1, args.max))
    added = len(merged) - min(len(existing), len(merged))
    payload = {
        'version': 1,
        'generatedAt': now_iso,
        'section': args.section,
        'license': 'public-domain' if args.section == 'news' and any(a.get('license') == 'public-domain' for a in merged) else (args.license or 'unknown'),
        'source': (old_meta or {}).get('source') or ('VOA Learning English' if any('voa' in (a.get('source') or '').lower() for a in merged) else 'RSS 订阅源'),
        'articles': merged,
        'stats': {'feedsOk': ok_feeds, 'feedsFail': fail_feeds, 'fetched': len(incoming), 'total': len(merged)},
    }
    if args.dry_run:
        print(f'[dry-run] 抓取到 {len(incoming)} 篇，合并后共 {len(merged)} 篇（不写文件）')
        return 0
    tmp = out_path + '.tmp'
    with open(tmp, 'w', encoding='utf-8') as f:
        json.dump(payload, f, ensure_ascii=False, indent=1)
    os.replace(tmp, out_path)
    print(f'[done] 写入 {out_path}：抓取 {len(incoming)} 篇，合并后 {len(merged)} 篇（成功源 {ok_feeds}，失败源 {fail_feeds}）')
    return 0


if __name__ == '__main__':
    sys.exit(main())
