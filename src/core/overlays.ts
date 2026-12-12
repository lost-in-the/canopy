import { compareCodePoints } from './ids.ts';
import { sha256Hex } from './sha256.ts';
import type {
  ArchBlastOverlay,
  ArchFlowOverlay,
  ArchFlowOverlayStep,
  ArchFlowOverlayUnmatched,
  ArchGraphV1,
  ArchSliceV1,
  ArchTimelineCommit,
  ArchTimelineOverlay,
  OverlayUnitUnmatched,
  SliceNode,
  SnapshotBindingCertificate,
  SnapshotBindingResult,
  SnapshotUnboundReason,
  StructuralDigestVerification,
  TypedUnitRef
} from './types.ts';

export interface ResolvedBlastOverlay {
  label: string;
  binding: SnapshotBindingResult;
  focusIds: Set<string>;
  distanceByNodeId: Map<string, 1 | 2 | 3>;
  riskIds: Set<string>;
  changedIds: Set<string>;
  activeNodeIds: Set<string>;
  activeEdgeIds: Set<string>;
  directCount: number;
  transitiveCount: number;
  totalAffected: number;
  unmatchedReasons: OverlayUnitUnmatched[];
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
  binding: SnapshotBindingResult;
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
  binding: SnapshotBindingResult;
  touchedNodeIds: Set<string>;
  drawnCount: number;
  spanLabel: string;
  unmatchedReasons: OverlayUnitUnmatched[];
}

interface NormalizedCertificate {
  repository: string;
  revision: string;
  workingTreeState: 'clean' | 'dirty';
  dirtyFingerprint?: string;
  extractionId: string;
  generation: string;
  artifactId: string;
}

function requireNonBlankString(value: unknown): string | null {
  return typeof value === 'string' && value.trim().length > 0 ? value : null;
}

function validateAndNormalizeCertificate(
  raw: SnapshotBindingCertificate | null | undefined
): { ok: true; cert: NormalizedCertificate } | { ok: false; field: string; message: string } {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    return {
      ok: false,
      field: 'snapshotBinding',
      message: !raw ? 'snapshot binding certificate is missing' : 'snapshot binding certificate must be an object'
    };
  }
  const repository = requireNonBlankString(raw.repository);
  if (!repository) return { ok: false, field: 'repository', message: 'repository identity is required' };

  const revision = requireNonBlankString(raw.revision);
  if (!revision) return { ok: false, field: 'revision', message: 'source revision identity is required' };

  if (raw.workingTreeState !== 'clean' && raw.workingTreeState !== 'dirty') {
    return { ok: false, field: 'workingTreeState', message: 'workingTreeState must be "clean" or "dirty"' };
  }

  let dirtyFingerprint: string | undefined;
  if (raw.workingTreeState === 'dirty') {
    const fp = requireNonBlankString(raw.dirtyFingerprint);
    if (!fp) {
      return { ok: false, field: 'dirtyFingerprint', message: 'dirty working tree requires a non-empty dirtyFingerprint' };
    }
    dirtyFingerprint = fp;
  } else if (raw.dirtyFingerprint !== undefined) {
    return { ok: false, field: 'dirtyFingerprint', message: 'clean working tree must not carry a dirtyFingerprint' };
  }

  const extractionId = requireNonBlankString(raw.extractionId);
  if (!extractionId) return { ok: false, field: 'extractionId', message: 'extraction/build identity is required' };

  const generation = requireNonBlankString(raw.generation);
  if (!generation) return { ok: false, field: 'generation', message: 'scoped generation identity is required' };

  const artifactId = requireNonBlankString(raw.artifactId);
  if (!artifactId) return { ok: false, field: 'artifactId', message: 'scoped artifact identity is required' };

  return {
    ok: true,
    cert: {
      repository,
      revision,
      workingTreeState: raw.workingTreeState,
      ...(dirtyFingerprint !== undefined ? { dirtyFingerprint } : {}),
      extractionId,
      generation,
      artifactId
    }
  };
}

