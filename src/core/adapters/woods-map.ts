import { canopyEdgeId, canopyNodeId, type IdEncodingOptions } from '../ids.ts';
import type { GraphIndex } from '../slice.ts';
import type {
  ArchBlastAffected,
  ArchBlastOverlay,
  ArchEdge,
  ArchFlowOverlay,
  ArchGraphV1,
  ArchNode,
  ArchSliceV1,
  ArchTimelineCommit,
  ArchTimelineOverlay,
  DataProvider,
  GroupingMode,
  PathResult,
  SliceEdge,
  SliceNode,
  SnapshotBindingCertificate,
  TypedUnitRef,
  UnloadedStub,
  WorkingTreeState
} from '../types.ts';
import { validateSnapshotBindingCertificate } from '../validate.ts';

/** Rails ActiveSupport `to_json` escapes `<`, `>`, `&`, U+2028, U+2029 by default. */
export const WOODS_MAP_ID_OPTIONS: IdEncodingOptions = { escapeHtmlEntities: true };

export interface WoodsMapSnapshotBindingPayload {
  repository?: string | null;
  repo?: string | null;
  revision?: string | null;
  git_sha?: string | null;
  working_tree_state?: string | null;
  workingTreeState?: string | null;
  dirty?: boolean | null;
  dirty_fingerprint?: string | null;
  dirtyFingerprint?: string | null;
  extraction_id?: string | null;
  extractionId?: string | null;
  build_id?: string | null;
  generation?: string | number | null;
  artifact_id?: string | null;
  artifactId?: string | null;
  [key: string]: unknown;
}

export interface WoodsMapBoundaryEntry {
  node_id: string;
  hidden_edges: number;
  hidden_nodes: number;
}

export interface WoodsMapNeighbourhoodPayload {
  schema_version: number;
  snapshot_binding?: WoodsMapSnapshotBindingPayload | null;
  snapshotBinding?: SnapshotBindingCertificate | null;
  query: {
    centre: string;
    type: string;
    depth?: number;
    direction?: string;
    package?: string | null;
    node_limit?: number;
    edge_limit?: number;
  };
  provenance?: {
    generation?: string | number;
    generated_at?: string;
    extracted_at?: string;
    git_sha?: string | null;
    git_branch?: string | null;
    snapshot_binding?: WoodsMapSnapshotBindingPayload | null;
    snapshotBinding?: SnapshotBindingCertificate | null;
    [key: string]: unknown;
  };
  elements: {
    nodes: Array<{
      data: {
        id: string;
        identifier: string;
        type: string;
        label?: string;
        type_label?: string;
        focus?: boolean;
        file_path?: string | null;
        pagerank?: number | null;
        change_frequency?: number | null;
        hub?: boolean | null;
        cycle?: boolean | null;
        package?: string | null;
        domain_cluster?: string | null;
        namespace?: string | null;
      };
    }>;
    edges: Array<{
      data: {
        id: string;
        source: string;
        target: string;
        via?: string;
        via_label?: string;
        depth?: number;
        through?: string | null;
        cross_database?: boolean | null;
        async?: boolean;
      };
    }>;
  };
  truncation?: {
    truncated: boolean;
    node_limit?: number;
    edge_limit?: number;
    total_nodes: number;
    total_edges: number;
    omitted_nodes: number;
    omitted_edges: number;
    /** Real `WoodsMap::NeighbourhoodResponse` emits an Array; legacy Record also accepted. */
    boundaries?: WoodsMapBoundaryEntry[] | Record<string, { edges: number; nodes: number }>;
  };
}

export interface WoodsMapPalettePayload {
  query: string;
  generation?: string | number;
  complete?: boolean;
  error?: string;
  groups: Array<{
    name: string;
    total: number;
    items: Array<{
      identifier?: string;
      label: string;
      type: string;
      detail?: string;
      href?: string;
      file_path?: string;
    }>;
  }>;
}

export interface WoodsPublishedDependencyGraph {
  nodes: Record<
    string,
    {
      type: string;
      file_path?: string | null;
      namespace?: string | null;
      package?: string | null;
      container?: string | null;
      change_frequency?: number | null;
      [key: string]: unknown;
    }
  >;
  variants?: Array<{
    identifier: string;
    type: string;
    file_path?: string | null;
    namespace?: string | null;
    package?: string | null;
    edges?: Array<{
      target: string;
      via: string;
      type?: string | null;
      through?: string | null;
      cross_database?: boolean | null;
    }>;
  }>;
  edges: Record<
    string,
    Array<{
      target: string;
      via: string;
      type?: string | null;
      through?: string | null;
      cross_database?: boolean | null;
    }>
  >;
  pagerank?: Record<string, number>;
  stats?: Record<string, unknown>;
}

export interface WoodsPublishedGraphAnalysis {
  hubs?: Array<{ identifier: string; type?: string; dependents?: string[] | number }>;
  cycles?: Array<string[]>;
  domain_clusters?: Array<{ name: string; members: string[]; member_count?: number }>;
}

export interface WoodsPublishedManifest {
  generation?: string | number;
  extracted_at?: string;
  git_sha?: string | null;
  git_branch?: string | null;
  repository?: string | null;
  working_tree_state?: string | null;
  dirty?: boolean | null;
  dirty_fingerprint?: string | null;
  extraction_id?: string | null;
  build_id?: string | null;
  artifact_id?: string | null;
  snapshot_binding?: WoodsMapSnapshotBindingPayload | null;
  snapshotBinding?: SnapshotBindingCertificate | null;
  rails_version?: string | null;
  ruby_version?: string | null;
  woods_version?: string | null;
  total_units?: number;
}

function normalizeGeneration(raw: unknown): string | null {
  if (typeof raw === 'number' && Number.isFinite(raw)) return String(raw);
  if (typeof raw === 'string' && raw.trim().length > 0) return raw;
  return null;
}

function resolveExactAlias(values: unknown[]): { value: string; conflict: boolean; provided: boolean } {
  const present = values.filter((v) => v !== undefined && v !== null);
  if (present.length === 0) return { value: '', conflict: false, provided: false };
  const first = present[0];
  if (typeof first !== 'string' || first.trim().length === 0) {
    return { value: '', conflict: true, provided: true };
  }
  for (let i = 1; i < present.length; i++) {
    if (present[i] !== first) {
      return { value: '', conflict: true, provided: true };
    }
  }
  return { value: first, conflict: false, provided: true };
}

