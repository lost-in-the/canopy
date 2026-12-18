// Canopy v1.1 Canonical Data Contracts (four strictly separated schemas)

export type EvidenceKind = 'static' | 'inferred' | 'runtime' | 'declared';
export type GroupingMode = 'domainCluster' | 'package' | 'namespace';
export type NodeStatus = 'existing' | 'proposed' | 'modified' | 'removed';
export type SliceViewKind = 'overview' | 'full' | 'container' | 'neighborhood' | 'path' | 'flow' | 'sequence' | 'state';
export type DefaultArchitectureView = 'auto' | 'flat' | 'grouped';

/** Status of an independent verification check attached to a claim (separate from structural "realized"). */
export type ClaimCheckState = 'verified' | 'failed' | 'bounded_none' | 'stale' | 'not_checked';

export type WorkingTreeState = 'clean' | 'dirty';

/**
 * Snapshot binding certificate tying a graph, slice, or external overlay to an exact
 * source repository, revision/working-tree state, extraction/build run, and scoped
 * generation/artifact identity.
 *
 * Caller-supplied assertion booleans (such as `verified: true`) are never accepted as
 * certification; binding is always recomputed deterministically from concrete fields.
 */
export interface SnapshotBindingCertificate {
  /** Non-empty canonical repository identity (e.g. "lost-in-the/thicket"). */
  repository: string;
  /** Non-empty source revision identity (e.g. git commit SHA). */
  revision: string;
  /** Explicit working tree state; dirty state must be distinguished from clean state. */
  workingTreeState: WorkingTreeState;
  /** Required non-empty digest distinguishing dirty working tree content when `workingTreeState === 'dirty'`. */
  dirtyFingerprint?: string;
  /** Non-empty extraction/build identity (e.g. extractor version + build/run ID). */
  extractionId: string;
  /** Non-empty scoped generation identity matching the snapshot generation. */
  generation: string;
  /** Non-empty scoped artifact identity (e.g. artifact path + digest). */
  artifactId: string;
}

export type SnapshotUnboundReason =
  | 'missing_target_certificate'
  | 'missing_overlay_certificate'
  | 'incomplete_target_certificate'
  | 'incomplete_overlay_certificate'
  | 'slice_generation_mismatch'
  | 'repository_mismatch'
  | 'revision_mismatch'
  | 'source_state_mismatch'
  | 'extraction_mismatch'
  | 'generation_mismatch'
  | 'artifact_mismatch'
  | 'no_matching_units';

export interface SnapshotBindingResult {
  status: 'bound' | 'unbound';
  bound: boolean;
  /** True when snapshot certificates matched statically, even if zero overlay unit refs attached to the slice. */
  snapshotConsistent?: boolean;
  /** Explicit machine-readable unbound reason when `status === 'unbound'`. */
  reason?: SnapshotUnboundReason;
  /** Human-readable status detail; never implies runtime verification or cryptographic attestation. */
  detail: string;
  /** Provenance field that failed validation or matching when unbound. */
  mismatchField?: string;
  /** Always false: snapshot binding checks static snapshot identity only, never runtime behavior. */
  runtimeChecked: false;
  targetCertificate?: SnapshotBindingCertificate;
  overlayCertificate?: SnapshotBindingCertificate;
}

export interface OverlayUnitUnmatched {
  role: 'focus' | 'affected' | 'risk' | 'changed' | 'commit_unit';
  identifier?: string;
  type?: string;
  id?: string;
  commitSha?: string;
  reason: string;
}

export interface StructuralDigestVerification {
  verified: boolean;
  actualDigest: string;
  expectedDigest: string;
  scope: 'fixture_structural_only';
  runtimeChecked: false;
}

export interface ClaimCheckRecord {
  status: ClaimCheckState;
  detail?: string;
  source?: string;
  maxHops?: number;
}

/**
 * Claim-level receipt attached to a proposal operation or flow span.
 * Keeps structural realization ("ID/edge exists in after graph") distinct from
 * fresh extraction, bounded focus reach, runtime observation, and agent interpretation.
 */
