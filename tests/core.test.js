import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  parseAmount, formatMoney, toTwd, monthSummary, shiftMonth,
  toCsv, fromCsv, parseCsv, needsBackupReminder, latestMonth, periodRange,
  evalExpression, isValidRate, searchTransactions, periodSummary,
} from '../js/core.js';

test('evalExpression：用分數精確計算，剛好 .5 分要進位', () => {
  assert.equal(evalExpression('0.58×0.75', 'USD').minor, 44);
  assert.equal(evalExpression('2.01÷2', 'USD').minor, 101);
  assert.equal(evalExpression('1÷3×3', 'TWD').minor, 1);
  assert.equal(evalExpression('10÷4+', 'TWD').minor, 3);
  assert.equal(evalExpression('5÷0', 'TWD').error, '不能除以 0');
  assert.equal(evalExpression('5−5', 'TWD').error, '金額要大於 0');
  assert.equal(evalExpression('1−2', 'USD').error, '金額要大於 0');
  assert.equal(evalExpression('0.001', 'USD').error, '金額要大於 0');
  assert.equal(evalExpression(`${MAX_MINOR}`, 'TWD').minor, MAX_MINOR);
  assert.equal(evalExpression('999999999×999999999', 'TWD').error, '金額太大');
  assert.equal(evalExpression('1××2', 'TWD').error, '算式有誤');
});

test('匯率範圍：大於 0、小於 1000、小數 4 位後不能是 0', () => {
  for (const ok of [0.0001, 32.5, 999.9999]) assert.ok(isValidRate(ok), String(ok));
  for (const bad of [0, -1, 0.00001, 1000, 1e305, Infinity, NaN, '32', null]) assert.ok(!isValidRate(bad), String(bad));
  assert.throws(() => toTwd(100, 'USD', 1e305), /有效匯率/);
  assert.throws(() => toTwd(100, 'USD', 0.00001), /有效匯率/);
  const { records, errors } = fromCsv('日期,類型,分類,幣別,金額,匯率\n2026-11-01,支出,餐飲,USD,1,1e305\n2026-11-01,支出,餐飲,USD,1,0.00001\n2026-11-01,支出,餐飲,USD,1,32.5\n');
  assert.equal(records.length, 1);
  assert.equal(errors.length, 2);
});

test('fromCsv：類型、幣別不接受原型上的名稱', () => {
  const { records, errors } = fromCsv('日期,類型,分類,幣別,金額\n2026-11-01,constructor,餐飲,TWD,1\n2026-11-01,支出,餐飲,constructor,1\n');
  assert.equal(records.length, 0);
  assert.equal(errors.length, 2);
});

test("CSV 往返：本來就以 '= 開頭的項目不會少掉引號；舊版檔案照舊讀回", () => {
  const notes = ['=1+1', "'=1+1", "''+2", "'一般", '-5'];
  const txs = notes.map((note, i) => ({ id: `i${i}`, type: 'expense', categoryName: '餐飲', currency: 'TWD', amount: 1, twd: 1, date: '2026-11-01', note, createdAt: `2026-11-01T00:00:0${i}.000Z` }));
  assert.deepEqual(fromCsv(toCsv(txs)).records.map((r) => r.note), notes);
  // 舊版匯出：公式前面一個 '
  assert.equal(fromCsv("日期,類型,分類,幣別,金額,項目\n2026-11-01,支出,餐飲,TWD,1,'=1+1\n").records[0].note, '=1+1');
});

test('parseAmount：台幣只收整數', () => {
  assert.equal(parseAmount('120', 'TWD'), 120);
  assert.equal(parseAmount('1,200', 'TWD'), 1200);
  assert.equal(parseAmount('12.5', 'TWD'), null);
  assert.equal(parseAmount('0', 'TWD'), null);
  assert.equal(parseAmount('abc', 'TWD'), null);
});

test('parseAmount：美金到小數 2 位，存成分', () => {
  assert.equal(parseAmount('12.5', 'USD'), 1250);
  assert.equal(parseAmount('12.05', 'USD'), 1205);
  assert.equal(parseAmount('12', 'USD'), 1200);
  assert.equal(parseAmount('12.', 'USD'), 1200);
  assert.equal(parseAmount('12.345', 'USD'), null);
});

test('formatMoney', () => {
  assert.equal(formatMoney(1234567, 'TWD'), 'NT$1,234,567');
  assert.equal(formatMoney(1250, 'USD'), 'US$12.50');
  assert.equal(formatMoney(-300, 'TWD'), '-NT$300');
});

