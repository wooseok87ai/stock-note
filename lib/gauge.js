// 자동매매 기록의 시세 줄을 읽어, 지금 가격이 기준선 사이 어디에 있는지 계산한다.
(function (root, make) { if (typeof module === 'object') module.exports = make(); else root.Gauge = make(); })(globalThis, () => {
  const num = (s) => +s.replace(/,/g, '');
  const NAMES = { 1: '사는', 0: '그대로 두는', '-1': '파는' };
  // 규칙은 매매 프로그램과 같다. 선 두 개로 사고파는 것(반도체)과, 두 평균의 순서까지 보는 것(나스닥, S&P500)
  function read(line) {
    const now = /^[A-Z]+ ([\d.,]+)달러/.exec(line), buy = /사는 선 ([\d.,]+)달러/.exec(line), sell = /파는 선 ([\d.,]+)달러/.exec(line), avg = [...line.matchAll(/(\d+)일 평균 ([\d.,]+)달러/g)];
    if (!now) return null;
    const price = num(now[1]);
    let marks, cuts, note = '';               // cuts: [경계 가격, 그 위쪽 구간], 첫 칸은 맨 아래 구간
    if (buy && sell) {
      marks = [['매도 기준가', num(sell[1])], ['매수 기준가', num(buy[1])]];
      cuts = [[-Infinity, -1], [marks[0][1], 0], [marks[1][1], 1]];
    } else if (avg.length === 2) {
      const [short, long] = avg.map((m) => num(m[2]));
      // 짧은 평균이 기준가다. 두 평균의 순서에 따라 매수 기준가이거나 매도 기준가이고, 나머지 하나는 지금 정해지지 않는다
      marks = short === long ? [] : [[short > long ? '매수 기준가' : '매도 기준가', short]];
      cuts = short > long ? [[-Infinity, 0], [short, 1]] : short < long ? [[-Infinity, -1], [short, 0]] : [[-Infinity, 0]];
      const a = `${avg[0][1]}일 평균(${avg[0][2]})`, b = `${avg[1][1]}일 평균(${avg[1][2]})`;
      note = short > long ? `매도 기준가는 지금 없습니다. ${a}이 ${b} 아래로 내려가면 생깁니다.` : `매수 기준가는 지금 없습니다. ${a}이 ${b} 위로 올라오면 생깁니다.`;
    } else return null;
    marks.sort((a, b) => a[1] - b[1]);
    // 막대 폭은 적어도 현재가의 위아래 6%라서, 기준가까지의 거리를 묶음끼리 견줄 수 있다
    const all = [price, ...marks.map((m) => m[1])], lo = Math.min(...all, price * 0.94), hi = Math.max(...all, price * 1.06), room = (hi - lo) * 0.12, from = lo - room, span = hi - lo + 2 * room;
    const at = (v) => (Math.min(Math.max((v - from) / span, 0), 1)) * 100;
    const zones = cuts.map(([v, z], i) => { const a = at(v), b = i + 1 < cuts.length ? at(cuts[i + 1][0]) : 100; 
      // 글자가 선이나 지금 가격 표시에 가리지 않게, 구간 안에서 가장 넓은 빈 곳에 둔다
      const stops = [a, ...all.map(at).filter((p) => p > a && p < b).sort((p, q) => p - q), b], gaps = stops.slice(1).map((p, k) => [stops[k], p]), [from_, to] = gaps.reduce((m, g) => (g[1] - g[0] > m[1] - m[0] ? g : m));
      return { zone: NAMES[z], left: a, width: b - a, text: from_, room: to - from_ }; });
    const here = cuts.reduce((n, [v], i) => (price > v ? i : n), 0), next = [];
    if (here + 1 < cuts.length) next.push({ zone: NAMES[cuts[here + 1][1]], move: cuts[here + 1][0] / price - 1 });
    if (here > 0) next.push({ zone: NAMES[cuts[here - 1][1]], move: cuts[here][0] / price - 1 });
    return { price, at: at(price), marks: marks.map(([name, value]) => ({ name, value, at: at(value) })), zones, zone: NAMES[cuts[here][1]], next, note, vol: /20일 변동성 ([\d.]+%)/.exec(line)?.[1] || '' };
  }
  // 이름표 폭(%)만큼 떨어뜨려 겹치지 않게 놓는다
  function spread(centers, width) {
    const out = centers.map((c) => Math.min(Math.max(c - width / 2, 0), 100 - width));
    for (let i = 1; i < out.length; i++) out[i] = Math.max(out[i], out[i - 1] + width);
    for (let i = out.length - 1, end = 100 - width; i >= 0; i--, end -= width) out[i] = Math.min(out[i], end);
    return out;
  }
  return { read, spread };
});
