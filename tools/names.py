"""국내 주식과 ETF, ETN의 종목코드와 이름을 네이버 금융에서 받아 lib/krx.txt로 저장한다. 새로 상장한 종목을 넣으려면 다시 실행한다."""
import datetime, json, pathlib, sys, time, urllib.request

def get(url, charset="utf-8"):
    with urllib.request.urlopen(urllib.request.Request(url, headers={"User-Agent": "Mozilla/5.0"}), timeout=20) as r:
        return json.loads(r.read().decode(charset, "replace"))

names = {}
for market in ("KOSPI", "KOSDAQ"):
    page = 1
    while True:
        d = get(f"https://m.stock.naver.com/api/stocks/marketValue/{market}?page={page}&pageSize=100")
        for s in d["stocks"]:
            names[s["itemCode"]] = s["stockName"].strip()
        if page * 100 >= d["totalCount"] or not d["stocks"]:
            break
        page += 1
        time.sleep(0.1)
    print(market, d["totalCount"], len(names))
for s in get("https://finance.naver.com/api/sise/etfItemList.nhn", "cp949")["result"]["etfItemList"]:
    names[s["itemcode"]] = s["itemname"].strip()
print("ETF까지", len(names))
if len(names) < 3000 or any("\ufffd" in n or "\t" in n for n in names.values()):
    sys.exit("목록이 이상해서 저장하지 않았습니다.")
out = pathlib.Path(__file__).parent.parent / "lib" / "krx.txt"
out.write_text(f"# {datetime.date.today()} 네이버 금융\n" + "".join(f"{c}\t{n}\n" for c, n in sorted(names.items())), encoding="utf-8")
