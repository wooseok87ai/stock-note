/**
 * '내 증권' 앱과 구글 시트를 잇는 스크립트.
 * 처음 한 번: 위쪽 함수 목록에서 setup을 골라 실행하면 탭과 접속 키 2개가 만들어지고, 키가 실행 로그에 나온다.
 * 배포: 배포 > 새 배포 > 웹 앱, 실행 사용자 "나", 액세스 "모든 사용자".
 * 계좌번호와 증권사 API 키는 이 시트에 저장하지 않는다.
 */
var TABLES = {
  accounts: { sheet: '계좌', cols: ['이름', '종류', '현금', '허용폭(%)', '자동 시작일', '자동 갱신', '자동 상태'],
    keys: ['name', 'kind', 'cash', 'band', 'autoFrom', 'autoAt', 'autoNote'], numbers: ['cash', 'band'] },
  holdings: { sheet: '보유', cols: ['계좌', '종목코드', '종목명', '수량', '평균단가', '목표비중(%)', '직접 입력가', '현재가', '전일대비(%)'],
    keys: ['account', 'code', 'name', 'qty', 'avg', 'target', 'manual', 'price', 'change'], numbers: ['qty', 'avg', 'target', 'manual', 'price', 'change'], formulas: 2 },
  trades: { sheet: '거래', cols: ['번호', '날짜', '계좌', '구분', '종목코드', '종목명', '수량', '단가', '거래금액', '수수료', '세금', '메모', '출처'],
    keys: ['id', 'date', 'account', 'type', 'code', 'name', 'qty', 'price', 'amount', 'fee', 'tax', 'memo', 'source'], numbers: ['qty', 'price', 'amount', 'fee', 'tax'] }
};
var MARKET_SHEET = '시장', PAPER_SHEET = '모의투자', HISTORY_SHEET = '자산기록';
var MARKET_FORMULA = '=GOOGLEFINANCE("KRX:069500","close",TODAY()-420,TODAY(),"DAILY")';

function setup() {
  var ss = SpreadsheetApp.getActiveSpreadsheet();
  ss.setSpreadsheetTimeZone('Asia/Seoul');
  for (var t in TABLES) sheetOf_(t);
  marketSheet_();
  var props = PropertiesService.getScriptProperties();
  if (!props.getProperty('APP_KEY')) props.setProperty('APP_KEY', newKey_());
  if (!props.getProperty('MAC_KEY')) props.setProperty('MAC_KEY', newKey_());
  Logger.log('휴대폰 앱에 넣을 접속 키: ' + props.getProperty('APP_KEY'));
  Logger.log('iMac에 넣을 접속 키: ' + props.getProperty('MAC_KEY'));
}

/** 키가 새었다고 생각되면 실행한다. 앱과 iMac에 새 키를 다시 넣어야 한다. */
function changeKeys() {
  var props = PropertiesService.getScriptProperties();
  props.deleteProperty('APP_KEY');
  props.deleteProperty('MAC_KEY');
  setup();
}

function doGet() { return json_({ ok: false, error: '앱에서 연결해 주세요.' }); }

function doPost(e) {
  try {
    var q = JSON.parse(e.postData.contents), props = PropertiesService.getScriptProperties();
    var app = same_(q.key, props.getProperty('APP_KEY')), mac = same_(q.key, props.getProperty('MAC_KEY'));
    // iMac 키로는 기록을 넣고 앱에서 누른 시작과 정지만 받을 수 있다. 계좌와 거래는 읽지 못한다
    if (!(app && ['get', 'put', 'bot', 'command'].indexOf(q.action) >= 0) && !(mac && ['sync', 'ping', 'beat'].indexOf(q.action) >= 0)) return json_({ ok: false, error: 'unauthorized' });
    if (q.action === 'ping') return json_({ ok: true });
    if (q.action === 'beat') return json_(beat_(props, q.status));
    if (q.action === 'command') command_(props, q.act);
    if (q.action === 'bot' || q.action === 'command') return json_({ ok: true, bot: bot_(props) });
    var lock = LockService.getScriptLock();
    lock.waitLock(20000);
    try {
      if (q.action === 'sync') { var done = sync_(q); record_(read_('accounts'), read_('holdings')); return json_(done); }
      if (q.action === 'put') { var bad = put_(q); if (bad) return json_(bad); }
      var all = readAll_();
      all.history = record_(all.accounts, all.holdings);
      return json_(all);
    } finally { lock.releaseLock(); }
  } catch (err) { return json_({ ok: false, error: String(err && err.message || err) }); }
}

