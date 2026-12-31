"""자동매매 프로그램(soxx_rule.py)의 상태를 '내 증권' 앱에 보여 주고, 앱에서 누른 정지와 시작을 전한다.

    python bot_link.py watch       계속 돌면서 상태를 보낸다 (자동 실행용)
    python bot_link.py show        지금 보낼 상태를 화면에 보여 주기만 한다
    python bot_link.py auto-on     Mac이 켜져 있는 동안 늘 돌게 한다 (auto-off로 해제)

증권사 API를 부르지 않고 주문도 하지 않는다. 매매 프로그램의 폴더에서 바꾸는 파일은 정지 표시(STOP) 하나뿐이다.
시작은 이 Mac에서 이미 켜 둔 계좌와 금액 그대로, 사람이 직접 멈춘 것만 푼다. 프로그램이 스스로 멈춘 것은 이 Mac에서만 풀 수 있다.
"""
from __future__ import annotations

import argparse
import fcntl
import json
import os
import plistlib
import re
import sqlite3
import subprocess
import sys
import time
from datetime import datetime, timedelta, timezone
from pathlib import Path

import requests

HOME = Path.home() / "StockData"
AGENT, BOT_AGENT = "local.stockdata.botlink", "local.stockdata.soxx"
BY_APP, BY_HAND = "앱에서 멈춤", "직접 멈춤"
START_LIMIT = 600         # 이보다 오래된 시작 요청은 버린다. Mac이 꺼졌다 켜져 뒤늦게 시작되는 일을 막는다
LATE = timedelta(minutes=6)      # 예정된 확인이 이만큼 지나도 안 돌면 건너뛴 것으로 본다
# 매매 프로그램의 묶음: 이름, 신호를 보는 종목, 사고파는 종목, 장부에 조각 수를 적는 이름
BUNDLES = {"semi": ("반도체", "SOXX", ("SOXX", "SOXL"), "split"), "nasdaq": ("나스닥", "QQQ", ("QQQM", "QLD"), "nasdaq:split"), "sp": ("S&P500", "SPY", ("SPYM", "SSO"), "sp:split")}
PARK = "SGOV"             # 쉬는 달러를 넣어 두는 초단기 국채 ETF. 사고파는 신호가 없다
PRICE_EVERY = 600         # 가진 ETF의 시세를 새로 받는 간격(초)
DIV_EVERY = 6 * 3600      # 분배금 발표를 새로 받는 간격(초)
UNTAXED = {PARK}          # 미국에서 배당세를 떼지 않는 종목. 실제 입금 기록으로 확인한 것은 미국 국채 ETF뿐이다
TAX = 0.15                # 나머지 ETF의 분배금에서 미국이 떼는 세금
RIVALS = ("SPY", "QQQ", "SOXX")      # 수익률을 견줄 지수(S&P500, 나스닥100, 반도체)를 따라가는 ETF
TREND_SIZE = 60           # 앱에 보내는 수익률 점의 수. 상태를 담는 칸이 작아 오래된 것은 드문드문 보낸다
STATUS_SIZE = 7600        # 구글 시트의 스크립트는 상태가 8,000자를 넘으면 받지 않는다
FEE = 0.001               # 매매 프로그램의 장부와 같은 수수료


def hide(text) -> str:
    """계좌번호처럼 긴 숫자를 가린다."""
    return re.sub(r"\d[\d-]{7,}\d", lambda m: m[0] if re.fullmatch(r"\d{4}-\d\d-\d\d", m[0]) else "****", str(text or "")).strip()[:300]


def read_json(path: Path) -> dict:
    try:
        out = json.loads(path.read_text(encoding="utf-8"))
        return out if isinstance(out, dict) else {}
    except (OSError, ValueError):
        return {}


# ---------------------------------------------------------------- 매매 프로그램 살피기

