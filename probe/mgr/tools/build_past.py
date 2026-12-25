"""Past fund managers from the collected factsheet text.

  python build_past.py <factsheets dir> <schemes.json> <out past.json>

For every fund house: read each year-end factsheet, map pages to schemes, take the managers; then per scheme
list who managed it at each year-end and which earlier managers are no longer there today.
"""
import sys, os, re, json, gzip, glob, collections, datetime as dt
import pastmgr as P

FS, SJ, OUT = sys.argv[1], sys.argv[2], sys.argv[3]
S = {int(k): v for k, v in json.load(open(SJ)).items()}
PREFIX = {"SBI": "SBI", "ICICI_Prudential": "ICICI Prudential", "HDFC": "HDFC", "Nippon_India": "Nippon India", "Kotak": "Kotak Mahindra",
          "Aditya_Birla_Sun_Life": "Aditya Birla", "UTI": "UTI", "Axis": "Axis", "Mirae_Asset": "Mirae", "DSP": "DSP", "Tata": "Tata",
          "Bandhan": "Bandhan", "Edelweiss": "Edelweiss", "Motilal_Oswal": "Motilal", "HSBC": "HSBC", "Canara_Robeco": "Canara",
          "Franklin_Templeton": "Franklin", "Quant": "quant", "PPFAS": "PPFAS", "Invesco": "Invesco", "Sundaram": "Sundaram",
          "Baroda_BNP_Paribas": "Baroda", "Union": "Union", "LIC": "LIC", "Mahindra_Manulife": "Mahindra", "Bank_of_India": "Bank of India",
          "JM_Financial": "JM", "360_ONE": "360 ONE", "WhiteOak": "WhiteOak"}
P.VOCAB.update(w for v in S.values() for w in re.sub(r"[^a-z ]", " ", v["name"].lower()).split())

docs = {}                     # house -> {as_of: (raw, layout)}
for d in sorted(glob.glob(os.path.join(FS, "*"))):
    h = os.path.basename(d)
    if h not in PREFIX: continue
    for f in sorted(glob.glob(os.path.join(d, "*.raw.txt.gz"))):
        key = os.path.basename(f)[:-len(".raw.txt.gz")]
        lay = f.replace(".raw.", ".layout.")
        docs.setdefault(h, {})[key] = (gzip.open(f, "rt").read(), gzip.open(lay, "rt").read() if os.path.exists(lay) else "")
print("houses", len(docs), "factsheets", sum(len(v) for v in docs.values()))

counts = collections.Counter()
for h, v in docs.items():
    for raw, lay in v.values(): counts.update(P.harvest(raw))
ssd = {P.norm(f[0]) for s in S.values() for f in (s["fms"] or [])}
counts = P.split_joined(counts, ssd)
counts = P.split_joined(counts, ssd | {n for n, k in counts.items() if k >= 3 and len(n.split()) == 2})
names = P.Names(ssd | {n for n, k in counts.items() if k >= 2})
canon = P.Canon(ssd, counts)
print("names", len(names.names))


def main_of(fm):
    """The managers that run the portfolio (not the dedicated overseas/commodities/arbitrage ones)."""
    if not fm: return []
    lead = fm[0][1]
    return [x for x in fm if x[1] not in ("o", "g", "a") and (x[1] != "d" or lead == "d")]


import calendar


def month_end(k):
    y, m = map(int, k.split("-")); return dt.date(y, m, calendar.monthrange(y, m)[1])


def chain(snaps, cur, cur_s):
    """Lead managers, oldest first, from the year-end factsheets plus today's lead (AMFI).
    Consecutive snapshots with the same lead form a run. A run seen once is kept only when its own start date
    comes after the previous lead was last seen (a stray name from a neighbouring page fails that test)."""
    snaps = sorted(snaps, key=lambda x: x[0])
    runs = []
    for d, L, s, _ in snaps:
        if runs and P.same_person(L, runs[-1]["n"]):
            r = runs[-1]; r["last"] = d
            if s and (r["since"] is None or s < r["since"]): r["since"] = s
            r["k"] += 1
        else:
            runs.append(dict(n=L, first=d, last=d, since=s, k=1))
    keep = []
    for i, r in enumerate(runs):
        prev = keep[-1] if keep else None
        nxt = runs[i + 1] if i + 1 < len(runs) else None
        if r["k"] == 1 and prev and nxt and P.same_person(prev["n"], nxt["n"]): continue      # A, B, A: B is a stray
        if r["k"] == 1 and prev and not (r["since"] and r["since"] > prev["last"].isoformat()): continue
        if r["k"] == 1 and cur and not P.same_person(r["n"], cur) and cur_s and r["first"].isoformat() >= cur_s: continue
        if prev and P.same_person(prev["n"], r["n"]):
            prev["last"] = r["last"]; prev["k"] += r["k"]; continue
        keep.append(r)
    # drop runs that begin after today's lead took over (factsheets lag, or a stray)
    if cur and cur_s:
        keep = [r for r in keep if P.same_person(r["n"], cur) or r["first"].isoformat() < cur_s]
    if cur:
        if keep and P.same_person(keep[-1]["n"], cur):
            keep[-1]["since"] = cur_s or keep[-1]["since"]; keep[-1]["n"] = cur
        else:
            keep.append(dict(n=cur, first=None, last=None, since=cur_s, k=0))
    # a start date is trusted only if it comes after the previous lead was last seen
    for i in range(1, len(keep)):
        if keep[i]["since"] and keep[i - 1]["last"] and keep[i]["since"] <= keep[i - 1]["last"].isoformat():
            keep[i]["since"] = None
    for i, r in enumerate(keep):
        nxt = keep[i + 1] if i + 1 < len(keep) else None
        r["start"] = r["since"]
        r["end"] = nxt["since"] if nxt and nxt["since"] else None
        r["seen_min"], r["last_seen"] = r["first"], r["last"]
        r["open"] = nxt is None
    return keep[::-1]


