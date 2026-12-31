const test = require('node:test'), assert = require('node:assert/strict'), S = require('../lib/savings.js');
const D = { ok: true, generatedAt: '2026-12-31T10:00:00', users: [{ name: '가나' }, { name: '다라' }, { name: '공동' }], ledger: { secret: 1, lastDate: '2026-11-30' }, invest: { accounts: [{ name: '투자', principal: 5, value: 6 }] },
  savings: [{ name: '적금 1', kind: '적금', owner: '다라', rate: 0.045, balance: 1000, target: 5000 }, { name: '예금', kind: '예금', owner: '공동', rate: null, balance: '2000', target: 0 }, { name: '', kind: '예금', balance: 3 }, { name: '연금', kind: '연금저축', owner: '다라', balance: 7 }, { name: '퇴직연금', kind: 'IRP', owner: '가나', balance: 8 }, { name: '보험', kind: '저축보험', owner: '가나', balance: 9 }] };
test('가계부 자료에서 예금과 적금만 남기고 연금과 나머지는 버린다', () => {
  const r = S.pick(D);
  assert.deepEqual(Object.keys(r), ['at', 'people', 'items', 'paid', 'last']);
  assert.deepEqual([r.paid, r.last], [[{ name: '투자', sum: 5 }], '2026-11-30']);
  assert.deepEqual(r.people, ['가나', '다라']);
  assert.deepEqual(r.items.map((x) => [x.name, x.balance, x.rate]), [['적금 1', 1000, 0.045], ['예금', 2000, null]]);
  assert.deepEqual(S.pick({ ok: true }), { at: '', people: [], items: [], paid: [], last: '' });
});
test('새해에 가계부 조회 연도를 아직 안 바꿨으면 기준일까지만 적힌 것으로 본다', () => {
  const at = (lastDate, baseDate) => S.pick({ ...D, baseDate, ledger: { lastDate } }).last;
  assert.deepEqual([at('2027-01-31', '2026-12-31'), at('2026-11-30', '2026-12-31'), at('2027-01-31', '2027-02-03'), at('2027-01-31')], ['2026-12-31', '2026-11-30', '2027-01-31', '2027-01-31']);
  const jan = { put: 1150000, book: 1000000, today: '2027-02-01', flows: [{ date: '2027-01-27', sum: 150000 }] };
  assert.equal(S.compare({ ...jan, last: '2027-01-31' }).state, 'check');
  assert.equal(S.compare({ ...jan, last: at('2027-01-31', '2026-12-31') }).state, 'wait');
});
test('가계부의 이름을 나, 아내, 공동으로 나눈다', () => assert.deepEqual(['가나', '다라', '공동', '부부', ''].map((n) => S.ownerOf(n, '가나')), ['나', '아내', '공동', '공동', '공동']));
test('가계부와 폴리오의 원금을 견준다', () => {
  const f = [{ date: '2026-10-27', sum: 150000 }, { date: '2026-11-27', sum: 150000 }, { date: '2026-12-24', sum: 150000 }];
  const c = (put, book, last, today, flows = f) => S.compare({ put, book, last, today, flows }).state;
  assert.equal(c(1000040, 1000000, '2026-11-30', '2026-12-31'), 'same');            // 몇십 원은 무시
  assert.equal(c(1150000, 1000000, '2026-11-30', '2026-12-31'), 'wait');            // 12월을 아직 안 적음
  assert.equal(c(1150000, 1000000, '2026-12-31', '2027-01-02'), 'check');           // 12월을 적었는데 빠짐
  assert.equal(c(1150000, 1000000, '2027-01-15', '2027-01-20'), 'check');
  assert.equal(c(1300000, 1000000, '2026-12-20', '2026-12-31'), 'check');           // 11월분부터 빠짐
  assert.equal(c(1000000, 2000000, '2026-12-31', '2027-01-04'), 'wait');            // 말일로 적고 다음 달 초에 넣음
  assert.equal(c(1000000, 2000000, '2026-12-31', '2027-01-11'), 'check');
  assert.equal(c(1000000, 2000000, '2027-01-05', '2027-01-08'), 'wait');
  assert.equal(c(1070000, 1000000, '2026-11-30', '2026-12-31'), 'check');           // 어느 입금으로도 설명되지 않음
  assert.equal(c(900000, 1000000, '2026-12-10', '2026-12-15', [{ date: '2026-12-12', sum: -100000 }]), 'wait');   // 찾은 돈
  assert.equal(c(900000, 1000000, '', '2026-12-15'), 'check');
  assert.deepEqual([c(44364653, 44391946, '2026-11-30', '2027-01-01', []), c(44141955, 44391946, '2026-11-30', '2027-01-01', [])], ['same', 'check']);   // 환율로 생긴 0.1% 안의 차이
});
