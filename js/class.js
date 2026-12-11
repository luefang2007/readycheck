// ReadyCheck · instructor view. The same notes the student sees, marked by a whole class.
// Every number on the page comes from demo/class.json, which tools/sim_class.py writes; none is typed in.

const $ = (s) => document.querySelector(s);
const esc = (s) => String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);
const clean = (s) => String(s).replace(/[*_`]/g, '');
const int = (n) => Number(n).toLocaleString('en-US');
const pct = (x, d = 0) => `${(x * 100).toFixed(d)}%`;
const CELL = 4; // one student = 3 units of mark + 1 of gap
const H = 14;

// One row of marks: a character per student ("0" not asked, "1" first answer right, "2" first answer wrong).
function strip(codes, flagged) {
  let ok = '';
  let no = '';
  let none = '';
  for (let i = 0; i < codes.length; i++) {
    const x = i * CELL;
    if (codes[i] === '1') ok += `M${x} 1h3v12h-3z`;
    else if (codes[i] === '2') no += `M${x} 1h3v12h-3z`;
    else none += `M${x} 6.5h3v1h-3z`;
  }
  return `<svg viewBox="0 0 ${codes.length * CELL} ${H}" preserveAspectRatio="none" aria-hidden="true"><path class="c-none" d="${none}"/><path class="c-ok" d="${ok}"/><path class="${flagged ? 'c-flag' : 'c-no'}" d="${no}"/></svg>`;
}

// The column axis: how many topics each student was called Ready on, as a bar from 0 to all topics.
function readyBars(cols, topics) {
  const step = (H - 2) / topics;
  let d = '';
  cols.forEach((s, i) => {
    const h = s.ready * step;
    if (h) d += `M${i * CELL} ${H - 1 - h}h3v${h}h-3z`;
  });
  return `<svg viewBox="0 0 ${cols.length * CELL} ${H}" preserveAspectRatio="none" aria-hidden="true"><path class="c-none" d="M0 ${H - 1}h${cols.length * CELL - 1}v0.6h-${cols.length * CELL - 1}z"/><path class="c-axis" d="${d}"/></svg>`;
}

function notesMap(c) {
  const sections = [];
  c.lines.forEach((l, i) => {
    let s = sections[sections.length - 1];
    if (!s || s.key !== l.section) sections.push((s = { key: l.section, title: l.section_title, rows: [] }));
    s.rows.push({ l, codes: c.matrix[i] });
  });
  const body = sections
    .map((s, si) => {
      const t = c.topics[si];
      const verdicts = t ? `${t.ready} Ready · ${t.borderline} Borderline · ${t.review} Review` : '';
      const rows = s.rows
        .map(({ l, codes }) => {
          const text = esc(clean(l.text));
          const tally = l.asked ? `${l.wrong} of ${l.asked} · ${pct(l.share_wrong)}` : 'not asked';
          return `<div class="crow${l.flagged ? ' flag' : ''}" title="${text}"><span class="cid">${l.id}</span><span class="ctext">${text}</span>${strip(codes, l.flagged)}<span class="ctally">${tally}</span></div>`;
        })
        .join('');
      return `<div class="csec-h"><span class="cs-t">${esc(String(s.title).replace(/^\d+\.\s*/, ''))}</span><span class="cs-v">${verdicts}</span></div>${rows}`;
    })
    .join('');
  const n = c.topics.length;
  return `<p class="c-legend">
      <span><i class="sw-ok"></i>first answer right</span>
      <span><i class="sw-no"></i>first answer wrong</span>
      <span><i class="sw-flag"></i>wrong, on a line named below</span>
      <span><i class="sw-none"></i>not asked</span>
      <span>one column per student · one row per line of the notes</span>
    </p>
    <div class="cmap">
      <div class="chead"><span class="ch-l">Topics each student was called Ready on, ${n} to 0</span>${readyBars(c.column_students, n)}<span>missed first try</span></div>
      ${body}
    </div>`;
}

function reteach(c, flagged) {
  const T = c.totals;
  if (!flagged.length) return `<h2>Teach these again</h2><p class="c-small">No line is missed more often than the rest.</p>`;
  const items = flagged
    .map((l) => `<li><span class="rt-id">Line ${l.id}<small>${esc(String(l.section_title).replace(/^\d+\.\s*/, ''))}</small></span><span class="rt-text">${esc(clean(l.text))}</span><span class="rt-n"><b>${l.wrong} of ${l.asked}</b> missed it on the first try (${pct(l.share_wrong)})</span></li>`)
    .join('');
  return `<h2>Teach these again</h2>
    <ol class="rt">${items}</ol>
    <p class="c-small">All ${T.lines} lines together: ${int(T.first_answers_wrong)} of ${int(T.first_answers)} first answers wrong (${pct(T.share_wrong_overall, 1)}).</p>`;
}

function method(c) {
  const T = c.totals;
  const k = c.check;
  const hits = k.named - k.false_alarms;
  return `<h2>How a line gets named</h2>
    <ul class="how">
      <li><b>What is counted.</b> ${esc(c.counting)} Each student took the real check: the demo question bank, every line asked once before any repeats, and the same stopping rule as the app.</li>
      <li><b>The rule.</b> ${esc(c.flag_rule)}</li>
      <li><b>Does it name the right lines?</b> The simulation knows which lines were built harder than average: ${k.harder_than_average_lines} of ${T.lines}. The rule named ${hits} of them and ${k.false_alarms} of the other ${T.lines_asked - k.harder_than_average_lines}. It is cautious by design: a line that is only slightly harder needs more students before it is named.</li>
      <li><b>Limits.</b> These are simulated students (level ${esc(c.model.level)}; line difficulty ${esc(c.model.difficulty)}). No real class has used this page. Real answers also depend on how each question is worded, which the simulation leaves out.</li>
      <li><b>Reproduce.</b> <code>python tools/sim_class.py</code> rewrites <code>demo/class.json</code> (seed ${c.seed}).</li>
    </ul>`;
}

async function main() {
  let c;
  try {
    const r = await fetch('demo/class.json', { cache: 'no-store' });
    if (!r.ok) throw new Error(r.status);
    c = await r.json();
  } catch {
    $('#c-lede').innerHTML = 'No class data yet. Run <code>python tools/sim_class.py</code> to simulate a class.';
    return;
  }
  const T = c.totals;
  const flagged = c.lines.filter((l) => l.flagged);
  $('#c-lede').innerHTML =
    `A simulated class of <b>${c.students}</b> took the demo check on the same notes: <b>${T.mean_per_student}</b> questions per student on average, ` +
    `where a fixed test with the same error limits takes ${T.fixed_per_student}. ` +
    `<b>${flagged.length} of ${T.lines}</b> ${flagged.length === 1 ? 'line of the notes is' : 'lines of the notes are'} missed more often than the rest. ` +
    `${flagged.length === 1 ? 'That is the line' : 'Those are the lines'} to teach again.`;
  $('#c-body').innerHTML = notesMap(c) + reteach(c, flagged) + method(c);
}

main();
