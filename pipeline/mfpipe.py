"""Nightly pipeline for the Mutual Fund Analyzer.

1. Makes sure the NAV history holds every AMFI daily file the analysis needs
   (fetched from AMFI, or from the public captn3m0/historical-mf-data archive as a fallback).
2. Rebuilds the fund universe from the latest files and computes returns, peer ranks,
   risk and rolling statistics.
3. Writes the site: data/latest.json, data/manifest.json, the standalone HTML and the Excel workbook.

Run:  python pipeline/mfpipe.py --history history --out site
"""
import argparse, collections, shutil, datetime as dt, gzip, io, json, math, os, re, sys, time, urllib.request, urllib.error
import numpy as np, pandas as pd

AMFI_URL = "https://portal.amfiindia.com/DownloadNAVHistoryReport_Po.aspx?frmdt={d:%d-%b-%Y}"
AMFI_RANGE_URL = "https://portal.amfiindia.com/DownloadNAVHistoryReport_Po.aspx?frmdt={d:%d-%b-%Y}&todt={d:%d-%b-%Y}"
AMFI_LATEST_URL = "https://www.amfiindia.com/spages/NAVAll.txt"   # today's NAVs only; same columns, read by header
ARCHIVE_URL = "https://raw.githubusercontent.com/captn3m0/historical-mf-data/main/data/{d:%Y/%m/%d}.csv"
# AMFI's scheme list (all schemes, with NFO launch and closing dates). Used only for the "open for investment now" list;
# if it can't be read, the run carries on and the page says the list is unavailable.
SCHEME_MASTER_URLS = ("https://portal.amfiindia.com/DownloadSchemeData_Po.aspx?mf=0",
                      "https://www.amfiindia.com/spages/DownloadSchemeData_Po.aspx?mf=0")
FULL_DAY_ROWS = 3000          # a market-day file has ~9,000 rows; weekend files only a few hundred
HERE = os.path.dirname(os.path.abspath(__file__))

# ---------------------------------------------------------------- history store
class History:
    def __init__(self, root):
        self.root = root
        self.empty_file = os.path.join(root, "no_data_dates.txt")
        self.empty = set(open(self.empty_file).read().split()) if os.path.exists(self.empty_file) else set()
        self.fetched = 0

    def path(self, d): return os.path.join(self.root, f"{d:%Y}", f"{d:%m}", f"{d:%d}.csv.gz")
    def has(self, d): return os.path.exists(self.path(d))
    def read(self, d):
        with gzip.open(self.path(d), "rt", encoding="utf-8", errors="replace") as f: return f.read()
    def dates(self):
        out = []
        for y in sorted(os.listdir(self.root)):
            if not y.isdigit(): continue
            for m in sorted(os.listdir(os.path.join(self.root, y))):
                for f in sorted(os.listdir(os.path.join(self.root, y, m))):
                    if f.endswith(".csv.gz"): out.append(dt.date(int(y), int(m), int(f[:2])))
        return out

    def _get(self, url):
        req = urllib.request.Request(url, headers={"User-Agent": "Mozilla/5.0 (mf-analyzer-data)"})
        last = None
        for attempt in range(3):
            try:
                with urllib.request.urlopen(req, timeout=30) as r:
                    return r.read().decode("utf-8", errors="replace")
            except urllib.error.HTTPError as e:
                last = e
                if e.code < 500: break          # 404 etc: the file is simply not there
            except Exception as e:
                last = e
                if "Tunnel" in str(e) or "403" in str(e): break
            time.sleep(3 * (attempt + 1))
        print(f"  ! {url}: {last}"); return None

    def fetch(self, d, refresh=False):
        """Download one day's AMFI file. Returns True if a file is stored for d."""
        if self.has(d) and not refresh: return True
        if d.isoformat() in self.empty and not refresh: return False
        txt = None
        # Recent days come from AMFI first (the archive may not have them yet);
        # older days come from the archive first, which is much faster for bulk history.
        recent = d >= dt.date.today() - dt.timedelta(days=10)
        amfi = (AMFI_URL.format(d=d), AMFI_RANGE_URL.format(d=d))
        urls = (*amfi, ARCHIVE_URL.format(d=d)) if recent else (ARCHIVE_URL.format(d=d), *amfi)
        if d >= dt.date.today() - dt.timedelta(days=4):
            urls = (*urls, AMFI_LATEST_URL)
        for url in urls:
            t = self._get(url)
            if not t: continue
            if not t.lstrip().startswith("Scheme Code"):
                # a page that is not a NAV file (an error or a block page): say so, briefly, so it shows in the run log
                print(f"  ! {url}: not a NAV file: {' '.join(t.split())[:120]!r}")
                continue
            if url == AMFI_LATEST_URL and t.count(f";{d:%d-%b-%Y}") < 1000:
                continue                        # the latest file is for another day
            if url == AMFI_LATEST_URL:          # it also lists old prices of inactive schemes: keep only this day's rows
                day = f";{d:%d-%b-%Y}"
                t = "\n".join(l for l in t.splitlines() if not re.match(r"^\d+;", l) or l.rstrip().endswith(day)) + "\n"
            txt = t; break
        self.fetched += 1
        if self.fetched % 25 == 0: print(f"  fetched {self.fetched} files (now at {d})", flush=True)
        if txt is None:
            if d < dt.date.today() - dt.timedelta(days=7):   # only remember gaps once they are old enough to be final
                self.empty.add(d.isoformat())
            return False
        if self.has(d) and self.read(d) == txt:
            return True                         # unchanged: leave the stored file alone
        os.makedirs(os.path.dirname(self.path(d)), exist_ok=True)
        # mtime=0 keeps the compressed bytes identical for identical content,
        # so re-downloading an unchanged day never shows up as a new commit
        with open(self.path(d), "wb") as raw, gzip.GzipFile(fileobj=raw, mode="wb", mtime=0) as gz:
            gz.write(txt.encode("utf-8"))
        return True

    def save_empty(self):
        with open(self.empty_file, "w") as f: f.write("\n".join(sorted(self.empty)) + "\n")

    def lines(self, d):
        if not hasattr(self, "_lines"): self._lines = {}
        if d not in self._lines: self._lines[d] = self.read(d).count("\n") if self.has(d) else 0
        return self._lines[d]
    def ensure_last(self, target, min_lines=3000, lookback=8):
        """Make sure the last trading day on or before target is stored (month-ends must be exact). A day that
        only a few funds priced (a holiday such as Good Friday) is kept, and the trading day before it is
        fetched too, so every fund has a month-end price. Returns the line count of the full day."""
        for k in range(lookback + 1):
            d = target - dt.timedelta(days=k)
            if d.weekday() >= 5: continue
            if self.has(d) or self.fetch(d):
                n = self.lines(d)
                if n >= min_lines: return n
        return 0
    def ensure_near(self, target, lookback=6):
        """Make sure some weekday file in [target-lookback, target] exists."""
        days = [target - dt.timedelta(days=k) for k in range(lookback + 1)]
        days = [d for d in days if d.weekday() < 5]
        if any(self.has(d) for d in days): return
        for d in days:
            if self.fetch(d): return


def parse_file(txt):
    """Rows from one AMFI NAV-history file. Column positions are read from the header,
    because AMFI has used three layouts over the years."""
    lines = txt.splitlines()
    if not lines: return []
    hdr = [h.strip().lower() for h in lines[0].split(";")]
    def col(*names, default=None):
        for n in names:
            for i, h in enumerate(hdr):
                if h.startswith(n): return i
        return default
    iname, iplan, iopt = col("scheme name", "nav name", default=1), col("plan"), col("option")
    ii1, ii2 = col("isin div payout", default=2), col("isin div reinvest", default=3)
    inav, idate = col("net asset value", default=4), col("date", default=len(hdr) - 1)
    struct = cat = mf = None
    out = []
    for line in lines[1:]:
        line = line.rstrip("\r\n")
        if not line.strip(): continue
        if ";" not in line:
            m = re.match(r"\s*(Open Ended|Close Ended|Interval Fund) Schemes\s*\(\s*(.*?)\s*\)\s*$", line)
            if m: struct, cat = m.group(1), m.group(2)
            else: mf = line.strip()
            continue
        p = [x.strip() for x in line.split(";")]
        if not p[0].isdigit() or len(p) <= inav: continue
        try: navf = float(p[inav])
        except ValueError: continue
        if navf <= 0: continue
        g = lambda i: p[i] if i is not None and i < len(p) else ""
        name, plan, opt = g(iname), g(iplan), g(iopt)
        if plan and not re.search(r"\b(DIRECT|REGULAR)\b", name.upper()):
            # newer AMFI files carry the scheme name alone, with plan and option in their own columns
            name = " - ".join(x for x in (name, plan, opt) if x)
        out.append(dict(code=int(p[0]), name=name, plan=g(iplan), option=g(iopt), isin1=g(ii1), isin2=g(ii2), nav=navf,
                        date=g(idate), structure=struct, category=cat, mf=mf))
    return out

# ---------------------------------------------------------------- AMFI scheme list (NFO dates)
DATE_FMTS = ("%d-%b-%Y", "%d-%B-%Y", "%d-%m-%Y", "%d/%m/%Y", "%Y-%m-%d", "%d %b %Y", "%d-%b-%y", "%d/%m/%y")
def parse_day(x):
    x = (x or "").strip()
    for f in DATE_FMTS:
        try: return dt.datetime.strptime(x, f).date()
        except ValueError: pass
    return None

