// 純邏輯模組：金額換算、統計、CSV。不碰 DOM，可在 Node 測試。

export const CURRENCIES = {
  TWD: { symbol: 'NT$', decimals: 0 },
  USD: { symbol: 'US$', decimals: 2 },
};

/**
 * 單筆金額上限（最小單位）：台幣 1000 億元、美金 10 億元。
 * 輸入、算式、CSV 匯入、備份還原都用這個上限，存得進去的就一定還原得回來。
 */
export const MAX_MINOR = 100_000_000_000;

/** 金額是否有效：大於 0 的整數且不超過上限 */
export const isValidMinor = (n) => Number.isSafeInteger(n) && n > 0 && n <= MAX_MINOR;

/** 把使用者輸入的字串轉成「最小單位整數」（TWD=元、USD=分）。無效回傳 null。 */
export function parseAmount(text, currency) {
  const { decimals } = CURRENCIES[currency];
  const s = String(text ?? '').trim().replace(/,/g, '');
  const re = decimals === 0 ? /^\d+$/ : new RegExp(`^\\d+(\\.\\d{0,${decimals}})?$`);
  if (!re.test(s)) return null;
  const [int, frac = ''] = s.split('.');
  const minor = Number(int) * 10 ** decimals + Number((frac + '0'.repeat(decimals)).slice(0, decimals) || 0);
  return isValidMinor(minor) ? minor : null;
}

/** 最小單位 → 顯示用數字字串（含千分位）。 */
export function formatMinor(minor, currency) {
  const { decimals } = CURRENCIES[currency];
  const value = minor / 10 ** decimals;
  return value.toLocaleString('en-US', { minimumFractionDigits: decimals, maximumFractionDigits: decimals });
}

export function formatMoney(minor, currency) {
  const sign = minor < 0 ? '-' : '';
  return sign + CURRENCIES[currency].symbol + formatMinor(Math.abs(minor), currency);
}

/** 最小單位 → 可編輯的純數字字串（無千分位）。 */
export function minorToInput(minor, currency) {
  const { decimals } = CURRENCIES[currency];
  return decimals ? (minor / 10 ** decimals).toFixed(decimals) : String(minor);
}

/** 匯率是否有效：大於 0、小於 1000，而且取到小數 4 位後不是 0 */
export const isValidRate = (rate) => Number.isFinite(rate) && rate > 0 && rate < 1000 && Math.round(rate * 10000) > 0;

/**
 * 換算成新台幣整數（四捨五入，.5 進位）。rate = 1 USD 兌多少 TWD（最多 4 位小數）。
 * 用整數（BigInt）計算：浮點數乘法會把 325.5 算成 325.4999…，少 1 元。
 */
export function toTwd(minor, currency, rate) {
  if (currency === 'TWD') return minor;
  if (!isValidRate(Number(rate))) throw new Error('USD 需要有效匯率');
  const rate4 = BigInt(Math.round(rate * 10000)); // 匯率 × 10000
  const p = BigInt(minor) * rate4; // 單位：台幣 ÷ 1,000,000（美分 ÷ 100、匯率 ÷ 10000）
  const abs = p < 0n ? -p : p;
  const twd = (abs + 500000n) / 1000000n;
  return Number(p < 0n ? -twd : twd);
}

/** 本地日期 YYYY-MM-DD */
export function localDate(d = new Date()) {
  const p = (n) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`;
}

/** 是不是存在的本地日期 YYYY-MM-DD（排除 13 月、2 月 30 日、平年 2 月 29 日等） */
export function isValidLocalDate(s) {
  if (typeof s !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(s)) return false;
  const [y, m, d] = s.split('-').map(Number);
  const dt = new Date(y, m - 1, d);
  return dt.getFullYear() === y && dt.getMonth() === m - 1 && dt.getDate() === d;
}

/** 是不是有效的時間字串（建立時間用） */
export const isValidTimestamp = (s) => typeof s === 'string' && s !== '' && !Number.isNaN(Date.parse(s));

export function monthKey(dateStr) {
  return dateStr.slice(0, 7);
}

export function shiftMonth(key, delta) {
  const [y, m] = key.split('-').map(Number);
  const d = new Date(y, m - 1 + delta, 1);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}`;
}

