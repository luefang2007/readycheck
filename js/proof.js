// ReadyCheck · "Why trust it" (proof.html)
//
// Every number on this page is computed here from js/sprt.js; none is typed in by hand.
// Exact reference values (dynamic programming over every answer sequence, same test):
//   m = 0.6: Ready 0.036, Review 0.911, Borderline 0.054, 7.7 questions on average.
//   mean questions: m 0.4 → 4.1, 0.5 → 5.5, 0.6 → 7.7, 0.7 → 10.5, 0.8 → 12.6, 0.9 → 11.5, 0.95 → 9.8, 1.0 → 8.0.
// The simulated values drawn below (20,000 seeded students per point) land close to these;
// exact() recomputes them on the page as a cross-check.

import { makeTest, update, decide, stepsTo, rng, simulate, passChance, fixedEquivalent } from './sprt.js';

const T = makeTest();
const RUNS = 20000;
const QUIZ = { n: 5, k: 4 };                 // the practice quiz in the headline
const FIX = fixedEquivalent(T);              // shortest fixed test with the same guarantees (17, pass at 14)
const GRID = Array.from({ length: 29 }, (_, i) => (300 + 25 * i) / 1000); // 30% … 100% in 2.5-point steps

// ---------- small helpers
const $ = (sel) => document.querySelector(sel);
const clamp = (v, lo, hi) => Math.min(hi, Math.max(lo, v));
const near = (a, b) => Math.abs(a - b) < 1e-9;
const pct = (x, d = 1) => `${(100 * x).toFixed(d)}%`;
const sgn = (x, d = 2) => `${x < 0 ? '−' : '+'}${Math.abs(x).toFixed(d)}`;
const short = (x) => String(+x.toFixed(4)); // 0.09999999999999998 → "0.1"
const esc = (s) => String(s).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const nextFrame = () => new Promise((r) => requestAnimationFrame(() => setTimeout(r, 0)));
const f1 = (v) => (Math.round(v * 10) / 10).toString();
const NAMES = { ready: 'Ready', review: 'Review', borderline: 'Borderline' };

// Exact verdict chances and mean length, by dynamic programming over (questions asked, right answers).
function exact(t, m) {
  const out = { m, ready: 0, review: 0, borderline: 0, meanQ: 0 };
  let alive = new Map([[0, 1]]); // right answers so far → probability, among students still being tested
  for (let n = 1; n <= t.maxQ && alive.size; n++) {
    const next = new Map();
    for (const [r, pr] of alive) {
      for (const ok of [true, false]) {
        const q = pr * (ok ? m : 1 - m);
        if (!q) continue;
        const r2 = r + (ok ? 1 : 0);
        const v = decide(t, r2 * t.up + (n - r2) * t.down, n);
        if (v) { out[v] += q; out.meanQ += q * n; } else next.set(r2, (next.get(r2) || 0) + q);
      }
    }
    alive = next;
  }
  return out;
}

// ---------- evidence chart for the widget
// evidenceSVG comes from js/charts.js (shared with the quiz page). If that module is missing or
// has no evidenceSVG, this stand-in with the same signature keeps the page working.
let evidenceSVG = standInEvidenceSVG;
async function loadCharts() {
  try {
    const mod = await import('./charts.js');
    if (typeof mod.evidenceSVG === 'function') evidenceSVG = mod.evidenceSVG;
  } catch {
    /* keep the stand-in */
  }
}

