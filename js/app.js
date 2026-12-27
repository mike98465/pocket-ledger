import {
  CURRENCIES, parseAmount, formatMoney, formatMinor, minorToInput, toTwd,
  localDate, monthKey, shiftMonth, monthSummary, toCsv, fromCsv, needsBackupReminder, draftProblem,
  SORT_MODES, sortItems, isDateSort, budgetStatus, budgetCrossing, monthSpending, BUDGET_WARN_RATIO,
  periodSummary, periodRange, periodLabel, RANGE_MODES, evalExpression, hasOperator, applyKey, dropDecimals, suggestTitles, filterByCategory, searchTransactions, latestMonth, visibleCategories,
  dateRangeSummary, normalizeDateRange, dateRangeLabel, isValidRate, isValidLocalDate, swipeDirection,
} from './core.js';
import * as store from './store.js';
import {
  PIN_LENGTH, MAX_FREE_ATTEMPTS, RELOCK_OPTIONS, hashPin, verifyPin, lockoutMs, shouldRelock, lockOnLoad,
} from './lock.js';

const RATE_URL = 'https://open.er-api.com/v6/latest/USD';
const RATE_MAX_AGE = 6 * 3600 * 1000;
const APP_VERSION = 'v30'; // 要和 sw.js 的 VERSION 一致（有測試檢查）

const $screen = document.getElementById('screen');
const $sheet = document.getElementById('sheet');
const $toast = document.getElementById('toast');
const $file = document.getElementById('file-input');

// ---------- 工具 ----------

const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const seriesColor = (cat) => (cat?.color ? `var(--series-${cat.color})` : 'var(--series-none)');
// 分類圖示（取代彩色圓點）；圓餅圖仍用顏色區分扇形
const catIcon = (cat) => `<span class="cat-ic" aria-hidden="true">${esc(cat?.icon || store.DEFAULT_ICON)}</span>`;
const iconOf = (categoryId) => catIcon(store.categoryById(categoryId));
const WEEK = ['日', '一', '二', '三', '四', '五', '六'];
const ICON = {
  back: '<svg viewBox="0 0 24 24"><path d="M15 5l-7 7 7 7"/></svg>',
  fwd: '<svg viewBox="0 0 24 24"><path d="M9 5l7 7-7 7"/></svg>',
  del: '<svg viewBox="0 0 24 24"><path d="M9 6h11v12H9l-6-6z"/><path d="M12.5 9.5l5 5M17.5 9.5l-5 5"/></svg>',
};

let toastTimer;
/** level：''（一般）、'warn'（快用完）、'over'（超支）。預算提醒停留久一點。 */
function toast(msg, level = '') {
  $toast.textContent = msg;
  $toast.className = `toast show ${level}`;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => $toast.classList.remove('show'), level ? 5000 : 2200);
}

function clearToast() {
  clearTimeout(toastTimer);
  $toast.textContent = '';
  $toast.className = 'toast';
}

function reportError(e) {
  console.error(e);
  const quota = e?.name === 'QuotaExceededError';
  toast(quota ? '儲存空間不足，請先匯出備份' : e?.message || '發生錯誤');
}

/** 執行會寫入資料的動作（可以是 async），出錯時告訴使用者 */
function safe(fn) {
  try {
    fn()?.catch?.(reportError);
  } catch (e) {
    reportError(e);
  }
}

function dayLabel(dateStr) {
  const [y, m, d] = dateStr.split('-').map(Number);
  const wd = WEEK[new Date(y, m - 1, d).getDay()];
  const today = localDate();
  const now = new Date();
  const yest = localDate(new Date(now.getFullYear(), now.getMonth(), now.getDate() - 1)); // 用日曆的前一天
  const prefix = dateStr === today ? '今天 · ' : dateStr === yest ? '昨天 · ' : '';
  const year = y === new Date().getFullYear() ? '' : `${y}年`;
  return `${prefix}${year}${m}月${d}日 週${wd}`;
}

// ---------- 匯率 ----------

const RATE_TIMEOUT = 8000;
let rateRequest = null; // 進行中的匯率請求：同時只發一個，其他呼叫共用

/** 上次抓到的匯率；沒有或內容不合理就是 null */
function cachedRate() {
  const r = store.get().meta.rate;
  return isValidRate(r?.value) ? r : null;
}

/** 實際上網抓（同時只發一個）；失敗回傳 null */
function requestRate() {
  if (!rateRequest) rateRequest = fetchRate().finally(() => { rateRequest = null; });
  return rateRequest;
}

async function ensureRate() {
  const cached = cachedRate();
  if (cached && Date.now() - cached.fetchedAt < RATE_MAX_AGE) return cached;
  return (await requestRate()) ?? cached; // 沒網路或逾時：用上次的
}

async function fetchRate() {
  const ctl = new AbortController();
  const timer = setTimeout(() => ctl.abort(), RATE_TIMEOUT);
  try {
    const res = await fetch(RATE_URL, { cache: 'no-store', signal: ctl.signal });
    const data = await res.json();
    const value = data?.rates?.TWD;
    if (data.result !== 'success' || !isValidRate(value)) throw new Error('bad rate');
    const rate = { value: Math.round(value * 10000) / 10000, fetchedAt: Date.now(), updatedAt: data.time_last_update_utc };
    store.setMeta({ rate });
    return rate;
  } catch (e) {
    console.warn('匯率取得失敗', e?.name); // 只記錯誤種類，不含金額
    return null;
  } finally {
    clearTimeout(timer);
  }
}

// ---------- 分頁 ----------

const ui = {
  tab: 'record',
  month: monthKey(localDate()),
  focusCat: null,
  query: '', // 統計頁搜尋字；只留在記憶體，換頁保留、重開 App 清空
  catsExpanded: false, // 記帳頁分類是否展開（預設只顯示 3 排）
};

function setTab(tab) {
  ui.tab = tab;
  document.querySelectorAll('.tab').forEach((b) => {
    if (b.dataset.tab === tab) b.setAttribute('aria-current', 'page');
    else b.removeAttribute('aria-current');
  });
  render();
  window.scrollTo(0, 0);
}

document.querySelector('.tabbar').addEventListener('click', (e) => {
  const b = e.target.closest('.tab');
  if (b) setTab(b.dataset.tab);
});

function render() {
  if (ui.tab === 'record') renderRecord();
  else if (ui.tab === 'stats') renderStats();
  else renderSettings();
}

// ---------- 記帳畫面 ----------

const draft = {
  type: 'expense',
  currency: 'TWD',
  input: '',
  catByType: {},
  date: localDate(),
  note: '',
  rate: null, // 數字；null 表示還沒拿到
  rateEdited: false,
};

function draftCategoryId() {
  const list = store.activeCategories(draft.type);
  const id = draft.catByType[draft.type];
  return list.some((c) => c.id === id) ? id : list[0]?.id;
}

// 金額欄可以輸入算式（120+35），以計算結果為準
function draftAmount() {
  return evalExpression(draft.input, draft.currency).minor;
}

/** 算式顯示：數字加千分位，運算符號前後留空 */
function formatExpression(expr) {
  return expr.replace(/\d+(?:\.\d*)?/g, (n) => {
    const [i, f] = n.split('.');
    return Number(i).toLocaleString('en-US') + (f !== undefined ? '.' + f : '');
  }).replace(/([+−×÷])/g, ' $1 ');
}

/** 金額顯示：輸入中的數字或算式；是算式就多一行計算結果或錯誤（記帳頁和編輯面板共用） */
function amountHtml(input, type, currency) {
  const display = input ? formatExpression(input) : '0';
  const isExpr = hasOperator(input);
  const { minor, error } = evalExpression(input, currency);
  return `
        <div class="amount num ${input ? type : 'empty'} ${isExpr ? 'expr' : display.length > 12 ? 'xlong' : display.length > 9 ? 'long' : ''}" aria-live="polite">
          <span class="cur">${CURRENCIES[currency].symbol}</span>${display}
        </div>
        ${isExpr ? `<div class="expr-result num ${error ? 'bad' : ''}">${minor != null ? `= ${formatMoney(minor, currency)}` : error}</div>` : ''}`;
}

/** 計算機鍵盤（記帳頁和編輯面板共用），按鍵規則在 core.js 的 applyKey */
function keypadHtml(currency) {
  return `
      <div class="keypad">
        ${[['1', '2', '3', '÷'], ['4', '5', '6', '×'], ['7', '8', '9', '−'], ['.', '0', 'del', '+']].flat().map((k) => {
          if (k === 'del') return `<button class="key" data-key="del" aria-label="刪除">${ICON.del}</button>`;
          if (k === '.') return `<button class="key" data-key="." ${currency === 'TWD' ? 'disabled aria-label="台幣不用小數點"' : 'aria-label="小數點"'}>.</button>`;
          if ('+−×÷'.includes(k)) return `<button class="key op" data-key="${k}" aria-label="${{ '+': '加', '−': '減', '×': '乘', '÷': '除' }[k]}">${k}</button>`;
          return `<button class="key num" data-key="${k}">${k}</button>`;
        }).join('')}
      </div>`;
}

/** 項目建議：沒打字＝這個分類最近 3 個；有打字＝全部紀錄中相似的 */
function suggestionsHtml() {
  const list = suggestTitles(store.get().transactions, {
    type: draft.type, categoryId: draftCategoryId(), query: draft.note,
  });
  if (!list.length) return '';
  return `<span class="suggest-label">${draft.note.trim() ? '相似' : '最近'}</span>` + list.map((x, i) => `
    <button class="suggest-chip" data-suggest="${i}">
      ${iconOf(x.categoryId)}<span class="s-title">${esc(x.title)}</span><span class="s-amt num">${formatMinor(x.amount, x.currency)}</span>
    </button>`).join('');
}
let lastSuggestions = [];
function refreshSuggestions() {
  lastSuggestions = suggestTitles(store.get().transactions, { type: draft.type, categoryId: draftCategoryId(), query: draft.note });
  const box = $screen.querySelector('.suggest');
  if (box) box.innerHTML = suggestionsHtml();
}

