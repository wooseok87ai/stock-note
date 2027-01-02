"""나무증권의 거래내역과 잔고, 모의투자 결과를 읽어 내 구글 시트에 적는다. 조회만 하며 주문 기능은 없다.

    python note_sync.py setup      시트 주소와 키를 저장하고 계좌 이름을 정한다
    python note_sync.py run        지금 읽어서 보낸다
    python note_sync.py name 06 추가저축    가운데 번호가 06인 계좌를 이 이름으로 더한다
    python note_sync.py add        계좌 목록에 안 나오는 내 계좌를 번호로 조회해 보고, 읽히면 더한다
    python note_sync.py link       증권사 API에 새로 보이는 계좌를 번호 대신 순서로 보여 준다
    python note_sync.py link 1 연금저축1 2027-06-30    1번 계좌를 앱의 그 계좌에 잇는다. 날짜까지의 거래는 파일로 넣은 것을 그대로 둔다
    python note_sync.py check      계좌마다 무엇이 읽히는지 살펴본다 (보내지 않으며, 금액과 계좌번호는 가린다)
    python note_sync.py auto-on    매일 저녁 모의투자가 끝나면 자동으로 보낸다 (Mac)
    python note_sync.py auto-off   자동 실행 해제

계좌번호는 이 Mac의 ~/StockData/note.json에만 저장하고, 시트에는 정한 계좌 이름만 보낸다.
"""
from __future__ import annotations

import argparse
import getpass
import importlib
import json
import os
import plistlib
import re
import sqlite3
import subprocess
import sys
import time
from datetime import date, datetime, timedelta
from pathlib import Path

import requests
from nhplug import NhplugError, call, load_env, status_of

HOME = Path.home() / "StockData"
AGENT = "local.stockdata.note"
TRADES, ASSETS, BALANCE = "/common/inquiry/v1/totalTransaction", "/krstock/inquiry/v1/assetStatus", "/krstock/inquiry/v1/balance"
OVERSEAS, DAILY, MARGIN = "/gbstock/inquiry/v1/balance", "/gbstock/inquiry/v1/dailyTransaction", "/gbstock/inquiry/v1/margin"
# 이 프로그램이 부를 수 있는 주소는 아래의 조회용뿐이다.
ALLOWED = {"/n2/acctinfo", TRADES, ASSETS, BALANCE, OVERSEAS, DAILY, MARGIN}
NATIONS = {"200": ("미국", "USD"), "070": ("일본", "JPY"), "120": ("홍콩", "HKD"), "160": ("상해", "CNY"), "170": ("심천", "CNY")}
CURRENCIES = {"USD": "달러", "JPY": "엔", "HKD": "홍콩달러", "CNY": "위안", "EUR": "유로", "GBP": "파운드"}
FX_URL = "https://api.frankfurter.dev/v1/{0}..{1}"      # 유럽중앙은행 고시 환율. 통화와 날짜만 보낸다
READ_VERSION = 7           # 거래를 읽는 방법이 바뀌면 올린다. 한 번은 처음 날짜부터 다시 읽는다
DEBT = "신용으로 빌린 돈"    # 앱(app.js)은 수량이 음수인 줄을 빚으로 본다
PAST_VERSION = 1           # 과거 순자산을 추정하는 방법이 바뀌면 올린다. 한 번 계산하면 past.json에 두고 다시 쓴다
OVERLAP_DAYS = 14          # 늦게 확정되는 거래를 위해 최근 2주는 매번 다시 읽는다
KOSPI = "069500"


class SyncError(Exception):
    pass


def ask(path: str, body: dict) -> list[dict]:
    """연속조회를 끝까지 따라가 응답을 모두 모은다."""
    if path not in ALLOWED:
        raise SyncError(f"허용하지 않은 주소입니다: {path}")
    pages, cts, flag, seen = [], None, None, set()
    while True:
        for attempt in range(4):
            try:
                data, meta = call(path, body, cts=cts, cts_flag=flag, want_meta=True)
                break
            except NhplugError as e:
                if e.category not in ("rate_limit", "network") or attempt == 3:
                    raise
                time.sleep(max(2 ** attempt, (e.retry_after_ms or 0) / 1000))
        pages.append(data)
        if not meta.has_next or meta.cts in seen or len(pages) > 300:
            return pages
        seen.add(meta.cts)
        cts, flag = meta.cts, meta.cts_flag


def num(v) -> float:
    try:
        return float(str(v or 0).replace(",", "").strip() or 0)
    except ValueError:
        return 0.0


def tidy(v: float):
    return int(v) if v == int(v) else round(v, 6)


def day(v) -> str:
    s = str(v or "").strip()
    return f"{s[:4]}-{s[4:6]}-{s[6:]}" if re.fullmatch(r"(19|20)\d{6}", s) else ""


def code_of(v) -> str:
    s = str(v or "").strip().upper()
    if re.fullmatch(r"KR[0-9A-Z]{10}", s):
        s = s[3:9]
    if re.fullmatch(r"A[0-9][0-9A-Z]{5}", s):
        s = s[1:]
    return s if re.fullmatch(r"[0-9][0-9A-Z]{5}", s) else ""


def won(v) -> bool:
    return str(v or "").strip().upper() in ("", "KRW", "000", "원", "원화")


def masked(no: str) -> str:
    """여러 계좌의 끝자리가 같을 수 있어, 상품을 나타내는 가운데 두 자리만 보이게 한다."""
    return f"{'*' * 3}-{no[3:5]}-{'*' * max(0, len(no) - 5)}"


def kind(text) -> str:
    """lib/importer.js의 kind와 같은 규칙."""
    s = re.sub(r"\s", "", str(text or ""))
    for pattern, name in (("취소|정정|거부", ""), ("배당|분배금", "배당"), ("이용료|이자", "이자"), ("매도", "매도"), ("매수", "매수"),
                          ("입고", "입고"), ("출고", "출고"), ("출금|송금|이체출", "출금"), ("입금|이체입", "입금")):
        if re.search(pattern, s):
            return name
    return "기타"


def owed(text) -> bool:
    """받은 이자가 아니라 빌린 돈에 낸 이자나 이용료인지. lib/importer.js의 owed와 같은 규칙."""
    return bool(re.search("(신용|융자|대출|대주|미수|연체).*이자|연체료|(이용료|수수료)출금", re.sub(r"\s", "", str(text or ""))))


def translate(r: dict) -> dict | None:
    """나무증권 적요(2026-12-27 실제 계좌에서 확인) 가운데 이름만 보면 잘못 읽히는 것을 바로잡는다. 손익과 상관없으면 None."""
    text = re.sub(r"\s", "", str(r.get("sps_cd_krl_anm") or ""))
    interest = {**r, "iem_nm": "", "iem_cd": "", "trd_qty": 0, "trd_uit_pr": 0, "trd_amt": 0}
    if "발행어음" in text:                     # 남는 현금이 날마다 드나드는 것이라 받은 이자만 남긴다
        return {**interest, "sps_cd_krl_anm": "이자"} if "매도" in text and num(r.get("int_amt")) else None
    if "현금상환" in text:                     # 신용으로 산 것을 돈으로 갚음. 주식은 그대로이고 이자만 나간다
        return {**interest, "sps_cd_krl_anm": "신용이자"} if num(r.get("int_amt")) else None
    if re.search("대여(상환)?[입출]고", text):    # 빌려준 주식도 여전히 내 것이다
        return None
    if re.search("(대여|기여)수수료입금|환급", text):
        return {**r, "sps_cd_krl_anm": "이자"}
    if "단수주매각대금" in text:
        return {**r, "sps_cd_krl_anm": "배당"}
    if text == "유상주":
        return {**r, "sps_cd_krl_anm": "입고"}
    if re.search("환불금|지원금", text):
        return {**r, "sps_cd_krl_anm": "입금", "label": text}
    return r


def settle_moves(trades: list[dict]) -> list[dict]:
    """같은 날 나갔다 그대로 들어온 주식은 지우고, 액면병합과 분할은 그 전 거래의 수량과 단가를 새 주식 수에 맞춘다."""
    gone, ratios = set(), []
    for i, a in enumerate(trades):
        if a["type"] != "출고":
            continue
        for j, b in enumerate(trades):
            if j in gone or b["type"] != "입고" or (a["date"], a.get("cur"), a["split"]) != (b["date"], b.get("cur"), b["split"]) or a["name"] != b["name"]:
                continue
            if a["split"]:
                ratios.append((a["date"], a["name"], b["qty"] / a["qty"]))
            elif a["qty"] != b["qty"]:
                continue
            gone |= {i, j}
            break
    out = []
    for i, t in enumerate(trades):
        if i in gone:
            continue
        credit, t = t.get("credit"), {k: v for k, v in t.items() if k not in ("split", "credit")}
        for when, name, ratio in ratios:
            if t["name"] == name and t["date"] < when and t["qty"]:
                t["qty"], t["price"] = tidy(t["qty"] * ratio), tidy(t["price"] / ratio)
        if credit and t["code"]:
            t["name"] += " (신용)"               # 보유 종목과 같은 표시. 코드로 묶으므로 손익 계산은 그대로다
        out.append(t)
    return out