function standInEvidenceSVG(t, path, { width = 640, height = 340, ghosts = [], outcomes = [], verdict = null } = {}) {
  const p = { t: 14, r: 92, b: 40, l: 40 };
  const hi = t.A + t.up;
  const lo = t.B + t.down;
  const iw = width - p.l - p.r;
  const ih = height - p.t - p.b;
  const X = (n) => p.l + (n / t.maxQ) * iw;
  const Y = (v) => p.t + ((hi - v) / (hi - lo)) * ih;
  const d = (ys) => ys.map((v, i) => `${i ? 'L' : 'M'}${f1(X(i))},${f1(Y(v))}`).join('');
  const yb = p.t + ih;
  let s = '';
  s += `<rect class="ev-ready" x="${p.l}" y="${p.t}" width="${f1(iw)}" height="${f1(Y(t.A) - p.t)}"/>`;
  s += `<rect class="ev-review" x="${p.l}" y="${f1(Y(t.B))}" width="${f1(iw)}" height="${f1(yb - Y(t.B))}"/>`;
  s += `<line class="ev-zero" x1="${p.l}" x2="${f1(p.l + iw)}" y1="${f1(Y(0))}" y2="${f1(Y(0))}"/>`;
  s += `<line class="axis" x1="${p.l}" x2="${f1(p.l + iw)}" y1="${f1(yb)}" y2="${f1(yb)}"/>`;
  for (let n = 0; n <= t.maxQ; n += 5) {
    s += `<line class="axis" x1="${f1(X(n))}" x2="${f1(X(n))}" y1="${f1(yb)}" y2="${f1(yb + 5)}"/>`;
    s += `<text class="tick" x="${f1(X(n))}" y="${f1(yb + 19)}" text-anchor="middle">${n}</text>`;
  }
  s += `<text class="ax-title" x="${f1(p.l + iw)}" y="${f1(yb + 36)}" text-anchor="end">questions answered</text>`;
  s += `<text class="tick" x="${p.l - 8}" y="${f1(Y(0) + 4)}" text-anchor="end">0</text>`;
  s += `<text class="ev-lab ready" x="${f1(p.l + iw + 10)}" y="${f1(Y(t.A) + 4)}">READY ${esc(sgn(t.A))}</text>`;
  s += `<text class="ev-lab review" x="${f1(p.l + iw + 10)}" y="${f1(Y(t.B) + 4)}">REVIEW ${esc(sgn(t.B))}</text>`;
  for (const g of ghosts) s += `<path class="ev-ghost" d="${d(g)}"/>`;
  if (path.length > 1) s += `<path class="ev-path" d="${d(path)}"/>`;
  outcomes.forEach((ok, i) => {
    s += `<circle class="${ok ? 'ev-right' : 'ev-wrong'}" cx="${f1(X(i + 1))}" cy="${f1(Y(path[i + 1]))}" r="3.2"/>`;
  });
  if (verdict) {
    const n = path.length - 1;
    s += `<text class="lab" x="${f1(X(n) + 8)}" y="${f1(Y(path[n]) + 4)}">${NAMES[verdict]}</text>`;
  }
  return `<svg viewBox="0 0 ${width} ${height}" width="${width}" height="${height}" role="img" aria-label="Evidence after each answer">${s}</svg>`;
}

// ---------- tiny SVG line-chart kit for charts 1 and 2
function frame(el, [x0, x1], [y0, y1], heightOf, pad = {}) {
  const W = Math.max(300, Math.floor(el.clientWidth || 720));
  const H = Math.round(heightOf(W));
  const p = { t: 34, r: 24, b: 56, l: 48, ...pad };
  const iw = W - p.l - p.r;
  const ih = H - p.t - p.b;
  return {
    W, H, p, iw, ih, yb: p.t + ih, xr: p.l + iw,
    X: (v) => p.l + ((v - x0) / (x1 - x0)) * iw,
    Y: (v) => p.t + ih - ((v - y0) / (y1 - y0)) * ih,
  };
}
const pathD = (f, pts) => pts.map(([a, b], i) => `${i ? 'L' : 'M'}${f1(f.X(a))},${f1(f.Y(b))}`).join('');
const txt = (x, y, s, cls, anchor = 'start') =>
  `<text x="${f1(x)}" y="${f1(y)}" class="${cls}" text-anchor="${anchor}">${esc(s)}</text>`;
const txtLines = (x, y, lines, cls, anchor = 'start', lh = 15) =>
  `<text x="${f1(x)}" y="${f1(y)}" class="${cls}" text-anchor="${anchor}">${lines
    .map((s, i) => `<tspan x="${f1(x)}" dy="${i ? lh : 0}">${esc(s)}</tspan>`)
    .join('')}</text>`;
const dot = (x, y, r, cls) => `<circle cx="${f1(x)}" cy="${f1(y)}" r="${r}" class="${cls}"/>`;
const hline = (f, v, cls) => `<line x1="${f.p.l}" x2="${f1(f.xr)}" y1="${f1(f.Y(v))}" y2="${f1(f.Y(v))}" class="${cls}"/>`;
const svgOf = (f, body, label) =>
  `<svg viewBox="0 0 ${f.W} ${f.H}" width="${f.W}" height="${f.H}" role="img" aria-label="${esc(label)}">${body}</svg>`;
const textW = (s, px = 13) => s.length * px * 0.56; // rough width, to keep labels inside the frame

