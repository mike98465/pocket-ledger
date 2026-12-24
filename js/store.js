// 本機儲存（localStorage）。資料只存在這支手機的這個 App 裡。
import { toTwd, isValidRate, CURRENCIES, isValidMinor, isValidLocalDate, isValidTimestamp, SORT_MODES, RANGE_MODES } from './core.js';

const KEY = 'pocket-ledger.v1';
export const SLOT_COUNT = 8; // 圓餅圖分類色盤（見 css 的 --series-1..8）

const DEFAULT_CATEGORIES = [
  ['expense', '餐飲'], ['expense', '交通'], ['expense', '購物'], ['expense', '居家'],
  ['expense', '娛樂'], ['expense', '醫療'], ['expense', '學習'], ['expense', '其他'],
  ['income', '薪資'], ['income', '獎金'], ['income', '投資'], ['income', '其他'],
];

// 分類圖示：預設分類依名稱配圖示；自訂分類可從 ICON_CHOICES 挑
export const DEFAULT_ICON = '🏷️';
const DEFAULT_ICONS = {
  expense: { 餐飲: '🍜', 交通: '🚇', 購物: '🛍️', 居家: '🏠', 娛樂: '🎬', 醫療: '💊', 學習: '📚', 其他: '📦' },
  income: { 薪資: '💼', 獎金: '🎁', 投資: '📈', 其他: '💰' },
};
export const ICON_CHOICES = [
  '🍜', '🍱', '☕', '🧋', '🍺', '🍰', '🛒', '🍎',
  '🚇', '🚌', '🚕', '🚗', '⛽', '🅿️', '✈️', '🏨',
  '🛍️', '👕', '💄', '💇', '🏠', '💡', '💧', '📱',
  '🌐', '🎬', '🎮', '🎵', '⚽', '📚', '✏️', '💻',
  '💊', '🏥', '🐾', '👶', '🎁', '💝', '🧾', '💳',
  '🏦', '📦', '🏷️', '💼', '💰', '📈', '🧧', '💵',
];
const iconFor = (type, name) => DEFAULT_ICONS[type]?.[name] || DEFAULT_ICON;
/** 只接受圖示清單裡的圖示：備份／舊資料裡的其他字串（可能是 HTML）一律換回預設圖示 */
const safeIcon = (icon, type, name) => (ICON_CHOICES.includes(icon) ? icon : iconFor(type, name));

// id 只收英數字、底線、連字號（uid() 產生的都符合）；從檔案讀進來的 id 不符合就換新的
const SAFE_ID = /^[A-Za-z0-9_-]{1,64}$/;
export const isSafeId = (id) => typeof id === 'string' && SAFE_ID.test(id);
const TYPES = ['expense', 'income'];

export function uid() {
  if (globalThis.crypto?.randomUUID) return crypto.randomUUID();
  return Date.now().toString(36) + Math.random().toString(36).slice(2, 10);
}

/** 本機資料的結構版本；改了資料結構就加一，並在 migrate() 補上轉換步驟 */
export const SCHEMA_VERSION = 2;

function defaults() {
  let slot = 0;
  return {
    version: SCHEMA_VERSION,
    categories: DEFAULT_CATEGORIES.map(([type, name]) => ({
      id: uid(),
      type,
      name,
      // 「其他」用灰色；其餘支出分類依序取色，顏色跟著分類一輩子
      color: type === 'expense' && name !== '其他' ? ++slot : null,
      icon: iconFor(type, name),
      archived: false,
    })),
    transactions: [],
    meta: { firstUseAt: Date.now(), lastBackupAt: null, lastDismissAt: null, rate: null },
    budgets: { total: null, byCategory: {} }, // 每月預算（台幣），每個月都套用
    security: defaultSecurity(),
  };
}

let state = null;
// 還沒能存進 localStorage 的密碼輸錯次數；存檔失敗退回舊內容時要蓋回去，否則等於沒有次數限制
let pinCounters = null;

