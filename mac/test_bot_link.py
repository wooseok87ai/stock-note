import fcntl
import json
import os
import plistlib
import sqlite3
import sys
from datetime import datetime
from pathlib import Path

import pytest

sys.path.insert(0, str(Path(__file__).parent))
import bot_link as b

NOW = datetime(2026, 12, 28, 23, 52)      # 월요일


@pytest.fixture
def bot(tmp_path, monkeypatch):
    monkeypatch.setattr(b, "scheduled", lambda *a: True)
    home = tmp_path / "soxx"
    home.mkdir()
    (home / "trade.json").write_text(json.dumps({"mode": "real", "account": "12345678901", "capital": 5000}))
    (home / "seen.json").write_text(json.dumps({"target": [0, 0], "error": ""}))
    os.utime(home / "seen.json", (NOW.timestamp() - 60,) * 2)
    db = sqlite3.connect(home / "book.db")
    db.execute("CREATE TABLE meta(key TEXT PRIMARY KEY, value TEXT)")
    db.execute("CREATE TABLE orders(id INTEGER PRIMARY KEY, day TEXT, stage TEXT, side TEXT, code TEXT, qty INTEGER, status TEXT, no INTEGER DEFAULT 0, filled INTEGER DEFAULT 0, amount REAL DEFAULT 0, note TEXT DEFAULT '')")
    db.execute("INSERT INTO meta VALUES('capital','5000')")
    db.commit()
    return home


def order(bot, side="buy", qty=10, filled=10, amount=1500, status="done", no=7):
    db = sqlite3.connect(bot / "book.db")
    db.execute("INSERT INTO orders(day,stage,side,code,qty,status,no,filled,amount) VALUES('20261228','open',?,'SOXX',?,?,?,?,?)", (side, qty, status, no, filled, amount))
    db.commit()


def agent(tmp_path, *times, made=datetime(2026, 12, 20)):
    path = tmp_path / "agent.plist"
    path.write_bytes(plistlib.dumps({"StartCalendarInterval": [{"Weekday": d, "Hour": h, "Minute": m} for d, h, m in times]}))
    os.utime(path, (made.timestamp(),) * 2)
    return path


def test_status_and_book(bot, tmp_path):
    order(bot)
    order(bot, "sell", 4, 4, 640)
    s = b.look(bot, NOW, agent(tmp_path, (1, 23, 50)))
    assert s["state"] == "on" and s["held"] == [{"code": "SOXX", "qty": 6, "avg": 150}] and s["cash"] == round(5000 - 1501.5 + 639.36, 2)
    assert "12345678901" not in json.dumps(s)
    (bot / "trade.json").write_text('{"mode": "alert"}')
    assert b.look(bot, NOW)["state"] == "off"


def test_missed_check_is_shown_only_for_scheduled_times(bot, tmp_path):
    os.utime(bot / "seen.json", (datetime(2026, 12, 28, 23, 36).timestamp(),) * 2)
    late = datetime(2026, 12, 28, 23, 58)
    assert "돌지 않았습니다" in b.look(bot, late, agent(tmp_path, (1, 23, 35), (1, 23, 50)))["warn"][0]
    assert b.look(bot, NOW, agent(tmp_path, (1, 23, 35), (1, 23, 50)))["state"] == "on"                      # 아직 도는 중일 수 있다
    assert b.look(bot, datetime(2027, 1, 2, 12), agent(tmp_path, (1, 23, 35)))["state"] == "on"              # 예정이 없던 시간은 오래돼도 괜찮다
    assert b.look(bot, late, agent(tmp_path, (1, 23, 50), made=datetime(2026, 12, 28, 23, 55)))["state"] == "on"      # 등록하기 전 시각


def test_warnings(bot):
    db = sqlite3.connect(bot / "book.db")
    db.execute("INSERT INTO meta VALUES('asking','1')")
    db.commit()
    (bot / "seen.json").write_text(json.dumps({"error": "계좌 12345678901 오류"}))
    s = b.look(bot, NOW)
    assert s["state"] == "warn" and any("묻고" in w for w in s["warn"]) and any("****" in w for w in s["warn"])


def test_stop_then_start(bot):
    assert "멈췄습니다" in b.stop(bot)
    s = b.look(bot, NOW)
    assert s["state"] == "stop" and s["canStart"]
    assert "다시 시작" in b.start(bot) and not (bot / "STOP").exists()
    (bot / "STOP").write_text("직접 멈춤\n")
    assert "다시 시작" in b.start(bot)