def parse_trades(rows: list[dict]) -> tuple[list[dict], int]:
    """거래 목록과 모르는 통화여서 뺀 건수. 외화 거래에는 cur를 붙여 둔다. 상대방 이름과 계좌 표시는 읽지 않는다."""
    out, unknown = [], 0
    for r in (translate(r) for r in rows):
        if r is None:
            continue
        text, cur = r.get("sps_cd_krl_anm"), "" if won(r.get("cur_cd")) else str(r.get("cur_cd")).strip().upper().replace("CNH", "CNY")
        when, what = day(r.get("ral_trd_dt")) or day(r.get("trd_dt")), "이자" if owed(text) else kind(text)
        if not when or not what:
            continue
        if what in ("매수", "매도") and not str(r.get("iem_nm") or "").strip() and not str(r.get("iem_cd") or "").strip() or re.search("환전|외화매[수도]", str(text or "")):
            continue                            # 돈을 바꾼 것은 종목을 사고판 것이 아니다
        if cur and cur not in CURRENCIES:
            unknown += 1
            continue
        qty, price, amount = num(r.get("trd_qty")), num(r.get("trd_uit_pr")), num(r.get("trd_amt"))
        stock = what in ("매수", "매도", "입고", "출고")
        if (cur or "신용" in str(text)) and stock and qty * price > 0:
            amount = qty * price                # 외화 거래와 신용 매매의 거래금액은 무엇을 뺀 값인지 문서에 없어 단가로 구한다
        if stock and qty <= 0 or not stock and not amount and not num(r.get("int_amt")):
            continue
        named = stock or what == "배당"
        # 입출금은 상대방 이름 대신 "이체입금", "대체출금" 같은 증권사의 종류 이름만 남긴다. 앱이 계좌 사이 이동을 가려낸다
        label = re.sub(r"\s|\d{4,}", "", str(r.get("label") or text or "")) if what in ("입금", "출금") else ""
        paid = num(r.get("int_amt")) + num(r.get("rvb_odu_fee")) if what == "매도" else 0      # 신용으로 산 것을 팔 때 낸 이자
        # 상해 종목 600519처럼 한국 코드와 모양이 같은 것이 있어, 해외 종목은 코드 없이 이름으로 묶는다
        out.append({"date": when, "type": what, "code": code_of(r.get("iem_cd")) if named and not cur else "",
                    "name": str(r.get("iem_nm") or "").strip() if named else label,
                    "qty": tidy(qty) if stock else 0, "price": tidy(price) if stock else 0,
                    "amount": tidy((-1 if owed(text) else 1) * (abs(amount) or (qty * price if stock else abs(num(r.get("int_amt")))))),
                    "fee": tidy(num(r.get("trd_orn_fee")) + paid), "tax": tidy(num(r.get("tax_sum"))), **({"cur": cur} if cur else {}),
                    "split": bool(re.search("액면|병합|분할", str(text))), "credit": stock and bool(re.search("신용|융자", str(text)))})
    return out, unknown


def fetch_rates(cur: str, start: date, end: date) -> dict[str, float]:
    """1외화가 몇 원인지 날짜별로. 주말과 휴일은 빠져 있다. 긴 기간은 주 단위로 줄어들 수 있어 1년씩 나눠 받는다."""
    out = {}
    while start <= end:
        to = min(end, start + timedelta(days=360))
        try:
            res = requests.get(FX_URL.format(start, to), params={"base": cur, "symbols": "KRW"}, timeout=30)
            res.raise_for_status()
            out |= {d: float(v["KRW"]) for d, v in res.json()["rates"].items()}
        except (requests.RequestException, ValueError, KeyError, TypeError, AttributeError) as e:
            raise SyncError(f"환율을 받지 못했습니다 ({type(e).__name__}). 다음에 다시 시도합니다") from None
        start = to + timedelta(days=1)
    return out


def in_won(t: dict) -> set[str]:
    """외화 거래의 세금과 수수료가 이미 원화로 적혀 있는지. 외화라면 있을 수 없을 만큼 크면 원화로 본다."""
    base, trade = abs(t["amount"]), t["type"] in ("매수", "매도")
    return {k for k, limit in (("tax", 0.01 if trade else 0.5), ("fee", 0.05 if trade else 0.5)) if base and t[k] > base * limit}


def to_won(trades: list[dict], home: Path) -> list[dict]:
    """외화 거래를 그날 환율의 원화로 바꾼다. 한 번 쓴 환율은 저장해, 다시 읽어도 금액이 바뀌지 않게 한다."""
    path = home / "fx.json"
    try:
        saved = json.loads(path.read_text(encoding="utf-8"))
    except (FileNotFoundError, ValueError):
        saved = {}
    need: dict[str, set] = {}
    for t in trades:
        if t.get("cur") and t["date"] not in saved.get(t["cur"], {}):
            need.setdefault(t["cur"], set()).add(t["date"])
    for cur, days in need.items():
        rates = fetch_rates(cur, date.fromisoformat(min(days)) - timedelta(days=10), date.fromisoformat(max(days)))
        for d in days:
            near = max((x for x in rates if x <= d), default="")
            if not near or date.fromisoformat(d) - date.fromisoformat(near) > timedelta(days=10):
                raise SyncError(f"{d}의 {cur} 환율이 없습니다")
            saved.setdefault(cur, {})[d] = rates[near]
    if need:
        temp = home / "fx.tmp"
        temp.write_text(json.dumps(saved, sort_keys=True), encoding="utf-8")
        os.replace(temp, path)
    out = []
    for t in trades:
        t, cur = dict(t), t.get("cur")
        t.pop("cur", None)
        if cur:
            rate, already = saved[cur][t["date"]], in_won(t)
            t |= {k: round(t[k] * (1 if k in already else rate), 2) for k in ("price", "amount", "fee", "tax")}
        if t["type"] == "배당" and 0.165 < t["tax"] / (abs(t["amount"]) or 1) < 0.2:
            t["amount"] = tidy(round(t["amount"] + t["tax"], 2))      # 세율 15~15.4%가 17.6~18.2%로 보이면 이미 세금을 뺀 금액이다
        if cur == "USD" and t["type"] == "배당" and not t["qty"]:
            t["price"] = rate                    # 앱이 받은 달러를 되돌려 셀 수 있게, 안 쓰는 단가 칸에 그날 환율을 적는다
        out.append(t)
    return out


def trade_body(act_no: str, start: date, end: date) -> dict:
    return {"iqr_tp_cd": "1", "iqr_rge_cd": "2", "act_no": act_no, "iqr_sta_dt": start.strftime("%Y%m%d"), "iqr_end_dt": end.strftime("%Y%m%d"),
            "iem_llf_cd": "00", "act_trd_dtl_cd": "00"}


def balance_body(act_no: str) -> dict:
    return {"act_no": act_no, "bnc_bse_cd": "5", "ltg_aot_dit_cd": "9", "aet_bse": "2", "qut_dit_cd": "UNT", "aly_qut_cd": "1"}


def asset_body(act_no: str) -> dict:
    return {"act_no": act_no, "eal_aly_cd": "2", "aet_bse": "2", "qut_dit_cd": "UNT", "aly_qut_cd": "1"}


def fetch_trades(act_no: str, start: date, end: date) -> tuple[list[dict], date, str, int]:
    """새 기간부터 1년씩 거꾸로 읽는다. 오래된 기간이 안 되면 읽은 데까지만 돌려준다. 마지막 값은 모르는 통화여서 뺀 건수."""
    out, reached, note, foreign, to = [], end, "", 0, end
    while to >= start:
        since = max(start, to - timedelta(days=364))
        try:
            pages = ask(TRADES, trade_body(act_no, since, to))
        except NhplugError as e:
            if to == end:
                raise
            note = f"{to} 이전 거래는 읽지 못했습니다: {e}"
            break
        rows = [r for p in pages for r in (p.get("Output_0") or [])]
        if not rows and to == end and "Output_0" not in pages[0]:
            note = str(status_of(pages[0])[1] or "")      # 거래가 없는 것인지 오류인지 서버 문장을 그대로 남긴다
        found, n = parse_trades(rows)
        out, foreign, reached, to = found + out, foreign + n, since, since - timedelta(days=1)
    return out, reached, note, foreign


