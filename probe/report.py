"""Temporary: quality report on the manager data (runs after the pipeline on the probe branch)."""
import collections, json, os, re, sys
sys.path.insert(0, "pipeline")
import httpx, managers

OUT = "probe/out"
cur = json.load(open("history/managers/current.json"))
S = cur["schemes"]
by_house = collections.defaultdict(lambda: [0, 0, 0])
fails = []
for k, d in S.items():
    h = (d.get("name") or "?").split()[0].lower()
    b = by_house[h]; b[0] += 1
    if d.get("fms"): b[1] += 1
    if any(f.get("s") for f in d.get("fms", [])): b[2] += 1
    if not d.get("fms") or not any(f.get("s") for f in d["fms"]): fails.append(k)
lines = [f"documents {len(S)}  with managers {sum(1 for d in S.values() if d.get('fms'))}  "
         f"with dates {sum(1 for d in S.values() if any(f.get('s') for f in d.get('fms', [])))}", ""]
for h, (n, a, b) in sorted(by_house.items(), key=lambda x: -x[1][0])[:70]:
    lines.append(f"{h:14s} docs {n:4d}  managers {a:4d}  dates {b:4d}")
open(f"{OUT}/mgr_quality.txt", "w").write("\n".join(lines))
# compact table of every scheme, for checking by eye
rows = []
for k, d in sorted(S.items(), key=lambda x: x[1].get("name", "")):
    rows.append(f"{k}\t{d.get('name','')}\t{d.get('allot','')}\t" + " | ".join(f"{f['n']} [{f['r']}] {f['s']}" for f in d.get("fms", [])))
open(f"{OUT}/mgr_all.tsv", "w").write("\n".join(rows))
# raw copies of up to 60 documents that gave no manager or no date, to improve the reader
os.makedirs(f"{OUT}/fail", exist_ok=True)
seen_house = collections.Counter()
with httpx.Client(timeout=60, headers={"User-Agent": managers.UA}) as c:
    for k in fails:
        h = (S[k].get("name") or "?").split()[0].lower()
        if seen_house[h] >= 3: continue
        seen_house[h] += 1
        r = c.get(managers.SSD_URL.format(k))
        if r.status_code == 200:
            open(f"{OUT}/fail/{k}.xml", "wb").write(r.content)
        if sum(seen_house.values()) >= 60: break
print("\n".join(lines[:3]))

# raw copies of chosen documents, for checking against factsheets (run 7: Value Research method, NSE indices)
with httpx.Client(timeout=60, headers={"User-Agent": managers.UA}) as c:
    for k in "14307 4353 14224 14223".split():
        r = c.get(managers.SSD_URL.format(k))
        if r.status_code == 200: open(f"{OUT}/fail/check_{k}.xml", "wb").write(r.content)

# NSE total-return index: save the historical-data page and its scripts, to find where the page gets its data (run 9)
import re as _re, os as _os
_os.makedirs(f"{OUT}/nse", exist_ok=True)
_UA = {"User-Agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0.0.0 Safari/537.36"}
_lines = []
try:
    with httpx.Client(timeout=40, follow_redirects=True, headers=_UA) as c:
        g = c.get("https://www.niftyindices.com/reports/historical-data")
        open(f"{OUT}/nse/page.html", "w").write(g.text)
        srcs = _re.findall(r'<script[^>]+src="([^"]+)"', g.text)
        _lines.append(f"page {g.status_code} {len(g.text)} scripts: {srcs}")
        for src in srcs:
            if src.startswith("http") and "niftyindices" not in src: continue
            u = src if src.startswith("http") else "https://www.niftyindices.com" + ("" if src.startswith("/") else "/") + src
            try:
                r = c.get(u)
                if any(k in r.text for k in ("TotalReturn", "Backpage", "getHistor", "api/", "ajax", "fetch(")):
                    name = _re.sub(r"[^A-Za-z0-9_.-]", "_", src.split("?")[0])[-80:]
                    open(f"{OUT}/nse/{name}", "w").write(r.text[:400000])
                    hits = sorted(set(_re.findall(r'["\'](/?[A-Za-z0-9_/.-]*(?:Backpage|api|Api|API|Service|svc|asmx|Handler)[A-Za-z0-9_/.-]*)["\']', r.text)))[:60]
                    _lines.append(f"{src}: {len(r.text)} chars; endpoints: {hits}")
            except Exception as e:
                _lines.append(f"{src}: {type(e).__name__}")
except Exception as e:
    _lines.append(f"{type(e).__name__}: {e}")
open(f"{OUT}/nse_probe.txt", "w").write("\n".join(_lines))
print("\n".join(_lines))
