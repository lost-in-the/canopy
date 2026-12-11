import type {
  ArchBlastOverlay,
  ArchFlowOverlay,
  ArchFlowOverlayStep,
  ArchFlowOverlayUnmatched,
  ArchSliceV1,
  ArchTimelineCommit,
  SliceNode,
  TypedUnitRef
} from './types.ts';

export interface ResolvedBlastOverlay {
  label: string;
  focusIds: Set<string>;
  distanceByNodeId: Map<string, 1 | 2 | 3>;
  riskIds: Set<string>;
  changedIds: Set<string>;
  activeNodeIds: Set<string>;
  activeEdgeIds: Set<string>;
  directCount: number;
  transitiveCount: number;
  totalAffected: number;
}

export interface ResolvedFlowOverlayStep {
  position: number;
  nodeId: string;
  identifier: string;
  type?: string;
  edgeId: string | null;
  operations?: string[];
}

export interface ResolvedFlowOverlay {
  entryPoint: string;
  route?: string;
  total: number;
  truncated: boolean;
  drawnSteps: ResolvedFlowOverlayStep[];
  unmatchedSteps: ArchFlowOverlayStep[];
  unmatchedReasons: ArchFlowOverlayUnmatched[];
  drawnNodeIds: Set<string>;
  drawnEdgeIds: Set<string>;
}

export interface ResolvedTimelineWindow {
  fromIndex: number;
  toIndex: number;
  commitCount: number;
  touchedNodeIds: Set<string>;
  drawnCount: number;
  spanLabel: string;
}

interface SliceLookup {
  byId: Map<string, SliceNode>;
  byTyped: Map<string, string>;
  byIdent: Map<string, string>;
}

function buildSliceLookup(slice: ArchSliceV1): SliceLookup {
  const byId = new Map<string, SliceNode>();
  const byTyped = new Map<string, string>();
  const byIdent = new Map<string, string>();
  for (const n of slice.nodes) {
    byId.set(n.id, n);
    if (n.identifier) {
      byTyped.set(`${n.type}\0${n.identifier}`, n.id);
      if (!byIdent.has(n.identifier)) byIdent.set(n.identifier, n.id);
    }
    if (n.label) {
      if (!byIdent.has(n.label)) byIdent.set(n.label, n.id);
    }
  }
  return { byId, byTyped, byIdent };
}

function resolveRef(lookup: SliceLookup, ref: TypedUnitRef | null | undefined): string | null {
  if (!ref) return null;
  if (typeof ref === 'string') {
    if (lookup.byId.has(ref)) return ref;
    return lookup.byIdent.get(ref) ?? null;
  }
  const [ident, type] = ref;
  if (type) {
    const typedHit = lookup.byTyped.get(`${type}\0${ident}`);
    if (typedHit) return typedHit;
  }
  return lookup.byId.has(ident) ? ident : (lookup.byIdent.get(ident) ?? null);
}

/**
 * Resolves a `woods-map` BlastRadius / Impact overlay against the currently rendered slice.
 */
export function resolveBlastOverlay(slice: ArchSliceV1, overlay: ArchBlastOverlay): ResolvedBlastOverlay {
  const lookup = buildSliceLookup(slice);
  const focusIds = new Set<string>();
  const distanceByNodeId = new Map<string, 1 | 2 | 3>();
  const riskIds = new Set<string>();
  const changedIds = new Set<string>();

  for (const ref of overlay.focus) {
    const id = resolveRef(lookup, ref);
    if (id) focusIds.add(id);
  }

  for (const aff of overlay.affected) {
    const id = aff.id && lookup.byId.has(aff.id)
      ? aff.id
      : aff.identifier
        ? resolveRef(lookup, aff.type ? [aff.identifier, aff.type] : aff.identifier)
        : null;
    if (!id || focusIds.has(id)) continue;
    const prev = distanceByNodeId.get(id);
    if (prev === undefined || aff.distance < prev) {
      distanceByNodeId.set(id, aff.distance);
    }
  }

  for (const ref of overlay.riskIds ?? []) {
    const id = resolveRef(lookup, ref);
    if (id) riskIds.add(id);
  }
  for (const ref of overlay.changedIds ?? []) {
    const id = resolveRef(lookup, ref);
    if (id) changedIds.add(id);
  }

  const activeNodeIds = new Set<string>([...focusIds, ...distanceByNodeId.keys(), ...riskIds, ...changedIds]);
  const activeEdgeIds = new Set<string>();
  for (const e of slice.edges) {
    if (activeNodeIds.has(e.source) && activeNodeIds.has(e.target)) {
      activeEdgeIds.add(e.id);
    }
  }

  let directCount = 0;
  let transitiveCount = 0;
  for (const d of distanceByNodeId.values()) {
    if (d === 1) directCount++;
    else transitiveCount++;
  }

  return {
    label: overlay.label ?? 'Blast radius',
    focusIds,
    distanceByNodeId,
    riskIds,
    changedIds,
    activeNodeIds,
    activeEdgeIds,
    directCount,
    transitiveCount,
    totalAffected: overlay.affected.length
  };
}

/**
 * Resolves a `woods-map` GraphFlow overlay against the currently rendered slice.
 * Matches consecutive step edges in either direction (matching `WoodsMap::GraphFlow`)
 * and lists steps that cannot be drawn in the current slice rather than inventing edges.
 */