def parse_master(txt):
    """Rows of AMFI's scheme list. Columns are found by their header names, not positions.
    Returns (rows, note): rows is None when the text is not a scheme list."""
    import csv
    lines = [l for l in txt.splitlines() if l.strip()]
    hi = next((i for i, l in enumerate(lines[:20]) if "launch" in l.lower() and "closure" in l.lower()), None)
    if hi is None: return None, "no header with Launch and Closure"
    hdr = [h.strip().lower() for h in next(csv.reader([lines[hi]]))]
    def col(*keys):
        for k in keys:
            for i, h in enumerate(hdr):
                if k in h: return i
        return None
    c = dict(amc=col("amc", "mutual fund"), code=col("code"), name=col("scheme name"), type=col("scheme type", "type"),
             cat=col("scheme category", "category"), navname=col("nav name"), minamt=col("minimum"), launch=col("launch"), close=col("closure"))
    if c["launch"] is None or c["close"] is None or c["name"] is None: return None, f"missing columns in {hdr}"
    out, bad = [], 0
    for row in csv.reader(lines[hi + 1:]):
        if len(row) < len(hdr) - 1: bad += 1; continue
        g = lambda k: row[c[k]].strip() if c[k] is not None and c[k] < len(row) else ""
        code = g("code")
        out.append(dict(amc=g("amc"), code=int(code) if code.isdigit() else None, name=g("name"), type=g("type"), cat=g("cat"),
                        navname=g("navname"), minamt=g("minamt"), launch=parse_day(g("launch")), close=parse_day(g("close"))))
    return out, f"{len(out)} rows, {bad} skipped, columns {hdr}"

def scheme_master(hist):
    """Today's AMFI scheme list. Only the few schemes with a recent or open offer are saved in history/,
    so a later run can fall back to them if AMFI is down. Returns (rows, date) or (None, None)."""
    keep = os.path.join(hist.root, "nfo_schemes.json")
    today = (dt.datetime.now(dt.timezone.utc) + dt.timedelta(hours=5, minutes=30)).date()
    for url in SCHEME_MASTER_URLS:
        txt = hist._get(url)
        if not txt: continue
        rows, note = parse_master(txt)
        print(f"  scheme list from {url}: {note}", flush=True)
        if rows and sum(1 for r in rows if r["launch"]) > 500:
            recent = [dict(r, launch=r["launch"].isoformat(), close=r["close"].isoformat()) for r in rows
                      if r["launch"] and r["close"] and r["close"] >= today - dt.timedelta(days=30)]
            blob = json.dumps(dict(day=today.isoformat(), rows=recent), indent=0, sort_keys=True)
            old = open(keep).read() if os.path.exists(keep) else None
            if old is None or json.loads(old).get("rows") != json.loads(blob)["rows"]:
                with open(keep, "w") as f: f.write(blob)
            return rows, today
        print(f"  ! scheme list not usable; first 160 characters: {' '.join(txt.split())[:160]!r}")
    if os.path.exists(keep):
        try:
            saved = json.load(open(keep))
            rows = [dict(r, launch=dt.date.fromisoformat(r["launch"]), close=dt.date.fromisoformat(r["close"])) for r in saved["rows"]]
            print(f"  using the saved list of recent offers from {saved['day']}")
            return rows, dt.date.fromisoformat(saved["day"])
        except Exception as e:
            print(f"  ! saved offers unreadable: {e}")
    return None, None

def open_nfos(rows, today, priced, houses=None):
    """Schemes whose new fund offer is open today and that have no price yet, one entry per scheme.
    houses maps a code to its fund house name in the NAV data, so the scheme list's company names
    ("... Asset Management Company Limited") can be shown as the fund house people know."""
    name_of = collections.defaultdict(collections.Counter)
    for r in rows:
        if houses and r["code"] in houses: name_of[r["amc"]][houses[r["code"]]] += 1
    known = sorted({h for h in (houses or {}).values()}, key=len, reverse=True)
    def by_name(amc):   # "Abakkus Investment Managers Pvt Ltd" -> "Abakkus Mutual Fund"
        a = amc.upper()
        for h in known:
            short = re.sub(r"\s+MUTUAL FUND$", "", h.upper()).strip()
            if len(short) >= 2 and (a == short or a.startswith(short + " ")): return h
        return amc
    house = lambda amc: name_of[amc].most_common(1)[0][0] if name_of.get(amc) else by_name(amc)
    seen = {}
    for r in rows:
        if not (r["launch"] and r["close"] and r["launch"] <= today <= r["close"]): continue
        if r["code"] in priced: continue
        k = (r["amc"], r["name"])
        e = seen.setdefault(k, dict(house=house(r["amc"]), name=r["name"], type=r["type"], cat=re.sub(r"^.*?(Schemes?|\(ETFs\))\s*-\s*", "", r["cat"]).strip() or r["cat"],
                                    open=r["launch"].isoformat(), close=r["close"].isoformat(), min=r["minamt"], plans=0))
        e["plans"] += 1
    return sorted(seen.values(), key=lambda e: (e["close"], e["house"], e["name"]))

# ---------------------------------------------------------------- classification
def clean_cat(c): return c.replace("’", "'").replace("  ", " ").strip()
def asset_class(c):
    if c.startswith(("Equity Scheme", "Equity Schemes")) or c == "ELSS": return "Equity"
    if c.startswith(("Debt Scheme", "Income/Debt")) or c == "Income": return "Debt"
    if c.startswith(("Hybrid Scheme", "Hybrid Schemes")): return "Hybrid"
    if "Index Fund" in c: return "Index Fund"
    if "ETF" in c: return "ETF"
    if "FoF Overseas" in c or "Overseas Fund of Funds" in c: return "Fund of Funds - Overseas"
    if "FoF Domestic" in c or "Fund of Funds Scheme (Domestic)" in c: return "Fund of Funds - Domestic"
    if c.startswith("Life Cycle"): return "Life Cycle Fund"
    if "Solution Oriented" in c or "Children" in c: return "Solution Oriented (legacy)"
    return "Other"
def sub_cat(c):
    c = clean_cat(c); s = c.split(" - ", 1)[1].strip() if " - " in c else c
    s = {"Children's Fund": "Children's Fund", "Childrens' Fund": "Children's Fund", "Fund of Funds Scheme (Domestic)": "FoF Domestic",
         "Fund of Funds investing overseas": "FoF Overseas", "Income": "Income (close-ended)"}.get(s, s)   # bare "ELSS" is open-ended; see harm_s
    return s.replace("ELSS- Tax Saver Fund", "ELSS - Tax Saver Fund")

FREQ = r"(DAILY|WEEKLY|FORTNIGHTLY|MONTHLY|QUARTERLY|HALF[\s-]?YEARLY|SEMI[\s-]?ANNUAL|ANNUAL|YEARLY|PERIODIC|REGULAR)"
CUT = re.compile(r"""(\s*[-–(,:]?\s*(
   DIRECT\b|\bDIR\b|REGULAR\s+PLAN|\bREGULAR\b(?!\s+SAVINGS|\s+INCOME)|\bREG\b|RETAIL\b|INSTITUTIONAL\b|\bINST\b|EXISTING\s+PLAN|
   \bPLAN\s*[-–]?\s*(A|B)\b(?=\s*[-–]?\s*(GROWTH|IDCW|DIV|BONUS|$))|
   IDCW\b|DIVIDEND(?!\s+YIELD)|\bDIV\b|INCOME\s+DISTRIBUTION|BONUS\b|PAYOUT|REINVEST|
   GROWTH(?!\s+(OPPORTUNIT|SECTOR|FUND|ADVANTAGE|LEADER|PLUS|&|ENGINE))|CUMULATIVE|
   """ + FREQ + r"""\s+(IDCW|DIVIDEND|OPTION|PLAN|BONUS)|
   \bOPTION\b|\bOPT\b|UNCLAIMED|\bREDEMPTION\s+(UP\s*TO|GREATER|ABOVE|BELOW|BEYOND)|DISCONTINUED\s+PF|\bP\s?F\s+(OPT|PLAN)|\d+%\s*IDCW|\bDCW\b|\bIDWC\b
 ).*$)""", re.X | re.I)
def base_name(n):
    u = re.sub(r"\s+", " ", n.replace("–", "-")).strip()
    b = CUT.sub("", u)
    b = re.sub(r"[\s\-–(,:]+$", "", b).strip()
    b = re.sub(r"\s+" + FREQ + r"$", "", b, flags=re.I).strip(" -")
    b = re.sub(r"\s*\bPLAN$", "", b, flags=re.I).strip(" -") or u
    if b.count("(") > b.count(")"): b += ")"
    return b
def gkey(s):
    s = s.upper().replace("&", "AND"); s = re.sub(r"\bFUND\b|\bSCHEME\b|\bTHE\b", "", s)
    return re.sub(r"[^A-Z0-9]", "", s)
def norm_opt(o, name):
    t = (o + " " + name).upper()
    if "UNCLAIM" in t or re.search(r"REDEMPTION (UP ?TO|GREATER|ABOVE|BELOW|BEYOND)", t): return "Unclaimed amounts plan"
    if re.search(r"DISCONTINUED|DEFINED MATURITY|AUTO REDEMPTION|AUTOMATIC|DONATION", t): return "Special / legacy option"
    o = re.sub(r"\b(DCW|IDWC)\b", "IDCW", o, flags=re.I)
    if re.fullmatch(r"(?i)\s*(payout|reinvest\w*|payout(/| and )reinvest\w*|reinvest\w*/payout)\s*", o): o = "IDCW " + o
    if "BONUS" in t: return "Bonus"
    if re.search(r"IDCW|DIVIDEND(?! YIELD)|INCOME DISTRIBUTION", o.upper()) or (not o and re.search(r"IDCW|DIVIDEND(?! YIELD)", name.upper())):
        if re.search(r"REINV", t): return "IDCW Reinvestment"
        if re.search(r"TRANSFER|SWEEP", t): return "IDCW Transfer"
        if re.search(r"PAYOUT|PAYMENT", t): return "IDCW Payout"
        return "IDCW (Payout/Reinvest)"
    if re.search(r"GROWTH|CUMULATIVE", o.upper()): return "Growth"
    if not o and re.search(r"ETF|EXCHANGE TRADED|BEES", name.upper()): return "ETF units"
    if not o and re.search(r"GROWTH|CUMULATIVE", name.upper()): return "Growth"
    return o.title() if o else "Not specified"
