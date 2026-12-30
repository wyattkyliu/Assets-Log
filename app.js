const STORAGE_KEY = 'hk_wealth_snapshots_v6';
const API_URL_KEY = 'hk_wealth_api_url_v1';
const COLORS = ['#2563eb', '#059669', '#d97706', '#7c3aed', '#0891b2', '#db2777', '#65a30d'];
const FX_CURRENCIES = ['HKD', 'USD', 'CNY', 'JPY', 'EUR', 'GBP', 'AUD', 'CAD', 'SGD', 'CHF', 'NZD'];
const SYS_TZ = Intl.DateTimeFormat().resolvedOptions().timeZone || 'Asia/Hong_Kong';

// GovHK 公眾假期（2026-2027 參考）
const HK_HOLIDAYS = new Set([
  '2026-01-01','2026-02-17','2026-02-18','2026-02-19','2026-04-03','2026-04-04','2026-04-06','2026-04-07','2026-05-01','2026-05-25','2026-06-19','2026-07-01','2026-09-26','2026-10-01','2026-10-19','2026-12-25','2026-12-26',
  '2027-01-01','2027-02-06','2027-02-08','2027-02-09','2027-03-26','2027-03-27','2027-03-29','2027-04-05','2027-05-01','2027-05-13','2027-06-09','2027-07-01','2027-09-16','2027-10-01','2027-10-08','2027-12-25','2027-12-27'
]);

const MODE_LABELS = {
  include_equity: '含物業（已償還本金/淨權益）',
  include_gross: '含物業（估值總額）',
  exclude_property: '不含物業（剔除樓價與按揭）'
};

const state = {
  snapshots: [],
  deposits: [],
  cards: [],
  brokerCash: [],
  equities: [],
  trades: [],
  dividends: [],
  quoteNames: {},
  apiUrl: localStorage.getItem(API_URL_KEY) || '',
  activeView: 'overview',
  bankFilter: '',
  cardFilter: '',
  brokerFilter: ''
};

const $ = id => document.getElementById(id);
const uid = () => 'r_' + Math.random().toString(36).slice(2, 9);
const fmt = n => 'HK$' + Number(n || 0).toLocaleString('en-HK', { maximumFractionDigits: 0 });
const fmtNum = n => Number(n || 0).toLocaleString('en-HK', { maximumFractionDigits: 2 });
const last4Only = v => String(v || '').replace(/\D/g, '').slice(-4);
const setStatus = msg => { $('statusBar').textContent = msg; };
const setSyncBadge = msg => { $('syncBadge').textContent = msg; };

// 依系統時區取得 YYYY-MM-DD
function localDateStr(dateObj = new Date()) {
  const parts = new Intl.DateTimeFormat('en-CA', {
    timeZone: SYS_TZ,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit'
  }).formatToParts(dateObj);
  const y = parts.find(p => p.type === 'year').value;
  const m = parts.find(p => p.type === 'month').value;
  const d = parts.find(p => p.type === 'day').value;
  return `${y}-${m}-${d}`;
}

function adjustDueDateBackward(isoDate) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(isoDate)) return isoDate;
  const [y, m, day] = isoDate.split('-').map(Number);
  const dt = new Date(y, m - 1, day);
  while (dt.getDay() === 0 || HK_HOLIDAYS.has(localDateStr(dt))) {
    dt.setDate(dt.getDate() - 1);
  }
  return localDateStr(dt);
}

function addOneMonthAdjusted(isoDate) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(isoDate)) return '';
  const [y, m, day] = isoDate.split('-').map(Number);
  const maxDay = new Date(y, m + 1, 0).getDate();
  const dt = new Date(y, m, Math.min(day, maxDay));
  return adjustDueDateBackward(localDateStr(dt));
}

function dedupeByKey(arr, keyFn) {
  const map = new Map();
  (arr || []).forEach(item => {
    const k = keyFn(item);
    map.set(k, { ...(map.get(k) || {}), ...item, rowId: item.rowId || map.get(k)?.rowId || uid() });
  });
  return [...map.values()];
}