function invalidSnapshotBinding(): SnapshotBindingCertificate {
  return {
    repository: '',
    revision: '',
    workingTreeState: '' as WorkingTreeState,
    extractionId: '',
    generation: '',
    artifactId: ''
  };
}

function isPlainRecord(raw: unknown): raw is Record<string, unknown> {
  return typeof raw === 'object' && raw !== null && !Array.isArray(raw);
}

function hasExplicitBindingField(src: WoodsMapSnapshotBindingPayload): boolean {
  return (
    src.repository !== undefined ||
    src.repo !== undefined ||
    src.revision !== undefined ||
    src.working_tree_state !== undefined ||
    src.workingTreeState !== undefined ||
    src.dirty !== undefined ||
    src.dirty_fingerprint !== undefined ||
    src.dirtyFingerprint !== undefined ||
    src.extraction_id !== undefined ||
    src.extractionId !== undefined ||
    src.build_id !== undefined ||
    src.artifact_id !== undefined ||
    src.artifactId !== undefined
  );
}

function resolveWorkingTreeState(
  src: WoodsMapSnapshotBindingPayload
): { value: WorkingTreeState; conflict: boolean; provided: boolean } {
  const stateCandidates: unknown[] = [];
  if (src.workingTreeState !== undefined && src.workingTreeState !== null) {
    stateCandidates.push(src.workingTreeState);
  }
  if (src.working_tree_state !== undefined && src.working_tree_state !== null) {
    stateCandidates.push(src.working_tree_state);
  }
  if (src.dirty !== undefined && src.dirty !== null) {
    stateCandidates.push(typeof src.dirty === 'boolean' ? (src.dirty ? 'dirty' : 'clean') : '');
  }
  if (stateCandidates.length === 0) {
    return { value: '' as WorkingTreeState, conflict: false, provided: false };
  }
  const firstState = stateCandidates[0];
  const allMatch =
    (firstState === 'clean' || firstState === 'dirty') &&
    stateCandidates.every((candidate) => candidate === firstState);
  if (!allMatch) {
    return { value: '' as WorkingTreeState, conflict: true, provided: true };
  }
  return { value: firstState, conflict: false, provided: true };
}

function certificatesEqual(a: SnapshotBindingCertificate, b: SnapshotBindingCertificate): boolean {
  return (
    a.repository === b.repository &&
    a.revision === b.revision &&
    a.workingTreeState === b.workingTreeState &&
    a.dirtyFingerprint === b.dirtyFingerprint &&
    a.extractionId === b.extractionId &&
    a.generation === b.generation &&
    a.artifactId === b.artifactId
  );
}

function resolveUnambiguousGeneration(values: unknown[]): { value: string | null; conflict: boolean } {
  let resolved: string | null = null;
  for (const raw of values) {
    if (raw === undefined) continue;
    const norm = normalizeGeneration(raw);
    if (norm === null) return { value: null, conflict: true };
    if (resolved === null) {
      resolved = norm;
    } else if (resolved !== norm) {
      return { value: null, conflict: true };
    }
  }
  return { value: resolved, conflict: false };
}

function wrapperContradictsCertificate(
  w: WoodsMapSnapshotBindingPayload,
  cert: SnapshotBindingCertificate
): boolean {
  if ((w.repository !== undefined && w.repository !== null) || (w.repo !== undefined && w.repo !== null)) {
    const r = resolveExactAlias([w.repository, w.repo]);
    if (r.conflict || r.value !== cert.repository) return true;
  }
  if ((w.revision !== undefined && w.revision !== null) || (w.git_sha !== undefined && w.git_sha !== null)) {
    const r = resolveExactAlias([w.revision, w.git_sha]);
    if (r.conflict || r.value !== cert.revision) return true;
  }
  if (
    (w.extractionId !== undefined && w.extractionId !== null) ||
    (w.extraction_id !== undefined && w.extraction_id !== null) ||
    (w.build_id !== undefined && w.build_id !== null)
  ) {
    const r = resolveExactAlias([w.extractionId, w.extraction_id, w.build_id]);
    if (r.conflict || r.value !== cert.extractionId) return true;
  }
  if ((w.artifactId !== undefined && w.artifactId !== null) || (w.artifact_id !== undefined && w.artifact_id !== null)) {
    const r = resolveExactAlias([w.artifactId, w.artifact_id]);
    if (r.conflict || r.value !== cert.artifactId) return true;
  }
  if (
    (w.dirtyFingerprint !== undefined && w.dirtyFingerprint !== null) ||
    (w.dirty_fingerprint !== undefined && w.dirty_fingerprint !== null)
  ) {
    const r = resolveExactAlias([w.dirtyFingerprint, w.dirty_fingerprint]);
    if (r.conflict || r.value !== cert.dirtyFingerprint) return true;
  }
  const state = resolveWorkingTreeState(w);
  if (state.provided && (state.conflict || state.value !== cert.workingTreeState)) {
    return true;
  }
  if (w.generation !== undefined) {
    const wGen = normalizeGeneration(w.generation);
    if (wGen === null || wGen !== cert.generation) return true;
  }
  return false;
}

/**
 * Normalizes a Woods/WoodsMap snake_case or camelCase snapshot provenance payload into a
 * `SnapshotBindingCertificate` shape without ever accepting caller-supplied `verified: true`.
 * Fails closed on contradictory alias values (e.g. `workingTreeState: "clean"` + `dirty: true`)
 * and never repairs an explicitly supplied invalid `generation` using `fallbackGeneration`.
 * Returns `undefined` only when no binding fields are present at all (legacy payloads).
 */
