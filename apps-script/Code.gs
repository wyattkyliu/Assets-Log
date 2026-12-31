const SS = SpreadsheetApp.getActiveSpreadsheet();
const ARCHIVE_ROW_THRESHOLD = 1500;

const HEADERS = {
  Snapshots: ['snapDate','cashTotal','equitiesHkVal','equitiesUsVal','equitiesVal','bondsVal','propertyVal','propertyEquity','mortgageDebt','cardDebt','totalAssets','totalLiabilities','netWorth','notes'],
  Cash_Accounts: ['snapDate','rowId','alias','last4','bucket','ccy','balance','fxRate','amountHkd'],
  Credit_Cards: ['snapDate','rowId','alias','last4','dueDate','balance'],
  Broker_Cash: ['snapDate','rowId','broker','hkd','usd','usdFx'],
  Equities: ['snapDate','rowId','broker','market','ticker','name','shares','avgCost','price','prevClose','fxRate','marketValueHkd'],
  Trades: ['snapDate','rowId','date','broker','market','ticker','side','qty','price','fee'],
  Dividends: ['snapDate','rowId','date','broker','ticker','ccy','gross','fee'],
  Property_Valuations: ['snapDate','source1','val1','avgHkd'],
  _Quotes: ['symbol','targetDate','name','price','prevClose','fxToHkd','updatedAt']
};

function normalizeDateKey(val) {
  if (val instanceof Date) {
    const tz = SS.getSpreadsheetTimeZone() || 'Asia/Hong_Kong';
    return Utilities.formatDate(val, tz, 'yyyy-MM-dd');
  }
  const s = String(val ?? '').trim();
  if (/^\d{4}-\d{2}-\d{2}$/.test(s)) return s;
  const m = s.match(/(\d{4})-(\d{2})-(\d{2})/);
  return m ? `${m[1]}-${m[2]}-${m[3]}` : s;
}

function formatCellValue(val) {
  if (val instanceof Date) return normalizeDateKey(val);
  const s = String(val ?? '');
  return s.startsWith('@') ? s.slice(1) : val;
}

function doGet(e) {
  const p = e.parameter || {};
  const action = p.action || 'bootstrap';
  if (action === 'fxRate') return jsonOut(getFxToHkd(String(p.ccy || 'USD').toUpperCase(), String(p.date || '')));
  if (action === 'stockQuote') return jsonOut(getStockQuote(String(p.market || 'HK').toUpperCase(), String(p.ticker || ''), String(p.date || '')));
  if (action === 'bootstrap') {
    return jsonOut({
      snapshots: readSheetWithArchives('Snapshots'),
      deposits: readSheetWithArchives('Cash_Accounts'),
      cards: readSheetWithArchives('Credit_Cards'),
      brokerCash: readSheetWithArchives('Broker_Cash'),
      equities: readSheetWithArchives('Equities'),
      trades: readSheetWithArchives('Trades'),
      dividends: readSheetWithArchives('Dividends')
    });
  }
  return jsonOut({ error: 'Unknown action' });
}

function doPost(e) {
  const body = JSON.parse(e.postData.contents || '{}');
  const lock = LockService.getScriptLock();
  lock.waitLock(20000);
  try {
    if (body.action === 'syncAll') {
      const snap = body.snapshot || {};
      const d = normalizeDateKey(snap.snapDate || '');
      if (!d) return jsonOut({ error: 'Missing snapDate' });
      snap.snapDate = d;
      Object.keys(HEADERS).forEach(n => ensureSheet(n, HEADERS[n]));
      upsertRow('Snapshots', HEADERS.Snapshots, snap);

      replaceByDate('Cash_Accounts', HEADERS.Cash_Accounts, d, (body.deposits || []).map(x => {
        const ccy = String(x.ccy || 'HKD').toUpperCase();
        const fx = ccy === 'HKD' ? 1 : Number(x.fxRate || 1);
        const bal = Number(x.balance ?? x.closing ?? x.amount ?? 0);
        return [d, x.rowId || '', x.alias || '', '@' + String(x.last4 || '').slice(-4), x.bucket || 'HKD_SAV', ccy, bal, fx, bal * fx];
      }));
      replaceByDate('Credit_Cards', HEADERS.Credit_Cards, d, (body.cards || []).map(x => [d, x.rowId || '', x.alias || '', '@' + String(x.last4 || '').slice(-4), normalizeDateKey(x.dueDate || ''), Number(x.balance || 0)]));
      replaceByDate('Broker_Cash', HEADERS.Broker_Cash, d, (body.brokerCash || []).map(x => [d, x.rowId || '', x.broker || '', Number(x.hkd || 0), Number(x.usd || 0), Number(x.usdFx || 7.78)]));
      replaceByDate('Equities', HEADERS.Equities, d, (body.equities || []).map(x => {
        const fx = String(x.market || 'HK').toUpperCase() === 'US' ? Number(x.fxRate || 7.78) : 1;
        const sh = Number(x.shares || 0), pr = Number(x.price || 0);
        return [d, x.rowId || '', x.broker || '', x.market || 'HK', '@' + String(x.ticker || '').trim().toUpperCase(), x.name || '', sh, Number(x.avgCost || 0), pr, Number(x.prevClose || pr), fx, sh * pr * fx];
      }));
      replaceByDate('Trades', HEADERS.Trades, d, (body.trades || []).map(x => [d, x.rowId || '', normalizeDateKey(x.date || d), x.broker || '', x.market || 'HK', '@' + String(x.ticker || '').trim().toUpperCase(), x.side || 'BUY', Number(x.qty || 0), Number(x.price || 0), Number(x.fee || 0)]));
      replaceByDate('Dividends', HEADERS.Dividends, d, (body.dividends || []).map(x => [d, x.rowId || '', normalizeDateKey(x.date || d), x.broker || '', '@' + String(x.ticker || '').trim().toUpperCase(), x.ccy || 'HKD', Number(x.gross || 0), Number(x.fee || 0)]));
      replaceByDate('Property_Valuations', HEADERS.Property_Valuations, d, [[d, 'MANUAL', Number(snap.propertyVal || 0), Number(snap.propertyVal || 0)]]);

      const archivedName = archiveOldRowsIfNeeded();
      SpreadsheetApp.flush();
      return jsonOut({ ok: true, snapDate: d, archived: archivedName || '' });
    }

    if (body.action === 'deleteSnapshot') {
      const d = normalizeDateKey(body.snapDate || '');
      if (!d) return jsonOut({ error: 'Missing snapDate' });
      ['Snapshots', 'Cash_Accounts', 'Credit_Cards', 'Broker_Cash', 'Equities', 'Trades', 'Dividends', 'Property_Valuations']
        .forEach(name => replaceByDate(name, HEADERS[name], d, []));
      SpreadsheetApp.flush();
      return jsonOut({ ok: true, deleted: d });
    }

    return jsonOut({ error: 'Unsupported action' });
  } finally {
    lock.releaseLock();
  }
}