/**
 * 區間統計（含頭尾兩個月）。
 * 回傳 { income, expense, balance, byCategory, incomeByCategory, items }
 * byCategory（支出）、incomeByCategory（收入）都是 [{categoryId, name, twd}]，依「分類清單順序」排列（顏色跟著分類走，不跟排名走）。
 */
export function periodSummary(transactions, startKey, endKey, categories = []) {
  return summarize(transactions.filter((t) => { const k = monthKey(t.date); return k >= startKey && k <= endKey; }), categories);
}

/** 自訂日期區間的統計：startDate～endDate（YYYY-MM-DD，含頭尾） */
export function dateRangeSummary(transactions, startDate, endDate, categories = []) {
  return summarize(transactions.filter((t) => t.date >= startDate && t.date <= endDate), categories);
}

/** 加總一批紀錄：收入、支出、結餘、各分類金額（依分類清單順序），明細新的在前 */
function summarize(list, categories) {
  const items = [...list].sort((a, b) => (b.date + b.createdAt).localeCompare(a.date + a.createdAt));
  let income = 0;
  let expense = 0;
  const maps = { expense: new Map(), income: new Map() };
  for (const t of items) {
    if (t.type === 'income') income += t.twd;
    else expense += t.twd;
    const map = maps[t.type === 'income' ? 'income' : 'expense'];
    const cur = map.get(t.categoryId) || { categoryId: t.categoryId, name: t.categoryName, twd: 0 };
    cur.twd += t.twd;
    map.set(t.categoryId, cur);
  }
  const order = new Map(categories.map((c, i) => [c.id, i]));
  const sorted = (map) => [...map.values()].sort(
    (a, b) => (order.get(a.categoryId) ?? 1e9) - (order.get(b.categoryId) ?? 1e9),
  );
  return {
    income, expense, balance: income - expense,
    byCategory: sorted(maps.expense), incomeByCategory: sorted(maps.income), items,
  };
}

/** 單月統計（periodSummary 的特例） */
export function monthSummary(transactions, key, categories = []) {
  return periodSummary(transactions, key, key, categories);
}

// ---------- 時間區間 ----------

/** 統計頁可選的區間：值是月數，'all'＝從開始記帳到現在 */
export const RANGE_MODES = { 1: '1個月', 3: '3個月', 6: '6個月', 12: '1年', 36: '3年', all: '全部', custom: '自訂' };

/**
 * 自訂區間的起訖日期：開始晚於結束就對調；日期無效（或還沒選過）就用「本月 1 日～今天」。
 * today：YYYY-MM-DD
 */
export function normalizeDateRange(start, end, today) {
  const s = isValidLocalDate(start) ? start : `${today.slice(0, 7)}-01`;
  const e = isValidLocalDate(end) ? end : today;
  return s <= e ? { start: s, end: e } : { start: e, end: s };
}

/** 自訂區間標題：12月1日–12月20日；不是今年就加年份；跨年兩邊都寫 */
export function dateRangeLabel(start, end, thisYear) {
  const [y1, m1, d1] = start.split('-').map(Number);
  const [y2, m2, d2] = end.split('-').map(Number);
  const fmt = (y, m, d, withYear) => `${withYear ? `${y}年` : ''}${m}月${d}日`;
  if (start === end) return fmt(y1, m1, d1, y1 !== thisYear);
  if (y1 === y2) return `${fmt(y1, m1, d1, y1 !== thisYear)}–${fmt(y2, m2, d2, false)}`;
  return `${fmt(y1, m1, d1, true)}–${fmt(y2, m2, d2, true)}`;
}