export interface ClaimReceipt {
  /** Producer/snapshot identity (e.g. "woods@5743f5d", "git:abc123") */
  snapshot?: string;
  /** Fresh-extraction / clean-build comparison status */
  extraction?: ClaimCheckRecord;
  /** Bounded focus / reverse-reach query status */
  focusBound?: ClaimCheckRecord;
  /** Independent runtime / test observation status (renders as "Not checked" when absent) */
  runtime?: ClaimCheckRecord;
  /** Optional assertion-delta tag for agent-authored PR reviews */
  assertionDelta?: 'kept' | 'weakened' | 'not_demonstrated';
  /** Explicit provenance tag when agent-authored (e.g. "agent-interpretation") */
  provenance?: string;
}

export interface ArchAnnotation {
  id: string;
  title?: string;
  body: string;
  targetId?: string;
  kind?: 'note' | 'decision' | 'warning';
}

export interface NodeMemberships {
  domainCluster?: string | null;
  package?: string | null;
  namespace?: string | null;
  environment?: string | null;
}

export interface ArchNode {
  id: string;
  identifier: string;
  type: string;
  label?: string;
  layer?: string;
  filePath?: string | null;
  memberships?: NodeMemberships;
  status?: NodeStatus;
  badges?: string[];
  metrics?: {
    pagerank?: number;
    changeFrequency?: number;
    hub?: boolean;
    cycle?: boolean;
  };
  details?: {
    fields?: string[];
    callbacks?: number;
    summary?: string;
    [key: string]: unknown;
  };
}

export interface ArchEdge {
  id: string;
  source: string;
  target: string;
  via: string;
  kind?: string;
  async?: boolean;
  evidence?: EvidenceKind;
  status?: NodeStatus;
  label?: string;
}

export interface FlowScenario {
  id: string;
  label: string;
  conditions: Record<string, boolean | string>;
}

export interface FlowSpan {
  id: string;
  parentId: string | null;
  order: number;
  from: string;
  to: string;
  kind: 'call' | 'enqueue' | 'consume' | 'external';
  label?: string;
  boundary?: 'transaction' | 'process' | 'network';
  triggerPhase?: string;
  fragment?: 'seq' | 'par' | 'alt' | 'opt' | 'loop';
  condition?: string;
  branch?: string;
  links?: string[];
  repeat?: { kind: 'retry' | 'each'; max?: number };
  scenarioIds?: string[];
  startMs?: number;
  durationMs?: number;
  attributes?: Record<string, string | number | boolean>;
  receipt?: ClaimReceipt;
  evidence: EvidenceKind;
}

export interface ArchFlow {
  id: string;
  title: string;
  kind: 'scenario' | 'trace';
  trigger?: string;
  scenarios?: FlowScenario[];
  spans: FlowSpan[];
}

export type StateFrom = string | string[] | { any: true };

export interface StateTransition {
  from: StateFrom;
  to: string;
  event: string;
  guards?: string[];
  sideEffects?: string[];
}

export interface ArchStateMachine {
  id: string;
  ownerId: string;
  field: string;
  initial?: string;
  values: string[];
  transitionsKnown?: boolean;
  transitions: StateTransition[];
}

export interface ArchGraphV1 {
  schemaVersion: 'arch.graph.v1';
  generation: string;
  preset: string;
  meta?: {
    title?: string;
    description?: string;
    source?: string;
    generatedAt?: string;
    totalUnits?: number;
    tags?: string[];
    defaultView?: DefaultArchitectureView;
    groups?: Record<string, string>;
    /** Optional snapshot binding certificate for fail-closed external overlay binding. */
    snapshotBinding?: SnapshotBindingCertificate;
  };
  nodes: ArchNode[];
  edges: ArchEdge[];
  flows?: ArchFlow[];
  states?: ArchStateMachine[];
  annotations?: ArchAnnotation[];
}

