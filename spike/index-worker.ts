/// <reference lib="webworker" />
import { generateMonolithFixture, type MonolithFixture, type RawEdge, type RawUnit } from './fixture-12k.ts';

let fixture: MonolithFixture | null = null;
let unitById = new Map<string, RawUnit>();
let outEdges = new Map<string, RawEdge[]>();
let inEdges = new Map<string, RawEdge[]>();

function buildIndex(data: MonolithFixture) {
  const t0 = performance.now();
  fixture = data;
  unitById = new Map();
  outEdges = new Map();
  inEdges = new Map();

  for (const u of data.units) {
    unitById.set(u.id, u);
  }
  for (const e of data.edges) {
    let o = outEdges.get(e.source);
    if (!o) { o = []; outEdges.set(e.source, o); }
    o.push(e);

    let inc = inEdges.get(e.target);
    if (!inc) { inc = []; inEdges.set(e.target, inc); }
    inc.push(e);
  }
  return {
    generation: data.generation,
    unitCount: data.units.length,
    edgeCount: data.edges.length,
    indexMs: Number((performance.now() - t0).toFixed(2))
  };
}

function buildL1Slice(groupingMode: 'domainCluster' | 'packageName' | 'namespace' = 'domainCluster', maxGroups = 14) {
  if (!fixture) throw new Error('Index not loaded');
  const t0 = performance.now();

  const groupUnits = new Map<string, RawUnit[]>();
  for (const u of fixture.units) {
    const key = u[groupingMode];
    let list = groupUnits.get(key);
    if (!list) { list = []; groupUnits.set(key, list); }
    list.push(u);
  }

  // Rank groups by size, fold long tail into syn:tail
  const ranked = [...groupUnits.entries()].sort((a, b) => b[1].length - a[1].length || a[0].localeCompare(b[0]));
  const visibleGroups = ranked.slice(0, maxGroups);
  const foldedGroups = ranked.slice(maxGroups);
  const visibleGroupSet = new Set(visibleGroups.map(([k]) => k));

  const groupOfUnit = new Map<string, string>();
  for (const [key, list] of visibleGroups) {
    for (const u of list) groupOfUnit.set(u.id, `grp:${key}`);
  }
  for (const [, list] of foldedGroups) {
    for (const u of list) groupOfUnit.set(u.id, 'syn:tail');
  }

  // LCA edge bundling across groups
  const bundleCounts = new Map<string, { source: string; target: string; weight: number; asyncCount: number }>();
  for (const e of fixture.edges) {
    const sg = groupOfUnit.get(e.source);
    const tg = groupOfUnit.get(e.target);
    if (!sg || !tg || sg === tg) continue;
    if (sg === 'syn:tail' || tg === 'syn:tail') continue;
    const bKey = `${sg}->${tg}`;
    let b = bundleCounts.get(bKey);
    if (!b) {
      b = { source: sg, target: tg, weight: 0, asyncCount: 0 };
      bundleCounts.set(bKey, b);
    }
    b.weight++;
    if (e.async) b.asyncCount++;
  }

  const nodes = visibleGroups.map(([key, list]) => ({
    id: `grp:${key}`,
    label: key,
    kind: 'domain',
    unitCount: list.length
  }));
  if (foldedGroups.length > 0) {
    const foldedUnits = foldedGroups.reduce((acc, [, list]) => acc + list.length, 0);
    nodes.push({ id: 'syn:tail', label: `+${foldedGroups.length} folded`, kind: 'tail', unitCount: foldedUnits });
  }

  // Top primary bundled edges (budgeted to avoid hairline spaghetti)
  const allBundles = [...bundleCounts.values()].sort((a, b) => b.weight - a.weight || a.source.localeCompare(b.source));
  const edges = allBundles.slice(0, 32).map((b) => ({
    id: `syn:${b.source}->${b.target}`,
    source: b.source,
    target: b.target,
    weight: b.weight,
    async: b.asyncCount > b.weight / 2
  }));

  return {
    generation: fixture.generation,
    groupingMode,
    nodes,
    edges,
    totalBundles: allBundles.length,
    visibleGroupCount: visibleGroupSet.size,
    sliceMs: Number((performance.now() - t0).toFixed(2))
  };
}

