import json, sys
p = json.load(open(sys.argv[1]))["schemes"]
S = {int(k): v for k, v in json.load(open("schemes.json")).items()}
by = {min(v["codes"]): v for v in S.values()}
for q in sys.argv[2:]:
    for code, v in p.items():
        s = by[int(code)]
        if s["name"].lower() == q.lower():
            print("==", s["name"], "| today:", [f[0] for f in (s["fms"] or [])][:3])
            print("    year-end leads:", " | ".join(f"{k[2:]}:{x}" for k, x in v["ye"].items()))
            print("    chain:", [(x["n"], x["start"], x["seen"], x["end"]) for x in v["leads"]])
