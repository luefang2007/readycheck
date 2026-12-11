// ReadyCheck charts, in one blue ramp on beige paper. The skeleton is neutral grey; blue is only for
// data, light and thin at the back, navy and heavy for the one thing the chart concludes. Light red
// (rose) picks out what needs attention: wrong answers and the Review side.
// Colours are read from the page's CSS variables (--navy, --rose, …) at render time.
// Every mark is an exact state, move or stopping point of the test in sprt.js.
//
// evidenceSVG(test, path, { width, height, ghosts, outcomes, verdict, fan, compact })
//   test     — from makeTest() in sprt.js
//   path     — evidence values, starting with 0, one more entry per answer
//   outcomes — optional booleans (true = right answer); inferred from the path if absent
//   ghosts   — optional earlier paths (proof page), drawn as thin Sky strands under the path
//   verdict  — optional 'ready' | 'review' | 'borderline'; labels the end of the path
//   fan      — 'predictive': every move the test can still make from the student's state, toned by
//              its exact probability (Laplace's rule from the answers so far);
//              a number m: every move from the start, for a student whose mastery is m
//   compact  — smaller labels and fewer words (quiz sidebar, about 380 × 300)
//
// ocSVG(test, points, { width, height }) — exact chance of a Ready verdict against true mastery.

import { llrAt, forecast, decide } from './sprt.js';

// Fallbacks when the page does not define a variable (or there is no page).
const FALLBACK = {
  paper: '#F4F1EC', navy: '#19254C', royal: '#4B5F9B', china: '#839DC3', sky: '#CAD6E2', dawn: '#E0E6F0',
  tint: '#E9ECF1', axis: '#CFCFCF', ref: '#898C92', ghost: '#BDBCB9', muted: '#777A84', text: '#50566A',
  rose: '#C9705A', 'rose-1': '#F7E4DC',
};

