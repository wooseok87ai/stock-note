// 리밸런싱 계산. 화면(index.html)과 시험(test/)이 같은 파일을 쓴다.
(function (root) {
  const MARGIN = 0.001;     // 수수료와 체결 오차에 대비해 남기는 여유
  const MIN_CASH = 0.01;    // 현금이 계좌의 1% 이상일 때만 새로 넣는다
  const EPS = 1e-9;

  // items: [{name, price, qty, target(0~1)}], cash: 원, band: 0.05 = 계좌의 5%
  function plan({ items, cash, band }) {
    const errors = [];
    const targetSum = items.reduce((s, x) => s + x.target, 0);
    if (Math.abs(targetSum - 1) > 1e-6) errors.push(`목표 비중의 합이 ${+(targetSum * 100).toFixed(1)}%입니다. 100%가 되게 고쳐주세요.`);
    for (const x of items) if (!(x.price > 0) && (x.qty > 0 || x.target > 0)) errors.push(`${x.name}의 현재가를 적어주세요.`);
    const total = cash + items.reduce((s, x) => s + x.price * x.qty, 0);
    if (!errors.length && !(total > 0)) errors.push('보유 수량이나 현금을 적어주세요.');
    if (errors.length) return { errors, total, orders: [], rows: [], cashAfter: cash };

    const rows = items.map((x) => {
      const value = x.price * x.qty, weight = value / total;
      const over = weight > x.target + band + EPS || (x.target === 0 && x.qty > 0);
      return { ...x, value, weight, over, under: weight < x.target - band - EPS, move: 0 };
    });
    const gap = (r) => r.target * total - r.price * (r.qty + r.move);   // +면 모자란 금액
    const unit = (r) => r.price * (1 + MARGIN);
    let left = cash;
    const sell = (r, n) => { if (n > 0) { r.move -= n; left += n * r.price * (1 - MARGIN); } };
    const buy = (r, n) => { n = Math.min(n, Math.floor(left / unit(r) + EPS)); if (n > 0) { r.move += n; left -= n * unit(r); } };
    const canBuy = (r) => Math.max(0, Math.floor(gap(r) / r.price + EPS));
    const canSell = (r) => r.target === 0 ? r.qty : Math.max(0, Math.floor(-gap(r) / r.price + EPS));

    // 1. 범위를 넘은 것은 목표까지 판다
    for (const r of rows) if (r.over) sell(r, canSell(r));
    // 2. 범위 밑인 것을 채울 돈이 모자라면, 목표보다 많은 것부터 모자란 만큼만 판다
    const under = rows.filter((r) => r.under).sort((a, b) => gap(b) - gap(a));
    const need = under.reduce((s, r) => s + canBuy(r) * unit(r), 0);
    for (const r of rows.filter((r) => !r.under).sort((a, b) => gap(a) - gap(b))) {
      if (left >= need) break;
      sell(r, Math.min(canSell(r), Math.ceil((need - left) / (r.price * (1 - MARGIN)))));
    }
    // 3. 범위 밑인 것을 목표까지 산다
    for (const r of under) buy(r, canBuy(r));
    // 4. 남은 현금이 1% 이상이면 가장 모자란 것부터 목표까지만 산다
    if (left >= total * MIN_CASH) for (const r of rows.filter((r) => r.move >= 0 && r.price > 0).sort((a, b) => gap(b) - gap(a))) buy(r, canBuy(r));

    const cashAfter = cash - rows.reduce((s, r) => s + r.move * r.price, 0);   // 적은 가격 그대로 체결될 때
    for (const r of rows) r.weightAfter = r.price * (r.qty + r.move) / total;
    const orders = rows.map((r, i) => ({ index: i, name: r.name, code: r.code, side: r.move < 0 ? '매도' : '매수', qty: Math.abs(r.move), price: r.price, amount: Math.abs(r.move) * r.price }))
      .filter((o) => o.qty).sort((a, b) => (a.side === b.side ? 0 : a.side === '매도' ? -1 : 1));
    return { errors, total, rows, orders, cashAfter };
  }
  // 매달 넣은 돈으로 사기만 한다. 목표보다 모자란 금액이 가장 큰 것을 한 주씩 고른다.
  // items에 safe(안전자산)를 더하고, riskLimit: 0.7이면 위험자산을 계좌의 70%까지만 산다.
  function buy({ items, cash, riskLimit = 1 }) {
    const base = plan({ items, cash, band: 1 }), total = base.total;
    if (base.errors.length) return { ...base, capped: false };
    const rows = items.map((x) => ({ ...x, move: 0, value: x.price * x.qty }));
    let left = cash, risky = rows.reduce((s, r) => s + (r.safe ? 0 : r.value), 0), capped = false;
    for (;;) {
      const wanted = rows.filter((r) => r.target > 0 && r.price * (1 + MARGIN) <= left && r.target * total - r.value >= r.price / 2);
      const allowed = wanted.filter((r) => r.safe || risky + r.price <= riskLimit * total + EPS);
      if (allowed.length < wanted.length) capped = true;
      if (!allowed.length) break;
      const r = allowed.reduce((a, b) => (b.target * total - b.value > a.target * total - a.value ? b : a));
      r.move++; r.value += r.price; left -= r.price * (1 + MARGIN);
      if (!r.safe) risky += r.price;
    }
    for (const r of rows) r.weightAfter = r.value / total;
    const orders = rows.filter((r) => r.move).map((r) => ({ name: r.name, code: r.code, side: '매수', qty: r.move, price: r.price, amount: r.move * r.price }));
    return { errors: [], total, rows, orders, capped, cashAfter: cash - orders.reduce((s, o) => s + o.amount, 0) };
  }
  // 새로 넣는 돈(add)과 있던 현금으로 먼저 사 보고, 그래도 범위를 벗어난 종목이 있으면 파는 것까지 함께 구한다.
  // 넣는 돈이 없고 모두 범위 안이면, 현금이 계좌의 1% 이상일 때만 산다.
  function mix({ items, cash, add = 0, band, riskLimit = 1 }) {
    const first = buy({ items, cash: cash + add, riskLimit });
    if (first.errors.length) return first;
    const out = (r) => Math.abs(r.weightAfter - r.target) > band + EPS || (r.target === 0 && r.qty + r.move > 0);
    if (!first.rows.some(out)) {
      if (add > 0 || cash >= first.total * MIN_CASH) return first;
      const now = items.map((x) => ({ ...x, move: 0, weightAfter: x.price * x.qty / first.total }));
      if (!now.some(out)) return { ...first, rows: now, orders: [], capped: false, cashAfter: cash };
      return first;
    }
    const whole = plan({ items, cash: cash + add, band }), risky = whole.rows.reduce((s, r) => s + (r.safe ? 0 : r.weightAfter), 0);
    if (risky <= riskLimit + EPS || !whole.rows.some((r) => !r.safe && r.move > 0)) return { ...whole, capped: false };
    // 위험자산 한도를 넘게 사게 되면, 같은 만큼 팔고 한도 안에서만 산다
    const sold = whole.rows.map((r) => Math.max(0, -r.move));
    const got = items.reduce((s, x, i) => s + sold[i] * x.price, 0);
    const then = buy({ items: items.map((x, i) => ({ ...x, qty: x.qty - sold[i] })), cash: cash + add + got * (1 - MARGIN), riskLimit });
    const rows = then.rows.map((r, i) => ({ ...r, qty: items[i].qty, move: r.move - sold[i], weightAfter: r.value / first.total }));
    const orders = rows.filter((r) => r.move).map((r) => ({ name: r.name, code: r.code, side: r.move < 0 ? '매도' : '매수', qty: Math.abs(r.move), price: r.price, amount: Math.abs(r.move) * r.price }))
      .sort((a, b) => (a.side === b.side ? 0 : a.side === '매도' ? -1 : 1));
    return { errors: [], total: first.total, rows, orders, capped: then.capped, cashAfter: cash + add - rows.reduce((s, r) => s + r.move * r.price, 0) };
  }
  if (typeof module !== 'undefined' && module.exports) module.exports = { plan, buy, mix };
  else root.Rebalance = { plan, buy, mix };
})(typeof self !== 'undefined' ? self : this);
