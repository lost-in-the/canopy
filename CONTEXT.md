# Canopy — Repository Context

Canopy builds strict-CSP static browser/worker artifacts in `dist/` from `src/` (`canopy-core.esm.js`, `canopy.esm.js`, `canopy.css`, `canopy-index.worker.js`, `canopy-layout.worker.js`, `portal/*`) plus the headless Node runtime (`canopy-node.esm.js`) for standalone CLI authoring, workspace serving, and zero-JS static HTML/SVG docs.

## Universes

| Universe | Paths | Rule |
|---|---|---|
| **live** | `src/`, `schemas/`, `scripts/`, `demo/`, `examples/`, `skills/`, `test/`, `Dockerfile`, `docs/architecture-spec.md`, `docs/agent-standalone-strategy.md`, `docs/woods-map-integration-report.md`, `docs/ts-indexer-research.md`, `.github/workflows/ci.yml` | Source of truth. Implement and cite against these. |
| **leftover** | `spike/`, `docs/phase-0-report.md` | Phase 0 feasibility harness. Kept for history; touch only if explicitly removing or archiving. |
| **ghost** | Server-side `woods-map` additions (`?generation=` pinning, `/landscape.json`, structured Flow/State JSON) | Documented in [docs/woods-map-integration-report.md](docs/woods-map-integration-report.md), not yet built in `lost-in-the/woods-map`. Do not assume they exist on a live server. |

## Name collisions (product vs. code)

| Product term | Code symbol / file |
|---|---|
| Proposal / To-Be editor | `DiffDraft` (`src/core/editor.ts`) → emits `ArchDiffV1` (`schemas/arch.diff.v1.schema.json`) |
| Confluent hub bus | `ConfluentBusGroup` via `buildConfluentHubBuses()` (`src/core/label-layout.ts`) |
| 2-wing hub star | `tryBalancedStarLayout()` (`src/component/layout-client.ts`) |
| WoodsMap SHA-256 IDs | `canopyNodeId()` / `canopyEdgeId()` with `WOODS_MAP_ID_OPTIONS` (`{ escapeHtmlEntities: true }`, `src/core/adapters/woods-map.ts`) |
| Zoom-adaptive label hiding | `data-lod="compact" \| "detail"` on `svg.scene` (`src/component/canopy-map.ts`, `src/component/canopy.css`) |

## Factory vs. product

- **Factory (stable, checked into git):** `schemas/`, `map/_meta/invariants.md`, `src/`, `scripts/`, `test/`, `biome.json`, `tsconfig.json`.
- **Product (generated, gitignored):** `dist/*` (built bundles, `canopy-self.graph.json`, `woods-real-full.graph.json`, E2E preview PNGs).

## Navigation & checks

- Walk the edit graph from [map/AGENTS.md](map/AGENTS.md) or jump straight to change impact in [map/effects/CONTEXT.md](map/effects/CONTEXT.md).
- Hard rules live once in [map/_meta/invariants.md](map/_meta/invariants.md).
- Verification command sequence: [map/processes/build-lint-and-verify.md](map/processes/build-lint-and-verify.md).
