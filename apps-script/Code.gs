const SHEET_NAMES = {
  snapshots: 'Snapshots',
  deposits: 'Deposits',
  cards: 'Cards',
  brokerCash: 'BrokerCash',
  equities: 'Equities',
  trades: 'Trades',
  dividends: 'Dividends',
  mortgageSchedule: 'Mortgage_Schedule',
  mortgagePayments: 'Mortgage_Payments',
  hkHolidays: 'HkHolidays'
};

const SHEET_ALIASES = {
  mortgageSchedule: ['Mortgage_Schedule', 'MortgageSchedule'],
  mortgagePayments: ['Mortgage_Payments', 'MortgagePayments']
};

const MORTGAGE_SCHEDULE_HEADERS = [
  'period', 'dueDate', 'annualRate', 'openingBalance',
  'payment', 'interest', 'principal', 'closingBalance'
];

const MORTGAGE_PAYMENTS_HEADERS = [
  'rowId', 'date', 'period', 'annualRate', 'openingBalance',
  'payment', 'interest', 'principal', 'closingBalance',
  'payer1Amt', 'payer2Amt'
];

const HK_HOLIDAY_PAGE_URL = 'https://www.gov.hk/tc/about/abouthk/holiday/';

function doGet(e) {
  try {
    const p = (e && e.parameter) || {};
    const action = String(p.action || 'bootstrap');
    if (action === 'fxRate') {
      return jsonOut_(handleFxRate_(p.from, p.to, p.date));
    }
    if (action === 'stockQuote') {
      return jsonOut_(handleStockQuote_(p.market, p.ticker, p.date, p.mode));
    }
    if (action === 'hkHolidays') {
      return jsonOut_(handleHkHolidays_(p.year));
    }
    return jsonOut_(handleBootstrap_());
  } catch (err) {
    return jsonOut_({ ok: false, error: err.message || String(err) });
  }
}

function doPost(e) {
  try {
    const raw = (e && e.postData && e.postData.contents) || '{}';
    const body = JSON.parse(raw);
    const action = String(body.action || 'syncAll');

    if (action === 'deleteSnapshot') {
      return jsonOut_(handleDeleteSnapshot_(body.snapDate));
    }
    if (action === 'parseMortgageSchedule') {
      return jsonOut_(handleParseMortgageSchedule_(body));
    }
    return jsonOut_(handleSyncAll_(body));
  } catch (err) {
    return jsonOut_({ ok: false, error: err.message || String(err) });
  }
}

function jsonOut_(obj) {
  return ContentService
    .createTextOutput(JSON.stringify(obj))
    .setMimeType(ContentService.MimeType.JSON);
}

function resolveSheetName_(primaryName, aliases) {
  const ss = SpreadsheetApp.getActiveSpreadsheet();
  const candidates = (aliases && aliases.length) ? aliases : [primaryName];
  // 優先回傳已存在且有資料（>=2列）的分頁
  for (let i = 0; i < candidates.length; i++) {
    const sh = ss.getSheetByName(candidates[i]);
    if (sh && sh.getLastRow() >= 2) return candidates[i];
  }
  // 其次回傳已存在的分頁
  for (let i = 0; i < candidates.length; i++) {
    if (ss.getSheetByName(candidates[i])) return candidates[i];
  }
  return primaryName;
}

function getOrCreateSheet_(name, headers, aliases) {
  const ss = SpreadsheetApp.getActiveSpreadsheet();
  const resolved = resolveSheetName_(name, aliases);
  let sh = ss.getSheetByName(resolved);
  if (!sh) sh = ss.insertSheet(resolved);
  if (headers && headers.length) {
    ensureSheetHeaders_(sh, headers);
  }
  return sh;
}

function ensureSheetHeaders_(sh, headers) {
  const lastCol = Math.max(sh.getLastColumn(), headers.length);
  const firstRow = sh.getLastRow() >= 1
    ? sh.getRange(1, 1, 1, lastCol).getValues()[0]
    : [];
  const hasAnyHeader = firstRow.some(v => String(v || '').trim() !== '');
  if (!hasAnyHeader) {
    sh.getRange(1, 1, 1, headers.length).setValues([headers]);
    return headers;
  }

  const normalizedExisting = firstRow.map(h => String(h || '').trim()).filter(Boolean);
  const missing = headers.filter(h => normalizedExisting.indexOf(h) === -1);
  if (missing.length) {
    const startCol = normalizedExisting.length + 1;
    sh.getRange(1, startCol, 1, missing.length).setValues([missing]);
    return normalizedExisting.concat(missing);
  }
  return normalizedExisting;
}