def borrowed(r: dict) -> str:
    """잔고 한 줄이 빌린 돈으로 산 것이면 이름 뒤에 붙일 말."""
    text = str(r.get("bnc_tp_dit_cd_nm") or r.get("tp_cd_nm") or "")
    if "담보" in text:
        return " (담보대출)"
    return " (신용)" if num(r.get("lon_bnc_amt")) > 0 or re.search("신용|융자", text) else ""


def merge_held(held: list[dict]) -> list[dict]:
    """같은 종목이 여러 줄이면 합친다. 신용으로 산 것은 이름이 달라 현금으로 산 것과 따로 남는다."""
    merged: dict[tuple, dict] = {}
    for h in held:
        k = (h["code"] or h["name"], h["name"].endswith((" (신용)", " (담보대출)")) and h["name"])
        if k in merged:
            a, total = merged[k], merged[k]["qty"] + h["qty"]
            a["avg"] = tidy((a["avg"] * a["qty"] + h["avg"] * h["qty"]) / total)
            a["manual"] = tidy((a["manual"] * a["qty"] + h["manual"] * h["qty"]) / total)
            a["qty"] = tidy(total)
        else:
            merged[k] = dict(h)
    return list(merged.values())


def fetch_overseas(act_no: str) -> tuple[list[dict], list[str]]:
    """해외 종목. 평균 단가와 현재가는 증권사가 원화로 바꾼 값이다. 읽지 못한 나라가 있으면 함께 돌려준다."""
    held, failed = [], []
    for nation, (label, own) in NATIONS.items():
        rows, error = [], ""
        for cur in ("KRW", own):                # KRW는 모든 통화라는 뜻이지만, 비어 있으면 그 나라 통화로 한 번 더 묻는다
            try:
                rows = [r for p in ask(OVERSEAS, {"act_no": act_no, "qut_iqr_dit_cd": "9", "fc_sec_trd_nat_cd": nation, "cur_cd": cur, "xns_dit_cd": "0"})
                        for r in (p.get("Output_1") or [])]
            except NhplugError as e:
                error = f"{label}: {e}"
            if rows:
                break
        if error and not rows:
            failed.append(error)
        for r in rows:
            qty = num(r.get("cns_bse_bnc_qty"))
            if qty > 0:
                held.append({"code": "", "name": str(r.get("iem_nm") or r.get("iem_cd") or "").strip(), "qty": tidy(qty),
                             "avg": tidy(num(r.get("krw_abk_amt")) / qty or num(r.get("krw_avg_phs_pr"))), "manual": tidy(num(r.get("krw_eal_amt")) / qty)})
    return merge_held(held), failed


def currency(r: dict) -> str:
    return str(r.get("cur_cd") or "").strip().upper().replace("CNH", "CNY")


def latest_rates(curs: set[str]) -> dict[str, float]:
    """오늘 쓸 환율. 하나라도 받지 못하면 비운다."""
    rates, today = {}, date.today()
    try:
        for cur in curs:
            daily = fetch_rates(cur, today - timedelta(days=10), today)
            rates[cur] = daily[max(daily)]
    except (SyncError, ValueError):
        return {}
    return rates


MONEY = re.compile("(미국|미|일본|홍콩|중국|유럽|영국)?(달러|엔|위안|유로|파운드|외화|USD|JPY|HKD|CNY|EUR|GBP)(화|예수금|예탁금|현금)*", re.I)


def split_money(rows: list[dict], fx_cash: float) -> tuple[list[dict], list[dict]]:
    """자산현황의 외화 줄을 (외화 현금, 나머지)로 나눈다. fx_cash는 외화예수금을 원화로 바꾼 값.
    이름이 통화이거나, 1단위 값이 환율 그대로이고 합이 외화예수금과 같으면 현금이다. "달러 제너럴" 같은 주식은 남긴다."""
    rates = latest_rates({currency(r) for r in rows} & set(CURRENCIES)) if rows else {}
    money, rest = [], []
    for r in rows:
        name, cur, qty = re.sub(r"\s|\(.*?\)", "", str(r.get("iem_nm") or "")), currency(r), num(r.get("itg_bnc_qty"))
        value = qty * rates.get(cur, 0)
        worth = num(r.get("eal_amt"))
        same = fx_cash > 0 and abs(value - fx_cash) <= fx_cash * 0.05 and min(abs(worth - qty), abs(worth - value) / (rates.get(cur) or 1)) <= qty * 0.05
        if not MONEY.fullmatch(name) and not same:
            rest.append(r)
            continue
        price = fx_cash / qty if fx_cash > 0 and (same or cur not in rates) else rates.get(cur, 0)
        money.append({"code": "", "name": f"{CURRENCIES.get(cur, '외화')} 예수금", "qty": tidy(qty), "avg": tidy(price), "manual": tidy(price)})
    return merge_held(money), rest


def after_settlement(act_no: str, money: list[dict]) -> bool:
    """외화 현금을 결제가 끝난 뒤의 금액으로 바꾼다. 증권사의 외화예수금에는 이미 산 주식의 결제 전 대금이 남아 있어, 그대로 더하면 두 번 세게 된다.
    지금 예수금이 자산현황과 같은 통화만 바꾼다. 확인하지 못한 통화가 있으면 거짓."""
    try:
        rows = {currency(r): r for p in ask(MARGIN, {"act_no": act_no}) for r in (p.get("Output_0") or [])}
    except NhplugError:
        return False
    sure = True
    for m in money:
        r = next((r for cur, r in rows.items() if m["name"] == f"{CURRENCIES.get(cur, '외화')} 예수금"), {})
        now, later, held = num(r.get("fc_dca")), r.get("stl_af_fc_dca"), num(r.get("orr_wtm")) or num(r.get("fc_mgg_amt"))
        if str(later or "").strip() == "" or abs(now - m["qty"]) > max(1, m["qty"] * 0.01) or num(later) < 0 or num(later) == 0 and now > 1 and not held:
            sure = False
            continue
        m["qty"] = tidy(num(later))
    money[:] = [m for m in money if m["qty"] > 0]
    return sure


def from_status(rows: list[dict], domestic: float, total: float) -> list[dict]:
    """자산현황의 해외 줄을 원화로. 금액이 원화인지 외화인지 문서에 없어, 총평가금액과 맞아떨어지는 쪽을 고른다. 둘 다 아니면 비운다."""
    rates = latest_rates({currency(r) for r in rows})
    raw = sum(num(r.get("eal_amt")) for r in rows)
    rate_of = lambda r: rates[currency(r)]
    if raw > 0 and abs(total - domestic - raw) <= raw * 0.05:
        factor = lambda r: 1
    elif rates and raw > 0 and abs(total - domestic - (value := sum(num(r.get("eal_amt")) * rate_of(r) for r in rows))) <= value * 0.05:
        factor = rate_of
    else:
        return []
    return merge_held([{"code": "", "name": str(r.get("iem_nm") or "").strip(), "qty": tidy(q := num(r.get("itg_bnc_qty"))),
                        "avg": tidy(num(r.get("byn_amt")) * factor(r) / q), "manual": tidy(num(r.get("eal_amt")) * factor(r) / q)} for r in rows])


def split_credit(act_no: str, held: list[dict]) -> tuple[list[dict], float]:
    """자산현황에 신용 표시가 없을 때, 주식잔고에서 신용으로 산 것을 찾아 그 종목만 나눈다."""
    try:
        rows = [r for p in ask(BALANCE, balance_body(act_no)) for r in (p.get("Output_1") or []) if num(r.get("itg_bnc_qty")) > 0]
    except NhplugError:
        return held, 0.0
    codes = {code_of(r.get("iem_cd")) for r in rows if borrowed(r)} - {""}
    parts = []
    for r in rows:
        if code_of(r.get("iem_cd")) in codes:
            qty = num(r.get("itg_bnc_qty"))
            parts.append({"code": code_of(r.get("iem_cd")), "name": str(r.get("iem_nm") or "").strip() + borrowed(r), "qty": tidy(qty),
                          "avg": tidy(num(r.get("phs_pr"))), "manual": tidy(num(r.get("eal_amt")) / qty)})
    return [h for h in held if h["code"] not in codes] + parts, sum(num(r.get("lon_bnc_amt")) for r in rows)


