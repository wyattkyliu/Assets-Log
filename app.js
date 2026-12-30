const STORAGE_KEY = 'hk_wealth_snapshots_v3';
const API_URL_KEY = 'hk_wealth_api_url_v1';
const COLORS = ['#2563eb', '#059669', '#d97706', '#7c3aed', '#0891b2', '#db2777', '#65a30d'];

const state = {
  snapshots: [],
  deposits: [],
  cards: [],
  equities: [],
  apiUrl: localStorage.getItem(API_URL_KEY) || '',
  calcTargetEl: null
};

const $ = id => document.getElementById(id);
const fmt = n => 'HK$' + Number(n || 0).toLocaleString('en-HK', { maximumFractionDigits: 0 });
const last4Only = v => String(v || '').replace(/\D/g, '').slice(-4);
const setStatus = msg => { $('statusBar').textContent = msg; };

function calcEquitiesTotal(equities = []) {
  return equities.reduce((sum, e) => sum + Number(e.shares || 0) * Number(e.price || 0), 0);
}

function calcDepositsByBucket(deposits = []) {
  const b = { hkdSav: 0, hkdTd: 0, fxSav: 0, fxTd: 0 };
  deposits.forEach(d => {
    const rate = String(d.ccy || 'HKD').toUpperCase() === 'HKD' ? 1 : Number(d.fxRate || 1);
    const hkd = Number(d.amount || 0) * rate;
    if (d.bucket === 'HKD_TD') b.hkdTd += hkd;
    else if (d.bucket === 'FX_SAV') b.fxSav += hkd;
    else if (d.bucket === 'FX_TD') b.fxTd += hkd;
    else b.hkdSav += hkd;
  });
  return b;
}

function computeSnapshot(raw) {
  const deposits = Array.isArray(raw.deposits) ? raw.deposits : [];
  const cards = Array.isArray(raw.cards) ? raw.cards : [];
  const equities = Array.isArray(raw.equities) ? raw.equities : [];

  const buckets = calcDepositsByBucket(deposits);
  const cashTotal = buckets.hkdSav + buckets.hkdTd + buckets.fxSav + buckets.fxTd;
  const equitiesVal = calcEquitiesTotal(equities);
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
    ...raw,
    deposits, cards, equities,
    ...buckets,
    cashTotal, equitiesVal, bondsVal, propertyVal, propertyEquity,
    mortgageDebt, cardDebt, totalAssets, totalLiabilities, netWorth,
    savingsRate, fireRatio
  };
}

