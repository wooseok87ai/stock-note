// 부부 가계부가 내보내는 자료에서 예적금과 투자 계좌의 원금만 골라 쓴다. 화면(app.js)과 시험(test/)이 같은 파일을 쓴다.
(function (root) {
  const OWNERS = ['나', '아내', '공동'], BOTH = /공동|부부|함께/;
  const num = (v) => (Number.isFinite(+v) ? +v : 0), text = (v) => String(v ?? '').trim();
  // 가계부의 '저축 관리'에는 연금저축, IRP, 저축보험도 함께 있다. 그 계좌들은 폴리오의 계좌와 겹치므로 종류 칸이 예금, 적금, 청약인 것만 예적금으로 본다
  const isDeposit = (x) => ['예금', '적금', '청약'].includes(text(x.kind));
  // 생활비 같은 나머지는 버리고 이 기기에도 남기지 않는다
  function pick(d) {
    const items = (d.savings || []).map((x) => ({ name: text(x.name), kind: text(x.kind), owner: text(x.owner), rate: Number.isFinite(x.rate) ? x.rate : null, balance: num(x.balance), target: num(x.target) })).filter((x) => x.name && isDeposit(x));
    const people = [...new Set([...(d.users || []).map((u) => text(u.name)), ...items.map((x) => x.owner)])].filter((n) => n && !BOTH.test(n));
    const paid = (d.invest?.accounts || []).map((x) => ({ name: text(x.name), sum: num(x.principal) })).filter((x) => x.name);
    // 가계부의 원금은 조회 연도의 기준일까지만 센다. 해가 바뀌고 조회 연도를 아직 안 바꿨으면 새해에 적은 줄은 원금에 없으니, 적힌 날도 기준일까지로 본다
    const last = text(d.ledger?.lastDate), base = text(d.baseDate);
    return { at: text(d.generatedAt), people, items, paid, last: base && last > base ? base : last };
  }
  // 가계부에 적힌 이름을 나, 아내, 공동으로 바꾼다. me는 가계부에서 쓰는 내 이름
  const ownerOf = (name, me) => (!name || BOTH.test(name) ? '공동' : name === me ? '나' : '아내');
  const NEAR = 1000, GRACE = 10, DAY = 864e5;
  const monthEnd = (d, back = 0) => new Date(Date.UTC(+d.slice(0, 4), +d.slice(5, 7) - back, 0)).toISOString().slice(0, 10);
  // 폴리오의 원금(put)과 가계부의 원금(book)을 견준다. flows: 폴리오에서 넣고 뺀 돈 [{date, sum}], last: 가계부에 적힌 마지막 날
  // 가계부는 한 달 치를 말일로 적으므로 날짜만 달라 생긴 차이는 wait, 적을 때가 지났는데도 다르면 check
  function compare({ put, book, flows, last, today }) {
    const gap = Math.round(put - book), days = new Map(), until = last && last < today ? last : last ? today : '';
    // 달러로 바꿔 넣은 돈은 환율 때문에 조금 다르게 적힌다. 원금의 0.1%까지는 같은 것으로 본다
    const near = Math.max(NEAR, Math.abs(book) * 0.001);
    if (Math.abs(gap) < near) return { state: 'same', gap };
    for (const f of flows) days.set(f.date, (days.get(f.date) || 0) + f.sum);
    // 최근 입금부터 거슬러 더해 차이와 같아지면, 그 입금들이 아직 가계부에 없는 것이다
    let sum = 0;
    for (const date of [...days.keys()].sort().reverse()) {
      sum += days.get(date);
      if (days.get(date) && Math.abs(sum - gap) < near) return { state: monthEnd(date) <= until ? 'check' : 'wait', gap, since: date };
    }
    // 가계부에 먼저 적고 며칠 뒤에 넣는 달도 있다
    const closed = until && (monthEnd(until) <= until ? monthEnd(until) : monthEnd(until, 1));
    return { state: gap < 0 && closed && Date.parse(today) - Date.parse(closed) <= GRACE * DAY ? 'wait' : 'check', gap };
  }
  const api = { OWNERS, isDeposit, pick, ownerOf, compare };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  else root.Savings = api;
})(typeof self !== 'undefined' ? self : this);
