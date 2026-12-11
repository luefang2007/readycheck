"""Audit a question bank with a second model from a different family.

The writer model (qwen3.8:27b) re-answering its own questions rejected 0 of 80. This script asks
an independent checker (default gemma4:31b) instead. For every question the checker sees the
notes with numbered lines and the four options in a seeded random order, without the key, and returns:
  - for each option, whether it is a correct answer according to the notes;
  - the single best answer (it may decline: when it marks every option wrong it sometimes returns -1);
  - the line number(s) of the notes that the best answer depends on.

Gate rule, fixed before any result was seen:
  pass = the checker's best answer is the key AND the key is the only option it marks correct.

Two banks are audited: the bank exactly as the writer produced it (read from git) and the
current demo/bank.json. Output:
  demo/audit.json    per-question results, counts, and a comparison with demo/review_log.md
  demo/sources.json  the numbered note lines and the source line(s) of each question in the current bank

Usage:
    python tools/audit_bank.py
    python tools/audit_bank.py --checker gemma4:31b --raw-rev 685845c
"""
import argparse
import hashlib
import json
import math
import random
import re
import subprocess
import sys
import time
import urllib.error
import urllib.request
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
OLLAMA = "http://localhost:11434"
SEED = 20261211
EMBEDDER = "qwen3-embedding:0.6b"

SYSTEM = "You are a careful exam reviewer. You judge questions only against the notes you are given."
TASK = (
    "TASK: Review the multiple-choice question below against the notes.\n"
    '- "correct": four true/false values, one per option in the order shown. true means the option is a '
    "correct answer to the question according to the notes. More than one can be true, and all can be false.\n"
    '- "best": the index (0-3) of the single best answer.\n'
    '- "lines": the line number or numbers (the N in [LN]) that the best answer depends on. Give one or two. '
    "Give an empty list if the notes do not cover the question."
)
SCHEMA = {
    "type": "object",
    "properties": {
        "correct": {"type": "array", "items": {"type": "boolean"}, "minItems": 4, "maxItems": 4},
        "best": {"type": "integer"},
        "lines": {"type": "array", "items": {"type": "integer"}},
    },
    "required": ["correct", "best", "lines"],
}


def post(path, body, timeout=900):
    req = urllib.request.Request(
        OLLAMA + path, data=json.dumps(body).encode("utf-8"), headers={"Content-Type": "application/json"}
    )
    with urllib.request.urlopen(req, timeout=timeout) as resp:
        return json.loads(resp.read())


def number_notes(text):
    """Number every bullet line: '- text' becomes '[L3] text'. Headings ('## ...') start a new section."""
    lines, out, section, title = [], [], 0, ""
    for file_line, raw in enumerate(text.splitlines(), 1):
        m = re.match(r"^##\s+(.*)$", raw)
        if m:
            section += 1
            title = m.group(1).strip()
        if raw.startswith("- "):
            k = len(lines) + 1
            body = raw[2:].strip()
            lines.append({"id": k, "file_line": file_line, "section": section, "section_title": title, "text": body})
            out.append(f"[L{k}] {body}")
        else:
            out.append(raw)
    return lines, "\n".join(out)


def qhash(q):
    blob = json.dumps([q["question"], q["options"], q["answer"]], ensure_ascii=False)
    return hashlib.sha1(blob.encode("utf-8")).hexdigest()[:12]


def bank_items(bank):
    return [
        {"id": f"T{ti + 1}Q{qi + 1}", "topic": ti, "index": qi, "hash": qhash(q), "q": q}
        for ti, t in enumerate(bank["topics"])
        for qi, q in enumerate(t["questions"])
    ]