function archiveOldRowsIfNeeded() {
  const snapSh = SS.getSheetByName('Snapshots');
  if (!snapSh || snapSh.getLastRow() <= ARCHIVE_ROW_THRESHOLD) return '';
  const vals = snapSh.getDataRange().getValues();
  const dates = vals.slice(1).map(r => normalizeDateKey(r[0])).filter(Boolean).sort();
  if (dates.length <= 12) return '';
  const cutoffDate = dates[Math.floor(dates.length / 2)];
  const archiveYear = cutoffDate.slice(0, 4) || 'Archive';
  let archivedAny = '';

  ['Snapshots', 'Cash_Accounts', 'Credit_Cards', 'Broker_Cash', 'Equities', 'Trades', 'Dividends', 'Property_Valuations'].forEach(name => {
    const sh = SS.getSheetByName(name);
    if (!sh || sh.getLastRow() < 2) return;
    const data = sh.getDataRange().getValues();
    const hdr = data[0];
    const kept = [hdr];
    const older = [];
    data.slice(1).forEach(r => {
      const d = normalizeDateKey(r[0]);
      if (d && d < cutoffDate) older.push(r);
      else kept.push(r);
    });
    if (!older.length) return;
    const archName = `${name}_Archive_${archiveYear}`;
    const archSh = ensureSheet(archName, hdr);
    archSh.getRange(archSh.getLastRow() + 1, 1, older.length, hdr.length).setValues(older);
    sh.clearContents();
    sh.getRange(1, 1, kept.length, hdr.length).setValues(kept);
    archivedAny = archName;
  });
  return archivedAny;
}

function readSheetWithArchives(baseName) {
  const rows = readSheet(baseName);
  const sheets = SS.getSheets();
  sheets.forEach(sh => {
    const title = sh.getName();
    if (title.indexOf(baseName + '_Archive_') === 0 && sh.getLastRow() >= 2) {
      const vals = sh.getDataRange().getValues();
      const h = vals[0];
      vals.slice(1).forEach(r => rows.push(Object.fromEntries(h.map((k, i) => [k, formatCellValue(r[i])]))));
    }
  });
  return rows;
}

