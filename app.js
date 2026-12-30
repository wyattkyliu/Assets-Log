const STORAGE_KEY = 'hk_wealth_snapshots_v1';
const API_KEY_STORAGE = 'hk_wealth_api_url_v1';

const COLORS = ['#2563eb', '#059669', '#d97706', '#7c3aed', '#0891b2', '#db2777', '#65a30d'];

const state = {
  snapshots: [],
  apiUrl: localStorage.getItem(API_KEY_STORAGE) || ''
};

const $ = id => document.getElementById(id);

function fmt(n) {
  return 'HK$' + Number(n || 0).toLocaleString('en-HK', { maximumFractionDigits: 0 });
}

function computeSnapshot(raw) {
  const vals = [raw.prop1, raw.prop2, raw.prop3].map(Number).filter(v => v > 0);
  const propertyAvg = vals.length ? vals.reduce((a, b) => a + b, 0) / vals.length : Number(raw.propertyAvg || 0);
  const cashTotal = Number(raw.hkdSav || 0) + Number(raw.hkdTd || 0) + Number(raw.fxSav || 0) + Number(raw.fxTd || 0);
  const equitiesVal = Number(raw.equitiesVal || 0);
  const bondsVal = Number(raw.bondsVal || 0);
  const mortgageDebt = Number(raw.mortgageDebt || 0);
  const cardDebt = Number(raw.cardDebt || 0);

  const totalAssets = cashTotal + equitiesVal + bondsVal + propertyAvg;
  const totalLiabilities = mortgageDebt + cardDebt;
  const netWorth = totalAssets - totalLiabilities;
  const propertyEquity = Math.max(0, propertyAvg - mortgageDebt);

  const income = Number(raw.monthlyIncome || 0);
  const expense = Number(raw.monthlyExpense || 0);
  const savingsRate = income > 0 ? ((income - expense) / income) * 100 : 0;

  const annualPassive = Number(raw.annualPassive || 0);
  const annualExpense = expense * 12;
  const fireRatio = annualExpense > 0 ? (annualPassive / annualExpense) * 100 : 0;

  return {
    ...raw,
    propertyAvg,
    propertyEquity,
    cashTotal,
    totalAssets,
    totalLiabilities,
    netWorth,
    savingsRate,
    fireRatio
  };
}

function loadLocal() {
  try {
    const parsed = JSON.parse(localStorage.getItem(STORAGE_KEY) || '[]');
    state.snapshots = parsed.map(computeSnapshot).sort((a, b) => a.snapDate.localeCompare(b.snapDate));
  } catch {
    state.snapshots = [];
  }
}

function saveLocal() {
  localStorage.setItem(STORAGE_KEY, JSON.stringify(state.snapshots));
}

async function syncToSheet(snapshot) {
  if (!state.apiUrl) return;
  await fetch(state.apiUrl, {
    method: 'POST',
    mode: 'no-cors',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ action: 'upsertSnapshot', snapshot })
  });
}

async function pullFromSheet() {
  if (!state.apiUrl) return alert('請先輸入 Google Apps Script Web App URL');
  const res = await fetch(`${state.apiUrl}?action=bootstrap`);
  const data = await res.json();
  if (Array.isArray(data.snapshots)) {
    state.snapshots = data.snapshots.map(computeSnapshot).sort((a, b) => a.snapDate.localeCompare(b.snapDate));
    saveLocal();
    renderAll();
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
    ['總負債（按揭＋卡數）', fmt(latest.totalLiabilities), 'neg'],
    ['按月淨資產增長', growth, ''],
    ['本月儲蓄率', `${latest.savingsRate.toFixed(1)}%`, ''],
    ['財務自由度（被動/年支）', `${latest.fireRatio.toFixed(1)}%`, '']
  ];

  $('kpiGrid').innerHTML = items.map(([label, val, cls]) => `
    <div class="card">
      <div class="kpi-label">${label}</div>
      <div class="kpi-value ${cls}">${val}</div>
    </div>
  `).join('');
}

function renderLineChart() {
  const canvas = $('lineChart');
  const ctx = canvas.getContext('2d');
  ctx.clearRect(0, 0, canvas.width, canvas.height);

  const data = state.snapshots;
  if (!data.length) return;

  const pad = 44;
  const w = canvas.width - pad * 2;
  const h = canvas.height - pad * 2;
  const vals = data.map(d => d.netWorth);
  const min = Math.min(...vals, 0);
  const max = Math.max(...vals, 1);
  const span = max - min || 1;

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

  ctx.fillStyle = '#64748b';
  ctx.font = '11px sans-serif';
  data.forEach((d, i) => {
    const x = pad + (data.length === 1 ? w / 2 : (i / (data.length - 1)) * w);
    const y = pad + h - ((d.netWorth - min) / span) * h;
    ctx.beginPath();
    ctx.arc(x, y, 4, 0, Math.PI * 2);
    ctx.fill();
    ctx.fillText(d.snapDate.slice(5), x - 16, pad + h + 16);
  });
}

