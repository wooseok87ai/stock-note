// 둘러보기용 가짜 자료. 실제 계좌와 관계없다.
window.SAMPLE = (() => {
  const t = (id, date, type, code, name, qty, price, x) => ({ id: 's' + id, date, account: '단기', type, code, name, qty, price, amount: qty * price, fee: Math.round(qty * price * 0.0001), tax: type === '매도' ? Math.round(qty * price * 0.002) : 0, memo: '', source: '파일', ...x });
  let p = 60000, seed = 7;
  const rand = () => (seed = seed * 16807 % 2147483647) / 2147483647;
  const market = [], d = new Date('2025-11-03T00:00:00Z');
  while (d < new Date('2026-12-25T00:00:00Z')) { if (d.getUTCDay() % 6) { p *= 1 + (rand() - 0.485) * 0.03; market.push({ date: d.toISOString().slice(0, 10), close: Math.round(p / 5) * 5 }); } d.setUTCDate(d.getUTCDate() + 1); }
  const h = (account, code, name, qty, avg, target, price, change, manual = null) => ({ account, code, name, qty, avg, target, manual, price, change });
  // 달마다의 배당과 날마다의 순자산 기록
  const more = [], history = [], months = []; for (let i = 10; i < 24; i++) months.push(`${2025 + Math.floor(i / 12)}-${String(i % 12 + 1).padStart(2, '0')}`);
  months.forEach((k, i) => { more.push(t(100 + i, `${k}-17`, '배당', '446720', 'SOL 미국배당다우존스', 0, 0, { account: '연금저축', amount: 6200 + i * 240, fee: 0 }), t(200 + i, `${k}-27`, '입금', '', '', 0, 0, { account: '연금저축', amount: 500000, fee: 0, source: '직접' })); if (i % 3 === 1) more.push(t(300 + i, `${k}-22`, '배당', '', 'VANGUARD S&P 500 ETF', 0, 1440, { amount: 9800 + i * 300, fee: 0, tax: 1470 })); });
  const base = Date.parse(new Date(Date.now() + 9 * 3600e3).toISOString().slice(0, 10)); let a = 1891400, b = 11822700;
  for (let i = 0; i < 400; i++) {                       // 오늘 금액에서 하루씩 거슬러 간다
    const day = new Date(base - i * 864e5).toISOString().slice(0, 10);
    if (i < 90 || new Date(base - (i - 1) * 864e5).getUTCDate() === 1) history.unshift({ date: day, account: '단기', value: Math.round(a) }, { date: day, account: '연금저축', value: Math.round(b) });
    a /= 1 + (rand() - 0.47) * 0.012; b /= 1 + (rand() - 0.47) * 0.009; if (day.endsWith('-27')) b -= 500000;
  }
  // 기록 전 2년은 추정한 값
  const past = { 단기: [] }; let c = history[0].value; const old = Date.parse(history[0].date);
  for (let i = 1; i < 105; i++) { past.단기.unshift([new Date(old - i * 7 * 864e5).toISOString().slice(2, 10).replace(/-/g, ''), Math.round(c)]); c /= 1 + (rand() - 0.44) * 0.05; }
  return { ok: true, savings: { at: '', people: [], items: [['예시 정기예금', '예금', '공동', .032, 8000000, 0], ['예시 적금', '적금', '아내', .045, 3600000, 6000000], ['예시 자유적금', '적금', '나', .038, 2100000, 5000000]].map(([name, kind, owner, rate, balance, target]) => ({ name, kind, owner, rate, balance, target })) }, history, at: '예시 자료', revs: {}, market,
    accounts: [{ name: '단기', kind: '일반', cash: 412000, band: 5, autoFrom: '2026-10-01', autoAt: '', autoNote: '' }, { name: '연금저축', kind: '연금저축, 매달 500000원', cash: 180000, band: 5, autoFrom: '', autoAt: '', autoNote: '' }],
    holdings: [h('단기', '005930', '삼성전자', 6, 168000, null, 183700, 1.6), h('단기', '247540', '에코프로비엠', 4, 101500, null, 94300, -1.3),
      h('연금저축', '102110', 'TIGER 200', 51, 70100, 25, 81340, 0.9), h('연금저축', '426020', 'TIME 미국S&P500액티브', 96, 27400, 25, 28490, 0.4), h('연금저축', '379810', 'KODEX 미국나스닥100', 118, 24100, 25, 24645, 1.5), h('연금저축', '488770', 'KODEX 머니마켓액티브', 18, 102300, 25, 102845, 0)],
    trades: [...more, t(1, '2026-08-04', '매수', '005930', '삼성전자', 10, 158000), t(2, '2026-09-09', '매도', '005930', '삼성전자', 4, 176000, { memo: '목표가에 와서 일부 매도' }), t(3, '2026-09-21', '매수', '035720', '카카오', 20, 61000), t(4, '2026-10-15', '매도', '035720', '카카오', 20, 55200, { memo: '60일선 이탈' }), t(5, '2026-11-17', '배당', '005930', '삼성전자', 0, 0, { amount: 2220, fee: 0, tax: 340 }), t(6, '2026-12-03', '매수', '247540', '에코프로비엠', 4, 101500), t(7, '2026-12-18', '매도', '005380', '현대차', 1, 290000), t(8, '2026-12-21', '매수', '000660', 'SK하이닉스 (신용)', 1, 610000), t(9, '2026-12-23', '매도', '000660', 'SK하이닉스 (신용)', 1, 655000)],
    bot: { age: 20, waiting: null, status: { state: 'on', warn: [], canStart: false, reason: '', capital: 5000, bundles: [{ name: '반도체', zone: '사는', units: 3, pot: 4000, codes: [['SOXX', 22], ['SOXL', 0]], signal: 'SOXX', line: 'SOXX 172.30달러, 200일 평균 150.10달러, 사는 선 154.60달러, 파는 선 148.60달러, 20일 변동성 33.0%' }, { name: '나스닥', zone: '그대로 두는', units: 0, pot: 1000, codes: [['QQQM', 0], ['QLD', 0]], signal: 'QQQ', line: 'QQQ 610.20달러, 100일 평균 618.50달러, 200일 평균 590.40달러, 20일 변동성 19.0%' }], cash: 280.4, park: true, prices: { SOXX: 172.3, SGOV: 100.5 }, trend: [[261216, 0, 0, 0, 0], [261217, 0, 60, 90, 160], [261218, 30, 110, 60, 90], [261221, 70, 20, -80, -140], [261222, 110, 90, 40, 70], [261223, 150, 130, 160, 240], [261224, 150, 140, 190, 210]], dividends: { all: 9.1, now: { SGOV: 6.2 } }, ran: '2026-12-24 23:35', signal: '기준일 2026-12-23 · 신호: 반도체 사는 구간, 나스닥 그대로 두는 구간', done: {}, held: [{ code: 'SOXX', qty: 22, avg: 168.9 }, { code: 'SGOV', qty: 10, avg: 100.2 }], orders: [{ day: '2026-12-23', side: 'buy', code: 'SOXX', qty: 22, filled: 22, price: 168.9, status: 'done', note: '' }] } },
    paper: { past, capital: 2000000, last: '2026-12-24', market: [], log: [{ date: '2026-12-24', book: '이평선 규칙', name: '삼성전자', kind: '매수', qty: 1, price: 183700 }],
      books: [{ group: '개별 종목', name: '이평선 규칙', value: 2031000, drop: -0.012, cash: 1216300, halted: '', trades: 3, wins: 1, held: [['삼성전자', 1, 183700]] }, { group: '장기 ETF', name: '25%씩, 모두 지수형', value: 2012000, drop: -0.008, cash: 41000, halted: '', trades: 0, wins: 0, held: [['TIGER 200', 6, 488040]] }] } };
})();
