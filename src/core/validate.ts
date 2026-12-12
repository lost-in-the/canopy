import { isSyntheticId } from './ids.ts';
import { hasPreset, isKnownNodeKind } from './presets.ts';
import type {
  ArchDiffV1,
  ArchGraphV1,
  ArchLayoutV1,
  ArchSliceV1,
  SliceViewKind,
  SnapshotBindingCertificate
} from './types.ts';

export interface ValidationIssue {
  path: string;
  message: string;
}

export interface ValidationResult {
  valid: boolean;
  issues: ValidationIssue[];
  warnings?: ValidationIssue[];
}

const VALID_VIEW_KINDS = new Set<SliceViewKind>([
  'overview', 'full', 'container', 'neighborhood', 'path', 'flow', 'sequence', 'state'
]);
const VALID_SPAN_KINDS = new Set(['call', 'enqueue', 'consume', 'external']);
const VALID_SPAN_FRAGMENTS = new Set(['seq', 'par', 'alt', 'opt', 'loop']);

function isObject(v: unknown): v is Record<string, unknown> {
  return typeof v === 'object' && v !== null && !Array.isArray(v);
}

export function validateGraph(input: unknown): ValidationResult {
  const issues: ValidationIssue[] = [];
  if (!isObject(input)) return { valid: false, issues: [{ path: '$', message: 'Graph must be an object' }] };

  if (input.schemaVersion !== 'arch.graph.v1') {
    issues.push({ path: '$.schemaVersion', message: 'Expected "arch.graph.v1"' });
  }
  if (typeof input.generation !== 'string' || input.generation.length === 0) {
    issues.push({ path: '$.generation', message: 'generation must be a non-empty string' });
  }
  if (typeof input.preset !== 'string' || input.preset.length === 0) {
    issues.push({ path: '$.preset', message: 'preset must be a non-empty string' });
  }
  if (!Array.isArray(input.nodes)) {
    issues.push({ path: '$.nodes', message: 'nodes must be an array' });
  }
  if (!Array.isArray(input.edges)) {
    issues.push({ path: '$.edges', message: 'edges must be an array' });
  }
  if (issues.length > 0) return { valid: false, issues };

  const graph = input as unknown as ArchGraphV1;
  const nodeIds = new Set<string>();

  graph.nodes.forEach((n, idx) => {
    if (!isObject(n) || typeof n.id !== 'string' || !n.id) {
      issues.push({ path: `$.nodes[${idx}].id`, message: 'node id is required' });
      return;
    }
    if (isSyntheticId(n.id)) {
      issues.push({ path: `$.nodes[${idx}].id`, message: `canonical graph node cannot use reserved syn: prefix (${n.id})` });
    }
    if (nodeIds.has(n.id)) {
      issues.push({ path: `$.nodes[${idx}].id`, message: `duplicate node id "${n.id}"` });
    }
    nodeIds.add(n.id);
    if (typeof n.identifier !== 'string' || !n.identifier) {
      issues.push({ path: `$.nodes[${idx}].identifier`, message: 'identifier is required' });
    }
    if (typeof n.type !== 'string' || !n.type) {
      issues.push({ path: `$.nodes[${idx}].type`, message: 'type is required' });
    }
  });

  const edgeIds = new Set<string>();
  graph.edges.forEach((e, idx) => {
    if (!isObject(e) || typeof e.id !== 'string' || !e.id) {
      issues.push({ path: `$.edges[${idx}].id`, message: 'edge id is required' });
      return;
    }
    if (isSyntheticId(e.id)) {
      issues.push({ path: `$.edges[${idx}].id`, message: `canonical graph edge cannot use reserved syn: prefix (${e.id})` });
    }
    if (edgeIds.has(e.id)) {
      issues.push({ path: `$.edges[${idx}].id`, message: `duplicate edge id "${e.id}"` });
    }
    edgeIds.add(e.id);
    if (typeof e.via !== 'string' || !e.via) {
      issues.push({ path: `$.edges[${idx}].via`, message: 'via is required' });
    }
    if (typeof e.source !== 'string' || !nodeIds.has(e.source)) {
      issues.push({ path: `$.edges[${idx}].source`, message: `dangling edge source "${String(e.source)}"` });
    }
    if (typeof e.target !== 'string' || !nodeIds.has(e.target)) {
      issues.push({ path: `$.edges[${idx}].target`, message: `dangling edge target "${String(e.target)}"` });
    }
  });

  if (graph.flows !== undefined && !Array.isArray(graph.flows)) {
    issues.push({ path: '$.flows', message: 'flows must be an array' });
  } else {
    (graph.flows ?? []).forEach((flow, fIdx) => {
      if (!isObject(flow) || !Array.isArray(flow.spans)) {
        issues.push({ path: `$.flows[${fIdx}].spans`, message: 'flow.spans must be an array' });
        return;
      }
      const spanMap = new Map<string, { parentId: string | null }>();
      const orderKeys = new Set<string>();

      flow.spans.forEach((sp, sIdx) => {
        if (!isObject(sp) || typeof sp.id !== 'string' || !sp.id) {
          issues.push({ path: `$.flows[${fIdx}].spans[${sIdx}].id`, message: 'span id is required' });
          return;
        }
        if (spanMap.has(sp.id)) {
          issues.push({ path: `$.flows[${fIdx}].spans[${sIdx}].id`, message: `duplicate span id "${sp.id}"` });
        }
        if (sp.parentId !== null && typeof sp.parentId !== 'string') {
          issues.push({ path: `$.flows[${fIdx}].spans[${sIdx}].parentId`, message: 'parentId must be string or null' });
        }
        spanMap.set(sp.id, { parentId: typeof sp.parentId === 'string' ? sp.parentId : null });

        if (typeof sp.from !== 'string' || !nodeIds.has(sp.from)) {
          issues.push({ path: `$.flows[${fIdx}].spans[${sIdx}].from`, message: `dangling span from "${String(sp.from)}"` });
        }
        if (typeof sp.to !== 'string' || !nodeIds.has(sp.to)) {
          issues.push({ path: `$.flows[${fIdx}].spans[${sIdx}].to`, message: `dangling span to "${String(sp.to)}"` });
        }
        if (typeof sp.kind !== 'string' || !VALID_SPAN_KINDS.has(sp.kind)) {
          issues.push({ path: `$.flows[${fIdx}].spans[${sIdx}].kind`, message: `invalid span kind "${String(sp.kind)}" (expected call | enqueue | consume | external)` });
        }
        if (sp.branch !== undefined && typeof sp.branch !== 'string') {
          issues.push({ path: `$.flows[${fIdx}].spans[${sIdx}].branch`, message: 'span branch must be a string' });
        }
        if (sp.fragment !== undefined && (typeof sp.fragment !== 'string' || !VALID_SPAN_FRAGMENTS.has(sp.fragment))) {
          issues.push({ path: `$.flows[${fIdx}].spans[${sIdx}].fragment`, message: `invalid span fragment "${String(sp.fragment)}" (expected seq | par | alt | opt | loop)` });
        }
        if (typeof sp.order !== 'number' || !Number.isFinite(sp.order)) {
          issues.push({ path: `$.flows[${fIdx}].spans[${sIdx}].order`, message: 'span order must be a number' });
        } else {
          const okKey = `${sp.parentId ?? '__root__'}::${sp.order}::${sp.branch ?? ''}`;
          if (orderKeys.has(okKey)) {
            issues.push({ path: `$.flows[${fIdx}].spans[${sIdx}].order`, message: `duplicate sibling order ${sp.order}` });
          }
          orderKeys.add(okKey);
        }
      });

      // Validate scenarios[] shape
      if (flow.scenarios !== undefined) {
        if (!Array.isArray(flow.scenarios)) {
          issues.push({ path: `$.flows[${fIdx}].scenarios`, message: 'flow.scenarios must be an array' });
        } else {
          for (let scIdx = 0; scIdx < flow.scenarios.length; scIdx++) {
            const sc = flow.scenarios[scIdx];
            if (!isObject(sc) || typeof sc.id !== 'string' || !sc.id) {
              issues.push({ path: `$.flows[${fIdx}].scenarios[${scIdx}].id`, message: 'scenario id is required' });
              continue;
            }
            if (!isObject(sc.conditions)) {
              issues.push({ path: `$.flows[${fIdx}].scenarios[${scIdx}].conditions`, message: 'scenario.conditions must be an object map of { conditionName: boolean | string }' });
            }
          }
        }
      }

      // Validate parent refs, link refs, and detect parentId cycles
      flow.spans.forEach((sp, sIdx) => {
        if (!isObject(sp) || typeof sp.id !== 'string') return;
        if (typeof sp.parentId === 'string' && !spanMap.has(sp.parentId)) {
          issues.push({ path: `$.flows[${fIdx}].spans[${sIdx}].parentId`, message: `missing parent span "${sp.parentId}"` });
        }
        if (Array.isArray(sp.links)) {
          for (const link of sp.links) {
            if (typeof link !== 'string' || !spanMap.has(link)) {
              issues.push({ path: `$.flows[${fIdx}].spans[${sIdx}].links`, message: `missing linked span "${String(link)}"` });
            }
          }
        }
        // Cycle check
        const seen = new Set<string>([sp.id]);
        let cur = typeof sp.parentId === 'string' ? sp.parentId : null;
        while (cur) {
          if (seen.has(cur)) {
            issues.push({ path: `$.flows[${fIdx}].spans[${sIdx}].parentId`, message: `cycle detected in span parent chain at "${cur}"` });
            break;
          }
          seen.add(cur);
          cur = spanMap.get(cur)?.parentId ?? null;
        }
      });
    });
  }

  if (graph.states !== undefined && !Array.isArray(graph.states)) {
    issues.push({ path: '$.states', message: 'states must be an array' });
  } else {
    (graph.states ?? []).forEach((sm, idx) => {
      if (!isObject(sm)) {
        issues.push({ path: `$.states[${idx}]`, message: 'state machine must be an object' });
        return;
      }
      if (typeof sm.ownerId !== 'string' || !nodeIds.has(sm.ownerId)) {
        issues.push({ path: `$.states[${idx}].ownerId`, message: `dangling state machine owner "${String(sm.ownerId)}"` });
      }
      if (!Array.isArray(sm.values)) {
        issues.push({ path: `$.states[${idx}].values`, message: 'values must be an array' });
        return;
      }
      const valSet = new Set(sm.values);
      if (sm.initial !== undefined && !valSet.has(sm.initial)) {
        issues.push({ path: `$.states[${idx}].initial`, message: `initial state "${sm.initial}" not in values` });
      }
      if (!Array.isArray(sm.transitions)) {
        issues.push({ path: `$.states[${idx}].transitions`, message: 'transitions must be an array' });
        return;
      }
      sm.transitions.forEach((tr, tIdx) => {
        if (!isObject(tr)) return;
        if (!valSet.has(tr.to)) {
          issues.push({ path: `$.states[${idx}].transitions[${tIdx}].to`, message: `transition target "${String(tr.to)}" not in values` });
        }
        if (typeof tr.from === 'string') {
          if (!valSet.has(tr.from)) {
            issues.push({ path: `$.states[${idx}].transitions[${tIdx}].from`, message: `transition source "${tr.from}" not in values` });
          }
        } else if (Array.isArray(tr.from)) {
          for (const f of tr.from) {
            if (!valSet.has(f)) {
              issues.push({ path: `$.states[${idx}].transitions[${tIdx}].from`, message: `transition source "${String(f)}" not in values` });
            }
          }
        } else if (!(isObject(tr.from) && tr.from.any === true)) {
          issues.push({ path: `$.states[${idx}].transitions[${tIdx}].from`, message: 'transition.from must be string, string[], or { any: true }' });
        }
      });
    });
  }

  if (graph.annotations !== undefined && !Array.isArray(graph.annotations)) {
    issues.push({ path: '$.annotations', message: 'annotations must be an array' });
  } else if (Array.isArray(graph.annotations)) {
    const annIds = new Set<string>();
    for (let idx = 0; idx < graph.annotations.length; idx++) {
      const ann = graph.annotations[idx];
      if (!isObject(ann)) {
        issues.push({ path: `$.annotations[${idx}]`, message: 'annotation must be an object' });
        continue;
      }
      if (typeof ann.id !== 'string' || !ann.id) {
        issues.push({ path: `$.annotations[${idx}].id`, message: 'annotation id is required' });
      } else if (annIds.has(ann.id)) {
        issues.push({ path: `$.annotations[${idx}].id`, message: `duplicate annotation id "${ann.id}"` });
      } else {
        annIds.add(ann.id);
      }
      if (typeof ann.body !== 'string' || !ann.body) {
        issues.push({ path: `$.annotations[${idx}].body`, message: 'annotation body is required' });
      }
      if (ann.targetId !== undefined && (typeof ann.targetId !== 'string' || !nodeIds.has(ann.targetId))) {
        issues.push({ path: `$.annotations[${idx}].targetId`, message: `dangling annotation targetId "${String(ann.targetId)}"` });
      }
    }
  }

  const warnings = collectGraphWarnings(graph);
  return warnings.length > 0 ? { valid: issues.length === 0, issues, warnings } : { valid: issues.length === 0, issues };
}

