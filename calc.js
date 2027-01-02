/* 成本與損益計算（當日沖銷優先，其餘先進先出，和券商對帳單一致） */
const Calc = (() => {
  const n = v => { const x = Number(String(v ?? '').replace(/,/g, '')); return isFinite(x) ? x : 0; };
  const order = { capred: -1, buy: 0, stockdiv: 1, cashdiv: 2, sell: 3 };
  // 台股預估賣出費用：手續費折扣後約 0.0399%（整股最低 20 元、零股最低 1 元），交易稅股票 0.3%、ETF 0.1%、債券 ETF 免稅
  const FEE_RATE = 0.000399;
  function sellCost(market, symbol, shares, price) {
    if (market !== 'TW' || !(shares > 0)) return 0;
    const value = shares * price;
    const fee = Math.max(Math.floor(value * FEE_RATE), shares >= 1000 ? 20 : 1);
    const rate = /^00\d+B$/i.test(symbol) ? 0 : /^00/.test(symbol) ? 0.001 : 0.003;
    return fee + Math.floor(value * rate);
  }
  // 從批次中扣掉 q 股（先進的先扣），回傳扣掉的成本
  function take(lots, q) {
    let left = q, cost = 0;
    while (left > 1e-9 && lots.length) {
      const lot = lots[0], used = Math.min(lot.q, left), part = lot.cost * used / lot.q;
      cost += part; left -= used; lot.q -= used; lot.cost -= part;
      if (lot.q < 1e-9) lots.shift();
    }
    return { cost, left };
  }
  function positions(txs) {
    const map = {}, realized = [], warnings = [];
    const sorted = txs.map((t, i) => [t, i]).sort((a, b) =>
      a[0].date.localeCompare(b[0].date) || order[a[0].type] - order[b[0].type] || a[1] - b[1]).map(x => x[0]);
    for (const t of sorted) {
      // 成本依「券商＋股票」分開計算，和各券商對帳單一致
      const broker = String(t.broker || '').trim();
      const key = t.market + ':' + t.symbol + ':' + broker;
      const p = map[key] || (map[key] = { key, market: t.market, symbol: t.symbol, broker, name: '', shares: 0, cost: 0, realized: 0, dividend: 0, lots: [], today: [], date: '' });
      // 換日後，前一天買進的股數併入庫存
      if (p.date !== t.date) { p.lots.push(...p.today); p.today = []; p.date = t.date; }
      if (t.name) p.name = t.name;
      const q = n(t.shares), px = n(t.price), fee = n(t.fee), tax = n(t.tax);
      if (t.type === 'buy') { p.shares += q; p.cost += q * px + fee + tax; if (q > 0) p.today.push({ q, cost: q * px + fee + tax }); }
      else if (t.type === 'stockdiv') { p.shares += q; if (q > 0) p.lots.push({ q, cost: 0 }); }
      // 現金減資：股數減少、總成本不變（和券商帳面一致，退還股款不計入損益）
      else if (t.type === 'capred') {
        if (q >= p.shares - 1e-9) warnings.push(`${t.date} ${broker || '未指定券商'} ${t.symbol} 減資減少 ${q} 股，但當時持股只有 ${p.shares} 股，這筆未計入。`);
        else {
          const keep = (p.shares - q) / p.shares;
          p.lots.concat(p.today).forEach(lot => lot.q *= keep);
          p.shares -= q;
        }
      }
      else if (t.type === 'cashdiv') {
        const v = n(t.amount) - fee - tax;
        p.dividend += v; realized.push({ date: t.date, market: t.market, broker, pnl: 0, dividend: v, tx: t });
      } else if (t.type === 'sell') {
        if (q > p.shares + 1e-9) {
          warnings.push(`${t.date} ${broker || '未指定券商'} ${t.symbol} 賣出 ${q} 股超過當時持股 ${p.shares} 股，這筆未計入。`);
          continue;
        }
        const sameDay = take(p.today, q);
        const part = sameDay.cost + take(p.lots, sameDay.left).cost;
        const pnl = q * px - fee - tax - part;
        p.shares -= q; p.cost -= part; p.realized += pnl;
        if (p.shares < 1e-9) { p.shares = 0; p.cost = 0; }
        realized.push({ date: t.date, market: t.market, broker, pnl, dividend: 0, tx: t });
      }
    }
    return { list: Object.values(map), realized, warnings };
  }
  // 把各券商的部位合併成每檔股票一筆
  function bySymbol(list) {
    const map = {};
    for (const p of list) {
      const key = p.market + ':' + p.symbol;
      const o = map[key] || (map[key] = { key, market: p.market, symbol: p.symbol, name: '', shares: 0, cost: 0, realized: 0, dividend: 0, parts: [] });
      if (p.name) o.name = p.name;
      for (const k of ['shares', 'cost', 'realized', 'dividend']) o[k] += p[k];
      o.parts.push(p);
    }
    return Object.values(map).sort((a, b) => a.key.localeCompare(b.key));
  }
  function byYear(realized) {
    const out = {};
    for (const r of realized) {
      const k = r.date.slice(0, 4) + '|' + r.market;
      const o = out[k] || (out[k] = { year: r.date.slice(0, 4), market: r.market, pnl: 0, dividend: 0 });
      o.pnl += r.pnl; o.dividend += r.dividend;
    }
    return Object.values(out).sort((a, b) => b.year.localeCompare(a.year) || a.market.localeCompare(b.market));
  }
  return { n, positions, bySymbol, byYear, sellCost };
})();
if (typeof module !== 'undefined') module.exports = Calc;