function readSheetObjects_(name, aliases) {
  const ss = SpreadsheetApp.getActiveSpreadsheet();
  const resolved = resolveSheetName_(name, aliases);
  const sh = ss.getSheetByName(resolved);
  if (!sh) return [];
  const vals = sh.getDataRange().getValues();
  if (vals.length < 2) return [];
  const headers = vals[0].map(h => String(h || '').trim());
  return vals.slice(1)
    .filter(r => r.some(v => String(v ?? '').trim() !== ''))
    .map(r => {
      const obj = {};
      headers.forEach((h, i) => { if (h) obj[h] = r[i]; });
      return obj;
    });
}

function toNum_(v) {
  if (typeof v === 'number') return isFinite(v) ? v : 0;
  const s = String(v ?? '').replace(/[,$\sHKDhkd%]/g, '').trim();
  if (!s) return 0;
  const n = Number(s);
  return isFinite(n) ? n : 0;
}

function hasValue_(v) {
  return v !== undefined && v !== null && String(v).trim() !== '';
}

function pickAlias_(obj, aliases) {
  for (let i = 0; i < aliases.length; i++) {
    const k = aliases[i];
    if (Object.prototype.hasOwnProperty.call(obj, k) && hasValue_(obj[k])) {
      return obj[k];
    }
  }
  const keys = Object.keys(obj || {});
  for (let i = 0; i < aliases.length; i++) {
    const target = String(aliases[i]).replace(/\s+/g, '').toLowerCase();
    const found = keys.find(k => String(k).replace(/\s+/g, '').toLowerCase() === target);
    if (found && hasValue_(obj[found])) return obj[found];
  }
  return '';
}

function normalizeRateStr_(v) {
  if (!hasValue_(v)) return '';
  if (typeof v === 'number' && isFinite(v)) {
    const pct = v > 0 && v < 1 ? v * 100 : v;
    return `${Number(pct.toFixed(4))}%`;
  }
  const s = String(v).trim();
  if (s.endsWith('%')) return s;
  const n = Number(s.replace(/[,$\s]/g, ''));
  if (!isFinite(n)) return s;
  const pct = n > 0 && n < 1 ? n * 100 : n;
  return `${Number(pct.toFixed(4))}%`;
}

function normalizeMortgageSchedule_(rows) {
  return (rows || []).map((r, idx) => {
    const periodRaw = pickAlias_(r, ['period', '期數']);
    const period = hasValue_(periodRaw) ? periodRaw : (idx + 1);
    const dueDate = normalizeIsoDate_(pickAlias_(r, ['dueDate', 'date', '還款日期', '繳款日']));
    const annualRate = normalizeRateStr_(pickAlias_(r, ['annualRate', '適用年利率', '年利率', '利率']));
    const openingBalance = toNum_(pickAlias_(r, ['openingBalance', '期初本金餘額', '期初餘額']));
    const payment = toNum_(pickAlias_(r, ['payment', '每月還款額', '應繳']));
    const interest = toNum_(pickAlias_(r, ['interest', '償還利息', '利息部分']));
    const principalRaw = pickAlias_(r, ['principal', '償還本金', '本金部分']);
    const principal = hasValue_(principalRaw) ? toNum_(principalRaw) : Number((payment - interest).toFixed(2));
    const closingRaw = pickAlias_(r, ['closingBalance', '期末剩餘本金', '期末餘額']);
    const closingBalance = hasValue_(closingRaw)
      ? toNum_(closingRaw)
      : (openingBalance ? Number((openingBalance - principal).toFixed(2)) : 0);

    return {
      period,
      dueDate,
      annualRate,
      openingBalance,
      payment,
      interest,
      principal,
      closingBalance
    };
  });
}

