(() => {
  'use strict';

  const STORAGE_KEY = 'hk_wealth_snapshots_v8';
  const API_URL_KEY = 'hk_wealth_api_url_v1';
  const COLORS = ['#2563eb', '#059669', '#d97706', '#7c3aed', '#0891b2', '#db2777', '#65a30d', '#f59e0b'];
  const FX_CURRENCIES = ['HKD', 'USD', 'CNY', 'JPY', 'EUR', 'GBP', 'AUD', 'CAD', 'SGD', 'CHF', 'NZD'];

  const detectTimeZone = () => {
    try {
      const tz = Intl.DateTimeFormat().resolvedOptions().timeZone;
      if (!tz) return 'Asia/Hong_Kong';
      Intl.DateTimeFormat('en-CA', { timeZone: tz }).format(new Date());
      return tz;
    } catch {
      return 'Asia/Hong_Kong';
    }
  };

  const SYS_TZ = detectTimeZone();

  // GovHK 公眾假期（2026-2027 參考）
  const HK_HOLIDAYS = new Set([
    '2026-01-01','2026-02-17','2026-02-18','2026-02-19','2026-04-03','2026-04-04','2026-04-06','2026-04-07','2026-05-01','2026-05-25','2026-06-19','2026-07-01','2026-09-26','2026-10-01','2026-10-19','2026-12-25','2026-12-26',
    '2027-01-01','2027-02-06','2027-02-08','2027-02-09','2027-03-26','2027-03-27','2027-03-29','2027-04-05','2027-05-01','2027-05-13','2027-06-09','2027-07-01','2027-09-16','2027-10-01','2027-10-08','2027-12-25','2027-12-27'
  ]);

  const MODE_LABELS = {
    include_equity: '含物業（已償還本金/淨權益）',
    include_gross: '含物業（估值總額）',
    exclude_property: '不含物業（剔除樓價與按揭）'
  };

  const safeStorageGet = key => {
    try { return localStorage.getItem(key) || ''; } catch { return ''; }
  };
  const safeStorageSet = (key, val) => {
    try { localStorage.setItem(key, val); } catch {}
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
    apiUrl: safeStorageGet(API_URL_KEY),
    activeView: 'overview',
    bankFilter: '',
    cardFilter: '',
    brokerFilter: '',
    equitySourceMode: 'manual',
    equityDisplayCcy: 'HKD',
    pendingDeleteDate: '',
    pendingDeleteTimer: null
  };

  const $ = id => document.getElementById(id);
  const uid = () => 'r_' + Math.random().toString(36).slice(2, 9);
  const fmt = n => 'HK$' + Number(n || 0).toLocaleString('en-HK', { maximumFractionDigits: 0 });
  const fmtUsd = n => 'US$' + Number(n || 0).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
  const fmtNum = n => Number(n || 0).toLocaleString('en-HK', { maximumFractionDigits: 2 });
  const last4Only = v => String(v || '').replace(/\D/g, '').slice(-4);
  const setStatus = msg => { const el = $('statusBar'); if (el) el.textContent = msg; };
  const setSyncBadge = msg => { const el = $('syncBadge'); if (el) el.textContent = msg; };

  function localDateStr(dateObj = new Date()) {
    try {
      const parts = new Intl.DateTimeFormat('en-CA', {
        timeZone: SYS_TZ,
        year: 'numeric',
        month: '2-digit',
        day: '2-digit'
      }).formatToParts(dateObj);
      const y = parts.find(p => p.type === 'year')?.value;
      const m = parts.find(p => p.type === 'month')?.value;
      const d = parts.find(p => p.type === 'day')?.value;
      if (y && m && d) return `${y}-${m}-${d}`;
    } catch {}
    const y = dateObj.getFullYear();
    const m = String(dateObj.getMonth() + 1).padStart(2, '0');
    const d = String(dateObj.getDate()).padStart(2, '0');
    return `${y}-${m}-${d}`;
  }

  // 將任何 UTC ISO 字串（例如 2027-01-29T16:00:00.000Z）轉為系統本地 YYYY-MM-DD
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
    const dt = new Date(y, m, Math.min(day, maxDay));
    return adjustDueDateBackward(localDateStr(dt));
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

  function computeRealizedPnlMap(trades = []) {
    const sorted = [...trades].sort((a, b) => normalizeDateStr(a.date).localeCompare(normalizeDateStr(b.date)));
    const pos = {};
    const realized = {};
    sorted.forEach(t => {
      const market = String(t.market || 'HK').toUpperCase();
      const ticker = String(t.ticker || '').trim();
      const key = `${market}:${ticker}`;
      if (!ticker) return;
      pos[key] = pos[key] || { broker: t.broker || '', market, ticker, qty: 0, avgCost: 0 };
      realized[key] = realized[key] || 0;
      const qty = Number(t.qty || 0), price = Number(t.price || 0), fee = Number(t.fee || 0);
      if (t.broker && !pos[key].broker) pos[key].broker = t.broker;
      if (t.side === 'BUY') {
        const totalCost = pos[key].qty * pos[key].avgCost + qty * price + fee;
        pos[key].qty += qty;
        pos[key].avgCost = pos[key].qty > 0 ? totalCost / pos[key].qty : 0;
      } else if (t.side === 'SELL') {
        realized[key] += (price - pos[key].avgCost) * qty - fee;
        pos[key].qty = Math.max(0, pos[key].qty - qty);
      }
    });
    return { pos, realized };
  }

  function deriveEquitiesFromTrades(trades, manualEquities) {
    const { pos } = computeRealizedPnlMap(trades);
    const manualMap = {};
    (manualEquities || []).forEach(e => {
      const key = `${String(e.market || 'HK').toUpperCase()}:${String(e.ticker || '').trim()}`;
      manualMap[key] = e;
    });
    return Object.values(pos)
      .filter(p => p.qty > 0)
      .map(p => {
        const key = `${p.market}:${p.ticker}`;
        const m = manualMap[key] || {};
        return {
          rowId: m.rowId || `tr_${p.market}_${p.ticker}`,
          broker: m.broker || p.broker || '',
          market: p.market,
          ticker: p.ticker,
          name: m.name || state.quoteNames[p.ticker] || '',
          shares: p.qty,
          avgCost: p.avgCost,
          price: Number(m.price || p.avgCost || 0),
          prevClose: Number(m.prevClose || m.price || p.avgCost || 0),
          fxRate: p.market === 'US' ? Number(m.fxRate || 7.78) : 1
        };
      });
  }

  function getActiveEquities(equities, trades, mode) {
    return mode === 'trades' ? deriveEquitiesFromTrades(trades, equities) : equities;
  }

  function computeDividendNetMap(dividends = []) {
    const map = {};
    dividends.forEach(d => {
      const key = String(d.ticker || '').trim();
      map[key] = (map[key] || 0) + (Number(d.gross || 0) - Number(d.fee || 0));
    });
    return map;
  }

  function computeSnapshot(raw) {
    const snapDate = normalizeDateStr(raw.snapDate) || localDateStr();
    const deposits = dedupeDeposits(raw.deposits || []);
    const cards = dedupeCards((raw.cards || []).map(c => ({ ...c, dueDate: normalizeDateStr(c.dueDate) })));
    const brokerCash = dedupeBrokerCash(raw.brokerCash || []);
    const equities = dedupeEquities((raw.equities || []).map(e => ({ ...e, ticker: String(e.ticker || '').trim() })));
    const trades = dedupeTrades((raw.trades || []).map(t => ({ ...t, date: normalizeDateStr(t.date), ticker: String(t.ticker || '').trim() })));
    const dividends = dedupeDividends((raw.dividends || []).map(v => ({ ...v, date: normalizeDateStr(v.date), ticker: String(v.ticker || '').trim() })));

    const buckets = { hkdSav: 0, hkdTd: 0, fxSav: 0, fxTd: 0 };
    deposits.forEach(d => {
      const ccy = String(d.ccy || 'HKD').toUpperCase();
      const rate = ccy === 'HKD' ? 1 : Number(d.fxRate || 1);
      const hkd = Number(d.closing ?? d.amount ?? 0) * rate;
      if (d.bucket === 'HKD_TD') buckets.hkdTd += hkd;
      else if (d.bucket === 'FX_SAV') buckets.fxSav += hkd;
      else if (d.bucket === 'FX_TD') buckets.fxTd += hkd;
      else buckets.hkdSav += hkd;
    });

    const brokerCashHkd = brokerCash.reduce((s, b) => s + Number(b.hkd || 0) + Number(b.usd || 0) * Number(b.usdFx || 7.78), 0);
    const cashTotal = buckets.hkdSav + buckets.hkdTd + buckets.fxSav + buckets.fxTd + brokerCashHkd;

    const eqSource = getActiveEquities(equities, trades, state.equitySourceMode);
    let equitiesHkVal = 0;
    let equitiesUsVal = 0;
    let equitiesUsValUsd = 0;
    eqSource.forEach(e => {
      const isUs = String(e.market || 'HK').toUpperCase() === 'US';
      const fx = isUs ? Number(e.fxRate || 7.78) : 1;
      const nativeMv = Number(e.shares || 0) * Number(e.price || 0);
      if (isUs) {
        equitiesUsValUsd += nativeMv;
        equitiesUsVal += nativeMv * fx;
      } else {
        equitiesHkVal += nativeMv;
      }
    });
    const equitiesVal = equitiesHkVal + equitiesUsVal;

    const bondsVal = Number(raw.bondsVal || 0);
    const propertyVal = Number(raw.propertyVal || 0);
    const mortgageDebt = Number(raw.mortgageDebt || 0);
    const cardDebt = cards.reduce((s, c) => s + Number(c.balance || 0), 0);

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
    if (mode === 'exclude_property') {
      const totalAssets = liquidAssets;
      const totalLiabilities = snap.cardDebt;
      return { totalAssets, totalLiabilities, netWorth: totalAssets - totalLiabilities };
    }
    if (mode === 'include_gross') {
      const totalAssets = liquidAssets + snap.propertyVal;
      const totalLiabilities = snap.mortgageDebt + snap.cardDebt;
      return { totalAssets, totalLiabilities, netWorth: totalAssets - totalLiabilities };
    }
    const totalAssets = liquidAssets + snap.propertyEquity;
    const totalLiabilities = snap.cardDebt;
    return { totalAssets, totalLiabilities, netWorth: totalAssets - totalLiabilities };
  }

  function renderFilters() {
    const bankNames = [...new Set(state.deposits.map(d => d.alias).filter(Boolean))];
    if ($('bankFilterSelect')) $('bankFilterSelect').innerHTML = '<option value="">全部戶口</option>' + bankNames.map(n => `<option value="${n}" ${state.bankFilter===n?'selected':''}>${n}</option>`).join('');
    const cardNames = [...new Set(state.cards.map(c => c.alias).filter(Boolean))];
    if ($('cardFilterSelect')) $('cardFilterSelect').innerHTML = '<option value="">全部信用卡</option>' + cardNames.map(n => `<option value="${n}" ${state.cardFilter===n?'selected':''}>${n}</option>`).join('');
    const brokers = [...new Set([...state.brokerCash.map(b => b.broker), ...state.equities.map(e => e.broker), ...state.trades.map(t => t.broker)].filter(Boolean))];
    if ($('brokerFilterSelect')) $('brokerFilterSelect').innerHTML = '<option value="">全部券商/戶口</option>' + brokers.map(n => `<option value="${n}" ${state.brokerFilter===n?'selected':''}>${n}</option>`).join('');
  }

  function renderBankView() {
    const el = $('depositRowsBody');
    if (!el) return;
    const list = state.deposits.filter(d => !state.bankFilter || d.alias === state.bankFilter);
    el.innerHTML = list.map(d => {
      const ccy = String(d.ccy || 'HKD').toUpperCase();
      const rate = ccy === 'HKD' ? 1 : Number(d.fxRate || 1);
      const closing = Number(d.closing ?? d.amount ?? 0);
      return `
        <tr>
          <td><input type="text" value="${d.alias || ''}" data-kind="d" data-id="${d.rowId}" data-f="alias" /></td>
          <td><input type="text" inputmode="numeric" maxlength="4" style="width:70px" value="${last4Only(d.last4)}" data-kind="d" data-id="${d.rowId}" data-f="last4" /></td>
          <td><select data-kind="d" data-id="${d.rowId}" data-f="bucket">
            <option value="HKD_SAV" ${d.bucket==='HKD_SAV'?'selected':''}>港元活期</option>
            <option value="HKD_TD" ${d.bucket==='HKD_TD'?'selected':''}>港元定期</option>
            <option value="FX_SAV" ${d.bucket==='FX_SAV'?'selected':''}>外幣活期</option>
            <option value="FX_TD" ${d.bucket==='FX_TD'?'selected':''}>外幣定期</option>
          </select></td>
          <td><select data-kind="d" data-id="${d.rowId}" data-f="ccy">${FX_CURRENCIES.map(c => `<option value="${c}" ${ccy===c?'selected':''}>${c}</option>`).join('')}</select></td>
          <td><input type="number" step="0.01" inputmode="decimal" style="width:104px" value="${d.opening ?? 0}" data-kind="d" data-id="${d.rowId}" data-f="opening" /></td>
          <td><input type="number" step="0.01" inputmode="decimal" style="width:104px" value="${closing}" data-kind="d" data-id="${d.rowId}" data-f="closing" /></td>
          <td><input type="number" step="0.0001" inputmode="decimal" style="width:88px" value="${rate}" data-kind="d" data-id="${d.rowId}" data-f="fxRate" /></td>
          <td>${fmt(closing * rate)}</td>
          <td><button type="button" class="secondary" data-del="d:${d.rowId}">移除</button></td>
        </tr>
      `;
    }).join('');
  }

  function renderCardsView() {
    const el = $('cardRowsBody');
    if (!el) return;
    const list = state.cards.filter(c => !state.cardFilter || c.alias === state.cardFilter);
    el.innerHTML = list.map(c => `
      <tr>
        <td><input type="text" value="${c.alias || ''}" data-kind="c" data-id="${c.rowId}" data-f="alias" /></td>
        <td><input type="text" inputmode="numeric" maxlength="4" style="width:70px" value="${last4Only(c.last4)}" data-kind="c" data-id="${c.rowId}" data-f="last4" /></td>
        <td><input type="date" value="${normalizeDateStr(c.dueDate)}" data-kind="c" data-id="${c.rowId}" data-f="dueDate" /></td>
        <td><input type="number" step="0.01" inputmode="decimal" style="width:120px" value="${c.balance || 0}" data-kind="c" data-id="${c.rowId}" data-f="balance" /></td>
        <td><button type="button" class="secondary" data-del="c:${c.rowId}">移除</button></td>
      </tr>
    `).join('');

    const hist = [];
    state.snapshots.forEach(s => (s.cards || []).forEach(c => {
      if (!state.cardFilter || c.alias === state.cardFilter) hist.push({ snapDate: normalizeDateStr(s.snapDate), ...c, dueDate: normalizeDateStr(c.dueDate) });
    }));
    if ($('cardHistoryBody')) {
      $('cardHistoryBody').innerHTML = hist.reverse().map(h => `
        <tr><td>${h.snapDate}</td><td>${h.alias || ''}</td><td>${last4Only(h.last4)}</td><td>${h.dueDate || ''}</td><td>${fmt(h.balance)}</td></tr>
      `).join('');
    }
  }

  function renderStocksView() {
    if (!$('brokerCashBody')) return;
    const bcList = state.brokerCash.filter(b => !state.brokerFilter || b.broker === state.brokerFilter);
    $('brokerCashBody').innerHTML = bcList.map(b => `
      <tr>
        <td><input type="text" value="${b.broker || ''}" data-kind="b" data-id="${b.rowId}" data-f="broker" /></td>
        <td><input type="number" step="0.01" inputmode="decimal" value="${b.hkd || 0}" data-kind="b" data-id="${b.rowId}" data-f="hkd" /></td>
        <td><input type="number" step="0.01" inputmode="decimal" value="${b.usd || 0}" data-kind="b" data-id="${b.rowId}" data-f="usd" /></td>
        <td><input type="number" step="0.0001" inputmode="decimal" style="width:90px" value="${b.usdFx || 7.78}" data-kind="b" data-id="${b.rowId}" data-f="usdFx" /></td>
        <td><button type="button" class="secondary" data-del="b:${b.rowId}">移除</button></td>
      </tr>
    `).join('');

    const { realized } = computeRealizedPnlMap(state.trades);
    const divNet = computeDividendNetMap(state.dividends);
    const activeEquities = getActiveEquities(state.equities, state.trades, state.equitySourceMode);
    const eqList = activeEquities.filter(e => !state.brokerFilter || e.broker === state.brokerFilter);
    const isTradeMode = state.equitySourceMode === 'trades';

    let hkTotalHkd = 0;
    let usTotalUsd = 0;
    let usTotalHkd = 0;
    let avgUsdFx = 7.78;
    let fxCount = 0;

    eqList.forEach(e => {
      const isUs = String(e.market || 'HK').toUpperCase() === 'US';
      const fx = isUs ? Number(e.fxRate || 7.78) : 1;
      const nativeMv = Number(e.shares || 0) * Number(e.price || 0);
      if (isUs) {
        usTotalUsd += nativeMv;
        usTotalHkd += nativeMv * fx;
        avgUsdFx = fx;
        fxCount++;
      } else {
        hkTotalHkd += nativeMv;
      }
    });
    const totalMvHkd = hkTotalHkd + usTotalHkd;
    const totalMvUsd = (hkTotalHkd / (avgUsdFx || 7.78)) + usTotalUsd;

    if ($('equitySummaryGrid')) {
      const displayTotal = state.equityDisplayCcy === 'USD' ? fmtUsd(totalMvUsd) : fmt(totalMvHkd);
      $('equitySummaryGrid').innerHTML = [
        ['港股總市值 (HKD)', fmt(hkTotalHkd), ''],
        ['美股總市值 (USD)', fmtUsd(usTotalUsd), ''],
        [`股票總市值 (${state.equityDisplayCcy})`, displayTotal, 'pos']
      ].map(([l, v, c]) => `<div class="card"><div class="kpi-label">${l}</div><div class="kpi-value ${c}">${v}</div></div>`).join('');
    }

    $('equityRowsBody').innerHTML = eqList.map(e => {
      const isUs = String(e.market || 'HK').toUpperCase() === 'US';
      const ccy = isUs ? 'USD' : 'HKD';
      const fx = isUs ? Number(e.fxRate || 7.78) : 1;
      const ticker = String(e.ticker || '').trim();
      const shares = Number(e.shares || 0), price = Number(e.price || 0), avgCost = Number(e.avgCost || 0), prevClose = Number(e.prevClose || price);
      const nativeMv = shares * price;
      const mvHkd = nativeMv * fx;
      const mvLabel = isUs ? fmtUsd(nativeMv) : fmt(nativeMv);
      const posPnl = (price - avgCost) * shares * fx;
      const unrealized = posPnl + (divNet[ticker] || 0);
      const realPnl = (realized[`${isUs ? 'US' : 'HK'}:${ticker}`] || 0) * fx;
      const todayPnl = (price - prevClose) * shares * fx;
      const pct = totalMvHkd > 0 ? ((mvHkd / totalMvHkd) * 100).toFixed(1) : '0.0';
      return `
        <tr>
          <td><input type="text" style="width:82px" value="${e.broker || ''}" data-kind="e" data-id="${e.rowId}" data-f="broker" ${isTradeMode ? 'readonly' : ''} /></td>
          <td><select data-kind="e" data-id="${e.rowId}" data-f="market" ${isTradeMode ? 'disabled' : ''}><option value="HK" ${!isUs?'selected':''}>HK</option><option value="US" ${isUs?'selected':''}>US</option></select></td>
          <td><input type="text" style="width:76px" value="${ticker}" data-kind="e" data-id="${e.rowId}" data-f="ticker" ${isTradeMode ? 'readonly' : ''} /></td>
          <td><input type="text" style="width:110px" value="${e.name || state.quoteNames[ticker] || ''}" data-kind="e" data-id="${e.rowId}" data-f="name" /></td>
          <td>${ccy}</td>
          <td>${mvLabel} / <input type="number" step="0.0001" inputmode="decimal" style="width:72px" value="${shares}" data-kind="e" data-id="${e.rowId}" data-f="shares" ${isTradeMode ? 'readonly' : ''} /></td>
          <td><input type="number" step="0.01" inputmode="decimal" style="width:72px" value="${price}" data-kind="e" data-id="${e.rowId}" data-f="price" /> / <input type="number" step="0.01" inputmode="decimal" style="width:72px" value="${avgCost.toFixed(2)}" data-kind="e" data-id="${e.rowId}" data-f="avgCost" ${isTradeMode ? 'readonly' : ''} /></td>
          <td class="${posPnl>=0?'pos':'neg'}">${fmt(posPnl)}</td>
          <td class="${unrealized>=0?'pos':'neg'}">${fmt(unrealized)}</td>
          <td class="${realPnl>=0?'pos':'neg'}">${fmt(realPnl)}</td>
          <td class="${todayPnl>=0?'pos':'neg'}">${fmt(todayPnl)}</td>
          <td>${pct}%</td>
          <td>${isTradeMode ? '<span class="kpi-label">買賣計算</span>' : `<button type="button" class="secondary" data-del="e:${e.rowId}">移除</button>`}</td>
        </tr>
      `;
    }).join('');

    $('tradeRowsBody').innerHTML = dedupeTrades(state.trades).map(t => `
      <tr>
        <td><input type="date" value="${normalizeDateStr(t.date)}" data-kind="t" data-id="${t.rowId}" data-f="date" /></td>
        <td><input type="text" style="width:80px" value="${t.broker || ''}" data-kind="t" data-id="${t.rowId}" data-f="broker" /></td>
        <td><select data-kind="t" data-id="${t.rowId}" data-f="market"><option value="HK" ${t.market!=='US'?'selected':''}>HK</option><option value="US" ${t.market==='US'?'selected':''}>US</option></select></td>
        <td><input type="text" style="width:76px" value="${t.ticker || ''}" data-kind="t" data-id="${t.rowId}" data-f="ticker" /></td>
        <td><select data-kind="t" data-id="${t.rowId}" data-f="side"><option value="BUY" ${t.side==='BUY'?'selected':''}>BUY</option><option value="SELL" ${t.side==='SELL'?'selected':''}>SELL</option></select></td>
        <td><input type="number" step="0.0001" inputmode="decimal" style="width:80px" value="${t.qty || 0}" data-kind="t" data-id="${t.rowId}" data-f="qty" /></td>
        <td><input type="number" step="0.01" inputmode="decimal" style="width:80px" value="${t.price || 0}" data-kind="t" data-id="${t.rowId}" data-f="price" /></td>
        <td><input type="number" step="0.01" inputmode="decimal" style="width:76px" value="${t.fee || 0}" data-kind="t" data-id="${t.rowId}" data-f="fee" /></td>
        <td><button type="button" class="secondary" data-del="t:${t.rowId}">移除</button></td>
      </tr>
    `).join('');

    $('dividendRowsBody').innerHTML = dedupeDividends(state.dividends).map(d => `
      <tr>
        <td><input type="date" value="${normalizeDateStr(d.date)}" data-kind="v" data-id="${d.rowId}" data-f="date" /></td>
        <td><input type="text" style="width:80px" value="${d.broker || ''}" data-kind="v" data-id="${d.rowId}" data-f="broker" /></td>
        <td><input type="text" style="width:76px" value="${d.ticker || ''}" data-kind="v" data-id="${d.rowId}" data-f="ticker" /></td>
        <td><select data-kind="v" data-id="${d.rowId}" data-f="ccy"><option value="HKD" ${d.ccy!=='USD'?'selected':''}>HKD</option><option value="USD" ${d.ccy==='USD'?'selected':''}>USD</option></select></td>
        <td><input type="number" step="0.01" inputmode="decimal" style="width:84px" value="${d.gross || 0}" data-kind="v" data-id="${d.rowId}" data-f="gross" /></td>
        <td><input type="number" step="0.01" inputmode="decimal" style="width:76px" value="${d.fee || 0}" data-kind="v" data-id="${d.rowId}" data-f="fee" /></td>
        <td><strong>${fmtNum(Number(d.gross || 0) - Number(d.fee || 0))}</strong></td>
        <td><button type="button" class="secondary" data-del="v:${d.rowId}">移除</button></td>
      </tr>
    `).join('');
  }

  function renderOverview() {
    const mode = $('globalModeSelect')?.value || 'include_equity';
    if ($('lineModeLabel')) $('lineModeLabel').textContent = MODE_LABELS[mode];
    if ($('pieModeLabel')) $('pieModeLabel').textContent = MODE_LABELS[mode];

    const latest = state.snapshots[state.snapshots.length - 1] || computeSnapshot({ snapDate: $('snapDate')?.value || localDateStr() });
    const prev = state.snapshots.length > 1 ? state.snapshots[state.snapshots.length - 2] : null;
    const lm = getModeMetrics(latest, mode);
    const pm = prev ? getModeMetrics(prev, mode) : null;
    const growth = pm && pm.netWorth !== 0 ? (((lm.netWorth - pm.netWorth) / Math.abs(pm.netWorth)) * 100).toFixed(2) + '%' : '—';

    if ($('kpiGrid')) {
      $('kpiGrid').innerHTML = [
        ['最新淨資產', fmt(lm.netWorth), lm.netWorth >= 0 ? 'pos' : 'neg'],
        ['總資產', fmt(lm.totalAssets), ''],
        ['總負債', fmt(lm.totalLiabilities), 'neg'],
        ['按月增長', growth, ''],
        ['股票現值（HK+US）', fmt(latest.equitiesVal), ''],
        ['港股 / 美股現值', `${fmt(latest.equitiesHkVal)} / ${fmt(latest.equitiesUsVal)}`, '']
      ].map(([l, v, c]) => `<div class="card"><div class="kpi-label">${l}</div><div class="kpi-value ${c}">${v}</div></div>`).join('');
    }

    const lc = $('lineChart');
    if (lc) {
      const lctx = lc.getContext('2d');
      lctx.clearRect(0, 0, lc.width, lc.height);
      if (state.snapshots.length) {
        const pad = 42, w = lc.width - pad * 2, h = lc.height - pad * 2;
        const vals = state.snapshots.map(s => getModeMetrics(s, mode).netWorth);
        const min = Math.min(...vals, 0), max = Math.max(...vals, 1), span = max - min || 1;
        lctx.strokeStyle = '#64748b';
        lctx.beginPath(); lctx.moveTo(pad, pad); lctx.lineTo(pad, pad + h); lctx.lineTo(pad + w, pad + h); lctx.stroke();
        lctx.strokeStyle = '#2563eb'; lctx.lineWidth = 2.5; lctx.beginPath();
        state.snapshots.forEach((s, i) => {
          const v = getModeMetrics(s, mode).netWorth;
          const x = pad + (state.snapshots.length === 1 ? w / 2 : (i / (state.snapshots.length - 1)) * w);
          const y = pad + h - ((v - min) / span) * h;
          if (i === 0) lctx.moveTo(x, y); else lctx.lineTo(x, y);
        });
        lctx.stroke();
      }
    }

    // Pie Chart 明確列出「券商現金(HKD折算)」
    const items = [
      ['港元活期', latest.hkdSav],
      ['港元定期', latest.hkdTd],
      ['外幣活期', latest.fxSav],
      ['外幣定期', latest.fxTd],
      ['券商現金(HKD折算)', latest.brokerCashHkd],
      ['港股', latest.equitiesHkVal],
      ['美股(HKD)', latest.equitiesUsVal],
      ['債券', latest.bondsVal]
    ];
    if (mode !== 'exclude_property') items.push(['物業', mode === 'include_gross' ? latest.propertyVal : latest.propertyEquity]);
    const active = items.filter(([, v]) => Number(v) > 0);
    const total = active.reduce((s, [, v]) => s + Number(v), 0);
    const pc = $('pieChart');
    if (pc) {
      const pctx = pc.getContext('2d');
      pctx.clearRect(0, 0, pc.width, pc.height);
      const cx = pc.width / 2, cy = pc.height / 2, r = Math.min(cx, cy) - 16;
      let start = -Math.PI / 2;
      active.forEach(([, v], i) => {
        const ang = (v / (total || 1)) * Math.PI * 2;
        pctx.fillStyle = COLORS[i % COLORS.length];
        pctx.beginPath(); pctx.moveTo(cx, cy); pctx.arc(cx, cy, r, start, start + ang); pctx.closePath(); pctx.fill();
        start += ang;
      });
    }
    if ($('pieLegend')) {
      $('pieLegend').innerHTML = active.map(([l, v], i) => `<span class="legend-item"><span class="swatch" style="background:${COLORS[i % COLORS.length]}"></span>${l}: ${fmt(v)} (${total ? ((v/total)*100).toFixed(1) : '0.0'}%)</span>`).join('');
    }

    if ($('snapshotPicker')) {
      $('snapshotPicker').innerHTML = '<option value="">選擇快照載入...</option>' + state.snapshots.map(s => `<option value="${normalizeDateStr(s.snapDate)}">${normalizeDateStr(s.snapDate)}</option>`).join('');
    }
    if ($('historyBody')) {
      $('historyBody').innerHTML = [...state.snapshots].reverse().map(s => {
        const dStr = normalizeDateStr(s.snapDate);
        const m = getModeMetrics(s, mode);
        return `<tr><td>${dStr}</td><td>${fmt(s.cashTotal)}</td><td>${fmt(s.equitiesHkVal)}</td><td>${fmt(s.equitiesUsVal)}</td><td>${fmt(s.propertyVal)}</td><td>${fmt(s.mortgageDebt)}</td><td>${fmt(s.cardDebt)}</td><td>${fmt(m.totalAssets)}</td><td>${fmt(m.totalLiabilities)}</td><td><strong>${fmt(m.netWorth)}</strong></td><td class="no-print"><button type="button" class="secondary" data-load="${dStr}">編輯</button></td></tr>`;
      }).join('');
    }
  }

  function renderAll() {
    renderFilters();
    renderOverview();
    renderBankView();
    renderCardsView();
    renderStocksView();
  }

  function collectSnapshot() {
    const dStr = normalizeDateStr($('snapDate')?.value) || localDateStr();
    return computeSnapshot({
      snapDate: dStr,
      propertyVal: Number($('propertyVal')?.value || 0),
      bondsVal: Number($('bondsVal')?.value || 0),
      mortgageDebt: Number($('mortgageDebt')?.value || 0),
      notes: ($('snapNotes')?.value || '').trim(),
      deposits: dedupeDeposits(state.deposits.map(d => ({ ...d, amount: Number(d.closing ?? d.amount ?? 0), closing: Number(d.closing ?? d.amount ?? 0) }))),
      cards: dedupeCards(state.cards.map(c => ({ ...c, dueDate: normalizeDateStr(c.dueDate) }))),
      brokerCash: dedupeBrokerCash(state.brokerCash),
      equities: dedupeEquities(state.equities.map(e => ({ ...e, ticker: String(e.ticker || '').trim() }))),
      trades: dedupeTrades(state.trades.map(t => ({ ...t, date: normalizeDateStr(t.date), ticker: String(t.ticker || '').trim() }))),
      dividends: dedupeDividends(state.dividends.map(v => ({ ...v, date: normalizeDateStr(v.date), ticker: String(v.ticker || '').trim() })))
    });
  }

  async function saveAndSync() {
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
        body: JSON.stringify({ action: 'syncAll', snapshot: snap, deposits: snap.deposits, cards: snap.cards, brokerCash: snap.brokerCash, equities: snap.equities, trades: snap.trades, dividends: snap.dividends })
      });
      const txt = await res.text();
      setSyncBadge('已同步');
      setStatus(`同步完成 (HTTP ${res.status})：${txt.slice(0, 120)}`);
    } catch (err) {
      setSyncBadge('同步失敗');
      setStatus(`同步失敗：${err.message}`);
    }
  }

  async function deleteCurrentSnapshot() {
    const d = normalizeDateStr($('snapDate')?.value);
    if (!d) return;
    const btn = $('deleteSnapBtn');
    if (state.pendingDeleteDate !== d) {
      state.pendingDeleteDate = d;
      if (btn) btn.textContent = `再按一次確認刪除 ${d}`;
      setStatus(`請在 3 秒內再按一次「刪除此快照」以確認刪除 ${d}。`);
      clearTimeout(state.pendingDeleteTimer);
      state.pendingDeleteTimer = setTimeout(() => {
        state.pendingDeleteDate = '';
        if (btn) btn.textContent = '刪除此快照';
      }, 3000);
      return;
    }

    clearTimeout(state.pendingDeleteTimer);
    state.pendingDeleteDate = '';
    if (btn) btn.textContent = '刪除此快照';

    state.snapshots = state.snapshots.filter(x => normalizeDateStr(x.snapDate) !== d);
    safeStorageSet(STORAGE_KEY, JSON.stringify(state.snapshots));
    renderAll();

    if (state.apiUrl) {
      try {
        setSyncBadge('刪除中...');
        const res = await fetch(state.apiUrl, {
          method: 'POST',
          headers: { 'Content-Type': 'text/plain;charset=utf-8' },
          body: JSON.stringify({ action: 'deleteSnapshot', snapDate: d })
        });
        setSyncBadge('已同步');
        setStatus(`已同步刪除 ${d} 快照與明細 (HTTP ${res.status})。`);
      } catch (err) {
        setSyncBadge('刪除失敗');
        setStatus(`雲端刪除失敗：${err.message}`);
      }
    } else {
      setStatus(`已從本機刪除 ${d} 快照。`);
    }
  }

  async function pullFromSheet() {
    if (!state.apiUrl) return setStatus('請先填寫 Google Apps Script Web App URL。');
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
        state.deposits = dedupeDeposits(latest.deposits);
        state.cards = dedupeCards(latest.cards);
        state.brokerCash = dedupeBrokerCash(latest.brokerCash);
        state.equities = dedupeEquities(latest.equities);
        state.trades = dedupeTrades(latest.trades);
        state.dividends = dedupeDividends(latest.dividends);
      }
      safeStorageSet(STORAGE_KEY, JSON.stringify(state.snapshots));
      renderAll();
      setSyncBadge('已同步');
      setStatus(`已從雲端讀取 ${state.snapshots.length} 筆快照（已去重與校正日期）。`);
    } catch (err) {
      setSyncBadge('讀取失敗');
      setStatus(`讀取失敗：${err.message}`);
    }
  }

  async function fetchFxRates() {
    if (!state.apiUrl) return setStatus('請先填寫 Web App URL。');
    const d = normalizeDateStr($('snapDate')?.value) || localDateStr();
    const ccys = [...new Set(state.deposits.map(x => String(x.ccy || 'HKD').toUpperCase()).filter(c => c !== 'HKD'))];
    for (const ccy of ccys) {
      const res = await fetch(`${state.apiUrl}?action=fxRate&ccy=${encodeURIComponent(ccy)}&date=${encodeURIComponent(d)}`);
      const data = await res.json();
      if (typeof data.rate === 'number') state.deposits.forEach(x => { if (String(x.ccy).toUpperCase() === ccy) x.fxRate = data.rate; });
    }
    renderAll();
  }

  async function fetchQuotes() {
    if (!state.apiUrl) return setStatus('請先填寫 Web App URL。');
    const d = normalizeDateStr($('snapDate')?.value) || localDateStr();
    const activeEquities = getActiveEquities(state.equities, state.trades, state.equitySourceMode);
    for (const e of activeEquities) {
      const ticker = String(e.ticker || '').trim();
      if (!ticker) continue;
      const market = String(e.market || 'HK').toUpperCase();
      const res = await fetch(`${state.apiUrl}?action=stockQuote&market=${encodeURIComponent(market)}&ticker=${encodeURIComponent(ticker)}&date=${encodeURIComponent(d)}`);
      const data = await res.json();
      if (data.name) state.quoteNames[ticker] = data.name;
      const idx = state.equities.findIndex(x => String(x.ticker).trim() === ticker && String(x.market || 'HK').toUpperCase() === market);
      if (idx >= 0) {
        if (data.name) state.equities[idx].name = data.name;
        if (typeof data.price === 'number') state.equities[idx].price = data.price;
        if (typeof data.prevClose === 'number') state.equities[idx].prevClose = data.prevClose;
        if (market === 'US' && typeof data.fxToHkd === 'number') state.equities[idx].fxRate = data.fxToHkd;
      } else {
        state.equities.push({
          rowId: uid(), broker: e.broker || '', market, ticker,
          name: data.name || '', shares: e.shares || 0, avgCost: e.avgCost || 0,
          price: typeof data.price === 'number' ? data.price : (e.price || 0),
          prevClose: typeof data.prevClose === 'number' ? data.prevClose : (e.prevClose || 0),
          fxRate: market === 'US' ? (Number(data.fxToHkd) || 7.78) : 1
        });
      }
    }
    renderAll();
  }

  function bindEvents() {
    document.addEventListener('click', e => {
      const viewBtn = e.target.closest('[data-view]');
      if (viewBtn) {
        state.activeView = viewBtn.dataset.view;
        document.querySelectorAll('#mainTabs button').forEach(b => b.classList.toggle('active-tab', b.dataset.view === state.activeView));
        document.querySelectorAll('.view-panel').forEach(p => p.classList.toggle('active', p.id === `view-${state.activeView}`));
        return;
      }
      const delBtn = e.target.closest('[data-del]');
      if (delBtn) {
        const [k, id] = delBtn.dataset.del.split(':');
        if (k === 'd') state.deposits = state.deposits.filter(x => x.rowId !== id);
        if (k === 'c') state.cards = state.cards.filter(x => x.rowId !== id);
        if (k === 'b') state.brokerCash = state.brokerCash.filter(x => x.rowId !== id);
        if (k === 'e') state.equities = state.equities.filter(x => x.rowId !== id);
        if (k === 't') state.trades = state.trades.filter(x => x.rowId !== id);
        if (k === 'v') state.dividends = state.dividends.filter(x => x.rowId !== id);
        renderAll();
        return;
      }
      const loadBtn = e.target.closest('[data-load]');
      if (loadBtn) {
        const s = state.snapshots.find(x => normalizeDateStr(x.snapDate) === normalizeDateStr(loadBtn.dataset.load));
        if (!s) return;
        $('snapDate').value = normalizeDateStr(s.snapDate);
        $('propertyVal').value = s.propertyVal || 0;
        $('bondsVal').value = s.bondsVal || 0;
        $('mortgageDebt').value = s.mortgageDebt || 0;
        $('snapNotes').value = s.notes || '';
        state.deposits = dedupeDeposits(s.deposits || []);
        state.cards = dedupeCards(s.cards || []);
        state.brokerCash = dedupeBrokerCash(s.brokerCash || []);
        state.equities = dedupeEquities(s.equities || []);
        state.trades = dedupeTrades(s.trades || []);
        state.dividends = dedupeDividends(s.dividends || []);
        renderAll();
      }
    });

    document.addEventListener('change', e => {
      const t = e.target;
      if (!t?.dataset?.kind) return;
      const map = { d: state.deposits, c: state.cards, b: state.brokerCash, e: state.equities, t: state.trades, v: state.dividends };
      const row = map[t.dataset.kind]?.find(x => x.rowId === t.dataset.id);
      if (!row) return;
      const f = t.dataset.f;
      const numFields = ['opening','closing','fxRate','balance','hkd','usd','usdFx','shares','avgCost','price','qty','fee','gross'];
      row[f] = f === 'last4' ? last4Only(t.value) : (numFields.includes(f) ? Number(t.value || 0) : (f === 'ticker' ? String(t.value).trim() : (['date','dueDate'].includes(f) ? normalizeDateStr(t.value) : t.value)));
      if (t.dataset.kind === 'c' && f === 'alias' && !row.dueDate) {
        const prevCard = [...state.snapshots].reverse().flatMap(s => s.cards || []).find(x => x.alias === row.alias && x.dueDate);
        if (prevCard) row.dueDate = addOneMonthAdjusted(prevCard.dueDate);
      }
      if (t.dataset.kind === 'c' && f === 'dueDate') row.dueDate = adjustDueDateBackward(row.dueDate);
      renderAll();
    });

    $('addDepositBtn')?.addEventListener('click', () => {
      state.deposits.push({ rowId: uid(), alias: '', last4: '', bucket: 'HKD_SAV', ccy: 'HKD', opening: 0, closing: 0, fxRate: 1 });
      renderAll();
    });
    $('addCardBtn')?.addEventListener('click', () => { state.cards.push({ rowId: uid(), alias: '', last4: '', dueDate: '', balance: 0 }); renderAll(); });
    $('addBrokerCashBtn')?.addEventListener('click', () => { state.brokerCash.push({ rowId: uid(), broker: '', hkd: 0, usd: 0, usdFx: 7.78 }); renderAll(); });
    $('addEquityBtn')?.addEventListener('click', () => {
      state.equitySourceMode = 'manual';
      if ($('equitySourceMode')) $('equitySourceMode').value = 'manual';
      state.equities.push({ rowId: uid(), broker: '', market: 'HK', ticker: '', name: '', shares: 0, avgCost: 0, price: 0, prevClose: 0, fxRate: 1 });
      renderAll();
    });
    $('addTradeBtn')?.addEventListener('click', () => { state.trades.push({ rowId: uid(), date: normalizeDateStr($('snapDate')?.value) || localDateStr(), broker: '', market: 'HK', ticker: '', side: 'BUY', qty: 0, price: 0, fee: 0 }); renderAll(); });
    $('addDividendBtn')?.addEventListener('click', () => { state.dividends.push({ rowId: uid(), date: normalizeDateStr($('snapDate')?.value) || localDateStr(), broker: '', ticker: '', ccy: 'HKD', gross: 0, fee: 0 }); renderAll(); });

    $('resetFormBtn')?.addEventListener('click', () => {
      ['propertyVal','bondsVal','mortgageDebt'].forEach(id => { if ($(id)) $(id).value = 0; });
      if ($('snapNotes')) $('snapNotes').value = '';
      state.deposits = []; state.cards = []; state.brokerCash = []; state.equities = []; state.trades = []; state.dividends = [];
      renderAll();
    });

    $('snapshotForm')?.addEventListener('submit', async e => { e.preventDefault(); await saveAndSync(); });
    $('deleteSnapBtn')?.addEventListener('click', deleteCurrentSnapshot);
    $('syncPullBtn')?.addEventListener('click', pullFromSheet);
    $('fetchFxBtn')?.addEventListener('click', fetchFxRates);
    $('fetchQuotesBtn')?.addEventListener('click', fetchQuotes);
    $('bankFilterSelect')?.addEventListener('change', e => { state.bankFilter = e.target.value; renderBankView(); });
    $('cardFilterSelect')?.addEventListener('change', e => { state.cardFilter = e.target.value; renderCardsView(); });
    $('brokerFilterSelect')?.addEventListener('change', e => { state.brokerFilter = e.target.value; renderStocksView(); });
    $('equitySourceMode')?.addEventListener('change', e => { state.equitySourceMode = e.target.value; renderAll(); });
    $('equityDisplayCcy')?.addEventListener('change', e => { state.equityDisplayCcy = e.target.value; renderStocksView(); });
    $('globalModeSelect')?.addEventListener('change', renderOverview);
    $('snapshotPicker')?.addEventListener('change', e => {
      if (!e.target.value) return;
      document.querySelector(`[data-load="${CSS.escape(e.target.value)}"]`)?.click();
    });
    $('printBtn')?.addEventListener('click', () => window.print());
    $('exportCsvBtn')?.addEventListener('click', () => {
      const mode = $('globalModeSelect')?.value || 'include_equity';
      const cols = ['snapDate','cashTotal','brokerCashHkd','equitiesHkVal','equitiesUsVal','equitiesVal','bondsVal','propertyVal','mortgageDebt','cardDebt','totalAssets','totalLiabilities','netWorth','notes'];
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
      $('apiUrlInput').addEventListener('change', e => {
        state.apiUrl = e.target.value.trim();
        safeStorageSet(API_URL_KEY, state.apiUrl);
      });
    }
  }

  try {
    if ('serviceWorker' in navigator) navigator.serviceWorker.register('./sw.js').catch(() => {});
    if ($('tzBadge')) $('tzBadge').textContent = SYS_TZ;
    const raw = safeStorageGet(STORAGE_KEY) || safeStorageGet('hk_wealth_snapshots_v6');
    state.snapshots = raw ? JSON.parse(raw).map(computeSnapshot) : [];
    if ($('snapDate')) $('snapDate').value = localDateStr();
    bindEvents();
    renderAll();
  } catch (err) {
    setStatus(`初始化錯誤：${err.message}`);
  }
})();
