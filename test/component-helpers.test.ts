import { describe, expect, it } from 'vitest';
import { roundedOrthoPath, truncateText } from '../src/component/dom.ts';
import { formatExportText } from '../src/component/render-outline.ts';
import { smoothCruise } from '../src/component/render-views.ts';
import { fromWoodsExport, GraphIndex } from '../src/core/index.ts';

describe('component/dom pure helpers', () => {
  it('roundedOrthoPath handles empty, single-point, and two-point polylines', () => {
    expect(roundedOrthoPath([])).toBe('');
    expect(roundedOrthoPath([{ x: 10, y: 20 }])).toBe('M 10 20');
    expect(roundedOrthoPath([{ x: 0, y: 0 }, { x: 100, y: 0 }])).toBe('M 0 0 L 100 0');
  });

  it('roundedOrthoPath collapses duplicate & collinear points before applying clamped fillets', () => {
    const d = roundedOrthoPath(
      [
        { x: 0, y: 0 },
        { x: 0, y: 0 }, // duplicate
        { x: 50, y: 0 }, // collinear
        { x: 100, y: 0 }, // 90-deg corner
        { x: 100, y: 80 }
      ],
      8
    );
    expect(d).toBe('M 0 0 L 92.0 0.0 Q 100 0 100.0 8.0 L 100 80');
  });

  it('roundedOrthoPath clamps fillet radius to half of the shortest adjacent segment', () => {
    const d = roundedOrthoPath(
      [
        { x: 0, y: 0 },
        { x: 6, y: 0 }, // length 6 -> max radius 3
        { x: 6, y: 50 }
      ],
      12
    );
    expect(d).toBe('M 0 0 L 3.0 0.0 Q 6 0 6.0 3.0 L 6 50');
  });

  it('roundedOrthoPath falls back to sharp corner when adjacent segment is tiny (< 2px)', () => {
    const d = roundedOrthoPath(
      [
        { x: 0, y: 0 },
        { x: 1, y: 0 }, // r = min(8, 0.5, 25) = 0.5 < 1
        { x: 1, y: 50 }
      ],
      8
    );
    expect(d).toBe('M 0 0 L 1 0 L 1 50');
  });

  it('truncateText preserves short text and appends ellipsis when exceeding maxChars', () => {
    expect(truncateText('Order', 10)).toBe('Order');
    expect(truncateText('OrdersController', 16)).toBe('OrdersController');
    expect(truncateText('OrdersController', 10)).toBe('OrdersCon…');
  });
});

describe('component/render-views smoothCruise easing', () => {
  it('starts at 0, ends at 1, clamps out-of-range inputs, and is strictly monotonic with constant cruise slope', () => {
    expect(smoothCruise(-0.5)).toBe(0);
    expect(smoothCruise(0)).toBe(0);
    expect(smoothCruise(1)).toBe(1);
    expect(smoothCruise(1.5)).toBe(1);

    let prev = -1;
    for (let i = 0; i <= 20; i++) {
      const val = smoothCruise(i / 20);
      expect(val).toBeGreaterThan(prev);
      prev = val;
    }

    // Constant cruise middle section [0.2 .. 0.8] has uniform step size
    const stepA = smoothCruise(0.4) - smoothCruise(0.3);
    const stepB = smoothCruise(0.6) - smoothCruise(0.5);
    expect(Math.abs(stepA - stepB)).toBeLessThan(1e-9);
  });
});

describe('component/render-outline formatExportText', () => {
  const graph = fromWoodsExport({
    generation: 'g_fmt',
    units: [
      { identifier: 'BillingController', type: 'controller', domain_cluster: 'Billing' },
      { identifier: 'ChargeService', type: 'service', domain_cluster: 'Billing' }
    ],
    edges: [{ from: 'BillingController', from_type: 'controller', to: 'ChargeService', to_type: 'service', via: 'call' }]
  });
  const slice = new GraphIndex(graph).sliceContainer({ groupingMode: 'domainCluster', containerName: 'Billing' });

  it('formats diff fallback comment when no active diff is loaded', () => {
    const out = formatExportText({
      exportFormat: 'diff',
      viewMode: 'architecture',
      graph,
      currentSlice: slice,
      activeDiff: null,
      activeVerify: null,
      activeFlowIndex: 0,
      activeStateIndex: 0
    });
    expect(out).toBe('// No active proposal diff loaded.');
  });

  it('formats markdown and mermaid output for an architecture slice', () => {
    const md = formatExportText({
      exportFormat: 'markdown',
      viewMode: 'architecture',
      graph,
      currentSlice: slice,
      activeDiff: null,
      activeVerify: null,
      activeFlowIndex: 0,
      activeStateIndex: 0
    });
    expect(md).toContain('BillingController');
    expect(md).toContain('ChargeService');

    const mmd = formatExportText({
      exportFormat: 'mermaid',
      viewMode: 'architecture',
      graph,
      currentSlice: slice,
      activeDiff: null,
      activeVerify: null,
      activeFlowIndex: 0,
      activeStateIndex: 0
    });
    expect(mmd).toContain('flowchart');
  });
});
