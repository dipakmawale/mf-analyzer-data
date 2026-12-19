/* MF Portfolio Check: reads a CAMS / KFintech CAS (Summary or Detailed) entirely in the browser, then compares each fund
   with its category: your funds, the category average and the top 5, in the plan you hold.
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

  // ================================================================ MF Portfolio Check
  // ---------------------------------------------------------------- shared lookups
  const PERIODS = ['1M', '3M', '6M', '1Y', '3Y', '5Y'];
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
    }
    return { kind: parsed.kind, parsed, D, asof, asOn: base.asOn, holdings: base.holdings, live, total, cost, gain: total - cost, casValue: base.casValue, issues: base.issues, detailed: base.P || null };
  }

  // ================================================================ results: a summary, then one table per category you hold
  // Each table: your funds, the category average, then the category's top 5 - all in the plan you hold, compared on the Growth option.
  const PER = [[3, '1 year'], [4, '3 years'], [5, '5 years']];
  const PLAB = { 3: '1Y', 4: '3Y*', 5: '5Y*' };
  const groupOf = (r, D) => { const [ac, cat] = D.dict.group[r[7]].split(' | '); return { ac, cat, key: ac + '|' + cat }; };
  const isGrowth = (r, D) => { const o = D.dict.option[r[5]]; return o === 'Growth' || o === 'ETF units'; };
  const cmpRow = (h) => h.ref || h.row;          // an IDCW holding is compared on its Growth twin (IDCW prices drop at each payout)
  const pts = (v) => `${Math.abs(v * 100).toFixed(1)} pts`;
  function tile(k, v, sub, cls) { return el('div', { class: 'tile' }, el('div', { class: 'k', text: k }), el('div', { class: 'n' + (cls ? ' ' + cls : ''), text: v }), sub ? el('div', { class: 's', text: sub }) : null); }

  // funds in one category and plan, Growth option, one row per fund
  function peers(key, plan, D) {
    const keep = new Map();
    for (const r of D.rows) {
      if (r[8] == null || /segregat/i.test(r[3] || '') || !isGrowth(r, D)) continue;
      const g = groupOf(r, D);
      if (g.key !== key || (g.ac !== 'ETF' && plan && D.dict.plan[r[4]] !== plan)) continue;
      const id = r[26] != null ? r[26] : r[1] + '|' + r[2];
      const prev = keep.get(id);
      if (!prev || r[0] < prev[0]) keep.set(id, r);
    }
    return [...keep.values()];
  }
  // ranked for one period: highest return first; ties follow Fund Analyzer's own rank
  function rankList(list, k) {
    return list.filter((r) => r[11][k] != null).sort((a, b) => (b[11][k] - a[11][k]) || ((a[14] && a[14][k] != null ? a[14][k] : 1e9) - (b[14] && b[14][k] != null ? b[14][k] : 1e9)) || a[0] - b[0]);
  }
  function rankOf(L, r, k) {
    if (!r || r[11][k] == null) return null;
    const i = L.findIndex((x) => x[0] === r[0]);
    if (i >= 0) return { rank: i + 1, of: L.length };
    return { rank: L.filter((x) => x[11][k] > r[11][k]).length + 1, of: L.length + 1 };   // a plan outside the list (rare)
  }
  const mean = (xs) => (xs.length ? xs.reduce((a, b) => a + b, 0) / xs.length : null);

  // the whole comparison, for the period chosen
  function compare(C, k) {
    const D = C.D, blocks = new Map(), unmatched = [];
    for (const h of C.live) {
      const r = cmpRow(h);
      if (!r) { unmatched.push(h); continue; }
      const g = groupOf(r, D);
      let plan = h.plan || D.dict.plan[r[4]];
      if (g.ac === 'ETF' || !/^(Direct|Regular)$/.test(plan)) plan = g.ac === 'ETF' ? null : plan === 'Direct' || plan === 'Regular' ? plan : null;
      const id = g.key + '|' + (plan || '');
      if (!blocks.has(id)) blocks.set(id, { g, plan, mine: [] });
      blocks.get(id).mine.push(h);
    }
    const out = [];
    for (const b of blocks.values()) {
      const all = peers(b.g.key, b.plan, D);
      // a held fund that the plan filter left out (AMFI doesn't always label the plan) joins its own list, so rank, average and count agree
      for (const h of b.mine) { const r = cmpRow(h); if (r && !all.some((x) => x[0] === r[0] || (r[26] != null && x[26] === r[26]))) all.push(r); }
      const L = rankList(all, k);
      const avg = [3, 4, 5].map((p) => mean(all.filter((r) => r[11][p] != null).map((r) => r[11][p])));
      const counts = [3, 4, 5].map((p) => all.filter((r) => r[11][p] != null).length);
      const mine = b.mine.map((h) => ({ h, r: cmpRow(h), rk: rankOf(L, cmpRow(h), k) }))
        .sort((x, y) => (x.rk ? x.rk.rank : 1e9) - (y.rk ? y.rk.rank : 1e9) || y.h.value - x.h.value);
      const value = d3.sum(b.mine, (h) => h.value);
      out.push({ ...b, L, avg, counts, mine, value, top: L.slice(0, 5) });
    }
    out.sort((a, b) => b.value - a.value);
    return { blocks: out, unmatched };
  }

  // a few plain sentences per category
  function insights(b, k) {
    const P = PER.find((p) => p[0] === k)[1], out = [], ai = k - 3, avg = b.avg[ai], N = b.L.length;
    const have = b.mine.filter((m) => m.r && m.r[11][k] != null);
    if (!N || !have.length) return out;
    if (have.length === 1) {
      const d = have[0].r[11][k] - avg;
      out.push(`${have[0].h.s.name} is ${pts(d)}${k >= 4 ? ' a year' : ''} ${d >= 0 ? 'above' : 'below'} the category average over ${P}.`);
    } else {
      const up = have.filter((m) => m.r[11][k] > avg).length, n = have.length;
      out.push(up === 0 ? `${n === 2 ? 'Neither of your 2 funds here is' : `None of your ${n} funds here is`} above the category average over ${P}.`
        : up === n ? `${n === 2 ? 'Both' : `All ${n}`} of your funds here are above the category average over ${P}.`
        : `${up} of your ${n} funds here ${up === 1 ? 'is' : 'are'} above the category average over ${P}.`);
    }
    const low = have.filter((m) => m.rk && N >= 8 && m.rk.rank > 0.75 * N);
    if (low.length) out.push(`${low.map((m) => `${m.h.s.name} (${m.rk.rank} of ${N})`).join(', ')} ${low.length === 1 ? 'is' : 'are'} in the bottom quarter of the category.`);
    const best = have.slice().sort((x, y) => x.rk.rank - y.rk.rank)[0];
    if (best.rk.rank === 1) out.push(`${best.h.s.name} is the top fund in this category over ${P}.`);
    else if (best.rk.rank <= 5) out.push(`${best.h.s.name} is in the top 5 of this category (${best.rk.rank} of ${N}).`);
    else out.push(`The top fund, ${b.L[0][2]}, returned ${pts(b.L[0][11][k] - best.r[11][k])}${k >= 4 ? ' a year' : ''} more than your best fund here (${best.h.s.name}) over ${P}.`);
    return out;
  }

  // ---------------------------------------------------------------- the page: summary, then your funds; click one to compare it
  const keyOf = (h) => (h.s.isin || '') + '|' + h.s.name;
  const catShort = (c) => c.replace(/\s*\(combined, pre-2026 label\)/, '').replace(/\s*-\s*Tax Saver Fund/, '').replace(/ Fund(?=$| \()/, '');
  function status(m, b, k) {
    const N = b.L.length, v = m.r ? m.r[11][k] : null;
    if (!m.rk || v == null) return null;
    if (m.rk.rank <= 5) return { t: 'Top 5', c: 'top' };
    if (N >= 8 && m.rk.rank > 0.75 * N) return { t: 'Bottom quarter', c: 'low' };
    return v > b.avg[k - 3] ? { t: 'Above average', c: '' } : { t: 'Below average', c: '' };
  }
  function summaryLines(C, cmp, k, P) {
    const all = cmp.blocks.flatMap((b) => b.mine.filter((m) => m.rk).map((m) => ({ ...m, b, pos: (m.rk.rank - 1) / Math.max(1, m.rk.of - 1) })));
    const out = [];
    if (all.length) {
      const top = all.filter((m) => m.rk.rank <= m.rk.of / 2).length;
      out.push(`${top} of your ${all.length} fund${all.length === 1 ? '' : 's'} ${top === 1 ? 'is' : 'are'} in the top half of ${all.length === 1 ? 'its' : 'their'} category over ${P}.`);
      if (all.length > 1) {
        const s = all.slice().sort((a, b) => a.pos - b.pos), best = s[0], worst = s[s.length - 1];
        out.push(`Strongest: ${best.h.s.name} (${best.rk.rank} of ${best.rk.of}). Weakest: ${worst.h.s.name} (${worst.rk.rank} of ${worst.rk.of}).`);
      }
    }
    const reg = C.live.filter((h) => h.plan === 'Regular'), yearly = d3.sum(reg, (h) => h.commission || 0);
    if (reg.length && yearly) out.push(`${reg.length === C.live.length ? (reg.length === 1 ? 'Your fund is a Regular plan' : `All ${reg.length} funds are Regular plans`) : `${reg.length} of your funds are Regular plans`}, costing about ${rsShort(yearly)} a year more than the Direct plan${reg.length === 1 ? '' : 's'} of the same fund${reg.length === 1 ? '' : 's'}.`);
    return out;
  }
  // what opens under a fund: the fund, its category average and the category's top 5, with one or two plain lines
  function panel(m, b, k, P) {
    const ai = k - 3, mineCodes = new Map(b.mine.map((x) => [x.r && x.r[0], x]));
    const cells = (r) => [3, 4, 5].map((p) => { const td = el('td', { text: pct(r ? r[11][p] : null) }); if (r && r[11][p] < 0) td.classList.add('neg'); if (p === k) td.classList.add('nb'); return td; });
    const nm = (r, label, tag) => el('td', { class: 'fn' }, r ? el('button', { class: 'fbtn', type: 'button', title: 'Open in Fund Analyzer', text: label, onclick: (e) => { e.stopPropagation(); A.openFund(r[0]); } }) : el('span', { class: 'fname', text: label }), tag ? el('span', { class: 'tag', text: tag }) : null);
    const tb = el('tbody', null,
      el('tr', { class: 'mine' }, nm(m.r, m.h.s.name, 'this fund'), ...cells(m.r), el('td', { class: m.rk && status(m, b, k) && status(m, b, k).c === 'low' ? 'neg' : '', text: m.rk ? `${m.rk.rank} of ${m.rk.of}` : '–' })),
      el('tr', { class: 'avg' }, el('td', { class: 'fn', text: `Category average (${b.counts[ai]} funds)` }), ...[0, 1, 2].map((i) => { const td = el('td', { text: pct(b.avg[i]) }); if (b.avg[i] < 0) td.classList.add('neg'); if (i === ai) td.classList.add('nb'); return td; }), el('td')),
      el('tr', { class: 'grp' }, el('td', { colspan: '5' }, el('span', { text: `Top ${b.top.length} in ${catShort(b.g.cat)}` }))));
    b.top.forEach((r, i) => { const yours = mineCodes.get(r[0]); tb.append(el('tr', null, nm(r, r[2], yours ? (yours === m ? 'this fund' : 'yours') : null), ...cells(r), el('td', { text: `${i + 1} of ${b.L.length}` }))); });
    const lines = [];
    if (m.rk && m.r[11][k] != null) {
      if (m.rk.rank === 1) lines.push(`This is the top fund in its category over ${P}.`);
      else if (m.rk.rank <= 5) lines.push(`This fund is in the top 5 of its category (${m.rk.rank} of ${m.rk.of}).`);
      else lines.push(`The leader, ${b.L[0][2]}, returned ${pts(b.L[0][11][k] - m.r[11][k])}${k >= 4 ? ' a year' : ''} more over ${P}.`);
    }
    const others = b.mine.filter((x) => x !== m && x.rk);
    if (others.length) lines.push(`You hold ${others.length} other ${catShort(b.g.cat)} fund${others.length === 1 ? '' : 's'}, ranked ${others.map((x) => x.rk.rank).join(', ').replace(/, (\d+)$/, ' and $1')}.`);
    return el('div', { class: 'pcpanel' },
      el('div', { class: 'scroll' }, el('table', { class: 'ptable cmp' }, el('thead', null, el('tr', null, ...['Fund', '1Y', '3Y*', '5Y*', 'Rank'].map((t, i) => el('th', { class: i === 1 + ai ? 'cur' : null, text: t })))), tb)),
      lines.length ? el('p', { class: 'pcl', text: lines.join(' ') }) : null);
  }
  function fundList(C, cmp, k, P) {
    const head = el('tr', null, el('th', { text: 'Fund' }), el('th', { class: 'val', text: 'Value' }), el('th', { class: 'cur', text: `${PLAB[k].replace('*', '')} return${k >= 4 ? '*' : ''}` }), el('th', { text: 'Rank' }), el('th', { class: 'txt st', text: 'Standing' }));
    const tb = el('tbody');
    for (const b of cmp.blocks) {
      tb.append(el('tr', { class: 'grp cat' }, el('td', { colspan: '5' }, el('span', { text: `${catShort(b.g.cat)} · ${b.mine.length} fund${b.mine.length === 1 ? '' : 's'} · ${Math.round(b.value / C.total * 100)}% of your money${b.plan ? ' · ' + b.plan : ''}` }))));
      for (const m of b.mine) {
        const key = keyOf(m.h), open = STATE.open === key, st = status(m, b, k);
        const toggle = () => { STATE.open = open ? null : key; renderList(); if (!open) { const p = document.querySelector('#pc-cats tr.pp'); if (p) p.scrollIntoView({ behavior: 'smooth', block: 'nearest' }); } };
        tb.append(el('tr', { class: 'fr' + (open ? ' open' : ''), onclick: toggle },
          el('td', { class: 'fn' }, el('button', { class: 'fbtn', type: 'button', 'aria-expanded': String(open), text: (open ? '▾ ' : '▸ ') + m.h.s.name, onclick: (e) => { e.stopPropagation(); toggle(); } }), el('div', { class: 'mv', text: rsShort(m.h.value) })),
          el('td', { class: 'val', text: rsShort(m.h.value) }),
          (() => { const v = m.r ? m.r[11][k] : null, td = el('td', { class: 'nb', text: pct(v) }); if (v < 0) td.classList.add('neg'); return td; })(),
          el('td', { class: st && st.c === 'low' ? 'neg' : '', text: m.rk ? `${m.rk.rank} of ${m.rk.of}` : '–' }),
          el('td', { class: 'txt st' + (st ? ' ' + st.c : ''), text: st ? st.t : (m.r && m.r[11][k] == null ? `Under ${P.replace(/s$/, '')} old` : '–') })));
        if (open) tb.append(el('tr', { class: 'pp' }, el('td', { colspan: '5' }, panel(m, b, k, P))));
      }
    }
    if (cmp.unmatched.length) {
      tb.append(el('tr', { class: 'grp cat' }, el('td', { colspan: '5' }, el('span', { text: 'Not found in AMFI data (often merged or closed), so not compared' }))));
      for (const h of cmp.unmatched) tb.append(el('tr', null, el('td', { class: 'fn' }, el('span', { class: 'fname', text: h.s.name }), el('div', { class: 'mv', text: rsShort(h.value) })), el('td', { class: 'val', text: rsShort(h.value) }), el('td', { text: '–' }), el('td', { text: '–' }), el('td', { class: 'txt st', text: '–' })));
    }
    return el('div', { class: 'scroll' }, el('table', { class: 'ptable flist' }, el('thead', null, head), tb));
  }
  function renderList() {
    const C = STATE.C, k = STATE.period || 4, P = PER.find((p) => p[0] === k)[1];
    $('pc-cats').replaceChildren(el('section', { class: 'card' }, fundList(C, STATE.cmp, k, P)));
  }

  function render(C) {
    const k = STATE.period || 4, P = PER.find((p) => p[0] === k)[1];
    $('pc').hidden = false;
    // heading and the statement check
    const who = C.parsed.investor ? C.parsed.investor.split(' ')[0] : '';
    const serious = C.issues.filter((i) => /mismatch|unknown_txn|scheme_without_isin|no_total/.test(i.kind));
    const ok = !serious.length && !C.parsed.unread.length;
    $('pc-head').replaceChildren(document.createTextNode(`${who ? who.charAt(0) + who.slice(1).toLowerCase() + "'s portfolio" : 'Your portfolio'} · as on ${fDate(C.asOn)}`),
      ok ? el('span', { class: 'okmark', text: ' ✓ matches your statement', title: C.parsed.ocr ? `Read from pictures of the pages, then checked against the statement${C.parsed.repaired ? `; ${C.parsed.repaired} misread figure(s) corrected` : ''}` : 'Every row and the totals match the statement' }) : '');
    const rc = $('pc-recon'); rc.replaceChildren();
    if (!ok) {
      const ul = el('ul', { class: 'issues' }); serious.slice(0, 8).forEach((i) => ul.append(el('li', { text: i.text })));
      if (C.parsed.unread.length) ul.append(el('li', { text: `${C.parsed.unread.length} line(s) looked like holdings or transactions but could not be read.` }));
      rc.append(el('div', { class: 'recon warn' }, el('b', { text: 'Some figures differ from the statement. ' }), el('span', { text: 'Please compare the totals below with your statement.' }), ul));
    }
    const tl = [tile('Current value', rsShort(C.total), +C.asof > +C.asOn ? `at NAV of ${fDate(C.asof)}` : null), tile('Invested', rsShort(C.cost)),
      tile('Gain', rsShort(C.gain), C.cost ? `${pct(C.gain / C.cost)} on what you invested` : null, C.gain < 0 ? 'neg' : null)];
    if (C.detailed && C.detailed.xirr != null) tl.push(tile('Your return a year (XIRR)', pct(C.detailed.xirr), null, C.detailed.xirr < 0 ? 'neg' : null));
    $('pc-tiles').replaceChildren(...tl);
    STATE.cmp = compare(C, k); STATE.period = k;
    $('pc-line').replaceChildren(el('ul', { class: 'ins' }, ...summaryLines(C, STATE.cmp, k, P).map((t) => el('li', { text: t }))));
    $('pc-period').replaceChildren(el('span', { class: 'pl', text: 'Compare over' }),
      el('div', { class: 'seg', role: 'radiogroup', 'aria-label': 'Compare over' }, ...PER.map(([p, t]) => el('button', { type: 'button', role: 'radio', 'aria-checked': String(p === k), class: p === k ? 'on' : '', text: t, onclick: () => { STATE.period = p; render(C); } }))),
      el('span', { class: 'hint', text: 'Click a fund to compare it with the best in its category' }));
    renderList();
    $('pc-unmatched').replaceChildren();
    $('pc-note').textContent = "* a year (CAGR). These are each fund's own returns, not your return on it, compared with funds in the same category and plan (Growth option). Switching funds can mean tax, exit loads or the ELSS lock-in; this is not investment advice.";
  }

  // ---------------------------------------------------------------- Excel: the same page in one sheet
  const xesc = (s) => String(s).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c])).replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F]/g, '');
  const colL = (n) => { let s = ''; while (n) { const m = (n - 1) % 26; s = String.fromCharCode(65 + m) + s; n = (n - m - 1) / 26; } return s; };
  function cellXml(ref, s, v) {
    const st = s ? ` s="${s}"` : '';
    if (v == null || v === '' || (typeof v === 'number' && !isFinite(v))) return `<c r="${ref}"${st}/>`;
    if (typeof v === 'number') return `<c r="${ref}"${st}><v>${v}</v></c>`;
    return `<c r="${ref}"${st} t="inlineStr"><is><t xml:space="preserve">${xesc(v)}</t></is></c>`;
  }
  async function exportXlsx() {
    const C = STATE.C, k = STATE.period || 4, cmp = STATE.cmp, P = PER.find((p) => p[0] === k)[1];
    const zip = await JSZip.loadAsync(window.EX_XLSX_TEMPLATE, { base64: true });
    const p = Object.keys(zip.files).find((n) => /^xl\/worksheets\/sheet\d+\.xml$/.test(n));
    let x = await zip.file(p).async('string');
    const st = {}; for (const m of x.matchAll(/<c r="([A-H][1-6])"([^>]*?)(?:\/>|>)/g)) st[m[1]] = (/\bs="(\d+)"/.exec(m[2]) || [])[1];
    const S = { title: st.A1, sub: st.A2, note: st.A3, head: st.A5, headN: st.B5, text: st.A6, pct: st.B6, int: st.E6, btext: st.F6, bpct: st.G6, rs: st.H6 };
    const out = []; let r = 0;
    const row = (cells, ht) => { r++; out.push(`<row r="${r}"${ht ? ` ht="${ht}" customHeight="1"` : ''}>${cells.map(([v, s], j) => cellXml(colL(j + 1) + r, s, v)).join('')}</row>`); };
    row([[`Portfolio Check · as on ${fDate(C.asOn)}`, S.title]], 22);
    row([[`NAV data ${fDate(C.asof)} · compared over ${P}`, S.sub]]);
    r++;
    row([['', S.text], ['Current value', S.btext], [Math.round(C.total), S.rs]]);
    row([['', S.text], ['Invested', S.btext], [Math.round(C.cost), S.rs]]);
    row([['', S.text], ['Gain', S.btext], [Math.round(C.gain), S.rs], [C.cost ? C.gain / C.cost : null, S.pct]]);
    if (C.detailed && C.detailed.xirr != null) row([['', S.text], ['Your return a year (XIRR)', S.btext], [C.detailed.xirr, S.pct]]);
    for (const t of [...$('pc-line').querySelectorAll('li')].map((n) => n.textContent)) row([['', S.text], [t, S.text]]);
    for (const b of cmp.blocks) {
      r++;
      row([[b.g.cat, S.title]], 20);
      row([[`${b.mine.length} fund${b.mine.length === 1 ? '' : 's'} · ${rsShort(b.value)}${b.plan ? ' · ' + b.plan + ' plans' : ''}`, S.sub]]);
      row(['', 'Fund', 'Your value', '1Y', '3Y (a year)', '5Y (a year)', `Rank (${PLAB[k].replace('*', '')})`, 'Out of'].map((h, j) => [h, j <= 1 ? S.head : S.headN]), 28);
      for (const m of b.mine) row([['Yours', S.text], [m.h.s.name, S.btext], [Math.round(m.h.value), S.rs], ...[3, 4, 5].map((q) => [m.r ? m.r[11][q] : null, q === k ? S.bpct : S.pct]), [m.rk ? m.rk.rank : null, S.int], [m.rk ? m.rk.of : null, S.int]]);
      row([['Average', S.text], [`Category average (${b.counts[k - 3]} funds)`, S.btext], ['', S.text], ...[0, 1, 2].map((i) => [b.avg[i], i === k - 3 ? S.bpct : S.pct]), ['', S.text], ['', S.text]]);
      b.top.forEach((t, i) => row([[`Top ${i + 1}`, S.text], [t[2], S.text], ['', S.text], ...[3, 4, 5].map((q) => [t[11][q], q === k ? S.bpct : S.pct]), [i + 1, S.int], [b.L.length, S.int]]));
      for (const t of insights(b, k)) row([['', S.text], [t, S.text]]);
    }
    if (cmp.unmatched.length) { r++; row([['Not found in AMFI data', S.title]]); for (const h of cmp.unmatched) row([['', S.text], [h.s.name, S.text], [Math.round(h.value), S.rs]]); }
    r++; row([[$('pc-note').textContent, S.note]]);
    x = x.replace(/<sheetData>[\s\S]*<\/sheetData>|<sheetData\/>/, `<sheetData>${out.join('')}</sheetData>`)
      .replace(/<dimension ref="[^"]*"\/>/, `<dimension ref="A1:H${r}"/>`).replace(/<pane [^>]*\/>/, '').replace(/<selection [^>]*\/>/g, '');
    const widths = [9, 52, 13, 10, 12, 12, 10, 8];
    x = x.replace(/<cols>[\s\S]*?<\/cols>/, '').replace('<sheetData>', `<cols>${widths.map((w, j) => `<col min="${j + 1}" max="${j + 1}" width="${w}" customWidth="1"/>`).join('')}</cols><sheetData>`);
    zip.file(p, x);
    const wb = await zip.file('xl/workbook.xml').async('string');
    zip.file('xl/workbook.xml', wb.replace(/name="List"/, 'name="Portfolio Check"'));
    const blob = await zip.generateAsync({ type: 'blob', mimeType: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet', compression: 'DEFLATE' });
    const a = document.createElement('a'); a.href = URL.createObjectURL(blob); a.download = `Portfolio Check (${iso(C.asOn instanceof Date ? C.asOn : new Date())}).xlsx`;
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
      STATE = { parsed, period: 4, open: null };
      STATE.C = build(parsed);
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
    ['pc-head', 'pc-recon', 'pc-tiles', 'pc-line', 'pc-period', 'pc-cats', 'pc-unmatched'].forEach((id) => $(id).replaceChildren()); $('pc-note').textContent = '';
  }
  $('pcgo').addEventListener('click', run);
  $('pcpw').addEventListener('keydown', (e) => { if (e.key === 'Enter') run(); });
  $('pcclear').addEventListener('click', clear);
  $('pcfile').addEventListener('change', () => { const f = $('pcfile').files[0]; $('pcdrop-t').textContent = f ? f.name : 'Choose or drop your CAS PDF'; });
  const drop = $('pcdrop');
  ['dragover', 'dragenter'].forEach((ev) => drop.addEventListener(ev, (e) => { e.preventDefault(); drop.classList.add('over'); }));
  ['dragleave', 'drop'].forEach((ev) => drop.addEventListener(ev, () => drop.classList.remove('over')));
  drop.addEventListener('drop', (e) => { e.preventDefault(); if (e.dataTransfer.files[0]) { $('pcfile').files = e.dataTransfer.files; $('pcdrop-t').textContent = e.dataTransfer.files[0].name; } });
  if (window.JSZip && window.EX_XLSX_TEMPLATE) $('pc-xlsx').hidden = false;
  $('pc-xlsx').addEventListener('click', async () => {
    const btn = $('pc-xlsx'), label = btn.textContent; btn.disabled = true; btn.textContent = 'Preparing…';
    try { await exportXlsx(); } catch (e) { msg('Could not build the Excel file: ' + e.message, 'warn'); } finally { btn.disabled = false; btn.textContent = label; }
  });
  window.MFCHECK = {
    refresh() { if (STATE && STATE.parsed) { STATE.C = build(STATE.parsed); render(STATE.C); } },
    redraw() {},
    _test: { parseSummary, parseCAS, kindOf, build, compare, insights, exportXlsx, pdfLines, xirr, state: () => STATE },
  };
})();