function unboundResult(
  reason: SnapshotUnboundReason,
  detail: string,
  mismatchField?: string,
  targetCertificate?: SnapshotBindingCertificate,
  overlayCertificate?: SnapshotBindingCertificate,
  snapshotConsistent = false
): SnapshotBindingResult {
  return {
    status: 'unbound',
    bound: false,
    snapshotConsistent,
    reason,
    detail,
    ...(mismatchField ? { mismatchField } : {}),
    runtimeChecked: false,
    ...(targetCertificate ? { targetCertificate } : {}),
    ...(overlayCertificate ? { overlayCertificate } : {})
  };
}

function isMatchingSliceGeneration(sliceGeneration: string, certGeneration: string): boolean {
  return sliceGeneration === certGeneration;
}

/**
 * Deterministically verifies whether an external overlay's `SnapshotBindingCertificate`
 * binds to a target `ArchSliceV1` or `ArchGraphV1`. Fails closed on any missing, incomplete,
 * or mismatched provenance dimension, requires exact extracted generation match, and never
 * trusts caller-supplied `verified: true` flags.
 */
export function verifySnapshotBinding(
  targetInput: ArchSliceV1 | ArchGraphV1,
  overlayCert: SnapshotBindingCertificate | null | undefined
): SnapshotBindingResult {
  const targetCertRaw =
    targetInput.schemaVersion === 'arch.slice.v1'
      ? targetInput.snapshotBinding
      : targetInput.meta?.snapshotBinding;

  if (!targetCertRaw) {
    return unboundResult(
      'missing_target_certificate',
      'Unbound: active graph/slice has no snapshot binding certificate (legacy exploration remains available)',
      'snapshotBinding',
      undefined,
      overlayCert ?? undefined
    );
  }
  if (!overlayCert) {
    return unboundResult(
      'missing_overlay_certificate',
      'Unbound: external overlay has no snapshot binding certificate',
      'snapshotBinding',
      targetCertRaw
    );
  }

  const targetCheck = validateAndNormalizeCertificate(targetCertRaw);
  if (!targetCheck.ok) {
    return unboundResult(
      'incomplete_target_certificate',
      `Unbound: snapshot certificate is incomplete (${targetCheck.message})`,
      targetCheck.field,
      targetCertRaw,
      overlayCert
    );
  }

  const overlayCheck = validateAndNormalizeCertificate(overlayCert);
  if (!overlayCheck.ok) {
    return unboundResult(
      'incomplete_overlay_certificate',
      `Unbound: overlay certificate is incomplete (${overlayCheck.message})`,
      overlayCheck.field,
      targetCheck.cert,
      overlayCert
    );
  }

  const target = targetCheck.cert;
  const overlay = overlayCheck.cert;

  if (!isMatchingSliceGeneration(targetInput.generation, target.generation)) {
    return unboundResult(
      'slice_generation_mismatch',
      `Unbound: target generation "${targetInput.generation}" does not exactly match snapshot certificate generation "${target.generation}"`,
      'generation',
      target,
      overlay
    );
  }

  if (target.repository !== overlay.repository) {
    return unboundResult(
      'repository_mismatch',
      `Unbound: overlay repository "${overlay.repository}" does not match snapshot repository "${target.repository}"`,
      'repository',
      target,
      overlay
    );
  }

  if (target.revision !== overlay.revision) {
    return unboundResult(
      'revision_mismatch',
      `Unbound: overlay revision "${overlay.revision}" does not match snapshot revision "${target.revision}"`,
      'revision',
      target,
      overlay
    );
  }

  if (target.workingTreeState !== overlay.workingTreeState) {
    return unboundResult(
      'source_state_mismatch',
      `Unbound: overlay source state "${overlay.workingTreeState}" does not match snapshot state "${target.workingTreeState}"`,
      'workingTreeState',
      target,
      overlay
    );
  }

  if (target.workingTreeState === 'dirty' && target.dirtyFingerprint !== overlay.dirtyFingerprint) {
    return unboundResult(
      'source_state_mismatch',
      'Unbound: dirty working tree fingerprint does not match snapshot dirty state',
      'dirtyFingerprint',
      target,
      overlay
    );
  }

  if (target.extractionId !== overlay.extractionId) {
    return unboundResult(
      'extraction_mismatch',
      `Unbound: overlay extraction "${overlay.extractionId}" does not match snapshot extraction "${target.extractionId}"`,
      'extractionId',
      target,
      overlay
    );
  }

  if (target.generation !== overlay.generation) {
    return unboundResult(
      'generation_mismatch',
      `Unbound: overlay generation "${overlay.generation}" does not match snapshot generation "${target.generation}"`,
      'generation',
      target,
      overlay
    );
  }

  if (target.artifactId !== overlay.artifactId) {
    return unboundResult(
      'artifact_mismatch',
      `Unbound: overlay artifact "${overlay.artifactId}" does not match snapshot artifact "${target.artifactId}"`,
      'artifactId',
      target,
      overlay
    );
  }

  const shortRev = target.revision.slice(0, 12);
  return {
    status: 'bound',
    bound: true,
    snapshotConsistent: true,
    detail: `Bound to ${target.repository}@${shortRev} (${target.workingTreeState} · ${target.generation}) — static snapshot consistency only (unauthenticated; runtime not checked)`,
    runtimeChecked: false,
    targetCertificate: target,
    overlayCertificate: overlay
  };
}