export function normalizeSnapshotBindingPayload(
  raw: WoodsMapSnapshotBindingPayload | SnapshotBindingCertificate | null | undefined,
  fallbackGeneration?: string | null
): SnapshotBindingCertificate | undefined {
  if (!isPlainRecord(raw)) return undefined;
  const src = raw as WoodsMapSnapshotBindingPayload;
  if (!hasExplicitBindingField(src)) return undefined;

  const repo = resolveExactAlias([src.repository, src.repo]);
  const rev = resolveExactAlias([src.revision, src.git_sha]);
  const extraction = resolveExactAlias([src.extractionId, src.extraction_id, src.build_id]);
  const artifact = resolveExactAlias([src.artifactId, src.artifact_id]);
  const dirtyFp = resolveExactAlias([src.dirtyFingerprint, src.dirty_fingerprint]);
  const state = resolveWorkingTreeState(src);
  const hasExplicitGeneration = src.generation !== undefined;
  const generation = hasExplicitGeneration
    ? (normalizeGeneration(src.generation) ?? '')
    : (normalizeGeneration(fallbackGeneration) ?? '');

  return {
    repository: repo.conflict ? '' : repo.value,
    revision: rev.conflict ? '' : rev.value,
    workingTreeState: state.conflict ? ('' as WorkingTreeState) : state.value,
    ...(dirtyFp.provided ? { dirtyFingerprint: dirtyFp.conflict ? '' : dirtyFp.value } : {}),
    extractionId: extraction.conflict ? '' : extraction.value,
    generation,
    artifactId: artifact.conflict ? '' : artifact.value
  };
}

/**
 * Reconciles all supplied snapshot binding evidence containers (explicit adapter argument,
 * `snapshotBinding`, `snapshot_binding`, and `provenance` / `manifest` wrappers).
 * Fails closed on any container/wrapper contradiction or invalid explicit container, while
 * preserving `undefined` for legacy payloads with no concrete binding evidence.
 */
function reconcileSnapshotBindings(opts: {
  explicit?: unknown[];
  wrappers?: unknown[];
  enclosingGenerations?: unknown[];
}): SnapshotBindingCertificate | undefined {
  const explicitContainers: WoodsMapSnapshotBindingPayload[] = [];
  const wrapperRecords: Array<{ wrapper: WoodsMapSnapshotBindingPayload; hasNested: boolean }> = [];
  const activeWrappers: WoodsMapSnapshotBindingPayload[] = [];
  const genCandidates: unknown[] = [...(opts.enclosingGenerations ?? [])];
  let hasInvalidContainer = false;

  for (const item of opts.explicit ?? []) {
    if (item === undefined) continue;
    if (!isPlainRecord(item)) {
      hasInvalidContainer = true;
      continue;
    }
    explicitContainers.push(item as WoodsMapSnapshotBindingPayload);
  }

  for (const wrapper of opts.wrappers ?? []) {
    if (wrapper === undefined || wrapper === null) continue;
    if (!isPlainRecord(wrapper)) {
      hasInvalidContainer = true;
      continue;
    }
    const w = wrapper as WoodsMapSnapshotBindingPayload;
    if (w.generation !== undefined) {
      genCandidates.push(w.generation);
    }
    const nestedCamel = w.snapshotBinding;
    const nestedSnake = w.snapshot_binding;
    const hasNested = nestedCamel !== undefined || nestedSnake !== undefined;

    if (nestedCamel !== undefined) {
      if (!isPlainRecord(nestedCamel)) hasInvalidContainer = true;
      else explicitContainers.push(nestedCamel as WoodsMapSnapshotBindingPayload);
    }
    if (nestedSnake !== undefined) {
      if (!isPlainRecord(nestedSnake)) hasInvalidContainer = true;
      else explicitContainers.push(nestedSnake as WoodsMapSnapshotBindingPayload);
    }

    wrapperRecords.push({ wrapper: w, hasNested });
  }

  if (hasInvalidContainer) return invalidSnapshotBinding();

  if (explicitContainers.length > 0) {
    const enclosingGen = resolveUnambiguousGeneration(genCandidates);
    if (enclosingGen.conflict) return invalidSnapshotBinding();

    let canonical: SnapshotBindingCertificate | null = null;
    for (const container of explicitContainers) {
      const normalized = normalizeSnapshotBindingPayload(container, enclosingGen.value);
      if (!normalized) return invalidSnapshotBinding();
      if (canonical === null) {
        canonical = normalized;
      } else if (!certificatesEqual(canonical, normalized)) {
        return invalidSnapshotBinding();
      }
    }

    if (!canonical) return invalidSnapshotBinding();
    for (const rec of wrapperRecords) {
      if (wrapperContradictsCertificate(rec.wrapper, canonical)) {
        return invalidSnapshotBinding();
      }
    }
    return canonical;
  }

  const hasAnyFlatBindingEvidence = wrapperRecords.some(
    (rec) => !rec.hasNested && hasExplicitBindingField(rec.wrapper)
  );
  if (!hasAnyFlatBindingEvidence) return undefined;

  const enclosingGen = resolveUnambiguousGeneration(genCandidates);
  if (enclosingGen.conflict) return invalidSnapshotBinding();

  let canonical: SnapshotBindingCertificate | null = null;
  for (const rec of wrapperRecords) {
    const normalized = !rec.hasNested
      ? normalizeSnapshotBindingPayload(rec.wrapper, enclosingGen.value)
      : undefined;
    if (normalized && validateSnapshotBindingCertificate(normalized).valid) {
      if (canonical === null) {
        canonical = normalized;
      } else if (!certificatesEqual(canonical, normalized)) {
        return invalidSnapshotBinding();
      }
    } else {
      activeWrappers.push(rec.wrapper);
    }
  }

  if (!canonical) return invalidSnapshotBinding();
  for (const w of activeWrappers) {
    if (wrapperContradictsCertificate(w, canonical)) {
      return invalidSnapshotBinding();
    }
  }
  return canonical;
}

function indexBoundaries(
  raw: WoodsMapBoundaryEntry[] | Record<string, { edges: number; nodes: number }> | undefined
): Map<string, { edges: number; nodes: number }> {
  const map = new Map<string, { edges: number; nodes: number }>();
  if (!raw) return map;
  if (Array.isArray(raw)) {
    for (const entry of raw) {
      if (entry && typeof entry.node_id === 'string') {
        map.set(entry.node_id, {
          edges: Number(entry.hidden_edges) || 0,
          nodes: Number(entry.hidden_nodes) || 0
        });
      }
    }
    return map;
  }
  for (const [k, v] of Object.entries(raw)) {
    if (v) map.set(k, { edges: Number(v.edges) || 0, nodes: Number(v.nodes) || 0 });
  }
  return map;
}

