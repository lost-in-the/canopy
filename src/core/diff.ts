import { sha256Hex } from './sha256.ts';
import type {
  ApplyDiffResult,
  ArchDiffV1,
  ArchEdge,
  ArchGraphV1,
  ArchNode,
  ClaimCheckRecord,
  ClaimReceipt,
  DiffNote,
  DiffScorecard,
  EvidenceKind,
  OpApplyResult,
  OpVerifyResult,
  VerifyDiffResult
} from './types.ts';

function isLive<T extends { status?: string }>(item: T | undefined): item is T {
  return Boolean(item && item.status !== 'removed');
}

function derivedEdgeId(source: string, via: string, target: string, opId: string): string {
  return `e_${sha256Hex(JSON.stringify([source, via, target, opId]))}`;
}

/**
 * Copy-on-write diff application: shallow-clones arrays & only clones nodes/edges that ops mutate,
 * preventing O(N) deep-clone stalls on 20,000+ unit monoliths while keeping `baseGraph` untouched.
 *
 * Enforces:
 * - `isLive()` on every target/endpoint (never revives removed nodes/edges)
 * - Stale `baseGeneration` detection (`staleBase: true`)
 * - Strict allowlist on `update_node.patch` (`label`, `layer`, `badges` only)
 * - Distinct applied `generation` (`<base>+<diffHash>`) so layout caches never collide
 */
