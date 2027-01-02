import json
import sys
from datetime import date
from pathlib import Path
from types import SimpleNamespace

import pytest
from nhplug import NhplugError

sys.path.insert(0, str(Path(__file__).parent))
import note_sync as n

ROW = {"cur_cd": "KRW", "trd_dt": "20261228", "ral_trd_dt": "20261224", "iem_nm": "삼성전자", "iem_cd": "A005930", "trd_qty": 2, "trd_uit_pr": 100.0,
       "trd_amt": 200, "trd_orn_fee": 1, "tax_sum": 0, "sps_cd_krl_anm": "KOSPI매수", "opi_cus_fnm": "홍길동", "cli_pe_fnm": "12345678901"}


def meta(cts=None):
    return SimpleNamespace(cts=cts, cts_flag="Y" if cts else "N", has_next=bool(cts))


def test_only_inquiry_paths():
    with pytest.raises(n.SyncError):
        n.ask("/krstock/order/v1/cashBuy", {})
    assert all("order" not in p for p in n.ALLOWED)


def test_parse_trades_drops_people_and_foreign():
    rows = [ROW, {**ROW, "cur_cd": "USD"}, {**ROW, "sps_cd_krl_anm": "매수취소"},
            {**ROW, "sps_cd_krl_anm": "이체입금", "iem_nm": "", "iem_cd": "", "trd_qty": 0, "trd_amt": 5000}]
    out, foreign = n.parse_trades(rows)
    assert foreign == 0 and [t.get("cur") for t in out] == [None, "USD", None] and out.pop(1)["code"] == ""
    assert (out[0]["date"], out[0]["type"], out[0]["code"], out[0]["amount"]) == ("2026-12-24", "매수", "005930", 200)
    assert (out[1]["type"], out[1]["name"]) == ("입금", "이체입금") and "홍길동" not in json.dumps(out, ensure_ascii=False) and "12345678901" not in json.dumps(out)


def test_fetch_walks_years_and_pages(monkeypatch):
    calls = []

    def fake(path, body, cts=None, cts_flag=None, want_meta=False):
        calls.append((body["iqr_sta_dt"], body["iqr_end_dt"], cts))
        if body["iqr_end_dt"] < "20250101":
            raise NhplugError("조회 기간 초과", category="http")
        if cts is None:
            return {"Output_0": [ROW]}, meta("k1")
        return {"Output_0": [{**ROW, "trd_qty": 3}]}, meta("k1")      # 같은 키를 되풀이해도 멈춘다
    monkeypatch.setattr(n, "call", fake)
    out, reached, note, _ = n.fetch_trades("1", date(2022, 1, 1), date(2026, 12, 27))
    assert len(out) == 4 and reached == date(2024, 12, 28) and "읽지 못했습니다" in note
    assert calls[0][:2] == ("20251228", "20261227")


def test_assets_merge_and_fund_price(monkeypatch):
    page = {"Output_0": {"dca": 1, "nxt2_dd_dca": 900}, "Output_1": [
        {"iem_cd": "102110", "iem_nm": "TIGER 200", "itg_bnc_qty": 10, "byn_amt": 1000, "eal_amt": 1200, "cur_cd": "KRW"},
        {"iem_cd": "102110", "iem_nm": "TIGER 200", "itg_bnc_qty": 10, "byn_amt": 2000, "eal_amt": 1200, "cur_cd": "KRW"},
        {"iem_cd": "KR5101A1B2C3", "iem_nm": "테마펀드", "itg_bnc_qty": 1000, "byn_amt": 1000000, "eal_amt": 1500000, "cur_cd": ""},
        {"iem_cd": "102110", "iem_nm": "TIGER 200", "itg_bnc_qty": 5, "byn_amt": 1000, "eal_amt": 600, "lon_bnc_amt": 700, "cur_cd": "KRW"}]}
    monkeypatch.setattr(n, "call", lambda *a, **k: (page, meta()))
    held, cash, _ = n.fetch_assets("1")
    assert cash == 900 and [(h["name"], h["qty"], h["avg"], h["manual"]) for h in held] == [
        ("TIGER 200", 20, 150, 120), ("테마펀드", 1000, 1000, 1500), ("TIGER 200 (신용)", 5, 200, 120), (n.DEBT, -1, 700, 700)]