function normalizeMortgagePayments_(payments, schedule) {
  const schedNorm = normalizeMortgageSchedule_(schedule || []);
  const byPeriod = {};
  const byDate = {};

  schedNorm.forEach(s => {
    const pKey = String(s.period ?? '').trim();
    if (pKey) byPeriod[pKey] = s;
    const dKey = normalizeIsoDate_(s.dueDate);
    if (dKey) byDate[dKey] = s;
  });

  return (payments || []).map((r, idx) => {
    const date = normalizeIsoDate_(pickAlias_(r, ['date', 'dueDate', '日期', '還款日期', '繳款日']));
    const periodRaw = pickAlias_(r, ['period', '期數']);
    const matched = (hasValue_(periodRaw) && byPeriod[String(periodRaw).trim()]) || (date && byDate[date]) || null;

    const period = hasValue_(periodRaw)
      ? periodRaw
      : (matched ? matched.period : '');

    const rateRaw = pickAlias_(r, ['annualRate', '適用年利率', '年利率', '利率']);
    const annualRate = hasValue_(rateRaw)
      ? normalizeRateStr_(rateRaw)
      : (matched ? matched.annualRate : '');

    const openRaw = pickAlias_(r, ['openingBalance', '期初本金餘額', '期初餘額']);
    const openingBalance = hasValue_(openRaw)
      ? toNum_(openRaw)
      : (matched ? toNum_(matched.openingBalance) : 0);

    const payRaw = pickAlias_(r, ['payment', '每月還款額', '應繳']);
    const payment = hasValue_(payRaw)
      ? toNum_(payRaw)
      : (matched ? toNum_(matched.payment) : 0);

    const intRaw = pickAlias_(r, ['interest', '償還利息', '利息部分']);
    const interest = hasValue_(intRaw)
      ? toNum_(intRaw)
      : (matched ? toNum_(matched.interest) : 0);

    const prinRaw = pickAlias_(r, ['principal', '償還本金', '本金部分']);
    const principal = hasValue_(prinRaw)
      ? toNum_(prinRaw)
      : (matched ? toNum_(matched.principal) : Number((payment - interest).toFixed(2)));

    const closeRaw = pickAlias_(r, ['closingBalance', '期末剩餘本金', '期末餘額']);
    const closingBalance = hasValue_(closeRaw)
      ? toNum_(closeRaw)
      : (matched && hasValue_(matched.closingBalance)
          ? toNum_(matched.closingBalance)
          : (openingBalance ? Number((openingBalance - principal).toFixed(2)) : 0));

    const rowIdRaw = pickAlias_(r, ['rowId', 'id']);
    const rowId = hasValue_(rowIdRaw)
      ? String(rowIdRaw).trim()
      : `mp_${date || 'row'}_${period || (idx + 1)}`;

    const payer1Amt = toNum_(pickAlias_(r, ['payer1Amt', 'payer1', '供款人1']));
    const payer2Amt = toNum_(pickAlias_(r, ['payer2Amt', 'payer2', '供款人2']));

    return {
      ...r,
      rowId,
      date,
      period,
      annualRate,
      openingBalance,
      payment,
      interest,
      principal,
      closingBalance,
      payer1Amt,
      payer2Amt
    };
  });
}

function replaceRowsByDate_(sheetName, headers, snapDate, rows) {
  const sh = getOrCreateSheet_(sheetName, headers);
  const lastRow = sh.getLastRow();
  const lastCol = Math.max(sh.getLastColumn(), headers.length);
  const kept = [];
  if (lastRow >= 2) {
    const all = sh.getRange(1, 1, lastRow, lastCol).getValues();
    const hdr = all[0].map(h => String(h || '').trim());
    const dIdx = hdr.indexOf('snapDate');
    for (let i = 1; i < all.length; i++) {
      const r = all[i];
      if (!r.some(v => String(v ?? '').trim() !== '')) continue;
      const d = dIdx >= 0 ? normalizeIsoDate_(r[dIdx]) : '';
      if (d !== snapDate) kept.push(r);
    }
  }
  const newRows = (rows || []).map(item => headers.map(h => {
    const v = item[h];
    return typeof v === 'object' && v !== null ? JSON.stringify(v) : (v ?? '');
  }));
  const finalRows = kept.concat(newRows);
  sh.clearContents();
  sh.getRange(1, 1, 1, headers.length).setValues([headers]);
  if (finalRows.length) {
    sh.getRange(2, 1, finalRows.length, headers.length).setValues(finalRows);
  }
}

