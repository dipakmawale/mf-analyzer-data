import json, sys, collections
p = json.load(open(sys.argv[1]))["schemes"]
S = {int(k): v for k, v in json.load(open("schemes.json")).items()}
by = {min(v["codes"]): v for v in S.values()}
cov = collections.defaultdict(lambda: [0, 0, 0])   # house: [scheme-years needed, known, schemes]
for s in S.values():
    if s["stale"] or s["ac"] not in ("Equity", "Hybrid") or not s["fms"]: continue
    h = s["house"].replace(" Mutual Fund", "")
    v = p.get(str(min(s["codes"])))
    yrs = [y for y in range(2016, 2026) if not s.get("allot") or s["allot"] <= f"{y}-12-31"]
    cov[h][0] += len(yrs); cov[h][2] += 1
    if v: cov[h][1] += sum(1 for y in yrs if v["ye"].get(str(y)))
T = [0, 0]
for h, (n, k, c) in sorted(cov.items(), key=lambda x: -x[1][0]):
    T[0] += n; T[1] += k
    if n >= 40: print(f"{h:32s} equity/hybrid schemes {c:3d}  year-ends known {k:4d}/{n:4d} = {100*k/max(n,1):3.0f}%")
print("TOTAL", T, f"{100*T[1]/T[0]:.0f}%")
