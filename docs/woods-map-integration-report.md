# Canopy × Woods / WoodsMap Integration & Shippability Report

**Verdict:** **Canopy's standalone Web Component + Core (`@lost-in-the/canopy`) is shippable for v1.2.** It ingests a real 12,247-unit Woods 2.2.0 index in **201 ms** end-to-end (`22.6 ms` ELK layout), matches Rails ActiveSupport `WoodsMap::GraphElements` SHA-256 IDs byte-for-byte, and runs with **0 CSP violations** and **0 Trusted Types violations** under `WoodsMap::ContentSecurityPolicy`.

For a **full server-backed drop-in inside `woods-map`** (replacing Cytoscape across every tab), **3 targeted upstream additions in `woods-map`** are still needed (detailed below).

---

## 1. Real-World Mismatches Caught & Fixed in Canopy

Testing against real `lost-in-the/woods` (2.2.0, Ruby 4.0.10) and `lost-in-the/woods-map` (`8df0a74`) surfaced 4 concrete mismatches that are now fixed and covered by automated tests:

1. **Integer `provenance.generation`:** `WoodsMap::Repository#generation_facts` emits `generation` as an integer (`11`, `0`), not a string. `fromWoodsMapNeighbourhood` previously threw on non-strings; it now normalizes integer or string generations cleanly.
2. **Array `truncation.boundaries`:** `WoodsMap::NeighbourhoodResponse#boundaries` emits `[{ node_id, hidden_edges, hidden_nodes }]` (an Array), not a Record map. `fromWoodsMapNeighbourhood` now indexes both Array and Record formats so boundary badges are preserved.
3. **Rails ActiveSupport JSON escaping for SHA-256 IDs:** `WoodsMap::GraphElements.node_id` / `.edge_id` call `.to_json` inside Rails, which escapes `<`, `>`, `&`, `U+2028`, and `U+2029` as `\uXXXX`. Verified live against Ruby 4.0.10 + ActiveSupport and locked as golden fixtures in `test/core.test.ts`; `WOODS_MAP_ID_OPTIONS` (`{ escapeHtmlEntities: true }`) is now the default for all Woods/WoodsMap adapters.
4. **Real `Woods::PublishedIndex` on-disk schema & unit types:** Added `fromWoodsPublishedGraph()` directly ingesting `dependency_graph.json` (including multi-type `variants[]` + `pagerank`), `graph_analysis.json` (`hubs`, `cycles`, `domain_clusters`), and `manifest.json`, plus expanded `RAILS_WOODS_PRESET` to all 44 real Woods/Rails unit kinds (`ruby_class`, `ruby_module`, `ruby_method`, `ruby_file`, `database_table`, `route`, `concern`, `policy`, `serializer`, `view_component`, `action_cable_channel`, etc.).

---

## 2. Live Benchmark on Real Woods 2.2.0 Data

Measured in headless Chromium under strict CSP + Trusted Types against a real `Woods::PublishedIndex` self-map payload (`payloads/gen-1`: `12,247` units, `21,231` raw edges → `12,167` internal resolved edges):

| Metric | Measured Result |
| --- | --- |
| Offline conversion + `validateGraph()` + `sliceOverview()` | **293.4 ms** |
| Browser fetch + index worker + ELK overview layout (`12,247` units → 15 domains) | **201 ms** (`22.6 ms` ELK) |
| Drill into `extractors` container (27 cards, 46 edges) | **52.4 ms** ELK |
| Search `"DependencyGraph"` → focus neighborhood | 12 hits; automatic hub containment grouped **63 edges → 8 buckets** |
| Strict CSP + `require-trusted-types-for 'script'` violations | **0 violations, 0 console errors** |

---

## 3. What Works Today vs. Upstream `woods-map` Gaps

### Ready Today (No `woods-map` Changes Required)
- **Neighbourhood Explorer + Search:** `createWoodsMapDataProvider({ baseUrl })` wires directly to existing `GET /graph/neighbourhood` and `GET /search/palette` endpoints, caches typed `(identifier, type)` identities, and detects silent generation drift via `WoodsMapSnapshotExpiredError`.
- **Unit Inspector Integration:** Clicking any card in Flow/Sequence emits cancelable `canopy:node-activate`; hosts can open `woodsMapUnitUrl(baseUrl, type, identifier)` (`/units/:type/*identifier`).
- **Full-Index Client Mode:** Serving `dependency_graph.json` + `graph_analysis.json` into Canopy's Web Worker already powers Overview, Container drill-in, Hub containment, Search, Pathfinding, and Interactive `as-is` → `to-be` diff proposals at 12,000+ units in ~200 ms.

### Upstream Additions Needed in `woods-map` for Full Server-Backed Parity
1. **Generation Pinning on `GET /graph/neighbourhood` (High):** Accept an optional `?generation=<n>` query param, reopen that generation via `Woods::PublishedIndex`, and return `409 Conflict` or `410 Gone` if pruned. Today `NeighbourhoodsController#show` always opens the latest generation, so a publish between clicks triggers Canopy's drift guard instead of serving a consistent snapshot.
2. **JSON Landscape / Container Endpoints (Medium — or use Client Worker mode):** `GET /landscape` only renders HTML/Mermaid today. Either expose `GET /landscape.json` + `GET /landscape/containers/:name.json` for pure server-side slicing, or pass the published `dependency_graph.json` into Canopy's Web Worker.
3. **Structured Flow & State JSON (Medium):** `WoodsMap::Lifecycle` and `WoodsMap::StateMachineView` currently emit HTML/Mermaid. Exposing structured JSON matching `arch.flow.v1` and `arch.state.v1` will light up Canopy's **Branching Flow**, **Sequence**, and **State** tabs directly inside `woods-map`.
4. **Asset Vendoring & CSP Check (Low):** Copy Canopy's prebuilt `dist/` assets (`canopy.esm.js`, `canopy.css`, `canopy-index.worker.js`, `canopy-layout.worker.js`) into `woods-map`'s digested `/assets/<digest>/` pipeline and verify `worker-src` under `WoodsMap::ContentSecurityPolicy` in RSpec (already verified in Canopy's own Playwright harness).

---

## 4. Packaging Checklist Before External Release
- Standalone repository with GitHub Actions CI running `npm run lint && npx biome lint demo && npm run lint:links && npm run typecheck && npm run build && npm test && npm run test:browser`.
- `README.md` quickstarts, examples, and screenshots for `<canopy-map>`, `fromWoodsPublishedGraph`, and `createWoodsMapDataProvider`.
