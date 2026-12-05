---
type: object
cluster: core
universe: live
status: verified
verified_at: 2026-12-05
commit: ef62833
entity: src/core/slice.ts
description: Bounded deterministic ArchSliceV1 projection, hub containment, search, pathfinding, and diff-preserving container slicing
---

# Graph Index and Slicing (`GraphIndex` / `ArchSliceV1`)

Projects a 10,000+ unit `ArchGraphV1` into bounded, deterministic `ArchSliceV1` views (`overview`, `container`, `neighborhood`, `path`) with automatic hub containment, cursor pagination, and diff preservation.

## Why this shape

Sending thousands of nodes to ELK or SVG freezes the browser and creates unreadable hairballs. `GraphIndex` enforces strict visible card/edge budgets while keeping diff-incident units/edges intact (so proposed/removed relationships are never silently evicted by degree caps) and grouping high-degree hub neighbors into expandable `syn:hub:` buckets.

## Shape

- Cursor encoding: `encodeContainerCursor()`, `decodeContainerCursor()` (`src/core/slice.ts:80-95`).
- `GraphIndex` methods (`src/core/slice.ts:101`):
  - `sliceOverview()` — groups units by `domainCluster`, `package`, or `namespace` into `syn:grp:` cards + bundled cross-group edges.
  - `sliceContainer()` — retains container units incident to `proposed`/`modified`/`removed` edges ahead of `maxNodes`, supports `diffFocus: true` (isolating changed units + 1-hop neighbors and `hasDiff` external proxies), prioritizes diff edges ahead of `maxEdges`, and emits explicit status-preserving cross-container diff edges.
  - Graph overlays (`src/core/overlays.ts`): `resolveBlastOverlay()`, `resolveFlowOverlay()`, and `resolveTimelineWindow()` match typed `(identifier, type)` references from `woods-map` (`BlastRadius`, `GraphFlow`, `GraphTimeline`) onto the active `ArchSliceV1`.
  - `sliceNeighborhood()` & `expandHubBucket()` — automatic hub containment with paginated `hub:` cursors supporting `::` Ruby namespaces.
  - `searchUnits()` & `findShortestPath()` — deterministic code-point sorted search and BFS pathing.

## Connected to

- **owns:** `GraphIndex`, `ArchSliceV1`, `SliceNode`, `SliceEdge`
- **owned-by:** headless core (`src/core/index.ts`), instantiated in `src/worker/index.worker.ts` and as local fallback in `src/component/canopy-map.ts`
- **joins:** [graph-and-ids.md](graph-and-ids.md), [diff-and-draft.md](diff-and-draft.md), [workers-and-layout.md](../runtime/workers-and-layout.md)
- **looks-like-but-is-not:** `src/component/layout-client.ts` (computes x/y geometry for an already-sliced `ArchSliceV1`; never queries the full 10k graph)

## If you change this

- **Hits:** `src/worker/index.worker.ts`, `src/component/canopy-map.ts` (breadcrumbs, cursor handling, stats HUD), `test/core.test.ts`, `test/e2e-csp.mjs` (Telemetry diff & Station Hub containment assertions)
- **Does not hit:** `src/core/ids.ts` (ID hashing) or `src/core/flow.ts` (Flow/Sequence/State views read `graph.flows` / `graph.states` directly)

## Surfaces

| Surface | Role |
|---|---|
| `src/worker/index.worker.ts` | Runs `GraphIndex` off the main thread |
| `<canopy-map>` fallback (`localIndex`) | Runs `GraphIndex` on main thread when `worker-src 'none'` |
| `scripts/convert-woods.mjs` | Smoke-tests `sliceOverview()` at conversion time |

## See

- Source: [src/core/slice.ts](../../../src/core/slice.ts), [src/core/overlays.ts](../../../src/core/overlays.ts)
- Schema: [schemas/arch.slice.v1.schema.json](../../../schemas/arch.slice.v1.schema.json)