def read_book(path: Path) -> dict | None:
    if not path.exists():
        return None
    db = sqlite3.connect(f"file:{path}?mode=ro", uri=True, timeout=5)
    try:
        meta = {k: json.loads(v) for k, v in db.execute("SELECT key, value FROM meta")}
        rows = db.execute("SELECT id, day, side, code, qty, filled, amount, status, no, note FROM orders ORDER BY id").fetchall()
        # 매매 프로그램이 장부에 적은 분배금. 옛 장부에는 이 표가 없다
        income = {(c, ex): float(a) for c, ex, a in db.execute("SELECT code, ex, amount FROM income")} if db.execute("SELECT 1 FROM sqlite_master WHERE type='table' AND name='income'").fetchone() else {}
    finally:
        db.close()
    held, cash = {}, float(meta.get("capital") or 0)
    for _, _, side, code, _, filled, amount, *_ in rows:
        h = held.setdefault(code, {"qty": 0, "cost": 0.0})
        if side == "buy":
            h["qty"], h["cost"], cash = h["qty"] + filled, h["cost"] + amount, cash - amount * (1 + FEE)
        else:
            h["cost"] -= h["cost"] * filled / h["qty"] if h["qty"] else 0
            h["qty"], cash = h["qty"] - filled, cash + amount * (1 - FEE)
    pots, bundles = meta.get("pots") or {"semi": meta.get("capital")}, []
    for key in meta.get("weights") or {"semi": 1}:
        if key in BUNDLES:
            name, signal, codes, split = BUNDLES[key]        # 일봉 신호보다 먼저 산 조각(ahead)이 더 많으면 그 수를 보인다. 매매 프로그램의 shown_units와 같다
            bundles.append({"name": name, "signal": signal, "pot": round(float(pots.get(key) or 0), 2), "units": max((meta.get(split) or {}).get("units", 0), meta.get(split.replace("split", "ahead")) or 0),
                            "codes": [[c, held.get(c, {"qty": 0})["qty"]] for c in codes]})
    return {"capital": meta.get("capital"), "bundles": bundles, "park": bool(meta.get("park")), "cash": round(cash, 2), "asking": meta.get("asking") or 0, "closing": bool(meta.get("closing")),
            "held": [{"code": c, "qty": h["qty"], "avg": round(h["cost"] / h["qty"], 2)} for c, h in held.items() if h["qty"] > 0],
            "income": income,
            "unknown": sum(r[7] == "sending" or r[7] == "sent" and not r[8] for r in rows),
            "fills": [[r[0], r[5], round(r[6], 2)] for r in rows if r[5]],
            "moves": [[f"{r[1][:4]}-{r[1][4:6]}-{r[1][6:]}", r[3], r[5] if r[2] == "buy" else -r[5]] for r in rows if r[5]],
            "deals": [(f"{r[1][:4]}-{r[1][4:6]}-{r[1][6:]}", -r[6] * (1 + FEE) if r[2] == "buy" else r[6] * (1 - FEE)) for r in rows if r[5]],
            "orders": [{"day": f"{r[1][:4]}-{r[1][4:6]}-{r[1][6:]}", "side": r[2], "code": r[3], "qty": r[4], "filled": r[5],
                        "price": round(r[6] / r[5], 2) if r[5] else 0, "status": r[7], "note": hide(r[9])[:80]} for r in rows[:-11:-1]]}


def last_tick(agent: Path, now: datetime) -> datetime | None:
    """등록된 자동 실행 시각 가운데 가장 최근 것. 등록한 뒤로 아직 없었으면 None."""
    try:
        times, since = plistlib.loads(agent.read_bytes()).get("StartCalendarInterval") or [], datetime.fromtimestamp(agent.stat().st_mtime)
    except (OSError, ValueError, plistlib.InvalidFileException):
        return None
    ticks = []
    for back in range(8):
        d = now.date() - timedelta(days=back)
        for t in [times] if isinstance(times, dict) else times:
            if "Weekday" not in t or t["Weekday"] % 7 == d.isoweekday() % 7:
                ticks.append(datetime(d.year, d.month, d.day, t.get("Hour", 0), t.get("Minute", 0)))
    ticks = [t for t in ticks if since < t <= now]
    return max(ticks) if ticks else None


def scheduled(agent: str = BOT_AGENT) -> bool:
    return sys.platform != "darwin" or subprocess.run(["launchctl", "print", f"gui/{os.getuid()}/{agent}"], capture_output=True).returncode == 0


def last_words(log: Path) -> str:
    """기록에 남은 마지막 신호 설명."""
    try:
        with open(log, "rb") as f:
            f.seek(max(0, f.seek(0, 2) - 20000))
            lines = f.read().decode("utf-8", "ignore").splitlines()
    except OSError:
        return ""
    at = max((i for i, s in enumerate(lines) if re.match(r"\[[\d :-]+\] 기준일 ", s)), default=None)
    if at is None:
        return ""
    more = []
    for s in lines[at + 1:at + 4]:              # 신호를 보는 종목마다 한 줄씩 이어진다
        if not re.match(r"[A-Z]{2,5} \d", s):
            break
        more.append(s)
    return "\n".join(hide(s) for s in [re.sub(r"^\[.*?\] ", "", lines[at]), *more])