function renderRows() {
  $('depositRowsBody').innerHTML = state.deposits.map((d, i) => `
    <tr>
      <td><input type="text" value="${d.alias || ''}" data-d="${i}" data-f="alias" /></td>
      <td><input type="text" inputmode="numeric" maxlength="4" style="width:72px" value="${last4Only(d.last4)}" data-d="${i}" data-f="last4" /></td>
      <td>
        <select data-d="${i}" data-f="bucket">
          <option value="HKD_SAV" ${d.bucket==='HKD_SAV'?'selected':''}>港元活期</option>
          <option value="HKD_TD" ${d.bucket==='HKD_TD'?'selected':''}>港元定期</option>
          <option value="FX_SAV" ${d.bucket==='FX_SAV'?'selected':''}>外幣活期</option>
          <option value="FX_TD" ${d.bucket==='FX_TD'?'selected':''}>外幣定期</option>
        </select>
      </td>
      <td><input type="text" style="width:68px" value="${d.ccy || 'HKD'}" data-d="${i}" data-f="ccy" /></td>
      <td>
        <span class="num-wrap">
          <input type="number" step="0.01" inputmode="decimal" style="width:110px" value="${d.amount || 0}" data-d="${i}" data-f="amount" />
          <button type="button" class="secondary calc-btn" data-row-calc="d:${i}:amount">🧮</button>
        </span>
      </td>
      <td><input type="number" step="0.0001" inputmode="decimal" style="width:90px" value="${d.fxRate || 1}" data-d="${i}" data-f="fxRate" /></td>
      <td><button type="button" class="secondary" data-del="d:${i}">移除</button></td>
    </tr>
  `).join('');

  $('cardRowsBody').innerHTML = state.cards.map((c, i) => `
    <tr>
      <td><input type="text" value="${c.alias || ''}" data-c="${i}" data-f="alias" /></td>
      <td><input type="text" inputmode="numeric" maxlength="4" style="width:72px" value="${last4Only(c.last4)}" data-c="${i}" data-f="last4" /></td>
      <td><input type="date" value="${c.dueDate || ''}" data-c="${i}" data-f="dueDate" /></td>
      <td>
        <span class="num-wrap">
          <input type="number" step="0.01" inputmode="decimal" style="width:120px" value="${c.balance || 0}" data-c="${i}" data-f="balance" />
          <button type="button" class="secondary calc-btn" data-row-calc="c:${i}:balance">🧮</button>
        </span>
      </td>
      <td><button type="button" class="secondary" data-del="c:${i}">移除</button></td>
    </tr>
  `).join('');

  $('equityRowsBody').innerHTML = state.equities.map((e, i) => {
    const mv = Number(e.shares || 0) * Number(e.price || 0);
    return `
      <tr>
        <td><input type="text" style="width:90px" value="${e.broker || ''}" data-e="${i}" data-f="broker" /></td>
        <td>
          <select data-e="${i}" data-f="market">
            <option value="HK" ${e.market==='HK'?'selected':''}>HK</option>
            <option value="US" ${e.market==='US'?'selected':''}>US</option>
          </select>
        </td>
        <td><input type="text" style="width:82px" value="${e.ticker || ''}" data-e="${i}" data-f="ticker" /></td>
        <td><input type="number" step="0.0001" inputmode="decimal" style="width:96px" value="${e.shares || 0}" data-e="${i}" data-f="shares" /></td>
        <td><input type="number" step="0.01" inputmode="decimal" style="width:92px" value="${e.avgCost || 0}" data-e="${i}" data-f="avgCost" /></td>
        <td><input type="number" step="0.01" inputmode="decimal" style="width:92px" value="${e.price || 0}" data-e="${i}" data-f="price" /></td>
        <td><strong>${fmt(mv)}</strong></td>
        <td><button type="button" class="secondary" data-del="e:${i}">移除</button></td>
      </tr>
    `;
  }).join('');
}

function resetAllFields() {
  ['propertyVal', 'bondsVal', 'mortgageDebt', 'monthlyIncome', 'monthlyExpense', 'annualPassive']
    .forEach(id => { $(id).value = 0; });
  $('snapNotes').value = '';
  state.deposits = [];
  state.cards = [];
  state.equities = [];
  renderRows();
  setStatus('已將目前表單欄位歸零。');
}

function extractAmountAfter(text, keywords) {
  for (const kw of keywords) {
    const re = new RegExp(`${kw}[^\\d\\n-]{0,35}(-?[0-9]{1,3}(?:,[0-9]{3})*(?:\\.[0-9]{1,2})?)`, 'i');
    const m = text.match(re);
    if (m) return Number(m[1].replace(/,/g, ''));
  }
  return null;
}

function extractDueDate(text) {
  const cleaned = text.replace(/(?:statement\s*date|結單日)[^\n]*/gi, '');
  const patterns = [
    /(?:payment\s*due\s*date|due\s*date|到期繳款日|到期還款日|最後繳款日)[^\d\n]{0,25}(\d{4}[-/]\d{1,2}[-/]\d{1,2})/i,
    /(?:payment\s*due\s*date|due\s*date|到期繳款日|到期還款日|最後繳款日)[^\d\n]{0,25}(\d{1,2}[-/]\d{1,2}[-/]\d{2,4})/i,
    /(?:payment\s*due\s*date|due\s*date|到期繳款日|到期還款日|最後繳款日)[^A-Za-z0-9\n]{0,25}(\d{1,2}\s+(?:Jan|Feb|Mar|Apr|May|Jun|Jul|Aug|Sep|Oct|Nov|Dec)[a-z]*\s+\d{2,4})/i
  ];
  for (const re of patterns) {
    const m = cleaned.match(re);
    if (m) return m[1];
  }
  return '';
}