function draftIssue() {
  return draftProblem({
    amount: draftAmount(), title: draft.note, categoryId: draftCategoryId(),
    currency: draft.currency, rate: draft.rate,
  });
}

function canSave() {
  return draftIssue() == null;
}

/** 記帳頁的匯率說明文字 */
function rateText(amt) {
  if (!draft.rate) return '取得匯率中…';
  const twd = amt ? ` · ≈ ${formatMoney(toTwd(amt, 'USD', draft.rate), 'TWD')}` : '';
  return `匯率 ${draft.rate}${draft.rateEdited ? '（自訂）' : ''}${twd}`;
}

/** 匯率回來後的局部更新（不整頁重畫） */
function refreshRateLine() {
  const span = $screen.querySelector('.rate-line span');
  if (!span || draft.currency !== 'USD') return;
  const amt = draftAmount();
  span.textContent = rateText(amt);
  const line = $screen.querySelector('.budget-line');
  if (line && draft.type === 'expense') line.outerHTML = budgetHint(amt) || '';
  updateSaveButton();
}

// 打字時不重畫整個畫面（避免鍵盤收起），只更新儲存鈕
function updateSaveButton() {
  const btn = $screen.querySelector('[data-act="save"]');
  if (!btn) return;
  btn.disabled = !canSave();
  btn.textContent = draftIssue() ?? '儲存';
}

function renderRecord() {
  const s = store.get();
  const showBanner = needsBackupReminder({ txCount: s.transactions.length, ...s.meta });
  const catId = draftCategoryId();
  const catView = visibleCategories(store.activeCategories(draft.type), catId, ui.catsExpanded);
  const amt = draftAmount();
  lastSuggestions = suggestTitles(s.transactions, { type: draft.type, categoryId: catId, query: draft.note });

  $screen.innerHTML = `
    <div class="record">
      ${showBanner ? `
        <div class="card banner" role="alert">
          <p>已經超過 30 天沒備份了。資料只存在這支手機，建議現在匯出一份。</p>
          <button class="act" data-act="backup">匯出</button>
          <button class="close" data-act="dismiss" aria-label="稍後提醒">✕</button>
        </div>` : ''}
      <div class="record-top">
        <div class="seg" role="group" aria-label="收支">
          <button data-type="expense" aria-pressed="${draft.type === 'expense'}">支出</button>
          <button data-type="income" aria-pressed="${draft.type === 'income'}">收入</button>
        </div>
        <div class="seg" role="group" aria-label="幣別">
          <button data-cur="TWD" aria-pressed="${draft.currency === 'TWD'}">TWD</button>
          <button data-cur="USD" aria-pressed="${draft.currency === 'USD'}">USD</button>
        </div>
      </div>

      <div class="card amount-box">
        ${amountHtml(draft.input, draft.type, draft.currency)}
        ${draft.currency === 'USD' ? `
          <div class="rate-line num">
            <span>${rateText(amt)}</span>
            <button data-act="edit-rate">修改</button>
          </div>` : ''}
        ${draft.type === 'expense' ? budgetHint(amt) : ''}
      </div>

      <div class="meta-row">
        <label class="title-input"><input type="text" id="d-note" placeholder="${draft.type === 'expense' ? '例如：麥當勞' : '例如：VOO 股息'}" value="${esc(draft.note)}" maxlength="40" enterkeyhint="done" aria-label="項目（必填）" required aria-required="true"></label>
        <label class="date-input"><input type="date" id="d-date" value="${esc(draft.date)}" max="9999-12-31" aria-label="日期"></label>
      </div>
      <div class="suggest" aria-label="項目建議">${suggestionsHtml()}</div>

      ${keypadHtml(draft.currency)}
      <!-- 分類放在計算機鍵盤下面、儲存鈕上面 -->
      <div class="cats" role="group" aria-label="分類">
        ${catView.list.map((c) => `
          <button class="cat" data-cat="${esc(c.id)}" aria-pressed="${c.id === catId}">
            ${catIcon(c)}${esc(c.name)}
          </button>`).join('')}
        ${catView.hasMore ? `<button class="cat cat-more" data-act="toggle-cats" aria-expanded="${ui.catsExpanded}">
            ${ui.catsExpanded ? '收合 ▴' : `更多 ${catView.hidden} ▾`}
          </button>` : ''}
      </div>
      <button class="save" data-act="save" ${canSave() ? '' : 'disabled'}>${draftIssue() ?? '儲存'}</button>
    </div>`;

  if (draft.currency === 'USD' && !draft.rateEdited) {
    ensureRate().then((r) => {
      if (r && !draft.rateEdited && draft.rate !== r.value) {
        draft.rate = r.value;
        // 只更新匯率那一行、預算提示和儲存鈕：整頁重畫會讓正在打字的項目欄收起鍵盤
        if (ui.tab === 'record') refreshRateLine();
      } else if (!r && !draft.rate && ui.tab === 'record') {
        const line = $screen.querySelector('.rate-line span');
        if (line) line.textContent = '無法取得匯率，請按「修改」手動輸入';
      }
    });
  }
}

function pressKey(k) {
  draft.input = applyKey(draft.input, k, draft.currency);
  renderRecord();
}

$screen.addEventListener('click', (e) => {
  if (ui.tab !== 'record') return;
  const t = e.target.closest('button');
  if (!t) return;
  if (t.dataset.key) return pressKey(t.dataset.key);
  if (t.dataset.type) { draft.type = t.dataset.type; return renderRecord(); }
  if (t.dataset.cur) {
    if (t.dataset.cur !== draft.currency) {
      draft.currency = t.dataset.cur;
      // 台幣不能有小數：切換時把小數拿掉
      if (draft.currency === 'TWD') draft.input = dropDecimals(draft.input);
    }
    return renderRecord();
  }
  if (t.dataset.cat) {
    draft.catByType[draft.type] = t.dataset.cat;
    ui.catsExpanded = false; // 選好就收回 3 排
    return renderRecord();
  }
  if (t.dataset.suggest != null) {
    const x = lastSuggestions[Number(t.dataset.suggest)];
    if (!x) return;
    draft.note = x.title;
    const cat = store.categoryById(x.categoryId);
    if (cat && !cat.archived && cat.type === draft.type) draft.catByType[draft.type] = cat.id;
    // 只帶入項目名稱與分類；金額每次可能不同，由使用者自己輸入
    return renderRecord();
  }
  const act = t.dataset.act;
  if (act === 'edit-rate') {
    const v = prompt('1 美元 = 多少新台幣？', draft.rate ?? '');
    if (v == null) return;
    const n = Math.round(Number(v) * 10000) / 10000;
    if (!isValidRate(n)) return toast('匯率格式不對');
    draft.rate = n;
    draft.rateEdited = true;
    return renderRecord();
  }
  if (act === 'save') return saveDraft();
  if (act === 'backup') return exportFull();
  if (act === 'toggle-cats') { ui.catsExpanded = !ui.catsExpanded; return renderRecord(); }
  if (act === 'dismiss') return safe(() => { store.setMeta({ lastDismissAt: Date.now() }); renderRecord(); });
});

$screen.addEventListener('input', (e) => {
  if (ui.tab !== 'record') return;
  if (e.target.id === 'd-note') {
    draft.note = e.target.value;
    updateSaveButton();
    refreshSuggestions();
  }
  if (e.target.id === 'd-date' && e.target.value) draft.date = e.target.value;
});

// ---------- 預算 ----------

const PCT = (r) => `${Math.round(r * 100)}%`;

/** 記帳畫面上的一行：記完這筆後，分類預算／總預算還剩多少。 */
function budgetHint(amt) {
  const s = store.get();
  const catId = draftCategoryId();
  const catLimit = s.budgets.byCategory[catId];
  if (!s.budgets.total && !catLimit) return '';
  const extra = amt && (draft.currency === 'TWD' || draft.rate > 0) ? toTwd(amt, draft.currency, draft.rate) : 0;
  const spent = monthSpending(s.transactions, monthKey(draft.date));
  const parts = [];
  let worst = 'ok';
  const add = (label, used, limit) => {
    const st = budgetStatus(used + extra, limit);
    if (!st) return;
    if (st.level === 'over' || (st.level === 'warn' && worst === 'ok')) worst = st.level;
    parts.push(st.level === 'over'
      ? `${label}超支 ${formatMoney(-st.remaining, 'TWD')}`
      : `${label}剩 ${formatMoney(st.remaining, 'TWD')}`);
  };
  add(esc(store.categoryById(catId)?.name || ''), spent.byCategory[catId] || 0, catLimit);
  add('總預算', spent.total, s.budgets.total);
  const icon = worst === 'ok' ? '' : '⚠️ ';
  return `<div class="budget-line num ${worst}">${icon}${extra ? '記完後 ' : '本月 '}${parts.join(' · ')}</div>`;
}

/** 存檔後檢查：這筆有沒有讓預算跨過 80% 或 100%。有就回傳提醒文字與等級。 */
function budgetAlert(rec, before) {
  if (rec.type !== 'expense') return null;
  const s = store.get();
  const after = monthSpending(s.transactions, monthKey(rec.date));
  const checks = [
    [rec.categoryName, before.byCategory[rec.categoryId] || 0, after.byCategory[rec.categoryId] || 0, s.budgets.byCategory[rec.categoryId]],
    ['總預算', before.total, after.total, s.budgets.total],
  ];
  const lines = [];
  let level = null;
  for (const [name, b, a, limit] of checks) {
    const crossed = budgetCrossing(b, a, limit);
    if (!crossed) continue;
    if (crossed === 'over') {
      level = 'over';
      lines.push(`${name}已超支 ${formatMoney(a - limit, 'TWD')}（預算 ${formatMoney(limit, 'TWD')}）`);
    } else {
      level = level || 'warn';
      lines.push(`${name}已用 ${PCT(a / limit)}，剩 ${formatMoney(limit - a, 'TWD')}`);
    }
  }
  const month = monthKey(rec.date) === monthKey(localDate()) ? '' : `${Number(rec.date.slice(5, 7))}月 `;
  return level ? { level, text: `⚠️ ${month}${lines.join('\n')}` } : null;
}