export function applyDiff(baseGraph: ArchGraphV1, diff: ArchDiffV1): ApplyDiffResult {
  const staleBase = diff.baseGeneration !== baseGraph.generation;
  const diffHash = sha256Hex(JSON.stringify(diff.operations)).slice(0, 8);

  const nodes = baseGraph.nodes.slice();
  const edges = baseGraph.edges.slice();
  const nodeIndex = new Map<string, number>();
  const edgeIndex = new Map<string, number>();
  const adjEdges = new Map<string, Set<string>>();

  const trackAdj = (edge: ArchEdge) => {
    let s = adjEdges.get(edge.source);
    if (!s) { s = new Set(); adjEdges.set(edge.source, s); }
    s.add(edge.id);
    let t = adjEdges.get(edge.target);
    if (!t) { t = new Set(); adjEdges.set(edge.target, t); }
    t.add(edge.id);
  };

  for (let i = 0; i < nodes.length; i++) nodeIndex.set(nodes[i]!.id, i);
  for (let i = 0; i < edges.length; i++) {
    const e = edges[i]!;
    edgeIndex.set(e.id, i);
    trackAdj(e);
  }

  const getNode = (id: string): ArchNode | undefined => {
    const idx = nodeIndex.get(id);
    return idx === undefined ? undefined : nodes[idx];
  };
  const cowNode = (id: string): ArchNode | undefined => {
    const idx = nodeIndex.get(id);
    if (idx === undefined) return undefined;
    const copy = structuredClone(nodes[idx]!);
    nodes[idx] = copy;
    return copy;
  };
  const getEdge = (id: string): ArchEdge | undefined => {
    const idx = edgeIndex.get(id);
    return idx === undefined ? undefined : edges[idx];
  };
  const cowEdge = (id: string): ArchEdge | undefined => {
    const idx = edgeIndex.get(id);
    if (idx === undefined) return undefined;
    const copy = structuredClone(edges[idx]!);
    edges[idx] = copy;
    return copy;
  };
  const pushNode = (n: ArchNode) => {
    nodeIndex.set(n.id, nodes.length);
    nodes.push(n);
  };
  const pushEdge = (e: ArchEdge) => {
    edgeIndex.set(e.id, edges.length);
    edges.push(e);
    trackAdj(e);
  };

  const liveAttachedEdgeIds = (nodeId: string): string[] => {
    const set = adjEdges.get(nodeId);
    if (!set) return [];
    const out: string[] = [];
    for (const eid of set) {
      const e = getEdge(eid);
      if (isLive(e) && (e.source === nodeId || e.target === nodeId)) out.push(eid);
    }
    return out;
  };

  const notes: DiffNote[] = [];
  const results: OpApplyResult[] = [];

  for (const op of diff.operations) {
    switch (op.op) {
      case 'add_node': {
        const existing = getNode(op.node.id);
        if (isLive(existing)) {
          results.push({ opId: op.opId, op: op.op, status: 'conflict', message: `Node "${op.node.id}" already exists` });
          break;
        }
        const added: ArchNode = { ...structuredClone(op.node), status: 'proposed' };
        if (existing) {
          nodes[nodeIndex.get(op.node.id)!] = added;
        } else {
          pushNode(added);
        }
        results.push({ opId: op.opId, op: op.op, status: 'applied' });
        break;
      }

      case 'update_node': {
        const cur = getNode(op.nodeId);
        if (!isLive(cur)) {
          results.push({ opId: op.opId, op: op.op, status: 'missing', message: `Live node "${op.nodeId}" not found` });
          break;
        }
        if (op.expect?.identifier && cur.identifier !== op.expect.identifier) {
          results.push({ opId: op.opId, op: op.op, status: 'conflict', message: `Expected identifier "${op.expect.identifier}", got "${cur.identifier}"` });
          break;
        }
        if (op.expect?.type && cur.type !== op.expect.type) {
          results.push({ opId: op.opId, op: op.op, status: 'conflict', message: `Expected type "${op.expect.type}", got "${cur.type}"` });
          break;
        }
        const target = cowNode(op.nodeId)!;
        // Strict key allowlist (prevents id hijacking, status spoofing, or __proto__ mutation)
        if (typeof op.patch.label === 'string') target.label = op.patch.label;
        if (typeof op.patch.layer === 'string') target.layer = op.patch.layer;
        if (Array.isArray(op.patch.badges)) target.badges = [...op.patch.badges];
        target.status = target.status === 'proposed' ? 'proposed' : 'modified';
        results.push({ opId: op.opId, op: op.op, status: 'applied' });
        break;
      }

      case 'remove_node': {
        const cur = getNode(op.nodeId);
        if (!isLive(cur)) {
          results.push({ opId: op.opId, op: op.op, status: 'missing', message: `Live node "${op.nodeId}" not found` });
          break;
        }
        const attached = liveAttachedEdgeIds(op.nodeId);
        if (op.cascade === 'fail' && attached.length > 0) {
          results.push({ opId: op.opId, op: op.op, status: 'conflict', message: `Node "${op.nodeId}" still has ${attached.length} attached edge(s)` });
          break;
        }
        const target = cowNode(op.nodeId)!;
        target.status = 'removed';
        for (const eid of attached) {
          const e = cowEdge(eid)!;
          e.status = 'removed';
        }
        results.push({ opId: op.opId, op: op.op, status: 'applied' });
        break;
      }

      case 'move_node': {
        const cur = getNode(op.nodeId);
        if (!isLive(cur)) {
          results.push({ opId: op.opId, op: op.op, status: 'missing', message: `Live node "${op.nodeId}" not found` });
          break;
        }
        const currentGroup = cur.memberships?.[op.groupingMode] ?? null;
        if (op.expect && 'parentGroup' in op.expect && currentGroup !== (op.expect.parentGroup ?? null)) {
          results.push({
            opId: op.opId,
            op: op.op,
            status: 'conflict',
            message: `Expected ${op.groupingMode} "${op.expect.parentGroup}", got "${currentGroup}"`
          });
          break;
        }
        const target = cowNode(op.nodeId)!;
        target.memberships = { ...(target.memberships ?? {}), [op.groupingMode]: op.newParentGroup };
        if (target.status !== 'proposed') target.status = 'modified';
        results.push({ opId: op.opId, op: op.op, status: 'applied' });
        break;
      }

      case 'add_edge': {
        const existing = getEdge(op.edge.id);
        if (isLive(existing)) {
          results.push({ opId: op.opId, op: op.op, status: 'conflict', message: `Edge "${op.edge.id}" already exists` });
          break;
        }
        if (!isLive(getNode(op.edge.source)) || !isLive(getNode(op.edge.target))) {
          results.push({ opId: op.opId, op: op.op, status: 'missing', message: `Live edge endpoints (${op.edge.source} -> ${op.edge.target}) must exist` });
          break;
        }
        const added: ArchEdge = { ...structuredClone(op.edge), status: 'proposed' };
        if (existing) {
          edges[edgeIndex.get(op.edge.id)!] = added;
          trackAdj(added);
        } else {
          pushEdge(added);
        }
        results.push({ opId: op.opId, op: op.op, status: 'applied' });
        break;
      }

      case 'remove_edge': {
        const cur = getEdge(op.edgeId);
        if (!isLive(cur)) {
          results.push({ opId: op.opId, op: op.op, status: 'missing', message: `Live edge "${op.edgeId}" not found` });
          break;
        }
        if (op.expect?.source && cur.source !== op.expect.source) {
          results.push({ opId: op.opId, op: op.op, status: 'conflict', message: 'Edge source mismatch' });
          break;
        }
        if (op.expect?.target && cur.target !== op.expect.target) {
          results.push({ opId: op.opId, op: op.op, status: 'conflict', message: 'Edge target mismatch' });
          break;
        }
        const target = cowEdge(op.edgeId)!;
        target.status = 'removed';
        results.push({ opId: op.opId, op: op.op, status: 'applied' });
        break;
      }

      case 'rewire_edge': {
        const cur = getEdge(op.edgeId);
        if (!isLive(cur)) {
          results.push({ opId: op.opId, op: op.op, status: 'missing', message: `Live edge "${op.edgeId}" not found` });
          break;
        }
        if (op.expect?.source && cur.source !== op.expect.source) {
          results.push({ opId: op.opId, op: op.op, status: 'conflict', message: `Expected source "${op.expect.source}", got "${cur.source}"` });
          break;
        }
        if (op.expect?.target && cur.target !== op.expect.target) {
          results.push({ opId: op.opId, op: op.op, status: 'conflict', message: `Expected target "${op.expect.target}", got "${cur.target}"` });
          break;
        }
        const nextSource = op.newSource ?? cur.source;
        const nextTarget = op.newTarget ?? cur.target;
        const nextVia = op.newVia ?? cur.via;
        if (!isLive(getNode(nextSource)) || !isLive(getNode(nextTarget))) {
          results.push({ opId: op.opId, op: op.op, status: 'missing', message: 'Rewire target/source node is missing or removed' });
          break;
        }
        // If rewiring a proposed edge, mutate it in place so we don't show a fake "removed" base edge
        if (cur.status === 'proposed') {
          const target = cowEdge(op.edgeId)!;
          target.source = nextSource;
          target.target = nextTarget;
          target.via = nextVia;
          if (op.newAsync !== undefined) target.async = op.newAsync;
          trackAdj(target);
        } else {
          const oldCopy = cowEdge(op.edgeId)!;
          oldCopy.status = 'removed';
          const rewired: ArchEdge = {
            ...structuredClone(cur),
            id: derivedEdgeId(nextSource, nextVia, nextTarget, op.opId),
            source: nextSource,
            target: nextTarget,
            via: nextVia,
            async: op.newAsync ?? cur.async,
            status: 'proposed'
          };
          pushEdge(rewired);
        }
        results.push({ opId: op.opId, op: op.op, status: 'applied' });
        break;
      }

      case 'split_node': {
        const src = getNode(op.sourceId);
        if (!isLive(src)) {
          results.push({ opId: op.opId, op: op.op, status: 'missing', message: `Live source node "${op.sourceId}" not found` });
          break;
        }
        if (!Array.isArray(op.into) || op.into.length === 0) {
          results.push({ opId: op.opId, op: op.op, status: 'conflict', message: 'split_node.into must be non-empty' });
          break;
        }
        // Validate all edgeAssignment targets before mutating!
        const futureLiveIds = new Set<string>(op.into.map((n) => n.id));
        const assignmentEntries = Object.entries(op.edgeAssignment ?? {});
        let badAssignment: string | null = null;
        for (const [eId, assign] of assignmentEntries) {
          const edge = getEdge(eId);
          if (!isLive(edge)) { badAssignment = `Edge "${eId}" is missing or removed`; break; }
          const ns = assign.newSource ?? edge.source;
          const nt = assign.newTarget ?? edge.target;
          if (!futureLiveIds.has(ns) && !isLive(getNode(ns))) { badAssignment = `Invalid newSource "${ns}"`; break; }
          if (!futureLiveIds.has(nt) && !isLive(getNode(nt))) { badAssignment = `Invalid newTarget "${nt}"`; break; }
        }
        if (badAssignment) {
          results.push({ opId: op.opId, op: op.op, status: 'conflict', message: badAssignment });
          break;
        }

        for (const n of op.into) {
          if (!isLive(getNode(n.id))) {
            pushNode({ ...structuredClone(n), status: 'proposed' });
          }
        }
        const assignedEdgeIds = new Set<string>();
        for (const [eId, assign] of assignmentEntries) {
          assignedEdgeIds.add(eId);
          const orig = cowEdge(eId)!;
          orig.status = 'removed';
          const ns = assign.newSource ?? orig.source;
          const nt = assign.newTarget ?? orig.target;
          pushEdge({
            ...structuredClone(orig),
            id: derivedEdgeId(ns, orig.via, nt, `${op.opId}:${eId}`),
            source: ns,
            target: nt,
            status: 'proposed'
          });
        }
        const srcMut = cowNode(op.sourceId)!;
        if (op.removeSource) {
          srcMut.status = 'removed';
          // Cascade-remove any unassigned live edges so no edge dangles on a removed node
          for (const eid of liveAttachedEdgeIds(op.sourceId)) {
            if (!assignedEdgeIds.has(eid)) {
              const e = cowEdge(eid)!;
              e.status = 'removed';
            }
          }
        } else if (srcMut.status !== 'proposed') {
          srcMut.status = 'modified';
        }
        results.push({ opId: op.opId, op: op.op, status: 'applied' });
        break;
      }

      case 'merge_nodes': {
        const missing = op.sourceIds.filter((id) => !isLive(getNode(id)));
        if (missing.length > 0) {
          results.push({ opId: op.opId, op: op.op, status: 'missing', message: `Missing or removed merge sources: ${missing.join(', ')}` });
          break;
        }
        if (!isLive(getNode(op.into.id))) {
          pushNode({ ...structuredClone(op.into), status: 'proposed' });
        }
        const mergedSet = new Set(op.sourceIds);
        const touchedEdges = new Set<string>();
        for (const id of op.sourceIds) {
          for (const eid of liveAttachedEdgeIds(id)) touchedEdges.add(eid);
          if (id !== op.into.id) {
            const n = cowNode(id)!;
            n.status = 'removed';
          }
        }
        for (const eid of touchedEdges) {
          const e = getEdge(eid);
          if (!isLive(e)) continue;
          const touchesSrc = mergedSet.has(e.source) && e.source !== op.into.id;
          const touchesTgt = mergedSet.has(e.target) && e.target !== op.into.id;
          if (!touchesSrc && !touchesTgt) continue;
          const orig = cowEdge(eid)!;
          orig.status = 'removed';
          const newSrc = touchesSrc ? op.into.id : orig.source;
          const newTgt = touchesTgt ? op.into.id : orig.target;
          if (newSrc !== newTgt) {
            pushEdge({
              ...structuredClone(orig),
              id: derivedEdgeId(newSrc, orig.via, newTgt, `${op.opId}:${eid}`),
              source: newSrc,
              target: newTgt,
              status: 'proposed'
            });
          }
        }
        results.push({ opId: op.opId, op: op.op, status: 'applied' });
        break;
      }

      case 'add_note': {
        notes.push({ opId: op.opId, targetId: op.targetId, text: op.text, opRef: op.opRef });
        results.push({ opId: op.opId, op: op.op, status: 'applied' });
        break;
      }
    }
  }

  let nextMeta = baseGraph.meta;
  if (baseGraph.meta?.snapshotBinding !== undefined) {
    nextMeta = { ...baseGraph.meta };
    nextMeta.snapshotBinding = undefined;
  }

  return {
    graph: {
      ...baseGraph,
      ...(nextMeta !== undefined ? { meta: nextMeta } : {}),
      generation: `${baseGraph.generation}+${diffHash}`,
      nodes,
      edges
    },
    notes,
    results,
    staleBase,
    hasConflicts: results.some((r) => r.status !== 'applied')
  };
}