function normalizeIsoDate_(val) {
  if (!val) return '';
  if (Object.prototype.toString.call(val) === '[object Date]' && !isNaN(val.getTime())) {
    return Utilities.formatDate(val, Session.getScriptTimeZone() || 'Asia/Hong_Kong', 'yyyy-MM-dd');
  }
  const s = String(val).trim();
  const m = s.match(/(\d{4})[\/\-](\d{1,2})[\/\-](\d{1,2})/);
  return m ? `${m[1]}-${('0'+m[2]).slice(-2)}-${('0'+m[3]).slice(-2)}` : s;
}

function handleBootstrap_() {
  const rawSchedule = readSheetObjects_(SHEET_NAMES.mortgageSchedule, SHEET_ALIASES.mortgageSchedule);
  const rawPayments = readSheetObjects_(SHEET_NAMES.mortgagePayments, SHEET_ALIASES.mortgagePayments);
  const mortgageSchedule = normalizeMortgageSchedule_(rawSchedule);
  const mortgagePayments = normalizeMortgagePayments_(rawPayments, mortgageSchedule);

  return {
    ok: true,
    snapshots: readSheetObjects_(SHEET_NAMES.snapshots),
    deposits: readSheetObjects_(SHEET_NAMES.deposits),
    cards: readSheetObjects_(SHEET_NAMES.cards),
    brokerCash: readSheetObjects_(SHEET_NAMES.brokerCash),
    equities: readSheetObjects_(SHEET_NAMES.equities),
    trades: readSheetObjects_(SHEET_NAMES.trades),
    dividends: readSheetObjects_(SHEET_NAMES.dividends),
    mortgageSchedule,
    mortgagePayments
  };
}

function handleSyncAll_(body) {
  const snap = body.snapshot || {};
  const d = normalizeIsoDate_(snap.snapDate);
  if (!d) return { ok: false, error: '缺少 snapDate' };

  replaceRowsByDate_(SHEET_NAMES.snapshots, [
    'snapDate','cashTotal','brokerCashHkd','equitiesHkVal','equitiesUsValUsd','equitiesVal',
    'bondsVal','propertyVal','mortgageDebt','cardDebt','totalAssets','totalLiabilities','netWorth'
  ], d, [{ ...snap, snapDate: d }]);

  replaceRowsByDate_(SHEET_NAMES.deposits, ['rowId','snapDate','alias','last4','bucket','ccy','balance','fxRate'], d, (body.deposits || []).map(x => ({ ...x, snapDate: d })));
  replaceRowsByDate_(SHEET_NAMES.cards, ['rowId','snapDate','alias','last4','dueDate','repayDate','paid','balance'], d, (body.cards || []).map(x => ({ ...x, snapDate: d })));
  replaceRowsByDate_(SHEET_NAMES.brokerCash, ['rowId','snapDate','broker','hkd','usd','usdFx'], d, (body.brokerCash || []).map(x => ({ ...x, snapDate: d })));
  replaceRowsByDate_(SHEET_NAMES.equities, ['rowId','snapDate','broker','market','ticker','name','shares','avgCost','price','prevClose','manualTotalFee','fxRate'], d, (body.equities || []).map(x => ({ ...x, snapDate: d })));
  replaceRowsByDate_(SHEET_NAMES.trades, ['rowId','snapDate','date','broker','market','ticker','side','qty','price','fee'], d, (body.trades || []).map(x => ({ ...x, snapDate: d })));
  replaceRowsByDate_(SHEET_NAMES.dividends, ['rowId','snapDate','date','broker','market','ticker','type','ccy','gross','sharesIssued','convPrice','fee','note'], d, (body.dividends || []).map(x => ({ ...x, snapDate: d })));

  let effectiveSchedule = normalizeMortgageSchedule_(readSheetObjects_(SHEET_NAMES.mortgageSchedule, SHEET_ALIASES.mortgageSchedule));

  if (Array.isArray(body.mortgageSchedule)) {
    const sh = getOrCreateSheet_(SHEET_NAMES.mortgageSchedule, MORTGAGE_SCHEDULE_HEADERS, SHEET_ALIASES.mortgageSchedule);
    const hdr = ensureSheetHeaders_(sh, MORTGAGE_SCHEDULE_HEADERS);
    const normSched = normalizeMortgageSchedule_(body.mortgageSchedule);
    effectiveSchedule = normSched;
    sh.clearContents();
    sh.getRange(1, 1, 1, hdr.length).setValues([hdr]);
    if (normSched.length) {
      const rows = normSched.map(r => hdr.map(h => r[h] ?? ''));
      sh.getRange(2, 1, rows.length, hdr.length).setValues(rows);
    }
  }

  if (Array.isArray(body.mortgagePayments)) {
    const sh = getOrCreateSheet_(SHEET_NAMES.mortgagePayments, MORTGAGE_PAYMENTS_HEADERS, SHEET_ALIASES.mortgagePayments);
    const hdr = ensureSheetHeaders_(sh, MORTGAGE_PAYMENTS_HEADERS);
    const normPayments = normalizeMortgagePayments_(body.mortgagePayments, effectiveSchedule);
    sh.clearContents();
    sh.getRange(1, 1, 1, hdr.length).setValues([hdr]);
    if (normPayments.length) {
      const rows = normPayments.map(r => hdr.map(h => r[h] ?? ''));
      sh.getRange(2, 1, rows.length, hdr.length).setValues(rows);
    }
  }

  return { ok: true, snapDate: d };
}

