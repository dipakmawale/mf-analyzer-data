/* Fund factors (window.MFF) and the PDF fund report (window.MFR).
   Everything is worked out in the browser from the data the page already holds; nothing is sent or stored. */
(function () {
  'use strict';
  const APP = () => window.MFAPP, MX = () => window.MFX;
  const D = () => APP().D();
  const MON3 = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
  const monOf = (iso) => (iso ? MON3[+iso.slice(5, 7) - 1] + ' ' + iso.slice(0, 4) : '');
  const dmy = (iso) => (iso ? +iso.slice(8, 10) + ' ' + monOf(iso) : '');      // '2026-12-24' -> '24 Dec 2026'
  const median = (a) => { const v = a.filter((x) => x != null && !isNaN(x)).sort((x, y) => x - y); if (!v.length) return null; const m = v.length >> 1; return v.length % 2 ? v[m] : (v[m - 1] + v[m]) / 2; };
  const months = () => D().months;              // month-ends over 10 years; the last one is the latest NAV date

  // ------------------------------------------------------------------ factors
  const ser = (code) => (code != null && D().series[code] ? APP().path(D().series[code]) : null);
  function idxSer(r) {
    const d = D();
    if (r[33] && d.idx && d.idx[r[33]]) return { v: APP().path(d.idx[r[33]].path), name: d.idx[r[33]].label || r[33] };
    if (r[10] != null && r[10] !== r[0] && d.series[r[10]]) { const p = APP().byCode().get(r[10]); return { v: ser(r[10]), name: p ? p[2] : 'Index fund' }; }
    return null;
  }
  const catSer = (r) => (D().catpath && D().catpath[r[7]] ? APP().path(D().catpath[r[7]]) : null);
  const rets = (v) => { if (!v) return null; const n = v.length - 1; const out = new Array(n).fill(null); for (let i = 1; i < n; i++) if (v[i] != null && v[i - 1] != null) out[i] = v[i] / v[i - 1] - 1; return out; };   // complete months only

  // up and down capture against the index, last 36 complete months
  function capture(r) {
    const f = rets(ser(r[0])), ix = idxSer(r), x = ix && rets(ix.v);
    if (!f || !x) return null;
    const n = f.length, up = [], dn = [];
    for (let i = Math.max(1, n - 36); i < n; i++) { if (f[i] == null || x[i] == null) continue; (x[i] >= 0 ? up : dn).push([f[i], x[i]]); }
    if (up.length + dn.length < 30 || !up.length || !dn.length) return null;
    const ratio = (a) => { const fm = a.reduce((s, p) => s + p[0], 0) / a.length, xm = a.reduce((s, p) => s + p[1], 0) / a.length; return xm ? fm / xm : null; };
    return { up: ratio(up), down: ratio(dn), index: ix.name };
  }
  // falls in the big market drops: peak to trough of the index, the fund over the same months, and months to get back
  const EPISODES = [['Covid crash 2020', '2019-12', '2020-06'], ['2022 fall', '2021-09', '2022-07'], ['2024–25 fall', '2024-08', '2025-04']];
  function crashes(r) {
    const M = months(), f = ser(r[0]), ix = idxSer(r), x = ix && ix.v, c = catSer(r);
    if (!f) return [];
    const at = (ym) => M.findIndex((m) => m.slice(0, 7) === ym);
    const out = [];
    for (const [name, a, b] of EPISODES) {
      const i0 = at(a), i1 = at(b); if (i0 < 0 || i1 < 0) continue;
      const base = x || c; if (!base) continue;
      let pk = i0; for (let i = i0; i <= i1; i++) if (base[i] != null && base[i] > base[pk]) pk = i;
      let tr = pk; for (let i = pk; i <= i1; i++) if (base[i] != null && base[i] < base[tr]) tr = i;
      if (f[pk] == null || f[tr] == null || tr === pk) continue;
      const fall = (s) => (s && s[pk] != null && s[tr] != null ? s[tr] / s[pk] - 1 : null);
      let rec = null; for (let i = tr; i < M.length; i++) if (f[i] != null && f[i] >= f[pk]) { rec = i - tr; break; }
      out.push({ name, from: M[pk], to: M[tr], fund: fall(f), index: fall(x), cat: fall(c), recover: rec });
    }
    return out;
  }
  // every 3-year holding period over the 10 years
  function rolling3(r) {
    const f = ser(r[0]), c = catSer(r); if (!f) return null;
    const n = f.length - 1, v = [], beat = [];
    for (let i = 36; i < n; i++) {
      if (f[i] == null || f[i - 36] == null) continue;
      const g = Math.pow(f[i] / f[i - 36], 1 / 3) - 1; v.push(g);
      if (c && c[i] != null && c[i - 36] != null) beat.push(g >= Math.pow(c[i] / c[i - 36], 1 / 3) - 1);
    }
    if (v.length < 6) return null;
    const s = v.slice().sort((a, b) => a - b);
    return { n: v.length, neg: v.filter((x) => x < 0).length / v.length, worst: s[0], best: s[s.length - 1], median: median(v), beat: beat.length ? beat.filter(Boolean).length / beat.length : null };
  }
  // the current lead manager: return since taking over vs the category, lead changes, how many schemes they run
  function manager(r) {
    const X = MX(), sid = r[26], m = X && X.mgr(sid); if (!m) return null;
    const lead = m.lead, M = months(), f = ser(r[0]), c = catSer(r), out = { lead: lead.n, since: lead.s, mo: lead.mo, team: m.others.map((o) => o.n) };
    if (lead.s && f) {
      let i0 = M.findIndex((d) => d >= lead.s); const want = i0;
      if (i0 < 0) i0 = M.length - 1;
      i0 = Math.max(i0, f.findIndex((x) => x != null));
      const full = want <= 0 || i0 > want;          // the lead started before our data for this plan begins
      const yrs = (new Date(M[M.length - 1]) - new Date(M[i0])) / 3.15576e10;
      if (yrs >= 1 && f[i0] != null) {
        const cg = (s) => (s && s[i0] != null && s[s.length - 1] != null ? Math.pow(s[s.length - 1] / s[i0], 1 / yrs) - 1 : null);
        out.rec = { from: M[i0], full, fund: cg(f), cat: cg(c), yrs };
      }
    }
    const pl = D().mgr && D().mgr.pl ? D().mgr.pl[sid] : null;
    out.earlier = pl ? pl.e : [];
    const ten = new Date(M[M.length - 1]); ten.setFullYear(ten.getFullYear() - 10); const tenIso = ten.toISOString().slice(0, 10);
    out.changes = out.earlier.filter((e) => !e[2] || e[2] >= tenIso).length;
    const nm = (lead.n || '').toLowerCase().replace(/[^a-z]/g, '');
    out.schemes = nm ? Object.values(D().mgr.mg || {}).filter((l) => l.some((x) => (x[0] || '').toLowerCase().replace(/[^a-z]/g, '') === nm)).length : null;
    return out;
  }
  // room to grow: size against the category, speed of growth, flows, and whether its rank slipped after it grew
  const capCache = new Map();
  function capacity(r) {
    const ck0 = r[0] + '|' + D().asof; if (capCache.has(ck0)) return capCache.get(ck0);
    const res = capacity0(r); capCache.set(ck0, res); return res;
  }
  function capacity0(r) {
    const X = MX(), z = X && X.size(r[26]); if (!z) return null;
    const d = D(), seen = new Set(); let tot = 0, bigger = 0, n = 0;
    for (const x of d.rows) {
      if (x[7] !== r[7] || x[9] !== 1 || x[34] === 0 || seen.has(x[26])) continue; seen.add(x[26]);
      const zz = X.size(x[26]); if (!zz) continue; tot += zz.now; n++; if (zz.now > z.now) bigger++;
    }
    const v = z.v, L = v.length, g = (k) => (L - 1 - k >= 0 && v[L - 1 - k] ? v[L - 1] / v[L - 1 - k] - 1 : null);
    const out = { now: z.now, share: tot ? z.now / tot : null, rank: bigger + 1, of: n, g1: g(4), g2: g(8), g5: g(20), split: z.split || null };
    out.fast = out.g2 != null && out.g2 >= 1 && z.split && z.split[1] > 0.5 * (z.now - (v[z.split[2]] || 0));
    // rank before and after the fund doubled in size (calendar years)
    const H = d.hist, h = r[32], zy = d.size && d.size.y ? d.size.y[r[26]] : null;
    if (H && h && zy) {
      const yq = d.size.yq, L2 = H.labels, nn = H.n[r[7]] || [];
      const corp = L2.map((l, i) => { const k = yq.indexOf(i === L2.length - 1 ? yq[yq.length - 1] : l.slice(0, 4) + '-12'); return k >= 0 ? zy[k] : null; });
      const q = L2.map((_, i) => (h[1][i] && nn[i] >= 4 ? Math.min(4, Math.ceil(4 * h[1][i] / nn[i])) : null));
      const i0 = corp.findIndex((x) => x != null);
      if (i0 >= 0) {
        const j = corp.findIndex((x, i) => i > i0 && x != null && x >= 2 * corp[i0]);
        if (j > i0) {
          const avg = (a) => { const v2 = a.filter((x) => x != null); return v2.length ? v2.reduce((s, x) => s + x, 0) / v2.length : null; };
          out.doubled = { year: L2[j].slice(0, 4), before: avg(q.slice(i0, j)), after: avg(q.slice(j)) };
        }
      }
    }
    return out;
  }
  // how the fund house's other funds do: share in the top half of their categories over 3 years (same plan type)
  function house(r) {
    const d = D(), plan = d.dict.plan[r[4]], seen = new Set(); let top = 0, n = 0;
    for (const x of d.rows) {
      if (x[1] !== r[1] || x[9] !== 1 || x[34] === 0 || d.dict.plan[x[4]] !== plan || seen.has(x[26]) || x[14][4] == null || !x[15][4] || x[15][4] < 4) continue;
      seen.add(x[26]); n++; if (x[14][4] <= x[15][4] / 2) top++;
    }
    return n ? { name: d.dict.house[r[1]], top, n, share: top / n } : null;
  }
  const cache = new Map();
  function all(r) {
    const k = r[0] + '|' + D().asof; if (cache.has(k)) return cache.get(k);
    const o = { capture: capture(r), crashes: crashes(r), rolling: rolling3(r), manager: manager(r), capacity: capacity(r), house: house(r) };
    cache.set(k, o); return o;
  }
  window.MFF = { all, capture, crashes, rolling3, manager, capacity, house };

  // ------------------------------------------------------------------ PDF report
  const NAVY = [11, 31, 58], AMBER = [217, 154, 30], GREY = [107, 114, 128], LINE = [217, 222, 231], RUST = [168, 67, 42], TINT = [244, 246, 249];
  const pc = (v, d = 1) => (v == null ? '–' : (v > 0 ? '+' : '') + (v * 100).toFixed(d) + '%');
  const pc0 = (v, d = 1) => (v == null ? '–' : (v * 100).toFixed(d));
  const inr = (v, d = 0) => (v == null ? '–' : Number(v).toLocaleString('en-IN', { minimumFractionDigits: d, maximumFractionDigits: d }));
  const stars = (n) => (n ? '★'.repeat(n) + '☆'.repeat(5 - n) : '–');

  function newDoc() {
    const { jsPDF } = window.jspdf;
    const doc = new jsPDF({ unit: 'mm', format: 'a4', compress: true });
    const F = window.MF_PDF_FONTS;
    doc.addFileToVFS('dj.ttf', F.reg); doc.addFont('dj.ttf', 'dj', 'normal');
    doc.addFileToVFS('djb.ttf', F.bold); doc.addFont('djb.ttf', 'dj', 'bold');
    doc.setFont('dj', 'normal');
    return doc;
  }
  const W = 210, M0 = 13, CW = W - 2 * M0;
  function txt(doc, s, x, y, o = {}) {
    doc.setFont('dj', o.bold ? 'bold' : 'normal'); doc.setFontSize(o.size || 8.5); doc.setTextColor(...(o.color || [17, 24, 39]));
    const lines = o.w ? doc.splitTextToSize(String(s), o.w) : [String(s)];
    doc.text(lines, x, y, { align: o.align || 'left', baseline: 'top', lineHeightFactor: 1.25 });
    return y + lines.length * (o.size || 8.5) * 0.3528 * 1.25;
  }
  function section(doc, title, y) {
    y = need(doc, y, 14);
    txt(doc, title, M0, y, { bold: true, size: 10.5, color: NAVY });
    doc.setDrawColor(...NAVY); doc.setLineWidth(0.4); doc.line(M0, y + 5.2, W - M0, y + 5.2);
    return y + 7.5;
  }
  function need(doc, y, h) { if (y + h > 284) { doc.addPage(); return 14; } return y; }
  function table(doc, y, head, body, opt = {}) {
    doc.autoTable({
      startY: y, head: head ? [head] : undefined, body, margin: { left: opt.x || M0, right: opt.right != null ? opt.right : M0 }, tableWidth: opt.w || 'auto', theme: 'plain',
      styles: { font: 'dj', fontSize: opt.fs || 7.6, cellPadding: { top: 1.3, bottom: 1.3, left: 1.4, right: 1.4 }, textColor: [17, 24, 39], lineColor: LINE, lineWidth: { bottom: 0.15 }, halign: 'right', overflow: 'linebreak' },
      headStyles: { fillColor: NAVY, textColor: 255, fontStyle: 'bold', halign: 'right' },
      columnStyles: Object.assign({ 0: { halign: 'left', cellWidth: opt.c0 || 'auto' } }, opt.cols || {}),
      didParseCell: (d) => {
        if (d.section === 'head' && d.column.index === 0) d.cell.styles.halign = 'left';
        const raw = d.cell.raw;
        if (d.section === 'body' && typeof raw === 'string' && /^-\d/.test(raw.replace('−', '-'))) d.cell.styles.textColor = RUST;
        if (d.section === 'body' && typeof raw === 'string' && /★|☆/.test(raw)) d.cell.styles.textColor = AMBER;
        if (opt.boldRow != null && d.section === 'body' && d.row.index === opt.boldRow) d.cell.styles.fontStyle = 'bold';
        if (opt.cell) opt.cell(d);
      },
    });
    return doc.lastAutoTable.finalY + (opt.gap != null ? opt.gap : 4);
  }
  // simple line chart
  function lineChart(doc, x, y, w, h, series, o = {}) {
    const all = series.flatMap((s) => s.v.filter((v) => v != null));
    if (!all.length) return y + h;
    let lo = Math.min(...all), hi = Math.max(...all); if (o.zero) hi = Math.max(hi, 0);
    const raw = (hi - lo) / 4 || 1, mag = Math.pow(10, Math.floor(Math.log10(raw))), step = [1, 2, 2.5, 5, 10].map((k) => k * mag).find((k) => k >= raw);
    lo = Math.floor(lo / step) * step; hi = Math.ceil(hi / step) * step;
    const n = series[0].v.length, X = (i) => x + 12 + (w - 14) * (i / (n - 1)), Y = (v) => y + h - 6 - (h - 9) * ((v - lo) / (hi - lo));
    doc.setDrawColor(...LINE); doc.setLineWidth(0.15);
    for (let v = lo; v <= hi + step / 2; v += step) { const yy = Y(v); doc.line(x + 12, yy, x + w - 2, yy); txt(doc, o.fy ? o.fy(v) : Math.round(v), x + 11, yy - 1.4, { size: 6, color: GREY, align: 'right' }); }
    (o.labels || []).forEach(([i, l]) => txt(doc, l, X(i), y + h - 4.6, { size: 6, color: GREY, align: 'center' }));
    for (const s of series) {
      doc.setDrawColor(...s.c); doc.setLineWidth(s.w || 0.5);
      if (s.dash) doc.setLineDashPattern([1.2, 1], 0); else doc.setLineDashPattern([], 0);
      let prev = null;
      s.v.forEach((v, i) => { if (v == null) { prev = null; return; } const p = [X(i), Y(v)]; if (prev) doc.line(prev[0], prev[1], p[0], p[1]); prev = p; });
    }
    doc.setLineDashPattern([], 0);
    let lx = x + 12; for (const s of series) { doc.setFillColor(...s.c); doc.rect(lx, y + 0.5, 3, 1.2, 'F'); txt(doc, s.n, lx + 4, y - 0.4, { size: 6.5, color: GREY }); lx += 6 + doc.getTextWidth(s.n) + 4; }
    return y + h;
  }
  function barChart(doc, x, y, w, h, vals, labs) {
    const v = vals.map((a) => (a == null ? 0 : a)), hi = Math.max(...v, 1), n = v.length, bw = (w - 14) / n;
    doc.setDrawColor(...LINE); doc.setLineWidth(0.15);
    for (let k = 0; k <= 3; k++) { const vv = hi * k / 3, yy = y + h - 6 - (h - 9) * (vv / hi); doc.line(x + 12, yy, x + w - 2, yy); txt(doc, inr(vv), x + 11, yy - 1.4, { size: 6, color: GREY, align: 'right' }); }
    v.forEach((a, i) => { const bh = (h - 9) * (a / hi); doc.setFillColor(...NAVY); if (bh > 0) doc.rect(x + 12 + i * bw + bw * 0.15, y + h - 6 - bh, bw * 0.7, bh, 'F'); if (i % 4 === 0) txt(doc, labs[i], x + 12 + i * bw + bw / 2, y + h - 4.6, { size: 6, color: GREY, align: 'center' }); });
    return y + h;
  }

  function fundPages(doc, r, opt = {}) {
    const d = D(), X = MX(), sid = r[26], F = all(r), ck = window.MFCHECK && window.MFCHECK.forRow ? window.MFCHECK.forRow(r, opt.plan) : null;
    const v = opt.verdict || (ck && ck.verdict), H = d.hist, h = r[32];
    const cat = d.dict.cat ? d.dict.cat[r[6]] : '', plan = r[3] || '';
    // ---- title band
    let y = 12;
    doc.setFillColor(...NAVY); doc.rect(0, 0, W, 26, 'F');
    txt(doc, r[2], M0, 6, { bold: true, size: 14, color: [255, 255, 255], w: 150 });
    txt(doc, `${plan} · ${cat} · NAV data to ${dmy(d.asof)}`, M0, 16.5, { size: 7.8, color: [220, 226, 234], w: 150 });
    if (r[30]) { txt(doc, stars(r[30]), W - M0, 7, { size: 13, color: [245, 166, 35], align: 'right' }); txt(doc, 'Rating', W - M0, 14.5, { size: 7, color: [220, 226, 234], align: 'right' }); }
    y = 30;
    if (v || opt.holding) {
      const parts = [];
      if (v) parts.push(`Verdict: ${v.v}`);
      if (opt.holding) parts.push(`Your holding ₹${inr(opt.holding.value)}` + (opt.holding.cost ? ` · invested ₹${inr(opt.holding.cost)} · gain ₹${inr(opt.holding.value - opt.holding.cost)}` : ''));
      doc.setFillColor(...TINT); doc.rect(M0, y, CW, v ? 12 : 7, 'F');
      txt(doc, parts.join('   ·   '), M0 + 2, y + 1.6, { bold: true, size: 8.5, color: v && v.v === 'Review' ? RUST : NAVY });
      if (v) txt(doc, 'Why: ' + v.why.join('; ') + '.', M0 + 2, y + 6.2, { size: 7.3, color: [55, 65, 81], w: CW - 4 });
      y += (v ? 12 : 7) + 3;
    }
    // ---- key facts
    const z = X.size(sid), m = F.manager, ix = idxSer(r);
    const facts = [
      ['NAV (₹)', r[8] == null ? '–' : inr(r[8], 2)], ['Fund size', z ? X.cr(z.now) : '–'],
      ['Category', cat], ['Index used', ix ? ix.name : '–'],
      ['Lead manager', m ? `${m.lead}${m.since ? ' (since ' + monOf(m.since) + ')' : ''}` : '–'], ['Other managers', m && m.team.length ? m.team.join(', ') : '–'],
      ['Launched', r[27] ? monOf(r[27]) : '–'], ['Direct vs Regular (3Y)', r[23] == null ? '–' : pc(r[23], 2) + ' a year'],
    ];
    y = table(doc, y, null, [0, 2, 4, 6].map((i) => [facts[i][0], facts[i][1], facts[i + 1][0], facts[i + 1][1]]), {
      fs: 7.6, cols: { 0: { halign: 'left', textColor: GREY, cellWidth: 28 }, 1: { halign: 'left', cellWidth: 63 }, 2: { halign: 'left', textColor: GREY, cellWidth: 30 }, 3: { halign: 'left' } } });
    // ---- growth of 10,000 (10 years)
    y = need(doc, y, 62); y = section(doc, 'Growth of ₹10,000', y);
    const f = ser(r[0]);
    if (f) {
      const M = months(), i0 = f.findIndex((x) => x != null), base = f[i0];
      const reb = (s) => { if (!s) return null; const j = s.findIndex((x, i) => i >= i0 && x != null); if (j < 0) return null; const k = f[j] / base * 10000 / s[j]; return s.map((x, i) => (i < j || x == null ? null : x * k)); };
      const S = [{ n: 'Fund', v: f.map((x, i) => (i < i0 || x == null ? null : x / base * 10000)), c: NAVY, w: 0.7 }];
      const cs = reb(catSer(r)); if (cs) S.push({ n: 'Category', v: cs, c: AMBER, w: 0.5 });
      const is = ix && reb(ix.v); if (is) S.push({ n: 'Index', v: is, c: [154, 165, 177], w: 0.4, dash: true });
      const labels = M.map((mm, i) => [i, mm]).filter(([i, mm]) => mm.slice(5, 7) === '12' && i >= i0).map(([i, mm]) => [i, mm.slice(0, 4)]);
      y = lineChart(doc, M0, y, CW, 52, S, { fy: (vv) => '₹' + inr(vv), labels }) + 3;
    } else y = txt(doc, 'No NAV history.', M0, y, { color: GREY }) + 3;
    // ---- history table
    if (H && h) {
      y = section(doc, 'History', y);
      const L = H.labels, g = r[7], med = H.med[g] || [], nn = H.n[g] || [];
      const IX = r[33] && d.idx ? d.idx[r[33]] : null, px = !IX && r[10] != null ? APP().byCode().get(r[10]) : null, ph = IX ? (IX.ret || []) : px && px[32] ? px[32][0] : [];
      const zy = d.size && d.size.y ? d.size.y[sid] : null, yq = d.size ? d.size.yq : [];
      const corpus = (i) => { if (!zy) return null; const k = yq.indexOf(i === L.length - 1 ? yq[yq.length - 1] : L[i].slice(0, 4) + '-12'); return k >= 0 ? zy[k] : null; };
      const q = L.map((_, i) => (h[1][i] && nn[i] >= 4 ? 'Q' + Math.min(4, Math.ceil(4 * h[1][i] / nn[i])) : '–'));
      const pl = d.mgr && d.mgr.pl ? d.mgr.pl[sid] : null;
      const body = [
        ['Rating', ...h[2].map((s) => (s ? stars(s) : '–'))],
        ['NAV (₹)', ...L.map((_, i) => (h[3] && h[3][i] != null ? inr(h[3][i], 2) : '–'))],
        ['Quartile', ...q],
        ['Fund return %', ...h[0].map((x) => pc0(x))],
        ['Index %', ...L.map((_, i) => pc0(ph ? ph[i] : null))],
        ['Category %', ...L.map((_, i) => pc0(med[i]))],
        ['Rank in category', ...L.map((_, i) => (h[1][i] ? `${h[1][i]}/${nn[i]}` : '–'))],
        ['Corpus (₹ Cr)', ...L.map((_, i) => inr(corpus(i)))],
      ];
      if (pl && pl.y.some(Boolean)) body.push(['Lead manager', ...pl.y.map((x, i) => (x && h[3] && h[3][i] != null ? x : '–'))]);
      y = table(doc, y, ['Year', ...L.map((l) => l.replace(' YTD', '*'))], body, { fs: 6.7, c0: 24, boldRow: 3,
        cell: (dd) => { if (dd.section === 'body' && dd.row.index === body.length - 1 && pl) { dd.cell.styles.fontSize = 5.8; } } });
      y = txt(doc, `*${L[L.length - 1].slice(0, 4)} to ${dmy(d.asof)}. Rank and quartile among Growth funds in the same category and plan. Rating at each year-end, by Value Research's published method. Corpus = October–December average (this year: latest quarter). Lead manager from fund houses' factsheets.`, M0, y - 2, { size: 6.2, color: GREY, w: CW }) + 2;
    }
    // ---- trailing returns
    y = section(doc, 'Trailing returns', y);
    const P = ['1M', '3M', '6M', '1Y', '3Y*', '5Y*'];
    y = table(doc, y, ['', ...P], [
      ['Fund', ...r[11].map((x) => pc(x))], ['Category average', ...r[12].map((x) => pc(x))], ['Index', ...r[13].map((x) => pc(x))],
      ['Rank', ...r[14].map((x, k) => (x ? `${x}/${r[15][k]}` : '–'))], ['Quartile', ...r[16].map((x) => (x ? 'Q' + x : '–'))],
    ], { fs: 7.4, c0: 40, boldRow: 0 });
    y = txt(doc, '*a year (CAGR). Category average = the middle fund of the same category and plan.', M0, y - 2.5, { size: 6.2, color: GREY }) + 2;

    // ---- risk and behaviour
    y = need(doc, y, 62); y = section(doc, 'Risk measures and behaviour', y);
    const k = r[31], RS = d.risk, IXr = r[33] && d.idx ? d.idx[r[33]] : null, pxr = !IXr && r[10] != null && r[10] !== r[0] ? APP().byCode().get(r[10]) : null;
    const ik = IXr ? IXr.risk : pxr && pxr[31], cr = RS && RS.cat ? RS.cat[r[7]] || [] : [];
    const fm = [(x) => pc0(x, 2), (x) => (x == null ? '–' : x.toFixed(2)), (x) => (x == null ? '–' : x.toFixed(2)), (x) => (x == null ? '–' : x.toFixed(2)), (x) => (x == null ? '–' : x.toFixed(2)), (x) => pc0(x, 2)];
    const labs = ['Standard deviation (%)', 'Sharpe ratio', 'Sortino ratio', 'Beta', 'R-squared', 'Alpha (% a year)'];
    const yTop = y;
    if (k) y = table(doc, y, [`3 years to ${RS ? dmy(RS.asof) : ''}`, 'Fund', 'Index', 'Category'], [0, 1, 3, 4, 2, 5].map((j) => [labs[j], fm[j](k[j]), j >= 3 ? '–' : fm[j](ik ? ik[j] : null), fm[j](cr[j])]), { w: 88, right: W - M0 - 88, fs: 7.2, c0: 34 });
    else y = txt(doc, 'Risk measures need 36 months of history.', M0, y, { color: GREY }) + 3;
    const bh = [];
    if (F.capture) bh.push(['Up capture (3Y)', F.capture.up == null ? '–' : Math.round(F.capture.up * 100) + '%'], ['Down capture (3Y)', F.capture.down == null ? '–' : Math.round(F.capture.down * 100) + '%']);
    F.crashes.forEach((c) => bh.push([`${c.name} (${monOf(c.from)}–${monOf(c.to)})`, `${pc(c.fund)} vs index ${pc(c.index)}${c.recover != null ? ` · back in ${c.recover} mo` : ' · not yet back'}`]));
    if (F.rolling) bh.push(['Rolling 3-year returns', `worst ${pc(F.rolling.worst)} · median ${pc(F.rolling.median)} · lost money ${Math.round(F.rolling.neg * 100)}% of the time`]);
    if (F.rolling && F.rolling.beat != null) bh.push(['3-year periods ahead of category', Math.round(F.rolling.beat * 100) + '%']);
    if (r[22] != null) bh.push(['1-year periods ahead of category', Math.round(r[22] * 100) + '%']);
    if (r[20] != null) bh.push(['Worst fall from a peak (5Y)', pc(r[20])]);
    let y2 = yTop;
    if (bh.length) y2 = table(doc, yTop, ['Behaviour', ''], bh, { x: M0 + 92, w: CW - 92, fs: 6.9, c0: 38, cols: { 1: { halign: 'left' } } });
    y = Math.max(y, y2);
    y = txt(doc, 'Up/down capture: share of the index\'s monthly rises and falls the fund took (below 100% on falls is good). Falls are measured from the index\'s peak to its low in each episode.', M0, y - 2.5, { size: 6.2, color: GREY, w: CW }) + 2;

    // ---- fund size and room to grow
    y = need(doc, y, 52); y = section(doc, 'Fund size and room to grow', y);
    const C = F.capacity;
    if (z && C) {
      const Z = d.size, q2 = Z.q || [];
      const yy0 = y;
      barChart(doc, M0, y, 92, 40, z.v, q2.map((qq) => MON3[+qq.slice(5, 7) - 1] + " '" + qq.slice(2, 4)));
      const lines = [
        `Fund size ${X.cr(z.now)} (AMFI average for the latest quarter).`,
        C.g1 != null ? `Change: ${pc(C.g1)} in 1 year, ${pc(C.g2)} in 2 years${C.g5 != null ? `, ${pc(C.g5)} in 5 years` : ''}.` : '',
        C.split && z.v[C.split[2]] != null ? `Of the change since ${q2[C.split[2]] ? monOf(q2[C.split[2]] + '-01') : 'then'}: about ${X.cr(Math.abs(C.split[0]))} ${C.split[0] >= 0 ? 'from returns' : 'lost to falling prices'} and ${X.cr(Math.abs(C.split[1]))} ${C.split[1] >= 0 ? 'new money put in' : 'taken out by investors'}.` : '',
        C.share != null ? `Size rank ${C.rank} of ${C.of} in its category; ${(C.share * 100).toFixed(1)}% of all money in the category.` : '',
        C.doubled ? `It doubled in size by ${C.doubled.year}. Average yearly quartile before: ${C.doubled.before ? 'Q' + C.doubled.before.toFixed(1) : '–'}, after: ${C.doubled.after ? 'Q' + C.doubled.after.toFixed(1) : '–'} (lower is better).` : '',
        C.fast ? 'Growing fast, mostly from new money: a very large inflow can make it harder for the manager to invest well.' : '',
      ].filter(Boolean);
      let yt = yy0; for (const l of lines) yt = txt(doc, l, M0 + 96, yt, { size: 7.4, w: CW - 96 }) + 1.2;
      y = Math.max(yy0 + 42, yt) + 2;
    } else y = txt(doc, 'Not published by AMFI yet.', M0, y, { color: GREY }) + 3;

    // ---- managers
    y = section(doc, 'Fund managers', y);
    if (m) {
      const X2 = MX(), mg = X2.mgr(sid), rowsM = [];
      [mg.lead, ...mg.others].forEach((p, i) => rowsM.push([p.n, i === 0 ? 'Lead' : (p.r === 'p' ? 'Joint lead' : ({ c: 'Co-manager', e: 'Equity', d: 'Debt', o: 'Overseas', g: 'Commodities', a: 'Arbitrage' })[p.r] || ''), p.s ? monOf(p.s) : '–', p.s ? X2.ten(p.mo) : '']));
      (m.earlier || []).forEach(([n, a, b, fa, ta]) => rowsM.push([n, 'Earlier lead', a ? (fa ? 'by ' : '') + monOf(a) : '–', b ? 'until ' + (ta ? 'at least ' : '') + monOf(b) : '']));
      y = table(doc, y, ['Manager', 'Role', 'Since', 'For'], rowsM, { fs: 7.2, cols: { 1: { halign: 'left' } }, c0: 60 });
      const bits = [];
      if (m.rec) bits.push(`Since ${m.rec.full ? monOf(m.rec.from) + ' (the start of our data for this plan; the lead began earlier)' : 'the current lead took over (' + monOf(m.rec.from) + ')'}: fund ${pc(m.rec.fund)} a year vs category ${pc(m.rec.cat)}.`);
      if (m.mo != null && m.mo < 60) bits.push(`The current lead has run the fund for ${MX().ten(m.mo)}, so ${m.mo < 36 ? 'most' : 'part'} of its 5-year record belongs to the previous manager.`);
      if (m.changes != null) bits.push(`Lead-manager changes in the last 10 years: ${m.changes}.`);
      if (m.schemes) bits.push(`${m.lead} manages ${m.schemes} scheme${m.schemes === 1 ? '' : 's'} in all.`);
      for (const b of bits) y = txt(doc, b, M0, y, { size: 7.4, w: CW }) + 1;
      y += 2;
    } else y = txt(doc, 'Not available yet.', M0, y, { color: GREY }) + 3;

    // ---- fund house
    if (F.house) { y = section(doc, 'Fund house', y); y = txt(doc, `${F.house.name}: ${F.house.top} of its ${F.house.n} funds with a 3-year record (same plan type) are in the top half of their categories (${Math.round(F.house.share * 100)}%).`, M0, y, { size: 7.6, w: CW }) + 3; }

    // ---- steady performers
    if (ck) {
      y = section(doc, `Steady performers in ${cat}`, y);
      const L5 = ck.steady.list.slice(0, 5);
      if (L5.length) {
        y = table(doc, y, ['Fund', '1Y', '3Y*', '5Y*', '5Y rank', 'Beats category', 'Rating', 'Fund size'], L5.map((x) => [x[2] + (x[0] === r[0] ? ' (this fund)' : ''), pc(x[11][3]), pc(x[11][4]), pc(x[11][5]), x[14][5] ? `${x[14][5]}/${x[15][5]}` : '–', x[22] != null ? Math.round(x[22] * 100) + '%' : '–', stars(x[30]), (() => { const zz = X.size(x[26]); return zz ? X.cr(zz.now) : '–'; })()]), { fs: 7, c0: 62 });
      } else y = txt(doc, 'No fund in this category passes every check.', M0, y, { color: GREY }) + 3;
      y = txt(doc, `Steady performers pass every check: ${ck.steady.young ? 'at least 3 years old, top half over 3 years' : 'at least 5 years old, top half over both 3 and 5 years'}, ahead of the category in 60% or more of one-year periods${ck.steady.rated ? ', rated 4 or 5 stars' : ''}, a worst fall no deeper than the category's middle fund and a fund size of ₹1,000 Cr or more without being very large or growing very fast for the category. Ranked by 5-year rank, 3-year rank, consistency, Sortino and worst fall. Funds that did better on these rules, not a recommendation.`, M0, y - 2, { size: 6.2, color: GREY, w: CW }) + 2;
    }
    return doc;
  }
  function footers(doc) {
    const n = doc.getNumberOfPages();
    for (let i = 1; i <= n; i++) {
      doc.setPage(i);
      txt(doc, `Mutual Fund Analyzer · data: AMFI (NAVs, fund size, scheme documents), NSE Indices (total-return indices), fund houses' factsheets (earlier managers) · made ${dmy(new Date().toISOString().slice(0, 10))} · past performance does not guarantee future returns · not investment advice`, M0, 289, { size: 5.8, color: GREY, w: CW - 14 });
      txt(doc, `${i} / ${n}`, W - M0, 289, { size: 6.5, color: GREY, align: 'right' });
    }
  }
  const safe = (s) => String(s).replace(/[^A-Za-z0-9 ._-]+/g, ' ').replace(/\s+/g, ' ').trim();
  function fund(r, opt = {}) {
    const doc = newDoc(); fundPages(doc, r, opt); footers(doc);
    doc.save(`${safe(r[2])} report ${D().asof}.pdf`);
  }
  function portfolio(items, summary) {
    const doc = newDoc();
    // page 1: the portfolio
    doc.setFillColor(...NAVY); doc.rect(0, 0, W, 22, 'F');
    txt(doc, summary.title, M0, 6, { bold: true, size: 14, color: [255, 255, 255] });
    txt(doc, `NAV data to ${dmy(D().asof)}`, M0, 14.5, { size: 7.8, color: [220, 226, 234] });
    let y = 27;
    y = table(doc, y, null, summary.tiles.map((t) => [t[0], t[1]]), { w: 90, fs: 8.5, cols: { 0: { textColor: GREY, halign: 'left' } } });
    if (summary.points.length) { y = section(doc, 'Things to know', y); for (const p of summary.points) y = txt(doc, '• ' + p, M0, y, { size: 7.8, w: CW }) + 1.2; y += 2; }
    y = section(doc, 'Returns of today\'s mix (%; 3Y and 5Y a year)', y);
    y = table(doc, y, ['', '1M', '3M', '6M', '1Y', '3Y', '5Y'], summary.mix, { fs: 7.4, c0: 52, boldRow: 0 });
    y = section(doc, 'Your funds', y);
    y = table(doc, y, ['Fund', 'Value (₹)', '1Y', '3Y', '5Y', '3Y Q', 'Verdict', 'Rating', 'Fund size'], items.map((it) => it.line), { fs: 6.9, c0: 58,
      cell: (dd) => { if (dd.section === 'body' && dd.column.index === 6) { const t = dd.cell.raw; dd.cell.styles.textColor = t === 'Review' ? RUST : t === 'Watch' ? [138, 90, 11] : t === 'Keep' ? [31, 107, 58] : GREY; dd.cell.styles.fontStyle = 'bold'; } } });
    txt(doc, 'One section per fund follows. Verdict: Keep, Watch or Review from the fund\'s 3- and 5-year position in its category, consistency, alpha, size, money leaving it and very fast growth.', M0, y - 2, { size: 6.4, color: GREY, w: CW });
    for (const it of items) { if (!it.row) continue; doc.addPage(); fundPages(doc, it.row, it.opt); }
    footers(doc);
    doc.save(`${safe(summary.file)}.pdf`);
  }
  window.MFR = { fund, portfolio, ready: () => !!(window.jspdf && window.jspdf.jsPDF && window.MF_PDF_FONTS) };
})();
(function () {
  const b = document.getElementById('fund-pdf');
  if (!b) return;
  if (!window.MFR.ready()) { b.hidden = true; return; }
  b.addEventListener('click', () => { const r = window.MFAPP.cur(); if (r) window.MFR.fund(r); });
})();
