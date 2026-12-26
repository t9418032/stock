/**
 * 股票紀錄網站後端（Google Apps Script）
 * 綁定在一份 Google 試算表上。通行碼放在「專案設定 → 指令碼屬性 → TOKEN」。
 */
const TABLES = {
  transactions: ['id','date','market','symbol','name','type','shares','price','fee','tax','amount','note','broker'],
  watchlist:    ['id','market','symbol','name','startDate','startPrice','note','startMode','priceDate']
};
const UA = { 'User-Agent': 'Mozilla/5.0' };

function doPost(e) {
  try {
    const req = JSON.parse(e.postData.contents);
    const token = PropertiesService.getScriptProperties().getProperty('TOKEN');
    if (!token) return out({ ok: false, error: '尚未在指令碼屬性設定 TOKEN' });
    if (req.token !== token) return out({ ok: false, error: '通行碼錯誤' });
    switch (req.action) {
      case 'load':   return out({ ok: true, data: loadAll() });
      case 'upsert': return out(withLock(() => upsert(req.table, req.items)));
      case 'remove': return out(withLock(() => remove(req.table, req.id)));
      case 'quotes': return out({ ok: true, quotes: getQuotes(req.list || []) });
      case 'close':  return out({ ok: true, result: getClose(req.market, req.symbol, req.date) });
      case 'tradingDay': return out({ ok: true, date: getTradingDay(req.market, req.back, req.date) });
      case 'market': return out({ ok: true, market: getMarket() });
      default:       return out({ ok: false, error: '未知的動作' });
    }
  } catch (err) {
    return out({ ok: false, error: String(err && err.message || err) });
  }
}

function out(obj) {
  return ContentService.createTextOutput(JSON.stringify(obj)).setMimeType(ContentService.MimeType.JSON);
}
function withLock(fn) {
  const lock = LockService.getScriptLock();
  lock.waitLock(20000);
  try { return fn(); } finally { lock.releaseLock(); }
}

/* ---------- 資料 ---------- */
function sheet(table) {
  const head = TABLES[table];
  if (!head) throw new Error('未知的資料表');
  const ss = SpreadsheetApp.getActiveSpreadsheet();
  let sh = ss.getSheetByName(table);
  if (!sh) {
    sh = ss.insertSheet(table);
    sh.getRange(1, 1, sh.getMaxRows(), head.length).setNumberFormat('@'); // 純文字，保留 0050 開頭的 0
    sh.getRange(1, 1, 1, head.length).setValues([head]);
  }
  return sh;
}
function readRows(table) {
  const values = sheet(table).getDataRange().getDisplayValues();
  const head = TABLES[table];
  return values.slice(1).filter(r => r[0]).map(r => {
    const o = {};
    head.forEach((k, i) => o[k] = r[i] || '');
    return o;
  });
}
function writeRows(table, rows) {
  const sh = sheet(table), head = TABLES[table];
  const need = rows.length + 1;
  if (sh.getMaxRows() < need) sh.insertRowsAfter(sh.getMaxRows(), need - sh.getMaxRows());
  sh.getRange(1, 1, sh.getMaxRows(), head.length).setNumberFormat('@');
  const values = [head].concat(rows.map(o => head.map(k => o[k] == null ? '' : String(o[k]))));
  sh.getRange(1, 1, values.length, head.length).setValues(values);
  if (sh.getMaxRows() > need) sh.getRange(need + 1, 1, sh.getMaxRows() - need, head.length).clearContent();
}
function loadAll() {
  return { transactions: readRows('transactions'), watchlist: readRows('watchlist') };
}
function upsert(table, items) {
  const rows = readRows(table), index = {};
  rows.forEach((r, i) => index[r.id] = i);
  (items || []).forEach(it => {
    if (!it.id) return;
    if (it.id in index) rows[index[it.id]] = it;
    else { index[it.id] = rows.length; rows.push(it); }
  });
  writeRows(table, rows);
  return { ok: true, data: loadAll() };
}
function remove(table, id) {
  writeRows(table, readRows(table).filter(r => r.id !== id));
  return { ok: true, data: loadAll() };
}

