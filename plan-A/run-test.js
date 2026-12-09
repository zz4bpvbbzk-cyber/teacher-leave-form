/*
 * 方案A 測試腳本：無頭 Chrome 模擬填表 → 按「下載假單」→ 確認下載 → 收 PDF
 * 用法：node run-test.js [--engine=vector|raster] [--case=名稱] [--out=目錄]
 *   engine：以 URL 參數 ?pdf=vector / ?pdf=raster 指定（不帶則用 index.html 預設）
 * 後端 Apps Script 以假回應攔截（不會寫入真的試算表），流水號固定 'T07'→ 測試用 '123'。
 */
const fs = require('fs');
const path = require('path');
const http = require('http');
const puppeteer = require('puppeteer-core');

const ROOT = path.resolve(__dirname, '..');
const args = Object.fromEntries(process.argv.slice(2).map(a => { const m = a.match(/^--([^=]+)=?(.*)$/); return [m[1], m[2] || true]; }));
const ENGINE = args.engine || '';
const OUT = path.resolve(args.out || path.join(__dirname, 'samples'));
const ONLY = args.case || '';

const CASES = require('./cases.js');

function serve() {
  const types = { '.html': 'text/html; charset=utf-8', '.js': 'application/javascript', '.ttf': 'font/ttf', '.json': 'application/json' };
  const srv = http.createServer((req, res) => {
    let p = decodeURIComponent(req.url.split('?')[0]);
    if (p === '/') p = '/index.html';
    const f = path.join(ROOT, p);
    if (!f.startsWith(ROOT) || !fs.existsSync(f)) { res.writeHead(404); return res.end(); }
    res.writeHead(200, { 'Content-Type': types[path.extname(f)] || 'application/octet-stream' });
    fs.createReadStream(f).pipe(res);
  });
  return new Promise(r => srv.listen(0, '127.0.0.1', () => r(srv)));
}

(async () => {
  fs.mkdirSync(OUT, { recursive: true });
  const srv = await serve();
  const port = srv.address().port;
  const browser = await puppeteer.launch({ executablePath: '/usr/bin/google-chrome', headless: 'new', args: ['--no-sandbox', '--font-render-hinting=none'] });
  const results = [];
  for (const c of CASES) {
    if (ONLY && c.name !== ONLY) continue;
    const page = await browser.newPage();
    await page.setViewport({ width: 1280, height: 1800 });
    const dl = fs.mkdtempSync('/tmp/plana-dl-');
    const cdp = await page.target().createCDPSession();
    await cdp.send('Browser.setDownloadBehavior', { behavior: 'allow', downloadPath: dl });
    const posted = [];
    await page.setRequestInterception(true);
    page.on('request', req => {
      if (req.url().startsWith('https://script.google.com/')) {
        posted.push(JSON.parse(req.postData() || '{}'));
        return req.respond({ status: 200, contentType: 'application/json', headers: { 'Access-Control-Allow-Origin': '*' }, body: JSON.stringify({ ok: true, serial: c.serial || '123', added: 1 }) });
      }
      req.continue();
    });
    const logs = [];
    page.on('console', m => logs.push(m.type() + ': ' + m.text()));
    page.on('pageerror', e => logs.push('pageerror: ' + e.message));
    const q = ENGINE ? '?pdf=' + ENGINE : '';
    await page.goto(`http://127.0.0.1:${port}/${q}`, { waitUntil: 'networkidle0' });
    await page.evaluate(() => { localStorage.clear(); });
    await page.reload({ waitUntil: 'networkidle0' });
    // 記錄事件時序
    await page.evaluate(() => {
      window.__events = [];
      window.addEventListener('leaveform-pdf-saved', () => window.__events.push(['saved', Date.now()]));
      // 記下下載檔名（headless Chrome 對 blob 下載不一定沿用 download 屬性）
      const od = EventTarget.prototype.dispatchEvent;
      EventTarget.prototype.dispatchEvent = function (ev) { if (this instanceof HTMLAnchorElement && this.download && ev.type === 'click') { window.__dlName = this.download; window.__events.push(['download', Date.now()]); } return od.apply(this, arguments); };
      const oc = HTMLAnchorElement.prototype.click;
      HTMLAnchorElement.prototype.click = function () { if (this.download) { window.__dlName = this.download; window.__events.push(['download', Date.now()]); } return oc.apply(this, arguments); };
      const of = window.fetch;
      window.fetch = function (u) { if (String(u).indexOf('script.google.com') >= 0) window.__events.push(['serial-request', Date.now()]); return of.apply(this, arguments); };
    });
    // 擷取每頁副本的文字（v88 與向量版都從 buildPdfDoc() 的副本取），供 compare.js 逐頁比對
    await page.evaluate(() => {
      window.__sheetText = [];
      const grab = sh => { const t = []; const w = document.createTreeWalker(sh, NodeFilter.SHOW_TEXT); let n; while ((n = w.nextNode())) t.push(n.nodeValue); const cks = Array.from(sh.querySelectorAll('span')).filter(s => /^\s*✓\s*$/.test(s.textContent) && /border:\s*1px solid/.test(s.getAttribute('style') || '')).length; window.__sheetText.push({ text: t.join(''), checks: cks }); };
      if (window.html2canvas) { const o = window.html2canvas; window.html2canvas = function (sh, opt) { grab(sh); return o.apply(this, arguments); }; }
      if (window.PdfVector) { const o2 = window.PdfVector.render; window.PdfVector.render = function (sheets, opt) { sheets.forEach(grab); return o2.apply(this, arguments); }; }
    });
    await page.evaluate(fillForm, c);
    const t0 = Date.now();
    await page.click('#pdfBtn');
    let ok = true, err = '';
    try {
      await page.waitForFunction(() => document.getElementById('pdfModal').style.display === 'flex', { timeout: 120000 });
    } catch (e) { ok = false; err = 'preview did not open: ' + (await page.$eval('#toast', t => t.textContent)); }
    const tPreview = Date.now() - t0;
    let file = null;
    if (ok) {
      const previewCount = await page.$$eval('#pdfImg img, #pdfImg canvas', n => n.length);
      await page.click('#pdfConfirm');
      for (let i = 0; i < 480 && !file; i++) {
        await new Promise(r => setTimeout(r, 250));
        const fl = fs.readdirSync(dl).filter(f => !f.endsWith('.crdownload'));
        if (fl.length) file = fl[0];
      }
      if (!file) { ok = false; err = 'no download'; }
      else {
        await new Promise(r => setTimeout(r, 500));
        const dst = path.join(OUT, (ENGINE || 'default') + '-' + c.name + '.pdf');
        fs.copyFileSync(path.join(dl, file), dst);
        const st = await page.evaluate(() => (window.PdfVector && window.PdfVector.lastStats) || []);
        fs.writeFileSync(dst.replace(/\.pdf$/, '.sheets.json'), JSON.stringify(await page.evaluate(st => window.__sheetText.map((x, i) => Object.assign(x, st[i] ? { drawnChecks: st[i].checks } : {})), ENGINE === 'vector' ? st : []), null, 1));
        const events = await page.evaluate(() => window.__events.map(e => e[0]));
        const dlName = await page.evaluate(() => window.__dlName || '');
        results.push({ case: c.name, ok, filename: dlName, out: path.relative(__dirname, dst), bytes: fs.statSync(dst).size, previewPages: previewCount, msToPreview: tPreview, events: events.join(' > '), posts: posted.length, postRows: posted[0] && posted[0].rows.length });
      }
    }
    if (!ok) results.push({ case: c.name, ok, err, logs: logs.slice(-10) });
    await page.close();
  }
  await browser.close(); srv.close();
  console.log(JSON.stringify(results, null, 1));
  fs.writeFileSync(path.join(OUT, (ENGINE || 'default') + '-results.json'), JSON.stringify(results, null, 1));
})();

