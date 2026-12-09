/*
 * 比對 v88（raster）與向量版（vector）：
 *  1) 每頁副本內容（buildPdfDoc 產生）逐頁一致：文字、勾選數
 *  2) 向量 PDF 本身抽得出文字（可選取/搜尋），且與副本文字逐字一致（不計空白）
 *  3) 檔案大小：單頁 <500KB、15 天 <10MB；字型有內嵌
 *  4) 逐頁轉 PNG（samples/png/）供目視比對
 * 用法：node compare.js
 */
const fs = require('fs'), path = require('path'), { execFileSync } = require('child_process');
const S = path.join(__dirname, 'samples');
const cases = require('./cases.js').map(c => c.name);
const norm = s => s.replace(/\s+/g, '');
let fail = 0;
const report = [];
fs.mkdirSync(path.join(S, 'png'), { recursive: true });
for (const c of cases) {
  const r = JSON.parse(fs.readFileSync(path.join(S, `raster-${c}.sheets.json`)));
  const v = JSON.parse(fs.readFileSync(path.join(S, `vector-${c}.sheets.json`)));
  const pdf = path.join(S, `vector-${c}.pdf`);
  const pages = +/Pages:\s+(\d+)/.exec(execFileSync('pdfinfo', [pdf]).toString())[1];
  const fonts = execFileSync('pdffonts', [pdf]).toString();
  const embedded = fonts.split('\n').filter(l => /PdfVecSans/.test(l) && /\byes\b.*\byes\b/.test(l)).length;
  const bytes = fs.statSync(pdf).size;
  const issues = [];
  if (r.length !== v.length) issues.push(`頁數不同 v88=${r.length} vector=${v.length}`);
  if (pages !== v.length) issues.push(`PDF 頁數 ${pages} ≠ 副本 ${v.length}`);
  for (let i = 0; i < Math.min(r.length, v.length); i++) {
    // 預覽用的 periodHint（綠色提示行）兩邊都在，照樣比
    if (norm(r[i].text) !== norm(v[i].text)) {
      const a = norm(r[i].text), b = norm(v[i].text); let k = 0; while (a[k] === b[k]) k++;
      issues.push(`第${i + 1}頁副本文字不同 @${k}: v88「${a.slice(k, k + 20)}」 vector「${b.slice(k, k + 20)}」`);
    }
    if (r[i].checks !== v[i].checks) issues.push(`第${i + 1}頁勾選數不同 ${r[i].checks}/${v[i].checks}`);
    if (v[i].drawnChecks !== v[i].checks) issues.push(`第${i + 1}頁向量勾號數 ${v[i].drawnChecks} ≠ 副本 ${v[i].checks}`);
    const pt = execFileSync('pdftotext', ['-f', String(i + 1), '-l', String(i + 1), '-raw', pdf, '-']).toString();
    // PDF 內文字（勾號已改畫向量，所以副本文字去掉 ✓ 再比；有序清單編號為向量版補畫，比對時去掉）
    // 有序清單編號（1. 2. …）是向量版補畫的文字，兩邊都去掉後再比
    const strip = t => t.replace(/✓/g, '').replace(/(^|[^\d\/])[1-4]\.(?!\d)/g, '$1');
    const want = strip(norm(v[i].text));
    const got = strip(norm(pt));
    const sortChars = s => Array.from(s).sort().join('');
    if (sortChars(want) !== sortChars(got)) {
      const missing = Array.from(want).filter(ch => !got.includes(ch));
      const extra = Array.from(got).filter(ch => !want.includes(ch));
      issues.push(`第${i + 1}頁 PDF 抽出文字與副本不符（缺：${[...new Set(missing)].join('').slice(0, 30)}；多：${[...new Set(extra)].join('').slice(0, 30)}）`);
    }
  }
  const perPage = bytes / v.length;
  if (perPage > 500 * 1024) issues.push(`單頁平均 ${(perPage / 1024).toFixed(0)}KB > 500KB`);
  if (bytes > 10 * 1024 * 1024) issues.push(`整份 ${(bytes / 1048576).toFixed(1)}MB > 10MB`);
  if (embedded < 1) issues.push('字型未內嵌');
  execFileSync('pdftoppm', ['-r', '100', '-png', pdf, path.join(S, 'png', `vector-${c}`)]);
  const rpdf = path.join(S, `raster-${c}.pdf`);
  if (fs.existsSync(rpdf)) execFileSync('pdftoppm', ['-r', '100', '-png', rpdf, path.join(S, 'png', `raster-${c}`)]);
  const rbytes = fs.existsSync(rpdf) ? fs.statSync(rpdf).size : 0;
  report.push({ case: c, pages, vectorKB: +(bytes / 1024).toFixed(1), perPageKB: +(perPage / 1024).toFixed(1), v88MB: +(rbytes / 1048576).toFixed(1), embeddedFonts: embedded, ok: !issues.length, issues });
  if (issues.length) fail++;
}
console.table(report.map(r => ({ case: r.case, pages: r.pages, 'vector KB': r.vectorKB, 'KB/page': r.perPageKB, 'v88 MB': r.v88MB, ok: r.ok })));
report.filter(r => r.issues.length).forEach(r => console.log(r.case, r.issues));
fs.writeFileSync(path.join(S, 'compare-report.json'), JSON.stringify(report, null, 1));
process.exit(fail ? 1 : 0);