function mergeDeposit(entry) {
  const idx = state.deposits.findIndex(d =>
    (entry.last4 && last4Only(d.last4) === entry.last4 && d.bucket === entry.bucket && d.ccy === entry.ccy) ||
    (entry.alias && d.alias === entry.alias && d.ccy === entry.ccy)
  );
  if (idx >= 0) state.deposits[idx] = { ...state.deposits[idx], ...entry };
  else state.deposits.push(entry);
}

function mergeCard(entry) {
  const idx = state.cards.findIndex(c =>
    (entry.last4 && last4Only(c.last4) === entry.last4) ||
    (entry.alias && entry.alias !== '匯入信用卡' && c.alias === entry.alias)
  );
  if (idx >= 0) {
    state.cards[idx] = {
      ...state.cards[idx],
      balance: entry.balance ?? state.cards[idx].balance,
      dueDate: entry.dueDate || state.cards[idx].dueDate
    };
  } else {
    state.cards.push(entry);
  }
}

function mergeEquity(entry) {
  const idx = state.equities.findIndex(e =>
    String(e.ticker || '').toUpperCase() === String(entry.ticker || '').toUpperCase() &&
    e.market === entry.market
  );
  if (idx >= 0) state.equities[idx] = { ...state.equities[idx], ...entry };
  else state.equities.push(entry);
}

function parseStatement(text) {
  const noOpening = text.replace(/(?:opening\s*balance|previous\s*balance|期初結欠|上期結欠)[^\n]*/gi, '');
  const last4Match = text.match(/(?:card\s*no|account\s*no|尾數|後四位|ending)[^\d\n]{0,20}(\d{4})\b/i)
    || text.match(/\b(\d{4})\s*$/m);
  const last4 = last4Match ? last4Only(last4Match[1]) : '';

  const cardBal = extractAmountAfter(noOpening, [
    'new\\s*balance', 'statement\\s*balance', 'closing\\s*balance',
    'total\\s*(?:amount\\s*)?due', '總結欠', '本期結欠', '結欠總額', '應繳總額'
  ]);
  const dueDate = extractDueDate(text);

  const hkdBal = extractAmountAfter(noOpening, ['available\\s*balance', 'account\\s*balance', '結餘', '戶口結餘']);
  const fxMatch = noOpening.match(/\b(USD|EUR|GBP|JPY|CNY|AUD|CAD|SGD)\s*[:=]?\s*([0-9]{1,3}(?:,[0-9]{3})*(?:\.[0-9]{1,2})?)/i);

  let updated = [];
  if (cardBal !== null || dueDate) {
    mergeCard({ alias: '信用卡', last4, dueDate, balance: cardBal ?? 0 });
    updated.push(`卡數=${fmt(cardBal ?? 0)}、到期日=${dueDate || '未偵測'}`);
  }
  if (hkdBal !== null && !cardBal) {
    mergeDeposit({ alias: '存款戶口', last4, bucket: 'HKD_SAV', ccy: 'HKD', amount: hkdBal, fxRate: 1 });
    updated.push(`存款=${fmt(hkdBal)}`);
  }
  if (fxMatch) {
    const ccy = fxMatch[1].toUpperCase();
    const amt = Number(fxMatch[2].replace(/,/g, ''));
    mergeDeposit({ alias: `${ccy}戶口`, last4, bucket: 'FX_SAV', ccy, amount: amt, fxRate: state.deposits.find(d => d.ccy === ccy)?.fxRate || 1 });
    updated.push(`外幣 ${ccy}=${amt}`);
  }

  const eqMatches = [...text.matchAll(/\b(0?\d{4,5}\.HK|[A-Z]{1,5})\s+(?:SHARES|股)?\s*([0-9]+(?:\.[0-9]+)?)\s+([0-9]+(?:\.[0-9]+)?)/gi)];
  eqMatches.forEach(m => {
    const ticker = m[1].toUpperCase();
    const market = ticker.endsWith('.HK') || /^\d{4,5}$/.test(ticker) ? 'HK' : 'US';
    mergeEquity({ broker: '月結單', market, ticker, shares: Number(m[2]), avgCost: 0, price: Number(m[3]) });
  });
  if (eqMatches.length) updated.push(`股票=${eqMatches.length}項`);

  renderRows();
  setStatus(updated.length ? `已主動合併：${updated.join('；')}` : '未能辨識目標欄位，請核對文字或手動輸入。');
}