def test_start_is_refused_when_unsafe(bot):
    (bot / "STOP").write_text("SOXX 주문의 결과를 모릅니다\n")
    b.stop(bot)                                      # 문제로 멈춘 이유를 덮어쓰지 않는다
    assert not b.look(bot, NOW)["canStart"] and "resume" in b.start(bot) and "결과를 모릅니다" in (bot / "STOP").read_text()
    (bot / "STOP").write_text(b.BY_APP)
    order(bot, status="sending", no=0, filled=0, amount=0)
    assert "resume" in b.start(bot) and (bot / "STOP").exists()
    (bot / "trade.json").write_text('{"mode": "alert"}')
    assert "real-on" in b.start(bot) and (bot / "STOP").exists()
    (bot / "trade.json").unlink()
    assert "real-on" in b.start(bot)


def test_start_waits_while_program_runs(bot):
    b.stop(bot)
    with open(bot / "run.lock", "w") as lock:
        fcntl.flock(lock, fcntl.LOCK_EX)
        assert b.obey(bot, {"id": "a", "act": "start", "age": 5}, {}) == {}
    assert b.obey(bot, {"id": "a", "act": "start", "age": 30}, {})["id"] == "a" and not (bot / "STOP").exists()


def test_commands_run_once_and_old_start_expires(bot):
    done = b.obey(bot, {"id": "a", "act": "stop", "age": 99999}, {})
    assert (bot / "STOP").exists()                   # 정지는 늦게 받아도 따른다
    (bot / "STOP").unlink()
    assert b.obey(bot, {"id": "a", "act": "stop", "age": 3}, done) == done and not (bot / "STOP").exists()
    b.stop(bot)
    for age in (601, -5, None):
        assert "10분" in b.obey(bot, {"id": f"b{age}", "act": "start", "age": age}, done)["result"] and (bot / "STOP").exists()
    assert "따르지" in b.obey(bot, {"id": "c", "act": "real-on", "age": 1}, done)["result"]
    assert b.obey(bot, None, done) == done


def test_turn_reports_result_and_remembers(bot, monkeypatch):
    sent = []

    def post(home, status):
        sent.append(status)
        return {"ok": True, "command": {"id": "x", "act": "stop", "age": 2}}
    monkeypatch.setattr(b, "post", post)
    memory = b.turn(bot.parent, {}, NOW)
    assert len(sent) == 2 and sent[1]["state"] == "stop" and sent[1]["done"]["id"] == "x"
    assert b.read_json(bot.parent / "botlink.json") == memory
    b.turn(bot.parent, memory, NOW)
    assert len(sent) == 3


def test_quiet_leaves_room_for_the_program():
    assert not b.quiet(datetime(2026, 12, 28, 23, 35)) and not b.quiet(datetime(2026, 12, 28, 23, 49)) and b.quiet(datetime(2026, 12, 28, 23, 53)) and b.quiet(datetime(2026, 12, 28, 19, 5))


def test_follows_the_real_programs_log(bot):
    (bot / "soxx.log").write_text("[2026-12-28 23:50] 기준일 2026-12-24 · 신호: 전부 현금\nSOXX 141.76달러, 200일 평균 163.00달러\nQQQ 600.10달러\nSPY 700.20달러\n정지 상태\n", encoding="utf-8")
    assert b.last_words(bot / "soxx.log") == "기준일 2026-12-24 · 신호: 전부 현금\nSOXX 141.76달러, 200일 평균 163.00달러\nQQQ 600.10달러\nSPY 700.20달러"


