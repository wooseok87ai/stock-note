const { test } = require('node:test'), assert = require('node:assert');
const { traded } = require('../lib/tradeday.js');
const t = (date, x = {}) => traded({ date, type: '매수', source: '자동', code: '005930', name: '삼성전자', ...x });

test('국내 거래는 휴장일을 빼고 2거래일 전이다', () => {
  assert.equal(t('2026-12-30'), '2026-12-28');
  assert.equal(t('2026-12-29'), '2026-12-24');      // 25일 휴장, 주말
  assert.equal(t('2027-01-05'), '2026-12-30');      // 31일과 1일 휴장
  assert.equal(t('2025-10-10'), '2025-10-01');      // 추석 연휴
  assert.equal(t('2026-12-30', { source: '파일', code: '0023A0', type: '매도' }), '2026-12-28');
});
test('해외 거래는 미국 거래일로 센다', () => {
  assert.equal(t('2026-12-30', { code: '', name: 'APPLE' }), '2026-12-28');
  assert.equal(t('2024-03-18', { code: '', name: 'APPLE' }), '2024-03-13');
});
test('직접 적은 거래, 입출금, 배당, 금은 그대로다', () => {
  for (const x of [{ source: '직접' }, { type: '입금' }, { type: '배당' }, { code: '', name: '금 99.99_1Kg' }]) assert.equal(t('2026-12-30', x), '2026-12-30');
});
