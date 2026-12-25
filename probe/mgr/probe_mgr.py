"""Temporary probe: can past fund managers be read from fund houses' old monthly factsheets?

For each fund house:
  1. list the factsheet PDFs the Internet Archive has seen on its website(s) (CDX index), by year;
  2. check whether a sample of them can still be downloaded from the fund house, or else from the archive;
  3. read the text of a few (2016 → now) and look for the fund manager lines and their start dates.
Writes probe/mgr/out/ (summary.md, samples.json, cdx/*.json.gz, text/*.txt.gz). Nothing here touches the site.
"""
import gzip, io, json, re, time, os, sys, random, collections
import httpx

OUT = "probe/mgr/out"
os.makedirs(f"{OUT}/cdx", exist_ok=True); os.makedirs(f"{OUT}/text", exist_ok=True)
UA = {"User-Agent": "Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124 Safari/537.36 mf-analyzer-probe"}
T0 = time.time(); BUDGET = 100 * 60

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

cli = httpx.Client(headers=UA, follow_redirects=True, timeout=httpx.Timeout(60, read=300))


def get(url, tries=3, **kw):
    for i in range(tries):
        try:
            r = cli.get(url, **kw)
            if r.status_code in (429, 502, 503, 504): raise httpx.HTTPError(f"status {r.status_code}")
            return r
        except Exception as e:
            err = e; time.sleep(5 * (i + 1))
    raise err


def cdx(domain):
    rows = []
    for flt in (["filter=mimetype:application/pdf", "filter=urlkey:.*fact.*"], ["filter=urlkey:.*fact.*\\.pdf.*"]):
        q = (f"https://web.archive.org/cdx/search/cdx?url={domain}&matchType=domain&{'&'.join(flt)}"
             "&collapse=urlkey&output=json&fl=timestamp,original,statuscode,mimetype,length&limit=60000")
        try:
            r = get(q)
            js = r.json() if r.text.strip() else []
            rows = [dict(zip(js[0], x)) for x in js[1:]] if js else []
        except Exception as e:
            print("cdx fail", domain, e); rows = []
        if rows: break
        time.sleep(2)
    return rows


def pdf_text(b):
    import pypdfium2 as pdfium
    doc = pdfium.PdfDocument(b)
    parts = []
    for i in range(len(doc)):
        try: parts.append(doc[i].get_textpage().get_text_range())
        except Exception: parts.append("")
    return len(doc), "\n\f".join(parts)


MGR = re.compile(r"fund\s*manager", re.I)
SINCE = re.compile(r"(since|w\.e\.f\.?|managing\s+(?:the\s+)?(?:fund|scheme)\s+since)", re.I)


def fetch_pdf(row):
    """The PDF from the fund house's own site if it is still there, else the archive's copy."""
    out = {"url": row["original"], "ts": row["timestamp"]}
    try:
        r = get(row["original"], tries=1)
        out["live"] = r.status_code
        if r.status_code == 200 and r.content[:5] == b"%PDF-":
            out["src"] = "live"; return out, r.content
    except Exception as e:
        out["live"] = f"err {type(e).__name__}"
    try:
        r = get(f"https://web.archive.org/web/{row['timestamp']}id_/{row['original']}")
        out["archive"] = r.status_code
        if r.status_code == 200 and r.content[:5] == b"%PDF-":
            out["src"] = "archive"; return out, r.content
    except Exception as e:
        out["archive"] = f"err {type(e).__name__}"
    return out, None


summary, samples = [], {}
for house, doms in HOUSES.items():
    if time.time() - T0 > BUDGET: print("time budget reached"); break
    allrows = []
    home = {}
    for d in doms:
        try:
            r = get(f"https://www.{d}" if d.count(".") == 1 else f"https://{d}", tries=1); home[d] = r.status_code
        except Exception as e:
            home[d] = f"err {type(e).__name__}"
        rows = cdx(d); print(house, d, len(rows), flush=True)
        allrows += rows; time.sleep(2)
    with gzip.open(f"{OUT}/cdx/{house.replace(' ', '_')}.json.gz", "wt") as f: json.dump(allrows, f)
    ok = [r for r in allrows if r.get("statuscode") in ("200", "-") or r.get("statuscode", "").startswith("2")]
    byyear = collections.Counter(r["timestamp"][:4] for r in ok)
    # one sample a year in 2016, 2018, 2020, 2022, 2024 (+ latest), preferring names that look like the monthly factsheet of all schemes
    def score(r):
        u = r["original"].lower()
        return (("factsheet" in u or "fact-sheet" in u or "fact_sheet" in u) * 2 + any(m in u for m in ("jan", "feb", "mar", "apr", "may", "jun", "jul", "aug", "sep", "oct", "nov", "dec", "20")) - ("kim" in u or "sid" in u))
    picks = []
    for y in ("2016", "2018", "2020", "2022", "2024", "2026"):
        c = [r for r in ok if r["timestamp"][:4] == y]
        if c:
            c.sort(key=lambda r: (-score(r), -int(r.get("length") or 0) if (r.get("length") or "").isdigit() else 0))
            picks.append(c[0])
    res = []
    for row in picks:
        if time.time() - T0 > BUDGET: break
        info, b = fetch_pdf(row)
        if b:
            try:
                n, txt = pdf_text(b)
                info.update(pages=n, size_kb=len(b) // 1024, chars=len(txt), mgr_hits=len(MGR.findall(txt)), since_hits=len(SINCE.findall(txt)))
                snips = []
                for m in MGR.finditer(txt):
                    s = re.sub(r"\s+", " ", txt[max(0, m.start() - 40): m.start() + 220])
                    if s not in snips: snips.append(s)
                    if len(snips) >= 8: break
                info["snippets"] = snips
                with gzip.open(f"{OUT}/text/{house.replace(' ', '_')}_{row['timestamp'][:8]}.txt.gz", "wt") as f: f.write(txt)
            except Exception as e:
                info["text_error"] = str(e)[:200]
        res.append(info); time.sleep(1.5)
    samples[house] = res
    got = [x for x in res if x.get("pages")]
    summary.append(dict(house=house, home=home, archived=len(ok), years={y: byyear.get(y, 0) for y in map(str, range(2014, 2027))},
                        samples=len(res), read=len(got), live=sum(x.get("src") == "live" for x in res),
                        archive=sum(x.get("src") == "archive" for x in res), with_mgr=sum(x.get("mgr_hits", 0) > 0 for x in got)))
    json.dump(samples, open(f"{OUT}/samples.json", "w"), indent=1)
    print(summary[-1], flush=True)

with open(f"{OUT}/summary.md", "w") as f:
    f.write("| Fund house | Site | Archived factsheet PDFs | 2014–2026 by year | Samples | Read | From site | From archive | With manager lines |\n|---|---|---|---|---|---|---|---|---|\n")
    for s in summary:
        f.write(f"| {s['house']} | {s['home']} | {s['archived']} | {' '.join(f'{y[2:]}:{n}' for y, n in s['years'].items())} | {s['samples']} | {s['read']} | {s['live']} | {s['archive']} | {s['with_mgr']} |\n")
json.dump(summary, open(f"{OUT}/summary.json", "w"), indent=1)
print("done in", round((time.time() - T0) / 60, 1), "min")