function dedupeDeposits(arr) {
  return dedupeByKey(arr, d => d.rowId ? `id:${d.rowId}` : `d:${d.alias || ''}|${last4Only(d.last4)}|${d.bucket || ''}|${String(d.ccy || 'HKD').toUpperCase()}`);
}

function dedupeCards(arr) {
  return dedupeByKey(arr, c => c.rowId ? `id:${c.rowId}` : `c:${c.alias || ''}|${last4Only(c.last4)}`);
}

function dedupeBrokerCash(arr) {
  return dedupeByKey(arr, b => b.rowId ? `id:${b.rowId}` : `b:${b.broker || ''}`);
}

function dedupeEquities(arr) {
  return dedupeByKey(arr, e => e.rowId ? `id:${e.rowId}` : `e:${e.broker || ''}|${String(e.market || 'HK').toUpperCase()}|${String(e.ticker || '').trim()}`);
}

function computeRealizedPnlMap(trades = []) {
  const sorted = [...trades].sort((a, b) => String(a.date || '').localeCompare(String(b.date || '')));
  const pos = {};
  const realized = {};
  sorted.forEach(t => {
    const key = `${String(t.market || 'HK').toUpperCase()}:${String(t.ticker || '').trim()}`;
    if (!key.endsWith(':')) {
      pos[key] = pos[key] || { qty: 0, avgCost: 0 };
      realized[key] = realized[key] || 0;
      const qty = Number(t.qty || 0), price = Number(t.price || 0), fee = Number(t.fee || 0);
      if (t.side === 'BUY') {
        const totalCost = pos[key].qty * pos[key].avgCost + qty * price + fee;
        pos[key].qty += qty;
        pos[key].avgCost = pos[key].qty > 0 ? totalCost / pos[key].qty : 0;
      } else if (t.side === 'SELL') {
        realized[key] += (price - pos[key].avgCost) * qty - fee;
        pos[key].qty = Math.max(0, pos[key].qty - qty);
      }
    }
  });
  return { pos, realized };
}

function computeDividendNetMap(dividends = []) {
  const map = {};
  dividends.forEach(d => {
    const key = String(d.ticker || '').trim();
    map[key] = (map[key] || 0) + (Number(d.gross || 0) - Number(d.fee || 0));
  });
  return map;
}

function computeSnapshot(raw) {
  const deposits = dedupeDeposits(raw.deposits || []);
  const cards = dedupeCards(raw.cards || []);
  const brokerCash = dedupeBrokerCash(raw.brokerCash || []);
  const equities = dedupeEquities(raw.equities || []);
  const trades = Array.isArray(raw.trades) ? raw.trades : [];
  const dividends = Array.isArray(raw.dividends) ? raw.dividends : [];

  const buckets = { hkdSav: 0, hkdTd: 0, fxSav: 0, fxTd: 0 };
  deposits.forEach(d => {
    const ccy = String(d.ccy || 'HKD').toUpperCase();
    const rate = ccy === 'HKD' ? 1 : Number(d.fxRate || 1);
    const hkd = Number(d.closing ?? d.amount ?? 0) * rate;
    if (d.bucket === 'HKD_TD') buckets.hkdTd += hkd;
    else if (d.bucket === 'FX_SAV') buckets.fxSav += hkd;
    else if (d.bucket === 'FX_TD') buckets.fxTd += hkd;
    else buckets.hkdSav += hkd;
  });

  const brokerCashHkd = brokerCash.reduce((s, b) => s + Number(b.hkd || 0) + Number(b.usd || 0) * Number(b.usdFx || 7.78), 0);
  const cashTotal = buckets.hkdSav + buckets.hkdTd + buckets.fxSav + buckets.fxTd + brokerCashHkd;

  let equitiesHkVal = 0;
  let equitiesUsVal = 0;
  equities.forEach(e => {
    const isUs = String(e.market || 'HK').toUpperCase() === 'US';
    const fx = isUs ? Number(e.fxRate || 7.78) : 1;
    const mv = Number(e.shares || 0) * Number(e.price || 0) * fx;
    if (isUs) equitiesUsVal += mv; else equitiesHkVal += mv;
  });
  const equitiesVal = equitiesHkVal + equitiesUsVal;

  const bondsVal = Number(raw.bondsVal || 0);
  const propertyVal = Number(raw.propertyVal || 0);
  const mortgageDebt = Number(raw.mortgageDebt || 0);
  const cardDebt = cards.reduce((s, c) => s + Number(c.balance || 0), 0);

  const totalAssets = cashTotal + equitiesVal + bondsVal + propertyVal;
  const totalLiabilities = mortgageDebt + cardDebt;
  const netWorth = totalAssets - totalLiabilities;
  const propertyEquity = Math.max(0, propertyVal - mortgageDebt);

  return {
    ...raw, deposits, cards, brokerCash, equities, trades, dividends, ...buckets,
    cashTotal, equitiesHkVal, equitiesUsVal, equitiesVal, bondsVal, propertyVal, propertyEquity,
    mortgageDebt, cardDebt, totalAssets, totalLiabilities, netWorth
  };
}

