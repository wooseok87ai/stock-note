"""거래내역을 처음부터 다시 따라가 과거의 순자산을 추정한다. note_sync.py가 부른다. 조회만 하고, 금액은 출력하지 않는다.

원화 예수금과 외화 예수금은 증권사가 거래마다 적어 준 "거래 뒤 예수금"을 쓰고, 주식 수와 신용으로 빌린 돈은 거래를 더하고 빼서 구한다.
주식 가격은 그날 종가(네이버, 야후), 환율은 유럽중앙은행 고시 환율이다. 실제 기록이 아니라 추정이다.
거래 날짜가 결제일이라 사고판 것은 이틀쯤 늦게 반영된다. 돈과 주식이 같은 날 바뀌므로 순자산에는 거의 영향이 없다.
"""
from __future__ import annotations

import bisect
import re
from datetime import date, timedelta

import requests

WEB = {"User-Agent": "Mozilla/5.0"}
IN, OUT = "매수|입고|유상주", "매도|출고"


def label_of(r: dict) -> str:
    return re.sub(r"\s", "", str(r.get("sps_cd_krl_anm") or ""))


def key_of(r: dict) -> str:
    s = str(r.get("iem_cd") or "").strip().upper()
    s = s[3:9] if re.fullmatch(r"KR[0-9A-Z]{10}", s) else s
    return s[1:] if re.fullmatch(r"A[0-9][0-9A-Z]{5}", s) else s


def fx_ends(rows: list[dict], num, day) -> dict[str, float]:
    """해외주식 일별거래내역에서 날짜마다 마지막으로 적힌 달러 예수금."""
    mine = [r for r in rows if str(r.get("cur_cd_nm") or "").strip().upper() in ("USD", "미국달러", "달러")]
    return {day(r.get("trd_dt")): num(r.get("trd_af_fc_dca")) for r in sorted(mine, key=lambda r: (str(r.get("trd_dt")), num(r.get("trd_sno"))))}


def replay(rows: list[dict], num, day, won, ends: dict[str, float] | None = None, rate=lambda d: 0) -> dict:
    """날짜별로 하루가 끝났을 때의 모습. days: [(날짜, {cash, note, loan, fx:{통화:돈}, qty:{종목:수}})], splits: [(날짜, 옛 종목, 새 종목, 비율)]"""
    days, splits, trades, checks = [], [], {}, {"cash": [0, 0], "qty": [0, 0], "loan": [0, 0]}
    cash, note, loan, fx, qty, out, lots = 0.0, 0.0, 0.0, {}, {}, [], {}
    first, came = True, []
    for r in rows:
        text, when = label_of(r), day(r.get("trd_dt"))
        q, price, m, after = (num(r.get(k)) for k in ("trd_qty", "trd_uit_pr", "trd_amt", "trd_af_dca"))
        cost, paid, k = num(r.get("trd_orn_fee")) + num(r.get("tax_sum")), num(r.get("int_amt")) + num(r.get("rvb_odu_fee")), key_of(r)
        home, cur = won(r.get("cur_cd")), str(r.get("cur_cd") or "").strip().upper().replace("CNH", "CNY")
        if re.search("취소|정정", text):
            continue
        moved = None
        if home:
            moved, cash = after - cash, after
        elif re.search("외화매[수도]", text):
            if per := rate(when):              # 환전 줄의 거래금액은 원화다
                fx[cur] = fx.get(cur, 0) + (m if "매수" in text else -m) / per
            cash = after                        # 환전한 줄에는 원화 예수금이 적혀 있다
        elif re.search("매수|출금", text):
            fx[cur] = fx.get(cur, 0) - m
        elif re.search("매도|입금|이용료|배당|환급|대금", text):
            fx[cur] = fx.get(cur, 0) + m - (cost if "매도" not in text else 0)
        if "발행어음" in text:
            note += m if "매수" in text else -(m - paid)
        elif "현금상환" in text:
            loan -= q * price or m - paid       # 거래금액에는 이자가 들어 있다
        elif q and re.search(f"{IN}|{OUT}", text) and not re.search("대여|신주인수권|청약", text):
            sign = 1 if re.search(IN, text) else -1
            if "신용" in text and moved is not None:
                if sign > 0:
                    loan += m
                    lots.setdefault(k, set()).add(round(price))
                else:
                    back = m - cost - paid - moved
                    loan -= back
                    checks["loan"][any(abs(back / q - p) < 1 for p in lots.get(k, ()))] += 1
            if re.search("액면|병합|분할", text):
                name = str(r.get("iem_nm") or "").strip()
                (came if sign > 0 else out).append((when, k, name, q))
            qty[k] = qty.get(k, 0) + sign * q
            if "신용" not in text:
                checks["qty"][abs(qty[k] - num(r.get("trd_af_bnc_qty"))) < 0.001] += 1
            if price:
                trades.setdefault(k, []).append((when, price, not re.search("액면|병합|분할|입고|출고", text)))
        if home and not first and moved is not None and "신용" not in text:
            checks["cash"][abs(abs(moved) - m) <= cost + paid + 2] += 1
        first = first and not home
        if ends and when in ends:
            fx["USD"] = ends[when]
        state = {"cash": cash, "note": note, "loan": loan, "fx": dict(fx), "qty": {a: b for a, b in qty.items() if abs(b) > 1e-6}}
        if days and days[-1][0] == when:
            days[-1] = (when, state)
        else:
            days.append((when, state))
    for when, k, name, q in came:              # 이름이 바뀌었으면 그날 나간 것이 하나뿐일 때만 같은 종목으로 본다
        same = [x for x in out if x[0] == when]
        if old := next((x for x in same if x[1] == k or x[2] == name), same[0] if len(same) == 1 else None):
            out.remove(old)
            splits.append((when, old[1], k, q / old[3]))
    return {"days": days, "splits": splits, "trades": trades, "checks": checks}


