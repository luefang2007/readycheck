// ReadyCheck · knowledge base viewer (kb.html).
// Reads the entries js/kb.js saves after every check: localStorage "readycheck.kb", an array, newest first.
// entry = { id, date, source, mode, topics: [{ title, verdict, n, right,
//           lines: [{ id, text, missed }], misses: [{ question, picked, answer, explanation }] }], markdown }

const KEY = 'readycheck.kb';
const SHORT = { ready: 'Ready', review: 'Review', borderline: 'Borderline' };
const esc = (s) => String(s ?? '').replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]);
const clean = (s) => String(s ?? '').replace(/^\s*-\s*/, '').replace(/\*+/g, '');
const plural = (n, one, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;

function load() {
  try {
    const a = JSON.parse(localStorage.getItem(KEY) || '[]');
    if (!Array.isArray(a)) return [];
    // Newest first, whatever order they were saved in.
    return a.filter((e) => e && typeof e === 'object').sort((x, y) => String(y.date || '').localeCompare(String(x.date || '')));
  } catch {
    return [];
  }
}

function when(iso) {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return esc(iso || '');
  return d.toLocaleString('en-US', { year: 'numeric', month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' });
}

function topicHTML(t) {
  const v = t.verdict && SHORT[t.verdict] ? t.verdict : null;
  const badge = v ? `<span class="badge ${v}">${SHORT[v]}</span>` : '<span class="badge pending">Not finished</span>';
  const lines = (t.lines || []).length
    ? `<ol class="klines">${t.lines
        .map((l) => `<li class="kline${l.missed ? ' missed' : ''}"><span class="kid">${esc(l.id)}</span><span class="ktext">${esc(clean(l.text))}</span></li>`)
        .join('')}</ol>`
    : '';
  const misses = (t.misses || []).length
    ? `<div class="kmiss-h">${plural(t.misses.length, 'missed question')}</div><ul class="kmisses">${t.misses
        .map(
          (m) => `<li><div class="kq">${esc(m.question)}</div>
            <div class="ka"><span class="lbl">Your answer</span> <s>${esc(m.picked ?? 'no answer')}</s></div>
            <div class="ka"><span class="lbl">Right answer</span> <b>${esc(m.answer)}</b></div>
            ${m.explanation ? `<div class="kwhy">${esc(m.explanation)}</div>` : ''}</li>`,
        )
        .join('')}</ul>`
    : '<p class="knomiss">No missed questions.</p>';
  return `<section class="ktopic">
      <h3><span>${esc(t.title)}</span>${badge}</h3>
      <p class="kcount">${Number(t.right) || 0} of ${Number(t.n) || 0} right</p>
      ${lines}
      ${misses}
    </section>`;
}

function entryHTML(e, i) {
  const topics = e.topics || [];
  const missedLines = topics.reduce((s, t) => s + (t.lines || []).filter((l) => l.missed).length, 0);
  return `<article class="kentry" id="kb-${esc(e.id)}">
      <header class="khead">
        <div><span class="kdate">${when(e.date)}</span> · <span class="ksource">${esc(e.source || 'Untitled notes')}</span>${e.mode === 'demo' ? ' <span class="kmode">demo</span>' : ''}</div>
        <div class="kmeta">${plural(topics.length, 'topic')} · ${plural(missedLines, 'line')} to re-read${e.markdown ? ` · <a href="#" class="kdl" data-i="${i}">Download .md</a>` : ''}</div>
      </header>
      <div class="ktopics">${topics.map(topicHTML).join('')}</div>
    </article>`;
}

function render() {
  const entries = load();
  const lede = document.getElementById('kb-lede');
  const body = document.getElementById('kb-body');
  if (!entries.length) {
    lede.textContent = '';
    body.innerHTML = '<p class="kempty">No checks yet. Finish a check and it lands here.</p>';
    return;
  }
  const topics = entries.reduce((s, e) => s + (e.topics || []).length, 0);
  lede.innerHTML = `<b>${plural(entries.length, 'check')}</b>, <b>${plural(topics, 'topic')}</b>. After each check the lines of your notes it tested and the questions you missed are filed here, newest first. Lines in red are the ones to re-read.`;
  body.innerHTML = entries.map(entryHTML).join('');
  body.onclick = (ev) => {
    const a = ev.target.closest('a.kdl');
    if (!a) return;
    ev.preventDefault();
    const e = entries[Number(a.dataset.i)];
    if (!e || !e.markdown) return;
    const url = URL.createObjectURL(new Blob([e.markdown], { type: 'text/markdown;charset=utf-8' }));
    const link = Object.assign(document.createElement('a'), { href: url, download: `readycheck-${e.id || 'check'}.md` });
    document.body.appendChild(link);
    link.click();
    link.remove();
    setTimeout(() => URL.revokeObjectURL(url), 2000);
  };
}

render();
// Another tab finishing a check updates the list.
window.addEventListener('storage', (ev) => {
  if (ev.key === KEY) render();
});
