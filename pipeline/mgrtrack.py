"""Running fund-manager history (v4.6), updated every night from AMFI's scheme summary documents.

managers.py reads the documents (every 3 days) and mfpipe.manager_data matches them to funds and puts the lead first.
This module keeps, per fund (scheme id), what that reading cannot show on its own:

  history/managers/team.json   - every manager stint: [name, role, start (from the document), end, first seen, last seen]
                                 an open stint has end = None; a stint closes when the person is no longer listed
  history/managers/leads.json  - the lead manager over time, newest first: [name, start, end, first seen, last seen]
  history/managers/events.json - what changed and when we saw it: [date seen, scheme id, kind, name, role, earlier role]
                                 kind: "joined", "left", "new lead", "role"

Dates: 'start' is the date the fund house gives for the person taking charge. 'end' is that of the successor when one is
named, else the first reading in which the person no longer appears. 'seen' dates are when this pipeline read them.
The first run records today's teams as the starting point (no events).
"""
import json, os

ROLE = {"p": "Primary", "c": "Co-manager", "e": "Equity", "d": "Debt", "o": "Overseas", "g": "Commodities", "a": "Arbitrage", "": ""}


def _load(p, empty):
    try:
        return json.load(open(p, encoding="utf-8")) if os.path.exists(p) else empty
    except Exception:
        return empty


def _key(name):
    import pastmgr
    return pastmgr.norm(name or "")


def _same(a, b):
    import pastmgr
    return pastmgr.same_person(_key(a), _key(b))


def update(history_dir, mg, seen):
    """mg: {sid: [[name, role, start], ...]} with the lead first (today's reading). seen: the date the documents were read.
    Returns (team, leads, events) as stored. Re-running on the same reading changes nothing."""
    d = os.path.join(history_dir, "managers")
    os.makedirs(d, exist_ok=True)
    tp, lp, ep = (os.path.join(d, f) for f in ("team.json", "leads.json", "events.json"))
    team, leads, events = _load(tp, {}), _load(lp, {}), _load(ep, [])
    first_run = not team
    new_events = []
    for sid, lst in mg.items():
        k = str(sid)
        if not lst: continue
        cur = team.setdefault(k, [])
        open_ = [s for s in cur if s[3] is None]
        now = []
        for n, r, s in lst:            # one entry per person (a document can list someone twice, spelt two ways)
            if n and not any(_same(n, m) for m, _, _ in now): now.append((n, r, s))
        # stints of people still listed: keep open, note role changes
        for n, r, s in now:
            st = next((x for x in open_ if _same(x[0], n)), None)
            if st:
                if st[1] != r and not first_run:
                    new_events.append([seen, int(sid), "role", n, ROLE.get(r, r), ROLE.get(st[1], st[1])])
                st[1] = r; st[5] = seen
                if s and (not st[2] or s != st[2]): st[2] = s
            else:
                cur.append([n, r, s, None, seen, seen])
                if not first_run: new_events.append([seen, int(sid), "joined", n, ROLE.get(r, r), None])
        # people no longer listed: close their stint
        for st in open_:
            if not any(_same(st[0], n) for n, _, _ in now):
                st[3] = seen
                if not first_run: new_events.append([seen, int(sid), "left", st[0], ROLE.get(st[1], st[1]), None])
        # the lead over time
        ln, lr, ls = now[0]
        chain = leads.setdefault(k, [])
        if chain and chain[0][2] is None and _same(chain[0][0], ln):
            chain[0][4] = seen
            if ls and chain[0][1] != ls: chain[0][1] = ls
        elif not chain or not _same(chain[0][0], ln) or chain[0][2] is not None:
            if chain and chain[0][2] is None:
                chain[0][2] = ls if ls and ls >= (chain[0][1] or "") else seen
            chain.insert(0, [ln, ls, None, seen, seen])
            if not first_run and len(chain) > 1: new_events.append([seen, int(sid), "new lead", ln, ROLE.get(lr, lr), chain[1][0]])
    # do not log the same event twice (the documents are read every 3 days, the pipeline runs nightly)
    have = {tuple(e[1:5]) + (e[0],) for e in events}
    for e in new_events:
        if tuple(e[1:5]) + (e[0],) not in have: events.append(e)
    json.dump(team, open(tp, "w", encoding="utf-8"), ensure_ascii=False, separators=(",", ":"))
    json.dump(leads, open(lp, "w", encoding="utf-8"), ensure_ascii=False, separators=(",", ":"))
    json.dump(events, open(ep, "w", encoding="utf-8"), ensure_ascii=False, indent=0)
    print(f"Manager history: {len(team)} funds tracked; {sum(1 for v in leads.values() if len(v) > 1)} with a lead change seen; "
          f"{len(events)} events on record ({len(new_events)} new)" + (" (first reading: starting point recorded)" if first_run else ""), flush=True)
    return team, leads, events
