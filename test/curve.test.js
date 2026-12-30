const test = require('node:test'), assert = require('node:assert'), Curve = require('../lib/curve.js');
const parts = (d) => d.split(/[MC]/).slice(1).map((s) => s.split(' ').map(Number));
test('곡선은 모든 점을 지나고, 두 점 사이에서 그 값들을 넘지 않는다', () => {
  let seed = 7; const rnd = () => (seed = seed * 16807 % 2147483647) / 2147483647;
  for (let k = 0; k < 200; k++) {
    let x = 0; const p = Array.from({ length: 12 }, () => [(x += rnd() * 60 + 0.5), rnd() < 0.2 ? 100 : rnd() * 300]), c = parts(Curve.path(p));
    assert.equal(c.length, p.length);
    for (let i = 1; i < p.length; i++) {
      const [, a, , b, ex, ey] = c[i], y0 = p[i - 1][1], y1 = p[i][1], lo = Math.min(y0, y1) - 0.05, hi = Math.max(y0, y1) + 0.05;
      assert.ok(Math.abs(ex - p[i][0]) < 0.01 && Math.abs(ey - y1) < 0.01);
      for (let t = 0; t <= 1; t += 0.05) { const u = 1 - t, y = u ** 3 * y0 + 3 * u * u * t * a + 3 * u * t * t * b + t ** 3 * y1; assert.ok(y >= lo && y <= hi, `${y} ${lo} ${hi}`); }
    }
  }
});
test('점이 하나거나 같은 날이 겹쳐도 숫자가 깨지지 않는다', () => {
  assert.equal(Curve.path([]), ''); assert.equal(Curve.path([[5, 1]]), 'M5 1');
  assert.doesNotMatch(Curve.path([[5, 1], [5, 3], [9, 2]]), /NaN|Infinity/);
});

const days = (from, n, f) => Array.from({ length: n }, (_, i) => ({ date: new Date(Date.parse(from) + i * 864e5).toISOString().slice(0, 10), value: f(i) }));
test('한 해는 월말 값만 남기고, 처음과 지금 값은 그대로 둔다', () => {
  const list = days('2025-12-30', 366, (i) => i), { unit, list: out } = Curve.thin(list, false);
  assert.equal(unit, '달마다'); assert.deepEqual(out[0], { date: '2025-12-30', value: 0, diff: 0 });
  assert.deepEqual(out.slice(1, 4).map((x) => x.date), ['2025-12-31', '2026-01-31', '2026-02-28']);
  assert.equal(out.at(-1).date, '2026-12-30'); assert.equal(out.at(-1).value, 365);
  for (const x of out) assert.equal(x.value, list.find((y) => y.date === x.date).value);
  assert.equal(out.reduce((s, x) => s + x.diff, 0), 365);
});
test('판 것이 없는 달은 누적 손익이 이어지고, 순자산은 없는 기록을 지어내지 않는다', () => {
  const list = [{ date: '2026-01-10', value: 5 }, { date: '2026-03-20', value: 9 }, { date: '2026-12-30', value: 9 }];
  const carried = Curve.thin(list, true).list; assert.equal(carried.find((x) => x.date === '2026-02-28').value, 5); assert.equal(carried.find((x) => x.date === '2026-03-31').value, 9);
  assert.deepEqual(Curve.thin(list, false).list.map((x) => x.date), ['2026-01-10', '2026-03-20', '2026-12-30']);
});
test('짧은 기록은 줄이지 않는다', () => { const x = Curve.thin(days('2026-12-01', 20, (i) => i), false); assert.equal(x.unit, ''); assert.equal(x.list.length, 20); assert.deepEqual(Curve.thin([], true).list, []); });
