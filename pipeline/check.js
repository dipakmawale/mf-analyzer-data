/* MF Portfolio Check: reads a CAMS / KFintech CAS (Summary or Detailed) entirely in the browser, then shows a short summary,
   the Returns table (mix, category averages, Nifty 50, each fund; 1M-1Y plain, 3Y-5Y CAGR) and, under any fund, its category's top 5.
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

  // ================================================================ results: summary, the Returns table, and a top-5 comparison under any fund
  // Returns follow the convention of every other tab and the PDF: 1M-1Y as plain returns over the period, 3Y and 5Y as CAGR.
  // 3Y and 5Y already are. Annualising keeps the order within a period, so ranks are the same either way.
  const PLONG = ['1 month', '3 months', '6 months', '1 year', '3 years', '5 years'];
  const YRS = [1 / 12, 0.25, 0.5, 1, 3, 5];
  const NIFTY = 120716;   // UTI Nifty 50 Index Fund - Direct - Growth
  const cagr = (v) => (v == null || isNaN(v) ? null : v);      // shown as stored: plain for 1M-1Y, CAGR for 3Y-5Y
  const PRIM = (x) => (x[34] != null ? x[34] === 1 : true);    // the fund's main Growth plan (pipeline: one row per fund)
  const groupOf = (r, D) => { const [ac, cat] = D.dict.group[r[7]].split(' | '); return { ac, cat, key: ac + '|' + cat }; };
  const isGrowth = (r, D) => { const o = D.dict.option[r[5]]; return o === 'Growth' || o === 'ETF units'; };
  const cmpRow = (h) => h.ref || h.row;          // an IDCW holding is compared on its Growth twin (IDCW prices drop at each payout)
  const keyOf = (h) => (h.s.isin || '') + '|' + h.s.name;
  const catShort = (c) => c.replace(/\s*\(combined, pre-2026 label\)/, '').replace(/\s*-\s*Tax Saver Fund/, '').replace(/ Fund(?=$| \()/, '');
  function tile(k, v, sub, cls) { return el('div', { class: 'tile' }, el('div', { class: 'k', text: k }), el('div', { class: 'n' + (cls ? ' ' + cls : ''), text: v }), sub ? el('div', { class: 's', text: sub }) : null); }
  const median = (xs) => { if (!xs.length) return null; const s = xs.slice().sort((a, b) => a - b), m = s.length >> 1; return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2; };

  // funds in one category and plan, Growth option, one row per fund
  function peers(key, plan, D) {
    const keep = new Map();
    for (const r of D.rows) {
      if (r[8] == null || /segregat/i.test(r[3] || '') || !isGrowth(r, D) || !PRIM(r)) continue;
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
  // one holding against its category: the fund list, its rank in each period, and the category's middle fund (median) in each period
  function fundCmp(C, h) {
    const r = cmpRow(h);
    return r ? cmpOf(C.D, r, h.plan) : null;
  }
  function cmpOf(D, r, planHint) {      // one fund against its category (used by Portfolio Check and by the PDF report)
    const g = groupOf(r, D);
    let plan = planHint || D.dict.plan[r[4]];
    // single-plan legacy funds are compared with Regular plans (both include a distributor commission), as in the pipeline
    plan = g.ac === 'ETF' ? null : /^(Direct|Regular)$/.test(plan || '') ? plan : 'Regular';
    const all = peers(g.key, plan, D);
    if (!all.some((x) => x[0] === r[0] || (r[26] != null && x[26] === r[26]))) all.push(r);   // AMFI doesn't always label the plan
    const lists = PERIODS.map((_, k) => rankList(all, k));
    // rank, quartile and category average come from the pipeline, so they match Fund Analyzer, Explore and the PDF exactly
    const own = (k) => { const i = lists[k].findIndex((x) => x[0] === r[0]); return i >= 0 ? { rank: i + 1, of: lists[k].length } : null; };
    // (a plan AMFI doesn't label as Growth is not ranked by the pipeline: it is ranked here against the same peers)
    const pipe = r[9] === 1 && !!r[14];
    const rank = PERIODS.map((_, k) => (pipe ? (r[14][k] != null && r[15][k] ? { rank: r[14][k], of: r[15][k] } : null) : own(k)));
    const q = PERIODS.map((_, k) => (pipe && r[16] ? r[16][k] : (rank[k] && rank[k].of >= 4 ? Math.min(4, Math.ceil(rank[k].rank / rank[k].of * 4)) : null)));
    const med = PERIODS.map((_, k) => (pipe && r[12] ? r[12][k] : median(all.filter((x) => x[11][k] != null).map((x) => x[11][k]))));
    return { r, g, plan, all, lists, rank, q, med };
  }
  // what today's holdings would have returned over each period (plain for 1M-1Y, CAGR for 3Y-5Y, like AMFI's own figures)
  function mixReturns(hs, get) {
    return PERIODS.map((_, k) => {
      let now = 0, then = 0, cov = 0, all = 0;
      for (const h of hs) {
        all += h.value; const v = get(h, k);
        if (v == null) continue;
        now += h.value; then += h.value / (k >= 4 ? Math.pow(1 + v, YRS[k]) : 1 + v); cov += h.value;
      }
      if (!then || cov / all < 0.6) return null;
      const x = now / then;
      return k >= 4 ? Math.pow(x, 1 / YRS[k]) - 1 : x - 1;
    });
  }

  function summary(C, X) {
    const D = C.D, out = [], T = C.total || 1, live = C.live;
    const round1k = (v) => Math.round(v / 1000) * 1000;
    // 1. today's holdings over 3 years (1 year if too young) against the Nifty 50 and the same categories' average funds
    const k = X.mix[4] != null ? 4 : X.mix[3] != null ? 3 : null;
    if (k != null) {
      const g = (v) => (v == null ? null : k >= 4 ? Math.pow(1 + v, YRS[k]) : 1 + v), start = T / g(X.mix[k]);
      const part = (end, what) => { if (end == null) return null; const d = round1k(T - end); return Math.abs(d) < 1000 ? { s: 0, t: `about the same as ${what}` } : { s: Math.sign(d), t: `${rsShort(Math.abs(d))} ${d > 0 ? 'more' : 'less'} than ${what}` }; };
      const a = part(X.nifty[k] != null ? start * g(X.nifty[k]) : null, 'the same money would have in a Nifty 50 index fund');
      const b = part(X.cat[k] != null ? start * g(X.cat[k]) : null, 'in average funds of the same categories');
      const both = [a, b].filter(Boolean);
      if (both.length) out.push(`Over the last ${PLONG[k]}, your current funds grew ${both.length === 2 ? `${a.t}, ${a.s && b.s && a.s !== b.s ? 'but' : 'and'} ${b.t}` : both[0].t}.`);
    }
    // 2. what Regular plans cost, a year and over 10 years at 10% a year
    const reg = live.filter((h) => h.plan === 'Regular'), yearly = d3.sum(reg, (h) => h.commission || 0);
    if (reg.length && yearly) {
      const ten = d3.sum(d3.range(1, 11), (y) => yearly * Math.pow(1.1, 10 - y));
      out.push(`Regular plans cost you about ${rsShort(Math.round(yearly / 100) * 100)} a year more than Direct, roughly ${ten >= 1e5 ? '₹' + (ten / 1e5).toFixed(1) + ' L' : rsShort(Math.round(ten / 1000) * 1000)} over 10 years.`);
    }
    // 3. money in funds in the bottom quarter of their category
    const short = (n) => n.replace(/\s*-?\s*Tax Saver Fund$/i, '').replace(/ Fund$/, '');
    const lag = live.filter((h) => { const f = X.cmp.get(keyOf(h)); return f && [4, 5].some((p) => f.rank[p] && f.rank[p].of >= 8 && f.rank[p].rank > 0.75 * f.rank[p].of); });
    if (lag.length) {
      const v = d3.sum(lag, (h) => h.value);
      out.push(`${rsShort(v)}, ${Math.round(v / T * 100)}% of your money, sits in ${lag.length === 1 ? 'a fund' : lag.length + ' funds'} in the bottom quarter of ${lag.length === 1 ? 'its' : 'their'} category over 3 or 5 years: ${lag.map((h) => short(h.s.name)).join(', ').replace(/, ([^,]+)$/, ' and $1')}.`);
    }
    // funds investors are leaving (fund managers are not shown in Portfolio Check: they are on the Fund Analyzer tab)
    const MX = window.MFX;
    if (MX) {
      const seen2 = new Set(), out2 = [];
      for (const h of live) {
        const row = h.row && cmpRow(h), sid = row && row[26]; if (sid == null || seen2.has(sid)) continue; seen2.add(sid);
        const z = MX.size(sid), r1 = row[11][3]; if (!z || z.v.length < 5 || r1 == null) continue;
        const was = z.v[z.v.length - 5]; if (!was || was < 100) continue;
        const flow = z.now - was * (1 + r1);          // about: change in size not explained by the fund's return
        if (flow / was <= -0.2) out2.push({ h, flow, pc: -flow / was });
      }
      if (out2.length) out.push(`Investors took out about ${out2.map((x) => `${Math.round(x.pc * 100)}% of ${short(x.h.s.name)} (${MX.cr(-x.flow)})`).join(' and ')} over the last year. Large outflows can force a fund to sell holdings.`);
    }
    // 4. several funds in one category
    const byCat = d3.rollups(live.filter((h) => h.row), (hs) => ({ n: new Set(hs.map((h) => h.code)).size, v: d3.sum(hs, (h) => h.value) }), (h) => catShort(D.dict.cat[h.row[6]]).replace(/\s*\(close-ended\)/, ''))
      .filter(([c, x]) => x.n >= 2 && !/Liquid|Overnight|Money Market/.test(c)).sort((a, b) => b[1].v - a[1].v);
    if (byCat.length) out.push(`${byCat.map(([c, x]) => `${x.n} ${c} funds (${Math.round(x.v / T * 100)}%)`).join(' and ')} mostly own the same shares, so the extra funds add little spread.`);
    // 5. one fund carrying too much of the money
    const big = live.filter((h) => live.length > 2 && h.value / T > 0.3).sort((a, b) => b.value - a.value);
    if (big.length) out.push(`${big.map((h) => `${h.s.name} is ${Math.round(h.value / T * 100)}%`).join(' and ')} of your portfolio.`);
    return out.slice(0, 5);
  }

  const cagrCell = (v, k, strong) => { const x = cagr(v, k), td = el('td', { text: pct(x) }); if (x < 0) td.classList.add('neg'); if (strong) td.classList.add('nb'); return td; };
  // the comparison that opens under a fund: extra rows of the same table, so every figure sits under its column
  function compareRows(C, h, f) {
    const kk = STATE.rankBy, mine = new Map(C.live.map((x) => [cmpRow(x) && cmpRow(x)[0], x])), rows = [];
    const steady = STATE.mode === 'steady', S2 = steady ? steadyList(f) : null, L = steady ? S2.list : f.lists[kk];
    const wide = (cls, ...kids) => el('tr', { class: 'sub ' + cls }, el('td', { colspan: '12' }, el('div', { class: 'subw' }, ...kids)));
    const v = f.verdict || verdict(f);
    rows.push(wide('why', el('span', { text: `Why ${v.v === 'New' ? 'no verdict' : v.v}: ${v.why.join('; ')}.` })));
    rows.push(el('tr', { class: 'sub rk' }, el('td', { class: 'fn', text: 'Its rank' }), ...f.rank.map((x, k) => { const td = el('td', { text: x ? `${x.rank} of ${x.of}` : '–' }); if (x && x.of >= 8 && x.rank > 0.75 * x.of) td.classList.add('neg'); if (k === kk && !steady) td.classList.add('nb'); return td; }), el('td'), el('td'), el('td'), el('td'), el('td', { class: 'dlc' })));
    rows.push(el('tr', { class: 'sub avg' }, el('td', { class: 'fn', text: `${catShort(f.g.cat)} average` }), ...f.med.map((x, k) => cagrCell(x, k, k === kk && !steady)), el('td'), el('td'), el('td'), el('td'), el('td', { class: 'dlc' })));
    const modeBtn = (m, t) => el('button', { type: 'button', role: 'radio', 'aria-checked': String((STATE.mode || 'ret') === m), class: (STATE.mode || 'ret') === m ? 'on' : '', text: t, onclick: (e) => { e.stopPropagation(); STATE.mode = m; renderTable(); } });
    rows.push(wide('ctl', el('div', { class: 'seg small', role: 'radiogroup', 'aria-label': 'Which funds to show' }, modeBtn('ret', 'Top 5 by return'), modeBtn('steady', 'Steady performers')),
      steady ? el('span', { class: 'pl', text: `${L.length ? 'Top ' + Math.min(5, L.length) + ' of ' + L.length : 'None of the ' + f.all.length} ${catShort(f.g.cat)} funds${f.plan ? ` (${f.plan} plans)` : ''} pass every check` })
        : el('span', { class: 'pl' }, el('span', { text: `Top 5 of ${f.all.length} ${catShort(f.g.cat)} funds, ranked by ` }),
          el('div', { class: 'seg small', role: 'radiogroup', 'aria-label': 'Rank the top 5 by' }, ...PERIODS.map((p, k) => el('button', { type: 'button', role: 'radio', 'aria-checked': String(k === kk), class: k === kk ? 'on' : '', text: p, onclick: (e) => { e.stopPropagation(); STATE.rankBy = k; renderTable(); } }))))));
    const D = C.D; D._byCode = D._byCode || new Map(D.rows.map((x) => [x[0], x]));
    const line5 = (r) => [r[14][5] != null ? `5Y rank ${r[14][5]}/${r[15][5]}` : null, r[14][4] != null ? `3Y rank ${r[14][4]}/${r[15][4]}` : null, r[22] != null ? `beats category ${Math.round(r[22] * 100)}%` : null].filter(Boolean).join(' · ');
    const fundRow = (r, label, tag, sub) => el('tr', { class: 'sub t5' }, el('td', { class: 'fn' }, el('button', { class: 'fbtn', type: 'button', title: 'Open in Fund Analyzer', text: label, onclick: (e) => { e.stopPropagation(); A.openFund(r[0]); } }), tag ? el('span', { class: 'tag', text: tag }) : null, sub ? el('div', { class: 'hs', text: sub }) : null),
      ...PERIODS.map((_, k) => cagrCell(r[11][k], k, !steady && k === kk)), el('td'), ...extraCells(r, f, false), dlCell(r));
    L.slice(0, 5).forEach((r, i) => { const y = mine.get(r[0]); rows.push(fundRow(r, `${i + 1}. ${r[2]}`, y ? (y === h ? 'this fund' : 'yours') : null, steady ? line5(r) : null)); });
    // the simple low-cost option, and the same fund without commission
    const ix = f.r[10] != null && f.r[10] !== f.r[0] ? D._byCode.get(f.r[10]) : null;
    if (ix) rows.push(fundRow(ix, `Index fund: ${ix[2]}`, null, 'the low-cost option that simply follows the market'));
    if (h.plan === 'Regular' && f.r[26] != null) {
      const dir = D.rows.find((x) => x[26] === f.r[26] && D.dict.plan[x[4]] === 'Direct' && isGrowth(x, D));
      if (dir) rows.push(fundRow(dir, `Same fund, Direct plan: ${dir[2]}`, null, 'same fund without the distributor commission'));
    }
    const P = PLONG[kk];
    const text = steady
      ? `Steady performers pass every check: ${S2.young ? 'at least 3 years old, top half over 3 years' : 'at least 5 years old, top half over both 3 and 5 years'}, ahead of the category in 60% or more of one-year periods${S2.rated ? ', rated 4 or 5 stars' : ''}, a worst fall no deeper than the category's middle fund and a fund size of ₹1,000 Cr or more without being very large or growing very fast for the category. They are ranked by 5-year rank, 3-year rank, consistency, Sortino and worst fall. Funds that did better on these rules, not a recommendation; check exit charges, tax and any lock-in before switching.`
      : (!L.length ? `No fund in this category has ${P} of history yet.` : `Ranked by return over ${P} only; short periods move a lot.`);
    rows.push(wide('line', el('span', { text })));
    return rows;
  }

  // ---- verdict, fund size and the 'steady performers' list (v4.4)
  const MXf = () => window.MFX;
  const sizeOf = (sid) => { const X = MXf(); const z = X && sid != null ? X.size(sid) : null; return z ? z.now : null; };
  const capCat = (f) => /^(Small|Mid) Cap/.test(catShort(f.g.cat));
  function sizeFlag(f, sid) {      // 'small' below ₹500 Cr; 'large' when a small/mid-cap fund is 3x its category's middle size (and ₹15,000 Cr+)
    const v = sizeOf(sid); if (v == null) return null;
    if (v < 500) return 'small';
    if (capCat(f)) {
      if (f.medSize === undefined) f.medSize = median(f.all.map((x) => sizeOf(x[26])).filter((x) => x != null));
      if (f.medSize && v >= Math.max(3 * f.medSize, 15000)) return 'large';
    }
    return null;
  }
  function outflow(row) {          // investors took out 20%+ of the fund over the last year (size change not explained by its return)
    const X = MXf(), z = X && X.size(row[26]), r1 = row[11][3];
    if (!z || z.v.length < 5 || r1 == null) return null;
    const was = z.v[z.v.length - 5]; if (!was || was < 100) return null;
    const pc = -(z.now - was * (1 + r1)) / was; return pc >= 0.2 ? pc : null;
  }
  const D_plan = (r) => { const d = A.D(); return d && d.dict ? d.dict.plan[r[4]] : null; };
  function verdict(f) {
    const r = f.r, q3 = f.q[4], q5 = f.q[5], beat = r[22], alpha = r[31] ? r[31][5] : null, why = [];
    if (q3 == null && r[11][4] == null) return { v: 'New', cls: 'nw', why: ['less than 3 years old, too new to judge'] };
    if (q3 == null) return { v: 'Few peers', cls: 'nw', why: ['fewer than 4 similar funds have 3 years of history, too few for a fair comparison'] };
    const sz = sizeFlag(f, r[26]), out = outflow(r);
    const qtxt = (q) => ['top quarter', 'second quarter', 'third quarter', 'bottom quarter'][q - 1];
    const FF = window.MFF, cap = FF ? FF.capacity(r) : null;
    let v = 'Keep';
    if ((q3 === 4 && q5 === 4) || (q3 >= 3 && (q5 == null || q5 >= 3) && beat != null && beat < 0.4 && alpha != null && alpha < 0)) v = 'Review';
    else if (q3 >= 3 || q5 === 4 || sz || out || (cap && cap.fast)) v = 'Watch';
    why.push(`${qtxt(q3)} of its category over 3 years` + (q5 ? `, ${qtxt(q5)} over 5 years` : ''));
    if (beat != null) why.push(`ahead of its category in ${Math.round(beat * 100)}% of one-year periods`);
    if (alpha != null && v !== 'Keep') why.push(`alpha ${alpha >= 0 ? '+' : ''}${(alpha * 100).toFixed(1)}% a year`);
    if (sz === 'large') why.push('very large for its category, which can make it harder to keep doing well');
    if (sz === 'small') why.push('very small fund (under ₹500 Cr)');
    if (out) why.push(`investors took out about ${Math.round(out * 100)}% last year`);
    if (cap && cap.fast) why.push(`fund size up ${Math.round(cap.g2 * 100)}% in 2 years, mostly new money`);
    if (D_plan(r) === 'Regular' && r[23] != null && r[23] > 0) why.push(`Regular plan: the Direct plan of the same fund returned about ${(r[23] * 100).toFixed(1)}% a year more`);
    return { v, cls: { Keep: 'ok', Watch: 'wt', Review: 'rv' }[v], why };
  }
  // funds that pass every check, ranked by a blend of long-term rank, consistency, Sortino and worst fall
  function steadyList(f) {
    const all = f.all, n5 = all.filter((x) => x[11][5] != null).length, young = n5 < 5;
    const rated = all.some((x) => x[30] != null);
    const mddMed = median(all.map((x) => x[20]).filter((x) => x != null));
    const half = (x, k) => x[14][k] != null && x[15][k] && x[14][k] <= x[15][k] / 2;
    const c = all.filter((x) => {
      if (!half(x, 4) || (!young && !half(x, 5))) return false;
      if (x[22] == null || x[22] < 0.6) return false;
      if (rated && !(x[30] >= 4)) return false;
      if (mddMed != null && (x[20] == null || x[20] < mddMed)) return false;
      const v = sizeOf(x[26]); if (v == null || v < 1000 || sizeFlag(f, x[26]) === 'large') return false;
      const cap = window.MFF ? window.MFF.capacity(x) : null; if (cap && cap.fast) return false;
      return true;
    });
    const pr = (arr, get) => { const v = arr.map(get).filter((x) => x != null).sort((a, b) => a - b); return (x) => { const y = get(x); return y == null || v.length < 2 ? 0.5 : v.indexOf(y) / (v.length - 1); }; };
    const sor = pr(c, (x) => (x[31] ? x[31][2] : null)), dd = pr(c, (x) => x[20]);
    const sc = (x, k) => (x[14][k] != null && x[15][k] ? 1 - (x[14][k] - 1) / x[15][k] : 0);
    const score = (x) => (young ? 0.5 : 0.3) * sc(x, 4 + (young ? 0 : 1)) + (young ? 0 : 0.2) * sc(x, 4) + 0.2 * x[22] + 0.15 * sor(x) + 0.15 * dd(x);
    return { list: c.sort((a, b) => score(b) - score(a)), young, rated };
  }
  const starsTxt = (n) => (n ? '★'.repeat(n) + '☆'.repeat(5 - n) : '–');
  const DL_SVG = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M12 3v12"/><path d="M7 10l5 5 5-5"/><path d="M5 21h14"/></svg>';
  function dlBtn(row, opt, cls) {        // download this fund's PDF report
    const b = el('button', { class: 'dlx ' + (cls || ''), type: 'button', title: 'Download the full report on this fund (PDF)', 'aria-label': 'Download PDF report: ' + row[2] });
    b.innerHTML = DL_SVG;
    b.onclick = (e) => { e.stopPropagation(); if (!window.MFR || !window.MFR.ready()) { msg('The PDF maker did not load in this browser.', 'warn'); return; }
      try { window.MFR.fund(row, opt || {}); } catch (err) { msg('Could not make the PDF: ' + err.message, 'warn'); } };
    return b;
  }
  const dlCell = (row, opt) => el('td', { class: 'dlc' }, dlBtn(row, opt));
  function extraCells(row, f, isHolding) {     // Verdict · Rating · Fund size
    const vd = el('td'), rt = el('td', { class: 'stars', text: starsTxt(row[30]) }), sz = el('td');
    if (isHolding) { const v = verdict(f); f.verdict = v; vd.append(el('span', { class: 'vd ' + v.cls, text: v.v, title: v.why.join('; ') })); }
    const n = sizeOf(row[26]), fl = n != null ? sizeFlag(f, row[26]) : null;
    sz.textContent = n == null ? '–' : MXf().cr(n);
    if (fl) { sz.classList.add('szw'); sz.title = fl === 'large' ? 'Very large for its category' : 'Very small fund (under ₹500 Cr)'; }
    return [vd, rt, sz];
  }

  // the grey line under a fund's name: Value ₹2.46L · Invested ₹1.02L · Gain ₹1.44L (+141%); the rest on hover
  const rsL = (v) => { const a = Math.abs(v), t = a >= 1e5 ? '₹' + (a / 1e5).toFixed(2) + 'L' : '₹' + Math.round(a).toLocaleString('en-IN'); return (v < 0 ? '−' : '') + t; };
  function fundLine(h, f) {
    const d = el('div', { class: 'hs' }), add = (t, cls) => d.append(el('span', { class: cls || null, text: t }));
    const tip = [`Value ${rsShort(h.value)}`];
    add(`Value ${rsL(h.value)}`);
    if (h.cost) {
      const g = h.value - h.cost, p = g / h.cost;
      add(` · Invested ${rsL(h.cost)} · `);
      add(`Gain ${rsL(g)} (${p > 0 ? '+' : p < 0 ? '−' : ''}${Math.abs(Math.round(p * 100))}%)`, g < 0 ? 'neg' : 'gpos');
      tip.push(`invested ${rsShort(h.cost)}`, `gain ${g < 0 ? '−' : ''}${rsShort(Math.abs(g))} (${pct(p)})`);
    }
    tip.push(catShort(f.g.cat));
    d.title = tip.join(' · ');
    return d;
  }
  function renderTable() {
    const C = STATE.C, X = STATE.X;
    const head = el('tr', null, el('th', { text: 'Fund' }), ...PERIODS.map((p) => el('th', { text: p })), el('th', { text: '3Y quartile' }),
      el('th', { text: 'Verdict' }), el('th', { text: 'Rating' }), el('th', { text: 'Fund size' }), el('th', { class: 'dlc', title: 'PDF report' }));
    const mix = el('tbody', { class: 'mixgrp' }, ...[["Today's mix", X.mix, true], ['Same mix of category averages', X.cat], ['Nifty 50 index fund', X.nifty]].map(([lab, vs, b]) =>
      el('tr', null, el('td', { class: b ? 'f' : '', text: lab }), ...vs.map((v, k) => cagrCell(v, k, b)), el('td'), el('td'), el('td'), el('td'), el('td', { class: 'dlc' }))));
    const tb = el('tbody', null, el('tr', { class: 'grp' }, el('td', { colspan: '12' }, el('span', { text: 'Each fund · click one to see the reason and the top funds in its category · ⤓ downloads its full report' }))));
    const mixed = new Set(C.live.map((h) => h.plan)).size > 1;
    for (const h of C.live.slice().sort((a, b) => b.value - a.value)) {
      const f = X.cmp.get(keyOf(h)), key = keyOf(h), open = STATE.open === key;
      if (!f) { tb.append(el('tr', null, el('td', { class: 'fn' }, el('span', { class: 'fname', text: h.s.name }), el('div', { class: 'hs', text: 'Not in AMFI data (merged or closed), so not compared' })), ...PERIODS.map(() => el('td', { text: '–' })), el('td', { text: '–' }), el('td'), el('td'), el('td'), el('td', { class: 'dlc' }))); continue; }
      const toggle = () => { STATE.open = open ? null : key; renderTable(); if (!open) { const p = document.querySelector('#pc-glance tr.sub.line'); if (p) p.scrollIntoView({ behavior: 'smooth', block: 'nearest' }); } };
      const q = f.q[4];
      tb.append(el('tr', { class: 'fr' + (open ? ' open' : ''), onclick: toggle },
        el('td', { class: 'fn' }, el('button', { class: 'fbtn', type: 'button', 'aria-expanded': String(open), text: (open ? '▾ ' : '▸ ') + h.s.name, onclick: (e) => { e.stopPropagation(); toggle(); } }), mixed && h.plan === 'Regular' ? el('span', { class: 'tag red', text: 'Regular' }) : null,
          dlBtn(f.r, { holding: { value: h.value, cost: h.cost }, plan: h.plan }, 'dlm'), fundLine(h, f)),
        ...PERIODS.map((_, k) => cagrCell(f.r[11][k], k)),
        (() => { const td = el('td'); if (q) td.append(el('span', { class: 'q q' + q, text: 'Q' + q })); else td.textContent = '–'; return td; })(),
        ...extraCells(f.r, f, true), dlCell(f.r, { holding: { value: h.value, cost: h.cost }, plan: h.plan })));
      if (open) tb.append(...compareRows(C, h, f));
    }
    $('pc-glance').replaceChildren(el('section', { class: 'card' }, el('h2', { text: 'Returns (%; 3Y and 5Y a year)' }),
      el('div', { class: 'scroll' }, el('table', { class: 'ptable flist v3' }, el('thead', null, head), mix, tb)),
      el('p', { class: 'foot', text: "1M to 1Y are plain returns over the period; 3Y and 5Y are yearly rates (CAGR). They are the funds' own returns, not your return on them. Each fund is compared with funds in the same category and plan (Growth option, one row per fund); category average = the middle fund. 3Y quartile: Q1 is the top quarter of the category, shown when at least 4 funds have 3 years. Verdict: Keep, Watch or Review, from the fund's 3- and 5-year position in its category, how consistently it beats the category, its alpha, its size, money leaving it and very fast growth; click a fund for the reason. Rating: 1 to 5 stars for return against risk over 3 and 5 years. Not investment advice." })));
  }

  function render(C) {
    $('pc').hidden = false;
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
    const tl = [tile('Value', rsShort(C.total), +C.asof > +C.asOn ? `at NAV of ${fDate(C.asof)}` : null), tile('Invested', rsShort(C.cost)),
      tile('Gain', rsShort(C.gain), null, C.gain < 0 ? 'neg' : null), tile('Gain on cost', C.cost ? pct(C.gain / C.cost) : '–', null, C.gain < 0 ? 'neg' : null)];
    if (C.detailed && C.detailed.xirr != null) tl.push(tile('Your return (XIRR)', pct(C.detailed.xirr), 'a year', C.detailed.xirr < 0 ? 'neg' : null));
    $('pc-tiles').replaceChildren(...tl);
    // everything the page needs, worked out once per statement
    const cmp = new Map(); for (const h of C.live) { const f = fundCmp(C, h); if (f) cmp.set(keyOf(h), f); }
    const N = A.byCode().get(NIFTY);
    STATE.X = { cmp, mix: mixReturns(C.live, (h, k) => { const f = cmp.get(keyOf(h)); return f ? f.r[11][k] : null; }),
      cat: mixReturns(C.live, (h, k) => { const f = cmp.get(keyOf(h)); return f ? f.med[k] : null; }), nifty: PERIODS.map((_, k) => (N ? N[11][k] : null)) };
    $('pc-line').replaceChildren(el('ul', { class: 'ins' }, ...summary(C, STATE.X).map((t) => el('li', { text: t }))));
    renderTable();
    $('pc-note').textContent = '';
  }

  // ---------------------------------------------------------------- Excel: the same view in one sheet
  const xesc = (s) => String(s).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c])).replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F]/g, '');
  const colL = (n) => { let s = ''; while (n) { const m = (n - 1) % 26; s = String.fromCharCode(65 + m) + s; n = (n - m - 1) / 26; } return s; };
  function cellXml(ref, s, v) {
    const st = s ? ` s="${s}"` : '';
    if (v == null || v === '' || (typeof v === 'number' && !isFinite(v))) return `<c r="${ref}"${st}/>`;
    if (typeof v === 'number') return `<c r="${ref}"${st}><v>${v}</v></c>`;
    return `<c r="${ref}"${st} t="inlineStr"><is><t xml:space="preserve">${xesc(v)}</t></is></c>`;
  }
  async function exportXlsx() {
    const C = STATE.C, X = STATE.X, kk = STATE.rankBy;
    const zip = await JSZip.loadAsync(window.EX_XLSX_TEMPLATE, { base64: true });
    const p = Object.keys(zip.files).find((n) => /^xl\/worksheets\/sheet\d+\.xml$/.test(n));
    let x = await zip.file(p).async('string');
    const st = {}; for (const m of x.matchAll(/<c r="([A-H][1-6])"([^>]*?)(?:\/>|>)/g)) st[m[1]] = (/\bs="(\d+)"/.exec(m[2]) || [])[1];
    const S = { title: st.A1, sub: st.A2, note: st.A3, head: st.A5, headN: st.B5, text: st.A6, pct: st.B6, int: st.E6, btext: st.F6, bpct: st.G6, rs: st.H6 };
    const out = []; let r = 0;
    const row = (cells, ht) => { r++; out.push(`<row r="${r}"${ht ? ` ht="${ht}" customHeight="1"` : ''}>${cells.map(([v, s], j) => cellXml(colL(j + 1) + r, s, v)).join('')}</row>`); };
    const rets = (vs, bold) => vs.map((v, k) => [cagr(v, k), bold ? S.bpct : S.pct]);
    row([[`Portfolio Check · as on ${fDate(C.asOn)}`, S.title]], 22);
    row([[`NAV data ${fDate(C.asof)} · 1M–1Y plain returns, 3Y and 5Y a year (CAGR)`, S.sub]]);
    r++;
    row([['Value', S.btext], [Math.round(C.total), S.rs]]); row([['Invested', S.btext], [Math.round(C.cost), S.rs]]);
    row([['Gain', S.btext], [Math.round(C.gain), S.rs], [C.cost ? C.gain / C.cost : null, S.pct]]);
    if (C.detailed && C.detailed.xirr != null) row([['Your return (XIRR)', S.btext], [C.detailed.xirr, S.pct]]);
    for (const t of [...$('pc-line').querySelectorAll('li')].map((n) => n.textContent)) row([[t, S.text]]);
    r++;
    row([['Returns (%; 3Y and 5Y a year)', S.title]], 20);
    row(['Fund', ...PERIODS, '3Y rank', 'Out of', 'Fund Size (Corpus, ₹ Cr)', 'Verdict', 'Rating (stars)', 'Why'].map((h, j) => [h, j === 0 || j >= 11 ? S.head : S.headN]), 24);
    row([["Today's mix", S.btext], ...rets(X.mix, true)]); row([['Same mix of category averages', S.text], ...rets(X.cat)]); row([['Nifty 50 index fund', S.text], ...rets(X.nifty)]);
    const hs = C.live.slice().sort((a, b) => b.value - a.value);
    const MX = window.MFX;
    for (const h of hs) {
      const f = X.cmp.get(keyOf(h)), z = f && MX ? MX.size(f.r[26]) : null;
      row([[h.s.name, S.btext], ...(f ? rets(f.r[11]) : PERIODS.map(() => ['', S.text])), [f && f.rank[4] ? f.rank[4].rank : null, S.int], [f && f.rank[4] ? f.rank[4].of : null, S.int],
        [z ? Math.round(z.now) : null, S.int], [f ? verdict(f).v : '', S.text], [f && f.r[30] ? f.r[30] : null, S.int], [f ? verdict(f).why.join('; ') : '', S.text]]);
    }
    for (const h of hs) {
      const f = X.cmp.get(keyOf(h)); if (!f) continue;
      r++;
      const st = STATE.mode === 'steady', SL = st ? steadyList(f).list : f.lists[kk];
      row([[`${h.s.name} against ${st ? 'the steady performers' : 'the top 5'} in ${catShort(f.g.cat)}${f.plan ? ` (${f.plan} plans)` : ''}${st ? '' : `, ranked by ${PLONG[kk]}`}`, S.title]], 20);
      row(['', ...PERIODS].map((t, j) => [t, j === 0 ? S.head : S.headN]), 20);
      row([[h.s.name + ' (this fund)', S.btext], ...rets(f.r[11], true)]);
      row([['Its rank', S.text], ...f.rank.map((x) => [x ? `${x.rank} of ${x.of}` : '–', S.text])]);
      row([['Category average', S.text], ...rets(f.med)]);
      SL.slice(0, 5).forEach((t, i) => row([[`${i + 1}. ${t[2]}`, S.text], ...rets(t[11])]));
      if (st && !SL.length) row([['No fund in this category passes every check', S.text]]);
    }
    r++; row([["1M to 1Y are plain returns over the period; 3Y and 5Y are yearly rates (CAGR). Funds' own returns, not your return on them. Not investment advice.", S.note]]);
    x = x.replace(/<sheetData>[\s\S]*<\/sheetData>|<sheetData\/>/, `<sheetData>${out.join('')}</sheetData>`)
      .replace(/<dimension ref="[^"]*"\/>/, `<dimension ref="A1:M${r}"/>`).replace(/<pane [^>]*\/>/, '').replace(/<selection [^>]*\/>/g, '');
    const widths = [56, 10, 10, 10, 10, 10, 10, 9, 8, 15, 10, 9, 70];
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
      STATE = { parsed, rankBy: 4, open: null, mode: 'ret' };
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
    ['pc-head', 'pc-recon', 'pc-tiles', 'pc-line', 'pc-glance'].forEach((id) => $(id).replaceChildren()); $('pc-note').textContent = '';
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
  if (window.MFR && window.MFR.ready()) $('pc-pdf').hidden = false;
  $('pc-pdf').addEventListener('click', () => {
    const btn = $('pc-pdf'), label = btn.textContent; btn.disabled = true; btn.textContent = 'Preparing…';
    setTimeout(() => {
      try { fullReport(); } catch (e) { msg('Could not make the PDF: ' + e.message, 'warn'); } finally { btn.disabled = false; btn.textContent = label; }
    }, 30);
  });
  function fullReport() {
    const C = STATE.C, X = STATE.X, hs = C.live.slice().sort((a, b) => b.value - a.value);
    const who = C.parsed.investor ? C.parsed.investor.split(' ')[0] : '';
    const tiles = [['Value', rsShort(C.total)], ['Invested', rsShort(C.cost)], ['Gain', rsShort(C.gain) + (C.cost ? ` (${pct(C.gain / C.cost)})` : '')]];
    if (C.detailed && C.detailed.xirr != null) tiles.push(['Your return (XIRR)', pct(C.detailed.xirr) + ' a year']);
    const pcs = (v) => (v == null ? '–' : (v > 0 ? '+' : '') + (v * 100).toFixed(1) + '%');
    const cg = (vs) => vs.map((v, k) => pcs(cagr(v, k)));      // the same figures the table shows
    const mix = [["Today's mix", ...cg(X.mix)], ['Same mix of category averages', ...cg(X.cat)], ['Nifty 50 index fund', ...cg(X.nifty)]];
    const items = hs.map((h) => {
      const f = X.cmp.get(keyOf(h));
      if (!f) return { line: [h.s.name, Math.round(h.value).toLocaleString('en-IN'), '–', '–', '–', '–', 'Not compared', '–', '–'], row: null };
      const v = verdict(f), q = f.q[4] ? 'Q' + f.q[4] : '–', n = sizeOf(f.r[26]);
      return { row: f.r, opt: { holding: { value: h.value, cost: h.cost }, plan: h.plan, verdict: v },
        line: [h.s.name, Math.round(h.value).toLocaleString('en-IN'), pcs(f.r[11][3]), pcs(f.r[11][4]), pcs(f.r[11][5]), q, v.v, starsTxt(f.r[30]), n == null ? '–' : MXf().cr(n)] };
    });
    const nm = who ? who.charAt(0) + who.slice(1).toLowerCase() + "'s portfolio" : 'Your portfolio';
    window.MFR.portfolio(items, { title: `${nm} · as on ${fDate(C.asOn)}`, tiles, mix, points: summary(C, X), file: `${nm} report ${A.D().asof}` });
  }
  $('pc-xlsx').addEventListener('click', async () => {
    const btn = $('pc-xlsx'), label = btn.textContent; btn.disabled = true; btn.textContent = 'Preparing…';
    try { await exportXlsx(); } catch (e) { msg('Could not build the Excel file: ' + e.message, 'warn'); } finally { btn.disabled = false; btn.textContent = label; }
  });
  window.MFCHECK = {
    refresh() { if (STATE && STATE.parsed) { STATE.C = build(STATE.parsed); render(STATE.C); } },
    redraw() {},
    forRow(r, planHint) { const f = cmpOf(A.D(), r, planHint); return f ? { f, verdict: verdict(f), steady: steadyList(f) } : null; },
    holdings() { return STATE && STATE.C ? { C: STATE.C, X: STATE.X, keyOf, cmpRow } : null; },
    _test: { parseSummary, parseCAS, kindOf, build, fundCmp, cagr, exportXlsx, pdfLines, xirr, state: () => STATE },
  };
})();
