import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  WOODS_MAP_ID_OPTIONS,
  applyDiff,
  canopyEdgeId,
  canopyNodeId,
  compileAuthoringDiff,
  compileAuthoringDoc,
  evaluateFlow,
  fromWoodsExport,
  GraphIndex,
  layoutFlowLanes,
  layoutFlowSequence,
  toMermaidSequence,
  validateGraph
} from '../src/core/index.ts';
import { scanWorkspace } from '../src/node/workspace.ts';

const CHECKOUT_DOC = {
  $schema: 'canopy.author.v1' as const,
  title: 'Checkout & Fulfillment Architecture',
  description: 'Async order placement with outbox relay.',
  preset: 'c4',
  view: 'auto' as const,
  tags: ['payments', 'rfc-042'],
  annotations: [
    {
      title: 'Why Outbox?',
      target: 'checkout-api',
      kind: 'decision' as const,
      body: 'Avoids dual-write drift between Postgres and NATS.'
    }
  ],
  groups: {
    edge: 'Edge & API',
    checkout: 'Checkout Domain',
    fulfillment: 'Fulfillment Domain'
  },
  nodes: [
    { key: 'web', label: 'Storefront UI', kind: 'client', group: 'edge' },
    { key: 'gw', label: 'API Gateway', kind: 'gateway', group: 'edge' },
    { key: 'checkout-api', label: 'Checkout Service', kind: 'service', group: 'checkout', summary: 'Validates cart & writes outbox.' },
    { key: 'orders-db', label: 'Orders DB', kind: 'database', group: 'checkout', badges: ['Postgres 16'] },
    { key: 'nats', label: 'Order Events', kind: 'queue', group: 'checkout' },
    { key: 'fulfill-worker', label: 'Fulfillment Worker', kind: 'worker', group: 'fulfillment' },
    { key: 'stripe', label: 'Stripe API', kind: 'external' }
  ],
  edges: [
    { from: 'web', to: 'gw', via: 'HTTPS' },
    { from: 'gw', to: 'checkout-api', via: 'gRPC' },
    { from: 'checkout-api', to: 'stripe', via: 'authorize_payment' },
    { from: 'checkout-api', to: 'orders-db', via: 'TX write + outbox' },
    { from: 'checkout-api', to: 'nats', via: 'order.placed', async: true },
    { from: 'nats', to: 'fulfill-worker', via: 'consume', async: true }
  ],
  flows: [
    {
      id: 'place-order',
      title: 'Place Order Happy Path',
      trigger: 'POST /v1/orders',
      steps: [
        { from: 'web', to: 'gw', label: 'POST /v1/orders' },
        { from: 'gw', to: 'checkout-api', label: 'CreateOrder' },
        { from: 'checkout-api', to: 'stripe', kind: 'external' as const, label: 'Charge card', boundary: 'network' as const },
        { from: 'checkout-api', to: 'orders-db', label: 'INSERT order + outbox', boundary: 'transaction' as const },
        { from: 'checkout-api', to: 'nats', kind: 'enqueue' as const, label: 'Publish order.placed', boundary: 'process' as const },
        { from: 'nats', to: 'fulfill-worker', kind: 'consume' as const, label: 'Reserve shipment' }
      ]
    }
  ],
  states: [
    {
      owner: 'orders-db',
      field: 'order.status',
      initial: 'pending',
      values: ['pending', 'authorized', 'fulfilled', 'cancelled'],
      transitions: [
        { from: 'pending', to: 'authorized', event: 'payment_ok' },
        { from: 'authorized', to: 'fulfilled', event: 'shipment_dispatched' },
        { from: ['pending', 'authorized'], to: 'cancelled', event: 'cancel_requested' }
      ]
    }
  ]
};