function firstCertificateDiffField(a: NormalizedCertificate, b: NormalizedCertificate): string | null {
  if (a.repository !== b.repository) return 'repository';
  if (a.revision !== b.revision) return 'revision';
  if (a.workingTreeState !== b.workingTreeState) return 'workingTreeState';
  if (a.dirtyFingerprint !== b.dirtyFingerprint) return 'dirtyFingerprint';
  if (a.extractionId !== b.extractionId) return 'extractionId';
  if (a.generation !== b.generation) return 'generation';
  if (a.artifactId !== b.artifactId) return 'artifactId';
  return null;
}

function verifyReconciledOverlayCertificates(
  targetInput: ArchSliceV1 | ArchGraphV1,
  certs: Array<SnapshotBindingCertificate | null | undefined>
): SnapshotBindingResult {
  const present = certs.filter((c) => c !== undefined);
  if (present.length === 0) {
    return verifySnapshotBinding(targetInput, undefined);
  }
  if (present.length === 1) {
    return verifySnapshotBinding(targetInput, present[0]);
  }
  const targetCertRaw =
    targetInput.schemaVersion === 'arch.slice.v1'
      ? targetInput.snapshotBinding
      : targetInput.meta?.snapshotBinding;
  if (!targetCertRaw) {
    return verifySnapshotBinding(targetInput, undefined);
  }
  let canonical: NormalizedCertificate | null = null;
  for (const rawCert of present) {
    const check = validateAndNormalizeCertificate(rawCert);
    if (!check.ok) {
      return unboundResult(
        'incomplete_overlay_certificate',
        `Unbound: overlay certificate is incomplete (${check.message})`,
        check.field,
        targetCertRaw
      );
    }
    if (canonical === null) {
      canonical = check.cert;
    } else {
      const diffField = firstCertificateDiffField(canonical, check.cert);
      if (diffField) {
        return unboundResult(
          'incomplete_overlay_certificate',
          `Unbound: contradictory snapshot binding certificates supplied (${diffField} mismatch)`,
          diffField,
          targetCertRaw
        );
      }
    }
  }
  return verifySnapshotBinding(targetInput, canonical);
}

/**
 * Computes a reproducible, locale-independent structural SHA-256 digest over a graph's
 * canonical `(type, identifier, id)` nodes and `(source, via, target, id)` edges.
 * Fixture-only structural identity — never certifies general source or runtime equivalence.
 */
export function computeGraphStructuralDigest(graph: ArchGraphV1): string {
  const nodes = graph.nodes
    .filter((n) => n.status !== 'removed')
    .map((n) => [n.type, n.identifier, n.id] as const)
    .sort(
      (a, b) =>
        compareCodePoints(a[0], b[0]) ||
        compareCodePoints(a[1], b[1]) ||
        compareCodePoints(a[2], b[2])
    );
  const edges = graph.edges
    .filter((e) => e.status !== 'removed')
    .map((e) => [e.source, e.via, e.target, e.id] as const)
    .sort(
      (a, b) =>
        compareCodePoints(a[0], b[0]) ||
        compareCodePoints(a[1], b[1]) ||
        compareCodePoints(a[2], b[2]) ||
        compareCodePoints(a[3], b[3])
    );
  return `sha256:${sha256Hex(JSON.stringify({ schemaVersion: graph.schemaVersion, nodes, edges }))}`;
}

