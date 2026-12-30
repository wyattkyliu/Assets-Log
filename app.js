const STORAGE_KEY = 'hk_wealth_snapshots_v3';
const API_URL_STORAGE = 'hk_wealth_api_url_v1';
const SYNC_TOKEN_STORAGE = 'hk_wealth_sync_token_v1';
const COLORS = ['#2563eb', '#059669', '#d97706', '#7c3aed', '#0891b2', '#db2777', '#65a30d'];

const MONTHS = {
  jan: '01', feb: '02', mar: '03', apr: '04', may: '05', jun: '06',
  jul: '07', aug: '08', sep: '09', oct: '10', nov: '11', dec: '12'
};

const state = {
  snapshots: [],
  deposits: [],
  cards: [],
  apiUrl: localStorage.getItem(API_URL_STORAGE) || '',
  syncToken: localStorage.getItem(SYNC_TOKEN_STORAGE) || ''
};

const $ = id => document.getElementById(id);

function setStatus(msg) {
  $('parseStatus').textContent = msg;
}

function fmt(n) {
  return 'HK$' + Number(n || 0).toLocaleString('en-HK', { maximumFractionDigits: 2 });
}

function last4Only(val) {
  const digits = String(val || '').replace(/\D/g, '');
  return digits.slice(-4);
}

