const test = require('node:test'), assert = require('node:assert/strict');
const I = require('../lib/importer.js'), XLSX = require('../vendor/xlsx.full.min.js');
const read = (table, acc = '단기') => { const f = I.detect(table); return I.parse(table, f, acc); };

test('한 줄 표: 제목 줄과 합계 줄, 계좌번호 칸을 건너뛴다', () => {
  const r = read([['계좌번호', '123-45-678901'], ['거래일자', '계좌번호', '거래구분', '종목명', '종목코드', '수량', '단가', '거래금액', '수수료', '거래세', '농특세'],
    ['2026.12.24', '123-45-678901', 'KOSPI매도', '삼성전자', 'A005930', '10', '183,700', '1,837,000', '183', '900', '2,755'],
    ['2026.12.01', '123-45-678901', 'KOSPI매수', '삼성전자', '5930', '10', '170,000', '1,700,000', '170', '', ''],
    ['합계', '', '', '', '', '', '', '3,537,000', '353', '', '']]);
  assert.deepEqual(r.trades.map((t) => [t.date, t.type, t.code, t.qty, t.price, t.tax]), [['2026-12-01', '매수', '005930', 10, 170000, 0], ['2026-12-24', '매도', '005930', 10, 183700, 3655]]);
  assert.equal(r.skipped.date, 1);
  assert.ok(!JSON.stringify(r).includes('678901'));
});
test('두 줄짜리 표', () => {
  const r = read([['거래일자', '거래유형', '종목명', '수량', '거래금액', '수수료'], ['', '적요', '종목코드', '단가', '정산금액', '세금'],
    ['20261224', '주식매수', 'TIGER 200', '37', '3,009,580', '300'], ['', '현금매수', '102110', '81,340', '3,009,880', '0'],
    ['20261226', '배당금', 'TIGER 200', '0', '10,000', '0'], ['', 'ETF분배금입금', '102110', '0', '8,460', '1,540']]);
  assert.deepEqual(r.trades.map((t) => [t.date, t.type, t.code, t.qty, t.price, t.amount, t.tax]),
    [['2026-12-24', '매수', '102110', 37, 81340, 3009580, 0], ['2026-12-26', '배당', '102110', 0, 0, 10000, 1540]]);
});
test('입출금 상대 이름은 남기지 않고, 취소와 외화는 뺀다', () => {
  const r = read([['일자', '구분', '종목명', '수량', '단가', '금액', '통화'], ['2026-12-01', '이체입금', '홍길동', '', '', '2,000,000', 'KRW'],
    ['2026-12-02', '매수취소', '삼성전자', '1', '1', '1', 'KRW'], ['2026-12-03', '매수', 'APPLE', '1', '200', '200', 'USD']]);
  assert.equal(r.trades.length, 1); assert.equal(r.trades[0].name, ''); assert.deepEqual([r.skipped.cancelled, r.skipped.foreign], [1, 1]);
});
test('정산금액만 있으면 거래금액을 되돌려 구한다', () => {
  const r = read([['거래일', '구분', '종목명', '수량', '정산금액', '수수료', '세금'], ['2026-12-01', '매도', '가', '10', '990', '4', '6']]);
  assert.equal(r.trades[0].amount, 1000); assert.equal(r.trades[0].price, 100);
});
test('머리글이 없으면 null', () => assert.equal(I.detect([['가', '나'], ['1', '2']]), null));
test('엑셀, 속이 HTML인 xls, EUC-KR CSV를 읽는다', () => {
  const rows = [['거래일자', '거래구분', '종목명', '종목코드', '수량', '단가', '거래금액'], ['2026-12-24', '매수', '삼성전자', '005930', 3, 183700, 551100]];
  for (const bookType of ['xlsx', 'xls', 'csv', 'html']) {
    const wb = XLSX.utils.book_new(); XLSX.utils.book_append_sheet(wb, XLSX.utils.aoa_to_sheet(rows), 'S');
    const bytes = new Uint8Array(XLSX.write(wb, { type: 'buffer', bookType }));
    const f = I.fromFile(XLSX, bytes, bookType === 'csv' ? 'a.csv' : 'a.xls');
    const t = I.parse(f.table, f.found, 'a').trades[0];
    assert.deepEqual([t.date, t.type, t.name, t.code, t.qty, t.price], ['2026-12-24', '매수', '삼성전자', '005930', 3, 183700], bookType);
  }
  const euc = new Uint8Array([...Buffer.from('b0c5b7a1c0cfc0da2cb1b8bad02cc1beb8f1b8ed2cbcf6b7ae2cb4dcb0a10a', 'hex'), ...Buffer.from('2026-12-24,'), 0xb8, 0xc5, 0xbc, 0xf6, ...Buffer.from(',ABC,5,100\n')]);
  const f = I.fromFile(XLSX, euc, 'a.csv');
  assert.equal(I.parse(f.table, f.found, 'a').trades[0].type, '매수');
  const wb = XLSX.utils.book_new(), ws = XLSX.utils.aoa_to_sheet(rows); ws.A2 = { t: 'n', v: 46380, z: 'm/d/yy' };
  XLSX.utils.book_append_sheet(wb, ws, 'S');
  const g = I.fromFile(XLSX, new Uint8Array(XLSX.write(wb, { type: 'buffer', bookType: 'xlsx' })), 'a.xlsx');
  assert.equal(I.parse(g.table, g.found, 'a').trades[0].date, '2026-12-24');
});

