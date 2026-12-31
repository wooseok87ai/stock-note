const test = require('node:test'), assert = require('node:assert/strict'), fake = require('./fake-sheet.js');
const H = require('../lib/history.js'), DAY = 864e5;
const R = (date, account, value) => ({ date, account, value }), F = (date, account, type, amount) => ({ date, account, type, amount });

test('늘어난 금액을 넣은 돈과 투자 손익으로 나눈다', () => {
  const p = H.points([R('2026-12-30', 'a', 100), R('2027-01-02', 'a', 160), R('2027-01-03', 'a', 120)], [F('2026-12-30', 'a', '입금', 99), F('2027-01-01', 'a', '입금', 50), F('2027-01-03', 'a', '출금', 30), F('2027-01-03', 'b', '입금', 7)], ['a']);
  assert.deepEqual(p.map((x) => [x.value, x.put, x.gain]), [[100, null, null], [160, 50, 10], [120, -30, -10]]);
  assert.deepEqual(H.monthly(p).map((x) => [x.month, x.value, x.put, x.gain]), [['2026-12', 100, null, null], ['2027-01', 120, 20, 0]]);
});
test('나중에 더한 계좌의 금액은 번 돈으로 세지 않고, 하루 빠진 계좌는 앞 값을 쓴다', () => {
  const p = H.points([R('2027-01-01', 'a', 100), R('2027-01-02', 'a', 110), R('2027-01-02', 'b', 500), R('2027-01-03', 'b', 505), R('2027-01-04', 'a', 125), R('2027-01-04', 'b', 505)], [F('2027-01-03', 'a', '입금', 10)], ['a', 'b']);
  assert.deepEqual(p.map((x) => [x.value, x.put, x.gain]), [[100, null, null], [610, 500, 10], [615, 0, 5], [630, 10, 5]]);
});
test('시트가 날마다 한 번만 적고, 오늘 줄은 고쳐 쓴다', () => {
  const clock = { shift: 0 }, s = fake({}, clock), get = () => s.post({ key: s.app, action: 'get' }), send = (cash, holdings = []) => s.post({ key: s.mac, action: 'sync', accounts: [{ name: '일반', holdings, cash }] });
  assert.deepEqual(get().history, []);
  send(100); send(150);
  assert.deepEqual(get().history.map((x) => [x.account, x.value]), [['일반', 150]]);
  clock.shift = DAY; send(100, [{ code: '1', name: 'x', qty: 2, avg: 1, manual: 50 }, { code: '', name: '신용으로 빌린 돈', qty: -1, avg: 30, manual: 30 }]);
  let h = get().history; assert.deepEqual(h.map((x) => x.value), [150, 170]); assert.notEqual(h[0].date, h[1].date);
  // 가격을 모르면 0원으로 적지 않고 앞서 적은 값을 둔다
  send(100, [{ code: '1', name: 'x', qty: 2, avg: 1, manual: null }]);
  assert.deepEqual(get().history.map((x) => x.value), [150, 170]);
  clock.shift = 2 * DAY; assert.equal(get().history.length, 2);
});
test('계좌 이름을 바꾼 날 두 번 세지 않고, 오래된 기록은 월말만 보낸다', () => {
  const clock = { shift: 0 }, s = fake({}, clock), key = s.app;
  for (let i = 0; i < 160; i++) { clock.shift = i * DAY; s.post({ key: s.mac, action: 'sync', accounts: [{ name: '일반', holdings: [], cash: i + 1 }] }); }
  let d = s.post({ key, action: 'get' });
  assert.ok(d.history.length >= 91 && d.history.length <= 94, String(d.history.length));
  assert.equal(s.sheets.get('자산기록').getLastRow(), 161);
  d = s.post({ key, action: 'put', revs: d.revs, tables: { accounts: [{ ...d.accounts[0], name: '새 이름' }] } });
  const t = d.history.at(-1).date; assert.deepEqual(d.history.filter((x) => x.date === t).map((x) => x.account), ['새 이름']);
});
test('앱과 시트의 순자산 계산이 같다', () => {
  const s = fake(), a = { name: 'a', cash: 10 }, hs = [[{ account: 'a', qty: 2, price: 5, manual: 9 }, { account: 'b', qty: 1, price: null, manual: null }], [{ account: 'a', qty: 1, price: null, manual: 7 }], [{ account: 'a', qty: 1, price: null, manual: null }], [{ account: 'a', qty: 0, price: null, manual: null }], []];
  assert.deepEqual(hs.map((h) => H.worth(a, h)), [20, 17, null, 10, 10]);
  assert.deepEqual(hs.map((h) => s.ctx.worth_(a, h)), [20, 17, null, 10, 10]);
});

test('원금은 기준일 뒤의 입출금만 더하고 다른 계좌는 세지 않는다', () => {
  const t = (date, type, amount, account = '연금') => ({ date, type, amount, account }), l = [t('2026-12-27', '입금', 500), t('2026-12-30', '입금', 7), t('2027-01-27', '입금', 500), t('2027-02-01', '출금', 100), t('2027-02-02', '매수', 900), t('2027-02-03', '입금', 50, 'IRP')];
  assert.equal(require('../lib/history.js').principal(1000, '2026-12-30', l, '연금'), 1400);
  assert.equal(require('../lib/history.js').principal(1000, '2027-03-01', l, '연금'), 1000);
});

