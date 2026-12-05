# Architecture Specification: Canopy (`<canopy-map>`)

> **Name:** `Canopy` (`@lost-in-the/canopy`, `<canopy-map>`) — fits the `woods` / `woods-map` / `thicket` family  
> **Status:** Approved — Ready for **Phase 0 Technical Spike** (ELK worker under real `woods-map` CSP + main-thread font sizing + 200-card layout timing + expand/collapse stability)

---

## 1. Executive Summary & Locked Criteria

Existing architecture diagrammers fail on large legacy monoliths (10,000+ indexed Rails units across 100+ namespaces): static text tools produce hairline spaghetti or refuse to render, canvas graph libraries sacrifice crisp typography and screen-reader accessibility, and build-time C4 tools cannot lazily slice live data or export `as-is` → `to-be` structural diffs.

**Chosen Direction — Composed Custom Core:**
- **Headless Core (`@lost-in-the/canopy/core`):** Pure, DOM-free TypeScript + published JSON Schemas (`validate`, `apply`, `verify`, `slice`, `toMermaid`, `toMarkdown`) usable directly by agents, `woods` CLI/MCP, and Node pipelines without a browser.
- **Strict-CSP Web Component (`<canopy-map>`):** Zero-dependency ESM SVG viewer + interactive proposal UI with full keyboard/ARIA outline, built on proven layout math (`ELK.js` in a dedicated same-origin Web Worker + lightweight deterministic layouts for Lanes, Sequence, and State).

| Dimension | Locked Requirement |
| :--- | :--- |
| **Product Boundary** | Standalone package/repo consumed by `woods-map`, `woods`, CLI/MCP agents, and non-Rails apps |
| **Packaging & CSP** | Pre-built zero-dep ESM (`canopy.esm.js`, `canopy.css`, `canopy-index.worker.js`, `canopy-layout.worker.js`); strict-CSP safe (no `style=""` HTML attrs, no `eval`, no `blob:` workers/images; CSSOM `setProperty` + SVG geometry attrs allowed) |
| **Scale & Pinning** | 10,000+ units smoothly; generation-pinned snapshots, bounded traversal, god-model hub containment, browser-capable + lazy host provider |
| **Visual Structure** | Hybrid: 1 zoomable multi-level canvas + specialized views (**Flow/Lanes**, **Sequence**, **State Machine**) over one semantic model |
| **Flow & Branching** | OpenTelemetry-shaped span tree with transaction boundaries, fork/join markers, condition scenarios, and explicit evidence provenance (`static \| inferred \| runtime \| declared`); ambient pulses OFF by default |
| **Editing & Diffs** | Readonly explore mode + `as-is` → `to-be` structural proposals (`arch.diff.v1`) with preconditions, conflict reporting, and `canopy verify` to check PR implementation. *(v2: blank-canvas freeform authoring)* |
| **Look & Taxonomy** | Minimalist full-radius tinted cards + consistent top-left SVG kind chip (no floating left bars), Coop-at-Night dark/light/`data-cvd="on"` tokens, swappable presets (`rails-woods`, `c4`, custom) |
| **Accessibility** | Visible/toggleable HTML outline, relationship list, and step list derived from the same state; single-tab-stop ARIA tree; focus restoration by stable ID; `prefers-reduced-motion` |

---

## 2. System Architecture & Module Split

```mermaid
flowchart TD
    subgraph Headless["@lost-in-the/canopy/core (Pure DOM-Free, Node/CLI/Agent Ready)"]
        Schemas["JSON Schemas: graph.v1 · slice.v1 · diff.v1 · layout.v1"]
        Engine["validate() · apply() · verify() · slice()"]
        Exporters["toMermaid() · toMarkdown() · toDiffSummary()"]
    end

    subgraph Workers["Static Same-Origin Web Workers (Split Bundles)"]
        IdxW["canopy-index.worker.js (Lightweight 10k Indexer & Slicer)"]
        LayoutW["canopy-layout.worker.js (ELK.js ~440KB, Lazy-Loaded)"]
    end

    subgraph Component["<canopy-map> Web Component (Zero-Dep ESM, Strict CSP)"]
        Measure["Main-Thread Font Metrics (post document.fonts.ready)"]
        Store["Reactive Store (Generation, Slice, Diff, Undo/Redo)"]
        SVG["Strict-CSP SVG Scene (No Pan Filters, non-scaling-stroke)"]
        FlowUI["Scenario/Trace Player (Span Tree, Fork/Join, Visited Trail)"]
        A11y["Synchronized HTML Outline + Relations + Step List"]
        Raster["SVG & data:-URI PNG Exporter"]
    end

    Headless --> Store
    Headless --> IdxW
    Measure --> LayoutW --> Store
    IdxW --> Store
    Store --> SVG
    Store --> FlowUI
    Store --> A11y
    Store --> Raster
```