def norm_plan(p, name):
    if p: return p.replace(" Plan", "")
    u = name.upper()
    if re.search(r"\bDIRECT\b", u): return "Direct"
    if re.search(r"\bREGULAR\b", u): return "Regular"
    return "Single plan (ETF / legacy)"
HMAP = {"ELSS": "ELSS - Tax Saver Fund", "ELSS (close-ended)": "ELSS - Tax Saver Fund (close-ended)", "Sectoral/ Thematic": "Sectoral/Thematic (combined, pre-2026 label)",
        "Ultra Short Duration Fund": "Ultra Short Term Fund", "Low Duration Fund": "Ultra Short to Short Term Fund", "Short Duration Fund": "Short Term Fund",
        "Medium Duration Fund": "Medium Term Fund", "Medium to Long Duration Fund": "Medium to Long Term Fund", "Long Duration Fund": "Long Term Fund",
        "Dynamic Bond": "Dynamic Term Fund", "Floater Fund": "Floating Interest Rates Fund", "Banking and PSU Fund": "Banking and PSU Debt Fund",
        "Gilt Fund with 10 year constant duration": "10-year Constant Maturity Gilt Fund",
        "Dynamic Asset Allocation or Balanced Advantage": "Balanced Advantage Fund/ Dynamic Asset Allocation", "Equity Savings": "Equity Savings Fund",
        "Multi Asset Allocation": "Multi Asset Allocation Fund"}
DEBTRX = re.compile(r"G-?SEC|GILT|SDL|BOND|CRISIL[- ]IBX|T-?BILL|LIQUID|TREASURY|PSU DEBT|CORPORATE|MONEY MARKET|1D RATE|OVERNIGHT|TARGET MATURITY|\bAAA\b", re.I)
def harm(sub, ac, n):
    if ac in ("Index Fund", "ETF"):
        known = {"Equity Funds": "Equity", "Debt Funds": "Debt", "Hybrid Fund": "Hybrid", "Gold ETF": "Gold", "Silver ETF": "Silver", "Equity ETF": "Equity",
                 "Debt ETF": "Debt", "Hybrid ETF": "Hybrid", "ETFs investing overseas": "Overseas", "Other ETF": "Other"}
        if sub in known: m = known[sub]
        else:
            u = n.upper()
            if "GOLD" in u: m = "Gold"
            elif "SILVER" in u: m = "Silver"
            elif re.search(r"NASDAQ|S&P 500|HANG SENG|NYSE|FANG|MSCI|GLOBAL|US |JAPAN|TAIWAN|CHINA", u): m = "Overseas"
            elif DEBTRX.search(u): m = "Debt"
            elif re.search(r"\d+:\d+|EQUITY.*G-?SEC|PLUS .* G-?SEC", u): m = "Hybrid"
            else: m = "Equity"
        return f"{'Index Fund' if ac == 'Index Fund' else 'ETF'} - {m}"
    return HMAP.get(sub, sub)

def harm_s(sub, ac, n, structure):
    """harm(), plus: an ELSS fund is close-ended only when AMFI lists it under close-ended schemes
    (older files call open-ended ELSS funds just "ELSS", which used to put them in the close-ended group)."""
    h = harm(sub, ac, n)
    if h in ("ELSS - Tax Saver Fund", "ELSS (close-ended)") or sub == "ELSS":
        h = "ELSS - Tax Saver Fund" + (" (close-ended)" if structure == "Close Ended" else "")
    return h

PROXY_BASE = {"Large Cap Fund": 120716, "Large & Mid Cap Fund": 149343, "Mid Cap Fund": 147622, "Small Cap Fund": 147623}
for _h in ["Flexi Cap Fund", "Multi Cap Fund", "Focused Fund", "Value Fund", "Contra Fund", "Dividend Yield Fund", "ELSS - Tax Saver Fund",
           "ELSS - Tax Saver Fund (close-ended)", "Sectoral/Thematic (combined, pre-2026 label)", "Thematic Fund", "Sectoral Fund"]:
    PROXY_BASE[_h] = 147625

# ---------------------------------------------------------------- main build
def latest_full_date(hist, today):
    """Fetch the last ten days and return the latest date with a full market-day file."""
    for k in range(10, -1, -1):
        d = today - dt.timedelta(days=k)
        if d.weekday() < 5: hist.fetch(d, refresh=(k <= 3))
    for k in range(0, 15):
        d = today - dt.timedelta(days=k)
        if hist.has(d) and len(parse_file(hist.read(d))) >= FULL_DAY_ROWS: return d
    raise SystemExit("No full AMFI file in the last 15 days")

def needed_dates(T):
    T = pd.Timestamp(T)
    anchors = {"1M": T - pd.DateOffset(months=1), "3M": T - pd.DateOffset(months=3), "6M": T - pd.DateOffset(months=6),
               "1Y": T - pd.DateOffset(years=1), "3Y": T - pd.DateOffset(years=3), "5Y": T - pd.DateOffset(years=5)}
    years = [T.year - 5 + i for i in range(5)]           # year-ends: Y-5 .. Y-1
    yends = {y: pd.Timestamp(f"{y}-12-31") for y in years}
    fridays = pd.date_range(anchors["5Y"] - pd.Timedelta(days=14), T, freq="W-FRI")
    return anchors, yends, fridays