/* ---------- 報價 ---------- */
function num(v) {
  if (v === null || v === undefined) return null;
  const s = String(v).replace(/,/g, '').trim();
  if (s === '' || s === '-') return null;
  const n = Number(s);
  return isFinite(n) ? n : null;
}
function cached(key, seconds, fn) {
  const c = CacheService.getScriptCache(), hit = c.get(key);
  if (hit) return JSON.parse(hit);
  const val = fn();
  if (val !== null) c.put(key, JSON.stringify(val), seconds);
  return val;
}

// list: [{market:'TW'|'US', symbol:'2330'}]
function getQuotes(list) {
  const clean = list
    .map(x => ({ market: x.market === 'US' ? 'US' : 'TW', symbol: String(x.symbol || '').toUpperCase().trim() }))
    .filter(x => /^[A-Z0-9.\-]{1,12}$/.test(x.symbol))
    .slice(0, 100);
  const tw = unique(clean.filter(x => x.market === 'TW').map(x => x.symbol));
  const us = unique(clean.filter(x => x.market === 'US').map(x => x.symbol));
  const result = {};
  if (tw.length) Object.assign(result, twQuotes(tw));
  if (us.length) Object.assign(result, usQuotes(us));
  return result;
}
function hashKey(prefix, symbols) {
  return prefix + ':' + Utilities.base64Encode(Utilities.computeDigest(Utilities.DigestAlgorithm.MD5, symbols.join(',')));
}
function unique(a) { return Array.from(new Set(a)).sort(); }

// 證交所基本市況報導網站（非正式公開 API，格式可能改版）
function misFetch(channels) {
  const url = 'https://mis.twse.com.tw/stock/api/getStockInfo.jsp?json=1&delay=0&ex_ch=' +
              encodeURIComponent(channels.join('|')) + '&_=' + Date.now();
  const res = UrlFetchApp.fetch(url, { headers: UA, muteHttpExceptions: true });
  if (res.getResponseCode() !== 200) throw new Error('證交所回應 ' + res.getResponseCode());
  return JSON.parse(res.getContentText()).msgArray || [];
}
function misQuote(m) {
  let price = num(m.z), kind = '成交';
  if (price === null) { price = num(String(m.b || '').split('_')[0]); kind = '買一價'; }
  if (price === null || price === 0) { price = num(m.y); kind = '昨收'; }
  return { name: m.n || '', price: price, prevClose: num(m.y), kind: kind,
           time: (m.d || '') + ' ' + (m.t || '') };
}
function twQuotes(symbols) {
  return cached(hashKey('tw', symbols), 20, () => {
    const result = {};
    for (let i = 0; i < symbols.length; i += 20) {
      const ch = [];
      symbols.slice(i, i + 20).forEach(s => ch.push('tse_' + s + '.tw', 'otc_' + s + '.tw'));
      try {
        misFetch(ch).forEach(m => { if (m.c) result['TW:' + m.c] = misQuote(m); });
      } catch (e) { console.warn('證交所報價失敗：' + e); }
    }
    // 證交所抓不到的，改用 Yahoo Finance（上市 .TW、上櫃 .TWO）
    symbols.filter(s => !result['TW:' + s]).forEach(s => {
      const q = yahooQuote(s + '.TW') || yahooQuote(s + '.TWO');
      if (q) result['TW:' + s] = q;
    });
    return Object.keys(result).length ? result : null;
  }) || {};
}

