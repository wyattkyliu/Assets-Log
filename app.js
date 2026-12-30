const STORAGE_KEY = 'hk_wealth_snapshots_v4';
const API_URL_KEY = 'hk_wealth_api_url_v1';
const COLORS = ['#2563eb', '#059669', '#d97706', '#7c3aed', '#0891b2', '#db2777', '#65a30d'];

const state = {
  snapshots: [],
  deposits: [],
  cards: [],
  equities: [],
  apiUrl: localStorage.getItem(API_URL_KEY) || '',
  calcCallback: null,
  syncTimer: null
};

const $ = id => document.getElementById(id);
const uid = () => 'r_' + Math.random().toString(36).slice(2, 9);
const fmt = n => 'HK$' + Number(n || 0).toLocaleString('en-HK', { maximumFractionDigits: 0 });
const last4Only = v => String(v || '').replace(/\D/g, '').slice(-4);
const setStatus = msg => { $('statusBar').textContent = msg; };
const setSyncBadge = msg => { $('syncBadge').textContent = msg; };

function calcDepositsByBucket(deposits = []) {
  const b = { hkdSav: 0, hkdTd: 0, fxSav: 0, fxTd: 0 };
  deposits.forEach(d => {
    const ccy = String(d.ccy || 'HKD').toUpperCase();
    const rate = ccy === 'HKD' ? 1 : Number(d.fxRate || 1);
    const hkd = Number(d.amount || 0) * rate;
    if (d.bucket === 'HKD_TD') b.hkdTd += hkd;
    else if (d.bucket === 'FX_SAV') b.fxSav += hkd;
    else if (d.bucket === 'FX_TD') b.fxTd += hkd;
    else b.hkdSav += hkd;
  });
  return b;
}

function calcEquitiesTotalHkd(equities = []) {
  return equities.reduce((sum, e) => {
    const isUs = String(e.market || 'HK').toUpperCase() === 'US';
    const rate = isUs ? Number(e.fxRate || 7.78) : 1;
    return sum + Number(e.shares || 0) * Number(e.price || 0) * rate;
  }, 0);
}

function computeSnapshot(raw) {
  const deposits = Array.isArray(raw.deposits) ? raw.deposits.map(d => ({ ...d, rowId: d.rowId || uid() })) : [];
  const cards = Array.isArray(raw.cards) ? raw.cards.map(c => ({ ...c, rowId: c.rowId || uid() })) : [];
  const equities = Array.isArray(raw.equities) ? raw.equities.map(e => ({ ...e, rowId: e.rowId || uid() })) : [];

  const buckets = calcDepositsByBucket(deposits);
  const cashTotal = buckets.hkdSav + buckets.hkdTd + buckets.fxSav + buckets.fxTd;
  const equitiesVal = calcEquitiesTotalHkd(equities);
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
  $('depositRowsBody').innerHTML = state.deposits.map(d => {
    const ccy = String(d.ccy || 'HKD').toUpperCase();
    const rate = ccy === 'HKD' ? 1 : Number(d.fxRate || 1);
    const hkdVal = Number(d.amount || 0) * rate;
    return `
      <tr data-row-id="${d.rowId}">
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
        <td><input type="text" style="width:64px" value="${ccy}" data-kind="d" data-id="${d.rowId}" data-f="ccy" /></td>
        <td><input type="text" readonly data-calc-input data-label="${d.alias || ccy} 結餘" style="width:110px" value="${d.amount || 0}" data-kind="d" data-id="${d.rowId}" data-f="amount" /></td>
        <td><input type="text" readonly data-calc-input data-label="${ccy}/HKD 匯率" style="width:88px" value="${rate}" data-kind="d" data-id="${d.rowId}" data-f="fxRate" /></td>
        <td>${fmt(hkdVal)}</td>
        <td><button type="button" class="secondary" data-del="d:${d.rowId}">移除</button></td>
      </tr>
    `;
  }).join('');

  $('cardRowsBody').innerHTML = state.cards.map(c => `
    <tr data-row-id="${c.rowId}">
      <td><input type="text" value="${c.alias || ''}" data-kind="c" data-id="${c.rowId}" data-f="alias" /></td>
      <td><input type="text" inputmode="numeric" maxlength="4" style="width:70px" value="${last4Only(c.last4)}" data-kind="c" data-id="${c.rowId}" data-f="last4" /></td>
      <td><input type="date" value="${c.dueDate || ''}" data-kind="c" data-id="${c.rowId}" data-f="dueDate" /></td>
      <td><input type="text" readonly data-calc-input data-label="${c.alias || '信用卡'} 總結欠" style="width:120px" value="${c.balance || 0}" data-kind="c" data-id="${c.rowId}" data-f="balance" /></td>
      <td><button type="button" class="secondary" data-del="c:${c.rowId}">移除</button></td>
    </tr>
  `).join('');

  $('equityRowsBody').innerHTML = state.equities.map(e => {
    const isUs = String(e.market || 'HK').toUpperCase() === 'US';
    const ccy = isUs ? 'USD' : 'HKD';
    const fx = isUs ? Number(e.fxRate || 7.78) : 1;
    const mvHkd = Number(e.shares || 0) * Number(e.price || 0) * fx;
    return `
      <tr data-row-id="${e.rowId}">
        <td><input type="text" style="width:84px" value="${e.broker || ''}" data-kind="e" data-id="${e.rowId}" data-f="broker" /></td>
        <td>
          <select data-kind="e" data-id="${e.rowId}" data-f="market">
            <option value="HK" ${!isUs?'selected':''}>HK</option>
            <option value="US" ${isUs?'selected':''}>US</option>
          </select>
        </td>
        <td><input type="text" style="width:80px" value="${e.ticker || ''}" data-kind="e" data-id="${e.rowId}" data-f="ticker" /></td>
        <td>${ccy}</td>
        <td><input type="text" readonly data-calc-input data-label="${e.ticker || '股票'} 數量" style="width:88px" value="${e.shares || 0}" data-kind="e" data-id="${e.rowId}" data-f="shares" /></td>
        <td><input type="text" readonly data-calc-input data-label="${e.ticker || '股票'} 成本(${ccy})" style="width:88px" value="${e.avgCost || 0}" data-kind="e" data-id="${e.rowId}" data-f="avgCost" /></td>
        <td><input type="text" readonly data-calc-input data-label="${e.ticker || '股票'} 收市價(${ccy})" style="width:88px" value="${e.price || 0}" data-kind="e" data-id="${e.rowId}" data-f="price" /></td>
        <td>${fx.toFixed(4)}</td>
        <td><strong>${fmt(mvHkd)}</strong></td>
        <td><button type="button" class="secondary" data-del="e:${e.rowId}">移除</button></td>
      </tr>
    `;
  }).join('');
}