/**
 * Closed-loop PR verification: indexes edges by `(source, target, via)` for O(1) lookups
 * and validates base existence + attribute/async changes accurately.
 */
export function verifyDiff(baseGraph: ArchGraphV1, diff: ArchDiffV1, newGraph: ArchGraphV1): VerifyDiffResult {
  const baseNodes = new Map(baseGraph.nodes.map((n) => [n.id, n]));
  const baseEdges = new Map(baseGraph.edges.map((e) => [e.id, e]));
  const newNodes = new Map(newGraph.nodes.map((n) => [n.id, n]));
  const newEdges = new Map(newGraph.edges.map((e) => [e.id, e]));

  const newEdgeTriples = new Map<string, ArchEdge[]>();
  const newEdgePairs = new Map<string, ArchEdge[]>();
  for (const e of newGraph.edges) {
    const tk = `${e.source}\0${e.target}\0${e.via}`;
    const pk = `${e.source}\0${e.target}`;
    let tArr = newEdgeTriples.get(tk);
    if (!tArr) { tArr = []; newEdgeTriples.set(tk, tArr); }
    tArr.push(e);
    let pArr = newEdgePairs.get(pk);
    if (!pArr) { pArr = []; newEdgePairs.set(pk, pArr); }
    pArr.push(e);
  }

  const findMatchingEdges = (source: string, target: string, via?: string): ArchEdge[] =>
    (via ? newEdgeTriples.get(`${source}\0${target}\0${via}`) : newEdgePairs.get(`${source}\0${target}`)) ?? [];

  const results: OpVerifyResult[] = [];

  for (const op of diff.operations) {
    switch (op.op) {
      case 'add_node': {
        const exists = newNodes.has(op.node.id);
        results.push({
          opId: op.opId,
          op: op.op,
          status: exists ? 'realized' : 'unrealized',
          detail: exists
            ? `Node ${op.node.identifier} (${op.node.type}) exists in new graph`
            : `Node ${op.node.identifier} (${op.node.type}) not found in new graph`
        });
        break;
      }

      case 'remove_node': {
        if (!baseNodes.has(op.nodeId)) {
          results.push({ opId: op.opId, op: op.op, status: 'unrealized', detail: `Node ${op.nodeId} was not in base graph` });
          break;
        }
        const gone = !newNodes.has(op.nodeId);
        results.push({
          opId: op.opId,
          op: op.op,
          status: gone ? 'realized' : 'unrealized',
          detail: gone ? `Node ${op.nodeId} removed` : `Node ${op.nodeId} still exists`
        });
        break;
      }

      case 'update_node': {
        const n = newNodes.get(op.nodeId);
        if (!n) {
          results.push({ opId: op.opId, op: op.op, status: 'unrealized', detail: `Node ${op.nodeId} missing` });
          break;
        }
        const ok =
          (op.patch.label === undefined || n.label === op.patch.label) &&
          (op.patch.layer === undefined || n.layer === op.patch.layer);
        results.push({
          opId: op.opId,
          op: op.op,
          status: ok ? 'realized' : 'unrealized',
          detail: ok ? `Node ${op.nodeId} matches updated attributes` : `Node ${op.nodeId} attributes do not match patch`
        });
        break;
      }

      case 'move_node': {
        const n = newNodes.get(op.nodeId);
        const cur = n?.memberships?.[op.groupingMode];
        const ok = cur === op.newParentGroup;
        results.push({
          opId: op.opId,
          op: op.op,
          status: ok ? 'realized' : 'unrealized',
          detail: ok
            ? `Node ${op.nodeId} moved to ${op.groupingMode}=${op.newParentGroup}`
            : `Expected ${op.groupingMode}=${op.newParentGroup}, got ${String(cur)}`
        });
        break;
      }

      case 'add_edge': {
        const ok = newEdges.has(op.edge.id) || findMatchingEdges(op.edge.source, op.edge.target, op.edge.via).length > 0;
        results.push({
          opId: op.opId,
          op: op.op,
          status: ok ? 'realized' : 'unrealized',
          detail: ok ? `Edge ${op.edge.source} -> ${op.edge.target} exists` : 'Proposed edge missing in new graph'
        });
        break;
      }

      case 'remove_edge': {
        if (!baseEdges.has(op.edgeId)) {
          results.push({ opId: op.opId, op: op.op, status: 'unrealized', detail: `Edge ${op.edgeId} was not in base graph` });
          break;
        }
        const gone = !newEdges.has(op.edgeId);
        results.push({
          opId: op.opId,
          op: op.op,
          status: gone ? 'realized' : 'unrealized',
          detail: gone ? `Edge ${op.edgeId} removed` : `Edge ${op.edgeId} still present`
        });
        break;
      }

      case 'rewire_edge': {
        const old = baseEdges.get(op.edgeId);
        if (!old) {
          results.push({ opId: op.opId, op: op.op, status: 'unrealized', detail: `Base edge ${op.edgeId} missing` });
          break;
        }
        const expectedSrc = op.newSource ?? old.source;
        const expectedTgt = op.newTarget ?? old.target;
        const expectedVia = op.newVia ?? old.via;
        const sameIdentity = expectedSrc === old.source && expectedTgt === old.target && expectedVia === old.via;

        const matched = findMatchingEdges(expectedSrc, expectedTgt, expectedVia).filter(
          (e) => op.newAsync === undefined || Boolean(e.async) === op.newAsync
        );
        const newPresent = matched.length > 0;
        const oldGone = sameIdentity ? true : !newEdges.has(op.edgeId);
        const status = oldGone && newPresent ? 'realized' : oldGone || newPresent ? 'partial' : 'unrealized';
        results.push({
          opId: op.opId,
          op: op.op,
          status,
          detail: `oldGone=${oldGone}, newEdgePresent=${newPresent}`
        });
        break;
      }

      case 'split_node': {
        if (!Array.isArray(op.into) || op.into.length === 0) {
          results.push({ opId: op.opId, op: op.op, status: 'unrealized', detail: 'split_node has empty into[]' });
          break;
        }
        const createdCount = op.into.filter((n) => newNodes.has(n.id)).length;
        const srcOk = !op.removeSource || !newNodes.has(op.sourceId);
        const assignments = Object.entries(op.edgeAssignment ?? {});
        const edgesOk = assignments.every(([eId, a]) => {
          const orig = baseEdges.get(eId);
          if (!orig) return false;
          return findMatchingEdges(a.newSource ?? orig.source, a.newTarget ?? orig.target, orig.via).length > 0;
        });
        const status =
          createdCount === op.into.length && srcOk && edgesOk
            ? 'realized'
            : createdCount > 0
              ? 'partial'
              : 'unrealized';
        results.push({
          opId: op.opId,
          op: op.op,
          status,
          detail: `Created ${createdCount}/${op.into.length} targets, sourceRemovalOk=${srcOk}, edgesOk=${edgesOk}`
        });
        break;
      }

      case 'merge_nodes': {
        const intoOk = newNodes.has(op.into.id);
        const oldGone = op.sourceIds.filter((id) => id !== op.into.id).every((id) => !newNodes.has(id));
        const status = intoOk && oldGone ? 'realized' : intoOk || oldGone ? 'partial' : 'unrealized';
        results.push({
          opId: op.opId,
          op: op.op,
          status,
          detail: `mergedNodePresent=${intoOk}, oldSourcesRemoved=${oldGone}`
        });
        break;
      }

      case 'add_note': {
        results.push({ opId: op.opId, op: op.op, status: 'info', detail: `Note: "${op.text}"` });
        break;
      }
    }
  }

  // Attach explicit structuralBasis and claim-level receipt to each verification row
  // without altering what structural "realized" means.
  const opById = new Map(diff.operations.map((op) => [op.opId, op]));
  for (const r of results) {
    const srcOp = opById.get(r.opId);
    r.structuralBasis =
      r.op === 'add_note'
        ? 'note_only'
        : r.op === 'update_node' || r.op === 'move_node'
          ? 'property_match'
          : r.op === 'add_edge' || r.op === 'remove_edge' || r.op === 'rewire_edge'
            ? 'edge_match'
            : 'id_match';
    if (srcOp?.receipt) {
      r.receipt = srcOp.receipt;
    }
  }

  const summary = {
    realized: results.filter((r) => r.status === 'realized').length,
    unrealized: results.filter((r) => r.status === 'unrealized').length,
    partial: results.filter((r) => r.status === 'partial').length,
    info: results.filter((r) => r.status === 'info').length
  };

  return {
    baseGeneration: diff.baseGeneration,
    newGeneration: newGraph.generation,
    title: diff.title,
    allRealized: summary.unrealized === 0 && summary.partial === 0,
    summary,
    results
  };
}

