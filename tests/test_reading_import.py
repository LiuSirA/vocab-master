# 阅读导入端到端回归：板块切换（世界名著/英语新闻/科技科普）、RSS/OPML/粘贴/书签脚本导入、
# 去重与删除/清空、导入文章阅读器（无译文/点词/AI 讲解/不写每日统计）、持久化、暗黑、390px、
# 以及 HTTP 部署下 NAS news.json / science.json 同步
import json
import os
import shutil
import tempfile
import threading
import http.server
from pathlib import Path
from playwright.sync_api import sync_playwright
from _common import URL, TMP, CHROMIUM, DIST

errs = []
fails = []


def check(name, cond, extra=''):
    print(('PASS' if cond else 'FAIL') + ' - ' + name + (f' | {extra}' if extra else ''))
    if not cond:
        fails.append(name)


def get_state(pg):
    return pg.evaluate("""() => {
        const a = JSON.parse(localStorage.getItem('cihai_vocab_accounts_v1'));
        const s = JSON.parse(localStorage.getItem('cihai_vocab_state_u1_' + a.activeId));
        const r = s.reading || {};
        return {
            imported: r.imported || [], done: r.done || {}, last: r.last || null,
            autoSync: r.autoSync, autoSyncMin: r.autoSyncMin || 10, readingTime: r.time || {},
            customWords: s.customWords || {}, daily: s.daily || {}, streak: s.streak || {},
        };
    }""")


RSS_XML = '''<?xml version="1.0" encoding="UTF-8"?>
<rss version="2.0" xmlns:content="http://purl.org/rss/1.0/modules/content/" xmlns:dc="http://purl.org/dc/elements/1.1/">
<channel>
  <title>VOA Learning English</title>
  <link>https://learningenglish.voanews.com</link>
  <item>
    <title><![CDATA[VOA Test Story One]]></title>
    <link>https://learningenglish.voanews.com/a/test-one/100.html</link>
    <guid>voa-100</guid>
    <pubDate>Fri, 18 Dec 2026 12:00:00 GMT</pubDate>
    <dc:creator>Anna Smith</dc:creator>
    <content:encoded><![CDATA[<p>A famished fox saw some clusters of ripe black grapes hanging from a trellis.</p><p>She tried every trick she knew to reach them but could not, and walked away saying they were sour.</p><p>This third paragraph keeps the article long enough to be treated as a full story rather than a short abstract by the importer logic.</p><script>bad()</script>]]></content:encoded>
  </item>
  <item>
    <title>VOA Test Story Two</title>
    <link>https://learningenglish.voanews.com/a/test-two/101.html</link>
    <description><![CDATA[<p>Short second story body with a few simple words.</p>]]></description>
  </item>
</channel>
</rss>'''

OPML_TEXT = '''<?xml version="1.0"?>
<opml version="2.0"><head><title>Feeds</title></head><body>
  <outline text="News">
    <outline text="VOA Learning English" xmlUrl="https://learningenglish.voanews.com/podcast/?zoneId=4456"/>
    <outline text="VOA Ask a Teacher" xmlUrl="https://learningenglish.voanews.com/podcast/?zoneId=5535"/>
  </outline>
</body></opml>'''

BM_JSON = json.dumps({
    'title': 'Clipped Article',
    'url': 'https://example.com/clipped',
    'source': 'Example News',
    'author': 'Jane Doe',
    'published': '2026-12-16',
    'html': '<article><p>Clipped paragraph one with words.</p><p>Clipped paragraph two for reading.</p></article>',
}, ensure_ascii=False)

MANUAL_TITLE = 'Manual Pasted News'
MANUAL_TEXT = 'The first manual paragraph is about learning English with news.\n\nA second manual paragraph gives more context for readers.'