// ---------- arch.slice.v1 ----------

export interface SliceNodeFacets {
  table?: string;
  routes?: string[];
  views?: string[];
  concerns?: string[];
  parent?: string;
  externalCount?: number;
  foldedCount: number;
}

export interface HubPlateItem {
  id: string;
  identifier: string;
  label: string;
  degIn: number;
  degOut: number;
}

export interface HubPlateTier {
  id: string;
  label: string;
  items: HubPlateItem[];
}

export interface HubPlateData {
  hubId: string;
  hubLabel: string;
  hubType: string;
  totalSubclasses: number;
  tiers: HubPlateTier[];
}

export interface SliceNode {
  id: string;
  label: string;
  identifier?: string;
  type: string;
  /** Semantic architectural kind (kept independent of `status` so Lanes/Canvas stay consistent). */
  kind: string;
  synthetic: boolean;
  parentId?: string | null;
  lane?: string;
  unitCount?: number;
  degIn?: number;
  degOut?: number;
  facets?: SliceNodeFacets;
  status?: NodeStatus;
  badges?: string[];
  hot?: boolean;
  boundary?: {
    omittedNodes: number;
    omittedEdges: number;
    cursor?: string;
  };
  details?: ArchNode['details'];
}

export interface SliceEdge {
  id: string;
  source: string;
  target: string;
  label?: string;
  via?: string;
  weight: number;
  async: boolean;
  synthetic: boolean;
  seq?: number;
  status?: NodeStatus;
  evidence?: EvidenceKind;
}

export interface UnloadedStub {
  id: string;
  identifier?: string;
  type?: string;
  label: string;
  reason: 'outside_slice' | 'budget_omitted' | 'unresolved';
}

export interface ArchSliceV1 {
  schemaVersion: 'arch.slice.v1';
  generation: string;
  /** Optional snapshot binding certificate preserved from the backing graph/snapshot. */
  snapshotBinding?: SnapshotBindingCertificate;
  viewKind: SliceViewKind;
  groupingMode: GroupingMode;
  focusNodeId?: string | null;
  scopeContainerId?: string | null;
  nextCursor?: string | null;
  nodes: SliceNode[];
  edges: SliceEdge[];
  unloadedStubs: UnloadedStub[];
  plumbingFoldedCount?: number;
  hiddenExternalsCount?: number;
  hubPlate?: HubPlateData;
  truncation: {
    truncated: boolean;
    totalUnits: number;
    totalEdges: number;
    visibleNodes: number;
    visibleEdges: number;
    omittedNodes: number;
    omittedEdges: number;
    reason?: string;
    searchBudgetExhausted?: boolean;
  };
}

// ---------- arch.diff.v1 ----------

export interface DiffAuthor {
  type: 'human' | 'agent';
  name?: string;
}

export type AllowedNodePatch = Partial<Pick<ArchNode, 'label' | 'layer' | 'badges'>>;