/**
 * Reproducibly verifies a fixture graph against an expected structural digest by recomputing
 * the digest from the graph itself (never accepting caller-supplied `verified: true`).
 */
export function verifyStructuralDigest(graph: ArchGraphV1, expectedDigest: string): StructuralDigestVerification {
  const actualDigest = computeGraphStructuralDigest(graph);
  const expected = expectedDigest.trim();
  return {
    verified: expected.length > 0 && actualDigest === expected,
    actualDigest,
    expectedDigest: expected,
    scope: 'fixture_structural_only',
    runtimeChecked: false
  };
}

interface SliceLookup {
  byId: Map<string, SliceNode | null>;
  /** Collision-free `JSON.stringify([type, identifier])` -> nodeId, or `null` when ambiguous. */
  byTyped: Map<string, string | null>;
  /** Retained node IDs that appear more than once in the slice (ambiguous identity). */
  duplicateIds: Set<string>;
}

function typedUnitKey(type: string, identifier: string): string {
  return JSON.stringify([type, identifier]);
}

function extractRefMeta(ref: TypedUnitRef | null | undefined): { identifier?: string; type?: string } {
  if (!ref) return {};
  if (typeof ref === 'string') return { identifier: ref };
  if (!Array.isArray(ref)) return {};
  const identifier = typeof ref[0] === 'string' && ref[0].length > 0 ? ref[0] : undefined;
  const type = typeof ref[1] === 'string' && ref[1].length > 0 ? ref[1] : undefined;
  return {
    ...(identifier !== undefined ? { identifier } : {}),
    ...(type !== undefined ? { type } : {})
  };
}

function buildSliceLookup(slice: ArchSliceV1): SliceLookup {
  const byId = new Map<string, SliceNode | null>();
  const byTyped = new Map<string, string | null>();
  const duplicateIds = new Set<string>();
  for (const n of slice.nodes) {
    if (n.synthetic || n.status === 'proposed') continue;
    if (byId.has(n.id)) {
      byId.set(n.id, null);
      duplicateIds.add(n.id);
    } else {
      byId.set(n.id, n);
    }
    if (n.identifier && n.type) {
      const key = typedUnitKey(n.type, n.identifier);
      const prev = byTyped.get(key);
      if (prev === undefined) {
        byTyped.set(key, n.id);
      } else if (prev !== n.id) {
        byTyped.set(key, null);
      }
    }
  }
  return { byId, byTyped, duplicateIds };
}

interface UnitResolution {
  nodeId: string | null;
  reason?: string;
}

/**
 * Strictly resolves a typed `(identifier, type)` reference against real extracted slice nodes.
 * Compares exact original strings (no whitespace trimming or normalization) and never falls back
 * to untyped identifier, display label, or raw node ID.
 */
function resolveTypedRef(lookup: SliceLookup, ref: TypedUnitRef | null | undefined): UnitResolution {
  if (!ref) return { nodeId: null, reason: 'missing unit reference' };
  if (typeof ref === 'string') {
    return { nodeId: null, reason: 'untyped unit reference' };
  }
  if (!Array.isArray(ref)) {
    return { nodeId: null, reason: 'invalid unit reference shape' };
  }
  if (ref.length === 1) {
    const ident = typeof ref[0] === 'string' ? ref[0] : '';
    if (ident.trim().length === 0) return { nodeId: null, reason: 'missing unit identifier' };
    return { nodeId: null, reason: 'missing unit type for exact typed binding' };
  }
  if (ref.length !== 2) {
    return { nodeId: null, reason: 'invalid unit reference tuple length' };
  }
  const ident = typeof ref[0] === 'string' ? ref[0] : '';
  const type = typeof ref[1] === 'string' ? ref[1] : '';
  if (ident.trim().length === 0) return { nodeId: null, reason: 'missing unit identifier' };
  if (type.trim().length === 0) return { nodeId: null, reason: 'missing unit type for exact typed binding' };

  const key = typedUnitKey(type, ident);
  if (!lookup.byTyped.has(key)) {
    return { nodeId: null, reason: 'unit not in current slice' };
  }
  const hit = lookup.byTyped.get(key);
  if (hit === null || hit === undefined) {
    return { nodeId: null, reason: 'ambiguous typed unit identity in slice' };
  }
  if (lookup.duplicateIds.has(hit)) {
    return { nodeId: null, reason: 'ambiguous duplicate node id in slice' };
  }
  return { nodeId: hit };
}

