---
type: object
cluster: runtime
universe: live
status: verified
verified_at: 2026-12-05
commit: a3a9b6f
entity: src/component/svg-export.ts
description: Standalone SVG/PNG exporters, Mermaid/Markdown PR exporters, and strict-CSP demo server
---

# Exporters and Strict-CSP Demo Server

Owns standalone SVG serialization (`buildStandaloneSvg`), strict-CSP PNG rasterization (`renderSvgToPngDataUrl`), GitHub-safe Mermaid/Markdown PR exporters (`src/core/exporters.ts`), and the local strict-CSP interactive demo (`scripts/demo-server.mjs`, `demo/`).

## Why this shape

Exported SVGs are opened outside `<canopy-map>`'s Shadow DOM CSS, so `buildStandaloneSvg()` must resolve all CSS custom properties into concrete hex fills/strokes and strip `.edge-path-hit` and hidden labels (otherwise external SVG viewers render invisible hit strokes as solid black polygons). `renderSvgToPngDataUrl()` uses `data:image/svg+xml` rather than `blob:` URLs to stay compliant with strict `img-src 'self' data:` CSP.

## Shape

- Standalone SVG & PNG: `buildStandaloneSvg()` strips `.edge-path-hit`, `.edge-lbl-g.suppressed`, and hidden compact-LOD labels, resolves palette colors (`current` or `print-light` via `src/core/svg-palette.ts`), styles `.lifeline`, `.tx-box`, `.tx-label`, `.t-lane-sub`, `.edge-halo`, and `.bus-junction`, and sanitizes illegal XML control chars (`src/component/svg-export.ts`); `renderSvgToPngDataUrl()` caps rasterized canvas at `4096px`.
- Headless Node SVG & Zero-JS Static HTML: `src/render/render-svg.ts`, `src/render/render-html.ts`, `src/node/layout-node.ts`, and `src/node/export.ts` (bundled exclusively into `dist/canopy-node.esm.js`, never browser bundles) render deterministic Node `elkjs` SVGs with namespaced `<defs>` IDs and `:target`-routed zero-JS `file://` & strict-CSP HTML docs.
- Text PR exporters: `toMermaid()`, `toMermaidSequence()` (hierarchical DFS pre-order + `rect`/`alt`/`opt` + semicolon-safe `escapeMermaidSequenceText()`), `toMermaidState()`, `toMarkdown()` enforce the `65536`-byte GitHub Mermaid budget and sanitize Markdown/Mermaid control syntax (`src/core/exporters.ts`).
- Live demo & standalone workspace servers: `scripts/demo-server.mjs` serves `demo/` + `dist/`, while `src/node/server.ts` + `src/portal/` (`canopy serve` & `Dockerfile`) serve read-only multi-map workspaces with strict `WoodsMap::ContentSecurityPolicy` + `require-trusted-types-for 'script'`, `/healthz`, `CANOPY_BASE_PATH`, and stat-inode SSE live reload.

## Connected to

- **owns:** `ResolvedPalette`, `buildStandaloneSvg`, `renderSvgToPngDataUrl`, `toMermaid*`, `toMarkdown`
- **owned-by:** component & core exports (`src/index.ts`, `src/core/index.ts`)
- **joins:** [canopy-map-element.md](canopy-map-element.md) (PR / Export drawer & SVG DOM classes), [diff-and-draft.md](../core/diff-and-draft.md) (renders diff & verification tables in `toMarkdown`)
- **looks-like-but-is-not:** `test/e2e-csp.mjs` local HTTP harness (test-only server with per-request CSP nonces, separate from `scripts/demo-server.mjs`)

## If you change this

- **Hits:** `test/e2e-csp.mjs` (checks `svgValidXml`, `svgHasResolvedFill`, `svgNoHitPolygons`, `pngBytes`), `test/core.test.ts` (Mermaid/Markdown sanitization tests)
- **Does not hit:** `src/core/slice.ts` or `src/component/layout-client.ts`

## Surfaces

| Surface | Role |
|---|---|
| `<canopy-map>` `exportSvg()` / `exportPng()` & PR Export drawer | Calls SVG/PNG/Markdown/Mermaid exporters |
| `npm run demo` (`scripts/demo-server.mjs`) | Serves live interactive demo (`demo/index.html`, `demo/demo.js`, `demo/demo.css`) |

## See

- Source: [src/component/svg-export.ts](../../../src/component/svg-export.ts), [src/core/exporters.ts](../../../src/core/exporters.ts), [src/render/render-svg.ts](../../../src/render/render-svg.ts), [src/render/render-html.ts](../../../src/render/render-html.ts), [src/node/server.ts](../../../src/node/server.ts), [src/node/export.ts](../../../src/node/export.ts), [scripts/canopy-cli.mjs](../../../scripts/canopy-cli.mjs), [scripts/demo-server.mjs](../../../scripts/demo-server.mjs)
