from playwright.sync_api import sync_playwright
from _common import URL, TMP, CHROMIUM
errs=[]; fails=[]
def check(name, cond, extra=''):
    print(('PASS' if cond else 'FAIL'), '-', name, ('| ' + str(extra) if extra else ''))
    if not cond: fails.append(name)

with sync_playwright() as p:
    b=p.chromium.launch(headless=True, executable_path=CHROMIUM, args=['--no-sandbox'])
    ctx=b.new_context(viewport={'width':560,'height':1000}, color_scheme='light')
    pg=ctx.new_page()
    pg.on('pageerror', lambda e: errs.append(str(e)))
    pg.on('console', lambda m: errs.append(m.text) if m.type=='error' else None)
    pg.goto(URL, wait_until='load'); pg.wait_for_timeout(1200)

    # 1. 首页各教材词汇量面板
    check('首页有各教材词汇量面板', pg.locator('.stage-versions-panel').count()==1)
    tiles = pg.locator('.sv-item')
    check('小学默认显示 14 个教材版本 + 课标（15 项）', tiles.count()==15, tiles.count())
    txt = pg.locator('.sv-grid').inner_text()
    check('人教版显示 1052 词', '人教版' in txt and '1,052' in txt, txt.replace('\n',' ')[:160])
    check('小学课标词汇显示 502 词', '课标词汇' in txt and '502' in txt, txt.replace('\n',' ')[-80:])
    check('小学汇总说明显示综合去重', '2,559' in pg.locator('.sv-sub').inner_text(), pg.locator('.sv-sub').inner_text())
    pg.locator('.sv-tab', has_text='初中').click(); pg.wait_for_timeout(250)
    check('初中显示 7 个教材版本 + 课标（8 项）', pg.locator('.sv-item').count()==8, pg.locator('.sv-item').count())
    jg = pg.locator('.sv-grid').inner_text()
    check('初中各版本词数可见', '2,494' in jg and '4,737' in pg.locator('.sv-sub').inner_text())
    check('初中课标词汇显示 1,607 词', '课标词汇' in jg and '1,607' in jg, jg.replace('\n',' ')[-80:])
    pg.locator('.sv-tab', has_text='高中').click(); pg.wait_for_timeout(250)
    check('高中显示 3 个教材版本 + 课标（4 项）', pg.locator('.sv-item').count()==4, pg.locator('.sv-item').count())
    sg = pg.locator('.sv-grid').inner_text()
    check('高中各版本词数可见', '3,455' in sg and '6,225' in pg.locator('.sv-sub').inner_text())
    check('高中课标词汇显示 3,107 词', '课标词汇' in sg and '3,107' in sg, sg.replace('\n',' ')[-80:])
    pg.screenshot(path=f'{TMP}/shot_cet_home.png')

    # 2. 四级：教育部大纲
    pg.locator('.exam-chip', has_text='四级').click(); pg.wait_for_timeout(500)
    hero = pg.locator('.hero-card').inner_text()
    check('四级描述为教育部大纲 4022 词', '教育部大纲 4022 词' in hero, hero.replace('\n',' ')[:120])
    check('四级总词数 4022', '4022' in pg.locator('.hero-stats').inner_text(), pg.locator('.hero-stats').inner_text().replace('\n',' '))
    pg.locator('.nav-item').nth(3).click(); pg.wait_for_timeout(500)
    sub = pg.locator('.view-header').inner_text()
    check('词库页显示大纲来源', '全国大学英语四、六级考试大纲' in sub, sub.replace('\n',' ')[:140])
    pg.locator('.search-box input').fill('abandon'); pg.wait_for_timeout(400)
    check('四级词库可查到大纲词 abandon', pg.locator('.word-item').count()>=1 and 'abandon' in pg.locator('.wordbook-view').inner_text())
    ab_txt = pg.locator('.wi-banks').first.inner_text()
    check('词库列表显示归属标签（abandon：四级大纲，不标六级新增）', '四级大纲' in ab_txt and '六级新增' not in ab_txt, ab_txt.replace('\n',' '))
    pg.locator('.word-item .wi-open').first.click(); pg.wait_for_timeout(300)
    mt = pg.locator('.modal').inner_text()
    check('单词详情显示归属标签并注明六级大纲亦收录', '四级大纲' in mt and '六级大纲亦收录' in mt and '托福词库' in mt, mt.replace('\n',' ')[:110])
    pg.locator('.modal .modal-close').click(); pg.wait_for_timeout(200)
    pg.locator('.search-box input').fill('according to'); pg.wait_for_timeout(400)
    check('短语已被过滤', pg.locator('.result-count').inner_text().startswith('0'), pg.locator('.result-count').inner_text())

    # 3. 六级
    pg.locator('.nav-item').nth(0).click(); pg.wait_for_timeout(300)
    pg.locator('.exam-chip', has_text='六级').click(); pg.wait_for_timeout(500)
    hero = pg.locator('.hero-card').inner_text()
    check('六级描述含大纲 5275 与新增 1253', '教育部大纲 5275 词' in hero and '1253' in hero, hero.replace('\n',' ')[:120])
    check('六级总词数 5278? 5275', '5275' in pg.locator('.hero-stats').inner_text())
    pg.locator('.nav-item').nth(3).click(); pg.wait_for_timeout(500)
    pg.locator('.search-box input').fill('cognitive'); pg.wait_for_timeout(400)
    cg_txt = pg.locator('.wi-banks').first.inner_text()
    check('六级词库中新增词标「六级新增」而非「四级大纲」', '六级新增' in cg_txt and '四级大纲' not in cg_txt, cg_txt.replace('\n',' '))
    pg.locator('.search-box input').fill('')
    pg.locator('.nav-item').nth(0).click(); pg.wait_for_timeout(300)

    # 4. 学习页显示教材版本词数
    pg.locator('.exam-chip', has_text='小学').click(); pg.wait_for_timeout(400)
    pg.locator('.nav-item').nth(1).click(); pg.wait_for_timeout(600)
    vc = pg.locator('.version-chips').inner_text()
    check('学习页版本含词数（全版本 2559 / 人教版 1052）', '2559' in vc and '1052' in vc, vc.replace('\n',' ')[:150])
    check('学习页显示词库来源', '单词表' in pg.locator('.source-note').first.inner_text(), pg.locator('.source-note').first.inner_text())
    pg.locator('.mode-card', has_text='卡片记忆').first.click(); pg.wait_for_timeout(500)
    wb = pg.locator('.flashcard .word-banks').first.inner_text()
    check('学习卡显示词库归属标签', len(wb.strip()) > 0, wb.replace('\n',' '))
    pg.keyboard.press('Escape'); pg.wait_for_timeout(400)
    pg.locator('.version-chips .level-chip', has_text='人教版').click(); pg.wait_for_timeout(300)
    lbl = pg.locator('.level-select').nth(1).locator('.level-label').inner_text()
    check('选人教版后当前词数 1052', '1052' in lbl, lbl)

    # 5. 词库页版本 chip 带词数
    pg.locator('.nav-item').nth(3).click(); pg.wait_for_timeout(500)
    vb = pg.locator('.version-scroll').inner_text()
    check('词库页版本 chip 带“词”单位', '人教版 1052 词' in vb.replace('\n',' '), vb.replace('\n',' ')[:140])

    # 5b. 课标词汇筛选（小学）
    kb_chip = pg.locator('.version-scroll .ver-chip.kb')
    check('词库页有课标词汇 chip', kb_chip.count()==1, kb_chip.inner_text() if kb_chip.count() else '')
    kb_chip.click(); pg.wait_for_timeout(500)
    rc = pg.locator('.result-count').inner_text()
    check('词库页课标筛选为 502 条', rc.startswith('502'), rc)
    note = pg.locator('.kb-note').inner_text() if pg.locator('.kb-note').count() else ''
    check('课标说明注明教育部课标与收录口径', '义务教育英语课程标准' in note and '505' in note and '502' in note, note[:110])
    pg.locator('.search-box input').fill('about'); pg.wait_for_timeout(350)
    check('课标词表包含 about', pg.locator('.word-item').count()>=1 and 'about' in pg.locator('.wordbook-view').inner_text())
    pg.locator('.search-box input').fill('')
    pg.locator('.nav-item').nth(1).click(); pg.wait_for_timeout(600)
    pg.locator('.version-chips .level-chip.kb').click(); pg.wait_for_timeout(400)
    lbl = pg.locator('.level-select').nth(1).locator('.level-label').inner_text()
    check('学习页选课标后范围 502 词', '502' in lbl, lbl)
    check('学习页显示课标说明', '二级词汇表' in pg.locator('.kb-note').inner_text())
    # 切换回教材版本后课标说明消失
    pg.locator('.version-chips .level-chip', has_text='人教版').click(); pg.wait_for_timeout(300)
    check('切回教材版本后隐藏课标说明', pg.locator('.kb-note').count()==0)

    # 6. 暗黑模式截图
    pg.locator('.nav-item').nth(0).click(); pg.wait_for_timeout(300)
    pg.locator('.sv-tab', has_text='小学').click(); pg.wait_for_timeout(200)
    pg.evaluate("() => { document.documentElement.dataset.theme='dark'; localStorage.setItem('cihai_vocab_accounts_v1', localStorage.getItem('cihai_vocab_accounts_v1')||'') }")
    pg.wait_for_timeout(300)
    pg.locator('.stage-versions-panel').scroll_into_view_if_needed(); pg.wait_for_timeout(300)
    pg.screenshot(path=f'{TMP}/shot_cet_versions_dark.png')

    print('\nJS 错误:', errs)
    print('失败项:', fails)
    b.close()
    raise SystemExit(1 if (fails or errs) else 0)