test('toTwd：美金依匯率四捨五入成台幣整數', () => {
  assert.equal(toTwd(500, 'TWD'), 500);
  assert.equal(toTwd(1250, 'USD', 32.847), 411); // 12.50 * 32.847 = 410.5875
  assert.equal(toTwd(100, 'USD', 32.5), 33); // 32.5 → 33
  assert.throws(() => toTwd(100, 'USD', 0));
});

test('shiftMonth 跨年', () => {
  assert.equal(shiftMonth('2026-01', -1), '2025-12');
  assert.equal(shiftMonth('2026-12', 1), '2027-01');
});

const cats = [
  { id: 'food', name: '餐飲' },
  { id: 'traffic', name: '交通' },
];
const txs = [
  { id: '1', type: 'expense', categoryId: 'traffic', categoryName: '交通', currency: 'TWD', amount: 50, twd: 50, date: '2026-11-02', createdAt: 'a' },
  { id: '2', type: 'expense', categoryId: 'food', categoryName: '餐飲', currency: 'TWD', amount: 120, twd: 120, date: '2026-11-03', createdAt: 'b' },
  { id: '3', type: 'income', categoryId: 'inv', categoryName: '投資', currency: 'USD', amount: 1250, rate: 32.847, twd: 411, date: '2026-11-05', createdAt: 'c' },
  { id: '4', type: 'expense', categoryId: 'food', categoryName: '餐飲', currency: 'TWD', amount: 80, twd: 80, date: '2026-10-31', createdAt: 'd' },
];

test('monthSummary：合計、結餘、分類依清單順序', () => {
  const s = monthSummary(txs, '2026-11', cats);
  assert.equal(s.income, 411);
  assert.equal(s.expense, 170);
  assert.equal(s.balance, 241);
  assert.deepEqual(s.byCategory.map((c) => [c.categoryId, c.twd]), [['food', 120], ['traffic', 50]]);
  assert.deepEqual(s.items.map((t) => t.id), ['3', '2', '1']);
});

test('CSV 匯出再匯入，資料一致', () => {
  const tricky = { ...txs[0], id: '9', note: '含,逗號 "引號"\n換行' };
  const csv = toCsv([...txs, tricky]);
  assert.ok(csv.startsWith('﻿日期,'));
  const { records, errors } = fromCsv(csv);
  assert.deepEqual(errors, []);
  assert.equal(records.length, 5);
  const r9 = records.find((r) => r.id === '9');
  assert.equal(r9.note, '含,逗號 "引號"\n換行');
  const r3 = records.find((r) => r.id === '3');
  assert.equal(r3.amount, 1250);
  assert.equal(r3.rate, 32.847);
  assert.equal(r3.twd, 411);
  assert.equal(r3.type, 'income');
});

test('fromCsv：錯誤列會回報、正確列照收', () => {
  const csv = '日期,類型,分類,幣別,金額,匯率\n2026-11-01,支出,餐飲,TWD,100,\n2026-13,支出,餐飲,TWD,100,\n2026-11-02,收入,投資,USD,10,\n';
  const { records, errors } = fromCsv(csv);
  assert.equal(records.length, 1);
  assert.equal(errors.length, 2);
});

test('parseCsv 處理 CRLF', () => {
  assert.deepEqual(parseCsv('a,b\r\n1,2\r\n'), [['a', 'b'], ['1', '2']]);
});

test('needsBackupReminder', () => {
  const day = 86400000;
  const now = 100 * day;
  assert.equal(needsBackupReminder({ txCount: 0, firstUseAt: 0 }, now), false);
  assert.equal(needsBackupReminder({ txCount: 5, firstUseAt: 80 * day }, now), false);
  assert.equal(needsBackupReminder({ txCount: 5, firstUseAt: 60 * day }, now), true);
  assert.equal(needsBackupReminder({ txCount: 5, firstUseAt: 1, lastBackupAt: 75 * day }, now), false);
  assert.equal(needsBackupReminder({ txCount: 5, firstUseAt: 1, lastDismissAt: 90 * day }, now), false);
});

test('fromCsv：舊版「備註」欄位也能匯入成項目', () => {
  const { records } = fromCsv('日期,類型,分類,幣別,金額,匯率,備註\n2026-11-01,支出,餐飲,TWD,100,,午餐便當\n');
  assert.equal(records[0].note, '午餐便當');
});

test('toCsv：欄位名稱是「項目」', () => {
  assert.ok(toCsv([]).startsWith('﻿日期,類型,分類,幣別,金額,匯率,台幣金額,項目,'));
});

