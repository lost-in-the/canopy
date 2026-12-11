import { WOODS_MAP_ID_OPTIONS } from './adapters/woods-map.ts';
import { canopyEdgeId, canopyNodeId, compareCodePoints, isSyntheticId, type IdEncodingOptions } from './ids.ts';
import { sha256Hex } from './sha256.ts';
import type {
  ArchAnnotation,
  ArchDiffV1,
  ArchEdge,
  ArchFlow,
  ArchGraphV1,
  ArchNode,
  ArchStateMachine,
  ClaimReceipt,
  DefaultArchitectureView,
  DiffOperation,
  EvidenceKind,
  FlowScenario,
  FlowSpan,
  GroupingMode,
  NodeMemberships,
  NodeStatus,
  StateTransition
} from './types.ts';
import { collectDiffWarnings, validateDiff, validateGraph, type ValidationIssue } from './validate.ts';

export interface AuthoringNodeInput {
  key?: string;
  identifier?: string;
  id?: string;
  label?: string;
  kind?: string;
  type?: string;
  group?: string;
  package?: string;
  namespace?: string;
  environment?: string;
  layer?: string;
  filePath?: string | null;
  status?: NodeStatus;
  badges?: string[];
  summary?: string;
  fields?: string[];
  details?: ArchNode['details'];
  metrics?: ArchNode['metrics'];
}

export interface AuthoringEdgeInput {
  key?: string;
  id?: string;
  from?: string;
  source?: string;
  to?: string;
  target?: string;
  via?: string;
  label?: string;
  kind?: string;
  async?: boolean;
  evidence?: EvidenceKind;
  status?: NodeStatus;
}

export interface AuthoringFlowStepInput {
  id?: string;
  from: string;
  to: string;
  kind?: FlowSpan['kind'];
  label?: string;
  boundary?: FlowSpan['boundary'];
  triggerPhase?: string;
  fragment?: FlowSpan['fragment'];
  condition?: string;
  branch?: string;
  after?: string | string[];
  links?: string[];
  repeat?: FlowSpan['repeat'];
  scenarioIds?: string[];
  startMs?: number;
  durationMs?: number;
  attributes?: FlowSpan['attributes'];
  receipt?: ClaimReceipt;
  evidence?: EvidenceKind;
}

export interface AuthoringFlowInput {
  id?: string;
  title: string;
  kind?: 'scenario' | 'trace';
  trigger?: string;
  scenarios?: FlowScenario[];
  steps?: AuthoringFlowStepInput[];
  spans?: FlowSpan[];
}

export interface AuthoringStateInput {
  id?: string;
  owner?: string;
  ownerId?: string;
  field: string;
  initial?: string;
  values: string[];
  transitionsKnown?: boolean;
  transitions: StateTransition[];
}

export interface AuthoringAnnotationInput {
  id?: string;
  title?: string;
  body: string;
  target?: string;
  targetId?: string;
  kind?: ArchAnnotation['kind'];
}

export interface AuthoringGraphDoc {
  $schema?: 'canopy.author.v1';
  title?: string;
  description?: string;
  generation?: string;
  preset?: string;
  view?: DefaultArchitectureView;
  tags?: string[];
  groups?: Record<string, string>;
  nodes: AuthoringNodeInput[];
  edges?: AuthoringEdgeInput[];
  flows?: AuthoringFlowInput[];
  states?: AuthoringStateInput[];
  annotations?: AuthoringAnnotationInput[];
}

export interface AuthoringDiffOpInput {
  opId?: string;
  op: DiffOperation['op'];
  rationale?: string;
  receipt?: ClaimReceipt;
  // add_node / split_node / merge_nodes
  key?: string;
  identifier?: string;
  label?: string;
  kind?: string;
  type?: string;
  group?: string;
  package?: string;
  namespace?: string;
  layer?: string;
  badges?: string[];
  summary?: string;
  node?: Partial<ArchNode> & AuthoringNodeInput;
  // update_node / remove_node / move_node
  target?: string;
  nodeId?: string;
  patch?: { label?: string; layer?: string; badges?: string[] };
  cascade?: 'edges' | 'fail';
  groupingMode?: GroupingMode;
  newParentGroup?: string;
  // add_edge / remove_edge / rewire_edge
  edgeId?: string;
  edge?: Partial<ArchEdge> & AuthoringEdgeInput;
  from?: string;
  to?: string;
  via?: string;
  async?: boolean;
  newFrom?: string;
  newTo?: string;
  newSource?: string;
  newTarget?: string;
  // split_node / merge_nodes
  source?: string;
  sourceId?: string;
  sources?: string[];
  sourceIds?: string[];
  into?: AuthoringNodeInput | AuthoringNodeInput[];
  // add_note
  targetId?: string;
  text?: string;
  opRef?: string;
}

export interface AuthoringDiffDoc {
  $schema?: 'canopy.diff.author.v1';
  target?: string;
  baseGeneration?: string;
  title: string;
  author?: { type: 'human' | 'agent'; name?: string };
  createdAt?: string;
  operations: AuthoringDiffOpInput[];
}

export interface CompileGraphResult {
  ok: boolean;
  graph: ArchGraphV1 | null;
  keyToNodeId: Record<string, string>;
  issues: ValidationIssue[];
  warnings: ValidationIssue[];
}

export interface CompileDiffResult {
  ok: boolean;
  diff: ArchDiffV1 | null;
  issues: ValidationIssue[];
  warnings: ValidationIssue[];
}

function asTrimmedString(v: unknown): string {
  return typeof v === 'string' ? v.trim() : '';
}

