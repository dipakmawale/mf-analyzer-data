"""Total-return index values (NSE, niftyindices.com) for the category index of each equity category.

Value Research compares each category with one index (BSE 500 TRI for flexi cap and ELSS, BSE 150 MidCap
for mid caps, ...). BSE's total-return history is not freely downloadable, so the NSE twin of each index is
used (they move almost together). Stored in history/indices/<name>.csv (date, total-return value), and
updated each night from the last stored date. If NSE can't be reached, the page falls back to index funds.
"""
import csv, datetime as dt, json, os, re, time

URL = "https://www.niftyindices.com/BackPage/getTotalReturnIndexString"      # the page's own data address (2026 site)
HEADERS = {"User-Agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0.0.0 Safari/537.36",
           "Accept": "application/json, text/javascript, */*; q=0.01", "Content-Type": "application/json; charset=UTF-8",
           "X-Requested-With": "XMLHttpRequest", "Origin": "https://www.niftyindices.com",
           "Referer": "https://www.niftyindices.com/reports/historical-data"}
# category -> NSE index standing in for the BSE index Value Research uses
CAT_INDEX = {
    "Large Cap Fund": "NIFTY 100", "Large & Mid Cap Fund": "NIFTY LARGEMIDCAP 250", "Mid Cap Fund": "NIFTY MIDCAP 150",
    "Small Cap Fund": "NIFTY SMALLCAP 250", "Multi Cap Fund": "NIFTY500 MULTICAP 50:25:25",
    "Flexi Cap Fund": "NIFTY 500", "Focused Fund": "NIFTY 500", "Value Fund": "NIFTY 500", "Contra Fund": "NIFTY 500",
    "Dividend Yield Fund": "NIFTY 500", "ELSS - Tax Saver Fund": "NIFTY 500", "ELSS - Tax Saver Fund (close-ended)": "NIFTY 500",
}
SHOW = {"NIFTY 100": "Nifty 100 TRI", "NIFTY LARGEMIDCAP 250": "Nifty LargeMidcap 250 TRI", "NIFTY MIDCAP 150": "Nifty Midcap 150 TRI",
        "NIFTY SMALLCAP 250": "Nifty Smallcap 250 TRI", "NIFTY500 MULTICAP 50:25:25": "Nifty500 Multicap 50:25:25 TRI", "NIFTY 500": "Nifty 500 TRI"}
FIRST = dt.date(2011, 12, 1)


def path(history_dir, name):
    return os.path.join(history_dir, "indices", re.sub(r"[^A-Za-z0-9]+", "_", name).strip("_") + ".csv")


def load(history_dir, name):
    p = path(history_dir, name)
    if not os.path.exists(p): return {}
    with open(p) as f:
        return {dt.date.fromisoformat(r["date"]): float(r["tri"]) for r in csv.DictReader(f)}


def _parse_day(s):
    for fmt in ("%d %b %Y", "%d-%b-%Y", "%d %B %Y", "%Y-%m-%d"):
        try: return dt.datetime.strptime(s.strip(), fmt).date()
        except ValueError: pass
    return None


def _fetch(c, name, a, b):
    body = {"cinfo": "{'name':'%s','startDate':'%s','endDate':'%s','indexName':'%s'}" % (name, f"{a:%d-%b-%Y}", f"{b:%d-%b-%Y}", name)}
    for attempt in range(3):
        try:
            r = c.post(URL, json=body)
            r.raise_for_status()
            j = r.json()
            rows = json.loads(j["d"]) if isinstance(j, dict) and isinstance(j.get("d"), str) else (j.get("d") if isinstance(j, dict) else j)
            if isinstance(rows, str): rows = json.loads(rows)
            out = {}
            for x in rows:
                d = _parse_day(str(x.get("Date", "")))
                v = x.get("TotalReturnsIndex") or x.get("Total Returns Index")
                if d and v not in (None, "", "-"): out[d] = float(str(v).replace(",", ""))
            return out
        except Exception as e:
            last = e
            time.sleep(4 * (attempt + 1))
    raise last


def refresh(history_dir, today=None):
    """Bring every category index up to date. Returns {name: {date: value}} of what is stored."""
    import httpx
    today = today or dt.date.today()
    os.makedirs(os.path.join(history_dir, "indices"), exist_ok=True)
    out = {}
    with httpx.Client(timeout=60, headers=HEADERS, follow_redirects=True) as c:
        try:
            c.get("https://www.niftyindices.com/reports/historical-data")   # session cookies
        except Exception:
            pass
        for name in sorted(set(CAT_INDEX.values())):
            have = load(history_dir, name)
            start = max(have) + dt.timedelta(days=1) if have else FIRST
            got, failed = {}, None
            a = start
            while a <= today:
                b = min(today, a + dt.timedelta(days=364))
                try:
                    got.update(_fetch(c, name, a, b))
                except Exception as e:
                    failed = f"{type(e).__name__}: {str(e)[:80]}"; break
                a = b + dt.timedelta(days=1)
            if got:
                have.update(got)
                with open(path(history_dir, name), "w", newline="") as f:
                    w = csv.writer(f, lineterminator="\n"); w.writerow(["date", "tri"])
                    for d in sorted(have): w.writerow([d.isoformat(), have[d]])
            print(f"  index {name}: {len(have)} days stored (+{len(got)})" + (f"; stopped: {failed}" if failed else ""), flush=True)
            if have: out[name] = have
            if failed and not got and not out and not have:
                print("  index site not reachable: skipping the other indices this run", flush=True); break
    return out
