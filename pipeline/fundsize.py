"""Fund size: AMFI's quarterly average assets under management (AAUM), scheme-wise.

AMFI publishes, each quarter, the average AUM of every plan (₹ lakh), keyed by AMFI code.
API used by amfiindia.com/aum-data/average-aum (period ids are positional, so quarters are
found by their labels, never by id).

Stored in history/aaum/<YYYY-MM>.csv.gz (quarter-end month): code,aaum_lakh
"""
import csv, datetime as dt, gzip, io, json, os, re

BASE = "https://www.amfiindia.com"
API = "/api/average-aum-schemewise"
UA = ("Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 "
      "(KHTML, like Gecko) Chrome/124.0.0.0 Safari/537.36")
QUARTERS = 21          # 5 years of changes need 21 quarter ends
MONTHS = {m: i for i, m in enumerate(["january", "february", "march", "april", "may", "june", "july",
                                       "august", "september", "october", "november", "december"], 1)}


def qkey(label):
    """'July - September 2026' -> '2026-09'."""
    m = re.search(r"-\s*([A-Za-z]+)\s+(\d{4})", label or "")
    if not m or m.group(1).lower() not in MONTHS:
        return None
    return f"{m.group(2)}-{MONTHS[m.group(1).lower()]:02d}"


def quarter_ends(today, n=QUARTERS):
    """The last n quarter ends whose data AMFI could have published (about 10 days after the quarter)."""
    y, m = today.year, (today.month - 1) // 3 * 3     # last finished quarter's end month
    if m == 0: y, m = y - 1, 12
    end = dt.date(y, m, 1)
    if (today - dt.date(y, m, 28)).days < 10:          # too soon after the quarter: step back one
        m -= 3
        if m <= 0: y, m = y - 1, m + 12
    out = []
    for _ in range(n):
        out.append(f"{y}-{m:02d}")
        m -= 3
        if m <= 0: y, m = y - 1, m + 12
    return sorted(out)


def wanted(today):
    """The last 21 quarters, plus each October-December quarter of the last 10 years (corpus by year)."""
    q = quarter_ends(today)
    years = [f"{y}-12" for y in range(today.year - 10, today.year)]
    return sorted(set(q) | set(years))


def path(history_dir, q):
    return os.path.join(history_dir, "aaum", f"{q}.csv.gz")


def _client():
    import httpx
    return httpx.Client(base_url=BASE, timeout=120, follow_redirects=True,
                        headers={"User-Agent": UA, "Accept": "application/json, text/plain, */*",
                                 "Referer": BASE + "/aum-data/average-aum"})


def _json(c, params):
    """GET the API with retries: AMFI sometimes drops a connection."""
    import time
    for attempt in range(4):
        try:
            r = c.get(API, params=params)
            r.raise_for_status()
            return r.json()
        except Exception as e:
            if attempt == 3: raise
            time.sleep(5 * (attempt + 1))


def _data(j):
    return j.get("data", j) if isinstance(j, dict) else j


def refresh(history_dir, today=None):
    """Fetch any of the last 21 quarters not yet stored. Returns the quarters now stored."""
    today = today or dt.date.today()
    want = wanted(today)
    missing = [q for q in want if not os.path.exists(path(history_dir, q))]
    if missing:
        os.makedirs(os.path.join(history_dir, "aaum"), exist_ok=True)
        print(f"Fund size: fetching {len(missing)} quarter(s) from AMFI", flush=True)
        with _client() as c:
            fys = _data(_json(c, {"strType": "Categorywise"}))
            labels = {}
            for fy in fys:
                fid = fy["id"]
                try:
                    per = _data(_json(c, {"strType": "Categorywise", "fyId": fid}))
                except Exception as e:
                    print(f"  periods of year {fid} failed: {type(e).__name__}"); continue
                per = per.get("periods", []) if isinstance(per, dict) else per
                for p in per:
                    k = qkey(p.get("period"))
                    if k: labels.setdefault(k, (fid, p["id"]))
                if all(q in labels for q in missing) or min(labels, default="9") < min(missing):
                    break
            for q in missing:
                if q not in labels:
                    print(f"  {q}: not published yet"); continue
                fid, pid = labels[q]
                try:
                    j = _json(c, {"strType": "Categorywise", "fyId": fid, "periodId": pid, "MF_ID": "0"})
                except Exception as e:
                    print(f"  {q}: failed ({type(e).__name__}), will retry next run"); continue
                got = qkey(j.get("selectedPeriod", "")) if isinstance(j, dict) else None
                if got and got != q:
                    print(f"  {q}: AMFI returned {got}, skipped"); continue
                rows = {}
                for cat in _data(j):
                    for s in cat.get("schemes", []):
                        a = s.get("AverageAumForTheMonth") or {}
                        v = sum(float(x or 0) for x in a.values())
                        code = int(s["AMFI_Code"])
                        rows[code] = rows.get(code, 0) + v
                if len(rows) < 1000:
                    print(f"  {q}: only {len(rows)} plans, skipped"); continue
                buf = io.StringIO(); w = csv.writer(buf, lineterminator="\n"); w.writerow(["code", "aaum_lakh"])
                for code in sorted(rows): w.writerow([code, round(rows[code], 2)])
                with open(path(history_dir, q), "wb") as raw, gzip.GzipFile(fileobj=raw, mode="wb", mtime=0) as gz:
                    gz.write(buf.getvalue().encode())
                print(f"  {q}: {len(rows)} plans", flush=True)
    return [q for q in want if os.path.exists(path(history_dir, q))]


def load(history_dir, quarters):
    """{code: [lakh per quarter or None]} for the given quarters."""
    out = {}
    for i, q in enumerate(quarters):
        with gzip.open(path(history_dir, q), "rt") as f:
            for r in csv.DictReader(f):
                out.setdefault(int(r["code"]), [None] * len(quarters))[i] = float(r["aaum_lakh"])
    return out


def quarter_of(d):
    """Quarter-end key for a date: 2026-08-14 -> '2026-09'."""
    m = (d.month - 1) // 3 * 3 + 3
    return f"{d.year}-{m:02d}"
