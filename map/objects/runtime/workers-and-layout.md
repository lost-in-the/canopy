---
type: object
cluster: runtime
universe: live
status: verified
verified_at: 2026-12-06
commit: 946d601
entity: src/component/layout-client.ts
description: Off-main-thread ELK layout client, 2-wing balanced star layout, Index Web Worker, and same-origin Trusted-Types worker loader
---

# Workers and Layout Client (`ElkLayoutClient` / `index.worker.ts`)

Owns off-main-thread indexing (`src/worker/index.worker.ts`), ELK layered layout orchestration (`ElkLayoutClient`), deterministic 2-wing star hub layout (`tryBalancedStarLayout`), `grid-fallback` resilience, and strict same-origin worker construction (`createSameOriginWorker`).

## Why this shape

Running 10k-unit slicing and ELK layout in dedicated same-origin Web Workers keeps the UI responsive under `require-trusted-types-for 'script'` (zero `blob:` workers) while automatically degrading to `deterministicGridFallback` when a hostile CSP sets `worker-src 'none'`. Pure unidirectional 1-hop hubs (`>= 8` leaves, e.g. `Station Hub`) use `tryBalancedStarLayout` to split leaves into balanced left/right wings around the hub, nearly doubling initial fit scale (`~0.37x` → `~0.67x`).

## Shape

- Worker safety gate: `createSameOriginWorker(url, options)` validates same-origin HTTP(S) URLs and wraps via Trusted Types policy when active (`src/component/trusted-worker.ts:33`).
- Card text measurement: `CardMeasurer` measures exact SVG text dimensions inside Shadow DOM without inline styles (`src/component/layout-client.ts:57`).
- Fallback layout: `deterministicGridFallback()` sorts deterministically with `compareCodePoints` (`src/component/layout-client.ts:102`).
- Balanced 2-wing star layout: `tryBalancedStarLayout()` handles dominant-side `>= 8`-leaf (`<= 3` minor-side) neighborhood hubs with `186px` corridors, semantic `via`-grouped left/right wings, and centered below-hub placement for minor-side targets (`src/component/layout-client.ts:162-335`).
- ELK client: `ElkLayoutClient` (`src/component/layout-client.ts:337`) uses `elk.layered` with `elk.randomSeed: '1'`, `forceNodeModelOrder: 'false'`, `edgeEdge: '18'`, `nodeNodeBetweenLayers: '148'`, `edgeNodeBetweenLayers: '82'`, and horizontal `DOWN` (`aspectRatio: '2.1'`) wrapping on `overview` slices (never places label-scoped ELK options on the root graph!).
- Index worker: `src/worker/index.worker.ts` hosts `GraphIndex` for `load`, `apply-diff`, `overview`, `overview-matrix`, `container`, `neighborhood`, `expand-hub`, and `search`.

## Connected to

- **owns:** `LayoutResult`, `PositionedNode`, `PositionedEdge`, `ElkLayoutClient`, `CardMeasurer`, `createSameOriginWorker`
- **owned-by:** component & worker bundles (`scripts/build.mjs`)
- **joins:** [slice-and-index.md](../core/slice-and-index.md) (index worker wraps `GraphIndex`), [canopy-map-element.md](canopy-map-element.md) (consumes `LayoutResult`)
- **looks-like-but-is-not:** `src/core/label-layout.ts` (post-layout label & bus geometry; never calls ELK)

## If you change this

- **Hits:** `scripts/build.mjs` (worker bundle entrypoints), `src/component/canopy-map.ts`, `test/e2e-csp.mjs` (checks `engine === 'elk-worker'` AND `worker-src 'none'` → `grid-fallback`)
- **Does not hit:** `src/core/diff.ts` or `src/core/exporters.ts`

## Surfaces

| Surface | Role |
|---|---|
| `dist/canopy-index.worker.js` & `dist/canopy-layout.worker.js` | Static same-origin worker scripts built by `npm run build` |
| `<canopy-map>` | Invokes `ElkLayoutClient` and `indexWorker` |

## See

- Source: [src/component/layout-client.ts](../../../src/component/layout-client.ts), [src/component/trusted-worker.ts](../../../src/component/trusted-worker.ts), [src/worker/index.worker.ts](../../../src/worker/index.worker.ts)
- Invariants: [../../_meta/invariants.md](../../_meta/invariants.md)