def fetch_assets(act_no: str, overseas: bool = False, info: dict | None = None) -> tuple[list[dict], float, str]:
    """가진 종목, 원화 현금, 알릴 말. 외화 현금은 "달러 예수금" 같은 줄로 따로 넣는다. info를 주면 증권사의 순자산을 담는다. 빌린 돈이 있으면 수량 -1인 줄로 넣는다. overseas는 해외 거래를 한 적이 있는 계좌인지."""
    pages = ask(ASSETS, asset_body(act_no))
    head = next((p["Output_0"] for p in reversed(pages) if p.get("Output_0")), None)
    if not isinstance(head, dict):
        raise SyncError(f"잔고가 없는 응답입니다: {status_of(pages[0])[1] or '메시지 없음'}")
    held, foreign, loan, note = [], [], 0.0, ""
    for r in (r for p in pages for r in (p.get("Output_1") or [])):
        qty = num(r.get("itg_bnc_qty"))
        if qty <= 0:
            continue
        if not won(r.get("cur_cd")):
            foreign.append(r)
            continue
        if MONEY.fullmatch(re.sub(r"\s|\(.*?\)", "", str(r.get("iem_nm") or ""))):
            foreign.append({**r, "cur_cd": next((c for c, label in CURRENCIES.items() if label in str(r.get("iem_nm")) or c in str(r.get("iem_nm")).upper()), "")})
            continue
        loan += num(r.get("lon_bnc_amt"))
        # 펀드처럼 구글에 시세가 없는 상품은 증권사 평가금액으로 1단위 값을 구해 보낸다
        held.append({"code": code_of(r.get("iem_cd")), "name": str(r.get("iem_nm") or "").strip() + borrowed(r), "qty": tidy(qty),
                     "avg": tidy(num(r.get("byn_amt")) / qty or num(r.get("phs_pr"))), "manual": tidy(num(r.get("eal_amt")) / qty)})
    if held and not any(h["name"].endswith((" (신용)", " (담보대출)")) for h in held):
        held, loan = split_credit(act_no, held)
    held = merge_held(held)
    # 현금은 증권 앱에 나오는 D+2 예수금 그대로 쓴다. 외화가 섞여 있다고 짐작해서 빼지 않는다
    cash, fx_cash = num(head.get("nxt2_dd_dca", head.get("dca"))), num(head.get("krw_tsl_fc_dca"))
    money, foreign = split_money(foreign, fx_cash)
    if overseas or foreign or money:                     # 해외를 못 읽어도 국내 잔고는 갱신한다
        more, failed = fetch_overseas(act_no)
        listed = {str(r.get("iem_nm") or "").strip() for r in foreign}
        if len(more) < len(listed):             # 해외 잔고에 없으면 자산현황의 해외 줄을 쓴다
            mine, total = sum(h["manual"] * h["qty"] for h in held), num(head.get("tot_eal_amt"))
            # 총평가금액에 외화 현금이 들어 있는지도 문서에 없어 둘 다 맞춰 본다
            more = from_status(foreign, mine, total) or from_status(foreign, mine + sum(m["manual"] * m["qty"] for m in money), total) or more
        held += more
        if len(more) < len(listed) or len(failed) == len(NATIONS) and not more:
            note = f"해외 종목을 다 읽지 못했습니다 (증권사 목록 {len(listed)}개, 읽은 것 {len(more)}개)" + (f": {failed[0]}" if failed else "")
    loan = loan or num(head.get("fnn_amt"))
    if loan > 0:
        held.append({"code": "", "name": DEBT, "qty": -1, "avg": tidy(loan), "manual": tidy(loan)})
    cash += 0 if money else fx_cash
    if money and not after_settlement(act_no, money):
        note = " / ".join(x for x in (note, "결제 전 외화 대금을 확인하지 못했습니다") if x)
    held += money
    if info is not None:
        info.update(net=num(head.get("nas_amt")), fx=fx_cash)
    return held, tidy(cash), note


def delisted(held: list[dict], names: list[str]) -> int:
    """상장폐지라고 note.json의 "delisted"에 적은 종목이고 증권사 평가금액도 0이면 거의 0원인 값을 넣는다. 시트는 0을 "가격 모름"으로 보고 그 계좌의 순자산을 적지 않기 때문이다."""
    found = [h for h in held if h["qty"] > 0 and not h["manual"] > 0 and any(n and n.upper() in h["name"].upper() for n in names)]
    for h in found:
        h["manual"] = 0.000001
    return len(found)


def net_gap(held: list[dict], cash: float, net: float, fx: float = 0) -> str:
    """앱이 보여 줄 순자산이 증권사의 순자산과 맞는지. 금액은 적지 않는다. 차이가 외화예수금만큼이면 그렇다고 알린다."""
    mine = cash + sum(h["qty"] * h["manual"] for h in held)
    if not net:
        return "증권사 값이 0"
    return f"앱 계산이 증권사보다 {(mine / net - 1) * 100:+.2f}%" + (" (차이가 외화예수금과 같음)" if fx > 0 and abs(mine - net - fx) <= fx * 0.1 else "")


# ---------------------------------------------------------------- 모의투자

def read_paper(home: Path) -> dict | None:
    """모의투자 프로그램(app/paper.py)의 요약을 그대로 쓴다. 장부는 읽기 전용으로 연다."""
    if not (home / "paper.db").exists() or not (home / "app" / "paper.py").exists():
        return None
    sys.path.insert(0, str(home / "app"))
    import paper
    import paper_stock
    db = sqlite3.connect(f"file:{home / 'paper.db'}?mode=ro", uri=True)
    names, closes = dict(paper.NAMES), []
    if (home / "prices.db").exists():
        prices = sqlite3.connect(f"file:{home / 'prices.db'}?mode=ro", uri=True)
        names |= dict(prices.execute("SELECT code, name FROM stocks"))
        closes = [{"date": day(d), "close": c} for d, c in prices.execute(
            "SELECT date, close FROM daily WHERE code=? ORDER BY date DESC LIMIT 280", (KOSPI,))][::-1]
        prices.close()
    books = []
    for group, rows in (("개별 종목", paper_stock.summary(db)), ("장기 ETF", paper.summary(db))):
        for r in rows:
            books.append({"group": group, "name": r["book"], "value": round(r["value"]), "drop": round(r["drop"], 4), "cash": round(r["cash"]),
                          "halted": r["halted"], "trades": r.get("trades", 0), "wins": r.get("wins", 0),
                          "held": [[names.get(c, c), q, round(v)] for c, q, v in r["held"]]})
    log = [{"date": day(d), "book": b, "name": names.get(c, c), "kind": k, "qty": q, "price": round(p)} for d, b, c, k, q, p in db.execute(
        "SELECT date, book, code, kind, qty, price FROM log ORDER BY id DESC LIMIT 60")]
    last = db.execute("SELECT value FROM meta WHERE key='last_day'").fetchone()
    db.close()
    return {"capital": paper.CAPITAL, "last": day(last[0]) if last else "", "books": books, "log": log, "market": closes}


# ---------------------------------------------------------------- 과거의 순자산 (추정)

