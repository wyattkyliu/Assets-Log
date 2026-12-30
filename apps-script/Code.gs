const SS = SpreadsheetApp.getActiveSpreadsheet();

const HEADERS = {
  Snapshots: ['snapDate','cashTotal','equitiesHkVal','equitiesUsVal','equitiesVal','bondsVal','propertyVal','propertyEquity','mortgageDebt','cardDebt','totalAssets','totalLiabilities','netWorth','notes'],
  Cash_Accounts: ['snapDate','rowId','alias','last4','bucket','ccy','opening','closing','fxRate','amountHkd'],
  Credit_Cards: ['snapDate','rowId','alias','last4','dueDate','balance'],
  Broker_Cash: ['snapDate','rowId','broker','hkd','usd','usdFx'],
  Equities: ['snapDate','rowId','broker','market','ticker','name','shares','avgCost','price','prevClose','fxRate','marketValueHkd'],
  Trades: ['snapDate','rowId','date','broker','market','ticker','side','qty','price','fee'],
  Dividends: ['snapDate','rowId','date','broker','ticker','ccy','gross','fee'],
  Property_Valuations: ['snapDate','source1','val1','avgHkd'],
  _Quotes: ['symbol','targetDate','name','price','prevClose','fxToHkd','updatedAt']
};

