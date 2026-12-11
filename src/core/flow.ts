import { compareCodePoints } from './ids.ts';
import type { ArchFlow, ArchGraphV1, ArchNode, ArchStateMachine, ClaimReceipt, EvidenceKind, FlowSpan } from './types.ts';

export type SpanEvalStatus = 'completed' | 'active' | 'pending' | 'skipped';

export interface FlowWave {
  index: number;
  label: string;
  spans: FlowSpan[];
  isFork: boolean;
  isAsyncWave: boolean;
  hasTransactionBoundary: boolean;
  forkFromNodeId?: string;
}

export interface EvaluatedFlow {
  flow: ArchFlow;
  scenarioId: string | null;
  scenarioLabel: string;
  isPossibleUnion: boolean;
  waves: FlowWave[];
  skippedSpanIds: Set<string>;
}

export interface LaneLayoutNode {
  id: string;
  label: string;
  kind: string;
  lane: string;
  sub: string;
  x: number;
  y: number;
  width: number;
  height: number;
  branch?: string;
}

export interface LaneLayoutEdge {
  spanId: string;
  from: string;
  to: string;
  label: string;
  kind: FlowSpan['kind'];
  async: boolean;
  boundary?: FlowSpan['boundary'];
  triggerPhase?: string;
  branch?: string;
  condition?: string;
  evidence: EvidenceKind;
  attributes?: FlowSpan['attributes'];
  receipt?: ClaimReceipt;
  waveIndex: number;
  points: Array<{ x: number; y: number }>;
  labelPos: { x: number; y: number };
}

export interface TransactionBoundaryBox {
  x: number;
  y: number;
  width: number;
  height: number;
  label: string;
  spanIds: string[];
  /** Explicit epistemic scope note (layout bounds of transaction-tagged spans, not a runtime proof). */
  scopeNote: string;
}

export interface LanesLayout {
  width: number;
  height: number;
  lanes: Array<{ id: string; title: string; x: number; y: number; width: number; height: number }>;
  nodes: LaneLayoutNode[];
  edges: LaneLayoutEdge[];
  forks: Array<{ x: number; y: number; waveIndex: number; branchCount: number }>;
  txBoxes: TransactionBoundaryBox[];
}

export interface SequenceLayout {
  width: number;
  height: number;
  actors: Array<{ id: string; label: string; kind: string; x: number; width: number; topY: number; bottomY: number }>;
  messages: Array<{
    spanId: string;
    seq: number;
    fromX: number;
    toX: number;
    y: number;
    label: string;
    kind: FlowSpan['kind'];
    async: boolean;
    boundary?: FlowSpan['boundary'];
    triggerPhase?: string;
    evidence: EvidenceKind;
    fragment?: string;
    condition?: string;
    repeat?: string;
    attributes?: FlowSpan['attributes'];
    receipt?: ClaimReceipt;
    skipped: boolean;
  }>;
  txBoxes: TransactionBoundaryBox[];
}

export interface StateLayout {
  width: number;
  height: number;
  ownerLabel: string;
  field: string;
  transitionsKnown: boolean;
  states: Array<{ id: string; label: string; isInitial: boolean; x: number; y: number; width: number; height: number }>;
  transitions: Array<{
    id: string;
    from: string;
    to: string;
    event: string;
    guardText: string;
    sideEffectText: string;
    points: Array<{ x: number; y: number }>;
    labelPos: { x: number; y: number };
  }>;
}

const DEFAULT_LANE_ORDER = ['HTTP', 'SERVICE', 'MODEL / TX', 'ASYNC JOBS', 'EXTERNAL'];

function inferLane(node: ArchNode | undefined): string {
  if (node?.layer) return node.layer.toUpperCase();
  switch (node?.type) {
    case 'controller':
    case 'route':
    case 'graphql':
    case 'middleware':
    case 'action_cable_channel':
    case 'component':
    case 'person':
    case 'client':
    case 'gateway':
    case 'api':
      return 'HTTP';
    case 'service':
    case 'container':
      return 'SERVICE';
    case 'model':
    case 'table':
    case 'database_table':
    case 'database_view':
    case 'datastore':
    case 'database':
    case 'storage':
    case 'cache':
    case 'caching':
      return 'MODEL / TX';
    case 'job':
    case 'scheduled_job':
    case 'rake_task':
    case 'mailer':
    case 'queue':
    case 'worker':
    case 'cron':
    case 'topic':
    case 'event':
      return 'ASYNC JOBS';
    case 'external':
    case 'external_consumer':
      return 'EXTERNAL';
    default:
      return 'SERVICE';
  }
}