def test_overseas_holdings(monkeypatch):
    broken = []

    def fake(path, body, **k):
        if path == n.ASSETS:
            return {"Output_0": {"nxt2_dd_dca": 100, "krw_tsl_fc_dca": 50}, "Output_1": [{"iem_nm": "애플", "itg_bnc_qty": 2, "cur_cd": "USD"}]}, meta()
        if broken or body["fc_sec_trd_nat_cd"] == "170":
            raise NhplugError("권한 없음", category="http")
        return {"Output_1": [{"iem_nm": "애플", "cns_bse_bnc_qty": 2, "krw_abk_amt": 400, "krw_eal_amt": 600}] if body["fc_sec_trd_nat_cd"] == "200" else []}, meta()
    monkeypatch.setattr(n, "call", fake)
    monkeypatch.setattr(n, "fetch_rates", lambda *a: {"2026-12-24": 1300.0})
    assert n.fetch_assets("1") == ([{"code": "", "name": "애플", "qty": 2, "avg": 200, "manual": 300}], 150, "")
    broken.append(1)
    held, cash, note = n.fetch_assets("1")                       # 해외를 못 읽어도 나머지는 돌려준다
    assert held == [] and cash == 150 and "목록 1개, 읽은 것 0개" in note and "권한 없음" in note


def test_overseas_failure_still_splits_credit(monkeypatch):
    def fake(path, body, **k):
        if path == n.ASSETS:
            return {"Output_0": {"nxt2_dd_dca": 0}, "Output_1": [{"iem_cd": "005930", "iem_nm": "삼성전자", "itg_bnc_qty": 5, "byn_amt": 800, "eal_amt": 900, "cur_cd": "KRW"},
                                                                {"iem_nm": "달러상품", "itg_bnc_qty": 1, "cur_cd": "USD"}]}, meta()
        if path == n.BALANCE:
            row = {"iem_cd": "005930", "iem_nm": "삼성전자"}
            return {"Output_1": [{**row, "itg_bnc_qty": 3, "phs_pr": 150, "eal_amt": 540}, {**row, "itg_bnc_qty": 2, "phs_pr": 175, "eal_amt": 360, "lon_bnc_amt": 200}]}, meta()
        return {"Output_1": []}, meta()
    monkeypatch.setattr(n, "call", fake)
    monkeypatch.setattr(n, "fetch_rates", lambda *a: {"2026-12-24": 1300.0})
    held, _, note = n.fetch_assets("1")
    assert [(h["name"], h["qty"], h["avg"]) for h in held] == [("삼성전자", 3, 150), ("삼성전자 (신용)", 2, 175), (n.DEBT, -1, 200)] and "해외 종목" in note


def test_to_won_keeps_used_rate(monkeypatch, tmp_path):
    asked = []
    monkeypatch.setattr(n, "fetch_rates", lambda cur, a, b: asked.append((cur, a, b)) or {"2026-12-24": 1300.0})
    rows, _ = n.parse_trades([{**ROW, "cur_cd": "USD", "ral_trd_dt": "20261226", "trd_amt": 999, "iem_nm": "애플", "iem_cd": "AAPL"}, ROW,
                              {**ROW, "cur_cd": "USD", "iem_nm": "", "iem_cd": "", "sps_cd_krl_anm": "외화매수"}])
    rows = n.settle_moves(rows)
    first = n.to_won(rows, tmp_path)
    assert len(first) == 2 and (first[0]["price"], first[0]["amount"], first[0]["fee"]) == (130000, 260000, 1300) and first[1]["amount"] == 200
    assert not any("cur" in t for t in first) and asked == [("USD", date(2026, 12, 16), date(2026, 12, 26))]
    assert n.to_won(rows, tmp_path) == first and len(asked) == 1


def test_rates_are_read_by_year(monkeypatch):
    urls = []

    def get(url, params, timeout):
        urls.append((url, params))
        return SimpleNamespace(raise_for_status=lambda: None, json=lambda: {"rates": {url[-10:]: {"KRW": 1200}}})
    monkeypatch.setattr(n.requests, "get", get)
    assert len(n.fetch_rates("USD", date(2020, 1, 1), date(2021, 6, 1))) == 2 and urls[0][1] == {"base": "USD", "symbols": "KRW"}


