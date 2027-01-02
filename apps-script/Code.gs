const SHEET_NAMES = {
  SNAPSHOTS: 'Snapshots',
  DEPOSITS: 'Deposits',
  CARDS: 'Cards',
  BROKER_CASH: 'BrokerCash',
  EQUITIES: 'Equities',
  TRADES: 'Trades',
  DIVIDENDS: 'Dividends',
  MORTGAGE_SCHEDULE: 'MortgageSchedule',
  MORTGAGE_PAYMENTS: 'MortgagePayments'
};

const SCHEMAS = {
  [SHEET_NAMES.SNAPSHOTS]: [
    'snapDate', 'propertyVal', 'bondsVal', 'mortgageDebt', 'cardDebt',
    'cashTotal', 'brokerCashHkd', 'equitiesHkVal', 'equitiesUsValUsd',
    'equitiesUsVal', 'equitiesVal', 'totalAssets', 'totalLiabilities',
    'netWorth', 'notes', 'updatedAt'
  ],
  [SHEET_NAMES.DEPOSITS]: [
    'snapDate', 'rowId', 'alias', 'last4', 'bucket', 'ccy',
    'balance', 'fxRate', 'hkdVal'
  ],
  [SHEET_NAMES.CARDS]: [
    'snapDate', 'rowId', 'alias', 'last4', 'dueDate',
    'repayDate', 'paid', 'balance'
  ],
  [SHEET_NAMES.BROKER_CASH]: [
    'snapDate', 'rowId', 'broker', 'hkd', 'usd', 'usdFx'
  ],
  [SHEET_NAMES.EQUITIES]: [
    'snapDate', 'rowId', 'broker', 'market', 'ticker', 'name',
    'shares', 'avgCost', 'price', 'prevClose', 'fxRate'
  ],
  [SHEET_NAMES.TRADES]: [
    'snapDate', 'rowId', 'date', 'broker', 'market', 'ticker',
    'side', 'qty', 'price', 'fee'
  ],
  [SHEET_NAMES.DIVIDENDS]: [
    'snapDate', 'rowId', 'date', 'broker', 'market', 'ticker',
    'type', 'ccy', 'gross', 'sharesIssued', 'convPrice', 'fee', 'note'
  ],
  [SHEET_NAMES.MORTGAGE_SCHEDULE]: [
    'period', 'dueDate', 'days', 'annualRate', 'openingBalance',
    'payment', 'interest', 'principal', 'closingBalance'
  ],
  [SHEET_NAMES.MORTGAGE_PAYMENTS]: [
    'rowId', 'date', 'period', 'days', 'annualRate', 'openingBalance',
    'payment', 'interest', 'principal', 'closingBalance', 'payer1Amt', 'payer2Amt'
  ]
};

function doGet(e) {
  try {
    const p = (e && e.parameter) || {};
    const action = String(p.action || 'bootstrap');

    if (action === 'bootstrap') {
      return jsonOut_(handleBootstrap_());
    }
    if (action === 'fxRate') {
      return jsonOut_(handleFxRate_(p.from, p.to, p.date));
    }
    if (action === 'stockQuote') {
      return jsonOut_(handleStockQuote_(p.market, p.ticker, p.date, p.mode));
    }
    return jsonOut_({ ok: false, error: 'Unknown GET action: ' + action });
  } catch (err) {
    return jsonOut_({ ok: false, error: err && err.message ? err.message : String(err) });
  }
}

function doPost(e) {
  const lock = LockService.getScriptLock();
  lock.waitLock(20000);
  try {
    const raw = (e && e.postData && e.postData.contents) || '{}';
    const body = JSON.parse(raw);
    const action = String(body.action || '');

    if (action === 'syncAll') {
      return jsonOut_(handleSyncAll_(body));
    }
    if (action === 'deleteSnapshot') {
      return jsonOut_(handleDeleteSnapshot_(body.snapDate));
    }
    if (action === 'parseMortgageSchedule') {
      return jsonOut_(handleParseMortgageSchedule_(body));
    }
    return jsonOut_({ ok: false, error: 'Unknown POST action: ' + action });
  } catch (err) {
    return jsonOut_({ ok: false, error: err && err.message ? err.message : String(err) });
  } finally {
    try { lock.releaseLock(); } catch (_) {}
  }
}

function jsonOut_(obj) {
  return ContentService
    .createTextOutput(JSON.stringify(obj))
    .setMimeType(ContentService.MimeType.JSON);
}