function renderPieChart(latest) {
  const mode = $('pieModeSelect').value;
  const slices = mode === 'exclude_property'
    ? [
        ['港元活期', latest.hkdSav],
        ['港元定期', latest.hkdTd],
        ['外幣活期', latest.fxSav],
        ['外幣定期', latest.fxTd],
        ['股票', latest.equitiesVal],
        ['債券', latest.bondsVal]
      ]
    : [
        ['港元活期', latest.hkdSav],
        ['港元定期', latest.hkdTd],
        ['外幣活期', latest.fxSav],
        ['外幣定期', latest.fxTd],
        ['股票', latest.equitiesVal],
        ['債券', latest.bondsVal],
        ['物業', mode === 'include_gross' ? latest.propertyAvg : latest.propertyEquity]
      ];

  const filtered = slices.filter(([, v]) => Number(v) > 0);
  const total = filtered.reduce((s, [, v]) => s + Number(v), 0);

  const canvas = $('pieChart');
  const ctx = canvas.getContext('2d');
  ctx.clearRect(0, 0, canvas.width, canvas.height);

  const cx = canvas.width / 2;
  const cy = canvas.height / 2;
  const r = Math.min(cx, cy) - 18;
  let start = -Math.PI / 2;

  filtered.forEach(([label, val], idx) => {
    const angle = (val / (total || 1)) * Math.PI * 2;
    ctx.fillStyle = COLORS[idx % COLORS.length];
    ctx.beginPath();
    ctx.moveTo(cx, cy);
    ctx.arc(cx, cy, r, start, start + angle);
    ctx.closePath();
    ctx.fill();
    start += angle;
  });

  $('pieLegend').innerHTML = filtered.map(([label, val], idx) => {
    const pct = total ? ((val / total) * 100).toFixed(1) : '0.0';
    return `<span class="legend-item"><span class="swatch" style="background:${COLORS[idx % COLORS.length]}"></span>${label}: ${fmt(val)} (${pct}%)</span>`;
  }).join('');
}

function renderHistory() {
  const picker = $('snapshotPicker');
  picker.innerHTML = '<option value="">選擇已存快照載入編輯...</option>' +
    state.snapshots.map(s => `<option value="${s.snapDate}">${s.snapDate}</option>`).join('');

  $('historyBody').innerHTML = [...state.snapshots].reverse().map(s => `
    <tr>
      <td>${s.snapDate}</td>
      <td>${fmt(s.propertyAvg)}</td>
      <td>${fmt(s.mortgageDebt)}</td>
      <td>${fmt(s.cardDebt)}</td>
      <td>${fmt(s.totalAssets)}</td>
      <td>${fmt(s.totalLiabilities)}</td>
      <td><strong>${fmt(s.netWorth)}</strong></td>
      <td>${s.savingsRate.toFixed(1)}%</td>
      <td class="no-print"><button type="button" class="secondary" onclick="loadSnapshot('${s.snapDate}')">載入/編輯</button></td>
    </tr>
  `).join('');
}

window.loadSnapshot = function(dateStr) {
  const s = state.snapshots.find(x => x.snapDate === dateStr);
  if (!s) return;
  $('snapDate').value = s.snapDate;
  $('hkdSav').value = s.hkdSav || 0;
  $('hkdTd').value = s.hkdTd || 0;
  $('fxSav').value = s.fxSav || 0;
  $('fxTd').value = s.fxTd || 0;
  $('equitiesVal').value = s.equitiesVal || 0;
  $('bondsVal').value = s.bondsVal || 0;
  $('prop1').value = s.prop1 || 0;
  $('prop2').value = s.prop2 || 0;
  $('prop3').value = s.prop3 || 0;
  $('mortgageDebt').value = s.mortgageDebt || 0;
  $('cardDebt').value = s.cardDebt || 0;
  $('cardMeta').value = s.cardMeta || '';
  $('monthlyIncome').value = s.monthlyIncome || 0;
  $('monthlyExpense').value = s.monthlyExpense || 0;
  $('annualPassive').value = s.annualPassive || 0;
  $('snapNotes').value = s.notes || '';
};

function renderAll() {
  const latest = state.snapshots[state.snapshots.length - 1] || computeSnapshot({ snapDate: new Date().toISOString().slice(0, 10) });
  renderKpis(latest);
  renderLineChart();
  renderPieChart(latest);
  renderHistory();
}

