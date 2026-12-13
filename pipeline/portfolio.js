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
    const urls = [URL.createObjectURL(new Blob([window.OCR_WORKER_SRC], { type: 'text/javascript' })), URL.createObjectURL(new Blob([core], { type: 'text/javascript' }))];
    let worker;
    try {
      worker = await T.createWorker([{ code: 'eng', data: lang }], 1, { workerPath: urls[0], workerBlobURL: false, corePath: urls[1] + '#tesseract-core.wasm.js', cacheMethod: 'none' });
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
  function health(P) {
    const D = A.D(), out = [], T = P.total || 1, live = P.live;
    const reg = live.filter((h) => h.row && D.dict.plan[h.row[4]] === 'Regular');
    if (reg.length) {
      let yearly = 0; const items = reg.map((h) => { const g = h.row[23]; const c = g != null && g > 0 ? h.value * g : null; if (c) yearly += c; return `${h.s.name}: ${rsShort(h.value)}${c ? ` · about ${rsShort(c)} a year` : ''}`; });
      out.push({ level: 'red', title: `${reg.length} fund${reg.length > 1 ? 's' : ''} in Regular plans`, text: `Regular plans pay a distributor commission. Measured on these schemes' own Direct vs Regular returns, staying in Regular costs ${yearly ? 'about ' + rsShort(yearly) + ' a year' : 'a noticeable amount every year'}. Switching to Direct is a redemption for tax purposes, so check exit loads and capital gains first.`, items });
    }
    const lag = live.filter((h) => h.ref && (h.ref[16][4] === 4 || h.ref[16][5] === 4));
    if (lag.length) out.push({ level: 'red', title: `${lag.length} fund${lag.length > 1 ? 's' : ''} in the bottom quarter of their category`, text: 'Over 3 or 5 years these funds ranked in the bottom 25% of comparable funds. Worth reviewing.', items: lag.map((h) => `${h.s.name}: 3Y quartile ${h.ref[16][4] ? 'Q' + h.ref[16][4] : '–'}, 5Y quartile ${h.ref[16][5] ? 'Q' + h.ref[16][5] : '–'}`) });
    const watch = live.filter((h) => h.ref && h.ref[16][3] === 4 && !(h.ref[16][4] === 4 || h.ref[16][5] === 4));
    if (watch.length) out.push({ level: 'amber', title: `${watch.length} fund${watch.length > 1 ? 's' : ''} slipping over the last year`, text: 'Bottom quarter over 1 year, but not over 3 or 5 years. One weak year is common; keep an eye on it.', items: watch.map((h) => h.s.name) });
    const byCat = d3.group(live.filter((h) => h.row), (h) => D.dict.cat[h.row[6]]);
    const dup = [...byCat].filter(([c, hs]) => new Set(hs.map((h) => h.code)).size >= 2 && !/Liquid|Overnight|Money Market/.test(c));
    if (dup.length) out.push({ level: dup.some(([, hs]) => new Set(hs.map((h) => h.code)).size >= 3) ? 'red' : 'amber', title: 'Several funds doing the same job', text: 'Funds in the same category usually hold many of the same stocks, so more funds adds paperwork without adding much diversification.', items: dup.map(([c, hs]) => `${c}: ${[...new Set(hs.map((h) => h.s.name))].join(', ')}`) });
    const byHouse = d3.rollups(live, (v) => d3.sum(v, (h) => h.value), (h) => h.s.amc || 'Unknown').sort((a, b) => b[1] - a[1]);
    if (byHouse.length && byHouse[0][1] / T > 0.4 && live.length > 1) out.push({ level: 'amber', title: `${Math.round(byHouse[0][1] / T * 100)}% with one fund house`, text: `${byHouse[0][0]} manages a large share of your money. Spreading across fund houses reduces the impact of any one firm's investment style or problems.` });
    const big = live.filter((h) => h.value / T > 0.25 && live.length > 2);
    if (big.length) out.push({ level: 'amber', title: 'One fund is a large part of the portfolio', text: 'A single fund above 25% of the portfolio concentrates risk.', items: big.map((h) => `${h.s.name}: ${Math.round(h.value / T * 100)}%`) });
    const eq = live.filter((h) => h.tax.cls === 'equity');
    const eqV = d3.sum(eq, (h) => h.value);
    const risky = d3.sum(eq.filter((h) => /Small cap|Sectoral/.test(capBucket(h.row, D))), (h) => h.value);
    if (eqV && risky / eqV > 0.3) out.push({ level: 'amber', title: `${Math.round(risky / eqV * 100)}% of equity in small-cap or sectoral/thematic funds`, text: 'These funds can fall much more than the broad market. Make sure this share matches the risk you are comfortable with.' });
    const idcw = live.filter((h) => h.row && /IDCW/.test(D.dict.option[h.row[5]]));
    if (idcw.length) out.push({ level: 'amber', title: `${idcw.length} holding${idcw.length > 1 ? 's' : ''} in an IDCW (dividend) option`, text: 'Payouts are taxed at your slab rate each year and stop the money compounding. A Growth option usually suits long-term goals better.', items: idcw.map((h) => h.s.name) });
    const elss = elssLocks(P);
    if (elss.locked.length) out.push({ level: 'info', title: `ELSS: ${rsShort(elss.lockedValue)} still locked`, text: 'Each ELSS purchase is locked for 3 years from its own date.', items: elss.locked.slice(0, 8).map((l) => `${l.name}: ${rsShort(l.value)} unlocks ${fDate(l.unlock)}`) });
    const un = P.holdings.filter((h) => !h.row && h.units > 0.0005);
    if (un.length) out.push({ level: 'info', title: `${un.length} holding${un.length > 1 ? 's' : ''} not found in today's AMFI list`, text: 'Usually a merged, renamed or closed scheme. These are valued at the NAV printed on your statement.', items: un.map((h) => `${h.s.name} (${h.s.isin || 'no ISIN'})`) });
    if (!out.some((o) => o.level === 'red')) out.unshift({ level: 'green', title: 'No major red flags', text: 'No Regular plans, persistent laggards or heavy duplication found.' });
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

  function benchmark(P) {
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
    const port = months.map(() => 0), cover = months.map(() => true);
    for (const h of P.holdings) {
      if (!h.row || !D.series[h.code]) continue;
      const p = A.path(D.series[h.code]); const last = p[p.length - 1];
      const tx = h.s.txns.slice().sort((a, b) => a.date - b.date);
      let u = h.s.open || 0, k = 0;
      const from = P.parsed.period ? P.parsed.period[0] : null;
      let fromIdx = -1; if (from) months.forEach((mm, i) => { if (mm <= from) fromIdx = i; });
      months.forEach((m, i) => {
        if (i < fromIdx) return;   // nothing is known before the statement starts (same start point as XIRR)
        while (k < tx.length && tx[k].date <= m) { if (tx[k].units) u += tx[k].units; k++; }
        if (u > 0.0005) { if (p[i] == null) cover[i] = false; else port[i] += u * h.row[8] * p[i] / last; }
      });
    }
    const i0 = port.findIndex((v) => v > 0);
    if (i0 < 0) return null;
    // Opening holdings are already inside the starting value, so they count as invested at the start, not as later money in.
    const ext = P.flows.filter((f) => f[3] && f[2] !== 'SWITCH_IN' && f[2] !== 'SWITCH_OUT').map((f) => f.slice())
      .map((f) => (f[2] === 'OPENING' && f[0] > months[i0] ? [months[i0], f[1], f[2], f[3]] : f)).sort((a, b) => a[0] - b[0]);
    let bu = 0, inv = 0, k = 0;
    const pre = ext.filter((f) => f[0] <= months[i0]);
    inv = -d3.sum(pre, (f) => f[1]);
    bu = port[i0] / bp[i0];
    k = pre.length;
    const benchV = months.map(() => null), invested = months.map(() => null), portV = months.map(() => null);
    const bflows = [[months[i0], -port[i0]]];
    for (let i = i0; i < months.length; i++) {
      while (k < ext.length && ext[k][0] <= months[i]) { const f = ext[k]; const l = lvl(bp, f[0]); bu += -f[1] / l; inv += -f[1]; bflows.push([f[0], f[1]]); k++; }
      benchV[i] = bu * bp[i]; invested[i] = inv; portV[i] = cover[i] ? port[i] : null;
    }
    bflows.push([months[months.length - 1], benchV[months.length - 1]]);
    const pfl = [[months[i0], -port[i0]], ...ext.filter((f) => f[0] > months[i0]).map((f) => [f[0], f[1]]), [months[months.length - 1], port[months.length - 1]]];
    return { portV, benchV, invested, benchXirr: xirr(bflows), portXirr: xirr(pfl), start: months[i0], name: bench[3] };
  }

  // ---------------------------------------------------------------- rendering
  function tile(k, v, sub, cls) { const n = el('div', { class: 'n', text: v }); if (cls) n.classList.add(cls); return el('div', { class: 'tile' }, el('div', { class: 'k', text: k }), n, sub ? el('div', { class: 'sub', text: sub }) : null); }
  function barList(title, pairs, total) {
    const box = el('div', { class: 'alloc' }, el('h3', { text: title }));
    for (const [k, v] of pairs) {
      const share = total ? v / total : 0;
      box.append(el('div', { class: 'arow' }, el('span', { class: 'al', text: k }), el('span', { class: 'ab' }, el('i', { style: `width:${Math.max(1, share * 100).toFixed(1)}%` })), el('span', { class: 'av', text: `${(share * 100).toFixed(1)}%` })));
    }
    return box;
  }

  function render(P) {
    const D = A.D();
    const box = $('pf'); box.hidden = false;
    const who = P.parsed.investor ? P.parsed.investor.split(' ')[0] : 'your';
    $('pf-head').textContent = `${P.parsed.investor ? who.charAt(0) + who.slice(1).toLowerCase() + "'s" : 'Your'} portfolio · statement to ${fDate(P.casDate)} · valued at NAV of ${fDate(P.asof)}`;
    const t = $('pf-tiles'); t.replaceChildren(
      tile('Current value', rsShort(P.total), `${P.live.length} holdings`),
      tile('Invested (cost)', rsShort(P.cost)),
      tile('Total gain', rsShort(P.gain), P.cost ? pct(P.gain / P.cost) + ' on cost' : null, P.gain >= 0 ? 'pos' : 'neg'),
      tile('XIRR (annualised)', pct(P.xirr), 'allows for SIP timing', P.xirr >= 0 ? 'pos' : 'neg'),
      tile('Change since statement', rsShort(P.total - P.casValue), P.casValue ? pct((P.total - P.casValue) / P.casValue) : null, P.total - P.casValue >= 0 ? 'pos' : 'neg'),
      tile('Realised gains this FY', rsShort(P.realisedFY.equityLT + P.realisedFY.equityST + P.realisedFY.other), 'from redemptions in the statement'));
    // reconciliation
    const rc = $('pf-recon'); rc.replaceChildren();
    const serious = P.issues.filter((i) => /mismatch|unknown_txn|scheme_without_isin/.test(i.kind));
    const ok = !serious.length && !P.parsed.unread.length;
    rc.append(el('div', { class: 'recon ' + (ok ? 'ok' : 'warn') },
      el('b', { text: ok ? 'Statement read and checked' : 'Statement read, with some differences to check' }),
      el('span', { text: ` · ${P.parsed.schemes.length} schemes, ${P.parsed.counts.txns} transactions. Units × statement NAV ${Math.abs(P.recon.parsedValueAtCasNav - P.casValue) < Math.max(10, 0.002 * P.casValue) ? 'match' : 'do not match'} the statement's value of ${rs(P.casValue)}.` + (P.parsed.ocr ? ` Read from pictures of the pages with text recognition${P.parsed.repaired ? `; ${P.parsed.repaired} figure(s) corrected using the statement's running balances` : ''}.` : '') })));
    if (!ok) { const ul = el('ul', { class: 'issues' }); for (const i of serious.slice(0, 12)) ul.append(el('li', { text: i.text })); if (P.parsed.unread.length) ul.append(el('li', { text: `${P.parsed.unread.length} line(s) looked like transactions but could not be read.` })); rc.append(ul, el('p', { class: 'foot', text: 'Use "Copy diagnostic report" at the bottom to send me the details. It hides your personal information.' })); }
    // allocation
    const al = $('pf-alloc'); al.replaceChildren();
    const T = P.total;
    const roll = (f) => d3.rollups(P.live, (v) => d3.sum(v, (h) => h.value), f).sort((a, b) => b[1] - a[1]);
    al.append(
      barList('Asset class', roll((h) => h.row ? D.dict.group[h.row[7]].split(' | ')[0] : 'Not matched'), T),
      barList('Market cap (equity funds)', roll((h) => capBucket(h.row, D)).filter(([k]) => k !== 'Not equity' && k !== 'Unknown'), d3.sum(P.live.filter((h) => !['Not equity', 'Unknown'].includes(capBucket(h.row, D))), (h) => h.value)),
      barList('Fund house', roll((h) => h.s.amc || 'Unknown'), T),
      barList('Plan type', roll((h) => h.row ? D.dict.plan[h.row[4]] : 'Not matched'), T),
      barList('Category', roll((h) => h.row ? D.dict.cat[h.row[6]] : 'Not matched').slice(0, 10), T));
    renderHoldings(P);
    // health
    const hc = $('pf-health'); hc.replaceChildren();
    for (const h of health(P)) {
      const item = el('div', { class: 'flag ' + h.level }, el('div', { class: 'ft', text: h.title }), el('div', { class: 'fx', text: h.text }));
      if (h.items && h.items.length) { const ul = el('ul'); h.items.forEach((x) => ul.append(el('li', { text: x }))); item.append(ul); }
      hc.append(item);
    }
    // tax
    const tv = taxView(P); STATE.tax = tv;
    const tx = $('pf-tax'); tx.replaceChildren();
    tx.append(el('div', { class: 'tiles' },
      tile('Equity: short-term gains', rsShort(tv.eqST), `taxed at 20% · est. ${rsShort(tv.taxEqST)}`),
      tile('Equity: long-term gains', rsShort(tv.eqLT), `12.5% above ${rsShort(tv.exemptLeft)} still exempt this FY · est. ${rsShort(tv.taxEqLT)}`),
      tile('Other funds: long-term gains', rsShort(tv.othLT), `12.5%, no exemption · est. ${rsShort(tv.taxOthLT)}`),
      tile('Gains taxed at your slab', rsShort(tv.slab), 'debt funds bought from Apr 2023, and short-term non-equity')));
    const tips = el('ul', { class: 'issues' });
    if (tv.exemptLeft > 0 && tv.eqLT > 0) tips.append(el('li', { text: `You can realise up to ${rsShort(Math.min(tv.exemptLeft, tv.eqLT))} of long-term equity gains this financial year without tax (the ₹1.25 lakh yearly exemption${tv.used ? ', after ' + rsShort(tv.used) + ' already used in this statement' : ''}).` }));
    tv.soon.slice(0, 6).forEach((s) => tips.append(el('li', { text: `${s.name}: units bought a year ago become long-term on ${fDate(s.date)}. Selling after that date moves ${rsShort(s.gain)} of gains from 20% to 12.5%.` })));
    if (tv.grand) tips.append(el('li', { text: 'Some equity units were bought before 1 Feb 2018. Their taxable gain may be lower under grandfathering, which this estimate does not apply.' }));
    if (tv.unknown) tips.append(el('li', { text: 'Some units were held before the statement period starts, so their purchase cost and dates are unknown. Request a statement from the first investment date for a complete tax view.' }));
    if (tips.children.length) tx.append(tips);
    const tt = el('table', { class: 'ptable' }, el('thead', null, el('tr', null, ...['Fund', 'Tax type', 'Short-term gain', 'Long-term gain', 'Slab-rate gain'].map((h) => el('th', { text: h })))));
    const tb = el('tbody');
    for (const r of tv.rows.sort((a, b) => b.h.value - a.h.value)) {
      const label = r.cls.cls === 'equity' ? 'Equity' + (r.cls.assumed ? ' (assumed)' : '') : r.cls.cls === 'debt' ? 'Debt' : 'Other (gold, international, hybrid)';
      tb.append(el('tr', null, el('td', { text: r.h.s.name }), el('td', { text: label }), tone(el('td', { text: rs(r.st) }), r.st), tone(el('td', { text: rs(r.lt) }), r.lt), tone(el('td', { text: rs(r.slab) }), r.slab)));
    }
    tt.append(tb); tx.append(el('div', { class: 'scroll' }, tt));
    // benchmark
    const b = benchmark(P); STATE.bench = b;
    const bc = $('pf-bench'); bc.replaceChildren();
    if (b) {
      $('pf-bench-note').textContent = `Since ${fDate(b.start)}: your portfolio ${pct(b.portXirr)} a year vs ${pct(b.benchXirr)} a year if the same money had gone into the Nifty 50 index fund on the same dates.`;
      A.lines(bc, [{ n: 'Your portfolio', v: b.portV, c: '#0B1F3A', w: 2.5 }, { n: 'Same money in Nifty 50 index fund', v: b.benchV, c: '#F5A623', w: 2 }, { n: 'Net invested', v: b.invested, c: '#9AA5B1', w: 1.5, dash: '5 4' }], 320,
        { left: 70, fy: (v) => rsShort(v), ft: (v) => rs(v) });
    } else { $('pf-bench-note').textContent = 'Not enough matched history to draw the comparison.'; }
  }

  function renderHoldings(P) {
    const D = A.D();
    const cols = [
      ['Fund', (h) => h.s.name], ['Folio', (h) => h.s.folio], ['Units', (h) => h.units], ['Value', (h) => h.value], ['Weight', (h) => h.value / P.total],
      ['Invested', (h) => h.cost], ['Gain', (h) => h.value - h.cost], ['XIRR', (h) => h.xirr], ['1Y', (h) => h.ref ? h.ref[11][3] : null], ['3Y', (h) => h.ref ? h.ref[11][4] : null],
      ['5Y', (h) => h.ref ? h.ref[11][5] : null], ['3Y quartile', (h) => h.ref ? h.ref[16][4] : null]];
    const sort = STATE.sort || { i: 3, dir: -1 };
    const data = P.live.slice().sort((a, b) => { const va = cols[sort.i][1](a), vb = cols[sort.i][1](b); if (va == null) return 1; if (vb == null) return -1; return (va > vb ? 1 : va < vb ? -1 : 0) * sort.dir; });
    const table = el('table', { class: 'ptable sortable' });
    const hr = el('tr');
    cols.forEach(([h], i) => hr.append(el('th', { text: h + (sort.i === i ? (sort.dir > 0 ? ' ▲' : ' ▼') : ''), onclick: () => { STATE.sort = { i, dir: sort.i === i ? -sort.dir : (i < 2 ? 1 : -1) }; renderHoldings(P); } })));
    table.append(el('thead', null, hr));
    const tb = el('tbody');
    for (const h of data) {
      const tr = el('tr');
      const name = el('td', { class: 'fn' });
      if (h.row) name.append(el('a', { href: '#', text: h.s.name, onclick: (e) => { e.preventDefault(); A.openFund(h.code); } }));
      else name.append(document.createTextNode(h.s.name + ' (not matched)'));
      const plan = h.row ? D.dict.plan[h.row[4]] : '';
      if (plan === 'Regular') name.append(el('span', { class: 'tag red', text: 'Regular' }));
      tr.append(name, el('td', { text: h.s.folio || '' }), el('td', { text: h.units.toLocaleString('en-IN', { maximumFractionDigits: 3 }) }), el('td', { text: rs(h.value) }),
        el('td', { text: (h.value / P.total * 100).toFixed(1) + '%' }), el('td', { text: rs(h.cost) }), tone(el('td', { text: rs(h.value - h.cost) }), h.value - h.cost),
        tone(el('td', { text: pct(h.xirr) }), h.xirr), tone(el('td', { text: pct(h.ref && h.ref[11][3]) }), h.ref && h.ref[11][3]),
        tone(el('td', { text: pct(h.ref && h.ref[11][4]) }), h.ref && h.ref[11][4]), tone(el('td', { text: pct(h.ref && h.ref[11][5]) }), h.ref && h.ref[11][5]));
      const q = h.ref ? h.ref[16][4] : null;
      const qt = el('td'); if (q) qt.append(el('span', { class: 'q q' + q, text: 'Q' + q })); else qt.textContent = '–';
      tr.append(qt); tb.append(tr);
    }
    table.append(tb);
    $('pf-hold').replaceChildren(el('div', { class: 'scroll' }, table));
  }

  // ---------------------------------------------------------------- Excel export (built in this browser)
  function exportXlsx() {
    const P = STATE && STATE.P; if (!P) return;
    const X = window.XLSX, D = A.D(), wb = X.utils.book_new();
    const sheet = (name, aoa, widths) => { const ws = X.utils.aoa_to_sheet(aoa); ws['!cols'] = widths.map((w) => ({ wch: w })); X.utils.book_append_sheet(wb, ws, name); };
    sheet('Summary', [['My mutual fund portfolio'], ['Statement to', P.casDate ? iso(P.casDate) : ''], ['Valued at NAV of', D.asof], [],
      ['Current value (₹)', +P.total.toFixed(2)], ['Invested, cost (₹)', +P.cost.toFixed(2)], ['Total gain (₹)', +P.gain.toFixed(2)], ['XIRR', P.xirr != null ? +P.xirr.toFixed(4) : ''],
      ['Value on statement (₹)', +P.casValue.toFixed(2)], [], ['Built in your browser from your CAMS statement. Estimates only; not tax or investment advice.']], [34, 22]);
    sheet('Holdings', [['Fund', 'Fund house', 'Folio', 'ISIN', 'AMFI code', 'Category', 'Plan', 'Option', 'Units', 'NAV (₹)', 'Value (₹)', 'Weight', 'Invested (₹)', 'Gain (₹)', 'XIRR', '1Y', '3Y', '5Y', '3Y quartile'],
      ...P.live.map((h) => [h.s.name, h.s.amc || '', h.s.folio || '', h.s.isin || '', h.code || '', h.row ? D.dict.cat[h.row[6]] : '', h.row ? D.dict.plan[h.row[4]] : '', h.row ? D.dict.option[h.row[5]] : '',
        +h.units.toFixed(3), h.navNow, +h.value.toFixed(2), +(h.value / P.total).toFixed(4), +h.cost.toFixed(2), +(h.value - h.cost).toFixed(2), h.xirr != null ? +h.xirr.toFixed(4) : '',
        h.ref ? h.ref[11][3] : '', h.ref ? h.ref[11][4] : '', h.ref ? h.ref[11][5] : '', h.ref && h.ref[16][4] ? 'Q' + h.ref[16][4] : ''])], [48, 26, 16, 14, 10, 28, 9, 12, 12, 11, 14, 8, 14, 14, 8, 8, 8, 8, 10]);
    const txr = [['Date', 'Fund', 'Folio', 'Type', 'Description', 'Amount (₹)', 'Units', 'NAV (₹)', 'Unit balance']];
    for (const h of P.holdings) for (const t of h.s.txns) txr.push([iso(t.date), h.s.name, h.s.folio || '', t.type, t.desc, t.amount, t.units, t.nav, t.balance]);
    sheet('Transactions', txr, [12, 48, 16, 13, 50, 14, 12, 12, 13]);
    sheet('Health check', [['Level', 'Finding', 'Detail', 'Items'], ...health(P).map((h) => [h.level, h.title, h.text, (h.items || []).join('; ')])], [8, 50, 90, 90]);
    const tv = STATE.tax || taxView(P);
    sheet('Tax view', [['Estimate if everything were sold at the latest NAV. Not tax advice.'], [],
      ['Equity short-term gains (₹)', +tv.eqST.toFixed(2), 'Estimated tax at 20%', +tv.taxEqST.toFixed(2)],
      ['Equity long-term gains (₹)', +tv.eqLT.toFixed(2), 'Estimated tax at 12.5% above the remaining ₹1.25 lakh exemption', +tv.taxEqLT.toFixed(2)],
      ['Other funds long-term gains (₹)', +tv.othLT.toFixed(2), 'Estimated tax at 12.5%', +tv.taxOthLT.toFixed(2)],
      ['Gains taxed at your slab (₹)', +tv.slab.toFixed(2), 'Depends on your income tax slab', ''], [],
      ['Fund', 'Tax type', 'Short-term gain (₹)', 'Long-term gain (₹)', 'Slab-rate gain (₹)'],
      ...tv.rows.map((r) => [r.h.s.name, r.cls.cls, +r.st.toFixed(2), +r.lt.toFixed(2), +r.slab.toFixed(2)])], [48, 30, 18, 18, 18]);
    const al = [['Group', 'Name', 'Value (₹)', 'Share']];
    const add = (g, f) => d3.rollups(P.live, (v) => d3.sum(v, (h) => h.value), f).sort((a, b) => b[1] - a[1]).forEach(([k, v]) => al.push([g, k, +v.toFixed(2), +(v / P.total).toFixed(4)]));
    add('Asset class', (h) => h.row ? D.dict.group[h.row[7]].split(' | ')[0] : 'Not matched'); add('Fund house', (h) => h.s.amc || ''); add('Plan', (h) => h.row ? D.dict.plan[h.row[4]] : ''); add('Category', (h) => h.row ? D.dict.cat[h.row[6]] : '');
    sheet('Allocation', al, [14, 40, 14, 8]);
    X.writeFile(wb, `My MF Portfolio (${D.asof}).xlsx`, { compression: true });
  }

  // ---------------------------------------------------------------- diagnostic report (no personal data)
  const KEEP = new Set('purchase redemption switch in out to from sip systematic investment instalment no via internet stamp duty stt paid tds idcw dividend payout reinvestment reinvest bonus merger transfer withdrawal swp stp lateral shift folio pan kyc ok nav on inr rs opening closing unit units balance total cost value market valuation registrar isin advisor direct regular plan growth option date transaction amount price per of the and - cams kfintech consolidated account statement nominee page'.split(' '));
  const mask = (line) => line.split(/(\s+)/).map((w) => {
    if (/^\s+$/.test(w)) return w;
    const bare = w.toLowerCase().replace(/[^a-z]/g, '');
    if (/^\(?[\d,.]+\)?$/.test(w)) return w.replace(/\d/g, '#');
    if (/^\d{2}-[A-Za-z]{3}-\d{4}$/.test(w)) return 'DD-MMM-YYYY';
    if (/^IN[A-Z0-9]{10}$/.test(w)) return w;
    if (bare && KEEP.has(bare)) return w.replace(/\d/g, '#');
    return w.replace(/[A-Za-z]/g, 'x').replace(/\d/g, '#');
  }).join('');
  function layoutSample(lines) {
    const f = Math.max(0, lines.findIndex((l) => /Folio\s*No/i.test(l)));
    const seen = new Set(), shapes = [];
    for (const l of lines) { const k = mask(l).replace(/[#x]+/g, '~'); if (!seen.has(k)) { seen.add(k); shapes.push(l); } }
    return [...lines.slice(0, 20), '·····', ...lines.slice(f, f + 30), '····· one line of each other shape:', ...shapes.filter((l) => !lines.slice(0, 20).includes(l) && !lines.slice(f, f + 30).includes(l)).slice(0, 80)];
  }
  function diagnostic() {
    const P = STATE && STATE.P, parsed = STATE && STATE.parsed;
    if (!parsed) return 'No statement read yet.';
    const L = [`MF Analyzer diagnostic report · data ${A.D().asof}`, `lines ${parsed.counts.lines}, schemes ${parsed.schemes.length}, transactions ${parsed.counts.txns}`, ''];
    const typeCount = {}; parsed.schemes.forEach((s) => s.txns.forEach((t) => { typeCount[t.type] = (typeCount[t.type] || 0) + 1; }));
    L.push('transaction types: ' + Object.entries(typeCount).map(([k, v]) => `${k}=${v}`).join(', '));
    L.push('schemes: ' + parsed.schemes.map((s) => `[${s.isin || 'NO-ISIN'} ${s.rta || '?'} open=${s.open != null} close=${s.close != null} nav=${s.navCas != null} cost=${s.costCas != null} value=${s.valueCas != null} tx=${s.txns.length}]`).join(' '));
    const issues = (P ? P.issues : parsed.issues);
    if (issues.length) { L.push('', 'issues:'); issues.slice(0, 40).forEach((i) => L.push(`- ${i.kind}: ${i.kind === 'unmatched' ? i.text.replace(/^.*\(/, '(') : mask(i.text)}`)); }
    if (parsed.unread.length) { L.push('', 'unread lines (masked):'); parsed.unread.slice(0, 40).forEach((l) => L.push('  ' + mask(l))); }
    const unk = []; parsed.schemes.forEach((s) => s.txns.filter((t) => t.type === 'OTHER').forEach((t) => unk.push(mask(t.desc))));
    if (unk.length) { L.push('', 'unrecognised transaction descriptions (masked):'); [...new Set(unk)].slice(0, 30).forEach((l) => L.push('  ' + l)); }
    if (STATE.sample) { L.push('', 'layout sample (masked):'); STATE.sample.forEach((l) => L.push('  ' + (/^·····/.test(l) ? l : mask(l)))); }
    return L.join('\n');
  }

  // ---------------------------------------------------------------- wiring
  const msg = (text, kind) => { const m = $('casmsg'); m.textContent = text; m.className = 'note' + (kind ? ' ' + kind : ''); m.hidden = !text; };
  async function run(sample) {
    const f = $('casfile').files[0], pw = sample ? 'TEST1234' : $('caspw').value;
    if (!sample && !f) { msg('Choose your CAMS statement (PDF) first.'); return; }
    const btn = $('casgo'); btn.disabled = true; msg(sample ? 'Reading the sample statement…' : 'Reading your statement on this device…', 'busy');
    try {
      const buf = sample ? Uint8Array.from(atob(window.SAMPLE_CAS), (c) => c.charCodeAt(0)) : new Uint8Array(await f.arrayBuffer());
      let lines, ocr = false;
      try { ({ lines, ocr } = await pdfLines(buf, pw, (t) => msg(t, 'busy'))); }
      catch (e) {
        if (e && e.name === 'PasswordException') { msg(e.code === 2 ? 'That password did not open the file. It is the password you set when requesting the statement from CAMS.' : 'This statement is password protected. Type its password and try again.'); return; }
        if (e && e.message === 'OCR_UNAVAILABLE') { msg('This PDF has pictures of the pages instead of text (for example saved with "Print to PDF"). Reading pictures needs a one-time download of the text-recognition engine, which failed. Connect to the internet and try again, or use the original PDF that CAMS emailed you.', 'warn'); return; }
        throw e;
      }
      try { if (buf.byteLength) buf.fill(0); } catch (e) { /* the PDF reader already took the bytes */ }
      if (lines.join('').replace(/\s/g, '').length < 40) {
        STATE = { parsed: { schemes: [], issues: [], unread: [], counts: { lines: lines.length, txns: 0 } }, sample: [] };
        msg('No text could be found in this PDF, even in its page pictures. Please use the original PDF that CAMS emailed you.', 'warn');
        return;
      }
      const parsed = parseCAS(lines, ocr);
      parsed.ocr = ocr;
      if (ocr) parsed.repaired = repairFromBalances(parsed);
      if (!parsed.schemes.length) { STATE = { parsed, sample: layoutSample(lines) }; msg('No mutual fund holdings were found. Is this a CAMS Consolidated Account Statement (Detailed)? You can copy a diagnostic report below to send for checking.', 'warn'); $('pf-diag').hidden = false; return; }
      STATE = { parsed, sample: layoutSample(lines) };
      STATE.P = analyse(parsed);
      render(STATE.P);
      $('pf-diag').hidden = false; $('casclear').hidden = false;
      msg('');
    } catch (e) {
      msg('Something went wrong while reading the file: ' + (e && e.message ? e.message : e) + '. Copy the diagnostic report below and send it for checking.', 'warn');
      $('pf-diag').hidden = false;
    } finally { btn.disabled = false; $('caspw').value = ''; }
  }
  function clear() {
    STATE = null; $('pf').hidden = true; $('casclear').hidden = true; $('pf-diag').hidden = true; $('diagbox').hidden = true; $('diagbox').value = '';
    $('casfile').value = ''; $('caspw').value = ''; $('dropText').textContent = 'Choose or drop your CAS PDF'; msg('Statement closed and cleared from this page.');
    ['pf-tiles', 'pf-recon', 'pf-alloc', 'pf-hold', 'pf-health', 'pf-tax', 'pf-bench'].forEach((id) => $(id).replaceChildren());
  }
  $('casgo').addEventListener('click', () => run(false));
  $('caspw').addEventListener('keydown', (e) => { if (e.key === 'Enter') run(false); });
  $('cassample').addEventListener('click', () => { $('casfile').value = ''; $('dropText').textContent = 'Sample statement (made-up investor)'; run(true); });
  if (!window.SAMPLE_CAS) $('cassample').hidden = true;
  $('casclear').addEventListener('click', clear);
  $('casfile').addEventListener('change', () => { const f = $('casfile').files[0]; $('dropText').textContent = f ? f.name : 'Choose or drop your CAS PDF'; });
  const drop = $('drop');
  ['dragover', 'dragenter'].forEach((ev) => drop.addEventListener(ev, (e) => { e.preventDefault(); drop.classList.add('over'); }));
  ['dragleave', 'drop'].forEach((ev) => drop.addEventListener(ev, () => drop.classList.remove('over')));
  drop.addEventListener('drop', (e) => { e.preventDefault(); if (e.dataTransfer.files[0]) { $('casfile').files = e.dataTransfer.files; $('dropText').textContent = e.dataTransfer.files[0].name; } });
  $('pf-xlsx').addEventListener('click', () => { try { exportXlsx(); } catch (e) { msg('Could not build the Excel file: ' + e.message, 'warn'); } });
  $('pf-diag').addEventListener('click', async () => {
    const t = diagnostic(); const box = $('diagbox'); box.value = t; box.hidden = false; box.select();
    try { await navigator.clipboard.writeText(t); $('pf-diag').textContent = 'Copied. Paste it into the chat'; setTimeout(() => { $('pf-diag').textContent = 'Copy diagnostic report'; }, 3000); } catch (e) { /* the text box stays selected for manual copy */ }
  });
  window.MFPORT = { refresh() { if (STATE && STATE.parsed) { STATE.P = analyse(STATE.parsed); render(STATE.P); } }, redraw() { if (STATE && STATE.P) { const b = STATE.bench; if (b) A.lines($('pf-bench'), [{ n: 'Your portfolio', v: b.portV, c: '#0B1F3A', w: 2.5 }, { n: 'Same money in Nifty 50 index fund', v: b.benchV, c: '#F5A623', w: 2 }, { n: 'Net invested', v: b.invested, c: '#9AA5B1', w: 1.5, dash: '5 4' }], 320, { left: 70, fy: (v) => rsShort(v), ft: (v) => rs(v) }); } },
                   _test: { parseCAS, analyse, xirr, mask, diagnostic, pdfLines, state: () => STATE } };
})();
