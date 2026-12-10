import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import { startWorkspaceServer } from '../src/node/server.ts';

describe('Phase 2: Workspace Server (strict CSP, base-path redirect, SSE live updates)', () => {
  it('serves catalog, compiled shorthand graphs/diffs, /healthz, and 308 trailing-slash redirect under CANOPY_BASE_PATH', async () => {
    const tmp = mkdtempSync(join(tmpdir(), 'canopy-srv-'));
    writeFileSync(
      join(tmp, 'checkout.canopy.json'),
      JSON.stringify({
        $schema: 'canopy.author.v1',
        title: 'Checkout Map',
        nodes: [
          { key: 'api', kind: 'service', group: 'Core' },
          { key: 'db', kind: 'database', group: 'Core' }
        ],
        edges: [{ from: 'api', to: 'db', via: 'SQL' }]
      }),
      'utf8'
    );
    writeFileSync(
      join(tmp, 'checkout-cache.canopy.diff.json'),
      JSON.stringify({
        $schema: 'canopy.diff.author.v1',
        target: 'checkout.canopy.json',
        title: 'Add Cache',
        operations: [
          { op: 'add_node', key: 'redis', kind: 'cache', group: 'Core' },
          { op: 'add_edge', from: 'api', to: 'redis', via: 'GET' }
        ]
      }),
      'utf8'
    );

    const handle = await startWorkspaceServer({
      dataDir: tmp,
      distDir: resolve(process.cwd(), 'dist'),
      host: '127.0.0.1',
      port: 0,
      basePath: '/canopy',
      pollMs: 500
    });

    try {
      const origin = `http://127.0.0.1:${handle.port}`;

      // 308 trailing-slash redirect for basePath
      const redir = await fetch(`${origin}/canopy`, { redirect: 'manual' });
      expect(redir.status).toBe(308);
      expect(redir.headers.get('location')).toBe('/canopy/');

      // /healthz works at root and basePath
      const health = await fetch(`${origin}/healthz`);
      expect(health.status).toBe(200);
      expect(await health.json()).toEqual({ ok: true, maps: 1, diffs: 1, errors: 0 });

      // Portal HTML injects base path + strict CSP + Trusted Types header
      const htmlRes = await fetch(`${origin}/canopy/`);
      expect(htmlRes.status).toBe(200);
      const csp = htmlRes.headers.get('content-security-policy') ?? '';
      expect(csp).toContain("require-trusted-types-for 'script'");
      expect(csp).toContain("script-src 'self'");
      const html = await htmlRes.text();
      expect(html).toContain('href="/canopy/assets/portal.css"');
      expect(html).toContain('layout-worker-src="/canopy/assets/canopy-layout.worker.js"');

      // Catalog + compiled graph + compiled diff endpoints
      const catRes = await fetch(`${origin}/canopy/api/catalog`);
      const cat = (await catRes.json()) as { maps: Array<{ slug: string; pairedDiffSlugs: string[] }>; diffs: Array<{ slug: string }> };
      expect(cat.maps.length).toBe(1);
      expect(cat.diffs.length).toBe(1);
      expect(cat.maps[0]!.pairedDiffSlugs).toEqual([cat.diffs[0]!.slug]);

      const graphRes = await fetch(`${origin}/canopy/api/graph/${cat.maps[0]!.slug}`);
      const graph = (await graphRes.json()) as { schemaVersion: string; nodes: unknown[] };
      expect(graph.schemaVersion).toBe('arch.graph.v1');
      expect(graph.nodes.length).toBe(2);

      const diffRes = await fetch(`${origin}/canopy/api/diff/${cat.diffs[0]!.slug}`);
      const diff = (await diffRes.json()) as { schemaVersion: string; operations: unknown[] };
      expect(diff.schemaVersion).toBe('arch.diff.v1');
      expect(diff.operations.length).toBe(2);

      // Adding a new file is discovered on next catalog call with zero restart
      writeFileSync(
        join(tmp, 'billing.canopy.json'),
        JSON.stringify({
          $schema: 'canopy.author.v1',
          title: 'Billing',
          nodes: [{ key: 'b1', kind: 'service' }]
        }),
        'utf8'
      );
      const catRes2 = await fetch(`${origin}/canopy/api/catalog`);
      const cat2 = (await catRes2.json()) as { maps: unknown[] };
      expect(cat2.maps.length).toBe(2);

      // Security regression: malformed percent-encoding returns 400 instead of crashing server
      const badSlug = await fetch(`${origin}/canopy/api/graph/%E0%A4%A`);
      expect(badSlug.status).toBe(400);
      const badDiff = await fetch(`${origin}/canopy/api/diff/%ZZ`);
      expect(badDiff.status).toBe(400);

      // Security regression: HEAD /api/events responds immediately without leaking SSE slots
      const headSse = await fetch(`${origin}/canopy/api/events`, { method: 'HEAD' });
      expect(headSse.status).toBe(200);
    } finally {
      await handle.close();
      rmSync(tmp, { recursive: true, force: true });
    }
  });
});
