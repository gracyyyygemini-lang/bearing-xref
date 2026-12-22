// Extract single-row deep groove ball bearing tables from catalogue text.
// Text files come from:  pdftotext -table <catalogue.pdf> <brand>.txt
// Usage: node extract.js <textDir> <out.json | out.js>
const fs = require('fs');
const path = require('path');
const [, , textDir, outFile] = process.argv;

const SOURCES = [
  { brand: 'SKF', file: 'skf.txt', from: 262, to: 309, kind: 'main' },
  { brand: 'NSK', file: 'nsk.txt', from: 11, to: 23, kind: 'main' },
  { brand: 'NTN', file: 'ntn.txt', from: 109, to: 117, kind: 'main' },
  { brand: 'NSK', file: 'nsk.txt', from: 30, to: 31, kind: 'mini' },
  { brand: 'NTN', file: 'ntn.txt', from: 122, to: 123, kind: 'mini' },
];

const BASE = /^(6\d{1,3}\/\d+(?:[.,]\d+)?|16\d{3}|6\d{2,4})(.*)$/;
const num = (s) => (/^\d+(?:[.,]\d+)?$/.test(s) ? parseFloat(s.replace(',', '.')) : NaN);
const isInt = (s) => /^\d+$/.test(s);

// Bore diameter from the basic number (ISO bore code).
function boreOf(base) {
  if (base.includes('/')) return parseFloat(base.split('/')[1].replace(',', '.'));
  if (base.length === 3) return +base[2];
  const code = +base.slice(-2);
  return code === 0 ? 10 : code === 1 ? 12 : code === 2 ? 15 : code === 3 ? 17 : code * 5;
}

// "4 400 2 470" -> [4400, 2470]. Tokens are integers with space-separated thousands.
function splitTwo(tokens) {
  const group = (a) => (a.length && /^[1-9]\d{0,2}$/.test(a[0]) && a.slice(1).every((x) => /^\d{3}$/.test(x)) ? +a.join('') : NaN);
  const hits = [];
  for (let s = 1; s < tokens.length; s++) {
    const a = group(tokens.slice(0, s));
    const b = group(tokens.slice(s));
    if (a > 0 && b > 0 && a / b > 0.3 && a / b < 5) hits.push([a, b]);
  }
  return hits.length === 1 ? hits[0] : null;
}
const round = (x) => Math.round(x * 1000) / 1000;

const rows = [];
const rejected = [];

function mainTable(src, p, text) {
  const hdr = text.match(/(?:^|\n)\s*(?:d|Bore Diameter)\s+([\d.,]+)\s*(?:[\xAD~-]\s*([\d.,]+))?\s*mm/);
  if (!hdr) return;
  const lo = num(hdr[1]);
  const hi = hdr[2] ? num(hdr[2]) : lo;
  for (const line of text.split('\n')) {
    const t = line.trim().replace(/^((?:\d+\s+)?)1 (\d{3})(?=\s)/, '$11$2').split(/\s+/);
    // first token that looks like a basic number, after at least 4 leading values
    let i = -1;
    for (let k = 4; k < t.length; k++) {
      const m = t[k].replace(/^\*/, '').match(BASE);
      if (!m) continue;
      if (m[1].length === 3 && m[1][2] === '0') continue;
      const d = boreOf(m[1]);
      if (d >= lo && d <= hi) { i = k; break; }
    }
    if (i < 0) continue;
    const lead = t.slice(0, i).map(num);
    if (lead.slice(0, 3).some(isNaN)) continue;
    const k0 = lead[0] < lead[1] ? 1 : 0; // row starts with the d label
    const D = lead[k0];
    const B = lead[k0 + 1];
    const m = t[i].replace(/^\*/, '').match(BASE);
    const base = m[1].replace(',', '.');
    const d = boreOf(base);
    if (!(D > d && B > 0 && B < D - d) || (k0 === 1 && lead[0] !== d)) {
      rejected.push(`${src.brand} p${p}: ${t.slice(0, i + 1).join(' ')}`);
      continue;
    }
    // basic load ratings, in kN
    let C = null, C0 = null;
    if (src.brand === 'SKF') {
      const j = (k) => (/^[1-9]$/.test(t[k]) && /^\d{3}$/.test(t[k + 1]) ? [+(t[k] + t[k + 1]), k + 2] : [lead[k], k + 1]);
      const [c, nx] = j(k0 + 2);
      const [c0] = j(nx);
      if (c > 0 && c0 > 0) { C = c; C0 = c0; }
    } else if (src.brand === 'NSK') {
      const seg = [];
      for (let k = k0 + 3; k < i && isInt(t[k]); k++) seg.push(t[k]);
      const two = splitTwo(seg);
      if (two) { C = round(two[0] / 1000); C0 = round(two[1] / 1000); }
    } else {
      for (const o of [k0 + 3, k0 + 4]) {
        const [cr, c0, cu, f0] = lead.slice(o, o + 4);
        if (f0 >= 9 && f0 <= 19 && cu < c0 && cr > 0) { C = cr; C0 = c0; break; }
      }
    }
    // variants listed on the row
    const variants = [];
    if (src.brand === 'SKF') {
      let cur = m[2];
      const flush = () => { variants.push(cur.trim()); };
      for (const tok of t.slice(i + 1)) {
        if (tok === '\xAD' || tok === '-' || /^\d\)$/.test(tok)) continue;
        const mm = tok.replace(/^\*/, '').match(BASE);
        if (mm && mm[1].replace(',', '.') === base) { flush(); cur = mm[2]; }
        else if (/^[A-Z0-9/]+$/.test(tok) && !/^\d+$/.test(tok)) cur += ' ' + tok;
      }
      flush();
    } else {
      variants.push('');
      if (m[2]) variants.push(m[2]);
      for (const tok of t.slice(i + 1)) {
        if (tok === '--') continue;
        const v = tok.replace(/\(\d\)$/, '');
        if (!/^[A-Z]{1,4}$/.test(v)) break;
        variants.push(v);
      }
    }
    rows.push({ brand: src.brand, base, d, D, B, C, C0, variants, page: p });
  }
}