function isObject(v: unknown): v is Record<string, unknown> {
  return typeof v === 'object' && v !== null && !Array.isArray(v);
}

export function isAuthoringDoc(input: unknown): input is AuthoringGraphDoc {
  if (!isObject(input)) return false;
  if (input.$schema === 'canopy.author.v1') return true;
  if (input.schemaVersion === 'arch.graph.v1') return false;
  return Array.isArray(input.nodes);
}

export function isAuthoringDiffDoc(input: unknown): input is AuthoringDiffDoc {
  if (!isObject(input)) return false;
  if (input.$schema === 'canopy.diff.author.v1') return true;
  if (input.schemaVersion === 'arch.diff.v1') return false;
  return Array.isArray(input.operations);
}

function levenshtein(a: string, b: string): number {
  const m = a.length;
  const n = b.length;
  if (m === 0) return n;
  if (n === 0) return m;
  const prev = new Array<number>(n + 1);
  const curr = new Array<number>(n + 1);
  for (let j = 0; j <= n; j++) prev[j] = j;
  for (let i = 1; i <= m; i++) {
    curr[0] = i;
    for (let j = 1; j <= n; j++) {
      const cost = a[i - 1] === b[j - 1] ? 0 : 1;
      curr[j] = Math.min(
        prev[j]! + 1,
        curr[j - 1]! + 1,
        prev[j - 1]! + cost
      );
    }
    for (let j = 0; j <= n; j++) prev[j] = curr[j]!;
  }
  return prev[n]!;
}

function suggestNearest(target: string, candidates: Iterable<string>): string | null {
  const lower = target.toLowerCase();
  let best: string | null = null;
  let bestDist = 4;
  for (const cand of candidates) {
    const d = levenshtein(lower, cand.toLowerCase());
    if (d < bestDist || (d === bestDist && best !== null && compareCodePoints(cand, best) < 0)) {
      bestDist = d;
      best = cand;
    }
  }
  return best;
}

function buildMemberships(
  n: AuthoringNodeInput,
  groupsMap: Record<string, string> | undefined,
  nodeType: string
): { memberships?: NodeMemberships; layer?: string } {
  let layer = n.layer;
  let domainCluster = n.group ? (groupsMap?.[n.group] ?? n.group) : undefined;
  const isExternal = nodeType === 'external' || layer === 'external';
  if (isExternal) {
    layer = layer ?? 'external';
    if (!domainCluster) domainCluster = 'External';
  }
  const memberships: NodeMemberships = {};
  if (domainCluster) memberships.domainCluster = domainCluster;
  if (n.package) memberships.package = n.package;
  if (n.namespace) memberships.namespace = n.namespace;
  if (n.environment) memberships.environment = n.environment;
  return {
    memberships: Object.keys(memberships).length > 0 ? memberships : undefined,
    layer
  };
}

function computeStructuralGeneration(nodes: ArchNode[], edges: ArchEdge[], preset: string): string {
  const canonicalNodes = [...nodes]
    .sort((a, b) => compareCodePoints(a.id, b.id))
    .map((n) => [
      n.id,
      n.identifier,
      n.type,
      n.layer ?? '',
      n.memberships?.domainCluster ?? '',
      n.memberships?.package ?? '',
      n.memberships?.namespace ?? ''
    ]);
  const canonicalEdges = [...edges]
    .sort((a, b) => compareCodePoints(a.id, b.id))
    .map((e) => [e.id, e.source, e.target, e.via, e.async ? 1 : 0, e.kind ?? '']);
  const payload = JSON.stringify({ preset, nodes: canonicalNodes, edges: canonicalEdges });
  return `gen_${sha256Hex(payload).slice(0, 12)}`;
}

/**
 * Compiles a `canopy.author.v1` shorthand document deterministically into canonical `arch.graph.v1`.
 * Produces byte-identical IDs and structural generation hashes regardless of node/edge ordering.
 */