def test_every_bundle_has_its_signal_and_shares(bot):
    db = sqlite3.connect(bot / "book.db")
    for k, v in (("weights", {"semi": .3, "nasdaq": .3, "sp": .4}), ("pots", {"semi": 3000, "nasdaq": 3000, "sp": 4000}), ("nasdaq:split", {"units": 1, "last": None, "dir": 1})):
        db.execute("INSERT INTO meta VALUES(?,?)", (k, json.dumps(v)))
    db.execute("INSERT INTO orders(day,stage,side,code,qty,status,no,filled,amount) VALUES('20261229','open','buy','QQQM',3,'done',1,3,750)")
    db.commit()
    log = "[2026-12-28 23:50] 기준일 2026-12-24 · 신호: 전부 현금\nSOXX 141.76달러\n"
    (bot / "soxx.log").write_text(log, encoding="utf-8")
    assert [(g["zone"], g["line"]) for g in b.look(bot, NOW)["bundles"]] == [("", "")] * 3        # 옛 기록뿐이면 확인 전
    (bot / "soxx.log").write_text(log + "[2026-12-29 22:35] 기준일 2026-12-28 · 신호: 반도체 파는 구간 0/3 보유 (전부 현금), 나스닥 사는 구간 1/3 보유 (QQQM 33%), S&P500 그대로 두는 구간 0/3 보유 (전부 현금)\n"
                                  "SOXX 141.76달러, 가\nQQQ 600.10달러, 나\nSPY 700.20달러, 다\n", encoding="utf-8")
    g = b.look(bot, NOW)["bundles"]
    assert [x["zone"] for x in g] == ["파는", "사는", "그대로 두는"] and [x["line"][:4] for x in g] == ["SOXX", "QQQ ", "SPY "]
    assert g[1]["codes"] == [["QQQM", 3], ["QLD", 0]] and g[1]["units"] == 1 and [x["pot"] for x in g] == [3000, 3000, 4000]
    for k, v in (("nasdaq:ahead", 2), ("sp:ahead", 1)):        # 일봉 신호보다 먼저 산 조각
        db.execute("INSERT INTO meta VALUES(?,?)", (k, json.dumps(v)))
    db.commit()
    assert [x["units"] for x in b.look(bot, NOW)["bundles"]] == [0, 2, 1]
    db.execute("UPDATE meta SET value='0' WHERE key='nasdaq:ahead'")
    db.commit()
    assert [x["units"] for x in b.look(bot, NOW)["bundles"]] == [0, 1, 1]


def test_parked_dollars_and_prices(bot, monkeypatch):
    order(bot)
    db = sqlite3.connect(bot / "book.db")
    db.execute("INSERT INTO meta VALUES('park','true')")
    db.execute("INSERT INTO orders(day,stage,side,code,qty,status,no,filled,amount) VALUES('20261230','park','buy','SGOV',30,'done',2,30,3015)")
    db.commit()
    s = b.look(bot, NOW)
    assert s["park"] and [h["code"] for h in s["held"]] == ["SOXX", "SGOV"] and s["cash"] == round(5000 - 4515 * 1.001, 2)

    class Reply:
        def __init__(self, price): self.price = price
        def raise_for_status(self): pass
        def json(self): return {"chart": {"result": [{"meta": {"regularMarketPrice": self.price}}]}}
    asked = []
    monkeypatch.setattr(b.requests, "get", lambda url, **k: asked.append(url) or Reply(100.504 if "SGOV" in url else None))
    assert b.fetch_prices(["SGOV", "SOXX", "QLD"]) == {"SGOV": 100.5} and len(asked) == 2      # 막히면 더 묻지 않는다
    sent = []
    monkeypatch.setattr(b, "post", lambda home, status: sent.append(status) or {"ok": True, "command": None})
    b.turn(bot.parent, {"prices": {"SGOV": 100.5}}, NOW)
    assert sent[0]["prices"] == {"SGOV": 100.5}


def test_dividends_follow_the_book_not_the_account():
    known = {"SGOV": {"2026-12-30": 9.0, "2027-02-01": 0.3, "2027-03-01": 0.31, "2027-04-01": 0.32, "2027-05-03": 0.33}, "SOXX": {"2027-03-16": 1.0}}
    moves = [["2026-12-30", "SGOV", 98], ["2027-02-10", "SGOV", -48], ["2027-03-01", "SGOV", 10], ["2027-04-01", "SGOV", -60], ["2027-04-20", "SGOV", 20], ["2027-03-15", "SOXX", 4]]
    # 산 날이 권리락일이면 못 받고, 판 날이 권리락일이면 받는다. 모두 팔았다가 다시 사면 이번에 받은 것만 종목에 붙인다
    got = b.dividends(moves, known)
    assert got["all"] == round(98 * .3 + 50 * .31 + 60 * .32 + 20 * .33 + 4 * .85, 2)
    assert got["now"] == {"SGOV": 6.6, "SOXX": 3.4}
    assert b.dividends([], {}) == {"all": 0, "now": {}}