def build(history_dir, out_dir, today=None):
    today = today or (dt.datetime.now(dt.timezone.utc).replace(tzinfo=None) + dt.timedelta(hours=5, minutes=30)).date()
    hist = History(history_dir)
    T = latest_full_date(hist, today)
    print("Latest full AMFI date:", T, flush=True)
    anchors, yends, fridays = needed_dates(T)
    sys.path.insert(0, HERE)
    import fundsize
    want_q = fundsize.quarter_ends(today)
    qstart = dt.date(int(want_q[0][:4]), int(want_q[0][5:]) - 2, 1)      # first day of the oldest size quarter
    qfridays = [d for d in pd.date_range(qstart, fridays[0], freq="W-FRI") if d < fridays[0]]
    # month-end files for 10 years of history (risk measures, ratings, year-by-year history); fetched once
    long_start = dt.date(T.year - 15, 12, 31)     # 15 years: 10 shown, plus 5 more for the 5-year part of early ratings
    for d in list(fridays) + list(anchors.values()) + qfridays:
        hist.ensure_near(d.date())
    # the exact last trading day of every month for 10 years: calendar-year returns, monthly risk, ratings
    full = 3000
    for d in pd.date_range(long_start, T, freq="ME"):
        n = hist.ensure_last(d.date(), int(full * 0.85))
        if n: full = n
    for k in range(14):
        d = T - dt.timedelta(days=k)
        if d.weekday() < 5 and not hist.has(d): hist.fetch(d)
    hist.save_empty()
    print("Files fetched this run:", hist.fetched)

    # ---- load history window
    start = (anchors["5Y"] - pd.Timedelta(days=21)).date()
    rows, latest = [], {}
    qsum, qn = collections.defaultdict(float), collections.defaultdict(int)   # (code, quarter) -> NAV sum, count
    old = {}                                    # month-end NAVs before the 5-year window: (month end, code) -> NAV
    lo = min(start, qstart, long_start - dt.timedelta(days=7))
    for d in hist.dates():
        if d < lo or d > T: continue
        recs = parse_file(hist.read(d))
        qk = fundsize.quarter_of(d)
        if d >= qstart:
            for r in recs:
                if r["nav"] and r["nav"] > 0: qsum[(r["code"], qk)] += r["nav"]; qn[(r["code"], qk)] += 1
        if d < start:
            mk = pd.Timestamp(d) + pd.offsets.MonthEnd(0)
            for r in recs:
                if r["nav"] and r["nav"] > 0: old[(mk, r["code"])] = r["nav"]   # later files in the month overwrite
            continue
        for r in recs: rows.append((d, r["code"], r["nav"]))
        if d > T - dt.timedelta(days=14):
            for r in recs: latest[r["code"]] = r            # later files overwrite
    df = pd.DataFrame(rows, columns=["date", "code", "nav"]).drop_duplicates(["date", "code"], keep="last")
    df["date"] = pd.to_datetime(df["date"])
    universe = [r for r in latest.values() if r["structure"] and r["category"]]
    codes = {r["code"] for r in universe}
    df = df[df.code.isin(codes)]
    W = df.pivot(index="date", columns="code", values="nav").sort_index()
    Tts = pd.Timestamp(T)

    # ---- plans and schemes
    R = []
    for r in universe:
        cat = clean_cat(r["category"])
        x = dict(r)
        x.update(category_raw=cat, asset_class=asset_class(cat), sub_category=sub_cat(r["category"]),
                 plan_n=norm_plan(r["plan"], r["name"]), option_n=norm_opt(r["option"], r["name"]), base=base_name(r["name"]))
        x["k"] = (r["mf"], r["structure"], gkey(x["base"]))
        R.append(x)
    groups = collections.OrderedDict()
    for x in sorted(R, key=lambda x: (x["mf"].upper(), x["k"])): groups.setdefault(x["k"], []).append(x)
    order = {"Equity": 1, "Debt": 2, "Hybrid": 3, "Index Fund": 4, "ETF": 5, "Fund of Funds - Domestic": 6, "Fund of Funds - Overseas": 7,
             "Life Cycle Fund": 8, "Solution Oriented (legacy)": 9, "Other": 10}
    sorder = {"Open Ended": 0, "Interval Fund": 1, "Close Ended": 2}
    schemes = []
    for k, v in groups.items():
        name = collections.Counter(x["base"] for x in v).most_common(1)[0][0]
        for pref in [("Direct", "Growth"), ("Regular", "Growth")]:
            m = [x for x in v if (x["plan_n"], x["option_n"]) == pref]
            if m: name = m[0]["base"]; break
        cat = collections.Counter(x["category_raw"] for x in v).most_common(1)[0][0]
        x0 = [x for x in v if x["category_raw"] == cat][0]
        ac = x0["asset_class"]
        schemes.append(dict(mf=v[0]["mf"], name=name, structure=v[0]["structure"], asset_class=ac, sub=x0["sub_category"],
                            hsub=harm_s(x0["sub_category"], ac, name, v[0]["structure"]), members=v))
    schemes.sort(key=lambda s: (s["mf"].upper(), sorder.get(s["structure"], 3), order[s["asset_class"]], s["sub"], s["name"].upper()))
    meta = []
    for i, s in enumerate(schemes, 1):
        sid = f"S{i:04d}"
        for x in s["members"]:
            pk = "ETF" if s["asset_class"] == "ETF" else x["plan_n"]
            meta.append(dict(code=x["code"], sid=sid, fund_house=x["mf"], scheme=s["name"], plan_name=x["name"], plan=x["plan_n"], option=x["option_n"],
                             structure=s["structure"], asset_class=s["asset_class"], hsub=s["hsub"], isin=x["isin1"], isin2=x["isin2"],
                             group=f"{s['asset_class']} | {s['hsub']} | {pk}", is_growth=x["option_n"] in ("Growth", "ETF units"),
                             segregated="SEGREGATED" in x["name"].upper()))
    M = pd.DataFrame(meta).set_index("code")
    W = W.reindex(columns=M.index)

    # ---- clean splits and bad prints
    def clean(s):
        s = s.dropna()
        if len(s) < 3: return s
        v = s.values.copy(); idx = s.index; i = 1
        while i < len(v):
            r = v[i] / v[i - 1]
            if r < 0.4 or r > 2.5:
                nxt = v[i + 1] / v[i - 1] if i + 1 < len(v) else r
                if (nxt < 0.4 or nxt > 2.5) and abs(math.log(nxt / r)) < 0.3: v[:i] = v[:i] * r
                else:
                    keep = np.ones(len(v), bool); keep[i] = False; v = v[keep]; idx = idx[keep]; continue
            i += 1
        return pd.Series(v, index=idx, name=s.name)
    Wc = pd.concat([clean(W[c]) for c in W.columns], axis=1, sort=True).sort_index().reindex(columns=M.index)
    # ---- month-end grid over 10 years: older month-end files, then the 5-year window's last NAV of each month
    recent_m = Wc.resample("ME").last()
    if old:
        os_ = pd.Series(old); os_.index = pd.MultiIndex.from_tuples(os_.index)
        oldm = os_.unstack().reindex(columns=M.index)
        oldm = oldm[oldm.index < recent_m.index[0]]
        ML = pd.concat([oldm, recent_m]).sort_index()
    else:
        ML = recent_m
    ML = ML[ML.index >= pd.Timestamp(long_start)]
    ML = pd.concat([clean(ML[c]) for c in ML.columns], axis=1, sort=True).reindex(index=ML.index, columns=M.index)
    partial = ML.index[-1].to_period("M") == Tts.to_period("M") and Tts < ML.index[-1]
    MLc = ML.iloc[:-1] if partial else ML        # complete months only, for risk measures and ratings
    MR = MLc.pct_change(fill_method=None)
    def asof(anchor, lookback=7):
        sub = Wc[(Wc.index <= anchor) & (Wc.index > anchor - pd.Timedelta(days=lookback))]
        return sub.ffill().iloc[-1] if len(sub) else pd.Series(np.nan, index=Wc.columns)
    first_obs = Wc.apply(lambda s: s.first_valid_index())
    last_obs = Wc.apply(lambda s: s.last_valid_index())
    navT = asof(Tts)
    yrs = {"1M": 1 / 12, "3M": .25, "6M": .5, "1Y": 1, "3Y": 3, "5Y": 5}
    for k, a in anchors.items():
        r = (navT / asof(a)).where(first_obs <= a)
        M[k] = (r ** (1 / yrs[k]) - 1) if yrs[k] > 1 else (r - 1)
    START = pd.Timestamp(fridays[0])
    young = first_obs > START + pd.Timedelta(days=10)
    fnav = Wc.apply(lambda s: s.dropna().iloc[0] if s.notna().any() else np.nan)
    age = (Tts - first_obs).dt.days / 365.25
    sl = navT / fnav
    M["SL"] = np.where(young, np.where(age >= 1, sl ** (1 / age) - 1, sl - 1), np.nan)
    M["launch"] = np.where(young, first_obs.dt.strftime("%Y-%m-%d"), None)
    # a scheme's launch is its earliest plan's first price, so a new plan or option of an old scheme is not "new"
    s_first = first_obs.groupby(M["sid"]).transform("min")
    M["slaunch"] = np.where(s_first > START + pd.Timedelta(days=10), s_first.dt.strftime("%Y-%m-%d"), None)
    years = sorted(yends)
    cy_cols, cy_labels = [], []
    yev = {y: asof(d) for y, d in yends.items()}
    for i, y in enumerate(years[1:], 1):
        col = f"CY{i}"; cy_cols.append(col); cy_labels.append(str(y))
        M[col] = (yev[y] / yev[y - 1] - 1).where(first_obs <= yends[y - 1])
    M["YTD"] = (navT / yev[years[-1]] - 1).where(first_obs <= yends[years[-1]])
    cy_cols.append("YTD"); cy_labels.append(f"{Tts.year} YTD")

    # weekly grid
    Wk = pd.DataFrame({d: asof(d) for d in fridays}).T.reindex(columns=M.index)
    lo = last_obs.reindex(Wk.columns).values
    Wk = Wk.ffill(limit=2).where(Wk.index.values[:, None] <= lo[None, :])
    wr = Wk.pct_change(fill_method=None)
    w3 = wr[wr.index > Tts - pd.Timedelta(days=3 * 365 + 3)]
    nobs = w3.notna().sum()
    M["vol"] = w3.std() * math.sqrt(52)
    downdev = np.sqrt((w3.clip(upper=0) ** 2).sum() / nobs) * math.sqrt(52)
    risk_ret = pd.Series(np.where(nobs >= 150, M["3Y"], ((1 + w3).prod()) ** (52 / nobs.replace(0, np.nan)) - 1), index=M.index)
    M.loc[nobs < 52, "vol"] = np.nan
    M["mdd"] = (Wk / Wk.cummax() - 1).min().where(Wk.notna().sum() >= 26)
    M["nav_T"] = navT
    M["stale"] = M["nav_T"].isna()
    on = M[(M.hsub == "Overnight Fund") & (M.plan == "Direct") & M.is_growth]
    rf3 = float(on["3Y"].median()) if on["3Y"].notna().any() else 0.06
    # risk on the monthly convention (36 months to the last complete month-end), as Morningstar and factsheets do
    import riskhist
    rf_m = (1 + riskhist.RF) ** (1 / 12) - 1     # SBI 46-179 day deposit rate (Value Research's risk-free rate)
    RK = riskhist.risk_measures(MR, len(MR) - 1, rf_m, {})
    for j, k in enumerate(["vol", "sharpe", "sortino"]):
        M[k] = [RK[c][j] if c in RK and RK[c][j] is not None else np.nan for c in M.index]
    M.loc[M["vol"] < 0.005, ["sharpe", "sortino"]] = np.nan

    # peer statistics: one row per fund (the plan with the most assets when a fund has two Growth codes in a plan),
    # and every other Growth code ranked against that peer group; single-plan legacy funds against Regular plans
    M["primary"] = primary_plans(M, history_dir, today)
    M["ref_group"] = ref_groups(M)
    peer = M[M.primary]
    P = ["1M", "3M", "6M", "1Y", "3Y", "5Y", "SL"] + cy_cols + ["vol", "mdd", "sharpe"]
    for p in P:
        for suf in ("_cat_med", "_rank", "_n", "_q"): M[p + suf] = np.nan
    for g, dg in peer.groupby("group"):
        gi = M.index[M.group == g]
        for p in P:
            v = dg[p].dropna()
            if not len(v): continue
            rk = v.rank(ascending=(p == "vol"), method="min"); n = len(v)
            M.loc[gi, p + "_cat_med"] = v.median(); M.loc[gi, p + "_n"] = n
            M.loc[rk.index, p + "_rank"] = rk
            if n >= 4: M.loc[rk.index, p + "_q"] = np.ceil(4 * rk / n)
    # Growth codes outside the peer set (a fund's second code, single-plan legacy funds): ranked against their group
    peer_vals = {g: dg for g, dg in peer.groupby("group")}
    extra = M.index[M.is_growth & ~M.stale & ~M.segregated & ~M.primary]
    for c in extra:
        g = M.at[c, "ref_group"]; dg = peer_vals.get(g)
        if dg is None: continue
        others = dg[dg["sid"] != M.at[c, "sid"]]          # the other funds; the code takes its own fund's place
        for p in P:
            v = dg[p].dropna(); x = M.at[c, p]
            if not len(v): continue
            M.at[c, p + "_cat_med"] = v.median()
            if pd.isna(x): continue
            vo = others[p].dropna()
            better = int((vo < x).sum()) if p == "vol" else int((vo > x).sum())
            n = len(vo) + 1; rk = better + 1
            M.at[c, p + "_rank"] = rk; M.at[c, p + "_n"] = n
            if n >= 4: M.at[c, p + "_q"] = math.ceil(4 * rk / n)
    RR = (Wk / Wk.shift(52) - 1); RR = RR[RR.index >= Wk.index[min(52, len(Wk) - 1)]]
    M["roll_beat"] = np.nan
    cat_path = {}
    for g, dg in peer.groupby("group"):
        cols = list(dg.index)
        med = RR[cols].median(axis=1, skipna=True); med[RR[cols].notna().sum(axis=1) < 3] = np.nan
        mr = wr[cols].median(axis=1, skipna=True); mr[wr[cols].notna().sum(axis=1) < 3] = np.nan
        cat_path[g] = (1 + mr.fillna(0)).cumprod()
        for c in M.index[M.ref_group == g]:
            r = RR[c].dropna()
            if len(r) < 26: continue
            m = med.reindex(r.index); ok = m.notna()
            if ok.sum() >= 26: M.at[c, "roll_beat"] = float((r[ok] >= m[ok]).mean())
    gap = {}
    for sid, d in M[M.is_growth].groupby("sid"):
        dd = d[d.plan == "Direct"]; rr = d[d.plan == "Regular"]
        if len(dd) and len(rr): gap[sid] = dd["3Y"].iloc[0] - rr["3Y"].iloc[0]
    M["gap3Y"] = M["sid"].map(gap)
    M["proxy_code"] = [PROXY_BASE.get(h) if ac == "Equity" and PROXY_BASE.get(h) in M.index else np.nan for h, ac in zip(M.hsub, M.asset_class)]
    for p in ["1M", "3M", "6M", "1Y", "3Y", "5Y"]:
        M[p + "_proxy"] = M.proxy_code.map(lambda c: M.at[int(c), p] if pd.notna(c) else np.nan)
    M["proxy_name"] = M.proxy_code.map(lambda c: M.at[int(c), "plan_name"] if pd.notna(c) else None)
    me = Wk.groupby([Wk.index.year, Wk.index.month]).tail(1).ffill(limit=2)
    cme = pd.DataFrame(cat_path).reindex(me.index)
    # category index (NSE total-return values); on any failure the stored values, else index funds as before
    import indices
    try:
        IX = indices.refresh(history_dir, today)
    except Exception as e:
        print(f"  ! index values not refreshed ({type(e).__name__}: {e}); using stored values")
        IX = {n: indices.load(history_dir, n) for n in set(indices.CAT_INDEX.values())}
        IX = {n: v for n, v in IX.items() if v}
    IXD = {n: pd.Series(v).sort_index() for n, v in IX.items()}
    for n in IXD: IXD[n].index = pd.to_datetime(IXD[n].index)
    IXM = pd.DataFrame({n: s_.resample("ME").last() for n, s_ in IXD.items()}).reindex(ML.index) if IXD else pd.DataFrame(index=ML.index)
    for n, s_ in IXD.items():          # this month so far: the value on the latest NAV date
        v = s_[s_.index <= Tts]
        if len(v) and partial: IXM.loc[ML.index[-1], n] = v.iloc[-1]
    H = year_history(M, ML, MLc, MR, Tts, rf_m)
    H["idx"] = index_years(IXM, H["labels"], Tts)

    # ---- open new fund offers, from AMFI's scheme list
    master, master_day = scheme_master(hist)
    nfo = open_nfos(master, today, set(int(c) for c in M.index), {int(c): h for c, h in M["fund_house"].items()}) if master else None
    if nfo is not None: print(f"Open NFOs: {len(nfo)}")

    # ---- fund size (AMFI quarterly average AUM) and fund managers (AMFI scheme summary documents)
    # neither may ever stop the site from being published: on any error the page simply shows "not available"
    try:
        size = sizes(history_dir, today, M, {k: qsum[k] / qn[k] for k in qsum})
    except Exception as e:
        import traceback; traceback.print_exc(); print(f"  ! fund size skipped: {type(e).__name__}: {e}"); size = None
    try:
        mgr = manager_data(history_dir, today, M)
    except Exception as e:
        import traceback; traceback.print_exc(); print(f"  ! fund managers skipped: {type(e).__name__}: {e}"); mgr = None

    try:
        R = risk_vs_index(M, ML, MR, rf_m, (mgr or {}).get("bench", {}), IXM, IXD, anchors, Tts, partial)
    except Exception as e:
        import traceback; traceback.print_exc(); print(f"  ! risk against benchmarks skipped: {type(e).__name__}: {e}"); R = None

    ctx = dict(M=M, me=me, cme=cme, T=Tts, cy_cols=cy_cols, cy_labels=cy_labels, rf3=rf3, nfo=nfo,
               nfo_day=master_day.isoformat() if master_day else None, size=size, mgr=mgr, H=H, R=R, ML=ML, IXM=IXM)
    write_outputs(ctx, out_dir)
    return ctx

