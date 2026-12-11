import { DEFAULTS, makeTest, update, decide, stepsTo, fixedEquivalent, forecast } from './sprt.js';
import { evidenceSVG } from './charts.js';
import { engineStatus, extractTopics, writeQuestions, selfCheck } from './llm.js';
import { reportHTML } from './report.js';
import { buildEntry, saveEntry } from './kb.js';

const test = makeTest(DEFAULTS);
const FIXED = fixedEquivalent(test); // shortest fixed quiz with the same guarantees (17 questions, pass at 14)
const PER_TOPIC = test.maxQ;
const BATCH = 5;
const MAX_NOTES = 18000;
const KEYS = ['A', 'B', 'C', 'D'];
const pct = (x) => `${Math.round(x * 100)}%`;

const VERDICT = {
  ready: {
    short: 'Ready',
    title: 'Ready',
    line: () => `A student who knows ${pct(test.p0)} or less of this topic gets this verdict less than ${pct(test.alpha)} of the time.`,
  },
  review: {
    short: 'Review',
    title: 'Review this topic',
    line: () => `A student who knows ${pct(test.p1)} or more gets this verdict less than ${pct(test.beta)} of the time. Study the questions you missed, then retest.`,
  },
  borderline: {
    short: 'Borderline',
    title: 'Borderline',
    line: (t) =>
      t.outOfQuestions
        ? 'We ran out of questions before the evidence was clear. Treat this topic as worth a quick review.'
        : `${test.maxQ} questions without a clear answer: you probably know between ${pct(test.p0)} and ${pct(test.p1)}. A short review should push you over.`,
  },
};

const S = {
  screen: 'home', // home | prep | quiz | report
  mode: null, // live | demo
  notes: '',
  sourceName: null, // file name of an uploaded file
  fileNote: null, // what the upload read, or why it failed
  kb: null, // { topics, misses, file } once this check is filed in the knowledge base
  engine: null,
  error: null,
  topics: [],
  cur: 0,
  q: null,
  picked: null,
  waiting: false,
  log: [],
  flagged: [],
  gen: { running: false, written: 0, kept: 0, rejected: 0 },
  demo: null,
};

const app = document.getElementById('app');
const esc = (s) =>
  String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);

function shuffled(arr) {
  const a = arr.slice();
  for (let i = a.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [a[i], a[j]] = [a[j], a[i]];
  }
  return a;
}

// Shuffle the options so the correct answer is not always where the model put it.
function shuffleOptions(q) {
  const order = shuffled([0, 1, 2, 3]);
  return {
    question: q.question,
    options: order.map((i) => q.options[i]),
    answer: order.indexOf(q.answer),
    explanation: q.explanation,
    lines: q.lines || [],
  };
}

// Order a topic's questions so every note line is asked once before any line repeats.
// Near-duplicates share a line, so they end up a full round apart.
function rotateByLine(qs) {
  const groups = new Map();
  for (const q of shuffled(qs)) {
    const k = q.lines?.[0] ?? 0;
    if (!groups.has(k)) groups.set(k, []);
    groups.get(k).push(q);
  }
  const gs = [...groups.values()];
  const out = [];
  for (let r = 0; out.length < qs.length; r++) for (const g of shuffled(gs)) if (g[r]) out.push(g[r]);
  return out;
}

// Which note lines each demo question tests (demo/sources.json, from tools/audit_bank.py). Optional.
async function loadSources() {
  try {
    const r = await fetch('demo/sources.json');
    if (!r.ok) return null;
    const s = await r.json();
    const qs = s.questions || [];
    const base = qs.length && !qs.some((q) => q.topic === 0) ? 1 : 0;
    return {
      lines: new Map((s.lines || []).map((l) => [l.id, l])),
      byQ: new Map(qs.map((q) => [`${q.topic - base}:${q.index - base}`, q.lines || []])),
    };
  } catch {
    return null;
  }
}

const cleanLine = (text) => String(text).replace(/^\s*-\s*/, '').replace(/\*+/g, '');