export type DiffOperation =
  | {
      opId: string;
      op: 'add_node';
      node: Omit<ArchNode, 'status'>;
      rationale?: string;
      receipt?: ClaimReceipt;
    }
  | {
      opId: string;
      op: 'update_node';
      nodeId: string;
      expect?: { identifier?: string; type?: string };
      patch: AllowedNodePatch;
      rationale?: string;
      receipt?: ClaimReceipt;
    }
  | {
      opId: string;
      op: 'remove_node';
      nodeId: string;
      cascade?: 'edges' | 'fail';
      rationale?: string;
      receipt?: ClaimReceipt;
    }
  | {
      opId: string;
      op: 'move_node';
      nodeId: string;
      groupingMode: GroupingMode;
      expect?: { parentGroup?: string | null };
      newParentGroup: string;
      rationale?: string;
      receipt?: ClaimReceipt;
    }
  | {
      opId: string;
      op: 'add_edge';
      edge: Omit<ArchEdge, 'status'>;
      rationale?: string;
      receipt?: ClaimReceipt;
    }
  | {
      opId: string;
      op: 'remove_edge';
      edgeId: string;
      expect?: { source?: string; target?: string };
      rationale?: string;
      receipt?: ClaimReceipt;
    }
  | {
      opId: string;
      op: 'rewire_edge';
      edgeId: string;
      expect?: { source?: string; target?: string };
      newSource?: string;
      newTarget?: string;
      newVia?: string;
      newAsync?: boolean;
      rationale?: string;
      receipt?: ClaimReceipt;
    }
  | {
      opId: string;
      op: 'split_node';
      sourceId: string;
      into: Array<Omit<ArchNode, 'status'>>;
      edgeAssignment?: Record<string, { newSource?: string; newTarget?: string }>;
      removeSource?: boolean;
      rationale?: string;
      receipt?: ClaimReceipt;
    }
  | {
      opId: string;
      op: 'merge_nodes';
      sourceIds: string[];
      into: Omit<ArchNode, 'status'>;
      rationale?: string;
      receipt?: ClaimReceipt;
    }
  | {
      opId: string;
      op: 'add_note';
      targetId: string;
      text: string;
      opRef?: string;
      rationale?: string;
      receipt?: ClaimReceipt;
    };

export interface ArchDiffV1 {
  schemaVersion: 'arch.diff.v1';
  baseGeneration: string;
  title: string;
  author: DiffAuthor;
  createdAt?: string;
  operations: DiffOperation[];
}

export interface DiffNote {
  opId: string;
  targetId: string;
  text: string;
  opRef?: string;
}

export interface OpApplyResult {
  opId: string;
  op: DiffOperation['op'];
  status: 'applied' | 'conflict' | 'missing';
  message?: string;
}

export interface ApplyDiffResult {
  graph: ArchGraphV1;
  notes: DiffNote[];
  results: OpApplyResult[];
  staleBase: boolean;
  hasConflicts: boolean;
}

export interface OpVerifyResult {
  opId: string;
  op: DiffOperation['op'];
  status: 'realized' | 'unrealized' | 'partial' | 'info';
  detail: string;
  /** Explicitly separates what verifyDiff checked (structural graph delta) from external receipts. */
  structuralBasis?: 'id_match' | 'edge_match' | 'property_match' | 'note_only';
  /** Claim-level receipt carried from the operation (runtime/extraction/focusBound default to "Not checked" when absent). */
  receipt?: ClaimReceipt;
}

export interface VerifyDiffResult {
  baseGeneration: string;
  newGeneration: string;
  title: string;
  allRealized: boolean;
  summary: { realized: number; unrealized: number; partial: number; info: number };
  results: OpVerifyResult[];
}

// ---------- arch.layout.v1 ----------

export interface ArchLayoutV1 {
  schemaVersion: 'arch.layout.v1';
  generation: string;
  view: string;
  sliceHash: string;
  groupingMode: GroupingMode;
  positions: Record<string, { x: number; y: number; pinned?: boolean }>;
}

// ---------- Extensibility & Provider Contracts ----------

export interface NodeKindStyle {
  id: string;
  label: string;
  glyph: 'person' | 'domain' | 'controller' | 'service' | 'model' | 'job' | 'external' | 'queue' | 'proposed' | 'tail';
  accentToken: string;
  dashed?: boolean;
}

export interface PresetDefinition {
  id: string;
  label: string;
  kinds: Record<string, NodeKindStyle>;
  defaultKind: string;
}

export interface DiffScorecard {
  syncDelta: number;
  asyncDelta: number;
  crossBoundaryDelta: number;
  nodesAdded: number;
  nodesRemoved: number;
  focusLabel?: string;
  reverseBlastBefore: number;
  reverseBlastAfter: number;
}

export interface OverviewMatrixContainer {
  name: string;
  unitCount: number;
  internalEdges: number;
  leakIn: number;
  leakOut: number;
  cohesionPct: number;
  tableCount: number;
  externalFkCount: number;
  hasChanges: boolean;
  hot: boolean;
}

