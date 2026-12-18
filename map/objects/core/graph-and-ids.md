---
type: object
cluster: core
universe: live
status: verified
verified_at: 2026-12-05
commit: a3a9b6f
entity: src/core/types.ts
description: Canonical ArchGraphV1 schema, SHA-256 node/edge IDs, presets, validation, and Woods/WoodsMap adapters
---

# Graph, IDs, and Woods Adapters

Owns the canonical `ArchGraphV1` model, deterministic SHA-256 identity hashing (`canopyNodeId` / `canopyEdgeId`), preset registries, runtime validation, and ingestion adapters for `lost-in-the/woods` and `woods-map`.

## Why this shape

Canopy shares node and edge IDs byte-for-byte with Ruby's `WoodsMap::GraphElements` (Rails ActiveSupport `.to_json` HTML-entity escaping) while staying pure TypeScript with zero browser or Node crypto dependencies. Separating `validateGraph` from adapters guarantees malformed payloads never throw inside the worker or UI.

## Shape

- Core contracts & schemas: `ArchGraphV1`, `ArchNode`, `ArchEdge`, `ArchFlow`, `ArchStateMachine`, `SnapshotBindingCertificate` (`src/core/types.ts:22-244`, mirrored in `schemas/arch.graph.v1.schema.json` and `schemas/arch.slice.v1.schema.json`); TypeScript-only runtime contracts `SnapshotBindingResult`, `StructuralDigestVerification`, `DataProvider` (`src/core/types.ts:53-85`, `src/core/types.ts:646-688`, not JSON Schema artifacts).
- Pure-JS SHA-256 & identity helpers: `canopyNodeId()`, `canopyEdgeId()`, `compareCodePoints()`, `SYNTHETIC_PREFIX = 'syn:'` (`src/core/ids.ts:3-98`, `src/core/sha256.ts`).
- Woods/WoodsMap parity & ingestion: `WOODS_MAP_ID_OPTIONS = { escapeHtmlEntities: true }`, `normalizeSnapshotBindingPayload()`, `fromWoodsMapNeighbourhood()`, `fromWoodsPublishedGraph()`, `fromWoodsExport()`, `createWoodsMapDataProvider()`, `WoodsMapSnapshotExpiredError`, `woodsMapUnitUrl()` (`src/core/adapters/woods-map.ts`).
- Presets: 44-kind `RAILS_WOODS_PRESET`, `C4_PRESET` (with `domain` = `Module Group`), `resolveKindStyle()` (`src/core/presets.ts:3-122`).
- Validation: `validateGraph()`, `validateSnapshotBindingCertificate()`, `validateDiff()`, `validateSlice()`, `validateLayout()` (`src/core/validate.ts`).

## Connected to

- **owns:** `ArchGraphV1`, `PresetDefinition`, `WOODS_MAP_ID_OPTIONS`
- **owned-by:** headless core package (`src/core/index.ts`)
- **joins:** [slice-and-index.md](slice-and-index.md) (consumes `ArchGraphV1`), [diff-and-draft.md](diff-and-draft.md) (patches `ArchGraphV1`), [canopy-map-element.md](../runtime/canopy-map-element.md) (`setGraph` / `setProvider`)
- **looks-like-but-is-not:** `ArchSliceV1` (a bounded view projection of `ArchGraphV1`, owned by [slice-and-index.md](slice-and-index.md))

## If you change this

- **Hits:** `test/core.test.ts` (Ruby 4.0 + ActiveSupport golden SHA-256 fixtures), `scripts/convert-woods.mjs`, `scripts/index-ts.mjs`, `schemas/arch.graph.v1.schema.json`, [slice-and-index.md](slice-and-index.md)
- **Does not hit:** ELK/star routing (`src/component/layout-client.ts`) or CSS tokens (`src/component/canopy.css`) unless a new node `kind` is added to presets

## Surfaces

| Surface | Role |
|---|---|
| `lost-in-the/woods` & `woods-map` | Produces `dependency_graph.json`, `graph_analysis.json`, `/graph/neighbourhood`, `/search/palette` |
| `scripts/convert-woods.mjs` & `scripts/index-ts.mjs` | Writes `ArchGraphV1` JSON files |
| `src/worker/index.worker.ts` & `<canopy-map>` | Reads `ArchGraphV1` |

## See

- Source: [src/core/types.ts](../../../src/core/types.ts), [src/core/ids.ts](../../../src/core/ids.ts), [src/core/adapters/woods-map.ts](../../../src/core/adapters/woods-map.ts), [src/core/validate.ts](../../../src/core/validate.ts), [src/core/presets.ts](../../../src/core/presets.ts)
- Integration notes: [docs/woods-map-integration-report.md](../../../docs/woods-map-integration-report.md)
