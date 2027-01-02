(() => {
  'use strict';
  const L = window.Ledger, I = window.Importer, $ = (s, el = document) => el.querySelector(s), $$ = (s, el = document) => [...el.querySelectorAll(s)];
  const CONF = 'stock-note-conf', DATA = 'stock-note-data', HOME = 'stock-note-home', SAVED = 'stock-note-savings';
  const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => '&#' + c.charCodeAt(0) + ';');
  const won = (n) => Math.round(n).toLocaleString('ko-KR') + '원', cnt = (n) => (+n || 0).toLocaleString('ko-KR', { maximumFractionDigits: 4 });
  const sign = (n) => (Math.round(n) > 0 ? '+' : '') + won(n), pct = (x, d = 1) => { const v = +(x * 100).toFixed(d) || 0; return (v > 0 ? '+' : '') + v.toFixed(d) + '%'; };
  const tone = (n) => (Math.round(n * 1e4) > 0 ? 'up' : Math.round(n * 1e4) < 0 ? 'down' : '');
  const today = () => new Date(Date.now() + 9 * 3600e3).toISOString().slice(0, 10);
  // 등락은 마지막 거래일의 것이다. 쉬는 날과 아침 9시 전에는 "오늘" 대신 그 날짜를 적는다
  const dayWord = (long) => {
    const now = today(), next = new Date(Date.parse(now) + 864e5).toISOString().slice(0, 10), last = TradeDay.back(new Date(Date.now() + 9 * 3600e3).getUTCHours() < 9 ? now : next, 1);
    return last === now ? '오늘' : `${+last.slice(5, 7)}월 ${+last.slice(8)}일${long ? ' 하루' : ''}`;
  };
  // 하루 등락을 알 수 없는 계좌(해외 주식, 펀드)는 0원이 아니라 빈칸으로 둔다
  const daily = (n) => (n === null ? '-' : sign(n));
  const load = (k) => { try { return JSON.parse(localStorage.getItem(k)); } catch { return null; } };
  const store = (k, v) => { try { v === null ? localStorage.removeItem(k) : localStorage.setItem(k, JSON.stringify(v)); } catch { /* 저장 공간이 없으면 화면만 보여 준다 */ } };
  let conf = load(CONF), data = conf ? load(DATA) : null, sample = false, busy = false, pending = null;
  const view = { who: '', calc: {}, divs: {}, year: '', account: '', month: '', q: '', limit: 60, span: 365, sort: 'value', hero: '' };

  /* ---------- 시트와 주고받기 ---------- */
  async function api(body, c = conf) {
    let res;
    try { res = await fetch(c.url, { method: 'POST', body: JSON.stringify({ ...body, key: c.key }), redirect: 'follow', credentials: 'omit' }); }
    catch { throw new Error(navigator.onLine === false ? '인터넷에 연결되어 있지 않습니다.' : '구글 시트에 닿지 못했습니다. 웹 앱의 액세스 권한이 "모든 사용자"인지 확인해 주세요.'); }
    let out;
    try { out = await res.json(); } catch { throw new Error('구글 시트가 알 수 없는 답을 보냈습니다. 웹 앱 주소를 확인해 주세요.'); }
    if (out.ok) return out;
    const e = new Error({ unauthorized: '접속 키가 맞지 않습니다.', changed: '그사이 시트 내용이 바뀌었습니다. 새로 읽어 왔으니 다시 한번 저장해 주세요.' }[out.error] || out.error);
    e.code = out.error;
    throw e;
  }
  let moved = false;     // 시트에 적힌 펀드 기준가가 옛 것인지
  let fixed = null;      // 늦게 넣은 거래로 다시 계산한 지난 순자산. 앱을 닫을 때까지 보여 준다
  function accept(d) {
    // 구글에 시세가 없는 펀드는 iMac이 보낸 기준가(이름: [가격, 날짜])를 직접 입력가 자리에 쓴다
    moved = false;
    for (const h of d.holdings || []) { const p = !h.code && d.paper?.nav?.[h.name]; if (p?.[0] > 0 && h.manual !== p[0]) { h.manual = p[0]; moved = true; } }
    if (d.redone) fixed = d.redone; else if (fixed) d.redone = fixed;
    data = d; botAt = Date.now(); d.botAt = botAt; if (!sample) store(DATA, d); }
  async function refresh() {
    if (!conf || sample || busy) return;
    busy = true; $('#refresh').classList.add('busy');
    try {
      accept(await api({ action: 'get' })); notice('');
      if (moved) await save({ holdings: data.holdings }).catch(() => {});     // 시트가 날마다 적는 순자산도 새 기준가로 맞춘다
    }
    catch (e) { notice(e.message + (data ? ' 마지막으로 받은 내용을 보여 드립니다.' : ''), e.code === 'unauthorized'); }
    busy = false; $('#refresh').classList.remove('busy');
    render();
    loadHome();
  }
  /* 예적금은 부부 가계부에만 적고 여기서는 읽기만 한다. home: {url, key, me(가계부의 내 이름)} */
  let home = load(HOME), saved = home ? load(SAVED) : null, homeBad = '';
  async function readHome(c) {
    let d;
    try { d = await (await fetch(`${c.url}?key=${encodeURIComponent(c.key)}`, { redirect: 'follow', credentials: 'omit' })).json(); }
    catch { throw new Error(navigator.onLine === false ? '인터넷에 연결되어 있지 않습니다.' : '가계부에 닿지 못했습니다. 스크립트 주소를 확인해 주세요.'); }
    if (!d?.ok) throw new Error(d?.error === 'unauthorized' ? '가계부 접속 키가 맞지 않습니다.' : `가계부를 읽지 못했습니다. ${d?.error || ''}`);
    return Savings.pick(d);
  }
  async function loadHome() {
    if (!home || sample) return;
    const was = JSON.stringify([saved?.items, saved?.paid, saved?.last, homeBad]);
    try { const got = await readHome(home); if (!home || sample) return; saved = got; store(SAVED, saved); homeBad = ''; } catch (e) { homeBad = e.message; }
    if (JSON.stringify([saved?.items, saved?.paid, saved?.last, homeBad]) !== was && !dialog.open) render();
  }
  // 고른 사람의 예적금. 투자 계좌 하나만 볼 때는 없다
  const deposits = () => (view.account ? [] : (saved?.items || []).filter(Savings.isDeposit).map((x) => ({ ...x, who: Savings.ownerOf(x.owner, sample ? '나' : home?.me) })).filter((x) => !view.who || x.who === view.who));
  // tables: 바뀐 표 전체. 실패하면 화면의 자료는 그대로 둔다.
  async function save(tables) {
    if (sample) { Object.assign(data, tables); return; }
    try { accept(await api({ action: 'put', tables, revs: data.revs })); }
    catch (e) { if (e.code === 'changed') accept(await api({ action: 'get' })); throw e; }
  }
  const notice = (t, again) => { $('#notice').innerHTML = t ? esc(t) + (again ? ' <button class="text" data-do="disconnect">다시 연결하기</button>' : '') : ''; };

  /* ---------- 공통 계산 ---------- */
  function account(a) {
    const held = data.holdings.filter((h) => h.account === a.name).map(valued);
    const live = held.filter((h) => h.qty > 0), known = live.filter((h) => h.value !== null), cash = +a.cash || 0;
    const sum = (k, l = known) => l.reduce((s, h) => s + (h[k] || 0), 0);
    const debt = -sum('value', held.filter((h) => h.qty < 0));      // iMac이 빌린 돈을 수량 -1인 줄로 보낸다
    return { a, held, live, cash, debt, missing: live.length - known.length, total: cash + sum('value') - debt, today: live.length && !known.some((h) => h.today !== null) ? null : sum('today'), gain: sum('gain'), cost: sum('cost', known.filter((h) => h.gain !== null)) };
  }
  // iMac이 보낸 외화 현금 줄이면 그 단위(달러, 엔)
  const coin = (h) => (h.code ? '' : /^(\S+) 예수금$/.exec(h.name)?.[1] || '');
  function plan(a) {
    const x = account(a), band = (a.band ?? 5) / 100, items = itemsOf(a, x);
    return { x, band, r: Rebalance.plan({ cash: x.cash, band, items }) };
  }
  const itemsOf = (a, x) => x.held.filter((h) => h.qty > 0 || h.target > 0).map((h) => ({ name: h.name || h.code, code: h.code, price: h.use || 0, qty: +h.qty || 0, target: (+h.target || 0) / 100, safe: isSafe(habit(a), h) }));

  /* ---------- 넣은 돈으로 살 것 ---------- */
  // 시트의 "종류" 칸에 사람이 읽을 수 있게 적는다. 예: IRP, 매달 300000원, 안전 488770|정기예금
  const LIMITED = ['IRP', '퇴직연금'];     // 위험자산을 70%까지만 살 수 있는 계좌
  const KINDS = ['일반', '연금저축', 'IRP', '퇴직연금', 'ISA'], SAFE = /머니마켓|CD금리|KOFR|채권|국고채|국채|통안|단기채|예금|TDF/i;
  // 연금은 노후에 함께 쓸 돈이라 공동으로 본다. 예전에 저절로 적힌 "주인 나"는 고른 것이 아니므로 따르지 않고, 고른 주인은 "소유 나"로 적는다
  const ownerBy = (name, type) => (/아내/.test(name) ? '아내' : /공동|부부|추가저축|금현물|퇴직연금/.test(name) || ['연금저축', ...LIMITED].includes(type) ? '공동' : '나');
  function habit(a) {
    const k = a.kind || '', m = /매달 (?:\d+일 )?(\d+)원/.exec(k), type = k.split(',')[0].trim();
    return { owner: /소유 (나|아내|공동)/.exec(k)?.[1] || /주인 (아내|공동)/.exec(k)?.[1] || ownerBy(a.name, type), type: /퇴직연금/.test(a.name) && !LIMITED.includes(type) ? '퇴직연금' : KINDS.includes(type) ? type : '일반', amount: m ? +m[1] : 0, paid: +(/원금 (\d+)원/.exec(k)?.[1] || 0), paidAt: /원금 \d+원 (\d{4}-\d\d-\d\d)/.exec(k)?.[1] || '', seen: /파일 (\d{4}-\d\d-\d\d)/.exec(k)?.[1] || '', safe: (/안전 (.*)$/.exec(k)?.[1] || '').split('|').filter(Boolean) };
  }
  // 퇴직연금은 표시해 둔 안전자산이 없으면 이름으로 본다
  const isSafe = (m, h) => (m.type === '퇴직연금' && !m.safe.length ? SAFE.test(h.name || '') : m.safe.includes(h.code || h.name));
  const habitText = (h) => [h.type, h.owner ? `소유 ${h.owner}` : '', h.amount ? `매달 ${h.amount}원` : '', h.paid > 0 && h.paidAt ? `원금 ${h.paid}원 ${h.paidAt}` : '', h.seen ? `파일 ${h.seen}` : '', LIMITED.includes(h.type) && h.safe.length ? `안전 ${h.safe.join('|')}` : ''].filter(Boolean).join(', ');
  // 계산하기를 누른 계좌만 결과를 보여 준다. 금액 칸에는 마지막으로 적은 입금액을 미리 채운다
  function buying(a) {
    const c = view.calc[a.name]; if (!c) return null;
    const x = account(a);
    return { ...c, at: data.at.slice(5).replace('-', '/'), cash: x.cash, r: Rebalance.mix({ cash: x.cash, add: c.amount, band: (a.band ?? 5) / 100, riskLimit: LIMITED.includes(habit(a).type) ? 0.7 : 1, items: itemsOf(a, x) }) };
  }
  // 적어 둔 원금에 그 뒤의 입금과 출금을 더한 것과, 지금 금액에서 그것을 뺀 누적 수익. 원금을 안 적었으면 되짚은 첫 기록의 금액을 원금으로 보고(auto), 그것도 없으면 null
  function earned(a) {
    const h = habit(a), x = account(a);
    if (!(h.paid > 0) || !h.paidAt) {
      if (!data.paper?.past?.[a.name]?.length) return null;
      const l = assetPoints([a]), put = l.at(-1).base;
      return { put, later: 0, since: startOf(a.name)?.from || l[0].date, now: x.total, missing: x.missing, gain: x.total - put, rate: put > 0 ? (x.total - put) / put : null, auto: true };
    }
    const put = Assets.principal(h.paid, h.paidAt, netMoves(), a.name);
    return { put, later: put - h.paid, since: h.paidAt, now: x.total, missing: x.missing, gain: x.total - put, rate: put > 0 ? (x.total - put) / put : null };
  }
  // 이름이 같은 계좌만 가계부의 원금과 견준다. 한쪽에만 있는 계좌는 일부러 뺀 것일 수 있어 말하지 않는다
  const matched = (list) => (saved?.paid || []).flatMap((p) => {
    const a = list.find((x) => x.name === p.name), e = a && earned(a); if (!e) return [];
    return [{ name: a.name, put: e.put, book: p.sum, ...Savings.compare({ put: e.put, book: p.sum, last: saved.last, today: today(), flows: netMoves().filter((t) => t.account === a.name).map((t) => ({ date: t.date, sum: Assets.flow(t) })) }) }];
  });
  const gapText = (m) => (m.state === 'same' ? (Math.abs(m.gap) < 1000 ? '같습니다' : '거의 같습니다') : m.state === 'wait' ? (m.gap > 0 ? `${+m.since.slice(5, 7)}월 ${+m.since.slice(8)}일부터의 기록을 가계부에 적으면 맞습니다` : '가계부에 먼저 적은 입금을 기다립니다') : `${m.gap > 0 ? '폴리오' : '가계부'}가 ${won(Math.abs(m.gap))} 많습니다`);
  const earnedText = (e) => `<b class="${tone(e.gain)}">${sign(e.gain)}${e.rate === null ? '' : ` (${pct(e.rate)})`}</b>`;
  const lastDeposit = (a) => data.trades.filter((t) => t.account === a.name && t.type === '입금' && t.source === '직접').reduce((m, t) => (!m || t.date >= m.date ? t : m), null)?.amount || habit(a).amount || '';
  const calcForm = (a, b) => { const v = b ? b.amount || '' : lastDeposit(a); return `<form data-form="calc" data-name="${esc(a.name)}"><div class="calc"><label>${habit(a).amount ? '이번 달 넣을 금액(원)' : '넣을 금액(원)'}<input name="amount" inputmode="numeric" value="${v === '' ? '' : cnt(v)}"></label><button class="main">계산하기</button></div><p class="msg bad" role="status"></p></form>`; };
  function buyBox(a, b, band) {
    const r = b.r, o = r.orders, sells = o.some((i) => i.side === '매도'), off = r.rows.some((i) => Math.abs(i.weightAfter - i.target) > band + 1e-9);
    return `<div class="orders"><h2>${r.errors.length ? '계산하려면 확인이 필요합니다' : o.length ? (sells ? `${b.amount ? `${won(b.amount)}을 넣고 ` : ''}목표에 맞추는 매도와 매수` : `${won(b.amount || b.cash)}으로 목표에 맞춰 살 수량`) : b.amount ? '이 돈으로 살 수 있는 것이 없습니다' : off ? '지금 있는 돈으로는 맞출 수 없습니다' : '지금은 맞출 필요가 없습니다'}</h2>
      ${r.errors.length ? `<p class="small">${esc(r.errors.join(' '))}</p>` : `${o.length ? `<ol>${o.map((i) => `<li><span class="tag ${i.side === '매도' ? 's' : 'b'}">${i.side}</span><span>${esc(i.name)}</span><b class="num">${cnt(i.qty)}${unitOf(i)}</b><small class="num">1${unitOf(i)} ${won(i.price)}, 약 ${won(i.amount)}</small></li>`).join('')}</ol>` : ''}
      <p class="small">${esc(b.at)} 시세로 계산했습니다. ${!o.length ? (off ? '' : `모든 종목이 유지 구간 안에 있습니다.`) : `${sells ? '매도가 체결된 다음에 매수하세요. ' : ''}${b.cash > 0 && b.amount ? `계좌에 있던 현금 ${won(b.cash)}도 함께 씁니다. ` : ''}${sells ? '매매하고' : '사고'} 나면 현금 약 ${won(r.cashAfter)}이 남습니다.`}${r.capped ? ' 위험자산이 계좌의 70%를 넘지 않게 줄였습니다.' : ''}${off ? ' 다 맞추어도 유지 구간을 벗어난 종목이 있습니다.' : ''}</p>`}
      <div class="row">${a.autoAt || !o.length ? '' : `<button data-do="editOrders" data-name="${esc(a.name)}">매매 일지 입력</button>`}<button data-do="closeCalc" data-name="${esc(a.name)}">닫기</button></div></div>`;
  }
  // 누른 순간의 시세를 새로 받아 계산한다. 받지 못하면 마지막 시세로 계산하고 그 시각을 적는다
  async function calculate(form) {
    const amount = read(new FormData(form), 'amount') || 0, name = form.dataset.name;
    await refresh();
    view.calc[name] = { amount };
    render();
  }
  const targets = (name) => data.holdings.some((h) => h.account === name && h.target > 0);

  /* ---------- 종목 로고 ---------- */
  // 로고는 이 사이트에 함께 올려 둔 파일이라, 화면을 열어도 가진 종목이 바깥에 전해지지 않는다. 없으면 이름의 첫 글자를 보인다
  let logos = null;
  const letter = (name) => esc([...name.replace(/^[^\p{L}\p{N}]+/u, '')][0] || '?');
  function logo(code, name, us) {
    const file = logos && Logos.find(logos, code, name);
    return `<span class="logo" aria-hidden="true" data-letter="${letter(name)}">${file ? `<img src="logos/${encodeURIComponent(file)}" alt="" width="36" height="36" loading="lazy">` : logos ? letter(name) : ''}${us ? '<i></i>' : ''}</span>`;
  }

  /* ---------- 화면 ---------- */
  const pages = { dash: ['대시보드', () => dash()], dividends: ['배당금', () => dividends()], monthly: ['월간 손익', () => monthly()], accounts: ['계좌', () => accounts()], savings: ['예적금', () => savings()], stocks: ['종목', () => stocks()], assets: ['자산 기록', () => assets()], journal: ['매매 일지', () => journal()], pension: ['연금 매수', () => pension()], auto: ['자동매매', () => auto()], setting: ['설정', () => setting()] };
  const MAIN = ['dash', 'dividends', 'monthly', 'stocks'], page = () => (pages[location.hash.slice(1)] ? location.hash.slice(1) : 'dash');
  function render() {
    const tab = page(), names = data ? [...new Set([...data.accounts.map((a) => a.name), ...data.trades.map((t) => t.account)])].filter((n) => n && (!view.who || ownerOf(n) === view.who)) : [];
    if (view.account && !names.includes(view.account)) view.account = '';
    charts = [];
    document.body.classList.toggle('open', !!data);
    $('#side').hidden = $('#tabs').hidden = $('#refresh').hidden = !data;
    $('#who').hidden = !data || tab === 'setting' || tab === 'auto' || tab === 'savings' || !names.length;
    $('#whose').hidden = !data || tab === 'setting' || tab === 'auto';
    $('#whose').innerHTML = data ? seg('who', [['', '전체'], ...Savings.OWNERS.map((o) => [o, o])], view.who) : '';
    $('#account').innerHTML = `<option value="">모든 계좌</option>${names.map((n) => `<option value="${esc(n)}" ${n === view.account ? 'selected' : ''}>${esc(n)}</option>`).join('')}`;
    $('#title').textContent = data ? pages[tab][0] : '폴리오';
    $('#when').textContent = data ? (sample ? data.at : data.at.slice(5, 16).replace('-', '/') + ' 기준') : '';
    $$('[data-page]').forEach((x) => (x.dataset.page === tab || (x.dataset.page === 'more' && !MAIN.includes(tab)) ? x.setAttribute('aria-current', 'page') : x.removeAttribute('aria-current')));
    $('#app').innerHTML = data ? (sample ? '<div class="warnbox">예시 자료를 보고 있습니다. <button class="text" data-do="disconnect">구글 시트 연결하기</button></div>' : '') + (view.who && !picked().length && !['savings', 'setting', 'auto'].includes(tab) ? nobody() : pages[tab][1]()) : welcome();
    if (data) drawCharts();
  }

  const nobody = () => `<section><h2>${whoseText()} 계좌가 아직 없습니다</h2><p>계좌를 만들거나, 이미 있는 계좌의 주인을 바꾸면 여기에 나옵니다.</p><div class="row"><button class="main" data-do="editAccount" data-name="">계좌 만들기</button>${data.accounts.length ? '<button data-do="editOwners">계좌 주인 정하기</button>' : ''}</div></section>${savingCard()}`;
  const welcome = () => `<section><h2>구글 시트를 연결해 주세요</h2><p>계좌와 거래는 내 구글 시트에만 저장됩니다. 설치 안내에서 만든 웹 앱 URL과 휴대폰용 접속 키를 넣으면 됩니다.</p>
    <form data-form="connect"><label>웹 앱 URL<input name="url" type="url" autocomplete="off" placeholder="https://script.google.com/…/exec" required></label>
    <div class="row"></div><label>접속 키<input name="key" type="password" autocomplete="off" required></label>
    <p class="msg bad" role="status"></p><div class="row"><button class="main">연결하기</button><button type="button" data-do="sample">예시로 둘러보기</button></div></form>
    <p class="small">증권사 API 키나 계좌번호는 넣지 마세요. 이 앱은 필요로 하지 않습니다.</p></section>`;

  /* ---------- 자동매매 ---------- */
  const usd = (n) => (+n || 0).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 }) + '달러', ago = (s) => (s < 90 ? '방금' : s < 5400 ? `${Math.round(s / 60)}분 전` : s < 129600 ? `${Math.round(s / 3600)}시간 전` : `${Math.round(s / 86400)}일 전`);
  const LOST = 240;                       // iMac이 이만큼(초) 소식이 없으면 끊긴 것으로 본다
  let botAt = data?.botAt || Date.now();  // 저장해 둔 상태는 받은 때부터 나이를 센다
  const since = () => Math.round((Date.now() - botAt) / 1000);
  const ZONE = { 사는: ['매수 구간', 'up'], '그대로 두는': ['유지 구간', ''], 파는: ['매도 구간', 'down'] };
  const TINT = { 사는: 'up', 파는: 'down' }, W = 34;
  // 매도 기준가와 매수 기준가 사이 어디에 현재가가 있는지 보여 주는 막대
  function gauge(g) {
    const x = Gauge.read(g.line || '');
    if (!x) return `<p class="small" style="margin:4px 0 0">${g.line ? esc(g.line) : '평일 밤 10시 35분 확인이 끝나면 현재가와 매수·매도 기준가가 막대로 나옵니다.'}</p>`;
    const d2 = (n) => n.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 }), at = Gauge.spread(x.marks.map((m) => m.at), W), next = x.next.map((n) => `${Math.abs(n.move * 100).toFixed(1)}% ${n.move > 0 ? '오르면' : '내리면'} ${ZONE[n.zone][0]}`).join(', ');
    return `<div class="gauge" role="img" aria-label="${esc(g.signal || '')} 현재가 ${d2(x.price)}달러, ${x.marks.map((m) => `${m.name} ${d2(m.value)}달러`).join(', ')}">
      <div class="now num" style="left:${Gauge.spread([x.at], 50)[0]}%">${esc(g.signal || '')} 현재가<br><b>${d2(x.price)}</b></div>
      <div class="lane">${x.zones.map((z) => `<i class="${TINT[z.zone] || ''}" style="left:${z.left}%;width:${z.width}%"></i>${z.room > 14 ? `<span class="${TINT[z.zone] || ''}" style="left:${z.text}%;width:${z.room}%">${ZONE[z.zone][0].slice(0, 2)}</span>` : ''}`).join('')}${x.marks.map((m) => `<em style="left:${m.at}%"></em>`).join('')}<u style="left:${x.at}%"></u></div>
      <div class="marks num">${x.marks.map((m, i) => `<small style="left:${at[i]}%;width:${W}%">${m.name}<br><b>${d2(m.value)}</b></small>`).join('')}</div></div>
      <p class="small" style="margin:4px 0 0">${[next && `지금 기준으로 ${next}입니다.`, x.note].filter(Boolean).join(' ')}</p>`;
  }
  const bundle = (g) => `<li><div class="item"><b>${esc(g.name)}</b><b class="${ZONE[g.zone]?.[1] || 'soft'}">${ZONE[g.zone]?.[0] || '확인 전'}</b>
    <small>${g.codes.map(([c]) => esc(c)).join(', ')}</small><small class="num">3분할 중 ${cnt(g.units)}번 매수</small></div>
    ${gauge(g)}<p class="small" style="margin:4px 0 0">맡긴 돈 ${usd(g.pot)}</p></li>`;
  // 자동매매의 수익. 전체는 지금 금액(남은 현금과 받은 분배금 포함)에서 맡긴 돈을 뺀 것이라 수수료와 이미 판 손익이 들어 있다. 종목은 산 가격과 견준 것이다
  const usdSign = (v) => { const n = Math.round(v * 100) / 100 || 0; return `${n > 0 ? '+' : n < 0 ? '-' : ''}${usd(Math.abs(n))}`; };
  function botGain(s) {
    const held = (s.held || []).map((h) => { const price = +s.prices?.[h.code] || 0, cost = h.qty * h.avg, gain = price && cost > 0 ? h.qty * price - cost + (+s.dividends?.now?.[h.code] || 0) : null; return { ...h, value: h.qty * (price || h.avg), gain, rate: gain === null ? null : gain / cost }; });
    const paid = +s.dividends?.all || 0, total = add(held, (h) => h.value) + (+s.cash || 0) + paid, gain = total - s.capital;
    return { held, paid, total, gain, rate: s.capital > 0 ? gain / s.capital : 0, blind: held.some((h) => h.gain === null) };
  }
  // 자동매매가 가진 ETF마다 수량과 비중. 비중은 남은 현금까지 더한 전체에서 차지하는 몫이다
  function shareTable(s) {
    if (!s.capital) return '';
    const held = new Map((s.held || []).map((h) => [h.code, h])), codes = [...new Set([...(s.bundles || []).flatMap((g) => g.codes.map(([c]) => c)), 'SGOV', ...held.keys()])], old = codes.some((c) => held.has(c) && !s.prices?.[c]);
    const g = botGain(s), by = new Map(g.held.map((h) => [h.code, h])), total = g.total, wide = pc.matches;
    const row = (name, qty, value, h) => `<tr${value || qty === '' ? '' : ' class="soft"'}><td>${name}</td><td class="n">${qty}</td>${wide ? `<td class="n">${h ? usd(h.avg) : ''}</td>` : ''}<td class="n">${Math.round(value).toLocaleString('en-US')}</td>${wide ? `<td class="n ${h?.gain ? tone(h.gain) : ''}">${h ? (h.gain === null ? '-' : usdSign(h.gain)) : ''}</td>` : ''}<td class="n ${h?.gain ? tone(h.gain) : ''}">${h ? (h.rate === null ? '-' : pct(h.rate, 2)) : ''}</td><td class="n">${total > 0 ? (value / total * 100).toFixed(1) : '0.0'}%</td></tr>`;
    return `<h3>가진 ETF와 수익률</h3><table class="etf"><tr><th>종목</th><th class="n">수량</th>${wide ? '<th class="n">평균 단가</th>' : ''}<th class="n">금액(달러)</th>${wide ? '<th class="n">손익</th>' : ''}<th class="n">수익률</th><th class="n">비중</th></tr>${codes.map((c) => row(esc(c) + (c === 'SGOV' ? ' <small>쉬는 돈</small>' : ''), `${cnt(by.get(c)?.qty || 0)}주`, by.get(c)?.value || 0, by.get(c))).join('')}${row('남은 현금', '', +s.cash || 0)}${g.paid ? row('받은 분배금', '', g.paid) : ''}<tr><th>합계</th><td></td>${wide ? '<td></td>' : ''}<td class="n"><b>${Math.round(total).toLocaleString('en-US')}</b></td>${wide ? `<td class="n ${tone(g.gain)}"><b>${usdSign(g.gain)}</b></td>` : ''}<td class="n ${tone(g.gain)}"><b>${pct(g.rate, 2)}</b></td><td class="n">100%</td></tr></table>
      <p class="small" style="margin-top:8px">${held.size ? (old ? '시세를 받지 못한 종목은 산 가격으로 계산했습니다. ' : '최근 시세로 계산했고 10분쯤 늦을 수 있습니다. ') : ''}종목 수익률은 산 가격과 견준 것이고, 합계는 맡긴 돈과 견준 것이라 매매 수수료와 매도 손익이 들어 있습니다. ${s.dividends ? '분배금은 세금을 뺀 계산 값으로, 기준일이 지나면 바로 더합니다. 실제 입금은 며칠 뒤입니다. ' : '분배금은 아직 넣지 않았습니다. '}모두 달러 기준이고 환율은 넣지 않았습니다. ${s.park === false && !held.has('SGOV') ? 'SGOV에 쉬는 돈을 넣는 기능은 꺼져 있습니다.' : ''}</p>`;
  }
  function botBox() {
    const b = data.bot; if (!b) return '';           // iMac의 연결 프로그램을 설치하기 전
    const s = b.status, age = b.age + since(), lost = age > LOST, w = b.waiting && { ...b.waiting, age: b.waiting.age + since() };
    const waiting = w && !(w.act === 'start' && w.age > 660), late = waiting && (lost || w.age > 120);
    const [tone_, title] = lost ? ['bad', 'iMac과 연락이 끊겼습니다'] : { on: ['good', '정상으로 돌고 있습니다'], warn: ['mid', '돌고 있지만 살펴볼 것이 있습니다'], stop: [s.canStart ? 'idle' : 'bad', s.canStart ? '멈춰 두었습니다' : '문제가 있어 스스로 멈췄습니다'], off: ['idle', '실제 주문이 꺼져 있습니다'] }[s.state] || ['mid', '상태를 알 수 없습니다'];
    const lines = [lost ? `마지막 소식은 ${ago(age)}입니다. iMac이 꺼졌거나 잠들었을 수 있고, 그동안은 사고파는 주문이 나가지 않을 수 있습니다.` : '', s.state === 'stop' ? (s.canStart ? '새로 사지도, 신호가 나와도 팔지도 않습니다.' : `이유: ${s.reason || '모름'}. iMac에서 확인하고 resume으로 풀어 주세요.`) : '', s.state === 'off' ? '켜는 것은 iMac에서만 할 수 있습니다.' : '', ...(s.warn || [])].filter(Boolean);
    const held = botGain(s).held.map((h) => `<li><div class="item"><b>${esc(h.code)}</b><b class="num">${cnt(h.qty)}주</b><small>평균 ${usd(h.avg)}</small><small class="num ${h.gain ? tone(h.gain) : ''}">${h.gain === null ? '' : `${usdSign(h.gain)} (${pct(h.rate, 2)})`}</small></div></li>`).join('');
    const mark = (o) => (o.filled ? `${cnt(o.filled)}주 × ${usd(o.price)}` : { done: '체결 안 됨', rejected: '거절됨', sent: '체결 기다리는 중', sending: '결과 모름' }[o.status] || esc(o.status));
    const race = raceOf(s);
    const heldList = `${held ? `<ul class="list">${held}</ul>` : s.capital ? '<p class="small" style="margin-top:12px">지금 가진 종목은 없습니다.</p>' : ''}`, orders = `${s.orders?.length ? `<ul class="list">${s.orders.map((o) => `<li><div class="item"><span>${esc(o.code)} ${o.side === 'buy' ? '매수' : '매도'} ${cnt(o.qty)}주</span><span class="num">${mark(o)}</span><small>${esc(o.day.replace(/-/g, '.'))} 미국 날짜${o.status === 'rejected' && o.note ? `, ${esc(o.note)}` : ''}</small><span></span></div></li>`).join('')}</ul>` : '<p class="small">아직 낸 주문이 없습니다.</p>'}`;
    const ran = `<p class="small">${s.ran ? `마지막 확인 ${esc(s.ran.slice(5).replace('-', '/'))}` : '아직 확인한 적이 없습니다'}${s.bundles?.length ? `${/기준일 (\d{4}-\d\d-\d\d)/.test(s.signal) ? `, ${/기준일 (\d{4}-\d\d-\d\d)/.exec(s.signal)[1].slice(5).replace('-', '/')} 종가 기준. 가격은 달러입니다.` : ''}` : s.signal ? `<br>${esc(s.signal).replace(/\n|&#10;/g, '<br>')}` : ''}</p>`;
    return `${pc.matches ? '<div class="two" id="bot"><section>' : '<section id="bot">'}<h2>미국 ETF 자동매매</h2><p class="lamp ${tone_}" role="status"><b>${title}</b></p>
      ${lines.map((t) => `<p class="small">${esc(t)}</p>`).join('')}
      ${waiting ? `<p class="small"><b>${w.act === 'stop' ? '정지' : '시작'} 요청을 보냈습니다.</b> ${late ? `iMac이 아직 답하지 않았습니다. ${w.act === 'stop' ? '주문이 계속 나갈 수 있으니 급하면 증권 앱을 확인하고 iMac에서 stop을 실행해 주세요.' : ''}` : 'iMac이 받으면 표시가 바뀝니다. 보통 1분 안에 됩니다.'}</p>` : s.done?.result && (s.state !== 'stop' || s.canStart) ? `<p class="small">마지막 요청(${esc((s.done.at || '').slice(5).replace('-', '/'))}): ${esc(s.done.result)}</p>` : ''}
      <div class="row">${s.state === 'on' || s.state === 'warn' ? `<button class="bad" data-do="botAsk" data-act="stop" ${waiting && w.act === 'stop' ? 'disabled' : ''}>정지</button>` : ''}${s.state === 'stop' && s.canStart ? `<button class="main" data-do="botAsk" data-act="start" ${lost || waiting && w.act === 'start' ? 'disabled' : ''}>시작</button>` : ''}</div>
      ${s.capital ? `<dl class="stats">${((g) => `<div><dt>지금 금액</dt><dd class="num">${usd(g.total)}</dd></div><div><dt>수익${g.blind ? ' (시세 없는 종목 제외)' : ''}</dt><dd class="num ${tone(g.gain)}">${usdSign(g.gain)} <small class="${tone(g.gain)}">${pct(g.rate, 2)}</small></dd></div>`)(botGain(s))}<div><dt>처음 맡긴 돈</dt><dd class="num">${usd(s.capital)}</dd></div><div><dt>안 쓰고 남은 돈</dt><dd class="num">${usd(s.cash)}</dd></div></dl>` : ''}
      ${race.length > 1 ? `<h3>수익률 비교</h3><div class="keys race">${RACE.map(([n, c], i) => `<span style="--c:${c}">${n} <b class="num ${tone(race.at(-1).v[i])}">${pct(race.at(-1).v[i], 2)}</b></span>`).join('')}</div>${chart('race', (b) => raceChart(b, race))}` : ''}
      ${pc.matches && s.capital ? '' : heldList}
      ${pc.matches ? `${shareTable(s)}<h3>주문</h3>${orders}</section>
      <section><h2>신호</h2>${ran}${s.bundles?.length ? `<ul class="list">${s.bundles.map(bundle).join('')}</ul>` : ''}</section></div>`
        : `<details open><summary>신호와 주문 기록</summary>${ran}
      ${shareTable(s)}${s.bundles?.length ? `<h3>신호</h3><ul class="list">${s.bundles.map(bundle).join('')}</ul><h3>주문</h3>` : ''}
      ${orders}</details></section>`}`;
  }
  // 자동매매를 시작하기 바로 전 종가를 0%로 둔 수익률. iMac이 [YYMMDD, 자동매매, S&P500, 나스닥100, 반도체]를 0.01% 단위로 보낸다
  const RACE = [['내 수익률', 'var(--s1)'], ['S&amp;P500', 'var(--s3)'], ['나스닥100', 'var(--s4)'], ['반도체', 'var(--s7)']];
  function raceOf(s) {
    const l = (s.trend || []).map(([d, ...v]) => ({ date: `20${String(d).replace(/(..)(..)(..)/, '$1-$2-$3')}`, v: v.map((x) => x / 10000) })), g = botGain(s);
    if (l.length && s.capital && !g.blind) l.at(-1).v[0] = g.rate;      // 위에 적힌 수익률과 같은 값으로 끝낸다
    return l;
  }
  function takeBot(out) { data.bot = out.bot; data.botAt = botAt = Date.now(); if (!sample) store(DATA, data); }
  function drawBot() {
    if ($('#todo')) $('#todo').innerHTML = todo();
    const el = $('#bot'); if (!el) return;
    charts = charts.filter(([id]) => id !== 'race');
    const was = $('details', el)?.open; el.outerHTML = botBox();
    drawCharts('race');
    if (was !== undefined) $('#bot details').open = was;
  }
  // 자동매매나 대시보드 화면을 보고 있을 때만 새로 묻는다. 요청을 보낸 뒤에는 자주 묻는다
  let botNext = 0, botBusy = false;
  async function pollBot() {
    if (document.hidden || !conf || sample || !data?.bot || !$('#bot, #todo') || botBusy || busy || Date.now() < botNext) return;
    botBusy = true;
    try { takeBot(await api({ action: 'bot' })); } catch { /* 마지막 소식의 나이가 계속 늘어 끊긴 것으로 보인다 */ }
    botBusy = false; botNext = Date.now() + (data?.bot?.waiting ? 8000 : 30000);
    drawBot();
  }
  setInterval(pollBot, 4000);
  function botAsk(act) {
    const holding = data.bot.status.held?.length;
    open(`<form data-form="bot" data-act="${act}"><h2>${act === 'stop' ? '자동매매를 멈출까요?' : '자동매매를 다시 시작할까요?'}</h2>
      ${act === 'stop' ? `<p>iMac이 1분 안에 받아 새 주문을 막습니다.</p><p>${holding ? '<b>지금 가진 종목은 팔지 않고 그대로 둡니다.</b> 멈춘 동안에는 파는 신호가 나와도 팔지 않습니다.' : '멈춘 동안에는 사는 신호가 나와도 사지 않습니다.'} 이미 나간 주문은 증권 앱에서 직접 취소해야 합니다.</p>`
        : `<p>iMac에서 켜 둔 계좌와 맡긴 돈 ${usd(data.bot.status.capital)} 그대로 다시 돕니다.</p><p><b>신호가 나오면 확인을 묻지 않고 실제 주문이 나갑니다.</b></p>`}${foot(act === 'stop' ? '정지하기' : '시작하기')}</form>`);
  }

  /* ---------- 자료 모으기. 위쪽에서 고른 계좌만 센다 ---------- */
  let built = null, builtFrom = null, old = [], kept = [], keptFrom = null;
  // iMac이 보낸 "새로 시작한 날"이 있는 계좌는 그 전의 거래를 화면에서 뺀다. 시트의 기록은 그대로 두고, 엑셀로 내보낼 때 따로 담는다
  const startOf = (name) => data.paper?.start?.[name];
  function counted() {
    if (keptFrom?.[0] !== data.trades || keptFrom?.[1] !== data.paper) { const is = (t) => Assets.early(t, startOf(t.account)); kept = data.paper?.start ? data.trades.filter((t) => !is(t)) : data.trades; old = data.paper?.start ? ledgerRows(data.trades.filter(is)) : []; keptFrom = [data.trades, data.paper]; }
    return kept;
  }
  // 원금을 셀 때만 쓴다. 잠시 나갔다 돌아온 주식은 넣고 뺀 돈으로 세지 않는다
  let moneyOf = null, money = [];
  function netMoves() { const l = counted(); if (moneyOf !== l) { money = Assets.returned(l); moneyOf = l; } return money; }
  // 증권사의 평균 단가에는 빼 둔 옛 거래가 섞여 있어, 새로 시작한 계좌는 시작한 뒤의 거래로 다시 구한다(수수료 포함). 수량이 맞을 때만 쓴다
  let ownOf = null, own = [];
  function valued(h) {
    if (!startOf(h.account) || !(h.qty > 0)) return L.valueOf(h);
    if (ownOf !== counted()) { own = L.build(kept).positions; ownOf = kept; }
    const same = own.filter((p) => p.account === h.account && Math.abs(p.qty - h.qty) < 1e-6), p = same.find((x) => (h.code && x.code === h.code) || x.name === h.name) || (same.length === 1 ? same[0] : null);
    return L.valueOf(p && !p.unsure ? { ...h, avg: p.cost / p.qty } : h);
  }
  const ledgerRows = (trades) => L.build(trades, data.holdings).rows.map((t) => ({ ...t, date: TradeDay.traded(t) })).sort((a, b) => (a.date < b.date ? -1 : a.date > b.date ? 1 : 0)).reverse();
  // 거래와 보유가 그대로면 앞서 계산한 손익을 다시 쓴다
  function ledger() {
    const list = counted();
    if (builtFrom?.[0] !== list || builtFrom?.[1] !== data.holdings) { built = ledgerRows(list); builtFrom = [list, data.holdings]; }
    return built;
  }
  // 계좌 주인(나, 아내, 공동)과 계좌로 거른다
  const ownerOf = (name) => habit(data.accounts.find((a) => a.name === name) || { name }).owner;
  const mine = (t) => (view.account ? t.account === view.account : !view.who || ownerOf(t.account) === view.who), picked = () => data.accounts.filter((a) => (view.account ? a.name === view.account : !view.who || habit(a).owner === view.who)), whoseText = () => (view.who === '나' ? '내' : view.who);
  const rowsAll = () => ledger().filter(mine), inYear = (l) => (view.year ? l.filter((t) => t.date.startsWith(view.year)) : l);
  const add = (l, f) => l.reduce((s, x) => s + (f(x) || 0), 0);
  const group = (l, key, f) => { const m = new Map(); for (const x of l) m.set(key(x), (m.get(key(x)) || 0) + f(x)); return [...m].sort((a, b) => b[1] - a[1]); };
  const yearsOf = () => [...new Set(ledger().map((t) => t.date.slice(0, 4)))];
  const ym = (m) => (m.length === 4 ? `${m}년` : `${m.slice(0, 4)}년 ${+m.slice(5)}월`), dot = (d) => d.replace(/-/g, '.');
  const profit = (l) => { const s = L.summarize(l); return { ...s, interest: s.interest - s.paid }; };
  // 고른 해는 달마다, 전체는 해마다 나눈다. 아직 오지 않은 달은 뺀다
  function periods(l) {
    const now = today(), m = new Map();
    if (view.year) { for (let i = 1; i <= 12; i++) { const k = `${view.year}-${String(i).padStart(2, '0')}`; if (k <= now.slice(0, 7)) m.set(k, []); } }
    else if (l.length) for (let y = +l.at(-1).date.slice(0, 4); y <= +now.slice(0, 4); y++) m.set(String(y), []);
    for (const t of l) { const k = t.date.slice(0, view.year ? 7 : 4); if (!m.has(k)) m.set(k, []); m.get(k).push(t); }
    return [...m].map(([month, list]) => ({ month, list, ...profit(list) }));
  }
  const dividendOf = (t) => L.gross(t) - (+t.tax || 0);
  // 달러로 받은 배당은 단가 칸에 그날 환율이 들어 있다. 환율이 없으면(다른 통화이거나 옛 기록) null
  const dollarsOf = (t) => (t.type === '배당' && !t.code && !(+t.qty) && +t.price > 500 && +t.price < 5000 ? dividendOf(t) / t.price : null);
  const bucks = (n) => '$' + n.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
  // iMac은 해외 종목을 코드 없이 보낸다. 이름만 있는 국내 종목은 다른 기록의 코드로 알아본다
  const listed = () => { const s = new Set(); for (const x of [...data.trades, ...data.holdings]) if (x.code && x.name) s.add(x.name); return (t) => (t.code || s.has(t.name) ? '국내' : '해외'); };
  // 펀드(이름 끝이 C-Re 같은 종류)는 기준가가 1,000좌 값이라 천 좌로 센다
  const unitOf = (x) => (isGold(x) ? 'g' : !x.code && / C(-\S+|pe)$/.test(x.name) ? '천좌' : '주');
  const isGold = (h) => /금 ?99|금현물/.test(h.name) || (!h.code && /금현물/.test(h.account));
  function kindOf(h) {
    if (coin(h)) return '외화 현금';
    if (isGold(h) || /골드|KRX금/.test(h.name)) return '금';
    if (/TDF/i.test(h.name)) return 'TDF';
    if (SAFE.test(h.name) || /SGOV|BIL\b|TREASURY|초단기/i.test(h.name)) return '채권·예금형';
    if (!h.code || /미국|나스닥|S&P|다우|필라델피아|글로벌|인도|차이나|중국|일본|유럽|베트남|선진국|신흥국/i.test(h.name)) return '해외 주식';
    return '국내 주식';
  }
  const onlyPaid = (list) => list.filter((a) => { const h = habit(a); return h.paid > 0 && h.paidAt && !data.paper?.past?.[a.name]?.length && data.trades.some((t) => t.account === a.name && t.type === '입금'); }).map((a) => a.name);
  // 시트에 쌓인 날마다의 순자산에, 지금 화면의 금액을 오늘 값으로 얹는다
  function assetPoints(list = picked(), fill = false) {
    const who = list.map((a) => a.name), now = today(), real = (data.history || []).filter((r) => r.date < now), live = [], began = new Map();
    for (const r of data.history || []) if (!began.has(r.account) || r.date < began.get(r.account)) began.set(r.account, r.date);
    // 기록이 시작되기 전은 iMac이 거래를 되짚어 추정한 값으로 잇는다
    const base = [...Assets.past(data.paper?.past, began, now), ...real].filter((r) => !startOf(r.account) || r.date >= Assets.clean(startOf(r.account))), from = who.map((n) => began.get(n) || now).sort()[0] || now;
    for (const a of list) { const v = Assets.worth(a, data.holdings), was = (data.history || []).find((r) => r.date === now && r.account === a.name)?.value; if (v !== null || was !== undefined) live.push({ date: now, account: a.name, value: v ?? was }); }
    const typed = Object.fromEntries(list.map((a) => [a.name, habit(a)]).filter(([, h]) => h.paid > 0 && h.paidAt).map(([n, h]) => [n, { paid: h.paid, at: h.paidAt }]));
    // 새로 시작한 계좌는 시작한 날부터 넣고 뺀 돈이 원금이다
    for (const n of who) { const s = startOf(n); if (s && !(typed[n]?.at >= s.from)) typed[n] = { paid: 0, at: new Date(Date.parse(s.from) - 864e5).toISOString().slice(0, 10) }; }
    // 그래프에서만: 매매를 되짚을 수 없고 넣은 돈만 아는 계좌(IRP)는 그때까지의 원금을 금액으로 두어, 기록이 시작된 날 그래프가 갑자기 뛰지 않게 한다
    if (fill) for (const n of onlyPaid(list)) for (const date of new Set(base.map((x) => x.date))) { const value = Assets.paidOn(typed[n].paid, typed[n].at, netMoves(), n, date); if (value > 0 && date < (began.get(n) || now)) base.push({ date, account: n, value }); }
    return Assets.points([...base, ...live], netMoves(), who, typed).map((x) => (x.date < from ? { ...x, guess: true } : x));
  }

  // 고른 계좌가 모두 넣은 돈만 아는 계좌(IRP)인지. 이때 과거 금액은 계산한 순자산이 아니라 원금이다
  const allPaid = () => onlyPaid(picked()).length === picked().length;
  const worthTip = (x) => { const g = x.value - x.base; return `${dot(x.date)}${x.guess ? (allPaid() ? ' 추정' : ' 계산') : ''}<br>순자산 <b>${won(x.value)}</b><br>원금 <b>${won(x.base)}</b><br>원금 대비 손익 <b>${sign(g)}${x.base > 0 ? ` (${pct(g / x.base)})` : ''}</b>`; };
  const worthKey = (x) => { const g = x.value - x.base; return `<dl class="duo"><div><dt><i></i>원금</dt><dd class="num">${won(x.base)}</dd></div><div><dt>원금 대비 손익</dt><dd class="num ${tone(g)}">${sign(g)}${x.base > 0 ? ` <small class="${tone(g)}">${pct(g / x.base)}</small>` : ''}</dd></div></dl>`; };
  const worthChart = (id, list, name) => chart(id, (b) => lineChart(b, list, `${name} 순자산과 원금 추이, 끝 날 순자산 ${won(list.at(-1).value)}, 원금 ${won(list.at(-1).base)}`, worthTip));

  /* ---------- 공통 조각 ---------- */
  // 넓은 화면에서는 목록 대신 표로 보여 준다. heads: 제목 앞에 #이 있으면 숫자 칸
  const pc = matchMedia('(min-width:1000px)'); pc.addEventListener('change', () => { if (data && !dialog.open) render(); });
  const table = (heads, rows) => `<div class="wide"><table class="pc"><thead><tr>${heads.map((h) => `<th${h[0] === '#' ? ' class="n"' : ''}>${h.replace('#', '')}</th>`).join('')}</tr></thead><tbody>${rows.map(([cells, attr = '']) => `<tr ${attr}>${cells.map((c, i) => { const [t, k = ''] = Array.isArray(c) ? c : [c]; return `<td class="${heads[i][0] === '#' ? 'n num ' : ''}${k}">${t}</td>`; }).join('')}</tr>`).join('')}</tbody></table></div>`;
  // 외화 현금 한 칸. 외화 금액을 크게, 원화로 바꾼 금액과 환율을 작게
  const coinFig = (h) => fig(`${esc(coin(h))} 현금`, `${(+h.qty || 0).toLocaleString('ko-KR', { maximumFractionDigits: 2 })}${esc(coin(h))}`, h.value === null ? '환율을 모릅니다' : `${won(h.value)}, 1${esc(coin(h))}에 ${(+h.use || 0).toLocaleString('ko-KR', { maximumFractionDigits: 2 })}원`);
  const fig = (t, v, s = '', c = '') => `<div><dt>${t}</dt><dd class="num ${c}">${v}${s ? `<small>${s}</small>` : ''}</dd></div>`;
  // 그래프의 기간. 직접 고른 기간은 view.from과 view.to에 둔다
  const spanStart = () => (view.span === 'set' ? view.from : view.span ? new Date(Date.parse(today()) - view.span * 864e5).toISOString().slice(0, 10) : ''), spanEnd = () => (view.span === 'set' && view.to < today() ? view.to : today());
  const inSpan = (l) => l.filter((x) => x.date >= spanStart() && x.date <= spanEnd());
  const spanPick = () => seg('span', [[183, '6개월'], [365, '1년'], [0, '전체'], ['set', '기간 설정']], view.span);
  const spanForm = (first, sum = '') => (view.span !== 'set' ? '' : `<form class="span" data-form="span"><label>시작일<input type="date" name="from" value="${view.from}" min="${first}" max="${today()}" required></label><label>끝일<input type="date" name="to" value="${view.to}" min="${first}" max="${today()}" required></label><button class="main">보기</button></form>${sum}`);
  // 고른 기간에 넣은 돈과 손익. 원금만 아는 계좌(IRP)는 손익이 하루에 몰려 있으므로, 추정한 날부터 셀 때는 뺀다
  function spanSum(list) {
    if (view.span !== 'set') return '';
    const paid = onlyPaid(list), full = inSpan(assetPoints(list, true)), skip = full[0]?.guess && paid.length < list.length ? paid : [], l = skip.length ? inSpan(assetPoints(list.filter((a) => !skip.includes(a.name)))) : full, a = l[0], b = l.at(-1);
    if (l.length < 2) return '';
    const put = b.base - a.base, gain = b.value - a.value - put;
    return `<p class="spansum num">${dot(a.date)} ~ ${dot(b.date)}<span>손익 <b class="${tone(gain)}">${sign(gain)}</b></span><span>더 넣은 돈 <b>${sign(put)}</b></span>${skip.length ? `<small>${skip.map(esc).join(', ')} 제외</small>` : ''}</p>`;
  }
  const noSpan = '<p style="padding:28px 0 20px">이 기간에는 그릴 기록이 모자랍니다. 기간을 더 길게 골라 주세요.</p>';
  // 계좌 탭의 순자산과 원금 판. 모든 계좌와 한 계좌가 같은 모양이다
  function worthCard(id, list, name, title, total, day) {
    const all = assetPoints(list, true), thin = Curve.thin(inSpan(all), false), l = thin.list;
    return `<div class="hero"><div class="sums"><div><p>${title}</p><p class="big num">${won(total)}</p><p>${dayWord(true)} <b class="${tone(day)}">${daily(day)}</b></p></div>${all.length > 1 ? worthKey(all.at(-1)) : ''}</div>
      ${all.length > 1 ? `<div class="top">${spanPick()}</div>${spanForm(all[0].date, spanSum(list))}` : ''}${l.length > 1 ? worthChart(id, l, name) : all.length > 1 ? noSpan : `<p style="padding:20px 0 12px">${data.history ? '순자산은 날마다 쌓입니다. 기록이 이틀 이상이면 선이 그려집니다.' : '순자산을 날마다 저장하려면 구글 시트의 스크립트를 새 판으로 바꿔야 합니다.'}</p>`}</div>`;
  }
  const seg = (k, opts, now) => `<div class="seg" role="group">${opts.map(([v, t]) => `<button data-do="set" data-k="${k}" data-v="${v}" aria-pressed="${String(v) === String(now)}">${t}</button>`).join('')}</div>`;
  const yearPick = () => `<label class="year"><span>기간</span><select data-view="year"><option value="">전체 기간</option>${[...new Set([today().slice(0, 4), ...yearsOf()])].map((y) => `<option value="${y}" ${y === view.year ? 'selected' : ''}>${y}년</option>`).join('')}</select></label>`;
  const shares = (list, total) => `<ul class="rows">${list.map(([n, v, s]) => `<li><b>${esc(n)}</b><b class="num">${won(v)}</b><small>${s || ''}</small><small class="num">${total > 0 ? (v / total * 100).toFixed(1) : '0.0'}%</small><div class="track"><i style="width:${total > 0 ? Math.min(100, Math.max(0, v / total * 100)).toFixed(1) : 0}%"></i></div></li>`).join('')}</ul>`;
  // 종류마다 색이 정해져 있어 순서나 개수가 바뀌어도 색은 그대로다
  const HUE = { '해외 주식': 1, '국내 주식': 2, '채권·예금형': 3, 금: 4, '외화 현금': 5, '원화 현금': 6, 예적금: 7 };
  function ring(list, total) {
    const live = list.filter((x) => x[1] > 0), top = live.reduce((a, b) => (b[1] > a[1] ? b : a), live[0]), R = 80, L_ = 2 * Math.PI * R, gap = live.length > 1 ? 4 : 0; let at = 0;
    const arcs = live.map(([n, v]) => { const len = v / total * L_, out = `<circle cx="95" cy="95" r="${R}" style="stroke:var(--s${HUE[n] || 6});stroke-width:22;stroke-dasharray:${Math.max(1, len - gap).toFixed(1)} ${L_.toFixed(1)};stroke-dashoffset:${(-at).toFixed(1)}"/>`; at += len; return out; }).join('');
    return `<div class="ring"><figure><svg viewBox="0 0 190 190" aria-hidden="true">${arcs}</svg><p>${esc(top?.[0] || '')}<b class="num">${total > 0 ? (top[1] / total * 100).toFixed(0) : 0}%</b></p></figure><ul>${list.map(([n, v]) => `<li style="--c:var(--s${HUE[n] || 6})"><b>${esc(n)}</b><span class="num">${won(v)}</span><small class="num">${total > 0 ? (v / total * 100).toFixed(1) : '0.0'}%</small></li>`).join('')}</ul></div>`;
  }
  const nothing = () => `<section><h2>아직 거래 기록이 없습니다</h2><p>iMac 프로그램이 매일 저녁 거래를 읽어 오면 저절로 채워집니다. 직접 적거나 거래내역 파일로 넣을 수도 있습니다.</p><div class="row"><button class="main" data-do="import">거래내역 넣기</button><button data-do="editTrade" data-id="">입금과 매매 적기</button></div></section>`;
  const ICON = { ok: 'M4 12l5 5L20 6', look: 'M12 4v10M12 19v.01' };
  const icon = (k) => `<svg viewBox="0 0 24 24" aria-hidden="true"><path d="${ICON[k]}"/></svg>`;

  /* ---------- 그래프 ---------- */
  let charts = [];
  const chart = (id, draw) => { charts.push([id, draw]); return `<figure id="${id}"></figure>`; };
  const drawCharts = (only) => { for (const [id, draw] of charts) { if (only && id !== only) continue; const b = document.getElementById(id); if (b?.clientWidth) draw(b); } };
  function scale(lo, hi) {
    const raw = (hi - lo) / 4 || 1, u = 10 ** Math.floor(Math.log10(raw)), step = [1, 2, 5, 10].find((k) => k * u >= raw) * u, min = Math.floor(lo / step) * step, max = Math.max(min + step, Math.ceil(hi / step) * step), ticks = [];
    for (let v = min; v <= max + step / 2; v += step) ticks.push(Math.round(v));
    return { min, max, ticks };
  }
  const plot = (W, H, label, body) => `<svg viewBox="0 0 ${W} ${H}" height="${H}" role="img" tabindex="0" aria-label="${esc(label)}. 좌우 화살표로 옮깁니다.">${body}</svg><div class="tip" hidden></div>`;
  const lines = (s, Y, W, R, line, base) => s.ticks.map((v) => `<line x1="0" x2="${W - R}" y1="${Y(v)}" y2="${Y(v)}" style="stroke:${v ? line : base}"/><text class="axis" x="${W - R + 8}" y="${Y(v) + 4}">${short(v)}</text>`).join('');
  // 날짜 간격대로 놓은 곡선. 점마다 base(원금)가 있으면 선을 하나 더 긋고 두 선 사이를 옅게 채운다. 곡선은 기록한 점을 모두 지나고, 두 점 사이에서 그 값들을 넘지 않는다. list: [{date, value}]
  const tall = (box, h) => { box.style.minHeight = `${h}px`; return Math.max(h, Math.min(h * 1.8, box.clientHeight)); };
  function lineChart(box, list, label, text, zero) {
    const W = Math.max(280, box.clientWidth), H = tall(box, W > 1000 ? 320 : W > 600 ? 280 : 220), R = 62, B = 26, T = 10, time = (d) => Date.parse(d), two = list.every((x) => Number.isFinite(x.base)), v = list.flatMap((x) => (two ? [x.value, x.base] : [x.value])), lo = Math.min(...v), hi = Math.max(...v), pad = (hi - lo) * 0.15 || Math.abs(hi) * 0.05 || 1;
    const s = scale(zero ? Math.min(0, lo) : lo < 0 ? lo - pad : Math.max(0, lo - pad), zero ? Math.max(0, hi) : hi + pad * 0.3), from = time(list[0].date), wide = time(list.at(-1).date) - from || 1, X = (d) => 5 + (time(d) - from) / wide * (W - R - 10), Y = (n) => T + (s.max - n) / (s.max - s.min) * (H - T - B);
    const id = `cut${box.id}`;
    const path = Curve.path(list.map((x) => [X(x.date), Y(x.value)])), end = list.at(-1), floor = Y(Math.max(s.min, 0));
    const put = two ? Curve.path(list.map((x) => [X(x.date), Y(x.base)])) : '', x0 = X(list[0].date), under = (p) => `${p}V${H - B}H${x0}Z`, over = (p) => `${p}V0H${x0}Z`;
    const between = `<clipPath id="${id}w"><path d="${over(put)}"/></clipPath><clipPath id="${id}l"><path d="${over(path)}"/></clipPath><path d="${under(put)}" style="fill:var(--paid)"/><path d="${under(path)}" clip-path="url(#${id}w)" style="fill:var(--win)"/><path d="${under(put)}" clip-path="url(#${id}l)" style="fill:var(--loss)"/><path d="${put}" style="fill:none;stroke:var(--put);stroke-width:1.2;stroke-linecap:round;stroke-linejoin:round"/>`;
    const days = wide / 864e5, step = days > 1100 ? 'year' : days > 75 ? 'month' : 'day', marks = []; let cur = new Date(from);
    if (step === 'year') cur = new Date(Date.UTC(cur.getUTCFullYear() + 1, 0, 1)); else if (step === 'month') cur = new Date(Date.UTC(cur.getUTCFullYear(), cur.getUTCMonth() + 1, 1));
    while (+cur <= time(end.date)) {
      const d = cur.toISOString().slice(0, 10), x = X(d);
      if (x <= W - R - 12 && (!marks.length || x - marks.at(-1)[0] >= 48)) marks.push([x, step === 'year' ? d.slice(0, 4) : step === 'month' ? (d.slice(5, 7) === '01' ? `${d.slice(2, 4)}년` : `${+d.slice(5, 7)}월`) : `${+d.slice(5, 7)}/${+d.slice(8)}`]);
      if (step === 'year') cur.setUTCFullYear(cur.getUTCFullYear() + 1); else if (step === 'month') cur.setUTCMonth(cur.getUTCMonth() + 1); else cur.setUTCDate(cur.getUTCDate() + 1);
    }
    box.innerHTML = plot(W, H, label, `${lines(s, Y, W, R, 'var(--line)', 'var(--line)')}${marks.map(([x, t]) => `<text class="axis" x="${x}" y="${H - 6}" text-anchor="${x < 18 ? 'start' : 'middle'}">${t}</text>`).join('')}
      ${two ? between : `<path d="${path}V${floor}H${x0}Z" style="fill:var(--win)"/>`}<line class="cross" y1="${T}" y2="${H - B}" style="stroke:var(--soft);stroke-width:1" visibility="hidden"/><path d="${path}" style="fill:none;stroke:var(--s1);stroke-width:1.7;stroke-linecap:round;stroke-linejoin:round"/><circle cx="${X(end.date)}" cy="${Y(end.value)}" r="4" style="fill:var(--s1);stroke:var(--bg);stroke-width:2.5"/>`);
    crosshair(box, W, list.map((x) => X(x.date)), (i) => text(list[i]));
  }
  // 여러 수익률을 한 자리에서 견주는 선. 내 수익률은 굵게, 맨 위에 그린다
  function raceChart(box, list) {
    const W = Math.max(280, box.clientWidth), H = W > 600 ? 280 : 230, R = 62, B = 26, T = 10, v = list.flatMap((x) => x.v.map((n) => n * 10000)), s = scale(Math.min(0, ...v), Math.max(0, ...v)), from = Date.parse(list[0].date), wide = Date.parse(list.at(-1).date) - from || 1;
    const X = (x) => 5 + (Date.parse(x.date) - from) / wide * (W - R - 10), Y = (n) => T + (s.max - n * 10000) / (s.max - s.min) * (H - T - B), far = wide / 864e5 > 330; let last = -99;
    const marks = list.map((x, i) => { const at = X(x); if (at - last < 52) return ''; last = at < 18 ? at + 18 : at; return `<text class="axis" x="${at}" y="${H - 6}" text-anchor="${at < 18 ? 'start' : at > W - R - 24 ? 'end' : 'middle'}">${far ? `${x.date.slice(2, 4)}.${+x.date.slice(5, 7)}` : `${+x.date.slice(5, 7)}/${+x.date.slice(8)}`}</text>`; }).join('');
    box.innerHTML = plot(W, H, `수익률 비교. ${RACE.map(([n], i) => `${n.replace('&amp;', '&')} ${pct(list.at(-1).v[i], 2)}`).join(', ')}`, `${s.ticks.map((t) => `<line x1="0" x2="${W - R}" y1="${Y(t / 1e4)}" y2="${Y(t / 1e4)}" style="stroke:${t ? 'var(--line)' : 'var(--soft)'}"/><text class="axis" x="${W - R + 8}" y="${Y(t / 1e4) + 4}">${+(t / 100).toFixed(2)}%</text>`).join('')}${marks}<line class="cross" y1="${T}" y2="${H - B}" style="stroke:var(--soft);stroke-width:1" visibility="hidden"/>
      ${[3, 2, 1, 0].map((i) => `<path d="${Curve.path(list.map((x) => [X(x), Y(x.v[i])]))}" style="fill:none;stroke:${RACE[i][1]};stroke-width:${i ? 1.7 : 3};stroke-linecap:round;stroke-linejoin:round"/><circle cx="${X(list.at(-1))}" cy="${Y(list.at(-1).v[i])}" r="4" style="fill:${RACE[i][1]};stroke:var(--bg);stroke-width:2"/>`).join('')}`);
    crosshair(box, W, list.map(X), (i) => `${dot(list[i].date)}${RACE.map(([n], k) => `<br>${n} <b>${pct(list[i].v[k], 2)}</b>`).join('')}`);
  }
  // 0에서 위아래로 쌓는 막대. parts(x): [[값, 색], …]
  function columns(box, list, parts, label, text) {
    const W = Math.max(280, box.clientWidth), H = pc.matches ? 280 : 230, R = 62, B = 26, T = 8, s = scale(Math.min(0, ...list.map((x) => add(parts(x), (p) => Math.min(0, p[0])))), Math.max(1, ...list.map((x) => add(parts(x), (p) => Math.max(0, p[0])))));
    const slot = (W - R) / list.length, w = Math.min(pc.matches ? 34 : 24, slot * 0.66), X = (i) => slot * (i + 0.5), Y = (n) => T + (s.max - n) / (s.max - s.min) * (H - T - B), k = Math.max(1, Math.ceil(list.length * 40 / (W - R))), gap = (s.max - s.min) / (H - T - B) * 2;
    const block = (x, a, b, c, round) => { const y0 = Y(a), y1 = Y(b), h = Math.abs(y1 - y0), r = round ? Math.min(4, h, w / 2) : 0, d = b >= a ? 1 : -1; return h < 0.3 ? '' : `<path d="M${x} ${y0}V${y1 + d * r}Q${x} ${y1} ${x + r} ${y1}H${x + w - r}Q${x + w} ${y1} ${x + w} ${y1 + d * r}V${y0}Z" style="fill:${c}"/>`; };
    box.innerHTML = plot(W, H, label, `${lines(s, Y, W, R, 'var(--line)', 'var(--soft)')}<line class="cross" y1="${T}" y2="${H - B}" style="stroke:var(--soft)" visibility="hidden"/>${list.map((x, i) => {
      let up = 0, down = 0; const ps = parts(x).filter((p) => p[0]);
      return ps.map(([v, c], j) => { const from = v > 0 ? up : down, to = from + v, last = !ps.slice(j + 1).some((q) => q[0] * v > 0); if (v > 0) up = to; else down = to; return block(X(i) - w / 2, from, last || Math.abs(v) <= gap ? to : to - Math.sign(v) * gap, c, last); }).join('')
        + ((list.length - 1 - i) % k ? '' : `<text class="axis" x="${X(i)}" y="${H - 6}" text-anchor="middle">${x.month.length === 4 ? x.month : +x.month.slice(5) + '월'}</text>`); }).join('')}`);
    crosshair(box, W, list.map((_, i) => X(i)), (i) => text(list[i]));
  }
  // 손가락이나 화살표 키로 짚은 자리의 값을 보여 준다. xs: 점마다의 가로 위치
  function crosshair(box, W, xs, text) {
    const svg = $('svg', box), tip = $('.tip', box), cross = $('.cross', box); let at = xs.length - 1;
    const show = (i) => {
      at = Math.max(0, Math.min(xs.length - 1, i));
      cross.setAttribute('x1', xs[at]); cross.setAttribute('x2', xs[at]); cross.setAttribute('visibility', 'visible');
      tip.hidden = false; tip.innerHTML = text(at);
      tip.style.left = Math.min(W - tip.offsetWidth, Math.max(0, xs[at] > W / 2 ? xs[at] - tip.offsetWidth - 12 : xs[at] + 12)) + 'px';
    };
    const hide = () => { tip.hidden = true; cross.setAttribute('visibility', 'hidden'); };
    const move = (e) => { const x = e.clientX - svg.getBoundingClientRect().left; let near = 0; xs.forEach((v, i) => { if (Math.abs(v - x) < Math.abs(xs[near] - x)) near = i; }); show(near); };
    svg.onpointermove = move; svg.onpointerdown = (e) => { move(e); if (e.pointerType === 'touch') svg.focus({ preventScroll: true }); }; svg.onblur = hide;
    // 손가락은 떼어도 값을 남겨 두고, 다른 곳을 누르면 지운다. 길게 눌러도 휴대폰의 글자 선택이나 검색이 뜨지 않게 한다
    svg.onpointerleave = (e) => { if (e.pointerType !== 'touch') hide(); }; svg.oncontextmenu = (e) => e.preventDefault();
    svg.onkeydown = (e) => { const d = { ArrowLeft: -1, ArrowRight: 1 }[e.key]; if (d) { e.preventDefault(); show(tip.hidden ? at : at + d); } };
  }
  const short = (v) => (Math.abs(v) >= 1e8 ? +(v / 1e8).toFixed(2) + '억' : Math.abs(v) >= 1e4 ? Math.round(v / 1e4).toLocaleString('ko-KR') + '만' : v.toLocaleString('ko-KR'));

  /* ---------- 대시보드 ---------- */
  function dash() {
    if (!data.accounts.length) return `<section><h2>계좌가 아직 없습니다</h2><p>iMac 프로그램을 설정하면 계좌와 보유 종목이 저절로 채워집니다. 직접 만들어도 됩니다.</p><button class="main" data-do="editAccount" data-name="">계좌 만들기</button></section>`;
    const save = deposits(), kept = add(save, (x) => x.balance);
    const list = picked().map(account), sum = (k) => add(list, (x) => x[k]), total = sum('total'), debt = sum('debt'), cash = sum('cash'), missing = sum('missing'), l = rowsAll(), p = profit(l), gain = sum('gain');
    const pts = assetPoints(), ready = pts.length > 1, prev = pts.filter((x) => x.date.slice(0, 7) < today().slice(0, 7)).at(-1), mode = view.hero || (ready ? 'asset' : 'profit'), first = l.at(-1)?.date;
    const live = list.flatMap((x) => x.live).filter((h) => h.value !== null), kinds = group(live, kindOf, (h) => h.value); if (cash > 0) kinds.push(['원화 현금', cash]); if (kept > 0) kinds.push(['예적금', kept]);
    // 매도 손익은 신용과 현금을 한데 묶은 평균 단가로, 평가 손익은 증권사의 단가로 계산해 둘을 더하면 겹칠 수 있다. 원금을 알면 순자산에서 뺀다
    const worth = pts.at(-1)?.base > 0 && !missing, all = worth ? pts.at(-1).value - pts.at(-1).base : p.total + gain;
    const start = spanStart(), end = spanEnd(), grown = L.growth(l).map((x) => ({ date: x.date, value: x.total, day: x.day }));
    // 기간을 자르면 그 앞까지 쌓인 금액에서 시작한다
    const cut = inSpan(grown), before = grown.filter((x) => x.date < start).at(-1), line = [...(before ? [{ ...before, date: start, day: 0 }] : []), ...cut]; if (line.length && line.at(-1).date < end) line.push({ ...line.at(-1), date: end, day: 0 });
    const whole = assetPoints(picked(), true), assets = inSpan(whole), thin = Curve.thin(mode === 'asset' ? assets : line, mode === 'profit'), shown = thin.list;
    const graph = shown.length > 1 ? (mode === 'asset' ? worthChart('hero', shown, '모든 계좌') : chart('hero', (b) => lineChart(b, shown, `누적 확정 손익, 끝 날 ${sign(shown.at(-1).value)}`, (x) => `${dot(x.date)}<br>누적 <b>${sign(x.value)}</b>${x.diff ? `<br>${thin.unit ? '앞 점보다' : '그날'} ${sign(x.diff)}` : ''}`, true)))
      : mode === 'asset' && ready ? noSpan : `<p style="padding:28px 0 20px">${mode === 'asset' ? (data.history ? '순자산은 오늘부터 날마다 쌓입니다. 내일부터 선이 그려집니다.' : '순자산을 날마다 저장하려면 구글 시트의 스크립트를 새 판으로 바꿔야 합니다.') : '이 기간에 확정된 손익이 없습니다.'}</p>`;
    const div = l.filter((t) => t.type === '배당'), tops = group(div, (t) => t.name || t.code, dividendOf).slice(0, 5), byYear = [...new Set(l.map((t) => t.date.slice(0, 4)))].map((y) => [y, profit(l.filter((t) => t.date.startsWith(y)))]);
    const places = view.account ? '' : `<section><h2>계좌별 순자산</h2>${shares(list.map((x) => [x.a.name, x.total, x.today === null ? '' : `${dayWord(true)} <span class="${tone(x.today)}">${sign(x.today)}</span>`]).concat(kept ? [['예적금', kept, `${save.length}개`]] : []).sort((a, b) => b[1] - a[1]), total + kept)}</section>`;
    const check = `<section><h2>이번 달 확인할 것</h2><div id="todo">${todo()}</div></section>`;
    return `<div class="lead-row"><div class="hero"><div class="sums"><div><p>${kept ? '투자와 예적금' : view.account ? '순자산' : '투자 순자산'}${debt ? ' (신용으로 빌린 돈을 뺀 금액)' : ''}</p><p class="big num">${won(total + kept)}</p>${kept ? `<p class="num">투자 ${won(total)}, 예적금 ${won(kept)}</p>` : ''}<p>${kept ? '투자 ' : ''}${dayWord(true)} <b class="${tone(sum('today'))}">${sign(sum('today'))}</b>${prev && prev.value > 0 ? `, 지난달 말보다 <b>${sign(total - prev.value)} (${pct(total / prev.value - 1)})</b>` : ''}</p></div>${ready ? worthKey(pts.at(-1)) : ''}</div>
      <div class="top">${seg('hero', [['asset', `${kept ? '투자 ' : ''}순자산과 원금`], ['profit', '누적 확정 손익']], mode)}${spanPick()}</div>${spanForm((mode === 'asset' ? whole[0]?.date : l.at(-1)?.date) || today(), mode === 'asset' ? spanSum(picked()) : line.length > 1 ? `<p class="spansum num">${dot(line[0].date)} ~ ${dot(line.at(-1).date)}<span>확정 손익 <b class="${tone(line.at(-1).value - line[0].value + line[0].day)}">${sign(line.at(-1).value - line[0].value + line[0].day)}</b></span></p>` : '')}${graph}</div>${pc.matches ? check : ''}</div>
      ${missing ? noPrice(list) : ''}
      <dl class="figs">${fig('총 손익', sign(all), worth ? '순자산에서 원금을 뺀 값' : first ? `${dot(first.slice(0, 7))}부터의 기록` : '', tone(all))}${fig('매도 손익', sign(p.pnl), p.unknown ? `산 기록이 모자란 ${p.unknown}건 제외` : '수수료와 세금 뺀 값', tone(p.pnl))}${fig('받은 배당금', won(p.dividend), Math.round(p.interest) ? `이자 ${sign(p.interest)} 별도` : '세금 뺀 값')}${fig('평가 손익', sign(gain), sum('cost') ? pct(gain / sum('cost')) : '', tone(gain))}</dl>
      <div class="cols">${pc.matches ? '' : check}<section><h2>자산 구성</h2>${kinds.length ? ring(kinds, add(kinds, (k) => k[1])) : '<p class="soft">가진 종목이 없습니다.</p>'}</section>
      ${pc.matches ? places : ''}<section><h2>연도별 손익과 배당금</h2>${byYear.length ? `<div class="wide"><table><tr><th>연도</th><th class="n">합계</th><th class="n">매도 손익</th><th class="n">배당금</th><th class="n">이자</th></tr>${byYear.map(([y, x]) => `<tr><td>${y}년</td><td class="n ${tone(x.total)}"><b>${sign(x.total)}</b></td><td class="n">${sign(x.pnl)}</td><td class="n">${won(x.dividend)}</td><td class="n">${sign(x.interest)}</td></tr>`).join('')}</table></div>` : '<p class="soft">아직 기록이 없습니다.</p>'}</section>
      <section><h2>배당을 많이 준 종목</h2>${tops.length ? `<ul class="rows">${tops.map(([n, v]) => `<li><b>${esc(n)}</b><b class="num">${won(v)}</b><small>최근 ${dot(div.find((t) => (t.name || t.code) === n).date)}</small></li>`).join('')}</ul>` : '<p class="soft">받은 배당금이 없습니다.</p>'}</section>${pc.matches ? '' : places}</div>`;
  }
  // 가격을 모르는 종목이 있는 계좌는 순자산 기록도 쌓이지 않으므로, 어느 것인지와 고칠 곳을 알려 준다
  const noPrice = (list) => list.filter((x) => x.missing).map((x) => `<div class="warnbox" style="margin:14px 0 0"><span><b>${esc(x.a.name)}</b>의 ${x.live.filter((h) => h.value === null).map((h) => `<b>${esc(h.name || h.code)}</b>${h.name && h.code ? ` (${esc(h.code)})` : ''}`).join(', ')} 가격을 몰라 합계에서 뺐습니다. 가격을 알 때까지 이 계좌의 순자산은 기록되지 않습니다. 종목코드를 확인하거나 "직접 입력가"를 적어 주세요.</span><button class="text" data-do="editAccount" data-name="${esc(x.a.name)}">고치기</button></div>`).join('');
  function todo() {
    const out = [], month = today().slice(0, 7), when = `${+month.slice(5)}월`, b = data.bot;
    if (b && view.who !== '아내') { const lost = b.age + since() > LOST, s = b.status; out.push([!lost && s.state === 'on', '미국 ETF 자동매매', lost ? 'iMac과 연락이 끊겼습니다' : { on: '정상으로 돌고 있습니다', warn: '돌고 있지만 살펴볼 것이 있습니다', stop: s.canStart ? '멈춰 두었습니다' : '문제가 있어 스스로 멈췄습니다', off: '실제 주문이 꺼져 있습니다' }[s.state] || '상태를 알 수 없습니다', 'auto', '상태 보기']); }
    for (const a of picked()) {
      const h = habit(a), puts = data.trades.filter((t) => t.account === a.name && t.type === '입금'), put = add(puts.filter((t) => t.date.startsWith(month)), L.gross);
      if (a.autoNote) out.push([false, `${a.name} 읽기`, a.autoNote, 'accounts', '계좌 보기']);
      const due = L.payDay(puts, month);
      if (!a.autoAt && (h.amount || puts.some((t) => t.date.slice(0, 7) < month && Date.parse(today()) - Date.parse(t.date) < 70 * 864e5))) out.push([(put > 0 && put >= h.amount) || (!put && +today().slice(8) <= due), `${a.name} ${when} 납입`, put ? `${won(put)} 넣음` : +today().slice(8) <= due ? `보통 ${due}일쯤 넣습니다` : '아직 적은 입금이 없습니다', 'pension', '살 수량 보기']);
      if (targets(a.name)) { const { r } = plan(a), off = r.rows.filter((i) => i.over || i.under); out.push([!r.errors.length && !off.length, `${a.name} 비중`, r.errors.length ? r.errors.join(' ') : off.length ? off.map((i) => `${i.name} ${(i.weight * 100).toFixed(0)}% (목표 ${+(i.target * 100).toFixed(1)}%)`).join(', ') : '모두 정한 범위 안에 있습니다', 'pension', '자세히']); }
    }
    const ways = picked().map((a) => [a.name, wayOf(a)]), old = ways.filter(([, w]) => w.due), twice = doubled(), open_ = data.paper?.sources?.found;
    if (data.redone) out.push([true, `지난 순자산 ${data.redone.days}일치를 다시 계산했습니다`, `늦게 넣은 거래를 반영했습니다: ${data.redone.accounts.join(', ')} (${data.redone.months.map((m) => `${+m.slice(5)}월`).join(', ')})`, 'assets', '기록 보기']);
    if (open_) out.push([false, `증권사 API에 새 계좌 ${open_}개가 열렸습니다`, 'iMac에서 이으면 거래와 잔고가 저절로 들어옵니다', 'accounts', '이을 날짜 보기']);
    if (old.length) out.push([false, '거래내역 파일을 넣을 때입니다', old.map(([n, w]) => `${n} (${+w.at.slice(5, 7)}월 ${+w.at.slice(8)}일까지 있음)`).join(', '), 'journal', '파일 넣기']);
    if (twice.length) out.push([false, `두 번 적힌 거래 ${twice.length}건`, 'iMac이 읽은 거래와 전에 적은 거래가 겹칩니다', 'accounts', '정리하기']);
    for (const m of matched(picked())) if (m.state === 'check') out.push([false, `${m.name} 원금이 가계부와 다릅니다`, gapText(m), 'accounts', '견주어 보기']);
    out.sort((x, y) => x[0] - y[0]);
    return out.length ? `<ul class="todo">${out.map(([ok, t, s, to, go]) => `<li class="${ok ? '' : 'look'}">${icon(ok ? 'ok' : 'look')}<div><b>${esc(t)}</b><br><small>${esc(s)}</small></div><a href="#${to}">${go}</a></li>`).join('')}</ul>` : '<p class="soft">지금은 확인할 것이 없습니다.</p>';
  }

  /* ---------- 배당금 ---------- */
  function dividends() {
    if (!ledger().length) return nothing();
    const region = listed(), every = rowsAll().filter((t) => t.type === '배당'), l = inYear(every), total = add(l, dividendOf), ms = periods(l).map((x) => { const kr = add(x.list.filter((t) => region(t) === '국내'), dividendOf); return { month: x.month, kr, us: x.dividend - kr }; }), kr = add(ms, (x) => x.kr);
    // 올해는 작년의 같은 날까지와 견준다
    const now = today(), past = view.year && add(every.filter((t) => t.date.startsWith(String(view.year - 1)) && (view.year !== now.slice(0, 4) || t.date.slice(5) <= now.slice(5))), dividendOf), best = ms.reduce((a, b) => (b.kr + b.us > a.kr + a.us ? b : a), ms[0]), div = (n) => (total ? `${(n / total * 100).toFixed(0)}%` : ''), n = view.limit > 60 ? l.length : 10;
    const side = (us) => {
      const mine = l.filter((t) => (region(t) === '해외') === us), sum = add(mine, dividendOf), paid = add(mine, dollarsOf), blank = us ? mine.filter((t) => dollarsOf(t) === null).length : 0, key = (t) => t.name || t.code;
      const both = (won_, usd_) => (us && usd_ ? [bucks(usd_), won(won_)] : [won(won_), '']), top = both(sum, paid);
      const names = group(mine, key, dividendOf), fold = us ? 'us' : 'kr', open = view.divs[fold], rest = names.length - 5;
      const list = (open ? names : names.slice(0, 5)).map(([name, v]) => {
        const got = mine.filter((t) => key(t) === name), m = both(v, add(got, dollarsOf));
        return `<li>${logo(got[0].code, name, us)}<div class="item"><b>${esc(name)}</b><b class="num">${m[0]}</b><small class="num">${got[0].code ? `${esc(got[0].code)}, ` : ''}최근 ${dot(got[0].date)}, ${got.length}번</small><small class="num">${m[1]}</small></div></li>`;
      }).join('');
      return `<section><div class="head"><h2>${us ? '달러' : '원화'} 배당금</h2><button data-do="editTrade" data-id="" data-kind="${us ? '달러 배당' : '배당'}">적기</button></div><p class="sum num">${top[0]}</p><p class="soft num">${us ? top[1] || (sum ? '받은 달러 금액은 아직 없습니다' : '') : ''}</p>
        ${list ? `<ul class="list divs">${list}</ul>${rest > 0 ? `<button class="text fold" data-do="foldDivs" data-k="${fold}" aria-expanded="${!!open}">${open ? '접기' : `${rest}종목 더 보기`}</button>` : ''}` : '<p class="soft">이 기간에 받은 배당금이 없습니다.</p>'}${blank && paid ? `<p class="small">${blank}건은 달러 금액이 없어 원화 합계에만 더했습니다.</p>` : ''}</section>`;
    };
    const sums = total ? `<div class="two lead"><section><h2>${ym(best.month)}에 가장 많이 받았습니다</h2><div class="keys"><span style="--c:var(--s1)">원화</span><span style="--c:var(--s2)">달러</span></div>${chart('divs', (b) => columns(b, ms, (x) => [[x.kr, 'var(--s1)'], [x.us, 'var(--s2)']], `배당금 합계 ${won(total)}`, (x) => `${ym(x.month)}<br><b>${won(x.kr + x.us)}</b><br>원화 ${won(x.kr)}<br>달러 ${won(x.us)}`))}</section>
      <section><h2>모두 더하면</h2><dl class="figs plain">${fig('원화로 합친 금액', won(total), past > 0 ? `작년 같은 때보다 ${pct(total / past - 1)}` : '')}${fig(view.year ? '한 달 평균' : '한 해 평균', won(total / (ms.length || 1)))}${fig('원화 배당금', won(kr), div(kr))}${fig('달러 배당금', won(total - kr), div(total - kr))}</dl></section></div>` : '';
    return `<div class="bar">${yearPick()}</div>${sums}<div class="two money">${side(false)}${side(true)}</div>
      ${total ? `<section><h2>받은 기록</h2>${pc.matches ? table(['날짜', '종목', '계좌', '구분', '#세금 전', '#세금', '#받은 금액', '#받은 달러'], l.slice(0, n).map((t) => { const d = dollarsOf(t); return [[dot(t.date), rowName(t), esc(t.account), region(t) === '해외' ? '달러' : '원화', ...(region(t) === '해외' && !+t.tax ? ['-', ['기록 없음', 'soft']] : [won(L.gross(t)), won(+t.tax || 0)]), `<b>${won(dividendOf(t))}</b>`, d === null ? '' : bucks(d)], rowGo(t)]; })) : tradeList(l.slice(0, n))}${l.length > n ? `<button data-do="more">${l.length}건 모두 보기</button>` : ''}${l.some((t) => region(t) === '해외' && !+t.tax) ? '<p class="small" style="margin-top:12px">달러 배당은 대부분 미국에서 세금 15%를 떼고 들어온 금액입니다. 증권사가 뗀 세금을 따로 적어 주지 않아 "기록 없음"으로 나옵니다. 미국 채권 ETF처럼 떼지 않고 들어오는 것도 있습니다.</p>' : ''}</section>
      ` : ''}`;
  }

  /* ---------- 월간 손익 ---------- */
  function monthly() {
    if (!ledger().length) return nothing();
    const l = inYear(rowsAll()), ms = periods(l), p = profit(l), done = ms.filter((x) => x.total), best = done.reduce((a, b) => (!a || b.total > a.total ? b : a), null), worst = done.reduce((a, b) => (!a || b.total < a.total ? b : a), null), unit = view.year ? '달' : '해';
    const pick = ms.find((x) => x.month === view.month), detail = pick?.list.filter((t) => ['매도', '배당', '이자'].includes(t.type));
    const stockTable = `<div class="wide"><table><tr><th>종목</th><th class="n">손익</th><th class="n">매도</th></tr>${L.byStock(l).map((x) => `<tr><td>${esc(x.name)}</td><td class="n ${tone(x.total)}">${sign(x.total)}</td><td class="n">${x.sells ? `${x.wins}/${x.sells - x.unknown} 이익` : ''}</td></tr>`).join('')}</table></div>`, byStock = pc.matches ? `<section><h2>종목별 손익</h2>${stockTable}</section>` : `<section><details><summary>종목별 손익</summary>${stockTable}</details></section>`;
    return `<div class="bar">${yearPick()}</div>
      <dl class="figs">${fig('확정된 손익', sign(p.total), '매도 손익 + 배당금 + 이자', tone(p.total))}${fig(`이익 난 ${unit}`, `${ms.filter((x) => x.total > 0).length} / ${ms.length}`)}${best ? fig(`가장 좋았던 ${unit}`, sign(best.total), ym(best.month), tone(best.total)) + fig(`가장 나빴던 ${unit}`, sign(worst.total), ym(worst.month), tone(worst.total)) : ''}</dl>
      ${p.unknown ? `<p class="small">매도 ${p.unknown}건은 산 기록이 없거나 모자라 손익에서 뺐습니다. 더 오래된 거래내역을 넣으면 계산됩니다.</p>` : ''}
      <div class="two lead"><div>${ms.length ? `<section><h2>${unit === '달' ? '월별' : '연도별'} 확정 손익</h2><div class="keys"><span style="--c:var(--up)">이익</span><span style="--c:var(--down)">손실</span></div>${chart('pnl', (b) => columns(b, ms, (x) => [[x.total, x.total < 0 ? 'var(--down)' : 'var(--up)']], `확정 손익 합계 ${sign(p.total)}`, (x) => `${ym(x.month)}<br><b>${sign(x.total)}</b><br>매도 손익 ${sign(x.pnl)}<br>배당금 ${won(x.dividend)}<br>이자 ${sign(x.interest)}`))}</section>` : ''}
      ${pick ? `<section id="detail"><div class="head"><h2>${ym(pick.month)}에 생긴 손익</h2><button data-do="month" data-k="${pick.month}">닫기</button></div>${detail.length ? tradeList(detail) : '<p>확정된 손익이 없습니다.</p>'}</section>` : ''}${pc.matches ? byStock : ''}</div>
      <section><h2>${unit === '달' ? '월별' : '연도별'} 표</h2><p class="small">${unit === '달' ? '달을' : '해를'} 누르면 어떤 종목에서 생긴 손익인지 나옵니다.</p><div class="wide"><table><tr><th>${unit}</th><th class="n">합계</th><th class="n">매도 손익</th><th class="n">배당금</th><th class="n">이자</th></tr>${[...ms].reverse().map((x) => `<tr aria-selected="${x === pick}"><td><button class="text" data-do="month" data-k="${x.month}">${dot(x.month)}</button></td><td class="n ${tone(x.total)}"><b>${sign(x.total)}</b></td><td class="n ${tone(x.pnl)}">${sign(x.pnl)}</td><td class="n">${won(x.dividend)}</td><td class="n">${sign(x.interest)}</td></tr>`).join('')}<tr><th>합계</th><td class="n"><b>${sign(p.total)}</b></td><td class="n">${sign(p.pnl)}</td><td class="n">${won(p.dividend)}</td><td class="n">${sign(p.interest)}</td></tr></table></div></section>
      </div>${pc.matches ? '' : byStock}`;
  }

  /* ---------- 종목과 계좌 ---------- */
  // 가진 종목과 외화 현금. 종목 화면과 계좌 화면이 함께 쓴다
  function holding(list, money = true) {
    const hs = list.flatMap((x) => x.live), coins = hs.filter(coin), own = hs.filter((h) => !coin(h)), known = own.filter((h) => h.value !== null), value = add(known, (h) => h.value), gain = add(known, (h) => h.gain), cost = add(known.filter((h) => h.gain !== null), (h) => h.cost), lent = known.filter((h) => / \((신용|담보대출)\)$/.test(h.name)), debt = add(list, (x) => x.debt);
    const rate = (h) => (h.gain === null || h.gain === undefined ? -Infinity : h.gain / h.cost), move = (h) => (h.today === null ? -Infinity : h.change), sorted = own.sort({ value: (a, b) => (b.value || 0) - (a.value || 0), rate: (a, b) => rate(b) - rate(a), change: (a, b) => move(b) - move(a) }[view.sort]);
    const name = (h) => { const m = /^(.*) \((신용|담보대출)\)$/.exec(h.name); return m ? `${esc(m[1])} <span class="tag c">${m[2]}</span>` : esc(h.name || h.code); };
    const html = `<section><div class="bar"><h2>가진 종목</h2>${seg('sort', [['value', '금액순'], ['rate', '수익률순'], ['change', '하루 등락순']], view.sort)}</div>
      ${own.length && pc.matches ? table(['종목', ...(view.account ? [] : ['계좌']), '#수량', '#평균 단가', '#지금 가격', '#' + dayWord(), '#평가금액', '#손익', '#수익률', '#비중'], sorted.map((h) => [[`<b>${name(h)}</b>`, ...(view.account ? [] : [esc(h.account)]), cnt(h.qty) + unitOf(h), won(h.avg || 0), h.use ? won(h.use) : '시세 없음', h.today === null || !h.use ? '' : [pct(h.change / 100), tone(h.change)], h.value === null ? '' : `<b>${won(h.value)}</b>`, h.gain === null ? '' : [sign(h.gain), tone(h.gain)], h.gain === null ? '' : [pct(h.gain / h.cost), tone(h.gain)], h.value === null || !(value > 0) ? '' : (h.value / value * 100).toFixed(1) + '%']])) : own.length ? `<ul class="rows">${sorted.map((h) => `<li><b>${name(h)}</b><b class="num">${h.value === null ? '시세 없음' : won(h.value)}</b><small class="num">${view.account ? '' : `${esc(h.account)}, `}${cnt(h.qty)}${unitOf(h)}, 평균 ${won(h.avg || 0)}${h.use ? `<br>지금 ${won(h.use)}${h.today === null ? '' : ` <span class="${tone(h.change)}">오늘 ${pct(h.change / 100)}</span>`}` : ''}</small><small class="num ${h.gain === null ? '' : tone(h.gain)}">${h.gain === null ? '' : `${sign(h.gain)}<br>${pct(h.gain / h.cost)}`}</small></li>`).join('')}</ul>` : '<p class="soft">가진 종목이 없습니다.</p>'}</section>
      ${coins.length && money ? `<section><h2>외화 현금</h2><ul class="rows">${coins.map((h) => `<li><b>${esc(h.name)}</b><b class="num">${h.value === null ? '' : won(h.value)}</b><small class="num">${view.account ? '' : `${esc(h.account)}, `}${cnt(h.qty)}${coin(h)}, 1${coin(h)}에 ${(+h.use || 0).toLocaleString('ko-KR', { maximumFractionDigits: 2 })}원</small></li>`).join('')}</ul></section>` : ''}`;
    return { html, own, value, gain, cost, lent, debt };
  }
  function stocks() {
    const { html, own, value, gain, cost, lent, debt } = holding(picked().map(account));
    return `<dl class="figs three">${fig('종목 평가금액', won(value), `${own.length}개`)}${fig('평가 손익', sign(gain), cost ? pct(gain / cost) : '', tone(gain))}${fig('신용으로 산 종목', lent.length ? won(add(lent, (h) => h.value)) : '없음', debt ? `빌린 돈 ${won(debt)}` : '')}</dl>
      ${html}`;
  }

  /* ---------- 계좌 ---------- */
  const origin = (a) => (a.autoAt ? `iMac이 읽음 ${esc(a.autoAt.slice(5).replace('-', '/'))}` : wayOf(a).way === 'file' ? '거래내역 파일' : '직접 적는 계좌') + (a.autoNote ? `<br>iMac 알림: ${esc(a.autoNote)}` : '');
  function accounts() {
    const one = view.account && data.accounts.find((a) => a.name === view.account);
    if (one) return accountPage(one);
    const make = `<div class="row">${data.accounts.length ? '<button data-do="editOwners">계좌 주인 정하기</button>' : ''}<button data-do="editAccount" data-name="">계좌 만들기</button></div>`, whose = view.who ? `${whoseText()} 계좌` : '모든 계좌';
    if (!data.accounts.length) return `<section><h2>계좌가 아직 없습니다</h2><p>iMac이 읽는 계좌는 저절로 생깁니다. 연금처럼 직접 적는 계좌는 여기서 만들어 주세요.</p>${make}</section>`;
    const list = picked().map(account).sort((a, b) => b.total - a.total), total = add(list, (x) => x.total), day = add(list, (x) => x.today), es = list.map((x) => [x, earned(x.a)]);
    const go = (a) => `data-do="pickAccount" data-name="${esc(a.name)}"`;
    return `<div class="alone">${worthCard('worth', picked(), whose, `${whose} 순자산${add(list, (x) => x.debt) ? ' (빌린 돈을 뺀 금액)' : ''}`, total, day)}</div>
      <section><div class="bar"><h2>계좌별로 보기</h2>${make}</div>
      ${pc.matches ? table(['계좌', '주인', '종류', '#순자산', '#비중', '#' + dayWord(), '#원금', '#원금 대비 손익', '#수익률', '자료'], es.map(([x, e]) => [[`<button class="text" ${go(x.a)}>${esc(x.a.name)}</button>`, habit(x.a).owner, esc(habit(x.a).type), `<b>${won(x.total)}</b>`, total > 0 ? (x.total / total * 100).toFixed(1) + '%' : '', [daily(x.today), tone(x.today)], e ? won(e.put) : `<button class="text add" data-do="editPaid" data-name="${esc(x.a.name)}">원금 적기</button>`, e && !e.missing ? [sign(e.gain), tone(e.gain)] : '', e && !e.missing && e.rate !== null ? [pct(e.rate), tone(e.gain)] : '', [origin(x.a), 'note']], go(x.a)]))
        : `<ul class="list">${es.map(([x, e]) => `<li><button class="item" ${go(x.a)}><b>${esc(x.a.name)}</b><b class="num">${won(x.total)}</b><small class="num">${habit(x.a).owner}, ${e ? `원금 ${won(e.put)}` : '원금 적지 않음'}${x.today === null ? '' : `<br>${dayWord(true)} <span class="${tone(x.today)}">${sign(x.today)}</span>`}</small><small class="num ${e && !e.missing ? tone(e.gain) : ''}">${e && !e.missing ? `${sign(e.gain)}${e.rate === null ? '' : `<br>${pct(e.rate)}`}` : ''}</small></button></li>`).join('')}</ul>`}
      <p class="small" style="margin-top:12px">계좌를 누르면 가진 종목, 순자산 그래프, 최근 거래가 나옵니다.${((l) => (l.length ? ` ${l.map(([x]) => esc(x.a.name)).join(', ')}의 원금은 첫 기록 날의 금액에 그 뒤 넣고 찾은 돈을 더하고 뺀 것입니다.` : ''))(es.filter(([x, e]) => e?.auto && !startOf(x.a.name)))}${es.filter(([x, e]) => e?.auto && startOf(x.a.name)).map(([x]) => ` ${esc(x.a.name)}: ${dot(startOf(x.a.name).from)}부터 넣고 뺀 돈만 셉니다.`).join('')}</p></section>${twiceCard()}${wayCard()}${matchCard()}${savingCard()}`;
  }
  /* 계좌마다 자료가 들어오는 길 */
  const wayOf = (a) => Sources.state(a, data.trades, { seen: habit(a).seen, later: data.paper?.sources?.later, steady: habit(a).type === '퇴직연금', today: today() });
  const doubled = () => { const names = new Set(picked().map((a) => a.name)); return Sources.doubled(data.accounts, data.trades).filter(([t]) => names.has(t.account)); };
  function wayCard() {
    const l = picked().map((a) => [a, wayOf(a)]).sort((x, y) => ['hand', 'file', 'auto'].indexOf(y[1].way) - ['hand', 'file', 'auto'].indexOf(x[1].way)), opened = data.paper?.sources?.found;
    const how = { auto: 'iMac이 날마다 읽음', file: '거래내역 파일', hand: '직접 적기' };
    const next = (w) => (w.way === 'auto' ? esc(w.bad || '할 일 없음') : w.due ? '<b>새 파일을 넣을 때입니다</b>' : w.later ? (opened && w.later === '나무증권' ? `이을 수 있음, 파일은 ${w.last ? dot(w.last) : '없음'}까지` : `${esc(w.later)} API가 열리면 자동`) : w.way === 'file' ? '파일로 이어 넣기' : '바뀔 때마다 적기');
    return `<section><div class="bar"><h2>자료가 들어오는 길</h2><button data-do="import">거래내역 넣기</button></div>${pc.matches ? table(['계좌', '방법', '마지막 자료', '다음'], l.map(([a, w]) => [[esc(a.name), how[w.way], w.at ? dot(w.at) : '-', [next(w), 'note']]]))
      : `<ul class="rows">${l.map(([a, w]) => `<li><b>${esc(a.name)}</b><span class="num">${w.at ? dot(w.at) : '-'}</span><small>${how[w.way]}, ${next(w)}</small></li>`).join('')}</ul>`}</section>`;
  }
  function twiceCard() {
    const l = doubled(); if (!l.length) return '';
    return `<section><div class="bar"><h2>두 번 적힌 거래 ${l.length}건</h2><button data-do="tidyTwice">겹친 것 빼기</button></div><p class="soft">iMac이 읽은 거래만 남기고, 적어 둔 메모는 옮깁니다.</p><ul class="rows">${l.slice(0, 30).map(([t, x]) => `<li><b>${esc(t.account)} ${esc(t.type)} ${esc(t.name || t.code)}</b><span class="num">${t.qty ? cnt(t.qty) + '주' : won(L.gross(t))}</span><small>${t.source === '직접' ? '직접 적음' : '파일'} ${dot(t.date)}, iMac ${dot(x.date)}</small></li>`).join('')}</ul><p class="msg" role="status"></p></section>`;
  }
  function matchCard() {
    const l = matched(picked()); if (!l.length) return '';
    const mark = (m) => (m.state === 'check' ? `<b>${esc(gapText(m))}</b>` : esc(gapText(m)));
    return `<section><h2>가계부와 원금 견주기</h2>${pc.matches ? table(['계좌', '#폴리오 원금', '#가계부 원금', '#차이', '상태'], l.map((m) => [[esc(m.name), won(m.put), won(m.book), m.state === 'same' ? '-' : sign(m.gap), [mark(m), 'note']]]))
      : `<ul class="rows">${l.map((m) => `<li><b>${esc(m.name)}</b><b class="num">${m.state === 'same' ? won(m.put) : sign(m.gap)}</b><small>${mark(m)}</small></li>`).join('')}</ul>`}</section>`;
  }
  function accountPage(a) {
    const x = account(a), e = earned(a), h = holding([x], false), l = rowsAll(), coins = x.live.filter(coin), n = esc(a.name);
    const parts = [...h.own.filter((y) => y.value !== null).map((y) => [y.name || y.code, y.value]), ...x.live.filter((y) => coin(y) && y.value !== null).map((y) => [y.name, y.value]), ...(x.cash > 0 ? [['원화 현금', x.cash]] : [])].sort((p, q) => q[1] - p[1]);
    return `<div class="bar"><button data-do="pickAccount" data-name="">모든 계좌 보기</button><div class="row"><button data-do="editPaid" data-name="${n}">${e && !e.auto ? '원금 고치기' : '원금 적기'}</button>${a.autoAt ? '' : `<button data-do="editTrade" data-id="" data-kind="입금" data-name="${n}">입금과 매매 적기</button>`}<button data-do="editAccount" data-name="${n}">계좌 고치기</button></div></div>
      <div class="lead-row">${worthCard('worth', [a], a.name, `${n} 순자산${x.debt ? ' (빌린 돈을 뺀 금액)' : ''}`, x.total, x.today)}
        <section><h2>비중</h2>${parts.length ? shares(parts.slice(0, 5).concat(parts.length > 5 ? [[`나머지 ${parts.length - 5}개`, add(parts.slice(5), (p) => p[1])]] : []), add(parts, (p) => p[1])) : '<p class="soft">가진 종목이 없습니다.</p>'}</section></div>
      ${x.missing ? noPrice([x]) : ''}
      <dl class="figs${coins.length ? ' many' : ''}">${e && !e.missing ? fig('원금 대비 손익', sign(e.gain), `${e.rate === null ? '' : pct(e.rate) + ', '}원금 ${won(e.put)}`, tone(e.gain)) : fig('원금 대비 손익', '-', e ? '가격을 모르는 종목이 있습니다' : '원금을 적으면 나옵니다')}${fig('평가 손익', sign(h.gain), h.cost ? pct(h.gain / h.cost) : '', tone(h.gain))}${fig(coins.length ? '원화 현금' : '현금', won(x.cash))}${coins.map(coinFig).join('')}${fig('빌린 돈', x.debt ? won(x.debt) : '없음')}</dl>
      ${h.html}
      <section><div class="bar"><h2>최근 거래</h2>${l.length > 10 ? '<a class="btn" href="#journal">매매 일지에서 모두 보기</a>' : ''}</div>${l.length ? (pc.matches ? tradeTable : tradeList)(l.slice(0, 10)) : '<p class="soft">아직 거래 기록이 없습니다.</p>'}<p class="small" style="margin-top:12px">${origin(a)}</p></section>`;
  }

  /* ---------- 예적금 ---------- */
  const about = (x) => [x.who, x.kind, x.rate === null ? '' : `금리 ${+(x.rate * 100).toFixed(2)}%`].filter(Boolean).map(esc).join(', ');
  const bySize = () => deposits().sort((a, b) => b.balance - a.balance);
  // 다른 화면에 함께 보이는 짧은 목록
  const savingCard = () => { const l = bySize(); return l.length ? `<section><div class="bar"><h2>예적금 <span class="num soft">${won(add(l, (x) => x.balance))}</span></h2><a class="btn" href="#savings">자세히 보기</a></div><ul class="rows">${l.map((x) => `<li><b>${esc(x.name)}</b><b class="num">${won(x.balance)}</b><small>${about(x)}</small></li>`).join('')}</ul></section>` : ''; };
  function savings() {
    if (!saved) return homeForm();
    view.account = '';
    const l = bySize(), sum = add(l, (x) => x.balance), all = Savings.OWNERS.map((o) => [o, add(l.filter((x) => x.who === o), (x) => x.balance)]).filter((x) => x[1]), invest = add(picked().map(account), (x) => x.total);
    const goal = (x) => (x.target > 0 ? Math.min(1, x.balance / x.target) : null);
    return `${homeBad ? `<p class="warnbox">${esc(homeBad)} 마지막으로 받은 예적금을 보여 드립니다.</p>` : ''}
      <dl class="figs three">${fig('예적금', won(sum), `${l.length}개`)}${fig('투자', won(invest))}${fig('투자와 예적금', won(sum + invest), sum + invest > 0 ? `예적금 비중 ${(sum / (sum + invest) * 100).toFixed(1)}%` : '')}</dl>
      <div class="cols"><section><h2>예적금 목록</h2>${l.length ? `<ul class="rows">${l.map((x) => `<li><b>${esc(x.name)}</b><b class="num">${won(x.balance)}</b><small>${about(x)}</small><small class="num">${goal(x) === null ? '' : `목표 ${won(x.target)}의 ${Math.floor(goal(x) * 100)}%`}</small>${goal(x) === null ? '' : `<div class="track"><i style="width:${(goal(x) * 100).toFixed(1)}%"></i></div>`}</li>`).join('')}</ul>` : `<p class="soft">${view.who ? `가계부에 ${whoseText()} 예적금이 없습니다.` : '가계부의 저축 관리 탭에 예적금이 없습니다.'}</p>`}</section>
      ${!view.who && all.length > 1 ? `<section><h2>주인별</h2>${shares(all.sort((a, b) => b[1] - a[1]), sum)}</section>` : ''}</div>
      <p class="small">부부 가계부의 저축 관리 탭에서 고치면 여기에 반영됩니다.${sample ? '' : ' <button class="text" data-do="dropHome">가계부 연결 끊기</button>'}</p>`;
  }
  // 가계부 앱과 같은 사이트에 있어, 이 기기에서 가계부를 쓰고 있으면 그 연결 정보를 그대로 쓸 수 있다
  const homeKeys = () => { const c = load('dash.conf.v1'); return c?.url && c?.key ? { url: c.url, key: c.key } : null; };
  function homeForm() {
    const same = homeKeys(), msg = '<p class="msg bad" role="status"></p>', typed = `<form data-form="home"><label>가계부 스크립트 주소<input name="url" type="url" autocomplete="off" placeholder="https://script.google.com/…/exec" required></label><label>가계부 접속 키<input name="key" type="password" autocomplete="off" required></label>${msg}<button class="${same ? '' : 'main'}">연결하기</button></form>`;
    return `<section><h2>부부 가계부를 연결해 주세요</h2><p>예적금은 가계부의 저축 관리 탭에만 적고, 여기서는 읽어서 보여 줍니다. 투자 계좌는 원금이 서로 같은지만 견줍니다. 생활비 같은 다른 내용은 저장하지 않습니다.</p>${same ? `<form data-form="home" data-same="1">${msg}<button class="main">이 기기의 가계부로 연결하기</button></form><details><summary>주소와 키를 직접 적기</summary>${typed}</details>` : typed}</section>`;
  }
  async function connectHome(form) {
    if (sample) throw new Error('예시에서는 연결할 수 없습니다.');
    const c = form.dataset.same ? homeKeys() : { url: form.url.value.trim(), key: form.key.value.trim() };
    if (!c || !/^https:\/\/script\.google\.com\/[\w./-]+\/exec$/.test(c.url)) throw new Error('https://script.google.com/ 으로 시작하고 /exec로 끝나는 주소를 넣어 주세요.');
    const got = await readHome(c), done = (me) => { home = { ...c, me }; saved = got; homeBad = ''; store(HOME, home); store(SAVED, saved); render(); };
    if (got.people.length < 2) return done(got.people[0] || '');
    pending = { done };
    open(`<h2>가계부에서 내 이름은 무엇인가요?</h2><div class="row">${got.people.map((n) => `<button data-do="iAm" data-name="${esc(n)}">${esc(n)}</button>`).join('')}</div>`);
  }
  function editOwners() {
    open(`<form data-form="owners"><h2>계좌 주인 정하기</h2><div class="grid">${data.accounts.map((a, i) => `<label>${esc(a.name)}<select name="o${i}">${Savings.OWNERS.map((o) => `<option ${o === habit(a).owner ? 'selected' : ''}>${o}</option>`).join('')}</select></label>`).join('')}</div>${foot('저장')}</form>`);
  }

  /* ---------- 자산 기록 ---------- */
  function assets() {
    const pts = assetPoints(), all = Assets.monthly(pts), list = all.filter((x) => !view.year || x.month.startsWith(view.year)), seen = list.filter((x) => x.put !== null), put = add(seen, (x) => x.put), gain = add(seen, (x) => x.gain), last = list.at(-1), at = (x) => all.findIndex((y) => y.month === x.month);
    const pace = (x) => { const old = all.find((y) => y.month === `${+x.month.slice(0, 4) - 1}${x.month.slice(4)}`); return old?.value > 0 ? pct(x.value / old.value - 1) : '-'; };
    const years = [...new Set([today().slice(0, 4), ...all.map((x) => x.month.slice(0, 4))])].sort().reverse();
    return `${data.history ? '' : `<p class="warnbox">순자산을 날마다 저장하려면 구글 시트의 스크립트를 새 판으로 바꿔야 합니다. 바꾼 날부터 쌓입니다.</p>`}
      ${years.length > 1 ? `<div class="bar"><label class="year"><span>기간</span><select data-view="year"><option value="">전체 기간</option>${years.map((y) => `<option value="${y}" ${y === view.year ? 'selected' : ''}>${y}년</option>`).join('')}</select></label></div>` : ''}
      ${!last ? '<section><p>이 기간의 순자산 기록이 없습니다.</p></section>' : `<dl class="figs">${fig(last === all.at(-1) ? (saved ? '지금 투자 순자산' : '지금 순자산') : `${ym(last.month)} 말 순자산`, won(last.value))}${seen.length ? fig('늘어난 금액', sign(put + gain), `${dot(seen[0] === all[0] ? pts[0].date : seen[0].month)}부터`, tone(put + gain)) + fig('그중 새로 넣은 돈', sign(put)) + fig('그중 투자로 번 돈', sign(gain), '', tone(gain)) : ''}</dl>
      <div class="two late">${seen.length ? `<section><h2>달마다 늘거나 준 이유</h2><div class="keys"><span style="--c:var(--s1)">넣은 돈</span><span style="--c:var(--s2)">투자 손익</span></div>${chart('why', (b) => columns(b, seen, (x) => [[x.put, 'var(--s1)'], [x.gain, 'var(--s2)']], `순자산이 ${sign(put + gain)} 바뀜`, (x) => `${ym(x.month)}<br>순자산 <b>${sign(x.put + x.gain)}</b><br>넣은 돈 ${sign(x.put)}<br>투자 손익 ${sign(x.gain)}`))}</section>` : ''}
      <section><h2>월말 자산 기록</h2>${seen.length || !data.history ? '' : '<p>오늘이 첫 기록입니다. 내일부터 늘고 준 이유가 함께 나옵니다.</p>'}<div class="wide"><table><tr><th>달</th><th class="n">순자산</th><th class="n">늘어난 금액</th><th class="n">증감률</th><th class="n">넣은 돈</th><th class="n">투자 손익</th><th class="n">1년 전보다</th></tr>${[...list].reverse().map((x) => { const before = all[at(x) - 1]?.value; return `<tr><td class="num">${dot(x.month)}${x.guess ? ' <span class="soft">계산</span>' : ''}</td><td class="n"><b>${won(x.value)}</b></td>${x.put === null ? '<td class="n">-</td><td class="n">-</td><td class="n">-</td><td class="n">-</td>' : `<td class="n ${tone(x.put + x.gain)}">${sign(x.put + x.gain)}</td><td class="n">${before > 0 ? pct(x.value / before - 1) : '-'}</td><td class="n">${sign(x.put)}</td><td class="n ${tone(x.gain)}">${sign(x.gain)}</td>`}<td class="n">${pace(x)}</td></tr>`; }).join('')}</table></div>
      <p class="small" style="margin-top:12px">달마다 마지막으로 적힌 금액입니다. 넣은 돈은 입금에서 출금을 뺀 값이고, 나중에 더한 계좌는 처음 금액을 넣은 돈으로 셉니다. 주식을 다른 증권사에서 옮겨 오면 투자 손익에 섞일 수 있습니다.${all.some((x) => x.guess) ? ' "계산"은 실제 거래 기록에 그때 시세를 곱한 값이라 증권사 금액과 조금 다를 수 있습니다.' : ''}</p></section></div>`}`;
  }

  /* ---------- 매매 일지 ---------- */
  const paidOut = (t) => t.type === '이자' && +t.amount < 0, nameOf = (t) => t.name || t.code || (paidOut(t) ? '낸 이자' : '');
  const lentTag = (t) => (t.credit ? ' <span class="tag c">신용</span>' : '');
  const tradeList = (l) => `<ul class="list">${l.map((t) => { const flow = t.type === '입금' || t.type === '출금', amount = t.type === '배당' ? dividendOf(t) : L.gross(t); return `<li><button class="item" data-do="editTrade" data-id="${esc(t.id)}"><span><span class="tag ${t.type === '매수' ? 'b' : t.type === '매도' ? 's' : 'o'}">${esc(t.type)}</span> <b>${esc(nameOf(t) || t.account)}</b>${lentTag(t)}</span><b class="num">${flow ? (t.type === '입금' ? '+' : '-') + won(Math.abs(amount)) : won(amount)}</b>
    <small class="num">${dot(t.date)} ${esc(t.account)}${t.qty ? `<br>${cnt(t.qty)}주 × ${won(t.price)}` : ''}</small><small class="num ${t.pnl ? tone(t.pnl) : ''}">${flow ? { moved: '계좌 사이 이동', offer: '공모주 청약', cash: '' }[L.flowKind(t)] : t.pnl === undefined ? '' : t.pnl === null ? '손익 모름' : sign(t.pnl) + (t.rate === null ? '' : ` (${pct(t.rate)})`)}</small>
    ${t.memo ? `<span class="small" style="grid-column:1/3;text-align:left;color:var(--ink)">${esc(t.memo)}</span>` : ''}</button></li>`; }).join('')}</ul>`;
  // 표의 한 줄. 줄 어디를 눌러도 고치는 창이 열리고, 이름은 키보드로도 누를 수 있다
  const rowGo = (t) => `data-do="editTrade" data-id="${esc(t.id)}"`, rowName = (t) => `<button class="text" ${rowGo(t)}>${esc(nameOf(t) || '-')}</button>`;
  const tradeTable = (l) => table(['날짜', '구분', '종목', '계좌', '#수량', '#단가', '#금액', '#손익', '#수익률', '메모'], l.map((t) => {
    const flow = t.type === '입금' || t.type === '출금', amount = t.type === '배당' ? dividendOf(t) : L.gross(t), kind = flow ? { moved: '계좌 사이 이동', offer: '공모주 청약' }[L.flowKind(t)] || '' : '', c = t.pnl ? tone(t.pnl) : '';
    return [[dot(t.date), `<span class="tag ${t.type === '매수' ? 'b' : t.type === '매도' ? 's' : 'o'}">${esc(t.type)}</span>`, rowName(t) + lentTag(t), esc(t.account), t.qty ? cnt(t.qty) + unitOf(t) : '', t.qty ? won(t.price) : '', `<b>${flow ? (t.type === '입금' ? '+' : '-') + won(Math.abs(amount)) : won(amount)}</b>`, t.pnl === undefined || flow ? '' : t.pnl === null ? ['모름', 'soft'] : [sign(t.pnl), c], Number.isFinite(t.rate) && !flow ? [pct(t.rate), c] : '', [esc([kind, t.memo].filter(Boolean).join(', ')), 'note']], rowGo(t)];
  }));
  function journal() {
    if (!ledger().length) return nothing();
    const whole = inYear(rowsAll()), flow = view.flow === '1', every = view.flow === '2' ? whole.filter((t) => t.credit || paidOut(t)) : whole, l = flow ? L.flows(every).list : every, s = L.summarize(every), sells = every.filter((t) => t.type === '매도' && Number.isFinite(t.pnl)), avg = (x) => (x.length ? add(x, (t) => t.pnl) / x.length : 0), win = avg(sells.filter((t) => t.pnl > 0)), lose = avg(sells.filter((t) => t.pnl < 0)), f = L.flows(every);
    const aside = (x, what) => (x.in || x.out ? `<p class="small">${what}은 위 금액에서 뺐습니다. 들어온 돈 ${won(x.in)}, 나간 돈 ${won(x.out)}.</p>` : '');
    return `<div class="bar">${yearPick()}<div class="row"><button data-do="import">거래내역 넣기</button><button data-do="editTrade" data-id="">입금과 매매 적기</button></div></div>${seg('flow', [['', '거래 모두'], ['1', '입출금만'], ['2', '신용만']], view.flow || '')}
      ${flow ? `<dl class="figs three">${fig('더 넣은 돈', sign(f.cash.in - f.cash.out), '입금에서 출금을 뺌')}${fig('넣은 돈', won(f.cash.in))}${fig('뺀 돈', won(f.cash.out))}</dl>${aside(f.moved, '증권사 안의 내 계좌 사이에서 옮긴 돈(대체)')}${aside(f.offer, '공모주 청약에 넣고 돌려받은 돈')}`
        : `<dl class="figs">${fig('이익으로 판 횟수', `${s.wins} / ${sells.length}`, sells.length ? `${(s.wins / sells.length * 100).toFixed(0)}%` : '')}${fig('이익일 때 평균', sign(win), '', tone(win))}${fig('손실일 때 평균', sign(lose), '', tone(lose))}${fig('수수료와 세금', won(s.fee + s.tax))}</dl>`}
      <section>${l.length ? (pc.matches ? tradeTable : tradeList)(l.slice(0, view.limit)) : '<p>이 기간에는 기록이 없습니다.</p>'}${l.length > view.limit ? `<button data-do="more">더 보기 (${l.length - view.limit}건 남음)</button>` : ''}</section>`;
  }

  /* ---------- 자동매매와 모의투자 ---------- */
  const auto = () => (data.bot ? botBox() : '<section><h2>미국 ETF 자동매매</h2><p>iMac의 연결 프로그램을 설치하면 상태가 여기에 나옵니다.</p></section>') + paper();

  /* ---------- 설정: 엑셀로 내보내기 ---------- */
  function sheets() {
    const region = listed(), all = ledger(), pick = (r) => all.filter((t) => t.type === '배당' && region(t) === r).map((t) => ({ 날짜: t.date, 계좌: t.account, 종목: t.name || t.code, '세금 전': L.gross(t), 세금: +t.tax || 0, '받은 금액': dividendOf(t), ...(r === '해외' ? { '받은 달러': dollarsOf(t) === null ? '' : +dollarsOf(t).toFixed(2), 환율: dollarsOf(t) === null ? '' : t.price } : {}) }));
    const months = new Map(); for (const t of all) { const k = t.date.slice(0, 7); if (!months.has(k)) months.set(k, []); months.get(k).push(t); }
    const keep = [view.account, view.who]; view.account = view.who = ''; const worth = Assets.monthly(assetPoints()), save = deposits(); [view.account, view.who] = keep;
    const line = (t) => ({ 날짜: t.date, 계좌: t.account, 구분: t.type, 종목코드: t.code, 종목: t.name, 수량: t.qty || '', 단가: t.type === '배당' ? '' : t.price || '', 금액: L.gross(t), 수수료: +t.fee || 0, 세금: +t.tax || 0, 손익: Number.isFinite(t.pnl) ? Math.round(t.pnl) : '', 메모: t.memo });
    return { '배당금(국내 상장)': pick('국내'), '배당금(해외 상장)': pick('해외'), 월간손익: [...months].map(([k, l]) => { const p = profit(l); return { 달: k, '매도 손익': Math.round(p.pnl), 배당금: Math.round(p.dividend), 이자: Math.round(p.interest), 합계: Math.round(p.total) }; }),
      자산기록: worth.reverse().map((x) => ({ 달: x.month, 기준일: x.date, 순자산: x.value, '넣은 돈': x.put ?? '', '투자 손익': x.gain ?? '' })),
      보유종목: data.holdings.filter((h) => h.qty).map(valued).map((h) => ({ 계좌: h.account, 종목코드: h.code, 종목: h.name, 수량: h.qty, '평균 단가': +(+h.avg).toFixed(2), 현재가: h.use ?? '', 평가금액: h.value === null ? '' : Math.round(h.value), 손익: h.gain === null ? '' : Math.round(h.gain), '목표 비중(%)': h.target ?? '' })), ...(save.length ? { 예적금: save.map((x) => ({ 이름: x.name, 주인: x.who, 종류: x.kind, 금리: x.rate ?? '', 잔액: x.balance, 목표: x.target || '' })) } : {}),
      거래기록: all.map(line), ...(counted() && old.length ? { '거래기록(계산에서 뺀 것)': old.map(line) } : {}) };
  }
  function setting() {
    if (!window.XLSX) script('vendor/xlsx.full.min.js').catch(() => {});      // 누르자마자 저장할 수 있게 미리 받는다
    return `<section><h2>데이터 내보내기</h2><p>모든 계좌의 기록을 엑셀 파일 하나로 받습니다. 아래 항목이 각각 시트 한 장이 됩니다.</p><ul class="rows" style="max-width:460px;margin:18px 0">${Object.entries(sheets()).map(([k, v]) => `<li><b>${k}</b><span class="num soft">${cnt(v.length)}줄</span></li>`).join('')}</ul><button class="main" data-do="excel">엑셀 다운로드</button><p class="msg" role="status" id="saved"></p></section>`;
  }
  async function excel(el) {
    const msg = $('#saved'); el.disabled = true; msg.classList.remove('bad'); msg.textContent = '만드는 중입니다.';
    try {
      if (!window.XLSX) await script('vendor/xlsx.full.min.js');
      const X = window.XLSX, book = X.utils.book_new();
      for (const [k, v] of Object.entries(sheets())) { const ws = X.utils.json_to_sheet(v); ws['!cols'] = Object.keys(v[0] || {}).map((c) => ({ wch: c === '종목' || c === '메모' ? 28 : 13 })); X.utils.book_append_sheet(book, ws, k); }
      const type = 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet', file = new File([X.write(book, { type: 'array', bookType: 'xlsx' })], `폴리오_${today()}.xlsx`, { type });
      // 홈 화면에 더한 아이폰 앱에서는 내려받기 대신 공유 창으로 파일을 저장한다
      if (navigator.standalone && navigator.canShare?.({ files: [file] })) { try { await navigator.share({ files: [file] }); } catch (e) { if (e.name !== 'AbortError') throw e; msg.textContent = ''; return; } }
      else { const a = document.createElement('a'); a.href = URL.createObjectURL(file); a.download = file.name; a.click(); setTimeout(() => URL.revokeObjectURL(a.href), 60000); }
      msg.textContent = '엑셀 파일을 만들었습니다.';
    } catch (e) { msg.classList.add('bad'); msg.textContent = `파일을 만들지 못했습니다. ${e.message}`; } finally { el.disabled = false; }
  }

  /* ---------- 연금 매수 ---------- */
  function pension() {
    const saving = (a) => targets(a.name) || habit(a).type !== '일반' || /연금|IRP|퇴직/i.test(a.name), list = picked().filter(saving), rest = picked().filter((a) => !saving(a));
    // 원금을 적은 계좌가 둘 이상이면 합쳐서도 보여 준다
    const es = list.map(earned).filter((e) => e && !e.missing), put = add(es, (e) => e.put), now_ = add(es, (e) => e.now);
    const all = es.length > 1 ? `<dl class="figs three">${fig('넣은 원금', won(put), `원금을 적은 계좌 ${es.length}개`)}${fig('지금 금액', won(now_))}${fig('원금 대비 손익', sign(now_ - put), put > 0 ? pct(now_ / put - 1) : '', tone(now_ - put))}</dl>` : '';
    const ask = (a, main) => `<button class="${main ? 'main' : ''}" data-do="editAccount" data-name="${esc(a.name)}">${main ? '' : esc(a.name) + ' '}목표 비중 정하기</button>`;
    return `<div class="bar"><p class="soft intro">넣은 금액을 적으면 살 수량을, 비워 두면 지금 가진 것으로 맞추는 매도와 매수를 계산합니다. 막대의 세로줄이 목표이고, 모든 종목이 옅은 띠 안에 있으면 리밸런싱하지 않습니다.</p><button data-do="editAccount" data-name="" data-kind="연금저축">계좌 추가</button></div>${all}${list.map((a) => {
      const set = targets(a.name), { x, band, r } = plan(a), b = set && buying(a), items = itemsOf(a, x), sum = x.cash + add(items, (i) => i.price * i.qty), part = (i) => (sum > 0 ? i.price * i.qty / sum * 100 : 0);
      // 리밸런싱하지 않는 구간. 계산(lib/rebalance.js)과 같은 기준이다
      const room = (i) => [Math.max(0, i.target - band) * 100, Math.min(1, i.target + band) * 100], off = (i) => { const [lo, hi] = room(i); return !set || !i.price ? '' : (i.target ? part(i) > hi + 1e-7 : i.qty > 0) ? '높음' : part(i) < lo - 1e-7 ? '낮음' : ''; };
      const n1 = (v) => +v.toFixed(1);
      return `<section class="two pension"><div><h2>${esc(a.name)} <span class="num soft">${won(x.total)}</span></h2>${((e) => (e ? `<p class="earned num">원금 대비 손익 ${e.missing ? '<b>가격을 모르는 종목이 있어 계산하지 못했습니다</b>' : earnedText(e)}<br><small>원금 ${won(e.put)}${e.later ? ` (${dot(e.since)} 뒤에 넣은 ${won(e.later)} 포함)` : ''}</small> <button class="text" data-do="editPaid" data-name="${esc(a.name)}">원금 고치기</button></p>` : `<p class="earned"><button data-do="editPaid" data-name="${esc(a.name)}">원금 적고 원금 대비 손익 보기</button></p>`))(earned(a))}${items.length ? `<ul class="rows">${items.map((i) => `<li><b>${esc(i.name)}</b><span class="num"><b>${i.price ? part(i).toFixed(1) + '%' : '시세 없음'}</b>${set ? ` <small>목표 ${n1(i.target * 100)}%</small>` : ''}</span><div class="track${off(i) ? ' off' : ''}">${i.target ? `<s style="left:${room(i)[0].toFixed(2)}%;width:${(room(i)[1] - room(i)[0]).toFixed(2)}%"></s>` : ''}<i style="width:${Math.min(100, part(i)).toFixed(2)}%"></i>${i.target ? `<em style="left:${(i.target * 100).toFixed(2)}%"></em>` : ''}</div>${set ? `<small class="room num">${i.target ? `유지 구간 ${n1(room(i)[0])}~${n1(room(i)[1])}%` : '목표가 없는 종목'}${off(i) ? `<b>${off(i) === '높음' ? '구간보다 높음' : '구간보다 낮음'}</b>` : ''}</small>` : ''}</li>`).join('')}</ul>` : '<p class="soft">아직 적은 종목이 없습니다.</p>'}</div>
        <div>${set ? `${calcForm(a, b)}${b ? buyBox(a, b, band) : `<p class="small">지금 있는 현금 ${won(x.cash)}도 함께 씁니다.${LIMITED.includes(habit(a).type) ? ` ${habit(a).type}${habit(a).type === 'IRP' ? '는' : '은'} 위험자산을 70%까지만 삽니다.` : ''}</p>`}
        ${r.errors.length && !b ? `<p class="warnbox">${esc(r.errors.join(' '))}</p>` : ''}
        <div class="row small-row"><button class="text" data-do="editAccount" data-name="${esc(a.name)}">목표 고치기</button>${a.autoAt ? '' : `<button class="text" data-do="editTrade" data-id="" data-kind="입금" data-name="${esc(a.name)}">입금과 매매 적기</button>`}</div>`
          : `<p>목표 비중을 아직 정하지 않았습니다. 정하면 막대에 목표 세로줄이 생기고, 여기서 살 수량을 계산할 수 있습니다.</p>${ask(a, true)}`}</div></section>`;
    }).join('')}${rest.length ? `<section><h2>${list.length ? '다른 계좌도 목표 비중으로 관리하기' : '먼저 목표 비중을 정해 주세요'}</h2><p class="soft">목표 비중을 정하면 이 화면에서 살 수량을 계산할 수 있습니다.</p><div class="row">${rest.map((a) => ask(a)).join('')}</div></section>` : ''}`;
  }

  /* ---------- 모의투자 ---------- */
  function paper() {
    const p = data.paper;
    if (!p) return `<section><h2>모의투자 결과가 아직 없습니다</h2><p>iMac 프로그램을 설정하면 매일 저녁 모의투자가 끝난 뒤 결과가 여기로 옵니다.</p></section>`;
    const rank = [...p.books].sort((a, b) => b.value - a.value);
    return `<div class="two"><section><h2>모의투자 비교</h2><p class="soft">가짜 돈 ${won(p.capital)}씩${p.last ? `, ${esc(p.last.replace(/-/g, '.'))}까지` : ''}</p><ul class="list">${rank.map((b, i) => `<li><details style="border:0;padding:0"><summary style="font-weight:400;list-style:none"><div class="item"><span>${i + 1}위 <b>${esc(b.name)}</b></span><b class="num">${won(b.value)}</b>
      <small>${esc(b.group)}, 최대 하락 ${(b.drop * 100).toFixed(1)}%</small><small class="num ${tone(b.value / p.capital - 1)}">${pct(b.value / p.capital - 1, 2)}</small></div></summary>
      <p class="small" style="margin-top:8px">${b.halted ? '손실 한도에 닿아 새 매수를 멈췄습니다. ' : ''}${b.trades ? `끝난 매매 ${b.trades}번 중 ${b.wins}번 이익. ` : ''}현금 ${won(b.cash)}</p>
      ${b.held.length ? `<table>${b.held.map(([n, q, v]) => `<tr><td>${esc(n)}</td><td class="n">${cnt(q)}주</td><td class="n">${won(v)}</td></tr>`).join('')}</table>` : ''}</details></li>`).join('')}</ul></section>
      <section><h2>모의투자에서 사고판 기록</h2>${p.log.length ? `<ul class="list">${p.log.slice(0, 40).map((t) => `<li><div class="item"><span>${esc(t.name)} ${esc(t.kind)}</span><span class="num">${cnt(t.qty)}주 × ${won(t.price)}</span><small>${esc(t.date.replace(/-/g, '.'))} ${esc(t.book)}</small><span></span></div></li>`).join('')}</ul>` : '<p>아직 없습니다. 첫 매매는 규칙에 맞는 날부터 기록됩니다.</p>'}</section></div>`;
  }

  /* ---------- 창 ---------- */
  const dialog = $('#dialog');
  function open(html) { dialog.innerHTML = html; if (!dialog.open) dialog.showModal(); dialog.scrollTop = 0; }
  const foot = (label, extra = '') => `<p class="msg bad" role="status"></p><div class="row"><button class="main">${label}</button><button type="button" data-do="close">닫기</button>${extra}</div>`;
  const val = (n) => (n === null || n === undefined || n === '' ? '' : n);
  const read = (f, k) => { const s = String(f.get(k) ?? '').replace(/,/g, '').trim(); if (s === '') return null; const n = Number(s); if (!Number.isFinite(n) || n < 0) throw new Error(`"${s}"은(는) 숫자가 아닙니다.`); return n; };

  // 종목코드로 이름 찾기. lib/krx.txt는 한 줄에 "코드<탭>이름"이고, 처음 쓸 때 한 번만 받는다
  let krx = null;
  const loadNames = () => (krx ??= fetch('lib/krx.txt').then((r) => { if (!r.ok) throw new Error(); return r.text(); }).then((s) => new Map(s.split('\n').filter((l) => l && l[0] !== '#').map((l) => l.split('\t')))).catch(() => { krx = null; return new Map(); }));
  const nameFor = async (code) => data.holdings.find((h) => h.code === code && h.name)?.name.replace(/ \((신용|담보대출)\)$/, '') || (await loadNames()).get(code) || '';
  async function fillName(input) {
    const box = input.closest('.grid'), to = $('[name=name]', box), hint = $('.hint', box), raw = input.value.trim(), code = raw.length === 6 ? I.code(raw) : '';
    const mine = () => !to.value.trim() || to.value === to.dataset.auto;      // 직접 적은 이름은 바꾸지 않는다
    if (hint) hint.textContent = '';
    const name = code ? await nameFor(code) : '';
    if (input.value.trim() !== raw || !input.isConnected) return;              // 찾는 사이에 코드를 고쳤다
    if (mine()) { to.value = to.dataset.auto = name; const safe = $('[data-safe]', box); if (safe && name) safe.checked = SAFE.test(name); }
    if (hint) hint.textContent = code && !name && !to.value.trim() ? '이 코드의 이름을 찾지 못했습니다. 종목명을 직접 적어 주세요.' : raw.length === 6 && !code ? '종목코드를 확인해 주세요.' : '';
  }
  const row = (h = {}, safe = SAFE.test(h.name || '')) => `<div class="edit" data-row><div class="grid" style="margin:0"><label>종목코드 (6자리)<input name="code" value="${esc(h.code)}" autocomplete="off" autocapitalize="characters" maxlength="6"></label><label>목표 비중(%)<input name="target" inputmode="decimal" value="${val(h.target)}"></label>
    <label class="full">종목명 (코드를 넣으면 자동)<input name="name" value="${esc(h.name)}" autocomplete="off"></label><small class="full hint" role="status"></small>
    <label>수량<input name="qty" inputmode="decimal" value="${val(h.qty)}"></label><label>평균 단가<input name="avg" inputmode="decimal" value="${val(h.avg)}"></label>
    <label class="full check irp"><input type="checkbox" data-safe ${safe ? 'checked' : ''}>안전자산 (예금, 머니마켓, 채권형, 채권혼합, 적격 TDF)</label><label class="full">직접 입력가 (구글에 시세가 없는 펀드 등만)<input name="manual" inputmode="decimal" value="${val(h.manual)}"></label></div><button type="button" class="text bad" data-do="dropRow">이 종목 빼기</button></div>`;
  function editAccount(name, kind) {
    const a = data.accounts.find((x) => x.name === name) || { name: '', cash: 0, band: 5, kind: [kind || '일반', view.who ? `주인 ${view.who}` : ''].filter(Boolean).join(', ') }, put = data.trades.filter((t) => t.account === name).length, held = data.holdings.filter((h) => h.account === name && name && !(h.qty < 0)), m = habit(a);
    open(`<form data-form="account" data-name="${esc(name)}" data-kind="${m.type}"><h2>${name ? esc(name) : kind ? '연금 계좌 추가' : '새 계좌'}</h2>${a.autoAt ? `<p class="small">수량과 현금은 iMac이 매일 증권사 잔고로 바꿉니다 (마지막 ${esc(a.autoAt)}). 여기서는 목표 비중만 정하면 됩니다.</p>` : ''}
      <div class="grid"><label class="full">계좌 이름 (계좌번호는 쓰지 마세요)<input name="account" value="${esc(a.name)}" required maxlength="20" ${a.autoAt ? 'readonly' : ''}></label><label>현금(원)<input name="cash" inputmode="numeric" value="${val(a.cash)}"></label><label>허용 폭(%p)<input name="band" inputmode="decimal" value="${val(a.band)}"></label>
      <label>계좌 종류<select name="type" data-type>${KINDS.map((k) => `<option ${k === m.type ? 'selected' : ''}>${k}</option>`).join('')}</select></label><label>주인<select name="owner">${Savings.OWNERS.map((k) => `<option ${k === m.owner ? 'selected' : ''}>${k}</option>`).join('')}</select></label>
      <label>지금까지 넣은 원금(원, 비워도 됨)<input name="paid" inputmode="numeric" value="${val(m.paid || '')}"></label><label>원금 기준일 (이날까지 넣은 돈)<input name="paidAt" type="date" value="${m.paidAt || today()}"></label></div>
      <h3>가진 종목</h3><div id="rows">${held.map((h) => row(h, LIMITED.includes(m.type) ? isSafe(m, h) : undefined)).join('')}</div><div class="row"><button type="button" data-do="addRow">종목 더하기</button><button type="button" data-do="four">ETF 4개 넣기 (25%씩, IRP와 퇴직연금은 위험 70%)</button>${name && data.trades.some((t) => t.account === name) && !a.autoAt && !held.some((h) => h.qty > 0) ? '<button type="button" data-do="fromTrades">거래 기록으로 수량 채우기</button>' : ''}</div>
      <details><summary>종목과 비중을 한꺼번에 붙여넣기</summary><textarea name="paste" placeholder="102110 TIGER 200 25%&#10;426020 TIME 미국S&amp;P500액티브 25%"></textarea><button type="button" data-do="pasteRows">채우기</button></details>
      ${foot('저장', name ? '<button type="button" class="bad text" data-do="dropAccount">계좌 지우기</button>' : '')}${name && !a.autoAt && put ? `<div class="row"><button type="button" class="bad text" data-do="dropTrades">이 계좌의 거래 ${cnt(put)}건 모두 지우기</button></div>` : ''}</form>`);
  }
  function readPaid(f) {
    const paid = Math.round(read(f, 'paid') || 0), paidAt = f.get('paidAt');
    if (paid && !/^\d{4}-\d\d-\d\d$/.test(paidAt)) throw new Error('원금 기준일을 골라 주세요.');
    if (paid && paidAt > today()) throw new Error('원금 기준일은 오늘까지만 고를 수 있습니다.');
    return { paid, paidAt: paid ? paidAt : '' };
  }
  function editPaid(name) {
    const h = habit(data.accounts.find((a) => a.name === name));
    open(`<form data-form="paid" data-name="${esc(name)}"><h2>${esc(name)} 원금</h2><p class="small">이날까지 넣은 돈에서 뺀 돈을 뺀 금액을 적어 주세요. 그다음 날부터 "입금과 매매 적기"로 적는 입금은 원금에 저절로 더해지니 다시 고치지 않아도 됩니다.</p>
      <div class="grid"><label>넣은 원금(원)<input name="paid" inputmode="numeric" required value="${h.paid || ''}"></label><label>원금 기준일 (이날까지)<input name="paidAt" type="date" required max="${today()}" value="${h.paidAt || today()}"></label></div>${foot('저장')}</form>`);
  }
  async function savePaid(form) {
    const f = new FormData(form), p = readPaid(f);
    if (!p.paid && !habit(data.accounts.find((a) => a.name === form.dataset.name)).paid) throw new Error('원금을 적어 주세요.');
    await save({ accounts: data.accounts.map((a) => (a.name === form.dataset.name ? { ...a, kind: habitText({ ...habit(a), ...p }) } : a)) });
  }
  async function saveAccount(form) {
    const f = new FormData(form), old = form.dataset.name, name = f.get('account').trim();
    if (!name) throw new Error('계좌 이름을 적어 주세요.');
    if (/\d{5,}|\d+-\d+-\d+/.test(name)) throw new Error('계좌번호 대신 "단기", "연금저축" 같은 이름을 적어 주세요.');
    if (name !== old && data.accounts.some((a) => a.name === name)) throw new Error('같은 이름의 계좌가 이미 있습니다.');
    // 이름을 찾는 중에 저장을 눌렀거나 코드만 적은 종목도 이름을 채운다
    await Promise.all($$('[data-row] [name=code]', form).filter((el) => el.value.trim() && !$('[name=name]', el.closest('.grid')).value.trim()).map(fillName));
    const rows = $$('[data-row]', form).map((el) => {
      const g = new FormData(); $$('input', el).forEach((i) => g.append(i.name, i.value));
      const raw = g.get('code').trim().toUpperCase(), code = I.code(raw), nm = g.get('name').trim();
      if (raw && !code) throw new Error(`종목코드 "${raw}"을(를) 확인해 주세요. 6자리여야 합니다.`);
      return { account: name, code, name: nm, qty: read(g, 'qty') || 0, avg: read(g, 'avg') || 0, target: read(g, 'target'), manual: read(g, 'manual') };
    }).filter((h) => h.code || h.name).concat(data.holdings.filter((h) => old && h.account === old && h.qty < 0).map((h) => ({ ...h, account: name })));
    const sum = rows.reduce((s, h) => s + (h.target || 0), 0);
    if (sum && Math.abs(sum - 100) > 0.01) throw new Error(`목표 비중의 합이 ${+sum.toFixed(2)}%입니다. 100%가 되게 고쳐 주세요.`);
    const next0 = { type: f.get('type'), owner: f.get('owner'), amount: habit(data.accounts.find((a) => a.name === old) || {}).amount, seen: habit(data.accounts.find((a) => a.name === old) || {}).seen, ...readPaid(f), safe: $$('[data-row]', form).filter((el) => $('[data-safe]', el).checked).map((el) => I.code($('[name=code]', el).value) || $('[name=name]', el).value.trim()).filter(Boolean) };
    const risky = rows.reduce((s, h) => s + (next0.safe.includes(h.code || h.name) ? 0 : h.target || 0), 0);
    if (LIMITED.includes(next0.type) && risky > 70.01) throw new Error(`이 계좌는 위험자산을 70%까지만 살 수 있는데 목표가 ${+risky.toFixed(2)}%입니다. 목표를 낮추거나, 안전자산인 종목에 표시해 주세요.`);
    const base = data.accounts.find((a) => a.name === old) || { kind: '', autoFrom: '', autoAt: '', autoNote: '' }, next = { ...base, name, kind: habitText(next0), cash: read(f, 'cash') || 0, band: read(f, 'band') ?? 5 };
    const quotes = new Map(data.holdings.map((h) => [h.code, h]));
    const tables = { accounts: old ? data.accounts.map((a) => (a.name === old ? next : a)) : [...data.accounts, next],
      holdings: [...data.holdings.filter((h) => h.account !== old || !old), ...rows.map((h) => ({ ...h, price: quotes.get(h.code)?.price ?? null, change: quotes.get(h.code)?.change ?? null }))] };
    if (old && old !== name && data.trades.some((t) => t.account === old)) tables.trades = data.trades.map((t) => (t.account === old ? { ...t, account: name } : t));
    if (data.holdings.length > 1 && !tables.holdings.length) throw new Error('모든 종목을 한꺼번에 뺄 수는 없습니다. 구글 시트의 "보유" 탭에서 지워 주세요.');
    await save(tables);
    if (view.who && view.who !== next0.owner) view.who = view.account = '';
    if (!old) view.account = '';      // 다른 계좌만 보고 있었어도 새 계좌가 보이게 한다
  }

  /* ---------- 손으로 관리하는 계좌의 입금과 매매 ---------- */
  // 계산한 주문을 채워 두고, 실제로 체결된 수량과 금액으로 고쳐 넣는 창
  function editOrders(name) {
    const a = data.accounts.find((x) => x.name === name), m = buying(a), orders = m ? m.r.orders : [];
    const rows = orders.map((o) => ({ o, i: data.holdings.findIndex((h) => h.account === name && !(h.qty < 0) && (o.code ? h.code === o.code : h.name === o.name)) })).filter((x) => x.i >= 0);
    open(`<form data-form="moves" data-name="${esc(name)}" data-cash="${+a.cash || 0}"><h2>${esc(name)} 매매 일지 입력</h2><p class="small">체결된 수량과 금액으로 고친 뒤 입력을 눌러 주세요. 매매하지 않은 종목은 수량을 0으로 적습니다.</p>
      <div class="grid"><label>날짜<input name="date" type="date" value="${today()}" required></label><label>입금액(원)<input name="deposit" inputmode="numeric" value="${m?.amount ? cnt(m.amount) : ''}"></label></div>
      <ul class="fills">${rows.map(({ o, i }) => `<li data-move="${i}" data-price="${o.amount / o.qty}" data-unit="${unitOf(o)}"><input type="hidden" name="side" value="${o.side || '매수'}"><p><span class="tag ${o.side === '매도' ? 's' : 'b'}">${o.side || '매수'}</span> <b>${esc(o.name)}</b> <small class="num" data-each></small></p>
        <label>수량(${unitOf(o)})<input name="qty" inputmode="decimal" value="${cnt(o.qty)}"></label><label>금액(원)<input name="amount" inputmode="numeric" value="${cnt(Math.round(o.amount))}"></label></li>`).join('')}</ul>
      <label>매매 뒤 현금(원). 비워 두면 계산한 값이 들어갑니다<input name="cash" inputmode="numeric"></label>${foot('입력')}</form>`);
    fillSums($('form', dialog));
  }
  // 수량을 고치면 금액을 따라 바꾸되, 금액을 직접 고친 종목은 그대로 둔다
  function fillSums(form, changed) {
    const num = (el) => +String(el?.value || '').replace(/,/g, '') || 0, row = changed?.closest('[data-move]');
    if (row && changed.name === 'amount') row.dataset.own = '1';
    if (row && changed.name === 'qty' && !row.dataset.own) $('[name=amount]', row).value = cnt(Math.round(num(changed) * row.dataset.price));
    let cash = +form.dataset.cash + num(form.elements.deposit);
    for (const li of $$('[data-move]', form)) {
      const q = num($('[name=qty]', li)), sum = num($('[name=amount]', li));
      $('[data-each]', li).textContent = q && sum ? `1${li.dataset.unit} ${won(sum / q)}` : '적지 않음';
      if (q) cash += $('[name=side]', li).value === '매도' ? sum : -sum;
    }
    form.elements.cash.placeholder = cnt(Math.round(cash));
  }
  async function saveMoves(form) {
    const f = new FormData(form), name = form.dataset.name, date = f.get('date'), deposit = read(f, 'deposit') || 0, holdings = data.holdings.map((h) => ({ ...h })), trades = [];
    const add = (x) => trades.push({ id: crypto.randomUUID(), date, account: name, code: '', name: '', qty: 0, price: 0, amount: 0, fee: 0, tax: 0, memo: '', source: '직접', ...x });
    let cash = +data.accounts.find((a) => a.name === name).cash || 0;
    if (deposit) { add({ type: '입금', amount: deposit }); cash += deposit; }
    for (const el of $$('[data-move]', form)) {
      const g = new FormData(); $$('input,select', el).forEach((i) => g.append(i.name, i.value));
      const h = holdings[+el.dataset.move], type = g.get('side'), qty = read(g, 'qty') || 0, sum = read(g, 'amount') || 0, had = +h.qty || 0, label = h.name || h.code;
      if (!qty) continue;
      if (!(sum > 0)) throw new Error(`${label}의 금액을 적어 주세요.`);
      if (type === '매도' && qty > had + 1e-6) throw new Error(`${label}은(는) ${cnt(had)}주만 있습니다.`);
      if (type === '매수') { h.avg = +(((+h.avg || 0) * had + sum) / (had + qty)).toFixed(4); h.qty = +(had + qty).toFixed(6); cash -= sum; }
      else { h.qty = +(had - qty).toFixed(6); cash += sum; }
      add({ type, code: h.code, name: h.name, qty, price: +(sum / qty).toFixed(4), amount: sum });
    }
    const told = read(f, 'cash');
    if (!trades.length && told === null) throw new Error('입금액이나 수량을 적어 주세요.');
    if (told === null && cash < -0.5) throw new Error(`현금이 ${won(-cash)} 모자랍니다. 입금액과 산 금액을 확인하거나, 매매 뒤 현금을 직접 적어 주세요.`);
    await save({ accounts: data.accounts.map((a) => (a.name === name ? { ...a, cash: told ?? Math.round(cash) } : a)), holdings, trades: [...data.trades, ...trades] });
    delete view.calc[name];
  }

  // 입금과 매매를 적는 하나뿐인 창. 손으로 관리하는 계좌는 적은 만큼 수량, 평균 단가, 현금도 바뀐다
  const STOCK = ['매수', '매도', '입고', '출고'];
  function editTrade(id, kind, name, date) {
    const byHand = data.accounts.find((a) => !a.autoAt)?.name, first = view.account || picked().find((a) => !a.autoAt)?.name || byHand || data.accounts[0]?.name || '';
    const t = data.trades.find((x) => x.id === id) || { date: date || today(), type: kind === '달러 배당' ? '배당' : kind || '입금', account: name || first }, auto = t.source === '자동', paid = dollarsOf(t);
    if (kind === '달러 배당' || (paid !== null && !auto)) return editDollar(id, t, paid);
    const f = (k, label, type = 'inputmode="decimal"', on = '') => `<label ${on ? `data-on="${on}"` : ''}>${label}<input name="${k}" ${type} value="${esc(val(t[k]) || '')}" autocomplete="off" ${auto ? 'readonly' : ''}></label>`;
    const memo = `<label>메모${auto ? ' (왜 사고팔았는지)' : ''}<textarea name="memo" maxlength="300" ${auto ? '' : 'style="min-height:0;height:64px"'}>${esc(t.memo)}</textarea></label>`;
    open(`<form data-form="trade" data-id="${esc(id)}"><h2>${id ? '거래 기록' : '입금과 매매 적기'}</h2>${auto ? '<p class="small">iMac이 증권사에서 읽은 기록이라 메모만 고칠 수 있습니다.</p>' : ''}${paid === null ? '' : `<p class="num">받은 돈 <b>${bucks(paid)}</b>, 그날 환율 ${(+t.price).toLocaleString('ko-KR', { maximumFractionDigits: 2 })}원</p>`}
      ${auto ? memo : ''}<div class="grid"><label>구분<select name="type" ${auto ? 'disabled' : ''}>${L.TYPES.map((x) => `<option ${x === t.type ? 'selected' : ''}>${x}</option>`).join('')}</select></label>${f('date', TradeDay.traded(t) === t.date ? '날짜' : `결제일 (사고판 날 ${dot(TradeDay.traded(t))})`, 'type="date" required')}
      <label class="full">계좌<select name="account" ${auto ? 'disabled' : ''}>${[...new Set([...data.accounts.map((a) => a.name), t.account].filter(Boolean))].map((x) => `<option ${x === t.account ? 'selected' : ''}>${esc(x)}</option>`).join('')}</select></label>
      ${auto ? '' : '<label class="full" data-on="매수 매도 입고 출고 배당">종목<select name="pick"></select></label>'}
      ${f('code', '종목코드 (6자리)', 'maxlength="6" autocapitalize="characters"', 'new')}${f('name', '종목명', '', 'new')}<small class="full hint" role="status"></small>${f('qty', '수량', undefined, '매수 매도 입고 출고')}${f('price', paid === null ? '단가(원)' : '환율', undefined, '매수 매도 입고 출고')}
      <label class="full"><span data-sum>금액(원)</span><input name="amount" inputmode="decimal" value="${val(t.amount) || ''}" ${auto ? 'readonly' : ''}></label>
      ${f('fee', '수수료(원)', undefined, '매수 매도')}${f('tax', '세금(원)', undefined, '매수 매도 배당 이자')}</div>${auto ? '' : memo}
      ${auto ? '' : `<label class="check" data-reflect><input type="checkbox" name="reflect" ${t.source && t.source !== '직접' ? '' : 'checked'}>계좌의 수량과 현금에도 반영하기</label><p class="small" data-after role="status"></p>`}
      ${foot('저장', auto ? '' : id ? '<button type="button" class="bad text" data-do="dropTrade">지우기</button>' : '<button type="button" data-do="tradeMore">저장하고 더 적기</button>')}</form>`);
    if (!auto) { stocksOf($('form', dialog), t); shapeTrade($('form', dialog)); }
  }
  // 고른 계좌가 가진 종목을 고를 수 있게 채운다
  function stocksOf(form, t = {}) {
    const mine = data.holdings.map((h, i) => ({ h, i })).filter(({ h }) => h.account === form.account.value && !(h.qty < 0) && !coin(h)), at = t.code || t.name ? mine.find(({ h }) => L.same(h, t))?.i ?? '' : t.id ? '' : mine[0]?.i ?? '';
    form.elements.pick.innerHTML = mine.map(({ h, i }) => `<option value="${i}" ${i === at ? 'selected' : ''}>${esc(h.name || h.code)} (${cnt(h.qty)}${unitOf(h)})</option>`).join('') + `<option value="" ${at === '' ? 'selected' : ''}>다른 종목 적기</option>`;
    pickStock(form, !!t.id);
  }
  function pickStock(form, keep) {
    const h = data.holdings[form.elements.pick.value === '' ? -1 : +form.elements.pick.value]; if (keep) return;
    form.elements.code.value = h?.code || ''; form.elements.name.value = h?.name || ''; form.elements.price.value = val(h && L.valueOf(h).use) || '';
  }
  // 구분에 맞는 칸만 보이고, 저장하면 잔고가 어떻게 바뀌는지 미리 적는다
  function shapeTrade(form) {
    const el = form.elements, type = el.type.value, stock = STOCK.includes(type), withStock = stock || type === '배당';
    for (const x of $$('[data-on]', form)) x.hidden = type === '기타' ? false : x.dataset.on === 'new' ? !(withStock && el.pick.value === '') : !x.dataset.on.split(' ').includes(type);
    if (type === '기타' && el.pick.value !== '') for (const k of ['code', 'name']) el[k].closest('label').hidden = true;
    $('[data-sum]', form).textContent = stock ? '금액(원). 비워 두면 수량 × 단가' : type === '배당' || type === '이자' ? '받은 금액(원). 세금을 떼기 전' : '금액(원)';
    const old = data.trades.find((t) => t.id === form.dataset.id), hand = (n) => data.accounts.some((a) => a.name === n && !a.autoAt), able = hand(el.account.value) || (old && hand(old.account)), out = $('[data-after]', form);
    $('[data-reflect]', form).hidden = !able;
    if (!able) { out.textContent = '이 계좌는 iMac이 증권사에서 거래와 잔고를 읽어 옵니다. 여기에 적으면 기록만 남습니다.'; return; }
    let t; try { t = readTrade(form, old); } catch { out.textContent = ''; return; }
    const parts = [], change = (label, a, b, f) => { if (Math.abs(a - b) > 1e-6) parts.push(`${esc(label)} ${f(a)} → <b>${f(b)}</b>`); }, names = [...new Set([old?.account, t.account].filter(hand))];
    try {
      const trades = old ? data.trades.map((x) => (x === old ? t : x)) : [...data.trades, t], next = el.reflect.checked ? L.settle(data.accounts, data.holdings, old ? [old] : [], [t]) : null;
      for (const n of names) {
        const pre = names.length > 1 ? `${n} ` : '', a = data.accounts.find((x) => x.name === n), h = habit(a);
        if (next) {
          change(`${pre}현금`, +a.cash || 0, +next.accounts.find((x) => x.name === n).cash || 0, won);
          for (const x of next.holdings.filter((y) => y.account === n && !(y.qty < 0))) change(pre + (x.name || x.code), +data.holdings.find((y) => y.account === n && !(y.qty < 0) && L.same(y, x))?.qty || 0, x.qty, (v) => cnt(v) + unitOf(x));
        }
        if (h.paid > 0 && h.paidAt) {
          change(`${pre}원금`, Assets.principal(h.paid, h.paidAt, Assets.returned(data.trades), n), Assets.principal(h.paid, h.paidAt, Assets.returned(trades), n), won);
          if (['입금', '출금'].includes(t.type) && t.account === n && t.date <= h.paidAt) parts.push(`원금은 ${dot(h.paidAt)}까지의 입출금이 이미 들어 있는 금액이라 그대로입니다`);
        }
      }
      out.classList.remove('bad');
      out.innerHTML = parts.length ? `저장하면 ${parts.join(', ')}` : '저장해도 수량, 현금, 원금은 그대로입니다.';
    } catch (e) { out.classList.add('bad'); out.textContent = e.message; }
  }
  function editDollar(id, t, paid) {
    const near = ledger().find((x) => dollarsOf(x) !== null)?.price || data.holdings.find((h) => coin(h) === '달러')?.manual || '';
    open(`<form data-form="trade" data-id="${esc(id)}"><h2>달러 배당금 적기</h2><input type="hidden" name="type" value="배당">
      <div class="grid"><label>날짜<input name="date" type="date" required value="${esc(t.date)}"></label><label>계좌<select name="account">${[...new Set([...data.accounts.map((a) => a.name), t.account].filter(Boolean))].map((x) => `<option ${x === t.account ? 'selected' : ''}>${esc(x)}</option>`).join('')}</select></label>
      <label class="full">종목명<input name="name" required autocomplete="off" value="${esc(t.name)}"></label><label>받은 달러 (세금 뺀 값)<input name="usd" inputmode="decimal" required value="${paid === null ? '' : +paid.toFixed(2)}"></label><label>그날 환율(원)<input name="price" inputmode="decimal" required value="${paid === null ? near : t.price}"></label>
      <label class="full">메모<textarea name="memo" maxlength="300">${esc(t.memo)}</textarea></label></div>${foot('저장', id ? '<button type="button" class="bad text" data-do="dropTrade">지우기</button>' : '')}</form>`);
  }
  // 창에 적힌 것을 거래 한 건으로 읽는다. 지금 구분에서 보이지 않는 칸은 버린다
  function readTrade(form, old) {
    const f = new FormData(form), type = f.get('type'), stock = STOCK.includes(type), usd = f.has('usd'), plain = ['입금', '출금', '이자'].includes(type), n = (k, on = true) => (on ? read(f, k) || 0 : 0);
    const t = { id: old?.id || crypto.randomUUID(), date: f.get('date'), account: f.get('account') || '', type, code: plain ? '' : I.code(f.get('code')), name: plain ? (old && old.type === type ? old.name : '') : f.get('name').trim(), qty: n('qty', stock || type === '기타'), price: n('price', stock || usd || type === '기타'), amount: n('amount'), fee: n('fee', ['매수', '매도', '기타'].includes(type)), tax: n('tax', type !== '입금' && type !== '출금'), memo: f.get('memo').trim(), source: old?.source || '직접' };
    if (usd) {
      if (!(t.price > 500 && t.price < 5000)) throw new Error('환율은 1달러가 몇 원인지 적어 주세요. 예: 1,450');
      t.amount = Math.round((read(f, 'usd') || 0) * t.price * 100) / 100;
    }
    if (!t.date) throw new Error('날짜를 적어 주세요.');
    if (!t.account) throw new Error('먼저 계좌를 만들어 주세요.');
    if (stock && (!(t.name || t.code) || !(t.qty > 0))) throw new Error('종목과 수량을 적어 주세요.');
    if (stock && !(t.price > 0) && t.amount > 0) t.price = +(t.amount / t.qty).toFixed(4);
    if ((type === '매수' || type === '매도') && !(t.price > 0)) throw new Error('단가나 금액을 적어 주세요.');
    if (stock && (!t.amount || (old && old.amount === t.amount && (old.qty !== t.qty || old.price !== t.price)))) t.amount = t.qty * t.price;
    // 단가는 지금 시세로 채워지므로, 금액을 적었으면 금액을 따른다
    else if (stock && !(old && old.amount === t.amount) && Math.abs(t.amount - t.qty * t.price) > 1) t.price = +(t.amount / t.qty).toFixed(4);
    if (!stock && !t.amount) throw new Error('금액을 적어 주세요.');
    return t;
  }
  async function saveTrade(form) {
    const old = data.trades.find((t) => t.id === form.dataset.id), t = old?.source === '자동' ? { ...old, memo: form.elements.memo.value.trim() } : readTrade(form, old);
    await save({ trades: old ? data.trades.map((x) => (x === old ? t : x)) : [...data.trades, t], ...(form.elements.reflect?.checked && old?.source !== '자동' ? L.settle(data.accounts, data.holdings, old ? [old] : [], [t]) : {}) });
  }

  /* ---------- 거래내역 넣기 ---------- */
  function importStart() {
    if (!data.accounts.length) { editAccount(''); $('.msg', dialog).textContent = '거래를 넣을 계좌를 먼저 만들어 주세요.'; return; }
    open(`<form data-form="importRead"><h2>거래내역 넣기</h2><label>어느 계좌의 거래인가요? (파일에 계좌 칸이 있으면 그것을 따릅니다)<select name="account"><option value="">파일을 보고 알아서 찾기</option>${data.accounts.map((a) => `<option>${esc(a.name)}</option>`).join('')}</select></label>
      <div class="row"></div><label>증권사에서 받은 파일 (엑셀, CSV, 여러 계좌를 한꺼번에 골라도 됩니다)<input type="file" name="file" multiple accept=".xlsx,.xls,.csv,.txt"></label>
      <div class="row"></div><label>또는 표를 복사해 붙여넣기<textarea name="text" placeholder="거래일자, 구분, 종목명 같은 머리글 줄까지 함께 붙여넣어 주세요"></textarea></label>
      <p class="small">파일은 이 기기 안에서만 읽습니다. 계좌번호와 입출금 상대 이름은 저장하지 않습니다.</p>${foot('읽기')}</form>`);
  }
  const script = (src) => new Promise((ok, no) => { const s = document.createElement('script'); s.src = src; s.onload = ok; s.onerror = () => no(new Error('엑셀을 읽는 도구를 받지 못했습니다. 인터넷 연결을 확인해 주세요.')); document.head.append(s); });
  async function importRead(form) {
    const f = new FormData(form), files = f.getAll('file').filter((x) => x.size), text = f.get('text');
    const list = [], name = f.get('account');
    if (files.length) {
      if (files.some((x) => x.size > 20e6)) throw new Error('파일이 너무 큽니다. 기간을 나누어 받아 주세요.');
      if (!window.XLSX) await script('vendor/xlsx.full.min.js');
      for (const x of files) {
        // 내려받은 날까지의 거래가 모두 들어 있다고 본다
        try { list.push({ ...I.fromFile(window.XLSX, new Uint8Array(await x.arrayBuffer()), x.name), file: x.name, seen: new Date(Math.min(x.lastModified, Date.now()) + 9 * 3600e3).toISOString().slice(0, 10) }); }
        catch (e) { throw new Error(`${x.name}: ${/password|encrypt/i.test(e.message) ? '암호가 걸린 파일입니다. 엑셀에서 암호를 풀고 저장한 뒤 넣어 주세요.' : '이 파일을 읽지 못했습니다. 엑셀에서 열어 .xlsx로 다시 저장한 뒤 넣어 주세요.'}`); }
      }
    } else if (text.trim()) { const table = I.fromText(text); list.push({ table, found: I.detect(table), file: '', seen: today() }); }
    else throw new Error('파일을 고르거나 표를 붙여넣어 주세요.');
    const bad = list.find((x) => !x.found);
    if (bad) throw new Error(`${bad.file ? `${bad.file}: ` : ''}거래일자, 거래구분, 종목명 같은 머리글을 찾지 못했습니다. 주식 거래내역 파일이 맞는지 확인해 주세요.`);
    const names = list.some((x) => I.isMirae(x.found)) ? await loadNames() : undefined, groups = new Map();
    for (const [i, x] of list.entries()) {
      if (I.isMirae(x.found)) x.names = names;
      const many = I.accountsIn(x.table, x.found).length > 1;
      x.account = name || (many ? '' : Sources.guess(I.parse(x.table, x.found, '?', x.names).trades, data.accounts, data.trades));
      const k = x.account || `#${i}`;              // 어느 계좌인지 모르는 파일은 따로 하나씩 묻는다
      groups.set(k, [...(groups.get(k) || []), x]);
    }
    const ready = [...groups.values()].map((l) => {
      const got = l.length > 1 ? I.join(l) : l[0];
      if (!got) throw new Error(`${l[0].account} 파일마다 칸이 달라 한 번에 넣을 수 없습니다. 하나씩 넣어 주세요.`);
      const from = I.accountsIn(got.table, got.found);
      // 계좌 칸이 있고 계좌가 여럿이면 하나씩 짝을 지어 한 번에 넣는다
      return { ...got, names: l[0].names, file: l.map((x) => x.file).filter(Boolean).join(', '), seen: l.map((x) => x.seen).sort().at(-1), account: l[0].account, auto: !name, pairs: from.length > 1 ? new Map(from.map((x) => [x, data.accounts.find((a) => a.name.replace(/\s/g, '') === x.replace(/\s/g, ''))?.name || ''])) : null };
    });
    pending = ready.shift(); pending.queue = ready;
    importPreview();
  }
  function importPreview() {
    const { table, found, account: name, pairs, names } = pending, r = I.parse(table, found, pairs ? (x) => pairs.get(x) || '' : name, names), froms = new Map(data.accounts.map((a) => [a.name, a.autoFrom]));
    const usable = r.trades.filter((t) => !froms.get(t.account) || t.date < froms.get(t.account));
    // 직접 적은 거래 가운데 파일에도 있는 것(이레 안의 같은 종목 매매, 같은 금액의 입출금)만 겹친 것으로 보고 바꿔 넣는다. 증권사 파일의 날짜는 결제일일 수 있다
    const close = (x, y) => Math.abs(new Date(x) - new Date(y)) <= 7 * 864e5, twin = (t) => usable.some((x) => x.account === t.account && x.type === t.type && close(x.date, t.date) && (t.qty ? (t.code ? x.code === t.code : x.name === t.name) : Math.round(L.gross(x)) === Math.round(L.gross(t))));
    const own = L.onlyNew(usable, data.trades).filter((t) => t.source === '직접' && twin(t)), swap = own.length > 0 && pending.swap !== false;
    const rest = swap ? data.trades.filter((t) => !own.includes(t)) : data.trades, fresh = L.onlyNew(rest, usable), s = r.skipped, days = fresh.map((t) => t.date).sort();
    // 계좌마다 수량, 현금, 원금도 맞출 수 있는지 본다
    const fits = [...new Set(r.trades.map((t) => t.account))].filter((n) => !data.accounts.find((a) => a.name === n)?.autoAt).map((n) => {
      const list = r.trades.filter((t) => t.account === n), old = rest.filter((t) => t.account === n), whole = L.closing(list, r.balances[n]), full = whole || L.closing([...old, ...fresh.filter((t) => t.account === n)], r.balances[n]), a = data.accounts.find((x) => x.name === n), mine = data.holdings.filter((h) => h.account === n);
      const paid = full ? full.paid : list.reduce((v, t) => v + (t.type === '입금' ? L.gross(t) : t.type === '출금' ? -L.gross(t) : 0), 0), last = list.map((t) => t.date).sort().at(-1), had = habit(a).paid;
      // 달마다 이어 넣는 파일(처음부터 다시 받은 파일도): 지금까지의 거래가 앱의 수량과 현금에 꼭 맞으면, 새 거래만큼 바꿔도 안전하다
      const was = full ? L.closing(old, +a.cash || 0) : null, held = mine.filter((h) => h.qty > 0), grows = !!was && was.positions.length === held.length && was.positions.every((x) => held.some((h) => L.same(h, x) && Math.abs(h.qty - x.qty) < 1e-6));
      const now = full ? [...full.positions.map((x) => [x.name, mine.find((h) => L.same(h, x))?.qty || 0, x.qty, cnt]), ...mine.filter((h) => h.qty > 0 && !full.positions.some((x) => L.same(h, x))).map((h) => [h.name || h.code, h.qty, 0, cnt]), ['현금', +a.cash || 0, full.cash, won]].filter((x) => Math.abs(x[1] - x[2]) > 1e-6) : [];
      return { n, full, paid, last, had, now, shares: r.targets[n] || {}, risky: !grows && now.length > 0 && mine.some((h) => h.qty > 0), next: grows && had === was.paid };
    }).filter((x) => x.full || x.paid > 0);
    Object.assign(pending, { fresh, rest, fits, used: [...new Set(r.trades.map((t) => t.account))].filter((n) => !data.accounts.find((a) => a.name === n)?.autoAt) });
    const lost = !pairs && !name, queue = pending.queue || [];
    // 같은 거래가 통째로 다른 계좌에 있으면 파일이나 계좌를 잘못 고른 것이다
    const twins = [...new Set(r.trades.map((t) => t.account))].flatMap((n) => { const list = r.trades.filter((t) => t.account === n); return list.length < 5 ? [] : data.accounts.filter((a) => a.name !== n && !L.onlyNew(data.trades.filter((t) => t.account === a.name).map((t) => ({ ...t, account: n })), list).length).map((a) => a.name); });
    const tick = (name, n, on, text) => `<label class="check"><input type="checkbox" name="${name}" value="${esc(n)}" ${on ? 'checked' : ''}>${text}</label>`;
    const extra = `${own.length ? `<label class="check"><input type="checkbox" data-swap ${swap ? 'checked' : ''}>직접 적은 거래 가운데 파일에도 있는 ${own.length}건을 파일의 거래로 바꾸기</label><details><summary>바꿀 거래 보기</summary><p class="small">${own.map((t) => `${dot(t.date)} ${esc(t.type)} ${esc(t.name || t.code)} ${t.qty ? cnt(t.qty) + '주' : won(L.gross(t))}`).join('<br>')}</p></details>` : ''}${fits.map((x) => `<h3>${esc(x.n)}</h3>${x.full ? `${tick('fit', x.n, !x.risky, `수량, 평균 단가, 현금을 파일(${dot(x.last)}까지)에 맞추기`)}${x.now.length ? `${x.risky ? '<p class="small">앱에 적은 것과 다릅니다. 파일이 맞을 때만 표시해 주세요.</p>' : ''}<table><tr><th>앱과 다른 것</th><th class="n">지금 앱</th><th class="n">파일</th></tr>${x.now.map(([n, a, b, f]) => `<tr><td>${esc(n)}</td><td class="n">${f(a)}</td><td class="n">${f(b)}</td></tr>`).join('')}</table>` : '<p class="small">지금 앱의 수량과 현금이 파일과 같습니다.</p>'}` : ''}
      ${tick('principal', x.n, x.full && (!x.had || x.had === x.paid || x.next), `원금을 ${won(x.paid)}으로 적기${x.had && x.had !== x.paid ? ` (지금 앱은 ${won(x.had)})` : ''}`)}${x.full ? '' : '<p class="small">파일에 있는 입금의 합계입니다. 처음부터의 입금이 모두 들어 있을 때만 표시해 주세요.</p>'}`).join('')}`;
    const lines = [[r.trades.length - usable.length, '건은 iMac이 자동으로 읽는 기간이라 뺐습니다'], [s.other, '건은 넣을 계좌를 고르지 않아 뺐습니다'], [usable.length - fresh.length, '건은 이미 있어 뺐습니다'], [s.cancelled, '건은 취소나 정정이라 뺐습니다'], [s.foreign, '건은 원화가 아니라 뺐습니다'], [s.empty, '건은 수량이나 금액이 없어 뺐습니다'], [fresh.filter((t) => t.type === '기타').length, '건은 종류를 몰라 "기타"로 넣습니다'], [fresh.filter((t) => ['매수', '매도'].includes(t.type) && !(t.price > 0)).length, '건은 단가가 비어 있습니다']].filter((l) => l[0]);
    open(`<form data-form="importSave">${pending.file && (pending.auto || queue.length) ? `<p class="small">${esc(pending.file)}${queue.length ? `, 남은 계좌 ${queue.length}개` : ''}</p>` : ''}<h2>${lost ? '어느 계좌의 파일인지 골라 주세요' : fresh.length ? `새 거래 ${fresh.length}건을 찾았습니다` : '새로 넣을 거래가 없습니다'}</h2>${fresh.length ? `<p>${days[0].replace(/-/g, '.')} ~ ${days.at(-1).replace(/-/g, '.')}</p>` : ''}${pairs ? '' : `<label>넣을 계좌<select data-into><option value="">고르지 않음</option>${data.accounts.map((a) => `<option ${a.name === name ? 'selected' : ''}>${esc(a.name)}</option>`).join('')}</select></label>`}${pairs ? `<div class="grid">${[...pairs].map(([x, to]) => `<label>파일의 "${esc(x)}"<select data-pair="${esc(x)}"><option value="">넣지 않기</option>${data.accounts.map((a) => `<option ${a.name === to ? 'selected' : ''}>${esc(a.name)}</option>`).join('')}</select></label>`).join('')}</div>` : ''}${twins.length ? `<p class="bad">이 파일의 거래가 모두 "${esc(twins[0])}" 계좌에 이미 있습니다. 파일이나 계좌를 잘못 고르지 않았는지 확인해 주세요.</p>` : ''}${r.cut && !fits.some((x) => x.full) ? '<p class="bad">파일이 중간에서 끊긴 것 같습니다. 조회 화면에서 거래를 끝까지 펼친 뒤 다시 저장해 주세요.</p>' : ''}${lines.length ? `<p class="small">${lines.map((l) => l[0] + l[1] + '.').join('<br>')}</p>` : ''}
      <div class="wide"><table><tr><th>날짜</th><th>구분</th><th>종목</th><th class="n">수량</th><th class="n">단가</th><th class="n">비용</th></tr>${fresh.slice(-8).reverse().map((t) => `<tr><td class="num">${t.date.slice(2).replace(/-/g, '.')}</td><td>${t.type}</td><td>${esc(t.name || t.code)}</td><td class="n">${t.qty ? cnt(t.qty) : ''}</td><td class="n">${t.qty ? cnt(Math.round(t.price)) : won(t.amount)}</td><td class="n">${cnt(Math.round(t.fee + t.tax))}</td></tr>`).join('')}</table></div>
      ${extra}<details><summary>칸이 잘못 읽혔으면 고치기</summary><div class="grid">${Object.keys(I.LABELS).map((k) => `<label>${I.LABELS[k]}<select data-map="${k}"><option value="">없음</option>${found.header.map((h, i) => (h ? `<option value="${i}" ${found.map[k]?.[0] === i ? 'selected' : ''}>${esc(h)}</option>` : '')).join('')}</select></label>`).join('')}</div></details>
      ${fresh.length || pending.used.length ? foot(fresh.length ? `${fresh.length}건 넣기` : fits.some((x) => x.now.length) ? '파일에 맞추기' : '확인한 날짜만 적기', queue.length ? '<button type="button" data-do="nextFile">이 파일 건너뛰기</button>' : '') : `<div class="row"><button type="button" data-do="${queue.length ? 'nextFile' : 'close'}">${queue.length ? '다음 파일 보기' : '닫기'}</button></div>`}</form>`);
  }

  function more() {
    open(`<h2>더보기</h2><div class="more">${$$('#side a').filter((a) => !MAIN.includes(a.dataset.page)).map((a) => a.outerHTML).join('')}</div><div class="row"><button data-do="close">닫기</button></div>`);
  }

  /* ---------- 누르기 ---------- */
  const confirmed = (el, text) => { if (el.dataset.sure) return true; el.dataset.sure = '1'; el.textContent = text; return false; };
  const actions = {
    close: () => dialog.close(), import: importStart, addRow: () => { $('#rows').insertAdjacentHTML('beforeend', row()); $('#rows [data-row]:last-child [name=code]').focus(); loadNames(); },
    sample: () => { sample = true; data = structuredClone(window.SAMPLE); saved = data.savings; location.hash = 'dash'; render(); },
    disconnect: () => { store(CONF, null); store(DATA, null); conf = data = null; sample = false; view.account = view.who = ''; saved = home ? load(SAVED) : null; if (dialog.open) dialog.close(); notice(''); render(); },
    editAccount: (el) => editAccount(el.dataset.name, el.dataset.kind), editTrade: (el) => editTrade(el.dataset.id, el.dataset.kind, el.dataset.name), editPaid: (el) => editPaid(el.dataset.name), editOrders: (el) => editOrders(el.dataset.name), tradeMore: (el) => { const form = el.closest('form'); form.dataset.more = '1'; form.requestSubmit(); if (!form.checkValidity()) delete form.dataset.more; },
    editOwners, iAm: (el) => { pending.done(el.dataset.name); pending = null; dialog.close(); }, dropHome: (el) => { if (!confirmed(el, '한 번 더 누르면 끊습니다')) return; home = saved = null; homeBad = ''; store(HOME, null); store(SAVED, null); render(); },
    botAsk: (el) => botAsk(el.dataset.act),
    closeCalc: (el) => { delete view.calc[el.dataset.name]; render(); },
    dropRow: (el) => el.closest('[data-row]').remove(),
    pasteRows: () => { const got = I.targets($('[name=paste]', dialog).value), msg = $('.msg', dialog);
      for (const x of got) {
        const el = $$('#rows [data-row]').find((r) => I.code($('[name=code]', r).value) === x.code);
        if (el) $('[name=target]', el).value = x.target;
        else $('#rows').insertAdjacentHTML('beforeend', row({ ...x, qty: 0 }));
      }
      msg.textContent = got.length ? `${got.length}개를 채웠습니다. 수량과 평균 단가를 적고 저장하세요.` : '코드, 종목명, 비중(%) 순서로 적힌 글을 찾지 못했습니다.'; },
    // IRP와 퇴직연금은 위험자산이 70%까지라 주식형 셋을 70%로 줄인다
    four: () => { const have = new Set($$('#rows [name=code]').map((i) => i.value)), irp = LIMITED.includes($('form', dialog).dataset.kind);
      for (const [code, name, share] of [['102110', 'TIGER 200', 23.3], ['426020', 'TIME 미국S&P500액티브', 23.3], ['379810', 'KODEX 미국나스닥100', 23.4], ['488770', 'KODEX 머니마켓액티브', 30]]) {
        if (!have.has(code)) $('#rows').insertAdjacentHTML('beforeend', row({ code, name, qty: 0 }));
        $$('#rows [data-row]').find((r) => $('[name=code]', r).value === code).querySelector('[name=target]').value = irp ? share : 25;
      } },
    fromTrades: () => { const name = $('form', dialog).dataset.name, p = L.build(data.trades, data.holdings).positions.filter((x) => x.account === name), old = data.holdings.filter((h) => h.account === name);
      $('#rows').innerHTML = p.map((x) => { const o = old.find((h) => (x.code ? h.code === x.code : h.name === x.name)); return row({ ...o, code: x.code, name: x.name, qty: +x.qty.toFixed(6), avg: x.unsure ? '' : Math.round(x.cost / x.qty) }); }).join('') + old.filter((h) => h.target > 0 && !p.some((x) => x.code === h.code)).map((h) => row({ ...h, qty: 0, avg: 0 })).join('');
      $('.msg', dialog).textContent = '거래 기록으로 채웠습니다. 증권 앱의 수량과 같은지 확인한 뒤 저장하세요.'; },
    dropAccount: (el) => confirmed(el, '한 번 더 누르면 계좌와 보유 종목을 지웁니다') && run(el, async () => { const n = $('form', dialog).dataset.name, holdings = data.holdings.filter((h) => h.account !== n), accounts = data.accounts.filter((a) => a.name !== n);
      if ((data.holdings.length > 1 && !holdings.length) || (data.accounts.length > 1 && !accounts.length)) throw new Error('마지막 계좌는 구글 시트에서 직접 지워 주세요.');
      await save({ accounts, holdings }); }),
    // 파일을 잘못 넣었을 때 계좌는 두고 처음으로 되돌린다. 목표 비중은 남긴다
    dropTrades: (el) => confirmed(el, '한 번 더 누르면 이 계좌의 거래, 수량, 현금, 원금을 모두 비웁니다') && run(el, async () => { const n = $('form', dialog).dataset.name, trades = data.trades.filter((t) => t.account !== n);
      if (!trades.length) throw new Error('다른 계좌에 거래가 하나도 없으면 모두 지울 수 없습니다. 맞는 파일을 먼저 다른 계좌에 넣어 주세요.');
      const holdings = data.holdings.filter((h) => h.account !== n || h.target > 0).map((h) => (h.account === n ? { ...h, qty: 0, avg: 0 } : h));
      await save({ trades, accounts: data.accounts.map((a) => (a.name === n ? { ...a, cash: 0, kind: habitText({ ...habit(a), paid: 0, paidAt: '', seen: '' }) } : a)), ...(holdings.length || !data.holdings.length ? { holdings } : {}) }); }),
    tidyTwice: (el) => confirmed(el, '한 번 더 누르면 뺍니다') && run(el.closest('section'), async () => { const gone = new Set(doubled().map(([t]) => t.account)); await save({ trades: Sources.tidy(data.accounts.filter((a) => gone.has(a.name)), data.trades) }); }),
    nextFile: () => { const queue = pending.queue; pending = queue.shift(); pending.queue = queue; importPreview(); },
    dropTrade: (el) => confirmed(el, '한 번 더 누르면 지웁니다') && run(el, () => { const form = $('form', dialog), t = data.trades.find((x) => x.id === form.dataset.id); return save({ trades: data.trades.filter((x) => x !== t), ...(form.elements.reflect?.checked ? L.settle(data.accounts, data.holdings, [t], []) : {}) }); }),
    // span은 숫자, 나머지는 글자로 둔다
    set: (el) => { const { k, v } = el.dataset; if (v === 'set' && view.span !== 'set') { view.from = view.from || spanStart() || new Date(Date.parse(today()) - 365 * 864e5).toISOString().slice(0, 10); view.to = view.to || today(); } view[k] = k === 'span' && v !== 'set' ? +v : v; if (k === 'who') { view.account = ''; view.month = ''; } view.limit = 60; render(); $(`[data-do="set"][data-k="${k}"][data-v="${v}"]`)?.focus({ preventScroll: true }); },
    month: (el) => { view.month = view.month === el.dataset.k ? '' : el.dataset.k; render(); if (view.month) $('#detail')?.scrollIntoView({ block: 'center' }); }, more: () => { view.limit += 100; render(); }, foldDivs: (el) => { view.divs[el.dataset.k] = !view.divs[el.dataset.k]; render(); },
    pickAccount: (el) => { view.account = el.dataset.name; view.month = ''; view.limit = 60; render(); scrollTo(0, 0); }, menu: more, excel,
    copy: async (el) => { try { await navigator.clipboard.writeText(el.dataset.text); el.textContent = '복사했습니다'; } catch { el.textContent = '복사가 막혀 있습니다'; } },
  };
  // 저장하는 동안 단추를 막고, 끝나면 창을 닫고, 실패하면 이유를 보여 준다
  async function run(el, job, keep) {
    const form = el.closest('form') || el, buttons = $$('button', form), msg = $('.msg', form);
    if (msg) { msg.classList.remove('bad'); msg.textContent = keep ? '읽는 중입니다.' : '저장하는 중입니다.'; }
    buttons.forEach((b) => { b.disabled = true; });
    try { await job(); if (!keep) { if (dialog.open) dialog.close(); render(); } }
    catch (e) { if (msg) { msg.classList.add('bad'); msg.textContent = e.message; } }
    buttons.forEach((b) => { b.disabled = false; });
  }
  const forms = {
    home: (form) => run(form, () => connectHome(form), true),
    owners: (form) => run(form, () => { const f = new FormData(form); return save({ accounts: data.accounts.map((a, i) => ({ ...a, kind: habitText({ ...habit(a), owner: f.get('o' + i) }) })) }); }),
    connect: (form) => run(form, async () => {
      const c = { url: form.url.value.trim(), key: form.key.value.trim() };
      if (!/^https:\/\/script\.google\.com\/[\w./-]+\/exec$/.test(c.url)) throw new Error('https://script.google.com/ 으로 시작하고 /exec로 끝나는 주소를 넣어 주세요.');
      const d = await api({ action: 'get' }, c);
      conf = c; store(CONF, c); accept(d);
    }),
    bot: (form) => run(form, async () => {
      if (sample) { const s = data.bot.status, stop = form.dataset.act === 'stop'; Object.assign(s, { state: stop ? 'stop' : 'on', canStart: stop, reason: '앱에서 멈춤' }); return; }
      takeBot(await api({ action: 'command', act: form.dataset.act })); botNext = Date.now() + 5000;
    }),
    account: (form) => run(form, () => saveAccount(form)), paid: (form) => run(form, () => savePaid(form)), trade: async (form) => { let ok; await run(form, async () => { await saveTrade(form); ok = true; }); if (ok && form.dataset.more) { editTrade('', form.type.value, form.account.value, form.date.value); $('.msg', dialog).classList.remove('bad'); $('.msg', dialog).textContent = '저장했습니다. 이어서 적어 주세요.'; } delete form.dataset.more; }, moves: (form) => run(form, () => saveMoves(form)), calc: (form) => run(form, () => calculate(form), true), importRead: (form) => run(form, () => importRead(form), true),
    importSave: async (form) => { const queue = pending.queue || []; let ok; await run(form, async () => {
      const f = new FormData(form), fit = new Set(f.getAll('fit')), principal = new Set(f.getAll('principal')), of = new Map(pending.fits.map((x) => [x.n, x])), tables = { trades: [...pending.rest, ...pending.fresh.map((t) => ({ source: '파일', ...t, id: crypto.randomUUID() }))] };
      if (!pending.fresh.length && tables.trades.length === data.trades.length) delete tables.trades;
      const used = new Set(pending.used), seen = (a) => (pending.seen > habit(a).seen ? pending.seen : habit(a).seen);
      if (used.size) tables.accounts = data.accounts.map((a) => (used.has(a.name) ? { ...a, ...(fit.has(a.name) ? { cash: of.get(a.name).full.cash } : {}), kind: habitText({ ...habit(a), seen: seen(a), ...(principal.has(a.name) ? { paid: of.get(a.name).paid, paidAt: of.get(a.name).last } : {}) }) } : a));
      if (fit.size) tables.holdings = [...data.holdings.filter((h) => !fit.has(h.account)), ...[...fit].flatMap((n) => {
        const { full, shares } = of.get(n), mine = data.holdings.filter((h) => h.account === n);
        return [...mine.filter((h) => h.target > 0 && !full.positions.some((x) => L.same(h, x))).map((h) => ({ ...h, qty: 0, avg: 0 })),
          ...full.positions.map((x) => { const old = mine.find((h) => L.same(h, x)), quote = x.code && data.holdings.find((h) => h.code === x.code); return { target: null, manual: x.code ? null : data.paper?.nav?.[x.name]?.[0] || x.last, price: quote?.price ?? null, change: quote?.change ?? null, ...old, ...(mine.some((h) => h.target > 0) ? {} : { target: shares[x.code || x.name] ?? null }), account: n, code: x.code, name: old?.name || x.name, qty: x.qty, avg: x.avg }; })];
      })];
      await save(tables); pending = null; ok = true;
    }); if (ok && queue.length) { pending = queue.shift(); pending.queue = queue; importPreview(); } },
  };
  document.addEventListener('click', (e) => { const el = e.target.closest('[data-do]'); if (el && !el.disabled) actions[el.dataset.do](el); });
  forms.span = (f) => { const d = [f.from.value, f.to.value].sort(); if (!d[0]) return; [view.from, view.to] = d; render(); };
  document.addEventListener('submit', (e) => { e.preventDefault(); forms[e.target.dataset.form]?.(e.target); });
  document.addEventListener('input', (e) => { if (e.target.name === 'code' && !e.target.readOnly) fillName(e.target); if (e.target.closest('form')?.querySelector('.fills')) fillSums(e.target.form, e.target); if (e.target.form?.elements.reflect && e.target.tagName === 'INPUT') shapeTrade(e.target.form); });
  document.addEventListener('change', (e) => {
    const t = e.target;
    if (t.form?.elements.reflect) { if (t.name === 'account') stocksOf(t.form); if (t.name === 'pick') pickStock(t.form); shapeTrade(t.form); }
    if (t.dataset.view) { view[t.dataset.view] = t.value; view.month = ''; view.limit = 60; render(); }
    if (t.dataset.type !== undefined) t.form.dataset.kind = t.value;
    if (t.dataset.swap !== undefined) { pending.swap = t.checked; importPreview(); }
    if (t.dataset.into !== undefined) { pending.account = t.value; pending.swap = undefined; importPreview(); }
    if (t.dataset.pair !== undefined) { pending.pairs.set(t.dataset.pair, t.value); importPreview(); }
    if (t.dataset.map) { if (t.value === '') delete pending.found.map[t.dataset.map]; else pending.found.map[t.dataset.map] = [+t.value]; importPreview(); $('details', dialog).open = true; }
  });
  document.addEventListener('error', (e) => { const box = e.target.closest?.('.logo'); if (box) e.target.replaceWith(box.dataset.letter); }, true);
  fetch('lib/logos.txt').then((r) => (r.ok ? r.text() : '')).catch(() => '').then((s) => { logos = Logos.parse(s); if (data && page() === 'dividends' && !dialog.open) render(); });
  $('#refresh').onclick = refresh; dialog.addEventListener('click', (e) => { if (e.target.closest('a')) dialog.close(); });
  addEventListener('hashchange', () => { view.month = ''; view.limit = 60; render(); scrollTo(0, 0); });
  let width = innerWidth; addEventListener('resize', () => { if (innerWidth !== width) { width = innerWidth; if (data) drawCharts(); } });
  document.addEventListener('visibilitychange', () => { if (!document.hidden && !dialog.open && !$$('#app input').some((i) => i.value !== i.defaultValue)) refresh(); });
  if ('serviceWorker' in navigator) navigator.serviceWorker.register('sw.js').catch(() => {});
  view.year = today().slice(0, 4);
  render(); refresh();
})();
