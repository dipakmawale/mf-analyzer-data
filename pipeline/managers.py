"""Fund managers from AMFI's Scheme Summary Documents (SSD).

Every fund house files one SSD per scheme with AMFI (portal.amfiindia.com/spages/SSD_<id>.xml).
Each names the fund managers, whether each is primary or co-manager, and the date each started
managing the scheme. Fund houses upload them in many layouts; the label/value reading below follows
the approach of captn3m0/india-mutual-funds-info (MIT licence).

Stored in history/managers/ (parsed results only, never the raw documents):
  current.json  - {"fetched": date, "schemes": {mf_id: {...}}}
  changes.json  - manager changes seen since tracking began: [{"id", "seen", "before", "after"}]
"""
import datetime as dt
import json
import os
import re
from concurrent.futures import ThreadPoolExecutor

UA = ("Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 "
      "(KHTML, like Gecko) Chrome/124.0.0.0 Safari/537.36")
SSD_URL = "https://portal.amfiindia.com/spages/SSD_{}.xml"
REFRESH_DAYS = 3          # v4.6: about twice a week (was weekly)
PARSER = 5          # bump when the reader changes: stored data is then read again at the next run
ISIN = re.compile(r"\bIN[A-Z0-9]{9}\d\b")
AMFI_CODE = re.compile(r"(?<!\d)1[0-5]\d{4}(?!\d)")
CELLS = {"cell", "table-cell"}
MONTHS = {m: i for i, m in enumerate(
    ["jan", "feb", "mar", "apr", "may", "jun", "jul", "aug", "sep", "oct", "nov", "dec"], 1)}
ROMAN = {"i": 1, "ii": 2, "iii": 3, "iv": 4, "v": 5, "vi": 6, "vii": 7, "viii": 8, "ix": 9, "x": 10}

# ------------------------------------------------------------------ reading the document layouts
def _local(el):
    import lxml.etree
    return lxml.etree.QName(el).localname if isinstance(el.tag, str) else ""


def _flat(el):
    return " ".join("".join(el.itertext()).split())


def _row(cells):
    cells = [c for c in cells if c]
    if cells and re.fullmatch(r"\d+(\.0)?", cells[0]):
        cells = cells[1:]
    if len(cells) >= 2:
        yield cells[0], "\n".join(cells[1:])


def _pairs(el):
    """(label, value) pairs from tagged records or label/value rows."""
    kids = [c for c in el if isinstance(c.tag, str)]
    if _local(el) == "Class" and el.get("name"):
        yield el.get("name"), _flat(el)
    elif len(kids) >= 15 and sum(len(c) == 0 for c in kids) > len(kids) * 0.8:
        for c in kids:
            if len(c):
                yield from _pairs(c)
            else:
                yield _local(c), _flat(c)
    elif 1 <= len(kids) < 15 and all(len(c) == 0 or _local(c).lower() in CELLS for c in kids):
        yield from _row([_flat(c) for c in kids])
    else:
        for c in kids:
            yield from _pairs(c)


def _json_pairs(node):
    if isinstance(node, dict):
        values = list(node.values())
        if all(not isinstance(v, (dict, list)) for v in values):
            yield from _row(["" if v is None else str(v).strip() for v in values])
        for v in values:
            yield from _json_pairs(v)
    elif isinstance(node, list):
        for v in node:
            yield from _json_pairs(v)


def pairs(raw):
    if raw.lstrip(b"\xef\xbb\xbf \r\n\t")[:1] in (b"{", b"["):
        return list(_json_pairs(json.loads(raw.decode("utf-8-sig"))))
    import lxml.etree
    parser = lxml.etree.XMLParser(recover=True, resolve_entities=False, no_network=True, huge_tree=True)
    root = lxml.etree.fromstring(raw, parser)
    return list(_pairs(root)) if root is not None else []


