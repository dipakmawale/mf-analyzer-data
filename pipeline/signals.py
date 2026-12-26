"""Fund signals, worked out once in the nightly build from the page's own data (v4.5).

Before v4.5 these were computed in the browser (report.js window.MFF, check.js verdict / steadyList). They are now
computed here, stored in the data file as data["sig"], and read by the page, the PDF reports and the Excel workbook,
so all three always show the same figures.

Everything below follows the browser code line by line and uses the same inputs (the exported rows, month-end
paths, fund sizes and managers), so results match it exactly. Row fields (see mfpipe.app_data):
  0 code · 1 house · 2 scheme · 3 plan name · 4 plan · 5 option · 7 group · 8 nav · 9 growth peer flag · 10 index fund
  11 returns[6] · 12 category median[6] · 14 rank[6] · 15 n[6] · 16 quartile[6] · 20 worst fall · 22 beats category
  23 Direct-Regular 3Y gap · 26 scheme id · 27 scheme launch · 30 rating · 31 risk [sd, sharpe, sortino, beta, r2, alpha]
  32 history [ret, rank, stars, nav] · 33 category index · 34 main plan of the fund
"""
import math, re, datetime as dt
from decimal import Decimal, ROUND_HALF_UP

EPISODES = [["Covid crash 2020", "2019-12", "2020-06"], ["2022 fall", "2021-09", "2022-07"], ["2024–25 fall", "2024-08", "2025-04"]]
QTXT = ["top quarter", "second quarter", "third quarter", "bottom quarter"]
# reason templates, stored once in the data file; a fund's reasons are [template, values...]
WHY = ["{0} of its category over 3 years", "{0} of its category over 3 years, {1} over 5 years",
       "ahead of its category in {0}% of one-year periods", "alpha {0}% a year",
       "very large for its category, which can make it harder to keep doing well", "very small fund (under ₹500 Cr)",
       "investors took out about {0}% last year", "fund size up {0}% in 2 years, mostly new money",
       "Regular plan: the Direct plan of the same fund returned about {0}% a year more",
       "less than 3 years old, too new to judge", "fewer than 4 similar funds have 3 years of history, too few for a fair comparison"]


def why_text(w):
    t = WHY[w[0]]
    for i, x in enumerate(w[1:]): t = t.replace("{%d}" % i, str(x))
    return t


def K(d, k):
    """dict lookup that works with int keys (in the build) and string keys (read back from JSON)."""
    if d is None or k is None: return None
    v = d.get(k)
    return v if v is not None else d.get(str(k))


def median(a):
    v = sorted(x for x in a if x is not None and not (isinstance(x, float) and math.isnan(x)))
    if not v: return None
    m = len(v) >> 1
    return v[m] if len(v) % 2 else (v[m - 1] + v[m]) / 2


def months_between(a, b):
    y1, m1, d1 = map(int, a.split("-")); y2, m2, d2 = map(int, b.split("-"))
    return (y2 - y1) * 12 + (m2 - m1) - (1 if d2 < d1 else 0)


def to_fixed1(x):              # JavaScript (x).toFixed(1): exact value, halves away from zero
    return str(Decimal(x).quantize(Decimal("0.1"), rounding=ROUND_HALF_UP))


def js_round_pct(x):            # Math.round(x * 100)
    return math.floor(x * 100 + 0.5)


def cat_short(c):
    c = re.sub(r"\s*\(combined, pre-2026 label\)", "", c)
    c = re.sub(r"\s*-\s*Tax Saver Fund", "", c)
    return re.sub(r" Fund(?=$| \()", "", c)


