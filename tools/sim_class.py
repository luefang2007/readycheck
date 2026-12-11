"""Simulate a class taking the demo check, for the instructor view (class.html).

No real students are involved. Each simulated student has a level and each note line has a
difficulty. The chance of answering a question right is the student's level plus the average
difficulty of the note lines the question tests, clipped to [0.05, 0.98]. Every student then takes the real check:
the demo bank, questions rotated so each note line is asked once before any repeats, and the
app's stopping rule with the constants in js/sprt.js.

The instructor view asks one question: which lines of the notes should be taught again?
  - Per line it counts each student's FIRST answer on that line (later answers on the same line
    are left out, so lines with more questions are not counted more often). A question that
    cites two lines counts on both, as in the student's own report.
  - A line is named only if it is missed more often than the other lines, by a one-sided Fisher
    exact test, with Holm's correction across all lines at 5%.

Writes demo/class.json. Everything is seeded, so a rerun gives the same file.

Usage:
    python tools/sim_class.py                  # one lecture section of 120
    python tools/sim_class.py --students 30
"""
import argparse
import json
import math
import random
import re
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
SEED = 20261211
LEVEL = (0.55, 0.95)   # a student's level is drawn uniformly from this range
DIFFICULTY_SD = 0.12   # a line's difficulty is drawn from Normal(0, this)
CLIP = (0.05, 0.98)
FLAG_ALPHA = 0.05      # family-wise error rate for naming lines
EPS = 1e-9


def read_test():
    """The stopping rule's constants, read from js/sprt.js so the two cannot drift apart."""
    src = (ROOT / "js" / "sprt.js").read_text(encoding="utf-8")
    m = re.search(r"DEFAULTS\s*=\s*Object\.freeze\(\{([^}]*)\}\)", src)
    t = {k: float(v) for k, v in re.findall(r"(\w+):\s*([\d.]+)", m.group(1))}
    t["maxQ"] = int(t["maxQ"])
    t["up"] = math.log(t["p1"] / t["p0"])
    t["down"] = math.log((1 - t["p1"]) / (1 - t["p0"]))
    t["A"] = math.log((1 - t["beta"]) / t["alpha"])
    t["B"] = math.log(t["beta"] / (1 - t["alpha"]))
    return t


def decide(t, llr, n):
    if llr >= t["A"] - EPS:
        return "ready"
    if llr <= t["B"] + EPS:
        return "review"
    if n >= t["maxQ"]:
        return "borderline"
    return None


def pass_chance(n, k, m):
    return sum(math.comb(n, x) * m**x * (1 - m) ** (n - x) for x in range(k, n + 1))


def fixed_equivalent(t):
    """The shortest fixed-length quiz with the same two error limits (same search as js/sprt.js)."""
    for n in range(1, 301):
        for k in range(n + 1):
            if pass_chance(n, k, t["p0"]) <= t["alpha"] and 1 - pass_chance(n, k, t["p1"]) <= t["beta"]:
                return {"n": n, "k": k}
    return None


def rotate_by_line(qs, rnd):
    """Every note line is asked once before any line repeats (same rule as the app)."""
    order = qs[:]
    rnd.shuffle(order)
    groups = {}
    for q in order:
        groups.setdefault(q["line"], []).append(q)
    gs, out, r = list(groups.values()), [], 0
    while len(out) < len(qs):
        this_round = gs[:]
        rnd.shuffle(this_round)
        out += [g[r] for g in this_round if r < len(g)]
        r += 1
    return out


def fisher_greater(k, n, K, N):
    """P(X >= k): n of the N first answers are on this line, K of the N are wrong (hypergeometric tail)."""
    top = sum(math.comb(K, x) * math.comb(N - K, n - x) for x in range(k, min(n, K) + 1))
    return top / math.comb(N, n)


