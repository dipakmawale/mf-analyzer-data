"""Builds the 'India MF Analyzer - Simple' workbook from the pipeline results (v4.2 layout: fund size, managers,
rating, 10-year History table and chart, and Risk measures, as on the page)."""
import math, re, datetime as dt
import numpy as np, pandas as pd
from openpyxl import Workbook
from openpyxl.styles import Font, PatternFill, Alignment, Border, Side
from openpyxl.utils import get_column_letter as L
from openpyxl.worksheet.datavalidation import DataValidation
from openpyxl.chart import LineChart, BarChart, Reference, Series
from openpyxl.chart.label import DataLabelList
from openpyxl.chart.marker import DataPoint
from openpyxl.formatting.rule import CellIsRule

MON3 = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec']
ROLE = {'p': 'Primary', 'c': 'Co-manager', 'e': 'Equity', 'd': 'Debt', 'o': 'Overseas', 'g': 'Commodities', 'a': 'Arbitrage', '': ''}


def _months(a, b):
    y1, m1, d1 = map(int, a.split('-')); y2, m2, d2 = map(int, b.split('-'))
    return (y2 - y1) * 12 + (m2 - m1) - (1 if d2 < d1 else 0)


def _mon(iso): y, m = iso.split('-')[:2]; return f"{MON3[int(m) - 1]} {y}"
def _qlab(q): y, m = map(int, q.split('-')); return f"{MON3[m - 3]}–{MON3[m - 1]} {y}"
def _qshort(q): y, m = map(int, q.split('-')); return f"{MON3[m - 1]} {str(y)[2:]}"
def _ten(mo):
    if mo is None or mo < 0: return ''
    y, m = divmod(mo, 12)
    return (f"{y} {'yr' if y == 1 else 'yrs'}" + (f" {m} mo" if m else '')) if y else f"{m or 1} mo"
def _pct(v): return '–' if v is None else ('+' if v > 0 else '') + f"{v * 100:.1f}%"
def _inr(n):
    """1,10,925: Indian digit grouping."""
    s = str(abs(int(n))); head, tail = s[:-3], s[-3:]
    while len(head) > 2: tail = head[-2:] + ',' + tail; head = head[:-2]
    return ('-' if n < 0 else '') + (head + ',' + tail if head else tail)
def _cr(v):
    if v is None: return '–'
    return '₹' + (_inr(round(v)) if v >= 100 else f"{v:.0f}" if v >= 10 else f"{v:.1f}") + ' Cr'


def _lead_on(ch, day):
    """Same as mfpipe.lead_on: who was lead on ISO date `day` (chain newest first)."""
    for i, (n, start, end, f, l) in enumerate(ch):
        lo = start or (f + "-01" if f else None)
        if not lo or day < lo: continue
        if i == 0 or (end and day < end) or (not end and l and day <= l + "-31"): return n
    return None



def _signals_sheets(wb, ctx, F, NAVY, AMBER, MUTED):
    """v4.5: the verdict and fund factors (computed once in signals.py) for every plan, and each category's steady
    performers. Returns the number of rows in Fund_Signals (for the Analyzer lookups)."""
    S, X, D = ctx.get("SIG"), ctx.get("SIG_EXTRA") or {}, ctx.get("DATA")
    if not S or not D: return 0, {}
    import signals as SG
    dc = D["dict"]; by = {r[0]: r for r in D["rows"]}; M = D["months"]; EP = S["ep"]
    HF = PatternFill('solid', fgColor=NAVY)
    ws = wb.create_sheet('Fund_Signals')
    hdr = ['AMFI Code', 'Fund', 'Plan / Option', 'Category', 'Verdict', 'Why', '3Y Quartile', '5Y Quartile', 'Beats Category (rolling 1Y)',
           'Alpha (3Y, a year)', 'Fund Size (₹ Cr)', 'Size Flag', 'Money Taken Out (1Y)', 'Share of Category Assets', 'Size Rank in Category',
           'Funds in Category', 'Size Change 1Y', 'Size Change 2Y', 'Size Change 5Y', 'Growing Fast on New Money', 'Doubled In',
           'Avg Quartile Before Doubling', 'Avg Quartile After', 'Up Capture (3Y)', 'Down Capture (3Y)', 'Rolling 3Y: Periods', 'Rolling 3Y: % Negative',
           'Rolling 3Y: Worst', 'Rolling 3Y: Median', 'Rolling 3Y: Best', 'Rolling 3Y: % Beating Category']
    for e in EP: hdr += [f'{e}: Fund', f'{e}: Index', f'{e}: Category', f'{e}: Months to Recover']
    hdr += ['Lead Manager', 'Lead Since', 'Record From', 'Record: Fund CAGR', 'Record: Category CAGR', 'Record Years', 'Lead Began Before Our Data',
            'Lead Changes (10 yrs)', 'Schemes Run by Lead', 'Fund House: Funds in Top Half (3Y)', 'Fund House: Funds Counted', 'Steady Performer Rank', 'Steady List Size']
    ws.append(hdr)
    pct, pct0 = set(), set()
    for i, h in enumerate(hdr, 1):
        if any(k in h for k in ('Alpha', 'Money Taken', 'Share of', 'Size Change', 'Worst', 'Median', 'Best', ': Fund', ': Index', ': Category', 'CAGR')): pct.add(i)
        if any(k in h for k in ('Beats Category', '% Negative', '% Beating')): pct0.add(i)
    ns = 0
    for code, o in S["rows"].items():
        r = by.get(int(code))
        if r is None: continue
        o = list(o) + [None] * (12 - len(o))
        own = o[11]
        q = own[1] if own else (r[16] or [None] * 6)
        st = S["steady"][o[2]]
        srank = (st["l"].index(r[0]) + 1) if r[0] in st["l"] else None
        ca = (o[9] or []) + [None] * 11
        ro = o[7] or [None] * 6
        cr = {e[0]: e for e in (o[6] or [])}
        mg = o[10] or [None] * 7
        x = X.get(r[0]) or X.get(str(r[0])) or {}
        row = [r[0], r[2], r[3], dc["group"][r[7]].split(" | ")[1], o[0], "; ".join(SG.why_text(w) for w in o[1]), q[4], q[5], r[22],
               r[31][5] if r[31] else None, ca[0], {"small": "Very small", "large": "Very large"}.get(o[3]), o[4], ca[1], ca[2], ca[3], ca[4], ca[5], ca[6],
               ("Yes" if ca[7] else "No") if o[9] else None, ca[8], ca[9], ca[10],
               (o[5] or [None, None])[0], (o[5] or [None, None])[1], ro[0], ro[1], ro[2], ro[4], ro[3], ro[5]]
        for e in range(len(EP)):
            c = cr.get(e); row += [c[3], c[4], c[5], c[6]] if c else [None] * 4
        row += [x.get("lead"), x.get("since"), M[int(mg[0])] if mg[0] is not None else None, mg[2], mg[3], mg[4],
                ("Yes" if mg[1] else "No") if mg[0] is not None else None, mg[5], mg[6],
                (o[8] or [None, None])[0], (o[8] or [None, None])[1], srank, len(st["l"])]
        ws.append(row); ns += 1
    for c in ws[1]: c.font = F(bold=True, size=9, color='FFFFFF'); c.fill = HF; c.alignment = Alignment(wrap_text=True, vertical='center')
    for j in range(1, len(hdr) + 1):
        fmt = '0.0%' if j in pct else '0%' if j in pct0 else '0.00' if hdr[j - 1].startswith(('Up Capture', 'Down Capture', 'Avg Quartile', 'Record Years')) else '#,##0' if 'Fund Size' in hdr[j - 1] else None
        if fmt:
            for rr in range(2, ns + 2): ws.cell(rr, j).number_format = fmt
        ws.column_dimensions[L(j)].width = {2: 40, 3: 50, 4: 26, 6: 70}.get(j, 12)
    for row in ws.iter_rows(min_row=2, max_row=ns + 1):
        for c in row: c.font = F(size=9)
    ws.row_dimensions[1].height = 48; ws.freeze_panes = 'C2'; ws.auto_filter.ref = f"A1:{L(len(hdr))}{ns + 1}"
    ws.sheet_properties.tabColor = AMBER
    # steady performers by category and plan
    sp = wb.create_sheet('Steady_Performers')
    sp.append(['Category', 'Plan', 'Rank', 'Fund', 'AMFI Code', '3Y Return', '5Y Return', '3Y Rank', '5Y Rank', 'Beats Category', 'Rating', 'Fund Size (₹ Cr)'])
    n2 = 0
    ACO = {"Equity": 0, "Hybrid": 1, "Index Fund": 2, "ETF": 3, "Debt": 4}
    order = sorted(S["steady"], key=lambda st: (ACO.get(st["k"].split("|")[0], 9), st["k"].split("|")[1], st["k"].split("|")[2] if len(st["k"].split("|")) > 2 else ""))
    for st in order:
        parts = st["k"].split("|")
        if len(parts) > 3 or not st["l"]: continue      # lists that include one extra single-plan fund repeat their category's list
        for i, c in enumerate(st["l"][:10], 1):
            r = by.get(c)
            if r is None: continue
            o2 = S["rows"].get(c) or S["rows"].get(str(c)) or []
            ca_now = o2[9][0] if len(o2) > 9 and o2[9] else None
            sp.append([parts[1], parts[2] or 'ETF', i, r[2], r[0], r[11][4], r[11][5],
                       f"{r[14][4]}/{r[15][4]}" if r[14][4] is not None else None, f"{r[14][5]}/{r[15][5]}" if r[14][5] is not None else None,
                       r[22], r[30], ca_now]); n2 += 1
    for c in sp[1]: c.font = F(bold=True, size=9, color='FFFFFF'); c.fill = HF; c.alignment = Alignment(wrap_text=True, vertical='center')
    for rr in range(2, n2 + 2):
        for j, fmt in ((6, '0.0%'), (7, '0.0%'), (10, '0%'), (12, '#,##0')): sp.cell(rr, j).number_format = fmt
        for c in sp[rr]: c.font = F(size=9)
    for j, w in enumerate([28, 10, 6, 44, 10, 10, 10, 9, 9, 10, 8, 12], 1): sp.column_dimensions[L(j)].width = w
    sp.freeze_panes = 'D2'; sp.auto_filter.ref = f"A1:L{n2 + 1}"; sp.sheet_properties.tabColor = AMBER
    sp.append([]); sp.append(['Steady performers pass every check: top half over 3 and 5 years (3 years where fewer than 5 funds have 5), ahead of the category in '
                              '60%+ of one-year periods, rated 4 or 5 stars where the category is rated, a worst fall no deeper than the category\'s middle fund, '
                              'fund size ₹1,000 Cr or more without being very large or growing very fast on new money. Ranked by 5-year rank, 3-year rank, '
                              'consistency, Sortino and worst fall. Top 10 per category shown. Not a recommendation.'])
    sp.cell(sp.max_row, 1).font = F(size=8, color=MUTED)
    return ns, {h: L(i) for i, h in enumerate(hdr, 1)}


