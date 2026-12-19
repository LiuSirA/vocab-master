import json
from playwright.sync_api import sync_playwright
from _common import URL, TMP, CHROMIUM
errs=[]; fails=[]
def check(name, cond, extra=''):
    print(('PASS' if cond else 'FAIL'), '-', name, ('| ' + str(extra) if extra else ''))
    if not cond: fails.append(name)

with sync_playwright() as p:
    b=p.chromium.launch(headless=True, executable_path=CHROMIUM,
        args=['--no-sandbox','--use-fake-ui-for-media-stream','--use-fake-device-for-media-stream'])
    ctx=b.new_context(viewport={'width':560,'height':1000}, accept_downloads=True)
    pg=ctx.new_page()
    pg.on('pageerror', lambda e: errs.append(str(e)))
    pg.on('console', lambda m: errs.append(m.text) if m.type=='error' else None)
    pg.goto(URL, wait_until='load'); pg.wait_for_timeout(1200)

    # ---------- 1. 备份文件不携带 API Key ----------
    pg.locator('.nav-item').nth(5).click(); pg.wait_for_timeout(400)
    pg.locator('.ai-mode', has_text='OpenAI 兼容协议').click(); pg.wait_for_timeout(200)
    inputs = pg.locator('.ai-config .text-input')
    inputs.nth(0).fill('http://127.0.0.1:8765/v1')
    inputs.nth(1).fill('mock-model')
    inputs.nth(2).fill('sk-secret-review')
    pg.wait_for_timeout(600)
    saved_key = pg.evaluate("""() => { const a=JSON.parse(localStorage.getItem('cihai_vocab_accounts_v1')); const s=JSON.parse(localStorage.getItem('cihai_vocab_state_u1_'+a.activeId)); return s.settings.ai.apiKey }""")
    check('本机内仍保存 API Key', saved_key == 'sk-secret-review', saved_key)
    with pg.expect_download() as dl:
        pg.locator('.data-btn', has_text='导出当前账户').click()
    d1=f'{TMP}/review_backup_user.json'; dl.value.save_as(d1)
    txt=open(d1, encoding='utf-8').read(); b1=json.loads(txt)
    check('单账户备份不含 API Key', 'sk-secret-review' not in txt and b1['state']['settings']['ai']['apiKey']=='', b1['state']['settings']['ai'])
    check('备份保留其它 AI 配置', b1['state']['settings']['ai']['model']=='mock-model')
    with pg.expect_download() as dl2:
        pg.locator('.data-btn', has_text='导出全部账户').click()
    d2=f'{TMP}/review_backup_full.json'; dl2.value.save_as(d2)
    txt2=open(d2, encoding='utf-8').read()
    check('全量备份不含 API Key', 'sk-secret-review' not in txt2)

    # ---------- 2. 全量恢复失败时回滚旧数据 ----------
    marker = pg.evaluate("""() => { const a=JSON.parse(localStorage.getItem('cihai_vocab_accounts_v1')); const k='cihai_vocab_state_u1_'+a.activeId; const s=JSON.parse(localStorage.getItem(k)); s.daily['1999-01-01']={new:0,review:0,correct:0,total:9}; localStorage.setItem(k, JSON.stringify(s)); return k }""")
    pg.reload(wait_until='load'); pg.wait_for_timeout(1000)
    pg.locator('.nav-item').nth(5).click(); pg.wait_for_timeout(400)
    # 模拟写入 ACCOUNTS_KEY 时配额不足
    pg.evaluate("""() => {
      window.__origSetItem = Storage.prototype.setItem;
      Storage.prototype.setItem = function(k, v) {
        if (k === 'cihai_vocab_accounts_v1') throw new DOMException('quota', 'QuotaExceededError');
        return window.__origSetItem.call(this, k, v);
      };
    }""")
    pg.locator('.import-btn input[type=file]').set_input_files(d2); pg.wait_for_timeout(400)
    pg.locator('.import-actions .data-btn', has_text='覆盖恢复全部账户').click()
    pg.locator('.toast', has_text='写入本机存储失败').wait_for(timeout=5000)
    rollback_msg = pg.locator('.toast').inner_text()
    pg.evaluate("() => { Storage.prototype.setItem = window.__origSetItem }")
    check('恢复失败提示已回滚原数据', '已恢复原数据' in rollback_msg, rollback_msg)
    state_after = pg.evaluate("""(k) => { const raw=localStorage.getItem(k); if(!raw) return null; const s=JSON.parse(raw); return { daily: s.daily || {}, hasSpeak: !!s.speak } }""", marker)
    check('恢复失败后旧状态回滚保留', state_after is not None and state_after['daily'].get('1999-01-01',{}).get('total')==9, state_after and state_after['daily'].get('1999-01-01'))
    acc_after = pg.evaluate("() => JSON.parse(localStorage.getItem('cihai_vocab_accounts_v1')).users.length")
    check('恢复失败后账户列表未损坏', acc_after == 1, acc_after)
    pg.reload(wait_until='load'); pg.wait_for_timeout(1000)
    check('回滚后页面可正常加载', pg.locator('.home-view').count()==1)

    # ---------- 3. 口语录音：等待授权期间切词不残留麦克风 ----------
    pg.evaluate("""() => {
      window.__stopped = false;
      navigator.mediaDevices.getUserMedia = () => new Promise((resolve) => setTimeout(() => resolve({
        getTracks: () => [{ stop: () => { window.__stopped = true } }],
      }), 600));
    }""")
    pg.locator('.nav-item').nth(0).click(); pg.wait_for_timeout(400)
    pg.locator('.quick-card', has_text='口语跟读').click(); pg.wait_for_timeout(1600)
    pg.locator('.record-btn').click(); pg.wait_for_timeout(150)
    before = pg.locator('.progress-text').inner_text()
    pg.locator('.next-word-btn').click(); pg.wait_for_timeout(900)
    after = pg.locator('.progress-text').inner_text()
    check('授权等待期间可切到下一词', before != after, f'{before} -> {after}')
    check('卸载后到达的麦克风流已停止（无后台录音）', pg.evaluate("() => window.__stopped") is True)

    print('\nJS 错误:', errs)
    print('失败项:', fails)
    b.close()
    raise SystemExit(1 if (fails or errs) else 0)