test('draftProblem：項目必填，依序提示缺什麼', async () => {
  const { draftProblem } = await import('../js/core.js');
  const ok = { amount: 100, title: '午餐', categoryId: 'c', currency: 'TWD', rate: null };
  assert.equal(draftProblem(ok), null);
  assert.equal(draftProblem({ ...ok, amount: null }), '儲存'); // 還沒輸入金額：按鈕維持「儲存」但不能按
  assert.equal(draftProblem({ ...ok, title: '' }), '請先輸入項目');
  assert.equal(draftProblem({ ...ok, title: '   ' }), '請先輸入項目');
  assert.equal(draftProblem({ ...ok, categoryId: undefined }), '請先選分類');
  assert.equal(draftProblem({ ...ok, currency: 'USD', rate: null }), '請先設定匯率');
  assert.equal(draftProblem({ ...ok, currency: 'USD', rate: 32.8 }), null);
});

test('sortItems：四種排序，不改原陣列', async () => {
  const { sortItems, isDateSort } = await import('../js/core.js');
  const items = [
    { id: 'a', date: '2026-11-01', createdAt: '1', twd: 300 },
    { id: 'b', date: '2026-11-03', createdAt: '2', twd: 50 },
    { id: 'c', date: '2026-11-02', createdAt: '3', twd: 300 },
    { id: 'd', date: '2026-11-03', createdAt: '4', twd: 1200 },
  ];
  const ids = (mode) => sortItems(items, mode).map((t) => t.id).join('');
  assert.equal(ids('newest'), 'dbca');
  assert.equal(ids('oldest'), 'acbd');
  assert.equal(ids('amountDesc'), 'dcab'); // 同為 300：較新的 c 在前
  assert.equal(ids('amountAsc'), 'bcad');
  assert.equal(ids('???'), 'dbca');
  assert.equal(items.map((t) => t.id).join(''), 'abcd');
  assert.equal(isDateSort('oldest'), true);
  assert.equal(isDateSort('amountAsc'), false);
});

test('budgetStatus：沒設預算回 null；80% 以上 warn；超過 100% 才算 over', async () => {
  const { budgetStatus } = await import('../js/core.js');
  assert.equal(budgetStatus(500, null), null);
  assert.equal(budgetStatus(500, 0), null);
  assert.equal(budgetStatus(7999, 10000).level, 'ok');
  assert.equal(budgetStatus(8000, 10000).level, 'warn');
  assert.equal(budgetStatus(10000, 10000).level, 'warn'); // 剛好用完還不算超支
  const s = budgetStatus(10001, 10000);
  assert.equal(s.level, 'over');
  assert.equal(s.remaining, -1);
});

test('budgetCrossing：只在跨過門檻那一筆提醒', async () => {
  const { budgetCrossing } = await import('../js/core.js');
  assert.equal(budgetCrossing(7000, 7500, 10000), null); // 還沒到 80%
  assert.equal(budgetCrossing(7500, 8200, 10000), 'warn'); // 跨過 80%
  assert.equal(budgetCrossing(8200, 9000, 10000), null); // 已經提醒過
  assert.equal(budgetCrossing(9000, 10500, 10000), 'over'); // 跨過 100%
  assert.equal(budgetCrossing(7000, 12000, 10000), 'over'); // 一次跨兩級只提醒超支
  assert.equal(budgetCrossing(10500, 11000, 10000), null); // 已超支過
  assert.equal(budgetCrossing(0, 50000, null), null); // 沒設預算
});

test('monthSpending：只算該月支出', async () => {
  const { monthSpending } = await import('../js/core.js');
  const r = monthSpending(txs, '2026-11');
  assert.equal(r.total, 170);
  assert.deepEqual(r.byCategory, { traffic: 50, food: 120 });
});

test('periodSummary：含頭尾月份；monthSummary 結果不變', async () => {
  const { periodSummary } = await import('../js/core.js');
  const p = periodSummary(txs, '2026-10', '2026-11', cats);
  assert.equal(p.expense, 250);
  assert.equal(p.income, 411);
  assert.equal(p.items.length, 4);
  assert.equal(periodSummary(txs, '2026-11', '2026-11', cats).expense, monthSummary(txs, '2026-11', cats).expense);
  // 收入分類合計＝收入總額，支出分類合計＝支出總額
  assert.equal(p.incomeByCategory.reduce((n, c) => n + c.twd, 0), p.income);
  assert.equal(p.byCategory.reduce((n, c) => n + c.twd, 0), p.expense);
  assert.ok(p.incomeByCategory.length > 0);
});