class Signals:
    def __init__(self, data):
        self.d = data
        self.M = data["months"]
        self.rows = data["rows"]
        self.by = {r[0]: r for r in self.rows}
        dc = data["dict"]
        self.plan = dc["plan"]; self.option = dc["option"]; self.group = dc["group"]; self.house = dc["house"]
        self.size = data.get("size") or {}
        self.mgrd = data.get("mgr") or {}
        self.hist = data.get("hist")
        self._path = {}
        self._launch = None
        self._peers = {}
        self._cap = {}
        self._grp_sizes = None
        self._house = None

    # -------------------------------------------------------------- basics (as in the page)
    def path(self, p):
        if not p: return None
        out = [None] * len(self.M)
        for i in range(1, len(p)): out[p[0] + i - 1] = p[i]
        return out

    def ser(self, code):
        if code is None: return None
        if code in self._path: return self._path[code]
        p = K(self.d["series"], code)
        v = self.path(p) if p else None
        self._path[code] = v
        return v

    def idx_ser(self, r):
        ix = self.d.get("idx")
        if r[33] and ix and ix.get(r[33]): return dict(v=self.path(ix[r[33]]["path"]), name=ix[r[33]].get("label") or r[33])
        if r[10] is not None and r[10] != r[0] and K(self.d["series"], r[10]):
            p = self.by.get(r[10]); return dict(v=self.ser(r[10]), name=p[2] if p else "Index fund")
        return None

    def cat_ser(self, r):
        cp = self.d.get("catpath")
        return self.path(cp[r[7]]) if cp and r[7] < len(cp) and cp[r[7]] else None

    @staticmethod
    def rets(v):
        if not v: return None
        n = len(v) - 1; out = [None] * n
        for i in range(1, n):
            if v[i] is not None and v[i - 1] is not None: out[i] = v[i] / v[i - 1] - 1
        return out

    def is_growth(self, r): return self.option[r[5]] in ("Growth", "ETF units")
    def group_of(self, r):
        ac, cat = self.group[r[7]].split(" | ")[:2]
        return ac, cat, ac + "|" + cat

    def size_of(self, sid):
        S = self.size
        if not S or not S.get("sz"): return None
        v = K(S["sz"], sid)
        if not v: return None
        n = len(v); now = v[n - 1]
        if now is None: return None
        sp = K(S.get("split") or {}, sid) if S.get("split") else None
        return dict(now=now, v=v, split=sp or None)

    def launch(self, sid):
        if self._launch is None:
            m = {}
            for r in self.rows:
                if r[27] and (r[26] not in m or r[27] < m[r[26]]): m[r[26]] = r[27]
            self._launch = m
        return self._launch.get(sid)

    def mgr(self, sid):
        G = self.mgrd
        if not G or not G.get("mg"): return None
        lst = K(G["mg"], sid)
        if not lst: return None
        asof = self.d["asof"]
        fm = [dict(n=x[0], r=x[1], s=x[2], mo=months_between(x[2], asof) if x[2] else None) for x in lst]
        lead, L = fm[0], self.launch(sid)
        main = [f for f in fm if f["s"] and f["r"] not in ("o", "g", "a") and (f["r"] != "d" or lead["r"] == "d")]
        first = None
        if main:
            first = main[0]
            for b in main[1:]:
                if b["s"] < first["s"]: first = b
        elif lead["s"]: first = lead
        since = first["s"] if first else None
        after = (months_between(L, since) > 6 if L else since > self.M[0]) if since else False
        return dict(lead=lead, others=fm[1:], since=since, mo=months_between(since, asof) if since else None, tookOver=after)

    # -------------------------------------------------------------- factors (report.js window.MFF)
    def capture(self, r):
        f = self.rets(self.ser(r[0])); ix = self.idx_ser(r); x = self.rets(ix["v"]) if ix else None
        if not f or not x: return None
        n = len(f); up, dn = [], []
        for i in range(max(1, n - 36), n):
            if f[i] is None or x[i] is None: continue
            (up if x[i] >= 0 else dn).append((f[i], x[i]))
        if len(up) + len(dn) < 30 or not up or not dn: return None
        def ratio(a):
            fm = sum(p[0] for p in a) / len(a); xm = sum(p[1] for p in a) / len(a)
            return fm / xm if xm else None
        return [ratio(up), ratio(dn)]

    def crashes(self, r):
        M, f = self.M, self.ser(r[0])
        ix = self.idx_ser(r); x = ix["v"] if ix else None; c = self.cat_ser(r)
        if not f: return []
        def at(ym): return next((i for i, m in enumerate(M) if m[:7] == ym), -1)
        z = lambda v: 0 if v is None else v          # JS compares null as 0
        out = []
        for e, (name, a, b) in enumerate(EPISODES):
            i0, i1 = at(a), at(b)
            if i0 < 0 or i1 < 0: continue
            base = x or c
            if not base: continue
            pk = i0
            for i in range(i0, i1 + 1):
                if base[i] is not None and base[i] > z(base[pk]): pk = i
            tr = pk
            for i in range(pk, i1 + 1):
                if base[i] is not None and base[i] < z(base[tr]): tr = i
            if f[pk] is None or f[tr] is None or tr == pk: continue
            fall = lambda s: (s[tr] / s[pk] - 1) if s and s[pk] is not None and s[tr] is not None else None
            rec = None
            for i in range(tr, len(M)):
                if f[i] is not None and f[i] >= f[pk]: rec = i - tr; break
            out.append([e, pk, tr, fall(f), fall(x), fall(c), rec])
        return out

    def rolling3(self, r):
        f = self.ser(r[0]); c = self.cat_ser(r)
        if not f: return None
        n = len(f) - 1; v, beat = [], []
        for i in range(36, n):
            if f[i] is None or f[i - 36] is None: continue
            g = (f[i] / f[i - 36]) ** (1 / 3) - 1; v.append(g)
            if c and c[i] is not None and c[i - 36] is not None: beat.append(g >= (c[i] / c[i - 36]) ** (1 / 3) - 1)
        if len(v) < 6: return None
        s = sorted(v)
        return [len(v), sum(1 for x in v if x < 0) / len(v), s[0], s[-1], median(v), (sum(beat) / len(beat)) if beat else None]

    def manager(self, r):
        sid = r[26]; m = self.mgr(sid)
        if not m: return None
        lead, M, f, c = m["lead"], self.M, self.ser(r[0]), self.cat_ser(r)
        out = dict(n=lead["n"], s=lead["s"], mo=lead["mo"], t=[o["n"] for o in m["others"]])   # n, s, mo, t: for the Excel only
        if lead["s"] and f:
            i0 = next((i for i, d in enumerate(M) if d >= lead["s"]), -1); want = i0
            if i0 < 0: i0 = len(M) - 1
            i0 = max(i0, next((i for i, v in enumerate(f) if v is not None), -1))
            full = want <= 0 or i0 > want
            days = (dt.date.fromisoformat(M[-1]) - dt.date.fromisoformat(M[i0])).days
            yrs = days * 86400000 / 3.15576e10
            if yrs >= 1 and f[i0] is not None:
                cg = lambda s: ((s[-1] / s[i0]) ** (1 / yrs) - 1) if s and s[i0] is not None and s[-1] is not None else None
                out["rec"] = [i0, 1 if full else 0, cg(f), cg(c), yrs]
        pl = K(self.mgrd.get("pl"), sid) if self.mgrd.get("pl") else None
        earlier = pl["e"] if pl else []
        d0 = dt.date.fromisoformat(M[-1])
        try: ten = d0.replace(year=d0.year - 10)
        except ValueError: ten = d0.replace(year=d0.year - 10, day=28)
        tiso = ten.isoformat()
        out["ch"] = sum(1 for e in earlier if not e[2] or e[2] >= tiso)
        nm = re.sub(r"[^a-z]", "", (lead["n"] or "").lower())
        if nm:
            cnt = 0
            for l in (self.mgrd.get("mg") or {}).values():
                if any(re.sub(r"[^a-z]", "", (x[0] or "").lower()) == nm for x in l): cnt += 1
            out["sc"] = cnt
        else: out["sc"] = None
        return out

    def _group_sizes(self):
        if self._grp_sizes is None:
            g = {}
            for x in self.rows:
                if x[9] != 1 or (len(x) > 34 and x[34] == 0): continue
                e = g.setdefault(x[7], {"seen": set(), "v": []})
                if x[26] in e["seen"]: continue
                e["seen"].add(x[26])
                zz = self.size_of(x[26])
                if zz: e["v"].append(zz["now"])
            self._grp_sizes = g
        return self._grp_sizes

    def capacity(self, r):
        if r[0] in self._cap: return self._cap[r[0]]
        res = self._capacity(r); self._cap[r[0]] = res; return res

    def _capacity(self, r):
        z = self.size_of(r[26])
        if not z: return None
        e = self._group_sizes().get(r[7], {"v": []})
        tot = sum(e["v"]); n = len(e["v"]); bigger = sum(1 for v in e["v"] if v > z["now"])
        v = z["v"]; L = len(v)
        g = lambda k: (v[L - 1] / v[L - 1 - k] - 1) if L - 1 - k >= 0 and v[L - 1 - k] else None
        out = dict(now=z["now"], share=(z["now"] / tot) if tot else None, rank=bigger + 1, of=n, g1=g(4), g2=g(8), g5=g(20), split=z["split"])
        sp = z["split"]
        out["fast"] = bool(out["g2"] is not None and out["g2"] >= 1 and sp and sp[1] > 0.5 * (z["now"] - (v[sp[2]] or 0)))
        H, h = self.hist, r[32]
        zy = K(self.size.get("y"), r[26]) if self.size and self.size.get("y") else None
        if H and h and zy:
            yq, L2 = self.size["yq"], H["labels"]
            nn = (H["n"][r[7]] if r[7] < len(H["n"]) else None) or []
            corp = []
            for i, l in enumerate(L2):
                key = yq[-1] if i == len(L2) - 1 else l[:4] + "-12"
                k = yq.index(key) if key in yq else -1
                corp.append(zy[k] if k >= 0 else None)
            q = [(min(4, math.ceil(4 * h[1][i] / nn[i])) if (h[1][i] and i < len(nn) and nn[i] is not None and nn[i] >= 4) else None) for i in range(len(L2))]
            i0 = next((i for i, x in enumerate(corp) if x is not None), -1)
            if i0 >= 0:
                j = next((i for i, x in enumerate(corp) if i > i0 and x is not None and x >= 2 * corp[i0]), -1)
                if j > i0:
                    def avg(a):
                        a = [x for x in a if x is not None]
                        return sum(a) / len(a) if a else None
                    out["doubled"] = [L2[j][:4], avg(q[i0:j]), avg(q[j:])]
        return out

    def house_strength(self, r):
        if self._house is None:
            hs = {}
            for x in self.rows:
                if x[9] != 1 or (len(x) > 34 and x[34] == 0) or x[14][4] is None or not x[15][4] or x[15][4] < 4: continue
                e = hs.setdefault((x[1], self.plan[x[4]]), {"seen": set(), "top": 0, "n": 0})
                if x[26] in e["seen"]: continue
                e["seen"].add(x[26]); e["n"] += 1
                if x[14][4] <= x[15][4] / 2: e["top"] += 1
            self._house = hs
        e = self._house.get((r[1], self.plan[r[4]]))
        return [e["top"], e["n"]] if e and e["n"] else None

    # -------------------------------------------------------------- Portfolio Check comparison (check.js cmpOf)
    def prim(self, x): return x[34] == 1 if len(x) > 34 and x[34] is not None else True

    def peers(self, key, plan):
        k = (key, plan)
        if k in self._peers: return self._peers[k]
        keep = {}
        for r in self.rows:
            if r[8] is None or re.search(r"segregat", r[3] or "", re.I) or not self.is_growth(r) or not self.prim(r): continue
            ac, cat, kk = self.group_of(r)
            if kk != key or (ac != "ETF" and plan and self.plan[r[4]] != plan): continue
            i = r[26] if r[26] is not None else f"{r[1]}|{r[2]}"
            prev = keep.get(i)
            if prev is None or r[0] < prev[0]: keep[i] = r
        out = list(keep.values()); self._peers[k] = out
        return out

    @staticmethod
    def rank_list(lst, k):
        return sorted([r for r in lst if r[11][k] is not None],
                      key=lambda r: (-r[11][k], r[14][k] if r[14] and r[14][k] is not None else 1e9, r[0]))

    def cmp(self, r, plan_hint=None):
        ac, cat, key = self.group_of(r)
        plan = plan_hint or self.plan[r[4]]
        plan = None if ac == "ETF" else (plan if plan in ("Direct", "Regular") else "Regular")
        base = self.peers(key, plan)
        pushed = not any(x[0] == r[0] or (r[26] is not None and x[26] == r[26]) for x in base)
        allr = base + [r] if pushed else base
        pipe = r[9] == 1 and bool(r[14])
        rank, q, med = [], [], []
        for k in range(6):
            if pipe:
                rk = {"rank": r[14][k], "of": r[15][k]} if r[14][k] is not None and r[15][k] else None
            else:
                L = self.rank_list(allr, k); i = next((j for j, x in enumerate(L) if x[0] == r[0]), -1)
                rk = {"rank": i + 1, "of": len(L)} if i >= 0 else None
            rank.append(rk)
            if pipe and r[16]: q.append(r[16][k])
            else: q.append(min(4, math.ceil(rk["rank"] / rk["of"] * 4)) if rk and rk["of"] >= 4 else None)
            med.append(r[12][k] if pipe and r[12] else median([x[11][k] for x in allr if x[11][k] is not None]))
        return dict(r=r, ac=ac, cat=cat, key=key, plan=plan, all=allr, pushed=pushed, pipe=pipe, rank=rank, q=q, med=med)

    def size_flag(self, f, sid):
        z = self.size_of(sid)
        if not z: return None
        v = z["now"]
        if v < 500: return "small"
        if re.match(r"^(Small|Mid) Cap", cat_short(f["cat"])):
            if "medSize" not in f: f["medSize"] = median([(self.size_of(x[26]) or {}).get("now") for x in f["all"]])
            if f["medSize"] and v >= max(3 * f["medSize"], 15000): return "large"
        return None

    def outflow(self, row):
        z = self.size_of(row[26]); r1 = row[11][3]
        if not z or len(z["v"]) < 5 or r1 is None: return None
        was = z["v"][len(z["v"]) - 5]
        if not was or was < 100: return None
        pc = -(z["now"] - was * (1 + r1)) / was
        return pc if pc >= 0.2 else None

    def verdict(self, f):
        """[verdict, reasons]; each reason is [template index into WHY, values...]."""
        r = f["r"]; q3, q5 = f["q"][4], f["q"][5]; beat = r[22]; alpha = r[31][5] if r[31] else None; why = []
        if q3 is None and r[11][4] is None: return ["New", [[9]]]
        if q3 is None: return ["Few peers", [[10]]]
        sz = self.size_flag(f, r[26]); out = self.outflow(r); cap = self.capacity(r)
        v = "Keep"
        if (q3 == 4 and q5 == 4) or (q3 >= 3 and (q5 is None or q5 >= 3) and beat is not None and beat < 0.4 and alpha is not None and alpha < 0): v = "Review"
        elif q3 >= 3 or q5 == 4 or sz or out or (cap and cap["fast"]): v = "Watch"
        why.append([1, QTXT[q3 - 1], QTXT[q5 - 1]] if q5 else [0, QTXT[q3 - 1]])
        if beat is not None: why.append([2, js_round_pct(beat)])
        if alpha is not None and v != "Keep": why.append([3, ("+" if alpha >= 0 else "") + to_fixed1(alpha * 100)])
        if sz == "large": why.append([4])
        if sz == "small": why.append([5])
        if out: why.append([6, js_round_pct(out)])
        if cap and cap["fast"]: why.append([7, js_round_pct(cap["g2"])])
        if self.plan[r[4]] == "Regular" and r[23] is not None and r[23] > 0: why.append([8, to_fixed1(r[23] * 100)])
        return [v, why]

    def steady(self, f):
        allr = f["all"]; n5 = sum(1 for x in allr if x[11][5] is not None); young = n5 < 5
        rated = any(x[30] is not None for x in allr)
        mdd_med = median([x[20] for x in allr])
        half = lambda x, k: x[14][k] is not None and x[15][k] and x[14][k] <= x[15][k] / 2
        c = []
        for x in allr:
            if not half(x, 4) or (not young and not half(x, 5)): continue
            if x[22] is None or x[22] < 0.6: continue
            if rated and not (x[30] is not None and x[30] >= 4): continue
            if mdd_med is not None and (x[20] is None or x[20] < mdd_med): continue
            sz = self.size_of(x[26])
            if sz is None or sz["now"] < 1000 or self.size_flag(f, x[26]) == "large": continue
            cap = self.capacity(x)
            if cap and cap["fast"]: continue
            c.append(x)
        def pr(get):
            v = sorted(get(x) for x in c if get(x) is not None)
            def fn(x):
                y = get(x)
                return 0.5 if y is None or len(v) < 2 else v.index(y) / (len(v) - 1)
            return fn
        sor = pr(lambda x: x[31][2] if x[31] else None); dd = pr(lambda x: x[20])
        sc = lambda x, k: (1 - (x[14][k] - 1) / x[15][k]) if x[14][k] is not None and x[15][k] else 0
        score = lambda x: (0.5 if young else 0.3) * sc(x, 4 + (0 if young else 1)) + (0 if young else 0.2) * sc(x, 4) + 0.2 * x[22] + 0.15 * sor(x) + 0.15 * dd(x)
        lst = sorted(c, key=lambda x: -score(x))
        return dict(l=[x[0] for x in lst], y=1 if young else 0, r=1 if rated else 0, n=len(allr))


