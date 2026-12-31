const test = require('node:test'), assert = require('node:assert/strict'), S = require('../lib/savings.js');
const D = { ok: true, generatedAt: '2026-12-31T10:00:00', users: [{ name: '가나' }, { name: '다라' }, { name: '공동' }], ledger: { secret: 1 }, invest: { accounts: [{ name: '투자', value: 5 }] },
  savings: [{ name: '적금 1', kind: '적금', owner: '다라', rate: 0.045, balance: 1000, target: 5000 }, { name: '예금', kind: '예금', owner: '공동', rate: null, balance: '2000', target: 0 }, { name: '', balance: 3 }] };
test('가계부 자료에서 예적금만 남기고 나머지는 버린다', () => {
  const r = S.pick(D);
  assert.deepEqual(Object.keys(r), ['at', 'people', 'items']);
  assert.deepEqual(r.people, ['가나', '다라']);
  assert.deepEqual(r.items.map((x) => [x.name, x.balance, x.rate]), [['적금 1', 1000, 0.045], ['예금', 2000, null]]);
  assert.deepEqual(S.pick({ ok: true }), { at: '', people: [], items: [] });
});
test('가계부의 이름을 나, 아내, 공동으로 나눈다', () => assert.deepEqual(['가나', '다라', '공동', '부부', ''].map((n) => S.ownerOf(n, '가나')), ['나', '아내', '공동', '공동', '공동']));
