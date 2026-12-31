// 종목의 로고 파일을 찾는다. 표(lib/logos.txt)는 한 줄에 "열쇠<탭>파일"이고 tools/logos.py가 만든다. 화면과 시험이 같은 파일을 쓴다.
(function (root) {
  // 해외 상장 ETF는 이름만 오므로 배수와 운용사를 이름에서 알아본다
  const ETF = [[/3배|\b3X\b|UltraPro/i, '3x'], [/2배|\b2X\b|Ultra\b/i, '2x'], [/뱅가드|vanguard/i, 'vanguard'], [/아이셰어즈|ishares/i, 'ishares'], [/슈왑|schwab/i, 'schwab'], [/SPDR|스테이트 ?스트리트/i, 'spdr'],
    [/인베스코|invesco/i, 'invesco'], [/반에크|vaneck/i, 'vaneck'], [/글로벌 ?(엑스|X)\b|글로벌엑스|global ?x\b/i, 'globalx'], [/JP ?모건|jpmorgan/i, 'jpmorgan'], [/^(아크|ARK) /i, 'ark'], [/일드맥스|yieldmax/i, 'yieldmax'], [/위즈덤트리|wisdomtree/i, 'wisdomtree'], [/페이서|^pacer/i, 'pacer']];
  const parse = (text) => new Map(text.split('\n').filter((l) => l && l[0] !== '#').map((l) => l.split('\t')));
  function find(book, code, name) {
    if (code) return book.get(code) || (/^\d{5}[^0]$/.test(code) && book.get(code.slice(0, 5) + '0')) || (/ /.test(name) && book.get('kr:' + name.split(' ')[0])) || '';
    const etf = /ETF|배|\b[23]X\b|Trust|Fund|Shares/i.test(name) && ETF.find(([re]) => re.test(name));
    return book.get('us:' + name.trim()) || (etf && book.get('etf:' + etf[1])) || '';
  }
  const api = { parse, find };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  else root.Logos = api;
})(typeof self !== 'undefined' ? self : this);
