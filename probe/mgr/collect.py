"""Collect one combined factsheet per fund house per year-end (Dec 2016 .. Dec 2025, plus the latest) and save its text.

  python probe/mgr/collect.py "<house>" <outdir>

Candidates come from the Internet Archive's index (the house's domains and known factsheet folders) and from
known URL patterns on the fund houses' own sites. Each candidate is tried on the fund house's site first, then
the archive's copy. A file is kept when it is the combined factsheet (many pages, many 'fund manager' lines)
for a month close to the target. Writes <outdir>/<house>/<YYYY-MM>.raw.txt.gz (+ .layout.txt.gz) and manifest.json.
"""
import gzip, json, os, re, subprocess, sys, tempfile, time, urllib.parse
import httpx

HOUSES = {
    "SBI": ["sbimf.com"], "ICICI Prudential": ["icicipruamc.com"], "HDFC": ["hdfcfund.com"],
    "Nippon India": ["nipponindiaim.com", "reliancemutual.com"], "Kotak": ["kotakmf.com", "assetmanagement.kotak.com"],
    "Aditya Birla Sun Life": ["adityabirlacapital.com", "birlasunlife.com"], "UTI": ["utimf.com"], "Axis": ["axismf.com"],
    "Mirae Asset": ["miraeassetmf.co.in"], "DSP": ["dspim.com", "dspblackrock.com"], "Tata": ["tatamutualfund.com"],
    "Bandhan": ["bandhanmutual.com", "idfcmf.com"], "Edelweiss": ["edelweissmf.com"], "Motilal Oswal": ["motilaloswalmf.com"],
    "HSBC": ["assetmanagement.hsbc.co.in", "ltfs.com"], "Canara Robeco": ["canararobeco.com"], "Franklin Templeton": ["franklintempletonindia.com"],
    "Quant": ["quantmutual.com"], "PPFAS": ["ppfas.com"], "Invesco": ["invescomutualfund.com"], "Sundaram": ["sundarammutual.com"],
    "Baroda BNP Paribas": ["barodabnpparibasmf.in"], "Union": ["unionmf.com"], "LIC": ["licmf.com"], "Mahindra Manulife": ["mahindramanulife.com"],
    "Bank of India": ["boimf.in"], "JM Financial": ["jmfinancialmf.com"], "360 ONE": ["iiflmf.com", "360.one"], "WhiteOak": ["whiteoakamc.com"],
}
# folders known to hold factsheets (often on other hosts), read with a prefix query
PREFIX = {
    "HDFC": ["files.hdfcfund.com/s3fs-public/"],
    "ICICI Prudential": ["digitalfactsheet.icicipruamc.com/fact/pdf/"],
    "Aditya Birla Sun Life": ["mutualfund.adityabirlacapital.com/-/media/bsl/files/resources/factsheets/"],
    "Bandhan": ["idfcuatstorage.blob.core.windows.net/efactsheet/", "bandhanmutual.com/"],
    "DSP": ["dspim.com/downloads/", "www.dspim.com/downloads/", "dspim.com/docs/default-source/factsheets/"],
    "Kotak": ["kotakmf.com/factsheet/", "www.kotakmf.com/factsheet/", "assetmanagement.kotak.com/documents/"],
    "Nippon India": ["mf.nipponindiaim.com/InvestorServices/FactSheets/", "mf.nipponindiaim.com/InvestorServices/FactsheetsDocuments/"],
    "SBI": ["www.sbimf.com/docs/default-source/scheme-factsheets/", "www.sbimf.com/efactsheet/"],
    "UTI": ["www.utimf.com/", "utimf.com/"],
}
MONTHS = ["january", "february", "march", "april", "may", "june", "july", "august", "september", "october", "november", "december"]
MON3 = [m[:3] for m in MONTHS]


