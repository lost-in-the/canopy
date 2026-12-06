import ELKApi from 'elkjs/lib/elk-api.js';
import { compareCodePoints } from '../core/ids.ts';
import type { ArchSliceV1 } from '../core/types.ts';
import { createSameOriginWorker } from './trusted-worker.ts';

const ELK = (ELKApi as any).default ?? ELKApi;
const SVG_NS = 'http://www.w3.org/2000/svg';
const LAYOUT_CACHE_LIMIT = 32;

export interface PositionedNode {
  id: string;
  x: number;
  y: number;
  width: number;
  height: number;
}

export interface PositionedEdge {
  id: string;
  source: string;
  target: string;
  points: Array<{ x: number; y: number }>;
  labelPos?: { x: number; y: number };
}

export interface LayoutResult {
  width: number;
  height: number;
  nodes: PositionedNode[];
  edges: PositionedEdge[];
  engine: 'elk-worker' | 'grid-fallback';
  layoutMs: number;
}

const ELK_OPTIONS: Record<string, string> = {
  'elk.algorithm': 'layered',
  'elk.direction': 'RIGHT',
  'elk.edgeRouting': 'ORTHOGONAL',
  'elk.randomSeed': '1',
  'elk.aspectRatio': '1.6',
  'elk.spacing.nodeNode': '40',
  'elk.spacing.edgeNode': '26',
  'elk.spacing.edgeEdge': '18',
  'elk.layered.spacing.nodeNodeBetweenLayers': '148',
  'elk.layered.spacing.edgeNodeBetweenLayers': '82',
  'elk.layered.spacing.edgeEdgeBetweenLayers': '18',
  'elk.layered.considerModelOrder.strategy': 'NODES_AND_EDGES',
  'elk.layered.crossingMinimization.forceNodeModelOrder': 'false',
  'elk.layered.wrapping.strategy': 'SINGLE_EDGE',
  'elk.layered.wrapping.cutting.strategy': 'MSD',
  'elk.padding': '[top=28,left=28,bottom=28,right=28]'
};

/**
 * Main-thread font measurement helper (post stylesheet load & `document.fonts.ready`).
 */
export class CardMeasurer {
  private svg: SVGSVGElement;
  private titleEl: SVGTextElement;
  private subEl: SVGTextElement;
  private cache = new Map<string, { width: number; height: number }>();

  constructor(hostRoot: ShadowRoot | HTMLElement) {
    this.svg = document.createElementNS(SVG_NS, 'svg');
    this.svg.setAttribute('class', 'measure-svg');
    this.svg.setAttribute('aria-hidden', 'true');
    this.titleEl = document.createElementNS(SVG_NS, 'text');
    this.titleEl.setAttribute('class', 't-title');
    this.subEl = document.createElementNS(SVG_NS, 'text');
    this.subEl.setAttribute('class', 't-sub');
    this.svg.append(this.titleEl, this.subEl);
    hostRoot.appendChild(this.svg);
  }

  invalidate(): void {
    this.cache.clear();
  }

  measure(label: string, sub: string, hasBadge: boolean): { width: number; height: number } {
    const key = `${label}\0${sub}\0${hasBadge ? '1' : '0'}`;
    const hit = this.cache.get(key);
    if (hit) return hit;

    this.titleEl.textContent = label;
    this.subEl.textContent = sub;
    const titleW = Math.ceil(this.titleEl.getComputedTextLength());
    const subW = sub ? Math.ceil(this.subEl.getComputedTextLength()) : 0;
    const size = {
      width: Math.max(156, Math.min(264, Math.max(titleW, subW) + 46)),
      height: hasBadge ? 88 : 68
    };
    this.cache.set(key, size);
    return size;
  }

  destroy(): void {
    this.svg.remove();
    this.cache.clear();
  }
}

