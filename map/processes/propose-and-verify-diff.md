---
type: process
universe: live
status: verified
verified_at: 2026-12-05
commit: a3a9b6f
consumes:
  - ../objects/core/graph-and-ids.md
  - ../objects/core/diff-and-draft.md
produces:
  - ../objects/core/slice-and-index.md
  - ../objects/runtime/canopy-map-element.md
description: Interactive as-is -> to-be proposal authoring, diff application, diff-preserving slicing, and snapshot verification
---

# Propose and Verify Architecture Diff

Authors `arch.diff.v1` operations interactively (or via agent JSON), applies them over `ArchGraphV1`, preserves every changed unit and edge through container slicing, and verifies implementation against a future snapshot.

## Input → Movement → Output

Takes a base `ArchGraphV1` plus either an existing `ArchDiffV1` or user edits in `<canopy-map>`'s `Propose` panel. Mutates an immutable `DiffDraft` with undo/redo history, serializes `draftToDiff()`, runs `applyDiff()` in both main-thread `localIndex` and `index.worker.ts`, and re-slices the active navigation target (`overview`, `container`, or `neighborhood`) while retaining diff-incident units and edges. Emits `canopy-diff-change` for host persistence and exports PR Markdown, Mermaid, or Agent Diff JSON.

## Why this shape

Separating the immutable operation ledger (`DiffDraft` → `ArchDiffV1`) from the materialized graph (`applyDiff`) guarantees undo/redo stays exact, conflict checks (`staleBase`, missing targets) surface cleanly, and `verifyDiff()` can check whether a later Woods snapshot implemented each proposed change.

## Steps

1. Initialize `DiffDraft` from `(baseGraph, activeDiff)` via `createDiffDraft()` (`src/core/editor.ts:54`, `src/component/canopy-map.ts:925`).
2. Apply an editor action (`draftAddNode`, `draftUpdateNode`, `draftMoveNode`, `draftRemoveNode`, `draftAddEdge`, `draftRemoveEdge`, `draftRewireEdge`, `draftAddNote`, `draftDeleteOp`, `draftUndo`, `draftRedo`) and call `commitDraft()` (`src/component/canopy-map.ts:1020-1036`).
3. Recompute `applyDiff(baseGraph, diff)` in `refreshWithDiff()`, updating `appliedGraph`, `localIndex`, and `indexWorker` (`apply-diff`), then reload the active container/neighborhood/overview (`src/core/diff.ts:32`, `src/component/canopy-map.ts:1080-1114`).
4. Inside `GraphIndex.sliceContainer()`, retain all container units incident to `proposed`/`modified`/`removed` edges ahead of `maxNodes`, prioritize diff edges ahead of `maxEdges`, and keep `hasDiff` external proxies (`src/core/slice.ts:185-330`).
5. Dispatch `canopy-diff-change`, refresh the PR Export drawer (`toMarkdown`), and optionally run `verifyDiff(baseGraph, diff, newGraph)` in CLI/CI (`src/core/diff.ts:410`).

## If you change this

- **Hits:** `schemas/arch.diff.v1.schema.json`, `src/core/validate.ts`, `src/core/slice.ts`, `test/core.test.ts`, `test/e2e-csp.mjs` (editor + Telemetry diff assertions)
- **Does not hit:** `src/core/flow.ts` (Flow/Sequence/State views do not mutate `DiffDraft`)

## Surfaces

| Surface | Role |
|---|---|
| `<canopy-map>` `Propose` panel & `As-Is / Diff / To-Be` switcher | Authors and previews `ArchDiffV1` |
| Host apps & agents | Consume `canopy-diff-change` and run `verifyDiff()` |

## See

- Objects: [graph-and-ids.md](../objects/core/graph-and-ids.md), [diff-and-draft.md](../objects/core/diff-and-draft.md), [slice-and-index.md](../objects/core/slice-and-index.md)
- Source: [src/core/diff.ts](../../src/core/diff.ts), [src/core/editor.ts](../../src/core/editor.ts), [src/core/slice.ts](../../src/core/slice.ts)