export function compileAuthoringDoc(input: unknown): CompileGraphResult {
  const issues: ValidationIssue[] = [];
  if (!isObject(input)) {
    return { ok: false, graph: null, keyToNodeId: {}, issues: [{ path: '$', message: 'Authoring document must be an object' }], warnings: [] };
  }
  if (!Array.isArray(input.nodes)) {
    return { ok: false, graph: null, keyToNodeId: {}, issues: [{ path: '$.nodes', message: 'nodes must be an array' }], warnings: [] };
  }

  const doc = input as unknown as AuthoringGraphDoc;
  const preset = typeof doc.preset === 'string' && doc.preset.trim() ? doc.preset.trim() : 'c4';
  const idOpts: IdEncodingOptions = preset === 'rails-woods' ? WOODS_MAP_ID_OPTIONS : { escapeHtmlEntities: false };
  const groupsMap = isObject(doc.groups) ? (doc.groups as Record<string, string>) : undefined;

  const nodes: ArchNode[] = [];
  const nodeById = new Map<string, ArchNode>();
  const refToId = new Map<string, string>();
  const ambiguousRefs = new Set<string>();
  const keyToNodeId: Record<string, string> = {};
  const knownRefs: string[] = [];

  const registerRef = (ref: string, id: string) => {
    const existing = refToId.get(ref);
    if (existing && existing !== id) {
      ambiguousRefs.add(ref);
    } else if (!existing) {
      refToId.set(ref, id);
      knownRefs.push(ref);
    }
  };

  for (let idx = 0; idx < doc.nodes.length; idx++) {
    const rawEntry = doc.nodes[idx];
    if (!isObject(rawEntry)) {
      issues.push({ path: `$.nodes[${idx}]`, message: 'node entry must be an object' });
      continue;
    }
    const raw = rawEntry as AuthoringNodeInput;
    const identifier = asTrimmedString(raw.identifier) || asTrimmedString(raw.key) || asTrimmedString(raw.id);
    if (!identifier) {
      issues.push({ path: `$.nodes[${idx}].key`, message: 'node requires a non-empty string key, identifier, or id' });
      continue;
    }
    const type = asTrimmedString(raw.kind) || asTrimmedString(raw.type) || 'component';
    const explicitId = asTrimmedString(raw.id);
    const id = explicitId || canopyNodeId(identifier, type, idOpts);
    if (isSyntheticId(id)) {
      issues.push({ path: `$.nodes[${idx}].id`, message: `node id cannot start with reserved syn: prefix (${id})` });
      continue;
    }
    if (nodeById.has(id)) {
      issues.push({ path: `$.nodes[${idx}].key`, message: `duplicate node key/id "${identifier}" (${id})` });
      continue;
    }

    const keyStr = asTrimmedString(raw.key);
    const { memberships, layer } = buildMemberships(raw, groupsMap, type);
    const details: ArchNode['details'] | undefined =
      raw.details || raw.summary || raw.fields || (keyStr && keyStr !== identifier)
        ? {
            ...(raw.details ?? {}),
            ...(typeof raw.summary === 'string' && raw.summary ? { summary: raw.summary } : {}),
            ...(Array.isArray(raw.fields) ? { fields: raw.fields } : {}),
            ...(keyStr && keyStr !== identifier ? { authorKey: keyStr } : {})
          }
        : undefined;

    const node: ArchNode = {
      id,
      identifier,
      type,
      label: typeof raw.label === 'string' && raw.label ? raw.label : identifier,
      ...(layer ? { layer } : {}),
      ...(raw.filePath !== undefined ? { filePath: raw.filePath } : {}),
      ...(memberships ? { memberships } : {}),
      ...(raw.status ? { status: raw.status } : {}),
      ...(Array.isArray(raw.badges) && raw.badges.length > 0 ? { badges: raw.badges } : {}),
      ...(raw.metrics ? { metrics: raw.metrics } : {}),
      ...(details ? { details } : {})
    };

    nodes.push(node);
    nodeById.set(id, node);
    registerRef(id, id);
    registerRef(identifier, id);
    if (keyStr) {
      if (Object.hasOwn(keyToNodeId, keyStr) && keyToNodeId[keyStr] !== id) {
        issues.push({ path: `$.nodes[${idx}].key`, message: `duplicate node key "${keyStr}"` });
      } else {
        keyToNodeId[keyStr] = id;
      }
      registerRef(keyStr, id);
    } else if (!Object.hasOwn(keyToNodeId, identifier)) {
      keyToNodeId[identifier] = id;
    }
  }

  const resolveNodeRef = (ref: unknown, path: string): string | null => {
    const clean = asTrimmedString(ref);
    if (!clean) {
      issues.push({ path, message: 'expected non-empty node reference' });
      return null;
    }
    if (ambiguousRefs.has(clean)) {
      issues.push({
        path,
        message: `ambiguous node reference "${clean}" matches multiple nodes of different kinds — give each node a unique "key"`
      });
      return null;
    }
    const hit = refToId.get(clean);
    if (hit) return hit;
    const hint = suggestNearest(clean, knownRefs);
    issues.push({
      path,
      message: hint ? `unknown node "${clean}" — did you mean "${hint}"?` : `unknown node "${clean}"`
    });
    return null;
  };

  // Compile edges with deterministic parallel-edge disambiguation
  const rawEdges = Array.isArray(doc.edges) ? doc.edges : [];
  if (doc.edges !== undefined && !Array.isArray(doc.edges)) {
    issues.push({ path: '$.edges', message: 'edges must be an array' });
  }

  interface PendingEdge {
    idx: number;
    raw: AuthoringEdgeInput;
    source: ArchNode;
    target: ArchNode;
    via: string;
    baseId: string;
  }

  const pendingByBaseId = new Map<string, PendingEdge[]>();
  const pendingEdges: PendingEdge[] = [];

  for (let idx = 0; idx < rawEdges.length; idx++) {
    const raw = rawEdges[idx];
    if (!isObject(raw)) {
      issues.push({ path: `$.edges[${idx}]`, message: 'edge entry must be an object' });
      continue;
    }
    const srcId = resolveNodeRef(raw.from ?? raw.source, `$.edges[${idx}].from`);
    const tgtId = resolveNodeRef(raw.to ?? raw.target, `$.edges[${idx}].to`);
    if (!srcId || !tgtId) continue;
    const source = nodeById.get(srcId)!;
    const target = nodeById.get(tgtId)!;
    const via = typeof raw.via === 'string' && raw.via.trim() ? raw.via.trim() : 'call';
    const baseId = typeof raw.id === 'string' && raw.id.trim()
      ? raw.id.trim()
      : canopyEdgeId([source.identifier, source.type], via, [target.identifier, target.type], idOpts);
    if (isSyntheticId(baseId)) {
      issues.push({ path: `$.edges[${idx}].id`, message: `edge id cannot start with reserved syn: prefix (${baseId})` });
      continue;
    }
    const item: PendingEdge = { idx, raw, source, target, via, baseId };
    pendingEdges.push(item);
    const bucket = pendingByBaseId.get(baseId) ?? [];
    bucket.push(item);
    pendingByBaseId.set(baseId, bucket);
  }

  const resolvedEdgeId = new Map<PendingEdge, string>();
  const explicitEdgeIds = new Set<string>();
  for (const item of pendingEdges) {
    const expId = asTrimmedString(item.raw.id);
    if (expId) {
      if (explicitEdgeIds.has(expId)) {
        issues.push({ path: `$.edges[${item.idx}].id`, message: `duplicate explicit edge id "${expId}"` });
      }
      explicitEdgeIds.add(expId);
    }
  }
  for (const [baseId, bucket] of pendingByBaseId.entries()) {
    if (bucket.length === 1) {
      resolvedEdgeId.set(bucket[0]!, baseId);
      continue;
    }
    const sorted = [...bucket].sort(
      (a, b) =>
        compareCodePoints(asTrimmedString(a.raw.key), asTrimmedString(b.raw.key)) ||
        compareCodePoints(asTrimmedString(a.raw.label), asTrimmedString(b.raw.label)) ||
        compareCodePoints(asTrimmedString(a.raw.kind), asTrimmedString(b.raw.kind)) ||
        (a.raw.async ? 1 : 0) - (b.raw.async ? 1 : 0)
    );
    const taken = new Set<string>();
    for (const item of sorted) {
      const k = asTrimmedString(item.raw.key);
      if (k) taken.add(`${baseId}#${k}`);
    }
    let autoIdx = 1;
    for (const item of sorted) {
      const k = asTrimmedString(item.raw.key);
      if (k) {
        resolvedEdgeId.set(item, `${baseId}#${k}`);
      } else {
        let candidate = autoIdx === 1 ? baseId : `${baseId}#${autoIdx}`;
        while (taken.has(candidate)) {
          autoIdx++;
          candidate = `${baseId}#${autoIdx}`;
        }
        autoIdx++;
        taken.add(candidate);
        resolvedEdgeId.set(item, candidate);
      }
    }
  }

  const edges: ArchEdge[] = [];
  for (const item of pendingEdges) {
    const id = resolvedEdgeId.get(item) ?? item.baseId;
    const raw = item.raw;
    const isAsync = raw.async ?? (item.via === 'enqueue' || item.via === 'consume');
    edges.push({
      id,
      source: item.source.id,
      target: item.target.id,
      via: item.via,
      ...(raw.kind ? { kind: raw.kind } : {}),
      ...(isAsync ? { async: true } : {}),
      evidence: raw.evidence ?? 'declared',
      ...(raw.status ? { status: raw.status } : {}),
      ...(raw.label ? { label: raw.label } : {})
    });
  }

  // Compile flows (supports both flat steps[] sugar with auto-async linking and full spans[])
  const flows: ArchFlow[] = [];
  if (doc.flows !== undefined && !Array.isArray(doc.flows)) {
    issues.push({ path: '$.flows', message: 'flows must be an array' });
  } else if (Array.isArray(doc.flows)) {
    for (let fIdx = 0; fIdx < doc.flows.length; fIdx++) {
      const rawFlow = doc.flows[fIdx];
      if (!isObject(rawFlow)) {
        issues.push({ path: `$.flows[${fIdx}]`, message: 'flow must be an object' });
        continue;
      }
      const title = typeof rawFlow.title === 'string' && rawFlow.title.trim() ? rawFlow.title.trim() : `Flow ${fIdx + 1}`;
      const flowId = typeof rawFlow.id === 'string' && rawFlow.id.trim()
        ? rawFlow.id.trim()
        : `flow:${fIdx + 1}`;
      const spans: FlowSpan[] = [];

      if (Array.isArray(rawFlow.steps) && Array.isArray(rawFlow.spans)) {
        issues.push({ path: `$.flows[${fIdx}]`, message: 'flow cannot specify both steps[] and spans[]; use one or the other' });
        continue;
      }
      if (Array.isArray(rawFlow.steps)) {
        const enqueueByTarget = new Map<string, string>();
        for (let sIdx = 0; sIdx < rawFlow.steps.length; sIdx++) {
          const st = rawFlow.steps[sIdx];
          if (!isObject(st)) {
            issues.push({ path: `$.flows[${fIdx}].steps[${sIdx}]`, message: 'step must be an object' });
            continue;
          }
          const from = resolveNodeRef(st.from, `$.flows[${fIdx}].steps[${sIdx}].from`);
          const to = resolveNodeRef(st.to, `$.flows[${fIdx}].steps[${sIdx}].to`);
          if (!from || !to) continue;
          const spId = typeof st.id === 'string' && st.id.trim() ? st.id.trim() : `${flowId}:s${sIdx + 1}`;
          const kind: FlowSpan['kind'] = st.kind ?? 'call';

          let links: string[] | undefined;
          if (Array.isArray(st.links) && st.links.length > 0) {
            links = [...st.links];
          } else if (typeof st.after === 'string' && st.after.trim()) {
            links = [st.after.trim()];
          } else if (Array.isArray(st.after) && st.after.length > 0) {
            links = st.after.map((v) => String(v));
          } else if (kind === 'consume') {
            const priorEnqueue = enqueueByTarget.get(from);
            if (priorEnqueue) links = [priorEnqueue];
          }

          if (kind === 'enqueue') {
            enqueueByTarget.set(to, spId);
          }

          spans.push({
            id: spId,
            parentId: null,
            order: sIdx + 1,
            from,
            to,
            kind,
            ...(st.label ? { label: st.label } : {}),
            ...(st.boundary ? { boundary: st.boundary } : {}),
            ...(st.triggerPhase ? { triggerPhase: st.triggerPhase } : {}),
            ...(st.fragment ? { fragment: st.fragment } : {}),
            ...(st.condition ? { condition: st.condition } : {}),
            ...(st.branch ? { branch: st.branch } : {}),
            ...(links ? { links } : {}),
            ...(st.repeat ? { repeat: st.repeat } : {}),
            ...(st.scenarioIds ? { scenarioIds: st.scenarioIds } : {}),
            ...(st.startMs !== undefined ? { startMs: st.startMs } : {}),
            ...(st.durationMs !== undefined ? { durationMs: st.durationMs } : {}),
            ...(st.attributes ? { attributes: st.attributes } : {}),
            ...(st.receipt ? { receipt: st.receipt } : {}),
            evidence: st.evidence ?? 'declared'
          });
        }
      } else if (Array.isArray(rawFlow.spans)) {
        for (let sIdx = 0; sIdx < rawFlow.spans.length; sIdx++) {
          const sp = rawFlow.spans[sIdx];
          if (!isObject(sp)) {
            issues.push({ path: `$.flows[${fIdx}].spans[${sIdx}]`, message: 'span must be an object' });
            continue;
          }
          const from = resolveNodeRef(sp.from, `$.flows[${fIdx}].spans[${sIdx}].from`);
          const to = resolveNodeRef(sp.to, `$.flows[${fIdx}].spans[${sIdx}].to`);
          if (!from || !to) continue;
          spans.push({
            ...sp,
            parentId: sp.parentId === undefined ? null : sp.parentId,
            from,
            to,
            evidence: sp.evidence ?? 'declared'
          });
        }
      } else {
        issues.push({ path: `$.flows[${fIdx}]`, message: 'flow must specify steps[] or spans[]' });
      }

      flows.push({
        id: flowId,
        title,
        kind: rawFlow.kind ?? 'scenario',
        ...(rawFlow.trigger ? { trigger: rawFlow.trigger } : {}),
        ...(Array.isArray(rawFlow.scenarios) ? { scenarios: rawFlow.scenarios } : {}),
        spans
      });
    }
  }

  // Compile states
  const states: ArchStateMachine[] = [];
  if (doc.states !== undefined && !Array.isArray(doc.states)) {
    issues.push({ path: '$.states', message: 'states must be an array' });
  } else if (Array.isArray(doc.states)) {
    for (let idx = 0; idx < doc.states.length; idx++) {
      const rawSm = doc.states[idx];
      if (!isObject(rawSm)) {
        issues.push({ path: `$.states[${idx}]`, message: 'state machine must be an object' });
        continue;
      }
      const ownerRef = rawSm.owner ?? rawSm.ownerId;
      const ownerId = resolveNodeRef(ownerRef, `$.states[${idx}].owner`);
      if (!ownerId) continue;
      const field = typeof rawSm.field === 'string' && rawSm.field.trim() ? rawSm.field.trim() : 'status';
      const id = typeof rawSm.id === 'string' && rawSm.id.trim()
        ? rawSm.id.trim()
        : `sm:${String(ownerRef).trim()}:${field}`;
      states.push({
        id,
        ownerId,
        field,
        ...(rawSm.initial !== undefined ? { initial: rawSm.initial } : {}),
        values: Array.isArray(rawSm.values) ? rawSm.values : [],
        ...(rawSm.transitionsKnown !== undefined ? { transitionsKnown: rawSm.transitionsKnown } : { transitionsKnown: true }),
        transitions: Array.isArray(rawSm.transitions) ? rawSm.transitions : []
      });
    }
  }

  // Compile annotations
  const annotations: ArchAnnotation[] = [];
  if (doc.annotations !== undefined && !Array.isArray(doc.annotations)) {
    issues.push({ path: '$.annotations', message: 'annotations must be an array' });
  } else if (Array.isArray(doc.annotations)) {
    for (let idx = 0; idx < doc.annotations.length; idx++) {
      const rawAnn = doc.annotations[idx];
      if (!isObject(rawAnn)) {
        issues.push({ path: `$.annotations[${idx}]`, message: 'annotation must be an object' });
        continue;
      }
      const targetRef = rawAnn.target ?? rawAnn.targetId;
      let targetId: string | undefined;
      if (targetRef !== undefined) {
        const resolved = resolveNodeRef(targetRef, `$.annotations[${idx}].target`);
        if (resolved) targetId = resolved;
      }
      const id = typeof rawAnn.id === 'string' && rawAnn.id.trim() ? rawAnn.id.trim() : `ann_${idx + 1}`;
      annotations.push({
        id,
        ...(rawAnn.title ? { title: rawAnn.title } : {}),
        body: typeof rawAnn.body === 'string' ? rawAnn.body : '',
        ...(targetId ? { targetId } : {}),
        ...(rawAnn.kind ? { kind: rawAnn.kind } : {})
      });
    }
  }

  // Deterministic node & edge ordering in compiled output
  const sortedNodes = [...nodes].sort((a, b) => compareCodePoints(a.id, b.id));
  const sortedEdges = [...edges].sort((a, b) => compareCodePoints(a.id, b.id));
  const generation = typeof doc.generation === 'string' && doc.generation.trim()
    ? doc.generation.trim()
    : computeStructuralGeneration(sortedNodes, sortedEdges, preset);

  const graph: ArchGraphV1 = {
    schemaVersion: 'arch.graph.v1',
    generation,
    preset,
    meta: {
      ...(doc.title ? { title: doc.title } : {}),
      ...(doc.description ? { description: doc.description } : {}),
      source: 'canopy-author',
      totalUnits: sortedNodes.length,
      ...(Array.isArray(doc.tags) && doc.tags.length > 0 ? { tags: doc.tags } : {}),
      ...(doc.view ? { defaultView: doc.view } : {}),
      ...(groupsMap && Object.keys(groupsMap).length > 0 ? { groups: groupsMap } : {})
    },
    nodes: sortedNodes,
    edges: sortedEdges,
    ...(flows.length > 0 ? { flows } : {}),
    ...(states.length > 0 ? { states } : {}),
    ...(annotations.length > 0 ? { annotations } : {})
  };

  const check = validateGraph(graph);
  const allIssues = [...issues, ...check.issues];
  const warnings = check.warnings ?? [];

  return {
    ok: allIssues.length === 0,
    graph: allIssues.length === 0 ? graph : null,
    keyToNodeId,
    issues: allIssues,
    warnings
  };
}