test('추정한 과거는 계좌마다 실제 기록이 시작되기 전까지만 쓰고 표시를 남긴다', () => {
  const book = { a: [['261225', 10], ['261230', 11]], b: [['261225', 5]] };
  assert.deepEqual(H.past(book, new Map([['a', '2026-12-30']]), '2026-12-31'), [{ date: '2026-12-25', account: 'a', value: 10 }, { date: '2026-12-25', account: 'b', value: 5 }]);
  assert.deepEqual(H.past(null, new Map(), '2026-12-31'), []);
  const m = H.monthly([{ date: '2026-11-30', value: 1, guess: true }, { date: '2026-12-25', value: 2, guess: true }, { date: '2026-12-30', value: 3 }]);
  assert.deepEqual(m.map((x) => !!x.guess), [true, false]);
});

test('원금은 적어 둔 날에서 앞뒤로 되짚고, 적지 않은 계좌는 첫 금액에서 시작한다', () => {
  const rows = [R('2026-01-02', 'a', 100), R('2026-02-06', 'a', 160), R('2026-02-06', 'b', 40), R('2026-03-06', 'a', 150), R('2026-03-06', 'b', 90)];
  const moves = [F('2026-01-02', 'a', '입금', 90), F('2026-02-01', 'a', '입금', 50), F('2026-03-01', 'a', '출금', 30), F('2026-03-01', 'b', '입금', 30), F('2026-04-01', 'a', '입금', 1000)];
  assert.deepEqual(H.points(rows, moves, ['a', 'b']).map((x) => x.base), [100, 190, 190]);
  assert.deepEqual(H.points(rows, moves, ['a'], { a: { paid: 110, at: '2026-03-10' } }).map((x) => x.base), [90, 140, 110]);
  assert.deepEqual(H.points(rows, moves, ['a'], { a: { paid: 90, at: '2026-01-31' } }).map((x) => x.base), [90, 140, 110]);
});
test('청약으로 나간 돈과 받은 주식은 원금에서 서로 지워진다', () => {
  const moves = [F('2026-01-05', 'a', '출금', 500), F('2026-01-07', 'a', '입금', 480), { date: '2026-01-09', account: 'a', type: '입고', qty: 1, price: 20, amount: 0 }];
  assert.deepEqual(H.points([R('2026-01-02', 'a', 1000), R('2026-01-09', 'a', 1030)], moves, ['a']).map((x) => [x.base, x.gain]), [[1000, null], [1000, 30]]);
});
test('잠시 나갔다 돌아온 주식은 원금을 바꾸지 않는다', () => {
  const S = (date, type, name, qty, amount) => ({ date, account: 'a', type, name, qty, price: 0, amount });
  const moves = [S('2026-11-07', '출고', 'Q', 130, 1190), S('2026-11-11', '입고', 'Q', 130, 1170), S('2026-11-11', '입고', 'Z', 1, 50)], base = (m) => H.points([R('2026-11-01', 'a', 1000), R('2026-11-13', 'a', 1030)], m, ['a']).at(-1).base;
  assert.equal(base(H.returned(moves)), 1050);                                       // Z는 새로 들어온 주식
  assert.equal(base(H.returned([{ ...moves[0], qty: 100 }, moves[1]])), 980);         // 수량이 다르면 그대로 센다
  assert.equal(moves[1].amount, 1170);
});
test('점을 솎아도 원금이 남는다', () => {
  const l = Array.from({ length: 200 }, (_, i) => ({ date: new Date(Date.UTC(2026, 0, 1) + i * 864e5).toISOString().slice(0, 10), value: i, base: i * 2 })), t = require('../lib/curve.js').thin(l, false).list;
  assert.ok(t.length < 30 && t.every((x) => x.base === x.value * 2));
});

test('새로 시작한 계좌는 옛 돈의 거래와 그때의 순자산을 뺀다', () => {
  const rule = { from: '2025-01-10', skip: [['2025-01-10', '매도'], ['2025-01-14', '출금']] };
  const trades = [['2024-05-01', '입금', 900], ['2025-01-10', '입금', 500], ['2025-01-10', '매도', 300], ['2025-01-10', '매수', 400], ['2025-01-14', '출금', 300], ['2025-02-03', '입금', 100], ['2025-03-03', '출금', 50]].map(([date, type, amount]) => ({ account: '금', date, type, amount }));
  const kept = trades.filter((t) => !H.early(t, rule));
  assert.deepEqual(kept.map((t) => t.amount), [500, 400, 100, 50]);
  assert.equal(H.clean(rule), '2025-01-14');
  assert.equal(H.early(trades[0], undefined), false);
  const p = H.points([{ account: '금', date: '2025-01-17', value: 520 }, { account: '금', date: '2025-03-31', value: 600 }], kept, ['금'], { 금: { paid: 0, at: '2025-01-09' } });
  assert.deepEqual(p.map((x) => x.base), [500, 550]);
});