// Miniature tables (NSK, NTN): one row holds an open width B and a shielded width B1.
function miniTable(src, p, text) {
  for (const line of text.split('\n')) {
    const t = line.trim().split(/\s+/);
    const lead = t.map(num);
    if (lead.slice(0, 3).some(isNaN)) continue;
    const k0 = lead[0] < lead[1] && lead[1] > lead[2] ? 1 : 0;
    const D = lead[k0];
    const B = lead[k0 + 1];
    const B1 = lead[k0 + 2]; // NaN when "--"
    const i = t.findIndex((x, k) => k > k0 + 4 && /^6[02389]\d$/.test(x) && x[2] !== '0' && (t[k - 1] === '000' || t[k - 1] === '--'));
    if (i < 0) continue;
    const base = t[i];
    const d = +base[2];
    if (!(D > d && B > 0 && B < D - d) || (k0 && lead[0] !== d)) continue;
    // walk back from the designation: speeds, then (NTN) f0 and Cu, then C0r and Cr in N
    let k = i - 1;
    while (k > 0 && (t[k] === '--' || isInt(t[k]))) {
      if (t[k] === '--') k--; else if (t[k] === '000' && isInt(t[k - 1])) k -= 2; else break;
    }
    if (src.brand === 'NTN') k -= 2;
    const seg = [];
    while (k > 0 && isInt(t[k]) && seg.length < 4) seg.unshift(t[k--]);
    const two = splitTwo(seg);
    const C = two ? round(two[0] / 1000) : null;
    const C0 = two ? round(two[1] / 1000) : null;
    // capped variants named after the open designation
    const capped = [];
    let cbase = base;
    for (const tok of t.slice(i + 1)) {
      if (tok === '--' || tok === base) continue;
      const w = tok.match(/^(W?6\d\d)Z$/); // NTN: "W685Z" then "ZZ"
      if (w) { cbase = w[1]; continue; }
      const v = tok.replace(/\d$/, '');
      if (!/^(ZZ|ZZS|VV|DD|DDU|LLB|LLU|LLF|SSA)$/.test(v)) break;
      capped.push(v);
    }
    rows.push({ brand: src.brand, base, d, D, B, C, C0, variants: [''], page: p });
    if (capped.length && B1 > 0) rows.push({ brand: src.brand, base: cbase, d, D, B: B1, C, C0, variants: capped, page: p });
  }
}

for (const src of SOURCES) {
  const pages = fs.readFileSync(path.join(textDir, src.file), 'latin1').split('\f');
  for (let p = src.from; p <= src.to; p++) (src.kind === 'main' ? mainTable : miniTable)(src, p, pages[p - 1] || '');
}

