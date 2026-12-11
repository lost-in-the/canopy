---
name: canopy
description: Author, validate, preview, and export standalone architectural maps, branching flows, sequence diagrams, state machines, and proposal diffs with Canopy (no woods-map required). Use when asked to map a system architecture, document a flow/sequence/state machine, propose an architectural refactor diff, or deliver interactive container previews or zero-JS local HTML architecture docs.
---

# Canopy — On-Demand Architecture Maps & Diagrams

Canopy renders one JSON model into **Architecture / C4 maps**, **Branching Flows (swimlanes)**, **Sequence Diagrams**, **State Machines**, and **As-Is / Diff / To-Be Proposals** — without needing `woods-map`.

## 1. Authoring Format (`*.canopy.json` & `*.canopy.diff.json`)

Drop files in a workspace folder (e.g. `docs/architecture/` or `.canopy/`). Prefer `canopy.author.v1` shorthand for graphs and `canopy.diff.author.v1` for proposals — Canopy compiles them deterministically to canonical `arch.graph.v1` / `arch.diff.v1` with SHA-256 IDs and structural generation hashes.

### Graph Shorthand (`*.canopy.json`)
```json
{
  "$schema": "canopy.author.v1",
  "title": "Checkout & Fulfillment",
  "description": "Async order placement with outbox relay.",
  "preset": "c4",
  "view": "auto",
  "tags": ["payments", "rfc"],
  "groups": { "edge": "Edge & API", "core": "Checkout Core" },
  "annotations": [
    { "title": "Why Outbox?", "target": "checkout-api", "kind": "decision", "body": "Avoids dual-write drift between Postgres and queue." }
  ],
  "nodes": [
    { "key": "web", "label": "Storefront UI", "kind": "client", "group": "edge" },
    { "key": "checkout-api", "label": "Checkout API", "kind": "service", "group": "core" },
    { "key": "orders-db", "label": "Orders DB", "kind": "database", "group": "core", "badges": ["Postgres 16"] },
    { "key": "queue", "label": "Order Events", "kind": "queue", "group": "core" },
    { "key": "worker", "label": "Fulfillment Worker", "kind": "worker", "group": "core" },
    { "key": "stripe", "label": "Stripe API", "kind": "external" }
  ],
  "edges": [
    { "from": "web", "to": "checkout-api", "via": "HTTPS" },
    { "from": "checkout-api", "to": "orders-db", "via": "TX SQL" },
    { "from": "checkout-api", "to": "stripe", "via": "charge" },
    { "from": "checkout-api", "to": "queue", "via": "order.placed", "async": true },
    { "from": "queue", "to": "worker", "via": "consume", "async": true }
  ],
  "flows": [
    {
      "id": "place-order",
      "title": "Place Order",
      "trigger": "POST /v1/orders",
      "steps": [
        { "from": "web", "to": "checkout-api", "label": "POST /v1/orders" },
        { "from": "checkout-api", "to": "orders-db", "label": "INSERT order + outbox", "boundary": "transaction", "attributes": { "txState": "open" } },
        { "from": "checkout-api", "to": "queue", "kind": "enqueue", "label": "Publish order.placed" },
        { "from": "queue", "to": "worker", "kind": "consume", "label": "Reserve shipment" }
      ]
    }
  ],
  "states": [
    {
      "owner": "orders-db",
      "field": "order.status",
      "initial": "pending",
      "values": ["pending", "authorized", "fulfilled"],
      "transitions": [
        { "from": "pending", "to": "authorized", "event": "charge_ok" },
        { "from": "authorized", "to": "fulfilled", "event": "dispatch" }
      ]
    }
  ]
}
```

**Built-in `c4` node kinds:** `person`, `client`, `gateway`, `api`, `domain`, `system`, `config`, `container`, `component`, `service`, `worker`, `cron`, `datastore`, `database`, `storage`, `cache`, `queue`, `topic`, `event`, `external`.
- Small maps (`<= 30` nodes) open **flat** automatically (`view: "auto"`), showing all real nodes and edges immediately; larger maps open in Grouped Overview → Container drill-in.
- Use `canopy init [dir]` to scaffold an optional `canopy.json` (`$schema: "canopy.workspace.v1"`) workspace manifest + starter map.
- Put file locations, lock/TX details, and mutations in `attributes` (`{ "fileLine": "...", "txState": "open" }`) — Canopy surfaces them in step inspectors and static HTML step tables instead of truncating them inside labels.

### Branching Flows & Scenarios (`flows[].scenarios[]` + `flows[].spans[]`)
Use `steps[]` for linear happy-path flows, or `spans[]` + `scenarios[]` for branching/conditional flows:
- Every span MUST be a real hop with non-empty `from`, `to`, `order`, `parentId` (`null` for root spans), and `kind` (`"call" | "enqueue" | "consume" | "external"`). Never create synthetic container spans without `from`/`to`.
- Every sibling sharing the same `parentId` needs a unique `order` (unless differentiated by string `branch`).
- `fragment` is `"seq" | "par" | "alt" | "opt" | "loop"`; `branch` (optional) is a **string** name (e.g. `"transcode"`), never an object.
- **Scenario filtering:** Each scenario defines `conditions: { "<key>": true | false }`. A span with `condition: "<key>"` is skipped when that key is `false` (no `!` negation syntax — use explicit positive boolean keys, or `scenarioIds: ["id1"]`).
- **Async worker ordering:** Set `links: ["<enqueue-span-id>"]` on the `consume` span, and nest worker follow-up steps under `parentId: "<consume-span-id>"` so they execute in the async wave right after `consume`.