function axes(f, { xTicks, yTicks, xFmt, yFmt, xTitle, yTitle }) {
  let s = '';
  for (const v of yTicks) s += hline(f, v, 'grid') + txt(f.p.l - 10, f.Y(v) + 4, yFmt(v), 'tick', 'end');
  s += `<line x1="${f.p.l}" x2="${f1(f.xr)}" y1="${f1(f.yb)}" y2="${f1(f.yb)}" class="axis"/>`;
  for (const v of xTicks) {
    const x = f.X(v);
    s += `<line x1="${f1(x)}" x2="${f1(x)}" y1="${f1(f.yb)}" y2="${f1(f.yb + 5)}" class="axis"/>`;
    s += txt(x, f.yb + 20, xFmt(v), 'tick', 'middle');
  }
  if (xTitle) s += txt(f.xr, f.yb + 42, xTitle, 'ax-title', 'end');
  if (yTitle) s += txt(f.p.l, f.p.t - 16, yTitle, 'ax-title', 'start');
  return s;
}
const MASTERY_TICKS = [0.3, 0.4, 0.5, 0.6, 0.7, 0.8, 0.9, 1];
const MASTERY_TITLE = 'true mastery: chance of getting a fresh question right';

// Chart 1 · how often each method says Ready
function drawReady(el, sims) {
  const f = frame(el, [0.3, 1], [0, 1], (w) => clamp(w * 0.5, 320, 470));
  const narrow = f.W < 600;
  const fine = Array.from({ length: 141 }, (_, i) => 0.3 + i * 0.005);
  const quiz = (m) => passChance(QUIZ.n, QUIZ.k, m);
  const fix = (m) => passChance(FIX.n, FIX.k, m);
  const at = (m) => sims.find((r) => near(r.m, m));
  const r0 = at(T.p0);
  const r1 = at(T.p1);
  let s = '';

  // who should hear what
  s += `<rect class="zone-review" x="${f1(f.X(0.3))}" y="${f.p.t}" width="${f1(f.X(T.p0) - f.X(0.3))}" height="${f1(f.ih)}"/>`;
  s += `<rect class="zone-ready" x="${f1(f.X(T.p1))}" y="${f.p.t}" width="${f1(f.X(1) - f.X(T.p1))}" height="${f1(f.ih)}"/>`;
  s += axes(f, {
    xTicks: MASTERY_TICKS, yTicks: [0, 0.25, 0.5, 0.75, 1],
    xFmt: (v) => pct(v, 0), yFmt: (v) => pct(v, 0), xTitle: narrow ? 'true mastery' : MASTERY_TITLE,
  });
  const hear = narrow ? '' : 'SHOULD HEAR: ';
  s += txt(f.X(0.3), f.p.t - 12, `${hear}REVIEW (≤ ${pct(T.p0, 0)})`, 'zone-lab review');
  s += txt(f.X(1), f.p.t - 12, `${hear}READY (≥ ${pct(T.p1, 0)})`, 'zone-lab ready', 'end');

  // lines: the fixed test sits underneath, since it almost coincides with ReadyCheck
  s += `<path class="l-fix" d="${pathD(f, fine.map((m) => [m, fix(m)]))}"/>`;
  s += `<path class="l-q5" d="${pathD(f, fine.map((m) => [m, quiz(m)]))}"/>`;
  s += `<path class="l-rc" d="${pathD(f, sims.map((r) => [r.m, r.ready]))}"/>`;
  for (const r of sims) s += dot(f.X(r.m), f.Y(r.ready), 2.3, 'd-rc');

  // the numbers in the headline, where they sit on the lines
  s += dot(f.X(T.p0), f.Y(quiz(T.p0)), 4.2, 'ring q5');
  s += txt(f.X(T.p0) - 10, f.Y(quiz(T.p0)) + 4, pct(quiz(T.p0)), 'val q5', 'end');
  s += dot(f.X(T.p0), f.Y(r0.ready), 4.2, 'ring rc');
  s += txt(f.X(T.p0) - 10, f.Y(r0.ready) - 7, pct(r0.ready), 'val rc', 'end');
  s += dot(f.X(T.p1), f.Y(r1.ready), 4.2, 'ring rc');
  s += txt(f.X(T.p1) + 10, f.Y(r1.ready) + 16, pct(r1.ready), 'val rc', 'start');

  // direct labels
  const qa = 0.7;
  s += txtLines(f.X(qa) - 12, f.Y(quiz(qa)) - 24, [`${QUIZ.n}-question quiz,`, `pass at ${QUIZ.k}/${QUIZ.n}`], 'lab q5', 'end');
  const ra = 0.8;
  const rr = at(ra);
  s += txt(f.X(ra) + 12, f.Y(rr.ready) + 10, 'ReadyCheck', 'lab rc', 'start');
  // The fixed-test label goes in the gap above the dashed line and below the quiz line:
  // right-aligned just left of the dashed line, at the first spot where the quiz line clears it.
  const fl = [`fixed ${FIX.n}-question`, `test, pass at ${FIX.k}`];
  const lw = Math.max(...fl.map((s2) => textW(s2, 13)));
  const xToM = (px) => 0.3 + ((px - f.p.l) / f.iw) * 0.7;
  let spot = null;
  for (let i = 0; i <= 24 && !spot; i++) {
    const m = 0.7 + i * 0.005;
    const right = f.X(m) - 10;
    const base2 = f.Y(fix(m)) - 7;
    const top = base2 - 15 - 11;
    const left = right - lw;
    if (left > f.p.l && f.Y(quiz(xToM(left))) < top - 6) spot = { right, base2 };
  }
  if (spot) {
    s += txtLines(spot.right, spot.base2 - 15, fl, 'lab fix', 'end');
  } else {
    // narrow screens: a dashed swatch and the label in the empty upper left
    const x0 = f.X(0.3) + 36;
    const y0 = f.Y(0.86);
    s += `<line class="l-fix" x1="${f1(x0 - 28)}" x2="${f1(x0 - 6)}" y1="${f1(y0 - 4)}" y2="${f1(y0 - 4)}"/>`;
    s += txtLines(x0, y0, fl, 'lab fix', 'start');
  }

  el.innerHTML = svgOf(f, s,
    `Chance the verdict is Ready, by true mastery. At ${pct(T.p0, 0)}: ${QUIZ.n}-question quiz ${pct(quiz(T.p0))}, ReadyCheck ${pct(r0.ready)}. At ${pct(T.p1, 0)}: ReadyCheck ${pct(r1.ready)}.`);
}

