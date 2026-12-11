"""Every number in the ReadyCheck deck, computed exactly.

ReadyCheck's stopping rule is Wald's sequential probability ratio test (js/sprt.js):
  H0: mastery m = p0 = 0.6  ->  "Review"      H1: m = p1 = 0.9  ->  "Ready"
  alpha = 0.05 (false Ready), beta = 0.10 (false Review), at most 20 questions per topic.

The likelihood ratio after r right and w wrong answers is (p1/p0)^r * ((1-p1)/(1-p0))^w
= 1.5^r * 0.25^w. The test says Ready once it reaches (1-beta)/alpha = 18, Review once it
falls to beta/(1-alpha) = 2/19, and Borderline after 20 answers. Every comparison is done in
exact rational arithmetic (fractions.Fraction), and every probability is an exact sum over
the answer lattice by dynamic programming: no simulation, no rounding until printing.

Usage:  python deck/numbers.py      (writes deck/numbers.json)
"""
import os
import sys

# This file is named numbers.py, like the standard-library module that fractions/decimal
# import. Drop this folder from the import path so they find the real one.
_here = os.path.dirname(os.path.abspath(__file__))
sys.path[:] = [p for p in sys.path if os.path.abspath(p or os.curdir) != _here]

import json  # noqa: E402
import math  # noqa: E402
from fractions import Fraction as F  # noqa: E402
from pathlib import Path  # noqa: E402

HERE = Path(_here)

P0, P1, ALPHA, BETA, MAXQ = F(3, 5), F(9, 10), F(1, 20), F(1, 10), 20
R_UP = P1 / P0                      # 3/2: likelihood ratio factor for a right answer
R_DOWN = (1 - P1) / (1 - P0)        # 1/4: factor for a wrong answer
LR_READY = (1 - BETA) / ALPHA       # 18
LR_REVIEW = BETA / (1 - ALPHA)      # 2/19

UP = math.log(R_UP)
DOWN = math.log(R_DOWN)
A = math.log(LR_READY)
B = math.log(LR_REVIEW)

TABLE_M = [F(3, 10), F(4, 10), F(5, 10), F(6, 10), F(7, 10), F(3, 4), F(8, 10), F(17, 20),
           F(9, 10), F(19, 20), F(1)]
FINE_M = [F(i, 100) for i in range(30, 101)]          # 0.30, 0.31, ..., 1.00
FIELD_M = [F(i, 100) for i in range(30, 101, 5)]      # 0.30, 0.35, ..., 1.00


def verdict(r, w, n):
    lr = R_UP ** r * R_DOWN ** w
    if lr >= LR_READY:
        return "ready"
    if lr <= LR_REVIEW:
        return "review"
    if n >= MAXQ:
        return "borderline"
    return None


def run(m):
    """Exact outcome of ReadyCheck on one topic for a student with mastery m.

    Returns verdict probabilities, expected questions, the stopping-time distribution
    (by verdict) and the probability of visiting each unabsorbed lattice state."""
    m = F(m)
    states = {(0, 0): F(1)}
    visits = {(0, 0, 0): F(1)}          # (n, r, w) -> probability of being there, still running
    out = {"ready": F(0), "review": F(0), "borderline": F(0)}
    stops = []                          # (n, r, w, verdict, probability)
    expected = F(0)
    for n in range(1, MAXQ + 1):
        nxt = {}
        for (r, w), p in states.items():
            for rr, ww, q in ((r + 1, w, m), (r, w + 1, 1 - m)):
                if q == 0:
                    continue
                pq = p * q
                v = verdict(rr, ww, n)
                if v:
                    out[v] += pq
                    expected += n * pq
                    stops.append((n, rr, ww, v, pq))
                else:
                    nxt[(rr, ww)] = nxt.get((rr, ww), F(0)) + pq
        states = nxt
        for (r, w), p in states.items():
            visits[(n, r, w)] = p
    assert not states and sum(out.values()) == 1
    return out, expected, stops, visits


def binom_at_least(n, k, m):
    m = F(m)
    return sum(F(math.comb(n, x)) * m ** x * (1 - m) ** (n - x) for x in range(k, n + 1))