# ---------------------------------------------------------------- 그날의 가격

def krx(code: str) -> dict[str, float]:
    res = requests.get("https://fchart.stock.naver.com/sise.nhn", params={"symbol": code, "timeframe": "day", "count": 1500, "requestType": 0}, headers=WEB, timeout=30)
    res.raise_for_status()
    return {f"{d[:4]}-{d[4:6]}-{d[6:]}": float(c) for d, c in re.findall(r'data="(\d{8})\|[^|]*\|[^|]*\|[^|]*\|(\d+)\|', res.text)}


def gold(code: str, start: str) -> dict[str, float]:
    out, page = {}, 1
    while page < 60:
        res = requests.get(f"https://api.stock.naver.com/marketindex/metals/{code}/prices", params={"page": page, "pageSize": 60}, headers=WEB, timeout=30)
        res.raise_for_status()
        rows = res.json()
        out |= {r["localTradedAt"][:10]: float(r["closePrice"].replace(",", "")) for r in rows}
        if not rows or min(out) < start:
            break
        page += 1
    return out


def ticker(isin: str) -> str:
    if len(isin) < 9:
        return isin
    res = requests.get("https://query1.finance.yahoo.com/v1/finance/search", params={"q": isin, "quotesCount": 1, "newsCount": 0}, headers=WEB, timeout=30)
    res.raise_for_status()
    return next((q["symbol"] for q in res.json().get("quotes", [])), "")


