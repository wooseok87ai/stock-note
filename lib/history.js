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
  // 계좌에 넣고 뺀 돈. 주식을 들여오거나 내보낸 것도 그 금액만큼 넣고 뺀 것이다(청약금은 출금, 받은 주식은 입고로 적히므로 서로 지워진다)
  const SIGN = { 입금: 1, 입고: 1, 출금: -1, 출고: -1 };
  const flow = (t) => (SIGN[t.type] || 0) * Math.abs(num(t.amount) || num(t.qty) * num(t.price));
  // 주식을 잠시 내보냈다가 같은 수량을 그대로 돌려받으면 넣고 뺀 돈이 아니다. 그 사이 가격과 환율이 달라 원금이 움직이지 않게, 돌아온 주식의 금액을 나갈 때 금액으로 본다
  const BACK = 30 * 864e5;
  function returned(trades) {
    const outs = trades.filter((t) => t.type === '출고' && num(t.qty) > 0), used = new Set(), key = (t) => t.code || t.name;
    if (!outs.length) return trades;
    return trades.map((t) => {
      if (t.type !== '입고' || !(num(t.qty) > 0)) return t;
      const o = outs.find((x) => !used.has(x) && x.account === t.account && key(x) === key(t) && Math.abs(num(x.qty) - num(t.qty)) < 1e-6 && x.date <= t.date && Date.parse(t.date) - Date.parse(x.date) <= BACK);
      if (!o) return t;
      used.add(o);
      return { ...t, amount: Math.abs(flow(o)) };
    });
  }
  // rows: [{date, account, value}], names: 합칠 계좌. 돌려주는 것: [{date, value, put, gain, base}]
  // put은 앞 기록 뒤로 넣고 뺀 돈. 처음 나타난 계좌의 금액도 투자로 번 돈이 아니므로 put에 넣는다
  // base는 그날까지의 원금. typed: {계좌: {paid, at}}로 적어 둔 원금이 있으면 at에서 앞뒤로 넣고 뺀 돈을 되짚고, 없으면 처음 기록된 금액에서 시작한다
  function points(rows, trades, names, typed = {}) {
    const days = new Map(), want = new Set(names), last = new Map(), out = [];
    for (const r of rows) if (want.has(r.account) && r.value !== null) { if (!days.has(r.date)) days.set(r.date, new Map()); days.get(r.date).set(r.account, num(r.value)); }
    const flows = trades.filter((t) => want.has(t.account) && SIGN[t.type]).map((t) => ({ account: t.account, date: t.date, sum: flow(t) }));
    const start = (name, date, value) => (typed[name] ? paidOn(typed[name].paid, typed[name].at, trades, name, date) : value);
    for (const date of [...days.keys()].sort()) {
      const prev = out.at(-1); let put = 0;
      for (const [name, value] of days.get(date)) {
        const old = last.get(name); let add = 0;
        if (old) for (const t of flows) if (t.account === name && t.date > old.date && t.date <= date) add += t.sum;
        put += old ? add : value;
        last.set(name, { date, value, base: old ? old.base + add : start(name, date, value) });
      }
      const value = [...last.values()].reduce((s, x) => s + x.value, 0), base = [...last.values()].reduce((s, x) => s + x.base, 0);
      out.push({ date, value, base, put: prev ? put : null, gain: prev ? value - prev.value - put : null });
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
      if (cur?.month === month) { cur.value = p.value; cur.base = p.base; cur.date = p.date; cur.guess = p.guess; cur.put = (cur.put || 0) + (p.put || 0); cur.gain = (cur.gain || 0) + (p.gain || 0); }
      else out.push({ month, ...p });
    }
    return out;
  }
  // paid: date까지 넣은 원금. 그다음 날부터의 입금과 출금만 더하고 빼므로 두 번 세지 않는다
  function principal(paid, date, trades, name) {
    return trades.filter((t) => t.account === name && t.date > date).reduce((s, t) => s + flow(t), num(paid));
  }
  // at까지 넣은 원금 paid에서 date까지의 원금을 되짚는다
  function paidOn(paid, at, trades, name, date) {
    return trades.reduce((s, t) => (t.account !== name ? s : t.date > date && t.date <= at ? s - flow(t) : t.date <= date && t.date > at ? s + flow(t) : s), num(paid));
  }
  // 주인이나 쓰임이 바뀐 계좌를 새로 시작한 날부터 센다. rule: {from: 시작한 날, skip: [[날짜, 구분], …]}
  // skip은 시작한 날 뒤에 남은 옛 돈의 거래(남은 것을 팔고 빼낸 것)
  const early = (t, rule) => !!rule && (t.date < rule.from || (rule.skip || []).some(([d, type]) => t.date === d && t.type === type));
  // 옛 돈이 모두 빠져나간 날. 순자산은 이날부터 센다
  const clean = (rule) => [rule.from, ...(rule.skip || []).map(([d]) => d)].sort().at(-1);
  const api = { flow, returned, early, clean, paidOn, worth, points, monthly, principal, past };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  else root.Assets = api;
})(typeof self !== 'undefined' ? self : this);