### Static Asset Footprint (Zero Runtime Dependencies)
1. `canopy.esm.js` (~45–65 KB gz): Headless core + `<canopy-map>` Web Component + deterministic Lanes/Sequence/State layouts + SVG/Markdown/Mermaid exporters.
2. `canopy.css` (~6 KB gz): Theme tokens (dark, light, CVD, forced-colors) and component chrome. Loaded as a digested external stylesheet; inherits host fonts (`Inter`, `Fira Code`) because Chromium ignores `@font-face` inside Shadow DOM.
3. `canopy-index.worker.js` (~15 KB gz): Standalone 10k-unit indexing, search, and neighborhood slicing (so loading data never forces downloading ELK).
4. `canopy-layout.worker.js` (~440 KB gz, lazy-loaded): ELK.js compound orthogonal layout. Checked at build time for zero `eval`/`new Function`.

---

## 3. Separated Data Contracts (Four Clean Schemas)

Canonical truth, bounded view slices, semantic proposals, and visual coordinates are **strictly separated** so agents, CLI tools, and lazy hosts never fight over mixed concerns. All four ship as published JSON Schema files (`$schema`).

### 3.1 Identity Grammar (Aligned with `woods` & `woods-map`)
- **Nodes:** Content-addressed `n_<sha256[0..15]>` of `[type, identifier]` (reusing `woods-map`'s exact identity scheme so ambiguous names across types never collide), **plus** human-readable `identifier` and `type` fields so agents never reverse a hash.
- **Edges:** Content-addressed `e_<sha256[0..15]>` of `[fromId, via, toId]` — never positional IDs like `e:42`.
- **Synthetic slice elements** (folded long-tail buckets, bundled cross-group edges): reserved `syn:` prefix. Diff operations are **forbidden** from targeting `syn:` IDs.
- **Proposed nodes:** Use their **eventual real ID** (`n_<sha256>` of `[type, identifier]`) with `status: "proposed"` (no `proposed:` prefix!) so `canopy verify` automatically matches proposals against new code.

### 3.2 Canonical Graph (`arch.graph.v1` — Pure Semantic Truth)
- Carries `generation` (pinned snapshot ID matching `WoodsMap::PublishedIndex`), `preset`, `nodes[]` (`id`, `identifier`, `type`, `layer`, `memberships: { domainCluster, package, namespace }`, `details`), `edges[]` (`id`, `source`, `target`, `kind`, `via`, `async`, `evidence`), `flows[]`, and `states[]`.
- **No dangling references:** schema validation enforces that every edge and span endpoint exists (or is explicitly typed as an `unloaded_stub` in a partial slice).
- **No slice artifacts:** `level`, `omittedNodes`, and view-local counts do **not** live on canonical graph nodes.

### 3.3 Bounded View Slice (`arch.slice.v1` — What the Browser Renders)
- Carries `generation`, `groupingMode: "domain_cluster" | "package" | "namespace"`, `visibleNodeIds[]`, `unloadedStubs[]`, `bundles[]` (lifted cross-group edges via lowest-common-ancestor lifting), `boundaries` (per-node omitted counts + filter-scoped expansion cursors), and `truncation` (`reason`, `budget`, `searchBudgetExhausted`).

### 3.4 Proposal Diff (`arch.diff.v1` — Semantic Human ↔ Agent Contract)
- Keyed to `baseGeneration` (never an unbuildable full-graph hash).
- Each operation carries: `opId`, `author: { type: "human" | "agent", name }`, `rationale`, and explicit `expect` preconditions for safe rebasing.
- **Complete primitive & macro operations:**
  - Nodes: `add_node` (with `status: "proposed"`), `update_node` (rename/retype), `remove_node` (with explicit `cascade: "edges" | "fail"`), `move_node` (`expect: { groupingMode, parentId }`, `newParentId`).
  - Macros: `split_node` (`sourceId`, `into[]`, `edgeAssignment`) and `merge_nodes` (compile to primitives while preserving macro intent for agents).
  - Edges: `add_edge`, `remove_edge`, `rewire_edge` (`expect: { source, target }`, `newSource?`, `newTarget?`).
  - Flows & States: `add_span`, `remove_span`, `rewire_span`, `add_transition`, `remove_transition` — so To-Be flow playback works cleanly.
  - Notes: `add_note` (`targetId`, `text`, optional `opRef`).
- **Stale-base rebasing & closed-loop verification:**
  - `apply(graph, diff)` applies ops in order, returning per-op status: `applied | conflict | missing`.
  - **`canopy verify base.graph.json proposal.diff.json new.graph.json`**: reports which proposed operations the new codebase realized — closing the loop for coding agents checking whether a PR implemented the agreed design.

### 3.5 Layout Sidecar (`arch.layout.v1` — Pure Visual Geometry)
- Keyed by `(generation, view, sliceHash, groupingMode)`. Stores optional manual/pinned positions completely outside `arch.diff.v1`, matching `woods-map`'s A-3 rule.

---

## 4. OpenTelemetry-Shaped Flow Model & Evidence Provenance

Static code analysis (`woods`) produces *possible* paths; runtime telemetry produces *observed* traces. Canopy never conflates the two.

### 4.1 Span-Tree Schema (Replacing Flat Linear / Naive DAG Steps)
```json
{
  "id": "flow:reading-ingest",
  "title": "Sensor Reading → Alert & Archive",
  "kind": "scenario",
  "trigger": "POST /stations/:id/readings",
  "scenarios": [
    { "id": "anomaly", "label": "Anomaly detected", "conditions": { "anomaly?": true } },
    { "id": "normal", "label": "Normal reading", "conditions": { "anomaly?": false } }
  ],
  "spans": [
    { "id": "sp1", "parentId": null, "order": 1, "from": "n_ctrl", "to": "n_svc", "kind": "call", "label": "ingest(batch)", "evidence": "static" },
    { "id": "sp2", "parentId": "sp1", "order": 1, "from": "n_svc", "to": "n_feed", "kind": "external", "label": "GET /forecast", "evidence": "static" },
    { "id": "sp3", "parentId": "sp1", "order": 2, "boundary": "transaction", "from": "n_svc", "to": "n_reading", "kind": "call", "label": "Reading.save!", "evidence": "static" },
    { "id": "sp4", "parentId": "sp3", "order": 1, "fragment": "par", "triggerPhase": "after_commit", "from": "n_reading", "to": "n_alert_job", "kind": "enqueue", "branch": "alert", "evidence": "static" },
    { "id": "sp5", "parentId": "sp3", "order": 2, "fragment": "opt", "condition": "anomaly?", "triggerPhase": "after_commit", "from": "n_reading", "to": "n_archive_job", "kind": "enqueue", "branch": "archive", "evidence": "inferred" },
    { "id": "sp6", "parentId": null, "links": ["sp4"], "order": 1, "from": "n_alert_job", "to": "n_relay", "kind": "external", "label": "POST /alert", "branch": "alert", "repeat": { "kind": "retry", "max": 3 }, "evidence": "static" }
  ]
}
```

### 4.2 Why This Solves Branching & Single-Request Tracking Cleanly
- **Sequential sync calls stay sequential:** `sp2` (`order: 1`) then `sp3` (`order: 2`) under `sp1` execute in order, never falsely animated as a parallel fork.
- **Explicit transaction boundaries:** `after_commit` enqueues hang off `boundary: "transaction"`, distinguishing DB writes from post-commit async handoffs.
- **Async process handoffs (`links[]`):** Enqueuing a Sidekiq job starts a linked root span with a visible **process/queue boundary + time gap** (never pretending two independent background workers tick in lockstep unless evidenced).
- **UML/Mermaid-native fragments (`seq | par | alt | opt | loop`) + `repeat`:** Maps cleanly to Mermaid `sequenceDiagram` blocks and handles retries/loops without illegal DAG back-edges.
- **Evidence & Scenario honesty:**
  - Every span carries `evidence: "static" | "inferred" | "runtime" | "declared"`.
  - Inferred flows are labeled **Scenario**; **Trace** is reserved for correlated runtime telemetry.
  - Picking a named scenario (e.g., `Anomaly detected`) evaluates `alt`/`opt` branches cleanly and dims irrelevant branches; with no scenario selected, playback clearly labels **"Possible paths (union)"**.
- **Readable while paused:** Labeled fork, queue, and join markers + persistent status badges (`completed`, `active`, `pending`, `skipped`, `failed`) + branch filter chips make branching readable even with motion turned off.

---

## 5. Scale, God-Model Containment & Layout Stability

### 5.1 Taming 10,000+ Units & High-Degree Hub Models
1. **Switchable Ownership Groupings:** Default L1 grouping uses `woods`'s **`domain_clusters` / Packwerk `package`** (never blindly rolling up raw Ruby namespaces, matching `woods-map`'s landscape contract), with explicit switchers for `Domain Clusters | Packages | Namespaces` and visible handling of shared/unassigned units.
2. **God-Model Hub Containment:** Before expanding a high-degree hub (e.g., a central `FieldStation` or shared core model), Canopy groups its neighbors by **direction (in/out), relationship kind, and owning package** so one click never floods 400 edges onto the screen. Path queries offer a toggle to exclude generic association hubs and explicitly distinguish **"no path"** from **"search budget exhausted"**.
3. **LCA Edge Bundling & Budgeted Visibility:** Cross-container edges lift to their lowest visible ancestor (LCA) as weighted summary edges. Respects `woods-map` R-4 budgets (refuse-with-reason rather than silently truncating into misleading completeness).
4. **Full Lazy `dataProvider` Contract:** Every call accepts an `AbortSignal`, returns typed errors, and pins `generation` (mismatch triggers explicit stale-snapshot prompt instead of silent mixing):
   - `loadSlice({ generation, groupingMode, parentId?, expandedIds? })`
   - `loadNeighborhood({ generation, nodeId, depth, direction, filters })`
   - `expandBoundary({ generation, nodeId, cursor, pageSize })`
   - `search({ generation, query, limit })`
   - `findPath({ generation, fromId, toId, excludeHubs })`
   - `loadFlow({ generation, flowId })`

