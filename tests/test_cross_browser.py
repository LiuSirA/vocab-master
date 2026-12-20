# 跨浏览器冒烟：在 Firefox 与 WebKit(Safari 内核) 中加载单文件产物并跑核心路径
# 需要已安装 Playwright 的 firefox / webkit（python3 -m playwright install firefox webkit）；缺失时自动跳过并说明
from playwright.sync_api import sync_playwright
from _common import URL, TMP

fails = []
errs = []

def check(tag, name, cond, extra=''):
    print(('PASS' if cond else 'FAIL'), '-', f'[{tag}]', name, ('| ' + str(extra) if extra else ''))
    if not cond:
        fails.append(f'[{tag}] {name}')

with sync_playwright() as p:
    for bname in ['firefox', 'webkit']:
        launcher = getattr(p, bname)
        try:
            b = launcher.launch(headless=True)
        except Exception as e:
            print(f'SKIP - [{bname}] 浏览器不可用：{str(e).splitlines()[0][:100]}')
            continue
        tag = bname
        ctx = b.new_context(viewport={'width': 560, 'height': 1000})
        pg = ctx.new_page()
        pg.on('pageerror', lambda e, t=tag: errs.append(f'[{t}] PAGEERROR: {e}'))
        pg.on('console', lambda m, t=tag: errs.append(f'[{t}] CONSOLE: {m.text}') if m.type == 'error' else None)
        pg.goto(URL, wait_until='load'); pg.wait_for_timeout(1500)

        # 1. 基础加载与导航
        labels = pg.locator('.nav-item').all_inner_texts()
        check(tag, '加载成功且 7 个标签', labels == ['首页', '学习', '阅读', '词库', '评测', '统计', '设置'], labels)
        check(tag, '首页目标面板含跟读行', '跟读' in pg.locator('.panel', has_text='今日目标').inner_text())

        # 2. 课标词汇面板与筛选
        panel = pg.locator('.stage-versions-panel')
        check(tag, '首页各教材词汇量面板存在', panel.count() == 1)
        txt = pg.locator('.sv-grid').inner_text()
        check(tag, '小学课标词汇 502 词', '课标词汇' in txt and '502' in txt)
        pg.locator('.sv-tab', has_text='初中').click(); pg.wait_for_timeout(250)
        check(tag, '初中课标词汇 1,607 词', '1,607' in pg.locator('.sv-grid').inner_text())
        pg.locator('.sv-tab', has_text='高中').click(); pg.wait_for_timeout(250)
        check(tag, '高中课标词汇 3,107 词', '3,107' in pg.locator('.sv-grid').inner_text())

        pg.locator('.exam-chip', has_text='小学').click(); pg.wait_for_timeout(400)
        pg.locator('.nav-item').nth(3).click(); pg.wait_for_timeout(500)
        pg.locator('.version-scroll .ver-chip.kb').click(); pg.wait_for_timeout(500)
        rc = pg.locator('.result-count').inner_text()
        check(tag, '词库页课标筛选 502 条', rc.startswith('502'), rc)
        check(tag, '课标说明可见', '二级词汇表' in pg.locator('.kb-note').inner_text())
        nested = pg.evaluate("""() => ({
            nestedBtns: document.querySelectorAll('.word-item button button').length,
            rows: document.querySelectorAll('.word-item').length,
            rowsWithOpen: document.querySelectorAll('.word-item > button.wi-open').length,
        })""")
        check(tag, '词条行无交互元素嵌套', nested['nestedBtns'] == 0 and nested['rows'] > 0 and nested['rows'] == nested['rowsWithOpen'], nested)

        # 3. 词库详情 + 本地 AI 助记
        pg.locator('.word-item .wi-open').first.click(); pg.wait_for_timeout(400)
        check(tag, '打开单词详情弹窗', pg.locator('.modal').count() == 1)
        pg.locator('.modal .ai-trigger').first.click()
        pg.locator('.modal .ai-text').wait_for(timeout=6000)
        ai_txt = pg.locator('.modal .ai-text').inner_text()
        check(tag, '本地离线 AI 助记生成', '核心释义' in ai_txt and len(ai_txt) > 20, ai_txt[:40].replace('\n', ' '))
        pg.locator('.modal-close').click(); pg.wait_for_timeout(300)

        # 4. 学习页课标范围 + 卡片学习
        pg.locator('.nav-item').nth(1).click(); pg.wait_for_timeout(600)
        pg.locator('.version-chips .level-chip.kb').click(); pg.wait_for_timeout(400)
        lbl = pg.locator('.level-select').nth(1).locator('.level-label').inner_text()
        check(tag, '学习页课标范围 502 词', '502' in lbl, lbl)
        pg.locator('.mode-card', has_text='卡片记忆').click(); pg.wait_for_timeout(600)
        check(tag, '进入卡片学习会话', pg.locator('.flashcard').count() == 1)
        pg.locator('.reveal-btn').click(); pg.wait_for_timeout(300)
        pg.locator('.rate-btn').first.click(); pg.wait_for_timeout(500)
        prog = pg.evaluate("""() => { const a = JSON.parse(localStorage.getItem('cihai_vocab_accounts_v1')); const s = JSON.parse(localStorage.getItem('cihai_vocab_state_u1_' + a.activeId)); return Object.keys((s.progress || {}).primary || {}).length }""")
        check(tag, '学习评分写入本地进度', prog >= 1, prog)

        # 5. 暗黑模式 + 刷新保持
        pg.locator('.nav-item').nth(6).click(); pg.wait_for_timeout(500)
        pg.locator('.accent-mode', has_text='深色').click(); pg.wait_for_timeout(400)
        theme = pg.evaluate("() => document.documentElement.dataset.theme")
        check(tag, '切换暗黑模式生效', theme == 'dark', theme)
        pg.screenshot(path=f'{TMP}/shot_xb_{tag}_dark.png')
        pg.reload(wait_until='load'); pg.wait_for_timeout(1200)
        check(tag, '刷新后暗黑模式保持', pg.evaluate("() => document.documentElement.dataset.theme") == 'dark')

        # 6. 数据在刷新后仍可读（账户与状态）
        acc = pg.evaluate("() => { const a = JSON.parse(localStorage.getItem('cihai_vocab_accounts_v1')); return a && a.users && a.users.length }")
        check(tag, '账户数据持久化', acc == 1, acc)

        b.close()

    # 7. 手机宽度视口（近似真机布局）：WebKit 390×844 检查横向溢出与基本交互
    try:
        b = p.webkit.launch(headless=True)
        ctx = b.new_context(viewport={'width': 390, 'height': 844})
        pg = ctx.new_page()
        pg.on('pageerror', lambda e: errs.append(f'[mobile] PAGEERROR: {e}'))
        pg.goto(URL, wait_until='load'); pg.wait_for_timeout(1500)
        tag = 'mobile-390'
        ov = pg.evaluate("() => ({ sw: document.documentElement.scrollWidth, iw: window.innerWidth })")
        check(tag, '390px 视口首页无横向溢出', ov['sw'] <= ov['iw'] + 1, ov)
        check(tag, '底栏 7 个标签可见', len(pg.locator('.nav-item').all_inner_texts()) == 7)
        for i, name in [(1, '学习'), (2, '阅读'), (3, '词库'), (5, '统计'), (6, '设置')]:
            pg.locator('.nav-item').nth(i).click(); pg.wait_for_timeout(350)
            ov2 = pg.evaluate("() => ({ sw: document.documentElement.scrollWidth, iw: window.innerWidth })")
            check(tag, f'{name}页无横向溢出', ov2['sw'] <= ov2['iw'] + 1, ov2)
        pg.locator('.nav-item').nth(3).click(); pg.wait_for_timeout(400)
        pg.locator('.word-item .wi-open').first.click(); pg.wait_for_timeout(400)
        check(tag, '手机视口可打开单词详情', pg.locator('.modal').count() == 1)
        pg.screenshot(path=f'{TMP}/shot_xb_mobile_modal.png')
        b.close()
    except Exception as e:
        print(f'SKIP - [mobile-390] WebKit 不可用：{str(e).splitlines()[0][:100]}')

print('\nJS 错误:', errs)
print('失败项:', fails)
raise SystemExit(1 if (fails or errs) else 0)
