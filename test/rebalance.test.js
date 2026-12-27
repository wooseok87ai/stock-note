const test = require('node:test'), assert = require('node:assert/strict');
const R = require('../lib/rebalance.js'), { plan } = R;
const P = [81340, 28490, 24645, 102845], T = [.25, .25, .25, .25];
const run = (qty, cash, prices = P, target = T, band = .05) =>
  plan({ cash, band, items: prices.map((price, i) => ({ name: 'E' + i, price, qty: qty[i], target: target[i] })) });
const moves = (r) => r.rows.map((x) => x.move);

test('현금만 있으면 네 개를 25%씩 산다', () => {
  const r = run([0, 0, 0, 0], 12344074);
  assert.deepEqual(moves(r), [37, 108, 125, 30]);
});
test('20~30% 안이면 주문이 없다', () => {
  assert.deepEqual(moves(run([37, 108, 125, 30], 90000)), [0, 0, 0, 0]);
  assert.deepEqual(moves(run([29, 21, 25, 25], 0, [1e4, 1e4, 1e4, 1e4])), [0, 0, 0, 0]);
});
test('딱 20%, 30%는 범위 안이다', () => assert.deepEqual(moves(run([30, 20, 25, 25], 0, [1e4, 1e4, 1e4, 1e4])), [0, 0, 0, 0]));
test('30%를 넘으면 25%까지 팔고 모자란 것을 산다', () => {
  const r = run([400, 150, 220, 230], 0, [1e4, 1e4, 1e4, 1e4]);
  assert.equal(r.rows[0].move, -150);
  assert.ok(r.rows[1].move >= 99 && r.rows[1].move <= 100);
  assert.equal(r.orders[0].side, '매도');
});
test('20% 밑인데 30% 넘는 것이 없으면 많은 것부터 모자란 만큼만 판다', () => {
  const r = run([280, 270, 270, 180], 0, [1e4, 1e4, 1e4, 1e4]);
  assert.ok(r.rows[3].move >= 69 && r.rows[3].move <= 70);   // 체결 여유분 때문에 1주 덜 살 수 있다
  assert.ok(r.rows[0].move < 0 && r.rows[0].move >= -30);
});
test('현금이 1% 이상이면 가장 모자란 것을 산다', () => {
  const r = run([260, 250, 240, 230], 200000, [1e4, 1e4, 1e4, 1e4]);
  assert.equal(r.rows[3].move, 19);
  assert.deepEqual(moves(r).slice(0, 3), [0, 0, 0]);
});
test('잘못된 입력은 주문을 내지 않는다', () => {
  assert.equal(run([1, 1, 1, 1], 0, [0, 1, 1, 1]).orders.length, 0);
  assert.equal(run([1, 1, 1, 1], 0, P, [.25, .25, .25, .2]).errors.length, 1);
  assert.equal(run([0, 0, 0, 0], 0).errors.length, 1);
});
test('무작위 2만 번: 현금이 마이너스가 되지 않고 범위 안으로 돌아온다', () => {
  let s = 7; const rnd = () => (s = (s * 16807) % 2147483647) / 2147483647;
  for (let k = 0; k < 20000; k++) {
    const prices = P.map((p) => Math.round(p * (.5 + rnd()))), target = k % 2 ? T : [.2, .2, .2, .4];
    const qty = prices.map((p) => Math.floor(rnd() * 6e6 / p));
    const r = run(qty, Math.floor(rnd() * (k % 3 ? 2e5 : 1.2e7)) + 1e5, prices, target);
    assert.ok(r.cashAfter >= 0);
    const value = r.rows.reduce((a, x) => a + (x.qty + x.move) * x.price, r.cashAfter);
    assert.ok(Math.abs(value - r.total) < 1e-3);
    for (const x of r.rows) {
      assert.ok(x.qty + x.move >= 0 && Number.isInteger(x.move));
      // 1주 가격과 여유분만큼의 오차는 허용한다
      assert.ok(Math.abs(x.weightAfter - x.target) <= .05 + 3 * Math.max(...prices) / r.total + .005, JSON.stringify(r));
    }
  }
});

const items = (qty, prices, target, safe = []) => qty.map((q, i) => ({ name: 'E' + i, code: String(i), qty: q, price: prices[i], target: target[i], safe: safe.includes(i) }));
test('매달 매수: 팔지 않고 가장 모자란 것부터 산다', () => {
  const r = R.buy({ items: items([30, 20, 25, 25], [1e4, 1e4, 1e4, 1e4], T), cash: 100300 });
  assert.deepEqual(r.rows.map((x) => x.move), [0, 7, 2, 1]);
  assert.ok(r.cashAfter >= 0 && r.orders.every((o) => o.side === '매수'));
});
test('매달 매수: IRP는 위험자산이 70%를 넘지 않는다', () => {
  const it = items([35, 35, 0, 25], [1e4, 1e4, 1e4, 1e4], [.2, .2, .3, .3], [3]);
  const r = R.buy({ items: it, cash: 50000, riskLimit: .7 });
  assert.equal(r.rows[2].move, 0);
  assert.equal(r.rows[3].move, 4);
  assert.equal(r.capped, true);
  assert.equal(R.buy({ items: it, cash: 50000 }).rows[2].move, 4);
});
test('매달 매수: 무작위로도 현금과 한도를 지킨다', () => {
  let s = 11; const rnd = () => (s = (s * 16807) % 2147483647) / 2147483647;
  for (let k = 0; k < 3000; k++) {
    const prices = P.map((p) => Math.round(p * (.5 + rnd()))), r = R.buy({ items: items(prices.map((p) => Math.floor(rnd() * 3e6 / p)), prices, [.23, .23, .24, .3], [3]), cash: Math.floor(rnd() * 2e6), riskLimit: .7 });
    if (r.errors.length) continue;
    assert.ok(r.cashAfter >= 0);
    const bought = r.rows.slice(0, 3).some((x) => x.move), risky = r.rows.slice(0, 3).reduce((a, x) => a + x.weightAfter, 0);
    assert.ok(!bought || risky <= .7 + 1e-9);
  }
});