def templates(house, y, m):
    """URLs built from the fund house's own naming, for months the archive missed."""
    M, mm = MONTHS[m - 1], MON3[m - 1]
    ny, nm = (y + (m == 12), m % 12 + 1)
    out = []
    if house == "Aditya Birla Sun Life":
        b = f"https://mutualfund.adityabirlacapital.com/-/media/bsl/files/resources/factsheets/{y}/"
        out += [b + f"empower-{M}-{y}.pdf", b + f"{M}-{y}-empower.pdf", b + f"empower-{M}-{y}-rev-1.pdf", b + f"empower-{M}-{y}-rev.pdf",
                b + f"{M}-empower-{y}.pdf", b + f"empower-{M}-{y}-rev-2.pdf"]
    if house == "DSP":
        out += [f"https://www.dspim.com/downloads/dsp-factsheet-{M}_{y}.pdf", f"https://dspim.com/downloads/dsp-factsheet-{M}_{y}.pdf",
                f"https://www.dspim.com/downloads/dsp-factsheet-{M}-{y}.pdf"]
    if house == "Bandhan":
        b = f"https://idfcuatstorage.blob.core.windows.net/efactsheet/{ny}/{MON3[nm - 1]}/"
        out += [b + f"IDFC Factsheet {M.title()} {y}.pdf", b + f"Bandhan Factsheet {M.title()} {y}.pdf", b + f"IDFC MF Factsheet {M.title()} {y}.pdf"]
    if house == "Nippon India":
        out += [f"https://mf.nipponindiaim.com/InvestorServices/FactSheets/NipponIndia-MF-Factsheet-{M.title()}-{y}.pdf"]
    if house == "SBI":
        out += [f"https://www.sbimf.com/docs/default-source/scheme-factsheets/all-sbimf-schemes-factsheet-{M}-{y}.pdf"]
    if house == "ICICI Prudential":
        out += [f"https://digitalfactsheet.icicipruamc.com/fact/pdf/fund-factsheet-for-{M}-{y}.pdf"]
    return out


UA = {"User-Agent": "Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124 Safari/537.36"}
cli = httpx.Client(headers=UA, follow_redirects=True, timeout=httpx.Timeout(45, read=240))


def get(url, tries=2):
    err = None
    for i in range(tries):
        try:
            r = cli.get(url)
            if r.status_code in (429, 502, 503, 504):
                err = f"status {r.status_code}"; time.sleep(10 * (i + 1)); continue
            return r
        except Exception as e:
            err = type(e).__name__; time.sleep(4 * (i + 1))
    return err


def cdx(q):
    url = f"https://web.archive.org/cdx/search/cdx?{q}&collapse=urlkey&output=json&fl=timestamp,original,statuscode,length&limit=80000"
    r = get(url, 3)
    if isinstance(r, str) or r.status_code != 200 or not r.text.strip(): return []
    try:
        js = r.json(); return [dict(zip(js[0], x)) for x in js[1:]]
    except Exception:
        return []


def month_of(url, ts):
    """Content month guessed from the file name (or path), else the capture date less a month."""
    u = urllib.parse.unquote(url).lower().split("?")[0]
    for part in (u.rsplit("/", 1)[-1], u):
        mm = re.search(r"(jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec)[a-z]*[\s_\-\.]*'?((?:20)?[12]\d)(?!\d)", part)
        if mm:
            y = int(mm.group(2)); y = y + 2000 if y < 100 else y
            if 2012 <= y <= 2027: return y, MON3.index(mm.group(1)) + 1
        mm = re.search(r"(20[12]\d)[\s_\-/]*(jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec)", part)
        if mm: return int(mm.group(1)), MON3.index(mm.group(2)) + 1
    y, m = int(ts[:4]), int(ts[4:6]) - 1
    return (y, m) if m else (y - 1, 12)


def text_of(b):
    import pypdfium2 as pdfium
    doc = pdfium.PdfDocument(b)
    raw = []
    for i in range(len(doc)):
        try: raw.append(doc[i].get_textpage().get_text_range())
        except Exception: raw.append("")
    with tempfile.NamedTemporaryFile(suffix=".pdf") as f:
        f.write(b); f.flush()
        try: lay = subprocess.run(["pdftotext", "-layout", f.name, "-"], capture_output=True, timeout=240).stdout.decode("utf-8", "replace")
        except Exception: lay = ""
    return len(doc), "\n\f".join(raw), lay


DATE_RX = re.compile(r"(january|february|march|april|may|june|july|august|september|october|november|december)[\s,]+(?:\d{1,2}(?:st|nd|rd|th)?[\s,]+)?(20[12]\d)", re.I)


def as_of(raw):
    """The factsheet's month: the most common 'Month YYYY' on its first pages."""
    pages = raw.split("\f")[:4]
    c = {}
    for p in pages:
        for mo, y in DATE_RX.findall(p):
            k = (int(y), MONTHS.index(mo.lower()) + 1); c[k] = c.get(k, 0) + 1
    return max(c, key=c.get) if c else None


