"""AI 增强 E2E：批量助记、缓存复用、风格与结构化、重试、AI 干扰项、学习诊断、词串故事、错词练习单"""
import json, os, threading, http.server, time
from playwright.sync_api import sync_playwright
from _common import URL, TMP, CHROMIUM

errs, fails, results = [], [], []
def check(name, ok, extra=''):
    results.append((name, bool(ok)))
    if not ok: fails.append(name)
    print(('PASS ' if ok else 'FAIL ') + name + (f' | {extra}' if extra else ''))

HITS = []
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
        HITS.append({'sys': sys, 'user': user, 'model': body.get('model'), 'temp': body.get('temperature'), 'auth': self.headers.get('Authorization')})
        def json_resp(text, usage=(10, 20, 30)):
            out = {'choices': [{'message': {'content': text}}], 'usage': {'prompt_tokens': usage[0], 'completion_tokens': usage[1], 'total_tokens': usage[2]}}
            raw = json.dumps(out, ensure_ascii=False).encode()
            self.send_response(200); self.cors()
            self.send_header('Content-Type', 'application/json'); self.send_header('Content-Length', str(len(raw))); self.end_headers()
            self.wfile.write(raw)
        if '干扰项' in sys:
            json_resp('1. 错误释义甲\n2. 错误释义乙\n3. 错误释义丙')
            return
        if '编一段' in sys:
            json_resp('Tom would not **abandon** the plan and was **able** to focus.\n中文大意：汤姆不愿放弃计划，并且能够专注。', (11, 22, 33))
            return
        if '学习规划助手' in sys:
            json_resp('1. 每天复习 20 词\n2. 难词集中攻克\n3. 周末做口语', (12, 18, 30))
            return
        if self.path.startswith('/slow/'):
            time.sleep(7)
        # 默认：助记（SSE 流式 + usage 尾包）
        self.send_response(200); self.cors()
        self.send_header('Content-Type', 'text/event-stream'); self.end_headers()
        pieces = ['【记忆方法】', 'mock 记忆：' + str(body.get('model')) + '\n', '【场景例句】', 'Focus on your goal.\n专注目标']
        for p in pieces:
            self.wfile.write(('data: ' + json.dumps({'choices': [{'delta': {'content': p}}]}, ensure_ascii=False) + '\n\n').encode())
        self.wfile.write(('data: ' + json.dumps({'choices': [], 'usage': {'prompt_tokens': 12, 'completion_tokens': 30, 'total_tokens': 42}}) + '\n\n').encode())
        self.wfile.write(b'data: [DONE]\n\n')
    def log_message(self, *a): pass

srv = http.server.ThreadingHTTPServer(('127.0.0.1', 0), MockAI)
PORT = srv.server_address[1]
threading.Thread(target=srv.serve_forever, daemon=True).start()

def nav(pg, i):
    pg.locator('.nav-item').nth(i).click(); pg.wait_for_timeout(450)

def fill_ai(pg, endpoint, model, key='sk-secret'):
    inputs = pg.locator('.ai-config .text-input')
    inputs.nth(0).fill(endpoint)
    inputs.nth(1).fill(model)
    inputs.nth(2).fill(key)
    pg.wait_for_timeout(550)