/* ---------- 읽고 쓰기 ---------- */

function readAll_() {
  var out = { ok: true, at: Utilities.formatDate(new Date(), 'Asia/Seoul', 'yyyy-MM-dd HH:mm'), revs: {} };
  for (var t in TABLES) { out[t] = read_(t); out.revs[t] = rev_(t, out[t]); }
  out.market = readMarket_();
  out.bot = bot_(PropertiesService.getScriptProperties());
  var paper = SpreadsheetApp.getActiveSpreadsheet().getSheetByName(PAPER_SHEET);
  out.paper = null;
  if (paper) { try { out.paper = JSON.parse(paper.getRange(2, 1).getValue()); } catch (err) { out.paper = null; } }
  return out;
}

function read_(t) {
  var T = TABLES[t], sh = sheetOf_(t), n = sh.getLastRow() - 1;
  if (n < 1) return [];
  return sh.getRange(2, 1, n, T.keys.length).getValues().map(function (row) {
    var o = {};
    T.keys.forEach(function (k, i) {
      var v = row[i];
      if (T.numbers.indexOf(k) >= 0) o[k] = typeof v === 'number' ? v : (v === '' || isNaN(Number(v)) ? null : Number(v));
      else o[k] = Object.prototype.toString.call(v) === '[object Date]' ? Utilities.formatDate(v, 'Asia/Seoul', 'yyyy-MM-dd') : String(v).trim();
    });
    return o;
  }).filter(function (o) { return o[T.keys[0]] !== '' || o[T.keys[1]] !== ''; });
}

/** 읽은 뒤 시트가 바뀌었는지 알아보는 표시. 자동으로 바뀌는 현재가는 뺀다. */
function rev_(t, rows) {
  var T = TABLES[t], keys = T.keys.slice(0, T.keys.length - (T.formulas || 0));
  var text = JSON.stringify(rows.map(function (o) { return keys.map(function (k) { return o[k]; }); }));
  return Utilities.base64Encode(Utilities.computeDigest(Utilities.DigestAlgorithm.MD5, text, Utilities.Charset.UTF_8));
}

function put_(q) {
  for (var t in q.tables) {
    if (!TABLES[t]) throw new Error('알 수 없는 표: ' + t);
    var now = read_(t);
    if (!q.revs || q.revs[t] !== rev_(t, now)) return { ok: false, error: 'changed' };
    if (now.length > 1 && !q.tables[t].length) throw new Error('표 전체를 지우는 요청은 받지 않습니다.');
  }
  for (var u in q.tables) write_(u, q.tables[u]);
  return null;
}

function write_(t, rows) {
  var T = TABLES[t], sh = sheetOf_(t), old = sh.getLastRow() - 1, width = T.keys.length - (T.formulas || 0);
  if (rows.length) {
    if (sh.getMaxRows() < rows.length + 1) sh.insertRowsAfter(sh.getMaxRows(), rows.length + 1 - sh.getMaxRows());
    // 숫자가 아닌 칸은 글자로 고정해 005930의 0이나 날짜가 바뀌지 않게 한다
    for (var i = 0; i < width; i++) sh.getRange(2, i + 1, rows.length, 1).setNumberFormat(T.numbers.indexOf(T.keys[i]) >= 0 ? '#,##0.######' : '@');
    sh.getRange(2, 1, rows.length, width).setValues(rows.map(function (o) {
      return T.keys.slice(0, width).map(function (k) { return cell_(o[k], T.numbers.indexOf(k) >= 0); });
    }));
    if (t === 'holdings') sh.getRange(2, width + 1, rows.length, 2).setFormulas(rows.map(function (o, i) { return [quote_(i + 2, 'price'), quote_(i + 2, 'changepct')]; }));
  }
  if (old > rows.length) sh.getRange(rows.length + 2, 1, old - rows.length, T.keys.length).clearContent();
  SpreadsheetApp.flush();
}