function resolveUnitWithOptionalId(
  lookup: SliceLookup,
  identifier: string | undefined,
  type: string | undefined,
  claimedId: unknown
): UnitResolution {
  const ident = typeof identifier === 'string' ? identifier : '';
  const unitType = typeof type === 'string' ? type : '';
  if (ident.trim().length === 0) {
    return { nodeId: null, reason: 'missing unit identifier' };
  }
  if (unitType.trim().length === 0) {
    return { nodeId: null, reason: 'missing unit type for exact typed binding' };
  }
  const res = resolveTypedRef(lookup, [ident, unitType]);
  if (claimedId !== undefined) {
    if (typeof claimedId !== 'string' || claimedId.trim().length === 0) {
      return { nodeId: null, reason: 'invalid unit id' };
    }
    if (res.nodeId && res.nodeId !== claimedId) {
      return { nodeId: null, reason: 'unit id conflicts with typed unit identity' };
    }
    if (!res.nodeId && lookup.byId.has(claimedId) && !lookup.duplicateIds.has(claimedId)) {
      return { nodeId: null, reason: 'unit id conflicts with typed unit identity' };
    }
  }
  return res;
}

function noMatchingUnitsBinding(
  snapshotBinding: SnapshotBindingResult,
  firstReason?: string
): SnapshotBindingResult {
  return unboundResult(
    'no_matching_units',
    firstReason
      ? `Snapshot matched, but 0 units attached to current slice (${firstReason})`
      : 'Snapshot matched, but overlay references 0 units in current slice',
    undefined,
    snapshotBinding.targetCertificate,
    snapshotBinding.overlayCertificate,
    true
  );
}

/**
 * Resolves a `woods-map` BlastRadius / Impact overlay against the currently rendered slice.
 * Fails closed with an explicit unbound reason when snapshot binding does not match or when
 * zero valid unit references attach to the current slice.
 */
