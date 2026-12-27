"""나무증권의 거래내역과 잔고, 모의투자 결과를 읽어 내 구글 시트에 적는다. 조회만 하며 주문 기능은 없다.

    python note_sync.py setup      시트 주소와 키를 저장하고 계좌 이름을 정한다
    python note_sync.py run        지금 읽어서 보낸다
    python note_sync.py check      계좌마다 무엇이 읽히는지 살펴본다 (보내지 않으며, 금액과 계좌번호는 가린다)
    python note_sync.py auto-on    매일 저녁 모의투자가 끝나면 자동으로 보낸다 (Mac)
    python note_sync.py auto-off   자동 실행 해제

계좌번호는 이 Mac의 ~/StockData/note.json에만 저장하고, 시트에는 정한 계좌 이름만 보낸다.
"""
from __future__ import annotations

import argparse
import getpass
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
# 이 프로그램이 부를 수 있는 주소는 조회용 네 개뿐이다.
ALLOWED = {"/n2/acctinfo", TRADES, ASSETS, BALANCE}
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


def parse_trades(rows: list[dict]) -> tuple[list[dict], int]:
    """거래 목록과 원화가 아니어서 뺀 건수. 상대방 이름과 계좌 표시는 읽지 않는다."""
    out, foreign = [], 0
    for r in rows:
        when, what = day(r.get("ral_trd_dt")) or day(r.get("trd_dt")), kind(r.get("sps_cd_krl_anm"))
        if not when or not what:
            continue
        if not won(r.get("cur_cd")):
            foreign += 1
            continue
        qty, price, amount = num(r.get("trd_qty")), num(r.get("trd_uit_pr")), num(r.get("trd_amt"))
        stock = what in ("매수", "매도", "입고", "출고")
        if stock and qty <= 0 or not stock and not amount and not num(r.get("int_amt")):
            continue
        named = stock or what == "배당"
        out.append({"date": when, "type": what, "code": code_of(r.get("iem_cd")) if named else "",
                    "name": str(r.get("iem_nm") or "").strip() if named else "",
                    "qty": tidy(qty) if stock else 0, "price": tidy(price) if stock else 0,
                    "amount": tidy(abs(amount) or (qty * price if stock else abs(num(r.get("int_amt"))))),
                    "fee": tidy(num(r.get("trd_orn_fee"))), "tax": tidy(num(r.get("tax_sum")))})
    return out, foreign


def trade_body(act_no: str, start: date, end: date) -> dict:
    return {"iqr_tp_cd": "1", "iqr_rge_cd": "2", "act_no": act_no, "iqr_sta_dt": start.strftime("%Y%m%d"), "iqr_end_dt": end.strftime("%Y%m%d"),
            "iem_llf_cd": "00", "act_trd_dtl_cd": "00"}


def asset_body(act_no: str) -> dict:
    return {"act_no": act_no, "eal_aly_cd": "2", "aet_bse": "2", "qut_dit_cd": "UNT", "aly_qut_cd": "1"}


def fetch_trades(act_no: str, start: date, end: date) -> tuple[list[dict], date, str, int]:
    """새 기간부터 1년씩 거꾸로 읽는다. 오래된 기간이 안 되면 읽은 데까지만 돌려준다."""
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


def fetch_assets(act_no: str) -> tuple[list[dict], float, int]:
    pages = ask(ASSETS, asset_body(act_no))
    head = next((p["Output_0"] for p in reversed(pages) if p.get("Output_0")), None)
    if not isinstance(head, dict):
        raise SyncError(f"잔고가 없는 응답입니다: {status_of(pages[0])[1] or '메시지 없음'}")
    held, foreign = [], 0
    for r in (r for p in pages for r in (p.get("Output_1") or [])):
        qty = num(r.get("itg_bnc_qty"))
        if qty <= 0:
            continue
        if not won(r.get("cur_cd")):
            foreign += 1
            continue
        # 펀드처럼 구글에 시세가 없는 상품은 증권사 평가금액으로 1단위 값을 구해 보낸다
        held.append({"code": code_of(r.get("iem_cd")), "name": str(r.get("iem_nm") or "").strip(), "qty": tidy(qty),
                     "avg": tidy(num(r.get("byn_amt")) / qty or num(r.get("phs_pr"))), "manual": tidy(num(r.get("eal_amt")) / qty)})
    merged: dict[str, dict] = {}
    for h in held:              # 같은 종목이 여러 줄이면 합친다
        k = h["code"] or h["name"]
        if k in merged:
            a, total = merged[k], merged[k]["qty"] + h["qty"]
            a["avg"] = tidy((a["avg"] * a["qty"] + h["avg"] * h["qty"]) / total)
            a["manual"] = tidy((a["manual"] * a["qty"] + h["manual"] * h["qty"]) / total)
            a["qty"] = tidy(total)
        else:
            merged[k] = h
    return list(merged.values()), tidy(num(head.get("nxt2_dd_dca", head.get("dca")))), foreign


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
    if conf["accounts"]:
        text = input("과거 거래를 언제부터 읽을까요? (예: 2020-01-01, Enter는 5년 전부터) ").strip()
        start = date.fromisoformat(text) if text else date.today() - timedelta(days=365 * 5)
        for a in conf["accounts"]:
            a["since"] = start.isoformat()
    save_conf(args.home, conf)
    return cmd_run(args)


