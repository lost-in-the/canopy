---
type: object
cluster: core
universe: live
status: verified
verified_at: 2026-12-05
commit: b8050e2
entity: src/core/diff.ts
description: ArchDiffV1 patch application, verification against a new snapshot, and interactive DiffDraft undo/redo editor
---

# Diff and Proposal Draft (`ArchDiffV1` / `DiffDraft`)

Owns applying, verifying, and interactively authoring `as-is` → `to-be` architecture proposals (`ArchDiffV1` operations and immutable `DiffDraft` undo/redo stacks).

## Why this shape

Proposals are structured, reviewable operation ledgers (`add_node`, `update_node`, `move_node`, `remove_node`, `add_edge`, `remove_edge`, `rewire_edge`, `split_node`, `add_note`) rather than raw graph snapshots so both humans and agents can verify whether a PR actually implemented the proposed architecture against a newer `ArchGraphV1`.

## Shape

- Diff application, verification & architectural scorecard: `applyDiff(baseGraph, diff)` (detects `staleBase`, blocks reviving removed nodes and prototype-polluting patches, returns a distinct generation), `verifyDiff(baseGraph, diff, newGraph)` (`src/core/diff.ts:33`, `src/core/diff.ts:411`), and `computeDiffScorecard(baseGraph, diff, appliedGraph)` (`src/core/diff.ts:622`) computing dynamic `syncDelta`, `asyncDelta`, `crossBoundaryDelta`, `nodesAdded`, `nodesRemoved`, and live 2-hop synchronous reverse blast (`reverseBlastBefore` → `reverseBlastAfter`).
- Interactive editor state: `DiffDraft`, `createDiffDraft()`, `draftToDiff()`, `draftUndo()`, `draftRedo()`, `draftAddNode()`, `draftUpdateNode()`, `draftMoveNode()`, `draftRemoveNode()`, `draftAddEdge()`, `draftRemoveEdge()`, `draftRewireEdge()`, `draftAddNote()`, `draftDeleteOp()`, `describeDiffOperation()` (`src/core/editor.ts:13-395`).
- Schema & validation: `schemas/arch.diff.v1.schema.json` and `validateDiff()` (`src/core/validate.ts:207`).

## Connected to

- **owns:** `ArchDiffV1`, `DiffDraft`, `ApplyDiffResult`, `VerifyDiffResult`, `DiffScorecard`
- **owned-by:** headless core (`src/core/index.ts`)
- **joins:** [graph-and-ids.md](graph-and-ids.md) (patches `ArchGraphV1`), [slice-and-index.md](slice-and-index.md) (diff-incident units and edges prioritized in container slices), [canopy-map-element.md](../runtime/canopy-map-element.md) (`Propose` editor panel + `canopy-diff-change` event)
- **looks-like-but-is-not:** `demo/demo.js` sample diff fixture (demo data only, not the diff engine)

## If you change this

- **Hits:** `schemas/arch.diff.v1.schema.json`, `src/core/validate.ts`, `src/worker/index.worker.ts` (`apply-diff` action), `src/component/canopy-map.ts` (editor panel), `test/core.test.ts`, `test/e2e-csp.mjs`
- **Does not hit:** `src/core/flow.ts` or `src/component/svg-export.ts` (they render status classes already present on nodes/edges)

## Surfaces

| Surface | Role |
|---|---|
| `<canopy-map>` `Propose` panel | Reads/writes `DiffDraft`, emits `canopy-diff-change` |
| PR / Export drawer (`toMarkdown`, Agent Diff JSON) | Reads `ArchDiffV1` & `VerifyDiffResult` |
| CLI / MCP agents | Author and verify `arch.diff.v1` JSON |

## See

- Source: [src/core/diff.ts](../../../src/core/diff.ts), [src/core/editor.ts](../../../src/core/editor.ts)
- Schema: [schemas/arch.diff.v1.schema.json](../../../schemas/arch.diff.v1.schema.json)
