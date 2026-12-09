/*
 * 表單流程回歸測試（向量版接線後）：
 *  1. 驗證：未填姓名/假別時擋下，不取號、不產生 PDF
 *  2. 起訖無效（至 < 自）擋下
 *  3. 自動儲存＋重開頁面出現隱私 modal、「這是我的資料」後資料還原
 *  4. 字型下載失敗 → 自動退回 v88 截圖版，仍可下載
 *  5. 手機（模擬 iPhone，Web Share API 可用）→ navigator.share 收到 PDF 檔、事件在分享成功後觸發
 *  6. 手機（模擬 Android，分享不可用）→ showAndroidSave 備援視窗，點按鈕才觸發事件
 *  7. 取號失敗 → 重試/略過 modal，略過後檔名不帶編號
 *  8. 事由含字型沒有的字（emoji、罕用字）→ 自動退回截圖版
 *  9. 假別「其他（ ）」限 8 字
 * 用法：node flow-test.js
 */
const fs = require('fs'), path = require('path'), http = require('http');
const puppeteer = require('puppeteer-core');
const ROOT = path.resolve(__dirname, '..');
const CASES = require('./cases.js');
const src = fs.readFileSync(path.join(__dirname, 'run-test.js'), 'utf8');
const fillForm = eval('(' + src.slice(src.indexOf('function fillForm')) + ')');

function serve(block) {
  return new Promise(r => {
    const s = http.createServer((req, res) => {
      let p = decodeURIComponent(req.url.split('?')[0]); if (p === '/') p = '/index.html';
      if (block && block.test(p)) { res.writeHead(404); return res.end(); }
      const f = path.join(ROOT, p);
      if (!f.startsWith(ROOT) || !fs.existsSync(f)) { res.writeHead(404); return res.end(); }
      res.end(fs.readFileSync(f));
    }).listen(0, '127.0.0.1', () => r(s));
  });
}
const results = [];
function check(name, ok, info) { results.push({ test: name, ok: !!ok, info: info || '' }); console.log((ok ? 'PASS ' : 'FAIL ') + name + (info ? '  — ' + info : '')); }

async function open(browser, port, opt = {}) {
  const page = await browser.newPage();
  if (opt.ua) await page.setUserAgent(opt.ua);
  await page.setViewport(opt.mobile ? { width: 390, height: 844, isMobile: true, hasTouch: true } : { width: 1280, height: 1800 });
  await page.setRequestInterception(true);
  page.on('request', req => {
    if (req.url().startsWith('https://script.google.com/')) {
      if (opt.serialFail) return req.abort();
      return req.respond({ status: 200, contentType: 'application/json', headers: { 'Access-Control-Allow-Origin': '*' }, body: '{"ok":true,"serial":"077","added":1}' });
    }
    req.continue();
  });
  if (opt.init) await page.evaluateOnNewDocument(opt.init);
  await page.goto(`http://127.0.0.1:${port}/`, { waitUntil: 'networkidle0' });
  await page.evaluate(() => { window.__ev = []; window.addEventListener('leaveform-pdf-saved', () => window.__ev.push('saved')); });
  return page;
}
const waitModal = (page, t = 60000) => page.waitForFunction(() => document.getElementById('pdfModal').style.display === 'flex', { timeout: t });
const toast = page => page.$eval('#toast', t => t.textContent);