// 依全局模式回傳該快照的資產、負債、淨資產
function getModeMetrics(snap, mode) {
  const liquidAssets = snap.cashTotal + snap.equitiesVal + snap.bondsVal;
  if (mode === 'exclude_property') {
    const totalAssets = liquidAssets;
    const totalLiabilities = snap.cardDebt;
    return { totalAssets, totalLiabilities, netWorth: totalAssets - totalLiabilities };
  }
  if (mode === 'include_gross') {
    const totalAssets = liquidAssets + snap.propertyVal;
    const totalLiabilities = snap.mortgageDebt + snap.cardDebt;
    return { totalAssets, totalLiabilities, netWorth: totalAssets - totalLiabilities };
  }
  // include_equity
  const totalAssets = liquidAssets + snap.propertyEquity;
  const totalLiabilities = snap.cardDebt;
  return { totalAssets, totalLiabilities, netWorth: totalAssets - totalLiabilities };
}

function renderFilters() {
  const bankNames = [...new Set(state.deposits.map(d => d.alias).filter(Boolean))];
  $('bankFilterSelect').innerHTML = '<option value="">全部戶口</option>' + bankNames.map(n => `<option value="${n}" ${state.bankFilter===n?'selected':''}>${n}</option>`).join('');
  const cardNames = [...new Set(state.cards.map(c => c.alias).filter(Boolean))];
  $('cardFilterSelect').innerHTML = '<option value="">全部信用卡</option>' + cardNames.map(n => `<option value="${n}" ${state.cardFilter===n?'selected':''}>${n}</option>`).join('');
  const brokers = [...new Set([...state.brokerCash.map(b => b.broker), ...state.equities.map(e => e.broker)].filter(Boolean))];
  $('brokerFilterSelect').innerHTML = '<option value="">全部券商/戶口</option>' + brokers.map(n => `<option value="${n}" ${state.brokerFilter===n?'selected':''}>${n}</option>`).join('');
}