export interface OverviewMatrixData {
  groupingMode: GroupingMode;
  totalUnits: number;
  totalContainers: number;
  totalInternalEdges: number;
  totalCrossEdges: number;
  hasDatabaseTables: boolean;
  containers: OverviewMatrixContainer[];
  topMatrixNames: string[];
  matrixCells: Array<{ row: number; col: number; weight: number; asyncCount: number }>;
}

export interface PathResult {
  status: 'found' | 'no_path' | 'budget_exhausted' | 'hub_excluded';
  nodeIds: string[];
  edgeIds: string[];
  visitedCount: number;
}

// ---------- Graph Overlays (woods-map Blast / Flow / Timeline parity) ----------

export type TypedUnitRef = string | readonly [identifier: string, type?: string];

export interface ArchBlastAffected {
  id?: string;
  identifier?: string;
  type?: string;
  distance: 1 | 2 | 3;
  via?: string;
  from?: string;
  path?: string[];
}

export interface ArchBlastOverlay {
  label?: string;
  focus: TypedUnitRef[];
  affected: ArchBlastAffected[];
  riskIds?: TypedUnitRef[];
  changedIds?: TypedUnitRef[];
  /** Snapshot binding certificate required for fail-closed attachment onto a slice. */
  snapshotBinding?: SnapshotBindingCertificate;
}

export interface ArchFlowOverlayStep {
  position: number;
  id?: string;
  identifier: string;
  type?: string;
  from?: readonly [string, string] | string | null;
  to?: readonly [string, string] | string | null;
  operations?: string[];
}

export interface ArchFlowOverlayUnmatched {
  position: number;
  identifier?: string;
  type?: string;
  reason: string;
}

export interface ArchFlowOverlay {
  entryPoint: string;
  route?: string;
  total: number;
  steps: ArchFlowOverlayStep[];
  /** Preserved reasons for steps that could not be matched or drawn (upstream producer or slice resolution). */
  unmatched?: ArchFlowOverlayUnmatched[];
  /** True when the producer capped flow expansion (e.g. STEP_LIMIT). */
  truncated?: boolean;
  /** Snapshot binding certificate required for fail-closed attachment onto a slice. */
  snapshotBinding?: SnapshotBindingCertificate;
}

export interface ArchTimelineCommit {
  sha: string;
  date: string;
  author?: string;
  message: string;
  units: TypedUnitRef[];
}

export interface ArchTimelineOverlay {
  label?: string;
  commits: ArchTimelineCommit[];
  /** Snapshot binding certificate required for fail-closed attachment onto a slice. */
  snapshotBinding?: SnapshotBindingCertificate;
}

export interface DataProvider {
  loadOverview(opts: {
    generation?: string;
    groupingMode: GroupingMode;
    maxGroups?: number;
    maxEdges?: number;
    signal?: AbortSignal;
  }): Promise<ArchSliceV1>;
  loadContainer(opts: {
    generation: string;
    groupingMode: GroupingMode;
    containerName: string;
    maxNodes?: number;
    signal?: AbortSignal;
  }): Promise<ArchSliceV1>;
  loadNeighborhood(opts: {
    generation: string;
    nodeId: string;
    depth?: number;
    direction?: 'both' | 'in' | 'out';
    signal?: AbortSignal;
  }): Promise<ArchSliceV1>;
  expandBoundary(opts: {
    generation: string;
    nodeId: string;
    cursor: string;
    pageSize?: number;
    signal?: AbortSignal;
  }): Promise<ArchSliceV1>;
  search(opts: {
    generation: string;
    query: string;
    limit?: number;
    signal?: AbortSignal;
  }): Promise<Array<{ id: string; identifier: string; type: string; group?: string | null }>>;
  findPath(opts: {
    generation: string;
    fromId: string;
    toId: string;
    excludeHubs?: boolean;
    signal?: AbortSignal;
  }): Promise<PathResult>;
}
