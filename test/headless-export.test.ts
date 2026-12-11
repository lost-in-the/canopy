import { execFileSync } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import { compileAuthoringDoc } from '../src/core/author.ts';
import { GraphIndex } from '../src/core/slice.ts';
import { buildStaticPanelsForGraph, exportGraphToHtmlString, exportWorkspaceToHtmlDir } from '../src/node/export.ts';
import { layoutSliceInNode } from '../src/node/layout-node.ts';

const SAMPLE_DOC = {
  $schema: 'canopy.author.v1' as const,
  title: 'Checkout & Fulfillment',
  description: 'End-to-end order pipeline.',
  preset: 'c4',
  tags: ['checkout', 'rfc'],
  annotations: [
    { title: 'Outbox Guarantee', target: 'api', kind: 'decision' as const, body: 'Single DB transaction writes order and outbox.' }
  ],
  groups: {
    edge: 'Edge & API',
    core: 'Checkout Core'
  },
  nodes: [
    { key: 'web', label: 'Storefront', kind: 'client', group: 'edge' },
    { key: 'api', label: 'Checkout API', kind: 'service', group: 'core' },
    { key: 'db', label: 'Orders DB', kind: 'database', group: 'core' },
    { key: 'queue', label: 'Order Queue', kind: 'queue', group: 'core' },
    { key: 'worker', label: 'Fulfill Worker', kind: 'worker', group: 'core' },
    { key: 'stripe', label: 'Stripe API', kind: 'external' }
  ],
  edges: [
    { from: 'web', to: 'api', via: 'HTTPS' },
    { from: 'api', to: 'db', via: 'TX SQL' },
    { from: 'api', to: 'stripe', via: 'charge' },
    { from: 'api', to: 'queue', via: 'enqueue', async: true },
    { from: 'queue', to: 'worker', via: 'consume', async: true }
  ],
  flows: [
    {
      id: 'place-order',
      title: 'Place Order',
      trigger: 'POST /orders',
      scenarios: [
        { id: 'cached', label: 'No External', conditions: { charge: false } },
        { id: 'live', label: 'Live Charge', conditions: { charge: true } }
      ],
      spans: [
        { id: 's1', parentId: null, order: 1, from: 'web', to: 'api', kind: 'call', label: 'POST /orders', evidence: 'declared' },
        { id: 's2', parentId: 's1', order: 1, boundary: 'transaction', from: 'api', to: 'db', kind: 'call', label: 'INSERT order', evidence: 'declared', attributes: { txState: 'open' } },
        { id: 's3', parentId: 's1', order: 2, fragment: 'opt', condition: 'charge', from: 'api', to: 'stripe', kind: 'external', label: 'Charge Stripe', evidence: 'declared' },
        { id: 's4', parentId: 's1', order: 3, from: 'api', to: 'queue', kind: 'enqueue', label: 'Publish event', evidence: 'declared' },
        { id: 's5', parentId: null, links: ['s4'], order: 2, from: 'queue', to: 'worker', kind: 'consume', label: 'Ship order', evidence: 'declared' }
      ]
    }
  ],
  states: [
    {
      owner: 'db',
      field: 'order.status',
      initial: 'pending',
      values: ['pending', 'paid', 'shipped'],
      transitions: [
        { from: 'pending', to: 'paid', event: 'charge_ok' },
        { from: 'paid', to: 'shipped', event: 'dispatch' }
      ]
    }
  ]
};