def cmd_check(args) -> int:
    """채팅에 붙여넣어도 되도록 금액, 계좌번호, 상대방 이름 없이 구조만 보여 준다."""
    today, named = date.today(), {}
    try:
        named = {a["no"]: a for a in load_conf(args.home)["accounts"]}
    except SyncError:
        pass

    def tell(label: str, path: str, body: dict, no: str) -> list[dict]:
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

    accounts = [a for p in ask("/n2/acctinfo", {}) for a in (p.get("Output_0") or [])]
    print(f"API가 알려 준 계좌 {len(accounts)}개")
    for i, a in enumerate(accounts, 1):
        no, mock = str(a["acct_no"]).strip(), str(a.get("acct_type")).strip() == "03"
        print(f"\n{i}. {masked(no)}, 구분 {a.get('acct_type')}, 이름 {named[no]['name'] if no in named else '(안 정함)'}")
        if mock:
            print("  모의투자용 계좌라 건너뜁니다.")
            continue
        tell("자산현황", ASSETS, asset_body(no), no)
        tell("주식잔고", BALANCE, {"act_no": no, "bnc_bse_cd": "5", "ltg_aot_dit_cd": "9", "aet_bse": "2", "qut_dit_cd": "UNT", "aly_qut_cd": "1"}, no)
        start, rows, to = date.fromisoformat(named[no]["since"]) if no in named else today - timedelta(days=364), [], today
        while to >= start:
            since = max(start, to - timedelta(days=364))
            rows += tell(f"거래 {since}~{to}", TRADES, trade_body(no, since, to), no)
            to = since - timedelta(days=1)
        groups: dict[tuple, int] = {}
        for r in rows:
            foreign, what = not won(r.get("cur_cd")), kind(r.get("sps_cd_krl_anm"))
            if foreign or what == "기타":
                k = (str(r.get("cur_cd")).strip() if foreign else "원화", what or "취소", str(r.get("sps_cd_krl_anm") or "").strip(), "수량 있음" if num(r.get("trd_qty")) else "수량 없음")
                groups[k] = groups.get(k, 0) + 1
        for (cur, what, text, qty), n in sorted(groups.items(), key=lambda x: -x[1]):
            print(f"    따로 볼 거래: {cur}, {what}, \"{text}\", {qty}, {n}건")
    print("\n확인이 끝났습니다. 이 화면에는 금액과 계좌번호가 없으니 그대로 붙여넣으셔도 됩니다.")
    return 0


def cmd_run(args) -> int:
    conf, today, accounts, failed = load_conf(args.home), date.today(), [], False
    for a in conf["accounts"]:
        item, notes = {"name": a["name"]}, []
        start = date.fromisoformat(a["done"]) - timedelta(days=OVERLAP_DAYS) if a.get("done") else date.fromisoformat(a["since"])
        try:
            trades, reached, note, foreign = fetch_trades(a["no"], start, today)
            item |= {"trades": trades, "from": reached.isoformat(), "to": today.isoformat()}
            if note:
                notes.append(note)
            if foreign:
                notes.append(f"원화가 아닌 거래 {foreign}건은 뺐습니다")
            unknown = sum(t["type"] == "기타" for t in trades)
            print(f"{a['name']}: 거래 {len(trades)}건 ({reached} ~ {today})" + (f", 종류를 모르는 것 {unknown}건" if unknown else ""))
        except (NhplugError, SyncError) as e:
            failed = True
            notes.append(f"거래내역 조회 실패: {e}")
        try:
            item["holdings"], item["cash"], foreign_held = fetch_assets(a["no"])
            if foreign_held:
                notes.append(f"해외 종목 {foreign_held}개는 뺐습니다")
            print(f"{a['name']}: 가진 종목 {len(item['holdings'])}개")
        except (NhplugError, SyncError) as e:
            failed = True
            notes.append(f"잔고 조회 실패: {e}")
        item["note"] = " / ".join(notes)[:300].replace(a["no"], "****")
        if item["note"]:
            print(f"{a['name']}: {item['note']}")
        accounts.append(item)
    try:
        paper = read_paper(args.home)
    except Exception as e:                     # 모의투자 판이 바뀌어도 거래와 잔고는 보낸다
        paper, failed = None, True
        print(f"모의투자 결과를 읽지 못했습니다: {type(e).__name__}: {e}")
    out = send(conf, {"action": "sync", "accounts": accounts, "paper": paper})
    for a, item in zip(conf["accounts"], accounts):
        if "trades" in item:
            a["done"] = today.isoformat()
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
    p.add_argument("command", choices=["setup", "run", "check", "auto-on", "auto-off"])
    args = p.parse_args(argv)
    load_env()
    try:
        return {"setup": cmd_setup, "run": cmd_run, "check": cmd_check, "auto-on": cmd_auto_on, "auto-off": cmd_auto_off}[args.command](args)
    except (SyncError, NhplugError, ValueError) as e:
        print(f"실패: {e}")
        return 1


if __name__ == "__main__":
    sys.exit(main())