// 美股：先用 GOOGLEFINANCE，抓不到再用 Yahoo Finance
function googleFinance(tickers) {
  return withLock(() => {
    const ss = SpreadsheetApp.getActiveSpreadsheet();
    let sh = ss.getSheetByName('_quote');
    if (!sh) { sh = ss.insertSheet('_quote'); sh.hideSheet(); }
    sh.clear();
    if (sh.getMaxRows() < tickers.length) sh.insertRowsAfter(sh.getMaxRows(), tickers.length - sh.getMaxRows());
    const f = (t, a) => '=IFERROR(GOOGLEFINANCE("' + t + '","' + a + '"),"")';
    sh.getRange(1, 1, tickers.length, 3)
      .setFormulas(tickers.map(t => [f(t, 'price'), f(t, 'closeyest'), f(t, 'name')]));
    SpreadsheetApp.flush();
    let v = sh.getRange(1, 1, tickers.length, 3).getValues();
    for (let i = 0; i < 5 && v.some(r => r[0] === 'Loading...'); i++) {
      Utilities.sleep(1000);
      v = sh.getRange(1, 1, tickers.length, 3).getValues();
    }
    return v;
  });
}
function yahooQuote(symbol) {
  try {
    const res = UrlFetchApp.fetch('https://query1.finance.yahoo.com/v8/finance/chart/' +
      encodeURIComponent(symbol) + '?interval=1d&range=1d', { headers: UA, muteHttpExceptions: true });
    if (res.getResponseCode() !== 200) return null;
    const m = JSON.parse(res.getContentText()).chart.result[0].meta;
    return { name: m.shortName || symbol, price: m.regularMarketPrice,
             prevClose: m.chartPreviousClose, kind: 'Yahoo',
             time: Utilities.formatDate(new Date(m.regularMarketTime * 1000), 'Asia/Taipei', 'yyyyMMdd HH:mm') };
  } catch (e) { console.warn(e); return null; }
}
function financeQuotes(items) { // items: [{key, google, yahoo}]
  const v = googleFinance(items.map(x => x.google));
  const now = Utilities.formatDate(new Date(), 'Asia/Taipei', 'yyyyMMdd HH:mm');
  const result = {};
  items.forEach((x, i) => {
    const price = typeof v[i][0] === 'number' ? v[i][0] : null;
    const q = price !== null
      ? { name: String(v[i][2] || ''), price: price,
          prevClose: typeof v[i][1] === 'number' ? v[i][1] : null,
          kind: 'Google（可能延遲）', time: now }
      : yahooQuote(x.yahoo);
    if (q) result[x.key] = q;
  });
  return result;
}
function usQuotes(symbols) {
  return cached(hashKey('us', symbols), 30, () =>
    financeQuotes(symbols.map(s => ({ key: 'US:' + s, google: s, yahoo: s.replace('.', '-') }))));
}

/* ---------- 指定日期收盤價（Yahoo Finance，未還原除權息） ---------- */
// 回傳 status: 'ok'（含 close、date）、'pending'（尚未收盤）、'none'（查不到）
function getClose(market, symbol, date) {
  symbol = String(symbol || '').toUpperCase().trim();
  if (!/^[A-Z0-9.\-]{1,12}$/.test(symbol) || !/^\d{4}-\d{2}-\d{2}$/.test(date)) return { status: 'none' };
  if (market === 'IDX') {
    const x = INDEXES[symbol];
    if (!x) return { status: 'none' };
    return symbol === 'TXF' ? txfClose(date) : yahooClose([x.ticker], x.tz, x.closeAt, date);
  }
  return market === 'US'
    ? yahooClose([symbol.replace('.', '-')], 'America/New_York', '16:15', date)
    : yahooClose([symbol + '.TW', symbol + '.TWO'], 'Asia/Taipei', '14:00', date);
}
// 指定日期（含）以前最近一個交易日的收盤價
function yahooClose(tickers, tz, closeAt, date) {
  const fmtDate = d => Utilities.formatDate(d, tz, 'yyyy-MM-dd');
  if (notClosed(tz, closeAt, date)) return { status: 'pending' };
  const end = Math.floor(Date.parse(date + 'T00:00:00Z') / 1000);
  for (const t of tickers) {
    const res = UrlFetchApp.fetch('https://query1.finance.yahoo.com/v8/finance/chart/' + encodeURIComponent(t) +
      '?interval=1d&period1=' + (end - 20 * 86400) + '&period2=' + (end + 2 * 86400), { headers: UA, muteHttpExceptions: true });
    if (res.getResponseCode() === 404) continue;
    if (res.getResponseCode() !== 200) throw new Error('Yahoo 回應 ' + res.getResponseCode());
    const r = JSON.parse(res.getContentText()).chart.result[0];
    const closes = r.indicators.quote[0].close || [];
    let best = null;
    (r.timestamp || []).forEach((ts, i) => {
      const d = fmtDate(new Date(ts * 1000));
      if (d <= date && closes[i] !== null) best = { status: 'ok', date: d, close: Math.round(closes[i] * 10000) / 10000 };
    });
    if (best) return waitForToday(best, tz, date);
  }
  return { status: 'none' };
}
function notClosed(tz, closeAt, date) {
  const now = new Date(), today = Utilities.formatDate(now, tz, 'yyyy-MM-dd');
  return date > today || (date === today && Utilities.formatDate(now, tz, 'HH:mm') < closeAt);
}
// 今天是平日但還沒有今天的資料：等資料更新，不拿前一天代替
function waitForToday(best, tz, date) {
  const now = new Date(), today = Utilities.formatDate(now, tz, 'yyyy-MM-dd');
  const weekday = Number(Utilities.formatDate(now, tz, 'u')) <= 5;
  return date === today && best.date !== today && weekday ? { status: 'pending' } : best;
}