function getOrCreateSheet_(name) {
  const ss = SpreadsheetApp.getActiveSpreadsheet();
  let sh = ss.getSheetByName(name);
  if (!sh) sh = ss.insertSheet(name);
  const schema = SCHEMAS[name];
  if (schema && schema.length) {
    ensureHeaders_(sh, schema);
  }
  return sh;
}

function ensureHeaders_(sh, schema) {
  const lastCol = Math.max(sh.getLastColumn(), schema.length);
  const current = sh.getLastRow() > 0 ? sh.getRange(1, 1, 1, lastCol).getValues()[0] : [];
  const trimmed = current.map(v => String(v || '').trim());
  const isEmpty = trimmed.every(v => v === '');
  if (isEmpty) {
    sh.getRange(1, 1, 1, schema.length).setValues([schema]);
    return;
  }
  // 自動補齊新增欄位（保留既有欄位順序）
  let nextCol = sh.getLastColumn() + 1;
  schema.forEach(col => {
    if (trimmed.indexOf(col) === -1) {
      sh.getRange(1, nextCol).setValue(col);
      trimmed.push(col);
      nextCol++;
    }
  });
}

function readSheetObjects_(name) {
  const sh = getOrCreateSheet_(name);
  const lastRow = sh.getLastRow();
  const lastCol = sh.getLastColumn();
  if (lastRow < 2 || lastCol < 1) return [];
  const headers = sh.getRange(1, 1, 1, lastCol).getValues()[0].map(h => String(h || '').trim());
  const rows = sh.getRange(2, 1, lastRow - 1, lastCol).getValues();
  return rows
    .filter(r => r.some(cell => cell !== '' && cell !== null && cell !== undefined))
    .map(r => {
      const obj = {};
      headers.forEach((h, i) => {
        if (!h) return;
        let val = r[i];
        if (val instanceof Date) {
          val = Utilities.formatDate(val, Session.getScriptTimeZone() || 'Asia/Hong_Kong', 'yyyy-MM-dd');
        }
        obj[h] = val;
      });
      return obj;
    });
}

function replaceRowsBySnapDate_(sheetName, snapDate, items) {
  const sh = getOrCreateSheet_(sheetName);
  const schema = SCHEMAS[sheetName];
  const lastRow = sh.getLastRow();
  const lastCol = sh.getLastColumn();
  const headers = lastRow > 0 ? sh.getRange(1, 1, 1, lastCol).getValues()[0].map(h => String(h || '').trim()) : schema;
  const dateColIdx = headers.indexOf('snapDate');

  let kept = [];
  if (lastRow >= 2 && dateColIdx >= 0) {
    const existing = sh.getRange(2, 1, lastRow - 1, lastCol).getValues();
    kept = existing.filter(r => normalizeIsoDate_(r[dateColIdx]) !== snapDate);
  }

  const newRows = (Array.isArray(items) ? items : []).map(it => {
    const record = Object.assign({}, it, { snapDate: snapDate });
    return headers.map(h => record[h] !== undefined ? record[h] : '');
  });

  const combined = kept.concat(newRows);
  if (lastRow >= 2) {
    sh.getRange(2, 1, lastRow - 1, lastCol).clearContent();
  }
  if (combined.length > 0) {
    sh.getRange(2, 1, combined.length, headers.length).setValues(combined);
  }
}

function replaceAllRows_(sheetName, items) {
  const sh = getOrCreateSheet_(sheetName);
  const schema = SCHEMAS[sheetName];
  const lastRow = sh.getLastRow();
  const lastCol = sh.getLastColumn();
  const headers = lastRow > 0 ? sh.getRange(1, 1, 1, lastCol).getValues()[0].map(h => String(h || '').trim()) : schema;

  if (lastRow >= 2) {
    sh.getRange(2, 1, lastRow - 1, lastCol).clearContent();
  }
  const rows = (Array.isArray(items) ? items : []).map(it =>
    headers.map(h => (it && it[h] !== undefined) ? it[h] : '')
  );
  if (rows.length > 0) {
    sh.getRange(2, 1, rows.length, headers.length).setValues(rows);
  }
}

function normalizeIsoDate_(val) {
  if (!val) return '';
  if (val instanceof Date) {
    return Utilities.formatDate(val, Session.getScriptTimeZone() || 'Asia/Hong_Kong', 'yyyy-MM-dd');
  }
  const s = String(val).trim();
  const m = s.match(/(\d{4})[\/\-](\d{1,2})[\/\-](\d{1,2})/);
  if (m) return m[1] + '-' + ('0' + m[2]).slice(-2) + '-' + ('0' + m[3]).slice(-2);
  return s;
}