/**
 * Non-fatal authoring & consistency warnings for a graph:
 * - Unrecognized preset (would silently fall back to `rails-woods`)
 * - Unknown node `type` for the declared preset
 * - Case-insensitive `domainCluster` collisions (e.g. `"shipping"` vs `"Shipping"`)
 */
export function collectGraphWarnings(graph: ArchGraphV1): ValidationIssue[] {
  const warnings: ValidationIssue[] = [];
  if (typeof graph.preset === 'string' && graph.preset.length > 0 && !hasPreset(graph.preset)) {
    warnings.push({
      path: '$.preset',
      message: `unrecognized preset "${graph.preset}" (will fall back to "rails-woods"; known presets include "c4", "rails-woods")`
    });
  }

  const clusterCanonical = new Map<string, string>();
  const unknownTypes = new Set<string>();
  for (let idx = 0; idx < graph.nodes.length; idx++) {
    const n = graph.nodes[idx];
    if (!n) continue;
    if (hasPreset(graph.preset) && typeof n.type === 'string' && n.type && !isKnownNodeKind(graph.preset, n.type) && !unknownTypes.has(n.type)) {
      unknownTypes.add(n.type);
      warnings.push({
        path: `$.nodes[${idx}].type`,
        message: `unknown node kind "${n.type}" for preset "${graph.preset}" (will render with default kind)`
      });
    }
    const dc = n.memberships?.domainCluster;
    if (typeof dc === 'string' && dc.length > 0) {
      const lower = dc.toLowerCase();
      const prev = clusterCanonical.get(lower);
      if (prev && prev !== dc) {
        warnings.push({
          path: `$.nodes[${idx}].memberships.domainCluster`,
          message: `domainCluster "${dc}" differs only in case from "${prev}" and will create a duplicate container`
        });
      } else if (!prev) {
        clusterCanonical.set(lower, dc);
      }
    }
  }

  const ALLOWED_SPAN_KEYS = new Set([
    'id', 'parentId', 'order', 'from', 'to', 'kind', 'label', 'boundary',
    'triggerPhase', 'fragment', 'condition', 'branch', 'links', 'repeat',
    'scenarioIds', 'startMs', 'durationMs', 'attributes', 'receipt', 'evidence'
  ]);
  const SPAN_KEY_HINTS: Record<string, string> = {
    scenarioId: 'scenarioIds',
    guard: 'condition',
    branches: 'branch',
    spanIds: 'scenarioIds',
    activeBranches: 'scenarioIds'
  };
  const ALLOWED_SCENARIO_KEYS = new Set(['id', 'label', 'conditions']);
  const SCENARIO_KEY_HINTS: Record<string, string> = {
    branches: 'conditions',
    spanIds: 'conditions',
    activeBranches: 'conditions',
    guards: 'conditions'
  };

  for (let fIdx = 0; fIdx < (graph.flows ?? []).length; fIdx++) {
    const flow = graph.flows![fIdx];
    if (!flow) continue;
    const knownConds = new Set<string>();
    if (Array.isArray(flow.scenarios)) {
      for (let scIdx = 0; scIdx < flow.scenarios.length; scIdx++) {
        const sc = flow.scenarios[scIdx];
        if (!isObject(sc)) continue;
        for (const k of Object.keys(sc)) {
          if (!ALLOWED_SCENARIO_KEYS.has(k)) {
            const hint = SCENARIO_KEY_HINTS[k];
            warnings.push({
              path: `$.flows[${fIdx}].scenarios[${scIdx}].${k}`,
              message: hint
                ? `unrecognized scenario property "${k}" (did you mean "${hint}"?)`
                : `unrecognized scenario property "${k}" (ignored)`
            });
          }
        }
        if (isObject(sc.conditions)) {
          for (const k of Object.keys(sc.conditions)) knownConds.add(k);
        }
      }
    }
    for (let sIdx = 0; sIdx < (flow.spans ?? []).length; sIdx++) {
      const sp = flow.spans[sIdx];
      if (!isObject(sp)) continue;
      for (const k of Object.keys(sp)) {
        if (!ALLOWED_SPAN_KEYS.has(k)) {
          const hint = SPAN_KEY_HINTS[k];
          warnings.push({
            path: `$.flows[${fIdx}].spans[${sIdx}].${k}`,
            message: hint
              ? `unrecognized span property "${k}" (did you mean "${hint}"?)`
              : `unrecognized span property "${k}" (ignored)`
          });
        }
      }
      if (Array.isArray(flow.scenarios) && flow.scenarios.length > 0 && sp.condition && !knownConds.has(sp.condition)) {
        warnings.push({
          path: `$.flows[${fIdx}].spans[${sIdx}].condition`,
          message: `span condition "${sp.condition}" is not defined in any scenario.conditions (scenarios will not filter this span)`
        });
      }
      if (isObject(sp.receipt)) {
        collectReceiptWarnings(`$.flows[${fIdx}].spans[${sIdx}].receipt`, sp.receipt, warnings);
      }
    }
  }

  if (graph.meta?.snapshotBinding !== undefined) {
    const certCheck = validateSnapshotBindingCertificate(graph.meta.snapshotBinding);
    for (const issue of certCheck.issues) {
      warnings.push({
        path: `$.meta.snapshotBinding${issue.path === '$' ? '' : issue.path.slice(1)}`,
        message: `${issue.message} (external overlays will remain unbound)`
      });
    }
  }

  return warnings;
}

