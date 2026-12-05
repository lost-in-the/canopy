---
type: process
universe: live
status: verified
verified_at: 2026-12-05
commit: a3a9b6f
consumes:
  - ../objects/core/graph-and-ids.md
  - ../objects/runtime/canopy-map-element.md
  - ../objects/runtime/export-and-demo.md
produces:
  - ../objects/runtime/workers-and-layout.md
description: Full local and CI verification gate covering Biome, CSP/TT static lint, link check, TypeScript, build, Vitest, and Chromium E2E
---

# Build, Lint, and Verify Gate

Runs the deterministic check sequence that validates code style, strict CSP/Trusted Types safety, ICM map links, TypeScript types, production bundles, unit/parity tests, and headless Chromium E2E.

## Input → Movement → Output

Takes the checked-in `src/`, `demo/`, `scripts/`, `test/`, and `map/` trees. Runs static linters, typechecking, `esbuild` bundling into `dist/`, Vitest unit/parity tests, and Playwright Chromium strict-CSP E2E against both `require-trusted-types-for 'script'` and `worker-src 'none'`. Produces the 5 shippable files in `dist/` and a binary pass/fail verdict (exit code `0`).

## Why this shape

Static checks (`lint-csp.mjs`, Biome, `links.py`) catch CSP violations, `forEach` regressions, and broken doc links in milliseconds before paying for a full build and headless Chromium run; E2E then proves real browser Trusted Types and `elk-worker` execution.

## Steps

1. Static lint + CSP/Trusted-Types scan + ICM link check:
   `npm run lint && npx biome lint demo && npm run lint:links` (`scripts/lint-csp.mjs`, `biome.json`, `map/_tools/links.py`).
2. TypeScript strict check:
   `npm run typecheck` (`tsconfig.json`).
3. Build 5 production assets into `dist/`:
   `npm run build` (`scripts/build.mjs`).
4. Headless core, Woods/Ruby parity, label/bus, and TS self-indexer tests:
   `npm test` (`test/core.test.ts`, `scripts/index-ts.test.mjs`).
5. Strict-CSP + Trusted Types Chromium E2E (10k monolith, Telemetry diff, Station Hub, SVG/PNG export, ARIA keyboard nav, Propose editor, `worker-src 'none'` fallback):
   `npm run test:browser` (`test/e2e-csp.mjs`).
6. Optional live demo fixture refresh when testing `npm run demo`:
   `npm run index:self` (and `node scripts/convert-woods.mjs --dir <path-to-woods-payload>/gen-1 --out dist/woods-real-full.graph.json` when a local Woods payload is present).

## If you change this

- **Hits:** `.github/workflows/ci.yml`, `package.json`, `scripts/build.mjs`, `scripts/lint-csp.mjs`
- **Does not hit:** `src/core/*` business logic

## Surfaces

| Surface | Role |
|---|---|
| Local dev & coding agents | Run before committing or shipping |
| GitHub Actions (`.github/workflows/ci.yml`) | Runs steps 1–5 on every push and PR to `main` |

## See

- Invariants: [../_meta/invariants.md](../_meta/invariants.md)
- Source: [package.json](../../package.json), [.github/workflows/ci.yml](../../.github/workflows/ci.yml), [scripts/build.mjs](../../scripts/build.mjs), [scripts/lint-csp.mjs](../../scripts/lint-csp.mjs), [test/e2e-csp.mjs](../../test/e2e-csp.mjs)
