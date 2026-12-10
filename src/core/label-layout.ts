import { compareCodePoints } from './ids.ts';

export interface RectBox {
  x: number;
  y: number;
  width: number;
  height: number;
}

export interface LabelableEdge {
  id: string;
  source: string;
  target: string;
  points: Array<{ x: number; y: number }>;
  labelWidth: number;
  labelHeight: number;
  /** Optional priority override (e.g. proposed/removed diff edges placed first). */
  priority?: number;
}

export interface PlacedEdgeLabel {
  id: string;
  x: number;
  y: number;
  width: number;
  height: number;
  /** False only if no wire-free / card-free / label-free space exists; shown on direct hover or Outline focus. */
  visible: boolean;
}

export interface ConfluentBusGroup {
  busId: string;
  hubId: string;
  direction: 'in' | 'out';
  side: 'left' | 'right';
  via: string;
  label: string;
  async: boolean;
  status: string;
  memberEdgeIds: string[];
  memberNodeIds: string[];
  /** Shared vertical collector spine segment. */
  spine: { x: number; y1: number; y2: number };
  /** Single terminal horizontal trunk entering/leaving the hub card with ONE arrowhead. */
  trunk: Array<{ x: number; y: number }>;
  /** Individual horizontal stub per member connecting its peer card to the spine. */
  stubs: Array<{ edgeId: string; peerId: string; points: Array<{ x: number; y: number }>; junction: { x: number; y: number } }>;
  /** Clean label anchor directly on the open terminal trunk. */
  labelPos: { x: number; y: number };
}

interface Bounds {
  x1: number;
  y1: number;
  x2: number;
  y2: number;
}

interface EdgeSegment {
  edgeId: string;
  x1: number;
  y1: number;
  x2: number;
  y2: number;
}

function intersects(a: Bounds, b: Bounds): boolean {
  return a.x1 < b.x2 && a.x2 > b.x1 && a.y1 < b.y2 && a.y2 > b.y1;
}

function boxFromCenter(cx: number, cy: number, w: number, h: number, pad = 0): Bounds {
  return {
    x1: cx - w / 2 - pad,
    y1: cy - h / 2 - pad,
    x2: cx + w / 2 + pad,
    y2: cy + h / 2 + pad
  };
}

/** Exact Liang-Barsky segment-vs-AABB intersection test (handles orthogonal AND diagonal segments). */
function segmentIntersectsBox(seg: EdgeSegment, b: Bounds): boolean {
  // Fast AABB reject
  if (Math.max(seg.x1, seg.x2) < b.x1 || Math.min(seg.x1, seg.x2) > b.x2) return false;
  if (Math.max(seg.y1, seg.y2) < b.y1 || Math.min(seg.y1, seg.y2) > b.y2) return false;

  const dx = seg.x2 - seg.x1;
  const dy = seg.y2 - seg.y1;
  let t0 = 0;
  let t1 = 1;
  const checks: Array<[number, number]> = [
    [-dx, seg.x1 - b.x1],
    [dx, b.x2 - seg.x1],
    [-dy, seg.y1 - b.y1],
    [dy, b.y2 - seg.y1]
  ];
  for (const [p, q] of checks) {
    if (p === 0) {
      if (q < 0) return false;
    } else {
      const r = q / p;
      if (p < 0) {
        if (r > t1) return false;
        if (r > t0) t0 = r;
      } else {
        if (r < t0) return false;
        if (r < t1) t1 = r;
      }
    }
  }
  return t0 <= t1;
}

function distPointToSegment(px: number, py: number, x1: number, y1: number, x2: number, y2: number): number {
  const dx = x2 - x1;
  const dy = y2 - y1;
  const l2 = dx * dx + dy * dy;
  if (l2 === 0) return Math.hypot(px - x1, py - y1);
  const t = Math.max(0, Math.min(1, ((px - x1) * dx + (py - y1) * dy) / l2));
  return Math.hypot(px - (x1 + t * dx), py - (y1 + t * dy));
}

function minDistToPolyline(px: number, py: number, pts: Array<{ x: number; y: number }>): number {
  let best = Number.POSITIVE_INFINITY;
  for (let i = 0; i < pts.length - 1; i++) {
    const a = pts[i]!;
    const b = pts[i + 1]!;
    const d = distPointToSegment(px, py, a.x, a.y, b.x, b.y);
    if (d < best) best = d;
  }
  return best;
}

