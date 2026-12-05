import { canopyEdgeId, canopyNodeId } from './ids.ts';
import type {
  AllowedNodePatch,
  ArchDiffV1,
  ArchGraphV1,
  DiffAuthor,
  DiffOperation,
  GroupingMode
} from './types.ts';

const MAX_HISTORY = 64;

export interface DiffDraft {
  baseGeneration: string;
  title: string;
  author: DiffAuthor;
  operations: DiffOperation[];
  undoStack: DiffOperation[][];
  redoStack: DiffOperation[][];
  nextOpSeq: number;
}

function nextSequenceFromOps(ops: DiffOperation[]): number {
  let max = ops.length;
  for (const op of ops) {
    const m = /^op_(\d+)$/.exec(op.opId);
    if (m) {
      const n = Number(m[1]);
      if (Number.isFinite(n) && n > max) max = n;
    }
  }
  return max + 1;
}

function allocateOpId(draft: DiffDraft): { opId: string; nextOpSeq: number } {
  const used = new Set(draft.operations.map((o) => o.opId));
  let seq = draft.nextOpSeq;
  while (used.has(`op_${seq}`)) seq++;
  return { opId: `op_${seq}`, nextOpSeq: seq + 1 };
}

function pushHistory(draft: DiffDraft, nextOps: DiffOperation[], nextOpSeq = draft.nextOpSeq): DiffDraft {
  const undoStack = [...draft.undoStack, structuredClone(draft.operations)];
  if (undoStack.length > MAX_HISTORY) undoStack.shift();
  return {
    ...draft,
    operations: nextOps,
    undoStack,
    redoStack: [],
    nextOpSeq
  };
}

export function createDiffDraft(
  baseGraph: Pick<ArchGraphV1, 'generation'>,
  initialDiff?: ArchDiffV1 | null,
  opts?: { title?: string; author?: DiffAuthor }
): DiffDraft {
  const ops = initialDiff ? structuredClone(initialDiff.operations) : [];
  return {
    baseGeneration: initialDiff?.baseGeneration ?? baseGraph.generation,
    title: initialDiff?.title ?? opts?.title ?? 'Architecture Proposal',
    author: initialDiff?.author ? structuredClone(initialDiff.author) : (opts?.author ?? { type: 'human', name: 'architect' }),
    operations: ops,
    undoStack: [],
    redoStack: [],
    nextOpSeq: nextSequenceFromOps(ops)
  };
}

export function draftToDiff(draft: DiffDraft): ArchDiffV1 {
  return {
    schemaVersion: 'arch.diff.v1',
    baseGeneration: draft.baseGeneration,
    title: draft.title.trim() || 'Architecture Proposal',
    author: structuredClone(draft.author),
    operations: structuredClone(draft.operations)
  };
}

export function draftSetMeta(draft: DiffDraft, meta: { title?: string; author?: DiffAuthor }): DiffDraft {
  return {
    ...draft,
    title: meta.title !== undefined ? meta.title : draft.title,
    author: meta.author !== undefined ? structuredClone(meta.author) : draft.author
  };
}

export function draftCanUndo(draft: DiffDraft): boolean {
  return draft.undoStack.length > 0;
}

export function draftCanRedo(draft: DiffDraft): boolean {
  return draft.redoStack.length > 0;
}

export function draftUndo(draft: DiffDraft): DiffDraft {
  if (draft.undoStack.length === 0) return draft;
  const undoStack = draft.undoStack.slice(0, -1);
  const prev = draft.undoStack[draft.undoStack.length - 1]!;
  const redoStack = [...draft.redoStack, structuredClone(draft.operations)];
  return {
    ...draft,
    operations: structuredClone(prev),
    undoStack,
    redoStack
  };
}

export function draftRedo(draft: DiffDraft): DiffDraft {
  if (draft.redoStack.length === 0) return draft;
  const redoStack = draft.redoStack.slice(0, -1);
  const next = draft.redoStack[draft.redoStack.length - 1]!;
  const undoStack = [...draft.undoStack, structuredClone(draft.operations)];
  return {
    ...draft,
    operations: structuredClone(next),
    undoStack,
    redoStack
  };
}

export function draftReset(draft: DiffDraft): DiffDraft {
  if (draft.operations.length === 0) return draft;
  return pushHistory(draft, []);
}