### 5.2 Layout Stability & Worker Mechanics
- **Main-thread measurement first:** Measure card `{id, w, h}` on the main thread after `document.fonts.ready` (cached by `(label, kind, zoomLevel)`) before dispatching geometry to `canopy-layout.worker.js`.
- **Mental-map preservation:**
  - Sort nodes and edges deterministically by ID + fix ELK random seed before every run.
  - Prefer **per-container layout** on expand/collapse so sibling containers keep relative positions; anchor the focused card's screen position and smoothly tween old→new geometry.
  - Cache laid-out scenes by `(generation, sliceHash, collapseState, view, options)`.
  - Cancel superseded layouts cleanly by terminating/respawning the worker (latest request wins). No fake "chunked main-thread ELK" fallback — if workers are unavailable, enforce a strict low-node budget or fall back to deterministic grid/lane layout.
- **Edit vs. Layout separation:**
  - **Drag = visual positioning only** (stored in `arch.layout.v1`; explicit "Auto-arrange" resets to ELK).
  - **Move to… = explicit, validated semantic reparent** across domains/packages (recorded in `arch.diff.v1`).
  - One unified command & undo/redo stack across drill-down levels and views, reusing the exact same commands on an empty base in v2 freeform mode.

---

## 6. Minimalist Visual System, Strict CSP & Accessibility

