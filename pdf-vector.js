/*!
 * 新興國小 請假表單 — 向量化 PDF 產生層（方案 A，v89）
 * ─────────────────────────────────────────
 * 取代 html2canvas 截圖：把 buildPdfDoc() 產生的每日副本（v88 原邏輯，不改）放進離屏容器，
 * 用「與 PDF 內嵌字型相同的字型檔」讓瀏覽器排版一次，再把每個框線、底色、文字的位置
 * 讀出來，逐一轉成 jsPDF 原生向量指令（line / rect / text）。
 *
 *   ‧ 版面：與 v88 相同的幾何——整張副本等比縮放進 A4 可用區 204×287mm（左右 3mm、上下 5mm）並置中
 *   ‧ 字型：Noto Sans TC（SIL OFL）。Regular 涵蓋 Big5/CP950 全字集＋index.html 內所有用字（含課表姓名）；Bold 只含表單標題與
 *           課表內 27 位老師姓名用字，缺字自動改用 Regular＋描邊加粗。jsPDF 只嵌入實際用到的字。
 *   ‧ 缺字保護：任何字不在字型內（罕用字、emoji）→ 丟出 PDFVEC_MISSING_GLYPH，index.html 會自動改用 v88 截圖版
 *   ‧ 預覽：同一組繪圖指令畫到 canvas，產生預覽圖（不再截圖）
 *
 * 對外只暴露 window.PdfVector：
 *   PdfVector.preload()              → 預先下載字型（Promise）
 *   PdfVector.render(sheets, opts)   → Promise<{doc, previews[]}>
 */