// Chart 2 · questions needed
function drawQuestions(el, sims) {
  const f = frame(el, [0.3, 1], [0, T.maxQ], (w) => clamp(w * 0.38, 260, 380), { t: 40 });
  const narrow = f.W < 600;
  const at = (m) => sims.find((r) => near(r.m, m));
  const peak = sims.reduce((a, b) => (b.meanQ > a.meanQ ? b : a));
  const r0 = at(T.p0);
  const last = sims[sims.length - 1];
  let s = axes(f, {
    xTicks: MASTERY_TICKS, yTicks: [0, 5, 10, 15, 20].filter((v) => v <= T.maxQ),
    xFmt: (v) => pct(v, 0), yFmt: String, xTitle: narrow ? 'true mastery' : MASTERY_TITLE,
    yTitle: `questions per topic, on average (stops at ${T.maxQ} at most)`,
  });
  s += hline(f, FIX.n, 'l-fix');
  s += txt(f.X(0.3), f.Y(FIX.n) - 8, `fixed test with the same guarantees: ${FIX.n} questions`, 'lab fix');
  s += `<path class="l-rc" d="${pathD(f, sims.map((r) => [r.m, r.meanQ]))}"/>`;
  for (const r of sims) s += dot(f.X(r.m), f.Y(r.meanQ), 2.3, 'd-rc');
  s += dot(f.X(T.p0), f.Y(r0.meanQ), 4.2, 'ring rc');
  s += txt(f.X(T.p0) - 10, f.Y(r0.meanQ) - 8, r0.meanQ.toFixed(1), 'val rc', 'end');
  s += dot(f.X(peak.m), f.Y(peak.meanQ), 4.2, 'ring rc');
  s += txt(f.X(peak.m), f.Y(peak.meanQ) - 12, peak.meanQ.toFixed(1), 'val rc', 'middle');
  s += dot(f.X(last.m), f.Y(last.meanQ), 4.2, 'ring rc');
  s += txt(f.X(last.m) - 2, f.Y(last.meanQ) + 22, `${last.meanQ.toFixed(1)}`, 'val rc', 'end');
  s += txt(f.X(0.38), f.Y(at(0.4).meanQ) + 30, 'ReadyCheck', 'lab rc', 'start');
  el.innerHTML = svgOf(f, s,
    `Average questions ReadyCheck needs, by true mastery. Highest ${peak.meanQ.toFixed(1)} at ${pct(peak.m, 1)}; a fixed test with the same guarantees needs ${FIX.n}.`);
}

