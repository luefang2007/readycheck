"""Check demo/class.json (the simulated class behind class.html) with code that does not share
the simulator's statistics.

tools/sim_class.py computes its own Fisher exact test and Holm correction with math.comb.
This script recomputes both from the published counts with SciPy and checks that:
  1. every row of marks matches the line's "asked" and "wrong" counts, and the totals add up;
  2. every p-value agrees with scipy.stats.fisher_exact (one-sided) to 3 significant figures;
  3. Holm's procedure on SciPy's p-values names exactly the lines the file names;
  4. rerunning the simulator with the same seed gives the same file, byte for byte.

Usage:
    python tools/verify_class.py        # needs scipy; exits 1 if any check fails
"""
import json
import subprocess
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent


def main():
    try:
        from scipy.stats import fisher_exact
    except ImportError:
        print("scipy is not installed, so the independent check cannot run: pip install scipy")
        return 1

    path = ROOT / "demo" / "class.json"
    c = json.loads(path.read_text(encoding="utf-8"))
    T, lines = c["totals"], c["lines"]
    fails = []

    # 1. marks against counts
    rows_ok = 0
    for ln, row in zip(lines, c["matrix"]):
        ok = len(row) == c["students"] and row.count("2") == ln["wrong"] and row.count("1") + row.count("2") == ln["asked"]
        rows_ok += ok
        if not ok:
            fails.append(f"line {ln['id']}: marks do not match its counts")
    if sum(ln["asked"] for ln in lines) != T["first_answers"] or sum(ln["wrong"] for ln in lines) != T["first_answers_wrong"]:
        fails.append("totals do not equal the sum over lines")

    # 2. p-values against SciPy
    N, K = T["first_answers"], T["first_answers_wrong"]
    tested = [ln for ln in lines if ln["asked"]]
    ps, agree = [], 0
    for ln in tested:
        k, n = ln["wrong"], ln["asked"]
        p = fisher_exact([[k, n - k], [K - k, (N - K) - (n - k)]], alternative="greater")[1]
        ps.append(p)
        same = float(f"{p:.3g}") == ln["p_value"]
        agree += same
        if not same:
            fails.append(f"line {ln['id']}: p-value {ln['p_value']} in the file, {p:.3g} from scipy")

    # 3. Holm on SciPy's p-values, at the rate the file states (5%)
    alpha = 0.05
    order = sorted(range(len(ps)), key=lambda i: ps[i])
    named = []
    for rank, i in enumerate(order):
        if ps[i] > alpha / (len(ps) - rank):
            break
        named.append(tested[i]["id"])
    if sorted(named) != sorted(c["flagged"]):
        fails.append(f"Holm names {sorted(named)}, the file names {sorted(c['flagged'])}")
    if sorted(c["flagged"]) != sorted(ln["id"] for ln in lines if ln["flagged"]):
        fails.append("the 'flagged' list and the per-line flags disagree")

    # 4. same seed, same file
    out = ROOT / "out" / "class_rerun.json"
    out.parent.mkdir(exist_ok=True)
    run = subprocess.run([sys.executable, str(ROOT / "tools" / "sim_class.py"), "--students", str(c["students"]),
                          "--out", "out/class_rerun.json"], capture_output=True, text=True)
    identical = run.returncode == 0 and out.read_bytes() == path.read_bytes()
    if not identical:
        fails.append("rerunning tools/sim_class.py does not reproduce demo/class.json")

    print(f"marks:    {rows_ok} of {len(lines)} rows match their counts; totals add up to {N} first answers, {K} wrong")
    print(f"p-values: {agree} of {len(tested)} agree with scipy.stats.fisher_exact to 3 significant figures")
    print(f"naming:   Holm at {alpha:.0%} on SciPy's p-values names lines {sorted(named)}; the file names {sorted(c['flagged'])}")
    print(f"rerun:    {'byte-identical' if identical else 'DIFFERENT'}")
    if fails:
        print("FAILED:")
        for f in fails:
            print("  -", f)
        return 1
    print("ALL CLASS CHECKS PASS")
    return 0


if __name__ == "__main__":
    sys.exit(main())