function summarizeHub(identifier: string) {
  if (!fixture) throw new Error('Index not loaded');
  const t0 = performance.now();
  const hub = fixture.units.find((u) => u.identifier === identifier);
  if (!hub) throw new Error(`Hub ${identifier} not found`);

  const inc = inEdges.get(hub.id) ?? [];
  const out = outEdges.get(hub.id) ?? [];
  const buckets = new Map<string, { direction: 'in' | 'out'; via: string; packageName: string; count: number }>();

  for (const e of inc) {
    const peer = unitById.get(e.source);
    const pkg = peer?.packageName ?? 'unknown';
    const key = `in|${e.via}|${pkg}`;
    let b = buckets.get(key);
    if (!b) { b = { direction: 'in', via: e.via, packageName: pkg, count: 0 }; buckets.set(key, b); }
    b.count++;
  }
  for (const e of out) {
    const peer = unitById.get(e.target);
    const pkg = peer?.packageName ?? 'unknown';
    const key = `out|${e.via}|${pkg}`;
    let b = buckets.get(key);
    if (!b) { b = { direction: 'out', via: e.via, packageName: pkg, count: 0 }; buckets.set(key, b); }
    b.count++;
  }

  return {
    hubId: hub.id,
    identifier: hub.identifier,
    totalIn: inc.length,
    totalOut: out.length,
    groupedBuckets: buckets.size,
    topBuckets: [...buckets.values()].sort((a, b) => b.count - a.count).slice(0, 8),
    hubMs: Number((performance.now() - t0).toFixed(2))
  };
}

function buildExpandedSlice(expandCluster: string, childCount = 25) {
  if (!fixture) throw new Error('Index not loaded');
  const base = buildL1Slice('domainCluster', 14);
  const children = fixture.units
    .filter((u) => u.domainCluster === expandCluster)
    .slice(0, childCount)
    .map((u) => ({ id: u.id, label: u.identifier.split('::').pop() ?? u.identifier, kind: u.type }));
  const childSet = new Set(children.map((c) => c.id));
  const internalEdges = fixture.edges
    .filter((e) => childSet.has(e.source) && childSet.has(e.target))
    .slice(0, 40)
    .map((e) => ({ id: e.id, source: e.source, target: e.target }));

  // Ensure connected internal graph for realistic layout stress
  for (let i = 1; i < children.length; i++) {
    const src = children[i - 1]!.id;
    const tgt = children[i]!.id;
    if (!internalEdges.some((e) => e.source === src && e.target === tgt)) {
      internalEdges.push({ id: `syn:int:${i}`, source: src, target: tgt });
    }
  }

  return { base, expandClusterId: `grp:${expandCluster}`, children, internalEdges };
}

self.onmessage = (ev: MessageEvent) => {
  const { reqId, action, payload } = ev.data;
  try {
    if (action === 'init-12k') {
      const tGen = performance.now();
      const data = generateMonolithFixture(payload?.targetUnits ?? 10000);
      const genMs = Number((performance.now() - tGen).toFixed(2));
      const res = buildIndex(data);
      self.postMessage({ reqId, ok: true, result: { ...res, genMs } });
    } else if (action === 'l1-slice') {
      self.postMessage({ reqId, ok: true, result: buildL1Slice(payload?.groupingMode, payload?.maxGroups) });
    } else if (action === 'hub-summary') {
      self.postMessage({ reqId, ok: true, result: summarizeHub(payload?.identifier ?? 'FieldStation') });
    } else if (action === 'expanded-slice') {
      self.postMessage({ reqId, ok: true, result: buildExpandedSlice(payload?.cluster ?? 'Telemetry', payload?.childCount ?? 25) });
    } else {
      throw new Error(`Unknown action: ${action}`);
    }
  } catch (err) {
    self.postMessage({ reqId, ok: false, error: err instanceof Error ? err.message : String(err) });
  }
};