def estimate(a: dict, today: date) -> list[list]:
    """계좌 하나의 금요일과 월말 순자산 [["230106", 금액], …]. 과거 기록이 없으면 비어 있다."""
    import past
    no, rows, to, start = a["no"], [], today, date.fromisoformat(a["since"])
    while to >= start:
        since = max(start, to - timedelta(days=364))
        rows = [r for p in ask(TRADES, trade_body(no, since, to)) for r in (p.get("Output_0") or [])] + rows
        to = since - timedelta(days=1)
    if not rows:
        return []
    first, trades, rates, ends = day(rows[0].get("trd_dt")), [], {}, {}
    if any(not won(r.get("cur_cd")) for r in rows):
        rates["USD"] = fetch_rates("USD", date.fromisoformat(first) - timedelta(days=10), today)
        since = date.fromisoformat(first)
        while since <= today:
            to = min(today, since + timedelta(days=89))
            trades += [r for p in ask(DAILY, {"act_no": no, "iqr_sta_dt": since.strftime("%Y%m%d"), "iqr_end_dt": to.strftime("%Y%m%d"), "act_trd_cfc_cd": "00", "iem_mlf_cd": "00001"})
                       for r in (p.get("Output_0") or [])]
            since = to + timedelta(days=1)
        ends = past.fx_ends(trades, num, day)
    known = sorted(rates.get("USD", {}))
    got = past.replay(rows, num, day, won, ends, lambda d: past.near(rates.get("USD", {}), known, d))
    pages = ask(ASSETS, asset_body(no))
    names = {past.key_of(r): str(r.get("tck_iem_cd") or "").strip() for p in pages for r in (p.get("Output_1") or [])}
    codes = {k for _, s in got["days"] for k in s["qty"]} | {s[2] for s in got["splits"]}
    found = {k: past.prices(k, first, names.get(k, "")) for k in sorted(codes)}
    books, cuts = {k: v[0] for k, v in found.items()}, {k: v[1] for k, v in found.items()}
    if codes and not any(books.values()):
        raise SyncError("과거 시세를 하나도 받지 못했습니다")
    out = past.worth(got, past.fridays(first, today.isoformat()), books, rates, cuts)
    net = num(next((p["Output_0"] for p in reversed(pages) if p.get("Output_0")), {}).get("nas_amt"))
    print(f"{a['name']}: 과거 순자산 추정 {len(out)}개 ({first}부터)" + (f", 오늘 추정은 증권사 순자산보다 {(out[-1]['value'] / net - 1) * 100:+.2f}%" if net else "")
          + f", 종가를 못 찾은 종목 {sum(not b for b in books.values())}/{len(books)}개, 시세를 거래 가격에 맞춘 종목 {len({k for x in out for k in x["moved"]})}개, 거래 가격으로 대신한 비율은 많아야 {max(x['guess'] for x in out) * 100:.1f}%")
    return [[x["date"][2:].replace("-", ""), round(x["value"])] for x in out]


def read_past(home: Path, conf: dict, today: date) -> dict:
    """계좌별 과거 순자산. 처음 한 번만 계산해 past.json에 두고, 읽는 방법이나 계좌가 바뀌면 다시 한다."""
    path = home / "past.json"
    try:
        saved = json.loads(path.read_text(encoding="utf-8"))
    except (FileNotFoundError, ValueError):
        saved = {}
    if saved.get("version") != PAST_VERSION:
        saved = {"version": PAST_VERSION, "accounts": {}}
    out, changed, ready = {}, False, extra_past(home, {})
    for a in conf["accounts"]:
        if a["name"] in ready or a.get("broker", "namu") != "namu":      # 파일로 이미 계산해 둔 계좌는 자동으로 읽게 된 뒤에도 그 값을 쓴다
            continue
        old = saved["accounts"].get(a["name"])
        if not old or old["since"] != a["since"]:
            try:
                old = saved["accounts"][a["name"]] = {"since": a["since"], "rows": estimate(a, today)}
                changed = True
            except Exception as e:             # 추정하지 못해도 거래와 잔고는 보낸다
                print(f"{a['name']}: 과거 순자산을 추정하지 못했습니다: {type(e).__name__}: {str(e).replace(a['no'], '****')[:150]}")
                continue
        out[a["name"]] = old["rows"]
    if changed:
        temp = home / "past.tmp"
        with os.fdopen(os.open(temp, os.O_WRONLY | os.O_CREAT | os.O_TRUNC, 0o600), "w", encoding="utf-8") as f:
            json.dump(saved, f, ensure_ascii=False)
        os.replace(temp, path)
    return extra_past(home, out)


def extra_past(home: Path, out: dict) -> dict:
    """증권사 API로 읽을 수 없는 계좌(연금)는 거래내역 파일로 미리 계산해 past_more.json에 둔 것을 더한다. {계좌 이름: [["230106", 금액], …]}"""
    try:
        more = json.loads((home / "past_more.json").read_text(encoding="utf-8"))
        good = {k: v for k, v in more.items() if k not in out and all(re.fullmatch(r"\d{6}", d) and isinstance(n, int) for d, n in v)}
    except FileNotFoundError:
        return out
    except (OSError, ValueError, TypeError, AttributeError) as e:
        print(f"연금 과거 순자산 파일을 읽지 못했습니다: {type(e).__name__}")
        return out
    return {**out, **good}


def fund_prices(funds: dict) -> dict:
    """펀드의 마지막 기준가(1,000좌 값). {이름: [가격, 날짜]}. 코드가 "US:SPY" 모양이면 미국 종가를 원화로 바꾼 값. 못 받은 것은 빼고 보낸다."""
    out = {}
    for name, code in funds.items():
        try:
            if code.startswith("US:"):
                import past
                daily, rate = past.world(code[3:], (date.today() - timedelta(days=15)).isoformat())[0], latest_rates({"USD"})["USD"]
                out[name] = [round(daily[max(daily)] * rate, 2), max(daily)]
                continue
            res = requests.get("https://m.stock.naver.com/front-api/fund/detail", params={"fundCode": code}, timeout=20,
                               headers={"User-Agent": "Mozilla/5.0", "Referer": "https://m.stock.naver.com/"})
            got = res.json()["result"]
            price, day = float(got["basePrice"]), date.fromisoformat(got["tradeDate"])
            if price > 0:
                out[name] = [price, day.isoformat()]
        except (requests.RequestException, ValueError, KeyError, TypeError) as e:
            print(f"펀드 기준가를 받지 못했습니다: {type(e).__name__}")
    print(f"펀드 기준가 {len(out)}/{len(funds)}개를 받았습니다.")
    return out


def fit(paper: dict, past: dict) -> dict:
    """시트 한 칸에 들어가게 한다(5만 자까지). 길면 과거 순자산을 월말만 남기고, 그래도 길면 뺀다."""
    size = lambda p: len(json.dumps(p, ensure_ascii=False, separators=(",", ":")))
    full = {**paper, "past": past}
    if size(full) > 45000:
        full["past"] = {k: [x for x, y in zip(rows, rows[1:] + [["", 0]]) if x[0][:4] != y[0][:4]] for k, rows in past.items()}
    return full if size(full) <= 48000 else paper


# ---------------------------------------------------------------- 보내기와 설정

def send(conf: dict, body: dict) -> dict:
    try:
        res = requests.post(conf["url"], data=json.dumps({**body, "key": conf["key"]}).encode(), timeout=120, headers={"content-type": "text/plain"})
        out = res.json()
    except (requests.RequestException, ValueError) as e:
        raise SyncError(f"구글 시트에 닿지 못했습니다 ({type(e).__name__}). 웹 앱의 액세스 권한이 '모든 사용자'인지 확인하세요.") from None
    if not out.get("ok"):
        raise SyncError("시트의 접속 키가 맞지 않습니다. setup을 다시 실행하세요." if out.get("error") == "unauthorized" else f"시트 오류: {out.get('error')}")
    return out


def load_conf(home: Path) -> dict:
    try:
        return json.loads((home / "note.json").read_text(encoding="utf-8"))
    except FileNotFoundError:
        raise SyncError("먼저 setup을 실행하세요.") from None


def save_conf(home: Path, conf: dict) -> None:
    temp = home / "note.tmp"
    fd = os.open(temp, os.O_WRONLY | os.O_CREAT | os.O_TRUNC, 0o600)
    with os.fdopen(fd, "w", encoding="utf-8") as f:
        json.dump(conf, f, ensure_ascii=False, indent=1)
    os.replace(temp, home / "note.json")