def fixed_equivalent():
    """Shortest fixed quiz (n questions, pass at k) with false Ready <= alpha and false Review <= beta."""
    for n in range(1, 200):
        for k in range(n + 1):
            false_ready = binom_at_least(n, k, P0)
            false_review = 1 - binom_at_least(n, k, P1)
            if false_ready <= ALPHA and false_review <= BETA:
                return n, k, false_ready, false_review
    raise RuntimeError("no fixed test found")


def f(x, d=6):
    return round(float(x), d)


def label(m):
    return f(m, 2)


def main():
    # --- the meter -----------------------------------------------------------------------
    steps_ready = math.ceil(A / UP - 1e-12)
    steps_review = math.ceil(-B / -DOWN - 1e-12)
    assert R_UP ** steps_ready >= LR_READY > R_UP ** (steps_ready - 1)
    assert R_DOWN ** steps_review <= LR_REVIEW < R_DOWN ** (steps_review - 1)

    # Every state the meter can be in (still running) and every place it can stop.
    lattice_states, lattice_stops = set(), set()
    frontier = {(0, 0)}
    lattice_states.add((0, 0, 0))
    for n in range(1, MAXQ + 1):
        nxt = set()
        for r, w in frontier:
            for rr, ww in ((r + 1, w), (r, w + 1)):
                v = verdict(rr, ww, n)
                if v:
                    lattice_stops.add((n, rr, ww, v))
                else:
                    nxt.add((rr, ww))
        frontier = nxt
        for r, w in frontier:
            lattice_states.add((n, r, w))

    def llr(r, w):
        return r * UP + w * DOWN

    # One example student: three right, one wrong, then right until the meter says Ready.
    example, r, w = [], 0, 0
    example.append({"n": 0, "r": 0, "w": 0, "llr": 0.0, "answer": None})
    seq = [True, True, True, False] + [True] * MAXQ
    for n, ok in enumerate(seq, start=1):
        r, w = (r + 1, w) if ok else (r, w + 1)
        v = verdict(r, w, n)
        example.append({"n": n, "r": r, "w": w, "llr": f(llr(r, w)), "answer": ok, "verdict": v})
        if v:
            break

    # Visit probabilities for the lattice picture, for a student who knows 80%.
    m_lattice = F(4, 5)
    _, _, _, visits80 = run(m_lattice)

    # --- the proof table ------------------------------------------------------------------
    table = []
    for m in TABLE_M:
        out, e, _, _ = run(m)
        table.append({
            "m": label(m),
            "ready": f(out["ready"]), "review": f(out["review"]), "borderline": f(out["borderline"]),
            "mean_q": f(e), "quiz5_pass": f(binom_at_least(5, 4, m)),
        })

    fine = []
    for m in FINE_M:
        out, e, _, _ = run(m)
        fine.append({"m": label(m), "ready": f(out["ready"]), "review": f(out["review"]),
                     "borderline": f(out["borderline"]), "mean_q": f(e),
                     "quiz5_pass": f(binom_at_least(5, 4, m))})

    # Stopping-time distribution on a 0.05 grid: P(stop at question n, with verdict v).
    field = []
    for m in FIELD_M:
        _, e, stops, _ = run(m)
        cells = {}
        for n, _, _, v, p in stops:
            key = (n, v)
            cells[key] = cells.get(key, F(0)) + p
        field.append({"m": label(m), "mean_q": f(e),
                      "cells": [{"n": n, "v": v, "p": f(p, 8)} for (n, v), p in sorted(cells.items())]})

    n_fix, k_fix, fr_fix, fv_fix = fixed_equivalent()
    savings = [{"m": row["m"], "mean_q": row["mean_q"], "fewer": f(1 - F(row["mean_q"]) / n_fix, 4)}
               for row in table]
    # exact savings from exact expectations (not from the rounded means)
    savings_exact = []
    for m in TABLE_M:
        _, e, _, _ = run(m)
        savings_exact.append({"m": label(m), "fewer": f(1 - e / n_fix, 6)})

    # The 32 ways a 5-question quiz can go, for a student who knows 60%.
    patterns = []
    for bits in range(32):
        answers = [(bits >> (4 - i)) & 1 == 1 for i in range(5)]
        k = sum(answers)
        patterns.append({"answers": answers, "right": k,
                         "p60": f(P0 ** k * (1 - P0) ** (5 - k), 8)})
    patterns.sort(key=lambda p: (p["right"], [not a for a in p["answers"]]))
    quiz60 = binom_at_least(5, 4, P0)
    quiz90 = binom_at_least(5, 4, P1)

    run60, e60, _, _ = run(P0)
    run90, e90, _, _ = run(P1)

    numbers = {
        "about": "Exact values for the ReadyCheck deck. Written by deck/numbers.py; do not edit by hand.",
        "params": {"p0": f(P0), "p1": f(P1), "alpha": f(ALPHA), "beta": f(BETA), "max_q": MAXQ},
        "meter": {
            "up": f(UP), "down": f(DOWN), "miss_vs_hit": f(-DOWN / UP),
            "ready_at": f(A), "review_at": f(B),
            "steps_ready": steps_ready, "steps_review": steps_review,
            "lattice_states": [{"n": n, "r": r, "w": w, "llr": f(llr(r, w)),
                                "p80": f(visits80.get((n, r, w), 0), 8)}
                               for n, r, w in sorted(lattice_states)],
            "lattice_stops": [{"n": n, "r": r, "w": w, "llr": f(llr(r, w)), "v": v}
                              for n, r, w, v in sorted(lattice_stops)],
            "lattice_m": f(m_lattice, 2),
            "example": example,
        },
        "quiz5": {"n": 5, "pass_at": 4, "pass60": f(quiz60), "pass90": f(quiz90),
                  "patterns": patterns,
                  "pass_patterns": sum(1 for p in patterns if p["right"] >= 4)},
        "at60": {"ready": f(run60["ready"]), "review": f(run60["review"]),
                 "borderline": f(run60["borderline"]), "mean_q": f(e60), "quiz": f(quiz60)},
        "at90": {"ready": f(run90["ready"]), "review": f(run90["review"]),
                 "borderline": f(run90["borderline"]), "mean_q": f(e90), "quiz": f(quiz90)},
        "table": table,
        "fine": fine,
        "field": field,
        "fixed": {"n": n_fix, "pass_at": k_fix, "false_ready": f(fr_fix), "false_review": f(fv_fix)},
        "savings": savings_exact,
        "savings_range": {
            "min": min(s["fewer"] for s in savings_exact), "max": max(s["fewer"] for s in savings_exact),
            "min_at": min(savings_exact, key=lambda s: s["fewer"])["m"],
            "max_at": max(savings_exact, key=lambda s: s["fewer"])["m"],
            "max_from_50": max(s["fewer"] for s in savings_exact if s["m"] >= 0.5),
            "mean_q_max": max(r["mean_q"] for r in table),
            "mean_q_max_at": max(table, key=lambda r: r["mean_q"])["m"],
        },
    }
    (HERE / "numbers.json").write_text(json.dumps(numbers, indent=1), encoding="utf-8")

    # A short readable summary, to check against the brief.
    print(f"up {UP:+.4f}  down {DOWN:+.4f}  miss/hit {-DOWN/UP:.3f}  Ready at {A:+.4f}  Review at {B:+.4f}")
    print(f"Ready after {steps_ready} right in a row, Review after {steps_review} wrong in a row")
    print("m      ready  review border  meanQ  quiz5")
    for row in table:
        print(f"{row['m']:<5}  {row['ready']:.3f}  {row['review']:.3f}  {row['borderline']:.3f}  "
              f"{row['mean_q']:5.2f}  {row['quiz5_pass']:.3f}")
    print(f"fixed test: {n_fix} questions, pass at {k_fix}, false Ready {float(fr_fix):.4f}, "
          f"false Review {float(fv_fix):.4f}")
    print("fewer questions than the fixed test:",
          ", ".join(f"{s['m']}: {s['fewer']:.3f}" for s in savings_exact))
    print(f"lattice: {len(lattice_states)} running states, {len(lattice_stops)} stopping points")
    print("example:", " ".join("R" if s["answer"] else "W" for s in example[1:]),
          "->", example[-1]["verdict"], "at question", example[-1]["n"])


if __name__ == "__main__":
    main()
