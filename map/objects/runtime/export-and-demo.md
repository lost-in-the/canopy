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

- Standalone SVG & PNG: `buildStandaloneSvg()` strips `.edge-path-hit`, `.edge-lbl-g.suppressed`, and hidden compact-LOD labels, resolves palette colors (`current` or `print-light`), styles `.edge-halo` and `.bus-junction`, and sanitizes illegal XML control chars (`src/component/svg-export.ts:112-261`); `renderSvgToPngDataUrl()` caps rasterized canvas at `4096px` (`src/component/svg-export.ts:266-296`).
- Text PR exporters: `toMermaid()`, `toMermaidSequence()`, `toMermaidState()`, `toMarkdown()` enforce the `65536`-byte GitHub Mermaid budget and sanitize Markdown/Mermaid control syntax (`src/core/exporters.ts:5-290`).
- Live demo server: `scripts/demo-server.mjs` serves `demo/` (including the bundled `demo/fixtures/thicket-rails8.graph.json` Rails 8 + Woods graph) + `dist/` with strict `WoodsMap::ContentSecurityPolicy` + `require-trusted-types-for 'script'` and `Cache-Control: no-store` on `:4173`.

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

- Source: [src/component/svg-export.ts](../../../src/component/svg-export.ts), [src/core/exporters.ts](../../../src/core/exporters.ts), [scripts/demo-server.mjs](../../../scripts/demo-server.mjs)