/**
 * Validates the concrete fields of a `SnapshotBindingCertificate`.
 * Never accepts caller-supplied `verified: true` flags as certification.
 */
export function validateSnapshotBindingCertificate(input: unknown): ValidationResult {
  const issues: ValidationIssue[] = [];
  if (!isObject(input)) {
    return { valid: false, issues: [{ path: '$', message: 'snapshotBinding must be an object' }] };
  }
  const cert = input as Partial<SnapshotBindingCertificate>;
  const reqStr = (field: keyof SnapshotBindingCertificate, label: string) => {
    const val = cert[field];
    if (typeof val !== 'string' || val.trim().length === 0) {
      issues.push({ path: `$.${field}`, message: `${label} must be a non-empty string` });
    }
  };
  reqStr('repository', 'repository');
  reqStr('revision', 'revision');
  if (cert.workingTreeState !== 'clean' && cert.workingTreeState !== 'dirty') {
    issues.push({ path: '$.workingTreeState', message: 'workingTreeState must be "clean" or "dirty"' });
  } else if (cert.workingTreeState === 'dirty') {
    reqStr('dirtyFingerprint', 'dirtyFingerprint (required when workingTreeState is "dirty")');
  } else if (cert.dirtyFingerprint !== undefined) {
    issues.push({ path: '$.dirtyFingerprint', message: 'dirtyFingerprint must be omitted when workingTreeState is "clean"' });
  }
  reqStr('extractionId', 'extractionId');
  reqStr('generation', 'generation');
  reqStr('artifactId', 'artifactId');
  return { valid: issues.length === 0, issues };
}