function collectCurrentSnapshot() {
  return computeSnapshot({
    snapDate: $('snapDate').value || new Date().toISOString().slice(0, 10),
    deposits: state.deposits,
    cards: state.cards,
    equities: state.equities.map(e => ({
      ...e,
      ccy: String(e.market || 'HK').toUpperCase() === 'US' ? 'USD' : 'HKD',
      fxRate: String(e.market || 'HK').toUpperCase() === 'US' ? Number(e.fxRate || 7.78) : 1
    })),
    propertyVal: Number($('propertyVal').value || 0),
    bondsVal: Number($('bondsVal').value || 0),
    mortgageDebt: Number($('mortgageDebt').value || 0),
    monthlyIncome: Number($('monthlyIncome').value || 0),
    monthlyExpense: Number($('monthlyExpense').value || 0),
    annualPassive: Number($('annualPassive').value || 0),
    notes: $('snapNotes').value.trim()
  });
}

function commitSnapshotLocalAndSync(immediate = false) {
  const snap = collectCurrentSnapshot();
  const idx = state.snapshots.findIndex(x => String(x.snapDate) === String(snap.snapDate));
  if (idx >= 0) state.snapshots[idx] = snap; else state.snapshots.push(snap);
  state.snapshots.sort((a, b) => String(a.snapDate).localeCompare(String(b.snapDate)));
  localStorage.setItem(STORAGE_KEY, JSON.stringify(state.snapshots));
  renderAll();

  if (!state.apiUrl) {
    setSyncBadge('已存本機');
    return;
  }
  clearTimeout(state.syncTimer);
  setSyncBadge('同步中...');
  state.syncTimer = setTimeout(() => syncAllToSheet(snap), immediate ? 0 : 600);
}

async function syncAllToSheet(snap) {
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
    const text = await res.text();
    setSyncBadge('已同步雲端');
    setStatus(`即時同步完成 (HTTP ${res.status})：${text.slice(0, 120)}`);
  } catch (err) {
    setSyncBadge('同步失敗');
    setStatus(`同步失敗：${err.message}`);
  }
}