# ============ HTTP 同步用本地服务 ============
http_dir = tempfile.mkdtemp(prefix='cihai-vocab-http-')
shutil.copyfile(DIST, os.path.join(http_dir, 'index.html'))
news_payload = {
    'version': 1, 'generatedAt': '2026-12-20T02:00:00Z', 'section': 'news', 'license': 'public-domain',
    'source': 'VOA Learning English',
    'articles': [
        {'title': 'Synced VOA News One', 'author': 'VOA', 'published': '2026-12-19', 'publishedDate': '2026-12-19',
         'source': 'VOA Learning English', 'sourceUrl': 'https://learningenglish.voanews.com/a/sync/1.html',
         'license': 'public-domain', 'summary': 'Synced summary one',
         'body': ['Synced body paragraph one with enough English words.', 'Second synced paragraph with more words.'],
         'origin': 'sync'},
        {'title': 'Synced VOA News Two', 'author': 'VOA', 'published': '2026-12-18', 'publishedDate': '2026-12-18',
         'source': 'VOA Learning English', 'sourceUrl': 'https://learningenglish.voanews.com/a/sync/2.html',
         'license': 'public-domain', 'summary': 'Synced summary two',
         'body': ['Another synced article body for the second card.'], 'origin': 'sync'},
    ],
}
science_payload = {
    'version': 1, 'generatedAt': '2026-12-20T02:00:00Z', 'section': 'science', 'license': 'unknown', 'source': 'NASA Science',
    'articles': [
        {'title': 'NASA Test Discovery', 'author': 'NASA Team', 'published': '2026-12-17', 'publishedDate': '2026-12-17',
         'source': 'NASA Science', 'sourceUrl': 'https://science.nasa.gov/test-discovery', 'license': 'cc',
         'summary': 'A telescope discovery summary.',
         'body': ['NASA paragraph one about a new telescope image.', 'NASA paragraph two with more details.'], 'origin': 'sync'},
    ],
}
with open(os.path.join(http_dir, 'news.json'), 'w', encoding='utf-8') as f:
    json.dump(news_payload, f, ensure_ascii=False)
with open(os.path.join(http_dir, 'science.json'), 'w', encoding='utf-8') as f:
    json.dump(science_payload, f, ensure_ascii=False)


class Quiet(http.server.SimpleHTTPRequestHandler):
    def log_message(self, *a):
        pass


srv = http.server.ThreadingHTTPServer(('127.0.0.1', 0), lambda *a, **k: Quiet(*a, directory=http_dir, **k))
PORT = srv.server_address[1]
threading.Thread(target=srv.serve_forever, daemon=True).start()
HTTP_URL = f'http://127.0.0.1:{PORT}/index.html'