# ------------------------------------------------------------------ dates
DATE_RX = re.compile(
    r"(?P<iso>(?<!\d)(19|20)\d\d-\d\d-\d\d(?!\d))"
    r"|(?P<num>(?<!\d)\d{1,2}[-/.]\d{1,2}[-/.](19|20)?\d\d(?!\d)(\s+\d{1,2}:\d\d(:\d\d)?\s*(?P<ampm>[AP]M))?)"
    r"|(?P<dmy>(?<!\d)\d{1,2}(st|nd|rd|th)?[\s,\-/.]*(of\s+)?(?P<m1>jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec)[a-z]*\.?[\s,\-/.']*(?P<y1>(19|20)?\d\d)(?!\d))"
    r"|(?P<mdy>(?P<m2>jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec)[a-z]*\.?[\s\-/.]*(?P<d2>\d{1,2})(st|nd|rd|th)?[\s,\-/.]+(?P<y2>(19|20)?\d\d)(?!\d))"
    r"|(?P<my>(?P<m3>jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec)[a-z]*\.?[\s,\-/.']*(?P<y3>(19|20)\d\d)(?!\d))"
    r"|(?P<serial>(?<!\d)[34]\d{4}(\.0)?(?!\d))"
    r"|(?P<inc>incep\w*|incpe\w*|launch|nfo|allotment)",
    re.I)


def _year(y):
    y = int(y)
    return y + 2000 if y < 100 else y


def _mk(y, m, d):
    try:
        return dt.date(_year(y), int(m), int(d))
    except (ValueError, TypeError):
        return None


def slash_order(text):
    """'dmy' or 'mdy' for this document's slash dates. Dashed dates are always day-month-year.
    Slash dates follow the document's own evidence (a part over 12); failing that, Excel-style
    unpadded dates (7/1/2020) and dates with a clock time are month-first; padded ones are Indian order."""
    firsts = seconds = us_style = 0
    for m in re.finditer(r"(?<!\d)(\d{1,2})/(\d{1,2})/((19|20)\d\d)(\s+\d{1,2}:\d\d(:\d\d)?\s*[AP]M)?", text):
        a, b = int(m.group(1)), int(m.group(2))
        firsts += a > 12
        seconds += b > 12
        us_style += bool(m.group(5)) or (len(m.group(1)) == 1 or len(m.group(2)) == 1)
    if firsts and not seconds:
        return "dmy"
    if seconds and not firsts:
        return "mdy"
    return "mdy" if us_style else "dmy"


def find_dates(text, order="dmy", allot=None):
    """Dates in text, in order. 'Since inception' becomes the allotment date."""
    out = []
    for m in DATE_RX.finditer(text or ""):
        d = None
        if m.group("iso"):
            d = dt.date.fromisoformat(m.group("iso"))
        elif m.group("num"):
            tok = m.group("num").split()[0]
            a, b, y = re.split(r"[-/.]", tok)
            if "/" in tok and (m.group("ampm") or order == "mdy"):
                d = _mk(y, a, b) or _mk(y, b, a)
            else:
                d = _mk(y, b, a) or _mk(y, a, b)
        elif m.group("dmy"):
            dd = re.match(r"\d{1,2}", m.group("dmy")).group(0)
            d = _mk(m.group("y1"), MONTHS[m.group("m1").lower()[:3]], dd)
        elif m.group("mdy"):
            d = _mk(m.group("y2"), MONTHS[m.group("m2").lower()[:3]], m.group("d2"))
        elif m.group("my"):
            d = _mk(m.group("y3"), MONTHS[m.group("m3").lower()[:3]], 1)
        elif m.group("serial"):
            d = dt.date(1899, 12, 30) + dt.timedelta(days=int(float(m.group("serial"))))
        elif m.group("inc"):
            d = allot
        if d and dt.date(1985, 1, 1) <= d <= dt.date.today() + dt.timedelta(days=60):
            out.append(d)
        elif m.group("inc") and allot is None:
            out.append("inception")
    return out