// ---------- other bearing types: size and listed designations only ----------
const TYPES = {
  acbb: { re: /^(7[0-4]\d{2}|79\d{2}|7[0239]\/\d{3,4})([A-Z].*)?$/, pages: { SKF: [408, 425], NSK: [37, 55], NTN: [128, 133] } },
  sabb: { re: /^(1[23]\d{2}|2[23]\d{2})([A-Z].*)?$/, pages: { SKF: [452, 459], NSK: [60, 65], NTN: [138, 143] } },
  crb: { re: /^((?:NUP|NU|NJ|NF|N)(?:10|22|23|2|3|4)\d{2})([A-Z].*)?$/, pages: { SKF: [518, 548], NSK: [67, 78], NTN: [147, 157] } },
  trb: { re: /^(30[23]\d{2}|313\d{2}|32[0239]\d{2}|33[0-2]\d{2}|3[023]\d\/\d{2,3})([A-Z].*)?$/, pages: { SKF: [696, 714], NSK: [96, 110], NTN: [165, 180] } },
  srb: { re: /^(213\d{2}|22[23]\d{2}|23[0-29]\d{2}|24[01]\d{2}|2[234]\d\/\d{3,4})([A-Z].*)?$/, pages: { SKF: [794, 816], NSK: [134, 145], NTN: [207, 217] } },
  thr: { re: /^(51[1-4]\d{2})([A-Z].*)?$/, pages: { SKF: [474, 483], NSK: [150, 153], NTN: [226, 227] } },
};
const FILES = { SKF: 'skf.txt', NSK: 'nsk.txt', NTN: 'ntn.txt' };
const clean = (x) => x.replace(/^\*/, '').replace(/^[A-Z0-9]{1,3}-(?=\d)/, '');
const bore2 = (b) => { if (b.includes('/')) return parseFloat(b.split('/')[1]); const c = +b.slice(-2); return c === 0 ? 10 : c === 1 ? 12 : c === 2 ? 15 : c === 3 ? 17 : c * 5; };
const angleOf = (sfx) => (/^AC|^A5/.test(sfx) ? 25 : /^A/.test(sfx) ? 30 : /^B/.test(sfx) ? 40 : /^C/.test(sfx) ? 15 : 30);

// Basic load ratings (kN) for a row of the other bearing types. t = tokens, i = designation index, k = index after the width.
function loadsOf(brand, type, t, i, k, D, B) {
  if (brand === 'SKF') { // kN, decimal comma, right after the width
    const j = (q) => (/^[1-9]$/.test(t[q]) && /^\d{3}$/.test(t[q + 1]) ? [+(t[q] + t[q + 1]), q + 2] : [num(t[q]), q + 1]);
    const [c, nx] = j(k);
    const [c0] = j(nx);
    return c > 0 && c0 > 0 ? [c, c0] : null;
  }
  if (brand === 'NTN') { // kN, read backwards: speeds, (fatigue limit), C0r, Cr
    let q = i - 1;
    // a load is joined with the token before it ("1 030") only if the result is physically possible for this size
    const back = (load) => { if (/^\d{3}$/.test(t[q]) && /^\d{1,2}$/.test(t[q - 1] || '')) { const v = +(t[q - 1] + t[q]); if (!load || v * 1000 / (D * B) < load) { q -= 2; return v; } } return num(t[q--]); };
    back(); back();
    let c, c0;
    if (type !== 'trb') { back(); c0 = back(400); c = back(65); }
    else { // some tapered pages add a fatigue-limit column before the speeds
      const x = back(400);
      let y = back(400);
      if (x < y / 4) { c0 = y; c = back(65); }
      else { if (y >= 1000 && y * 1000 / (D * B) >= 65) y %= 1000; c0 = x; c = y; }
    }
    return c > 0 && c0 > 0 && q >= k - 1 ? [c, c0] : null;
  }
  // NSK: N with space-separated thousands, somewhere after the chamfer columns
  const grp = (a) => (a.length && /^[1-9]\d{0,2}$/.test(a[0]) && a.slice(1).every((x) => /^\d{3}$/.test(x)) ? +a.join('') : NaN);
  for (let s0 = k; s0 < i - 1; s0++) {
    if (!isInt(t[s0])) continue;
    for (let x = s0 + 1; x <= s0 + 3 && x < i; x++) {
      const a = grp(t.slice(s0, x));
      if (!(a >= 1000 && a < 2e7)) continue;
      for (let y = x + 3; y > x; y--) {
        const b = grp(t.slice(x, y));
        if (!(b >= 1000 && b < 2e7 && a / b > 0.2 && a / b < 7)) continue;
        // a chamfer value such as "1" in front of "415 000" must not be read as 1 415 000
        if (x - s0 > 1 && /^[1-9]$/.test(t[s0]) && a / (D * B) > 65 && grp(t.slice(s0 + 1, x)) >= 1000) break;
        return [round(a / 1000), round(b / 1000)];
      }
    }
  }
  return null;
}