def world(symbol: str, start: str) -> tuple[dict[str, float], list]:
    """미국 등 해외 종목의 종가와 분할·병합 [(날짜, 1주가 몇 주로)]. 종가는 그 뒤의 분할·병합까지 반영한 값이고 배당은 빼지 않았다."""
    t0 = int((date.fromisoformat(start) - date(1970, 1, 1)).days * 86400)
    res = requests.get(f"https://query1.finance.yahoo.com/v8/finance/chart/{symbol}", params={"period1": t0, "period2": 4102444800, "interval": "1d", "events": "split"}, headers=WEB, timeout=30)
    res.raise_for_status()
    got = res.json()["chart"]["result"][0]
    shift = got["meta"].get("gmtoffset", 0)
    on = lambda s: (date(1970, 1, 1) + timedelta(days=(s + shift) // 86400)).isoformat()
    cuts = [(on(x["date"]), x["numerator"] / x["denominator"]) for x in got.get("events", {}).get("splits", {}).values()]
    return {on(s): c for s, c in zip(got.get("timestamp", []), got["indicators"]["quote"][0]["close"]) if c}, cuts


def prices(code: str, start: str, known: str = "") -> tuple[dict[str, float], list]:
    """종목 하나의 날짜별 종가와 분할·병합. 찾지 못하면 비어 있다."""
    try:
        if re.fullmatch(r"[0-9][0-9A-Z]{5}", code):
            return krx(code), []
        if re.fullmatch(r"M\d{8}", code):
            return gold("M04020000", start), []      # 100g짜리도 1g 값은 거의 같다
        name = known or ticker(code)
        return world(name, start) if name else ({}, [])
    except (requests.RequestException, ValueError, KeyError, TypeError, IndexError, ZeroDivisionError):
        return {}, []


def near(book: dict[str, float], keys: list[str], when: str, days: int = 14):
    """when이나 그 앞 며칠 안의 값. 없으면 None."""
    i = bisect.bisect_right(keys, when) - 1
    return book[keys[i]] if i >= 0 and (date.fromisoformat(when) - date.fromisoformat(keys[i])).days <= days else None


def fridays(start: str, end: str) -> list[str]:
    """금요일과 달의 마지막 날."""
    out, d, last = [], date.fromisoformat(start), date.fromisoformat(end)
    while d <= last:
        if d.weekday() == 4 or (d + timedelta(days=1)).day == 1 or d == last:
            out.append(d.isoformat())
        d += timedelta(days=1)
    return out


def chain(got: dict, k: str, d: str) -> tuple[str, float, list[str]]:
    """d에 가진 종목 k가 거래 기록의 분할·병합을 거쳐 지금 어떤 종목 몇 주인지. 마지막 값은 그 분할·병합의 날짜."""
    last, ratio, dates = k, 1.0, []
    for at, old, new, r in got["splits"]:
        if old == last:
            dates.append(at)
            last, ratio = new, ratio * (r if at > d else 1)
    return last, ratio, dates


def undo(cuts: list, dates: list[str], d: str) -> float:
    """d의 종가를 그때 실제로 거래된 값으로 되돌리는 비율. 거래 기록에 있는 분할·병합은 주식 수를 맞추므로 여기서는 뺀다."""
    out = 1.0
    for at, r in cuts:
        if at > d and not any(abs((date.fromisoformat(at) - date.fromisoformat(x)).days) <= 30 for x in dates):
            out *= r
    return out


def close_at(got: dict, books: dict, cuts: dict, keys: dict, k: str, d: str) -> float | None:
    """d에 가진 종목 k 1주(그때의 주식 수 기준)의 종가."""
    last, ratio, dates = chain(got, k, d)
    p = near(books.get(last, {}), keys.get(last, []), d)
    return None if p is None else p * ratio * undo(cuts.get(last, []), dates, d)


def drift(got: dict, books: dict, cuts: dict, keys: dict, k: str, d: str) -> float:
    """가장 최근에 사고판 가격이 그날 종가와 크게 다르면(0.6배 밑이나 1.7배 위) 그 비율, 아니면 1. 시세 쪽이 나중의 병합을 잘못 반영한 것이라 거래한 가격에 맞춘다."""
    done = [(at, x) for at, x, real in got["trades"].get(k, []) if real and at <= d]
    if not done:
        return 1.0
    p = close_at(got, books, cuts, keys, k, done[-1][0])
    r = done[-1][1] / p if p else 1.0
    return 1.0 if 0.6 < r < 1.7 else r


def worth(got: dict, when: list[str], books: dict[str, dict], rates: dict[str, dict], cuts: dict[str, list] | None = None) -> list[dict]:
    """날짜마다의 순자산. guess는 종가를 몰라 거래한 가격으로 대신한 금액의 비율, moved는 거래한 가격에 맞춰 시세를 고친 종목들."""
    keys, names, out = {k: sorted(v) for k, v in books.items()}, [d for d, _ in got["days"]], []
    cuts = cuts or {}
    fxkeys = {c: sorted(v) for c, v in rates.items()}
    for d in when:
        i = bisect.bisect_right(names, d) - 1
        if i < 0:
            continue
        s, stock, guess, bad, moved = got["days"][i][1], 0.0, 0.0, 0, []
        for k, q in s["qty"].items():
            p = close_at(got, books, cuts, keys, k, d)
            foreign = not re.fullmatch(r"[0-9][0-9A-Z]{5}|M\d{8}", k)
            rate = near(rates.get("USD", {}), fxkeys.get("USD", []), d) if foreign else 1
            if p is not None:
                r = drift(got, books, cuts, keys, k, d)
                p *= r
                moved += [k] if r != 1 else []
            else:
                past = [x for at, x, _ in got["trades"].get(k, []) if at <= d]
                p = past[-1] if past else 0
                guess += q * p * (rate or 0)
            bad += q < -1e-6
            stock += q * p * (rate or 0)
        money = sum(v * (near(rates.get(c, {}), fxkeys.get(c, []), d) or 0) for c, v in s["fx"].items())
        out.append({"date": d, "value": s["cash"] + s["note"] + stock + money - s["loan"], "guess": guess / stock if stock else 0, "bad": bad, "moved": moved})
    return out
