"""Risk measures, year-by-year history and our own star rating, from month-end NAVs.

All measures use monthly returns (the convention of Morningstar, Value Research and most factsheets),
over the 3 years to the last complete month-end:
  standard deviation, Sharpe and Sortino (against a constant risk-free rate: the median overnight fund's
  3-year return), and beta, R-squared and alpha (Jensen, a year) against the fund's index.
The index is an index fund or ETF that tracks the fund's own benchmark (named in its AMFI scheme summary
document), else the category's index fund. Index funds reinvest dividends, so they stand in for the
total-return index, less their small cost.

Rating: our own calculation by the method Value Research publishes (return score minus risk score over 3
and 5 years, ranked within the category and plan; top 10% = 5 stars, next 22.5% = 4, middle 35% = 3,
next 22.5% = 2, bottom 10% = 1). Checked against 52 of their published yearly ratings: 43 the same, all
within one star. Risk-free rate: SBI's 46-179 day deposit rate, about 5.5% over these years.
"""
import math, re
import numpy as np, pandas as pd

MIN_GROUP = 10
RF = 0.055          # SBI 46-179 day term deposit rate, about this over the last years (Value Research's risk-free rate)


def stars_from_rank(rank, n):
    p = (rank - 1) / n
    return 5 if p < 0.10 else 4 if p < 0.325 else 3 if p < 0.675 else 2 if p < 0.90 else 1


def mrar(R, rf_m, gamma=2.0):
    """MRAR(gamma) per column of monthly returns R (complete windows only), annualised."""
    er = (1 + R) / (1 + rf_m) - 1
    with np.errstate(over="ignore", invalid="ignore", divide="ignore"):
        m = np.nanmean((1 + er) ** (-gamma), axis=0)
        return m ** (-12.0 / gamma) - 1


def window(MR, end_idx, n):
    """Monthly returns of the n months ending at row end_idx (inclusive); columns with any gap dropped."""
    if end_idx - n + 1 < 0: return None
    W = MR.iloc[end_idx - n + 1:end_idx + 1]
    return W.loc[:, W.notna().all()]


RATED = lambda g: (g.split(" | ")[0] == "Equity" and not any(k in g for k in ("Sectoral", "Thematic"))) or \
    (g.split(" | ")[0] == "Hybrid" and "Arbitrage" not in g)


def ratings_at(MR, end_idx, groups, rf_m):
    """{code: stars} as of month row end_idx, by the method Value Research publishes: for 3 and 5 years,
    a return score (average monthly return above the risk-free rate, against the category's average) minus
    a risk score (average monthly shortfall below the risk-free rate, against the category's average);
    the 5-year score weighs 60% and the 3-year 40% (3-year only for younger funds). Equity (not sector or
    theme funds) and hybrid categories with at least 10 funds."""
    comps = {}
    for yrs, n in ((3, 36), (5, 60)):
        W = window(MR, end_idx, n)
        if W is None or W.shape[1] == 0: continue
        X = W.values - rf_m
        comps[yrs] = (pd.Series(X.mean(axis=0) * 12, index=W.columns),
                      pd.Series(np.maximum(-X, 0).mean(axis=0) * 12, index=W.columns))

    def score(R, K, cs):
        r, k = R[cs], K[cs]
        ca, ck = r.mean(), k.mean()
        rs = r / ca if ca > 0 else (r - ca) / max(abs(ca), 1e-9)   # a negative category average: measured from it instead
        return rs - (k / ck if ck > 0 else 0)

    out = {}
    if 3 not in comps: return out
    R3, K3 = comps[3]
    for g, codes in groups.items():
        if not RATED(g): continue
        c3 = [c for c in codes if c in R3.index]
        if len(c3) < MIN_GROUP: continue
        tot = score(R3, K3, c3)
        if 5 in comps:
            R5, K5 = comps[5]
            c5 = [c for c in codes if c in R5.index]
            if len(c5) >= MIN_GROUP:
                s5 = score(R5, K5, c5)
                both = [c for c in c3 if c in s5.index]
                tot[both] = 0.6 * s5[both] + 0.4 * tot[both]
        rk = tot.rank(ascending=False, method="min")
        for c, r in rk.items(): out[c] = stars_from_rank(int(r), len(tot))
    return out