def main(house, outdir):
    t0 = time.time(); BUDGET = 150 * 60
    od = os.path.join(outdir, house.replace(" ", "_")); os.makedirs(od, exist_ok=True)
    rows = []
    for d in HOUSES[house]:
        rows += cdx(f"url={d}&matchType=domain&filter=urlkey:.*fact.*&filter=urlkey:.*pdf.*")
        time.sleep(2)
    for p in PREFIX.get(house, []):
        rows += [r for r in cdx(f"url={p}&matchType=prefix&filter=urlkey:.*pdf.*") if "fact" in r["original"].lower() or "empower" in r["original"].lower() or house != "UTI"]
        time.sleep(2)
    seen, cands = set(), []
    for r in rows:
        if r["original"] in seen or not (r.get("statuscode", "") in ("200", "-") or r.get("statuscode", "").startswith("3")): continue
        seen.add(r["original"]); cands.append(dict(url=r["original"], ts=r["timestamp"], ym=month_of(r["original"], r["timestamp"]), len=int(r["length"]) if (r.get("length") or "").isdigit() else 0))
    print(house, "archive candidates", len(cands), flush=True)
    targets = [(y, 12) for y in range(2016, 2026)] + [("latest", None)]
    manifest, tried = [], set()
    for y, m in targets:
        if time.time() - t0 > BUDGET: print("time budget reached"); break
        if y == "latest":
            pool = sorted((c for c in cands if c["ym"] >= (2026, 6)), key=lambda c: (-c["ym"][0], -c["ym"][1], -c["len"]))[:6]
            tpl = [t for mm in (11, 10, 9) for t in templates(house, 2026, mm)]
            want = [(2026, mm) for mm in range(6, 13)]
        else:
            win = [(y, 12), (y + 1, 1), (y, 11), (y + 1, 2), (y, 10), (y + 1, 3), (y, 9)]
            pool = sorted((c for c in cands if c["ym"] in win), key=lambda c: (win.index(c["ym"]), -c["len"]))[:8]
            tpl = [t for (yy, mm) in win[:4] for t in templates(house, yy, mm)]
            want = win
        tries = [(c["url"], c["ts"]) for c in pool] + [(t, None) for t in tpl]
        got = None
        for url, ts in tries:
            if url in tried or time.time() - t0 > BUDGET: continue
            tried.add(url)
            b, src = None, None
            r = get(url, 1)
            if not isinstance(r, str) and r.status_code == 200 and r.content[:5] == b"%PDF-": b, src = r.content, "site"
            elif ts:
                r = get(f"https://web.archive.org/web/{ts}id_/{url}", 2)
                if not isinstance(r, str) and r.status_code == 200 and r.content[:5] == b"%PDF-": b, src = r.content, "archive"
                time.sleep(1.5)
            if not b: continue
            try: n, raw, lay = text_of(b)
            except Exception as e: print("  pdf error", url, e); continue
            hits = len(re.findall(r"fund\s*manager", raw, re.I))
            ao = as_of(raw)
            ok = n >= 15 and hits >= 8 and (ao in want if ao else True)
            print(f"  {y}: {src} pages={n} mgr={hits} as_of={ao} ok={ok} {url[-80:]}", flush=True)
            if ok:
                got = dict(target=str(y), as_of=f"{ao[0]}-{ao[1]:02d}" if ao else None, url=url, ts=ts, src=src, pages=n, mgr_hits=hits)
                key = got["as_of"] or (f"{y}-12" if y != "latest" else "latest")
                with gzip.open(f"{od}/{key}.raw.txt.gz", "wt") as f: f.write(raw)
                with gzip.open(f"{od}/{key}.layout.txt.gz", "wt") as f: f.write(lay)
                got["file"] = key
                break
        manifest.append(got or dict(target=str(y), missing=True, tried=len(tries)))
        json.dump(manifest, open(f"{od}/manifest.json", "w"), indent=1)
    print(house, "done", sum(1 for x in manifest if not x.get("missing")), "/", len(manifest), round((time.time() - t0) / 60, 1), "min")


if __name__ == "__main__":
    main(sys.argv[1], sys.argv[2])