def build_excel(ctx, out):
    M = ctx["M"].copy(); T = ctx["T"]
    CYC = ctx["cy_cols"]; CYL = ctx["cy_labels"]
    H, R, SZ, MG, IXM = ctx.get("H"), ctx.get("R"), ctx.get("size"), ctx.get("mgr"), ctx.get("IXM")
    NAVY='0B1F3A'; AMBER='F5A623'; GREY='F4F6F9'; LINE='D9DEE7'; MUTED='6B7280'; RUST='A8432A'; Q2='5B6E8C'; Q3='DCE2EA'
    F=lambda **k: Font(name='Arial',**k)
    def nz(v):
        if v is None or v is pd.NaT: return None
        if isinstance(v,(float,np.floating)):
            v=float(v); return None if math.isnan(v) or math.isinf(v) else v
        if isinstance(v,np.integer): return int(v)
        return v
    M['code']=M.index; M.index.name=None
    M['sidn']=M['sid'].map(lambda s: int(str(s)[1:]))
    pord={'Direct':0,'Regular':1}
    M=M.sort_values(['fund_house','sid','plan','option','code'],key=lambda s: s.map(pord).fillna(2) if s.name=='plan' else (s.astype(str).str.upper() if s.name in('fund_house','sid','option') else s))
    M['plan_disp']=M['plan_name']
    d=M.duplicated(['sid','plan_disp'],keep=False); M.loc[d,'plan_disp']=M.loc[d,'plan_disp']+' ['+M.loc[d,'code'].astype(str)+']'
    peer_set = set(M.code[M.is_growth & ~M.stale & ~M.segregated])

    # ---------- month-end prices over 10 years (as on the page): growth plans and index funds 10 years, others 5
    ML = ctx.get("ML")
    if ML is None: ML = ctx["me"]
    ML = ML.iloc[-121:]
    MLd = ML.ffill(limit=2).where(ML.index.values[:, None] <= ML.apply(lambda c: c.last_valid_index()).values[None, :])
    months = list(MLd.index[:-1]) + [T]
    NMO = len(months)
    full = set(M.code[M.is_growth & ~M.stale]) | set(int(c) for c in M.proxy_code.dropna())
    five = max(0, NMO - 61)
    MRd = MLd.pct_change(fill_method=None)
    catp = {}
    for g, dg in M[M.is_growth & ~M.stale & ~M.segregated].groupby('group'):
        cols_ = [c for c in dg.code if c in MRd.columns]
        med = MRd[cols_].median(axis=1, skipna=True); med[MRd[cols_].notna().sum(axis=1) < 3] = np.nan
        st = med.first_valid_index()
        if st is None: continue
        cp = (1 + med.fillna(0)).cumprod(); i = list(MLd.index).index(st); cp.iloc[:max(0, i - 1)] = np.nan
        catp[g] = cp

    # ---------- per-plan extras: rating, risk, fund size, managers, history
    have = set(R["have"]) if R else set()
    import indices
    M['index_key'] = [('IDX:' + n) if isinstance(n, str) and n in have else None for n in M.get('index_name', pd.Series(index=M.index))]
    RK = R["risk"] if R else {}
    for j, k in enumerate(['r_sd', 'r_sharpe', 'r_sortino', 'r_beta', 'r_r2', 'r_alpha']):
        M[k] = [nz((RK.get(c) or [None] * 6)[j]) for c in M.code]
    # fund size (scheme level)
    q = SZ["q"] if SZ and SZ.get("sz") else []
    def size_of(sid):
        v = SZ["sz"].get(sid) if q else None
        if not v or v[-1] is None: return None
        n, now = len(v), v[-1]
        ch = lambda k: (now / v[n - 1 - k] - 1) if n - 1 - k >= 0 and v[n - 1 - k] else None
        return dict(now=now, v=v, y1=ch(4), y5=ch(20), split=(SZ.get("split") or {}).get(sid))
    sizes = {s: size_of(s) for s in M.sidn.unique()}
    M['corpus'] = M.sidn.map(lambda s: sizes[s]['now'] if sizes[s] else None)
    M['corpus_1y'] = M.sidn.map(lambda s: sizes[s]['y1'] if sizes[s] else None)
    M['corpus_5y'] = M.sidn.map(lambda s: sizes[s]['y5'] if sizes[s] else None)
    # managers (as the page's MFX.mgr)
    asof = f"{T:%Y-%m-%d}"; m0 = f"{months[0]:%Y-%m-%d}"
    launch = M[M.slaunch.map(lambda x: isinstance(x, str))].groupby('sidn').slaunch.min().to_dict()
    def mgr_of(sid):
        lst = (MG or {}).get("mg", {}).get(sid) if MG else None
        if not lst: return None
        fm = [dict(n=n, r=r, s=s, mo=_months(s, asof) if s else None, role=ROLE.get(r, '')) for n, r, s in lst]
        lead = fm[0]; Ls = launch.get(sid)
        main = [f for f in fm if f['s'] and f['r'] not in ('o', 'g', 'a') and (f['r'] != 'd' or lead['r'] == 'd')]
        first = min(main, key=lambda f: f['s']) if main else (lead if lead['s'] else None)
        since = first['s'] if first else None
        after = (_months(Ls, since) > 6 if Ls else since > m0) if since else False
        mo = _months(since, asof) if since else None
        return dict(lead=lead, others=fm[1:], since=since, mo=mo, new=bool(after and mo is not None and mo < 12), all=fm)
    mgrs = {s: mgr_of(s) for s in M.sidn.unique()}
    M['mgr_lead'] = M.sidn.map(lambda s: mgrs[s]['lead']['n'] if mgrs[s] else None)
    M['mgr_since'] = M.sidn.map(lambda s: dt.date.fromisoformat(mgrs[s]['lead']['s']) if mgrs[s] and mgrs[s]['lead']['s'] else None)
    M['mgr_years'] = M.sidn.map(lambda s: round(mgrs[s]['lead']['mo'] / 12, 1) if mgrs[s] and mgrs[s]['lead']['mo'] is not None else None)
    M['mgr_team'] = M.sidn.map(lambda s: len(mgrs[s]['all']) if mgrs[s] else None)
    M['mgr_new'] = M.sidn.map(lambda s: ('Yes' if mgrs[s]['new'] else 'No') if mgrs[s] else None)
    M['mgr_others'] = M.sidn.map(lambda s: '; '.join(f"{f['n']}" + (f" ({f['role']})" if f['role'] else '') for f in mgrs[s]['others']) if mgrs[s] and mgrs[s]['others'] else None)
    EVS = (MG or {}).get('ev') or {}
    def last_change(s):
        e = EVS.get(s) or EVS.get(str(s))
        if not e: return None
        d, k, n, ro, was = e[-1]
        return f"{pd.Timestamp(d):%d %b %Y}: " + ({'new lead': f'new lead {n}' + (f' (after {was})' if was else ''), 'joined': f'{n} joined', 'left': f'{n} left'}.get(k) or f'{n} now {ro}')
    M['mgr_change'] = M.sidn.map(last_change)
    def rating_note(r):
        if pd.notna(r.get('rating')): return 'risk-adjusted, 3 & 5 yrs' + (f" · {_mon(H['asof'])}" if H else '')
        if not (r.is_growth or r.option == 'ETF units'): return 'shown for Growth plans'
        g = str(r.group)
        return 'needs 3 years and 10 peers' if g.split(' | ')[0] in ('Equity', 'Hybrid') and not any(k in g for k in ('Sectoral', 'Thematic', 'Arbitrage')) else 'equity and hybrid funds only'
    M['rating_note'] = [rating_note(r) for _, r in M.iterrows()]
    M['size_sub'] = [(f"{_pct(sizes[s]['y1'])} in 1 year · " if sizes[s]['y1'] is not None else '') + 'avg ' + _qlab(q[-1]) if sizes[s] else 'Not published yet' for s in M.sidn]
    def mgr_sub(s):
        m = mgrs[s]
        if not m: return ''
        l = m['lead']
        return (f"since {_mon(l['s'])} ({_ten(l['mo'])})" if l['s'] else 'start date not filed') + (' · New manager' if m['new'] else '')
    M['mgr_sub'] = M.sidn.map(mgr_sub)

    wb=Workbook()
    # ---------- Data sheet
    wd=wb.active; wd.title='Master_Data'
    cols=['code','sid','fund_house','scheme','plan_disp','plan','option','hsub','group','nav_T','proxy_code','proxy_name']
    P=['1M','3M','6M','1Y','3Y','5Y']
    for p in P: cols+=[p,f'{p}_cat_med',f'{p}_proxy',f'{p}_rank',f'{p}_n']
    for p in CYC: cols+=[p,f'{p}_cat_med']
    cols+=['vol','mdd','sharpe','roll_beat','gap3Y','3Y_q',
           'rating','r_sd','r_sharpe','r_beta','r_r2','r_sortino','r_alpha',
           'corpus','corpus_1y','corpus_5y','mgr_lead','mgr_since','mgr_years','mgr_team','mgr_new','mgr_others','mgr_change',
           'sidn','index_key','rating_note','size_sub','mgr_sub']
    wd.append(cols)
    for _,r in M.iterrows():
        row=[]
        for k in cols:
            v=nz(r[k])
            if k in('proxy_code','rating','mgr_team') and v is not None: v=int(v)
            if k.endswith(('_rank','_n','_q')) and v is not None: v=int(v)
            row.append(v)
        wd.append(row)
    NM=len(M)+1
    C={k:L(i+1) for i,k in enumerate(cols)}
    fi=[]
    for c in M['code']:
        s=MLd[c] if c in MLd.columns else None
        if s is not None and c not in full: s = s.where(np.arange(NMO) >= five)
        fi.append(int(np.argmax(s.notna().values))+1 if s is not None and s.notna().any() else 1)
    fcol=len(cols)+1; wd.cell(1,fcol,'firstidx'); C['firstidx']=L(fcol)
    for i,v in enumerate(fi,2): wd.cell(i,fcol,v)
    # ---------- NAV sheet (hidden): month-end NAVs, 10 years for growth plans and index funds; category indices below
    wn=wb.create_sheet('NAV_History')
    wn.append(['code']+[m.date() for m in months])
    for c in M['code']:
        s=MLd[c] if c in MLd.columns else pd.Series(index=MLd.index,dtype=float)
        vals=s.values.copy()
        if c not in full: vals[:five]=np.nan
        wn.append([int(c)]+[round(float(v),4) if pd.notna(v) else None for v in vals])
    for n in sorted(have):
        s=IXM[n].reindex(MLd.index)
        wn.append(['IDX:'+n]+[round(float(v),2) if pd.notna(v) else None for v in s.values])
    NN=wn.max_row; LC=L(NMO+1)
    wc=wb.create_sheet('Cat'); wc.append(['group']+[m.date() for m in months])
    for g in sorted(catp): wc.append([g]+[round(float(v),6) if pd.notna(v) else None for v in catp[g].values])
    NC=len(catp)+1
    # ---------- Peers (top 10 per group by 3Y, else 1Y)
    wpe=wb.create_sheet('Peers'); wpe.append(['group','scheme','return','basis'])
    peer=M[M.is_growth & ~M.stale & ~M.segregated]
    for g,dg in sorted(peer.groupby('group'),key=lambda x:x[0]):
        key='3Y' if dg['3Y'].notna().sum()>=3 else '1Y'
        top=dg.dropna(subset=[key]).sort_values(key,ascending=False).head(10)
        for _,r in top.iterrows(): wpe.append([g,r.scheme[:45],float(r[key]),key])
    NP=wpe.max_row
    # ---------- History (hidden): the page's History table for each growth plan
    labels = H["labels"] if H else []
    wh=wb.create_sheet('Hist')
    HK=['ret','rank','n','stars','nav','idx','med','corpus','lead']
    PL=(MG or {}).get("pl") or {}
    ldays=[f"{l[:4]}-12-31" for l in labels[:-1]]+[f"{T:%Y-%m-%d}"]
    wh.append(['code']+[f'{k} {l}' for k in HK for l in labels])
    yq = SZ.get("yq") if SZ else None
    def corpus_years(sid):
        ys = SZ["y"].get(sid) if SZ else None
        if not ys or not yq: return [None]*len(labels)
        want = [f"{l[:4]}-12" for l in labels[:-1]] + [yq[-1]]
        return [ys[yq.index(w)] if w in yq else None for w in want]
    if H:
        for _,r in M[M.code.isin(peer_set)].iterrows():
            c=r.code; g=r.group
            inm = r['index_name'] if 'index_name' in r.index else None
            ix = H["idx"].get(inm) if isinstance(inm,str) and inm in have else None
            if ix is None and pd.notna(r.proxy_code) and int(r.proxy_code) in peer_set:
                ix=[nz(x) for x in H["RET"].loc[int(r.proxy_code)].values]
            row=[int(c)]+[nz(x) for x in H["RET"].loc[c].values]+[nz(x) for x in H["RANK"].loc[c].values]+list(H["n"].get(g) or [None]*len(labels)) \
                +[nz(x) for x in H["STARS"].loc[c].values]+[nz(x) for x in H["NAV"].loc[c].values]+list(ix or [None]*len(labels)) \
                +list(H["med"].get(g) or [None]*len(labels))+corpus_years(r.sidn) \
                +([_lead_on(PL[r.sidn], d) for d in ldays] if r.sidn in PL else [None]*len(labels))
            nl=len(labels)
            for b_ in (1,2,3):                       # rank, funds ranked, stars: whole numbers
                for j in range(nl):
                    v=row[1+b_*nl+j]
                    if v is not None and v==v: row[1+b_*nl+j]=int(v)
            wh.append(row)
    NH=wh.max_row
    # ---------- Risk (hidden): fund, index and category
    wr=wb.create_sheet('Risk')
    wr.append(['code','sd','sharpe','sortino','beta','r2','alpha','i_sd','i_sharpe','i_sortino','c_sd','c_sharpe','c_sortino','c_beta','c_r2','c_alpha','note'])
    if R:
        for _,r in M.iterrows():
            c=r.code; v=RK.get(c)
            if not v: continue
            ik=None; note='No index is available for this fund.'
            b=R["bench"].get(r.sidn)
            if isinstance(r.index_key,str):
                n=r.index_key[4:]; ik=R["idx_risk"].get(n); note=f"Index: {indices.SHOW.get(n,n)}, the category's index."
            elif pd.notna(r.proxy_code) and int(r.proxy_code)!=c:
                ik=RK.get(int(r.proxy_code))
                nm=str(r.proxy_name or '')
                for cut in (' - Direct Plan',' - Growth','- Direct Plan'): nm=nm.split(cut)[0]
                note=f"Index: {nm.strip()}" + (f", an index fund standing in for the fund's benchmark, {b}." if b else ", the category's index fund.")
            elif b: note=f"No index is available for this fund (benchmark: {b})."
            cat=(R["cat"].get(r.group) or [None]*6)
            wr.append([int(c)]+[nz(x) for x in v]+[nz(x) for x in (ik or [None]*3)[:3]]+[nz(x) for x in cat]
                      +[note+' Category = the middle fund (median) of the funds in the same category and plan.'])
    NR=wr.max_row
    # ---------- Sizes (hidden, by scheme): 21 quarters and the page's lines
    wz=wb.create_sheet('Sizes'); wz.append(['sid']+q+['line','split'])
    for s,z in sizes.items():
        if not z: continue
        line=f"{_cr(z['now'])} average in {_qlab(q[-1])}"+(f" · {_pct(z['y1'])} in 1 year" if z['y1'] is not None else '')+(f" · {_pct(z['y5'])} in 5 years" if z['y5'] is not None else '')
        sp=''
        if z['split']:
            mk,fl,i0=z['split']; start=z['v'][i0]
            if start is not None:
                grow=z['now']-start; since='Over 5 years' if i0==0 else 'Since '+_qlab(q[i0])
                sp=(f"{since}, the fund {'grew by' if grow>=0 else 'shrank by'} {_cr(abs(grow))}: about {_cr(abs(mk))}"
                    f"{' from returns and ' if mk>=0 else ' lost to falling prices and '}{_cr(abs(fl))}"
                    f"{' from new money put in.' if fl>=0 else ' taken out by investors.'}")
        wz.append([int(s)]+list(z['v'])+[line,sp])
    NZ=wz.max_row
    # ---------- Managers (hidden, by scheme): up to 6 names with role, start and tenure
    wm=wb.create_sheet('Managers'); wm.append(['sid']+[f'{k}{i+1}' for i in range(6) for k in ('name','role','since','for')]+['earlier'])
    def earlier_text(s):
        ch=PL.get(s) or []
        parts=[]
        for n,a,b,f,l in ch[1:5]:
            fr=_mon(a) if a else (f"by {_mon(f+'-01')}" if f else '')
            to=_mon(b) if b else (f"at least {_mon(l+'-01')}" if l else '')
            parts.append(f"{n} ({fr} – {to})")
        return ('Earlier lead managers: '+'; '.join(parts)+'.') if parts else ''
    PL=(MG or {}).get("pl") or {}
    for s,m in mgrs.items():
        if not m: continue
        row=[int(s)]
        for i,f in enumerate(m['all'][:6]):
            rl=('Lead' if f['role'] in ('Primary','Co-manager','') else 'Lead · '+f['role']) if i==0 else ('Joint lead' if f['r']=='p' else f['role'])
            row+=[f['n'],rl,dt.date.fromisoformat(f['s']) if f['s'] else None,_ten(f['mo']) if f['s'] else 'start date not filed']
        row+=[None]*(25-len(row))+[earlier_text(s)]
        wm.append(row)
    NG=wm.max_row
    # ---------- Lists
    wl=wb.create_sheet('Lists')
    fh=sorted(M.fund_house.unique(),key=str.upper)
    for i,f in enumerate(fh,2): wl.cell(i,1,f)
    sch=M.groupby('sid').agg(fund_house=('fund_house','first'),scheme=('scheme','first')).reset_index()
    sch['disp']=sch['scheme']; dd=sch.duplicated(['fund_house','disp'],keep=False); sch.loc[dd,'disp']+=' ('+sch.loc[dd,'sid']+')'
    sch=sch.sort_values(['fund_house','disp'],key=lambda s:s.str.upper())
    mrow={};mcnt={}
    for i,s_ in enumerate(M['sid'],2): mrow.setdefault(s_,i); mcnt[s_]=mcnt.get(s_,0)+1
    for i,(_,r) in enumerate(sch.iterrows(),2):
        wl.cell(i,3,r.fund_house); wl.cell(i,4,r.disp); wl.cell(i,5,r.sid); wl.cell(i,6,mrow[r.sid]); wl.cell(i,7,mcnt[r.sid])
    NL=len(sch)+1
    # ---------- Calc (hidden helpers)
    k=wb.create_sheet('Calc')
    def V(key,row='Calc!$B$6'): return f"INDEX(Master_Data!${C[key]}:${C[key]},{row})"
    k['A1'],k['B1']='house start',f"=MATCH(Analyzer!$C$4,Lists!$C$2:$C${NL},0)"
    k['A2'],k['B2']='house count',f"=COUNTIF(Lists!$C$2:$C${NL},Analyzer!$C$4)"
    k['A3'],k['B3']='scheme row',f"=IFERROR(B1+MATCH(Analyzer!$C$5,OFFSET(Lists!$D$2,B1-1,0,B2,1),0)-1,B1)"
    k['A4'],k['B4']='master start',f"=INDEX(Lists!$F$2:$F${NL},B3)"
    k['A5'],k['B5']='plan count',f"=INDEX(Lists!$G$2:$G${NL},B3)"
    k['A6'],k['B6']='row',f"=IFERROR(B4+MATCH(Analyzer!$C$6,OFFSET(Master_Data!${C['plan_disp']}$1,B4-1,0,B5,1),0)-1,B4)"
    k['A7'],k['B7']='code',"=INDEX(Master_Data!$A:$A,B6)"
    k['A8'],k['B8']='nav row',f"=MATCH(B7,NAV_History!$A$1:$A${NN},0)"
    k['A9'],k['B9']='cat row',f"=IFERROR(MATCH(INDEX(Master_Data!${C['group']}:${C['group']},B6),Cat!$A$1:$A${NC},0),0)"
    k['A10'],k['B10']='index row',(f"=IFERROR(MATCH({V('index_key')},NAV_History!$A$1:$A${NN},0),IFERROR(IF({V('proxy_code')}=B7,0,"
                                    f"MATCH({V('proxy_code')},NAV_History!$A$1:$A${NN},0)),0))")
    k['A11'],k['B11']='first idx',f"=MAX(1,INDEX(Master_Data!${C['firstidx']}:${C['firstidx']},B6))"
    k['A12'],k['B12']='peer start',f"=IFERROR(MATCH(INDEX(Master_Data!${C['group']}:${C['group']},B6),Peers!$A$1:$A${NP},0),0)"
    k['A13'],k['B13']='index label','=IF(B10=0,"Index",IF(LEFT('+V('index_key')+',4)="IDX:",'+V('proxy_name')+',SUBSTITUTE(SUBSTITUTE('+V('proxy_name')+'," - Direct Plan",""),"- Direct Plan","")))'
    k['A14'],k['B14']='hist row',f"=IFERROR(MATCH(B7,Hist!$A$1:$A${NH},0),0)"
    k['A15'],k['B15']='risk row',f"=IFERROR(MATCH(B7,Risk!$A$1:$A${NR},0),0)"
    k['A16'],k['B16']='size row',f"=IFERROR(MATCH({V('sidn')},Sizes!$A$1:$A${NZ},0),0)"
    k['A17'],k['B17']='manager row',f"=IFERROR(MATCH({V('sidn')},Managers!$A$1:$A${NG},0),0)"
    # monthly helper rows from 20: growth of 10,000 over 10 years (fund, category, index), drawdowns over the last 5
    k['A19'],k['B19'],k['C19'],k['D19'],k['E19'],k['F19']='Month','Fund','Category','=B13','Fund','Category'
    DS=20+max(0,NMO-61)
    for i,m in enumerate(months):
        r=20+i; col=i+2
        k[f'A{r}']=m.date(); k[f'A{r}'].number_format='mmm-yy'
        nav=f"INDEX(NAV_History!$A$1:${LC}${NN},$B$8,{col})"; navb=f"INDEX(NAV_History!$A$1:${LC}${NN},$B$8,$B$11+1)"
        cat=f"INDEX(Cat!$A$1:${LC}${NC},$B$9,{col})"; catb=f"INDEX(Cat!$A$1:${LC}${NC},$B$9,$B$11+1)"
        px=f"INDEX(NAV_History!$A$1:${LC}${NN},$B$10,{col})"; pxb=f"INDEX(NAV_History!$A$1:${LC}${NN},$B$10,$B$11+1)"
        k[f'B{r}']=f"=IF({i+1}<$B$11,NA(),IFERROR(IF(ISNUMBER({nav}),10000*{nav}/{navb},NA()),NA()))"
        k[f'C{r}']=f"=IF(OR($B$9=0,{i+1}<$B$11),NA(),IFERROR(IF(ISNUMBER({cat}),10000*{cat}/{catb},NA()),NA()))"
        k[f'D{r}']=f"=IF(OR($B$10=0,{i+1}<$B$11),NA(),IFERROR(IF(AND(ISNUMBER({px}),ISNUMBER({pxb})),10000*{px}/{pxb},NA()),NA()))"
        if r>=DS:
            k[f'G{r}']=f'=IF(ISNUMBER(B{r}),B{r},"")'; k[f'H{r}']=f'=IF(ISNUMBER(C{r}),C{r},"")'
            k[f'E{r}']=f"=IF(ISNUMBER(G{r}),G{r}/MAX(G${DS}:G{r})-1,NA())"; k[f'F{r}']=f"=IF(ISNUMBER(H{r}),H{r}/MAX(H${DS}:H{r})-1,NA())"
    LM=20+NMO-1
    # trailing return helper
    k['J19'],k['K19'],k['L19'],k['M19']='Period','Fund','Category','Index'
    for i,(lab,p) in enumerate([('1M','1M'),('3M','3M'),('6M','6M'),('1Y','1Y'),('3Y*','3Y'),('5Y*','5Y')]):
        r=20+i; k[f'J{r}']=lab
        for c_,key in [('K',p),('L',f'{p}_cat_med'),('M',f'{p}_proxy')]:
            k[f'{c_}{r}']=f'=IF(ISNUMBER({V(key)}),{V(key)},0)'; k[f'{c_}{r}'].number_format='0.0%'
    # fund size helper (21 quarters)
    k['O19'],k['P19']='Quarter','Fund size (₹ Cr)'
    for i,qq in enumerate(q):
        r=20+i; k[f'O{r}']=_qshort(qq)
        k[f'P{r}']=f'=IF($B$16=0,NA(),IF(ISNUMBER(INDEX(Sizes!${L(i+2)}:${L(i+2)},$B$16)),INDEX(Sizes!${L(i+2)}:${L(i+2)},$B$16),NA()))'
    QL=20+len(q)-1
    # peers helper (10 + this fund)
    k['Q19'],k['R19']='Fund','Return'
    for i in range(10):
        r=20+i
        k[f'Q{r}']=f'=IF($B$12=0,"",IF(INDEX(Peers!$A$1:$A${NP},$B$12+{i})=INDEX(Master_Data!${C["group"]}:${C["group"]},$B$6),INDEX(Peers!$B$1:$B${NP},$B$12+{i}),""))'
        k[f'R{r}']=f'=IF(Q{r}="",0,INDEX(Peers!$C$1:$C${NP},$B$12+{i}))'; k[f'R{r}'].number_format='0.0%'
    k['Q30']='► THIS FUND'
    k['R30']=f'=IFERROR(IF(INDEX(Peers!$D$1:$D${NP},MAX(1,$B$12))="3Y",IF(ISNUMBER({V("3Y")}),{V("3Y")},0),IF(ISNUMBER({V("1Y")}),{V("1Y")},0)),0)'
    k['T19']='Peer basis'; k['T20']=f'=IF($B$12=0,"1Y",INDEX(Peers!$D$1:$D${NP},$B$12))'

    # ---------- Analyzer
    a=wb.create_sheet('Analyzer',0); a.sheet_view.showGridLines=False; a.sheet_view.zoomScale=90
    COLS=[L(i) for i in range(2,16)]                   # B..O: 7 tiles of 2 columns
    a.column_dimensions['A'].width=2
    for c in COLS: a.column_dimensions[c].width=10.3
    a.column_dimensions['B'].width=16
    a.column_dimensions['P'].width=2
    thin=Side(style='thin',color=LINE); hdr=PatternFill('solid',fgColor=NAVY)
    def sect(cell,text): a[cell]=text; a[cell].font=F(bold=True,size=13,color=NAVY)
    def note(cell,text,merge=None,h=None):
        a[cell]=text; a[cell].font=F(size=8,color=MUTED); a[cell].alignment=Alignment(wrap_text=True,vertical='top')
        if merge: a.merge_cells(f'{cell}:{merge}')
        if h: a.row_dimensions[a[cell].row].height=h
    def headrow(r,items,start=2):
        for j,h_ in enumerate(items):
            c=a.cell(r,start+j,h_); c.font=F(bold=True,size=9,color='FFFFFF'); c.fill=hdr; c.alignment=Alignment(horizontal='center' if j else 'left',vertical='center')
    a['B2']='Mutual Fund Analyzer'; a['B2'].font=F(bold=True,size=20,color=NAVY)
    a['L2']=f'NAV data: {T:%d-%b-%Y}'; a['L2'].font=F(size=9,color=MUTED); a['L2'].alignment=Alignment(horizontal='right'); a.merge_cells('L2:O2')
    inp=PatternFill('solid',fgColor='EEF1F5')
    dflt=(M[M.code==118955] if (M.code==118955).any() else M).iloc[0]; dsch=sch[sch.sid==dflt.sid].iloc[0]
    for r,lab,val in [(4,'Fund house',dflt.fund_house),(5,'Scheme',dsch.disp),(6,'Plan',dflt.plan_disp)]:
        a[f'B{r}']=lab; a[f'B{r}'].font=F(size=10,color=MUTED); a[f'B{r}'].alignment=Alignment(vertical='center')
        a.merge_cells(f'C{r}:O{r}'); a[f'C{r}']=val; a[f'C{r}'].font=F(size=11,bold=True,color=NAVY); a[f'C{r}'].fill=inp
        a[f'C{r}'].alignment=Alignment(vertical='center',indent=1)
        for c in COLS[1:]: a[f'{c}{r}'].border=Border(top=thin,bottom=thin,left=thin if c=='C' else None,right=thin if c=='O' else None)
        a.row_dimensions[r].height=22
    dv1=DataValidation(type='list',formula1=f"=Lists!$A$2:$A${len(fh)+1}"); dv2=DataValidation(type='list',formula1="=OFFSET(Lists!$D$2,Calc!$B$1-1,0,Calc!$B$2,1)")
    dv3=DataValidation(type='list',formula1=f"=OFFSET(Master_Data!${C['plan_disp']}$1,Calc!$B$4-1,0,Calc!$B$5,1)")
    for dv,c in [(dv1,'C4'),(dv2,'C5'),(dv3,'C6')]: a.add_data_validation(dv); dv.add(c)
    # KPI tiles: 2 rows x 7 (label, value, small line), as on the page
    size_v=V('corpus')
    tiles=[[('NAV (₹)',f'={V("nav_T")}','#,##0.00',None),('1Y return',f'={V("1Y")}','0.0%;-0.0%',None),('3Y CAGR',f'={V("3Y")}','0.0%;-0.0%',None),
            ('5Y CAGR',f'={V("5Y")}','0.0%;-0.0%',None),
            ('3Y rank',f'=IF(ISNUMBER({V("3Y_rank")}),{V("3Y_rank")}&" / "&{V("3Y_n")},IF(ISNUMBER({V("1Y_rank")}),{V("1Y_rank")}&" / "&{V("1Y_n")}&" (1Y)","–"))',None,None),
            ('Sharpe',f'={V("sharpe")}','0.00',None),('Category',f'={V("hsub")}',None,None)],
           [('Fund Size (Corpus)',f'=IF(ISNUMBER({size_v}),IF({size_v}>=100000,"₹"&TEXT({size_v}/100000,"0.00")&" L Cr","₹"&TEXT({size_v},"#,##0")&" Cr"),"–")',None,f'={V("size_sub")}'),
            ('Fund manager',f'=IF({V("mgr_lead")}="","–",{V("mgr_lead")})',None,f'={V("mgr_sub")}'),
            ('Volatility',f'={V("vol")}','0.0%',None),('Max drawdown',f'={V("mdd")}','0.0%;-0.0%',None),('Beats category*',f'={V("roll_beat")}','0%',None),
            ('Direct vs Regular (3Y)',f'={V("gap3Y")}','+0.00%;-0.00%',None),
            ('Rating',f'=IF(ISNUMBER({V("rating")}),REPT("★",{V("rating")})&REPT("☆",5-{V("rating")}),"Not rated")',None,f'={V("rating_note")}')]]
    tf=PatternFill('solid',fgColor=GREY)
    TXT=('Category','Fund manager','Fund Size (Corpus)','3Y rank')
    for ri,row in enumerate(tiles):
        lr=8+ri*4; vr=lr+1; sr=lr+2
        for ti,(lab,fm,fmt,sub) in enumerate(row):
            c1=L(2+ti*2); c2=L(3+ti*2)
            for rr in (lr,vr,sr): a.merge_cells(f'{c1}{rr}:{c2}{rr}')
            a[f'{c1}{lr}']=lab; a[f'{c1}{lr}'].font=F(size=9,color=MUTED); a[f'{c1}{lr}'].alignment=Alignment(horizontal='center',vertical='bottom')
            body=fm[1:]
            a[f'{c1}{vr}']=(f'=IFERROR(IF(ISNUMBER({body}),{body},"–"),"–")' if fmt else f'=IF({body}="","–",{body})')
            small=lab in ('Category','Fund manager')
            a[f'{c1}{vr}'].font=F(size=10 if small else 13 if lab in ('Fund Size (Corpus)','Rating','3Y rank') else 16,bold=True,color=AMBER if lab=='Rating' else NAVY)
            a[f'{c1}{vr}'].alignment=Alignment(horizontal='center',vertical='center',wrap_text=True,shrink_to_fit=small)
            if fmt: a[f'{c1}{vr}'].number_format=fmt
            if sub: a[f'{c1}{sr}']=sub; a[f'{c1}{sr}'].font=F(size=7,color=MUTED); a[f'{c1}{sr}'].alignment=Alignment(horizontal='center',vertical='top',wrap_text=True,shrink_to_fit=True)
            for c in (c1,c2):
                for rr in (lr,vr,sr): a[f'{c}{rr}'].fill=tf
        a.row_dimensions[lr].height=18; a.row_dimensions[vr].height=30; a.row_dimensions[sr].height=22
    for cell in ['D9','F9','H9','H13']:
        a.conditional_formatting.add(cell,CellIsRule(operator='lessThan',formula=['0'],font=Font(name='Arial',bold=True,size=16,color=RUST)))
    # returns table
    r0=17
    headrow(r0,['Period','Fund','Category','Index','Rank','Quartile'])
    for i,(lab,p) in enumerate([('1 month','1M'),('3 months','3M'),('6 months','6M'),('1 year','1Y'),('3 years*','3Y'),('5 years*','5Y')]):
        r=r0+1+i; a[f'B{r}']=lab
        a[f'C{r}']=f'=IF(ISNUMBER({V(p)}),{V(p)},"–")'
        a[f'D{r}']=f'=IF(ISNUMBER({V(p+"_cat_med")}),{V(p+"_cat_med")},"–")'
        a[f'E{r}']=f'=IF(ISNUMBER({V(p+"_proxy")}),{V(p+"_proxy")},"–")'
        a[f'F{r}']=f'=IF(ISNUMBER({V(p+"_rank")}),{V(p+"_rank")}&" / "&{V(p+"_n")},"–")'
        a[f'G{r}']=f'=IF(ISNUMBER({V(p+"_rank")}),IF({V(p+"_n")}>=4,"Q"&ROUNDUP(4*{V(p+"_rank")}/{V(p+"_n")},0),"–"),"–")'
        for c in 'BCDEFG':
            a[f'{c}{r}'].font=F(size=10,bold=(c=='C')); a[f'{c}{r}'].border=Border(bottom=thin)
            if c!='B': a[f'{c}{r}'].alignment=Alignment(horizontal='center')
        for c in 'CDE': a[f'{c}{r}'].number_format='0.0%;-0.0%'
    a.conditional_formatting.add(f'C{r0+1}:E{r0+6}',CellIsRule(operator='lessThan',formula=['0'],font=Font(name='Arial',color=RUST)))
    def quart(rng_):
        for qv,fl,cl in (('Q1',NAVY,'FFFFFF'),('Q2',Q2,'FFFFFF'),('Q3',Q3,NAVY)):
            a.conditional_formatting.add(rng_,CellIsRule(operator='equal',formula=[f'"{qv}"'],fill=PatternFill('solid',fgColor=fl),font=Font(name='Arial',bold=True,color=cl)))
        rs_=Side(style='thin',color=RUST)
        a.conditional_formatting.add(rng_,CellIsRule(operator='equal',formula=['"Q4"'],font=Font(name='Arial',bold=True,color=RUST),border=Border(left=rs_,right=rs_,top=rs_,bottom=rs_)))
    quart(f'G{r0+1}:G{r0+6}')
    note(f'B{r0+7}','* annualised   Index = the category\'s total-return index, else a matching index fund   Beats category = share of rolling 1Y periods above category median','G26',h=24)
    # charts
    def style_line(ch):
        ch.roundedCorners=False; ch.legend.position='b'; ch.legend.overlay=False
        ch.x_axis.delete=False; ch.y_axis.delete=False; ch.plotVisOnly=False
        ch.y_axis.majorGridlines.spPr=None
    def low(ch): ch.x_axis.tickLblPos='low'
    def ttl(ch,t): ch.title=t; ch.title.overlay=False
    cols3=[NAVY,AMBER,'9AA5B1']
    b1=BarChart(); b1.type='col'; ttl(b1,'Trailing returns'); b1.height=6.6; b1.width=14.6
    b1.add_data(Reference(k,min_col=11,max_col=13,min_row=19,max_row=25),titles_from_data=True); b1.set_categories(Reference(k,min_col=10,min_row=20,max_row=25))
    b1.y_axis.number_format='0%'; style_line(b1); b1.gapWidth=60
    for s,cl in zip(b1.series,cols3): s.graphicalProperties.solidFill=cl; s.graphicalProperties.line.solidFill=cl
    low(b1); a.add_chart(b1,'I16')
    # ---- Fund manager and Fund Size (Corpus)
    m0r=30
    sect(f'B{m0r}','Fund manager'); sect(f'I{m0r}','Fund Size (Corpus)')
    headrow(m0r+1,['Manager','','','Role','','Since','Tenure'])
    a.merge_cells(f'B{m0r+1}:D{m0r+1}'); a.merge_cells(f'E{m0r+1}:F{m0r+1}')
    for i in range(6):
        r=m0r+2+i; base=2+i*4
        g_=lambda off: f'INDEX(Managers!${L(base+off)}:${L(base+off)},Calc!$B$17)'
        a[f'B{r}']=f'=IF(Calc!$B$17=0,IF({i}=0,"Not available yet",""),IF({g_(0)}="","",{g_(0)}))'; a.merge_cells(f'B{r}:D{r}')
        a[f'E{r}']=f'=IF(Calc!$B$17=0,"",IF({g_(1)}="","",{g_(1)}))'; a.merge_cells(f'E{r}:F{r}')
        a[f'G{r}']=f'=IF(Calc!$B$17=0,"",IF(ISNUMBER({g_(2)}),{g_(2)},""))'; a[f'G{r}'].number_format='mmm yyyy'
        a[f'H{r}']=f'=IF(Calc!$B$17=0,"",IF({g_(3)}="","",{g_(3)}))'
        for c in 'BCDEFGH': a[f'{c}{r}'].border=Border(bottom=thin); a[f'{c}{r}'].font=F(size=10,bold=(c=='B' and i==0))
        for c in 'GH': a[f'{c}{r}'].alignment=Alignment(horizontal='right')
    a[f'B{m0r+8}']='=IF(Calc!$B$17=0,"",INDEX(Managers!$Z:$Z,Calc!$B$17))'
    a[f'B{m0r+8}'].font=F(size=9,color='374151'); a[f'B{m0r+8}'].alignment=Alignment(wrap_text=True,vertical='top'); a.merge_cells(f'B{m0r+8}:H{m0r+9}')
    a.row_dimensions[m0r+8].height=16; a.row_dimensions[m0r+9].height=16
    note(f'B{m0r+10}',f"As filed by the fund house with AMFI (scheme summary document){', read '+pd.Timestamp(MG['fetched']).strftime('%d %b %Y') if MG and MG.get('fetched') else ''}. "
         "New manager = the current team joined less than a year ago and someone else ran the fund before. "
         "Earlier lead managers: from the fund house's year-end factsheets.",f'H{m0r+11}',h=22)
    a[f'I{m0r+1}']='=IF(Calc!$B$16=0,"Not published by AMFI yet",INDEX(Sizes!$'+L(len(q)+2)+':$'+L(len(q)+2)+',Calc!$B$16))'
    a[f'I{m0r+1}'].font=F(size=10,bold=True,color=NAVY); a.merge_cells(f'I{m0r+1}:O{m0r+1}')
    a[f'I{m0r+2}']='=IF(Calc!$B$16=0,"",INDEX(Sizes!$'+L(len(q)+3)+':$'+L(len(q)+3)+',Calc!$B$16))'
    a[f'I{m0r+2}'].font=F(size=9,color=MUTED); a[f'I{m0r+2}'].alignment=Alignment(wrap_text=True,vertical='top'); a.merge_cells(f'I{m0r+2}:O{m0r+3}')
    a.row_dimensions[m0r+2].height=16; a.row_dimensions[m0r+3].height=16
    zb=BarChart(); zb.type='col'; zb.height=6.2; zb.width=14.6; zb.roundedCorners=False; zb.legend=None
    zb.add_data(Reference(k,min_col=16,min_row=19,max_row=QL),titles_from_data=True); zb.set_categories(Reference(k,min_col=15,min_row=20,max_row=QL))
    zb.y_axis.number_format='#,##0'; zb.x_axis.delete=False; zb.y_axis.delete=False; zb.y_axis.majorGridlines.spPr=None; zb.gapWidth=40
    zb.series[0].graphicalProperties.solidFill=NAVY; zb.series[0].graphicalProperties.line.solidFill=NAVY
    zb.x_axis.tickLblSkip=4; low(zb)
    a.add_chart(zb,f'I{m0r+4}')
    note(f'I{m0r+17}','AMFI\'s quarterly average assets of the whole scheme (all plans), ₹ crore.',f'O{m0r+17}')
    # ---- History: chart and table
    h0=m0r+19
    sect(f'B{h0}','History')
    g=LineChart(); ttl(g,'Growth of ₹10,000 over 10 years'); g.height=8.2; g.width=29.4
    g.add_data(Reference(k,min_col=2,max_col=4,min_row=19,max_row=LM),titles_from_data=True); g.set_categories(Reference(k,min_col=1,min_row=20,max_row=LM))
    g.y_axis.number_format='#,##0'; g.x_axis.number_format='mmm-yy'; style_line(g)
    for s,cl,wdt in zip(g.series,cols3,[28000,22000,16000]):
        s.graphicalProperties.line.solidFill=cl; s.graphicalProperties.line.width=wdt; s.smooth=False
    g.series[2].graphicalProperties.line.dashStyle='dash'
    g.x_axis.tickLblSkip=12; low(g); a.add_chart(g,f'B{h0+1}')
    t0=h0+18
    headrow(t0,['Year']+[l.replace(' YTD',' (YTD)') for l in labels])
    a.cell(t0,2+len(labels)).fill=PatternFill('solid',fgColor='1F3A63')
    hcol=lambda key,j: L(2+HK.index(key)*len(labels)+j)
    HG=lambda key,j: f'INDEX(Hist!${hcol(key,j)}:${hcol(key,j)},Calc!$B$14)'
    hrows=['Rating','NAV (₹)','Quartile','Fund return %','Index %','Category %','Rank in category','Corpus (₹ Cr)','Lead manager']
    for kk,lab in enumerate(hrows):
        r=t0+1+kk; a.cell(r,2,lab).font=F(size=10,bold=lab=='Fund return %')
        for j in range(len(labels)):
            c=a.cell(r,3+j)
            ok=lambda key: f'AND(Calc!$B$14>0,ISNUMBER({HG(key,j)}))'
            c.value={'Rating':f'=IF({ok("stars")},REPT("★",{HG("stars",j)})&REPT("☆",5-{HG("stars",j)}),"–")',
                     'NAV (₹)':f'=IF({ok("nav")},{HG("nav",j)},"–")',
                     'Quartile':f'=IF(AND({ok("rank")},N({HG("n",j)})>=4),"Q"&MIN(4,ROUNDUP(4*{HG("rank",j)}/{HG("n",j)},0)),"–")',
                     'Fund return %':f'=IF({ok("ret")},{HG("ret",j)},"–")',
                     'Index %':f'=IF({ok("idx")},{HG("idx",j)},"–")',
                     'Category %':f'=IF({ok("med")},{HG("med",j)},"–")',
                     'Rank in category':f'=IF({ok("rank")},{HG("rank",j)}&"/"&{HG("n",j)},"–")',
                     'Corpus (₹ Cr)':f'=IF({ok("corpus")},{HG("corpus",j)},"–")',
                     'Lead manager':f'=IF(Calc!$B$14=0,"–",IF({HG("lead",j)}="","–",{HG("lead",j)}))'}[lab]
            c.number_format={'NAV (₹)':'#,##0.00','Corpus (₹ Cr)':'#,##0','Fund return %':'0.0%;-0.0%','Index %':'0.0%;-0.0%','Category %':'0.0%;-0.0%'}.get(lab,'General')
            c.font=F(size=8 if lab=='Lead manager' else 10,bold=lab=='Fund return %',color=AMBER if lab=='Rating' else '000000')
            c.alignment=Alignment(horizontal='right',wrap_text=lab=='Lead manager',vertical='center')
            if j==len(labels)-1: c.fill=tf
        for c in range(2,3+len(labels)): a.cell(r,c).border=Border(bottom=thin)
    a.conditional_formatting.add(f'C{t0+4}:L{t0+6}',CellIsRule(operator='lessThan',formula=['0'],font=Font(name='Arial',color=RUST)))
    quart(f'C{t0+3}:L{t0+3}')
    k['V1']='Year-by-year history is shown for Growth plans. Pick the Growth option of this fund to see it.'
    k['V2']=(f"Calendar-year returns ({labels[-1] if labels else ''} to {T:%d %b %Y}). NAV at each year-end; this year: latest. Rank and quartile among the Growth funds "
             f"in the same category and plan (Direct or Regular) that year. Rating at each year-end, and now as of {_mon(H['asof']) if H else ''}, by Value Research's published method; "
             "it needs 3 years of history. Corpus = October–December average; this year: latest quarter. Lead manager at each year-end from the fund house's factsheets. Index = ")
    note(f'B{t0+10}','=IF(Calc!$B$14=0,Calc!$V$1,Calc!$V$2&IF(Calc!$B$10=0,"none available for this fund",Calc!$B$13)&".")',f'O{t0+11}',h=22)
    # ---- Risk measures and drawdown
    k0=t0+14
    sect(f'B{k0}',f"Risk measures · 3 years to {pd.Timestamp(R['asof']):%d %b %Y}" if R else 'Risk measures')
    headrow(k0+1,['Measure','','Fund','Index','Category']); a.merge_cells(f'B{k0+1}:C{k0+1}')
    RG=lambda col: f'INDEX(Risk!${col}:${col},Calc!$B$15)'
    meas=[('Standard deviation (%)','B','H','K','0.00%'),('Sharpe ratio','C','I','L','0.00'),('Beta','E',None,'N','0.00'),
          ('R-squared','F',None,'O','0.00'),('Sortino ratio','D','J','M','0.00'),('Alpha (% a year)','G',None,'P','0.00%')]
    for kk,(lab,fc,ic,cc,fmt) in enumerate(meas):
        r=k0+2+kk; a[f'B{r}']=lab; a.merge_cells(f'B{r}:C{r}')
        a[f'D{r}']=f'=IF(AND(Calc!$B$15>0,ISNUMBER({RG(fc)})),{RG(fc)},"–")'
        a[f'E{r}']=f'=IF(AND(Calc!$B$15>0,ISNUMBER({RG(ic)})),{RG(ic)},"–")' if ic else '–'
        a[f'F{r}']=f'=IF(AND(Calc!$B$15>0,ISNUMBER({RG(cc)})),{RG(cc)},"–")'
        for c in 'BCDEF':
            a[f'{c}{r}'].border=Border(bottom=thin); a[f'{c}{r}'].font=F(size=10,bold=c=='D')
            if c in 'DEF': a[f'{c}{r}'].number_format=fmt; a[f'{c}{r}'].alignment=Alignment(horizontal='right')
    note(f'B{k0+8}','=IF(Calc!$B$15=0,"Needs 36 months of history.","Monthly returns; risk-free rate 5.5% (SBI 46–179 day deposits). Sortino uses the months below that rate. '
         'Beta, R-squared and alpha are measured against the index. "&INDEX(Risk!$Q:$Q,Calc!$B$15))',f'G{k0+11}',h=24)
    dd=LineChart(); ttl(dd,'Drawdown from peak (5 years)'); dd.height=7.4; dd.width=14.6; dd.roundedCorners=False
    for col,nm in ((5,'Fund'),(6,'Category')):
        dd.series.append(Series(Reference(k,min_col=col,min_row=DS,max_row=LM),title=nm))
    dd.set_categories(Reference(k,min_col=1,min_row=DS,max_row=LM))
    dd.y_axis.number_format='0%'; dd.x_axis.number_format='mmm-yy'; dd.legend.position='b'; dd.legend.overlay=False
    dd.x_axis.delete=False; dd.y_axis.delete=False; dd.y_axis.majorGridlines.spPr=None; dd.x_axis.tickLblSkip=12
    for s,cl in zip(dd.series,cols3): s.graphicalProperties.line.solidFill=cl; s.smooth=False
    dd.series[0].graphicalProperties.line.width=22000
    low(dd); a.add_chart(dd,f'I{k0}')
    # ---- Category leaders
    p0=k0+17
    pb=BarChart(); pb.type='bar'; ttl(pb,'Category leaders vs this fund'); pb.height=10; pb.width=29.4
    pb.add_data(Reference(k,min_col=18,min_row=19,max_row=30),titles_from_data=True); pb.set_categories(Reference(k,min_col=17,min_row=20,max_row=30))
    pb.y_axis.number_format='0%'; style_line(pb); pb.legend=None; pb.gapWidth=40
    pb.x_axis.scaling.orientation='maxMin'
    pb.series[0].graphicalProperties.solidFill=NAVY
    dp=DataPoint(idx=10); dp.graphicalProperties.solidFill=AMBER; pb.series[0].dPt.append(dp)
    pb.dataLabels=DataLabelList(); pb.dataLabels.showVal=True; pb.dataLabels.showSerName=False; pb.dataLabels.showCatName=False; pb.dataLabels.showLegendKey=False; pb.dataLabels.numFmt='0.0%'; pb.dataLabels.position='outEnd'
    pb.x_axis.tickLblSkip=1
    a.add_chart(pb,f'B{p0}')
    a[f'B{p0+21}']='=IF(Calc!$T$20="3Y","Leaders ranked by 3-year CAGR (same category and plan type, Growth options)","Leaders ranked by 1-year return (same category and plan type, Growth options)")'
    a[f'B{p0+21}'].font=F(size=8,color=MUTED)
    # ---- Verdict and signals (v4.5): read from Fund_Signals for the fund picked above
    NS, SC = _signals_sheets(wb, ctx, F, NAVY, AMBER, MUTED)
    if NS:
        k['A18'], k['B18'] = 'signals row', f"=IFERROR(MATCH(B7,Fund_Signals!$A$1:$A${NS + 1},0),0)"
        s0 = p0 + 23
        sect(f'B{s0}', 'Verdict and signals')
        def gv(h): c = SC[h]; return f"INDEX(Fund_Signals!${c}:${c},Calc!$B$18)"
        def txt(h, fmt=None):
            v = gv(h); t = f'TEXT({v},"{fmt}")' if fmt else v
            return f'IFERROR(IF(Calc!$B$18=0,"–",IF({v}="","–",{t})),"–")'
        left = [('Verdict', '=' + txt('Verdict')), ('Size flag', '=IF(' + txt('Size Flag') + '="–","No flag",' + txt('Size Flag') + ')'),
                ('Money taken out (1Y)', '=IF(' + txt('Money Taken Out (1Y)', '0%') + '="–","Under 20%",' + txt('Money Taken Out (1Y)', '0%') + ')'),
                ('Growing fast on new money', '=' + txt('Growing Fast on New Money')),
                ('Share of category assets', '=' + txt('Share of Category Assets', '0.0%')),
                ('Size rank in category', '=' + txt('Size Rank in Category') + '&" of "&' + txt('Funds in Category')),
                ('Up / down capture (3Y)', '=' + txt('Up Capture (3Y)', '0.00') + '&" / "&' + txt('Down Capture (3Y)', '0.00'))]
        ep = (ctx.get("SIG") or {}).get("ep", [])
        right = [('Rolling 3Y: worst / median / best', '=' + txt('Rolling 3Y: Worst', '0.0%') + '&" / "&' + txt('Rolling 3Y: Median', '0.0%') + '&" / "&' + txt('Rolling 3Y: Best', '0.0%')),
                 ('Rolling 3Y: beating category', '=' + txt('Rolling 3Y: % Beating Category', '0%'))]
        for e in ep: right.append((f'{e}: fund / index', '=' + txt(f'{e}: Fund', '0.0%') + '&" / "&' + txt(f'{e}: Index', '0.0%')))
        right += [('Record since lead took over (fund / category)', '=' + txt('Record: Fund CAGR', '0.0%') + '&" / "&' + txt('Record: Category CAGR', '0.0%')),
                  ('Fund house: funds in top half (3Y)', '=' + txt('Fund House: Funds in Top Half (3Y)') + '&" of "&' + txt('Fund House: Funds Counted')),
                  ('Steady performer rank', '=IF(' + txt('Steady Performer Rank') + '="–","Not in the list",' + txt('Steady Performer Rank') + '&" of "&' + txt('Steady List Size') + ')')]
        a[f'B{s0 + 1}'] = 'Why'; a[f'B{s0 + 1}'].font = F(size=9, color=MUTED)
        a[f'D{s0 + 1}'] = '=' + txt('Why'); a[f'D{s0 + 1}'].font = F(size=10, color='111827'); a[f'D{s0 + 1}'].alignment = Alignment(wrap_text=True, vertical='top')
        a.merge_cells(f'D{s0 + 1}:O{s0 + 2}'); a.row_dimensions[s0 + 1].height = 18; a.row_dimensions[s0 + 2].height = 18
        for i, (lab, f_) in enumerate(left):
            rr = s0 + 3 + i
            a[f'B{rr}'] = lab; a[f'B{rr}'].font = F(size=9, color=MUTED); a.merge_cells(f'B{rr}:C{rr}')
            a[f'D{rr}'] = f_; a[f'D{rr}'].font = F(size=10, bold=(i == 0), color=NAVY); a.merge_cells(f'D{rr}:H{rr}')
        for i, (lab, f_) in enumerate(right):
            rr = s0 + 3 + i
            a[f'I{rr}'] = lab; a[f'I{rr}'].font = F(size=9, color=MUTED); a.merge_cells(f'I{rr}:K{rr}')
            a[f'L{rr}'] = f_; a[f'L{rr}'].font = F(size=10, color=NAVY); a.merge_cells(f'L{rr}:O{rr}')
        note(f'B{s0 + 4 + max(len(left), len(right))}', 'Verdict: Keep, Watch or Review, from the fund\'s 3- and 5-year position in its category, how consistently it beats the '
             'category, its alpha, its size, money leaving it and very fast growth. Capture: the fund\'s average return in the index\'s up and down months, '
             'as a share of the index\'s. All funds: sheet Fund_Signals; each category\'s steady performers: sheet Steady_Performers. Not investment advice.',
             f'O{s0 + 4 + max(len(left), len(right))}', h=36)
    a.freeze_panes='A7'
    for n in ['Cat','Peers','Lists','Calc','Hist','Risk','Sizes','Managers']: wb[n].sheet_state='hidden'
    # ---- make Master Data readable
    RTO = f" to {pd.Timestamp(R['asof']):%b %Y}" if R and R.get('asof') else ''
    LBL={'code':'AMFI Code','sid':'Scheme ID','fund_house':'Fund House','scheme':'Scheme','plan_disp':'Plan / Option','plan':'Plan','option':'Option','hsub':'Category','group':'Peer Group','nav_T':f'NAV (₹) {T:%d-%b-%Y}','proxy_code':'Index Fund Code','proxy_name':'Index (benchmark)',
     'vol':'Volatility','mdd':'Max Drawdown','sharpe':'Sharpe','roll_beat':'Beats Category (rolling 1Y)','gap3Y':'Direct vs Regular 3Y','3Y_q':'3Y Quartile','firstidx':'(helper)',
     'rating':'Rating (stars)','r_sd':f'Std Deviation (3Y{RTO})','r_sharpe':f'Sharpe (3Y{RTO})','r_beta':f'Beta (3Y{RTO})','r_r2':f'R-squared (3Y{RTO})','r_sortino':f'Sortino (3Y{RTO})','r_alpha':f'Alpha (3Y{RTO}, a year)',
     'corpus':f"Fund Size (Corpus, ₹ Cr) {_qlab(q[-1]) if q else ''}",'corpus_1y':'Fund Size change 1Y','corpus_5y':'Fund Size change 5Y','mgr_lead':'Lead Manager','mgr_since':'Lead Since',
     'mgr_years':'Lead Manager Years','mgr_team':'Managers in Team','mgr_new':'New Manager (<1 yr)','mgr_others':'Other Managers (role)','mgr_change':'Latest Manager Change Seen','sidn':'(helper)','index_key':'(helper)','rating_note':'(helper)','size_sub':'(helper)','mgr_sub':'(helper)'}
    for p in P: LBL.update({p:f'Return {p}',f'{p}_cat_med':f'{p} Category',f'{p}_proxy':f'{p} Index',f'{p}_rank':f'{p} Rank',f'{p}_n':f'{p} Peers'})
    for p,l in zip(CYC,CYL): LBL.update({p:f'{l} Return',f'{p}_cat_med':f'{l} Category'})
    HF2=PatternFill('solid',fgColor=NAVY)
    allcols=cols+['firstidx']
    for j,key in enumerate(allcols,1):
        c=wd.cell(1,j); c.value=LBL.get(key,key); c.font=F(bold=True,size=9,color='FFFFFF'); c.fill=HF2; c.alignment=Alignment(wrap_text=True,vertical='center')
        fmt=None
        if key in P or key.endswith(('_cat_med','_proxy')) or key in CYC or key in ('vol','mdd','gap3Y','r_sd','r_alpha','corpus_1y','corpus_5y'): fmt='0.0%'
        elif key=='roll_beat': fmt='0%'
        elif key in ('sharpe','r_sharpe','r_beta','r_r2','r_sortino'): fmt='0.00'
        elif key=='nav_T': fmt='#,##0.00'
        elif key=='corpus': fmt='#,##0'
        elif key=='mgr_since': fmt='mmm yyyy'
        if fmt:
            for rr in range(2,NM+1): wd.cell(rr,j).number_format=fmt
        wd.column_dimensions[L(j)].width={'fund_house':26,'scheme':40,'plan_disp':55,'hsub':26,'group':38,'proxy_name':42,'mgr_lead':24,'corpus':13,'mgr_others':50,'mgr_change':44}.get(key,10)
    wd.row_dimensions[1].height=36; wd.freeze_panes='F2'; wd.auto_filter.ref=f"A1:{L(len(allcols))}{NM}"
    for key in ('sid','group','proxy_code','firstidx','sidn','index_key','rating_note','size_sub','mgr_sub'): wd.column_dimensions[C[key] if key in C else C['firstidx']].hidden=True
    for row in wd.iter_rows(min_row=2,max_row=NM):
        for c in row: c.font=F(size=9)
    wn['A1'].value='AMFI Code'
    for c in wn[1]: c.font=F(bold=True,size=9,color='FFFFFF'); c.fill=HF2
    for cc in range(2,NMO+2): wn.cell(1,cc).number_format='mmm-yy'; wn.column_dimensions[L(cc)].width=9
    wn.freeze_panes='B2'
    wd.sheet_properties.tabColor=AMBER; wn.sheet_properties.tabColor=AMBER
    a.sheet_properties.tabColor=NAVY

    # ---------- v4.6: readable, dated sheets (the hidden ones above stay as the Analyzer's machine tables)
    HFb = PatternFill('solid', fgColor=NAVY)
    def sheet(name, title, hdr, rows, widths=None, fmts=None, freeze='B3'):
        ws_ = wb.create_sheet(name)
        ws_['A1'] = title; ws_['A1'].font = F(bold=True, size=11, color=NAVY)
        ws_.append(hdr)
        for c_ in ws_[2]: c_.font = F(bold=True, size=9, color='FFFFFF'); c_.fill = HFb; c_.alignment = Alignment(wrap_text=True, vertical='center')
        ws_.row_dimensions[2].height = 32
        for row in rows: ws_.append(row)
        n_ = ws_.max_row
        for j, h in enumerate(hdr, 1):
            fm = (fmts or {}).get(h) or (fmts or {}).get(j)
            if fm:
                for rr in range(3, n_ + 1): ws_.cell(rr, j).number_format = fm
            ws_.column_dimensions[L(j)].width = (widths or {}).get(h, (widths or {}).get('*', 12))
        for row in ws_.iter_rows(min_row=3, max_row=n_):
            for c_ in row: c_.font = F(size=9)
        ws_.freeze_panes = freeze
        if n_ >= 3: ws_.auto_filter.ref = f"A2:{L(len(hdr))}{n_}"
        ws_.sheet_properties.tabColor = AMBER
        return ws_
    D_ = lambda iso: dt.date.fromisoformat(iso) if isinstance(iso, str) and len(iso) >= 10 else None
    nav_day = f"{T:%d %b %Y}"
    sinfo = M.groupby('sidn').agg(scheme=('scheme', 'first'), house=('fund_house', 'first'), cat=('hsub', 'first')).to_dict('index')
    cinfo = M.set_index('code')[['scheme', 'plan_disp', 'hsub', 'fund_house']].to_dict('index')
    # fund managers: one row per fund and manager
    fetched = (MG or {}).get('fetched')
    team = (MG or {}).get('_team') or {}
    rows = []
    for sid_, m in sorted(mgrs.items(), key=lambda kv: (sinfo.get(kv[0], {}).get('scheme') or '')):
        if not m: continue
        first_seen = {}
        for st in team.get(str(sid_)) or team.get(sid_) or []:
            first_seen.setdefault(st[0], st[4])
        inf = sinfo.get(sid_, {})
        for i, f in enumerate(m['all']):
            role = ('Lead' + (f" · {f['role']}" if f['role'] not in ('Primary', 'Co-manager', '') else '')) if i == 0 else ('Joint lead' if f['r'] == 'p' else (f['role'] or 'Co-manager'))
            rows.append([inf.get('scheme'), inf.get('house'), inf.get('cat'), f['n'], role, 'Yes' if i == 0 else 'No', D_(f['s']),
                         round(f['mo'] / 12, 1) if f['mo'] is not None else None, D_(first_seen.get(f['n']))])
    sheet('Fund_Managers', f"Fund managers as filed by each fund house with AMFI (scheme summary documents), read {pd.Timestamp(fetched):%d %b %Y}. One row per fund and manager; documents are read about twice a week." if fetched else 'Fund managers (not available)',
          ['Fund', 'Fund House', 'Category', 'Manager', 'Role', 'Lead', 'Managing Since', 'Years', 'First Seen by This Tracker'], rows,
          widths={'Fund': 44, 'Fund House': 26, 'Category': 24, 'Manager': 26, 'Role': 18, '*': 11}, fmts={'Managing Since': 'dd mmm yyyy', 'First Seen by This Tracker': 'dd mmm yyyy', 'Years': '0.0'}, freeze='B3')
    # manager changes seen since tracking began
    rows = []
    for sid_, evs in ((MG or {}).get('ev') or {}).items():
        inf = sinfo.get(int(sid_), {})
        for d_, k_, n_, ro, was in evs:
            rows.append([D_(d_), inf.get('scheme'), inf.get('house'), inf.get('cat'), {'new lead': 'New lead', 'joined': 'Joined', 'left': 'Left', 'role': 'Role changed'}.get(k_, k_), n_, ro,
                         (f"after {was}" if k_ == 'new lead' else f"was {was}") if was else None])
    for sid_, chs in ((MG or {}).get('chg') or {}).items():
        inf = sinfo.get(int(sid_), {})
        for d_, before, after in chs:
            rows.append([D_(d_), inf.get('scheme'), inf.get('house'), inf.get('cat'), 'Team changed', ', '.join(after), None, 'before: ' + ', '.join(before)])
    rows.sort(key=lambda x: (x[0] or dt.date.min), reverse=True)
    if not rows: rows = [[None, 'No change seen yet: tracking began in December 2026.']]
    sheet('Manager_Changes', 'Fund manager changes seen since tracking began (December 2026), newest first. Documents are read about twice a week; the date is when the change was first seen.',
          ['Date Seen', 'Fund', 'Fund House', 'Category', 'Change', 'Manager', 'Role', 'Detail'], rows,
          widths={'Date Seen': 12, 'Fund': 44, 'Fund House': 26, 'Category': 24, 'Change': 14, 'Manager': 26, 'Role': 14, 'Detail': 40}, fmts={'Date Seen': 'dd mmm yyyy'})
    # fund size, quarter by quarter
    rows = []
    for sid_, z in sorted(sizes.items(), key=lambda kv: (sinfo.get(kv[0], {}).get('scheme') or '')):
        if not z: continue
        inf = sinfo.get(sid_, {})
        rows.append([inf.get('scheme'), inf.get('house'), inf.get('cat')] + list(z['v']) + [z['y1'], z['y5']])
    qh = [_qlab(x) for x in q]
    sheet('Fund_Size_History', f"Fund size: AMFI's average assets for each quarter, all plans of the fund added together, ₹ crore. Latest quarter: {_qlab(q[-1]) if q else '–'}.",
          ['Fund', 'Fund House', 'Category'] + qh + ['Change 1Y', 'Change 5Y'], rows,
          widths={'Fund': 44, 'Fund House': 26, 'Category': 24, '*': 11}, fmts={**{h: '#,##0' for h in qh}, 'Change 1Y': '0.0%', 'Change 5Y': '0.0%'}, freeze='B3')
    # risk measures: fund, index and category
    rows = []
    for row in wr.iter_rows(min_row=2, values_only=True):
        c_ = row[0]; inf = cinfo.get(c_)
        if not inf or c_ not in peer_set: continue
        rows.append([c_, inf['scheme'], inf['plan_disp'], inf['hsub']] + list(row[1:16]) + [row[16]])
    rh = ['Std Deviation', 'Sharpe', 'Sortino', 'Beta', 'R-squared', 'Alpha (a year)']
    hdr = ['AMFI Code', 'Fund', 'Plan / Option', 'Category'] + [f'Fund: {h}' for h in rh] + [f'Index: {h}' for h in rh[:3]] + [f'Category: {h}' for h in rh] + ['Note']
    pctc = {h: '0.0%' for h in hdr if 'Std Deviation' in h or 'Alpha' in h}
    sheet('Risk_Measures', f"Risk measures over the 3 years to {pd.Timestamp(R['asof']):%d %b %Y} (36 monthly returns; risk-free rate 5.5% a year, SBI 46–179 day deposits). Growth plans." if R else 'Risk measures (not available)',
          hdr, rows, widths={'Fund': 40, 'Plan / Option': 44, 'Category': 24, 'Note': 70, '*': 10}, fmts={**pctc, **{h: '0.00' for h in hdr if any(x in h for x in ('Sharpe', 'Sortino', 'Beta', 'R-squared'))}}, freeze='C3')
    # year by year: return, rank, stars, year-end NAV, fund size, lead manager
    rows = []
    nl = len(labels)
    for row in wh.iter_rows(min_row=2, values_only=True):
        c_ = row[0]; inf = cinfo.get(c_)
        if not inf: continue
        blk = lambda i: list(row[1 + i * nl: 1 + (i + 1) * nl])
        ret, rk, n_, st, nav_, _ix, _md, corp, lead = (blk(i) for i in range(9))
        out_ = [c_, inf['scheme'], inf['plan_disp'], inf['hsub']]
        for j in range(nl):
            out_ += [ret[j], f"{rk[j]}/{n_[j]}" if rk[j] and n_[j] else None, st[j], nav_[j], corp[j], lead[j]]
        rows.append(out_)
    hdr = ['AMFI Code', 'Fund', 'Plan / Option', 'Category']
    for l_ in labels: hdr += [f'{l_} Return', f'{l_} Rank', f'{l_} Stars', f'{l_} NAV (year end)', f'{l_} Fund Size (₹ Cr)', f'{l_} Lead Manager']
    sheet('Year_History', f"Calendar-year history to {nav_day}: return, rank among Growth funds of the same category and plan, rating at the year end, year-end NAV, fund size (October–December quarter; this year: latest) and lead manager.",
          hdr, rows, widths={'Fund': 40, 'Plan / Option': 44, 'Category': 24, '*': 10}, fmts={**{h: '0.0%' for h in hdr if h.endswith(' Return')}, **{h: '#,##0.00' for h in hdr if 'NAV' in h}, **{h: '#,##0' for h in hdr if 'Fund Size' in h}}, freeze='C3')
    # v4.7: new funds (the Explore funds tab's lists, which this sheet replaces): open offers and launches in the last 90 days
    NEWDAYS = 90
    nfo, nfo_day = ctx.get('nfo'), ctx.get('nfo_day')
    def nfo_type(t): t = t or ''; return 'Close-ended' if re.search('close', t, re.I) else 'Interval' if re.search('interval', t, re.I) else 'Open-ended' if re.search('open', t, re.I) else (t or None)
    def nfo_min(m):
        x = re.search(r'(?:rs\.?|inr|₹)\s*([\d,]+)', m or '', re.I)
        return int(x.group(1).replace(',', '')) if x else None
    rows = []
    for f in nfo or []:
        rows.append(['NFO open', f.get('name'), f.get('house'), f.get('cat'), nfo_type(f.get('type')), D_(f.get('open')), D_(f.get('close')), f.get('plans'), None, None, None,
                     nfo_min(f.get('min')), f.get('min') if nfo_min(f.get('min')) is None else None])
    T_ = pd.Timestamp(T).normalize()
    nw = M[M.slaunch.map(lambda x: isinstance(x, str)) & M.nav_T.notna() & ~M.segregated].copy()
    nw = nw[(T_ - pd.to_datetime(nw.slaunch)).dt.days <= NEWDAYS]
    STRUCT_ = {'Open Ended': 'Open-ended', 'Interval Fund': 'Interval', 'Close Ended': 'Close-ended'}
    pref = lambda r: 0 if (r.plan, r.option) == ('Direct', 'Growth') else 1 if (r.plan, r.option) == ('Regular', 'Growth') else 2 if r.option == 'ETF units' else 3
    launched = []
    for sid_, g in nw.groupby('sidn'):
        g = g.assign(_p=[pref(r) for r in g.itertuples()]).sort_values(['_p', 'code'])
        r = g.iloc[0]
        launched.append(['Launched', r.scheme, r.fund_house, r.hsub, STRUCT_.get(r.structure, r.structure), D_(r.slaunch), None, len(g), r.plan_disp,
                         nz(r.SL), nz(r.nav_T), None, None])
    # newest first; ties by name A-Z
    launched.sort(key=lambda x: x[1]); launched.sort(key=lambda x: x[5], reverse=True)
    rows += launched
    if not rows: rows = [[None, 'No open offers and no launches in the last 90 days.']]
    nfo_txt = f"new fund offers open on {pd.Timestamp(nfo_day):%d %b %Y} (AMFI's scheme list)" if nfo is not None and nfo_day else 'new fund offers (AMFI scheme list not available tonight)'
    sheet('New_Funds', f"New funds: {nfo_txt}, then funds whose first NAV came in the {NEWDAYS} days to {nav_day}, newest first. One row per scheme; 'Plan Shown' is the plan whose return and NAV are given. Since Launch is a plain return.",
          ['Status', 'Fund', 'Fund House', 'Category', 'Type', 'Opened / Launched', 'NFO Closes', 'Plans', 'Plan Shown', 'Since Launch', 'NAV', 'Minimum (₹)', 'Minimum (as filed)'], rows,
          widths={'Status': 11, 'Fund': 46, 'Fund House': 26, 'Category': 26, 'Type': 12, 'Plan Shown': 40, 'Minimum (as filed)': 30, '*': 12},
          fmts={'Opened / Launched': 'dd mmm yyyy', 'NFO Closes': 'dd mmm yyyy', 'Since Launch': '0.0%', 'NAV': '#,##0.0000', 'Minimum (₹)': '#,##0'})
    # About: what each sheet holds and how current it is
    ab = wb.create_sheet('About', 0)
    ab['B2'] = 'India MF Analyzer · master workbook'; ab['B2'].font = F(bold=True, size=16, color=NAVY)
    ab['B3'] = f"Built {dt.date.today():%d %b %Y} from public data. Every sheet below is rebuilt each night. Not investment advice."; ab['B3'].font = F(size=9, color=MUTED)
    sig_ok = bool(ctx.get('SIG'))
    info = [('Analyzer', 'One fund at a time: pick a fund house, scheme and plan at the top; everything on the sheet follows.', f'NAV {nav_day}'),
            ('Master_Data', 'Every plan: returns and ranks (1M–5Y, calendar years), category and index, risk measures, rating, fund size, lead and other managers, latest manager change.', f'NAV {nav_day}'),
            ('Fund_Signals', 'Every plan: verdict and reasons, size flags, money taken out, fast growth, up/down capture, falls in market crashes, rolling 3-year returns, fund-house strength.' if sig_ok else '(not available)', f'NAV {nav_day}'),
            ('Steady_Performers', 'Each category and plan: funds that pass every steady-performer check, best first.' if sig_ok else '(not available)', f'NAV {nav_day}'),
            ('Fund_Managers', 'Every fund and manager: role, start date, years in charge.', f"read {pd.Timestamp(fetched):%d %b %Y}" if fetched else '–'),
            ('Manager_Changes', 'Every manager change seen since tracking began: new lead, joined, left, role changed.', f"read {pd.Timestamp(fetched):%d %b %Y}" if fetched else '–'),
            ('Fund_Size_History', 'Every fund: average assets in each of the last 21 quarters.', _qlab(q[-1]) if q else '–'),
            ('Risk_Measures', 'Every Growth plan: standard deviation, Sharpe, Sortino, beta, R-squared and alpha, with the index and the category.', f"3 years to {pd.Timestamp(R['asof']):%d %b %Y}" if R else '–'),
            ('Year_History', 'Every Growth plan: each calendar year\'s return, rank, rating, year-end NAV, fund size and lead manager.', f'to {nav_day}'),
            ('New_Funds', 'New fund offers open on the day, then funds launched in the last 90 days: house, category, type, dates, plans, return since launch, NAV, minimum.', (f"NFOs {pd.Timestamp(nfo_day):%d %b %Y}" if nfo_day else 'NFOs –') + f' · NAV {nav_day}'),
            ('NAV_History', 'Month-end NAVs over 10 years.', f'NAV {nav_day}')]
    ab.append([]); ab.append([None, 'Sheet', 'What it holds', 'As of'])
    for c_ in ab[5][1:4]: c_.font = F(bold=True, size=10, color='FFFFFF'); c_.fill = HFb
    for nm, what, when in info:
        ab.append([None, nm, what, when])
        rr = ab.max_row
        ab.cell(rr, 2).hyperlink = f"#'{nm}'!A1"; ab.cell(rr, 2).font = F(size=10, bold=True, color=NAVY, underline='single')
        ab.cell(rr, 3).font = F(size=10); ab.cell(rr, 3).alignment = Alignment(wrap_text=True, vertical='top'); ab.cell(rr, 4).font = F(size=10, color=MUTED)
        ab.row_dimensions[rr].height = 30
    ab.append([]); ab.append([None, 'Sources: AMFI (daily NAVs, quarterly average assets, scheme summary documents), NSE Indices (total-return indices), fund houses\' factsheets (earlier lead managers). Hidden sheets are the Analyzer\'s working tables.'])
    ab.cell(ab.max_row, 2).font = F(size=9, color=MUTED)
    ab.column_dimensions['A'].width = 2; ab.column_dimensions['B'].width = 20; ab.column_dimensions['C'].width = 110; ab.column_dimensions['D'].width = 22
    ab.sheet_view.showGridLines = False; ab.sheet_properties.tabColor = NAVY
    wb.active = 0
    for w_ in wb.worksheets: w_.sheet_view.tabSelected = (w_.title == 'About')
    wb.calculation.fullCalcOnLoad = True
    wb.save(out)
