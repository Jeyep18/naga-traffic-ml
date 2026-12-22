"""PPO training of one signal policy shared by every junction.

Usage (from `pipeline/`, after `pnpm --filter @naga/sim-runner build`):
    uv run --group train python -m naga_training.train --out ../.cache/rl/run1 --minutes 60
"""

from __future__ import annotations

import argparse
import json
import random
import time
from pathlib import Path

import numpy as np
import torch

from naga_training.model import FEATURES, SignalActorCritic
from naga_training.sim_env import DEFAULT_RATES, SimProcess, run_jobs

MAX_PHASES = 3
EPISODE_STEPS = 360  # 30 simulated minutes of 5 s decisions
FIRST_TRAIN_SEED = 10_000
MAX_DELAY = 15.0  # Caps the reward in jams, which signals can hardly fix and which drown the rest
VALIDATION_SEEDS = (101, 102, 103)  # Final test seeds start at 1001 and are never used here


def gae(
    rewards: torch.Tensor,
    values: torch.Tensor,
    last_value: torch.Tensor,
    ended: torch.Tensor,
    gamma: float,
    lam: float,
) -> torch.Tensor:
    """Generalized advantage estimates. `rewards`/`values`: (T, envs, signals); `ended`: (T, envs)."""
    out = torch.zeros_like(rewards)
    running = torch.zeros_like(last_value)
    for t in reversed(range(rewards.shape[0])):
        following = last_value if t == rewards.shape[0] - 1 else values[t + 1]
        alive = (~ended[t]).float().unsqueeze(-1)
        delta = rewards[t] + gamma * following * alive - values[t]
        running = delta + gamma * lam * alive * running
        out[t] = running
    return out


def random_scenario(rng: random.Random, seed: int) -> dict:
    time_of_day = rng.choice(list(DEFAULT_RATES))
    rate = round(DEFAULT_RATES[time_of_day] * rng.uniform(0.6, 1.4))
    return {"cmd": "reset", "seed": seed, "timeOfDay": time_of_day, "rate": rate}


def to_arrays(frames: list[dict]) -> tuple[torch.Tensor, torch.Tensor, torch.Tensor, torch.Tensor]:
    signals = len(frames[0]["phase"])
    x = np.zeros((len(frames), signals, MAX_PHASES, FEATURES), dtype=np.float32)
    exists = np.zeros((len(frames), signals, MAX_PHASES), dtype=bool)
    for e, frame in enumerate(frames):
        for s, phases in enumerate(frame["features"]):
            x[e, s, : len(phases)] = phases
            exists[e, s, : len(phases)] = True
    can_switch = np.array([f["canSwitch"] for f in frames], dtype=bool)
    delay = np.array([f["delay"] for f in frames], dtype=np.float32)
    return tuple(torch.from_numpy(a) for a in (x, exists, can_switch, delay))


def validation_jobs(control: str, policy: dict | None = None) -> list[dict]:
    return [
        {"control": control, "policy": policy, "seed": seed, "timeOfDay": tod, "rate": rate, "minutes": 30}
        for tod, rate in DEFAULT_RATES.items()
        for seed in VALIDATION_SEEDS
    ]


def summarize(results: list[dict]) -> dict:
    keys = ("tripSec", "timeInNetworkSec", "arrived", "towed", "maxRedSec", "violations")
    return {k: round(float(np.mean([r[k] for r in results])), 2) for k in keys}