export function draftAddNode(
  draft: DiffDraft,
  input: {
    identifier: string;
    type: string;
    label?: string;
    layer?: string;
    memberships?: Partial<Record<GroupingMode, string>>;
    rationale?: string;
  }
): { draft: DiffDraft; nodeId: string; opId: string } {
  const identifier = input.identifier.trim();
  const type = input.type.trim() || 'service';
  if (!identifier) throw new Error('Node identifier is required');
  const nodeId = canopyNodeId(identifier, type);
  const label = input.label?.trim() || identifier.split('::').pop() || identifier;
  const { opId, nextOpSeq } = allocateOpId(draft);
  const op: DiffOperation = {
    opId,
    op: 'add_node',
    node: {
      id: nodeId,
      identifier,
      type,
      label,
      ...(input.layer ? { layer: input.layer } : {}),
      ...(input.memberships ? { memberships: { ...input.memberships } } : {})
    },
    ...(input.rationale?.trim() ? { rationale: input.rationale.trim() } : {})
  };
  return {
    draft: pushHistory(draft, [...draft.operations, op], nextOpSeq),
    nodeId,
    opId
  };
}

export function draftUpdateNode(
  draft: DiffDraft,
  input: {
    nodeId: string;
    patch: AllowedNodePatch;
    expect?: { identifier?: string; type?: string };
    rationale?: string;
  }
): { draft: DiffDraft; opId: string } {
  const { opId, nextOpSeq } = allocateOpId(draft);
  const patch: AllowedNodePatch = {};
  if (typeof input.patch.label === 'string' && input.patch.label.trim()) patch.label = input.patch.label.trim();
  if (typeof input.patch.layer === 'string' && input.patch.layer.trim()) patch.layer = input.patch.layer.trim();
  if (Array.isArray(input.patch.badges)) patch.badges = [...input.patch.badges];
  const op: DiffOperation = {
    opId,
    op: 'update_node',
    nodeId: input.nodeId,
    ...(input.expect ? { expect: { ...input.expect } } : {}),
    patch,
    ...(input.rationale?.trim() ? { rationale: input.rationale.trim() } : {})
  };
  return {
    draft: pushHistory(draft, [...draft.operations, op], nextOpSeq),
    opId
  };
}

export function draftMoveNode(
  draft: DiffDraft,
  input: {
    nodeId: string;
    groupingMode: GroupingMode;
    newParentGroup: string;
    expect?: { parentGroup?: string | null };
    rationale?: string;
  }
): { draft: DiffDraft; opId: string } {
  const newParentGroup = input.newParentGroup.trim();
  if (!newParentGroup) throw new Error('Target group name is required');
  const { opId, nextOpSeq } = allocateOpId(draft);
  const op: DiffOperation = {
    opId,
    op: 'move_node',
    nodeId: input.nodeId,
    groupingMode: input.groupingMode,
    newParentGroup,
    ...(input.expect ? { expect: { ...input.expect } } : {}),
    ...(input.rationale?.trim() ? { rationale: input.rationale.trim() } : {})
  };
  return {
    draft: pushHistory(draft, [...draft.operations, op], nextOpSeq),
    opId
  };
}

export function draftRemoveNode(
  draft: DiffDraft,
  input: {
    nodeId: string;
    cascade?: 'edges' | 'fail';
    rationale?: string;
  }
): { draft: DiffDraft; opId: string } {
  const { opId, nextOpSeq } = allocateOpId(draft);
  const op: DiffOperation = {
    opId,
    op: 'remove_node',
    nodeId: input.nodeId,
    cascade: input.cascade ?? 'edges',
    ...(input.rationale?.trim() ? { rationale: input.rationale.trim() } : {})
  };
  return {
    draft: pushHistory(draft, [...draft.operations, op], nextOpSeq),
    opId
  };
}

export function draftAddEdge(
  draft: DiffDraft,
  graph: Pick<ArchGraphV1, 'nodes'>,
  input: {
    source: string;
    target: string;
    via: string;
    async?: boolean;
    label?: string;
    rationale?: string;
  }
): { draft: DiffDraft; edgeId: string; opId: string } {
  const via = input.via.trim() || 'call';
  if (!input.source || !input.target) throw new Error('Source and target nodes are required');
  if (input.source === input.target) throw new Error('Self-loop edges cannot be proposed from the quick editor');
  const srcNode = graph.nodes.find((n) => n.id === input.source);
  const tgtNode = graph.nodes.find((n) => n.id === input.target);
  const edgeId = canopyEdgeId(
    [srcNode?.identifier ?? input.source, srcNode?.type ?? 'unit'],
    via,
    [tgtNode?.identifier ?? input.target, tgtNode?.type ?? 'unit']
  );
  const { opId, nextOpSeq } = allocateOpId(draft);
  const op: DiffOperation = {
    opId,
    op: 'add_edge',
    edge: {
      id: edgeId,
      source: input.source,
      target: input.target,
      via,
      ...(input.async ? { async: true } : {}),
      ...(input.label?.trim() ? { label: input.label.trim() } : {})
    },
    ...(input.rationale?.trim() ? { rationale: input.rationale.trim() } : {})
  };
  return {
    draft: pushHistory(draft, [...draft.operations, op], nextOpSeq),
    edgeId,
    opId
  };
}

