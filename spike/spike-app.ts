import ELKApi from 'elkjs/lib/elk-api.js';

const ELK = (ELKApi as any).default ?? ELKApi;
const SVG_NS = 'http://www.w3.org/2000/svg';

interface CspViolation {
  violatedDirective: string;
  blockedURI: string;
  sourceFile: string;
}

const cspViolations: CspViolation[] = [];
document.addEventListener('securitypolicyviolation', (ev) => {
  cspViolations.push({
    violatedDirective: ev.violatedDirective,
    blockedURI: ev.blockedURI,
    sourceFile: ev.sourceFile
  });
});

const assetBase = document.documentElement.dataset.assetBase!;

const BASE_LAYOUT_OPTIONS: Record<string, string> = {
  'elk.algorithm': 'layered',
  'elk.direction': 'RIGHT',
  'elk.edgeRouting': 'ORTHOGONAL',
  'elk.randomSeed': '1',
  'elk.spacing.nodeNode': '28',
  'elk.layered.spacing.nodeNodeBetweenLayers': '52',
  'elk.layered.considerModelOrder.strategy': 'NODES_AND_EDGES',
  'elk.layered.crossingMinimization.forceNodeModelOrder': 'true',
  'elk.padding': '[top=40,left=18,bottom=18,right=18]'
};

function sortById<T extends { id: string }>(arr: T[]): T[] {
  return [...arr].sort((a, b) => a.id.localeCompare(b.id));
}

function createElkClient() {
  return new ELK({
    workerFactory: () => new Worker(`${assetBase}canopy-layout.worker.js`)
  });
}

async function runElkLayout(
  elk: any,
  opts: {
    mode: 'flat' | 'naive-compound' | 'per-container';
    nodes: any[];
    edges: Array<{ id: string; source: string; target: string }>;
    expandedContainerId?: string;
  }
) {
  const t0 = performance.now();

  if (opts.mode === 'per-container' && opts.expandedContainerId) {
    const target = opts.nodes.find((n) => n.id === opts.expandedContainerId);
    let innerLayout: any = null;
    if (target && target.children && target.children.length > 0) {
      const innerGraph = {
        id: target.id,
        layoutOptions: {
          ...BASE_LAYOUT_OPTIONS,
          'elk.aspectRatio': '1.6',
          'elk.layered.wrapping.strategy': 'SINGLE_EDGE',
          'elk.layered.wrapping.cutting.strategy': 'MSD'
        },
        children: sortById(target.children).map((c: any) => ({ id: c.id, width: c.width, height: c.height })),
        edges: sortById(target.edges ?? []).map((e: any) => ({ id: e.id, sources: [e.source], targets: [e.target] }))
      };
      innerLayout = await elk.layout(innerGraph);
    }

    const topGraph = {
      id: 'root',
      layoutOptions: { ...BASE_LAYOUT_OPTIONS },
      children: sortById(opts.nodes).map((n: any) => {
        if (n.id === opts.expandedContainerId && innerLayout) {
          return {
            id: n.id,
            width: Math.max(n.width, Math.ceil(innerLayout.width ?? n.width)),
            height: Math.max(n.height, Math.ceil(innerLayout.height ?? n.height))
          };
        }
        return { id: n.id, width: n.width, height: n.height };
      }),
      edges: sortById(opts.edges).map((e) => ({ id: e.id, sources: [e.source], targets: [e.target] }))
    };

    const outerLayout = await elk.layout(topGraph);
    if (innerLayout && outerLayout.children) {
      const container = outerLayout.children.find((c: any) => c.id === opts.expandedContainerId);
      if (container) {
        container.children = innerLayout.children;
        container.edges = innerLayout.edges;
      }
    }
    return { layoutMs: Number((performance.now() - t0).toFixed(2)), graph: outerLayout };
  }

  const toElkNode = (n: any): any => {
    const out: any = { id: n.id, width: n.width, height: n.height };
    if (n.children && n.children.length > 0) {
      out.layoutOptions = { ...BASE_LAYOUT_OPTIONS };
      out.children = sortById(n.children).map(toElkNode);
      out.edges = sortById(n.edges ?? []).map((e: any) => ({ id: e.id, sources: [e.source], targets: [e.target] }));
    }
    return out;
  };

  const graph = {
    id: 'root',
    layoutOptions: {
      ...BASE_LAYOUT_OPTIONS,
      ...(opts.mode === 'naive-compound' ? { 'elk.hierarchyHandling': 'INCLUDE_CHILDREN' } : {})
    },
    children: sortById(opts.nodes).map(toElkNode),
    edges: sortById(opts.edges).map((e) => ({ id: e.id, sources: [e.source], targets: [e.target] }))
  };

  const laidOut = await elk.layout(graph);
  return { layoutMs: Number((performance.now() - t0).toFixed(2)), graph: laidOut };
}