function escapeAttr(val) {
  return String(val ?? '')
    .replace(/&/g, '&amp;')
    .replace(/"/g, '&quot;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;');
}

function normalizeDate(raw) {
  if (!raw) return '';
  const s = String(raw).trim();
  if (/^\d{4}-\d{2}-\d{2}$/.test(s)) return s;

  let m = s.match(/^(\d{4})[/-](\d{1,2})[/-](\d{1,2})$/);
  if (m) return `${m[1]}-${m[2].padStart(2, '0')}-${m[3].padStart(2, '0')}`;

  m = s.match(/^(\d{1,2})[/-](\d{1,2})[/-](\d{4})$/);
  if (m) return `${m[3]}-${m[2].padStart(2, '0')}-${m[1].padStart(2, '0')}`;

  m = s.match(/^(\d{1,2})\s+(Jan|Feb|Mar|Apr|May|Jun|Jul|Aug|Sep|Oct|Nov|Dec)[a-z]*[,\s]+(\d{4})$/i);
  if (m) return `${m[3]}-${MONTHS[m[2].toLowerCase().slice(0, 3)]}-${m[1].padStart(2, '0')}`;

  m = s.match(/^(Jan|Feb|Mar|Apr|May|Jun|Jul|Aug|Sep|Oct|Nov|Dec)[a-z]*\s+(\d{1,2})[,\s]+(\d{4})$/i);
  if (m) return `${m[3]}-${MONTHS[m[1].toLowerCase().slice(0, 3)]}-${m[2].padStart(2, '0')}`;

  return '';
}

function sumDepositsByBucket(deposits = []) {
  const totals = { hkdSav: 0, hkdTd: 0, fxSav: 0, fxTd: 0 };
  deposits.forEach(d => {
    const ccy = String(d.ccy || 'HKD').toUpperCase();
    const rate = ccy === 'HKD' ? 1 : Number(d.fxRate || 1);
    const hkd = Number(d.amount || 0) * rate;
    if (d.bucket === 'HKD_TD') totals.hkdTd += hkd;
    else if (d.bucket === 'FX_SAV') totals.fxSav += hkd;
    else if (d.bucket === 'FX_TD') totals.fxTd += hkd;
    else totals.hkdSav += hkd;
  });
  return totals;
}

function computeSnapshot(raw) {
  const deposits = Array.isArray(raw.deposits) ? raw.deposits : [];
  const cards = Array.isArray(raw.cards) ? raw.cards : [];
  const depTotals = sumDepositsByBucket(deposits);
  const cashTotal = depTotals.hkdSav + depTotals.hkdTd + depTotals.fxSav + depTotals.fxTd;

  const vals = [raw.prop1, raw.prop2, raw.prop3].map(Number).filter(v => v > 0);
  const propertyAvg = vals.length
    ? vals.reduce((a, b) => a + b, 0) / vals.length
    : Number(raw.propertyAvg || 0);

  const equitiesVal = Number(raw.equitiesVal || 0);
  const bondsVal = Number(raw.bondsVal || 0);
  const mortgageDebt = Number(raw.mortgageDebt || 0);
  const cardDebt = cards.reduce((s, c) => s + Number(c.balance || 0), 0);

  const totalAssets = cashTotal + equitiesVal + bondsVal + propertyAvg;
  const totalLiabilities = mortgageDebt + cardDebt;
  const netWorth = totalAssets - totalLiabilities;
  const propertyEquity = Math.max(0, propertyAvg - mortgageDebt);

  const income = Number(raw.monthlyIncome || 0);
  const expense = Number(raw.monthlyExpense || 0);
  const savingsRate = income > 0 ? ((income - expense) / income) * 100 : 0;
  const fireRatio = expense * 12 > 0 ? (Number(raw.annualPassive || 0) / (expense * 12)) * 100 : 0;

  return {
    ...raw,
    deposits,
    cards,
    ...depTotals,
    cashTotal,
    cardDebt,
    propertyAvg,
    propertyEquity,
    totalAssets,
    totalLiabilities,
    netWorth,
    savingsRate,
    fireRatio
  };
}

function renderAccountRows() {
  $('depositRowsBody').innerHTML = state.deposits.map((d, i) => `
    <tr data-index="${i}">
      <td><input type="text" data-field="alias" value="${escapeAttr(d.alias || '')}" placeholder="例：活期戶口" /></td>
      <td><input type="text" data-field="last4" inputmode="numeric" maxlength="4" style="width:76px" value="${escapeAttr(last4Only(d.last4))}" placeholder="1234" /></td>
      <td>
        <select data-field="bucket">
          <option value="HKD_SAV" ${d.bucket === 'HKD_SAV' ? 'selected' : ''}>港元活期</option>
          <option value="HKD_TD" ${d.bucket === 'HKD_TD' ? 'selected' : ''}>港元定期</option>
          <option value="FX_SAV" ${d.bucket === 'FX_SAV' ? 'selected' : ''}>外幣活期</option>
          <option value="FX_TD" ${d.bucket === 'FX_TD' ? 'selected' : ''}>外幣定期</option>
        </select>
      </td>
      <td><input type="text" data-field="ccy" style="width:72px" value="${escapeAttr(d.ccy || 'HKD')}" /></td>
      <td><input type="number" step="0.01" inputmode="decimal" data-field="amount" value="${Number(d.amount || 0)}" /></td>
      <td><input type="number" step="0.0001" inputmode="decimal" style="width:96px" data-field="fxRate" value="${Number(d.fxRate || 1)}" /></td>
      <td><button type="button" class="secondary remove-deposit-btn">移除</button></td>
    </tr>
  `).join('');

  $('cardRowsBody').innerHTML = state.cards.map((c, i) => `
    <tr data-index="${i}">
      <td><input type="text" data-field="alias" value="${escapeAttr(c.alias || '')}" placeholder="例：主卡" /></td>
      <td><input type="text" data-field="last4" inputmode="numeric" maxlength="4" style="width:76px" value="${escapeAttr(last4Only(c.last4))}" placeholder="5678" /></td>
      <td><input type="date" data-field="dueDate" value="${escapeAttr(normalizeDate(c.dueDate) || c.dueDate || '')}" /></td>
      <td><input type="number" step="0.01" inputmode="decimal" data-field="balance" value="${Number(c.balance || 0)}" /></td>
      <td><button type="button" class="secondary remove-card-btn">移除</button></td>
    </tr>
  `).join('');
}

function resetFormFields() {
  ['equitiesVal', 'bondsVal', 'prop1', 'prop2', 'prop3', 'mortgageDebt', 'monthlyIncome', 'monthlyExpense', 'annualPassive']
    .forEach(id => { $(id).value = 0; });
  $('snapNotes').value = '';
  state.deposits = [];
  state.cards = [];
  renderAccountRows();
  setStatus('已將表單欄位與明細歸零（尚未覆蓋已存快照）。');
}

function extractAmountAfterLabel(text, patterns) {
  const lines = text.split(/\r?\n/).map(l => l.trim()).filter(Boolean);
  for (const line of lines) {
    if (/opening\s*balance|previous\s*balance|balance\s*forward|期初結餘|上期結欠|承前結餘/i.test(line)) {
      continue;
    }
    for (const re of patterns) {
      if (re.test(line)) {
        const m = line.match(/(?:HKD|HK\$|USD|EUR|GBP|JPY|CNY|\$)?\s*([0-9]{1,3}(?:,[0-9]{3})*(?:\.[0-9]{1,2})?)\s*(?:DR|CR)?$/i)
          || line.match(/([0-9]{1,3}(?:,[0-9]{3})*(?:\.[0-9]{1,2})?)/);
        if (m) {
          const val = Number(m[1].replace(/,/g, ''));
          if (!Number.isNaN(val) && val > 0) return val;
        }
      }
    }
  }
  return 0;
}

function extractDueDate(text) {
  const lines = text.split(/\r?\n/).map(l => l.trim()).filter(Boolean);
  const dateToken = '(\\d{4}[/-]\\d{1,2}[/-]\\d{1,2}|\\d{1,2}[/-]\\d{1,2}[/-]\\d{4}|\\d{1,2}\\s+(?:Jan|Feb|Mar|Apr|May|Jun|Jul|Aug|Sep|Oct|Nov|Dec)[a-z]*[,\\s]+\\d{4}|(?:Jan|Feb|Mar|Apr|May|Jun|Jul|Aug|Sep|Oct|Nov|Dec)[a-z]*\\s+\\d{1,2}[,\\s]+\\d{4})';
  const labelRe = /(payment\s*due\s*date|due\s*date|due\s*by|到期還款日|到期繳款日|最後還款日|繳款限期)/i;

  for (let i = 0; i < lines.length; i++) {
    const combined = `${lines[i]} ${lines[i + 1] || ''}`;
    if (labelRe.test(combined)) {
      const m = combined.match(new RegExp(dateToken, 'i'));
      if (m) {
        const norm = normalizeDate(m[1]);
        if (norm) return norm;
      }
    }
  }
  return '';
}

function extractTailLast4(text) {
  const explicit = text.match(/(?:card\s*(?:no|number)?|account\s*(?:no|number)?|ending(?:\s*in)?|尾數|後四位|卡號)[^\n\r]{0,24}?(\d{4})\b/i);
  if (explicit) return last4Only(explicit[1]);
  const lines = text.split(/\r?\n/).map(l => l.trim()).filter(Boolean);
  for (const line of lines) {
    const m = line.match(/(?:\*{2,}|x{2,}|•{2,}|-)\s*(\d{4})\b/i);
    if (m) return last4Only(m[1]);
  }
  return '';
}

function parseStatementText(text) {
  if (!text || !text.trim()) {
    setStatus('請先選擇 PDF 或貼上結單文字。');
    return;
  }

  const cardBalance = extractAmountAfterLabel(text, [
    /total\s*(?:amount\s*)?(?:due|balance)/i,
    /closing\s*balance/i,
    /new\s*balance/i,
    /statement\s*balance/i,
    /總結欠|結欠總額|本期結欠|新結欠|應繳總額|應繳款項/i
  ]);

  const dueDate = extractDueDate(text);
  const last4 = extractTailLast4(text);

  const hkdDeposit = extractAmountAfterLabel(text, [
    /(?:available\s*balance|ledger\s*balance|account\s*balance|current\s*balance|港元結餘|戶口結餘|可用結餘)/i
  ]);

  const fxMatch = text.match(/\b(USD|EUR|GBP|JPY|CNY|AUD|CAD|SGD|CHF)\b[^\d\n]{0,16}?([0-9]{1,3}(?:,[0-9]{3})*(?:\.[0-9]{1,2})?)/i);
  const fxCcy = fxMatch ? fxMatch[1].toUpperCase() : '';
  const fxAmt = fxMatch ? Number(fxMatch[2].replace(/,/g, '')) : 0;

  let added = [];
  if (cardBalance > 0 || dueDate) {
    state.cards.push({
      alias: '匯入信用卡',
      last4,
      dueDate,
      balance: cardBalance
    });
    added.push(`信用卡總結欠=${fmt(cardBalance)}、到期日=${dueDate || '未偵測'}`);
  }
  if (hkdDeposit > 0) {
    state.deposits.push({
      alias: '匯入存款',
      last4,
      bucket: 'HKD_SAV',
      ccy: 'HKD',
      amount: hkdDeposit,
      fxRate: 1
    });
    added.push(`存款結餘=${fmt(hkdDeposit)}`);
  }
  if (fxCcy && fxAmt > 0) {
    state.deposits.push({
      alias: `匯入${fxCcy}`,
      last4,
      bucket: 'FX_SAV',
      ccy: fxCcy,
      amount: fxAmt,
      fxRate: 1
    });
    added.push(`外幣=${fxCcy} ${fxAmt}`);
  }

  renderAccountRows();
  setStatus(added.length
    ? `已解析（尾數=${last4 || '未偵測'}）：${added.join('；')}。請核對後按「儲存並同步快照」。`
    : '未能辨識明確結欠/存款欄位，請檢查文字格式或手動新增明細。');
}

function loadLocal() {
  try {
    state.snapshots = JSON.parse(localStorage.getItem(STORAGE_KEY) || '[]')
      .map(computeSnapshot)
      .sort((a, b) => String(a.snapDate).localeCompare(String(b.snapDate)));
  } catch {
    state.snapshots = [];
  }
}

function saveLocal() {
  localStorage.setItem(STORAGE_KEY, JSON.stringify(state.snapshots));
}

function buildApiUrl(params = {}) {
  const url = new URL(state.apiUrl);
  Object.entries(params).forEach(([k, v]) => {
    if (v !== undefined && v !== null && v !== '') url.searchParams.set(k, v);
  });
  if (state.syncToken) url.searchParams.set('token', state.syncToken);
  return url.toString();
}

async function fetchFxForDeposits() {
  if (!state.apiUrl) {
    alert('請先填入 Google Apps Script Web App URL');
    return;
  }
  const snapDate = $('snapDate').value;
  const ccys = [...new Set(
    state.deposits.map(d => String(d.ccy || 'HKD').toUpperCase()).filter(c => c !== 'HKD')
  )];
  if (!ccys.length) {
    alert('目前沒有外幣存款戶口需要抓取匯率');
    return;
  }

  const rates = { HKD: 1 };
  for (const ccy of ccys) {
    const res = await fetch(buildApiUrl({ action: 'fxRate', ccy, date: snapDate }));
    const data = await res.json();
    if (data && typeof data.rate === 'number') rates[ccy] = data.rate;
  }

  state.deposits = state.deposits.map(d => {
    const ccy = String(d.ccy || 'HKD').toUpperCase();
    return rates[ccy] ? { ...d, ccy, fxRate: rates[ccy] } : d;
  });
  renderAccountRows();
  setStatus(`已更新匯率（${snapDate}）：` + Object.entries(rates).map(([k, v]) => `${k}=${v}`).join('、'));
}

async function syncFullSnapshotToSheet(snap) {
  if (!state.apiUrl) {
    setStatus('未填寫 Web App URL，已只儲存於本機。');
    return;
  }
  try {
    const res = await fetch(state.apiUrl, {
      method: 'POST',
      headers: { 'Content-Type': 'text/plain;charset=utf-8' },
      body: JSON.stringify({
        action: 'syncFullSnapshot',
        token: state.syncToken,
        snapshot: snap,
        deposits: snap.deposits,
        cards: snap.cards
      })
    });
    const text = await res.text();
    setStatus(`同步回應（HTTP ${res.status}）：${text.slice(0, 180)}`);
  } catch (err) {
    setStatus(`同步失敗：${err.message}（請確認 Apps Script 已部署為新版本且允許存取）`);
  }
}

async function deleteSnapshotFromSheet(snapDate) {
  if (!state.apiUrl || !snapDate) return;
  try {
    await fetch(state.apiUrl, {
      method: 'POST',
      headers: { 'Content-Type': 'text/plain;charset=utf-8' },
      body: JSON.stringify({
        action: 'deleteSnapshot',
        token: state.syncToken,
        snapDate
      })
    });
  } catch (err) {
    setStatus(`本機已刪除，雲端刪除失敗：${err.message}`);
  }
}

async function pullFromSheet() {
  if (!state.apiUrl) {
    alert('請先輸入 Google Apps Script Web App URL');
    return;
  }
  try {
    const res = await fetch(buildApiUrl({ action: 'bootstrap' }));
    const data = await res.json();
    if (!Array.isArray(data.snapshots)) {
      setStatus('同步讀取失敗：回傳資料格式不符');
      return;
    }

    const depByDate = {};
    (data.deposits || []).forEach(r => {
      const k = String(r.snapDate);
      depByDate[k] = depByDate[k] || [];
      depByDate[k].push({
        alias: r.alias || '',
        last4: last4Only(r.last4),
        bucket: r.bucket || 'HKD_SAV',
        ccy: r.ccy || 'HKD',
        amount: Number(r.amount || 0),
        fxRate: Number(r.fxRate || 1)
      });
    });

    const cardByDate = {};
    (data.cards || []).forEach(r => {
      const k = String(r.snapDate);
      cardByDate[k] = cardByDate[k] || [];
      cardByDate[k].push({
        alias: r.alias || '',
        last4: last4Only(r.last4),
        dueDate: normalizeDate(r.dueDate) || String(r.dueDate || ''),
        balance: Number(r.balance || 0)
      });
    });

    state.snapshots = data.snapshots.map(s => computeSnapshot({
      ...s,
      snapDate: String(s.snapDate),
      deposits: depByDate[String(s.snapDate)] || [],
      cards: cardByDate[String(s.snapDate)] || []
    })).sort((a, b) => String(a.snapDate).localeCompare(String(b.snapDate)));

    saveLocal();
    renderAll();
    setStatus(`已從 Google Sheets 同步 ${state.snapshots.length} 筆快照。`);
  } catch (err) {
    setStatus(`同步讀取失敗：${err.message}`);
  }
}

function renderKpis(latest) {
  const prev = state.snapshots.length > 1 ? state.snapshots[state.snapshots.length - 2] : null;
  const growth = prev && prev.netWorth !== 0
    ? (((latest.netWorth - prev.netWorth) / Math.abs(prev.netWorth)) * 100).toFixed(2) + '%'
    : '—';

  const items = [
    ['最新淨資產', fmt(latest.netWorth), latest.netWorth >= 0 ? 'pos' : 'neg'],
    ['總資產', fmt(latest.totalAssets), ''],
    ['總負債', fmt(latest.totalLiabilities), 'neg'],
    ['按月增長', growth, ''],
    ['儲蓄率', `${latest.savingsRate.toFixed(1)}%`, ''],
    ['財務自由度', `${latest.fireRatio.toFixed(1)}%`, '']
  ];
  $('kpiGrid').innerHTML = items.map(([l, v, c]) =>
    `<div class="card"><div class="kpi-label">${l}</div><div class="kpi-value ${c}">${v}</div></div>`
  ).join('');
}

function renderLineChart() {
  const canvas = $('lineChart');
  const ctx = canvas.getContext('2d');
  ctx.clearRect(0, 0, canvas.width, canvas.height);
  const data = state.snapshots;
  if (!data.length) return;

  const pad = 44, w = canvas.width - pad * 2, h = canvas.height - pad * 2;
  const vals = data.map(d => d.netWorth);
  const min = Math.min(...vals, 0), max = Math.max(...vals, 1), span = max - min || 1;

  ctx.strokeStyle = '#64748b';
  ctx.beginPath();
  ctx.moveTo(pad, pad);
  ctx.lineTo(pad, pad + h);
  ctx.lineTo(pad + w, pad + h);
  ctx.stroke();

  ctx.strokeStyle = '#2563eb';
  ctx.lineWidth = 2.5;
  ctx.beginPath();
  data.forEach((d, i) => {
    const x = pad + (data.length === 1 ? w / 2 : (i / (data.length - 1)) * w);
    const y = pad + h - ((d.netWorth - min) / span) * h;
    if (i === 0) ctx.moveTo(x, y); else ctx.lineTo(x, y);
  });
  ctx.stroke();
}

function renderPieChart(latest) {
  const mode = $('pieModeSelect').value;
  const base = [
    ['港元活期', latest.hkdSav],
    ['港元定期', latest.hkdTd],
    ['外幣活期', latest.fxSav],
    ['外幣定期', latest.fxTd],
    ['股票', latest.equitiesVal],
    ['債券', latest.bondsVal]
  ];
  if (mode !== 'exclude_property') {
    base.push(['物業', mode === 'include_gross' ? latest.propertyAvg : latest.propertyEquity]);
  }
  const filtered = base.filter(([, v]) => Number(v) > 0);
  const total = filtered.reduce((s, [, v]) => s + Number(v), 0);

  const canvas = $('pieChart');
  const ctx = canvas.getContext('2d');
  ctx.clearRect(0, 0, canvas.width, canvas.height);

  const cx = canvas.width / 2, cy = canvas.height / 2, r = Math.min(cx, cy) - 18;
  let start = -Math.PI / 2;
  filtered.forEach(([, val], idx) => {
    const angle = (val / (total || 1)) * Math.PI * 2;
    ctx.fillStyle = COLORS[idx % COLORS.length];
    ctx.beginPath();
    ctx.moveTo(cx, cy);
    ctx.arc(cx, cy, r, start, start + angle);
    ctx.closePath();
    ctx.fill();
    start += angle;
  });

  $('pieLegend').innerHTML = filtered.map(([l, v], idx) =>
    `<span class="legend-item"><span class="swatch" style="background:${COLORS[idx % COLORS.length]}"></span>${l}: ${fmt(v)} (${total ? ((v / total) * 100).toFixed(1) : '0.0'}%)</span>`
  ).join('');
}

function renderHistory() {
  $('snapshotPicker').innerHTML = '<option value="">選擇快照載入...</option>' +
    state.snapshots.map(s => `<option value="${escapeAttr(s.snapDate)}">${escapeAttr(s.snapDate)}</option>`).join('');

  $('historyBody').innerHTML = [...state.snapshots].reverse().map(s => `
    <tr>
      <td>${escapeAttr(s.snapDate)}</td>
      <td>${fmt(s.cashTotal)}</td>
      <td>${fmt(s.propertyAvg)}</td>
      <td>${fmt(s.mortgageDebt)}</td>
      <td>${fmt(s.cardDebt)}</td>
      <td>${fmt(s.totalAssets)}</td>
      <td>${fmt(s.totalLiabilities)}</td>
      <td><strong>${fmt(s.netWorth)}</strong></td>
      <td>${Number(s.savingsRate || 0).toFixed(1)}%</td>
      <td class="no-print"><button type="button" class="secondary load-snap-btn" data-date="${escapeAttr(s.snapDate)}">編輯</button></td>
    </tr>
  `).join('');
}

function loadSnapshot(dateStr) {
  const s = state.snapshots.find(x => String(x.snapDate) === String(dateStr));
  if (!s) return;
  $('snapDate').value = normalizeDate(s.snapDate) || s.snapDate;
  $('equitiesVal').value = s.equitiesVal || 0;
  $('bondsVal').value = s.bondsVal || 0;
  $('prop1').value = s.prop1 || 0;
  $('prop2').value = s.prop2 || 0;
  $('prop3').value = s.prop3 || 0;
  $('mortgageDebt').value = s.mortgageDebt || 0;
  $('monthlyIncome').value = s.monthlyIncome || 0;
  $('monthlyExpense').value = s.monthlyExpense || 0;
  $('annualPassive').value = s.annualPassive || 0;
  $('snapNotes').value = s.notes || '';
  state.deposits = (s.deposits || []).map(d => ({ ...d, last4: last4Only(d.last4) }));
  state.cards = (s.cards || []).map(c => ({ ...c, last4: last4Only(c.last4) }));
  renderAccountRows();
}

function renderAll() {
  const latest = state.snapshots[state.snapshots.length - 1] || computeSnapshot({ snapDate: new Date().toISOString().slice(0, 10) });
  renderKpis(latest);
  renderLineChart();
  renderPieChart(latest);
  renderHistory();
}

$('addDepositBtn').addEventListener('click', () => {
  state.deposits.push({ alias: '', last4: '', bucket: 'HKD_SAV', ccy: 'HKD', amount: 0, fxRate: 1 });
  renderAccountRows();
});

$('addCardBtn').addEventListener('click', () => {
  state.cards.push({ alias: '', last4: '', dueDate: '', balance: 0 });
  renderAccountRows();
});

$('depositRowsBody').addEventListener('input', e => {
  const tr = e.target.closest('tr');
  if (!tr) return;
  const idx = Number(tr.dataset.index);
  const field = e.target.dataset.field;
  if (!field || !state.deposits[idx]) return;
  if (field === 'last4') {
    const clean = last4Only(e.target.value);
    e.target.value = clean;
    state.deposits[idx].last4 = clean;
  } else if (field === 'ccy') {
    state.deposits[idx].ccy = e.target.value.toUpperCase();
  } else if (field === 'amount' || field === 'fxRate') {
    state.deposits[idx][field] = Number(e.target.value || 0);
  } else {
    state.deposits[idx][field] = e.target.value;
  }
});

$('depositRowsBody').addEventListener('click', e => {
  if (!e.target.classList.contains('remove-deposit-btn')) return;
  const idx = Number(e.target.closest('tr')?.dataset.index);
  if (!Number.isNaN(idx)) {
    state.deposits.splice(idx, 1);
    renderAccountRows();
  }
});

$('cardRowsBody').addEventListener('input', e => {
  const tr = e.target.closest('tr');
  if (!tr) return;
  const idx = Number(tr.dataset.index);
  const field = e.target.dataset.field;
  if (!field || !state.cards[idx]) return;
  if (field === 'last4') {
    const clean = last4Only(e.target.value);
    e.target.value = clean;
    state.cards[idx].last4 = clean;
  } else if (field === 'balance') {
    state.cards[idx].balance = Number(e.target.value || 0);
  } else {
    state.cards[idx][field] = e.target.value;
  }
});

$('cardRowsBody').addEventListener('click', e => {
  if (!e.target.classList.contains('remove-card-btn')) return;
  const idx = Number(e.target.closest('tr')?.dataset.index);
  if (!Number.isNaN(idx)) {
    state.cards.splice(idx, 1);
    renderAccountRows();
  }
});

$('historyBody').addEventListener('click', e => {
  const btn = e.target.closest('.load-snap-btn');
  if (btn) loadSnapshot(btn.dataset.date);
});

$('resetFormBtn').addEventListener('click', resetFormFields);
$('fetchFxBtn').addEventListener('click', fetchFxForDeposits);

$('snapshotForm').addEventListener('submit', async e => {
  e.preventDefault();
  const snap = computeSnapshot({
    snapDate: $('snapDate').value,
    deposits: state.deposits.map(d => ({ ...d, last4: last4Only(d.last4), ccy: String(d.ccy || 'HKD').toUpperCase() })),
    cards: state.cards.map(c => ({ ...c, last4: last4Only(c.last4) })),
    equitiesVal: Number($('equitiesVal').value || 0),
    bondsVal: Number($('bondsVal').value || 0),
    prop1: Number($('prop1').value || 0),
    prop2: Number($('prop2').value || 0),
    prop3: Number($('prop3').value || 0),
    mortgageDebt: Number($('mortgageDebt').value || 0),
    monthlyIncome: Number($('monthlyIncome').value || 0),
    monthlyExpense: Number($('monthlyExpense').value || 0),
    annualPassive: Number($('annualPassive').value || 0),
    notes: $('snapNotes').value.trim()
  });

  const idx = state.snapshots.findIndex(x => String(x.snapDate) === String(snap.snapDate));
  if (idx >= 0) state.snapshots[idx] = snap; else state.snapshots.push(snap);
  state.snapshots.sort((a, b) => String(a.snapDate).localeCompare(String(b.snapDate)));

  saveLocal();
  renderAll();
  await syncFullSnapshotToSheet(snap);
});

$('deleteSnapBtn').addEventListener('click', async () => {
  const d = $('snapDate').value;
  state.snapshots = state.snapshots.filter(x => String(x.snapDate) !== String(d));
  saveLocal();
  renderAll();
  await deleteSnapshotFromSheet(d);
});

$('snapshotPicker').addEventListener('change', e => {
  if (e.target.value) loadSnapshot(e.target.value);
});

$('pieModeSelect').addEventListener('change', () => {
  const latest = state.snapshots[state.snapshots.length - 1] || computeSnapshot({ snapDate: new Date().toISOString().slice(0, 10) });
  renderPieChart(latest);
});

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
  parseStatementText(txt);
});