function renderBankView() {
  const list = state.deposits.filter(d => !state.bankFilter || d.alias === state.bankFilter);
  $('depositRowsBody').innerHTML = list.map(d => {
    const ccy = String(d.ccy || 'HKD').toUpperCase();
    const rate = ccy === 'HKD' ? 1 : Number(d.fxRate || 1);
    const closing = Number(d.closing ?? d.amount ?? 0);
    return `
      <tr>
        <td><input type="text" value="${d.alias || ''}" data-kind="d" data-id="${d.rowId}" data-f="alias" /></td>
        <td><input type="text" inputmode="numeric" maxlength="4" style="width:70px" value="${last4Only(d.last4)}" data-kind="d" data-id="${d.rowId}" data-f="last4" /></td>
        <td><select data-kind="d" data-id="${d.rowId}" data-f="bucket">
          <option value="HKD_SAV" ${d.bucket==='HKD_SAV'?'selected':''}>港元活期</option>
          <option value="HKD_TD" ${d.bucket==='HKD_TD'?'selected':''}>港元定期</option>
          <option value="FX_SAV" ${d.bucket==='FX_SAV'?'selected':''}>外幣活期</option>
          <option value="FX_TD" ${d.bucket==='FX_TD'?'selected':''}>外幣定期</option>
        </select></td>
        <td><select data-kind="d" data-id="${d.rowId}" data-f="ccy">${FX_CURRENCIES.map(c => `<option value="${c}" ${ccy===c?'selected':''}>${c}</option>`).join('')}</select></td>
        <td><input type="number" step="0.01" inputmode="decimal" style="width:104px" value="${d.opening ?? 0}" data-kind="d" data-id="${d.rowId}" data-f="opening" /></td>
        <td><input type="number" step="0.01" inputmode="decimal" style="width:104px" value="${closing}" data-kind="d" data-id="${d.rowId}" data-f="closing" /></td>
        <td><input type="number" step="0.0001" inputmode="decimal" style="width:88px" value="${rate}" data-kind="d" data-id="${d.rowId}" data-f="fxRate" /></td>
        <td>${fmt(closing * rate)}</td>
        <td><button type="button" class="secondary" data-del="d:${d.rowId}">移除</button></td>
      </tr>
    `;
  }).join('');
}

function renderCardsView() {
  const list = state.cards.filter(c => !state.cardFilter || c.alias === state.cardFilter);
  $('cardRowsBody').innerHTML = list.map(c => `
    <tr>
      <td><input type="text" value="${c.alias || ''}" data-kind="c" data-id="${c.rowId}" data-f="alias" /></td>
      <td><input type="text" inputmode="numeric" maxlength="4" style="width:70px" value="${last4Only(c.last4)}" data-kind="c" data-id="${c.rowId}" data-f="last4" /></td>
      <td><input type="date" value="${c.dueDate || ''}" data-kind="c" data-id="${c.rowId}" data-f="dueDate" /></td>
      <td><input type="number" step="0.01" inputmode="decimal" style="width:120px" value="${c.balance || 0}" data-kind="c" data-id="${c.rowId}" data-f="balance" /></td>
      <td><button type="button" class="secondary" data-del="c:${c.rowId}">移除</button></td>
    </tr>
  `).join('');

  const hist = [];
  state.snapshots.forEach(s => (s.cards || []).forEach(c => {
    if (!state.cardFilter || c.alias === state.cardFilter) hist.push({ snapDate: s.snapDate, ...c });
  }));
  $('cardHistoryBody').innerHTML = hist.reverse().map(h => `
    <tr><td>${h.snapDate}</td><td>${h.alias || ''}</td><td>${last4Only(h.last4)}</td><td>${h.dueDate || ''}</td><td>${fmt(h.balance)}</td></tr>
  `).join('');
}