def test_loan_interest_is_a_cost():
    rows, _ = n.parse_trades([{**ROW, "sps_cd_krl_anm": "신용이자", "iem_nm": "", "iem_cd": "", "trd_qty": 0, "trd_amt": 50},
                              {**ROW, "sps_cd_krl_anm": "예탁금이용료", "iem_nm": "", "iem_cd": "", "trd_qty": 0, "trd_amt": 30},
                              {**ROW, "sps_cd_krl_anm": "신용상환매도", "int_amt": 7}])
    assert [(t["type"], t["amount"], t["fee"]) for t in rows] == [("이자", -50, 1), ("이자", 30, 1), ("매도", 200, 8)]


def test_credit_trades_are_marked():
    rows = n.settle_moves(n.parse_trades([{**ROW, "sps_cd_krl_anm": "신용대출매수(코스피)(유통융자)"}, ROW, {**ROW, "sps_cd_krl_anm": "신용대출매도(코스피)(자기융자)"},
                                          {**ROW, "sps_cd_krl_anm": "자기신용융자이자(자기융자)", "trd_qty": 0, "trd_amt": 5}, {**ROW, "sps_cd_krl_anm": "예탁금이용료", "trd_qty": 0}])[0])
    name = ROW["iem_nm"]
    assert [(t["type"], t["name"]) for t in rows] == [("매수", name + " (신용)"), ("매수", name), ("매도", name + " (신용)"), ("이자", ""), ("이자", "")]
    assert not any("credit" in t for t in rows)


def test_old_setup_is_read_again_from_the_start(monkeypatch, tmp_path):
    starts = []
    n.save_conf(tmp_path, {"url": "u", "key": "k", "accounts": [{"no": "1", "name": "일반", "since": "2020-01-01", "done": date.today().isoformat()}]})
    monkeypatch.setattr(n, "fetch_trades", lambda no, start, end: starts.append(start) or ([], start, "", 0))
    monkeypatch.setattr(n, "fetch_assets", lambda *a, **k: ([], 0, ""))
    monkeypatch.setattr(n, "send", lambda *a: {"ok": True})
    for _ in range(2):
        assert n.cmd_run(SimpleNamespace(home=tmp_path)) == 0
    assert starts[0] == date(2020, 1, 1) and starts[1] == date.today() - n.timedelta(days=n.OVERLAP_DAYS)


def test_missing_balance_is_error(monkeypatch):
    monkeypatch.setattr(n, "call", lambda *a, **k: ({"rsp_msg": "조회할 수 없는 계좌"}, meta()))
    with pytest.raises(n.SyncError, match="조회할 수 없는"):
        n.fetch_assets("1")


def test_run_never_sends_account_number(monkeypatch, tmp_path):
    no, sent = "98765432101", []
    n.save_conf(tmp_path, {"url": "u", "key": "k", "accounts": [{"no": no, "name": "단기", "since": "2026-12-01"}]})
    assert (tmp_path / "note.json").stat().st_mode & 0o077 == 0

    def fake(path, body, **k):
        if path == n.ASSETS:
            raise NhplugError(f"계좌 {no} 오류", category="http")
        return {"Output_0": [ROW]}, meta()
    monkeypatch.setattr(n, "call", fake)
    monkeypatch.setattr(n, "send", lambda conf, body: sent.append(body) or {"ok": True, "added": 1})
    assert n.cmd_run(SimpleNamespace(home=tmp_path)) == 1
    assert no not in json.dumps(sent) and "holdings" not in sent[0]["accounts"][0] and "잔고 조회 실패" in sent[0]["accounts"][0]["note"]
    assert json.loads((tmp_path / "note.json").read_text())["accounts"][0]["done"] == date.today().isoformat()


def test_read_real_paper_program(tmp_path):
    source = Path("/mnt/project-files/stock-collector")
    if not source.exists():
        pytest.skip("모의투자 프로그램이 없음")
    import shutil
    (tmp_path / "app").mkdir()
    for f in ("paper.py", "paper_stock.py", "collector.py"):
        shutil.copy(source / f, tmp_path / "app" / f)
    sys.path.insert(0, str(tmp_path / "app"))
    import paper
    db = paper.open_db(tmp_path / "paper.db")
    with db:
        paper.set_meta(db, "last_day", "20261224")
    db.close()
    out = n.read_paper(tmp_path)
    assert out["last"] == "2026-12-24" and len(out["books"]) >= 7 and out["books"][0]["value"] == 2000000


