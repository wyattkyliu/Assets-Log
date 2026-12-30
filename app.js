const STORAGE_KEY = 'hk_wealth_snapshots_v5';
const API_URL_KEY = 'hk_wealth_api_url_v1';
const COLORS = ['#2563eb', '#059669', '#d97706', '#7c3aed', '#0891b2', '#db2777', '#65a30d'];
const FX_CURRENCIES = ['HKD', 'USD', 'CNY', 'JPY', 'EUR', 'GBP', 'AUD', 'CAD', 'SGD', 'CHF', 'NZD'];

// GovHK 公眾假期（2026-2027 參考，可由後端/後續年度擴充）
const HK_HOLIDAYS = new Set([
  '2026-01-01','2026-02-17','2026-02-18','2026-02-19','2026-04-03','2026-04-04','2026-04-06','2026-04-07','2026-05-01','2026-05-25','2026-06-19','2026-07-01','2026-09-26','2026-10-01','2026-10-19','2026-12-25','2026-12-26',
  '2027-01-01','2027-02-06','2027-02-08','2027-02-09','2027-03-26','2027-03-27','2027-03-29','2027-04-05','2027-05-01','2027-05-13','2027-06-09','2027-07-01','2027-09-16','2027-10-01','2027-10-08','2027-12-25','2027-12-27'
]);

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

function toIsoDate(d) {
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}

function adjustDueDateBackward(isoDate) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(isoDate)) return isoDate;
  const [y, m, day] = isoDate.split('-').map(Number);
  const dt = new Date(y, m - 1, day);
  while (dt.getDay() === 0 || HK_HOLIDAYS.has(toIsoDate(dt))) {
    dt.setDate(dt.getDate() - 1);
  }
  return toIsoDate(dt);
}

function addOneMonthAdjusted(isoDate) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(isoDate)) return '';
  const [y, m, day] = isoDate.split('-').map(Number);
  const maxDay = new Date(y, m + 1, 0).getDate();
  const dt = new Date(y, m, Math.min(day, maxDay));
  return adjustDueDateBackward(toIsoDate(dt));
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
      const qty = Number(t.qty || 0);
      const price = Number(t.price || 0);
      const fee = Number(t.fee || 0);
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
    const key = `${String(d.ticker || '').trim()}`;
    const net = Number(d.gross || 0) - Number(d.fee || 0);
    map[key] = (map[key] || 0) + net;
  });
  return map;
}