test('periodRange／periodLabel：各區間的起訖與標題', async () => {
  const { periodRange, periodLabel } = await import('../js/core.js');
  assert.deepEqual(periodRange('1', '2026-11'), { startKey: '2026-11', endKey: '2026-11', months: 1 });
  assert.deepEqual(periodRange('3', '2026-11'), { startKey: '2026-09', endKey: '2026-11', months: 3 });
  assert.deepEqual(periodRange('12', '2026-11'), { startKey: '2025-12', endKey: '2026-11', months: 12 });
  assert.deepEqual(periodRange('36', '2026-11').startKey, '2023-12');
  assert.deepEqual(periodRange('all', '2026-11', txs), { startKey: '2026-10', endKey: '2026-11', months: 2 });
  assert.deepEqual(periodRange('all', '2026-11', []), { startKey: '2026-11', endKey: '2026-11', months: 1 });
  assert.equal(periodLabel('2026-11', '2026-11'), '2026年11月');
  assert.equal(periodLabel('2026-09', '2026-11'), '2026年9月–11月');
  assert.equal(periodLabel('2025-12', '2026-11'), '2025年12月–2026年11月');
});

test('evalExpression：加減乘除、先乘除後加減、四捨五入', async () => {
  const { evalExpression } = await import('../js/core.js');
  const v = (e, c = 'TWD') => evalExpression(e, c).minor;
  assert.equal(v('120'), 120);
  assert.equal(v('120+35'), 155);
  assert.equal(v('500−120'), 380);
  assert.equal(v('65×3'), 195);
  assert.equal(v('1000÷3'), 333);
  assert.equal(v('100+20×3'), 160); // 先乘除
  assert.equal(v('100−20÷4'), 95);
  assert.equal(v('120+'), 120); // 結尾符號忽略
  assert.equal(v('12.5+0.25', 'USD'), 1275);
  assert.equal(v('0.1+0.2', 'USD'), 30); // 浮點誤差
  assert.equal(v('10÷3', 'USD'), 333);
  assert.equal(evalExpression('5÷0', 'TWD').error, '不能除以 0');
  assert.equal(evalExpression('50−80', 'TWD').minor, null);
  assert.equal(evalExpression('50−80', 'TWD').error, '金額要大於 0');
  assert.equal(evalExpression('', 'TWD').minor, null);
  assert.equal(evalExpression('+5', 'TWD').error, '算式有誤');
  assert.equal(evalExpression('5++5', 'TWD').error, '算式有誤');
});

test('suggestTitles：分類最近 3 個；打字時找相似、依次數排序', async () => {
  const { suggestTitles } = await import('../js/core.js');
  let n = 0;
  const mk = (note, categoryId, amount, date) => ({ id: String(++n), type: 'expense', note, categoryId, categoryName: categoryId, amount, currency: 'TWD', twd: amount, date, createdAt: String(n).padStart(3, '0') });
  const list = [
    mk('星巴克拿鐵', 'food', 65, '2026-11-01'),
    mk('午餐便當', 'food', 95, '2026-11-02'),
    mk('星巴克拿鐵', 'food', 70, '2026-11-03'),
    mk('牛肉麵', 'food', 180, '2026-11-04'),
    mk('拿鐵外帶', 'food', 55, '2026-11-05'),
    mk('高鐵', 'traffic', 1280, '2026-11-06'),
    mk('', 'food', 10, '2026-11-07'),
  ];
  const recent = suggestTitles(list, { type: 'expense', categoryId: 'food' });
  assert.deepEqual(recent.map((s) => s.title), ['拿鐵外帶', '牛肉麵', '星巴克拿鐵']);
  assert.equal(recent[2].amount, 70); // 取最近一次的金額
  const typed = suggestTitles(list, { type: 'expense', categoryId: 'traffic', query: '拿鐵' });
  assert.deepEqual(typed.map((s) => [s.title, s.count]), [['星巴克拿鐵', 2], ['拿鐵外帶', 1]]); // 跨分類、次數多的在前
  assert.equal(typed[0].categoryId, 'food');
  assert.deepEqual(suggestTitles(list, { type: 'expense', query: '星巴克拿鐵' }), []); // 完全相同不列
  assert.deepEqual(suggestTitles(list, { type: 'income', categoryId: 'food' }), []);
});

test('filterByCategory：只留該分類（支出或收入）；沒指定就全部', async () => {
  const { filterByCategory } = await import('../js/core.js');
  const all = monthSummary(txs, '2026-11', cats).items;
  const food = filterByCategory(all, 'food');
  assert.deepEqual(food.items.map((t) => t.id), ['2']);
  assert.deepEqual([food.count, food.total], [1, 120]);
  const inv = filterByCategory(all, 'inv'); // 收入分類也能篩選
  assert.ok(inv.items.every((t) => t.type === 'income' && t.categoryId === 'inv'));
  assert.equal(inv.total, inv.items.reduce((n, t) => n + t.twd, 0));
  assert.equal(filterByCategory(all, null).count, all.length);
});

