from playwright.sync_api import sync_playwright
from _common import URL, TMP, CHROMIUM
errs=[]; fails=[]
def check(name, cond, extra=''):
    print(('PASS' if cond else 'FAIL'), '-', name, ('| ' + str(extra) if extra else ''))
    if not cond: fails.append(name)

with sync_playwright() as p:
    b=p.chromium.launch(headless=True, executable_path=CHROMIUM,
        args=['--no-sandbox','--use-fake-ui-for-media-stream','--use-fake-device-for-media-stream'])
    ctx=b.new_context(viewport={'width':560,'height':1000})
    pg=ctx.new_page()
    pg.on('pageerror', lambda e: errs.append(str(e)))
    pg.on('console', lambda m: errs.append(m.text) if m.type=='error' else None)
    pg.goto(URL, wait_until='load'); pg.wait_for_timeout(1200)

    labels = pg.locator('.nav-item').all_inner_texts()
    check('底栏 7 个 tab（阅读已加入）', len(labels)==7 and labels==['首页','学习','阅读','词库','评测','统计','设置'], labels)

    quick = pg.locator('.quick-card', has_text='口语跟读')
    check('首页有口语跟读快捷入口', quick.count()==1)
    quick.click(); pg.wait_for_timeout(1800)
    check('快捷入口直接进入口语跟读模式', pg.locator('.session-view .speak-practice').count()==1)
    word = pg.locator('.st-word-row h2').inner_text() if pg.locator('.st-word-row h2').count() else ''
    check('显示目标词与标准发音', len(word)>0 and pg.locator('.st-play').count()==1, word)
    check('口语页有隐私说明', pg.locator('.speak-practice .privacy-banner').count()==1)

    pg.locator('.record-btn').click(); pg.wait_for_timeout(1200)
    check('录音中状态', pg.locator('.record-btn.recording').count()==1)
    pg.locator('.record-btn.recording').click()
    pg.locator('.analysis-card').wait_for(timeout=8000)
    score = int(pg.locator('.analysis-score strong').inner_text())
    check('本地分析给出流畅度分数', 0 <= score <= 100, score)
    before = pg.locator('.progress-text').inner_text()
    pg.locator('.next-word-btn').click(); pg.wait_for_timeout(600)
    after = pg.locator('.progress-text').inner_text()
    check('点击下一个词推进队列', before != after, f'{before} -> {after}')
    check('切词后旧录音分析已清空', pg.locator('.analysis-card').count()==0)
    speak = pg.evaluate("""() => { const a=JSON.parse(localStorage.getItem('cihai_vocab_accounts_v1')); const s=JSON.parse(localStorage.getItem('cihai_vocab_state_u1_'+a.activeId)); return s.speak }""")
    check('跟读记录写入账户状态', speak['total']==1 and speak['best']==score and len(speak['days'])==1, speak)
    daily = pg.evaluate("""() => { const a=JSON.parse(localStorage.getItem('cihai_vocab_accounts_v1')); const s=JSON.parse(localStorage.getItem('cihai_vocab_state_u1_'+a.activeId)); const k=Object.keys(s.daily)[0]; const d=k?s.daily[k]:null; return { k, d, streak: s.streak } }""")
    check('有效跟读计入每日目标（daily.speak=1）', daily['d'] is not None and daily['d'].get('speak')==1, daily['d'])
    check('有效跟读计入连续打卡', daily['streak']['current']==1 and daily['streak']['last']==daily['k'], daily['streak'])

    pg.locator('.session-bar .icon-btn').click(); pg.wait_for_timeout(600)
    modes = pg.locator('.mode-card').all_inner_texts()
    check('学习页 5 种模式含口语跟读', len(modes)==5 and any('口语跟读' in m for m in modes), [m.split('\n')[0] for m in modes])

    pg.locator('.mode-card', has_text='口语跟读').click(); pg.wait_for_timeout(600)
    for i in range(20):
        if pg.locator('.session-done').count(): break
        if pg.locator('.next-word-btn').count():
            pg.locator('.next-word-btn').click(); pg.wait_for_timeout(180)
        else:
            break
    done_txt = pg.locator('.session-done').inner_text() if pg.locator('.session-done').count() else ''
    check('口语完成页显示已跟读统计', '口语跟读完成' in done_txt and '已跟读' in done_txt, done_txt.replace('\n',' ')[:100])
    daily2 = pg.evaluate("""() => { const a=JSON.parse(localStorage.getItem('cihai_vocab_accounts_v1')); const s=JSON.parse(localStorage.getItem('cihai_vocab_state_u1_'+a.activeId)); const k=Object.keys(s.daily)[0]; return s.daily[k] }""")
    check('未录音的跟读不虚增每日目标', daily2.get('speak')==1, daily2)

    pg.locator('.session-done .primary-btn').click(); pg.wait_for_timeout(500)
    pg.locator('.nav-item').nth(0).click(); pg.wait_for_timeout(500)
    goal_panel = pg.locator('.panel', has_text='今日目标').inner_text()
    check('首页今日目标显示跟读行并计入进度', '跟读 1 词' in goal_panel.replace('\n',' ') and '/ 30 词' in goal_panel.replace('\n',' '), goal_panel.replace('\n',' ')[:120])

    pg.locator('.nav-item').nth(5).click(); pg.wait_for_timeout(500)
    sp_panel = pg.locator('.panel', has_text='口语跟读').inner_text() if pg.locator('.panel', has_text='口语跟读').count() else ''
    check('统计页展示口语跟读统计', '累计跟读' in sp_panel and '最佳流畅度' in sp_panel, sp_panel.replace('\n',' ')[:120])

    pg.locator('.nav-item').nth(6).click(); pg.wait_for_timeout(500)
    lic = pg.locator('.panel', has_text='词库来源与许可')
    lic_txt = lic.inner_text() if lic.count() else ''
    check('设置页有词库来源与许可署名', '全国大学英语四、六级考试大纲' in lic_txt and 'ECDICT' in lic_txt and 'open-learner-dict' in lic_txt)

    # 深色截图：首页（快捷入口）+ 口语练习页
    pg.locator('.accent-mode', has_text='深色').click(); pg.wait_for_timeout(350)
    pg.locator('.nav-item').nth(0).click(); pg.wait_for_timeout(500)
    pg.locator('.quick-grid').scroll_into_view_if_needed(); pg.wait_for_timeout(300)
    pg.screenshot(path=f'{TMP}/shot_round5_dark_home.png')
    pg.locator('.quick-card', has_text='口语跟读').click(); pg.wait_for_timeout(1500)
    pg.screenshot(path=f'{TMP}/shot_round5_dark_speak.png')

    print('\nJS 错误:', errs)
    print('失败项:', fails)
    b.close()
    raise SystemExit(1 if (fails or errs) else 0)