def wanted(S, r):
    """Rows the page may ask about: Growth plans, and plans with no Growth twin of the same scheme and plan."""
    if r[8] is None or re.search(r"segregat", r[3] or "", re.I): return False
    if r[9] == 1: return True
    return not any(x[9] == 1 and x[1] == r[1] and x[2] == r[2] and x[4] == r[4] for x in S._twins.get((r[1], r[2]), []))


def R4(x):
    if x is None: return None
    if isinstance(x, bool): return 1 if x else 0
    if isinstance(x, float): return None if math.isnan(x) else round(x, 4)
    return x


# row layout in data["sig"]["rows"][code] (a list):
#  0 verdict · 1 reasons [[template, values...]] · 2 steady list id · 3 size flag ('small'|'large'|None) · 4 money out (share)
#  5 capture [up, down] · 6 crashes [[episode, peak month idx, trough month idx, fund, index, category, months to recover]]
#  7 rolling 3Y [n, share negative, worst, best, median, share beating category] · 8 fund house [top half, of]
#  9 capacity [now, share, rank, of, g1, g2, g5, fast, (doubled year, quartile before, after)]
# 10 manager record [from month idx, lead began before our data, fund, category, years, lead changes in 10 years, schemes run]
# 11 own ranking when the pipeline has none: [ranks [[rank, of]|None]*6, quartiles*6, medians*6]
SIG_FIELDS = ["verdict", "reasons", "steady", "size_flag", "outflow", "capture", "crashes", "rolling3", "house",
              "capacity", "manager_record", "own_rank"]


