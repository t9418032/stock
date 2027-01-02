const $ = s => document.querySelector(s);
const LS = {
  get(k, d) { try { const v = localStorage.getItem(k); return v ? JSON.parse(v) : d; } catch { return d; } },
  set(k, v) { try { localStorage.setItem(k, JSON.stringify(v)); return true; } catch { return false; } }
};
let cfg = LS.get('stk.cfg', { url: '', token: '' });
let data = { transactions: [], watchlist: [] };
let quotes = {}, market = [];
const TYPE = { buy: '買進', sell: '賣出', cashdiv: '現金股利', stockdiv: '股票股利', capred: '減資' };
const MKT = { TW: '台股', US: '美股' };
const IDX = { TAIEX: '加權指數', TXF: '台指期近月', DJI: '道瓊工業', SPX: 'S&P 500', IXIC: '那斯達克', SOX: '費城半導體' };
const online = () => !!(cfg.url && cfg.token);
const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const fmt = (v, d = 2) => v === null || v === undefined || !isFinite(v) ? '—' : v.toLocaleString('zh-TW', { minimumFractionDigits: 0, maximumFractionDigits: d });
const cls = v => v > 1e-9 ? 'up' : v < -1e-9 ? 'down' : 'flat';
const signed = (v, d = 2) => v === null || !isFinite(v) ? '—' : (v > 1e-9 ? '▲ +' : v < -1e-9 ? '▼ ' : '') + fmt(v, d);
const pct = v => v === null || !isFinite(v) ? '—' : (v > 0 ? '+' : '') + v.toFixed(2) + '%';
const today = () => { const d = new Date(); return new Date(d - d.getTimezoneOffset() * 60000).toISOString().slice(0, 10); };
const uid = () => Date.now().toString(36) + Math.random().toString(36).slice(2, 8);
const normSymbol = s => String(s || '').trim().toUpperCase();

function msg(text, bad) { const m = $('#msg'); m.textContent = text || ''; m.className = bad ? 'bad' : ''; }

/* ---------- 儲存 ---------- */
async function api(body) {
  // text/plain 可避免瀏覽器的 CORS 預檢，Apps Script 不支援預檢
  const res = await fetch(cfg.url, { method: 'POST', headers: { 'Content-Type': 'text/plain' }, body: JSON.stringify({ token: cfg.token, ...body }) });
  const j = await res.json();
  if (!j.ok) throw new Error(j.error);
  return j;
}
async function load() {
  if (!online()) { data = LS.get('stk.data', { transactions: [], watchlist: [] }); msg('本機模式：資料只存在這個瀏覽器，沒有即時報價。到「設定」連接 Google 試算表。'); return; }
  msg('讀取中…');
  try { data = (await api({ action: 'load' })).data; msg(''); }
  catch (e) { msg('讀取失敗：' + e.message, true); }
}
async function upsert(table, items) {
  if (online()) data = (await api({ action: 'upsert', table, items })).data;
  else {
    const map = new Map(data[table].map(x => [x.id, x]));
    items.forEach(x => map.set(x.id, x));
    data[table] = [...map.values()];
    if (!LS.set('stk.data', data)) throw new Error('瀏覽器無法儲存資料');
  }
}
async function remove(table, id) {
  if (online()) data = (await api({ action: 'remove', table, id })).data;
  else { data[table] = data[table].filter(x => x.id !== id); LS.set('stk.data', data); }
}
async function guard(btn, fn) {
  if (btn) btn.disabled = true;
  try { await fn(); } catch (e) { msg('失敗：' + e.message, true); }
  finally { if (btn) btn.disabled = false; }
}

/* ---------- 報價 ---------- */
async function refresh() {
  if (!online()) { render(); return; }
  const want = new Map();
  data.watchlist.filter(w => w.market !== 'IDX').forEach(w => want.set(w.market + ':' + w.symbol, { market: w.market, symbol: w.symbol }));
  Calc.positions(data.transactions).list.filter(p => p.shares > 0)
    .forEach(p => want.set(p.market + ':' + p.symbol, { market: p.market, symbol: p.symbol }));
  const errors = [];
  await fillPending().catch(e => errors.push('收盤價：' + e.message));
  data.watchlist.filter(w => w.market !== 'IDX').forEach(w => want.set(w.market + ':' + w.symbol, { market: w.market, symbol: w.symbol }));
  await Promise.all([
    api({ action: 'market' }).then(r => market = r.market).catch(e => errors.push('大盤：' + e.message)),
    want.size ? api({ action: 'quotes', list: [...want.values()] }).then(r => quotes = r.quotes).catch(e => errors.push('個股：' + e.message)) : null
  ]);
  $('#updated').textContent = '更新於 ' + new Date().toLocaleTimeString('zh-TW', { hour12: false });
  const missing = [...want.keys()].filter(k => !quotes[k]).map(k => k.split(':')[1]);
  if (missing.length && !errors.length) errors.push('抓不到報價：' + missing.join('、'));
  msg(errors.join('；'), errors.length > 0);
  render();
}