export function deterministicGridFallback(
  measuredNodes: Array<{ id: string; width: number; height: number }>,
  edges: Array<{ id: string; source: string; target: string }>
): LayoutResult {
  const t0 = performance.now();
  const sorted = [...measuredNodes].sort((a, b) => compareCodePoints(a.id, b.id));
  const cols = Math.max(1, Math.ceil(Math.sqrt(sorted.length * 1.4)));
  const colW = 280;
  const rowH = 128;

  const posMap = new Map<string, PositionedNode>();
  const nodes: PositionedNode[] = sorted.map((n, idx) => {
    const col = idx % cols;
    const row = Math.floor(idx / cols);
    const pn: PositionedNode = {
      id: n.id,
      x: 28 + col * colW,
      y: 28 + row * rowH,
      width: n.width,
      height: n.height
    };
    posMap.set(n.id, pn);
    return pn;
  });

  const posEdges: PositionedEdge[] = [];
  for (const e of [...edges].sort((a, b) => compareCodePoints(a.id, b.id))) {
    const s = posMap.get(e.source);
    const t = posMap.get(e.target);
    if (!s || !t) continue;
    const sx = s.x + s.width;
    const sy = s.y + s.height / 2;
    const tx = t.x;
    const ty = t.y + t.height / 2;
    const midX = Math.round((sx + tx) / 2);
    posEdges.push({
      id: e.id,
      source: e.source,
      target: e.target,
      points: [{ x: sx, y: sy }, { x: midX, y: sy }, { x: midX, y: ty }, { x: tx, y: ty }]
    });
  }

  const maxX = Math.max(400, ...nodes.map((n) => n.x + n.width + 28));
  const maxY = Math.max(300, ...nodes.map((n) => n.y + n.height + 28));
  return {
    width: maxX,
    height: maxY,
    nodes,
    edges: posEdges,
    engine: 'grid-fallback',
    layoutMs: Number((performance.now() - t0).toFixed(2))
  };
}

/**
 * Deterministic balanced 2-wing star layout for high-degree unidirectional neighborhood hubs
 * (e.g. `Station Hub` with 16 incoming buckets -> 8 left wing + 8 right wing around centered hub).
 * Doubles initial fit-to-viewport scale (~0.32x -> ~0.68x) so cards stay immediately legible.
 */