// ---------- 4 · simulated student widget
const reduceMotion = window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches;
const sim = {
  m: T.p0,
  ghosts: [],        // earlier students (finished)
  cur: null,         // { llrs, answers, verdict, n, shown }
  tally: { ready: 0, review: 0, borderline: 0 },
  running: false,
  label: '',
  rand: rng((Date.now() ^ 0x5eed) >>> 0), // a new class of students on every visit
};

function runStudent(m, rand) {
  const llrs = [0];
  const answers = [];
  let llr = 0;
  let n = 0;
  let verdict = null;
  while (!verdict) {
    const ok = rand() < m;
    llr = update(T, llr, ok);
    n++;
    answers.push(ok);
    llrs.push(llr);
    verdict = decide(T, llr, n);
  }
  return { llrs, answers, verdict, n, shown: 0 };
}

function drawSim() {
  const el = $('#chart-sim');
  const W = Math.max(300, Math.floor(el.clientWidth || 640));
  const H = Math.round(clamp(W * 0.56, 260, 400));
  const c = sim.cur;
  const path = c ? c.llrs.slice(0, c.shown + 1) : [0];
  const outcomes = c ? c.answers.slice(0, c.shown) : [];
  const verdict = c && c.shown === c.n ? c.verdict : null;
  el.innerHTML = evidenceSVG(T, path, { width: W, height: H, ghosts: sim.ghosts.map((g) => g.llrs), outcomes, verdict });
}

function showStatus() {
  const c = sim.cur;
  const el = $('#sim-status');
  if (!c || !c.shown) {
    el.textContent = 'Evidence starts at 0.';
    return;
  }
  const llr = c.llrs[c.shown];
  if (c.shown === c.n) {
    el.innerHTML = `${esc(sim.label)}<b class="${c.verdict}">${NAMES[c.verdict]}</b> after ${c.n} questions.`;
    return;
  }
  const right = c.answers[c.shown - 1];
  el.textContent = `${sim.label}Question ${c.shown}: ${right ? 'right' : 'wrong'}. Evidence ${sgn(llr)}.`;
}

function showTally() {
  for (const k of ['ready', 'review', 'borderline']) $(`#t-${k}`).textContent = String(sim.tally[k]);
}

function showExpected() {
  const r = simulate(T, sim.m, RUNS, rng());
  $('#sim-expect').textContent =
    `Over ${RUNS.toLocaleString('en-US')} students who know ${pct(sim.m, 0)}: Ready ${pct(r.ready)}, Review ${pct(r.review)}, Borderline ${pct(r.borderline)}, ${r.meanQ.toFixed(1)} questions on average.`;
}

function setBusy(busy) {
  sim.running = busy;
  for (const id of ['#run1', '#run20', '#m-in']) $(id).disabled = busy;
}

async function play(count) {
  if (sim.running) return;
  setBusy(true);
  const msPer = reduceMotion ? 0 : count === 1 ? 120 : 26;
  for (let i = 0; i < count; i++) {
    if (sim.cur) sim.ghosts.push(sim.cur);
    if (sim.ghosts.length > 80) sim.ghosts.shift();
    sim.cur = runStudent(sim.m, sim.rand);
    sim.label = count > 1 ? `Student ${i + 1} of ${count}: ` : '';
    for (let k = 1; k <= sim.cur.n; k++) {
      sim.cur.shown = k;
      if (msPer || k === sim.cur.n) {
        drawSim();
        showStatus();
      }
      if (msPer) await sleep(msPer);
    }
    sim.tally[sim.cur.verdict]++;
    showTally();
    if (count > 1 && msPer) await sleep(90);
  }
  setBusy(false);
}

function resetSim() {
  sim.ghosts = [];
  sim.cur = null;
  sim.label = '';
  sim.tally = { ready: 0, review: 0, borderline: 0 };
  showTally();
  showStatus();
  drawSim();
}