async function pullFromSheet() {
  if (!state.apiUrl) return alert('請先填寫 Google Apps Script Web App URL');
  try {
    setSyncBadge('讀取中...');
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
    localStorage.setItem(STORAGE_KEY, JSON.stringify(state.snapshots));
    renderAll();
    setSyncBadge('已同步雲端');
    setStatus(`已從後台讀取 ${state.snapshots.length} 筆快照。`);
  } catch (err) {
    setSyncBadge('讀取失敗');
    setStatus(`讀取失敗：${err.message}`);
  }
}

async function fetchFxRates() {
  if (!state.apiUrl) return alert('請先填寫 Google Apps Script Web App URL');
  const dateStr = $('snapDate').value;
  const targets = new Set();
  state.deposits.forEach(d => {
    const ccy = String(d.ccy || 'HKD').toUpperCase();
    if (ccy && ccy !== 'HKD') targets.add(ccy);
  });
  if (state.equities.some(e => String(e.market).toUpperCase() === 'US')) targets.add('USD');
  if (!targets.size) return setStatus('目前沒有需要換算的外幣或美股。');

  const rates = {};
  for (const ccy of targets) {
    const res = await fetch(`${state.apiUrl}?action=fxRate&ccy=${encodeURIComponent(ccy)}&date=${encodeURIComponent(dateStr)}`);
    const data = await res.json();
    if (typeof data.rate === 'number') rates[ccy] = data.rate;
  }

  state.deposits = state.deposits.map(d => {
    const ccy = String(d.ccy || 'HKD').toUpperCase();
    return (ccy !== 'HKD' && rates[ccy]) ? { ...d, ccy, fxRate: rates[ccy] } : d;
  });
  state.equities = state.equities.map(e =>
    (String(e.market).toUpperCase() === 'US' && rates.USD) ? { ...e, fxRate: rates.USD } : e
  );
  renderRows();
  commitSnapshotLocalAndSync(true);
  setStatus(`已更新 ${dateStr} 匯率：` + Object.entries(rates).map(([k, v]) => `${k}=${v}`).join('、'));
}

async function fetchEquityPrices() {
  if (!state.apiUrl) return alert('請先填寫 Google Apps Script Web App URL');
  const dateStr = $('snapDate').value;
  if (!state.equities.length) return setStatus('請先新增股票持倉。');

  let updatedCount = 0;
  for (const e of state.equities) {
    if (!e.ticker) continue;
    const market = String(e.market || 'HK').toUpperCase();
    const res = await fetch(`${state.apiUrl}?action=stockPrice&market=${encodeURIComponent(market)}&ticker=${encodeURIComponent(e.ticker)}&date=${encodeURIComponent(dateStr)}`);
    const data = await res.json();
    if (typeof data.price === 'number') { e.price = data.price; updatedCount++; }
    if (market === 'US' && typeof data.fxToHkd === 'number') e.fxRate = data.fxToHkd;
  }
  renderRows();
  commitSnapshotLocalAndSync(true);
  setStatus(`已透過 Google Finance 更新 ${updatedCount} 項股票收市價。`);
}

function evalMath(expr) {
  const clean = String(expr || '').replace(/\s+/g, '');
  if (!/^[0-9+\-*/().]+$/.test(clean)) return null;
  try {
    const val = new Function(`"use strict"; return (${clean});`)();
    return typeof val === 'number' && Number.isFinite(val) ? Number(val.toFixed(4)) : null;
  } catch { return null; }
}

function openCalc(label, currentVal, onApply) {
  state.calcCallback = onApply;
  $('calcTitle').textContent = label || '計算輸入';
  $('calcExpr').value = String(currentVal ?? '0');
  $('calcPreview').textContent = '';
  $('calcModal').classList.add('open');
  $('calcExpr').focus();
}