function tryBalancedStarLayout(
  slice: ArchSliceV1,
  measured: Array<{ id: string; width: number; height: number }>
): LayoutResult | null {
  if (slice.viewKind !== 'neighborhood' || !slice.focusNodeId) return null;
  const focusId = slice.focusNodeId;
  const measureMap = new Map(measured.map((m) => [m.id, m]));
  const focusSize = measureMap.get(focusId);
  if (!focusSize) return null;

  // Verify 1-hop star around focusId with >= 8 leaves on a dominant direction and <= 3 on the opposite side
  // (e.g. Station Hub with 16 incoming buckets, or Organization with 22 incoming + 1 outgoing concern).
  const inEdges: typeof slice.edges = [];
  const outEdges: typeof slice.edges = [];
  for (const e of slice.edges) {
    if (e.target === focusId && e.source !== focusId) inEdges.push(e);
    else if (e.source === focusId && e.target !== focusId) outEdges.push(e);
    else return null; // Not a pure 1-hop star
  }
  const isIncoming = inEdges.length >= 8 && outEdges.length <= 3;
  const isOutgoing = !isIncoming && outEdges.length >= 8 && inEdges.length <= 3;
  if (!isIncoming && !isOutgoing) return null;

  const leaves = isIncoming ? inEdges : outEdges;
  const minorEdges = isIncoming ? outEdges : inEdges;

  const t0 = performance.now();
  const leafIdOf = (e: (typeof slice.edges)[number]) => (isIncoming ? e.source : e.target);
  const minorIdOf = (e: (typeof slice.edges)[number]) => (isIncoming ? e.target : e.source);
  const sortedLeaves = [...leaves].sort((a, b) => compareCodePoints(leafIdOf(a), leafIdOf(b)));

  // If the dominant side has exactly 2 semantic `via` groups of >= 3 edges each (e.g. code_reference x12 + belongs_to x10),
  // separate them cleanly into Left Wing and Right Wing so each wing forms its own unstacked confluent bus!
  const byVia = new Map<string, typeof sortedLeaves>();
  for (const e of sortedLeaves) {
    const k = e.via ?? '';
    let grp = byVia.get(k);
    if (!grp) { grp = []; byVia.set(k, grp); }
    grp.push(e);
  }
  const viaKeys = [...byVia.keys()].sort(compareCodePoints);
  let leftEdges: typeof sortedLeaves;
  let rightEdges: typeof sortedLeaves;
  if (viaKeys.length === 2 && (byVia.get(viaKeys[0]!)?.length ?? 0) >= 3 && (byVia.get(viaKeys[1]!)?.length ?? 0) >= 3) {
    leftEdges = byVia.get(viaKeys[0]!)!;
    rightEdges = byVia.get(viaKeys[1]!)!;
  } else {
    const half = Math.ceil(sortedLeaves.length / 2);
    leftEdges = sortedLeaves.slice(0, half);
    rightEdges = sortedLeaves.slice(half);
  }

  const leftMaxW = Math.max(...leftEdges.map((e) => measureMap.get(leafIdOf(e))?.width ?? 180));
  const rightMaxW = Math.max(...rightEdges.map((e) => measureMap.get(leafIdOf(e))?.width ?? 180));
  const sortedMinor = [...minorEdges].sort((a, b) => compareCodePoints(minorIdOf(a), minorIdOf(b)));
  const minorTotalW = sortedMinor.reduce((acc, e, i) => acc + (measureMap.get(minorIdOf(e))?.width ?? 180) + (i > 0 ? 18 : 0), 0);
  const centerColW = Math.max(focusSize.width, minorTotalW);
  const corridor = 186;
  const rowGap = 18;
  const padX = 28;
  const padY = 28;

  const leftColX = padX;
  const centerColX = padX + leftMaxW + corridor;
  const hubX = centerColX + Math.round((centerColW - focusSize.width) / 2);
  const rightColX = centerColX + centerColW + corridor;

  const posNodes: PositionedNode[] = [];
  const posMap = new Map<string, PositionedNode>();

  let ly = padY;
  for (const e of leftEdges) {
    const id = leafIdOf(e);
    const sz = measureMap.get(id) ?? { width: 180, height: 76 };
    const pn: PositionedNode = { id, x: leftColX + (leftMaxW - sz.width), y: ly, width: sz.width, height: sz.height };
    posNodes.push(pn);
    posMap.set(id, pn);
    ly += sz.height + rowGap;
  }

  let ry = padY;
  for (const e of rightEdges) {
    const id = leafIdOf(e);
    const sz = measureMap.get(id) ?? { width: 180, height: 76 };
    const pn: PositionedNode = { id, x: rightColX, y: ry, width: sz.width, height: sz.height };
    posNodes.push(pn);
    posMap.set(id, pn);
    ry += sz.height + rowGap;
  }

  const wingH = Math.max(ly, ry) - rowGap + padY;
  const minorGapY = 74;
  const minorMaxH = sortedMinor.length > 0
    ? Math.max(...sortedMinor.map((e) => measureMap.get(minorIdOf(e))?.height ?? 72))
    : 0;
  const hubY = sortedMinor.length > 0
    ? Math.max(padY, Math.round((wingH - focusSize.height - minorGapY - minorMaxH) / 2))
    : Math.round((wingH - focusSize.height) / 2);
  const hubNode: PositionedNode = { id: focusId, x: hubX, y: hubY, width: focusSize.width, height: focusSize.height };
  posNodes.push(hubNode);
  posMap.set(focusId, hubNode);

  let minorBottomY = hubY + focusSize.height;
  if (sortedMinor.length > 0) {
    let mx = centerColX + Math.round((centerColW - minorTotalW) / 2);
    const my = hubY + focusSize.height + minorGapY;
    for (const e of sortedMinor) {
      const id = minorIdOf(e);
      const sz = measureMap.get(id) ?? { width: 180, height: 72 };
      const pn: PositionedNode = { id, x: mx, y: my, width: sz.width, height: sz.height };
      posNodes.push(pn);
      posMap.set(id, pn);
      mx += sz.width + 18;
      minorBottomY = Math.max(minorBottomY, my + sz.height);
    }
  }
  const totalH = Math.max(wingH, minorBottomY + padY);

  const posEdges: PositionedEdge[] = [];
  const routeWing = (wing: typeof sortedLeaves, isRightWing: boolean) => {
    for (let i = 0; i < wing.length; i++) {
      const e = wing[i]!;
      const s = posMap.get(e.source);
      const t = posMap.get(e.target);
      if (!s || !t) continue;
      const leaf = isIncoming ? s : t;
      const hub = isIncoming ? t : s;
      const leafX = isRightWing ? leaf.x : leaf.x + leaf.width;
      const leafY = Math.round(leaf.y + leaf.height / 2);
      const hubPortX = isRightWing ? hub.x + hub.width : hub.x;
      const frac = wing.length === 1 ? 0.5 : i / (wing.length - 1);
      const hubPortY = Math.round(hub.y + 16 + (hub.height - 32) * frac);
      const bendX = isRightWing ? leafX - 48 : leafX + 48;
      const pts = isIncoming
        ? [{ x: leafX, y: leafY }, { x: bendX, y: leafY }, { x: bendX, y: hubPortY }, { x: hubPortX, y: hubPortY }]
        : [{ x: hubPortX, y: hubPortY }, { x: bendX, y: hubPortY }, { x: bendX, y: leafY }, { x: leafX, y: leafY }];
      posEdges.push({ id: e.id, source: e.source, target: e.target, points: pts });
    }
  };
  routeWing(leftEdges, false);
  routeWing(rightEdges, true);

  // Route minor-side edges cleanly vertically between hub bottom and minor cards top
  for (let i = 0; i < sortedMinor.length; i++) {
    const e = sortedMinor[i]!;
    const s = posMap.get(e.source);
    const t = posMap.get(e.target);
    if (!s || !t) continue;
    const minor = isIncoming ? t : s;
    const frac = sortedMinor.length === 1 ? 0.5 : (i + 1) / (sortedMinor.length + 1);
    const hx = Math.round(hubNode.x + hubNode.width * frac);
    const hy = hubNode.y + hubNode.height;
    const mx = Math.round(minor.x + minor.width / 2);
    const my = minor.y;
    const midY = Math.round((hy + my) / 2);
    const pts = isIncoming
      ? hx === mx
        ? [{ x: hx, y: hy }, { x: mx, y: my }]
        : [{ x: hx, y: hy }, { x: hx, y: midY }, { x: mx, y: midY }, { x: mx, y: my }]
      : hx === mx
        ? [{ x: mx, y: my }, { x: hx, y: hy }]
        : [{ x: mx, y: my }, { x: mx, y: midY }, { x: hx, y: midY }, { x: hx, y: hy }];
    posEdges.push({ id: e.id, source: e.source, target: e.target, points: pts });
  }

  return {
    width: rightColX + rightMaxW + padX,
    height: Math.max(360, totalH),
    nodes: posNodes,
    edges: posEdges,
    engine: 'elk-worker',
    layoutMs: Number((performance.now() - t0).toFixed(2))
  };
}

