// 증권사에서 받은 거래내역 표(엑셀, CSV, 붙여넣기)를 거래 목록으로 바꾼다.
// 계좌번호 칸과 입출금 상대 이름은 읽지 않는다.
(function (root) {
  const FIELDS = {
    date: ['거래일자', '거래일', '체결일자', '체결일', '매매일자', '매매일', '주문일자', '일자', '날짜'],
    type: ['거래구분', '매매구분', '거래유형', '거래유형명', '거래종류', '거래명', '거래내용', '매수매도구분', '매매구분명', '구분', '적요', '적요명', '거래적요', '적요코드한글약명'],
    account: ['계좌', '계좌명', '계좌이름'], memo: ['일지메모'], source: ['기록출처'], target: ['목표비중'],
    code: ['종목코드', '종목번호', '상품코드', '코드'],
    name: ['종목명', '종목', '상품명', '종목명거래상대명', '종목명상품명', '종목한글명'],
    qty: ['거래수량', '체결수량', '총체결수량', '매매수량', '수량', '수량좌수'],
    price: ['거래단가', '체결단가', '체결평균단가', '평균체결가', '체결가격', '체결가', '매매단가', '단가', '단가기준가', '가격'],
    amount: ['거래금액', '체결금액', '매매금액', '약정금액', '금액'],
    net: ['정산금액', '실수령금액', '실수령액', '입출금액', '변동금액'],
    fee: ['수수료', '매매수수료', '제비용', '수수료합계', '거래발생수수료'], balance: ['거래후예수금', '예수금잔고'],
    tax: ['세금', '제세금', '세금합계', '제세금합', '거래세', '증권거래세', '농특세', '농어촌특별세', '소득세', '주민세', '지방소득세', '세금합'],
    currency: ['통화', '통화코드', '거래통화', '통화구분'],
  };
  const LABELS = { date: '날짜', type: '거래 구분', code: '종목코드', name: '종목명', qty: '수량', price: '단가', amount: '거래금액', net: '정산금액', fee: '수수료', tax: '세금', currency: '통화' };
  const clean = (v) => String(v ?? '').replace(/\([^)]*\)|\[[^\]]*\]/g, '').replace(/[\s·./_\-:*]/g, '');
  const text = (v) => String(v ?? '').replace(/\s+/g, ' ').trim();

  function number(v) {
    const s = text(v), n = Number(s.replace(/[^\d.]/g, ''));
    return s && /\d/.test(s) && Number.isFinite(n) ? n : 0;       // 부호는 거래 구분으로 정한다
  }
  function date(v) {
    const s = text(v);
    const m = /^(\d{4})[.\-/년\s]*(\d{1,2})[.\-/월\s]*(\d{1,2})/.exec(s) || /^(\d{2})[.\-/](\d{1,2})[.\-/](\d{1,2})(?!\d)/.exec(s);
    if (!m) return '';
    const y = m[1].length === 2 ? '20' + m[1] : m[1], mo = +m[2], d = +m[3];
    if (+y < 1980 || +y > 2100 || mo < 1 || mo > 12 || d < 1 || d > 31) return '';
    return `${y}-${String(mo).padStart(2, '0')}-${String(d).padStart(2, '0')}`;
  }
  function code(v) {
    let s = text(v).toUpperCase().replace(/^'/, '');
    if (/^KR[0-9A-Z]{10}$/.test(s)) s = s.slice(3, 9);
    if (/^A[0-9][0-9A-Z]{5}$/.test(s)) s = s.slice(1);
    if (/^\d{1,5}$/.test(s)) s = s.padStart(6, '0');
    return /^[0-9][0-9A-Z]{5}$/.test(s) ? s : '';
  }
  function kind(s) {
    s = clean(s);
    if (/취소|정정|거부|미체결/.test(s)) return '';
    if (/배당|분배금/.test(s)) return '배당';
    if (/이용료|이자/.test(s)) return '이자';
    if (/매도/.test(s)) return '매도';
    if (/매수/.test(s)) return '매수';
    if (/입고/.test(s)) return '입고';
    if (/출고/.test(s)) return '출고';
    if (/출금|송금|이체출/.test(s)) return '출금';
    if (/입금|이체입/.test(s)) return '입금';
    return '기타';
  }

  // 받은 이자가 아니라 빌린 돈에 낸 이자인지
  const owed = (s) => /(신용|융자|대출|대주|미수|연체).*이자|연체료|(이용료|수수료)출금/.test(clean(s));

  function match(cells) {
    const map = {};
    cells.forEach((cell, i) => {
      const c = clean(cell);
      for (const f in FIELDS) if (FIELDS[f].includes(c)) (map[f] = map[f] || []).push(i);
    });
    for (const f in map) {
      map[f].sort((a, b) => FIELDS[f].indexOf(clean(cells[a])) - FIELDS[f].indexOf(clean(cells[b])));
      if (f === 'tax' && !/^(세금|제세금|세금합계|제세금합|세금합)$/.test(clean(cells[map.tax[0]]))) continue;  // 세목별이면 모두 더한다
      if (f !== 'type') map[f] = map[f].slice(0, 1);
    }
    return map;
  }

  // 머리글을 찾는다. 한 거래가 두 줄인 표(머리글도 두 줄)도 알아본다.
  function detect(table) {
    let best = null;
    for (let r = 0; r < Math.min(table.length, 60); r++) {
      const map = match(table[r] || []), score = Object.keys(map).length;
      if (map.date && score >= 3 && (!best || score > best.score)) best = { row: r, map, score, lines: 1, header: table[r].map(text) };
    }
    if (!best) return null;
    const next = table[best.row + 1] || [];
    if (Object.keys(match(next)).length >= 2 && !next.some((c) => date(c))) {
      const wide = Math.max(table[best.row].length, next.length);
      const both = joinRows(table[best.row], next, wide);
      best = { ...best, lines: 2, wide, map: match(both), header: both.map(text) };
    }
    return best;
  }
  const joinRows = (a, b, wide) => Array.from({ length: wide * 2 }, (_, i) => (i < wide ? a[i] : (b || [])[i - wide]) ?? '');

  function records(table, found) {
    const out = [];
    for (let r = found.row + found.lines; r < table.length; r += found.lines) {
      if (found.lines === 1) { out.push(table[r] || []); continue; }
      out.push(joinRows(table[r] || [], table[r + 1], found.wide));
    }
    return out;
  }

  // 미래에셋증권 표: 종목 이름이 펀드의 긴 정식 이름이고, 한 번 사고팔면 종목 줄과 돈 줄(주식매수출금)이 따로 나온다. 돈 줄에만 예수금이 있다
  const isMirae = (found) => found.header.includes('예수금잔고');
  const words = (s) => s.toUpperCase().split(/[\s()[\]]+/).filter((w) => w && w !== '적격').sort().join(' ');
  // '삼성 KODEX 반도체 증권상장지수투자신탁[주식]'을 시세표의 이름과 코드로 바꾼다. 꼭 하나만 맞을 때만 바꾼다
  function shortName(name, names) {
    const plain = name.replace(/\s*(\(주\)|주식회사)\s*/g, ' ').replace(/\s*보통주$/, '').trim();
    for (const [c, n] of names) if (n === name || n === plain) return { code: c, name: n };
    const at = name.search(/\s*(증권)?상장지수/), key = at > 0 ? words(name.slice(0, at).replace(/^\S+\s+/, '')) : '';
    const hit = key ? [...names].filter(([, n]) => words(n) === key) : [];
    return hit.length === 1 ? { code: hit[0][0], name: hit[0][1] } : null;
  }
  // 기간을 나눠 받은 파일을 하나로 잇는다. 기간이 겹쳐 두 파일에 다 있는 줄은 한 번만 센다
  function join(list) {
    const [first] = list, same = list.every((g) => g.found && g.found.header.join('|') === first.found.header.join('|'));
    if (!same) return null;
    const parts = list.map((g) => { const rows = records(g.table, g.found).filter((x) => date(x[g.found.map.date[0]])), d = rows.map((x) => date(x[g.found.map.date[0]])); return { rows, a: d[0] || '', b: d[d.length - 1] || '' }; }).filter((p) => p.rows.length);
    const down = parts.some((p) => p.a > p.b), seen = new Map(), out = [];
    parts.sort((x, y) => (down ? (x.a < y.a ? 1 : -1) : x.a < y.a ? -1 : 1));
    for (const p of parts) {
      const here = new Map();
      for (const row of p.rows) { const k = row.map(text).join('|'), n = (here.get(k) || 0) + 1; here.set(k, n); if (n > (seen.get(k) || 0)) { seen.set(k, n); out.push(row); } }
    }
    return { table: [first.found.header, ...out], found: { ...first.found, row: 0, lines: 1 } };
  }

  // found.map: {필드: [칸 번호]}. 못 읽은 줄은 이유별로 센다. account는 계좌 이름이거나, 파일의 계좌 칸을 앱의 계좌 이름으로 바꾸는 함수(''이면 뺀다)
  function parse(table, found, account, names) {
    const mirae = isMirae(found), money = {};      // 날마다 돈 줄과 종목 줄의 차이. 0이 아니면 파일이 중간에서 끊긴 것이다
    const all = records(table, found), days = all.map((r) => date(r[found.map.date[0]])).filter(Boolean), newest = days[0] > days[days.length - 1];
    const balances = {}, last = {}, targets = {};     // 계좌마다 마지막 거래 뒤의 예수금
    const skipped = { other: 0, date: 0, cancelled: 0, foreign: 0, empty: 0 }, out = [];
    const at = (row, f) => (found.map[f] || []).map((i) => row[i]);
    for (const row of all) {
      if (!row.some((c) => text(c))) continue;
      const day = date(at(row, 'date')[0]);
      if (!day) { skipped.date++; continue; }
      const mine = typeof account === 'function' ? account(text(at(row, 'account')[0])) : account;
      if (!mine) { skipped.other++; continue; }
      if (found.map.balance && !(mirae && number(at(row, 'qty')[0])) && (day > (last[mine] || '') || (day === last[mine] && !newest))) { balances[mine] = number(at(row, 'balance')[0]); last[mine] = day; }
      const label = at(row, 'type').map(text).join(' '), type = owed(label) ? '이자' : kind(label);
      if (!type) { skipped.cancelled++; continue; }
      const cur = text(at(row, 'currency')[0]).toUpperCase();
      if (cur && !/^(KRW|원|원화|한국|대한민국)$/.test(cur)) { skipped.foreign++; continue; }
      const t = { date: day, account: mine, type, code: code(at(row, 'code')[0]), name: text(at(row, 'name')[0]),
        qty: number(at(row, 'qty')[0]), price: number(at(row, 'price')[0]), amount: number(at(row, 'amount')[0]),
        fee: number(at(row, 'fee')[0]), tax: at(row, 'tax').reduce((s, v) => s + number(v), 0), memo: text(at(row, 'memo')[0]).slice(0, 300), ...(text(at(row, 'source')[0]) === '직접' ? { source: '직접' } : /체결|매매|주문/.test(clean(found.header[found.map.date[0]])) ? { source: '체결 파일' } : {}) };
      const net = number(at(row, 'net')[0]);
      const stock = ['매수', '매도', '입고', '출고'].includes(type);
      if (mirae && (type === '매수' || type === '매도')) { money[day] = (money[day] || 0) + (t.qty > 0 ? t.amount : -t.amount); if (!t.qty) continue; }
      if (stock && !(t.qty > 0)) { skipped.empty++; continue; }
      if (stock && t.price > 0 && !t.amount) t.amount = t.qty * t.price;
      // 정산금액은 수수료와 세금을 뺀 값이므로 되돌려 거래금액을 구한다
      if (!t.amount && net) t.amount = type === '매수' ? net - t.fee - t.tax : net + t.fee + t.tax;
      if (stock && !t.price && t.amount) t.price = t.amount / t.qty;
      if (!stock) { if (type !== '배당') { t.name = ''; t.code = ''; } t.qty = 0; t.price = 0; }
      if (!stock && !t.amount) { skipped.empty++; continue; }
      if (owed(label)) t.amount = -t.amount;
      t.name = t.name.replace(/\d[\d-]{7,}/g, '').trim();   // 계좌번호처럼 긴 숫자는 지운다
      if (mirae && names && !t.code && t.name) Object.assign(t, shortName(t.name, names));
      const share = number(at(row, 'target')[0]);
      if (share > 0 && share <= 100) (targets[mine] = targets[mine] || {})[t.code || t.name] = share;
      out.push(t);
    }
    if (out.length > 1 && out[0].date > out[out.length - 1].date) out.reverse();   // 최신이 위인 파일
    const size = days.length, cut = mirae && (size === 20 || Object.values(money).some((v) => Math.abs(v) >= 1));      // 화면에 펼친 20줄만 저장되는 일이 있다
    return { trades: out, skipped, balances, targets, cut };
  }

  const accountsIn = (table, found) => (found.map.account ? [...new Set(records(table, found).filter((r) => date(r[found.map.date[0]])).map((r) => text(r[found.map.account[0]])))].filter(Boolean) : []);

  // "486450 SOL 미국AI전력인프라 25%"처럼 코드, 이름, 비중이 이어진 글. 줄바꿈이나 띄어쓰기가 빠져도 읽고, ₩가 붙은 가격은 버린다
  const targets = (s) => [...String(s).replace(/[₩￦\\]\s*[\d,]+/g, ' ').matchAll(/([0-9][0-9A-Z]{5})\s+(.+?)\s*(\d+(?:\.\d+)?)\s*%/gi)].map((m) => ({ code: code(m[1]), name: text(m[2]), target: +m[3] })).filter((x) => x.code);

  const fromText = (s) => s.replace(/\r/g, '').split('\n').map((l) => l.split('\t'));
  function decode(bytes) {
    try { return new TextDecoder('utf-8', { fatal: true }).decode(bytes); } catch { return new TextDecoder('euc-kr').decode(bytes); }
  }
  function fromFile(XLSX, bytes, name) {
    const opt = { dateNF: 'yyyy-mm-dd', cellFormula: false, cellHTML: false };
    const head = decode(bytes.slice(0, 400)).trim().toLowerCase();
    const plain = /\.(csv|txt)$/i.test(name) || /^(<|﻿)/.test(head);     // 증권사의 .xls는 속이 HTML인 경우가 많다
    const book = plain ? XLSX.read(decode(bytes), { ...opt, type: 'string', raw: true }) : XLSX.read(bytes, { ...opt, type: 'array' });
    let best = null;
    for (const n of book.SheetNames) {
      const table = XLSX.utils.sheet_to_json(book.Sheets[n], { header: 1, raw: false, defval: '', dateNF: 'yyyy-mm-dd' });
      const found = detect(table);
      if (!best || (found && (!best.found || found.score > best.found.score))) best = { table, found };
    }
    return best || { table: [], found: null };
  }

  const api = { FIELDS, LABELS, detect, parse, join, isMirae, shortName, accountsIn, fromText, fromFile, number, date, code, kind, owed, targets };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  else root.Importer = api;
})(typeof self !== 'undefined' ? self : this);