export function load() {
  pinCounters = null;
  const raw = localStorage.getItem(KEY);
  if (raw) {
    let data = null;
    try {
      data = JSON.parse(raw);
    } catch {
      // 不是 JSON：往下另存副本
    }
    if (isObject(data)) {
      state = data;
      const { changed, removed } = repair();
      if (removed) keepCopy(raw); // 要拿掉任何內容前，先保留完整原文
      migrate();
      if (changed) {
        try {
          localStorage.setItem(KEY, JSON.stringify(state));
        } catch {
          // 修好的內容暫時存不進去：原資料和副本都還在，先用記憶體裡的版本
        }
      }
      return state;
    }
    // 資料損毀：先另存一份，不直接覆蓋
    keepCopy(raw);
  }
  state = defaults();
  save();
  return state;
}

/** 另存原始資料（同樣內容已經存過就不再存）。存不進去就停下來，不能蓋掉原資料 */
function keepCopy(raw) {
  for (let i = 0; i < localStorage.length; i++) {
    const k = localStorage.key(i);
    if (k?.startsWith(`${KEY}.corrupt-`) && localStorage.getItem(k) === raw) return;
  }
  try {
    localStorage.setItem(`${KEY}.corrupt-${Date.now()}`, raw);
  } catch (e) {
    const err = new Error('記帳資料損毀，且儲存空間不足、無法另存副本');
    err.name = 'CorruptDataError';
    err.cause = e;
    throw err;
  }
}

const isObject = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);

// 只檢查「缺了會讓畫面壞掉或加總出錯」的欄位；舊版存得進去的資料不要在這裡被嫌
const isUsableCategory = (c) => isObject(c) && typeof c.id === 'string' && c.id !== ''
  && TYPES.includes(c.type) && typeof c.name === 'string';
const isUsableTransaction = (t) => isObject(t) && typeof t.id === 'string' && t.id !== ''
  && TYPES.includes(t.type) && Object.hasOwn(CURRENCIES, t.currency)
  && Number.isInteger(t.amount) && t.amount > 0 && Number.isFinite(t.twd)
  && isValidLocalDate(t.date) && (t.note == null || typeof t.note === 'string');

/**
 * 補上缺的部分、拿掉壞掉的項目。
 * 回傳 { changed: 有改過, removed: 有原本的內容被拿掉（要先另存副本） }
 */
function repair() {
  let changed = false;
  let removed = false;
  let base = null;
  const fallback = (key) => (base ||= defaults())[key];
  const ensure = (obj, key, ok, make) => {
    if (ok(obj[key])) return;
    if (obj[key] != null) removed = true;
    obj[key] = make();
    changed = true;
  };
  ensure(state, 'categories', Array.isArray, () => fallback('categories'));
  ensure(state, 'transactions', Array.isArray, () => []);
  ensure(state, 'meta', isObject, () => fallback('meta'));
  for (const [key, ok] of [['categories', isUsableCategory], ['transactions', isUsableTransaction]]) {
    const good = state[key].filter(ok);
    if (good.length === state[key].length) continue;
    state[key] = good;
    changed = removed = true;
  }
  // budgets、security 整個沒有的情況由 migrate() 補；這裡只處理型別錯掉的
  if (state.budgets != null) {
    ensure(state, 'budgets', isObject, () => ({ total: null, byCategory: {} }));
    if (state.budgets.byCategory != null) ensure(state.budgets, 'byCategory', isObject, () => ({}));
  }
  if (state.security != null) {
    // 密碼設定壞掉時維持上鎖（只能用「忘記密碼」清除），不能因此變成沒有密碼
    ensure(state, 'security', isObject, () => ({ ...defaultSecurity(), pin: { damaged: true } }));
  }
  return { changed, removed };
}