# ---------------------------------------------------------------- 10-year history, ratings, risk against the index
def primary_plans(M, history_dir, today):
    """True for one Growth code per fund and plan group: the code with the most assets in the latest stored quarter
    (AMFI reports assets per code), else the lowest code. Some funds still carry an old second Growth code."""
    base = M.is_growth & ~M.stale & ~M.segregated
    aum = {}
    try:
        import fundsize
        qs = [q for q in fundsize.quarter_ends(today) if os.path.exists(fundsize.path(history_dir, q))]
        if qs: aum = {c: v[0] for c, v in fundsize.load(history_dir, qs[-1:]).items() if v and v[0]}
    except Exception as e:
        print(f"  ! assets per code not read ({type(e).__name__}: {e}); using the lowest code", flush=True)
    prim = pd.Series(False, index=M.index)
    dup = 0
    for _, d in M[base].groupby(["sid", "group"]):
        if len(d) > 1: dup += 1
        prim[max(d.index, key=lambda c: (aum.get(int(c), -1.0), -int(c)))] = True
    # single-plan legacy funds (not ETFs) are compared with Regular plans, so they are not peers in a group of their own
    single = ~M.plan.isin(["Direct", "Regular"]) & (M.asset_class != "ETF")
    prim[single] = False
    print(f"Peers: one row per fund; {dup} funds have a second Growth code; {int((base & single).sum())} single-plan funds ranked against Regular plans", flush=True)
    return prim


def ref_groups(M):
    """The peer group each plan is compared with: its own, or for a single-plan legacy fund the Regular group."""
    ref = M["group"].copy()
    single = ~M.plan.isin(["Direct", "Regular"]) & (M.asset_class != "ETF")
    for c in M.index[single]:
        ref[c] = f"{M.at[c, 'asset_class']} | {M.at[c, 'hsub']} | Regular"
    return ref


def _peer_groups(M):
    peers = M[M.primary] if "primary" in M else M[M.is_growth & ~M.stale & ~M.segregated]
    return {g: list(d.index) for g, d in peers.groupby("group")}


def year_history(M, ML, MLc, MR, Tts, rf_m):
    """Calendar-year returns for the last 9 full years and this year so far, each with its rank in the category,
    and our rating at each year-end (and now). Sets M["rating"]."""
    import riskhist
    groups = _peer_groups(M)
    years = list(range(Tts.year - 9, Tts.year))
    labels = [str(y) for y in years] + [f"{Tts.year} YTD"]
    dec = lambda y: pd.Timestamp(f"{y}-12-31")
    first = ML.apply(lambda s: s.first_valid_index())
    row = lambda t: ML.loc[t] if t in ML.index else pd.Series(np.nan, index=ML.columns)
    cols = []
    for y in years:
        r = row(dec(y)) / row(dec(y - 1)) - 1
        cols.append(r.where(first <= dec(y - 1)))
    cols.append((M["nav_T"] / row(dec(Tts.year - 1)) - 1).where(first <= dec(Tts.year - 1)))
    RET = pd.concat(cols, axis=1); RET.columns = labels
    # NAV at each year-end (last trading day of December), and the latest NAV for this year
    NAV = pd.concat([row(dec(y)).where(first <= dec(y)) for y in years] + [M["nav_T"]], axis=1); NAV.columns = labels
    RANK = pd.DataFrame(np.nan, index=RET.index, columns=labels)
    med, cnt = {}, {}
    for g, codes in groups.items():
        sub = RET.reindex(codes)
        med[g] = [r4(sub[l].median()) if sub[l].notna().any() else None for l in labels]
        cnt[g] = [int(sub[l].notna().sum()) for l in labels]
        RANK.loc[codes] = sub.rank(ascending=False, method="min").values
    if "ref_group" in M:
        for c in M.index[M.is_growth & ~M.stale & ~M.segregated & ~M.primary]:
            codes = groups.get(M.at[c, "ref_group"])
            if not codes: continue
            codes = [x for x in codes if M.at[x, "sid"] != M.at[c, "sid"]]
            sub = RET.reindex(codes)
            for l in labels:
                x = RET.at[c, l]
                if pd.notna(x): RANK.at[c, l] = int((sub[l] > x).sum()) + 1
    # ratings at each year-end with 3 years behind it, and as of the last complete month-end
    STARS = pd.DataFrame(np.nan, index=RET.index, columns=labels)
    rated = []
    pos = {t: i for i, t in enumerate(MR.index)}
    for y, l in zip(years, labels):
        if dec(y) in pos and pos[dec(y)] >= 36:
            got = riskhist.ratings_at(MR, pos[dec(y)], groups, rf_m)
            for c, v in got.items(): STARS.at[c, l] = v
            rated.append(f"{y}: {len(got)}")
    now = riskhist.ratings_at(MR, len(MR) - 1, groups, rf_m)
    for c, v in now.items(): STARS.at[c, labels[-1]] = v
    M["rating"] = pd.Series(now).reindex(M.index)
    print(f"History: {labels[0]} to {labels[-1]}; rated now {len(now)} plans (as of {MR.index[-1]:%d %b %Y}); by year: {', '.join(rated)}", flush=True)
    return dict(labels=labels, RET=RET, RANK=RANK, STARS=STARS, NAV=NAV, med=med, n=cnt, asof=f"{MR.index[-1]:%Y-%m-%d}")


