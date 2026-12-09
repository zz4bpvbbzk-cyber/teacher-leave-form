// 測試案例（日期以 2026 年為準）
module.exports = [
  { // 單日全天、課表老師、混合費用、一列不印
    name: 'single-day', teacher: '吳敏惠', fill: [12, 1], start: [2026, 12, 2, 8, 0], end: [2026, 12, 2, 16, 0],
    types: [6], reason: '身心調適，需在家休養一日。', opts: [1, 4], dutyAgent: '余佳靜',
    rows: [
      { m: 12, d: 2, period: '第1節', fee: 1, amt: '360' },
      { m: 12, d: 2, period: '第2節', fee: 2, amt: '360' },
      { m: 12, d: 2, period: '第4節', inc: false },
    ], serial: '041'
  },
  { // 多日跨週末 11/30(一)~12/4(五)，再加週末前後；部分時段：首日 10:00 起、末日 15:00 止
    name: 'multi-weekend', teacher: '林雅萍', fill: [11, 28], start: [2026, 11, 27, 10, 0], end: [2026, 12, 4, 15, 0],
    types: [2, 12], typeOther: '研習（含「教師專業」・課程）', reason: '奉派參加教育局研習（11/27～12/4），附公文。', opts: [2, 5], subTeacher: '王小明',
    rowDefault: { fee: 1, amt: '400' },
    rows: [ { m: 12, d: 1, period: '*', fee: 2, amt: '' } ], serial: '042'
  },
  { // 不在課表名單的老師 → 手動模式 7 空列
    name: 'manual-teacher', teacher: '測試代理', fill: [12, 8], start: [2026, 12, 9, 13, 30], end: [2026, 12, 9, 16, 0],
    types: [11], reason: '', opts: [3], serial: '043',
    // 手動輸入兩列、其餘 5 個空列取消「印」
    manualRows: [
      { manual: true, w: '週三', p: '第6節', cls: '5-2班', subj: '自然', fee: 2, amt: '400' },
      { manual: true, w: '週三', p: '第7節', cls: '5-2班', subj: '英語', fee: 2, amt: '400' },
      { inc: false }, { inc: false }, { inc: false }, { inc: false }, { inc: false },
    ]
  },
  { // 15 個工作天（壓力測試檔案大小）
    name: 'fifteen-days', teacher: '陳嘉湧', fill: [12, 9], start: [2026, 12, 14, 8, 0], end: [2027, 1, 1, 16, 0],
    types: [5], reason: '住院開刀，附診斷證明。', opts: [1, 2, 4], dutyAgent: '蘇峰賢', rowDefault: { fee: 1, amt: '400' }, serial: '044'
  },
  { // 罕用字：課表姓名「邱瀞慧」（Big5 外的字，粗體字型也有收）＋事由含標點符號
    name: 'rare-char', teacher: '邱瀞慧', fill: [12, 9], start: [2026, 12, 10, 9, 30], end: [2026, 12, 10, 12, 0],
    types: [8], reason: '「家長會」・臨時會議～需出席（約 2.5 小時）', opts: [2, 4], dutyAgent: '林雅祺', rowDefault: { fee: 2, amt: '260' }, serial: '045'
  },
];
