# Canopy Standalone Agent-Authoring & Delivery Strategy

> **Status:** Implemented (v1 Phases 1–4 Complete; all 6 verification gates + Docker `--read-only` & `file://` E2E green; post-v1 items tracked below)
> **Goal:** Enable AI agents to create, validate, preview, and share rich architectural maps, flows, sequences, state machines, and proposal diffs on demand — with **zero `woods-map` dependency** — delivered either as **zero-server `file://`-safe static HTML docs** or via an **ultra-simple, instant-boot container / local server**.

---

## 1. Locked Design Decisions

Every major design trade-off has been resolved up front:

| Area | Decision |
|---|---|
| **Primary workflow** | **Agent-authored maps first** (agents investigate any codebase, RFC, or design and author maps/flows/states/diffs on demand). Automated indexers (`canopy-index-ts`, `woods`, future indexers) act as optional feeders into the same `arch.graph.v1` contract. |
| **Delivery model** | **Two tiers:** (1) tiny zero-config container + matching `canopy serve` local HTTP server for full interactive `<canopy-map>`, **plus** (2) pre-rendered `file://`-safe static HTML/SVG docs for zero-server sharing and git-committed documentation. |
| **Workspace scope** | **Directory-based workspace/catalog as default** (drop multiple maps, flows, and proposals into a folder like `docs/architecture/` or `.canopy/` for a browsable portal with deep links), with single-diagram export as a special case. |
| **Agent interface** | **Unified `canopy` CLI + concise agent `SKILL.md` first** (works across all shell-capable agents and CI without daemon/MCP setup). MCP server deferred as an optional thin wrapper later. |
| **Human-in-the-loop editing** | **Stateless & read-only over disk files in v1.** Humans can still use `<canopy-map>`'s client-side Proposal Editor (`arch.diff.v1`) and export/copy diffs or PR Markdown back to an agent. Live write-back APIs deferred post-v1. |
| **Agent authoring format** | **Ergonomic JSON shorthand (`canopy.author.v1` for maps + `canopy.diff.author.v1` for proposals)** compiled deterministically to canonical `arch.graph.v1` / `arch.diff.v1` (auto-hashed IDs, flat group names, node-key edge/diff refs, sensible defaults), while accepting raw canonical JSON everywhere seamlessly. |
| **Static HTML rendering engine** | **Pure-Node headless SVG renderer** (Node `elkjs` + Canopy's shared core layout/bus/label/flow/primitive geometry, **zero Chromium required**) for fast portable builds anywhere. Optional Playwright fallback only when PNG rasterization or live browser capture is requested. |
| **Static HTML UX & CSP** | **Zero-JS pure HTML/CSS + embedded SVGs** (`:target`-based view routing for Overview / Containers / Flows / Sequences / States / Diffs, working SVG drill-in links, per-SVG namespaced `<defs>`, scrollable `.svg-stage` with CSS Fit/1:1 toggle, light/dark support). Works over `file://` and passes `script-src 'none'` (folder mode also passes `style-src 'self'`). |
| **Container & server runtime** | **Tiny Node Alpine container** sharing exact server code with `canopy serve`: one-liner local Docker boot **and** homelab/K3s-ready (read-only rootfs, `/healthz`, `CANOPY_BASE_PATH` with trailing-slash redirect, ConfigMap symlink-safe scanning, stat-inode polling for zero-restart live updates). |
| **Schema & preset upgrades** | Backwards-compatible extensions only: expanded C4/infrastructure node kinds wired cleanly through `data-accent`/`data-dashed` CSS + `flow.ts` lane inference, small-graph flat/direct slice support, optional top-level narrative/annotations, and optional `canopy.json` workspace manifest. |
| **Packaging & distribution** | **Local-first for v1:** `Dockerfile` + local CLI build + local skill install (`~/.agents/skills/canopy/`). Defer npm & GHCR publishing pipelines until v1 is battle-tested. |

---

## 2. Current Baseline vs. Target Architecture

### What Already Works Without `woods-map` Today

Canopy's core engine is already decoupled from `woods-map`:
- **Canonical data contracts** in [src/core/types.ts](../src/core/types.ts) and [schemas/](../schemas/) (`arch.graph.v1`, `arch.diff.v1`, `arch.slice.v1`, `arch.layout.v1`) support C4 architecture maps, proposals, branching flows, sequences, state machines, and generic overlays.
- **Full client-side indexing & slicing** via `GraphIndex` ([src/core/slice.ts](../src/core/slice.ts)) works in-browser without any backend server (Overview, Container drill-in, Matrix, Hub Plate, Hub-Contained Neighborhood, Search, and Pathfinding).
- **Pure-TS layout & export primitives** exist in [src/core/flow.ts](../src/core/flow.ts) (`layoutFlowLanes`, `layoutFlowSequence`, `layoutStateMachine`), [src/core/label-layout.ts](../src/core/label-layout.ts) (`placeEdgeLabelsDeterministically`, `buildConfluentHubBuses`), and [src/core/exporters.ts](../src/core/exporters.ts) (`toMermaid`, `toMermaidSequence`, `toMermaidState`, `toMarkdown`).
- **Strict-CSP static server pattern** exists in [scripts/demo-server.mjs](../scripts/demo-server.mjs) (121 lines, zero external dependencies).
- **TypeScript repo indexer** exists in [scripts/index-ts.mjs](../scripts/index-ts.mjs) (`canopy-index-ts`).

### Concrete Codebase Gaps & Field-Tested Traps This Strategy Resolves

Code-level audit plus a live field report from authoring a 70-unit, 149-edge, 3-flow, 9-scenario, 37-op-diff Rails monolith review in Canopy `0.1.0-alpha.0` surfaced 11 specific gaps in the existing runtime that must be solved directly:

1. **Small conceptual diagrams collapse into opaque boxes:** `CanopyMapElement.setGraph()` (`src/component/canopy-map.ts:1163`) unconditionally calls `GraphIndex.sliceOverview()` (`src/core/slice.ts:352-489`), which aggregates every graph into synthetic domain boxes. A 7-node conceptual map hides all 7 nodes behind 3–4 summary boxes; an ungrouped 10-node diagram collapses into a single `(unassigned)` box with 0 edges; and `showExternals` defaults to `false` (`canopy-map.ts:181`), hiding cross-group edges on drill-in. Additionally, `formatScopeLabel()` (`canopy-map.ts:2837-2841`) slices URI-encoded group names without `decodeURIComponent()` (rendering `"Edge & API"` as `"Edge%20%26%20API"`).
2. **Authoring & diff friction (both standalone AND against real Woods exports):** Raw `arch.graph.v1` and `arch.diff.v1` require explicit SHA-256 node/edge IDs and matching `baseGeneration`. Even against real Woods-exported `arch.graph.v1` files, agents had to write custom scripts re-implementing `canopyNodeId`/`canopyEdgeId` with `WOODS_MAP_ID_OPTIONS` just to author `remove_edge` ops, and case-sensitive `domainCluster` typos (`"shipping"` vs `"Shipping"`) silently created duplicate domain containers. **Both standalone graphs AND canonical/Woods graphs need key-based diff shorthand + case-collision validation.**
3. **Live `<canopy-map>` ignores `C4_PRESET` colors and Flow swimlanes only recognize Rails kinds:** `drawCardSvg()` (`canopy-map.ts:1782-1806`) only sets `.kind-<type>`, while `src/component/canopy.css:399-413` only styles 8 Rails classes — leaving C4/infra nodes flat grey in live views (while colored in `svg-export.ts`). Meanwhile, `inferLane()` (`src/core/flow.ts:103-125`) falls back to `'SERVICE'` for `client`, `gateway`, `database`, and `worker`, stacking 5+ nodes into one colliding swimlane.
4. **Multi-flow, Sequence scenario filtering, and Diff import are missing in the UI:**
   - `activeFlowIndex` (`canopy-map.ts:227`) and `activeStateIndex` (`canopy-map.ts:234`) are hardcoded to `0` — `flows[1..N]` and `states[1..N]` are unreachable without DevTools JS.
   - `Sequence` view drops the Scenario filter bar entirely, rendering the full union of all scenarios (20+ actors × 23+ spans) heavily truncated.
   - `demo/demo.js:516-562` rejects `arch.diff.v1` on `Load JSON…` / drag-drop, and `<canopy-map>`'s `Propose` panel has no "Import Diff JSON" button.
   - There is no public `selectNode(id)` method to highlight/pan an annotation's target without resetting the active slice.
5. **Flow, Sequence, SVG Export & Mermaid syntax bugs on real monoliths (`src/core/flow.ts`, `src/core/exporters.ts`, `src/component/svg-export.ts`):**
   - `layoutFlowLanes()` (`flow.ts:257-263`) and `layoutFlowSequence()` include actors from **skipped** scenarios even when a scenario is selected — creating tall 12-actor lanes whose auto-fit shrinks text to ~4px.
   - `boundary: 'transaction'` and `span.attributes` (e.g., `fileLine`, `reads`, `mutations`, `txState`) have no visual transaction bracket or step inspector in Lanes/Sequence, forcing critical hazards (`HTTP INSIDE TX`) into truncated 24-char labels.
   - `toMermaidSequence()` (`src/core/exporters.ts:205`) sorts `flow.spans` flat by `a.order - b.order`, scrambling hierarchical `parentId` spans, omits `rect` (transaction) and `alt` (branch) blocks, **and produces invalid Mermaid `sequenceDiagram` syntax** because `escapeMermaidLabel()` (`exporters.ts:34-43`) leaves raw `;` unescaped and emits `&amp;`/`&lt;`/`&gt;` (Mermaid `sequenceDiagram` treats `;` as a statement delimiter — `#59;` / `#35;` / `#60;` / `#62;` / `#38;` entity syntax is required).
   - `buildStandaloneSvg()` (`src/component/svg-export.ts:154-292`) omits `.lifeline`, `.t-lane-sub`, `.lane-title`, `.state-init`, `.diff-bg`, and `.flow-skipped` presentation attributes — causing exported Sequence SVGs/PNGs to lose all vertical lifelines! Export downloads also hardcode `canopy-architecture.png` regardless of active view.
6. **No unified CLI, Node bundle, or agent skill:** `scripts/build.mjs` only builds 5 browser/worker files (Node 20 cannot run `.ts` files directly), and no `canopy` CLI or `SKILL.md` exists.
7. **Single-file ephemeral demo vs. reloadable workspace portal:** [demo/index.html](../demo/index.html) wipes uploaded graphs/diffs on browser refresh and cannot produce shareable team review links or run as a ready-to-boot container.
8. **`file://` + strict CSP vs. headless SVG:** Interactive `<canopy-map>` requires HTTP(S) for ESM + same-origin ELK Web Worker, while SVG drawing currently lives in browser DOM code (`canopy-map.ts` + `svg-export.ts`).
9. **Static CSP linting skips `.html` files:** `scripts/lint-csp.mjs:27` already walks all of `src/` for `.ts/.js/.mjs`, but completely ignores `.html` files (`src/portal/index.html`, `demo/index.html`).

### Target Pipeline

```mermaid
flowchart LR
  subgraph Inputs["Agent & Indexer Inputs (Workspace Dir)"]
    A1["*.canopy.json\n(Graph Shorthand)"]
    A2["*.canopy.diff.json\n(Diff Shorthand)"]
    A3["*.graph.json / *.diff.json\n(Canonical v1 JSON)"]
    A4["canopy.json\n(Optional Workspace Manifest)"]
    IDX["Optional Indexers\n(canopy-index-ts / woods)"] --> A3
  end

  subgraph Core["@lost-in-the/canopy Core, Render & Unified CLI"]
    CMP["canopy compile / validate\n(Deterministic IDs + Structural Gen Hash)"]
    CORE["Pure Core Engine (src/core/)\n(GraphIndex + Flat Slice, Layout, Labels, Buses, Flow/Seq/State)"]
    NSVG["Headless Renderer (src/render/ + src/node/)\n(Node elkjs + Shared Primitives & Palette)"]
  end

  subgraph Tier1["Tier 1: Live Interactive (HTTP/S, Strict CSP)"]
    SRV["canopy serve <dir>\n(Zero-dep Node HTTP Server)"]
    CTR["Tiny Alpine Container\ndocker run -v ./maps:/data:ro"]
    UI["Workspace Portal + <canopy-map>\n(Catalog, Live Poll/SSE, ELK Worker, Diff Editor)"]
    SRV --> UI
    CTR --> UI
  end

  subgraph Tier2["Tier 2: Portable Docs (Zero Server, file:// Safe)"]
    HTML["Zero-JS Static HTML Docs\n(:target Tabs, Namespaced SVGs, Fit/1:1 Toggle)"]
    EXT["SVG / Mermaid / PR Markdown\n(+ Optional --browser PNG)"]
  end

  A1 --> CMP
  A2 --> CMP
  A3 --> CMP
  A4 --> SRV
  A4 --> HTML
  CMP --> CORE
  CORE --> SRV
  CORE --> CTR
  CORE --> NSVG
  NSVG --> HTML
  CORE --> EXT
```

---

## 3. Component 1: Ergonomic Agent Authoring, Small-Graph Support & Workspace Conventions

### 3.1 Graph Authoring Shorthand (`canopy.author.v1`)

Agents can write **either** canonical `arch.graph.v1` **or** a compact, deterministic authoring JSON (`*.canopy.json`) that compiles 1:1 into `arch.graph.v1`:

```json
{
  "$schema": "canopy.author.v1",
  "title": "Checkout & Fulfillment Architecture",
  "description": "Async order placement with outbox relay to warehouse fulfillment.",
  "preset": "c4",
  "view": "auto",
  "tags": ["payments", "rfc-042"],
  "annotations": [
    {
      "title": "Why Outbox?",
      "target": "checkout-api",
      "kind": "decision",
      "body": "Avoids dual-write drift between Postgres and NATS during broker blips."
    }
  ],
  "groups": {
    "edge": "Edge & API",
    "checkout": "Checkout Domain",
    "fulfillment": "Fulfillment Domain"
  },
  "nodes": [
    { "key": "web", "label": "Storefront UI", "kind": "client", "group": "edge" },
    { "key": "gw", "label": "API Gateway", "kind": "gateway", "group": "edge" },
    { "key": "checkout-api", "label": "Checkout Service", "kind": "service", "group": "checkout", "summary": "Validates cart, reserves inventory, writes outbox row." },
    { "key": "orders-db", "label": "Orders DB", "kind": "database", "group": "checkout", "badges": ["Postgres 16"] },
    { "key": "nats", "label": "Order Events", "kind": "queue", "group": "checkout" },
    { "key": "fulfill-worker", "label": "Fulfillment Worker", "kind": "worker", "group": "fulfillment" },
    { "key": "stripe", "label": "Stripe API", "kind": "external" }
  ],
  "edges": [
    { "from": "web", "to": "gw", "via": "HTTPS" },
    { "from": "gw", "to": "checkout-api", "via": "gRPC" },
    { "from": "checkout-api", "to": "stripe", "via": "authorize_payment" },
    { "from": "checkout-api", "to": "orders-db", "via": "TX write + outbox" },
    { "from": "checkout-api", "to": "nats", "via": "order.placed", "async": true },
    { "from": "nats", "to": "fulfill-worker", "via": "consume", "async": true }
  ],
  "flows": [
    {
      "id": "place-order",
      "title": "Place Order Happy Path",
      "trigger": "POST /v1/orders",
      "steps": [
        { "from": "web", "to": "gw", "label": "POST /v1/orders" },
        { "from": "gw", "to": "checkout-api", "label": "CreateOrder" },
        { "from": "checkout-api", "to": "stripe", "kind": "external", "label": "Charge card", "boundary": "network" },
        { "from": "checkout-api", "to": "orders-db", "label": "INSERT order + outbox", "boundary": "transaction" },
        { "from": "checkout-api", "to": "nats", "kind": "enqueue", "label": "Publish order.placed", "boundary": "process" },
        { "from": "nats", "to": "fulfill-worker", "kind": "consume", "label": "Reserve shipment" }
      ]
    }
  ],
  "states": [
    {
      "owner": "orders-db",
      "field": "order.status",
      "initial": "pending",
      "values": ["pending", "authorized", "fulfilled", "cancelled"],
      "transitions": [
        { "from": "pending", "to": "authorized", "event": "payment_ok" },
        { "from": "authorized", "to": "fulfilled", "event": "shipment_dispatched" },
        { "from": ["pending", "authorized"], "to": "cancelled", "event": "cancel_requested" }
      ]
    }
  ]
}
```

#### Deterministic Compilation Rules (`src/core/author.ts`)
- **Explicit key/kind mapping & stable IDs:** `node.key` maps to `ArchNode.identifier` (accepting `identifier` as an alias); `node.kind` maps to `ArchNode.type` (accepting `type` as an alias). Node IDs use `canopyNodeId(identifier, 'node')` or `canopyNodeId(identifier, type)`? **Decision:** use `canopyNodeId(identifier, type)` (default `escapeHtmlEntities: false`, preserving `WOODS_MAP_ID_OPTIONS` strictly for Woods adapters) so canonical `arch.graph.v1` ID conventions stay 100% consistent across indexed and authored graphs, while `canopy.diff.author.v1` resolves targets by `key` at compile time so changing a node's `kind` never orphans authored diffs!
- **Parallel edge disambiguation:** Edges default to `canopyEdgeId([srcId, srcType], via, [dstId, dstType])`. If multiple edges share identical `(from, to, via)`, require/support an optional edge `key` (or deterministically suffix `#2`, `#3` after code-point sorting by `label`/`kind`/`async`).
- **Structural `generation` hash (not prose-fragile):** If `generation` is explicitly set (e.g. `"generation": "v1"`), honor it verbatim. Otherwise compute `gen_<sha256(canonicalTopology).slice(0, 12)>` over **structural nodes/edges only** (excluding `title`, `description`, `tags`, `annotations`), so fixing prose or adding annotations never churns `generation` or triggers false `staleBase` warnings.
- **Ungrouped external nodes:** Nodes with `kind: "external"` or `layer: "external"` and no `group` automatically receive `layer: "external"` and `memberships.domainCluster: "External"` (never `"(unassigned)"` / `tail`).
- **Flow `steps[]` compilation with automatic async wave linking:** Flat `steps[]` compile with `parentId: null`, strictly monotonic `order: 1..N`, default `kind: "call"`, and default `evidence: "declared"`. Whenever a `kind: "consume"` step's `from` matches a prior `kind: "enqueue"` step's `to` (or an explicit `after: "<stepId>"` is set), the compiler automatically populates `links: [<enqueueSpanId>]` so `evaluateFlow()` (`src/core/flow.ts:224-230`) properly separates async worker waves instead of flattening them into `walkSync()`. Full nested `spans[]` remain supported for `par`/`alt`/`opt`/`loop` branching flows.
- **Reference resolution & fuzzy diagnostics:** `edges[].from`/`to`, `flows[].steps[].from`/`to`, `states[].owner`, and `annotations[].target` resolve by `key`, `identifier`, or explicit `id`, returning path-indexed errors with nearest-match hints (`"edges[3].to: unknown node 'natz' — did you mean 'nats'?"`).
- **Pure & DOM-free:** Lives in `src/core/author.ts`, sorted with `compareCodePoints()`, zero `Math.random()`, zero external YAML parser dependencies.

### 3.2 Proposal Diff Authoring Shorthand (`canopy.diff.author.v1`)

Because agents cannot compute SHA-256 node/edge IDs or `baseGeneration` hashes mentally, agents author proposals against `*.canopy.json` files using a companion shorthand (`*.canopy.diff.json`, or any `*.diff.json` with `"$schema": "canopy.diff.author.v1"`):

```json
{
  "$schema": "canopy.diff.author.v1",
  "target": "checkout-flow.canopy.json",
  "title": "Add Inventory Reservation Cache",
  "author": { "type": "agent", "name": "architecture-agent" },
  "operations": [
    { "op": "add_node", "key": "inv-cache", "label": "Inventory Cache", "kind": "cache", "group": "checkout", "rationale": "Cut DB read load on hot SKUs" },
    { "op": "add_edge", "from": "checkout-api", "to": "inv-cache", "via": "GET/SET stock" },
    { "op": "remove_edge", "from": "checkout-api", "to": "orders-db", "via": "TX write + outbox" },
    { "op": "add_note", "target": "inv-cache", "text": "TTL 30s with write-through invalidation on checkout." }
  ]
}
```

- At compile/serve/export time, `compileAuthoringDiff(diffDoc, baseGraph, keyIndex?)` works against **both** `*.canopy.json` shorthand AND **canonical `*.graph.json` files** (including real Woods exports using `WOODS_MAP_ID_OPTIONS`!). It resolves existing node/edge IDs directly from `baseGraph.nodes` / `baseGraph.edges` by `key`, `identifier`, or `{ from, to, via }`, auto-selects the matching ID hashing options (`WOODS_MAP_ID_OPTIONS` when `baseGraph.preset === 'rails-woods'` or Woods-sourced) for newly added nodes/edges, auto-populates `baseGeneration: baseGraph.generation` and deterministic `opId`s, and emits a 100% standard `ArchDiffV1` that `applyDiff()`, `verifyDiff()`, and `<canopy-map>` consume directly.
- `validateGraph()`, `validateDiff()`, and `canopy validate` emit **case-insensitive `domainCluster` collision warnings** (e.g., `"add_node domainCluster 'shipping' differs only in case from existing cluster 'Shipping'"`) so typos never silently spawn duplicate domain containers.
- Canonical `arch.diff.v1` files continue to work unchanged.

### 3.3 First-Class Small-Graph & Conceptual Map Rendering (`src/core/slice.ts` + `canopy-map.ts`)

To prevent Canopy's monolith-oriented Overview from collapsing small conceptual diagrams into opaque domain boxes:

1. **Add `GraphIndex.sliceFull()` (direct-node architecture slice):**
   - Renders all real nodes and real edges directly on one canvas (with group metadata attached so the UI/SVG can display clean group badges/clusters without hiding the nodes behind synthetic domain boxes).
   - **Auto-threshold (`view: "auto"` default):** When a graph has `<= 30` nodes (configurable via `meta.defaultView: 'auto' | 'flat' | 'grouped'`), `CanopyMapElement.setGraph()` opens directly in the **full/flat architecture slice** (with an "Overview (Grouped)" toggle still available if the graph has 2+ groups). Graphs with `> 30` nodes keep Canopy's proven hierarchical Overview → Container → Neighborhood drill-in untouched.
2. **Smart defaults & bug fixes for conceptual maps in `<canopy-map>`:**
   - Default `showExternals = true` automatically when entering a container with `<= 12` units (preserving `false` for dense monolith containers so Woods/Rails maps stay clean).
   - Hide `Packages` / `Namespaces` grouping buttons in the toolbar when no nodes in the active graph declare those memberships.
   - Fix `formatScopeLabel()` (`src/component/canopy-map.ts:2837-2841`) to apply `decodeURIComponent()` so group names like `"Edge & API"` render cleanly instead of `"Edge%20%26%20API"`.
   - Add public `selectNode(nodeId: string)` (highlights + pans into view if visible, or navigates to its container), `setActiveFlow(indexOrId: number | string)`, `setActiveState(indexOrId: number | string)`, a compact **Flow/State selector pill** whenever `flows.length > 1` or `states.length > 1`, and an **"Import Diff JSON"** button inside the `Propose` drawer (strict-CSP file picker accepting `arch.diff.v1`).
   - Keep the **Scenario filter bar** active across **both** `Branching Flow` AND `Sequence` views, and prune skipped-scenario actors out of `layoutFlowLanes()` and `layoutFlowSequence()` (`src/core/flow.ts`) whenever a specific scenario is active so tall Rails lanes stay compact and legible.
   - Surface **`boundary: 'transaction'`** visually as an explicit shaded `TX` bracket/box in `layoutFlowLanes`, `layoutFlowSequence`, `<canopy-map>`, and `render-svg.ts`, and add a **Flow/Sequence step inspector** (on span click/hover + active-wave banner) displaying the full untruncated `span.label`, `boundary`, `kind`, and `span.attributes` (`fileLine`, `reads`, `mutations`, `txState`, etc.).
   - Fix `toMermaidSequence()` (`src/core/exporters.ts:205`) to walk `evaluateFlow(flow)` waves / hierarchical DFS pre-order instead of flat `order` sorting, and emit Mermaid `rect` blocks for `boundary: 'transaction'` and `alt`/`opt` blocks for branching fragments.

### 3.4 Backwards-Compatible Extensions to `arch.graph.v1`, `C4_PRESET`, CSS & Flow Lanes

1. **Optional metadata on `ArchGraphV1`** (`src/core/types.ts`, `src/core/validate.ts`, `schemas/arch.graph.v1.schema.json`):
   - `meta.description?: string`, `meta.tags?: string[]`, `meta.defaultView?: 'auto' | 'flat' | 'grouped'`.
   - `annotations?: ArchAnnotation[]` (`{ id: string; title?: string; body: string; targetId?: string; kind?: 'note' | 'decision' | 'warning' }`), validated in `validateGraph()` (ensuring non-empty `id`/`body` and valid `targetId` if specified).
   - Sync `schemas/arch.graph.v1.schema.json` to document optional `flows`, `states`, `annotations`, `nodes[].badges/metrics/details`, and `edges[].kind/label` while keeping the schema open (no breaking `additionalProperties: false`).
2. **Expanded `C4_PRESET` + unified accent styling** (`src/core/presets.ts`, `src/component/canopy-map.ts`, `src/component/canopy.css`):
   - Keep all 10 existing `c4` kinds unchanged and add: `client`, `gateway`, `api` (`controller`, `--c-link`); `service` (`service`, `--c-select`); `worker`, `cron` (`job`, `--c-hot`); `database`, `storage` (`model`, `--c-fresh`); `cache` (`queue`, `--c-mut`); `topic`, `event` (`queue`, `--c-mod`); `config` (`domain`, `--c-mut`).
   - **Fix live CSS parity:** In `drawCardSvg()` (`canopy-map.ts:1782-1806`), emit `data-accent="link|select|fresh|mod|hot|risk|mut|rule2"` and `data-dashed="true"` directly from `resolveKindStyle()` so every preset/custom kind renders with identical semantic colors in live `<canopy-map>` AND exported SVGs across dark, light, CVD, and `forced-colors` themes.
   - **Fix Flow swimlane inference:** Update `inferLane()` (`src/core/flow.ts:103-125`) so C4/infra kinds distribute properly across swimlanes: `client`/`gateway`/`api`/`person` → Edge/HTTP lane; `database`/`storage`/`datastore`/`cache` → Data/TX lane; `worker`/`cron`/`topic`/`event`/`queue` → Async lane; `external` → External lane; `service`/`component`/`container` → Service lane.
   - Do **not** alter `RAILS_WOODS_PRESET` or `WOODS_MAP_ID_OPTIONS`.

### 3.5 Workspace Directory Convention

Agents drop files into any directory (commonly `docs/architecture/` or `.canopy/`):

```text
docs/architecture/
├── canopy.json                  # Optional workspace manifest ($schema: "canopy.workspace.v1")
├── system-overview.canopy.json  # Agent-authored graph shorthand
├── checkout-flow.canopy.json    # Multi-view map + flow + sequence + state
├── checkout-v2.canopy.diff.json # Agent-authored proposal diff shorthand
└── legacy-ts.graph.json         # Optional automated output from `canopy index ts`
```

- **Zero-config discovery:** Without `canopy.json`, Canopy recursively discovers `*.canopy.json`, `*.graph.json`, `*.canopy.diff.json`, and `*.diff.json` (sorted with `compareCodePoints`, skipping `node_modules`, `.git`, `dist`).
- **`canopy.json` disambiguation:** If an agent accidentally writes a graph (`nodes[]`) directly into `canopy.json`, `canopy validate` detects it and emits a clear actionable hint (`"canopy.json is reserved for workspace manifests; rename to architecture.canopy.json or add $schema: 'canopy.workspace.v1'"`).

---

## 4. Component 2: Unified `canopy` CLI, Node Build Target & Agent Skill (`SKILL.md`)

### 4.1 Build Output & Unified CLI (`bin: { "canopy": "./scripts/canopy-cli.mjs" }`)

Because `package.json` targets `"node": ">=20"` (which cannot run `.ts` files directly) and production containers should not ship `esbuild` or `typescript`:
- Add a dedicated Node bundle target **`dist/canopy-node.esm.js`** (`platform: 'node'`, `format: 'esm'`, `packages: 'external'`) to [scripts/build.mjs](../scripts/build.mjs) in **Phase 1**, keeping `dist/canopy-core.esm.js`, `dist/canopy.esm.js`, and `dist/canopy-index.worker.js` strictly lean and browser-only (no static HTML/SVG renderer bloat in browser bundles!).
- Keep `canopy-index-ts` and `canopy-convert-woods` bins intact; have `scripts/canopy-cli.mjs` **lazy-load/dispatch** `scripts/index-ts.mjs` (which imports `typescript`, a `devDependency`) only when `canopy index ts` is invoked, so all other CLI commands work in minimal production/container installs without `typescript`.
- Clean exit codes (`0` success, `1` validation/usage error) and `--json` diagnostics for agent self-correction:

| Command | Purpose |
|---|---|
| `canopy validate <path> [--json]` | Validates a file or workspace directory (`*.canopy.json`, `*.canopy.diff.json`, `*.graph.json`, `*.diff.json`, `canopy.json`). Reports path-indexed errors plus warnings for unknown `preset` or node `kind`s (preventing silent `getPreset()` fallback). |
| `canopy compile <in> [--out <file\|dir>]` | Compiles `*.canopy.json` / `*.canopy.diff.json` shorthand into canonical `arch.graph.v1` / `arch.diff.v1` JSON. |
| `canopy serve [dir] [--port 4173] [--host 127.0.0.1] [--base-path /]` | Boots the live strict-CSP interactive workspace portal over `[dir]` (or single file). Auto-discovers edits without restarting. |
| `canopy export <in> --format <html\|svg\|mermaid\|markdown\|png> --out <path>` | Emits portable artifacts: `html` (zero-JS `file://`-safe single-file or static site folder), `svg` (pure-Node SVGs per view), `mermaid`, `markdown` (PR bundle), or `png` (opt-in `--browser` Playwright capture). Flags: `--theme dark\|light\|auto`, `--single-file`, `--view all\|architecture\|flow\|sequence\|state`, `--diff <file>`. |
| `canopy verify <base> <diff> <after> [--format text\|json\|markdown]` | Wraps core `verifyDiff()` to report realized / partial / unrealized architectural proposal ops (supporting both shorthand and canonical inputs). |
| `canopy index ts --root <dir> --out <file>` | Lazy-delegates to `scripts/index-ts.mjs`. |
| `canopy index woods --dir <dir> --out <file>` | Lazy-delegates to `scripts/convert-woods.mjs`. |
| `canopy init [dir]` | Scaffolds a starter `canopy.json` + working `architecture.canopy.json` template. |

### 4.2 Agent Skill (`skills/canopy/SKILL.md`, local-installable to `~/.agents/skills/canopy/`)

Concise, low-token skill (~120–180 lines) teaching any coding agent:
1. When to use Canopy (architecture maps, RFC proposals, branching flows, sequences, state machines).
2. Shorthand templates for `canopy.author.v1` and `canopy.diff.author.v1` (with `view: "auto"` guidance: `<= 30` nodes render flat immediately; larger systems auto-group into Overview → Container drill-in).
3. Mandatory validate-first loop (`canopy validate <path> --json`).
4. Delivery choice: `canopy serve <dir>` / `docker run ...` for interactive live review, or `canopy export ... --format html --single-file` for zero-server `file://` handoff.
5. Local-first setup: `npm run build && npm link` (or PATH shim) + symlink `skills/canopy` → `~/.agents/skills/canopy`.

---

## 5. Component 3: Tier 1 — Live Workspace Server & Tiny Container

### 5.1 Shared Server Architecture (`src/node/server.ts`)

Generalizes [scripts/demo-server.mjs](../scripts/demo-server.mjs) into a zero-dependency Node `http` server powering both `canopy serve` and the Docker container:

- **Strict security headers on every response** (exact parity with `WoodsMap::ContentSecurityPolicy` + Trusted Types):
  - `Content-Security-Policy: default-src 'none'; script-src 'self'; require-trusted-types-for 'script'; style-src 'self'; font-src 'self'; img-src 'self' data:; connect-src 'self'; object-src 'none'; base-uri 'none'; form-action 'self'; frame-ancestors 'none'`
  - `X-Content-Type-Options: nosniff`, `Cache-Control: no-store` on API/HTML responses.
- **Read-only, K3s-ConfigMap-safe file scanning:**
  - Filter dotfiles strictly on **visible directory entry names** (e.g. skip `.git`), while permitting symlinks whose visible name is non-dot and whose `realpath` stays inside `realpath(DATA_DIR)`. This cleanly supports Kubernetes ConfigMap (`..data/..2026_.../file.json`) and `git-sync` atomic symlink mounts without allowing path traversal!
  - Enforce a per-file size cap (default `25 MB`) and never write to disk (`--read-only` / `readOnlyRootFilesystem: true` safe).
- **`CANOPY_BASE_PATH` correctness (no broken relative workers):**
  - Normalize `CANOPY_BASE_PATH` (e.g. `/canopy`).
  - **308-redirect** `GET /canopy` (no trailing slash) → `/canopy/` so `location.href` and `createSameOriginWorker()` (`src/component/trusted-worker.ts:20, 34`) always resolve within the base path.
  - At server startup, render `portal/index.html` with the normalized `${basePath}` prefix baked into `<link>`, `<script>`, and `<canopy-map stylesheet-src/index-worker-src/layout-worker-src>` attributes (zero inline scripts/styles, zero `<base>` tag needed under `base-uri 'none'`).
- **Reliable live change detection (Docker & K3s safe):**
  - Primary change detector: lightweight **stat-inode fingerprint polling** (`relPath, size, mtimeMs, ino` via `stat`, not `lstat`) every 1.5s when SSE clients are connected (optional `fs.watch` as an opportunistic nudge only). Catches Docker bind-mount edits, same-length rapid rewrites, and K3s ConfigMap symlink swaps reliably.
  - SSE stream (`GET ${basePath}/api/events`) emits `: keepalive\n\n` heartbeats every 25s (prevents Caddy/Traefik/Nginx 60s idle timeouts) and enforces a max concurrent SSE client cap (default `64`).
- **Endpoints (all under `${basePath}`):**
  - `GET /healthz` → `200 {"ok":true,"maps":N,"errors":M}`.
  - `GET /` → Strict-CSP Workspace Portal HTML.
  - `GET /assets/*` → Allowlisted static assets (`canopy.esm.js`, `canopy.css`, `canopy-index.worker.js`, `canopy-layout.worker.js`, `portal.js`, `portal.css`).
  - `GET /api/catalog` → Discovered maps, paired diffs, tags, descriptions, and per-file validation diagnostics (malformed agent files display an inline diagnostic card instead of crashing the portal).
  - `GET /api/graph/<slug>` → Compiled canonical `arch.graph.v1` JSON (cached by `{ size, mtimeMs, ino }`).
  - `GET /api/diff/<slug>` → Compiled canonical `arch.diff.v1` JSON.
  - `GET /api/events` → Live workspace change SSE stream (`connect-src 'self'`).

### 5.2 Workspace Portal UI (`src/portal/` → built into `dist/portal/`)

- **Zero CSP compromises:** External `portal.js` (built with `./canopy.esm.js` marked external in esbuild so `<canopy-map>` isn't duplicated) + external `portal.css`, zero inline `<script>` / `<style>`, zero `innerHTML`, zero `blob:`.
- **Capabilities:**
  - Collapsible workspace sidebar (sections/tags, node/edge/flow/state badges, paired proposal diffs, inline validation errors).
  - Hash deep links (`#doc=<slug>&view=<architecture|flow|sequence|state>&flow=<id>&scenario=<id>&state=<id>&diff=<diffSlug>&theme=<dark|light>`) so every map, proposal diff, flow, and scenario survives reloads and can be shared as a direct review URL.
  - Narrative & Annotations drawer (clicking an annotation calls `map.selectNode(targetId)`).
  - Auto-detecting file picker / drag-drop in both the Workspace Portal and `demo/demo.js` (dispatches `arch.graph.v1` / `canopy.author.v1` to `setGraph()` and `arch.diff.v1` / `canopy.diff.author.v1` to `setDiff()` instead of rejecting diffs).
  - Full `<canopy-map>` interactivity + client-side Proposal Editor (with Import Diff JSON + export/copy).

### 5.3 Tiny Multi-Stage Container (`Dockerfile`)

- **Base image:** Multi-stage `node:22-alpine`.
  - **Default `server` stage (~50–55 MB compressed):** Copies only `dist/` (`canopy*.js/css`, `portal/`, `canopy-node.esm.js`) and `scripts/canopy-cli.mjs` — **zero `node_modules` needed** to serve interactive `<canopy-map>`!
  - **Optional `cli` target (~60–65 MB compressed):** Adds `node_modules/elkjs` so `docker run ... canopy export --format html` also works inside the container.
- **Security hardening:** Non-root `node` user, read-only rootfs compatible, port `4173`, `HEALTHCHECK` on `/healthz`.
- **One-liner local boot:**
  ```bash
  docker build -t canopy:local .
  docker run --rm --read-only -p 4173:4173 -v "$PWD/docs/architecture:/data:ro" canopy:local
  ```
- **Homelab / K3s ready:** `PORT=4173`, `HOST=0.0.0.0`, `CANOPY_DATA_DIR=/data`, `CANOPY_BASE_PATH=/`, `CANOPY_POLL_MS=1500`.

---

## 6. Component 4: Tier 2 — Pure-Node Headless SVG Renderer & Zero-JS Static HTML Docs

### 6.1 Shared Pure Geometry & Primitives (No Browser Bundle Bloat)

To guarantee visual parity between live `<canopy-map>` and pure-Node static exports **without** shipping static HTML/SVG string builders into `canopy.esm.js` or `canopy-index.worker.js`:

1. **Keep shared primitives in `src/core/`** (imported by both `<canopy-map>` and the Node renderer):
   - **`src/core/layout-engine.ts`** (extracted from [src/component/layout-client.ts](../src/component/layout-client.ts)): `ELK_OPTIONS`, `PositionedNode`, `PositionedEdge`, `LayoutResult`, `deterministicGridFallback()`, `tryBalancedStarLayout()`, ELK input/output transforms, and deterministic `estimateCardSize(label, sub, hasBadge)`.
   - **`src/core/svg-palette.ts`** (extracted from [src/component/svg-export.ts](../src/component/svg-export.ts)): `DARK_PALETTE`, `PRINT_LIGHT_PALETTE`, `CVD_PALETTE`, `resolveToken()`, `stripIllegalXmlChars()`.
   - **`src/core/svg-primitives.ts`** (extracted from [src/component/canopy-map.ts](../src/component/canopy-map.ts)): `GLYPHS` paths, `roundedOrthoPath()`, `truncateText()`, `formatCardSubtitle()`, `formatCardBadge()`, and bus-label collision offset helper — eliminating silent visual drift between browser DOM cards and headless SVG strings.
2. **Isolate headless exporters in `src/render/`** (bundled ONLY into `dist/canopy-node.esm.js`, **never** re-exported from `src/core/index.ts`):
   - `src/render/render-svg.ts` (pure string SVG serializer — DOM-free, zero Node-FS imports)
   - `src/render/render-html.ts` (pure zero-JS HTML document/site generator)
   - `src/node/layout-node.ts` (Node `elkjs` adapter)

### 6.2 Pure-Node Headless SVG Renderer (`src/render/render-svg.ts` + `src/node/layout-node.ts`)

- **Node ELK runner (`src/node/layout-node.ts`):** Imports `elkjs/lib/elk.bundled.js` with CJS/ESM interop guard (`const ELK = (ELKMod as any).default ?? ELKMod`, kept external in esbuild so GWT code is never re-mangled), runs the exact `ELK_OPTIONS` (`elk.randomSeed: '1'`), `compareCodePoints` sorting, `tryBalancedStarLayout()`, and `deterministicGridFallback()`.
- **Pure SVG serializer (`src/render/render-svg.ts`):**
  - Renders complete, valid XML `<svg xmlns="http://www.w3.org/2000/svg" ...>` strings for:
    1. **Architecture / Diff views** (Flat slice, Overview with clickable `<a href="#container-<slug>">` cards, per-Container slices) using `buildConfluentHubBuses()` + `placeEdgeLabelsDeterministically()`.
    2. **Branching Flow views** (`layoutFlowLanes()`) — **renders the full non-skipped wave union** (`activeWaveIndex = waves.length - 1`) with all fork badges and transaction `TX` boundary brackets visible (never dimmed at wave 0!), plus per-scenario tabs with skipped-scenario actors pruned for readability and a collapsible `<details>` step-attributes table showing full untruncated `span.label` & `span.attributes`.
    3. **Sequence diagrams** (`layoutFlowSequence()`) — including lifelines, activation bars, sync/async arrows, transaction `TX` boxes, and per-scenario filtered tabs (matching interactive `Sequence` view).
    4. **State machine diagrams** (`layoutStateMachine()`) — initial dot, states, transition guards/events/side-effects.
  - **Per-SVG namespaced `<defs>` IDs:** Every rendered SVG takes a unique `idPrefix` (e.g. `s0-`, `s1-`, …) for `#<prefix>grid`, `#<prefix>arrow`, `#<prefix>arrow-add`, `#<prefix>arrow-del`, `#<prefix>arrow-info` so multiple SVGs embedded in one HTML document **never collide** or lose arrowheads when sibling views are hidden!
  - Uses explicit presentation attributes + semantic CSS classes (zero `style=""`, zero `.edge-path-hit`, zero suppressed labels, XML-escaped text with `stripIllegalXmlChars()`).
  - **Performance:** ~20–80 ms per diagram in pure Node, **zero Chromium dependency**. Optional `--browser` flag invokes `playwright-core` only when PNG export or browser screenshot capture is requested.

### 6.3 Zero-JS Static HTML Doc Generator (`src/render/render-html.ts`)

Generates `file://`-safe static documentation with **zero `<script>` tags** and **zero external network requests**:

- **Pure-CSS `:target` view routing (fixes broken radio-tab drill-in!):**
  - Every view is a `<section class="view-panel" id="overview">`, `<section id="container-<slug>">`, `<section id="flow-<id>">`, `<section id="seq-<id>">`, `<section id="state-<id>">`, `<section id="diff">`.
  - Pure CSS shows `:target` (and falls back to `#overview` when no panel is targeted via `:not(:has(.view-panel:target)) #overview { display: block; }`).
  - Result: Top navigation links (`<a href="#flow-place-order">`) **AND** clickable Overview SVG domain cards (`<a href="#container-checkout">`) both work natively with zero JS — plus free browser Back/Forward history and shareable `#container-checkout` deep links!
  - Empty views (e.g., graphs with no `flows`, `states`, or `diff`) omit their nav tabs automatically; multi-flow / multi-state graphs render every flow and state as its own tab.
- **Wide-diagram readability without JS:**
  - Each SVG sits inside an `overflow: auto` `.svg-stage` container paired with a pure-CSS checkbox toggle (**Fit to width** vs **1:1 scrollable zoom**), so 5-lane flows and large containers stay legible on laptops and narrow screens.
- **Two output layouts (with explicit CSP guarantees):**
  1. **Multi-page static workspace folder (`canopy export docs/architecture --format html --out site/`):**
     - `site/index.html`, `site/maps/<slug>.html`, `site/assets/doc.css` (external stylesheet, zero inline scripts/styles).
     - Works over `file://` **AND** passes strict **`Content-Security-Policy: default-src 'none'; style-src 'self'; img-src 'self' data:`** on any static host (GitHub Pages, S3, Nginx).
  2. **Single-file portable HTML (`canopy export map.canopy.json --format html --single-file --out map.html`):**
     - One self-contained `.html` with an embedded `<style>` block (zero `<script>` tags; passes `file://` and `script-src 'none'`; CLI can print the `<style>` SHA-256 hash if hosted under strict `style-src`).
  - Both layouts include `<details>` blocks for node details, annotations/ADR notes, diff scorecards, Mermaid copy blocks, automatic `prefers-color-scheme` dark/light themes, and clean `@media print` styling.

---

## 7. Invariants, Security & Change-Impact Checklist

Every phase must preserve all 5 factory invariants in [map/_meta/invariants.md](../map/_meta/invariants.md) and external contracts in [map/effects/CONTEXT.md](../map/effects/CONTEXT.md):

| Invariant | How This Strategy Preserves It | Verification Gate |
|---|---|---|
| **1. Strict CSP & Trusted Types** | `src/portal/` uses zero `innerHTML`, zero inline scripts/styles, zero `blob:`, and loads workers exclusively via `createSameOriginWorker()`. Extend `scripts/lint-csp.mjs` to scan **`.html` files** (`src/portal/`, `demo/`) in addition to `.ts/.js/.mjs`. Folder-mode static HTML passes `default-src 'none'; style-src 'self'; img-src 'self' data:`. | `npm run lint` + `npm run test:browser` (0 CSP violations, 0 console errors) |
| **2. Pure, DOM-Free Core** | `author.ts`, `layout-engine.ts`, `svg-palette.ts`, `svg-primitives.ts` (`src/core/`) and `render-svg.ts`, `render-html.ts` (`src/render/`) have zero DOM/Node-FS imports, zero `localeCompare`, zero `Math.random()`, and use `for...of`. Node FS/HTTP/ELK live strictly in `src/node/` and `scripts/`. Browser bundles never pull in `src/render/` or `src/node/`. | `npm run typecheck && npm run lint && npm test` |
| **3. Deterministic Layout & Labels** | Headless Node renderer shares `ELK_OPTIONS` (`elk.randomSeed: '1'`), `compareCodePoints`, `buildConfluentHubBuses()`, and `placeEdgeLabelsDeterministically()`. Shuffled authoring inputs produce byte-identical compiled JSON and byte-identical SVGs. | Determinism + 0-overlap unit tests in `test/` |
| **4. Woods / WoodsMap Parity** | Zero changes to `WOODS_MAP_ID_OPTIONS`, `RAILS_WOODS_PRESET`, or `src/core/adapters/woods-map.ts`. New `ArchGraphV1` fields are strictly optional; `view: "auto"` only expands graphs `<= 30` nodes (leaving large Woods monoliths untouched). | Existing Ruby 4.0 ActiveSupport golden tests in `test/core.test.ts` stay green |
| **5. Accessibility & Theme Parity** | `data-accent` + `data-dashed` unify live `<canopy-map>` CSS with `resolveKindStyle()` across dark, light, CVD, and `forced-colors`. Portal preserves keyboard focus and theme toggles. | `npm run test:browser` across dark/light/CVD |

---

## 8. Phased Implementation Plan (Local-First v1)

### Phase 1 — Authoring Compiler, Small-Graph Fix, Preset/Flow Parity & Unified CLI
**Goal:** Agents can author concise graphs (`*.canopy.json`) AND proposal diffs (`*.canopy.diff.json`), validate them with clear diagnostics, compile to canonical v1 JSON, render small conceptual maps cleanly without collapsing into opaque boxes, verify diffs, and export Mermaid/Markdown.

- **Changes:**
  - Add `src/core/author.ts`: `compileAuthoringDoc()` (structural `generation` hash, `External` default group for ungrouped externals, auto-async `links[]` in `steps[]`, fuzzy node-ref hints) and `compileAuthoringDiff()` (key- and `{ from, to, via }`-based proposal diff compiler working against **both** `*.canopy.json` AND canonical/Woods `*.graph.json` files with automatic `WOODS_MAP_ID_OPTIONS` parity).
  - Add `GraphIndex.sliceFull()` in `src/core/slice.ts` + auto-expand threshold (`<= 30` nodes or `meta.defaultView: 'flat'`) in `src/component/canopy-map.ts`; default `showExternals = true` for containers `<= 12` units; hide empty grouping tabs; fix `decodeURIComponent()` in `formatScopeLabel()`.
  - Extend `src/core/types.ts`, `src/core/validate.ts`, and `schemas/arch.graph.v1.schema.json` with optional `meta.description`, `meta.tags`, `meta.defaultView`, `annotations[]`, plus case-insensitive `domainCluster` collision warnings; add `schemas/canopy.author.v1.schema.json` and `schemas/canopy.diff.author.v1.schema.json`.
  - Fix `toMermaidSequence()` (`src/core/exporters.ts:205`): add a dedicated `escapeMermaidSequenceText()` (escaping `;` → `#59;`, `#` → `#35;`, `<`/`>`/`&` without injecting bare `;` statement terminators), walk `evaluateFlow(flow)` hierarchical DFS pre-order, and emit `rect` (transaction) + `alt`/`opt` blocks.
  - Fix `buildStandaloneSvg()` (`src/component/svg-export.ts:154-292`) to style `.lifeline`, `.lane-title`, `.t-lane-sub`, `.state-init`, `.diff-bg`, and `.flow-skipped` (plus view-aware export filename `canopy-${view}.svg`/`.png`).
  - Expand `C4_PRESET` in `src/core/presets.ts`; wire `data-accent`/`data-dashed` in `drawCardSvg()` + `src/component/canopy.css`; update `inferLane()` in `src/core/flow.ts` for C4/infra kinds; add skipped-scenario actor pruning and transaction boundary geometry to `layoutFlowLanes()` / `layoutFlowSequence()`.
  - Add `src/node/workspace.ts` (`scanWorkspace(dir)`, ConfigMap symlink-safe scanning, `canopy.json` manifest loader & disambiguation, diff↔graph pairing) and add `dist/canopy-node.esm.js` build target to `scripts/build.mjs`.
  - Add unified CLI `scripts/canopy-cli.mjs` (`validate`, `compile`, `verify`, `export --format mermaid|markdown`, lazy `index ts|woods`, `init`) and register `"canopy"` in `package.json` `bin` + `files`.
  - Add comprehensive Vitest tests covering graph & diff shorthand compilation (standalone + Woods canonical base), structural generation stability, cluster case-collision warnings, shuffled-input determinism, `sliceFull()`, `inferLane()` C4 mapping, scenario actor pruning, `toMermaidSequence()` hierarchy/rect/alt output, and backwards compatibility.
- **Exit gate:** `npm run lint && npm run typecheck && npm run build && npm test && npm run test:browser` all green; Checkout example renders all 7 nodes cleanly on load and compiles paired proposal diffs cleanly.

### Phase 2 — Live Workspace Server, Portal UI & Tiny Container
**Goal:** One-command interactive browsing of a multi-map folder locally (`canopy serve`) or via Docker (`docker run --read-only ...`), auto-refreshing as agents write files and ready for K3s/homelab hosting.

- **Changes:**
  - Upgrade `src/component/canopy-map.ts` + `demo/demo.js`: add public `selectNode(id)`, `setActiveFlow(indexOrId)`, `setActiveState(indexOrId)`, multi-flow/multi-state toolbar picker, Scenario filter bar in `Sequence` view, transaction `TX` boundary brackets + step inspector (`span.label` + `span.attributes`) in Flow/Sequence, "Import Diff JSON" in `Propose` drawer, and auto-detecting graph-vs-diff drag-drop/upload in `demo/demo.js`.
  - Build strict-CSP Workspace Portal UI (`src/portal/index.html`, `src/portal/portal.ts`, `src/portal/portal.css`) wired into `scripts/build.mjs` (`dist/portal/`, with `./canopy.esm.js` external), featuring catalog sidebar, tags/descriptions, reloadable hash deep links (`doc`/`view`/`flow`/`scenario`/`state`/`diff`/`theme`), annotations drawer (`selectNode`), diff switcher, auto-detecting file drop, and live-reload notification.
  - Build zero-dependency workspace HTTP server (`src/node/server.ts`, wired into `canopy serve`) with strict CSP + Trusted Types, `/healthz`, `CANOPY_BASE_PATH` with 308 trailing-slash redirect + server-prefixed HTML, ConfigMap symlink-safe read-only `/data` serving, on-the-fly shorthand compilation, and stat-inode polling SSE (`/api/events` with 25s heartbeats + client cap).
  - Add multi-stage `Dockerfile` + `.dockerignore` (Node 22 Alpine, non-root `node`, `--read-only` safe, `server` target ~50–55 MB compressed + `cli` target with `elkjs`).
  - Extend `scripts/lint-csp.mjs` to scan `.html` files (`src/portal/`, `demo/`) for inline `<script>`/`<style>`/`style=`/`on*=`, and add Playwright strict-CSP E2E tests in `test/e2e-csp.mjs` covering the portal (catalog switch, diff toggle, annotation `selectNode`, multi-flow switch, base-path serving, 0 CSP violations, `engine === 'elk-worker'`).
- **Exit gate:** Full 6-step verification gate green + verified `docker build` & `docker run --read-only --rm -p 4173:4173 -v ...:/data:ro` serves a multi-map workspace with `/healthz` `200` and live updates on file edit.

### Phase 3 — Pure-Node Headless SVG Renderer & Zero-JS Static HTML Docs
**Goal:** Agents can export crisp, `file://`-safe, zero-JS static HTML docs and standalone SVGs anywhere with zero Chromium required.

- **Changes:**
  - Extract pure `src/core/layout-engine.ts`, `src/core/svg-palette.ts`, and `src/core/svg-primitives.ts` shared by `<canopy-map>` and the headless renderer.
  - Add `src/node/layout-node.ts` (headless Node `elkjs` with CJS/ESM interop + external esbuild config) and `src/render/render-svg.ts` (standalone SVG serializer for Architecture/Flat/Overview/Container/Diff, full-wave Branching Flow, Sequence, and State views with per-SVG namespaced `<defs>` IDs, shared buses, and zero-overlap labels).
  - Add `src/render/render-html.ts` (zero-JS single-file HTML and multi-page static workspace HTML generator using `:target` CSS view routing, working Overview→Container SVG anchor links, `.svg-stage` overflow scrolling + CSS Fit/1:1 toggle, annotations, diff scorecards, and light/dark/print CSS).
  - Wire `canopy export --format svg|html|png` (optional `--browser` Playwright path for PNG) into `scripts/canopy-cli.mjs`.
  - Add Vitest SVG XML-validity, determinism, `<defs>` uniqueness, and 0-overlap tests + headless browser E2E verifying exported `.html` opens cleanly over `file://` (clicking Overview SVG card jumps to Container SVG, arrowheads visible in every tab!) AND folder mode passes strict `default-src 'none'; style-src 'self'; img-src 'self' data:` with 0 console errors.
- **Exit gate:** Full verification gate green; `canopy export` generates crisp `file://`-openable single-file HTML and static workspace folders in `< 500 ms` with zero Chromium dependency.

### Phase 4 — Agent Skill, Local Setup & System Map Sync
**Goal:** Any coding agent on the workstation can produce Canopy diagrams effortlessly on demand, and Canopy's own `map/` edit graph stays accurate.

- **Changes:**
  - Author `skills/canopy/SKILL.md` (concise authoring rules, graph + diff shorthand templates, validate-first loop, `serve` / `export` / Docker recipes) + local install instructions for `~/.agents/skills/canopy/`.
  - Add an end-to-end example workspace under `examples/standalone-workspace/` demonstrating shorthand architecture, branching flow, sequence, state machine, and proposal diff — verified in CI.
  - Update `CONTEXT.md`, `map/` cards (`objects/`, `processes/`, `effects/CONTEXT.md`), and run `npm run lint:links` (`python3 -I map/_tools/links.py .`).
- **Exit gate:** All 6 verification checks + `lint:links` green; dogfooded by generating a real multi-view architecture doc from scratch using the skill and verifying both `file://` HTML and Docker container output.

### Deferred (Post-v1, After Local Battle-Testing)
- **Automated publishing:** npm package publish (`@lost-in-the/canopy`) + multi-arch GHCR container workflow (`ghcr.io/lost-in-the/canopy`).
- **Optional MCP wrapper (`canopy-mcp`):** Thin tool wrapper over the exact same `src/core/` + `src/node/` APIs for MCP-only clients.
- **Live human-to-agent write-back:** Opt-in `--writable` mode on `canopy serve` persisting `arch.diff.v1` proposals and notes from `<canopy-map>` straight back into the workspace folder.
- **Pinned layout persistence (`arch.layout.v1`):** Exposing `setLayout()`/`getLayout()` on `<canopy-map>` and honoring saved `*.layout.json` files in both live and static exports.