/** 舊版資料依版本號逐步轉換到 SCHEMA_VERSION */
function migrate() {
  const from = Number.isInteger(state.version) ? state.version : 1;
  // 依版本號逐步轉換：之後改資料結構時，在這裡加 `if (from < 3) { ... }`
  if (from < 2) {
    // v1 → v2：toTwd 改成整數計算（舊版遇到剛好 .5 會少 1 元），美金紀錄的台幣金額重算一次
    for (const t of state.transactions || []) {
      if (t.currency === 'USD' && isValidRate(Number(t.rate)) && Number.isSafeInteger(t.amount)) t.twd = toTwd(t.amount, 'USD', t.rate);
    }
  }
  state.version = Math.max(from, SCHEMA_VERSION);
  // 每次都檢查：缺的欄位補上（可能是更舊的資料，或被手動改過）
  if (!state.budgets) state.budgets = { total: null, byCategory: {} };
  if (!state.budgets.byCategory) state.budgets.byCategory = {};
  if (!state.security) state.security = defaultSecurity();
  // 圖示要在清單裡（v10 之前沒有圖示；舊版還原進來的 HTML 也換回預設）
  for (const c of state.categories) c.icon = safeIcon(c.icon, c.type, c.name);
}

// 開啟密碼設定：只屬於這支手機，不放進完整備份
function defaultSecurity() {
  return { pin: null, relockAfterMs: 60000, failed: 0, lockedUntil: 0 };
}

export function save() {
  try {
    localStorage.setItem(KEY, JSON.stringify(state));
    pinCounters = null;
  } catch (e) {
    // 存檔失敗（例如空間已滿）：記憶體回到上次成功存下的內容，畫面才不會顯示其實沒存到的資料
    const prev = localStorage.getItem(KEY);
    if (prev) {
      try {
        state = JSON.parse(prev);
        repair();
        migrate();
        if (pinCounters) Object.assign(state.security, pinCounters);
      } catch {
        // 上次存的內容也讀不出來：保留記憶體現況，下面照樣丟出原本的存檔錯誤
      }
    }
    throw e;
  }
}

export const get = () => state;

// ---------- 分類 ----------

export function activeCategories(type) {
  const list = state.categories.filter((c) => c.type === type && !c.archived);
  // 「其他」固定排最後
  return [...list.filter((c) => c.name !== '其他'), ...list.filter((c) => c.name === '其他')];
}

export function categoryById(id) {
  return state.categories.find((c) => c.id === id);
}

function nextColor(type) {
  if (type !== 'expense') return null;
  const used = new Set(state.categories.filter((c) => c.type === 'expense' && !c.archived).map((c) => c.color));
  for (let i = 1; i <= SLOT_COUNT; i++) if (!used.has(i)) return i;
  return null; // 色盤用完 → 灰色，不自動生新顏色
}

export function addCategory(type, name, icon) {
  name = name.trim();
  if (!name) throw new Error('名稱不能空白');
  const same = state.categories.find((c) => c.type === type && c.name === name);
  if (same && !same.archived) throw new Error('已經有這個分類了');
  if (same) {
    same.archived = false;
    if (icon) same.icon = icon;
    if (same.color == null) same.color = nextColor(type);
  } else {
    state.categories.push({ id: uid(), type, name, color: nextColor(type), icon: icon || iconFor(type, name), archived: false });
  }
  save();
}

export function renameCategory(id, name) {
  name = name.trim();
  const c = categoryById(id);
  if (!name) throw new Error('名稱不能空白');
  if (state.categories.some((x) => x.id !== id && x.type === c.type && x.name === name && !x.archived)) {
    throw new Error('已經有這個分類了');
  }
  c.name = name;
  for (const t of state.transactions) if (t.categoryId === id) t.categoryName = name;
  save();
}

/** 刪除＝封存：舊紀錄保留原分類名稱，只是不能再選。 */
export function archiveCategory(id) {
  const c = categoryById(id);
  if (activeCategories(c.type).length <= 1) throw new Error('至少要保留一個分類');
  c.archived = true;
  save();
}

