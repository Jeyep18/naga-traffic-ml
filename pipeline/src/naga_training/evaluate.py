"""Paired comparison of signal controls on the same seeds.

Usage (from `pipeline/`):
    uv run --group train python -m naga_training.evaluate --seeds 201-208 --policies ../.cache/rl/run1/best.json
"""

from __future__ import annotations

import argparse
import json
from pathlib import Path

import numpy as np

from naga_training.sim_env import DEFAULT_RATES, SimProcess, run_jobs

METRICS = ("tripSec", "timeInNetworkSec", "arrived", "towed", "maxRedSec")


def paired(a: list[float], b: list[float]) -> str:
    """Mean of `a - b` with an approximate 95% interval."""
    d = np.array(a) - np.array(b)
    return f"{d.mean():+.1f} +-{1.96 * d.std(ddof=1) / len(d) ** 0.5:.1f}"


def main() -> None:
    ap = argparse.ArgumentParser()
    ap.add_argument("--seeds", required=True, help="Inclusive range, such as 201-208")
    ap.add_argument("--policies", type=Path, nargs="*", default=[])
    ap.add_argument("--rate-scale", type=float, default=1.0)
    ap.add_argument("--minutes", type=float, default=30)
    ap.add_argument("--envs", type=int, default=12)
    ap.add_argument("--out", type=Path)
    args = ap.parse_args()
    first, last = (int(s) for s in args.seeds.split("-"))

    controls = {"fixed": None, "longest_queue": None}
    controls |= {str(p): json.loads(p.read_text(encoding="utf-8")) for p in args.policies}
    keys = [(tod, seed) for tod in DEFAULT_RATES for seed in range(first, last + 1)]
    jobs = [
        {
            "control": "policy" if policy else name,
            "policy": policy,
            "timeOfDay": tod,
            "seed": seed,
            "rate": round(DEFAULT_RATES[tod] * args.rate_scale),
            "minutes": args.minutes,
        }
        for name, policy in controls.items()
        for tod, seed in keys
    ]
    sims = [SimProcess() for _ in range(args.envs)]
    results = run_jobs(sims, jobs)
    for sim in sims:
        sim.close()
    by_name = {name: results[i * len(keys) :][: len(keys)] for i, name in enumerate(controls)}
    if args.out:
        rows = [
            {"control": name, "timeOfDay": tod, "seed": seed, **r}
            for name, rs in by_name.items()
            for (tod, seed), r in zip(keys, rs)
        ]
        args.out.write_text(json.dumps(rows), encoding="utf-8")

    for tod in ("all", *DEFAULT_RATES):
        print(f"\n{tod}")
        rows = [i for i, k in enumerate(keys) if tod in ("all", k[0])]
        for name, rs in by_name.items():
            line = [f"{m} {np.mean([rs[i][m] for i in rows]):.1f}" for m in METRICS]
            line.append(f"violations {sum(rs[i]['violations'] for i in rows)}")
            if name not in ("fixed", "longest_queue"):
                line += [
                    f"{m} vs LQ {paired([rs[i][m] for i in rows], [by_name['longest_queue'][i][m] for i in rows])}"
                    for m in ("tripSec", "timeInNetworkSec", "arrived")
                ]
            print(f"  {name}: " + ", ".join(line))


if __name__ == "__main__":
    main()
