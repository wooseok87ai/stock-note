const test = require('node:test'), assert = require('node:assert/strict'), fs = require('node:fs'), path = require('node:path');
const G = require('../lib/logos.js'), root = path.join(__dirname, '..'), book = G.parse(fs.readFileSync(path.join(root, 'lib/logos.txt'), 'utf8'));

test('종목코드와 이름으로 로고를 찾는다', () => {
  const is = (code, name, file) => assert.equal(G.find(book, code, name), file, name);
  is('005930', '삼성전자', '005930.svg'); is('005935', '삼성전자우', '005935.svg'); is('005937', '삼성전자2우B', '005930.svg');
  is('069500', 'KODEX 200', 'kodex.svg'); is('0000X0', 'TIGER 새 상품', 'tiger.svg'); is('999990', '없는회사', '');
  is('', '엔비디아', 'nvda.o.svg'); is('', 'VANGUARD S&P 500 ETF', 'vanguard.svg'); is('', '뱅가드 성장주 ETF', 'vanguard.svg'); is('', '아이셰어즈 러셀 2000 ETF', 'ishares.svg');
  is('', '프로셰어즈 다우30 2배 ETF', 'leverage2x.svg'); is('', '디렉시온 바이오 3배 ETF', 'leverage3x.svg'); is('', '글로벌엑스 우라늄 ETF', 'globalx.svg'); is('', '모르는 회사', '');
});
test('표에 적힌 로고 파일이 모두 있고 스크립트가 없다', () => {
  for (const file of new Set(book.values())) assert.doesNotMatch(fs.readFileSync(path.join(root, 'logos', file), 'utf8'), /<script|javascript:|\son\w+=/i, file);
});