test('빌린 돈에 낸 이자는 비용으로 센다', () => {
  const table = [['거래일자', '적요', '거래금액'], ['2026-12-01', '신용이자', '500'], ['2026-12-02', '예탁금이용료', '30']];
  const { trades } = I.parse(table, I.detect(table), '일반');
  assert.deepEqual(trades.map((t) => [t.type, t.amount]), [['이자', -500], ['이자', 30]]);
});

test('붙여넣은 글에서 코드, 이름, 비중을 읽는다', () => {
  assert.deepEqual(I.targets('지금 종목이 486450\tSOL 미국A 25%\n0023A0\tSOL 양자TOP10 15%0015B0\tKoAct 나스닥액티브30%\n434060\tKODEX TDF2050액티브30% 이렇게'),
    [{ code: '486450', name: 'SOL 미국A', target: 25 }, { code: '0023A0', name: 'SOL 양자TOP10', target: 15 }, { code: '0015B0', name: 'KoAct 나스닥액티브', target: 30 }, { code: '434060', name: 'KODEX TDF2050액티브', target: 30 }]);
});
test('붙여넣은 글의 가격은 버린다', () => {
  assert.deepEqual(I.targets('446720\tSOL 미국배당다우존스\t₩13,480\t20%\n200250\tKIWOOM 인도Nifty50(합성)\t₩22,325\t10%'),
    [{ code: '446720', name: 'SOL 미국배당다우존스', target: 20 }, { code: '200250', name: 'KIWOOM 인도Nifty50(합성)', target: 10 }]);
});

test('계좌 칸이 있는 표는 계좌마다 나누어 읽고, 고르지 않은 계좌는 뺀다', () => {
  const table = I.fromText('거래일자\t계좌\t거래구분\t종목코드\t종목명\t수량\t단가\t일지 메모\n2025-01-02\t가\t매수\t005930\t삼성전자\t3\t100\t옛 기록\n2025-01-03\t나\t매도\t005930\t삼성전자\t1\t110\t\n2025-01-04\t다\t매수\t005930\t삼성전자\t1\t110\t'), found = I.detect(table);
  assert.deepEqual(I.accountsIn(table, found), ['가', '나', '다']);
  const r = I.parse(table, found, (x) => ({ 가: 'A', 나: 'B' }[x] || ''));
  assert.deepEqual(r.trades.map((t) => [t.account, t.type, t.qty, t.memo]), [['A', '매수', 3, '옛 기록'], ['B', '매도', 1, '']]);
  assert.equal(r.skipped.other, 1);
  assert.equal(I.parse(table, found, '한 계좌').trades.length, 3);
});

