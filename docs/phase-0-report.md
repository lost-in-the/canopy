# Canopy — Phase 0 Technical Spike Report

**Date:** 2026-12-04  
**Environment:** Headless Chromium (`/usr/bin/chromium`) via Playwright, Node `v26.14.0`, `elkjs@0.11.0`, `esbuild@0.25.12`  
**Verdict:** **ALL EXIT GATES PASSED** — Proceed to **v1.0** with three verified engineering decisions locked in below.

---

## 1. Exit Gate Scorecard

| Gate | Target | Measured Result | Status |
| :--- | :--- | :--- | :---: |
| Static CSP Audit (`elk-worker.min.js` & `elk-api.js`) | 0 `eval` / `new Function` / `Blob` / `importScripts` | **0 matches** across all patterns | PASS |
| Unmodified `woods-map` CSP (no `worker-src`) | 0 CSP violations, 0 console errors | **0 violations, 0 console errors** | PASS |
| Explicit `worker-src assets` CSP | 0 CSP violations, 0 console errors | **0 violations, 0 console errors** | PASS |
| Negative Control (`blob:` worker) | Must be blocked & caught by CSP listener | **Blocked (`true`)** | PASS |
| `data:image/svg+xml` → PNG Export under `img-src 'self' data:` | Valid PNG, 0 CSP violations | **39,759 bytes (1000×640 PNG), 0 violations** | PASS |
| 10,000+-Unit Synthetic Monolith Indexer Worker | Fast offline load & slice | **~10 ms index · ~15 ms L1 slice · <1 ms hub grouping (14 buckets)** | PASS |
| Main-Thread Font Measurement (`document.fonts.ready`) | Measured before worker dispatch | **2.6 ms** (239 cached entries) | PASS |
| ELK Orthogonal Layout at 200 Cards | `< 250 ms` | **76.7 ms median** (`82.7 ms` max) compound · **16.6 ms** single-expanded | PASS |
| Determinism (Repeated Runs) | `0.000 px` delta | **`0 px`** | PASS |
| Expand/Collapse Stability (25 children in `Telemetry`) | Preserve sibling mental map | **Per-container + wrapping: `89.7%` relative order preserved, `246.2 px` mean displacement** *(vs. naive compound: `65.4%`, `1,353.2 px`)* | PASS |

---

## 2. Built Asset Footprint

| Asset | Raw | Gzipped | Role |
| :--- | ---: | ---: | :--- |
| `canopy-index.worker.js` | 6.2 KB | **2.6 KB** | Standalone 10k-unit indexer, slicer, and hub grouper |
| `canopy-layout.worker.js` | 1,556.4 KB | **455.4 KB** | Direct vendored `elk-worker.min.js` (zero wrapper, lazy-loaded) |
| `canopy.css` | 1.2 KB | **0.6 KB** | External strict-CSP stylesheet |

---

## 3. Real Engineering Findings Locked In for v1.0

1. **Vendor `elk-worker.min.js` directly as `canopy-layout.worker.js` (do NOT re-bundle or re-minify it through esbuild):**
   - Two real traps caught in the spike: (a) re-minifying pre-minified GWT JS caused an identifier collision, and (b) importing `elk.bundled.js` inside a custom worker triggered ELK's browser-worker detection (`_Worker is not a constructor`).
   - Calling `elk-api.js` (`2.8 KB gz`) on the main thread via `workerFactory: () => new Worker(workerUrl)` pointing directly at `elk-worker.min.js` eliminated both bugs cleanly with zero CSP violations.
2. **Per-Container Two-Stage Layout + Aspect-Ratio Wrapping (`elk.aspectRatio: 1.6`, `wrapping.strategy: SINGLE_EDGE`):**
   - Naive whole-graph compound ELK inflated a 25-unit expanded domain into a ~4,500px wide ribbon and scrambled 34.6% of sibling pairs.
   - Two-stage per-container layout with aspect-ratio wrapping shrank the expanded container to **`924 × 542 px`**, cut mean sibling displacement by **5.5×** (`1,353 px` → `246 px`), and preserved **`89.7%`** of sibling relative order.
   - **UX Rule for v1.0:** Use **inline wrapped expansion** for small containers (≤12 units) and **scope-switch drill-in** (with external neighbor proxy cards + instant breadcrumb return) for large containers so massive domains never distort L1.
3. **Worker Cancellation Cost (`~208 ms` cold GWT respawn):**
   - Terminating and respawning the ELK worker incurs ~200 ms of GWT re-initialization, while 200-card layouts complete in ~17–77 ms.
   - **Rule for v1.0:** Use request-ID superseding (discard stale responses) for normal interactions, and only hard-terminate/respawn if a single layout exceeds a stall timeout (`> 500 ms`).

---

## 4. Reproducing the Spike

```bash
npm run audit:csp
npm run build:spike
TMPDIR=/tmp npm run test:spike
```