function deriveDomainCluster(
  identifier: string,
  meta: { namespace?: string | null; package?: string | null; file_path?: string | null },
  clusterByMember: Map<string, string>
): string {
  const explicit = clusterByMember.get(identifier);
  if (explicit) return explicit;
  if (meta.package) return meta.package;

  // Derive cleanly from file_path when available (e.g. lib/woods/extractors/... -> extractors, app/models/entities/... -> entities)
  if (meta.file_path) {
    const clean = meta.file_path.replace(/^\/+/, '');
    const parts = clean.split('/');
    if (parts[0] === 'app' && parts.length >= 3) {
      return parts.length >= 4 ? parts[2]! : parts[1]!;
    }
    if (parts[0] === 'lib' && parts.length >= 3) {
      return parts.length >= 4 ? parts[2]! : parts[1]!;
    }
    if (parts[0] === 'packs' && parts.length >= 2) {
      return parts[1]!;
    }
    if (parts.length >= 2) return parts[0]!;
  }

  if (meta.namespace) {
    const segs = meta.namespace.split('::').filter(Boolean);
    if (segs.length >= 2) return segs[1]!;
    if (segs.length === 1) return segs[0]!;
  }
  const idClean = identifier.replace(/\s+\[[^\]]+\]$/, '');
  const idSegs = idClean.split('::').filter(Boolean);
  if (idSegs.length >= 2) return idSegs[0]!;
  return 'Core';
}

function derivePackage(meta: { package?: string | null; file_path?: string | null }): string | null {
  if (meta.package) return meta.package;
  if (!meta.file_path) return null;
  const parts = meta.file_path.replace(/^\/+/, '').split('/');
  if (parts[0] === 'packs' && parts.length >= 2) return `packs/${parts[1]}`;
  if (parts.length >= 3) return `${parts[0]}/${parts[1]}`;
  return parts[0] ?? null;
}

function shortUnitLabel(identifier: string, type: string): string {
  const withoutFileTag = identifier.replace(/\s+\[[^\]]+\]$/, '');
  if (type === 'ruby_file') {
    const stripped = withoutFileTag.replace(/^file:/, '');
    return stripped.split('/').pop() ?? stripped;
  }
  if (type === 'database_table') {
    return withoutFileTag.replace(/^table:/, '');
  }
  return withoutFileTag.split('::').pop() ?? withoutFileTag;
}

/**
 * Converts a live `WoodsMap::NeighbourhoodResponse` JSON payload into a generation-pinned `arch.slice.v1`.
 * Accepts both integer (`11`) and string (`"gen_11"`) generations, supports both Array and Record
 * `truncation.boundaries`, defaults to Rails ActiveSupport JSON escaping for ID parity, and emits
 * `unloadedStubs` for any edge endpoint outside `elements.nodes`.
 */
export function fromWoodsMapNeighbourhood(
  payload: WoodsMapNeighbourhoodPayload,
  idOpts: IdEncodingOptions = WOODS_MAP_ID_OPTIONS
): ArchSliceV1 {
  const generation = normalizeGeneration(payload.provenance?.generation);
  if (!generation) {
    throw new Error('WoodsMap payload missing provenance.generation — refusing to mix unpinned snapshot');
  }

  const boundaries = indexBoundaries(payload.truncation?.boundaries);
  const nodeIds = new Set<string>();

  const nodes: SliceNode[] = payload.elements.nodes.map(({ data }) => {
    const id = data.id || canopyNodeId(data.identifier, data.type, idOpts);
    nodeIds.add(id);
    const b = boundaries.get(id) ?? boundaries.get(`${data.identifier}:${data.type}`);
    return {
      id,
      identifier: data.identifier,
      label: data.label ?? shortUnitLabel(data.identifier, data.type),
      type: data.type,
      kind: data.type,
      synthetic: false,
      hot: Boolean(data.hub),
      badges: [
        ...(data.hub ? ['hub'] : []),
        ...(data.cycle ? ['cycle'] : [])
      ],
      boundary: b && (b.edges > 0 || b.nodes > 0)
        ? { omittedNodes: b.nodes, omittedEdges: b.edges, cursor: `woods-map:boundary:${encodeURIComponent(id)}` }
        : undefined
    };
  });

  const computedFocusId = canopyNodeId(payload.query.centre, payload.query.type, idOpts);
  const matchedFocus = nodes.find(
    (n) => n.id === computedFocusId || (n.identifier === payload.query.centre && n.type === payload.query.type)
  );

  const stubsMap = new Map<string, UnloadedStub>();
  const edges: SliceEdge[] = payload.elements.edges.map(({ data }) => {
    for (const endpoint of [data.source, data.target]) {
      if (!nodeIds.has(endpoint) && !stubsMap.has(endpoint)) {
        stubsMap.set(endpoint, { id: endpoint, label: endpoint, reason: 'outside_slice' });
      }
    }
    const baseLabel = data.via_label || data.via || '';
    const extra = [data.through ? `via ${data.through}` : '', data.cross_database ? 'cross-db' : ''].filter(Boolean).join(', ');
    return {
      id: data.id,
      source: data.source,
      target: data.target,
      label: extra ? `${baseLabel} (${extra})` : baseLabel,
      via: data.via,
      weight: 1,
      async: Boolean(data.async || data.via === 'enqueue' || data.via === 'sidekiq' || data.via === 'active_job'),
      synthetic: false
    };
  });

  const snapshotBinding = reconcileSnapshotBindings({
    explicit: [payload.snapshotBinding, payload.snapshot_binding],
    wrappers: [payload.provenance],
    enclosingGenerations: [generation]
  });

  const trunc = payload.truncation;
  return {
    schemaVersion: 'arch.slice.v1',
    generation,
    ...(snapshotBinding ? { snapshotBinding } : {}),
    viewKind: 'neighborhood',
    groupingMode: 'package',
    focusNodeId: matchedFocus?.id ?? computedFocusId,
    nodes,
    edges,
    unloadedStubs: [...stubsMap.values()],
    truncation: {
      truncated: Boolean(trunc?.truncated),
      totalUnits: trunc?.total_nodes ?? nodes.length,
      totalEdges: trunc?.total_edges ?? edges.length,
      visibleNodes: nodes.length,
      visibleEdges: edges.length,
      omittedNodes: trunc?.omitted_nodes ?? 0,
      omittedEdges: trunc?.omitted_edges ?? 0,
      ...(trunc?.truncated
        ? { reason: `WoodsMap response bounded (${nodes.length}/${trunc.total_nodes} nodes, ${edges.length}/${trunc.total_edges} edges)` }
        : {})
    }
  };
}