export function evaluateFlow(flow: ArchFlow, scenarioId: string | null = null): EvaluatedFlow {
  const scenario = scenarioId ? flow.scenarios?.find((s) => s.id === scenarioId) ?? null : null;
  const skippedSpanIds = new Set<string>();

  if (scenario) {
    const conds = scenario.conditions && typeof scenario.conditions === 'object' ? scenario.conditions : null;
    for (const sp of flow.spans) {
      if (sp.condition && conds && Object.hasOwn(conds, sp.condition)) {
        const val = conds[sp.condition];
        if (val === false || val === 'false') {
          skippedSpanIds.add(sp.id);
        }
      }
      if (sp.scenarioIds && sp.scenarioIds.length > 0 && !sp.scenarioIds.includes(scenario.id)) {
        skippedSpanIds.add(sp.id);
      }
    }
    let changed = true;
    while (changed) {
      changed = false;
      for (const sp of flow.spans) {
        if (skippedSpanIds.has(sp.id)) continue;
        const parentSkipped = sp.parentId !== null && skippedSpanIds.has(sp.parentId);
        const allLinksSkipped = Boolean(sp.links && sp.links.length > 0 && sp.links.every((l) => skippedSpanIds.has(l)));
        if (parentSkipped || allLinksSkipped) {
          skippedSpanIds.add(sp.id);
          changed = true;
        }
      }
    }
  }

  const waves: FlowWave[] = [];
  const placed = new Set<string>();

  const childrenOf = new Map<string | null, FlowSpan[]>();
  for (const sp of flow.spans) {
    const list = childrenOf.get(sp.parentId) ?? [];
    list.push(sp);
    childrenOf.set(sp.parentId, list);
  }
  for (const list of childrenOf.values()) {
    list.sort((a, b) => a.order - b.order || compareCodePoints(a.id, b.id));
  }

  const pushWave = (spans: FlowSpan[], label: string, isAsyncWave = false) => {
    const distinctSources = new Set(spans.map((s) => s.from));
    const isFork = spans.length > 1 && distinctSources.size === 1;
    waves.push({
      index: waves.length,
      label,
      spans,
      isFork,
      isAsyncWave,
      hasTransactionBoundary: spans.some((s) => s.boundary === 'transaction'),
      forkFromNodeId: isFork ? spans[0]?.from : undefined
    });
    for (const s of spans) placed.add(s.id);
  };

  const walkSync = (parentId: string | null) => {
    const kids = (childrenOf.get(parentId) ?? []).filter((s) => !s.links || s.links.length === 0);
    let i = 0;
    while (i < kids.length) {
      const cur = kids[i]!;
      if (placed.has(cur.id)) { i++; continue; }

      const isForkable = cur.fragment === 'par' || cur.kind === 'enqueue' || Boolean(cur.triggerPhase);
      if (isForkable) {
        const group: FlowSpan[] = [cur];
        let j = i + 1;
        while (j < kids.length) {
          const next = kids[j]!;
          const nextForkable = next.fragment === 'par' || next.fragment === 'opt' || next.kind === 'enqueue' || Boolean(next.triggerPhase);
          if (nextForkable && next.from === cur.from) {
            group.push(next);
            j++;
          } else {
            break;
          }
        }
        const label = group.length > 1
          ? `Fork (${cur.triggerPhase ?? 'parallel'})`
          : cur.label ?? cur.kind;
        pushWave(group, label, cur.kind === 'enqueue');
        for (const g of group) walkSync(g.id);
        i = j;
      } else {
        pushWave([cur], cur.label ?? cur.kind, false);
        walkSync(cur.id);
        i++;
      }
    }
  };

  walkSync(null);

  let safety = 0;
  while (placed.size < flow.spans.length && safety++ < 20) {
    const ready = flow.spans
      .filter((s) => !placed.has(s.id) && (!s.links || s.links.every((l) => placed.has(l))) && (s.parentId === null || placed.has(s.parentId)))
      .sort((a, b) => a.order - b.order || compareCodePoints(a.id, b.id));
    if (ready.length === 0) break;
    pushWave(ready, ready.length > 1 ? 'Async Workers' : (ready[0]!.label ?? ready[0]!.kind), true);
  }

  const remaining = flow.spans.filter((s) => !placed.has(s.id));
  if (remaining.length > 0) pushWave(remaining, 'Additional', false);

  return {
    flow,
    scenarioId: scenario?.id ?? null,
    scenarioLabel: scenario?.label ?? 'Possible paths (union)',
    isPossibleUnion: !scenario,
    waves,
    skippedSpanIds
  };
}