test('toCsv：= + - @ 開頭的文字加上 \' 防止 Excel 當公式；匯入時還原', () => {
  const notes = ['=HYPERLINK("https://evil","點我")', '+1', '-5 折扣', '@SUM(A1)', '正常'];
  const txs2 = notes.map((note, i) => ({ ...txs[0], id: `f${i}`, note }));
  const csv = toCsv(txs2);
  const cells = parseCsv(csv).slice(1).map((r) => r[7]);
  assert.deepEqual(cells, [`'${notes[0]}`, "'+1", "'-5 折扣", "'@SUM(A1)", '正常']);
  assert.deepEqual(fromCsv(csv).records.map((r) => r.note), notes);
});

test('latestMonth：有未來日期的紀錄時，統計頁可以看到那個月', () => {
  const list = [{ date: '2026-11-03' }, { date: '2027-01-05' }];
  assert.equal(latestMonth(list, '2026-12'), '2027-01');
  assert.equal(latestMonth([{ date: '2026-11-03' }], '2026-12'), '2026-12');
  const r = periodRange('all', latestMonth(list, '2026-12'), list);
  assert.deepEqual([r.startKey, r.endKey, r.months], ['2026-11', '2027-01', 3]);
});

import { visibleCategories, CAT_COLLAPSED_SLOTS } from '../js/core.js';

const mkCats = (n) => Array.from({ length: n }, (_, i) => ({ id: `c${i}` }));

test('visibleCategories：12 個以內全部顯示，不需要「更多」', () => {
  const r = visibleCategories(mkCats(12), 'c0', false);
  assert.equal(r.list.length, 12);
  assert.equal(r.hasMore, false);
  assert.equal(CAT_COLLAPSED_SLOTS, 12);
});

test('visibleCategories：超過 3 排時收合成 11 個＋「更多」鈕', () => {
  const r = visibleCategories(mkCats(15), 'c0', false);
  assert.deepEqual(r.list.map((c) => c.id), mkCats(11).map((c) => c.id));
  assert.equal(r.hasMore, true);
  assert.equal(r.hidden, 4);
});

test('visibleCategories：選中的分類在收合區時，換到第 11 格讓它看得到', () => {
  const r = visibleCategories(mkCats(15), 'c13', false);
  assert.equal(r.list.length, 11);
  assert.equal(r.list[10].id, 'c13');
  assert.ok(!r.list.some((c) => c.id === 'c10'));
});

test('visibleCategories：展開時全部顯示', () => {
  const r = visibleCategories(mkCats(15), 'c0', true);
  assert.equal(r.list.length, 15);
  assert.equal(r.hasMore, true);
});

// ---------- code review 修正（v21） ----------
import { toTwd as toTwd2, parseAmount as parseAmount2, evalExpression as evalExpression2, MAX_MINOR, isValidLocalDate, fromCsv as fromCsv2 } from '../js/core.js';

test('toTwd：剛好 .5 要進位（不能被浮點誤差算成 .4999）', () => {
  assert.equal(toTwd2(1000, 'USD', 32.55), 326);
  assert.equal(toTwd2(3000, 'USD', 32.55), 977);
  assert.equal(toTwd2(1, 'USD', 30), 0);
  assert.equal(toTwd2(5, 'USD', 30), 2); // 1.5 → 2
  assert.equal(toTwd2(500, 'TWD'), 500);
  // 極大金額仍精確：1e11 分 × 32.5512 = 32,551,200,000 元
  assert.equal(toTwd2(MAX_MINOR, 'USD', 32.5512), 32551200000);
});

test('parseAmount：0、負數、超過上限都回傳 null', () => {
  assert.equal(parseAmount2('0', 'TWD'), null);
  assert.equal(parseAmount2('-5', 'TWD'), null);
  assert.equal(parseAmount2('-5.00', 'USD'), null);
  assert.equal(parseAmount2(String(MAX_MINOR), 'TWD'), MAX_MINOR);
  assert.equal(parseAmount2(String(MAX_MINOR + 1), 'TWD'), null);
  assert.equal(parseAmount2('99999999999999999999', 'TWD'), null);
});

test('evalExpression：結果超過上限顯示「金額太大」', () => {
  assert.deepEqual(evalExpression2('999999999×999999999', 'TWD'), { minor: null, error: '金額太大' });
  assert.equal(evalExpression2('0', 'TWD').minor, null);
  assert.equal(evalExpression2('5−10', 'TWD').minor, null);
});

test('isValidLocalDate：不存在的日期（13 月、2/30、平年 2/29）不算', () => {
  assert.equal(isValidLocalDate('2024-02-29'), true);
  assert.equal(isValidLocalDate('2025-02-29'), false);
  assert.equal(isValidLocalDate('2025-02-30'), false);
  assert.equal(isValidLocalDate('2025-13-01'), false);
  assert.equal(isValidLocalDate('2025-12-31'), true);
  assert.equal(isValidLocalDate('2025-1-01'), false);
  assert.equal(isValidLocalDate(null), false);
});

