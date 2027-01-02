// 구글 시트를 흉내 낸 것. apps-script의 .gs를 그대로 불러 시험한다.
const vm = require('node:vm'), fs = require('node:fs'), path = require('node:path'), crypto = require('node:crypto');
// history: {코드: [[날짜, 종가], …]}는 지난 종가 수식의 결과
module.exports = (quotes = {}, clock = { shift: 0 }, history = {}) => {
  class Clock extends Date { constructor(...a) { if (a.length) super(...a); else super(Date.now() + clock.shift); } static now() { return Date.now() + clock.shift; } }
  const sheets = new Map(), props = new Map(), logs = [];
  class Sheet {
    constructor() { this.cells = []; this.formats = {}; this.max = 1000; }
    getLastRow() { let n = 0; this.cells.forEach((r, i) => { if (r?.some((c) => c !== '' && c !== undefined)) n = i + 1; }); return n; }
    getMaxRows() { return this.max; } insertRowsAfter(_, n) { this.max += n; } hideSheet() {} setFrozenRows() {}
    getRange(r, c, n = 1, w = 1) {
      const s = this; if (n < 1 || w < 1 || r + n - 1 > s.max) throw new Error('범위 오류');
      const each = (f) => { for (let i = 0; i < n; i++) for (let j = 0; j < w; j++) f(i, j); return range; };
      const put = (i, j, v) => { (s.cells[r - 1 + i] = s.cells[r - 1 + i] || [])[c - 1 + j] = v; };
      const range = { getValues: () => Array.from({ length: n }, (_, i) => Array.from({ length: w }, (_, j) => s.cells[r - 1 + i]?.[c - 1 + j] ?? '')), getValue: () => range.getValues()[0][0],
        setNumberFormat: (f) => each((i, j) => { s.formats[`${r + i},${c + j}`] = f; }), setFontWeight: () => range, clearContent: () => { if (s.spill?.includes(c) && n === 1 && w === 1) s.cells.forEach((x) => { x[c - 1] = ''; x[c] = ''; }); return each((i, j) => put(i, j, '')); },
        setValues: (v) => { if (v.length !== n || v.some((x) => x.length !== w)) throw new Error('크기 오류'); return each((i, j) => { let x = v[i][j];
          if (typeof x === 'string') { if (/^=/.test(x)) x = '#실행된 수식'; else if (/^'/.test(x)) x = x.slice(1); else if (s.formats[`${r + i},${c + j}`] !== '@' && x !== '' && !isNaN(x)) x = Number(x); } put(i, j, x); }); },
        setFormulas: (v) => each((i, j) => { const code = s.cells[r - 1 + i][1], q = quotes[code]; put(i, j, q ? q[/changepct/.test(v[i][j]) ? 1 : 0] : ''); }), setFormula: (f) => { const rows = history[(/"KRX:(\w+)","close",DATE\(.*IFERROR|IFERROR\(GOOGLEFINANCE\("KRX:(\w+)"/.exec(f) || []).slice(1).find(Boolean)]; if (rows) { put(0, 0, 'Date'); put(0, 1, 'Close'); s.spill = (s.spill || []).concat(c); rows.forEach(([d, p], i) => { put(i + 1, 0, new Clock(d + 'T15:30:00+09:00')); put(i + 1, 1, p); }); } return range; } };
      return range;
    }
  }
  const ctx = vm.createContext({ Date: Clock, Logger: { log: (x) => logs.push(x) }, ContentService: { MimeType: { JSON: 1 }, createTextOutput: (t) => ({ setMimeType: () => t }) },
    PropertiesService: { getScriptProperties: () => ({ getProperty: (k) => props.get(k) ?? null, setProperty: (k, v) => props.set(k, v), deleteProperty: (k) => props.delete(k), getProperties: () => Object.fromEntries(props) }) },
    LockService: { getScriptLock: () => ({ waitLock() {}, releaseLock() {} }) },
    Utilities: { sleep() {}, getUuid: () => crypto.randomUUID(), formatDate: (d, _, f) => { const s = new Date(+d + 9 * 3600e3).toISOString(); return f.includes('HH') ? s.slice(0, 16).replace('T', ' ') : s.slice(0, 10); }, DigestAlgorithm: {}, Charset: {}, computeDigest: (_, t) => crypto.createHash('md5').update(t).digest(), base64Encode: (b) => b.toString('base64') },
    SpreadsheetApp: { flush() {}, getActiveSpreadsheet: () => ({ setSpreadsheetTimeZone() {}, getSheetByName: (n) => sheets.get(n) || null, insertSheet: (n) => { const s = new Sheet(); sheets.set(n, s); return s; } }) } });
  vm.runInContext(fs.readFileSync(path.join(__dirname, '../apps-script/내증권_API.gs'), 'utf8'), ctx);
  ctx.setup();
  const post = (body) => JSON.parse(ctx.doPost({ postData: { contents: JSON.stringify(body) } }));
  return { ctx, sheets, props, logs, post, app: props.get('APP_KEY'), mac: props.get('MAC_KEY') };
};
