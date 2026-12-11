// Evidence chart: the running log-likelihood-ratio evidence for one topic, drawn between
// the Review line (bottom) and the Ready line (top). Returns an SVG string.
//
// evidenceSVG(test, path, { width, height, ghosts, outcomes, verdict })
//   test     — from makeTest() in sprt.js
//   path     — evidence values, starting with 0, one more entry per answer
//   outcomes — optional booleans (true = right answer) for dot colours; inferred from the path if absent
//   ghosts   — optional earlier paths, drawn faint
//   verdict  — optional 'ready' | 'review' | 'borderline', colours the last point

const C = {
  ink: '#14213d', muted: '#5c6478', line: '#e4ddcf', paper: '#fffdf8',
  b1: '#e6eef8', b2: '#bcd2ee', b4: '#3f72b8', b5: '#1d3f7a',
  warm: '#c4583a', warm1: '#f7e4dc', amber: '#a87a22',
};

const f = (v) => v.toFixed(1);

export function evidenceSVG(test, path = [0], opts = {}) {
  const { width = 560, height = 300, ghosts = [], outcomes = null, verdict = null } = opts;
  const padL = 34, padR = 14, padT = 10, padB = 30;
  const lo = test.B + test.down - 0.15;
  const hi = test.A + test.up + 0.25;
  const x = (n) => padL + (n / test.maxQ) * (width - padL - padR);
  const y = (v) => padT + ((hi - v) / (hi - lo)) * (height - padT - padB);
  const right = x(test.maxQ);
  const out = [];

  out.push(`<svg viewBox="0 0 ${width} ${height}" xmlns="http://www.w3.org/2000/svg" role="img" aria-label="Evidence chart" font-family="Inter, Segoe UI, system-ui, sans-serif">`);
  // bands
  out.push(`<rect x="${padL}" y="${f(y(hi))}" width="${f(right - padL)}" height="${f(y(test.A) - y(hi))}" fill="${C.b1}"/>`);
  out.push(`<rect x="${padL}" y="${f(y(test.B))}" width="${f(right - padL)}" height="${f(y(lo) - y(test.B))}" fill="${C.warm1}"/>`);
  out.push(`<text x="${padL + 8}" y="${f(y(hi) + 15)}" font-size="11" font-weight="700" letter-spacing="1" fill="${C.b5}">READY</text>`);
  out.push(`<text x="${padL + 8}" y="${f(y(lo) - 7)}" font-size="11" font-weight="700" letter-spacing="1" fill="${C.warm}">REVIEW</text>`);
  // boundary lines and the start line
  out.push(`<line x1="${padL}" x2="${f(right)}" y1="${f(y(test.A))}" y2="${f(y(test.A))}" stroke="${C.b4}" stroke-width="1.5"/>`);
  out.push(`<line x1="${padL}" x2="${f(right)}" y1="${f(y(test.B))}" y2="${f(y(test.B))}" stroke="${C.warm}" stroke-width="1.5"/>`);
  out.push(`<line x1="${padL}" x2="${f(right)}" y1="${f(y(0))}" y2="${f(y(0))}" stroke="${C.line}" stroke-width="1" stroke-dasharray="3 4"/>`);
  out.push(`<line x1="${f(right)}" x2="${f(right)}" y1="${f(y(hi))}" y2="${f(y(lo))}" stroke="${C.amber}" stroke-width="1" stroke-dasharray="2 3"/>`);
  // rotated, just outside the plot, so an evidence path never runs over it
  out.push(`<text transform="translate(${f(right + 10)} ${f(y(0))}) rotate(-90)" font-size="9.5" text-anchor="middle" fill="${C.amber}">stop: borderline</text>`);
  // x axis
  for (let n = 0; n <= test.maxQ; n += 5) {
    out.push(`<text x="${f(x(n))}" y="${height - 12}" font-size="10.5" text-anchor="middle" fill="${C.muted}">${n}</text>`);
  }
  out.push(`<text x="${f((padL + right) / 2)}" y="${height - 1}" font-size="10.5" text-anchor="middle" fill="${C.muted}">questions answered</text>`);
  out.push(`<text x="${padL - 6}" y="${f(y(0) + 4)}" font-size="10.5" text-anchor="end" fill="${C.muted}">0</text>`);

  const line = (p) => p.map((v, i) => `${f(x(i))},${f(y(v))}`).join(' ');
  for (const g of ghosts) {
    if (g.length > 1) out.push(`<polyline points="${line(g)}" fill="none" stroke="${C.b2}" stroke-width="1.4" stroke-linejoin="round" opacity="0.8"/>`);
  }
  if (path.length > 1) {
    out.push(`<polyline points="${line(path)}" fill="none" stroke="${C.ink}" stroke-width="2.2" stroke-linejoin="round"/>`);
  }
  for (let i = 1; i < path.length; i++) {
    const ok = outcomes ? outcomes[i - 1] : path[i] > path[i - 1];
    const last = i === path.length - 1;
    let fill = ok ? C.b4 : C.warm;
    if (last && verdict === 'ready') fill = C.b5;
    if (last && verdict === 'borderline') fill = C.amber;
    out.push(`<circle cx="${f(x(i))}" cy="${f(y(path[i]))}" r="${last ? 6 : 3.6}" fill="${fill}" stroke="${C.paper}" stroke-width="${last ? 2 : 1}"/>`);
  }
  if (path.length === 1) {
    out.push(`<circle cx="${f(x(0))}" cy="${f(y(0))}" r="5" fill="${C.ink}" stroke="${C.paper}" stroke-width="2"/>`);
  }
  out.push('</svg>');
  return out.join('');
}