### 6.1 Card Grammar & Motion
- **Clean full-radius cards (no floating left stripes):** Subtle semantic border tint + ultra-soft surface tint paired with a **consistent top-left geometric SVG kind chip** (domain grid, controller arrow, service spark, model/table glyph, job bolt, external globe) + eyebrow label.
- **Overview density:** At L1 overview zoom, cards display only kind chip, name, and compact summary/boundary pill; L3 internal fields hide cleanly below a zoom threshold (never microscopic unreadable text).
- **Theme tokens:** Native CSS custom property mapping to `woods-map` **Coop at Night** dark, light, **`data-cvd="on"`**, and `forced-colors: active` high-contrast mode. Focus rings, arrowheads, and dimmed opacity levels validated against WCAG 2.2 non-text contrast (`≥ 3:1`).
- **Ambient pulses OFF by default:** Clearly labeled as "dependency direction" unless backed by measured traffic; automatically paused during any active Scenario/Trace inspection.

### 6.2 Strict CSP & SVG Performance
- **Allowed under `woods-map` CSP:** SVG presentation attributes (`x`, `y`, `width`, `height`, `d`, `transform`), external digested `canopy.css`, AND **CSSOM writes (`el.style.setProperty`)** (matching `woods-map` D-28). Banned: inline `style="..."` HTML attributes, `eval`, `new Function`, and `blob:` workers/images.
- **SVG 60fps rules:** Never apply `filter: drop-shadow` on cards during pan/zoom (use clean borders or hover-only elevation); drive pan/zoom via a single `<g transform>` per `requestAnimationFrame`; use `vector-effect: non-scaling-stroke`.
- **PNG export under `img-src: self data:`:** Rasterize SVG via **`data:image/svg+xml`** URL (not `blob:`), with metric-matched fallback or embedded font metrics, verified by a mounted-engine CSP request spec.