function sourceLines(ids) {
  if (!S.sources) return [];
  return [...new Set(ids)]
    .sort((a, b) => a - b)
    .map((id) => S.sources.lines.get(id))
    .filter(Boolean);
}

function newTopic(t) {
  return {
    title: t.title,
    summary: t.summary || '',
    bank: [],
    written: [],
    next: 0,
    llr: 0,
    path: [0],
    outcomes: [],
    n: 0,
    right: 0,
    verdict: null,
    genDone: false,
    fails: 0,
    outOfQuestions: false,
  };
}

/* ---------- question writing (live mode) ---------- */

function pickTopicToWrite() {
  const open = S.topics.filter((t) => !t.verdict && !t.genDone && t.bank.length < PER_TOPIC);
  if (!open.length) return null;
  const cur = S.topics[S.cur];
  if (open.includes(cur) && cur.bank.length - cur.next < 4) return cur;
  return open.find((t) => t.bank.length < 6) || open[0];
}

async function runWriter() {
  if (S.gen.running || S.mode !== 'live') return;
  S.gen.running = true;
  passiveRefresh();
  try {
    let t;
    while ((t = pickTopicToWrite())) {
      let batch = [];
      try {
        batch = await writeQuestions(S.notes, t, BATCH, t.written);
      } catch (e) {
        S.error = `Question writer: ${e.message}`;
      }
      if (!batch.length) {
        if (++t.fails >= 3) t.genDone = true;
        continue;
      }
      for (const q of batch) {
        S.gen.written++;
        let ok = true;
        try {
          ok = await selfCheck(S.notes, q);
        } catch {
          ok = false;
        }
        if (!ok) {
          S.gen.rejected++;
          passiveRefresh();
          continue;
        }
        t.written.push(q.question);
        t.bank.push(shuffleOptions(q));
        S.gen.kept++;
        bankGrew(t);
        if (t.bank.length >= PER_TOPIC) break;
      }
      if (t.bank.length >= PER_TOPIC) t.genDone = true;
    }
  } finally {
    S.gen.running = false;
    passiveRefresh();
    const t = S.topics[S.cur];
    if (S.screen === 'quiz' && S.waiting && t && (t.genDone || t.verdict)) nextQuestion();
  }
}

function bankGrew(t) {
  if (S.screen === 'prep') return render();
  if (S.screen === 'quiz' && S.waiting && t === S.topics[S.cur]) return nextQuestion();
  passiveRefresh();
}

function genStat() {
  if (S.mode === 'demo' && S.demo) {
    const st = S.demo.stats || {};
    const rv = S.demo.review;
    const au = S.audit;
    const audit = au
      ? ` A second model (gemma4:31b) reviewing blind flagged ${au.as_written_flagged} of ${au.written}; ${au.current_questions - au.current_flagged.length} of ${au.current_questions} now pass.`
      : '';
    const proof = rv ? ` A proofread fixed ${rv.keys_fixed} wrong answer keys and replaced ${rv.replaced} weak questions.` : '';
    return `Demo questions were written earlier today by ${esc(S.demo.model)} from the sample notes; its own self-check rejected ${st.failed_self_check ?? '?'} of ${st.written ?? '?'}.${audit}${proof}`;
  }
  if (S.mode === 'live') {
    const g = S.gen;
    return `${g.kept} questions ready · ${g.rejected} thrown out by the self-check${g.running ? ' · writing more…' : ''}`;
  }
  return '';
}

function passiveRefresh() {
  const el = document.getElementById('genstat');
  if (el) el.innerHTML = genStat();
}

/* ---------- flow ---------- */