/**
 * Directly converts a real on-disk `Woods::PublishedIndex` payload (`dependency_graph.json`,
 * optional `graph_analysis.json`, optional `manifest.json`) into canonical `arch.graph.v1`.
 * Preserves multi-type `variants[]`, hub/cycle/pagerank metrics, and matches `WoodsMap::GraphElements` IDs.
 */
export function fromWoodsPublishedGraph(input: {
  dependencyGraph: WoodsPublishedDependencyGraph;
  graphAnalysis?: WoodsPublishedGraphAnalysis | null;
  manifest?: WoodsPublishedManifest | null;
  generation?: string | number;
  title?: string;
  excludeTypes?: string[];
  idOptions?: IdEncodingOptions;
  snapshotBinding?: SnapshotBindingCertificate;
  snapshot_binding?: WoodsMapSnapshotBindingPayload | null;
  provenance?: WoodsMapSnapshotBindingPayload | null;
}): ArchGraphV1 {
  const idOpts = input.idOptions ?? WOODS_MAP_ID_OPTIONS;
  const manifestBinding = reconcileSnapshotBindings({
    explicit: [input.snapshotBinding, input.snapshot_binding],
    wrappers: [input.manifest, input.provenance],
    enclosingGenerations: [input.generation]
  });
  const generation =
    normalizeGeneration(input.generation) ??
    normalizeGeneration(input.manifest?.generation) ??
    normalizeGeneration(input.provenance?.generation) ??
    normalizeGeneration(manifestBinding?.generation) ??
    normalizeGeneration(input.manifest?.extracted_at) ??
    'gen_0';

  const excluded = new Set(input.excludeTypes ?? []);
  const hubSet = new Set<string>();
  const cycleSet = new Set<string>();
  const clusterByMember = new Map<string, string>();

  for (const h of input.graphAnalysis?.hubs ?? []) {
    if (h.identifier) hubSet.add(h.identifier);
  }
  for (const cyc of input.graphAnalysis?.cycles ?? []) {
    for (const id of cyc) cycleSet.add(id);
  }
  for (const c of input.graphAnalysis?.domain_clusters ?? []) {
    for (const m of c.members ?? []) clusterByMember.set(m, c.name);
  }

  const pagerank = input.dependencyGraph.pagerank ?? {};
  const nodeMap = new Map<string, ArchNode>();
  const keyToNodeId = new Map<string, string>();
  const primaryTypeOf = new Map<string, string>();

  const registerNode = (
    identifier: string,
    meta: { type: string; file_path?: string | null; namespace?: string | null; package?: string | null }
  ) => {
    const type = meta.type || 'unit';
    if (excluded.has(type)) return;
    if (!primaryTypeOf.has(identifier)) primaryTypeOf.set(identifier, type);
    const key = JSON.stringify([type, identifier]);
    if (keyToNodeId.has(key)) return;
    const id = canopyNodeId(identifier, type, idOpts);
    keyToNodeId.set(key, id);
    nodeMap.set(id, {
      id,
      identifier,
      type,
      label: shortUnitLabel(identifier, type),
      filePath: meta.file_path ?? null,
      memberships: {
        domainCluster: deriveDomainCluster(identifier, meta, clusterByMember),
        package: derivePackage(meta),
        namespace: meta.namespace ?? null
      },
      metrics: {
        hub: hubSet.has(identifier) || undefined,
        cycle: cycleSet.has(identifier) || undefined,
        pagerank: typeof pagerank[identifier] === 'number' ? pagerank[identifier] : undefined
      }
    });
  };

  for (const [identifier, meta] of Object.entries(input.dependencyGraph.nodes ?? {})) {
    registerNode(identifier, meta);
  }
  for (const v of input.dependencyGraph.variants ?? []) {
    registerNode(v.identifier, v);
  }

  const edgeMap = new Map<string, ArchEdge>();
  const registerEdge = (
    fromIdent: string,
    fromType: string,
    raw: { target: string; via: string; type?: string | null; through?: string | null; cross_database?: boolean | null }
  ) => {
    const srcId = keyToNodeId.get(JSON.stringify([fromType, fromIdent]));
    if (!srcId) return;
    const toType = raw.type || primaryTypeOf.get(raw.target);
    if (!toType) return;
    const tgtId = keyToNodeId.get(JSON.stringify([toType, raw.target]));
    if (!tgtId) return;
    const via = raw.via || 'reference';
    const eid = canopyEdgeId([fromIdent, fromType], via, [raw.target, toType], idOpts);
    if (edgeMap.has(eid)) return;
    edgeMap.set(eid, {
      id: eid,
      source: srcId,
      target: tgtId,
      via,
      async: via === 'enqueue' || via === 'sidekiq' || via === 'active_job',
      evidence: 'static',
      ...(raw.through ? { label: `${via} (via ${raw.through})` } : {})
    });
  };

  for (const [fromIdent, list] of Object.entries(input.dependencyGraph.edges ?? {})) {
    const fromType = primaryTypeOf.get(fromIdent);
    if (!fromType) continue;
    for (const raw of list) registerEdge(fromIdent, fromType, raw);
  }
  for (const v of input.dependencyGraph.variants ?? []) {
    for (const raw of v.edges ?? []) registerEdge(v.identifier, v.type, raw);
  }

  return {
    schemaVersion: 'arch.graph.v1',
    generation,
    preset: 'rails-woods',
    meta: {
      title: input.title ?? 'Woods Architecture Index',
      source: 'woods',
      generatedAt: input.manifest?.extracted_at,
      totalUnits: nodeMap.size,
      ...(manifestBinding ? { snapshotBinding: manifestBinding } : {})
    },
    nodes: [...nodeMap.values()],
    edges: [...edgeMap.values()]
  };
}