def test_dividends_keep_the_first_amount(monkeypatch):
    asked = []

    class Reply:
        def raise_for_status(self): pass
        def json(self): return {"chart": {"result": [{"events": {"dividends": {"a": {"date": 1801578600, "amount": 0.1}, "b": {"date": 1803997800, "amount": 0.31}}}}]}}
    monkeypatch.setattr(b.requests, "get", lambda url, **kw: asked.append((url.rsplit("/", 1)[1], kw["params"]["period1"])) or Reply())
    got = b.fetch_dividends([["2027-01-05", "SGOV", 5], ["2026-12-30", "SGOV", 98]], {"SGOV": {"2027-02-02": 0.3}})
    assert got == {"SGOV": {"2027-02-02": 0.3, "2027-03-02": 0.31}} and asked == [("SGOV", 1798588800)]


def test_status_carries_dividends_only_when_known(bot, tmp_path):
    now = datetime(2027, 3, 1, 12)
    assert "dividends" not in b.look(bot, now)
    assert b.look(bot, now, known={})["dividends"] == {"all": 0, "now": {}}


def test_booked_income_is_counted_once(bot):
    order(bot)                                  # 12-28에 SOXX 10주
    db, now = sqlite3.connect(bot / "book.db"), datetime(2027, 4, 1, 12)
    known = {"SOXX": {"2027-03-16": 1.0, "2027-03-30": 2.0}}
    assert b.look(bot, now, known=known)["dividends"] == {"all": 25.5, "now": {"SOXX": 25.5}}
    db.execute("CREATE TABLE income(code TEXT, ex TEXT, qty INTEGER, amount REAL, PRIMARY KEY(code, ex))")
    db.commit()
    assert b.look(bot, now, known=known)["dividends"]["all"] == 25.5
    db.execute("INSERT INTO income VALUES('SOXX','2027-03-16',10,8.4)")
    db.commit()
    assert b.look(bot, now, known=known)["dividends"] == {"all": 25.4, "now": {"SOXX": 25.4}}
    assert b.look(bot, now)["dividends"]["all"] == 8.4      # 야후에서 못 받았어도 장부에 있는 것은 센다


def test_trend_against_the_indexes(bot, monkeypatch):
    db = sqlite3.connect(bot / "book.db")
    db.executemany("INSERT INTO orders(day,stage,side,code,qty,status,no,filled,amount) VALUES(?,?,?,?,?,'done',1,?,?)", [("20261230", "park", "buy", "SGOV", 40, 40, 4000), ("20261231", "park", "sell", "SGOV", 10, 10, 1010)])
    db.commit()
    book = b.read_book(bot / "book.db")
    flat = lambda *v: {d: (x, x) for d, x in zip(("2026-12-24", "2026-12-28", "2026-12-29", "2026-12-30", "2026-12-31"), v)}
    closes = {"SPY": flat(90, 100, 101, 99, 100), "QQQ": flat(9, 10, 10, 11, 9), "SOXX": {**flat(9, 10, 10, 10, 10), "2026-12-31": (10, 10.5)}, "SGOV": flat(100, 100, 100, 100, 101)}
    got = b.trend(book, closes, {"SGOV": {"2026-12-31": 0.5}}, "2026-12-28")
    # 31일: 현금 5000-4004+1008.99, 30주 × 101, 분배금 40주 × 0.5
    assert got == [[261228, 0, 0, 0, 0], [261229, 0, 100, 0, 0], [261230, round(-4 / 5000 * 1e4), -100, 1000, 0], [261231, round((5000 - 4004 + 1008.99 + 3030 + 20) / 5000 * 1e4 - 1e4), 0, -1000, 500]]
    assert b.trend(book, closes, {}, "2026-12-27")[0][0] == 261224 and b.trend(book, closes, {}, "2020-01-01") == []      # 쉬는 날이면 그 앞의 거래일
    many = [[i] for i in range(500)]
    cut = b.thin(many)
    assert len(cut) == 60 and cut[0] == [0] and cut[-31:] == many[-31:] and cut == sorted(cut) and len({x[0] for x in cut}) == 60
    sent = []
    monkeypatch.setattr(b, "read_json", lambda p: {"url": "x", "key": "k"})
    monkeypatch.setattr(b.requests, "post", lambda url, data, **k: sent.append(json.loads(data)["status"]) or type("R", (), {"json": lambda s: {"ok": True}})())
    b.post(bot, {"trend": got, "a": "가" * 7000})
    b.post(bot, {"trend": got, "a": "가" * 7600})
    assert ["trend" in s for s in sent] == [True, False]