export function resolveBlastOverlay(slice: ArchSliceV1, overlay: ArchBlastOverlay): ResolvedBlastOverlay {
  const snapshotBinding = verifySnapshotBinding(slice, overlay.snapshotBinding);
  const focusIds = new Set<string>();
  const distanceByNodeId = new Map<string, 1 | 2 | 3>();
  const riskIds = new Set<string>();
  const changedIds = new Set<string>();
  const activeNodeIds = new Set<string>();
  const activeEdgeIds = new Set<string>();
  const unmatchedReasons: OverlayUnitUnmatched[] = [];

  if (!snapshotBinding.bound) {
    return {
      label: overlay.label ?? 'Blast radius',
      binding: snapshotBinding,
      focusIds,
      distanceByNodeId,
      riskIds,
      changedIds,
      activeNodeIds,
      activeEdgeIds,
      directCount: 0,
      transitiveCount: 0,
      totalAffected: 0,
      unmatchedReasons
    };
  }

  const lookup = buildSliceLookup(slice);

  for (const ref of overlay.focus) {
    const res = resolveTypedRef(lookup, ref);
    if (res.nodeId) {
      focusIds.add(res.nodeId);
    } else {
      unmatchedReasons.push({
        role: 'focus',
        ...extractRefMeta(ref),
        reason: res.reason ?? 'unit not in current slice'
      });
    }
  }

  for (const aff of overlay.affected) {
    const res = resolveUnitWithOptionalId(lookup, aff.identifier, aff.type, aff.id);
    if (!res.nodeId) {
      unmatchedReasons.push({
        role: 'affected',
        ...(aff.identifier !== undefined ? { identifier: aff.identifier } : {}),
        ...(aff.type !== undefined ? { type: aff.type } : {}),
        ...(typeof aff.id === 'string' ? { id: aff.id } : {}),
        reason: res.reason ?? 'unit not in current slice'
      });
      continue;
    }
    if (focusIds.has(res.nodeId)) continue;
    const prev = distanceByNodeId.get(res.nodeId);
    if (prev === undefined || aff.distance < prev) {
      distanceByNodeId.set(res.nodeId, aff.distance);
    }
  }

  for (const ref of overlay.riskIds ?? []) {
    const res = resolveTypedRef(lookup, ref);
    if (res.nodeId) {
      riskIds.add(res.nodeId);
    } else {
      unmatchedReasons.push({
        role: 'risk',
        ...extractRefMeta(ref),
        reason: res.reason ?? 'unit not in current slice'
      });
    }
  }
  for (const ref of overlay.changedIds ?? []) {
    const res = resolveTypedRef(lookup, ref);
    if (res.nodeId) {
      changedIds.add(res.nodeId);
    } else {
      unmatchedReasons.push({
        role: 'changed',
        ...extractRefMeta(ref),
        reason: res.reason ?? 'unit not in current slice'
      });
    }
  }

  for (const id of focusIds) activeNodeIds.add(id);
  for (const id of distanceByNodeId.keys()) activeNodeIds.add(id);
  for (const id of riskIds) activeNodeIds.add(id);
  for (const id of changedIds) activeNodeIds.add(id);

  if (activeNodeIds.size === 0) {
    return {
      label: overlay.label ?? 'Blast radius',
      binding: noMatchingUnitsBinding(snapshotBinding, unmatchedReasons[0]?.reason),
      focusIds,
      distanceByNodeId,
      riskIds,
      changedIds,
      activeNodeIds,
      activeEdgeIds,
      directCount: 0,
      transitiveCount: 0,
      totalAffected: overlay.affected.length,
      unmatchedReasons
    };
  }

  for (const e of slice.edges) {
    if (e.status === 'proposed') continue;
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
    binding: snapshotBinding,
    focusIds,
    distanceByNodeId,
    riskIds,
    changedIds,
    activeNodeIds,
    activeEdgeIds,
    directCount,
    transitiveCount,
    totalAffected: overlay.affected.length,
    unmatchedReasons
  };
}

/**
 * Resolves a `woods-map` GraphFlow overlay against the currently rendered slice.
 * Fails closed when snapshot binding does not match or zero steps attach, preserves upstream
 * `unmatched` reasons, and resolves every step strictly via exact `(type, identifier)` identity.
 */
