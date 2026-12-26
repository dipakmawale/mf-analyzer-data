// Explore funds: ranked lists within a category, recently launched funds and open NFOs, plus a rule-based ask box.
// Everything runs in this browser on the data already in the page; nothing typed here is sent anywhere.
(function () {
  'use strict';
  const $ = (id) => document.getElementById(id);
  const root = $('view-ex');
  if (!root || !window.MFAPP) return;
  const el = (tag, attrs, ...kids) => {
    const e = document.createElement(tag);
    if (attrs) for (const [k, v] of Object.entries(attrs)) { if (v == null || v === false) continue; if (k === 'class') e.className = v; else if (k === 'text') e.textContent = v; else if (k.startsWith('on')) e.addEventListener(k.slice(2), v); else e.setAttribute(k, v === true ? '' : v); }
    for (const k of kids) if (k != null && k !== false) e.append(k instanceof Node ? k : document.createTextNode(String(k)));
    return e;
  };
  const pct = (v, signed = true) => (v == null || isNaN(v) ? '–' : (signed && v > 0 ? '+' : '') + (v * 100).toFixed(1) + '%');
  const pts = (v) => (v == null || isNaN(v) ? '–' : `${v > 0 ? '+' : v < 0 ? '-' : ''}${Math.abs(v * 100).toFixed(1)} pts`);
  const tone = (e, v) => { if (v < 0) e.classList.add('neg'); return e; };
  const MON = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
  const fDay = (iso) => { if (!iso) return '–'; const [y, m, d] = iso.split('-').map(Number); return `${String(d).padStart(2, '0')} ${MON[m - 1]} ${y}`; };
  const days = (a, b) => Math.round((Date.parse(b) - Date.parse(a)) / 864e5);
  const PERIODS = ['1M', '3M', '6M', '1Y', '3Y', '5Y'];
  const PLAB = ['1 month', '3 months', '6 months', '1 year', '3 years', '5 years'];
  const AC_LABEL = { Equity: 'equity', Debt: 'debt', Hybrid: 'hybrid', 'Index Fund': 'index fund', ETF: 'ETF', 'Fund of Funds - Domestic': 'fund of funds (domestic)', 'Fund of Funds - Overseas': 'fund of funds (overseas)', 'Life Cycle Fund': 'life cycle', 'Solution Oriented (legacy)': 'solution oriented' };
  const BY = {
    ret: { label: () => `${PLAB[S.period]} return`, short: () => PERIODS[S.period] + (S.period >= 4 ? '*' : ''), get: (r) => r[11][S.period] },
    steady: { label: () => 'beats category', short: () => 'Beats category', get: (r) => r[22] },
    vol: { label: () => 'lowest volatility', short: () => 'Volatility', get: (r) => r[19], low: true },
    mdd: { label: () => 'smallest worst fall', short: () => 'Worst fall', get: (r) => r[20] },
    sharpe: { label: () => 'Sharpe ratio', short: () => 'Sharpe', get: (r) => r[21] },
    sortino: { label: () => 'Sortino ratio', short: () => 'Sortino', get: (r) => (r[31] ? r[31][2] : null) },
    alpha: { label: () => 'alpha', short: () => 'Alpha', get: (r) => (r[31] ? r[31][5] : null) },
    rating: { label: () => 'rating', short: () => 'Rating', get: (r) => r[30] },
  };
  const DEF = { mode: 'top', cat: '*Equity', plan: 'Direct', option: 'Growth', by: 'ret', period: 4, n: 10, close: false, house: null, win: 30, ncat: '*All' };
  let showSmall = false;   // small funds (under ₹500 Cr) are hidden from the top lists until shown; the choice lasts while the page is open
  const SMALL = 500;
  const MX = () => window.MFX;
  const isSmall = (r) => { const X = MX(); return !!(X && r[26] != null && X.small(r[26])); };
  const mgrYears = () => (S.by === 'ret' ? [1, 1, 1, 1, 3, 5][S.period] : 3);
  let S = { ...DEF, asked: new Set() };
  let T = null;   // lookups built from the current data

  // ---------------------------------------------------------------- lookups
  function index(D) {
    const groups = D.dict.group.map((g) => { const [ac, cat] = g.split(' | '); return { ac, cat, key: ac + '|' + cat }; });
    const cats = new Map();   // key -> { ac, cat, open: has open-ended funds }
    for (const r of D.rows) {
      const g = groups[r[7]]; if (!g) continue;
      const c = cats.get(g.key) || { ac: g.ac, cat: g.cat, key: g.key, n: 0, open: false };
      c.n++; if ((r[29] || 0) !== 2) c.open = true; cats.set(g.key, c);
    }
    const acs = [...new Set([...cats.values()].map((c) => c.ac))].sort((a, b) => Object.keys(AC_LABEL).indexOf(a) - Object.keys(AC_LABEL).indexOf(b));
    const houses = D.dict.house.map((h, i) => ({ i, name: h, short: h.replace(/\s+mutual fund$/i, '').trim() }));
    T = { D, groups, cats, acs, houses };
  }
  const catOf = (r) => T.groups[r[7]];
  const planName = (r) => T.D.dict.plan[r[4]], optName = (r) => T.D.dict.option[r[5]];
  const catLabel = (key) => { if (!key || key[0] === '*') return null; const c = T.cats.get(key); return c ? c.cat : key; };
  const isLive = (r) => r[8] != null && !/segregat/i.test(r[3] || '');
  const typeOf = (r) => ['Open-ended', 'Interval', 'Close-ended'][r[29] || 0];

  // ---------------------------------------------------------------- top funds
  function planOk(r) {
    const g = catOf(r), opt = optName(r);
    if (g.ac === 'ETF') return S.option === 'Growth';          // ETFs have one plan; their units grow like a Growth option
    if (planName(r) !== S.plan) return false;
    return S.option === 'Growth' ? opt === 'Growth' : /^IDCW/.test(opt);
  }
  function ranked(key) {
    const B = BY[S.by], keep = new Map();
    for (const r of T.D.rows) {
      const g = catOf(r);
      if (!g || g.key !== key || !isLive(r) || !planOk(r)) continue;
      if (!S.close && (r[29] || 0) === 2) continue;
      const v = B.get(r);
      if (v == null || isNaN(v)) continue;
      if (S.by !== 'ret' && r[11][4] == null) continue;          // risk measures need 3 years of history
      const id = r[26] != null ? r[26] : r[1] + '|' + r[2];      // one row per fund: its main Growth plan, as in the pipeline
      const prev = keep.get(id), pm = (x) => (x[34] === 0 ? 1 : 0);
      if (!prev || pm(r) < pm(prev) || (pm(r) === pm(prev) && r[0] < prev[0])) keep.set(id, r);
    }
    const list = [...keep.values()];
    // equal figures after rounding: fall back on Fund Analyzer's own category rank, so both tabs agree
    const pr = (r) => (S.by === 'ret' && r[14] && r[14][S.period] != null ? r[14][S.period] : 1e9);
    list.sort((a, b) => { const x = B.get(a), y = B.get(b); return (B.low ? x - y : y - x) || (pr(a) - pr(b)) || ((b[11][4] ?? -9) - (a[11][4] ?? -9)) || a[0] - b[0]; });
    return list;
  }
  function topRows() {
    let hidden = 0;
    if (S.cat[0] === '*') {   // leader of each category
      const ac = S.cat.slice(1), out = [];
      for (const c of [...T.cats.values()].filter((c) => (ac === 'All' || c.ac === ac) && (S.close || c.open)).sort((a, b) => a.ac.localeCompare(b.ac) || a.cat.localeCompare(b.cat))) {
        const l = ranked(c.key);
        if (l.length < 3) continue;
        const ok = (r) => (S.house == null || r[1] === S.house) && (showSmall || !isSmall(r));   // with a fund house: its best fund in each category
        const i = l.findIndex(ok);
        if (i >= 0) { out.push({ r: l[i], rank: i + 1, of: l.length, cat: c.cat }); hidden += l.slice(0, i).filter((r) => (S.house == null || r[1] === S.house) && isSmall(r)).length; }
      }
      return { rows: out, total: out.length, hidden };
    }
    const l = ranked(S.cat);
    const all = l.map((r, i) => ({ r, rank: i + 1, of: l.length })), mine = S.house == null ? all : all.filter((x) => x.r[1] === S.house);
    const big = showSmall ? mine : mine.filter((x) => !isSmall(x.r));
    const rows = big.slice(0, S.n === Infinity ? big.length : S.n);
    // small funds that would have been in this list: those ranked above the last row shown (all of them when showing every fund)
    const lastRank = S.n === Infinity || !rows.length ? Infinity : rows[rows.length - 1].rank;
    hidden = showSmall ? 0 : mine.filter((x) => isSmall(x.r) && x.rank < lastRank).length;
    return { rows, total: big.length, of: l.length, hidden };
  }

  // ---------------------------------------------------------------- new funds
  function launches() {
    const asof = T.D.asof, by = new Map();
    for (const r of T.D.rows) {
      if (!r[27] || days(r[27], asof) > S.win || !isLive(r)) continue;
      if (!S.close && (r[29] || 0) === 2) continue;
      if (S.house != null && r[1] !== S.house) continue;
      const g = catOf(r);
      if (S.ncat !== '*All' && (S.ncat[0] === '*' ? g.ac !== S.ncat.slice(1) : g.key !== S.ncat)) continue;
      const id = r[26] != null ? r[26] : r[1] + '|' + r[2];
      const e = by.get(id) || { rows: [] }; e.rows.push(r); by.set(id, e);
    }
    const pref = (r) => { const p = planName(r), o = optName(r); return p === 'Direct' && o === 'Growth' ? 0 : p === 'Regular' && o === 'Growth' ? 1 : o === 'ETF units' ? 2 : 3; };
    return [...by.values()].map((e) => { e.rows.sort((a, b) => pref(a) - pref(b) || a[0] - b[0]); return { r: e.rows[0], plans: e.rows.length }; })
      .sort((a, b) => b.r[27].localeCompare(a.r[27]) || a.r[2].localeCompare(b.r[2]));
  }
  function nfos() {
    const L = T.D.nfo;
    if (!Array.isArray(L)) return null;
    return L.filter((f) => (S.close || !/close/i.test(f.type || '')) && (S.house == null || T.houses[S.house].name.toLowerCase() === String(f.house).toLowerCase()));
  }

  // ---------------------------------------------------------------- the ask box
  const NUM = { one: 1, three: 3, five: 5, six: 6, twelve: 12, ten: 10, twenty: 20 };
  const SYN = [   // phrase people use -> words of the category name it means
    [/\b(elss|tax ?sav(er|ing)s?)\b/, 'elss'], [/\b(large ?cap|blue ?chip)\b/, 'large cap'], [/\b(mid ?cap)\b/, 'mid cap'], [/\b(small ?cap)\b/, 'small cap'],
    [/\b(flexi ?cap|flexi)\b/, 'flexi cap'], [/\b(multi ?cap)\b/, 'multi cap'], [/\blarge and mid\b|\blarge mid\b/, 'large and mid cap'],
    [/\bsector(al|s)?\b/, 'sectoral'], [/\bthematic\b/, 'thematic'], [/\bbalanced advantage\b|\bbaf\b|\bdynamic asset allocation\b/, 'balanced advantage'],
    [/\baggressive hybrid\b/, 'aggressive hybrid'], [/\bconservative hybrid\b/, 'conservative hybrid'], [/\bmulti ?asset\b/, 'multi asset allocation'],
    [/\bshort duration\b/, 'short term'], [/\bmedium duration\b/, 'medium term'], [/\blong duration\b/, 'long term'], [/\bultra short( duration)?\b/, 'ultra short term'],
    [/\blow duration\b/, 'ultra short to short term'], [/\bdynamic bond\b/, 'dynamic term'], [/\bfloat(er|ing)\b/, 'floating interest rates'],
    [/\bbanking and psu\b|\bpsu (debt|bond)\b/, 'banking and psu debt'], [/\bcorporate bonds?\b/, 'corporate bond'], [/\bgold etfs?\b/, 'etf gold'], [/\bsilver etfs?\b/, 'etf silver'], [/\b(fmps?|fixed maturity( plans?)?)\b/, 'fixed term plan'],
  ];
  const AC_WORDS = [[/\bequity\b/, 'Equity'], [/\bdebt\b/, 'Debt'], [/\bhybrid\b/, 'Hybrid'], [/\bindex funds?\b/, 'Index Fund'], [/\betfs?\b/, 'ETF'], [/\b(fund of funds|fofs?)\b/, null]];
  const norm = (s) => ' ' + s.toLowerCase().replace(/&/g, ' and ').replace(/[^a-z0-9.]+/g, ' ').replace(/\s+/g, ' ').trim() + ' ';
  const catKeys = (c) => {
    const base = c.cat.replace(/\(close-ended\)|\(combined, pre-2026 label\)/gi, '').replace(/\bfunds?\b/gi, '');
    const parts = c.ac === 'ETF' || c.ac === 'Index Fund' ? [] : base.split(/\s+-\s+|\//);
    return [...new Set([base.replace(/\//g, ' '), ...parts].map((x) => norm(x).trim()).filter((k) => k.length >= 3))];
  };

  function parse(q) {
    let t = norm(q);
    const set = {}, said = [];
    for (const [rx, w] of Object.entries(NUM)) t = t.replace(new RegExp(`\\b${rx}\\b`, 'g'), String(w));
    // new funds and NFOs
    if (/\b(nfos?|new fund offers?|open for (investment|subscription)|subscribe)\b/.test(t)) { set.mode = 'new'; set.focus = 'nfo'; said.push('NFO'); }
    else if (/\b(new|newly|launch(ed|es)?|recent(ly)?|latest)\b/.test(t)) { set.mode = 'new'; said.push('new'); }
    if (set.mode === 'new') {
      if (/\b(7 days?|1 week|a week|this week|last week|past week)\b/.test(t)) set.win = 7;
      else if (/\b(3 months?|90 days?|quarter)\b/.test(t)) set.win = 90;
      else if (/\b(1 month|a month|this month|last month|past month|30 days?)\b/.test(t)) set.win = 30;
    } else {
      const m = /\b(\d+)\s*(m|mo|mos|month|months|y|yr|yrs|year|years)\b/.exec(t);
      if (m) { const n = +m[1], yr = /^y/.test(m[2]); const k = yr ? { 1: 3, 3: 4, 5: 5 }[n] : { 1: 0, 3: 1, 6: 2, 12: 3, 36: 4, 60: 5 }[n]; if (k != null) { set.period = k; set.by = 'ret'; } }
      const c = /\btop (\d+)\b/.exec(t) || /\b(\d+) (best|top)\b/.exec(t);
      if (c && +c[1] > 0 && +c[1] <= 200 && !(m && m.index === c.index)) set.n = +c[1];
      if (/\b(all|every) (funds|of them)\b/.test(t)) set.n = Infinity;
    }
    // what to rank by
    if (/\b(steady|steadiest|steadier|consistent|consistency|consistently)\b/.test(t)) set.by = 'steady';
    else if (/\b(low(est)? (risk|volatility)|least (risky|volatile)|safest|safe|less risky|stable)\b/.test(t)) set.by = 'vol';
    else if (/\b(worst fall|drawdown|smallest fall|fell (the )?least|downside)\b/.test(t)) set.by = 'mdd';
    else if (/\b(sharpe)\b/.test(t)) set.by = 'sharpe';
    else if (/\b(sortino)\b/.test(t)) set.by = 'sortino';
    else if (/\b(alpha)\b/.test(t)) set.by = 'alpha';
    else if (/\b(rated|ratings?|stars?|risk adjusted)\b/.test(t)) set.by = 'rating';
    if (set.by && set.by !== 'ret' && set.period == null) set.period = DEF.period;
    // plan, option, close-ended
    if (/\bdirect\b/.test(t)) set.plan = 'Direct'; else if (/\bregular\b/.test(t)) set.plan = 'Regular';
    if (/\b(idcw|dividend payout|payout|dividend option|income distribution)\b/.test(t)) set.option = 'IDCW'; else if (/\bgrowth\b/.test(t)) set.option = 'Growth';
    if (/\b(close ?ended|closed ended|fmps?|fixed maturity|fixed term)\b/.test(t)) set.close = true;
    // fund house
    const hs = T.houses.filter((h) => h.short.length >= 3).map((h) => ({ h, k: norm(h.short).trim() })).filter((x) => t.includes(' ' + x.k + ' ')).sort((a, b) => b.k.length - a.k.length);
    if (hs.length) { set.house = hs[0].h.i; t = t.replace(' ' + hs[0].k + ' ', ' '); }
    // category: the longest category name (or common name for it) found in the question
    let tc = t;
    for (const [rx, w] of SYN) tc = tc.replace(rx, ' ' + w + ' ');
    tc = norm(tc);
    const want = set.close ? 2 : 0;
    let best = null;
    for (const c of T.cats.values()) {
      for (const k of catKeys(c)) {
        const hit = tc.includes(' ' + k + ' ') || (c.ac === 'ETF' && tc.includes(' ' + k.replace(/^etf /, '') + ' etf '));
        if (!hit) continue;
        const closed = /close-ended/.test(c.cat) ? 2 : 0;
        // longest phrase wins; then the right open/close-ended variant, the bigger category, and equity over a same-named debt category
        const score = k.length * 100 + (closed === want ? 50 : 0) + (/pre-2026/.test(c.cat) ? -400 : 0) + (c.ac === 'Equity' ? 20 : 0) + Math.min(19, Math.log2(c.n + 1));
        if (!best || score > best.score) best = { c, score };
      }
    }
    const acHit = AC_WORDS.find(([rx]) => rx.test(t));
    if (best) { if (set.mode === 'new') set.ncat = best.c.key; else set.cat = best.c.key; }
    else if (acHit && acHit[1]) { if (set.mode === 'new') set.ncat = '*' + acHit[1]; else set.cat = '*' + acHit[1]; }
    else if (/\b(leaders?|every category|each category|all categories|best in (each|every))\b/.test(t) && set.mode !== 'new') set.cat = '*All';
    return set;
  }
  function ask(q) {
    if (!T) return;
    const set = parse(q);
    const keys = Object.keys(set).filter((k) => k !== 'focus');
    if (!keys.length) {
      msg('Nothing in that question matched a category, period or list. Try one of the examples below, such as "top 10 flexi cap by 5 years" or "new funds this month".');
      return;
    }
    msg('');
    const mode = set.mode || 'top';
    // a new question starts from the defaults, so earlier answers don't leak into it
    S = { ...DEF, asked: new Set(keys), focus: set.focus };   // showSmall is kept: it lasts while the page is open
    Object.assign(S, set); S.mode = mode;
    if (mode === 'top' && set.cat == null && set.house != null) S.cat = '*All';
    render();
    const box = $('ex-result'); if (box && box.getBoundingClientRect().top > window.innerHeight * 0.7) box.scrollIntoView({ behavior: 'smooth', block: 'start' });
  }
  const msg = (t) => { const m = $('ex-msg'); if (!m) return; m.textContent = t; m.hidden = !t; };

  // ---------------------------------------------------------------- page
  const EXAMPLES = ['Top 10 flexi cap by 3 years', 'Best large cap over 1 year', 'Steadiest ELSS', 'Lowest risk aggressive hybrid', 'Leaders of every equity category', 'New funds this month', 'Open NFOs'];
  function seg(label, opts, cur, on) {
    return el('div', { class: 'seg', role: 'radiogroup', 'aria-label': label }, ...opts.map(([v, t]) => el('button', { type: 'button', role: 'radio', 'aria-checked': String(v === cur), class: v === cur ? 'on' : '', text: t, onclick: () => on(v) })));
  }
  function set(k, v) { S[k] = v; S.asked.delete(k); render(); }
  function catSelect(k, leadersLabel) {
    const s = el('select', { 'aria-label': 'Category', onchange: (e) => set(k, e.target.value) });
    const g0 = el('optgroup', { label: leadersLabel });
    for (const ac of ['All', ...T.acs]) g0.append(el('option', { value: '*' + ac, text: ac === 'All' ? (k === 'cat' ? 'Every category' : 'All categories') : (k === 'cat' ? `Every ${AC_LABEL[ac] || ac} category` : `All ${AC_LABEL[ac] || ac}`) }));
    s.append(g0);
    for (const ac of T.acs) {
      const g = el('optgroup', { label: ac });
      [...T.cats.values()].filter((c) => c.ac === ac && (S.close || c.open)).sort((a, b) => a.cat.localeCompare(b.cat)).forEach((c) => g.append(el('option', { value: c.key, text: c.cat })));
      s.append(g);
    }
    s.value = S[k];
    if (s.value !== S[k]) { S[k] = k === 'cat' ? DEF.cat : DEF.ncat; s.value = S[k]; }
    return s;
  }
  function houseSelect() {
    const s = el('select', { 'aria-label': 'Fund house', onchange: (e) => set('house', e.target.value === '' ? null : +e.target.value) }, el('option', { value: '', text: 'All fund houses' }));
    T.houses.slice().sort((a, b) => a.short.localeCompare(b.short)).forEach((h) => s.append(el('option', { value: String(h.i), text: h.short })));
    s.value = S.house == null ? '' : String(S.house);
    return s;
  }
  function filters() {
    const close = el('label', { class: 'chk' }, el('input', { type: 'checkbox', checked: S.close || null, onchange: (e) => set('close', e.target.checked) }), 'Include close-ended funds');
    if (S.mode === 'top') {
      const by = el('select', { 'aria-label': 'Rank by', onchange: (e) => { const [b, p] = e.target.value.split(':'); S.by = b; if (p != null) S.period = +p; S.asked.delete('by'); S.asked.delete('period'); render(); } },
        ...PERIODS.map((p, k) => el('option', { value: 'ret:' + k, text: `${PLAB[k]} return` })),
        el('option', { value: 'rating', text: 'Rating' }), el('option', { value: 'steady', text: 'Beats category' }), el('option', { value: 'vol', text: 'Lowest volatility' }), el('option', { value: 'mdd', text: 'Smallest worst fall' }),
        el('option', { value: 'sharpe', text: 'Sharpe ratio' }), el('option', { value: 'sortino', text: 'Sortino ratio' }), el('option', { value: 'alpha', text: 'Alpha' }));
      by.value = S.by === 'ret' ? 'ret:' + S.period : S.by;
      const n = el('select', { 'aria-label': 'How many', onchange: (e) => set('n', e.target.value === 'all' ? Infinity : +e.target.value) },
        ...[5, 10, 25].map((v) => el('option', { value: String(v), text: `Top ${v}` })), el('option', { value: 'all', text: 'All' }));
      n.value = S.n === Infinity ? 'all' : String(S.n);
      if (![5, 10, 25].includes(S.n) && S.n !== Infinity) n.append(el('option', { value: String(S.n), text: `Top ${S.n}`, selected: true }));
      const leaders = S.cat[0] === '*';
      return el('div', { class: 'exf' },
        el('label', null, 'Category', catSelect('cat', 'Leader of each category')),
        el('label', null, 'Rank by', by),
        el('label', { class: leaders ? 'dim' : null }, 'Show', n),
        el('div', { class: 'lab' }, el('span', { text: 'Plan' }), seg('Plan', [['Direct', 'Direct'], ['Regular', 'Regular']], S.plan, (v) => set('plan', v))),
        el('div', { class: 'lab' }, el('span', { text: 'Option' }), seg('Option', [['Growth', 'Growth'], ['IDCW', 'IDCW']], S.option, (v) => set('option', v))),
        el('label', null, 'Fund house', houseSelect()), close);
    }
    return el('div', { class: 'exf' },
      el('div', { class: 'lab' }, el('span', { text: 'Launched in the last' }), seg('Window', [[7, '7 days'], [30, '30 days'], [90, '3 months']], S.win, (v) => set('win', v))),
      el('label', null, 'Category', catSelect('ncat', 'All')), el('label', null, 'Fund house', houseSelect()), close);
  }
  function understood() {
    const box = el('div', { class: 'under' });
    const chips = [];
    const add = (k, text) => { if (S.asked.has(k)) chips.push(el('span', { class: 'uchip' }, text, el('button', { type: 'button', 'aria-label': 'Remove ' + text, text: '×', onclick: () => { S[k] = DEF[k]; S.asked.delete(k); if (k === 'by') S.period = DEF.period; render(); } }))); };
    if (S.mode === 'top') {
      add('cat', S.cat[0] === '*' ? `Leader of each ${S.cat === '*All' ? '' : (AC_LABEL[S.cat.slice(1)] || S.cat.slice(1)) + ' '}category` : catLabel(S.cat));
      if (S.asked.has('period') || S.asked.has('by')) add(S.asked.has('by') ? 'by' : 'period', BY[S.by].label());
      add('n', S.n === Infinity ? 'All' : `Top ${S.n}`);
      add('plan', S.plan); add('option', S.option);
    } else {
      add('mode', S.focus === 'nfo' ? 'Open NFOs' : 'New funds'); add('win', S.win === 90 ? 'Last 3 months' : `Last ${S.win} days`);
      add('ncat', S.ncat[0] === '*' ? 'All ' + (AC_LABEL[S.ncat.slice(1)] || '') : catLabel(S.ncat));
    }
    if (S.house != null) add('house', T.houses[S.house].short);
    add('close', 'Close-ended included');
    if (!chips.length) return box;
    box.append(el('span', { class: 'ul', text: 'Understood:' }), ...chips);
    return box;
  }

  // tables
  function nameCell(r, sub, marks) {
    const hs = sub ? el('div', { class: 'hs', text: sub }) : null;
    if (hs && marks) {
      const X = MX();
      if (isSmall(r)) hs.append(el('span', { class: 'tag', text: 'small', title: 'Fund Size (Corpus) under ₹500 Cr' }));
      if (X && r[26] != null && X.newer(r[26], mgrYears())) { const m = X.mgr(r[26]); hs.append(X.badge('new mgr', `Current managers since ${X.mon(m.since)}: ${X.beforeText(r[26], mgrYears()) === 'mostly' ? 'most' : 'part'} of this period is the earlier manager's record`)); }
    }
    return el('td', { class: 'fn' }, el('button', { class: 'fbtn', type: 'button', title: 'Open in Fund Analyzer', text: r[2], onclick: () => window.MFAPP.openFund(r[0]) }), hs);
  }
  const sizeOf = (r) => { const X = MX(), z = X && r[26] != null ? X.size(r[26]) : null; return z ? z.now : null; };
  const num = (v, f, strong, neg) => { const td = el('td', { text: f(v) }); if (strong) td.classList.add('nb'); if (neg !== false) tone(td, v); return td; };
  function topTable(res) {
    const leaders = S.cat[0] === '*';
    const head = [['Fund', null], leaders ? ['Category', null, 'txt'] : null, ['Fund Size (Corpus, ₹ Cr)', null, 'wrap'], ['Rating', () => set('by', 'rating'), null, S.by === 'rating'], ...PERIODS.map((p, k) => [p + (k >= 4 ? '*' : ''), () => { S.by = 'ret'; S.period = k; S.asked.delete('by'); S.asked.delete('period'); render(); }, null, S.by === 'ret' && S.period === k]),
      [`vs category (${PERIODS[S.period]})`, null], ['Beats category', () => set('by', 'steady'), null, S.by === 'steady'], ['Volatility', () => set('by', 'vol'), null, S.by === 'vol'],
      ['Worst fall', () => set('by', 'mdd'), null, S.by === 'mdd'], ['Sharpe', () => set('by', 'sharpe'), null, S.by === 'sharpe'],
      ['Sortino', () => set('by', 'sortino'), null, S.by === 'sortino'], ['Alpha', () => set('by', 'alpha'), null, S.by === 'alpha']].filter(Boolean);
    const tr = el('tr', null, ...head.map(([h, on, cls, cur]) => el('th', { class: [cls, on ? 'click' : null, cur ? 'cur' : null].filter(Boolean).join(' ') || null, title: on ? 'Rank by this' : null, onclick: on, text: h + (cur ? (BY[S.by].low ? ' ▲' : ' ▼') : '') })));
    const tb = el('tbody');
    for (const { r, rank, of, cat } of res.rows) {
      const house = T.houses[r[1]].short;
      const fn = nameCell(r, leaders ? `${house} · rank ${rank} of ${of}` : house, true);
      const sz = sizeOf(r), szc = el('td', { text: sz == null ? '–' : (sz >= 100 ? Math.round(sz).toLocaleString('en-IN') : sz.toFixed(sz >= 10 ? 0 : 1)) });
      if (!leaders) { fn.classList.add('hasrk'); fn.prepend(el('span', { class: 'rk', text: rank + '.' })); }
      const k = S.period;
      const st = el('td', { class: 'stars' + (r[30] == null ? ' nr' : ''), title: r[30] == null ? 'Not rated' : r[30] + ' of 5 stars' }, r[30] == null ? '–' : '★'.repeat(r[30]), r[30] == null ? null : el('span', { class: 'off', text: '★'.repeat(5 - r[30]) }));
      if (S.by === 'rating') st.classList.add('nb');
      tb.append(el('tr', null, fn, leaders ? el('td', { class: 'txt', text: cat }) : null, szc, st,
        ...r[11].map((v, i) => num(v, pct, S.by === 'ret' && i === k)),
        num(r[11][k] != null && r[12][k] != null ? r[11][k] - r[12][k] : null, pts),
        num(r[22], (v) => (v == null ? '–' : Math.round(v * 100) + '%'), S.by === 'steady', false),
        num(r[19], (v) => pct(v, false), S.by === 'vol', false), num(r[20], pct, S.by === 'mdd', false),
        num(r[21], (v) => (v == null ? '–' : v.toFixed(2)), S.by === 'sharpe', false),
        num(r[31] ? r[31][2] : null, (v) => (v == null ? '–' : v.toFixed(2)), S.by === 'sortino', false),
        num(r[31] ? r[31][5] : null, (v) => pct(v), S.by === 'alpha')));
    }
    return el('div', { class: 'scroll' }, el('table', { class: 'ptable extable' }, el('thead', null, tr), tb));
  }
  function launchTable(L) {
    const tr = el('tr', null, ...['Fund', 'Launched', 'Fund house', 'Category', 'Type', 'Since launch', 'NAV'].map((h, i) => el('th', { class: i >= 2 && i <= 4 ? 'txt' : null, text: h })));
    const tb = el('tbody');
    for (const { r, plans } of L) {
      tb.append(el('tr', null, nameCell(r, `${plans} plan${plans > 1 ? 's' : ''} · showing ${planName(r) === 'Single plan (ETF / legacy)' ? 'ETF units' : planName(r) + ' ' + optName(r)}`),
        el('td', { text: fDay(r[27]) }), el('td', { class: 'txt', text: T.houses[r[1]].short }), el('td', { class: 'txt', text: catOf(r).cat }), el('td', { class: 'txt', text: typeOf(r) }),
        num(r[28], pct), el('td', { text: r[8] != null ? '₹' + r[8].toLocaleString('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 }) : '–' })));
    }
    return el('div', { class: 'scroll' }, el('table', { class: 'ptable extable' }, el('thead', null, tr), tb));
  }
  const nfoType = (t) => (/close/i.test(t || '') ? 'Close-ended' : /interval/i.test(t || '') ? 'Interval' : /open/i.test(t || '') ? 'Open-ended' : t || '–');
  const nfoMin = (m) => { const x = /(?:rs\.?|inr|₹)\s*([\d,]+)/i.exec(m || ''); return x ? '₹' + Number(x[1].replace(/,/g, '')).toLocaleString('en-IN') : m || '–'; };
  function nfoTable(L) {
    const tr = el('tr', null, ...['Fund', 'Closes', 'Opened', 'Fund house', 'Category', 'Type', 'Minimum'].map((h, i) => el('th', { class: i >= 3 ? 'txt' : null, text: h })));
    const tb = el('tbody');
    for (const f of L) tb.append(el('tr', null, el('td', { class: 'fn' }, el('span', { class: 'fname', text: f.name }), f.plans > 1 ? el('div', { class: 'hs', text: `${f.plans} plans` }) : null),
      el('td', { class: 'nb', text: fDay(f.close) }), el('td', { text: fDay(f.open) }), el('td', { class: 'txt', text: String(f.house).replace(/\s+mutual fund$/i, '') }),
      el('td', { class: 'txt', text: f.cat || '–' }), el('td', { class: 'txt', text: nfoType(f.type) }), el('td', { class: 'txt', text: nfoMin(f.min), title: f.min || null })));
    return el('div', { class: 'scroll' }, el('table', { class: 'ptable extable' }, el('thead', null, tr), tb));
  }

  function title() {
    if (S.mode === 'top') {
      const what = S.cat[0] === '*' ? `Leader of each ${S.cat === '*All' ? '' : (AC_LABEL[S.cat.slice(1)] || S.cat.slice(1)) + ' '}category` : catLabel(S.cat);
      const plan = S.cat === '*ETF' || (S.cat[0] !== '*' && T.cats.get(S.cat) && T.cats.get(S.cat).ac === 'ETF') ? 'ETF units' : `${S.plan} · ${S.option}`;
      return [what, plan, `ranked by ${BY[S.by].label()}`, S.house != null ? T.houses[S.house].short : null].filter(Boolean).join(' · ');
    }
    return null;
  }
  let last = null;   // what the download button saves
  function result() {
    const box = el('section', { id: 'ex-result', class: 'card' });
    if (S.mode === 'top') {
      const res = topRows();
      const leaders = S.cat[0] === '*';
      const hn = S.house != null ? T.houses[S.house].short + ' ' : '';
      const count = leaders ? `${res.total} categor${res.total === 1 ? 'y' : 'ies'}` : S.house != null ? `${res.total} ${hn}fund${res.total === 1 ? '' : 's'}, ranked among all ${res.of}`
        : (res.rows.length < res.total ? `top ${res.rows.length} of ${res.total} funds` : `${res.total} fund${res.total === 1 ? '' : 's'}`);
      const X = MX(), sm = X && X.size ? (showSmall
        ? el('button', { type: 'button', class: 'exchip smallchip', text: 'Hide small funds', title: 'Hide funds with a corpus under ₹500 Cr', onclick: () => { showSmall = false; render(); } })
        : res.hidden ? el('button', { type: 'button', class: 'exchip smallchip', title: 'Funds with a corpus under ₹500 Cr are hidden', onclick: () => { showSmall = true; render(); } }, `${res.hidden} small fund${res.hidden === 1 ? '' : 's'} hidden · `, el('b', { text: 'Show' })) : null) : null;
      box.append(el('div', { class: 'exhead' }, el('h2', { text: title() }), el('span', { class: 'cnt', text: count }), sm));
      if (!res.rows.length) box.append(el('p', { class: 'empty', text: S.by === 'ret' && S.period >= 3 ? `No fund here has ${PLAB[S.period]} of history yet. Try a shorter period.` : 'No funds match these choices. Try another plan, option or category.' }));
      else box.append(topTable(res));
      box.append(el('p', { class: 'foot', text: `* a year. A fund needs the full period to be ranked${S.by !== 'ret' ? '; risk measures need 3 years of history' : ''}. One row per fund (${S.plan} plan, ${S.option} option, except ETFs, which have one plan). Beats category = share of rolling 1-year periods in which the fund was at or above its category's middle fund (median). Rating = our own, by Value Research's published method (3 and 5 years, equity and hybrid funds); risk measures use monthly returns over 3 years; alpha is against the category's index. Fund Size (Corpus) = AMFI quarterly average assets (AUM) of all the fund's plans; small = corpus under ₹500 Cr. "new mgr" = the manager took over within the ranking period. Click a column heading to rank by it, or a fund to open it in Fund Analyzer. Past returns do not reliably repeat.` }));
      last = { kind: 'top', title: title(), sub: count, rows: res.rows, leaders };
    } else {
      const N = nfos();
      const nf = el('div', { class: 'exblock' }, el('h2', { text: 'Open for investment now (new fund offers)' }));
      if (N == null) nf.append(el('p', { class: 'empty', text: "This list comes from AMFI's scheme list, which the nightly update downloads. It isn't in this copy of the data yet." }));
      else if (!N.length) nf.append(el('p', { class: 'empty', text: `No new fund offers are open${S.close ? '' : ' (open-ended)'}${S.house != null ? ' at ' + T.houses[S.house].short : ''} as of ${fDay(T.D.nfo_day)}.` }));
      else nf.append(nfoTable(N), el('p', { class: 'foot', text: `From AMFI's scheme list of ${fDay(T.D.nfo_day)}. These funds have no price history yet, so they can't be ranked.` }));
      const L = launches();
      const win = S.win === 90 ? '3 months' : `${S.win} days`;
      const lb = el('div', { class: 'exblock' }, el('div', { class: 'exhead' }, el('h2', { text: `Launched in the last ${win}` }), el('span', { class: 'cnt', text: `${L.length} fund${L.length === 1 ? '' : 's'}` })));
      lb.append(L.length ? launchTable(L) : el('p', { class: 'empty', text: 'No funds launched in this window match these choices.' }),
        el('p', { class: 'foot', text: `Launched = the first day the fund's price appears in AMFI's data (up to ${fDay(T.D.asof)}). For funds launched more than two weeks ago the date can be up to a week late. New plans or options of older funds, and renamed or merged funds, are not counted as new. Since launch = change in price since that first day.` }));
      if (S.focus === 'nfo') box.append(nf, lb); else box.append(lb, nf);
      last = { kind: 'new', nfo: N, launches: L, win };
    }
    return box;
  }

  function render() {
    if (!T) return;
    root.replaceChildren(
      el('div', { class: 'card' },
        el('form', { class: 'askrow', onsubmit: (e) => { e.preventDefault(); ask($('ex-q').value); } },
          el('input', { id: 'ex-q', type: 'search', placeholder: 'Ask, for example: top 10 flexi cap by 5 years', autocomplete: 'off', 'aria-label': 'Ask about funds', value: $('ex-q') ? $('ex-q').value : '' }),
          el('button', { class: 'btn', type: 'submit', text: 'Show' })),
        el('div', { class: 'exchips' }, ...EXAMPLES.map((x) => el('button', { type: 'button', class: 'exchip', text: x, onclick: () => { $('ex-q').value = x; ask(x); } }))),
        el('div', { class: 'note', id: 'ex-msg', hidden: true }),
        el('p', { class: 'priv', text: 'Questions are read inside this page. Nothing you type is sent anywhere.' })),
      el('div', { class: 'exbar' }, seg('List', [['top', 'Top funds'], ['new', 'New funds']], S.mode, (v) => { S.mode = v; S.asked.clear(); S.focus = null; render(); }), understood(),
        window.JSZip && window.EX_XLSX_TEMPLATE ? el('button', { class: 'btn light', type: 'button', id: 'ex-xlsx', text: 'Download this list', onclick: download }) : null),
      el('div', { class: 'card' }, filters()),
      result());
  }

  // ---------------------------------------------------------------- Excel download of the list on screen
  const xesc = (s) => String(s).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c])).replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F]/g, '');
  const colL = (n) => { let s = ''; while (n) { const m = (n - 1) % 26; s = String.fromCharCode(65 + m) + s; n = (n - m - 1) / 26; } return s; };
  const serial = (iso) => (iso ? Date.parse(iso) / 864e5 + 25569 : null);
  function cell(ref, s, v) {
    const st = s ? ` s="${s}"` : '';
    if (v == null || v === '' || (typeof v === 'number' && !isFinite(v))) return `<c r="${ref}"${st}/>`;
    if (typeof v === 'number') return `<c r="${ref}"${st}><v>${v}</v></c>`;
    return `<c r="${ref}"${st} t="inlineStr"><is><t xml:space="preserve">${xesc(v)}</t></is></c>`;
  }
  async function download() {
    const btn = $('ex-xlsx'); if (!btn || !last) return;
    btn.disabled = true; const label = btn.textContent; btn.textContent = 'Preparing…';
    try {
      const zip = await JSZip.loadAsync(window.EX_XLSX_TEMPLATE, { base64: true });
      const p = Object.keys(zip.files).find((n) => /^xl\/worksheets\/sheet\d+\.xml$/.test(n));
      let x = await zip.file(p).async('string');
      const st = {}; for (const m of x.matchAll(/<c r="([A-H][56])"([^>]*?)(?:\/>|>)/g)) st[m[1]] = (/\bs="(\d+)"/.exec(m[2]) || [])[1];
      const K = { head: st.A5, headN: st.B5, text: st.A6, pct: st.B6, num: st.C6, date: st.D6, int: st.E6, btext: st.F6, bpct: st.G6, rs: st.H6 };
      let cols, rows, ttl, sub;
      const asof = fDay(T.D.asof);
      if (last.kind === 'top') {
        ttl = last.title; sub = `${last.sub} · NAV data ${asof}`;
        cols = [['Rank', 'int', 7], ['Fund', 'btext', 46], ['Fund house', 'text', 22], ...(last.leaders ? [['Category', 'text', 26]] : []), ['Fund Size (Corpus, ₹ Cr)', 'int', 15], ['Rating (stars)', 'int', 9],
          ...PERIODS.map((p, k) => [p + (k >= 4 ? ' (a year)' : ''), S.by === 'ret' && S.period === k ? 'bpct' : 'pct', 11]),
          [`Category average ${PERIODS[S.period]}`, 'pct', 13], ['Beats category', 'pct', 11], ['Volatility', 'pct', 11], ['Worst fall', 'pct', 11], ['Sharpe', 'num', 9], ['Sortino', 'num', 9], ['Alpha (a year)', 'pct', 11], ['AMFI code', 'int', 10]];
        rows = last.rows.map(({ r, rank, cat }) => [rank, r[2], T.houses[r[1]].short, ...(last.leaders ? [cat] : []), sizeOf(r) == null ? null : Math.round(sizeOf(r)), r[30], ...r[11], r[12][S.period], r[22], r[19], r[20], r[21], r[31] ? r[31][2] : null, r[31] ? r[31][5] : null, r[0]]);
      } else {
        ttl = `New funds · launched in the last ${last.win}`; sub = `NAV data ${asof}${last.nfo ? ` · NFO list ${fDay(T.D.nfo_day)}` : ''}`;
        cols = [['List', 'text', 16], ['Fund', 'btext', 46], ['Fund house', 'text', 22], ['Category', 'text', 26], ['Type', 'text', 13], ['Launched / closes', 'date', 14], ['Opened', 'date', 12], ['Since launch', 'pct', 12], ['NAV', 'num', 11], ['Minimum', 'text', 22], ['AMFI code', 'int', 10]];
        rows = [...(last.nfo || []).map((f) => ['Open NFO', f.name, String(f.house).replace(/\s+mutual fund$/i, ''), f.cat, nfoType(f.type), serial(f.close), serial(f.open), null, null, f.min, null]),
          ...last.launches.map(({ r }) => ['Launched', r[2], T.houses[r[1]].short, catOf(r).cat, typeOf(r), serial(r[27]), null, r[28], r[8], null, r[0]])];
      }
      const note = S.mode === 'top' ? 'Ranked within the category on the chosen measure. Past returns do not reliably repeat. Not investment advice.' : 'Launched = first day the price appears in AMFI data. NFO dates from AMFI\'s scheme list.';
      let sd = `<row r="1">${cell('A1', (/<c r="A1"[^>]*\bs="(\d+)"/.exec(x) || [])[1], ttl)}</row><row r="2">${cell('A2', (/<c r="A2"[^>]*\bs="(\d+)"/.exec(x) || [])[1], sub)}</row><row r="3">${cell('A3', (/<c r="A3"[^>]*\bs="(\d+)"/.exec(x) || [])[1], note)}</row>`;
      sd += `<row r="5" ht="30" customHeight="1">${cols.map(([h, k], j) => cell(colL(j + 1) + 5, /text/.test(k) ? K.head : K.headN, h)).join('')}</row>`;
      rows.forEach((v, i) => { sd += `<row r="${6 + i}">${v.map((c, j) => cell(colL(j + 1) + (6 + i), K[cols[j][1]], c)).join('')}</row>`; });
      x = x.replace(/<sheetData>[\s\S]*<\/sheetData>|<sheetData\/>/, `<sheetData>${sd}</sheetData>`);
      x = x.replace(/<dimension ref="[^"]*"\/>/, `<dimension ref="A1:${colL(cols.length)}${Math.max(6, 5 + rows.length)}"/>`);
      const colXml = `<cols>${cols.map(([, , w], j) => `<col min="${j + 1}" max="${j + 1}" width="${w}" customWidth="1"/>`).join('')}</cols>`;
      x = x.replace(/<cols>[\s\S]*?<\/cols>/, '').replace('<sheetData>', colXml + '<sheetData>');
      zip.file(p, x);
      const blob = await zip.generateAsync({ type: 'blob', mimeType: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet', compression: 'DEFLATE' });
      const a = document.createElement('a'); a.href = URL.createObjectURL(blob);
      a.download = `MF ${last.kind === 'top' ? 'Top funds' : 'New funds'} (${T.D.asof}).xlsx`;
      document.body.appendChild(a); a.click(); a.remove(); setTimeout(() => URL.revokeObjectURL(a.href), 4000);
    } catch (e) { msg('Could not build the Excel file: ' + e.message); } finally { btn.disabled = false; btn.textContent = label; }
  }

  function refresh() { try { index(window.MFAPP.D()); render(); } catch (e) { console.error(e); } }
  window.MFEX = { refresh, ask, _test: { parse: (q) => { const s = parse(q); return JSON.parse(JSON.stringify(s, (k, v) => (v === Infinity ? 'all' : v))); }, state: () => S, small: (v) => { showSmall = !!v; }, topRows: () => topRows(), launches: () => launches(), nfos: () => nfos() } };
  refresh();
})();