try:
    with sync_playwright() as p:
        b = p.chromium.launch(headless=True, executable_path=CHROMIUM, args=['--no-sandbox'])

        # ==================== A. file:// 导入全流程 ====================
        ctx = b.new_context(viewport={'width': 560, 'height': 1000})
        pg = ctx.new_page()
        pg.on('pageerror', lambda e: errs.append(str(e)))
        pg.on('console', lambda m: errs.append(m.text) if m.type == 'error' else None)
        pg.goto(URL, wait_until='load'); pg.wait_for_timeout(1200)

        pg.locator('.nav-item').nth(2).click(); pg.wait_for_timeout(600)
        check('阅读页提供 3 个板块标签', pg.locator('.rd-board').count() == 3, pg.locator('.rd-board').all_inner_texts())
        check('默认仍是世界名著 40 篇', pg.locator('.rd-card').count() == 40 and '名著阅读' in pg.locator('.view-header h1').inner_text())

        pg.locator('.rd-board', has_text='英语新闻').click(); pg.wait_for_timeout(400)
        check('切换到英语新闻板块', pg.locator('.view-header h1').inner_text() == '英语新闻' and pg.locator('.rd-imp-empty').count() == 1)
        check('空状态显示导入与同步按钮', pg.locator('.rd-imp-empty-actions .rd-imp-btn').count() == 2)

        # file:// 同步提示
        pg.locator('.rd-imp-bar .rd-imp-btn', has_text='同步').click(); pg.wait_for_timeout(400)
        toast = pg.locator('.rd-toast').inner_text()
        check('file:// 下同步给出明确提示', 'file://' in toast and 'news.json' in toast, toast[:80])

        # RSS 导入
        pg.locator('.rd-imp-bar .rd-imp-btn.primary').click(); pg.wait_for_timeout(350)
        check('打开导入对话框（3 个标签）', pg.locator('.rd-imp-sheet').count() == 1 and pg.locator('.imp-tab').count() == 3)
        pg.locator('.imp-xml-input').fill(RSS_XML)
        pg.locator('.imp-parse-btn').click(); pg.wait_for_timeout(350)
        prev_txt = pg.locator('.imp-preview').inner_text()
        check('解析 RSS 识别到 2 篇', '识别到 2 篇' in prev_txt and pg.locator('.imp-preview-item').count() == 2, prev_txt[:90].replace('\n', ' '))
        check('自动识别 VOA 为公有领域', pg.locator('.imp-license').input_value() == 'public-domain')
        check('批量导入不显示单篇标题编辑', pg.locator('.imp-preview-title').count() == 0)
        pg.locator('.imp-confirm').click(); pg.wait_for_timeout(450)
        check('确认导入后对话框关闭', pg.locator('.rd-imp-sheet').count() == 0)
        check('导入后显示 toast 与 2 张卡片', pg.locator('.rd-toast').count() == 1 and pg.locator('.imp-card').count() == 2, pg.locator('.rd-toast').inner_text() if pg.locator('.rd-toast').count() else '')
        st = get_state(pg)
        check('本机状态写入 2 篇导入文章', len(st['imported']) == 2 and all(a['section'] == 'news' for a in st['imported']))
        check('导入不写每日学习记录与打卡', not st['daily'] and st['streak'].get('current', 0) == 0)
        tab_txt = pg.locator('.rd-board', has_text='英语新闻').inner_text()
        check('板块标签显示数量 2', '2' in tab_txt.replace('英语新闻', '').strip(), tab_txt.replace('\n', ' '))

        # 重复导入去重
        pg.locator('.rd-imp-bar .rd-imp-btn.primary').click(); pg.wait_for_timeout(300)
        pg.locator('.imp-xml-input').fill(RSS_XML)
        pg.locator('.imp-parse-btn').click(); pg.wait_for_timeout(300)
        pg.locator('.imp-confirm').click(); pg.wait_for_timeout(300)
        check('重复导入被去重并提示未新增', pg.locator('.rd-imp-sheet').count() == 1 and '未新增' in pg.locator('.imp-error').inner_text())
        pg.locator('.rd-imp-sheet .modal-close').click(); pg.wait_for_timeout(250)
        check('关闭对话框后仍为 2 篇', pg.locator('.imp-card').count() == 2)

        # 粘贴文本导入
        pg.locator('.rd-imp-bar .rd-imp-btn.primary').click(); pg.wait_for_timeout(300)
        pg.locator('.imp-tab', has_text='粘贴网页').click(); pg.wait_for_timeout(200)
        pg.locator('.imp-pane input.text-input').nth(0).fill(MANUAL_TITLE)
        pg.locator('.imp-pane input.text-input').nth(1).fill('Manual Source')
        pg.locator('.imp-pane input.text-input').nth(2).fill('https://example.com/manual')
        pg.locator('.imp-pane input.text-input').nth(4).fill('2026-12-17')
        pg.locator('.imp-paste-text').fill(MANUAL_TEXT)
        pg.locator('.imp-parse-paste').click(); pg.wait_for_timeout(350)
        check('粘贴纯文本解析为 1 篇（2 段）', '识别到 1 篇' in pg.locator('.imp-preview').inner_text() and pg.locator('.imp-preview-item').count() == 1)
        check('单篇导入提供标题编辑并回填', pg.locator('.imp-preview-title').count() == 1 and pg.locator('.imp-preview-title').input_value() == MANUAL_TITLE)
        pg.locator('.imp-confirm').click(); pg.wait_for_timeout(400)
        check('手动粘贴导入后 3 篇', pg.locator('.imp-card').count() == 3)

        # 书签脚本 JSON 导入
        pg.locator('.rd-imp-bar .rd-imp-btn.primary').click(); pg.wait_for_timeout(300)
        pg.locator('.imp-tab', has_text='粘贴网页').click(); pg.wait_for_timeout(200)
        pg.locator('.imp-paste-text').fill(BM_JSON)
        pg.locator('.imp-parse-paste').click(); pg.wait_for_timeout(350)
        ptxt = pg.locator('.imp-preview').inner_text()
        check('书签脚本 JSON 提取标题与来源', 'Clipped Article' in ptxt and 'Example News' in ptxt, ptxt[:100].replace('\n', ' '))
        pg.locator('.imp-confirm').click(); pg.wait_for_timeout(400)
        check('书签脚本导入后 4 篇', pg.locator('.imp-card').count() == 4)
        st = get_state(pg)
        check('导入文章字段规范（无译文、含指标、来源链接）', all(a['translation'] == [] and a['metrics']['words'] > 0 and a['section'] == 'news' for a in st['imported']))

        # 打开导入文章阅读器
        card = pg.locator('.imp-card', has_text='VOA Test Story One')
        card.click(); pg.wait_for_timeout(600)
        check('导入文章在阅读器打开', pg.locator('.rd-title').inner_text() == 'VOA Test Story One')
        check('导入文章无译文按钮与译文段落', pg.locator('.rd-tool', has_text='译文').count() == 0 and pg.locator('.rd-zh').count() == 0)
        src_txt = pg.locator('.rd-source-imp').inner_text()
        check('页脚标注来源/链接/公有领域/个人学习', 'VOA Learning English' in src_txt and '原文链接' in src_txt and '公有领域' in src_txt and '个人学习' in src_txt, src_txt[:100].replace('\n', ' '))
        check('正文按词切分且无重点词/难句区块', pg.locator('.rd-en .rd-w').count() > 10 and pg.locator('.rd-notes').count() == 0)
        pg.locator('.rd-en .rd-w').first.click(); pg.wait_for_timeout(300)
        check('导入文章点词查义可用', pg.locator('.rd-sheet').count() == 1 and len(pg.locator('.rd-sheet-defs').inner_text()) > 0)
        pg.locator('.rd-sheet .modal-close').click(); pg.wait_for_timeout(200)

        # 阅读生词本：词库外的补充词也可一键加入
        pg.locator('.rd-en .rd-w').filter(has_text='famished').first.click(); pg.wait_for_timeout(300)
        check('查词面板提供「加入生词本」按钮', pg.locator('.rd-sheet-custom').count() == 1 and '加入生词本' in pg.locator('.rd-sheet-custom').inner_text())
        bk = pg.locator('.rd-sheet-banks').inner_text() if pg.locator('.rd-sheet-banks').count() else ''
        check('查词面板显示词库归属标签（famish → 托福词库）', '托福词库' in bk, bk.replace('\n',' '))
        pg.locator('.rd-sheet-custom').click(); pg.wait_for_timeout(350)
        st = get_state(pg)
        cw = next((v for k, v in st['customWords'].items() if k.startswith('famish')), {})
        check('加入生词本写入 customWords（按词典原形归一，含释义与来源标题）',
              cw.get('w', '').lower().startswith('famish') and any('饥' in x for x in cw.get('t', [])) and cw.get('from') == 'VOA Test Story One', cw)
        check('按钮切换为已在生词本', '已在生词本' in pg.locator('.rd-sheet-custom').inner_text())
        pg.locator('.rd-sheet-custom').click(); pg.wait_for_timeout(300)
        check('再次点击从生词本移出', not any(k.startswith('famish') for k in get_state(pg)['customWords']))
        pg.locator('.rd-sheet-custom').click(); pg.wait_for_timeout(300)
        pg.locator('.rd-sheet .modal-close').click(); pg.wait_for_timeout(200)

        # AI 讲解本地模式（标题中文名为空也不报错）
        pg.locator('.rd-tool', has_text='AI 讲解').click(); pg.wait_for_timeout(300)
        pg.locator('.rd-sent').first.click(); pg.wait_for_timeout(500)
        check('导入文章支持 AI 逐句讲解（本地引擎）', pg.locator('.rd-explain-sheet').count() == 1 and len(pg.locator('.ex-result').inner_text()) > 0)
        check('讲解弹层标题回退英文标题', 'VOA Test Story One' in pg.locator('.ex-from').inner_text(), pg.locator('.ex-from').inner_text())
        pg.locator('.rd-explain-sheet .modal-close').click(); pg.wait_for_timeout(200)
        pg.locator('.rd-tool', has_text='AI 讲解').click(); pg.wait_for_timeout(200)

        # 标已读不进入每日统计
        pg.locator('.rd-done-btn').click(); pg.wait_for_timeout(300)
        st = get_state(pg)
        done_ids = list(st['done'].keys())
        check('导入文章可标记已读且不写每日统计', len(done_ids) == 1 and done_ids[0].startswith('imp-') and not st['daily'] and st['streak'].get('current', 0) == 0, done_ids)
        pg.locator('.rd-back').click(); pg.wait_for_timeout(450)
        check('返回列表显示已读与统计', pg.locator('.imp-card .rd-done-tag').count() == 1 and '1' in pg.locator('.rd-imp-overview').inner_text())
        rt = get_state(pg)['readingTime']
        check('阅读器停留时长写入 reading.time（按天累计秒）', sum(rt.values()) >= 2, rt)

        # 刷新后持久化
        pg.reload(wait_until='load'); pg.wait_for_timeout(1100)
        pg.locator('.nav-item').nth(2).click(); pg.wait_for_timeout(500)
        pg.locator('.rd-board', has_text='英语新闻').click(); pg.wait_for_timeout(400)
        st = get_state(pg)
        check('刷新后导入文章与已读状态保留', pg.locator('.imp-card').count() == 4 and len(st['imported']) == 4 and len(st['done']) == 1)

        # 搜索
        pg.locator('.rd-search input').fill('Clipped'); pg.wait_for_timeout(300)
        check('导入列表搜索命中 1 篇', pg.locator('.imp-card').count() == 1 and 'Clipped Article' in pg.locator('.imp-card').inner_text())
        pg.locator('.rd-search input').fill(''); pg.wait_for_timeout(250)

        # 来源 / 已读状态 / 排序筛选
        check('导入筛选栏展示来源、状态与排序控件',
              pg.locator('.rd-imp-source').count() == 1 and pg.locator('.rd-imp-status').count() == 3 and pg.locator('.rd-imp-sort').count() == 1)
        pg.locator('.rd-imp-source').select_option('Example News'); pg.wait_for_timeout(300)
        check('按来源筛选命中 1 篇', pg.locator('.imp-card').count() == 1 and 'Clipped Article' in pg.locator('.imp-card').inner_text())
        pg.locator('.rd-imp-source').select_option(''); pg.wait_for_timeout(250)
        pg.locator('.rd-imp-status', has_text='已读').click(); pg.wait_for_timeout(300)
        check('按已读筛选命中 1 篇', pg.locator('.imp-card').count() == 1 and 'VOA Test Story One' in pg.locator('.imp-card').inner_text())
        pg.locator('.rd-imp-status', has_text='未读').click(); pg.wait_for_timeout(300)
        check('按未读筛选命中 3 篇', pg.locator('.imp-card').count() == 3)
        pg.locator('.rd-imp-sort').select_option('old'); pg.wait_for_timeout(300)
        check('最早优先排序把发布日期最早的排在前面', 'Clipped Article' in pg.locator('.imp-card').first.inner_text(), pg.locator('.imp-card').first.inner_text()[:60].replace('\n', ' '))
        pg.locator('.rd-imp-reset').click(); pg.wait_for_timeout(300)
        check('清空导入筛选恢复 4 篇', pg.locator('.imp-card').count() == 4 and pg.locator('.rd-imp-sort').input_value() == 'new')

        # 单篇删除
        pg.locator('.imp-card', has_text='Clipped Article').locator('.rd-imp-del').click(); pg.wait_for_timeout(300)
        check('删除前弹出确认框', pg.locator('.rd-confirm-sheet').count() == 1)
        pg.locator('.rd-confirm-ok').click(); pg.wait_for_timeout(350)
        check('确认删除后剩 3 篇', pg.locator('.imp-card').count() == 3 and len(get_state(pg)['imported']) == 3)

        # OPML 订阅列表
        pg.locator('.rd-imp-bar .rd-imp-btn.primary').click(); pg.wait_for_timeout(300)
        pg.locator('.imp-xml-input').fill(OPML_TEXT)
        pg.locator('.imp-parse-btn').click(); pg.wait_for_timeout(300)
        otxt = pg.locator('.imp-preview').inner_text()
        check('OPML 识别 2 个订阅源并给出 NAS 命令', '识别到 2 个订阅源' in otxt and pg.locator('.imp-feed-item').count() == 2 and 'fetch_feeds.py' in otxt, otxt[:120].replace('\n', ' '))
        pg.locator('.imp-tab', has_text='书签脚本').click(); pg.wait_for_timeout(250)
        check('书签脚本说明包含代码与复制按钮', pg.locator('.imp-code').count() == 1 and 'javascript:' in pg.locator('.imp-code').input_value() and pg.locator('.imp-copy-bm').count() == 1)
        pg.locator('.rd-imp-sheet .modal-close').click(); pg.wait_for_timeout(250)

        # 手机视口与暗黑
        pg.set_viewport_size({'width': 390, 'height': 800}); pg.wait_for_timeout(350)
        sw = pg.evaluate('() => ({ sw: document.documentElement.scrollWidth, iw: window.innerWidth })')
        check('390px 新闻列表无横向溢出', sw['sw'] <= sw['iw'] == 390, sw)
        pg.locator('.rd-imp-bar .rd-imp-btn.primary').click(); pg.wait_for_timeout(300)
        box = pg.locator('.rd-imp-sheet').bounding_box()
        msw = pg.evaluate('() => ({ sw: document.documentElement.scrollWidth, iw: window.innerWidth })')
        check('390px 导入弹层宽度适配', box and box['width'] <= 391 and box['x'] >= -1 and msw['sw'] <= 390, box)
        pg.screenshot(path=os.path.join(TMP, 'shot_reading_import_mobile.png'))
        pg.evaluate("() => { document.documentElement.dataset.theme = 'dark' }"); pg.wait_for_timeout(250)
        bg = pg.evaluate("() => getComputedStyle(document.querySelector('.rd-imp-sheet')).backgroundColor")
        check('暗黑模式导入弹层为深色底', bg not in ('rgb(255, 255, 255)', 'rgba(0, 0, 0, 0)'), bg)
        pg.screenshot(path=os.path.join(TMP, 'shot_reading_import_dark.png'))
        pg.locator('.rd-imp-sheet .modal-close').click(); pg.wait_for_timeout(250)

        # 清空板块
        pg.set_viewport_size({'width': 560, 'height': 1000}); pg.wait_for_timeout(250)
        pg.locator('.rd-imp-bar .rd-imp-btn.danger').click(); pg.wait_for_timeout(300)
        check('清空弹出确认框', pg.locator('.rd-confirm-sheet').count() == 1 and '3' in pg.locator('.rd-confirm-text').inner_text())
        pg.locator('.rd-confirm-clear').click(); pg.wait_for_timeout(400)
        st = get_state(pg)
        check('清空后导入列表与已读记录清空、名著进度不受影响', pg.locator('.imp-card').count() == 0 and len(st['imported']) == 0 and not any(k.startswith('imp-') for k in st['done']))

        # 词库页展示阅读生词本；统计页展示阅读统计面板
        pg.locator('.nav-item').nth(3).click(); pg.wait_for_timeout(600)
        check('词库页展示阅读生词本', pg.locator('.custom-word-panel').count() == 1 and 'famish' in pg.locator('.custom-word-item').first.inner_text().lower(),
              pg.locator('.custom-word-item').first.inner_text()[:80].replace('\n', ' ') if pg.locator('.custom-word-item').count() else '')
        pg.locator('.custom-word-del').first.click(); pg.wait_for_timeout(300)
        check('可从词库页移出生词本', pg.locator('.custom-word-item').count() == 0 and not get_state(pg)['customWords'])
        pg.locator('.nav-item').nth(5).click(); pg.wait_for_timeout(500)
        check('统计页展示阅读统计面板', pg.locator('.rd-stat-panel').count() == 1 and '阅读统计' in pg.locator('.rd-stat-panel').inner_text()
              and '读完篇数' in pg.locator('.rd-stat-panel').inner_text())
        check('全程导入流程无控制台错误', not errs, errs[:2])
        ctx.close()

        # ==================== B. HTTP 部署下 NAS 同步 ====================
        ctx2 = b.new_context(viewport={'width': 560, 'height': 1000})
        pg2 = ctx2.new_page()
        pg2.on('pageerror', lambda e: errs.append(str(e)))
        pg2.on('console', lambda m: errs.append(m.text) if m.type == 'error' else None)
        pg2.goto(HTTP_URL, wait_until='load'); pg2.wait_for_timeout(1200)
        pg2.locator('.nav-item').nth(2).click(); pg2.wait_for_timeout(500)
        pg2.locator('.rd-board', has_text='英语新闻').click(); pg2.wait_for_timeout(1100)
        toast = pg2.locator('.rd-toast').inner_text()
        check('HTTP 下进入英语新闻板块自动同步 news.json 新增 2 篇', '已自动同步' in toast and pg2.locator('.imp-card').count() == 2, toast[:80])
        check('自动同步卡片带来源、日期与许可标签', 'VOA Learning English' in pg2.locator('.imp-card').first.inner_text() and '公有领域' in pg2.locator('.imp-card').first.inner_text() and '2026-12-19' in pg2.locator('.imp-card').first.inner_text())
        check('自动同步开关默认开启', pg2.locator('.rd-autosync input').is_checked() and get_state(pg2)['autoSync'] is True)
        check('自动同步间隔默认 10 分钟且可调', pg2.locator('.rd-autosync-min').input_value() == '10')
        pg2.locator('.rd-autosync-min').select_option('30'); pg2.wait_for_timeout(350)
        check('切换自动同步间隔写入 reading.autoSyncMin', get_state(pg2)['autoSyncMin'] == 30, get_state(pg2)['autoSyncMin'])
        pg2.locator('.rd-autosync-min').select_option('10'); pg2.wait_for_timeout(300)
        pg2.locator('.rd-autosync input').uncheck(); pg2.wait_for_timeout(350)
        check('关闭自动同步写入本机偏好', get_state(pg2)['autoSync'] is False)
        pg2.locator('.rd-autosync input').check(); pg2.wait_for_timeout(500)
        check('重新开启自动同步且 10 分钟内不重复请求', get_state(pg2)['autoSync'] is True and pg2.locator('.imp-card').count() == 2)
        pg2.locator('.rd-imp-bar .rd-imp-btn', has_text='同步').click(); pg2.wait_for_timeout(700)
        check('自动同步后手动同步提示已是最新且不重复', '已是最新' in pg2.locator('.rd-toast').inner_text() and pg2.locator('.imp-card').count() == 2)
        pg2.screenshot(path=os.path.join(TMP, 'shot_reading_import_news.png'))

        pg2.locator('.rd-board', has_text='科技科普').click(); pg2.wait_for_timeout(1100)
        check('切换到科技科普板块', pg2.locator('.view-header h1').inner_text() == '科技科普')
        check('进入科技科普板块自动同步 science.json 新增 1 篇', pg2.locator('.imp-card').count() == 1 and 'NASA Test Discovery' in pg2.locator('.imp-card').inner_text())
        pg2.locator('.imp-card').first.click(); pg2.wait_for_timeout(550)
        check('同步文章阅读器显示 CC 许可与 NASA 来源', 'NASA Science' in pg2.locator('.rd-source-imp').inner_text() and '开放许可' in pg2.locator('.rd-source-imp').inner_text())
        pg2.locator('.rd-back').click(); pg2.wait_for_timeout(400)
        st2 = get_state(pg2)
        check('同步文章按板块存储且互不串板', len(st2['imported']) == 3 and sum(1 for a in st2['imported'] if a['section'] == 'science') == 1)
        check('HTTP 同步流程无控制台错误', not errs, errs[:2])
        pg2.screenshot(path=os.path.join(TMP, 'shot_reading_import_science.png'))
        ctx2.close()
        b.close()
finally:
    srv.shutdown()
    shutil.rmtree(http_dir, ignore_errors=True)

print('失败项:', fails)
import sys
sys.exit(1 if fails else 0)