function collectReceiptWarnings(path: string, receipt: Record<string, unknown>, warnings: ValidationIssue[]): void {
  if (typeof receipt.assertionDelta === 'string' && receipt.assertionDelta.length > 0) {
    const prov = typeof receipt.provenance === 'string' ? receipt.provenance.trim() : '';
    if (!prov) {
      warnings.push({
        path: `${path}.provenance`,
        message: `assertionDelta "${receipt.assertionDelta}" should include a provenance tag (e.g. "agent-interpretation") so interpretation stays distinct from indexed facts`
      });
    }
  }
  if (isObject(receipt.runtime) && receipt.runtime.status === 'verified') {
    const src = typeof receipt.runtime.source === 'string' ? receipt.runtime.source.trim() : '';
    if (!src) {
      warnings.push({
        path: `${path}.runtime.source`,
        message: 'runtime receipt with status="verified" should name its observation source (e.g. test suite or trace ID)'
      });
    }
  }
}

/**
 * Checks a diff against an optional base graph for non-fatal consistency warnings
 * (e.g. case-insensitive `domainCluster` typos creating duplicate containers).
 */
export function collectDiffWarnings(diff: ArchDiffV1, baseGraph?: ArchGraphV1 | null): ValidationIssue[] {
  const warnings: ValidationIssue[] = [];
  const clusterCanonical = new Map<string, string>();
  if (baseGraph) {
    for (const n of baseGraph.nodes) {
      const dc = n.memberships?.domainCluster;
      if (typeof dc === 'string' && dc.length > 0) {
        const lower = dc.toLowerCase();
        if (!clusterCanonical.has(lower)) clusterCanonical.set(lower, dc);
      }
    }
  }

  const checkCluster = (path: string, dc: string | null | undefined) => {
    if (typeof dc !== 'string' || dc.length === 0) return;
    const lower = dc.toLowerCase();
    const prev = clusterCanonical.get(lower);
    if (prev && prev !== dc) {
      warnings.push({
        path,
        message: `domainCluster "${dc}" differs only in case from existing cluster "${prev}" and will create a duplicate container`
      });
    } else if (!prev) {
      clusterCanonical.set(lower, dc);
    }
  };

  for (let idx = 0; idx < diff.operations.length; idx++) {
    const op = diff.operations[idx];
    if (!op) continue;
    if (op.op === 'add_node') {
      checkCluster(`$.operations[${idx}].node.memberships.domainCluster`, op.node?.memberships?.domainCluster);
    } else if (op.op === 'move_node' && op.groupingMode === 'domainCluster') {
      checkCluster(`$.operations[${idx}].newParentGroup`, op.newParentGroup);
    } else if (op.op === 'split_node') {
      for (let j = 0; j < (op.into?.length ?? 0); j++) {
        checkCluster(`$.operations[${idx}].into[${j}].memberships.domainCluster`, op.into[j]?.memberships?.domainCluster);
      }
    } else if (op.op === 'merge_nodes') {
      checkCluster(`$.operations[${idx}].into.memberships.domainCluster`, op.into?.memberships?.domainCluster);
    }
    if (isObject(op.receipt)) {
      collectReceiptWarnings(`$.operations[${idx}].receipt`, op.receipt as Record<string, unknown>, warnings);
    }
  }

  return warnings;
}