// 在頁面內執行：照使用者操作順序填表（觸發 change 事件，讓自動帶課表/計時數/自動儲存照常運作）
function fillForm(c) {
  function el(k) { return document.querySelector('[data-key="' + k + '"]'); }
  function set(k, v) { const e = el(k); if (!e) return; e.value = String(v); e.dispatchEvent(new Event('input', { bubbles: true })); e.dispatchEvent(new Event('change', { bubbles: true })); }
  function check(k, on) { const e = el(k); if (!e) return; if (e.checked !== !!on) { e.checked = !!on; e.dispatchEvent(new Event('change', { bubbles: true })); } }
  set('teacherName', c.teacher);
  set('fillM', c.fill[0]); set('fillD', c.fill[1]);
  const s = c.start, e = c.end;
  set('sY', s[0]); set('sM', s[1]); set('sD', s[2]); set('sH', s[3]); set('sMin', s[4]);
  set('eY', e[0]); set('eM', e[1]); set('eD', e[2]); set('eH', e[3]); set('eMin', e[4]);
  (c.types || []).forEach(t => check('type' + t, true));
  if (c.typeOther) set('typeOther', c.typeOther);
  if (c.reason) set('reason', c.reason);
  (c.opts || []).forEach(o => check('opt' + o, true));
  if (c.dutyAgent) set('dutyAgent', c.dutyAgent);
  if (c.subTeacher) set('subTeacher', c.subTeacher);
  // 課務明細：依顯示的列，用 (月,日,節次) 對應設定
  const rows = document.querySelectorAll('[data-key$="_inc"]');
  rows.forEach((inc, idx) => {
    const g = inc.getAttribute('data-key').slice(1, -4);
    const m = el('c' + g + '_m').value, d = el('c' + g + '_d').value, p = el('c' + g + '_period').value;
    const rule = (c.manualRows && c.manualRows[idx]) || (c.rows || []).find(r => r.m == m && r.d == d && (r.period === p || r.period === '*'));
    const def = c.rowDefault || { fee: 1 };
    const r = rule || def;
    if (r.manual) { set('c' + g + '_w', r.w || ''); set('c' + g + '_period', r.p || ''); set('c' + g + '_class', r.cls || ''); set('c' + g + '_subj', r.subj || ''); }
    if (r.inc === false) { check('c' + g + '_inc', false); return; }
    if (r.fee === 1) check('c' + g + '_fee1', true);
    if (r.fee === 2) check('c' + g + '_fee2', true);
    if (r.amt != null) set('c' + g + '_amt', r.amt);
  });
}