# ------------------------------------------------------------------ names and roles
TITLE = re.compile(r"^(mr|ms|mrs|miss|dr|shri|smt|cfa|ca)\b\.?\s*", re.I)
FM_MARK = re.compile(r"(?:\b|(?<=[a-z]))FM\s*[-–]?\s*(\d+|[IVX]{1,4})\b\s*[-–:.)]*\s*")


def role_of(text):
    t = (text or "").lower()
    if re.search(r"overseas|foreign|international|global|offshore|abroad", t): return "o"
    if re.search(r"debt|fixed income|money market", t): return "d"
    if re.search(r"commodit|gold|silver", t): return "g"
    if re.search(r"arbitrage|derivative", t): return "a"
    if re.search(r"primary|lead|principal|chief|main|^\s*fund manager\s*$", t): return "p"
    if re.search(r"equit", t): return "e"
    if re.search(r"co[\s\-]*manag|comanag|co[\s\-]*fund|assist|associate|dedicated|joint", t): return "c"
    return ""


def clean_name(s):
    s = re.sub(r"\(.*?\)", " ", s or "")
    s = re.sub(r"\(.*$", " ", s)                       # an unclosed bracket: drop the rest
    s = re.sub(r"^\s*\d{1,2}\s*[.)]\s*", "", s)
    s = FM_MARK.sub(" ", s)
    s = re.sub(r"\b(primary|co[\s-]*manage[rs]?|comanage[rs]?|fund\s*manager[s]?|for)\b.*$", " ", s, flags=re.I)
    s = re.sub(r"[\-–:,;|]+\s*$", "", s.strip())
    s = re.sub(r"^[\-–:,;|.\s]+", "", s)
    while TITLE.match(s):
        s = TITLE.sub("", s, count=1)
    import html
    s = html.unescape(html.unescape(s)).replace("’", "'").replace("`", "'")
    s = " ".join(s.split()).strip(" .-")
    if not re.search(r"[A-Za-z]{2}", s) or len(s) > 40 or re.search(r"\d", s):
        return ""
    if re.fullmatch(r"(na|n\.a|nil|none|not applicable|-+|and)", s, re.I):
        return ""
    return s.title() if s.isupper() or s.islower() else s


def key_name(s):
    """Same person, written differently: compare on letters only, title words removed."""
    s = TITLE.sub("", (s or "").lower())
    return re.sub(r"[^a-z]", "", s)


def split_marked(text):
    """{index: segment} if the text uses 'FM 1 - ...' markers, written before the text they label
    ('FM 1 - Rajat Chandak') or after it ('Karthikraj Lakshmanan FM 1', '14 Aug 2023 (FM 1, FM 2)')."""
    text = text or ""
    if "FM" in text:   # "F 1 - name" typed for "FM 1 - name"; "FM 1 & 2 - date" shared by two managers
        text = re.sub(r"(?<![A-Za-z])F\s*(\d+)\s*(?=[-–:])", r"FM \1 ", text)
        for _ in range(3):
            text = re.sub(r"(FM\s*\d+)\s*(?:,|&|and)\s*(\d+)\b", r"\1 FM \2", text)
    parts = FM_MARK.split(text)
    if len(parts) < 3:
        return None
    idx = lambda k: int(k) if k.isdigit() else ROMAN.get(k.lower(), 0)
    out = {}
    if not parts[0].strip(" ,;|&\n(") :        # leading markers; a run of markers shares the next text
        waiting = []
        for i in range(1, len(parts) - 1, 2):
            seg = parts[i + 1].strip(" ,;|&\n")
            waiting.append(idx(parts[i]))
            if seg:
                for k in waiting: out[k] = seg
                waiting = []
        return out
    # trailing markers: each one labels the text since the previous marker; a run of markers shares it
    seg = ""
    for i, p in enumerate(parts):
        if i % 2 == 0:
            if p.strip(" ,;|&\n()"): seg = p.strip(" ,;|&\n()")
        else:
            out[idx(p)] = seg
    return out


