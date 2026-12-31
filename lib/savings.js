// 부부 가계부가 내보내는 자료에서 예적금만 골라 쓴다. 화면(app.js)과 시험(test/)이 같은 파일을 쓴다.
(function (root) {
  const OWNERS = ['나', '아내', '공동'], BOTH = /공동|부부|함께/;
  const num = (v) => (Number.isFinite(+v) ? +v : 0), text = (v) => String(v ?? '').trim();
  // 생활비 같은 나머지는 버리고 이 기기에도 남기지 않는다
  function pick(d) {
    const items = (d.savings || []).map((x) => ({ name: text(x.name), kind: text(x.kind), owner: text(x.owner), rate: Number.isFinite(x.rate) ? x.rate : null, balance: num(x.balance), target: num(x.target) })).filter((x) => x.name);
    const people = [...new Set([...(d.users || []).map((u) => text(u.name)), ...items.map((x) => x.owner)])].filter((n) => n && !BOTH.test(n));
    return { at: text(d.generatedAt), people, items };
  }
  // 가계부에 적힌 이름을 나, 아내, 공동으로 바꾼다. me는 가계부에서 쓰는 내 이름
  const ownerOf = (name, me) => (!name || BOTH.test(name) ? '공동' : name === me ? '나' : '아내');
  const api = { OWNERS, pick, ownerOf };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  else root.Savings = api;
})(typeof self !== 'undefined' ? self : this);
