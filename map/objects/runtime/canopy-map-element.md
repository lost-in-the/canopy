---
type: object
cluster: runtime
universe: live
status: verified
verified_at: 2026-12-05
commit: ef62833
entity: src/component/canopy-map.ts
description: <canopy-map> strict-CSP Shadow DOM Web Component, SVG rendering, zoom LOD, hover/pinning, Outline, and Propose UI
---

# `<canopy-map>` Web Component (`CanopyMapElement`)

Owns the strict-CSP, Trusted-Types Shadow DOM Custom Element (`<canopy-map>`), interactive pan/pinch-zoom canvas, confluent bus + crossing-halo SVG rendering, zoom-adaptive `data-lod`, hover/click-to-pin isolation, Accessible Outline, and `Propose` diff editor.

## Why this shape

Using pure DOM/SVG element creation (`document.createElement` / `document.createElementNS`) with an external `stylesheet-src` CSS file and zero inline `style=""` attributes guarantees 100% compatibility with `require-trusted-types-for 'script'` and `WoodsMap::ContentSecurityPolicy` across host Rails apps.

## Shape

- Public element & attributes: `CanopyMapElement` (`src/component/canopy-map.ts:90`), `defineCanopyElement()` (`src/component/canopy-map.ts:3086`), observed attributes `stylesheet-src`, `layout-worker-src`, `index-worker-src`, `data-theme`, `data-cvd`.
- Public methods: `setGraph()`, `setDiff()`, `getDiff()`, `setSlice()`, `setProvider()`, `setView()`, `setEditMode()`, `setDiffFocus()`, `setBlastOverlay()`, `setFlowOverlay()`, `setTimelineOverlay()`, `clearOverlays()`, `resetLayoutPositions()`, `setExpanded()`, `loadOverview()`, `drillIntoContainer()`, `focusNeighborhood()`, `expandBoundaryCursor()`, `undoProposal()`, `redoProposal()`, `exportSvg()`, `exportPng()`, `fitToViewport()`.
- Architecture SVG rendering (`renderArchitectureSvg`): builds confluent hub buses (`buildConfluentHubBuses`) with individual pickable member stubs + wire-free bus label placement, places remaining labels with `placeEdgeLabelsDeterministically(..., allPolylines)`, renders `.edge-halo` crossing bridges + `14px` non-scaling `.edge-path-hit` strokes, swaps active arrowheads to `#canopy-arrow-hi`, applies `Diff` background dimming (`.diff-bg`) and `woods-map` overlay classes (`.ov-focus`, `.ov-blast-1..3`, `.ov-risk`, `.ov-flow`, `.ov-flow-cur`, `.ov-timeline`), and lifts active `.edge-g` / `.edge-lbl-g` to top of paint order (`applyHighlightClasses`).
- Interaction, Drag & LOD: `75ms` hover leave-grace (`scheduleHoverLeave`), click-to-pin edges/buses (`pinnedEdgeId` / `pinnedBusId`), `Escape` & empty-canvas unpin, direct card drag with generation-keyed `localStorage` persistence (`canopy:positions:v1`, LRU of 24), readable zoom floor (`>= 0.75` on dense views), click-to-focus Proposal operations, Outline `.rel-btn` focus/hover wire highlighting, and zoom-adaptive `data-lod="compact" | "detail"` (`syncSceneLod`).
- Styling & themes: all visual tokens, dark/light/`data-cvd="on"`/`forced-colors`, `.edge-halo`, `.bus-junction`, and LOD visibility rules live in `src/component/canopy.css`.

## Connected to

- **owns:** `<canopy-map>` DOM lifecycle, camera/gesture state, `canopy:rendered`, `canopy:node-activate`, and `canopy-diff-change` CustomEvents
- **owned-by:** browser bundle entry (`src/index.ts`)
- **joins:** [workers-and-layout.md](workers-and-layout.md), [export-and-demo.md](export-and-demo.md), [layout-and-labels.md](../core/layout-and-labels.md), [diff-and-draft.md](../core/diff-and-draft.md)
- **looks-like-but-is-not:** `demo/demo.js` (host page wrapper that loads sample datasets and toggles theme/CVD on `<canopy-map>`)

## If you change this

- **Hits:** `src/component/canopy.css`, `src/component/svg-export.ts` (relies on SVG class names and `data-lod`), `scripts/lint-csp.mjs`, `test/e2e-csp.mjs`
- **Does not hit:** `src/core/*` pure unit tests unless public method signatures or slice/layout contracts change

## Surfaces

| Surface | Role |
|---|---|
| Host apps (`woods-map`, `demo/index.html`) | Mounts `<canopy-map>`, calls public methods, listens for `canopy:*` / `canopy-diff-change` events |
| Users (mouse, trackpad, touch, keyboard) | Pans/zooms, drills in, pins edges, navigates ARIA Outline, drafts `as-is` → `to-be` proposals |

## See

- Source: [src/component/canopy-map.ts](../../../src/component/canopy-map.ts), [src/component/canopy.css](../../../src/component/canopy.css)
- Invariants: [../../_meta/invariants.md](../../_meta/invariants.md)