def split_names(text):
    text = re.sub(r"(?:^|[,;&\s])\s*\d{1,2}\s*[.)]\s*(?=[A-Za-z])", "; ", (text or "").replace("\n", ";"))
    pieces = re.split(r"\s*[;,|/&]\s*|\s+and\s+|(?=\b(?:Mr|Ms|Mrs|Dr)\.?\s+[A-Z])", text)
    return [p for p in (x.strip() for x in pieces) if p]


# ------------------------------------------------------------------ one document
def _label_key(label):
    return re.sub(r"[^a-z0-9]", "", (label or "").lower())


FIELD_RX = re.compile(r"^(?:nameofthe)?fundmanagers?(?P<i>\d+|i{1,3}|iv|vi{0,3}|ix|x)?(?P<what>names?|type.*|fromdate|from.*|since.*|managingsince.*|date.*|tenure.*)?$")


def nested_managers(raw):
    """[{name, type, date}] from documents that list managers as nested items."""
    if raw.lstrip(b"\xef\xbb\xbf \r\n\t")[:1] in (b"{", b"["):
        return []
    import lxml.etree
    root = lxml.etree.fromstring(raw, lxml.etree.XMLParser(recover=True, resolve_entities=False, no_network=True, huge_tree=True))
    out = []
    if root is None: return out
    for el in root.iter():
        if not re.match(r"fund_?managers?_?\d*$", _local(el).lower()) or not len(el): continue
        for it in el:
            kids = {_local(c).lower(): _flat(c) for c in it if isinstance(c.tag, str)}
            n = next((v for k, v in kids.items() if "name" in k), "")
            if not n: continue
            out.append(dict(name=n, type=next((v for k, v in kids.items() if "type" in k), ""),
                            date=next((v for k, v in kids.items() if "date" in k or "from" in k), "")))
    return out


def parse_doc(raw, mf_id=None):
    """Managers, AMFI codes, ISINs and allotment date from one SSD."""
    found = pairs(raw)
    text = raw.decode("utf-8", "replace")
    order = slash_order(text)
    fields, idxed, allot_txt, codes, name, bench = {}, {}, "", set(), "", ""
    for label, value in found:
        value = re.sub(r"\n\d{1,3}$", "", (value or "").replace("&amp;", "&").strip())   # row numbers some layouts append
        k = _label_key(label)
        if not value:
            continue
        if k.startswith("allotmentdate") and not allot_txt:
            allot_txt = value
        elif k.startswith("amficode"):
            codes |= set(AMFI_CODE.findall(value))
        elif re.match(r"^benchmar(k|ch)(tier)?(1|i)\b|^benchmar(k|ch)tier1|^tier1benchmark", k) and not bench:
            bench = " ".join(value.split())[:120]
        elif k in ("fundname", "schemename") and not name:
            name = " ".join(value.split())
        m = FIELD_RX.match(k)
        if not m or k.startswith("fundmanagerial"):
            continue
        what = m.group("what") or "name"
        what = "name" if what.startswith("name") else "date" if re.search(r"date|from|since", what) else "type"
        i = m.group("i")
        if i:
            idx = int(i) if i.isdigit() else ROMAN.get(i, 0)
            idxed.setdefault(idx, {})[what] = value
        else:
            fields[what] = (fields.get(what, "") + "; " + value).strip("; ") if what in fields else value
    ad = find_dates(allot_txt, order)
    allot = ad[0] if ad and isinstance(ad[0], dt.date) else None
    fms = []
    nested = nested_managers(raw)
    if nested:
        idxed = {i: dict(name=x["name"], type=x["type"], date=x["date"]) for i, x in enumerate(nested, 1)}
    # numbered fields that hold no names (names are in a plain field): read them as one block
    if idxed and not any(f.get("name") for f in idxed.values()) and fields.get("name"):
        fields["type"] = "; ".join(f.get("type", "") for f in idxed.values() if f.get("type")) or fields.get("type", "")
        fields["date"] = "; ".join(f.get("date", "") for f in idxed.values() if f.get("date")) or fields.get("date", "")
        idxed = {}
    # one numbered field holding several names: read that field as a block
    if idxed and len(idxed) == 1:
        f = next(iter(idxed.values()))
        if len(split_names(f.get("name", ""))) > 1 or split_marked(f.get("name", "")):
            fields = dict(name=f.get("name", ""), type=f.get("type", ""), date=f.get("date", ""))
            idxed = {}
    if idxed:
        for idx in sorted(idxed):
            f = idxed[idx]
            n = clean_name(f.get("name", ""))
            if not n:
                continue
            ds = [d for d in find_dates(f.get("date", ""), order, allot) if isinstance(d, dt.date)]
            fms.append(dict(n=n, r=role_of(f.get("type", "") + " " + re.sub(r"^[^(]*", "", f.get("name", ""))),
                            s=ds[0].isoformat() if ds else ""))
    elif fields.get("name"):
        fms = _combined(fields.get("name", ""), fields.get("type", ""), fields.get("date", ""), order, allot)
    codes |= set()  # AMFI codes are also found by ISIN later
    return dict(id=mf_id, name=name, bench=bench, allot=allot.isoformat() if allot else "",
                codes=sorted(codes), isins=sorted(set(ISIN.findall(text.upper()))), fms=fms)