def test_check_hides_money_numbers_and_people(monkeypatch, tmp_path, capsys):
    no = "20901987654"

    def fake(path, body, **k):
        if path == "/n2/acctinfo":
            return {"Output_0": [{"acct_no": no, "acct_type": "01"}, {"acct_no": "30001987654", "acct_type": "03"}]}, meta()
        if path == n.BALANCE:
            raise NhplugError(f"{no} 불가", category="http")
        if path == n.ASSETS:
            return {"Output_0": {"tot_aet_amt": 12344074, "dca": 0, "nas_amt": 12344074}, "rsp_msg": "정상"}, meta()
        return {"Output_0": [{**ROW, "sps_cd_krl_anm": "액면분할"}, {**ROW, "cur_cd": "USD"}, ROW]}, meta()
    monkeypatch.setattr(n, "call", fake)
    assert n.main(["--home", str(tmp_path), "check"]) == 0
    out = capsys.readouterr().out
    assert "***-01-******" in out and "총자산 있음" in out and '원화, 기타, "액면분할", 수량 있음, 1건' in out and "USD, 매수" in out
    assert not any(x in out for x in (no, "987654", "12344074", "홍길동", "삼성전자"))


def test_setup_again_keeps_answers(monkeypatch, tmp_path):
    n.save_conf(tmp_path, {"url": "https://script.google.com/macros/s/a/exec", "key": "k", "accounts": [{"no": "20901987654", "name": "일반", "since": "2020-01-01"}]})
    monkeypatch.setattr(n, "call", lambda path, *a, **k: ({"Output_0": [{"acct_no": "20901987654", "acct_type": "01"}, {"acct_no": "20951987654", "acct_type": "01"}]}, meta()))
    monkeypatch.setattr(n, "fetch_assets", lambda no: ([], 0, ""))
    monkeypatch.setattr(n, "send", lambda *a: {"ok": True})
    monkeypatch.setattr(n, "cmd_run", lambda a: 0)
    monkeypatch.setattr(n.getpass, "getpass", lambda *_: "")
    answers = iter(["", "", "연금저축", "2020-01-01"])
    monkeypatch.setattr("builtins.input", lambda *_: next(answers))
    assert n.cmd_setup(SimpleNamespace(home=tmp_path)) == 0
    conf = json.loads((tmp_path / "note.json").read_text())
    assert conf["key"] == "k" and [a["name"] for a in conf["accounts"]] == ["일반", "연금저축"]


def make(text, **k):
    return {**ROW, "sps_cd_krl_anm": text, "trd_orn_fee": 0, **k}


def test_real_labels():
    none = {"iem_nm": "", "iem_cd": "", "trd_qty": 0, "trd_uit_pr": 0}
    rows = [make("발행어음일괄매수"), make("발행어음일괄매도", int_amt=3), make("현금상환(자기융자)", int_amt=5), make("대여출고"), make("대여상환입고"),
            make("유통대주기여수수료입금", **none, trd_amt=9), make("나무멤버스이용료출금", **none, trd_amt=4), make("자기신용융자이자(자기융자)", **none, trd_amt=0, int_amt=6),
            make("신용대출매도(코스피)(유통융자)", trd_amt=50, int_amt=7), make("유상주"), make("외화매수", cur_cd="USD", trd_qty=0), make("외화증권매수", cur_cd="USD")]
    out, _ = n.parse_trades(rows)
    assert [(t["type"], t["amount"], t["fee"]) for t in out] == [("이자", 3, 0), ("이자", -5, 0), ("이자", 9, 0), ("이자", -4, 0), ("이자", -6, 0), ("매도", 200, 7), ("입고", 200, 0), ("매수", 200, 0)]