/** 統計頁的預算卡片：每個預算一條進度條，顏色＋文字一起標示狀態（不只靠顏色）。 */
function budgetCard(key) {
  const s = store.get();
  const spent = monthSpending(s.transactions, key);
  const rows = [];
  if (s.budgets.total) rows.push({ name: '總預算', used: spent.total, limit: s.budgets.total, icon: '' });
  for (const { category, limit } of store.activeCategoryBudgets()) {
    rows.push({ name: category.name, used: spent.byCategory[category.id] || 0, limit, icon: catIcon(category) });
  }
  if (!rows.length) return '';
  const label = { ok: '', warn: '⚠️ 快用完', over: '⛔ 超支' };
  return `
    <h2>本月預算</h2>
    <div class="card budget-card">
      ${rows.map((r) => {
        const st = budgetStatus(r.used, r.limit);
        return `
        <div class="budget-row ${st.level}">
          <div class="budget-top">
            <span class="name">${r.icon}${esc(r.name)}</span>
            <span class="num nums">${formatMinor(r.used, 'TWD')} / ${formatMinor(r.limit, 'TWD')}</span>
          </div>
          <div class="bar" role="progressbar" aria-label="${esc(r.name)}預算" aria-valuemin="0" aria-valuemax="100" aria-valuenow="${Math.min(Math.round(st.ratio * 100), 100)}">
            <span style="width:${Math.min(st.ratio, 1) * 100}%"></span>
          </div>
          <div class="budget-foot num">
            <span class="status">${label[st.level]}</span>
            <span>${st.level === 'over' ? `超出 ${formatMoney(-st.remaining, 'TWD')}` : `剩 ${formatMoney(st.remaining, 'TWD')}（已用 ${PCT(st.ratio)}）`}</span>
          </div>
        </div>`;
      }).join('')}
    </div>`;
}

/** 詢問預算金額。回傳 undefined＝不變（取消或輸入錯誤）、null＝取消預算、數字＝新預算。 */
function askBudget(title, current) {
  const v = prompt(`${title}（新台幣，留空＝不設定）`, current ? String(current) : '');
  if (v == null) return undefined;
  if (!v.trim()) return null;
  const n = parseAmount(v, 'TWD');
  if (n == null) { toast('請輸入正整數金額'); return undefined; }
  return n;
}

function saveDraft() {
  if (!canSave()) return;
  safe(() => {
    const before = monthSpending(store.get().transactions, monthKey(draft.date));
    const rec = store.addTransaction({
      type: draft.type,
      currency: draft.currency,
      amount: draftAmount(),
      rate: draft.rate,
      categoryId: draftCategoryId(),
      date: draft.date,
      note: draft.note,
    });
    draft.input = '';
    draft.note = '';
    if (draft.rateEdited) {
      // 自訂匯率只用到這次儲存，之後回到自動匯率
      draft.rateEdited = false;
      draft.rate = cachedRate()?.value ?? null;
    }
    const saved = `已記錄 ${rec.note || rec.categoryName} ${formatMoney(rec.amount, rec.currency)}`;
    const warning = budgetAlert(rec, before);
    if (warning) {
      navigator.vibrate?.([30, 60, 30]);
      toast(`${saved}
${warning.text}`, warning.level);
    } else {
      navigator.vibrate?.(10);
      toast(saved);
    }
    renderRecord();
    setTimeout(reloadIfIdle, 1500); // 有新版就趁現在換
  });
}

// ---------- 統計畫面 ----------

function donutSvg(byCategory, total, colorOf, label) {
  const R = 80;
  const W = 22;
  const C = 2 * Math.PI * R;
  const GAP = byCategory.length > 1 ? 2 : 0; // 區塊間 2px 間隙
  let offset = 0;
  const segs = byCategory.map((c) => {
    const len = (c.twd / total) * C;
    const dash = Math.max(len - GAP, 0.5);
    const el = `<circle class="donut-seg ${ui.focusCat === c.categoryId ? 'on' : ''}" data-focus="${esc(c.categoryId)}"
      cx="100" cy="100" r="${R}" fill="none" stroke="${colorOf(c.categoryId)}" stroke-width="${W}"
      stroke-dasharray="${dash} ${C - dash}" stroke-dashoffset="${-offset}"
      transform="rotate(-90 100 100)"><title>${esc(c.name)} ${formatMoney(c.twd, 'TWD')}</title></circle>`;
    offset += len;
    return el;
  });
  return `<svg viewBox="0 0 200 200" role="img" aria-label="${label}分類圓餅圖">
    <circle cx="100" cy="100" r="${R}" fill="none" stroke="var(--fill)" stroke-width="${W}"/>
    ${segs.join('')}</svg>`;
}

/** 明細的一列。showDate：依金額排序時在標題下方標出日期。 */
function txRow(t, showDate) {
  const [y, m, d] = t.date.split('-').map(Number);
  return `
    <button class="tx" data-tx="${esc(t.id)}">
      <span class="tx-icon" aria-hidden="true">${esc(store.categoryById(t.categoryId)?.icon || store.DEFAULT_ICON)}</span>
      <span class="body">
        <div class="title-line">
          <span class="title">${esc(t.note || t.categoryName)}</span>
          ${t.note ? `<span class="chip">${esc(t.categoryName)}</span>` : ''}
        </div>
        ${showDate ? `<div class="when num">${y === new Date().getFullYear() ? '' : `${y}/`}${m}/${d}</div>` : ''}
      </span>
      <span class="money num">
        <div class="main ${t.type}">${t.type === 'income' ? '+' : '-'}${formatMoney(t.amount, t.currency)}</div>
        ${t.currency === 'USD' ? `<div class="sub">≈ ${formatMoney(t.twd, 'TWD')} · @${esc(t.rate)}</div>` : ''}
      </span>
    </button>`;
}

/**
 * 搜尋欄只在進入統計頁時建立一次，之後只換它上面的期間和下面的內容：重建輸入框會打斷注音選字、收起鍵盤。
 * keepPeriod：打字時不重畫期間按鈕。選字到一半去點期間，選字會先結束並觸發搜尋，按鈕若被換掉那一下就點空了。
 */