/**
 * 算出區間的起訖月份。endKey 是區間最後一個月；'all' 從最早一筆紀錄的月份到 endKey。
 * 回傳 { startKey, endKey, months }
 */
export function periodRange(mode, endKey, transactions = []) {
  if (mode === 'all') {
    const first = transactions.reduce((min, t) => (monthKey(t.date) < min ? monthKey(t.date) : min), endKey);
    const [y1, m1] = first.split('-').map(Number);
    const [y2, m2] = endKey.split('-').map(Number);
    return { startKey: first, endKey, months: (y2 - y1) * 12 + (m2 - m1) + 1 };
  }
  const n = Number(mode) || 1;
  return { startKey: shiftMonth(endKey, -(n - 1)), endKey, months: n };
}

/** 統計頁最遠可以看到哪個月：這個月，或有更晚的紀錄（日期選在未來）就到那個月 */
export function latestMonth(transactions, thisMonth) {
  return transactions.reduce((max, t) => (monthKey(t.date) > max ? monthKey(t.date) : max), thisMonth);
}

/** 區間標題：2026年11月、2026年9月–11月、2025年12月–2026年11月 */
export function periodLabel(startKey, endKey) {
  const [y1, m1] = startKey.split('-').map(Number);
  const [y2, m2] = endKey.split('-').map(Number);
  if (startKey === endKey) return `${y2}年${m2}月`;
  if (y1 === y2) return `${y2}年${m1}月–${m2}月`;
  return `${y1}年${m1}月–${y2}年${m2}月`;
}

// ---------- 左右滑動換月 ----------

/**
 * 單指手勢要換到哪一段期間：1＝下一段（左滑）、-1＝上一段（右滑）、0＝不換。
 * points：從按下到放手依序的 [{ x, y }]。途中只要像在捲動（直移超過 12px 且不小於橫移）就不換，拉回來也一樣。
 */
export function swipeDirection(points) {
  if (points.length < 2) return 0;
  const moves = points.map((p) => ({ dx: p.x - points[0].x, dy: Math.abs(p.y - points[0].y) }));
  if (moves.some(({ dx, dy }) => dy > 12 && dy >= Math.abs(dx))) return 0;
  const { dx, dy } = moves[moves.length - 1];
  if (Math.abs(dx) < 80 || Math.abs(dx) < dy * 2) return 0;
  return dx < 0 ? 1 : -1;
}

// ---------- 計算機 ----------

export const OPS = { '+': '+', '−': '-', '×': '*', '÷': '/' }; // 顯示符號 → 運算

/** 算式裡有沒有運算符號 */
export const hasOperator = (expr) => /[+−×÷]/.test(expr);

/**
 * 計算金額算式（不使用 eval）。支援 + − × ÷、先乘除後加減、小數。
 * 結尾多打的運算符號會忽略（方便邊打邊預覽）。
 * 回傳 { minor, error }：minor 是最小單位整數（TWD 元、USD 分，四捨五入）；結果 ≤ 0 或算式錯誤時 minor 為 null。
 */