/**
 * Compiles a `canopy.diff.author.v1` proposal diff shorthand against either a compiled
 * `canopy.author.v1` graph OR a canonical/Woods `arch.graph.v1` graph.
 */
export function compileAuthoringDiff(
  input: unknown,
  baseGraph: ArchGraphV1,
  keyToNodeId?: Record<string, string>
): CompileDiffResult {
  const issues: ValidationIssue[] = [];
  if (!isObject(input)) {
    return { ok: false, diff: null, issues: [{ path: '$', message: 'Authoring diff must be an object' }], warnings: [] };
  }
  if (!Array.isArray(input.operations)) {
    return { ok: false, diff: null, issues: [{ path: '$.operations', message: 'operations must be an array' }], warnings: [] };
  }

  const doc = input as unknown as AuthoringDiffDoc;
  const isWoodsBase =
    baseGraph.preset === 'rails-woods' ||
    Boolean(baseGraph.meta?.source?.toLowerCase().includes('woods'));
  const idOpts: IdEncodingOptions = isWoodsBase ? WOODS_MAP_ID_OPTIONS : { escapeHtmlEntities: false };

  const refToNode = new Map<string, ArchNode>();
  const refToId = new Map<string, string>();
  const knownRefs: string[] = [];

  const baseGroups = baseGraph.meta?.groups;
  for (const n of baseGraph.nodes) {
    refToNode.set(n.id, n);
    refToId.set(n.id, n.id);
    refToId.set(n.identifier, n.id);
    refToNode.set(n.identifier, n);
    knownRefs.push(n.identifier);
    const authorKey = typeof n.details?.authorKey === 'string' ? n.details.authorKey.trim() : '';
    if (authorKey && !refToId.has(authorKey)) {
      refToId.set(authorKey, n.id);
      refToNode.set(authorKey, n);
      if (!knownRefs.includes(authorKey)) knownRefs.push(authorKey);
    }
  }
  if (keyToNodeId) {
    for (const [k, id] of Object.entries(keyToNodeId)) {
      const node = refToNode.get(id);
      if (node) {
        refToId.set(k, id);
        refToNode.set(k, node);
        if (!knownRefs.includes(k)) knownRefs.push(k);
      }
    }
  }

  const registerProposedNode = (node: ArchNode, key?: string) => {
    refToNode.set(node.id, node);
    refToId.set(node.id, node.id);
    refToId.set(node.identifier, node.id);
    refToNode.set(node.identifier, node);
    knownRefs.push(node.identifier);
    if (key) {
      refToId.set(key, node.id);
      refToNode.set(key, node);
      if (!knownRefs.includes(key)) knownRefs.push(key);
    }
  };

  const resolveNode = (ref: unknown, path: string): ArchNode | null => {
    if (typeof ref !== 'string' || !ref.trim()) {
      issues.push({ path, message: 'expected non-empty node reference' });
      return null;
    }
    const clean = ref.trim();
    const id = refToId.get(clean);
    if (id && refToNode.has(id)) return refToNode.get(id)!;
    const hint = suggestNearest(clean, knownRefs);
    issues.push({
      path,
      message: hint ? `unknown node "${clean}" — did you mean "${hint}"?` : `unknown node "${clean}"`
    });
    return null;
  };

  const buildNodeFromSpec = (spec: AuthoringNodeInput & Partial<ArchNode>, path: string): { node: ArchNode; key?: string } | null => {
    const identifier = asTrimmedString(spec.identifier) || asTrimmedString(spec.key) || asTrimmedString(spec.id);
    if (!identifier) {
      issues.push({ path, message: 'node requires a non-empty string key, identifier, or id' });
      return null;
    }
    const type = asTrimmedString(spec.kind) || asTrimmedString(spec.type) || 'component';
    const explicitId = asTrimmedString(spec.id);
    const id = explicitId || canopyNodeId(identifier, type, idOpts);
    const { memberships: builtMemberships, layer } = buildMemberships(spec, baseGroups, type);
    const memberships = spec.memberships ?? builtMemberships;
    const details =
      spec.summary || spec.fields || spec.details
        ? {
            ...(spec.details ?? {}),
            ...(typeof spec.summary === 'string' && spec.summary ? { summary: spec.summary } : {}),
            ...(Array.isArray(spec.fields) ? { fields: spec.fields } : {})
          }
        : undefined;
    const node: ArchNode = {
      id,
      identifier,
      type,
      label: typeof spec.label === 'string' && spec.label ? spec.label : identifier,
      ...(layer ? { layer } : {}),
      ...(spec.filePath !== undefined ? { filePath: spec.filePath } : {}),
      ...(memberships ? { memberships } : {}),
      ...(Array.isArray(spec.badges) && spec.badges.length > 0 ? { badges: spec.badges } : {}),
      ...(spec.metrics ? { metrics: spec.metrics } : {}),
      ...(details ? { details } : {})
    };
    const keyVal = asTrimmedString(spec.key);
    return { node, key: keyVal || undefined };
  };

  const addedEdges: ArchEdge[] = [];
  const usedEdgeIds = new Set<string>(baseGraph.edges.map((e) => e.id));
  const resolveEdgeId = (raw: AuthoringDiffOpInput, path: string): string | null => {
    const explicit = asTrimmedString(raw.edgeId);
    if (explicit) return explicit;
    const src = resolveNode(raw.from ?? raw.source, `${path}.from`);
    const tgt = resolveNode(raw.to ?? raw.target, `${path}.to`);
    if (!src || !tgt) return null;
    const pool = [...baseGraph.edges, ...addedEdges];
    const matches = pool.filter(
      (e) => e.source === src.id && e.target === tgt.id && (!raw.via || e.via === raw.via)
    );
    if (matches.length === 1) return matches[0]!.id;
    if (matches.length === 0) {
      issues.push({
        path,
        message: `no edge found from "${src.identifier}" to "${tgt.identifier}"${raw.via ? ` via "${raw.via}"` : ''}`
      });
      return null;
    }
    issues.push({
      path,
      message: `ambiguous edge between "${src.identifier}" and "${tgt.identifier}" (${matches.map((m) => m.via).join(', ')}); specify "via" or "edgeId"`
    });
    return null;
  };

  const operations: DiffOperation[] = [];
  for (let idx = 0; idx < doc.operations.length; idx++) {
    const raw = doc.operations[idx];
    if (!isObject(raw)) {
      issues.push({ path: `$.operations[${idx}]`, message: 'operation must be an object' });
      continue;
    }
    const opPath = `$.operations[${idx}]`;
    const opId = typeof raw.opId === 'string' && raw.opId.trim() ? raw.opId.trim() : `op_${idx + 1}`;
    const rationale = typeof raw.rationale === 'string' ? raw.rationale : undefined;
    const receipt = isObject(raw.receipt) ? (raw.receipt as ClaimReceipt) : undefined;
    const opBeforeLen = operations.length;

    switch (raw.op) {
      case 'add_node': {
        const spec = isObject(raw.node) ? (raw.node as AuthoringNodeInput & Partial<ArchNode>) : raw;
        const built = buildNodeFromSpec(spec, `${opPath}.node`);
        if (!built) break;
        registerProposedNode(built.node, built.key);
        operations.push({ opId, op: 'add_node', node: built.node, ...(rationale ? { rationale } : {}) });
        break;
      }
      case 'update_node': {
        const target = resolveNode(raw.nodeId ?? raw.target ?? raw.key, `${opPath}.target`);
        if (!target) break;
        const patch: { label?: string; layer?: string; badges?: string[] } = isObject(raw.patch)
          ? { ...(raw.patch as { label?: string; layer?: string; badges?: string[] }) }
          : {
              ...(typeof raw.label === 'string' ? { label: raw.label } : {}),
              ...(typeof raw.layer === 'string' ? { layer: raw.layer } : {}),
              ...(Array.isArray(raw.badges) ? { badges: raw.badges } : {})
            };
        operations.push({
          opId,
          op: 'update_node',
          nodeId: target.id,
          patch,
          ...(rationale ? { rationale } : {})
        });
        break;
      }
      case 'remove_node': {
        const target = resolveNode(raw.nodeId ?? raw.target ?? raw.key, `${opPath}.target`);
        if (!target) break;
        operations.push({
          opId,
          op: 'remove_node',
          nodeId: target.id,
          ...(raw.cascade ? { cascade: raw.cascade } : {}),
          ...(rationale ? { rationale } : {})
        });
        break;
      }
      case 'move_node': {
        const target = resolveNode(raw.nodeId ?? raw.target ?? raw.key, `${opPath}.target`);
        if (!target) break;
        const rawGroup = raw.newParentGroup ?? raw.group ?? '';
        const newParentGroup =
          (raw.groupingMode ?? 'domainCluster') === 'domainCluster' && baseGroups && Object.hasOwn(baseGroups, rawGroup)
            ? baseGroups[rawGroup]!
            : rawGroup;
        operations.push({
          opId,
          op: 'move_node',
          nodeId: target.id,
          groupingMode: raw.groupingMode ?? 'domainCluster',
          newParentGroup,
          ...(rationale ? { rationale } : {})
        });
        break;
      }
      case 'add_edge': {
        const spec: AuthoringEdgeInput & Partial<ArchEdge> = isObject(raw.edge)
          ? (raw.edge as AuthoringEdgeInput & Partial<ArchEdge>)
          : (raw as AuthoringEdgeInput & Partial<ArchEdge>);
        const src = resolveNode(spec.from ?? spec.source, `${opPath}.from`);
        const tgt = resolveNode(spec.to ?? spec.target, `${opPath}.to`);
        if (!src || !tgt) break;
        const via = typeof spec.via === 'string' && spec.via.trim() ? spec.via.trim() : 'call';
        const explicitId = typeof spec.id === 'string' && spec.id.trim() ? spec.id.trim() : '';
        let edgeId = explicitId || canopyEdgeId([src.identifier, src.type], via, [tgt.identifier, tgt.type], idOpts);
        if (explicitId) {
          if (usedEdgeIds.has(explicitId)) {
            issues.push({ path: `${opPath}.id`, message: `duplicate edge id "${explicitId}"` });
            break;
          }
        } else if (usedEdgeIds.has(edgeId)) {
          const keySuffix = asTrimmedString(spec.key);
          if (keySuffix && !usedEdgeIds.has(`${edgeId}#${keySuffix}`)) {
            edgeId = `${edgeId}#${keySuffix}`;
          } else {
            let n = 2;
            while (usedEdgeIds.has(`${edgeId}#${n}`)) n++;
            edgeId = `${edgeId}#${n}`;
          }
        }
        usedEdgeIds.add(edgeId);
        const isAsync = spec.async ?? (via === 'enqueue' || via === 'consume');
        const edgeObj: Omit<ArchEdge, 'status'> = {
          id: edgeId,
          source: src.id,
          target: tgt.id,
          via,
          ...(isAsync ? { async: true } : {}),
          ...(spec.label ? { label: spec.label } : {}),
          ...(spec.kind ? { kind: spec.kind } : {}),
          evidence: spec.evidence ?? 'declared'
        };
        addedEdges.push(edgeObj);
        operations.push({
          opId,
          op: 'add_edge',
          edge: edgeObj,
          ...(rationale ? { rationale } : {})
        });
        break;
      }
      case 'remove_edge': {
        const edgeId = resolveEdgeId(raw, opPath);
        if (!edgeId) break;
        operations.push({ opId, op: 'remove_edge', edgeId, ...(rationale ? { rationale } : {}) });
        break;
      }
      case 'rewire_edge': {
        const edgeId = resolveEdgeId(raw, opPath);
        if (!edgeId) break;
        const newSrc = (raw.newSource ?? raw.newFrom) ? resolveNode(raw.newSource ?? raw.newFrom, `${opPath}.newFrom`) : null;
        const newTgt = (raw.newTarget ?? raw.newTo) ? resolveNode(raw.newTarget ?? raw.newTo, `${opPath}.newTo`) : null;
        if (!newSrc && !newTgt) {
          issues.push({ path: opPath, message: 'rewire_edge requires newFrom/newSource or newTo/newTarget' });
          break;
        }
        operations.push({
          opId,
          op: 'rewire_edge',
          edgeId,
          ...(newSrc ? { newSource: newSrc.id } : {}),
          ...(newTgt ? { newTarget: newTgt.id } : {}),
          ...(rationale ? { rationale } : {})
        });
        break;
      }
      case 'split_node': {
        const source = resolveNode(raw.sourceId ?? raw.source, `${opPath}.source`);
        if (!source) break;
        const rawInto = Array.isArray(raw.into) ? raw.into : [];
        const intoNodes: ArchNode[] = [];
        for (let j = 0; j < rawInto.length; j++) {
          if (!isObject(rawInto[j])) {
            issues.push({ path: `${opPath}.into[${j}]`, message: 'split_node.into entry must be an object' });
            continue;
          }
          const built = buildNodeFromSpec(rawInto[j] as AuthoringNodeInput & Partial<ArchNode>, `${opPath}.into[${j}]`);
          if (built) {
            registerProposedNode(built.node, built.key);
            intoNodes.push(built.node);
          }
        }
        operations.push({
          opId,
          op: 'split_node',
          sourceId: source.id,
          into: intoNodes,
          ...(rationale ? { rationale } : {})
        });
        break;
      }
      case 'merge_nodes': {
        const rawSources = Array.isArray(raw.sourceIds) ? raw.sourceIds : Array.isArray(raw.sources) ? raw.sources : [];
        const sourceIds: string[] = [];
        for (let j = 0; j < rawSources.length; j++) {
          const resolved = resolveNode(rawSources[j], `${opPath}.sources[${j}]`);
          if (resolved) sourceIds.push(resolved.id);
        }
        const intoSpec = isObject(raw.into) ? (raw.into as AuthoringNodeInput & Partial<ArchNode>) : null;
        const builtInto = intoSpec ? buildNodeFromSpec(intoSpec, `${opPath}.into`) : null;
        if (!builtInto) {
          if (!intoSpec) issues.push({ path: `${opPath}.into`, message: 'merge_nodes requires into node object' });
          break;
        }
        registerProposedNode(builtInto.node, builtInto.key);
        operations.push({
          opId,
          op: 'merge_nodes',
          sourceIds,
          into: builtInto.node,
          ...(rationale ? { rationale } : {})
        });
        break;
      }
      case 'add_note': {
        const target = resolveNode(raw.targetId ?? raw.target, `${opPath}.target`);
        if (!target) break;
        operations.push({
          opId,
          op: 'add_note',
          targetId: target.id,
          text: typeof raw.text === 'string' ? raw.text : '',
          ...(raw.opRef ? { opRef: raw.opRef } : {}),
          ...(rationale ? { rationale } : {})
        });
        break;
      }
      default:
        issues.push({ path: `${opPath}.op`, message: `unknown diff op "${String((raw as Record<string, unknown>).op)}"` });
    }
    if (receipt && operations.length > opBeforeLen) {
      operations[operations.length - 1]!.receipt = receipt;
    }
  }

  const diff: ArchDiffV1 = {
    schemaVersion: 'arch.diff.v1',
    baseGeneration: typeof doc.baseGeneration === 'string' && doc.baseGeneration.trim()
      ? doc.baseGeneration.trim()
      : baseGraph.generation,
    title: typeof doc.title === 'string' && doc.title.trim() ? doc.title.trim() : 'Architecture Proposal',
    author: doc.author ?? { type: 'agent' },
    ...(doc.createdAt ? { createdAt: doc.createdAt } : {}),
    operations
  };

  const check = validateDiff(diff);
  const allIssues = [...issues, ...check.issues];
  const warnings = collectDiffWarnings(diff, baseGraph);

  return {
    ok: allIssues.length === 0,
    diff: allIssues.length === 0 ? diff : null,
    issues: allIssues,
    warnings
  };
}
