/* MF Portfolio Check: reads a CAMS / KFintech CAS (Summary or Detailed) entirely in the browser and analyses it.
   Nothing is uploaded or stored: the PDF, password and results live only in this page's memory.
   The reading, OCR and Detailed-statement parts come from the earlier My Portfolio tab (branch archive/my-portfolio-v1). */
(function () {
  'use strict';
  const A = window.MFAPP;
  const $ = (id) => document.getElementById(id);
  const MON = { jan: 0, feb: 1, mar: 2, apr: 3, may: 4, jun: 5, jul: 6, aug: 7, sep: 8, oct: 9, nov: 10, dec: 11 };
  const DAY = 86400000;
  let STATE = null;   // the only place statement data lives; cleared on close
  const REMOTE_OCR = 'https://dipakmawale.github.io/mf-analyzer-data/ocr/';

  // ---------------------------------------------------------------- small helpers
  const pDate = (s) => { const m = /^(\d{2})-([A-Za-z]{3})-(\d{4})$/.exec(s); return m ? new Date(Date.UTC(+m[3], MON[m[2].toLowerCase()], +m[1])) : null; };
  const fDate = (d) => d ? d3.utcFormat('%d %b %Y')(d) : '–';
  const iso = (d) => d.toISOString().slice(0, 10);
  const num = (s) => { if (s == null) return null; let t = String(s).trim(); const neg = /^\(.*\)$/.test(t) || t.startsWith('-'); t = t.replace(/[(),\s]/g, '').replace(/^-/, ''); const v = parseFloat(t); return isNaN(v) ? null : (neg ? -v : v); };
  const isNum = (t) => /^\(?-?[\d,]*\.\d+\)?$/.test(t);
  const rs = (v, dp = 0) => v == null || isNaN(v) ? '–' : (v < 0 ? '-' : '') + '₹' + Math.abs(v).toLocaleString('en-IN', { minimumFractionDigits: dp, maximumFractionDigits: dp });
  const rsShort = (v) => {
    if (v == null || isNaN(v)) return '–';
    const a = Math.abs(v), s = v < 0 ? '-' : '';
    if (a >= 1e7) return s + '₹' + (a / 1e7).toFixed(2) + ' Cr';
    if (a >= 1e5) return s + '₹' + (a / 1e5).toFixed(2) + ' L';
    return s + '₹' + Math.round(a).toLocaleString('en-IN');
  };
  const pct = (v, signed = true) => v == null || isNaN(v) ? '–' : (signed && v > 0 ? '+' : '') + (v * 100).toFixed(1) + '%';
  const el = (tag, attrs, ...kids) => {
    const e = document.createElement(tag);
    if (attrs) for (const [k, v] of Object.entries(attrs)) { if (k === 'class') e.className = v; else if (k === 'text') e.textContent = v; else if (k.startsWith('on')) e.addEventListener(k.slice(2), v); else e.setAttribute(k, v); }
    for (const k of kids) if (k != null) e.append(k instanceof Node ? k : document.createTextNode(String(k)));
    return e;
  };
  const tone = (e, v) => { if (v > 0) e.classList.add('pos'); else if (v < 0) e.classList.add('neg'); return e; };
  const today = () => { const n = new Date(); return new Date(Date.UTC(n.getFullYear(), n.getMonth(), n.getDate())); };

  // ---------------------------------------------------------------- PDF to lines (pdf.js, in this browser)
  async function pdfLines(buf, password, progress) {
    const lib = window.pdfjsLib;
    if (!lib) throw new Error('The PDF reader did not load.');
    if (!lib.GlobalWorkerOptions.workerSrc) {
      lib.GlobalWorkerOptions.workerSrc = URL.createObjectURL(new Blob([window.PDF_WORKER_SRC || ''], { type: 'text/javascript' }));
    }
    const open = () => lib.getDocument({ data: buf.slice(), password, isEvalSupported: false, disableFontFace: true, useSystemFonts: false, disableAutoFetch: true, enableXfa: false }).promise;
    let doc;
    try { doc = await open(); }
    catch (e) {
      if (!e || e.name === 'PasswordException' || window.pdfjsWorker) throw e;
      // Some sandboxed viewers block background workers: run the PDF reader on the page itself instead.
      await new Promise((res, rej) => { const sc = document.createElement('script'); sc.src = URL.createObjectURL(new Blob([window.PDF_WORKER_SRC || ''], { type: 'text/javascript' })); sc.onload = res; sc.onerror = () => rej(e); document.head.appendChild(sc); });
      doc = await open();
    }
    const out = [];
    try {
      for (let p = 1; p <= doc.numPages; p++) {
        const page = await doc.getPage(p);
        const tc = await page.getTextContent();
        const items = tc.items.filter((i) => i.str && i.str.trim() && Math.abs(i.transform[1]) < 0.01 && Math.abs(i.transform[2]) < 0.01).map((i) => ({ s: i.str, x: i.transform[4], y: i.transform[5], w: i.width || 0 }));
        items.sort((a, b) => b.y - a.y || a.x - b.x);
        const rowsY = [];
        for (const it of items) {
          let row = rowsY.find((r) => Math.abs(r.y - it.y) <= 2.5);
          if (!row) { row = { y: it.y, items: [] }; rowsY.push(row); }
          row.items.push(it);
        }
        rowsY.sort((a, b) => b.y - a.y);
        for (const r of rowsY) {
          r.items.sort((a, b) => a.x - b.x);
          let s = '', end = null;
          for (const it of r.items) {
            if (end !== null) { const gap = it.x - end; s += gap > 6 ? '   ' : gap > 0.8 ? ' ' : ''; }
            s += it.s; end = it.x + it.w;
          }
          out.push(s.replace(/\s+$/, ''));
        }
        page.cleanup();
      }
      // A statement saved with "Print to PDF" or scanned has pictures of text only: read the page images instead.
      if (out.join('').replace(/\s/g, '').length < 40) return { lines: await ocrPages(doc, progress), ocr: true };
    } finally { await doc.destroy(); }
    return { lines: out, ocr: false };
  }

  // ---------------------------------------------------------------- text recognition for picture-only PDFs (in this browser)
  // The engine (about 4 MB) and its English data (3 MB) are public files, downloaded only when needed from this
  // site's ocr/ folder; the statement itself never leaves the page.
  async function ocrBase() {
    const tries = [];
    if (/^https?:$/.test(location.protocol)) tries.push(new URL('ocr/', location.href).href);
    tries.push(REMOTE_OCR);
    for (const b of tries) {
      try {
        const [c, l] = await Promise.all([fetch(b + 'tesseract-core-simd-lstm.wasm.js', { cache: 'force-cache' }), fetch(b + 'eng-traineddata-gz.wasm', { cache: 'force-cache' })]);
        if (c.ok && l.ok) return { core: await c.text(), lang: new Uint8Array(await l.arrayBuffer()) };
      } catch (e) { /* try the next place */ }
    }
    throw new Error('OCR_UNAVAILABLE');
  }
  // Black text on white, whatever the row's shading: CAMS prints folio and fund rows on coloured bars, some with white text.
  // Each pixel row's most common shade is its background; anything far from it is ink. Ruled lines and margins are cleared.
  function cleanForOcr(cx, w, h) {
    const img = cx.getImageData(0, 0, w, h), px = img.data;
    const x0 = Math.round(w * 0.05), x1 = Math.round(w * 0.93), hist = new Uint32Array(64);
    for (let y = 0; y < h; y++) {
      hist.fill(0);
      const row = y * w * 4;
      for (let x = x0; x < x1; x++) { const i = row + x * 4; hist[(0.299 * px[i] + 0.587 * px[i + 1] + 0.114 * px[i + 2]) >> 2]++; }
      let m = 0; for (let k = 1; k < 64; k++) if (hist[k] > hist[m]) m = k;
      const bg = m * 4 + 2;
      let inkCount = 0;
      for (let x = 0; x < w; x++) {
        const i = row + x * 4;
        const ink = x >= x0 && x < x1 && Math.abs(0.299 * px[i] + 0.587 * px[i + 1] + 0.114 * px[i + 2] - bg) > 60;
        if (ink) inkCount++;
        px[i] = px[i + 1] = px[i + 2] = ink ? 0 : 255; px[i + 3] = 255;
      }
      if (inkCount > 0.6 * (x1 - x0)) for (let x = 0; x < w; x++) { const i = row + x * 4; px[i] = px[i + 1] = px[i + 2] = 255; }
    }
    cx.putImageData(img, 0, 0);
  }

  async function ocrPages(doc, progress) {
    const T = window.Tesseract;
    if (!T || !window.OCR_WORKER_SRC) throw new Error('OCR_UNAVAILABLE');
    progress('Downloading the text-recognition engine (about 7 MB, once per visit)…');
    const { core, lang } = await ocrBase();
    // One worker script holding the engine and the worker code, so nothing is loaded by URL inside the worker
    // (a page opened straight from disk cannot load a second blob script there).
    const urls = [URL.createObjectURL(new Blob([core, '\n;\n', window.OCR_WORKER_SRC], { type: 'text/javascript' }))];
    let worker;
    try {
      worker = await T.createWorker([{ code: 'eng', data: lang }], 1, { workerPath: urls[0], workerBlobURL: false, corePath: 'bundled.js', cacheMethod: 'none' });
      await worker.setParameters({ tessedit_pageseg_mode: '6', preserve_interword_spaces: '1' });
      const out = [];
      for (let p = 1; p <= doc.numPages; p++) {
        progress(`Reading page ${p} of ${doc.numPages} from its picture…`);
        const page = await doc.getPage(p);
        const v1 = page.getViewport({ scale: 1 });
        const vp = page.getViewport({ scale: Math.min(4, 2400 / v1.width) });
        const cv = document.createElement('canvas'); cv.width = Math.round(vp.width); cv.height = Math.round(vp.height);
        const cx = cv.getContext('2d'); cx.fillStyle = '#fff'; cx.fillRect(0, 0, cv.width, cv.height);
        await page.render({ canvasContext: cx, viewport: vp }).promise;
        cleanForOcr(cx, cv.width, cv.height);
        const { data } = await worker.recognize(cv);
        for (const ln of (data.lines || []).slice().sort((a, b) => a.bbox.y0 - b.bbox.y0)) {
          const ws = (ln.words || []).filter((w) => w.text && w.text.trim()).sort((a, b) => a.bbox.x0 - b.bbox.x0);
          let str = '', prev = null;
          for (const w of ws) {
            if (prev) { const cw = (prev.bbox.x1 - prev.bbox.x0) / Math.max(1, prev.text.length); str += (w.bbox.x0 - prev.bbox.x1) > 2.5 * cw ? '   ' : ' '; }
            str += w.text; prev = w;
          }
          // drop stray marks at the end of a line (bits of the vertical reference code, table borders)
          let toks = str.split(/(\s+)/);
          while (toks.length && (/^\s*$/.test(toks[toks.length - 1]) || (/^[^.]{1,3}$/.test(toks[toks.length - 1]) && !/^(OK|CAMS)$/.test(toks[toks.length - 1])))) toks.pop();
          str = toks.join('');
          if (str.trim()) out.push(str);
        }
        cv.width = cv.height = 0; page.cleanup();
      }
      return out;
    } finally {
      if (worker) { try { await worker.terminate(); } catch (e) { /* already gone */ } }
      urls.forEach((u) => URL.revokeObjectURL(u));
    }
  }

  // Text recognition can misread a digit: rebuild units from the statement's own running balance where they disagree.
  function repairFromBalances(parsed) {
    let fixed = 0;
    for (const s of parsed.schemes) {
      let prev = s.open || 0;
      for (const t of s.txns) {
        if (t.units == null) continue;
        if (t.balance != null && Math.abs(prev + t.units - t.balance) > 0.0015) {
          const u = +(t.balance - prev).toFixed(3);
          if (u && Math.sign(u) === Math.sign(t.units || u)) { t.units = u; fixed++; }
        }
        if (t.nav && t.units && t.amount != null && Math.abs(Math.abs(t.amount) - Math.abs(t.units * t.nav)) > Math.max(2, 0.03 * Math.abs(t.amount))) {
          t.amount = +(Math.sign(t.units) * Math.abs(t.units * t.nav)).toFixed(2); fixed++;
        }
        prev = t.balance != null ? t.balance : prev + t.units;
      }
    }
    return fixed;
  }

  // ---------------------------------------------------------------- CAMS text parser
  function classify(desc, units, amount) {
    const d = desc.toLowerCase();
    if (!units) {   // charge rows carry an amount only ("..., less STT" on a redemption is not a charge row)
      if (/stamp\s*du/.test(d)) return 'STAMP';
      if (/\bstt\b|securities transaction tax|\*\s*(s|5|8)[t7]{2}\s+pa/.test(d)) return 'STT';
      if (/\btds\b|tax deducted/.test(d)) return 'TDS';
      if (/^\W*\*\*/.test(d) && amount && !/idcw|dividend/.test(d)) return /paid/.test(d) ? 'STT' : 'STAMP';   // a misread *** charge *** row
    }
    if (/reinvest/.test(d) && units) return 'DIV_REINVEST';
    if (/(idcw|dividend|div\.).*(paid|payout|pay out)|(paid|payout).*(idcw|dividend)/.test(d) && !units) return 'DIV_PAYOUT';
    if (/bonus/.test(d)) return 'BONUS';
    if (/switch[\s-]*in|lateral shift in|stp[\s-]*in|transfer[\s-]*in|systematic transfer.*\bin\b/.test(d) && units > 0) return 'SWITCH_IN';
    if (/switch[\s-]*out|lateral shift out|stp[\s-]*out|transfer[\s-]*out|systematic transfer.*\bout\b/.test(d) && units < 0) return 'SWITCH_OUT';
    if (units < 0 && /revers|reject|bounce|returned/.test(d)) return 'REVERSAL';   // a SIP that bounced: cancels its purchase
    if (/merger|consolidat|segregat|change of scheme|conversion/.test(d)) return units > 0 ? 'MERGE_IN' : units < 0 ? 'MERGE_OUT' : 'OTHER';
    if (units < 0 || /redemption|withdrawal|\bswp\b|repurchase/.test(d)) return units ? 'REDEMPTION' : 'OTHER';
    if (units > 0) return /systematic|\bsip\b|instal/.test(d) ? 'SIP' : 'PURCHASE';
    if (!units && amount && /(idcw|dividend)/.test(d)) return 'DIV_PAYOUT';
    return 'OTHER';
  }

  function parseCAS(lines, ocr) {
    // Text recognition sometimes reads a decimal point as a comma ("4,284" for 4.284) or adds a stray mark: amounts,
    // units and prices always have decimals on a CAMS statement, so the last comma in such a number is its decimal point.
    const fix = (tok) => {
      if (!ocr) return tok;
      let t = tok.replace(/[%'"`*,]+$/, '');
      if (/^\(?\d{1,3}(,\d+)+\)?$/.test(t)) { const i = t.lastIndexOf(','); t = t.slice(0, i) + '.' + t.slice(i + 1); }
      return t;
    };
    const res = { investor: null, email: null, period: null, summaryTotal: null, schemes: [], issues: [], unread: [], counts: { lines: lines.length, txns: 0 } };
    let amc = null, folio = null, cur = null, pendingName = null, lastTxn = null, inSummary = false, expectName = false, inHeader = false, wraps = 0;
    const RX = {
      period: /(\d{2}-[A-Za-z]{3}-\d{4})\s+To\s+(\d{2}-[A-Za-z]{3}-\d{4})/,
      email: /Email\s*Id\s*:\s*(\S+@\S+)/i,
      folio: /Folio\s*No\s*:\s*(.+?)(?:\s{2,}|\s+PAN\b|\s+KYC\b|$)/i,
      isin: /ISIN\s*:\s*(IN[A-Z0-9]{10})/,
      advisor: /\(Advisor\s*:\s*([^)]+)\)/i,
      rta: /Registrar\s*:\s*([A-Za-z]+)/i,
      open: /Opening\s+Unit\s+Balance\s*:?\s*([\d,.()-]+)/i,
      close: /Closing\s+Unit\s+Balance\s*:?\s*([\d,.()-]+)/i,
      nav: /NAV\s+on\s+(\d{2}-[A-Za-z]{3}-\d{4})\s*:\s*(?:INR|Rs\.?)\s*([\d,.]+)/i,
      cost: /Total\s+Cost\s+Value\s*[:;]\s*([\d,.]+)/i,
      value: /(?:Market\s+Value|Valuation)\s+on\s+(\d{2}-[A-Za-z]{3}-\d{4})\s*:\s*(?:INR|Rs\.?)\s*([\d,.]+)/i,
      txn: /^(\d{2}-[A-Za-z]{3}-\d{4})\s+(.*)$/,
      amc: /^[A-Za-z][A-Za-z0-9&.'()\s-]*Mutual\s+Fund\s*$/i,
      schemeStart: /^[A-Z0-9]{2,12}\s*-\s*\S/,
    };
    const startScheme = (text) => {
      const after = (text.split(/ISIN\s*[:;]\s*/i)[1] || '').split(/\(|Registrar|Advisor/i)[0];
      const im = after ? [null, after.replace(/[^A-Za-z0-9]/g, '').toUpperCase()] : null;
      const cand = im ? im[1].slice(0, 12) : '';
      const isin = /^IN[A-Z0-9]{10}$/.test(cand) ? cand : null;   // CAMS sometimes wraps the ISIN onto the next line
      let name = text.replace(/^[A-Z0-9]{2,12}\s*-\s*/, '').split(/\s*-?\s*ISIN\s*:/i)[0];
      name = name.replace(/\(Non[-\s]*Demat\)/i, '').replace(/\s*-\s*$/, '').replace(/\s+/g, ' ').trim();
      cur = { amc, folio, name, isin, isinRaw: cand ? im[1].replace(/\s+/g, '').slice(0, 14) : null, advisor: (RX.advisor.exec(text) || [])[1] || null, rta: (RX.rta.exec(text) || [])[1] || null,
              open: null, close: null, navCas: null, navDate: null, costCas: null, valueCas: null, valueDate: null, txns: [] };
      res.schemes.push(cur); lastTxn = null;
      if (!isin) res.issues.push({ kind: 'scheme_without_isin', text });
    };
    const PAGE_FURNITURE = /^Date\b|Page\s+\d+|Consolidated Account Statement|Statement Period|\d{2}-[A-Za-z]{3}-\d{4}\s+To\s+\d{2}-[A-Za-z]{3}-\d{4}|Unit Balance$|^Amount\b|\(INR\)|^\(?Rs\.?\)?$/i;
    for (let raw of lines) {
      const line = raw.replace(/\s+/g, ' ').trim();
      if (!line) continue;
      let m;
      if (!res.period && (m = RX.period.exec(line))) { res.period = [pDate(m[1]), pDate(m[2])]; continue; }
      if (!res.email && (m = RX.email.exec(line))) { res.email = m[1]; expectName = true; continue; }
      if (expectName) { expectName = false; const nm = raw.split(/\s{3,}/)[0].trim(); if (/^[A-Za-z][A-Za-z .']{2,60}$/.test(nm)) res.investor = nm.replace(/\s+/g, ' ').toUpperCase(); continue; }
      if (/Portfolio\s+Summary/i.test(line)) { inSummary = true; continue; }
      if (folio && /Consolidated Account Statement/i.test(line)) { inHeader = true; lastTxn = null; continue; }
      if (inHeader) {
        if (/^Date\s+Transaction/i.test(line) || /^Page\s+\d+\s+of\s+\d+/i.test(line)) { inHeader = false; continue; }
        const structural = RX.txn.test(line) || RX.folio.test(line) || RX.isin.test(line) || RX.open.test(line) || RX.close.test(line) || RX.value.test(line) || RX.cost.test(line) || (RX.amc.test(line) && !line.split(' ').some(isNum));
        if (!structural) continue;
        inHeader = false;   // the column header was missing: carry on with this line
      }
      if (inSummary && (RX.folio.test(line) || (RX.amc.test(line) && !line.split(' ').some(isNum)))) inSummary = false;   // summary without a Total line
      if (inSummary) {
        if (/^Total\b/i.test(line)) { const ns = line.split(' ').filter(isNum).map(num); if (ns.length) res.summaryTotal = { cost: ns[0], value: ns[ns.length - 1] }; inSummary = false; }
        continue;
      }
      if (RX.amc.test(line) && !RX.txn.test(line)) { amc = line.replace(/\s+/g, ' '); pendingName = null; continue; }
      if ((m = RX.folio.exec(line))) { folio = m[1].replace(/\s+/g, ' ').trim(); pendingName = null; cur = null; continue; }
      if (/^Nominee\s*\d/i.test(line)) continue;
      if (RX.isin.test(line) || (/Registrar\s*:/i.test(line) && pendingName)) {
        startScheme((pendingName ? pendingName + ' ' : '') + line); pendingName = null; continue;
      }
      if (folio && !cur && RX.schemeStart.test(line) && !RX.txn.test(line)) { pendingName = line; continue; }
      if (folio && cur && cur.close !== null && RX.schemeStart.test(line) && !RX.txn.test(line) && !/Balance|NAV|Cost|Value/i.test(line)) { pendingName = line; continue; }
      if (!cur) continue;
      if ((m = RX.open.exec(line))) { cur.open = num(m[1]); continue; }
      let hit = false;
      if ((m = RX.close.exec(line))) { cur.close = num(m[1]); hit = true; }
      if ((m = RX.nav.exec(line))) { cur.navDate = pDate(m[1]); cur.navCas = num(m[2]); hit = true; }
      if ((m = RX.cost.exec(line))) { cur.costCas = num(m[1]); hit = true; }
      if ((m = RX.value.exec(line))) { cur.valueDate = pDate(m[1]); cur.valueCas = num(m[2]); hit = true; }
      if (hit) { lastTxn = null; continue; }
      if ((m = RX.txn.exec(line))) {
        const date = pDate(m[1]); const toks = m[2].split(' ');
        const nums = [];
        while (toks.length && isNum(fix(toks[toks.length - 1]))) nums.unshift(num(fix(toks.pop())));
        const desc = toks.join(' ').trim();
        let amount = null, units = null, nav = null, balance = null;
        if (nums.length >= 4) [amount, units, nav, balance] = nums.slice(-4);
        else if (nums.length === 3) [units, nav, balance] = nums;
        else if (nums.length === 2) [units, balance] = nums;
        else if (nums.length === 1) amount = nums[0];
        else { if (/\d[\d,]*\.\d/.test(m[2])) res.unread.push(raw); lastTxn = null; continue; }   // text-only rows (address or nominee updates) carry no money
        if (amount !== null && units !== null && Math.sign(amount) !== Math.sign(units) && amount !== 0) amount = Math.sign(units) * Math.abs(amount);
        const t = { date, desc, amount, units, nav, balance, type: classify(desc, units, amount) };
        cur.txns.push(t); lastTxn = t; wraps = 0; res.counts.txns++;
        if (t.type === 'OTHER' && (units || amount)) res.issues.push({ kind: 'unknown_txn', text: raw });
        continue;
      }
      if (PAGE_FURNITURE.test(line)) { lastTxn = null; continue; }
      if (lastTxn && wraps < 2 && !line.split(' ').some(isNum)) { wraps++; lastTxn.desc += ' ' + line; lastTxn.type = classify(lastTxn.desc, lastTxn.units, lastTxn.amount); continue; }
      if (/^\d{2}-[A-Za-z]{3}-\d{4}/.test(line)) res.unread.push(raw);
    }
    return res;
  }

  // ---------------------------------------------------------------- analytics
  function lev(a, b) {
    const m = a.length, n = b.length; if (Math.abs(m - n) > 2) return 9;
    let prev = Array.from({ length: n + 1 }, (_, j) => j);
    for (let i = 1; i <= m; i++) { const cur = [i]; for (let j = 1; j <= n; j++) cur[j] = Math.min(prev[j] + 1, cur[j - 1] + 1, prev[j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1)); prev = cur; }
    return prev[n];
  }

  function xirr(flows) {
    const f = flows.filter((x) => x[1] && isFinite(x[1])).sort((a, b) => a[0] - b[0]);
    if (f.length < 2 || !f.some((x) => x[1] > 0) || !f.some((x) => x[1] < 0)) return null;
    const t0 = f[0][0];
    const npv = (r) => f.reduce((s, [d, v]) => s + v / Math.pow(1 + r, (d - t0) / (365 * DAY)), 0);
    const dnpv = (r) => f.reduce((s, [d, v]) => { const t = (d - t0) / (365 * DAY); return s - t * v / Math.pow(1 + r, t + 1); }, 0);
    let r = 0.1;
    for (let i = 0; i < 60; i++) { const y = npv(r), dy = dnpv(r); if (!dy) break; const nr = r - y / dy; if (!isFinite(nr) || nr <= -0.9999) break; if (Math.abs(nr - r) < 1e-8) return nr; r = nr; }
    let lo = -0.9999, hi = 10, flo = npv(lo), fhi = npv(hi);
    if (flo * fhi > 0) return null;
    for (let i = 0; i < 200; i++) { const mid = (lo + hi) / 2, fm = npv(mid); if (Math.abs(fm) < 1e-6) return mid; if (flo * fm < 0) { hi = mid; } else { lo = mid; flo = fm; } }
    return (lo + hi) / 2;
  }

  function taxClass(row, D) {
    if (!row) return { cls: 'other', listed: false, assumed: true };
    const asset = D.dict.group[row[7]].split(' | ')[0];
    const cat = D.dict.cat[row[6]];
    const listed = asset === 'ETF';
    if (asset === 'Equity' || /^(Index Fund|ETF) - Equity$/.test(cat)) return { cls: 'equity', listed };
    if (asset === 'Hybrid' && /Aggressive Hybrid|Arbitrage|Equity Savings/i.test(cat)) return { cls: 'equity', listed };
    if (asset === 'Hybrid' && /Balanced Advantage|Dynamic Asset Allocation/i.test(cat)) return { cls: 'equity', listed, assumed: true };
    if (asset === 'Debt' || /^(Index Fund|ETF) - Debt$/.test(cat) || /Conservative Hybrid/i.test(cat)) return { cls: 'debt', listed };
    return { cls: 'other', listed };
  }

  function capBucket(row, D) {
    if (!row) return 'Unknown';
    const asset = D.dict.group[row[7]].split(' | ')[0], cat = D.dict.cat[row[6]], n = row[3].toUpperCase();
    if (asset === 'Equity') {
      if (/^Large Cap/.test(cat)) return 'Large cap';
      if (/^Mid Cap/.test(cat)) return 'Mid cap';
      if (/^Small Cap/.test(cat)) return 'Small cap';
      if (/Large & Mid/.test(cat)) return 'Large & mid cap';
      if (/Sectoral|Thematic/.test(cat)) return 'Sectoral / thematic';
      return 'Flexi, multi, ELSS & other';
    }
    if (/Equity$/.test(cat)) {
      if (/SMALLCAP|SMALL CAP/.test(n)) return 'Small cap';
      if (/MIDCAP|MID CAP/.test(n)) return 'Mid cap';
      if (/NIFTY 50\b|SENSEX|NEXT 50|NIFTY 100\b|TOP 100|BSE 100\b/.test(n)) return 'Large cap';
      return 'Index / ETF equity (other)';
    }
    return 'Not equity';
  }

  // Returns and ranks are compared for Growth options only, so an IDCW holding borrows its Growth sibling's figures.
  function peerRow(row, D) {
    if (!row || row[9] === 1) return row;
    return D.rows.find((x) => x[9] === 1 && x[1] === row[1] && x[2] === row[2] && x[4] === row[4]) || row;
  }

  function analyse(parsed) {
    const D = A.D(), byCode = A.byCode();
    const byIsin = new Map();
    for (const r of D.rows) { if (r[24]) byIsin.set(r[24], r); if (r[25]) byIsin.set(r[25], r); }
    const findRow = (isin) => {
      if (!isin || isin.length < 10) return null;
      if (byIsin.has(isin)) return byIsin.get(isin);
      if (!parsed.ocr) return null;
      // text recognition can read 0 as O, 1 as I, or add/drop a character: accept a unique near match
      const canon = (x) => x.replace(/O/g, '0').replace(/[IL]/g, (c, i) => (i < 3 ? c : '1'));
      const c = canon(isin); let best = null, bestD = 3, tie = false;
      for (const [k, r] of byIsin) {
        if (k.slice(0, 3) !== c.slice(0, 3)) continue;
        const d = lev(canon(k), c);
        if (d < bestD) { best = r; bestD = d; tie = false; } else if (d === bestD && best && r[0] !== best[0]) tie = true;
      }
      return best && !tie && bestD <= 2 ? best : null;
    };
    const asof = new Date(D.asof + 'T00:00:00Z'), now = today();
    const fyStart = new Date(Date.UTC(now.getUTCMonth() >= 3 ? now.getUTCFullYear() : now.getUTCFullYear() - 1, 3, 1));
    const holdings = [], allFlows = [], realisedFY = { equityLT: 0, equityST: 0, other: 0 };
    const issues = parsed.issues.slice();
    for (const s of parsed.schemes) {
      const row = findRow(s.isin) || (parsed.ocr ? findRow(s.isinRaw) || findRow(s.isinRaw && s.isinRaw.slice(0, 13)) : null);
      if (row) { s.amc = D.dict.house[row[1]]; if (parsed.ocr && s.isin !== row[24] && s.isin !== row[25]) s.isin = row[24] || row[25]; }
      const tx = s.txns.slice().sort((a, b) => a.date - b.date);
      const lots = [], flows = [], realised = [];
      if (s.open && s.open > 0.0005) {
        const start = parsed.period ? parsed.period[0] : (tx[0] ? tx[0].date : asof);
        lots.push({ date: start, units: s.open, cost: null, opening: true });
        issues.push({ kind: 'opening_balance', text: s.name });
      }
      if (s.open && s.open > 0.0005) {
        // Units held before the statement starts: count them as invested at their value on the start date, so XIRR covers the statement period.
        const start = parsed.period ? parsed.period[0] : null;
        let nav0 = null;
        if (row && start && D.series[row[0]]) {
          const pth = A.path(D.series[row[0]]), months = D.months.map((x) => new Date(x + 'T00:00:00Z'));
          let j = -1; months.forEach((mm, i) => { if (mm <= start && pth[i] != null) j = i; });
          const last = pth[pth.length - 1];
          if (j >= 0 && last) nav0 = row[8] * pth[j] / last;
        }
        const v0 = nav0 ? s.open * nav0 : (s.costCas != null && s.close ? s.costCas * s.open / s.close : null);
        if (v0 && start) flows.push([start, -v0, 'OPENING']);
      }
      let lastLot = null, units = s.open || 0;
      const pendingRev = [];   // reversals listed before the purchase they cancel
      for (const t of tx) {
        const amt = Math.abs(t.amount || 0), u = Math.abs(t.units || 0);
        switch (t.type) {
          case 'PURCHASE': case 'SIP': case 'SWITCH_IN': case 'MERGE_IN': {
            const pr = pendingRev.findIndex((x) => Math.abs(x - u) < 0.002);
            if (pr >= 0) { pendingRev.splice(pr, 1); lastLot = null; flows.push([t.date, -amt, t.type]); break; }
            lastLot = { date: t.date, units: u, cost: amt }; lots.push(lastLot); units += u;
            if (t.type !== 'MERGE_IN') flows.push([t.date, -amt, t.type]);
            break;
          }
          case 'REVERSAL': {
            let k = -1; for (let j = lots.length - 1; j >= 0; j--) if (Math.abs(lots[j].units - u) < 0.002 && lots[j].date <= t.date) { k = j; break; }
            if (k >= 0) { lots.splice(k, 1); units -= u; } else pendingRev.push(u);
            lastLot = null; flows.push([t.date, amt, 'REVERSAL']);
            break;
          }
          case 'DIV_REINVEST': lastLot = { date: t.date, units: u, cost: amt }; lots.push(lastLot); units += u; break;
          case 'BONUS': lots.push({ date: t.date, units: u, cost: 0 }); units += u; break;
          case 'STAMP': {
            const sv = t.amount || 0;   // negative when the purchase was reversed
            const target = sv > 0 ? ([...lots].reverse().find((l) => +l.date === +t.date) || lastLot) : null;
            if (target && target.cost !== null) target.cost += sv;
            flows.push([t.date, -sv, 'STAMP']); break;
          }
          case 'REDEMPTION': case 'SWITCH_OUT': case 'MERGE_OUT': {
            let rem = u; const proceeds = amt;
            while (rem > 1e-6 && lots.length) {
              const l = lots[0], take = Math.min(l.units, rem), share = take / u;
              const lc = l.cost === null ? null : l.cost * take / l.units;
              realised.push({ buy: l.date, sell: t.date, units: take, cost: lc, proceeds: proceeds * share });
              if (l.cost !== null) l.cost -= lc;
              l.units -= take; rem -= take; if (l.units <= 1e-6) lots.shift();
            }
            units -= u;
            if (t.type !== 'MERGE_OUT') flows.push([t.date, amt, t.type]);
            break;
          }
          case 'DIV_PAYOUT': flows.push([t.date, amt, 'DIV']); break;
          default: break;
        }
      }
      const closeUnits = s.close != null ? s.close : units;
      if (Math.abs(units - closeUnits) > 0.01) issues.push({ kind: 'units_mismatch', text: `${s.name}: transactions add up to ${units.toFixed(3)} units, statement says ${closeUnits.toFixed(3)}` });
      const navNow = row && row[8] != null ? row[8] : s.navCas;
      const navDate = row && row[8] != null ? asof : s.navDate;
      const value = closeUnits * (navNow || 0);
      const knownCost = lots.every((l) => l.cost !== null);
      let cost = lots.reduce((a, l) => a + (l.cost || 0), 0);
      if (!knownCost && s.costCas != null) cost = s.costCas;
      if (s.costCas != null && knownCost && closeUnits > 0.001 && Math.abs(cost - s.costCas) > Math.max(5, 0.01 * s.costCas)) issues.push({ kind: 'cost_mismatch', text: `${s.name}: cost worked out ${cost.toFixed(2)}, statement says ${s.costCas.toFixed(2)}` });
      if (!row) issues.push({ kind: 'unmatched', text: `${s.name} (${s.isin || 'no ISIN'})` });
      const hflows = flows.map((f) => [f[0], f[1]]);
      if (closeUnits > 0.0005) hflows.push([navDate || asof, value]);
      for (const f of flows) allFlows.push([f[0], f[1], f[2], !!(row && D.series[row[0]])]);
      const tc = taxClass(row, D);
      for (const r of realised) {
        if (r.sell < fyStart || r.cost === null) continue;
        const g = r.proceeds - r.cost, days = (r.sell - r.buy) / DAY;
        if (tc.cls === 'equity') { if (days > 365) realisedFY.equityLT += g; else realisedFY.equityST += g; } else realisedFY.other += g;
      }
      holdings.push({ s, row, ref: peerRow(row, D), code: row ? row[0] : null, units: closeUnits, navNow, navDate, value, cost, knownCost, lots, realised, flows,
                      xirr: closeUnits > 0.0005 ? xirr(hflows) : null, tax: tc });
    }
    const live = holdings.filter((h) => h.units > 0.0005);
    const total = live.reduce((a, h) => a + h.value, 0), cost = live.reduce((a, h) => a + h.cost, 0);
    const pflows = allFlows.map((f) => [f[0], f[1]]); if (total > 0) pflows.push([asof, total]);
    const casValue = parsed.schemes.reduce((a, s) => a + (s.valueCas || 0), 0);
    const casDate = parsed.schemes.map((s) => s.valueDate || s.navDate).filter(Boolean).sort((a, b) => b - a)[0] || (parsed.period && parsed.period[1]);
    const recon = { casValue, casTotal: parsed.summaryTotal, parsedValueAtCasNav: parsed.schemes.reduce((a, s) => a + (s.close || 0) * (s.navCas || 0), 0) };
    if (parsed.summaryTotal && Math.abs(parsed.summaryTotal.value - casValue) > Math.max(10, 0.002 * casValue)) issues.push({ kind: 'total_mismatch', text: `Scheme values add up to ${casValue.toFixed(2)}, statement total says ${parsed.summaryTotal.value.toFixed(2)}` });
    if (Math.abs(recon.parsedValueAtCasNav - casValue) > Math.max(10, 0.002 * casValue)) issues.push({ kind: 'value_mismatch', text: `Units × statement NAV = ${recon.parsedValueAtCasNav.toFixed(2)} vs statement value ${casValue.toFixed(2)}` });
    return { parsed, holdings, live, total, cost, gain: total - cost, xirr: xirr(pflows), flows: allFlows, asof, now, fyStart, casValue, casDate, realisedFY, issues, recon };
  }

  function elssLocks(P) {
    const D = A.D(), now = P.now, locked = [];
    let lockedValue = 0;
    for (const h of P.live) {
      if (!h.row || !/^ELSS/.test(D.dict.cat[h.row[6]])) continue;
      for (const l of h.lots) {
        const unlock = new Date(Date.UTC(l.date.getUTCFullYear() + 3, l.date.getUTCMonth(), l.date.getUTCDate()));
        if (unlock > now) { const v = l.units * h.navNow; lockedValue += v; locked.push({ name: h.s.name, units: l.units, value: v, unlock }); }
      }
    }
    locked.sort((a, b) => a.unlock - b.unlock);
    return { locked, lockedValue };
  }

  const EXEMPT = 125000, R_EQ_ST = 0.20, R_LT = 0.125;
  function taxView(P) {
    const now = P.now, rows = [], soon = [];
    let eqST = 0, eqLT = 0, othLT = 0, slab = 0, grand = false, unknown = false;
    for (const h of P.live) {
      const tc = h.tax; let st = 0, lt = 0, sl = 0;
      for (const l of h.lots) {
        if (l.cost === null) { unknown = true; continue; }
        const v = l.units * h.navNow, g = v - l.cost, days = (now - l.date) / DAY;
        if (tc.cls === 'equity') {
          if (l.date < Date.UTC(2018, 1, 1)) grand = true;
          if (days > 365) lt += g; else { st += g; if (days > 300 && g > 0) soon.push({ name: h.s.name, date: new Date(+l.date + 366 * DAY), gain: g }); }
        } else if (tc.cls === 'debt' && l.date >= Date.UTC(2023, 3, 1)) sl += g;
        else { const lim = tc.listed ? 365 : 730; if (days > lim) lt += g; else sl += g; }
      }
      if (tc.cls === 'equity') { eqST += st; eqLT += lt; } else { othLT += lt; slab += sl; }
      rows.push({ h, cls: tc, st, lt, slab: sl });
    }
    const used = Math.max(0, P.realisedFY.equityLT);
    const exemptLeft = Math.max(0, EXEMPT - used);
    const taxEqST = Math.max(0, eqST) * R_EQ_ST;
    const taxEqLT = Math.max(0, eqLT - exemptLeft) * R_LT;
    const taxOthLT = Math.max(0, othLT) * R_LT;
    return { rows, eqST, eqLT, othLT, slab, exemptLeft, used, taxEqST, taxEqLT, taxOthLT, soon: soon.sort((a, b) => a.date - b.date), grand, unknown };
  }

  const monthYear = (d) => d3.utcFormat('%b %Y')(d);

  // Value of the given holdings each month, next to the same cash flows put into the Nifty 50 index fund on the same dates.
  // whole = true: switches between your own funds are internal and ignored.
  function benchmark(P, hs, whole) {
    const D = A.D(), months = D.months.map((m) => new Date(m + 'T00:00:00Z'));
    const bench = A.byCode().get(120716);
    const bp = bench && A.path(D.series[120716]);
    if (!bp) return null;
    const lvl = (path, d) => {
      let j = months.findIndex((m) => m >= d);
      if (j === -1) j = months.length - 1;
      if (j === 0 || path[j - 1] == null) return path[j];
      const a = months[j - 1], b = months[j], w = (d - a) / (b - a);
      return path[j - 1] + (path[j] - path[j - 1]) * Math.min(1, Math.max(0, w));
    };
    const use = hs.filter((h) => h.row && D.series[h.code]);
    if (!use.length) return null;
    const port = months.map(() => 0), cover = months.map(() => true);
    const from = P.parsed.period ? P.parsed.period[0] : null;
    let fromIdx = -1; if (from) months.forEach((mm, i) => { if (mm <= from) fromIdx = i; });
    for (const h of use) {
      const p = A.path(D.series[h.code]); const last = p[p.length - 1];
      const tx = h.s.txns.slice().sort((a, b) => a.date - b.date);
      let u = h.s.open || 0, k = 0;
      months.forEach((m, i) => {
        if (i < fromIdx) return;   // nothing is known before the statement starts (same start point as XIRR)
        while (k < tx.length && tx[k].date <= m) { if (tx[k].units) u += tx[k].units; k++; }
        if (u > 0.0005) { if (p[i] == null) cover[i] = false; else port[i] += u * h.row[8] * p[i] / last; }
      });
    }
    const i0 = port.findIndex((v) => v > 0);
    if (i0 < 0) return null;
    const firstFlow = d3.min(use.flatMap((h) => h.flows.map((f) => f[0])));
    // Opening holdings are already inside the starting value, so they count as invested at the start, not as later money in.
    const ext = use.flatMap((h) => h.flows).filter((f) => !whole || (f[2] !== 'SWITCH_IN' && f[2] !== 'SWITCH_OUT'))
      .map((f) => (f[2] === 'OPENING' && f[0] > months[i0] ? [months[i0], f[1], f[2]] : f)).sort((a, b) => a[0] - b[0]);
    const pre = ext.filter((f) => f[0] <= months[i0]);
    let inv = -d3.sum(pre, (f) => f[1]), bu = port[i0] / bp[i0], k = pre.length;
    const benchV = months.map(() => null), invested = months.map(() => null), portV = months.map(() => null);
    const bflows = [[months[i0], -port[i0]]];
    for (let i = i0; i < months.length; i++) {
      while (k < ext.length && ext[k][0] <= months[i]) { const f = ext[k]; const l = lvl(bp, f[0]); bu += -f[1] / l; inv += -f[1]; bflows.push([f[0], f[1]]); k++; }
      benchV[i] = bu * bp[i]; invested[i] = inv; portV[i] = cover[i] ? port[i] : null;
    }
    const lastV = port[months.length - 1];
    bflows.push([months[months.length - 1], benchV[months.length - 1]]);
    const pfl = [[months[i0], -port[i0]], ...ext.filter((f) => f[0] > months[i0]).map((f) => [f[0], f[1]]), [months[months.length - 1], lastV]];
    const cut = firstFlow != null && firstFlow < months[Math.max(0, i0 - 1)];
    const out = { portV, benchV, invested, benchXirr: xirr(bflows), portXirr: xirr(pfl), start: months[i0], cut, months };
    if (!cut && firstFlow >= months[0]) {
      // the whole history is inside the price data: use the exact cash-flow dates for both returns
      const fl = ext.map((f) => [f[0], f[1]]);
      let nu = 0; for (const [d, v] of fl) nu += -v / lvl(bp, d);
      const end = months[months.length - 1];
      out.benchXirr = xirr([...fl, [end, nu * bp[bp.length - 1]]]);
      out.portXirr = xirr([...fl, [end, lastV]]);
      out.exact = true;
    }
    return out;
  }

  // ---------------------------------------------------------------- Excel export: fills the styled template in this browser
  const xesc = (s) => String(s).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c])).replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F]/g, '');
  const colN = (s) => [...s].reduce((a, c) => a * 26 + c.charCodeAt(0) - 64, 0);
  const colL = (n) => { let s = ''; while (n) { const m = (n - 1) % 26; s = String.fromCharCode(65 + m) + s; n = (n - m - 1) / 26; } return s; };
  const serial = (d) => d / DAY + 25569;   // Excel day number
  function cellXml(ref, s, v) {
    const st = s ? ` s="${s}"` : '';
    if (v == null || v === '' || (typeof v === 'number' && !isFinite(v))) return `<c r="${ref}"${st}/>`;
    if (typeof v === 'number') return `<c r="${ref}"${st}><v>${v}</v></c>`;
    if (typeof v === 'object' && v.f) return `<c r="${ref}"${st}><f>${xesc(v.f)}</f></c>`;
    return `<c r="${ref}"${st} t="inlineStr"><is><t xml:space="preserve">${xesc(v)}</t></is></c>`;
  }
  function setCells(xml, values) {
    for (const [ref, v] of Object.entries(values)) {
      const re = new RegExp(`<c r="${ref}"([^>]*?)(?:/>|>[\\s\\S]*?</c>)`);
      const m = re.exec(xml); if (!m) continue;
      const s = (/\bs="(\d+)"/.exec(m[1]) || [])[1];
      xml = xml.replace(re, cellXml(ref, s, v));
    }
    return xml;
  }
  // Replace rows from the prototype row on with data rows that copy the prototype's styles (and an optional total row).
  function fillRows(xml, proto, rows, total) {
    const styles = (r) => { const m = new RegExp(`<row r="${r}"[^>]*>([\\s\\S]*?)</row>`).exec(xml); const o = {}; if (m) for (const c of m[1].matchAll(/<c r="([A-Z]+)\d+"([^>]*?)(?:\/>|>)/g)) o[c[1]] = (/\bs="(\d+)"/.exec(c[2]) || [])[1]; return o; };
    const sData = styles(proto), sTotal = total ? styles(proto + 1) : null;
    const head = xml.slice(0, xml.indexOf(`<row r="${proto}"`)), tail = xml.slice(xml.indexOf('</sheetData>'));
    let out = '', r = proto, maxC = 1;
    const line = (vals, st) => { const cells = vals.map((v, j) => cellXml(colL(j + 1) + r, st[colL(j + 1)], v)).join(''); maxC = Math.max(maxC, vals.length); out += `<row r="${r}">${cells}</row>`; r++; };
    rows.forEach((v) => line(v, sData));
    if (total) line(total(proto, r - 1), sTotal);
    const last = Math.max(proto, r - 1);
    let res = head + out + tail;
    res = res.replace(/<dimension ref="[^"]*"\/>/, `<dimension ref="A1:${colL(maxC)}${last}"/>`);
    res = res.replace(/<autoFilter ref="([A-Z]+)(\d+):([A-Z]+)\d+"\/>/, (m0, a, b, c) => `<autoFilter ref="${a}${b}:${c}${Math.max(+b + 1, last - (total ? 1 : 0))}"/>`);
    return { xml: res, last: rows.length ? proto + rows.length - 1 : proto };
  }


  // ================================================================ MF Portfolio Check
  // ---------------------------------------------------------------- shared lookups
  const PERIODS = ['1M', '3M', '6M', '1Y', '3Y', '5Y'];
  const YEARS = [1 / 12, 0.25, 0.5, 1, 3, 5];          // 3Y and 5Y are annualised (CAGR), the rest are plain returns
  const NIFTY = 120716;                                  // UTI Nifty 50 Index Fund - Direct - Growth
  const fixNum = (tok, ocr) => {
    if (!ocr) return tok;
    let t = tok.replace(/[%'"`*,]+$/, '');
    if (/^\(?\d{1,3}(,\d+)+\)?$/.test(t)) { const i = t.lastIndexOf(','); t = t.slice(0, i) + '.' + t.slice(i + 1); }
    return t;
  };
  function isinFinder(D, ocr) {
    const byIsin = new Map();
    for (const r of D.rows) { if (r[24]) byIsin.set(r[24], r); if (r[25]) byIsin.set(r[25], r); }
    const canon = (x) => x.replace(/O/g, '0').replace(/[IL]/g, (c, i) => (i < 3 ? c : '1'));
    return (isin) => {
      if (!isin || isin.length < 10) return null;
      if (byIsin.has(isin)) return byIsin.get(isin);
      if (!ocr) return null;
      const c = canon(isin); let best = null, bestD = 3, tie = false;
      for (const [k, r] of byIsin) {
        if (k.slice(0, 3) !== c.slice(0, 3)) continue;
        const d = lev(canon(k), c);
        if (d < bestD) { best = r; bestD = d; tie = false; } else if (d === bestD && best && r[0] !== best[0]) tie = true;
      }
      return best && !tie && bestD <= 2 ? best : null;
    };
  }
  // The Direct, Growth plan of the same scheme: what a Regular holding would earn without commission.
  function directOf(row, D) {
    if (!row) return null;
    const d = D.rows.find((x) => x[1] === row[1] && x[2] === row[2] && D.dict.plan[x[4]] === 'Direct' && x[9] === 1);
    if (d) return d;
    // Some fund houses' AMFI names carry no plan, so the Direct twin can't be named. Take the sibling with the best
    // 3-year return when its lead over this plan looks like a commission gap (0.2% to 2.5% a year).
    const own = row[11][4]; if (own == null) return null;
    const sib = D.rows.filter((x) => x !== row && x[1] === row[1] && x[2] === row[2] && x[11][4] != null).sort((a, b) => b[11][4] - a[11][4])[0];
    return sib && sib[11][4] - own > 0.002 && sib[11][4] - own < 0.025 ? sib : null;
  }
  // Rough split of a fund into equity, debt and gold, for the risk-profile comparison.
  function assetSplit(h, D) {
    const row = h.row, n = (h.s.name + ' ' + (row ? row[3] : '')).toUpperCase();
    if (/GOLD|SILVER/.test(n) && !/GOLDMAN/.test(n)) return { equity: 0, debt: 0, gold: 1 };
    if (!row) return { equity: 1, debt: 0, gold: 0 };
    const asset = D.dict.group[row[7]].split(' | ')[0], cat = D.dict.cat[row[6]];
    if (asset === 'Equity') return { equity: 1, debt: 0, gold: 0 };
    if (asset === 'Debt') return { equity: 0, debt: 1, gold: 0 };
    const mix = { 'Aggressive Hybrid Fund': [0.75, 0.25], 'Balanced Hybrid Fund': [0.5, 0.5], 'Conservative Hybrid Fund': [0.2, 0.8], 'Balanced Advantage Fund/ Dynamic Asset Allocation': [0.5, 0.5],
      'Equity Savings Fund': [0.35, 0.65], 'Arbitrage Fund': [0, 1], 'Multi Asset Allocation Fund': [0.5, 0.3, 0.2] }[cat];
    if (mix) return { equity: mix[0], debt: mix[1], gold: mix[2] || 0 };
    if (/Debt|Liquid|Overnight|Money Market|Gilt|Bond/i.test(cat)) return { equity: 0, debt: 1, gold: 0 };
    return { equity: 1, debt: 0, gold: 0 };
  }

  // ---------------------------------------------------------------- CAS Summary reader
  function kindOf(lines) {
    const head = lines.slice(0, 80).join(' ');
    if (/Consolidated\s+Account\s+Summary/i.test(head)) return 'summary';
    if (/Consolidated\s+Account\s+Statement/i.test(head)) return 'detailed';
    return lines.some((l) => /Opening\s+Unit\s+Balance/i.test(l)) ? 'detailed' : 'summary';
  }
  // Text recognition splits numbers ("102, 000.000", "105. 0984") and ISINs ("INF767 KON 956"), and reads 0 as O.
  function ocrMerge(toks) {
    const out = [];
    for (let i = 0; i < toks.length; i++) {
      let t = toks[i].replace(/(^|[^A-Za-z])[(|l1!]?NF(?=[A-Z0-9]{9})/, '$1INF');   // Indian fund ISINs start INF; the I is often misread
      if (/^\(?[\d,]*\d[.,]$/.test(t) && i + 1 < toks.length && /^\d[\d,.]*\)?$/.test(toks[i + 1])) { t += toks[++i]; }
      else if (/^\W*IN[A-Z0-9]{3,10}$/i.test(t)) {
        let a = t.replace(/^\W+/, '');
        while (a.length < 12 && i + 1 < toks.length && /^[A-Z0-9]{1,6}$/i.test(toks[i + 1]) && a.length + toks[i + 1].length <= 12) a += toks[++i];
        t = t.replace(/[A-Z0-9].*$/i, '') + a;
      }
      if (/^\(?[\dOoIlSB,]*[.,][\dOoIlSB]+\)?$/.test(t) && /\d/.test(t)) t = t.replace(/[Oo]/g, '0').replace(/[Il]/g, '1').replace(/S/g, '5').replace(/B/g, '8');
      out.push(t);
    }
    return out;
  }
  // A figure recognised with one or two wrong digits, compared with what it should be.
  function nearDigits(a, b, dp) {
    if (a == null || b == null) return false;
    const x = Math.abs(a).toFixed(dp).replace('.', ''), y = Math.abs(b).toFixed(dp).replace('.', '');
    if (x.length !== y.length) return false;
    let d = 0; for (let i = 0; i < x.length; i++) if (x[i] !== y[i]) d++;
    return d >= 1 && d <= 2;
  }
  // Each row must satisfy units × NAV = value, and the rows must add up to the Total line. Use that to correct misread figures.
  function repairSummary(parsed, find, D) {
    let fixed = 0;
    for (const s of parsed.schemes) {
      const row = find(s.isin) || find(s.isinRaw);
      if (row && s.navDate && iso(s.navDate) === D.asof && row[8] && Math.abs(s.nav - row[8]) / row[8] > 0.0005) { s.nav = row[8]; fixed++; }
      if (s.units == null || s.nav == null || s.value == null) continue;
      if (Math.abs(s.units * s.nav - s.value) > Math.max(1, 0.001 * s.value)) {
        const v2 = s.units * s.nav, u2 = s.value / s.nav;
        if (nearDigits(s.value, v2, 2)) { s.value = Math.round(v2 * 100) / 100; fixed++; }
        else if (nearDigits(s.units, u2, 3)) { s.units = Math.round(u2 * 1000) / 1000; fixed++; }
      }
    }
    const t = parsed.total; if (!t) return fixed;
    const sumV = d3.sum(parsed.schemes, (s) => s.value || 0);
    if (Math.abs(sumV - t.value) > 1 && nearDigits(t.value, sumV, 2)) { t.value = Math.round(sumV * 100) / 100; fixed++; }
    const sumC = d3.sum(parsed.schemes, (s) => s.cost || 0);
    if (Math.abs(sumC - t.cost) > 1) {
      const fits = parsed.schemes.filter((s) => { const need = t.cost - (sumC - (s.cost || 0)); return s.cost == null ? need > 0 : nearDigits(s.cost, need, 2); });
      if (fits.length === 1) { const s = fits[0]; s.cost = Math.round((t.cost - (sumC - (s.cost || 0))) * 100) / 100; fixed++; }
      else if (nearDigits(t.cost, sumC, 2)) { t.cost = Math.round(sumC * 100) / 100; fixed++; }
    }
    return fixed;
  }
  function parseSummary(lines, ocr) {
    const res = { kind: 'summary', investor: null, email: null, asOn: null, total: null, schemes: [], issues: [], unread: [], counts: { lines: lines.length, txns: 0 }, ocr };
    let cur = null, expectName = false, done = false, m;
    const isDate = (t) => /^\d{2}-[A-Za-z]{3}-\d{4}$/.test(t);
    for (const raw of lines) {
      const line = raw.replace(/\s+/g, ' ').trim();
      if (!line) continue;
      if (!res.asOn && (m = /As\s+on\s+(\d{2}-[A-Za-z]{3}-\d{4})/i.exec(line))) { res.asOn = pDate(m[1]); cur = null; continue; }
      if (!res.email && (m = /Email\s*Id\s*:\s*(\S+@\S+)/i.exec(line))) { res.email = m[1]; expectName = true; continue; }
      if (expectName) { expectName = false; const nm = raw.split(/\s{3,}/)[0].trim(); if (/^[A-Za-z][A-Za-z .']{2,60}$/.test(nm)) res.investor = nm.replace(/\s+/g, ' ').toUpperCase(); continue; }
      if (/Consolidated\s+Account\s+Summary|Page\s+\d+\s+of\s+\d+|^Email\s*Id/i.test(line)) { cur = null; continue; }   // a new page's header
      if (done) continue;                                                     // page 2: loads and fees
      if (/^Total\b/i.test(line)) {
        const ns = line.split(' ').map((t) => fixNum(t, ocr)).filter(isNum).map(num);
        if (ns.length >= 2) res.total = { cost: ns[0], value: ns[ns.length - 1] };
        cur = null; done = true; continue;
      }
      // a holding row: folio, ISIN, start of the name, cost, units, NAV date, NAV, value, registrar
      let toks = ocr ? ocrMerge(line.split(' ')) : line.split(' ');
      const isinLike = (t) => { const m = (ocr ? /IN[A-Z0-9]{8,11}/ : /IN[A-Z0-9]{10}/).exec(t.toUpperCase()); return !!m && (m[0].match(/\d/g) || []).length >= 3; };
      let ii = toks.findIndex(isinLike);
      if (ii >= 0) {
        const t = toks[ii].toUpperCase(), p = t.search(ocr ? /IN[A-Z0-9]{8,11}/ : /IN[A-Z0-9]{10}/);
        if (p > 0) { toks.splice(ii, 1, toks[ii].slice(0, p), toks[ii].slice(p)); ii++; }   // folio and ISIN read as one word
        let k = toks.length - 1, rta = null;
        if (/^[A-Za-z]{3,}$/.test(toks[k])) rta = toks[k--].toUpperCase();
        const take = () => { if (k <= ii) return null; const v = fixNum(toks[k], ocr); if (isNum(v)) { k--; return num(v); } return null; };
        const value = take(), nav = take();
        let navDate = null; if (k > ii && isDate(toks[k])) navDate = pDate(toks[k--]);
        const units = take(), cost = take();
        if (value == null || units == null || nav == null) { res.unread.push(raw); cur = null; continue; }
        if (cost == null && !ocr) { res.unread.push(raw); cur = null; continue; }
        const isinRaw = toks[ii].replace(/[^A-Za-z0-9]/g, '').toUpperCase();
        const isinAt = isinRaw.search(/IN[A-Z0-9]/);
        cur = { folio: toks.slice(0, ii).join(' '), isin: /^IN[A-Z0-9]{10}$/.test(isinRaw.slice(isinAt, isinAt + 12)) ? isinRaw.slice(isinAt, isinAt + 12) : null, isinRaw: isinRaw.slice(isinAt),
                name: toks.slice(ii + 1, k + 1).join(' '), cost, units, nav, navDate, value, rta };
        res.schemes.push(cur); continue;
      }
      // the rest of a wrapped fund name
      if (cur && line.length < 90 && !line.split(' ').some((t) => isNum(fixNum(t, ocr))) && !/^(Folio|Scheme|ISIN|\(INR\)|Market|Cost|NAV|Registrar|Unit)/i.test(line)) cur.name += ' ' + line;
    }
    for (const s of res.schemes) {
      s.name = s.name.replace(/^[A-Z0-9]{2,12}\s*-\s*/, '').replace(/\(\s*Non[-\s]*Demat\s*\)/i, '').replace(/\s+-\s*$/, '').replace(/\s+/g, ' ').trim();
      s.planStmt = /\bdirect\b/i.test(s.name) ? 'Direct' : /\bregular\b/i.test(s.name) ? 'Regular' : null;
    }
    return res;
  }
  // Holdings from a Summary, in the same shape the Detailed reader gives.
  function fromSummary(parsed) {
    const D = A.D(), find = isinFinder(D, parsed.ocr);
    if (parsed.ocr) parsed.repaired = repairSummary(parsed, find, D);
    const holdings = parsed.schemes.map((s) => {
      const row = find(s.isin) || (parsed.ocr ? find(s.isinRaw) || find(s.isinRaw && s.isinRaw.slice(0, 13)) : null);
      const navNow = row && row[8] != null ? row[8] : s.nav;
      return { s: { name: s.name, isin: row ? (row[24] === s.isin || row[25] === s.isin ? s.isin : row[24] || row[25]) : s.isin, folio: s.folio, amc: row ? D.dict.house[row[1]] : '', rta: s.rta },
               row, ref: peerRow(row, D), code: row ? row[0] : null, units: s.units, navNow, value: s.units * navNow, cost: s.cost || 0, valueCas: s.value, navCas: s.nav, navDate: s.navDate,
               planStmt: s.planStmt, lots: [], flows: [], xirr: null, tax: taxClass(row, D) };
    });
    const issues = [];
    for (const s of parsed.schemes) if (s.cost == null) issues.push({ kind: 'value_mismatch', text: `${s.name}: the cost could not be read` });
    for (const s of parsed.schemes) if (Math.abs(s.units * s.nav - s.value) > Math.max(1, 0.002 * s.value)) issues.push({ kind: 'value_mismatch', text: `${s.name}: units × NAV = ${(s.units * s.nav).toFixed(2)}, statement says ${s.value.toFixed(2)}` });
    const casValue = d3.sum(parsed.schemes, (s) => s.value), casCost = d3.sum(parsed.schemes, (s) => s.cost || 0);
    if (parsed.total) {
      if (Math.abs(parsed.total.value - casValue) > 1) issues.push({ kind: 'total_mismatch', text: `Fund values add up to ${casValue.toFixed(2)}, the Total line says ${parsed.total.value.toFixed(2)}` });
      if (Math.abs(parsed.total.cost - casCost) > 1) issues.push({ kind: 'total_mismatch', text: `Fund costs add up to ${casCost.toFixed(2)}, the Total line says ${parsed.total.cost.toFixed(2)}` });
    } else issues.push({ kind: 'no_total', text: 'The Total line could not be read, so the totals were not cross-checked.' });
    for (const h of holdings) if (!h.row) issues.push({ kind: 'unmatched', text: `${h.s.name} (${h.s.isin || 'no ISIN'})` });
    return { holdings, casValue, casCost, issues, asOn: parsed.asOn || d3.max(parsed.schemes, (s) => s.navDate) };
  }

  // ---------------------------------------------------------------- one portfolio object for both kinds of statement
  function build(parsed) {
    const D = A.D(), asof = new Date(D.asof + 'T00:00:00Z');
    let base;
    if (parsed.kind === 'summary') base = fromSummary(parsed);
    else { const P = analyse(parsed); base = { holdings: P.holdings, casValue: P.casValue, casCost: null, issues: P.issues, asOn: P.casDate, P }; }
    const live = base.holdings.filter((h) => h.units > 0.0005);
    const total = d3.sum(live, (h) => h.value), cost = d3.sum(live, (h) => h.cost);
    for (const h of base.holdings) {
      // show AMFI's tidy scheme name; keep the statement's own wording for the Excel file
      h.s.nameStmt = h.s.nameStmt || h.s.name;
      if (h.row) { const opt = D.dict.option[h.row[5]]; h.s.name = h.row[2] + (opt && /IDCW|Bonus/.test(opt) ? ` (${opt})` : ''); }
      if (!h.planStmt && h.s.nameStmt) h.planStmt = /\bdirect\b/i.test(h.s.nameStmt) ? 'Direct' : /\bregular\b/i.test(h.s.nameStmt) ? 'Regular' : null;
    }
    for (const h of live) {
      h.plan = h.planStmt || (h.row ? D.dict.plan[h.row[4]] : null);
      if (h.plan === 'Single plan (ETF / legacy)') h.plan = null;
      h.weight = h.value / total;
      // yearly cost of a Regular plan: its Direct twin's extra return, on today's value
      if (h.plan === 'Regular') {
        const dr = directOf(h.row, D), own = h.ref || h.row;
        let gap = h.row && h.row[23] > 0 ? h.row[23] : null;
        if (gap == null && dr && own) for (const k of [4, 3]) if (dr[11][k] != null && own[11][k] != null) { gap = k === 4 ? dr[11][k] - own[11][k] : dr[11][k] - own[11][k]; break; }
        h.gap = gap != null && gap > 0 ? Math.min(gap, 0.03) : null;
        h.commission = h.gap ? h.value * h.gap : null;
        h.direct = dr;
      }
      h.split = assetSplit(h, D);
    }
    return { kind: parsed.kind, parsed, D, asof, asOn: base.asOn, holdings: base.holdings, live, total, cost, gain: total - cost, casValue: base.casValue, issues: base.issues, detailed: base.P || null };
  }

  // ---------------------------------------------------------------- returns over 1M to 5Y, for each fund and for the mix
  const rOf = (h) => (h.ref || h.row ? (h.ref || h.row)[11] : null);
  const catOf = (h) => (h.ref || h.row ? (h.ref || h.row)[12] : null);
  // What today's holdings would have returned over each period: value now against the same units' value back then.
  function mixReturns(hs, get) {
    return PERIODS.map((_, k) => {
      let now = 0, then = 0, cov = 0, all = 0;
      for (const h of hs) {
        all += h.value; const r = get(h) ? get(h)[k] : null;
        if (r == null) continue;
        const g = k >= 4 ? Math.pow(1 + r, YEARS[k]) : 1 + r;
        now += h.value; then += h.value / g; cov += h.value;
      }
      if (!then || cov / all < 0.6) return { r: null, cover: all ? cov / all : 0 };
      const x = now / then;
      return { r: k >= 4 ? Math.pow(x, 1 / YEARS[k]) - 1 : x - 1, cover: cov / all };
    });
  }
  function periodTable(C) {
    const N = A.byCode().get(NIFTY);
    return { mix: mixReturns(C.live, rOf), cat: mixReturns(C.live, catOf), nifty: PERIODS.map((_, k) => (N ? N[11][k] : null)) };
  }

  // ---------------------------------------------------------------- health check (short lines; the funds concerned as detail)
  function checks(C) {
    const D = C.D, out = [], T = C.total || 1, live = C.live;
    const names = (hs) => hs.map((h) => h.s.name);
    const reg = live.filter((h) => h.plan === 'Regular');
    if (reg.length) {
      const yearly = d3.sum(reg, (h) => h.commission || 0);
      out.push({ id: 'regular', level: 'red', text: `${reg.length === live.length ? (reg.length === 1 ? 'Your fund is' : `All ${reg.length} funds are`) : (reg.length === 1 ? '1 fund is' : `${reg.length} funds are`)} in Regular plans${yearly ? `, costing about ${rsShort(yearly)} a year in commission` : ''}.`, items: names(reg), worth: yearly });
    }
    const byCat = d3.group(live.filter((h) => h.row), (h) => D.dict.cat[h.row[6]].replace(/\s*\(close-ended\)/, ''));
    for (const [c, hs] of byCat) {
      const n = new Set(hs.map((h) => h.code)).size;
      if (n >= 2 && !/Liquid|Overnight|Money Market/.test(c)) {
        const share = d3.sum(hs, (h) => h.value) / T;
        out.push({ id: 'overlap', level: n >= 3 ? 'red' : 'amber', text: `${n} ${c.replace(/ Fund$/, '').replace(/ - /g, ' ')} funds overlap (${Math.round(share * 100)}% of your money).`, items: [...new Set(names(hs))] });
      }
    }
    const lag = live.filter((h) => h.ref && (h.ref[16][4] === 4 || h.ref[16][5] === 4));
    if (lag.length) out.push({ id: 'laggard', level: 'red', text: `${lag.length === 1 ? '1 fund is' : lag.length + ' funds are'} in the bottom quarter of ${lag.length === 1 ? 'its' : 'their'} category over 3 or 5 years.`, items: names(lag) });
    const watch = live.filter((h) => h.ref && h.ref[16][3] === 4 && !lag.includes(h));
    if (watch.length) out.push({ id: 'watch', level: 'amber', text: `${watch.length === 1 ? '1 fund was' : watch.length + ' funds were'} in the bottom quarter of ${watch.length === 1 ? 'its' : 'their'} category over the last year.`, items: names(watch) });
    for (const h of live) if (live.length > 2 && h.weight > 0.2) out.push({ id: 'big', level: 'amber', text: `${h.s.name} is ${Math.round(h.weight * 100)}% of your money.` });
    const byHouse = d3.rollups(live, (v) => d3.sum(v, (h) => h.value), (h) => h.s.amc || 'Unknown').sort((a, b) => b[1] - a[1]);
    if (byHouse.length > 1 && byHouse[0][1] / T > 0.4) out.push({ id: 'house', level: 'amber', text: `${Math.round(byHouse[0][1] / T * 100)}% of your money is with one fund house (${byHouse[0][0]}).` });
    const eqV = d3.sum(live, (h) => h.value * h.split.equity);
    const risky = d3.sum(live.filter((h) => /Small cap|Sectoral/.test(capBucket(h.row, D))), (h) => h.value);
    if (eqV && risky / eqV > 0.3) out.push({ id: 'risky', level: 'amber', text: `${Math.round(risky / eqV * 100)}% of your equity is in small-cap or sectoral funds, which swing more than the market.` });
    const idcw = live.filter((h) => h.row && /IDCW/.test(D.dict.option[h.row[5]]));
    if (idcw.length) out.push({ id: 'idcw', level: 'amber', text: `${idcw.length === 1 ? '1 fund pays' : idcw.length + ' funds pay'} out dividends (IDCW). Growth options compound better.`, items: names(idcw) });
    const un = live.filter((h) => !h.row);
    if (un.length) out.push({ id: 'unmatched', level: 'info', text: `${un.length === 1 ? '1 fund is' : un.length + ' funds are'} not in today's AMFI list (merged or closed), so ${un.length === 1 ? 'it is' : 'they are'} valued at the statement's NAV.`, items: names(un) });
    if (!out.some((o) => o.level === 'red' || o.level === 'amber')) out.unshift({ id: 'ok', level: 'green', text: 'No red flags: no Regular plans, weak funds or overlapping funds.' });
    const rank = { red: 0, amber: 1, green: 2, info: 3 };
    return out.sort((a, b) => rank[a.level] - rank[b.level]);
  }

  // ---------------------------------------------------------------- page: first screen, cards, panels, fund drill-down
  const CARDS = [['actions', 'Actions'], ['growth', 'Growth'], ['risk', 'Risk'], ['outlook', 'Outlook'], ['holdings', 'Holdings']];
  const CLR = { navy: '#0B1F3A', amber: '#F5A623', grey: '#9AA5B1' };
  function tile(k, v, sub, cls) { const n = el('div', { class: 'n', text: v }); if (cls) n.classList.add(cls); return el('div', { class: 'tile' }, el('div', { class: 'k', text: k }), n, sub ? el('div', { class: 'sub', text: sub }) : null); }
  function flagList(items, max) {
    const ul = el('ul', { class: 'flags' });
    for (const f of items.slice(0, max || items.length)) {
      const li = el('li', { class: 'flag ' + f.level }, el('span', { class: 'fx', text: f.text }));
      if (!max && f.items && f.items.length && !(f.items.length === 1 && f.text.includes(f.items[0]))) li.append(el('span', { class: 'fi', text: f.items.join(' · ') }));
      ul.append(li);
    }
    return ul;
  }
  function barList(title, pairs, total) {
    const box = el('div', { class: 'alloc' }, el('h3', { text: title }));
    for (const [k, v] of pairs) {
      const share = total ? v / total : 0;
      box.append(el('div', { class: 'arow' }, el('span', { class: 'al', text: k, title: k }), el('span', { class: 'ab' }, el('i', { style: `width:${Math.max(1, share * 100).toFixed(1)}%` })), el('span', { class: 'av', text: `${(share * 100).toFixed(1)}%` })));
    }
    return box;
  }
  const retCell = (v, strong) => { const td = tone(el('td', { text: pct(v) }), v); if (strong) td.classList.add('nb'); return td; };

  function render(C) {
    const D = C.D;
    $('pc').hidden = false;
    const T = periodTable(C), H = checks(C);
    Object.assign(STATE, { T, H, fundOpen: STATE.fundOpen || new Set() });
    // heading
    const who = C.parsed.investor ? C.parsed.investor.split(' ')[0] : '';
    const serious = C.issues.filter((i) => /mismatch|unknown_txn|scheme_without_isin|no_total/.test(i.kind));
    const ok = !serious.length && !C.parsed.unread.length;
    $('pc-head').replaceChildren(...[document.createTextNode(`${who ? who.charAt(0) + who.slice(1).toLowerCase() + "'s portfolio" : 'Your portfolio'} · as on ${fDate(C.asOn)}`),
      ok ? el('span', { class: 'okmark', text: ' ✓ matches your statement', title: C.parsed.ocr ? `Read from pictures of the pages with text recognition, then checked against the statement${C.parsed.repaired ? `; ${C.parsed.repaired} misread figure(s) corrected` : ''}` : 'Every row and the totals match the statement' }) : null].filter(Boolean));
    const rc = $('pc-recon'); rc.replaceChildren();
    if (!ok) {
      const ul = el('ul', { class: 'issues' }); serious.slice(0, 8).forEach((i) => ul.append(el('li', { text: i.text })));
      if (C.parsed.unread.length) ul.append(el('li', { text: `${C.parsed.unread.length} line(s) looked like holdings or transactions but could not be read.` }));
      rc.append(el('div', { class: 'recon warn' }, el('b', { text: 'Some figures differ from the statement. ' }), el('span', { text: 'Please compare the totals below with your statement.' }), ul));
    }
    // tiles
    const tl = [tile('Value', rsShort(C.total), +C.asof > +C.asOn ? `at NAV of ${fDate(C.asof)}` : null), tile('Invested', rsShort(C.cost)),
      tile('Gain', rsShort(C.gain), null, C.gain >= 0 ? 'pos' : 'neg'), tile('Gain on cost', C.cost ? pct(C.gain / C.cost) : '–', null, C.gain >= 0 ? 'pos' : 'neg')];
    if (C.detailed && C.detailed.xirr != null) tl.push(tile('Your return (XIRR)', pct(C.detailed.xirr), 'a year', C.detailed.xirr >= 0 ? 'pos' : 'neg'));
    $('pc-tiles').replaceChildren(...tl);
    // verdict and the top three points: the same list as the Actions section, so the counts always agree
    const X = STATE.X || (STATE.X = deep(C)), R = X.risk, NR = X.nRisk, O = X.outlook;
    const acts = actions(C, X, STATE.profile || 'Moderate'), fix = acts.filter((a) => a.level === 'red' || a.level === 'amber');
    const worth = d3.sum(acts, (a) => a.worth || 0);
    $('pc-verdict').replaceChildren(fix.length ? el('div', { class: 'verdict warn', text: `${fix.length === 1 ? '1 thing' : fix.length + ' things'} worth fixing${worth ? `, worth about ${rsShort(worth)} a year` : ''}.` })
      : el('div', { class: 'verdict good', text: 'In good shape: no Regular plans, weak or overlapping funds.' }));
    const top = el('ul', { class: 'flags num' });
    fix.slice(0, 3).forEach((a) => top.append(el('li', { class: 'flag ' + a.level }, el('span', { class: 'no', text: String(acts.indexOf(a) + 1) }), el('button', { class: 'topbtn', type: 'button', title: 'See this in Actions', onclick: () => jump('pc-act-' + acts.indexOf(a)) },
      el('span', { class: 'tt', text: a.title }), a.impact ? el('span', { class: 'ti', text: a.impact }) : null))));
    if (fix.length > 3) top.append(el('li', { class: 'flag more' }, el('button', { class: 'topbtn', type: 'button', onclick: () => jump('pc-p-actions') }, el('span', { class: 'ti', text: `and ${fix.length - 3} more in Actions ↓` }))));
    $('pc-top').replaceChildren(fix.length ? top : '');
    const short = T.mix.filter((x) => x.r != null && x.cover < 0.995);
    $('pc-glance').replaceChildren(el('section', { class: 'card' }, el('h2', { text: 'Returns' }), fundTable(C, 'growth', T),
      el('p', { class: 'foot', text: `* a year. "Today's mix" is what your current holdings would have returned over each period.${short.length ? ' Funds younger than a period are left out of it.' : ''} Click a fund for its details.` })));
    // cards: a menu of the report below, each with its headline figure
    const g = X.mix && X.mix[X.mix.length - 1] != null ? X.mix[X.mix.length - 1] : null;
    const houses = new Set(C.live.map((h) => h.s.amc)).size;
    STATE.head = {
      actions: [`${fix.length} to consider`, `${STATE.profile || 'Moderate'} profile`],
      growth: g != null ? [`${rsShort(1e6 * g)} from ₹10 L`, `since ${monthYear(X.start)}${X.roll ? ` · beat Nifty 50 ${Math.round(X.roll.beatNifty * 100)}% of the time` : ''}`] : ['–', ''],
      risk: R && NR ? [riskLabel(R.vol, NR.vol), `worst fall ${pct(R.mdd)} · Nifty ${pct(NR.mdd)}`] : ['–', ''],
      outlook: O ? [`${rsShort(O[36].p10)} – ${rsShort(O[36].p90)}`, 'likely range in 3 years'] : ['–', ''],
      holdings: [`${C.live.length} fund${C.live.length > 1 ? 's' : ''}`, `${houses} fund house${houses > 1 ? 's' : ''}`],
    };
    STATE.bar = {
      actions: STATE.head.actions[0],
      growth: X.roll ? `beat Nifty 50 in ${Math.round(X.roll.beatNifty * 100)}% of 1-year periods` : '',
      risk: R && NR ? `${riskLabel(R.vol, NR.vol)} risk` : '',
      outlook: 'a range of outcomes, not a forecast',
      holdings: STATE.head.holdings.join(' · '),
    };
    $('pc-cards').replaceChildren(...CARDS.map(([id, label]) => el('button', { class: 'pcard', type: 'button', title: `Go to ${label} in the report`, onclick: () => jump('pc-p-' + id) },
      el('span', { class: 'k', text: label + ' ↓' }), el('span', { class: 'n', text: STATE.head[id][0] }), el('span', { class: 'm', text: STATE.head[id][1] }))));
    renderPanels(C);
  }
  function jump(id) { const n = $(id); if (!n) return; n.scrollIntoView({ behavior: 'smooth', block: 'start' }); if (n.classList.contains('act')) { n.classList.add('hl'); setTimeout(() => n.classList.remove('hl'), 1800); } }
  // The report: every section always shown, each behind a bar with its name and headline figure
  function panel(id, title, ...kids) {
    const h = STATE.bar && STATE.bar[id];
    return el('section', { class: 'rsec', id: 'pc-p-' + id }, el('div', { class: 'secbar' }, el('h2', { class: 'st', text: title }), h ? el('span', { class: 'sh', text: h }) : null),
      el('div', { class: 'card' }, ...kids));
  }
  function renderPanels(C) {
    const box = $('pc-panels');
    box.replaceChildren(el('div', { class: 'rephead', role: 'separator' }, el('span', { text: 'Full report' })));
    for (const [id] of CARDS) box.append(({ growth: growthDeep, risk: riskDeep, outlook: outlookDeep, actions: actionsDeep, holdings: holdingsPanel })[id](C, id));
    box.append(el('button', { class: 'btn light totop', type: 'button', text: 'Back to summary ↑', onclick: () => jump('pc') }));
  }

  // Holdings: the full list, then the allocation
  function holdingsPanel(C, id) {
    const D = C.D, roll = (f, hs = C.live) => d3.rollups(hs, (v) => d3.sum(v, (h) => h.value), f).sort((a, b) => b[1] - a[1]);
    const eqHs = C.live.filter((h) => !['Not equity', 'Unknown'].includes(capBucket(h.row, D)));
    return panel(id, 'Holdings', fundTable(C, 'holdings'), el('p', { class: 'foot', text: 'Extra cost = what the Regular plan costs you each year over the Direct plan of the same fund. The equity / debt / gold split is in Actions, next to your target.' }),
      el('h3', { class: 'sub3', text: 'Allocation' }), el('div', { class: 'allocs' },
      eqHs.length ? barList('Equity by market cap', roll((h) => capBucket(h.row, D), eqHs), d3.sum(eqHs, (h) => h.value)) : null,
      barList('Fund house', roll((h) => h.s.amc || 'Unknown'), C.total),
      barList('Category', roll((h) => (h.row ? D.dict.cat[h.row[6]] : 'Other')).slice(0, 10), C.total)));
  }

  // One table per section; clicking a fund opens its own panel under the row.
  function fundTable(C, view, T) {
    const D = C.D;
    const cols = view === 'growth'
      ? [['Fund', (h) => h.s.name], ...PERIODS.map((p, k) => [p + (k >= 4 ? '*' : ''), (h) => (rOf(h) ? rOf(h)[k] : null), 'ret']), ['3Y quartile', (h) => (h.ref ? h.ref[16][4] : null), 'q']]
      : [['Fund', (h) => h.s.name], ['Value', (h) => h.value, 'rs'], ['Weight', (h) => h.weight, 'w'], ['Invested', (h) => h.cost, 'rs'], ['Gain', (h) => h.value - h.cost, 'rsg'], ['Gain %', (h) => (h.cost ? (h.value - h.cost) / h.cost : null), 'ret'],
         ['Extra cost a year', (h) => (h.plan === 'Regular' && h.commission ? h.commission : null), 'cost'], ['Category', (h) => (h.row ? D.dict.cat[h.row[6]].replace(/\s*\(close-ended\)/, '') : '–'), 'txt']];
    const drill = view === 'growth';
    const key = 'sort_' + view, sort = STATE[key] || { i: view === 'growth' ? 0 : 1, dir: view === 'growth' ? 1 : -1 };
    const data = C.live.slice().sort((a, b) => { const va = cols[sort.i][1](a), vb = cols[sort.i][1](b); if (va == null) return 1; if (vb == null) return -1; return (va > vb ? 1 : va < vb ? -1 : 0) * sort.dir; });
    const wrap = el('div', { class: 'scroll' }), table = el('table', { class: 'ptable sortable' }), hr = el('tr');
    cols.forEach(([hd, , kind], i) => hr.append(el('th', { class: kind === 'txt' ? 'txt' : '', text: hd + (sort.i === i ? (sort.dir > 0 ? ' ▲' : ' ▼') : ''), title: 'Sort', onclick: () => { STATE[key] = { i, dir: sort.i === i ? -sort.dir : (i === 0 ? 1 : -1) }; render(C); } })));
    table.append(el('thead', null, hr));
    if (T) {   // the whole mix on top, kept there whatever the sort; then the funds, under the same columns
      const mix = el('tbody', { class: 'mixgrp' });
      [["Today's mix", T.mix.map((x) => x.r), true], ['Same mix of category averages', T.cat.map((x) => x.r)], ['Nifty 50 index fund', T.nifty]].forEach(([lab, vs, b]) =>
        mix.append(el('tr', null, el('td', { class: b ? 'f' : '', text: lab }), ...vs.map((v) => retCell(v, b)), el('td'))));
      table.append(mix);
    }
    const tb = el('tbody');
    if (T) tb.append(el('tr', { class: 'grp' }, el('td', { colspan: String(cols.length) }, el('span', { text: 'Each fund' }))));
    for (const h of data) {
      const fk = view + ':' + (h.code || h.s.name), open = STATE.fundOpen.has(fk);
      const name = el('td', { class: 'fn' }, drill ? el('button', { class: 'fbtn', type: 'button', 'aria-expanded': String(open), text: (open ? '▾ ' : '▸ ') + h.s.name, onclick: () => { if (open) STATE.fundOpen.delete(fk); else STATE.fundOpen.add(fk); render(C); } }) : el('span', { class: 'fname', text: h.s.name }));
      if (drill && h.plan === 'Regular') name.append(el('span', { class: 'tag red', text: 'Regular' }));
      const tr = el('tr', open && drill ? { class: 'open' } : null, name);
      cols.slice(1).forEach(([, f, kind]) => {
        const v = f(h);
        if (kind === 'q') { const td = el('td'); if (v) td.append(el('span', { class: 'q q' + v, text: 'Q' + v })); else td.textContent = '–'; tr.append(td); }
        else if (kind === 'txt') tr.append(el('td', { class: 'txt', text: v }));
        else if (kind === 'cost') tr.append(el('td', { class: v ? 'neg' : '', text: v ? rs(Math.round(v)) : '–' }));
        else if (kind === 'rs') tr.append(el('td', { text: rs(v) }));
        else if (kind === 'rsg') tr.append(tone(el('td', { text: rs(v) }), v));
        else if (kind === 'w') tr.append(el('td', { text: (v * 100).toFixed(1) + '%' }));
        else tr.append(retCell(v));
      });
      tb.append(tr);
      if (open && drill) tb.append(el('tr', { class: 'fpanel' }, el('td', { colspan: String(cols.length) }, fundPanel(C, h))));
    }
    table.append(tb); wrap.append(table);
    return wrap;
  }

  // A single fund: its returns against category and Nifty, key facts and the checks that concern it.
  function fundPanel(C, h) {
    const D = C.D, own = h.ref || h.row, N = A.byCode().get(NIFTY);
    const box = el('div', { class: 'fbox' });
    if (!own) { box.append(el('p', { class: 'foot', text: "This fund is not in today's AMFI list, so there is no price history to analyse." })); return box; }
    const t = el('table', { class: 'ptable mini' }, el('thead', null, el('tr', null, el('th', { text: '' }), ...PERIODS.map((p) => el('th', { text: p }))))), tb = el('tbody');
    tb.append(el('tr', null, el('td', { class: 'f', text: 'This fund' }), ...own[11].map((v) => retCell(v, true))));
    tb.append(el('tr', null, el('td', { text: 'Category average' }), ...own[12].map((v) => retCell(v))));
    tb.append(el('tr', null, el('td', { text: 'Nifty 50 index fund' }), ...(N ? N[11] : PERIODS.map(() => null)).map((v) => retCell(v))));
    t.append(tb);
    const facts = el('div', { class: 'facts' },
      ...[['Category', D.dict.cat[own[6]]], ['Plan', [h.plan || D.dict.plan[(h.row || own)[4]], D.dict.option[(h.row || own)[5]]].filter(Boolean).join(' · ')],
        ['3Y rank', own[14][4] ? `${own[14][4]} of ${own[15][4]}` : '–'], ['Volatility', pct(own[19], false)], ['Worst fall', pct(own[20])], ['Sharpe', own[21] != null ? own[21].toFixed(2) : '–'],
        ['Beta vs Nifty 50', (() => { const f = STATE.X && STATE.X.funds.find((x) => x.h === h); return f && f.risk ? f.risk.beta.toFixed(2) : '–'; })()],
        ['Likely in 3 years', (() => { const f = STATE.X && STATE.X.funds.find((x) => x.h === h); return f && f.outlook ? `${rsShort(f.outlook[36].p10)} – ${rsShort(f.outlook[36].p90)}` : '–'; })()],
        ['NAV', `₹${h.navNow.toLocaleString('en-IN', { maximumFractionDigits: 4 })}`], ['Units', h.units.toLocaleString('en-IN', { maximumFractionDigits: 3 })], ['Folio', h.s.folio || '–']]
        .map(([k, v]) => el('div', null, el('span', { class: 'k', text: k }), el('span', { class: 'v', text: v }))));
    const mine = STATE.H.filter((f) => f.items && f.items.includes(h.s.name) || f.text.includes(h.s.name)).filter((f) => f.level !== 'green' && f.id !== 'regular');
    if (h.plan === 'Regular' && h.commission) mine.unshift({ level: 'red', text: `Regular plan: about ${rsShort(h.commission)} a year more than the Direct plan of the same fund.` });
    box.append(el('div', { class: 'scroll' }, t), facts, mine.length ? flagList(mine.map((f) => ({ level: f.level, text: f.text })), 0) : el('p', { class: 'foot', text: 'No flags for this fund.' }),
      h.row ? el('button', { class: 'btn light', type: 'button', text: 'Open in Fund Analyzer', onclick: () => A.openFund(h.code) }) : null);
    return box;
  }


  // ================================================================ Growth, Risk, Outlook, Actions
  // Month-end prices (the data's monthly grid) for each fund; Growth options stand in for IDCW holdings.
  const DAYS_GRID = () => A.D().months.map((m) => new Date(m + 'T00:00:00Z'));
  function pathOf(h) {
    const D = A.D(), own = h.ref || h.row;
    if (!own) return null;
    return A.path(D.series[own[0]]) || (h.row ? A.path(D.series[h.row[0]]) : null);
  }
  const niftyPath = () => A.path(A.D().series[NIFTY]);
  // Value of today's holdings back through time, chain-linked month by month over the funds that existed then.
  function mixIndex(hs, getPath) {
    const n = A.D().months.length, idx = new Array(n).fill(null);
    const P = hs.map((h) => ({ h, p: getPath(h) })).filter((x) => x.p);
    const total = d3.sum(hs, (h) => h.value);
    let started = false;
    for (let t = 0; t < n; t++) {
      if (!started) {
        const cov = d3.sum(P.filter((x) => x.p[t] != null), (x) => x.h.value);
        if (cov / total >= 0.6) { started = true; idx[t] = 1; }
        continue;
      }
      let num = 0, den = 0;
      for (const x of P) {
        const a = x.p[t - 1], b = x.p[t];
        if (a == null || b == null) continue;
        const w = x.h.value * a / x.p[n - 1];     // the holding's value at t-1, in today's units
        num += w * (b / a - 1); den += w;
      }
      idx[t] = den ? idx[t - 1] * (1 + num / den) : idx[t - 1];
    }
    return idx;
  }
  const rets = (idx) => { const r = []; for (let t = 1; t < idx.length; t++) r.push(idx[t - 1] != null && idx[t] != null ? idx[t] / idx[t - 1] - 1 : null); return r; };
  const sd = (a) => { const m = d3.mean(a); return Math.sqrt(d3.sum(a, (x) => (x - m) ** 2) / Math.max(1, a.length - 1)); };
  function riskFree() {
    const D = A.D();
    const v = D.rows.filter((r) => /^Overnight/.test(D.dict.cat[r[6]]) && D.dict.plan[r[4]] === 'Direct' && r[9] === 1 && r[11][4] != null).map((r) => r[11][4]);
    return v.length ? d3.median(v) : 0.065;
  }
  // Risk figures from a monthly value path, against Nifty 50 over the same months.
  function riskOf(idx, nIdx) {
    const months = DAYS_GRID();
    const r = rets(idx), nr = rets(nIdx);
    const pairs = r.map((x, i) => [x, nr[i]]).filter(([a, b]) => a != null && b != null);
    if (pairs.length < 12) return null;
    const a = pairs.map((p) => p[0]), b = pairs.map((p) => p[1]);
    const ma = d3.mean(a), mb = d3.mean(b);
    const beta = d3.sum(pairs, ([x, y]) => (x - ma) * (y - mb)) / d3.sum(b, (y) => (y - mb) ** 2);
    const down = pairs.filter(([, y]) => y < 0), up = pairs.filter(([, y]) => y > 0);
    const first = idx.findIndex((v) => v != null), last = idx.length - 1;
    const yrs = (months[last] - months[first]) / (365.25 * DAY);
    const cagr = Math.pow(idx[last] / idx[first], 1 / yrs) - 1;
    let peak = -Infinity, mdd = 0; const dd = idx.map((v) => { if (v == null) return null; peak = Math.max(peak, v); const d = v / peak - 1; mdd = Math.min(mdd, d); return d; });
    const vol = sd(a) * Math.sqrt(12), rf = riskFree();
    const dsd = Math.sqrt(d3.mean(a, (x) => Math.min(0, x - rf / 12) ** 2)) * Math.sqrt(12);
    let worst6 = Infinity; for (let t = first + 6; t <= last; t++) if (idx[t - 6] != null) worst6 = Math.min(worst6, idx[t] / idx[t - 6] - 1);
    return { vol, beta, cagr, mdd, dd, years: yrs, sharpe: vol ? (cagr - rf) / vol : null, sortino: dsd ? (cagr - rf) / dsd : null,
      downCap: down.length ? d3.mean(down, (p) => p[0]) / d3.mean(down, (p) => p[1]) : null, upCap: up.length ? d3.mean(up, (p) => p[0]) / d3.mean(up, (p) => p[1]) : null,
      worstMonth: d3.min(a), worst6: isFinite(worst6) ? worst6 : null, n: a.length };
  }
  function riskLabel(vol, niftyVol) {
    const x = vol / niftyVol;
    return x < 0.35 ? 'Low' : x < 0.75 ? 'Moderate' : x < 1.15 ? 'Market-level' : 'Above market';
  }
  // Range of outcomes: replay the last few years' monthly returns in random 3-month blocks, 2,000 times (fixed seed, so it repeats).
  function outlookOf(monthly, value) {
    const r = monthly.filter((x) => x != null);
    if (r.length < 24) return null;
    let seed = 20261216; const rnd = () => { seed |= 0; seed = seed + 0x6D2B79F5 | 0; let t = Math.imul(seed ^ seed >>> 15, 1 | seed); t = t + Math.imul(t ^ t >>> 7, 61 | t) ^ t; return ((t ^ t >>> 14) >>> 0) / 4294967296; };
    const H = [12, 36, 60], N = 2000, out = {}, sims = H.map(() => []);
    for (let s = 0; s < N; s++) {
      let g = 1, m = 0, k = 0;
      while (m < 60) {
        const st = Math.floor(rnd() * (r.length - 2));
        for (let j = 0; j < 3 && m < 60; j++, m++) { g *= 1 + r[st + j]; if (m + 1 === H[k]) { sims[k].push(g); k++; } }
      }
    }
    H.forEach((h, k) => { const v = sims[k].sort((a, b) => a - b); const q = (p) => v[Math.floor(p * (v.length - 1))];
      out[h] = { p10: value * q(0.1), p50: value * q(0.5), p90: value * q(0.9), loss: v.filter((x) => x < 1).length / v.length }; });
    return out;
  }
  // Everything the deeper sections show, worked out once per statement (and again when the NAV data updates).
  function deep(C) {
    const D = C.D, months = DAYS_GRID(), N = niftyPath();
    const matched = C.live.filter((h) => pathOf(h));
    const mix = mixIndex(matched, pathOf);
    const cat = mixIndex(matched, (h) => { const g = (h.ref || h.row)[7]; return D.catpath && D.catpath[g] ? A.path(D.catpath[g]) : null; });
    const nIdx = N ? N.map((v, i) => (mix[i] != null && v != null ? v : null)) : null;
    const nifty = nIdx ? (() => { const f = nIdx.findIndex((v) => v != null); return nIdx.map((v) => (v == null ? null : v / nIdx[f])); })() : null;
    const catN = (() => { const f = cat.findIndex((v) => v != null), m0 = mix.findIndex((v) => v != null); if (f < 0) return null; const base = cat[Math.max(f, m0)]; return cat.map((v, i) => (v == null || i < m0 ? null : v / base)); })();
    const risk = nifty ? riskOf(mix, nifty) : null, nRisk = nifty ? riskOf(nifty, nifty) : null;
    // calendar years from the month-end grid
    const cy = D.cy.map((lab) => {
      const y = +lab.slice(0, 4), endI = d3.max(months.map((m, i) => (m.getUTCFullYear() <= y ? i : -1))), startI = d3.max(months.map((m, i) => (m.getUTCFullYear() < y ? i : -1)));
      const f = (idx) => (idx && startI >= 0 && idx[startI] != null && idx[endI] != null ? idx[endI] / idx[startI] - 1 : null);
      return { lab, mix: f(mix), cat: f(catN), nifty: f(nifty) };
    });
    // rolling 12-month windows where the mix beat Nifty 50 and the category mix
    let w = 0, bN = 0, bC = 0;
    for (let t = 12; t < months.length; t++) {
      if (mix[t - 12] == null || !nifty || nifty[t - 12] == null) continue;
      const m1 = mix[t] / mix[t - 12]; w++; if (m1 >= nifty[t] / nifty[t - 12]) bN++; if (catN && catN[t - 12] != null && m1 >= catN[t] / catN[t - 12]) bC++;
    }
    const value = C.total, out = outlookOf(rets(mix), value), nOut = nifty ? outlookOf(rets(nifty), value) : null;
    const funds = C.live.map((h) => {
      const p = pathOf(h); if (!p || !nifty) return { h };
      const f = p.findIndex((v) => v != null), idx = p.map((v) => (v == null ? null : v / p[f]));
      const nn = N.map((v, i) => (idx[i] != null ? v : null));
      const rk = riskOf(idx, nn);
      return { h, risk: rk, outlook: outlookOf(rets(idx), h.value) };
    });
    return { months, mix, cat: catN, nifty, risk, nRisk, cy, roll: w ? { n: w, beatNifty: bN / w, beatCat: catN ? bC / w : null } : null, outlook: out, nOutlook: nOut, funds,
             start: months[mix.findIndex((v) => v != null)] };
  }

  // ---------------------------------------------------------------- actions and the risk-profile mix
  const PROFILES = { Conservative: { equity: 0.35, debt: 0.55, gold: 0.10 }, Moderate: { equity: 0.60, debt: 0.30, gold: 0.10 }, Aggressive: { equity: 0.80, debt: 0.12, gold: 0.08 } };
  const RISKY_CAP = { Conservative: 0.15, Moderate: 0.30, Aggressive: 0.45 };
  function currentSplit(C) {
    const s = { equity: 0, debt: 0, gold: 0 };
    for (const h of C.live) for (const k of Object.keys(s)) s[k] += h.value * h.split[k];
    for (const k of Object.keys(s)) s[k] /= C.total || 1;
    return s;
  }
  function categoryLeaders(row, D) {
    const cat = row[6];
    return D.rows.filter((r) => r[6] === cat && D.dict.plan[r[4]] === 'Direct' && r[9] === 1 && r[16][4] === 1 && r[11][4] != null).sort((a, b) => b[11][4] - a[11][4]).slice(0, 3);
  }
  function actions(C, X, profile) {
    const D = C.D, out = [], T = C.total;
    const reg = C.live.filter((h) => h.plan === 'Regular' && h.commission);
    if (reg.length) {
      const yr = d3.sum(reg, (h) => h.commission), R = 0.10;
      const ten = d3.sum(reg, (h) => h.value * (Math.pow(1 + R + h.gap, 10) - Math.pow(1 + R, 10)));
      out.push({ level: 'red', title: 'Move Regular plans to the Direct plan of the same fund', impact: `about ${rsShort(yr)} a year · ${rsShort(ten)} over 10 years`, rank: yr * 10, worth: yr,
        text: 'Same fund, same manager, lower cost: the Direct plan skips the distributor commission. Switching counts as selling, so check exit loads and capital-gains tax first, and spread switches across financial years to use the ₹1.25 lakh yearly tax-free limit on long-term equity gains.',
        items: reg.sort((a, b) => b.commission - a.commission).map((h) => `${h.s.name}: ${rsShort(h.commission)} a year`) });
    }
    const byCat = d3.group(C.live.filter((h) => h.row), (h) => D.dict.cat[h.row[6]].replace(/\s*\(close-ended\)/, ''));
    for (const [c, hs] of byCat) {
      const uniq = [...new Map(hs.map((h) => [h.code, h])).values()];
      if (uniq.length < 2 || /Liquid|Overnight|Money Market/.test(c)) continue;
      const best = uniq.slice().sort((a, b) => ((a.ref && a.ref[16][4]) || 5) - ((b.ref && b.ref[16][4]) || 5) || ((b.ref && b.ref[11][5]) || 0) - ((a.ref && a.ref[11][5]) || 0))[0];
      const keep = uniq.length >= 4 ? 2 : 1;
      out.push({ level: uniq.length >= 3 ? 'red' : 'amber', title: `Merge your ${uniq.length} ${c.replace(/ Fund$/, '').replace(/ - /g, ' ')} funds into ${keep}`, impact: `${Math.round(d3.sum(uniq, (h) => h.value) / T * 100)}% of your money`, rank: d3.sum(uniq, (h) => h.value) / T * 5000,
        text: `Funds in one category hold many of the same stocks, so more of them adds paperwork, not diversification. Of yours, ${best.s.name} has the best category rank.${/ELSS/.test(c) ? ' ELSS units can only be sold 3 years after each purchase, so merge as units unlock, and send new tax-saving money to one fund.' : ''}`,
        items: uniq.map((h) => `${h.s.name}: ${h.ref && h.ref[16][4] ? 'Q' + h.ref[16][4] + ' over 3 years' : 'no rank'}`) });
    }
    const lag = C.live.filter((h) => h.ref && (h.ref[16][4] === 4 || h.ref[16][5] === 4)).sort((a, b) => b.value - a.value);
    if (lag.length) {
      const seen = new Set(), leads = [];
      for (const h of lag) { const c = h.ref[6]; if (seen.has(c)) continue; seen.add(c); const l = categoryLeaders(h.ref, D); if (l.length) leads.push(`${D.dict.cat[c].replace(/\s*\(close-ended\)/, '')}: ${l.map((r) => `${r[2]} (${pct(r[11][4])} a year)`).join(', ')}`); }
      out.push({ level: 'red', title: `Review ${lag.length === 1 ? lag[0].s.name : `${lag.length} funds that trail their category`}`, impact: `${Math.round(d3.sum(lag, (h) => h.value) / T * 100)}% of your money`, rank: d3.sum(lag, (h) => h.value) / T * 4000,
        text: `${lag.length === 1 ? 'It has' : 'They have'} been in the bottom quarter of ${lag.length === 1 ? 'its' : 'their'} category over 3 or 5 years.${leads.length ? ' For comparison, the top funds over 3 years: ' + leads.join('; ') + '. Shown as information, not recommendations; past returns do not repeat reliably.' : ''}`,
        items: lag.length > 1 ? lag.map((h) => `${h.s.name}: bottom quarter over ${h.ref[16][5] === 4 ? '5' : '3'} years`) : null });
    }
    const big = C.live.filter((h) => C.live.length > 2 && h.weight > 0.2);
    if (big.length) out.push({ level: 'amber', title: 'Cap any one fund at about 20%', impact: big.map((h) => `${h.s.name} ${Math.round(h.weight * 100)}%`).join(', '), rank: 600,
      text: 'A single fund carries its manager\'s and fund house\'s risks. Direct new money elsewhere until it is closer to a fifth of the portfolio.' });
    const byHouse = d3.rollups(C.live, (v) => d3.sum(v, (h) => h.value), (h) => h.s.amc || 'Unknown').sort((a, b) => b[1] - a[1]);
    if (byHouse.length > 1 && byHouse[0][1] / T > 0.4) out.push({ level: 'amber', title: 'Spread money across fund houses', impact: `${Math.round(byHouse[0][1] / T * 100)}% with ${byHouse[0][0]}`, rank: 550,
      text: 'One fund house running a large share of your money concentrates its process and operational risk. Send new money to funds from other houses.' });
    const now = currentSplit(C), tgt = PROFILES[profile];
    const moves = Object.keys(tgt).map((k) => [k, (tgt[k] - now[k]) * T]).filter(([, v]) => Math.abs(v) > Math.max(10000, 0.05 * T));
    if (moves.length) {
      const from = moves.filter(([, v]) => v < 0).map(([k, v]) => `${rsShort(-v)} out of ${k}`), to = moves.filter(([, v]) => v > 0).map(([k, v]) => `${rsShort(v)} into ${k}`);
      out.push({ level: 'amber', title: `Rebalance towards ${profile === 'Aggressive' ? 'an' : 'a'} ${profile.toLowerCase()} mix`, impact: [...from, ...to].join(' · '), rank: 800,
        text: `Your mix is ${Math.round(now.equity * 100)}% equity, ${Math.round(now.debt * 100)}% debt and ${Math.round(now.gold * 100)}% gold; a ${profile.toLowerCase()} mix is about ${Math.round(tgt.equity * 100)} / ${Math.round(tgt.debt * 100)} / ${Math.round(tgt.gold * 100)}. The cheapest way there is to point new SIPs at what is short, rather than selling.` });
    }
    const eqV = d3.sum(C.live, (h) => h.value * h.split.equity);
    const risky = d3.sum(C.live.filter((h) => /Small cap|Sectoral/.test(capBucket(h.row, D))), (h) => h.value);
    if (eqV && risky / eqV > RISKY_CAP[profile]) out.push({ level: 'amber', title: 'Trim small-cap and sectoral funds', impact: `${Math.round(risky / eqV * 100)}% of equity`, rank: 500,
      text: `For a ${profile.toLowerCase()} profile, keep them under about ${Math.round(RISKY_CAP[profile] * 100)}% of equity; they can fall much further than the market.` });
    const idcw = C.live.filter((h) => h.row && /IDCW/.test(D.dict.option[h.row[5]]));
    if (idcw.length) out.push({ level: 'amber', title: 'Switch IDCW (dividend) options to Growth', impact: `${idcw.length} fund${idcw.length > 1 ? 's' : ''}`, rank: 300,
      text: 'Payouts are taxed at your slab rate every year and stop compounding. The Growth option of the same fund is taxed only when you sell.', items: idcw.map((h) => h.s.name) });
    if (C.detailed) {
      const tv = taxView(C.detailed);
      if (tv.exemptLeft > 0 && tv.eqLT > 0) out.push({ level: 'green', title: 'Book tax-free long-term gains this year', impact: `up to ${rsShort(Math.min(tv.exemptLeft, tv.eqLT))}`, rank: 200,
        text: 'Selling and buying back units resets their cost upward using the ₹1.25 lakh yearly exemption on long-term equity gains; it lowers tax when you finally sell. Watch exit loads.' });
    } else out.push({ level: 'info', title: 'Before acting, check tax and lock-in', impact: '', rank: 1,
      text: 'A Summary has no purchase dates, so this page cannot tell which units are long-term or still in ELSS lock-in. A Detailed statement adds that.' });
    return out.sort((a, b) => b.rank - a.rank);
  }

  // ---------------------------------------------------------------- the deeper panels
  const lakhs = (v) => rsShort(v);
  function miniTable(head, rows, cls) {
    const t = el('table', { class: 'ptable ' + (cls || '') }, el('thead', null, el('tr', null, ...head.map((h) => el('th', { text: h })))));
    const tb = el('tbody'); rows.forEach((r) => tb.append(el('tr', null, ...r.map((c, i) => (c instanceof Node ? c : el('td', { class: i === 0 ? 'f' : '', text: c == null ? '–' : c })))))); t.append(tb);
    return el('div', { class: 'scroll' }, t);
  }
  function growthDeep(C, id) {
    const X = STATE.X; const box = el('div', { class: 'chart', id: 'pc-g-chart' });
    const kids = [el('p', { class: 'foot sub', text: `₹10 lakh put into today's mix of funds on ${fDate(X.start)}, next to the same amount in the same mix of category averages and in a Nifty 50 index fund.` }),
      el('div', { class: 'legend' }, el('span', null, el('i', { class: 'sw', style: 'background:#0B1F3A' }), "Today's mix"), el('span', null, el('i', { class: 'sw', style: 'background:#9AA5B1' }), 'Category averages'), el('span', null, el('i', { class: 'sw', style: 'background:#F5A623' }), 'Nifty 50')), box];
    const last = X.mix.length - 1;
    const end = (s) => (s && s[last] != null ? 1e6 * s[last] : null);
    kids.push(el('div', { class: 'tiles' }, tile("Today's mix", rsShort(end(X.mix))), tile('Category averages', rsShort(end(X.cat))), tile('Nifty 50', rsShort(end(X.nifty)))));
    kids.push(el('h3', { class: 'sub3', text: 'Calendar-year returns' }), miniTable(['', ...X.cy.map((c) => c.lab)], [
      [el('td', { class: 'f', text: "Today's mix" }), ...X.cy.map((c) => retCell(c.mix, true))], [el('td', { text: 'Category averages' }), ...X.cy.map((c) => retCell(c.cat))], [el('td', { text: 'Nifty 50' }), ...X.cy.map((c) => retCell(c.nifty))]]));
    if (C.detailed) {
      const B = benchmark(C.detailed, C.detailed.holdings, true);
      if (C.detailed.xirr != null && B && B.benchXirr != null) kids.push(el('p', { class: 'foot', text: `The same amounts on the same dates in a Nifty 50 index fund would have earned ${pct(B.benchXirr)} a year${B.cut ? ' (since ' + monthYear(B.start) + ')' : ''}, against your own return (XIRR) shown at the top.` }));
    }
    const gapCell = (a, b) => { const v = a != null && b != null ? a - b : null; return tone(el('td', { text: v == null ? '–' : `${v > 0 ? '+' : v < 0 ? '-' : ''}${Math.abs(v * 100).toFixed(1)} pts` }), v); };
    kids.push(el('h3', { class: 'sub3', text: 'Each fund against its category' }), miniTable(['Fund', '3Y vs category*', '5Y vs category*', 'Beat category', ...X.cy.map((c) => c.lab)], C.live.slice().sort((a, b) => b.value - a.value).map((h) => {
      const o = h.ref || h.row; if (!o) return [h.s.name];
      return [h.s.name, gapCell(o[11][4], o[12][4]), gapCell(o[11][5], o[12][5]), el('td', { text: o[22] != null ? Math.round(o[22] * 100) + '%' : '–', title: 'Share of rolling 1-year periods above the category median' }), ...X.cy.map((c, i) => retCell(o[17][i]))];
    })), el('p', { class: 'foot', text: '* yearly return above (+) or below (-) the category average, in percentage points. Beat category = share of rolling 1-year periods in which the fund beat its category average. The years are each fund\'s own calendar-year returns.' }));
    const p = panel(id, 'Growth', ...kids);
    requestAnimationFrame(() => { const b = $('pc-g-chart'); if (b) A.lines(b, [{ n: "Today's mix", v: X.mix.map((v) => (v == null ? null : 1e6 * v)), c: CLR.navy, w: 2.5 }, X.cat ? { n: 'Category averages', v: X.cat.map((v) => (v == null ? null : 1e6 * v)), c: CLR.grey, w: 1.8 } : null, { n: 'Nifty 50', v: X.nifty.map((v) => (v == null ? null : 1e6 * v)), c: CLR.amber, w: 2 }].filter(Boolean), 280, { left: 64, fy: (v) => rsShort(v), ft: (v) => rs(v) }); });
    return p;
  }
  function riskDeep(C, id) {
    const X = STATE.X, R = X.risk, NR = X.nRisk;
    if (!R) return panel(id, 'Risk', el('p', { class: 'foot', text: 'Not enough price history to measure risk.' }));
    const box = el('div', { class: 'chart', id: 'pc-r-chart' });
    const kids = [el('div', { class: 'tiles' }, tile('Ups and downs (volatility)', pct(R.vol, false), `Nifty 50: ${pct(NR.vol, false)}`), tile('Worst fall from a peak', pct(R.mdd), `Nifty 50: ${pct(NR.mdd)}`),
      tile('Moves with Nifty (beta)', R.beta.toFixed(2), '1.00 = same as the market'), tile('Share of Nifty\'s falls taken', R.downCap != null ? Math.round(R.downCap * 100) + '%' : '–', `of its rises: ${R.upCap != null ? Math.round(R.upCap * 100) + '%' : '–'}`),
      tile('Return per unit of risk (Sharpe)', R.sharpe != null ? R.sharpe.toFixed(2) : '–', `Nifty 50: ${NR.sharpe != null ? NR.sharpe.toFixed(2) : '–'}`), tile('Worst month · worst 6 months', `${pct(R.worstMonth)} · ${pct(R.worst6)}`)),
      el('h3', { class: 'sub3', text: 'If Nifty 50 fell' }), miniTable(['Nifty 50 falls', 'Your portfolio, roughly', 'In rupees'], [-0.1, -0.2, -0.3].map((f) => [pct(f), pct(f * R.beta), rs(C.total * f * R.beta)])),
      el('p', { class: 'foot', text: 'Based on how today\'s mix moved with Nifty 50 over the last ' + Math.round(R.years) + ' years (beta). Real falls can be larger.' }),
      el('h3', { class: 'sub3', text: 'Fall from the previous peak' }), el('div', { class: 'legend' }, el('span', null, el('i', { class: 'sw', style: 'background:#0B1F3A' }), "Today's mix"), el('span', null, el('i', { class: 'sw', style: 'background:#F5A623' }), 'Nifty 50')), box,
      el('h3', { class: 'sub3', text: 'Each fund' }), miniTable(['Fund', 'Volatility', 'Worst fall', 'Beta', 'Share of Nifty\'s falls', 'Sharpe'], X.funds.slice().sort((a, b) => b.h.value - a.h.value).map((f) => {
        const o = f.h.ref || f.h.row;
        return [f.h.s.name, o && o[19] != null ? pct(o[19], false) : '–', o && o[20] != null ? pct(o[20]) : '–', f.risk ? f.risk.beta.toFixed(2) : '–', f.risk && f.risk.downCap != null ? Math.round(f.risk.downCap * 100) + '%' : '–', o && o[21] != null ? o[21].toFixed(2) : '–'];
      }))];
    const nDD = (() => { let pk = -Infinity; return X.nifty.map((v) => { if (v == null) return null; pk = Math.max(pk, v); return v / pk - 1; }); })();
    requestAnimationFrame(() => { const b = $('pc-r-chart'); if (b) A.lines(b, [{ n: "Today's mix", v: R.dd, c: CLR.navy, w: 2.2 }, { n: 'Nifty 50', v: nDD, c: CLR.amber, w: 1.8 }], 220, { left: 52, zeroTop: true, fy: (v) => pct(v), ft: (v) => pct(v) }); });
    return panel(id, 'Risk', ...kids);
  }
  function outlookDeep(C, id) {
    const X = STATE.X, O = X.outlook, NO = X.nOutlook;
    if (!O) return panel(id, 'Outlook', el('p', { class: 'foot', text: 'Not enough price history for a range of outcomes.' }));
    const rows = [12, 36, 60].map((m) => [`In ${m / 12} year${m > 12 ? 's' : ''}`, rs(O[m].p10), rs(O[m].p50), rs(O[m].p90), Math.round(O[m].loss * 100) + '%']);
    const OH = ['Weak (1 in 10 worse)', 'Middle', 'Strong (1 in 10 better)', 'Chance of being below today'];
    const kids = [el('p', { class: 'foot sub', text: `What ${rsShort(C.total)} could become if the coming years resemble the last ${Math.round(X.risk ? X.risk.years : 5)}: the funds' month-by-month returns replayed in random order, 2,000 times.` }),
      miniTable(['', ...OH], rows),
      NO ? el('p', { class: 'foot', text: `Middle outcome for the same money in a Nifty 50 index fund: ${[12, 36, 60].map((m) => `${rsShort(NO[m].p50)} in ${m / 12} year${m > 12 ? 's' : ''}`).join(', ')}.` }) : null,
      rangeChart(O, C.total),
      el('h3', { class: 'sub3', text: 'Each fund, in 3 years' }), miniTable(['Fund', ...OH], X.funds.slice().sort((a, b) => b.h.value - a.h.value).map((f) =>
        [f.h.s.name, f.outlook ? rs(f.outlook[36].p10) : '–', f.outlook ? rs(f.outlook[36].p50) : '–', f.outlook ? rs(f.outlook[36].p90) : '–', f.outlook ? Math.round(f.outlook[36].loss * 100) + '%' : '–'])),
      el('p', { class: 'foot', text: "Each fund's value today is in Holdings." }),
      el('p', { class: 'foot', text: 'The last few years include strong markets; ranges built on them can be optimistic. Nothing here is a promise of returns.' })];
    return panel(id, 'Outlook', ...kids);
  }
  function rangeChart(O, now) {
    const w = 640, h = 168, pad = 72, axisY = 140, svg = d3.create('svg').attr('viewBox', `0 0 ${w} ${h}`).attr('width', '100%').attr('style', 'max-width:720px;display:block');
    const max = O[60].p90, x = d3.scaleLinear().domain([Math.min(now, O[12].p10) * 0.9, max * 1.02]).range([pad, w - 24]).nice(5);
    svg.append('g').attr('transform', `translate(0,${axisY})`).call(d3.axisBottom(x).ticks(5).tickSizeOuter(0).tickFormat((v) => rsShort(v)));
    [12, 36, 60].forEach((m, i) => {
      const y = 34 + i * 36, o = O[m];
      svg.append('text').attr('x', pad - 10).attr('y', y + 4).attr('text-anchor', 'end').attr('font-size', 12).attr('fill', '#374151').text(`${m / 12} year${m > 12 ? 's' : ''}`);
      svg.append('rect').attr('x', x(o.p10)).attr('y', y - 7).attr('width', Math.max(2, x(o.p90) - x(o.p10))).attr('height', 14).attr('rx', 3).attr('fill', '#D9E1EC');
      svg.append('rect').attr('x', x(o.p50) - 1.5).attr('y', y - 9).attr('width', 3).attr('height', 18).attr('fill', CLR.navy);
    });
    svg.append('line').attr('x1', x(now)).attr('x2', x(now)).attr('y1', 16).attr('y2', axisY).attr('stroke', CLR.amber).attr('stroke-dasharray', '4 3');
    svg.append('text').attr('x', x(now)).attr('y', 11).attr('text-anchor', 'middle').attr('font-size', 10.5).attr('fill', '#6B4E16').text('today');
    return el('div', { class: 'chart' }, svg.node(), el('p', { class: 'foot', text: 'Bar = weak to strong outcome, dark mark = middle. Figures in the table above.' }));
  }
  function actionsDeep(C, id) {
    const prof = STATE.profile || 'Moderate', list = actions(C, STATE.X, prof), now = currentSplit(C), tgt = PROFILES[prof];
    const seg = el('div', { class: 'seg', role: 'radiogroup', 'aria-label': 'Risk profile' }, ...Object.keys(PROFILES).map((p) => el('button', { type: 'button', role: 'radio', 'aria-checked': String(p === prof), class: p === prof ? 'on' : '', text: p, onclick: () => { STATE.profile = p; render(C); } })));
    const mixBars = el('div', { class: 'mixbars' }, ...['equity', 'debt', 'gold'].map((k) => el('div', { class: 'mb' }, el('span', { class: 'ml', text: k[0].toUpperCase() + k.slice(1) }),
      el('span', { class: 'mt' }, el('i', { class: 'cur', style: `width:${(now[k] * 100).toFixed(1)}%` }), el('i', { class: 'tg', style: `left:${(tgt[k] * 100).toFixed(1)}%` })), el('span', { class: 'mv', text: `${Math.round(now[k] * 100)}% now · ${Math.round(tgt[k] * 100)}% ${prof.toLowerCase()}` }))));
    const ul = el('ol', { class: 'acts' });
    list.forEach((a, i) => ul.append(el('li', { class: 'act ' + a.level, id: 'pc-act-' + i }, el('div', { class: 'at' }, el('b', { text: a.title }), a.impact ? el('span', { class: 'imp', text: a.impact }) : null), el('div', { class: 'ax', text: a.text }),
      a.items && a.items.length ? el('div', { class: 'fi', text: a.items.join(' · ') }) : null)));
    return panel(id, 'Actions', el('div', { class: 'profrow' }, el('span', { class: 'foot', text: 'Your risk profile' }), seg), mixBars, ul,
      el('p', { class: 'foot', text: 'Rule-based checks with their estimated impact, for information. Not investment advice: consider your goals, tax and exit loads, or speak to a SEBI-registered adviser, before acting.' }));
  }

  // ---------------------------------------------------------------- Excel download: fills the styled template in this browser
  async function exportXlsx() {
    const S = STATE, C = S && S.C; if (!C) return;
    if (!window.JSZip || !window.PC_XLSX_TEMPLATE) throw new Error('the Excel template did not load');
    const D = C.D, X = S.X, T = S.T, prof = S.profile || 'Moderate';
    const zip = await JSZip.loadAsync(window.PC_XLSX_TEMPLATE, { base64: true });
    const wbx = await zip.file('xl/workbook.xml').async('string'), rels = await zip.file('xl/_rels/workbook.xml.rels').async('string');
    const path = (name) => { const id = new RegExp(`<sheet [^>]*name="${name}"[^>]*r:id="([^"]+)"`).exec(wbx)[1]; const rel = new RegExp(`<Relationship [^>]*Id="${id}"[^>]*>`).exec(rels)[0]; return 'xl/' + /Target="\/?(?:xl\/)?([^"]+)"/.exec(rel)[1]; };
    const edit = async (name, fn) => { const p = path(name); zip.file(p, fn(await zip.file(p).async('string'))); };
    const live = C.live.slice().sort((a, b) => b.value - a.value), last = {};
    const fx = (f) => X.funds.find((x) => x.h === f) || {};
    await edit('Returns', (x) => {
      const cells = {}; 'BCDEFG'.split('').forEach((c, k) => { cells[c + 2] = T.mix[k].r; cells[c + 3] = T.cat[k].r; cells[c + 4] = T.nifty[k]; });
      const r = fillRows(setCells(x, cells), 7, live.map((h) => { const o = h.ref || h.row; return [h.s.name, ...PERIODS.map((_, k) => (o ? o[11][k] : null)), o ? o[12][4] : null, o ? o[12][5] : null, h.ref && h.ref[16][4] ? 'Q' + h.ref[16][4] : '']; }));
      last.r = r.last; return r.xml;
    });
    await edit('Holdings', (x) => fillRows(x, 2, live.map((h) => [h.s.name, h.s.nameStmt || '', h.s.amc || '', h.row ? D.dict.cat[h.row[6]] : '', h.plan || '', h.row ? D.dict.option[h.row[5]] : '', h.s.folio || '', h.s.isin || '',
      +h.units.toFixed(3), h.navNow, +h.value.toFixed(2), h.weight, +h.cost.toFixed(2), +(h.value - h.cost).toFixed(2), h.cost ? (h.value - h.cost) / h.cost : null, h.commission ? Math.round(h.commission) : null]),
      (a, b) => ['Total', '', '', '', '', '', '', '', null, null, { f: `SUM(K${a}:K${b})` }, { f: `SUM(L${a}:L${b})` }, { f: `SUM(M${a}:M${b})` }, { f: `SUM(N${a}:N${b})` }, { f: `IF(M${b + 1}=0,"",N${b + 1}/M${b + 1})` }, { f: `SUM(P${a}:P${b})` }]).xml);
    await edit('Funds', (x) => fillRows(x, 2, live.map((h) => { const f = fx(h), o = h.ref || h.row;
      return [h.s.name, o ? o[19] : null, o ? o[20] : null, f.risk ? +f.risk.beta.toFixed(2) : null, f.risk ? f.risk.downCap : null, o ? o[21] : null, o ? o[22] : null,
        f.outlook ? Math.round(f.outlook[36].p10) : null, f.outlook ? Math.round(f.outlook[36].p50) : null, f.outlook ? Math.round(f.outlook[36].p90) : null, f.outlook ? f.outlook[12].loss : null]; })).xml);
    await edit('Growth', (x) => { const rows = []; X.months.forEach((m, i) => { if (X.mix[i] != null) rows.push([serial(m), Math.round(1e6 * X.mix[i]), X.cat && X.cat[i] != null ? Math.round(1e6 * X.cat[i]) : null, X.nifty && X.nifty[i] != null ? Math.round(1e6 * X.nifty[i]) : null]); });
      const r = fillRows(x, 2, rows); last.g = r.last; return r.xml; });
    await edit('Calendar years', (x) => fillRows(x, 2, X.cy.map((c) => [c.lab, c.mix, c.cat, c.nifty])).xml);
    await edit('Risk', (x) => { const R = X.risk, N = X.nRisk; if (!R) return x;
      const f2 = (v) => (v == null ? '–' : v.toFixed(2)), p1 = (v) => pct(v, false), ps = (v) => pct(v);
      return fillRows(x, 2, [
        ['Level', riskLabel(R.vol, N.vol), '', 'Compared with how much Nifty 50 moves.'],
        ['Volatility (ups and downs, a year)', p1(R.vol), p1(N.vol), 'How widely returns swing around their average.'],
        ['Worst fall from a peak', ps(R.mdd), ps(N.mdd), `Largest drop from a high point in the last ${Math.round(R.years)} years.`],
        ['Beta vs Nifty 50', f2(R.beta), '1.00', 'Above 1 moves more than the market, below 1 less.'],
        ["Share of Nifty's falls taken", R.downCap != null ? Math.round(R.downCap * 100) + '%' : '–', '100%', 'In months Nifty fell, how much of the fall the mix took.'],
        ["Share of Nifty's rises captured", R.upCap != null ? Math.round(R.upCap * 100) + '%' : '–', '100%', 'In months Nifty rose, how much of the rise the mix caught.'],
        ['Sharpe ratio', f2(R.sharpe), f2(N.sharpe), 'Return above an overnight fund for each unit of volatility. Higher is better.'],
        ['Sortino ratio', f2(R.sortino), f2(N.sortino), 'Like Sharpe, counting only downside swings.'],
        ['Worst month', ps(R.worstMonth), ps(N.worstMonth), ''], ['Worst 6 months', ps(R.worst6), ps(N.worst6), ''],
        ...[-0.1, -0.2, -0.3].map((f) => [`If Nifty 50 fell ${Math.round(-f * 100)}%`, ps(f * R.beta), ps(f), `Roughly ${rs(C.total * f * R.beta)} on today's value.`])]).xml; });
    await edit('Outlook', (x) => { const O = X.outlook, NO = X.nOutlook; if (!O) return x;
      return fillRows(x, 2, [12, 36, 60].map((m) => [`In ${m / 12} year${m > 12 ? 's' : ''}`, Math.round(O[m].p10), Math.round(O[m].p50), Math.round(O[m].p90), O[m].loss, NO ? Math.round(NO[m].p50) : null])).xml; });
    const acts = actions(C, X, prof);
    await edit('Actions', (x) => fillRows(x, 2, acts.map((a, i) => [i + 1, a.title, a.impact || '', a.text, (a.items || []).join('; ')])).xml);
    await edit('Allocation', (x) => { const rows = []; let nAsset = 0;
      const add = (g, f) => d3.rollups(live, (v) => d3.sum(v, (h) => h.value), f).sort((a, b) => b[1] - a[1]).forEach(([k, v]) => { rows.push([g, k, +v.toFixed(2), v / C.total]); if (g === 'Asset class') nAsset++; });
      add('Asset class', (h) => (h.row ? D.dict.group[h.row[7]].split(' | ')[0] : 'Other')); add('Market cap', (h) => capBucket(h.row, D)); add('Fund house', (h) => h.s.amc || ''); add('Category', (h) => (h.row ? D.dict.cat[h.row[6]] : 'Other'));
      const r = fillRows(x, 2, rows); last.a = 1 + nAsset; return r.xml; });
    await edit('Transactions', (x) => { const rows = [];
      if (C.detailed) for (const h of C.holdings) for (const t of h.s.txns || []) rows.push([serial(t.date), h.s.name, h.s.folio || '', t.type, t.desc, t.amount, t.units, t.nav, t.balance]);
      rows.sort((a, b) => a[0] - b[0]);
      return fillRows(x, 2, rows.length ? rows : [['', 'A CAS Summary has no transactions; a Detailed statement lists them here.']]).xml; });
    const bad = acts.filter((a) => a.level === 'red' || a.level === 'amber'), worth = d3.sum(acts, (a) => a.worth || 0);
    const word = { green: 'Good', red: 'Act', amber: 'Watch', info: 'Note' };
    const five = T.mix[5].r != null ? T.mix[5].r : T.mix[4].r;
    const cells = { B3: `${C.kind === 'summary' ? 'CAS Summary' : 'Detailed statement'} as on ${fDate(C.asOn)} · valued at NAV of ${fDate(C.asof)} · risk profile: ${prof}`,
      B6: Math.round(C.total), D6: Math.round(C.cost), F6: Math.round(C.gain), H6: C.cost ? C.gain / C.cost : null, J6: five, L6: Math.round(worth) || 0,
      B8: bad.length ? `${bad.length === 1 ? '1 thing' : bad.length + ' things'} worth fixing${worth ? `, worth about ${rsShort(worth)} a year` : ''}.` : 'In good shape: no Regular plans, weak or overlapping funds.' };
    acts.slice(0, 12).forEach((a, i) => { cells['B' + (10 + i)] = word[a.level]; cells['C' + (10 + i)] = `${a.title}${a.impact ? ': ' + a.impact : ''}`; });
    await edit('Portfolio', (x) => {
      x = setCells(x, cells);
      for (let r = 10; r <= 21; r++) {
        const txt = cells['C' + r], ht = txt ? Math.max(22, Math.ceil(String(txt).length / 125) * 13 + 8) : 4;
        x = x.replace(new RegExp(`<row r="${r}"([^>]*)>`), (m0, at) => `<row r="${r}"${at.replace(/\s(ht|customHeight)="[^"]*"/g, '')} ht="${ht}" customHeight="1">`);
      }
      return x;
    });
    for (const f of Object.keys(zip.files).filter((n) => /^xl\/charts\/chart\d+\.xml$/.test(n))) {
      const s = await zip.file(f).async('string');
      zip.file(f, s.replace(/\$9991\b/g, '$' + Math.max(7, last.r)).replace(/\$9992\b/g, '$' + Math.max(2, last.g || 2)).replace(/\$9993\b/g, '$' + Math.max(2, last.a || 2)));
    }
    const blob = await zip.generateAsync({ type: 'blob', mimeType: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet', compression: 'DEFLATE' });
    const a = document.createElement('a'); a.href = URL.createObjectURL(blob); a.download = `MF Portfolio Check (${fDate(C.asOn).replace(/ /g, '-')}).xlsx`;
    document.body.appendChild(a); a.click(); a.remove(); setTimeout(() => URL.revokeObjectURL(a.href), 4000);
  }

  // ---------------------------------------------------------------- wiring
  const msg = (text, kind) => { const m = $('pcmsg'); m.textContent = text; m.className = 'note' + (kind ? ' ' + kind : ''); m.hidden = !text; };
  async function run() {
    const f = $('pcfile').files[0], pw = $('pcpw').value;
    if (!f) { msg('Choose your CAMS statement (PDF) first.'); return; }
    const btn = $('pcgo'); btn.disabled = true; msg('Reading your statement on this device…', 'busy');
    try {
      const buf = new Uint8Array(await f.arrayBuffer());
      let lines, ocr = false;
      try { ({ lines, ocr } = await pdfLines(buf, pw, (t) => msg(t, 'busy'))); }
      catch (e) {
        if (e && e.name === 'PasswordException') { msg(e.code === 2 ? 'That password did not open the file. It is the password you set when requesting the statement.' : 'This statement is password protected. Type its password and try again.'); return; }
        if (e && e.message === 'OCR_UNAVAILABLE') { msg('This PDF has pictures of the pages instead of text. Reading them needs a one-time download, which failed. Connect to the internet and try again.', 'warn'); return; }
        throw e;
      }
      try { if (buf.byteLength) buf.fill(0); } catch (e) { /* the PDF reader already took the bytes */ }
      if (lines.join('').replace(/\s/g, '').length < 40) { msg('No text could be found in this PDF, even in its page pictures.', 'warn'); return; }
      const kind = kindOf(lines);
      let parsed;
      if (kind === 'summary') parsed = parseSummary(lines, ocr);
      else { parsed = parseCAS(lines, ocr); parsed.kind = 'detailed'; parsed.ocr = ocr; if (ocr) parsed.repaired = repairFromBalances(parsed); }
      if (!parsed.schemes.length) { msg('No mutual fund holdings were found. Please use a CAMS or KFintech Consolidated Account Summary or Statement PDF.', 'warn'); return; }
      STATE = { parsed, fundOpen: new Set() };
      STATE.C = build(parsed);
      STATE.X = deep(STATE.C);
      render(STATE.C);
      $('pcclear').hidden = false; $('pcup').classList.add('done');
      $('pcfileline').textContent = `${f.name} · ${parsed.kind === 'summary' ? 'Summary' : 'Detailed statement'}${parsed.ocr ? ' · read from page pictures' : ''}`;
      msg('');
    } catch (e) {
      msg('Something went wrong while reading the file (' + (e && e.message ? e.message : e) + ').', 'warn');
    } finally { btn.disabled = false; $('pcpw').value = ''; }
  }
  function clear() {
    STATE = null; $('pc').hidden = true; $('pcclear').hidden = true; $('pcup').classList.remove('done');
    $('pcfile').value = ''; $('pcpw').value = ''; $('pcdrop-t').textContent = 'Choose or drop your CAS PDF'; msg('Statement closed and cleared from this page.');
    ['pc-head', 'pc-recon', 'pc-tiles', 'pc-verdict', 'pc-top', 'pc-glance', 'pc-cards', 'pc-panels'].forEach((id) => $(id).replaceChildren());
  }
  $('pcgo').addEventListener('click', run);
  $('pcpw').addEventListener('keydown', (e) => { if (e.key === 'Enter') run(); });
  $('pcclear').addEventListener('click', clear);
  $('pcfile').addEventListener('change', () => { const f = $('pcfile').files[0]; $('pcdrop-t').textContent = f ? f.name : 'Choose or drop your CAS PDF'; });
  const drop = $('pcdrop');
  ['dragover', 'dragenter'].forEach((ev) => drop.addEventListener(ev, (e) => { e.preventDefault(); drop.classList.add('over'); }));
  ['dragleave', 'drop'].forEach((ev) => drop.addEventListener(ev, () => drop.classList.remove('over')));
  drop.addEventListener('drop', (e) => { e.preventDefault(); if (e.dataTransfer.files[0]) { $('pcfile').files = e.dataTransfer.files; $('pcdrop-t').textContent = e.dataTransfer.files[0].name; } });
  if (window.JSZip && window.PC_XLSX_TEMPLATE) $('pc-xlsx').hidden = false;
  $('pc-xlsx').addEventListener('click', async () => {
    const btn = $('pc-xlsx'), label = btn.textContent; btn.disabled = true; btn.textContent = 'Preparing…';
    try { await exportXlsx(); } catch (e) { msg('Could not build the Excel file: ' + e.message, 'warn'); } finally { btn.disabled = false; btn.textContent = label; }
  });
  window.MFCHECK = {
    refresh() { if (STATE && STATE.parsed) { STATE.C = build(STATE.parsed); STATE.X = deep(STATE.C); render(STATE.C); } },
    redraw() { if (STATE && STATE.C) renderPanels(STATE.C); },
    _test: { parseSummary, parseCAS, kindOf, build, deep, actions, exportXlsx, pdfLines, xirr, state: () => STATE },
  };
})();