function handleDeleteSnapshot_(snapDate) {
  const d = normalizeIsoDate_(snapDate);
  if (!d) return { ok: false, error: '缺少 snapDate' };
  replaceRowsByDate_(SHEET_NAMES.snapshots, ['snapDate','cashTotal','brokerCashHkd','equitiesHkVal','equitiesUsValUsd','equitiesVal','bondsVal','propertyVal','mortgageDebt','cardDebt','totalAssets','totalLiabilities','netWorth'], d, []);
  replaceRowsByDate_(SHEET_NAMES.deposits, ['rowId','snapDate','alias','last4','bucket','ccy','balance','fxRate'], d, []);
  replaceRowsByDate_(SHEET_NAMES.cards, ['rowId','snapDate','alias','last4','dueDate','repayDate','paid','balance'], d, []);
  replaceRowsByDate_(SHEET_NAMES.brokerCash, ['rowId','snapDate','broker','hkd','usd','usdFx'], d, []);
  replaceRowsByDate_(SHEET_NAMES.equities, ['rowId','snapDate','broker','market','ticker','name','shares','avgCost','price','prevClose','manualTotalFee','fxRate'], d, []);
  replaceRowsByDate_(SHEET_NAMES.trades, ['rowId','snapDate','date','broker','market','ticker','side','qty','price','fee'], d, []);
  replaceRowsByDate_(SHEET_NAMES.dividends, ['rowId','snapDate','date','broker','market','ticker','type','ccy','gross','sharesIssued','convPrice','fee','note'], d, []);
  return { ok: true, snapDate: d };
}