```json
"flows": [
  {
    "id": "ingest-media",
    "title": "Media Ingestion & Transcode",
    "trigger": "POST /ingest",
    "scenarios": [
      { "id": "standard", "label": "Standard Video", "conditions": { "needs_transcode": true, "direct_play": false } },
      { "id": "direct", "label": "Direct Play", "conditions": { "needs_transcode": false, "direct_play": true } }
    ],
    "spans": [
      { "id": "s1", "parentId": null, "order": 1, "from": "watcher", "to": "api", "kind": "call", "label": "POST /ingest", "evidence": "declared" },
      { "id": "s2", "parentId": "s1", "order": 1, "from": "api", "to": "db", "kind": "call", "boundary": "transaction", "label": "INSERT media_item", "attributes": { "txState": "open" }, "evidence": "declared" },
      { "id": "s3a", "parentId": "s1", "order": 2, "fragment": "alt", "branch": "transcode", "condition": "needs_transcode", "from": "api", "to": "nats", "kind": "enqueue", "label": "Publish transcode job", "evidence": "declared" },
      { "id": "s3b", "parentId": "s1", "order": 3, "fragment": "alt", "branch": "direct", "condition": "direct_play", "from": "api", "to": "db", "kind": "call", "label": "Mark ready (direct)", "evidence": "declared" },
      { "id": "s4", "parentId": null, "links": ["s3a"], "order": 2, "from": "nats", "to": "worker", "kind": "consume", "label": "Pull transcode job", "evidence": "declared" },
      { "id": "s4a", "parentId": "s4", "order": 1, "from": "worker", "to": "storage", "kind": "call", "label": "PUT HLS segments", "evidence": "declared" }
    ]
  }
]
```

### Proposal Diff Shorthand (`*.canopy.diff.json`)
Works against **both** `*.canopy.json` shorthand AND canonical/Woods `*.graph.json` files (auto-matching SHA-256 IDs and `WOODS_MAP_ID_OPTIONS` when targeting a `rails-woods` graph). On `add_node` / `move_node`, `group` accepts either a group key from the base map's `groups` (`"core"`) or its compiled display name (`"Checkout Core"`):
```json
{
  "$schema": "canopy.diff.author.v1",
  "target": "checkout-fulfillment.canopy.json",
  "title": "Add Inventory Cache",
  "author": { "type": "agent", "name": "architecture-agent" },
  "operations": [
    { "op": "add_node", "key": "redis", "label": "Inventory Cache", "kind": "cache", "group": "Checkout Core", "rationale": "Cut DB read load" },
    { "op": "add_edge", "from": "checkout-api", "to": "redis", "via": "GET/SET" },
    { "op": "remove_edge", "from": "checkout-api", "to": "orders-db", "via": "TX SQL" },
    { "op": "add_note", "target": "redis", "text": "30s TTL with write-through invalidation." }
  ]
}
```

### Claim-Level Receipts & Agent-Authored PR Overlays
Keep structural graph changes separate from runtime/extraction claims: attach optional `receipt: { snapshot?, extraction?, focusBound?, runtime?, assertionDelta?, provenance? }` to any diff op or flow span (check statuses: `"verified" | "failed" | "bounded_none" | "stale" | "not_checked"`). Missing runtime checks render explicitly as `Not checked` in both interactive views and zero-JS static HTML. When authoring custody threads, intent narratives, or `assertionDelta` (`"kept" | "weakened" | "not_demonstrated"`), always set `provenance: "agent-interpretation"` and anchor to deterministic Woods evidence IDs.

## 2. Mandatory Validate-First Loop

Always validate before serving or exporting:
```bash
canopy validate docs/architecture --json
```
Fix all reported `errors` (and check `warnings` for unknown node kinds or case-mismatched `domainCluster` names).

## 3. Delivery Commands

| Goal | Command |
|---|---|
| **Boot local interactive portal** (live auto-reload as you edit files) | `canopy serve docs/architecture --port 4173` |
| **Boot instant Docker container** (read-only rootfs, zero restarts) | `docker run --rm --read-only -p 4173:4173 -v "$PWD/docs/architecture:/data:ro" canopy:local` |
| **Export single-file `file://`-safe HTML** (zero JS, zero server) | `canopy export docs/architecture/map.canopy.json --format html --single-file [--diff proposal.canopy.diff.json] [--theme dark\|light] --out map.html` |
| **Export multi-page static workspace HTML** (`file://` + strict CSP safe) | `canopy export docs/architecture --format html --out site/` |
| **Scaffold a starter workspace (`canopy.json` + starter map)** | `canopy init docs/architecture` |
| **Export standalone SVG / PNG** | `canopy export map.canopy.json --format svg --view sequence --out seq.svg` (or `--format png --out seq.png`) |
| **Export Mermaid / PR Markdown** | `canopy export map.canopy.json --format mermaid --view sequence` / `--format markdown --diff proposal.canopy.diff.json` |
| **Verify proposal against new snapshot** | `canopy verify base.json proposal.canopy.diff.json after.json` |
| **Auto-index a TypeScript repo** | `canopy index ts --root src --out docs/architecture/repo.graph.json` |
| **Run stdio MCP server** (`canopy_guide`, `canopy_validate`, `canopy_compile`, `canopy_export`) | `canopy mcp` |

## 4. Local-First Setup (from a Canopy checkout)

```bash
cd /path/to/canopy
npm ci && npm run build
npm link                                           # installs `canopy` CLI globally
ln -s "$PWD/skills/canopy" ~/.agents/skills/canopy # exposes this skill to all local agents
docker build --target server -t canopy:local .     # builds minimal read-only container
```