def index_years(IXM, labels, Tts):
    """{index: [calendar-year returns aligned with the history labels]}."""
    out = {}
    for n in IXM.columns:
        s_ = IXM[n]
        v = []
        for l in labels:
            y = int(l[:4]); a = pd.Timestamp(f"{y - 1}-12-31"); b = pd.Timestamp(f"{y}-12-31") if "YTD" not in l else IXM.index[-1]
            x0, x1 = s_.get(a), s_.get(b)
            v.append(r4(x1 / x0 - 1) if pd.notna(x0) and pd.notna(x1) else None)
        out[n] = v
    return out


def risk_vs_index(M, ML, MR, rf_m, bench_by_sid, IXM=None, IXD=None, anchors=None, Tts=None, partial=False):
    """Each fund's index. Equity categories: the category's total-return index (as Value Research does), when its
    values are available. Otherwise an index fund or ETF tracking the fund's own benchmark (longest history), else
    the category's index fund. Updates the Index figures and returns the risk measures against it."""
    import riskhist, indices
    cand = M[M.asset_class.isin(["Index Fund", "ETF"]) & M.is_growth & ~M.stale & ~M.segregated]
    first = ML.apply(lambda s: s.first_valid_index())
    best = {}
    for c, r in cand.iterrows():
        k = riskhist.tracked_key(r.scheme)
        f = first.get(c)
        if not k or pd.isna(f): continue
        rank = (f, 0 if r.plan == "Direct" else 1, c)
        if k not in best or rank < best[k][0]: best[k] = (rank, c)
    # an index fund counts only with the 3 years of prices the risk measures need; else the category's index fund
    idx = {k: v[1] for k, v in best.items() if v[0][0] <= ML.index[max(0, len(ML) - 38)]}
    own, used = {}, 0
    for c, sid in M["sid"].items():
        p = idx.get(riskhist.bench_key(bench_by_sid.get(sid, "")))
        if p is not None: own[c] = p
    proxy = {}
    for c in M.index:
        p = own.get(c)
        if p is None and pd.notna(M.at[c, "proxy_code"]): p = int(M.at[c, "proxy_code"])
        if p is not None: proxy[c] = p
    # the category index, where its values cover the 3 years the risk measures need
    IXc = IXM.iloc[:-1] if (IXM is not None and partial) else IXM
    have = [n for n in (IXc.columns if IXc is not None else []) if IXc[n].iloc[-37:].notna().all()]
    cat_idx = {}
    for c in M.index:
        n = indices.CAT_INDEX.get(M.at[c, "hsub"]) if M.at[c, "asset_class"] == "Equity" else None
        if n in have: cat_idx[c] = n; proxy[c] = "IDX:" + n
    M["proxy_code"] = pd.Series({c: p for c, p in proxy.items() if not isinstance(p, str)}).reindex(M.index)
    M["index_name"] = pd.Series(cat_idx).reindex(M.index)
    yrs = {"1M": 1 / 12, "3M": .25, "6M": .5, "1Y": 1, "3Y": 3, "5Y": 5}
    def idx_ret(n, p):
        s_ = IXD[n]; now = s_[s_.index <= Tts]
        then = s_[(s_.index <= anchors[p]) & (s_.index > anchors[p] - pd.Timedelta(days=7))]
        if not len(now) or not len(then): return np.nan
        r = now.iloc[-1] / then.iloc[-1]
        return r ** (1 / yrs[p]) - 1 if yrs[p] > 1 else r - 1
    iret = {(n, p): idx_ret(n, p) for n in have for p in yrs}
    for p in ["1M", "3M", "6M", "1Y", "3Y", "5Y"]:
        M[p + "_proxy"] = [iret[(cat_idx[c], p)] if c in cat_idx else (M.at[int(proxy[c]), p] if c in proxy and int(proxy[c]) in M.index else np.nan) for c in M.index]
    M["proxy_name"] = [indices.SHOW.get(cat_idx[c], cat_idx[c]) if c in cat_idx else (M.at[int(proxy[c]), "plan_name"] if c in proxy and int(proxy[c]) in M.index else None) for c in M.index]
    MRx = MR
    if have:
        IXR = IXc[have].pct_change(fill_method=None); IXR.columns = ["IDX:" + n for n in have]
        MRx = MR.join(IXR)
    RK = riskhist.risk_measures(MRx, len(MRx) - 1, rf_m, proxy)
    cat = {}
    for g, codes in _peer_groups(M).items():
        vals = [RK[c] for c in codes if c in RK]
        cat[g] = [r4(np.median([v[j] for v in vals if v[j] is not None])) if any(v[j] is not None for v in vals) else None for j in range(6)]
    n_own = sum(1 for c in M[M.is_growth].index if c in own)
    print(f"Risk: {len(RK)} plans; category index for {len(cat_idx)} plans ({', '.join(have) or 'none available'}); "
          f"own-benchmark index fund for {n_own} growth plans", flush=True)
    bench = {_sid_int(sid): b for sid, b in bench_by_sid.items()}
    idx_risk = {n: RK.get("IDX:" + n) for n in have}
    return dict(risk=RK, cat=cat, bench=bench, own=set(own), asof=f"{MR.index[-1]:%Y-%m-%d}", idx_risk=idx_risk, have=have)


# ---------------------------------------------------------------- fund size and managers
def _sid_int(sid): return int(str(sid)[1:])

def sizes(history_dir, today, M, qnav):
    """Per scheme: size in ₹ crore for each stored quarter, and the 5-year change split into
    returns and new money (about: average assets times the change in quarter-average NAV)."""
    import fundsize
    try:
        fundsize.refresh(history_dir, today)
    except Exception as e:
        print(f"  ! fund size fetch failed ({type(e).__name__}: {e}); using stored quarters")
    qs = [q for q in fundsize.quarter_ends(today) if os.path.exists(fundsize.path(history_dir, q))]
    if not qs: return None
    raw = fundsize.load(history_dir, qs)
    # corpus by year for the history table: each year's October-December quarter; this year: the latest quarter
    yq = [f"{y}-12" for y in range(today.year - 10, today.year)] + [qs[-1]]
    yq = [q for q in yq if os.path.exists(fundsize.path(history_dir, q))]
    rawy = fundsize.load(history_dir, yq)
    by_year = {}
    for code, sid in M["sid"].items():
        v = rawy.get(int(code))
        if not v: continue
        acc = by_year.setdefault(_sid_int(sid), [None] * len(yq))
        for i, x in enumerate(v):
            if x is not None: acc[i] = (acc[i] or 0) + x / 100.0
    by_year = {k: [None if x is None or x <= 0 else (round(x) if x >= 100 else round(x, 1)) for x in v] for k, v in by_year.items()}
    by_sid = {}
    for code, sid in M["sid"].items():
        v = raw.get(int(code))
        if not v: continue
        acc = by_sid.setdefault(sid, [None] * len(qs))
        for i, x in enumerate(v):
            if x is not None: acc[i] = (acc[i] or 0) + x / 100.0    # lakh -> crore
    # reference plan for the NAV change: Direct growth, else Regular growth
    ref = {}
    g = M[M.is_growth & ~M.segregated]
    for sid, d in g.groupby("sid"):
        d = d.sort_values("plan")                 # "Direct" sorts before "Regular"
        ref[sid] = int(d.index[0])
    # plans AMFI doesn't label: the one with the highest NAV is normally the growth option
    for sid, d in M[~M.segregated & M.nav_T.notna()].groupby("sid"):
        if sid not in ref: ref[sid] = int(d["nav_T"].idxmax())
    out, split = {}, {}
    for sid, v in by_sid.items():
        out[_sid_int(sid)] = [None if x is None or x <= 0 else (round(x) if x >= 100 else round(x, 1)) for x in v]
        c = ref.get(sid)
        first = next((i for i, x in enumerate(v) if x), None)
        if c is None or first is None or first == len(v) - 1 or not v[-1]: continue
        mkt = flow = 0.0; ok = True
        for i in range(first + 1, len(v)):
            a, b = v[i - 1], v[i]
            n0, n1 = qnav.get((c, qs[i - 1])), qnav.get((c, qs[i]))
            if a is None or b is None or not n0 or not n1: ok = False; break
            m = a * (n1 / n0 - 1); mkt += m; flow += b - a - m
        if ok: split[_sid_int(sid)] = [round(mkt), round(flow), first]
    print(f"Fund size: {len(out)} schemes over {len(qs)} quarters ({qs[0]} to {qs[-1]}); split for {len(split)}")
    return dict(q=qs, sz=out, split=split, yq=yq, y=by_year)