function handleBootstrap_() {
  return {
    ok: true,
    snapshots: readSheetObjects_(SHEET_NAMES.SNAPSHOTS),
    deposits: readSheetObjects_(SHEET_NAMES.DEPOSITS),
    cards: readSheetObjects_(SHEET_NAMES.CARDS),
    brokerCash: readSheetObjects_(SHEET_NAMES.BROKER_CASH),
    equities: readSheetObjects_(SHEET_NAMES.EQUITIES),
    trades: readSheetObjects_(SHEET_NAMES.TRADES),
    dividends: readSheetObjects_(SHEET_NAMES.DIVIDENDS),
    mortgageSchedule: readSheetObjects_(SHEET_NAMES.MORTGAGE_SCHEDULE),
    mortgagePayments: readSheetObjects_(SHEET_NAMES.MORTGAGE_PAYMENTS)
  };
}

function handleSyncAll_(body) {
  const snap = body.snapshot || {};
  const snapDate = normalizeIsoDate_(snap.snapDate);
  if (!snapDate) throw new Error('缺少 snapDate');

  const snapRecord = Object.assign({}, snap, {
    snapDate: snapDate,
    updatedAt: new Date().toISOString()
  });
  replaceRowsBySnapDate_(SHEET_NAMES.SNAPSHOTS, snapDate, [snapRecord]);
  replaceRowsBySnapDate_(SHEET_NAMES.DEPOSITS, snapDate, body.deposits || snap.deposits || []);
  replaceRowsBySnapDate_(SHEET_NAMES.CARDS, snapDate, body.cards || snap.cards || []);
  replaceRowsBySnapDate_(SHEET_NAMES.BROKER_CASH, snapDate, body.brokerCash || snap.brokerCash || []);
  replaceRowsBySnapDate_(SHEET_NAMES.EQUITIES, snapDate, body.equities || snap.equities || []);
  replaceRowsBySnapDate_(SHEET_NAMES.TRADES, snapDate, body.trades || snap.trades || []);
  replaceRowsBySnapDate_(SHEET_NAMES.DIVIDENDS, snapDate, body.dividends || snap.dividends || []);

  if (Array.isArray(body.mortgageSchedule)) {
    replaceAllRows_(SHEET_NAMES.MORTGAGE_SCHEDULE, body.mortgageSchedule);
  }
  if (Array.isArray(body.mortgagePayments)) {
    replaceAllRows_(SHEET_NAMES.MORTGAGE_PAYMENTS, body.mortgagePayments);
  }

  return { ok: true, snapDate: snapDate };
}

function handleDeleteSnapshot_(snapDateRaw) {
  const snapDate = normalizeIsoDate_(snapDateRaw);
  if (!snapDate) throw new Error('缺少 snapDate');

  [
    SHEET_NAMES.SNAPSHOTS,
    SHEET_NAMES.DEPOSITS,
    SHEET_NAMES.CARDS,
    SHEET_NAMES.BROKER_CASH,
    SHEET_NAMES.EQUITIES,
    SHEET_NAMES.TRADES,
    SHEET_NAMES.DIVIDENDS
  ].forEach(name => replaceRowsBySnapDate_(name, snapDate, []));

  return { ok: true, snapDate: snapDate };
}

function handleFxRate_(fromRaw, toRaw, dateStr) {
  const from = String(fromRaw || 'USD').trim().toUpperCase();
  const to = String(toRaw || 'HKD').trim().toUpperCase();
  if (from === to) return { ok: true, from: from, to: to, rate: 1 };

  const cache = CacheService.getScriptCache();
  const cacheKey = 'fx_' + from + '_' + to + '_' + (dateStr || 'latest');
  const cached = cache.get(cacheKey);
  if (cached) return { ok: true, from: from, to: to, rate: Number(cached) };

  let rate = 0;
  try {
    const url = 'https://open.er-api.com/v6/latest/' + encodeURIComponent(from);
    const res = UrlFetchApp.fetch(url, { muteHttpExceptions: true });
    if (res.getResponseCode() === 200) {
      const data = JSON.parse(res.getContentText());
      if (data && data.rates && typeof data.rates[to] === 'number') {
        rate = Number(data.rates[to]);
      }
    }
  } catch (_) {}

  if (!rate && from === 'USD' && to === 'HKD') rate = 7.78;
  if (!rate && from === 'HKD' && to === 'USD') rate = 1 / 7.78;

  if (rate > 0) cache.put(cacheKey, String(rate), 1800);
  return { ok: rate > 0, from: from, to: to, rate: rate };
}