test('나무Max 거래내역은 끝까지 맞으면 수량, 현금, 원금까지 구한다', () => {
  const L = require('../lib/ledger.js'), head = '거래일자\t종목한글명\t종목코드\t거래수량\t거래단가\t거래금액\t정산금액\t거래후예수금\t거래발생수수료\t세금합계\t적요코드한글약명\t실거래일자';
  const lines = ['20250110\t삼성전자\t005930\t2\t120\t240\t238\t541\t1\t1\t코스피매도\t20250110', '20250110\t삼성전자\t005930\t0\t0\t4\t4\t303\t0\t0\tETF분배금입금\t20250110',
    '20250103\t삼성전자\t005930\t7\t100\t700\t701\t299\t1\t0\t코스피매수\t20250103', '20250102\t\t\t0\t0\t1000\t1000\t1000\t0\t0\t이체입금\t20250102'];
  const read = (l) => { const t = I.fromText([head, ...l].join('\n')); return I.parse(t, I.detect(t), '가'); };
  for (const l of [lines, [...lines].reverse()]) {
    const r = read(l);
    assert.deepEqual(r.trades.map((t) => t.type), ['입금', '매수', '배당', '매도']);
    assert.deepEqual(L.closing(r.trades, r.balances.가), { positions: [{ code: '005930', name: '삼성전자', qty: 5, avg: 100.14, last: 120 }], cash: 541, paid: 1000, last: '2025-01-10' });
  }
  const cut = read(lines.slice(0, 3));      // 앞부분이 빠진 파일
  assert.equal(L.closing(cut.trades, cut.balances.가), null);
});

test('코드가 없는 펀드는 이름으로 묶고 마지막 기준가를 돌려준다', () => {
  const L = require('../lib/ledger.js'), t = I.fromText(['매매일자\t거래구분\t종목명\t수량\t단가\t거래금액\t거래후예수금\t목표비중(%)', '2026-01-02\t입금\t\t\t\t30000\t30000', '2026-01-05\t매수\t가 펀드\t10\t1000\t10000\t20000',
    '2026-01-05\t매수\t나 펀드\t10\t1500\t15000\t5000\t60', '2026-02-05\t매수\t가 펀드\t0.5\t\t\t5000'].join('\n')), r = I.parse(t, I.detect(t), '연금');
  assert.deepEqual(L.closing(r.trades, r.balances.연금).positions.map((p) => [p.name, p.qty, p.avg, p.last]), [['가 펀드', 10.5, 952.38, 1000], ['나 펀드', 10, 1500, 1500]]);
  assert.deepEqual(r.targets, { 연금: { '나 펀드': 60 } });
  assert.ok(L.same({ code: '', name: '가' }, { code: '', name: '가' }) && !L.same({ code: '', name: '가' }, { code: '', name: '나' }) && !L.same({ code: '005930', name: '가' }, { code: '', name: '가' }));
});

