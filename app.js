const STORAGE_KEY = 'hk_wealth_snapshots_v2';
const API_KEY_STORAGE = 'hk_wealth_api_url_v1';
const COLORS = ['#2563eb', '#059669', '#d97706', '#7c3aed', '#0891b2', '#db2777', '#65a30d'];

const state = {
  snapshots: [],
  deposits: [],
  cards: [],
  apiUrl: localStorage.getItem(API_KEY_STORAGE) || ''
};

const $ = id => document.getElementById(id);

function fmt(n) {
  return 'HK$' + Number(n || 0).toLocaleString('en-HK', { maximumFractionDigits: 0 });
}

function last4Only(val) {
  const digits = String(val || '').replace(/\D/g, '');
  return digits.slice(-4);
}

function sumDepositsByBucket(deposits = []) {
  const totals = { hkdSav: 0, hkdTd: 0, fxSav: 0, fxTd: 0 };
  deposits.forEach(d => {
    const rate = d.ccy === 'HKD' ? 1 : Number(d.fxRate || 1);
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
  const propertyAvg = vals.length ? vals.reduce((a, b) => a + b, 0) / vals.length : Number(raw.propertyAvg || 0);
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
    <tr>
      <td><input type="text" value="${d.alias || ''}" onchange="state.deposits[${i}].alias=this.value" /></td>
      <td><input type="text" inputmode="numeric" maxlength="4" style="width:76px" value="${last4Only(d.last4)}" onchange="this.value=last4Only(this.value);state.deposits[${i}].last4=this.value" /></td>
      <td>
        <select onchange="state.deposits[${i}].bucket=this.value">
          <option value="HKD_SAV" ${d.bucket==='HKD_SAV'?'selected':''}>港元活期</option>
          <option value="HKD_TD" ${d.bucket==='HKD_TD'?'selected':''}>港元定期</option>
          <option value="FX_SAV" ${d.bucket==='FX_SAV'?'selected':''}>外幣活期</option>
          <option value="FX_TD" ${d.bucket==='FX_TD'?'selected':''}>外幣定期</option>
        </select>
      </td>
      <td><input type="text" style="width:72px" value="${d.ccy || 'HKD'}" onchange="state.deposits[${i}].ccy=this.value.toUpperCase()" /></td>
      <td><input type="number" step="0.01" inputmode="decimal" value="${d.amount || 0}" onchange="state.deposits[${i}].amount=Number(this.value||0)" /></td>
      <td><input type="number" step="0.0001" inputmode="decimal" style="width:92px" value="${d.fxRate || 1}" onchange="state.deposits[${i}].fxRate=Number(this.value||1)" /></td>
      <td><button type="button" class="secondary" onclick="state.deposits.splice(${i},1);renderAccountRows()">移除</button></td>
    </tr>
  `).join('');

  $('cardRowsBody').innerHTML = state.cards.map((c, i) => `
    <tr>
      <td><input type="text" value="${c.alias || ''}" onchange="state.cards[${i}].alias=this.value" /></td>
      <td><input type="text" inputmode="numeric" maxlength="4" style="width:76px" value="${last4Only(c.last4)}" onchange="this.value=last4Only(this.value);state.cards[${i}].last4=this.value" /></td>
      <td><input type="date" value="${c.dueDate || ''}" onchange="state.cards[${i}].dueDate=this.value" /></td>
      <td><input type="number" step="0.01" inputmode="decimal" value="${c.balance || 0}" onchange="state.cards[${i}].balance=Number(this.value||0)" /></td>
      <td><button type="button" class="secondary" onclick="state.cards.splice(${i},1);renderAccountRows()">移除</button></td>
    </tr>
  `).join('');
}

function resetFormFields() {
  ['equitiesVal','bondsVal','prop1','prop2','prop3','mortgageDebt','monthlyIncome','monthlyExpense','annualPassive']
    .forEach(id => { $(id).value = 0; });
  $('snapNotes').value = '';
  state.deposits = [];
  state.cards = [];
  renderAccountRows();
  $('parseStatus').textContent = '已重設所有欄位為 0。';
}

function parseStatementText(text) {
  const dueMatch = text.match(/(?:payment\s*due\s*date|due\s*date|到期還款日|最後還款日)[^\d]*(\d{4}[-/]\d{1,2}[-/]\d{1,2}|\d{1,2}\s+(?:Jan|Feb|Mar|Apr|May|Jun|Jul|Aug|Sep|Oct|Nov|Dec)\s+\d{2,4}|\d{1,2}[-/]\d{1,2}[-/]\d{2,4})/i);
  const dueAmountMatch = text.match(/(?:total\s*(?:amount\s*)?due|statement\s*balance|new\s*balance|本期結欠|結欠總額|應繳款項)[^\d]*([0-9]{1,3}(?:,[0-9]{3})*(?:\.[0-9]{1,2})?)/i);
  const depositMatch = text.match(/(?:available\s*balance|ledger\s*balance|account\s*balance|結餘|戶口結餘)[^\d]*([0-9]{1,3}(?:,[0-9]{3})*(?:\.[0-9]{1,2})?)/i);
  const fxMatch = text.match(/(?:USD|EUR|GBP|JPY|CNY|AUD|CAD)\s*([0-9]{1,3}(?:,[0-9]{3})*(?:\.[0-9]{1,2})?)/i);
  const tailMatch = text.match(/(\d{4})\s*$/m) || text.match(/(?:ending|尾數|後四位)[^\d]*(\d{4})\b/i);

  const dueDate = dueMatch ? dueMatch[1] : '';
  const dueAmt = dueAmountMatch ? Number(dueAmountMatch[1].replace(/,/g, '')) : 0;
  const depAmt = depositMatch ? Number(depositMatch[1].replace(/,/g, '')) : 0;
  const fxAmt = fxMatch ? Number(fxMatch[1].replace(/,/g, '')) : 0;
  const last4 = tailMatch ? last4Only(tailMatch[1]) : '';

  if (dueAmt > 0 || dueDate) {
    state.cards.push({ alias: '匯入卡', last4, dueDate, balance: dueAmt });
  }
  if (depAmt > 0) {
    state.deposits.push({ alias: '匯入存款', last4, bucket: 'HKD_SAV', ccy: 'HKD', amount: depAmt, fxRate: 1 });
  }
  if (fxAmt > 0) {
    const ccy = (fxMatch[0].match(/[A-Z]{3}/) || ['FX'])[0];
    state.deposits.push({ alias: '匯入外幣', last4, bucket: 'FX_SAV', ccy, amount: fxAmt, fxRate: 1 });
  }
  renderAccountRows();
  $('parseStatus').textContent = `解析完成：存款=${fmt(depAmt)}、外幣=${fxAmt}、到期日=${dueDate || '未偵測'}、應繳=${fmt(dueAmt)}、尾數=${last4 || '未偵測'}（請核對匯率與明細）。`;
}

function loadLocal() {
  try {
    state.snapshots = JSON.parse(localStorage.getItem(STORAGE_KEY) || '[]')
      .map(computeSnapshot).sort((a, b) => a.snapDate.localeCompare(b.snapDate));
  } catch { state.snapshots = []; }
}

function saveLocal() { localStorage.setItem(STORAGE_KEY, JSON.stringify(state.snapshots)); }

function renderKpis(latest) {
  const prev = state.snapshots.length > 1 ? state.snapshots[state.snapshots.length - 2] : null;
  const growth = prev && prev.netWorth !== 0 ? (((latest.netWorth - prev.netWorth) / Math.abs(prev.netWorth)) * 100).toFixed(2) + '%' : '—';
  const items = [
    ['最新淨資產', fmt(latest.netWorth), latest.netWorth >= 0 ? 'pos' : 'neg'],
    ['總資產', fmt(latest.totalAssets), ''],
    ['總負債', fmt(latest.totalLiabilities), 'neg'],
    ['按月增長', growth, ''],
    ['儲蓄率', `${latest.savingsRate.toFixed(1)}%`, ''],
    ['財務自由度', `${latest.fireRatio.toFixed(1)}%`, '']
  ];
  $('kpiGrid').innerHTML = items.map(([l, v, c]) => `<div class="card"><div class="kpi-label">${l}</div><div class="kpi-value ${c}">${v}</div></div>`).join('');
}

function renderLineChart() {
  const canvas = $('lineChart'), ctx = canvas.getContext('2d');
  ctx.clearRect(0, 0, canvas.width, canvas.height);
  const data = state.snapshots;
  if (!data.length) return;
  const pad = 44, w = canvas.width - pad * 2, h = canvas.height - pad * 2;
  const vals = data.map(d => d.netWorth);
  const min = Math.min(...vals, 0), max = Math.max(...vals, 1), span = max - min || 1;
  ctx.strokeStyle = '#64748b';
  ctx.beginPath(); ctx.moveTo(pad, pad); ctx.lineTo(pad, pad + h); ctx.lineTo(pad + w, pad + h); ctx.stroke();
  ctx.strokeStyle = '#2563eb'; ctx.lineWidth = 2.5; ctx.beginPath();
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
    ['港元活期', latest.hkdSav], ['港元定期', latest.hkdTd],
    ['外幣活期', latest.fxSav], ['外幣定期', latest.fxTd],
    ['股票', latest.equitiesVal], ['債券', latest.bondsVal]
  ];
  if (mode !== 'exclude_property') {
    base.push(['物業', mode === 'include_gross' ? latest.propertyAvg : latest.propertyEquity]);
  }
  const filtered = base.filter(([, v]) => Number(v) > 0);
  const total = filtered.reduce((s, [, v]) => s + Number(v), 0);
  const canvas = $('pieChart'), ctx = canvas.getContext('2d');
  ctx.clearRect(0, 0, canvas.width, canvas.height);
  const cx = canvas.width / 2, cy = canvas.height / 2, r = Math.min(cx, cy) - 18;
  let start = -Math.PI / 2;
  filtered.forEach(([, val], idx) => {
    const angle = (val / (total || 1)) * Math.PI * 2;
    ctx.fillStyle = COLORS[idx % COLORS.length];
    ctx.beginPath(); ctx.moveTo(cx, cy); ctx.arc(cx, cy, r, start, start + angle); ctx.closePath(); ctx.fill();
    start += angle;
  });
  $('pieLegend').innerHTML = filtered.map(([l, v], idx) =>
    `<span class="legend-item"><span class="swatch" style="background:${COLORS[idx % COLORS.length]}"></span>${l}: ${fmt(v)} (${total ? ((v/total)*100).toFixed(1) : '0.0'}%)</span>`
  ).join('');
}

function renderHistory() {
  $('snapshotPicker').innerHTML = '<option value="">選擇快照載入...</option>' +
    state.snapshots.map(s => `<option value="${s.snapDate}">${s.snapDate}</option>`).join('');
  $('historyBody').innerHTML = [...state.snapshots].reverse().map(s => `
    <tr>
      <td>${s.snapDate}</td><td>${fmt(s.cashTotal)}</td><td>${fmt(s.propertyAvg)}</td>
      <td>${fmt(s.mortgageDebt)}</td><td>${fmt(s.cardDebt)}</td><td>${fmt(s.totalAssets)}</td>
      <td>${fmt(s.totalLiabilities)}</td><td><strong>${fmt(s.netWorth)}</strong></td>
      <td>${s.savingsRate.toFixed(1)}%</td>
      <td class="no-print"><button type="button" class="secondary" onclick="loadSnapshot('${s.snapDate}')">編輯</button></td>
    </tr>
  `).join('');
}

window.loadSnapshot = function(dateStr) {
  const s = state.snapshots.find(x => x.snapDate === dateStr);
  if (!s) return;
  $('snapDate').value = s.snapDate;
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
};

function renderAll() {
  const latest = state.snapshots[state.snapshots.length - 1] || computeSnapshot({ snapDate: new Date().toISOString().slice(0, 10) });
  renderKpis(latest); renderLineChart(); renderPieChart(latest); renderHistory();
}

$('addDepositBtn').addEventListener('click', () => {
  state.deposits.push({ alias: '', last4: '', bucket: 'HKD_SAV', ccy: 'HKD', amount: 0, fxRate: 1 });
  renderAccountRows();
});
$('addCardBtn').addEventListener('click', () => {
  state.cards.push({ alias: '', last4: '', dueDate: '', balance: 0 });
  renderAccountRows();
});
$('resetFormBtn').addEventListener('click', resetFormFields);
$('snapshotForm').addEventListener('submit', e => {
  e.preventDefault();
  const snap = computeSnapshot({
    snapDate: $('snapDate').value,
    deposits: state.deposits,
    cards: state.cards,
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
  const idx = state.snapshots.findIndex(x => x.snapDate === snap.snapDate);
  if (idx >= 0) state.snapshots[idx] = snap; else state.snapshots.push(snap);
  state.snapshots.sort((a, b) => a.snapDate.localeCompare(b.snapDate));
  saveLocal(); renderAll();
});
$('deleteSnapBtn').addEventListener('click', () => {
  state.snapshots = state.snapshots.filter(x => x.snapDate !== $('snapDate').value);
  saveLocal(); renderAll();
});
$('snapshotPicker').addEventListener('change', e => e.target.value && window.loadSnapshot(e.target.value));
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
  localStorage.setItem(API_KEY_STORAGE, state.apiUrl);
});
if ('serviceWorker' in navigator) navigator.serviceWorker.register('./sw.js').catch(() => {});

loadLocal();
renderAccountRows();
$('snapDate').value = new Date().toISOString().slice(0, 10);
renderAll();
async function fetchFxForDeposits() {
  if (!state.apiUrl) return alert('請先填入 Google Apps Script Web App URL');
  const snapDate = $('snapDate').value;
  const uniqueCcys = [...new Set(
    state.deposits.map(d => (d.ccy || 'HKD').toUpperCase()).filter(c => c !== 'HKD')
  )];
  if (!uniqueCcys.length) return alert('目前沒有需要換算的外幣戶口');

  const rateMap = { HKD: 1 };
  for (const ccy of uniqueCcys) {
    const url = `${state.apiUrl}?action=fxRate&ccy=${encodeURIComponent(ccy)}&date=${encodeURIComponent(snapDate)}`;
    const res = await fetch(url);
    const data = await res.json();
    if (data && typeof data.rate === 'number') {
      rateMap[ccy] = data.rate;
    }
  }

  state.deposits = state.deposits.map(d => {
    const ccy = (d.ccy || 'HKD').toUpperCase();
    return rateMap[ccy] ? { ...d, ccy, fxRate: rateMap[ccy] } : d;
  });
  renderAccountRows();
  $('parseStatus').textContent = `已更新匯率（截數日 ${snapDate}）：` +
    Object.entries(rateMap).map(([k, v]) => `${k}=${v}`).join('、');
}

async function pullFromSheet() {
  if (!state.apiUrl) return alert('請先輸入 Google Apps Script Web App URL');
  const res = await fetch(`${state.apiUrl}?action=bootstrap`);
  const data = await res.json();
  if (!Array.isArray(data.snapshots)) return;

  const depByDate = {};
  (data.deposits || []).forEach(r => {
    const key = String(r.snapDate);
    depByDate[key] = depByDate[key] || [];
    depByDate[key].push({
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
    const key = String(r.snapDate);
    cardByDate[key] = cardByDate[key] || [];
    cardByDate[key].push({
      alias: r.alias || '',
      last4: last4Only(r.last4),
      dueDate: r.dueDate || '',
      balance: Number(r.balance || 0)
    });
  });

  state.snapshots = data.snapshots.map(s => computeSnapshot({
    ...s,
    snapDate: String(s.snapDate),
    deposits: depByDate[String(s.snapDate)] || [],
    cards: cardByDate[String(s.snapDate)] || []
  })).sort((a, b) => a.snapDate.localeCompare(b.snapDate));

  saveLocal();
  renderAll();
}

async function syncFullSnapshotToSheet(snap) {
  if (!state.apiUrl) return;
  await fetch(state.apiUrl, {
    method: 'POST',
    mode: 'no-cors',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      action: 'syncFullSnapshot',
      snapshot: snap,
      deposits: snap.deposits,
      cards: snap.cards
    })
  });
}

$('fetchFxBtn').addEventListener('click', fetchFxForDeposits);