function initCalc() {
  const keys = ['7','8','9','/','4','5','6','*','1','2','3','-','0','.','C','+','⌫','(',')','='];
  $('calcKeys').innerHTML = keys.map(k => `<button type="button" class="${'/*-+='.includes(k)?'':'secondary'}" data-k="${k}">${k}</button>`).join('');
  $('calcExpr').addEventListener('input', () => {
    const p = evalMath($('calcExpr').value);
    $('calcPreview').textContent = p !== null ? `= ${p}` : '';
  });
  $('calcKeys').addEventListener('click', e => {
    const k = e.target.dataset.k;
    if (!k) return;
    const el = $('calcExpr');
    if (k === 'C') el.value = '0';
    else if (k === '⌫') el.value = el.value.slice(0, -1) || '0';
    else if (k === '=') {
      const val = evalMath(el.value);
      if (val !== null && state.calcCallback) state.calcCallback(val);
      $('calcModal').classList.remove('open');
      return;
    } else {
      el.value = el.value === '0' && /[0-9.]/.test(k) ? k : el.value + k;
    }
    const p = evalMath(el.value);
    $('calcPreview').textContent = p !== null ? `= ${p}` : '';
  });
  $('calcCloseBtn').addEventListener('click', () => $('calcModal').classList.remove('open'));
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
  const reList = [
    /(?:payment\s*due\s*date|due\s*date|到期繳款日|到期還款日|最後繳款日)[^\d\n]{0,25}(\d{4}[-/]\d{1,2}[-/]\d{1,2})/i,
    /(?:payment\s*due\s*date|due\s*date|到期繳款日|到期還款日|最後繳款日)[^\d\n]{0,25}(\d{1,2}[-/]\d{1,2}[-/]\d{2,4})/i,
    /(?:payment\s*due\s*date|due\s*date|到期繳款日|到期還款日|最後繳款日)[^A-Za-z0-9\n]{0,25}(\d{1,2}\s+(?:Jan|Feb|Mar|Apr|May|Jun|Jul|Aug|Sep|Oct|Nov|Dec)[a-z]*\s+\d{2,4})/i
  ];
  for (const re of reList) {
    const m = cleaned.match(re);
    if (m) return m[1];
  }
  return '';
}

function parseStatement(text) {
  const type = $('stmtTypeSelect').value;
  const noOpening = text.replace(/(?:opening\s*balance|previous\s*balance|期初結欠|上期結欠)[^\n]*/gi, '');
  const tailM = text.match(/(?:card\s*no|account\s*no|尾數|後四位|ending)[^\d\n]{0,20}(\d{4})\b/i) || text.match(/\b(\d{4})\s*$/m);
  const last4 = tailM ? last4Only(tailM[1]) : '';

  if (type === 'credit_card') {
    const bal = extractAmountAfter(noOpening, ['new\\s*balance','statement\\s*balance','closing\\s*balance','total\\s*(?:amount\\s*)?due','總結欠','本期結欠','結欠總額','應繳總額']);
    const dueDate = extractDueDate(text);
    const idx = state.cards.findIndex(c => last4 && last4Only(c.last4) === last4);
    if (idx >= 0) {
      state.cards[idx] = { ...state.cards[idx], balance: bal ?? state.cards[idx].balance, dueDate: dueDate || state.cards[idx].dueDate };
    } else {
      state.cards.push({ rowId: uid(), alias: '信用卡', last4, dueDate, balance: bal ?? 0 });
    }
    setStatus(`信用卡解析完成：總結欠=${fmt(bal ?? 0)}、到期繳款日=${dueDate || '未偵測'}、尾數=${last4 || '未偵測'}`);
  } else if (type === 'bank_consolidated') {
    const hkdBal = extractAmountAfter(noOpening, ['available\\s*balance','account\\s*balance','結餘','戶口結餘']);
    const fxMatches = [...noOpening.matchAll(/\b(USD|EUR|GBP|JPY|CNY|AUD|CAD|SGD)\s*[:=]?\s*([0-9]{1,3}(?:,[0-9]{3})*(?:\.[0-9]{1,2})?)/gi)];
    if (hkdBal !== null) {
      const idx = state.deposits.findIndex(d => last4 && last4Only(d.last4) === last4 && d.ccy === 'HKD');
      if (idx >= 0) state.deposits[idx].amount = hkdBal;
      else state.deposits.push({ rowId: uid(), alias: '港元戶口', last4, bucket: 'HKD_SAV', ccy: 'HKD', amount: hkdBal, fxRate: 1 });
    }
    fxMatches.forEach(m => {
      const ccy = m[1].toUpperCase(), amt = Number(m[2].replace(/,/g, ''));
      const idx = state.deposits.findIndex(d => last4 && last4Only(d.last4) === last4 && d.ccy === ccy);
      if (idx >= 0) state.deposits[idx].amount = amt;
      else state.deposits.push({ rowId: uid(), alias: `${ccy}戶口`, last4, bucket: 'FX_SAV', ccy, amount: amt, fxRate: 1 });
    });
    setStatus(`銀行綜合月結單解析完成：港元=${fmt(hkdBal ?? 0)}、外幣項目=${fxMatches.length}筆。`);
  } else if (type === 'stock_statement') {
    const eqMatches = [...text.matchAll(/\b(0?\d{4,5}\.HK|[A-Z]{1,5})\s+(?:SHARES|股)?\s*([0-9]+(?:\.[0-9]+)?)\s+([0-9]+(?:\.[0-9]+)?)/gi)];
    eqMatches.forEach(m => {
      const ticker = m[1].toUpperCase();
      const market = ticker.endsWith('.HK') || /^\d{4,5}$/.test(ticker) ? 'HK' : 'US';
      const idx = state.equities.findIndex(e => String(e.ticker).toUpperCase() === ticker && e.market === market);
      const entry = { rowId: uid(), broker: '股票結單', market, ticker, ccy: market === 'US' ? 'USD' : 'HKD', shares: Number(m[2]), avgCost: 0, price: Number(m[3]), fxRate: market === 'US' ? 7.78 : 1 };
      if (idx >= 0) state.equities[idx] = { ...state.equities[idx], shares: entry.shares, price: entry.price };
      else state.equities.push(entry);
    });
    setStatus(`股票月結單解析完成：已合併 ${eqMatches.length} 項持倉。`);
  }
  renderRows();
  commitSnapshotLocalAndSync(true);
}