/* ---------- 畫面 ---------- */
function render() { renderMarket(); renderWatch(); renderIdx(); renderHoldings(); renderTx(); renderHistory(true); }

// 各指數的查詢代號。美股平常用 Google Finance，抓不到時後端改用 Yahoo Finance
const SOURCE = {
  '加權指數': { from: '證交所', code: 'tse_t00.tw' },
  '台指期近月': { from: '期交所', code: 'TXF' },
  '道瓊工業': { from: 'Google', code: '.DJI:INDEXDJX', yahoo: '^DJI' },
  'S&P 500': { from: 'Google', code: '.INX:INDEXSP', yahoo: '^GSPC' },
  '那斯達克': { from: 'Google', code: '.IXIC:INDEXNASDAQ', yahoo: '^IXIC' },
  '費城半導體': { from: 'Google', code: 'SOX:INDEXNASDAQ', yahoo: '^SOX' }
};
function sourceText(label, kind) {
  const s = SOURCE[label];
  return kind === 'Yahoo' && s.yahoo ? `Yahoo：${s.yahoo}` : `${s.from}：${s.code}`;
}

function renderMarket() {
  const names = ['加權指數', '台指期近月', '道瓊工業', 'S&P 500', '那斯達克', '費城半導體'];
  $('#market').innerHTML = names.map(label => {
    const m = market.find(x => x.label === label) || {};
    const has = m.price !== null && m.price !== undefined;
    const d = has && m.prevClose ? m.price - m.prevClose : null;
    return `<div class="card"><div class="label">${esc(label)}</div>
      <div class="big ${d === null ? '' : cls(d)}">${has ? fmt(m.price) : '—'}</div>
      <div class="${d === null ? 'flat' : cls(d)}">${d === null ? '—' : signed(d) + '（' + pct(d / m.prevClose * 100) + '）'}</div>
      <div class="hint">${esc(sourceText(label, m.kind))}</div>
      <div class="hint">${esc(has ? [m.kind, m.time].filter(Boolean).join(' ') : online() ? '無資料' : '未連線')}</div></div>`;
  }).join('');
}

// 追蹤日期：日期（舊到新）→ 代號；代號：代號 → 日期（舊到新）
function sortWatch(list, mode) {
  const bySymbol = (a, b) => String(a.symbol).localeCompare(String(b.symbol));
  const byDate = (a, b) => String(a.startDate).localeCompare(String(b.startDate));
  return [...list].sort(mode === 'symbol' ? (a, b) => bySymbol(a, b) || byDate(a, b) : (a, b) => byDate(a, b) || bySymbol(a, b));
}

function renderWatch() {
  $('#watch tbody').innerHTML = sortWatch(data.watchlist.filter(w => w.market !== 'IDX'), $('#watchSort').value).map(w => {
    const q = quotes[w.market + ':' + w.symbol], price = q ? q.price : null, start = Calc.n(w.startPrice);
    const d = price !== null && start ? price - start : null;
    const c = d === null ? '' : cls(d);
    return `<tr><td>${esc(w.symbol)}</td><td>${esc(w.name || q?.name)}</td><td>${MKT[w.market] || ''}</td>
      <td>${esc(w.startDate)}</td><td class="r">${startCell(w)}</td>
      <td class="r ${c}" title="${esc(q ? q.kind + ' ' + q.time : '')}">${fmt(price, 4)}${q && q.kind !== '成交' ? `<small> ${esc(q.kind)}</small>` : ''}</td>
      <td class="r ${c}">${signed(d)}</td><td class="r ${c}">${d === null ? '—' : pct(d / start * 100)}</td>
      <td>${esc(w.note)}</td>
      <td><button data-edit="watchlist" data-id="${esc(w.id)}">改</button> <button data-del="watchlist" data-id="${esc(w.id)}">刪</button></td></tr>`;
  }).join('') || '<tr><td colspan="10" class="hint">尚未加入追蹤股票</td></tr>';
}

function startCell(w) {
  const start = Calc.n(w.startPrice);
  if (!start) return '待收盤';
  const day = w.priceDate && w.priceDate !== w.startDate ? ' ' + esc(w.priceDate.slice(5)) : '';
  return fmt(start, 4) + (w.startMode === 'close' ? `<small class="hint"> 收盤${day}</small>` : '');
}