function initSim() {
  const input = $('#m-in');
  const out = $('#m-out');
  let pending = false;
  input.addEventListener('input', () => {
    sim.m = Number(input.value) / 100;
    out.textContent = pct(sim.m, 0);
    if (pending) return;
    pending = true;
    requestAnimationFrame(() => {
      pending = false;
      resetSim();
      showExpected();
    });
  });
  sim.m = Number(input.value) / 100;
  out.textContent = pct(sim.m, 0);
  $('#run1').addEventListener('click', () => play(1));
  $('#run20').addEventListener('click', () => play(20));
  showExpected();
  resetSim();
}

// ---------- numbers in the text
function fillNumbers(values) {
  for (const el of document.querySelectorAll('[data-v]')) {
    const v = values[el.dataset.v];
    if (v !== undefined) el.textContent = v;
  }
}

function staticValues() {
  const s0 = stepsTo(T, 0);
  return {
    p0: pct(T.p0, 0), p1: pct(T.p1, 0), alpha: pct(T.alpha, 0), beta: pct(T.beta, 0),
    miss5: `${Math.round((1 - T.p0) * 5)} in 5`,
    maxQ: String(T.maxQ),
    up: sgn(T.up), down: sgn(T.down), A: sgn(T.A), B: sgn(T.B),
    ratio: `${(-T.down / T.up).toFixed(1)}×`,
    right0: String(s0.right), wrong0: String(s0.wrong),
    quiz0: pct(passChance(QUIZ.n, QUIZ.k, T.p0)),
    fixN: String(FIX.n),
    runs: RUNS.toLocaleString('en-US'),
    totalRuns: (RUNS * GRID.length).toLocaleString('en-US'),
    gridN: String(GRID.length),
    mathUp: `${sgn(T.up)} = ln(${short(T.p1)} ÷ ${short(T.p0)})`,
    mathDown: `${sgn(T.down)} = ln(${short(1 - T.p1)} ÷ ${short(1 - T.p0)})`,
    mathA: `${sgn(T.A)} = ln(${short(1 - T.beta)} ÷ ${short(T.alpha)})`,
    mathB: `${sgn(T.B)} = ln(${short(T.beta)} ÷ ${short(1 - T.alpha)})`,
  };
}

function simValues(sims) {
  const at = (m) => sims.find((r) => near(r.m, m)) || simulate(T, m, RUNS, rng());
  const r0 = at(T.p0);
  const r1 = at(T.p1);
  const peak = sims.reduce((a, b) => (b.meanQ > a.meanQ ? b : a));
  const ex0 = exact(T, T.p0);
  return {
    rc0Ready: pct(r0.ready), rc0Review: pct(r0.review), rc0Border: pct(r0.borderline), rc0Q: r0.meanQ.toFixed(1),
    rc1Ready: pct(r1.ready), rc1Review: pct(r1.review), rc1Border: pct(r1.borderline), rc1Q: r1.meanQ.toFixed(1),
    qPeak: peak.meanQ.toFixed(1), qPeakM: pct(peak.m, 1).replace('.0%', '%'),
    ex0Ready: pct(ex0.ready), ex0Review: pct(ex0.review), ex0Border: pct(ex0.borderline), ex0Q: ex0.meanQ.toFixed(1),
  };
}

// ---------- start
async function main() {
  fillNumbers(staticValues());
  await loadCharts();
  initSim();
  await nextFrame(); // let the text paint before simulating 580,000 students

  const sims = GRID.map((m) => simulate(T, m, RUNS, rng()));
  fillNumbers(simValues(sims));
  const draw = () => {
    drawReady($('#chart-ready'), sims);
    drawQuestions($('#chart-q'), sims);
  };
  draw();

  // Charts are drawn at the container's pixel width, so text keeps its size; redraw on resize.
  let lastW = window.innerWidth;
  let timer = 0;
  window.addEventListener('resize', () => {
    if (window.innerWidth === lastW) return;
    lastW = window.innerWidth;
    clearTimeout(timer);
    timer = setTimeout(() => {
      draw();
      drawSim();
    }, 120);
  });

  // Expose the numbers for checking from the console or a headless browser.
  window.readycheckProof = {
    test: T, fixed: FIX,
    at60: sims.find((r) => near(r.m, T.p0)), at90: sims.find((r) => near(r.m, T.p1)),
    exact60: exact(T, T.p0), exact90: exact(T, T.p1),
    meanQ: Object.fromEntries(sims.map((r) => [r.m, +r.meanQ.toFixed(2)])),
    evidence: evidenceSVG === standInEvidenceSVG ? 'stand-in' : 'charts.js',
  };
}

main();