def test_reverse_split_and_round_trip():
    usd = {"cur_cd": "USD", "iem_nm": "에이", "iem_cd": "A"}
    rows = [make("외화증권매수", **usd, ral_trd_dt="20260101", trd_qty=100, trd_uit_pr=1), make("외화주식액면병합출고", **usd, ral_trd_dt="20260201", trd_qty=100),
            make("외화주식액면병합입고", **usd, ral_trd_dt="20260201", trd_qty=10), make("대체출고", **usd, ral_trd_dt="20260301", trd_qty=10),
            make("대체입고", **usd, ral_trd_dt="20260301", trd_qty=10), make("외화증권매도", **usd, ral_trd_dt="20260401", trd_qty=10, trd_uit_pr=12)]
    out = n.settle_moves(n.parse_trades(rows)[0])
    assert [(t["type"], t["qty"], t["price"], t["amount"]) for t in out] == [("매수", 10, 10, 100), ("매도", 10, 12, 120)] and "split" not in out[0]


def test_status_rows_pick_currency(monkeypatch):
    monkeypatch.setattr(n, "fetch_rates", lambda *a: {"2026-12-24": 1300.0})
    rows = [{"iem_nm": "애플", "cur_cd": "USD", "itg_bnc_qty": 2, "byn_amt": 300, "eal_amt": 400}]
    assert n.from_status(rows, 1e6, 1e6 + 400)[0]["manual"] == 200
    assert n.from_status(rows, 1e6, 1e6 + 400 * 1310)[0]["manual"] == 260000
    assert n.from_status(rows, 1e6, 1e6) == []


def test_name_adds_one_account(monkeypatch, tmp_path, capsys):
    n.save_conf(tmp_path, {"url": "u", "key": "k", "accounts": [{"no": "20901987654", "name": "일반계좌", "since": "2020-01-01", "done": "2026-12-27"}]})
    listed = [{"acct_no": "20901987654", "acct_type": "01"}, {"acct_no": "20906987654", "acct_type": "01"}, {"acct_no": "30006987654", "acct_type": "03"}]
    monkeypatch.setattr(n, "call", lambda *a, **k: ({"Output_0": listed}, meta()))
    run = lambda *w: n.main(["--home", str(tmp_path), "name", *w])
    assert run("06", "추가저축") == 0 and run("06", "추가저축") == 0 and run("06", "일반계좌") == 1 and run("99", "없음") == 1
    accounts = json.loads((tmp_path / "note.json").read_text())["accounts"]
    assert [(a["name"], a["since"]) for a in accounts] == [("일반계좌", "2020-01-01"), ("추가저축", "2020-01-01")] and "20906987654" not in capsys.readouterr().out


def test_tax_already_in_won(monkeypatch, tmp_path):
    monkeypatch.setattr(n, "fetch_rates", lambda *a: {"2026-12-24": 1300.0})
    usd = {"cur_cd": "USD", "ral_trd_dt": "20261224"}
    rows = [make("외화배당금입금", **usd, trd_qty=0, trd_amt=2, tax_sum=390), make("외화배당금입금", **usd, trd_qty=0, trd_amt=2, tax_sum=0.3),
            make("외화배당금입금", **usd, trd_qty=0, trd_amt=1.7, tax_sum=0.3), make("외화증권매도", **{**usd, "trd_qty": 1}, tax_sum=5) | {"trd_orn_fee": 117},
            make("외화증권매도", **{**usd, "trd_qty": 1}) | {"trd_orn_fee": 0.09}]
    out = n.to_won(n.settle_moves(n.parse_trades(rows)[0]), tmp_path)
    assert [(t["amount"], t["fee"], t["tax"]) for t in out] == [(2600, 0, 390), (2600, 0, 390), (2600, 0, 390), (130000, 117, 5), (130000, 117, 0)]
    assert [t["price"] for t in out[:3]] == [1300] * 3 and round((out[1]["amount"] - out[1]["tax"]) / out[1]["price"], 2) == 1.7      # 받은 달러


def test_add_reads_unlisted_account(monkeypatch, tmp_path, capsys):
    good, bad = "20902987654", "20903987654"
    n.save_conf(tmp_path, {"url": "u", "key": "k", "accounts": [{"no": "20901987654", "name": "일반계좌", "since": "2020-01-01"}]})

    def fake(path, body, **k):
        if body["act_no"] == bad:
            raise NhplugError(f"{bad} 권한 없음", category="http")
        return {"Output_0": [ROW] if path == n.TRADES else {"tot_aet_amt": 777}}, meta()
    monkeypatch.setattr(n, "call", fake)
    numbers = iter(["123", "209-02-987654", bad, ""])
    monkeypatch.setattr(n.getpass, "getpass", lambda *_: next(numbers))
    monkeypatch.setattr("builtins.input", lambda *_: "연금저축")
    assert n.main(["--home", str(tmp_path), "add"]) == 0
    out = capsys.readouterr().out
    assert [(a["name"], a["since"]) for a in json.loads((tmp_path / "note.json").read_text())["accounts"]] == [("일반계좌", "2020-01-01"), ("연금저축", "2020-01-01")]
    assert "***-02-******" in out and "읽히지 않습니다" in out and "987654" not in out and "777" not in out


