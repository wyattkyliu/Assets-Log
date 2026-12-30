const SS = SpreadsheetApp.getActiveSpreadsheet();

const HEADERS = {
  Snapshots: [
    'snapDate','cashTotal','equitiesVal','bondsVal','propertyVal','propertyEquity',
    'mortgageDebt','cardDebt','totalAssets','totalLiabilities','netWorth',
    'monthlyIncome','monthlyExpense','savingsRate','annualPassive','fireRatio','notes'
  ],
  Cash_Accounts: ['snapDate','rowId','alias','last4','bucket','ccy','amount','fxRate','amountHkd'],
  Credit_Cards: ['snapDate','rowId','alias','last4','dueDate','balance'],
  Equities: ['snapDate','rowId','broker','market','ticker','ccy','shares','avgCost','price','fxRate','marketValueHkd'],
  Property_Valuations: ['snapDate','source1','val1','avgHkd'],
  _Quotes: ['symbol','targetDate','price','fxToHkd','updatedAt']
};

function doGet(e) {
  const p = e.parameter || {};
  const action = p.action || 'bootstrap';
  if (action === 'fxRate') {
    return jsonOut(getFxToHkd(String(p.ccy || 'USD').toUpperCase(), String(p.date || '')));
  }
  if (action === 'stockPrice') {
    return jsonOut(getStockQuoteViaGoogleFinance(String(p.market || 'HK').toUpperCase(), String(p.ticker || ''), String(p.date || '')));
  }
  if (action === 'bootstrap') {
    return jsonOut({
      snapshots: readSheet('Snapshots'),
      deposits: readSheet('Cash_Accounts'),
      cards: readSheet('Credit_Cards'),
      equities: readSheet('Equities')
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

      Object.keys(HEADERS).forEach(name => ensureSheet(name, HEADERS[name]));
      upsertRow('Snapshots', HEADERS.Snapshots, snap);

      const depRows = (body.deposits || []).map(x => {
        const ccy = String(x.ccy || 'HKD').toUpperCase();
        const rate = ccy === 'HKD' ? 1 : Number(x.fxRate || 1);
        const amt = Number(x.amount || 0);
        return [d, x.rowId || '', x.alias || '', String(x.last4 || '').replace(/\D/g, '').slice(-4), x.bucket || 'HKD_SAV', ccy, amt, rate, amt * rate];
      });
      replaceByDate('Cash_Accounts', HEADERS.Cash_Accounts, d, depRows);

      const cardRows = (body.cards || []).map(x => [
        d, x.rowId || '', x.alias || '', String(x.last4 || '').replace(/\D/g, '').slice(-4), x.dueDate || '', Number(x.balance || 0)
      ]);
      replaceByDate('Credit_Cards', HEADERS.Credit_Cards, d, cardRows);

      const eqRows = (body.equities || []).map(x => {
        const isUs = String(x.market || 'HK').toUpperCase() === 'US';
        const ccy = isUs ? 'USD' : 'HKD';
        const fx = isUs ? Number(x.fxRate || 7.78) : 1;
        const sh = Number(x.shares || 0), pr = Number(x.price || 0);
        return [d, x.rowId || '', x.broker || '', isUs ? 'US' : 'HK', x.ticker || '', ccy, sh, Number(x.avgCost || 0), pr, fx, sh * pr * fx];
      });
      replaceByDate('Equities', HEADERS.Equities, d, eqRows);

      replaceByDate('Property_Valuations', HEADERS.Property_Valuations, d, [[d, 'MANUAL', Number(snap.propertyVal || 0), Number(snap.propertyVal || 0)]]);
      return jsonOut({ ok: true, snapDate: d });
    }

    if (body.action === 'deleteSnapshot') {
      const d = String(body.snapDate || '');
      ['Snapshots', 'Cash_Accounts', 'Credit_Cards', 'Equities', 'Property_Valuations']
        .forEach(name => replaceByDate(name, HEADERS[name], d, []));
      return jsonOut({ ok: true, deleted: d });
    }
    return jsonOut({ error: 'Unsupported action' });
  } finally {
    lock.releaseLock();
  }
}

function getStockQuoteViaGoogleFinance(market, ticker, dateStr) {
  const cleanTicker = ticker.trim().toUpperCase().replace(/\.HK$/i, '');
  const symbol = market === 'HK' ? `HKG:${cleanTicker.padStart(4, '0')}` : cleanTicker;
  const qSh = ensureSheet('_Quotes', HEADERS._Quotes);
  const priceFormula = /^\d{4}-\d{2}-\d{2}$/.test(dateStr)
    ? `=IFERROR(INDEX(GOOGLEFINANCE("${symbol}","close",DATE(${dateStr.slice(0,4)},${Number(dateStr.slice(5,7))},${Number(dateStr.slice(8,10))})),2,2), GOOGLEFINANCE("${symbol}","price"))`
    : `=GOOGLEFINANCE("${symbol}","price")`;
  const fxFormula = market === 'US' ? `=GOOGLEFINANCE("CURRENCY:USDHKD")` : `=1`;

  qSh.getRange('A2:E2').setValues([[symbol, dateStr || 'latest', priceFormula, fxFormula, new Date().toISOString()]]);
  SpreadsheetApp.flush();
  Utilities.sleep(1200);
  const price = Number(qSh.getRange('C2').getValue());
  const fxToHkd = Number(qSh.getRange('D2').getValue()) || 1;
  return { market, ticker: cleanTicker, symbol, price: Number.isFinite(price) ? price : null, fxToHkd };
}

function getFxToHkd(ccy, dateStr) {
  if (ccy === 'HKD') return { ccy: 'HKD', rate: 1 };
  const safe = /^\d{4}-\d{2}-\d{2}$/.test(dateStr) ? dateStr : 'latest';
  for (const url of [
    `https://api.frankfurter.app/${safe}?from=${encodeURIComponent(ccy)}&to=HKD`,
    `https://api.frankfurter.app/latest?from=${encodeURIComponent(ccy)}&to=HKD`
  ]) {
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
  return vals.slice(1).map(row => Object.fromEntries(h.map((k, i) => [k, row[i]])));
}

function upsertRow(name, headers, obj) {
  const sh = SS.getSheetByName(name);
  const vals = sh.getDataRange().getValues();
  const row = headers.map(k => obj[k] ?? '');
  for (let i = 1; i < vals.length; i++) {
    if (String(vals[i][0]) === String(obj[headers[0]])) {
      sh.getRange(i + 1, 1, 1, row.length).setValues([row]);
      return;
    }
  }
  sh.appendRow(row);
}

function replaceByDate(name, headers, dateStr, rows) {
  const sh = ensureSheet(name, headers);
  const vals = sh.getDataRange().getValues();
  const kept = [headers];
  for (let i = 1; i < vals.length; i++) {
    if (String(vals[i][0]) !== String(dateStr)) kept.push(vals[i]);
  }
  rows.forEach(r => kept.push(r));
  sh.clearContents();
  sh.getRange(1, 1, kept.length, headers.length).setValues(kept);
}

function jsonOut(obj) {
  return ContentService.createTextOutput(JSON.stringify(obj)).setMimeType(ContentService.MimeType.JSON);
}
