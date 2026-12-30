const SS = SpreadsheetApp.getActiveSpreadsheet();

function doGet(e) {
  const action = (e.parameter.action || 'bootstrap');
  if (action === 'bootstrap') {
    return jsonOut({
      snapshots: readSheet('Snapshots'),
      cash: readSheet('Cash_Accounts'),
      equities: readSheet('Equities'),
      bonds: readSheet('Bonds'),
      cards: readSheet('Credit_Cards'),
      cashflow: readSheet('Cashflow'),
      properties: readSheet('Property_Valuations')
    });
  }
  return jsonOut({ error: 'Unknown action' });
}

function doPost(e) {
  const body = JSON.parse(e.postData.contents || '{}');
  const lock = LockService.getScriptLock();
  lock.waitLock(15000);
  try {
    if (body.action === 'upsertSnapshot') {
      upsertByKey('Snapshots', 0, body.snapshot);
      return jsonOut({ ok: true });
    }
    if (body.action === 'appendCashflow') {
      const sh = SS.getSheetByName('Cashflow');
      (body.rows || []).forEach(r => sh.appendRow(r));
      return jsonOut({ ok: true, count: (body.rows || []).length });
    }
    if (body.action === 'replaceSnapshotItems') {
      replaceRowsForDate(body.sheet, body.snapshot_date, body.rows || []);
      return jsonOut({ ok: true });
    }
    return jsonOut({ error: 'Unsupported action' });
  } finally {
    lock.releaseLock();
  }
}

function readSheet(name) {
  const sh = SS.getSheetByName(name);
  const values = sh.getDataRange().getValues();
  if (values.length < 2) return [];
  const headers = values[0];
  return values.slice(1).map(row => {
    const obj = {};
    headers.forEach((h, i) => obj[h] = row[i]);
    return obj;
  });
}

function upsertByKey(name, keyCol, rowObj) {
  const sh = SS.getSheetByName(name);
  const values = sh.getDataRange().getValues();
  const headers = values[0];
  const rowArr = headers.map(h => rowObj[h] ?? '');
  for (let i = 1; i < values.length; i++) {
    if (String(values[i][keyCol]) === String(rowObj[headers[keyCol]])) {
      sh.getRange(i + 1, 1, 1, rowArr.length).setValues([rowArr]);
      return;
    }
  }
  sh.appendRow(rowArr);
}

function replaceRowsForDate(name, dateStr, rows) {
  const sh = SS.getSheetByName(name);
  const values = sh.getDataRange().getValues();
  const headers = values[0];
  const kept = [headers];
  for (let i = 1; i < values.length; i++) {
    if (String(values[i][0]) !== String(dateStr)) kept.push(values[i]);
  }
  rows.forEach(r => kept.push(headers.map(h => r[h] ?? '')));
  sh.clearContents();
  sh.getRange(1, 1, kept.length, headers.length).setValues(kept);
}

function jsonOut(obj) {
  return ContentService.createTextOutput(JSON.stringify(obj))
    .setMimeType(ContentService.MimeType.JSON);
}