function getStockQuote(market, ticker, dateStr) {
  const clean = String(ticker || '').trim().toUpperCase().replace(/\.HK$/i, '');
  const fxObj = market === 'US' ? getFxToHkd('USD', dateStr) : { rate: 1 };
  const fxToHkd = Number(fxObj.rate) || 7.78;

  const yahooSym = market === 'HK' ? `${clean.padStart(4, '0')}.HK` : clean;
  try {
    const url = `https://query1.finance.yahoo.com/v8/finance/chart/${encodeURIComponent(yahooSym)}?interval=1d&range=5d`;
    const res = UrlFetchApp.fetch(url, { muteHttpExceptions: true, headers: { 'User-Agent': 'Mozilla/5.0' } });
    if (res.getResponseCode() === 200) {
      const j = JSON.parse(res.getContentText());
      const meta = j && j.chart && j.chart.result && j.chart.result[0] && j.chart.result[0].meta;
      if (meta && typeof meta.regularMarketPrice === 'number') {
        const price = Number(meta.regularMarketPrice);
        return { market, ticker: clean, symbol: yahooSym, source: 'yahoo', name: meta.shortName || meta.longName || clean, price, prevClose: Number(meta.chartPreviousClose || meta.previousClose || price), fxToHkd };
      }
    }
  } catch (err) {}

  const stooqSym = market === 'HK' ? `${clean.replace(/^0+/, '')}.hk` : `${clean.toLowerCase()}.us`;
  try {
    const sRes = UrlFetchApp.fetch(`https://stooq.com/q/l/?s=${encodeURIComponent(stooqSym)}&f=sd2t2ohlcvn&e=csv`, { muteHttpExceptions: true });
    if (sRes.getResponseCode() === 200) {
      const lines = sRes.getContentText().trim().split('\n');
      if (lines.length >= 1) {
        const cols = lines[0].split(',');
        const close = Number(cols[6]);
        if (!isNaN(close) && close > 0) {
          return { market, ticker: clean, symbol: stooqSym, source: 'stooq', name: (cols[8] || '').replace(/"/g, '') || clean, price: close, prevClose: close, fxToHkd };
        }
      }
    }
  } catch (err) {}

  const gfSym = market === 'HK' ? `HKG:${clean.padStart(4, '0')}` : clean;
  const qSh = ensureSheet('_Quotes', HEADERS._Quotes);
  qSh.getRange('A2:G2').setValues([[
    gfSym, dateStr || 'latest',
    `=IFERROR(GOOGLEFINANCE("${gfSym}","name"),"")`,
    `=IFERROR(GOOGLEFINANCE("${gfSym}","price"),"")`,
    `=IFERROR(GOOGLEFINANCE("${gfSym}","closeyester"),"")`,
    market === 'US' ? `=IFERROR(GOOGLEFINANCE("CURRENCY:USDHKD"),${fxToHkd})` : 1,
    new Date().toISOString()
  ]]);
  SpreadsheetApp.flush();
  Utilities.sleep(1500);
  const vals = qSh.getRange('C2:F2').getValues()[0];
  return { market, ticker: clean, symbol: gfSym, source: 'googlefinance', name: String(vals[0] || ''), price: Number(vals[1]) || null, prevClose: Number(vals[2]) || null, fxToHkd: Number(vals[3]) || fxToHkd };
}

function getFxToHkd(ccy, dateStr) {
  if (ccy === 'HKD') return { ccy: 'HKD', rate: 1 };
  const safe = /^\d{4}-\d{2}-\d{2}$/.test(dateStr) ? dateStr : 'latest';
  for (const url of [`https://api.frankfurter.app/${safe}?from=${encodeURIComponent(ccy)}&to=HKD`, `https://api.frankfurter.app/latest?from=${encodeURIComponent(ccy)}&to=HKD`]) {
    try {
      const r = UrlFetchApp.fetch(url, { muteHttpExceptions: true });
      if (r.getResponseCode() === 200) {
        const j = JSON.parse(r.getContentText());
        if (j && j.rates && j.rates.HKD) return { ccy, rate: Number(j.rates.HKD), date: j.date };
      }
    } catch (err) {}
  }
  return { ccy, rate: null };
}

function ensureSheet(name, headers) {
  let sh = SS.getSheetByName(name);
  if (!sh) sh = SS.insertSheet(name);
  if (sh.getLastRow() === 0) sh.getRange(1, 1, 1, headers.length).setValues([headers]);
  return sh;
}

function readSheet(name) {
  const sh = SS.getSheetByName(name);
  if (!sh || sh.getLastRow() < 2) return [];
  const vals = sh.getDataRange().getValues();
  const h = vals[0];
  return vals.slice(1).map(row => Object.fromEntries(h.map((k, i) => [k, formatCellValue(row[i])])));
}

function upsertRow(name, headers, obj) {
  const sh = SS.getSheetByName(name);
  const vals = sh.getDataRange().getValues();
  const targetKey = normalizeDateKey(obj[headers[0]]);
  const row = headers.map(k => obj[k] ?? '');
  for (let i = 1; i < vals.length; i++) {
    if (normalizeDateKey(vals[i][0]) === targetKey) {
      sh.getRange(i + 1, 1, 1, row.length).setValues([row]);
      return;
    }
  }
  sh.appendRow(row);
}

function replaceByDate(name, headers, dateStr, rows) {
  const sh = ensureSheet(name, headers);
  const vals = sh.getDataRange().getValues();
  const targetKey = normalizeDateKey(dateStr);
  const kept = [headers];
  for (let i = 1; i < vals.length; i++) {
    if (normalizeDateKey(vals[i][0]) !== targetKey) kept.push(vals[i]);
  }
  rows.forEach(r => kept.push(r));
  sh.clearContents();
  sh.getRange(1, 1, kept.length, headers.length).setValues(kept);
}

function jsonOut(obj) { return ContentService.createTextOutput(JSON.stringify(obj)).setMimeType(ContentService.MimeType.JSON); }
