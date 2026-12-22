"""Parallel headless simulators, each a Node process that speaks JSON lines."""

from __future__ import annotations

import json
import subprocess
from pathlib import Path

ROOT = Path(__file__).resolve().parents[3]
RUNNER = ROOT / "packages/sim-runner/dist/runner.mjs"
NETWORK = ROOT / "data/naga-centro-magsaysay/network.json"

# Default trips per minute, as in packages/sim-core/src/nagaLocalData.ts
DEFAULT_RATES = {"morning_rush": 70, "midday": 60, "evening_rush": 70, "late_night": 25}


class SimProcess:
    def __init__(self) -> None:
        if not RUNNER.exists():
            raise FileNotFoundError("Run `pnpm --filter @naga/sim-runner build` first")
        self.proc = subprocess.Popen(
            ["node", str(RUNNER), str(NETWORK)],
            stdin=subprocess.PIPE,
            stdout=subprocess.PIPE,
            text=True,
            encoding="utf-8",
            # Keeps the PC usable while training (Windows only)
            creationflags=getattr(subprocess, "BELOW_NORMAL_PRIORITY_CLASS", 0),
        )

    def send(self, command: dict) -> None:
        self.proc.stdin.write(json.dumps(command) + "\n")
        self.proc.stdin.flush()

    def receive(self) -> dict:
        line = self.proc.stdout.readline()
        if not line:
            raise RuntimeError("The simulator process stopped")
        return json.loads(line)

    def close(self) -> None:
        self.proc.stdin.close()
        self.proc.wait(timeout=30)


def run_jobs(sims: list[SimProcess], jobs: list[dict]) -> list[dict]:
    """Plays whole runs (`cmd: run`) across the processes and returns results in job order."""
    results: list[dict] = []
    for start in range(0, len(jobs), len(sims)):
        batch = jobs[start : start + len(sims)]
        for sim, job in zip(sims, batch):
            sim.send({"cmd": "run", **job})
        results.extend(sim.receive() for sim, _ in zip(sims, batch))
    return results