export function resolveFlowOverlay(slice: ArchSliceV1, overlay: ArchFlowOverlay): ResolvedFlowOverlay {
  const lookup = buildSliceLookup(slice);
  const drawnSteps: ResolvedFlowOverlayStep[] = [];
  const unmatchedSteps: ArchFlowOverlayStep[] = [];
  const unmatchedReasons: ArchFlowOverlayUnmatched[] = [];
  const seenReasonKey = new Set<string>();
  const addUnmatchedReason = (entry: ArchFlowOverlayUnmatched) => {
    const key = `${entry.position}\0${entry.reason}`;
    if (seenReasonKey.has(key)) return;
    seenReasonKey.add(key);
    unmatchedReasons.push(entry);
  };
  for (const upstream of overlay.unmatched ?? []) {
    if (upstream && typeof upstream.reason === 'string' && upstream.reason.trim()) {
      addUnmatchedReason({
        position: upstream.position,
        ...(upstream.identifier ? { identifier: upstream.identifier } : {}),
        ...(upstream.type ? { type: upstream.type } : {}),
        reason: upstream.reason.trim()
      });
    }
  }
  const drawnNodeIds = new Set<string>();
  const drawnEdgeIds = new Set<string>();

  const findEdge = (a: string | null, b: string | null): string | null => {
    if (!a || !b || a === b) return null;
    for (const e of slice.edges) {
      if ((e.source === a && e.target === b) || (e.source === b && e.target === a)) {
        return e.id;
      }
    }
    return null;
  };

  let prevNodeId: string | null = null;
  for (const step of overlay.steps) {
    const nodeId = step.id && lookup.byId.has(step.id)
      ? step.id
      : resolveRef(lookup, step.type ? [step.identifier, step.type] : step.identifier);
    if (!nodeId) {
      unmatchedSteps.push(step);
      addUnmatchedReason({
        position: step.position,
        identifier: step.identifier,
        ...(step.type ? { type: step.type } : {}),
        reason: 'unit not in current slice'
      });
      prevNodeId = null;
      continue;
    }

    let edgeId: string | null = null;
    if (step.from || step.to) {
      const fromId = resolveRef(lookup, step.from ?? null);
      const toId = resolveRef(lookup, step.to ?? null);
      edgeId = findEdge(fromId, toId);
    } else if (prevNodeId) {
      edgeId = findEdge(prevNodeId, nodeId);
    }

    drawnSteps.push({
      position: step.position,
      nodeId,
      identifier: step.identifier,
      type: step.type,
      edgeId,
      operations: step.operations
    });
    drawnNodeIds.add(nodeId);
    if (edgeId) drawnEdgeIds.add(edgeId);
    if ((step.from || step.to) && !edgeId && drawnSteps.length > 1) {
      unmatchedSteps.push(step);
      addUnmatchedReason({
        position: step.position,
        identifier: step.identifier,
        ...(step.type ? { type: step.type } : {}),
        reason: 'edge not drawn in current slice'
      });
    }
    prevNodeId = nodeId;
  }

  return {
    entryPoint: overlay.entryPoint,
    route: overlay.route,
    total: overlay.total || overlay.steps.length,
    truncated: Boolean(overlay.truncated),
    drawnSteps,
    unmatchedSteps,
    unmatchedReasons,
    drawnNodeIds,
    drawnEdgeIds
  };
}

/**
 * Resolves a commit-window scrub range over `ArchTimelineCommit[]` (oldest-first)
 * against the currently rendered slice (matching `WoodsMap::GraphTimeline`).
 */
export function resolveTimelineWindow(
  slice: ArchSliceV1,
  commits: ArchTimelineCommit[],
  fromIndex: number,
  toIndex: number
): ResolvedTimelineWindow {
  if (commits.length === 0) {
    return {
      fromIndex: 0,
      toIndex: 0,
      commitCount: 0,
      touchedNodeIds: new Set(),
      drawnCount: 0,
      spanLabel: 'No commits in range'
    };
  }

  const clamp = (i: number) => Math.max(0, Math.min(commits.length - 1, Math.trunc(i)));
  const a = clamp(fromIndex);
  const b = clamp(toIndex);
  const lo = Math.min(a, b);
  const hi = Math.max(a, b);

  const lookup = buildSliceLookup(slice);
  const touchedNodeIds = new Set<string>();
  const sliceCommits = commits.slice(lo, hi + 1);

  for (const commit of sliceCommits) {
    for (const ref of commit.units) {
      const id = resolveRef(lookup, ref);
      if (id) touchedNodeIds.add(id);
    }
  }

  const first = sliceCommits[0]!;
  const last = sliceCommits[sliceCommits.length - 1]!;
  const shortSha = first.sha.slice(0, 7);
  const spanLabel =
    lo === hi
      ? `${shortSha} · ${first.date.slice(0, 10)} · ${first.message}`
      : `${sliceCommits.length} commits (${first.date.slice(0, 10)} → ${last.date.slice(0, 10)})`;

  return {
    fromIndex: lo,
    toIndex: hi,
    commitCount: sliceCommits.length,
    touchedNodeIds,
    drawnCount: touchedNodeIds.size,
    spanLabel
  };
}