(function () {
  'use strict';

  var FAMILY = 'PdfVecSans';
  var FONT_URLS = {
    normal: 'fonts/NotoSansTC-Regular-tw.ttf',
    bold: 'fonts/NotoSansTC-Bold-form.ttf'
  };
  // Noto Sans TC 的 hhea 度量（unitsPerEm=1000）：用來由文字框推回基線位置
  var ASC = 1160, DESC = 288;
  // v88 CSS 宣告為 1.5px 的外框（瀏覽器 computed 值會被捨入成 1px，這裡還原宣告值）
  var OUTER_FRAME = '.t1,.t2,.t3,.rules,.stamp-row';
  var PREVIEW_W = 1240; // 預覽圖寬（px）≈ 150dpi

  var fontP = null;
  function toBinStr(buf) {
    var u8 = new Uint8Array(buf), out = [], CH = 8192;
    for (var i = 0; i < u8.length; i += CH) out.push(String.fromCharCode.apply(null, u8.subarray(i, i + CH)));
    return out.join('');
  }
  function fetchBuf(url) {
    return fetch(url, { cache: 'force-cache' }).then(function (r) {
      if (!r.ok) throw new Error('字型下載失敗 ' + r.status);
      return r.arrayBuffer();
    });
  }
  function preload() {
    if (fontP) return fontP;
    fontP = Promise.all([fetchBuf(FONT_URLS.normal), fetchBuf(FONT_URLS.bold)]).then(function (bufs) {
      var faces = [new FontFace(FAMILY, bufs[0], { weight: '400' }), new FontFace(FAMILY, bufs[1], { weight: '700' })];
      return Promise.all(faces.map(function (f) { return f.load(); })).then(function () {
        faces.forEach(function (f) { document.fonts.add(f); });
        return { normal: toBinStr(bufs[0]), bold: toBinStr(bufs[1]) };
      });
    });
    fontP.catch(function () { fontP = null; });
    return fontP;
  }

  function parseColor(s) {
    var m = /rgba?\(([^)]+)\)/.exec(s || '');
    if (!m) return null;
    var p = m[1].split(/[ ,\/]+/).filter(Boolean).map(parseFloat);
    var a = p.length > 3 ? p[3] : 1;
    if (a === 0) return null;
    return [p[0], p[1], p[2]];
  }
  function isWhite(c) { return c && c[0] >= 254 && c[1] >= 254 && c[2] >= 254; }

  /* ---------- 1. 量版面：把 DOM 轉成與輸出無關的繪圖指令（單位：CSS px，以副本左上為原點）---------- */
  function measure(sheet) {
    // 有序清單的編號是 ::marker（不是文字節點），改成真的文字放在同一位置，才量得到
    sheet.querySelectorAll('ol').forEach(function (ol) {
      var n = parseInt(ol.getAttribute('start') || '1', 10);
      ol.style.listStyle = 'none';
      Array.prototype.forEach.call(ol.children, function (li) {
        if (li.tagName !== 'LI') return;
        li.style.position = 'relative';
        var mk = document.createElement('span');
        mk.style.cssText = 'position:absolute;right:100%;top:0;white-space:pre;font-weight:400';
        mk.textContent = (n++) + '. ';
        li.insertBefore(mk, li.firstChild);
      });
    });

    var R = sheet.getBoundingClientRect();
    var ops = { W: R.width, H: R.height, fills: [], lines: [], boxes: [], checks: [], texts: [] };
    function X(v) { return v - R.left; }
    function Y(v) { return v - R.top; }

    var els = [sheet].concat(Array.prototype.slice.call(sheet.querySelectorAll('*')));
    els.forEach(function (el) {
      var cs = getComputedStyle(el);
      if (cs.display === 'none' || cs.visibility === 'hidden') return;
      var r = el.getBoundingClientRect();
      if (r.width === 0 && r.height === 0) return;
      var bg = parseColor(cs.backgroundColor);
      if (bg && !isWhite(bg)) ops.fills.push({ x: X(r.left), y: Y(r.top), w: r.width, h: r.height, c: bg });

      var tbl = el.closest && el.closest('table');
      var collapsed = /^(TD|TH|TABLE)$/.test(el.tagName) && tbl && getComputedStyle(tbl).borderCollapse === 'collapse';
      var outer = el.matches && el.matches(OUTER_FRAME);
      var L = X(r.left), T = Y(r.top), Rt = X(r.right), B = Y(r.bottom);
      if (collapsed && el.tagName === 'TABLE') {
        // 合併框線的表格：表格盒子含外框的一半，往內縮回到格線中心
        var half = parseFloat(cs.borderTopWidth) / 2 || 0;
        L += half; T += half; Rt -= half; B -= half;
      }
      // 四邊同寬同色的實線小方框（勾選框）→ 一個完整的 rect，四角才會密合
      var sides = ['Top', 'Right', 'Bottom', 'Left'];
      if (!collapsed && sides.every(function (sd) { return cs['border' + sd + 'Style'] === 'solid' && cs['border' + sd + 'Width'] === cs.borderTopWidth && cs['border' + sd + 'Color'] === cs.borderTopColor; }) && parseFloat(cs.borderTopWidth) > 0 && r.width < 40 && r.height < 40) {
        var bw = parseFloat(cs.borderTopWidth);
        ops.boxes.push({ x: L + bw / 2, y: T + bw / 2, w: r.width - bw, h: r.height - bw, lw: bw, c: parseColor(cs.borderTopColor) || [0, 0, 0] });
        // 框內的勾號 ✓ 改畫成向量折線（不受字型基線影響，線寬一致）
        if (/^\s*[✓✔]\s*$/.test(el.textContent)) {
          el.dataset.pdfVecCheck = '1';
          ops.checks.push({ x: L, y: T, w: r.width, h: r.height, c: parseColor(cs.color) || [0, 0, 0] });
        }
        return;
      }
      sides.forEach(function (side) {
        var st = cs['border' + side + 'Style'];
        var raw = parseFloat(cs['border' + side + 'Width']) || 0;
        if (st === 'none' || st === 'hidden' || raw <= 0) return;
        var c = parseColor(cs['border' + side + 'Color']);
        if (!c) return;
        var w = outer ? 1.5 : Math.max(1, Math.round(raw));
        // 一般盒子：框線畫在盒內；合併框線的格子：格子邊緣就是格線中心
        var ins = collapsed ? 0 : raw / 2;
        var dash = st === 'dashed' ? [3, 3] : (st === 'dotted' ? [1, 1.5] : null);
        var ln;
        if (side === 'Top') ln = [L, T + ins, Rt, T + ins];
        else if (side === 'Bottom') ln = [L, B - ins, Rt, B - ins];
        else if (side === 'Left') ln = [L + ins, T, L + ins, B];
        else ln = [Rt - ins, T, Rt - ins, B];
        // 寬線（如 day-head 左側 4px 色條）畫成實心矩形，避免線帽外溢
        if (w >= 3 && !dash) {
          if (side === 'Left') ops.fills.push({ x: L, y: T, w: raw, h: B - T, c: c });
          else if (side === 'Right') ops.fills.push({ x: Rt - raw, y: T, w: raw, h: B - T, c: c });
          else if (side === 'Top') ops.fills.push({ x: L, y: T, w: Rt - L, h: raw, c: c });
          else ops.fills.push({ x: L, y: B - raw, w: Rt - L, h: raw, c: c });
          return;
        }
        ops.lines.push({ x1: ln[0], y1: ln[1], x2: ln[2], y2: ln[3], w: w, c: c, dash: dash });
      });
    });

    // 文字：逐字取位置，連續同一行、同樣式的字合成一段（遇空白斷段，每段各自定位 → 與瀏覽器排版逐字一致）
    var walker = document.createTreeWalker(sheet, NodeFilter.SHOW_TEXT, null);
    var range = document.createRange();
    var node;
    while ((node = walker.nextNode())) {
      var txt = node.nodeValue;
      if (!txt || !/\S/.test(txt)) continue;
      var pe = node.parentElement, cs2 = getComputedStyle(pe);
      if (pe.closest('[data-pdf-vec-check]')) continue;
      if (cs2.visibility === 'hidden' || cs2.display === 'none' || parseFloat(cs2.opacity) === 0) continue;
      var fs = parseFloat(cs2.fontSize);
      var bold = (parseInt(cs2.fontWeight, 10) || 400) >= 600;
      var col = parseColor(cs2.color) || [0, 0, 0];
      var ls = parseFloat(cs2.letterSpacing) || 0;
      var run = null;
      var flush = function () { if (run) { ops.texts.push(run); run = null; } };
      for (var i = 0; i < txt.length;) {
        var cp = txt.codePointAt(i), len = cp > 0xffff ? 2 : 1, ch = txt.substr(i, len);
        if (/\s/.test(ch)) { flush(); i += len; continue; }
        range.setStart(node, i); range.setEnd(node, i + len);
        var rs = range.getClientRects();
        i += len;
        if (!rs.length || rs[0].width === 0) { flush(); continue; }
        var cr = rs[0];
        var base = Y(cr.top) + cr.height * ASC / (ASC + DESC);
        if (run && Math.abs(run.base - base) < 0.6 && Math.abs(run.right - X(cr.left)) < 1 && !ls) {
          run.s += ch; run.right = X(cr.right);
        } else {
          flush();
          run = { s: ch, x: X(cr.left), base: base, right: X(cr.right), fs: fs, bold: bold, c: col };
        }
      }
      flush();
    }
    return ops;
  }

  /* ---------- 2. 輸出：同一組指令 → jsPDF（向量）或 canvas（預覽）---------- */
  function drawPdf(doc, ops, hasBold) {
    var k = Math.min(204 / ops.W, 287 / ops.H);
    var ox = (210 - ops.W * k) / 2, oy = (297 - ops.H * k) / 2;
    var ptPerPx = k * 72 / 25.4;
    ops.fills.forEach(function (f) {
      doc.setFillColor(f.c[0], f.c[1], f.c[2]);
      doc.rect(ox + f.x * k, oy + f.y * k, f.w * k, f.h * k, 'F');
    });
    doc.setLineCap('square');
    ops.lines.forEach(function (l) {
      doc.setDrawColor(l.c[0], l.c[1], l.c[2]);
      doc.setLineWidth(l.w * k);
      if (l.dash) { doc.setLineCap('butt'); doc.setLineDashPattern(l.dash.map(function (d) { return d * k; }), 0); }
      doc.line(ox + l.x1 * k, oy + l.y1 * k, ox + l.x2 * k, oy + l.y2 * k);
      if (l.dash) { doc.setLineDashPattern([], 0); doc.setLineCap('square'); }
    });
    doc.setLineCap('butt'); doc.setLineJoin('miter');
    ops.boxes.forEach(function (b) {
      doc.setDrawColor(b.c[0], b.c[1], b.c[2]);
      doc.setLineWidth(b.lw * k);
      doc.rect(ox + b.x * k, oy + b.y * k, b.w * k, b.h * k, 'S');
    });
    doc.setLineCap('round'); doc.setLineJoin('round');
    ops.checks.forEach(function (c) {
      var p = checkPath(c);
      doc.setDrawColor(c.c[0], c.c[1], c.c[2]);
      doc.setLineWidth(c.w * 0.13 * k);
      doc.lines([[(p[1][0] - p[0][0]) * k, (p[1][1] - p[0][1]) * k], [(p[2][0] - p[1][0]) * k, (p[2][1] - p[1][1]) * k]], ox + p[0][0] * k, oy + p[0][1] * k, [1, 1], 'S', false);
    });
    doc.setLineCap('butt'); doc.setLineJoin('miter');
    ops.texts.forEach(function (t) {
      doc.setTextColor(t.c[0], t.c[1], t.c[2]);
      doc.setFontSize(t.fs * ptPerPx);
      // 粗體字型缺字的片段 → 改用 Regular＋同色描邊模擬粗體
      var segs = t.bold ? splitByGlyph(t.s, hasBold) : [{ s: t.s, ok: false }];
      var x = ox + t.x * k;
      segs.forEach(function (sg) {
        if (t.bold && sg.ok) {
          doc.setFont(FAMILY, 'bold');
          doc.text(sg.s, x, oy + t.base * k, { baseline: 'alphabetic' });
          x += doc.getTextWidth(sg.s);
        } else {
          doc.setFont(FAMILY, 'normal');
          if (t.bold) {
            doc.setDrawColor(t.c[0], t.c[1], t.c[2]);
            doc.setLineWidth(t.fs * k * 0.035);
            doc.text(sg.s, x, oy + t.base * k, { baseline: 'alphabetic', renderingMode: 'fillThenStroke' });
          } else {
            doc.text(sg.s, x, oy + t.base * k, { baseline: 'alphabetic', renderingMode: 'fill' });
          }
          x += doc.getTextWidth(sg.s);
        }
      });
    });
  }
  // 勾號三點：左中 → 下方偏左 → 右上（相對勾選框）
  function checkPath(c) {
    return [[c.x + c.w * 0.2, c.y + c.h * 0.52], [c.x + c.w * 0.42, c.y + c.h * 0.74], [c.x + c.w * 0.8, c.y + c.h * 0.26]];
  }
  function splitByGlyph(s, has) {
    var out = [], cur = null;
    Array.from(s).forEach(function (ch) {
      var ok = has(ch);
      if (cur && cur.ok === ok) cur.s += ch; else { cur = { s: ch, ok: ok }; out.push(cur); }
    });
    return out;
  }
  function drawCanvas(ops) {
    var cv = document.createElement('canvas');
    cv.width = PREVIEW_W; cv.height = Math.round(PREVIEW_W * 297 / 210);
    var ctx = cv.getContext('2d');
    var s = PREVIEW_W / 210; // canvas px / mm
    var k = Math.min(204 / ops.W, 287 / ops.H);
    var ox = (210 - ops.W * k) / 2, oy = (297 - ops.H * k) / 2;
    function P(v, o) { return (o + v * k) * s; }
    ctx.fillStyle = '#fff'; ctx.fillRect(0, 0, cv.width, cv.height);
    ops.fills.forEach(function (f) { ctx.fillStyle = 'rgb(' + f.c.join(',') + ')'; ctx.fillRect(P(f.x, ox), P(f.y, oy), f.w * k * s, f.h * k * s); });
    ctx.lineCap = 'square';
    ops.lines.forEach(function (l) {
      ctx.strokeStyle = 'rgb(' + l.c.join(',') + ')';
      ctx.lineWidth = l.w * k * s;
      ctx.setLineDash(l.dash ? l.dash.map(function (d) { return d * k * s; }) : []);
      ctx.lineCap = l.dash ? 'butt' : 'square';
      ctx.beginPath(); ctx.moveTo(P(l.x1, ox), P(l.y1, oy)); ctx.lineTo(P(l.x2, ox), P(l.y2, oy)); ctx.stroke();
    });
    ctx.setLineDash([]);
    ctx.lineCap = 'butt';
    ops.boxes.forEach(function (b) { ctx.strokeStyle = 'rgb(' + b.c.join(',') + ')'; ctx.lineWidth = b.lw * k * s; ctx.strokeRect(P(b.x, ox), P(b.y, oy), b.w * k * s, b.h * k * s); });
    ctx.lineCap = 'round'; ctx.lineJoin = 'round';
    ops.checks.forEach(function (c) {
      var p = checkPath(c);
      ctx.strokeStyle = 'rgb(' + c.c.join(',') + ')'; ctx.lineWidth = c.w * 0.13 * k * s;
      ctx.beginPath(); ctx.moveTo(P(p[0][0], ox), P(p[0][1], oy)); ctx.lineTo(P(p[1][0], ox), P(p[1][1], oy)); ctx.lineTo(P(p[2][0], ox), P(p[2][1], oy)); ctx.stroke();
    });
    ctx.textBaseline = 'alphabetic';
    ops.texts.forEach(function (t) {
      ctx.fillStyle = 'rgb(' + t.c.join(',') + ')';
      ctx.font = (t.bold ? '700 ' : '400 ') + (t.fs * k * s) + 'px ' + FAMILY;
      ctx.fillText(t.s, P(t.x, ox), P(t.base, oy));
    });
    return cv.toDataURL('image/jpeg', 0.88);
  }

  /* ---------- 3. 主流程 ---------- */
  function render(sheets, opts) {
    opts = opts || {};
    return preload().then(function (fonts) {
      return document.fonts.load('400 14px ' + FAMILY).then(function () { return document.fonts.load('700 14px ' + FAMILY); }).then(function () { return fonts; });
    }).then(function (fonts) {
      var wrap = document.getElementById('pdfDocWrap');
      if (!wrap) {
        wrap = document.createElement('div');
        wrap.id = 'pdfDocWrap';
        wrap.setAttribute('aria-hidden', 'true');
        document.body.appendChild(wrap);
      }
      wrap.classList.add('pdf-vec');
      var doc = new jspdf.jsPDF({ orientation: 'portrait', unit: 'mm', format: 'a4', compress: true });
      doc.addFileToVFS('NotoSansTC-Regular.ttf', fonts.normal);
      doc.addFont('NotoSansTC-Regular.ttf', FAMILY, 'normal');
      doc.addFileToVFS('NotoSansTC-Bold.ttf', fonts.bold);
      doc.addFont('NotoSansTC-Bold.ttf', FAMILY, 'bold');
      doc.setFont(FAMILY, 'bold');
      var boldMeta = doc.getFont().metadata;
      var hasBold = function (ch) { return !!boldMeta.characterToGlyph(ch.codePointAt(0)); };
      try { doc.setDocumentProperties({ title: opts.title || '教師請假課務處理單', creator: '新興國小請假表單（向量版 PDF）' }); } catch (_) {}
      try { doc.setLanguage('zh-TW'); } catch (_) {}
      doc.setFont(FAMILY, 'normal');
      var regMeta = doc.getFont().metadata;
      var hasReg = function (ch) { var cp = ch.codePointAt(0); return cp < 0x20 || !!regMeta.characterToGlyph(cp); };
      var previews = [], stats = [], allOps = [];
      // 先量完所有頁並檢查缺字：字型沒有的字（罕用字、emoji）在 PDF 會變空白，寧可整份退回截圖版
      sheets.forEach(function (sh) {
        wrap.appendChild(sh);
        allOps.push(measure(sh));
        if (sh.parentNode) sh.parentNode.removeChild(sh);
      });
      var missing = {};
      allOps.forEach(function (ops) { ops.texts.forEach(function (t) { Array.from(t.s).forEach(function (ch) { if (!hasReg(ch)) missing[ch] = 1; }); }); });
      var miss = Object.keys(missing);
      if (miss.length) {
        wrap.classList.remove('pdf-vec');
        var e = new Error('向量版字型缺字：' + miss.join(''));
        e.code = 'PDFVEC_MISSING_GLYPH'; e.chars = miss;
        throw e;
      }
      allOps.forEach(function (ops, i) {
        if (i > 0) doc.addPage();
        drawPdf(doc, ops, hasBold);
        stats.push({ boxes: ops.boxes.length, checks: ops.checks.length, lines: ops.lines.length, texts: ops.texts.length });
        previews.push(drawCanvas(ops));
      });
      wrap.classList.remove('pdf-vec');
      window.PdfVector.lastStats = stats;
      return { doc: doc, previews: previews };
    });
  }

  window.PdfVector = { preload: preload, render: render };
})();
