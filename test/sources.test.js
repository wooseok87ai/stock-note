const test = require('node:test'), assert = require('node:assert/strict'), S = require('../lib/sources.js'), fake = require('./fake-sheet.js');
const T = (x) => ({ date: '2027-06-28', account: '연금', type: '매수', code: '446720', name: 'SOL 미국배당다우존스', qty: 3, price: 100, amount: 300, memo: '', source: '파일', ...x });
const hand = { name: '연금', autoAt: '' }, auto = { name: '연금', autoAt: '2027-07-01 19:30' };

test('자료 상태: 파일은 35일이 지나면 새로 넣을 때이고, 직접 적은 거래는 파일을 확인한 날로 치지 않는다', () => {
  const s = (a, t, x) => S.state(a, t, { today: '2027-08-05', ...x });
  assert.deepEqual([s(hand, [T()]).way, s(hand, [T()]).due, s(hand, [T()], { seen: '2027-07-31' }).due, s(hand, [T()], { steady: true }).due], ['file', true, false, false]);
  const r = s(hand, [T(), T({ date: '2027-07-30', source: '직접' })], { later: { 연금: '나무증권' } });
  assert.deepEqual([r.last, r.at, r.later], ['2027-06-28', '2027-06-28', '나무증권']);
  assert.equal(s(hand, [T({ source: '직접' })]).way, 'hand');
  assert.ok(s(auto, []).bad && !s({ ...auto, autoAt: '2027-08-04 19:30' }, []).bad);
});
test('파일의 계좌를 겹치는 거래로 찾고, 겹치지 않거나 뚜렷하지 않으면 묻는다', () => {
  const accounts = [{ name: 'A' }, { name: 'B' }], put = { type: '입금', code: '', name: '', qty: 0, price: 0, amount: 500000 };
  const old = [T({ account: 'A' }), T({ account: 'B', code: '360750', name: 'TIGER 미국S&P500' }), T({ account: 'A', ...put }), T({ account: 'B', ...put })];
  const g = (list) => S.guess(list.map((t) => ({ ...t, account: '?' })), accounts, old);
  assert.equal(g([T(), T({ date: '2027-07-28', qty: 1, amount: 100 })]), 'A');
  assert.equal(g([T({ date: '2027-07-28', code: '360750', name: 'TIGER 미국S&P500' })]), '');
  assert.equal(g([T(put)]), '');
  assert.equal(g([T({ date: '2027-07-28', code: '005930', name: '삼성전자' })]), '');
});
test('자동으로 바뀐 계좌에서 겹친 거래만 빼고 메모를 옮긴다', () => {
  const put = { type: '입금', code: '', qty: 0, price: 0, amount: 500000 }, A = { source: '자동', date: '2027-07-01' };
  const all = [T({ id: 1, source: '직접', date: '2027-06-29', memo: '이유' }), T({ id: 2, ...A }), T({ id: 3, ...put, name: '', source: '직접' }), T({ id: 4, ...put, name: '이체입금', ...A }),
    T({ id: 5, source: '직접', date: '2027-06-29' }), T({ id: 6, source: '파일' }), T({ id: 7, source: '직접', date: '2027-05-01' }), T({ id: 8, account: '다른', source: '직접', date: '2027-06-29' })];
  const out = S.tidy([auto, { name: '다른', autoAt: '' }], all);
  assert.deepEqual(out.map((t) => t.id), [2, 4, 5, 6, 7, 8]);      // 하나에 하나씩만 짝짓고, 날짜가 다른 파일 거래는 다른 거래로 본다
  assert.equal(out[0].memo, '이유');
  assert.deepEqual(S.doubled([hand], all), []);
});
test('파일로 넣던 계좌를 이어받으면 목표 비중, 종류, 옛 거래가 그대로이고 겹친 것은 정리할 수 있다', () => {
  const s = fake(), d = s.post({ key: s.app, action: 'get' }), kind = '연금저축, 소유 공동, 원금 800원 2027-06-28, 파일 2027-06-30';
  s.post({ key: s.app, action: 'put', revs: d.revs, tables: { accounts: [{ name: '연금', kind, cash: 1, band: 5 }], holdings: [{ account: '연금', code: '446720', name: 'SOL 미국배당다우존스', qty: 3, avg: 100, target: 100, manual: null }],
    trades: [T({ id: '1' }), T({ id: '2', source: '직접', date: '2027-06-30', qty: 1, amount: 100 })] } });
  s.post({ key: s.mac, action: 'sync', accounts: [{ name: '연금', from: '2027-06-29', to: '2027-07-03', trades: [T({ date: '2027-07-02', qty: 1, amount: 100 })], holdings: [{ code: '446720', name: 'SOL 미국배당다우존스', qty: 4, avg: 100, manual: 110 }], cash: 9 }] });
  const r = s.post({ key: s.app, action: 'get' });
  assert.deepEqual([r.accounts.length, r.accounts[0].kind, r.holdings[0].qty, r.holdings[0].target, r.trades.length], [1, kind, 4, 100, 3]);
  assert.deepEqual(S.tidy(r.accounts, r.trades).map((t) => [t.date, t.source]), [['2027-06-28', '파일'], ['2027-07-02', '자동']]);
});
