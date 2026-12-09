# 方案 A：向量化 PDF — 測試與樣本

## 改了哪些檔

| 檔案 | 內容 |
|---|---|
| `pdf-vector.js`（新） | 向量繪製層。把 `buildPdfDoc()` 產生的每日副本離屏排版，讀出框線／底色／文字位置，轉成 jsPDF 原生 `line / rect / text`；預覽圖用同一組指令畫到 canvas。 |
| `fonts/NotoSansTC-Regular-tw.ttf`（新，4.8MB） | Noto Sans TC Regular，子集：Big5/CP950 全字集＋index.html 所有用字（含「瀞」）。jsPDF 只嵌入實際用到的字。 |
| `fonts/NotoSansTC-Bold-form.ttf`（新，95KB） | Noto Sans TC Bold，只含表單標題字與課表 27 位老師姓名用字；缺字自動以 Regular＋描邊加粗。 |
| `fonts/OFL.txt`（新） | 字型授權（SIL Open Font License 1.1）。 |
| `index.html` | ⓪ 假別「其他（ ）」限 8 字（輸入框 maxlength＋下載前驗證擋舊資料），PDF 上不折行；① 載入 `pdf-vector.js`；② 新增 `PDF_ENGINE` 切換與 `buildPdfDocVector()`；③ 下載流程依切換走向量或 v88 截圖（v88 截圖程式碼原封不動搬進 `rasterCapture()/rasterToPdf()`）；④ 向量版失敗自動退回截圖版；⑤ 首次點欄位時預載字型。`buildPdfDoc()`、課務明細、時數計算、取號、檔名、下載與事件邏輯都沒有改。 |

## 怎麼切換新舊版

- 正式切換：`index.html` 搜尋 `var PDF_ENGINE='vector';`，改成 `'raster'` 即回到 v88 截圖版。
- 臨時測試（不改檔）：網址加 `?pdf=raster` 或 `?pdf=vector`。
- 自動退回：字型下載失敗，或內容有字型沒有的字（emoji、Big5 外罕用字）時，整份自動改用 v88 截圖版，老師照樣拿得到假單。

## 測試腳本

```bash
cd plan-A
npm install                       # 只裝 puppeteer-core（用系統 Chrome）
node run-test.js --engine=vector  # 無頭 Chrome 模擬填表 → 下載假單 → samples/vector-*.pdf
node run-test.js --engine=raster  # 同上，v88 截圖版（每份 30–500MB，不進 git）
node compare.js                   # 逐頁比對內容、檔案大小、字型內嵌，並轉 PNG
node flow-test.js                 # 表單流程回歸：驗證、隱私 modal、自動儲存、手機分享/Android 備援、取號失敗、自動退回
```

後端 Apps Script 在測試中被攔截並回假流水號，不會寫入真的試算表。

## 測試結果（2026-12-09）

| 案例 | 頁數 | 向量版 | v88 截圖版 |
|---|---|---|---|
| single-day：吳敏惠 12/2 全天，一列取消「印」 | 1 | 123 KB | 30.2 MB |
| multi-weekend：林雅萍 11/27 10:00 ～ 12/4 15:00（跨週末；「其他」填滿 8 個全形字，確認不折行） | 6 | 172 KB | 196 MB |
| manual-teacher：不在課表名單，手動 2 列＋5 列不印 | 1 | 122 KB | 30.2 MB |
| fifteen-days：陳嘉湧 12/14 ～ 1/1（15 個工作天） | 15 | 265 KB | 486 MB |
| rare-char：邱瀞慧（Big5 外的字）＋事由含「」・～ | 1 | 124 KB | 30.2 MB |

- `compare.js`：五個案例每頁副本文字與勾選數和 v88 完全一致；向量 PDF 抽得出全部文字（可選取、可搜尋）；字型內嵌；PDF 內沒有任何點陣圖。
- `flow-test.js`：9 項全過（含「其他」限 8 字）。
- 事件時序與 v88 相同：取號 → 產生 → 下載 → `leaveform-pdf-saved`（手機為分享成功／按下載鈕後才觸發）。
- 逐頁對照圖：`samples/side-by-side/`（左 v88、右向量版）。

## 外觀上和 v88 的差異（刻意或可接受）

- 字型由襯線（v88 畫面用 Noto Serif TC）改為無襯線 Noto Sans TC——規格書 §3.2 指定。字級沿用 v88 的 CSS 值，版面由瀏覽器以同一字型排版後量出，因此換行位置與 v88 有一兩處不同（例如「說明」第 (1) 條多折一行），整頁仍在一頁內。
- 勾號改畫成向量折線（白底黑勾），四角密合，不再依賴字型的 ✓ 字元。
- 1.5px 外框保留 CSS 宣告值（v88 截圖時被瀏覽器捨入成 1px）。

## 需要組長用手機＋實印確認

1. A4 實印：字是否銳利、框線完整、勾選框白底黑勾；外框粗細是否合意。
2. iPhone Safari：分享選單出現、存到「檔案」、傳 LINE 後對方開得起來（檔案約 120KB）。
3. Android Chrome：分享或備援下載視窗；LINE 內建瀏覽器的提示仍正確。
4. 第一次按「下載假單」的等待時間：字型檔約 4.8MB（GitHub Pages 壓縮後約 2.9MB），首次點欄位時就開始背景下載，之後走快取。學校網路慢時請試一次。
5. 隨機挑一位老師的真實假單，用向量版與 `?pdf=raster` 各下載一次對照。
6. 下載成功後試算表該月頁籤有新增明細（全鏈路）。