function seriesValue(snap, mode) {
  if (mode === 'exclude_property') return snap.totalAssets - snap.propertyVal - snap.cardDebt;
  if (mode === 'include_gross') return snap.totalAssets;
  return snap.netWorth;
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
  const mode = $('lineModeSelect').value;
  const c = $('lineChart'), ctx = c.getContext('2d');
  ctx.clearRect(0, 0, c.width, c.height);
  if (!state.snapshots.length) return;
  const pad = 42, w = c.width - pad * 2, h = c.height - pad * 2;
  const vals = state.snapshots.map(s => seriesValue(s, mode));
  const min = Math.min(...vals, 0), max = Math.max(...vals, 1), span = max - min || 1;
  ctx.strokeStyle = '#64748b';
  ctx.beginPath(); ctx.moveTo(pad, pad); ctx.lineTo(pad, pad + h); ctx.lineTo(pad + w, pad + h); ctx.stroke();
  ctx.strokeStyle = '#2563eb'; ctx.lineWidth = 2.5; ctx.beginPath();
  state.snapshots.forEach((s, i) => {
    const v = seriesValue(s, mode);
    const x = pad + (state.snapshots.length === 1 ? w / 2 : (i / (state.snapshots.length - 1)) * w);
    const y = pad + h - ((v - min) / span) * h;
    if (i === 0) ctx.moveTo(x, y); else ctx.lineTo(x, y);
  });
  ctx.stroke();
}

function renderPieChart(latest) {
  const mode = $('pieModeSelect').value;
  const items = [
    ['港元活期', latest.hkdSav], ['港元定期', latest.hkdTd],
    ['外幣活期', latest.fxSav], ['外幣定期', latest.fxTd],
    ['股票(HKD)', latest.equitiesVal], ['債券', latest.bondsVal]
  ];
  if (mode !== 'exclude_property') items.push(['物業', mode === 'include_gross' ? latest.propertyVal : latest.propertyEquity]);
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
  state.deposits = (s.deposits || []).map(d => ({ ...d, rowId: d.rowId || uid(), last4: last4Only(d.last4) }));
  state.cards = (s.cards || []).map(c => ({ ...c, rowId: c.rowId || uid(), last4: last4Only(c.last4) }));
  state.equities = (s.equities || []).map(e => ({ ...e, rowId: e.rowId || uid() }));
  renderRows();
}

function renderAll() {
  const latest = state.snapshots[state.snapshots.length - 1] || computeSnapshot({ snapDate: new Date().toISOString().slice(0, 10) });
  renderKpis(latest); renderLineChart(); renderPieChart(latest); renderHistory();
}

document.addEventListener('click', e => {
  const t = e.target;
  if (t.matches('input[data-calc-input]')) {
    const label = t.dataset.label || '計算輸入';
    openCalc(label, t.value, val => {
      if (t.dataset.kind && t.dataset.id) {
        const arr = t.dataset.kind === 'd' ? state.deposits : t.dataset.kind === 'c' ? state.cards : state.equities;
        const row = arr.find(x => x.rowId === t.dataset.id);
        if (row) row[t.dataset.f] = val;
        renderRows();
      } else {
        t.value = val;
      }
      commitSnapshotLocalAndSync(false);
    });
    return;
  }

  if (t.dataset.del) {
    const [kind, id] = t.dataset.del.split(':');
    if (kind === 'd') state.deposits = state.deposits.filter(x => x.rowId !== id);
    if (kind === 'c') state.cards = state.cards.filter(x => x.rowId !== id);
    if (kind === 'e') state.equities = state.equities.filter(x => x.rowId !== id);
    renderRows();
    commitSnapshotLocalAndSync(false);
    return;
  }

  if (t.dataset.load) loadSnapshot(t.dataset.load);
});

