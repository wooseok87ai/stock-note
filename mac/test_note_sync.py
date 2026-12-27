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
    assert foreign == 1 and len(out) == 2
    assert (out[0]["date"], out[0]["type"], out[0]["code"], out[0]["amount"]) == ("2026-12-24", "매수", "005930", 200)
    assert out[1]["type"] == "입금" and "홍길동" not in json.dumps(out, ensure_ascii=False) and "12345678901" not in json.dumps(out)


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
        {"iem_cd": "AAPL", "iem_nm": "애플", "itg_bnc_qty": 1, "byn_amt": 1, "eal_amt": 1, "cur_cd": "USD"}]}
    monkeypatch.setattr(n, "call", lambda *a, **k: (page, meta()))
    held, cash, foreign = n.fetch_assets("1")
    assert cash == 900 and foreign == 1 and [(h["name"], h["qty"], h["avg"], h["manual"]) for h in held] == [("TIGER 200", 20, 150, 120), ("테마펀드", 1000, 1000, 1500)]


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
            return {"Output_0": {"tot_aet_amt": 12344074, "dca": 0}, "rsp_msg": "정상"}, meta()
        return {"Output_0": [{**ROW, "sps_cd_krl_anm": "액면분할"}, {**ROW, "cur_cd": "USD"}, ROW]}, meta()
    monkeypatch.setattr(n, "call", fake)
    assert n.main(["--home", str(tmp_path), "check"]) == 0
    out = capsys.readouterr().out
    assert "***-01-******" in out and "총자산 있음" in out and '원화, 기타, "액면분할", 수량 있음, 1건' in out and "USD, 매수" in out
    assert not any(x in out for x in (no, "987654", "12344074", "홍길동", "삼성전자"))


def test_setup_again_keeps_answers(monkeypatch, tmp_path):
    n.save_conf(tmp_path, {"url": "https://script.google.com/macros/s/a/exec", "key": "k", "accounts": [{"no": "20901987654", "name": "일반", "since": "2020-01-01"}]})
    monkeypatch.setattr(n, "call", lambda path, *a, **k: ({"Output_0": [{"acct_no": "20901987654", "acct_type": "01"}, {"acct_no": "20951987654", "acct_type": "01"}]}, meta()))
    monkeypatch.setattr(n, "fetch_assets", lambda no: ([], 0, 0))
    monkeypatch.setattr(n, "send", lambda *a: {"ok": True})
    monkeypatch.setattr(n, "cmd_run", lambda a: 0)
    monkeypatch.setattr(n.getpass, "getpass", lambda *_: "")
    answers = iter(["", "", "연금저축", "2020-01-01"])
    monkeypatch.setattr("builtins.input", lambda *_: next(answers))
    assert n.cmd_setup(SimpleNamespace(home=tmp_path)) == 0
    conf = json.loads((tmp_path / "note.json").read_text())
    assert conf["key"] == "k" and [a["name"] for a in conf["accounts"]] == ["일반", "연금저축"]