def dollars(monkeypatch, rows, head, margin=None):
    monkeypatch.setattr(n, "fetch_rates", lambda *a: {"2026-12-24": 1330.0})
    stock = {"iem_nm": "애플", "cns_bse_bnc_qty": 2, "krw_abk_amt": 400, "krw_eal_amt": 600}
    monkeypatch.setattr(n, "call", lambda path, body, **k: (
        {"Output_0": head, "Output_1": rows} if path == n.ASSETS else {} if path == n.BALANCE
        else {"Output_0": [margin or {"cur_cd": "USD", "fc_dca": "100.00", "stl_af_fc_dca": "100.00"}]} if path == n.MARGIN
        else {"Output_0": {"krw_dca": 0}, "Output_1": [stock] if body["fc_sec_trd_nat_cd"] == "200" else []}, meta()))
    info = {}
    held, cash, note = n.fetch_assets("1", True, info)
    return [(h["name"], h["qty"], round(h["qty"] * h["manual"])) for h in held], cash, note, n.net_gap(held, cash, info["net"], info["fx"])


@pytest.mark.parametrize("name, cur", [("달러", "USD"), ("미국 달러(USD)", "USD"), ("USD", "USD"), ("외화RP대기", "USD"), ("달러", "KRW")])
def test_dollar_cash_is_counted_once(monkeypatch, name, cur):
    apple = {"iem_nm": "애플", "itg_bnc_qty": 2, "cur_cd": "USD"}
    coin = {"iem_nm": name, "itg_bnc_qty": 100, "eal_amt": 134000, "cur_cd": cur}
    right = ([("애플", 2, 600), ("달러 예수금", 100, 134000)], 1000, "", "앱 계산이 증권사보다 +0.00%")
    assert dollars(monkeypatch, [apple, coin], {"nxt2_dd_dca": 1000, "krw_tsl_fc_dca": 134000, "nas_amt": 135600}) == right
    # 현금은 증권 앱의 D+2 예수금 그대로이고, 순자산과의 차이가 외화만큼이면 알린다
    held, cash, _, gap = dollars(monkeypatch, [apple, coin], {"nxt2_dd_dca": 135000, "krw_tsl_fc_dca": 134000, "nas_amt": 135600})
    assert held == right[0] and cash == 135000 and "외화예수금과 같음" in gap


def test_unsettled_purchase_is_not_dollar_cash(monkeypatch):
    rows = [{"iem_nm": "애플", "itg_bnc_qty": 2, "cur_cd": "USD"}, {"iem_nm": "달러", "itg_bnc_qty": 100, "eal_amt": 134000, "cur_cd": "USD"}]
    head = {"nxt2_dd_dca": 1000, "krw_tsl_fc_dca": 134000, "nas_amt": 28400}
    usd = lambda later, **k: {"cur_cd": "USD", "fc_dca": "100.00", "stl_af_fc_dca": later, **k}
    assert dollars(monkeypatch, rows, head, usd("20.00", orr_wtm="80.00")) == ([("애플", 2, 600), ("달러 예수금", 20, 26800)], 1000, "", "앱 계산이 증권사보다 +0.00%")
    assert dollars(monkeypatch, rows, head, usd("0", orr_wtm="100.00"))[0] == [("애플", 2, 600)]
    for odd in (usd(""), usd("0"), usd("-5", orr_wtm="105"), {**usd("20.00"), "fc_dca": "55"}):      # 확인하지 못하면 그대로 두고 알린다
        held, _, note, _ = dollars(monkeypatch, rows, head, odd)
        assert held[1] == ("달러 예수금", 100, 134000) and "확인하지 못했습니다" in note


