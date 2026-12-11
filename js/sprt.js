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
