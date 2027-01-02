(() => {
  'use strict';

  const STORAGE_KEY = 'hk_wealth_snapshots_v14';
  const PROP_STORAGE_KEY = 'hk_wealth_property_cfg_v4';
  const THEME_STORAGE_KEY = 'hk_wealth_theme_mode_v1';
  const API_URL_KEY = 'hk_wealth_api_url_v1';
  const FX_CACHE_KEY = 'hk_wealth_fx_cache_v1';
  const HOLIDAY_CACHE_KEY = 'hk_wealth_holidays_v1';
  const OFFLINE_FALLBACK_USD_HKD = 7.78;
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

  const MODE_LABELS = {
    include_equity: '含物業（已償還本金/淨權益）',
    include_gross: '含物業（估值總額）',
    exclude_property: '不含物業（剔除樓價與按揭）'
  };

  const DIV_TYPE_LABELS = {
    CASH: '現金股息',
    SCRIP: '以股代息',
    BONUS: '發紅股'
  };

  const safeStorageGet = key => { try { return localStorage.getItem(key) || ''; } catch { return ''; } };
  const safeStorageSet = (key, val) => { try { localStorage.setItem(key, val); } catch {} };
  const safeJsonParse = (raw, fallback) => {
    if (!raw) return fallback;
    try { return JSON.parse(raw); } catch { return fallback; }
  };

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

  // 嚴格以系統時區或純字串 YYYY-MM-DD 解析，避免 UTC 偏移導致相差一日
  function normalizeDateStr(val) {
    if (!val) return '';
    if (Object.prototype.toString.call(val) === '[object Date]' && !isNaN(val.getTime())) {
      return localDateStr(val);
    }
    const s = String(val).trim();
    const ymdMatch = s.match(/^(\d{4})[\/\-](\d{1,2})[\/\-](\d{1,2})(?:$|T|\s)/);
    if (ymdMatch) {
      return `${ymdMatch[1]}-${ymdMatch[2].padStart(2, '0')}-${ymdMatch[3].padStart(2, '0')}`;
    }
    const dmyMatch = s.match(/^(\d{1,2})[\/\-](\d{1,2})[\/\-](\d{4})$/);
    if (dmyMatch) {
      return `${dmyMatch[3]}-${dmyMatch[2].padStart(2, '0')}-${dmyMatch[1].padStart(2, '0')}`;
    }
    return s;
  }

  const loadHolidaySet = () => {
    const cached = safeJsonParse(safeStorageGet(HOLIDAY_CACHE_KEY), {});
    const dates = Array.isArray(cached?.dates) ? cached.dates : [];
    return new Set(dates.map(d => normalizeDateStr(d)).filter(Boolean));
  };

  const loadFxCache = () => {
    const cached = safeJsonParse(safeStorageGet(FX_CACHE_KEY), {});
    return cached && typeof cached === 'object' ? cached : {};
  };

  const saveFxCacheEntry = (from, to, date, rate) => {
    const f = String(from || '').toUpperCase();
    const t = String(to || '').toUpperCase();
    const d = normalizeDateStr(date) || localDateStr();
    const n = Number(rate);
    if (!f || !t || !isFinite(n) || n <= 0) return;
    const cache = loadFxCache();
    const pairKey = `${f}_${t}`;
    cache[pairKey] = cache[pairKey] || { latest: n, byDate: {} };
    cache[pairKey].latest = n;
    cache[pairKey].byDate[d] = n;
    safeStorageSet(FX_CACHE_KEY, JSON.stringify(cache));
  };

  const getCachedFxRate = (from, to, date) => {
    const f = String(from || '').toUpperCase();
    const t = String(to || '').toUpperCase();
    if (f === t) return { rate: 1, date: normalizeDateStr(date) || localDateStr(), source: 'same' };
    const cache = loadFxCache();
    const entry = cache[`${f}_${t}`];
    if (!entry) return null;
    const targetDate = normalizeDateStr(date) || localDateStr();
    if (entry.byDate && entry.byDate[targetDate]) {
      return { rate: Number(entry.byDate[targetDate]), date: targetDate, source: 'cache_exact' };
    }
    const datedKeys = Object.keys(entry.byDate || {}).filter(k => k <= targetDate).sort();
    if (datedKeys.length) {
      const k = datedKeys[datedKeys.length - 1];
      return { rate: Number(entry.byDate[k]), date: k, source: 'cache_prev' };
    }
    if (Number(entry.latest) > 0) {
      return { rate: Number(entry.latest), date: 'latest', source: 'cache_latest' };
    }
    return null;
  };

  const formatRatePercent = val => {
    const s = String(val ?? '').trim();
    if (!s) return '';
    if (s.endsWith('%')) {
      const rawNum = Number(s.slice(0, -1));
      if (isFinite(rawNum) && rawNum > 0 && rawNum < 1) {
        return `${Number((rawNum * 100).toFixed(4))}%`;
      }
      return s;
    }
    const num = Number(s);
    if (!isFinite(num)) return s;
    if (num > 0 && num < 1) return `${Number((num * 100).toFixed(4))}%`;
    return `${num}%`;
  };

  const calcPrincipal = (payment, interest) => {
    const p = Number(payment);
    const i = Number(interest);
    if (!isFinite(p) && !isFinite(i)) return '';
    const val = (isFinite(p) ? p : 0) - (isFinite(i) ? i : 0);
    return Number(val.toFixed(2));
  };

  const defaultPropCfg = () => ({
    ltv: 80,
    payer1Name: '自己',
    payer2Name: '另一人',
    payer1DownPrincipal: 0,
    payer1DownMisc: 0,
    payer1Rebate: 0,
    payer2DownPrincipal: 0,
    payer2DownMisc: 0,
    payer2Rebate: 0,
    ratioPayer1: 50,
    schedule: [],
    payments: []
  });

  const loadPropCfg = () => {
    const parsed = safeJsonParse(safeStorageGet(PROP_STORAGE_KEY), {});
    if (!parsed || typeof parsed !== 'object') return defaultPropCfg();
    return {
      ...defaultPropCfg(),
      ...parsed,
      schedule: Array.isArray(parsed.schedule) ? parsed.schedule : [],
      payments: Array.isArray(parsed.payments) ? parsed.payments : []
    };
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
    hkHolidays: loadHolidaySet(),
    hkdToUsdRate: 0,
    themeMode: ['system', 'light', 'dark'].includes(safeStorageGet(THEME_STORAGE_KEY)) ? safeStorageGet(THEME_STORAGE_KEY) : 'system',
    apiUrl: safeStorageGet(API_URL_KEY),
    activeView: 'overview',
    bankFilter: '',
    cardFilter: '',
    brokerFilter: '',
    marketFilter: 'ALL',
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
    eventsBound: false,
    propCfg: loadPropCfg()
  };

  const savePropCfg = () => safeStorageSet(PROP_STORAGE_KEY, JSON.stringify(state.propCfg));

  const $ = id => document.getElementById(id);
  const uid = () => 'r_' + Math.random().toString(36).slice(2, 9);
  const fmtHkd = n => 'HK$' + Number(n || 0).toLocaleString('en-HK', { maximumFractionDigits: 0 });
  const fmtUsd = n => 'US$' + Number(n || 0).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
  const fmtCcy = (n, ccy) => ccy === 'USD' ? fmtUsd(n) : fmtHkd(n);
  const fmtNum = n => Number(n || 0).toLocaleString('en-HK', { maximumFractionDigits: 4 });
  const last4Only = v => String(v || '').replace(/\D/g, '').slice(-4);
  const setStatus = msg => { const el = $('statusBar'); if (el) el.textContent = msg; };
  const setSyncBadge = msg => { const el = $('syncBadge'); if (el) el.textContent = msg; };

  function applyThemeMode(mode) {
    const valid = ['system', 'light', 'dark'].includes(mode) ? mode : 'system';
    state.themeMode = valid;
    safeStorageSet(THEME_STORAGE_KEY, valid);
    const root = document.documentElement;
    if (valid === 'system') root.removeAttribute('data-theme');
    else root.setAttribute('data-theme', valid);
    document.querySelectorAll('.theme-btn[data-theme-mode]').forEach(btn => {
      btn.classList.toggle('active', btn.dataset.themeMode === valid);
    });
  }

  function computeMortgageContributions(cutoffDate = '') {
    const cfg = state.propCfg;
    const p1ActualDown = Number(cfg.payer1DownPrincipal || 0) + Number(cfg.payer1DownMisc || 0) - Number(cfg.payer1Rebate || 0);
    const p2ActualDown = Number(cfg.payer2DownPrincipal || 0) + Number(cfg.payer2DownMisc || 0) - Number(cfg.payer2Rebate || 0);

    const cut = normalizeDateStr(cutoffDate);
    const paidRows = (cfg.payments || []).filter(p => {
      const d = normalizeDateStr(p.date);
      if (!d) return false;
      if (cut && d > cut) return false;
      return true;
    });

    let p1CumPayment = 0;
    let p2CumPayment = 0;
    let p1CumPrincipal = 0;
    let p2CumPrincipal = 0;
    let p1CumInterest = 0;
    let p2CumInterest = 0;
    let totalPayment = 0;
    let totalPrincipal = 0;
    let totalInterest = 0;

    paidRows.forEach(p => {
      const p1Amt = Number(p.payer1Amt || 0);
      const p2Amt = Number(p.payer2Amt || 0);
      const payment = Number(p.payment || 0) || (p1Amt + p2Amt);
      const interest = Number(p.interest || 0);
      const principal = (p.principal !== '' && p.principal !== undefined && p.principal !== null)
        ? Number(p.principal)
        : Math.max(0, payment - interest);

      p1CumPayment += p1Amt;
      p2CumPayment += p2Amt;
      totalPayment += payment;
      totalPrincipal += principal;
      totalInterest += interest;

      if (payment > 0) {
        const r1 = p1Amt / payment;
        const r2 = p2Amt / payment;
        p1CumPrincipal += r1 * principal;
        p2CumPrincipal += r2 * principal;
        p1CumInterest += r1 * interest;
        p2CumInterest += r2 * interest;
      }
    });

    const p1TotalSpent = p1ActualDown + p1CumPayment;
    const p2TotalSpent = p2ActualDown + p2CumPayment;
    const totalSpent = p1TotalSpent + p2TotalSpent;

    const monthlySum = p1CumPayment + p2CumPayment;
    const actualRatio1 = monthlySum > 0 ? (p1CumPayment / monthlySum) * 100 : Number(cfg.ratioPayer1 ?? 50);
    const actualRatio2 = 100 - actualRatio1;

    return {
      p1ActualDown,
      p2ActualDown,
      totalActualDown: p1ActualDown + p2ActualDown,
      p1CumPayment,
      p2CumPayment,
      totalCumPayment: monthlySum > 0 ? monthlySum : totalPayment,
      p1CumPrincipal,
      p2CumPrincipal,
      totalCumPrincipal: totalPrincipal,
      p1CumInterest,
      p2CumInterest,
      totalCumInterest: totalInterest,
      p1TotalSpent,
      p2TotalSpent,
      totalSpent,
      actualRatio1,
      actualRatio2
    };
  }

  function getOwnPropertyContribution(cutoffDate = '') {
    const c = computeMortgageContributions(cutoffDate);
    return Math.max(0, c.p1TotalSpent);
  }

  function sanitizeUsdToHkd(fx, allowOfflineFallback = false) {
    const n = Number(fx);
    if (isFinite(n) && n > 0) {
      if (n > 0.08 && n < 0.35) return Number((1 / n).toFixed(4));
      return n;
    }
    const cached = getCachedFxRate('USD', 'HKD', normalizeDateStr($('snapDate')?.value) || localDateStr());
    if (cached && cached.rate > 0) return Number(cached.rate);
    if (allowOfflineFallback) return OFFLINE_FALLBACK_USD_HKD;
    return 0;
  }

  function adjustDueDateBackward(isoDate) {
    const clean = normalizeDateStr(isoDate);
    if (!/^\d{4}-\d{2}-\d{2}$/.test(clean)) return clean;
    const [y, m, day] = clean.split('-').map(Number);
    const dt = new Date(Date.UTC(y, m - 1, day));
    let guard = 0;
    while ((dt.getUTCDay() === 0 || state.hkHolidays.has(dt.toISOString().slice(0, 10))) && guard < 14) {
      dt.setUTCDate(dt.getUTCDate() - 1);
      guard++;
    }
    return dt.toISOString().slice(0, 10);
  }

  function addOneMonthAdjusted(isoDate) {
    const clean = normalizeDateStr(isoDate);
    if (!/^\d{4}-\d{2}-\d{2}$/.test(clean)) return '';
    const [y, m, day] = clean.split('-').map(Number);
    const maxDay = new Date(Date.UTC(y, m + 1, 0)).getUTCDate();
    const dt = new Date(Date.UTC(y, m, Math.min(day, maxDay)));
    return adjustDueDateBackward(dt.toISOString().slice(0, 10));
  }

  function isTruthy(val) {
    if (val === true || val === 1) return true;
    const s = String(val ?? '').trim().toUpperCase();
    return s === 'TRUE' || s === 'YES' || s === '1' || s === '已還款' || s === 'PAID';
  }

  function dedupeByKey(arr, keyFn) {
    const map = new Map();
    (Array.isArray(arr) ? arr : []).forEach(item => {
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
  const dedupeDividends = arr => dedupeByKey(arr, v => v.rowId ? `id:${v.rowId}` : `v:${normalizeDateStr(v.date)}|${v.broker || ''}|${String(v.ticker || '').trim()}|${v.type || 'CASH'}|${v.ccy || 'HKD'}|${Number(v.gross || 0)}|${Number(v.sharesIssued || 0)}|${Number(v.fee || 0)}`);

  function getDefaultUsdFx() {
    const bc = state.brokerCash.find(b => Number(b.usdFx) > 0);
    if (bc) return sanitizeUsdToHkd(bc.usdFx, true);
    const eq = state.equities.find(e => String(e.market).toUpperCase() === 'US' && Number(e.fxRate) > 0);
    if (eq) return sanitizeUsdToHkd(eq.fxRate, true);
    return sanitizeUsdToHkd(0, true);
  }

  function getHkdToUsdRate(usdToHkdFallback) {
    if (state.hkdToUsdRate > 0 && state.hkdToUsdRate < 0.5) return state.hkdToUsdRate;
    const rate = sanitizeUsdToHkd(usdToHkdFallback || getDefaultUsdFx(), true);
    return 1 / rate;
  }

  function convertAmount(amount, fromCcy, toCcy, usdToHkd) {
    const f = String(fromCcy || 'HKD').toUpperCase();
    const t = String(toCcy || 'HKD').toUpperCase();
    const rate = sanitizeUsdToHkd(usdToHkd || getDefaultUsdFx(), true);
    if (f === t || t === 'DUAL') return Number(amount || 0);
    if (f === 'USD' && t === 'HKD') return Number(amount || 0) * rate;
    if (f === 'HKD' && t === 'USD') return Number(amount || 0) * getHkdToUsdRate(rate);
    return Number(amount || 0);
  }

  function computeTradeLedger(trades = [], dividends = []) {
    const events = [];
    (trades || []).forEach(t => {
      events.push({
        kind: 'TRADE',
        date: normalizeDateStr(t.date),
        broker: t.broker || '',
        market: String(t.market || 'HK').toUpperCase(),
        ticker: String(t.ticker || '').trim().toUpperCase().replace(/\.HK$/i, ''),
        side: t.side || 'BUY',
        qty: Number(t.qty || 0),
        price: Number(t.price || 0),
        fee: Number(t.fee || 0),
        raw: t
      });
    });
    (dividends || []).forEach(d => {
      const type = String(d.type || 'CASH').toUpperCase();
      if (type === 'SCRIP' || type === 'BONUS') {
        const sharesIssued = Number(d.sharesIssued || 0);
        if (sharesIssued > 0) {
          events.push({
            kind: 'DIV_STOCK',
            type,
            date: normalizeDateStr(d.date),
            broker: d.broker || '',
            market: String(d.market || 'HK').toUpperCase(),
            ticker: String(d.ticker || '').trim().toUpperCase().replace(/\.HK$/i, ''),
            qty: sharesIssued,
            price: type === 'BONUS' ? 0 : Number(d.convPrice || 0),
            fee: Number(d.fee || 0),
            raw: d
          });
        }
      }
    });

    events.sort((a, b) => a.date.localeCompare(b.date));

    const pos = {};
    const realized = {};
    const tradeFees = {};
    const entries = {};
    const hasAnyTrade = {};

    events.forEach(ev => {
      const key = `${ev.market}:${ev.ticker}`;
      if (!ev.ticker) return;
      hasAnyTrade[key] = true;
      pos[key] = pos[key] || { broker: ev.broker, market: ev.market, ticker: ev.ticker, qty: 0, avgCost: 0 };
      realized[key] = realized[key] || 0;
      tradeFees[key] = tradeFees[key] || 0;
      entries[key] = entries[key] || [];
      if (ev.broker) pos[key].broker = ev.broker;

      if (ev.kind === 'TRADE') {
        let tradeRealized = 0;
        tradeFees[key] += ev.fee;
        if (ev.side === 'BUY') {
          const totalCost = pos[key].qty * pos[key].avgCost + ev.qty * ev.price;
          pos[key].qty += ev.qty;
          pos[key].avgCost = pos[key].qty > 0 ? totalCost / pos[key].qty : 0;
        } else if (ev.side === 'SELL') {
          tradeRealized = (ev.price - pos[key].avgCost) * ev.qty;
          realized[key] += tradeRealized;
          pos[key].qty = Math.max(0, pos[key].qty - ev.qty);
        }
        entries[key].push({ ...ev.raw, market: ev.market, ticker: ev.ticker, date: ev.date, tradeRealized });
      } else {
        const totalCost = pos[key].qty * pos[key].avgCost + ev.qty * ev.price;
        pos[key].qty += ev.qty;
        pos[key].avgCost = pos[key].qty > 0 ? totalCost / pos[key].qty : 0;
      }
    });

    return { pos, realized, tradeFees, entries, hasAnyTrade };
  }

  function computeDividendStatsHkd(dividends = [], eqFxMap = {}, fallbackFx = 7.78) {
    const cashDivHkd = {};
    const divFeeHkd = {};
    dividends.forEach(d => {
      const ticker = String(d.ticker || '').trim().toUpperCase().replace(/\.HK$/i, '');
      if (!ticker) return;
      const type = String(d.type || 'CASH').toUpperCase();
      const ccy = String(d.ccy || 'HKD').toUpperCase();
      const fx = sanitizeUsdToHkd(eqFxMap[ticker] || fallbackFx, true);
      const fee = Number(d.fee || 0);
      divFeeHkd[ticker] = (divFeeHkd[ticker] || 0) + convertAmount(fee, ccy, 'HKD', fx);
      if (type === 'CASH') {
        cashDivHkd[ticker] = (cashDivHkd[ticker] || 0) + convertAmount(Number(d.gross || 0), ccy, 'HKD', fx);
      }
    });
    return { cashDivHkd, divFeeHkd };
  }

  function getMergedEquities(manualEquities, trades, dividends) {
    const { pos, hasAnyTrade } = computeTradeLedger(trades, dividends);
    const manualMap = new Map();
    (manualEquities || []).forEach(e => {
      const m = String(e.market || 'HK').toUpperCase();
      const t = String(e.ticker || '').trim().toUpperCase().replace(/\.HK$/i, '');
      const mapKey = t ? `${m}:${t}` : `manual_id:${e.rowId}`;
      manualMap.set(mapKey, { ...e, market: m, ticker: t, _origin: e._origin || 'manual' });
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
        manualTotalFee: Number(man?.manualTotalFee || 0),
        fxRate: p.market === 'US' ? sanitizeUsdToHkd(man?.fxRate || getDefaultUsdFx(), true) : 1,
        _origin: 'trade'
      });
    });

    manualMap.forEach((e, key) => {
      if (seen.has(key)) return;
      if (e._origin === 'trade' && !hasAnyTrade[key]) return;
      out.push({
        ...e,
        manualTotalFee: Number(e.manualTotalFee || 0),
        fxRate: e.market === 'US' ? sanitizeUsdToHkd(e.fxRate, true) : 1,
        _origin: 'manual'
      });
    });
    return out;
  }

  function computeSnapshot(raw) {
    const src = raw && typeof raw === 'object' ? raw : {};
    const snapDate = normalizeDateStr(src.snapDate) || localDateStr();
    const deposits = dedupeDeposits((src.deposits || []).map(d => {
      const ccy = String(d.ccy || 'HKD').toUpperCase();
      return {
        ...d,
        ccy,
        fxRate: ccy === 'USD' ? sanitizeUsdToHkd(d.fxRate, true) : (ccy === 'HKD' ? 1 : Number(d.fxRate || 1)),
        balance: Number(d.balance ?? d.closing ?? d.amount ?? 0)
      };
    }));
    const cards = dedupeCards((src.cards || []).map(c => ({
      ...c,
      dueDate: normalizeDateStr(c.dueDate),
      repayDate: isTruthy(c.paid) ? normalizeDateStr(c.repayDate || '') : '',
      paid: isTruthy(c.paid)
    })));
    const brokerCash = dedupeBrokerCash((src.brokerCash || []).map(b => ({
      ...b,
      hkd: Number(b.hkd || 0),
      usd: Number(b.usd || 0),
      usdFx: sanitizeUsdToHkd(b.usdFx, true)
    })));
    const equities = dedupeEquities((src.equities || []).map(e => {
      const m = String(e.market || 'HK').toUpperCase();
      return {
        ...e,
        market: m,
        ticker: String(e.ticker || '').trim().toUpperCase(),
        manualTotalFee: Number(e.manualTotalFee || 0),
        fxRate: m === 'US' ? sanitizeUsdToHkd(e.fxRate, true) : 1
      };
    }));
    const trades = dedupeTrades((src.trades || []).map(t => ({ ...t, date: normalizeDateStr(t.date), ticker: String(t.ticker || '').trim().toUpperCase() })));
    const dividends = dedupeDividends((src.dividends || []).map(v => ({
      ...v,
      date: normalizeDateStr(v.date),
      market: String(v.market || 'HK').toUpperCase(),
      ticker: String(v.ticker || '').trim().toUpperCase(),
      type: String(v.type || 'CASH').toUpperCase()
    })));

    const buckets = { hkdSav: 0, hkdTd: 0, fxSav: 0, fxTd: 0 };
    deposits.forEach(d => {
      const ccy = String(d.ccy || 'HKD').toUpperCase();
      const rate = ccy === 'HKD' ? 1 : (ccy === 'USD' ? sanitizeUsdToHkd(d.fxRate, true) : Number(d.fxRate || 1));
      const hkd = Number(d.balance || 0) * rate;
      if (d.bucket === 'HKD_TD') buckets.hkdTd += hkd;
      else if (d.bucket === 'FX_SAV') buckets.fxSav += hkd;
      else if (d.bucket === 'FX_TD') buckets.fxTd += hkd;
      else buckets.hkdSav += hkd;
    });

    const brokerCashHkd = brokerCash.reduce((s, b) => s + Number(b.hkd || 0) + Number(b.usd || 0) * sanitizeUsdToHkd(b.usdFx, true), 0);
    const cashTotal = buckets.hkdSav + buckets.hkdTd + buckets.fxSav + buckets.fxTd + brokerCashHkd;

    const eqMerged = getMergedEquities(equities, trades, dividends);
    let equitiesHkVal = 0, equitiesUsVal = 0, equitiesUsValUsd = 0;
    eqMerged.forEach(e => {
      const isUs = String(e.market || 'HK').toUpperCase() === 'US';
      const fx = isUs ? sanitizeUsdToHkd(e.fxRate, true) : 1;
      const nativeMv = Number(e.shares || 0) * Number(e.price || 0);
      if (isUs) { equitiesUsValUsd += nativeMv; equitiesUsVal += nativeMv * fx; }
      else equitiesHkVal += nativeMv;
    });
    const equitiesVal = equitiesHkVal + equitiesUsVal;

    const bondsVal = Number(src.bondsVal || 0);
    const propertyVal = Number(src.propertyVal || 0);
    const mortgageDebt = Number(src.mortgageDebt || 0);
    const cardDebt = cards.reduce((s, c) => s + (c.paid ? 0 : Number(c.balance || 0)), 0);

    const ownPropVal = getOwnPropertyContribution(snapDate);
    const totalAssets = cashTotal + equitiesVal + bondsVal + ownPropVal;
    const totalLiabilities = cardDebt;
    const netWorth = totalAssets - totalLiabilities;
    const propertyEquity = ownPropVal;

    return {
      ...src, snapDate, deposits, cards, brokerCash, equities, trades, dividends, ...buckets,
      brokerCashHkd, cashTotal, equitiesHkVal, equitiesUsVal, equitiesUsValUsd, equitiesVal,
      bondsVal, propertyVal, propertyEquity, ownPropVal, mortgageDebt, cardDebt, totalAssets, totalLiabilities, netWorth
    };
  }

  function getModeMetrics(snap, mode) {
    const liquidAssets = snap.cashTotal + snap.equitiesVal + snap.bondsVal;
    const ownProp = getOwnPropertyContribution(snap.snapDate);
    if (mode === 'exclude_property') {
      return { totalAssets: liquidAssets, totalLiabilities: snap.cardDebt, netWorth: liquidAssets - snap.cardDebt };
    }
    return { totalAssets: liquidAssets + ownProp, totalLiabilities: snap.cardDebt, netWorth: liquidAssets + ownProp - snap.cardDebt };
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
      : '<span class="kpi-label">暫無資料</span>';
  }

  function renderDatalists() {
    const banks = [...new Set([...state.deposits.map(d => d.alias), ...state.snapshots.flatMap(s => (s.deposits || []).map(d => d.alias))].filter(Boolean))];
    const cards = [...new Set([...state.cards.map(c => c.alias), ...state.snapshots.flatMap(s => (s.cards || []).map(c => c.alias))].filter(Boolean))];
    const brokers = [...new Set([...state.brokerCash.map(b => b.broker), ...state.equities.map(e => e.broker), ...state.trades.map(t => t.broker), ...state.snapshots.flatMap(s => (s.brokerCash || []).map(b => b.broker))].filter(Boolean))];
    if ($('bankDatalist')) $('bankDatalist').innerHTML = banks.map(n => `<option value="${n}"></option>`).join('');
    if ($('cardDatalist')) $('cardDatalist').innerHTML = cards.map(n => `<option value="${n}"></option>`).join('');
    if ($('brokerDatalist')) $('brokerDatalist').innerHTML = brokers.map(n => `<option value="${n}"></option>`).join('');
  }

  function renderFilters() {
    renderDatalists();
    const bankNames = [...new Set(state.deposits.map(d => d.alias).filter(Boolean))];
    if ($('bankFilterSelect')) $('bankFilterSelect').innerHTML = '<option value="">全部戶口</option>' + bankNames.map(n => `<option value="${n}" ${state.bankFilter===n?'selected':''}>${n}</option>`).join('');
    const cardNames = [...new Set(state.cards.map(c => c.alias).filter(Boolean))];
    if ($('cardFilterSelect')) $('cardFilterSelect').innerHTML = '<option value="">全部信用卡</option>' + cardNames.map(n => `<option value="${n}" ${state.cardFilter===n?'selected':''}>${n}</option>`).join('');
    const brokers = [...new Set([...state.brokerCash.map(b => b.broker), ...state.equities.map(e => e.broker), ...state.trades.map(t => t.broker)].filter(Boolean))];
    if ($('brokerFilterSelect')) $('brokerFilterSelect').innerHTML = '<option value="">全部券商/戶口</option>' + brokers.map(n => `<option value="${n}" ${state.brokerFilter===n?'selected':''}>${n}</option>`).join('');
    if ($('marketFilterSelect')) $('marketFilterSelect').value = state.marketFilter;
  }

  function applySort(list, sortCfg, getter) {
    if (!sortCfg.key) return list;
    return [...list].sort((a, b) => {
      const va = getter(a, sortCfg.key), vb = getter(b, sortCfg.key);
      if (typeof va === 'number' && typeof vb === 'number') return (va - vb) * sortCfg.dir;
      return String(va ?? '').localeCompare(String(vb ?? '')) * sortCfg.dir;
    });
  }

  function renderBankView() {
    const el = $('depositRowsBody');
    if (!el) return;
    let list = state.deposits.filter(d => !state.bankFilter || d.alias === state.bankFilter);
    list = applySort(list, state.sortState.bank, (d, k) => {
      const ccy = String(d.ccy || 'HKD').toUpperCase();
      const rate = ccy === 'HKD' ? 1 : (ccy === 'USD' ? sanitizeUsdToHkd(d.fxRate, true) : Number(d.fxRate || 1));
      if (k === 'hkdVal') return Number(d.balance || 0) * rate;
      if (['balance','fxRate'].includes(k)) return Number(d[k] || 0);
      return d[k] || '';
    });
    el.innerHTML = list.map(d => {
      const ccy = String(d.ccy || 'HKD').toUpperCase();
      const rate = ccy === 'HKD' ? 1 : (ccy === 'USD' ? sanitizeUsdToHkd(d.fxRate, true) : Number(d.fxRate || 1));
      const bal = Number(d.balance || 0);
      const l4 = last4Only(d.last4);
      return `
        <tr draggable="true" data-drag-kind="d" data-row-id="${d.rowId}">
          <td class="sticky-col bank-col-alias">
            <input type="text" list="bankDatalist" style="width:136px" placeholder="戶口別名" value="${d.alias || ''}" data-kind="d" data-id="${d.rowId}" data-f="alias" />
            <div class="mobile-only-last4">
              <input type="text" inputmode="numeric" maxlength="4" style="width:90px" placeholder="尾數4碼" value="${l4}" data-kind="d" data-id="${d.rowId}" data-f="last4" />
            </div>
          </td>
          <td class="sticky-col-2 bank-col-last4"><input type="text" inputmode="numeric" maxlength="4" style="width:74px" value="${l4}" data-kind="d" data-id="${d.rowId}" data-f="last4" /></td>
          <td class="drag-handle" title="拖曳排序">⋮⋮</td>
          <td><input type="number" step="0.01" inputmode="decimal" style="width:110px" value="${bal}" data-kind="d" data-id="${d.rowId}" data-f="balance" /></td>
          <td><select data-kind="d" data-id="${d.rowId}" data-f="bucket">
            <option value="HKD_SAV" ${d.bucket==='HKD_SAV'?'selected':''}>港元活期</option>
            <option value="HKD_TD" ${d.bucket==='HKD_TD'?'selected':''}>港元定期</option>
            <option value="FX_SAV" ${d.bucket==='FX_SAV'?'selected':''}>外幣活期</option>
            <option value="FX_TD" ${d.bucket==='FX_TD'?'selected':''}>外幣定期</option>
          </select></td>
          <td><select data-kind="d" data-id="${d.rowId}" data-f="ccy">${FX_CURRENCIES.map(c => `<option value="${c}" ${ccy===c?'selected':''}>${c}</option>`).join('')}</select></td>
          <td><input type="number" step="0.0001" inputmode="decimal" style="width:88px" value="${rate}" data-kind="d" data-id="${d.rowId}" data-f="fxRate" /></td>
          <td data-calc="d-hkd-${d.rowId}">${fmtHkd(bal * rate)}</td>
          <td><button type="button" class="secondary" data-del="d:${d.rowId}">移除</button></td>
        </tr>
      `;
    }).join('');
  }

  function renderCardsView() {
    const el = $('cardRowsBody');
    if (!el) return;
    let list = state.cards.filter(c => !state.cardFilter || c.alias === state.cardFilter);
    list = applySort(list, state.sortState.card, (c, k) => k === 'balance' ? Number(c.balance || 0) : (c[k] || ''));
    el.innerHTML = list.map(c => `
      <tr draggable="true" data-drag-kind="c" data-row-id="${c.rowId}">
        <td class="drag-handle" title="拖曳排序">⋮⋮</td>
        <td><input type="text" list="cardDatalist" value="${c.alias || ''}" data-kind="c" data-id="${c.rowId}" data-f="alias" /></td>
        <td><input type="text" inputmode="numeric" maxlength="4" style="width:70px" value="${last4Only(c.last4)}" data-kind="c" data-id="${c.rowId}" data-f="last4" /></td>
        <td><input type="date" value="${normalizeDateStr(c.dueDate)}" data-kind="c" data-id="${c.rowId}" data-f="dueDate" /></td>
        <td><input type="date" value="${isTruthy(c.paid) ? normalizeDateStr(c.repayDate || '') : ''}" data-kind="c" data-id="${c.rowId}" data-f="repayDate" /></td>
        <td><input type="number" step="0.01" inputmode="decimal" style="width:120px" value="${c.balance || 0}" data-kind="c" data-id="${c.rowId}" data-f="balance" /></td>
        <td style="text-align:center;"><input type="checkbox" ${isTruthy(c.paid) ? 'checked' : ''} data-kind="c" data-id="${c.rowId}" data-f="paid" title="已還款" /></td>
        <td><button type="button" class="secondary" data-del="c:${c.rowId}">移除</button></td>
      </tr>
    `).join('');

    const hist = [];
    state.snapshots.forEach(s => (s.cards || []).forEach(c => {
      if (!state.cardFilter || c.alias === state.cardFilter) {
        hist.push({
          snapDate: normalizeDateStr(s.snapDate),
          ...c,
          dueDate: normalizeDateStr(c.dueDate),
          repayDate: isTruthy(c.paid) ? normalizeDateStr(c.repayDate || '') : '',
          paid: isTruthy(c.paid)
        });
      }
    }));
    if ($('cardHistoryBody')) {
      $('cardHistoryBody').innerHTML = hist.reverse().map(h => `
        <tr><td>${h.snapDate}</td><td>${h.alias || ''}</td><td>${last4Only(h.last4)}</td><td>${h.dueDate || ''}</td><td>${h.repayDate || ''}</td><td>${h.paid ? '已還款' : '未還款'}</td><td>${fmtHkd(h.balance)}</td></tr>
      `).join('');
    }
  }

  function renderStockLedgerPanel() {
    const panel = $('stockLedgerPanel');
    if (!panel) return;
    if (!state.selectedLedgerKey) { panel.style.display = 'none'; return; }
    const [market, ticker] = state.selectedLedgerKey.split(':');
    const dispCcy = state.equityDisplayCcy;
    const eq = getMergedEquities(state.equities, state.trades, state.dividends)
      .find(x => String(x.market || 'HK').toUpperCase() === market && String(x.ticker || '').trim() === ticker) || { market, ticker, fxRate: getDefaultUsdFx(), shares: 0, price: 0, avgCost: 0, manualTotalFee: 0 };
    const usdFx = sanitizeUsdToHkd(eq.fxRate || getDefaultUsdFx(), true);
    const nativeCcy = market === 'US' ? 'USD' : 'HKD';

    const { entries, realized, tradeFees } = computeTradeLedger(state.trades, state.dividends);
    const tradeRows = entries[state.selectedLedgerKey] || [];
    const divRows = dedupeDividends(state.dividends).filter(d => String(d.ticker || '').trim().toUpperCase().replace(/\.HK$/i, '') === ticker);

    const { cashDivHkd, divFeeHkd } = computeDividendStatsHkd(divRows, { [ticker]: usdFx }, usdFx);
    const sumLabelCcy = dispCcy === 'DUAL' ? nativeCcy : dispCcy;

    const unrealizedNative = (Number(eq.price || 0) - Number(eq.avgCost || 0)) * Number(eq.shares || 0);
    const tradeRealNative = realized[state.selectedLedgerKey] || 0;
    const cashDivNative = convertAmount(cashDivHkd[ticker] || 0, 'HKD', nativeCcy, usdFx);
    const realizedDisp = dispCcy === 'DUAL' ? (tradeRealNative + cashDivNative) : convertAmount(tradeRealNative + cashDivNative, nativeCcy, dispCcy, usdFx);
    const unrealizedDisp = dispCcy === 'DUAL' ? unrealizedNative : convertAmount(unrealizedNative, nativeCcy, dispCcy, usdFx);

    const tradeFeeNative = tradeFees[state.selectedLedgerKey] || 0;
    const divFeeNative = convertAmount(divFeeHkd[ticker] || 0, 'HKD', nativeCcy, usdFx);
    const manualFeeNative = Number(eq.manualTotalFee || 0);
    const totalFeeDisp = dispCcy === 'DUAL' ? (tradeFeeNative + divFeeNative + manualFeeNative) : convertAmount(tradeFeeNative + divFeeNative + manualFeeNative, nativeCcy, dispCcy, usdFx);
    const posPnlDisp = realizedDisp + unrealizedDisp - totalFeeDisp;

    if ($('stockLedgerTitle')) $('stockLedgerTitle').textContent = `${ticker} (${market}) ${eq.name || state.quoteNames[ticker] || ''} — 盈虧流水帳（${sumLabelCcy}）`;
    if ($('ledgerRealizedCol')) $('ledgerRealizedCol').textContent = `平倉價差 (${sumLabelCcy})`;
    if ($('ledgerDivCol')) $('ledgerDivCol').textContent = `現金淨股息 (${sumLabelCcy})`;
    if ($('stockLedgerSummary')) {
      $('stockLedgerSummary').innerHTML = [
        ['已實現盈虧（含現金分紅）', fmtCcy(realizedDisp, sumLabelCcy), realizedDisp >= 0 ? 'pos' : 'neg'],
        ['未實現盈虧', fmtCcy(unrealizedDisp, sumLabelCcy), unrealizedDisp >= 0 ? 'pos' : 'neg'],
        ['累計手續費（含手動/買賣/派息）', fmtCcy(totalFeeDisp, sumLabelCcy), 'neg'],
        ['持倉盈虧（已+未-手續費）', fmtCcy(posPnlDisp, sumLabelCcy), posPnlDisp >= 0 ? 'pos' : 'neg']
      ].map(([l, v, c]) => `<div class="card"><div class="kpi-label">${l}</div><div class="kpi-value ${c}">${v}</div></div>`).join('');
    }

    if ($('ledgerTradesBody')) {
      $('ledgerTradesBody').innerHTML = tradeRows.length
        ? tradeRows.map(t => {
            const rDisp = dispCcy === 'DUAL' ? t.tradeRealized : convertAmount(t.tradeRealized, nativeCcy, dispCcy, usdFx);
            return `<tr><td>${t.date}</td><td>${t.broker || ''}</td><td>${t.side}</td><td>${t.qty}</td><td>${fmtNum(t.price)}</td><td>${fmtNum(t.fee)}</td><td class="${rDisp>=0?'pos':'neg'}">${t.side === 'SELL' ? fmtCcy(rDisp, sumLabelCcy) : '—'}</td></tr>`;
          }).join('')
        : '<tr><td colspan="7" class="kpi-label">尚無買賣紀錄</td></tr>';
    }

    if ($('ledgerDividendsBody')) {
      $('ledgerDividendsBody').innerHTML = divRows.length
        ? divRows.map(d => {
            const type = String(d.type || 'CASH').toUpperCase();
            const grossDisp = type === 'CASH' ? (dispCcy === 'DUAL' ? Number(d.gross || 0) : convertAmount(Number(d.gross || 0), d.ccy || 'HKD', dispCcy, usdFx)) : 0;
            return `<tr><td>${normalizeDateStr(d.date)}</td><td>${d.broker || ''}</td><td>${DIV_TYPE_LABELS[type] || type}</td><td>${d.ccy || 'HKD'}</td><td>${type==='CASH' ? fmtNum(d.gross) : '—'}</td><td>${type!=='CASH' ? fmtNum(d.sharesIssued) : '—'}</td><td>${type==='SCRIP' ? fmtNum(d.convPrice) : (type==='BONUS' ? '0' : '—')}</td><td>${fmtNum(d.fee)}</td><td class="pos">${type==='CASH' ? fmtCcy(grossDisp, sumLabelCcy) : '—'}</td><td>${d.note || ''}</td></tr>`;
          }).join('')
        : '<tr><td colspan="10" class="kpi-label">尚無派息／紅股紀錄</td></tr>';
    }

    panel.style.display = 'block';
  }

  function renderStocksView() {
    if (!$('brokerCashBody')) return;
    const bcList = state.brokerCash.filter(b => !state.brokerFilter || b.broker === state.brokerFilter);
    $('brokerCashBody').innerHTML = bcList.map(b => `
      <tr>
        <td><input type="text" list="brokerDatalist" value="${b.broker || ''}" data-kind="b" data-id="${b.rowId}" data-f="broker" /></td>
        <td><input type="number" step="0.01" inputmode="decimal" value="${b.hkd || 0}" data-kind="b" data-id="${b.rowId}" data-f="hkd" /></td>
        <td><input type="number" step="0.01" inputmode="decimal" value="${b.usd || 0}" data-kind="b" data-id="${b.rowId}" data-f="usd" /></td>
        <td><input type="number" step="0.0001" inputmode="decimal" style="width:90px" value="${sanitizeUsdToHkd(b.usdFx, true)}" data-kind="b" data-id="${b.rowId}" data-f="usdFx" /></td>
        <td><button type="button" class="secondary" data-del="b:${b.rowId}">移除</button></td>
      </tr>
    `).join('');

    const dispCcy = state.equityDisplayCcy;
    const { realized, tradeFees } = computeTradeLedger(state.trades, state.dividends);
    const mergedEq = getMergedEquities(state.equities, state.trades, state.dividends);
    const avgUsdFx = getDefaultUsdFx();
    const eqFxMap = {};
    mergedEq.forEach(e => { if (String(e.market).toUpperCase() === 'US') eqFxMap[e.ticker] = sanitizeUsdToHkd(e.fxRate || avgUsdFx, true); });
    const { cashDivHkd, divFeeHkd } = computeDividendStatsHkd(state.dividends, eqFxMap, avgUsdFx);

    let hkTotalHkd = 0, usTotalUsd = 0, usTotalHkd = 0;
    const rawFiltered = mergedEq
      .filter(e => !state.brokerFilter || e.broker === state.brokerFilter)
      .filter(e => state.marketFilter === 'ALL' || String(e.market || 'HK').toUpperCase() === state.marketFilter)
      .filter(e => state.showZeroQty || e._origin === 'manual' || Number(e.shares || 0) !== 0);

    const enriched = rawFiltered.map(e => {
      const market = String(e.market || 'HK').toUpperCase();
      const isUs = market === 'US';
      const nativeCcy = isUs ? 'USD' : 'HKD';
      const fx = isUs ? sanitizeUsdToHkd(e.fxRate || avgUsdFx, true) : 1;
      const ticker = e.ticker;
      const shares = Number(e.shares || 0), price = Number(e.price || 0), avgCost = Number(e.avgCost || 0), prevClose = Number(e.prevClose || price);
      const nativeMv = shares * price;
      const mvHkd = convertAmount(nativeMv, nativeCcy, 'HKD', fx);
      if (isUs) { usTotalUsd += nativeMv; usTotalHkd += mvHkd; } else { hkTotalHkd += mvHkd; }

      const unrealizedNative = (price - avgCost) * shares;
      const tradeRealNative = realized[`${market}:${ticker}`] || 0;
      const cashDivNative = convertAmount(cashDivHkd[ticker] || 0, 'HKD', nativeCcy, fx);
      const realizedNative = tradeRealNative + cashDivNative;

      const tradeFeeNative = tradeFees[`${market}:${ticker}`] || 0;
      const divFeeNative = convertAmount(divFeeHkd[ticker] || 0, 'HKD', nativeCcy, fx);
      const manualFeeNative = Number(e.manualTotalFee || 0);
      const totalFeeNative = tradeFeeNative + divFeeNative + manualFeeNative;

      const posPnlNative = realizedNative + unrealizedNative - totalFeeNative;
      const todayPnlNative = (price - prevClose) * shares;

      const mvDisp = dispCcy === 'DUAL' ? nativeMv : convertAmount(nativeMv, nativeCcy, dispCcy, fx);
      const unrealizedDisp = dispCcy === 'DUAL' ? unrealizedNative : convertAmount(unrealizedNative, nativeCcy, dispCcy, fx);
      const realizedDisp = dispCcy === 'DUAL' ? realizedNative : convertAmount(realizedNative, nativeCcy, dispCcy, fx);
      const totalFeeDisp = dispCcy === 'DUAL' ? totalFeeNative : convertAmount(totalFeeNative, nativeCcy, dispCcy, fx);
      const posPnlDisp = dispCcy === 'DUAL' ? posPnlNative : convertAmount(posPnlNative, nativeCcy, dispCcy, fx);
      const todayPnlDisp = dispCcy === 'DUAL' ? todayPnlNative : convertAmount(todayPnlNative, nativeCcy, dispCcy, fx);
      const rowFmtCcy = dispCcy === 'DUAL' ? nativeCcy : dispCcy;

      return { ...e, market, isUs, nativeCcy, rowFmtCcy, fx, ticker, shares, price, avgCost, mvHkd, nativeMv, mvDisp, posPnlDisp, unrealizedDisp, realizedDisp, totalFeeDisp, todayPnlDisp };
    });

    const totalMvHkd = hkTotalHkd + usTotalHkd;
    const totalMvUsd = convertAmount(totalMvHkd, 'HKD', 'USD', avgUsdFx);
    const hkTotalUsd = convertAmount(hkTotalHkd, 'HKD', 'USD', avgUsdFx);
    enriched.forEach(e => { e.pct = totalMvHkd > 0 ? (e.mvHkd / totalMvHkd) * 100 : 0; });

    const sortedEq = applySort(enriched, state.sortState.eq, (e, k) => {
      if (['mvDisp','posPnlDisp','unrealizedDisp','realizedDisp','totalFeeDisp','todayPnlDisp','pct'].includes(k)) return Number(e[k] || 0);
      return e[k] || '';
    });

    if ($('equitySummaryGrid')) {
      const totalCard = dispCcy === 'DUAL'
        ? `${fmtHkd(totalMvHkd)} / ${fmtUsd(totalMvUsd)}`
        : fmtCcy(convertAmount(totalMvHkd, 'HKD', dispCcy, avgUsdFx), dispCcy);
      const hkCard = dispCcy === 'USD' ? fmtUsd(hkTotalUsd) : fmtHkd(hkTotalHkd);
      const usCard = dispCcy === 'HKD' ? fmtHkd(usTotalHkd) : `${fmtUsd(usTotalUsd)} (${fmtHkd(usTotalHkd)})`;
      $('equitySummaryGrid').innerHTML = [
        [`港股總市值 (${dispCcy === 'USD' ? 'USD' : 'HKD'})`, hkCard, ''],
        [`美股總市值 (${dispCcy === 'HKD' ? 'HKD' : 'USD/HKD'})`, usCard, ''],
        [`股票總市值 (${dispCcy === 'DUAL' ? 'HKD/USD' : dispCcy})`, totalCard, 'pos']
      ].map(([l, v, c]) => `<div class="card"><div class="kpi-label">${l}</div><div class="kpi-value ${c}">${v}</div></div>`).join('');
    }

    drawPie(
      'stockMarketPie',
      'stockMarketLegend',
      [
        { label: '港股', hkdValue: hkTotalHkd, dualText: fmtHkd(hkTotalHkd), convertedValue: convertAmount(hkTotalHkd, 'HKD', dispCcy, avgUsdFx) },
        { label: '美股', hkdValue: usTotalHkd, dualText: `${fmtUsd(usTotalUsd)} (${fmtHkd(usTotalHkd)})`, convertedValue: convertAmount(usTotalHkd, 'HKD', dispCcy, avgUsdFx) }
      ],
      it => dispCcy === 'DUAL' ? it.dualText : fmtCcy(it.convertedValue, dispCcy)
    );

    drawPie(
      'stockHoldingsPie',
      'stockHoldingsLegend',
      sortedEq.map(e => ({
        label: `${e.ticker || '未命名'} (${e.market})`,
        hkdValue: e.mvHkd,
        dualText: `${fmtCcy(e.nativeMv, e.nativeCcy)}${e.isUs ? ` (${fmtHkd(e.mvHkd)})` : ''}`,
        convertedValue: convertAmount(e.mvHkd, 'HKD', dispCcy, avgUsdFx)
      })),
      it => dispCcy === 'DUAL' ? it.dualText : fmtCcy(it.convertedValue, dispCcy)
    );

    if ($('equityRowsBody')) {
      $('equityRowsBody').innerHTML = sortedEq.map(e => {
        const isTradeDerived = e._origin === 'trade';
        const readonlyAttr = isTradeDerived ? 'readonly' : '';
        return `
          <tr class="clickable-row" draggable="true" data-drag-kind="e" data-row-id="${e.rowId}" data-ledger-key="${e.market}:${e.ticker}">
            <td class="sticky-col"><input type="text" style="width:74px" value="${e.ticker}" data-kind="e" data-id="${e.rowId}" data-f="ticker" ${readonlyAttr} /></td>
            <td><input type="text" style="width:110px" value="${e.name || state.quoteNames[e.ticker] || ''}" data-kind="e" data-id="${e.rowId}" data-f="name" /></td>
            <td class="drag-handle" title="拖曳排序">⋮⋮</td>
            <td><input type="text" list="brokerDatalist" style="width:82px" value="${e.broker || ''}" data-kind="e" data-id="${e.rowId}" data-f="broker" /></td>
            <td><select data-kind="e" data-id="${e.rowId}" data-f="market" ${readonlyAttr ? 'disabled' : ''}><option value="HK" ${!e.isUs?'selected':''}>HK</option><option value="US" ${e.isUs?'selected':''}>US</option></select></td>
            <td>${e.nativeCcy}</td>
            <td>${fmtCcy(e.mvDisp, e.rowFmtCcy)} / <input type="number" step="0.0001" inputmode="decimal" style="width:68px" value="${e.shares}" data-kind="e" data-id="${e.rowId}" data-f="shares" ${readonlyAttr} /></td>
            <td><input type="number" step="0.001" inputmode="decimal" style="width:72px" value="${e.price}" data-kind="e" data-id="${e.rowId}" data-f="price" /> / <input type="number" step="0.001" inputmode="decimal" style="width:72px" value="${e.avgCost}" data-kind="e" data-id="${e.rowId}" data-f="avgCost" ${readonlyAttr} /></td>
            <td class="${e.posPnlDisp>=0?'pos':'neg'}">${fmtCcy(e.posPnlDisp, e.rowFmtCcy)}</td>
            <td class="${e.unrealizedDisp>=0?'pos':'neg'}">${fmtCcy(e.unrealizedDisp, e.rowFmtCcy)}</td>
            <td class="${e.realizedDisp>=0?'pos':'neg'}">${fmtCcy(e.realizedDisp, e.rowFmtCcy)}</td>
            <td>${isTradeDerived ? `<span class="neg">${fmtCcy(e.totalFeeDisp, e.rowFmtCcy)}</span>` : `<input type="number" step="0.01" inputmode="decimal" style="width:76px" value="${e.manualTotalFee || 0}" data-kind="e" data-id="${e.rowId}" data-f="manualTotalFee" />`}</td>
            <td class="${e.todayPnlDisp>=0?'pos':'neg'}">${fmtCcy(e.todayPnlDisp, e.rowFmtCcy)}</td>
            <td>${e.pct.toFixed(1)}%</td>
            <td>${isTradeDerived ? '<span class="kpi-label">買賣連動</span>' : `<button type="button" class="secondary" data-del="e:${e.rowId}">移除</button>`}</td>
          </tr>
        `;
      }).join('');
    }

    if ($('tradeRowsBody')) {
      $('tradeRowsBody').innerHTML = dedupeTrades(state.trades).map(t => `
        <tr>
          <td><input type="date" value="${normalizeDateStr(t.date)}" data-kind="t" data-id="${t.rowId}" data-f="date" /></td>
          <td><input type="text" list="brokerDatalist" style="width:82px" value="${t.broker || ''}" data-kind="t" data-id="${t.rowId}" data-f="broker" /></td>
          <td><select data-kind="t" data-id="${t.rowId}" data-f="market"><option value="HK" ${t.market!=='US'?'selected':''}>HK</option><option value="US" ${t.market==='US'?'selected':''}>US</option></select></td>
          <td><input type="text" style="width:76px" value="${t.ticker || ''}" data-kind="t" data-id="${t.rowId}" data-f="ticker" /></td>
          <td><select data-kind="t" data-id="${t.rowId}" data-f="side"><option value="BUY" ${t.side==='BUY'?'selected':''}>BUY</option><option value="SELL" ${t.side==='SELL'?'selected':''}>SELL</option></select></td>
          <td><input type="number" step="0.0001" inputmode="decimal" style="width:80px" value="${t.qty || 0}" data-kind="t" data-id="${t.rowId}" data-f="qty" /></td>
          <td><input type="number" step="0.01" inputmode="decimal" style="width:80px" value="${t.price || 0}" data-kind="t" data-id="${t.rowId}" data-f="price" /></td>
          <td><input type="number" step="0.01" inputmode="decimal" style="width:76px" value="${t.fee || 0}" data-kind="t" data-id="${t.rowId}" data-f="fee" /></td>
          <td><button type="button" class="secondary" data-del="t:${t.rowId}">移除</button></td>
        </tr>
      `).join('');
    }

    if ($('dividendRowsBody')) {
      $('dividendRowsBody').innerHTML = dedupeDividends(state.dividends).map(d => {
        const type = String(d.type || 'CASH').toUpperCase();
        return `
        <tr>
          <td><input type="date" value="${normalizeDateStr(d.date)}" data-kind="v" data-id="${d.rowId}" data-f="date" /></td>
          <td><input type="text" list="brokerDatalist" style="width:82px" value="${d.broker || ''}" data-kind="v" data-id="${d.rowId}" data-f="broker" /></td>
          <td><select data-kind="v" data-id="${d.rowId}" data-f="market"><option value="HK" ${d.market!=='US'?'selected':''}>HK</option><option value="US" ${d.market==='US'?'selected':''}>US</option></select></td>
          <td><input type="text" style="width:76px" value="${d.ticker || ''}" data-kind="v" data-id="${d.rowId}" data-f="ticker" /></td>
          <td><select data-kind="v" data-id="${d.rowId}" data-f="type">
            <option value="CASH" ${type==='CASH'?'selected':''}>現金股息</option>
            <option value="SCRIP" ${type==='SCRIP'?'selected':''}>以股代息</option>
            <option value="BONUS" ${type==='BONUS'?'selected':''}>發紅股</option>
          </select></td>
          <td><select data-kind="v" data-id="${d.rowId}" data-f="ccy"><option value="HKD" ${d.ccy!=='USD'?'selected':''}>HKD</option><option value="USD" ${d.ccy==='USD'?'selected':''}>USD</option></select></td>
          <td><input type="number" step="0.01" inputmode="decimal" style="width:80px" value="${d.gross || 0}" data-kind="v" data-id="${d.rowId}" data-f="gross" ${type!=='CASH'?'disabled':''} /></td>
          <td><input type="number" step="0.0001" inputmode="decimal" style="width:80px" value="${d.sharesIssued || 0}" data-kind="v" data-id="${d.rowId}" data-f="sharesIssued" ${type==='CASH'?'disabled':''} /></td>
          <td><input type="number" step="0.001" inputmode="decimal" style="width:80px" value="${type==='BONUS' ? 0 : (d.convPrice || 0)}" data-kind="v" data-id="${d.rowId}" data-f="convPrice" ${type!=='SCRIP'?'disabled':''} /></td>
          <td><input type="number" step="0.01" inputmode="decimal" style="width:72px" value="${d.fee || 0}" data-kind="v" data-id="${d.rowId}" data-f="fee" /></td>
          <td><strong>${type==='CASH' ? fmtNum(Number(d.gross || 0) - Number(d.fee || 0)) : '—'}</strong></td>
          <td><input type="text" style="width:100px" placeholder="備註" value="${d.note || ''}" data-kind="v" data-id="${d.rowId}" data-f="note" /></td>
          <td><button type="button" class="secondary" data-del="v:${d.rowId}">移除</button></td>
        </tr>`;
      }).join('');
    }

    renderStockLedgerPanel();
  }

  function buildScheduleSegmentsText(schedule, ratio1, p1Name, p2Name) {
    if (!Array.isArray(schedule) || !schedule.length) return '';
    const r1 = ratio1 / 100;
    const r2 = (100 - ratio1) / 100;
    const segments = [];
    schedule.forEach((row, idx) => {
      const payment = Number(row.payment || 0);
      const period = row.period || (idx + 1);
      const prev = segments[segments.length - 1];
      if (prev && Math.abs(prev.payment - payment) < 0.01) {
        prev.end = period;
      } else {
        segments.push({ start: period, end: period, payment });
      }
    });
    if (segments.length === 1) {
      const p = segments[0].payment;
      return `按目前比例計算的每月預計還款額：${p1Name} ${fmtHkd(p * r1)} / ${p2Name} ${fmtHkd(p * r2)}（每月總額 ${fmtHkd(p)}）`;
    }
    const parts = segments.map(s => {
      const range = s.start === s.end ? `第 ${s.start} 期` : `第 ${s.start} 到 ${s.end} 期`;
      return `${range}供款額為 ${fmtHkd(s.payment)}（${p1Name} ${fmtHkd(s.payment * r1)} / ${p2Name} ${fmtHkd(s.payment * r2)}）`;
    });
    return `各期供款額不同：${parts.join('；')}`;
  }

  function renderPropertySummaryAndContribution() {
    const pv = Number($('propertyVal')?.value || 0);
    const ltv = Math.min(100, Math.max(0, Number($('mortgageLtv')?.value ?? state.propCfg.ltv ?? 80)));
    state.propCfg.ltv = ltv;
    const loanPrincipalTotal = pv * (ltv / 100);

    const p1DownPrin = Number(state.propCfg.payer1DownPrincipal || 0);
    const p2DownPrin = Number(state.propCfg.payer2DownPrincipal || 0);
    const totalDownPrin = p1DownPrin + p2DownPrin;

    const p1DownMisc = Number(state.propCfg.payer1DownMisc || 0);
    const p2DownMisc = Number(state.propCfg.payer2DownMisc || 0);
    const totalDownMisc = p1DownMisc + p2DownMisc;

    const p1DownTotal = p1DownPrin + p1DownMisc;
    const p2DownTotal = p2DownPrin + p2DownMisc;
    const totalDownAll = p1DownTotal + p2DownTotal;

    const p1Rebate = Number(state.propCfg.payer1Rebate || 0);
    const p2Rebate = Number(state.propCfg.payer2Rebate || 0);
    const totalRebate = p1Rebate + p2Rebate;

    const cutoff = normalizeDateStr($('snapDate')?.value) || localDateStr();
    const c = computeMortgageContributions(cutoff);

    if ($('totalDownPrincipal')) $('totalDownPrincipal').textContent = fmtHkd(totalDownPrin);
    if ($('totalDownMisc')) $('totalDownMisc').textContent = fmtHkd(totalDownMisc);
    if ($('payer1DownTotal')) $('payer1DownTotal').textContent = fmtHkd(p1DownTotal);
    if ($('payer2DownTotal')) $('payer2DownTotal').textContent = fmtHkd(p2DownTotal);
    if ($('totalDownAll')) $('totalDownAll').textContent = fmtHkd(totalDownAll);
    if ($('totalRebate')) $('totalRebate').textContent = fmtHkd(totalRebate);
    if ($('payer1ActualDown')) $('payer1ActualDown').textContent = fmtHkd(c.p1ActualDown);
    if ($('payer2ActualDown')) $('payer2ActualDown').textContent = fmtHkd(c.p2ActualDown);
    if ($('totalActualDown')) $('totalActualDown').textContent = fmtHkd(c.totalActualDown);

    if ($('payer1CumPayment')) $('payer1CumPayment').textContent = fmtHkd(c.p1CumPayment);
    if ($('payer2CumPayment')) $('payer2CumPayment').textContent = fmtHkd(c.p2CumPayment);
    if ($('totalCumPayment')) $('totalCumPayment').textContent = fmtHkd(c.totalCumPayment);

    if ($('payer1CumPrincipal')) $('payer1CumPrincipal').textContent = fmtHkd(c.p1CumPrincipal);
    if ($('payer2CumPrincipal')) $('payer2CumPrincipal').textContent = fmtHkd(c.p2CumPrincipal);
    if ($('totalCumPrincipal')) $('totalCumPrincipal').textContent = fmtHkd(c.totalCumPrincipal);

    if ($('payer1CumInterest')) $('payer1CumInterest').textContent = fmtHkd(c.p1CumInterest);
    if ($('payer2CumInterest')) $('payer2CumInterest').textContent = fmtHkd(c.p2CumInterest);
    if ($('totalCumInterest')) $('totalCumInterest').textContent = fmtHkd(c.totalCumInterest);

    if ($('payer1TotalSpent')) $('payer1TotalSpent').textContent = fmtHkd(c.p1TotalSpent);
    if ($('payer2TotalSpent')) $('payer2TotalSpent').textContent = fmtHkd(c.p2TotalSpent);
    if ($('totalSpentAll')) $('totalSpentAll').textContent = fmtHkd(c.totalSpent);

    const totalSchedInterest = state.propCfg.schedule.reduce((s, r) => s + Number(r.interest || 0), 0);
    const remainingInterest = Math.max(0, totalSchedInterest - c.totalCumInterest);

    const latestPayment = state.propCfg.payments[state.propCfg.payments.length - 1];
    const closingBal = latestPayment && Number(latestPayment.closingBalance || 0) > 0
      ? Number(latestPayment.closingBalance)
      : Math.max(0, loanPrincipalTotal - c.totalCumPrincipal);

    if ($('mortgageDebt')) $('mortgageDebt').value = closingBal.toFixed(0);

    if ($('scheduleStatusBadge')) {
      $('scheduleStatusBadge').textContent = state.propCfg.schedule.length
        ? `已抓取 ${state.propCfg.schedule.length} 期還款表`
        : '尚未抓取還款表';
    }

    if ($('propertySummaryGrid')) {
      $('propertySummaryGrid').innerHTML = [
        ['樓價 / 估值 (HK$)', fmtHkd(pv), ''],
        ['貸款本金總額 (HK$)', fmtHkd(loanPrincipalTotal), ''],
        ['全期利息（還款表加總）', fmtHkd(totalSchedInterest), 'neg'],
        ['累計償還本金（供款紀錄）', fmtHkd(c.totalCumPrincipal), 'pos'],
        ['剩餘利息（全期-已償還利息）', fmtHkd(remainingInterest), 'neg'],
        ['本人計入淨資產（供款人1累計總支出）', fmtHkd(c.p1TotalSpent), 'pos']
      ].map(([l, v, cTxt]) => `<div class="card"><div class="kpi-label">${l}</div><div class="kpi-value ${cTxt}">${v}</div></div>`).join('');
    }

    const p1Name = state.propCfg.payer1Name || '自己';
    const p2Name = state.propCfg.payer2Name || '另一人';
    if ($('thPayer1Amt')) $('thPayer1Amt').textContent = `${p1Name}供款`;
    if ($('thPayer2Amt')) $('thPayer2Amt').textContent = `${p2Name}供款`;

    const grand = c.totalSpent;
    const p1Pct = grand > 0 ? (c.p1TotalSpent / grand) * 100 : 50;
    const p2Pct = grand > 0 ? (c.p2TotalSpent / grand) * 100 : 50;

    if ($('contributionSummaryGrid')) {
      $('contributionSummaryGrid').innerHTML = [
        [`${p1Name} 累計總支出`, `${fmtHkd(c.p1TotalSpent)} (${p1Pct.toFixed(1)}%)`, ''],
        [`${p2Name} 累計總支出`, `${fmtHkd(c.p2TotalSpent)} (${p2Pct.toFixed(1)}%)`, ''],
        ['實際供款比例（供款紀錄）', `${c.actualRatio1.toFixed(1)}% : ${c.actualRatio2.toFixed(1)}%`, '']
      ].map(([l, v, cTxt]) => `<div class="card"><div class="kpi-label">${l}</div><div class="kpi-value ${cTxt}">${v}</div></div>`).join('');
    }

    const ratio1 = Number(state.propCfg.ratioPayer1 ?? 50);
    const ratio2 = 100 - ratio1;
    const avgMonthlyPayment = state.propCfg.schedule.length
      ? Number(state.propCfg.schedule[0].payment || 0)
      : (state.propCfg.payments.length ? Number(state.propCfg.payments[state.propCfg.payments.length - 1].payment || 0) : 0);

    if ($('sliderPayer1Label')) $('sliderPayer1Label').textContent = `${p1Name}：${ratio1}%（${fmtHkd(avgMonthlyPayment * ratio1 / 100)}/月）`;
    if ($('sliderPayer2Label')) $('sliderPayer2Label').textContent = `${p2Name}：${ratio2}%（${fmtHkd(avgMonthlyPayment * ratio2 / 100)}/月）`;
    if ($('contribRatioSlider') && document.activeElement !== $('contribRatioSlider')) $('contribRatioSlider').value = ratio1;

    if ($('sliderMonthlyEstimate')) {
      $('sliderMonthlyEstimate').textContent = state.propCfg.schedule.length
        ? buildScheduleSegmentsText(state.propCfg.schedule, ratio1, p1Name, p2Name)
        : `按目前比例計算的每月預計還款額：${p1Name} ${fmtHkd(avgMonthlyPayment * ratio1 / 100)} / ${p2Name} ${fmtHkd(avgMonthlyPayment * ratio2 / 100)}`;
    }

    const diff = c.p1TotalSpent - c.p2TotalSpent;
    const monthlyDelta = avgMonthlyPayment * ((ratio1 - ratio2) / 100);
    const projEl = $('balanceProjectionText');
    if (projEl) {
      if (Math.abs(diff) < 1) {
        projEl.textContent = '目前雙方 Contribution 已達 50:50 平衡。';
        projEl.className = 'projection-note pos';
      } else if (avgMonthlyPayment <= 0) {
        projEl.textContent = '請先抓取還款表或新增一筆供款紀錄以估算每月還款額。';
        projEl.className = 'projection-note';
      } else if ((diff > 0 && monthlyDelta >= 0) || (diff < 0 && monthlyDelta <= 0)) {
        projEl.textContent = '無法平衡：按目前拉桿比例，雙方差距將會持續擴大或維持不變。';
        projEl.className = 'projection-note neg';
      } else {
        const months = Math.ceil(Math.abs(diff) / Math.abs(monthlyDelta));
        const targetDt = new Date();
        targetDt.setMonth(targetDt.getMonth() + months);
        projEl.textContent = `預計約 ${months} 個月後（${targetDt.getFullYear()}年${targetDt.getMonth() + 1}月）達至 50:50 平衡。`;
        projEl.className = 'projection-note pos';
      }
    }
  }

  function renderMortgagePaymentsTable() {
    if (!$('mortgagePaymentsBody')) return;
    $('mortgagePaymentsBody').innerHTML = state.propCfg.payments.map(p => `
      <tr>
        <td><input type="date" value="${normalizeDateStr(p.date)}" data-pkind="mp" data-id="${p.rowId}" data-f="date" /></td>
        <td><input type="number" step="1" inputmode="numeric" style="width:62px" value="${p.period ?? ''}" data-pkind="mp" data-id="${p.rowId}" data-f="period" /></td>
        <td><input type="text" style="width:80px" placeholder="例: 2.73%" value="${formatRatePercent(p.annualRate)}" data-pkind="mp" data-id="${p.rowId}" data-f="annualRate" /></td>
        <td><input type="number" step="0.01" inputmode="decimal" style="width:104px" value="${p.openingBalance ?? ''}" data-pkind="mp" data-id="${p.rowId}" data-f="openingBalance" /></td>
        <td><input type="number" step="0.01" inputmode="decimal" style="width:98px" value="${p.payment ?? ''}" data-pkind="mp" data-id="${p.rowId}" data-f="payment" /></td>
        <td><input type="number" step="0.01" inputmode="decimal" style="width:92px" value="${p.interest ?? ''}" data-pkind="mp" data-id="${p.rowId}" data-f="interest" /></td>
        <td><input type="number" step="0.01" inputmode="decimal" style="width:92px" value="${p.principal ?? ''}" data-pkind="mp" data-id="${p.rowId}" data-f="principal" /></td>
        <td><input type="number" step="0.01" inputmode="decimal" style="width:104px" value="${p.closingBalance ?? ''}" data-pkind="mp" data-id="${p.rowId}" data-f="closingBalance" /></td>
        <td><input type="number" step="0.01" inputmode="decimal" style="width:96px" value="${p.payer1Amt ?? ''}" data-pkind="mp" data-id="${p.rowId}" data-f="payer1Amt" /></td>
        <td><input type="number" step="0.01" inputmode="decimal" style="width:96px" value="${p.payer2Amt ?? ''}" data-pkind="mp" data-id="${p.rowId}" data-f="payer2Amt" /></td>
        <td><button type="button" class="secondary" data-del="mp:${p.rowId}">移除</button></td>
      </tr>
    `).join('');
  }

  function renderPropertyView() {
    renderPropertySummaryAndContribution();
    renderMortgagePaymentsTable();
  }

  function renderOverview() {
    const mode = $('globalModeSelect')?.value || 'include_equity';
    const dispCcy = state.equityDisplayCcy;
    const usdFx = getDefaultUsdFx();
    const overviewCcy = dispCcy === 'USD' ? 'USD' : 'HKD';

    if ($('lineModeLabel')) $('lineModeLabel').textContent = MODE_LABELS[mode];
    if ($('pieModeLabel')) $('pieModeLabel').textContent = MODE_LABELS[mode];
    if ($('lineYAxisLabel')) $('lineYAxisLabel').textContent = `Y 軸：淨資產（${overviewCcy}）`;

    const latest = collectSnapshot();
    const prev = state.snapshots.length > 1 ? state.snapshots[state.snapshots.length - 2] : null;
    const lm = getModeMetrics(latest, mode);
    const pm = prev ? getModeMetrics(prev, mode) : null;
    const growth = pm && pm.netWorth !== 0 ? (((lm.netWorth - pm.netWorth) / Math.abs(pm.netWorth)) * 100).toFixed(2) + '%' : '—';

    if ($('kpiGrid')) {
      const stockKpi = dispCcy === 'DUAL'
        ? `${fmtHkd(latest.equitiesVal)} / ${fmtUsd(convertAmount(latest.equitiesVal, 'HKD', 'USD', usdFx))}`
        : fmtCcy(convertAmount(latest.equitiesVal, 'HKD', overviewCcy, usdFx), overviewCcy);
      const hkUsKpi = `${fmtHkd(latest.equitiesHkVal)} / ${fmtUsd(latest.equitiesUsValUsd)} (${fmtHkd(latest.equitiesUsVal)})`;

      $('kpiGrid').innerHTML = [
        ['最新淨資產', fmtCcy(convertAmount(lm.netWorth, 'HKD', overviewCcy, usdFx), overviewCcy), lm.netWorth >= 0 ? 'pos' : 'neg'],
        ['總資產', fmtCcy(convertAmount(lm.totalAssets, 'HKD', overviewCcy, usdFx), overviewCcy), ''],
        ['總負債', fmtCcy(convertAmount(lm.totalLiabilities, 'HKD', overviewCcy, usdFx), overviewCcy), 'neg'],
        ['按月增長', growth, ''],
        ['股票現值（HK+US）', stockKpi, ''],
        ['港股 / 美股現值', hkUsKpi, ''],
        ['本人計入物業權益', fmtCcy(convertAmount(latest.ownPropVal, 'HKD', overviewCcy, usdFx), overviewCcy), ''],
        ['債券資產', fmtCcy(convertAmount(latest.bondsVal, 'HKD', overviewCcy, usdFx), overviewCcy), '']
      ].map(([l, v, c]) => `<div class="card"><div class="kpi-label">${l}</div><div class="kpi-value ${c}">${v}</div></div>`).join('');
    }

    const lc = $('lineChart');
    if (lc) {
      const lctx = lc.getContext('2d');
      lctx.clearRect(0, 0, lc.width, lc.height);
      if (state.snapshots.length) {
        const padL = 74, padR = 20, padT = 18, padB = 34;
        const w = lc.width - padL - padR, h = lc.height - padT - padB;
        const vals = state.snapshots.map(s => convertAmount(getModeMetrics(s, mode).netWorth, 'HKD', overviewCcy, usdFx));
        const min = Math.min(...vals, 0), max = Math.max(...vals, 1), span = max - min || 1;
        lctx.strokeStyle = '#64748b';
        lctx.beginPath(); lctx.moveTo(padL, padT); lctx.lineTo(padL, padT + h); lctx.lineTo(padL + w, padT + h); lctx.stroke();

        lctx.fillStyle = '#475569';
        lctx.font = '11px sans-serif';
        lctx.fillText(fmtCcy(max, overviewCcy), 4, padT + 10);
        lctx.fillText(fmtCcy(min, overviewCcy), 4, padT + h);
        lctx.fillText(normalizeDateStr(state.snapshots[0].snapDate), padL, lc.height - 8);
        if (state.snapshots.length > 1) {
          const lastLbl = normalizeDateStr(state.snapshots[state.snapshots.length - 1].snapDate);
          lctx.fillText(lastLbl, Math.max(padL + 90, lc.width - padR - 72), lc.height - 8);
        }

        lctx.strokeStyle = '#2563eb'; lctx.lineWidth = 2.5; lctx.beginPath();
        state.snapshots.forEach((s, i) => {
          const v = convertAmount(getModeMetrics(s, mode).netWorth, 'HKD', overviewCcy, usdFx);
          const x = padL + (state.snapshots.length === 1 ? w / 2 : (i / (state.snapshots.length - 1)) * w);
          const y = padT + h - ((v - min) / span) * h;
          if (i === 0) lctx.moveTo(x, y); else lctx.lineTo(x, y);
        });
        lctx.stroke();
      }
    }

    const pieItems = [
      { label: '港元活期', hkdValue: latest.hkdSav, dualText: fmtHkd(latest.hkdSav) },
      { label: '港元定期', hkdValue: latest.hkdTd, dualText: fmtHkd(latest.hkdTd) },
      { label: '外幣活期', hkdValue: latest.fxSav, dualText: fmtHkd(latest.fxSav) },
      { label: '外幣定期', hkdValue: latest.fxTd, dualText: fmtHkd(latest.fxTd) },
      { label: '券商現金', hkdValue: latest.brokerCashHkd, dualText: fmtHkd(latest.brokerCashHkd) },
      { label: '港股', hkdValue: latest.equitiesHkVal, dualText: fmtHkd(latest.equitiesHkVal) },
      { label: '美股', hkdValue: latest.equitiesUsVal, dualText: `${fmtUsd(latest.equitiesUsValUsd)} (${fmtHkd(latest.equitiesUsVal)})` },
      { label: '債券', hkdValue: latest.bondsVal, dualText: fmtHkd(latest.bondsVal) }
    ];
    if (mode !== 'exclude_property') {
      const pv = Number(latest.ownPropVal || 0);
      pieItems.push({ label: '物業（本人累計總支出）', hkdValue: pv, dualText: fmtHkd(pv) });
    }
    drawPie('pieChart', 'pieLegend', pieItems, it => dispCcy === 'DUAL' ? it.dualText : fmtCcy(convertAmount(it.hkdValue, 'HKD', overviewCcy, usdFx), overviewCcy));

    const currentSnapDate = normalizeDateStr($('snapDate')?.value);
    if ($('snapshotPicker')) {
      $('snapshotPicker').innerHTML = '<option value="">選擇快照載入...</option>' + state.snapshots.map(s => {
        const dStr = normalizeDateStr(s.snapDate);
        return `<option value="${dStr}" ${dStr === currentSnapDate ? 'selected' : ''}>${dStr}</option>`;
      }).join('');
    }
    if ($('historyBody')) {
      $('historyBody').innerHTML = [...state.snapshots].reverse().map(s => {
        const dStr = normalizeDateStr(s.snapDate);
        const m = getModeMetrics(s, mode);
        return `<tr><td>${dStr}</td><td>${fmtHkd(s.cashTotal)}</td><td>${fmtHkd(s.equitiesHkVal)}</td><td>${fmtUsd(s.equitiesUsValUsd)}</td><td>${fmtHkd(s.bondsVal)}</td><td>${fmtHkd(s.propertyVal)}</td><td>${fmtHkd(s.mortgageDebt)}</td><td>${fmtHkd(s.cardDebt)}</td><td>${fmtHkd(m.totalAssets)}</td><td>${fmtHkd(m.totalLiabilities)}</td><td><strong>${fmtHkd(m.netWorth)}</strong></td><td class="no-print"><button type="button" class="secondary" data-load="${dStr}">編輯</button> <button type="button" class="danger" data-del-snap="${dStr}">刪除</button></td></tr>`;
      }).join('');
    }
  }

  function renderAll() {
    renderFilters();
    renderOverview();
    renderBankView();
    renderCardsView();
    renderStocksView();
    renderPropertyView();
  }

  function switchView(viewName) {
    if (!viewName) return;
    state.activeView = viewName;
    document.querySelectorAll('#mainTabs button').forEach(b => b.classList.toggle('active-tab', b.dataset.view === viewName));
    document.querySelectorAll('.view-panel').forEach(p => p.classList.toggle('active', p.id === `view-${viewName}`));
    if (window.matchMedia('(max-width: 900px)').matches) toggleDrawer(false);
  }

  function collectSnapshot() {
    const dStr = normalizeDateStr($('snapDate')?.value) || localDateStr();
    const ownPropVal = getOwnPropertyContribution(dStr);
    return computeSnapshot({
      snapDate: dStr,
      propertyVal: Number($('propertyVal')?.value || 0),
      ownPropVal,
      bondsVal: Number($('bondsVal')?.value || 0),
      mortgageDebt: Number($('mortgageDebt')?.value || 0),
      notes: '',
      deposits: dedupeDeposits(state.deposits.map(d => ({ ...d, balance: Number(d.balance || 0), closing: Number(d.balance || 0), amount: Number(d.balance || 0) }))),
      cards: dedupeCards(state.cards.map(c => {
        const paid = isTruthy(c.paid);
        const dueDate = normalizeDateStr(c.dueDate);
        const repayDate = paid ? (normalizeDateStr(c.repayDate || '') || dStr) : '';
        return { ...c, dueDate, repayDate, paid };
      })),
      brokerCash: dedupeBrokerCash(state.brokerCash),
      equities: dedupeEquities(state.equities.map(e => ({ ...e, ticker: String(e.ticker || '').trim().toUpperCase(), manualTotalFee: Number(e.manualTotalFee || 0) }))),
      trades: dedupeTrades(state.trades.map(t => ({ ...t, date: normalizeDateStr(t.date), ticker: String(t.ticker || '').trim().toUpperCase() }))),
      dividends: dedupeDividends(state.dividends.map(v => ({
        ...v,
        date: normalizeDateStr(v.date),
        market: String(v.market || 'HK').toUpperCase(),
        ticker: String(v.ticker || '').trim().toUpperCase(),
        type: String(v.type || 'CASH').toUpperCase()
      })))
    });
  }

  async function saveAndSync() {
    savePropCfg();
    const snap = collectSnapshot();
    const idx = state.snapshots.findIndex(x => normalizeDateStr(x.snapDate) === snap.snapDate);
    if (idx >= 0) state.snapshots[idx] = snap; else state.snapshots.push(snap);
    state.snapshots.sort((a, b) => normalizeDateStr(a.snapDate).localeCompare(normalizeDateStr(b.snapDate)));
    safeStorageSet(STORAGE_KEY, JSON.stringify(state.snapshots));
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
        body: JSON.stringify({
          action: 'syncAll',
          snapshot: snap,
          deposits: snap.deposits,
          cards: snap.cards,
          brokerCash: snap.brokerCash,
          equities: snap.equities,
          trades: snap.trades,
          dividends: snap.dividends,
          mortgageSchedule: state.propCfg.schedule,
          mortgagePayments: state.propCfg.payments,
          mortgageConfig: {
            ltv: state.propCfg.ltv,
            payer1Name: state.propCfg.payer1Name,
            payer2Name: state.propCfg.payer2Name,
            payer1DownPrincipal: state.propCfg.payer1DownPrincipal,
            payer1DownMisc: state.propCfg.payer1DownMisc,
            payer1Rebate: state.propCfg.payer1Rebate,
            payer2DownPrincipal: state.propCfg.payer2DownPrincipal,
            payer2DownMisc: state.propCfg.payer2DownMisc,
            payer2Rebate: state.propCfg.payer2Rebate,
            ratioPayer1: state.propCfg.ratioPayer1
          }
        })
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok || data.ok === false) throw new Error(data.error || `HTTP ${res.status}`);
      setSyncBadge('已同步');
      setStatus(`已覆蓋同步 ${snap.snapDate} 快照。`);
    } catch (err) {
      setSyncBadge('同步失敗');
      setStatus(`同步失敗：${err.message}`);
    }
  }

  async function deleteSnapshotByDate(dStr, btnEl) {
    const d = normalizeDateStr(dStr);
    if (!d) return;
    if (state.pendingDeleteDate !== d) {
      state.pendingDeleteDate = d;
      if (btnEl) btnEl.textContent = `再按確認刪除 ${d}`;
      setStatus(`請在 3 秒內再按一次刪除鍵以確認刪除 ${d} 快照、明細及後台按揭設定。`);
      clearTimeout(state.pendingDeleteTimer);
      state.pendingDeleteTimer = setTimeout(() => {
        state.pendingDeleteDate = '';
        if (btnEl && btnEl.id === 'globalDeleteSnapBtn') btnEl.textContent = '刪除此快照';
        else if (btnEl) btnEl.textContent = '刪除';
      }, 3000);
      return;
    }

    clearTimeout(state.pendingDeleteTimer);
    state.pendingDeleteDate = '';
    if (btnEl && btnEl.id === 'globalDeleteSnapBtn') btnEl.textContent = '刪除此快照';

    const prevSnapshots = [...state.snapshots];
    const prevPropCfg = JSON.parse(JSON.stringify(state.propCfg));

    state.snapshots = state.snapshots.filter(x => normalizeDateStr(x.snapDate) !== d);
    state.propCfg = defaultPropCfg();
    savePropCfg();
    applyPropCfgToInputs();
    safeStorageSet(STORAGE_KEY, JSON.stringify(state.snapshots));
    renderAll();

    if (state.apiUrl) {
      try {
        setSyncBadge('刪除中...');
        const res = await fetch(state.apiUrl, {
          method: 'POST',
          headers: { 'Content-Type': 'text/plain;charset=utf-8' },
          body: JSON.stringify({ action: 'deleteSnapshot', snapDate: d, clearMortgage: true })
        });
        const data = await res.json().catch(() => ({}));
        if (!res.ok || data.ok !== true) throw new Error(data.error || `HTTP ${res.status}`);
        setSyncBadge('已同步');
        setStatus(`已同步刪除 ${d} 快照、明細並清空按揭設定。`);
      } catch (err) {
        state.snapshots = prevSnapshots;
        state.propCfg = prevPropCfg;
        savePropCfg();
        applyPropCfgToInputs();
        safeStorageSet(STORAGE_KEY, JSON.stringify(state.snapshots));
        renderAll();
        setSyncBadge('刪除失敗');
        setStatus(`雲端刪除失敗（已還原）：${err.message}`);
      }
    } else {
      setStatus(`已從本機刪除 ${d} 快照並清空按揭設定。`);
    }
  }

  function applyPropCfgToInputs() {
    if ($('mortgageLtv')) $('mortgageLtv').value = state.propCfg.ltv ?? 80;
    if ($('payer1Name')) $('payer1Name').value = state.propCfg.payer1Name || '自己';
    if ($('payer2Name')) $('payer2Name').value = state.propCfg.payer2Name || '另一人';
    if ($('payer1DownPrincipal')) $('payer1DownPrincipal').value = state.propCfg.payer1DownPrincipal || 0;
    if ($('payer1DownMisc')) $('payer1DownMisc').value = state.propCfg.payer1DownMisc || 0;
    if ($('payer1Rebate')) $('payer1Rebate').value = state.propCfg.payer1Rebate || 0;
    if ($('payer2DownPrincipal')) $('payer2DownPrincipal').value = state.propCfg.payer2DownPrincipal || 0;
    if ($('payer2DownMisc')) $('payer2DownMisc').value = state.propCfg.payer2DownMisc || 0;
    if ($('payer2Rebate')) $('payer2Rebate').value = state.propCfg.payer2Rebate || 0;
  }

  async function pullFromSheet(silent = false) {
    if (!state.apiUrl) {
      if (!silent) setStatus('請先填寫 Google Apps Script Web App URL。');
      return;
    }
    if (state.isPulling) return;
    state.isPulling = true;
    try {
      setSyncBadge('讀取中...');
      const res = await fetch(`${state.apiUrl}?action=bootstrap`);
      const data = await res.json();
      const mapByDate = arr => {
        const m = {};
        (arr || []).forEach(r => {
          const k = normalizeDateStr(r.snapDate);
          m[k] = m[k] || [];
          m[k].push({ ...r, snapDate: k, rowId: r.rowId || uid(), ticker: String(r.ticker || '') });
        });
        return m;
      };
      const depM = mapByDate(data.deposits), cardM = mapByDate(data.cards), bcM = mapByDate(data.brokerCash), eqM = mapByDate(data.equities), trM = mapByDate(data.trades), dvM = mapByDate(data.dividends);
      const snapMap = new Map();
      (data.snapshots || []).forEach(s => {
        const d = normalizeDateStr(s.snapDate);
        snapMap.set(d, computeSnapshot({
          ...s, snapDate: d,
          deposits: depM[d] || [], cards: cardM[d] || [], brokerCash: bcM[d] || [],
          equities: eqM[d] || [], trades: trM[d] || [], dividends: dvM[d] || []
        }));
      });
      state.snapshots = [...snapMap.values()].sort((a, b) => normalizeDateStr(a.snapDate).localeCompare(normalizeDateStr(b.snapDate)));
      const latest = state.snapshots[state.snapshots.length - 1];
      if (latest) {
        if ($('snapDate')) $('snapDate').value = latest.snapDate;
        if ($('propertyVal')) $('propertyVal').value = latest.propertyVal || 0;
        if ($('bondsVal')) $('bondsVal').value = latest.bondsVal || 0;
        if ($('mortgageDebt')) $('mortgageDebt').value = latest.mortgageDebt || 0;
        state.deposits = dedupeDeposits(latest.deposits);
        state.cards = dedupeCards(latest.cards);
        state.brokerCash = dedupeBrokerCash(latest.brokerCash);
        state.equities = dedupeEquities(latest.equities);
        state.trades = dedupeTrades(latest.trades);
        state.dividends = dedupeDividends(latest.dividends);
      }
      if (Array.isArray(data.mortgageSchedule)) {
        state.propCfg.schedule = data.mortgageSchedule.map(r => ({
          ...r,
          dueDate: normalizeDateStr(r.dueDate),
          annualRate: formatRatePercent(r.annualRate)
        }));
      }
      if (Array.isArray(data.mortgagePayments)) {
        state.propCfg.payments = data.mortgagePayments.map(p => ({
          ...p,
          rowId: p.rowId || uid(),
          date: normalizeDateStr(p.date),
          annualRate: formatRatePercent(p.annualRate)
        }));
      }
      if (data.mortgageConfig && typeof data.mortgageConfig === 'object') {
        state.propCfg = {
          ...state.propCfg,
          ...data.mortgageConfig
        };
        applyPropCfgToInputs();
      }
      savePropCfg();
      safeStorageSet(STORAGE_KEY, JSON.stringify(state.snapshots));
      await fetchHkHolidays(true);
      await fetchHkdToUsdRate();
      renderAll();
      setSyncBadge('已同步');
      setStatus(`已從雲端讀取 ${state.snapshots.length} 筆快照。`);
    } catch (err) {
      setSyncBadge('讀取失敗');
      if (!silent) setStatus(`讀取失敗：${err.message}`);
    } finally {
      state.isPulling = false;
    }
  }

  async function fetchHkHolidays(silent = true) {
    if (!state.apiUrl) {
      if (!silent) setStatus('未設定 Web App URL，沿用本機快取的香港公眾假期。');
      return;
    }
    const year = (normalizeDateStr($('snapDate')?.value) || localDateStr()).slice(0, 4);
    try {
      const res = await fetch(`${state.apiUrl}?action=hkHolidays&year=${encodeURIComponent(year)}`);
      const data = await res.json();
      if (data && data.ok && Array.isArray(data.dates) && data.dates.length) {
        const merged = new Set([...state.hkHolidays, ...data.dates.map(d => normalizeDateStr(d)).filter(Boolean)]);
        state.hkHolidays = merged;
        safeStorageSet(HOLIDAY_CACHE_KEY, JSON.stringify({ updatedAt: localDateStr(), dates: [...merged] }));
        if (!silent) setStatus(`已更新香港公眾假期（${year} 年共 ${data.dates.length} 日）。`);
      }
    } catch (err) {
      if (!silent) setStatus(`更新香港公眾假期失敗（沿用本機快取）：${err.message}`);
    }
  }

  async function queryPublicFxFallback(from, to, dateStr) {
    const f = String(from || 'USD').toUpperCase();
    const t = String(to || 'HKD').toUpperCase();
    const d = normalizeDateStr(dateStr) || localDateStr();
    const today = localDateStr();

    try {
      const url = d < today
        ? `https://api.frankfurter.app/${d}?from=${encodeURIComponent(f)}&to=${encodeURIComponent(t)}`
        : `https://api.frankfurter.app/latest?from=${encodeURIComponent(f)}&to=${encodeURIComponent(t)}`;
      const res = await fetch(url);
      if (res.ok) {
        const data = await res.json();
        const rate = Number(data?.rates?.[t]);
        const effDate = normalizeDateStr(data?.date || d) || d;
        if (isFinite(rate) && rate > 0) {
          return { ok: true, rate, effectiveDate: effDate, fallback: effDate !== d, source: 'public_frankfurter' };
        }
      }
    } catch {}

    try {
      const res = await fetch(`https://open.er-api.com/v6/latest/${encodeURIComponent(f)}`);
      if (res.ok) {
        const data = await res.json();
        const rate = Number(data?.rates?.[t]);
        if (data?.result === 'success' && isFinite(rate) && rate > 0) {
          return { ok: true, rate, effectiveDate: today, fallback: d < today, source: 'public_er_api' };
        }
      }
    } catch {}

    return { ok: false, rate: 0, effectiveDate: d, fallback: false, source: 'none' };
  }

  async function queryFxWithFallback(from, to, dateStr) {
    const f = String(from || 'USD').toUpperCase();
    const t = String(to || 'HKD').toUpperCase();
    const d = normalizeDateStr(dateStr) || localDateStr();
    if (f === t) return { ok: true, rate: 1, effectiveDate: d, fallback: false, source: 'same' };

    if (state.apiUrl) {
      try {
        const res = await fetch(`${state.apiUrl}?action=fxRate&from=${encodeURIComponent(f)}&to=${encodeURIComponent(t)}&date=${encodeURIComponent(d)}`);
        const data = await res.json();
        const rawRate = Number(data?.rate);
        if (data && data.ok && isFinite(rawRate) && rawRate > 0) {
          const effDate = normalizeDateStr(data.effectiveDate || d) || d;
          saveFxCacheEntry(f, t, effDate, rawRate);
          if (effDate !== d) saveFxCacheEntry(f, t, d, rawRate);
          return { ok: true, rate: rawRate, effectiveDate: effDate, fallback: Boolean(data.fallback), source: data.source || 'api' };
        }
      } catch {}
    }

    const pub = await queryPublicFxFallback(f, t, d);
    if (pub.ok && pub.rate > 0) {
      saveFxCacheEntry(f, t, pub.effectiveDate, pub.rate);
      if (pub.effectiveDate !== d) saveFxCacheEntry(f, t, d, pub.rate);
      return pub;
    }

    const cached = getCachedFxRate(f, t, d);
    if (cached && cached.rate > 0) {
      return { ok: true, rate: cached.rate, effectiveDate: cached.date, fallback: cached.source !== 'cache_exact', source: cached.source };
    }

    if (f === 'USD' && t === 'HKD') {
      return { ok: true, rate: OFFLINE_FALLBACK_USD_HKD, effectiveDate: d, fallback: true, source: 'offline_default' };
    }
    if (f === 'HKD' && t === 'USD') {
      return { ok: true, rate: Number((1 / OFFLINE_FALLBACK_USD_HKD).toFixed(6)), effectiveDate: d, fallback: true, source: 'offline_default' };
    }
    return { ok: false, rate: 0, effectiveDate: d, fallback: false, source: 'none' };
  }

  async function fetchHkdToUsdRate() {
    const d = normalizeDateStr($('snapDate')?.value) || localDateStr();
    const res = await queryFxWithFallback('HKD', 'USD', d);
    if (res.ok && res.rate > 0 && res.rate < 0.5) {
      state.hkdToUsdRate = res.rate;
      if (res.source === 'offline_default') {
        setStatus(`無網路且無 HKD→USD 快取，暫以 ${res.rate} 計算。`);
      } else if (res.fallback) {
        setStatus(`HKD→USD 截數日 ${d} 無報價，已退回最近交易日（${res.effectiveDate}）：${res.rate}`);
      }
    }
  }

  async function fetchSingleFx(ccy, rowId = null) {
    const code = String(ccy || 'HKD').toUpperCase();
    if (code === 'HKD') {
      state.deposits.forEach(x => { if (!rowId || x.rowId === rowId) x.fxRate = 1; });
      renderBankView(); renderOverview(); return;
    }
    const d = normalizeDateStr($('snapDate')?.value) || localDateStr();
    setStatus(`正在查詢 ${code}→HKD（截數日 ${d}）匯率...`);
    const res = await queryFxWithFallback(code, 'HKD', d);
    if (res.ok && res.rate > 0) {
      const rate = code === 'USD' ? sanitizeUsdToHkd(res.rate, true) : Number(res.rate.toFixed(6));
      state.deposits.forEach(x => {
        if (String(x.ccy || 'HKD').toUpperCase() === code && (!rowId || x.rowId === rowId)) x.fxRate = rate;
      });
      renderBankView(); renderOverview();
      if (res.source === 'offline_default') {
        setStatus(`無網路且無 ${code}→HKD 歷史快取，已暫填 ${rate}，請視需要手動調整。`);
      } else if (res.fallback) {
        setStatus(`${code}→HKD 於 ${d} 無報價，已退回最近交易日（${res.effectiveDate}）：${rate}`);
      } else {
        setStatus(`已更新 ${code}→HKD（${res.effectiveDate}）匯率：${rate}`);
      }
    } else {
      setStatus(`無法取得 ${code}→HKD 匯率且無快取，請手動輸入。`);
    }
  }

  async function fetchFxRates() {
    const ccys = [...new Set(state.deposits.map(x => String(x.ccy || 'HKD').toUpperCase()).filter(c => c !== 'HKD'))];
    for (const ccy of ccys) await fetchSingleFx(ccy);
    await fetchHkdToUsdRate();
    renderAll();
  }

  async function fetchSingleQuote(market, ticker, mode = 'live', shouldRender = true) {
    if (!state.apiUrl) return;
    const clean = String(ticker || '').trim().toUpperCase().replace(/\.HK$/i, '');
    if (!clean) return;
    const d = normalizeDateStr($('snapDate')?.value) || localDateStr();
    try {
      const res = await fetch(`${state.apiUrl}?action=stockQuote&market=${encodeURIComponent(market)}&ticker=${encodeURIComponent(clean)}&date=${encodeURIComponent(d)}&mode=${encodeURIComponent(mode)}`);
      const data = await res.json();
      if (typeof data.hkdToUsd === 'number' && data.hkdToUsd > 0 && data.hkdToUsd < 0.5) {
        state.hkdToUsdRate = data.hkdToUsd;
        saveFxCacheEntry('HKD', 'USD', d, data.hkdToUsd);
      }
      if (data.name) state.quoteNames[clean] = data.name;
      const idx = state.equities.findIndex(x => String(x.ticker).trim().toUpperCase() === clean && String(x.market || 'HK').toUpperCase() === market);
      let fxToHkd = market === 'US' ? Number(data.fxToHkd || 0) : 1;
      if (market === 'US') {
        if (fxToHkd > 0) {
          saveFxCacheEntry('USD', 'HKD', d, fxToHkd);
        } else {
          const fxFb = await queryFxWithFallback('USD', 'HKD', d);
          fxToHkd = fxFb.ok ? fxFb.rate : OFFLINE_FALLBACK_USD_HKD;
        }
      }
      const patch = {
        name: data.name || undefined,
        price: typeof data.price === 'number' && data.price > 0 ? data.price : undefined,
        prevClose: typeof data.prevClose === 'number' && data.prevClose > 0 ? data.prevClose : undefined,
        fxRate: market === 'US' ? sanitizeUsdToHkd(fxToHkd, true) : 1
      };
      if (idx >= 0) {
        Object.entries(patch).forEach(([k, v]) => { if (v !== undefined) state.equities[idx][k] = v; });
      } else {
        state.equities.push({
          rowId: uid(), broker: '', market, ticker: clean, name: data.name || '',
          shares: 0, avgCost: 0, price: data.price || 0, prevClose: data.prevClose || 0,
          manualTotalFee: 0,
          fxRate: market === 'US' ? sanitizeUsdToHkd(fxToHkd, true) : 1,
          _origin: 'manual'
        });
      }
      if (shouldRender) { renderStocksView(); renderOverview(); }
    } catch {}
  }

  function scheduleQuoteFetch(market, ticker, rowKey) {
    clearTimeout(state.quoteTimers.get(rowKey));
    state.quoteTimers.set(rowKey, setTimeout(() => fetchSingleQuote(market, ticker, 'live', true), 600));
  }

  async function fetchQuotes(mode = 'live', silent = false) {
    if (!state.apiUrl) {
      if (!silent) setStatus('請先填寫 Web App URL。');
      return;
    }
    if (state.isFetchingQuotes) return;
    state.isFetchingQuotes = true;
    try {
      await fetchHkdToUsdRate();
      const merged = getMergedEquities(state.equities, state.trades, state.dividends);
      const concurrency = 3;
      for (let i = 0; i < merged.length; i += concurrency) {
        const chunk = merged.slice(i, i + concurrency);
        await Promise.all(chunk.map(e => fetchSingleQuote(e.market, e.ticker, mode, false)));
      }
      renderStocksView();
      renderOverview();
      if (!silent) setStatus(mode === 'snapshot' ? '已更新至截數日收市價／最新價。' : '已更新股票現價。');
    } finally {
      state.isFetchingQuotes = false;
    }
  }

  async function parseMortgageSchedule() {
    if (!state.apiUrl) return setStatus('請先填寫 Web App URL 以便後台抓取還款表。');
    const sheetUrl = ($('scheduleSheetUrl')?.value || '').trim();
    const file = $('scheduleFileInput')?.files?.[0];
    if (!sheetUrl && !file) return setStatus('請先上載 PDF/Excel/CSV 檔案或填入 Google Sheet 連結。');

    const payload = { action: 'parseMortgageSchedule', sheetUrl };
    if (file) {
      const base64 = await new Promise((resolve, reject) => {
        const reader = new FileReader();
        reader.onload = () => resolve(String(reader.result || '').split(',')[1] || '');
        reader.onerror = reject;
        reader.readAsDataURL(file);
      });
      payload.fileName = file.name;
      payload.mimeType = file.type;
      payload.fileBase64 = base64;
    }

    try {
      setStatus('正在後台抓取還款表資訊...');
      const res = await fetch(state.apiUrl, {
        method: 'POST',
        headers: { 'Content-Type': 'text/plain;charset=utf-8' },
        body: JSON.stringify(payload)
      });
      const data = await res.json();
      if (!data.ok) throw new Error(data.error || '解析失敗');
      state.propCfg.schedule = Array.isArray(data.schedule)
        ? data.schedule.map(r => ({ ...r, dueDate: normalizeDateStr(r.dueDate), annualRate: formatRatePercent(r.annualRate) }))
        : [];
      savePropCfg();
      renderPropertySummaryAndContribution();
      setStatus(`已抓取 ${state.propCfg.schedule.length} 期還款表。`);
    } catch (err) {
      setStatus(`抓取還款表失敗：${err.message}`);
    }
  }

  function findScheduleForMonth(dateStr) {
    const ym = normalizeDateStr(dateStr).slice(0, 7);
    if (!ym) return null;
    return state.propCfg.schedule.find(r => normalizeDateStr(r.dueDate).slice(0, 7) === ym) || null;
  }

  function toggleDrawer(forceState) {
    const sb = $('snapSidebar');
    const bd = $('drawerBackdrop');
    const shell = $('appShell');
    if (!sb || !bd) return;
    const isMobile = window.matchMedia('(max-width: 900px)').matches;
    if (isMobile) {
      const next = typeof forceState === 'boolean' ? forceState : !sb.classList.contains('open');
      sb.classList.toggle('open', next);
      bd.classList.toggle('open', next);
      bd.setAttribute('aria-hidden', String(!next));
    } else if (shell) {
      const nextCollapsed = typeof forceState === 'boolean' ? !forceState : !shell.classList.contains('drawer-collapsed');
      shell.classList.toggle('drawer-collapsed', nextCollapsed);
    }
  }

  function bindEvents() {
    if (state.eventsBound) return;
    state.eventsBound = true;

    $('drawerToggleBtn')?.addEventListener('click', () => toggleDrawer());
    $('drawerCloseBtn')?.addEventListener('click', () => toggleDrawer(false));
    $('drawerBackdrop')?.addEventListener('click', () => toggleDrawer(false));

    document.addEventListener('click', e => {
      const target = e.target;
      if (!(target instanceof Element)) return;

      const themeBtn = target.closest('.theme-btn[data-theme-mode]');
      if (themeBtn) {
        applyThemeMode(themeBtn.dataset.themeMode);
        return;
      }

      const viewBtn = target.closest('[data-view]');
      if (viewBtn) {
        switchView(viewBtn.dataset.view);
        return;
      }
      const sortTh = target.closest('th[data-sort]');
      if (sortTh) {
        const [tbl, key] = sortTh.dataset.sort.split(':');
        const cfg = state.sortState[tbl];
        if (cfg) {
          if (cfg.key === key) cfg.dir *= -1; else { cfg.key = key; cfg.dir = 1; }
          if (tbl === 'bank') renderBankView();
          if (tbl === 'card') renderCardsView();
          if (tbl === 'eq') renderStocksView();
        }
        return;
      }
      const delBtn = target.closest('[data-del]');
      if (delBtn) {
        const [k, id] = delBtn.dataset.del.split(':');
        if (k === 'd') { state.deposits = state.deposits.filter(x => x.rowId !== id); renderAll(); }
        if (k === 'c') { state.cards = state.cards.filter(x => x.rowId !== id); renderAll(); }
        if (k === 'b') { state.brokerCash = state.brokerCash.filter(x => x.rowId !== id); renderAll(); }
        if (k === 'e') { state.equities = state.equities.filter(x => x.rowId !== id); renderAll(); }
        if (k === 't') { state.trades = state.trades.filter(x => x.rowId !== id); renderAll(); }
        if (k === 'v') { state.dividends = state.dividends.filter(x => x.rowId !== id); renderAll(); }
        if (k === 'mp') {
          state.propCfg.payments = state.propCfg.payments.filter(x => x.rowId !== id);
          savePropCfg();
          renderPropertyView();
          renderOverview();
        }
        return;
      }
      const delSnapBtn = target.closest('[data-del-snap]');
      if (delSnapBtn) { deleteSnapshotByDate(delSnapBtn.dataset.delSnap, delSnapBtn); return; }
      const loadBtn = target.closest('[data-load]');
      if (loadBtn) {
        const s = state.snapshots.find(x => normalizeDateStr(x.snapDate) === normalizeDateStr(loadBtn.dataset.load));
        if (!s) return;
        if ($('snapDate')) $('snapDate').value = normalizeDateStr(s.snapDate);
        if ($('propertyVal')) $('propertyVal').value = s.propertyVal || 0;
        if ($('bondsVal')) $('bondsVal').value = s.bondsVal || 0;
        if ($('mortgageDebt')) $('mortgageDebt').value = s.mortgageDebt || 0;
        state.deposits = dedupeDeposits(s.deposits || []);
        state.cards = dedupeCards(s.cards || []);
        state.brokerCash = dedupeBrokerCash(s.brokerCash || []);
        state.equities = dedupeEquities(s.equities || []);
        state.trades = dedupeTrades(s.trades || []);
        state.dividends = dedupeDividends(s.dividends || []);
        if (window.matchMedia('(max-width: 900px)').matches) toggleDrawer(false);
        renderAll();
        return;
      }
      const ledgerRow = target.closest('tr[data-ledger-key]');
      if (ledgerRow && !target.closest('input, select, button, .drag-handle')) {
        state.selectedLedgerKey = ledgerRow.dataset.ledgerKey;
        renderStockLedgerPanel();
      }
    });

    document.addEventListener('focusin', e => {
      const inp = e.target;
      if (inp?.tagName === 'INPUT' && inp.type === 'number' && !inp.readOnly && Number(inp.value) === 0) {
        inp.dataset.zeroCleared = '1';
        inp.value = '';
      }
    });
    document.addEventListener('focusout', e => {
      const inp = e.target;
      if (inp?.tagName === 'INPUT' && inp.type === 'number') {
        if (inp.dataset.zeroCleared === '1') {
          delete inp.dataset.zeroCleared;
          if (inp.value === '') inp.value = '0';
        }
        if (inp.dataset.pkind === 'mp') {
          const p = state.propCfg.payments.find(x => x.rowId === inp.dataset.id);
          const f = inp.dataset.f;
          if (p && f && f !== 'date' && f !== 'annualRate') {
            const num = Number(inp.value || 0);
            p[f] = isFinite(num) ? num : 0;
            inp.value = String(p[f]);
            savePropCfg();
            renderPropertySummaryAndContribution();
            renderOverview();
          }
        }
      }
      if (inp?.dataset?.pkind === 'mp' && inp.dataset.f === 'annualRate') {
        const p = state.propCfg.payments.find(x => x.rowId === inp.dataset.id);
        if (p) {
          p.annualRate = formatRatePercent(inp.value);
          inp.value = p.annualRate;
          savePropCfg();
        }
      }
    });

    document.addEventListener('dragstart', e => {
      const tr = e.target.closest('tr[data-drag-kind]');
      if (!tr) return;
      state.dragInfo = { kind: tr.dataset.dragKind, id: tr.dataset.rowId };
      tr.classList.add('dragging');
    });
    document.addEventListener('dragend', e => {
      e.target.closest('tr[data-drag-kind]')?.classList.remove('dragging');
      state.dragInfo = null;
    });
    document.addEventListener('dragover', e => {
      const tr = e.target.closest('tr[data-drag-kind]');
      if (tr && state.dragInfo && tr.dataset.dragKind === state.dragInfo.kind) e.preventDefault();
    });
    document.addEventListener('drop', e => {
      const tr = e.target.closest('tr[data-drag-kind]');
      if (!tr || !state.dragInfo || tr.dataset.dragKind !== state.dragInfo.kind) return;
      e.preventDefault();
      const targetId = tr.dataset.rowId;
      if (targetId === state.dragInfo.id) return;
      const arrMap = { d: 'deposits', c: 'cards', e: 'equities' };
      const prop = arrMap[state.dragInfo.kind];
      if (!prop) return;
      const arr = [...state[prop]];
      const fromIdx = arr.findIndex(x => x.rowId === state.dragInfo.id);
      const toIdx = arr.findIndex(x => x.rowId === targetId);
      if (fromIdx < 0 || toIdx < 0) return;
      const [moved] = arr.splice(fromIdx, 1);
      arr.splice(toIdx, 0, moved);
      state[prop] = arr;
      state.sortState[state.dragInfo.kind === 'd' ? 'bank' : (state.dragInfo.kind === 'c' ? 'card' : 'eq')].key = '';
      renderAll();
    });

    ['pieChart', 'stockMarketPie', 'stockHoldingsPie'].forEach(id => {
      const cv = $(id);
      if (!cv) return;
      cv.addEventListener('mousemove', e => {
        const info = state.pieRegions.get(id);
        if (!info || !info.regions.length) return hideChartTooltip();
        const rect = cv.getBoundingClientRect();
        const x = (e.clientX - rect.left) * (cv.width / (rect.width || 1)) - info.cx;
        const y = (e.clientY - rect.top) * (cv.height / (rect.height || 1)) - info.cy;
        if (Math.hypot(x, y) > info.r) return hideChartTooltip();
        let ang = Math.atan2(y, x) + Math.PI / 2;
        if (ang < 0) ang += Math.PI * 2;
        const hit = info.regions.find(r => ang >= (r.start + Math.PI / 2) && ang <= (r.end + Math.PI / 2));
        if (!hit) return hideChartTooltip();
        showChartTooltip(e, `<strong>${hit.label}</strong><br>${hit.fmt(hit)} (${hit.pct.toFixed(1)}%)`);
      });
      cv.addEventListener('mouseleave', hideChartTooltip);
    });

    document.addEventListener('input', e => {
      const t = e.target;
      if (t?.dataset?.pkind === 'mp') {
        const p = state.propCfg.payments.find(x => x.rowId === t.dataset.id);
        if (!p) return;
        const f = t.dataset.f;
        const tr = t.closest('tr');
        if (f === 'date') {
          p.date = normalizeDateStr(t.value);
          const matched = findScheduleForMonth(p.date);
          const fields = ['period','annualRate','openingBalance','payment','interest','principal','closingBalance'];
          fields.forEach(k => {
            p[k] = matched ? (k === 'annualRate' ? formatRatePercent(matched[k]) : (matched[k] ?? '')) : '';
          });
          if (matched && (p.payment !== '' || p.interest !== '')) {
            p.principal = calcPrincipal(p.payment, p.interest);
          }
          if (tr) {
            fields.forEach(k => {
              const inp = tr.querySelector(`[data-f="${k}"]`);
              if (inp) inp.value = p[k];
            });
          }
        } else if (f === 'annualRate') {
          p.annualRate = t.value;
        } else {
          const raw = String(t.value || '');
          if (raw === '' || raw.endsWith('.')) return;
          const num = Number(raw);
          p[f] = isFinite(num) ? num : 0;

          if (f === 'payment' || f === 'interest') {
            p.principal = calcPrincipal(p.payment, p.interest);
            if (tr) {
              const prInp = tr.querySelector('[data-f="principal"]');
              if (prInp) prInp.value = p.principal;
            }
          }
        }
        savePropCfg();
        renderPropertySummaryAndContribution();
        renderOverview();
        return;
      }

      if (!t?.dataset?.kind) return;
      const map = { d: state.deposits, c: state.cards, b: state.brokerCash, e: state.equities, t: state.trades, v: state.dividends };
      const row = map[t.dataset.kind]?.find(x => x.rowId === t.dataset.id);
      if (!row) return;
      const f = t.dataset.f;
      if (t.type === 'checkbox') {
        row[f] = t.checked;
        if (t.dataset.kind === 'c' && f === 'paid') {
          row.repayDate = t.checked ? (normalizeDateStr(row.repayDate) || normalizeDateStr($('snapDate')?.value) || localDateStr()) : '';
        }
        renderAll();
        return;
      }
      const numFields = ['balance','fxRate','hkd','usd','usdFx','shares','avgCost','price','manualTotalFee','qty','fee','gross','sharesIssued','convPrice'];
      if (numFields.includes(f)) {
        const raw = String(t.value || '');
        if (raw === '' || raw.endsWith('.')) return;
        row[f] = Number(raw) || 0;
      } else {
        row[f] = f === 'last4' ? last4Only(t.value) : (f === 'ticker' ? String(t.value).trim().toUpperCase() : (['date','dueDate','repayDate'].includes(f) ? normalizeDateStr(t.value) : t.value));
      }

      if (t.dataset.kind === 'd') {
        const ccy = String(row.ccy || 'HKD').toUpperCase();
        const rate = ccy === 'HKD' ? 1 : (ccy === 'USD' ? sanitizeUsdToHkd(row.fxRate, true) : Number(row.fxRate || 1));
        const cell = document.querySelector(`[data-calc="d-hkd-${row.rowId}"]`);
        if (cell) cell.textContent = fmtHkd(Number(row.balance || 0) * rate);
      }
      if ((t.dataset.kind === 'e' || t.dataset.kind === 't') && f === 'ticker') {
        scheduleQuoteFetch(row.market || 'HK', row.ticker, `${t.dataset.kind}:${row.rowId}`);
      }
    });

    document.addEventListener('change', e => {
      const t = e.target;
      if (t?.id === 'snapDate') {
        renderPropertySummaryAndContribution();
        renderOverview();
        return;
      }
      if (t?.dataset?.pkind === 'mp') {
        const p = state.propCfg.payments.find(x => x.rowId === t.dataset.id);
        if (p && t.dataset.f === 'date') {
          p.date = normalizeDateStr(t.value);
          renderMortgagePaymentsTable();
        }
        savePropCfg();
        renderPropertySummaryAndContribution();
        renderOverview();
        return;
      }
      if (!t?.dataset?.kind) return;
      const map = { d: state.deposits, c: state.cards, b: state.brokerCash, e: state.equities, t: state.trades, v: state.dividends };
      const row = map[t.dataset.kind]?.find(x => x.rowId === t.dataset.id);
      if (!row) return;
      const f = t.dataset.f;
      if (t.dataset.kind === 'd' && f === 'ccy') {
        if (row.ccy === 'HKD') row.fxRate = 1;
        else row.fxRate = '';
        fetchSingleFx(row.ccy, row.rowId);
        return;
      }
      if (t.dataset.kind === 'c' && f === 'alias' && !row.dueDate) {
        const prevCard = [...state.snapshots].reverse().flatMap(s => s.cards || []).find(x => x.alias === row.alias && x.dueDate);
        if (prevCard) row.dueDate = addOneMonthAdjusted(prevCard.dueDate);
      }
      if (t.dataset.kind === 'c' && f === 'dueDate') row.dueDate = adjustDueDateBackward(row.dueDate);
      if (t.dataset.kind === 't' && (f === 'ticker' || f === 'market' || f === 'qty' || f === 'side')) {
        scheduleQuoteFetch(row.market || 'HK', row.ticker, `${t.dataset.kind}:${row.rowId}`);
      }
      renderAll();
    });

    ['propertyVal','mortgageLtv'].forEach(id => $(id)?.addEventListener('input', () => { renderPropertySummaryAndContribution(); renderOverview(); }));
    $('payer1Name')?.addEventListener('input', e => { state.propCfg.payer1Name = e.target.value; savePropCfg(); renderPropertySummaryAndContribution(); });
    $('payer2Name')?.addEventListener('input', e => { state.propCfg.payer2Name = e.target.value; savePropCfg(); renderPropertySummaryAndContribution(); });
    ['payer1DownPrincipal','payer1DownMisc','payer1Rebate','payer2DownPrincipal','payer2DownMisc','payer2Rebate'].forEach(id => {
      $(id)?.addEventListener('input', e => {
        state.propCfg[id] = Number(e.target.value || 0);
        savePropCfg();
        renderPropertySummaryAndContribution();
        renderOverview();
      });
    });
    $('contribRatioSlider')?.addEventListener('input', e => { state.propCfg.ratioPayer1 = Number(e.target.value); savePropCfg(); renderPropertySummaryAndContribution(); });
    $('parseScheduleBtn')?.addEventListener('click', parseMortgageSchedule);
    $('clearScheduleBtn')?.addEventListener('click', () => { state.propCfg.schedule = []; savePropCfg(); renderPropertySummaryAndContribution(); setStatus('已清除還款表資料。'); });
    $('addMortgagePaymentBtn')?.addEventListener('click', () => {
      const dateStr = normalizeDateStr($('snapDate')?.value) || localDateStr();
      const m = findScheduleForMonth(dateStr);
      const payment = m ? Number(m.payment || 0) : 0;
      const interest = m ? Number(m.interest || 0) : 0;
      const principal = m ? calcPrincipal(payment, interest) : '';
      const ratio1 = Number(state.propCfg.ratioPayer1 ?? 50);
      const p1Default = payment > 0 ? Number((payment * ratio1 / 100).toFixed(2)) : '';
      const p2Default = payment > 0 ? Number((payment - p1Default).toFixed(2)) : '';

      state.propCfg.payments.push({
        rowId: uid(),
        date: dateStr,
        period: m ? (m.period ?? '') : '',
        annualRate: m ? formatRatePercent(m.annualRate) : '',
        openingBalance: m ? (m.openingBalance ?? '') : '',
        payment: m ? payment : '',
        interest: m ? interest : '',
        principal,
        closingBalance: m ? (m.closingBalance ?? '') : '',
        payer1Amt: p1Default,
        payer2Amt: p2Default
      });
      savePropCfg();
      renderPropertyView();
      renderOverview();
    });

    $('closeLedgerBtn')?.addEventListener('click', () => { state.selectedLedgerKey = null; renderStockLedgerPanel(); });
    $('addDepositBtn')?.addEventListener('click', async () => {
      const row = { rowId: uid(), alias: '', last4: '', bucket: 'HKD_SAV', ccy: 'HKD', balance: 0, fxRate: 1 };
      state.deposits.push(row);
      renderAll();
    });
    $('addCardBtn')?.addEventListener('click', () => { state.cards.push({ rowId: uid(), alias: '', last4: '', dueDate: '', repayDate: '', paid: false, balance: 0 }); renderAll(); });
    $('addBrokerCashBtn')?.addEventListener('click', async () => {
      const d = normalizeDateStr($('snapDate')?.value) || localDateStr();
      const fx = await queryFxWithFallback('USD', 'HKD', d);
      state.brokerCash.push({ rowId: uid(), broker: '', hkd: 0, usd: 0, usdFx: fx.ok ? fx.rate : OFFLINE_FALLBACK_USD_HKD });
      renderAll();
    });
    $('addEquityBtn')?.addEventListener('click', () => {
      state.equities.push({ rowId: uid(), broker: '', market: 'HK', ticker: '', name: '', shares: 0, avgCost: 0, price: 0, prevClose: 0, manualTotalFee: 0, fxRate: 1, _origin: 'manual' });
      renderStocksView();
      renderOverview();
      setStatus('已新增一筆手動持倉。');
    });
    $('addTradeBtn')?.addEventListener('click', () => { state.trades.push({ rowId: uid(), date: normalizeDateStr($('snapDate')?.value) || localDateStr(), broker: '', market: 'HK', ticker: '', side: 'BUY', qty: 0, price: 0, fee: 0 }); renderAll(); });
    $('addDividendBtn')?.addEventListener('click', () => { state.dividends.push({ rowId: uid(), date: normalizeDateStr($('snapDate')?.value) || localDateStr(), broker: '', market: 'HK', ticker: '', type: 'CASH', ccy: 'HKD', gross: 0, sharesIssued: 0, convPrice: 0, fee: 0, note: '' }); renderAll(); });

    $('resetFormBtn')?.addEventListener('click', () => {
      ['propertyVal','bondsVal','mortgageDebt'].forEach(id => { if ($(id)) $(id).value = 0; });
      state.deposits = []; state.cards = []; state.brokerCash = []; state.equities = []; state.trades = []; state.dividends = [];
      state.selectedLedgerKey = null;
      renderAll();
    });

    $('globalSaveBtn')?.addEventListener('click', saveAndSync);
    $('globalDeleteSnapBtn')?.addEventListener('click', e => deleteSnapshotByDate($('snapDate')?.value, e.currentTarget));
    $('snapshotForm')?.addEventListener('submit', e => { e.preventDefault(); saveAndSync(); });
    $('syncPullBtn')?.addEventListener('click', () => pullFromSheet(false));
    $('fetchFxBtn')?.addEventListener('click', fetchFxRates);
    $('fetchQuotesBtn')?.addEventListener('click', () => fetchQuotes('live', false));
    $('fetchSnapQuotesBtn')?.addEventListener('click', () => fetchQuotes('snapshot', false));
    $('bankFilterSelect')?.addEventListener('change', e => { state.bankFilter = e.target.value; renderBankView(); });
    $('cardFilterSelect')?.addEventListener('change', e => { state.cardFilter = e.target.value; renderCardsView(); });
    $('brokerFilterSelect')?.addEventListener('change', e => { state.brokerFilter = e.target.value; renderStocksView(); });
    $('marketFilterSelect')?.addEventListener('change', e => { state.marketFilter = e.target.value; renderStocksView(); });
    $('showZeroQtyCheckbox')?.addEventListener('change', e => { state.showZeroQty = Boolean(e.target.checked); renderStocksView(); });
    $('equityDisplayCcy')?.addEventListener('change', async e => {
      state.equityDisplayCcy = e.target.value;
      if (state.equityDisplayCcy === 'USD') await fetchHkdToUsdRate();
      renderAll();
    });
    $('globalModeSelect')?.addEventListener('change', renderOverview);
    $('snapshotPicker')?.addEventListener('change', e => {
      if (!e.target.value) return;
      const s = state.snapshots.find(x => normalizeDateStr(x.snapDate) === normalizeDateStr(e.target.value));
      if (!s) return;
      if ($('snapDate')) $('snapDate').value = normalizeDateStr(s.snapDate);
      if ($('propertyVal')) $('propertyVal').value = s.propertyVal || 0;
      if ($('bondsVal')) $('bondsVal').value = s.bondsVal || 0;
      if ($('mortgageDebt')) $('mortgageDebt').value = s.mortgageDebt || 0;
      state.deposits = dedupeDeposits(s.deposits || []);
      state.cards = dedupeCards(s.cards || []);
      state.brokerCash = dedupeBrokerCash(s.brokerCash || []);
      state.equities = dedupeEquities(s.equities || []);
      state.trades = dedupeTrades(s.trades || []);
      state.dividends = dedupeDividends(s.dividends || []);
      renderAll();
    });
    $('printBtn')?.addEventListener('click', () => window.print());
    $('exportCsvBtn')?.addEventListener('click', () => {
      const mode = $('globalModeSelect')?.value || 'include_equity';
      const cols = ['snapDate','cashTotal','brokerCashHkd','equitiesHkVal','equitiesUsValUsd','equitiesVal','bondsVal','propertyVal','ownPropVal','mortgageDebt','cardDebt','totalAssets','totalLiabilities','netWorth'];
      const csv = [
        cols.join(','),
        ...state.snapshots.map(s => {
          const m = getModeMetrics(s, mode);
          const row = { ...s, ...m, snapDate: normalizeDateStr(s.snapDate) };
          return cols.map(c => JSON.stringify(row[c] ?? '')).join(',');
        })
      ].join('\n');
      const a = document.createElement('a');
      a.href = URL.createObjectURL(new Blob([csv], { type: 'text/csv;charset=utf-8;' }));
      a.download = `wealth-${localDateStr()}.csv`;
      a.click();
    });
    if ($('apiUrlInput')) {
      $('apiUrlInput').value = state.apiUrl;
      $('apiUrlInput').addEventListener('change', e => { state.apiUrl = e.target.value.trim(); safeStorageSet(API_URL_KEY, state.apiUrl); });
    }
  }

  function initApp() {
    applyThemeMode(state.themeMode);
    bindEvents();

    try {
      if ('serviceWorker' in navigator) {
        navigator.serviceWorker.register('./sw.js').then(reg => reg.update().catch(() => {})).catch(() => {});
      }
    } catch {}

    try {
      if ($('tzBadge')) $('tzBadge').textContent = SYS_TZ;
      applyPropCfgToInputs();

      const raw = safeStorageGet(STORAGE_KEY) || safeStorageGet('hk_wealth_snapshots_v13') || safeStorageGet('hk_wealth_snapshots_v12');
      const parsed = safeJsonParse(raw, []);
      state.snapshots = Array.isArray(parsed) ? parsed.map(computeSnapshot) : [];
      const latest = state.snapshots[state.snapshots.length - 1];
      if (latest) {
        if ($('snapDate')) $('snapDate').value = latest.snapDate;
        if ($('propertyVal')) $('propertyVal').value = latest.propertyVal || 0;
        if ($('bondsVal')) $('bondsVal').value = latest.bondsVal || 0;
        if ($('mortgageDebt')) $('mortgageDebt').value = latest.mortgageDebt || 0;
        state.deposits = dedupeDeposits(latest.deposits);
        state.cards = dedupeCards(latest.cards);
        state.brokerCash = dedupeBrokerCash(latest.brokerCash);
        state.equities = dedupeEquities(latest.equities);
        state.trades = dedupeTrades(latest.trades);
        state.dividends = dedupeDividends(latest.dividends);
      } else if ($('snapDate')) {
        $('snapDate').value = localDateStr();
      }
      renderAll();
    } catch (err) {
      setStatus(`資料載入警告：${err.message}`);
      renderAll();
    }

    if (state.apiUrl) {
      pullFromSheet(true);
      fetchHkHolidays(true);
      fetchHkdToUsdRate();
    }
    setInterval(() => {
      if (document.visibilityState === 'visible' && state.apiUrl) {
        fetchQuotes('live', true);
      }
    }, AUTO_QUOTE_INTERVAL_MS);
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', initApp, { once: true });
  } else {
    initApp();
  }
})();
