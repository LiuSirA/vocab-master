"""AI 逐句讲解 E2E：本地离线降级、OpenAI 兼容流式讲解、结构化渲染、缓存/重新生成/复制、
阅读进度不受影响、暗黑模式与 390px 手机视口"""
import json, threading, http.server
from playwright.sync_api import sync_playwright
from _common import URL, TMP, CHROMIUM

errs, fails = [], []

def check(name, ok, extra=''):
    print(('PASS' if ok else 'FAIL') + ' - ' + name + (f' | {extra}' if extra else ''))
    if not ok:
        fails.append(name)

def get_state(pg):
    return pg.evaluate("""() => {
        const a = JSON.parse(localStorage.getItem('cihai_vocab_accounts_v1'));
        const s = JSON.parse(localStorage.getItem('cihai_vocab_state_u1_' + a.activeId));
        const mn = s.mnemonics || {};
        return {
            reading: s.reading || null, daily: s.daily || {}, streak: s.streak || {},
            exKeys: Object.keys(mn).filter((k) => k.startsWith('ex|')),
            mn,
        };
    }""")

HITS = []
EX_PIECES = ['【直译】', '那只乌鸦口渴得要命。\n', '【结构】', '主句用 and 连接两个并列动作。\n',
             '【词汇】', 'crow = 乌鸦；pitcher = 水罐\n', '【点拨】', '先抓住 tried everything to reach the water。']

class MockAI(http.server.BaseHTTPRequestHandler):
    def cors(self):
        self.send_header('Access-Control-Allow-Origin', '*')
        self.send_header('Access-Control-Allow-Headers', '*')
        self.send_header('Access-Control-Allow-Methods', 'POST, OPTIONS')
    def do_OPTIONS(self):
        self.send_response(204); self.cors(); self.end_headers()
    def do_POST(self):
        n = int(self.headers.get('Content-Length', '0'))
        body = json.loads(self.rfile.read(n) or b'{}')
        msgs = body.get('messages') or []
        sys = (msgs[0] or {}).get('content', '') if msgs else ''
        user = (msgs[-1] or {}).get('content', '') if msgs else ''
        HITS.append({'sys': sys, 'user': user, 'model': body.get('model'), 'temp': body.get('temperature'),
                     'auth': self.headers.get('Authorization')})
        self.send_response(200); self.cors()
        self.send_header('Content-Type', 'text/event-stream'); self.end_headers()
        pieces = EX_PIECES if '英语阅读精讲' in sys else ['【记忆方法】', 'mock']
        for p in pieces:
            self.wfile.write(('data: ' + json.dumps({'choices': [{'delta': {'content': p}}]}, ensure_ascii=False) + '\n\n').encode())
        self.wfile.write(('data: ' + json.dumps({'choices': [], 'usage': {'prompt_tokens': 30, 'completion_tokens': 40, 'total_tokens': 70}}) + '\n\n').encode())
        self.wfile.write(b'data: [DONE]\n\n')
    def log_message(self, *a):
        pass

srv = http.server.ThreadingHTTPServer(('127.0.0.1', 0), MockAI)
PORT = srv.server_address[1]
threading.Thread(target=srv.serve_forever, daemon=True).start()