function callWorker(worker: Worker, msg: Record<string, unknown>): Promise<any> {
  return new Promise((resolve, reject) => {
    const reqId = Math.floor(Math.random() * 1e9);
    const onMsg = (ev: MessageEvent) => {
      if (ev.data?.reqId !== reqId) return;
      worker.removeEventListener('message', onMsg);
      worker.removeEventListener('error', onErr);
      if (ev.data.ok) resolve(ev.data.result);
      else reject(new Error(ev.data.error));
    };
    const onErr = (err: ErrorEvent) => {
      worker.removeEventListener('message', onMsg);
      worker.removeEventListener('error', onErr);
      reject(new Error(err.message || 'Worker error'));
    };
    worker.addEventListener('message', onMsg);
    worker.addEventListener('error', onErr);
    worker.postMessage({ ...msg, reqId });
  });
}

class CardMeasurer {
  private svg: SVGSVGElement;
  private textEl: SVGTextElement;
  private cache = new Map<string, { width: number; height: number }>();

  constructor() {
    this.svg = document.createElementNS(SVG_NS, 'svg');
    this.svg.setAttribute('id', 'measure-svg');
    this.textEl = document.createElementNS(SVG_NS, 'text');
    this.textEl.setAttribute('class', 'canopy-title');
    this.svg.appendChild(this.textEl);
    document.body.appendChild(this.svg);
  }

  measure(label: string, kind: string, zoomLevel = 1): { width: number; height: number } {
    const key = `${zoomLevel}|${kind}|${label}`;
    const hit = this.cache.get(key);
    if (hit) return hit;

    this.textEl.textContent = label;
    const textWidth = Math.ceil(this.textEl.getComputedTextLength());
    const size = {
      width: Math.max(132, Math.min(260, textWidth + 54)),
      height: zoomLevel === 1 ? 76 : 64
    };
    this.cache.set(key, size);
    return size;
  }

  get cacheSize(): number {
    return this.cache.size;
  }
}

function makeSyntheticCompoundGraph(totalNodes: number, measurer: CardMeasurer) {
  const clusterCount = totalNodes <= 20 ? 4 : totalNodes <= 80 ? 8 : 10;
  const perCluster = Math.floor(totalNodes / clusterCount);
  const nodes: any[] = [];
  const edges: Array<{ id: string; source: string; target: string }> = [];
  const flatIds: string[] = [];

  for (let c = 0; c < clusterCount; c++) {
    const children: any[] = [];
    const childEdges: Array<{ id: string; source: string; target: string }> = [];
    for (let i = 0; i < perCluster; i++) {
      const id = `n_${c}_${i}`;
      flatIds.push(id);
      const sz = measurer.measure(`Cluster${c}::Model${i}`, 'model', 2);
      children.push({ id, width: sz.width, height: sz.height });
      if (i > 0) childEdges.push({ id: `e_in_${c}_${i}`, source: `n_${c}_${i - 1}`, target: id });
      if (i > 2 && i % 3 === 0) childEdges.push({ id: `e_skip_${c}_${i}`, source: `n_${c}_${i - 3}`, target: id });
    }
    nodes.push({ id: `grp_${c}`, width: 180, height: 90, children, edges: childEdges });
  }

  for (let c = 0; c < clusterCount; c++) {
    const next = (c + 1) % clusterCount;
    edges.push({ id: `e_x_${c}_a`, source: `grp_${c}`, target: `grp_${next}` });
    if (c + 2 < clusterCount) edges.push({ id: `e_x_${c}_b`, source: `grp_${c}`, target: `grp_${c + 2}` });
  }
  return { nodes, edges, totalCards: flatIds.length };
}