function genericTable(brand, type, p, text) {
  const def = TYPES[type];
  const rng = [...text.matchAll(/(?:^|\n|\s{2})(?:d|Bore Diameter)\s+([\d.,]+)\s*(?:[\xAD~-]\s*([\d.,]+))?\s*mm/g)];
  if (!rng.length) return;
  const lo = Math.min(...rng.map((m) => num(m[1])));
  const hi = Math.max(...rng.map((m) => num(m[2] || m[1])));
  for (const line of text.split('\n')) {
    let t = line.trim().replace(/^\d{1,2}\.\d{1,2}\s+(?=\d)/, '').replace(/^((?:\d+\s+)?)1 (\d{3})(?=\s)/, '$11$2').split(/\s+/);
    if (type === 'crb') { // "NU 2307 ECP" -> "NU2307 ECP"
      const j = [];
      for (let k = 0; k < t.length; k++) { if (/^(NUP|NU|NJ|NF|N)$/.test(t[k]) && /^\d{3,4}/.test(t[k + 1] || '')) { j.push(t[k] + t[k + 1]); k++; } else j.push(t[k]); }
      t = j;
    }
    let i = -1, m = null;
    for (let k = 2; k < t.length; k++) {
      const mm = clean(t[k]).match(def.re);
      if (!mm) continue;
      const d = bore2(mm[1]);
      if (d >= lo && d <= hi) { i = k; m = mm; break; }
    }
    if (i < 0) continue;
    const lead = t.slice(0, i).map(num);
    if (lead.slice(0, 2).some(isNaN)) continue;
    const base = m[1];
    const d = bore2(base);
    const k0 = lead[0] < lead[1] ? 1 : 0;
    const D = lead[k0], B = lead[k0 + 1];
    if (!(D > d && B > 0 && B < D) || (k0 === 1 && lead[0] !== d)) { rejected.push(brand + ' ' + type + ' p' + p + ': ' + t.slice(0, i + 1).join(' ')); continue; }
    // designation as printed: base token plus up to two suffix tokens
    let raw = t[i].replace(/^\*/, '');
    if (brand === 'SKF') raw = raw.replace(/^(NUP|NU|NJ|NF|N)(\d)/, '$1 $2');
    if (/^(HR|4T|ET|E|T)$/.test(t[i - 1] || '')) raw = t[i - 1] + ' ' + raw;
    let sfx = m[2] || '';
    for (let k = i + 1; k < Math.min(i + 3, t.length); k++) {
      if (!/^[A-Z][A-Z0-9\/-]{0,9}$/.test(t[k]) || /^(DB|DF|DT|NU|NJ|NUP|N|NF)$/.test(t[k])) break;
      raw += ' ' + t[k];
      if (!sfx) sfx = t[k];
    }
    const sub = type === 'acbb' ? String(angleOf(sfx)) : '';
    const ld = loadsOf(brand, type, t, i, k0 + 2, D, B) || [null, null];
    rows.push({ brand, type, sub, base, d, D, B, C: ld[0], C0: ld[1], variants: [raw], page: p });
    // NTN thrust pages print two tables side by side: 7 columns follow the first designation, then the second table starts
    if (type === 'thr' && brand === 'NTN') {
      for (let k = i + 9; k < t.length; k++) {
        const m2 = clean(t[k]).match(def.re);
        if (!m2) continue;
        const l2 = t.slice(i + 8, k).map(num);
        const q0 = l2[0] < l2[1] ? 1 : 0;
        const d2 = bore2(m2[1]);
        if (l2[q0] > d2 && l2[q0 + 1] > 0 && l2[q0 + 1] < l2[q0] && (!q0 || l2[0] === d2)) { const ld2 = loadsOf(brand, type, t, k, i + 8 + q0 + 2, l2[q0], l2[q0 + 1]) || [null, null]; rows.push({ brand, type, sub: '', base: m2[1], d: d2, D: l2[q0], B: l2[q0 + 1], C: ld2[0], C0: ld2[1], variants: [t[k]], page: p }); }
        else rejected.push(brand + ' thr2 p' + p + ': ' + t.slice(i + 8, k + 1).join(' '));
        break;
      }
    }
  }
}
for (const type of Object.keys(TYPES)) {
  for (const brand of Object.keys(FILES)) {
    const pages = fs.readFileSync(path.join(textDir, FILES[brand]), 'latin1').split('\f');
    const [a, b] = TYPES[type].pages[brand];
    for (let p = a; p <= b; p++) genericTable(brand, type, p, pages[p - 1] || '');
  }
}