function renderIdx() {
  $('#idx tbody').innerHTML = sortWatch(data.watchlist.filter(w => w.market === 'IDX'), $('#idxSort').value).map(w => {
    const m = market.find(x => x.label === IDX[w.symbol]);
    const price = m && m.price !== null && m.price !== undefined ? m.price : null, start = Calc.n(w.startPrice);
    const d = price !== null && start ? price - start : null, c = d === null ? '' : cls(d);
    return `<tr><td>${esc(w.symbol)}</td><td>${esc(IDX[w.symbol])}</td><td>${esc(w.startDate)}</td><td class="r">${startCell(w)}</td>
      <td class="r ${c}" title="${esc(m && price !== null ? [m.kind, m.time].filter(Boolean).join(' ') : '')}">${fmt(price)}</td>
      <td class="r ${c}">${signed(d)}</td><td class="r ${c}">${d === null ? '—' : pct(d / start * 100)}</td><td>${esc(w.note)}</td>
      <td><button data-edit="watchlist" data-id="${esc(w.id)}">改</button> <button data-del="watchlist" data-id="${esc(w.id)}">刪</button></td></tr>`;
  }).join('') || '<tr><td colspan="9" class="hint">尚未加入追蹤指數</td></tr>';
}

const BROKERS = ['元大', '凱基', '富邦', '國泰', '永豐金', '群益', '元富', '玉山', '中信', '兆豐'];
const NONE = '未指定';
const brokerName = b => b || NONE;
function renderBrokers() {
  const used = [...new Set(data.transactions.map(t => String(t.broker || '').trim()))].sort();
  $('#brokers').innerHTML = [...new Set([...used.filter(Boolean), ...BROKERS])].map(b => `<option value="${esc(b)}">`).join('');
  const sel = $('#brokerFilter'), prev = sel.value || '*';
  sel.innerHTML = '<option value="*">全部券商</option>' + used.map(b => `<option value="=${esc(b)}">${esc(brokerName(b))}</option>`).join('');
  sel.value = [...sel.options].some(o => o.value === prev) ? prev : '*';
}
// 持股扣掉預估賣出費用後可拿回的金額；分散多家券商時分開計算
function netValue(p, price) {
  const parts = p.parts || [p];
  return price * p.shares - parts.reduce((s, x) => s + Calc.sellCost(p.market, p.symbol, x.shares, price), 0);
}
// 未實現損益；缺報價回傳 null
function unrealized(p) {
  if (p.shares <= 0) return 0;
  const q = quotes[p.market + ':' + p.symbol];
  return q && q.price !== null ? netValue(p, q.price) - p.cost : null;
}

// 最賺／最賠排行；沿用目前的券商篩選，台股和美股分開排（幣別不同）
function renderRank(groups) {
  const size = Number($('#rankSize').value), withOpen = $('#rankBasis').value === 'total';
  const markets = [...new Set(groups.map(g => g.market))].sort();
  let missing = 0;
  const table = (title, list, m) => `<div><h3>${title}${markets.length > 1 ? `（${MKT[m]}）` : ''}</h3><div class="scroll"><table><thead><tr><th class="r">名次</th><th>股票</th><th class="r">損益</th></tr></thead><tbody>${
    list.map((x, i) => `<tr><td class="r">${i + 1}</td><td>${esc(x.g.symbol)} ${esc(x.g.name || quotes[x.g.key]?.name)}</td><td class="r ${cls(x.v)}">${signed(x.v, 0)}</td></tr>`).join('')
    || '<tr><td colspan="3" class="hint">沒有資料</td></tr>'}</tbody></table></div></div>`;
  $('#rank').innerHTML = markets.map(m => {
    const rows = groups.filter(g => g.market === m).map(g => {
      let v = g.realized + g.dividend;
      if (withOpen) { const u = unrealized(g); if (u === null) missing++; else v += u; }
      return { g, v };
    });
    const win = rows.filter(x => x.v >= 0.5).sort((a, b) => b.v - a.v).slice(0, size);
    const lose = rows.filter(x => x.v <= -0.5).sort((a, b) => a.v - b.v).slice(0, size);
    return table(`最賺前 ${size} 名`, win, m) + table(`最賠前 ${size} 名`, lose, m);
  }).join('') || '<p class="hint">尚無交易紀錄</p>';
  $('#rankNote').textContent = missing ? `有 ${missing} 檔持股缺報價，這幾檔只計已實現損益。` : '';
}