describe('Phase 1: Authoring Compiler, Small-Graph Slice, Flow/Mermaid Fixes & Workspace', () => {
  it('compiles canopy.author.v1 deterministically with structural generation stability and auto-async flow linking', () => {
    const res = compileAuthoringDoc(CHECKOUT_DOC);
    expect(res.ok).toBe(true);
    expect(res.issues).toEqual([]);
    expect(res.warnings).toEqual([]);
    expect(res.graph).not.toBeNull();
    const g = res.graph!;

    // Ungrouped external gets External cluster (never unassigned)
    const stripe = g.nodes.find((n) => n.identifier === 'stripe')!;
    expect(stripe.layer).toBe('external');
    expect(stripe.memberships?.domainCluster).toBe('External');

    // Auto-async links on consume -> prior enqueue
    const consumeSpan = g.flows![0]!.spans.find((s) => s.kind === 'consume')!;
    const enqueueSpan = g.flows![0]!.spans.find((s) => s.kind === 'enqueue')!;
    expect(consumeSpan.links).toEqual([enqueueSpan.id]);

    // Shuffled node/edge order compiles to byte-identical graph + generation
    const shuffled = compileAuthoringDoc({
      ...CHECKOUT_DOC,
      nodes: [...CHECKOUT_DOC.nodes].reverse(),
      edges: [...CHECKOUT_DOC.edges].reverse()
    });
    expect(shuffled.ok).toBe(true);
    expect(shuffled.graph!.generation).toBe(g.generation);
    expect(JSON.stringify(shuffled.graph)).toBe(JSON.stringify(g));

    // Editing prose/annotations does NOT churn structural generation
    const proseEdited = compileAuthoringDoc({
      ...CHECKOUT_DOC,
      title: 'Updated Title',
      description: 'Updated description prose',
      annotations: [{ title: 'New note', target: 'gw', body: 'Extra context' }]
    });
    expect(proseEdited.ok).toBe(true);
    expect(proseEdited.graph!.generation).toBe(g.generation);
  });

  it('produces fuzzy suggestions for typos in node references', () => {
    const bad = compileAuthoringDoc({
      nodes: [{ key: 'nats', kind: 'queue' }, { key: 'worker', kind: 'worker' }],
      edges: [{ from: 'natz', to: 'worker', via: 'consume' }]
    });
    expect(bad.ok).toBe(false);
    expect(bad.issues.some((i) => i.message.includes('did you mean "nats"'))).toBe(true);
  });

  it('compiles canopy.diff.author.v1 against both shorthand graphs and Woods canonical graphs with cluster case warnings', () => {
    const base = compileAuthoringDoc(CHECKOUT_DOC);
    const diffRes = compileAuthoringDiff(
      {
        $schema: 'canopy.diff.author.v1',
        title: 'Add Inventory Cache',
        operations: [
          { op: 'add_node', key: 'inv-cache', label: 'Inventory Cache', kind: 'cache', group: 'Checkout Domain' },
          { op: 'add_edge', from: 'checkout-api', to: 'inv-cache', via: 'GET/SET' },
          { op: 'remove_edge', from: 'checkout-api', to: 'orders-db', via: 'TX write + outbox' },
          { op: 'add_note', target: 'inv-cache', text: 'TTL 30s' }
        ]
      },
      base.graph!,
      base.keyToNodeId
    );
    expect(diffRes.ok).toBe(true);
    expect(diffRes.diff!.baseGeneration).toBe(base.graph!.generation);
    const applied = applyDiff(base.graph!, diffRes.diff!);
    expect(applied.staleBase).toBe(false);
    expect(applied.hasConflicts).toBe(false);
    expect(applied.results.every((r) => r.status === 'applied')).toBe(true);

    // Against canonical Woods graph: preserves WOODS_MAP_ID_OPTIONS & catches case-mismatch cluster typos
    const woodsGraph = fromWoodsExport({
      generation: 'gen_woods_1',
      title: 'Woods Shipping',
      units: [
        { identifier: 'Shipping::Calculator', type: 'service', domain_cluster: 'Shipping' },
        { identifier: 'Cart::Shipment', type: 'model', domain_cluster: 'Shipping' }
      ],
      edges: [
        { from: 'Shipping::Calculator', from_type: 'service', to: 'Cart::Shipment', to_type: 'model', via: 'call' }
      ]
    });
    const woodsDiff = compileAuthoringDiff(
      {
        $schema: 'canopy.diff.author.v1',
        title: 'Extract RateCache',
        operations: [
          { op: 'add_node', identifier: 'Shipping::Rate<V2>', type: 'service', group: 'shipping' },
          { op: 'remove_edge', from: 'Shipping::Calculator', to: 'Cart::Shipment', via: 'call' },
          { op: 'add_edge', from: 'Shipping::Calculator', to: 'Shipping::Rate<V2>', via: 'lookup' }
        ]
      },
      woodsGraph
    );
    expect(woodsDiff.ok).toBe(true);
    // Uses ActiveSupport HTML-entity escaping for newly added rails-woods node/edge IDs
    const addNodeOp = woodsDiff.diff!.operations[0]!;
    if (addNodeOp.op === 'add_node') {
      expect(addNodeOp.node.id).toBe(canopyNodeId('Shipping::Rate<V2>', 'service', WOODS_MAP_ID_OPTIONS));
    }
    const addEdgeOp = woodsDiff.diff!.operations[2]!;
    if (addEdgeOp.op === 'add_edge') {
      expect(addEdgeOp.edge.id).toBe(
        canopyEdgeId(['Shipping::Calculator', 'service'], 'lookup', ['Shipping::Rate<V2>', 'service'], WOODS_MAP_ID_OPTIONS)
      );
    }
    // Warns on `"shipping"` vs `"Shipping"` case mismatch
    expect(woodsDiff.warnings.some((w) => w.message.includes('differs only in case'))).toBe(true);
  });

  it('sliceFull renders all real nodes and edges directly for small conceptual maps', () => {
    const g = compileAuthoringDoc(CHECKOUT_DOC).graph!;
    const idx = new GraphIndex(g);
    const full = idx.sliceFull();
    expect(full.viewKind).toBe('full');
    expect(full.nodes.length).toBe(7);
    expect(full.edges.length).toBe(6);
    expect(full.nodes.every((n) => !n.synthetic)).toBe(true);
  });

  it('distributes C4 kinds across Flow swimlanes, computes TX boxes, and prunes skipped-scenario actors', () => {
    const g = compileAuthoringDoc(CHECKOUT_DOC).graph!;
    const ev = evaluateFlow(g.flows![0]!);
    const lanes = layoutFlowLanes(ev, g);
    const laneNames = lanes.lanes.map((l) => l.title);
    expect(laneNames).toEqual(['HTTP', 'SERVICE', 'MODEL / TX', 'ASYNC JOBS', 'EXTERNAL']);
    expect(lanes.txBoxes.length).toBe(1);

    const seq = layoutFlowSequence(ev, g);
    expect(seq.txBoxes.length).toBe(1);

    // Multi-scenario actor pruning check
    const multiScenario = compileAuthoringDoc({
      nodes: [
        { key: 'ctrl', kind: 'controller' },
        { key: 'svc', kind: 'service' },
        { key: 'pathA', kind: 'service' },
        { key: 'pathB', kind: 'external' }
      ],
      flows: [
        {
          id: 'f1',
          title: 'Branching',
          scenarios: [
            { id: 'onlyA', label: 'Path A', conditions: { useB: false } },
            { id: 'both', label: 'Both', conditions: { useB: true } }
          ],
          spans: [
            { id: 's1', parentId: null, order: 1, from: 'ctrl', to: 'svc', kind: 'call', label: 'start', evidence: 'declared' },
            { id: 's2', parentId: 's1', order: 1, from: 'svc', to: 'pathA', kind: 'call', label: 'branch A', evidence: 'declared' },
            { id: 's3', parentId: 's1', order: 2, from: 'svc', to: 'pathB', kind: 'external', fragment: 'opt', condition: 'useB', label: 'branch B', evidence: 'declared' }
          ]
        }
      ]
    }).graph!;

    const evUnion = evaluateFlow(multiScenario.flows![0]!, null);
    const evOnlyA = evaluateFlow(multiScenario.flows![0]!, 'onlyA');
    expect(layoutFlowLanes(evUnion, multiScenario).nodes.length).toBe(4);
    expect(layoutFlowLanes(evOnlyA, multiScenario).nodes.length).toBe(3);
    expect(layoutFlowSequence(evUnion, multiScenario).actors.length).toBe(4);
    expect(layoutFlowSequence(evOnlyA, multiScenario).actors.length).toBe(3);
  });

  it('toMermaidSequence preserves hierarchical DFS order, emits rect/alt blocks, and escapes semicolons safely', () => {
    const g = compileAuthoringDoc({
      nodes: [
        { key: 'ctrl', label: 'CartsController', kind: 'controller' },
        { key: 'svc', label: 'Checkout#call', kind: 'service' },
        { key: 'db', label: 'Cart & Shipment', kind: 'database' },
        { key: 'ext', label: 'USPS API', kind: 'external' }
      ],
      flows: [
        {
          id: 'checkout',
          title: 'Checkout',
          spans: [
            { id: 'r1', parentId: null, order: 1, from: 'ctrl', to: 'svc', kind: 'call', label: '1. Checkout#call; init', evidence: 'declared' },
            { id: 'r1a', parentId: 'r1', order: 1, from: 'svc', to: 'ext', kind: 'external', label: '1a. prefetch -> API <v2>', evidence: 'declared' },
            { id: 'r2', parentId: null, order: 2, boundary: 'transaction', from: 'svc', to: 'db', kind: 'call', label: '2. OPEN TX; save & lock', evidence: 'declared' },
            { id: 'r2a', parentId: 'r2', order: 1, boundary: 'transaction', fragment: 'alt', condition: 'groupable?', from: 'db', to: 'ext', kind: 'external', label: '2a. HTTP INSIDE TX', evidence: 'declared' }
          ]
        }
      ]
    }).graph!;

    const res = toMermaidSequence(g.flows![0]!, g);
    expect(res.ok).toBe(true);
    const lines = res.mermaid.split('\n');
    const idx1 = lines.findIndex((l) => l.includes('1. Checkout#35;call#59; init'));
    const idx1a = lines.findIndex((l) => l.includes('1a. prefetch -#62; API #60;v2#62;'));
    const idx2 = lines.findIndex((l) => l.includes('2. OPEN TX#59; save #38; lock'));
    const idx2a = lines.findIndex((l) => l.includes('2a. HTTP INSIDE TX'));

    // Hierarchical order: r1 -> r1a -> r2 -> r2a (NOT flat order r1, r1a, r2a, r2!)
    expect(idx1).toBeGreaterThan(-1);
    expect(idx1a).toBeGreaterThan(idx1);
    expect(idx2).toBeGreaterThan(idx1a);
    expect(idx2a).toBeGreaterThan(idx2);

    // Emits rect for transaction and alt for branching fragment
    expect(res.mermaid).toContain('rect rgba(');
    expect(res.mermaid).toContain('alt groupable?');

    // Never emits raw HTML entities (&gt;, &lt;, &amp;) or unescaped bare semicolons
    expect(res.mermaid).not.toMatch(/&(amp|lt|gt);/);
    for (const line of lines) {
      if (line.includes('->>') || line.includes('--)')) {
        // Every `;` in a sequence message must belong to a `#NN;` entity
        const withoutEntities = line.replace(/#\d+;/g, '');
        expect(withoutEntities).not.toContain(';');
      }
    }
  });

  it('scans workspaces safely (including ConfigMap ..data symlinks), disambiguates canopy.json, and runs CLI commands', () => {
    const tmp = mkdtempSync(join(tmpdir(), 'canopy-p1-'));
    try {
      // Simulate K8s ConfigMap ..data symlink inside workspace
      const hiddenData = join(tmp, '..2026_12_10');
      mkdirSync(hiddenData);
      writeFileSync(join(hiddenData, 'checkout.canopy.json'), JSON.stringify(CHECKOUT_DOC, null, 2), 'utf8');
      symlinkSync(join(hiddenData, 'checkout.canopy.json'), join(tmp, 'checkout.canopy.json'));
      writeFileSync(
        join(tmp, 'checkout-cache.canopy.diff.json'),
        JSON.stringify({
          $schema: 'canopy.diff.author.v1',
          target: 'checkout.canopy.json',
          title: 'Cache proposal',
          operations: [{ op: 'add_node', key: 'redis', kind: 'cache', group: 'Checkout Domain' }]
        }),
        'utf8'
      );

      const scan = scanWorkspace(tmp);
      expect(scan.errors).toEqual([]);
      expect(scan.maps.length).toBe(1);
      expect(scan.diffs.length).toBe(1);
      expect(scan.maps[0]!.pairedDiffSlugs).toEqual([scan.diffs[0]!.slug]);

      // Misplaced graph in canopy.json produces helpful disambiguation error
      writeFileSync(join(tmp, 'canopy.json'), JSON.stringify({ nodes: [] }), 'utf8');
      const scanErr = scanWorkspace(tmp);
      expect(scanErr.errors.some((e) => e.relPath === 'canopy.json' && e.issues[0]!.message.includes('reserved for workspace manifests'))).toBe(true);
      rmSync(join(tmp, 'canopy.json'));

      // CLI end-to-end smoke: init, validate --json, compile, export mermaid sequence
      const cli = resolve(process.cwd(), 'scripts/canopy-cli.mjs');
      const initDir = join(tmp, 'starter');
      execFileSync(process.execPath, [cli, 'init', initDir], { stdio: 'pipe' });
      const valJson = JSON.parse(execFileSync(process.execPath, [cli, 'validate', initDir, '--json'], { encoding: 'utf8' }));
      expect(valJson.ok).toBe(true);
      expect(valJson.maps.length).toBe(1);

      const compiledRaw = execFileSync(process.execPath, [cli, 'compile', join(initDir, 'architecture.canopy.json')], { encoding: 'utf8' });
      const compiledGraph = JSON.parse(compiledRaw);
      expect(validateGraph(compiledGraph).valid).toBe(true);

      const seqMermaid = execFileSync(
        process.execPath,
        [cli, 'export', join(initDir, 'architecture.canopy.json'), '--format', 'mermaid', '--view', 'sequence'],
        { encoding: 'utf8' }
      );
      expect(seqMermaid).toContain('sequenceDiagram');
      expect(seqMermaid).toContain('rect rgba(');

      // Boolean flag before positional arg must NOT swallow positional path
      const valBefore = JSON.parse(execFileSync(process.execPath, [cli, 'validate', '--json', initDir], { encoding: 'utf8' }));
      expect(valBefore.ok).toBe(true);
      expect(valBefore.rootDir).toBe(initDir);
    } finally {
      rmSync(tmp, { recursive: true, force: true });
    }
  });

  it('hardens against slug traversal, symlink loops, malformed types, ambiguous refs, and missing scenario.conditions', () => {
    // 1. Non-string keys & ambiguous duplicate identifiers
    const badTypes = compileAuthoringDoc({
      nodes: [{ key: 123 as unknown as string, kind: 'service' }]
    });
    expect(badTypes.ok).toBe(false);

    const ambig = compileAuthoringDoc({
      nodes: [
        { identifier: 'User', kind: 'model' },
        { identifier: 'User', kind: 'controller' }
      ],
      edges: [{ from: 'User', to: 'User', via: 'call' }]
    });
    expect(ambig.ok).toBe(false);
    expect(ambig.issues.some((i) => i.message.includes('ambiguous node reference'))).toBe(true);

    // 2. Validator catches invalid span kind, non-string branch, and missing scenario.conditions without crashing evaluateFlow
    const badFlowGraph = compileAuthoringDoc({
      nodes: [{ key: 'a', kind: 'service' }, { key: 'b', kind: 'database' }],
      flows: [{
        id: 'f1',
        title: 'Bad Flow',
        scenarios: [{ id: 's1', label: 'No Conds', conditions: undefined as unknown as Record<string, boolean> }],
        spans: [{ id: 'sp1', parentId: null, order: 1, from: 'a', to: 'b', kind: 'alt' as 'call', branch: { bad: true } as unknown as string, condition: 'missing_cond', evidence: 'declared' }]
      }]
    });
    expect(badFlowGraph.ok).toBe(false);
    expect(badFlowGraph.issues.some((i) => i.path.endsWith('.kind'))).toBe(true);
    expect(badFlowGraph.issues.some((i) => i.path.endsWith('.branch'))).toBe(true);
    expect(badFlowGraph.issues.some((i) => i.path.endsWith('.conditions'))).toBe(true);

    // evaluateFlow stays crash-safe even if raw graph omits scenario.conditions
    const safeGraph = compileAuthoringDoc({
      nodes: [{ key: 'a', kind: 'service' }, { key: 'b', kind: 'database' }],
      flows: [{ id: 'f1', title: 'F', steps: [{ from: 'a', to: 'b', condition: 'flag' }] }]
    }).graph!;
    safeGraph.flows![0]!.scenarios = [{ id: 's1', label: 'S1', conditions: undefined as unknown as Record<string, boolean> }];
    expect(() => evaluateFlow(safeGraph.flows![0]!, 's1')).not.toThrow();

    // 3. Manifest slug traversal sanitization + symlink directory loop safety
    const tmp = mkdtempSync(join(tmpdir(), 'canopy-sec-'));
    try {
      writeFileSync(join(tmp, 'canopy.json'), JSON.stringify({
        $schema: 'canopy.workspace.v1',
        maps: [{ file: 'a.canopy.json', slug: '../../pwned/escape' }]
      }), 'utf8');
      writeFileSync(join(tmp, 'a.canopy.json'), JSON.stringify({
        $schema: 'canopy.author.v1',
        nodes: [{ key: 'a', kind: 'service' }]
      }), 'utf8');
      symlinkSync(tmp, join(tmp, 'loop'));
      const scan = scanWorkspace(tmp);
      expect(scan.maps.length).toBe(1);
      expect(scan.maps[0]!.slug).not.toContain('..');
      expect(scan.maps[0]!.slug).not.toContain('/');
    } finally {
      rmSync(tmp, { recursive: true, force: true });
    }
  });
});