function renderStats({ keepPeriod = false } = {}) {
  if (!$screen.querySelector('#stats-q')) {
    $screen.innerHTML = `
      <div id="stats-period"></div>
      <div class="card search-box">
        <input type="search" id="stats-q" value="${esc(ui.query)}" placeholder="搜尋這段期間的項目" autocomplete="off" enterkeyhint="search" aria-label="搜尋這段期間的項目">
        <button type="button" data-clear-search aria-label="清除搜尋">清除</button>
      </div>
      <div id="stats-body"></div>`;
  }
  const s = store.get();
  // 圓餅圖順序 = 分類清單順序（「其他」最後），顏色跟分類走
  const orderOf = (type) => {
    const list = s.categories.filter((c) => c.type === type);
    return [...list.filter((c) => c.name !== '其他'), ...list.filter((c) => c.name === '其他')];
  };
  const ordered = [...orderOf('expense'), ...orderOf('income')];
  // 圓餅圖看支出還是收入（記住選擇）
  const chartType = s.meta.chartType === 'income' ? 'income' : 'expense';
  const chartWord = chartType === 'income' ? '收入' : '支出';
  const rangeMode = Object.hasOwn(RANGE_MODES, s.meta.rangeMode ?? '') ? s.meta.rangeMode : '1';
  // 最遠可以看到這個月；有日期在未來的紀錄就到那個月（不然那些紀錄看不到也刪不掉）
  const lastMonth = latestMonth(s.transactions, monthKey(localDate()));
  if (rangeMode === 'all' || ui.month > lastMonth) ui.month = lastMonth;
  // 自訂：用日曆選的起訖日期（含頭尾）；其他：以月為單位
  const custom = rangeMode === 'custom';
  const cr = custom ? normalizeDateRange(s.meta.customStart, s.meta.customEnd, localDate()) : null;
  const range = custom ? null : periodRange(rangeMode, ui.month, s.transactions);
  // 搜尋時，合計和明細都只算這段期間內符合的紀錄（沒有搜尋字就是全部）
  const searching = ui.query.trim() !== '';
  const found = searchTransactions(s.transactions, ui.query);
  const sum = custom
    ? dateRangeSummary(found, cr.start, cr.end, ordered)
    : periodSummary(found, range.startKey, range.endKey, ordered);
  const isThisMonth = ui.month >= lastMonth;
  const single = !custom && range.months === 1 && rangeMode !== 'all';
  const title = custom ? dateRangeLabel(cr.start, cr.end, new Date().getFullYear()) : periodLabel(range.startKey, range.endKey);
  const periodWord = single ? '這個月' : '這段期間';
  if (ui.focusCat && store.categoryById(ui.focusCat)?.type !== chartType) ui.focusCat = null;
  const chartList = chartType === 'income' ? sum.incomeByCategory : sum.byCategory;
  const chartTotal = chartType === 'income' ? sum.income : sum.expense;
  // 支出分類的顏色跟著分類；收入分類沒有固定顏色，依分類清單順序輪流取色
  const incomeSlot = new Map(orderOf('income').map((c, i) => [c.id, (i % store.SLOT_COUNT) + 1]));
  const colorOf = (id) => (chartType === 'income'
    ? (incomeSlot.has(id) ? `var(--series-${incomeSlot.get(id)})` : 'var(--series-none)')
    : seriesColor(store.categoryById(id)));
  const focus = chartList.find((c) => c.categoryId === ui.focusCat);
  const focusCat = ui.focusCat ? store.categoryById(ui.focusCat) : null;
  // 點了支出分類：明細只列出這段期間該分類的支出（搜尋時不套用，清除搜尋後恢復）
  const filtered = filterByCategory(sum.items, searching ? null : ui.focusCat);

  const sortMode = Object.hasOwn(SORT_MODES, s.meta.sortMode ?? '') ? s.meta.sortMode : 'newest';
  const sorted = sortItems(filtered.items, sortMode);
  // 依日期排序時按天分組；依金額排序時是一整串清單
  const days = [];
  if (isDateSort(sortMode)) {
    for (const t of sorted) {
      let d = days[days.length - 1];
      if (!d || d.date !== t.date) days.push((d = { date: t.date, items: [], net: 0 }));
      d.items.push(t);
      d.net += t.type === 'income' ? t.twd : -t.twd;
    }
  }

  if (!keepPeriod) $screen.querySelector('#stats-period').innerHTML = `
    <div class="month-nav">
      <h1 class="${single ? '' : 'long'}">${title}</h1>
      ${rangeMode === 'all' || custom ? '' : `
      <div class="arrows">
        <button class="icon-btn" data-month="-1" aria-label="上一段期間">${ICON.back}</button>
        <button class="icon-btn" data-month="1" aria-label="下一段期間" ${isThisMonth ? 'disabled' : ''}>${ICON.fwd}</button>
      </div>`}
    </div>
    <div class="seg range-seg" role="group" aria-label="時間區間">
      ${Object.entries(RANGE_MODES).map(([k, label]) => `<button data-range="${k}" aria-pressed="${k === rangeMode}">${label}</button>`).join('')}
    </div>
    ${custom ? `
    <div class="card custom-range" role="group" aria-label="自訂日期區間">
      <label><span>從</span><input type="date" id="range-start" value="${esc(cr.start)}" max="9999-12-31" aria-label="開始日期"></label>
      <label><span>到</span><input type="date" id="range-end" value="${esc(cr.end)}" max="9999-12-31" aria-label="結束日期"></label>
    </div>` : ''}
  `;

  const sortPicker = `
      <label class="sort-picker">
        <span class="sr-only">排序</span>
        <select id="sort-mode" aria-label="明細排序">
          ${Object.entries(SORT_MODES).map(([k, label]) => `<option value="${k}" ${k === sortMode ? 'selected' : ''}>${label}</option>`).join('')}
        </select>
      </label>`;
  const sumPart = (type, word) => (sum[type] ? `<span>${word} <b class="${type}">${formatMoney(sum[type], 'TWD')}</b></span>` : '');
  const top = searching ? `
    <div class="list-head search-head">
      <div class="search-sum num" role="status">
        <span>${title}</span><span>${filtered.count} 筆</span>${sumPart('expense', '支出')}${sumPart('income', '收入')}
      </div>
      ${sortPicker}
    </div>` : `
    <div class="tiles">
      <div class="card tile"><div class="label">收入 NT$</div><div class="value num" style="--len:${formatMinor(sum.income, 'TWD').length};color:var(--income)">${formatMinor(sum.income, 'TWD')}</div></div>
      <div class="card tile"><div class="label">支出 NT$</div><div class="value num" style="--len:${formatMinor(sum.expense, 'TWD').length};color:var(--expense)">${formatMinor(sum.expense, 'TWD')}</div></div>
      <div class="card tile"><div class="label">結餘 NT$</div><div class="value num" style="--len:${formatMinor(Math.abs(sum.balance), 'TWD').length + (sum.balance < 0 ? 1 : 0)};color:${sum.balance < 0 ?'var(--expense)' : 'var(--income)'}">${sum.balance < 0 ? '-' : ''}${formatMinor(Math.abs(sum.balance), 'TWD')}</div></div>
    </div>

    ${single ? budgetCard(ui.month) : ''}

    <div class="list-head">
      <h2>${chartWord}分類（點類別可篩選明細）</h2>
      <div class="seg chart-seg" role="group" aria-label="看支出或收入分類">
        <button data-chart="expense" aria-pressed="${chartType === 'expense'}">支出</button>
        <button data-chart="income" aria-pressed="${chartType === 'income'}">收入</button>
      </div>
    </div>
    <div class="card chart-card">
      ${chartTotal ? `
        <div class="donut-wrap ${focus ? 'focused' : ''}">
          ${donutSvg(chartList, chartTotal, colorOf, chartWord)}
          <div class="donut-center">
            <div class="c-label">${focus ? esc(focus.name) : `總${chartWord}`}</div>
            <div class="c-value num">${formatMoney(focus ? focus.twd : chartTotal, 'TWD')}</div>
            ${focus ? `<div class="c-sub num">${Math.round((focus.twd / chartTotal) * 100)}%</div>` : ''}
          </div>
        </div>
        <ul class="legend">
          ${chartList.map((c) => `
            <li class="${ui.focusCat === c.categoryId ? 'on' : ''}">
              <button type="button" data-focus="${esc(c.categoryId)}" aria-pressed="${ui.focusCat === c.categoryId}">
                <span class="swatch" style="background:${colorOf(c.categoryId)}"></span>
                <span class="name">${iconOf(c.categoryId)}${esc(c.name)}</span>
                <span class="pct num">${((c.twd / chartTotal) * 100).toFixed(0)}%</span>
                <span class="amt num">${formatMoney(c.twd, 'TWD')}</span>
              </button>
            </li>`).join('')}
        </ul>` : `<div class="empty-state">${periodWord}還沒有${chartWord}</div>`}
    </div>

    <div class="list-head">
      <h2>明細（點一筆可以修改）</h2>
      ${sortPicker}
    </div>
    ${focusCat ? `
      <div class="card filter-bar" role="status">
        <span class="f-label">${catIcon(focusCat)}<b>${esc(focusCat.name)}</b></span>
        <span class="f-sum num">${filtered.count} 筆 · <span style="color:var(--${chartType})">${formatMoney(filtered.total, 'TWD')}</span></span>
        <button class="f-clear" data-clear-filter aria-label="取消篩選，顯示全部">✕ 顯示全部</button>
      </div>` : ''}`;
  const emptyText = searching
    ? `${title}找不到「${esc(ui.query.trim())}」<br>${rangeMode === 'all' ? '已經找過全部期間，可以換個關鍵字' : '可以換期間再找，例如「全部」'}`
    : focusCat ? `${periodWord}沒有「${esc(focusCat.name)}」的${chartWord}` : `${periodWord}還沒有紀錄。到「記帳」記第一筆吧！`;

  $screen.querySelector('#stats-body').innerHTML = `${top}
    ${!sorted.length ? `<div class="card empty-state">${emptyText}</div>`
      : isDateSort(sortMode) ? days.map((d) => `
      <div class="day-head"><span>${dayLabel(d.date)}</span><span class="num" style="color:${d.net < 0 ? 'var(--expense)' : 'var(--income)'}">${d.net >= 0 ? '+' : ''}${formatMoney(d.net, 'TWD')}</span></div>
      <div class="card list">${d.items.map((t) => txRow(t, false)).join('')}</div>`).join('')
      : `<div class="card list" style="margin-top:6px">${sorted.map((t) => txRow(t, true)).join('')}</div>`}
  `;
}

$screen.addEventListener('change', (e) => {
  if (ui.tab === 'settings' && e.target.id === 'relock') {
    store.setRelockAfter(Number(e.target.value));
    toast(`離開 ${RELOCK_OPTIONS[e.target.value]}${e.target.value === '0' ? '' : '後'}就要重新輸入密碼`);
  }
});

// 自訂區間：用日曆選了開始或結束日期（清空就維持原本的日期）
$screen.addEventListener('change', (e) => {
  if (ui.tab !== 'stats' || (e.target.id !== 'range-start' && e.target.id !== 'range-end')) return;
  const start = $screen.querySelector('#range-start')?.value;
  const end = $screen.querySelector('#range-end')?.value;
  const old = normalizeDateRange(store.get().meta.customStart, store.get().meta.customEnd, localDate());
  const r = normalizeDateRange(start || old.start, end || old.end, localDate());
  store.setMeta({ customStart: r.start, customEnd: r.end }); // 記住選擇
  renderStats();
});

$screen.addEventListener('change', (e) => {
  if (ui.tab !== 'stats' || e.target.id !== 'sort-mode') return;
  store.setMeta({ sortMode: e.target.value }); // 記住選擇
  renderStats();
});

// 搜尋：選字中（isComposing）先不找，選完由 compositionend 補上
function onSearch(e) {
  if (e.target.id !== 'stats-q' || e.isComposing) return;
  ui.query = e.target.value;
  renderStats({ keepPeriod: true });
}
$screen.addEventListener('input', onSearch);
$screen.addEventListener('compositionend', onSearch);
$screen.addEventListener('keydown', (e) => {
  // 按搜尋鍵收起鍵盤看結果。Safari 按 Enter 選字時 isComposing 是 false，要另外看 keyCode 229
  if (e.target.id === 'stats-q' && e.key === 'Enter' && !e.isComposing && e.keyCode !== 229) e.target.blur();
});

$screen.addEventListener('click', (e) => {
  if (ui.tab !== 'stats') return;
  if (e.target.closest('[data-clear-search]')) {
    const q = $screen.querySelector('#stats-q');
    q.blur(); // 先結束還沒選完的字，不然清掉後又跑回來
    q.value = '';
    ui.query = '';
    renderStats();
    if (e.detail === 0) q.focus(); // 用鍵盤或 VoiceOver 按：按鈕會消失，把焦點放回搜尋欄
    return;
  }
  const m = e.target.closest('[data-month]');
  if (m) { shiftPeriod(Number(m.dataset.month)); return; }
  const r = e.target.closest('[data-range]');
  if (r) {
    store.setMeta({ rangeMode: r.dataset.range }); // 記住選擇；分類篩選保留
    ui.month = monthKey(localDate());
    return renderStats();
  }
  if (e.target.closest('[data-clear-filter]')) { ui.focusCat = null; return renderStats(); }
  const ch = e.target.closest('[data-chart]');
  if (ch) {
    store.setMeta({ chartType: ch.dataset.chart }); // 記住選擇；切換時取消分類篩選
    ui.focusCat = null;
    return renderStats();
  }
  const f = e.target.closest('[data-focus]');
  if (f) {
    ui.focusCat = ui.focusCat === f.dataset.focus ? null : f.dataset.focus;
    renderStats();
    // 用鍵盤或 VoiceOver 按圖例（detail 為 0）：重畫後把焦點放回同一列
    if (e.detail === 0 && f.matches('button')) $screen.querySelector(`.legend button[data-focus="${CSS.escape(f.dataset.focus)}"]`)?.focus();
    const fc = store.categoryById(ui.focusCat);
    if (fc) toast(`明細只顯示「${fc.name}」的${fc.type === 'income' ? '收入' : '支出'}`);
    return;
  }
  const tx = e.target.closest('[data-tx]');
  if (tx) {
    $screen.querySelector('#stats-q').blur(); // 不然關閉面板時焦點回到搜尋欄，手機鍵盤又跳出來
    openEditor(tx.dataset.tx);
  }
});

