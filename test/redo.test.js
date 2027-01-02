const test = require('node:test'), assert = require('node:assert/strict'), fake = require('./fake-sheet.js'), L = require('../lib/ledger.js');
const day = (n) => new Date(Date.now() + n * 864e5 + 9 * 3600e3).toISOString().slice(0, 10);
const T = (date, type, o) => ({ id: type + date + (o.code || o.name || '') + (o.amount || ''), date, account: '연금', type, code: '', name: '', qty: 0, price: 0, amount: 0, fee: 0, tax: 0, memo: '', source: '파일', ...o });
// 0일에 100주와 현금 1,000원으로 시작해 날마다 적히고, 10일에 있던 거래를 20일에 넣는다
function world({ late, closes = true, holdings, trades = [] } = {}) {
  const clock = { shift: 0 }, quotes = { 111111: [100, 0], '0022B0': [50, 0] }, history = closes ? { 111111: [], '0022B0': [] } : {};
  for (let i = -20; i <= 25; i++) if (closes) { history[111111].push([day(i), 100 + i]); history['0022B0'].push([day(i), 50]); }
  const s = fake(quotes, clock, history), key = s.app, get = () => s.post({ key, action: 'get' });
  const put = (tables) => { const d = get(); const r = s.post({ key, action: 'put', revs: d.revs, tables }); assert.equal(r.ok, true, r.error); return r; };
  const first = [T(day(-5), '입금', { amount: 11000 }), T(day(-5), '매수', { code: '111111', name: '가', qty: 100, price: 100, amount: 10000 }), ...trades];
  put({ accounts: [{ name: '연금', kind: '연금저축', cash: 1000, band: 5, autoFrom: '', autoAt: '', autoNote: '' }], holdings: [{ account: '연금', code: '111111', name: '가', qty: 100, avg: 100 }], trades: first });
  for (let i = 1; i <= 20; i++) { clock.shift = i * 864e5; quotes[111111] = [100 + i, 0]; for (const r of s.sheets.get('보유').cells.slice(1)) if (r[1] === '111111') r[7] = 100 + i; get(); }
  const rows = () => Object.fromEntries(s.sheets.get('자산기록').cells.slice(1).map((r) => [r[0], r[2]])), old = () => Object.fromEntries(s.sheets.get('자산기록').cells.slice(1).filter((r) => r[3]).map((r) => [r[0], r[3]]));
  return { s, put, get, rows, old, first, clock };
}
const NEW = [T(day(10), '입금', { amount: 5000 }), T(day(11), '매수', { code: '0022B0', name: '나', qty: 80, price: 50, amount: 4000, fee: 10 }), T(day(12), '매도', { code: '111111', name: '가', qty: 40, price: 112, amount: 4480, tax: 5 })];
const after = (w, more = NEW) => { const d = w.get(), x = L.settle(d.accounts, d.holdings, [], more); return { trades: [...d.trades, ...more], accounts: x.accounts, holdings: x.holdings }; };

test('늦게 넣은 거래로 그 사이 기록만 그날 종가로 다시 계산한다', () => {
  const w = world(), was = w.rows(), r = w.put(after(w)), now = w.rows();
  assert.equal(now[day(9)], was[day(9)]);                                   // 거래 전은 그대로
  assert.equal(now[day(10)], was[day(10)] + 5000);                          // 입금만
  assert.equal(now[day(11)], was[day(11)] + 5000 - 4010 + 4000);            // 매수는 수수료만큼 줄 뿐
  assert.equal(now[day(15)], 60 * 115 + 80 * 50 + (1000 + 5000 - 4010 + 4475)); // 그날 제때 넣었으면 적혔을 값
  assert.equal(now[day(20)], 60 * 120 + 80 * 50 + 6465);
  assert.equal(w.old()[day(15)], String(was[day(15)])); assert.equal(w.old()[day(20)], undefined);
  assert.equal(r.redone.days, 10); assert.deepEqual(r.redone.accounts, ['연금']);
  assert.equal(w.get().redone, undefined); assert.deepEqual(w.rows(), now);  // 두 번 더하지 않는다
});
test('두 번에 나눠 늦게 넣어도 한 번에 넣은 것과 같다', () => {
  const a = world(), b = world(); a.put(after(a)); b.put(after(b, NEW.slice(0, 1))); b.put(after(b, NEW.slice(1)));
  assert.deepEqual(a.rows(), b.rows()); assert.match(b.old()[day(15)], /^\d+, \d+$/);
});
test('종가를 못 받으면 미뤄 두고, 끝내 못 받으면 거래한 가격을 쓴다', () => {
  const w = world({ closes: false }), was = w.rows(); w.put(after(w)); assert.deepEqual([w.rows()[day(15)]], [was[day(15)]]);
  for (let i = 0; i < 6; i++) w.get();
  assert.equal(w.rows()[day(15)], was[day(15)] + 5465 + 80 * 50 - 40 * 112);
});
test('겹친 거래를 지우거나 메모만 고치거나 수량을 따로 고친 것은 지난 기록을 바꾸지 않는다', () => {
  const dup = T(day(-2), '입금', { amount: 700 }), w = world({ trades: [dup] }), was = w.rows(), d = w.get();
  w.put({ trades: d.trades.filter((t) => t.amount !== 700) }); assert.deepEqual(w.rows(), was);
  w.put({ trades: w.get().trades.map((t) => ({ ...t, memo: 'x' })) }); assert.deepEqual(w.rows(), was);
  w.put({ trades: [...w.get().trades, NEW[0]] }); assert.deepEqual(w.rows(), was);     // 현금에 이미 들어 있던 입금을 뒤늦게 기록만 함
});
test('iMac이 읽는 계좌는 건드리지 않는다', () => {
  const w = world(), was = w.rows(), x = after(w); w.put({ ...x, accounts: x.accounts.map((a) => ({ ...a, autoAt: '2027-01-01 18:00' })) });
  const now = w.rows(); delete was[day(20)]; delete now[day(20)]; assert.deepEqual(now, was);
});