function evalSimpleMath(expr) {
  const clean = String(expr || '').replace(/\s+/g, '');
  if (!/^[0-9+\-*/().]+$/.test(clean)) return null;
  const fn = new Function(`"use strict"; return (${clean});`);
  const val = fn();
  return typeof val === 'number' && Number.isFinite(val) ? Number(val.toFixed(4)) : null;
}

function openCalc(inputEl) {
  state.calcTargetEl = inputEl;
  $('calcExpr').value = inputEl.value || '0';
  $('calcModal').classList.add('open');
  $('calcExpr').focus();
}

function initCalc() {
  const keys = ['7','8','9','/','4','5','6','*','1','2','3','-','0','.','C','+','⌫','='];
  $('calcKeys').innerHTML = keys.map(k => `<button type="button" class="${'/*-+='.includes(k)?'':'secondary'}" data-k="${k}">${k}</button>`).join('');
  $('calcKeys').addEventListener('click', e => {
    const k = e.target.dataset.k;
    if (!k) return;
    const el = $('calcExpr');
    if (k === 'C') { el.value = '0'; return; }
    if (k === '⌫') { el.value = el.value.slice(0, -1) || '0'; return; }
    if (k === '=') {
      const res = evalSimpleMath(el.value);
      if (res !== null && state.calcTargetEl) {
        state.calcTargetEl.value = res;
        state.calcTargetEl.dispatchEvent(new Event('change', { bubbles: true }));
      }
      $('calcModal').classList.remove('open');
      return;
    }
    el.value = el.value === '0' ? k : el.value + k;
  });
  $('calcCloseBtn').addEventListener('click', () => $('calcModal').classList.remove('open'));
}

function saveLocal() { localStorage.setItem(STORAGE_KEY, JSON.stringify(state.snapshots)); }
function loadLocal() {
  try {
    state.snapshots = JSON.parse(localStorage.getItem(STORAGE_KEY) || '[]')
      .map(computeSnapshot).sort((a, b) => String(a.snapDate).localeCompare(String(b.snapDate)));
  } catch { state.snapshots = []; }
}

async function syncAllToSheet(snap) {
  if (!state.apiUrl) {
    setStatus('未填寫 Web App URL，已儲存於本機。');
    return;
  }
  try {
    const res = await fetch(state.apiUrl, {
      method: 'POST',
      headers: { 'Content-Type': 'text/plain;charset=utf-8' },
      body: JSON.stringify({
        action: 'syncAll',
        snapshot: snap,
        deposits: snap.deposits,
        cards: snap.cards,
        equities: snap.equities
      })
    });
    const txt = await res.text();
    setStatus(`後台同步完成 (HTTP ${res.status})：${txt.slice(0, 140)}`);
  } catch (err) {
    setStatus(`後台同步失敗：${err.message}`);
  }
}

async function pullFromSheet() {
  if (!state.apiUrl) return alert('請先填寫 Google Apps Script Web App URL');
  try {
    const res = await fetch(`${state.apiUrl}?action=bootstrap`);
    const data = await res.json();
    const depMap = {}, cardMap = {}, eqMap = {};
    (data.deposits || []).forEach(r => { (depMap[r.snapDate] = depMap[r.snapDate] || []).push(r); });
    (data.cards || []).forEach(r => { (cardMap[r.snapDate] = cardMap[r.snapDate] || []).push(r); });
    (data.equities || []).forEach(r => { (eqMap[r.snapDate] = eqMap[r.snapDate] || []).push(r); });

    state.snapshots = (data.snapshots || []).map(s => computeSnapshot({
      ...s,
      deposits: depMap[s.snapDate] || [],
      cards: cardMap[s.snapDate] || [],
      equities: eqMap[s.snapDate] || []
    })).sort((a, b) => String(a.snapDate).localeCompare(String(b.snapDate)));
    saveLocal();
    renderAll();
    setStatus(`已從後台讀取 ${state.snapshots.length} 筆快照。`);
  } catch (err) {
    setStatus(`讀取失敗：${err.message}`);
  }
}

