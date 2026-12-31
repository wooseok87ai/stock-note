const test = require('node:test'), assert = require('node:assert/strict');
const L = require('../lib/ledger.js');
const T = (date, type, qty, price, x = {}) => ({ date, account: '단기', type, code: '005930', name: '삼성전자', qty, price, amount: qty * price, fee: 0, tax: 0, ...x });

test('이동평균 원가와 수수료, 세금으로 실현 손익을 구한다', () => {
  const { rows, positions } = L.build([T('2026-01-02', '매수', 10, 100, { fee: 10 }), T('2026-01-03', '매수', 10, 200), T('2026-01-05', '매도', 10, 300, { fee: 5, tax: 6 })]);
  assert.equal(rows[2].pnl, 3000 - 11 - 1505);
  assert.equal(positions[0].qty, 10); assert.equal(positions[0].cost, 1505);
});
test('산 기록이 모자라면 손익을 지어내지 않는다', () => {
  const { rows } = L.build([T('2026-01-02', '매수', 5, 100), T('2026-01-03', '매도', 10, 200)]);
  assert.equal(rows[1].pnl, null);
  const s = L.summarize(rows); assert.equal(s.unknown, 1); assert.equal(s.pnl, 0);
});
test('원가 없는 입고 뒤의 매도도 모름으로 둔다', () => {
  const { rows } = L.build([T('2026-01-02', '입고', 5, 0), T('2026-01-03', '매도', 5, 200)]);
  assert.equal(rows[1].pnl, null);
});
test('순서가 뒤섞여도 날짜순으로, 같은 날은 매수부터 계산한다', () => {
  const { rows } = L.build([T('2026-01-03', '매도', 1, 120), T('2026-01-03', '매수', 1, 100)]);
  assert.equal(rows[1].pnl, 20);
});
test('계좌가 다르면 원가를 섞지 않는다', () => {
  const { rows } = L.build([T('2026-01-02', '매수', 1, 100, { account: '연금' }), T('2026-01-03', '매도', 1, 120)]);
  assert.equal(rows[1].pnl, null);
});
test('이름만 있는 줄도 같은 종목으로 묶는다', () => {
  const { rows } = L.build([T('2026-01-02', '매수', 1, 100, { code: '' }), T('2026-01-03', '매도', 1, 120)]);
  assert.equal(rows[1].pnl, 20);
});
test('같은 파일을 두 번 넣어도 늘지 않고, 똑같은 체결 두 건은 둘 다 남는다', () => {
  const file = [T('2026-01-02', '매수', 1, 100), T('2026-01-02', '매수', 1, 100)];
  assert.equal(L.onlyNew([], file).length, 2);
  assert.equal(L.onlyNew(file, file).length, 0);
  assert.equal(L.onlyNew(file.slice(1), file).length, 1);
});
test('오늘 손익과 평가 손익', () => {
  const v = L.valueOf({ qty: 10, avg: 90, price: 110, change: 10 });
  assert.equal(Math.round(v.today), 100); assert.equal(v.gain, 200);
  assert.equal(L.valueOf({ qty: 1, avg: 90, price: null, manual: 0 }).value, null);
  assert.equal(L.valueOf({ qty: 2, avg: 0, price: null, manual: 50 }).value, 100);
});
test('이동평균선', () => {
  const m = L.market(Array.from({ length: 210 }, (_, i) => ({ date: String(1000 + i), close: i + 1 })));
  assert.equal(m.last.ma60, (151 + 210) / 2); assert.equal(m.last.ma200, (11 + 210) / 2); assert.equal(m.rows[198].ma200, null);
});

test('받은 이자와 낸 신용 이자를 나눠 센다', () => {
  const t = (type, amount, tax = 0) => ({ date: '2026-12-01', account: '일반', type, amount, tax });
  const s = L.summarize([t('배당', 100, 15), t('이자', 30), t('이자', -500)]);
  assert.deepEqual([s.dividend, s.interest, s.paid, s.total], [85, 30, 500, -385]);
});

test('누적 손익은 날짜순으로 쌓이고, 마지막 값은 전체 합계와 같다', () => {
  const { rows } = L.build([T('2025-12-30', '매도', 1, 130), T('2025-01-02', '매수', 2, 100), T('2026-02-01', '매도', 1, 90), { ...T('2026-02-01', '배당', 0, 0), amount: 5 }]);
  const g = L.growth([...rows].reverse());
  assert.deepEqual(g, [{ date: '2025-12-30', day: 30, total: 30 }, { date: '2026-02-01', day: -5, total: 25 }]);
  assert.equal(g.at(-1).total, L.summarize(rows).total);
});