/**
 * Converts a simplified `{ units, edges }` export into canonical `arch.graph.v1`.
 * Caches node IDs by `type\0identifier` so large 20k-unit / 100k-edge graphs hash each unit once.
 */
export function fromWoodsExport(input: {
  generation: string;
  title?: string;
  generatedAt?: string;
  idOptions?: IdEncodingOptions;
  snapshotBinding?: SnapshotBindingCertificate;
  snapshot_binding?: WoodsMapSnapshotBindingPayload | null;
  provenance?: WoodsMapSnapshotBindingPayload | null;
  units: Array<{
    identifier: string;
    type: string;
    file_path?: string | null;
    domain_cluster?: string | null;
    package?: string | null;
    namespace?: string | null;
    layer?: string;
    hub?: boolean;
    cycle?: boolean;
    pagerank?: number;
  }>;
  edges: Array<{
    from: string;
    from_type: string;
    to: string;
    to_type: string;
    via: string;
    async?: boolean;
    evidence?: 'static' | 'inferred' | 'runtime' | 'declared';
  }>;
}): ArchGraphV1 {
  const idOpts = input.idOptions ?? WOODS_MAP_ID_OPTIONS;
  const nodeMap = new Map<string, ArchNode>();
  const keyToNodeId = new Map<string, string>();

  for (const u of input.units) {
    const key = JSON.stringify([u.type, u.identifier]);
    if (keyToNodeId.has(key)) continue;
    const id = canopyNodeId(u.identifier, u.type, idOpts);
    keyToNodeId.set(key, id);
    nodeMap.set(id, {
      id,
      identifier: u.identifier,
      type: u.type,
      label: u.identifier.split('::').pop() ?? u.identifier,
      layer: u.layer,
      filePath: u.file_path ?? null,
      memberships: {
        domainCluster: u.domain_cluster ?? null,
        package: u.package ?? null,
        namespace: u.namespace ?? null
      },
      metrics: {
        hub: u.hub,
        cycle: u.cycle,
        pagerank: u.pagerank
      }
    });
  }

  const edgeMap = new Map<string, ArchEdge>();
  for (const e of input.edges) {
    const source = keyToNodeId.get(JSON.stringify([e.from_type, e.from]));
    const target = keyToNodeId.get(JSON.stringify([e.to_type, e.to]));
    if (!source || !target) continue;
    const id = canopyEdgeId([e.from, e.from_type], e.via, [e.to, e.to_type], idOpts);
    if (edgeMap.has(id)) continue;
    edgeMap.set(id, {
      id,
      source,
      target,
      via: e.via,
      async: Boolean(e.async || e.via === 'enqueue'),
      evidence: e.evidence ?? 'static'
    });
  }

  const snapshotBinding = reconcileSnapshotBindings({
    explicit: [input.snapshotBinding, input.snapshot_binding],
    wrappers: [input.provenance],
    enclosingGenerations: [input.generation]
  });

  return {
    schemaVersion: 'arch.graph.v1',
    generation: input.generation,
    preset: 'rails-woods',
    meta: {
      title: input.title,
      source: 'woods',
      generatedAt: input.generatedAt,
      totalUnits: nodeMap.size,
      ...(snapshotBinding ? { snapshotBinding } : {})
    },
    nodes: [...nodeMap.values()],
    edges: [...edgeMap.values()]
  };
}

// ---------- Live WoodsMap HTTP DataProvider ----------

export class WoodsMapSnapshotExpiredError extends Error {
  readonly expectedGeneration: string;
  readonly actualGeneration?: string;

  constructor(expectedGeneration: string, actualGeneration?: string) {
    super(
      actualGeneration
        ? `WoodsMap snapshot expired: pinned generation ${expectedGeneration}, server returned ${actualGeneration}`
        : `WoodsMap snapshot generation ${expectedGeneration} has been pruned or expired`
    );
    this.name = 'WoodsMapSnapshotExpiredError';
    this.expectedGeneration = expectedGeneration;
    this.actualGeneration = actualGeneration;
  }
}

export interface WoodsMapDataProviderOptions {
  /** Mount base URL for `WoodsMap::Engine` (e.g. `"/woods_map"` or `"http://localhost:3000/woods_map"`). */
  baseUrl: string;
  /** Optional custom fetch implementation (for tests or auth headers). Defaults to `globalThis.fetch`. */
  fetchImpl?: typeof fetch;
  /** Optional local GraphIndex to serve Overview/Container/Path when `woods-map` has no JSON overview route yet. */
  fallbackIndex?: GraphIndex | null;
  /** Optional callback fired when a server publish advances/prunes the pinned generation. */
  onSnapshotExpired?: (err: WoodsMapSnapshotExpiredError) => void;
  /** Default neighbourhood limits (capped to WoodsMap::NeighbourhoodQuery MAX_NODES=300 / MAX_EDGES=1000). */
  nodeLimit?: number;
  edgeLimit?: number;
}

/** Builds a `WoodsMap` HTML unit inspector URL matching `config/routes.rb` (`/units/:type/*identifier`). */
export function woodsMapUnitUrl(baseUrl: string, type: string, identifier: string): string {
  const root = baseUrl.replace(/\/+$/, '');
  const encodedPath = identifier.split('/').map(encodeURIComponent).join('/');
  return `${root}/units/${encodeURIComponent(type)}/${encodedPath}`;
}

/**
 * Lazy server-backed `DataProvider` wired to live `WoodsMap::Engine` JSON endpoints:
 * - `GET /graph/neighbourhood` (`WoodsMap::NeighbourhoodsController#show`)
 * - `GET /search/palette` (`WoodsMap::SearchController#palette`)
 *
 * Tracks `nodeId -> { identifier, type }` from every response so Canopy can address
 * `WoodsMap`'s typed `(centre, type)` contract seamlessly, and detects silent generation
 * switches or `409`/`410` pruned-generation responses.
 */