function renderHoldings() {
  renderBrokers();
  const pick = $('#brokerFilter').value, all = pick === '*';
  const match = x => all || x.broker === pick.slice(1);
  const { list, realized, warnings } = Calc.positions(data.transactions);
  $('#warnings').innerHTML = warnings.map(w => `<div>${esc(w)}</div>`).join('');
  const groups = Calc.bySymbol(list.filter(match));
  // 全部券商且同一檔分散在多家時，合併列下面列出各券商
  const expand = (g, keep, row) => {
    const parts = g.parts.filter(keep);
    if (parts.length <= 1) return row(g, brokerName(parts[0]?.broker ?? g.parts[0].broker), false);
    return row(g, '合計', false) + parts.map(p => row({ ...p, name: g.name }, brokerName(p.broker), true)).join('');
  };
  const sum = {};
  const holdRow = (p, broker, sub) => {
    const q = quotes[p.market + ':' + p.symbol], price = q ? q.price : null;
    const value = price === null ? null : price * p.shares, d = value === null ? null : netValue(p, price) - p.cost;
    const c = d === null ? '' : cls(d);
    return `<tr${sub ? ' class="sub"' : ''}><td>${sub ? '' : esc(p.symbol)}</td><td>${sub ? '' : esc(p.name || q?.name)}</td><td>${sub ? '' : MKT[p.market]}</td><td>${esc(broker)}</td>
      <td class="r">${fmt(p.shares, 4)}</td><td class="r">${fmt(p.cost / p.shares)}</td><td class="r">${fmt(p.cost)}</td>
      <td class="r">${fmt(price, 4)}</td><td class="r">${fmt(value)}</td>
      <td class="r ${c}">${signed(d)}</td><td class="r ${c}">${d === null || !p.cost ? '—' : pct(d / p.cost * 100)}</td></tr>`;
  };
  const held = groups.filter(g => g.shares > 0);
  held.forEach(p => {
    const q = quotes[p.key], s = sum[p.market] || (sum[p.market] = { cost: 0, value: 0, net: 0, missing: 0 });
    s.cost += p.cost; if (!q || q.price === null) s.missing++; else { s.value += q.price * p.shares; s.net += netValue(p, q.price); }
  });
  $('#holdings tbody').innerHTML = held.map(g => expand(g, p => p.shares > 0, holdRow)).join('')
    || '<tr><td colspan="11" class="hint">目前沒有持股</td></tr>';
  $('#totals').innerHTML = Object.entries(sum).map(([m, s]) => {
    const d = s.missing ? null : s.net - s.cost;
    return `<div class="card"><div class="label">${MKT[m]}（${m === 'TW' ? 'TWD' : 'USD'}）</div>
      <div>投入成本 ${fmt(s.cost)}</div><div>市值 ${s.missing ? '—（有股票缺報價）' : fmt(s.value)}</div>
      <div class="${d === null ? '' : cls(d)}">未實現 ${d === null ? '—' : signed(d) + '（' + pct(s.cost ? d / s.cost * 100 : 0) + '）'}</div></div>`;
  }).join('');
  renderRank(groups);
  const money = v => `<td class="r ${v === null ? '' : cls(v)}">${signed(v)}</td>`;
  const stockRow = (p, broker, sub) => {
    const u = unrealized(p);
    return `<tr${sub ? ' class="sub"' : ''}><td>${sub ? '' : esc(p.symbol)}</td><td>${sub ? '' : esc(p.name || quotes[p.market + ':' + p.symbol]?.name)}</td><td>${sub ? '' : MKT[p.market]}</td><td>${esc(broker)}</td>
      <td class="r">${fmt(p.shares, 4)}</td>${money(u)}${money(p.realized)}<td class="r">${fmt(p.dividend)}</td>${money(u === null ? null : u + p.realized + p.dividend)}</tr>`;
  };
  $('#stocks tbody').innerHTML = groups.map(g => expand(g, () => true, stockRow)).join('')
    || '<tr><td colspan="9" class="hint">尚無交易紀錄</td></tr>';
  $('#years tbody').innerHTML = Calc.byYear(realized.filter(match)).map(y => `<tr><td>${esc(y.year)}</td><td>${MKT[y.market]}</td>
    <td class="r ${cls(y.pnl)}">${signed(y.pnl)}</td><td class="r">${fmt(y.dividend)}</td>
    <td class="r ${cls(y.pnl + y.dividend)}">${signed(y.pnl + y.dividend)}</td></tr>`).join('')
    || '<tr><td colspan="5" class="hint">尚無已實現損益或股利</td></tr>';
}

