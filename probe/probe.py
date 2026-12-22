"""Temporary probe (branch only): checks AMFI fund-size API, AMFI scheme summary documents
and one fund-house factsheet from a GitHub runner. Writes results to probe/out/."""
import gzip, io, json, os, time, traceback
import httpx

OUT = os.path.join(os.path.dirname(__file__), "out")
os.makedirs(OUT, exist_ok=True)
UA = ("Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 "
      "(KHTML, like Gecko) Chrome/124.0.0.0 Safari/537.36")
log = []


def note(*a):
    s = " ".join(str(x) for x in a)
    print(s)
    log.append(s)


def client(referer):
    return httpx.Client(base_url="https://www.amfiindia.com", timeout=120, follow_redirects=True,
                        headers={"User-Agent": UA, "Accept": "application/json, text/plain, */*",
                                 "Referer": "https://www.amfiindia.com/" + referer})


def save(name, data):
    p = os.path.join(OUT, name)
    if isinstance(data, (dict, list)):
        data = json.dumps(data, ensure_ascii=False).encode()
    if isinstance(data, str):
        data = data.encode()
    if len(data) > 300_000:
        p += ".gz"
        data = gzip.compress(data)
    open(p, "wb").write(data)
    note("saved", os.path.basename(p), len(data))


def step(fn):
    try:
        fn()
    except Exception:
        note("FAILED", fn.__name__, traceback.format_exc()[-1500:])


def aaum():
    with client("aum-data/average-aum") as c:
        t = time.time()
        r = c.get("/api/average-aum-fundwise"); note("fy list", r.status_code, r.headers.get("content-type"))
        fys = r.json(); save("aaum_fys.json", fys)
        rows = fys.get("data", fys) if isinstance(fys, dict) else fys
        periods = {}
        for fy in rows[:7]:
            fid = fy.get("id") if isinstance(fy, dict) else fy
            p = c.get("/api/average-aum-fundwise", params={"fyId": fid}).json()
            periods[str(fid)] = p
        save("aaum_periods.json", periods)
        # also the scheme-wise period lists (may differ from fund-wise)
        r = c.get("/api/average-aum-schemewise", params={"strType": "Categorywise"})
        save("aaum_sw_fys.json", r.json())
        sw = r.json(); sw_rows = sw.get("data", sw) if isinstance(sw, dict) else sw
        fid0 = sw_rows[0].get("id") if isinstance(sw_rows[0], dict) else sw_rows[0]
        r = c.get("/api/average-aum-schemewise", params={"strType": "Categorywise", "fyId": fid0})
        save("aaum_sw_periods.json", r.json())
        note("lists took", round(time.time() - t, 1), "s")
        # one quarter in full: pick the period whose label mentions September 2026
        pj = r.json(); pl = pj.get("data", pj) if isinstance(pj, dict) else pj
        if isinstance(pl, dict):
            pl = pl.get("periods", pl)
        note("periods sample", json.dumps(pl, ensure_ascii=False)[:600])
        pid = None
        for x in pl:
            if isinstance(x, dict) and "September" in json.dumps(x):
                pid = x.get("id")
        pid = pid or (pl[0].get("id") if isinstance(pl[0], dict) else pl[0])
        t = time.time()
        r = c.get("/api/average-aum-schemewise",
                  params={"strType": "Categorywise", "fyId": fid0, "periodId": pid, "MF_ID": "0"})
        note("schemewise", fid0, pid, r.status_code, len(r.content), round(time.time() - t, 1), "s")
        save("aaum_q.json", r.content)
        # oldest year too, to know how far back it goes
        fl = sw_rows[-1].get("id") if isinstance(sw_rows[-1], dict) else sw_rows[-1]
        note("oldest fy", json.dumps(sw_rows[-1], ensure_ascii=False))


def ssd():
    ids = [12253, 11969, 7086, 4761, 4422, 1475, 116, 79, 12496, 13685, 7913]
    with httpx.Client(timeout=60, follow_redirects=True, headers={"User-Agent": UA}) as c:
        for i in ids:
            r = c.get(f"https://portal.amfiindia.com/spages/SSD_{i}.xml")
            note("ssd", i, r.status_code, len(r.content))
            if r.status_code == 200:
                save(f"ssd_{i}.xml", r.content)


def icici():
    from pypdf import PdfReader
    base = "https://www.icicipruamc.com/blob/downloads/Files/Historic%20Factsheets/2026-2027/"
    with httpx.Client(timeout=180, follow_redirects=True, headers={"User-Agent": UA}) as c:
        for m in ["November", "October"]:
            u = base + f"Complete%20Factsheet%20{m}%202026.pdf"
            r = c.get(u)
            note("icici", m, r.status_code, len(r.content), r.headers.get("content-type"))
            if r.status_code == 200 and r.content[:4] == b"%PDF":
                rd = PdfReader(io.BytesIO(r.content))
                txt = "\n\f\n".join((p.extract_text() or "") for p in rd.pages)
                note("icici pages", len(rd.pages), "chars", len(txt))
                save(f"icici_{m}.txt", txt)
                break
        r = c.get("https://www.icicipruamc.com/blob/knowledgecentre/factsheet-schemes/Schemes/"
                  "1.%20Equity%20Schemes/ICICI%20Prudential%20Flexi%20Cap%20Fund.pdf")
        note("icici flexi single", r.status_code, len(r.content))


for f in (aaum, ssd, icici):
    step(f)
save("log.txt", "\n".join(log))
