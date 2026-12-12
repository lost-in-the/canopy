---
type: object
cluster: core
universe: live
status: verified
verified_at: 2026-12-06
commit: 946d601
entity: src/core/slice.ts
description: Bounded deterministic ArchSliceV1 projection, hub containment, search, pathfinding, and diff-preserving container slicing
---

# Graph Index and Slicing (`GraphIndex` / `ArchSliceV1`)

Projects a 10,000+ unit `ArchGraphV1` into bounded, deterministic `ArchSliceV1` views (`overview`, `container`, `neighborhood`, `path`) with automatic hub containment, cursor pagination, and diff preservation.

## Why this shape

Sending thousands of nodes to ELK or SVG freezes the browser and creates unreadable hairballs. `GraphIndex` enforces strict visible card/edge budgets while keeping diff-incident units/edges intact (so proposed/removed relationships are never silently evicted by degree caps) and grouping high-degree hub neighbors into expandable `syn:hub:` buckets.

## Shape

- Cursor encoding: `encodeContainerCursor()`, `decodeContainerCursor()` (`src/core/slice.ts:104-116`).
- `GraphIndex` methods (`src/core/slice.ts:122`):
  - `buildPlumbingIndex()` (`src/core/slice.ts:152`) — precomputes strict 1:1 owned `database_table` (stripping leading `table:` prefix), `route`, `view_template`, `concern`, and pure inheritance base hubs (`>= 12` incoming `inheritance` edges, `0` non-inheritance edges). Multi-owner plumbing and diff-touched nodes are never folded.
  - `sliceOverview()` (`src/core/slice.ts:397`) — groups units by `domainCluster`, `package`, or `namespace` into `syn:grp:` cards + bundled cross-group edges.
  - `computeOverviewMatrix()` (`src/core/slice.ts:1277`) — computes a Top-20 Container Dependency Structure Matrix (`OverviewMatrixData`, excluding pure structural `inheritance`/`drawn_in` boilerplate) plus every container's real `cohesionPct`, `leakIn`/`leakOut`, `hasDatabaseTables`, and real cross-container `foreign_key` count (`externalFkCount`).
  - `sliceContainer()` (`src/core/slice.ts:652`) — retains container units incident to `proposed`/`modified`/`removed` edges ahead of `maxNodes` (tightening dense containers `> 60` units to `14` internal / `24` internal edges), supports `diffFocus: true`, `plumbingFold?: boolean`, and `showExternals?: boolean` (always preserving diff-touched external proxies, tracking `hiddenExternalsCount` and per-unit `facets.externalCount`), attaches `degIn`/`degOut`/`facets` + `plumbingFoldedCount`, prioritizes diff edges ahead of `maxEdges`, and emits explicit status-preserving cross-container diff edges.
  - Graph overlays (`src/core/overlays.ts`): separates three distinct verification roles:
    - Certificate equality (`verifySnapshotBinding()`): checks static snapshot consistency only (`repository`, `revision`, `workingTreeState` + `dirtyFingerprint`, `extractionId`, `generation`, `artifactId`, plus exact `target.generation === cert.generation`); never certifies slice unit attachment or runtime behavior.
    - Typed unit attachment (`resolveBlastOverlay()`, `resolveFlowOverlay()`, `resolveTimelineWindow()`): requires both snapshot binding match and exact `(type, identifier)` attachment onto retained non-synthetic, non-proposed slice nodes (rejecting duplicate retained node IDs, non-array/malformed tuple shapes, invalid/conflicting unit IDs, and `proposed`/`removed` Flow edges).
    - Standalone fixture structural digest (`computeGraphStructuralDigest()`, `verifyStructuralDigest()`): reproducible fixture-only structural check (`scope: 'fixture_structural_only'`), never a snapshot binding fallback.
    - `GraphIndex.sliceProvenance()` (`src/core/slice.ts:392`) clones only certificate values across every slice view (`sliceOverview`, `sliceFull`, `sliceContainer`, `sliceNeighborhood`, `expandHubBucket`) so slice mutations never alias `graph.meta.snapshotBinding`.
  - `sliceNeighborhood()` (`src/core/slice.ts:915`), `buildHubPlate()` (`src/core/slice.ts:291`), & `expandHubBucket()` — automatic hub containment with paginated `hub:` cursors supporting `::` Ruby namespaces, plus gravity-tiered `HubPlateData` for pure inheritance base hubs.
  - `searchUnits()` & `findPath()` — deterministic code-point sorted search and bounded BFS pathing.

## Connected to

- **owns:** `GraphIndex`, `ArchSliceV1`, `SliceNode`, `SliceEdge`, `SliceNodeFacets`, `HubPlateData`, `OverviewMatrixData`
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