def _combined(ntxt, ttxt, dtxt, order, allot):
    nm = split_marked(ntxt)
    if nm:
        raw_names = [(i, seg) for i, seg in sorted(nm.items())]
    else:
        raw_names = list(enumerate(split_names(ntxt), 1))
    people = []
    for i, seg in raw_names:
        n = clean_name(seg)
        if n and key_name(n) not in {key_name(p["n"]) for p in people}:
            people.append(dict(i=i, n=n, hint=" ".join(re.findall(r"\(([^)]*)\)?", seg))))
    if not people:
        return []
    tm, dm = split_marked(ttxt), split_marked(dtxt)

    def tok(p):   # the surname, or the whole name when the surname is an initial
        w = p["n"].split()
        return (w[-1] if len(w[-1]) > 2 else p["n"]).lower()

    def by_person(txt, marked, p, k):
        if marked and p["i"] in marked:
            return marked[p["i"]]
        last = tok(p)
        low = (txt or "").lower()
        if len(people) > 1 and len(last) > 2 and last in low:
            j = low.index(last) + len(last)
            nxt = len(low)
            for q in people:
                lq = tok(q)
                if q is not p and lq in low[j:]:
                    nxt = min(nxt, j + low[j:].index(lq))
            return txt[j:nxt]
        return None

    all_dates = [d for d in find_dates(dtxt, order, allot) if isinstance(d, dt.date)]
    t_parts = [x for x in re.split(r"\s*[;,|\n]\s*", ttxt or "") if x.strip()]
    out = []
    for k, p in enumerate(people):
        seg = by_person(dtxt, dm, p, k)
        if seg is not None:
            ds = [d for d in find_dates(seg, order, allot) if isinstance(d, dt.date)]
        elif len(all_dates) == len(people):
            ds = [all_dates[k]]
        elif len(all_dates) == 1:
            ds = all_dates
        else:
            ds = all_dates[k:k + 1]
        if not ds:   # a date written next to the name: "Mr. Nitin Gosar (w.e.f September 27, 2022)"
            ds = [d for d in find_dates(p["hint"], order, allot) if isinstance(d, dt.date)]
        tseg = by_person(ttxt, tm, p, k)
        if tseg is None:
            tseg = t_parts[k] if len(t_parts) == len(people) else (ttxt if len(t_parts) <= 1 else "")
        out.append(dict(n=p["n"], r=role_of(p["hint"] + " " + (tseg or "")), s=ds[0].isoformat() if ds else ""))
    return out


# ------------------------------------------------------------------ fetching
def _client():
    import httpx
    return httpx.Client(timeout=60, follow_redirects=True, headers={"User-Agent": UA})


KV_FUNDS = "https://raw.githubusercontent.com/captn3m0/india-mutual-funds-info/main/amfi_funds.csv"


