(() => {
  'use strict';
  const L = window.Ledger, I = window.Importer, $ = (s, el = document) => el.querySelector(s), $$ = (s, el = document) => [...el.querySelectorAll(s)];
  const CONF = 'stock-note-conf', DATA = 'stock-note-data';
  const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => '&#' + c.charCodeAt(0) + ';');
  const won = (n) => Math.round(n).toLocaleString('ko-KR') + '원', cnt = (n) => (+n || 0).toLocaleString('ko-KR', { maximumFractionDigits: 4 });
  const sign = (n) => (Math.round(n) > 0 ? '+' : '') + won(n), pct = (x, d = 1) => (x > 0 ? '+' : '') + (x * 100).toFixed(d) + '%';
  const tone = (n) => (Math.round(n * 1e4) > 0 ? 'up' : Math.round(n * 1e4) < 0 ? 'down' : '');
  const today = () => new Date(Date.now() + 9 * 3600e3).toISOString().slice(0, 10);
  const load = (k) => { try { return JSON.parse(localStorage.getItem(k)); } catch { return null; } };
  const store = (k, v) => { try { v === null ? localStorage.removeItem(k) : localStorage.setItem(k, JSON.stringify(v)); } catch { /* 저장 공간이 없으면 화면만 보여 준다 */ } };
  let conf = load(CONF), data = conf ? load(DATA) : null, sample = false, busy = false, pending = null;
  const view = { calc: {}, year: '', account: '', month: '', q: '', limit: 60 };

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
  function accept(d) { data = d; botAt = Date.now(); d.botAt = botAt; if (!sample) store(DATA, d); }
  async function refresh() {
    if (!conf || sample || busy) return;
    busy = true; $('#refresh').classList.add('busy');
    try { accept(await api({ action: 'get' })); notice(''); }
    catch (e) { notice(e.message + (data ? ' 마지막으로 받은 내용을 보여 드립니다.' : '')); }
    busy = false; $('#refresh').classList.remove('busy');
    render();
  }
  // tables: 바뀐 표 전체. 실패하면 화면의 자료는 그대로 둔다.
  async function save(tables) {
    if (sample) { Object.assign(data, tables); return; }
    try { accept(await api({ action: 'put', tables, revs: data.revs })); }
    catch (e) { if (e.code === 'changed') accept(await api({ action: 'get' })); throw e; }
  }
  const notice = (t) => { $('#notice').textContent = t; };

  /* ---------- 공통 계산 ---------- */
  function account(a) {
    const held = data.holdings.filter((h) => h.account === a.name).map(L.valueOf);
    const live = held.filter((h) => h.qty > 0), known = live.filter((h) => h.value !== null), cash = +a.cash || 0;
    const sum = (k, l = known) => l.reduce((s, h) => s + (h[k] || 0), 0);
    const debt = -sum('value', held.filter((h) => h.qty < 0));      // iMac이 빌린 돈을 수량 -1인 줄로 보낸다
    return { a, held, live, cash, debt, missing: live.length - known.length, total: cash + sum('value') - debt, today: sum('today'), gain: sum('gain'), cost: sum('cost', known.filter((h) => h.gain !== null)) };
  }
  // iMac이 보낸 외화 현금 줄이면 그 단위(달러, 엔)
  const coin = (h) => (h.code ? '' : /^(\S+) 예수금$/.exec(h.name)?.[1] || '');
  function plan(a) {
    const x = account(a), band = (a.band ?? 5) / 100, items = itemsOf(a, x);
    return { x, band, r: Rebalance.plan({ cash: x.cash, band, items }) };
  }
  const itemsOf = (a, x) => { const safe = habit(a).safe; return x.held.filter((h) => h.qty > 0 || h.target > 0).map((h) => ({ name: h.name || h.code, code: h.code, price: h.use || 0, qty: +h.qty || 0, target: (+h.target || 0) / 100, safe: safe.includes(h.code || h.name) })); };

  /* ---------- 넣은 돈으로 살 것 ---------- */
  // 시트의 "종류" 칸에 사람이 읽을 수 있게 적는다. 예: IRP, 매달 300000원, 안전 488770|정기예금
  const KINDS = ['일반', '연금저축', 'IRP', 'ISA'], SAFE = /머니마켓|CD금리|KOFR|채권|국고채|국채|통안|단기채|예금|TDF/i;
  function habit(a) {
    const k = a.kind || '', m = /매달 (?:\d+일 )?(\d+)원/.exec(k), type = k.split(',')[0].trim();
    return { type: KINDS.includes(type) ? type : '일반', amount: m ? +m[1] : 0, safe: (/안전 (.*)$/.exec(k)?.[1] || '').split('|').filter(Boolean) };
  }
  const habitText = (h) => [h.type, h.amount ? `매달 ${h.amount}원` : '', h.type === 'IRP' && h.safe.length ? `안전 ${h.safe.join('|')}` : ''].filter(Boolean).join(', ');
  // 계산하기를 누른 계좌만 결과를 보여 준다. 금액 칸에는 마지막으로 적은 입금액을 미리 채운다
  function buying(a) {
    const c = view.calc[a.name]; if (!c) return null;
    const x = account(a);
    return { ...c, cash: x.cash, r: Rebalance.buy({ cash: x.cash + c.amount, riskLimit: habit(a).type === 'IRP' ? 0.7 : 1, items: itemsOf(a, x) }) };
  }
  const lastDeposit = (a) => data.trades.filter((t) => t.account === a.name && t.type === '입금' && t.source === '직접').reduce((m, t) => (!m || t.date >= m.date ? t : m), null)?.amount || habit(a).amount || '';
  const calcForm = (a, b) => `<form data-form="calc" data-name="${esc(a.name)}"><h3>넣은 돈으로 살 것</h3><div class="calc"><label>넣을 금액(원)<input name="amount" inputmode="numeric" value="${b ? b.amount : lastDeposit(a)}"></label><button class="main">${b ? '다시 계산하기' : '계산하기'}</button></div><p class="msg bad" role="status"></p></form>`;
  function buyBox(a, b, band) {
    const r = b.r, o = r.orders, off = r.rows.some((i) => Math.abs(i.weightAfter - i.target) > band + 1e-9);
    return `<div class="orders"><h2>${r.errors.length ? '계산하려면 확인이 필요합니다' : o.length ? `${won(b.amount)}으로 목표에 맞춰 살 수량` : '이 돈으로 살 수 있는 것이 없습니다'}</h2>
      ${r.errors.length ? `<p class="small">${esc(r.errors.join(' '))}</p>` : `${o.length ? `<ol>${o.map((i) => `<li><span class="tag b">매수</span><span>${esc(i.name)}</span><b class="num">${cnt(i.qty)}주</b><small class="num">1주 ${won(i.price)}, 약 ${won(i.amount)}</small></li>`).join('')}</ol>` : ''}
      <p class="small">${esc(b.at)} 시세로 계산했습니다. ${b.cash > 0 ? `계좌에 있던 현금 ${won(b.cash)}도 함께 씁니다. ` : ''}사고 나면 현금 약 ${won(r.cashAfter)}이 남습니다.${r.capped ? ' 위험자산이 계좌의 70%를 넘지 않게 줄였습니다.' : ''}${off ? ' 사고 나서도 허용 폭을 벗어난 종목이 있습니다. 산 것을 적고 나면 파는 주문까지 계산해 드립니다.' : ''}</p>`}
      <div class="row">${a.autoAt || !o.length ? '' : `<button data-do="editMoves" data-name="${esc(a.name)}" data-fill="buy">산 대로 적기</button>`}<button data-do="closeCalc" data-name="${esc(a.name)}">닫기</button></div></div>`;
  }
  // 누른 순간의 시세를 새로 받아 계산한다. 받지 못하면 마지막 시세로 계산하고 그 시각을 적는다
  async function calculate(form) {
    const amount = read(new FormData(form), 'amount') || 0, name = form.dataset.name;
    if (!amount && !(account(data.accounts.find((a) => a.name === name)).cash > 0)) throw new Error('넣을 금액을 적어 주세요.');
    await refresh();
    view.calc[name] = { amount, at: data.at.slice(5).replace('-', '/') };
    render();
  }
  const targets = (name) => data.holdings.some((h) => h.account === name && h.target > 0);

  /* ---------- 화면 ---------- */
  const pages = { home: ['계좌', home], pension: ['리밸런싱', pension], journal: ['매매 일지', journal], market: ['시장 신호등', market], paper: ['모의투자', paper] };
  function render() {
    const tab = pages[location.hash.slice(1)] ? location.hash.slice(1) : 'home';
    $('#tabs').hidden = !data;
    $('#refresh').hidden = $('#settings').hidden = !data;
    $('#title').textContent = data ? pages[tab][0] : '내 증권';
    $('#when').textContent = data ? (sample ? data.at : data.at.slice(5, 16).replace('-', '/') + ' 기준') : '';
    $$('#tabs a').forEach((x) => (x.hash === '#' + tab ? x.setAttribute('aria-current', 'page') : x.removeAttribute('aria-current')));
    $('#app').innerHTML = data ? pages[tab][1]() : welcome();
    if (tab === 'market' && data) drawMarket();
    if (tab === 'journal' && data) drawGrowth();
  }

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
  // 자동매매가 가진 ETF마다 수량과 비중. 비중은 남은 현금까지 더한 전체에서 차지하는 몫이다
  function shareTable(s) {
    if (!s.capital) return '';
    const held = new Map((s.held || []).map((h) => [h.code, h])), codes = [...new Set([...(s.bundles || []).flatMap((g) => g.codes.map(([c]) => c)), 'SGOV', ...held.keys()])], old = codes.some((c) => held.has(c) && !s.prices?.[c]);
    const rows = codes.map((c) => ({ c, qty: held.get(c)?.qty || 0, value: (held.get(c)?.qty || 0) * (s.prices?.[c] || held.get(c)?.avg || 0) })), total = rows.reduce((t, r) => t + r.value, +s.cash || 0);
    const row = (name, qty, value) => `<tr${value || qty === '' ? '' : ' class="soft"'}><td>${name}</td><td class="n">${qty}</td><td class="n">${Math.round(value).toLocaleString('en-US')}</td><td class="n">${total > 0 ? (value / total * 100).toFixed(1) : '0.0'}%</td></tr>`;
    return `<h3>가진 ETF와 비중</h3><table><tr><th>종목</th><th class="n">수량</th><th class="n">금액(달러)</th><th class="n">비중</th></tr>${rows.map((r) => row(esc(r.c) + (r.c === 'SGOV' ? ' <small>쉬는 돈</small>' : ''), `${cnt(r.qty)}주`, r.value)).join('')}${row('남은 현금', '', +s.cash || 0)}<tr><th>합계</th><td></td><td class="n"><b>${Math.round(total).toLocaleString('en-US')}</b></td><td class="n">100%</td></tr></table>
      <p class="small" style="margin-top:8px">${held.size ? (old ? '시세를 받지 못한 종목은 산 가격으로 계산했습니다. ' : '최근 시세로 계산했고 10분쯤 늦을 수 있습니다. ') : ''}${s.park === false && !held.has('SGOV') ? 'SGOV에 쉬는 돈을 넣는 기능은 꺼져 있습니다.' : ''}</p>`;
  }
  function botBox() {
    const b = data.bot; if (!b) return '';           // iMac의 연결 프로그램을 설치하기 전
    const s = b.status, age = b.age + since(), lost = age > LOST, w = b.waiting && { ...b.waiting, age: b.waiting.age + since() };
    const waiting = w && !(w.act === 'start' && w.age > 660), late = waiting && (lost || w.age > 120);
    const [tone_, title] = lost ? ['bad', 'iMac과 연락이 끊겼습니다'] : { on: ['good', '정상으로 돌고 있습니다'], warn: ['mid', '돌고 있지만 살펴볼 것이 있습니다'], stop: [s.canStart ? 'idle' : 'bad', s.canStart ? '멈춰 두었습니다' : '문제가 있어 스스로 멈췄습니다'], off: ['idle', '실제 주문이 꺼져 있습니다'] }[s.state] || ['mid', '상태를 알 수 없습니다'];
    const lines = [lost ? `마지막 소식은 ${ago(age)}입니다. iMac이 꺼졌거나 잠들었을 수 있고, 그동안은 사고파는 주문이 나가지 않을 수 있습니다.` : '', s.state === 'stop' ? (s.canStart ? '새로 사지도, 신호가 나와도 팔지도 않습니다.' : `이유: ${s.reason || '모름'}. iMac에서 확인하고 resume으로 풀어 주세요.`) : '', s.state === 'off' ? '켜는 것은 iMac에서만 할 수 있습니다.' : '', ...(s.warn || [])].filter(Boolean);
    const held = (s.held || []).map((h) => `<li><div class="item"><b>${esc(h.code)}</b><b class="num">${cnt(h.qty)}주</b><small>평균 ${usd(h.avg)}</small><span></span></div></li>`).join('');
    const mark = (o) => (o.filled ? `${cnt(o.filled)}주 × ${usd(o.price)}` : { done: '체결 안 됨', rejected: '거절됨', sent: '체결 기다리는 중', sending: '결과 모름' }[o.status] || esc(o.status));
    return `<section id="bot"><h2>미국 ETF 자동매매</h2><p class="lamp ${tone_}" role="status"><b>${title}</b></p>
      ${lines.map((t) => `<p class="small">${esc(t)}</p>`).join('')}
      ${waiting ? `<p class="small"><b>${w.act === 'stop' ? '정지' : '시작'} 요청을 보냈습니다.</b> ${late ? `iMac이 아직 답하지 않았습니다. ${w.act === 'stop' ? '주문이 계속 나갈 수 있으니 급하면 증권 앱을 확인하고 iMac에서 stop을 실행해 주세요.' : ''}` : 'iMac이 받으면 표시가 바뀝니다. 보통 1분 안에 됩니다.'}</p>` : s.done?.result && (s.state !== 'stop' || s.canStart) ? `<p class="small">마지막 요청(${esc((s.done.at || '').slice(5).replace('-', '/'))}): ${esc(s.done.result)}</p>` : ''}
      <div class="row">${s.state === 'on' || s.state === 'warn' ? `<button class="bad" data-do="botAsk" data-act="stop" ${waiting && w.act === 'stop' ? 'disabled' : ''}>정지</button>` : ''}${s.state === 'stop' && s.canStart ? `<button class="main" data-do="botAsk" data-act="start" ${lost || waiting && w.act === 'start' ? 'disabled' : ''}>시작</button>` : ''}</div>
      ${s.capital ? `<dl class="stats"><div><dt>맡긴 돈</dt><dd class="num">${usd(s.capital)}</dd></div><div><dt>안 쓰고 남은 돈</dt><dd class="num">${usd(s.cash)}</dd></div></dl>` : ''}
      ${held ? `<ul class="list">${held}</ul>` : s.capital ? '<p class="small" style="margin-top:12px">지금 가진 종목은 없습니다.</p>' : ''}
      <details><summary>신호와 주문 기록</summary><p class="small">${s.ran ? `마지막 확인 ${esc(s.ran.slice(5).replace('-', '/'))}` : '아직 확인한 적이 없습니다'}${s.bundles?.length ? `${/기준일 (\d{4}-\d\d-\d\d)/.test(s.signal) ? `, ${/기준일 (\d{4}-\d\d-\d\d)/.exec(s.signal)[1].slice(5).replace('-', '/')} 종가 기준. 가격은 달러입니다.` : ''}` : s.signal ? `<br>${esc(s.signal).replace(/\n|&#10;/g, '<br>')}` : ''}</p>
      ${shareTable(s)}${s.bundles?.length ? `<h3>신호</h3><ul class="list">${s.bundles.map(bundle).join('')}</ul><h3>주문</h3>` : ''}
      ${s.orders?.length ? `<ul class="list">${s.orders.map((o) => `<li><div class="item"><span>${esc(o.code)} ${o.side === 'buy' ? '매수' : '매도'} ${cnt(o.qty)}주</span><span class="num">${mark(o)}</span><small>${esc(o.day.replace(/-/g, '.'))} 미국 날짜${o.status === 'rejected' && o.note ? `, ${esc(o.note)}` : ''}</small><span></span></div></li>`).join('')}</ul>` : '<p class="small">아직 낸 주문이 없습니다.</p>'}</details></section>`;
  }
  function takeBot(out) { data.bot = out.bot; data.botAt = botAt = Date.now(); if (!sample) store(DATA, data); }
  function drawBot() {
    const el = $('#bot'); if (!el) return;
    const was = $('details', el)?.open; el.outerHTML = botBox();
    if (was) $('#bot details').open = true;
  }
  // 계좌 화면을 보고 있을 때만 새로 묻는다. 요청을 보낸 뒤에는 자주 묻는다
  let botNext = 0, botBusy = false;
  async function pollBot() {
    if (document.hidden || !conf || sample || !data?.bot || !$('#bot') || botBusy || busy || Date.now() < botNext) return;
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

  function home() {
    const list = data.accounts.map(account);
    if (!list.length) return `<section><h2>계좌가 아직 없습니다</h2><p>iMac 프로그램을 설정하면 계좌와 보유 종목이 저절로 채워집니다. 직접 만들어도 됩니다.</p><button class="main" data-do="editAccount" data-name="">계좌 만들기</button></section>`;
    const sum = (k) => list.reduce((s, x) => s + x[k], 0), missing = sum('missing'), debt = sum('debt'), stocks = sum('total') + debt - sum('cash') - sum('today');
    return `<section><p class="soft">전체 평가 금액</p><p class="big num">${won(sum('total'))}</p>
      <dl class="stats"><div><dt>오늘 손익</dt><dd class="num ${tone(sum('today'))}">${sign(sum('today'))}${stocks > 0 ? ` <span>(${pct(sum('today') / stocks)})</span>` : ''}</dd></div>
      <div><dt>평가 손익</dt><dd class="num ${tone(sum('gain'))}">${sign(sum('gain'))}${sum('cost') ? ` <span>(${pct(sum('gain') / sum('cost'))})</span>` : ''}</dd></div></dl>
      ${debt ? `<p class="small" style="margin-top:12px">신용으로 빌린 돈 ${won(debt)}을 뺀 금액입니다.</p>` : ''}
      ${missing ? `<p class="small" style="margin-top:12px">현재가를 모르는 종목 ${missing}개는 합계에서 뺐습니다.</p>` : ''}</section>
      ${botBox()}
      ${list.map((x) => `<section><div class="head"><h2>${esc(x.a.name)}</h2><button class="text" data-do="editAccount" data-name="${esc(x.a.name)}">고치기</button></div>
      <p><b class="num">${won(x.total)}</b> <span class="num ${tone(x.today)}">오늘 ${sign(x.today)}</span></p>
      ${x.a.autoNote ? `<p class="small">iMac 알림: ${esc(x.a.autoNote)}</p>` : ''}
      <ul class="list">${x.live.sort((p, q) => (q.value || 0) - (p.value || 0)).map((h) => `<li><div class="item"><b>${esc(h.name || h.code)}</b><b class="num">${h.value === null ? '시세 없음' : won(h.value)}</b>
        <small class="num">${coin(h) ? `${cnt(h.qty)}${coin(h)}, 1${coin(h)}에 ${(+h.use || 0).toLocaleString('ko-KR', { maximumFractionDigits: 2 })}원` : `${cnt(h.qty)}주, 평균 ${won(h.avg || 0)}${h.use ? `<br>지금 ${won(h.use)}` : ''}`}</small><small class="num ${h.gain === null || coin(h) ? '' : tone(h.gain)}">${h.gain === null || coin(h) ? '' : `${sign(h.gain)} (${pct(h.gain / h.cost)})`}</small></div>
        ${h.value === null || !(x.total > 0) ? '' : `<div class="track" role="img" aria-label="계좌의 ${(h.value / x.total * 100).toFixed(1)}%"><i style="width:${(h.value / x.total * 100).toFixed(1)}%"></i></div>`}</li>`).join('')}
        <li><div class="item"><b>${x.live.some(coin) ? '원화 현금' : '현금'}</b><b class="num">${won(x.cash)}</b><small>계좌의 ${x.total > 0 ? (x.cash / x.total * 100).toFixed(1) : 0}%</small><span></span></div></li>
        ${x.debt ? `<li><div class="item"><b>신용으로 빌린 돈</b><b class="num">-${won(x.debt)}</b><small>계좌 금액에서 뺐습니다</small><span></span></div></li>` : ''}</ul>${x.a.autoAt ? '' : `<button data-do="editMoves" data-name="${esc(x.a.name)}" data-fill="">입금과 매매 적기</button>`}</section>`).join('')}
      <section><button data-do="editAccount" data-name="">계좌 만들기</button></section>`;
  }

  function pension() {
    const list = data.accounts.filter((a) => targets(a.name));
    if (!list.length) return `<section><h2>먼저 목표 비중을 정해 주세요</h2><p>종목마다 목표 비중을 적어 두면, 이 화면에서 넣을 금액을 적고 계산하기를 눌러 무엇을 몇 주 살지 볼 수 있습니다. 목표에서 많이 벗어나면 팔 수량도 알려 드립니다.</p>
      ${data.accounts.map((a) => `<div class="row"><button data-do="editAccount" data-name="${esc(a.name)}">${esc(a.name)} 목표 비중 정하기</button></div>`).join('')}</section>`;
    const rest = data.accounts.filter((a) => !targets(a.name));
    return list.map((a) => {
      const { x, band, r } = plan(a), b = buying(a), o = r.orders, max = Math.max(.4, ...r.rows.flatMap((i) => [i.weight, i.target + band])), w = (v) => (v / max * 100).toFixed(2) + '%';
      return `<section><div class="head"><h2>${esc(a.name)}</h2><button class="text" data-do="editAccount" data-name="${esc(a.name)}">목표 고치기</button></div><p class="num">${won(r.total)}, 현금 ${won(x.cash)}</p>
      ${calcForm(a, b)}${b ? buyBox(a, b, band) : `<div class="orders"><h2>${r.errors.length ? '계산하려면 확인이 필요합니다' : o.length ? `주문 ${o.length}건이 필요합니다` : '비중은 그대로 두어도 됩니다'}</h2>
      <p class="small">${r.errors.length ? esc(r.errors.join(' ')) : o.length ? `주문 뒤 현금 약 ${won(r.cashAfter)}.${o[0].side === '매도' && o[o.length - 1].side === '매수' ? ' 매도가 체결된 다음에 매수하세요.' : ''}` : `모두 목표에서 ${+(band * 100).toFixed(1)}%p 안에 있습니다.`}</p>
      ${o.length ? `<ol>${o.map((i) => `<li><span class="tag ${i.side === '매도' ? 's' : 'b'}">${i.side}</span><span>${esc(i.name)}</span><b class="num">${cnt(i.qty)}주</b><small class="num">약 ${won(i.amount)}</small></li>`).join('')}</ol>
      <button data-do="copy" data-text="${esc(o.map((i) => `${i.side} ${i.name} (${i.code}) ${cnt(i.qty)}주, 약 ${won(i.amount)}`).join('\n'))}">주문 목록 복사</button>` : ''}${a.autoAt ? '' : ` <button data-do="editMoves" data-name="${esc(a.name)}" data-fill="${o.length ? 1 : ''}">${o.length ? '주문한 대로 적기' : '입금과 매매 적기'}</button>`}</div>`}
      ${r.rows.length ? `<h3>지금 비중</h3>${r.rows.map((i) => `<div style="margin:12px 0"><div class="item"><span>${esc(i.name)}</span><span class="num"><b>${(i.weight * 100).toFixed(1)}%</b> <small>목표 ${+(i.target * 100).toFixed(1)}%</small></span></div>
      <div class="track tall"><i style="width:${w(i.weight)}"></i>${i.target ? `<em style="left:${w(Math.max(0, i.target - band))};width:${w(Math.min(i.target, band) + band)}"></em>` : ''}</div></div>`).join('')}<p class="small">세로줄 두 개 사이가 그대로 두어도 되는 범위입니다. 주문은 증권 앱에서 직접 하시면 됩니다.</p>` : ''}</section>`;
    }).join('') + (rest.length ? `<section><h2>목표 비중이 없는 계좌</h2><p>목표 비중을 정하면 이 화면에서 살 수량을 계산할 수 있습니다.</p>${rest.map((a) => `<div class="row"><button data-do="editAccount" data-name="${esc(a.name)}">${esc(a.name)} 목표 비중 정하기</button></div>`).join('')}</section>` : '');
  }

  function journal() {
    const built = L.build(data.trades, data.holdings).rows.reverse(), years = [...new Set(built.map((t) => t.date.slice(0, 4)))];
    const buttons = `<div class="row"><button class="main" data-do="import">거래내역 넣기</button><button data-do="editTrade" data-id="">직접 적기</button></div>`;
    if (!built.length) return `<section><h2>아직 거래 기록이 없습니다</h2><p>iMac 프로그램을 설정하면 거래가 매일 저녁 저절로 쌓입니다. 그 전의 과거 거래는 나무증권에서 받은 거래내역 파일로 한 번에 넣을 수 있습니다.</p>${buttons}</section>`;
    if (view.year && !years.includes(view.year)) view.year = '';
    const mine = built.filter((t) => (!view.year || t.date.startsWith(view.year)) && (!view.account || t.account === view.account)), s = L.summarize(mine);
    const months = new Map();
    for (const t of mine) { const k = view.year ? t.date.slice(0, 7) : t.date.slice(0, 4); if (!months.has(k)) months.set(k, []); months.get(k).push(t); }
    const bars = [...months].map(([k, l]) => [k, L.summarize(l).total]), lo = Math.min(0, ...bars.map((b) => b[1])), hi = Math.max(0, ...bars.map((b) => b[1])), span = hi - lo || 1, z = -lo / span * 100;
    if (view.month && !months.has(view.month)) view.month = '';
    const shown = view.month ? months.get(view.month) : mine;
    const label = (k) => (k.length === 7 ? +k.slice(5) + '월' : k + '년');
    const top = `${buttons}<div class="pick" style="margin-top:16px"><button data-do="flow" data-k="" aria-pressed="${!view.flow}">손익</button><button data-do="flow" data-k="1" aria-pressed="${!!view.flow}">입출금</button></div><div class="filter"><label>기간<select data-view="year"><option value="">전체</option>${years.map((y) => `<option ${y === view.year ? 'selected' : ''} value="${y}">${y}년</option>`).join('')}</select></label>
      <label>계좌<select data-view="account"><option value="">전체</option>${[...new Set(data.trades.map((t) => t.account))].map((a) => `<option ${a === view.account ? 'selected' : ''}>${esc(a)}</option>`).join('')}</select></label></div>`;
    if (view.flow) return `<section>${top}${flowPage(mine, months, label)}`;
    return `<section>${top}
      <p class="soft">수수료, 세금, 이자를 뺀 손익</p><p class="big num ${tone(s.total)}">${sign(s.total)}</p>
      <dl class="stats"><div><dt>매도 손익</dt><dd class="num">${sign(s.pnl)}</dd></div><div><dt>받은 배당과 이자</dt><dd class="num">${sign(s.dividend + s.interest)}</dd></div>${s.paid ? `<div><dt>낸 신용 이자 등</dt><dd class="num">${sign(-s.paid)}</dd></div>` : ''}<div><dt>수수료와 세금</dt><dd class="num">${won(s.fee + s.tax)}</dd></div>
      <div><dt>이익 본 매도</dt><dd class="num">${s.sells - s.unknown ? `${s.sells - s.unknown}번 중 ${s.wins}번` : '없음'}</dd></div></dl>
      ${s.unknown ? `<p class="small" style="margin-top:12px">매도 ${s.unknown}건은 산 기록이 없거나 모자라 손익에서 뺐습니다. 더 오래된 거래내역을 넣으면 계산됩니다.</p>` : ''}</section>
      <section><div class="head"><h2>${view.sum ? '누적 손익' : `${view.year ? '월별' : '연도별'} 손익`}</h2><div class="pick"><button data-do="sum" data-k="" aria-pressed="${!view.sum}">기간별</button><button data-do="sum" data-k="1" aria-pressed="${!!view.sum}">누적</button></div></div>${view.sum ? growthBox(mine) : `<div class="bars" style="margin-top:12px;--z:${z}%">${bars.map(([k, v]) => `<button data-do="month" data-k="${k}" aria-pressed="${view.month === k}">${label(k)}</button><div class="plot"><i style="left:${v < 0 ? z + v / span * 100 : z}%;width:${Math.abs(v) / span * 100}%;background:var(--${v < 0 ? 'down' : 'up'})"></i></div><span class="num ${tone(v)}" style="text-align:right">${sign(v)}</span>`).join('')}</div>`}</section>
      <section><details><summary>종목별 손익</summary><div class="wide"><table><tr><th>종목</th><th class="n">손익</th><th class="n">매도</th></tr>${L.byStock(mine).map((x) => `<tr><td>${esc(x.name)}</td><td class="n ${tone(x.total)}">${sign(x.total)}</td><td class="n">${x.sells ? `${x.wins}/${x.sells - x.unknown} 이익` : ''}</td></tr>`).join('')}</table></div></details></section>
      <section><div class="head"><h2>거래 기록${view.month ? ` (${label(view.month)})` : ''}</h2>${view.month ? '<button class="text" data-do="month" data-k="">모두 보기</button>' : ''}</div>
      <ul class="list">${shown.slice(0, view.limit).map((t) => `<li><button class="item" data-do="editTrade" data-id="${esc(t.id)}"><span><span class="tag ${t.type === '매수' ? 'b' : t.type === '매도' ? 's' : 'o'}">${esc(t.type)}</span> <b>${esc(t.name || t.code)}</b></span><b class="num">${won(L.gross(t))}</b>
        <small class="num">${t.date.replace(/-/g, '.')} ${esc(t.account)}${t.qty ? `<br>${cnt(t.qty)}주 × ${won(t.price)}` : ''}</small><small class="num ${t.pnl ? tone(t.pnl) : ''}">${t.pnl === undefined ? '' : t.pnl === null ? '손익 모름' : sign(t.pnl) + (t.rate === null ? '' : ` (${pct(t.rate)})`)}</small>
        ${t.memo ? `<span class="small" style="grid-column:1/3;text-align:left;color:var(--ink)">${esc(t.memo)}</span>` : ''}</button></li>`).join('')}</ul>
      ${shown.length > view.limit ? `<button data-do="more">더 보기 (${shown.length - view.limit}건 남음)</button>` : ''}</section>`;
  }

  function flowPage(mine, months, label) {
    const f = L.flows(mine), net = f.cash.in - f.cash.out, shown = view.month ? L.flows(months.get(view.month)).list : f.list, table = [...months].map(([k, l]) => [k, L.flows(l)]).filter(([, x]) => x.list.length);
    const aside = (x, what) => (x.in || x.out ? `<p class="small" style="margin-top:12px">${what}은 위 금액에서 뺐습니다. 들어온 돈 ${won(x.in)}, 나간 돈 ${won(x.out)}.</p>` : '');
    return `<p class="soft">실제로 더 넣은 돈 (입금에서 출금을 뺌)</p><p class="big num">${sign(net)}</p>
      <dl class="stats"><div><dt>넣은 돈</dt><dd class="num">${won(f.cash.in)}</dd></div><div><dt>뺀 돈</dt><dd class="num">${won(f.cash.out)}</dd></div></dl>
      ${aside(f.moved, '증권사 안의 내 계좌 사이에서 옮긴 돈(대체)')}${aside(f.offer, '공모주 청약에 넣고 돌려받은 돈')}
      ${f.list.some((t) => t.source === '자동' && !t.name) ? '<p class="small" style="margin-top:12px">계좌 사이에서 옮긴 돈이 아직 섞여 있습니다. iMac 프로그램을 새 판으로 한 번 실행하면 나눠집니다.</p>' : ''}</section>
      <section><h2>${view.year ? '월별' : '연도별'} 입출금</h2>${table.length ? `<div class="wide"><table><tr><th>기간</th><th class="n">넣은 돈</th><th class="n">뺀 돈</th></tr>${table.map(([k, x]) => `<tr><td><button class="text" data-do="month" data-k="${k}" aria-pressed="${view.month === k}">${label(k)}</button></td><td class="n">${won(x.cash.in)}</td><td class="n">${won(x.cash.out)}</td></tr>`).join('')}</table></div>` : '<p>이 기간에는 입출금이 없습니다.</p>'}</section>
      <section><div class="head"><h2>입출금 내역${view.month ? ` (${label(view.month)})` : ''}</h2>${view.month ? '<button class="text" data-do="month" data-k="">모두 보기</button>' : ''}</div>
      <ul class="list">${shown.slice(0, view.limit).map((t) => `<li><button class="item" data-do="editTrade" data-id="${esc(t.id)}"><span><span class="tag o">${esc(t.type)}</span> ${esc(t.name)}</span><b class="num">${t.type === '입금' ? '+' : '-'}${won(Math.abs(L.gross(t)))}</b>
        <small class="num">${t.date.replace(/-/g, '.')} ${esc(t.account)}</small><small>${{ moved: '계좌 사이 이동', offer: '공모주 청약', cash: '' }[L.flowKind(t)]}</small>${t.memo ? `<span class="small" style="grid-column:1/3;text-align:left;color:var(--ink)">${esc(t.memo)}</span>` : ''}</button></li>`).join('')}</ul>
      ${shown.length > view.limit ? `<button data-do="more">더 보기 (${shown.length - view.limit}건 남음)</button>` : ''}</section>`;
  }

  /* ---------- 시장 ---------- */
  const series = () => { const a = data.market || [], b = data.paper?.market || []; return L.market((a.at(-1)?.date || '') >= (b.at(-1)?.date || '') ? a : b); };
  function market() {
    const m = series(), x = m.last;
    if (!x || x.ma60 === null) return `<section><h2>시세를 아직 받지 못했습니다</h2><p>구글 시트의 "시장" 탭에 날짜와 가격이 보이는지 확인해 주세요. 막 연결했다면 몇 분 뒤에 새로고침하면 나옵니다.</p></section>`;
    const line = (n, v) => v === null ? '' : `<li><div class="signal"><b class="${x.close >= v ? 'up' : 'down'}">${x.close >= v ? '▲ 위' : '▼ 아래'}</b><span>${n}일 평균선 ${won(v)}보다 <b class="num" style="font-size:16px">${Math.abs((x.close / v - 1) * 100).toFixed(1)}%</b> ${x.close >= v ? '높음' : '낮음'}</span></div></li>`;
    const good = x.close > x.ma60;
    return `<section><p class="soft">KODEX 200, ${x.date.replace(/-/g, '.')} 종가 ${won(x.close)}</p><p class="big" style="font-size:28px">60일선 ${good ? '위' : '아래'}에 있습니다</p>
      <p>이평선 규칙은 KODEX 200이 60일선 위에 있을 때만 새 종목을 삽니다. ${good ? '지금은 그 조건을 채웁니다.' : '지금은 그 조건을 채우지 못합니다.'}</p><ul class="list">${line(60, x.ma60)}${line(200, x.ma200)}</ul>
      <figure id="chart"></figure><details><summary>최근 20일 표로 보기</summary><div class="wide"><table><tr><th>날짜</th><th class="n">종가</th><th class="n">60일선</th><th class="n">200일선</th></tr>${m.rows.slice(-20).reverse().map((r) => `<tr><td class="num">${r.date.slice(5).replace('-', '.')}</td><td class="n">${cnt(r.close)}</td><td class="n">${r.ma60 ? cnt(Math.round(r.ma60)) : ''}</td><td class="n">${r.ma200 ? cnt(Math.round(r.ma200)) : ''}</td></tr>`).join('')}</table></div></details>
      <p class="small">과거 시험에서 정한 기준일 뿐, 앞으로 오를지를 맞히는 신호는 아닙니다.</p></section>`;
  }
  // 손가락이나 화살표 키로 짚은 날의 값을 보여 준다. xs: 점마다의 가로 위치
  function crosshair(box, W, xs, text) {
    const svg = $('svg', box), tip = $('.tip', box), cross = $('#cross', box); let at = xs.length - 1;
    const show = (i) => {
      at = Math.max(0, Math.min(xs.length - 1, i));
      cross.setAttribute('x1', xs[at]); cross.setAttribute('x2', xs[at]); cross.setAttribute('visibility', 'visible');
      tip.hidden = false; tip.innerHTML = text(at);
      tip.style.left = Math.min(W - tip.offsetWidth, Math.max(0, xs[at] > W / 2 ? xs[at] - tip.offsetWidth - 10 : xs[at] + 10)) + 'px';
    };
    const hide = () => { tip.hidden = true; cross.setAttribute('visibility', 'hidden'); };
    const move = (e) => { const x = e.clientX - svg.getBoundingClientRect().left; let near = 0; xs.forEach((v, i) => { if (Math.abs(v - x) < Math.abs(xs[near] - x)) near = i; }); show(near); };
    svg.onpointermove = svg.onpointerdown = move; svg.onpointerleave = hide; svg.onblur = hide;
    svg.onkeydown = (e) => { const d = { ArrowLeft: -1, ArrowRight: 1 }[e.key]; if (d) { e.preventDefault(); show(tip.hidden ? at : at + d); } };
  }

  /* ---------- 누적 손익 ---------- */
  let grown = [];
  const short = (v) => (Math.abs(v) >= 1e8 ? +(v / 1e8).toFixed(2) + '억' : Math.abs(v) >= 1e4 ? Math.round(v / 1e4).toLocaleString('ko-KR') + '만' : v.toLocaleString('ko-KR'));
  function growthBox(rows) {
    grown = L.growth(rows);
    if (!grown.length) return '<p>손익이 생긴 날이 아직 없습니다.</p>';
    const top = grown.reduce((m, x) => (x.total > m.total ? x : m)), low = grown.reduce((m, x) => (x.total < m.total ? x : m)), dot = (d) => d.replace(/-/g, '.');
    const ends = new Map(); for (const x of grown) ends.set(x.date.slice(0, 7), { total: x.total, day: (ends.get(x.date.slice(0, 7))?.day || 0) + x.day });
    return `<figure id="growth"></figure>
      <dl class="stats"><div><dt>가장 많이 쌓인 날</dt><dd class="num">${sign(top.total)}<br><small>${dot(top.date)}</small></dd></div><div><dt>가장 적었던 날</dt><dd class="num">${sign(low.total)}<br><small>${dot(low.date)}</small></dd></div></dl>
      <details><summary>달마다 표로 보기</summary><div class="wide"><table><tr><th>달</th><th class="n">그달 손익</th><th class="n">누적</th></tr>${[...ends].reverse().map(([k, v]) => `<tr><td class="num">${k.replace('-', '.')}</td><td class="n ${tone(v.day)}">${sign(v.day)}</td><td class="n">${sign(v.total)}</td></tr>`).join('')}</table></div></details>
      <p class="small">팔아서 확정된 손익에 배당과 이자를 더하고 수수료, 세금, 낸 이자를 뺀 금액입니다. 아직 팔지 않은 종목의 평가 손익은 들어 있지 않습니다.</p>`;
  }
  function drawGrowth() {
    const box = $('#growth'); if (!box) return;
    const W = Math.max(280, box.clientWidth), H = 230, R = 62, T = 8, B = 22, time = (d) => Date.parse(d), end = today() > grown.at(-1).date && (!view.year || today().startsWith(view.year)) ? today() : grown.at(-1).date;
    const from = time(grown[0].date) - 864e5, width = time(end) - from, X = (d) => (time(d) - from) / width * (W - R);
    const lo = Math.min(0, ...grown.map((x) => x.total)), hi = Math.max(0, ...grown.map((x) => x.total)), raw = (hi - lo) / 4 || 1, unit = 10 ** Math.floor(Math.log10(raw)), step = [1, 2, 5, 10].find((k) => k * unit >= raw) * unit;
    const min = Math.floor(lo / step) * step, max = Math.ceil(hi / step) * step, Y = (v) => T + (max - v) / (max - min) * (H - T - B);
    const ticks = []; for (let v = min; v <= max + step / 2; v += step) ticks.push(Math.round(v));
    // 다음 손익이 생길 때까지는 그대로이므로 계단으로 잇는다
    const line = `M0 ${Y(0).toFixed(1)}` + grown.map((x) => `H${X(x.date).toFixed(1)}V${Y(x.total).toFixed(1)}`).join('') + `H${X(end).toFixed(1)}`;
    const marks = [], first = new Date(from), years = width > 400 * 864e5, cur = new Date(Date.UTC(first.getUTCFullYear(), years ? 0 : first.getUTCMonth(), 1));
    while (+cur <= time(end)) { const d = cur.toISOString().slice(0, 10), x = X(d); if (x >= 0 && x <= W - R - 14 && (!marks.length || x - marks.at(-1)[0] >= 44)) marks.push([x, years ? d.slice(0, 4) + '년' : +d.slice(5, 7) + '월']); if (years) cur.setUTCFullYear(cur.getUTCFullYear() + 1); else cur.setUTCMonth(cur.getUTCMonth() + 1); }
    box.innerHTML = `<svg viewBox="0 0 ${W} ${H}" height="${H}" role="img" tabindex="0" aria-label="누적 손익. 마지막 ${sign(grown.at(-1).total)}. 좌우 화살표로 날짜를 옮깁니다.">
      ${ticks.map((v) => `<line x1="0" x2="${W - R}" y1="${Y(v)}" y2="${Y(v)}" style="stroke:var(${v ? '--line' : '--soft'})"/><text class="axis" x="${W - R + 6}" y="${Y(v) + 4}">${short(v)}</text>`).join('')}
      ${marks.map(([x, t]) => `<text class="axis" x="${x}" y="${H - 5}" text-anchor="${x < 16 ? 'start' : 'middle'}">${t}</text>`).join('')}
      <path d="${line}" style="fill:none;stroke:var(--s1);stroke-width:2"/><line id="cross" y1="${T}" y2="${H - B}" style="stroke:var(--soft)" visibility="hidden"/></svg><div class="tip" hidden></div>`;
    crosshair(box, W, grown.map((x) => X(x.date)), (i) => `${grown[i].date.replace(/-/g, '.')}<br>누적 <b>${sign(grown[i].total)}</b><br>당일 확정 손익 ${sign(grown[i].day)}`);
  }

  function drawMarket() {
    const box = $('#chart'); if (!box) return;
    const rows = series().rows.slice(-120), W = Math.max(280, box.clientWidth), H = 230, R = 58, T = 8, B = 22;
    const lines = [['close', 'KODEX 200', '--s1'], ['ma60', '60일선', '--s2'], ['ma200', '200일선', '--s3']].filter((l) => rows.some((r) => r[l[0]]));
    const vals = rows.flatMap((r) => lines.map((l) => r[l[0]]).filter(Boolean)), lo = Math.min(...vals), hi = Math.max(...vals);
    const step = [500, 1000, 2000, 5000, 10000, 20000, 50000].find((s) => (hi - lo) / s <= 4) || 1e5;
    const min = Math.floor(lo / step) * step, max = Math.ceil(hi / step) * step, X = (i) => i / (rows.length - 1) * (W - R), Y = (v) => T + (max - v) / (max - min || 1) * (H - T - B);
    const ticks = []; for (let v = min; v <= max; v += step) ticks.push(v);
    const path = (k) => { let d = '', pen = 'M'; rows.forEach((r, i) => { if (r[k]) { d += pen + X(i).toFixed(1) + ' ' + Y(r[k]).toFixed(1); pen = 'L'; } }); return d; };
    let month = '', last = -99; const dates = rows.map((r, i) => { const m = r.date.slice(0, 7), first = m !== month; month = m; if (!first || i === 0 || X(i) - last < 44 || X(i) > W - R - 20) return ''; last = X(i); return `<text class="axis" x="${X(i)}" y="${H - 5}" text-anchor="${X(i) < 14 ? 'start' : 'middle'}">${+m.slice(5)}월</text>`; }).join('');
    box.innerHTML = `<figcaption>${lines.map((l) => `<span class="key" style="--c:var(${l[2]})">${l[1]}</span>`).join('')}</figcaption>
      <svg viewBox="0 0 ${W} ${H}" height="${H}" role="img" tabindex="0" aria-label="최근 ${rows.length}거래일의 KODEX 200과 평균선. 좌우 화살표로 날짜를 옮깁니다.">
      ${ticks.map((v) => `<line x1="0" x2="${W - R}" y1="${Y(v)}" y2="${Y(v)}" style="stroke:var(--line)"/><text class="axis" x="${W - R + 6}" y="${Y(v) + 4}">${v.toLocaleString()}</text>`).join('')}${dates}
      ${[...lines].reverse().map((l) => `<path d="${path(l[0])}" style="fill:none;stroke:var(${l[2]});stroke-width:2"/>`).join('')}<line id="cross" y1="${T}" y2="${H - B}" style="stroke:var(--soft)" visibility="hidden"/></svg><div class="tip" hidden></div>`;
    crosshair(box, W, rows.map((_, i) => X(i)), (i) => { const r = rows[i]; return r.date.replace(/-/g, '.') + lines.map((l) => (r[l[0]] ? `<br>${l[0] === 'close' ? '<b>' : ''}${won(r[l[0]])}${l[0] === 'close' ? '</b>' : ''} ${l[1]}` : '')).join(''); });
  }

  /* ---------- 모의투자 ---------- */
  function paper() {
    const p = data.paper;
    if (!p) return `<section><h2>모의투자 결과가 아직 없습니다</h2><p>iMac 프로그램을 설정하면 매일 저녁 모의투자가 끝난 뒤 결과가 여기로 옵니다.</p></section>`;
    const rank = [...p.books].sort((a, b) => b.value - a.value);
    return `<section><p class="soft">가짜 돈 ${won(p.capital)}씩, ${esc(p.last.replace(/-/g, '.'))}까지</p><ul class="list">${rank.map((b, i) => `<li><details style="border:0;padding:0"><summary style="font-weight:400;list-style:none"><div class="item"><span>${i + 1}위 <b>${esc(b.name)}</b></span><b class="num">${won(b.value)}</b>
      <small>${esc(b.group)}, 최대 하락 ${(b.drop * 100).toFixed(1)}%</small><small class="num ${tone(b.value / p.capital - 1)}">${pct(b.value / p.capital - 1, 2)}</small></div></summary>
      <p class="small" style="margin-top:8px">${b.halted ? '손실 한도에 닿아 새 매수를 멈췄습니다. ' : ''}${b.trades ? `끝난 매매 ${b.trades}번 중 ${b.wins}번 이익. ` : ''}현금 ${won(b.cash)}</p>
      ${b.held.length ? `<table>${b.held.map(([n, q, v]) => `<tr><td>${esc(n)}</td><td class="n">${cnt(q)}주</td><td class="n">${won(v)}</td></tr>`).join('')}</table>` : ''}</details></li>`).join('')}</ul></section>
      <section><h2>최근 사고판 기록</h2>${p.log.length ? `<ul class="list">${p.log.slice(0, 40).map((t) => `<li><div class="item"><span>${esc(t.name)} ${esc(t.kind)}</span><span class="num">${cnt(t.qty)}주 × ${won(t.price)}</span><small>${esc(t.date.replace(/-/g, '.'))} ${esc(t.book)}</small><span></span></div></li>`).join('')}</ul>` : '<p>아직 없습니다. 첫 매매는 규칙에 맞는 날부터 기록됩니다.</p>'}</section>`;
  }

  /* ---------- 창 ---------- */
  const dialog = $('#dialog');
  function open(html) { dialog.innerHTML = html; if (!dialog.open) dialog.showModal(); dialog.scrollTop = 0; }
  const foot = (label, extra = '') => `<p class="msg bad" role="status"></p><div class="row"><button class="main">${label}</button><button type="button" data-do="close">닫기</button>${extra}</div>`;
  const val = (n) => (n === null || n === undefined || n === '' ? '' : n);
  const read = (f, k) => { const s = String(f.get(k) ?? '').replace(/,/g, '').trim(); if (s === '') return null; const n = Number(s); if (!Number.isFinite(n) || n < 0) throw new Error(`"${s}"은(는) 숫자가 아닙니다.`); return n; };

  const row = (h = {}, safe = SAFE.test(h.name || '')) => `<div class="edit" data-row><div class="grid" style="margin:0"><label class="full">종목명<input name="name" value="${esc(h.name)}" autocomplete="off"></label>
    <label>종목코드 (6자리)<input name="code" value="${esc(h.code)}" autocomplete="off" maxlength="6"></label><label>목표 비중(%)<input name="target" inputmode="decimal" value="${val(h.target)}"></label>
    <label>수량<input name="qty" inputmode="decimal" value="${val(h.qty)}"></label><label>평균 단가<input name="avg" inputmode="decimal" value="${val(h.avg)}"></label>
    <label class="full check irp"><input type="checkbox" data-safe ${safe ? 'checked' : ''}>IRP 안전자산 (예금, 머니마켓, 채권형, 채권혼합, 적격 TDF)</label><label class="full">직접 입력가 (구글에 시세가 없는 펀드 등만)<input name="manual" inputmode="decimal" value="${val(h.manual)}"></label></div><button type="button" class="text bad" data-do="dropRow">이 종목 빼기</button></div>`;
  function editAccount(name) {
    const a = data.accounts.find((x) => x.name === name) || { name: '', cash: 0, band: 5 }, held = data.holdings.filter((h) => h.account === name && name && !(h.qty < 0)), m = habit(a);
    open(`<form data-form="account" data-name="${esc(name)}" data-kind="${m.type}"><h2>${name ? esc(name) : '새 계좌'}</h2>${a.autoAt ? `<p class="small">수량과 현금은 iMac이 매일 증권사 잔고로 바꿉니다 (마지막 ${esc(a.autoAt)}). 여기서는 목표 비중만 정하면 됩니다.</p>` : ''}
      <div class="grid"><label class="full">계좌 이름 (계좌번호는 쓰지 마세요)<input name="account" value="${esc(a.name)}" required maxlength="20" ${a.autoAt ? 'readonly' : ''}></label><label>현금(원)<input name="cash" inputmode="numeric" value="${val(a.cash)}"></label><label>허용 폭(%p)<input name="band" inputmode="decimal" value="${val(a.band)}"></label>
      <label class="full">계좌 종류<select name="type" data-type>${KINDS.map((k) => `<option ${k === m.type ? 'selected' : ''}>${k}</option>`).join('')}</select></label></div>
      <h3>가진 종목</h3><div id="rows">${held.map((h) => row(h, m.type === 'IRP' ? m.safe.includes(h.code || h.name) : undefined)).join('')}</div><div class="row"><button type="button" data-do="addRow">종목 더하기</button><button type="button" data-do="four">ETF 4개 넣기 (25%씩, IRP는 위험 70%)</button>${name && data.trades.some((t) => t.account === name) && !a.autoAt ? '<button type="button" data-do="fromTrades">거래 기록으로 수량 채우기</button>' : ''}</div>
      <details><summary>종목과 비중을 한꺼번에 붙여넣기</summary><textarea name="paste" placeholder="102110 TIGER 200 25%&#10;426020 TIME 미국S&amp;P500액티브 25%"></textarea><button type="button" data-do="pasteRows">채우기</button></details>
      ${foot('저장', name ? '<button type="button" class="bad text" data-do="dropAccount">계좌 지우기</button>' : '')}</form>`);
  }
  async function saveAccount(form) {
    const f = new FormData(form), old = form.dataset.name, name = f.get('account').trim();
    if (!name) throw new Error('계좌 이름을 적어 주세요.');
    if (/\d{5,}|\d+-\d+-\d+/.test(name)) throw new Error('계좌번호 대신 "단기", "연금저축" 같은 이름을 적어 주세요.');
    if (name !== old && data.accounts.some((a) => a.name === name)) throw new Error('같은 이름의 계좌가 이미 있습니다.');
    const rows = $$('[data-row]', form).map((el) => {
      const g = new FormData(); $$('input', el).forEach((i) => g.append(i.name, i.value));
      const raw = g.get('code').trim().toUpperCase(), code = I.code(raw), nm = g.get('name').trim();
      if (raw && !code) throw new Error(`종목코드 "${raw}"을(를) 확인해 주세요. 6자리여야 합니다.`);
      return { account: name, code, name: nm, qty: read(g, 'qty') || 0, avg: read(g, 'avg') || 0, target: read(g, 'target'), manual: read(g, 'manual') };
    }).filter((h) => h.code || h.name).concat(data.holdings.filter((h) => old && h.account === old && h.qty < 0).map((h) => ({ ...h, account: name })));
    const sum = rows.reduce((s, h) => s + (h.target || 0), 0);
    if (sum && Math.abs(sum - 100) > 0.01) throw new Error(`목표 비중의 합이 ${+sum.toFixed(2)}%입니다. 100%가 되게 고쳐 주세요.`);
    const next0 = { type: f.get('type'), amount: habit(data.accounts.find((a) => a.name === old) || {}).amount, safe: $$('[data-row]', form).filter((el) => $('[data-safe]', el).checked).map((el) => I.code($('[name=code]', el).value) || $('[name=name]', el).value.trim()).filter(Boolean) };
    const risky = rows.reduce((s, h) => s + (next0.safe.includes(h.code || h.name) ? 0 : h.target || 0), 0);
    if (next0.type === 'IRP' && risky > 70.01) throw new Error(`IRP는 위험자산을 70%까지만 살 수 있는데 목표가 ${+risky.toFixed(2)}%입니다. 목표를 낮추거나, 안전자산인 종목에 표시해 주세요.`);
    const base = data.accounts.find((a) => a.name === old) || { kind: '', autoFrom: '', autoAt: '', autoNote: '' }, next = { ...base, name, kind: habitText(next0), cash: read(f, 'cash') || 0, band: read(f, 'band') ?? 5 };
    const quotes = new Map(data.holdings.map((h) => [h.code, h]));
    const tables = { accounts: old ? data.accounts.map((a) => (a.name === old ? next : a)) : [...data.accounts, next],
      holdings: [...data.holdings.filter((h) => h.account !== old || !old), ...rows.map((h) => ({ ...h, price: quotes.get(h.code)?.price ?? null, change: quotes.get(h.code)?.change ?? null }))] };
    if (old && old !== name && data.trades.some((t) => t.account === old)) tables.trades = data.trades.map((t) => (t.account === old ? { ...t, account: name } : t));
    if (data.holdings.length > 1 && !tables.holdings.length) throw new Error('모든 종목을 한꺼번에 뺄 수는 없습니다. 구글 시트의 "보유" 탭에서 지워 주세요.');
    await save(tables);
  }

  /* ---------- 손으로 관리하는 계좌의 입금과 매매 ---------- */
  function editMoves(name, fill) {
    const a = data.accounts.find((x) => x.name === name), m = fill === 'buy' ? buying(a) : null, orders = m ? m.r.orders : fill ? plan(a).r.orders : [];
    const held = data.holdings.map((h, i) => ({ ...L.valueOf(h), i })).filter((h) => h.account === name && !(h.qty < 0));
    open(`<form data-form="moves" data-name="${esc(name)}"><h2>${esc(name)} 입금과 매매</h2><p class="small">적은 만큼 수량, 평균 단가, 현금이 바뀌고 매매 일지에도 남습니다.${orders.length ? ' 계산한 주문을 채워 두었으니 실제 체결된 수량과 단가로 고쳐 주세요.' : ''}</p>
      <div class="grid"><label>날짜<input name="date" type="date" value="${today()}" required></label><label>입금액(원)<input name="deposit" inputmode="numeric" value="${m?.amount || ''}"></label></div>
      ${held.map((h) => { const o = orders.find((x) => (h.code ? x.code === h.code : x.name === h.name)); return `<div class="edit" data-move="${h.i}"><b>${esc(h.name || h.code)}</b> <small>지금 ${cnt(h.qty)}주</small><div class="grid"><label class="full">구분<select name="side"><option>매수</option><option ${o?.side === '매도' ? 'selected' : ''}>매도</option></select></label>
        <label>수량<input name="qty" inputmode="decimal" value="${o ? o.qty : ''}"></label><label>단가(원)<input name="price" inputmode="decimal" value="${val(h.use)}"></label></div></div>`; }).join('')}
      <p class="small">새 종목은 계좌의 고치기에서 먼저 더해 주세요.</p>
      <label>매매 뒤 현금(원). 비워 두면 계산합니다<input name="cash" inputmode="numeric"></label>${foot('저장')}</form>`);
  }
  async function saveMoves(form) {
    const f = new FormData(form), name = form.dataset.name, date = f.get('date'), deposit = read(f, 'deposit') || 0, holdings = data.holdings.map((h) => ({ ...h })), trades = [];
    const add = (x) => trades.push({ id: crypto.randomUUID(), date, account: name, code: '', name: '', qty: 0, price: 0, amount: 0, fee: 0, tax: 0, memo: '', source: '직접', ...x });
    let cash = +data.accounts.find((a) => a.name === name).cash || 0;
    if (deposit) { add({ type: '입금', amount: deposit }); cash += deposit; }
    for (const el of $$('[data-move]', form)) {
      const g = new FormData(); $$('input,select', el).forEach((i) => g.append(i.name, i.value));
      const h = holdings[+el.dataset.move], type = g.get('side'), qty = read(g, 'qty') || 0, price = read(g, 'price') || 0, had = +h.qty || 0, label = h.name || h.code;
      if (!qty) continue;
      if (!(price > 0)) throw new Error(`${label}의 단가를 적어 주세요.`);
      if (type === '매도' && qty > had + 1e-6) throw new Error(`${label}은(는) ${cnt(had)}주만 있습니다.`);
      if (type === '매수') { h.avg = +(((+h.avg || 0) * had + price * qty) / (had + qty)).toFixed(4); h.qty = +(had + qty).toFixed(6); cash -= qty * price; }
      else { h.qty = +(had - qty).toFixed(6); cash += qty * price; }
      add({ type, code: h.code, name: h.name, qty, price, amount: qty * price });
    }
    const told = read(f, 'cash');
    if (!trades.length && told === null) throw new Error('입금액이나 수량을 적어 주세요.');
    if (told === null && cash < -0.5) throw new Error(`현금이 ${won(-cash)} 모자랍니다. 입금액과 단가를 확인하거나, 매매 뒤 현금을 직접 적어 주세요.`);
    await save({ accounts: data.accounts.map((a) => (a.name === name ? { ...a, cash: told ?? Math.round(cash) } : a)), holdings, trades: [...data.trades, ...trades] });
    delete view.calc[name];
  }

  function editTrade(id) {
    const t = data.trades.find((x) => x.id === id) || { date: today(), type: '매수', account: data.accounts[0]?.name || '' }, auto = t.source === '자동';
    const f = (k, label, type = 'inputmode="decimal"') => `<label>${label}<input name="${k}" ${type} value="${esc(val(t[k]))}" autocomplete="off" ${auto ? 'readonly' : ''}></label>`;
    open(`<form data-form="trade" data-id="${esc(id)}"><h2>${id ? '거래 기록' : '거래 직접 적기'}</h2>${auto ? '<p class="small">iMac이 증권사에서 읽은 기록이라 메모만 고칠 수 있습니다.</p>' : ''}
      <label>메모 (왜 사고팔았는지)<textarea name="memo" maxlength="300">${esc(t.memo)}</textarea></label>
      <div class="grid">${f('date', '날짜', 'type="date" required')}<label>구분<select name="type" ${auto ? 'disabled' : ''}>${L.TYPES.map((x) => `<option ${x === t.type ? 'selected' : ''}>${x}</option>`).join('')}</select></label>
      <label class="full">계좌<select name="account" ${auto ? 'disabled' : ''}>${[...new Set([...data.accounts.map((a) => a.name), t.account].filter(Boolean))].map((x) => `<option ${x === t.account ? 'selected' : ''}>${esc(x)}</option>`).join('')}</select></label>
      ${f('name', '종목명', '')}${f('code', '종목코드', 'maxlength="6"')}${f('qty', '수량')}${f('price', '단가')}${f('fee', '수수료')}${f('tax', '세금')}
      <label class="full">금액 (배당, 입출금일 때. 매매는 비워 두면 수량 × 단가)<input name="amount" inputmode="decimal" value="${val(t.amount)}" ${auto ? 'readonly' : ''}></label></div>
      ${foot('저장', id && !auto ? '<button type="button" class="bad text" data-do="dropTrade">지우기</button>' : '')}</form>`);
  }
  async function saveTrade(form) {
    const f = new FormData(form), id = form.dataset.id, old = data.trades.find((t) => t.id === id), memo = f.get('memo').trim();
    let t;
    if (old?.source === '자동') t = { ...old, memo };
    else {
      t = { id: id || crypto.randomUUID(), date: f.get('date'), account: f.get('account') || '', type: f.get('type'), code: I.code(f.get('code')), name: f.get('name').trim(), qty: read(f, 'qty') || 0, price: read(f, 'price') || 0, amount: read(f, 'amount') || 0, fee: read(f, 'fee') || 0, tax: read(f, 'tax') || 0, memo, source: old?.source || '직접' };
      const stock = ['매수', '매도', '입고', '출고'].includes(t.type);
      if (!t.account) throw new Error('먼저 계좌를 만들어 주세요.');
      if (stock && (!(t.name || t.code) || !(t.qty > 0))) throw new Error('종목과 수량을 적어 주세요.');
      if ((t.type === '매수' || t.type === '매도') && !(t.price > 0)) throw new Error('단가를 적어 주세요.');
      if (stock && (!t.amount || (old && old.amount === t.amount && (old.qty !== t.qty || old.price !== t.price)))) t.amount = t.qty * t.price;
      if (!stock && !t.amount) throw new Error('금액을 적어 주세요.');
    }
    await save({ trades: old ? data.trades.map((x) => (x.id === id ? t : x)) : [...data.trades, t] });
  }

  /* ---------- 거래내역 넣기 ---------- */
  function importStart() {
    if (!data.accounts.length) { editAccount(''); $('.msg', dialog).textContent = '거래를 넣을 계좌를 먼저 만들어 주세요.'; return; }
    open(`<form data-form="importRead"><h2>거래내역 넣기</h2><label>어느 계좌의 거래인가요?<select name="account">${data.accounts.map((a) => `<option>${esc(a.name)}</option>`).join('')}</select></label>
      <div class="row"></div><label>나무증권에서 받은 파일 (엑셀, CSV)<input type="file" name="file" accept=".xlsx,.xls,.csv,.txt"></label>
      <div class="row"></div><label>또는 표를 복사해 붙여넣기<textarea name="text" placeholder="거래일자, 구분, 종목명 같은 머리글 줄까지 함께 붙여넣어 주세요"></textarea></label>
      <p class="small">파일은 이 휴대폰 안에서만 읽습니다. 계좌번호와 입출금 상대 이름은 저장하지 않습니다.</p>${foot('읽기')}</form>`);
  }
  const script = (src) => new Promise((ok, no) => { const s = document.createElement('script'); s.src = src; s.onload = ok; s.onerror = () => no(new Error('엑셀을 읽는 도구를 받지 못했습니다. 인터넷 연결을 확인해 주세요.')); document.head.append(s); });
  async function importRead(form) {
    const f = new FormData(form), file = f.get('file'), text = f.get('text');
    let got;
    if (file?.size) {
      if (file.size > 20e6) throw new Error('파일이 너무 큽니다. 기간을 나누어 받아 주세요.');
      if (!window.XLSX) await script('vendor/xlsx.full.min.js');
      try { got = I.fromFile(window.XLSX, new Uint8Array(await file.arrayBuffer()), file.name); }
      catch (e) { throw new Error(/password|encrypt/i.test(e.message) ? '암호가 걸린 파일입니다. 엑셀에서 암호를 풀고 저장한 뒤 넣어 주세요.' : '이 파일을 읽지 못했습니다. 엑셀에서 열어 .xlsx로 다시 저장한 뒤 넣어 주세요.'); }
    } else if (text.trim()) { const table = I.fromText(text); got = { table, found: I.detect(table) }; }
    else throw new Error('파일을 고르거나 표를 붙여넣어 주세요.');
    if (!got.found) throw new Error('거래일자, 거래구분, 종목명 같은 머리글을 찾지 못했습니다. 주식 거래내역 파일이 맞는지 확인해 주세요.');
    pending = { ...got, account: f.get('account') };
    importPreview();
  }
  function importPreview() {
    const { table, found, account: name } = pending, r = I.parse(table, found, name), from = data.accounts.find((a) => a.name === name)?.autoFrom;
    const usable = from ? r.trades.filter((t) => t.date < from) : r.trades, fresh = L.onlyNew(data.trades, usable), s = r.skipped, days = fresh.map((t) => t.date).sort();
    pending.fresh = fresh;
    const lines = [[r.trades.length - usable.length, `건은 iMac이 자동으로 읽는 기간(${from}부터)이라 뺐습니다`], [usable.length - fresh.length, '건은 이미 있어 뺐습니다'], [s.cancelled, '건은 취소나 정정이라 뺐습니다'], [s.foreign, '건은 원화가 아니라 뺐습니다'], [s.empty, '건은 수량이나 금액이 없어 뺐습니다'], [fresh.filter((t) => t.type === '기타').length, '건은 종류를 몰라 "기타"로 넣습니다'], [fresh.filter((t) => ['매수', '매도'].includes(t.type) && !(t.price > 0)).length, '건은 단가가 비어 있습니다']].filter((l) => l[0]);
    open(`<form data-form="importSave"><h2>${fresh.length ? `새 거래 ${fresh.length}건을 찾았습니다` : '새로 넣을 거래가 없습니다'}</h2>${fresh.length ? `<p>${days[0].replace(/-/g, '.')} ~ ${days.at(-1).replace(/-/g, '.')}, ${esc(name)}</p>` : ''}${lines.length ? `<p class="small">${lines.map((l) => l[0] + l[1] + '.').join('<br>')}</p>` : ''}
      <div class="wide"><table><tr><th>날짜</th><th>구분</th><th>종목</th><th class="n">수량</th><th class="n">단가</th><th class="n">비용</th></tr>${fresh.slice(-8).reverse().map((t) => `<tr><td class="num">${t.date.slice(2).replace(/-/g, '.')}</td><td>${t.type}</td><td>${esc(t.name || t.code)}</td><td class="n">${t.qty ? cnt(t.qty) : ''}</td><td class="n">${t.qty ? cnt(Math.round(t.price)) : won(t.amount)}</td><td class="n">${cnt(Math.round(t.fee + t.tax))}</td></tr>`).join('')}</table></div>
      <details><summary>칸이 잘못 읽혔으면 고치기</summary><div class="grid">${Object.keys(I.LABELS).map((k) => `<label>${I.LABELS[k]}<select data-map="${k}"><option value="">없음</option>${found.header.map((h, i) => (h ? `<option value="${i}" ${found.map[k]?.[0] === i ? 'selected' : ''}>${esc(h)}</option>` : '')).join('')}</select></label>`).join('')}</div></details>
      ${fresh.length ? foot(`${fresh.length}건 넣기`) : '<div class="row"><button type="button" data-do="close">닫기</button></div>'}</form>`);
  }

  function settings() {
    open(`<h2>설정</h2><p>${sample ? '예시 자료를 보고 있습니다. 저장한 내용은 남지 않습니다.' : '구글 시트에 연결되어 있습니다. 접속 키와 마지막으로 받은 자료가 이 휴대폰에 저장됩니다.'}</p>
      ${sample ? '' : '<p class="small">휴대폰을 잃어버렸다면 구글 시트의 스크립트에서 changeKeys를 실행하세요. 지금 키로는 더 이상 열리지 않습니다.</p>'}
      <div class="row"><button class="${sample ? 'main' : 'bad'}" data-do="disconnect">${sample ? '구글 시트 연결하기' : '이 휴대폰에서 연결 끊기'}</button><button data-do="close">닫기</button></div>`);
  }

  /* ---------- 누르기 ---------- */
  const confirmed = (el, text) => { if (el.dataset.sure) return true; el.dataset.sure = '1'; el.textContent = text; return false; };
  const actions = {
    close: () => dialog.close(), import: importStart, addRow: () => $('#rows').insertAdjacentHTML('beforeend', row()),
    sample: () => { sample = true; data = structuredClone(window.SAMPLE); location.hash = 'home'; render(); },
    disconnect: () => { store(CONF, null); store(DATA, null); conf = data = null; sample = false; dialog.close(); notice(''); render(); },
    editAccount: (el) => editAccount(el.dataset.name), editTrade: (el) => editTrade(el.dataset.id), editMoves: (el) => editMoves(el.dataset.name, el.dataset.fill),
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
    // IRP는 위험자산이 70%까지라 주식형 셋을 70%로 줄인다
    four: () => { const have = new Set($$('#rows [name=code]').map((i) => i.value)), irp = $('form', dialog).dataset.kind === 'IRP';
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
    dropTrade: (el) => confirmed(el, '한 번 더 누르면 지웁니다') && run(el, () => save({ trades: data.trades.filter((t) => t.id !== $('form', dialog).dataset.id) })),
    // 누적은 처음부터 보는 것이 기본이다. 기간을 고르면 그 해만 쌓아 본다
    sum: (el) => { view.sum = el.dataset.k; view.month = ''; if (view.sum) view.year = ''; render(); },
    flow: (el) => { view.flow = el.dataset.k; view.month = ''; view.limit = 60; render(); },
    month: (el) => { view.month = view.month === el.dataset.k ? '' : el.dataset.k; view.limit = 60; render(); }, more: () => { view.limit += 100; render(); },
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
    account: (form) => run(form, () => saveAccount(form)), trade: (form) => run(form, () => saveTrade(form)), moves: (form) => run(form, () => saveMoves(form)), calc: (form) => run(form, () => calculate(form), true), importRead: (form) => run(form, () => importRead(form), true),
    importSave: (form) => run(form, async () => { await save({ trades: [...data.trades, ...pending.fresh.map((t) => ({ ...t, id: crypto.randomUUID(), source: '파일' }))] }); pending = null; }),
  };
  document.addEventListener('click', (e) => { const el = e.target.closest('[data-do]'); if (el && !el.disabled) actions[el.dataset.do](el); });
  document.addEventListener('submit', (e) => { e.preventDefault(); forms[e.target.dataset.form]?.(e.target); });
  document.addEventListener('change', (e) => {
    const t = e.target;
    if (t.dataset.view) { view[t.dataset.view] = t.value; view.month = ''; view.limit = 60; render(); }
    if (t.dataset.type !== undefined) t.form.dataset.kind = t.value;
    if (t.dataset.map) { if (t.value === '') delete pending.found.map[t.dataset.map]; else pending.found.map[t.dataset.map] = [+t.value]; importPreview(); $('details', dialog).open = true; }
  });
  $('#refresh').onclick = refresh; $('#settings').onclick = settings;
  addEventListener('hashchange', () => { render(); scrollTo(0, 0); });
  let width = innerWidth; addEventListener('resize', () => { if (innerWidth !== width) { width = innerWidth; drawMarket(); drawGrowth(); } });
  document.addEventListener('visibilitychange', () => { if (!document.hidden && !dialog.open) refresh(); });
  if ('serviceWorker' in navigator) navigator.serviceWorker.register('sw.js').catch(() => {});
  view.year = today().slice(0, 4);
  render(); refresh();
})();
