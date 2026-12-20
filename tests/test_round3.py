import json, os, threading, http.server, time
from playwright.sync_api import sync_playwright
from _common import URL, TMP, CHROMIUM

errs = []
results = []

def check(name, ok, extra=''):
    results.append((name, ok, extra))
    print(('PASS ' if ok else 'FAIL ') + name + (f' | {extra}' if extra else ''))

# ---------- mock OpenAI 兼容服务 ----------
AI_PIECES = ['1. 词根联想：', 'foc 表示“焦点”', '，focus 就是焦点。\n', '2. 易混：focus on 聚焦于\n', '3. Focus on your goal. 专注于你的目标。']
class MockAI(http.server.BaseHTTPRequestHandler):
    def cors(self):
        self.send_header('Access-Control-Allow-Origin', '*')
        self.send_header('Access-Control-Allow-Headers', '*')
        self.send_header('Access-Control-Allow-Methods', 'POST, OPTIONS')
    def do_OPTIONS(self):
        self.send_response(204); self.cors(); self.end_headers()
    def do_POST(self):
        n = int(self.headers.get('Content-Length', '0'))
        _ = self.rfile.read(n)
        if not self.path.endswith('/chat/completions'):
            self.send_response(404); self.cors(); self.end_headers(); return
        self.send_response(200); self.cors()
        self.send_header('Content-Type', 'text/event-stream'); self.end_headers()
        for piece in AI_PIECES:
            chunk = {'choices': [{'delta': {'content': piece}}]}
            self.wfile.write(('data: ' + json.dumps(chunk, ensure_ascii=False) + '\n\n').encode())
            self.wfile.flush()
            time.sleep(0.02)
        self.wfile.write(b'data: [DONE]\n\n'); self.wfile.flush()
    def log_message(self, *a): pass

srv = http.server.ThreadingHTTPServer(('127.0.0.1', 8765), MockAI)
threading.Thread(target=srv.serve_forever, daemon=True).start()

def nav(pg, i):
    pg.locator('.nav-item').nth(i).click()
    pg.wait_for_timeout(420)