$('parseBtn').addEventListener('click', () => parseStatementText($('stmtText').value));
$('syncPullBtn').addEventListener('click', pullFromSheet);
$('printBtn').addEventListener('click', () => window.print());

$('exportCsvBtn').addEventListener('click', () => {
  const cols = ['snapDate','cashTotal','equitiesVal','bondsVal','propertyAvg','mortgageDebt','cardDebt','totalAssets','totalLiabilities','netWorth','savingsRate','notes'];
  const csv = [cols.join(','), ...state.snapshots.map(s => cols.map(c => JSON.stringify(s[c] ?? '')).join(','))].join('\n');
  const a = document.createElement('a');
  a.href = URL.createObjectURL(new Blob([csv], { type: 'text/csv;charset=utf-8;' }));
  a.download = `wealth-${new Date().toISOString().slice(0, 10)}.csv`;
  a.click();
});

$('apiUrlInput').value = state.apiUrl;
$('apiUrlInput').addEventListener('change', e => {
  state.apiUrl = e.target.value.trim();
  localStorage.setItem(API_URL_STORAGE, state.apiUrl);
});

$('syncTokenInput').value = state.syncToken;
$('syncTokenInput').addEventListener('change', e => {
  state.syncToken = e.target.value.trim();
  localStorage.setItem(SYNC_TOKEN_STORAGE, state.syncToken);
});

if ('serviceWorker' in navigator) {
  navigator.serviceWorker.register('./sw.js').catch(() => {});
}

loadLocal();
renderAccountRows();
$('snapDate').value = new Date().toISOString().slice(0, 10);
renderAll();