def read_review_log(path):
    """Labels from the proofreading log: which questions were changed and why.

    An entry whose tag mentions the audit, such as "[rewrite, after the second-model audit]", was made
    because of this script's output. It is marked `after_audit` and kept out of the comparison between
    the checker and the proofread, which would otherwise be circular.
    """
    labels = {}
    if not path.exists():
        return labels
    for line in path.read_text(encoding="utf-8").splitlines():
        m = re.match(r"^- T(\d+)Q(\d+) \[([^\]]+)\]: (.*)$", line)
        if not m:
            continue
        bracket, text = m.group(3).lower(), m.group(4).lower()
        tag = re.split(r"[,\s]", bracket)[0]
        kinds = []
        if tag == "key":
            kinds.append("wrong_key")
        if "two options were correct" in text:
            kinds.append("two_correct")
        if "off-topic" in text or "belonged to topic" in text or "belongs to topic" in text:
            kinds.append("off_topic")
        if "duplicate" in text:
            kinds.append("duplicate")
        labels[f"T{m.group(1)}Q{m.group(2)}"] = {"tag": tag, "kinds": kinds or ["other_reword"], "after_audit": "audit" in bracket}
    return labels


class Checker:
    def __init__(self, model, numbered_notes, n_lines):
        self.model = model
        self.prefix = f"NOTES (each bullet starts with its line number):\n{numbered_notes}\n\n{TASK}\n\n"
        self.n_lines = n_lines
        self.think = False  # dropped if the model does not accept the field
        self.tokens = 0
        self.calls = 0

    def _ask(self, user, seed):
        body = {
            "model": self.model,
            "stream": False,
            "format": SCHEMA,
            "messages": [{"role": "system", "content": SYSTEM}, {"role": "user", "content": user}],
            "options": {"temperature": 0, "num_ctx": 8192, "seed": seed},
        }
        if self.think is not None:
            body["think"] = self.think
        try:
            out = post("/api/chat", body)
        except urllib.error.HTTPError as err:
            detail = err.read().decode("utf-8", "replace")
            if self.think is not None and "think" in detail.lower():
                self.think = None
                return self._ask(user, seed)
            raise RuntimeError(f"Ollama {err.code}: {detail}") from err
        self.tokens += out.get("eval_count", 0)
        self.calls += 1
        return json.loads(out["message"]["content"])

    def review(self, q, h):
        order = [0, 1, 2, 3]
        random.Random(f"{SEED}:{h}").shuffle(order)
        shown = "\n".join(f"{k}) {q['options'][o]}" for k, o in enumerate(order))
        user = f"{self.prefix}QUESTION: {q['question']}\nOPTIONS:\n{shown}"
        for attempt in range(3):
            try:
                r = self._ask(user, SEED + attempt)
            except (json.JSONDecodeError, KeyError):
                continue
            c, b = r.get("correct"), r.get("best")
            if not (isinstance(c, list) and len(c) == 4 and all(isinstance(x, bool) for x in c)):
                continue
            correct = [False] * 4
            for k, o in enumerate(order):
                correct[o] = c[k]
            if not (isinstance(b, int) and 0 <= b < 4):
                if any(c):
                    continue  # malformed: some option marked correct but no usable best answer
                b = None  # the checker marks every option wrong and names no best answer (it returns -1)
            lines = []
            for x in r.get("lines") or []:
                if isinstance(x, int) and 1 <= x <= self.n_lines and x not in lines:
                    lines.append(x)
            return {"order": order, "correct": correct, "best": None if b is None else order[b], "lines": lines[:2]}
        return None


def judge(item, r, lines, n_topics):
    """Apply the gate rule to one checker answer."""
    key = item["q"]["answer"]
    marked = [i for i in range(4) if r["correct"][i]]
    reasons = []
    if r["best"] != key:
        reasons.append("best_differs")
    if not marked:
        reasons.append("none_correct")
    elif len(marked) > 1:
        reasons.append("several_correct")
    elif marked[0] != key and "best_differs" not in reasons:
        reasons.append("best_differs")
    sections = [lines[x - 1]["section"] for x in r["lines"]]
    n_sections = max((ln["section"] for ln in lines), default=0)
    if not r["lines"]:
        on_topic = None
    elif n_sections == n_topics:
        on_topic = (item["topic"] + 1) in sections
    else:
        on_topic = None  # topics do not map one-to-one onto note sections
    return {"pass": not reasons, "reasons": reasons, "on_topic": on_topic}


