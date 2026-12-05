# Canopy Hard Invariants (Factory Rules)

Single source of truth for non-negotiable engineering constraints across Canopy. Enforced by `scripts/lint-csp.mjs`, `biome.json`, `test/core.test.ts`, and `test/e2e-csp.mjs`.

## 1. Strict CSP & Trusted Types

- Zero `innerHTML`, `outerHTML`, `insertAdjacentHTML`, `document.write`, `eval`, or `new Function`.
- Zero inline `style=""` attributes (`setAttribute('style', ...)` or `.style.*` mutations in component/demo code). Drive state via CSS classes or `data-*` attributes (e.g. `data-lod`, `data-theme`, `data-cvd`) styled in `src/component/canopy.css`.
- Zero `blob:` URLs for Web Workers or images. Load workers strictly via `createSameOriginWorker()` (`src/component/trusted-worker.ts`) and rasterize PNGs via `data:image/svg+xml`.
- Static check: `node scripts/lint-csp.mjs` (part of `npm run lint`).
- Runtime check: `npm run test:browser` must report **0 CSP violations** and **0 console errors** under `require-trusted-types-for 'script'` and `WoodsMap::ContentSecurityPolicy`, plus resilient `grid-fallback` under `worker-src 'none'`.

## 2. Pure, DOM-Free Core (`src/core/`)

- `src/core/` must compile and run in Node/Worker with zero `window`, `document`, `HTMLElement`, or `SVGElement` references.
- Zero `localeCompare` in `src/core/` — always sort with `compareCodePoints()` (`src/core/ids.ts:86`) so output is identical across OS locales.
- Zero `Math.random()` in layout, slicing, or ID generation.
- Biome rule: avoid `.forEach(...)` in favor of `for...of` loops (`biome.json`).

## 3. Deterministic Layout & Zero-Overlap Labels

- Fixed ELK seed (`elk.randomSeed: '1'`) and deterministic input sorting (`compareCodePoints`) in `src/component/layout-client.ts` and `src/core/label-layout.ts`.
- Never put label-scoped ELK options (such as `elk.edgeLabels.placement`) on the root ELK graph object — they throw inside the ELK worker and silently trigger `grid-fallback`. Always confirm `engine === 'elk-worker'` in E2E.
- Every visible placed label from `placeEdgeLabelsDeterministically()` must have **0** card overlaps, **0** label-label overlaps, and **0** unrelated wire intersections, and stay bit-for-bit identical under shuffled input order.
- Never bundle `proposed` or `removed` diff edges into an existing confluent hub bus (`buildConfluentHubBuses`).
- Exported standalone SVGs (`buildStandaloneSvg`) must strip `.edge-path-hit` and `.edge-lbl-g.suppressed` so external viewers never render solid black hit-area polygons.

## 4. Woods / WoodsMap Identity Parity

- `WoodsMap::GraphElements` computes SHA-256 node/edge IDs via Rails ActiveSupport `.to_json` (`<`, `>`, `&`, `U+2028`, `U+2029` escaped as `\uXXXX`). All Woods/WoodsMap adapters must pass `WOODS_MAP_ID_OPTIONS` (`{ escapeHtmlEntities: true }`, `src/core/adapters/woods-map.ts:17`).
- Never break the Ruby 4.0 + ActiveSupport golden fixtures in `test/core.test.ts`.
- Never include client-app identifiers, proprietary schemas, or sensitive data in fixtures, docs, or tests.

## 5. Accessibility & Theme Parity

- Maintain dark, light (`data-theme="light"`), CVD-safe (`data-cvd="on"`), and `forced-colors` support via CSS custom properties in `src/component/canopy.css`.
- Preserve roving single-tab-stop `role="tree"` keyboard navigation in Shadow DOM (check `this.root.activeElement`, not `document.activeElement`), Escape unpin/deselect, and Outline-to-canvas edge highlighting.
