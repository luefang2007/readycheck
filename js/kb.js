// The knowledge base. When a check ends, each topic's course lines and the questions missed on it
// are filed as one entry: in this browser (localStorage) and, through tools/serve.py, as a Markdown
// file in kb/ that any notes app can open. Nothing leaves the laptop.

const KEY = 'readycheck.kb';
const KEEP = 60;

export function loadKB() {
  try {
    const all = JSON.parse(localStorage.getItem(KEY) || '[]');
    return Array.isArray(all) ? all : [];
  } catch {
    return [];
  }
}

const clean = (s) => String(s ?? '').replace(/^\s*[-*]\s*/, '').replace(/\*+/g, '').replace(/\s+/g, ' ').trim();
const pad = (n) => String(n).padStart(2, '0');
// Local time, as the student reads it: 2026-12-11 13:10.
const localTime = (d) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}`;
const stamp = (d) => `${localTime(d).replace(' ', 'T').replace(':', '-')}-${pad(d.getSeconds())}`;
const VERDICT = { ready: 'Ready', review: 'Review', borderline: 'Borderline' };

// One entry per finished check. `log` items are { topic, q, picked, ok } as app.js records them.
export function buildEntry({ topics, log, sources, mode, source, summary = null }) {
  const now = new Date();
  const allLines = sources ? [...sources.lines.values()] : [];
  const entryTopics = topics.map((t, ti) => {
    const asked = log.filter((e) => e.topic === ti);
    const wrong = asked.filter((e) => !e.ok);
    const missedIds = new Set(wrong.flatMap((e) => e.q.lines || []));
    const testedIds = new Set(asked.flatMap((e) => e.q.lines || []));
    let lines = allLines.filter((l) => l.section === ti + 1);
    if (!lines.length) lines = allLines.filter((l) => testedIds.has(l.id));
    return {
      title: t.title,
      summary: t.summary || '',
      verdict: t.verdict || null,
      n: t.n,
      right: t.right,
      lines: lines.map((l) => ({ id: l.id, text: clean(l.text), missed: missedIds.has(l.id), tested: testedIds.has(l.id) })),
      misses: wrong.map((e) => ({
        question: e.q.question,
        picked: e.q.options[e.picked],
        answer: e.q.options[e.q.answer],
        explanation: e.q.explanation || '',
        lines: e.q.lines || [],
      })),
    };
  });
  const entry = { id: stamp(now), date: now.toISOString(), when: localTime(now), source: source || 'Your notes', mode, topics: entryTopics, summary };
  entry.markdown = toMarkdown(entry);
  return entry;
}

export function toMarkdown(e) {
  const when = e.when || e.date.slice(0, 16).replace('T', ' ');
  const out = [
    `# ${e.source}`,
    '',
    `ReadyCheck, ${when}${e.mode === 'demo' ? ' (instant demo)' : ''}. One section per topic: the verdict, the course lines it tested, and every question missed.`,
    '',
  ];
  for (const t of e.topics) {
    out.push(`## ${t.title}`, '', `**${VERDICT[t.verdict] || 'Not finished'}**, ${t.right} of ${t.n} right.${t.summary ? ' ' + clean(t.summary) : ''}`, '');
    if (t.lines.length) {
      out.push('### Course lines', '');
      for (const l of t.lines) out.push(`- ${l.missed ? '**Re-read:** ' : ''}${l.text}${l.missed ? '' : l.tested ? ' ✓' : ''}`);
      out.push('');
    }
    if (t.misses.length) {
      out.push('### Questions missed', '');
      t.misses.forEach((m, i) => {
        out.push(`${i + 1}. ${clean(m.question)}`, `   - Your answer: ~~${clean(m.picked)}~~`, `   - Right answer: **${clean(m.answer)}**`);
        if (m.explanation) out.push(`   - Why: ${clean(m.explanation)}`);
      });
      out.push('');
    } else {
      out.push('No questions missed.', '');
    }
  }
  return out.join('\n');
}

// Returns { local: true, file: 'kb/….md' | null }.
export async function saveEntry(entry) {
  const all = loadKB().filter((x) => x.id !== entry.id);
  all.unshift(entry);
  try {
    localStorage.setItem(KEY, JSON.stringify(all.slice(0, KEEP)));
  } catch {
    /* storage full or blocked: the file copy below still works */
  }
  try {
    const r = await fetch('kb', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ id: entry.id, markdown: entry.markdown }),
    });
    if (!r.ok) return { local: true, file: null };
    const j = await r.json();
    return { local: true, file: j.file || null };
  } catch {
    return { local: true, file: null };
  }
}