def ye_lead(iv, D):
    """Lead manager on date D, or None when the factsheets don't tell."""
    Ds = D.isoformat()
    for x in iv:
        lo = x["start"] or (x["seen_min"].isoformat() if x["seen_min"] else None)
        if not lo or Ds < lo: continue
        if x["open"] or (x["end"] and Ds < x["end"]) or (not x["end"] and x["last_seen"] and Ds <= x["last_seen"].isoformat()):
            return P.title(x["n"])
    return None


out, report = {}, {}
for h, fs in sorted(docs.items()):
    sch = {k: v for k, v in S.items() if v["house"].startswith(PREFIX[h])}
    idx0 = P.scheme_index(sch, {})
    al = collections.defaultdict(set)
    for raw, lay in fs.values():
        for k, v in P.aliases_from(raw, idx0).items(): al[k] |= v
    per = {}
    for key, (raw, lay) in sorted(fs.items()):
        r = P.read_factsheet(raw, sch, names, al)
        if lay:
            for sid, mg in P.read_factsheet(lay, sch, names, al).items(): r.setdefault(sid, mg)
        per[key] = {sid: [[canon(n), role, since] for n, role, since in mg] for sid, mg in r.items()}
    # quality: the latest factsheet's lead against AMFI's documents today
    latest = max((k for k in per if k[:4] >= "2026"), default=None)
    agree = tot = 0
    if latest:
        for sid, mg in per[latest].items():
            fm = main_of(sch[sid]["fms"])
            if not fm: continue
            want = {canon(P.norm(x[0])) for x in fm}
            got = [x[0] for x in mg if x[1] not in ("o",)]
            tot += 1; agree += bool(got) and (got[0] in want or bool(want & set(got[:2])))
    live = [k for k, v in sch.items() if not v["stale"]]
    report[h] = dict(factsheets=sorted(per), latest=latest, schemes=len(live),
                     read_by_year={k: len(v) for k, v in sorted(per.items())}, lead_agree=f"{agree}/{tot}")
    print(f"{h:22s} {len(per):2d} factsheets  schemes {len(live):3d}  latest {latest}  lead agrees {agree}/{tot}  "
          + " ".join(f"{k[2:]}:{len(v)}" for k, v in sorted(per.items())))
    for sid in sch:
        snaps = []
        for k, v in per.items():
            if sid not in v or k == "latest": continue
            mains = [x for x in v[sid] if x[1] not in ("o", "d")] or [x for x in v[sid] if x[1] != "o"]
            if not mains: continue
            d = month_end(k)
            s = mains[0][2] if mains[0][2] and "1990-01-01" <= mains[0][2] <= d.isoformat() else None
            snaps.append((d, mains[0][0], s, [x[0] for x in mains]))
        if not snaps: continue
        fm = main_of(sch[sid]["fms"])
        cur = canon(P.norm(fm[0][0])) if fm else None
        cur_s = fm[0][2] if fm else None
        iv = chain(snaps, cur, cur_s)
        code = min(sch[sid]["codes"])
        out[code] = dict(snap={d.isoformat()[:7]: [P.title(x) for x in ms] for d, _, _, ms in sorted(snaps)},
                         leads=[dict(n=P.title(x["n"]), start=x["start"], seen=[x["seen_min"].isoformat()[:7], x["last_seen"].isoformat()[:7]] if x.get("seen_min") else None,
                                     end=x.get("end")) for x in iv],
                         ye={str(y): ye_lead(iv, dt.date(y, 12, 31)) for y in range(2016, 2026)})

json.dump(dict(built=dt.date.today().isoformat(), schemes=out, report=report), open(OUT, "w"), indent=0)
print("schemes with history", len(out), "with an earlier lead", sum(1 for v in out.values() if len(v["leads"]) > 1))