/**
 * Dynamically computes a quantitative Architectural Delta Scorecard between `baseGraph`
 * and `appliedGraph` for an `arch.diff.v1` proposal (zero hardcoded numbers).
 *
 * Synchronous reverse blast traverses only live, non-async incoming edges up to 2 hops,
 * so decoupling a synchronous call behind an async queue accurately reflects the blast reduction.
 */
export function computeDiffScorecard(
  baseGraph: ArchGraphV1,
  diff: ArchDiffV1,
  appliedGraph: ArchGraphV1
): DiffScorecard {
  const countMetrics = (g: ArchGraphV1) => {
    const clusterOf = new Map<string, string>();
    for (const n of g.nodes) {
      if (n.status === 'removed') continue;
      clusterOf.set(n.id, n.memberships?.domainCluster ?? '');
    }
    let sync = 0;
    let asyncEdges = 0;
    let crossBoundary = 0;
    for (const e of g.edges) {
      if (e.status === 'removed') continue;
      if (e.async) asyncEdges++;
      else sync++;
      const sc = clusterOf.get(e.source);
      const tc = clusterOf.get(e.target);
      if (sc && tc && sc !== tc) crossBoundary++;
    }
    return { sync, asyncEdges, crossBoundary };
  };

  const baseM = countMetrics(baseGraph);
  const appM = countMetrics(appliedGraph);

  let nodesAdded = 0;
  let nodesRemoved = 0;
  for (const n of appliedGraph.nodes) {
    if (n.status === 'proposed') nodesAdded++;
    else if (n.status === 'removed') nodesRemoved++;
  }

  // Pick primary target of the diff (target of first removed/rewired edge, else first modified/proposed node)
  let focusId: string | null = null;
  for (const op of diff.operations) {
    if (op.op === 'remove_edge' || op.op === 'rewire_edge') {
      const baseEdge = baseGraph.edges.find((e) => e.id === op.edgeId);
      if (baseEdge) {
        focusId = baseEdge.target;
        break;
      }
    }
  }
  if (!focusId) {
    for (const op of diff.operations) {
      if (op.op === 'add_edge') { focusId = op.edge.target; break; }
      if (op.op === 'update_node' || op.op === 'move_node' || op.op === 'remove_node') { focusId = op.nodeId; break; }
      if (op.op === 'add_node') { focusId = op.node.id; break; }
    }
  }

  const syncReverseBlast = (g: ArchGraphV1, startId: string | null, maxHops = 2): number => {
    if (!startId) return 0;
    const liveNodes = new Set(g.nodes.filter((n) => n.status !== 'removed').map((n) => n.id));
    if (!liveNodes.has(startId)) return 0;
    const revAdj = new Map<string, string[]>();
    for (const e of g.edges) {
      if (e.status === 'removed' || e.async) continue;
      if (
        e.via === 'inheritance' ||
        e.via === 'route_dispatch' ||
        e.via === 'view_render' ||
        e.via === 'table' ||
        e.via === 'drawn_in'
      ) continue;
      if (!liveNodes.has(e.source) || !liveNodes.has(e.target)) continue;
      let list = revAdj.get(e.target);
      if (!list) { list = []; revAdj.set(e.target, list); }
      list.push(e.source);
    }
    const dist = new Map<string, number>([[startId, 0]]);
    const queue: string[] = [startId];
    let head = 0;
    while (head < queue.length) {
      const cur = queue[head++]!;
      const d = dist.get(cur)!;
      if (d >= maxHops) continue;
      for (const prev of revAdj.get(cur) ?? []) {
        if (!dist.has(prev)) {
          dist.set(prev, d + 1);
          queue.push(prev);
        }
      }
    }
    return Math.max(0, dist.size - 1);
  };

  const focusNode = focusId
    ? appliedGraph.nodes.find((n) => n.id === focusId) ?? baseGraph.nodes.find((n) => n.id === focusId)
    : undefined;

  return {
    syncDelta: appM.sync - baseM.sync,
    asyncDelta: appM.asyncEdges - baseM.asyncEdges,
    crossBoundaryDelta: appM.crossBoundary - baseM.crossBoundary,
    nodesAdded,
    nodesRemoved,
    focusLabel: focusNode ? (focusNode.label ?? focusNode.identifier) : undefined,
    reverseBlastBefore: syncReverseBlast(baseGraph, focusId, 2),
    reverseBlastAfter: syncReverseBlast(appliedGraph, focusId, 2)
  };
}

