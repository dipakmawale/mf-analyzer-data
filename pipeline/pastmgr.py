"""Read fund managers from a fund house's monthly factsheet text (one scheme page at a time).

Factsheet layouts differ by fund house and by year, so the reader does not rely on a layout:
  * names come from a dictionary: today's managers (AMFI documents) plus names the factsheets themselves
    introduce in unmistakable ways ("Mr. X", "X (Managing since ...)", "X Total Experience ...");
  * a page belongs to a scheme when the scheme's name (or a former name, or its allotment date) is in its heading;
  * the managers of that scheme are the dictionary names right after the page's "Fund Manager" label.
"""
import re, json, gzip, collections, difflib, datetime as dt

HON = r"(?:Mr|Ms|Mrs|Dr|Shri|Smt|CA)\.?\s*"
STOP = set("""total experience managing since fund manager managers co for equity debt portion overseas investments investment date plan
direct regular growth scheme benchmark the and of mutual asset management limited ltd india nifty bse index name exit load nav inception
allotment years year months month is has was who with as on in at by from to all other a an tri crisil sensex experience: managed
jointly associate assistant dedicated fixed income commodities arbitrage foreign securities component head chief officer cio
january february march april may june july august september october november december jan feb mar apr jun jul aug sep sept oct nov dec
w e f wef sbi hdfc icici prudential kotak axis nippon tata uti dsp mirae franklin templeton quant invesco sundaram baroda bnp paribas
union lic mahindra manulife bank jm financial edelweiss motilal oswal hsbc canara robeco ppfas bandhan idfc aditya birla sun life
cap large mid small flexi multi value focused fund's mr ms mrs dr shri smt details performance scheme's schemes portfolio please refer
page annexure note notes source data as per total expense ratio money market bond corporate short term duration liquid overnight gilt
credit risk banking psu dynamic savings hybrid balanced advantage global international opportunities tax saver elss gold silver etf fof
infrastructure pharma healthcare technology consumption dividend yield contra emerging business cycle opportunity ultra low medium long
floater floating rate government securities treasury children retirement pension solution solutions series fixed maturity interval
nifty next midcap smallcap largecap bluechip frontline equity savings conservative aggressive multi asset allocation balanced quant
statutory details riskometer product label suitable investors seeking product disclaimer address registered office website email
mobile phone tel fax toll free sms call scan qr code app work he she his her their since: name: qualification qualifications""".split())
VOCAB = set()   # words of scheme names, filled by the caller: a harvested 'name' made only of such words is not a person


def norm(n):
    n = re.sub(HON, " ", n or "", flags=re.I)
    n = re.sub(r"[^A-Za-z\s]", " ", n).lower()
    return " ".join(n.split())


def ok_name(n):
    t = n.split()
    return 2 <= len(t) <= 4 and not any(x in STOP for x in t) and sum(len(x) > 1 for x in t) >= 1 and len(n) >= 6


NAME = r"[A-Z][A-Za-z'’\-]*\.?(?:\s{0,2}[A-Z][A-Za-z'’\-]*\.?){1,3}"
HARVEST = [
    re.compile(r"\b(?:Mr|Ms|Mrs|Dr)\.?\s*(" + NAME + ")"),
    re.compile(r"(" + NAME + r")\s*\(\s*(?:Managing|managing|since|Since|w\.?\s?e\.?\s?f|W\.?E\.?F)"),
    re.compile(r"(" + NAME + r")\s+(?:Total Experience|has been managing|Managing this fund|is the (?:dedicated )?[Ff]und [Mm]anager)"),
]


def harvest(text):
    c = collections.Counter()
    for rx in HARVEST:
        for m in rx.finditer(text):
            toks = []
            for w in m.group(1).split():
                if w.strip(".").lower() in STOP: break
                toks.append(w)
            n = norm(" ".join(toks))
            if ok_name(n) and not all(t in VOCAB for t in n.split()): c[n] += 1
    return c


