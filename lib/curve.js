// 그래프의 부드러운 곡선. 화면(app.js)과 시험(test/)이 같은 파일을 쓴다.
// 점을 모두 지나고, 두 점 사이에서는 그 두 값보다 높거나 낮아지지 않는다(단조 3차 곡선).
(function (root) {
  function slopes(p) {
    const n = p.length, h = [], d = [], m = [];
    for (let i = 0; i < n - 1; i++) { h.push(p[i + 1][0] - p[i][0]); d.push(h[i] > 0 ? (p[i + 1][1] - p[i][1]) / h[i] : 0); }
    for (let i = 0; i < n; i++) {
      if (i === 0 || i === n - 1) m.push(d[i ? n - 2 : 0] || 0);
      else if (d[i - 1] * d[i] <= 0) m.push(0);                 // 꼭대기와 바닥에서는 평평하게
      else { const a = 2 * h[i] + h[i - 1], b = h[i] + 2 * h[i - 1]; m.push((a + b) / (a / d[i - 1] + b / d[i])); }
    }
    return m;
  }
  const f = (v) => +v.toFixed(2);
  // points: [[x, y], …], x는 작은 것부터
  function path(points) {
    if (!points.length) return '';
    const m = slopes(points); let out = `M${f(points[0][0])} ${f(points[0][1])}`;
    for (let i = 1; i < points.length; i++) {
      const [x0, y0] = points[i - 1], [x1, y1] = points[i], t = (x1 - x0) / 3;
      out += `C${f(x0 + t)} ${f(y0 + m[i - 1] * t)} ${f(x1 - t)} ${f(y1 - m[i] * t)} ${f(x1)} ${f(y1)}`;
    }
    return out;
  }
  // 점이 촘촘하면 계단처럼 보이므로 기간마다 마지막 값만 남긴다. 처음과 끝 점은 그대로 둔다.
  // list: [{date, value}] 날짜순. carry: 기록이 없는 기간은 앞 값이 이어진 것으로 본다(누적 손익). 아니면 건너뛴다(순자산 기록)
  function thin(list, carry) {
    const iso = (t) => new Date(t).toISOString().slice(0, 10), DAY = 864e5;
    const from = list.length ? Date.parse(list[0].date) : 0, to = list.length ? Date.parse(list[list.length - 1].date) : 0, days = (to - from) / DAY;
    const [unit, months, step] = days > 1100 ? ['석 달마다', 3] : days > 200 ? ['달마다', 1] : days > 100 ? ['두 주마다', 0, 14] : days > 45 ? ['한 주마다', 0, 7] : ['', 0, 0];
    const mark = (x, was) => ({ date: x.date, value: x.value, diff: was ? x.value - was.value : 0, ...(x.guess ? { guess: true } : {}), ...(Number.isFinite(x.base) ? { base: x.base } : {}) });
    if (!unit || list.length < 3) return { unit: '', list: list.map((x, i) => mark(x, list[i - 1])) };
    const ends = [];
    if (months) { const d = new Date(from); for (let y = d.getUTCFullYear(), m = Math.floor(d.getUTCMonth() / months) * months + months; ; m += months) { const e = Date.UTC(y, m, 0); if (e >= to) break; if (e > from) ends.push(e); } }
    else for (let e = to - step * DAY; e > from; e -= step * DAY) ends.unshift(e);
    const out = [list[0]]; let i = 0;
    for (const e of ends) {
      const day = iso(e), was = i; while (i + 1 < list.length && list[i + 1].date <= day) i++;
      if (carry) out.push({ date: day, value: list[i].value }); else if (i > was) out.push(list[i]);
    }
    if (out[out.length - 1].date !== list[list.length - 1].date) out.push(list[list.length - 1]);
    return { unit, list: out.map((x, k) => mark(x, out[k - 1])) };
  }
  const api = { path, thin };
  if (typeof module !== 'undefined' && module.exports) module.exports = api; else root.Curve = api;
})(typeof window !== 'undefined' ? window : globalThis);
