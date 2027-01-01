# Canopy (`@lost-in-the/canopy`)

Strict-CSP, Trusted-Types architecture visualization Web Component and headless TypeScript core for 10,000+ unit monoliths (`lost-in-the/woods` & `woods-map`).

## Mission

Help people and agents trace problems to their causes and changes to their effects. Show the evidence and its limits.

Make architecture easier to change. Compare a proposed refactor with what actually changed. A simpler diagram must preserve the paths it claims to show, even when it groups files together.

## Where things live

| Path | Role | What it holds |
|---|---|---|
| `CONTEXT.md` | L1 catalog | Repo universes (`live` / `leftover` / `ghost`), name collisions, verification commands |
| `map/` | System map | Walkable edit graph of live nouns, processes, invariants, and change-impact index |
| `src/core/` | Live source | Pure, DOM-free core engine: IDs, validation, diff/editor, slicing, label/bus/flow layout, Woods adapters |
| `src/component/` | Live source | `<canopy-map>` Shadow DOM Web Component, ELK worker client, standalone SVG/PNG export, CSS |
| `src/worker/` | Live source | Off-main-thread 10k-unit `GraphIndex` Web Worker |
| `schemas/` | Live factory | Canonical JSON Schemas (`arch.graph.v1`, `arch.diff.v1`, `arch.slice.v1`, `arch.layout.v1`) |
| `scripts/` | Live tools | Build (`build.mjs`), CSP static linter (`lint-csp.mjs`), demo server, TS/Woods indexers |
| `test/` | Live checks | Vitest core/parity suite (`core.test.ts`) + headless Chromium strict-CSP E2E (`e2e-csp.mjs`) |
| `demo/` | Live demo | Standalone strict-CSP interactive explorer (`npm run demo` on `:4173`) |
| `docs/` | Reference | Architecture spec, Woods/WoodsMap integration report, TS indexer research |
| `spike/` | Leftover | Phase 0 feasibility harness — do not implement against this |

## Route by task

| If you need to… | Open first | Then stop at |
|---|---|---|
| Orient on architecture, universes, or rules | [CONTEXT.md](CONTEXT.md) and [map/AGENTS.md](map/AGENTS.md) | The task's object/process card |
| Check what a change hits before editing | [map/effects/CONTEXT.md](map/effects/CONTEXT.md) | Listed cards + cited `src/` files |
| Edit core graph, IDs, diff, slicing, or layouts | [map/objects/core/_index.md](map/objects/core/_index.md) | `npm run lint && npm run typecheck && npm test` |
| Edit `<canopy-map>`, CSS, workers, or SVG export | [map/objects/runtime/_index.md](map/objects/runtime/_index.md) | Full build + `npm run test:browser` |
| Check CSP, Trusted Types, or determinism rules | [map/_meta/invariants.md](map/_meta/invariants.md) | `node scripts/lint-csp.mjs` |
| Wire or debug `woods` / `woods-map` integration | [docs/woods-map-integration-report.md](docs/woods-map-integration-report.md) | Ruby parity tests in `test/core.test.ts` |
| Run the full verification & release gate | [map/processes/build-lint-and-verify.md](map/processes/build-lint-and-verify.md) | All 6 checks green (`0` violations) |

## The one rule

Never claim a change is done until every invariant in [map/_meta/invariants.md](map/_meta/invariants.md) holds and the check for its surface passes. Do not copy rules into this file — link to their home.
