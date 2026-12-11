// ReadyCheck · statistics for the readiness report. Pure functions, no DOM.
//
// Everything here is exact for the small counts a topic produces (at most 20 answers):
// the Beta posterior's CDF uses the integer-parameter identity
//   I_x(a, b) = P(Binomial(a + b − 1, x) ≥ a),
// so no numerical integration is needed; quantiles come from bisection on that exact CDF.
import { oc } from './sprt.js';

function choose(n, k) {
  let c = 1;
  for (let i = 1; i <= k; i++) c = (c * (n - k + i)) / i;
  return c;
}

// Regularized incomplete beta I_x(a, b) for positive integers a, b.
export function betaCDF(x, a, b) {
  if (x <= 0) return 0;
  if (x >= 1) return 1;
  const N = a + b - 1;
  let s = 0;
  for (let j = a; j <= N; j++) s += choose(N, j) * x ** j * (1 - x) ** (N - j);
  return Math.min(1, Math.max(0, s));
}

// The q-quantile of Beta(a, b) by bisection (the CDF is increasing).
export function betaQuantile(q, a, b) {
  let lo = 0;
  let hi = 1;
  for (let i = 0; i < 60; i++) {
    const mid = (lo + hi) / 2;
    if (betaCDF(mid, a, b) < q) lo = mid;
    else hi = mid;
  }
  return (lo + hi) / 2;
}

// Posterior for a topic's chance of a right answer after `right` of `n`, with a uniform prior
// Beta(1, 1): Beta(right + 1, wrong + 1). Returns its mean, an equal-tailed credible interval
// (level 0.9 by default), and the posterior probability of mastery at or above test.p1 and at or below test.p0.
export function posterior(right, n, test, level = 0.9) {
  const a = right + 1;
  const b = n - right + 1;
  const tail = (1 - level) / 2;
  return {
    a,
    b,
    mean: a / (a + b),
    level,
    lo: betaQuantile(tail, a, b),
    hi: betaQuantile(1 - tail, a, b),
    pAbove: 1 - betaCDF(test.p1, a, b), // P(mastery ≥ p1)
    pBelow: betaCDF(test.p0, a, b), // P(mastery ≤ p0)
  };
}

// Knowledge after correcting for guessing: a student who knows a share k and guesses the rest
// among `options` choices answers right with p = k + (1 − k)/options, so k = (p − 1/options)/(1 − 1/options).
export function guessCorrected(p, options = 4) {
  const g = 1 / options;
  return Math.min(1, Math.max(0, (p - g) / (1 - g)));
}

// The likelihood ratio behind the evidence value: exp(llr). If llr ≥ 0 the answers are `times`
// as likely at p1 as at p0 (favours 'p1'); otherwise they are `times` as likely at p0 as at p1.
export function likelihoodRatio(llr) {
  return { times: Math.exp(Math.abs(llr)), favours: llr >= 0 ? 'p1' : 'p0', ratio: Math.exp(llr) };
}

// Exact verdict chances this test gives a student whose mastery equals m (e.g. the posterior mean).
export function verdictChances(test, m) {
  const r = oc(test, m);
  return { ready: r.ready, review: r.review, borderline: r.borderline, meanQ: r.meanMore };
}

// Everything the report shows for one topic.
export function topicStats(test, t) {
  const post = posterior(t.right, t.n, test);
  const llr = t.path[t.path.length - 1] ?? 0;
  return {
    post,
    llr,
    lr: likelihoodRatio(llr),
    know: guessCorrected(post.mean),
    knowLo: guessCorrected(post.lo),
    knowHi: guessCorrected(post.hi),
    at: verdictChances(test, post.mean),
  };
}