/**
 * Pure deterministic Swimlane layout with:
 * - Spacious lane gaps (92px) and wide cards (172px) so full titles and edge pills never clip
 * - Dedicated top bypass channels for skip-lane edges (never cuts behind intermediate cards or FORK badges!)
 * - Explicit non-overlapping label positions in open whitespace
 */
export function layoutFlowLanes(evaluated: EvaluatedFlow, graph: ArchGraphV1): LanesLayout {
  const nodeMap = new Map(graph.nodes.map((n) => [n.id, n]));
  const involvedIds: string[] = [];
  const branchOfNode = new Map<string, string>();
  const seen = new Set<string>();

  const pruneSkipped = !evaluated.isPossibleUnion;
  for (const w of evaluated.waves) {
    for (const sp of w.spans) {
      if (pruneSkipped && evaluated.skippedSpanIds.has(sp.id)) continue;
      if (!seen.has(sp.from)) { seen.add(sp.from); involvedIds.push(sp.from); }
      if (!seen.has(sp.to)) { seen.add(sp.to); involvedIds.push(sp.to); }
      if (sp.branch && !branchOfNode.has(sp.to)) branchOfNode.set(sp.to, sp.branch);
    }
  }

  const laneBuckets = new Map<string, string[]>();
  for (const id of involvedIds) {
    const lane = inferLane(nodeMap.get(id));
    const list = laneBuckets.get(lane) ?? [];
    list.push(id);
    laneBuckets.set(lane, list);
  }

  const orderedLanes = [
    ...DEFAULT_LANE_ORDER.filter((l) => laneBuckets.has(l)),
    ...[...laneBuckets.keys()].filter((l) => !DEFAULT_LANE_ORDER.includes(l)).sort(compareCodePoints)
  ];

  const laneIndexOf = new Map<string, number>();
  orderedLanes.forEach((l, i) => laneIndexOf.set(l, i));

  // Count how many skip-lane edges exist so we reserve clean top bypass bus headroom
  let skipLaneCount = 0;
  for (const w of evaluated.waves) {
    for (const sp of w.spans) {
      if (pruneSkipped && evaluated.skippedSpanIds.has(sp.id)) continue;
      const si = laneIndexOf.get(inferLane(nodeMap.get(sp.from))) ?? 0;
      const ti = laneIndexOf.get(inferLane(nodeMap.get(sp.to))) ?? 0;
      if (Math.abs(ti - si) > 1) skipLaneCount++;
    }
  }

  const laneW = 192;
  const laneGap = 204;
  const cardW = 172;
  const cardH = 84;
  const rowGap = 48;
  const busHeadroom = skipLaneCount > 0 ? 58 + skipLaneCount * 28 : 24;
  const topPad = 52 + busHeadroom;
  const leftPad = 20;

  const maxRows = Math.max(1, ...orderedLanes.map((l) => laneBuckets.get(l)!.length));
  const laneH = Math.max(330, topPad + maxRows * (cardH + rowGap) + 12);

  const lanes = orderedLanes.map((title, idx) => ({
    id: title,
    title,
    x: leftPad + idx * (laneW + laneGap),
    y: 16,
    width: laneW,
    height: laneH
  }));

  const posMap = new Map<string, LaneLayoutNode>();
  const nodes: LaneLayoutNode[] = [];

  for (const lane of lanes) {
    const ids = laneBuckets.get(lane.id) ?? [];
    const startY = lane.y + topPad + 12;

    for (let rIdx = 0; rIdx < ids.length; rIdx++) {
      const id = ids[rIdx]!;
      const n = nodeMap.get(id);
      const branch = branchOfNode.get(id);
      const ln: LaneLayoutNode = {
        id,
        label: n?.label ?? n?.identifier.split('::').pop() ?? id,
        kind: n?.type ?? 'service',
        lane: lane.id,
        sub: branch ? `branch: ${branch}` : '',
        x: lane.x + Math.floor((lane.width - cardW) / 2),
        y: startY + rIdx * (cardH + rowGap),
        width: cardW,
        height: cardH,
        branch
      };
      posMap.set(id, ln);
      nodes.push(ln);
    }
  }

  const edges: LaneLayoutEdge[] = [];
  const forks: LanesLayout['forks'] = [];
  let busSlot = 0;

  for (const wave of evaluated.waves) {
    let forkJunctionX = 0;
    if (wave.isFork && wave.forkFromNodeId) {
      const src = posMap.get(wave.forkFromNodeId);
      const activeBranches = wave.spans.filter((s) => !evaluated.skippedSpanIds.has(s.id)).length;
      if (src && activeBranches >= 1) {
        forkJunctionX = src.x + src.width + 32;
        forks.push({
          x: forkJunctionX,
          y: src.y + Math.floor(src.height / 2),
          waveIndex: wave.index,
          branchCount: activeBranches
        });
      }
    }

    for (const sp of wave.spans) {
      if (pruneSkipped && evaluated.skippedSpanIds.has(sp.id)) continue;
      const s = posMap.get(sp.from);
      const t = posMap.get(sp.to);
      if (!s || !t) continue;

      const sLane = laneIndexOf.get(s.lane) ?? 0;
      const tLane = laneIndexOf.get(t.lane) ?? 0;
      const skipsLanes = Math.abs(tLane - sLane) > 1;

      let points: Array<{ x: number; y: number }>;
      let labelPos: { x: number; y: number };

      if (skipsLanes) {
        // Dedicated top bypass bus channel — clear of lane titles/subtitles and fork junctions
        const busY = 74 + busSlot * 28;
        busSlot++;
        const sx = s.x + Math.floor(s.width / 2);
        const sy = s.y;
        const tx = t.x + Math.floor(t.width / 2);
        const ty = t.y;
        points = [
          { x: sx, y: sy },
          { x: sx, y: busY },
          { x: tx, y: busY },
          { x: tx, y: ty }
        ];
        labelPos = { x: Math.round((sx + tx) / 2), y: busY - 12 };
      } else if (s.x < t.x) {
        const sx = s.x + s.width;
        const sy = s.y + Math.floor(s.height / 2);
        const tx = t.x;
        const ty = t.y + Math.floor(t.height / 2);
        const isForkEdge = Boolean(wave.isFork && forkJunctionX > 0);
        const bendX = isForkEdge ? forkJunctionX : sx + 36;
        if (sy === ty) {
          points = [{ x: sx, y: sy }, { x: tx, y: ty }];
          const armStart = isForkEdge ? forkJunctionX + 34 : sx;
          labelPos = { x: Math.round((armStart + tx) / 2), y: sy - 16 };
        } else {
          points = [{ x: sx, y: sy }, { x: bendX, y: sy }, { x: bendX, y: ty }, { x: tx, y: ty }];
          // Center label cleanly in the open horizontal arm (clear of FORK badge AND target card)
          const armStart = isForkEdge ? forkJunctionX + 34 : bendX;
          labelPos = {
            x: Math.round((armStart + tx) / 2),
            y: ty < sy ? ty - 16 : ty + 18
          };
        }
      } else if (sp.from === sp.to) {
        // Self-call loop tucked cleanly below the card so it never covers the card title
        const lx = s.x + Math.round(s.width * 0.35);
        const rx = s.x + Math.round(s.width * 0.65);
        const by = s.y + s.height;
        const loopY = by + 22;
        points = [
          { x: lx, y: by },
          { x: lx, y: loopY },
          { x: rx, y: loopY },
          { x: rx, y: by }
        ];
        labelPos = { x: Math.round((lx + rx) / 2), y: loopY + 14 };
      } else if (s.x === t.x) {
        const cx = s.x + Math.floor(s.width / 2);
        const sy = s.y < t.y ? s.y + s.height : s.y;
        const ty = s.y < t.y ? t.y : t.y + t.height;
        points = [{ x: cx, y: sy }, { x: cx, y: ty }];
        labelPos = { x: cx + 44, y: Math.round((sy + ty) / 2) };
      } else {
        const sx = s.x;
        const sy = s.y + Math.floor(s.height / 2);
        const tx = t.x + t.width;
        const ty = t.y + Math.floor(t.height / 2);
        const midX = Math.round((sx + tx) / 2);
        points = [{ x: sx, y: sy }, { x: midX, y: sy }, { x: midX, y: ty }, { x: tx, y: ty }];
        labelPos = { x: midX, y: Math.round((sy + ty) / 2) - 14 };
      }

      edges.push({
        spanId: sp.id,
        from: sp.from,
        to: sp.to,
        label: sp.label ?? sp.triggerPhase ?? sp.kind,
        kind: sp.kind,
        async: sp.kind === 'enqueue' || sp.kind === 'consume',
        boundary: sp.boundary,
        triggerPhase: sp.triggerPhase,
        branch: sp.branch,
        condition: sp.condition,
        evidence: sp.evidence,
        attributes: sp.attributes,
        receipt: sp.receipt,
        waveIndex: wave.index,
        points,
        labelPos
      });
    }
  }

  // Compute bounding transaction boundary boxes around transaction-scoped edges
  const txBoxes: TransactionBoundaryBox[] = [];
  const txEdges = edges.filter((e) => e.boundary === 'transaction');
  if (txEdges.length > 0) {
    let minX = Number.POSITIVE_INFINITY;
    let minY = Number.POSITIVE_INFINITY;
    let maxX = Number.NEGATIVE_INFINITY;
    let maxY = Number.NEGATIVE_INFINITY;
    const spanIds: string[] = [];
    for (const e of txEdges) {
      spanIds.push(e.spanId);
      const sn = posMap.get(e.from);
      const tn = posMap.get(e.to);
      for (const n of [sn, tn]) {
        if (!n) continue;
        if (n.x < minX) minX = n.x;
        if (n.y < minY) minY = n.y;
        if (n.x + n.width > maxX) maxX = n.x + n.width;
        if (n.y + n.height > maxY) maxY = n.y + n.height;
      }
    }
    if (Number.isFinite(minX)) {
      const evKinds = [...new Set(txEdges.map((e) => e.evidence))].join('/');
      const hasRuntimeCheck = txEdges.some((e) => e.evidence === 'runtime' || e.receipt?.runtime?.status === 'verified');
      const scopeNote = `Layout bounds over ${txEdges.length} transaction-tagged span${txEdges.length === 1 ? '' : 's'} (${evKinds || 'declared'}) — ${hasRuntimeCheck ? 'runtime receipt attached' : 'runtime execution: Not checked'}`;
      txBoxes.push({
        x: Math.max(8, minX - 12),
        y: Math.max(8, minY - 22),
        width: Math.max(40, maxX - minX + 24),
        height: Math.max(40, maxY - minY + 34),
        label: 'TX BOUNDARY',
        spanIds,
        scopeNote
      });
    }
  }

  const width = Math.max(640, leftPad * 2 + lanes.length * laneW + Math.max(0, lanes.length - 1) * laneGap);
  const height = laneH + 32;
  return { width, height, lanes, nodes, edges, forks, txBoxes };
}