// Merge rows: one entry per brand + type + basic number + size.
const merged = new Map();
for (const r of rows) {
  r.type = r.type || 'dgbb'; r.sub = r.sub || '';
  const key = `${r.brand}|${r.type}|${r.sub}|${r.base}|${r.D}|${r.B}`;
  if (!merged.has(key)) merged.set(key, { ...r, variants: [] });
  const e = merged.get(key);
  if (e.C == null && r.C != null) { e.C = r.C; e.C0 = r.C0; }
  for (const v of r.variants) if (!e.variants.includes(v) && e.variants.length < 8) e.variants.push(v);
}
// A basic number has one size (outside the miniature deep groove tables): drop minority readings.
const votes = {};
for (const e of merged.values()) { if (e.type === 'dgbb') continue; const v = (votes[e.type + e.base] = votes[e.type + e.base] || {}); const k = e.D + 'x' + e.B; v[k] = (v[k] || 0) + 1; }
for (const [key, e] of merged) { if (e.type === 'dgbb') continue; const v = votes[e.type + e.base]; const best = Object.keys(v).sort((x, y) => v[y] - v[x])[0]; if (e.D + 'x' + e.B !== best) merged.delete(key); }
// ---------- extra brands: any catalogue text, checked against the size table built above ----------
// Usage: node extract.js <textDir> <out> [extraTextDir]   (files named <brand>[-part].txt)
// A row is accepted only if its basic number is already known and the row shows the same outside
// diameter and width, so no page ranges are needed and misread lines are dropped.
const BRAND_NAMES = { cu: 'C&U', kinex: 'KINEX', craft: 'Craft', fag: 'FAG', ina: 'INA', timken: 'Timken', nachi: 'NACHI', koyo: 'Koyo', jtekt: 'Koyo', zwz: 'ZWZ', lyc: 'LYC', hrb: 'HRB', snr: 'SNR', zkl: 'ZKL', kbc: 'KBC', urb: 'URB', fbj: 'FBJ', tpi: 'TPI', rhp: 'RHP' };
const extraDir = process.argv[4];
if (extraDir && fs.existsSync(extraDir)) {
  const known = {}; // type|base -> [{d, D, B}]
  for (const e of merged.values()) {
    const list = (known[e.type + '|' + e.base] = known[e.type + '|' + e.base] || []);
    if (!list.some((s) => s.D === e.D && s.B === e.B)) list.push({ d: e.d, D: e.D, B: e.B });
  }
  // load ratings of the three core brands, used only to recognise the load columns of other catalogues
  const refL = {};
  for (const e of merged.values()) if (e.C && e.C0) (refL[e.type + '|' + e.d + '|' + e.D + '|' + e.B] = refL[e.type + '|' + e.d + '|' + e.D + '|' + e.B] || []).push([e.C, e.C0]);
  const med = (a) => a.slice().sort((x, y) => x - y)[Math.floor(a.length / 2)];
  const readLoads = (t, r, dims) => {
    const c = [];
    for (let a = 0; a < t.length; a++) {
      const x = t[a].replace(',', '.');
      if (/^\d+(\.\d+)?$/.test(x) && !dims.includes(+x)) c.push({ a, end: a, v: +x });
      if (/^\d{1,3}$/.test(t[a]) && /^\d{3}$/.test(t[a + 1] || '')) c.push({ a, end: a + 1, v: +(t[a] + t[a + 1]) });
    }
    for (const sc of [1, 0.001]) for (const p of c) {
      const C = p.v * sc;
      if (C < r[0] * 0.6 || C > r[0] * 1.5) continue;
      for (const q of c) { const C0 = q.v * sc; if (q.a === p.end + 1 && C0 >= r[1] * 0.6 && C0 <= r[1] * 1.5) return [round(C), round(C0)]; }
    }
    return null;
  };
  const loose = (re) => new RegExp(re.source.replace('([A-Z].*)?$', '(?!\\d)(.*)$'));
  const XT = { dgbb: /^(6\d{1,3}\/\d+(?:\.\d+)?|16\d{3}|6\d{2,4})(?!\d)(.*)$/ };
  for (const ty of Object.keys(TYPES)) XT[ty] = loose(TYPES[ty].re);
  const cleanX = (x) => x.replace(/^\*/, '').replace(/^[A-Z0-9]{1,3}-(?=\d)/, '').replace(/^[A-Z]{1,2}(?=3[0-3]\d{3})/, '');
  const stats = {};
  for (const file of fs.readdirSync(extraDir).filter((f) => f.endsWith('.txt')).sort()) {
    const pre = file.split(/[-.]/)[0];
    if (/^(skf|nsk|ntn)$/.test(pre)) continue;
    const brand = BRAND_NAMES[pre] || pre.toUpperCase();
    const pages = fs.readFileSync(path.join(extraDir, file), 'latin1').split('\f');
    pages.forEach((text, pi) => {
      for (const line of text.split('\n')) {
        let t = line.trim().split(/\s+/);
        if (t.length < 3) continue;
        const j = [];
        for (let k = 0; k < t.length; k++) { if (/^(NUP|NU|NJ|NF|N)$/.test(t[k]) && /^\d{3,4}/.test(t[k + 1] || '')) { j.push(t[k] + t[k + 1]); k++; } else j.push(t[k]); }
        t = j;
        const nums = t.map((x) => num(x.replace(/^(\d+)[.,]0+$/, '$1')));
        const seen = new Set();
        for (let k = 0; k < t.length; k++) {
          for (const type of Object.keys(XT)) {
            const m = cleanX(t[k]).match(XT[type]);
            if (!m) continue;
            const sizes = known[type + '|' + m[1]];
            if (!sizes) continue;
            const hit = sizes.find((s) => nums.some((v, a) => a !== k && v === s.D && nums.slice(a + 1, a + 3).some((w, b) => a + 1 + b !== k && w === s.B)));
            if (!hit) continue;
            let raw = t[k].replace(/^\*+|\*+$/g, '');
            if (brand === 'Timken' && type === 'trb') raw = raw.replace(/^[XY](AA)?(?=\d)/, ''); // cone / cup numbers -> assembly number
            let sfx = m[2] || '';
            // suffix codes printed in their own columns after the number
            const extra = [];
            for (let q = k + 1; q < Math.min(k + 7, t.length); q++) {
              const x = t[q].replace(/\*+$/, '');
              if (!/^-?\d?[A-Z][A-Z0-9]{0,5}$/.test(x) || /\d{3}/.test(x) || (type === 'trb' && /^\d[A-Z]{2}$/.test(x)) || /^(HJ|H|AH|AHX|OH|SP|DB|DF|DT|NU|NJ|NUP|N|NF)\d*$/.test(x)) break;
              extra.push(x);
            }
            const alts = [];
            if (type === 'dgbb') { for (const x of extra) alts.push(raw + (/^\d/.test(x) ? '-' : '') + x); } // each column is its own version
            else if (extra.length) { raw += ' ' + extra.slice(0, 2).join(' '); if (!sfx) sfx = extra[0]; }
            const sub = type === 'acbb' ? String(angleOf(sfx.replace(/^[-\/]/, ''))) : '';
            const key = brand + '|' + type + '|' + sub + '|' + m[1] + '|' + hit.D + '|' + hit.B;
            seen.add(key + raw);
            if (!merged.has(key)) merged.set(key, { brand, type, sub, base: m[1], d: hit.d, D: hit.D, B: hit.B, C: null, C0: null, variants: [], page: pi + 1, file });
            const e = merged.get(key);
            const rl = refL[type + '|' + hit.d + '|' + hit.D + '|' + hit.B];
            if (e.C == null && rl && type === 'dgbb') { const got = readLoads(t, [med(rl.map((x) => x[0])), med(rl.map((x) => x[1]))], [hit.d, hit.D, hit.B]); if (got) { e.C = got[0]; e.C0 = got[1]; } }
            for (const v of [raw, ...alts]) if (!e.variants.includes(v) && e.variants.length < 14) e.variants.push(v);
            stats[brand + ' ' + type] = (stats[brand + ' ' + type] || 0) + 1;
            break;
          }
        }
      }
    });
  }
  console.log('extra brands (rows accepted):', JSON.stringify(stats));
}
const out = [...merged.values()].sort((a, b) => a.d - b.d || a.D - b.D || a.B - b.B);
if (outFile.endsWith('.js')) {
  const packed = out.map((e) => [e.brand, e.base, e.d, e.D, e.B, e.variants, e.page, e.C, e.C0, e.type, e.sub]);
  fs.writeFileSync(outFile, '// Generated by build/extract.js from the catalogues of each maker. Do not edit by hand.\nwindow.BEARINGS=' + JSON.stringify(packed) + ';\n');
} else fs.writeFileSync(outFile, JSON.stringify(out));