function renderStocksView() {
  const bcList = state.brokerCash.filter(b => !state.brokerFilter || b.broker === state.brokerFilter);
  $('brokerCashBody').innerHTML = bcList.map(b => `
    <tr>
      <td><input type="text" value="${b.broker || ''}" data-kind="b" data-id="${b.rowId}" data-f="broker" /></td>
      <td><input type="number" step="0.01" inputmode="decimal" value="${b.hkd || 0}" data-kind="b" data-id="${b.rowId}" data-f="hkd" /></td>
      <td><input type="number" step="0.01" inputmode="decimal" value="${b.usd || 0}" data-kind="b" data-id="${b.rowId}" data-f="usd" /></td>
      <td><input type="number" step="0.0001" inputmode="decimal" style="width:90px" value="${b.usdFx || 7.78}" data-kind="b" data-id="${b.rowId}" data-f="usdFx" /></td>
      <td><button type="button" class="secondary" data-del="b:${b.rowId}">移除</button></td>
    </tr>
  `).join('');

  const { realized } = computeRealizedPnlMap(state.trades);
  const divNet = computeDividendNetMap(state.dividends);
  const eqList = state.equities.filter(e => !state.brokerFilter || e.broker === state.brokerFilter);
  const totalMvHkd = eqList.reduce((s, e) => s + Number(e.shares || 0) * Number(e.price || 0) * (String(e.market).toUpperCase() === 'US' ? Number(e.fxRate || 7.78) : 1), 0);

  $('equityRowsBody').innerHTML = eqList.map(e => {
    const isUs = String(e.market || 'HK').toUpperCase() === 'US';
    const ccy = isUs ? 'USD' : 'HKD';
    const fx = isUs ? Number(e.fxRate || 7.78) : 1;
    const ticker = String(e.ticker || '').trim();
    const shares = Number(e.shares || 0), price = Number(e.price || 0), avgCost = Number(e.avgCost || 0), prevClose = Number(e.prevClose || price);
    const mvHkd = shares * price * fx;
    const posPnl = (price - avgCost) * shares * fx;
    const unrealized = posPnl + (divNet[ticker] || 0);
    const realPnl = (realized[`${isUs ? 'US' : 'HK'}:${ticker}`] || 0) * fx;
    const todayPnl = (price - prevClose) * shares * fx;
    const pct = totalMvHkd > 0 ? ((mvHkd / totalMvHkd) * 100).toFixed(1) : '0.0';
    return `
      <tr>
        <td><input type="text" style="width:82px" value="${e.broker || ''}" data-kind="e" data-id="${e.rowId}" data-f="broker" /></td>
        <td><select data-kind="e" data-id="${e.rowId}" data-f="market"><option value="HK" ${!isUs?'selected':''}>HK</option><option value="US" ${isUs?'selected':''}>US</option></select></td>
        <td><input type="text" style="width:76px" value="${ticker}" data-kind="e" data-id="${e.rowId}" data-f="ticker" /></td>
        <td><input type="text" style="width:110px" value="${e.name || state.quoteNames[ticker] || ''}" data-kind="e" data-id="${e.rowId}" data-f="name" /></td>
        <td>${ccy}</td>
        <td>${fmt(mvHkd)} / <input type="number" step="0.0001" inputmode="decimal" style="width:72px" value="${shares}" data-kind="e" data-id="${e.rowId}" data-f="shares" /></td>
        <td><input type="number" step="0.01" inputmode="decimal" style="width:72px" value="${price}" data-kind="e" data-id="${e.rowId}" data-f="price" /> / <input type="number" step="0.01" inputmode="decimal" style="width:72px" value="${avgCost}" data-kind="e" data-id="${e.rowId}" data-f="avgCost" /></td>
        <td class="${posPnl>=0?'pos':'neg'}">${fmt(posPnl)}</td>
        <td class="${unrealized>=0?'pos':'neg'}">${fmt(unrealized)}</td>
        <td class="${realPnl>=0?'pos':'neg'}">${fmt(realPnl)}</td>
        <td class="${todayPnl>=0?'pos':'neg'}">${fmt(todayPnl)}</td>
        <td>${pct}%</td>
        <td><button type="button" class="secondary" data-del="e:${e.rowId}">移除</button></td>
      </tr>
    `;
  }).join('');

  $('tradeRowsBody').innerHTML = state.trades.map(t => `
    <tr>
      <td><input type="date" value="${t.date || ''}" data-kind="t" data-id="${t.rowId}" data-f="date" /></td>
      <td><input type="text" style="width:80px" value="${t.broker || ''}" data-kind="t" data-id="${t.rowId}" data-f="broker" /></td>
      <td><select data-kind="t" data-id="${t.rowId}" data-f="market"><option value="HK" ${t.market!=='US'?'selected':''}>HK</option><option value="US" ${t.market==='US'?'selected':''}>US</option></select></td>
      <td><input type="text" style="width:76px" value="${t.ticker || ''}" data-kind="t" data-id="${t.rowId}" data-f="ticker" /></td>
      <td><select data-kind="t" data-id="${t.rowId}" data-f="side"><option value="BUY" ${t.side==='BUY'?'selected':''}>BUY</option><option value="SELL" ${t.side==='SELL'?'selected':''}>SELL</option></select></td>
      <td><input type="number" step="0.0001" inputmode="decimal" style="width:80px" value="${t.qty || 0}" data-kind="t" data-id="${t.rowId}" data-f="qty" /></td>
      <td><input type="number" step="0.01" inputmode="decimal" style="width:80px" value="${t.price || 0}" data-kind="t" data-id="${t.rowId}" data-f="price" /></td>
      <td><input type="number" step="0.01" inputmode="decimal" style="width:76px" value="${t.fee || 0}" data-kind="t" data-id="${t.rowId}" data-f="fee" /></td>
      <td><button type="button" class="secondary" data-del="t:${t.rowId}">移除</button></td>
    </tr>
  `).join('');

  $('dividendRowsBody').innerHTML = state.dividends.map(d => `
    <tr>
      <td><input type="date" value="${d.date || ''}" data-kind="v" data-id="${d.rowId}" data-f="date" /></td>
      <td><input type="text" style="width:80px" value="${d.broker || ''}" data-kind="v" data-id="${d.rowId}" data-f="broker" /></td>
      <td><input type="text" style="width:76px" value="${d.ticker || ''}" data-kind="v" data-id="${d.rowId}" data-f="ticker" /></td>
      <td><select data-kind="v" data-id="${d.rowId}" data-f="ccy"><option value="HKD" ${d.ccy!=='USD'?'selected':''}>HKD</option><option value="USD" ${d.ccy==='USD'?'selected':''}>USD</option></select></td>
      <td><input type="number" step="0.01" inputmode="decimal" style="width:84px" value="${d.gross || 0}" data-kind="v" data-id="${d.rowId}" data-f="gross" /></td>
      <td><input type="number" step="0.01" inputmode="decimal" style="width:76px" value="${d.fee || 0}" data-kind="v" data-id="${d.rowId}" data-f="fee" /></td>
      <td><strong>${fmtNum(Number(d.gross || 0) - Number(d.fee || 0))}</strong></td>
      <td><button type="button" class="secondary" data-del="v:${d.rowId}">移除</button></td>
    </tr>
  `).join('');
}

