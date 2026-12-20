import functools
import http.server
import json
import os
import shutil
import socket
import subprocess
import sys
import tempfile
import threading
import time
import urllib.request
from pathlib import Path

from playwright.sync_api import sync_playwright
from _common import DIST, TMP, CHROMIUM

HERE = Path(__file__).resolve().parent
ROOT = HERE.parent
HUB = ROOT / 'tools' / 'vocab_hub.py'
FETCH = ROOT / 'tools' / 'fetch_feeds.py'

errs = []
fails = []


def check(name, cond, extra=''):
    print(('PASS' if cond else 'FAIL'), '-', name, ('| ' + str(extra) if extra else ''))
    if not cond:
        fails.append(name)


def free_port():
    s = socket.socket()
    s.bind(('127.0.0.1', 0))
    p = s.getsockname()[1]
    s.close()
    return p


td = Path(tempfile.mkdtemp(prefix='lan-auth-test-'))
web = td / 'web'
tools = td / 'tools'
data = td / 'hub-data'
web.mkdir()
tools.mkdir()

# 仅提供 dist/index.html 的静态服务（模拟 NAS Web Station）
shutil.copyfile(DIST, web / 'index.html')
cfg = tools / 'feeds.json'
cfg.write_text(json.dumps({'vocabDir': str(web), 'outputs': []}, ensure_ascii=False), encoding='utf-8')

hub_port = free_port()
web_port = free_port()
hub_base = f'http://127.0.0.1:{hub_port}'
page_url = f'http://127.0.0.1:{web_port}/index.html?hub={hub_base}'
plain_url = f'http://127.0.0.1:{web_port}/index.html'

env = dict(os.environ)
env['VOCAB_HUB_TOKEN'] = 'lan-test-hub-token'
hub_proc = subprocess.Popen(
    [sys.executable, str(HUB), '--dir', str(web), '--config', str(cfg),
     '--fetch-script', str(FETCH), '--host', '127.0.0.1', '--port', str(hub_port),
     '--data-dir', str(data)],
    env=env, stdout=subprocess.PIPE, stderr=subprocess.PIPE, text=True,
)


class StaticHandler(http.server.SimpleHTTPRequestHandler):
    def __init__(self, *a, **kw):
        super().__init__(*a, directory=str(web), **kw)

    def log_message(self, *a):
        pass


httpd = http.server.ThreadingHTTPServer(('127.0.0.1', web_port), StaticHandler)
threading.Thread(target=httpd.serve_forever, daemon=True).start()

