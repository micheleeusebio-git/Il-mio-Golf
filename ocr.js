/* Il mio golf: lettura della scorecard dal testo riconosciuto dall'OCR.
   Lavora sulle righe di parole (con posizione) restituite da Tesseract. */
(function (root) {
  "use strict";

  function toNum(t) {
    const s = String(t).replace(/[()\[\]{}.,:;'"`|*_~]/g, "");
    if (/^\d{1,2}$/.test(s)) return parseInt(s, 10);
    return null;
  }
  const norm = s => String(s || "").toLowerCase().normalize("NFD").replace(/[\u0300-\u036f]/g, "").replace(/[^a-z0-9 ]/g, " ").replace(/\s+/g, " ").trim();

  function prepLines(lines) {
    return lines.map(l => {
      const words = l.words.map(w => ({ t: w.t, n: toNum(w.t), x: (w.x0 + w.x1) / 2, y: (w.y0 + w.y1) / 2, h: w.y1 - w.y0 }));
      words.sort((a, b) => a.x - b.x);
      const y = words.length ? words.reduce((a, w) => a + w.y, 0) / words.length : 0;
      const h = words.length ? words.reduce((a, w) => a + w.h, 0) / words.length : 0;
      const label = words.filter(w => w.n == null).map(w => w.t).join(" ");
      return { y, h, words, nums: words.filter(w => w.n != null), label: norm(label) };
    }).filter(l => l.words.length).sort((a, b) => a.y - b.y);
  }

  // Cerca nella riga una sequenza di numeri di buca consecutivi (1-9 o 10-18).
  function holeRun(line, opts) {
    const v = line.nums;
    let best = null;
    for (let i = 0; i < v.length; i++) {
      if (v[i].n < 1 || v[i].n > 18) continue;
      const run = [v[i]];
      for (let j = i + 1; j < v.length; j++) {
        const last = run[run.length - 1];
        if (v[j].n === last.n + 1) run.push(v[j]);
        else if (v[j].n === last.n + 2 && run.length >= 2) run.push(v[j]); // una cifra persa
        else if (v[j].n > last.n + 2 || v[j].n <= last.n) break;
      }
      if (run.length >= 5 && (!best || run.length > best.length)) best = run;
    }
    if (!best) return null;
    // colonne: posizione x per ogni buca. Il passo è la mediana tra buche vicine,
    // senza attraversare la colonna Out tra la 9 e la 10.
    const diffs = [];
    for (let k = 1; k < best.length; k++) {
      const a = best[k - 1], b = best[k];
      if (a.n <= 9 && b.n >= 10) continue;
      diffs.push((b.x - a.x) / (b.n - a.n));
    }
    diffs.sort((p, q) => p - q);
    const step = diffs.length ? diffs[Math.floor(diffs.length / 2)] : 0;
    if (!(step > 0)) return null;
    const W = (opts && opts.width) || 0;
    const nines = [];
    if (best[0].n <= 9) nines.push([1, 9]);
    if (best[best.length - 1].n >= 10) nines.push([10, 18]);
    const cols = [];
    for (const [lo, hi] of nines) {
      const hits = best.filter(w => w.n >= lo && w.n <= hi);
      if (!hits.length) continue;
      for (let n = lo; n <= hi; n++) {
        let x;
        const hit = hits.find(w => w.n === n);
        if (hit) x = hit.x;
        else {
          const prev = hits.filter(w => w.n < n).pop(), next = hits.find(w => w.n > n);
          if (prev && next) x = prev.x + (next.x - prev.x) * (n - prev.n) / (next.n - prev.n);
          else if (prev) x = prev.x + (n - prev.n) * step;
          else x = next.x - (next.n - n) * step;
          if (x < step * 0.35) continue;
          if (W && x > W - step * 0.35) continue;
          if (!W && (n < best[0].n || n > best[best.length - 1].n)) continue;
        }
        cols.push({ n, x });
      }
    }
    return { cols, step };
  }

  const LBL = {
    par: /^(par)\b/,
    putts: /\b(putt|putts|pt)\b/,
    strokes: /\b(colpi|score|punteggio|lordo|gross|strokes|tiri|scr)\b/,
    skip: /\b(hcp|handicap|hdcp|si|index|indice|netto|net|stableford|punti|pts|fairway|fw|gir|green|penal|penalita|yard|yds|metri|dist|distanza|tee)\b/
  };

  function rowValues(line, cols, step) {
    const out = {};
    for (const w of line.nums) {
      let best = null, bd = Infinity;
      for (const c of cols) { const d = Math.abs(c.x - w.x); if (d < bd) { bd = d; best = c; } }
      if (best && bd < step * 0.45 && out[best.n] == null) out[best.n] = w.n;
    }
    return out;
  }

  function parseHorizontal(L, layouts, opts) {
    const holes = {};
    for (let i = 0; i < L.length; i++) {
      const run = holeRun(L[i], opts);
      if (!run) continue;
      const rowH = L[i].h || 20;
      const block = [];
      for (let j = i + 1; j < L.length; j++) {
        if (holeRun(L[j], opts)) break;
        if (L[j].y - L[i].y > rowH * 45) break;
        block.push(L[j]);
      }
      let par = null, strokes = null, putts = null, iPar = -1, iIdx = -1, iStr = -1, iPut = -1, labeled = false;
      // 1) righe con etichetta
      block.forEach((line, k) => {
        const vals = rowValues(line, run.cols, run.step), n = Object.keys(vals).length, lab = line.label;
        if (n < 1) return;
        if (LBL.par.test(lab) && !par) { par = vals; iPar = k; labeled = true; }
        else if (LBL.putts.test(lab) && !putts) { putts = vals; iPut = k; labeled = true; }
        else if (LBL.strokes.test(lab) && !strokes) { strokes = vals; iStr = k; labeled = true; }
      });
      // 2) righe senza etichetta (es. app Garmin): par, indice, poi colpi, simboli, putt
      block.forEach((line, k) => {
        if (k === iPar || k === iPut || k === iStr) return;
        const vals = rowValues(line, run.cols, run.step), arr = Object.values(vals);
        if (arr.length < 4 || LBL.skip.test(line.label)) return;
        const looksIndex = new Set(arr).size >= arr.length - 1 && arr.filter(v => v > 9).length >= 2 && arr.every(v => v <= 18);
        if (!par && iStr < 0 && arr.every(v => v >= 3 && v <= 5)) { par = vals; iPar = k; }
        else if (looksIndex && iIdx < 0 && iStr < 0) iIdx = k;
      });
      const head = Math.max(iPar, iIdx);
      if (iStr < 0 && head >= 0 && block[head + 1]) {
        iStr = head + 1;
        const v = rowValues(block[iStr], run.cols, run.step);
        if (Object.values(v).every(x => x >= 1 && x <= 15)) strokes = v; else strokes = {};
      }
      if (iPut < 0 && iStr >= 0) {
        let symbolsBetween = false;
        for (let k = iStr + 1; k < block.length; k++) {
          const vals = rowValues(block[k], run.cols, run.step), arr = Object.values(vals);
          if (arr.length >= 4 && arr.every(v => v <= 6) && (symbolsBetween || k === block.length - 1 || !block.slice(iStr + 1).some(l => l.nums.length < 3))) { putts = vals; iPut = k; break; }
          if (arr.length < 3) symbolsBetween = true;
        }
      }
      for (const c of run.cols) {
        const h = holes[c.n] || (holes[c.n] = { hole: c.n });
        if (par && par[c.n] != null && par[c.n] >= 3 && par[c.n] <= 6 && h.par == null) h.par = par[c.n];
        if (strokes && strokes[c.n] != null && h.strokes == null) h.strokes = strokes[c.n];
        if (putts && putts[c.n] != null && putts[c.n] <= 6 && h.putts == null) h.putts = putts[c.n];
      }
      if (layouts) {
        const y = k => k >= 0 && block[k] ? block[k].y : null;
        const yS = y(iStr), yP = y(iPut);
        let yFw = null;
        if (iStr >= 0 && iPut > iStr + 1) yFw = block[iStr + 1].y;
        layouts.push({ cols: run.cols, step: run.step, rowH, labeled, y: { head: L[i].y, par: y(iPar), idx: y(iIdx), strokes: yS, fw: yFw, putts: yP } });
      }
    }
    return holes;
  }

  // Una riga per buca: "1  4  5  2" (buca, par, colpi, putt)
  function parseVertical(L) {
    const holes = {};
    let next = null;
    for (const line of L) {
      const v = line.nums.map(w => w.n);
      if (v.length < 3) continue;
      const hole = v[0];
      if (hole < 1 || hole > 18) continue;
      if (next != null && hole !== next && !(hole > next && hole - next <= 2)) continue;
      const rest = v.slice(1);
      const h = { hole };
      if (rest[0] >= 3 && rest[0] <= 5) { h.par = rest[0]; if (rest[1] != null) h.strokes = rest[1]; if (rest[2] != null && rest[2] <= 6) h.putts = rest[2]; }
      else { h.strokes = rest[0]; if (rest[1] != null && rest[1] <= 6) h.putts = rest[1]; }
      holes[hole] = h; next = hole + 1;
    }
    return Object.keys(holes).length >= 6 ? holes : {};
  }

  const MONTHS = { gen: 1, jan: 1, feb: 2, mar: 3, apr: 4, mag: 5, may: 5, giu: 6, jun: 6, lug: 7, jul: 7, ago: 8, aug: 8, set: 9, sep: 9, ott: 10, oct: 10, nov: 11, dic: 12, dec: 12 };
  const pad = n => String(n).padStart(2, "0");
  function findDate(text) {
    const t = text.toLowerCase();
    let m = t.match(/\b(\d{1,2})[\/.\-](\d{1,2})[\/.\-](\d{2,4})\b/);
    if (m) { let y = +m[3]; if (y < 100) y += 2000; const d = +m[1], mo = +m[2]; if (mo >= 1 && mo <= 12 && d >= 1 && d <= 31) return y + "-" + pad(mo) + "-" + pad(d); }
    m = t.match(/\b(\d{1,2})\s+([a-z]{3})[a-z]*\.?\s+(\d{4})\b/);
    if (m && MONTHS[m[2]]) return m[3] + "-" + pad(MONTHS[m[2]]) + "-" + pad(+m[1]);
    m = t.match(/\b([a-z]{3})[a-z]*\.?\s+(\d{1,2}),?\s+(\d{4})\b/);
    if (m && MONTHS[m[1]]) return m[3] + "-" + pad(MONTHS[m[1]]) + "-" + pad(+m[2]);
    return null;
  }
  const GENERIC = new Set(["golf", "club", "country", "circolo", "asd", "a s d", "the", "del", "dei", "di", "de", "le", "la", "il", "course", "s s"]);
  function findCourse(text, known) {
    const t = " " + norm(text) + " ";
    let best = null, bestScore = 0;
    for (const c of known || []) {
      const words = norm(c).split(" ").filter(w => w.length > 2 && !GENERIC.has(w));
      if (!words.length) continue;
      const hit = words.filter(w => t.includes(" " + w + " ")).length;
      const score = hit / words.length;
      if (score >= 0.99 && words.length >= bestScore) { best = c; bestScore = words.length; }
    }
    return best;
  }
  function findTee(text, known) {
    const t = " " + norm(text) + " ";
    for (const k of known || []) { const n = norm(k); if (n && t.includes(" " + n + " ")) return k; }
    return null;
  }

  function parse(lines, opts) {
    opts = opts || {};
    const L = prepLines(lines);
    const text = L.map(l => l.words.map(w => w.t).join(" ")).join("\n");
    const layouts = [];
    let holes = parseHorizontal(L, layouts, opts);
    const count = o => Object.values(o).filter(h => h.strokes != null).length;
    if (count(holes) < 6) { const v = parseVertical(L); if (count(v) > count(holes)) holes = v; }
    const list = Object.values(holes).filter(h => h.strokes != null || h.par != null).sort((a, b) => a.hole - b.hole);
    return {
      date: findDate(text),
      course: findCourse(text, opts.courses),
      tee: findTee(text, opts.tees),
      holes: list,
      layouts,
      text
    };
  }

  // Converte il risultato di Tesseract in righe di parole, spostate in verticale di yOffset.
  function linesFromTesseract(data, yOffset) {
    const out = [];
    for (const b of data.blocks || []) for (const p of b.paragraphs || []) for (const l of p.lines || []) {
      const words = (l.words || []).filter(w => w.text && w.text.trim()).map(w => ({ t: w.text.trim(), x0: w.bbox.x0, x1: w.bbox.x1, y0: w.bbox.y0 + yOffset, y1: w.bbox.y1 + yOffset }));
      if (words.length) out.push({ words });
    }
    return out;
  }

  const api = { parse, linesFromTesseract, findDate };
  if (typeof module !== "undefined" && module.exports) module.exports = api;
  else root.GolfOCR = api;
})(this);
