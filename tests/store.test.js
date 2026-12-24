import { test, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

// 用記憶體假裝 localStorage
const mem = new Map();
globalThis.localStorage = {
  getItem: (k) => (mem.has(k) ? mem.get(k) : null),
  setItem: (k, v) => mem.set(k, String(v)),
  removeItem: (k) => mem.delete(k),
  get length() { return mem.size; },
  key: (i) => [...mem.keys()][i] ?? null,
};

const store = await import('../js/store.js');
const { fromCsv, toCsv } = await import('../js/core.js');

beforeEach(() => {
  mem.clear();
  store.load();
});

const expenseCat = (name) => store.activeCategories('expense').find((c) => c.name === name);

test('預設分類：「其他」灰色且排最後，其餘依序取色', () => {
  const list = store.activeCategories('expense');
  assert.equal(list.at(-1).name, '其他');
  assert.equal(list.at(-1).color, null);
  assert.deepEqual(list.slice(0, -1).map((c) => c.color), [1, 2, 3, 4, 5, 6, 7]);
});

test('色盤用完的新分類是灰色，不自動產生新顏色', () => {
  store.addCategory('expense', 'A'); // 拿到第 8 色
  store.addCategory('expense', 'B');
  assert.equal(expenseCat('A').color, 8);
  assert.equal(expenseCat('B').color, null);
});

test('刪除分類後，舊紀錄保留名稱；改名會同步舊紀錄', () => {
  const food = expenseCat('餐飲');
  store.addTransaction({ type: 'expense', currency: 'TWD', amount: 100, categoryId: food.id, date: '2026-11-01' });
  store.renameCategory(food.id, '吃飯');
  assert.equal(store.get().transactions[0].categoryName, '吃飯');
  store.archiveCategory(food.id);
  assert.equal(store.get().transactions[0].categoryName, '吃飯');
  assert.ok(!store.activeCategories('expense').some((c) => c.id === food.id));
});

test('匯入：有 id 依 id 去重，沒有 id 依內容去重', () => {
  const csv = '日期,類型,分類,幣別,金額,匯率,備註,id\n'
    + '2026-11-01,支出,餐飲,TWD,100,,午餐,abc\n'
    + '2026-11-02,支出,餐飲,TWD,50,,手動加的,\n';
  const { records } = fromCsv(csv);
  assert.deepEqual(store.importRecords(records), { added: 2, skipped: 0 });
  assert.deepEqual(store.importRecords(fromCsv(csv).records), { added: 0, skipped: 2 });
  assert.equal(store.get().transactions.length, 2);
});

test('匯入不存在的分類會自動建立', () => {
  const { records } = fromCsv('日期,類型,分類,幣別,金額\n2026-11-01,支出,寵物,TWD,300\n');
  store.importRecords(records);
  const pet = expenseCat('寵物');
  assert.ok(pet);
  assert.equal(store.get().transactions[0].categoryId, pet.id);
});

test('匯出→清空→匯入，資料完全還原', () => {
  const food = expenseCat('餐飲');
  const inv = store.activeCategories('income').find((c) => c.name === '投資');
  store.addTransaction({ type: 'expense', currency: 'TWD', amount: 85, categoryId: food.id, date: '2026-11-08', note: '午餐, "便當"' });
  store.addTransaction({ type: 'income', currency: 'USD', amount: 321, rate: 32.847, categoryId: inv.id, date: '2026-11-08' });
  const before = store.get().transactions.map(({ categoryId, ...rest }) => rest);
  const csv = toCsv(store.get().transactions);
  store.get().transactions.length = 0;
  store.importRecords(fromCsv(csv).records);
  const after = store.get().transactions.map(({ categoryId, ...rest }) => rest);
  assert.deepEqual(after, before);
});

test('預算：設定、取消；刪除的分類不列入；舊資料自動補欄位', () => {
  const food = expenseCat('餐飲');
  const fun = expenseCat('娛樂');
  store.setTotalBudget(20000);
  store.setCategoryBudget(food.id, 6000);
  store.setCategoryBudget(fun.id, 2000);
  assert.equal(store.get().budgets.total, 20000);
  assert.deepEqual(store.activeCategoryBudgets().map((b) => [b.category.name, b.limit]), [['餐飲', 6000], ['娛樂', 2000]]);
  store.archiveCategory(fun.id);
  assert.deepEqual(store.activeCategoryBudgets().map((b) => b.category.name), ['餐飲']);
  store.setCategoryBudget(food.id, null);
  store.setTotalBudget(0);
  assert.equal(store.get().budgets.total, null);
  assert.deepEqual(store.activeCategoryBudgets(), []);

  // 舊版資料沒有 budgets 欄位
  const old = JSON.parse(mem.get('pocket-ledger.v1'));
  delete old.budgets;
  mem.set('pocket-ledger.v1', JSON.stringify(old));
  store.load();
  assert.deepEqual(store.get().budgets, { total: null, byCategory: {} });
});

test('完整備份：舊手機 → 新手機（分類 id 不同）完整還原', () => {
  // 舊手機：改名、刪除、新增分類，設預算與排序，記幾筆
  const food = expenseCat('餐飲');
  store.renameCategory(food.id, '吃飯');
  store.archiveCategory(expenseCat('醫療').id);
  store.addCategory('expense', '寵物');
  const pet = expenseCat('寵物');
  store.setTotalBudget(20000);
  store.setCategoryBudget(food.id, 6000);
  store.setCategoryBudget(pet.id, 1500);
  store.setMeta({ sortMode: 'amountDesc' });
  store.addTransaction({ type: 'expense', currency: 'TWD', amount: 120, categoryId: food.id, date: '2026-11-01', note: '午餐' });
  store.addTransaction({ type: 'expense', currency: 'TWD', amount: 800, categoryId: pet.id, date: '2026-11-02', note: '飼料' });
  const backup = JSON.parse(JSON.stringify(store.exportBackup())); // 模擬寫成檔案再讀回
  const oldCats = store.get().categories.map((c) => [c.type, c.name, c.color, c.archived]);

  // 新手機：全新預設資料（分類 id 都不一樣），先記一筆
  mem.clear();
  store.load();
  const newFood = expenseCat('餐飲');
  assert.notEqual(newFood.id, food.id);
  store.addTransaction({ type: 'expense', currency: 'TWD', amount: 50, categoryId: newFood.id, date: '2026-11-03', note: '新手機的早餐' });

  const r = store.restoreBackup(backup);
  assert.deepEqual([r.added, r.skipped], [2, 0]);

  const s = store.get();
  // 分類：名稱、顏色、刪除狀態、順序和舊手機一樣；
  // 新手機的「餐飲」有一筆早餐所以保留在最後，顏色和「吃飯」撞到 → 換成沒用過的第 8 色
  assert.deepEqual(s.categories.map((c) => [c.type, c.name, c.color, c.archived]), [...oldCats, ['expense', '餐飲', 8, false]]);
  const eat = expenseCat('吃飯');
  assert.equal(s.transactions.find((t) => t.note === '新手機的早餐').categoryId, newFood.id);
  // 預算接到正確的分類
  assert.equal(s.budgets.total, 20000);
  assert.equal(s.budgets.byCategory[eat.id], 6000);
  assert.equal(s.budgets.byCategory[expenseCat('寵物').id], 1500);
  assert.equal(s.meta.sortMode, 'amountDesc');
  // 紀錄：3 筆，每筆都指到存在的分類
  assert.equal(s.transactions.length, 3);
  for (const t of s.transactions) assert.ok(store.categoryById(t.categoryId), `分類不存在：${t.categoryName}`);
  assert.equal(s.transactions.find((t) => t.note === '飼料').categoryId, expenseCat('寵物').id);

  // 再還原一次：全部略過，不重複
  assert.deepEqual([store.restoreBackup(backup).added, store.restoreBackup(backup).skipped], [0, 2]);
  assert.equal(store.get().transactions.length, 3);
});

test('完整備份：這支手機才有的分類保留，顏色撞到會換掉', () => {
  const backup = JSON.parse(JSON.stringify(store.exportBackup()));
  mem.clear();
  store.load();
  store.addCategory('expense', '旅遊'); // 新手機拿到第 8 色
  store.addTransaction({ type: 'expense', currency: 'TWD', amount: 3000, categoryId: expenseCat('旅遊').id, date: '2026-11-04', note: '機票' });
  backup.categories.push({ id: 'b-pet', type: 'expense', name: '寵物', color: 8, archived: false }); // 備份裡第 8 色是寵物
  store.restoreBackup(backup);
  const travel = expenseCat('旅遊');
  assert.ok(travel, '新手機的分類要保留');
  assert.equal(expenseCat('寵物').color, 8);
  assert.notEqual(travel.color, 8); // 撞色 → 改掉（色盤用完就是灰色 null）
});

test('完整備份：不是本 App 的檔案會被擋下', () => {
  assert.throws(() => store.restoreBackup({ foo: 1 }), /不是口袋記帳本的備份檔/);
  assert.throws(() => store.restoreBackup({ app: 'pocket-ledger', backupVersion: 99, categories: [], transactions: [] }), /版本比 App 新/);
  assert.throws(() => store.restoreBackup({ app: 'pocket-ledger', backupVersion: 1 }), /不完整/);
});

test('完整備份：新手機沒用過的預設分類，還原後不會多出來', () => {
  store.renameCategory(expenseCat('餐飲').id, '吃飯');
  const backup = JSON.parse(JSON.stringify(store.exportBackup()));
  mem.clear();
  store.load(); // 全新手機，什麼都還沒記
  store.restoreBackup(backup);
  const names = store.activeCategories('expense').map((c) => c.name);
  assert.ok(names.includes('吃飯'));
  assert.ok(!names.includes('餐飲'), '不應該多出沒用過的「餐飲」');
  assert.equal(store.get().categories.length, backup.categories.length);
});

test('開啟密碼：設定只屬於這支手機，不會被備份或還原', () => {
  store.setPinRecord({ hash: 'h', salt: 's', iterations: 1 });
  store.setRelockAfter(0);
  const backup = JSON.parse(JSON.stringify(store.exportBackup()));
  assert.ok(!('security' in backup), '完整備份不能包含密碼');
  mem.clear();
  store.load();
  store.restoreBackup(backup);
  assert.equal(store.security().pin, null, '還原後不應帶入別支手機的密碼');
});

test('開啟密碼：輸錯次數累計、成功後歸零；舊資料自動補欄位', () => {
  store.setPinRecord({ hash: 'h', salt: 's', iterations: 1 });
  assert.equal(store.recordPinFailure(() => 0), 1);
  assert.equal(store.recordPinFailure((n) => n * 1000), 2);
  assert.equal(store.security().lockedUntil, 2000);
  store.resetPinFailures();
  assert.deepEqual([store.security().failed, store.security().lockedUntil], [0, 0]);

  const old = JSON.parse(mem.get('pocket-ledger.v1'));
  delete old.security;
  mem.set('pocket-ledger.v1', JSON.stringify(old));
  store.load();
  assert.deepEqual(store.security(), { pin: null, relockAfterMs: 60000, failed: 0, lockedUntil: 0 });
});

test('eraseAll：清除後重新載入是全新資料', () => {
  store.addTransaction({ type: 'expense', currency: 'TWD', amount: 1, categoryId: expenseCat('餐飲').id, date: '2026-11-01', note: 'x' });
  store.eraseAll();
  assert.equal(mem.get('pocket-ledger.v1'), undefined);
  store.load();
  assert.equal(store.get().transactions.length, 0);
});

test('分類圖示：預設分類有對應圖示；新增可指定；舊資料自動補上', () => {
  assert.equal(expenseCat('餐飲').icon, '🍜');
  assert.equal(store.activeCategories('income').find((c) => c.name === '投資').icon, '📈');
  store.addCategory('expense', '寵物', '🐾');
  store.addCategory('expense', '雜支');
  assert.equal(expenseCat('寵物').icon, '🐾');
  assert.equal(expenseCat('雜支').icon, store.DEFAULT_ICON);
  store.setCategoryIcon(expenseCat('雜支').id, '🧾');
  assert.equal(expenseCat('雜支').icon, '🧾');

  const old = JSON.parse(mem.get('pocket-ledger.v1'));
  for (const c of old.categories) delete c.icon;
  mem.set('pocket-ledger.v1', JSON.stringify(old));
  store.load();
  assert.equal(expenseCat('交通').icon, '🚇');
  assert.equal(expenseCat('寵物').icon, store.DEFAULT_ICON); // 自訂分類對不到名稱就用預設
});

test('完整備份：圖示與統計區間會一起備份還原；舊備份沒有圖示也會補上', () => {
  store.setCategoryIcon(expenseCat('餐飲').id, '🍱');
  store.setMeta({ rangeMode: '6' });
  const backup = JSON.parse(JSON.stringify(store.exportBackup()));
  mem.clear();
  store.load();
  store.restoreBackup(backup);
  assert.equal(expenseCat('餐飲').icon, '🍱');
  assert.equal(store.get().meta.rangeMode, '6');

  const oldBackup = JSON.parse(JSON.stringify(backup));
  for (const c of oldBackup.categories) delete c.icon;
  mem.clear();
  store.load();
  store.restoreBackup(oldBackup);
  assert.ok(store.get().categories.every((c) => c.icon));
});

test('eraseAll：資料損毀時另存的副本也一起清掉', () => {
  mem.set('pocket-ledger.v1.corrupt-123', '{舊帳');
  mem.set('other-app', 'keep');
  store.eraseAll();
  assert.deepEqual([...mem.keys()], ['other-app']);
});

test('完整備份：惡意圖示、id 不會被還原進來', () => {
  const backup = JSON.parse(JSON.stringify(store.exportBackup()));
  const evil = '<img src=x onerror=alert(1)>';
  backup.categories[0].icon = evil;
  backup.categories.push({ id: '"><img src=x>', type: 'expense', name: '壞分類', color: '<b>', icon: evil, archived: false });
  backup.transactions.push({ id: '"><img src=x>', type: 'expense', categoryId: '"><img src=x>', categoryName: '壞分類',
    currency: 'TWD', amount: 100, rate: null, twd: 100, date: '2026-11-01', note: 'x', createdAt: '2026-11-01T00:00:00.000Z' });
  mem.clear();
  store.load();
  store.restoreBackup(backup);
  const s = store.get();
  for (const c of s.categories) {
    assert.ok(store.ICON_CHOICES.includes(c.icon), c.icon);
    assert.ok(store.isSafeId(c.id), c.id);
    assert.ok(c.color === null || Number.isInteger(c.color));
  }
  for (const t of s.transactions) assert.ok(store.isSafeId(t.id), t.id);
  assert.equal(s.transactions[0].categoryId, expenseCat('壞分類').id);
});

test('完整備份：格式錯誤的紀錄略過，台幣金額重算', () => {
  const food = expenseCat('餐飲');
  const base = { type: 'expense', categoryId: food.id, categoryName: '餐飲', currency: 'TWD', amount: 100, rate: null, twd: 100, date: '2026-11-01', note: '', createdAt: '2026-11-01T00:00:00.000Z' };
  const backup = JSON.parse(JSON.stringify(store.exportBackup()));
  backup.transactions = [
    { ...base, id: 'ok1', twd: 999999 },
    { ...base, id: 'bad1', date: null },
    { ...base, id: 'bad2', currency: 'EUR' },
    { ...base, id: 'bad3', amount: -5 },
    { ...base, id: 'bad4', amount: '100' },
    { ...base, id: 'bad5', type: 'transfer' },
    { ...base, id: 'bad6', currency: 'USD', rate: null },
    { ...base, id: 'ok2', currency: 'USD', amount: 1000, rate: 32.5, twd: 0 },
  ];
  mem.clear();
  store.load();
  const r = store.restoreBackup(backup);
  assert.deepEqual([r.added, r.invalid], [2, 6]);
  const tx = Object.fromEntries(store.get().transactions.map((t) => [t.id, t]));
  assert.equal(tx.ok1.twd, 100);
  assert.equal(tx.ok2.twd, 325);
});

test('完整備份：兩個同名分類不會被併成同一個 id', () => {
  // 舊手機：「交通」刪除後，另一個分類改名成「交通」
  store.archiveCategory(expenseCat('交通').id);
  store.renameCategory(expenseCat('娛樂').id, '交通');
  const backup = JSON.parse(JSON.stringify(store.exportBackup()));
  mem.clear();
  store.load();
  store.restoreBackup(backup);
  const ids = store.get().categories.map((c) => c.id);
  assert.equal(new Set(ids).size, ids.length);
  const traffic = store.get().categories.filter((c) => c.type === 'expense' && c.name === '交通');
  assert.deepEqual(traffic.map((c) => c.archived), [true, false]);
});

test('CSV 匯入：不安全的 id 會換成新的', () => {
  const csv = '日期,類型,分類,幣別,金額,匯率,台幣金額,項目,id,建立時間\r\n2026-11-01,支出,餐飲,TWD,100,,100,午餐,"""><img src=x>",\r\n';
  store.importRecords(fromCsv(csv).records);
  assert.ok(store.isSafeId(store.get().transactions[0].id));
});

test('合併分類：紀錄移過去、預算接手、原分類移除', () => {
  store.addCategory('expense', '羽球');
  store.addCategory('expense', '運動');
  const badminton = expenseCat('羽球');
  const sport = expenseCat('運動');
  store.setCategoryBudget(badminton.id, 1000);
  store.addTransaction({ type: 'expense', currency: 'TWD', amount: 200, categoryId: badminton.id, date: '2026-11-01', note: '球場' });
  store.addTransaction({ type: 'expense', currency: 'TWD', amount: 300, categoryId: badminton.id, date: '2026-11-02', note: '球拍線' });
  store.addTransaction({ type: 'expense', currency: 'TWD', amount: 50, categoryId: sport.id, date: '2026-11-03', note: '跑步' });
  assert.equal(store.mergeCategory(badminton.id, sport.id), 2);
  const s = store.get();
  assert.equal(store.categoryById(badminton.id), undefined);
  assert.ok(s.transactions.every((t) => t.categoryId === sport.id && t.categoryName === '運動'));
  assert.equal(s.budgets.byCategory[sport.id], 1000);
  assert.equal(s.budgets.byCategory[badminton.id], undefined);
  // 存檔後重新載入也一樣
  store.load();
  assert.equal(store.get().transactions.filter((t) => t.categoryId === sport.id).length, 3);
});

test('合併分類：不能跨支出／收入、不能合併到自己或已刪除的分類', () => {
  const food = expenseCat('餐飲');
  const salary = store.activeCategories('income').find((c) => c.name === '薪資');
  assert.throws(() => store.mergeCategory(food.id, salary.id), /不能互相合併/);
  assert.throws(() => store.mergeCategory(food.id, food.id), /自己/);
  const med = expenseCat('醫療');
  store.archiveCategory(med.id);
  assert.throws(() => store.mergeCategory(food.id, med.id), /已刪除/);
});

// ---------- code review 修正（v21） ----------

test('還原備份後，紀錄的分類名稱跟著分類名稱同步', () => {
  const food = expenseCat('餐飲');
  store.addTransaction({ type: 'expense', currency: 'TWD', amount: 100, categoryId: food.id, date: '2026-11-01', note: 'a' });
  const backup = JSON.parse(JSON.stringify(store.exportBackup()));
  store.renameCategory(food.id, '外食');
  store.restoreBackup(backup);
  assert.equal(store.categoryById(food.id).name, '餐飲');
  assert.ok(store.get().transactions.every((t) => t.categoryName === store.categoryById(t.categoryId).name));
});

test('存檔失敗（空間已滿）時，記憶體回到上次存下的內容', () => {
  const food = expenseCat('餐飲');
  const before = store.get().transactions.length;
  const orig = globalThis.localStorage.setItem;
  globalThis.localStorage.setItem = () => { const e = new Error('full'); e.name = 'QuotaExceededError'; throw e; };
  try {
    assert.throws(() => store.addTransaction({ type: 'expense', currency: 'TWD', amount: 100, categoryId: food.id, date: '2026-11-01', note: 'a' }), /full/);
  } finally {
    globalThis.localStorage.setItem = orig;
  }
  assert.equal(store.get().transactions.length, before);
});

test('資料損毀又無法另存副本時，不覆蓋原資料並丟出清楚的錯誤', () => {
  mem.clear();
  mem.set('pocket-ledger.v1', '{壞掉的');
  const orig = globalThis.localStorage.setItem;
  globalThis.localStorage.setItem = () => { const e = new Error('full'); e.name = 'QuotaExceededError'; throw e; };
  try {
    assert.throws(() => store.load(), (e) => e.name === 'CorruptDataError');
  } finally {
    globalThis.localStorage.setItem = orig;
  }
  assert.equal(mem.get('pocket-ledger.v1'), '{壞掉的');
});

test('資料版本：舊資料讀進來後升到目前版本並補齊欄位', () => {
  mem.clear();
  mem.set('pocket-ledger.v1', JSON.stringify({ version: 1, categories: [], transactions: [], meta: {} }));
  const s = store.load();
  assert.equal(s.version, store.SCHEMA_VERSION);
  assert.ok(s.budgets && s.security);
});

test('還原備份：排序／區間設定不是有效選項（例如 "toString"）就忽略', () => {
  const backup = JSON.parse(JSON.stringify(store.exportBackup()));
  backup.settings = { sortMode: 'toString', rangeMode: 'constructor' };
  store.setMeta({ sortMode: 'amountDesc', rangeMode: '3' });
  store.restoreBackup(backup);
  assert.equal(store.get().meta.sortMode, 'amountDesc');
  assert.equal(store.get().meta.rangeMode, '3');
});

test('還原備份：金額超過上限、日期不存在的紀錄算格式錯誤', () => {
  const food = expenseCat('餐飲');
  const backup = JSON.parse(JSON.stringify(store.exportBackup()));
  const base = { type: 'expense', currency: 'TWD', categoryId: food.id, categoryName: '餐飲', note: 'x' };
  backup.transactions = [
    { ...base, id: 'big', amount: 999999998000000000, date: '2026-01-01' },
    { ...base, id: 'feb30', amount: 100, date: '2025-02-30' },
    { ...base, id: 'ok', amount: 100, date: '2024-02-29' },
  ];
  const r = store.restoreBackup(backup);
  assert.equal(r.invalid, 2);
  assert.equal(r.added, 1);
});

// ---------- code review 修正（v23） ----------

const KEY = 'pocket-ledger.v1';
const copies = () => [...mem.keys()].filter((k) => k.startsWith(`${KEY}.corrupt-`));
const withFullStorage = (fn) => {
  const orig = globalThis.localStorage.setItem;
  globalThis.localStorage.setItem = () => { const e = new Error('full'); e.name = 'QuotaExceededError'; throw e; };
  try { fn(); } finally { globalThis.localStorage.setItem = orig; }
};
const addFood = (note = 'a') => store.addTransaction({ type: 'expense', currency: 'TWD', amount: 100, categoryId: expenseCat('餐飲').id, date: '2026-11-01', note });

test('匯入：不安全的 id 當成沒有 id，同一個檔案匯入兩次不重複', () => {
  const csv = '日期,類型,分類,幣別,金額,項目,id\n2026-11-01,支出,餐飲,TWD,100,午餐,a b c\n';
  assert.equal(store.importRecords(fromCsv(csv).records).added, 1);
  assert.deepEqual(store.importRecords(fromCsv(csv).records), { added: 0, skipped: 1 });
});

test('還原備份：分類 id 撞到另一種類型時換新 id，原有紀錄不動', () => {
  const food = expenseCat('餐飲');
  addFood();
  const backup = JSON.parse(JSON.stringify(store.exportBackup()));
  backup.categories = [{ id: food.id, type: 'income', name: '副業' }];
  backup.transactions = [{ id: 'in1', type: 'income', categoryId: food.id, categoryName: '副業', currency: 'TWD', amount: 5, date: '2026-11-02' }];
  store.restoreBackup(backup);
  const side = store.activeCategories('income').find((c) => c.name === '副業');
  assert.notEqual(side.id, food.id);
  assert.equal(store.categoryById(food.id).type, 'expense');
  assert.equal(store.get().transactions.find((t) => t.id === 'in1').categoryId, side.id);
  assert.equal(store.get().transactions.find((t) => t.note === 'a').categoryId, food.id);
});

test('還原備份：中途丟錯時，記憶體回到呼叫前的狀態', () => {
  addFood();
  const before = JSON.stringify(store.get());
  const backup = JSON.parse(JSON.stringify(store.exportBackup()));
  backup.categories = [{ id: 'new1', type: 'expense', name: '寵物' }];
  backup.transactions = [{ get type() { throw new Error('boom'); } }];
  assert.throws(() => store.restoreBackup(backup), /boom/);
  assert.equal(JSON.stringify(store.get()), before);
});

test('匯率壞掉的舊資料：讀取不丟錯；備份裡壞匯率的紀錄略過', () => {
  const usd = { id: 'u1', type: 'expense', currency: 'USD', amount: 100, rate: 1e305, twd: 1, categoryId: 'x', categoryName: '餐飲', date: '2026-01-01', note: 'a' };
  mem.set(KEY, JSON.stringify({ version: 1, categories: [], transactions: [usd], meta: {} }));
  assert.equal(store.load().transactions.length, 1);
  const backup = JSON.parse(JSON.stringify(store.exportBackup()));
  backup.transactions = [{ ...usd, id: 'u2', rate: 0.00001 }];
  assert.equal(store.restoreBackup(backup).invalid, 1);
});

test('修改紀錄：日期或匯率無效時丟錯，原紀錄不變；新增也擋無效日期', () => {
  const rec = addFood();
  const before = { ...rec };
  assert.throws(() => store.updateTransaction(rec.id, { amount: 5, date: '2026-02-30' }), /日期/);
  assert.throws(() => store.updateTransaction(rec.id, { currency: 'USD', rate: 0 }), /匯率/);
  assert.deepEqual(store.get().transactions[0], before);
  assert.throws(() => store.addTransaction({ ...before, date: '' }), /日期/);
  assert.equal(store.get().transactions.length, 1);
});

test('讀取壞掉的紀錄：好的原樣保留，原文另存一份且只存一次', () => {
  addFood();
  const data = JSON.parse(mem.get(KEY));
  const good = data.transactions[0];
  data.transactions.push(null, { ...good, id: 'bad1', date: null }, { ...good, id: 'bad2', note: 5 });
  data.categories.push(null);
  const raw = JSON.stringify(data);
  mem.set(KEY, raw);
  assert.deepEqual(store.load().transactions, [good]);
  assert.equal(copies().length, 1);
  assert.equal(mem.get(copies()[0]), raw);
  store.load();
  mem.set(KEY, raw); // 同樣的內容再讀一次也不多存
  store.load();
  assert.equal(copies().length, 1);
});

test('讀取缺欄位的資料：補齊，不另存副本', () => {
  mem.set(KEY, JSON.stringify({ version: 2, categories: [] }));
  const s = store.load();
  assert.deepEqual(s.transactions, []);
  assert.ok(s.meta && s.budgets && s.security);
  assert.equal(copies().length, 0);
});

test('要拿掉壞紀錄但無法另存副本時，丟出 CorruptDataError 且不覆蓋原資料', () => {
  const raw = JSON.stringify({ version: 2, categories: [], transactions: [null], meta: {} });
  mem.set(KEY, raw);
  withFullStorage(() => assert.throws(() => store.load(), (e) => e.name === 'CorruptDataError'));
  assert.equal(mem.get(KEY), raw);
});

test('健康的資料讀取後原樣不變、不重寫', () => {
  addFood();
  const raw = mem.get(KEY);
  withFullStorage(() => store.load());
  assert.equal(JSON.stringify(store.get()), raw);
  assert.equal(copies().length, 0);
});

test('密碼設定型別壞掉時維持上鎖', () => {
  mem.set(KEY, JSON.stringify({ version: 2, categories: [], transactions: [], meta: {}, security: 'x' }));
  assert.ok(store.load().security.pin);
});

test('輸錯密碼：存不進去也在記憶體累計；成功時歸零不丟錯', () => {
  store.setPinRecord({ hash: 'h', salt: 's', iterations: 1 });
  withFullStorage(() => {
    for (let i = 1; i <= 5; i++) assert.equal(store.recordPinFailure((n) => (n >= 5 ? 999 : 0)), i);
    assert.equal(store.security().lockedUntil, 999);
    assert.throws(() => store.setMeta({ sortMode: 'oldest' }), /full/); // 別的存檔失敗不能讓次數歸零
    assert.equal(store.security().failed, 5);
    store.resetPinFailures();
    assert.equal(store.security().failed, 0);
  });
});

test('資料版本 v1 → v2：美金紀錄的台幣金額用新的四捨五入重算', () => {
  mem.clear();
  const old = { version: 1, categories: [], transactions: [
    { id: 'u1', type: 'expense', currency: 'USD', amount: 1000, rate: 32.55, twd: 325, categoryId: 'x', categoryName: '餐飲', date: '2025-01-01', note: 'a' },
    { id: 't1', type: 'expense', currency: 'TWD', amount: 80, rate: null, twd: 80, categoryId: 'x', categoryName: '餐飲', date: '2025-01-01', note: 'b' },
  ], meta: {} };
  mem.set('pocket-ledger.v1', JSON.stringify(old));
  const s = store.load();
  assert.equal(s.transactions.find((t) => t.id === 'u1').twd, 326);
  assert.equal(s.transactions.find((t) => t.id === 't1').twd, 80);
});

// ---------- 外觀（自動／淺色／深色） ----------

const THEME_KEY = 'pocket-ledger.theme';

/** localStorage 全部丟例外的情況下執行 fn（例如瀏覽器封鎖網站資料） */
function withBrokenStorage(fn) {
  const real = globalThis.localStorage;
  const boom = () => { throw new DOMException('denied', 'SecurityError'); };
  globalThis.localStorage = { getItem: boom, setItem: boom, removeItem: boom };
  try { return fn(); } finally { globalThis.localStorage = real; }
}

test('外觀：沒有值、無效值或讀取丟例外都當成自動', () => {
  assert.equal(store.getTheme(), 'auto');
  for (const bad of ['', 'auto', 'DARK', 'toString', '"dark"', 'null']) {
    mem.set(THEME_KEY, bad);
    assert.equal(store.getTheme(), 'auto', bad);
  }
  assert.equal(withBrokenStorage(() => store.getTheme()), 'auto');
});

test('外觀：淺色、深色存進獨立的鍵；選自動會移除該鍵', () => {
  const ledger = mem.get('pocket-ledger.v1');
  for (const theme of ['light', 'dark']) {
    store.setTheme(theme);
    assert.equal(mem.get(THEME_KEY), theme);
    assert.equal(store.getTheme(), theme);
  }
  store.setTheme('auto');
  assert.equal(mem.has(THEME_KEY), false);
  assert.equal(store.getTheme(), 'auto');
  assert.equal(mem.get('pocket-ledger.v1'), ledger); // 帳本一個字都沒動
});

test('外觀：不進帳本與備份，資料和備份版本不變', () => {
  const before = Object.keys(store.exportBackup()).sort();
  store.setTheme('dark');
  const backup = store.exportBackup();
  assert.deepEqual(Object.keys(backup).sort(), before);
  assert.doesNotMatch(JSON.stringify(backup), /theme/i);
  assert.doesNotMatch(JSON.stringify(store.get()), /theme/i);
  assert.equal(store.SCHEMA_VERSION, 2);
  assert.equal(store.BACKUP_VERSION, 1);
  store.restoreBackup(JSON.parse(JSON.stringify(backup)));
  assert.equal(store.getTheme(), 'dark'); // 還原備份不影響這支手機的外觀
});

test('外觀：index.html 在樣式表之前就套用，theme-color 一起換', () => {
  const html = readFileSync(new URL('../index.html', import.meta.url), 'utf8');
  const script = html.match(/<script>([\s\S]*?)<\/script>/);
  assert.ok(script, '找不到啟動腳本');
  assert.ok(script.index < html.indexOf('rel="stylesheet"'), '啟動腳本要在樣式表之前');
  assert.ok(script.index > html.lastIndexOf('<meta name="theme-color"'), '啟動腳本要在 theme-color 之後');

  const boot = () => {
    const metas = [...html.matchAll(/name="theme-color" content="([^"]+)" media="([^"]+)"/g)].map(([, content, media]) => ({ content, media }));
    const root = { dataset: {} };
    const applyTheme = new Function('document', 'localStorage', `${script[1]}; return applyTheme;`)(
      { documentElement: root, querySelectorAll: () => metas }, globalThis.localStorage,
    );
    return { applyTheme, look: () => [root.dataset.theme, ...metas.map((m) => m.content)] };
  };
  const auto = [undefined, '#e9eee9', '#0f1714'];
  const dark = ['dark', '#0f1714', '#0f1714'];
  const light = ['light', '#e9eee9', '#e9eee9'];

  assert.deepEqual(boot().look(), auto);
  mem.set(THEME_KEY, 'toString');
  assert.deepEqual(boot().look(), auto);
  assert.deepEqual(withBrokenStorage(() => boot().look()), auto);
  mem.set(THEME_KEY, 'light');
  assert.deepEqual(boot().look(), light);
  mem.set(THEME_KEY, 'dark');
  const page = boot();
  assert.deepEqual(page.look(), dark);
  // 設定頁手動切換用同一個函式
  page.applyTheme('light');
  assert.deepEqual(page.look(), light);
  page.applyTheme('auto');
  assert.deepEqual(page.look(), auto);
});