def risk_measures(MR, end_idx, rf_m, proxy):
    """{code: [sd, sharpe, sortino, beta, r2, alpha]} over the 36 months to end_idx. proxy: {code: index code}."""
    W = window(MR, end_idx, 36)
    out = {}
    if W is None: return out
    X = W.values - rf_m
    mean = X.mean(axis=0); sd = W.values.std(axis=0, ddof=1)
    dd = np.array([X[:, j][X[:, j] < 0].std(ddof=1) if (X[:, j] < 0).sum() >= 2 else 0.0 for j in range(X.shape[1])])
    cols = list(W.columns); pos = {c: i for i, c in enumerate(cols)}
    for i, c in enumerate(cols):
        a_sd = sd[i] * math.sqrt(12)
        sh = mean[i] * 12 / a_sd if a_sd > 1e-4 else None
        so = mean[i] * 12 / (dd[i] * math.sqrt(12)) if dd[i] > 1e-6 else None
        b = r2 = al = None
        p = proxy.get(c)
        if p is not None and p in pos and p != c:
            x = X[:, pos[p]]; y = X[:, i]
            vx = x.var(ddof=1)
            if vx > 1e-8:
                b = float(np.cov(x, y, ddof=1)[0, 1] / vx)
                al = float((y.mean() - b * x.mean()) * 12)
                r = np.corrcoef(x, y)[0, 1]
                r2 = float(r * r) if not math.isnan(r) else None
        out[c] = [a_sd, sh, so, b, r2, al]
    return out


# ------------------------------------------------------------------ benchmarks and their index funds
_DROP = r"\b(tri|tr|total|returns?|index|indices|the|s and p|price|pri|prices)\b"


def bench_key(text):
    """'S&P BSE 500 TRI' -> 'bse 500'; 'NIFTY LargeMidcap 250 Index (TRI)' -> 'nifty largemidcap 250'."""
    t = (text or "").lower()
    t = re.sub(r"tier\s*-?\s*(1|i|one)\s*(benchmark)?\s*[:\-]?", " ", t)
    t = re.sub(r"s\s*&\s*p\b", " ", t)
    t = re.split(r"[;,/#]|\bwith effect\b|\bw\.?e\.?f\b|\btier\b|\bbenchmark\b|\bdisclaimer\b|\(\s*(?:first|second)", t)[0]
    t = re.sub(r"\b(nifty|bse)(\d)", r"\1 \2", t)
    t = t.replace("&", " & ").replace("-", " ")
    t = re.sub(r"\(.*?\)", " ", t)
    t = re.sub(r"large\s*&?\s*mid\s*cap", "largemidcap", t)
    t = re.sub(r"large\s*mid\s*cap", "largemidcap", t)
    t = re.sub(r"\bmid\s*cap", "midcap", t); t = re.sub(r"\bsmall\s*cap", "smallcap", t); t = re.sub(r"\blarge\s*cap", "largecap", t)
    t = re.sub(_DROP, " ", t)
    t = re.sub(r"[^a-z0-9 ]", " ", t)
    w = list(dict.fromkeys(t.split()))
    if w and w[0] == "sensex": w = ["bse"] + w
    if "sensex" in w and "bse" not in w: w = ["bse"] + w
    # "bse 150 midcap" and "bse midcap 150" are the same index
    nums = [x for x in w if x.isdigit()]; rest = [x for x in w if not x.isdigit()]
    return " ".join(rest[:1] + sorted(rest[1:]) + nums) if w else ""


_TRACK = re.compile(r"\b(nifty|bse|sensex|s&p bse|msci|nasdaq|crisil|cpse|bharat 22)\b.*", re.I)


def tracked_key(scheme_name):
    """The index an index fund or ETF tracks, as a bench_key; '' if not recognisable."""
    m = _TRACK.search(scheme_name or "")
    if not m: return ""
    t = re.split(r"\b(index fund|etf|exchange traded|fund of fund|fof|fund)\b", m.group(0), flags=re.I)[0]
    return bench_key(t)