// 交易日查詢。back=5 代表今天以前第 5 個交易日；否則回傳 date 當天或之前最近的交易日。
// 台股以 2330、美股以道瓊的日線當交易日曆
function getTradingDay(market, back, date) {
  const tz = market === 'US' ? 'America/New_York' : 'Asia/Taipei';
  const ticker = market === 'US' ? '^DJI' : '2330.TW';
  const fmtDate = d => Utilities.formatDate(d, tz, 'yyyy-MM-dd');
  const now = Math.floor(Date.now() / 1000);
  const res = UrlFetchApp.fetch('https://query1.finance.yahoo.com/v8/finance/chart/' + encodeURIComponent(ticker) +
    '?interval=1d&period1=' + (now - 420 * 86400) + '&period2=' + (now + 86400), { headers: UA, muteHttpExceptions: true });
  if (res.getResponseCode() !== 200) throw new Error('Yahoo 回應 ' + res.getResponseCode());
  const r = JSON.parse(res.getContentText()).chart.result[0];
  const closes = r.indicators.quote[0].close || [];
  const days = (r.timestamp || []).filter((ts, i) => closes[i] !== null).map(ts => fmtDate(new Date(ts * 1000)));
  const today = fmtDate(new Date());
  const list = back ? days.filter(d => d < today) : days.filter(d => d <= String(date));
  const found = list[list.length - (back ? Number(back) : 1)];
  if (!found) throw new Error('查不到交易日');
  return found;
}