with sync_playwright() as p:
    b = p.chromium.launch(headless=True, executable_path=CHROMIUM, args=['--no-sandbox'])
    ctx = b.new_context(viewport={'width': 560, 'height': 1000})
    pg = ctx.new_page()
    pg.on('pageerror', lambda e: errs.append(str(e)))
    pg.on('console', lambda m: errs.append(m.text) if m.type == 'error' else None)
    pg.goto(URL, wait_until='load'); pg.wait_for_timeout(1200)

    # ============ 1. 本地离线降级模式 ============
    pg.locator('.nav-item').nth(2).click(); pg.wait_for_timeout(650)
    pg.locator('.rd-card').first.click(); pg.wait_for_timeout(600)
    check('阅读器工具条提供「AI 讲解」', pg.locator('.rd-tool', has_text='AI 讲解').count() == 1)
    pg.locator('.rd-tool', has_text='AI 讲解').click(); pg.wait_for_timeout(400)
    check('开启逐句讲解后显示提示条', pg.locator('.ex-mode-tip').count() == 1 and '逐句讲解已开启' in pg.locator('.ex-mode-tip').inner_text())
    n_sent = pg.locator('.rd-sent').count()
    check('正文按句切分为可点击句子', n_sent >= 3 and pg.locator('.rd-en .rd-w').count() == 0, n_sent)
    pg.locator('.rd-sent').first.click(); pg.wait_for_timeout(500)
    check('点击句子打开讲解弹层', pg.locator('.rd-explain-sheet').count() == 1)
    check('弹层展示所选原句', 'FAMISHED FOX' in pg.locator('.ex-sentence').inner_text().upper(), pg.locator('.ex-sentence').inner_text()[:60])
    titles = pg.locator('.ex-result .ai-sec-title').all_inner_texts()
    check('本地引擎输出重点词汇/句式提示/说明三段', titles == ['重点词汇', '句式提示', '说明'] and pg.locator('.ex-result .ai-sec').count() == 3, titles)
    ltxt = pg.locator('.ex-result').inner_text()
    check('本地讲解含词典释义与离线说明', '狐狸' in ltxt or 'sour' in ltxt.lower() or '狐狸' in ltxt, ltxt[:80].replace('\n', ' '))
    check('本地模式提示配置 OpenAI 可获得逐句译文', 'OpenAI 兼容服务' in ltxt and '本地离线引擎' in pg.locator('.ex-meta').inner_text(), pg.locator('.ex-meta').inner_text()[:60])
    check('本地模式不发起网络请求', len(HITS) == 0, len(HITS))
    pg.locator('.rd-explain-sheet .modal-close').click(); pg.wait_for_timeout(250)
    check('关闭讲解弹层', pg.locator('.rd-explain-sheet').count() == 0)
    pg.locator('.rd-tool', has_text='AI 讲解').click(); pg.wait_for_timeout(250)
    check('退出逐句讲解恢复点词模式', pg.locator('.rd-sent').count() == 0 and pg.locator('.rd-en .rd-w').count() > 30 and pg.locator('.ex-mode-tip').count() == 0)
    pg.locator('.rd-back').click(); pg.wait_for_timeout(400)

    # ============ 2. 配置 OpenAI 兼容服务 ============
    pg.locator('.nav-item').nth(6).click(); pg.wait_for_timeout(450)
    pg.locator('.ai-mode', has_text='OpenAI 兼容协议').click(); pg.wait_for_timeout(200)
    ai_inputs = pg.locator('.ai-config .text-input')
    ai_inputs.nth(0).fill(f'http://127.0.0.1:{PORT}/v1')
    ai_inputs.nth(1).fill('mock-model')
    ai_inputs.nth(2).fill('sk-secret')
    pg.wait_for_timeout(600)

    # ============ 3. OpenAI 流式逐句讲解 + 结构化渲染 ============
    pg.locator('.nav-item').nth(2).click(); pg.wait_for_timeout(650)
    pg.locator('.rd-card').first.click(); pg.wait_for_timeout(600)
    pg.locator('.rd-tool', has_text='AI 讲解').click(); pg.wait_for_timeout(350)
    pg.locator('.rd-sent').first.click()
    pg.wait_for_selector('.ex-result .ai-sec', timeout=6000); pg.wait_for_timeout(250)
    titles = pg.locator('.ex-result .ai-sec-title').all_inner_texts()
    check('OpenAI 讲解按四段结构渲染', titles == ['直译', '结构', '词汇', '点拨'], titles)
    rtxt = pg.locator('.ex-result').inner_text()
    check('流式内容完整呈现', '那只乌鸦口渴得要命' in rtxt and 'crow = 乌鸦' in rtxt and '先抓住' in rtxt, rtxt[:80].replace('\n', ' '))
    check('请求只调用一次且为逐句讲解任务', len(HITS) == 1 and '英语阅读精讲' in HITS[-1]['sys'], len(HITS))
    check('请求携带模型、Key 与原句上下文', HITS[-1]['model'] == 'mock-model' and HITS[-1]['auth'] == 'Bearer sk-secret'
          and 'FAMISHED FOX' in HITS[-1]['user'].upper() and '狐狸和葡萄' in HITS[-1]['user'], HITS[-1]['user'][:70].replace('\n', ' '))
    meta = pg.locator('.ex-meta').inner_text()
    check('展示模型与用量说明', 'mock-model' in meta and '70 tokens' in meta, meta[:70])
    check('重新生成后显示用量但未标缓存', '本机缓存' not in meta)
    pg.locator('.ex-actions .rd-sheet-btn', has_text='复制').click(); pg.wait_for_timeout(300)
    check('复制讲解文本有反馈', '已复制' in pg.locator('.ex-actions').inner_text())
    st = get_state(pg)
    check('讲解结果写入本机 ex| 缓存', len(st['exKeys']) == 1 and '那只乌鸦' in st['mn'][st['exKeys'][0]]['t'], st['exKeys'])
    check('讲解不写阅读进度与学习统计', not st['reading']['done'] and not st['daily'] and st['streak'].get('current', 0) == 0)

    # ============ 4. 缓存命中与重新生成 ============
    pg.locator('.rd-explain-sheet .modal-close').click(); pg.wait_for_timeout(250)
    pg.locator('.rd-sent').first.click(); pg.wait_for_selector('.ex-result .ai-sec', timeout=4000); pg.wait_for_timeout(250)
    check('再次点击同一句命中缓存不请求', len(HITS) == 1 and '本机缓存' in pg.locator('.ex-meta').inner_text(), len(HITS))
    check('缓存命中仍渲染结构化讲解', pg.locator('.ex-result .ai-sec').count() == 4 and '直译' in pg.locator('.ex-result').inner_text())
    pg.locator('.ex-actions .rd-sheet-btn', has_text='重新生成').click()
    pg.wait_for_function("() => !document.querySelector('.ex-meta').textContent.includes('本机缓存')", timeout=5000)
    pg.wait_for_timeout(350)
    check('重新生成强制绕过缓存', len(HITS) == 2 and 'mock-model' in pg.locator('.ex-meta').inner_text(), len(HITS))
    check('重新生成后提示 toast', '已重新生成讲解' in pg.locator('.rd-toast').inner_text() if pg.locator('.rd-toast').count() else False)
    pg.locator('.rd-explain-sheet .modal-close').click(); pg.wait_for_timeout(250)

    # ============ 5. 切句与切文章行为 ============
    if n_sent >= 2:
        pg.locator('.rd-sent').nth(1).click(); pg.wait_for_selector('.ex-result .ai-sec', timeout=5000); pg.wait_for_timeout(250)
        check('切换句子重新讲解并高亮当前句', len(HITS) == 3 and pg.locator('.rd-sent.active').count() == 1, len(HITS))
        check('换句后缓存累积为 2 条', len(get_state(pg)['exKeys']) == 2)
        pg.locator('.rd-explain-sheet .modal-close').click(); pg.wait_for_timeout(250)
    # 切到另一篇再回来：打开书单、进第二篇
    pg.locator('.rd-back').click(); pg.wait_for_timeout(350)
    pg.locator('.rd-card').nth(1).click(); pg.wait_for_timeout(500)
    pg.locator('.rd-tool', has_text='AI 讲解').click(); pg.wait_for_timeout(300)
    pg.locator('.rd-sent').first.click(); pg.wait_for_selector('.ex-result .ai-sec', timeout=5000); pg.wait_for_timeout(250)
    check('其他篇目首句独立讲解（不复用别篇缓存）', len(HITS) == 4 and pg.locator('.ex-sentence').inner_text() != '')
    pg.locator('.rd-explain-sheet .modal-close').click(); pg.wait_for_timeout(200)
    pg.locator('.rd-tool', has_text='AI 讲解').click(); pg.wait_for_timeout(200)
    check('退出逐句模式恢复点词', pg.locator('.rd-en .rd-w').count() > 20)

    # ============ 6. 暗黑模式 ============
    pg.locator('.rd-back').click(); pg.wait_for_timeout(300)
    pg.locator('.nav-item').nth(6).click(); pg.wait_for_timeout(400)
    pg.locator('.accent-mode', has_text='深色').click(); pg.wait_for_timeout(350)
    pg.locator('.nav-item').nth(2).click(); pg.wait_for_timeout(500)
    pg.locator('.rd-card').first.click(); pg.wait_for_timeout(500)
    pg.locator('.rd-tool', has_text='AI 讲解').click(); pg.wait_for_timeout(300)
    pg.locator('.rd-sent').first.click(); pg.wait_for_selector('.ex-result .ai-sec', timeout=4000); pg.wait_for_timeout(300)
    sheet_bg = pg.evaluate("() => getComputedStyle(document.querySelector('.rd-explain-sheet')).backgroundColor")
    check('暗黑模式讲解弹层为深色底', sheet_bg not in ('rgb(255, 255, 255)', 'rgba(0, 0, 0, 0)'), sheet_bg)
    pg.screenshot(path=f'{TMP}/shot_reading_ai_explain_dark.png')
    pg.locator('.rd-explain-sheet .modal-close').click(); pg.wait_for_timeout(200)
    ctx.close()

    # ============ 7. 390px 手机视口 ============
    ctx2 = b.new_context(viewport={'width': 390, 'height': 844})
    m = ctx2.new_page()
    m.on('pageerror', lambda e: errs.append('mobile: ' + str(e)))
    m.on('console', lambda msg: errs.append('mobile: ' + msg.text) if msg.type == 'error' else None)
    m.goto(URL, wait_until='load'); m.wait_for_timeout(1200)
    m.locator('.nav-item').nth(2).click(); m.wait_for_timeout(550)
    m.locator('.rd-card').first.click(); m.wait_for_timeout(500)
    m.locator('.rd-tool', has_text='AI 讲解').click(); m.wait_for_timeout(350)
    ov = m.evaluate("() => ({ sw: document.documentElement.scrollWidth, iw: window.innerWidth })")
    check('手机视口逐句模式无横向溢出', ov['sw'] <= ov['iw'] + 1, ov)
    m.screenshot(path=f'{TMP}/shot_reading_ai_mode_mobile.png')
    m.locator('.rd-sent').first.click(); m.wait_for_selector('.ex-result .ai-sec', timeout=4000); m.wait_for_timeout(300)
    box = m.locator('.rd-explain-sheet').bounding_box()
    check('手机视口讲解弹层宽度适配', bool(box) and box['width'] <= 391 and box['x'] >= -1, box)
    m.screenshot(path=f'{TMP}/shot_reading_ai_explain_mobile.png')
    m.locator('.rd-explain-sheet .modal-close').click(); m.wait_for_timeout(200)
    m.locator('.rd-back').click(); m.wait_for_timeout(250)
    ctx2.close()
    b.close()

check('全程无控制台错误', not errs, errs[:3])
print('\n失败项:', fails)
raise SystemExit(1 if (fails or errs) else 0)
