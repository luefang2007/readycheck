// ReadyCheck · the readiness report screen. reportHTML(ctx) returns its HTML.
//
// ctx = {
//   test, fixed,            // from sprt.js: makeTest(), fixedEquivalent(test) → { n, k, falseReady, falseReview }
//   topics: [{ title, verdict, n, right, path, outcomes, outOfQuestions }],
//   log: [{ topic, q: { question, options, answer, explanation, lines }, picked, ok }],
//   flagged: [{ topic, q }],
//   sources: null | { lines: Map(id → { id, section, section_title, text, file_line }) },   // demo mode only
//   audit: null | counts from demo/audit.json, demo: null | demo/bank.json, mode: 'demo' | 'live',
//   VERDICT: { ready|review|borderline: { short, title, line(t) } }, genStat: string,
// }
// tools/record_demo.py relies on: an h1 containing "readiness report", one .tcard per topic in topic order
// (direct children of .tcards), .tcard .reread, and the buttons #retest and #restart.
// app.js also handles #print-report and #export-data.
//
// Every number on the page is computed here from ctx (stats.js, sprt.js); none is typed in.
import * as charts from './charts.js';
import { oc, stepsTo } from './sprt.js';
import { topicStats } from './stats.js';

const KEYS = ['A', 'B', 'C', 'D'];
const OPTIONS = 4;
const esc = (s) => String(s).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]);
const cleanLine = (text) => String(text).replace(/^\s*-\s*/, '').replace(/\*+/g, '');
// Whole percent, for thresholds and settings (60%, 5%).
const pct = (x) => `${Math.round(x * 100)}%`;
// One decimal, for computed chances; tiny or near-certain values say so instead of rounding to 0 or 100.
const pc = (x) => {
  const v = x * 100;
  if (v > 0 && v < 0.05) return '<0.1%';
  if (v < 100 && v > 99.95) return '>99.9%';
  return `${v.toFixed(1)}%`;
};
const sgn = (v, d = 2) => `${v >= 0 ? '+' : '−'}${Math.abs(v).toFixed(d)}`;
const num = (v, d = 3) => (v < 0 ? `−${Math.abs(v).toFixed(d)}` : v.toFixed(d));
const times = (v) => (v >= 100 ? Math.round(v).toLocaleString('en-US') : v >= 10 ? v.toFixed(1) : v.toFixed(2));
const plural = (n, one, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;
const andList = (xs) => (xs.length < 2 ? xs.join('') : `${xs.slice(0, -1).join(', ')} and ${xs[xs.length - 1]}`);

// A chart that throws must not take the whole report down: log it and leave the slot empty.
function safeChart(name, draw) {
  try {
    return draw();
  } catch (err) {
    console.error(`report: ${name} failed`, err);
    return '';
  }
}

function sourceLines(sources, ids) {
  if (!sources) return [];
  return [...new Set(ids)]
    .sort((a, b) => a - b)
    .map((id) => sources.lines.get(id))
    .filter(Boolean);
}

// Marks per note line: one boolean per question asked that tested the line, in the order asked.
function lineMarks(log) {
  const m = new Map();
  for (const e of log) {
    for (const id of new Set(e.q.lines || [])) {
      if (!m.has(id)) m.set(id, []);
      m.get(id).push(e.ok);
    }
  }
  return m;
}

/* ---------- a. lede ---------- */

function lede(ctx, ready, total, fixedTotal, marks) {
  const { topics, fixed } = ctx;
  const T = topics.length;
  const parts = [];
  const savedLine =
    total < fixedTotal
      ? `<b>${pct(1 - total / fixedTotal)}</b> fewer questions than a fixed test with the same guarantees, which would need <b>${fixedTotal}</b> (${T} × ${fixed.n})`
      : `a fixed test with the same guarantees would need <b>${fixedTotal}</b> (${T} × ${fixed.n})`;
  parts.push(`<b>${ready} of ${T}</b> topics are Ready after <b>${total}</b> answers: ${savedLine}.`);
  const notReady = topics.filter((t) => t.verdict !== 'ready');
  if (notReady.length) {
    // Only Review topic names are red (rose ink); Borderline stays navy, so the red stays rare.
    const names = notReady.map((t) => `<b${t.verdict === 'review' ? ' class="rv"' : ''}>${esc(t.title)}</b> (${ctx.VERDICT[t.verdict].short})`);
    parts.push(`Worth another look: ${andList(names)}.`);
  } else {
    parts.push('Every topic reached Ready.');
  }
  if (ctx.sources) {
    const L = ctx.sources.lines.size;
    const asked = [...marks.keys()].filter((id) => ctx.sources.lines.has(id));
    const missedLines = asked.filter((id) => marks.get(id).some((ok) => !ok)).length;
    parts.push(
      `Your answers tested <b>${asked.length} of ${L}</b> lines of your notes; <b>${missedLines}</b> ${missedLines === 1 ? 'has' : 'have'} a miss, and the map below shows which.`,
    );
  }
  return `<p class="lede">${parts.join(' ')}</p>`;
}

/* ---------- b. one card per topic ---------- */

function factsTable(ctx, t, s) {
  const { test, fixed } = ctx;
  const { post, lr, at } = s;
  const lrText =
    lr.favours === 'p1'
      ? `answers ${times(lr.times)}× as likely at ${pct(test.p1)} as at ${pct(test.p0)}`
      : `answers ${times(lr.times)}× as likely at ${pct(test.p0)} as at ${pct(test.p1)}`;
  const rows = [
    ['Answers', `<b>${t.right}</b> right of <b>${t.n}</b>`],
    [
      'Chance of a right answer<small>posterior mean · 90% credible interval</small>',
      `<b>${pc(post.mean)}</b> <span class="iv">${pc(post.lo)}–${pc(post.hi)}</span>`,
    ],
    [
      'Knowledge, corrected for guessing<small>k = (p − ¼) ÷ ¾, four options</small>',
      `<b>${pc(s.know)}</b> <span class="iv">${pc(s.knowLo)}–${pc(s.knowHi)}</span>`,
    ],
    [
      'Evidence<small>log-likelihood ratio, ln</small>',
      `<b>${sgn(s.llr)}</b> <span class="iv">${lrText}</span>`,
    ],
    [`P(mastery ≥ ${pct(test.p1)})<small>posterior, uniform prior</small>`, `<b>${pc(post.pAbove)}</b>`],
    [`P(mastery ≤ ${pct(test.p0)})<small>posterior, uniform prior</small>`, `<b>${pc(post.pBelow)}</b>`],
    [
      `At your estimate, ${pc(post.mean)}<small>exact chance of each verdict from this test</small>`,
      `Ready <b>${pc(at.ready)}</b> · Review <b>${pc(at.review)}</b> · Borderline ${pc(at.borderline)}`,
    ],
    [
      'Questions used<small>vs the fixed test with the same guarantees</small>',
      `<b>${t.n}</b> <span class="iv">fixed test: ${fixed.n}, pass at ${fixed.k}</span>`,
    ],
  ];
  return `<table class="facts"><tbody>${rows.map(([k, v]) => `<tr><th scope="row">${k}</th><td>${v}</td></tr>`).join('')}</tbody></table>`;
}

function topicCard(ctx, t, i, s) {
  const { test, log, sources, VERDICT } = ctx;
  const missed = log.filter((e) => e.topic === i && !e.ok);
  const reread = sourceLines(sources, missed.flatMap((e) => e.q.lines || []));
  const rereadHtml = reread.length
    ? `<div class="reread"><b>Re-read these lines from your notes</b><ol>${reread
        .map((l) => `<li value="${l.id}">${esc(cleanLine(l.text))}</li>`)
        .join('')}</ol></div>`
    : '';
  const list = missed.length
    ? `<div class="missed-h">${plural(missed.length, 'missed question')}</div><ul class="missed">${missed
        .map(
          (e) =>
            `<li>${esc(e.q.question)}<br><span class="picked">You picked ${KEYS[e.picked] ?? '?'}.</span> <span class="ans">Answer: ${KEYS[e.q.answer]}. ${esc(e.q.options[e.q.answer])}</span> <span class="why">${esc(e.q.explanation)}</span></li>`,
        )
        .join('')}</ul>`
    : '<p class="nomiss">No misses on this topic.</p>';
  const chart = safeChart('evidenceSVG', () =>
    charts.evidenceSVG(test, t.path, {
      outcomes: t.outcomes,
      verdict: t.verdict,
      width: 520,
      height: 230,
      fan: s.post.mean,
    }),
  );
  return `<div class="tcard">
      <h3><span>${esc(t.title)}</span><span class="badge ${t.verdict}">${VERDICT[t.verdict].short}</span></h3>
      <p class="guarantee">${VERDICT[t.verdict].line(t)}</p>
      <div class="chart">${chart}</div>
      ${factsTable(ctx, t, s)}
      ${rereadHtml}
      ${list}
    </div>`;
}

/* ---------- c. notes, line by line ---------- */

function notesMap(ctx, marks) {
  const { sources } = ctx;
  if (!sources) return '';
  const lines = [...sources.lines.values()].sort((a, b) => a.id - b.id);
  const sections = [];
  for (const l of lines) {
    const key = l.section ?? 0;
    let s = sections[sections.length - 1];
    if (!s || s.key !== key) sections.push((s = { key, title: l.section_title || `Section ${key}`, lines: [] }));
    s.lines.push(l);
  }
  const body = sections
    .map((s) => {
      // Distinct questions that tested any line of this section (a question tagged to two lines counts once).
      const ids = new Set(s.lines.map((l) => l.id));
      const qs = ctx.log.filter((e) => (e.q.lines || []).some((id) => ids.has(id)));
      const asked = qs.length;
      const right = qs.filter((e) => e.ok).length;
      const rows = s.lines
        .map((l) => {
          const ms = marks.get(l.id) || [];
          const dots = ms.length
            ? ms.map((ok) => `<i class="m ${ok ? 'ok' : 'no'}" title="${ok ? 'answered right' : 'a miss'}"></i>`).join('')
            : '<i class="m ghost" title="not asked"></i>';
          const state = !ms.length ? 'untested' : ms.every(Boolean) ? 'solid' : 'shaky';
          const text = cleanLine(l.text);
          return `<div class="nline ${state}"><span class="nid">${l.id}</span><span class="nmarks">${dots}</span><span class="ntext" title="${esc(text)}">${esc(text)}</span></div>`;
        })
        .join('');
      const tally = asked ? `${right} of ${asked} answered right` : 'not asked';
      return `<div class="nsec"><div class="nsec-h"><span>${esc(String(s.title).replace(/^\d+\.\s*/, ''))}</span><span class="tally">${tally}</span></div>${rows}</div>`;
    })
    .join('');
  return `<section class="rsec notesmap">
      <h2>Your notes, line by line</h2>
      <p class="legend"><i class="m no"></i> ring = a miss · <i class="m ok"></i> dot = a right answer · <i class="sw"></i> red = re-read first · <i class="m ghost"></i> not asked · one mark per question, in the order you answered</p>
      <div class="nsecs">${body}</div>
    </section>`;
}

/* ---------- d. topics on the test's curve ---------- */

function curveSection(ctx, stats) {
  const { test, topics } = ctx;
  const points = topics.map((t, i) => ({
    label: t.title,
    m: stats[i].post.mean,
    lo: stats[i].post.lo,
    hi: stats[i].post.hi,
    verdict: t.verdict,
  }));
  let figure;
  const ocFig = typeof charts.ocSVG === 'function' ? safeChart('ocSVG', () => charts.ocSVG(test, points, { width: 900, height: 320 })) : '';
  if (ocFig) {
    figure = `<div class="chart wide">${ocFig}</div>`;
  } else {
    figure = `<table class="facts curve"><thead><tr><th>Topic</th><th>Estimate (90% interval)</th><th>Test says Ready</th><th>Review</th></tr></thead><tbody>${points
      .map((p, i) => `<tr><th scope="row">${esc(p.label)}</th><td><b>${pc(p.m)}</b> <span class="iv">${pc(p.lo)}–${pc(p.hi)}</span></td><td>${pc(stats[i].at.ready)}</td><td>${pc(stats[i].at.review)}</td></tr>`)
      .join('')}</tbody></table>`;
  }
  const r0 = oc(test, test.p0);
  const r1 = oc(test, test.p1);
  return `<section class="rsec curve">
      <h2>Where your topics sit on the test's curve</h2>
      <p class="legend">The curve is the exact chance this test says Ready for a student whose chance of a right answer is m: <b>${pc(r0.ready)}</b> at ${pct(test.p0)}, <b>${pc(r1.ready)}</b> at ${pct(test.p1)}. Each topic sits at its posterior mean, with its 90% credible interval.</p>
      ${figure}
    </section>`;
}

/* ---------- e. method ---------- */

function method(ctx) {
  const { test, fixed, audit, demo, mode, flagged } = ctx;
  const r0 = oc(test, test.p0);
  const r1 = oc(test, test.p1);
  const steps = stepsTo(test, 0);
  const gk = (p) => pc(Math.max(0, (p - 1 / OPTIONS) / (1 - 1 / OPTIONS)));
  const rows = [
    [
      'Stopping rule',
      `Wald's sequential probability ratio test, run separately on each topic. H0: mastery ≤ ${pct(test.p0)} (Review) against H1: mastery ≥ ${pct(test.p1)} (Ready), with α = ${pct(test.alpha)} and β = ${pct(test.beta)}. Mastery is the chance of answering a fresh question on the topic right.`,
    ],
    [
      'Boundaries',
      `Ready when the evidence reaches A = ln((1 − β)/α) = ln ${+((1 - test.beta) / test.alpha).toFixed(3)} = <b>${num(test.A)}</b>; Review when it falls to B = ln(β/(1 − α)) = <b>${num(test.B)}</b>.`,
    ],
    [
      'Weights',
      `A right answer adds ln(${test.p1}/${test.p0}) = <b>${sgn(test.up, 3)}</b>; a wrong one adds ln(${num(1 - test.p1, 1)}/${num(1 - test.p0, 1)}) = <b>${sgn(test.down, 3)}</b>. From zero, ${steps.right} right in a row reach Ready and ${steps.wrong} wrong in a row reach Review. After ${test.maxQ} answers without either, the topic stops as Borderline.`,
    ],
    [
      'Error rates, exact',
      `A student at ${pct(test.p0)} hears Ready <b>${pc(r0.ready)}</b> of the time; one at ${pct(test.p1)} hears Review <b>${pc(r1.review)}</b>. Computed by dynamic programming over every answer sequence, including the ${test.maxQ}-question cap; tools/verify_sprt.py recomputes them with exact fractions.`,
    ],
    [
      'Fixed-test baseline',
      `The shortest fixed quiz with the same guarantees has ${fixed.n} questions with a pass mark of ${fixed.k}: it passes a ${pct(test.p0)} student ${pc(fixed.falseReady)} of the time and fails a ${pct(test.p1)} student ${pc(fixed.falseReview)}.`,
    ],
    [
      'Estimates',
      `Uniform prior Beta(1, 1); after r right of n the posterior is Beta(r + 1, n − r + 1), with mean (r + 1)/(n + 2). The 90% interval is equal-tailed. The Beta CDF is exact: I<sub>x</sub>(a, b) = P(Binomial(a + b − 1, x) ≥ a). An independent script, tools/verify_report_stats.py, recomputes the means, intervals, tail chances, knowledge and likelihood ratios with a continued-fraction incomplete beta; on its reference cases they agree to 6 decimals.`,
    ],
    [
      'Guessing',
      `With ${OPTIONS} options a blind guess is right ${pct(1 / OPTIONS)} of the time, so knowledge k = (p − ¼)/¾: ${pct(test.p0)} right ≈ ${gk(test.p0)} known, ${pct(test.p1)} ≈ ${gk(test.p1)}.`,
    ],
  ];
  if (mode === 'demo' && audit) {
    const pass = audit.current_questions - (audit.current_flagged || []).length;
    const rv = demo && demo.review;
    rows.push([
      'Question quality',
      `Demo bank: ${audit.written} questions written${demo && demo.model ? ` by ${esc(demo.model)}` : ''} from the sample notes; the writer's self-check rejected ${audit.writer_self_check_rejected}. A second model reviewing blind flagged <b>${audit.as_written_flagged} of ${audit.written}</b> as written (${audit.as_written_failed_answer_check} failed its answer check, ${audit.as_written_off_topic} off-topic).${rv ? ` A proofread then fixed ${rv.keys_fixed} answer keys, reworded ${rv.reworded} and replaced ${rv.replaced}.` : ''} <b>${pass} of ${audit.current_questions}</b> current questions pass the audit.`,
    ]);
  } else if (mode === 'live') {
    rows.push([
      'Question quality',
      'Live mode: the local model wrote these questions just now and only its own self-check screened them. The second-model audit that checked the demo bank did not run on them.',
    ]);
  }
  if (flagged.length) {
    rows.push(['Flagged', `${plural(flagged.length, 'question')} you flagged as wrong ${flagged.length === 1 ? 'is' : 'are'} left out of the evidence and every number above.`]);
  }
  rows.push([
    'Assumptions',
    'Questions on a topic are similarly hard and answers are independent; mastery stays fixed during one check. The guarantees hold at the two thresholds; in between, either verdict is reasonable.',
  ]);
  return `<section class="rsec method">
      <h2>Method</h2>
      <dl>${rows.map(([k, v]) => `<dt>${k}</dt><dd>${v}</dd>`).join('')}</dl>
    </section>`;
}

/* ---------- the page ---------- */

export function reportHTML(ctx) {
  const { fixed, topics, log, flagged, genStat } = ctx;
  const total = topics.reduce((s, t) => s + t.n, 0);
  const ready = topics.filter((t) => t.verdict === 'ready').length;
  const fixedTotal = fixed.n * topics.length;
  const stats = topics.map((t) => topicStats(ctx.test, t));
  const marks = lineMarks(log);
  const toReview = topics.some((t) => t.verdict !== 'ready');
  const cards = topics.map((t, i) => topicCard(ctx, t, i, stats[i])).join('');
  return `<div class="report">
    <h1>Your readiness report</h1>
    ${lede(ctx, ready, total, fixedTotal, marks)}
    <div class="tcards">${cards}</div>
    ${notesMap(ctx, marks)}
    ${curveSection(ctx, stats)}
    ${method(ctx)}
    <div class="row actions">
      ${toReview ? '<button class="btn primary" id="retest">Retest the topics to review</button>' : ''}
      <button class="btn" id="print-report">Download PDF report</button>
      <button class="btn" id="export-data">Export data (JSON)</button>
      <button class="btn" id="restart">Start over</button>
    </div>
    ${flagged.length ? `<p class="small muted flagnote">${plural(flagged.length, 'question')} flagged as wrong and not counted.</p>` : ''}
    <p class="small muted" id="genstat">${genStat}</p>
  </div>`;
}