function renderOverview() {
  const mode = $('globalModeSelect').value;
  $('lineModeLabel').textContent = MODE_LABELS[mode];
  $('pieModeLabel').textContent = MODE_LABELS[mode];

  const latest = state.snapshots[state.snapshots.length - 1] || computeSnapshot({ snapDate: $('snapDate').value });
  const prev = state.snapshots.length > 1 ? state.snapshots[state.snapshots.length - 2] : null;
  const lm = getModeMetrics(latest, mode);
  const pm = prev ? getModeMetrics(prev, mode) : null;
  const growth = pm && pm.netWorth !== 0 ? (((lm.netWorth - pm.netWorth) / Math.abs(pm.netWorth)) * 100).toFixed(2) + '%' : '—';

  $('kpiGrid').innerHTML = [
    ['最新淨資產', fmt(lm.netWorth), lm.netWorth >= 0 ? 'pos' : 'neg'],
    ['總資產', fmt(lm.totalAssets), ''],
    ['總負債', fmt(lm.totalLiabilities), 'neg'],
    ['按月增長', growth, ''],
    ['股票現值（HK+US）', fmt(latest.equitiesVal), ''],
    ['港股 / 美股現值', `${fmt(latest.equitiesHkVal)} / ${fmt(latest.equitiesUsVal)}`, '']
  ].map(([l, v, c]) => `<div class="card"><div class="kpi-label">${l}</div><div class="kpi-value ${c}">${v}</div></div>`).join('');

  const lc = $('lineChart'), lctx = lc.getContext('2d');
  lctx.clearRect(0, 0, lc.width, lc.height);
  if (state.snapshots.length) {
    const pad = 42, w = lc.width - pad * 2, h = lc.height - pad * 2;
    const vals = state.snapshots.map(s => getModeMetrics(s, mode).netWorth);
    const min = Math.min(...vals, 0), max = Math.max(...vals, 1), span = max - min || 1;
    lctx.strokeStyle = '#64748b';
    lctx.beginPath(); lctx.moveTo(pad, pad); lctx.lineTo(pad, pad + h); lctx.lineTo(pad + w, pad + h); lctx.stroke();
    lctx.strokeStyle = '#2563eb'; lctx.lineWidth = 2.5; lctx.beginPath();
    state.snapshots.forEach((s, i) => {
      const v = getModeMetrics(s, mode).netWorth;
      const x = pad + (state.snapshots.length === 1 ? w / 2 : (i / (state.snapshots.length - 1)) * w);
      const y = pad + h - ((v - min) / span) * h;
      if (i === 0) lctx.moveTo(x, y); else lctx.lineTo(x, y);
    });
    lctx.stroke();
  }

  const items = [['港元活期', latest.hkdSav], ['港元定期', latest.hkdTd], ['外幣活期', latest.fxSav], ['外幣定期', latest.fxTd], ['港股', latest.equitiesHkVal], ['美股(HKD)', latest.equitiesUsVal], ['債券', latest.bondsVal]];
  if (mode !== 'exclude_property') items.push(['物業', mode === 'include_gross' ? latest.propertyVal : latest.propertyEquity]);
  const active = items.filter(([, v]) => Number(v) > 0);
  const total = active.reduce((s, [, v]) => s + Number(v), 0);
  const pc = $('pieChart'), pctx = pc.getContext('2d');
  pctx.clearRect(0, 0, pc.width, pc.height);
  const cx = pc.width / 2, cy = pc.height / 2, r = Math.min(cx, cy) - 16;
  let start = -Math.PI / 2;
  active.forEach(([, v], i) => {
    const ang = (v / (total || 1)) * Math.PI * 2;
    pctx.fillStyle = COLORS[i % COLORS.length];
    pctx.beginPath(); pctx.moveTo(cx, cy); pctx.arc(cx, cy, r, start, start + ang); pctx.closePath(); pctx.fill();
    start += ang;
  });
  $('pieLegend').innerHTML = active.map(([l, v], i) => `<span class="legend-item"><span class="swatch" style="background:${COLORS[i % COLORS.length]}"></span>${l}: ${fmt(v)} (${total ? ((v/total)*100).toFixed(1) : '0.0'}%)</span>`).join('');

  $('snapshotPicker').innerHTML = '<option value="">選擇快照載入...</option>' + state.snapshots.map(s => `<option value="${s.snapDate}">${s.snapDate}</option>`).join('');
  $('historyBody').innerHTML = [...state.snapshots].reverse().map(s => {
    const m = getModeMetrics(s, mode);
    return `<tr><td>${s.snapDate}</td><td>${fmt(s.cashTotal)}</td><td>${fmt(s.equitiesHkVal)}</td><td>${fmt(s.equitiesUsVal)}</td><td>${fmt(s.propertyVal)}</td><td>${fmt(s.mortgageDebt)}</td><td>${fmt(s.cardDebt)}</td><td>${fmt(m.totalAssets)}</td><td>${fmt(m.totalLiabilities)}</td><td><strong>${fmt(m.netWorth)}</strong></td><td class="no-print"><button type="button" class="secondary" data-load="${s.snapDate}">編輯</button></td></tr>`;
  }).join('');
}