function renderTx() {
  const rows = [...data.transactions].sort((a, b) => b.date.localeCompare(a.date));
  $('#txs tbody').innerHTML = rows.map(t => `<tr><td>${esc(t.date)}</td><td>${MKT[t.market]}</td><td>${esc(t.symbol)}</td><td>${esc(t.name)}</td><td>${esc(t.broker)}</td>
    <td class="${t.type === 'buy' ? 'up' : t.type === 'sell' ? 'down' : ''}">${TYPE[t.type] || ''}</td>
    <td class="r">${esc(t.shares)}</td><td class="r">${esc(t.price)}</td><td class="r">${esc(t.fee)}</td><td class="r">${esc(t.tax)}</td><td class="r">${esc(t.amount)}</td><td>${esc(t.note)}</td>
    <td><button data-edit="transactions" data-id="${esc(t.id)}">改</button> <button data-del="transactions" data-id="${esc(t.id)}">刪</button></td></tr>`).join('')
    || '<tr><td colspan="13" class="hint">尚無交易紀錄</td></tr>';
}

/* ---------- 表單 ---------- */
const formData = f => Object.fromEntries(new FormData(f).entries());
function fillForm(f, o) { for (const el of f.elements) if (el.name) el.value = o[el.name] ?? ''; }
function resetForm(f) {
  f.reset(); f.elements.id.value = '';
  const d = f.elements.date || f.elements.startDate; d.value = today();
  if (f.getAttribute('id') === 'txForm') syncType();
  else syncStartMode(f);
}
/* ---------- 開始日快速選擇 ---------- */
// 往前推 n 個月；月底不足時取該月最後一天
function monthsBefore(iso, n) {
  const [y, m, d] = iso.split('-').map(Number);
  const last = new Date(Date.UTC(y, m - n, 0)).getUTCDate();
  return new Date(Date.UTC(y, m - 1 - n, Math.min(d, last))).toISOString().slice(0, 10);
}
async function presetDate(o) {
  const market = o.market === 'IDX' ? (['TAIEX', 'TXF'].includes(o.symbol) ? 'TW' : 'US') : o.market;
  const body = o.preset === 'd5' ? { back: 5 } : { date: monthsBefore(today(), Number(o.preset.slice(1))) };
  if (!online()) {
    if (body.back) throw new Error('本機模式無法計算交易日，請自行選擇日期。');
    return body.date;
  }
  return (await api({ action: 'tradingDay', market, ...body })).date;
}
async function applyPreset(form) {
  const o = formData(form);
  if (!o.preset) return;
  msg('計算日期…');
  form.elements.startDate.value = await presetDate(o);
  msg('開始追蹤日：' + form.elements.startDate.value);
}
function bindPreset(form) {
  const f = form.elements;
  const run = () => guard(null, () => applyPreset(form));
  f.preset.onchange = () => {
    if (!f.preset.value) return;
    if (online()) { f.startMode.value = 'close'; f.startPrice.value = ''; syncStartMode(form); }
    run();
  };
  (f.market.tagName === 'SELECT' ? f.market : f.symbol).addEventListener('change', run);
  f.startDate.addEventListener('input', () => { f.preset.value = ''; });
}

function syncStartMode(form) {
  const f = form.elements, auto = f.startMode.value === 'close';
  f.startPrice.readOnly = auto;
  f.startPrice.placeholder = auto ? '自動帶入' : '';
}
const fetchClose = w => api({ action: 'close', market: w.market, symbol: w.symbol, date: w.startDate }).then(r => r.result);
// 存檔時尚未收盤的追蹤股票，之後更新報價時補上收盤價
async function fillPending() {
  const done = [];
  for (const w of data.watchlist.filter(x => x.startMode === 'close' && !x.startPrice)) {
    const r = await fetchClose(w);
    if (r.status === 'ok') done.push({ ...w, startPrice: String(r.close), priceDate: r.date });
  }
  if (done.length) await upsert('watchlist', done);
}
function syncType() {
  const t = $('#txForm').elements.type.value;
  document.querySelectorAll('#txForm [data-for]').forEach(el => el.hidden = !el.dataset.for.split(' ').includes(t));
}

function validateTx(t) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(t.date)) return '日期格式需為 YYYY-MM-DD';
  if (!MKT[t.market]) return '市場需為台股或美股';
  if (!/^[A-Z0-9.\-]{1,12}$/.test(t.symbol)) return '代號格式錯誤';
  if (t.market === 'TW' && t.symbol.length < 4) return `台股代號 ${t.symbol} 少於 4 碼，開頭的 0 可能被 Excel 去掉`;
  if (!TYPE[t.type]) return '類型需為買進、賣出、現金股利、股票股利或減資';
  for (const k of ['shares', 'price', 'fee', 'tax', 'amount'])
    if (t[k] !== '' && !(Number(t[k]) >= 0)) return '數字欄位需為 0 以上的數值';
  if ((t.type === 'buy' || t.type === 'sell') && !(Number(t.shares) > 0 && Number(t.price) > 0)) return '買賣需填股數與價格';
  if (t.type === 'stockdiv' && !(Number(t.shares) > 0)) return '股票股利需填配到的股數';
  if (t.type === 'capred' && !(Number(t.shares) > 0)) return '減資需填減少的股數';
  if (t.type === 'cashdiv' && !(Number(t.amount) > 0)) return '現金股利需填股利金額';
  return '';
}