async function startLive() {
  const notes = (document.getElementById('notes')?.value || S.notes).trim();
  S.notes = notes;
  if (notes.length < 200) {
    S.error = 'Paste at least a paragraph of notes (200 characters or more).';
    return render();
  }
  if (!S.engine?.ok) {
    S.error = `Live question writing needs the local model. ${S.engine?.why || ''}`;
    return render();
  }
  Object.assign(S, { mode: 'live', screen: 'prep', topics: [], cur: 0, log: [], error: null });
  S.gen = { running: false, written: 0, kept: 0, rejected: 0 };
  S.notes = notes.slice(0, MAX_NOTES);
  render();
  try {
    const topics = await extractTopics(S.notes);
    if (!topics.length) throw new Error('no topics found in these notes');
    S.topics = topics.map(newTopic);
    render();
    runWriter();
  } catch (e) {
    S.screen = 'home';
    S.error = `Could not read the notes with the local model (${e.message}).`;
    render();
  }
}

async function startDemo() {
  try {
    const bank = await (await fetch('demo/bank.json')).json();
    S.demo = bank;
    S.sources = await loadSources();
    try {
      S.audit = (await (await fetch('demo/audit.json')).json()).counts || null;
    } catch {
      S.audit = null;
    }
    Object.assign(S, { mode: 'demo', topics: [], cur: 0, log: [], flagged: [], error: null });
    S.topics = bank.topics
      .map((t, ti) => ({ t, ti }))
      .filter(({ t }) => t.questions && t.questions.length)
      .map(({ t, ti }) => {
        const x = newTopic(t);
        const qs = t.questions.map((q, qi) => ({ ...q, lines: S.sources?.byQ.get(`${ti}:${qi}`) || [] }));
        x.bank = rotateByLine(qs).map(shuffleOptions);
        x.genDone = true;
        return x;
      });
    if (!S.topics.length) throw new Error('empty bank');
    S.screen = 'quiz';
    nextQuestion();
  } catch {
    S.error = 'The demo question bank is not available yet.';
    render();
  }
}

async function loadSample() {
  try {
    S.notes = await (await fetch('demo/notes_microecon.md')).text();
    S.error = null;
  } catch {
    S.error = 'Could not load the sample notes.';
  }
  render();
}

function nextQuestion() {
  const t = S.topics[S.cur];
  S.picked = null;
  if (t.next < t.bank.length) {
    S.q = t.bank[t.next++];
    S.waiting = false;
  } else if (S.mode === 'live' && !t.genDone) {
    S.q = null;
    S.waiting = true;
    runWriter();
  } else {
    t.verdict = 'borderline';
    t.outOfQuestions = true;
    S.q = null;
    S.waiting = false;
    return nextTopic();
  }
  render();
}

function pick(j) {
  if (S.picked !== null || !S.q) return;
  const t = S.topics[S.cur];
  const ok = j === S.q.answer;
  S.picked = j;
  t.llr = update(test, t.llr, ok);
  t.n++;
  if (ok) t.right++;
  t.path.push(t.llr);
  t.outcomes.push(ok);
  S.log.push({ topic: S.cur, q: S.q, picked: j, ok });
  t.verdict = decide(test, t.llr, t.n);
  render();
}

// The student thinks the question itself is wrong: undo its effect on the evidence and move on.
function flagQuestion() {
  if (S.picked === null || !S.q) return;
  const t = S.topics[S.cur];
  const last = S.log[S.log.length - 1];
  if (!last || last.q !== S.q) return;
  S.log.pop();
  t.path.pop();
  t.outcomes.pop();
  t.n--;
  if (last.ok) t.right--;
  t.llr = t.path[t.path.length - 1];
  t.verdict = decide(test, t.llr, t.n);
  S.flagged.push({ topic: S.cur, q: S.q });
  nextQuestion();
}

function advance() {
  const t = S.topics[S.cur];
  if (t.verdict) return nextTopic();
  nextQuestion();
}

function nextTopic() {
  const i = S.topics.findIndex((x) => !x.verdict);
  if (i === -1) {
    S.screen = 'report';
    S.q = null;
    fileCheck();
    return render();
  }
  S.cur = i;
  nextQuestion();
}