export function createWoodsMapDataProvider(opts: WoodsMapDataProviderOptions): DataProvider & {
  registerIdentity(identifier: string, type: string): string;
  getIdentity(nodeId: string): { identifier: string; type: string } | undefined;
} {
  const root = opts.baseUrl.replace(/\/+$/, '');
  const fetchFn = opts.fetchImpl ?? globalThis.fetch;
  const nodeLimit = Math.min(300, Math.max(1, opts.nodeLimit ?? 120));
  const edgeLimit = Math.min(1000, Math.max(1, opts.edgeLimit ?? 300));
  const identityById = new Map<string, { identifier: string; type: string }>();

  const registerIdentity = (identifier: string, type: string): string => {
    const id = canopyNodeId(identifier, type, WOODS_MAP_ID_OPTIONS);
    identityById.set(id, { identifier, type });
    return id;
  };

  const fetchNeighbourhood = async (
    centre: string,
    type: string,
    params: { generation?: string; depth?: number; direction?: 'both' | 'in' | 'out'; signal?: AbortSignal }
  ): Promise<ArchSliceV1> => {
    const qs = new URLSearchParams({
      centre,
      type,
      depth: String(Math.min(2, Math.max(1, params.depth ?? 1))),
      direction: params.direction === 'in' ? 'dependents' : params.direction === 'out' ? 'dependencies' : 'both',
      node_limit: String(nodeLimit),
      edge_limit: String(edgeLimit)
    });
    if (params.generation) qs.set('generation', params.generation);

    const res = await fetchFn(`${root}/graph/neighbourhood?${qs.toString()}`, {
      headers: { Accept: 'application/json' },
      signal: params.signal
    });
    if (res.status === 409 || res.status === 410) {
      const err = new WoodsMapSnapshotExpiredError(params.generation ?? 'unknown');
      opts.onSnapshotExpired?.(err);
      throw err;
    }
    if (!res.ok) {
      throw new Error(`WoodsMap /graph/neighbourhood failed (${res.status})`);
    }
    const payload = (await res.json()) as WoodsMapNeighbourhoodPayload;
    const slice = fromWoodsMapNeighbourhood(payload, WOODS_MAP_ID_OPTIONS);

    // Cache every returned typed identity for subsequent boundary expansions or focus jumps
    for (const n of slice.nodes) {
      if (n.identifier) identityById.set(n.id, { identifier: n.identifier, type: n.type });
    }

    if (params.generation && slice.generation !== params.generation) {
      const err = new WoodsMapSnapshotExpiredError(params.generation, slice.generation);
      opts.onSnapshotExpired?.(err);
      throw err;
    }
    return slice;
  };

  return {
    registerIdentity,
    getIdentity: (nodeId: string) => identityById.get(nodeId),

    async loadOverview(req) {
      if (opts.fallbackIndex) {
        return opts.fallbackIndex.sliceOverview({
          groupingMode: req.groupingMode,
          maxGroups: req.maxGroups,
          maxEdges: req.maxEdges
        });
      }
      throw new Error('WoodsMap server does not yet expose a JSON overview endpoint — pass fallbackIndex or load a unit neighborhood.');
    },

    async loadContainer(req) {
      if (opts.fallbackIndex) {
        return opts.fallbackIndex.sliceContainer({
          groupingMode: req.groupingMode,
          containerName: req.containerName,
          maxNodes: req.maxNodes
        });
      }
      throw new Error('WoodsMap server does not yet expose a JSON container endpoint — pass fallbackIndex.');
    },

    async loadNeighborhood(req) {
      const ident = identityById.get(req.nodeId);
      if (!ident) {
        if (opts.fallbackIndex) {
          return opts.fallbackIndex.sliceNeighborhood({
            nodeId: req.nodeId,
            groupingMode: 'package' as GroupingMode,
            depth: req.depth,
            direction: req.direction
          });
        }
        throw new Error(`Unknown typed identity for nodeId "${req.nodeId}" — call registerIdentity() or search() first.`);
      }
      return fetchNeighbourhood(ident.identifier, ident.type, {
        generation: req.generation,
        depth: req.depth,
        direction: req.direction,
        signal: req.signal
      });
    },

    async expandBoundary(req) {
      const targetId = req.cursor.startsWith('woods-map:boundary:')
        ? decodeURIComponent(req.cursor.slice('woods-map:boundary:'.length))
        : req.nodeId;
      const ident = identityById.get(targetId);
      if (!ident) {
        throw new Error(`Cannot expand WoodsMap boundary "${targetId}": typed identity not cached.`);
      }
      return fetchNeighbourhood(ident.identifier, ident.type, {
        generation: req.generation,
        depth: 1,
        direction: 'both',
        signal: req.signal
      });
    },

    async search(req) {
      const qs = new URLSearchParams({ q: req.query });
      const res = await fetchFn(`${root}/search/palette?${qs.toString()}`, {
        headers: { Accept: 'application/json' },
        signal: req.signal
      });
      if (!res.ok) throw new Error(`WoodsMap /search/palette failed (${res.status})`);
      const payload = (await res.json()) as WoodsMapPalettePayload;

      const out: Array<{ id: string; identifier: string; type: string; group?: string | null }> = [];
      const limit = req.limit ?? 15;
      for (const group of payload.groups ?? []) {
        for (const item of group.items ?? []) {
          if (item.type === 'file') continue;
          const identifier = item.identifier || item.label;
          const id = registerIdentity(identifier, item.type);
          out.push({ id, identifier, type: item.type, group: group.name });
          if (out.length >= limit) return out;
        }
      }
      return out;
    },

    async findPath(req): Promise<PathResult> {
      if (opts.fallbackIndex) {
        return opts.fallbackIndex.findPath({
          fromId: req.fromId,
          toId: req.toId,
          excludeHubs: req.excludeHubs
        });
      }
      throw new Error('WoodsMap server does not expose a JSON shortest-path endpoint — pass fallbackIndex.');
    }
  };
}

// ---------- WoodsMap Overlay Adapters (GraphFlow / GraphTimeline / BlastRadius) ----------

export interface WoodsMapFlowOverlayPayload {
  entry_point: string;
  route?: string | null;
  total?: number;
  truncated?: boolean;
  snapshot_binding?: WoodsMapSnapshotBindingPayload | null;
  snapshotBinding?: SnapshotBindingCertificate | null;
  provenance?: WoodsMapSnapshotBindingPayload | null;
  steps?: Array<{
    position: number;
    id?: string;
    identifier: string;
    type?: string;
    from?: [string, string] | null;
    to?: [string, string] | null;
    operations?: string[];
  }>;
  unmatched?: Array<{
    position: number;
    identifier?: string;
    type?: string;
    reason: string;
  }>;
}

