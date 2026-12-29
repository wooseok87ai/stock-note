const test = require('node:test'), assert = require('node:assert/strict'), { read, spread } = require('../lib/gauge.js');
const semi = (p) => read(`SOXX ${p}달러, 200일 평균 150.00달러, 사는 선 154.50달러, 파는 선 148.50달러, 20일 변동성 30.0%`);
const order = (p, a, b) => read(`QQQ ${p}달러, 100일 평균 ${a}달러, 200일 평균 ${b}달러, 20일 변동성 18.0%`);

test('반도체는 파는 선과 사는 선 사이의 위치', () => {
  assert.deepEqual([141.76, 150, 160].map((p) => semi(p).zone), ['파는', '그대로 두는', '사는']);
  const g = semi('141.76');
  assert.deepEqual(g.zones.map((z) => z.zone), ['파는', '그대로 두는', '사는']);
  assert.ok(Math.abs(g.zones.reduce((s, z) => s + z.width, 0) - 100) < 1e-9);
  assert.ok(g.at < g.marks[0].at && g.marks[0].at < g.marks[1].at); assert.equal(g.vol, '30.0%');
  assert.equal(g.next[0].zone, '그대로 두는'); assert.ok(Math.abs(g.next[0].move - (148.5 / 141.76 - 1)) < 1e-9);
});
test('나스닥과 S&P500은 두 평균의 순서까지 매매 프로그램과 같게 판단한다', () => {
  const rule = (c, h, a) => (c > h && h > a ? '사는' : c < h && h < a ? '파는' : '그대로 두는');
  for (const h of [90, 100, 110]) for (const a of [90, 100, 110]) for (const c of [80, 95, 105, 120]) assert.equal(order(c, h, a).zone, rule(c, h, a), `${c} ${h} ${a}`);
  assert.deepEqual([order(105, 90, 100), order(105, 110, 100)].map((g) => [g.marks.map((m) => [m.name, m.value]), g.note.slice(0, 7)]), [[[['매도 기준가', 90]], '매수 기준가는'], [[['매수 기준가', 110]], '매도 기준가는']]);
});
test('모르는 글이면 그리지 않고, 이름표는 겹치지 않는다', () => {
  assert.equal(read(''), null); assert.equal(read('SOXX 141.76달러'), null);
  assert.equal(order('1,610.20', '1,601.80', '1,590.00').price, 1610.2);
  for (const c of [[50, 52], [0, 3], [97, 99], [10, 90]]) { const [a, b] = spread(c, 34); assert.ok(a >= 0 && b - a >= 34 - 1e-9 && b <= 66 + 1e-9); }
});