function renderSvgScene(laidOut: any) {
  const stage = document.getElementById('stage') as unknown as SVGSVGElement;
  stage.innerHTML = '';
  const rootG = document.createElementNS(SVG_NS, 'g');
  rootG.setAttribute('transform', 'translate(16, 16)');

  for (const edge of laidOut.edges ?? []) {
    for (const sec of edge.sections ?? []) {
      const pts = [sec.startPoint, ...(sec.bendPoints ?? []), sec.endPoint];
      const d = pts.map((p: any, i: number) => `${i === 0 ? 'M' : 'L'} ${p.x} ${p.y}`).join(' ');
      const path = document.createElementNS(SVG_NS, 'path');
      path.setAttribute('d', d);
      path.setAttribute('class', 'canopy-edge');
      rootG.appendChild(path);
    }
  }

  for (const child of laidOut.children ?? []) {
    const g = document.createElementNS(SVG_NS, 'g');
    g.setAttribute('transform', `translate(${child.x ?? 0}, ${child.y ?? 0})`);
    // CSSOM setProperty under strict CSP (must produce 0 CSP violations!)
    g.style.setProperty('--card-accent', '#7EB1D4');

    const rect = document.createElementNS(SVG_NS, 'rect');
    rect.setAttribute('x', '0');
    rect.setAttribute('y', '0');
    rect.setAttribute('width', String(child.width));
    rect.setAttribute('height', String(child.height));
    rect.setAttribute('rx', '8');
    rect.setAttribute('class', 'canopy-card');
    g.appendChild(rect);

    const txt = document.createElementNS(SVG_NS, 'text');
    txt.setAttribute('x', '12');
    txt.setAttribute('y', '26');
    txt.setAttribute('class', 'canopy-title');
    txt.textContent = child.id;
    g.appendChild(txt);

    rootG.appendChild(g);
  }
  stage.appendChild(rootG);
}

async function testDataUriPngExport(): Promise<{ pngBytes: number; width: number; height: number }> {
  const stage = document.getElementById('stage') as unknown as SVGSVGElement;
  const clone = stage.cloneNode(true) as SVGSVGElement;
  clone.setAttribute('xmlns', SVG_NS);
  clone.setAttribute('width', '1000');
  clone.setAttribute('height', '640');

  const xml = new XMLSerializer().serializeToString(clone);
  const dataUrl = 'data:image/svg+xml;charset=utf-8,' + encodeURIComponent(xml);

  const img = new Image();
  await new Promise<void>((resolve, reject) => {
    img.onload = () => resolve();
    img.onerror = () => reject(new Error('Failed to load SVG data: URI into Image'));
    img.src = dataUrl;
  });

  const canvas = document.createElement('canvas');
  canvas.width = 1000;
  canvas.height = 640;
  const ctx = canvas.getContext('2d')!;
  ctx.fillStyle = '#1B1A1F';
  ctx.fillRect(0, 0, canvas.width, canvas.height);
  ctx.drawImage(img, 0, 0);

  const pngDataUrl = canvas.toDataURL('image/png');
  const base64 = pngDataUrl.split(',')[1] ?? '';
  const pngBytes = Math.floor((base64.length * 3) / 4);
  return { pngBytes, width: canvas.width, height: canvas.height };
}