// Course lines + missed questions, per topic, into the knowledge base (kb.html, and kb/*.md on disk).
function fileCheck() {
  const first = (S.notes.split('\n').find((l) => l.trim()) || '').replace(/^#+\s*/, '').trim();
  const entry = buildEntry({
    topics: S.topics, log: S.log, sources: S.sources, mode: S.mode,
    source: S.sourceName || first.slice(0, 90) || (S.mode === 'demo' ? 'ECON 101 — Review notes, weeks 4–7 (sample notes)' : 'Your notes'),
  });
  const misses = entry.topics.reduce((a, t) => a + t.misses.length, 0);
  S.kb = { topics: entry.topics.length, misses, file: null };
  saveEntry(entry).then((r) => {
    S.kb.file = r.file;
    const el = document.getElementById('kbfiled');
    if (el) el.outerHTML = kbFiled();
  });
}

function kbFiled() {
  if (!S.kb) return '';
  const where = S.kb.file ? ` and saved as <code>${esc(S.kb.file)}</code>` : '';
  return `<div class="kbfiled" id="kbfiled">Filed in your <a href="kb.html">knowledge base</a>${where}: ${S.kb.topics} topics, each with its course lines and the ${S.kb.misses} question${S.kb.misses === 1 ? '' : 's'} you missed.</div>`;
}

// Read an uploaded file: text and Markdown here; PDF, Word and PowerPoint through tools/serve.py.
async function readUpload(file) {
  if (!file) return;
  S.error = null;
  S.fileNote = `Reading ${esc(file.name)}…`;
  render();
  try {
    let text, pages = null;
    if (/\.(txt|md|markdown)$/i.test(file.name)) {
      text = await file.text();
    } else {
      const r = await fetch('extract', { method: 'POST', headers: { 'X-Filename': encodeURIComponent(file.name) }, body: file });
      const j = await r.json().catch(() => ({ error: `the local server answered ${r.status}` }));
      if (!r.ok) throw new Error(r.status === 501 || r.status === 405 ? 'start the app with python tools/serve.py to read PDF, Word and PowerPoint files' : j.error);
      text = j.text;
      pages = j.pages;
    }
    text = String(text || '').trim();
    if (text.length < 200) throw new Error('found almost no text in it (a scanned PDF has none: paste the text instead)');
    S.notes = text;
    S.sourceName = file.name;
    const unit = /\.pptx$/i.test(file.name) ? 'slides' : 'pages';
    S.fileNote = `Read <b>${esc(file.name)}</b>${pages ? `: ${pages} ${unit}` : ''}, ${text.length.toLocaleString('en-US')} characters${text.length > MAX_NOTES ? ` (the first ${MAX_NOTES.toLocaleString('en-US')} are used)` : ''}. Check it below, then start.`;
  } catch (e) {
    S.fileNote = null;
    S.error = `Could not read ${file.name}: ${e.message}.`;
  }
  render();
}

function retest() {
  for (const t of S.topics) {
    if (t.verdict === 'review' || t.verdict === 'borderline') {
      Object.assign(t, { llr: 0, path: [0], outcomes: [], n: 0, right: 0, verdict: null, outOfQuestions: false, fails: 0 });
      if (S.mode === 'live') t.genDone = false;
    }
  }
  const i = S.topics.findIndex((x) => !x.verdict);
  if (i === -1) return;
  S.cur = i;
  S.screen = 'quiz';
  if (S.mode === 'live') runWriter();
  nextQuestion();
}

function restart() {
  Object.assign(S, { screen: 'home', mode: null, topics: [], cur: 0, q: null, picked: null, waiting: false, log: [], flagged: [], error: null, kb: null });
  render();
}

/* ---------- views ---------- */

function viewHome() {
  const live = S.engine?.ok;
  const engineLine = S.engine
    ? live
      ? `Questions are written on this laptop by ${esc(S.engine.model)} — your notes never leave it.`
      : `Live question writing is off (${esc(S.engine.why)}). The instant demo still works: it uses questions written earlier today from the sample notes.`
    : 'Checking for the local model…';
  return `
  <section class="hero">
    <div>
      <h1>Know when you're ready.</h1>
      <p class="lede">Upload or paste your notes. ReadyCheck quizzes you one topic at a time and stops as soon as the evidence is clear: <b>Ready</b>, or <b>Review this</b>.</p>
      <div class="claim">A 4/5 on a 5-question quiz proves little: a student who knows only <b>60%</b> of a topic scores that well <b class="bad">34%</b> of the time. ReadyCheck gives that student a false "Ready" <b>under 5%</b> of the time.</div>
      <p class="muted small">Ready rules out knowing ${pct(test.p0)} or less: a student at or below that gets Ready at most 3.6% of the time. Review rules out ${pct(test.p1)} or more: at most 6.1% of the time. Most topics take 3–13 questions on average; a fixed test with the same guarantees needs ${FIXED.n}. <a href="proof.html">Why trust it →</a></p>
    </div>
    <div>
      <div class="upload" id="drop">
        <label class="btn" for="file">Upload a file</label>
        <input type="file" id="file" accept=".pdf,.docx,.pptx,.txt,.md" hidden>
        <span class="small muted">${S.fileNote ? S.fileNote : 'Lecture slides, a PDF, a Word file or plain text. Or drop it here, or paste below.'}</span>
      </div>
      <textarea class="notes" id="notes" placeholder="Paste lecture notes, a study guide or a chapter summary…">${esc(S.notes)}</textarea>
      <div class="row" style="margin-top:12px">
        <button class="btn primary" id="go" ${live ? '' : 'disabled'}>Check my readiness</button>
        <button class="btn" id="sample">Use sample notes</button>
        <button class="btn" id="demo">Instant demo</button>
      </div>
      <p class="small muted" style="margin-top:10px">${engineLine}</p>
      ${S.error ? `<div class="error">${esc(S.error)}</div>` : ''}
    </div>
  </section>`;
}

function viewPrep() {
  if (!S.topics.length) {
    return `<div class="card"><h2>Reading your notes…</h2><p class="muted">Finding the topics an exam would test. This takes about 20 seconds on a laptop GPU.</p></div>`;
  }
  const rows = S.topics
    .map(
      (t) => `<li><span><b>${esc(t.title)}</b><br><span class="small muted">${esc(t.summary)}</span></span>
      <span class="bar"><i style="width:${Math.min(100, (100 * t.bank.length) / PER_TOPIC)}%"></i></span></li>`
    )
    .join('');
  const ready = S.topics[0].bank.length >= 3;
  return `<div class="card">
    <h2>${S.topics.length} topics found</h2>
    <p class="muted">Writing and double-checking questions. Start as soon as the first topic has a few; the rest are written while you answer.</p>
    <ul class="prep-list">${rows}</ul>
    <div class="row"><button class="btn primary" id="start" ${ready ? '' : 'disabled'}>Start the check</button>
    <span class="small muted" id="genstat">${genStat()}</span></div>
    ${S.error ? `<div class="error" style="margin-top:12px">${esc(S.error)}</div>` : ''}
  </div>`;
}

function verdictBanner(t) {
  const v = VERDICT[t.verdict];
  return `<div class="verdict-banner ${t.verdict}"><div class="big">${v.title}: ${esc(t.title)}</div><div>${v.line(t)}</div></div>`;
}

function questionCard(t) {
  if (S.waiting || !S.q) {
    return `<div class="card"><p class="muted">Writing more questions on <b>${esc(t.title)}</b>…</p><p class="small muted" id="genstat">${genStat()}</p></div>`;
  }
  const q = S.q;
  const answered = S.picked !== null;
  const opts = q.options
    .map((o, j) => {
      let cls = 'opt';
      if (answered) cls += j === q.answer ? ' correct' : j === S.picked ? ' wrong' : ' dim';
      return `<button class="${cls}" data-opt="${j}" ${answered ? 'disabled' : ''}><span class="key">${KEYS[j]}</span><span>${esc(o)}</span></button>`;
    })
    .join('');
  let below;
  if (answered) {
    const good = S.picked === q.answer;
    const last = !S.topics.some((x) => !x.verdict);
    const label = t.verdict ? (last ? 'See my results' : 'Next topic') : 'Next question';
    below = `<div class="feedback ${good ? 'good' : 'bad'}">
        <div class="head">${good ? 'Right.' : `Not quite. The answer is ${KEYS[q.answer]}.`}</div>
        <div class="explain">${esc(q.explanation)}</div>
        ${sourceLines(q.lines)
          .slice(0, 2)
          .map((l) => `<div class="source">From your notes: “${esc(cleanLine(l.text))}”</div>`)
          .join('')}</div>
      ${t.verdict ? verdictBanner(t) : ''}
      <div class="next-row"><button class="linkbtn" id="flag" title="Removes this answer from the evidence">This question looks wrong — don't count it</button><button class="btn primary" id="next">${label} →</button></div>`;
  } else {
    below = `<div class="next-row"><span class="kbd">Keys 1–4 or A–D</span></div>`;
  }
  return `<div class="card qcard">
    <div class="qmeta"><span>${esc(t.title)}</span><span>Question ${answered ? t.n : t.n + 1}</span></div>
    <div class="qtext">${esc(q.question)}</div>
    <div class="opts">${opts}</div>
    ${below}
  </div>`;
}

// Topics as a row of steps above the question: where you are, and what each finished topic got.
function stepper() {
  const items = S.topics
    .map((x, i) => {
      let cls = '';
      let st;
      if (x.verdict) {
        cls = x.verdict;
        st = `${VERDICT[x.verdict].short} · ${x.n} asked`;
      } else if (i === S.cur) {
        cls = 'now';
        st = x.n ? `Now · ${x.n} asked` : 'Now';
      } else {
        st = x.n ? `${x.n} asked` : 'Up next';
      }
      return `<li class="${cls}"><span class="t">${i + 1}. ${esc(x.title)}</span>${st}</li>`;
    })
    .join('');
  return `<ol class="tsteps" style="--n:${S.topics.length}">${items}</ol>`;
}

function evidencePanel(t) {
  let status;
  if (t.verdict) {
    status = `<b>${VERDICT[t.verdict].title}</b> after ${t.n} questions, ${t.right} right.`;
  } else {
    const st = stepsTo(test, t.llr);
    status = `<div><b>${st.right}</b> ${t.n ? 'more ' : ''}right in a row → Ready</div><div><b>${st.wrong}</b> wrong in a row → Review</div>`;
  }
  let fc = '';
  if (!t.verdict) {
    const f = forecast(test, t.n, t.right, null);
    fc = `<div class="ev-forecast"><span class="kicker">Forecast</span> Ready <b>${pct(f.ready)}</b> · Review <b>${pct(f.review)}</b> · Borderline <b>${pct(f.borderline)}</b> · about <b>${f.meanMore.toFixed(1)}</b> more questions<div class="ev-note">Exact, from your answers so far: each next answer is right with chance (right + 1) / (asked + 2).</div></div>`;
  }
  const live = S.mode === 'live' && !S.waiting ? `<p class="small muted" id="genstat">${genStat()}</p>` : '';
  return `<div class="kicker ev-kicker">Evidence · topic ${S.cur + 1} of ${S.topics.length}</div>
    <div class="ev-status">${status}</div>
    ${evidenceSVG(test, t.path, { outcomes: t.outcomes, verdict: t.verdict, fan: t.verdict ? null : 'predictive', compact: true, width: 368, height: 290 })}
    ${fc}
    <div class="ev-legend">Navy line = your answers · dot = right · light-red ring = wrong · big dot = where you are now · strands = every move the test can still make, darker = more likely given your answers · dot area = chance the test stops there</div>
    ${live}`;
}

function viewQuiz() {
  const t = S.topics[S.cur];
  return `<section class="quiz">${stepper()}<div>${questionCard(t)}</div><aside class="evidence">${evidencePanel(t)}</aside></section>`;
}

function viewReport() {
  return kbFiled() + reportHTML({
    test, fixed: FIXED, topics: S.topics, log: S.log, flagged: S.flagged, sources: S.sources,
    audit: S.audit || null, demo: S.demo, mode: S.mode, VERDICT, genStat: genStat(),
  });
}

// The whole check as JSON: test settings, every answer and each topic's evidence path.
function exportData() {
  const data = {
    app: 'ReadyCheck', exported: new Date().toISOString(), mode: S.mode,
    test: { ...test },
    topics: S.topics.map((t) => ({ title: t.title, verdict: t.verdict, n: t.n, right: t.right, path: t.path, outcomes: t.outcomes })),
    answers: S.log.map((e) => ({ topic: e.topic, question: e.q.question, options: e.q.options, answer: e.q.answer, picked: e.picked, ok: e.ok, lines: e.q.lines || [] })),
    flagged: S.flagged.map((e) => ({ topic: e.topic, question: e.q.question })),
  };
  const url = URL.createObjectURL(new Blob([JSON.stringify(data, null, 2)], { type: 'application/json' }));
  const a = Object.assign(document.createElement('a'), { href: url, download: 'readycheck-report.json' });
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 2000);
}

