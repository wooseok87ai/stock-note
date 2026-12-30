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
