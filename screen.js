/* 選股分頁：策略 C 高殖利率價值 + 模擬紀錄。篩選與模擬在 Apps Script 執行，這裡只顯示 */
(() => {
  const CAPITAL = 100000 * 10;
  const NAMES = { C: 'C 高殖利率價值', CM: 'C＋大盤濾網' };
  const STATUS = { pendingBuy: '待買進', open: '持有', pendingSell: '待賣出', closed: '已賣出' };
  let state = null, sortKey = 'avgVolume', sortDir = -1, busy = false;

  // 和後端 pnlOf 相同
  function pnl(x) {
    const shares = Number(x.shares);
    if (x.status === 'pendingBuy' || !shares || !Number(x.buyPrice)) return null;
    const cost = Number(x.buyPrice) * Number(x.buyShares || shares) + Number(x.buyFee);
    if (x.status === 'closed') return Number(x.sellPrice) * shares - Number(x.sellCost) + Number(x.dividends) - cost;
    const value = Number(x.lastPrice) * shares;
    return value - Math.max(Math.floor(value * 0.000399), shares >= 1000 ? 20 : 1) - Math.floor(value * 0.003) + Number(x.dividends) - cost;
  }
  const money = v => v === null ? '—' : signed(v, 0);

  async function call(body, waiting) {
    if (!online()) { $('#scrInfo').textContent = '選股需要連接 Google 試算表後端，請先到「設定」分頁。'; return; }
    if (busy) return;
    busy = true; $('#scrInfo').textContent = waiting;
    document.querySelectorAll('#tabScreen button').forEach(b => b.disabled = true);
    try { state = (await api(body)).screen; draw(); }
    catch (e) {
      $('#scrInfo').textContent = e.message === '未知的動作'
        ? '後端還是舊版：請把新的 Code.gs 貼到 Apps Script，並部署新版本。' : '失敗：' + e.message;
    } finally {
      busy = false;
      document.querySelectorAll('#tabScreen button').forEach(b => b.disabled = false);
    }
  }

  function drawList() {
    const list = [...(state.latest?.list || [])].sort((a, b) =>
      (sortKey === 'symbol' ? a.symbol.localeCompare(b.symbol) : a[sortKey] - b[sortKey]) * sortDir);
    const watched = new Set(data.watchlist.filter(w => w.market === 'TW').map(w => w.symbol));
    $('#scrList tbody').innerHTML = list.map(s => `<tr><td>${esc(s.symbol)}</td><td>${esc(s.name)}</td><td>${esc(s.market)}</td>
      <td class="r">${fmt(s.close)}</td><td class="r">${fmt(s.yld)}%</td><td class="r">${fmt(s.pe)}</td><td class="r">${fmt(s.pb)}</td><td class="r">${fmt(s.avgVolume, 0)}</td>
      <td>${watched.has(s.symbol) ? '<span class="hint">已追蹤</span>' : `<button type="button" data-watch="${esc(s.symbol)}">加入追蹤</button>`}</td></tr>`).join('')
      || '<tr><td colspan="9" class="hint">沒有資料</td></tr>';
  }

  function draw() {
    const { params, latest, positions, log } = state;
    const f = $('#scrForm');
    for (const k in params) if (f.elements[k]) f.elements[k].value = params[k];
    if (!latest) {
      $('#scrInfo').textContent = '還沒有資料。按「立即更新」抓今天的資料（約需一兩分鐘）。';
    } else {
      const t = latest.taiex;
      $('#scrInfo').textContent = `資料日 ${latest.date}（${latest.ranAt} 執行）　符合 ${latest.total} 檔` +
        (latest.total > latest.list.length ? `，顯示成交量前 ${latest.list.length} 檔` : '') +
        (t ? `　加權指數 ${fmt(t.close)}，${t.above ? '在' : '低於'} 60 日均線 ${fmt(t.ma60)}${t.above ? ' 之上' : ''}` : '');
    }
    $('#scrWarn').innerHTML = (latest?.warnings || []).map(w => `<div>${esc(w)}</div>`).join('');
    drawList();

    $('#scrCards').innerHTML = Object.keys(NAMES).map(id => {
      const mine = positions.filter(x => x.strategy === id);
      const total = mine.reduce((s, x) => s + (pnl(x) || 0), 0);
      const closed = mine.filter(x => x.status === 'closed' && Number(x.sellPrice));
      const rows = log.filter(r => r.strategy === id).sort((a, b) => a.date.localeCompare(b.date));
      const first = rows.find(r => Number(r.taiex)), last = [...rows].reverse().find(r => Number(r.taiex));
      const index = first && last ? (last.taiex / first.taiex - 1) * 100 : null;
      return `<div class="card"><div class="label">${NAMES[id]}</div>
        <div class="big ${cls(total)}">${signed(total, 0)}</div>
        <div class="${cls(total)}">${pct(total / CAPITAL * 100)}（本金 100 萬）</div>
        <div class="hint">加權指數同期 ${pct(index)}${rows.length ? '，自 ' + esc(rows[0].date) : ''}</div>
        <div class="hint">持有 ${mine.filter(x => x.status === 'open' || x.status === 'pendingSell').length} 檔，待買 ${mine.filter(x => x.status === 'pendingBuy').length} 檔</div>
        <div class="hint">已賣出 ${closed.length} 筆，賺錢 ${closed.filter(x => pnl(x) > 0).length} 筆</div></div>`;
    }).join('');

    const rows = [...positions].sort((a, b) => (a.status === 'closed') - (b.status === 'closed') || a.strategy.localeCompare(b.strategy) || b.signalDate.localeCompare(a.signalDate));
    $('#scrPos tbody').innerHTML = rows.map(x => {
      const v = pnl(x);
      return `<tr><td>${NAMES[x.strategy] || esc(x.strategy)}</td><td>${esc(x.symbol)} ${esc(x.name)}</td>
        <td>${STATUS[x.status] || ''}${x.sellReason ? `<small class="hint"> ${esc(x.sellReason)}</small>` : ''}</td>
        <td>${esc(x.buyDate || '訊號 ' + x.signalDate)}</td><td class="r">${x.buyPrice ? fmt(Number(x.buyPrice)) : '—'}</td><td class="r">${x.shares ? fmt(Number(x.shares), 0) : '—'}</td>
        <td>${esc(x.sellDate)}</td><td class="r">${fmt(Number(x.status === 'closed' ? x.sellPrice : x.lastPrice))}</td>
        <td class="r">${x.dividends ? fmt(Number(x.dividends), 0) : '—'}</td><td class="r ${v === null ? '' : cls(v)}">${money(v)}</td></tr>`;
    }).join('') || '<tr><td colspan="10" class="hint">尚無模擬紀錄</td></tr>';
  }

  document.querySelector('[data-tab="tabScreen"]').addEventListener('click', () => {
    call({ action: 'screen' }, '讀取中…');
  });
  $('#scrRun').onclick = () => call({ action: 'screenRun' }, '抓取全市場資料中，約需一兩分鐘…');
  $('#scrForm').onsubmit = e => {
    e.preventDefault();
    const params = Object.fromEntries(new FormData(e.target).entries());
    call({ action: 'screenParams', params }, '儲存中…').then(() => {
      if (state) $('#scrInfo').textContent += '　條件已儲存，按「立即更新」套用到清單。';
    });
  };
  $('#scrReset').onclick = () => {
    if (confirm('清除全部模擬紀錄（兩個版本的部位與損益）？清除後無法復原。條件設定和你的交易紀錄不受影響。'))
      call({ action: 'screenReset' }, '清除中…');
  };
  $('#scrList thead').onclick = e => {
    const th = e.target.closest('th[data-sort]');
    if (!th || !state) return;
    sortDir = sortKey === th.dataset.sort ? -sortDir : th.dataset.sort === 'symbol' ? 1 : -1;
    sortKey = th.dataset.sort; drawList();
  };
  $('#scrList tbody').onclick = e => {
    const b = e.target.closest('button[data-watch]');
    if (!b) return;
    const s = state.latest.list.find(x => x.symbol === b.dataset.watch);
    guard(b, async () => {
      await upsert('watchlist', [{ id: uid(), market: 'TW', symbol: s.symbol, name: s.name, startDate: state.latest.date,
        startPrice: String(s.close), note: '選股 C', startMode: 'manual', priceDate: '' }]);
      render(); drawList(); refresh();
    });
  };
})();
