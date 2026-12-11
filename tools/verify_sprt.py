#!/usr/bin/env python3
"""Verify the capped Bernoulli SPRT and fixed-quiz claims."""

import math
import random
from fractions import Fraction


P0 = Fraction("0.6")
P1 = Fraction("0.9")
ALPHA = Fraction("0.05")
BETA = Fraction("0.10")
RIGHT = math.log(float(P1 / P0))
WRONG = math.log(float((1 - P1) / (1 - P0)))
UPPER = math.log(float((1 - BETA) / ALPHA)) - 1e-9
LOWER = math.log(float(BETA / (1 - ALPHA))) + 1e-9
CAP = 20
TRIALS = 200_000
SEED = 20261211
READY, REVIEW, BORDERLINE = range(3)
LABELS = ("ready", "review", "borderline", "expected questions")
PROB_TOL = Fraction("0.002")
MEAN_TOL = Fraction("0.1")
CLAIMS = (
    ("0.30", "0.000", "1.000", "0.000", "3.2"),
    ("0.40", "0.001", "0.998", "0.001", "4.1"),
    ("0.50", "0.007", "0.984", "0.009", "5.5"),
    ("0.60", "0.036", "0.911", "0.054", "7.7"),
    ("0.70", "0.140", "0.692", "0.168", "10.5"),
    ("0.75", "0.248", "0.521", "0.231", "11.8"),
    ("0.80", "0.405", "0.335", "0.259", "12.6"),
    ("0.85", "0.605", "0.172", "0.223", "12.5"),
    ("0.90", "0.812", "0.061", "0.127", "11.5"),
    ("0.95", "0.960", "0.011", "0.029", "9.8"),
    ("1.00", "1.000", "0.000", "0.000", "8.0"),
)


def exact_sprt(m):
    """Propagate rational probability mass, keeping only live states."""
    live = {0: Fraction(1)}
    terminal = [Fraction(0) for _ in range(3)]
    expected = Fraction(0)
    for n in range(1, CAP + 1):
        next_live = {}
        for r, mass in live.items():
            for rights, branch in ((r, 1 - m), (r + 1, m)):
                weight = mass * branch
                if not weight:
                    continue
                evidence = rights * RIGHT + (n - rights) * WRONG
                if evidence >= UPPER:
                    outcome = READY
                elif evidence <= LOWER:
                    outcome = REVIEW
                elif n == CAP:
                    outcome = BORDERLINE
                else:
                    next_live[rights] = next_live.get(rights, 0) + weight
                    continue
                terminal[outcome] += weight
                expected += n * weight
        live = next_live
    assert not live and sum(terminal) == 1
    return (*terminal, expected)


def simulate(m, rng):
    """Sample answer paths independently of the count-state DP."""
    counts = [0, 0, 0]
    total_questions = 0
    draw = rng.random
    for _ in range(TRIALS):
        evidence = 0.0
        for n in range(1, CAP + 1):
            evidence += RIGHT if draw() < m else WRONG
            if evidence >= UPPER:
                outcome = READY
                break
            if evidence <= LOWER:
                outcome = REVIEW
                break
        else:
            outcome = BORDERLINE
        counts[outcome] += 1
        total_questions += n
    return tuple(Fraction(x, TRIALS) for x in (*counts, total_questions))


def binomial_mass(n, m):
    return [
        math.comb(n, r) * m**r * (1 - m)**(n - r)
        for r in range(n + 1)
    ]


def shortest_fixed_quiz():
    n = 1
    while True:
        under_p0 = binomial_mass(n, P0)
        under_p1 = binomial_mass(n, P1)
        false_pass = Fraction(1)
        false_fail = Fraction(0)
        for k in range(1, n + 1):
            # At pass mark k, scores below k fail and scores >= k pass.
            false_pass -= under_p0[k - 1]
            false_fail += under_p1[k - 1]
            if false_pass <= ALPHA and false_fail <= BETA:
                return n, k, false_pass, false_fail
        n += 1


def streak_length(increment, boundary, reached):
    n = 0
    evidence = 0.0
    while not reached(evidence, boundary):
        n += 1
        evidence += increment
    return n


def main():
    failures = []

    def check(label, actual, claimed, tolerance=0):
        if abs(actual - claimed) > tolerance:
            failures.append(
                f"{label}: computed {float(actual):.9g}, "
                f"claimed {float(claimed):.9g}"
            )

    rng = random.Random(SEED)
    print(f"Exact SPRT results and absolute Monte Carlo differences "
          f"({TRIALS:,} per m, seed {SEED})")
    print(f"{'m':>4} {'ready':>9} {'review':>9} {'border':>9} {'E[N]':>9}"
          f" | {'d ready':>9} {'d review':>9} {'d border':>9} {'d E[N]':>9}")
    for m_text, *claimed_values in CLAIMS:
        m = Fraction(m_text)
        exact = exact_sprt(m)
        mc = simulate(float(m), rng)
        differences = [abs(a - b) for a, b in zip(exact, mc)]
        for i, (label, actual, claimed) in enumerate(
            zip(LABELS, exact, claimed_values)
        ):
            check(f"m={m_text} {label}", actual, Fraction(claimed),
                  MEAN_TOL if i == 3 else PROB_TOL)
        left = " ".join(f"{float(x):9.6f}" for x in exact)
        right = " ".join(f"{float(x):9.6f}" for x in differences)
        print(f"{m_text:>4} {left} | {right}")

    n, k, false_pass, false_fail = shortest_fixed_quiz()
    print(f"\nShortest fixed quiz: n={n}, pass mark k={k}")
    print(f"P(pass | m=0.6)={float(false_pass):.6f}")
    print(f"P(fail | m=0.9)={float(false_fail):.6f}")
    check("fixed quiz n", n, 17)
    check("fixed quiz k", k, 14)
    check("fixed quiz false pass", false_pass, Fraction("0.046"), PROB_TOL)
    check("fixed quiz false fail", false_fail, Fraction("0.083"), PROB_TOL)

    for m, claimed in ((P0, "0.337"), (P1, "0.919")):
        probability = sum(binomial_mass(5, m)[4:])
        label = f"P(score >= 4 of 5 | m={float(m):.1f})"
        print(f"{label}={float(probability):.6f}")
        check(label, probability, Fraction(claimed), PROB_TOL)

    right_streak = streak_length(RIGHT, UPPER, lambda x, b: x >= b)
    wrong_streak = streak_length(WRONG, LOWER, lambda x, b: x <= b)
    print(f"Streaks from start: {right_streak} right for ready, "
          f"{wrong_streak} wrong for review")
    check("ready streak", right_streak, 8)
    check("review streak", wrong_streak, 2)

    if failures:
        print("\nCLAIMS OUTSIDE TOLERANCE")
        for failure in failures:
            print(f"  {failure}")
        return 1
    print("\nALL CLAIMS VERIFIED")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
