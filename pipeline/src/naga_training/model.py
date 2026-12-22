"""Shared per-phase scoring policy and its critic. Mirrors packages/sim-core/src/signalPolicy.ts."""

from __future__ import annotations

import torch
from torch import nn

FEATURES = 10
DETECTED, RED_MINUTES, IS_CURRENT = 1, 2, 4  # Feature positions


def mlp(inputs: int, hidden: int, out_scale: float) -> nn.Sequential:
    last = nn.Linear(hidden, 1)
    nn.init.orthogonal_(last.weight, out_scale)
    nn.init.zeros_(last.bias)
    return nn.Sequential(
        nn.Linear(inputs, hidden), nn.ReLU(), nn.Linear(hidden, hidden), nn.ReLU(), last
    )


class SignalActorCritic(nn.Module):
    """Input `x`: (..., phases, FEATURES). `exists`: which phases are real (signals have 2 or 3)."""

    def __init__(self, hidden: int = 32) -> None:
        super().__init__()
        self.linear = nn.Linear(FEATURES, 1, bias=False)
        self.actor = mlp(FEATURES, hidden, 0.01)
        self.critic = mlp(FEATURES, 64, 1.0)
        # Starts as the best hand-made rule found: the longest queue, where a minute of red counts as
        # two more vehicles. Training then improves on it instead of relearning it.
        with torch.no_grad():
            self.linear.weight.zero_()
            self.linear.weight[0, DETECTED] = 10.0
            self.linear.weight[0, RED_MINUTES] = 2.0
            self.linear.weight[0, IS_CURRENT] = 0.5

    def logits(self, x: torch.Tensor, exists: torch.Tensor) -> torch.Tensor:
        scores = (self.linear(x) + self.actor(x)).squeeze(-1)
        return scores.masked_fill(~exists, -1e9)

    def value(self, x: torch.Tensor, exists: torch.Tensor) -> torch.Tensor:
        # One value per signal: the sum over its phases
        return (self.critic(x).squeeze(-1) * exists).sum(-1)

    def export(self) -> dict:
        """The policy as plain numbers, in the `SignalPolicy` format of sim-core."""

        def nums(t: torch.Tensor) -> list:
            return [nums(r) for r in t] if t.dim() > 1 else [round(v, 6) for v in t.tolist()]

        layers = [m for m in self.actor if isinstance(m, nn.Linear)]
        return {
            "v": 1,
            "linear": nums(self.linear.weight.detach()[0]),
            "layers": [
                {"weights": nums(m.weight.detach()), "bias": nums(m.bias.detach())} for m in layers
            ],
        }
