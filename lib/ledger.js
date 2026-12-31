// 매매 일지 계산. 화면(app.js)과 시험(test/)이 같은 파일을 쓴다.
(function (root) {
  const TYPES = ['매수', '매도', '배당', '이자', '입금', '출금', '입고', '출고', '기타'];
  const ORDER = { 입고: 0, 매수: 1 };      // 같은 날은 들어온 것부터 계산한다
  const num = (v) => Number.isFinite(+v) ? +v : 0;
  const gross = (t) => num(t.amount) || num(t.qty) * num(t.price);

  // 어떤 줄에는 코드가 있고 어떤 줄에는 이름만 있을 때 같은 종목으로 묶는다
  function codeBook(...lists) {
    const map = new Map();
    for (const list of lists) for (const x of list) if (x.code && x.name && !map.has(x.name)) map.set(x.name, x.code);
    return map;
  }
  const CREDIT = / \(신용\)$/;
  const idOf = (t, book) => t.code || book.get(t.name) || t.name;

  // 이동평균 원가로 실현 손익을 계산한다. 산 기록이 모자란 매도는 pnl이 null이다.
  function build(trades, holdings = []) {
    const book = codeBook(trades, holdings), pos = new Map(), rows = [];
    const sorted = trades.map((t, i) => ({ t, i })).sort((a, b) =>
      a.t.date < b.t.date ? -1 : a.t.date > b.t.date ? 1 : (ORDER[a.t.type] ?? 2) - (ORDER[b.t.type] ?? 2) || a.i - b.i);
    for (const { t: raw } of sorted) {
      // iMac은 신용으로 사고판 것을 이름 뒤에 표시한다. 화면에서 종목을 한데 묶을 수 있게 이름에서 떼어 따로 둔다
      const credit = CREDIT.test(raw.name || ''), t = credit ? { ...raw, name: raw.name.replace(CREDIT, ''), credit } : raw;
      const row = { ...t, pnl: undefined, rate: undefined };
      rows.push(row);
      const id = idOf(t, book), key = t.account + '\n' + id, q = num(t.qty);
      if (!id || !(q > 0) || !['매수', '매도', '입고', '출고'].includes(t.type)) continue;
      const p = pos.get(key) || { account: t.account, code: t.code || book.get(t.name) || '', name: t.name, qty: 0, cost: 0, unsure: false };
      pos.set(key, p);
      if (t.name) p.name = t.name;
      if (t.type === '매수' || t.type === '입고') {
        const paid = gross(t);
        if (t.type === '입고' && !paid) p.unsure = true;    // 원가를 모르는 주식이 섞였다
        p.qty += q; p.cost += paid + num(t.fee) + num(t.tax);
        continue;
      }
      const short = q > p.qty + 1e-6;
      const cost = short ? null : p.cost * q / p.qty;
      if (t.type === '매도') {
        row.pnl = short || p.unsure ? null : gross(t) - num(t.fee) - num(t.tax) - cost;
        row.rate = row.pnl === null || !(cost > 0) ? null : row.pnl / cost;
      }
      if (short) { p.qty = 0; p.cost = 0; p.unsure = false; }
      else { p.qty -= q; p.cost -= cost; if (p.qty < 1e-6) { p.qty = 0; p.cost = 0; p.unsure = false; } }
    }
    return { rows, positions: [...pos.values()].filter((p) => p.qty > 0) };
  }

  function summarize(rows) {
    const s = { pnl: 0, dividend: 0, interest: 0, paid: 0, fee: 0, tax: 0, bought: 0, sold: 0, sells: 0, wins: 0, unknown: 0 };
    for (const t of rows) {
      s.fee += num(t.fee); s.tax += num(t.tax);
      if (t.type === '매수') s.bought += gross(t);
      if (t.type === '배당') s.dividend += gross(t) - num(t.tax);
      if (t.type === '이자') { if (gross(t) < 0) s.paid -= gross(t); else s.interest += gross(t) - num(t.tax); }   // 음수는 빌린 돈에 낸 이자
      if (t.type !== '매도') continue;
      s.sold += gross(t); s.sells++;
      if (t.pnl === null) s.unknown++;
      else { s.pnl += t.pnl; if (t.pnl > 0) s.wins++; }
    }
    s.total = s.pnl + s.dividend + s.interest - s.paid;
    return s;
  }

  // 날짜마다 그날까지 쌓인 손익. 손익이 없는 날은 뺀다
  function growth(rows) {
    const days = new Map();
    for (const t of rows) { if (!days.has(t.date)) days.set(t.date, []); days.get(t.date).push(t); }
    let total = 0;
    return [...days].sort((a, b) => (a[0] < b[0] ? -1 : 1)).map(([date, list]) => { const day = summarize(list).total; total += day; return { date, day, total }; }).filter((x) => x.day);
  }

  // 입금과 출금. 내 계좌 사이에서 옮긴 돈과 공모주 청약금은 새로 넣거나 뺀 돈이 아니라 따로 센다
  const flowKind = (t) => (/대체/.test(t.name) ? 'moved' : /청약|환불|공모/.test(t.name) ? 'offer' : 'cash');
  function flows(rows) {
    const s = { list: rows.filter((t) => t.type === '입금' || t.type === '출금'), cash: { in: 0, out: 0 }, moved: { in: 0, out: 0 }, offer: { in: 0, out: 0 } };
    for (const t of s.list) s[flowKind(t)][t.type === '입금' ? 'in' : 'out'] += Math.abs(gross(t));
    return s;
  }

  function byStock(rows) {
    const book = codeBook(rows), map = new Map();
    for (const t of rows) {
      const id = idOf(t, book);
      if (!id || !['매수', '매도', '배당'].includes(t.type)) continue;
      if (!map.has(id)) map.set(id, []);
      map.get(id).push(t);
    }
    return [...map.values()].map((list) => ({ name: list[list.length - 1].name || list[0].code, ...summarize(list) }))
      .sort((a, b) => b.total - a.total);
  }

  // 달러 배당의 단가 칸에는 환율이 있어 비교에서 뺀다.
  // 이미 있는 거래와 똑같은 것은 빼되, 같은 날 똑같은 체결이 여러 번이면 그 횟수만큼은 남긴다
  function onlyNew(existing, incoming) {
    const book = codeBook(existing, incoming);
    const key = (t) => [t.date, t.account, t.type, idOf(t, book), num(t.qty), t.type === '배당' ? 0 : num(t.price), Math.round(gross(t))].join('|');
    const left = new Map();
    for (const t of existing) left.set(key(t), (left.get(key(t)) || 0) + 1);
    return incoming.filter((t) => {
      const n = left.get(key(t)) || 0;
      if (n) left.set(key(t), n - 1);
      return !n;
    });
  }

  // 같은 종목인지. 펀드처럼 코드가 없으면 이름으로 본다
  const same = (a, b) => (a.code || b.code ? a.code === b.code : a.name === b.name);

  // 거래 한 건이 계좌의 현금을 얼마나 바꾸는지. 입고, 출고, 기타는 현금이 움직이지 않는다
  function cashOf(t) {
    const g = gross(t), cost = num(t.fee) + num(t.tax);
    return { 매수: -g - cost, 매도: g - cost, 배당: g - cost, 이자: g - cost, 입금: g, 출금: -g }[t.type] || 0;
  }
  // 직접 적은 거래를 계좌의 수량, 평균 단가, 현금에 반영한다. gone은 되돌릴 거래(고치기 전이나 지운 것), come은 새로 넣을 거래
  // iMac이 읽는 계좌(autoAt)는 증권사 잔고로 덮이므로 건드리지 않는다
  function settle(accounts, holdings, gone, come) {
    const cash = new Map(), hand = new Map(accounts.filter((a) => !a.autoAt).map((a) => [a.name, a])), rows = holdings.map((h) => ({ ...h })), was = new Map();
    for (const [list, sign] of [[gone, -1], [come, 1]]) for (const t of list) {
      if (!hand.has(t.account)) continue;
      cash.set(t.account, (cash.get(t.account) || 0) + sign * cashOf(t));
      const q = num(t.qty), buy = t.type === '매수' || t.type === '입고';
      if (!(q > 0) || !(buy || t.type === '매도' || t.type === '출고')) continue;
      let h = rows.find((x) => x.account === t.account && !(x.qty < 0) && same(x, t));
      if (!h) {
        const quote = t.code && holdings.find((x) => x.code === t.code);
        rows.push(h = { account: t.account, code: t.code || '', name: t.name, qty: 0, avg: 0, target: null, manual: null, price: quote?.price ?? null, change: quote?.change ?? null });
        was.set(h, { qty: 0, avg: 0, cost: 0, fresh: true });
      }
      if (!was.has(h)) was.set(h, { qty: num(h.qty), avg: num(h.avg), cost: num(h.qty) * num(h.avg) });
      const w = was.get(h), k = buy ? sign : -sign;
      h.qty = num(h.qty) + k * q;
      w.cost += k * (buy && gross(t) ? gross(t) : w.avg * q);
    }
    for (const [h, w] of was) {
      if (h.qty < -1e-6) throw new Error(`${h.name || h.code}의 수량이 ${+(-h.qty).toFixed(6)}만큼 모자랍니다. 지금 수량은 ${w.qty}입니다.`);
      h.qty = +Math.max(0, h.qty).toFixed(6);
      h.avg = h.qty > 0 && w.cost > 0 ? +(w.cost / h.qty).toFixed(4) : w.avg;
    }
    const next = accounts.map((a) => {
      const add = cash.get(a.name); if (!add) return a;
      const sum = Math.round(num(a.cash) + add);
      if (sum < 0 && add < 0) throw new Error(`현금이 ${(-sum).toLocaleString('ko-KR')}원 모자랍니다. 입금을 먼저 적거나 금액을 확인해 주세요.`);
      return { ...a, cash: sum };
    });
    return { accounts: next, holdings: rows.filter((h) => !(was.get(h)?.fresh && h.qty === 0)) };
  }

  // 처음부터 끝까지 빠짐없는 거래내역이면 마지막 보유 종목, 현금, 넣은 원금을 돌려준다.
  // 산 기록이 모자란 매도가 있거나, 더하고 뺀 현금이 증권사가 적은 예수금(balance)과 다르면 null
  function closing(trades, balance) {
    if (!trades.length || !Number.isFinite(balance) || trades.some((t) => !['매수', '매도', '배당', '이자', '입금', '출금'].includes(t.type))) return null;
    const { rows, positions } = build(trades);
    if (rows.some((t) => t.pnl === null)) return null;
    let cash = 0, paid = 0;
    for (const t of trades) {
      const cost = num(t.fee) + num(t.tax), v = gross(t);
      cash += t.type === '매수' || t.type === '출금' ? -v - cost : v - cost;
      if (t.type === '입금') paid += v; else if (t.type === '출금') paid -= v;
    }
    if (Math.abs(cash - balance) >= 1) return null;
    return { positions: positions.map((p) => ({ code: p.code, name: p.name, qty: +p.qty.toFixed(6), avg: +(p.cost / p.qty).toFixed(2), last: rows.filter((t) => same(t, p) && num(t.price) > 0).at(-1)?.price ?? null })), cash: Math.round(cash), paid: Math.round(paid), last: trades.map((t) => t.date).sort().at(-1) };
  }

  function valueOf(h) {
    const price = num(h.price) > 0 ? num(h.price) : num(h.manual) > 0 ? num(h.manual) : null;
    const value = price === null ? null : price * num(h.qty);
    const pct = num(h.price) > 0 && Number.isFinite(h.change) ? h.change : null;
    const cost = num(h.avg) * num(h.qty);
    return { ...h, use: price, value, today: value === null || pct === null ? null : value - value / (1 + pct / 100),
      gain: value === null || !(cost > 0) ? null : value - cost, cost };
  }

  function market(series) {
    const s = series.filter((x) => x.close > 0).sort((a, b) => (a.date < b.date ? -1 : 1));
    let sum60 = 0, sum200 = 0;
    const rows = s.map((x, i) => {
      sum60 += x.close - (i >= 60 ? s[i - 60].close : 0);
      sum200 += x.close - (i >= 200 ? s[i - 200].close : 0);
      return { ...x, ma60: i >= 59 ? sum60 / 60 : null, ma200: i >= 199 ? sum200 / 200 : null };
    });
    return { rows, last: rows[rows.length - 1] || null };
  }

  // 매달 넣는 돈을 보통 며칠에 넣는지: 이번 달 앞의 석 달에서 달마다 처음 넣은 날의 가운데 값. 기록이 없으면 1일로 본다
  function payDay(puts, month) {
    const first = new Map();
    for (const t of puts) { const m = t.date.slice(0, 7), d = +t.date.slice(8, 10); if (m < month) first.set(m, Math.min(first.get(m) || 31, d)); }
    const days = [...first.keys()].sort().slice(-3).map((m) => first.get(m)).sort((a, b) => a - b);
    return days.length ? days[days.length >> 1] : 1;
  }

  const api = { payDay, TYPES, build, summarize, growth, flows, flowKind, byStock, onlyNew, same, cashOf, settle, closing, valueOf, market, gross };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  else root.Ledger = api;
})(typeof self !== 'undefined' ? self : this);