export function evalExpression(expr, currency) {
  const { decimals } = CURRENCIES[currency];
  const src = String(expr ?? '').replace(/[+−×÷]+$/, '');
  if (!src) return { minor: null, error: '' };
  const tokens = src.match(/\d+(?:\.\d*)?|[+−×÷]/g);
  if (!tokens || tokens.join('') !== src) return { minor: null, error: '算式有誤' };
  // 數字、符號要交錯出現，且以數字開頭
  for (let i = 0; i < tokens.length; i++) {
    const isNum = /^\d/.test(tokens[i]);
    if (isNum !== (i % 2 === 0)) return { minor: null, error: '算式有誤' };
  }
  // 用 BigInt 分數（分子／分母）精確計算：浮點數會把 0.58×0.75 算成 0.43499…，少 1 分
  const toFraction = (s) => {
    const [int, frac = ''] = s.split('.');
    return { n: BigInt(int + frac), d: 10n ** BigInt(frac.length) };
  };
  // 先乘除
  const terms = [toFraction(tokens[0])];
  const adds = [];
  for (let i = 1; i < tokens.length; i += 2) {
    const op = OPS[tokens[i]];
    const x = toFraction(tokens[i + 1]);
    const last = terms[terms.length - 1];
    if (op === '*') terms[terms.length - 1] = { n: last.n * x.n, d: last.d * x.d };
    else if (op === '/') {
      if (x.n === 0n) return { minor: null, error: '不能除以 0' };
      terms[terms.length - 1] = { n: last.n * x.d, d: last.d * x.n };
    } else {
      adds.push(op);
      terms.push(x);
    }
  }
  // 再加減
  let total = terms[0];
  adds.forEach((op, i) => {
    const x = terms[i + 1];
    const right = x.n * total.d;
    total = { n: total.n * x.d + (op === '+' ? right : -right), d: total.d * x.d };
  });
  const scaled = total.n * 10n ** BigInt(decimals);
  // 四捨五入（.5 進位）；負數和 0 一律不收
  const minor = scaled > 0n ? (scaled * 2n + total.d) / (total.d * 2n) : 0n;
  if (minor <= 0n) return { minor: null, error: '金額要大於 0' };
  if (minor > BigInt(MAX_MINOR)) return { minor: null, error: '金額太大' };
  return { minor: Number(minor), error: '' };
}

/**
 * 計算機按鍵：回傳按下 key 之後的輸入內容，不能按的就原樣回傳。
 * key：0-9、.、del、+−×÷。replace：input 是既有金額，按數字或小數點時重新輸入，不接在後面。
 */
export function applyKey(input, key, currency, replace = false) {
  const { decimals } = CURRENCIES[currency];
  if (key === 'del') return input.slice(0, -1);
  if (Object.hasOwn(OPS, key)) {
    if (!input) return input; // 不能以符號開頭
    const s = /[+−×÷]$/.test(input) ? input.slice(0, -1) + key : input.replace(/\.$/, '') + key; // 連按符號＝換符號
    return s.length > 40 ? input : s;
  }
  const s = replace ? '' : input;
  const seg = s.split(/[+−×÷]/).pop(); // 目前正在打的數字
  if (key === '.') return !decimals || seg.includes('.') ? input : s + (seg ? '.' : '0.');
  const [int, frac] = seg.split('.');
  if (frac !== undefined ? frac.length >= decimals : int.length >= 9) return input;
  return seg === '0' ? s.slice(0, -1) + key : s + key;
}

/** 換成台幣時拿掉小數；算式裡的每個數字都處理 */
export const dropDecimals = (expr) => expr.replace(/\.\d*/g, '');

// ---------- 項目建議 ----------

/**
 * 記帳時的項目建議。
 * - query 空白：這個分類最近用過的 limit 個不同項目（新的在前）
 * - query 有字：同類型（支出／收入）所有項目中包含這些字的，依使用次數、再依最近使用排序；完全相同的不列
 * 回傳 [{ title, categoryId, categoryName, amount, currency, count }]（amount/currency 取最近一次）
 */
export function suggestTitles(transactions, { type, categoryId, query = '', limit } = {}) {
  const q = query.trim().toLowerCase();
  const pool = transactions
    .filter((t) => t.type === type && t.note && t.note.trim())
    .filter((t) => (q ? t.note.toLowerCase().includes(q) && t.note.trim().toLowerCase() !== q : t.categoryId === categoryId))
    .sort((a, b) => (b.date + b.createdAt).localeCompare(a.date + a.createdAt));
  const map = new Map();
  pool.forEach((t, rank) => {
    const key = t.note.trim();
    const cur = map.get(key);
    if (cur) cur.count++;
    else map.set(key, { title: key, categoryId: t.categoryId, categoryName: t.categoryName, amount: t.amount, currency: t.currency, count: 1, rank });
  });
  let list = [...map.values()];
  if (q) list.sort((a, b) => b.count - a.count || a.rank - b.rank);
  list = list.slice(0, limit ?? (q ? 5 : 3));
  return list.map(({ rank, ...rest }) => rest);
}