// 左右滑動換月份（只看單指；是不是捲動由 swipeDirection 判斷）
let swipePoints = null;
const touchPoint = (t) => ({ x: t.clientX, y: t.clientY });
$screen.addEventListener('touchstart', (e) => {
  // 在搜尋欄裡橫拖是移動游標，不換期間
  swipePoints = ui.tab === 'stats' && e.touches.length === 1 && e.target.id !== 'stats-q' ? [touchPoint(e.touches[0])] : null;
}, { passive: true });
$screen.addEventListener('touchmove', (e) => {
  if (e.touches.length > 1) swipePoints = null;
  swipePoints?.push(touchPoint(e.touches[0]));
}, { passive: true });
$screen.addEventListener('touchcancel', () => { swipePoints = null; }, { passive: true });
$screen.addEventListener('touchend', (e) => {
  if (!swipePoints) return;
  const dir = swipeDirection([...swipePoints, touchPoint(e.changedTouches[0])]);
  swipePoints = null;
  if (dir) shiftPeriod(dir);
}, { passive: true });

/** 往前／往後移動一整段區間（「全部」不能移動；不能超過這個月，或最晚一筆紀錄的月份） */
function shiftPeriod(dir) {
  const mode = Object.hasOwn(RANGE_MODES, store.get().meta.rangeMode ?? '') ? store.get().meta.rangeMode : '1';
  if (mode === 'all' || mode === 'custom') return; // 自訂區間用日曆改日期，不左右滑動
  const next = shiftMonth(ui.month, dir * Number(mode));
  const lastMonth = latestMonth(store.get().transactions, monthKey(localDate()));
  if (dir > 0 && ui.month >= lastMonth) return;
  ui.month = next > lastMonth ? lastMonth : next;
  renderStats();
}

/** 打開面板並回到最上面：三種面板共用同一個元素，會留著上一個面板的捲動位置 */
function openSheet() {
  $sheet.showModal();
  $sheet.scrollTop = 0;
}

// ---------- 分類選擇 ----------

/** 跳出分類清單讓使用者挑（顯示每個分類的紀錄筆數）；回傳選到的分類，取消回傳 null */
function pickCategory(title, list, count) {
  return new Promise((resolve) => {
    $sheet.innerHTML = `
      <div class="sheet-inner">
        <div class="sheet-head">
          <button type="button" data-pick-act="cancel">取消</button>
          <h3 tabindex="-1" autofocus>${esc(title)}</h3>
          <span style="width:2em"></span>
        </div>
        <div class="card group">
          ${list.map((c) => `
            <button type="button" class="row" data-pick-cat="${esc(c.id)}">
              ${catIcon(c)}<span class="grow">${esc(c.name)}</span><span class="detail num">${count(c.id)} 筆</span>
            </button>`).join('')}
        </div>
      </div>`;
    const done = (v) => { $sheet.onclick = null; $sheet.onclose = null; if ($sheet.open) $sheet.close(); resolve(v); };
    $sheet.onclick = (e) => {
      const p = e.target.closest('[data-pick-cat]');
      if (p) return done(store.categoryById(p.dataset.pickCat) || null);
      if (e.target.closest('[data-pick-act="cancel"]') || e.target === $sheet) done(null);
    };
    $sheet.onclose = () => resolve(null);
    $sheet.onchange = null;
    openSheet();
  });
}

// ---------- 圖示選擇 ----------

/** 跳出圖示格子讓使用者挑；回傳選到的圖示，取消回傳 null */
function pickIcon(title, current) {
  return new Promise((resolve) => {
    $sheet.innerHTML = `
      <div class="sheet-inner">
        <div class="sheet-head">
          <button type="button" data-icon-act="cancel">取消</button>
          <h3 tabindex="-1" autofocus>${esc(title)}</h3>
          <span style="width:2em"></span>
        </div>
        <div class="card icon-grid">
          ${store.ICON_CHOICES.map((ic) => `<button type="button" class="icon-cell ${ic === current ? 'on' : ''}" data-icon-pick="${ic}">${ic}</button>`).join('')}
        </div>
      </div>`;
    const done = (v) => { $sheet.onclick = null; $sheet.onclose = null; if ($sheet.open) $sheet.close(); resolve(v); };
    $sheet.onclick = (e) => {
      const p = e.target.closest('[data-icon-pick]');
      if (p) return done(p.dataset.iconPick);
      if (e.target.closest('[data-icon-act="cancel"]') || e.target === $sheet) done(null);
    };
    $sheet.onclose = () => resolve(null);
    $sheet.onchange = null;
    openSheet();
  });
}

// ---------- 編輯面板 ----------

let editorSeq = 0; // 每開一次編輯面板加一；非同步回來時用來確認還是同一個面板

function openEditor(id) {
  const t = store.get().transactions.find((x) => x.id === id);
  if (!t) return;
  const seq = ++editorSeq;
  const e = { ...t };
  // 還沒存檔的輸入內容（金額可以是算式）：重畫面板時照原樣放回去，存檔時才檢查
  e._amt = minorToInput(t.amount, t.currency);
  e._rate = String(t.rate ?? '');
  let untouched = true; // 還沒按過鍵盤：第一個數字會取代原金額

  const amountField = () => amountHtml(e._amt, e.type, e.currency)
    + (e._amt ? '' : '<div class="expr-result bad">請輸入金額</div>');

  const draw = () => {
    const cats = store.activeCategories(e.type);
    const current = store.categoryById(e.categoryId);
    const options = [...cats];
    if (current && current.type === e.type && !cats.includes(current)) options.unshift(current); // 已刪除的分類仍可保留
    if (!options.some((c) => c.id === e.categoryId)) e.categoryId = options[0]?.id;
    $sheet.innerHTML = `
      <div class="sheet-inner">
        <div class="sheet-head">
          <button type="button" data-act="close">取消</button>
          <h3 tabindex="-1" autofocus>修改紀錄</h3>
          <button type="button" class="primary" data-act="save">儲存</button>
        </div>
        <div class="seg" role="group" aria-label="收支">
          <button type="button" data-type="expense" aria-pressed="${e.type === 'expense'}">支出</button>
          <button type="button" data-type="income" aria-pressed="${e.type === 'income'}">收入</button>
        </div>
        <div class="card group">
          <label class="field"><span>幣別</span>
            <select id="e-cur"><option ${e.currency === 'TWD' ? 'selected' : ''}>TWD</option><option ${e.currency === 'USD' ? 'selected' : ''}>USD</option></select>
          </label>
          <div class="field"><span>金額</span><div id="e-amt">${amountField()}</div></div>
        </div>
        ${keypadHtml(e.currency)}
        <div class="card group">
          ${e.currency === 'USD' ? `<label class="field"><span>匯率</span>
            <input id="e-rate" class="num" inputmode="decimal" value="${esc(e._rate)}" placeholder="1 USD = ? TWD"></label>` : ''}
          <label class="field"><span>分類</span>
            <select id="e-cat">${options.map((c) => `<option value="${esc(c.id)}" ${c.id === e.categoryId ? 'selected' : ''}>${esc(c.icon || '')} ${esc(c.name)}${c.archived ? '（已刪除）' : ''}</option>`).join('')}</select>
          </label>
          <label class="field"><span>日期</span><input id="e-date" type="date" value="${esc(e.date)}" max="9999-12-31"></label>
          <label class="field"><span>項目</span><input id="e-note" value="${esc(e.note)}" maxlength="40" placeholder="必填" required></label>
        </div>
        <button type="button" class="danger-btn" data-act="delete">刪除這筆</button>
      </div>`;
  };

  const readForm = () => {
    e.currency = $sheet.querySelector('#e-cur').value;
    e.categoryId = $sheet.querySelector('#e-cat').value;
    e.date = $sheet.querySelector('#e-date').value;
    e.note = $sheet.querySelector('#e-note').value;
    const r = $sheet.querySelector('#e-rate');
    if (r) e._rate = r.value;
  };

  $sheet.onclick = (ev) => {
    const b = ev.target.closest('button');
    if (!b) {
      if (ev.target === $sheet) $sheet.close(); // 點背景關閉
      return;
    }
    if (b.dataset.key) {
      e._amt = applyKey(e._amt, b.dataset.key, e.currency, untouched);
      untouched = false;
      // 只更新金額：重畫整個面板會弄丟其他欄位還沒存的內容
      $sheet.querySelector('#e-amt').innerHTML = amountField();
      return;
    }
    if (b.dataset.type) {
      readForm();
      e.type = b.dataset.type;
      return draw();
    }
    const act = b.dataset.act;
    if (act === 'close') return $sheet.close();
    if (act === 'delete') {
      if (!confirm(`確定刪除這筆 ${t.note || t.categoryName} ${formatMoney(t.amount, t.currency)}？`)) return;
      return safe(() => { store.deleteTransaction(t.id); $sheet.close(); toast('已刪除'); render(); });
    }
    if (act === 'save') {
      readForm();
      const { minor: amount, error } = evalExpression(e._amt, e.currency);
      if (amount == null) return toast(error || '請輸入金額');
      if (!e.note.trim()) {
        $sheet.querySelector('#e-note').focus();
        return toast('項目不能空白');
      }
      let rate = null;
      if (e.currency === 'USD') {
        rate = Number(e._rate);
        if (!isValidRate(rate)) return toast('請輸入有效匯率');
      }
      if (!isValidLocalDate(e.date)) return toast('請選擇有效的日期');
      safe(() => {
        store.updateTransaction(t.id, {
          type: e.type, currency: e.currency, amount, rate,
          categoryId: e.categoryId, date: e.date, note: e.note,
        });
        $sheet.close();
        toast('已更新');
        render();
      });
    }
  };

  $sheet.onchange = async (ev) => {
    if (ev.target.id !== 'e-cur') return;
    readForm();
    // 換幣別：金額欄位保留使用者輸入；換成 TWD 去掉小數
    if (e.currency === 'TWD') e._amt = dropDecimals(e._amt);
    draw();
    if (e.currency !== 'USD' || e._rate) return;
    const r = await ensureRate();
    // 等匯率期間，面板可能已關閉、換成別筆紀錄，或使用者已自己填匯率：這些情況都不動畫面
    if (seq !== editorSeq || !$sheet.open || !r) return;
    const input = $sheet.querySelector('#e-rate');
    if (input && !input.value) {
      input.value = r.value;
      e._rate = String(r.value);
    }
  };

  draw();
  openSheet();
}

