import json
from datetime import date

import note_sync as n
import past


def row(text, d, **x):
    return {"sps_cd_krl_anm": text, "trd_dt": d.replace("-", ""), "cur_cd": "", "iem_nm": "", "iem_cd": "", **x}


def stock(text, d, q, p, code="005930", **x):
    return row(text, d, trd_qty=q, trd_uit_pr=p, trd_amt=q * p, iem_nm="가나", iem_cd=code, **x)


def test_replay_follows_cash_shares_and_loan():
    got = past.replay([
        row("이체입금", "2026-01-02", trd_amt=1000, trd_af_dca=1000),
        stock("코스피매수", "2026-01-05", 2, 100, trd_af_dca=799, trd_orn_fee=1),
        stock("신용대출매수(코스피)(유통융자)", "2026-01-06", 5, 100, trd_af_dca=798, trd_orn_fee=1),
        stock("신용대출매도(코스피)(자기융자)", "2026-01-07", 2, 120, trd_af_dca=798 + 40 - 6, trd_orn_fee=1, tax_sum=2, int_amt=3),
        row("현금상환(자기융자)", "2026-01-08", trd_qty=1, trd_uit_pr=100, trd_amt=104, int_amt=4, trd_af_dca=728),
        row("발행어음일괄매수", "2026-01-09", trd_qty=700, trd_uit_pr=1, trd_amt=700, trd_af_dca=28, iem_cd="NHSECCP001"),
        row("발행어음일괄매도", "2026-01-12", trd_qty=700, trd_uit_pr=1, trd_amt=702, int_amt=2, trd_af_dca=730, iem_cd="NHSECCP001"),
    ], n.num, n.day, n.won)
    days = dict(got["days"])
    assert [days[f"2026-01-{d}"]["loan"] for d in ("06", "07", "08")] == [500, 300, 200] and got["checks"]["loan"] == [0, 1]
    assert days["2026-01-09"]["note"] == 700 and days["2026-01-12"]["note"] == 0 and days["2026-01-12"]["qty"] == {"005930": 5}
    w = past.worth(got, ["2026-01-06", "2026-01-09"], {"005930": {"2026-01-06": 110, "2026-01-09": 130}}, {})
    assert [x["value"] for x in w] == [798 + 7 * 110 - 500, 28 + 700 + 5 * 130 - 200]


def test_dollars_and_splits():
    usd = dict(cur_cd="USD")
    got = past.replay([
        row("이체입금", "2026-01-02", trd_amt=13000, trd_af_dca=13000), row("외화매수", "2026-01-05", trd_amt=13000, trd_af_dca=0, **usd),
        stock("외화증권매수", "2026-01-06", 10, 0.5, "US0000000001", **usd), {**stock("외화주식액면병합출고", "2026-02-02", 10, 0, "US0000000001", **usd), "iem_nm": "옛이름"},
        stock("외화주식액면병합입고", "2026-02-02", 1, 0, "US0000000002", **usd)], n.num, n.day, n.won, {"2026-01-06": 4.9}, lambda d: 1300)
    days = dict(got["days"])
    assert days["2026-01-05"]["fx"] == {"USD": 10} and days["2026-01-06"]["fx"] == {"USD": 4.9} and got["splits"] == [("2026-02-02", "US0000000001", "US0000000002", 0.1)]
    rates = {"USD": {"2026-01-07": 1000.0, "2026-02-02": 1000.0}}
    w = past.worth(got, ["2026-01-07", "2026-02-03"], {"US0000000002": {"2026-01-07": 6, "2026-02-02": 7}}, rates)      # 병합 뒤의 값으로 맞춘 시세
    assert [round(x["value"]) for x in w] == [4900 + 6000, 4900 + 7000] and w[0]["guess"] == 0


def test_dollar_balance_uses_the_last_row_of_the_day():
    r = lambda d, i, v: {"cur_cd_nm": "USD", "trd_dt": d, "trd_sno": i, "trd_af_fc_dca": v}
    assert past.fx_ends([r("20260102", "10", 7), r("20260102", "9", 5), r("20260101", "1", 3)], n.num, n.day) == {"2026-01-01": 3, "2026-01-02": 7}


def test_past_is_kept_and_fits_in_one_cell(monkeypatch, tmp_path):
    calls = []
    monkeypatch.setattr(n, "estimate", lambda a, today: calls.append(a["name"]) or [["260102", 5]])
    conf = {"accounts": [{"no": "1", "name": "일반", "since": "2020-01-01"}]}
    assert n.read_past(tmp_path, conf, date(2026, 1, 5)) == n.read_past(tmp_path, conf, date(2026, 1, 6)) == {"일반": [["260102", 5]]} and calls == ["일반"]
    monkeypatch.setattr(n, "estimate", lambda a, today: 1 / 0)
    conf["accounts"][0]["since"] = "2019-01-01"
    assert n.read_past(tmp_path, conf, date(2026, 1, 6)) == {}
    rows = [[f"26{m:02}{d:02}", 123456789] for m in range(1, 13) for d in range(1, 29)] * 9
    small = n.fit({"books": []}, {"일반": rows})["past"]["일반"]
    assert len(small) < len(rows) / 20 and small[0] == ["260128", 123456789] and len(json.dumps(small)) < 45000


def test_a_split_after_everything_was_sold_is_undone():
    usd = dict(cur_cd="USD")
    got = past.replay([stock("외화증권매수", "2026-01-06", 10, 1.0, "US1", **usd), stock("외화증권매도", "2026-02-06", 10, 1.1, "US1", **usd)], n.num, n.day, n.won, {"2026-01-06": 0})
    book, cuts, rates = {"US1": {"2026-01-06": 20.0, "2026-02-06": 22.0}}, {"US1": [("2026-05-01", 1 / 20)]}, {"USD": {"2026-01-06": 1000.0}}
    assert round(past.worth(got, ["2026-01-06"], book, rates, cuts)[0]["value"]) == 10000
    # 가진 채로 병합된 것은 거래 기록의 비율을 쓰고 두 번 되돌리지 않는다
    got["splits"] = [("2026-05-04", "US1", "US1", 1 / 20)]
    assert round(past.worth(got, ["2026-01-06"], book, rates, cuts)[0]["value"]) == 10000
    # 시세 쪽이 병합을 잘못 반영해 거래한 가격과 크게 다르면 거래한 가격에 맞춘다
    got["splits"], book = [], {"US1": {"2026-01-06": 1.0, "2026-01-20": 1.2, "2026-02-06": 1.1}}
    w = past.worth(got, ["2026-01-20"], book, {"USD": {"2026-01-20": 1000.0}}, cuts)[0]
    assert round(w["value"]) == 12000 and w["moved"] == ["US1"]


def test_extra_past_adds_only_new_accounts(tmp_path):
    import note_sync
    assert note_sync.extra_past(tmp_path, {"가": [["230106", 1]]}) == {"가": [["230106", 1]]}      # 파일이 없으면 그대로
    (tmp_path / "past_more.json").write_text('{"가": [["230106", 9]], "연금": [["230113", 5]], "틀림": [["2023-01-13", 5]]}', encoding="utf-8")
    assert note_sync.extra_past(tmp_path, {"가": [["230106", 1]]}) == {"가": [["230106", 1]], "연금": [["230113", 5]]}
    (tmp_path / "past_more.json").write_text("깨짐", encoding="utf-8")
    assert note_sync.extra_past(tmp_path, {}) == {}