def manager_data(history_dir, today, M):
    """Per scheme: managers (lead first) as [name, role, since], and changes seen since tracking began."""
    import managers
    try:
        cur, changes = managers.refresh(history_dir, today)
    except Exception as e:
        print(f"  ! fund manager refresh failed ({type(e).__name__}: {e}); using stored data")
        p = os.path.join(history_dir, "managers", "current.json")
        if not os.path.exists(p): return None
        cur = json.load(open(p))
        cp = os.path.join(history_dir, "managers", "changes.json")
        changes = json.load(open(cp)) if os.path.exists(cp) else []
    by_isin = {}
    for code, r in M.iterrows():
        for k in ("isin", "isin2"):
            x = str(r.get(k) or "").strip().upper()
            if x: by_isin[x] = code
    codes = set(int(c) for c in M.index)
    sid_of = M["sid"].to_dict()
    name_of = M.groupby("sid")["scheme"].first().to_dict()
    compact = lambda n: "".join(managers._toks(n))
    import difflib
    close = lambda a, b: bool(a) and bool(b) and (a == b or difflib.SequenceMatcher(None, a, b).ratio() >= 0.85)
    by_name, by_house = {}, {}
    for sid, nm in name_of.items():
        by_name.setdefault(compact(nm), sid); by_house.setdefault((nm.split() or [""])[0].lower(), []).append(sid)
    ac_of = M.groupby("sid")["asset_class"].first().to_dict()
    best = {}        # sid -> (named like the scheme, matched plans, doc)
    skipped = []     # documents whose identifiers point at a differently named scheme
    for k, doc in cur.get("schemes", {}).items():
        if not doc.get("fms"): continue
        hit = {int(c) for c in doc.get("codes", []) if int(c) in codes} | {by_isin[i] for i in doc.get("isins", []) if i in by_isin}
        sids = collections.Counter(sid_of[c] for c in hit)
        dn = compact(doc.get("name"))
        if sids:
            sid, n = sids.most_common(1)[0]
            ok = close(dn, compact(name_of[sid])) or managers.same_scheme(doc.get("name"), name_of[sid])
            # the identifiers point at one scheme while the name is another scheme's: the filing contradicts itself,
            # and we can't tell which half is wrong, so the document is not used
            house = ((doc.get("name") or "").split() or [""])[0].lower()
            if not ok and any(o != sid and close(dn, compact(name_of[o])) for o in by_house.get(house, ())):
                skipped.append((doc.get("name"), name_of[sid])); continue
        elif dn in by_name:
            sid, n, ok = by_name[dn], 1, True      # no usable identifiers: match by name
        else:
            continue
        # several documents for one scheme (a merged scheme's old document, say): the one named like it wins, then the most plans
        if (ok, n) > best.get(sid, (False, 0, None))[:2]: best[sid] = (ok, n, doc)
    out, docsid, bench = {}, {}, {}
    for sid, (ok, n, doc) in best.items():
        if doc.get("bench"): bench[sid] = doc["bench"]
        fms = managers.lead_order(managers.tidy(doc["fms"]), ac_of.get(sid, ""))
        out[_sid_int(sid)] = [[f["n"], f["r"], f["s"]] for f in fms[:8]]
        docsid[int(doc["id"])] = _sid_int(sid)
    chg = {}
    for c in changes:
        s = docsid.get(int(c["id"]))
        if s: chg.setdefault(s, []).append([c["seen"], c["before"], c["after"]])
    print(f"Fund managers: {len(out)} schemes matched (data from {cur.get('fetched')}); {len(chg)} with a recorded change; "
          f"{len(skipped)} documents skipped (identifiers of another scheme)")
    for a, b in skipped[:40]: print(f"    skipped: {a} -> {b}")
    # v4.6: running team and lead history, and the changes seen since tracking began (mgrtrack.py)
    team, leads, events = {}, {}, []
    try:
        import mgrtrack
        team, leads, events = mgrtrack.update(history_dir, out, cur.get("fetched") or today.isoformat())
    except Exception as e:
        import traceback; traceback.print_exc(); print(f"  ! manager history not updated ({type(e).__name__}: {e})")
    ev = {}
    for e in events: ev.setdefault(int(e[1]), []).append([e[0], e[2], e[3], e[4], e[5]])
    pl = past_leads(history_dir, M, out, leads)
    return dict(fetched=cur.get("fetched"), mg=out, chg=chg, bench=bench, pl=pl, ev=ev, _team=team, _leads=leads)


def past_leads(history_dir, M, today, tracked=None):
    """Lead managers over time per scheme: the factsheet backfill (history/managers/past.json, read once from fund houses'
    year-end factsheets) joined to today's lead from AMFI's documents. Newest first: [name, start, end, seen_first, seen_last]."""
    p = os.path.join(history_dir, "managers", "past.json")
    if not os.path.exists(p): return {}
    try:
        import pastmgr
        past = json.load(open(p))["schemes"]
    except Exception as e:
        print(f"  ! earlier managers not read ({type(e).__name__}: {e})"); return {}
    sid_of = {int(c): _sid_int(s) for c, s in M["sid"].items()}
    out = {}
    for code, v in past.items():
        s = sid_of.get(int(code))
        if s is None or not v.get("leads"): continue
        ch = [dict(x) for x in v["leads"]]
        now = (today.get(s) or [None])[0]
        if now:
            same = pastmgr.same_person(pastmgr.norm(now[0]), pastmgr.norm(ch[0]["n"]))
            if same:
                ch[0]["n"] = now[0]; ch[0]["start"] = now[2] or ch[0]["start"]
            else:                                   # the lead changed after the backfill: today's lead goes first
                ch[0]["end"] = ch[0].get("end") or now[2]; ch[0]["open"] = False
                ch.insert(0, dict(n=now[0], start=now[2], end=None, seen=None, open=True))
        out[s] = [[x["n"], x.get("start"), x.get("end"), *(x.get("seen") or [None, None])] for x in ch]
    # v4.6: leads seen changing since tracking began (leads.json) go before the backfill, so a second or third change is kept
    for k, T in (tracked or {}).items():
        if len(T) < 2: continue
        s = int(k)
        mine = [[t[0], t[1], t[2], (t[3] or "")[:7] or None, (t[4] or "")[:7] or None] for t in T]
        back = [x for x in out.get(s, []) if not any(pastmgr.same_person(pastmgr.norm(x[0]), pastmgr.norm(t[0])) for t in T)]
        oldest = T[-1]
        older = [x for x in out.get(s, []) if pastmgr.same_person(pastmgr.norm(x[0]), pastmgr.norm(oldest[0]))]
        if older: mine[-1][1] = mine[-1][1] or older[0][1]
        out[s] = mine + back
    print(f"Earlier lead managers: {len(out)} schemes have a lead-manager history, {sum(len(v) > 1 for v in out.values())} with an earlier lead")
    return out


def lead_on(ch, day):
    """Who was lead on ISO date `day` (ch newest first), or None when the factsheets don't say."""
    for i, (n, start, end, f, l) in enumerate(ch):
        lo = start or (f + "-01" if f else None)
        if not lo or day < lo: continue
        if i == 0 or (end and day < end) or (not end and l and day <= l + "-31"): return n
    return None

# ---------------------------------------------------------------- outputs
def r4(x):
    try:
        x = float(x)
    except (TypeError, ValueError): return None
    return None if math.isnan(x) or math.isinf(x) else round(x, 4)
def ii(x):
    try: return None if pd.isna(x) else int(x)
    except (TypeError, ValueError): return None

STRUCT = {"Open Ended": 0, "Interval Fund": 1, "Close Ended": 2}
ISIN_RX = re.compile(r"^IN[A-Z0-9]{10}$")
def isin_ok(x):
    x = str(x or "").strip().upper()
    return x if ISIN_RX.match(x) else None