def compute(data, full=False):
    """data["sig"] for the page. full=True also returns the manager details the Excel needs: (sig, extra)."""
    S = Signals(data)
    S._twins = {}
    for x in S.rows: S._twins.setdefault((x[1], x[2]), []).append(x)
    rows, steady, sid_of, extra = {}, [], {}, {}
    for r in S.rows:
        if not wanted(S, r): continue
        f = S.cmp(r)
        v = S.verdict(f)
        stk = f["key"] + "|" + (f["plan"] or "") + ("|" + str(r[0]) if f["pushed"] else "")
        if stk not in sid_of:
            sid_of[stk] = len(steady); st = S.steady(f); st["k"] = stk; steady.append(st)
        cap = S.capacity(r); mg = S.manager(r); cp = S.capture(r); ro = S.rolling3(r)
        o = [v[0], v[1], sid_of[stk], S.size_flag(f, r[26]), R4(S.outflow(r)),
             [R4(x) for x in cp] if cp else None,
             [[R4(y) for y in e] for e in S.crashes(r)],
             [R4(x) for x in ro] if ro else None,
             S.house_strength(r), None, None, None]
        if cap:
            o[9] = [R4(cap["now"]), R4(cap["share"]), cap["rank"], cap["of"], R4(cap["g1"]), R4(cap["g2"]), R4(cap["g5"]), 1 if cap["fast"] else 0]
            if cap.get("doubled"): o[9] += [cap["doubled"][0], R4(cap["doubled"][1]), R4(cap["doubled"][2])]
        if mg:
            rec = mg.get("rec")
            o[10] = ([R4(x) for x in rec] if rec else [None, None, None, None, None]) + [mg["ch"], mg["sc"]]
            if full: extra[r[0]] = dict(lead=mg["n"], since=mg["s"], mo=mg["mo"], team=mg["t"])
        if not f["pipe"]:
            o[11] = [[[x["rank"], x["of"]] if x else None for x in f["rank"]], f["q"], [R4(x) for x in f["med"]]]
        while o and o[-1] is None: o.pop()
        rows[r[0]] = o
    sig = {"v": 2, "fields": SIG_FIELDS, "ep": [e[0] for e in EPISODES], "why": WHY, "rows": rows, "steady": steady}
    return (sig, extra) if full else sig