// ---------- 預算 ----------

export const BUDGET_WARN_RATIO = 0.8; // 用到 80% 提醒「快用完」

/** 預算狀態。limit 沒設（null/0）回傳 null。level：ok / warn（≥80%）/ over（>100%）。 */
export function budgetStatus(spent, limit) {
  if (!(limit > 0)) return null;
  const ratio = spent / limit;
  const level = spent > limit ? 'over' : ratio >= BUDGET_WARN_RATIO ? 'warn' : 'ok';
  return { spent, limit, ratio, remaining: limit - spent, level };
}

/**
 * 這筆支出有沒有讓預算「跨過」門檻？只在跨過的那一刻提醒一次，不重複轟炸。
 * 回傳 'over'、'warn' 或 null。
 */
export function budgetCrossing(before, after, limit) {
  const a = budgetStatus(before, limit);
  const b = budgetStatus(after, limit);
  if (!a || !b || a.level === b.level) return null;
  if (b.level === 'over') return 'over';
  if (b.level === 'warn' && a.level === 'ok') return 'warn';
  return null;
}

/** 某月各分類支出（台幣）與總支出。 */
export function monthSpending(transactions, key) {
  const byCategory = {};
  let total = 0;
  for (const t of transactions) {
    if (t.type !== 'expense' || monthKey(t.date) !== key) continue;
    total += t.twd;
    byCategory[t.categoryId] = (byCategory[t.categoryId] || 0) + t.twd;
  }
  return { total, byCategory };
}

// ---------- 明細篩選 ----------

/** 只留下某分類（支出或收入）的紀錄；categoryId 空白就全部回傳。回傳 { items, total, count }，total 是該分類的台幣合計。 */
export function filterByCategory(items, categoryId) {
  const list = categoryId ? items.filter((t) => t.categoryId === categoryId) : items;
  return { items: list, total: list.reduce((n, t) => n + t.twd, 0), count: list.length };
}

/**
 * 用關鍵字找紀錄：只看項目名稱，沒有項目名稱的舊紀錄才看分類名稱（和明細標題一致）。
 * 部分符合、不分大小寫和全半形；用空白隔開的每個字都要符合。沒有關鍵字就全部回傳。
 */
export function searchTransactions(items, query) {
  const norm = (s) => String(s ?? '').normalize('NFKC').toLowerCase().trim();
  const words = norm(query).split(/\s+/).filter(Boolean);
  if (!words.length) return items;
  return items.filter((t) => {
    const text = norm(t.note) || norm(t.categoryName);
    return words.every((w) => text.includes(w));
  });
}

// ---------- 明細排序 ----------

export const SORT_MODES = {
  newest: '最新在前',
  oldest: '最舊在前',
  amountDesc: '金額高→低',
  amountAsc: '金額低→高',
};

/** 依日期排序時要按天分組；依金額排序時是一整串清單。 */
export const isDateSort = (mode) => mode === 'newest' || mode === 'oldest';

/**
 * 排序明細（不改原陣列）。金額一律用換算後的台幣比較，同金額時新的在前。
 * 未知的 mode 當成 newest。
 */
export function sortItems(items, mode) {
  const byTime = (a, b) => (b.date + b.createdAt).localeCompare(a.date + a.createdAt); // 新→舊
  const cmp = {
    newest: byTime,
    oldest: (a, b) => -byTime(a, b),
    amountDesc: (a, b) => b.twd - a.twd || byTime(a, b),
    amountAsc: (a, b) => a.twd - b.twd || byTime(a, b),
  }[mode] || byTime;
  return [...items].sort(cmp);
}