function rgbOf(c) {
  const s = String(c).trim();
  let m = s.match(/^#([0-9a-f]{3})$/i);
  if (m) return [...m[1]].map((h) => parseInt(h + h, 16));
  m = s.match(/^#([0-9a-f]{6})$/i);
  if (m) return [0, 2, 4].map((i) => parseInt(m[1].slice(i, i + 2), 16));
  m = s.match(/^rgba?\(\s*([\d.]+)[\s,]+([\d.]+)[\s,]+([\d.]+)/i);
  if (m) return [m[1], m[2], m[3]].map(Number);
  return null;
}
// a at opacity t over b, as a solid colour
function mix(a, b, t) {
  const A = rgbOf(a);
  const B = rgbOf(b);
  if (!A || !B) return a;
  return `#${A.map((v, i) => Math.round(v * t + B[i] * (1 - t)).toString(16).padStart(2, '0')).join('')}`;
}

function palette() {
  const c = { ...FALLBACK };
  if (typeof document !== 'undefined' && typeof getComputedStyle === 'function') {
    const cs = getComputedStyle(document.documentElement);
    for (const k of Object.keys(FALLBACK)) {
      const v = cs.getPropertyValue(`--${k}`).trim();
      if (v) c[k] = v;
    }
  }
  c.rose1 = c['rose-1'];
  c.tick = c.muted;
  c.china80 = mix(c.china, c.paper, 0.8); // light marks: China at 0.8 on paper
  return c;
}

let P = palette(); // refreshed at the start of every render
const FONT = "Inter, 'Segoe UI', system-ui, sans-serif";
const NAME = { ready: 'READY', review: 'REVIEW', borderline: 'BORDERLINE' };
// Strand tones by probability mass, in fixed bins; lightest drawn first.
const bins = () => [[0.01, P.dawn], [0.05, P.sky], [0.2, P.china], [Infinity, P.royal]];

const f = (v) => v.toFixed(1);
const esc = (s) => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
const signed = (v) => (v >= 0 ? '+' : '−') + Math.abs(v).toFixed(2);
const pctTxt = (p) => {
  const v = p * 100;
  if (v > 0 && v < 1) return '<1%';
  if (v < 100 && v > 99) return '>99%';
  return `${v < 10 ? v.toFixed(1) : Math.round(v)}%`;
};

// ---- text: inline styles, so page CSS such as `.chart text { … }` cannot restyle the labels ----

function charW(ch, bold) {
  if (ch === ' ') return 0.28;
  if ('·.,:;|'.includes(ch)) return 0.3;
  if (/[0-9]/.test(ch)) return 0.57;
  if (/[A-Z]/.test(ch)) return bold ? 0.7 : 0.66;
  if (/[a-z]/.test(ch)) return bold ? 0.57 : 0.53;
  return 0.62;
}
const textW = (s, size, ls = 0, bold = false) =>
  [...s].reduce((a, ch) => a + size * charW(ch, bold), 0) + Math.max(0, s.length - 1) * ls;

function text(s, x, y, { size = 9, fill = P.muted, weight = 400, anchor = 'start', ls = 0, halo = false, rotate = null } = {}) {
  const st = [`font-family:${FONT}`, `font-size:${size}px`, `font-weight:${weight}`, `fill:${fill}`,
    `letter-spacing:${ls}px`, 'font-variant-numeric:tabular-nums'];
  if (halo) st.push(`stroke:${P.paper}`, `stroke-width:${Math.max(4, size * 0.36).toFixed(1)}px`, 'stroke-linejoin:round', 'paint-order:stroke');
  else st.push('stroke:none');
  const at = rotate == null ? `x="${f(x)}" y="${f(y)}"` : `transform="translate(${f(x)} ${f(y)}) rotate(${rotate})"`;
  return `<text ${at} text-anchor="${anchor}" style="${st.join(';')}">${esc(s)}</text>`;
}

// ---- label placement: first candidate that hits nothing, else the one that hits least ----

const box = (x0, y0, x1, y1) => ({ x0, y0, x1, y1 });
const hits = (a, b) => a.x0 < b.x1 && a.x1 > b.x0 && a.y0 < b.y1 && a.y1 > b.y0;
const dotBox = (x, y, r, pad = 1) => box(x - r - pad, y - r - pad, x + r + pad, y + r + pad);

function textBox(s, x, y, size, anchor, ls = 0, bold = false, pad = 2) {
  const w = textW(s, size, ls, bold);
  const left = anchor === 'end' ? x - w : anchor === 'middle' ? x - w / 2 : x;
  return box(left - pad, y - size * 0.74 - pad, left + w + pad, y + size * 0.24 + pad);
}

function lineBoxes(pts, half, step = 3.5) {
  const out = [];
  for (let i = 1; i < pts.length; i++) {
    const [xa, ya] = pts[i - 1];
    const [xb, yb] = pts[i];
    const k = Math.max(1, Math.ceil(Math.hypot(xb - xa, yb - ya) / step));
    for (let j = 0; j <= k; j++) {
      const x = xa + ((xb - xa) * j) / k;
      const y = ya + ((yb - ya) * j) / k;
      out.push(box(x - half, y - half, x + half, y + half));
    }
  }
  return out;
}

// Candidate spots around a mark at (ax, ay) of radius r. Tiers push a label further out (with a leader).
function candidates(ax, ay, r, size, order, tiers = 1) {
  const capH = size * 0.72;
  const d = r + 3.5;
  const out = [];
  for (let k = 0; k < tiers; k++) {
    const up = ay - d - 1 - k * (size + 5);
    const dn = ay + d + capH + 1 + k * (size + 5);
    const spots = {
      n: [ax, up, 'middle'], nw: [ax - 2, up, 'end'], ne: [ax + 2, up, 'start'],
      s: [ax, dn, 'middle'], sw: [ax - 2, dn, 'end'], se: [ax + 2, dn, 'start'],
      w: [ax - d - 2, ay + capH / 2, 'end'], e: [ax + d + 2, ay + capH / 2, 'start'],
    };
    for (const key of order) {
      if (k > 0 && (key === 'w' || key === 'e')) continue;
      const [x, y, anchor] = spots[key];
      out.push({ x, y, anchor, tier: k });
    }
  }
  return out;
}

function place(s, cands, style, obstacles, bounds) {
  const { size, ls = 0, bold = false } = style;
  let best = null;
  for (const c of cands) {
    const b = textBox(s, c.x, c.y, size, c.anchor, ls, bold);
    let cost = 0;
    for (const o of obstacles) if (hits(o, b)) cost += o.w ?? 1;
    if (b.x0 < bounds.x0 || b.x1 > bounds.x1 || b.y0 < bounds.y0 || b.y1 > bounds.y1) cost += 1000;
    if (!best || cost < best.cost) best = { ...c, b, cost };
    if (cost === 0) break;
  }
  return best;
}

// ---- the evidence chart ----

export function evidenceSVG(test, path = [0], opts = {}) {
  const { width = 560, height = 300, ghosts = [], outcomes = null, verdict = null, fan = null, compact = false } = opts;
  P = palette();
  const BINS = bins();
  const t = test;
  const N = t.maxQ;
  const pts0 = path && path.length ? path : [0];

  const fsLab = compact ? 8.5 : 9.3; // boundary and verdict labels
  const fsTick = compact ? 8.5 : 9.5;
  const fsCap = compact ? 7.6 : 8.2; // small-caps axis titles
  const lsLab = compact ? 0.5 : 0.6;
  const lsCap = compact ? 0.7 : 0.9;
  const gut = compact ? 50 : 58; // right gutter for the boundary labels
  const padL = compact ? 18 : 24;
  const padT = compact ? 16 : 20;
  const padB = compact ? 32 : 36;

  const lo = t.B + t.down - 0.1; // lowest evidence the test can reach (one wrong answer past Review)
  const hi = t.A + t.up + 0.1; // highest (one right answer past Ready)
  const x0 = padL;
  const x1 = width - gut;
  const yT = padT;
  const yB = height - padB;
  const yAx = yB + 6;
  const X = (n) => x0 + (n / N) * (x1 - x0);
  const Y = (v) => yT + ((hi - v) / (hi - lo)) * (yB - yT);
  const at = (n, r) => [X(n), Y(llrAt(t, n, r))];

  const n0 = pts0.length - 1;
  const okAt = (i) => (outcomes && outcomes.length > i ? !!outcomes[i] : pts0[i + 1] > pts0[i]);
  let r0 = 0;
  for (let i = 0; i < n0; i++) if (okAt(i)) r0++;

  const out = [];
  const obstacles = [];
  const labels = [];
  const lab = (s, x, y, o) => {
    labels.push(text(s, x, y, o));
    obstacles.push({ ...textBox(s, x, y, o.size, o.anchor || 'start', o.ls || 0, (o.weight || 400) >= 600), w: 5 });
  };
  const last = pts0[n0];
  const aria = `Evidence after ${n0} answer${n0 === 1 ? '' : 's'}: ${signed(last)}. Ready at ${signed(t.A)}, Review at ${signed(t.B)}, Borderline after ${N}.`;
  out.push(`<svg viewBox="0 0 ${width} ${height}" xmlns="http://www.w3.org/2000/svg" role="img" aria-label="${esc(aria)}" font-family="${FONT}">`);

  // skeleton: the 20-question stop, the zero line, the two boundaries, the x axis
  out.push(`<line x1="${f(x1)}" x2="${f(x1)}" y1="${f(yT)}" y2="${f(yAx)}" stroke="${P.axis}" stroke-width="0.8"/>`);
  out.push(`<line x1="${f(x0)}" x2="${f(x1)}" y1="${f(Y(0))}" y2="${f(Y(0))}" stroke="${P.axis}" stroke-width="0.8"/>`);
  for (const v of [t.A, t.B]) {
    out.push(`<line x1="${f(x0)}" x2="${f(width - 3)}" y1="${f(Y(v))}" y2="${f(Y(v))}" stroke="${P.ref}" stroke-width="1" stroke-dasharray="2 5.1"/>`);
  }
  out.push(`<line x1="${f(x0)}" x2="${f(x1)}" y1="${f(yAx)}" y2="${f(yAx)}" stroke="${P.axis}" stroke-width="0.8"/>`);
  for (const n of [0, N / 2, N]) {
    out.push(`<line x1="${f(X(n))}" x2="${f(X(n))}" y1="${f(yAx)}" y2="${f(yAx + 3)}" stroke="${P.tick}" stroke-width="0.8"/>`);
    lab(String(n), X(n), yAx + 3 + fsTick, { size: fsTick, fill: P.tick, anchor: 'middle' });
  }
  lab('QUESTIONS ANSWERED', (x0 + x1) / 2, yAx + 7 + fsTick + fsCap, { size: fsCap, fill: P.muted, anchor: 'middle', ls: lsCap });
  lab('0', x0 - 8, Y(0) + fsTick * 0.36, { size: fsTick, fill: P.tick, anchor: 'end' });
  lab(compact ? 'EVIDENCE' : 'EVIDENCE · LOG-LIKELIHOOD RATIO', Math.max(2, x0 - 14), yT - 8, { size: fsCap, fill: P.muted, ls: lsCap });

  // boundary labels in the gutter: name outside the line, value inside
  const gx = x1 + 9;
  const bold = { size: fsLab, fill: P.navy, weight: 700, ls: lsLab, halo: true };
  const reg = { size: fsLab, fill: P.navy, weight: 400, ls: 0.2, halo: true };
  lab('READY', gx, Y(t.A) - 4, bold);
  lab(signed(t.A), gx, Y(t.A) + fsLab + 2.5, reg);
  lab(signed(t.B), gx, Y(t.B) - 4, { ...reg, fill: P.rose });
  lab('REVIEW', gx, Y(t.B) + fsLab + 2.5, { ...bold, fill: P.rose });
  // the 20-question stop, along its line
  const room = Y(t.B) - fsLab - 8 - (Y(t.A) + fsLab + 6);
  const fsSmall = compact ? 7.6 : 8;
  const stopText = [`${N} · BORDERLINE`, 'BORDERLINE'].find((s) => textW(s, fsSmall, 0.8) + 8 <= room);
  if (stopText) {
    const cy = (Y(t.A) + fsLab + 6 + Y(t.B) - fsLab - 8) / 2;
    labels.push(text(stopText, x1 + 15, cy, { size: fsSmall, fill: P.muted, ls: 0.8, anchor: 'middle', rotate: -90 }));
    const w = textW(stopText, fsSmall, 0.8);
    obstacles.push({ ...box(x1 + 7, cy - w / 2 - 3, x1 + 18, cy + w / 2 + 3), w: 5 });
  }

  // the denominator: every state the test can be in, as a ghost dot
  let layer = new Set([0]);
  const ghostDots = [];
  for (let n = 0; n < N && layer.size; n++) {
    const next = new Set();
    for (const r of layer) {
      const [cx, cy] = at(n, r);
      ghostDots.push(`<circle cx="${f(cx)}" cy="${f(cy)}" r="0.8" fill="${P.ghost}"/>`);
      obstacles.push({ ...dotBox(cx, cy, 0.8, 1.5), w: 0.2 });
      for (const r2 of [r + 1, r]) if (!decide(t, llrAt(t, n + 1, r2), n + 1)) next.add(r2);
    }
    layer = next;
  }
  out.push(ghostDots.join(''));

  // earlier simulated paths (proof page)
  const gp = [];
  const ends = [];
  for (const g of ghosts || []) {
    if (!g || g.length < 2) continue;
    gp.push(`<polyline points="${g.map((v, i) => `${f(X(i))},${f(Y(v))}`).join(' ')}" fill="none" stroke="${P.sky}" stroke-width="0.7" stroke-linejoin="round"/>`);
    ends.push(`<circle cx="${f(X(g.length - 1))}" cy="${f(Y(g[g.length - 1]))}" r="1.3" fill="${P.china80}"/>`);
  }
  out.push(gp.join(''), ends.join(''));

  // the fan: every move the test can still make, toned by its exact probability, then where it stops
  let fc = null;
  if (fan === 'predictive') fc = forecast(t, n0, r0, null, { edges: true });
  else if (typeof fan === 'number' && Number.isFinite(fan)) fc = forecast(t, 0, 0, Math.min(1, Math.max(0, fan)), { edges: true });
  if (fc) {
    const segs = BINS.map(() => []);
    for (const e of fc.edges) {
      const b = BINS.findIndex(([lim]) => e.mass < lim);
      const [xa, ya] = at(e.n, e.r);
      const [xb, yb] = at(e.n + 1, e.r + (e.ok ? 1 : 0));
      segs[b].push(`M${f(xa)} ${f(ya)}L${f(xb)} ${f(yb)}`);
    }
    segs.forEach((s, i) => {
      if (s.length) out.push(`<path d="${s.join('')}" fill="none" stroke="${BINS[i][1]}" stroke-width="0.7" stroke-linecap="round"/>`);
    });
    const stops = fc.stops.filter((s) => s.mass >= 0.002).sort((a, b) => b.mass - a.mass);
    for (const s of stops) {
      const [cx, cy] = at(s.n, s.r);
      const r = 9 * Math.sqrt(s.mass);
      out.push(`<circle cx="${f(cx)}" cy="${f(cy)}" r="${r.toFixed(2)}" fill="${P.china80}" stroke="${P.navy}" stroke-width="0.4" stroke-opacity="0.3"/>`);
      obstacles.push(dotBox(cx, cy, r, 1));
    }
  }

  // the student's path, last and heaviest
  const pts = pts0.map((v, i) => [X(i), Y(v)]);
  if (pts.length > 1) {
    out.push(`<polyline points="${pts.map(([a, b]) => `${f(a)},${f(b)}`).join(' ')}" fill="none" stroke="${P.navy}" stroke-width="2.4" stroke-linejoin="round" stroke-linecap="round"/>`);
    obstacles.push(...lineBoxes(pts, 2.6));
  }
  const ring = (cx, cy, r) => `<circle cx="${f(cx)}" cy="${f(cy)}" r="${(r + 1.7).toFixed(2)}" style="fill:${P.paper}"/>`;
  for (let i = 1; i < pts.length; i++) {
    const [cx, cy] = pts[i];
    if (i === pts.length - 1) continue; // the current point is drawn last
    if (okAt(i - 1)) {
      out.push(ring(cx, cy, 2.6), `<circle cx="${f(cx)}" cy="${f(cy)}" r="2.6" fill="${P.navy}"/>`);
      obstacles.push(dotBox(cx, cy, 2.6, 2));
    } else {
      out.push(ring(cx, cy, 3.9), `<circle cx="${f(cx)}" cy="${f(cy)}" r="3.2" stroke="${P.rose}" stroke-width="1.4" fill="${P.rose1}"/>`);
      obstacles.push(dotBox(cx, cy, 3.9, 2));
    }
  }
  // the current point: navy, or a bigger rose dot when its answer was wrong
  const [ex, ey] = pts[pts.length - 1];
  const endWrong = n0 > 0 && !okAt(n0 - 1);
  const er = endWrong ? 4.4 : 3.9;
  out.push(ring(ex, ey, er), `<circle cx="${f(ex)}" cy="${f(ey)}" r="${er}" fill="${endWrong ? P.rose : P.navy}"/>`);
  obstacles.push(dotBox(ex, ey, er, 2));

  // the verdict, at the end of the path
  if (verdict && NAME[verdict]) {
    const s = `${NAME[verdict]} · ${n0}`;
    const style = { size: fsLab + 0.7, ls: lsLab, bold: true };
    const order = verdict === 'ready' ? ['nw', 'n', 'w', 'ne', 'sw', 'e', 'se', 's']
      : verdict === 'review' ? ['sw', 's', 'w', 'se', 'nw', 'e', 'ne', 'n']
      : ['nw', 'sw', 'w', 'n', 's', 'ne', 'se', 'e'];
    const p = place(s, candidates(ex, ey, er, style.size, order, 3), style, obstacles, box(1, 1, x1 + 6, yAx - 1));
    labels.push(text(s, p.x, p.y, { size: style.size, fill: verdict === 'review' ? P.rose : P.navy, weight: 700, ls: lsLab, anchor: p.anchor, halo: true }));
  }

  out.push(labels.join(''), '</svg>');
  return out.join('');
}

// ---- the operating characteristic ----
// x = true mastery m, 30% to 100%; y = exact chance that the test ends at Ready, forecast(test, 0, 0, m).ready.
// points: [{ label, m, lo, hi, verdict }] — a dot at (m, OC(m)) with a whisker from lo to hi; navy, rose for Review.

export function ocSVG(test, points = [], { width = 1000, height = 280 } = {}) {
  P = palette();
  const t = test;
  const mLo = 0.3;
  const mHi = 1;
  const narrow = width < 640;
  const fsTick = narrow ? 8.8 : 9.5;
  const fsCap = narrow ? 7.8 : 8.2;
  const fsLab = narrow ? 9 : 9.6;
  const padL = 44;
  const padR = 18;
  const padT = 26;
  const padB = 40;
  const x0 = padL;
  const x1 = width - padR;
  const yT = padT;
  const yB = height - padB;
  const yAx = yB + 8;
  const xAx = x0 - 10;
  const clampM = (m) => Math.min(mHi, Math.max(mLo, m));
  const X = (m) => x0 + ((clampM(m) - mLo) / (mHi - mLo)) * (x1 - x0);
  const Y = (p) => yT + (1 - p) * (yB - yT);
  const ocAt = (m) => forecast(t, 0, 0, m).ready;

  const out = [];
  const labels = [];
  const obstacles = [];
  const lab = (s, x, y, o) => {
    labels.push(text(s, x, y, o));
    obstacles.push(textBox(s, x, y, o.size, o.anchor || 'start', o.ls || 0, (o.weight || 400) >= 600));
  };

  const curve = [];
  for (let i = Math.round(mLo * 100); i <= Math.round(mHi * 100); i++) {
    const m = i / 100;
    curve.push([X(m), Y(ocAt(m))]);
  }
  const a0 = ocAt(t.p0);
  const a1 = ocAt(t.p1);
  out.push(`<svg viewBox="0 0 ${width} ${height}" xmlns="http://www.w3.org/2000/svg" role="img" aria-label="${esc(`Chance of a Ready verdict against true mastery: ${pctTxt(a0)} at ${Math.round(t.p0 * 100)}%, ${pctTxt(a1)} at ${Math.round(t.p1 * 100)}%.`)}" font-family="${FONT}">`);

  // skeleton: y axis (0 to 100%), the full-scale line, the x axis with a tick every 10%
  out.push(`<line x1="${f(xAx)}" x2="${f(xAx)}" y1="${f(Y(0))}" y2="${f(Y(1))}" stroke="${P.axis}" stroke-width="0.8"/>`);
  out.push(`<line x1="${f(x0)}" x2="${f(x1)}" y1="${f(Y(1))}" y2="${f(Y(1))}" stroke="${P.axis}" stroke-width="0.8"/>`);
  for (const p of [0, 0.5, 1]) {
    out.push(`<line x1="${f(xAx - 3)}" x2="${f(xAx)}" y1="${f(Y(p))}" y2="${f(Y(p))}" stroke="${P.tick}" stroke-width="0.8"/>`);
    lab(`${Math.round(p * 100)}%`, xAx - 5, Y(p) + fsTick * 0.36, { size: fsTick, fill: P.tick, anchor: 'end' });
  }
  out.push(`<line x1="${f(x0)}" x2="${f(x1)}" y1="${f(yAx)}" y2="${f(yAx)}" stroke="${P.axis}" stroke-width="0.8"/>`);
  for (let i = Math.round(mLo * 10); i <= Math.round(mHi * 10); i++) {
    const m = i / 10;
    out.push(`<line x1="${f(X(m))}" x2="${f(X(m))}" y1="${f(yAx)}" y2="${f(yAx + 3)}" stroke="${P.tick}" stroke-width="0.8"/>`);
  }
  const tickM = [mLo, t.p0, t.p1, mHi].filter((m, i, a) => a.indexOf(m) === i);
  for (const m of tickM) lab(`${Math.round(m * 100)}%`, X(m), yAx + 3 + fsTick, { size: fsTick, fill: P.tick, anchor: 'middle' });
  lab('TRUE MASTERY: CHANCE OF A RIGHT ANSWER', (x0 + x1) / 2, yAx + 7 + fsTick + fsCap, { size: fsCap, fill: P.muted, anchor: 'middle', ls: 0.9 });
  lab('CHANCE OF READY', 2, yT - 14, { size: fsCap, fill: P.muted, ls: 0.9 });

  // reference lines at p0 and p1, labelled at the top with the exact chance of Ready there
  for (const [m, name, a] of [[t.p0, 'p₀', a0], [t.p1, 'p₁', a1]]) {
    const x = X(m);
    out.push(`<line x1="${f(x)}" x2="${f(x)}" y1="${f(yT - 4)}" y2="${f(yAx)}" stroke="${P.ref}" stroke-width="1" stroke-dasharray="2 5.1"/>`);
    const s = `${name} ${Math.round(m * 100)}% · READY ${pctTxt(a)}`;
    const w = textW(s, fsTick, 0.3);
    const right = x + 5 + w <= width - 2;
    lab(s, right ? x + 5 : x - 5, yT - 4, { size: fsTick, fill: P.tick, anchor: right ? 'start' : 'end', ls: 0.3, halo: true });
  }

  // the curve
  out.push(`<polyline points="${curve.map(([a, b]) => `${f(a)},${f(b)}`).join(' ')}" fill="none" stroke="${P.china}" stroke-width="1.35" stroke-linejoin="round" stroke-linecap="round"/>`);
  obstacles.push(...lineBoxes(curve, 1.6, 4));

  // the student's topics: whisker, then dot, then a staggered label
  const pts = (points || [])
    .filter((p) => p && Number.isFinite(p.m))
    .map((p) => ({ ...p, y: Y(ocAt(clampM(p.m))) }))
    .sort((a, b) => a.m - b.m);
  for (const p of pts) {
    const lo = Number.isFinite(p.lo) ? p.lo : p.m;
    const hi = Number.isFinite(p.hi) ? p.hi : p.m;
    const xa = X(Math.min(lo, hi));
    const xb = X(Math.max(lo, hi));
    if (xb - xa > 0.5) {
      out.push(`<path d="M${f(xa)} ${f(p.y)}H${f(xb)}M${f(xa)} ${f(p.y - 2.5)}V${f(p.y + 2.5)}M${f(xb)} ${f(p.y - 2.5)}V${f(p.y + 2.5)}" fill="none" stroke="${p.verdict === 'review' ? P.rose : P.navy}" stroke-width="1"/>`);
      obstacles.push(box(xa - 1, p.y - 3, xb + 1, p.y + 3));
    }
  }
  for (const p of pts) {
    const x = X(p.m);
    out.push(`<circle cx="${f(x)}" cy="${f(p.y)}" r="5.6" style="fill:${P.paper}"/>`, `<circle cx="${f(x)}" cy="${f(p.y)}" r="3.9" fill="${p.verdict === 'review' ? P.rose : P.navy}"/>`);
    obstacles.push(dotBox(x, p.y, 3.9, 2));
  }
  const leaders = [];
  for (const p of pts) {
    const raw = String(p.label ?? '');
    const s = raw.length > 26 ? `${raw.slice(0, 25).trimEnd()}…` : raw;
    if (!s) continue;
    const x = X(p.m);
    const style = { size: fsLab, bold: true };
    const c = place(s, candidates(x, p.y, 3.9, fsLab, ['nw', 'se', 'n', 's', 'ne', 'sw', 'w', 'e'], 5), style, obstacles, box(1, 1, width - 1, yAx - 2));
    if (c.tier > 0) {
      const ty = c.y < p.y ? c.y + 2 : c.y - fsLab * 0.74 - 2;
      const tx = c.anchor === 'end' ? c.x - 3 : c.anchor === 'start' ? c.x + 3 : c.x;
      const dy = ty - p.y;
      const len = Math.hypot(tx - x, dy);
      if (len > 10) leaders.push(`<line x1="${f(x + ((tx - x) * 6) / len)}" y1="${f(p.y + (dy * 6) / len)}" x2="${f(tx)}" y2="${f(ty)}" stroke="${P.ref}" stroke-width="0.8"/>`);
    }
    labels.push(text(s, c.x, c.y, { size: fsLab, fill: P.text, weight: 600, anchor: c.anchor, halo: true }));
    obstacles.push(c.b);
  }

  out.push(leaders.join(''), labels.join(''), '</svg>');
  return out.join('');
}
