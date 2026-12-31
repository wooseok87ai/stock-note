"""종목 로고를 받아 logos/에 두고, 찾는 표 lib/logos.txt를 만든다. 가진 종목이 드러나지 않게 시가총액이 큰 종목을 모두 받는다.
네이버 증권의 공개 자료를 읽는다. 새로 받을 때: python3 tools/logos.py
"""
import re
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path

import requests

ROOT = Path(__file__).resolve().parent.parent
WEB = requests.Session()
WEB.headers = {"User-Agent": "Mozilla/5.0"}
US_BRANDS = {"vanguard": "VOO", "ishares": "IVV", "schwab": "SCHD.K", "spdr": "SPY", "invesco": "QQQ.O", "vaneck": "SMH.O", "globalx": "BOTZ.O", "jpmorgan": "JEPI.K",
             "ark": "ARKK.K", "yieldmax": "TSLY.K", "wisdomtree": "DGRW.O", "pacer": "COWZ.K", "2x": "QLD", "3x": "TQQQ.O"}


def get(url):
    try:
        res = WEB.get(url, timeout=30)
        return res.json() if res.ok else {}
    except (requests.RequestException, ValueError):
        return {}


def squared(svg):
    """둥근 바탕을 네모로 바꾼다. 모서리는 화면에서 둥글린다."""
    skip = [m.span() for m in re.finditer(r"<defs>.*?</defs>|<clipPath.*?</clipPath>|<mask.*?</mask>", svg, re.S)]
    for m in re.finditer(r"<(circle|ellipse|rect|path)\b[^>]*>", svg):
        if any(a <= m.start() < b for a, b in skip):
            continue
        r, fill = re.search(r'\brx?="([\d.]+)"', m[0]), re.search(r'fill="[^"]+"', m[0])
        whole = m[1] in ("circle", "ellipse") and r and float(r[1]) >= 19 or 'd="M40 20C40 31' in m[0]
        return svg[:m.start()] + f'<rect x="-1" y="-1" width="42" height="43" {fill[0]}/>' + svg[m.end():].removeprefix(f"</{m[1]}>") if whole and fill else svg
    return svg


def ranked(url, pages):
    with ThreadPoolExecutor(6) as pool:
        return [x for r in pool.map(lambda p: get(url.format(p)), range(1, pages + 1)) for x in r.get("stocks", [])]


def main():
    want = {}                                    # 찾는 열쇠 → 로고 주소
    for m, pages in (("KOSPI", 5), ("KOSDAQ", 3)):
        for x in ranked(f"https://m.stock.naver.com/api/stocks/marketValue/{m}?page={{}}&pageSize=100", pages):
            if x["stockEndType"] == "stock" and x.get("itemLogoUrl"):
                want[x["itemCode"]] = x["itemLogoUrl"]
    for m, pages in (("NASDAQ", 4), ("NYSE", 4)):
        for x in ranked(f"https://api.stock.naver.com/stock/exchange/{m}/marketValue?page={{}}&pageSize=100", pages):
            if x.get("itemLogoUrl"):
                want[f"us:{x['stockName'].strip()}"] = x["itemLogoUrl"]
    first = {}
    for line in (ROOT / "lib/krx.txt").read_text(encoding="utf-8").splitlines():
        if line and line[0] != "#":
            code, name = line.split("\t")
            first.setdefault(name.split()[0], []).append((code, name))
    for brand, items in first.items():
        if len(items) >= 3 and all(" " in n for _, n in items):
            url = get(f"https://m.stock.naver.com/api/stock/{items[0][0]}/basic").get("itemLogoUrl") or ""
            if "Common" not in url and re.search("/etf/|/brand/", url):
                want[f"kr:{brand}"] = url
    for brand, code in US_BRANDS.items():
        if url := get(f"https://api.stock.naver.com/etf/{code}/basic").get("itemLogoUrl"):
            want[f"etf:{brand}"] = url

    out = ROOT / "logos"
    out.mkdir(exist_ok=True)
    name_of = lambda url: re.sub(r"^Stock(KRETF|USETF|BRAND)?", "", url.rsplit("/", 1)[1]).lower()

    def fetch(url):
        path = out / name_of(url)
        if path.exists():
            return url, True
        try:
            res = WEB.get(url, timeout=30)
        except requests.RequestException:
            return url, False
        # 그림 파일이고 스크립트가 없을 때만 둔다
        good = res.ok and b"<svg" in res.content[:600] and not re.search(rb"<script|javascript:|\son\w+=", res.content, re.I) and len(res.content) < 40000
        if good:
            path.write_text(squared(res.content.decode("utf-8")), encoding="utf-8")
        return url, good

    with ThreadPoolExecutor(8) as pool:
        got = dict(pool.map(fetch, sorted(set(want.values()))))
    lines = [f"{k}\t{name_of(u)}" for k, u in sorted(want.items()) if got[u]]
    (ROOT / "lib/logos.txt").write_text("# 네이버 증권의 로고. tools/logos.py가 만든다\n" + "\n".join(lines) + "\n", encoding="utf-8")
    print(f"열쇠 {len(want)}개, 파일 {sum(got.values())}/{len(got)}개, {sum(p.stat().st_size for p in out.iterdir()) / 1e6:.1f}MB")


if __name__ == "__main__":
    main()
