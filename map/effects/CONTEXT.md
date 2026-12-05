# Change-Impact Index (`effects/`)

Open only the cards listed for the surface you are changing. Check both **internal** cards and **external consumers** (walked backwards) before editing.

## Internal impact (inside this repo)

| If you are changing… | Open these cards first | Mandatory check |
|---|---|---|
| Node/edge SHA-256 IDs, `ArchGraphV1`, or Woods adapters | [graph-and-ids.md](../objects/core/graph-and-ids.md), [slice-and-index.md](../objects/core/slice-and-index.md), [invariants.md](../_meta/invariants.md) | `npm test` (Ruby 4.0 ActiveSupport parity) |
| Diff operations, `applyDiff`/`verifyDiff`, or `Propose` editor | [diff-and-draft.md](../objects/core/diff-and-draft.md), [slice-and-index.md](../objects/core/slice-and-index.md), [propose-and-verify-diff.md](../processes/propose-and-verify-diff.md) | `npm test && npm run test:browser` |
| Slicing, hub containment, or container diff retention | [slice-and-index.md](../objects/core/slice-and-index.md), [workers-and-layout.md](../objects/runtime/workers-and-layout.md), [canopy-map-element.md](../objects/runtime/canopy-map-element.md) | `npm test && npm run test:browser` |
| Edge labels, confluent hub buses, ELK options, or star layout | [layout-and-labels.md](../objects/core/layout-and-labels.md), [workers-and-layout.md](../objects/runtime/workers-and-layout.md), [render-architecture-slice.md](../processes/render-architecture-slice.md) | `npm test && npm run test:browser` (`engine === 'elk-worker'`) |
| `<canopy-map>` DOM, interactions, CSS tokens, or themes | [canopy-map-element.md](../objects/runtime/canopy-map-element.md), [export-and-demo.md](../objects/runtime/export-and-demo.md), [invariants.md](../_meta/invariants.md) | `npm run lint && npm run build && npm run test:browser` |
| SVG/PNG/Mermaid/Markdown export or demo server | [export-and-demo.md](../objects/runtime/export-and-demo.md), [invariants.md](../_meta/invariants.md) | `npm run lint && npm test && npm run test:browser` |
| Build outputs, `package.json` exports, or CI | [build-lint-and-verify.md](../processes/build-lint-and-verify.md) | Full 6-step gate + `python3 -I map/_tools/links.py .` |

## External consumers (walked backwards — things outside this repo)

Nothing inside `src/` names these callers; breaking their contracts fails outside this tree:

| External consumer | What it depends on in Canopy | Contract location |
|---|---|---|
| `lost-in-the/woods` | `Woods::PublishedIndex` JSON format (`dependency_graph.json`, `graph_analysis.json`, `manifest.json`) & 44 Ruby/Rails unit types | [src/core/adapters/woods-map.ts](../../src/core/adapters/woods-map.ts), [src/core/presets.ts](../../src/core/presets.ts) |
| `lost-in-the/woods-map` | Byte-for-byte ActiveSupport SHA-256 node/edge IDs (`WOODS_MAP_ID_OPTIONS`), `/graph/neighbourhood` + `/search/palette` payload shapes, strict `WoodsMap::ContentSecurityPolicy` + 5 digested `dist/` files | [docs/woods-map-integration-report.md](../../docs/woods-map-integration-report.md), [test/core.test.ts](../../test/core.test.ts) |
| GitHub Actions CI | `package.json` scripts (`lint`, `typecheck`, `build`, `test`, `test:browser`) + auto-detected Chromium in `test/e2e-csp.mjs` | [.github/workflows/ci.yml](../../.github/workflows/ci.yml) |
| Local demo fixture generator | Optional `Woods::PublishedIndex` payload (`<woods-payload-dir>/gen-1`) for `scripts/convert-woods.mjs --dir` | [scripts/convert-woods.mjs](../../scripts/convert-woods.mjs) |