function render() {
  const view = { home: viewHome, prep: viewPrep, quiz: viewQuiz, report: viewReport }[S.screen];
  app.innerHTML = view();
  if (S.screen === 'home') {
    const ta = document.getElementById('notes');
    if (ta) ta.value = S.notes;
  }
}

/* ---------- events ---------- */

app.addEventListener('input', (e) => {
  if (e.target.id === 'notes') S.notes = e.target.value;
});

app.addEventListener('change', (e) => {
  if (e.target.id === 'file') readUpload(e.target.files?.[0]);
});

app.addEventListener('dragover', (e) => {
  if (S.screen !== 'home') return;
  e.preventDefault();
  document.getElementById('drop')?.classList.add('over');
});
app.addEventListener('dragleave', () => document.getElementById('drop')?.classList.remove('over'));
app.addEventListener('drop', (e) => {
  if (S.screen !== 'home' || !e.dataTransfer?.files?.length) return;
  e.preventDefault();
  readUpload(e.dataTransfer.files[0]);
});

app.addEventListener('click', (e) => {
  const b = e.target.closest('button');
  if (!b || b.disabled) return;
  if (b.dataset.opt !== undefined) return pick(Number(b.dataset.opt));
  const actions = {
    go: startLive,
    sample: loadSample,
    demo: startDemo,
    start: () => {
      S.screen = 'quiz';
      S.cur = 0;
      nextQuestion();
    },
    next: advance,
    flag: flagQuestion,
    retest,
    restart,
    'print-report': () => window.print(),
    'export-data': exportData,
  };
  if (actions[b.id]) actions[b.id]();
});

document.addEventListener('keydown', (e) => {
  if (S.screen !== 'quiz' || e.target.tagName === 'TEXTAREA' || e.target.tagName === 'INPUT') return;
  if (e.ctrlKey || e.metaKey || e.altKey) return;
  const k = e.key.toLowerCase();
  const map = { 1: 0, 2: 1, 3: 2, 4: 3, a: 0, b: 1, c: 2, d: 3 };
  if (S.picked === null && k in map) {
    e.preventDefault();
    pick(map[k]);
  } else if (S.picked !== null && (k === 'enter' || k === ' ' || k === 'arrowright')) {
    e.preventDefault();
    advance();
  }
});

async function boot() {
  render();
  S.engine = await engineStatus();
  const pill = document.getElementById('engine');
  if (pill) {
    pill.className = `engine ${S.engine.ok ? 'ok' : 'off'}`;
    pill.innerHTML = `<span class="dot"></span><span>${S.engine.ok ? `Local model: ${esc(S.engine.model)}` : 'Demo mode (no local model)'}</span>`;
  }
  if (S.screen === 'home') render();
  if (new URLSearchParams(location.search).has('demo')) startDemo();
}

boot();
