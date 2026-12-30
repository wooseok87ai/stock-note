"""읽기만 한다. 비율과 건수만 출력한다."""
import re, sys, requests
from collections import Counter
from datetime import date, timedelta
from pathlib import Path
H = Path.home() / "StockData"
sys.path[:0] = [str(H / "app"), str(Path(__file__).parent)]
import note_sync as n, past
n.load_env(); DAILY = "/gbstock/inquiry/v1/dailyTransaction"; n.ALLOWED.add(DAILY)   # 해외주식 일별거래내역 조회
today = date.today(); pct = lambda x: f"{x*100:.2f}%"
rates = {c: n.fetch_rates(c, date(2021, 11, 1), today) for c in ("USD",)}
def daily(no, s, e):
    out = []
    while s <= e:
        t = min(e, s + timedelta(days=89))
        out += [r for p in n.ask(DAILY, {"act_no": no, "iqr_sta_dt": s.strftime("%Y%m%d"), "iqr_end_dt": t.strftime("%Y%m%d"), "act_trd_cfc_cd": "00", "iem_mlf_cd": "00001"}) for r in (p.get("Output_0") or [])]
        s = t + timedelta(days=1)
    return out
for a in n.load_conf(H)["accounts"]:
    no, rows, to, start = a["no"], [], today, date.fromisoformat(a["since"])
    while to >= start:
        s = max(start, to - timedelta(days=364))
        rows = [r for p in n.ask(n.TRADES, n.trade_body(no, s, to)) for r in (p.get("Output_0") or [])] + rows
        to = s - timedelta(days=1)
    got = past.replay(rows, n.num, n.day, n.won); end = got["days"][-1][1]
    print("==", a["name"], "검산(틀림, 맞음)", got["checks"], "분할", len(got["splits"]))
    print(" 빌린 돈 최저가 0 밑:", min(s["loan"] for _, s in got["days"]) < -1, "발행어음 최저가 0 밑:", min(s["note"] for _, s in got["days"]) < -1,
          "달러 최저가 0 밑인 날:", sum(s["fx"].get("USD", 0) < -1 for _, s in got["days"]), "주식 수가 0 밑인 날:", sum(any(q < -1e-6 for q in s["qty"].values()) for _, s in got["days"]), "/", len(got["days"]), "외화", list(end["fx"]))
    info = {}; held, cash, _ = n.fetch_assets(no, bool(a.get("overseas")), info); n.delisted(held, n.load_conf(H).get("delisted", []))
    pages = n.ask(n.ASSETS, n.asset_body(no)); head = next((p["Output_0"] for p in reversed(pages) if p.get("Output_0")), {})
    lines = [r for p in pages for r in (p.get("Output_1") or []) if n.num(r.get("itg_bnc_qty")) > 0]
    debt = sum(h["manual"] for h in held if h["qty"] < 0); usd = sum(h["qty"] for h in held if "달러" in h["name"])
    print(" 끝 값/지금: 빌린 돈", pct(end["loan"] / debt) if debt else round(end["loan"]) == 0, "달러", pct(end["fx"].get("USD", 0) / usd) if usd else "지금 0", "발행어음", Counter("있음" if "발행어음" in str(r.get("iem_nm")) else "" for r in lines)["있음"], end["note"] > 1,
          "예수금/D+2", pct(end["cash"] / n.num(head.get("nxt2_dd_dca"))) if n.num(head.get("nxt2_dd_dca")) else "D+2 0", "발행어음 끝값/지금", [pct(end["note"] / n.num(r.get("eal_amt"))) for r in lines if "발행어음" in str(r.get("iem_nm"))])
    now = Counter()
    for r in lines: now[past.key_of(r)] += n.num(r.get("itg_bnc_qty"))
    keys = {k for k in set(now) | set(end["qty"]) if not k.startswith("NHSEC") }
    print(" 종목 수량 끝=지금:", Counter("같음" if abs(now.get(k, 0) - end["qty"].get(k, 0)) < .001 else "지금만 있음" if k not in end["qty"] else "기록만 있음" if k not in now else "다름" for k in keys),
          "다른 것의 코드 모양", [re.sub(r"[A-Z]", "A", re.sub(r"\d", "9", k)) for k in keys if abs(now.get(k, 0) - end["qty"].get(k, 0)) >= .001])
    codes = {k for _, s in got["days"] for k in s["qty"]} | {x[2] for x in got["splits"]}
    first = got["days"][0][0]; books = {k: past.prices(k, first) for k in codes}
    print(" 종가 찾음", sum(bool(b) for b in books.values()), "/", len(books))
    # 거래한 가격이 기록 날짜와 그 앞 거래일 가운데 어느 날의 고가~저가에 드는가 (국내, 신용 포함)
    fit, total, ranges = Counter(), 0, {}
    for k, l in got["trades"].items():
        if not re.fullmatch(r"\d{6}", k): continue
        x = requests.get("https://fchart.stock.naver.com/sise.nhn", params={"symbol": k, "timeframe": "day", "count": 1500, "requestType": 0}, headers=past.WEB, timeout=30).text
        bars = [(f"{d[:4]}-{d[4:6]}-{d[6:]}", float(h), float(lo)) for d, h, lo in re.findall(r'data="(\d{8})\|[^|]*\|(\d+)\|(\d+)\|', x)]; days = [b[0] for b in bars]
        for when, price in l:
            if when not in days: fit["휴장일"] += 1; continue
            i = days.index(when); total += 1
            for back in range(4):
                if i >= back and bars[i-back][2] <= price <= bars[i-back][1]: fit[f"{back}거래일 전"] += 1
    print(" 거래 가격이 드는 날", dict(fit), "전체", total)
    when = past.fridays(first, today.isoformat()) + (["2026-12-29"] if first < "2026-12-29" else [])
    w = past.worth(got, when, books, rates); by = {x["date"]: x["value"] for x in w}
    print(" 오늘 추정/증권사 순자산", pct(by[today.isoformat()] / info["net"]) if info.get("net") else "-", "| 어림 비율 최대", pct(max(x["guess"] for x in w)), "5% 넘는 주", sum(x["guess"] > .05 for x in w), "/", len(w), "| 음수인 주", sum(x["value"] < 0 for x in w))
    if a["name"] == "일반계좌" and len(sys.argv) > 1: print(" 12-29 추정/알려진 값", pct(by["2026-12-29"] / float(sys.argv[1])))
    # 해외 일별거래내역의 외화 잔액과 견줌
    try:
        fr = daily(no, date.fromisoformat(first), today) if end["fx"] else []
        print(" 해외 일별거래", len(fr), Counter(str(r.get("cur_cd_nm")) for r in fr), "환율 적힘", sum(n.num(r.get("aly_xcg_rt")) > 0 for r in fr), "외화예수금 적힘", sum(n.num(r.get("trd_af_fc_dca")) > 0 for r in fr), "코드 모양", Counter(re.sub(r"[A-Z]", "A", re.sub(r"\d", "9", str(r.get("oss_iem_cd") or ""))) for r in fr).most_common(4))
        last = {n.day(r.get("trd_dt")): n.num(r.get("trd_af_fc_dca")) for r in fr if str(r.get("cur_cd_nm")).strip() in ("USD", "미국달러", "달러")}
        mine = dict(got["days"]); print(" 달러 하루 끝 잔액이 같은 날", sum(abs(mine[d]["fx"].get("USD", 0) - v) < .05 for d, v in last.items() if d in mine), "/", len(last))
    except Exception as e: print(" 해외 일별거래 실패", type(e).__name__, str(e).replace(no, "****")[:120])