function handleStockQuote_(marketRaw, tickerRaw, dateStr, mode) {
  const market = String(marketRaw || 'HK').trim().toUpperCase();
  const rawTicker = String(tickerRaw || '').trim().toUpperCase();
  const cleanTicker = rawTicker.replace(/\.HK$/i, '');
  if (!cleanTicker) return { ok: false, error: '缺少股票代號' };

  const symbol = market === 'HK'
    ? (('0000' + cleanTicker).slice(-4) + '.HK')
    : cleanTicker;

  const cache = CacheService.getScriptCache();
  const cacheKey = 'q_' + market + '_' + symbol + '_' + (mode || 'live') + '_' + (dateStr || '');
  const cached = cache.get(cacheKey);
  if (cached) {
    try { return JSON.parse(cached); } catch (_) {}
  }

  let price = 0;
  let prevClose = 0;
  let name = cleanTicker;

  try {
    const url = 'https://query1.finance.yahoo.com/v8/finance/chart/' + encodeURIComponent(symbol) + '?range=5d&interval=1d';
    const res = UrlFetchApp.fetch(url, {
      muteHttpExceptions: true,
      headers: { 'User-Agent': 'Mozilla/5.0' }
    });
    if (res.getResponseCode() === 200) {
      const json = JSON.parse(res.getContentText());
      const result = json && json.chart && json.chart.result && json.chart.result[0];
      const meta = (result && result.meta) || {};
      price = Number(meta.regularMarketPrice || meta.previousClose || 0);
      prevClose = Number(meta.chartPreviousClose || meta.previousClose || price);
      name = String(meta.shortName || meta.longName || cleanTicker);
    }
  } catch (_) {}

  const fxRes = handleFxRate_('USD', 'HKD', dateStr);
  const fxToHkd = Number(fxRes.rate || 7.78);
  const hkdToUsd = fxToHkd > 0 ? (1 / fxToHkd) : 0;

  const out = {
    ok: price > 0,
    market: market,
    ticker: cleanTicker,
    name: name,
    price: price,
    prevClose: prevClose,
    fxToHkd: fxToHkd,
    hkdToUsd: hkdToUsd
  };
  if (price > 0) cache.put(cacheKey, JSON.stringify(out), 300);
  return out;
}

function handleParseMortgageSchedule_(body) {
  let rows = [];

  if (body.sheetUrl) {
    const m = String(body.sheetUrl).match(/\/spreadsheets\/d\/([a-zA-Z0-9-_]+)/);
    if (!m) throw new Error('無效的 Google Sheet 連結');
    const ss = SpreadsheetApp.openById(m[1]);
    const sh = ss.getSheets()[0];
    rows = sh.getDataRange().getValues();
  } else if (body.fileBase64) {
    const name = String(body.fileName || '').toLowerCase();
    const bytes = Utilities.base64Decode(body.fileBase64);
    const text = Utilities.newBlob(bytes).getDataAsString('UTF-8');
    if (name.endsWith('.csv') || text.indexOf(',') !== -1 || text.indexOf('\t') !== -1) {
      const sep = text.indexOf('\t') !== -1 && text.indexOf(',') === -1 ? '\t' : ',';
      rows = Utilities.parseCsv(text, sep);
    } else {
      throw new Error('目前 Apps Script 僅直接支援 Google Sheet 與 CSV；XLSX/PDF 請先轉存為 CSV 或 Google Sheet 再抓取。');
    }
  }

  if (!rows || rows.length < 2) {
    throw new Error('還款表內容為空或格式不符');
  }

  const headers = rows[0].map(h => String(h || '').trim());
  const schedule = rows.slice(1)
    .filter(r => r.some(c => c !== '' && c !== null && c !== undefined))
    .map(r => mapScheduleRow_(headers, r))
    .filter(item => item.period !== '' || item.dueDate !== '' || item.payment > 0 || item.principal > 0);

  replaceAllRows_(SHEET_NAMES.MORTGAGE_SCHEDULE, schedule);
  return { ok: true, schedule: schedule };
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
  return {
    period: getCol(['期數', 'Period']),
    dueDate: normalizeIsoDate_(getCol(['還款日期', '繳款日', 'DueDate', 'Date'])),
    days: getCol(['計息日數', 'Days']),
    annualRate: String(getCol(['適用年利率', '年利率', 'Rate']) || '').trim(),
    openingBalance: toNum(getCol(['期初本金餘額', '期初餘額', 'Opening'])),
    payment: toNum(getCol(['每月還款額', '應繳', 'Payment'])),
    interest: toNum(getCol(['償還利息', '利息部分', 'Interest'])),
    principal: toNum(getCol(['償還本金', '本金部分', 'Principal'])),
    closingBalance: toNum(getCol(['期末剩餘本金', '期末餘額', 'Closing']))
  };
}