def test_dollar_named_stock_and_no_dollar_row(monkeypatch):
    monkeypatch.setattr(n, "fetch_rates", lambda *a: {"2026-12-24": 1330.0})
    money, rest = n.split_money([{"iem_nm": "달러 제너럴", "itg_bnc_qty": 3, "cur_cd": "USD"}], 134000)
    assert money == [] and len(rest) == 1
    held, cash, _, _ = dollars(monkeypatch, [], {"nxt2_dd_dca": 1000, "krw_tsl_fc_dca": 134000, "nas_amt": 135600})
    assert held == [("애플", 2, 600)] and cash == 135000
    # 100주를 가진 주식은 외화예수금이 우연히 100달러여도 주식이다
    assert n.split_money([{"iem_nm": "애플", "itg_bnc_qty": 100, "eal_amt": 25000, "cur_cd": "USD"}], 133000)[0] == []


def test_delisted_stock_counts_as_zero_only_when_broker_says_so():
    held = [{"name": "ABC HOLDINGS CORP", "qty": 10, "avg": 5, "manual": 0}, {"name": "ABC Holdings Corp", "qty": 1, "avg": 5, "manual": 7}, {"name": "XYZ", "qty": 1, "avg": 5, "manual": 0}]
    assert n.delisted(held, ["Abc Holdings"]) == 1 and n.delisted(held, []) == 0
    assert held[0]["manual"] > 0 and round(held[0]["manual"] * 10) == 0 and held[1]["manual"] == 7 and held[2]["manual"] == 0


def test_fund_prices(monkeypatch):
    def get(url, params=None, **_):
        if params["fundCode"] == "끊김":
            raise n.requests.ConnectionError()
        got = {"basePrice": "1234.5", "tradeDate": "2026-12-01"} if params["fundCode"] == "K1" else None
        return SimpleNamespace(json=lambda: {"result": got})
    monkeypatch.setattr(n.requests, "get", get)
    assert n.fund_prices({"가 펀드": "K1", "나 펀드": "없음", "다 펀드": "끊김"}) == {"가 펀드": [1234.5, "2026-12-01"]}
    import past
    monkeypatch.setattr(past, "world", lambda symbol, start: ({"2026-12-01": 10.0, "2026-12-02": 20.0}, []))
    monkeypatch.setattr(n, "latest_rates", lambda curs: {"USD": 1300.0})
    assert n.fund_prices({"미국 주식": "US:SPY"}) == {"미국 주식": [26000.0, "2026-12-02"]}
    monkeypatch.setattr(n, "latest_rates", lambda curs: {})
    assert n.fund_prices({"미국 주식": "US:SPY"}) == {}


def test_new_account_is_noticed_and_linked(monkeypatch, tmp_path, capsys):
    a, b, old, skip = "20902987654", "20903987654", "20901987654", "20908987654"
    n.save_conf(tmp_path, {"url": "u", "key": "k", "skip": ["08"], "later": {"연금저축1": "나무증권", "IRP": "나무증권"}, "accounts": [{"no": old, "name": "일반계좌", "since": "2020-01-01"}]})
    asked, sent = [], []

    def fake(path, body, **k):
        if path == "/n2/acctinfo":
            return {"Output_0": [{"acct_no": x, "acct_type": "01"} for x in (old, skip, a, b)]}, meta()
        if path == n.TRADES:
            asked.append((body["act_no"], body["iqr_sta_dt"]))
            return {"Output_0": []}, meta()
        return {"Output_0": {"nas_amt": 1}, "Output_1": [{"iem_cd": "446720", "iem_nm": "SOL 미국배당다우존스", "itg_bnc_qty": 3, "byn_amt": 3, "eal_amt": 3}]}, meta()
    monkeypatch.setattr(n, "call", fake)
    monkeypatch.setattr(n, "read_paper", lambda *_: {"books": []})
    monkeypatch.setattr(n, "read_past", lambda *_: {})
    monkeypatch.setattr(n, "send", lambda conf, body: sent.append(body) or {"ok": True})
    run = lambda *w: n.main(["--home", str(tmp_path), *w])
    assert run("run") == 0 and "새 계좌 2개가 보입니다" in capsys.readouterr().out
    assert run("run") == 0 and "새 계좌" not in capsys.readouterr().out                       # 한 번만 알린다
    assert sent[-1]["paper"]["sources"]["found"] == 2 and set(sent[-1]["paper"]["sources"]["later"]) == {"연금저축1", "IRP"}
    assert run("link") == 0
    out = capsys.readouterr().out
    assert "1. ***-02-****** (SOL 미국배당다우존스)" in out and "987654" not in out
    day = n.date.today() - n.timedelta(days=3)
    assert run("link", "1", "연금저축 1", str(day)) == 1 and run("link", "3", "IRP", str(day)) == 1 and run("link", "1", "연금저축1", "2999-01-01") == 1
    assert run("link", "1", "연금저축1", str(day)) == 0
    asked.clear()
    assert run("run") == 0 and run("run") == 0                                              # 두 번째에도 이어받은 날 앞은 읽지 않는다
    assert {s for no, s in asked if no == a} == {(day + n.timedelta(days=1)).strftime("%Y%m%d")}
    assert sent[-1]["paper"]["sources"]["found"] == 1 and list(sent[-1]["paper"]["sources"]["later"]) == ["IRP"]
    assert "98765" not in json.dumps(sent, ensure_ascii=False)


