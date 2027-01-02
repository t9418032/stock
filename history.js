/* 交易歷程：橫向時間軸，依日期列出買賣、當日損益與累積已實現損益 */
(() => {
  const COL = 176, H = 220, PAD = 16;
  const typeName = { buy: '買', sell: '賣', cashdiv: '現金股利', stockdiv: '配股', capred: '減資' };
  const picked = new Set();   // 已選股票，值為「市場:代號」
  let mode = 'all', days = [], lastView = '', lastData = '';
  // 縮放比例 1 = 100%；欄寬與顯示方式跟著比例改變
  let zoom = 1, w = COL;
  const FULL = 0.7, MINI = 0.32;
  // 最小可縮到整段期間剛好放進畫面
  const minZoom = () => days.length && box().clientWidth ? Math.min(0.25, box().clientWidth / (days.length * COL)) : 0.25;

  function applyZoom() {
    w = COL * zoom;
    const cols = $('#histCols');
    cols.style.setProperty('--w', w + 'px');
    cols.className = zoom >= FULL ? 'full' : zoom >= MINI ? 'mini' : 'bars';
    $('#histSvg').setAttribute('width', days.length * w);
    $('#histZoom').textContent = (zoom < 0.1 ? fmt(zoom * 100, 1) : Math.round(zoom * 100)) + '%';
  }
  // anchor：縮放時固定不動的畫面位置（距捲動區左緣的像素）
  function setZoom(next, anchor) {
    const el = box();
    next = Math.max(minZoom(), Math.min(1, next));
    if (next === zoom) return;
    const at = anchor ?? el.clientWidth / 2, index = (el.scrollLeft + at) / w;
    zoom = next;
    applyZoom();
    el.scrollLeft = index * w - at;
    drawChart(true);
  }
  const box = () => $('#histScroll');
  const keyOf = t => t.market + ':' + t.symbol;
  const short = v => Math.abs(v) >= 10000 ? fmt(v / 10000, 1) + '萬' : fmt(v, 0);
  const money = v => signed(Math.round(v), 0);

  function stockList(market) {
    const map = new Map();
    for (const t of data.transactions) if (t.market === market) {
      const k = keyOf(t);
      if (!map.has(k) || t.name) map.set(k, { key: k, symbol: t.symbol, name: t.name || map.get(k)?.name || '' });
    }
    return [...map.values()].sort((a, b) => a.symbol.localeCompare(b.symbol));
  }
  function currentMarket() {
    const used = [...new Set(data.transactions.map(t => t.market))];
    const sel = $('#histMarket');
    $('#histMarketWrap').hidden = used.length < 2;
    if (used.length && !used.includes(sel.value)) sel.value = used.includes('TW') ? 'TW' : used[0];
    return sel.value;
  }
  function renderPicker(market) {
    $('#histPicker').hidden = mode !== 'pick';
    if (mode !== 'pick') return;
    const list = stockList(market), word = $('#histSearch').value.trim().toLowerCase();
    const label = s => `${s.symbol} ${s.name}`;
    $('#histChips').innerHTML = list.filter(s => picked.has(s.key))
      .map(s => `<button type="button" class="chip" data-drop="${esc(s.key)}">${esc(label(s))} ✕</button>`).join('')
      || '<span class="hint">尚未選股票，請在下方勾選（可複選）</span>';
    $('#histOptions').innerHTML = list.filter(s => !word || label(s).toLowerCase().includes(word))
      .map(s => `<label><input type="checkbox" value="${esc(s.key)}"${picked.has(s.key) ? ' checked' : ''}> ${esc(label(s))}</label>`).join('');
  }

  function build(market) {
    const use = t => t.market === market && (mode === 'all' || picked.has(keyOf(t)));
    const { realized } = Calc.positions(data.transactions);
    const gain = new Map(realized.map(r => [r.tx, r.pnl + r.dividend]));
    const names = new Map(stockList(market).map(s => [s.key, s.name]));
    const byDate = new Map();
    data.transactions.filter(use).forEach(t => {
      if (!byDate.has(t.date)) byDate.set(t.date, []);
      byDate.get(t.date).push({ t, name: names.get(keyOf(t)) || t.symbol, gain: gain.has(t) ? gain.get(t) : null });
    });
    let total = 0;
    return [...byDate.keys()].sort().map(date => {
      const items = byDate.get(date), day = items.reduce((s, x) => s + (x.gain || 0), 0);
      total += day;
      return { date, items, day, total, closed: items.some(x => x.gain !== null) };
    });
  }

  // 柱狀模式的高度用平方根，避免一筆大額讓其他天看不見
  function column(d, i, all, max) {
    const rows = d.items.map(({ t, name, gain }) => {
      const qty = t.type === 'cashdiv' ? '' : fmt(Calc.n(t.shares), 4) + ' 股';
      const px = t.type === 'buy' || t.type === 'sell' ? ' @ ' + fmt(Calc.n(t.price), 4) : '';
      return `<li><span class="tag ${t.type}">${typeName[t.type] || ''}</span> ${esc(name)}<div class="hint">${qty}${px}</div>${gain === null ? '' : `<div class="${cls(gain)}">${money(gain)}</div>`}</li>`;
    }).join('');
    const newYear = !i || all[i - 1].date.slice(0, 4) !== d.date.slice(0, 4);
    const size = max ? Math.sqrt(Math.abs(d.day) / max) * 48 : 0;
    const tip = `${d.date}　${d.items.length} 筆　當日 ${d.closed ? money(d.day) : '—'}　累積 ${money(d.total)}`;
    return `<div class="histDay${newYear ? ' newYear' : ''}">
      <div class="full-only"><div class="histDate">${esc(d.date)}</div><ul>${rows}</ul>
        <div class="histSum"><div>當日 <span class="${cls(d.day)}">${d.closed ? money(d.day) : '—'}</span></div><div>累積 <b class="${cls(d.total)}">${money(d.total)}</b></div></div></div>
      <div class="mini-only" title="${tip}"><div class="hint">${d.date.slice(0, 4)}</div><b>${d.date.slice(5)}</b><div class="hint">${d.items.length} 筆</div>
        <div class="${cls(d.day)}">${d.closed ? short(d.day) : '—'}</div><div class="hint">累積</div><b class="${cls(d.total)}">${short(d.total)}</b></div>
      <div class="bars-only" title="${tip}"><i class="${d.day >= 0 ? 'gain' : 'loss'}" style="height:${size.toFixed(1)}px"></i>${newYear ? `<span>${d.date.slice(0, 4)}</span>` : ''}</div></div>`;
  }

  // 縱軸依目前畫面看得到的範圍縮放，早期金額小的年份也看得清楚
  function drawChart(force) {
    const el = box();
    if (!days.length || !el.clientWidth) return;
    const first = Math.max(0, Math.floor(el.scrollLeft / w) - 1);
    const last = Math.min(days.length - 1, Math.ceil((el.scrollLeft + el.clientWidth) / w));
    const view = first + ':' + last;
    if (!force && view === lastView) return;
    lastView = view;
    const seen = days.slice(first, last + 1).map(d => d.total);
    let lo = Math.min(...seen), hi = Math.max(...seen);
    const gap = (hi - lo) * 0.1 || Math.abs(hi) * 0.1 || 1000;
    lo -= gap; hi += gap;
    const y = v => PAD + (hi - v) / (hi - lo) * (H - PAD * 2), x = i => i * w + w / 2;
    const from = Math.max(0, first - 1), to = Math.min(days.length - 1, last + 1);
    const part = days.slice(from, to + 1);
    const line = part.map((d, i) => `${x(from + i)},${y(d.total).toFixed(1)}`).join(' ');
    const zero = lo < 0 && hi > 0 ? `<line x1="0" x2="${days.length * w}" y1="${y(0)}" y2="${y(0)}" class="zero"/>` : '';
    $('#histSvg').innerHTML = zero + `<polyline points="${line}"/>` + (w < 20 ? [] : part).map((d, i) =>
      `<circle cx="${x(from + i)}" cy="${y(d.total).toFixed(1)}" r="4" class="${cls(d.total)}"><title>${d.date} 累積 ${money(d.total)}</title></circle>`).join('');
    $('#histAxis').innerHTML = [0, 1, 2, 3, 4].map(i => {
      const v = hi - (hi - lo) * i / 4;
      return `<span style="top:${y(v)}px">${short(v)}</span>`;
    }).join('');
  }

  function summary() {
    const items = days.flatMap(d => d.items);
    const sells = items.filter(x => x.t.type === 'sell' && x.gain !== null);
    const win = sells.filter(x => x.gain > 0).length, total = days.length ? days[days.length - 1].total : 0;
    const card = (label, value, c = '') => `<div class="card"><div class="label">${label}</div><div class="big ${c}">${value}</div></div>`;
    $('#histSummary').innerHTML = !days.length ? '' :
      card('累積已實現損益', money(total), cls(total)) +
      card('交易筆數', fmt(items.length, 0)) +
      card('賣出賺錢比例', sells.length ? `${fmt(win / sells.length * 100, 1)}%（${win} / ${sells.length}）` : '—') +
      card('期間', `<span class="period">${days[0].date} ～ ${days[days.length - 1].date}</span>`);
  }

  // keep=true 時保留目前捲動位置，否則捲到最新
  window.renderHistory = (keep = false) => {
    const el = box();
    // 只是報價更新時不重畫，避免打斷正在看的位置
    const sig = JSON.stringify(data.transactions);
    if (keep && sig === lastData) return;
    lastData = sig;
    const pos = el.scrollLeft, market = currentMarket();
    renderPicker(market);
    days = build(market);
    summary();
    $('#histEmpty').hidden = !!days.length;
    $('#histEmpty').textContent = mode === 'pick' && !picked.size ? '請先選股票' : '尚無交易紀錄';
    $('#histView').hidden = !days.length;
    $('#histYear').innerHTML = '<option value="">跳到年份</option>' + [...new Set(days.map(d => d.date.slice(0, 4)))].map(y => `<option>${y}</option>`).join('');
    const max = Math.max(0, ...days.map(d => Math.abs(d.day)));
    $('#histCols').innerHTML = days.map((d, i) => column(d, i, days, max)).join('');
    $('#histSvg').setAttribute('height', H);
    applyZoom();
    el.scrollLeft = keep ? pos : el.scrollWidth;
    drawChart(true);
  };

  document.addEventListener('DOMContentLoaded', () => {
    document.querySelectorAll('input[name="histMode"]').forEach(r => r.onchange = () => { mode = r.value; renderHistory(); });
    $('#histMarket').onchange = () => { picked.clear(); renderHistory(); };
    $('#histSearch').oninput = () => renderPicker(currentMarket());
    $('#histOptions').onchange = e => { e.target.checked ? picked.add(e.target.value) : picked.delete(e.target.value); renderHistory(); };
    $('#histChips').onclick = e => { const k = e.target.dataset.drop; if (k) { picked.delete(k); renderHistory(); } };
    $('#histClear').onclick = () => { picked.clear(); renderHistory(); };
    $('#histFirst').onclick = () => box().scrollTo({ left: 0 });
    $('#histLast').onclick = () => box().scrollTo({ left: box().scrollWidth });
    $('#histYear').onchange = e => {
      const i = days.findIndex(d => d.date.startsWith(e.target.value));
      if (e.target.value && i >= 0) box().scrollTo({ left: i * w });
      e.target.value = '';
    };
    box().addEventListener('scroll', () => requestAnimationFrame(() => drawChart(false)));
    // 在曲線上滾動滑鼠滾輪可左右移動
    $('#histSvg').addEventListener('wheel', e => {
      if (e.ctrlKey || Math.abs(e.deltaY) <= Math.abs(e.deltaX)) return;
      const el = box(), before = el.scrollLeft;
      el.scrollLeft += e.deltaY;
      if (el.scrollLeft !== before) e.preventDefault();
    }, { passive: false });
    // Ctrl + 滾輪縮放（只在歷程區域內，其他地方仍是瀏覽器縮放）
    $('.histFrame').addEventListener('wheel', e => {
      if (!e.ctrlKey) return;
      e.preventDefault();
      const delta = Math.max(-100, Math.min(100, e.deltaY));
      setZoom(zoom * Math.exp(-delta * 0.002), Math.max(0, e.clientX - box().getBoundingClientRect().left));
    }, { passive: false });
    $('#histOut').onclick = () => setZoom(zoom / 1.4);
    $('#histIn').onclick = () => setZoom(zoom * 1.4);
    $('#histZoom').onclick = () => setZoom(1);
    // 分頁隱藏時量不到寬度，切換到本頁時才捲到最新
    document.querySelector('nav button[data-tab="tabHist"]').addEventListener('click', () => renderHistory());
    window.addEventListener('resize', () => drawChart(true));
  });
})();
