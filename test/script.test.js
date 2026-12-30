const test = require('node:test'), assert = require('node:assert/strict'), fake = require('./fake-sheet.js');
const T = (x) => ({ date: '2026-12-24', type: '매수', code: '005930', name: '삼성전자', qty: 1, price: 100, amount: 100, fee: 0, tax: 0, ...x });
const sync = (s, accounts, x = {}) => s.post({ key: s.mac, action: 'sync', accounts, ...x });

test('키가 없거나 틀리면 거절하고, iMac 키로는 읽지 못한다', () => {
  const s = fake();
  for (const [key, action] of [['', 'get'], ['x'.repeat(64), 'get'], [s.mac, 'get'], [s.mac, 'put'], [s.app, 'sync'], [undefined, 'get']]) assert.equal(s.post({ key, action }).error, 'unauthorized');
  assert.equal(s.post({ key: s.app, action: 'get' }).ok, true); assert.equal(s.app.length, 64);
});
test('저장하고 다시 읽으면 코드의 0과 글자가 그대로이고 수식은 실행되지 않는다', () => {
  const s = fake({ '005930': [183700, 1.6] }), d = s.post({ key: s.app, action: 'get' });
  const r = s.post({ key: s.app, action: 'put', revs: d.revs, tables: { holdings: [{ account: '단기', code: '005930', name: '=IMPORTXML("x")', qty: 3, avg: 100, target: null, manual: null }], trades: [{ ...T(), id: '1', account: '단기', memo: "-10% '손절'", source: '직접' }] } });
  assert.deepEqual([r.holdings[0].code, r.holdings[0].name, r.holdings[0].price, r.holdings[0].change, r.holdings[0].target], ['005930', '=IMPORTXML("x")', 183700, 1.6, null]);
  assert.deepEqual([r.trades[0].memo, r.trades[0].date], ["-10% '손절'", '2026-12-24']);
});
test('그사이 바뀐 표는 덮어쓰지 않고, 통째로 지우는 요청도 막는다', () => {
  const s = fake(), d = s.post({ key: s.app, action: 'get' });
  const two = [1, 2].map((id) => ({ ...T(), id: String(id), account: 'a', memo: '', source: '직접' }));
  const r = s.post({ key: s.app, action: 'put', revs: d.revs, tables: { trades: two } });
  assert.equal(s.post({ key: s.app, action: 'put', revs: d.revs, tables: { trades: [] } }).error, 'changed');
  assert.match(s.post({ key: s.app, action: 'put', revs: r.revs, tables: { trades: [] } }).error, /지우는/);
  assert.equal(s.post({ key: s.app, action: 'put', revs: r.revs, tables: { trades: two.slice(1) } }).trades.length, 1);
});
test('iMac이 같은 기간을 다시 보내도 늘지 않고 메모가 남는다', () => {
  const s = fake(), a = { name: '단기', from: '2026-12-01', to: '2026-12-31', trades: [T(), T(), T({ date: '2026-12-10' })], holdings: [], cash: 5 };
  assert.equal(sync(s, [a]).added, 3);
  let d = s.post({ key: s.app, action: 'get' });
  d.trades[0].memo = '이유'; s.post({ key: s.app, action: 'put', revs: d.revs, tables: { trades: d.trades } });
  assert.equal(sync(s, [a]).added, 0);
  d = s.post({ key: s.app, action: 'get' });
  assert.equal(d.trades.length, 3); assert.equal(d.trades.filter((t) => t.memo === '이유').length, 1);
  assert.deepEqual([d.accounts[0].autoFrom, d.accounts[0].cash], ['2026-12-10', 5]);
});
test('파일로 넣은 거래와 겹치면 더하지 않고, 다른 계좌와 기간 밖은 건드리지 않는다', () => {
  const s = fake(), d = s.post({ key: s.app, action: 'get' }), base = { memo: '', source: '파일' };
  s.post({ key: s.app, action: 'put', revs: d.revs, tables: { trades: [{ ...T(), ...base, id: '1', account: '단기' }, { ...T(), ...base, id: '2', account: '연금' }, { ...T({ date: '2025-01-01' }), ...base, id: '3', account: '단기' }] } });
  assert.equal(sync(s, [{ name: '단기', from: '2026-12-01', to: '2026-12-31', trades: [T(), T({ qty: 2, amount: 200 })] }]).added, 1);
  assert.equal(s.post({ key: s.app, action: 'get' }).trades.length, 4);
});
test('잔고를 바꿔도 목표 비중과 아직 안 산 목표 종목은 남고, 조회 실패한 계좌는 그대로 둔다', () => {
  const s = fake(), d = s.post({ key: s.app, action: 'get' }), h = (code, target, qty = 1) => ({ account: '연금', code, name: code, qty, avg: 1, target, manual: null });
  s.post({ key: s.app, action: 'put', revs: d.revs, tables: { holdings: [h('102110', 25), h('426020', 25, 0), h('000001', null)], accounts: [{ name: '연금', kind: '', cash: 7, band: 5 }] } });
  sync(s, [{ name: '연금', holdings: [{ code: '102110', name: 'TIGER 200', qty: 37, avg: 81340, manual: 81340 }, { code: '', name: '테마펀드', qty: 10, avg: 1, manual: 2 }], cash: 100 }]);
  let r = s.post({ key: s.app, action: 'get' });
  assert.deepEqual(r.holdings.map((x) => [x.code, x.qty, x.target]), [['102110', 37, 25], ['', 10, null], ['426020', 0, 25]]);
  sync(s, [{ name: '연금', note: '잔고 조회 실패' }]);
  r = s.post({ key: s.app, action: 'get' });
  assert.deepEqual([r.accounts[0].cash, r.accounts[0].autoNote, r.holdings.length], [100, '잔고 조회 실패', 3]);
});
test('모의투자 자료를 그대로 돌려준다', () => {
  const s = fake(); sync(s, [], { paper: { last: '2026-12-24', books: [] } });
  assert.equal(s.post({ key: s.app, action: 'get' }).paper.last, '2026-12-24');
});