// ---------- 設定畫面 ----------

const THEMES = { auto: '自動', light: '淺色', dark: '深色' };
// open：展開中的區塊。每次操作都整頁重畫，所以要記住；只留在記憶體，重新開啟 App 就恢復收合
const settingsUi = { catType: 'expense', open: { budgets: false, cats: false } };

function renderSettings() {
  const sec = store.security();
  const s = store.get();
  const cats = store.activeCategories(settingsUi.catType);
  const last = s.meta.lastBackupAt ? new Date(s.meta.lastBackupAt).toLocaleDateString('zh-TW') : '從未備份';
  const rate = s.meta.rate;
  const theme = store.getTheme();
  $screen.innerHTML = `
    <h1>設定</h1>

    <h2>每月預算</h2>
    <div class="card group">
      <button class="row" data-budget="total">
        <span class="grow">總預算</span>
        <span class="detail num">${s.budgets.total ? formatMoney(s.budgets.total, 'TWD') : '未設定'}</span>
        <span class="link">設定</span>
      </button>
      <details data-fold="budgets" ${settingsUi.open.budgets ? 'open' : ''}>
        <summary class="row"><span class="grow">各分類預算</span></summary>
        ${store.activeCategories('expense').map((c) => `
        <button class="row" data-budget="${esc(c.id)}">
          ${catIcon(c)}
          <span class="grow">${esc(c.name)}</span>
          <span class="detail num">${s.budgets.byCategory[c.id] ? formatMoney(s.budgets.byCategory[c.id], 'TWD') : '未設定'}</span>
          <span class="link">設定</span>
        </button>`).join('')}
      </details>
    </div>
    <p class="foot">每個月套用同一組預算，美金支出換算成台幣計算。用到 ${PCT(BUDGET_WARN_RATIO)} 時提醒快用完，超過預算時提醒超支；記帳畫面會顯示還剩多少。</p>

    <h2>外觀</h2>
    <div class="seg" role="group" aria-label="外觀">
      ${Object.entries(THEMES).map(([k, label]) => `<button data-look="${k}" aria-pressed="${k === theme}">${label}</button>`).join('')}
    </div>
    <p class="foot">「自動」會跟隨 iPhone 的外觀；要隨時間切換，請在 iPhone「設定 → 螢幕顯示與亮度」開啟「自動」。</p>

    <h2>備份</h2>
    <div class="card group">
      <button class="row action" data-act="backup-full">匯出完整備份（含分類、預算、設定）</button>
      <button class="row action" data-act="import">從備份還原</button>
      <button class="row action" data-act="export">匯出 CSV（給 Excel 看，只有紀錄）</button>
      <div class="row"><span class="grow">上次完整備份</span><span class="detail">${last}</span></div>
      <div class="row"><span class="grow">紀錄筆數</span><span class="detail num">${s.transactions.length}</span></div>
    </div>
    <p class="foot">資料只存在這支 iPhone 的這個 App 裡。換手機或刪除 App 前，請先「匯出完整備份」存到「檔案」或雲端硬碟，新手機用「從備份還原」選那個 .json 檔即可。<br>還原時：紀錄會合併（重複的略過）；分類、預算、排序以備份為準。也可以選 CSV 檔，只匯入紀錄。</p>

    <h2>安全性</h2>
    <div class="card group">
      ${sec.pin ? `
        <div class="row"><span class="grow">開啟密碼</span><span class="detail">已開啟</span></div>
        <label class="row"><span class="grow">離開多久後要重新輸入</span>
          <select id="relock" class="row-select">
            ${Object.entries(RELOCK_OPTIONS).map(([ms, label]) => `<option value="${ms}" ${Number(ms) === sec.relockAfterMs ? 'selected' : ''}>${label}</option>`).join('')}
          </select>
        </label>
        <button class="row action" data-act="pin-change">變更密碼</button>
        <button class="row" data-act="pin-off"><span class="del">關閉開啟密碼</span></button>`
      : `<button class="row action" data-act="pin-on">開啟密碼（${PIN_LENGTH} 位數字）</button>`}
    </div>
    <p class="foot">開啟後，打開 App、或離開一段時間再回來，都要輸入密碼。這是「畫面鎖」：能擋住拿到你解鎖手機的人，但資料本身沒有加密。<b>忘記密碼只能清除這支手機的資料，再用完整備份還原</b>，請記得定期備份。</p>

    <h2>匯率</h2>
    <div class="card group">
      <div class="row"><span class="grow">1 USD</span><span class="detail num">${rate ? `${rate.value} TWD` : '尚未取得'}</span></div>
      <button class="row action" data-act="refresh-rate">重新抓取匯率</button>
    </div>
    <p class="foot">${rate ? `資料更新：${esc(rate.updatedAt || '')}<br>` : ''}匯率來源：<a href="https://www.exchangerate-api.com" target="_blank" rel="noopener">Rates By Exchange Rate API</a>（每日更新）。每筆美金紀錄會存下當時的匯率，之後匯率變動不影響舊帳。</p>

    <h2>資料存放位置</h2>
    <div class="card group">
      <div class="row"><span class="grow">執行方式</span><span class="detail">${isStandalone() ? '主畫面 App ✓' : 'Safari 分頁 ⚠️'}</span></div>
      <div class="row"><span class="grow">資料所屬網址</span><span class="detail">${esc(location.host + location.pathname.replace(/index\.html$/, ''))}</span></div>
      <div class="row"><span class="grow">資料大小</span><span class="detail num">${(store.storageBytes() / 1024).toFixed(1)} KB · ${s.transactions.length} 筆</span></div>
      <div class="row"><span class="grow">儲存狀態</span><span class="detail" id="persist">檢查中…</span></div>
    </div>
    <p class="foot">${isStandalone()
      ? '資料存在 iPhone 系統替這個主畫面 App 單獨保留的網頁儲存空間（和 Safari 分開），不會出現在「檔案」App，也不會上傳到任何伺服器。<b>刪除主畫面上的圖示會一併刪除資料</b>，刪除前請先匯出完整備份。'
      : '你現在是用 Safari 分頁開啟，這裡的資料和主畫面 App 是<b>分開的兩份</b>，而且可能被系統清除。請改用主畫面上的「記帳本」圖示開啟。'}</p>

    <details data-fold="cats" ${settingsUi.open.cats ? 'open' : ''}>
    <summary class="card row"><h2 class="grow">分類管理</h2><span class="detail num">${store.activeCategories('expense').length + store.activeCategories('income').length} 個</span></summary>
    <div class="seg" role="group" aria-label="分類類型" style="margin:8px 0">
      <button data-ctype="expense" aria-pressed="${settingsUi.catType === 'expense'}">支出分類</button>
      <button data-ctype="income" aria-pressed="${settingsUi.catType === 'income'}">收入分類</button>
    </div>
    <div class="card group">
      ${cats.map((c) => `
        <div class="row">
          <button class="icon-pick" data-icon="${esc(c.id)}" aria-label="更換「${esc(c.name)}」的圖示">${esc(c.icon || store.DEFAULT_ICON)}</button>
          <span class="grow">${esc(c.name)}</span>
          <button class="link" data-rename="${esc(c.id)}">改名</button>
          <button class="link" data-merge="${esc(c.id)}">合併</button>
          <button class="del" data-archive="${esc(c.id)}">刪除</button>
        </div>`).join('')}
      <button class="row action" data-act="add-cat">＋ 新增分類</button>
    </div>
    <p class="foot">刪除分類後，舊紀錄會保留原本的分類名稱。「合併」會把紀錄全部移到另一個分類，再移除原分類。「其他」永遠排在最後。</p>
    </details>

    <h2>關於</h2>
    <div class="card group">
      <div class="row"><span class="grow">版本</span><span class="detail">${APP_VERSION}</span></div>
    </div>
  `;
  const $persist = document.getElementById('persist');
  if (!navigator.storage?.persisted) $persist.textContent = '不支援檢查';
  else navigator.storage.persisted().then((p) => {
    $persist.textContent = p ? '已鎖定，不會被系統清除' : '一般（建議加入主畫面使用）';
  });
}

/** 分類增減後重畫：上方「各分類預算」若展開也會增減一列，補上捲動差距，畫面才不會跳 */
function renderCategoryChange() {
  const top = () => $screen.querySelector('[data-fold="cats"]').getBoundingClientRect().top;
  const before = top();
  renderSettings();
  window.scrollBy(0, top() - before);
}

// toggle 事件不會冒泡，要在捕捉階段接
$screen.addEventListener('toggle', (e) => {
  const key = e.target.dataset.fold;
  if (key) settingsUi.open[key] = e.target.open;
}, true);