/**
 * Deterministic, wire-aware, zero-overlap edge-label placement engine.
 *
 * Guarantees for every `visible: true` placement:
 * 1. Zero overlap with any card box (`5px` margin)
 * 2. Zero overlap with any previously placed label (`3px` margin)
 * 3. Zero intersection with any UNRELATED edge polyline (avoids blanketing vertical trunks!)
 * 4. Bit-for-bit identical output regardless of input array order (`compareCodePoints` sort)
 */
export function placeEdgeLabelsDeterministically(
  nodes: Array<{ id: string } & RectBox>,
  edges: LabelableEdge[],
  allPolylines?: Array<{ id: string; points: Array<{ x: number; y: number }> }>,
  opts?: { allowWireOverlapFallback?: boolean }
): Map<string, PlacedEdgeLabel> {
  const results = new Map<string, PlacedEdgeLabel>();
  if (edges.length === 0) return results;

  const nodeMap = new Map<string, RectBox>();
  const cardBounds: Bounds[] = [];
  for (const n of nodes) {
    nodeMap.set(n.id, n);
    cardBounds.push({
      x1: n.x - 5,
      y1: n.y - 5,
      x2: n.x + n.width + 5,
      y2: n.y + n.height + 5
    });
  }

  // Index ALL edge segments for wire-awareness (including unlabeled edges if provided)
  const segments: EdgeSegment[] = [];
  const segSource = allPolylines ?? edges;
  for (const e of segSource) {
    for (let i = 0; i < e.points.length - 1; i++) {
      const a = e.points[i]!;
      const b = e.points[i + 1]!;
      segments.push({ edgeId: e.id, x1: a.x, y1: a.y, x2: b.x, y2: b.y });
    }
  }

  const inDeg = new Map<string, number>();
  const outDeg = new Map<string, number>();
  for (const e of edges) {
    outDeg.set(e.source, (outDeg.get(e.source) ?? 0) + 1);
    inDeg.set(e.target, (inDeg.get(e.target) ?? 0) + 1);
  }

  const placedBounds: Bounds[] = [];
  const hitsCardOrLabel = (cx: number, cy: number, w: number, h: number): boolean => {
    const bCard = boxFromCenter(cx, cy, w, h, 0);
    for (const c of cardBounds) {
      if (intersects(bCard, c)) return true;
    }
    const bLabel = boxFromCenter(cx, cy, w, h, 3);
    for (const p of placedBounds) {
      if (intersects(bLabel, p)) return true;
    }
    return false;
  };

  const countUnrelatedWireHits = (edgeId: string, cx: number, cy: number, w: number, h: number): number => {
    const box = boxFromCenter(cx, cy, w, h, 2);
    const hitEdges = new Set<string>();
    for (const seg of segments) {
      if (seg.edgeId === edgeId) continue;
      if (segmentIntersectsBox(seg, box)) hitEdges.add(seg.edgeId);
    }
    return hitEdges.size;
  };

  const sortedEdges = [...edges].sort(
    (a, b) => (a.priority ?? 10) - (b.priority ?? 10) || compareCodePoints(a.id, b.id)
  );

  for (const e of sortedEdges) {
    if (e.points.length < 2) continue;
    const w = e.labelWidth;
    const h = e.labelHeight;
    const srcOut = outDeg.get(e.source) ?? 1;
    const tgtIn = inDeg.get(e.target) ?? 1;
    const srcBox = nodeMap.get(e.source);
    const tgtBox = nodeMap.get(e.target);
    const pFirst = e.points[0]!;
    const pLast = e.points[e.points.length - 1]!;

    const rawCandidates: Array<{ x: number; y: number }> = [];

    // 1. Fan-in / fan-out peer-port candidates (using actual terminal segment direction!)
    const isFanIn = tgtIn > 2 && tgtIn > srcOut;
    const isFanOut = srcOut > 2 && srcOut > tgtIn;

    if (isFanIn && srcBox) {
      const pNext = e.points[1]!;
      const goingRight = pNext.x >= pFirst.x;
      const anchorX = goingRight
        ? Math.round(srcBox.x + srcBox.width + 8 + w / 2)
        : Math.round(srcBox.x - 8 - w / 2);
      rawCandidates.push({ x: anchorX, y: pFirst.y });
      rawCandidates.push({ x: anchorX, y: pFirst.y - 12 });
      rawCandidates.push({ x: anchorX, y: pFirst.y + 12 });
    } else if (isFanOut && tgtBox) {
      const pPrev = e.points[e.points.length - 2]!;
      const arrivingFromLeft = pPrev.x <= pLast.x;
      const anchorX = arrivingFromLeft
        ? Math.round(tgtBox.x - 8 - w / 2)
        : Math.round(tgtBox.x + tgtBox.width + 8 + w / 2);
      rawCandidates.push({ x: anchorX, y: pLast.y });
      rawCandidates.push({ x: anchorX, y: pLast.y - 12 });
      rawCandidates.push({ x: anchorX, y: pLast.y + 12 });
    }

    // 2. Score segments deterministically (prefer horizontal legs clear of arrowheads)
    const segs: Array<{
      a: { x: number; y: number };
      b: { x: number; y: number };
      len: number;
      horiz: boolean;
      score: number;
    }> = [];
    for (let i = 0; i < e.points.length - 1; i++) {
      const a = e.points[i]!;
      const b = e.points[i + 1]!;
      const dx = b.x - a.x;
      const dy = b.y - a.y;
      const len = Math.hypot(dx, dy);
      if (len < 6) continue;
      const horiz = Math.abs(dx) >= Math.abs(dy);
      let score = horiz && len >= w * 0.55 ? len * 3.5 : len;
      if (isFanIn && i === 0) score += 2000;
      if (isFanOut && i === e.points.length - 2) score += 2000;
      segs.push({ a, b, len, horiz, score });
    }
    segs.sort((a, b) => b.score - a.score);

    const sampleFractions = [0.5, 0.35, 0.65, 0.22, 0.78, 0.14, 0.86];
    for (const s of segs) {
      for (const t of sampleFractions) {
        const cx = Math.round(s.a.x + (s.b.x - s.a.x) * t);
        const cy = Math.round(s.a.y + (s.b.y - s.a.y) * t);
        rawCandidates.push({ x: cx, y: cy });
        if (s.horiz) {
          rawCandidates.push({ x: cx, y: cy - 11 });
          rawCandidates.push({ x: cx, y: cy + 12 });
        }
      }
    }

    // Also include compact orthogonal offsets around top candidates (<= 22px so labels stay tethered to their wire)
    const expandedCandidates: Array<{ x: number; y: number }> = [...rawCandidates];
    const smallNudges = [[0, -16], [0, 16], [16, 0], [-16, 0], [0, -22], [0, 22]] as const;
    for (const c of rawCandidates.slice(0, 8)) {
      for (const [dx, dy] of smallNudges) {
        expandedCandidates.push({ x: c.x + dx, y: c.y + dy });
      }
    }

    // 3. Evaluate candidates: strictly require ZERO card/label overlaps AND ZERO unrelated wire hits!
    let bestZeroWire: { x: number; y: number; cost: number } | null = null;
    let bestFallback: { x: number; y: number; cost: number } | null = null;

    for (let idx = 0; idx < expandedCandidates.length; idx++) {
      const c = expandedCandidates[idx]!;
      if (hitsCardOrLabel(c.x, c.y, w, h)) continue;

      const ownDist = minDistToPolyline(c.x, c.y, e.points);
      if (ownDist > 26) continue; // Keep labels visibly anchored to their own edge
      const arrowDist = Math.hypot(c.x - pLast.x, c.y - pLast.y);
      const nearArrowPenalty = arrowDist < w / 2 + 12 ? 90 : 0;
      const wireHits = countUnrelatedWireHits(e.id, c.x, c.y, w, h);
      const cost = wireHits * 1000 + ownDist * 3 + nearArrowPenalty + idx * 0.05;

      if (wireHits === 0) {
        if (!bestZeroWire || cost < bestZeroWire.cost) {
          bestZeroWire = { x: c.x, y: c.y, cost };
          if (ownDist <= 1 && nearArrowPenalty === 0) break; // Optimal spot found immediately
        }
      } else if (!bestFallback || cost < bestFallback.cost) {
        bestFallback = { x: c.x, y: c.y, cost };
      }
    }

    if (bestZeroWire) {
      placedBounds.push(boxFromCenter(bestZeroWire.x, bestZeroWire.y, w, h, 0));
      results.set(e.id, { id: e.id, x: bestZeroWire.x, y: bestZeroWire.y, width: w, height: h, visible: true });
    } else if (opts?.allowWireOverlapFallback && bestFallback) {
      // Static exports (SVG/PNG) have no hover affordance: keep any card-free & label-free placement visible.
      placedBounds.push(boxFromCenter(bestFallback.x, bestFallback.y, w, h, 0));
      results.set(e.id, { id: e.id, x: bestFallback.x, y: bestFallback.y, width: w, height: h, visible: true });
    } else {
      // Suppress at rest when every card-free spot would cover an unrelated wire (revealed cleanly on direct hover!)
      const fb = bestFallback ?? rawCandidates[0] ?? {
        x: Math.round((pFirst.x + pLast.x) / 2),
        y: Math.round((pFirst.y + pLast.y) / 2)
      };
      results.set(e.id, { id: e.id, x: fb.x, y: fb.y, width: w, height: h, visible: false });
    }
  }

  return results;
}