export function validateDiff(input: unknown): ValidationResult {
  const issues: ValidationIssue[] = [];
  if (!isObject(input)) return { valid: false, issues: [{ path: '$', message: 'Diff must be an object' }] };

  if (input.schemaVersion !== 'arch.diff.v1') {
    issues.push({ path: '$.schemaVersion', message: 'Expected "arch.diff.v1"' });
  }
  if (typeof input.baseGeneration !== 'string' || !input.baseGeneration) {
    issues.push({ path: '$.baseGeneration', message: 'baseGeneration is required' });
  }
  if (typeof input.title !== 'string' || !input.title) {
    issues.push({ path: '$.title', message: 'title is required' });
  }
  if (!isObject(input.author) || (input.author.type !== 'human' && input.author.type !== 'agent')) {
    issues.push({ path: '$.author.type', message: 'author.type must be "human" or "agent"' });
  }
  if (!Array.isArray(input.operations)) {
    issues.push({ path: '$.operations', message: 'operations must be an array' });
    return { valid: false, issues };
  }

  const diff = input as unknown as ArchDiffV1;
  const opIds = new Set<string>();

  diff.operations.forEach((op, idx) => {
    if (!isObject(op) || typeof op.opId !== 'string' || !op.opId) {
      issues.push({ path: `$.operations[${idx}].opId`, message: 'opId is required' });
      return;
    }
    if (opIds.has(op.opId)) {
      issues.push({ path: `$.operations[${idx}].opId`, message: `duplicate opId "${op.opId}"` });
    }
    opIds.add(op.opId);

    const checkNoSyn = (field: string, value: unknown) => {
      if (typeof value === 'string' && isSyntheticId(value)) {
        issues.push({
          path: `$.operations[${idx}].${field}`,
          message: `diff operation cannot target synthetic slice artifact "${value}"`
        });
      }
    };

    switch (op.op) {
      case 'add_node':
        if (!isObject(op.node) || typeof op.node.id !== 'string') {
          issues.push({ path: `$.operations[${idx}].node`, message: 'add_node requires node object with id' });
        } else {
          checkNoSyn('node.id', op.node.id);
        }
        break;
      case 'update_node': {
        checkNoSyn('nodeId', op.nodeId);
        if (!isObject(op.patch)) {
          issues.push({ path: `$.operations[${idx}].patch`, message: 'update_node requires patch object' });
        } else {
          const allowed = new Set(['label', 'layer', 'badges']);
          for (const key of Object.keys(op.patch)) {
            if (!allowed.has(key)) {
              issues.push({ path: `$.operations[${idx}].patch.${key}`, message: `disallowed patch key "${key}"` });
            }
          }
        }
        break;
      }
      case 'remove_node':
      case 'move_node':
        checkNoSyn('nodeId', op.nodeId);
        break;
      case 'add_edge':
        if (!isObject(op.edge)) {
          issues.push({ path: `$.operations[${idx}].edge`, message: 'add_edge requires edge object' });
        } else {
          checkNoSyn('edge.id', op.edge.id);
          checkNoSyn('edge.source', op.edge.source);
          checkNoSyn('edge.target', op.edge.target);
        }
        break;
      case 'remove_edge':
        checkNoSyn('edgeId', op.edgeId);
        break;
      case 'rewire_edge':
        checkNoSyn('edgeId', op.edgeId);
        checkNoSyn('newSource', op.newSource);
        checkNoSyn('newTarget', op.newTarget);
        break;
      case 'split_node':
        checkNoSyn('sourceId', op.sourceId);
        if (!Array.isArray(op.into) || op.into.length === 0) {
          issues.push({ path: `$.operations[${idx}].into`, message: 'split_node.into must be a non-empty array' });
        } else {
          op.into.forEach((n, j) => checkNoSyn(`into[${j}].id`, isObject(n) ? n.id : undefined));
        }
        break;
      case 'merge_nodes':
        if (!Array.isArray(op.sourceIds) || op.sourceIds.length === 0) {
          issues.push({ path: `$.operations[${idx}].sourceIds`, message: 'merge_nodes.sourceIds must be a non-empty array' });
        } else {
          op.sourceIds.forEach((id, j) => checkNoSyn(`sourceIds[${j}]`, id));
        }
        if (!isObject(op.into)) {
          issues.push({ path: `$.operations[${idx}].into`, message: 'merge_nodes.into is required' });
        } else {
          checkNoSyn('into.id', op.into.id);
        }
        break;
      case 'add_note':
        if (typeof op.text !== 'string') {
          issues.push({ path: `$.operations[${idx}].text`, message: 'add_note.text must be a string' });
        }
        break;
      default:
        issues.push({ path: `$.operations[${idx}].op`, message: `unknown op "${String((op as any).op)}"` });
    }
  });

  return { valid: issues.length === 0, issues };
}