with sync_playwright() as p:
    b = p.chromium.launch(headless=True, executable_path=CHROMIUM,
                          args=['--no-sandbox', '--use-fake-ui-for-media-stream', '--use-fake-device-for-media-stream'])
    ctx = b.new_context(viewport={'width': 560, 'height': 950}, accept_downloads=True)
    pg = ctx.new_page()
    pg.on('pageerror', lambda e: errs.append(f'PAGEERROR: {e}'))
    pg.on('console', lambda m: errs.append(f'CONSOLE: {m.text}') if m.type == 'error' else None)
    pg.on('dialog', lambda d: d.accept())

    # ============ 0. 迁移测试：旧版单用户数据 ============
    pg.goto(URL, wait_until='load'); pg.wait_for_timeout(900)
    legacy = {
        'activeExam': 'cet6', 'progress': {'cet6': {'abandon': {'stability': 3, 'difficulty': 4, 'reps': 2, 'lapses': 0, 'due': 9999999999999, 'last': 1700000000000, 'interval': 3}}},
        'settings': {'dailyGoal': 45}, 'daily': {}, 'favorites': {}, 'examDates': {}, 'streak': {'current': 2, 'last': '2026-12-18'},
    }
    pg.evaluate("""(legacy) => {
        localStorage.clear();
        localStorage.setItem('cihai_vocab_state_v1', JSON.stringify(legacy));
    }""", legacy)
    pg.reload(wait_until='load'); pg.wait_for_timeout(900)
    migrated = pg.evaluate("""() => {
        const acc = JSON.parse(localStorage.getItem('cihai_vocab_accounts_v1') || 'null');
        const u = acc && acc.users[0];
        const st = u && JSON.parse(localStorage.getItem('cihai_vocab_state_u1_' + u.id) || 'null');
        return { acc, legacyGone: !localStorage.getItem('cihai_vocab_state_v1'), st };
    }""")
    check('旧版数据迁移为管理员账户', bool(migrated['acc']) and len(migrated['acc']['users']) == 1 and migrated['acc']['users'][0]['role'] == 'admin' and migrated['legacyGone'])
    check('迁移后学习进度/设置保留', migrated['st'] and migrated['st']['activeExam'] == 'cet6' and migrated['st']['settings']['dailyGoal'] == 45 and 'abandon' in migrated['st']['progress']['cet6'])
    check('首页显示账户入口', pg.locator('.user-chip').count() == 1 and '我' in pg.locator('.user-chip').inner_text(), pg.locator('.user-chip').inner_text() if pg.locator('.user-chip').count() else '')
    # 重置为干净状态继续测试
    pg.evaluate("() => localStorage.clear()")
    pg.reload(wait_until='load'); pg.wait_for_timeout(900)
    check('全新启动创建默认管理员', pg.locator('.user-chip').count() == 1)

    # ============ 1. 暗黑模式 ============
    nav(pg, 6)
    pg.locator('.accent-mode', has_text='深色').click(); pg.wait_for_timeout(350)
    theme = pg.evaluate("() => ({ ds: document.documentElement.dataset.theme, bg: getComputedStyle(document.body).backgroundColor })")
    check('切换深色模式', theme['ds'] == 'dark' and theme['bg'] == 'rgb(11, 18, 34)', str(theme))
    pg.screenshot(path=f'{TMP}/shot_dark_settings.png', full_page=False)
    nav(pg, 0); pg.wait_for_timeout(300)
    pg.screenshot(path=f'{TMP}/shot_dark_home.png')
    nav(pg, 6)
    pg.locator('.accent-mode', has_text='浅色').click(); pg.wait_for_timeout(300)
    check('切回浅色模式', pg.evaluate("() => document.documentElement.dataset.theme") == 'light')

    # ============ 2. 本地离线 AI ============
    nav(pg, 3)
    pg.locator('.search-box input').fill('environment'); pg.wait_for_timeout(400)
    pg.locator('.word-item').first.click(); pg.wait_for_timeout(300)
    ai_trigger = pg.locator('.modal .ai-trigger')
    check('词库详情存在 AI 助记入口', ai_trigger.count() == 1)
    ai_trigger.click(); pg.wait_for_timeout(500)
    ai_text = pg.locator('.modal .ai-text').inner_text() if pg.locator('.modal .ai-text').count() else ''
    check('本地 AI 生成助记', ('核心释义' in ai_text) and ('拼读分块' in ai_text) and len(ai_text) > 60, f'长度 {len(ai_text)}')
    print('--- 本地助记片段 ---\n' + ai_text[:220])
    pg.screenshot(path=f'{TMP}/shot_ai_local_light.png')
    pg.locator('.modal-close').click(); pg.wait_for_timeout(200)

    # 卡片背面 AI
    nav(pg, 1)
    pg.locator('.mode-card', has_text='卡片记忆').click(); pg.wait_for_timeout(500)
    pg.locator('.reveal-btn').click(); pg.wait_for_timeout(400)
    check('单词卡片背面有 AI 入口', pg.locator('.ai-in-card .ai-trigger').count() == 1)
    pg.locator('.ai-in-card .ai-trigger').click(); pg.wait_for_timeout(400)
    check('卡片背面 AI 可用', pg.locator('.ai-in-card .ai-text').count() == 1)
    pg.screenshot(path=f'{TMP}/shot_ai_card.png')
    # 退出学习
    pg.locator('.session-bar .icon-btn').click(); pg.wait_for_timeout(300)

    # ============ 3. AI OpenAI 兼容协议（mock 流式服务） ============
    nav(pg, 6)
    pg.locator('.ai-mode', has_text='OpenAI 兼容协议').click(); pg.wait_for_timeout(200)
    inputs = pg.locator('.ai-config .text-input')
    inputs.nth(0).fill('http://127.0.0.1:8765/v1')
    inputs.nth(1).fill('mock-model')
    inputs.nth(2).fill('sk-test')
    pg.locator('.ai-config .mini-btn', has_text='测试连接').click()
    pg.wait_for_timeout(1200)
    test_txt = pg.locator('.ai-test').inner_text() if pg.locator('.ai-test').count() else ''
    check('OpenAI 兼容协议连接测试（流式）', '连接成功' in test_txt, test_txt)
    pg.wait_for_timeout(400)

    nav(pg, 3)
    pg.locator('.word-item').first.click(); pg.wait_for_timeout(250)
    pg.locator('.modal .ai-trigger').click(); pg.wait_for_timeout(900)
    stream_txt = pg.locator('.modal .ai-text').inner_text() if pg.locator('.modal .ai-text').count() else ''
    check('OpenAI 协议流式输出助记', ('foc 表示' in stream_txt) and ('专注于你的目标' in stream_txt), stream_txt[:60])
    pg.screenshot(path=f'{TMP}/shot_ai_openai.png')
    pg.locator('.modal-close').click(); pg.wait_for_timeout(200)
    # 切回本地
    nav(pg, 6)
    pg.locator('.ai-mode', has_text='本地离线引擎').click(); pg.wait_for_timeout(500)

    # ============ 4. 多用户 / 家长管理 ============
    pg.locator('.account-entry').click(); pg.wait_for_timeout(400)
    check('账户管理页打开', pg.locator('.account-view').count() == 1 and pg.locator('.user-card').count() == 1)
    pg.locator('.mini-btn', has_text='添加账户').click(); pg.wait_for_timeout(250)
    pg.locator('.add-form .text-input').nth(0).fill('小明')
    pg.locator('.add-form .role-pick button', has_text='学习成员').click()
    pg.locator('.add-form button[type=submit]').click(); pg.wait_for_timeout(400)
    check('管理员添加成员账户', pg.locator('.user-card').count() == 2 and '小明' in pg.locator('.user-list').inner_text())

    # 切到小明（无 PIN）
    xm_card = pg.locator('.user-card', has_text='小明')
    xm_card.locator('.mini-btn', has_text='切换').click(); pg.wait_for_timeout(600)
    check('切换到成员账户后回首页', pg.locator('.home-view').count() == 1 and '小明' in pg.locator('.user-chip').inner_text())
    # 小明 标记一个熟悉词
    nav(pg, 3)
    pg.locator('.word-item').first.locator('.wi-right button').nth(2).click(); pg.wait_for_timeout(350)
    pg.locator('.toast-msg').wait_for(count=0, timeout=2000) if pg.locator('.toast-msg').count() else None

    # 切回管理员：成员看不到家长管理按钮
    nav(pg, 6)
    pg.locator('.account-entry').click(); pg.wait_for_timeout(400)
    check('成员账户隐藏添加按钮', pg.locator('.mini-btn', has_text='添加账户').count() == 0)
    check('成员账户显示提示', pg.locator('.tip-box').count() >= 1)
    me_card = pg.locator('.user-card.me')
    check('管理员卡片显示小明已学 1 词', '已学' in me_card.locator('.uc-stats').inner_text() and me_card.locator('.uc-stats strong').nth(2).inner_text() == '1',
          me_card.locator('.uc-stats').inner_text().replace('\n', ' ') if me_card.count() else '')
    me_card.locator('.link-btn', has_text='学习详情').click(); pg.wait_for_timeout(300)
    check('家长查看学习详情', pg.locator('.uc-detail').count() == 1 and pg.locator('.uc-exam-row').count() >= 1)
    pg.screenshot(path=f'{TMP}/shot_accounts_member.png')
    # 切回 我
    pg.locator('.user-card', has_text='我').locator('.mini-btn', has_text='切换').click(); pg.wait_for_timeout(600)
    check('切回管理员账户', '我' in pg.locator('.user-chip').inner_text())
    # 数据隔离：管理员进度为空
    iso = pg.evaluate("""() => {
        const acc = JSON.parse(localStorage.getItem('cihai_vocab_accounts_v1'));
        const admin = acc.users.find(u => u.name === '我');
        const xm = acc.users.find(u => u.name === '小明');
        const a = JSON.parse(localStorage.getItem('cihai_vocab_state_u1_' + admin.id));
        const x = JSON.parse(localStorage.getItem('cihai_vocab_state_u1_' + xm.id));
        return { aWords: Object.keys(a.progress.cet4 || {}).length, xWords: Object.keys(x.progress.cet4 || {}).length, active: admin.id === acc.activeId }
    }""")
    check('账户数据互相隔离', iso['aWords'] == 0 and iso['xWords'] == 1 and iso['active'], str(iso))

    # 管理员给 我 设置 PIN
    nav(pg, 6)
    pg.locator('.account-entry').click(); pg.wait_for_timeout(350)
    pg.locator('.me-card .mini-btn', has_text='编辑资料').click(); pg.wait_for_timeout(250)
    pg.locator('.user-form.panel .text-input').last.fill('4321')
    pg.locator('.user-form.panel button[type=submit]').click(); pg.wait_for_timeout(350)
    pin_saved = pg.evaluate("""() => { const acc = JSON.parse(localStorage.getItem('cihai_vocab_accounts_v1')); return acc.users.find(u => u.name === '我').pin }""")
    check('设置管理员 PIN', pin_saved == '4321')
    # 切到小明
    pg.locator('.user-card', has_text='小明').locator('.mini-btn', has_text='切换').click(); pg.wait_for_timeout(550)
    # 尝试切回 我 → 需要 PIN
    nav(pg, 6); pg.locator('.account-entry').click(); pg.wait_for_timeout(350)
    pg.locator('.user-card', has_text='我').locator('.mini-btn', has_text='切换').click(); pg.wait_for_timeout(250)
    check('受 PIN 保护的账户弹出输入框', pg.locator('.pin-form').count() == 1)
    pg.locator('.pin-form input').fill('0000')
    pg.locator('.pin-form button[type=submit]').click(); pg.wait_for_timeout(300)
    check('错误 PIN 被拒绝', pg.locator('.form-err').count() == 1 and '不正确' in pg.locator('.form-err').inner_text())
    pg.locator('.pin-form input').fill('4321')
    pg.locator('.pin-form button[type=submit]').click(); pg.wait_for_timeout(600)
    check('正确 PIN 切换成功', pg.locator('.home-view').count() == 1 and '我' in pg.locator('.user-chip').inner_text())
    pg.screenshot(path=f'{TMP}/shot_home_multi.png')

    # ============ 5. 备份 / 恢复 ============
    nav(pg, 6)
    with pg.expect_download() as dl:
        pg.locator('.data-btn', has_text='导出当前账户').click()
    d1 = f'{TMP}/backup_admin.json'
    dl.value.save_as(d1)
    b1 = json.load(open(d1))
    check('导出当前账户备份', b1.get('kind') == 'user-backup' and b1.get('user', {}).get('name') == '我' and 'progress' in b1.get('state', {}))

    with pg.expect_download() as dl2:
        pg.locator('.data-btn', has_text='导出全部账户').click()
    d2 = f'{TMP}/backup_full.json'
    dl2.value.save_as(d2)
    b2 = json.load(open(d2))
    check('导出全部账户备份', b2.get('kind') == 'full-backup' and len(b2.get('accounts', {}).get('users', [])) == 2 and len(b2.get('states', {})) == 2)

    # 导入单账户备份 → 恢复为新账户
    pg.locator('.import-btn input[type=file]').set_input_files(d1); pg.wait_for_timeout(400)
    check('识别单账户备份', pg.locator('.import-card').count() == 1 and '账户备份 · 我' in pg.locator('.import-title').inner_text())
    pg.locator('.import-actions .data-btn', has_text='恢复为新账户').click(); pg.wait_for_timeout(500)
    acc_now = pg.evaluate("() => JSON.parse(localStorage.getItem('cihai_vocab_accounts_v1'))")
    check('恢复为新账户', any(u['name'] == '我（恢复）' for u in acc_now['users']) and len(acc_now['users']) == 3, str([u['name'] for u in acc_now['users']]))

    # 修改当前账户数据后，用单账户备份覆盖恢复
    nav(pg, 1); pg.locator('.mode-card', has_text='卡片记忆').click(); pg.wait_for_timeout(400)
    pg.locator('.reveal-btn').click(); pg.wait_for_timeout(250)
    pg.locator('.rate-btn.good').click(); pg.wait_for_timeout(500)
    pg.locator('.session-bar .icon-btn').click(); pg.wait_for_timeout(300)
    nav(pg, 6)
    pg.locator('.import-btn input[type=file]').set_input_files(d1); pg.wait_for_timeout(350)
    pg.locator('.import-actions .data-btn', has_text='覆盖当前账户').click(); pg.wait_for_timeout(500)
    after_restore = pg.evaluate("""() => { const acc = JSON.parse(localStorage.getItem('cihai_vocab_accounts_v1')); const me = acc.users.find(u => u.id === acc.activeId); const st = JSON.parse(localStorage.getItem('cihai_vocab_state_u1_' + me.id)); return Object.keys(st.progress.cet4 || {}).length }""")
    check('覆盖恢复当前账户', after_restore == 0, f'cet4 词数 {after_restore}')

    # 全量备份恢复（先删掉一个账户再恢复）
    pg.locator('.account-entry').click(); pg.wait_for_timeout(350)
    # 删除 我（恢复）账户
    rec_card = pg.locator('.user-card', has_text='我（恢复）')
    rec_card.locator('.mini-btn.danger').click(); pg.wait_for_timeout(450)
    check('删除账户', pg.locator('.user-card').count() == 2)
    pg.locator('.acct-head .icon-btn').click(); pg.wait_for_timeout(350)
    pg.locator('.import-btn input[type=file]').set_input_files(d2); pg.wait_for_timeout(400)
    check('识别全量备份', '全量备份 · 2 个账户' in pg.locator('.import-title').inner_text())
    pg.locator('.import-actions .data-btn', has_text='覆盖恢复全部账户').click(); pg.wait_for_timeout(700)
    rest = pg.evaluate("""() => { const acc = JSON.parse(localStorage.getItem('cihai_vocab_accounts_v1')); const names = acc.users.map(u => u.name); const xm = acc.users.find(u => u.name === '小明'); const st = JSON.parse(localStorage.getItem('cihai_vocab_state_u1_' + xm.id)); return { names, xmWords: Object.keys(st.progress.cet4 || {}).length, theme: document.documentElement.dataset.theme } }""")
    check('全量备份恢复账户与数据', sorted(rest['names']) == sorted(['我', '小明']) and rest['xmWords'] == 1, str(rest))

    # 旧版单账户备份兼容
    legacy_file = f'{TMP}/legacy_backup.json'
    json.dump(legacy, open(legacy_file, 'w'))
    nav(pg, 6)
    pg.locator('.import-btn input[type=file]').set_input_files(legacy_file); pg.wait_for_timeout(350)
    check('兼容旧版单账户备份', pg.locator('.import-card').count() == 1 and '旧版备份' in pg.locator('.import-title').inner_text())
    pg.locator('.import-actions .mini-btn', has_text='取消').click(); pg.wait_for_timeout(200)

    # ============ 6. 刷新后持久化 ============
    pg.reload(wait_until='load'); pg.wait_for_timeout(900)
    pg_state = pg.evaluate("""() => { const acc = JSON.parse(localStorage.getItem('cihai_vocab_accounts_v1')); return { n: acc.users.length, chip: document.querySelector('.user-chip')?.innerText } }""")
    check('刷新后多账户与当前用户保持', pg_state['n'] == 2 and '我' in (pg_state['chip'] or ''), str(pg_state))

    # 暗黑模式截图（词库详情）
    nav(pg, 6); pg.locator('.accent-mode', has_text='深色').click(); pg.wait_for_timeout(350)
    nav(pg, 3); pg.locator('.search-box input').fill('abandon'); pg.wait_for_timeout(350)
    pg.locator('.word-item').first.click(); pg.wait_for_timeout(250)
    pg.locator('.modal .ai-trigger').click(); pg.wait_for_timeout(500)
    pg.screenshot(path=f'{TMP}/shot_dark_modal.png')
    pg.locator('.modal-close').click(); pg.wait_for_timeout(200)
    nav(pg, 0); pg.screenshot(path=f'{TMP}/shot_dark_home2.png')
    nav(pg, 6); pg.screenshot(path=f'{TMP}/shot_dark_settings2.png')
    pg.locator('.account-entry').click(); pg.wait_for_timeout(350)
    pg.screenshot(path=f'{TMP}/shot_dark_accounts.png', full_page=True)
    # 回到浅色
    pg.locator('.acct-head .icon-btn').click(); pg.wait_for_timeout(300)
    pg.locator('.accent-mode', has_text='浅色').click(); pg.wait_for_timeout(300)

    # ============ 7. 关于页 ============
    pg.locator('.about-entry').click(); pg.wait_for_timeout(350)
    about_txt = pg.locator('.about-view').inner_text()
    check('设置页可进入关于页', pg.locator('.about-view h1').inner_text() == '关于词海' and 'liusir' in about_txt)
    check('关于页包含作者与版本', '作者：liusir' in about_txt and 'v1.2.0' in about_txt and 'Vocab Master' in about_txt)
    check('关于页包含特性/隐私/来源/免责声明', all(k in about_txt for k in ['主要特性', '数据与隐私', '数据来源与许可', '使用提示与免责声明', 'Project Gutenberg', 'ECDICT']))
    pg.set_viewport_size({'width': 390, 'height': 844}); pg.wait_for_timeout(250)
    sw = pg.evaluate('() => ({ sw: document.documentElement.scrollWidth, iw: window.innerWidth })')
    check('关于页 390px 无横向溢出', sw['sw'] <= sw['iw'], str(sw))
    pg.screenshot(path=f'{TMP}/shot_about_390.png', full_page=True)
    pg.set_viewport_size({'width': 560, 'height': 950}); pg.wait_for_timeout(200)
    pg.locator('.about-view .acct-head .icon-btn').click(); pg.wait_for_timeout(300)
    check('关于页返回设置', pg.locator('.about-entry').count() == 1 and pg.locator('.about-view').count() == 0)

    b.close()

srv.shutdown()
print('\n=== JS 错误 ===')
for e in errs:
    print(e)
print('错误数:', len(errs))
fails = [r for r in results if not r[1]]
print(f'结果: {len(results) - len(fails)}/{len(results)} 通过')
if fails:
    for f in fails:
        print('  FAIL:', f[0], f[2])