(async () => {
  const srv = await serve(); const port = srv.address().port;
  const browser = await puppeteer.launch({ executablePath: '/usr/bin/google-chrome', headless: 'new', args: ['--no-sandbox'] });
  const base = CASES[0];

  // 1 驗證
  let page = await open(browser, port);
  await page.evaluate(() => localStorage.clear());
  let posted = 0; page.on('request', r => { if (r.url().includes('script.google')) posted++; });
  await page.$eval('#pdfBtn', b => b.click()); await new Promise(r => setTimeout(r, 600));
  let t = await toast(page);
  check('1 驗證：空白表單擋下', /請填寫「請假教師」/.test(t) && /假別/.test(t) && posted === 0 && await page.$eval('#pdfModal', m => m.style.display) !== 'flex', t.slice(0, 60));

  // 2 起訖無效
  await page.evaluate(fillForm, Object.assign({}, base, { end: [2026, 12, 2, 7, 0] }));
  await page.evaluate(() => { const e = document.querySelector('[data-key="eH"]'); e.value = '7'; e.dispatchEvent(new Event('change', { bubbles: true })); });
  await page.$eval('#pdfBtn', b => b.click()); await new Promise(r => setTimeout(r, 600));
  t = await toast(page);
  check('2 驗證：至早於自擋下', /需晚於「自」/.test(t) && posted === 0, t.slice(0, 50));

  // 3 自動儲存 + 隱私 modal
  await page.evaluate(fillForm, base);
  const saved = await page.evaluate(() => JSON.parse(localStorage.getItem('xinxing-leave-form-v1') || '{}').teacherName);
  await page.reload({ waitUntil: 'networkidle0' });
  const hasModal = await page.$('#privacyModal');
  if (hasModal) await page.click('#privacyKeep');
  const restored = await page.$eval('[data-key="teacherName"]', e => e.value);
  check('3 自動儲存＋隱私 modal＋還原', saved === '吳敏惠' && !!hasModal && restored === '吳敏惠', `saved=${saved} modal=${!!hasModal} restored=${restored}`);
  await page.close();

  // 4 字型下載失敗 → 退回截圖版
  const srvB = await serve(/^\/fonts\//); const portB = srvB.address().port;
  page = await open(browser, portB);
  await page.evaluate(() => localStorage.clear()); await page.reload({ waitUntil: 'networkidle0' });
  await page.evaluate(() => { window.__ev = []; window.addEventListener('leaveform-pdf-saved', () => window.__ev.push('saved')); });
  await page.evaluate(fillForm, base);
  await page.$eval('#pdfBtn', b => b.click());
  let okFb = true; try { await waitModal(page, 90000); } catch (e) { okFb = false; }
  const imgSrc = okFb ? await page.$eval('#pdfImg img', i => i.src.slice(0, 22)) : '';
  check('4 字型載入失敗→自動退回截圖版', okFb && imgSrc.startsWith('data:image/png'), imgSrc || await toast(page));
  await page.close(); srvB.close();

  // 5 iPhone：Web Share
  page = await open(browser, port, {
    mobile: true, ua: 'Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.0 Mobile/15E148 Safari/604.1',
    init: () => {
      window.__shared = null;
      navigator.canShare = () => true;
      navigator.share = d => { const f = d.files[0]; window.__shared = { name: f.name, type: f.type, size: f.size, evBefore: (window.__ev || []).length }; return Promise.resolve(); };
    }
  });
  await page.evaluate(() => localStorage.clear()); await page.reload({ waitUntil: 'networkidle0' });
  await page.evaluate(() => { window.__ev = []; window.addEventListener('leaveform-pdf-saved', () => window.__ev.push('saved')); });
  await page.evaluate(fillForm, base);
  const logs5 = []; page.on('console', m => logs5.push(m.text())); page.on('pageerror', e => logs5.push('ERR ' + e.message));
  await page.$eval('#pdfBtn', b => b.click());
  try { await waitModal(page); } catch (e) { console.log('toast:', await toast(page), logs5.slice(-5)); throw e; }
  await page.$eval('#pdfConfirm', b => b.click()); await new Promise(r => setTimeout(r, 800));
  let sh = await page.evaluate(() => ({ s: window.__shared, ev: window.__ev }));
  check('5 iPhone 分享選單收到 PDF，分享成功後才觸發事件', sh.s && sh.s.type === 'application/pdf' && /^1202吳敏惠請假課務處理單_077\.pdf$/.test(sh.s.name) && sh.s.size < 500 * 1024 && sh.s.evBefore === 0 && sh.ev.length === 1, JSON.stringify(sh));
  await page.close();

  // 6 Android：無分享 → 備援視窗
  page = await open(browser, port, {
    mobile: true, ua: 'Mozilla/5.0 (Linux; Android 14; Pixel 8) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0 Mobile Safari/537.36',
    init: () => { navigator.canShare = () => false; }
  });
  await page.evaluate(() => localStorage.clear()); await page.reload({ waitUntil: 'networkidle0' });
  await page.evaluate(() => { window.__ev = []; window.addEventListener('leaveform-pdf-saved', () => window.__ev.push('saved')); });
  await page.evaluate(fillForm, base);
  await page.$eval('#pdfBtn', b => b.click()); await waitModal(page);
  await page.$eval('#pdfConfirm', b => b.click()); await new Promise(r => setTimeout(r, 500));
  const a = await page.evaluate(() => { const b = document.getElementById('androidSaveBtn'); return b ? { href: b.href.slice(0, 5), dl: b.getAttribute('download'), evBefore: window.__ev.length } : null; });
  const cdp = await page.target().createCDPSession(); await cdp.send('Browser.setDownloadBehavior', { behavior: 'deny' });
  if (a) await page.click('#androidSaveBtn');
  await new Promise(r => setTimeout(r, 300));
  const evAfter = await page.evaluate(() => window.__ev.length);
  check('6 Android 備援視窗（blob 連結），點下載才觸發事件', a && a.href === 'blob:' && a.dl === '1202吳敏惠請假課務處理單_077.pdf' && a.evBefore === 0 && evAfter === 1, JSON.stringify(a) + ' evAfter=' + evAfter);
  await page.close();

  // 7 取號失敗 → 略過編號
  page = await open(browser, port, { serialFail: true });
  await page.evaluate(() => localStorage.clear()); await page.reload({ waitUntil: 'networkidle0' });
  await page.evaluate(fillForm, base);
  await page.$eval('#pdfBtn', b => b.click());
  await page.waitForSelector('#saSkip', { timeout: 30000 });
  await page.click('#saSkip'); await waitModal(page);
  await page.evaluate(() => {
    window.__fn = 'none';
    const od = EventTarget.prototype.dispatchEvent;
    EventTarget.prototype.dispatchEvent = function (ev) { if (this instanceof HTMLAnchorElement && this.download) { window.__fn = this.download; return true; } return od.apply(this, arguments); };
    document.getElementById('pdfConfirm').click();
  });
  await new Promise(r => setTimeout(r, 300));
  const fn = await page.evaluate(() => window.__fn);
  check('7 取號失敗→略過編號，檔名不帶流水號', fn === '1202吳敏惠請假課務處理單.pdf', fn);
  await page.close();

  // 8 事由打了字型沒有的字（emoji、罕用字）→ 整份退回截圖版，不會印出空白字
  page = await open(browser, port);
  await page.evaluate(() => localStorage.clear()); await page.reload({ waitUntil: 'networkidle0' });
  await page.evaluate(fillForm, Object.assign({}, base, { reason: '看診😷，祖父名「堃」' }));
  await page.$eval('#pdfBtn', b => b.click());
  let ok8 = true; try { await waitModal(page, 90000); } catch (e) { ok8 = false; }
  const src8 = ok8 ? await page.$eval('#pdfImg img', i => i.src.slice(0, 22)) : await toast(page);
  check('8 缺字（emoji/罕用字）→ 自動退回截圖版', ok8 && src8.startsWith('data:image/png'), src8);
  await page.close();

  // 9 假別「其他」限 8 字：輸入框 maxlength=8；舊資料還原的超長字串在下載時擋下
  page = await open(browser, port);
  await page.evaluate(() => localStorage.clear()); await page.reload({ waitUntil: 'networkidle0' });
  await page.evaluate(fillForm, Object.assign({}, base, { types: [12] }));
  await page.click('[data-key="typeOther"]'); await page.keyboard.type('一二三四五六七八九十');
  const typed = await page.$eval('[data-key="typeOther"]', e => e.value);
  await page.evaluate(() => { const e = document.querySelector('[data-key="typeOther"]'); e.value = '奉派參加教育局專業研習'; e.dispatchEvent(new Event('change', { bubbles: true })); });
  await page.$eval('#pdfBtn', b => b.click()); await new Promise(r => setTimeout(r, 600));
  const t9 = await toast(page);
  check('9 假別「其他」限 8 字（輸入擋、超長舊資料下載時擋）', Array.from(typed).length === 8 && /8 個字以內/.test(t9) && await page.$eval('#pdfModal', m => m.style.display) !== 'flex', `typed=${typed} toast=${t9.slice(0, 30)}`);
  await page.close();

  await browser.close(); srv.close();
  fs.writeFileSync(path.join(__dirname, 'samples', 'flow-results.json'), JSON.stringify(results, null, 1));
  process.exit(results.every(r => r.ok) ? 0 : 1);
})().catch(e => { console.error(e); process.exit(2); });