def holm(pvalues, alpha):
    """Indices rejected by Holm's step-down procedure."""
    order = sorted(range(len(pvalues)), key=lambda i: pvalues[i])
    out = []
    for rank, i in enumerate(order):
        if pvalues[i] > alpha / (len(pvalues) - rank):
            break
        out.append(i)
    return out


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--students", type=int, default=120)
    ap.add_argument("--out", default="demo/class.json")
    a = ap.parse_args()

    t = read_test()
    bank = json.loads((ROOT / "demo" / "bank.json").read_text(encoding="utf-8"))
    src = json.loads((ROOT / "demo" / "sources.json").read_text(encoding="utf-8"))
    lines = src["lines"]
    lines_of = {(q["topic"], q["index"]): q["lines"] for q in src["questions"]}
    topics = [
        [{"lines": lines_of.get((ti, qi), []), "line": (lines_of.get((ti, qi)) or [None])[0]} for qi, _ in enumerate(tp["questions"])]
        for ti, tp in enumerate(bank["topics"])
    ]   # "line" (the first line cited) is the rotation key, as in the app
    untagged = sum(1 for tp in topics for q in tp if not q["lines"])
    questions_on = {ln["id"]: sum(1 for tp in topics for q in tp if ln["id"] in q["lines"]) for ln in lines}

    rl = random.Random(f"{SEED}:lines")
    difficulty = {ln["id"]: rl.gauss(0, DIFFICULTY_SD) for ln in lines}

    def clip(x):
        return min(CLIP[1], max(CLIP[0], x))

    def chance(level, q):
        d = [difficulty[i] for i in q["lines"]]
        return clip(level + (sum(d) / len(d) if d else 0.0))

    students = []
    first = {ln["id"]: {} for ln in lines}   # line id -> {student id: first answer right?}
    for s in range(1, a.students + 1):
        rnd = random.Random(f"{SEED}:student:{s}")
        level = rnd.uniform(*LEVEL)
        verdicts, n_answers, n_misses = [], 0, 0
        for qs in topics:
            llr, n, v = 0.0, 0, None
            for q in rotate_by_line(qs, rnd):
                ok = rnd.random() < chance(level, q)
                llr += t["up"] if ok else t["down"]
                n += 1
                n_misses += not ok
                for i in q["lines"]:
                    first[i].setdefault(s, ok)
                v = decide(t, llr, n)
                if v:
                    break
            verdicts.append(v or "borderline")
            n_answers += n
        students.append({"id": s, "level": round(level, 3), "verdicts": verdicts, "answers": n_answers, "misses": n_misses})

    # Columns: students with the most Ready topics first, then the fewest Review topics, then the fewest misses.
    order = sorted(students, key=lambda st: (-st["verdicts"].count("ready"), st["verdicts"].count("review"), st["misses"], st["id"]))
    col = {st["id"]: i for i, st in enumerate(order)}

    N = sum(len(per) for per in first.values())
    K = sum(1 for per in first.values() for ok in per.values() if not ok)
    rows, matrix = [], []
    for ln in lines:
        per = first[ln["id"]]
        n, k = len(per), sum(1 for ok in per.values() if not ok)
        cells = ["0"] * a.students   # 0 = not asked, 1 = first answer right, 2 = first answer wrong
        for s, ok in per.items():
            cells[col[s]] = "1" if ok else "2"
        matrix.append("".join(cells))
        rows.append({
            "id": ln["id"], "section": ln["section"], "section_title": ln["section_title"], "text": ln["text"],
            "questions": questions_on[ln["id"]],
            "asked": n, "wrong": k, "share_wrong": round(k / n, 4) if n else None,
            "p_value": fisher_greater(k, n, K, N) if n else None,
            "flagged": False,
            "true_mean": round(sum(clip(st["level"] + difficulty[ln["id"]]) for st in students) / len(students), 4),
            "difficulty": round(difficulty[ln["id"]], 4),
        })
    tested = [r for r in rows if r["asked"]]
    for i in holm([r["p_value"] for r in tested], FLAG_ALPHA):
        tested[i]["flagged"] = True
    flagged = [r for r in rows if r["flagged"]]
    for r in rows:
        if r["p_value"] is not None:
            r["p_value"] = float(f"{r['p_value']:.3g}")

    topic_rows = []
    for ti, tp in enumerate(bank["topics"]):
        vs = [st["verdicts"][ti] for st in students]
        topic_rows.append({"title": tp["title"], "ready": vs.count("ready"), "borderline": vs.count("borderline"), "review": vs.count("review")})

    fixed = fixed_equivalent(t)
    total = sum(st["answers"] for st in students)
    class_mean = sum(r["true_mean"] for r in rows) / len(rows)
    out = {
        "about": "A simulated class taking the ReadyCheck demo. No real students.",
        "generated_by": "tools/sim_class.py",
        "seed": SEED,
        "students": a.students,
        "model": {
            "chance_right": f"student level + average difficulty of the note lines the question tests, clipped to [{CLIP[0]}, {CLIP[1]}]",
            "level": f"uniform between {LEVEL[0]} and {LEVEL[1]}",
            "difficulty": f"normal, mean 0, standard deviation {DIFFICULTY_SD}",
        },
        "counting": "Per line, only each student's first answer on that line is counted. A question that cites two lines counts on both.",
        "flag_rule": f"A line is named if it is missed more often than the other lines: one-sided Fisher exact test "
                     f"on first answers, Holm-corrected across the {len(tested)} lines that were asked, at {FLAG_ALPHA:.0%}.",
        "test": {k: t[k] for k in ("p0", "p1", "alpha", "beta", "maxQ")},
        "totals": {
            "answers": total,
            "mean_per_student": round(total / a.students, 1),
            "fixed_test": fixed,
            "fixed_per_student": fixed["n"] * len(topics),
            "fixed_total": fixed["n"] * len(topics) * a.students,
            "first_answers": N,
            "first_answers_wrong": K,
            "share_wrong_overall": round(K / N, 4),
            "lines": len(rows),
            "lines_asked": len(tested),
            "untagged_questions": untagged,
        },
        "flagged": [r["id"] for r in flagged],
        "check": {
            "what": "By construction every line has a known difficulty. A named line is a false alarm if it is not "
                    "harder than the average line (difficulty >= 0).",
            "named": len(flagged),
            "false_alarms": sum(1 for r in flagged if r["difficulty"] >= 0),
            "harder_than_average_lines": sum(1 for r in tested if r["difficulty"] < 0),
            "class_mean_chance_right": round(class_mean, 4),
        },
        "topics": topic_rows,
        "lines": rows,
        "matrix_legend": {"0": "not asked", "1": "first answer right", "2": "first answer wrong"},
        "matrix_note": "one string per note line, one character per student; students are in column order: "
                       "most Ready topics first, then fewest Review topics, then fewest misses",
        "matrix": matrix,
        "column_students": [{"id": st["id"], "ready": st["verdicts"].count("ready"), "borderline": st["verdicts"].count("borderline"),
                             "review": st["verdicts"].count("review"), "answers": st["answers"]} for st in order],
    }
    (ROOT / a.out).write_text(json.dumps(out, indent=1, ensure_ascii=False), encoding="utf-8")

    print(f"{a.students} students, {total} answers ({total / a.students:.1f} each; fixed test {fixed['n']} x {len(topics)} = {fixed['n'] * len(topics)})")
    for tr in topic_rows:
        print(f"  {tr['title']}: ready {tr['ready']}, borderline {tr['borderline']}, review {tr['review']}")
    print(f"first answers {N}, wrong {K} ({K / N:.1%}); lines asked {len(tested)} of {len(rows)}")
    print("named:", [(r["id"], f"{r['wrong']}/{r['asked']}", r["p_value"], r["true_mean"]) for r in flagged])
    print("check:", out["check"])
    print("all lines by share wrong:", [(r["id"], r["share_wrong"], r["true_mean"]) for r in sorted(tested, key=lambda r: -r["share_wrong"])][:10])


if __name__ == "__main__":
    main()