/**
 * 合併分類：把 fromId 的紀錄全部移到 toId（同類型、未刪除的分類），然後移除 fromId。
 * 預算：目標沒有預算就接手來源的；兩邊都有就保留目標的。回傳移動的紀錄筆數。
 */
export function mergeCategory(fromId, toId) {
  const from = categoryById(fromId);
  const to = categoryById(toId);
  if (!from || !to) throw new Error('找不到分類');
  if (from.id === to.id) throw new Error('不能合併到自己');
  if (from.type !== to.type) throw new Error('支出和收入分類不能互相合併');
  if (to.archived) throw new Error('不能合併到已刪除的分類');
  let moved = 0;
  for (const t of state.transactions) {
    if (t.categoryId !== from.id) continue;
    t.categoryId = to.id;
    t.categoryName = to.name;
    moved++;
  }
  const b = state.budgets.byCategory;
  if (b[from.id] > 0 && !(b[to.id] > 0)) b[to.id] = b[from.id];
  delete b[from.id];
  // 已經沒有紀錄指到它，直接從清單移除（不是封存）
  state.categories = state.categories.filter((c) => c.id !== from.id);
  save();
  return moved;
}

export function setCategoryIcon(id, icon) {
  categoryById(id).icon = icon;
  save();
}

// ---------- 交易 ----------

function assertDate(date) {
  if (!isValidLocalDate(date)) throw new Error('日期格式錯誤或不存在');
}

export function addTransaction(t) {
  assertDate(t.date);
  const c = categoryById(t.categoryId);
  const rec = {
    id: uid(),
    type: t.type,
    categoryId: c.id,
    categoryName: c.name,
    currency: t.currency,
    amount: t.amount,
    rate: t.currency === 'USD' ? t.rate : null,
    twd: toTwd(t.amount, t.currency, t.rate),
    date: t.date,
    note: (t.note || '').trim(),
    createdAt: new Date().toISOString(),
  };
  state.transactions.push(rec);
  save();
  return rec;
}

export function updateTransaction(id, patch) {
  const t = state.transactions.find((x) => x.id === id);
  // 全部檢查、算好才寫回，中途丟錯就不會留下改一半的紀錄
  const next = { ...t, ...patch };
  assertDate(next.date);
  const c = categoryById(next.categoryId);
  if (c) next.categoryName = c.name;
  next.rate = next.currency === 'USD' ? next.rate : null;
  next.twd = toTwd(next.amount, next.currency, next.rate);
  next.note = (next.note || '').trim();
  Object.assign(t, next);
  save();
}

export function deleteTransaction(id) {
  state.transactions = state.transactions.filter((x) => x.id !== id);
  save();
}

// 沒有 id 的列（例如在 Excel 手動加的）用內容判斷是否重複
const fingerprint = (t) => [t.date, t.type, t.categoryName, t.currency, t.amount, t.note || ''].join('\u0001');

/** 匯入：依 id 去重（沒有 id 就比對內容）；分類依「類型＋名稱」對應，沒有就新建。 */
export function importRecords(records) {
  const ids = new Set(state.transactions.map((t) => t.id));
  const prints = new Set(state.transactions.map(fingerprint));
  let added = 0;
  let skipped = 0;
  for (const r of records) {
    const id = isSafeId(r.id) ? r.id : null; // 格式不對的 id 當成沒有 id，重複匯入才擋得住
    if (id ? ids.has(id) : prints.has(fingerprint(r))) { skipped++; continue; }
    const c = categoryFor(r.type, r.categoryName);
    const rec = { ...r, id: id || uid(), categoryId: c.id, categoryName: c.name };
    state.transactions.push(rec);
    ids.add(rec.id);
    prints.add(fingerprint(rec));
    added++;
  }
  save();
  return { added, skipped };
}