### 6.3 Operable Accessibility (v1 Foundation)
- Derive the visual SVG AND a **visible/toggleable HTML Outline, Relationship Inspector, and Step List** from the exact same slice & selection state.
- ARIA `role="tree"` uses a **single tab stop** with standard roving-tabindex arrow navigation; connected edges live in a dedicated Relations panel (since trees represent containment, not arbitrary graphs).
- Focus restores by **stable node ID** after async slice/layout updates (with defined parent/root fallback if a node disappears).
- Full keyboard & click/tap equivalents for every interactive action (expand, focus, move, rewire, pin); single-key shortcuts scoped strictly to the focused component.
- `aria-live="polite"` announces explicit user steps and load results; **never announces autoplay ticks**.

---

## 7. Coexistence & Upstream Plan with `woods` & `woods-map`

Canopy integrates cleanly with existing `woods-map` architecture instead of duplicating it:
- **Reuse existing `woods-map` wins:** Keep `MermaidExport` / `PrComment` + vendored GitHub Mermaid 11.16.1 validation (and the 65,536-char refusal rule), respect R-4 budgets, keep light-DOM no-JS fallback content until `<canopy-map>` upgrades, and adopt `WOODS_MAP_GRAPH_BUDGET_MS`-style performance gates on a real **12k-unit fixture** (with dense god-model hub, cross-package cycles, and unresolved dispatch).
- **High-leverage upstream upgrades in `woods` & `woods-map`:**
  1. **`woods` native `arch.graph.v1` emitter:** Single canonical serializer shared by CLI, MCP, and `woods-map` using existing `[type, identifier]` content-addressed IDs.
  2. **`woods` span-tree flow fact export (hard prerequisite for Flow/Lanes):** Emit full published flow facts (call-site provenance, all `after_commit` targets instead of `.first`, transaction boundaries, guards, unresolved dispatch, `via: :inferred`) so Canopy's Scenario view has real causal data.
  3. **`woods-map` generation-pinned `/graph/slice.json` + hub grouping endpoints:** Reopen requested `PublishedIndex` generation (with explicit expired-generation response), bound traversal work, and return filter-scoped boundary cursors.
  4. **Mounted-engine CSP acceptance test in `woods-map`:** Verify digested `canopy-layout.worker.js`, `canopy.css`, worker-blocked fallback, and `data:`-URI PNG export under the real `WoodsMap::ContentSecurityPolicy` header (plus explicit `worker-src assets` for clarity).

---

## 8. Recommended Phased Rollout

| Phase | Deliverable | Exit Gate |
| :--- | :--- | :--- |
| **Phase 0: Technical Spike** *(~3–5 days)* | ELK inside same-origin worker under real `woods-map` CSP; main-thread font sizing; 200-card compound orthogonal timing; expand/collapse stability test | Zero CSP violations, `<250ms` layout at 200 cards, sibling mental-map stability verified |
| **v1.0: Core + Architecture Canvas** | Headless `@lost-in-the/canopy/core` (schemas, `validate`, `apply`, `verify`, PR Markdown/Mermaid); `<canopy-map>` Canvas with switchable groupings, god-model hub containment, read-only To-Be diff overlay + annotations, full ARIA outline; `woods-map` lazy slice adapter *(Pele keeps Sequence/State initially)* | Passes 12k-unit benchmark fixture, keyboard/screen-reader check, and GitHub Mermaid PR validation |
| **v1.1: Branching Flow / Lanes** | `woods` span-tree flow emitter + Canopy Flow/Lanes view (transaction boundaries, fork/join markers, condition scenarios, visited trail, evidence badges) + optional Sequence/State upgrade | Accurate multi-branch playback paused & animated, zero conflation of static vs. runtime evidence |
| **v1.2: Interactive Editor** | Direct-manipulation `as-is` → `to-be` editor (drag-to-pin, validated `Move to…`, add/remove/rewire/split/merge, unified undo/redo across levels) | Full round-trip: human edits → `arch.diff.v1` → agent PR → `canopy verify` passes |
| **v2.0: Freeform Authoring** | Empty-base canvas creation from scratch, snapping/guides, live human ↔ agent co-editing with explicit conflict/ordering protocol | Authoring new architectures without any `woods` index |
