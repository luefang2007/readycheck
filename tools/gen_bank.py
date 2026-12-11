"""Pre-generate a question bank from a notes file, using the same prompts as the app.

The app writes questions live in the browser. This script does the same work ahead of
time so the "instant demo" (and the GitHub Pages copy) runs without a local model.

Usage:
    python tools/gen_bank.py demo/notes_microecon.md demo/bank.json --per-topic 20
"""
import argparse
import json
import re
import sys
import time
import urllib.request
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
P = json.loads((ROOT / "prompts.json").read_text(encoding="utf-8"))
OLLAMA = "http://localhost:11434/api/chat"


def fill(template, **values):
    return re.sub(r"\{(\w+)\}", lambda m: str(values.get(m.group(1), m.group(0))), template)


def chat(task, **values):
    spec = P[task]
    body = {
        "model": P["model"],
        "stream": False,
        "think": False,
        "format": spec["schema"],
        "messages": [
            {"role": "system", "content": P["system"]},
            {"role": "user", "content": fill(spec["user"], **values)},
        ],
        "options": {**P["options"], **spec.get("options", {})},
    }
    req = urllib.request.Request(
        OLLAMA, data=json.dumps(body).encode("utf-8"), headers={"Content-Type": "application/json"}
    )
    for attempt in range(3):
        try:
            with urllib.request.urlopen(req, timeout=600) as resp:
                out = json.loads(resp.read())
            return json.loads(out["message"]["content"])
        except (json.JSONDecodeError, KeyError) as err:
            print(f"  bad JSON from model ({err}); retry {attempt + 1}", file=sys.stderr)
    return {}


def valid(q):
    try:
        opts = [str(o).strip() for o in q["options"]]
        return (
            isinstance(q["question"], str)
            and q["question"].strip()
            and len(opts) == 4
            and len({o.lower() for o in opts}) == 4
            and isinstance(q["answer"], int)
            and 0 <= q["answer"] < 4
        )
    except (KeyError, TypeError):
        return False


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("notes")
    ap.add_argument("out")
    ap.add_argument("--per-topic", type=int, default=20)
    ap.add_argument("--batch", type=int, default=5)
    a = ap.parse_args()

    notes = Path(a.notes).read_text(encoding="utf-8")
    t0 = time.time()
    topics = chat("topics", notes=notes).get("topics", [])[:5]
    print(f"{len(topics)} topics in {time.time() - t0:.0f}s: " + " | ".join(t["title"] for t in topics), flush=True)

    stats = {"written": 0, "invalid": 0, "failed_self_check": 0, "kept": 0}
    bank_topics = []
    for t in topics:
        kept, tries = [], 0
        while len(kept) < a.per_topic and tries < 10:
            tries += 1
            avoid = ""
            if kept:
                avoid = "\n\nDo not repeat or reword these questions you already wrote:\n" + "\n".join(
                    "- " + q["question"] for q in kept
                )
            batch = chat(
                "questions", notes=notes, title=t["title"], summary=t["summary"], n=a.batch, avoid=avoid
            ).get("questions", [])
            for q in batch:
                stats["written"] += 1
                if not valid(q):
                    stats["invalid"] += 1
                    continue
                listing = "\n".join(f"{i}) {o}" for i, o in enumerate(q["options"]))
                if chat("check", notes=notes, question=q["question"], options=listing).get("answer") != q["answer"]:
                    stats["failed_self_check"] += 1
                    continue
                kept.append({k: q[k] for k in ("question", "options", "answer", "explanation")})
                stats["kept"] += 1
                if len(kept) >= a.per_topic:
                    break
        bank_topics.append({"title": t["title"], "summary": t["summary"], "questions": kept})
        print(f"  {t['title']}: {len(kept)} questions ({time.time() - t0:.0f}s)", flush=True)

    bank = {
        "notes": Path(a.notes).as_posix(),
        "model": P["model"],
        "generated": time.strftime("%Y-%m-%d %H:%M"),
        "seconds": round(time.time() - t0),
        "stats": stats,
        "topics": bank_topics,
    }
    Path(a.out).write_text(json.dumps(bank, indent=1, ensure_ascii=False), encoding="utf-8")
    print(f"wrote {a.out}: {stats}", flush=True)


if __name__ == "__main__":
    main()
