import { compareCodePoints } from './ids.ts';
import type { ArchFlow, ArchGraphV1, ArchNode, ArchStateMachine, EvidenceKind, FlowSpan } from './types.ts';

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
  branch?: string;
  condition?: string;
  evidence: EvidenceKind;
  waveIndex: number;
  points: Array<{ x: number; y: number }>;
  labelPos: { x: number; y: number };
}

export interface LanesLayout {
  width: number;
  height: number;
  lanes: Array<{ id: string; title: string; x: number; y: number; width: number; height: number }>;
  nodes: LaneLayoutNode[];
  edges: LaneLayoutEdge[];
  forks: Array<{ x: number; y: number; waveIndex: number; branchCount: number }>;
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
    async: boolean;
    evidence: EvidenceKind;
    fragment?: string;
    condition?: string;
    repeat?: string;
    skipped: boolean;
  }>;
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
    case 'graphql':
    case 'component':
      return 'HTTP';
    case 'service':
      return 'SERVICE';
    case 'model':
    case 'table':
    case 'database_table':
      return 'MODEL / TX';
    case 'job':
    case 'mailer':
    case 'queue':
      return 'ASYNC JOBS';
    case 'external':
      return 'EXTERNAL';
    default:
      return 'SERVICE';
  }
}

export function evaluateFlow(flow: ArchFlow, scenarioId: string | null = null): EvaluatedFlow {
  const scenario = scenarioId ? flow.scenarios?.find((s) => s.id === scenarioId) ?? null : null;
  const skippedSpanIds = new Set<string>();

  if (scenario) {
    for (const sp of flow.spans) {
      if (sp.condition && Object.hasOwn(scenario.conditions, sp.condition)) {
        const val = scenario.conditions[sp.condition];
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

  for (const w of evaluated.waves) {
    for (const sp of w.spans) {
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
    const totalCardsH = ids.length * cardH + Math.max(0, ids.length - 1) * rowGap;
    const availH = lane.height - topPad - 16;
    const startY = lane.y + topPad + Math.max(0, Math.floor((availH - totalCardsH) / 2));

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
      if (src) {
        forkJunctionX = src.x + src.width + 32;
        forks.push({
          x: forkJunctionX,
          y: src.y + Math.floor(src.height / 2),
          waveIndex: wave.index,
          branchCount: wave.spans.filter((s) => !evaluated.skippedSpanIds.has(s.id)).length
        });
      }
    }

    for (const sp of wave.spans) {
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
        branch: sp.branch,
        condition: sp.condition,
        evidence: sp.evidence,
        waveIndex: wave.index,
        points,
        labelPos
      });
    }
  }

  const width = Math.max(640, leftPad * 2 + lanes.length * laneW + Math.max(0, lanes.length - 1) * laneGap);
  const height = laneH + 32;
  return { width, height, lanes, nodes, edges, forks };
}

export function layoutFlowSequence(evaluated: EvaluatedFlow, graph: ArchGraphV1): SequenceLayout {
  const nodeMap = new Map(graph.nodes.map((n) => [n.id, n]));
  const actorIds: string[] = [];
  const seen = new Set<string>();
  const flatSpans = evaluated.waves.flatMap((w) => w.spans);
  for (const sp of flatSpans) {
    if (!seen.has(sp.from)) { seen.add(sp.from); actorIds.push(sp.from); }
    if (!seen.has(sp.to)) { seen.add(sp.to); actorIds.push(sp.to); }
  }

  const colW = 172;
  const actorW = 148;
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
    async: sp.kind === 'enqueue' || sp.kind === 'consume',
    evidence: sp.evidence,
    fragment: sp.fragment,
    condition: sp.condition,
    repeat: sp.repeat ? `${sp.repeat.kind}${sp.repeat.max ? ` ${sp.repeat.max}×` : ''}` : undefined,
    skipped: evaluated.skippedSpanIds.has(sp.id)
  }));

  const width = Math.max(520, leftPad * 2 + actorIds.length * colW);
  return { width, height: bottomY + 24, actors, messages };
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

      if (s.x < t.x) {
        const midX = Math.round((sx + tx) / 2);
        points = sy === ty
          ? [{ x: sx, y: sy }, { x: tx, y: ty }]
          : [{ x: sx, y: sy }, { x: midX, y: sy }, { x: midX, y: ty }, { x: tx, y: ty }];
        labelPos = { x: midX, y: Math.min(sy, ty) - 18 };
      } else if (s.x === t.x && s.y < t.y) {
        // Direct vertical drop (e.g. draft -> void) — never loops underneath the target card
        const cx = s.x + Math.floor(s.width / 2);
        points = [{ x: cx, y: s.y + s.height }, { x: cx, y: t.y }];
        labelPos = { x: cx + 34, y: Math.round((s.y + s.height + t.y) / 2) };
      } else if (s.x > t.x && s.y < t.y) {
        // Upper-right to lower-left (e.g. open -> void): drop down then enter target's right side cleanly
        const scx = s.x + Math.floor(s.width / 2);
        const enterX = t.x + t.width;
        const enterY = t.y + Math.floor(t.height / 2);
        points = [{ x: scx, y: s.y + s.height }, { x: scx, y: enterY }, { x: enterX, y: enterY }];
        labelPos = { x: Math.round((scx + enterX) / 2), y: enterY - 16 };
      } else {
        const dropY = Math.max(s.y + s.height, t.y + t.height) + 28 + dropSlot * 24;
        dropSlot++;
        const scx = s.x + Math.floor(s.width / 2);
        const tcx = t.x + Math.floor(t.width / 2);
        points = [{ x: scx, y: s.y + s.height }, { x: scx, y: dropY }, { x: tcx, y: dropY }, { x: tcx, y: t.y + t.height }];
        labelPos = { x: Math.round((scx + tcx) / 2), y: dropY + 15 };
      }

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

  const width = Math.max(520, ...states.map((s) => s.x + s.width + 44));
  const height = Math.max(320, ...states.map((s) => s.y + s.height + 64));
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