$screen.addEventListener('click', async (e) => {
  if (ui.tab !== 'settings') return;
  const b = e.target.closest('button');
  if (!b) return;
  if (b.dataset.look) {
    return safe(() => { store.setTheme(b.dataset.look); applyTheme(b.dataset.look); renderSettings(); });
  }
  if (b.dataset.ctype) { settingsUi.catType = b.dataset.ctype; return renderSettings(); }
  if (b.dataset.rename) {
    const c = store.categoryById(b.dataset.rename);
    const name = prompt('新的分類名稱', c.name);
    if (name == null) return;
    return safe(() => { store.renameCategory(c.id, name); renderSettings(); });
  }
  if (b.dataset.merge) {
    const c = store.categoryById(b.dataset.merge);
    const s = store.get();
    const count = (id) => s.transactions.filter((t) => t.categoryId === id).length;
    const targets = store.activeCategories(c.type).filter((x) => x.id !== c.id);
    if (!targets.length) return toast('沒有其他分類可以合併');
    const to = await pickCategory(`「${c.name}」要合併到哪個分類？`, targets, count);
    if (!to) return;
    const n = count(c.id);
    if (!confirm(`把「${c.name}」的 ${n} 筆紀錄移到「${to.name}」，並移除「${c.name}」？`)) return;
    return safe(() => {
      store.mergeCategory(c.id, to.id);
      toast(`已合併：${n} 筆紀錄移到「${to.name}」`);
      renderCategoryChange();
    });
  }
  if (b.dataset.archive) {
    const c = store.categoryById(b.dataset.archive);
    if (!confirm(`刪除分類「${c.name}」？舊紀錄會保留這個名稱。`)) return;
    return safe(() => { store.archiveCategory(c.id); renderCategoryChange(); });
  }
  const act = b.dataset.act;
  if (act === 'pin-on') {
    if (await setupPin()) { toast('已開啟密碼'); markUnlocked(); }
    return renderSettings();
  }
  if (act === 'pin-change') {
    if (!(await verifyCurrentPin())) return;
    if (await setupPin()) toast('已變更密碼');
    markUnlocked();
    return renderSettings();
  }
  if (act === 'pin-off') {
    if (!(await verifyCurrentPin())) return;
    store.setPinRecord(null);
    toast('已關閉開啟密碼');
    return renderSettings();
  }
  if (b.dataset.budget) {
    const isTotal = b.dataset.budget === 'total';
    const c = isTotal ? null : store.categoryById(b.dataset.budget);
    const cur = isTotal ? store.get().budgets.total : store.get().budgets.byCategory[c.id];
    const v = askBudget(isTotal ? '每月總預算' : `「${c.name}」每月預算`, cur);
    if (v === undefined) return;
    return safe(() => {
      if (isTotal) store.setTotalBudget(v);
      else store.setCategoryBudget(c.id, v);
      toast(v ? `已設定 ${formatMoney(v, 'TWD')}` : '已取消預算');
      renderSettings();
    });
  }
  if (act === 'add-cat') {
    const name = prompt(settingsUi.catType === 'expense' ? '新增支出分類' : '新增收入分類');
    if (name == null) return;
    let added = false;
    safe(() => { store.addCategory(settingsUi.catType, name); added = true; });
    if (!added) return;
    const c = store.activeCategories(settingsUi.catType).find((x) => x.name === name.trim());
    const icon = await pickIcon(`「${c.name}」要用哪個圖示？`, c.icon);
    if (icon) safe(() => store.setCategoryIcon(c.id, icon));
    return renderCategoryChange();
  }
  if (b.dataset.icon) {
    const c = store.categoryById(b.dataset.icon);
    const icon = await pickIcon(`「${c.name}」要用哪個圖示？`, c.icon);
    if (icon) safe(() => { store.setCategoryIcon(c.id, icon); renderSettings(); });
    return;
  }
  if (act === 'export') return exportCsv();
  if (act === 'backup-full') return exportFull();
  if (act === 'import') { $file.value = ''; return $file.click(); }
  if (act === 'refresh-rate') {
    const r = await requestRate();
    const old = cachedRate();
    if (r) toast(`1 USD = ${r.value} TWD`);
    else toast(old ? `抓取匯率失敗，仍使用舊匯率 ${old.value}` : '無法連線，請稍後再試', 'warn');
    if (!draft.rateEdited && r) draft.rate = r.value;
    if (ui.tab === 'settings') renderSettings(); // 等待期間可能已換到別頁
    return;
  }
});

// ---------- 匯出／匯入 ----------

/** 把檔案交給 iPhone 的分享面板（可「儲存到檔案」）；不支援就直接下載。使用者取消回傳 false。 */
async function saveFile(name, text, mime) {
  const blob = new Blob([text], { type: `${mime};charset=utf-8` });
  const file = new File([blob], name, { type: mime });
  try {
    if (navigator.canShare?.({ files: [file] })) {
      await navigator.share({ files: [file], title: name });
    } else {
      const url = URL.createObjectURL(blob);
      const a = Object.assign(document.createElement('a'), { href: url, download: name });
      document.body.append(a);
      a.click();
      a.remove();
      setTimeout(() => URL.revokeObjectURL(url), 10000);
    }
    return true;
  } catch (err) {
    if (err?.name !== 'AbortError') toast('匯出失敗：' + (err?.message || err));
    return false;
  }
}

/** 完整備份（JSON）：紀錄＋分類＋預算＋偏好，換手機用這個還原。 */
async function exportFull() {
  const s = store.get();
  const ok = await saveFile(`記帳完整備份-${localDate()}.json`, JSON.stringify(store.exportBackup(), null, 1), 'application/json');
  if (!ok) return;
  safe(() => {
    store.setMeta({ lastBackupAt: Date.now() });
    toast(`已匯出完整備份（${s.transactions.length} 筆紀錄＋設定）`);
    render();
  });
}

/** CSV：給 Excel 看，只有紀錄（不算完整備份，不更新「上次備份」）。 */
async function exportCsv() {
  const s = store.get();
  if (!s.transactions.length) return toast('還沒有紀錄可以匯出');
  const ok = await saveFile(`記帳紀錄-${localDate()}.csv`, toCsv(s.transactions), 'text/csv');
  if (ok) toast(`已匯出 ${s.transactions.length} 筆（CSV 不含設定）`);
}

$file.addEventListener('change', () => safe(async () => {
  const f = $file.files?.[0];
  if (!f) return;
  let text;
  try {
    text = await f.text();
  } catch (e) {
    console.error(e);
    return toast('無法讀取這個檔案');
  }
  if (/\.json$/i.test(f.name) || text.trimStart().startsWith('{')) return restoreFromJson(text);
  const { records, errors } = fromCsv(text);
  if (!records.length) return toast(errors[0] || '沒有可匯入的資料');
  const msg = `找到 ${records.length} 筆紀錄${errors.length ? `，另有 ${errors.length} 列格式錯誤會略過` : ''}。要匯入嗎？（重複的會自動略過）`;
  if (!confirm(msg)) return;
  safe(() => {
    const { added, skipped } = store.importRecords(records);
    toast(`匯入 ${added} 筆${skipped ? `，略過重複 ${skipped} 筆` : ''}`);
    if (errors.length) console.warn(errors);
    render();
  });
}));

function restoreFromJson(text) {
  let data;
  try {
    data = store.validateBackup(JSON.parse(text));
  } catch (e) {
    return toast(e instanceof SyntaxError ? '檔案損毀，無法讀取' : e.message);
  }
  const when = data.exportedAt ? new Date(data.exportedAt).toLocaleString('zh-TW', { dateStyle: 'medium', timeStyle: 'short' }) : '不明時間';
  const budgetCount = Object.keys(data.budgets?.byCategory || {}).length + (data.budgets?.total ? 1 : 0);
  const msg = `從 ${when} 的完整備份還原？\n\n`
    + `・紀錄 ${data.transactions.length} 筆：和目前的合併，重複的略過\n`
    + `・分類 ${data.categories.length} 個、預算 ${budgetCount} 項、排序偏好：改成備份的設定`;
  if (!confirm(msg)) return;
  safe(() => {
    const { added, skipped, invalid } = store.restoreBackup(data);
    toast(`還原完成：新增 ${added} 筆${skipped ? `，略過重複 ${skipped} 筆` : ''}${invalid ? `，格式錯誤略過 ${invalid} 筆` : ''}，設定已套用`);
    render();
  });
}

// ---------- 關掉放大手勢 ----------
// iOS 不一定遵守 viewport 的 user-scalable=no，所以再攔截兩指縮放（Safari 專有的 gesture 事件）
// 與多指 touchmove。按兩下放大由 CSS touch-action: manipulation 處理。
for (const type of ['gesturestart', 'gesturechange', 'gestureend']) {
  document.addEventListener(type, (e) => e.preventDefault(), { passive: false });
}
document.addEventListener('touchmove', (e) => {
  if (e.touches.length > 1) e.preventDefault();
}, { passive: false });

// ---------- 開啟密碼 ----------

const $lock = document.getElementById('lock');
let locked = false;
let hiddenAt = null;
const UNLOCK_KEY = 'pocket-ledger.unlockedAt';

const isStandalone = () => navigator.standalone === true || matchMedia('(display-mode: standalone)').matches;

/**
 * 自動更新重新載入時，不要再問一次密碼。在背景時重新載入，要一併記下「什麼時候離開的」，
 * 回來時照重新上鎖的設定判斷（見 lockOnLoad），不能因為剛重新載入就放行。
 */
function markUnlocked() {
  if (locked) return; // 例如變更密碼到一半被重新上鎖，後續流程不能留下解鎖紀錄
  const hidden = document.visibilityState === 'hidden' ? (hiddenAt ?? Date.now()) : null;
  try { sessionStorage.setItem(UNLOCK_KEY, JSON.stringify({ at: Date.now(), hiddenAt: hidden })); } catch { /* 私密模式 */ }
}
/** 讀出並清掉重新載入前留下的解鎖紀錄（只能用一次） */
function takeUnlockRecord() {
  try {
    const raw = sessionStorage.getItem(UNLOCK_KEY);
    sessionStorage.removeItem(UNLOCK_KEY);
    const r = JSON.parse(raw);
    return r && typeof r === 'object' ? r : null;
  } catch {
    return null;
  }
}

let endActivePad = null; // 同一時間只有一個鍵盤有效（大家共用 $lock）

/**
 * 全螢幕數字鍵盤。onSubmit(pin) 回傳 {ok:true} 關閉，或 {error:'訊息'} 清空重打。
 * guard：套用「輸錯太多次要等」的限制（解鎖、驗證目前密碼時）。回傳輸入的密碼；按取消、或被後開的鍵盤取代時回傳 null。
 */