/** Formats a single claim-level check record, explicitly returning "Not checked" when absent. */
export function formatClaimCheck(record?: ClaimCheckRecord): string {
  if (!record || record.status === 'not_checked') return 'Not checked';
  const base =
    record.status === 'verified'
      ? 'Verified'
      : record.status === 'failed'
        ? 'Failed'
        : record.status === 'bounded_none'
          ? 'No row within bounds'
          : 'Stale';
  const extras = [
    record.maxHops !== undefined ? `≤${record.maxHops} hops` : '',
    record.source ?? '',
    record.detail ?? ''
  ].filter(Boolean);
  return extras.length > 0 ? `${base} (${extras.join(' · ')})` : base;
}

/** Formats a concise claim-level receipt readout keeping structural realization separate from runtime checks. */
export function formatReceiptSummary(receipt?: ClaimReceipt, evidence?: EvidenceKind): string {
  const parts: string[] = [];
  if (receipt?.snapshot) parts.push(`Snapshot: ${receipt.snapshot}`);
  if (receipt?.extraction) parts.push(`Extraction: ${formatClaimCheck(receipt.extraction)}`);
  if (receipt?.focusBound) parts.push(`Focus: ${formatClaimCheck(receipt.focusBound)}`);
  const runtimeTxt =
    receipt?.runtime
      ? formatClaimCheck(receipt.runtime)
      : evidence === 'runtime'
        ? 'Observed (runtime span)'
        : 'Not checked';
  parts.push(`Runtime: ${runtimeTxt}`);
  if (receipt?.assertionDelta) {
    const prov = receipt.provenance ? ` [${receipt.provenance}]` : '';
    parts.push(`Assertion: ${receipt.assertionDelta}${prov}`);
  } else if (receipt?.provenance) {
    parts.push(`Provenance: ${receipt.provenance}`);
  }
  return parts.join(' · ');
}