// ---------- meta ----------

export function setMeta(patch) {
  Object.assign(state.meta, patch);
  save();
}

// ---------- 外觀 ----------

// 只屬於這支手機的偏好：存在獨立的鍵，不進帳本與備份。index.html 的啟動腳本也讀這個鍵
const THEME_KEY = 'pocket-ledger.theme';

/** 'light'、'dark'，其他情況（沒設定、無效值、讀不到）都是 'auto'＝跟隨系統 */
export function getTheme() {
  try {
    const v = localStorage.getItem(THEME_KEY);
    return v === 'light' || v === 'dark' ? v : 'auto';
  } catch {
    return 'auto'; // 儲存空間不能用：跟隨系統，不影響開啟 App
  }
}

export function setTheme(theme) {
  if (theme === 'auto') localStorage.removeItem(THEME_KEY);
  else localStorage.setItem(THEME_KEY, theme);
}

// ---------- 預算 ----------

/** 設定每月總預算；amount 為 null 表示取消。 */
export function setTotalBudget(amount) {
  state.budgets.total = amount > 0 ? amount : null;
  save();
}

/** 設定某分類的每月預算；amount 為 null 表示取消。 */
export function setCategoryBudget(categoryId, amount) {
  if (amount > 0) state.budgets.byCategory[categoryId] = amount;
  else delete state.budgets.byCategory[categoryId];
  save();
}

/** 目前有效的分類預算（排除已刪除的分類），依分類清單順序。 */
export function activeCategoryBudgets() {
  return activeCategories('expense')
    .filter((c) => state.budgets.byCategory[c.id] > 0)
    .map((c) => ({ category: c, limit: state.budgets.byCategory[c.id] }));
}

// ---------- 完整備份（JSON：紀錄＋分類＋預算＋偏好） ----------

export const BACKUP_APP = 'pocket-ledger';
export const BACKUP_VERSION = 1;

/** 產生完整備份物件。匯率快取、備份時間等只跟這支手機有關的資料不放進去。 */
export function exportBackup() {
  return {
    app: BACKUP_APP,
    backupVersion: BACKUP_VERSION,
    exportedAt: new Date().toISOString(),
    categories: state.categories,
    budgets: state.budgets,
    settings: { sortMode: state.meta.sortMode ?? null, rangeMode: state.meta.rangeMode ?? null },
    transactions: state.transactions,
  };
}

/** 檢查是不是本 App 的完整備份；不是就丟出看得懂的錯誤。 */
export function validateBackup(data) {
  if (!data || data.app !== BACKUP_APP) throw new Error('這不是口袋記帳本的備份檔');
  if (!(data.backupVersion <= BACKUP_VERSION)) throw new Error('備份檔版本比 App 新，請先更新 App');
  if (!Array.isArray(data.categories) || !Array.isArray(data.transactions)) throw new Error('備份檔內容不完整');
  return data;
}

/**
 * 從完整備份還原。
 * - 分類：依 id、再依「類型＋名稱」對應到這支手機的分類；名稱、顏色、刪除狀態、順序以備份為準。
 *   這支手機才有、且有紀錄的分類保留在後面（顏色和備份撞到就改用沒用過的）；沒用過的直接移除。
 * - 預算、排序偏好：以備份為準（分類 id 會換成對應後的 id）。
 * - 紀錄：合併，依 id（沒有 id 就比內容）略過重複。
 */
/** 備份裡的一個分類 → 乾淨的分類物件；格式不對回傳 null（略過） */
function cleanCategory(bc) {
  if (!bc || !TYPES.includes(bc.type) || typeof bc.name !== 'string' || !bc.name.trim()) return null;
  const name = bc.name.trim();
  const color = Number.isInteger(bc.color) && bc.color >= 1 && bc.color <= SLOT_COUNT ? bc.color : null;
  return { id: bc.id, type: bc.type, name, color, icon: safeIcon(bc.icon, bc.type, name), archived: bc.archived === true };
}