def scheme_ids(c):
    """Every SSD id we can find: AMFI's scheme lists per fund house, with the public
    india-mutual-funds-info list (built from AMFI the same way) as a fallback."""
    ids, amcs, src = set(), set(), {}
    try:   # fallback list first: it also gives the fund-house ids
        r = c.get(KV_FUNDS)
        if r.status_code == 200:
            for line in r.text.splitlines()[1:]:
                p = line.split(",")
                if len(p) >= 2 and p[0].isdigit() and p[1].isdigit():
                    amcs.add(int(p[0])); ids.add(int(p[1]))
        src["public list"] = len(ids)
    except Exception as e:
        print("  public scheme list failed:", type(e).__name__)
    hdr = {"Accept": "application/json, text/plain, */*", "Referer": "https://www.amfiindia.com/otherdata/scheme-wise-dividend-history"}
    got = set()
    for a in sorted(amcs | set(range(1, 90))):
        try:
            r = c.get("https://www.amfiindia.com/api/populate-scheme", params={"MF_ID": str(a)}, headers=hdr)
            if r.status_code != 200: continue
            j = r.json(); j = j if isinstance(j, list) else j.get("data", [])
            for x in j or []:
                v = str((x or {}).get("scheme_id") or (x or {}).get("SD_Id") or "")
                if v.isdigit() and int(v) > 0: got.add(int(v))
        except Exception:
            pass
    src["AMFI lists"] = len(got)
    src["overlap"] = len(got & ids)
    ids |= got
    print("  scheme ids:", ", ".join(f"{k} {v}" for k, v in src.items()), flush=True)
    return sorted(amcs), ids


def refresh(history_dir, today=None, force=False, threads=8):
    """Every REFRESH_DAYS days: read every SSD, store parsed managers, note changes. Returns the stored state."""
    today = today or dt.date.today()
    d = os.path.join(history_dir, "managers")
    os.makedirs(d, exist_ok=True)
    cur_p, chg_p = os.path.join(d, "current.json"), os.path.join(d, "changes.json")
    cur = json.load(open(cur_p)) if os.path.exists(cur_p) else {"fetched": "", "schemes": {}}
    changes = json.load(open(chg_p)) if os.path.exists(chg_p) else []
    last = dt.date.fromisoformat(cur["fetched"]) if cur.get("fetched") else None
    if not force and last and cur.get("schemes") and cur.get("parser") == PARSER and (today - last).days < REFRESH_DAYS:
        return cur, changes
    print("Fund managers: reading AMFI scheme summary documents", flush=True)
    with _client() as c:
        try:
            amcs, ids = scheme_ids(c)
        except Exception as e:
            print("  scheme list failed:", type(e).__name__, e)
            amcs, ids = [], set()
        known = {int(k) for k in cur["schemes"]}
        if len(ids) < 0.8 * max(1, len(known)):
            ids |= known          # AMFI's list came back short: keep checking the ones we know
        if ids:
            ids |= set(range(max(ids) + 1, max(ids) + 151))   # the list can lag behind new schemes
        print(f"  {len(amcs)} fund houses, {len(ids)} ids to check", flush=True)

        def one(i):
            try:
                r = c.get(SSD_URL.format(i))
                if r.status_code != 200 or len(r.content) < 200 or b"<html" in r.content[:500].lower():
                    return i, None
                return i, parse_doc(r.content, i)
            except Exception:
                return i, "error"
        with ThreadPoolExecutor(threads) as pool:
            res = list(pool.map(one, sorted(ids)))
    new = {}
    errors = 0
    for i, doc in res:
        if doc == "error":
            errors += 1
            if str(i) in cur["schemes"]:
                new[str(i)] = cur["schemes"][str(i)]   # keep last known on a failed read
        elif doc:
            new[str(i)] = doc
    if not new or len(new) < 0.7 * len(cur["schemes"]):
        print(f"  only {len(new)} documents read (had {len(cur['schemes'])}): keeping the previous set")
        return cur, changes
    # changes: compare the set of managers, by person, for schemes read both times
    same_reader = cur.get("parser") == PARSER
    for k, doc in (new.items() if same_reader else []):
        old = cur["schemes"].get(k)
        if not old or not old.get("fms") or not doc.get("fms"):
            continue
        a = {key_name(x["n"]) for x in old["fms"]}
        b = {key_name(x["n"]) for x in doc["fms"]}
        if a != b:
            changes.append(dict(id=int(k), seen=today.isoformat(), before=[x["n"] for x in old["fms"]],
                                after=[x["n"] for x in doc["fms"]]))
    with_fm = sum(1 for x in new.values() if x.get("fms"))
    with_date = sum(1 for x in new.values() if any(f.get("s") for f in x.get("fms", [])))
    print(f"  read {len(new)} documents ({errors} failed): managers in {with_fm}, start dates in {with_date}; "
          f"{len(changes)} changes on record", flush=True)
    cur = {"fetched": today.isoformat(), "parser": PARSER, "schemes": new}
    json.dump(cur, open(cur_p, "w"), ensure_ascii=False, separators=(",", ":"))
    json.dump(changes, open(chg_p, "w"), ensure_ascii=False, indent=0)
    return cur, changes


