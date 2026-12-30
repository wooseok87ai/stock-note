// 날마다 적힌 계좌별 순자산을 합치고, 늘어난 이유를 넣은 돈과 투자 손익으로 나눈다. 화면과 시험이 같은 파일을 쓴다.
(function (root) {
  const num = (v) => (Number.isFinite(+v) ? +v : 0);
  // 보유 종목과 현금으로 순자산을 구한다. 가격을 모르는 종목이 있으면 null (Apps Script의 worth_와 같은 규칙)
  function worth(account, holdings) {
    let sum = num(account.cash);
    for (const h of holdings) {
      if (h.account !== account.name || !num(h.qty)) continue;
      const price = num(h.price) > 0 ? num(h.price) : num(h.manual) > 0 ? num(h.manual) : null;
      if (price === null) return null;
      sum += price * num(h.qty);
    }
    return Math.round(sum);
  }
  // rows: [{date, account, value}], names: 합칠 계좌. 돌려주는 것: [{date, value, put, gain}]
  // put은 앞 기록 뒤로 넣고 뺀 돈. 처음 나타난 계좌의 금액도 투자로 번 돈이 아니므로 put에 넣는다
  function points(rows, trades, names) {
    const days = new Map(), want = new Set(names), last = new Map(), out = [];
    for (const r of rows) if (want.has(r.account) && r.value !== null) { if (!days.has(r.date)) days.set(r.date, new Map()); days.get(r.date).set(r.account, num(r.value)); }
    const flows = trades.filter((t) => want.has(t.account) && (t.type === '입금' || t.type === '출금')).map((t) => ({ ...t, sum: (t.type === '입금' ? 1 : -1) * Math.abs(num(t.amount) || num(t.qty) * num(t.price)) }));
    for (const date of [...days.keys()].sort()) {
      const prev = out.at(-1); let put = 0;
      for (const [name, value] of days.get(date)) {
        const old = last.get(name);
        if (!old) put += value;
        else for (const t of flows) if (t.account === name && t.date > old.date && t.date <= date) put += t.sum;
        last.set(name, { date, value });
      }
      const value = [...last.values()].reduce((s, x) => s + x.value, 0);
      out.push({ date, value, put: prev ? put : null, gain: prev ? value - prev.value - put : null });
    }
    return out;
  }
  // iMac이 추정한 과거 순자산 {계좌: [["230106", 금액], …]}을 기록과 같은 모양으로 푼다. 계좌마다 실제 기록이 시작된 날부터는 쓰지 않는다
  function past(book, began, now) {
    return Object.entries(book || {}).flatMap(([account, rows]) => rows.map(([d, value]) => ({ date: `20${d.slice(0, 2)}-${d.slice(2, 4)}-${d.slice(4)}`, account, value })).filter((r) => r.date < (began.get(account) || now)));
  }
  // 달마다 마지막 기록. put과 gain은 그 달에 생긴 것을 모두 더한다
  function monthly(list) {
    const out = [];
    for (const p of list) {
      const month = p.date.slice(0, 7), cur = out.at(-1);
      if (cur?.month === month) { cur.value = p.value; cur.date = p.date; cur.guess = p.guess; cur.put = (cur.put || 0) + (p.put || 0); cur.gain = (cur.gain || 0) + (p.gain || 0); }
      else out.push({ month, ...p });
    }
    return out;
  }
  // paid: date까지 넣은 원금. 그다음 날부터의 입금과 출금만 더하고 빼므로 두 번 세지 않는다
  function principal(paid, date, trades, name) {
    return trades.filter((t) => t.account === name && t.date > date && (t.type === '입금' || t.type === '출금'))
      .reduce((s, t) => s + (t.type === '입금' ? 1 : -1) * Math.abs(num(t.amount) || num(t.qty) * num(t.price)), num(paid));
  }
  const api = { worth, points, monthly, principal, past };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  else root.Assets = api;
})(typeof self !== 'undefined' ? self : this);
