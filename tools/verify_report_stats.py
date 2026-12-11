"""Print ReadyCheck reference statistics as JSON.

Posterior cases give the Beta mean, 5% and 95% quantiles, tail probabilities
at 0.9 and 0.6, clipped guess-corrected knowledge, and the likelihood ratio
in favor of p1 over p0. Forecasts give verdict probabilities and expected
additional questions under Laplace prediction from the specified totals.
Operating characteristics give verdict probabilities and expected questions
from zero answers at each fixed probability m of a correct answer.
"""

import json
import math


P0, P1 = 0.6, 0.9
ALPHA, BETA = 0.05, 0.10
MAX_QUESTIONS = 20
UP = math.log(P1 / P0)
DOWN = math.log((1 - P1) / (1 - P0))
A = math.log((1 - BETA) / ALPHA)
B = math.log(BETA / (1 - ALPHA))
TOLERANCE = 1e-9


def log_likelihood_ratio(n, r):
    return r * UP + (n - r) * DOWN


def verdict(n, r):
    llr = log_likelihood_ratio(n, r)
    if llr >= A - TOLERANCE:
        return "ready"
    if llr <= B + TOLERANCE:
        return "review"
    if n >= MAX_QUESTIONS:
        return "borderline"
    return None


def beta_fraction(x, a, b):
    """Evaluate the incomplete beta continued fraction with Lentz's method."""
    tiny = 1e-300

    def nonzero(value):
        if abs(value) < tiny:
            return math.copysign(tiny, value)
        return value

    c = 1.0
    d = 1 / nonzero(1 - (a + b) * x / (a + 1))
    fraction = d
    for j in range(1, 201):
        twice_j = 2 * j
        even = j * (b - j) * x / ((a + twice_j - 1) * (a + twice_j))
        odd = -(a + j) * (a + b + j) * x / (
            (a + twice_j) * (a + twice_j + 1)
        )
        for coefficient in (even, odd):
            d = 1 / nonzero(1 + coefficient * d)
            c = nonzero(1 + coefficient / c)
            step = c * d
            fraction *= step
        if abs(step - 1) <= 1e-14:
            return fraction
    raise ArithmeticError("Incomplete beta continued fraction did not converge")


def beta_cdf(x, a, b):
    if x <= 0:
        return 0.0
    if x >= 1:
        return 1.0
    if x > (a + 1) / (a + b + 2):
        return 1 - beta_cdf(1 - x, b, a)
    scale = math.exp(
        math.lgamma(a + b) - math.lgamma(a) - math.lgamma(b)
        + a * math.log(x) + b * math.log1p(-x)
    )
    return scale * beta_fraction(x, a, b) / a


def beta_quantile(probability, a, b):
    low, high = 0.0, 1.0
    for _ in range(50):
        midpoint = (low + high) / 2
        if beta_cdf(midpoint, a, b) < probability:
            low = midpoint
        else:
            high = midpoint
    return (low + high) / 2


def posterior_case(r, n):
    a, b = r + 1, n - r + 1
    mean = a / (a + b)
    return {
        "r": r,
        "n": n,
        "mean": mean,
        "q05": beta_quantile(0.05, a, b),
        "q95": beta_quantile(0.95, a, b),
        "p_m_ge_0_9": beta_cdf(1 - 0.9, b, a),
        "p_m_le_0_6": beta_cdf(0.6, a, b),
        "knowledge": min(1.0, max(0.0, (mean - 0.25) / 0.75)),
        "likelihood_ratio": math.exp(log_likelihood_ratio(n, r)),
    }


def stopping_distribution(n0, r0, right_probability):
    probabilities = {"ready": 0.0, "review": 0.0, "borderline": 0.0}
    expected_additional = 0.0
    active = {r0: 1.0}
    for n in range(n0, MAX_QUESTIONS + 1):
        next_active = {}
        for r, mass in active.items():
            outcome = verdict(n, r)
            if outcome is not None:
                probabilities[outcome] += mass
                expected_additional += (n - n0) * mass
                continue
            p = right_probability(n, r)
            next_active[r + 1] = next_active.get(r + 1, 0.0) + mass * p
            next_active[r] = next_active.get(r, 0.0) + mass * (1 - p)
        active = next_active
    return probabilities, expected_additional


def forecast_case(n0, r0):
    probabilities, expected = stopping_distribution(
        n0, r0, lambda n, r: (r + 1) / (n + 2)
    )
    return {
        "n0": n0,
        "r0": r0,
        **probabilities,
        "expected_additional_questions": expected,
    }


def operating_case(m):
    probabilities, expected = stopping_distribution(0, 0, lambda n, r: m)
    return {"m": m, **probabilities, "expected_questions": expected}


def format_json(value):
    """Encode the report, keeping decimal values as JSON numbers."""
    if isinstance(value, (int, float)):
        return f"{value:.6f}"
    if isinstance(value, dict):
        return "{" + ", ".join(
            f"{json.dumps(key)}: {format_json(item)}" for key, item in value.items()
        ) + "}"
    if isinstance(value, list):
        return "[" + ", ".join(format_json(item) for item in value) + "]"
    raise TypeError(f"Unsupported report value: {type(value).__name__}")


def main():
    report = {
        "posterior_and_evidence": [
            posterior_case(r, n) for r, n in [(11, 12), (0, 2), (8, 8), (14, 20), (5, 9)]
        ],
        "forecast": [forecast_case(n, r) for n, r in [(0, 0), (3, 2), (5, 5), (2, 1)]],
        "operating_characteristic": [
            operating_case(m) for m in [0.5, 0.6, 0.7, 0.75, 0.8, 0.85, 0.9, 0.95]
        ],
    }
    print(format_json(report))


if __name__ == "__main__":
    main()