test('신용으로 산 것과 현금으로 산 것은 따로 두고, 목표 비중은 현금 쪽에만 남긴다', () => {
  const s = fake(), h = (name, qty) => ({ code: '005930', name, qty, avg: 100, manual: 120 });
  sync(s, [{ name: '일반', holdings: [h('삼성전자', 3)], cash: 0 }]);
  const d = s.post({ key: s.app, action: 'get' });
  d.holdings[0].target = 100;
  assert.equal(s.post({ key: s.app, action: 'put', revs: d.revs, tables: { holdings: d.holdings } }).ok, true);
  sync(s, [{ name: '일반', holdings: [h('삼성전자 (신용)', 2), h('삼성전자', 3), { code: '', name: '신용으로 빌린 돈', qty: -1, avg: 150, manual: 150 }], cash: 0 }]);
  assert.deepEqual(s.post({ key: s.app, action: 'get' }).holdings.map((x) => [x.name, x.qty, x.target]), [['삼성전자 (신용)', 2, null], ['삼성전자', 3, 100], ['신용으로 빌린 돈', -1, null]]);
});

test('자동매매 상태와 시작·정지', () => {
  const s = fake(), beat = (status = { state: 'on' }) => s.post({ key: s.mac, action: 'beat', status });
  assert.equal(s.post({ key: s.app, action: 'get' }).bot, null);
  assert.equal(beat().command, null);
  // iMac 키로는 요청을 만들 수 없고, 앱 키로는 상태를 꾸밀 수 없다
  assert.equal(s.post({ key: s.mac, action: 'command', act: 'start' }).error, 'unauthorized');
  assert.equal(s.post({ key: s.mac, action: 'bot' }).error, 'unauthorized');
  assert.equal(s.post({ key: s.app, action: 'beat', status: {} }).error, 'unauthorized');
  assert.equal(s.post({ key: s.app, action: 'command', act: 'real-on' }).ok, false);
  const sent = s.post({ key: s.app, action: 'command', act: 'stop' });
  assert.equal(sent.bot.waiting.act, 'stop');
  const c = beat().command;
  assert.equal(c.act, 'stop'); assert.ok(c.age >= 0 && c.age < 5);
  beat({ state: 'stop', done: { id: c.id } });
  const b = s.post({ key: s.app, action: 'bot' }).bot;
  assert.equal(b.waiting, null); assert.equal(b.status.state, 'stop'); assert.ok(b.age < 5);
});

test('이름에 신용 표시가 붙어 다시 와도 두 번 적지 않고 메모를 지킨다', () => {
  const s = fake(), t = (name, x) => ({ date: '2026-12-01', type: '매수', code: '005930', name, qty: 1, price: 100, amount: 100, fee: 0, tax: 0, ...x });
  const go = (list) => s.post({ key: s.mac, action: 'sync', accounts: [{ name: '일반', trades: list, from: '2026-01-01', to: '2026-12-30' }] }), get = () => s.post({ key: s.app, action: 'get' });
  go([t('삼성전자'), t('', { type: '이자', code: '', qty: 0, amount: -5 })]);
  const d = get(); s.post({ key: s.app, action: 'put', revs: d.revs, tables: { trades: d.trades.map((x) => (x.code ? { ...x, memo: '적어 둔 말' } : x)) } });
  assert.equal(go([t('삼성전자 (신용)'), t('', { type: '이자', code: '', qty: 0, amount: -5 })]).added, 0);
  assert.deepEqual(get().trades.map((x) => [x.name, x.memo]), [['삼성전자 (신용)', '적어 둔 말'], ['', '']]);
});
