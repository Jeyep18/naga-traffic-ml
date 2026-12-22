# AGENTS.md — Naga Traffic Sandbox

## Project overview

Client-only 3D traffic simulation sandbox built on Naga City's real OpenStreetMap roads, with offline-trained ML features (RL traffic signals, later surrogate predictor and planner) running in the browser as small TypeScript policies at $0/month on static hosting.

Core invariants:

- The simulation core (`packages/sim-core`) is pure TypeScript with no DOM, no rendering, no `Math.random`, and no transcendental `Math.*` calls (`pow`, `sin`, `cos`, `atan2`, `exp`, `log`). Only IEEE-754 basic arithmetic and `Math.sqrt` are allowed.
- Simulation results never depend on frame rate (fixed `0.1 s` timestep in a Web Worker / headless Node).
- No vehicle may overlap another vehicle or run a red light.
- Every inferred OSM default carries explicit `"estimated"` provenance.
- Never present simulation or ML output as a forecast of real-world Naga traffic.
- Always show visible OSM ODbL attribution (`© OpenStreetMap contributors`).

## Workflow and roles

- One branch per milestone (`milestone/m1-world`, `milestone/m2-traffic`, etc.).
- Reviewers write only inside `docs/reviews/`.
- Never commit, push, deploy, purchase, publish, message anyone, or enable paid services without explicit user authorization.
- Never fabricate performance numbers, ML results, or user feedback.
- Record milestone handoffs in `docs/handoff/<milestone>.md` with test steps and tweakable parameters.

## Skills

| Phase                 | Skill                               | Scope                  | Status                                    | Use it for                                                                                            |
| --------------------- | ----------------------------------- | ---------------------- | ----------------------------------------- | ----------------------------------------------------------------------------------------------------- |
| Every phase (ambient) | caveman                             | always, ambient        | installed                                 | short progress updates; normal prose for docs                                                         |
| Every phase (ambient) | ponytail                            | always, ambient        | installed                                 | smallest complete change, no speculative abstractions                                                 |
| Planning              | grill-me                            | always                 | user-invoked: ask user to run `/grill-me` | stress-test the plan before M1                                                                        |
| Architecture          | graphify                            | always                 | installed                                 | map modules and data flow once code exists                                                            |
| Completion            | verify-and-stop                     | always                 | installed                                 | prove acceptance criteria before claiming done                                                        |
| UI                    | ask-emil -> emil-design-engineering | when: web-ui           | installed                                 | router, then primary design authority for panels and controls                                         |
| Components            | shadcn                              | when: web-ui           | installed                                 | panel components and theming                                                                          |
| Final UI pass         | ui-polish                           | when: web-ui           | installed                                 | polish before each UI milestone is done                                                               |
| Implementation        | tdd                                 | when: nontrivial logic | installed                                 | test-first for IDM/MOBIL, signals, determinism, scenario migrations (Vitest; pytest for the pipeline) |
| Charts                | dataviz                             | when: data-heavy       | Claude Code plugin only                   | metrics charts and the congestion palette                                                             |
| Major review          | council                             | opt-in                 | installed; paid, uses other providers     | only with user approval                                                                               |

Rules:

- Load a skill only for its task.
- Have at most two non-ambient skills loaded for the current task. Ambient skills do not count, a router stops counting once it hands off, and a specialist replaces the general skill for its task.
- Use opt-in skills only with explicit user approval.
- If a listed skill is missing in the current environment, tell the user and continue without it.
- When a recurring task has no skill, search with `npx skills find <query>`, vet the result (install count, source, stars), and propose it to the user before installing.