def look(bot: Path, now: datetime, agent: Path | None = None, known: dict | None = None) -> dict:
    """앱에 보낼 상태. state는 on(도는 중), warn(살펴볼 것 있음), stop(정지), off(실제 주문 꺼짐)."""
    agent = agent or Path.home() / "Library" / "LaunchAgents" / f"{BOT_AGENT}.plist"
    conf, seen, out = read_json(bot / "trade.json"), bot / "seen.json", {"warn": [], "canStart": False}
    try:
        book = read_book(bot / "book.db")
    except (sqlite3.Error, ValueError, TypeError) as e:
        book = None
        out["warn"].append(f"장부를 읽지 못했습니다 ({type(e).__name__}).")
    real, reason = conf.get("mode") == "real", stop_reason(bot)
    ran = datetime.fromtimestamp(seen.stat().st_mtime) if seen.exists() else None
    tick = last_tick(agent, now)
    if not scheduled():
        out["warn"].append("자동 실행이 꺼져 있습니다. iMac에서 auto-on을 실행해 주세요.")
    elif tick and now - tick > LATE and (not ran or ran < tick):
        out["warn"].append(f"{tick:%m/%d %H:%M}에 예정된 확인이 돌지 않았습니다. iMac이 잠들어 있었는지 봐 주세요.")
    error = hide(read_json(seen).get("error"))
    if error and not error.startswith("정지를 눌러"):
        out["warn"].append(f"마지막 확인에서 주문하지 않은 이유: {error}")
    if book:
        if book["asking"]:
            out["warn"].append("손실이 커서 계속할지 묻고 있습니다. 답할 때까지 새로 사지 않습니다. iMac에서 continue나 quit으로 답해 주세요.")
        if book["closing"]:
            out["warn"].append("산 것을 모두 팔고 끝내는 중입니다.")
        if book["unknown"]:
            out["warn"].append(f"결과를 모르는 주문이 {book['unknown']}건 있습니다. 증권 앱에서 확인해 주세요.")
        out |= {k: book[k] for k in ("capital", "cash", "held", "orders", "bundles", "park")}
        if known is not None or book["income"]:
            out["dividends"] = dividends(book["moves"], known or {}, book["income"])
    out["state"] = "off" if not real else "stop" if reason is not None else "warn" if out["warn"] else "on"
    out["reason"] = hide(reason)
    out["canStart"] = out["state"] == "stop" and reason in (BY_APP, BY_HAND) and bool(book) and not book["unknown"]
    out["ran"], out["signal"] = ran.strftime("%Y-%m-%d %H:%M") if ran else "", last_words(bot / "soxx.log")
    lines = out["signal"].split("\n")
    for g in out.get("bundles", []):            # 기록에서 묶음마다 신호와 시세 줄을 찾는다. 아직 확인한 적이 없으면 빈칸
        zone = re.search(re.escape(g["name"]) + r" (사는|그대로 두는|파는) 구간", lines[0])
        g["zone"] = zone[1] if zone else ""
        g["line"] = next((s for s in lines[1:] if s.startswith(g["signal"] + " ")), "") if zone else ""
    return out


def fetch_prices(codes: list[str]) -> dict[str, float]:
    """가진 ETF의 최근 가격(달러). 비중을 보여 주는 데만 쓴다. 종목 이름만 보내고, 받지 못한 것은 뺀다."""
    out = {}
    for code in codes:
        try:
            res = requests.get(f"https://query1.finance.yahoo.com/v8/finance/chart/{code}", params={"range": "1d", "interval": "1d"}, timeout=8, headers={"User-Agent": "Mozilla/5.0"})
            res.raise_for_status()
            price = float(res.json()["chart"]["result"][0]["meta"]["regularMarketPrice"])
            if price > 0:
                out[code] = round(price, 2)
        except (requests.RequestException, KeyError, IndexError, TypeError, ValueError):
            break                               # 막혔으면 나머지도 기다리지 않는다. 앱은 산 가격으로 계산한다
    return out