test('fromCsv：拒絕不存在的日期；建立時間無效時用日期代替', () => {
  const head = '日期,類型,分類,幣別,金額,匯率,台幣金額,項目,id,建立時間';
  const { records, errors } = fromCsv2(`${head}\n2025-13-01,支出,餐飲,TWD,100,,100,a,,\n2025-02-30,支出,餐飲,TWD,100,,100,b,,\n2025-03-01,支出,餐飲,TWD,100,,100,c,,亂打`);
  assert.equal(errors.length, 2);
  assert.equal(records.length, 1);
  assert.equal(records[0].createdAt, '2025-03-01T00:00:00.000Z');
});

// ---------- 自訂日期區間（v22） ----------
import { dateRangeSummary, normalizeDateRange, dateRangeLabel, periodSummary as periodSummary2, RANGE_MODES as RANGE_MODES2 } from '../js/core.js';

test('dateRangeSummary：只算起訖日期之間（含頭尾），和 periodSummary 的整月結果一致', () => {
  const tx = [
    { id: 'a', type: 'expense', categoryId: 'f', categoryName: '餐飲', twd: 100, date: '2026-11-30', createdAt: '1' },
    { id: 'b', type: 'expense', categoryId: 'f', categoryName: '餐飲', twd: 200, date: '2026-12-01', createdAt: '2' },
    { id: 'c', type: 'income', categoryId: 's', categoryName: '薪資', twd: 900, date: '2026-12-15', createdAt: '3' },
    { id: 'd', type: 'expense', categoryId: 'f', categoryName: '餐飲', twd: 400, date: '2026-12-16', createdAt: '4' },
  ];
  const r = dateRangeSummary(tx, '2026-12-01', '2026-12-15');
  assert.deepEqual(r.items.map((t) => t.id), ['c', 'b']);
  assert.equal(r.expense, 200);
  assert.equal(r.income, 900);
  assert.equal(r.balance, 700);
  assert.equal(dateRangeSummary(tx, '2026-12-01', '2026-12-31').expense, periodSummary2(tx, '2026-12', '2026-12').expense);
});

test('normalizeDateRange：開始晚於結束就對調；無效日期用預設（本月 1 日到今天）', () => {
  assert.deepEqual(normalizeDateRange('2026-12-20', '2026-12-01', '2026-12-20'), { start: '2026-12-01', end: '2026-12-20' });
  assert.deepEqual(normalizeDateRange('2026-12-05', '2026-12-05', '2026-12-20'), { start: '2026-12-05', end: '2026-12-05' });
  assert.deepEqual(normalizeDateRange(undefined, '2026-02-30', '2026-12-20'), { start: '2026-12-01', end: '2026-12-20' });
});

test('dateRangeLabel：今年不寫年份；跨年兩邊都寫', () => {
  assert.equal(dateRangeLabel('2026-12-01', '2026-12-20', 2026), '12月1日–12月20日');
  assert.equal(dateRangeLabel('2026-12-05', '2026-12-05', 2026), '12月5日');
  assert.equal(dateRangeLabel('2025-03-01', '2025-03-31', 2026), '2025年3月1日–3月31日');
  assert.equal(dateRangeLabel('2025-12-25', '2026-01-05', 2026), '2025年12月25日–2026年1月5日');
});

test('RANGE_MODES 有「自訂」', () => {
  assert.equal(RANGE_MODES2.custom, '自訂');
});

// ---------- Excel 存檔後的日期（v25） ----------
test('fromCsv：Excel 存檔後的 2026/11/1 日期也能匯入', () => {
  const read = (date) => fromCsv(`日期,類型,分類,幣別,金額,項目\n${date},支出,餐飲,TWD,100,午餐\n`);
  for (const [input, expected] of [
    ['2026-11-01', '2026-11-01'], // 原本的格式不變
    ['2026/11/1', '2026-11-01'],
    ['2026/1/5', '2026-01-05'],
    ['2026/11/05', '2026-11-05'],
    ['2024/2/29', '2024-02-29'], // 閏年
  ]) {
    const { records, errors } = read(input);
    assert.deepEqual(errors, [], input);
    assert.equal(records[0].date, expected);
    assert.equal(records[0].createdAt, `${expected}T00:00:00.000Z`);
  }
  for (const bad of ['2026/2/29', '2026/13/1', '2026/11/0', '11/1/2026', '26/11/1', '2026/11-1', '2026-11-1', '2026/11/1 08:00']) {
    const { records, errors } = read(bad);
    assert.equal(records.length, 0, bad);
    assert.deepEqual(errors, ['第 2 列：日期格式錯誤或不存在'], bad);
  }
});