function measureSiblingStability(before: any, after: any, expandedId: string) {
  const beforeMap = new Map<string, { x: number; y: number }>();
  const afterMap = new Map<string, { x: number; y: number }>();
  for (const n of before.children ?? []) beforeMap.set(n.id, { x: n.x, y: n.y });
  for (const n of after.children ?? []) afterMap.set(n.id, { x: n.x, y: n.y });

  const bAnchor = beforeMap.get(expandedId)!;
  const aAnchor = afterMap.get(expandedId)!;
  const dxAnchor = aAnchor.x - bAnchor.x;
  const dyAnchor = aAnchor.y - bAnchor.y;

  const siblings = [...beforeMap.keys()].filter((id) => id !== expandedId);
  const displacements: number[] = [];

  for (const id of siblings) {
    const b = beforeMap.get(id)!;
    const a = afterMap.get(id)!;
    const relDx = (a.x - dxAnchor) - b.x;
    const relDy = (a.y - dyAnchor) - b.y;
    displacements.push(Math.hypot(relDx, relDy));
  }

  let totalPairs = 0;
  let orderPreserved = 0;
  for (let i = 0; i < siblings.length; i++) {
    for (let j = i + 1; j < siblings.length; j++) {
      const b1 = beforeMap.get(siblings[i]!)!;
      const b2 = beforeMap.get(siblings[j]!)!;
      const a1 = afterMap.get(siblings[i]!)!;
      const a2 = afterMap.get(siblings[j]!)!;
      totalPairs++;
      const sameX = (b1.x <= b2.x && a1.x <= a2.x) || (b1.x >= b2.x && a1.x >= a2.x);
      const sameY = (b1.y <= b2.y && a1.y <= a2.y) || (b1.y >= b2.y && a1.y >= a2.y);
      if (sameX && sameY) orderPreserved++;
    }
  }

  const meanPx = displacements.reduce((s, v) => s + v, 0) / Math.max(1, displacements.length);
  const maxPx = Math.max(0, ...displacements);
  return {
    siblingCount: siblings.length,
    meanAnchoredDisplacementPx: Number(meanPx.toFixed(1)),
    maxAnchoredDisplacementPx: Number(maxPx.toFixed(1)),
    relativeOrderPreservedPct: Number(((orderPreserved / Math.max(1, totalPairs)) * 100).toFixed(1))
  };
}