export function layoutFlowSequence(evaluated: EvaluatedFlow, graph: ArchGraphV1): SequenceLayout {
  const nodeMap = new Map(graph.nodes.map((n) => [n.id, n]));
  const actorIds: string[] = [];
  const seen = new Set<string>();
  const pruneSkipped = !evaluated.isPossibleUnion;
  const flatSpans = evaluated.waves
    .flatMap((w) => w.spans)
    .filter((sp) => !pruneSkipped || !evaluated.skippedSpanIds.has(sp.id));
  for (const sp of flatSpans) {
    if (!seen.has(sp.from)) { seen.add(sp.from); actorIds.push(sp.from); }
    if (!seen.has(sp.to)) { seen.add(sp.to); actorIds.push(sp.to); }
  }

  const colW = 216;
  const actorW = 180;
  const leftPad = 24;
  const topY = 20;
  const msgStartY = 108;
  const msgGap = 52;
  const bottomY = msgStartY + Math.max(1, flatSpans.length) * msgGap + 24;

  const actorX = new Map<string, number>();
  const actors = actorIds.map((id, idx) => {
    const cx = leftPad + idx * colW + Math.floor(actorW / 2);
    actorX.set(id, cx);
    const n = nodeMap.get(id);
    return {
      id,
      label: n?.label ?? n?.identifier.split('::').pop() ?? id,
      kind: n?.type ?? 'service',
      x: cx,
      width: actorW,
      topY,
      bottomY
    };
  });

  const messages = flatSpans.map((sp, idx) => ({
    spanId: sp.id,
    seq: idx + 1,
    fromX: actorX.get(sp.from) ?? leftPad,
    toX: actorX.get(sp.to) ?? leftPad + colW,
    y: msgStartY + idx * msgGap,
    label: sp.label ?? sp.triggerPhase ?? sp.kind,
    kind: sp.kind,
    async: sp.kind === 'enqueue' || sp.kind === 'consume',
    boundary: sp.boundary,
    triggerPhase: sp.triggerPhase,
    evidence: sp.evidence,
    fragment: sp.fragment,
    condition: sp.condition,
    repeat: sp.repeat ? `${sp.repeat.kind}${sp.repeat.max ? ` ${sp.repeat.max}×` : ''}` : undefined,
    attributes: sp.attributes,
    receipt: sp.receipt,
    skipped: evaluated.skippedSpanIds.has(sp.id)
  }));

  // Group contiguous transaction-boundary messages into shaded TX region boxes
  const txBoxes: TransactionBoundaryBox[] = [];
  let i = 0;
  while (i < messages.length) {
    if (messages[i]!.boundary !== 'transaction') {
      i++;
      continue;
    }
    const start = i;
    let minX = Number.POSITIVE_INFINITY;
    let maxX = Number.NEGATIVE_INFINITY;
    const spanIds: string[] = [];
    while (i < messages.length && messages[i]!.boundary === 'transaction') {
      const m = messages[i]!;
      spanIds.push(m.spanId);
      minX = Math.min(minX, m.fromX, m.toX);
      maxX = Math.max(maxX, m.fromX, m.toX);
      i++;
    }
    const firstY = messages[start]!.y;
    const lastY = messages[i - 1]!.y;
    const groupMsgs = messages.slice(start, i);
    const evKinds = [...new Set(groupMsgs.map((m) => m.evidence))].join('/');
    const hasRuntimeCheck = groupMsgs.some((m) => m.evidence === 'runtime' || m.receipt?.runtime?.status === 'verified');
    const scopeNote = `Contiguous block of ${groupMsgs.length} transaction-tagged message${groupMsgs.length === 1 ? '' : 's'} (${evKinds || 'declared'}) — ${hasRuntimeCheck ? 'runtime receipt attached' : 'runtime execution: Not checked'}`;
    txBoxes.push({
      x: Math.max(10, minX - 28),
      y: firstY - 26,
      width: Math.max(120, maxX - minX + 56),
      height: lastY - firstY + 42,
      label: 'TX',
      spanIds,
      scopeNote
    });
  }

      const lastActorX = actors.length > 0 ? actors[actors.length - 1]!.x : leftPad;
  const hasRightmostSelfCall = messages.some((m) => m.fromX === m.toX && m.fromX === lastActorX);
  const width = Math.max(520, leftPad * 2 + actorIds.length * colW + (hasRightmostSelfCall ? 160 : 0));
  return { width, height: bottomY + 24, actors, messages, txBoxes };
}

