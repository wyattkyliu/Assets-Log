const SS = SpreadsheetApp.getActiveSpreadsheet();
const REQUIRED_TOKEN = ''; // 如需驗證可填入自訂字串；留空則不擋

const SNAP_HEADERS = [
  'snapDate','cashTotal','equitiesVal','bondsVal','propertyAvg','propertyEquity',
  'mortgageDebt','cardDebt','totalAssets','totalLiabilities','netWorth',
  'monthlyIncome','monthlyExpense','savingsRate','annualPassive','fireRatio','notes'
];

const DEP_HEADERS = ['snapDate','alias','last4','bucket','ccy','amount','fxRate','amountHkd'];
const CARD_HEADERS = ['snapDate','alias','last4','dueDate','balance'];

function isAuthorized(token) {
  return !REQUIRED_TOKEN || String(token || '') === REQUIRED_TOKEN;
}

function doGet(e) {
  const p = e.parameter || {};
  if (!isAuthorized(p.token)) return jsonOut({ error: 'Unauthorized' });

  const action = p.action || 'bootstrap';
  if (action === 'fxRate') {
    return jsonOut(getFxToHkd(String(p.ccy || 'USD').toUpperCase(), String(p.date || '').trim()));
  }
  if (action === 'bootstrap') {
    return jsonOut({
      snapshots: readSheetObjects('Snapshots'),
      deposits: readSheetObjects('Cash_Accounts'),
      cards: readSheetObjects('Credit_Cards')
    });
  }
  return jsonOut({ error: 'Unknown action' });
}

function doPost(e) {
  const body = JSON.parse((e.postData && e.postData.contents) || '{}');
  if (!isAuthorized(body.token)) return jsonOut({ error: 'Unauthorized' });

  const lock = LockService.getScriptLock();
  lock.waitLock(20000);
  try {
    if (body.action === 'syncFullSnapshot') {
      const snap = body.snapshot || {};
      const snapDate = String(snap.snapDate || '');
      if (!snapDate) return jsonOut({ error: 'Missing snapDate' });

      ensureSheetWithHeaders('Snapshots', SNAP_HEADERS);
      ensureSheetWithHeaders('Cash_Accounts', DEP_HEADERS);
      ensureSheetWithHeaders('Credit_Cards', CARD_HEADERS);

      upsertSnapshotRow(snap);

      const depRows = (body.deposits || []).map(d => {
        const ccy = String(d.ccy || 'HKD').toUpperCase();
        const fxRate = ccy === 'HKD' ? 1 : Number(d.fxRate || 1);
        const amount = Number(d.amount || 0);
        return [
          snapDate,
          d.alias || '',
          String(d.last4 || '').replace(/\D/g, '').slice(-4),
          d.bucket || 'HKD_SAV',
          ccy,
          amount,
          fxRate,
          amount * fxRate
        ];
      });
      replaceRowsForDate('Cash_Accounts', DEP_HEADERS, snapDate, depRows);

      const cardRows = (body.cards || []).map(c => [
        snapDate,
        c.alias || '',
        String(c.last4 || '').replace(/\D/g, '').slice(-4),
        c.dueDate || '',
        Number(c.balance || 0)
      ]);
      replaceRowsForDate('Credit_Cards', CARD_HEADERS, snapDate, cardRows);

      return jsonOut({ ok: true, snapDate, depositsCount: depRows.length, cardsCount: cardRows.length });
    }

    if (body.action === 'deleteSnapshot') {
      const snapDate = String(body.snapDate || '');
      deleteRowsForDate('Snapshots', snapDate);
      deleteRowsForDate('Cash_Accounts', snapDate);
      deleteRowsForDate('Credit_Cards', snapDate);
      return jsonOut({ ok: true, deleted: snapDate });
    }

    return jsonOut({ error: 'Unsupported action' });
  } finally {
    lock.releaseLock();
  }
}

function getFxToHkd(ccy, dateStr) {
  if (ccy === 'HKD') return { ccy: 'HKD', date: dateStr || 'latest', rate: 1, source: 'identity' };
  const safeDate = /^\d{4}-\d{2}-\d{2}$/.test(dateStr) ? dateStr : 'latest';
  const urls = [
    `https://api.frankfurter.app/${safeDate}?from=${encodeURIComponent(ccy)}&to=HKD`,
    `https://api.frankfurter.app/latest?from=${encodeURIComponent(ccy)}&to=HKD`
  ];
  for (let i = 0; i < urls.length; i++) {
    try {
      const resp = UrlFetchApp.fetch(urls[i], { muteHttpExceptions: true });
      if (resp.getResponseCode() === 200) {
        const data = JSON.parse(resp.getContentText());
        const rate = data && data.rates && data.rates.HKD;
        if (rate) {
          return {
            ccy,
            requestedDate: safeDate,
            effectiveDate: data.date || safeDate,
            rate: Number(rate),
            source: i === 0 ? 'frankfurter_dated' : 'frankfurter_latest_fallback'
          };
        }
      }
    } catch (err) {}
  }
  return { ccy, requestedDate: safeDate, rate: null, error: 'FX lookup failed' };
}

function ensureSheetWithHeaders(name, headers) {
  let sh = SS.getSheetByName(name);
  if (!sh) sh = SS.insertSheet(name);
  if (sh.getLastRow() === 0) sh.getRange(1, 1, 1, headers.length).setValues([headers]);
  return sh;
}

function readSheetObjects(name) {
  const sh = SS.getSheetByName(name);
  if (!sh || sh.getLastRow() < 2) return [];
  const values = sh.getDataRange().getValues();
  const headers = values[0];
  return values.slice(1).map(row => {
    const obj = {};
    headers.forEach((h, i) => obj[h] = row[i]);
    return obj;
  });
}

function upsertSnapshotRow(snap) {
  const sh = SS.getSheetByName('Snapshots');
  const values = sh.getDataRange().getValues();
  const rowArr = SNAP_HEADERS.map(h => snap[h] ?? '');
  for (let i = 1; i < values.length; i++) {
    if (String(values[i][0]) === String(snap.snapDate)) {
      sh.getRange(i + 1, 1, 1, rowArr.length).setValues([rowArr]);
      return;
    }
  }
  sh.appendRow(rowArr);
}

function replaceRowsForDate(name, headers, dateStr, rows) {
  const sh = SS.getSheetByName(name);
  const values = sh.getDataRange().getValues();
  const kept = [headers];
  for (let i = 1; i < values.length; i++) {
    if (String(values[i][0]) !== String(dateStr)) kept.push(values[i]);
  }
  rows.forEach(r => kept.push(r));
  sh.clearContents();
  sh.getRange(1, 1, kept.length, headers.length).setValues(kept);
}

function deleteRowsForDate(name, dateStr) {
  const sh = SS.getSheetByName(name);
  if (!sh || sh.getLastRow() < 2) return;
  const headers = sh.getRange(1, 1, 1, sh.getLastColumn()).getValues()[0];
  const values = sh.getDataRange().getValues();
  const kept = [headers];
  for (let i = 1; i < values.length; i++) {
    if (String(values[i][0]) !== String(dateStr)) kept.push(values[i]);
  }
  sh.clearContents();
  sh.getRange(1, 1, kept.length, headers.length).setValues(kept);
}

function jsonOut(obj) {
  return ContentService.createTextOutput(JSON.stringify(obj))
    .setMimeType(ContentService.MimeType.JSON);
}