// ---------- 左右滑動換月（v26） ----------
import { swipeDirection } from '../js/core.js';

/** 由 [x, y] 座標組成手勢，起點固定在 (200, 400) */
const swipe = (...path) => swipeDirection([[0, 0], ...path].map(([x, y]) => ({ x: 200 + x, y: 400 + y })));

test('swipeDirection：左滑到下一段（1）、右滑到上一段（-1）', () => {
  assert.equal(swipe([-60, 2], [-150, 5]), 1);
  assert.equal(swipe([60, 2], [150, 5]), -1);
});

test('swipeDirection：捲動明細不換月', () => {
  assert.equal(swipe([20, -100], [80, -400]), 0, '斜向上捲');
  assert.equal(swipe([-20, 100], [-80, 400]), 0, '斜向下捲');
  assert.equal(swipe([10, -200], [110, -330]), 0, '拇指弧線');
  assert.equal(swipe([10, -60], [200, -70]), 0, '先捲動再橫移，放手時橫移已超過 2 倍');
  assert.equal(swipe([40, 200], [100, 5]), 0, '往下再拉回');
  assert.equal(swipe([-40, -200], [-100, -5]), 0, '往上再拉回');
});

test('swipeDirection：橫移剛好 80px 才算', () => {
  assert.equal(swipe([80, 0]), -1);
  assert.equal(swipe([-80, 0]), 1);
  assert.equal(swipe([79, 0]), 0);
  assert.equal(swipe([-79, 0]), 0);
});

test('swipeDirection：橫移至少是直移的 2 倍', () => {
  assert.equal(swipe([100, 50]), -1);
  assert.equal(swipe([-100, -50]), 1);
  assert.equal(swipe([100, 51]), 0);
  assert.equal(swipe([-100, -51]), 0);
});

test('swipeDirection：直移超過 12px 且不小於橫移才視為捲動', () => {
  assert.equal(swipe([0, 12], [150, 12]), -1, '剛好 12px 是手抖');
  assert.equal(swipe([13, 13], [150, 13]), 0, '13px 且等於橫移');
  assert.equal(swipe([14, 13], [150, 13]), -1, '橫移較大');
});

test('swipeDirection：只有一個點或沒有點', () => {
  assert.equal(swipe(), 0);
  assert.equal(swipeDirection([]), 0);
});

// ---------- 計算機按鍵（記帳頁和修改紀錄共用） ----------

const { applyKey, dropDecimals, minorToInput: toInput } = await import('../js/core.js');
/** 從空白開始依序按鍵 */
const press = (keys, currency = 'TWD', start = '') => keys.reduce((s, k) => applyKey(s, k, currency), start);
/** 修改既有金額：只有第一個按鍵帶 replace */
const edit = (start, keys, currency = 'TWD') => press(keys.slice(1), currency, applyKey(start, keys[0], currency, true));

test('applyKey：修改既有金額，先按數字取代、先按符號接著算、先按刪除改原金額', () => {
  assert.equal(edit('350', ['4', '2', '0']), '420');
  assert.equal(edit('350', ['+', '5', '0']), '350+50');
  assert.equal(evalExpression(edit('350', ['+', '5', '0']), 'TWD').minor, 400);
  assert.equal(edit('350', ['del']), '35');
  assert.equal(edit('350', ['del', '9']), '359');
  assert.equal(edit('350', ['del', 'del', 'del']), '');
  assert.equal(edit('5', ['5', '5']), '55'); // 第一鍵和原金額相同，也算已經取代
  assert.equal(edit('12.50', ['.', '5'], 'USD'), '0.5');
  assert.equal(edit('350', ['.']), '350'); // 按了無效的鍵，原金額不能不見
  assert.equal(edit('12.50', ['÷', '2'], 'USD'), '12.50÷2');
  assert.equal(edit('100000000000', ['5']), '5'); // 超過 9 位的既有金額也能取代
  assert.equal(edit('100000000000', ['+', '1']), '100000000000+1');
});

test('applyKey：符號、小數點、長度的限制', () => {
  for (const op of ['+', '−', '×', '÷']) assert.equal(applyKey('', op, 'TWD'), '');
  assert.equal(press(['5', '+', '×']), '5×');
  assert.equal(press(['5', '.', '+'], 'USD'), '5+');
  assert.equal(press(['5', '.', '2']), '52'); // 台幣不收小數點
  assert.equal(press(['1', '.', '2', '3', '4', '.'], 'USD'), '1.23');
  assert.equal(press(['5', '+', '.', '5'], 'USD'), '5+0.5');
  assert.equal(press(['0', '0', '7']), '7');
  assert.equal(press([...'1234567890']), '123456789');
  assert.equal(press([...'1234567890+1234567890']), '123456789+123456789');
  const s39 = '123456789+123456789+123456789+123456789';
  assert.equal(applyKey(s39, '+', 'TWD'), `${s39}+`); // 剛好 40 字
  assert.equal(applyKey(`${s39}1`, '+', 'TWD'), `${s39}1`);
  assert.equal(applyKey('', 'del', 'TWD'), '');
});

