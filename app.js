(() => {
  'use strict';

  const STORAGE_KEY = 'hk_wealth_snapshots_v12';
  const PROP_STORAGE_KEY = 'hk_wealth_property_cfg_v1';
  const API_URL_KEY = 'hk_wealth_api_url_v1';
  const AUTO_QUOTE_INTERVAL_MS = 5 * 60 * 1000;
  const COLORS = ['#2563eb', '#059669', '#d97706', '#7c3aed', '#0891b2', '#db2777', '#65a30d', '#f59e0b', '#6366f1', '#14b8a6'];
  const FX_CURRENCIES = ['HKD', 'USD', 'CNY', 'JPY', 'EUR', 'GBP', 'AUD', 'CAD', 'SGD', 'CHF', 'NZD'];

  const detectTimeZone = () => {
    try {
      const tz = Intl.DateTimeFormat().resolvedOptions().timeZone;
      if (!tz) return 'Asia/Hong_Kong';
      Intl.DateTimeFormat('en-CA', { timeZone: tz }).format(new Date());
      return tz;
    } catch { return 'Asia/Hong_Kong'; }
  };

  const SYS_TZ = detectTimeZone();

  const HK_HOLIDAYS = new Set([
    '2026-01-01','2026-02-17','2026-02-18','2026-02-19','2026-04-03','2026-04-04','2026-04-06','2026-04-07','2026-05-01','2026-05-25','2026-06-19','2026-07-01','2026-09-26','2026-10-01','2026-10-19','2026-12-25','2026-12-26',
    '2027-01-01','2027-02-06','2027-02-08','2027-02-09','2027-03-26','2027-03-27','2027-03-29','2027-04-05','2027-05-01','2027-05-13','2027-06-09','2027-07-01','2027-09-16','2027-10-01','2027-10-08','2027-12-25','2027-12-27'
  ]);

  const MODE_LABELS = {
    include_equity: '含物業（已償還本金/淨權益）',
    include_gross: '含物業（估值總額）',
    exclude_property: '不含物業（剔除樓價與按揭）'
  };

  const safeStorageGet = key => { try { return localStorage.getItem(key) || ''; } catch { return ''; } };
  const safeStorageSet = (key, val) => { try { localStorage.setItem(key, val); } catch {} };

  const defaultPropCfg = () => ({
    ltv: 80,
    payer1Name: '自己',
    payer2Name: '另一人',
    payer1DownPayment: 0,
    payer2DownPayment: 0,
    ratioPayer1: 50,
    schedule: [],
    payments: []
  });

  const loadPropCfg = () => {
    try {
      const parsed = JSON.parse(safeStorageGet(PROP_STORAGE_KEY) || '{}');
      return { ...defaultPropCfg(), ...parsed };
    } catch { return defaultPropCfg(); }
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
    hkdToUsdRate: 0,
    apiUrl: safeStorageGet(API_URL_KEY),
    activeView: 'overview',
    bankFilter: '',
    cardFilter: '',
    brokerFilter: '',
    equityDisplayCcy: 'DUAL',
    showZeroQty: false,
    selectedLedgerKey: null,
    sortState: { bank: { key: '', dir: 1 }, card: { key: '', dir: 1 }, eq: { key: '', dir: 1 } },
    dragInfo: null,
    pendingDeleteDate: '',
    pendingDeleteTimer: null,
    quoteTimers: new Map(),
    pieRegions: new Map(),
    isFetchingQuotes: false,
    isPulling: false,
    propCfg: loadPropCfg()
  };

  const savePropCfg = () => safeStorageSet(PROP_STORAGE_KEY, JSON.stringify(state.propCfg));

  const $ = id => document.getElementById(id);
  const uid = () => 'r_' + Math.random().toString(36).slice(2, 9);
  const fmtHkd = n => 'HK$' + Number(n || 0).toLocaleString('en-HK', { maximumFractionDigits: 0 });
  const fmtUsd = n => 'US$' + Number(n || 0).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
  const fmtCcy = (n, ccy) => ccy === 'USD' ? fmtUsd(n) : fmtHkd(n);
  const fmtNum = n => Number(n || 0).toLocaleString('en-HK', { maximumFractionDigits: 2 });
  const last4Only = v => String(v || '').replace(/\D/g, '').slice(-4);
  const setStatus = msg => { const el = $('statusBar'); if (el) el.textContent = msg; };
  const setSyncBadge = msg => { const el = $('syncBadge'); if (el) el.textContent = msg; };

  function localDateStr(dateObj = new Date()) {
    try {
      const parts = new Intl.DateTimeFormat('en-CA', { timeZone: SYS_TZ, year: 'numeric', month: '2-digit', day: '2-digit' }).formatToParts(dateObj);
      const y = parts.find(p => p.type === 'year')?.value;
      const m = parts.find(p => p.type === 'month')?.value;
      const d = parts.find(p => p.type === 'day')?.value;
      if (y && m && d) return `${y}-${m}-${d}`;
    } catch {}
    return `${dateObj.getFullYear()}-${String(dateObj.getMonth() + 1).padStart(2, '0')}-${String(dateObj.getDate()).padStart(2, '0')}`;
  }

  function normalizeDateStr(val) {
    if (!val) return '';
    const s = String(val).trim();
    if (/^\d{4}-\d{2}-\d{2}$/.test(s)) return s;
    const parsed = new Date(s);
    if (!isNaN(parsed.getTime())) return localDateStr(parsed);
    const m = s.match(/(\d{4})-(\d{2})-(\d{2})/);
    return m ? `${m[1]}-${m[2]}-${m[3]}` : s;
  }

  function adjustDueDateBackward(isoDate) {
    const clean = normalizeDateStr(isoDate);
    if (!/^\d{4}-\d{2}-\d{2}$/.test(clean)) return clean;
    const [y, m, day] = clean.split('-').map(Number);
    const dt = new Date(y, m - 1, day);
    let guard = 0;
    while ((dt.getDay() === 0 || HK_HOLIDAYS.has(localDateStr(dt))) && guard < 14) {
      dt.setDate(dt.getDate() - 1);
      guard++;
    }
    return localDateStr(dt);
  }

  function addOneMonthAdjusted(isoDate) {
    const clean = normalizeDateStr(isoDate);
    if (!/^\d{4}-\d{2}-\d{2}$/.test(clean)) return '';
    const [y, m, day] = clean.split('-').map(Number);
    const maxDay = new Date(y, m + 1, 0).getDate();
    return adjustDueDateBackward(localDateStr(new Date(y, m, Math.min(day, maxDay))));
  }

  function isTruthy(val) {
    return val === true || val === 'TRUE' || val === 'true' || val === 1 || val === '1';
  }

  function dedupeByKey(arr, keyFn) {
    const map = new Map();
    (arr || []).forEach(item => {
      if (!item || typeof item !== 'object') return;
      const k = keyFn(item);
      map.set(k, { ...(map.get(k) || {}), ...item, rowId: item.rowId || map.get(k)?.rowId || uid() });
    });
    return [...map.values()];
  }

  const dedupeDeposits = arr => dedupeByKey(arr, d => d.rowId ? `id:${d.rowId}` : `d:${d.alias || ''}|${last4Only(d.last4)}|${d.bucket || ''}|${String(d.ccy || 'HKD').toUpperCase()}`);
  const dedupeCards = arr => dedupeByKey(arr, c => c.rowId ? `id:${c.rowId}` : `c:${c.alias || ''}|${last4Only(c.last4)}`);
  const dedupeBrokerCash = arr => dedupeByKey(arr, b => b.rowId ? `id:${b.rowId}` : `b:${b.broker || ''}`);
  const dedupeEquities = arr => dedupeByKey(arr, e => e.rowId ? `id:${e.rowId}` : `e:${e.broker || ''}|${String(e.market || 'HK').toUpperCase()}|${String(e.ticker || '').trim()}`);
  const dedupeTrades = arr => dedupeByKey(arr, t => t.rowId ? `id:${t.rowId}` : `t:${normalizeDateStr(t.date)}|${t.broker || ''}|${String(t.market || 'HK').toUpperCase()}|${String(t.ticker || '').trim()}|${t.side || 'BUY'}|${Number(t.qty || 0)}|${Number(t.price || 0)}|${Number(t.fee || 0)}`);
  const dedupeDividends = arr => dedupeByKey(arr, v => v.rowId ? `id:${v.rowId}` : `v:${normalizeDateStr(v.date)}|${v.broker || ''}|${String(v.ticker || '').trim()}|${v.ccy || 'HKD'}|${Number(v.gross || 0)}|${Number(v.fee || 0)}`);

  // === 匯率語意統一：state.hkdToUsdRate 永遠是「1 HKD = ? USD」（約 0.1285） ===
  function normalizeHkdToUsd(raw) {
    const n = Number(raw);
    if (!isFinite(n) || n <= 0) return 0;
    // 若 API 回傳 >1（例如 7.78），代表方向是 USD→HKD，取倒數
    return n > 1 ? 1 / n : n;
  }

  function getDefaultUsdFx() {
    const bc = state.brokerCash.find(b => Number(b.usdFx) > 0);
    if (bc) return Number(bc.usdFx);
    const eq = state.equities.find(e => String(e.market).toUpperCase() === 'US' && Number(e.fxRate) > 0);
    return eq ? Number(eq.fxRate) : 7.78;
  }

  // 回傳「1 HKD = ? USD」
  function getHkdToUsdRate(usdToHkdFallback) {
    if (state.hkdToUsdRate > 0 && state.hkdToUsdRate < 1) return state.hkdToUsdRate;
    const rate = Number(usdToHkdFallback || getDefaultUsdFx() || 7.78);
    return rate > 0 ? 1 / rate : 1 / 7.78;
  }

  // usdToHkd 參數語意：1 USD = ? HKD（約 7.78）
  function convertAmount(amount, fromCcy, toCcy, usdToHkd) {
    const f = String(fromCcy || 'HKD').toUpperCase();
    const t = String(toCcy || 'HKD').toUpperCase();
    const rate = Number(usdToHkd) || getDefaultUsdFx();
    if (f === t || t === 'DUAL') return Number(amount || 0);
    if (f === 'USD' && t === 'HKD') return Number(amount || 0) * rate;
    if (f === 'HKD' && t === 'USD') return Number(amount || 0) / rate;
    return Number(amount || 0);
  }

  function computeTradeLedger(trades = []) {
    const sorted = [...trades].sort((a, b) => normalizeDateStr(a.date).localeCompare(normalizeDateStr(b.date)));
    const pos = {};
    const realized = {};
    const entries = {};
    const hasAnyTrade = {};
    sorted.forEach(t => {
      const market = String(t.market || 'HK').toUpperCase();
      const ticker = String(t.ticker || '').trim().toUpperCase().replace(/\.HK$/i, '');
      const key = `${market}:${ticker}`;
      if (!ticker) return;
      hasAnyTrade[key] = true;
      pos[key] = pos[key] || { broker: t.broker || '', market, ticker, qty: 0, avgCost: 0 };
      realized[key] = realized[key] || 0;
      entries[key] = entries[key] || [];
      const qty = Number(t.qty || 0), price = Number(t.price || 0), fee = Number(t.fee || 0);
      if (t.broker) pos[key].broker = t.broker;
      let tradeRealized = 0;
      if (t.side === 'BUY') {
        const totalCost = pos[key].qty * pos[key].avgCost + qty * price + fee;
        pos[key].qty += qty;
        pos[key].avgCost = pos[key].qty > 0 ? totalCost / pos[key].qty : 0;
      } else if (t.side === 'SELL') {
        tradeRealized = (price - pos[key].avgCost) * qty - fee;
        realized[key] += tradeRealized;
        pos[key].qty = Math.max(0, pos[key].qty - qty);
      }
      entries[key].push({ ...t, market, ticker, date: normalizeDateStr(t.date), tradeRealized });
    });
    return { pos, realized, entries, hasAnyTrade };
  }

  function computeDividendByTickerHkd(dividends = [], eqFxMap = {}, fallbackFx = 7.78) {
    const map = {};
    dividends.forEach(d => {
      const ticker = String(d.ticker || '').trim().toUpperCase().replace(/\.HK$/i, '');
      const ccy = String(d.ccy || 'HKD').toUpperCase();
      const fx = Number(eqFxMap[ticker] || fallbackFx);
      const netNative = Number(d.gross || 0) - Number(d.fee || 0);
      map[ticker] = (map[ticker] || 0) + convertAmount(netNative, ccy, 'HKD', fx);
    });
    return map;
  }

  function getMergedEquities(manualEquities, trades) {
    const { pos, hasAnyTrade } = computeTradeLedger(trades);
    const manualMap = new Map();
    (manualEquities || []).forEach(e => {
      const m = String(e.market || 'HK').toUpperCase();
      const t = String(e.ticker || '').trim().toUpperCase().replace(/\.HK$/i, '');
      if (!t) return;
      manualMap.set(`${m}:${t}`, { ...e, market: m, ticker: t, _origin: e._origin || 'manual' });
    });

    const out = [];
    const seen = new Set();
    Object.entries(pos).forEach(([key, p]) => {
      seen.add(key);
      const man = manualMap.get(key);
      out.push({
        rowId: man?.rowId || `tr_${key}`,
        broker: man?.broker || p.broker || '',
        market: p.market,
        ticker: p.ticker,
        name: man?.name || state.quoteNames[p.ticker] || '',
        shares: p.qty,
        avgCost: p.avgCost,
        price: Number(man?.price || p.avgCost || 0),
        prevClose: Number(man?.prevClose || man?.price || p.avgCost || 0),
        fxRate: p.market === 'US' ? Number(man?.fxRate || getDefaultUsdFx()) : 1,
        _origin: 'trade'
      });
    });

    manualMap.forEach((e, key) => {
      if (seen.has(key)) return;
      if (e._origin === 'trade' && !hasAnyTrade[key]) return;
      out.push({ ...e, _origin: 'manual' });
    });
    return out;
  }

  function computeSnapshot(raw) {
    const snapDate = normalizeDateStr(raw.snapDate) || localDateStr();
    const deposits = dedupeDeposits((raw.deposits || []).map(d => ({ ...d, balance: Number(d.balance ?? d.closing ?? d.amount ?? 0) })));
    const cards = dedupeCards((raw.cards || []).map(c => ({ ...c, dueDate: normalizeDateStr(c.dueDate), repayDate: normalizeDateStr(c.repayDate || ''), paid: isTruthy(c.paid) })));
    const brokerCash = dedupeBrokerCash(raw.brokerCash || []);
    const equities = dedupeEquities((raw.equities || []).map(e => ({ ...e, ticker: String(e.ticker || '').trim().toUpperCase() })));
    const trades = dedupeTrades((raw.trades || []).map(t => ({ ...t, date: normalizeDateStr(t.date), ticker: String(t.ticker || '').trim().toUpperCase() })));
    const dividends = dedupeDividends((raw.dividends || []).map(v => ({ ...v, date: normalizeDateStr(v.date), ticker: String(v.ticker || '').trim().toUpperCase() })));

    const buckets = { hkdSav: 0, hkdTd: 0, fxSav: 0, fxTd: 0 };
    deposits.forEach(d => {
      const ccy = String(d.ccy || 'HKD').toUpperCase();
      const rate = ccy === 'HKD' ? 1 : Number(d.fxRate || 1);
      const hkd = Number(d.balance || 0) * rate;
      if (d.bucket === 'HKD_TD') buckets.hkdTd += hkd;
      else if (d.bucket === 'FX_SAV') buckets.fxSav += hkd;
      else if (d.bucket === 'FX_TD') buckets.fxTd += hkd;
      else buckets.hkdSav += hkd;
    });

    const brokerCashHkd = brokerCash.reduce((s, b) => s + Number(b.hkd || 0) + Number(b.usd || 0) * Number(b.usdFx || 7.78), 0);
    const cashTotal = buckets.hkdSav + buckets.hkdTd + buckets.fxSav + buckets.fxTd + brokerCashHkd;

    const eqMerged = getMergedEquities(equities, trades);
    let equitiesHkVal = 0, equitiesUsVal = 0, equitiesUsValUsd = 0;
    eqMerged.forEach(e => {
      const isUs = String(e.market || 'HK').toUpperCase() === 'US';
      const fx = isUs ? Number(e.fxRate || 7.78) : 1;
      const nativeMv = Number(e.shares || 0) * Number(e.price || 0);
      if (isUs) { equitiesUsValUsd += nativeMv; equitiesUsVal += nativeMv * fx; }
      else equitiesHkVal += nativeMv;
    });
    const equitiesVal = equitiesHkVal + equitiesUsVal;

    const bondsVal = Number(raw.bondsVal || 0);
    const propertyVal = Number(raw.propertyVal || 0);
    const mortgageDebt = Number(raw.mortgageDebt || 0);
    const cardDebt = cards.reduce((s, c) => s + (c.paid ? 0 : Number(c.balance || 0)), 0);

    const totalAssets = cashTotal + equitiesVal + bondsVal + propertyVal;
    const totalLiabilities = mortgageDebt + cardDebt;
    const netWorth = totalAssets - totalLiabilities;
    const propertyEquity = Math.max(0, propertyVal - mortgageDebt);

    return {
      ...raw, snapDate, deposits, cards, brokerCash, equities, trades, dividends, ...buckets,
      brokerCashHkd, cashTotal, equitiesHkVal, equitiesUsVal, equitiesUsValUsd, equitiesVal,
      bondsVal, propertyVal, propertyEquity, mortgageDebt, cardDebt, totalAssets, totalLiabilities, netWorth
    };
  }

  function getModeMetrics(snap, mode) {
    const liquidAssets = snap.cashTotal + snap.equitiesVal + snap.bondsVal;
    if (mode === 'exclude_property') return { totalAssets: liquidAssets, totalLiabilities: snap.cardDebt, netWorth: liquidAssets - snap.cardDebt };
    if (mode === 'include_gross') return { totalAssets: liquidAssets + snap.propertyVal, totalLiabilities: snap.mortgageDebt + snap.cardDebt, netWorth: liquidAssets + snap.propertyVal - snap.mortgageDebt - snap.cardDebt };
    return { totalAssets: liquidAssets + snap.propertyEquity, totalLiabilities: snap.cardDebt, netWorth: liquidAssets + snap.propertyEquity - snap.cardDebt };
  }

  function showChartTooltip(e, html) {
    const tip = $('chartTooltip');
    if (!tip) return;
    tip.innerHTML = html;
    tip.style.display = 'block';
    tip.style.left = Math.min(window.innerWidth - 240, e.clientX + 12) + 'px';
    tip.style.top = Math.min(window.innerHeight - 80, e.clientY + 12) + 'px';
  }
  function hideChartTooltip() {
    const tip = $('chartTooltip');
    if (tip) tip.style.display = 'none';
  }

  function drawPie(canvasId, legendId, entries, formatter) {
    const canvas = $(canvasId);
    const legend = $(legendId);
    if (!canvas || !legend) return;
    const active = entries.filter(x => Number(x.hkdValue || 0) > 0);
    const totalHkd = active.reduce((s, x) => s + Number(x.hkdValue || 0), 0);
    const ctx = canvas.getContext('2d');
    ctx.clearRect(0, 0, canvas.width, canvas.height);
    const cx = canvas.width / 2, cy = canvas.height / 2, r = Math.min(cx, cy) - 16;
    let start = -Math.PI / 2;
    const regions = [];
    active.forEach((item, i) => {
      const ang = (item.hkdValue / (totalHkd || 1)) * Math.PI * 2;
      const end = start + ang;
      ctx.fillStyle = COLORS[i % COLORS.length];
      ctx.beginPath(); ctx.moveTo(cx, cy); ctx.arc(cx, cy, r, start, end); ctx.closePath(); ctx.fill();
      regions.push({ ...item, pct: totalHkd ? (item.hkdValue / totalHkd) * 100 : 0, start, end, fmt: formatter });
      start = end;
    });
    state.pieRegions.set(canvasId, { cx, cy, r, regions });
    legend.innerHTML = active.length
      ? active.map((item, i) => `<span class="legend-item"><span class="swatch" style="background:${COLORS[i % COLORS.length]}"></span>${item.label}: ${formatter(item)} (${totalHkd ? ((item.hkdValue / totalHkd) * 100).toFixed(1) : '0.0'}%)</span>`).join('')
      : '<span class
