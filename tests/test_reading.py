# 阅读模块端到端回归：书单/分面筛选/搜索/排序/合集进度/阅读器/点词查义/译文/朗读按钮/
# 阅读进度独立保存（不进 FSRS、不计入每日目标与正确率）/暗黑模式/手机视口
from playwright.sync_api import sync_playwright
from _common import URL, TMP, CHROMIUM

errs = []
fails = []

def check(name, cond, extra=''):
    print(('PASS' if cond else 'FAIL'), '-', name, ('| ' + str(extra) if extra else ''))
    if not cond:
        fails.append(name)

def get_state(pg):
    return pg.evaluate("""() => {
        const a = JSON.parse(localStorage.getItem('cihai_vocab_accounts_v1'));
        const s = JSON.parse(localStorage.getItem('cihai_vocab_state_u1_' + a.activeId));
        return { reading: s.reading || null, daily: s.daily || {}, streak: s.streak || {}, progress: s.progress || {}, favorites: s.favorites || {} };
    }""")

with sync_playwright() as p:
    b = p.chromium.launch(headless=True, executable_path=CHROMIUM, args=['--no-sandbox'])
    ctx = b.new_context(viewport={'width': 560, 'height': 1000})
    pg = ctx.new_page()
    pg.on('pageerror', lambda e: errs.append(str(e)))
    pg.on('console', lambda m: errs.append(m.text) if m.type == 'error' else None)
    pg.goto(URL, wait_until='load'); pg.wait_for_timeout(1200)

    # 1. 入口与总览
    pg.locator('.nav-item').nth(2).click(); pg.wait_for_timeout(700)
    check('底栏「阅读」进入名著书单', '名著阅读' in pg.locator('.reading-view .view-header h1').inner_text())
    check('书单展示 40 篇', pg.locator('.rd-card').count() == 40, pg.locator('.rd-card').count())
    stats_txt = pg.locator('.rd-stats-grid').inner_text().replace('\n', ' ')
    check('总览显示已读 0 / 40', '0 / 40' in stats_txt, stats_txt[:60])
    check('合集进度卡片 3 个（伊索寓言 / 安徒生童话 / 格林童话）', pg.locator('.rd-coll').count() == 3)
    check('篇目卡片带难度与体裁徽章', pg.locator('.rd-card .rd-level').count() == 40 and pg.locator('.rd-card .rd-tag').count() >= 32)

    # 2. 搜索
    search = pg.locator('.rd-search input')
    search.fill('Poe'); pg.wait_for_timeout(350)
    check('搜索作者 Poe 命中 1 篇', pg.locator('.rd-card').count() == 1, pg.locator('.rd-card').count())
    check('搜索结果为《泄密的心》', 'Tell-Tale Heart' in pg.locator('.rd-card').first.inner_text())
    search.fill(''); pg.wait_for_timeout(350)
    check('清空搜索恢复 40 篇', pg.locator('.rd-card').count() == 40)

    # 3. 分面筛选（可叠加）
    pg.locator('.rd-facet-chips .f-chip', has_text='B2 中级').click(); pg.wait_for_timeout(300)
    n_b2 = pg.locator('.rd-card').count()
    check('难度 B2 筛选 17 篇', n_b2 == 17, n_b2)
    pg.locator('.rd-facet-chips .f-chip', has_text='B2 中级').click(); pg.wait_for_timeout(300)
    check('再次点击取消难度筛选', pg.locator('.rd-card').count() == 40)
    pg.locator('.rd-facet-chips .f-chip', has_text='寓言').click(); pg.wait_for_timeout(300)
    check('体裁寓言筛选 10 篇', pg.locator('.rd-card').count() == 10, pg.locator('.rd-card').count())
    pg.locator('.rd-facet-chips .f-chip', has_text='A2 入门').click(); pg.wait_for_timeout(300)
    check('体裁 + 难度叠加筛选 5 篇', pg.locator('.rd-card').count() == 5, pg.locator('.rd-card').count())
    pg.locator('.rd-facet-chips .f-chip', has_text='寓言').click(); pg.wait_for_timeout(250)
    pg.locator('.rd-facet-chips .f-chip', has_text='A2 入门').click(); pg.wait_for_timeout(300)

    pg.locator('.rd-more-btn').click(); pg.wait_for_timeout(300)
    check('更多筛选展开显示题材/地区/时代/篇幅/合集', pg.locator('.rd-more-panel .rd-facet-row').count() >= 5)
    pg.locator('.rd-facet-chips .f-chip', has_text='悬疑探案').click(); pg.wait_for_timeout(300)
    check('题材悬疑探案筛选 9 篇（含 4 篇福尔摩斯、1 篇《化身博士》）', pg.locator('.rd-card').count() == 9, pg.locator('.rd-card').count())
    pg.locator('.rd-facet-chips .f-chip', has_text='美国').click(); pg.wait_for_timeout(300)
    check('题材 + 地区叠加筛选 2 篇', pg.locator('.rd-card').count() == 2, pg.locator('.rd-card').count())
    check('叠加筛选结果带篇名', any(k in pg.locator('.rd-list').inner_text() for k in ('After Twenty Years', 'Tell-Tale Heart')))
    pg.locator('.rd-reset').click(); pg.wait_for_timeout(300)
    check('清空筛选恢复 40 篇', pg.locator('.rd-card').count() == 40)
    pg.locator('.rd-more-btn').click(); pg.wait_for_timeout(200)

    # 4. 合集进度筛选
    pg.locator('.rd-coll', has_text='伊索寓言').click(); pg.wait_for_timeout(300)
    check('点击合集卡片筛选伊索寓言 10 篇', pg.locator('.rd-card').count() == 10, pg.locator('.rd-card').count())
    pg.locator('.rd-coll', has_text='伊索寓言').click(); pg.wait_for_timeout(300)
    check('取消合集筛选恢复 40 篇', pg.locator('.rd-card').count() == 40)

    # 5. 排序
    pg.locator('.rd-sort-row .f-chip', has_text='篇幅短→长').click(); pg.wait_for_timeout(300)
    first = pg.locator('.rd-card').first.inner_text()
    check('篇幅排序首篇为 56 词的《狐狸和葡萄》', '56 词' in first and '狐狸和葡萄' in first, first[:40].replace('\n', ' '))
    pg.locator('.rd-sort-row .f-chip', has_text='生词率低→高').click(); pg.wait_for_timeout(300)
    rates = pg.evaluate("() => [...document.querySelectorAll('.rd-card .rd-rate')].map(e => parseInt((e.textContent.match(/\\d+/) || ['0'])[0], 10))")
    check('按个人生词率升序排列', len(rates) == 40 and all(rates[i] <= rates[i + 1] for i in range(len(rates) - 1)), rates[:10])
    pg.locator('.rd-sort-row .f-chip', has_text='默认排序').click(); pg.wait_for_timeout(300)

    # 6. 阅读器：正文、译文、重点词、难句
    pg.locator('.rd-card').first.click(); pg.wait_for_timeout(600)
    check('打开阅读器显示英文标题', pg.locator('.rd-title').inner_text() == 'The Fox and the Grapes')
    check('正文按词切分为可点击词', pg.locator('.rd-en .rd-w').count() > 30, pg.locator('.rd-en .rd-w').count())
    check('默认显示中文参考译文', pg.locator('.rd-zh').count() == 1 and '狐狸' in pg.locator('.rd-zh').inner_text())
    check('重点词 7 个与难句注解展示', pg.locator('.rd-note-item').count() == 7 and pg.locator('.rd-hard-item').count() >= 1)
    check('默认开启生词高亮（按当前词库）', pg.locator('.rd-w.unknown').count() > 0, pg.locator('.rd-w.unknown').count())
    check('页头标注当前词库生词率', '四级' in pg.locator('.rd-bank-note').inner_text() and '%' in pg.locator('.rd-bank-note').inner_text())

    # 7. 点词查义 + 收藏 / 标熟悉 同步词库
    pg.locator('.rd-en .rd-w').filter(has_text='FOX').first.click(); pg.wait_for_timeout(350)
    check('点词弹出查词面板', pg.locator('.rd-sheet').count() == 1)
    sheet_txt = pg.locator('.rd-sheet').inner_text()
    check('查词展示音标与中文释义', 'fox' in sheet_txt.lower() and '狐' in sheet_txt, sheet_txt[:50].replace('\n', ' '))
    pg.locator('.rd-sheet-btn', has_text='收藏').click(); pg.wait_for_timeout(350)
    st = get_state(pg)
    check('收藏写入当前词库', 'fox' in (st['favorites'].get('cet4') or []), st['favorites'].get('cet4'))
    pg.locator('.rd-sheet-btn', has_text='标为熟悉').click(); pg.wait_for_timeout(350)
    st = get_state(pg)
    check('标熟悉写入词库学习进度', bool(st['progress'].get('cet4', {}).get('fox', {}).get('known')), st['progress'].get('cet4', {}).get('fox'))
    check('阅读与查词不产生每日学习记录', not st['daily'] and st['streak'].get('current', 0) == 0, st['daily'])
    pg.locator('.rd-sheet .modal-close').click(); pg.wait_for_timeout(250)
    check('关闭查词面板', pg.locator('.rd-sheet').count() == 0)

    pg.locator('.rd-note-word', has_text='famished').first.click(); pg.wait_for_timeout(350)
    gloss_txt = pg.locator('.rd-sheet').inner_text()
    check('重点词经补充词表可查（famished）', '饥' in gloss_txt, gloss_txt[:60].replace('\n', ' '))
    pg.locator('.rd-sheet .modal-close').click(); pg.wait_for_timeout(250)

    # 8. 译文开关、字号、生词高亮
    pg.locator('.rd-tool', has_text='译文').click(); pg.wait_for_timeout(300)
    check('关闭参考译文', pg.locator('.rd-zh').count() == 0)
    pg.locator('.rd-tool', has_text='译文').click(); pg.wait_for_timeout(300)
    check('恢复参考译文', pg.locator('.rd-zh').count() == 1)
    pg.locator('.rd-font-ctl button').nth(1).click(); pg.wait_for_timeout(300)
    fs = pg.evaluate("() => getComputedStyle(document.querySelector('.rd-en')).fontSize")
    check('增大字号生效（17 → 18px）', fs == '18px', fs)
    pg.locator('.rd-tool', has_text='生词高亮').click(); pg.wait_for_timeout(250)
    check('关闭生词高亮', pg.locator('.rd-w.unknown').count() == 0)
    pg.locator('.rd-tool', has_text='生词高亮').click(); pg.wait_for_timeout(250)
    check('恢复生词高亮', pg.locator('.rd-w.unknown').count() > 0)
    st = get_state(pg)
    check('阅读偏好写入本地 reading', st['reading']['fontSize'] == 18 and st['reading']['translation'] is True, st['reading'].get('fontSize'))

    # 9. 标记已读、返回书单、合集进度
    pg.locator('.rd-tool', has_text='标已读').click(); pg.wait_for_timeout(350)
    st = get_state(pg)
    check('标记已读写入 reading.done', bool(st['reading']['done'].get('aesop-fox-grapes', {}).get('done')))
    check('底部按钮同步为已读', '已读' in pg.locator('.rd-done-btn').inner_text())
    pg.locator('.rd-back').click(); pg.wait_for_timeout(500)
    check('返回书单', pg.locator('.rd-card').count() == 40)
    check('已读卡片带已读标记', pg.locator('.rd-card.done').count() == 1, pg.locator('.rd-card.done').count())
    stats_txt = pg.locator('.rd-stats-grid').inner_text().replace('\n', ' ')
    check('总览已读 1 / 40 且词数更新', '1 / 40' in stats_txt and '56' in stats_txt, stats_txt[:70])
    coll_txt = pg.locator('.rd-coll', has_text='伊索寓言').inner_text().replace('\n', ' ')
    check('合集进度更新为 1/10', '1/10' in coll_txt, coll_txt[:50])

    # 10. 仅看未读
    pg.locator('.rd-more-btn').click(); pg.wait_for_timeout(250)
    pg.locator('.f-chip', has_text='仅看未读').click(); pg.wait_for_timeout(300)
    check('仅看未读过滤已读篇目', pg.locator('.rd-card').count() == 39 and pg.locator('.rd-card.done').count() == 0, pg.locator('.rd-card').count())
    pg.locator('.f-chip', has_text='仅看未读').click(); pg.wait_for_timeout(250)
    pg.locator('.rd-more-btn').click(); pg.wait_for_timeout(200)

    # 11. 长文分页对齐、滚动保存进度、续读与上下篇
    pg.locator('.rd-search input').fill('麦琪'); pg.wait_for_timeout(350)
    check('中文篇名搜索命中 1 篇', pg.locator('.rd-card').count() == 1)
    pg.locator('.rd-card').first.click(); pg.wait_for_timeout(600)
    check('打开《麦琪的礼物》', 'The Gift of the Magi' == pg.locator('.rd-title').inner_text())
    check('译文逐段对齐（44 段正文 44 段译文）', pg.locator('.rd-para').count() == 44 and pg.locator('.rd-zh').count() == 44,
          f"{pg.locator('.rd-para').count()}/{pg.locator('.rd-zh').count()}")
    pg.evaluate("() => window.scrollTo(0, document.body.scrollHeight)"); pg.wait_for_timeout(1000)
    st = get_state(pg)
    last = st['reading'].get('last') or {}
    check('滚动后保存阅读位置', last.get('id') == 'ohenry-gift-magi' and last.get('para', 0) > 10, last)
    pg.locator('.rd-back').click(); pg.wait_for_timeout(500)
    card_txt = pg.locator('.rd-card').first.inner_text().replace('\n', ' ')
    check('书单卡片显示续读位置', '续读' in card_txt, card_txt[:80])
    pg.locator('.rd-card').first.click(); pg.wait_for_timeout(700)
    check('重新打开自动回到上次段落', pg.evaluate("() => window.scrollY") > 200, pg.evaluate("() => window.scrollY"))
    pg.evaluate("() => window.scrollTo(0, 0)"); pg.wait_for_timeout(700)
    pg.locator('.rd-nav-btn', has_text='上一篇').click(); pg.wait_for_timeout(600)
    check('「上一篇」切换到《二十年后》', 'After Twenty Years' == pg.locator('.rd-title').inner_text())
    pg.locator('.rd-nav-btn', has_text='下一篇').click(); pg.wait_for_timeout(600)
    check('「下一篇」返回《麦琪的礼物》', 'The Gift of the Magi' == pg.locator('.rd-title').inner_text())
    pg.locator('.rd-back').click(); pg.wait_for_timeout(400)
    pg.locator('.rd-search input').fill(''); pg.wait_for_timeout(300)

    # 12. 刷新后阅读进度与偏好保留
    pg.reload(wait_until='load'); pg.wait_for_timeout(1200)
    pg.locator('.nav-item').nth(2).click(); pg.wait_for_timeout(600)
    check('刷新后已读标记保留', pg.locator('.rd-card.done').count() == 1)
    st = get_state(pg)
    check('刷新后阅读偏好与进度持久化', st['reading']['fontSize'] == 18 and len(st['reading']['done']) == 1, st['reading'].get('fontSize'))
    check('刷新后仍无每日学习记录', not st['daily'] and st['streak'].get('current', 0) == 0)

    # 13. 暗黑模式
    pg.locator('.nav-item').nth(6).click(); pg.wait_for_timeout(450)
    pg.locator('.accent-mode', has_text='深色').click(); pg.wait_for_timeout(400)
    pg.locator('.nav-item').nth(2).click(); pg.wait_for_timeout(500)
    check('暗黑模式下阅读书单正常', pg.evaluate("() => document.documentElement.dataset.theme") == 'dark')
    pg.screenshot(path=f'{TMP}/shot_reading_dark_list.png')
    pg.locator('.rd-card').first.click(); pg.wait_for_timeout(600)
    pg.screenshot(path=f'{TMP}/shot_reading_dark_reader.png')
    pg.locator('.rd-en .rd-w').nth(3).click(); pg.wait_for_timeout(350)
    sheet_bg = pg.evaluate("() => getComputedStyle(document.querySelector('.rd-sheet')).backgroundColor")
    check('暗黑模式查词弹层为深色底', sheet_bg not in ('rgb(255, 255, 255)', 'rgba(0, 0, 0, 0)'), sheet_bg)
    pg.locator('.rd-sheet .modal-close').click(); pg.wait_for_timeout(250)
    pg.locator('.rd-back').click(); pg.wait_for_timeout(400)

    # 14. 手机视口（390px）无横向溢出
    ctx2 = b.new_context(viewport={'width': 390, 'height': 844})
    m = ctx2.new_page()
    m.on('pageerror', lambda e: errs.append('mobile: ' + str(e)))
    m.on('console', lambda msg: errs.append('mobile: ' + msg.text) if msg.type == 'error' else None)
    m.goto(URL, wait_until='load'); m.wait_for_timeout(1200)
    m.locator('.nav-item').nth(2).click(); m.wait_for_timeout(600)
    ov = m.evaluate("() => ({ sw: document.documentElement.scrollWidth, iw: window.innerWidth })")
    check('手机视口阅读书单无横向溢出', ov['sw'] <= ov['iw'] + 1, ov)
    m.locator('.rd-more-btn').click(); m.wait_for_timeout(300)
    ov = m.evaluate("() => ({ sw: document.documentElement.scrollWidth, iw: window.innerWidth })")
    check('手机视口展开更多筛选无横向溢出', ov['sw'] <= ov['iw'] + 1, ov)
    m.locator('.rd-more-btn').click(); m.wait_for_timeout(200)
    m.locator('.rd-card').filter(has_text='狐狸和葡萄').first.click(); m.wait_for_timeout(600)
    ov = m.evaluate("() => ({ sw: document.documentElement.scrollWidth, iw: window.innerWidth })")
    check('手机视口阅读器无横向溢出', ov['sw'] <= ov['iw'] + 1, ov)
    m.screenshot(path=f'{TMP}/shot_reading_mobile_reader.png')
    m.locator('.rd-en .rd-w').nth(3).click(); m.wait_for_timeout(350)
    box = m.locator('.rd-sheet').bounding_box()
    check('手机视口查词弹层宽度适配', bool(box) and box['width'] <= 391 and box['x'] >= -1, box)
    m.locator('.rd-sheet .modal-close').click(); m.wait_for_timeout(200)
    m.locator('.rd-back').click(); m.wait_for_timeout(300)
    pg.screenshot(path=f'{TMP}/shot_reading_list.png')

    ctx.close(); ctx2.close(); b.close()

check('全程无控制台错误', not errs, errs[:3])
print('\n失败项:', fails)
raise SystemExit(1 if (fails or errs) else 0)