function quote_(row, what) {
  var c = '$B' + row;
  return '=IF(' + c + '="","",IFERROR(GOOGLEFINANCE("KRX:"&' + c + ',"' + what + '"),IFERROR(GOOGLEFINANCE("KOSDAQ:"&' + c + ',"' + what + '"),"")))';
}

function cell_(v, number) {
  if (number) return typeof v === 'number' && isFinite(v) ? v : '';
  v = String(v === null || v === undefined ? '' : v).slice(0, 500);
  return /^[=+\-@']/.test(v) ? "'" + v : v;       // 글자가 수식으로 실행되지 않게 한다
}

function sheetOf_(t) {
  var ss = SpreadsheetApp.getActiveSpreadsheet(), T = TABLES[t], sh = ss.getSheetByName(T.sheet);
  if (sh) return sh;
  sh = ss.insertSheet(T.sheet);
  sh.getRange(1, 1, 1, T.cols.length).setValues([T.cols]).setFontWeight('bold');
  sh.setFrozenRows(1);
  return sh;
}

/* ---------- 시장, 모의투자 ---------- */

function marketSheet_() {
  var ss = SpreadsheetApp.getActiveSpreadsheet(), sh = ss.getSheetByName(MARKET_SHEET);
  if (!sh) { sh = ss.insertSheet(MARKET_SHEET); sh.getRange(1, 1).setFormula(MARKET_FORMULA); SpreadsheetApp.flush(); }
  return sh;
}

function readMarket_() {
  var sh = marketSheet_(), n = sh.getLastRow() - 1;
  if (n < 60) return [];
  return sh.getRange(2, 1, n, 2).getValues().filter(function (r) { return typeof r[1] === 'number' && r[0] && r[0].getTime; })
    .map(function (r) { return { date: Utilities.formatDate(r[0], 'Asia/Seoul', 'yyyy-MM-dd'), close: r[1] }; });
}

/* ---------- 날마다의 순자산 ---------- */

/** 현금과 종목 금액의 합. 가격을 모르는 종목이 있으면 null. 앱의 lib/history.js와 같은 규칙. */
function worth_(account, holdings) {
  var sum = Number(account.cash) || 0;
  for (var i = 0; i < holdings.length; i++) {
    var h = holdings[i];
    if (h.account !== account.name || !h.qty) continue;
    var price = h.price > 0 ? h.price : h.manual > 0 ? h.manual : null;
    if (price === null) return null;
    sum += price * h.qty;
  }
  return Math.round(sum);
}

/** 오늘 줄을 지금 순자산으로 고쳐 적고, 최근 90일과 그 전의 월말 기록을 돌려준다. 가격을 다 모르는 계좌는 오늘 이미 적은 값을 둔다. */
function record_(accounts, holdings) {
  var ss = SpreadsheetApp.getActiveSpreadsheet(), sh = ss.getSheetByName(HISTORY_SHEET), day = function (d) { return Utilities.formatDate(d, 'Asia/Seoul', 'yyyy-MM-dd'); };
  if (!sh) { sh = ss.insertSheet(HISTORY_SHEET); sh.getRange(1, 1, 1, 3).setValues([['날짜', '계좌', '순자산']]).setFontWeight('bold'); sh.setFrozenRows(1); }
  var today = day(new Date()), n = sh.getLastRow() - 1, rows = n < 1 ? [] : sh.getRange(2, 1, n, 3).getValues().map(function (r) {
    return { date: Object.prototype.toString.call(r[0]) === '[object Date]' ? day(r[0]) : String(r[0]), account: String(r[1]), value: Number(r[2]) || 0 };
  });
  var start = rows.length;
  while (start > 0 && rows[start - 1].date === today) start--;
  var old = rows.slice(start), now = [];
  accounts.forEach(function (a) {
    var v = worth_(a, holdings), was = old.filter(function (x) { return x.account === a.name; })[0];
    if (v !== null) now.push({ date: today, account: a.name, value: v });
    else if (was) now.push(was);
  });
  if (JSON.stringify(old) !== JSON.stringify(now)) {
    if (now.length) {
      if (sh.getMaxRows() < start + 1 + now.length) sh.insertRowsAfter(sh.getMaxRows(), start + 1 + now.length - sh.getMaxRows());
      sh.getRange(start + 2, 1, now.length, 2).setNumberFormat('@');
      sh.getRange(start + 2, 1, now.length, 3).setValues(now.map(function (x) { return [x.date, cell_(x.account), x.value]; }));
    }
    if (old.length > now.length) sh.getRange(start + 2 + now.length, 1, old.length - now.length, 3).clearContent();
  }
  var all = rows.slice(0, start).concat(now), recent = day(new Date(Date.now() - 90 * 864e5)), last = {};
  all.forEach(function (x) { last[x.date.slice(0, 7)] = x.date; });
  return all.filter(function (x) { return x.date >= recent || last[x.date.slice(0, 7)] === x.date; });
}

/* ---------- 자동매매 상태와 시작, 정지 ---------- */

/** iMac이 1분마다 보내는 상태를 두고, 앱에서 누른 마지막 요청을 돌려준다. */
function beat_(props, status) {
  var text = JSON.stringify({ at: Date.now(), status: status || {} });
  if (text.length > 8000) throw new Error('자동매매 상태가 너무 깁니다.');
  props.setProperty('BOT_STATUS', text);
  var c = JSON.parse(props.getProperty('BOT_COMMAND') || 'null');
  return { ok: true, command: c && { id: c.id, act: c.act, age: Math.round((Date.now() - c.at) / 1000) } };
}

/** 시작과 정지만 받는다. 계좌나 금액은 여기서 바꿀 수 없다. */
function command_(props, act) {
  if (act !== 'start' && act !== 'stop') throw new Error('알 수 없는 요청입니다.');
  props.setProperty('BOT_COMMAND', JSON.stringify({ id: Utilities.getUuid(), act: act, at: Date.now() }));
}

/** 앱에 보여 줄 것. age는 iMac이 마지막으로 소식을 보낸 뒤 지난 초. */
function bot_(props) {
  var s = JSON.parse(props.getProperty('BOT_STATUS') || 'null'), c = JSON.parse(props.getProperty('BOT_COMMAND') || 'null');
  if (!s) return null;
  var done = s.status.done || {};
  return { age: Math.round((Date.now() - s.at) / 1000), status: s.status, waiting: c && c.id !== done.id ? { act: c.act, age: Math.round((Date.now() - c.at) / 1000) } : null };
}

/* ---------- iMac이 보낸 거래와 잔고 ---------- */

function sync_(q) {
  var accounts = read_('accounts'), holdings = read_('holdings'), trades = read_('trades'), added = 0;
  (q.accounts || []).forEach(function (a) {
    var acc = accounts.filter(function (x) { return x.name === a.name; })[0];
    if (!acc) { acc = { name: a.name, kind: a.kind || '', cash: 0, band: 5, autoFrom: '', autoAt: '', autoNote: '' }; accounts.push(acc); }
    acc.autoNote = a.note || '';
    if (a.trades) {
      var before = trades.length;
      trades = mergeTrades(trades, a.trades, a.name, a.from, a.to);
      added += trades.length - before;
      var first = a.trades.reduce(function (m, t) { return !m || t.date < m ? t.date : m; }, '') || a.to;
      if (!acc.autoFrom || first < acc.autoFrom) acc.autoFrom = first;
    }
    if (a.holdings) { holdings = mergeHoldings(holdings, a.holdings, a.name); acc.cash = a.cash; }
    if (a.trades || a.holdings) acc.autoAt = Utilities.formatDate(new Date(), 'Asia/Seoul', 'yyyy-MM-dd HH:mm');
  });
  if (q.accounts && q.accounts.length) { write_('trades', trades); write_('holdings', holdings); write_('accounts', accounts); }
  if (q.paper) {
    var ss = SpreadsheetApp.getActiveSpreadsheet(), sh = ss.getSheetByName(PAPER_SHEET) || ss.insertSheet(PAPER_SHEET);
    var text = JSON.stringify(q.paper);
    if (text.length > 49000) throw new Error('모의투자 자료가 너무 큽니다.');
    sh.getRange(1, 1, 2, 1).setNumberFormat('@').setValues([['iMac이 보낸 모의투자 결과 (앱이 읽는 자료)'], [text]]);
  }
  return { ok: true, added: added };
}

function tradeKey(t) { return [t.date, t.type, t.code || t.name, t.qty || 0, Math.round(t.amount || 0)].join('|'); }

/** 이 계좌의 from~to 사이 자동 기록을 새로 받은 것으로 바꾼다. 메모는 옮기고, 직접 넣은 기록과 겹치면 더하지 않는다. */
function mergeTrades(all, incoming, account, from, to) {
  var memo = {}, manual = {}, kept = all.filter(function (t) {
    if (t.account !== account || t.date < from || t.date > to) return true;
    var k = tradeKey(t);
    if (t.source !== '자동') { manual[k] = (manual[k] || 0) + 1; return true; }
    (memo[k] = memo[k] || []).push({ memo: t.memo, id: t.id });
    return false;
  });
  incoming.forEach(function (t) {
    var k = tradeKey(t), old = (memo[k] || []).shift();
    if (manual[k]) { manual[k]--; return; }
    kept.push({ id: old ? old.id : Utilities.getUuid(), date: t.date, account: account, type: t.type, code: t.code || '', name: t.name || '', qty: t.qty || 0,
      price: t.price || 0, amount: t.amount || 0, fee: t.fee || 0, tax: t.tax || 0, memo: old ? old.memo : '', source: '자동' });
  });
  return kept;
}

/** 보유 수량은 증권사 잔고로 바꾸고, 앱에서 정한 목표 비중은 남긴다. */
function mergeHoldings(all, incoming, account) {
  var mine = all.filter(function (h) { return h.account === account; }), used = [];
  var rows = incoming.map(function (h) {
    var old = mine.filter(function (x) { return h.code ? x.code === h.code && credit_(x.name) === credit_(h.name) : x.name === h.name; })[0];
    if (old) used.push(old);
    return { account: account, code: h.code || '', name: h.name, qty: h.qty, avg: h.avg, target: old ? old.target : null, manual: h.manual };
  });
  mine.forEach(function (x) { if (used.indexOf(x) < 0 && x.target > 0) { x.qty = 0; x.avg = 0; rows.push(x); } });   // 다 판 종목도 목표가 있으면 남긴다
  return all.filter(function (h) { return h.account !== account; }).concat(rows);
}

/* ---------- 도우미 ---------- */

/** 신용으로 산 것은 같은 종목이어도 현금으로 산 것과 따로 둔다. */
function credit_(name) { return (/ \((신용|담보대출)\)$/.exec(name) || ['', ''])[1]; }

function newKey_() { return (Utilities.getUuid() + Utilities.getUuid()).replace(/-/g, ''); }
function same_(a, b) {
  if (!a || !b || typeof a !== 'string' || a.length !== b.length) return false;
  var d = 0;
  for (var i = 0; i < a.length; i++) d |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return d === 0;
}
function json_(o) { return ContentService.createTextOutput(JSON.stringify(o)).setMimeType(ContentService.MimeType.JSON); }