/** 備份裡的一筆紀錄 → 乾淨的紀錄（台幣金額重算）；格式不對回傳 null（略過） */
function cleanTransaction(t) {
  if (!t || !TYPES.includes(t.type) || !Object.hasOwn(CURRENCIES, t.currency)) return null;
  if (!isValidLocalDate(t.date)) return null;
  if (!isValidMinor(t.amount)) return null;
  const rate = t.currency === 'USD' ? Number(t.rate) : null;
  if (t.currency === 'USD' && !isValidRate(rate)) return null;
  return {
    id: isSafeId(t.id) ? t.id : null,
    type: t.type,
    categoryId: t.categoryId,
    categoryName: typeof t.categoryName === 'string' && t.categoryName.trim() ? t.categoryName.trim() : '其他',
    currency: t.currency,
    amount: t.amount,
    rate,
    twd: toTwd(t.amount, t.currency, rate),
    date: t.date,
    note: typeof t.note === 'string' ? t.note.trim() : '',
    createdAt: isValidTimestamp(t.createdAt) ? t.createdAt : `${t.date}T00:00:00.000Z`,
  };
}

/** 依「類型＋名稱」找分類（優先找沒刪除的）；沒有就新建。 */
function categoryFor(type, name) {
  let c = state.categories.find((x) => x.type === type && x.name === name && !x.archived)
    || state.categories.find((x) => x.type === type && x.name === name);
  if (!c) {
    c = { id: uid(), type, name, color: nextColor(type), icon: iconFor(type, name), archived: false };
    state.categories.push(c);
  }
  return c;
}

/** 全部成功才算數：中途出錯就回到呼叫前的狀態。 */
export function restoreBackup(raw) {
  const data = validateBackup(raw);
  const before = JSON.stringify(state);
  try {
    return applyBackup(data);
  } catch (e) {
    state = JSON.parse(before);
    throw e;
  }
}

function applyBackup(data) {
  const idMap = new Map(); // 備份的分類 id → 這支手機的分類 id
  const restored = [];
  const taken = new Set(); // 已經配對過的分類 id：同一個分類不能被兩個備份分類共用
  let invalid = 0;
  for (const item of data.categories) {
    const bc = cleanCategory(item);
    if (!bc) { invalid++; continue; }
    const local = state.categories.find((c) => c.id === bc.id && c.type === bc.type && !taken.has(c.id))
      || state.categories.find((c) => !taken.has(c.id) && c.type === bc.type && c.name === bc.name);
    let id = local ? local.id : bc.id;
    // 備份裡 id 格式不對或重複，或這支手機的另一個分類（類型不同）已經用了這個 id
    if (!isSafeId(id) || taken.has(id) || (!local && categoryById(id))) id = uid();
    taken.add(id);
    if (isSafeId(bc.id) && !idMap.has(bc.id)) idMap.set(bc.id, id);
    restored.push({ ...bc, id });
  }
  const restoredIds = new Set(restored.map((c) => c.id));
  // 這支手機才有的分類：有紀錄的保留，沒用過的（例如新手機的預設分類）移除，避免重複雜亂
  const used = new Set(state.transactions.map((t) => t.categoryId));
  const extras = state.categories.filter((c) => !restoredIds.has(c.id) && used.has(c.id));
  state.categories = [...restored, ...extras];
  // 這支手機才有的分類：顏色若和備份的撞到，改用沒用過的
  for (const c of extras) {
    if (c.type !== 'expense' || c.color == null || c.archived) continue;
    const clash = state.categories.some((x) => x !== c && x.type === 'expense' && !x.archived && x.color === c.color);
    if (clash) { c.color = null; c.color = nextColor('expense'); }
  }

  const validAmount = isValidMinor;
  const byCategory = {};
  for (const [id, amount] of Object.entries(data.budgets?.byCategory || {})) {
    const to = idMap.get(id);
    if (to && validAmount(amount)) byCategory[to] = amount;
  }
  state.budgets = { total: validAmount(data.budgets?.total) ? data.budgets.total : null, byCategory };
  // 只接受清單裡的選項（用 hasOwn，"toString" 這類原型上的名稱不算）
  if (Object.hasOwn(SORT_MODES, data.settings?.sortMode ?? '')) state.meta.sortMode = data.settings.sortMode;
  if (Object.hasOwn(RANGE_MODES, data.settings?.rangeMode ?? '')) state.meta.rangeMode = data.settings.rangeMode;
  migrate();

  const ids = new Set(state.transactions.map((t) => t.id));
  const prints = new Set(state.transactions.map(fingerprint));
  let added = 0;
  let skipped = 0;
  for (const item of data.transactions) {
    const rec = cleanTransaction(item);
    if (!rec) { invalid++; continue; }
    // 分類對不到（或類型不同）就依「類型＋名稱」找，沒有就新建
    let c = categoryById(idMap.get(rec.categoryId));
    if (!c || c.type !== rec.type) c = categoryFor(rec.type, rec.categoryName);
    rec.categoryId = c.id;
    if (rec.id ? ids.has(rec.id) : prints.has(fingerprint(rec))) { skipped++; continue; }
    if (!rec.id) rec.id = uid();
    state.transactions.push(rec);
    ids.add(rec.id);
    prints.add(fingerprint(rec));
    added++;
  }
  // 分類名稱以備份為準：這支手機原有紀錄的分類名稱也跟著同步（和 renameCategory 一樣）
  for (const t of state.transactions) {
    const c = categoryById(t.categoryId);
    if (c) t.categoryName = c.name;
  }
  save();
  return { added, skipped, invalid, categories: restored.length };
}