function renderAll() {
  renderFilters();
  renderOverview();
  renderBankView();
  renderCardsView();
  renderStocksView();
}

function collectSnapshot() {
  return computeSnapshot({
    snapDate: $('snapDate').value || localDateStr(),
    propertyVal: Number($('propertyVal').value || 0),
    bondsVal: Number($('bondsVal').value || 0),
    mortgageDebt: Number($('mortgageDebt').value || 0),
    notes: $('snapNotes').value.trim(),
    deposits: dedupeDeposits(state.deposits.map(d => ({ ...d, amount: Number(d.closing ?? d.amount ?? 0), closing: Number(d.closing ?? d.amount ?? 0) }))),
    cards: dedupeCards(state.cards),
    brokerCash: dedupeBrokerCash(state.brokerCash),
    equities: dedupeEquities(state.equities.map(e => ({ ...e, ticker: String(e.ticker || '').trim() }))),
    trades: state.trades,
    dividends: state.dividends
  });
}

async function saveAndSync() {
  const snap = collectSnapshot();
  const idx = state.snapshots.findIndex(x => String(x.snapDate) === String(snap.snapDate));
  if (idx >= 0) state.snapshots[idx] = snap; else state.snapshots.push(snap);
  state.snapshots.sort((a, b) => String(a.snapDate).localeCompare(String(b.snapDate)));
  localStorage.setItem(STORAGE_KEY, JSON.stringify(state.snapshots));
  renderAll();

  if (!state.apiUrl) {
    setSyncBadge('已存本機');
    setStatus('未設定 Web App URL，已儲存於本機。');
    return;
  }
  try {
    setSyncBadge('同步中...');
    const res = await fetch(state.apiUrl, {
      method: 'POST',
      headers: { 'Content-Type': 'text/plain;charset=utf-8' },
      body: JSON.stringify({ action: 'syncAll', snapshot: snap, deposits: snap.deposits, cards: snap.cards, brokerCash: snap.brokerCash, equities: snap.equities, trades: snap.trades, dividends: snap.dividends })
    });
    const txt = await res.text();
    setSyncBadge('已同步');
    setStatus(`同步完成 (HTTP ${res.status})：${txt.slice(0, 120)}`);
  } catch (err) {
    setSyncBadge('同步失敗');
    setStatus(`同步失敗：${err.message}`);
  }
}