export function layoutStateMachine(sm: ArchStateMachine, graph: ArchGraphV1): StateLayout {
  const owner = graph.nodes.find((n) => n.id === sm.ownerId);
  const ownerLabel = owner?.label ?? owner?.identifier ?? sm.ownerId;
  const cardW = 160;
  const cardH = 68;
  const cols = Math.min(4, Math.max(2, Math.ceil(Math.sqrt(sm.values.length * 1.5))));

  // Measure widest transition label so horizontal corridors NEVER clip or overlap state cards
  let maxLabelW = 0;
  for (const tr of sm.transitions) {
    const parts = [
      tr.event,
      tr.guards?.length ? `[${tr.guards.join(', ')}]` : '',
      tr.sideEffects?.length ? `→ ${tr.sideEffects.join(', ')}` : ''
    ].filter(Boolean);
    const full = parts.join(' ');
    const estW = Math.min(240, Math.ceil(Math.min(full.length, 38) * 5.8 + 16));
    if (estW > maxLabelW) maxLabelW = estW;
  }

  const gapX = Math.max(132, maxLabelW + 34);
  const gapY = 76;

  const statePos = new Map<string, StateLayout['states'][number]>();
  const states = sm.values.map((val, idx) => {
    const col = idx % cols;
    const row = Math.floor(idx / cols);
    const s = {
      id: val,
      label: val,
      isInitial: sm.initial === val,
      x: 32 + col * (cardW + gapX),
      y: 48 + row * (cardH + gapY),
      width: cardW,
      height: cardH
    };
    statePos.set(val, s);
    return s;
  });

  const transitions: StateLayout['transitions'] = [];
  let dropSlot = 0;
  let midRowSlot = 0;
  const placedStateLabels: Array<{ x: number; y: number }> = [];
  const hasInterveningStateX = (x1: number, x2: number, y: number, skipA: string, skipB: string): boolean => {
    const lo = Math.min(x1, x2);
    const hi = Math.max(x1, x2);
    return states.some(
      (st) => st.id !== skipA && st.id !== skipB && st.x < hi && st.x + st.width > lo && y >= st.y - 6 && y <= st.y + st.height + 6
    );
  };
  const hasInterveningStateY = (x: number, y1: number, y2: number, skipA: string, skipB: string): boolean => {
    const lo = Math.min(y1, y2);
    const hi = Math.max(y1, y2);
    return states.some(
      (st) => st.id !== skipA && st.id !== skipB && st.y < hi && st.y + st.height > lo && x >= st.x - 6 && x <= st.x + st.width + 6
    );
  };

  for (let tIdx = 0; tIdx < sm.transitions.length; tIdx++) {
    const tr = sm.transitions[tIdx]!;
    const sources = typeof tr.from === 'string'
      ? [tr.from]
      : Array.isArray(tr.from)
        ? tr.from
        : sm.values.filter((v) => v !== tr.to);

    for (const from of sources) {
      const s = statePos.get(from);
      const t = statePos.get(tr.to);
      if (!s || !t) continue;

      const sx = s.x + s.width;
      const sy = s.y + Math.floor(s.height / 2);
      const tx = t.x;
      const ty = t.y + Math.floor(t.height / 2);
      let points: Array<{ x: number; y: number }>;
      let labelPos: { x: number; y: number };

      if (from === tr.to) {
        // Self-transition loop off the right edge of the state card
        const rx = s.x + s.width;
        const ry = s.y + 18;
        points = [{ x: rx, y: ry }, { x: rx + 26, y: ry }, { x: rx + 26, y: ry + 26 }, { x: rx, y: ry + 26 }];
        labelPos = { x: rx + 40, y: ry + 13 };
      } else if (s.x < t.x && sy === ty && !hasInterveningStateX(sx, tx, sy, from, tr.to)) {
        const midX = Math.round((sx + tx) / 2);
        points = [{ x: sx, y: sy }, { x: tx, y: ty }];
        labelPos = { x: midX, y: sy - 16 };
      } else if (s.x < t.x && sy !== ty && !hasInterveningStateX(sx, tx, sy, from, tr.to) && !hasInterveningStateY(Math.round((sx + tx) / 2), sy, ty, from, tr.to)) {
        const midX = Math.round((sx + tx) / 2);
        points = [{ x: sx, y: sy }, { x: midX, y: sy }, { x: midX, y: ty }, { x: tx, y: ty }];
        labelPos = { x: midX, y: Math.min(sy, ty) - 16 };
      } else if (s.x === t.x && s.y < t.y && !hasInterveningStateY(s.x + Math.floor(s.width / 2), s.y + s.height, t.y, from, tr.to)) {
        const cx = s.x + Math.floor(s.width / 2) + 14;
        points = [{ x: cx, y: s.y + s.height }, { x: cx, y: t.y }];
        labelPos = { x: cx + 44, y: Math.round((s.y + s.height + t.y) / 2) };
      } else if (s.x === t.x && s.y > t.y && !hasInterveningStateY(s.x + Math.floor(s.width / 2), t.y + t.height, s.y, from, tr.to)) {
        // Direct upward vertical transition (offset left so bidirectional pairs never overlap)
        const cx = s.x + Math.floor(s.width / 2) - 14;
        points = [{ x: cx, y: s.y }, { x: cx, y: t.y + t.height }];
        labelPos = { x: cx - 44, y: Math.round((s.y + t.y + t.height) / 2) };
      } else if (s.y < t.y) {
        // Upper row to lower row across columns: route cleanly through the open horizontal corridor between rows
        const scx = s.x + Math.floor(s.width / 2);
        const tcx = t.x + Math.floor(t.width / 2);
        const corridorY = Math.round((s.y + s.height + t.y) / 2) + (midRowSlot % 2 === 0 ? -10 : 12);
        midRowSlot++;
        points = [
          { x: scx, y: s.y + s.height },
          { x: scx, y: corridorY },
          { x: tcx, y: corridorY },
          { x: tcx, y: t.y }
        ];
        labelPos = { x: Math.round((scx + tcx) / 2), y: corridorY - 12 };
      } else {
        // Same-row skip/backward or lower-to-upper: route cleanly underneath all cards in the bottom gutter
        const maxCardBottom = Math.max(...states.map((st) => st.y + st.height));
        const dropY = maxCardBottom + 28 + dropSlot * 28;
        dropSlot++;
        const scx = s.x + Math.floor(s.width / 2);
        const tcx = t.x + Math.floor(t.width / 2);
        points = [{ x: scx, y: s.y + s.height }, { x: scx, y: dropY }, { x: tcx, y: dropY }, { x: tcx, y: t.y + t.height }];
        labelPos = { x: Math.round((scx + tcx) / 2), y: dropY - 11 };
      }

      // Nudge label vertically if another transition label already occupies the same spot
      for (let attempt = 0; attempt < 4; attempt++) {
        const collides = placedStateLabels.some((p) => Math.abs(p.x - labelPos.x) < 88 && Math.abs(p.y - labelPos.y) < 18);
        if (!collides) break;
        labelPos = { x: labelPos.x, y: labelPos.y + (attempt % 2 === 0 ? -18 : 22) };
      }
      placedStateLabels.push(labelPos);

      transitions.push({
        id: `tr_${tIdx}_${from}_${tr.to}`,
        from,
        to: tr.to,
        event: tr.event,
        guardText: tr.guards?.length ? `[${tr.guards.join(', ')}]` : '',
        sideEffectText: tr.sideEffects?.length ? `→ ${tr.sideEffects.join(', ')}` : '',
        points,
        labelPos
      });
    }
  }

  const maxTrX = transitions.reduce((acc, tr) => Math.max(acc, tr.labelPos.x + 80, ...tr.points.map((pt) => pt.x + 24)), 0);
  const maxTrY = transitions.reduce((acc, tr) => Math.max(acc, tr.labelPos.y + 28, ...tr.points.map((pt) => pt.y + 24)), 0);
  const width = Math.max(520, maxTrX, ...states.map((s) => s.x + s.width + 44));
  const height = Math.max(320, maxTrY, ...states.map((s) => s.y + s.height + 64));
  return {
    width,
    height,
    ownerLabel,
    field: sm.field,
    transitionsKnown: sm.transitionsKnown ?? sm.transitions.length > 0,
    states,
    transitions
  };
}