async function fetchFx() {
  if (!state.apiUrl) return alert('請先填寫 Web App URL');
  const dateStr = $('snapDate').value;
  const ccys = [...new Set(state.deposits.map(d => String(d.ccy || 'HKD').toUpperCase()).filter(c => c !== 'HKD'))];
  for (const ccy of ccys) {
    const res = await fetch(`${state.apiUrl}?action=fxRate&ccy=${encodeURIComponent(ccy)}&date=${encodeURIComponent(dateStr)}`);
    const data = await res.json();
    if (typeof data.rate === 'number') {
      state.deposits.forEach(d => { if (String(d.ccy).toUpperCase() === ccy) d.fxRate = data.rate; });
    }
  }
  renderRows();
  setStatus(`已更新 ${dateStr} 外幣匯率。`);
}

function renderKpis(latest) {
  const prev = state.snapshots.length > 1 ? state.snapshots[state.snapshots.length - 2] : null;
  const growth = prev && prev.netWorth !== 0 ? (((latest.netWorth - prev.netWorth) / Math.abs(prev.netWorth)) * 100).toFixed(2) + '%' : '—';
  const cards = [
    ['最新淨資產', fmt(latest.netWorth), latest.netWorth >= 0 ? 'pos' : 'neg'],
    ['總資產', fmt(latest.totalAssets), ''],
    ['總負債', fmt(latest.totalLiabilities), 'neg'],
    ['按月增長', growth, ''],
    ['儲蓄率', `${latest.savingsRate.toFixed(1)}%`, ''],
    ['財務自由度', `${latest.fireRatio.toFixed(1)}%`, '']
  ];
  $('kpiGrid').innerHTML = cards.map(([l, v, c]) => `<div class="card"><div class="kpi-label">${l}</div><div class="kpi-value ${c}">${v}</div></div>`).join('');
}

function renderLineChart() {
  const c = $('lineChart'), ctx = c.getContext('2d');
  ctx.clearRect(0, 0, c.width, c.height);
  if (!state.snapshots.length) return;
  const pad = 42, w = c.width - pad * 2, h = c.height - pad * 2;
  const vals = state.snapshots.map(s => s.netWorth);
  const min = Math.min(...vals, 0), max = Math.max(...vals, 1), span = max - min || 1;
  ctx.strokeStyle = '#64748b';
  ctx.beginPath(); ctx.moveTo(pad, pad); ctx.lineTo(pad, pad + h); ctx.lineTo(pad + w, pad + h); ctx.stroke();
  ctx.strokeStyle = '#2563eb'; ctx.lineWidth = 2.5; ctx.beginPath();
  state.snapshots.forEach((s, i) => {
    const x = pad + (state.snapshots.length === 1 ? w / 2 : (i / (state.snapshots.length - 1)) * w);
    const y = pad + h - ((s.netWorth - min) / span) * h;
    if (i === 0) ctx.moveTo(x, y); else ctx.lineTo(x, y);
  });
  ctx.stroke();
}

function renderPieChart(latest) {
  const mode = $('pieModeSelect').value;
  const items = [
    ['港元活期', latest.hkdSav], ['港元定期', latest.hkdTd],
    ['外幣活期', latest.fxSav], ['外幣定期', latest.fxTd],
    ['股票', latest.equitiesVal], ['債券', latest.bondsVal]
  ];
  if (mode !== 'exclude_property') {
    items.push(['物業', mode === 'include_gross' ? latest.propertyVal : latest.propertyEquity]);
  }
  const active = items.filter(([, v]) => Number(v) > 0);
  const total = active.reduce((s, [, v]) => s + Number(v), 0);
  const c = $('pieChart'), ctx = c.getContext('2d');
  ctx.clearRect(0, 0, c.width, c.height);
  const cx = c.width / 2, cy = c.height / 2, r = Math.min(cx, cy) - 16;
  let start = -Math.PI / 2;
  active.forEach(([, v], i) => {
    const ang = (v / (total || 1)) * Math.PI * 2;
    ctx.fillStyle = COLORS[i % COLORS.length];
    ctx.beginPath(); ctx.moveTo(cx, cy); ctx.arc(cx, cy, r, start, start + ang); ctx.closePath(); ctx.fill();
    start += ang;
  });
  $('pieLegend').innerHTML = active.map(([l, v], i) =>
    `<span class="legend-item"><span class="swatch" style="background:${COLORS[i % COLORS.length]}"></span>${l}: ${fmt(v)} (${total ? ((v/total)*100).toFixed(1) : '0.0'}%)</span>`
  ).join('');
}