export function validateSlice(input: unknown): ValidationResult {
  const issues: ValidationIssue[] = [];
  if (!isObject(input)) return { valid: false, issues: [{ path: '$', message: 'Slice must be an object' }] };
  if (input.schemaVersion !== 'arch.slice.v1') {
    issues.push({ path: '$.schemaVersion', message: 'Expected "arch.slice.v1"' });
  }
  if (typeof input.generation !== 'string' || !input.generation) {
    issues.push({ path: '$.generation', message: 'generation is required' });
  }
  if (typeof input.viewKind !== 'string' || !VALID_VIEW_KINDS.has(input.viewKind as SliceViewKind)) {
    issues.push({ path: '$.viewKind', message: 'invalid viewKind' });
  }
  if (!isObject(input.truncation)) {
    issues.push({ path: '$.truncation', message: 'truncation object is required' });
  }
  if (!Array.isArray(input.nodes) || !Array.isArray(input.edges)) {
    issues.push({ path: '$', message: 'nodes and edges must be arrays' });
    return { valid: false, issues };
  }

  const slice = input as unknown as ArchSliceV1;
  const nodeIds = new Set<string>();
  for (let idx = 0; idx < slice.nodes.length; idx++) {
    const n = slice.nodes[idx];
    if (!isObject(n) || typeof n.id !== 'string' || !n.id) {
      issues.push({ path: `$.nodes[${idx}].id`, message: 'node id is required' });
      continue;
    }
    if (nodeIds.has(n.id)) {
      issues.push({ path: `$.nodes[${idx}].id`, message: `duplicate slice node id "${n.id}"` });
    } else {
      nodeIds.add(n.id);
    }
  }
  const known = new Set<string>([
    ...nodeIds,
    ...(Array.isArray(slice.unloadedStubs) ? slice.unloadedStubs.map((s) => s.id) : [])
  ]);

  slice.edges.forEach((e, idx) => {
    if (!known.has(e.source)) {
      issues.push({ path: `$.edges[${idx}].source`, message: `dangling slice edge source "${e.source}"` });
    }
    if (!known.has(e.target)) {
      issues.push({ path: `$.edges[${idx}].target`, message: `dangling slice edge target "${e.target}"` });
    }
  });

  const warnings: ValidationIssue[] = [];
  if (slice.snapshotBinding !== undefined) {
    const certCheck = validateSnapshotBindingCertificate(slice.snapshotBinding);
    for (const issue of certCheck.issues) {
      warnings.push({
        path: `$.snapshotBinding${issue.path === '$' ? '' : issue.path.slice(1)}`,
        message: `${issue.message} (external overlays will remain unbound)`
      });
    }
  }

  return warnings.length > 0 ? { valid: issues.length === 0, issues, warnings } : { valid: issues.length === 0, issues };
}

export function validateLayout(input: unknown): ValidationResult {
  const issues: ValidationIssue[] = [];
  if (!isObject(input)) return { valid: false, issues: [{ path: '$', message: 'Layout must be an object' }] };
  const layout = input as Partial<ArchLayoutV1>;
  if (layout.schemaVersion !== 'arch.layout.v1') {
    issues.push({ path: '$.schemaVersion', message: 'Expected "arch.layout.v1"' });
  }
  if (typeof layout.generation !== 'string' || !layout.generation) {
    issues.push({ path: '$.generation', message: 'generation is required' });
  }
  if (typeof layout.sliceHash !== 'string' || !layout.sliceHash) {
    issues.push({ path: '$.sliceHash', message: 'sliceHash is required' });
  }
  if (!isObject(layout.positions)) {
    issues.push({ path: '$.positions', message: 'positions must be an object map' });
  }
  return { valid: issues.length === 0, issues };
}