def split_joined(counts, known):
    """'r janakiraman rajasa kakulavarapu' is two people: drop harvested names that contain a known name plus more."""
    out = collections.Counter()
    for n, k in counts.items():
        t = n.split()
        if len(t) >= 3 and any(" ".join(t[i:j]) in known for i in range(len(t)) for j in range(i + 2, len(t) + 1) if (i, j) != (0, len(t))):
            continue
        out[n] = k
    return out


class Names:
    """Dictionary of known managers, found in text by word n-grams (fast for thousands of names)."""
    WORD = re.compile(r"[A-Za-z]+")

    def __init__(self, names):
        self.names = set(n for n in names if ok_name(n))
        self.maxn = max((len(n.split()) for n in self.names), default=2)

    def find(self, s):
        toks = [(m.start(), m.end(), m.group().lower()) for m in self.WORD.finditer(s)]
        out, i = [], 0
        while i < len(toks):
            for k in range(min(self.maxn, len(toks) - i), 1, -1):
                key = " ".join(t[2] for t in toks[i:i + k])
                if key in self.names:
                    out.append((toks[i][0], toks[i + k - 1][1], key)); i += k; break
            else:
                i += 1
        return out


def compact(s):
    s = (s or "").lower().replace("&", " and ")
    s = re.sub(r"\b(fund|scheme|the|an|open|ended|plan|erstwhile|formerly|known|as|previously)\b", " ", s)
    return re.sub(r"[^a-z0-9]", "", s)


MON = {m: i + 1 for i, m in enumerate(["jan", "feb", "mar", "apr", "may", "jun", "jul", "aug", "sep", "oct", "nov", "dec"])}


def dates(s):
    """Dates in the usual factsheet spellings -> ISO strings."""
    out = []
    for m in re.finditer(r"(\d{1,2})(?:st|nd|rd|th)?[\s\-/\.,]*([A-Za-z]{3,9})[\s\-/\.,']*(\d{2,4})", s):
        mo = MON.get(m.group(2)[:3].lower()); y = int(m.group(3)); y = y + 2000 if y < 40 else y + 1900 if y < 100 else y
        if mo and 1980 <= y <= 2030:
            try: out.append((m.start(), dt.date(y, mo, int(m.group(1))).isoformat()))
            except ValueError: pass
    for m in re.finditer(r"([A-Za-z]{3,9})\.?\s+(\d{1,2})(?:st|nd|rd|th)?,?\s+(\d{2,4})", s):
        mo = MON.get(m.group(1)[:3].lower()); y = int(m.group(3)); y = y + 2000 if y < 40 else y + 1900 if y < 100 else y
        if mo and 1980 <= y <= 2030:
            try: out.append((m.start(), dt.date(y, mo, int(m.group(2))).isoformat()))
            except ValueError: pass
    for m in re.finditer(r"\b(\d{1,2})[/\-\.](\d{1,2})[/\-\.](\d{2,4})\b", s):
        d, mo, y = int(m.group(1)), int(m.group(2)), int(m.group(3)); y = y + 2000 if y < 40 else y + 1900 if y < 100 else y
        if 1980 <= y <= 2030 and 1 <= mo <= 12:
            try: out.append((m.start(), dt.date(y, mo, d).isoformat()))
            except ValueError: pass
    for m in re.finditer(r"(?<![\d\-/])([A-Za-z]{3,9})[\s,\-']*(\d{4}|\d{2})(?![\d/])", s):
        mo = MON.get(m.group(1)[:3].lower()); y = int(m.group(2)); y = y + 2000 if y < 40 else y + 1900 if y < 100 else y
        if mo and 1980 <= y <= 2030 and m.group(1).lower() not in ("may",):
            out.append((m.start(), dt.date(y, mo, 1).isoformat()))
    return sorted(out)