describe('Phase 3: Pure-Node Headless SVG Renderer & Zero-JS Static HTML Docs', () => {
  it('layouts slices deterministically in Node with elk-node (not grid-fallback) and produces byte-identical SVGs', async () => {
    const g1 = compileAuthoringDoc(SAMPLE_DOC).graph!;
    const g2 = compileAuthoringDoc({
      ...SAMPLE_DOC,
      nodes: [...SAMPLE_DOC.nodes].reverse(),
      edges: [...SAMPLE_DOC.edges].reverse()
    }).graph!;

    const slice1 = new GraphIndex(g1).sliceFull();
    const layout1 = await layoutSliceInNode(slice1);
    expect(layout1.engine).toBe('elk-node');
    expect(layout1.nodes.length).toBe(6);

    const html1 = await exportGraphToHtmlString(g1, { theme: 'dark', svgTheme: 'dark' });
    const html2 = await exportGraphToHtmlString(g2, { theme: 'dark', svgTheme: 'dark' });
    expect(html1).toBe(html2);
  });

  it('generates all views with unique per-SVG <defs> IDs, clickable Overview links, TX boxes, and lifelines', async () => {
    const g = compileAuthoringDoc(SAMPLE_DOC).graph!;
    const { panels } = await buildStaticPanelsForGraph(g, { theme: 'dark', svgTheme: 'dark' });

    const navGroups = new Set(panels.map((p) => p.navGroup));
    expect(navGroups.has('Architecture')).toBe(true);
    expect(navGroups.has('Containers')).toBe(true);
    expect(navGroups.has('Flows')).toBe(true);
    expect(navGroups.has('Sequence')).toBe(true);
    expect(navGroups.has('States')).toBe(true);

    // Overview SVG links to Container panels
    const groupedOv = panels.find((p) => p.id === 'grouped-overview')!;
    expect(groupedOv.svg).toContain('href="#container-checkout-core"');

    // Sequence SVG includes styled lifelines & TX box
    const seqPanel = panels.find((p) => p.navGroup === 'Sequence')!;
    expect(seqPanel.svg).toContain('class="lifeline"');
    expect(seqPanel.svg).toContain('TX');

    // Every embedded SVG has globally unique marker/pattern IDs (zero collision across tabs!)
    const allIds: string[] = [];
    for (const p of panels) {
      const matches = p.svg.matchAll(/\bid="([^"]+)"/g);
      for (const m of matches) allIds.push(m[1]!);
    }
    expect(allIds.length).toBeGreaterThan(10);
    expect(new Set(allIds).size).toBe(allIds.length);
  });

  it('emits zero-JS single-file HTML and strict-CSP folder site (no <script>, no inline <style> or style=)', async () => {
    const tmp = mkdtempSync(join(tmpdir(), 'canopy-p3-'));
    try {
      const wsDir = join(tmp, 'ws');
      const siteDir = join(tmp, 'site');
      const singleHtml = join(tmp, 'single.html');
      const singleSvg = join(tmp, 'arch.svg');
      const cli = resolve(process.cwd(), 'scripts/canopy-cli.mjs');

      execFileSync(process.execPath, [cli, 'init', wsDir], { stdio: 'pipe' });
      writeFileSync(join(wsDir, 'checkout.canopy.json'), JSON.stringify(SAMPLE_DOC, null, 2), 'utf8');

      // Workspace folder export
      const res = await exportWorkspaceToHtmlDir(wsDir, siteDir, { theme: 'auto', svgTheme: 'dark' });
      expect(res.mapCount).toBe(2);
      expect(existsSync(join(siteDir, 'index.html'))).toBe(true);
      expect(existsSync(join(siteDir, 'assets/doc.css'))).toBe(true);
      expect(existsSync(join(siteDir, 'maps/checkout.html'))).toBe(true);

      const indexHtml = readFileSync(join(siteDir, 'index.html'), 'utf8');
      const mapHtml = readFileSync(join(siteDir, 'maps/checkout.html'), 'utf8');
      for (const html of [indexHtml, mapHtml]) {
        expect(html).not.toMatch(/<script\b/i);
        expect(html).not.toMatch(/<style\b/i);
        expect(html).not.toMatch(/\sstyle\s*=/i);
        expect(html).not.toMatch(/\son[a-z]+\s*=/i);
      }
      expect(mapHtml).toContain('href="../assets/doc.css"');
      expect(mapHtml).toContain('Outbox Guarantee');
      expect(mapHtml).toContain('txState');

      // CLI single-file HTML & SVG export
      execFileSync(process.execPath, [cli, 'export', join(wsDir, 'checkout.canopy.json'), '--format', 'html', '--single-file', '--out', singleHtml], { stdio: 'pipe' });
      execFileSync(process.execPath, [cli, 'export', join(wsDir, 'checkout.canopy.json'), '--format', 'svg', '--view', 'sequence', '--out', singleSvg], { stdio: 'pipe' });
      const sHtml = readFileSync(singleHtml, 'utf8');
      const sSvg = readFileSync(singleSvg, 'utf8');
      expect(sHtml).not.toMatch(/<script\b/i);
      expect(sHtml).toContain('view-panel:target');
      expect(sSvg).toContain('<svg xmlns="http://www.w3.org/2000/svg"');
      expect(sSvg).toContain('class="lifeline"');
    } finally {
      rmSync(tmp, { recursive: true, force: true });
    }
  });

  it('validates and exports the checked-in examples/standalone-workspace with 0 errors and 0 warnings', async () => {
    const cli = resolve(process.cwd(), 'scripts/canopy-cli.mjs');
    const exampleDir = resolve(process.cwd(), 'examples/standalone-workspace');
    const report = JSON.parse(execFileSync(process.execPath, [cli, 'validate', exampleDir, '--json'], { encoding: 'utf8' }));
    expect(report.ok).toBe(true);
    expect(report.errors).toEqual([]);
    expect(report.warnings).toEqual([]);
    expect(report.maps.length).toBe(1);
    expect(report.diffs.length).toBe(1);

    const tmpOut = mkdtempSync(join(tmpdir(), 'canopy-ex-out-'));
    try {
      const res = await exportWorkspaceToHtmlDir(exampleDir, tmpOut, { theme: 'auto', svgTheme: 'dark' });
      expect(res.mapCount).toBe(1);
      const mapHtml = readFileSync(join(tmpOut, 'maps/checkout-fulfillment.html'), 'utf8');
      expect(mapHtml).toContain('Why Transactional Outbox?');
      expect(mapHtml).toContain('Introduce Inventory Reservation Cache');
      expect(mapHtml).toContain('Structural graph delta');
      expect(mapHtml).toContain('Not checked');
      expect(mapHtml).toContain('runtime execution: Not checked');
      expect(mapHtml).not.toMatch(/<script\b/i);
    } finally {
      rmSync(tmpOut, { recursive: true, force: true });
    }
  });
});