def cmd_setup(args) -> int:
    try:
        old = load_conf(args.home)
    except SyncError:
        old = {}
    names = {a["no"]: a["name"] for a in old.get("accounts", [])}
    keep = " (Enter는 전과 같게)" if old else ""
    url = input(f"웹 앱 URL (…/exec로 끝남){keep}: ").strip() or old.get("url", "")
    if not re.fullmatch(r"https://script\.google\.com/[\w./-]+/exec", url):
        raise SyncError("https://script.google.com/ 으로 시작하고 /exec로 끝나는 주소를 넣어 주세요.")
    conf = {"url": url, "key": getpass.getpass(f"iMac용 접속 키 (입력해도 화면에 안 보임){keep}: ").strip() or old.get("key", ""), "accounts": []}
    conf = {**old, **conf}                     # 펀드, 상장폐지, 기다리는 계좌 같은 나머지 설정은 그대로 둔다
    send(conf, {"action": "ping"})
    print("구글 시트에 연결했습니다.\n")
    accounts = [a for p in ask("/n2/acctinfo", {}) for a in (p.get("Output_0") or []) if str(a.get("acct_type")).strip() in ("01", "02")]
    if not accounts:
        print("API로 조회되는 계좌가 없습니다. 모의투자 결과만 보냅니다.")
    print("계좌마다 앱에 보일 이름을 정합니다. 보내지 않을 계좌는 그냥 Enter를 누르세요." + (" [ ] 안은 전에 정한 이름이고, Enter를 누르면 그대로 씁니다." if names else ""))
    used = set()
    for a in accounts:
        no = str(a["acct_no"]).strip()
        try:
            held, _, _ = fetch_assets(no)
            hint = ", ".join(h["name"] for h in held[:3]) or "가진 종목 없음"
        except (NhplugError, SyncError) as e:
            hint = f"잔고를 읽지 못함: {e}"
        name = input(f"  {masked(no)} ({hint}) 이름{f' [{names[no]}]' if no in names else ''}: ").strip() or names.get(no, "")
        while name in used or re.search(r"\d{5,}", name):
            name = input("  다른 이름으로 정해 주세요 (계좌번호는 쓰지 마세요): ").strip()
        if name:
            used.add(name)
            conf["accounts"].append({"no": no, "name": name, "since": ""})
    listed = {str(a["acct_no"]).strip() for a in accounts}
    conf["accounts"] += [{"no": a["no"], "name": a["name"], "since": ""} for a in old.get("accounts", []) if a["no"] not in listed and a["name"] not in used]      # add로 더한 계좌
    if conf["accounts"]:
        text = input("과거 거래를 언제부터 읽을까요? (예: 2020-01-01, Enter는 5년 전부터) ").strip()
        start = date.fromisoformat(text) if text else date.today() - timedelta(days=365 * 5)
        for a in conf["accounts"]:
            a["since"] = start.isoformat()
    save_conf(args.home, conf)
    return cmd_run(args)


def cmd_name(args) -> int:
    conf = load_conf(args.home)
    if len(args.words) != 2:
        raise SyncError("가운데 두 자리와 이름을 적어 주세요. 예: name 06 추가저축")
    middle, name = args.words[0], args.words[1].strip()
    if not name or re.search(r"\d{5,}", name):
        raise SyncError("계좌번호가 아닌 이름을 적어 주세요.")
    found = [no for p in ask("/n2/acctinfo", {}) for a in (p.get("Output_0") or [])
             if str(a.get("acct_type")).strip() in ("01", "02") and (no := str(a["acct_no"]).strip())[3:5] == middle]
    if len(found) != 1:
        raise SyncError(f"가운데 번호가 {middle}인 계좌가 {len(found)}개라 정할 수 없습니다. setup에서 정해 주세요.")
    old = next((a for a in conf["accounts"] if a["no"] == found[0]), None)
    if any(a["name"] == name and a is not old for a in conf["accounts"]):
        raise SyncError("같은 이름의 계좌가 이미 있습니다.")
    if old and old["name"] != name:
        raise SyncError(f"이 계좌는 이미 '{old['name']}'입니다. 이름은 setup에서 바꿔 주세요.")
    if not old:
        since = min((a["since"] for a in conf["accounts"]), default=(date.today() - timedelta(days=365 * 5)).isoformat())
        conf["accounts"].append({"no": found[0], "name": name, "since": since})
        save_conf(args.home, conf)
    print(f"{masked(found[0])} 계좌를 '{name}' 이름으로 넣었습니다.")
    return 0


def tell(label: str, path: str, body: dict, no: str) -> list[dict]:
    """무엇이 읽히는지 금액과 계좌번호 없이 한 줄로 보여 준다."""
    try:
        pages = ask(path, body)
    except (NhplugError, SyncError) as e:
        print(f"  {label}: 실패, {str(e).replace(no, '****')}")
        return []
    rows = [r for p in pages for r in (p.get("Output_1" if path != TRADES else "Output_0") or [])]
    head = pages[-1].get("Output_0") if path != TRADES else None
    money = " / ".join(f"{name} {'있음' if num(head.get(k)) else '0'}" for name, k in (("총자산", "tot_aet_amt"), ("예수금", "dca"))) if isinstance(head, dict) else ""
    state = str(head.get("act_atv_tp_cd_nm") or "").strip() if isinstance(head, dict) else ""
    print(f"  {label}: {len(rows)}건" + (f", {money}" if money else "") + (f", 상태 {state}" if state else "")
          + f", 서버 말: {str(status_of(pages[0])[1] or '없음').replace(no, '****')}")
    return rows


def cmd_add(args) -> int:
    """계좌 목록에 나오지 않는 내 계좌를 번호로 직접 조회해 보고, 읽히면 더한다."""
    conf, today = load_conf(args.home), date.today()
    print("계좌번호를 넣고 Enter를 누르세요. 입력해도 화면에 보이지 않고, 증권사 조회에만 씁니다. 다 했으면 그냥 Enter를 누르세요.")
    while no := re.sub(r"\D", "", getpass.getpass("\n계좌번호 11자리: ")):
        if len(no) != 11:
            print(f"숫자가 {len(no)}개입니다. 11자리를 다시 넣어 주세요.")
            continue
        print(masked(no))
        old = next((a["name"] for a in conf["accounts"] if a["no"] == no), "")
        if old:
            print(f"  이미 '{old}' 이름으로 들어 있습니다.")
            continue
        rows = tell("자산현황", ASSETS, asset_body(no), no) + tell("주식잔고", BALANCE, balance_body(no), no)
        rows += tell("최근 1년 거래", TRADES, trade_body(no, today - timedelta(days=364), today), no)
        if not rows:
            print("  이 계좌는 읽히지 않습니다.")
            continue
        name = input("  읽힙니다. 앱에 보일 이름 (넣지 않으려면 Enter): ").strip()
        while name and (re.search(r"\d{5,}", name) or any(a["name"] == name for a in conf["accounts"])):
            name = input("  이미 쓰는 이름이거나 계좌번호처럼 보입니다. 다른 이름: ").strip()
        if name:
            conf["accounts"].append({"no": no, "name": name, "since": min((a["since"] for a in conf["accounts"]), default=(today - timedelta(days=365 * 5)).isoformat())})
            save_conf(args.home, conf)
            print(f"  '{name}' 이름으로 넣었습니다.")
    print("끝났습니다. 이 화면에는 금액과 계좌번호가 없으니 그대로 붙여넣으셔도 됩니다.")
    return 0