def main() -> None:
    ap = argparse.ArgumentParser()
    ap.add_argument("--out", type=Path, required=True)
    ap.add_argument("--minutes", type=float, default=60)
    ap.add_argument("--envs", type=int, default=12)
    ap.add_argument("--steps", type=int, default=120)
    ap.add_argument("--epochs", type=int, default=4)
    ap.add_argument("--lr", type=float, default=5e-4)
    ap.add_argument("--gamma", type=float, default=0.95)
    ap.add_argument("--lam", type=float, default=0.9)
    ap.add_argument("--entropy", type=float, default=0.002)
    ap.add_argument("--validate-every", type=int, default=15)
    ap.add_argument("--seed", type=int, default=1)
    args = ap.parse_args()

    torch.manual_seed(args.seed)
    torch.set_num_threads(4)
    rng = random.Random(args.seed)
    args.out.mkdir(parents=True, exist_ok=True)
    log = (args.out / "log.jsonl").open("a", encoding="utf-8")

    def record(entry: dict) -> None:
        log.write(json.dumps(entry) + "\n")
        log.flush()
        print(json.dumps(entry), flush=True)

    sims = [SimProcess() for _ in range(args.envs)]
    model = SignalActorCritic()
    policy_params = [*model.linear.parameters(), *model.actor.parameters()]
    opt = torch.optim.Adam(model.parameters(), lr=args.lr, eps=1e-5)

    for control in ("fixed", "longest_queue"):
        record({"validation": control, **summarize(run_jobs(sims, validation_jobs(control)))})

    started = time.time()
    next_seed = FIRST_TRAIN_SEED + args.seed * 100_000

    def reset(sim: SimProcess) -> None:
        nonlocal next_seed
        sim.send(random_scenario(rng, next_seed))
        next_seed += 1

    for sim in sims:
        reset(sim)
    frames = [sim.receive() for sim in sims]
    # Spreads the runs over different stages, so one batch mixes empty and busy roads
    age = [e * EPISODE_STEPS // args.envs for e in range(args.envs)]
    best = float("inf")
    iteration = 0

    while (elapsed := (time.time() - started) / 60) < args.minutes:
        for group in opt.param_groups:
            group["lr"] = args.lr * max(0.05, 1 - elapsed / args.minutes)
        batch: dict[str, list[torch.Tensor]] = {
            k: [] for k in ("x", "exists", "can", "action", "logp", "value", "reward", "ended")
        }
        for _ in range(args.steps):
            x, exists, can, _ = to_arrays(frames)
            with torch.no_grad():
                dist = torch.distributions.Categorical(logits=model.logits(x, exists))
                action = dist.sample()
                value = model.value(x, exists)
            for sim, phases in zip(sims, action.tolist()):
                sim.send({"cmd": "act", "phases": phases})
            frames = [sim.receive() for sim in sims]
            delay = to_arrays(frames)[3]
            ended = torch.zeros(args.envs, dtype=torch.bool)
            for e, sim in enumerate(sims):
                age[e] += 1
                if age[e] >= EPISODE_STEPS:
                    age[e] = 0
                    ended[e] = True
                    reset(sim)
                    frames[e] = sim.receive()
            for key, item in (
                ("x", x),
                ("exists", exists),
                ("can", can),
                ("action", action),
                ("logp", dist.log_prob(action)),
                ("value", value),
                ("reward", -delay.clamp(max=MAX_DELAY) / 10),
                ("ended", ended),
            ):
                batch[key].append(item)

        data = {k: torch.stack(v) for k, v in batch.items()}
        with torch.no_grad():
            x, exists, _, _ = to_arrays(frames)
            last_value = model.value(x, exists)
        advantage = gae(
            data["reward"], data["value"], last_value, data["ended"], args.gamma, args.lam
        )
        returns = advantage + data["value"]
        flat = {k: data[k].flatten(0, 2) for k in ("x", "exists", "can", "action", "logp")}
        advantage, returns = advantage.flatten(), returns.flatten()
        # The signal ignores requests outside `canSwitch`, so those steps teach only the critic
        chosen = advantage[flat["can"]]
        advantage = (advantage - chosen.mean()) / (chosen.std() + 1e-8)

        kls, value_losses, entropies = [], [], []
        for _ in range(args.epochs):
            for idx in torch.randperm(len(returns)).split(4096):
                x, exists = flat["x"][idx], flat["exists"][idx]
                can = flat["can"][idx].float()
                dist = torch.distributions.Categorical(logits=model.logits(x, exists))
                log_ratio = dist.log_prob(flat["action"][idx]) - flat["logp"][idx]
                ratio = log_ratio.exp()
                adv = advantage[idx]
                gain = torch.min(ratio * adv, ratio.clamp(0.8, 1.2) * adv)
                count = can.sum().clamp(min=1)
                entropy = (dist.entropy() * can).sum() / count
                policy_loss = -(gain * can).sum() / count
                value_loss = torch.nn.functional.smooth_l1_loss(
                    model.value(x, exists), returns[idx]
                )
                loss = policy_loss + 0.5 * value_loss - args.entropy * entropy
                opt.zero_grad()
                loss.backward()
                # Clipped apart: a jam makes the critic's gradient huge, which would mute the policy's
                torch.nn.utils.clip_grad_norm_(policy_params, 0.5)
                torch.nn.utils.clip_grad_norm_(model.critic.parameters(), 0.5)
                opt.step()
                with torch.no_grad():
                    kls.append((((ratio - 1) - log_ratio) * can).sum().item() / count.item())
                    value_losses.append(value_loss.item())
                    entropies.append(entropy.item())
            if np.mean(kls[-10:]) > 0.02:
                break

        iteration += 1
        record(
            {
                "iteration": iteration,
                "minutes": round((time.time() - started) / 60, 2),
                "reward": round(data["reward"].mean().item(), 4),
                "kl": round(float(np.mean(kls)), 5),
                "valueLoss": round(float(np.mean(value_losses)), 4),
                "returnVar": round(returns.var().item(), 4),
                "entropy": round(float(np.mean(entropies)), 4),
            }
        )
        if iteration == 1 or iteration % args.validate_every == 0:
            # Validation replaces the live runs, so every environment starts over afterwards
            policy = model.export()
            result = summarize(run_jobs(sims, validation_jobs("policy", policy)))
            record({"validation": "policy", "iteration": iteration, **result})
            for name in ("latest", f"iter{iteration:04d}"):
                (args.out / f"{name}.json").write_text(json.dumps(policy), encoding="utf-8")
            torch.save(model.state_dict(), args.out / "latest.pt")
            if result["timeInNetworkSec"] < best and result["violations"] == 0:
                best = result["timeInNetworkSec"]
                (args.out / "best.json").write_text(json.dumps(policy), encoding="utf-8")

    for sim in sims:
        sim.close()


if __name__ == "__main__":
    main()