// 미래에셋증권: 종목 줄과 돈 줄이 따로 나오고, 최신이 위다. 아래는 지어낸 거래다
const HEAD = ['거래일자', '거래종류', '종목명', '거래수량', '거래금액', '외화거래금액', '수수료', '예수금잔고'];
const SEMI = '삼성 KODEX 반도체 증권상장지수투자신탁[주식]', NAS = '한국투자 ACE 미국나스닥100증권상장지수투자신탁(주식)';
const late = [HEAD, ['2026.11.03', 'ETF/상장클래스 분배금입금', NAS, '0', '50', '0.00', '0.00', '545'], ['2026.11.02', '주식매도입금', '', '0', '120', '0.00', '1.00', '495'], ['2026.11.02', '주식매도출고', SEMI, '1', '120', '0.00', '1.00', '0']];
const early = [HEAD, ['2026.10.27', '주식매수출금', '', '0', '620', '0.00', '4.00', '376'], ['2026.10.27', '주식매수입고', SEMI, '2', '220', '0.00', '2.00', '0'], ['2026.10.27', '주식매수입고', NAS, '4', '200', '0.00', '1.00', '0'], ['2026.10.27', '주식매수입고', NAS, '4', '200', '0.00', '1.00', '0'], ['2026.10.23', '계좌대체입금', '', '0', '1,000', '0.00', '0.00', '1,000']];
const NAMES = new Map([['091160', 'KODEX 반도체'], ['494310', 'KODEX 반도체레버리지'], ['367380', 'ACE 미국나스닥100'], ['434060', 'KODEX TDF2050액티브 적격'], ['446770', 'ACE 글로벌반도체TOP4 Plus'], ['005930', '삼성전자']]);
const got = (table) => ({ table, found: I.detect(table) });
test('미래에셋증권 파일: 돈 줄은 거래로 세지 않고, 긴 이름을 시세표의 이름과 코드로 바꾼다', () => {
  const r = I.parse(early, I.detect(early), 'a', NAMES);
  assert.deepEqual(r.trades.map((t) => [t.date, t.type, t.code, t.name, t.qty, t.price, t.fee]), [['2026-10-23', '입금', '', '', 0, 0, 0], ['2026-10-27', '매수', '367380', 'ACE 미국나스닥100', 4, 50, 1], ['2026-10-27', '매수', '367380', 'ACE 미국나스닥100', 4, 50, 1], ['2026-10-27', '매수', '091160', 'KODEX 반도체', 2, 110, 2]]);
  assert.equal(r.balances.a, 376); assert.equal(r.skipped.empty, 0); assert.equal(r.cut, false);
  assert.equal(I.parse(early.slice(0, 4), I.detect(early), 'a', NAMES).cut, true);      // 10월 27일 종목 줄이 모자란다
  for (const [long, code] of [['삼성 KODEX 적격 TDF2050액티브증권상장지수투자신탁', '434060'], ['한국투자 ACE 글로벌반도체TOP4 Plus증권상장지수투자', '446770'], ['삼성전자', '005930'], ['모름 없는이름증권상장지수투자신탁', undefined]]) assert.equal(I.shortName(long, NAMES)?.code, code);
});
test('나눠 받은 파일을 이으면 처음부터의 현금이 예수금과 맞고, 겹친 줄은 한 번만 센다', () => {
  const L = require('../lib/ledger.js');
  for (const list of [[early, late], [late, early], [late, [HEAD, ...late.slice(2), ...early.slice(1)]]]) {
    const g = I.join(list.map(got)), r = I.parse(g.table, g.found, 'a', NAMES), full = L.closing(r.trades, r.balances.a);
    assert.equal(r.balances.a, 545); assert.equal(r.cut, false); assert.equal(full.paid, 1000);
    assert.deepEqual(full.positions.map((p) => [p.code, p.qty]).sort(), [['091160', 1], ['367380', 8]]);
  }
  assert.equal(I.join([got(early), got([['거래일자', '구분', '종목명', '수량'], ['2026-01-01', '매수', '가', '1']])]), null);
});
test('미래에셋증권의 자세한 형식: 한 거래가 두 줄이고 세금과 단가가 있다', () => {
  const wide = (rows) => [['거래내역'], ['거래일자', '거래종류', '거래수량', '거래금액', '예수금잔고', '수수료', '미수총잔고'], ['종목명', '단가', '입출금액', '유가잔고', '제세금합', '미수발생/변제금'], ...rows];
  const sell = [['2026.11.02', '주식매도입금', '0', '120', '494', '1.00', '0'], ['', '-', '118', '0', '1', '0 / 0'], ['2026.11.02', '주식매도출고', '1', '120', '0', '1.00', '0'], ['가나다 주식회사 보통주', '120.00', '0', '1', '1', '0 / 0']];
  const buy = [['2026.10.27', '주식매수출금', '0', '220', '376', '2.00', '0'], ['', '-', '222', '0', '0', '0 / 0'], ['2026.10.27', '주식매수입고', '2', '220', '0', '2.00', '0'], ['가나다 주식회사 보통주', '110.00', '0', '2', '0', '0 / 0'], ['2026.10.23', '계좌대체입금', '0', '598', '598', '0.00', '0'], ['', '-', '598', '0', '0', '0 / 0']];
  const L = require('../lib/ledger.js'), names = new Map([['123450', '가나다']]), whole = got(wide([...sell, ...buy]));
  for (const g of [whole, I.join([got(wide(buy)), got(wide(sell))])]) {
    const r = I.parse(g.table, g.found, 'a', names), full = L.closing(r.trades, r.balances.a);
    assert.deepEqual(r.trades.map((t) => [t.type, t.code, t.qty, t.price, t.fee, t.tax]), [['입금', '', 0, 0, 0, 0], ['매수', '123450', 2, 110, 2, 0], ['매도', '123450', 1, 120, 1, 1]]);
    assert.deepEqual([full.cash, full.paid, full.positions[0].qty], [494, 598, 1]);
  }
  for (const long of ['삼성 KODEX TDF2050액티브증권상장지수투자신탁[혼합', '삼성 KODEX 적격 TDF2050액티브증권상장지수투자신탁']) assert.equal(I.shortName(long, NAMES).code, '434060');      // 이름이 바뀐 같은 상품
});
test('미래에셋증권의 해외 주식: 환전에 나간 원화를 산 값으로 적고, 분할과 바뀐 이름을 이어 현금이 맞는다', () => {
  const L = require('../lib/ledger.js'), row = (d, k, q, a, b, n = '', p = '-', f = '0.00', net = a) => [[d, k, q, a, b, f, '0'], [n, p, net, '0', '0', '0 / 0']];
  const top = [['거래일자', '거래종류', '거래수량', '거래금액', '예수금잔고', '수수료', '미수총잔고'], ['종목명', '단가', '입출금액', '유가잔고', '제세금합', '미수발생/변제금']];
  const OLD = 'ISHARES TRUST ISHARES SEMICONDUC', NEW = 'ISHARES SEMICONDUCTOR';
  const rows = [...row('2026.12.21', '배당금외화입금', '0', '0', '0', NEW, '1,300.00'), ...row('2026.11.05', '액면분할입고(해외)', '2', '0', '0', NEW, '35.00'), ...row('2026.11.05', '액면분할입고(해외)', '4', '0', '0', NEW, '33.00'), ...row('2026.11.05', '액면분할출고(해외)', '2', '0', '0', NEW, '100.00'),
    ...row('2026.10.01', '외화매도원화입금', '0', '700', '71,700'), ...row('2026.10.01', '외화매도외화출금', '0', '0', '0', '미국달러', '1,300.00'), ...row('2026.09.21', '배당금외화입금', '0', '0', '0', OLD, '1,300.00'),
    ...row('2026.07.01', '선환전차액입금', '0', '1,000', '71,000'), ...row('2026.07.01', '외화매수외화입금', '0', '0', '0', '미국달러', '1,300.00'), ...row('2026.07.01', '외화매수원화출금(미수)', '0', '130,000', '70,000'), ...row('2026.07.01', '해외주식매수출금', '0', '0', '0', '미국달러', '-', '0.20'), ...row('2026.07.01', '해외주식매수입고', '2', '0', '0', OLD, '49.90', '0.20'),
    ...row('2026.06.30', '이체입금', '0', '200,000', '200,000')];
  const read = (list) => { const table = [...top, ...list]; return I.parse(table, I.detect(table), 'a', NAMES); };
  const r = read(rows), full = L.closing(r.trades, r.balances.a);
  assert.equal(r.cut, false); assert.equal(r.balances.a, 71700); assert.equal(r.skipped.foreign, 2);
  assert.deepEqual(full.positions.map((p) => [p.code, p.name, p.qty, p.avg]), [['', 'iShares Semiconductor ETF (SOXX)', 6, 21500]]);
  assert.deepEqual([full.cash, full.paid], [71700, 200000]);
  assert.deepEqual(read(rows.slice(0, 8)).trades.map((t) => [t.type, t.qty]), [['입고', 4]]);      // 산 기록이 없는 파일
});