async function runAll() {
  await document.fonts.ready;
  const measurer = new CardMeasurer();

  const indexWorker = new Worker(`${assetBase}canopy-index.worker.js`, { type: 'module' });
  let elk = createElkClient();

  const indexStats = await callWorker(indexWorker, { action: 'init-12k', payload: { targetUnits: 10000 } });
  const l1Slice = await callWorker(indexWorker, { action: 'l1-slice', payload: { groupingMode: 'domainCluster', maxGroups: 14 } });
  const hubStats = await callWorker(indexWorker, { action: 'hub-summary', payload: { identifier: 'FieldStation' } });
  const expanded = await callWorker(indexWorker, { action: 'expanded-slice', payload: { cluster: 'Telemetry', childCount: 25 } });

  const tMeas = performance.now();
  const measuredL1 = l1Slice.nodes.map((n: any) => ({ id: n.id, ...measurer.measure(n.label, n.kind, 1) }));
  const measureMs = Number((performance.now() - tMeas).toFixed(2));

  // Determinism check
  const l1Run1 = await runElkLayout(elk, { mode: 'flat', nodes: measuredL1, edges: l1Slice.edges });
  const l1Run2 = await runElkLayout(elk, { mode: 'flat', nodes: measuredL1, edges: l1Slice.edges });
  let maxDeterminismDelta = 0;
  for (let i = 0; i < l1Run1.graph.children.length; i++) {
    const a = l1Run1.graph.children[i];
    const b = l1Run2.graph.children[i];
    maxDeterminismDelta = Math.max(maxDeterminismDelta, Math.abs(a.x - b.x), Math.abs(a.y - b.y));
  }

  renderSvgScene(l1Run1.graph);
  const pngExport = await testDataUriPngExport();

  // Expand/Collapse stability comparison
  const expandedNodes = measuredL1.map((n: any) => {
    if (n.id !== expanded.expandClusterId) return n;
    return {
      ...n,
      children: expanded.children.map((c: any) => ({ id: c.id, ...measurer.measure(c.label, c.kind, 2) })),
      edges: expanded.internalEdges
    };
  });

  const naiveRes = await runElkLayout(elk, { mode: 'naive-compound', nodes: expandedNodes, edges: l1Slice.edges });
  const perContainerRes = await runElkLayout(elk, {
    mode: 'per-container',
    nodes: expandedNodes,
    edges: l1Slice.edges,
    expandedContainerId: expanded.expandClusterId
  });

  const stabilityNaive = {
    layoutMs: naiveRes.layoutMs,
    ...measureSiblingStability(l1Run1.graph, naiveRes.graph, expanded.expandClusterId)
  };
  const stabilityPerContainer = {
    layoutMs: perContainerRes.layoutMs,
    expandedBox: (() => {
      const box = perContainerRes.graph.children.find((c: any) => c.id === expanded.expandClusterId);
      return { width: Math.round(box.width), height: Math.round(box.height) };
    })(),
    ...measureSiblingStability(l1Run1.graph, perContainerRes.graph, expanded.expandClusterId)
  };

  // Layout timing at 20, 80, 200 cards
  const benchmarks: Record<string, any> = {};
  for (const count of [20, 80, 200]) {
    const syn = makeSyntheticCompoundGraph(count, measurer);
    const timesCompound: number[] = [];
    const timesPerContainer: number[] = [];
    for (let r = 0; r < 3; r++) {
      const resA = await runElkLayout(elk, { mode: 'naive-compound', nodes: syn.nodes, edges: syn.edges });
      timesCompound.push(resA.layoutMs);
      const resB = await runElkLayout(elk, {
        mode: 'per-container',
        nodes: syn.nodes.map((n: any, idx: number) => idx === 0 ? n : { id: n.id, width: n.width, height: n.height }),
        edges: syn.edges,
        expandedContainerId: syn.nodes[0].id
      });
      timesPerContainer.push(resB.layoutMs);
    }
    timesCompound.sort((a, b) => a - b);
    timesPerContainer.sort((a, b) => a - b);
    benchmarks[`cards_${count}`] = {
      actualCards: syn.totalCards,
      compoundMedianMs: timesCompound[1],
      compoundMaxMs: timesCompound[2],
      singleExpandedMedianMs: timesPerContainer[1]
    };
  }

  // Worker cancel + respawn test
  const bigGraph = makeSyntheticCompoundGraph(200, measurer);
  const tCancel = performance.now();
  const inFlight = runElkLayout(elk, { mode: 'naive-compound', nodes: bigGraph.nodes, edges: bigGraph.edges }).catch(() => null);
  elk.terminateWorker();
  elk = createElkClient();
  const afterCancel = await runElkLayout(elk, { mode: 'flat', nodes: measuredL1, edges: l1Slice.edges });
  const cancelRoundTripMs = Number((performance.now() - tCancel).toFixed(2));
  void inFlight;

  let negativeControlBlocked = null;
  if (location.search.includes('neg=1')) {
    const beforeCount = cspViolations.length;
    try {
      const blob = new Blob(['console.log(1)'], { type: 'application/javascript' });
      new Worker(URL.createObjectURL(blob));
    } catch (_) {}
    await new Promise((r) => setTimeout(r, 120));
    negativeControlBlocked = cspViolations.length > beforeCount;
  }

  indexWorker.terminate();
  elk.terminateWorker();

  (window as any).__SPIKE_REPORT__ = {
    cspViolations,
    negativeControlBlocked,
    indexStats,
    l1SliceSummary: {
      nodes: l1Slice.nodes.length,
      edges: l1Slice.edges.length,
      totalBundles: l1Slice.totalBundles,
      sliceMs: l1Slice.sliceMs
    },
    hubStats,
    mainThreadMeasure: { measureMs, cachedEntries: measurer.cacheSize },
    determinismMaxDeltaPx: maxDeterminismDelta,
    pngExport,
    stability: {
      naiveCompound: stabilityNaive,
      perContainerTwoStage: stabilityPerContainer
    },
    benchmarks,
    cancelAndRespawnMs: cancelRoundTripMs,
    afterCancelLayoutMs: afterCancel.layoutMs
  };
  document.title = 'SPIKE_DONE';
}

runAll().catch((err) => {
  (window as any).__SPIKE_ERROR__ = err instanceof Error ? err.stack || err.message : String(err);
  document.title = 'SPIKE_ERROR';
});