LABEL = re.compile(r"fund\s*manager(?:s|\s*\(s\))?\b", re.I)
SKIP_LABEL = re.compile(r"employee of the asset management|part of (?:a )?larger team|commentary|refer|managed by|views|for overseas|overseas invest|"
                        r"total schemes|ceased|wise|details of schemes|experience, please|is the (?:dedicated )?fund manager", re.I)
CUT = re.compile(r"\b(benchmark|inception|date of allotment|allotment date|nav\b|fund size|minimum|exit load|load structure|monthly av|month end|aum|"
                 r"investment objective|category|portfolio|expense ratio|options?\b|plans?\b)", re.I)


def page_managers(page, names):
    """Names right after the page's Fund Manager label(s), lead first, with any start date written next to each."""
    found = []
    for m in LABEL.finditer(page):
        ctx = page[max(0, m.start() - 20): m.end() + 60]
        if SKIP_LABEL.search(ctx): continue
        win = page[m.end(): m.end() + 650]
        hits = names.find(win)
        if not hits: continue
        c = CUT.search(win, hits[0][1])
        end = c.start() if c else len(win)
        # a cut label may sit between names in a label/value layout: keep names until a gap of > 250 characters
        last = hits[0][1]; keep = []
        for h in hits:
            if h[0] > end and h[0] - last > 250: break
            keep.append(h); last = h[1]
        for s, e, n in keep:
            if any(n == x[0] for x in found): continue
            after = win[e: e + 90]
            role = "o" if re.match(r"[\s\(\-–:]*(?:for\s+)?(?:overseas|foreign|international)", after, re.I) else \
                   "d" if re.match(r"[\s\(\-–:]*(?:for\s+)?(?:debt|fixed income)", after, re.I) else \
                   "c" if re.match(r"[\s\(\-–:]*(?:co[\s\-]?fund|associate|assistant)", after, re.I) else ""
            ds = [d for p, d in dates(after) if p < 80]
            found.append([n, role, ds[0] if ds else None])
        if found: break
    if not found:
        # layouts that print the names away from the label: take names written with their 'managing since' phrase
        for st, e, n in names.find(page):
            after = page[e: e + 160]
            if not re.search(r"managing\s+(?:this|the)\s+(?:fund|scheme)|managing\s+since|\(\s*since|w\.?\s?e\.?\s?f|total\s+experience|work\s+experience", after, re.I):
                continue
            if any(n == x[0] for x in found): continue
            role = "o" if re.match(r"[\s\(\-–:]*(?:for\s+)?(?:overseas|foreign|international)", after, re.I) else \
                   "d" if re.match(r"[\s\(\-–:]*(?:for\s+)?(?:debt|fixed income)", after, re.I) else ""
            m = re.search(r"since|w\.?\s?e\.?\s?f", after, re.I)
            ds = [d for p, d in dates(after[m.start():]) if p < 60] if m else []
            found.append([n, role, ds[0] if ds else None])
    return found


def scheme_index(schemes, aliases):
    """compact name -> sid, for the schemes of one fund house (current names + former names)."""
    idx = {}
    for sid, s in schemes.items():
        idx.setdefault(compact(s["name"]), sid)
        for a in aliases.get(sid, []): idx.setdefault(compact(a), sid)
    return idx


TYPE_RX = re.compile(r"\(?\s*an\s+open[\s\-]*end(?:ed)?\b|\(?\s*an\s+interval\b|\(?\s*a\s+close[\s\-]*end", re.I)


def _ends(before, idx):
    best = None
    for k, sid in idx.items():
        if len(k) >= 8 and before.endswith(k) and (best is None or len(k) > best[0]): best = (len(k), sid)
    return best[1] if best else None


