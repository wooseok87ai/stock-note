const { test } = require('node:test'), assert = require('node:assert'), fs = require('fs'), path = require('path');
const I = require('../lib/importer.js');

test('종목코드 목록은 코드와 이름이 모두 바르다', () => {
  const l = fs.readFileSync(path.join(__dirname, '../lib/krx.txt'), 'utf8').trim().split('\n').filter((x) => x[0] !== '#').map((x) => x.split('\t')), m = new Map(l);
  assert.ok(l.length > 3000 && m.size === l.length);
  assert.ok(l.every(([c, n, ...rest]) => I.code(c) === c && n && !rest.length));
  assert.equal(m.get('005930'), '삼성전자');
  assert.equal(m.get('0023A0'), 'SOL 미국양자컴퓨팅TOP10');
});
