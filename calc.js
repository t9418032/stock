/* 成本與損益計算（移動平均法） */
const Calc = (() => {
  const n = v => { const x = Number(String(v ?? '').replace(/,/g, '')); return isFinite(x) ? x : 0; };
  const order = { capred: -1, buy: 0, stockdiv: 1, cashdiv: 2, sell: 3 };
  function positions(txs) {
    const map = {}, realized = [], warnings = [];
    const sorted = txs.map((t, i) => [t, i]).sort((a, b) =>
      a[0].date.localeCompare(b[0].date) || order[a[0].type] - order[b[0].type] || a[1] - b[1]).map(x => x[0]);
    for (const t of sorted) {
      // 成本依「券商＋股票」分開計算，和各券商對帳單一致
      const broker = String(t.broker || '').trim();
      const key = t.market + ':' + t.symbol + ':' + broker;
      const p = map[key] || (map[key] = { key, market: t.market, symbol: t.symbol, broker, name: '', shares: 0, cost: 0, realized: 0, dividend: 0 });
      if (t.name) p.name = t.name;
      const q = n(t.shares), px = n(t.price), fee = n(t.fee), tax = n(t.tax);
      if (t.type === 'buy') { p.shares += q; p.cost += q * px + fee + tax; }
      else if (t.type === 'stockdiv') { p.shares += q; }
      // 現金減資：股數減少、總成本不變（和券商帳面一致，退還股款不計入損益）
      else if (t.type === 'capred') {
        if (q >= p.shares - 1e-9) warnings.push(`${t.date} ${broker || '未指定券商'} ${t.symbol} 減資減少 ${q} 股，但當時持股只有 ${p.shares} 股，這筆未計入。`);
        else p.shares -= q;
      }
      else if (t.type === 'cashdiv') {
        const v = n(t.amount) - fee - tax;
        p.dividend += v; realized.push({ date: t.date, market: t.market, broker, pnl: 0, dividend: v });
      } else if (t.type === 'sell') {
        if (q > p.shares + 1e-9) {
          warnings.push(`${t.date} ${broker || '未指定券商'} ${t.symbol} 賣出 ${q} 股超過當時持股 ${p.shares} 股，這筆未計入。`);
          continue;
        }
        const part = p.shares ? p.cost * q / p.shares : 0;
        const pnl = q * px - fee - tax - part;
        p.shares -= q; p.cost -= part; p.realized += pnl;
        if (p.shares < 1e-9) { p.shares = 0; p.cost = 0; }
        realized.push({ date: t.date, market: t.market, broker, pnl, dividend: 0 });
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
  return { n, positions, bySymbol, byYear };
})();
if (typeof module !== 'undefined') module.exports = Calc;