def summarize(items, res, lines, n_topics, labels=None, other_hashes=()):
    """Counts for one bank. `grid` has one row per question, in bank order, for drawing."""
    s = {
        "n": len(items), "audited": 0, "pass": 0, "fail": 0,
        "best_differs": 0, "several_correct": 0, "none_correct": 0,
        "off_topic": 0, "no_source": 0, "failed": [], "off_topic_ids": [], "grid": [],
    }
    per_topic = [dict() for _ in range(n_topics)]
    for it in items:
        r = res.get(it["hash"])
        row = {"id": it["id"], "topic": it["topic"], "index": it["index"],
               "in_other_bank": it["hash"] in other_hashes,
               "proofread": (labels.get(it["id"], {}).get("kinds") if labels is not None else None)}
        if r:
            row.update({"pass": r["pass"], "reasons": r["reasons"], "on_topic": r["on_topic"], "lines": r["lines"]})
        s["grid"].append(row)
        if not r:
            continue
        s["audited"] += 1
        s["pass" if r["pass"] else "fail"] += 1
        for why in r["reasons"]:
            s[why] += 1
        if not r["pass"]:
            s["failed"].append({"id": it["id"], "reasons": r["reasons"], "key": it["q"]["answer"], "best": r["best"], "correct": r["correct"]})
        if r["on_topic"] is False:
            s["off_topic"] += 1
            s["off_topic_ids"].append(it["id"])
        if not r["lines"]:
            s["no_source"] += 1
        else:
            own = [x for x in r["lines"] if lines[x - 1]["section"] == it["topic"] + 1]
            if own:
                per_topic[it["topic"]][own[0]] = per_topic[it["topic"]].get(own[0], 0) + 1
    cov = []
    for ti in range(n_topics):
        ids = [ln["id"] for ln in lines if ln["section"] == ti + 1]
        counts = {str(i): per_topic[ti].get(i, 0) for i in ids}
        cov.append({
            "topic": ti,
            "lines_total": len(ids),
            "lines_asked": sum(1 for i in ids if per_topic[ti].get(i, 0)),
            "never_asked": [i for i in ids if not per_topic[ti].get(i, 0)],
            "most_on_one_line": max(counts.values(), default=0),
            "questions_per_line": counts,
        })
    s["coverage"] = cov
    s["lines_total"] = sum(c["lines_total"] for c in cov)
    s["lines_asked"] = sum(c["lines_asked"] for c in cov)
    return s