function handleHkHolidays_(yearParam) {
  const year = String(yearParam || Utilities.formatDate(new Date(), 'Asia/Hong_Kong', 'yyyy')).trim();
  const cache = CacheService.getScriptCache();
  const cacheKey = `hk_holidays_${year}`;
  const cached = cache.get(cacheKey);
  if (cached) {
    try {
      const parsed = JSON.parse(cached);
      if (Array.isArray(parsed) && parsed.length) return { ok: true, year, dates: parsed, source: 'cache' };
    } catch {}
  }

  const datesSet = {};
  try {
    const res = UrlFetchApp.fetch(HK_HOLIDAY_PAGE_URL, { muteHttpExceptions: true });
    const html = res.getContentText() || '';

    const icsMatches = html.match(/https?:\/\/[^\s"'<>]+\.ics|\/[^\s"'<>]+\.ics/gi) || [];
    icsMatches.forEach(rawUrl => {
      const fullUrl = rawUrl.startsWith('http') ? rawUrl : `https://www.gov.hk${rawUrl}`;
      if (year && fullUrl.indexOf(year) === -1) return;
      try {
        const icsRes = UrlFetchApp.fetch(fullUrl, { muteHttpExceptions: true });
        const icsText = icsRes.getContentText() || '';
        const dtMatches = icsText.match(/DTSTART[^:\r\n]*:(\d{8})/g) || [];
        dtMatches.forEach(m => {
          const d8 = m.slice(-8);
          datesSet[`${d8.slice(0,4)}-${d8.slice(4,6)}-${d8.slice(6,8)}`] = true;
        });
      } catch {}
    });

    const cjkDates = html.match(/(\d{4})\s*年\s*(\d{1,2})\s*月\s*(\d{1,2})\s*日/g) || [];
    cjkDates.forEach(txt => {
      const m = txt.match(/(\d{4})\s*年\s*(\d{1,2})\s*月\s*(\d{1,2})\s*日/);
      if (m) datesSet[`${m[1]}-${('0'+m[2]).slice(-2)}-${('0'+m[3]).slice(-2)}`] = true;
    });
  } catch (e) {}

  const dates = Object.keys(datesSet).sort();
  if (dates.length) {
    cache.put(cacheKey, JSON.stringify(dates), 6 * 3600);
    const sh = getOrCreateSheet_(SHEET_NAMES.hkHolidays, ['date', 'year']);
    const existing = readSheetObjects_(SHEET_NAMES.hkHolidays);
    const mergedMap = {};
    existing.forEach(r => { if (r.date) mergedMap[normalizeIsoDate_(r.date)] = String(r.year || ''); });
    dates.forEach(d => { mergedMap[d] = d.slice(0, 4); });
    const allRows = Object.keys(mergedMap).sort().map(d => [d, mergedMap[d]]);
    sh.clearContents();
    sh.getRange(1, 1, 1, 2).setValues([['date', 'year']]);
    if (allRows.length) sh.getRange(2, 1, allRows.length, 2).setValues(allRows);
    return { ok: true, year, dates, source: 'gov_hk' };
  }

  const sheetDates = readSheetObjects_(SHEET_NAMES.hkHolidays)
    .map(r => normalizeIsoDate_(r.date))
    .filter(d => !year || d.indexOf(year) === 0);
  return { ok: sheetDates.length > 0, year, dates: sheetDates, source: 'sheet' };
}

function fetchYahooFx_(from, to, targetDate) {
  const sym = `${from}${to}=X`;
  try {
    const endObj = new Date(`${targetDate}T23:59:59Z`);
    const startObj = new Date(`${targetDate}T00:00:00Z`);
    startObj.setUTCDate(startObj.getUTCDate() - 10);
    const p1 = Math.floor(startObj.getTime() / 1000);
    const p2 = Math.floor(endObj.getTime() / 1000);
    const url = `https://query1.finance.yahoo.com/v8/finance/chart/${encodeURIComponent(sym)}?period1=${p1}&period2=${p2}&interval=1d`;
    const res = UrlFetchApp.fetch(url, {
      muteHttpExceptions: true,
      headers: { 'User-Agent': 'Mozilla/5.0' }
    });
    const json = JSON.parse(res.getContentText() || '{}');
    const result = json && json.chart && json.chart.result && json.chart.result[0];
    if (!result) return null;

    const ts = result.timestamp || [];
    const closes = (result.indicators && result.indicators.quote && result.indicators.quote[0] && result.indicators.quote[0].close) || [];
    let bestRate = 0;
    let bestDate = '';
    for (let i = 0; i < ts.length; i++) {
      const c = Number(closes[i]);
      if (!isFinite(c) || c <= 0) continue;
      const d = Utilities.formatDate(new Date(ts[i] * 1000), 'Asia/Hong_Kong', 'yyyy-MM-dd');
      if (d <= targetDate && (!bestDate || d >= bestDate)) {
        bestDate = d;
        bestRate = c;
      }
    }
    if (bestRate > 0) {
      return { rate: bestRate, effectiveDate: bestDate, fallback: bestDate !== targetDate, source: 'yahoo' };
    }
    const metaPrice = Number(result.meta && result.meta.regularMarketPrice);
    if (isFinite(metaPrice) && metaPrice > 0) {
      const today = Utilities.formatDate(new Date(), 'Asia/Hong_Kong', 'yyyy-MM-dd');
      return { rate: metaPrice, effectiveDate: today, fallback: targetDate < today, source: 'yahoo_meta' };
    }
  } catch (e) {}
  return null;
}

function handleFxRate_(from, to, dateStr) {
  const f = String(from || 'USD').toUpperCase();
  const t = String(to || 'HKD').toUpperCase();
  const targetDate = normalizeIsoDate_(dateStr) || Utilities.formatDate(new Date(), 'Asia/Hong_Kong', 'yyyy-MM-dd');
  if (f === t) return { ok: true, from: f, to: t, rate: 1, effectiveDate: targetDate, fallback: false, source: 'same' };

  const cache = CacheService.getScriptCache();
  const cacheKey = `fx_${f}_${t}_${targetDate}`;
  const cached = cache.get(cacheKey);
  if (cached) {
    try {
      const obj = JSON.parse(cached);
      if (obj && Number(obj.rate) > 0) return { ok: true, from: f, to: t, ...obj };
    } catch {}
  }

  const yahoo = fetchYahooFx_(f, t, targetDate);
  if (yahoo && yahoo.rate > 0) {
    cache.put(cacheKey, JSON.stringify(yahoo), targetDate < Utilities.formatDate(new Date(), 'Asia/Hong_Kong', 'yyyy-MM-dd') ? 24 * 3600 : 3600);
    return { ok: true, from: f, to: t, ...yahoo };
  }

  const today = Utilities.formatDate(new Date(), 'Asia/Hong_Kong', 'yyyy-MM-dd');
  const isHistorical = targetDate < today;
  if (isHistorical) {
    const startObj = new Date(`${targetDate}T00:00:00Z`);
    startObj.setUTCDate(startObj.getUTCDate() - 10);
    const startDate = Utilities.formatDate(startObj, 'UTC', 'yyyy-MM-dd');
    try {
      const url = `https://api.frankfurter.app/${startDate}..${encodeURIComponent(targetDate)}?from=${encodeURIComponent(f)}&to=${encodeURIComponent(t)}`;
      const res = UrlFetchApp.fetch(url, { muteHttpExceptions: true });
      const data = JSON.parse(res.getContentText() || '{}');
      const ratesByDate = data && data.rates ? data.rates : {};
      const dates = Object.keys(ratesByDate).sort();
      if (dates.length) {
        const effDate = dates[dates.length - 1];
        const rate = Number(ratesByDate[effDate] && ratesByDate[effDate][t]);
        if (rate && isFinite(rate)) {
          const payload = { rate, effectiveDate: effDate, fallback: effDate !== targetDate, source: 'frankfurter' };
          cache.put(cacheKey, JSON.stringify(payload), 24 * 3600);
          return { ok: true, from: f, to: t, ...payload };
        }
      }
    } catch (e) {}
  }

  try {
    const url = `https://api.frankfurter.app/latest?from=${encodeURIComponent(f)}&to=${encodeURIComponent(t)}`;
    const res = UrlFetchApp.fetch(url, { muteHttpExceptions: true });
    const data = JSON.parse(res.getContentText() || '{}');
    const rate = data && data.rates && Number(data.rates[t]);
    const effDate = normalizeIsoDate_(data && data.date) || today;
    if (rate && isFinite(rate)) {
      const payload = { rate, effectiveDate: effDate, fallback: isHistorical, source: 'frankfurter_latest' };
      cache.put(cacheKey, JSON.stringify(payload), 3600);
      return { ok: true, from: f, to: t, ...payload };
    }
  } catch (e) {}

  try {
    const url = `https://open.er-api.com/v6/latest/${encodeURIComponent(f)}`;
    const res = UrlFetchApp.fetch(url, { muteHttpExceptions: true });
    const data = JSON.parse(res.getContentText() || '{}');
    const rate = data && data.rates && Number(data.rates[t]);
    if (data && data.result === 'success' && rate && isFinite(rate)) {
      const payload = { rate, effectiveDate: today, fallback: isHistorical, source: 'er_api' };
      cache.put(cacheKey, JSON.stringify(payload), 3600);
      return { ok: true, from: f, to: t, ...payload };
    }
  } catch (e) {}

  return { ok: false, from: f, to: t, error: 'FX fetch failed' };
}

function handleStockQuote_(market, ticker, dateStr, mode) {
  const mkt = String(market || 'HK').toUpperCase();
  const clean = String(ticker || '').trim().toUpperCase().replace(/\.HK$/i, '');
  const yahooSym = mkt === 'HK' ? `${('0000' + clean).slice(-4)}.HK` : clean.replace(/\./g, '-');

  let price = 0, prevClose = 0, name = clean;
  try {
    const url = `https://query1.finance.yahoo.com/v8/finance/chart/${encodeURIComponent(yahooSym)}?range=5d&interval=1d`;
    const res = UrlFetchApp.fetch(url, {
      muteHttpExceptions: true,
      headers: { 'User-Agent': 'Mozilla/5.0' }
    });
    const json = JSON.parse(res.getContentText() || '{}');
    const meta = json?.chart?.result?.[0]?.meta;
    if (meta) {
      price = Number(meta.regularMarketPrice || meta.chartPreviousClose || 0);
      prevClose = Number(meta.chartPreviousClose || meta.previousClose || price || 0);
      name = meta.shortName || meta.longName || clean;
    }
  } catch (e) {}

  let fxToHkd = 1;
  let hkdToUsd = 0;
  if (mkt === 'US') {
    const fxRes = handleFxRate_('USD', 'HKD', dateStr);
    fxToHkd = fxRes.ok ? Number(fxRes.rate) : 0;
  }
  const hkdRes = handleFxRate_('HKD', 'USD', dateStr);
  if (hkdRes.ok) hkdToUsd = Number(hkdRes.rate);

  return { ok: true, market: mkt, ticker: clean, name, price, prevClose, fxToHkd, hkdToUsd };
}

function handleParseMortgageSchedule_(body) {
  const sheetUrl = String(body.sheetUrl || '').trim();
  const match = sheetUrl.match(/\/spreadsheets\/d\/([a-zA-Z0-9-_]+)/);
  if (match) {
    const ss = SpreadsheetApp.openById(match[1]);
    const sh = ss.getSheets()[0];
    const vals = sh.getDataRange().getValues();
    if (vals.length < 2) return { ok: false, error: '試算表無資料' };
    const headers = vals[0].map(h => String(h || '').trim());
    const schedule = vals.slice(1)
      .filter(r => r.some(v => String(v ?? '').trim() !== ''))
      .map(r => mapScheduleRow_(headers, r));
    return { ok: true, schedule };
  }
  return { ok: false, error: '請提供有效的 Google Sheet 連結（PDF/Excel 建議先轉存為 Google Sheet）' };
}

function mapScheduleRow_(headers, row) {
  const getCol = patterns => {
    const idx = headers.findIndex(h => {
      const s = String(h || '').replace(/\s+/g, '');
      return patterns.some(p => s.indexOf(p) !== -1);
    });
    return idx >= 0 ? row[idx] : '';
  };
  const toNum = v => {
    const n = Number(String(v ?? '').replace(/[,$\sHKDhkd]/g, ''));
    return isFinite(n) ? n : 0;
  };
  const payment = toNum(getCol(['每月還款額', '應繳', 'Payment']));
  const interest = toNum(getCol(['償還利息', '利息部分', 'Interest']));
  const principalRaw = getCol(['償還本金', '本金部分', 'Principal']);
  const principal = principalRaw !== '' ? toNum(principalRaw) : Number((payment - interest).toFixed(2));
  const rateRaw = String(getCol(['適用年利率', '年利率', 'Rate']) || '').trim();
  const annualRate = rateRaw ? normalizeRateStr_(rateRaw) : '';

  return {
    period: getCol(['期數', 'Period']),
    dueDate: normalizeIsoDate_(getCol(['還款日期', '繳款日', 'DueDate', 'Date'])),
    annualRate,
    openingBalance: toNum(getCol(['期初本金餘額', '期初餘額', 'Opening'])),
    payment,
    interest,
    principal,
    closingBalance: toNum(getCol(['期末剩餘本金', '期末餘額', 'Closing']))
  };
}