function exportCsv() {
  const headers = ['snapDate','hkdSav','hkdTd','fxSav','fxTd','equitiesVal','bondsVal','propertyAvg','mortgageDebt','cardDebt','totalAssets','totalLiabilities','netWorth','savingsRate','notes'];
  const lines = [headers.join(',')];
  state.snapshots.forEach(s => {
    lines.push(headers.map(h => JSON.stringify(s[h] ?? '')).join(','));
  });
  const blob = new Blob([lines.join('\n')], { type: 'text/csv;charset=utf-8;' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = `wealth-snapshots-${new Date().toISOString().slice(0, 10)}.csv`;
  a.click();
  URL.revokeObjectURL(url);
}

function parseStatementText(text) {
  const inst = ['渣打', 'Standard Chartered', '恒生', 'Hang Seng', 'Citi', '工銀', 'ICBC', '富途', 'Futu']
    .find(k => text.toLowerCase().includes(k.toLowerCase())) || '一般結單';
  const nums = [...text.matchAll(/(?:HKD|HK\$|\$)?\s*([0-9]{1,3}(?:,[0-9]{3})*(?:\.[0-9]{1,2})?)/g)]
    .map(m => Number(m[1].replace(/,/g, '')))
    .filter(n => n > 0);
  const maxVal = nums.length ? Math.max(...nums) : 0;
  const dueMatch = text.match(/(?:20\d{2}[-/]\d{1,2}[-/]\d{1,2}|\d{1,2}\s+(?:Jan|Feb|Mar|Apr|May|Jun|Jul|Aug|Sep|Oct|Nov|Dec)\s+20\d{2})/i);
  const last4Match = text.match(/(?:card|ending|尾數|後四位)[^0-9]*(\d{4})/i);

  if (maxVal > 0 && /credit|statement|結欠|到期/i.test(text)) {
    $('cardDebt').value = maxVal;
    $('cardMeta').value = `${inst}${last4Match ? ` *${last4Match[1]}` : ''}${dueMatch ? `（到期 ${dueMatch[0]}）` : ''}`;
  }
  $('parseStatus').textContent = `已辨識機構：${inst}；擷取最大金額：${fmt(maxVal)}（請核對後按「儲存 / 更新快照」）。`;
}

$('snapshotForm').addEventListener('submit', async e => {
  e.preventDefault();
  const raw = {
    snapDate: $('snapDate').value,
    hkdSav: Number($('hkdSav').value || 0),
    hkdTd: Number($('hkdTd').value || 0),
    fxSav: Number($('fxSav').value || 0),
    fxTd: Number($('fxTd').value || 0),
    equitiesVal: Number($('equitiesVal').value || 0),
    bondsVal: Number($('bondsVal').value || 0),
    prop1: Number($('prop1').value || 0),
    prop2: Number($('prop2').value || 0),
    prop3: Number($('prop3').value || 0),
    mortgageDebt: Number($('mortgageDebt').value || 0),
    cardDebt: Number($('cardDebt').value || 0),
    cardMeta: $('cardMeta').value.trim(),
    monthlyIncome: Number($('monthlyIncome').value || 0),
    monthlyExpense: Number($('monthlyExpense').value || 0),
    annualPassive: Number($('annualPassive').value || 0),
    notes: $('snapNotes').value.trim()
  };
  const snap = computeSnapshot(raw);
  const idx = state.snapshots.findIndex(x => x.snapDate === snap.snapDate);
  if (idx >= 0) state.snapshots[idx] = snap; else state.snapshots.push(snap);
  state.snapshots.sort((a, b) => a.snapDate.localeCompare(b.snapDate));
  saveLocal();
  await syncToSheet(snap);
  renderAll();
});

$('deleteSnapBtn').addEventListener('click', () => {
  const d = $('snapDate').value;
  state.snapshots = state.snapshots.filter(x => x.snapDate !== d);
  saveLocal();
  renderAll();
});

$('snapshotPicker').addEventListener('change', e => {
  if (e.target.value) window.loadSnapshot(e.target.value);
});

$('pieModeSelect').addEventListener('change', () => {
  const latest = state.snapshots[state.snapshots.length - 1] || computeSnapshot({ snapDate: new Date().toISOString().slice(0, 10) });
  renderPieChart(latest);
});

$('pdfInput').addEventListener('change', async e => {
  const file = e.target.files?.[0];
  if (!file || !window.pdfjsLib) return;
  const buf = await file.arrayBuffer();
  const pdf = await window.pdfjsLib.getDocument({ data: buf }).promise;
  let fullText = '';
  for (let p = 1; p <= pdf.numPages; p++) {
    const page = await pdf.getPage(p);
    const content = await page.getTextContent();
    fullText += content.items.map(it => it.str).join(' ') + '\n';
  }
  $('stmtText').value = fullText;
  parseStatementText(fullText);
});

$('parseBtn').addEventListener('click', () => parseStatementText($('stmtText').value));
$('exportCsvBtn').addEventListener('click', exportCsv);
$('printBtn').addEventListener('click', () => window.print());
$('syncPullBtn').addEventListener('click', pullFromSheet);
$('apiUrlInput').value = state.apiUrl;
$('apiUrlInput').addEventListener('change', e => {
  state.apiUrl = e.target.value.trim();
  localStorage.setItem(API_KEY_STORAGE, state.apiUrl);
});

if ('serviceWorker' in navigator) {
  navigator.serviceWorker.register('./sw.js').catch(() => {});
}

loadLocal();
$('snapDate').value = new Date().toISOString().slice(0, 10);
renderAll();
