---
type: object
cluster: runtime
universe: live
status: verified
verified_at: 2026-12-06
commit: 946d601
entity: src/component/canopy-map.ts
description: <canopy-map> strict-CSP Shadow DOM Web Component, SVG rendering, zoom LOD, hover/pinning, Outline, and Propose UI
---

# `<canopy-map>` Web Component (`CanopyMapElement`)

Owns the strict-CSP, Trusted-Types Shadow DOM Custom Element (`<canopy-map>`), interactive pan/pinch-zoom canvas, confluent bus + crossing-halo SVG rendering, zoom-adaptive `data-lod`, hover/click-to-pin isolation, Accessible Outline, and `Propose` diff editor.

## Why this shape

Using pure DOM/SVG element creation (`document.createElement` / `document.createElementNS`) with an external `stylesheet-src` CSS file and zero inline `style=""` attributes guarantees 100% compatibility with `require-trusted-types-for 'script'` and `WoodsMap::ContentSecurityPolicy` across host Rails apps.

## Shape

- Public element & attributes: `CanopyMapElement` (`src/component/canopy-map.ts:66`), `defineCanopyElement()` (`src/component/canopy-map.ts:3483`), observed attributes `stylesheet-src`, `layout-worker-src`, `index-worker-src`, `preset`, `data-theme` (`dark`, `light`, `violet`, `hc`), `data-cvd`.
- Public methods: `setGraph()`, `setDiff()`, `getDiff()`, `setSlice()`, `setProvider()`, `setView()`, `setEditMode()`, `setDiffFocus()`, `setPlumbingFold()`, `setShowExternals()`, `setBlinkAsIs()`, `setPickMode()`, `setPickedNodes()`, `getPickedNodes()`, `highlightNode()`, `highlightEdge()`, `setTypeFilter()`, `setViaFilter()`, `clearFilters()`, `setOverviewMatrixMode()`, `setHubPlateGraphMode()`, `setBlastOverlay()`, `setFlowOverlay()`, `setTimelineOverlay()`, `clearOverlays()`, `resetLayoutPositions()`, `setExpanded()`, `loadOverview()`, `drillIntoContainer()`, `focusNeighborhood()`, `expandBoundaryCursor()`, `undoProposal()`, `redoProposal()`, `exportSvg()`, `exportPng()`, `fitToViewport()`.
- Extracted pure-DOM/SVG component modules:
  - `src/component/dom.ts`: `h()`, `svgEl()`, `truncateText()`, `roundedOrthoPath()`, `drawCardSvg()`.
  - `src/component/render-layers.ts`: `buildLegendPopover()`, `renderHubPlate()`, `renderAtlasMatrix()`.
  - `src/component/render-views.ts`: `smoothCruise()`, `renderBranchingFlowView()`, `renderSequenceViewLayer()`, `renderStateViewLayer()`.
  - `src/component/render-outline.ts`: `renderOutlinePanel()`, `formatExportText()`.
  - `src/component/render-editor.ts`: `renderEditorPanelView()`, `renderEditorBodyView()`, `renderEditorLedgerView()`.
  - `src/component/render-overlays.ts`: `renderOverlayBarView()` (Blast, Flow, Timeline, Diff Scorecard + `Blink As-Is`).
- Architecture SVG, Hub Plate & Container DSM rendering: monochrome resting cards with docked `facets` subtitles (`⛁ table`, `N rts · N vws`, `↗N ext`), `roundedOrthoPath()` (`src/component/dom.ts:40`) `8px` orthogonal fillets, tiered resting edge weights (`.edge-ext`, `.edge-plumb`, `.dense-edges`) with `0.16` tap-to-isolate dimming, low-signal `code_reference` label suppression (`.low-signal`), confluent hub buses (`buildConfluentHubBuses`, skipped on overview), `placeEdgeLabelsDeterministically(..., allPolylines)`, `.edge-halo` crossing bridges + `14px` non-scaling `.edge-path-hit` strokes, chromatic analytical lenses (`.diff-bg`, `.ov-focus`, `.ov-blast-1..3`, `.ov-risk`, `.ov-flow`, `.ov-flow-cur`, `.ov-timeline`), live Diff Scorecard + zero-shift `Blink As-Is` (`.blink-asis`) / Overview `Inspect diff:` CTA, pickable multi-unit selection (`.picked`), live type/via filtering (`.filtered-out`), pure-DOM/SVG `.hub-plate-layer`, and `.atlas-layer` (Top-20 Container DSM + sticky-header searchable/sortable Boundary Health directory).
- Interaction, Drag, Mobile & LOD: `ResizeObserver` viewport auto-refit (preserving manual zoom/pan), `?` Legend & Shortcuts popover, `75ms` hover leave-grace (`scheduleHoverLeave`), click-to-pin edges/buses (`pinnedEdgeId` / `pinnedBusId`), `Escape` & empty-canvas unpin, direct card drag with generation-keyed `localStorage` persistence (`canopy:positions:v1`, LRU of 24), click-to-focus Proposal operations, Outline `.rel-btn` focus/hover wire highlighting, zoom-adaptive `data-lod="compact" | "detail"` (`syncSceneLod`), and `@container canopy-shell (max-width: 580px)` narrow-screen layout.
- Styling & themes: all visual tokens, 4-theme parity (`dark` Night Slate, `light` Field Paper, `violet` Night Violet, `hc` High Contrast AAA), Okabe-Ito `data-cvd="on"`, `forced-colors`, `.edge-halo`, `.bus-junction`, `.picked`, `.filtered-out`, and LOD visibility rules live in `src/component/canopy.css`.

## Connected to

- **owns:** `<canopy-map>` DOM lifecycle, camera/gesture state, `canopy:rendered`, `canopy:node-activate`, `canopy:pick-change`, `canopy:hover-change`, and `canopy-diff-change` CustomEvents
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

- Source: [src/component/canopy-map.ts](../../../src/component/canopy-map.ts), [src/component/dom.ts](../../../src/component/dom.ts), [src/component/render-layers.ts](../../../src/component/render-layers.ts), [src/component/render-views.ts](../../../src/component/render-views.ts), [src/component/render-outline.ts](../../../src/component/render-outline.ts), [src/component/render-editor.ts](../../../src/component/render-editor.ts), [src/component/render-overlays.ts](../../../src/component/render-overlays.ts), [src/component/canopy.css](../../../src/component/canopy.css)
- Invariants: [../../_meta/invariants.md](../../_meta/invariants.md)