// 追蹤清單與指數追蹤共用
async function saveTracked(form, o) {
  if (o.preset) o.startDate = await presetDate(o);
  delete o.preset;
  let note = '已儲存';
  if (o.startMode === 'close') {
    if (!online()) return msg('本機模式抓不到收盤價，請改用手動輸入。', true);
    msg('查詢收盤價…');
    const r = await fetchClose(o);
    if (r.status === 'none') return msg(`查不到 ${o.symbol} 在 ${o.startDate} 的收盤價，請確認代號與日期，或改用手動輸入。`, true);
    o.startPrice = r.status === 'ok' ? String(r.close) : '';
    o.priceDate = r.status === 'ok' ? r.date : '';
    note = r.status !== 'ok' ? '已儲存，尚未收盤；收盤後按「重新整理報價」會補上起始價。'
      : r.date !== o.startDate ? `已儲存。${o.startDate} 沒有交易資料，使用 ${r.date} 的收盤價 ${r.close}。` : `已儲存，收盤價 ${r.close}`;
  } else {
    if (!(Number(o.startPrice) > 0)) return msg('起始價需大於 0', true);
    o.priceDate = '';
  }
  await upsert('watchlist', [o]); resetForm(form); render(); await refresh(); msg(note);
}

/* ---------- CSV ---------- */
const HEAD = ['日期', '市場', '代號', '名稱', '類型', '股數', '價格', '手續費', '交易稅', '股利金額', '備註', '券商'];
const KEYS = ['date', 'market', 'symbol', 'name', 'type', 'shares', 'price', 'fee', 'tax', 'amount', 'note', 'broker'];
function parseCSV(text) {
  const rows = []; let row = [], cell = '', q = false;
  text = text.replace(/^\ufeff/, '');
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (q) { if (c === '"') { if (text[i + 1] === '"') { cell += '"'; i++; } else q = false; } else cell += c; }
    else if (c === '"') q = true;
    else if (c === ',') { row.push(cell); cell = ''; }
    else if (c === '\n' || c === '\r') { if (c === '\r' && text[i + 1] === '\n') i++; row.push(cell); rows.push(row); row = []; cell = ''; }
    else cell += c;
  }
  if (cell !== '' || row.length) { row.push(cell); rows.push(row); }
  return rows.filter(r => r.some(x => x.trim() !== ''));
}
const signature = t => KEYS.filter(k => k !== 'name' && k !== 'note').map(k => {
  const v = t[k] ?? '';
  return ['shares', 'price', 'fee', 'tax', 'amount'].includes(k) ? Calc.n(v) : v;
}).join('|');
function csvToTx(text) {
  const rows = parseCSV(text), head = (rows.shift() || []).map(s => s.trim());
  const idx = HEAD.map(h => head.indexOf(h));
  if ([0, 1, 2, 4].some(i => idx[i] < 0)) throw new Error('CSV 缺少必要欄位：日期、市場、代號、類型');
  const items = [], errors = [];
  rows.forEach((r, n) => {
    const t = {};
    KEYS.forEach((k, i) => t[k] = idx[i] < 0 ? '' : (r[idx[i]] || '').trim());
    t.date = t.date.replace(/^(\d{4})[\/.](\d{1,2})[\/.](\d{1,2})$/, (_, y, m, d) => `${y}-${m.padStart(2, '0')}-${d.padStart(2, '0')}`);
    t.market = { '台股': 'TW', '美股': 'US', TW: 'TW', US: 'US' }[t.market.toUpperCase()] || t.market;
    t.type = Object.keys(TYPE).find(k => TYPE[k] === t.type) || t.type;
    t.symbol = normSymbol(t.symbol);
    ['shares', 'price', 'fee', 'tax', 'amount'].forEach(k => t[k] = t[k].replace(/,/g, ''));
    const err = validateTx(t);
    if (err) errors.push(`第 ${n + 2} 列：${err}`); else items.push({ id: uid() + n, ...t });
  });
  // 已存在的相同紀錄不重複匯入
  const have = {};
  data.transactions.forEach(t => have[signature(t)] = (have[signature(t)] || 0) + 1);
  const fresh = items.filter(t => { const s = signature(t); if (have[s] > 0) { have[s]--; return false; } return true; });
  return { fresh, skipped: items.length - fresh.length, errors };
}
function download(name, text) {
  const a = document.createElement('a');
  a.href = URL.createObjectURL(new Blob(['\ufeff' + text], { type: 'text/csv;charset=utf-8' }));
  a.download = name; a.click(); setTimeout(() => URL.revokeObjectURL(a.href), 1000);
}
const csvCell = v => {
  let s = String(v ?? '');
  if (/^[=+\-@]/.test(s)) s = "'" + s;
  return /[",\r\n]/.test(s) ? '"' + s.replace(/"/g, '""') + '"' : s;
};

/* ---------- 事件 ---------- */
function init() {
  document.querySelectorAll('nav button').forEach(b => b.onclick = () => {
    document.querySelectorAll('nav button').forEach(x => x.classList.toggle('on', x === b));
    document.querySelectorAll('section').forEach(s => s.hidden = s.id !== b.dataset.tab);
  });
  const wf = $('#watchForm'), tf = $('#txForm'), xf = $('#idxForm');
  resetForm(wf); resetForm(tf); resetForm(xf);
  xf.elements.startMode.onchange = () => { xf.elements.startPrice.value = ''; syncStartMode(xf); };
  xf.onsubmit = e => { e.preventDefault(); guard(e.submitter, async () => {
    const o = formData(xf); o.id = o.id || uid(); o.name = IDX[o.symbol];
    await saveTracked(xf, o);
  }); };
  bindPreset(wf); bindPreset(xf);
  const idxSort = $('#idxSort');
  idxSort.value = LS.get('stk.idxSort', 'date') === 'symbol' ? 'symbol' : 'date';
  idxSort.onchange = () => { LS.set('stk.idxSort', idxSort.value); renderIdx(); };
  $('#brokerFilter').onchange = renderHoldings;
  for (const [id, key] of [['#rankSize', 'stk.rankSize'], ['#rankBasis', 'stk.rankBasis']]) {
    const el = $(id), saved = LS.get(key, null);
    if ([...el.options].some(o => o.value === saved)) el.value = saved;
    el.onchange = () => { LS.set(key, el.value); renderHoldings(); };
  }
  const sort = $('#watchSort');
  sort.value = LS.get('stk.sort', 'date') === 'symbol' ? 'symbol' : 'date';
  sort.onchange = () => { LS.set('stk.sort', sort.value); renderWatch(); };
  tf.elements.type.onchange = syncType;
  wf.elements.startMode.onchange = () => { wf.elements.startPrice.value = ''; syncStartMode(wf); };

  $('#lookup').onclick = e => guard(e.target, async () => {
    if (!online()) return msg('本機模式沒有即時報價，請手動輸入。', true);
    const m = wf.elements.market.value, s = normSymbol(wf.elements.symbol.value);
    if (!s) return msg('請先輸入代號', true);
    msg('查價中…');
    const q = (await api({ action: 'quotes', list: [{ market: m, symbol: s }] })).quotes[m + ':' + s];
    if (!q) return msg('查不到 ' + s + '，請確認代號與市場。', true);
    wf.elements.name.value = q.name;
    wf.elements.current.value = q.price;
    if (wf.elements.startMode.value === 'manual' && wf.elements.startDate.value === today() && !wf.elements.startPrice.value) wf.elements.startPrice.value = q.price;
    msg(`${s} ${q.name}：${q.price}（${q.kind} ${q.time}）`);
  });

  wf.onsubmit = e => { e.preventDefault(); guard(e.submitter, async () => {
    const o = formData(wf); delete o.current;
    o.symbol = normSymbol(o.symbol); o.id = o.id || uid();
    if (!/^[A-Z0-9.\-]{1,12}$/.test(o.symbol)) return msg('代號格式錯誤', true);
    await saveTracked(wf, o);
  }); };

  tf.onsubmit = e => { e.preventDefault(); guard(e.submitter, async () => {
    const o = formData(tf); o.symbol = normSymbol(o.symbol); o.id = o.id || uid();
    document.querySelectorAll('#txForm [data-for][hidden] input').forEach(i => o[i.name] = '');
    const err = validateTx(o); if (err) return msg(err, true);
    o.broker = o.broker.trim();
    await upsert('transactions', [o]);
    const lost = o.broker && data.transactions.find(t => t.id === o.id)?.broker !== o.broker;
    resetForm(tf); render(); await refresh();
    msg(lost ? '券商欄位沒有存進試算表：請更新 Apps Script 並部署新版本，再修改這筆資料。' : '已儲存', !!lost);
  }); };

  $('#estimate').onclick = () => {
    const f = tf.elements, gross = Number(f.shares.value) * Number(f.price.value);
    if (f.market.value !== 'TW' || !gross) return msg('估算只適用台股，且需先填股數與價格。', true);
    f.fee.value = Math.max(20, Math.floor(gross * 0.001425));
    const s = normSymbol(f.symbol.value);
    if (f.type.value !== 'sell') f.tax.value = '';
    else if (/^00\d+B$/.test(s)) f.tax.value = '';
    else f.tax.value = Math.floor(gross * (s.startsWith('00') ? 0.001 : 0.003));
    msg('已估算（未計券商折扣、當沖減稅，債券 ETF 稅額請自行填寫），請依對帳單修改。');
  };

  document.addEventListener('click', e => {
    const b = e.target.closest('button[data-edit],button[data-del]');
    if (!b) return;
    const table = b.dataset.edit || b.dataset.del, item = data[table].find(x => x.id === b.dataset.id);
    if (!item) return;
    if (b.dataset.edit) {
      const f = table !== 'watchlist' ? tf : item.market === 'IDX' ? xf : wf;
      resetForm(f); fillForm(f, item); if (f === tf) syncType(); else { f.elements.startMode.value = item.startMode || 'manual'; syncStartMode(f); }
      f.scrollIntoView({ behavior: 'smooth' });
    } else if (confirm(`刪除 ${item.symbol} ${item.date || item.startDate} 這筆資料？`)) {
      guard(b, async () => { await remove(table, item.id); render(); });
    }
  });
  document.querySelectorAll('[data-reset]').forEach(b => b.onclick = () => resetForm(b.form));

  $('#refresh').onclick = e => guard(e.target, refresh);
  let timer;
  const auto = $('#auto');
  auto.checked = LS.get('stk.auto', false);
  const setTimer = () => { clearInterval(timer); if (auto.checked) timer = setInterval(() => document.hidden || refresh(), 60000); };
  auto.onchange = () => { LS.set('stk.auto', auto.checked); setTimer(); };
  setTimer();

  $('#csvFile').onchange = e => guard(null, async () => {
    const file = e.target.files[0]; if (!file) return;
    const buf = await file.arrayBuffer();
    let text;
    try { text = new TextDecoder('utf-8', { fatal: true }).decode(buf); }
    catch { text = new TextDecoder('big5').decode(buf); }
    e.target.value = '';
    const { fresh, skipped, errors } = csvToTx(text);
    if (errors.length) return msg('未匯入。' + errors.slice(0, 5).join('；'), true);
    if (!fresh.length) return msg(`沒有新資料（${skipped} 筆已存在）`);
    if (!confirm(`匯入 ${fresh.length} 筆？` + (skipped ? `另有 ${skipped} 筆已存在，會略過。` : ''))) return;
    await upsert('transactions', fresh); msg(`已匯入 ${fresh.length} 筆`); render(); await refresh();
  });
  $('#export').onclick = () => download(`交易紀錄_${today()}.csv`, [HEAD, ...data.transactions.map(t =>
    KEYS.map(k => k === 'market' ? MKT[t[k]] : k === 'type' ? TYPE[t[k]] : t[k]))].map(r => r.map(csvCell).join(',')).join('\r\n'));

  const cf = $('#cfgForm');
  cf.elements.url.value = cfg.url; cf.elements.token.value = cfg.token;
  cf.onsubmit = e => { e.preventDefault(); guard(e.submitter, async () => {
    const next = formData(cf); next.url = next.url.trim();
    if (next.url && !/^https:\/\/script\.google\.com\/.+\/exec$/.test(next.url)) return msg('網址需為 script.google.com 開頭、/exec 結尾', true);
    const local = LS.get('stk.data', { transactions: [], watchlist: [] });
    const prev = cfg; cfg = next;
    if (online()) {
      try {
        const remote = (await api({ action: 'load' })).data;
        data = remote;
        const count = local.transactions.length + local.watchlist.length;
        if (count && !remote.transactions.length && !remote.watchlist.length && confirm(`把這個瀏覽器裡的 ${count} 筆資料上傳到試算表？`)) {
          await upsert('transactions', local.transactions);
          await upsert('watchlist', local.watchlist);
        }
      } catch (err) { cfg = prev; throw err; }
    }
    LS.set('stk.cfg', cfg);
    quotes = {}; market = [];
    await load(); render(); await refresh();
    if (online()) msg('已連線');
  }); };

  load().then(() => { render(); refresh(); });
}
init();