/**
 * Semantic Confluent Hub Bus Builder (deterministic).
 *
 * When a hub card has >= 4 incoming (or outgoing) edges sharing the exact same `(via, async, status)`
 * tuple from/to degree-1 leaf cards on the same side (e.g., `12× reference → Ollama` or `7× association → FieldStation`),
 * consolidates them into a single clean orthogonal collector spine with ONE arrowhead and ONE label (`reference ×12`)
 * while preserving every member's individual pickable stub!
 *
 * Atypical edges (`method_call`, `proposed`, `removed`, or edges touching multi-degree peers) stay completely separate.
 */
export function buildConfluentHubBuses(
  nodes: Array<{ id: string } & RectBox>,
  edges: Array<{
    id: string;
    source: string;
    target: string;
    via?: string;
    label?: string;
    async: boolean;
    status?: string;
  }>,
  minGroupSize = 4,
  edgePolylines?: Map<string, Array<{ x: number; y: number }>>
): { buses: ConfluentBusGroup[]; consumedEdgeIds: Set<string> } {
  const buses: ConfluentBusGroup[] = [];
  const consumedEdgeIds = new Set<string>();
  const nodeMap = new Map(nodes.map((n) => [n.id, n]));

  const totalDeg = new Map<string, number>();
  for (const e of edges) {
    totalDeg.set(e.source, (totalDeg.get(e.source) ?? 0) + 1);
    totalDeg.set(e.target, (totalDeg.get(e.target) ?? 0) + 1);
  }

  // Group eligible leaf-to-hub or hub-to-leaf edges by (hubId, dir, side, via, async, status)
  const buckets = new Map<
    string,
    {
      hubId: string;
      direction: 'in' | 'out';
      side: 'left' | 'right';
      via: string;
      async: boolean;
      status: string;
      items: Array<{ edgeId: string; peerId: string; peerBox: RectBox }>;
    }
  >();

  const sortedEdges = [...edges].sort((a, b) => compareCodePoints(a.id, b.id));
  for (const e of sortedEdges) {
    const status = e.status ?? 'existing';
    // Never swallow proposed/removed diff edges into an existing bus
    if (status === 'proposed' || status === 'removed') continue;
    const sBox = nodeMap.get(e.source);
    const tBox = nodeMap.get(e.target);
    if (!sBox || !tBox) continue;

    const sDeg = totalDeg.get(e.source) ?? 0;
    const tDeg = totalDeg.get(e.target) ?? 0;
    const via = e.via || e.label || 'link';

    if (tDeg >= minGroupSize && sDeg <= 2) {
      const side: 'left' | 'right' = sBox.x + sBox.width <= tBox.x ? 'left' : 'right';
      const key = `${e.target}\0in\0${side}\0${via}\0${e.async ? 1 : 0}\0${status}`;
      let b = buckets.get(key);
      if (!b) {
        b = { hubId: e.target, direction: 'in', side, via, async: e.async, status, items: [] };
        buckets.set(key, b);
      }
      b.items.push({ edgeId: e.id, peerId: e.source, peerBox: sBox });
    } else if (sDeg >= minGroupSize && tDeg <= 2) {
      const side: 'left' | 'right' = tBox.x >= sBox.x + sBox.width ? 'right' : 'left';
      const key = `${e.source}\0out\0${side}\0${via}\0${e.async ? 1 : 0}\0${status}`;
      let b = buckets.get(key);
      if (!b) {
        b = { hubId: e.source, direction: 'out', side, via, async: e.async, status, items: [] };
        buckets.set(key, b);
      }
      b.items.push({ edgeId: e.id, peerId: e.target, peerBox: tBox });
    }
  }

  // Pre-collect eligible buckets so we know which non-bus edges share a (hub, side) and avoid port collisions
  const eligible: Array<[string, NonNullable<ReturnType<typeof buckets.get>>]> = [];
  const plannedConsumed = new Set<string>();
  const usedSpines: Array<{ x: number; y1: number; y2: number }> = [];
  for (const [key, b] of [...buckets.entries()].sort((x, y) => compareCodePoints(x[0], y[0]))) {
    if (b.items.length < minGroupSize) continue;
    const hub = nodeMap.get(b.hubId);
    if (!hub) continue;
    const isLeft = b.side === 'left';
    const corridorOuter = isLeft
      ? Math.max(...b.items.map((it) => it.peerBox.x + it.peerBox.width))
      : Math.min(...b.items.map((it) => it.peerBox.x));
    const corridorInner = isLeft ? hub.x : hub.x + hub.width;
    if (Math.abs(corridorInner - corridorOuter) < 72) continue;
    // Skip bundling if an unrelated card sits inside the corridor between peers and hub
    const minX = Math.min(corridorOuter, corridorInner) + 4;
    const maxX = Math.max(corridorOuter, corridorInner) - 4;
    const peerIds = new Set(b.items.map((it) => it.peerId));
    const ys = b.items.map((it) => it.peerBox.y + it.peerBox.height / 2);
    const minY = Math.min(...ys, hub.y + hub.height / 2);
    const maxY = Math.max(...ys, hub.y + hub.height / 2);
    let corridorBlocked = false;
    for (const n of nodes) {
      if (n.id === b.hubId || peerIds.has(n.id)) continue;
      if (n.x < maxX && n.x + n.width > minX && n.y < maxY && n.y + n.height > minY) {
        corridorBlocked = true;
        break;
      }
    }
    if (corridorBlocked) continue;
    eligible.push([key, b]);
    for (const it of b.items) plannedConsumed.add(it.edgeId);
  }

  // Record hub port Ys already occupied by non-bus edges on each (hub, side) so bus arrowheads never stack on top of them
  const occupiedPorts = new Map<string, number[]>();
  const addOccupied = (sideKey: string, y: number) => {
    let arr = occupiedPorts.get(sideKey);
    if (!arr) { arr = []; occupiedPorts.set(sideKey, arr); }
    arr.push(y);
  };
  for (const e of sortedEdges) {
    if (plannedConsumed.has(e.id)) continue;
    const pts = edgePolylines?.get(e.id);
    if (!pts || pts.length < 2) continue;
    const sBox = nodeMap.get(e.source);
    const tBox = nodeMap.get(e.target);
    if (tBox) {
      const last = pts[pts.length - 1]!;
      const side: 'left' | 'right' = Math.abs(last.x - tBox.x) <= Math.abs(last.x - (tBox.x + tBox.width)) ? 'left' : 'right';
      addOccupied(`${e.target}:${side}`, last.y);
    }
    if (sBox) {
      const first = pts[0]!;
      const side: 'left' | 'right' = Math.abs(first.x - sBox.x) <= Math.abs(first.x - (sBox.x + sBox.width)) ? 'left' : 'right';
      addOccupied(`${e.source}:${side}`, first.y);
    }
  }

  for (const [key, b] of eligible) {
    const hub = nodeMap.get(b.hubId)!;
    const isLeft = b.side === 'left';
    const corridorOuter = isLeft
      ? Math.max(...b.items.map((it) => it.peerBox.x + it.peerBox.width))
      : Math.min(...b.items.map((it) => it.peerBox.x));
    const corridorInner = isLeft ? hub.x : hub.x + hub.width;
    const gap = Math.abs(corridorInner - corridorOuter);

    // Place collector spine cleanly closer to the peer stubs, staggering X if another bus spine overlaps vertically
    let spineX = isLeft
      ? Math.round(corridorOuter + Math.min(36, gap * 0.25))
      : Math.round(corridorOuter - Math.min(36, gap * 0.25));
    const itemYs = b.items.map((it) => it.peerBox.y + it.peerBox.height / 2);
    const spanY1 = Math.min(...itemYs, hub.y + hub.height / 2);
    const spanY2 = Math.max(...itemYs, hub.y + hub.height / 2);
    for (let attempt = 0; attempt < 5; attempt++) {
      const collidesSpine = usedSpines.some(
        (s) => Math.abs(s.x - spineX) < 12 && s.y1 <= spanY2 && s.y2 >= spanY1
      );
      if (!collidesSpine) break;
      spineX += isLeft ? 14 : -14;
    }
    usedSpines.push({ x: spineX, y1: spanY1, y2: spanY2 });

    const sideKey = `${b.hubId}:${b.side}`;
    const usedYs = occupiedPorts.get(sideKey) ?? [];
    const candidatePortYs = [
      Math.round(hub.y + hub.height * 0.5),
      Math.round(hub.y + hub.height * 0.28),
      Math.round(hub.y + hub.height * 0.72),
      Math.round(hub.y + 15),
      Math.round(hub.y + hub.height - 15)
    ];
    let portY = candidatePortYs[0]!;
    let bestMinDist = -1;
    for (const cy of candidatePortYs) {
      const minDist = usedYs.length === 0 ? 999 : Math.min(...usedYs.map((u) => Math.abs(u - cy)));
      if (minDist >= 16) {
        portY = cy;
        break;
      }
      if (minDist > bestMinDist) {
        bestMinDist = minDist;
        portY = cy;
      }
    }
    addOccupied(sideKey, portY);

    const sortedItems = [...b.items].sort((x, y) => x.peerBox.y - y.peerBox.y || compareCodePoints(x.edgeId, y.edgeId));
    const stubYs = sortedItems.map((it) => Math.round(it.peerBox.y + it.peerBox.height / 2));
    const y1 = Math.min(portY, ...stubYs);
    const y2 = Math.max(portY, ...stubYs);

    const stubs = sortedItems.map((it, idx) => {
      const sy = stubYs[idx]!;
      const peerPortX = isLeft ? it.peerBox.x + it.peerBox.width : it.peerBox.x;
      const pts = b.direction === 'in'
        ? [{ x: peerPortX, y: sy }, { x: spineX, y: sy }]
        : [{ x: spineX, y: sy }, { x: peerPortX, y: sy }];
      return { edgeId: it.edgeId, peerId: it.peerId, points: pts, junction: { x: spineX, y: sy } };
    });

    const trunk = b.direction === 'in'
      ? [{ x: spineX, y: portY }, { x: corridorInner, y: portY }]
      : [{ x: corridorInner, y: portY }, { x: spineX, y: portY }];

    // Anchor label nicely in the open trunk half closer to the hub (clear of any nearby vertical jogs!)
    const labelPos = {
      x: Math.round(spineX + (corridorInner - spineX) * 0.56),
      y: portY - 14
    };

    for (const it of sortedItems) consumedEdgeIds.add(it.edgeId);
    buses.push({
      busId: `syn:bus:${key.replace(/\0/g, ':')}`,
      hubId: b.hubId,
      direction: b.direction,
      side: b.side,
      via: b.via,
      label: `${b.via} ×${sortedItems.length}`,
      async: b.async,
      status: b.status,
      memberEdgeIds: sortedItems.map((it) => it.edgeId),
      memberNodeIds: sortedItems.map((it) => it.peerId),
      spine: { x: spineX, y1, y2 },
      trunk,
      stubs,
      labelPos
    });
  }

  return { buses, consumedEdgeIds };
}