test('既有金額沒改就儲存，數值不變（含上限）', () => {
  for (const currency of ['TWD', 'USD']) {
    for (const minor of [1, 7, 50, 350, 1250, 100_000_001, MAX_MINOR - 1, MAX_MINOR]) {
      assert.deepEqual(evalExpression(toInput(minor, currency), currency), { minor, error: '' });
    }
  }
});

test('dropDecimals：美金換台幣時，算式裡每個數字都去掉小數，不截斷算式', () => {
  assert.equal(dropDecimals('12.50+3.25'), '12+3');
  assert.equal(dropDecimals('12.×3.5−'), '12×3−');
  assert.equal(dropDecimals('0.50'), '0');
  assert.equal(evalExpression(dropDecimals('0.50'), 'TWD').error, '金額要大於 0');
  assert.equal(dropDecimals('350'), '350');
});

test('searchTransactions：部分符合、大小寫、全半形、空白、多個關鍵字、特殊字元', () => {
  const items = [
    { note: '薔薇花束', categoryName: '購物' },
    { note: 'Costco 牛奶', categoryName: '餐飲' },
    { note: '', categoryName: '餐飲' },
    { note: 'ＶＯＯ　股息', categoryName: '投資' },
    { note: '50% (off).* <b>', categoryName: '購物' },
  ];
  const find = (q) => searchTransactions(items, q).map((t) => items.indexOf(t));
  assert.deepEqual(find('薇花'), [0]);
  assert.deepEqual(find(' ＣＯＳＴＣＯ　'), [1]);
  assert.deepEqual(find('voo'), [3]);
  assert.deepEqual(find('牛奶 cost'), [1]); // 不管順序
  assert.deepEqual(find('股息　voo'), [3]); // 全形空白隔開
  assert.deepEqual(find('牛奶 薔'), []); // 每個都要符合
  assert.deepEqual(find('餐飲'), [2]); // 有項目名稱就不看分類
  assert.deepEqual(find('.*'), [4]); // 不是正規表示式
  assert.deepEqual(find('<B>'), [4]);
  assert.deepEqual(find('('), [4]);
  for (const q of ['', '  ', '　', undefined]) assert.equal(find(q).length, 5);
});

test('searchTransactions：欄位缺漏不出錯，也不會比對到 undefined／null', () => {
  const items = [{ categoryName: '餐飲' }, { note: null, categoryName: '餐飲' }, { note: ' ', categoryName: '餐飲' }, { note: '茶' }, {}];
  assert.deepEqual(searchTransactions(items, '餐'), items.slice(0, 3));
  assert.deepEqual(searchTransactions(items, 'undefined'), []);
  assert.deepEqual(searchTransactions(items, 'null'), []);
});

test('搜尋結果只算期間內（含起訖日），收入與支出分開、美金用存下的台幣換算值', () => {
  const tx = (date, type, currency, amount, twd, note = '薔薇') => (
    { date, type, currency, amount, twd, note, categoryId: 'c', categoryName: '其他', createdAt: `${date}T00:00:00.000Z` });
  const all = [
    tx('2028-01-31', 'expense', 'TWD', 1, 1),
    tx('2028-02-01', 'expense', 'TWD', 680, 680),
    tx('2028-02-15', 'expense', 'USD', 1250, 406),
    tx('2028-02-15', 'expense', 'TWD', 5000, 5000, '午餐'),
    tx('2028-02-29', 'income', 'USD', 10000, 3250), // 閏日
    tx('2028-03-01', 'income', 'TWD', 7, 7),
  ];
  const found = searchTransactions(all, '薔');
  const pick = ({ income, expense, items }) => [expense, income, items.length];
  assert.deepEqual(pick(periodSummary(found, '2028-02', '2028-02')), [1086, 3250, 3]);
  assert.deepEqual(pick(periodSummary(found, '2028-01', '2028-03')), [1087, 3257, 5]);
  assert.deepEqual(pick(dateRangeSummary(found, '2028-02-01', '2028-02-29')), [1086, 3250, 3]);
  assert.deepEqual(pick(dateRangeSummary(found, '2028-02-02', '2028-02-28')), [406, 0, 1]);
  assert.deepEqual(pick(dateRangeSummary(found, '2028-02-15', '2028-02-15')), [406, 0, 1]);
  assert.deepEqual(pick(periodSummary(found, '2027-01', '2027-12')), [0, 0, 0]);
});