function renderHistory() {
  $('snapshotPicker').innerHTML = '<option value="">選擇快照載入...</option>' +
    state.snapshots.map(s => `<option value="${s.snapDate}">${s.snapDate}</option>`).join('');
  $('historyBody').innerHTML = [...state.snapshots].reverse().map(s => `
    <tr>
      <td>${s.snapDate}</td><td>${fmt(s.cashTotal)}</td><td>${fmt(s.equitiesVal)}</td>
      <td>${fmt(s.propertyVal)}</td><td>${fmt(s.mortgageDebt)}</td><td>${fmt(s.cardDebt)}</td>
      <td>${fmt(s.totalAssets)}</td><td>${fmt(s.totalLiabilities)}</td><td><strong>${fmt(s.netWorth)}</strong></td>
      <td class="no-print"><button type="button" class="secondary" data-load="${s.snapDate}">編輯</button></td>
    </tr>
  `).join('');
}

function loadSnapshot(dateStr) {
  const s = state.snapshots.find(x => String(x.snapDate) === String(dateStr));
  if (!s) return;
  $('snapDate').value = s.snapDate;
  $('propertyVal').value = s.propertyVal || 0;
  $('bondsVal').value = s.bondsVal || 0;
  $('mortgageDebt').value = s.mortgageDebt || 0;
  $('monthlyIncome').value = s.monthlyIncome || 0;
  $('monthlyExpense').value = s.monthlyExpense || 0;
  $('annualPassive').value = s.annualPassive || 0;
  $('snapNotes').value = s.notes || '';
  state.deposits = (s.deposits || []).map(d => ({ ...d, last4: last4Only(d.last4) }));
  state.cards = (s.cards || []).map(c => ({ ...c, last4: last4Only(c.last4) }));
  state.equities = [...(s.equities || [])];
  renderRows();
}

function renderAll() {
  const latest = state.snapshots[state.snapshots.length - 1] || computeSnapshot({ snapDate: new Date().toISOString().slice(0, 10) });
  renderKpis(latest); renderLineChart(); renderPieChart(latest); renderHistory();
}

function collectCurrentSnapshot() {
  return computeSnapshot({
    snapDate: $('snapDate').value,
    deposits: state.deposits,
    cards: state.cards,
    equities: state.equities,
    propertyVal: Number($('propertyVal').value || 0),
    bondsVal: Number($('bondsVal').value || 0),
    mortgageDebt: Number($('mortgageDebt').value || 0),
    monthlyIncome: Number($('monthlyIncome').value || 0),
    monthlyExpense: Number($('monthlyExpense').value || 0),
    annualPassive: Number($('annualPassive').value || 0),
    notes: $('snapNotes').value.trim()
  });
}

document.addEventListener('click', e => {
  const calcTargetId = e.target.dataset.calcTarget;
  if (calcTargetId) return openCalc($(calcTargetId));

  const rowCalc = e.target.dataset.rowCalc;
  if (rowCalc) {
    const [kind, idxStr, field] = rowCalc.split(':');
    const idx = Number(idxStr);
    const arr = kind === 'd' ? state.deposits : state.cards;
    const proxy = {
      value: arr[idx]?.[field] ?? 0,
      dispatchEvent: () => { arr[idx][field] = Number(proxy.value || 0); renderRows(); }
    };
    openCalc(proxy);
    return;
  }

  const del = e.target.dataset.del;
  if (del) {
    const [kind, idxStr] = del.split(':');
    const idx = Number(idxStr);
    if (kind === 'd') state.deposits.splice(idx, 1);
    if (kind === 'c') state.cards.splice(idx, 1);
    if (kind === 'e') state.equities.splice(idx, 1);
    renderRows();
    return;
  }

  if (e.target.dataset.load) loadSnapshot(e.target.dataset.load);
});

