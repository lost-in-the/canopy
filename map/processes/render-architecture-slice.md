---
type: process
universe: live
status: verified
verified_at: 2026-12-05
commit: a3a9b6f
consumes:
  - ../objects/core/slice-and-index.md
  - ../objects/runtime/workers-and-layout.md
  - ../objects/core/layout-and-labels.md
produces:
  - ../objects/runtime/canopy-map-element.md
description: End-to-end architecture rendering from GraphIndex slice through ELK/star layout, confluent buses, wire-aware labels, and LOD
---

# Render Architecture Slice

Turns a bounded `ArchSliceV1` into a zero-overlap, strict-CSP SVG scene with confluent hub buses, circuit crossing halos, and zoom-adaptive LOD.

## Input → Movement → Output

Takes a user navigation target (`overview`, `container`, `neighborhood`, or `expandBoundary`) and requests an `ArchSliceV1` from `index.worker.ts` (or `localIndex` fallback) under a monotonic `navSeq` guard. Measures card dimensions in Shadow DOM, routes nodes and wires via `ElkLayoutClient` (or `tryBalancedStarLayout` for pure `>= 8`-leaf hubs), groups repeated leaf-to-hub edges into confluent buses, and places remaining edge labels without card, label, or unrelated-wire collisions. Emits pure DOM SVG layers (`lanesG`, `edgesG`, `nodesG`, `edgeLabelsG`) with `data-lod` visibility, hover/pin handlers, and `canopy:rendered`.

## Why this shape

Separating bounded slicing (worker) → node/wire layout (ELK worker or star) → bus & wire-aware label placement (pure core) → pure DOM SVG emission keeps 10,000+ unit monoliths responsive under strict CSP while preventing stale async navigations from overwriting newer views.

## Steps

1. Start an atomic navigation token (`beginNavigation()`) and fetch `ArchSliceV1` via `DataProvider`, `index.worker.ts`, or `localIndex` (`src/component/canopy-map.ts:1120-1200`).
2. Wait for `stylesheetReady` and `document.fonts.ready`, measure card sizes via `CardMeasurer`, and call `layoutClient.layoutSlice()` (`src/component/canopy-map.ts:1254-1267`).
3. Inside `ElkLayoutClient.layoutSlice()`, check `tryBalancedStarLayout()` first for unidirectional `>= 8`-leaf neighborhood hubs; otherwise run `elk.layered` in `canopy-layout.worker.js` with `deterministicGridFallback()` on worker error (`src/component/layout-client.ts:162-420`).
4. Inside `renderArchitectureSvg()`, build confluent hub buses via `buildConfluentHubBuses(layout.nodes, slice.edges, 4, edgePolylineMap)`, collect all rendered polylines, and place remaining labels via `placeEdgeLabelsDeterministically(..., allPolylines)` (`src/component/canopy-map.ts:1440-1635`).
5. Render `.edge-halo`, `.edge-path-hit`, `.edge-path`, `.bus-junction`, and `.edge-lbl-g`, wire 75ms hover grace + click-to-pin, fit camera, and sync `data-lod` (`compact` when visual edge groups `> 10` and `scale < 0.72`, else `detail`) (`src/component/canopy-map.ts:1636-1725`, `src/component/canopy-map.ts:2980-3020`).

## If you change this

- **Hits:** `src/component/canopy.css` (LOD and highlight selectors), `src/component/svg-export.ts` (relies on rendered classes and `data-lod`), `test/e2e-csp.mjs`
- **Does not hit:** `src/core/diff.ts` or `src/core/adapters/woods-map.ts`

## Surfaces

| Surface | Role |
|---|---|
| `<canopy-map>` | Executes steps 1–5 and dispatches `canopy:rendered` |
| `canopy-index.worker.js` & `canopy-layout.worker.js` | Execute slicing and ELK layout off the main thread |

## See

- Objects: [slice-and-index.md](../objects/core/slice-and-index.md), [workers-and-layout.md](../objects/runtime/workers-and-layout.md), [layout-and-labels.md](../objects/core/layout-and-labels.md), [canopy-map-element.md](../objects/runtime/canopy-map-element.md)
- Source: [src/component/canopy-map.ts](../../src/component/canopy-map.ts), [src/component/layout-client.ts](../../src/component/layout-client.ts)