function pinPad({ title, subtitle = '', cancellable = true, guard = false, forgot = false, onSubmit }) {
  return new Promise((resolve) => {
    endActivePad?.();
    let done = false;
    let pin = '';
    let busy = false;
    let timer;
    let message = subtitle;
    let isError = false;
    const keys = ['1', '2', '3', '4', '5', '6', '7', '8', '9', cancellable ? 'cancel' : '', '0', 'del'];
    const draw = () => {
      if (done) return;
      clearTimeout(timer);
      const wait = guard ? store.security().lockedUntil - Date.now() : 0;
      const waiting = wait > 0;
      if (waiting) timer = setTimeout(draw, 1000);
      $lock.innerHTML = `
        <div class="lock-inner">
          <div class="lock-icon" aria-hidden="true">🔒</div>
          <h3>${title}</h3>
          <p class="lock-sub ${isError || waiting ? 'error' : ''}" aria-live="assertive">${waiting ? `輸錯太多次，請 ${Math.ceil(wait / 1000)} 秒後再試` : message}</p>
          <div class="pin-dots ${isError ? 'shake' : ''}" aria-label="已輸入 ${pin.length} 位">
            ${Array.from({ length: PIN_LENGTH }, (_, i) => `<span class="${i < pin.length ? 'on' : ''}"></span>`).join('')}
          </div>
          <div class="pin-pad">
            ${keys.map((k) => {
              if (!k) return '<span></span>';
              if (k === 'cancel') return '<button class="pin-key text" data-pin="cancel">取消</button>';
              if (k === 'del') return `<button class="pin-key text" data-pin="del" aria-label="刪除" ${pin ? '' : 'disabled'}>⌫</button>`;
              return `<button class="pin-key num" data-pin="${k}" ${waiting ? 'disabled' : ''}>${k}</button>`;
            }).join('')}
          </div>
          ${forgot ? '<button class="lock-link" data-pin="forgot">忘記密碼？</button>' : ''}
        </div>`;
    };
    // 作廢這個鍵盤；被取代時不關對話框，直接讓下一個接手
    const end = (value) => {
      done = true;
      clearTimeout(timer);
      endActivePad = null;
      resolve(value);
    };
    endActivePad = () => end(null);
    const close = (value) => {
      $lock.onclick = null;
      $lock.onclose = null;
      $lock.close();
      end(value);
    };
    $lock.onclick = async (e) => {
      const b = e.target.closest('[data-pin]');
      if (!b || b.disabled || busy) return;
      const k = b.dataset.pin;
      if (k === 'cancel') {
        if (cancellable) close(null);
        return;
      }
      if (k === 'forgot') return forgotPin();
      isError = false;
      message = subtitle;
      if (k === 'del') { pin = pin.slice(0, -1); return draw(); }
      if (pin.length >= PIN_LENGTH) return;
      pin += k;
      draw();
      if (pin.length < PIN_LENGTH) return;
      busy = true;
      const entered = pin;
      let r;
      try {
        r = await onSubmit(entered);
      } catch (err) {
        console.error(err);
        r = { error: err?.name === 'QuotaExceededError' ? '儲存空間不足，請再試一次' : '發生錯誤，請再試一次' };
      } finally {
        busy = false;
      }
      if (done) return; // 等待期間已經按 Esc 取消，或被後開的鍵盤取代
      if (r?.ok) return close(entered);
      pin = '';
      isError = true;
      message = r?.error || '密碼錯誤';
      navigator.vibrate?.(120);
      draw();
    };
    $lock.oncancel = (e) => { if (!cancellable) e.preventDefault(); };
    // 被瀏覽器關掉（Esc）：可取消的當成按取消，不能取消的重新打開。
    // close 事件是非同步的，上一個鍵盤的事件可能在這個打開後才到，所以還開著就不處理
    $lock.onclose = () => {
      if (done || $lock.open) return;
      if (cancellable) close(null);
      else $lock.showModal();
    };
    draw();
    if (!$lock.open) $lock.showModal();
  });
}

/** 檢查密碼（含輸錯次數限制） */
async function checkPin(pin) {
  const sec = store.security();
  if (sec.lockedUntil > Date.now()) return { error: '請稍後再試' };
  if (await verifyPin(pin, sec.pin)) {
    store.resetPinFailures();
    return { ok: true };
  }
  const n = store.recordPinFailure((f) => (lockoutMs(f) ? Date.now() + lockoutMs(f) : 0));
  const left = MAX_FREE_ATTEMPTS - n;
  return { error: left > 0 ? `密碼錯誤（再錯 ${left} 次就要等候）` : '密碼錯誤' };
}

async function lockApp() {
  if (locked || !store.security().pin) return;
  locked = true;
  if ($sheet.open) $sheet.close();
  document.body.classList.add('privacy');
  // 只有輸入正確密碼（非 null）才解鎖；鎖定畫面若被別的鍵盤取代，就重新打開
  let pin = null;
  while (pin == null) {
    pin = await pinPad({ title: '輸入密碼', subtitle: '解鎖口袋記帳本', cancellable: false, guard: true, forgot: true, onSubmit: checkPin });
  }
  locked = false;
  document.body.classList.remove('privacy');
  markUnlocked();
}

/** 設定新密碼：輸入兩次一致才存。按取消回傳 false。 */
async function setupPin() {
  for (;;) {
    const first = await pinPad({ title: '設定開啟密碼', subtitle: `輸入 ${PIN_LENGTH} 位數字`, onSubmit: async () => ({ ok: true }) });
    if (first == null) return false;
    let same = false;
    const second = await pinPad({ title: '再輸入一次', subtitle: '確認新密碼', onSubmit: async (p) => { same = p === first; return { ok: true }; } });
    if (second == null) return false;
    if (same) {
      store.setPinRecord(await hashPin(first));
      return true;
    }
    toast('兩次輸入不一樣，請重新設定');
  }
}

/** 變更或關閉密碼前，先驗證目前的密碼 */
async function verifyCurrentPin() {
  const r = await pinPad({ title: '輸入目前的密碼', guard: true, onSubmit: checkPin });
  return r != null;
}

function forgotPin() {
  const ok = confirm('忘記密碼只能清除這支手機上的所有記帳資料（紀錄、分類、預算），之後再用「完整備份」還原。\n\n確定要清除嗎？');
  if (!ok) return;
  if (!confirm('最後確認：清除後無法復原，沒有備份的資料會永久消失。')) return;
  store.eraseAll();
  try { sessionStorage.removeItem(UNLOCK_KEY); } catch { /* 忽略 */ }
  location.reload();
}

// 離開 App 時先蓋住畫面（App 切換器的縮圖才不會露出金額），回來時依設定決定要不要重新上鎖
document.addEventListener('visibilitychange', () => {
  if (document.visibilityState === 'hidden') clearToast(); // 提示裡可能有金額
  if (!store.security()?.pin) return;
  if (document.visibilityState === 'hidden') {
    hiddenAt = Date.now();
    // 離開 App 就作廢之前的解鎖紀錄；若接著要自動更新，reloadIfIdle 會再寫一份含離開時間的
    try { sessionStorage.removeItem(UNLOCK_KEY); } catch { /* 忽略 */ }
    if (!locked) document.body.classList.add('privacy');
  } else {
    if (shouldRelock(hiddenAt, Date.now(), store.security().relockAfterMs)) lockApp();
    else if (!locked) document.body.classList.remove('privacy');
    hiddenAt = null;
  }
});

// ---------- 啟動 ----------

try {
  store.load();
} catch (e) {
  $screen.innerHTML = e?.name === 'CorruptDataError'
    ? '<div class="empty-state">記帳資料讀取失敗，而且 App 的儲存空間已滿、無法另存副本。<br>為了不覆蓋原本的資料，App 先停在這裡，請不要清除網站資料，並聯絡協助救回資料。</div>'
    : '<div class="empty-state">無法讀取本機儲存空間。<br>請確認不是在「私密瀏覽」模式。</div>';
  throw e;
}
navigator.storage?.persist?.();
{
  const record = store.security().pin ? takeUnlockRecord() : null;
  const decision = store.security().pin
    ? lockOnLoad(record, { now: Date.now(), visible: document.visibilityState === 'visible', relockAfterMs: store.security().relockAfterMs })
    : 'skip';
  if (decision === 'lock') lockApp().then(render);
  else {
    if (decision === 'defer') {
      // 還在背景：沿用離開的時間，回到前景時由 visibilitychange 依設定決定要不要上鎖
      hiddenAt = record.hiddenAt;
      document.body.classList.add('privacy');
    }
    render();
  }
}
ensureRate().then((r) => { if (r && !draft.rateEdited) draft.rate = r.value; });

// 回到前景時，日期若跨日就更新成今天
document.addEventListener('visibilitychange', () => {
  if (document.visibilityState !== 'visible') return;
  const today = localDate();
  if (draft.lastToday && draft.lastToday !== today && draft.date === draft.lastToday) {
    draft.date = today;
    if (ui.tab === 'record') renderRecord();
  }
  draft.lastToday = today;
});
draft.lastToday = localDate();

// ---------- 自動更新 ----------
// 新版 service worker 接手後重新載入頁面；但正在輸入或開著編輯面板時先不打斷，等閒置再換。
let updateReady = false;
$sheet.addEventListener('close', () => setTimeout(reloadIfIdle, 1500));

function reloadIfIdle() {
  if (!updateReady) return;
  // 搜尋欄選字中的文字還沒進 ui.query，所以也看輸入框
  const searching = ui.query.trim() || $screen.querySelector('#stats-q')?.value.trim();
  const busy = draft.input || draft.note.trim() || searching || $sheet.open;
  if (busy) return;
  if (!locked) markUnlocked();
  location.reload();
}

if ('serviceWorker' in navigator && location.protocol !== 'file:') {
  const hadController = !!navigator.serviceWorker.controller; // 第一次安裝不用重新載入
  navigator.serviceWorker
    .register('sw.js', { updateViaCache: 'none' })
    .then((reg) => {
      // iPhone 上滑掉 App 不一定真的結束它，所以每次回到前景都檢查一次更新
      document.addEventListener('visibilitychange', () => {
        if (document.visibilityState === 'visible') reg.update().catch(() => {});
        else reloadIfIdle();
      });
    })
    .catch((e) => console.warn('SW 註冊失敗', e));
  navigator.serviceWorker.addEventListener('controllerchange', () => {
    if (!hadController) return;
    updateReady = true;
    reloadIfIdle();
  });
}

