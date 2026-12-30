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
  const api = { path };
  if (typeof module !== 'undefined' && module.exports) module.exports = api; else root.Curve = api;
})(typeof window !== 'undefined' ? window : globalThis);