def fetch_closes(codes: list[str], start: str) -> dict[str, dict[str, tuple[float, float]]]:
    """start 앞뒤부터 날마다의 (종가, 분배금까지 넣은 종가). 장이 열려 있으면 오늘 칸은 지금 가격이다. 하나라도 못 받으면 오류를 낸다."""
    out, since = {}, int((datetime.fromisoformat(start).replace(tzinfo=timezone.utc) - timedelta(days=10)).timestamp())
    for code in codes:
        res = requests.get(f"https://query1.finance.yahoo.com/v8/finance/chart/{code}", timeout=8, headers={"User-Agent": "Mozilla/5.0"},
                           params={"period1": since, "period2": int(time.time()) + 86400, "interval": "1d"})
        res.raise_for_status()
        got = res.json()["chart"]["result"][0]
        shift, raw, full = got["meta"].get("gmtoffset", -18000), got["indicators"]["quote"][0]["close"], got["indicators"]["adjclose"][0]["adjclose"]
        out[code] = {f"{datetime.fromtimestamp(t + shift, timezone.utc):%Y-%m-%d}": (float(a), float(b)) for t, a, b in zip(got["timestamp"], raw, full) if a and b}
    return out


def trend(book: dict, closes: dict, known: dict, base: str) -> list[list[int]]:
    """base 날의 종가를 0으로 둔 날마다의 수익률 [[YYMMDD, 자동매매, S&P500, 나스닥100, 반도체]], 0.01% 단위. 분배금은 양쪽 모두 넣는다."""
    days = sorted(set.intersection(*(set(closes[c]) for c in RIVALS)))
    first = next((d for d in reversed(days) if d <= base), None)
    if not first or not book.get("capital"):
        return []
    out = []
    for day in days[days.index(first):]:
        moves, worth = [m for m in book["moves"] if m[0] <= day], book["capital"] + sum(v for d, v in book["deals"] if d <= day)
        for code in {m[1] for m in moves}:
            qty = sum(m[2] for m in moves if m[1] == code)
            if qty:
                worth += qty * closes[code][max(d for d in closes[code] if d <= day)][0]
        worth += dividends(moves, {c: {x: a for x, a in v.items() if x <= day} for c, v in known.items()}, {k: a for k, a in book["income"].items() if k[1] <= day})["all"]
        out.append([int(day[2:].replace("-", "")), *(round(10000 * (v - 1)) for v in (worth / book["capital"], *(closes[c][day][1] / closes[c][first][1] for c in RIVALS)))])
    return thin(out)