test('입출금은 계좌 사이 이동과 청약금을 따로 센다', () => {
  const t = (type, name, amount) => ({ date: '2026-12-01', account: '일반', type, name, amount });
  const f = L.flows([t('입금', '이체입금', 100), t('출금', '은행이체출금', 30), t('출금', '대체출금', 50), t('입금', '공모주환불금', 9), t('입금', '', 7), t('매수', '삼성전자', 5)]);
  assert.deepEqual([f.cash, f.moved, f.offer, f.list.length], [{ in: 107, out: 30 }, { in: 0, out: 50 }, { in: 9, out: 0 }, 5]);
});

test('신용으로 사고판 것은 표시만 따로 두고 같은 종목으로 계산한다', () => {
  const lent = (t) => ({ ...t, code: '005930', name: '삼성전자 (신용)' }), own = (t) => ({ ...t, code: '005930', name: '삼성전자' });
  const { rows, positions } = L.build([lent(T('2026-01-02', '매수', 2, 100)), own(T('2026-01-03', '매수', 2, 200)), lent(T('2026-01-04', '매도', 1, 180))]);
  assert.deepEqual(rows.map((r) => [r.name, !!r.credit]), [['삼성전자', true], ['삼성전자', false], ['삼성전자', true]]);
  assert.deepEqual([rows[2].pnl, positions.length, positions[0].name], [30, 1, '삼성전자']);
});
test('매달 돈을 보통 며칠에 넣는지 본다', () => {
  const d = (...l) => l.map((date) => ({ date }));
  assert.equal(L.payDay(d('2026-09-28', '2026-10-27', '2026-11-27', '2026-12-24'), '2026-12'), 27);
  assert.equal(L.payDay(d('2026-11-27', '2026-11-05'), '2026-12'), 5);
  assert.equal(L.payDay(d('2026-12-24'), '2026-12'), 1);
  assert.equal(L.payDay([], '2026-12'), 1);
});
test('직접 적은 거래를 수량, 평균 단가, 현금에 반영하고 되돌린다', () => {
  const A = [{ name: '단기', cash: 1000 }, { name: '자동', cash: 5, autoAt: '2026-12-31' }], H = [{ account: '단기', code: '005930', name: '삼성전자', qty: 10, avg: 100, target: 50 }];
  const go = (gone, come, a = A, h = H) => L.settle(a, h, gone, come), see = (r) => [r.accounts[0].cash, ...r.holdings.map((h) => [h.qty, h.avg]).flat()];
  const pay = { date: '2027-01-04', account: '단기', type: '입금', amount: 500 }, buy = T('2027-01-04', '매수', 5, 130, { fee: 1 }), sell = T('2027-01-04', '매도', 4, 120, { tax: 2 });
  assert.deepEqual(see(go([], [pay])), [1500, 10, 100]);
  const b = go([], [buy]); assert.deepEqual(see(b), [349, 15, 110]);
  assert.deepEqual(see(go([buy], [], b.accounts, b.holdings)), [1000, 10, 100]);                          // 지우면 처음으로
  assert.deepEqual(see(go([buy], [{ ...buy, qty: 2, amount: 260 }], b.accounts, b.holdings)), [739, 12, 105]);
  const s = go([], [sell]); assert.deepEqual(see(s), [1478, 6, 100]);
  assert.deepEqual(see(go([sell], [], s.accounts, s.holdings)), [1000, 10, 100]);
  const all = go([], [{ ...sell, qty: 10 }]); assert.deepEqual(see(go([{ ...sell, qty: 10 }], [{ ...sell, qty: 9 }], all.accounts, all.holdings)).slice(1), [1, 100]);
  assert.throws(() => go([], [{ ...sell, qty: 11 }]), /수량이 1만큼/);
  assert.throws(() => go([], [T('2027-01-04', '매수', 10, 101)]), /현금이 10원/);
  const n = go([], [T('2027-01-04', '매수', 1, 50, { code: '102110', name: 'TIGER 200' })]); assert.deepEqual([n.holdings.length, n.holdings[1].qty, n.holdings[1].avg], [2, 1, 50]);
  assert.equal(go([T('2027-01-04', '매수', 1, 50, { code: '102110', name: 'TIGER 200' })], [], n.accounts, n.holdings).holdings.length, 2);   // 원래 있던 줄은 남긴다
  assert.deepEqual(go([], [{ ...pay, account: '자동' }]), { accounts: A, holdings: H });                    // iMac이 읽는 계좌는 그대로
  assert.equal(H[0].qty, 10);
});