document.addEventListener('change', e => {
  const t = e.target;
  if (t.dataset.kind && t.dataset.id && !t.matches('input[data-calc-input]')) {
    const arr = t.dataset.kind === 'd' ? state.deposits : t.dataset.kind === 'c' ? state.cards : state.equities;
    const row = arr.find(x => x.rowId === t.dataset.id);
    if (row) {
      row[t.dataset.f] = t.dataset.f === 'last4' ? last4Only(t.value) : t.value;
      if (t.dataset.f === 'ccy') row.ccy = String(t.value || 'HKD').toUpperCase();
      if (t.dataset.f === 'market') row.fxRate = t.value === 'US' ? (row.fxRate || 7.78) : 1;
    }
    renderRows();
    commitSnapshotLocalAndSync(false);
  }
});

$('addDepositBtn').addEventListener('click', () => {
  state.deposits.push({ rowId: uid(), alias: '', last4: '', bucket: 'HKD_SAV', ccy: 'HKD', amount: 0, fxRate: 1 });
  renderRows();
  commitSnapshotLocalAndSync(false);
});
$('addCardBtn').addEventListener('click', () => {
  state.cards.push({ rowId: uid(), alias: '', last4: '', dueDate: '', balance: 0 });
  renderRows();
  commitSnapshotLocalAndSync(false);
});
$('addEquityBtn').addEventListener('click', () => {
  state.equities.push({ rowId: uid(), broker: '', market: 'HK', ticker: '', ccy: 'HKD', shares: 0, avgCost: 0, price: 0, fxRate: 1 });
  renderRows();
  commitSnapshotLocalAndSync(false);
});
$('resetFormBtn').addEventListener('click', () => {
  ['propertyVal','bondsVal','mortgageDebt','monthlyIncome','monthlyExpense','annualPassive'].forEach(id => $(id).value = 0);
  $('snapNotes').value = '';
  state.deposits = []; state.cards = []; state.equities = [];
  renderRows();
  commitSnapshotLocalAndSync(false);
});

$('snapshotForm').addEventListener('submit', e => {
  e.preventDefault();
  commitSnapshotLocalAndSync(true);
});

$('deleteSnapBtn').addEventListener('click', async () => {
  const d = $('snapDate').value;
  state.snapshots = state.snapshots.filter(x => String(x.snapDate) !== String(d));
  localStorage.setItem(STORAGE_KEY, JSON.stringify(state.snapshots));
  renderAll();
  if (state.apiUrl) {
    await fetch(state.apiUrl, {
      method: 'POST',
      headers: { 'Content-Type': 'text/plain;charset=utf-8' },
      body: JSON.stringify({ action: 'deleteSnapshot', snapDate: d })
    });
    setStatus(`已同步刪除 ${d} 快照。`);
  }
});

$('fetchFxBtn').addEventListener('click', fetchFxRates);
$('fetchPricesBtn').addEventListener('click', fetchEquityPrices);
$('syncPullBtn').addEventListener('click', pullFromSheet);
$('snapshotPicker').addEventListener('change', e => e.target.value && loadSnapshot(e.target.value));
$('lineModeSelect').addEventListener('change', renderLineChart);
$('pieModeSelect').addEventListener('change', renderAll);
$('snapNotes').addEventListener('change', () => commitSnapshotLocalAndSync(false));
$('snapDate').addEventListener('change', () => commitSnapshotLocalAndSync(false));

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
  setSyncBadge(state.apiUrl ? '已設定雲端' : '本機模式');
});

if ('serviceWorker' in navigator) navigator.serviceWorker.register('./sw.js').catch(() => {});
initCalc();
try {
  state.snapshots = JSON.parse(localStorage.getItem(STORAGE_KEY) || '[]')
    .map(computeSnapshot).sort((a, b) => String(a.snapDate).localeCompare(String(b.snapDate)));
} catch { state.snapshots = []; }
$('snapDate').value = new Date().toISOString().slice(0, 10);
renderRows();
renderAll();