// ---------- 開啟密碼 ----------

export const security = () => state.security;

/** 設定或關閉密碼（record 為 null＝關閉） */
export function setPinRecord(record) {
  pinCounters = null;
  state.security.pin = record;
  state.security.failed = 0;
  state.security.lockedUntil = 0;
  save();
}

export function setRelockAfter(ms) {
  state.security.relockAfterMs = ms;
  save();
}

/** 寫入輸錯次數；存不進去（例如空間已滿）也要在記憶體裡算數，而且不丟錯 */
function savePinCounters(failed, lockedUntil) {
  pinCounters = { failed, lockedUntil };
  Object.assign(state.security, pinCounters);
  try {
    save();
  } catch (e) {
    // save() 退回舊內容時已經套回 pinCounters；這裡不往外丟，密碼對了才解得開
    console.warn('輸錯次數無法儲存', e?.name);
  }
}

/** 記錄一次輸錯；回傳新的 failed 次數。lockedUntil 由呼叫端依 lockoutMs 設定。 */
export function recordPinFailure(lockedUntil) {
  const failed = (Number(state.security.failed) || 0) + 1;
  savePinCounters(failed, lockedUntil(failed));
  return failed;
}

export function resetPinFailures() {
  if (!state.security.failed && !state.security.lockedUntil) return;
  savePinCounters(0, 0);
}

/** 忘記密碼：清除這支手機上的所有記帳資料（之後可用完整備份還原）。 */
export function eraseAll() {
  // 連同資料損毀時另存的 `${KEY}.corrupt-…` 一起清掉，不留下任何舊帳
  const keys = [];
  for (let i = 0; i < localStorage.length; i++) {
    const k = localStorage.key(i);
    if (k === KEY || k?.startsWith(`${KEY}.`)) keys.push(k);
  }
  for (const k of keys) localStorage.removeItem(k);
  state = null;
  pinCounters = null;
}

/** 資料大小（位元組，UTF-16 字元數 × 2 的近似值） */
export function storageBytes() {
  return (localStorage.getItem(KEY) || '').length * 2;
}