def cmd_check(args) -> int:
    """채팅에 붙여넣어도 되도록 금액, 계좌번호, 상대방 이름 없이 구조만 보여 준다."""
    today, named = date.today(), {}
    try:
        named = {a["no"]: a for a in load_conf(args.home)["accounts"]}
    except SyncError:
        pass

    def compare(no: str, overseas: bool) -> None:
        """앱이 보여 줄 순자산이 증권사가 계산한 순자산과 맞는지 비율로만 알려 준다."""
        try:
            pages = ask(ASSETS, asset_body(no))
            info: dict = {}
            held, cash, note = fetch_assets(no, overseas, info)
        except (NhplugError, SyncError) as e:
            print(f"  순자산 비교: 실패, {str(e).replace(no, '****')}")
            return
        if note:
            print(f"  {note.replace(no, '****')}")
        for r in (r for p in pages for r in (p.get("Output_1") or [])):
            if not won(r.get("cur_cd")):
                print(f"  자산현황의 해외 줄: {str(r.get('iem_nm') or '').strip()}, 통화 {r.get('cur_cd')}, 분류 {r.get('iem_mlf_nm')}, 나라 {r.get('nat_cd_nm')}, 수량 {'있음' if num(r.get('itg_bnc_qty')) else '0'}")
        print(f"  앱에 보일 줄: 신용 {sum(h['name'].endswith(' (신용)') for h in held)}개, 전체 {sum(h['qty'] > 0 for h in held)}개")
        kinds: dict[str, int] = {}
        for r in (r for p in pages for r in (p.get("Output_1") or [])):
            k = f"{str(r.get('bnc_tp_dit_cd_nm') or '').strip() or '이름 없음'}{'' if won(r.get('cur_cd')) else ' 해외'}{' 대출 있음' if num(r.get('lon_bnc_amt')) else ''}"
            kinds[k] = kinds.get(k, 0) + 1
        head = next((p["Output_0"] for p in reversed(pages) if p.get("Output_0")), {})
        print(f"  잔고 종류: {', '.join(f'{k} {n}줄' for k, n in kinds.items()) or '없음'}")
        print(f"  빌린 돈 칸: 융자 {'있음' if num(head.get('fnn_amt')) else '0'}, 대출 {'있음' if num(head.get('lon_amt')) else '0'}, 외화예수금 {'있음' if num(head.get('krw_tsl_fc_dca')) else '0'}")
        print(f"  외화 현금 줄: {', '.join(h['name'] for h in held if h['name'].endswith(' 예수금')) or '없음'}")
        print(f"  순자산 비교: {net_gap(held, cash, info['net'], info['fx'])}")

    accounts = [a for p in ask("/n2/acctinfo", {}) for a in (p.get("Output_0") or [])]
    print(f"API가 알려 준 계좌 {len(accounts)}개")
    listed = {str(a["acct_no"]).strip() for a in accounts}
    accounts += [{"acct_no": no, "acct_type": "직접 넣음"} for no in named if no not in listed]
    for i, a in enumerate(accounts, 1):
        no, mock = str(a["acct_no"]).strip(), str(a.get("acct_type")).strip() == "03"
        print(f"\n{i}. {masked(no)}, 구분 {a.get('acct_type')}, 이름 {named[no]['name'] if no in named else '(안 정함)'}")
        if mock:
            print("  모의투자용 계좌라 건너뜁니다.")
            continue
        tell("자산현황", ASSETS, asset_body(no), no)
        tell("주식잔고", BALANCE, balance_body(no), no)
        start, rows, to = date.fromisoformat(named[no]["since"]) if no in named else today - timedelta(days=364), [], today
        while to >= start:
            since = max(start, to - timedelta(days=364))
            rows += tell(f"거래 {since}~{to}", TRADES, trade_body(no, since, to), no)
            to = since - timedelta(days=1)
        compare(no, any(not won(r.get("cur_cd")) for r in rows))
        shares: dict[tuple, list] = {}
        for t in parse_trades(rows)[0]:
            for k, label in (("tax", "세금"), ("fee", "수수료")):
                if t[k] and t["amount"]:
                    unit = f"{t['cur']}, {label} 단위는 {'원화' if k in in_won(t) else '외화'}로 봄" if t.get("cur") else f"원화, {label}"
                    shares.setdefault((t["type"], unit), []).append(t[k] / abs(t["amount"]))
        for (what, unit), v in sorted(shares.items()):
            print(f"    적힌 숫자끼리의 비율: {what}, {unit}, 가운데값 {sorted(v)[len(v) // 2] * 100:.3f}%, {len(v)}건")
        groups: dict[tuple, int] = {}
        for r in rows:
            foreign, what, qty, amount = not won(r.get("cur_cd")), kind(r.get("sps_cd_krl_anm")), num(r.get("trd_qty")), num(r.get("trd_amt"))
            product = qty * num(r.get("trd_uit_pr"))
            marks = ["수량 있음" if qty else "수량 없음"] + (["이자 있음"] if num(r.get("int_amt")) else [])
            if foreign and product and not 0.9 < amount / product < 1.1:
                marks.append("거래금액이 단가×수량과 다름")
            k = (str(r.get("cur_cd")).strip() if foreign else "원화", what or "취소", str(r.get("sps_cd_krl_anm") or "").strip(), ", ".join(marks))
            groups[k] = groups.get(k, 0) + 1
        for (cur, what, text, marks), n in sorted(groups.items(), key=lambda x: -x[1]):
            print(f"    거래 종류: {cur}, {what}, \"{text}\", {marks}, {n}건")
    print("\n확인이 끝났습니다. 이 화면에는 금액과 계좌번호가 없으니 그대로 붙여넣으셔도 됩니다.")
    return 0


# ---------------------------------------------------------------- 증권사마다 읽는 방법

def read_namu(a: dict, conf: dict, home: Path, today: date) -> tuple[dict, bool]:
    """나무증권 계좌 하나. (시트에 보낼 것, 다 읽었는지)"""
    item, notes, ok = {"name": a["name"]}, [], True
    first = date.fromisoformat(a["since"])
    again = a.get("done") and a.get("version") == READ_VERSION
    # 파일로 넣던 계좌를 이어받았으면 그 전 기간은 다시 읽지 않는다
    start = max(first, date.fromisoformat(a["done"]) - timedelta(days=OVERLAP_DAYS)) if again else first
    try:
        trades, reached, note, unread = fetch_trades(a["no"], start, today)
        overseas = sum("cur" in t for t in trades)
        a["overseas"] = bool(overseas or a.get("overseas"))
        if any(t.get("split") for t in trades) and start > first:      # 그 전 거래도 고쳐야 하므로 처음부터 다시 읽는다
            trades, reached, note, unread = fetch_trades(a["no"], first, today)
        trades = to_won(settle_moves(trades), home)
        item |= {"trades": trades, "from": reached.isoformat(), "to": today.isoformat()}
        if note:
            notes.append(note)
        if unread:
            notes.append(f"환율을 모르는 통화의 거래 {unread}건은 뺐습니다")
        unknown = sum(t["type"] == "기타" for t in trades)
        print(f"{a['name']}: 거래 {len(trades)}건 ({reached} ~ {today})" + (f", 해외 {overseas}건 포함" if overseas else "") + (f", 종류를 모르는 것 {unknown}건" if unknown else ""))
    except (NhplugError, SyncError) as e:
        ok = False
        notes.append(f"거래내역 조회 실패: {e}")
    try:
        info: dict = {}
        item["holdings"], item["cash"], note = fetch_assets(a["no"], bool(a.get("overseas")), info)
        if note:
            notes.append(note)
        if gone := delisted(item["holdings"], conf.get("delisted", [])):
            print(f"{a['name']}: 상장폐지로 0원 처리한 종목 {gone}개")
        print(f"{a['name']}: 가진 종목 {sum(h['qty'] > 0 for h in item['holdings'])}개" + (", 빌린 돈 있음" if any(h["qty"] < 0 for h in item["holdings"]) else "")
              + (f", 순자산은 {net_gap(item['holdings'], item['cash'], info['net'], info['fx'])}" if info.get("net") else ""))
    except (NhplugError, SyncError) as e:
        ok = False
        notes.append(f"잔고 조회 실패: {e}")
    item["note"] = " / ".join(notes)[:300].replace(a["no"], "****")
    if item["note"]:
        print(f"{a['name']}: {item['note']}")
    return item, ok


def checked(got: dict, a: dict, today: date) -> dict:
    """다른 증권사의 읽기 파일이 돌려준 것을 시트에 보내도 되는지 본다. 잘못된 것이 하나라도 있으면 아무것도 보내지 않는다."""
    item = {"name": a["name"], "note": str(got.get("note") or "")[:300].replace(a["no"], "****")}
    if "trades" in got:
        since, kinds = max(a["since"], str(got["from"])), ("매수", "매도", "배당", "이자", "입금", "출금", "입고", "출고", "기타")
        item |= {"trades": [], "from": since, "to": today.isoformat()}
        for t in got["trades"]:
            date.fromisoformat(t["date"])
            row = {k: str(t.get(k) or "").strip() for k in ("date", "type", "code", "name")} | {k: tidy(float(t.get(k) or 0)) for k in ("qty", "price", "amount", "fee", "tax")}
            if row["type"] not in kinds or row["type"] in ("매수", "매도") and not (row["qty"] > 0 and (row["code"] or row["name"])) or a["no"] in row["name"]:
                raise SyncError(f"{row['date']} 거래의 모양이 맞지 않습니다")
            if since <= row["date"] <= item["to"]:
                item["trades"].append(row)
    if "holdings" in got:
        item["cash"] = tidy(float(got["cash"]))
        item["holdings"] = [{"code": code_of(h.get("code")), "name": str(h["name"]).strip(), **{k: tidy(float(h.get(k) or 0)) for k in ("qty", "avg", "manual")}} for h in got["holdings"]]
        if any(not h["name"] or h["qty"] <= 0 and h["name"] != DEBT for h in item["holdings"]):
            raise SyncError("가진 종목의 모양이 맞지 않습니다")
    return item


def read_account(a: dict, conf: dict, home: Path, today: date) -> tuple[dict, bool]:
    """계좌의 "broker"에 맞는 방법으로 읽는다. 적지 않았으면 나무증권이고, "mirae"면 옆에 둔 broker_mirae.py의 read를 부른다.
    한 증권사가 안 되어도 다른 계좌는 그대로 보낸다."""
    broker = a.get("broker", "namu")
    if broker == "namu":
        return read_namu(a, conf, home, today)
    try:
        if not re.fullmatch(r"[a-z]{2,20}", broker):
            raise SyncError("증권사 이름이 맞지 않습니다")
        item = checked(importlib.import_module(f"broker_{broker}").read(a, home, today), a, today)
        print(f"{a['name']}: 거래 {len(item.get('trades', []))}건, 가진 종목 {len(item.get('holdings', []))}개" + (f", {item['note']}" if item["note"] else ""))
        return item, True
    except Exception as e:                     # 새로 붙인 증권사의 잘못이 나머지 계좌를 막지 않게 한다
        note = f"조회 실패: {type(e).__name__}: {e}".replace(a["no"], "****")[:300]
        print(f"{a['name']}: {note}")
        return {"name": a["name"], "note": note}, False