function doGet(e) {
  const p = e.parameter || {};
  const action = p.action || 'bootstrap';
  if (action === 'fxRate') return jsonOut(getFxToHkd(String(p.ccy || 'USD').toUpperCase(), String(p.date || '')));
  if (action === 'stockQuote') return jsonOut(getStockQuote(String(p.market || 'HK').toUpperCase(), String(p.ticker || ''), String(p.date || '')));
  if (action === 'bootstrap') {
    return jsonOut({
      snapshots: readSheet('Snapshots'),
      deposits: readSheet('Cash_Accounts'),
      cards: readSheet('Credit_Cards'),
      brokerCash: readSheet('Broker_Cash'),
      equities: readSheet('Equities'),
      trades: readSheet('Trades'),
      dividends: readSheet('Dividends')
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
      const d = String(snap.snapDate || '');
      if (!d) return jsonOut({ error: 'Missing snapDate' });
      Object.keys(HEADERS).forEach(n => ensureSheet(n, HEADERS[n]));
      upsertRow('Snapshots', HEADERS.Snapshots, snap);

      replaceByDate('Cash_Accounts', HEADERS.Cash_Accounts, d, (body.deposits || []).map(x => {
        const ccy = String(x.ccy || 'HKD').toUpperCase();
        const fx = ccy === 'HKD' ? 1 : Number(x.fxRate || 1);
        const closing = Number(x.closing ?? x.amount ?? 0);
        return [d, x.rowId || '', x.alias || '', '@' + String(x.last4 || '').slice(-4), x.bucket || 'HKD_SAV', ccy, Number(x.opening || 0), closing, fx, closing * fx];
      }));
      replaceByDate('Credit_Cards', HEADERS.Credit_Cards, d, (body.cards || []).map(x => [d, x.rowId || '', x.alias || '', '@' + String(x.last4 || '').slice(-4), x.dueDate || '', Number(x.balance || 0)]));
      replaceByDate('Broker_Cash', HEADERS.Broker_Cash, d, (body.brokerCash || []).map(x => [d, x.rowId || '', x.broker || '', Number(x.hkd || 0), Number(x.usd || 0), Number(x.usdFx || 7.78)]));
      replaceByDate('Equities', HEADERS.Equities, d, (body.equities || []).map(x => {
        const fx = String(x.market || 'HK').toUpperCase() === 'US' ? Number(x.fxRate || 7.78) : 1;
        const sh = Number(x.shares || 0), pr = Number(x.price || 0);
        return [d, x.rowId || '', x.broker || '', x.market || 'HK', '@' + String(x.ticker || '').trim(), x.name || '', sh, Number(x.avgCost || 0), pr, Number(x.prevClose || pr), fx, sh * pr * fx];
      }));
      replaceByDate('Trades', HEADERS.Trades, d, (body.trades || []).map(x => [d, x.rowId || '', x.date || d, x.broker || '', x.market || 'HK', '@' + String(x.ticker || '').trim(), x.side || 'BUY', Number(x.qty || 0), Number(x.price || 0), Number(x.fee || 0)]));
      replaceByDate('Dividends', HEADERS.Dividends, d, (body.dividends || []).map(x => [d, x.rowId || '', x.date || d, x.broker || '', '@' + String(x.ticker || '').trim(), x.ccy || 'HKD', Number(x.gross || 0), Number(x.fee || 0)]));
      replaceByDate('Property_Valuations', HEADERS.Property_Valuations, d, [[d, 'MANUAL', Number(snap.propertyVal || 0), Number(snap.propertyVal || 0)]]);
      return jsonOut({ ok: true, snapDate: d });
    }

    if (body.action === 'deleteSnapshot') {
      const d = String(body.snapDate || '');
      if (!d) return jsonOut({ error: 'Missing snapDate' });
      ['Snapshots', 'Cash_Accounts', 'Credit_Cards', 'Broker_Cash', 'Equities', 'Trades', 'Dividends', 'Property_Valuations']
        .forEach(name => replaceByDate(name, HEADERS[name], d, []));
      return jsonOut({ ok: true, deleted: d });
    }

    return jsonOut({ error: 'Unsupported action' });
  } finally {
    lock.releaseLock();
  }
}

function getStockQuote(market, ticker, dateStr) {
  const clean = String(ticker || '').trim().toUpperCase().replace(/\.HK$/i, '');
  const sym = market === 'HK' ? `HKG:${clean.padStart(4, '0')}` : clean;
  const qSh = ensureSheet('_Quotes', HEADERS._Quotes);
  qSh.getRange('A2:G2').setValues([[
    sym, dateStr || 'latest',
    `=IFERROR(GOOGLEFINANCE("${sym}","name"),"")`,
    `=IFERROR(GOOGLEFINANCE("${sym}","price"),"")`,
    `=IFERROR(GOOGLEFINANCE("${sym}","closeyester"),"")`,
    market === 'US' ? `=IFERROR(GOOGLEFINANCE("CURRENCY:USDHKD"),7.78)` : 1,
    new Date().toISOString()
  ]]);
  SpreadsheetApp.flush();
  Utilities.sleep(1200);
  const vals = qSh.getRange('C2:F2').getValues()[0];
  return { market, ticker: clean, symbol: sym, name: String(vals[0] || ''), price: Number(vals[1]) || null, prevClose: Number(vals[2]) || null, fxToHkd: Number(vals[3]) || 1 };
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
  return vals.slice(1).map(row => Object.fromEntries(h.map((k, i) => [k, String(row[i] ?? '').startsWith('@') ? String(row[i]).slice(1) : row[i]])));
}

function upsertRow(name, headers, obj) {
  const sh = SS.getSheetByName(name);
  const vals = sh.getDataRange().getValues();
  const row = headers.map(k => obj[k] ?? '');
  for (let i = 1; i < vals.length; i++) {
    if (String(vals[i][0]) === String(obj[headers[0]])) { sh.getRange(i + 1, 1, 1, row.length).setValues([row]); return; }
  }
  sh.appendRow(row);
}

function replaceByDate(name, headers, dateStr, rows) {
  const sh = ensureSheet(name, headers);
  const vals = sh.getDataRange().getValues();
  const kept = [headers];
  for (let i = 1; i < vals.length; i++) { if (String(vals[i][0]) !== String(dateStr)) kept.push(vals[i]); }
  rows.forEach(r => kept.push(r));
  sh.clearContents();
  sh.getRange(1, 1, kept.length, headers.length).setValues(kept);
}

function jsonOut(obj) { return ContentService.createTextOutput(JSON.stringify(obj)).setMimeType(ContentService.MimeType.JSON); }