def cosine(a, b):
    return sum(x * y for x, y in zip(a, b)) / math.sqrt(sum(x * x for x in a) * sum(y * y for y in b))


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--bank", default="demo/bank.json")
    ap.add_argument("--notes", default="demo/notes_microecon.md")
    ap.add_argument("--review-log", default="demo/review_log.md")
    ap.add_argument("--raw-rev", default="685845c", help="git revision with the bank as the writer model produced it")
    ap.add_argument("--checker", default="gemma4:31b")
    a = ap.parse_args()

    t0 = time.time()
    notes = (ROOT / a.notes).read_text(encoding="utf-8")
    lines, numbered = number_notes(notes)
    bank = json.loads((ROOT / a.bank).read_text(encoding="utf-8"))
    cur = bank_items(bank)
    n_topics = len(bank["topics"])
    raw_text = subprocess.run(
        ["git", "show", f"{a.raw_rev}:{a.bank}"], cwd=ROOT, capture_output=True, encoding="utf-8", check=True
    ).stdout
    raw = bank_items(json.loads(raw_text))
    log = read_review_log(ROOT / a.review_log)
    labels = {i: lab for i, lab in log.items() if not lab["after_audit"]}  # the proofread done before this audit
    print(f"{len(lines)} note lines in {max(ln['section'] for ln in lines)} sections; "
          f"{len(cur)} current questions, {len(raw)} as written; {len(labels)} proofread labels", flush=True)

    # 1. Source line by embedding similarity (a cross-check on the checker's cited line). Done first,
    #    because the embedder and the checker do not fit in GPU memory together.
    texts = [ln["text"] for ln in lines] + [
        f"{it['q']['question']} {it['q']['options'][it['q']['answer']]} {it['q'].get('explanation', '')}" for it in cur
    ]
    emb = post("/api/embed", {"model": EMBEDDER, "input": texts})["embeddings"]
    line_vecs, q_vecs = emb[: len(lines)], emb[len(lines):]
    embed_line = {}
    for it, v in zip(cur, q_vecs):
        sims = [cosine(v, lv) for lv in line_vecs]
        embed_line[it["hash"]] = sims.index(max(sims)) + 1
    try:
        post("/api/generate", {"model": EMBEDDER, "keep_alive": 0})  # free GPU memory for the checker
    except Exception:
        pass
    print(f"embedding cross-check ready ({time.time() - t0:.0f}s)", flush=True)

    # 2. Checker pass. Order: questions in both banks, then current only, then as-written only.
    cache_path = ROOT / "out" / "audit_cache.json"
    cache_path.parent.mkdir(exist_ok=True)
    cache, spent = {}, 0.0
    if cache_path.exists():
        saved = json.loads(cache_path.read_text(encoding="utf-8"))
        if saved.get("checker") == a.checker and saved.get("seed") == SEED:
            cache, spent = saved["answers"], saved.get("checker_seconds", 0.0)
    cur_h, raw_h = {it["hash"] for it in cur}, {it["hash"] for it in raw}
    todo, seen = [], set()
    for group in ([it for it in cur if it["hash"] in raw_h], [it for it in cur if it["hash"] not in raw_h],
                  [it for it in raw if it["hash"] not in cur_h]):
        for it in group:
            if it["hash"] not in seen:
                seen.add(it["hash"])
                todo.append(it)
    print(f"{len(todo)} distinct questions to check with {a.checker} ({len(cache)} cached)", flush=True)
    chk = Checker(a.checker, numbered, len(lines))
    t1 = time.time()
    for n, it in enumerate(todo, 1):
        if it["hash"] in cache:
            continue
        t2 = time.time()
        r = chk.review(it["q"], it["hash"])
        spent += time.time() - t2
        if r is None:
            print(f"  {n}/{len(todo)} {it['id']}: no valid answer from the checker", flush=True)
            continue
        cache[it["hash"]] = r
        cache_path.write_text(json.dumps({"checker": a.checker, "seed": SEED, "checker_seconds": round(spent, 1), "answers": cache}), encoding="utf-8")
        if n % 5 == 0 or n == 1:
            print(f"  {n}/{len(todo)} ({time.time() - t1:.0f}s)", flush=True)

    # 3. Judge, count, compare with the proofreading log.
    res = {}
    for it in cur + raw:
        if it["hash"] in cache and it["hash"] not in res:
            res[it["hash"]] = {**cache[it["hash"]], **judge(it, cache[it["hash"]], lines, n_topics)}
    s_raw = summarize(raw, res, lines, n_topics, labels=labels, other_hashes=cur_h)
    s_cur = summarize(cur, res, lines, n_topics, other_hashes=raw_h)

    raw_by_id = {it["id"]: it for it in raw}
    vs = {}
    for kind in ("wrong_key", "two_correct", "other_reword", "off_topic", "duplicate"):
        ids = [i for i, lab in labels.items() if kind in lab["kinds"] and i in raw_by_id]
        gate = [i for i in ids if raw_by_id[i]["hash"] in res and not res[raw_by_id[i]["hash"]]["pass"]]
        off = [i for i in ids if raw_by_id[i]["hash"] in res and res[raw_by_id[i]["hash"]]["on_topic"] is False]
        vs[kind] = {"labelled": ids, "failed_gate": gate, "flagged_off_topic": off}
    untouched = [it for it in raw if it["id"] not in labels]
    vs["unchanged_by_proofread"] = {
        "n": len(untouched),
        "failed_gate": [it["id"] for it in untouched if it["hash"] in res and not res[it["hash"]]["pass"]],
        "flagged_off_topic": [it["id"] for it in untouched if it["hash"] in res and res[it["hash"]]["on_topic"] is False],
    }

    def flagged(summary):
        return sorted({f["id"] for f in summary["failed"]} | set(summary["off_topic_ids"]))

    def cited(summary):
        return len({x for row in summary["grid"] for x in row.get("lines") or []})

    changed = {i for i in labels if i in raw_by_id}
    counts = {
        "written": len(raw),
        "writer_self_check_rejected": (bank.get("stats") or {}).get("failed_self_check"),
        "as_written_flagged": len(flagged(s_raw)),
        "as_written_failed_answer_check": s_raw["fail"],
        "as_written_off_topic": s_raw["off_topic"],
        "proofread_changed": len(changed),
        "changed_after_audit": sorted(i for i, lab in log.items() if lab["after_audit"]),
        "flagged_and_changed_by_proofread": len(set(flagged(s_raw)) & changed),
        "flagged_not_changed_by_proofread": sorted(set(flagged(s_raw)) - changed),
        "current_questions": len(cur),
        "current_flagged": flagged(s_cur),
        "current_failed_answer_check": s_cur["fail"],
        "current_off_topic": s_cur["off_topic"],
        "note_lines": len(lines),
        "as_written_lines_cited": cited(s_raw),
        "current_lines_cited": cited(s_cur),
    }
    audit = {
        "checker": a.checker,
        "writer": bank.get("model"),
        "generated": time.strftime("%Y-%m-%d %H:%M"),
        "checker_seconds": round(spent),
        "seed": SEED,
        "rule": "pass = the checker's best answer is the key AND the key is the only option it marks correct. "
                "The checker sees the options in a seeded random order and never sees the key.",
        "writer_self_check": bank.get("stats"),
        "counts": counts,
        "as_written": {"source": f"git {a.raw_rev}:{a.bank}", **s_raw},
        "current": {"source": a.bank, **s_cur},
        "vs_proofread": vs,
        "questions": {
            it["hash"]: {"ids": sorted({f"{name}:{x['id']}" for name, group in (("as_written", raw), ("current", cur)) for x in group if x["hash"] == it["hash"]}),
                         **res[it["hash"]]}
            for it in cur + raw if it["hash"] in res
        },
    }
    (ROOT / "demo" / "audit.json").write_text(json.dumps(audit, indent=1, ensure_ascii=False), encoding="utf-8")

    tagged = []
    for it in cur:
        r = res.get(it["hash"])
        if not r:
            continue
        e = embed_line[it["hash"]]
        tagged.append({"id": it["id"], "topic": it["topic"], "index": it["index"], "hash": it["hash"],
                       "lines": r["lines"], "embed_line": e, "agree": e in r["lines"]})
    sources = {
        "notes": a.notes,
        "tagger": a.checker,
        "cross_check": EMBEDDER,
        "how": "lines = the note line(s) the checker says the right answer depends on; embed_line = the note line "
               "most similar to the question, its right answer and its explanation; agree = embed_line is in lines.",
        "summary": {"questions": len(cur), "tagged": sum(1 for x in tagged if x["lines"]),
                    "agree": sum(1 for x in tagged if x["agree"])},
        "lines": lines,
        "questions": tagged,
    }
    (ROOT / "demo" / "sources.json").write_text(json.dumps(sources, indent=1, ensure_ascii=False), encoding="utf-8")

    def brief(s):
        return {k: s[k] for k in ("n", "audited", "pass", "fail", "best_differs", "several_correct", "none_correct", "off_topic", "no_source", "lines_asked", "lines_total")}

    print(f"done in {time.time() - t0:.0f}s; checker calls {chk.calls}, output tokens {chk.tokens}", flush=True)
    print("as written:", brief(s_raw), flush=True)
    print("  failed:", [f["id"] + ":" + "+".join(f["reasons"]) for f in s_raw["failed"]], flush=True)
    print("  off topic:", s_raw["off_topic_ids"], flush=True)
    print("current:   ", brief(s_cur), flush=True)
    print("  failed:", [f["id"] + ":" + "+".join(f["reasons"]) for f in s_cur["failed"]], flush=True)
    print("  off topic:", s_cur["off_topic_ids"], flush=True)
    print("vs proofread:", json.dumps({k: {kk: (len(vv) if isinstance(vv, list) else vv) for kk, vv in v.items()} for k, v in vs.items()}), flush=True)
    print("  detail:", json.dumps(vs), flush=True)
    print("sources:", sources["summary"], flush=True)
    print("counts:", json.dumps(counts), flush=True)


if __name__ == "__main__":
    sys.exit(main())