try:
    up = False
    for _ in range(80):
        try:
            urllib.request.urlopen(hub_base + '/health', timeout=1)
            up = True
            break
        except Exception:
            time.sleep(0.1)
    check('测试环境：Hub 服务与静态页面已启动', up)

    with sync_playwright() as p:
        browser = p.chromium.launch(executable_path=CHROMIUM, headless=True, args=['--no-sandbox'])

        def new_page(ctx):
            pg = ctx.new_page()
            pg.on('pageerror', lambda e: errs.append(str(e)))
            pg.on('console', lambda m: errs.append(m.text) if m.type == 'error' and 'Failed to load resource' not in m.text else None)
            pg.on('dialog', lambda d: d.accept())
            return pg

        def login(pg, user, pw):
            pg.fill('#lan-username', user)
            pg.fill('#lan-password', pw)
            pg.locator('.lan-submit').click()

        def logout_from_account(pg):
            pg.locator('.lan-account-view .data-btn', has_text='退出登录').scroll_into_view_if_needed()
            pg.locator('.lan-account-view .data-btn', has_text='退出登录').click()
            pg.wait_for_selector('.lan-login-card', timeout=10000)
            pg.wait_for_timeout(700)

        # ---------- 1. 首次初始化管理员 ----------
        ctx1 = browser.new_context(viewport={'width': 390, 'height': 844})
        pg = new_page(ctx1)
        pg.goto(page_url, wait_until='load')
        pg.wait_for_selector('.lan-login-card', timeout=10000)
        pg.wait_for_timeout(800)
        banner = pg.locator('.lan-banner').inner_text() if pg.locator('.lan-banner').count() else ''
        check('首次打开：显示创建管理员（无默认密码提示）', pg.locator('.lan-banner').count() == 1 and '没有默认密码' in banner, banner[:60])
        check('首次打开：只有创建管理员，不显示登录/注册',
              pg.locator('.lan-submit').inner_text().strip() == '创建管理员并进入' and pg.locator('#lan-confirm').count() == 1)
        check('登录页 390px 无横向溢出',
              pg.evaluate('document.documentElement.scrollWidth <= window.innerWidth + 1'))

        pg.fill('#lan-username', 'parent')
        pg.fill('#lan-name', '家长')
        pg.fill('#lan-password', 'secret123')
        pg.fill('#lan-confirm', 'secret123')
        pg.locator('.lan-submit').click()
        pg.wait_for_selector('.bottom-nav', timeout=15000)
        pg.wait_for_timeout(500)
        check('创建管理员后直接进入应用', pg.locator('.bottom-nav').count() == 1)

        pg.locator('.nav-item').nth(6).click()
        pg.wait_for_timeout(500)
        entry = pg.locator('.account-entry').inner_text().replace('\n', ' ')
        check('设置页显示「局域网账户 · 管理员 · 已连接 NAS」', '局域网账户' in entry and '管理员' in entry and '已连接 NAS' in entry, entry)
        check('设置页有退出登录入口', pg.locator('.lan-logout-row').count() == 1)

        pg.locator('.account-entry').click()
        pg.wait_for_timeout(800)
        check('进入局域网账户管理页', pg.locator('.lan-account-view').count() == 1)
        sw = pg.locator('.lan-switch')
        check('注册开关默认关闭', sw.count() == 1 and sw.get_attribute('aria-checked') == 'false')
        note0 = pg.locator('.lan-account-view .setting-note').first.inner_text()
        check('默认关闭时说明「注册已关闭」', '注册已关闭' in note0, note0[:40])
        check('管理员有添加账户按钮', pg.locator('.lan-panel-actions button', has_text='添加账户').count() == 1)

        # ---------- 2. 开放注册 → 成员注册 ----------
        sw.click()
        pg.wait_for_timeout(700)
        check('切换后注册开关为开放', pg.locator('.lan-switch').get_attribute('aria-checked') == 'true')
        logout_from_account(pg)
        tabs = pg.locator('.lan-mode-tabs').inner_text().replace('\n', ' ')
        check('开放注册后登录页出现「注册新账户」', '注册新账户' in tabs, tabs)
        pg.locator('.lan-mode-tabs button', has_text='注册新账户').click()
        pg.fill('#lan-username', 'kid')
        pg.fill('#lan-name', '小明')
        pg.fill('#lan-password', 'secret123')
        pg.fill('#lan-confirm', 'secret123')
        pg.locator('.lan-submit').click()
        pg.wait_for_selector('.bottom-nav', timeout=15000)
        pg.wait_for_timeout(500)
        check('成员注册后自动登录进入应用', pg.locator('.bottom-nav').count() == 1)

        pg.locator('.nav-item').nth(6).click()
        pg.wait_for_timeout(500)
        pg.locator('.stepper button', has_text='+').first.click()
        pg.wait_for_timeout(200)
        check('成员修改每日目标为 35', pg.locator('.stepper span').first.inner_text() == '35')
        pg.wait_for_timeout(1800)  # 等待防抖同步（800ms）到 NAS

        pg.locator('.account-entry').click()
        pg.wait_for_timeout(600)
        check('成员账户页显示当前账户且无管理面板',
              pg.locator('.lan-account-view').count() == 1 and pg.locator('.lan-switch').count() == 0
              and pg.locator('.lan-panel-actions').count() == 0)
        check('成员账户页提示管理功能仅管理员可见', '仅管理员可见' in pg.locator('.lan-account-view').inner_text())
        logout_from_account(pg)

        # ---------- 3. 管理员关闭注册 + 添加/编辑/删除成员 + 查看详情 ----------
        login(pg, 'parent', 'secret123')
        pg.wait_for_selector('.bottom-nav', timeout=15000)
        pg.wait_for_timeout(500)
        pg.locator('.nav-item').nth(6).click()
        pg.wait_for_timeout(500)
        pg.locator('.account-entry').click()
        pg.wait_for_timeout(700)
        pg.locator('.lan-switch').click()
        pg.wait_for_timeout(600)
        check('管理员关闭注册', pg.locator('.lan-switch').get_attribute('aria-checked') == 'false')
        cards = pg.locator('.lan-account-view .user-card')
        check('账户列表含管理员与成员（2 个）', cards.count() == 2, cards.count())

        pg.locator('.lan-panel-actions button', has_text='添加账户').click()
        form = pg.locator('.lan-account-view .add-form')
        form.wait_for(timeout=3000)
        form.locator('input').nth(0).fill('guest')
        form.locator('input').nth(1).fill('客人')
        form.locator('input').nth(2).fill('guestpass1')
        form.locator('button[type=submit]').click()
        pg.wait_for_timeout(900)
        check('管理员添加账户成功', pg.locator('.lan-account-view .user-card').count() == 3
              and 'guest' in pg.locator('.lan-account-view').inner_text())

        guest_card = pg.locator('.lan-account-view .user-card', has_text='guest').first
        guest_card.locator('button', has_text='编辑').click()
        pg.wait_for_timeout(300)
        edit_form = guest_card.locator('.user-form')
        edit_form.locator('input').nth(1).fill('客人甲')
        edit_form.locator('button[type=submit]').click()
        pg.wait_for_timeout(800)
        check('管理员编辑成员昵称成功', '客人甲' in pg.locator('.lan-account-view').inner_text())

        kid_card = pg.locator('.lan-account-view .user-card', has_text='小明').first
        kid_card.locator('button', has_text='学习详情').click()
        kid_card.locator('.uc-detail .uc-stats').wait_for(timeout=6000)
        detail_txt = kid_card.locator('.uc-detail').inner_text().replace('\n', ' ')
        check('管理员可查看成员学习详情（读取 NAS 状态，每日目标 35）', '今日 / 35' in detail_txt, detail_txt[:90])

        guest_card = pg.locator('.lan-account-view .user-card', has_text='客人甲').first
        guest_card.locator('.uc-actions .mini-btn.danger').click()
        pg.wait_for_timeout(800)
        check('管理员删除成员成功', pg.locator('.lan-account-view .user-card').count() == 2
              and 'guest' not in pg.locator('.lan-account-view').inner_text())
        check('账户管理页 390px 无横向溢出',
              pg.evaluate('document.documentElement.scrollWidth <= window.innerWidth + 1'))
        logout_from_account(pg)

        closed_txt = pg.locator('.lan-mode-tabs').inner_text().replace('\n', ' ')
        state_txt = pg.locator('.lan-register-state').inner_text()
        check('关闭注册后登录页不再显示注册入口', '注册新账户' not in closed_txt and '注册已关闭' in state_txt, state_txt)

        # ---------- 4. 错误密码与成员重新登录 ----------
        login(pg, 'kid', 'wrong-password')
        pg.wait_for_selector('.lan-err', timeout=5000)
        check('错误密码显示「用户名或密码错误」', '用户名或密码错误' in pg.locator('.lan-err').inner_text())
        login(pg, 'kid', 'secret123')
        pg.wait_for_selector('.bottom-nav', timeout=15000)
        pg.wait_for_timeout(500)
        pg.locator('.nav-item').nth(6).click()
        pg.wait_for_timeout(500)
        check('原设备重新登录成员仍为目标 35', pg.locator('.stepper span').first.inner_text() == '35')
        pg.wait_for_timeout(1300)
        ctx1.close()

        # ---------- 5. 新设备（全新浏览器）登录同一成员，云端状态恢复 ----------
        ctx2 = browser.new_context(viewport={'width': 390, 'height': 844})
        pg2 = new_page(ctx2)
        pg2.goto(page_url, wait_until='load')
        pg2.wait_for_selector('.lan-login-card', timeout=10000)
        pg2.wait_for_timeout(800)
        check('新设备登录页不显示注册（管理员已关闭）',
              '注册新账户' not in pg2.locator('.lan-mode-tabs').inner_text())
        login(pg2, 'kid', 'secret123')
        pg2.wait_for_selector('.bottom-nav', timeout=15000)
        pg2.wait_for_timeout(600)
        pg2.locator('.nav-item').nth(6).click()
        pg2.wait_for_timeout(500)
        check('新设备登录同一账户恢复学习状态（每日目标 35）', pg2.locator('.stepper span').first.inner_text() == '35')
        pg2.locator('.lan-logout-row').scroll_into_view_if_needed()
        pg2.locator('.lan-logout-row').click()
        pg2.wait_for_selector('.lan-login-card', timeout=10000)
        check('设置页「退出登录」入口可退出到登录页', pg2.locator('.lan-login-card').count() == 1)
        ctx2.close()

        # ---------- 6. 未部署 Hub 时回退本机账户模式 ----------
        ctx3 = browser.new_context(viewport={'width': 390, 'height': 844})
        pg3 = new_page(ctx3)
        pg3.goto(plain_url, wait_until='load')
        try:
            pg3.wait_for_selector('.bottom-nav', timeout=9000)
            local_ok = True
        except Exception:
            local_ok = False
        pg3.wait_for_timeout(400)
        acc = pg3.evaluate("""() => { try { const a=JSON.parse(localStorage.getItem('cihai_vocab_accounts_v1')); return a && a.users ? a.users.map(u=>({name:u.name, role:u.role})) : [] } catch { return [] } }""")
        check('未配置/连接不到 Hub 时自动回退本机账户模式（无默认密码，本机「我」为管理员）',
              local_ok and len(acc) == 1 and acc[0].get('role') == 'admin' and acc[0].get('name') == '我', acc)
        ctx3.close()

        check('全流程无 JS 错误', len(errs) == 0, errs[:3])
        browser.close()

finally:
    hub_proc.terminate()
    try:
        hub_proc.wait(timeout=3)
    except Exception:
        hub_proc.kill()
    httpd.shutdown()
    try:
        err = hub_proc.stderr.read() if hub_proc.stderr else ''
    except Exception:
        err = ''
    check('服务日志不包含用户密码', 'secret123' not in err and 'guestpass1' not in err, '')

print('失败项:', fails)
sys.exit(1 if fails else 0)
