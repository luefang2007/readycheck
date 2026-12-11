// Talks to a local Ollama server. Prompts and JSON schemas live in prompts.json,
// shared with tools/gen_bank.py so the live app and the demo bank use the same instructions.
// Every request starts with the same system prompt and "NOTES:\n<notes>", so Ollama can
// reuse the cached prefix and only process the short task at the end.

const OLLAMA = 'http://localhost:11434';
let prompts = null;

export async function loadPrompts() {
  if (!prompts) prompts = await (await fetch('prompts.json')).json();
  return prompts;
}

export async function engineStatus() {
  const p = await loadPrompts();
  try {
    const r = await fetch(`${OLLAMA}/api/tags`, { signal: AbortSignal.timeout(2500) });
    const j = await r.json();
    const has = (j.models || []).some((m) => m.name === p.model || m.model === p.model);
    return has ? { ok: true, model: p.model } : { ok: false, model: p.model, why: `${p.model} is not installed in Ollama` };
  } catch {
    return { ok: false, model: p.model, why: 'Ollama is not running on this computer' };
  }
}

const fill = (template, values) =>
  template.replace(/\{(\w+)\}/g, (m, k) => (k in values ? String(values[k]) : m));

async function chat(task, values) {
  const p = await loadPrompts();
  const spec = p[task];
  const body = {
    model: p.model,
    stream: false,
    think: false,
    format: spec.schema,
    messages: [
      { role: 'system', content: p.system },
      { role: 'user', content: fill(spec.user, values) },
    ],
    options: { ...p.options, ...(spec.options || {}) },
  };
  for (let attempt = 0; attempt < 2; attempt++) {
    const r = await fetch(`${OLLAMA}/api/chat`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    });
    if (!r.ok) throw new Error(`model returned ${r.status}`);
    const j = await r.json();
    try {
      return JSON.parse(j.message.content);
    } catch {
      /* malformed JSON: try once more */
    }
  }
  return {};
}

export async function extractTopics(notes) {
  const out = await chat('topics', { notes });
  return (out.topics || [])
    .filter((t) => t && t.title)
    .slice(0, 5)
    .map((t) => ({ title: String(t.title).trim(), summary: String(t.summary || '').trim() }));
}

function valid(q) {
  if (!q || typeof q.question !== 'string' || !q.question.trim()) return false;
  if (!Array.isArray(q.options) || q.options.length !== 4) return false;
  if (!Number.isInteger(q.answer) || q.answer < 0 || q.answer > 3) return false;
  return new Set(q.options.map((o) => String(o).trim().toLowerCase())).size === 4;
}

export async function writeQuestions(notes, topic, n, already = []) {
  const avoid = already.length
    ? '\n\nDo not repeat or reword these questions you already wrote:\n' + already.map((q) => '- ' + q).join('\n')
    : '';
  const out = await chat('questions', { notes, title: topic.title, summary: topic.summary, n, avoid });
  return (out.questions || []).filter(valid).map((q) => ({
    question: q.question.trim(),
    options: q.options.map((o) => String(o).trim()),
    answer: q.answer,
    explanation: String(q.explanation || '').trim(),
  }));
}

// Second pass: the model answers its own question without seeing the key.
// Questions where the two disagree are thrown out.
export async function selfCheck(notes, q) {
  const options = q.options.map((o, i) => `${i}) ${o}`).join('\n');
  const out = await chat('check', { notes, question: q.question, options });
  return out.answer === q.answer;
}