// ---------- CSV ----------

// 「項目」＝使用者輸入的花費標題（資料欄位名稱是 note）。舊版 CSV 叫「備註」，匯入時兩者都接受。
export const CSV_HEADER = ['日期', '類型', '分類', '幣別', '金額', '匯率', '台幣金額', '項目', 'id', '建立時間'];
const TYPE_LABEL = { expense: '支出', income: '收入' };
const TYPE_FROM_LABEL = { 支出: 'expense', 收入: 'income', expense: 'expense', income: 'income' };

// 以這些字元開頭的儲存格，Excel 會當成公式執行 → 前面加 ' 讓它變成純文字（匯入時再拿掉）
const FORMULA_START = /^[=+\-@\t\r]/;
// 本來就以 ' 接這些字元開頭的文字也要多加一個 '，匯入拿掉一個後才會和原本一樣
const QUOTED_FORMULA = /^'+[=+\-@\t\r]/;

function csvCell(v) {
  let s = String(v ?? '');
  if (FORMULA_START.test(s) || QUOTED_FORMULA.test(s)) s = `'${s}`;
  return /[",\r\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
}

/** 匯出 CSV（含 BOM，Excel 開啟中文不亂碼）。 */
export function toCsv(transactions) {
  const rows = [...transactions]
    .sort((a, b) => (a.date + a.createdAt).localeCompare(b.date + b.createdAt))
    .map((t) => [
      t.date,
      TYPE_LABEL[t.type],
      t.categoryName,
      t.currency,
      minorToInput(t.amount, t.currency),
      t.currency === 'USD' ? t.rate : '',
      t.twd,
      t.note || '',
      t.id,
      t.createdAt,
    ]);
  return '﻿' + [CSV_HEADER, ...rows].map((r) => r.map(csvCell).join(',')).join('\r\n') + '\r\n';
}

/** 解析 CSV 文字成二維陣列（支援引號、逗號、換行）。 */
export function parseCsv(text) {
  const s = text.replace(/^﻿/, '');
  const rows = [];
  let row = [];
  let cell = '';
  let q = false;
  for (let i = 0; i < s.length; i++) {
    const c = s[i];
    if (q) {
      if (c === '"') {
        if (s[i + 1] === '"') { cell += '"'; i++; } else q = false;
      } else cell += c;
    } else if (c === '"') q = true;
    else if (c === ',') { row.push(cell); cell = ''; }
    else if (c === '\n' || c === '\r') {
      if (c === '\r' && s[i + 1] === '\n') i++;
      row.push(cell); rows.push(row); row = []; cell = '';
    } else cell += c;
  }
  if (cell !== '' || row.length) { row.push(cell); rows.push(row); }
  return rows.filter((r) => r.some((x) => x.trim() !== ''));
}

/**
 * CSV → 交易紀錄。回傳 { records, errors }。
 * 每筆 record 只有 categoryName，categoryId 由呼叫端依名稱對應。
 */
export function fromCsv(text) {
  const rows = parseCsv(text);
  const errors = [];
  if (!rows.length) return { records: [], errors: ['檔案是空的'] };
  const header = rows[0].map((h) => h.trim());
  const idx = Object.fromEntries(CSV_HEADER.map((h) => [h, header.indexOf(h)]));
  if (idx['項目'] < 0) idx['項目'] = header.indexOf('備註');
  for (const need of ['日期', '類型', '分類', '幣別', '金額']) {
    if (idx[need] < 0) return { records: [], errors: [`缺少欄位「${need}」，請用本 App 匯出的檔案`] };
  }
  const get = (r, k) => {
    const v = idx[k] >= 0 ? (r[idx[k]] ?? '') : '';
    // 匯出時為了防止 Excel 公式加上的 '，讀回來時拿掉
    return (QUOTED_FORMULA.test(v) ? v.slice(1) : v).trim();
  };
  const records = [];
  rows.slice(1).forEach((r, i) => {
    const line = i + 2;
    // Excel 存檔會把 2026-11-01 改寫成 2026/11/1，先轉回來再檢查
    const date = get(r, '日期').replace(/^(\d{4})\/(\d{1,2})\/(\d{1,2})$/, (_, y, m, d) => `${y}-${m.padStart(2, '0')}-${d.padStart(2, '0')}`);
    const label = get(r, '類型');
    const type = Object.hasOwn(TYPE_FROM_LABEL, label) ? TYPE_FROM_LABEL[label] : null;
    const currency = get(r, '幣別').toUpperCase();
    if (!isValidLocalDate(date)) return errors.push(`第 ${line} 列：日期格式錯誤或不存在`);
    if (!type) return errors.push(`第 ${line} 列：類型要是「支出」或「收入」`);
    if (!Object.hasOwn(CURRENCIES, currency)) return errors.push(`第 ${line} 列：幣別只支援 TWD、USD`);
    const amount = parseAmount(get(r, '金額'), currency);
    if (amount == null) return errors.push(`第 ${line} 列：金額無效`);
    let rate = null;
    if (currency === 'USD') {
      rate = Number(get(r, '匯率'));
      if (!(rate > 0)) return errors.push(`第 ${line} 列：美金需要匯率`);
      if (!isValidRate(rate)) return errors.push(`第 ${line} 列：匯率超出範圍`);
    }
    records.push({
      id: get(r, 'id') || null,
      type,
      categoryName: get(r, '分類') || '其他',
      currency,
      amount,
      rate,
      twd: toTwd(amount, currency, rate),
      date,
      note: get(r, '項目'),
      createdAt: isValidTimestamp(get(r, '建立時間')) ? get(r, '建立時間') : `${date}T00:00:00.000Z`,
    });
  });
  return { records, errors };
}

/**
 * 一筆新紀錄缺什麼？全部齊了回傳 null，否則回傳要顯示在儲存鈕上的提示。
 * 依序檢查：金額 → 項目（必填）→ 分類 → 美金匯率。
 */
export function draftProblem({ amount, title, categoryId, currency, rate }) {
  if (amount == null) return '儲存';
  if (!String(title ?? '').trim()) return '請先輸入項目';
  if (!categoryId) return '請先選分類';
  if (currency === 'USD' && !(rate > 0)) return '請先設定匯率';
  return null;
}

/** 備份提醒：距離「上次備份／上次略過／開始使用」超過 days 天，且有資料。 */
export function needsBackupReminder({ txCount, lastBackupAt, lastDismissAt, firstUseAt }, now = Date.now(), days = 30) {
  if (!txCount) return false;
  const ref = Math.max(lastBackupAt || 0, lastDismissAt || 0, firstUseAt || 0);
  return now - ref > days * 86400000;
}

/** 記帳頁分類收合時最多佔 3 排 × 4 欄 = 12 格 */
export const CAT_COLLAPSED_SLOTS = 12;

/**
 * 記帳頁要顯示哪些分類。
 * 超過 12 個時，收合狀態顯示前 11 個＋「更多」鈕；選中的分類若在收合區，換到第 11 格。
 * @returns {{ list: object[], hasMore: boolean, hidden: number }}
 */
export function visibleCategories(cats, selectedId, expanded, slots = CAT_COLLAPSED_SLOTS) {
  if (cats.length <= slots) return { list: cats, hasMore: false, hidden: 0 };
  const hidden = cats.length - (slots - 1);
  if (expanded) return { list: cats, hasMore: true, hidden };
  const list = cats.slice(0, slots - 1);
  if (!list.some((c) => c.id === selectedId)) {
    const sel = cats.find((c) => c.id === selectedId);
    if (sel) list[slots - 2] = sel;
  }
  return { list, hasMore: true, hidden };
}