def page_scheme(page, idx, by_allot, brand):
    """The scheme a page is about: the name right before its '(An open ended ... scheme)' line, else a known name in its
    heading, else its allotment date, else the only scheme named on the page."""
    for m in TYPE_RX.finditer(page):
        sid = _ends(compact(page[max(0, m.start() - 140): m.start()]), idx)
        if sid is not None: return sid
    ch = compact(page[:700])
    best = None
    for k, sid in idx.items():
        if len(k) >= 8 and k in ch:
            p = ch.find(k)
            if best is None or p < best[0] or (p == best[0] and len(k) > best[1]): best = (p, len(k), sid)
    if best and best[0] < 400: return best[2]
    for m in re.finditer(r"(inception|allotment|launch)[^\n]{0,60}", page, re.I):
        for _, d in dates(page[m.start(): m.start() + 120]):
            if d in by_allot and len(by_allot[d]) == 1: return by_allot[d][0]
    cp = compact(page)
    hit = {sid for k, sid in idx.items() if len(k) >= 10 and k in cp}
    return next(iter(hit)) if len(hit) == 1 else None


ALIAS = re.compile(r"\(\s*(?:erstwhile|formerly|previously|earlier)\s*(?:known\s*as|named|called)?\s*:?\s*([^)]{6,90})\)", re.I)


def aliases_from(text, idx):
    """'<new name> (Erstwhile known as <old name>)' -> old name of that scheme."""
    out = collections.defaultdict(set)
    for m in ALIAS.finditer(text):
        before = compact(text[max(0, m.start() - 120): m.start()])
        old = re.sub(r"\s+", " ", m.group(1)).strip(" .")
        for k, sid in idx.items():
            if len(k) >= 8 and before.endswith(k):
                out[sid].add(old)
    return out


def read_factsheet(text, schemes, names, aliases):
    """{sid: [[name, role, since], ...]} for one factsheet."""
    idx = scheme_index(schemes, aliases)
    by_allot = collections.defaultdict(list)
    for sid, s in schemes.items():
        if s.get("allot"): by_allot[s["allot"]].append(sid)
    res = {}
    for page in text.split("\f"):
        if len(LABEL.findall(page)) == 0: continue
        sid = page_scheme(page, idx, by_allot, None)
        if sid is None or sid in res: continue
        mg = page_managers(page, names)
        if mg: res[sid] = mg
    return res


def same_person(a, b):
    if a == b: return True
    ta, tb = a.split(), b.split()
    if ta[0] == tb[0] and ta[-1] == tb[-1]: return True                     # nitin bharat sharma ~ nitin sharma
    if ta[0] == tb[0] and difflib.SequenceMatcher(None, ta[-1], tb[-1]).ratio() >= 0.8 and len(ta[-1]) > 4: return True   # agarwal ~ agrawal
    return difflib.SequenceMatcher(None, a, b).ratio() >= 0.9


class Canon:
    """One spelling per person: AMFI's (today's documents) where there is one, else the most used."""
    def __init__(self, preferred, counts):
        self.rep = {}
        order = sorted(set(preferred) | set(counts), key=lambda n: (n not in preferred, -counts.get(n, 0), n))
        reps = []
        for n in order:
            r = next((x for x in reps if same_person(n, x)), None)
            if r is None: reps.append(n); r = n
            self.rep[n] = r
        # a name AMFI's document split in two ('kalkun ikar') gives way to the factsheets' whole spelling
        groups = collections.defaultdict(list)
        for n, r in self.rep.items(): groups[r].append(n)
        for r, ms in groups.items():
            better = [m for m in ms if len(m.split()) < len(r.split()) and counts.get(m, 0) >= 2 and
                      difflib.SequenceMatcher(None, m.replace(" ", ""), r.replace(" ", "")).ratio() >= 0.9]
            if better:
                b = max(better, key=lambda m: counts.get(m, 0))
                for m in ms: self.rep[m] = b

    def __call__(self, n): return self.rep.get(n, n)


def title(n):
    return " ".join(w.upper() + "." if len(w) == 1 else w[0].upper() + w[1:] for w in n.split())