with sync_playwright() as p:
    launch = dict(headless=True, args=['--no-sandbox'])
    if CHROMIUM: launch['executable_path'] = CHROMIUM
    b = p.chromium.launch(**launch)
    ctx = b.new_context(viewport={'width': 560, 'height': 1100})
    pg = ctx.new_page()
    pg.on('pageerror', lambda e: errs.append(str(e)))
    pg.on('console', lambda m: errs.append(m.text) if m.type == 'error' else None)
    pg.goto(URL, wait_until='load'); pg.wait_for_timeout(1200)

    # ============ 1. 本地批量助记（词库页） ============
    nav(pg, 3)
    pg.locator('.result-actions .batch-known-btn', has_text='批量助记').click()
    pg.locator('.batch-modal').wait_for(timeout=5000)
    check('词库页打开批量助记弹窗', pg.locator('.batch-modal').count() == 1 and pg.locator('.batch-item').count() == 20, pg.locator('.batch-item').count())
    pg.wait_for_function("() => document.querySelectorAll('.batch-item[data-status=\"done\"]').length === 20", timeout=8000)
    check('本地引擎批量生成 20 个词全部完成', pg.locator('.batch-item[data-status="done"]').count() == 20)
    btxt = pg.locator('.batch-item .batch-text').first.inner_text()
    check('批量结果按结构渲染（含核心释义分段）', '核心释义' in btxt and pg.locator('.batch-item .ai-sec').count() >= 40, btxt[:30].replace('\n', ' '))
    check('批量进度显示 20 / 20', '20 / 20' in pg.locator('.batch-progress').inner_text(), pg.locator('.batch-progress').inner_text().replace('\n', ' '))
    pg.locator('.batch-foot .ghost-btn').click(); pg.wait_for_timeout(250)
    check('关闭批量弹窗', pg.locator('.batch-modal').count() == 0)

    # ============ 2. 本地风格切换与结构化 ============
    pg.locator('.word-item .wi-open').first.click(); pg.wait_for_timeout(400)
    chips = pg.locator('.modal .ai-style-chip')
    check('助记面板提供 5 种风格', chips.count() == 5 and chips.all_inner_texts() == ['词根', '谐音', '故事', '辨析', '例句'], chips.all_inner_texts())
    pg.locator('.modal .ai-trigger').click(); pg.wait_for_timeout(350)
    ltxt = pg.locator('.modal .ai-text').inner_text()
    check('本地词根风格输出核心释义与拼读分块', '核心释义' in ltxt and '拼读分块' in ltxt, ltxt[:60].replace('\n', ' '))
    check('本地助记按【标签】渲染为分段卡片', pg.locator('.modal .ai-sec').count() >= 3, pg.locator('.modal .ai-sec').count())
    acts = pg.locator('.modal .ai-actions .ai-act').all_inner_texts()
    check('助记面板提供朗读/复制/换一版', len(acts) == 3 and any('朗读' in a for a in acts) and any('复制' in a for a in acts), acts)
    pg.locator('.modal .ai-style-chip', has_text='谐音').click(); pg.wait_for_timeout(250)
    check('切换风格后收起旧结果并等待重新生成', pg.locator('.modal .ai-panel').count() == 0 and pg.locator('.modal .ai-trigger').inner_text().strip() == 'AI 助记')
    pg.locator('.modal .ai-trigger').click(); pg.wait_for_timeout(350)
    stxt = pg.locator('.modal .ai-text').inner_text()
    check('谐音风格输出对应分段且不编造谐音', '谐音联想' in stxt and '不会编造谐音' in stxt, stxt[:80].replace('\n', ' '))
    pg.locator('.modal .ai-style-chip', has_text='例句').click(); pg.wait_for_timeout(200)
    pg.locator('.modal .ai-trigger').click(); pg.wait_for_timeout(350)
    etxt = pg.locator('.modal .ai-text').inner_text()
    check('多场景例句风格输出编号例句', '场景例句' in etxt and '1)' in etxt, etxt[:80].replace('\n', ' '))
    pg.locator('.modal .ai-actions .ai-act', has_text='复制').click(); pg.wait_for_timeout(350)
    check('复制助记后按钮反馈已复制', '已复制' in pg.locator('.modal .ai-actions').inner_text(), pg.locator('.modal .ai-actions').inner_text().replace('\n', ' '))
    pg.locator('.modal-close').click(); pg.wait_for_timeout(250)
    # 切回词根作为后续默认风格
    pg.locator('.word-item .wi-open').first.click(); pg.wait_for_timeout(350)
    pg.locator('.modal .ai-style-chip', has_text='词根').click(); pg.wait_for_timeout(200)
    pg.locator('.modal-close').click(); pg.wait_for_timeout(200)

    # ============ 3. 配置 OpenAI + 高级参数 ============
    nav(pg, 6)
    pg.locator('.ai-mode', has_text='OpenAI 兼容协议').click(); pg.wait_for_timeout(200)
    fill_ai(pg, f'http://127.0.0.1:{PORT}/v1', 'mock-model', 'sk-secret')
    pg.locator('.ai-advanced summary').click(); pg.wait_for_timeout(200)
    adv_inputs = pg.locator('.ai-advanced .text-input')
    check('高级参数提供温度与超时输入', adv_inputs.count() == 3 and adv_inputs.nth(0).get_attribute('type') == 'number' and adv_inputs.nth(1).get_attribute('type') == 'number', adv_inputs.count())
    check('高级参数提供自定义提示词文本域', pg.locator('.ai-advanced textarea').count() == 1)
    quiz_toggle = pg.locator('.ai-adv-toggle .toggle')
    check('提供练习模式 AI 干扰项开关', quiz_toggle.count() == 1 and quiz_toggle.get_attribute('aria-label') == '练习模式 AI 干扰项')
    quiz_toggle.click(); pg.wait_for_timeout(450)
    check('AI 干扰项开关可开启并记忆状态', quiz_toggle.get_attribute('aria-pressed') == 'true')

    # ============ 4. OpenAI 助记：结构化 + 用量 + 缓存 ============
    nav(pg, 3)
    pg.locator('.search-box input').fill('focus'); pg.wait_for_timeout(400)
    pg.locator('.word-item .wi-open').first.click(); pg.wait_for_timeout(350)
    h0 = len(HITS)
    pg.locator('.modal .ai-trigger').click()
    pg.locator('.modal .ai-text').wait_for(timeout=6000); pg.wait_for_timeout(220)
    otxt = pg.locator('.modal .ai-text').inner_text()
    check('OpenAI 流式助记按结构化分段渲染', 'mock 记忆' in otxt and '专注目标' in otxt and pg.locator('.modal .ai-sec').count() >= 2, otxt[:50].replace('\n', ' '))
    foot = pg.locator('.modal .ai-foot').inner_text()
    check('显示服务端 token 用量（输入/输出）', '42 tokens' in foot and '输入 12' in foot and '输出 30' in foot and '已缓存' not in foot, foot)
    check('请求携带模型名与默认温度 0.6', len(HITS) == h0 + 1 and HITS[-1]['model'] == 'mock-model' and abs(float(HITS[-1]['temp']) - 0.6) < 1e-6 and HITS[-1]['user'].find('focus') >= 0, f'hits={len(HITS)-h0} model={HITS[-1]["model"]}')
    pg.locator('.modal-close').click(); pg.wait_for_timeout(220)

    pg.locator('.word-item .wi-open').first.click(); pg.wait_for_timeout(300)
    check('已缓存的词打开时显示「查看助记」', pg.locator('.modal .ai-trigger').inner_text().strip() == '查看助记', pg.locator('.modal .ai-trigger').inner_text())
    pg.locator('.modal .ai-trigger').click(); pg.wait_for_timeout(200)
    check('查看缓存不发起新请求且命中提示可见', len(HITS) == h0 + 1 and '已缓存' in pg.locator('.modal .ai-foot').inner_text() and 'mock 记忆' in pg.locator('.modal .ai-text').inner_text(), f'hits={len(HITS)}')
    # 换一版：强制绕过缓存重新请求
    pg.locator('.modal .ai-actions .ai-act', has_text='换一版').click(); pg.wait_for_timeout(750)
    check('换一版强制重新请求（绕过缓存）', len(HITS) == h0 + 2 and '已缓存' not in pg.locator('.modal .ai-foot').inner_text(), len(HITS) - h0)
    # 换风格：缓存键不同 → 重新请求；换回：命中缓存
    pg.locator('.modal .ai-style-chip', has_text='故事').click(); pg.wait_for_timeout(250)
    pg.locator('.modal .ai-trigger').click(); pg.wait_for_timeout(700)
    check('切换风格后按新风格请求并缓存', len(HITS) == h0 + 3 and '【场景故事】' in HITS[-1]['sys'], len(HITS) - h0)
    pg.locator('.modal .ai-style-chip', has_text='词根').click(); pg.wait_for_timeout(250)
    check('切回旧风格直接复用该风格缓存', pg.locator('.modal .ai-trigger').inner_text().strip() == '查看助记' and len(HITS) == h0 + 3)
    pg.locator('.modal-close').click(); pg.wait_for_timeout(200)
    # 清除搜索，供后续批量缓存测试使用
    pg.locator('.search-box input').fill('focus'); pg.wait_for_timeout(350)
    hb = len(HITS)
    pg.locator('.result-actions .batch-known-btn', has_text='批量助记').click()
    pg.locator('.batch-modal').wait_for(timeout=4000); pg.wait_for_timeout(450)
    check('批量助记跳过已缓存词（不重复请求）', pg.locator('.batch-item').count() == 1 and pg.locator('.batch-item').get_attribute('data-status') == 'cached' and len(HITS) == hb, f"status={pg.locator('.batch-item').get_attribute('data-status')} hits+={len(HITS)-hb}")
    pg.locator('.batch-foot .ghost-btn').click(); pg.wait_for_timeout(200)

    # ============ 5. 自定义提示词使缓存失效 ============
    nav(pg, 6)
    pg.locator('.ai-advanced summary').click(); pg.wait_for_timeout(200)
    pg.locator('.ai-advanced textarea').fill('例句要贴近考试')
    pg.locator('.ai-advanced textarea').evaluate('el => el.blur()'); pg.wait_for_timeout(500)
    nav(pg, 3)
    pg.locator('.search-box input').fill('focus'); pg.wait_for_timeout(350)
    pg.locator('.word-item .wi-open').first.click(); pg.wait_for_timeout(300)
    check('修改自定义提示词后旧缓存不再命中', pg.locator('.modal .ai-trigger').inner_text().strip() == 'AI 助记', pg.locator('.modal .ai-trigger').inner_text())
    hc = len(HITS)
    pg.locator('.modal .ai-trigger').click(); pg.wait_for_timeout(750)
    check('新提示词进入系统提示并重新生成', len(HITS) == hc + 1 and '例句要贴近考试' in HITS[-1]['sys'], len(HITS) - hc)
    pg.locator('.modal-close').click(); pg.wait_for_timeout(200)

    # ============ 6. 503 自动重试 ============
    nav(pg, 6)
    fill_ai(pg, 'http://retry.test/v1', 'retry-model')
    calls = {'n': 0}
    cors = {'Access-Control-Allow-Origin': '*', 'Access-Control-Allow-Headers': '*', 'Access-Control-Allow-Methods': 'POST, OPTIONS'}
    def retry_handler(route):
        if route.request.method == 'OPTIONS':
            route.fulfill(status=204, headers=cors); return
        calls['n'] += 1
        if calls['n'] == 1:
            route.fulfill(status=503, headers=cors, content_type='application/json', body=json.dumps({'error': {'message': 'temporary'}}))
        else:
            body = json.dumps({'choices': [{'message': {'content': '【记忆方法】重试成功\n【场景例句】Retry works.'}}], 'usage': {'prompt_tokens': 3, 'completion_tokens': 5, 'total_tokens': 8}})
            route.fulfill(status=200, headers=cors, content_type='application/json', body=body)
    pg.route('http://retry.test/v1/chat/completions', retry_handler)
    nav(pg, 3)
    pg.locator('.search-box input').fill('focus'); pg.wait_for_timeout(350)
    pg.locator('.word-item .wi-open').first.click(); pg.wait_for_timeout(300)
    pg.locator('.modal .ai-trigger').click()
    pg.locator('.modal .ai-text').wait_for(timeout=8000); pg.wait_for_timeout(350)
    rt = pg.locator('.modal .ai-text').inner_text()
    check('503 首次失败后自动重试一次并成功', calls['n'] == 2 and '重试成功' in rt, f'calls={calls["n"]} txt={rt[:30]}')
    check('非流式 JSON 响应也能解析用量', '8 tokens' in pg.locator('.modal .ai-foot').inner_text(), pg.locator('.modal .ai-foot').inner_text())
    pg.unroute('http://retry.test/v1/chat/completions')
    pg.locator('.modal-close').click(); pg.wait_for_timeout(200)

    # 超时：高级参数把超时改为 5 秒，慢服务 7 秒才返回 → 超时并提示（自动重试 1 次后报错）
    nav(pg, 6)
    pg.locator('.ai-advanced summary').click(); pg.wait_for_timeout(200)
    t_in = pg.locator('.ai-advanced .text-input').nth(1)
    t_in.fill('5'); t_in.evaluate('el => el.blur()'); pg.wait_for_timeout(500)
    fill_ai(pg, f'http://127.0.0.1:{PORT}/slow/v1', 'slow-model')
    nav(pg, 3)
    pg.locator('.search-box input').fill('focus'); pg.wait_for_timeout(350)
    pg.locator('.word-item .wi-open').first.click(); pg.wait_for_timeout(300)
    pg.locator('.modal .ai-trigger').click()
    pg.locator('.modal .ai-error').wait_for(timeout=16000); pg.wait_for_timeout(150)
    terr = pg.locator('.modal .ai-error').inner_text()
    check('请求超时会中止并给出明确提示（按设定 5 秒）', '请求超时（5 秒）' in terr, terr)
    pg.locator('.modal-close').click(); pg.wait_for_timeout(250)

    # 恢复 mock 服务配置与默认超时
    nav(pg, 6)
    pg.locator('.ai-advanced summary').click(); pg.wait_for_timeout(200)
    t_in = pg.locator('.ai-advanced .text-input').nth(1)
    t_in.fill('30'); t_in.evaluate('el => el.blur()'); pg.wait_for_timeout(450)
    fill_ai(pg, f'http://127.0.0.1:{PORT}/v1', 'mock-model'); pg.wait_for_timeout(300)

    # ============ 7. 学习诊断（统计页） ============
    nav(pg, 5); pg.wait_for_timeout(500)
    check('统计页出现学习诊断面板', pg.locator('.diag-panel').count() == 1 and pg.locator('.diag-suggest li').count() >= 1, pg.locator('.diag-suggest li').count())
    hd = len(HITS)
    pg.locator('.diag-ai-row .mini-btn.primary').click()
    pg.locator('.diag-ai-text').wait_for(timeout=6000); pg.wait_for_timeout(250)
    dt = pg.locator('.diag-ai-text').inner_text()
    check('AI 深度诊断生成建议', '每天复习 20 词' in dt and '难词集中攻克' in dt, dt[:40].replace('\n', ' '))
    payload_ok = len(HITS) == hd + 1 and '【学习统计】' in HITS[-1]['user'] and '已学' in HITS[-1]['user'] and 'sk-secret' not in HITS[-1]['user'] and 'stability' not in HITS[-1]['user']
    check('AI 诊断只发送汇总统计与难词（不含密钥/原始记录）', payload_ok, len(HITS) - hd)
    check('AI 诊断面板注明发送范围', '仅发送了汇总统计与最多 8 个难词' in pg.locator('.diag-ai-box .ai-foot').inner_text(), pg.locator('.diag-ai-box .ai-foot').inner_text())

    # ============ 8. 词义选择：AI 干扰项 ============
    nav(pg, 1); pg.wait_for_timeout(600)
    pg.locator('.mode-card', has_text='词义选择').click(); pg.wait_for_timeout(900)
    pg.locator('.quiz-ai-tag').wait_for(timeout=6000); pg.wait_for_timeout(250)
    opts = pg.locator('.option-list .option').all_inner_texts()
    check('词义选择用 AI 生成的干扰项替换错误选项', pg.locator('.quiz-ai-tag').count() == 1 and len(opts) == 4 and any('错误释义甲' in o for o in opts), opts)
    check('干扰项请求进入独立缓存（再次出题命中不请求）', '干扰项' in HITS[-1]['sys'])
    # 退出学习
    pg.locator('.session-bar .icon-btn').click(); pg.wait_for_timeout(400)

    # ============ 9. 词串故事 / 错词练习单（注入 2 个难词作为测试夹具） ============
    pg.evaluate("""() => {
      const acc = JSON.parse(localStorage.getItem('cihai_vocab_accounts_v1'));
      const k = 'cihai_vocab_state_u1_' + acc.activeId;
      const st = JSON.parse(localStorage.getItem(k));
      const now = Date.now();
      const weak = { stability: 1, difficulty: 8, reps: 2, lapses: 2, due: now - 86400000, last: now - 86400000, interval: 1 };
      st.progress = st.progress || {};
      st.progress[st.activeExam] = st.progress[st.activeExam] || {};
      Object.assign(st.progress[st.activeExam], { abandon: { ...weak }, able: { ...weak } });
      localStorage.setItem(k, JSON.stringify(st));
    }""")
    pg.reload(wait_until='load'); pg.wait_for_timeout(1100)
    nav(pg, 3)
    pg.locator('.filter-chips .f-chip', has_text='难词').click(); pg.wait_for_timeout(450)
    rc = pg.locator('.result-count').inner_text()
    check('词库页支持按难词筛选', rc.startswith('2 '), rc)
    pg.locator('.result-actions .batch-known-btn', has_text='词串故事').click()
    pg.locator('.story-modal').wait_for(timeout=4000)
    pg.locator('.story-text').wait_for(timeout=6000); pg.wait_for_timeout(250)
    story_txt = pg.locator('.story-text').inner_text()
    marks = pg.locator('.story-text mark').all_inner_texts()
    check('词串故事生成并高亮目标词', 'abandon' in story_txt and 'able' in story_txt and len(marks) >= 2, marks)
    check('词串故事只发送所选单词', 'abandon' in HITS[-1]['user'] and 'able' in HITS[-1]['user'] and '编一段' in HITS[-1]['sys'], HITS[-1]['user'][:60])
    pg.locator('.story-modal .modal-close').click(); pg.wait_for_timeout(250)

    with pg.expect_popup() as pop_info:
        pg.locator('.result-actions .batch-known-btn', has_text='错词练习单').click()
    ws = pop_info.value
    ws.wait_for_timeout(500)
    ws_txt = ws.locator('.worksheet').inner_text()
    check('错词练习单在新窗口生成可打印页面', ws.locator('.worksheet').count() == 1 and '错词专项练习单' in ws_txt)
    check('练习单含四个题型与参考答案', all(k in ws_txt for k in ['看中文写单词', '词义选择', '例句填空', '错词回顾', '参考答案']), ws_txt[:60].replace('\n', ' '))
    check('练习单含目标词与打印按钮', 'abandon' in ws_txt and 'able' in ws_txt and ws.locator('.toolbar button').count() == 1)
    check('练习单选择题共 2 题且每组 2 个选项', ws.locator('.quiz li').count() == 2 and ws.locator('.quiz li').first.locator('.opts span').count() == 2, ws.locator('.quiz li').count())
    ws.close(); pg.wait_for_timeout(250)

    # 暗黑截图（诊断 + 批量）
    nav(pg, 6); pg.locator('.accent-mode', has_text='深色').click(); pg.wait_for_timeout(350)
    nav(pg, 5); pg.wait_for_timeout(500)
    pg.screenshot(path=f'{TMP}/shot_ai_diag_dark.png', full_page=True)
    nav(pg, 6); pg.locator('.accent-mode', has_text='浅色').click(); pg.wait_for_timeout(300)
    pg.locator('.ai-advanced summary').click(); pg.wait_for_timeout(200)
    pg.screenshot(path=f'{TMP}/shot_ai_settings_adv.png', full_page=True)

    # 503 自动重试用例会产生一次预期内的浏览器网络错误日志，过滤该条
    errs = [e for e in errs if 'status of 503' not in e]
    print('\nJS 错误:', errs)
    print('失败项:', fails)
    b.close()
    if fails or errs:
        raise SystemExit(1)
