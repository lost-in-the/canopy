---
type: object
cluster: core
universe: live
status: verified
verified_at: 2026-12-05
commit: a3a9b6f
entity: src/core/label-layout.ts
description: Wire-aware deterministic edge-label placement, semantic confluent hub buses, and Flow/Sequence/State layouts
---

# Label, Confluent Bus, and Flow/State Layouts

Owns pure deterministic geometry helpers: wire-aware zero-overlap edge-label placement (`placeEdgeLabelsDeterministically`), semantic confluent hub bus consolidation (`buildConfluentHubBuses`), and Branching Flow, Sequence, and State Machine layouts (`src/core/flow.ts`).

## Why this shape

ELK places orthogonal wires cleanly but does not prevent edge labels from blanketing unrelated vertical wires or merging 13+ identical fan-in arrowheads into one grey wedge. Keeping wire-aware label placement, confluent bus grouping, and flow/sequence/state geometry in pure DOM-free `src/core/` makes every pixel deterministic, testable in Vitest without a browser, and order-independent.

## Shape

- Wire-aware label placement: `placeEdgeLabelsDeterministically(nodes, edges, allPolylines?)` uses exact Liang-Barsky segment-vs-AABB intersection (`segmentIntersectsBox`) to guarantee **0** card overlaps, **0** label-label overlaps, and **0** unrelated wire intersections (`visible: false` suppression if every card-free spot crosses another wire), with `priority` for diff edges (`src/core/label-layout.ts:142-328`).
- Semantic confluent hub buses: `buildConfluentHubBuses(nodes, edges, minGroupSize = 4, edgePolylines?)` groups `>= 4` identical `(hubId, direction, side, via, async, status)` degree-1 leaf edges into one collector spine + single trunk + ONE arrowhead + ONE label (`reference ×12`) while keeping `proposed`/`removed` edges and atypical `via` edges (`method_call`, `1 call`) completely separate and offset by `>= 16px` at hub ports (`src/core/label-layout.ts:340-536`).
- Behavioral views: `evaluateFlow()`, `layoutFlowLanes()` (with `74px` bypass bus headroom), `layoutFlowSequence()`, `layoutStateMachine()` (`src/core/flow.ts:126-570`).

## Connected to

- **owns:** `PlacedEdgeLabel`, `ConfluentBusGroup`, `EvaluatedFlow`, `LanesLayout`, `SequenceLayout`, `StateLayout`
- **owned-by:** headless core (`src/core/index.ts`)
- **joins:** [canopy-map-element.md](../runtime/canopy-map-element.md) (renders buses, halos, labels, and behavioral views), [workers-and-layout.md](../runtime/workers-and-layout.md) (provides positioned nodes & edge polylines)
- **looks-like-but-is-not:** `ElkLayoutClient` (`src/component/layout-client.ts` runs ELK/star node & wire layout; this module never invokes ELK)

## If you change this

- **Hits:** `src/component/canopy-map.ts` (`renderArchitectureSvg`, `renderBranchingFlow`, `renderSequenceView`, `renderStateView`), `test/core.test.ts`
- **Does not hit:** `src/core/slice.ts` or `src/core/diff.ts` (semantic graph data is untouched)

## Surfaces

| Surface | Role |
|---|---|
| `<canopy-map>` | Calls `buildConfluentHubBuses`, `placeEdgeLabelsDeterministically`, and `layoutFlow*`/`layoutStateMachine` |
| `test/core.test.ts` | Asserts zero overlaps, wire avoidance, bus separation, and flow wave evaluation |

## See

- Source: [src/core/label-layout.ts](../../../src/core/label-layout.ts), [src/core/flow.ts](../../../src/core/flow.ts)