def thin(points: list, size: int = TREND_SIZE) -> list:
    """최근 절반은 그대로 두고, 그 앞은 고른 간격으로 남긴다. 첫 점은 늘 남는다."""
    if len(points) <= size:
        return points
    near = size // 2
    old, far = points[:-near], size - near
    return [old[i * (len(old) - 1) // (far - 1)] for i in range(far)] + points[-near:]


def fetch_dividends(moves: list, known: dict) -> dict:
    """산 적이 있는 ETF의 1주당 분배금 {종목: {권리락일: 달러}}. 한 번 받은 값은 바꾸지 않는다(나중에 주식이 나뉘면 야후가 옛 값을 고친다)."""
    out, first = {c: dict(v) for c, v in known.items()}, {}
    for day, code, _ in moves:
        first[code] = min(day, first.get(code, day))
    for code, day in first.items():
        start = int(datetime.fromisoformat(day).replace(tzinfo=timezone.utc).timestamp())
        res = requests.get(f"https://query1.finance.yahoo.com/v8/finance/chart/{code}", timeout=8, headers={"User-Agent": "Mozilla/5.0"},
                           params={"period1": start, "period2": int(time.time()) + 86400, "interval": "1d", "events": "div"})
        res.raise_for_status()
        for v in (res.json()["chart"]["result"][0].get("events") or {}).get("dividends", {}).values():
            if float(v["amount"]) > 0:
                out.setdefault(code, {}).setdefault(f"{datetime.fromtimestamp(v['date'], timezone.utc):%Y-%m-%d}", float(v["amount"]))
    return out


def dividends(moves: list, known: dict, booked: dict = {}) -> dict:
    """장부의 수량으로 계산한 세금 뺀 분배금(달러). 권리락일 전날까지 산 주식만 받는다. all은 모두 더한 것, now는 지금 가진 종목이 이번에 사서 받은 것.
    매매 프로그램이 이미 장부에 적은 것(booked)은 그 금액을 써서 두 번 더하지 않는다. 같은 계좌에 사용자가 따로 산 주식이 있어도 섞이지 않게, 입금 기록이 아니라 매매 프로그램의 장부로 센다."""
    total, now = 0.0, {}
    for code in sorted({*known, *(c for c, _ in booked)}):
        paid = {**{ex: 0.0 for c, ex in booked if c == code}, **known.get(code, {})}
        qty, run = 0, 0.0
        # 같은 날이면 분배금이 먼저다. 그날 산 것은 못 받고, 그날 판 것은 받는다
        for day, kind, n in sorted([(d, 0, a) for d, a in paid.items()] + [(d, 1, q) for d, c, q in moves if c == code], key=lambda x: x[:2]):
            if kind:
                qty += n
                run = run if qty > 0 else 0.0
            elif qty > 0 or (code, day) in booked:
                got = booked.get((code, day), qty * n * (1 if code in UNTAXED else 1 - TAX))
                total, run = total + got, run + got
        if qty > 0 and run:
            now[code] = round(run, 2)
    return {"all": round(total, 2), "now": now}


def stop_reason(bot: Path) -> str | None:
    try:
        return (bot / "STOP").read_text(encoding="utf-8").strip()
    except FileNotFoundError:
        return None


# ---------------------------------------------------------------- 앱에서 누른 것

def stop(bot: Path) -> str:
    try:
        with open(bot / "STOP", "x", encoding="utf-8") as f:      # 이미 멈춰 있으면 그 이유를 덮어쓰지 않는다
            f.write(BY_APP + "\n")
    except FileExistsError:
        return "이미 멈춰 있습니다."
    return "멈췄습니다. 새 주문을 내지 않습니다."


def start(bot: Path) -> str | None:
    """정지를 푼다. 지금 매매를 확인하는 중이면 None을 돌려주고 다음에 다시 해 본다."""
    with open(bot / "run.lock", "a") as lock:
        try:
            fcntl.flock(lock, fcntl.LOCK_EX | fcntl.LOCK_NB)
        except OSError:
            return None
        if read_json(bot / "trade.json").get("mode") != "real":
            return "시작하지 않았습니다. 실제 주문은 iMac에서 real-on으로 직접 켜야 합니다."
        reason = stop_reason(bot)
        if reason is None:
            return "이미 돌고 있습니다."
        if reason not in (BY_APP, BY_HAND):
            return "시작하지 않았습니다. 프로그램이 문제를 발견해 스스로 멈췄으니 iMac에서 resume으로 확인하고 풀어 주세요."
        try:
            book = read_book(bot / "book.db")
        except (sqlite3.Error, ValueError, TypeError):
            book = None
        if not book or book["unknown"]:
            return "시작하지 않았습니다. 장부에 결과를 모르는 주문이 있거나 장부를 읽지 못했습니다. iMac에서 resume을 실행해 주세요."
        (bot / "STOP").unlink()
        return "다시 시작했습니다. 다음 확인 시각부터 규칙대로 주문합니다."


def obey(bot: Path, command, done: dict) -> dict:
    """새 요청이면 따르고 결과를 돌려준다. 같은 요청은 두 번 하지 않는다."""
    if not isinstance(command, dict) or not command.get("id") or command["id"] == done.get("id"):
        return done
    act, age = command.get("act"), command.get("age")
    if act == "stop":
        result = stop(bot)
    elif act == "start":
        fresh = isinstance(age, (int, float)) and 0 <= age <= START_LIMIT
        result = start(bot) if fresh else "시작하지 않았습니다. 요청한 지 10분이 넘었습니다. 다시 눌러 주세요."
        if result is None:
            return done
    else:
        result = "모르는 요청이라 따르지 않았습니다."
    print(f"[{datetime.now():%Y-%m-%d %H:%M:%S}] 앱 요청 {act}: {result}", flush=True)
    return {"id": command["id"], "act": act, "result": result, "at": f"{datetime.now():%Y-%m-%d %H:%M}"}


# ---------------------------------------------------------------- 보내기

def post(home: Path, status: dict) -> dict:
    conf = read_json(home / "note.json")
    if not conf.get("url") or not conf.get("key"):
        raise OSError("note.json이 없습니다. run_note.sh로 구글 시트를 먼저 연결해 주세요.")
    if status.get("trend") and len(json.dumps(status, ensure_ascii=False)) > STATUS_SIZE:      # 그래프 때문에 상태를 못 보내는 일이 없게 한다
        status = {k: v for k, v in status.items() if k != "trend"}
    out = requests.post(conf["url"], data=json.dumps({"action": "beat", "status": status, "key": conf["key"]}).encode(), timeout=30, headers={"content-type": "text/plain"}).json()
    if not out.get("ok"):
        raise OSError("구글 시트의 스크립트를 새 것으로 바꿔 배포해 주세요." if out.get("error") == "unauthorized" else f"시트 오류: {out.get('error')}")
    return out


def busy_hours(now: datetime) -> bool:
    """매매 프로그램이 도는 시간대. 여름과 겨울을 모두 덮는다."""
    return now.hour in (22, 23, 0, 1)


def quiet(now: datetime) -> bool:
    """매매 프로그램과 겹치지 않는 때인지. 이 시간대에는 15분마다(5, 20, 35, 50분) 돌므로 바로 뒤에만 증권사에 묻는다."""
    return not busy_hours(now) or now.minute % 15 in (7, 8, 9, 10)


def sync_note(home: Path) -> None:
    """체결이 생기면 저녁까지 기다리지 않고 계좌와 매매 일지를 새로 읽게 한다."""
    try:
        with open(home / "note.log", "a") as log:
            subprocess.run([sys.executable, str(Path(__file__).resolve().parent / "note_sync.py"), "--home", str(home), "run"], stdout=log, stderr=log, timeout=420)
    except (OSError, subprocess.TimeoutExpired) as e:
        print(f"계좌를 새로 읽지 못했습니다: {type(e).__name__}", flush=True)


def turn(home: Path, memory: dict, now: datetime) -> dict:
    """한 번 살피고 보내고 따른다. 바뀐 기억을 돌려준다."""
    bot = home / "soxx"
    prices = {"prices": memory.get("prices") or {}, "trend": memory.get("trend") or []}
    known = memory.get("dividends")
    out = post(home, {**look(bot, now, known=known), **prices, "done": memory.get("done") or {}})
    done = obey(bot, out.get("command"), memory.get("done") or {})
    if done != memory.get("done"):
        memory = {**memory, "done": done}
        save(home, memory)                      # 보내다 실패해도 같은 요청을 다시 하지 않게 먼저 적는다
        post(home, {**look(bot, now, known=known), **prices, "done": done})
    return memory


def save(home: Path, memory: dict) -> None:
    temp = home / "botlink.tmp"
    temp.write_text(json.dumps(memory, ensure_ascii=False), encoding="utf-8")
    os.replace(temp, home / "botlink.json")


def cmd_watch(args) -> int:
    with open(args.home / "botlink.lock", "w") as lock:
        try:
            fcntl.flock(lock, fcntl.LOCK_EX | fcntl.LOCK_NB)
        except OSError:
            print("이미 돌고 있습니다.")
            return 0
        memory, trouble, asked = read_json(args.home / "botlink.json"), None, (0.0, [])
        checked, owned, drawn = None, None, None
        while True:
            now = datetime.now()
            try:
                memory = turn(args.home, memory, now)
                error = ""
                book = read_book(args.home / "soxx" / "book.db")
                fills, codes = (book["fills"], [h["code"] for h in book["held"]]) if book else ([], [])
                if codes != asked[1] or time.monotonic() - asked[0] >= PRICE_EVERY:      # 새 종목을 사면 바로, 아니면 10분마다
                    asked = (time.monotonic(), codes)
                    memory = {**memory, "prices": fetch_prices(codes)}
                ever = sorted({m[1] for m in book["moves"]}) if book else []
                if ever and (checked is None or ever != owned or time.monotonic() - checked >= DIV_EVERY):
                    checked, owned = time.monotonic(), ever
                    try:
                        memory = {**memory, "dividends": fetch_dividends(book["moves"], memory.get("dividends") or {})}
                        save(args.home, memory)
                    except (requests.RequestException, KeyError, IndexError, TypeError, ValueError):
                        checked -= DIV_EVERY - PRICE_EVERY      # 못 받으면 앞서 받은 값을 두고 10분 뒤에 다시 받는다
                if book and (memory.get("trendFrom") or book["moves"]) and (drawn is None or codes != drawn[1] or time.monotonic() - drawn[0] >= (PRICE_EVERY if now.hour >= 22 or now.hour < 7 else 3600)):
                    drawn = (time.monotonic(), codes)
                    base = memory.get("trendFrom") or f"{datetime.fromisoformat(min(m[0] for m in book['moves'])) - timedelta(days=1):%Y-%m-%d}"      # 정해 둔 날이 없으면 처음 산 날의 전날
                    try:
                        memory = {**memory, "trend": trend(book, fetch_closes(sorted({*RIVALS, *ever}), base), memory.get("dividends") or {}, base)}
                    except (requests.RequestException, KeyError, IndexError, TypeError, ValueError):
                        pass                    # 앞서 받은 것을 그대로 보인다
                if fills != memory.get("fills", []) and quiet(now):
                    memory = {**memory, "fills": fills}
                    save(args.home, memory)
                    sync_note(args.home)
            except requests.RequestException as e:
                error = f"구글 시트에 닿지 못했습니다 ({type(e).__name__})"
            except Exception as e:              # 상태를 못 보내도 끝내지 않는다. 앱에는 연락 끊김으로 보인다
                error = f"{type(e).__name__}: {hide(e)}"
            if error != trouble:
                print(f"[{now:%Y-%m-%d %H:%M}] {error or '앱에 상태를 보내고 있습니다.'}", flush=True)
                trouble = error
            time.sleep(20 if busy_hours(now) else 60)


def cmd_show(args) -> int:
    print(json.dumps(look(args.home / "soxx", datetime.now()), ensure_ascii=False, indent=1))
    return 0


def cmd_auto_on(args) -> int:
    if sys.platform != "darwin":
        print("자동 실행은 Mac에서만 설정할 수 있습니다.")
        return 1
    post(args.home, {**look(args.home / "soxx", datetime.now()), "done": read_json(args.home / "botlink.json").get("done") or {}})      # 연결이 안 되면 여기서 멈춘다
    if not (args.home / "botlink.json").exists():       # 전에 있던 체결은 새 체결로 보지 않는다
        book = read_book(args.home / "soxx" / "book.db")
        save(args.home, {"fills": book["fills"] if book else []})
    path, domain, log = Path.home() / "Library" / "LaunchAgents" / f"{AGENT}.plist", f"gui/{os.getuid()}", str(args.home / "botlink.log")
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_bytes(plistlib.dumps({"Label": AGENT, "ProgramArguments": [sys.executable, str(Path(__file__).resolve()), "--home", str(args.home.resolve()), "watch"],
                                     "WorkingDirectory": str(args.home.resolve()), "RunAtLoad": True, "KeepAlive": True, "ThrottleInterval": 60, "StandardOutPath": log, "StandardErrorPath": log}))
    subprocess.run(["launchctl", "bootout", f"{domain}/{AGENT}"], capture_output=True)
    for _ in range(5):                          # 앞의 것이 끝나는 데 잠깐 걸릴 수 있다
        done = subprocess.run(["launchctl", "bootstrap", domain, str(path)], capture_output=True, text=True)
        if not done.returncode:
            print("연결했습니다. 앱의 계좌 화면에서 자동매매 상태를 볼 수 있습니다.")
            return 0
        time.sleep(2)
    print(f"자동 실행을 설정하지 못했습니다: {done.stderr.strip()}")
    return 1


def cmd_auto_off(_args) -> int:
    subprocess.run(["launchctl", "bootout", f"gui/{os.getuid()}/{AGENT}"], capture_output=True)
    (Path.home() / "Library" / "LaunchAgents" / f"{AGENT}.plist").unlink(missing_ok=True)
    print("앱과의 연결을 껐습니다. 매매 프로그램은 그대로 돕니다.")
    return 0


def main(argv=None) -> int:
    p = argparse.ArgumentParser(description="자동매매 상태를 앱에 보여 주기")
    p.add_argument("--home", type=Path, default=HOME)
    p.add_argument("command", choices=["watch", "show", "auto-on", "auto-off"])
    args = p.parse_args(argv)
    try:
        return {"watch": cmd_watch, "show": cmd_show, "auto-on": cmd_auto_on, "auto-off": cmd_auto_off}[args.command](args)
    except (OSError, ValueError, sqlite3.Error) as e:
        print(f"실패: {hide(e)}")
        return 1


if __name__ == "__main__":
    sys.exit(main())