/* ---------- 指數追蹤 ---------- */
const INDEXES = {
  TAIEX: { ticker: '^TWII', tz: 'Asia/Taipei',      closeAt: '14:00' },
  TXF:   {},
  DJI:   { ticker: '^DJI',  tz: 'America/New_York', closeAt: '16:15' },
  SPX:   { ticker: '^GSPC', tz: 'America/New_York', closeAt: '16:15' },
  IXIC:  { ticker: '^IXIC', tz: 'America/New_York', closeAt: '16:15' },
  SOX:   { ticker: '^SOX',  tz: 'America/New_York', closeAt: '16:15' }
};
// 台指期歷史收盤：期交所「期貨每日交易行情下載」，取一般交易時段的近月契約
function txfClose(date) {
  const tz = 'Asia/Taipei';
  if (notClosed(tz, '15:00', date)) return { status: 'pending' };
  const slash = ms => Utilities.formatDate(new Date(ms), 'UTC', 'yyyy/MM/dd');
  const end = Date.parse(date + 'T00:00:00Z');
  const res = UrlFetchApp.fetch('https://www.taifex.com.tw/cht/3/futDataDown', {
    method: 'post', headers: UA, muteHttpExceptions: true,
    payload: { down_type: '1', commodity_id: 'TX', queryStartDate: slash(end - 20 * 86400000), queryEndDate: slash(end) }
  });
  if (res.getResponseCode() !== 200) throw new Error('期交所回應 ' + res.getResponseCode());
  const text = res.getContentText('Big5');
  if (text.indexOf('交易日期') !== 0 && text.indexOf('交易日期') !== 1) throw new Error('期交所回傳的不是行情檔');
  const rows = Utilities.parseCsv(text.trim());
  const head = rows.shift().map(h => h.trim());
  const col = name => head.indexOf(name);
  const iDate = col('交易日期'), iCode = col('契約'), iMonth = col('到期月份(週別)'), iClose = col('收盤價'), iSession = col('交易時段');
  if ([iDate, iCode, iMonth, iClose, iSession].some(i => i < 0)) throw new Error('期交所欄位格式已改變');
  let best = null;
  rows.forEach(r => {
    const d = String(r[iDate]).trim().replace(/\//g, '-'), month = String(r[iMonth]).trim(), close = num(r[iClose]);
    if (String(r[iCode]).trim() !== 'TX' || !/^\d{6}$/.test(month) || String(r[iSession]).trim() !== '一般') return;
    if (close === null || d > date) return;
    if (!best || d > best.date || (d === best.date && month < best.month)) best = { status: 'ok', date: d, month: month, close: close };
  });
  return best ? waitForToday(best, tz, date) : { status: 'none' };
}

/* ---------- 大盤 ---------- */
function getMarket() {
  return cached('market', 20, () => {
    const list = [];
    let taiex = null;
    try { const m = misFetch(['tse_t00.tw'])[0]; if (m) taiex = misQuote(m); } catch (e) { console.warn(e); }
    list.push(row('加權指數', taiex));
    list.push(row('台指期近月', txf()));
    const us = [
      { key: '道瓊工業',   google: 'INDEXDJX:.DJI',     yahoo: '^DJI' },
      { key: 'S&P 500',    google: 'INDEXSP:.INX',      yahoo: '^GSPC' },
      { key: '那斯達克',   google: 'INDEXNASDAQ:.IXIC', yahoo: '^IXIC' },
      { key: '費城半導體', google: 'INDEXNASDAQ:SOX',   yahoo: '^SOX' }
    ];
    const q = financeQuotes(us);
    us.forEach(x => list.push(row(x.key, q[x.key])));
    return list;
  });
}
function row(label, q) {
  return q ? { label: label, price: q.price, prevClose: q.prevClose, time: q.time, kind: q.kind }
           : { label: label, price: null };
}

// 台指期：期交所行情資訊網。日盤與夜盤取時間較新者。
function txfSession(marketType) {
  try {
    const res = UrlFetchApp.fetch('https://mis.taifex.com.tw/futures/api/getQuoteList', {
      method: 'post', contentType: 'application/json', headers: UA, muteHttpExceptions: true,
      payload: JSON.stringify({ MarketType: marketType, SymbolType: 'F', KindID: '1', CID: 'TXF',
        ExpireMonth: '', RowSize: '全部', PageNo: '', SortColumn: '', AscDesc: 'A' })
    });
    if (res.getResponseCode() !== 200) return null;
    const list = JSON.parse(res.getContentText()).RtData.QuoteList;
    const m = list.find(x => /^TXF.+-(F|M)$/.test(x.SymbolID) && num(x.CLastPrice) !== null);
    if (!m) return null;
    return { price: num(m.CLastPrice), prevClose: num(m.CRefPrice),
             time: (m.CDate || '') + ' ' + String(m.CTime || '').replace(/^(\d\d)(\d\d)(\d\d)$/, '$1:$2:$3'),
             kind: (m.DispCName || '') + (marketType === '1' ? '（夜盤）' : '（日盤）') };
  } catch (e) { console.warn(e); return null; }
}
function txf() {
  const a = [txfSession('0'), txfSession('1')].filter(Boolean);
  a.sort((x, y) => x.time < y.time ? 1 : -1);
  return a[0] || null;
}

/** 部署後在編輯器手動執行一次，檢查各報價來源（看「執行記錄」）。 */
function testQuotes() {
  CacheService.getScriptCache().remove('market');
  console.log(JSON.stringify(getMarket(), null, 2));
  console.log(JSON.stringify(getQuotes([
    { market: 'TW', symbol: '2330' }, { market: 'TW', symbol: '6488' }, { market: 'US', symbol: 'AAPL' }]), null, 2));
  console.log(JSON.stringify(getClose('TW', '2330', '2026-12-01')));
  console.log('前5個交易日 ' + getTradingDay('TW', 5));
  Object.keys(INDEXES).forEach(s => console.log(s + ' ' + JSON.stringify(getClose('IDX', s, '2026-12-01'))));
}
