import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  applyDiff,
  canopyEdgeId,
  canopyNodeId,
  collectDiffWarnings,
  computeGraphStructuralDigest,
  fromWoodsExport,
  fromWoodsMapBlastOverlay,
  fromWoodsMapFlowOverlay,
  fromWoodsMapNeighbourhood,
  fromWoodsMapTimelineOverlay,
  fromWoodsPublishedGraph,
  GraphIndex,
  normalizeSnapshotBindingPayload,
  resolveBlastOverlay,
  resolveFlowOverlay,
  resolveTimelineWindow,
  toMarkdown,
  validateGraph,
  validateSlice,
  validateSnapshotBindingCertificate,
  verifySnapshotBinding,
  verifyStructuralDigest,
  WOODS_MAP_ID_OPTIONS,
  type ArchBlastOverlay,
  type ArchFlowOverlay,
  type ArchGraphV1,
  type ArchSliceV1,
  type ArchTimelineOverlay,
  type SnapshotBindingCertificate,
  type SnapshotBindingResult
} from '../src/core/index.ts';

function makeCert(overrides: Partial<SnapshotBindingCertificate> = {}): SnapshotBindingCertificate {
  return {
    repository: 'lost-in-the/thicket',
    revision: '5a3908877167a5b8d313479675b9ae09e1e4f40b',
    workingTreeState: 'clean',
    extractionId: 'woods@2.2.0:build-101',
    generation: 'gen_101',
    artifactId: 'published/gen_101/dependency_graph.json#sha256:aaa111',
    ...overrides
  };
}

function makeFixtureGraph(cert?: SnapshotBindingCertificate, generation = 'gen_101'): ArchGraphV1 {
  return fromWoodsExport({
    generation,
    title: 'Snapshot Binding Fixture',
    ...(cert ? { snapshotBinding: cert } : {}),
    units: [
      { identifier: 'Billing::Invoice', type: 'model', domain_cluster: 'Billing' },
      { identifier: 'Billing::Invoice', type: 'service', domain_cluster: 'Billing' },
      { identifier: 'Billing::InvoicesController', type: 'controller', domain_cluster: 'Billing' },
      { identifier: 'Billing::DeliverJob', type: 'job', domain_cluster: 'Billing' }
    ],
    edges: [
      { from: 'Billing::InvoicesController', from_type: 'controller', to: 'Billing::Invoice', to_type: 'service', via: 'call' },
      { from: 'Billing::Invoice', from_type: 'service', to: 'Billing::Invoice', to_type: 'model', via: 'call' },
      { from: 'Billing::Invoice', from_type: 'model', to: 'Billing::DeliverJob', to_type: 'job', via: 'enqueue', async: true }
    ]
  });
}

