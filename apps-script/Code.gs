const SS = SpreadsheetApp.getActiveSpreadsheet();
const ARCHIVE_ROW_THRESHOLD = 1500;

const HEADERS = {
  Snapshots: ['snapDate','cashTotal','equitiesHkVal','equitiesUsVal','equitiesVal','bondsVal','propertyVal','propertyEquity','mortgageDebt','cardDebt','totalAssets','totalLiabilities','netWorth','notes'],
  Cash_Accounts: ['snapDate','rowId','alias','last4','bucket','ccy','balance','fxRate','amountHkd'],
  Credit_Cards: ['snapDate','rowId','alias','last4','dueDate','repayDate','paid','balance'],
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

function toNumOrNull(v) {
  if (v === '' || v === null || v === undefined) return null;
  const n = Number(String(v).replace(/[,$\sHKUS]/gi, ''));
  return isNaN(n) ? null : n;
}

function normalizeCashRecord(rec) {
  const obj = Object.assign({}, rec);
  obj.snapDate = normalizeDateKey(obj.snapDate || '');
  const ccy = String(obj.ccy || 'HKD').toUpperCase();
  const fx = ccy === 'HKD' ? 1 : (toNumOrNull(obj.fxRate) || 1);
  const balFromNew = toNumOrNull(obj.balance);
  const closing = toNumOrNull(obj.closing);
  const opening = toNumOrNull(obj.opening);
  const amount = toNumOrNull(obj.amount);
  const balance = balFromNew !== null ? balFromNew : (closing !== null ? closing : (opening !== null ? opening : (amount !== null ? amount : 0)));
  const amountHkd = toNumOrNull(obj.amountHkd);
  obj.ccy = ccy;
  obj.fxRate = fx;
  obj.balance = balance;
  obj.amountHkd = amountHkd !== null ? amountHkd : balance * fx;
  return obj;
}

function migrateCashSheet(sh) {
  if (!sh || sh.getLastRow() < 1) return false;
  const targetHeaders = HEADERS.Cash_Accounts;
  const data = sh.getDataRange().getValues();
  const rawHeaders = data[0].map(h => String(h || '').trim());
  const isSame = rawHeaders.length === targetHeaders.length && targetHeaders.every((h, i) => rawHeaders[i] === h);
  if (isSame) return false;

  const hasLegacy = rawHeaders.some(h => ['opening', 'closing', 'amount'].includes(h.toLowerCase()));
  const rows = [targetHeaders];
  for (let i = 1; i < data.length; i++) {
    const rec = {};
    rawHeaders.forEach((k, idx) => { if (k) rec[k] = formatCellValue(data[i][idx]); });
    const norm = normalizeCashRecord(rec);
    const last4 = String(norm.last4 || '').replace(/\D/g, '').slice(-4);
    rows.push([
      norm.snapDate, norm.rowId || '', norm.alias || '', last4 ? '@' + last4 : '',
      norm.bucket || 'HKD_SAV', norm.ccy, norm.balance, norm.fxRate, norm.amountHkd
    ]);
  }
  sh.clearContents();
  sh.getRange(1, 1, rows.length, targetHeaders.length).setValues(rows);
  return hasLegacy || !isSame;
}

function migrateCashAccountsSchema() {
  const migrated = [];
  SS.getSheets().forEach(sh => {
    const name = sh.getName();
    if (name === 'Cash_Accounts' || name.indexOf('Cash_Accounts_Archive_') === 0) {
      if (migrateCashSheet(sh)) migrated.push(name);
    }
  });
  return migrated;
}

function doGet(e) {
  const p = e.parameter || {};
  const action = p.action || 'bootstrap';
  if (action === 'fxRate') {
    const fromCcy = String(p.from || p.ccy || 'USD').toUpperCase();
    const toCcy = String(p.to || 'HKD').toUpperCase();
    return jsonOut(getFxRate(fromCcy, toCcy, String(p.date || '')));
  }
  if (action === 'stockQuote') {
    return jsonOut(getStockQuote(String(p.market || 'HK').toUpperCase(), String(p.ticker || ''), String(p.date || ''), String(p.mode || 'live')));
  }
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
  let body = {};
  try {
    body = JSON.parse(e.postData.contents || '{}');
  } catch (err) {
    return jsonOut({ ok: false, error: `Invalid JSON body: ${err.message}` });
  }
  console.log('doPost action =', body.action);
  const lock = LockService.getScriptLock();
  lock.waitLock(20000);
  try {
    if (body.action === 'migrateCashAccounts') {
      const migrated = migrateCashAccountsSchema();
      SpreadsheetApp.flush();
      return jsonOut({ ok: true, migrated });
    }

    if (body.action === 'parseMortgageSchedule') {
      const result = parseMortgageSchedule(body);
      return jsonOut(result);
    }

    if (body.action === 'syncAll') {
      const snap = body.snapshot || {};
      const d = normalizeDateKey(snap.snapDate || '');
      if (!d) return jsonOut({ error: 'Missing snapDate' });
      snap.snapDate = d;
      Object.keys(HEADERS).forEach(n => ensureSheet(n, HEADERS[n]));
      migrateCashAccountsSchema();
      upsertRow('Snapshots', HEADERS.Snapshots, snap);

      replaceByDate('Cash_Accounts', HEADERS.Cash_Accounts, d, (body.deposits || []).map(x => {
        const norm = normalizeCashRecord(x);
        return [d, norm.rowId || '', norm.alias || '', '@' + String(norm.last4 || '').slice(-4), norm.bucket || 'HKD_SAV', norm.ccy, norm.balance, norm.fxRate, norm.amountHkd];
      }));
      replaceByDate('Credit_Cards', HEADERS.Credit_Cards, d, (body.cards || []).map(x => [
        d, x.rowId || '', x.alias || '', '@' + String(x.last4 || '').slice(-4),
        normalizeDateKey(x.dueDate || ''), normalizeDateKey(x.repayDate || ''), x.paid ? 'TRUE' : 'FALSE', Number(x.balance || 0)
      ]));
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

    return jsonOut({ error: 'Unsupported action', action: body.action || null });
  } finally {
    lock.releaseLock();
  }
}

function parseMortgageSchedule(body) {
  let rows = [];
  if (body.sheetUrl) {
    const m = String(body.sheetUrl).match(/\/d\/([a-zA-Z0-9-_]+)/);
    if (!m) return { ok: false, error: '無效的 Google Sheet 連結' };
    const ext = SpreadsheetApp.openById(m[1]).getSheets()[0];
    rows = extractScheduleFromMatrix(ext.getDataRange().getValues());
  } else if (body.fileBase64) {
    const fileName = String(body.fileName || 'schedule');
    const mimeType = String(body.mimeType || 'application/octet-stream');
    const blob = Utilities.newBlob(Utilities.base64Decode(body.fileBase64), mimeType, fileName);
    if (/\.csv$/i.test(fileName)) {
      rows = extractScheduleFromMatrix(Utilities.parseCsv(blob.getDataAsString('UTF-8')));
    } else if (/\.pdf$/i.test(fileName) || mimeType.indexOf('pdf') >= 0) {
      const temp = DriveApp.createFile(blob);
      try {
        const text = temp.getBlob().getDataAsString('UTF-8');
        rows = extractScheduleFromText(text);
      } finally {
        temp.setTrashed(true);
      }
    } else {
      // Excel (.xlsx / .xls)：先轉成 Google Sheet 再讀
      const temp = DriveApp.createFile(blob);
      try {
        const converted = DriveApp.getFileById(temp.getId()).getBlob();
        const tempSheet = SpreadsheetApp.create('_tmp_schedule_' + Date.now());
        const sheetId = tempSheet.getId();
        DriveApp.getFileById(sheetId).setContent(converted.getDataAsString('application/vnd.openxmlformats-officedocument.spreadsheetml.sheet'));
        // 若 setContent 不可用，改用 openById 直接讀取上載的 xlsx（Drive 會自動轉換）
        const opened = SpreadsheetApp.openById(temp.getId());
        const vals = opened.getSheets()[0].getDataRange().getValues();
        rows = extractScheduleFromMatrix(vals);
        DriveApp.getFileById(sheetId).setTrashed(true);
      } catch (err) {
        // 最後嘗試：Drive 自動轉換後直接 openById
        try {
          const opened = SpreadsheetApp.openById(temp.getId());
          rows = extractScheduleFromMatrix(opened.getSheets()[0].getDataRange().getValues());
        } catch (err2) {
          rows = [];
        }
      } finally {
        temp.setTrashed(true);
      }
    }
  }
  return { ok: true, count: rows.length, schedule: rows };
}

function extractScheduleFromMatrix(matrix) {
  if (!matrix || matrix.length < 2) return [];
  const hdr = matrix[0].map(h => String(h || '').trim().toLowerCase());
  const findCol = keywords => hdr.findIndex(h => keywords.some(k => h.indexOf(k) >= 0));
  // 支援你的標題列：期數 / 還款日期 / 計息日數 / 適用年利率 / 期初本金餘額 / 每月還款額 / 償還利息 / 償還本金 / 期末剩餘本金
  const dateIdx = findCol(['還款日期','繳款日期','date','日期','繳款','due']);
  const totalIdx = findCol(['每月還款額','還款額','應繳','供款','payment','installment','total','總額']);
  const prinIdx = findCol(['償還本金','本金','principal']);
  const intIdx = findCol(['償還利息','利息','interest']);

  const out = [];
  for (let i = 1; i < matrix.length; i++) {
    const r = matrix[i];
    const dRaw = dateIdx >= 0 ? normalizeDateKey(r[dateIdx]) : '';
    const principal = prinIdx >= 0 ? (toNumOrNull(r[prinIdx]) || 0) : 0;
    const interest = intIdx >= 0 ? (toNumOrNull(r[intIdx]) || 0) : 0;
    const payment = totalIdx >= 0 ? (toNumOrNull(r[totalIdx]) || (principal + interest)) : (principal + interest);
    if (dRaw && (payment > 0 || principal > 0 || interest > 0)) {
      out.push({ dueDate: dRaw, payment, principal, interest });
    }
  }
  return out;
}

function extractScheduleFromText(text) {
  const out = [];
  const lines = String(text || '').split(/\r?\n/);
  lines.forEach(line => {
    const dm = line.match(/(\d{4}[-\/]\d{2}[-\/]\d{2})/);
    const nums = (line.match(/\d[\d,]*\.\d{2}/g) || []).map(v => Number(v.replace(/,/g, '')));
    if (dm && nums.length >= 2) {
      const dueDate = dm[1].replace(/\//g, '-');
      const payment = nums[0];
      const principal = nums.length >= 3 ? nums[1] : nums[0];
      const interest = nums.length >= 3 ? nums[2] : Math.max(0, payment - principal);
      out.push({ dueDate, payment, principal, interest });
    }
  });
  return out;
}

function getStockQuote(market, ticker, dateStr, mode) {
  const clean = String(ticker || '').trim().toUpperCase().replace(/\.HK$/i, '');
  const fxObj = market === 'US' ? getFxRate('USD', 'HKD', dateStr) : { rate: 1 };
  const fxToHkd = Number(fxObj.rate) || 7.78;
  const hkdToUsdObj = getFxRate('HKD', 'USD', dateStr);
  let hkdToUsd = Number(hkdToUsdObj.rate);
  if (!isFinite(hkdToUsd) || hkdToUsd <= 0) hkdToUsd = 1 / fxToHkd;
  // 統一語意：hkdToUsd 必須 <1（1 HKD = ? USD）
  if (hkdToUsd > 1) hkdToUsd = 1 / hkdToUsd;

  const yahooSym = market === 'HK' ? `${clean.padStart(4, '0')}.HK` : clean;
  try {
    const url = mode === 'snapshot' && /^\d{4}-\d{2}-\d{2}$/.test(dateStr)
      ? `https://query1.finance.yahoo.com/v8/finance/chart/${encodeURIComponent(yahooSym)}?interval=1d&range=1y`
      : `https://query1.finance.yahoo.com/v8/finance/chart/${encodeURIComponent(yahooSym)}?interval=1d&range=5d`;
    const res = UrlFetchApp.fetch(url, { muteHttpExceptions: true, headers: { 'User-Agent': 'Mozilla/5.0' } });
    if (res.getResponseCode() === 200) {
      const j = JSON.parse(res.getContentText());
      const result = j && j.chart && j.chart.result && j.chart.result[0];
      const meta = result && result.meta;
      if (mode === 'snapshot' && /^\d{4}-\d{2}-\d{2}$/.test(dateStr) && result && result.timestamp) {
        const tsArr = result.timestamp || [];
        const closes = (result.indicators && result.indicators.quote && result.indicators.quote[0] && result.indicators.quote[0].close) || [];
        let matchedPrice = null, prevPrice = null;
        for (let i = 0; i < tsArr.length; i++) {
          const dKey = Utilities.formatDate(new Date(tsArr[i] * 1000), 'Asia/Hong_Kong', 'yyyy-MM-dd');
          if (dKey <= dateStr && typeof closes[i] === 'number') {
            prevPrice = matchedPrice !== null ? matchedPrice : closes[i];
            matchedPrice = closes[i];
          }
        }
        if (matchedPrice !== null) {
          return { market, ticker: clean, symbol: yahooSym, source: 'yahoo-hist', name: meta?.shortName || meta?.longName || clean, price: matchedPrice, prevClose: prevPrice ?? matchedPrice, fxToHkd, hkdToUsd };
        }
      }
      if (meta && typeof meta.regularMarketPrice === 'number') {
        const price = Number(meta.regularMarketPrice);
        return { market, ticker: clean, symbol: yahooSym, source: 'yahoo', name: meta.shortName || meta.longName || clean, price, prevClose: Number(meta.chartPreviousClose || meta.previousClose || price), fxToHkd, hkdToUsd };
      }
    }
  } catch (err) {}

  return { market, ticker: clean, symbol: yahooSym, source: 'fallback', name: clean, price: null, prevClose: null, fxToHkd, hkdToUsd };
}

function getFxRate(fromCcy, toCcy, dateStr) {
  const from = String(fromCcy || 'USD').toUpperCase();
  const to = String(toCcy || 'HKD').toUpperCase();
  if (from === to) return { from, to, ccy: from, rate: 1 };
  const safe = /^\d{4}-\d{2}-\d{2}$/.test(dateStr) ? dateStr : 'latest';
  const urls = [
    `https://api.frankfurter.app/${safe}?from=${encodeURIComponent(from)}&to=${encodeURIComponent(to)}`,
    `https://api.frankfurter.app/latest?from=${encodeURIComponent(from)}&to=${encodeURIComponent(to)}`
  ];
  for (const url of urls) {
    try {
      const r = UrlFetchApp.fetch(url, { muteHttpExceptions: true });
      if (r.getResponseCode() === 200) {
        const j = JSON.parse(r.getContentText());
        if (j && j.rates && j.rates[to]) return { from, to, ccy: from, rate: Number(j.rates[to]), date: j.date };
      }
    } catch (err) {}
  }
  return { from, to, ccy: from, rate: null };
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
    if (name === 'Cash_Accounts') migrateCashSheet(sh);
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
  SS.getSheets().forEach(sh => {
    const title = sh.getName();
    if (title.indexOf(baseName + '_Archive_') === 0 && sh.getLastRow() >= 2) {
      const vals = sh.getDataRange().getValues();
      const h = vals[0];
      vals.slice(1).forEach(r => {
        const rec = Object.fromEntries(h.map((k, i) => [k, formatCellValue(r[i])]));
        rows.push(baseName === 'Cash_Accounts' ? normalizeCashRecord(rec) : rec);
      });
    }
  });
  return rows;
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
  return vals.slice(1).map(row => {
    const rec = Object.fromEntries(h.map((k, i) => [k, formatCellValue(row[i])]));
    return name === 'Cash_Accounts' ? normalizeCashRecord(rec) : rec;
  });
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
  if (name === 'Cash_Accounts') migrateCashSheet(sh);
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

function jsonOut(obj) {
  return ContentService.createTextOutput(JSON.stringify(obj)).setMimeType(ContentService.MimeType.JSON);
}