export function draftRemoveEdge(
  draft: DiffDraft,
  input: {
    edgeId: string;
    expect?: { source?: string; target?: string };
    rationale?: string;
  }
): { draft: DiffDraft; opId: string } {
  const { opId, nextOpSeq } = allocateOpId(draft);
  const op: DiffOperation = {
    opId,
    op: 'remove_edge',
    edgeId: input.edgeId,
    ...(input.expect ? { expect: { ...input.expect } } : {}),
    ...(input.rationale?.trim() ? { rationale: input.rationale.trim() } : {})
  };
  return {
    draft: pushHistory(draft, [...draft.operations, op], nextOpSeq),
    opId
  };
}

export function draftRewireEdge(
  draft: DiffDraft,
  input: {
    edgeId: string;
    expect?: { source?: string; target?: string };
    newSource?: string;
    newTarget?: string;
    newVia?: string;
    newAsync?: boolean;
    rationale?: string;
  }
): { draft: DiffDraft; opId: string } {
  const { opId, nextOpSeq } = allocateOpId(draft);
  const op: DiffOperation = {
    opId,
    op: 'rewire_edge',
    edgeId: input.edgeId,
    ...(input.expect ? { expect: { ...input.expect } } : {}),
    ...(input.newSource ? { newSource: input.newSource } : {}),
    ...(input.newTarget ? { newTarget: input.newTarget } : {}),
    ...(input.newVia ? { newVia: input.newVia } : {}),
    ...(input.newAsync !== undefined ? { newAsync: input.newAsync } : {}),
    ...(input.rationale?.trim() ? { rationale: input.rationale.trim() } : {})
  };
  return {
    draft: pushHistory(draft, [...draft.operations, op], nextOpSeq),
    opId
  };
}

export function draftAddNote(
  draft: DiffDraft,
  input: {
    targetId: string;
    text: string;
    opRef?: string;
  }
): { draft: DiffDraft; opId: string } {
  const text = input.text.trim();
  if (!text) throw new Error('Note text is required');
  const { opId, nextOpSeq } = allocateOpId(draft);
  const op: DiffOperation = {
    opId,
    op: 'add_note',
    targetId: input.targetId,
    text,
    ...(input.opRef ? { opRef: input.opRef } : {})
  };
  return {
    draft: pushHistory(draft, [...draft.operations, op], nextOpSeq),
    opId
  };
}

export function draftDeleteOp(draft: DiffDraft, opId: string): DiffDraft {
  const next = draft.operations.filter((o) => o.opId !== opId);
  if (next.length === draft.operations.length) return draft;
  return pushHistory(draft, next);
}

export function describeDiffOperation(
  op: DiffOperation,
  labelOf?: (id: string) => string,
  edgeLabelOf?: (id: string) => string | undefined
): { badge: string; summary: string; kind: 'add' | 'remove' | 'modify' | 'note' } {
  const name = (id: string) => labelOf?.(id) ?? id.slice(0, 12);
  switch (op.op) {
    case 'add_node':
      return { badge: '+ NODE', summary: `${op.node.identifier} (${op.node.type})`, kind: 'add' };
    case 'update_node':
      return { badge: '~ NODE', summary: `Update ${name(op.nodeId)}`, kind: 'modify' };
    case 'move_node':
      return { badge: '→ MOVE', summary: `${name(op.nodeId)} → ${op.newParentGroup}`, kind: 'modify' };
    case 'remove_node':
      return { badge: '− NODE', summary: `Remove ${name(op.nodeId)}`, kind: 'remove' };
    case 'add_edge':
      return {
        badge: '+ EDGE',
        summary: `${name(op.edge.source)} → ${name(op.edge.target)} (${op.edge.via}${op.edge.async ? ', async' : ''})`,
        kind: 'add'
      };
    case 'remove_edge': {
      const edgeDesc = edgeLabelOf?.(op.edgeId);
      return { badge: '− EDGE', summary: edgeDesc ? `Remove ${edgeDesc}` : `Remove edge ${op.edgeId.slice(0, 12)}`, kind: 'remove' };
    }
    case 'rewire_edge':
      return {
        badge: '~ EDGE',
        summary: `Rewire → ${op.newTarget ? name(op.newTarget) : op.newVia ?? 'updated'}${op.newAsync ? ' (async)' : ''}`,
        kind: 'modify'
      };
    case 'split_node':
      return { badge: '⑂ SPLIT', summary: `${name(op.sourceId)} → ${op.into.length} units`, kind: 'modify' };
    case 'merge_nodes':
      return { badge: '⋈ MERGE', summary: `${op.sourceIds.length} units → ${op.into.identifier}`, kind: 'modify' };
    case 'add_note':
      return { badge: '✎ NOTE', summary: `${name(op.targetId)}: "${op.text}"`, kind: 'note' };
  }
}