def app_data(ctx):
    M, me, cme, T = ctx["M"], ctx["me"], ctx["cme"], ctx["T"]
    M = M.copy(); M["code"] = M.index
    M = M.sort_values(["fund_house", "scheme", "plan", "option"])
    dicts = {k: sorted(M[k].dropna().unique().tolist()) for k in ["fund_house", "hsub", "group", "plan", "option"]}
    idx = {k: {v: i for i, v in enumerate(vs)} for k, vs in dicts.items()}
    P = ["1M", "3M", "6M", "1Y", "3Y", "5Y"]
    H, R = ctx.get("H"), ctx.get("R")
    peer_set = set(M.index[M.is_growth & ~M.stale & ~M.segregated])
    def risk_of(c):
        v = R["risk"].get(c) if R else None
        return None if v is None else [r4(v[0]), *(None if x is None else round(float(x), 2) for x in v[1:3]),
                                       None if v[3] is None else round(v[3], 2), None if v[4] is None else round(v[4], 2), r4(v[5])]
    def hist_of(c):
        if not H or c not in peer_set: return None
        return [[r4(x) for x in H["RET"].loc[c].values], [ii(x) for x in H["RANK"].loc[c].values], [ii(x) for x in H["STARS"].loc[c].values],
                [None if pd.isna(x) else round(float(x), 4) for x in H["NAV"].loc[c].values]]
    rows = []
    for _, r in M.iterrows():
        rows.append([int(r.code), idx["fund_house"][r.fund_house], r.scheme, r.plan_name, idx["plan"][r.plan], idx["option"][r.option],
                     idx["hsub"][r.hsub], idx["group"][r.group], r4(r.nav_T), 1 if (r.is_growth and not r.stale and not r.segregated) else 0,
                     ii(r.proxy_code),
                     [r4(r[p]) for p in P], [r4(r[p + "_cat_med"]) for p in P], [r4(r[p + "_proxy"]) for p in P],
                     [ii(r[p + "_rank"]) for p in P], [ii(r[p + "_n"]) for p in P], [ii(r[p + "_q"]) for p in P],
                     [r4(r[c]) for c in ctx["cy_cols"]], [r4(r[c + "_cat_med"]) for c in ctx["cy_cols"]],
                     r4(r.vol), r4(r.mdd), (None if pd.isna(r.sharpe) else round(float(r.sharpe), 2)), r4(r.roll_beat), r4(r.gap3Y),
                     isin_ok(r["isin"]), isin_ok(r.get("isin2")),
                     int(r.sid[1:]), r.slaunch if isinstance(r.slaunch, str) else None,
                     r4(r.SL) if isinstance(r.slaunch, str) else None, STRUCT.get(r.structure, 0),
                     ii(r.get("rating")), risk_of(r.code), hist_of(r.code),
                     r.get("index_name") if isinstance(r.get("index_name"), str) else None,
                     1 if bool(r.get("primary", False)) else 0])
    def path(s, keep_from=0):
        s = s.values.astype(float); ok = ~np.isnan(s)
        ok[:keep_from] = False
        if not ok.any(): return None
        i0 = int(np.argmax(ok)); b = s[i0]
        return [i0] + [None if np.isnan(v) else int(round(v / b * 10000)) for v in s[i0:]]
    # month-end prices over 10 years (the last point is the latest NAV). Growth plans and index funds keep
    # all 10 years for the History chart; other plans keep the last 5, as before, to keep the data small.
    ML = ctx.get("ML")
    if ML is None: ML = me
    ML = ML.iloc[-121:]                       # the page shows 10 years; the extra years only feed the ratings
    MLd = ML.ffill(limit=2).where(ML.index.values[:, None] <= ML.apply(lambda c: c.last_valid_index()).values[None, :])
    mdates = list(MLd.index[:-1]) + [T]
    full = set(int(c) for c in M.index[M.is_growth & ~M.stale]) | set(int(c) for c in M.proxy_code.dropna())
    five = max(0, len(MLd) - 61)
    series = {int(c): path(MLd[c], 0 if int(c) in full else five) for c in M.code if c in MLd.columns}
    peers = M[M.is_growth & ~M.stale & ~M.segregated]
    MRd = MLd.pct_change(fill_method=None)
    cml = {}
    for g, d in peers.groupby("group"):
        cols = [c for c in d.index if c in MRd.columns]
        med = MRd[cols].median(axis=1, skipna=True); med[MRd[cols].notna().sum(axis=1) < 3] = np.nan
        st = med.first_valid_index()
        if st is None: continue
        cp = (1 + med.fillna(0)).cumprod()        # 1.0 up to the month before the first median return
        i = list(MLd.index).index(st); b = max(0, i - 1)
        cp.iloc[:b] = np.nan
        cml[g] = cp
    cat = [path(cml[g]) if g in cml else None for g in dicts["group"]]
    H, R = ctx.get("H"), ctx.get("R")
    hist = None
    if H:
        hist = dict(labels=H["labels"], asof=H["asof"],
                    med=[H["med"].get(g) for g in dicts["group"]], n=[H["n"].get(g) for g in dicts["group"]])
    risk = None
    if R:
        risk = dict(asof=R["asof"], cat=[R["cat"].get(g) for g in dicts["group"]], bench=R["bench"])
    idx = None
    IXM = ctx.get("IXM")
    if R and R.get("have") and IXM is not None:
        import indices
        IX10 = IXM.reindex(ML.index)
        idx = {n: dict(label=indices.SHOW.get(n, n), path=path(IX10[n]), ret=(H or {}).get("idx", {}).get(n),
                       risk=[r4(v[0]), *(None if x is None else round(float(x), 2) for x in v[1:3])] if (v := R["idx_risk"].get(n)) else None)
               for n in R["have"]}
    mg = ctx.get("mgr")
    if mg: mg = {k: v for k, v in mg.items() if not k.startswith("_")}     # _team, _leads: for the Excel only
    if mg and mg.get("pl") and hist:
        days = [f"{l[:4]}-12-31" for l in hist["labels"][:-1]] + [f"{T:%Y-%m-%d}"]
        mg = dict(mg)
        mg["pl"] = {s: dict(y=[lead_on(ch, d) for d in days],
                            e=[[n, start or (f and f + "-01"), end or (l and l + "-28"), 0 if start else 1, 0 if end else 1]
                               for n, start, end, f, l in ch[1:]])
                    for s, ch in mg["pl"].items()}
    return dict(asof=f"{T:%Y-%m-%d}", generated=dt.datetime.now(dt.timezone.utc).replace(tzinfo=None).strftime("%Y-%m-%dT%H:%M:%SZ"),
                months=[f"{d:%Y-%m-%d}" for d in mdates], cy=ctx["cy_labels"], hist=hist, risk=risk, idx=idx,
                dict={"house": dicts["fund_house"], "cat": dicts["hsub"], "group": dicts["group"], "plan": dicts["plan"], "option": dicts["option"]},
                rows=rows, series=series, catpath=cat, nfo=ctx.get("nfo"), nfo_day=ctx.get("nfo_day"),
                size=ctx.get("size"), mgr=mg)

EXCEL_NAME = "India-MF-Analyzer-Simple.xlsx"

def app_version():
    """The page's version and release date, from pipeline/VERSION (two lines)."""
    try:
        v, d = (open(os.path.join(HERE, "VERSION")).read().split() + ["", ""])[:2]
        return dict(v=v, date=d)
    except OSError:
        return dict(v="dev", date="")

def render_page(tpl, lib, js):
    """The single page: Fund Analyzer, Explore funds and Portfolio Check, with every library and the data inside."""
    html = (tpl.replace("/*__D3__*/", lib("d3.v7.min.js"))
               .replace("/*__PDFJS__*/", lib(os.path.join("vendor", "pdf.v3.11.174.min.js")))
               .replace("/*__JSZIP__*/", lib(os.path.join("vendor", "jszip.v3.10.1.min.js")))
               .replace("/*__JSPDF__*/", lib(os.path.join("vendor", "jspdf.v2.5.2.umd.min.js")))
               .replace("/*__JSPDFAT__*/", lib(os.path.join("vendor", "jspdf.autotable.v3.8.4.min.js")))
               .replace("/*__PDFFONTS__*/", lib(os.path.join("vendor", "pdf-fonts.dejavu-condensed.js")))
               .replace("/*__REPORT__*/", lib("report.js"))
               .replace("/*__TESSERACT__*/", lib(os.path.join("vendor", "ocr", "tesseract.v5.1.1.min.js")))
               .replace("/*__CHECK__*/", lib("check.js"))
               .replace("/*__EXPLORE__*/", lib("explore.js")))
    def as_js_string(path):
        return json.dumps(open(os.path.join(HERE, path), encoding="utf-8").read()).replace("</", "<\\/").replace("<!--", "<\\!--")
    worker = as_js_string(os.path.join("vendor", "pdf.worker.v3.11.174.min.js"))
    ocrw_src = open(os.path.join(HERE, "vendor", "ocr", "tesseract-worker.v5.1.1.min.js"), encoding="utf-8").read()
    BUG = 'return"string"==typeof t?t:t.data}))'   # tesseract.js 5.1.1 initialises with a language object's data instead of its code
    assert ocrw_src.count(BUG) == 1, "tesseract worker changed: recheck the language-code patch"
    ocrw = json.dumps(ocrw_src.replace(BUG, 'return"string"==typeof t?t:t.code}))')).replace("</", "<\\/").replace("<!--", "<\\!--")
    import base64   # one small Excel template serves both Explore funds and Portfolio Check
    sys.path.insert(0, HERE)
    from excel_explore import build_template as explore_template
    exl = json.dumps(base64.b64encode(explore_template()).decode("ascii"))
    return (html.replace("/*__PDFWORKER__*/null", worker).replace("/*__OCRWORKER__*/null", ocrw)
                .replace("/*__EXXLSX__*/null", exl)
                .replace("/*__VERSION__*/null", json.dumps(app_version())).replace("/*__DATA__*/null", js))


def write_outputs(ctx, out_dir):
    os.makedirs(os.path.join(out_dir, "data"), exist_ok=True)
    data = app_data(ctx)
    # v4.5: verdict and fund factors, worked out once here from the page's own data (see signals.py)
    sys.path.insert(0, HERE)
    try:
        import signals
        t0 = time.time()
        data["sig"], ctx["SIG_EXTRA"] = signals.compute(data, full=True)
        ctx["SIG"], ctx["DATA"] = data["sig"], data
        print(f"Signals: {len(data['sig']['rows'])} plans, {len(data['sig']['steady'])} steady lists ({time.time() - t0:.0f}s)", flush=True)
    except Exception as e:
        import traceback; traceback.print_exc(); print(f"  ! signals skipped: {type(e).__name__}: {e}")
    js = json.dumps(data, separators=(",", ":"))
    with open(os.path.join(out_dir, "data", "latest.json"), "w") as f: f.write(js)
    sys.path.insert(0, HERE)
    from excel_simple import build_excel
    xlsx = os.path.join(out_dir, EXCEL_NAME)
    build_excel(ctx, xlsx)
    manifest = dict(asof=data["asof"], generated=data["generated"], plans=len(data["rows"]), version=app_version()["v"],
                    data="data/latest.json", excel=EXCEL_NAME, html="Mutual-Fund-Analyzer.html")
    with open(os.path.join(out_dir, "data", "manifest.json"), "w") as f: json.dump(manifest, f, indent=1)
    tpl = open(os.path.join(HERE, "app_template.html"), encoding="utf-8").read()
    def lib(name):
        txt = open(os.path.join(HERE, name), encoding="utf-8").read()
        return txt.replace("</script", "<\\/script").replace("<!--", "<\\!--")
    html = render_page(tpl, lib, js)
    # Portfolio Check fetches the text-recognition engine from ocr/ (only for picture-only statements)
    # and matches holdings by the ISINs in the data. Older shared copies with the My Portfolio tab use them too.
    os.makedirs(os.path.join(out_dir, "ocr"), exist_ok=True)   # text-recognition files, fetched only for picture-only statements
    for name, dest in (("tesseract-core-simd-lstm.wasm.js", "tesseract-core-simd-lstm.wasm.js"), ("eng.traineddata.gz", "eng-traineddata-gz.wasm")):
        shutil.copyfile(os.path.join(HERE, "vendor", "ocr", name), os.path.join(out_dir, "ocr", dest))
    for name in ("index.html", "Mutual-Fund-Analyzer.html"):
        with open(os.path.join(out_dir, name), "w", encoding="utf-8") as f: f.write(html)
    print(f"Wrote site for {data['asof']}: {len(data['rows'])} plans")

if __name__ == "__main__":
    ap = argparse.ArgumentParser()
    ap.add_argument("--history", default="history"); ap.add_argument("--out", default="site")
    ap.add_argument("--today", help="YYYY-MM-DD (testing)")
    a = ap.parse_args()
    build(a.history, a.out, dt.date.fromisoformat(a.today) if a.today else None)