def test_other_broker_is_checked_and_isolated(monkeypatch, tmp_path):
    today, a = date(2027, 7, 1), {"no": "12345678901", "name": "하은 ISA", "since": "2027-06-20", "broker": "fake"}
    buy = {"date": "2027-06-25", "type": "매수", "code": "360750", "name": "TIGER 미국S&P500", "qty": 2, "price": 100, "amount": 200}
    good = {"trades": [buy, {**buy, "date": "2027-06-01"}], "from": "2027-06-01", "holdings": [{"code": "360750", "name": "TIGER 미국S&P500", "qty": 2, "avg": 100, "manual": 110}], "cash": 5}
    monkeypatch.setitem(sys.modules, "broker_fake", SimpleNamespace(read=lambda a, home, today: got))
    got = good
    item, ok = n.read_account(a, {}, tmp_path, today)
    assert ok and len(item["trades"]) == 1 and (item["from"], item["cash"], item["holdings"][0]["manual"]) == ("2027-06-20", 5, 110)
    for bad in ({**good, "trades": [{**buy, "type": "BUY"}]}, {**good, "trades": [{**buy, "qty": 0}]}, {**good, "holdings": [{"name": "", "qty": 1}]}, {**good, "trades": [{**buy, "name": a["no"]}]}, {"trades": [buy]}):
        got = bad
        item, ok = n.read_account(a, {}, tmp_path, today)
        assert not ok and "trades" not in item and "holdings" not in item and a["no"] not in item["note"]
    assert not n.read_account({**a, "broker": "mirae"}, {}, tmp_path, today)[1]               # 아직 없는 증권사


def test_past_from_files_is_kept_after_linking(monkeypatch, tmp_path):
    (tmp_path / "past_more.json").write_text(json.dumps({"IRP": [["270131", 7]]}))
    monkeypatch.setattr(n, "estimate", lambda a, today: [["270131", 1]])
    conf = {"accounts": [{"no": "1", "name": "IRP", "since": "2027-02-01"}, {"no": "2", "name": "일반", "since": "2020-01-01"}, {"no": "3", "name": "하은", "since": "2020-01-01", "broker": "mirae"}]}
    assert n.read_past(tmp_path, conf, date(2027, 3, 1)) == {"IRP": [["270131", 7]], "일반": [["270131", 1]]}


def test_setup_again_keeps_other_settings(monkeypatch, tmp_path):
    n.save_conf(tmp_path, {"url": "https://script.google.com/macros/s/a/exec", "key": "k", "accounts": [], "funds": {"가": "K"}, "later": {"IRP": "나무증권"}})
    monkeypatch.setattr(n, "call", lambda *a, **k: ({"Output_0": []}, meta()))
    monkeypatch.setattr(n, "send", lambda *a: {"ok": True})
    monkeypatch.setattr(n, "cmd_run", lambda a: 0)
    monkeypatch.setattr(n.getpass, "getpass", lambda *_: "")
    monkeypatch.setattr("builtins.input", lambda *_: "")
    assert n.cmd_setup(SimpleNamespace(home=tmp_path)) == 0
    conf = json.loads((tmp_path / "note.json").read_text())
    assert conf["funds"] == {"가": "K"} and conf["later"] == {"IRP": "나무증권"}