describe('Snapshot binding certificate (WDS-270)', () => {
  it('binds exact matching certificate and typed (type, identifier) keys across Blast, Flow, and Timeline overlays', () => {
    const cert = makeCert();
    const graph = makeFixtureGraph(cert);
    expect(validateGraph(graph).valid).toBe(true);

    const idx = new GraphIndex(graph);
    const fullSlice = idx.sliceFull();
    const overviewSlice = idx.sliceOverview();
    const containerSlice = idx.sliceContainer({ groupingMode: 'domainCluster', containerName: 'Billing' });
    const nbSlice = idx.sliceNeighborhood({ nodeId: canopyNodeId('Billing::Invoice', 'model') });

    // GraphIndex must preserve certificate provenance across every slice view
    expect(fullSlice.snapshotBinding).toEqual(cert);
    expect(overviewSlice.snapshotBinding).toEqual(cert);
    expect(containerSlice.snapshotBinding).toEqual(cert);
    expect(nbSlice.snapshotBinding).toEqual(cert);
    expect(validateSlice(containerSlice).valid).toBe(true);

    const invoiceModelId = canopyNodeId('Billing::Invoice', 'model');
    const invoiceServiceId = canopyNodeId('Billing::Invoice', 'service');
    const controllerId = canopyNodeId('Billing::InvoicesController', 'controller');

    const blast: ArchBlastOverlay = {
      label: 'Blast · Billing::Invoice (model)',
      snapshotBinding: cert,
      focus: [['Billing::Invoice', 'model']],
      affected: [
        { id: invoiceServiceId, identifier: 'Billing::Invoice', type: 'service', distance: 1 },
        { identifier: 'Billing::InvoicesController', type: 'controller', distance: 2 }
      ],
      riskIds: [['Billing::Invoice', 'service']]
    };
    const rBlast = resolveBlastOverlay(containerSlice, blast);
    expect(rBlast.binding.status).toBe('bound');
    expect(rBlast.binding.bound).toBe(true);
    expect(rBlast.binding.runtimeChecked).toBe(false);
    expect(rBlast.focusIds.has(invoiceModelId)).toBe(true);
    expect(rBlast.focusIds.has(invoiceServiceId)).toBe(false);
    expect(rBlast.distanceByNodeId.get(invoiceServiceId)).toBe(1);
    expect(rBlast.distanceByNodeId.get(controllerId)).toBe(2);
    expect(rBlast.riskIds.has(invoiceServiceId)).toBe(true);

    // Full slice also preserves real unit identifiers for exact typed binding
    const rBlastFull = resolveBlastOverlay(fullSlice, blast);
    expect(rBlastFull.binding.bound).toBe(true);
    expect(rBlastFull.focusIds.has(invoiceModelId)).toBe(true);

    const flow: ArchFlowOverlay = {
      entryPoint: 'Billing::InvoicesController#create',
      route: 'POST /invoices',
      snapshotBinding: cert,
      total: 3,
      steps: [
        { position: 1, identifier: 'Billing::InvoicesController', type: 'controller', from: null, to: null },
        { position: 2, identifier: 'Billing::Invoice', type: 'service', from: ['Billing::InvoicesController', 'controller'], to: ['Billing::Invoice', 'service'] },
        { position: 3, identifier: 'Billing::Invoice', type: 'model', from: ['Billing::Invoice', 'service'], to: ['Billing::Invoice', 'model'] }
      ]
    };
    const rFlow = resolveFlowOverlay(containerSlice, flow);
    expect(rFlow.binding.bound).toBe(true);
    expect(rFlow.drawnSteps).toHaveLength(3);
    expect(rFlow.drawnEdgeIds.size).toBe(2);
    expect(rFlow.drawnSteps[1]?.nodeId).toBe(invoiceServiceId);
    expect(rFlow.drawnSteps[2]?.nodeId).toBe(invoiceModelId);

    const timeline: ArchTimelineOverlay = {
      label: 'Billing history',
      snapshotBinding: cert,
      commits: [
        { sha: '1111aaaa', date: '2026-12-01', message: 'Touch service', units: [['Billing::Invoice', 'service']] },
        { sha: '2222bbbb', date: '2026-12-02', message: 'Touch model', units: [['Billing::Invoice', 'model']] }
      ]
    };
    const rTime = resolveTimelineWindow(containerSlice, timeline, 0, 1);
    expect(rTime.binding.bound).toBe(true);
    expect(rTime.binding.runtimeChecked).toBe(false);
    expect(rTime.touchedNodeIds.has(invoiceServiceId)).toBe(true);
    expect(rTime.touchedNodeIds.has(invoiceModelId)).toBe(true);
    expect(rTime.drawnCount).toBe(2);
  });

  it('keeps legacy graphs without certificates valid and explorable while failing external overlays closed', () => {
    const legacyGraph = makeFixtureGraph(undefined);
    expect(validateGraph(legacyGraph).valid).toBe(true);
    const slice = new GraphIndex(legacyGraph).sliceContainer({ groupingMode: 'domainCluster', containerName: 'Billing' });
    expect(slice.snapshotBinding).toBeUndefined();
    expect(slice.nodes.length).toBe(4);

    const cert = makeCert();
    const rBlast = resolveBlastOverlay(slice, {
      snapshotBinding: cert,
      focus: [['Billing::Invoice', 'model']],
      affected: [{ identifier: 'Billing::Invoice', type: 'service', distance: 1 }]
    });
    expect(rBlast.binding.status).toBe('unbound');
    expect(rBlast.binding.bound).toBe(false);
    expect(rBlast.binding.reason).toBe('missing_target_certificate');
    expect(rBlast.activeNodeIds.size).toBe(0);
    expect(rBlast.activeEdgeIds.size).toBe(0);
    expect(rBlast.directCount).toBe(0);
    expect(rBlast.totalAffected).toBe(0);

    // Raw timeline array without certificate also fails closed
    const certifiedSlice = new GraphIndex(makeFixtureGraph(cert)).sliceContainer({ groupingMode: 'domainCluster', containerName: 'Billing' });
    const rTimeNoCert = resolveTimelineWindow(
      certifiedSlice,
      [{ sha: '1111aaaa', date: '2026-12-01', message: 'No cert', units: [['Billing::Invoice', 'model']] }],
      0,
      0
    );
    expect(rTimeNoCert.binding.bound).toBe(false);
    expect(rTimeNoCert.binding.reason).toBe('missing_overlay_certificate');
    expect(rTimeNoCert.drawnCount).toBe(0);
    expect(rTimeNoCert.touchedNodeIds.size).toBe(0);
  });

  it('fails closed with explicit reasons on cross-repo, revision, source-state, build, generation, and artifact mismatches', () => {
    const baseCert = makeCert();
    const slice = new GraphIndex(makeFixtureGraph(baseCert)).sliceContainer({ groupingMode: 'domainCluster', containerName: 'Billing' });

    const cases: Array<{ name: string; cert: SnapshotBindingCertificate; expectedReason: string; expectedField: string }> = [
      { name: 'cross-repo', cert: makeCert({ repository: 'other-org/other-repo' }), expectedReason: 'repository_mismatch', expectedField: 'repository' },
      { name: 'revision', cert: makeCert({ revision: 'deadbeef00000000000000000000000000000000' }), expectedReason: 'revision_mismatch', expectedField: 'revision' },
      { name: 'clean vs dirty', cert: makeCert({ workingTreeState: 'dirty', dirtyFingerprint: 'sha256:dirty1' }), expectedReason: 'source_state_mismatch', expectedField: 'workingTreeState' },
      { name: 'extraction/build', cert: makeCert({ extractionId: 'woods@2.2.0:build-999' }), expectedReason: 'extraction_mismatch', expectedField: 'extractionId' },
      { name: 'generation', cert: makeCert({ generation: 'gen_102' }), expectedReason: 'generation_mismatch', expectedField: 'generation' },
      { name: 'artifact', cert: makeCert({ artifactId: 'published/gen_101/other.json#sha256:bbb222' }), expectedReason: 'artifact_mismatch', expectedField: 'artifactId' }
    ];

    for (const tc of cases) {
      const rBlast = resolveBlastOverlay(slice, {
        snapshotBinding: tc.cert,
        focus: [['Billing::Invoice', 'model']],
        affected: [{ identifier: 'Billing::Invoice', type: 'service', distance: 1 }]
      });
      expect(rBlast.binding.bound, tc.name).toBe(false);
      expect(rBlast.binding.reason, tc.name).toBe(tc.expectedReason);
      expect(rBlast.binding.mismatchField, tc.name).toBe(tc.expectedField);
      expect(rBlast.activeNodeIds.size, tc.name).toBe(0);
    }

    // Dirty vs dirty requires matching dirtyFingerprint
    const dirtyCertA = makeCert({ workingTreeState: 'dirty', dirtyFingerprint: 'sha256:worktree-a' });
    const dirtyCertB = makeCert({ workingTreeState: 'dirty', dirtyFingerprint: 'sha256:worktree-b' });
    const dirtySlice = new GraphIndex(makeFixtureGraph(dirtyCertA)).sliceContainer({ groupingMode: 'domainCluster', containerName: 'Billing' });

    const dirtyMismatch = verifySnapshotBinding(dirtySlice, dirtyCertB);
    expect(dirtyMismatch.bound).toBe(false);
    expect(dirtyMismatch.reason).toBe('source_state_mismatch');
    expect(dirtyMismatch.mismatchField).toBe('dirtyFingerprint');

    const dirtyMatch = verifySnapshotBinding(dirtySlice, dirtyCertA);
    expect(dirtyMatch.bound).toBe(true);
    expect(dirtyMatch.runtimeChecked).toBe(false);

    // Dirty without dirtyFingerprint is incomplete
    const dirtyNoFp = verifySnapshotBinding(dirtySlice, makeCert({ workingTreeState: 'dirty' }));
    expect(dirtyNoFp.bound).toBe(false);
    expect(dirtyNoFp.reason).toBe('incomplete_overlay_certificate');
    expect(dirtyNoFp.mismatchField).toBe('dirtyFingerprint');

    // Clean with dirtyFingerprint is contradictory/incomplete
    const cleanWithFp = validateSnapshotBindingCertificate(makeCert({ workingTreeState: 'clean', dirtyFingerprint: 'sha256:bogus' }));
    expect(cleanWithFp.valid).toBe(false);
  });

  it('rejects caller-supplied verified:true and keeps fixture structural digest strictly standalone (not a binding fallback)', () => {
    const cert = makeCert();
    const graph = makeFixtureGraph(cert);
    const slice = new GraphIndex(graph).sliceContainer({ groupingMode: 'domainCluster', containerName: 'Billing' });

    // Forged caller-supplied verified:true on incomplete or mismatched cert must never certify
    const forgedOverlayCert = {
      ...makeCert({ repository: 'attacker/repo' }),
      verified: true
    } as unknown as SnapshotBindingCertificate;
    const res = verifySnapshotBinding(slice, forgedOverlayCert);
    expect(res.bound).toBe(false);
    expect(res.reason).toBe('repository_mismatch');

    const emptyForged = { verified: true } as unknown as SnapshotBindingCertificate;
    const resEmpty = verifySnapshotBinding(slice, emptyForged);
    expect(resEmpty.bound).toBe(false);
    expect(resEmpty.reason).toBe('incomplete_overlay_certificate');

    // Reproducible structural digest is a standalone fixture-only helper
    const digest = computeGraphStructuralDigest(graph);
    expect(digest).toMatch(/^sha256:[0-9a-f]{64}$/);
    const okCheck = verifyStructuralDigest(graph, digest);
    expect(okCheck.verified).toBe(true);
    expect(okCheck.scope).toBe('fixture_structural_only');
    expect(okCheck.runtimeChecked).toBe(false);

    const badCheck = verifyStructuralDigest(graph, 'sha256:0000');
    expect(badCheck.verified).toBe(false);

    // Matching arbitrary structuralDigest strings must NEVER elevate mismatched/incomplete certs to Bound
    const sliceWithExtraDigest: ArchSliceV1 = {
      ...slice,
      snapshotBinding: { ...cert, structuralDigest: 'sha256:arbitrary-same' } as SnapshotBindingCertificate
    };
    const mismatchWithSameDigest = verifySnapshotBinding(
      sliceWithExtraDigest,
      { ...makeCert({ revision: 'other-rev' }), structuralDigest: 'sha256:arbitrary-same' } as SnapshotBindingCertificate
    );
    expect(mismatchWithSameDigest.bound).toBe(false);
    expect(mismatchWithSameDigest.reason).toBe('revision_mismatch');

    const incompleteWithSameDigest = verifySnapshotBinding(
      sliceWithExtraDigest,
      { structuralDigest: 'sha256:arbitrary-same' } as unknown as SnapshotBindingCertificate
    );
    expect(incompleteWithSameDigest.bound).toBe(false);
    expect(incompleteWithSameDigest.reason).toBe('incomplete_overlay_certificate');
  });

  it('never falls through on same-name/different-type, untyped refs, raw IDs, forged-ID conflicts, or ambiguous names and marks zero-match overlays unbound', () => {
    const cert = makeCert();
    const graph = makeFixtureGraph(cert);
    const slice = new GraphIndex(graph).sliceContainer({ groupingMode: 'domainCluster', containerName: 'Billing' });
    const modelId = canopyNodeId('Billing::Invoice', 'model');
    const serviceId = canopyNodeId('Billing::Invoice', 'service');

    // Same-name, different-type ('job' does not exist for Billing::Invoice) must NOT fall through to 'model' or 'service'
    // Zero valid refs must NOT produce Bound status and must expose explicit unit-level unmatched reasons
    const rBlastWrongType = resolveBlastOverlay(slice, {
      snapshotBinding: cert,
      focus: [['Billing::Invoice', 'job']],
      affected: [
        // Untyped string / label fallback must NOT resolve
        { identifier: 'Billing::Invoice', distance: 1 },
        // Raw node ID alone (without type/identifier) must NOT resolve
        { id: modelId, distance: 1 },
        // Forged ID pointing to serviceId while claiming ('Billing::Invoice', 'model') must fail closed!
        { id: serviceId, identifier: 'Billing::Invoice', type: 'model', distance: 1 }
      ],
      riskIds: ['Billing::Invoice', modelId, ['Billing::Invoice']]
    });
    expect(rBlastWrongType.binding.bound).toBe(false);
    expect(rBlastWrongType.binding.snapshotConsistent).toBe(true);
    expect(rBlastWrongType.binding.reason).toBe('no_matching_units');
    expect(rBlastWrongType.focusIds.size).toBe(0);
    expect(rBlastWrongType.distanceByNodeId.size).toBe(0);
    expect(rBlastWrongType.riskIds.size).toBe(0);
    expect(rBlastWrongType.activeNodeIds.size).toBe(0);
    expect(rBlastWrongType.unmatchedReasons.map((u) => u.reason)).toEqual([
      'unit not in current slice',
      'missing unit type for exact typed binding',
      'missing unit identifier',
      'unit id conflicts with typed unit identity',
      'untyped unit reference',
      'untyped unit reference',
      'missing unit type for exact typed binding'
    ]);

    // Raw node ID alone must not certify a different snapshot
    const otherSnapshotSlice = new GraphIndex(makeFixtureGraph(makeCert({ revision: 'other-rev' }))).sliceContainer({
      groupingMode: 'domainCluster',
      containerName: 'Billing'
    });
    const rOther = resolveBlastOverlay(otherSnapshotSlice, {
      snapshotBinding: cert,
      focus: [modelId],
      affected: [{ id: serviceId, identifier: 'Billing::Invoice', type: 'service', distance: 1 }]
    });
    expect(rOther.binding.bound).toBe(false);
    expect(rOther.binding.reason).toBe('revision_mismatch');
    expect(rOther.activeNodeIds.size).toBe(0);

    // Forged-ID conflict in Flow overlay yields explicit conflict reason, unbound zero-match status, and preserves upstream unmatched reasons
    const rFlowConflict = resolveFlowOverlay(slice, {
      entryPoint: 'Billing::InvoicesController#create',
      snapshotBinding: cert,
      total: 3,
      steps: [
        { position: 1, id: serviceId, identifier: 'Billing::Invoice', type: 'model' },
        { position: 2, identifier: 'Billing::Invoice', type: 'mailer' },
        { position: 3, identifier: 'Billing::Invoice' }
      ],
      unmatched: [
        { position: 4, identifier: 'Upstream::Ghost', type: 'job', reason: 'upstream unresolved call target' }
      ]
    });
    expect(rFlowConflict.binding.bound).toBe(false);
    expect(rFlowConflict.binding.snapshotConsistent).toBe(true);
    expect(rFlowConflict.binding.reason).toBe('no_matching_units');
    expect(rFlowConflict.drawnSteps).toHaveLength(0);
    expect(rFlowConflict.unmatchedReasons).toEqual([
      { position: 4, identifier: 'Upstream::Ghost', type: 'job', reason: 'upstream unresolved call target' },
      { position: 1, identifier: 'Billing::Invoice', type: 'model', reason: 'unit id conflicts with typed unit identity' },
      { position: 2, identifier: 'Billing::Invoice', type: 'mailer', reason: 'unit not in current slice' },
      { position: 3, identifier: 'Billing::Invoice', reason: 'missing unit type for exact typed binding' }
    ]);

    // Ambiguous duplicate (type, identifier) in a slice fails closed with explicit reason for Blast and Timeline
    const ambiguousSlice: ArchSliceV1 = {
      ...slice,
      nodes: [
        ...slice.nodes,
        { id: 'n_duplicate_invoice_model', identifier: 'Billing::Invoice', label: 'Invoice (dup)', type: 'model', kind: 'model', synthetic: false }
      ]
    };
    const rAmbBlast = resolveBlastOverlay(ambiguousSlice, {
      snapshotBinding: cert,
      focus: [['Billing::Invoice', 'model']],
      affected: []
    });
    expect(rAmbBlast.binding.bound).toBe(false);
    expect(rAmbBlast.binding.snapshotConsistent).toBe(true);
    expect(rAmbBlast.binding.reason).toBe('no_matching_units');
    expect(rAmbBlast.focusIds.size).toBe(0);
    expect(rAmbBlast.unmatchedReasons).toEqual([
      { role: 'focus', identifier: 'Billing::Invoice', type: 'model', reason: 'ambiguous typed unit identity in slice' }
    ]);

    const rAmbTimeline = resolveTimelineWindow(
      ambiguousSlice,
      {
        snapshotBinding: cert,
        commits: [
          {
            sha: 'deadbeef',
            date: '2026-12-02',
            message: 'Ambiguous and wrong-type refs',
            units: [['Billing::Invoice', 'model'], ['Billing::Invoice', 'mailer'], ['Billing::Invoice']]
          }
        ]
      },
      0,
      0
    );
    expect(rAmbTimeline.binding.bound).toBe(false);
    expect(rAmbTimeline.binding.snapshotConsistent).toBe(true);
    expect(rAmbTimeline.binding.reason).toBe('no_matching_units');
    expect(rAmbTimeline.drawnCount).toBe(0);
    expect(rAmbTimeline.unmatchedReasons.map((u) => u.reason)).toEqual([
      'ambiguous typed unit identity in slice',
      'unit not in current slice',
      'missing unit type for exact typed binding'
    ]);
  });

  it('transitions a bound overlay to unbound when graph state is refreshed, rejects local diffs and suffix spoofs, and preserves upstream unmatched reasons', () => {
    const certV1 = makeCert({ generation: 'gen_101', artifactId: 'published/gen_101/graph.json' });
    const certV2 = makeCert({ generation: 'gen_102', artifactId: 'published/gen_102/graph.json' });

    const sliceV1 = new GraphIndex(makeFixtureGraph(certV1, 'gen_101')).sliceContainer({ groupingMode: 'domainCluster', containerName: 'Billing' });
    const sliceV2 = new GraphIndex(makeFixtureGraph(certV2, 'gen_102')).sliceContainer({ groupingMode: 'domainCluster', containerName: 'Billing' });

    const flowV1 = fromWoodsMapFlowOverlay({
      entry_point: 'Billing::InvoicesController#create',
      snapshot_binding: {
        repository: certV1.repository,
        revision: certV1.revision,
        working_tree_state: certV1.workingTreeState,
        extraction_id: certV1.extractionId,
        generation: certV1.generation,
        artifact_id: certV1.artifactId
      },
      total: 2,
      steps: [
        { position: 1, identifier: 'Billing::InvoicesController', type: 'controller' },
        { position: 2, identifier: 'Billing::Invoice', type: 'service' }
      ],
      unmatched: [
        { position: 3, identifier: 'Async::Notifier', type: 'job', reason: 'outside static trace budget' }
      ]
    });

    const boundV1 = resolveFlowOverlay(sliceV1, flowV1);
    expect(boundV1.binding.bound).toBe(true);
    expect(boundV1.drawnSteps).toHaveLength(2);

    // After graph refresh to gen_102, same overlay must fail closed while preserving upstream unmatched reason
    const unboundV2 = resolveFlowOverlay(sliceV2, flowV1);
    expect(unboundV2.binding.bound).toBe(false);
    expect(unboundV2.binding.reason).toBe('generation_mismatch');
    expect(unboundV2.drawnSteps).toHaveLength(0);
    expect(unboundV2.drawnNodeIds.size).toBe(0);
    expect(unboundV2.unmatchedReasons).toEqual([
      { position: 3, identifier: 'Async::Notifier', type: 'job', reason: 'outside static trace budget' }
    ]);

    // Tampered slice.generation and g+8hex suffix-spoof must BOTH fail closed
    const tamperedSlice: ArchSliceV1 = { ...sliceV1, generation: 'gen_999' };
    expect(verifySnapshotBinding(tamperedSlice, certV1).reason).toBe('slice_generation_mismatch');
    const suffixSpoofSlice: ArchSliceV1 = { ...sliceV1, generation: 'gen_101+deadbeef' };
    expect(verifySnapshotBinding(suffixSpoofSlice, certV1).bound).toBe(false);
    expect(verifySnapshotBinding(suffixSpoofSlice, certV1).reason).toBe('slice_generation_mismatch');

    // Structural add_node/add_edge diff strips base snapshotBinding; derived/proposed graph remains UNBOUND
    const proposedNodeId = canopyNodeId('Billing::ProposedWorker', 'job');
    const invoiceModelId = canopyNodeId('Billing::Invoice', 'model');
    const diffed = applyDiff(makeFixtureGraph(certV1, 'gen_101'), {
      schemaVersion: 'arch.diff.v1',
      baseGeneration: 'gen_101',
      title: 'Add proposed worker',
      author: { type: 'human' },
      operations: [
        {
          opId: 'op_add_n',
          op: 'add_node',
          node: {
            id: proposedNodeId,
            identifier: 'Billing::ProposedWorker',
            type: 'job',
            memberships: { domainCluster: 'Billing' }
          }
        },
        {
          opId: 'op_add_e',
          op: 'add_edge',
          edge: {
            id: canopyEdgeId(['Billing::Invoice', 'model'], 'enqueue', ['Billing::ProposedWorker', 'job']),
            source: invoiceModelId,
            target: proposedNodeId,
            via: 'enqueue',
            async: true
          }
        }
      ]
    });
    expect(diffed.graph.meta?.snapshotBinding).toBeUndefined();
    const diffSlice = new GraphIndex(diffed.graph).sliceContainer({ groupingMode: 'domainCluster', containerName: 'Billing' });
    expect(diffSlice.snapshotBinding).toBeUndefined();
    const diffBinding = verifySnapshotBinding(diffSlice, certV1);
    expect(diffBinding.bound).toBe(false);
    expect(diffBinding.reason).toBe('missing_target_certificate');

    // Even if base cert is manually re-attached to the derived slice, g+8hex generation is rejected
    const reattachedDerivedSlice: ArchSliceV1 = { ...diffSlice, snapshotBinding: certV1 };
    const reattachedCheck = verifySnapshotBinding(reattachedDerivedSlice, certV1);
    expect(reattachedCheck.bound).toBe(false);
    expect(reattachedCheck.reason).toBe('slice_generation_mismatch');
    const rBlastOnDerived = resolveBlastOverlay(reattachedDerivedSlice, {
      snapshotBinding: certV1,
      focus: [['Billing::ProposedWorker', 'job']],
      affected: []
    });
    expect(rBlastOnDerived.binding.bound).toBe(false);
    expect(rBlastOnDerived.activeNodeIds.size).toBe(0);
  });

  it('compares exact original strings without whitespace trimming or NUL-delimiter tuple collisions across Blast, Flow, and Timeline', () => {
    const cert = makeCert();
    const graph = fromWoodsExport({
      generation: cert.generation,
      title: 'Exact Identity Fixture',
      snapshotBinding: cert,
      units: [
        { identifier: 'A', type: 'model', domain_cluster: 'Core' },
        { identifier: 'A\0B', type: 'model', domain_cluster: 'Core' }
      ],
      edges: []
    });
    const slice = new GraphIndex(graph).sliceContainer({ groupingMode: 'domainCluster', containerName: 'Core' });

    // Whitespace-padded [' A ', ' model '] must NOT bind to ('A', 'model')
    const rBlastTrim = resolveBlastOverlay(slice, {
      snapshotBinding: cert,
      focus: [[' A ', ' model ']],
      affected: [{ identifier: ' A ', type: ' model ', distance: 1 }]
    });
    expect(rBlastTrim.binding.bound).toBe(false);
    expect(rBlastTrim.binding.reason).toBe('no_matching_units');
    expect(rBlastTrim.activeNodeIds.size).toBe(0);

    const rFlowTrim = resolveFlowOverlay(slice, {
      entryPoint: 'Test#run',
      snapshotBinding: cert,
      total: 1,
      steps: [{ position: 1, identifier: ' A ', type: ' model ' }]
    });
    expect(rFlowTrim.binding.bound).toBe(false);
    expect(rFlowTrim.drawnSteps).toHaveLength(0);

    const rTimeTrim = resolveTimelineWindow(
      slice,
      { snapshotBinding: cert, commits: [{ sha: '1111111', date: '2026-12-01', message: 'ws', units: [[' A ', ' model ']] }] },
      0,
      0
    );
    expect(rTimeTrim.binding.bound).toBe(false);
    expect(rTimeTrim.drawnCount).toBe(0);

    // NUL-delimiter collision: (type='model\0A', identifier='B') must NOT match (type='model', identifier='A\0B')
    const rBlastNul = resolveBlastOverlay(slice, {
      snapshotBinding: cert,
      focus: [['B', 'model\0A']],
      affected: [{ identifier: 'B', type: 'model\0A', distance: 1 }]
    });
    expect(rBlastNul.binding.bound).toBe(false);
    expect(rBlastNul.activeNodeIds.size).toBe(0);

    const rFlowNul = resolveFlowOverlay(slice, {
      entryPoint: 'Test#nul',
      snapshotBinding: cert,
      total: 1,
      steps: [{ position: 1, identifier: 'B', type: 'model\0A' }]
    });
    expect(rFlowNul.binding.bound).toBe(false);
    expect(rFlowNul.drawnSteps).toHaveLength(0);

    const rTimeNul = resolveTimelineWindow(
      slice,
      { snapshotBinding: cert, commits: [{ sha: '2222222', date: '2026-12-01', message: 'nul', units: [['B', 'model\0A']] }] },
      0,
      0
    );
    expect(rTimeNul.binding.bound).toBe(false);
    expect(rTimeNul.drawnCount).toBe(0);

    // Whitespace-padded certificate identity must NOT normalize to match exact cert
    const paddedCertRes = verifySnapshotBinding(slice, makeCert({ repository: ' lost-in-the/thicket ' }));
    expect(paddedCertRes.bound).toBe(false);
    expect(paddedCertRes.reason).toBe('repository_mismatch');
  });

  it('fails closed on contradictory adapter aliases and preserves supplied ID assertions in Flow/Blast adapters', () => {
    const cert = makeCert();
    const slice = new GraphIndex(makeFixtureGraph(cert)).sliceContainer({ groupingMode: 'domainCluster', containerName: 'Billing' });
    const serviceId = canopyNodeId('Billing::Invoice', 'service');

    // Contradictory workingTreeState + dirty boolean aliases must fail closed
    const contraCleanDirty = normalizeSnapshotBindingPayload({
      repository: cert.repository,
      revision: cert.revision,
      workingTreeState: 'clean',
      dirty: true,
      extractionId: cert.extractionId,
      generation: cert.generation,
      artifactId: cert.artifactId
    });
    expect(validateSnapshotBindingCertificate(contraCleanDirty).valid).toBe(false);
    expect(verifySnapshotBinding(slice, contraCleanDirty).bound).toBe(false);
    expect(verifySnapshotBinding(slice, contraCleanDirty).reason).toBe('incomplete_overlay_certificate');

    // Contradictory repository / repo aliases must fail closed
    const contraRepo = normalizeSnapshotBindingPayload({
      repository: 'org/repo-a',
      repo: 'org/repo-b',
      revision: cert.revision,
      workingTreeState: 'clean',
      extractionId: cert.extractionId,
      generation: cert.generation,
      artifactId: cert.artifactId
    });
    expect(validateSnapshotBindingCertificate(contraRepo).valid).toBe(false);
    expect(verifySnapshotBinding(slice, contraRepo).bound).toBe(false);

    // Contradictory revision / git_sha aliases must fail closed
    const contraRev = normalizeSnapshotBindingPayload({
      repository: cert.repository,
      revision: cert.revision,
      git_sha: '0000000000000000000000000000000000000000',
      workingTreeState: 'clean',
      extractionId: cert.extractionId,
      generation: cert.generation,
      artifactId: cert.artifactId
    });
    expect(validateSnapshotBindingCertificate(contraRev).valid).toBe(false);

    // Adapted Blast overlay preserving forged id (A/model with B node ID) must fail closed just like direct input
    const adaptedBlast = fromWoodsMapBlastOverlay({
      snapshotBinding: cert,
      focus: [],
      affected: [{ id: serviceId, identifier: 'Billing::Invoice', type: 'model', distance: 1 }]
    });
    expect(adaptedBlast.affected[0]?.id).toBe(serviceId);
    const rAdaptedBlast = resolveBlastOverlay(slice, adaptedBlast);
    expect(rAdaptedBlast.binding.bound).toBe(false);
    expect(rAdaptedBlast.binding.reason).toBe('no_matching_units');
    expect(rAdaptedBlast.activeNodeIds.size).toBe(0);
    expect(rAdaptedBlast.unmatchedReasons[0]?.reason).toBe('unit id conflicts with typed unit identity');

    // Adapted Flow overlay preserving forged id (A/model with B node ID) must fail closed just like direct input
    const adaptedFlow = fromWoodsMapFlowOverlay({
      entry_point: 'Billing::InvoicesController#create',
      snapshotBinding: cert,
      steps: [{ position: 1, id: serviceId, identifier: 'Billing::Invoice', type: 'model' }]
    });
    expect(adaptedFlow.steps[0]?.id).toBe(serviceId);
    const rAdaptedFlow = resolveFlowOverlay(slice, adaptedFlow);
    expect(rAdaptedFlow.binding.bound).toBe(false);
    expect(rAdaptedFlow.binding.reason).toBe('no_matching_units');
    expect(rAdaptedFlow.drawnSteps).toHaveLength(0);
    expect(rAdaptedFlow.unmatchedReasons[0]?.reason).toBe('unit id conflicts with typed unit identity');
  });

  it('recomputes overlay binding in toMarkdown against the actual exported target and rejects forged/cross-repo/stale results', () => {
    const certA = makeCert({ repository: 'org/repo-a', generation: 'gen_101' });
    const certB = makeCert({ repository: 'org/repo-b', generation: 'gen_101' });
    const certV2 = makeCert({ repository: 'org/repo-a', generation: 'gen_102' });

    const graphA = makeFixtureGraph(certA, 'gen_101');
    const sliceA = new GraphIndex(graphA).sliceContainer({ groupingMode: 'domainCluster', containerName: 'Billing' });
    const sliceB = new GraphIndex(makeFixtureGraph(certB, 'gen_101')).sliceContainer({ groupingMode: 'domainCluster', containerName: 'Billing' });
    const sliceV2 = new GraphIndex(makeFixtureGraph(certV2, 'gen_102')).sliceContainer({ groupingMode: 'domainCluster', containerName: 'Billing' });
    const uncertifiedSlice = new GraphIndex(makeFixtureGraph(undefined, 'gen_101')).sliceContainer({ groupingMode: 'domainCluster', containerName: 'Billing' });

    const boundOnA = verifySnapshotBinding(sliceA, certA);
    expect(boundOnA.bound).toBe(true);

    // Exact positive (slice and graph)
    const mdExactSlice = toMarkdown(sliceA, { overlayBinding: boundOnA });
    expect(mdExactSlice).toContain('Overlay binding: **Bound**');
    expect(mdExactSlice).toContain('unauthenticated');
    expect(mdExactSlice).toContain('runtime not checked');

    const mdExactGraph = toMarkdown(graphA, { overlayCertificate: certA });
    expect(mdExactGraph).toContain('Overlay binding: **Bound**');

    // Cross-repo negative: boundOnA passed while exporting sliceB must be Unbound!
    const mdCrossRepo = toMarkdown(sliceB, { overlayBinding: boundOnA });
    expect(mdCrossRepo).toContain('Overlay binding: **Unbound** (`repository_mismatch`)');
    expect(mdCrossRepo).not.toContain('Overlay binding: **Bound**');

    // Stale generation negative: boundOnA passed while exporting sliceV2 must be Unbound!
    const mdStale = toMarkdown(sliceV2, { overlayBinding: boundOnA });
    expect(mdStale).toContain('Overlay binding: **Unbound** (`generation_mismatch`)');
    expect(mdStale).not.toContain('Overlay binding: **Bound**');

    // Uncertified target negative: boundOnA passed while exporting uncertifiedSlice must be Unbound!
    const mdUncertified = toMarkdown(uncertifiedSlice, { overlayBinding: boundOnA });
    expect(mdUncertified).toContain('Overlay binding: **Unbound** (`missing_target_certificate`)');
    expect(mdUncertified).not.toContain('Overlay binding: **Bound**');

    // Forged caller-supplied bound:true without concrete overlayCertificate must be Unbound!
    const forgedResult: SnapshotBindingResult = {
      status: 'bound',
      bound: true,
      detail: 'Forged claim',
      runtimeChecked: false
    };
    const mdForged = toMarkdown(sliceA, { overlayBinding: forgedResult });
    expect(mdForged).toContain('Overlay binding: **Unbound** (`missing_overlay_certificate`)');
    expect(mdForged).not.toContain('Overlay binding: **Bound**');
  });

  it('maintains parity between JSON schemas, validateSnapshotBindingCertificate, validateGraph, validateSlice, and collectDiffWarnings', () => {
    const graphSchema = JSON.parse(
      readFileSync(resolve(process.cwd(), 'schemas/arch.graph.v1.schema.json'), 'utf8')
    ) as { properties: { meta: { properties: { snapshotBinding: Record<string, unknown> } } } };
    const sliceSchema = JSON.parse(
      readFileSync(resolve(process.cwd(), 'schemas/arch.slice.v1.schema.json'), 'utf8')
    ) as { properties: { snapshotBinding: Record<string, unknown> } };

    const evalSchema = (schema: Record<string, unknown>, value: unknown): boolean => {
      // Object keywords also apply to subschemas without an explicit type
      // (including the conditional required/properties/not certificate rules).
      if (schema.type === 'object' || (schema.type === undefined && typeof value === 'object' && value !== null && !Array.isArray(value))) {
        if (typeof value !== 'object' || value === null || Array.isArray(value)) return false;
        const obj = value as Record<string, unknown>;
        if (Array.isArray(schema.required)) {
          for (const req of schema.required as string[]) {
            if (!Object.prototype.hasOwnProperty.call(obj, req) || obj[req] === undefined) return false;
          }
        }
        if (schema.properties && typeof schema.properties === 'object') {
          for (const [k, propSchema] of Object.entries(schema.properties as Record<string, Record<string, unknown>>)) {
            if (Object.prototype.hasOwnProperty.call(obj, k) && obj[k] !== undefined) {
              if (!evalSchema(propSchema, obj[k])) return false;
            }
          }
        }
      } else if (schema.type === 'string') {
        if (typeof value !== 'string') return false;
        if (typeof schema.minLength === 'number' && value.length < schema.minLength) return false;
        if (typeof schema.pattern === 'string' && !new RegExp(schema.pattern).test(value)) return false;
      }
      if ('const' in schema && value !== schema.const) return false;
      if (Array.isArray(schema.enum) && !schema.enum.includes(value)) return false;
      if (schema.not && typeof schema.not === 'object') {
        if (evalSchema(schema.not as Record<string, unknown>, value)) return false;
      }
      if (schema.if && typeof schema.if === 'object' && schema.then && typeof schema.then === 'object') {
        if (evalSchema(schema.if as Record<string, unknown>, value)) {
          if (!evalSchema(schema.then as Record<string, unknown>, value)) return false;
        }
      }
      if (Array.isArray(schema.allOf)) {
        for (const sub of schema.allOf as Array<Record<string, unknown>>) {
          if (!evalSchema(sub, value)) return false;
        }
      }
      return true;
    };

    const graphCertSchema = graphSchema.properties.meta.properties.snapshotBinding;
    const sliceCertSchema = sliceSchema.properties.snapshotBinding;

    const certCases: Array<{ name: string; cert: unknown; expectedValid: boolean }> = [
      { name: 'valid clean', cert: makeCert(), expectedValid: true },
      { name: 'valid dirty with fingerprint', cert: makeCert({ workingTreeState: 'dirty', dirtyFingerprint: 'sha256:abc' }), expectedValid: true },
      { name: 'dirty missing fingerprint', cert: makeCert({ workingTreeState: 'dirty' }), expectedValid: false },
      { name: 'dirty whitespace fingerprint', cert: makeCert({ workingTreeState: 'dirty', dirtyFingerprint: '   ' }), expectedValid: false },
      { name: 'clean with fingerprint', cert: makeCert({ workingTreeState: 'clean', dirtyFingerprint: 'sha256:bad' }), expectedValid: false },
      { name: 'clean with empty fingerprint', cert: makeCert({ workingTreeState: 'clean', dirtyFingerprint: '' }), expectedValid: false },
      { name: 'whitespace-only repository', cert: makeCert({ repository: '   ' }), expectedValid: false },
      { name: 'whitespace-only revision', cert: makeCert({ revision: '\t\n' }), expectedValid: false },
      { name: 'whitespace-only extractionId', cert: makeCert({ extractionId: ' ' }), expectedValid: false },
      { name: 'whitespace-only generation', cert: makeCert({ generation: '  ' }), expectedValid: false },
      { name: 'whitespace-only artifactId', cert: makeCert({ artifactId: '  ' }), expectedValid: false }
    ];

    const baseSlice = new GraphIndex(makeFixtureGraph(makeCert())).sliceContainer({
      groupingMode: 'domainCluster',
      containerName: 'Billing'
    });

    for (const tc of certCases) {
      expect(evalSchema(graphCertSchema, tc.cert), `graph schema: ${tc.name}`).toBe(tc.expectedValid);
      expect(evalSchema(sliceCertSchema, tc.cert), `slice schema: ${tc.name}`).toBe(tc.expectedValid);
      expect(validateSnapshotBindingCertificate(tc.cert).valid, `runtime cert: ${tc.name}`).toBe(tc.expectedValid);

      const gRes = validateGraph({
        ...makeFixtureGraph(undefined),
        meta: { snapshotBinding: tc.cert as SnapshotBindingCertificate }
      });
      // Legacy/invalid cert keeps graph renderable (valid: true) while emitting warnings on invalid certs
      expect(gRes.valid, `validateGraph valid: ${tc.name}`).toBe(true);
      expect(Boolean(gRes.warnings?.some((w) => w.path.startsWith('$.meta.snapshotBinding'))), `validateGraph warnings: ${tc.name}`).toBe(!tc.expectedValid);

      const sRes = validateSlice({
        ...baseSlice,
        snapshotBinding: tc.cert as SnapshotBindingCertificate
      });
      expect(sRes.valid, `validateSlice valid: ${tc.name}`).toBe(true);
      expect(Boolean(sRes.warnings?.some((w) => w.path.startsWith('$.snapshotBinding'))), `validateSlice warnings: ${tc.name}`).toBe(!tc.expectedValid);
    }

    // Regression exercising collectDiffWarnings (must not reference undefined `graph` and must report domainCluster case warnings)
    const baseGraph = makeFixtureGraph(makeCert());
    const diffWarnings = collectDiffWarnings(
      {
        schemaVersion: 'arch.diff.v1',
        baseGeneration: baseGraph.generation,
        title: 'Cluster case typo check',
        author: { type: 'human' },
        operations: [
          {
            opId: 'op_case',
            op: 'add_node',
            node: {
              id: canopyNodeId('Billing::Extra', 'service'),
              identifier: 'Billing::Extra',
              type: 'service',
              memberships: { domainCluster: 'billing' }
            }
          }
        ]
      },
      baseGraph
    );
    expect(diffWarnings.some((w) => w.path.includes('domainCluster') && w.message.includes('Billing'))).toBe(true);

    // Demo check: demo/demo.js must not fabricate Thicket snapshotBinding and must keep synthetic demo separate
    const demoSource = readFileSync(resolve(process.cwd(), 'demo/demo.js'), 'utf8');
    expect(demoSource).not.toContain('buildThicketSnapshotBinding');
    expect(demoSource).toContain('SYNTHETIC Fixture');
  });

  it('propagates snapshot binding through Woods/WoodsMap adapters and Markdown exports without implying runtime checked', () => {
    const cert = makeCert({ generation: '11' });
    const idA = canopyNodeId('FieldStation', 'model', WOODS_MAP_ID_OPTIONS);
    const nbSlice = fromWoodsMapNeighbourhood({
      schema_version: 1,
      query: { centre: 'FieldStation', type: 'model' },
      provenance: {
        generation: 11,
        snapshot_binding: {
          repository: cert.repository,
          revision: cert.revision,
          working_tree_state: 'clean',
          extraction_id: cert.extractionId,
          artifact_id: cert.artifactId
        }
      },
      elements: {
        nodes: [{ data: { id: idA, identifier: 'FieldStation', type: 'model' } }],
        edges: []
      }
    });
    expect(nbSlice.snapshotBinding).toEqual(cert);

    const pubGraph = fromWoodsPublishedGraph({
      dependencyGraph: {
        nodes: { FieldStation: { type: 'model', file_path: 'app/models/field_station.rb' } },
        edges: {}
      },
      manifest: {
        generation: 11,
        repository: cert.repository,
        git_sha: cert.revision,
        dirty: false,
        extraction_id: cert.extractionId,
        artifact_id: cert.artifactId
      }
    });
    expect(pubGraph.meta?.snapshotBinding).toEqual(cert);

    const blast = fromWoodsMapBlastOverlay({
      focus: [['FieldStation', 'model']],
      affected: [],
      snapshot_binding: {
        repository: cert.repository,
        revision: cert.revision,
        working_tree_state: 'clean',
        extraction_id: cert.extractionId,
        generation: 11,
        artifact_id: cert.artifactId
      }
    });
    const resolved = resolveBlastOverlay(nbSlice, blast);
    expect(resolved.binding.bound).toBe(true);

    const mdBound = toMarkdown(nbSlice, { overlayBinding: resolved.binding });
    expect(mdBound).toContain('Snapshot binding:');
    expect(mdBound).toContain('runtime not checked');
    expect(mdBound).toContain('Overlay binding: **Bound**');

    const timeline = fromWoodsMapTimelineOverlay({
      commits: [{ sha: 'abc12345', date: '2026-12-01', message: 'Init', units: [['FieldStation', 'model']] }],
      snapshot_binding: {
        repository: 'other/repo',
        revision: cert.revision,
        working_tree_state: 'clean',
        extraction_id: cert.extractionId,
        generation: 11,
        artifact_id: cert.artifactId
      }
    });
    const unboundTime = resolveTimelineWindow(nbSlice, timeline, 0, 0);
    expect(unboundTime.binding.bound).toBe(false);
    const mdUnbound = toMarkdown(nbSlice, { overlayBinding: unboundTime.binding });
    expect(mdUnbound).toContain('Overlay binding: **Unbound** (`repository_mismatch`)');
  });

  it('never repairs explicitly supplied invalid generation values across adapters while preserving omitted-generation inheritance', () => {
    const cert = makeCert({ generation: 'gen_101' });
    const cert11 = makeCert({ generation: '11' });
    const idA = canopyNodeId('FieldStation', 'model', WOODS_MAP_ID_OPTIONS);
    const invalidGenerations: unknown[] = ['   ', '', null, Number.NaN, { bad: true }];

    for (const badGen of invalidGenerations) {
      const norm = normalizeSnapshotBindingPayload(
        { ...cert, generation: badGen as string },
        cert.generation
      );
      expect(norm?.generation).toBe('');
      expect(validateSnapshotBindingCertificate(norm).valid).toBe(false);

      const exported = fromWoodsExport({
        generation: cert.generation,
        snapshotBinding: { ...cert, generation: badGen as string },
        units: [{ identifier: 'Billing::Invoice', type: 'model', domain_cluster: 'Billing' }],
        edges: []
      });
      const exportSlice = new GraphIndex(exported).sliceFull();
      const exportCheck = verifySnapshotBinding(exportSlice, cert);
      expect(exportCheck.bound).toBe(false);
      expect(exportCheck.reason).toBe('incomplete_target_certificate');

      const published = fromWoodsPublishedGraph({
        generation: cert.generation,
        dependencyGraph: {
          nodes: { FieldStation: { type: 'model', file_path: 'app/models/field_station.rb' } },
          edges: {}
        },
        manifest: {
          generation: cert.generation,
          snapshot_binding: {
            repository: cert.repository,
            revision: cert.revision,
            working_tree_state: cert.workingTreeState,
            extraction_id: cert.extractionId,
            generation: badGen as string,
            artifact_id: cert.artifactId
          }
        }
      });
      const pubCheck = verifySnapshotBinding(new GraphIndex(published).sliceFull(), cert);
      expect(pubCheck.bound).toBe(false);
      expect(pubCheck.reason).toBe('incomplete_target_certificate');

      const nb = fromWoodsMapNeighbourhood({
        schema_version: 1,
        query: { centre: 'FieldStation', type: 'model' },
        provenance: {
          generation: 11,
          snapshot_binding: {
            repository: cert11.repository,
            revision: cert11.revision,
            working_tree_state: cert11.workingTreeState,
            extraction_id: cert11.extractionId,
            generation: badGen as string,
            artifact_id: cert11.artifactId
          }
        },
        elements: {
          nodes: [{ data: { id: idA, identifier: 'FieldStation', type: 'model' } }],
          edges: []
        }
      });
      const nbCheck = verifySnapshotBinding(nb, cert11);
      expect(nbCheck.bound).toBe(false);
      expect(nbCheck.reason).toBe('incomplete_target_certificate');
    }

    // Positive: genuinely omitted generation inherits unambiguous enclosing generation
    const omittedGenExport = fromWoodsExport({
      generation: cert.generation,
      snapshot_binding: {
        repository: cert.repository,
        revision: cert.revision,
        working_tree_state: cert.workingTreeState,
        extraction_id: cert.extractionId,
        artifact_id: cert.artifactId
      },
      units: [{ identifier: 'Billing::Invoice', type: 'model', domain_cluster: 'Billing' }],
      edges: []
    });
    expect(verifySnapshotBinding(new GraphIndex(omittedGenExport).sliceFull(), cert).bound).toBe(true);

    // Negative: conflicting enclosing generations must not be inherited by a partial certificate
    const ambiguousPublished = fromWoodsPublishedGraph({
      generation: 'gen_101',
      dependencyGraph: {
        nodes: { FieldStation: { type: 'model', file_path: 'app/models/field_station.rb' } },
        edges: {}
      },
      manifest: {
        generation: 'gen_102',
        snapshot_binding: {
          repository: cert.repository,
          revision: cert.revision,
          working_tree_state: cert.workingTreeState,
          extraction_id: cert.extractionId,
          artifact_id: cert.artifactId
        }
      }
    });
    expect(verifySnapshotBinding(new GraphIndex(ambiguousPublished).sliceFull(), cert).bound).toBe(false);
  });

  it('reconciles all supplied snapshot binding containers and wrappers across Blast, Flow, Timeline, and graph/slice ingesters', () => {
    const cert = makeCert({ generation: 'gen_101' });
    const conflict = makeCert({ generation: 'gen_101', repository: 'other/repo' });
    const snakeCert = {
      repository: cert.repository,
      revision: cert.revision,
      working_tree_state: cert.workingTreeState,
      extraction_id: cert.extractionId,
      generation: cert.generation,
      artifact_id: cert.artifactId
    };
    const snakeConflict = { ...snakeCert, repository: 'other/repo' };

    const baseSlice = new GraphIndex(makeFixtureGraph(cert, cert.generation)).sliceContainer({
      groupingMode: 'domainCluster',
      containerName: 'Billing'
    });

    // Flow: contradictory camel/snake, explicit arg, provenance wrapper, and provenance.generation all fail closed
    const flowCamelSnakeConflict = fromWoodsMapFlowOverlay({
      entry_point: 'Billing::InvoicesController#create',
      snapshotBinding: cert,
      snapshot_binding: snakeConflict,
      steps: [{ position: 1, identifier: 'Billing::Invoice', type: 'model' }]
    });
    expect(resolveFlowOverlay(baseSlice, flowCamelSnakeConflict).binding.bound).toBe(false);
    expect(resolveFlowOverlay(baseSlice, flowCamelSnakeConflict).drawnSteps).toHaveLength(0);

    const flowArgConflict = fromWoodsMapFlowOverlay(
      {
        entry_point: 'Billing::InvoicesController#create',
        snapshot_binding: snakeConflict,
        steps: [{ position: 1, identifier: 'Billing::Invoice', type: 'model' }]
      },
      cert
    );
    expect(resolveFlowOverlay(baseSlice, flowArgConflict).binding.bound).toBe(false);

    const flowProvenanceConflict = fromWoodsMapFlowOverlay({
      entry_point: 'Billing::InvoicesController#create',
      snapshotBinding: cert,
      provenance: { generation: 'gen_999', snapshot_binding: snakeCert },
      steps: [{ position: 1, identifier: 'Billing::Invoice', type: 'model' }]
    });
    expect(resolveFlowOverlay(baseSlice, flowProvenanceConflict).binding.bound).toBe(false);

    // Flow: exact positive with identical multi-container + explicit argument
    const flowExactMulti = fromWoodsMapFlowOverlay(
      {
        entry_point: 'Billing::InvoicesController#create',
        snapshotBinding: cert,
        snapshot_binding: snakeCert,
        provenance: { generation: cert.generation, git_sha: cert.revision, snapshot_binding: snakeCert },
        steps: [{ position: 1, identifier: 'Billing::Invoice', type: 'model' }]
      },
      cert
    );
    const rFlowExactMulti = resolveFlowOverlay(baseSlice, flowExactMulti);
    expect(rFlowExactMulti.binding.bound).toBe(true);
    expect(rFlowExactMulti.drawnSteps).toHaveLength(1);

    // Blast: contradictory camel/snake, explicit arg, and provenance fail closed; identical multi-container binds
    const blastCamelSnakeConflict = fromWoodsMapBlastOverlay({
      snapshotBinding: cert,
      snapshot_binding: snakeConflict,
      focus: [['Billing::Invoice', 'model']],
      affected: []
    });
    expect(resolveBlastOverlay(baseSlice, blastCamelSnakeConflict).binding.bound).toBe(false);
    expect(resolveBlastOverlay(baseSlice, blastCamelSnakeConflict).activeNodeIds.size).toBe(0);

    const blastArgConflict = fromWoodsMapBlastOverlay(
      {
        provenance: snakeConflict,
        focus: [['Billing::Invoice', 'model']],
        affected: []
      },
      [],
      cert
    );
    expect(resolveBlastOverlay(baseSlice, blastArgConflict).binding.bound).toBe(false);

    const blastExactMulti = fromWoodsMapBlastOverlay(
      {
        snapshotBinding: cert,
        snapshot_binding: snakeCert,
        focus: [['Billing::Invoice', 'model']],
        affected: []
      },
      [],
      cert
    );
    expect(resolveBlastOverlay(baseSlice, blastExactMulti).binding.bound).toBe(true);

    // Timeline: contradictory camel/snake and explicit arg + provenance fail closed; identical multi-container binds
    const timelineCamelSnakeConflict = fromWoodsMapTimelineOverlay({
      snapshotBinding: cert,
      snapshot_binding: snakeConflict,
      commits: [{ sha: 'abcdef1', date: '2026-12-01', message: 'touch', units: [['Billing::Invoice', 'model']] }]
    });
    expect(resolveTimelineWindow(baseSlice, timelineCamelSnakeConflict, 0, 0).binding.bound).toBe(false);
    expect(resolveTimelineWindow(baseSlice, timelineCamelSnakeConflict, 0, 0).drawnCount).toBe(0);

    const timelineArgConflict = fromWoodsMapTimelineOverlay(
      {
        provenance: { snapshot_binding: snakeConflict },
        commits: [{ sha: 'abcdef1', date: '2026-12-01', message: 'touch', units: [['Billing::Invoice', 'model']] }]
      },
      cert
    );
    expect(resolveTimelineWindow(baseSlice, timelineArgConflict, 0, 0).binding.bound).toBe(false);

    const timelineExactMulti = fromWoodsMapTimelineOverlay(
      {
        snapshotBinding: cert,
        snapshot_binding: snakeCert,
        commits: [{ sha: 'abcdef1', date: '2026-12-01', message: 'touch', units: [['Billing::Invoice', 'model']] }]
      },
      cert
    );
    const rTimelineExact = resolveTimelineWindow(baseSlice, timelineExactMulti, 0, 0);
    expect(rTimelineExact.binding.bound).toBe(true);
    expect(rTimelineExact.drawnCount).toBe(1);

    // fromWoodsExport: contradictory camel/snake fails closed; identical multi-container binds
    const exportConflict = fromWoodsExport({
      generation: cert.generation,
      snapshotBinding: cert,
      snapshot_binding: snakeConflict,
      units: [{ identifier: 'Billing::Invoice', type: 'model', domain_cluster: 'Billing' }],
      edges: []
    });
    expect(verifySnapshotBinding(new GraphIndex(exportConflict).sliceFull(), cert).bound).toBe(false);

    const exportExact = fromWoodsExport({
      generation: cert.generation,
      snapshotBinding: cert,
      snapshot_binding: snakeCert,
      units: [{ identifier: 'Billing::Invoice', type: 'model', domain_cluster: 'Billing' }],
      edges: []
    });
    expect(verifySnapshotBinding(new GraphIndex(exportExact).sliceFull(), cert).bound).toBe(true);

    // fromWoodsPublishedGraph: contradictory explicit arg vs manifest, manifest camel vs snake, flat vs nested; exact positive & legacy unbound
    const depGraph = {
      nodes: { FieldStation: { type: 'model', file_path: 'app/models/field_station.rb' } },
      edges: {}
    };
    const pubArgConflict = fromWoodsPublishedGraph({
      dependencyGraph: depGraph,
      snapshotBinding: conflict,
      manifest: { generation: cert.generation, snapshot_binding: snakeCert }
    });
    expect(verifySnapshotBinding(new GraphIndex(pubArgConflict).sliceFull(), cert).bound).toBe(false);

    const pubManifestConflict = fromWoodsPublishedGraph({
      dependencyGraph: depGraph,
      manifest: {
        generation: cert.generation,
        snapshotBinding: cert,
        snapshot_binding: snakeConflict
      }
    });
    expect(verifySnapshotBinding(new GraphIndex(pubManifestConflict).sliceFull(), cert).bound).toBe(false);

    const pubFlatNestedConflict = fromWoodsPublishedGraph({
      dependencyGraph: depGraph,
      manifest: {
        generation: cert.generation,
        repository: 'other/repo',
        snapshot_binding: snakeCert
      }
    });
    expect(verifySnapshotBinding(new GraphIndex(pubFlatNestedConflict).sliceFull(), cert).bound).toBe(false);

    const pubExact = fromWoodsPublishedGraph({
      dependencyGraph: depGraph,
      snapshotBinding: cert,
      manifest: {
        generation: cert.generation,
        git_sha: cert.revision,
        snapshotBinding: cert,
        snapshot_binding: snakeCert
      }
    });
    expect(verifySnapshotBinding(new GraphIndex(pubExact).sliceFull(), cert).bound).toBe(true);

    const pubLegacy = fromWoodsPublishedGraph({
      dependencyGraph: depGraph,
      manifest: { generation: cert.generation, git_sha: cert.revision }
    });
    expect(pubLegacy.meta?.snapshotBinding).toBeUndefined();

    // fromWoodsMapNeighbourhood: contradictory nested containers and provenance.git_sha vs nested revision fail closed; exact positive & legacy unbound
    const idA = canopyNodeId('FieldStation', 'model', WOODS_MAP_ID_OPTIONS);
    const nbNestedConflict = fromWoodsMapNeighbourhood({
      schema_version: 1,
      query: { centre: 'FieldStation', type: 'model' },
      provenance: {
        generation: cert.generation,
        snapshotBinding: cert,
        snapshot_binding: snakeConflict
      },
      elements: {
        nodes: [{ data: { id: idA, identifier: 'FieldStation', type: 'model' } }],
        edges: []
      }
    });
    expect(verifySnapshotBinding(nbNestedConflict, cert).bound).toBe(false);

    const nbShaConflict = fromWoodsMapNeighbourhood({
      schema_version: 1,
      query: { centre: 'FieldStation', type: 'model' },
      provenance: {
        generation: cert.generation,
        git_sha: '0000000000000000000000000000000000000000',
        snapshot_binding: snakeCert
      },
      elements: {
        nodes: [{ data: { id: idA, identifier: 'FieldStation', type: 'model' } }],
        edges: []
      }
    });
    expect(verifySnapshotBinding(nbShaConflict, cert).bound).toBe(false);

    const nbExact = fromWoodsMapNeighbourhood({
      schema_version: 1,
      query: { centre: 'FieldStation', type: 'model' },
      provenance: {
        generation: cert.generation,
        git_sha: cert.revision,
        snapshotBinding: cert,
        snapshot_binding: snakeCert
      },
      elements: {
        nodes: [{ data: { id: idA, identifier: 'FieldStation', type: 'model' } }],
        edges: []
      }
    });
    expect(verifySnapshotBinding(nbExact, cert).bound).toBe(true);

    const nbLegacy = fromWoodsMapNeighbourhood({
      schema_version: 1,
      query: { centre: 'FieldStation', type: 'model' },
      provenance: { generation: cert.generation, git_sha: cert.revision },
      elements: {
        nodes: [{ data: { id: idA, identifier: 'FieldStation', type: 'model' } }],
        edges: []
      }
    });
    expect(nbLegacy.snapshotBinding).toBeUndefined();
  });
});