def unlinked(conf: dict) -> list[str]:
    """API 계좌 목록에는 있는데 아직 앱에 잇지 않은 내 계좌. 안 쓰는 계좌는 note.json의 "skip"에 가운데 두 자리로 적어 둔다."""
    mine = {a["no"] for a in conf["accounts"]}
    return [no for p in ask("/n2/acctinfo", {}) for a in (p.get("Output_0") or []) if str(a.get("acct_type")).strip() in ("01", "02")
            and (no := str(a["acct_no"]).strip()) not in mine and no[3:5] not in conf.get("skip", [])]


def sources(conf: dict) -> dict:
    """앱의 "자료가 들어오는 길"에 보일 것. 계좌번호는 넣지 않는다. later는 {계좌 이름: 증권사 이름}으로, API가 열리면 이을 계좌다."""
    found = None
    try:
        found = unlinked(conf)
        if fresh := [no for no in found if no not in conf.get("seen", [])]:
            print(f"증권사 API에 새 계좌 {len(fresh)}개가 보입니다 ({', '.join(masked(no) for no in fresh)}). 이제 자동으로 이을 수 있습니다.")
        conf["seen"] = found
    except (NhplugError, SyncError) as e:
        print(f"새 계좌가 열렸는지 확인하지 못했습니다: {type(e).__name__}")
    names = {a["name"] for a in conf["accounts"]}
    return {"at": f"{datetime.now():%Y-%m-%d %H:%M}", "found": None if found is None else len(found), "later": {k: v for k, v in conf.get("later", {}).items() if k not in names}}


def cmd_link(args) -> int:
    conf, today = load_conf(args.home), date.today()
    found = unlinked(conf)
    if not args.words:
        print(f"아직 잇지 않은 계좌 {len(found)}개" + (f", 기다리는 계좌: {', '.join(conf.get('later', {}))}" if conf.get("later") else ""))
        for i, no in enumerate(found, 1):
            try:
                held, _, _ = fetch_assets(no)
                hint = ", ".join(h["name"] for h in held if h["qty"] > 0) or "가진 종목 없음"
            except (NhplugError, SyncError) as e:
                hint = f"잔고를 읽지 못함: {e}".replace(no, "****")
            print(f"  {i}. {masked(no)} ({hint})")
        return 0
    if len(args.words) != 3 or not args.words[0].isdigit() or not 1 <= int(args.words[0]) <= len(found):
        raise SyncError("순서, 앱의 계좌 이름, 파일로 넣은 마지막 날짜를 적어 주세요. 예: link 1 연금저축1 2027-06-30")
    no, name, last = found[int(args.words[0]) - 1], args.words[1].strip(), date.fromisoformat(args.words[2])
    if re.search(r"\d{5,}", name) or any(a["name"] == name for a in conf["accounts"]):
        raise SyncError("이미 이은 이름이거나 계좌번호처럼 보입니다.")
    if conf.get("later") and name not in conf["later"]:      # 이름이 한 글자라도 다르면 앱에 계좌가 하나 더 생긴다
        raise SyncError(f"기다리는 계좌에 없는 이름입니다: {', '.join(conf['later'])}")
    if last > today:
        raise SyncError("날짜가 오늘보다 뒤입니다.")
    fetch_assets(no)                            # 잔고가 읽히지 않으면 여기서 멈추고 아무것도 바꾸지 않는다
    ask(TRADES, trade_body(no, today - timedelta(days=30), today))
    conf["accounts"].append({"no": no, "name": name, "since": (last + timedelta(days=1)).isoformat()})
    conf.get("later", {}).pop(name, None)
    save_conf(args.home, conf)
    print(f"{masked(no)} 계좌를 '{name}'에 이었습니다. {last}까지는 앱에 있는 기록을 두고, 그 뒤부터 자동으로 읽습니다.")
    return 0


def cmd_run(args) -> int:
    conf, today, accounts, failed = load_conf(args.home), date.today(), [], False
    for a in conf["accounts"]:
        item, ok = read_account(a, conf, args.home, today)
        failed = failed or not ok
        accounts.append(item)
    try:
        paper = read_paper(args.home)
    except Exception as e:                     # 모의투자 판이 바뀌어도 거래와 잔고는 보낸다
        paper, failed = None, True
        print(f"모의투자 결과를 읽지 못했습니다: {type(e).__name__}: {e}")
    if paper and isinstance(conf.get("start"), dict):    # 주인이나 쓰임이 바뀐 계좌를 새로 시작한 날. {계좌 이름: {"from": 날짜, "skip": [[날짜, 구분]], "label": 옛 거래의 이름}}
        paper = {**paper, "start": conf["start"]}
    if paper:
        paper = {**paper, "sources": sources(conf)}
    if paper and isinstance(conf.get("funds"), dict):    # 구글에 시세가 없는 펀드. {앱의 종목 이름: 펀드 코드}
        paper = {**paper, "nav": fund_prices(conf["funds"])}
    if paper and (past := read_past(args.home, conf, today)):    # 모의투자 결과와 같은 칸에 넣어 시트 스크립트를 바꾸지 않아도 되게 한다
        paper = fit(paper, past)
    out = send(conf, {"action": "sync", "accounts": accounts, "paper": paper})
    for a, item in zip(conf["accounts"], accounts):
        if "trades" in item:
            a["done"], a["version"] = today.isoformat(), READ_VERSION
    save_conf(args.home, conf)
    print(f"구글 시트에 적었습니다. 새 거래 {out.get('added', 0)}건, 모의투자 {'포함' if paper else '없음'}. ({datetime.now():%Y-%m-%d %H:%M})")
    return 1 if failed else 0


def plist(home: Path) -> bytes:
    log = str(home / "note.log")
    return plistlib.dumps({
        "Label": AGENT, "ProgramArguments": [sys.executable, str(Path(__file__).resolve()), "--home", str(home), "run"], "WorkingDirectory": str(home),
        # 모의투자가 결과 화면을 새로 쓰면 바로 실행하고, 모의투자가 안 돈 날을 위해 19시 30분에도 한 번 실행한다
        "WatchPaths": [str(home / "paper.html")], "StartCalendarInterval": {"Hour": 19, "Minute": 30}, "ThrottleInterval": 60,
        "StandardOutPath": log, "StandardErrorPath": log})


def cmd_auto_on(args) -> int:
    if sys.platform != "darwin":
        raise SyncError("자동 실행은 Mac에서만 설정할 수 있습니다.")
    path, domain = Path.home() / "Library" / "LaunchAgents" / f"{AGENT}.plist", f"gui/{os.getuid()}"
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_bytes(plist(args.home.resolve()))
    subprocess.run(["launchctl", "bootout", f"{domain}/{AGENT}"], capture_output=True)
    done = subprocess.run(["launchctl", "bootstrap", domain, str(path)], capture_output=True, text=True)
    if done.returncode:
        raise SyncError(f"자동 실행을 설정하지 못했습니다: {done.stderr.strip()}")
    print("매일 저녁 모의투자가 끝나면 자동으로 보냅니다.")
    return 0


def cmd_auto_off(_args) -> int:
    subprocess.run(["launchctl", "bootout", f"gui/{os.getuid()}/{AGENT}"], capture_output=True)
    (Path.home() / "Library" / "LaunchAgents" / f"{AGENT}.plist").unlink(missing_ok=True)
    print("자동 실행을 해제했습니다.")
    return 0


def main(argv=None) -> int:
    p = argparse.ArgumentParser(description="거래와 잔고를 내 구글 시트에 적기 (조회 전용)")
    p.add_argument("--home", type=Path, default=HOME)
    p.add_argument("command", choices=["setup", "run", "name", "add", "link", "check", "auto-on", "auto-off"])
    p.add_argument("words", nargs="*", help="name: 가운데 두 자리와 이름. link: 순서, 이름, 날짜")
    args = p.parse_args(argv)
    load_env()
    try:
        return {"setup": cmd_setup, "run": cmd_run, "name": cmd_name, "add": cmd_add, "link": cmd_link, "check": cmd_check, "auto-on": cmd_auto_on, "auto-off": cmd_auto_off}[args.command](args)
    except (SyncError, NhplugError, ValueError) as e:
        print(f"실패: {e}")
        return 1


if __name__ == "__main__":
    sys.exit(main())