export class ElkLayoutClient {
  private workerUrl: string | null;
  private elk: any = null;
  private workerDisabled = false;
  private destroyed = false;
  private cache = new Map<string, LayoutResult>();
  private latestSeq = 0;

  constructor(workerUrl: string | null) {
    this.workerUrl = workerUrl;
  }

  setWorkerUrl(url: string | null): void {
    if (url === this.workerUrl) return;
    this.workerUrl = url;
    this.workerDisabled = false;
    this.resetWorker();
  }

  private resetWorker(): void {
    try { this.elk?.terminateWorker?.(); } catch {}
    this.elk = null;
  }

  private putCache(key: string, val: LayoutResult): void {
    if (this.cache.has(key)) this.cache.delete(key);
    this.cache.set(key, val);
    while (this.cache.size > LAYOUT_CACHE_LIMIT) {
      const oldest = this.cache.keys().next().value;
      if (oldest !== undefined) this.cache.delete(oldest);
      else break;
    }
  }

  private getElk(): any | null {
    if (this.destroyed || this.workerDisabled || !this.workerUrl || typeof Worker === 'undefined') return null;
    if (!this.elk) {
      try {
        const url = this.workerUrl;
        this.elk = new ELK({
          workerFactory: () => createSameOriginWorker(url)
        });
      } catch {
        this.workerDisabled = true;
        return null;
      }
    }
    return this.elk;
  }