document.addEventListener('change', e => {
  const t = e.target;
  if (t.dataset.d !== undefined) {
    const i = Number(t.dataset.d), f = t.dataset.f;
    state.deposits[i][f] = f === 'last4' ? last4Only(t.value) : (['amount','fxRate'].includes(f) ? Number(t.value || 0) : t.value);
    if (f === 'last4') t.value = state.deposits[i][f];
  } else if (t.dataset.c !== undefined) {
    const i = Number(t.dataset.c), f = t.dataset.f;
    state.cards[i][f] = f === 'last4' ? last4Only(t.value) : (f === 'balance' ? Number(t.value || 0) : t.value);
    if (f === 'last4') t.value = state.cards[i][f];
  } else if (t.dataset.e !== undefined) {
    const i = Number(t.dataset.e), f = t.dataset.f;
    state.equities[i][f] = ['shares','avgCost','price'].includes(f) ? Number(t.value || 0) : t.value;
    renderRows();
  }
});

$('addDepositBtn').addEventListener('click', () => {
  state.deposits.push({ alias: '', last4: '', bucket: 'HKD_SAV', ccy: 'HKD', amount: 0, fxRate: 1 });
  renderRows();
});
$('addCardBtn').addEventListener('click', () => {
  state.cards.push({ alias: '', last4: '', dueDate: '', balance: 0 });
  renderRows();
});
$('addEquityBtn').addEventListener('click', () => {
  state.equities.push({ broker: '', market: 'HK', ticker: '', shares: 0, avgCost: 0, price: 0 });
  renderRows();
});
$('resetFormBtn').addEventListener('click', resetAllFields);

$('snapshotForm').addEventListener('submit', async e => {
  e.preventDefault();
  const snap = collectCurrentSnapshot();
  const idx = state.snapshots.findIndex(x => String(x.snapDate) === String(snap.snapDate));
  if (idx >= 0) state.snapshots[idx] = snap; else state.snapshots.push(snap);
  state.snapshots.sort((a, b) => String(a.snapDate).localeCompare(String(b.snapDate)));
  saveLocal();
  renderAll();
  await syncAllToSheet(snap);
});

$('syncPushBtn').addEventListener('click', () => syncAllToSheet(collectCurrentSnapshot()));
$('syncPullBtn').addEventListener('click', pullFromSheet);
$('fetchFxBtn').addEventListener('click', fetchFx);

$('deleteSnapBtn').addEventListener('click', async () => {
  const d = $('snapDate').value;
  state.snapshots = state.snapshots.filter(x => String(x.snapDate) !== String(d));
  saveLocal();
  renderAll();
  if (state.apiUrl) {
    await fetch(state.apiUrl, {
      method: 'POST',
      headers: { 'Content-Type': 'text/plain;charset=utf-8' },
      body: JSON.stringify({ action: 'deleteSnapshot', snapDate: d })
    });
  }
});

$('snapshotPicker').addEventListener('change', e => e.target.value && loadSnapshot(e.target.value));
$('pieModeSelect').addEventListener('change', renderAll);

$('pdfInput').addEventListener('change', async e => {
  const file = e.target.files?.[0];
  if (!file || !window.pdfjsLib) return;
  const pdf = await window.pdfjsLib.getDocument({ data: await file.arrayBuffer() }).promise;
  let txt = '';
  for (let p = 1; p <= pdf.numPages; p++) {
    const page = await pdf.getPage(p);
    const content = await page.getTextContent();
    txt += content.items.map(it => it.str).join(' ') + '\n';
  }
  $('stmtText').value = txt;
  parseStatement(txt);
});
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
$('apiUrlInput').addEventListener('change', e => {
  state.apiUrl = e.target.value.trim();
  localStorage.setItem(API_URL_KEY, state.apiUrl);
});

if ('serviceWorker' in navigator) navigator.serviceWorker.register('./sw.js').catch(() => {});
initCalc();
loadLocal();
renderRows();
$('snapDate').value = new Date().toISOString().slice(0, 10);
renderAll();