function computeSnapshot(raw) {
  const deposits = Array.isArray(raw.deposits) ? raw.deposits : [];
  const cards = Array.isArray(raw.cards) ? raw.cards : [];
  const brokerCash = Array.isArray(raw.brokerCash) ? raw.brokerCash : [];
  const equities = Array.isArray(raw.equities) ? raw.equities : [];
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

  const equitiesVal = equities.reduce((s, e) => {
    const isUs = String(e.market || 'HK').toUpperCase() === 'US';
    const fx = isUs ? Number(e.fxRate || 7.78) : 1;
    return s + Number(e.shares || 0) * Number(e.price || 0) * fx;
  }, 0);

  const bondsVal = Number(raw.bondsVal || 0);
  const propertyVal = Number(raw.propertyVal || 0);
  const mortgageDebt = Number(raw.mortgageDebt || 0);
  const cardDebt = cards.reduce((s, c) => s + Number(c.balance || 0), 0);

  const totalAssets = cashTotal + equitiesVal + bondsVal + propertyVal;
  const totalLiabilities = mortgageDebt + cardDebt;
  const netWorth = totalAssets - totalLiabilities;
  const propertyEquity = Math.max(0, propertyVal - mortgageDebt);

  const income = Number(raw.monthlyIncome || 0);
  const expense = Number(raw.monthlyExpense || 0);
  const savingsRate = income > 0 ? ((income - expense) / income) * 100 : 0;
  const fireRatio = expense * 12 > 0 ? (Number(raw.annualPassive || 0) / (expense * 12)) * 100 : 0;

  return {
    ...raw, deposits, cards, brokerCash, equities, trades, dividends, ...buckets,
    cashTotal, equitiesVal, bondsVal, propertyVal, propertyEquity,
    mortgageDebt, cardDebt, totalAssets, totalLiabilities, netWorth, savingsRate, fireRatio
  };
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
        <td>
          <select data-kind="d" data-id="${d.rowId}" data-f="bucket">
            <option value="HKD_SAV" ${d.bucket==='HKD_SAV'?'selected':''}>港元活期</option>
            <option value="HKD_TD" ${d.bucket==='HKD_TD'?'selected':''}>港元定期</option>
            <option value="FX_SAV" ${d.bucket==='FX_SAV'?'selected':''}>外幣活期</option>
            <option value="FX_TD" ${d.bucket==='FX_TD'?'selected':''}>外幣定期</option>
          </select>
        </td>
        <td>
          <select data-kind="d" data-id="${d.rowId}" data-f="ccy">
            ${FX_CURRENCIES.map(c => `<option value="${c}" ${ccy===c?'selected':''}>${c}</option>`).join('')}
          </select>
        </td>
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
  state.snapshots.forEach(s => {
    (s.cards || []).forEach(c => {
      if (!state.cardFilter || c.alias === state.cardFilter) hist.push({ snapDate: s.snapDate, ...c });
    });
  });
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
  const totalMvHkd = eqList.reduce((s, e) => {
    const fx = String(e.market).toUpperCase() === 'US' ? Number(e.fxRate || 7.78) : 1;
    return s + Number(e.shares || 0) * Number(e.price || 0) * fx;
  }, 0);

  $('equityRowsBody').innerHTML = eqList.map(e => {
    const isUs = String(e.market || 'HK').toUpperCase() === 'US';
    const ccy = isUs ? 'USD' : 'HKD';
    const fx = isUs ? Number(e.fxRate || 7.78) : 1;
    const ticker = String(e.ticker || '').trim();
    const shares = Number(e.shares || 0);
    const price = Number(e.price || 0);
    const avgCost = Number(e.avgCost || 0);
    const prevClose = Number(e.prevClose || price);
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

  $('dividendRowsBody').innerHTML = state.dividends.map(d => {
    const net = Number(d.gross || 0) - Number(d.fee || 0);
    return `
      <tr>
        <td><input type="date" value="${d.date || ''}" data-kind="v" data-id="${d.rowId}" data-f="date" /></td>
        <td><input type="text" style="width:80px" value="${d.broker || ''}" data-kind="v" data-id="${d.rowId}" data-f="broker" /></td>
        <td><input type="text" style="width:76px" value="${d.ticker || ''}" data-kind="v" data-id="${d.rowId}" data-f="ticker" /></td>
        <td><select data-kind="v" data-id="${d.rowId}" data-f="ccy"><option value="HKD" ${d.ccy!=='USD'?'selected':''}>HKD</option><option value="USD" ${d.ccy==='USD'?'selected':''}>USD</option></select></td>
        <td><input type="number" step="0.01" inputmode="decimal" style="width:84px" value="${d.gross || 0}" data-kind="v" data-id="${d.rowId}" data-f="gross" /></td>
        <td><input type="number" step="0.01" inputmode="decimal" style="width:76px" value="${d.fee || 0}" data-kind="v" data-id="${d.rowId}" data-f="fee" /></td>
        <td><strong>${fmtNum(net)}</strong></td>
        <td><button type="button" class="secondary" data-del="v:${d.rowId}">移除</button></td>
      </tr>
    `;
  }).join('');
}

function seriesValue(snap, mode) {
  if (mode === 'exclude_property') return snap.totalAssets - snap.propertyVal - snap.cardDebt;
  if (mode === 'include_gross') return snap.totalAssets;
  return snap.netWorth;
}

function renderOverview() {
  const latest = state.snapshots[state.snapshots.length - 1] || computeSnapshot({ snapDate: $('snapDate').value });
  const prev = state.snapshots.length > 1 ? state.snapshots[state.snapshots.length - 2] : null;
  const growth = prev && prev.netWorth !== 0 ? (((latest.netWorth - prev.netWorth) / Math.abs(prev.netWorth)) * 100).toFixed(2) + '%' : '—';

  $('kpiGrid').innerHTML = [
    ['最新淨資產', fmt(latest.netWorth), latest.netWorth >= 0 ? 'pos' : 'neg'],
    ['總資產', fmt(latest.totalAssets), ''],
    ['總負債', fmt(latest.totalLiabilities), 'neg'],
    ['按月增長', growth, ''],
    ['儲蓄率', `${latest.savingsRate.toFixed(1)}%`, ''],
    ['財務自由度', `${latest.fireRatio.toFixed(1)}%`, '']
  ].map(([l, v, c]) => `<div class="card"><div class="kpi-label">${l}</div><div class="kpi-value ${c}">${v}</div></div>`).join('');

  const lc = $('lineChart'), lctx = lc.getContext('2d');
  lctx.clearRect(0, 0, lc.width, lc.height);
  if (state.snapshots.length) {
    const mode = $('lineModeSelect').value;
    const pad = 42, w = lc.width - pad * 2, h = lc.height - pad * 2;
    const vals = state.snapshots.map(s => seriesValue(s, mode));
    const min = Math.min(...vals, 0), max = Math.max(...vals, 1), span = max - min || 1;
    lctx.strokeStyle = '#64748b';
    lctx.beginPath(); lctx.moveTo(pad, pad); lctx.lineTo(pad, pad + h); lctx.lineTo(pad + w, pad + h); lctx.stroke();
    lctx.strokeStyle = '#2563eb'; lctx.lineWidth = 2.5; lctx.beginPath();
    state.snapshots.forEach((s, i) => {
      const v = seriesValue(s, mode);
      const x = pad + (state.snapshots.length === 1 ? w / 2 : (i / (state.snapshots.length - 1)) * w);
      const y = pad + h - ((v - min) / span) * h;
      if (i === 0) lctx.moveTo(x, y); else lctx.lineTo(x, y);
    });
    lctx.stroke();
  }

  const pMode = $('pieModeSelect').value;
  const items = [['港元活期', latest.hkdSav], ['港元定期', latest.hkdTd], ['外幣活期', latest.fxSav], ['外幣定期', latest.fxTd], ['股票(HKD)', latest.equitiesVal], ['債券', latest.bondsVal]];
  if (pMode !== 'exclude_property') items.push(['物業', pMode === 'include_gross' ? latest.propertyVal : latest.propertyEquity]);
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
  $('historyBody').innerHTML = [...state.snapshots].reverse().map(s => `
    <tr><td>${s.snapDate}</td><td>${fmt(s.cashTotal)}</td><td>${fmt(s.equitiesVal)}</td><td>${fmt(s.propertyVal)}</td><td>${fmt(s.mortgageDebt)}</td><td>${fmt(s.cardDebt)}</td><td>${fmt(s.totalAssets)}</td><td>${fmt(s.totalLiabilities)}</td><td><strong>${fmt(s.netWorth)}</strong></td><td class="no-print"><button type="button" class="secondary" data-load="${s.snapDate}">編輯</button></td></tr>
  `).join('');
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
    snapDate: $('snapDate').value || new Date().toISOString().slice(0, 10),
    propertyVal: Number($('propertyVal').value || 0),
    bondsVal: Number($('bondsVal').value || 0),
    mortgageDebt: Number($('mortgageDebt').value || 0),
    monthlyIncome: Number($('monthlyIncome').value || 0),
    monthlyExpense: Number($('monthlyExpense').value || 0),
    annualPassive: Number($('annualPassive').value || 0),
    notes: $('snapNotes').value.trim(),
    deposits: state.deposits.map(d => ({ ...d, amount: Number(d.closing ?? d.amount ?? 0), closing: Number(d.closing ?? d.amount ?? 0) })),
    cards: state.cards,
    brokerCash: state.brokerCash,
    equities: state.equities.map(e => ({ ...e, ticker: String(e.ticker || '').trim() })),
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

async function pullFromSheet() {
  if (!state.apiUrl) return alert('請先填寫 Google Apps Script Web App URL');
  setSyncBadge('讀取中...');
  const res = await fetch(`${state.apiUrl}?action=bootstrap`);
  const data = await res.json();
  const mapByDate = arr => {
    const m = {};
    (arr || []).forEach(r => { (m[r.snapDate] = m[r.snapDate] || []).push({ ...r, rowId: r.rowId || uid(), ticker: String(r.ticker || '') }); });
    return m;
  };
  const depM = mapByDate(data.deposits), cardM = mapByDate(data.cards), bcM = mapByDate(data.brokerCash), eqM = mapByDate(data.equities), trM = mapByDate(data.trades), dvM = mapByDate(data.dividends);
  state.snapshots = (data.snapshots || []).map(s => computeSnapshot({
    ...s, deposits: depM[s.snapDate] || [], cards: cardM[s.snapDate] || [], brokerCash: bcM[s.snapDate] || [], equities: eqM[s.snapDate] || [], trades: trM[s.snapDate] || [], dividends: dvM[s.snapDate] || []
  })).sort((a, b) => String(a.snapDate).localeCompare(String(b.snapDate)));
  const latest = state.snapshots[state.snapshots.length - 1];
  if (latest) {
    state.deposits = latest.deposits; state.cards = latest.cards; state.brokerCash = latest.brokerCash; state.equities = latest.equities; state.trades = latest.trades; state.dividends = latest.dividends;
  }
  localStorage.setItem(STORAGE_KEY, JSON.stringify(state.snapshots));
  renderAll();
  setSyncBadge('已同步');
}

async function fetchFxRates() {
  if (!state.apiUrl) return alert('請先填寫 Web App URL');
  const d = $('snapDate').value;
  const ccys = [...new Set(state.deposits.map(x => String(x.ccy || 'HKD').toUpperCase()).filter(c => c !== 'HKD'))];
  for (const ccy of ccys) {
    const res = await fetch(`${state.apiUrl}?action=fxRate&ccy=${encodeURIComponent(ccy)}&date=${encodeURIComponent(d)}`);
    const data = await res.json();
    if (typeof data.rate === 'number') state.deposits.forEach(x => { if (String(x.ccy).toUpperCase() === ccy) x.fxRate = data.rate; });
  }
  renderAll();
}

async function fetchQuotes() {
  if (!state.apiUrl) return alert('請先填寫 Web App URL');
  const d = $('snapDate').value;
  for (const e of state.equities) {
    const ticker = String(e.ticker || '').trim();
    if (!ticker) continue;
    const market = String(e.market || 'HK').toUpperCase();
    const res = await fetch(`${state.apiUrl}?action=stockQuote&market=${encodeURIComponent(market)}&ticker=${encodeURIComponent(ticker)}&date=${encodeURIComponent(d)}`);
    const data = await res.json();
    if (data.name) { e.name = data.name; state.quoteNames[ticker] = data.name; }
    if (typeof data.price === 'number') e.price = data.price;
    if (typeof data.prevClose === 'number') e.prevClose = data.prevClose;
    if (market === 'US' && typeof data.fxToHkd === 'number') e.fxRate = data.fxToHkd;
  }
  renderAll();
}

function parseStatement(text) {
  const type = $('stmtTypeSelect').value;
  const clean = text.replace(/(?:opening\s*balance|previous\s*balance|期初結欠|上期結欠)[^\n]*/gi, '');
  const tailM = text.match(/(?:card\s*no|account\s*no|尾數|後四位|ending)[^\d\n]{0,20}(\d{4})\b/i) || text.match(/\b(\d{4})\s*$/m);
  const last4 = tailM ? last4Only(tailM[1]) : '';
  const amtAfter = kws => {
    for (const k of kws) {
      const m = clean.match(new RegExp(`${k}[^\\d\\n-]{0,35}(-?[0-9]{1,3}(?:,[0-9]{3})*(?:\\.[0-9]{1,2})?)`, 'i'));
      if (m) return Number(m[1].replace(/,/g, ''));
    }
    return null;
  };
  if (type === 'credit_card') {
    const bal = amtAfter(['new\\s*balance','statement\\s*balance','closing\\s*balance','total\\s*(?:amount\\s*)?due','總結欠','本期結欠','結欠總額','應繳總額']);
    const dueM = text.replace(/(?:statement\s*date|結單日)[^\n]*/gi, '').match(/(?:payment\s*due\s*date|due\s*date|到期繳款日|到期還款日|最後繳款日)[^\d\n]{0,25}(\d{4}[-/]\d{1,2}[-/]\d{1,2}|\d{1,2}[-/]\d{1,2}[-/]\d{2,4})/i);
    const dueDate = dueM ? adjustDueDateBackward(dueM[1].replace(/\//g, '-')) : '';
    const idx = state.cards.findIndex(c => last4 && last4Only(c.last4) === last4);
    if (idx >= 0) { state.cards[idx].balance = bal ?? state.cards[idx].balance; if (dueDate) state.cards[idx].dueDate = dueDate; }
    else state.cards.push({ rowId: uid(), alias: '信用卡', last4, dueDate, balance: bal ?? 0 });
    setStatus(`信用卡已合併：總結欠=${fmt(bal ?? 0)}、到期日=${dueDate || '未偵測'}`);
  } else if (type === 'bank_consolidated') {
    const bal = amtAfter(['available\\s*balance','account\\s*balance','結餘','戶口結餘']);
    if (bal !== null) {
      const idx = state.deposits.findIndex(d => last4 && last4Only(d.last4) === last4);
      if (idx >= 0) { state.deposits[idx].opening = state.deposits[idx].closing ?? state.deposits[idx].opening ?? 0; state.deposits[idx].closing = bal; }
      else state.deposits.push({ rowId: uid(), alias: '銀行戶口', last4, bucket: 'HKD_SAV', ccy: 'HKD', opening: 0, closing: bal, fxRate: 1 });
    }
    setStatus(`銀行綜合已合併：結餘=${fmt(bal ?? 0)}`);
  } else {
    const matches = [...text.matchAll(/\b(0?\d{4,5}\.HK|[A-Z]{1,5})\s+([0-9]+(?:\.[0-9]+)?)\s+([0-9]+(?:\.[0-9]+)?)/gi)];
    matches.forEach(m => {
      const ticker = String(m[1]).trim();
      const market = ticker.endsWith('.HK') || /^\d{4,5}$/.test(ticker) ? 'HK' : 'US';
      const idx = state.equities.findIndex(e => String(e.ticker) === ticker && e.market === market);
      if (idx >= 0) { state.equities[idx].shares = Number(m[2]); state.equities[idx].price = Number(m[3]); }
      else state.equities.push({ rowId: uid(), broker: '股票戶口', market, ticker, name: state.quoteNames[ticker] || '', shares: Number(m[2]), avgCost: 0, price: Number(m[3]), prevClose: Number(m[3]), fxRate: market === 'US' ? 7.78 : 1 });
    });
    setStatus(`股票已合併 ${matches.length} 項。`);
  }
  renderAll();
}

document.addEventListener('click', e => {
  const t = e.target;
  if (t.dataset.view) {
    state.activeView = t.dataset.view;
    document.querySelectorAll('#mainTabs button').forEach(b => b.classList.toggle('active-tab', b.dataset.view === state.activeView));
    document.querySelectorAll('.view-panel').forEach(p => p.classList.toggle('active', p.id === `view-${state.activeView}`));
  }
  if (t.dataset.del) {
    const [k, id] = t.dataset.del.split(':');
    if (k === 'd') state.deposits = state.deposits.filter(x => x.rowId !== id);
    if (k === 'c') state.cards = state.cards.filter(x => x.rowId !== id);
    if (k === 'b') state.brokerCash = state.brokerCash.filter(x => x.rowId !== id);
    if (k === 'e') state.equities = state.equities.filter(x => x.rowId !== id);
    if (k === 't') state.trades = state.trades.filter(x => x.rowId !== id);
    if (k === 'v') state.dividends = state.dividends.filter(x => x.rowId !== id);
    renderAll();
  }
  if (t.dataset.load) {
    const s = state.snapshots.find(x => String(x.snapDate) === String(t.dataset.load));
    if (!s) return;
    $('snapDate').value = s.snapDate; $('propertyVal').value = s.propertyVal || 0; $('bondsVal').value = s.bondsVal || 0; $('mortgageDebt').value = s.mortgageDebt || 0; $('monthlyIncome').value = s.monthlyIncome || 0; $('monthlyExpense').value = s.monthlyExpense || 0; $('annualPassive').value = s.annualPassive || 0; $('snapNotes').value = s.notes || '';
    state.deposits = [...(s.deposits || [])]; state.cards = [...(s.cards || [])]; state.brokerCash = [...(s.brokerCash || [])]; state.equities = [...(s.equities || [])]; state.trades = [...(s.trades || [])]; state.dividends = [...(s.dividends || [])];
    renderAll();
  }
});

document.addEventListener('change', e => {
  const t = e.target;
  if (!t.dataset.kind) return;
  const map = { d: state.deposits, c: state.cards, b: state.brokerCash, e: state.equities, t: state.trades, v: state.dividends };
  const row = map[t.dataset.kind]?.find(x => x.rowId === t.dataset.id);
  if (!row) return;
  const f = t.dataset.f;
  const numFields = ['opening','closing','fxRate','balance','hkd','usd','usdFx','shares','avgCost','price','qty','fee','gross'];
  row[f] = f === 'last4' ? last4Only(t.value) : (numFields.includes(f) ? Number(t.value || 0) : (f === 'ticker' ? String(t.value).trim() : t.value));
  if (t.dataset.kind === 'c' && f === 'alias' && !row.dueDate) {
    const prevCard = [...state.snapshots].reverse().flatMap(s => s.cards || []).find(x => x.alias === row.alias && x.dueDate);
    if (prevCard) row.dueDate = addOneMonthAdjusted(prevCard.dueDate);
  }
  if (t.dataset.kind === 'c' && f === 'dueDate') row.dueDate = adjustDueDateBackward(row.dueDate);
  renderAll();
});

$('addDepositBtn').addEventListener('click', () => {
  const prev = state.snapshots[state.snapshots.length - 1]?.deposits?.[0];
  state.deposits.push({ rowId: uid(), alias: '', last4: '', bucket: 'HKD_SAV', ccy: 'HKD', opening: prev ? Number(prev.closing ?? prev.amount ?? 0) : 0, closing: 0, fxRate: 1 });
  renderAll();
});
$('addCardBtn').addEventListener('click', () => { state.cards.push({ rowId: uid(), alias: '', last4: '', dueDate: '', balance: 0 }); renderAll(); });
$('addBrokerCashBtn').addEventListener('click', () => { state.brokerCash.push({ rowId: uid(), broker: '', hkd: 0, usd: 0, usdFx: 7.78 }); renderAll(); });
$('addEquityBtn').addEventListener('click', () => { state.equities.push({ rowId: uid(), broker: '', market: 'HK', ticker: '', name: '', shares: 0, avgCost: 0, price: 0, prevClose: 0, fxRate: 1 }); renderAll(); });
$('addTradeBtn').addEventListener('click', () => { state.trades.push({ rowId: uid(), date: $('snapDate').value, broker: '', market: 'HK', ticker: '', side: 'BUY', qty: 0, price: 0, fee: 0 }); renderAll(); });
$('addDividendBtn').addEventListener('click', () => { state.dividends.push({ rowId: uid(), date: $('snapDate').value, broker: '', ticker: '', ccy: 'HKD', gross: 0, fee: 0 }); renderAll(); });

$('resetFormBtn').addEventListener('click', () => {
  ['propertyVal','bondsVal','mortgageDebt','monthlyIncome','monthlyExpense','annualPassive'].forEach(id => $(id).value = 0);
  $('snapNotes').value = '';
  state.deposits = []; state.cards = []; state.brokerCash = []; state.equities = []; state.trades = []; state.dividends = [];
  renderAll();
});

$('snapshotForm').addEventListener('submit', async e => { e.preventDefault(); await saveAndSync(); });
$('syncPullBtn').addEventListener('click', pullFromSheet);
$('fetchFxBtn').addEventListener('click', fetchFxRates);
$('fetchQuotesBtn').addEventListener('click', fetchQuotes);
$('bankFilterSelect').addEventListener('change', e => { state.bankFilter = e.target.value; renderBankView(); });
$('cardFilterSelect').addEventListener('change', e => { state.cardFilter = e.target.value; renderCardsView(); });
$('brokerFilterSelect').addEventListener('change', e => { state.brokerFilter = e.target.value; renderStocksView(); });
$('lineModeSelect').addEventListener('change', renderOverview);
$('pieModeSelect').addEventListener('change', renderOverview);
$('snapshotPicker').addEventListener('change', e => e.target.value && document.querySelector(`[data-load="${e.target.value}"]`)?.click());
$('parseBtn').addEventListener('click', () => parseStatement($('stmtText').value));
$('printBtn').addEventListener('click', () => window.print());
$('exportCsvBtn').addEventListener('click', () => {
  const cols = ['snapDate','cashTotal','equitiesVal','bondsVal','propertyVal','mortgageDebt','cardDebt','totalAssets','totalLiabilities','netWorth','savingsRate','notes'];
  const csv = [cols.join(','), ...state.snapshots.map(s => cols.map(c => JSON.stringify(s[c] ?? '')).join(','))].join('\n');
  const a = document.createElement('a');
  a.href = URL.createObjectURL(new Blob([csv], { type: 'text/csv;charset=utf-8;' }));
  a.download = `wealth-${new Date().toISOString().slice(0, 10)}.csv`;
  a.click();
});
$('apiUrlInput').value = state.apiUrl;
$('apiUrlInput').addEventListener('change', e => { state.apiUrl = e.target.value.trim(); localStorage.setItem(API_URL_KEY, state.apiUrl); });

if ('serviceWorker' in navigator) navigator.serviceWorker.register('./sw.js').catch(() => {});
try { state.snapshots = JSON.parse(localStorage.getItem(STORAGE_KEY) || '[]').map(computeSnapshot); } catch { state.snapshots = []; }
$('snapDate').value = new Date().toISOString().slice(0, 10);
renderAll();