  async layoutSlice(
    slice: ArchSliceV1,
    measured: Array<{ id: string; width: number; height: number }>
  ): Promise<LayoutResult | null> {
    if (this.destroyed) return null;
    const seq = ++this.latestSeq;

    // Key includes BOTH width and height plus edge endpoints (prevents stale badge-height reuse!)
    const cacheKey = [
      slice.generation,
      slice.viewKind,
      slice.groupingMode,
      slice.scopeContainerId ?? '',
      slice.focusNodeId ?? '',
      measured.map((m) => `${m.id}:${m.width}x${m.height}`).join(','),
      slice.edges.map((e) => `${e.id}:${e.source}>${e.target}`).join(',')
    ].join('|');

    const hit = this.cache.get(cacheKey);
    if (hit) {
      this.putCache(cacheKey, hit); // refresh LRU
      return hit;
    }

    const star = tryBalancedStarLayout(slice, measured);
    if (star) {
      this.putCache(cacheKey, star);
      return star;
    }

    const elk = this.getElk();
    if (!elk) {
      const fb = deterministicGridFallback(measured, slice.edges);
      this.putCache(cacheKey, fb);
      return fb;
    }

    const t0 = performance.now();
    const layoutOptions: Record<string, string> = {
      ...ELK_OPTIONS,
      ...(slice.viewKind === 'overview'
        ? {
            'elk.direction': 'DOWN',
            'elk.aspectRatio': '2.1',
            'elk.layered.wrapping.strategy': 'MULTI_EDGE',
            'elk.spacing.nodeNode': '26',
            'elk.layered.spacing.nodeNodeBetweenLayers': '68',
            'elk.layered.spacing.edgeNodeBetweenLayers': '42'
          }
        : slice.nodes.length <= 16
          ? {
              'elk.layered.wrapping.strategy': 'OFF',
              'elk.layered.spacing.nodeNodeBetweenLayers': '116',
              'elk.layered.spacing.edgeNodeBetweenLayers': '64'
            }
          : {})
    };
    const graph = {
      id: 'root',
      layoutOptions,
      children: [...measured].sort((a, b) => compareCodePoints(a.id, b.id)),
      edges: [...slice.edges]
        .sort((a, b) => compareCodePoints(a.id, b.id))
        .map((e) => ({ id: e.id, sources: [e.source], targets: [e.target] }))
    };

    let timer: ReturnType<typeof setTimeout> | null = null;
    try {
      const laidOut = await Promise.race([
        elk.layout(graph),
        new Promise((_, reject) => {
          timer = setTimeout(() => reject(new Error('ELK worker timeout')), 2500);
        })
      ]);
      if (timer !== null) clearTimeout(timer);

      if (this.destroyed || seq !== this.latestSeq) return null;

      const nodes: PositionedNode[] = (laidOut.children ?? []).map((c: any) => ({
        id: c.id,
        x: Math.round(c.x ?? 0),
        y: Math.round(c.y ?? 0),
        width: Math.round(c.width ?? 160),
        height: Math.round(c.height ?? 76)
      }));

      const edgeMeta = new Map(slice.edges.map((e) => [e.id, e]));
      const edges: PositionedEdge[] = [];
      for (const e of laidOut.edges ?? []) {
        const orig = edgeMeta.get(e.id);
        const sec = e.sections?.[0];
        if (!orig || !sec) continue;
        const l0 = e.labels?.[0];
        const labelPos = l0 && Number.isFinite(l0.x) && Number.isFinite(l0.y)
          ? { x: Math.round(l0.x + (l0.width ?? 0) / 2), y: Math.round(l0.y + (l0.height ?? 0) / 2) }
          : undefined;
        edges.push({
          id: e.id,
          source: orig.source,
          target: orig.target,
          points: [sec.startPoint, ...(sec.bendPoints ?? []), sec.endPoint].map((p: any) => ({
            x: Math.round(p.x),
            y: Math.round(p.y)
          })),
          ...(labelPos ? { labelPos } : {})
        });
      }

      const result: LayoutResult = {
        width: Math.max(480, Math.ceil(laidOut.width ?? 800)),
        height: Math.max(360, Math.ceil(laidOut.height ?? 500)),
        nodes,
        edges,
        engine: 'elk-worker',
        layoutMs: Number((performance.now() - t0).toFixed(2))
      };

      this.putCache(cacheKey, result);
      return result;
    } catch {
      if (timer !== null) clearTimeout(timer);
      // Only disable/terminate if this request is still current and owns this ELK instance!
      if (this.destroyed || seq !== this.latestSeq) return null;
      if (this.elk === elk) {
        this.workerDisabled = true;
        this.resetWorker();
      }
      const fb = deterministicGridFallback(measured, slice.edges);
      this.putCache(cacheKey, fb);
      return fb;
    }
  }

  destroy(): void {
    this.destroyed = true;
    this.latestSeq++;
    this.resetWorker();
    this.cache.clear();
  }
}
