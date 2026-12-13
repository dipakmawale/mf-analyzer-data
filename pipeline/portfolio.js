/* My Portfolio: reads a CAMS consolidated account statement (CAS) entirely in the browser.
   Nothing is uploaded or stored: the PDF, password and results live only in this page's memory. */
(function () {
  'use strict';
  const A = window.MFAPP;
  const $ = (id) => document.getElementById(id);
  const MON = { jan: 0, feb: 1, mar: 2, apr: 3, may: 4, jun: 5, jul: 6, aug: 7, sep: 8, oct: 9, nov: 10, dec: 11 };
  const DAY = 86400000;
  let STATE = null;
  const REMOTE_OCR = 'https://dipakmawale.github.io/mf-analyzer-data/ocr/';              // the only place statement data lives; cleared on close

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

  // ---------------------------------------------------------------- health check, tax, benchmark
  // Health flags: one short line each, with the funds concerned as detail.
  function health(P) {
    const D = A.D(), out = [], T = P.total || 1, live = P.live;
    const names = (hs) => hs.map((h) => h.s.name);
    const reg = live.filter((h) => h.row && D.dict.plan[h.row[4]] === 'Regular');
    if (reg.length) {
      const yearly = d3.sum(reg, (h) => (h.row[23] > 0 ? h.value * h.row[23] : 0));
      out.push({ level: 'red', text: `${reg.length === 1 ? '1 fund is' : reg.length + ' funds are'} in a Regular plan${yearly ? `, costing about ${rsShort(yearly)} a year in commission` : ''}. The Direct plan of the same fund is cheaper.`, items: names(reg) });
    }
    const lag = live.filter((h) => h.ref && (h.ref[16][4] === 4 || h.ref[16][5] === 4));
    if (lag.length) out.push({ level: 'red', text: `${lag.length === 1 ? '1 fund has' : lag.length + ' funds have'} been in the bottom quarter of ${lag.length === 1 ? 'its' : 'their'} category over 3 or 5 years.`, items: names(lag) });
    const watch = live.filter((h) => h.ref && h.ref[16][3] === 4 && !lag.includes(h));
    if (watch.length) out.push({ level: 'amber', text: `${watch.length === 1 ? '1 fund was' : watch.length + ' funds were'} in the bottom quarter of ${watch.length === 1 ? 'its' : 'their'} category over the last year.`, items: names(watch) });
    const byCat = d3.group(live.filter((h) => h.row), (h) => D.dict.cat[h.row[6]]);
    for (const [c, hs] of byCat) {
      const n = new Set(hs.map((h) => h.code)).size;
      if (n >= 2 && !/Liquid|Overnight|Money Market/.test(c)) out.push({ level: n >= 3 ? 'red' : 'amber', text: `${n} ${c.replace(/ Fund$/, '').replace(/ - /g, ' ')} funds overlap: they tend to hold many of the same stocks.`, items: [...new Set(names(hs))] });
    }
    const byHouse = d3.rollups(live, (v) => d3.sum(v, (h) => h.value), (h) => h.s.amc || 'Unknown').sort((a, b) => b[1] - a[1]);
    if (byHouse.length > 1 && byHouse[0][1] / T > 0.4) out.push({ level: 'amber', text: `${Math.round(byHouse[0][1] / T * 100)}% of your money is with one fund house (${byHouse[0][0]}).` });
    for (const hh of live) if (live.length > 2 && hh.value / T > 0.25) out.push({ level: 'amber', text: `${hh.s.name} is ${Math.round(hh.value / T * 100)}% of the portfolio.` });
    const eqV = d3.sum(live.filter((h) => h.tax.cls === 'equity'), (h) => h.value);
    const risky = d3.sum(live.filter((h) => h.tax.cls === 'equity' && /Small cap|Sectoral/.test(capBucket(h.row, D))), (h) => h.value);
    if (eqV && risky / eqV > 0.3) out.push({ level: 'amber', text: `${Math.round(risky / eqV * 100)}% of your equity is in small-cap or sectoral funds, which swing more than the market.` });
    const idcw = live.filter((h) => h.row && /IDCW/.test(D.dict.option[h.row[5]]));
    if (idcw.length) out.push({ level: 'amber', text: `${idcw.length === 1 ? '1 fund pays' : idcw.length + ' funds pay'} out dividends (IDCW). The Growth option compounds better and is taxed only when you sell.`, items: names(idcw) });
    const elss = elssLocks(P);
    if (elss.locked.length) out.push({ level: 'info', text: `${rsShort(elss.lockedValue)} of ELSS is still locked in. The next ${rsShort(elss.locked[0].value)} unlocks on ${fDate(elss.locked[0].unlock)}.` });
    const un = P.holdings.filter((h) => !h.row && h.units > 0.0005);
    if (un.length) out.push({ level: 'info', text: `${un.length === 1 ? '1 fund is' : un.length + ' funds are'} not in today's AMFI list (merged or closed), so ${un.length === 1 ? 'it is' : 'they are'} valued at the statement's NAV.`, items: names(un) });
    if (!out.some((o) => o.level === 'red' || o.level === 'amber')) out.unshift({ level: 'green', text: 'No red flags: no Regular plans, weak funds or overlapping funds.' });
    const rank = { red: 0, amber: 1, green: 2, info: 3 };
    return out.sort((a, b) => rank[a.level] - rank[b.level]);
  }

  // The headline summary above the health flags.
  function summary(P, B, tv, funds) {
    const D = A.D(), out = [];
    if (P.xirr != null) {
      let t = `Your investments have grown ${pct(P.xirr)} a year (XIRR).`;
      let level = 'info';
      if (B && B.benchXirr != null && B.portXirr != null) {
        const ahead = B.portXirr >= B.benchXirr;
        t += B.cut ? ` Since ${monthYear(B.start)} you made ${pct(B.portXirr)} a year, against ${pct(B.benchXirr)} for the same money in a Nifty 50 index fund.`
          : ` The same money in a Nifty 50 index fund would have made ${pct(B.benchXirr)} a year, so you are ${ahead ? 'ahead' : 'behind'} by ${Math.abs((B.portXirr - B.benchXirr) * 100).toFixed(1)} points.`;
        level = ahead ? 'green' : 'amber';
      }
      out.push({ level, text: t });
    }
    const ranked = funds.filter((f) => f.ripe && f.h.xirr != null && f.h.value / P.total > 0.02).sort((a, b) => b.h.xirr - a.h.xirr);
    if (ranked.length >= 2) out.push({ level: 'info', text: `Best fund: ${ranked[0].h.s.name} (${pct(ranked[0].h.xirr)} a year). Weakest: ${ranked[ranked.length - 1].h.s.name} (${pct(ranked[ranked.length - 1].h.xirr)} a year).` });
    const beat = funds.filter((f) => f.ripe && f.h.tax.cls === 'equity' && f.xirr != null && f.nifty != null);
    if (beat.length) {
      const n = beat.filter((f) => f.xirr >= f.nifty).length;
      out.push({ level: n >= beat.length / 2 ? 'info' : 'amber', text: `${n} of your ${beat.length} equity fund${beat.length > 1 ? 's' : ''} beat the same money in a Nifty 50 index fund.` });
    }
    const mix = d3.rollups(P.live, (v) => d3.sum(v, (h) => h.value), (h) => (h.row ? D.dict.group[h.row[7]].split(' | ')[0] : 'Other')).sort((a, b) => b[1] - a[1]);
    const nice = (k) => ({ 'Fund of Funds - Domestic': 'fund of funds', 'Fund of Funds - Overseas': 'international fund of funds', ETF: 'ETFs' })[k] || k.toLowerCase();
    out.push({ level: 'info', text: 'Mix: ' + mix.filter(([, v]) => v / P.total >= 0.005).map(([k, v]) => `${Math.round(v / P.total * 100)}% ${nice(k)}`).join(' · ') + '.' });
    const tax = tv.taxEqST + tv.taxEqLT + tv.taxOthLT;
    let tt = `If you sold everything today, the estimated tax is about ${rsShort(tax)}${tv.slab > 0 ? `, plus slab-rate tax on ${rsShort(tv.slab)} of gains` : ''}.`;
    if (tv.exemptLeft > 0 && tv.eqLT > 0) tt += ` You can book ${rsShort(Math.min(tv.exemptLeft, tv.eqLT))} of long-term equity gains tax-free this year.`;
    out.push({ level: 'info', text: tt });
    return out;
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

  // ---------------------------------------------------------------- rendering
  const C = { navy: '#0B1F3A', amber: '#F5A623', grey: '#9AA5B1' };
  function tile(k, v, sub, cls) { const n = el('div', { class: 'n', text: v }); if (cls) n.classList.add(cls); return el('div', { class: 'tile' }, el('div', { class: 'k', text: k }), n, sub ? el('div', { class: 'sub', text: sub }) : null); }
  function barList(title, pairs, total) {
    const box = el('div', { class: 'alloc' }, el('h3', { text: title }));
    for (const [k, v] of pairs) {
      const share = total ? v / total : 0;
      box.append(el('div', { class: 'arow' }, el('span', { class: 'al', text: k, title: k }), el('span', { class: 'ab' }, el('i', { style: `width:${Math.max(1, share * 100).toFixed(1)}%` })), el('span', { class: 'av', text: `${(share * 100).toFixed(1)}%` })));
    }
    return box;
  }
  function flagList(items) {
    const ul = el('ul', { class: 'flags' });
    for (const f of items) {
      const li = el('li', { class: 'flag ' + f.level }, el('span', { class: 'fx', text: f.text }));
      if (f.items && f.items.length && !(f.items.length === 1 && f.text.includes(f.items[0]))) li.append(el('span', { class: 'fi', text: f.items.join(' · ') }));
      ul.append(li);
    }
    return ul;
  }

  // Each fund's return a year next to the same money in Nifty 50: horizontal paired bars.
  function fundBars(box, funds) {
    box.replaceChildren();
    const list = funds.filter((f) => f.ripe && f.xirr != null && f.nifty != null);
    const young = funds.filter((f) => !f.ripe).map((f) => f.h.s.name);
    const cut = list.filter((f) => f.b && f.b.cut);
    $('pf-young').textContent = [young.length ? `Held for less than a year, so not compared yet: ${young.join(', ')}.` : '',
      cut.length ? `Funds bought before ${monthYear(cut[0].b.start)} are compared from then, where the price history here begins.` : ''].filter(Boolean).join(' ');
    if (!list.length) { box.append(el('div', { class: 'empty', text: 'No fund has been held for a year yet.' })); return; }
    const w = Math.max(320, box.clientWidth), lab = Math.min(320, Math.max(140, w * 0.34)), bh = 34, h = list.length * bh + 28;
    const vals = list.flatMap((f) => [f.xirr, f.nifty]).filter((v) => v != null);
    const x = d3.scaleLinear().domain([Math.min(0, d3.min(vals)), Math.max(0, d3.max(vals))]).nice().range([lab, w - 54]);
    const svg = d3.select(box).append('svg').attr('viewBox', `0 0 ${w} ${h}`).attr('height', h);
    svg.append('g').attr('class', 'grid').attr('transform', `translate(0,${h - 22})`).call(d3.axisBottom(x).ticks(Math.max(2, Math.floor((w - lab) / 90))).tickSize(-(h - 22)).tickFormat(''));
    svg.append('g').attr('transform', `translate(0,${h - 22})`).call(d3.axisBottom(x).ticks(Math.max(2, Math.floor((w - lab) / 90))).tickFormat(d3.format('.0%')));
    const max = Math.floor((lab - 12) / 6.8);
    list.forEach((f, i) => {
      const y = i * bh, n = f.h.s.name;
      svg.append('text').attr('x', lab - 8).attr('y', y + bh / 2).attr('dy', '0.35em').attr('text-anchor', 'end').attr('font-size', 12).attr('fill', '#374151').text(n.length > max ? n.slice(0, max - 1) + '…' : n).append('title').text(n);
      [[f.xirr, C.navy, 5], [f.nifty, C.amber, 17]].forEach(([v, c, off]) => {
        if (v == null) return;
        svg.append('rect').attr('x', x(Math.min(0, v))).attr('y', y + off).attr('height', 11).attr('width', Math.max(1, Math.abs(x(v) - x(0)))).attr('fill', c).attr('rx', 2);
        svg.append('text').attr('x', x(Math.max(0, v)) + 5).attr('y', y + off + 5.5).attr('dy', '0.35em').attr('font-size', 10.5).attr('fill', '#4B5563').text(pct(v));
      });
    });
  }

  function growthChart() {
    const S = STATE; if (!S || !S.P) return;
    const k = $('pf-pick').value;
    const b = k === 'all' ? S.bench : (S.funds.find((f) => String(f.h.code) === k) || {}).b;
    const box = $('pf-bench');
    if (!b) { box.replaceChildren(el('div', { class: 'empty', text: 'Not enough price history for this fund.' })); $('pf-bench-note').textContent = ''; return; }
    $('pf-bench-note').textContent = `Since ${monthYear(b.start)}: ${pct(b.portXirr)} a year vs ${pct(b.benchXirr)} for the same money in Nifty 50.`;
    A.lines(box, [{ n: k === 'all' ? 'Your portfolio' : 'This fund', v: b.portV, c: C.navy, w: 2.5 }, { n: 'Same money in Nifty 50', v: b.benchV, c: C.amber, w: 2 }, { n: 'Net invested', v: b.invested, c: C.grey, w: 1.5, dash: '5 4' }], 300,
      { left: 70, fy: (v) => rsShort(v), ft: (v) => rs(v) });
  }

  function render(P) {
    const D = A.D();
    $('pf').hidden = false;
    const tv = taxView(P), B = benchmark(P, P.holdings, true);
    const funds = P.live.slice().sort((a, b) => b.value - a.value).map((h) => {
      const b = benchmark(P, [h], false);
      const first = d3.min(h.flows.filter((f) => f[1] < 0), (f) => f[0]);
      // annualising a few months exaggerates either way, so funds held under a year are not compared
      const ripe = !!first && (P.asof - first) / DAY >= 365;
      return { h, b, ripe, xirr: b ? b.portXirr : h.xirr, nifty: b ? b.benchXirr : null };
    });
    Object.assign(STATE, { tax: tv, bench: B, funds });

    // header and reconciliation
    const who = P.parsed.investor ? P.parsed.investor.split(' ')[0] : '';
    const serious = P.issues.filter((i) => /mismatch|unknown_txn|scheme_without_isin/.test(i.kind));
    const ok = !serious.length && !P.parsed.unread.length;
    $('pf-head').replaceChildren(document.createTextNode(`${who ? who.charAt(0) + who.slice(1).toLowerCase() + "'s portfolio" : 'Your portfolio'} · statement to ${fDate(P.casDate)} · valued at NAV of ${fDate(P.asof)}`),
      ok ? el('span', { class: 'okmark', text: ' ✓ matches your statement', title: P.parsed.ocr ? 'Read from pictures of the pages with text recognition, then checked against the statement' : 'Units × NAV match the values printed on the statement' }) : null);
    const rc = $('pf-recon'); rc.replaceChildren();
    if (!ok) {
      const ul = el('ul', { class: 'issues' }); serious.slice(0, 8).forEach((i) => ul.append(el('li', { text: i.text })));
      if (P.parsed.unread.length) ul.append(el('li', { text: `${P.parsed.unread.length} line(s) looked like transactions but could not be read.` }));
      rc.append(el('div', { class: 'recon warn' }, el('b', { text: 'Some figures differ from the statement. ' }), el('span', { text: 'Values use the statement\'s closing units, so the totals are right; returns and tax may be slightly off.' }), ul));
    }

    // tiles
    const t = [tile('Current value', rsShort(P.total), `${P.live.length} fund${P.live.length > 1 ? 's' : ''}`),
      tile('Invested', rsShort(P.cost)),
      tile('Total gain', rsShort(P.gain), P.cost ? pct(P.gain / P.cost) + ' on cost' : null, P.gain >= 0 ? 'pos' : 'neg'),
      tile('Your return (XIRR)', pct(P.xirr), 'a year', P.xirr >= 0 ? 'pos' : 'neg')];
    if (B && B.benchXirr != null) t.push(tile('Nifty 50, same money', pct(B.benchXirr), `a year${B.cut ? ' since ' + monthYear(B.start) : ''}`));
    if (+P.casDate < +P.asof && Math.abs(P.total - P.casValue) >= 1) t.push(tile('Since the statement', rsShort(P.total - P.casValue), pct((P.total - P.casValue) / P.casValue), P.total >= P.casValue ? 'pos' : 'neg'));
    const realised = P.realisedFY.equityLT + P.realisedFY.equityST + P.realisedFY.other;
    if (Math.abs(realised) >= 1) t.push(tile('Gains booked this FY', rsShort(realised), 'from redemptions'));
    $('pf-tiles').replaceChildren(...t);

    // insights
    $('pf-sum').replaceChildren(flagList(summary(P, B, tv, funds)));
    $('pf-health').replaceChildren(flagList(health(P)));

    renderHoldings(P);

    // vs Nifty 50
    fundBars($('pf-fundbars'), funds);
    const pick = $('pf-pick');
    pick.replaceChildren(new Option('Whole portfolio', 'all'), ...funds.filter((f) => f.b).map((f) => new Option(f.h.s.name, String(f.h.code))));
    pick.onchange = growthChart;
    growthChart();

    // allocation
    const roll = (f, hs = P.live) => d3.rollups(hs, (v) => d3.sum(v, (h) => h.value), f).sort((a, b) => b[1] - a[1]);
    const eqHs = P.live.filter((h) => !['Not equity', 'Unknown'].includes(capBucket(h.row, D)));
    $('pf-alloc').replaceChildren(
      barList('Asset class', roll((h) => (h.row ? D.dict.group[h.row[7]].split(' | ')[0] : 'Other')), P.total),
      barList('Equity by market cap', roll((h) => capBucket(h.row, D), eqHs), d3.sum(eqHs, (h) => h.value)),
      barList('Fund house', roll((h) => h.s.amc || 'Unknown'), P.total),
      barList('Category', roll((h) => (h.row ? D.dict.cat[h.row[6]] : 'Other')).slice(0, 10), P.total));

    // tax
    const tx = $('pf-tax'); tx.replaceChildren();
    tx.append(el('div', { class: 'tiles' },
      tile('Equity, short-term', rsShort(tv.eqST), `20% · tax ≈ ${rsShort(tv.taxEqST)}`),
      tile('Equity, long-term', rsShort(tv.eqLT), `12.5% above ₹1.25 L · tax ≈ ${rsShort(tv.taxEqLT)}`),
      tile('Other funds, long-term', rsShort(tv.othLT), `12.5% · tax ≈ ${rsShort(tv.taxOthLT)}`),
      tile('Taxed at your slab', rsShort(tv.slab), 'debt bought from Apr 2023, short-term non-equity')));
    const tips = el('ul', { class: 'issues' });
    tv.soon.slice(0, 4).forEach((s) => tips.append(el('li', { text: `${s.name}: units turn long-term on ${fDate(s.date)}. Waiting moves ${rsShort(s.gain)} of gains from 20% to 12.5%.` })));
    if (tv.grand) tips.append(el('li', { text: 'Some equity units were bought before 1 Feb 2018; their taxable gain may be lower (grandfathering), which this estimate ignores.' }));
    if (tv.unknown) tips.append(el('li', { text: 'Some units were bought before this statement starts, so their purchase dates are unknown. A statement from your first investment gives a complete tax view.' }));
    if (tips.children.length) tx.append(tips);
    const tt = el('table', { class: 'ptable' }, el('thead', null, el('tr', null, ...['Fund', 'Tax type', 'Short-term gain', 'Long-term gain', 'Slab-rate gain'].map((x) => el('th', { text: x })))));
    const tb = el('tbody');
    for (const r of tv.rows.slice().sort((a, b) => b.h.value - a.h.value)) {
      const label = r.cls.cls === 'equity' ? 'Equity' : r.cls.cls === 'debt' ? 'Debt' : 'Other';
      tb.append(el('tr', null, el('td', { text: r.h.s.name }), el('td', { text: label }), tone(el('td', { text: rs(r.st) }), r.st), tone(el('td', { text: rs(r.lt) }), r.lt), tone(el('td', { text: rs(r.slab) }), r.slab)));
    }
    tt.append(tb); tx.append(el('div', { class: 'scroll' }, tt));
  }

  function renderHoldings(P) {
    const D = A.D();
    const cols = [
      ['Fund', (h) => h.s.name], ['Value', (h) => h.value], ['Weight', (h) => h.value / P.total], ['Invested', (h) => h.cost], ['Gain', (h) => h.value - h.cost],
      ['Your return', (h) => h.xirr], ['1Y', (h) => (h.ref ? h.ref[11][3] : null)], ['3Y', (h) => (h.ref ? h.ref[11][4] : null)], ['5Y', (h) => (h.ref ? h.ref[11][5] : null)],
      ['Quartile', (h) => (h.ref ? h.ref[16][4] : null)]];
    const sort = STATE.sort || { i: 1, dir: -1 };
    const data = P.live.slice().sort((a, b) => { const va = cols[sort.i][1](a), vb = cols[sort.i][1](b); if (va == null) return 1; if (vb == null) return -1; return (va > vb ? 1 : va < vb ? -1 : 0) * sort.dir; });
    const table = el('table', { class: 'ptable sortable' });
    const hr = el('tr');
    cols.forEach(([hd], i) => hr.append(el('th', { text: hd + (sort.i === i ? (sort.dir > 0 ? ' ▲' : ' ▼') : ''), onclick: () => { STATE.sort = { i, dir: sort.i === i ? -sort.dir : (i === 0 ? 1 : -1) }; renderHoldings(P); } })));
    table.append(el('thead', null, hr));
    const tb = el('tbody');
    for (const h of data) {
      const name = el('td', { class: 'fn' });
      if (h.row) name.append(el('a', { href: '#', text: h.s.name, title: 'Open in the Fund Analyzer', onclick: (e) => { e.preventDefault(); A.openFund(h.code); } }));
      else name.append(document.createTextNode(h.s.name));
      if (h.row && D.dict.plan[h.row[4]] === 'Regular') name.append(el('span', { class: 'tag red', text: 'Regular' }));
      const q = h.ref ? h.ref[16][4] : null, qt = el('td');
      if (q) qt.append(el('span', { class: 'q q' + q, text: 'Q' + q })); else qt.textContent = '–';
      tb.append(el('tr', null, name, el('td', { text: rs(h.value) }), el('td', { text: (h.value / P.total * 100).toFixed(1) + '%' }), el('td', { text: rs(h.cost) }),
        tone(el('td', { text: rs(h.value - h.cost) }), h.value - h.cost), tone(el('td', { class: 'f', text: pct(h.xirr) }), h.xirr),
        ...[3, 4, 5].map((k) => tone(el('td', { text: pct(h.ref && h.ref[11][k]) }), h.ref && h.ref[11][k])), qt));
    }
    table.append(tb);
    $('pf-hold').replaceChildren(el('div', { class: 'scroll' }, table));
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

  async function exportXlsx() {
    const S = STATE, P = S && S.P; if (!P) return;
    if (!window.JSZip || !window.PF_XLSX_TEMPLATE) throw new Error('the Excel template did not load');
    const D = A.D(), zip = await JSZip.loadAsync(window.PF_XLSX_TEMPLATE, { base64: true });
    const wbx = await zip.file('xl/workbook.xml').async('string');
    const rels = await zip.file('xl/_rels/workbook.xml.rels').async('string');
    const path = (name) => { const id = new RegExp(`<sheet [^>]*name="${name}"[^>]*r:id="([^"]+)"`).exec(wbx)[1]; const rel = new RegExp(`<Relationship [^>]*Id="${id}"[^>]*>`).exec(rels)[0]; return 'xl/' + /Target="\/?(?:xl\/)?([^"]+)"/.exec(rel)[1]; };
    const edit = async (name, fn) => { const p = path(name); zip.file(p, fn(await zip.file(p).async('string'))); };
    const last = {};
    const funds = S.funds, tv = S.tax, B = S.bench;
    const fundOf = new Map(funds.map((f) => [f.h, f]));
    const live = P.live.slice().sort((a, b) => b.value - a.value);

    await edit('Holdings', (x) => { const r = fillRows(x, 2, live.map((h) => { const f = fundOf.get(h) || {};
      return [h.s.name, h.s.amc || '', h.row ? D.dict.cat[h.row[6]] : '', h.row ? D.dict.plan[h.row[4]] : '', h.row ? D.dict.option[h.row[5]] : '', h.s.folio || '', h.s.isin || '',
        +h.units.toFixed(3), h.navNow, +h.value.toFixed(2), h.value / P.total, +h.cost.toFixed(2), +(h.value - h.cost).toFixed(2), h.cost ? (h.value - h.cost) / h.cost : null,
        f.ripe ? f.xirr : null, f.ripe ? f.nifty : null, h.ref ? h.ref[11][3] : null, h.ref ? h.ref[11][4] : null, h.ref ? h.ref[11][5] : null, h.ref && h.ref[16][4] ? 'Q' + h.ref[16][4] : '']; }),
      (a, b) => ['Total', '', '', '', '', '', '', null, null, { f: `SUM(J${a}:J${b})` }, { f: `SUM(K${a}:K${b})` }, { f: `SUM(L${a}:L${b})` }, { f: `SUM(M${a}:M${b})` }, { f: `IF(L${b + 1}=0,"",M${b + 1}/L${b + 1})` }, P.xirr, B ? B.benchXirr : null]);
      last.h = r.last; return r.xml; });
    await edit('Growth', (x) => { const rows = []; if (B) B.months.forEach((m, i) => { if (B.portV[i] != null || B.benchV[i] != null) rows.push([serial(m), B.portV[i] != null ? Math.round(B.portV[i]) : null, B.benchV[i] != null ? Math.round(B.benchV[i]) : null, B.invested[i] != null ? Math.round(B.invested[i]) : null]); });
      const r = fillRows(x, 2, rows); last.g = r.last; return r.xml; });
    await edit('Allocation', (x) => { const rows = []; let nAsset = 0;
      const add = (g, f) => d3.rollups(live, (v) => d3.sum(v, (h) => h.value), f).sort((a, b) => b[1] - a[1]).forEach(([k, v]) => { rows.push([g, k, +v.toFixed(2), v / P.total]); if (g === 'Asset class') nAsset++; });
      add('Asset class', (h) => (h.row ? D.dict.group[h.row[7]].split(' | ')[0] : 'Other')); add('Fund house', (h) => h.s.amc || ''); add('Category', (h) => (h.row ? D.dict.cat[h.row[6]] : 'Other')); add('Plan', (h) => (h.row ? D.dict.plan[h.row[4]] : 'Other'));
      const r = fillRows(x, 2, rows); last.a = 1 + nAsset; return r.xml; });
    await edit('Tax', (x) => fillRows(setCells(x, { B3: tv.eqST, B4: tv.eqLT, B5: tv.othLT, B6: tv.slab, D3: tv.taxEqST, D4: tv.taxEqLT, D5: tv.taxOthLT, D6: 'your slab rate' }), 10,
      tv.rows.slice().sort((a, b) => b.h.value - a.h.value).map((r) => [r.h.s.name, r.cls.cls === 'equity' ? 'Equity' : r.cls.cls === 'debt' ? 'Debt' : 'Other (gold, international, hybrid)', +r.st.toFixed(2), +r.lt.toFixed(2), +r.slab.toFixed(2)])).xml);
    await edit('Transactions', (x) => { const rows = [];
      for (const h of P.holdings) for (const t of h.s.txns) rows.push([serial(t.date), h.s.name, h.s.folio || '', ({ SIP: 'SIP', PURCHASE: 'Purchase', REDEMPTION: 'Redemption', SWITCH_IN: 'Switch in', SWITCH_OUT: 'Switch out', STAMP: 'Stamp duty', STT: 'STT', TDS: 'TDS', DIV_PAYOUT: 'Dividend paid', DIV_REINVEST: 'Dividend reinvested', REVERSAL: 'Reversal', BONUS: 'Bonus', MERGE_IN: 'Merger in', MERGE_OUT: 'Merger out' })[t.type] || 'Other', t.desc, t.amount, t.units, t.nav, t.balance]);
      rows.sort((a, b) => a[0] - b[0]);
      return fillRows(x, 2, rows).xml; });
    const ins = [...summary(P, B, tv, funds), ...health(P)].slice(0, 12);
    const word = { green: 'Good', red: 'Act', amber: 'Watch', info: 'Note' };
    const cells = { B3: `Statement to ${fDate(P.casDate)} · valued at NAV of ${fDate(P.asof)}`, B6: Math.round(P.total), D6: Math.round(P.cost), F6: Math.round(P.gain), H6: P.cost ? P.gain / P.cost : null, J6: P.xirr, L6: B ? B.benchXirr : null };
    ins.forEach((f, i) => { cells['B' + (9 + i)] = word[f.level]; cells['C' + (9 + i)] = f.text + (f.items && f.items.length && !(f.items.length === 1 && f.text.includes(f.items[0])) ? ' (' + f.items.join(', ') + ')' : ''); });
    await edit('Portfolio', (x) => {
      x = setCells(x, cells);
      ins.forEach((f, i) => { const r = 9 + i, lines = Math.max(1, Math.ceil(String(cells['C' + r]).length / 125)); x = x.replace(new RegExp(`<row r="${r}"([^>]*)>`), (m0, at) => `<row r="${r}"${at.replace(/\s(ht|customHeight)="[^"]*"/g, '')} ht="${Math.max(22, lines * 13 + 8)}" customHeight="1">`); });
      for (let r = 9 + ins.length; r <= 20; r++) x = x.replace(new RegExp(`<row r="${r}"([^>]*)>`), (m0, at) => `<row r="${r}"${at.replace(/\s(ht|customHeight)="[^"]*"/g, '')} ht="4" customHeight="1">`);
      return x;
    });
    for (const f of Object.keys(zip.files).filter((n) => /^xl\/charts\/chart\d+\.xml$/.test(n))) {
      const s = await zip.file(f).async('string');
      zip.file(f, s.replace(/\$9991\b/g, '$' + Math.max(2, last.h)).replace(/\$9992\b/g, '$' + Math.max(2, last.g || 2)).replace(/\$9993\b/g, '$' + Math.max(2, last.a || 2)));
    }
    const blob = await zip.generateAsync({ type: 'blob', mimeType: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet', compression: 'DEFLATE' });
    const a = document.createElement('a'); a.href = URL.createObjectURL(blob); a.download = `My MF Portfolio (${D.asof}).xlsx`;
    document.body.appendChild(a); a.click(); a.remove(); setTimeout(() => URL.revokeObjectURL(a.href), 4000);
  }

  // ---------------------------------------------------------------- wiring
  const msg = (text, kind) => { const m = $('casmsg'); m.textContent = text; m.className = 'note' + (kind ? ' ' + kind : ''); m.hidden = !text; };
  async function run() {
    const f = $('casfile').files[0], pw = $('caspw').value;
    if (!f) { msg('Choose your CAMS statement (PDF) first.'); return; }
    const btn = $('casgo'); btn.disabled = true; msg('Reading your statement on this device…', 'busy');
    try {
      const buf = new Uint8Array(await f.arrayBuffer());
      let lines, ocr = false;
      try { ({ lines, ocr } = await pdfLines(buf, pw, (t) => msg(t, 'busy'))); }
      catch (e) {
        if (e && e.name === 'PasswordException') { msg(e.code === 2 ? 'That password did not open the file. It is the password you set when requesting the statement from CAMS.' : 'This statement is password protected. Type its password and try again.'); return; }
        if (e && e.message === 'OCR_UNAVAILABLE') { msg('This PDF has pictures of the pages instead of text. Reading them needs a one-time download, which failed. Connect to the internet and try again.', 'warn'); return; }
        throw e;
      }
      try { if (buf.byteLength) buf.fill(0); } catch (e) { /* the PDF reader already took the bytes */ }
      const parsed = lines.join('').replace(/\s/g, '').length < 40 ? null : parseCAS(lines, ocr);
      if (!parsed || !parsed.schemes.length) { msg('No mutual fund holdings were found. Please use the CAMS Consolidated Account Statement (Detailed) PDF.', 'warn'); return; }
      parsed.ocr = ocr;
      if (ocr) parsed.repaired = repairFromBalances(parsed);
      STATE = { parsed };
      STATE.P = analyse(parsed);
      render(STATE.P);
      $('casclear').hidden = false;
      msg('');
    } catch (e) {
      msg('Something went wrong while reading the file (' + (e && e.message ? e.message : e) + ').', 'warn');
    } finally { btn.disabled = false; $('caspw').value = ''; }
  }
  function clear() {
    STATE = null; $('pf').hidden = true; $('casclear').hidden = true;
    $('casfile').value = ''; $('caspw').value = ''; $('dropText').textContent = 'Choose or drop your CAS PDF'; msg('Statement closed and cleared from this page.');
    ['pf-tiles', 'pf-recon', 'pf-sum', 'pf-health', 'pf-hold', 'pf-fundbars', 'pf-bench', 'pf-alloc', 'pf-tax', 'pf-pick'].forEach((id) => $(id).replaceChildren());
  }
  $('casgo').addEventListener('click', run);
  $('caspw').addEventListener('keydown', (e) => { if (e.key === 'Enter') run(); });
  $('casclear').addEventListener('click', clear);
  $('casfile').addEventListener('change', () => { const f = $('casfile').files[0]; $('dropText').textContent = f ? f.name : 'Choose or drop your CAS PDF'; });
  const drop = $('drop');
  ['dragover', 'dragenter'].forEach((ev) => drop.addEventListener(ev, (e) => { e.preventDefault(); drop.classList.add('over'); }));
  ['dragleave', 'drop'].forEach((ev) => drop.addEventListener(ev, () => drop.classList.remove('over')));
  drop.addEventListener('drop', (e) => { e.preventDefault(); if (e.dataTransfer.files[0]) { $('casfile').files = e.dataTransfer.files; $('dropText').textContent = e.dataTransfer.files[0].name; } });
  $('pf-xlsx').addEventListener('click', async () => {
    const btn = $('pf-xlsx'), label = btn.textContent; btn.disabled = true; btn.textContent = 'Preparing…';
    try { await exportXlsx(); } catch (e) { msg('Could not build the Excel file: ' + e.message, 'warn'); } finally { btn.disabled = false; btn.textContent = label; }
  });
  window.MFPORT = {
    refresh() { if (STATE && STATE.parsed) { STATE.P = analyse(STATE.parsed); render(STATE.P); } },
    redraw() { if (STATE && STATE.P) { fundBars($('pf-fundbars'), STATE.funds); growthChart(); } },
    _test: { parseCAS, analyse, xirr, pdfLines, exportXlsx, state: () => STATE },
  };
})();
