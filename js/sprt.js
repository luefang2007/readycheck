// ReadyCheck's stopping rule: Wald's sequential probability ratio test (SPRT).
//
// Each topic is a test between two hypotheses about the student's mastery m,
// the chance of answering a fresh question on that topic correctly:
//   H0: m = p0  ->  "Review this topic"
//   H1: m = p1  ->  "Ready"
// Every answer adds log-likelihood-ratio evidence: +up for a right answer and
// +down (a negative number) for a wrong one. A topic stops as soon as the
// evidence reaches A (Ready) or B (Review), or after maxQ answers (Borderline).
// Wald's bounds: P(Ready | m <= p0) is about alpha or less, and
// P(Review | m >= p1) is about beta or less. In between, either verdict is acceptable.

export const DEFAULTS = Object.freeze({ p0: 0.6, p1: 0.9, alpha: 0.05, beta: 0.1, maxQ: 20 });

export function makeTest(cfg = DEFAULTS) {
  const { p0, p1, alpha, beta } = cfg;
  return Object.freeze({
    ...cfg,
    up: Math.log(p1 / p0),
    down: Math.log((1 - p1) / (1 - p0)),
    A: Math.log((1 - beta) / alpha),
    B: Math.log(beta / (1 - alpha)),
  });
}

export const update = (t, llr, correct) => llr + (correct ? t.up : t.down);

const EPS = 1e-9;

// 'ready' | 'review' | 'borderline' | null (keep asking)
export function decide(t, llr, n) {
  if (llr >= t.A - EPS) return 'ready';
  if (llr <= t.B + EPS) return 'review';
  if (n >= t.maxQ) return 'borderline';
  return null;
}

// Right answers in a row needed to reach Ready, and wrong answers in a row needed to reach Review.
export function stepsTo(t, llr) {
  return {
    right: Math.max(0, Math.ceil((t.A - llr) / t.up - EPS)),
    wrong: Math.max(0, Math.ceil((llr - t.B) / -t.down - EPS)),
  };
}

// Seeded random numbers (mulberry32) so simulations are reproducible.
export function rng(seed = 20261211) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) | 0;
    let x = a;
    x = Math.imul(x ^ (x >>> 15), x | 1);
    x ^= x + Math.imul(x ^ (x >>> 7), x | 61);
    return ((x ^ (x >>> 14)) >>> 0) / 4294967296;
  };
}

// Run the test on `runs` simulated students whose true mastery is m.
export function simulate(t, m, runs = 20000, rand = rng()) {
  const out = { m, ready: 0, review: 0, borderline: 0, meanQ: 0 };
  for (let r = 0; r < runs; r++) {
    let llr = 0;
    let n = 0;
    let v = null;
    while (!v) {
      llr = update(t, llr, rand() < m);
      n++;
      v = decide(t, llr, n);
    }
    out[v]++;
    out.meanQ += n;
  }
  out.ready /= runs;
  out.review /= runs;
  out.borderline /= runs;
  out.meanQ /= runs;
  return out;
}

function choose(n, k) {
  let c = 1;
  for (let i = 1; i <= k; i++) c = (c * (n - k + i)) / i;
  return c;
}

// Chance of scoring at least k out of n on a fixed quiz, for a student with mastery m.
export function passChance(n, k, m) {
  let s = 0;
  for (let x = k; x <= n; x++) s += choose(n, x) * m ** x * (1 - m) ** (n - x);
  return s;
}

// The shortest fixed-length quiz (n questions, pass mark k) with the same guarantees as the test.
export function fixedEquivalent(t) {
  for (let n = 1; n <= 300; n++) {
    for (let k = 0; k <= n; k++) {
      const falseReady = passChance(n, k, t.p0);
      const falseReview = 1 - passChance(n, k, t.p1);
      if (falseReady <= t.alpha && falseReview <= t.beta) return { n, k, falseReady, falseReview };
    }
  }
  return null;
}

// Evidence after n answers with r right: every answer moves it by a fixed step, so it depends only on the counts.
export const llrAt = (t, n, r) => r * t.up + (n - r) * t.down;

// Exact verdict chances from the state (n0 answered, r0 right), by forward dynamic programming
// over the number of right answers. m is a fixed chance of a right answer; with m = null each next
// answer is right with Laplace's rule of succession, (r + 1) / (n + 2), given every answer so far
// (a uniform prior on mastery). With { edges: true } it also returns every move the test can still
// make ({ n, r, ok, mass }) and every stopping point ({ n, r, verdict, mass }), mass = its probability.
export function forecast(t, n0 = 0, r0 = 0, m = null, { edges = false } = {}) {
  const out = { ready: 0, review: 0, borderline: 0, meanMore: 0, edges: [], stops: [] };
  if (n0 > 0 && decide(t, llrAt(t, n0, r0), n0)) return out; // already decided
  let layer = new Map([[r0, 1]]);
  for (let n = n0; n < t.maxQ && layer.size; n++) {
    const next = new Map();
    for (const [r, mass] of layer) {
      const p = m ?? (r + 1) / (n + 2);
      for (const ok of [true, false]) {
        const q = mass * (ok ? p : 1 - p);
        if (q <= 0) continue;
        const n2 = n + 1;
        const r2 = r + (ok ? 1 : 0);
        if (edges) out.edges.push({ n, r, ok, mass: q });
        const v = decide(t, llrAt(t, n2, r2), n2);
        if (v) {
          out[v] += q;
          out.meanMore += q * (n2 - n0);
          if (edges) out.stops.push({ n: n2, r: r2, verdict: v, mass: q });
        } else {
          next.set(r2, (next.get(r2) || 0) + q);
        }
      }
    }
    layer = next;
  }
  return out;
}

// Operating characteristic: exact chance of each verdict for a student whose true mastery is m.
export const oc = (t, m) => forecast(t, 0, 0, m);