export function fromWoodsMapFlowOverlay(
  raw: WoodsMapFlowOverlayPayload,
  snapshotBinding?: SnapshotBindingCertificate
): ArchFlowOverlay {
  const steps = (raw.steps ?? []).map((s, idx) => ({
    position: typeof s.position === 'number' ? s.position : idx + 1,
    ...(s.id !== undefined ? { id: s.id } : {}),
    identifier: s.identifier,
    type: s.type,
    from: s.from ?? null,
    to: s.to ?? null,
    operations: s.operations
  }));
  const unmatched = Array.isArray(raw.unmatched)
    ? raw.unmatched
        .filter((u) => u && typeof u.reason === 'string' && u.reason.trim().length > 0)
        .map((u, idx) => ({
          position: typeof u.position === 'number' ? u.position : idx + 1,
          ...(typeof u.identifier === 'string' && u.identifier ? { identifier: u.identifier } : {}),
          ...(typeof u.type === 'string' && u.type ? { type: u.type } : {}),
          reason: u.reason.trim()
        }))
    : undefined;
  const resolvedBinding = reconcileSnapshotBindings({
    explicit: [snapshotBinding, raw.snapshotBinding, raw.snapshot_binding],
    wrappers: [raw.provenance]
  });
  return {
    entryPoint: raw.entry_point,
    route: raw.route ?? undefined,
    total: raw.total ?? steps.length,
    steps,
    ...(unmatched && unmatched.length > 0 ? { unmatched } : {}),
    ...(raw.truncated ? { truncated: true } : {}),
    ...(resolvedBinding ? { snapshotBinding: resolvedBinding } : {})
  };
}

export interface WoodsMapBlastOverlayPayload {
  label?: string;
  focus?: Array<string | [string, string]>;
  affected?: Array<{
    id?: string;
    identifier: string;
    type?: string;
    distance?: number;
    via?: string;
    from?: string;
    path?: string[];
  }>;
  risk?: Array<string | [string, string]>;
  changed?: Array<string | [string, string]>;
  snapshot_binding?: WoodsMapSnapshotBindingPayload | null;
  snapshotBinding?: SnapshotBindingCertificate | null;
  provenance?: WoodsMapSnapshotBindingPayload | null;
}

export function fromWoodsMapBlastOverlay(
  raw: WoodsMapBlastOverlayPayload | Array<string | [string, string]>,
  focus: TypedUnitRef[] = [],
  snapshotBinding?: SnapshotBindingCertificate
): ArchBlastOverlay {
  if (Array.isArray(raw)) {
    const affected: ArchBlastAffected[] = raw.map((entry) =>
      typeof entry === 'string'
        ? { identifier: entry, distance: 1 }
        : Array.isArray(entry) && entry.length === 2 && typeof entry[0] === 'string' && typeof entry[1] === 'string'
          ? { identifier: entry[0], type: entry[1], distance: 1 }
          : { distance: 1 }
    );
    const resolvedBinding = reconcileSnapshotBindings({ explicit: [snapshotBinding] });
    return {
      focus,
      affected,
      ...(resolvedBinding ? { snapshotBinding: resolvedBinding } : {})
    };
  }
  const affected: ArchBlastAffected[] = (raw.affected ?? []).map((a) => ({
    ...(a.id !== undefined ? { id: a.id } : {}),
    identifier: a.identifier,
    type: a.type,
    distance: a.distance === 2 ? 2 : a.distance === 3 ? 3 : 1,
    via: a.via,
    from: a.from,
    path: a.path
  }));
  const resolvedBinding = reconcileSnapshotBindings({
    explicit: [snapshotBinding, raw.snapshotBinding, raw.snapshot_binding],
    wrappers: [raw.provenance]
  });
  return {
    label: raw.label,
    focus: (raw.focus ?? focus) as TypedUnitRef[],
    affected,
    riskIds: raw.risk as TypedUnitRef[] | undefined,
    changedIds: raw.changed as TypedUnitRef[] | undefined,
    ...(resolvedBinding ? { snapshotBinding: resolvedBinding } : {})
  };
}

export interface WoodsMapTimelineCommitPayload {
  sha: string;
  date: string;
  author?: string;
  message: string;
  units?: Array<string | [string, string]>;
}

export interface WoodsMapTimelineOverlayPayload {
  label?: string;
  commits: WoodsMapTimelineCommitPayload[];
  snapshot_binding?: WoodsMapSnapshotBindingPayload | null;
  snapshotBinding?: SnapshotBindingCertificate | null;
  provenance?: WoodsMapSnapshotBindingPayload | null;
}

export function fromWoodsMapTimelineOverlay(raw: WoodsMapTimelineCommitPayload[]): ArchTimelineCommit[];
export function fromWoodsMapTimelineOverlay(
  raw: WoodsMapTimelineOverlayPayload,
  snapshotBinding?: SnapshotBindingCertificate
): ArchTimelineOverlay;
export function fromWoodsMapTimelineOverlay(
  raw: WoodsMapTimelineCommitPayload[] | WoodsMapTimelineOverlayPayload,
  snapshotBinding?: SnapshotBindingCertificate
): ArchTimelineCommit[] | ArchTimelineOverlay {
  if (Array.isArray(raw)) {
    return raw.map((c) => ({
      sha: c.sha,
      date: c.date,
      author: c.author,
      message: c.message,
      units: (c.units ?? []) as TypedUnitRef[]
    }));
  }
  const commits: ArchTimelineCommit[] = (raw.commits ?? []).map((c) => ({
    sha: c.sha,
    date: c.date,
    author: c.author,
    message: c.message,
    units: (c.units ?? []) as TypedUnitRef[]
  }));
  const resolvedBinding = reconcileSnapshotBindings({
    explicit: [snapshotBinding, raw.snapshotBinding, raw.snapshot_binding],
    wrappers: [raw.provenance]
  });
  return {
    ...(raw.label ? { label: raw.label } : {}),
    commits,
    ...(resolvedBinding ? { snapshotBinding: resolvedBinding } : {})
  };
}