async function deleteCurrentSnapshot() {
  const d = $('snapDate').value;
  if (!d) return;
  if (!confirm(`確定刪除 ${d} 的快照及該日所有銀行/信用卡/股票明細？`)) return;

  state.snapshots = state.snapshots.filter(x => String(x.snapDate) !== String(d));
  localStorage.setItem(STORAGE_KEY, JSON.stringify(state.snapshots));
  renderAll();

  if (state.apiUrl) {
    try {
      setSyncBadge('刪除中...');
      const res = await fetch(state.apiUrl, {
        method: 'POST',
        headers: { 'Content-Type': 'text/plain;charset=utf-8' },
        body: JSON.stringify({ action: 'deleteSnapshot', snapDate: d })
      });
      setSyncBadge('已同步');
      setStatus(`已同步刪除 ${d} 快照與明細 (HTTP ${res.status})。`);
    } catch (err) {
      setSyncBadge('刪除失敗');
      setStatus(`雲端刪除失敗：${err.message}`);
    }
  } else {
    setStatus(`已從本機刪除 ${d} 快照。`);
  }
}

async function pullFromSheet() {
  if (!state.apiUrl) return alert('請先填寫 Google Apps Script Web App URL');
  setSyncBadge('讀取中...');
  const res = await fetch(`${state.apiUrl}?action=bootstrap`);
  const data = await res.json();
  const mapByDate = arr => {
    const m = {};
    (arr || []).forEach(r => {
      const k = String(r.snapDate);
      m[k] = m[k] || [];
      m[k].push({ ...r, rowId: r.rowId || uid(), ticker: String(r.ticker || '') });
    });
    return m;
  };
  const depM = mapByDate(data.deposits), cardM = mapByDate(data.cards), bcM = mapByDate(data.brokerCash), eqM = mapByDate(data.equities), trM = mapByDate(data.trades), dvM = mapByDate(data.dividends);
  const snapMap = new Map();
  (data.snapshots || []).forEach(s => {
    const d =
