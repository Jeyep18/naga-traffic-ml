"""Checks for the signal training code. Skipped unless the `train` dependency group is installed."""

from __future__ import annotations

import json
import subprocess

import pytest

torch = pytest.importorskip("torch")

from naga_training.model import FEATURES, SignalActorCritic
from naga_training.sim_env import ROOT
from naga_training.train import gae


def test_gae_matches_discounted_returns_and_stops_at_episode_end() -> None:
    rewards = torch.tensor([1.0, 2.0, 4.0]).view(3, 1, 1)
    values = torch.zeros(3, 1, 1)
    last = torch.full((1, 1), 8.0)
    ended = torch.zeros(3, 1, dtype=torch.bool)
    # With lambda 1 and zero values, an advantage is the discounted return
    assert gae(rewards, values, last, ended, 0.5, 1.0).flatten().tolist() == [4.0, 6.0, 8.0]
    ended[1] = True
    assert gae(rewards, values, last, ended, 0.5, 1.0).flatten().tolist() == [2.0, 2.0, 8.0]


def test_exported_policy_scores_match_the_typescript_runtime(tmp_path) -> None:
    torch.manual_seed(0)
    model = SignalActorCritic()
    with torch.no_grad():
        for p in model.parameters():
            p.add_(torch.randn_like(p) * 0.3)
    x = torch.rand(200, FEATURES)
    script = tmp_path / "score.mjs"
    policy_ts = (ROOT / "packages/sim-core/src/signalPolicy.ts").as_uri()
    script.write_text(
        f'import {{ scorePhase }} from "{policy_ts}";\n'
        'import { readFileSync } from "node:fs";\n'
        'const { policy, x } = JSON.parse(readFileSync(0, "utf8"));\n'
        "console.log(JSON.stringify(x.map((row) => scorePhase(policy, row))));\n",
        encoding="utf-8",
    )
    done = subprocess.run(
        ["node", str(script)],
        input=json.dumps({"policy": model.export(), "x": x.tolist()}),
        capture_output=True,
        text=True,
        check=True,
    )
    exists = torch.ones(200, 1, dtype=torch.bool)
    expected = model.logits(x.unsqueeze(1), exists).flatten().tolist()
    assert json.loads(done.stdout) == pytest.approx(expected, abs=1e-3)