# ------------------------------------------------------------------ to the page
ROLE_ONLY = re.compile(r"^(debt|equity|overseas|foreign|commodit\w*|arbitrage|portion|component|investments?|securities|fund|manager|primary|co|and|for|the|\s)+$", re.I)


def tidy(fms):
    """Split names written together ("A & Mr. B"), and drop role words read as names ("Debt Portion")."""
    out, seen = [], set()
    for f in fms:
        parts = [p for p in re.split(r"\s*(?:&|;|\band\b)\s*", f["n"]) if p.strip()]
        names = [clean_name(p) for p in parts]
        names = [n for n in names if n and not ROLE_ONLY.match(n)]
        hint = " ".join(p for p in parts if ROLE_ONLY.match(p.strip()))
        for n in names or ([f["n"]] if not ROLE_ONLY.match(f["n"]) else []):
            k = key_name(n)
            if k in seen: continue
            seen.add(k)
            out.append(dict(f, n=n, r=f["r"] or role_of(hint)))
    return out


def _toks(name):
    t = re.sub(r"\(.*?\)|formerly.*$|erstwhile.*$", " ", (name or "").lower())
    t = t.replace("&", " and ").replace("s and p", " ")
    stop = {"fund", "the", "of", "and", "plan", "scheme", "india", "s", "p", "bse", "nse", "mutual", "a"}
    return [w for w in re.findall(r"[a-z0-9]+", t) if w not in stop]


def _words(name):
    return set(_toks(name))


def same_scheme(a, b):
    """Do two scheme names plausibly name the same scheme? (guards against ISINs filed under the wrong scheme).
    Leading words both share (the fund house, "Nifty", ...) are left out, so only the distinguishing part counts."""
    x, y = _toks(a), _toks(b)
    i = 0
    while i < min(len(x), len(y)) and x[i] == y[i]: i += 1
    x, y = set(x[i:]), set(y[i:])
    if not x or not y: return True
    return len(x & y) / min(len(x), len(y)) >= 0.5

def lead_order(fms, asset_class):
    """Lead manager first: the primary one for the fund's main asset, then others by start date."""
    def main_ok(f):
        if asset_class in ("Debt",):
            return f["r"] not in ("o", "e", "g")
        if asset_class in ("Equity", "Index Fund", "ETF", "Hybrid"):
            return f["r"] not in ("o", "d", "g", "a") or asset_class == "Hybrid" and f["r"] in ("d",)
        return f["r"] != "o"
    pool = [f for f in fms if main_ok(f)] or list(fms)
    lead = next((f for f in pool if f["r"] == "p"), pool[0])
    rest = sorted([f for f in fms if f is not lead], key=lambda f: (not main_ok(f), f.get("s") or "9999"))
    return [lead] + rest
