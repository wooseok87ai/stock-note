// 계좌마다 자료가 어떤 길로 들어오는지(iMac, 거래내역 파일, 직접 적기)와 그 길을 바꿀 때 필요한 계산. 화면(app.js)과 시험(test/)이 같은 파일을 쓴다.
(function (root) {
  const L = typeof module !== 'undefined' && module.exports ? require('./ledger.js') : root.Ledger;
  const DAY = 864e5, AGE = 35, SPAN = 7;      // 파일은 달마다 한 번 넣는다. 직접 적은 날짜와 결제일은 이레까지 다를 수 있다
  const days = (a, b) => Math.abs(Date.parse(a) - Date.parse(b)) / DAY;
  const byHand = (t) => t.source === '직접';

  // 계좌 하나의 자료 상태. seen: 파일을 마지막으로 확인한 날, later: {계좌 이름: 증권사 이름} (API가 열리면 이을 계좌)
  function state(a, trades, { seen = '', later = {}, steady = false, today }) {
    if (a.autoAt) return { way: 'auto', at: a.autoAt.slice(0, 10), bad: a.autoNote || (days(today, a.autoAt.slice(0, 10)) > 2 ? '이틀 넘게 새로 읽지 못했습니다' : '') };
    const last = trades.filter((t) => t.account === a.name && !byHand(t)).reduce((m, t) => (t.date > m ? t.date : m), ''), at = last > seen ? last : seen;
    // last까지는 증권사 기록이 있으므로, 자동으로 바꿀 때 그다음 날부터 이어받는다
    return { way: last ? 'file' : 'hand', at, last, later: later[a.name] || '', due: !!last && !steady && days(today, at) > AGE };
  }

  // 파일의 거래가 어느 계좌의 것인지 이미 있는 거래와 겹치는 수로 찾는다. 여러 계좌가 같은 종목을 사고 같은 금액을 넣으므로,
  // 매매가 하나도 안 겹치고 다른 것도 셋이 안 되거나 비긴 계좌가 있으면 짐작하지 않고 ''를 돌려준다.
  // 맞는 계좌라면 그 계좌의 마지막 거래보다 앞선 줄은 거의 다 이미 있어야 한다
  function guess(list, accounts, trades) {
    const rank = accounts.map((a) => {
      const mine = trades.filter((t) => t.account === a.name), last = mine.reduce((m, t) => (t.date > m ? t.date : m), ''), fresh = L.onlyNew(mine, list.map((t) => ({ ...t, account: a.name }))), stock = (l) => l.filter((t) => t.qty > 0).length, hit = list.length - fresh.length;
      return { name: a.name, hit: (stock(list) > stock(fresh) || hit >= 3) && hit >= list.filter((t) => t.date < last).length * 0.6 ? hit : 0 };
    }).sort((x, y) => y.hit - x.hit);
    return rank[0]?.hit > (rank[1]?.hit || 0) ? rank[0].name : '';
  }

  // iMac이 읽기 시작한 계좌에 사람이 적거나 파일로 넣은 같은 거래가 남아 있으면 [[남은 것, iMac의 것]]. 하나에 하나씩만 짝짓는다
  function doubled(accounts, trades) {
    const auto = new Set(accounts.filter((a) => a.autoAt).map((a) => a.name)), used = new Set(), out = [], by = new Map();
    const key = (t) => [t.account, t.type, t.qty > 0 ? `${t.code || t.name}|${t.qty}` : t.type === '배당' ? t.code || t.name : Math.round(L.gross(t))].join('|');
    for (const t of trades) if (t.source === '자동' && auto.has(t.account)) by.set(key(t), [...(by.get(key(t)) || []), t]);
    const left = trades.filter((t) => t.source !== '자동' && auto.has(t.account)).sort((x, y) => byHand(x) - byHand(y));
    for (const t of left) {
      const near = (by.get(key(t)) || []).filter((x) => !used.has(x) && days(x.date, t.date) <= (byHand(t) ? SPAN : 0) && (t.type !== '배당' || Math.abs(L.gross(x) - L.gross(t)) < 1)).sort((x, y) => days(x.date, t.date) - days(y.date, t.date))[0];
      if (near) { used.add(near); out.push([t, near]); }
    }
    return out;
  }
  // 겹친 것을 빼고, 적어 둔 메모는 iMac의 거래로 옮긴다
  function tidy(accounts, trades) {
    const pairs = doubled(accounts, trades), gone = new Set(pairs.map(([t]) => t)), memo = new Map(pairs.map(([t, x]) => [x, t.memo]));
    return trades.filter((t) => !gone.has(t)).map((t) => (memo.get(t) && !t.memo ? { ...t, memo: memo.get(t) } : t));
  }

  const api = { state, guess, doubled, tidy };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  else root.Sources = api;
})(typeof self !== 'undefined' ? self : this);