// Report per type
for (const ty of ['dgbb', ...Object.keys(TYPES)]) {
  const es = out.filter((e) => e.type === ty);
  const cnt = {}; for (const e of es) cnt[e.brand] = (cnt[e.brand] || 0) + 1;
  const sz = {}; for (const e of es) (sz[e.base.replace(/^(NUP|NU|NJ|NF|N)/, '')] = sz[e.base.replace(/^(NUP|NU|NJ|NF|N)/, '')] || new Set()).add(e.d + 'x' + e.D + 'x' + e.B);
  const bad = Object.entries(sz).filter(([, x]) => x.size > 1);
  const g = {}; for (const e of es) (g[e.sub + '|' + e.d + 'x' + e.D + 'x' + e.B] = g[e.sub + '|' + e.d + 'x' + e.D + 'x' + e.B] || new Set()).add(e.brand);
  const gv = Object.values(g);
  const gl = {}; for (const e of es) if (e.C) (gl[e.sub + '|' + e.d + 'x' + e.D + 'x' + e.B] = gl[e.sub + '|' + e.d + 'x' + e.D + 'x' + e.B] || []).push(e);
  const far = Object.values(gl).filter((g2) => Math.max(...g2.map((e) => e.C)) / Math.min(...g2.map((e) => e.C)) > 1.6);
  console.log('   loads missing', es.filter((e) => !e.C).length, 'of', es.length, '| sizes with >60% spread', far.length, far.slice(0, 4).map((g2) => g2.map((e) => e.brand + ' ' + e.base + '=' + e.C).join('/')).join('  '));
  console.log(ty, JSON.stringify(cnt), 'sizes', gv.length, '3-brand', gv.filter((x) => x.size === 3).length, '2-brand', gv.filter((x) => x.size === 2).length, 'size conflicts', bad.length, bad.slice(0, 6).map(([b, x]) => b + ':' + [...x].join('/')).join('  '));
}
// Report
const byBrand = {};
for (const e of out) byBrand[e.brand] = (byBrand[e.brand] || 0) + 1;
console.log('entries', byBrand, 'rejected', rejected.length, 'no load rating', out.filter((e) => e.C == null).length);
rejected.slice(0, 15).forEach((r) => console.log('  REJ', r));
const sizes = {};
for (const e of out) (sizes[e.base] = sizes[e.base] || new Set()).add(`${e.d}x${e.D}x${e.B}`);
const conflicts = Object.entries(sizes).filter(([, s]) => s.size > 1);
console.log('basic numbers with more than one size', conflicts.length);
conflicts.slice(0, 20).forEach(([b, s]) => console.log('  ', b, [...s].join(' | ')));
const groups = {};
for (const e of out) (groups[`${e.d}x${e.D}x${e.B}`] = groups[`${e.d}x${e.D}x${e.B}`] || []).push(e);
const n = Object.values(groups);
const nb = (g) => new Set(g.map((e) => e.brand)).size;
console.log('sizes', n.length, 'in all 3 brands', n.filter((g) => nb(g) === 3).length, 'in 2', n.filter((g) => nb(g) === 2).length);
// load ratings that differ a lot between brands for the same size
const odd = n.filter((g) => { const c = g.map((e) => e.C).filter(Boolean); return c.length > 1 && Math.max(...c) / Math.min(...c) > 1.6; });
console.log('sizes where C differs by more than 60%', odd.length);
odd.slice(0, 12).forEach((g) => console.log('  ', g.map((e) => `${e.brand} ${e.base} C=${e.C}`).join(' | ')));