export function resolveFlowOverlay(slice: ArchSliceV1, overlay: ArchFlowOverlay): ResolvedFlowOverlay {
  const snapshotBinding = verifySnapshotBinding(slice, overlay.snapshotBinding);
  const drawnSteps: ResolvedFlowOverlayStep[] = [];
  const unmatchedSteps: ArchFlowOverlayStep[] = [];
  const unmatchedReasons: ArchFlowOverlayUnmatched[] = [];
  const seenReasonKey = new Set<string>();
  const addUnmatchedReason = (entry: ArchFlowOverlayUnmatched) => {
    const key = JSON.stringify([entry.position, entry.reason]);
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

  if (!snapshotBinding.bound) {
    return {
      entryPoint: overlay.entryPoint,
      route: overlay.route,
      binding: snapshotBinding,
      total: overlay.total || overlay.steps.length,
      truncated: Boolean(overlay.truncated),
      drawnSteps,
      unmatchedSteps: [...overlay.steps],
      unmatchedReasons,
      drawnNodeIds,
      drawnEdgeIds
    };
  }

  const lookup = buildSliceLookup(slice);

  const findEdge = (a: string | null, b: string | null): string | null => {
    if (!a || !b || a === b) return null;
    for (const e of slice.edges) {
      if (e.status === 'proposed' || e.status === 'removed') continue;
      if ((e.source === a && e.target === b) || (e.source === b && e.target === a)) {
        return e.id;
      }
    }
    return null;
  };

  let prevNodeId: string | null = null;
  for (const step of overlay.steps) {
    const resolved = resolveUnitWithOptionalId(lookup, step.identifier, step.type, step.id);
    if (!resolved.nodeId) {
      unmatchedSteps.push(step);
      addUnmatchedReason({
        position: step.position,
        identifier: step.identifier,
        ...(step.type ? { type: step.type } : {}),
        reason: resolved.reason ?? 'unit not in current slice'
      });
      prevNodeId = null;
      continue;
    }

    const nodeId = resolved.nodeId;
    let edgeId: string | null = null;
    if (step.from || step.to) {
      const fromId = resolveTypedRef(lookup, step.from ?? null).nodeId;
      const toId = resolveTypedRef(lookup, step.to ?? null).nodeId;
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

  const binding =
    drawnSteps.length > 0
      ? snapshotBinding
      : noMatchingUnitsBinding(snapshotBinding, unmatchedReasons[0]?.reason);

  return {
    entryPoint: overlay.entryPoint,
    route: overlay.route,
    binding,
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
 * Resolves a commit-window scrub range over `ArchTimelineCommit[]` or `ArchTimelineOverlay`
 * (oldest-first) against the currently rendered slice (matching `WoodsMap::GraphTimeline`).
 * Fails closed when snapshot binding does not match or when zero units attach to the slice.
 */
export function resolveTimelineWindow(
  slice: ArchSliceV1,
  commitsOrOverlay: ArchTimelineCommit[] | ArchTimelineOverlay,
  fromIndex: number,
  toIndex: number,
  snapshotBinding?: SnapshotBindingCertificate
): ResolvedTimelineWindow {
  const commits = Array.isArray(commitsOrOverlay) ? commitsOrOverlay : commitsOrOverlay.commits;
  const embeddedCert = Array.isArray(commitsOrOverlay) ? undefined : commitsOrOverlay.snapshotBinding;
  const snapshotCheck = verifyReconciledOverlayCertificates(slice, [embeddedCert, snapshotBinding]);
  const unmatchedReasons: OverlayUnitUnmatched[] = [];

  if (commits.length === 0) {
    return {
      fromIndex: 0,
      toIndex: 0,
      commitCount: 0,
      binding: snapshotCheck.bound ? noMatchingUnitsBinding(snapshotCheck) : snapshotCheck,
      touchedNodeIds: new Set(),
      drawnCount: 0,
      spanLabel: 'No commits in range',
      unmatchedReasons
    };
  }

  const clamp = (i: number) => Math.max(0, Math.min(commits.length - 1, Math.trunc(i)));
  const a = clamp(fromIndex);
  const b = clamp(toIndex);
  const lo = Math.min(a, b);
  const hi = Math.max(a, b);
  const sliceCommits = commits.slice(lo, hi + 1);
  const first = sliceCommits[0]!;
  const last = sliceCommits[sliceCommits.length - 1]!;
  const shortSha = first.sha.slice(0, 7);
  const spanLabel =
    lo === hi
      ? `${shortSha} · ${first.date.slice(0, 10)} · ${first.message}`
      : `${sliceCommits.length} commits (${first.date.slice(0, 10)} → ${last.date.slice(0, 10)})`;

  const touchedNodeIds = new Set<string>();
  if (!snapshotCheck.bound) {
    return {
      fromIndex: lo,
      toIndex: hi,
      commitCount: sliceCommits.length,
      binding: snapshotCheck,
      touchedNodeIds,
      drawnCount: 0,
      spanLabel,
      unmatchedReasons
    };
  }

  const lookup = buildSliceLookup(slice);
  for (const commit of sliceCommits) {
    for (const ref of commit.units) {
      const res = resolveTypedRef(lookup, ref);
      if (res.nodeId) {
        touchedNodeIds.add(res.nodeId);
      } else {
        unmatchedReasons.push({
          role: 'commit_unit',
          commitSha: commit.sha,
          ...extractRefMeta(ref),
          reason: res.reason ?? 'unit not in current slice'
        });
      }
    }
  }

  const binding =
    touchedNodeIds.size > 0
      ? snapshotCheck
      : noMatchingUnitsBinding(snapshotCheck, unmatchedReasons[0]?.reason);

  return {
    fromIndex: lo,
    toIndex: hi,
    commitCount: sliceCommits.length,
    binding,
    touchedNodeIds,
    drawnCount: touchedNodeIds.size,
    spanLabel,
    unmatchedReasons
  };
}
