import { createHash } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import {
  applyDiff,
  buildConfluentHubBuses,
  canopyEdgeId,
  canopyNodeId,
  computeDiffScorecard,
  createDiffDraft,
  createWoodsMapDataProvider,
  describeDiffOperation,
  draftAddEdge,
  draftAddNode,
  draftAddNote,
  draftCanRedo,
  draftCanUndo,
  draftDeleteOp,
  draftMoveNode,
  draftRedo,
  draftRemoveEdge,
  draftRemoveNode,
  draftReset,
  draftRewireEdge,
  draftSetMeta,
  draftToDiff,
  draftUndo,
  draftUpdateNode,
  evaluateFlow,
  fromWoodsExport,
  fromWoodsMapBlastOverlay,
  fromWoodsMapFlowOverlay,
  fromWoodsMapNeighbourhood,
  fromWoodsMapTimelineOverlay,
  fromWoodsPublishedGraph,
  GraphIndex,
  layoutFlowLanes,
  layoutFlowSequence,
  layoutStateMachine,
  mermaidNodeId,
  placeEdgeLabelsDeterministically,
  resolveBlastOverlay,
  resolveFlowOverlay,
  resolveKindStyle,
  resolveTimelineWindow,
  sanitizeMermaidId,
  toMarkdown,
  toMermaid,
  toMermaidSequence,
  toMermaidState,
  validateDiff,
  validateGraph,
  validateSlice,
  verifyDiff,
  WOODS_MAP_ID_OPTIONS,
  WoodsMapSnapshotExpiredError,
  woodsMapUnitUrl,
  type ArchDiffV1,
  type ArchFlow,
  type ArchGraphV1,
  type ArchStateMachine
} from '../src/core/index.ts';

function nodeCryptoSha256(s: string): string {
  return createHash('sha256').update(s).digest('hex');
}

describe('Identity Parity & Preset Safety', () => {
  it('matches Ruby plain to_json AND optional ActiveSupport HTML-escaped to_json', () => {
    const plain = `n_${nodeCryptoSha256('["A<B>&C","model"]')}`;
    expect(canopyNodeId('A<B>&C', 'model')).toBe(plain);

    const activeSupport = `n_${nodeCryptoSha256('["A\\u003cB\\u003e\\u0026C","model"]')}`;
    expect(canopyNodeId('A<B>&C', 'model', { escapeHtmlEntities: true })).toBe(activeSupport);

    expect(canopyNodeId('Reading', 'model')).not.toBe(canopyNodeId('Reading', 'controller'));

    const expectedMmd = `n_${nodeCryptoSha256(JSON.stringify(['model', 'Telemetry::Reading'])).slice(0, 16)}`;
    expect(mermaidNodeId('Telemetry::Reading', 'model')).toBe(expectedMmd);
  });

  it('guards against Mermaid reserved keywords and Object prototype kind names', () => {
    expect(sanitizeMermaidId('end')).not.toBe('end');
    expect(sanitizeMermaidId('subgraph')).not.toBe('subgraph');
    const ctorStyle = resolveKindStyle('rails-woods', 'constructor');
    expect(ctorStyle.id).toBe('domain');
  });
});

describe('Hardened Validation, Diff Application & Verification', () => {
  const nIngest = canopyNodeId('Sensors::Ingest', 'service');
  const nReading = canopyNodeId('Telemetry::Reading', 'model');
  const nVault = canopyNodeId('Archive::Vault', 'service');
  const nEvent = canopyNodeId('Telemetry::ReadingLoggedEvent', 'queue');
  const eIngestReading = canopyEdgeId(['Sensors::Ingest', 'service'], 'call', ['Telemetry::Reading', 'model']);
  const eReadingVault = canopyEdgeId(['Telemetry::Reading', 'model'], 'callback', ['Archive::Vault', 'service']);

  const baseGraph: ArchGraphV1 = {
    schemaVersion: 'arch.graph.v1',
    generation: 'gen_001',
    preset: 'rails-woods',
    meta: { title: 'Field-Station Monolith' },
    nodes: [
      { id: nIngest, identifier: 'Sensors::Ingest', type: 'service', layer: 'service', memberships: { domainCluster: 'Sensors', package: 'packs/sensors', namespace: 'Sensors' } },
      { id: nReading, identifier: 'Telemetry::Reading', type: 'model', layer: 'model / tx', memberships: { domainCluster: 'Telemetry', package: 'packs/telemetry', namespace: 'Telemetry' } },
      { id: nVault, identifier: 'Archive::Vault', type: 'service', layer: 'external', memberships: { domainCluster: 'Archive', package: 'packs/archive', namespace: 'Archive' } }
    ],
    edges: [
      { id: eIngestReading, source: nIngest, target: nReading, via: 'call', async: false, evidence: 'static' },
      { id: eReadingVault, source: nReading, target: nVault, via: 'callback', async: false, evidence: 'static' }
    ]
  };

  it('never throws on malformed inputs and validates flow cycles & state machine transitions', () => {
    expect(validateDiff({ schemaVersion: 'arch.diff.v1', baseGeneration: 'g', title: 't', author: { type: 'agent' }, operations: [{ opId: '1', op: 'split_node', sourceId: 'x' }] }).valid).toBe(false);
    expect(validateGraph({ schemaVersion: 'arch.graph.v1', generation: 'g', preset: 'rails-woods', nodes: [], edges: [], flows: [{ id: 'f' }] }).valid).toBe(false);

    // Cycle detection in flow spans
    const cyclicGraph: ArchGraphV1 = {
      ...baseGraph,
      flows: [{
        id: 'f1', title: 'Bad cycle', kind: 'scenario',
        spans: [
          { id: 's1', parentId: 's2', order: 1, from: nIngest, to: nReading, kind: 'call', evidence: 'static' },
          { id: 's2', parentId: 's1', order: 1, from: nReading, to: nVault, kind: 'call', evidence: 'static' }
        ]
      }]
    };
    const res = validateGraph(cyclicGraph);
    expect(res.valid).toBe(false);
    expect(res.issues.some((i) => i.message.includes('cycle'))).toBe(true);
  });

  it('prevents reviving removed nodes, blocks patch id/proto hijacking, detects staleBase, and gives distinct generation', () => {
    const diff: ArchDiffV1 = {
      schemaVersion: 'arch.diff.v1',
      baseGeneration: 'gen_STALE',
      title: 'Edge case stress',
      author: { type: 'agent' },
      operations: [
        { opId: 'op1', op: 'remove_node', nodeId: nVault, cascade: 'edges' },
        { opId: 'op2', op: 'update_node', nodeId: nVault, patch: { label: 'Revived' } },
        { opId: 'op3', op: 'rewire_edge', edgeId: eReadingVault, newTarget: nIngest },
        { opId: 'op4', op: 'update_node', nodeId: nReading, patch: { label: 'Safe', id: 'hijacked' } as any }
      ]
    };

    const applied = applyDiff(baseGraph, diff);
    expect(applied.staleBase).toBe(true);
    expect(applied.graph.generation).toContain('gen_001+');
    expect(applied.results[0]?.status).toBe('applied');
    expect(applied.results[1]?.status).toBe('missing'); // cannot revive removed node
    expect(applied.results[2]?.status).toBe('missing'); // cascaded edge cannot be rewired
    expect(applied.graph.nodes.find((n) => n.id === nReading)?.id).toBe(nReading); // id not hijacked!
  });

  it('handles split_node cleanly (rejects ghost targets, cascades unassigned edges) and verifies newAsync-only rewires', () => {
    const badSplit: ArchDiffV1 = {
      schemaVersion: 'arch.diff.v1',
      baseGeneration: 'gen_001',
      title: 'Bad ghost split',
      author: { type: 'agent' },
      operations: [{
        opId: 's1',
        op: 'split_node',
        sourceId: nReading,
        into: [{ id: nEvent, identifier: 'Telemetry::ReadingLoggedEvent', type: 'queue' }],
        edgeAssignment: { [eReadingVault]: { newTarget: 'n_ghost' } }
      }]
    };
    expect(applyDiff(baseGraph, badSplit).results[0]?.status).toBe('conflict');

    // Verify newAsync-only rewire + nonexistent removal rejection
    const proposal: ArchDiffV1 = {
      schemaVersion: 'arch.diff.v1',
      baseGeneration: 'gen_001',
      title: 'Async rewire & bad remove',
      author: { type: 'human' },
      operations: [
        { opId: 'op1', op: 'rewire_edge', edgeId: eReadingVault, newAsync: true },
        { opId: 'op2', op: 'remove_node', nodeId: 'n_never_existed' }
      ]
    };
    const newGraph: ArchGraphV1 = {
      ...baseGraph,
      generation: 'gen_002',
      edges: [baseGraph.edges[0]!, { ...baseGraph.edges[1]!, async: true }]
    };
    const ver = verifyDiff(baseGraph, proposal, newGraph);
    expect(ver.results[0]?.status).toBe('realized');
    expect(ver.results[1]?.status).toBe('unrealized');
  });
});

describe('Slicing, Namespace Hub Pagination, Self-Loops & Exporters', () => {
  it('paginates hub buckets containing :: namespaces and deduplicates self-loops', () => {
    const units: Array<{ identifier: string; type: string; domain_cluster: string; package: string; namespace: string; hub?: boolean }> = [
      { identifier: 'FieldStation', type: 'model', domain_cluster: 'Rangers', package: 'packs/rangers', namespace: 'Rangers::Core', hub: true },
      { identifier: 'Orphan::One', type: 'service', domain_cluster: 'Surveys', package: 'packs/surveys', namespace: 'Surveys::Orphans' }
    ];
    const edges: Array<{ from: string; from_type: string; to: string; to_type: string; via: string }> = [
      // Self-loop on Orphan::One
      { from: 'Orphan::One', from_type: 'service', to: 'Orphan::One', to_type: 'service', via: 'call' }
    ];

    // 50 units inside `Surveys::Plots` namespace pointing to FieldStation
    for (let i = 0; i < 50; i++) {
      const ident = `Surveys::Plots::Member${i}`;
      units.push({ identifier: ident, type: 'model', domain_cluster: 'Surveys', package: 'packs/surveys', namespace: 'Surveys::Plots' });
      edges.push({ from: ident, from_type: 'model', to: 'FieldStation', to_type: 'model', via: 'association' });
    }

    const graph = fromWoodsExport({ generation: 'gen_ns', units, edges });
    const index = new GraphIndex(graph);

    // Self-loop must appear once, with accurate peer counts
    const orphanId = canopyNodeId('Orphan::One', 'service');
    const orphanNb = index.sliceNeighborhood({ nodeId: orphanId });
    expect(orphanNb.edges).toHaveLength(1);
    expect(orphanNb.truncation.omittedNodes).toBe(0);

    // Hub pagination with `Surveys::Plots` namespace (contains `::`)
    const stationId = canopyNodeId('FieldStation', 'model');
    const stationNb = index.sliceNeighborhood({ nodeId: stationId, groupingMode: 'namespace', hubThreshold: 40 });
    const cursor1 = stationNb.nodes.find((n) => n.label === 'Surveys::Plots')?.boundary?.cursor;
    expect(cursor1).toBeDefined();

    const page1 = index.expandHubBucket(cursor1!, 15);
    expect(page1.nodes.length).toBe(16); // FieldStation + 15 peers
    expect(page1.nextCursor).toBeTruthy();

    const page2 = index.expandHubBucket(page1.nextCursor!, 15);
    expect(page2.nodes.length).toBe(16);
    expect(page2.nodes[1]?.id).not.toBe(page1.nodes[1]?.id);

    // findPath returns no_path for missing node even when fromId === toId
    expect(index.findPath({ fromId: 'n_missing', toId: 'n_missing' }).status).toBe('no_path');
  });

  it('sanitizes Markdown injection and Mermaid special characters cleanly', () => {
    const nA = canopyNodeId('Array<Station>#1', 'model');
    const g: ArchGraphV1 = {
      schemaVersion: 'arch.graph.v1',
      generation: 'gen_sec',
      preset: 'rails-woods',
      nodes: [{ id: nA, identifier: 'Array<Station>#1', type: 'model', label: 'Array<Station>#1 `x`' }],
      edges: []
    };
    const mmd = toMermaid(g);
    expect(mmd.ok).toBe(true);
    expect(mmd.mermaid).toContain('&lt;Station&gt;');
    expect(mmd.mermaid).toContain('#35;1');
    expect(mmd.mermaid).not.toContain('`');

    const evilDiff: ArchDiffV1 = {
      schemaVersion: 'arch.diff.v1',
      baseGeneration: 'gen_sec',
      title: 'Title\n<img src=x onerror=alert(1)>',
      author: { type: 'agent' },
      operations: [{ opId: 'op`1', op: 'add_note', targetId: nA, text: 'Row | inject\n![evil](https://x)' }]
    };
    const md = toMarkdown(g, { diff: evilDiff });
    expect(md).not.toContain('<img');
    expect(md).not.toContain('![evil]');
  });

  it('throws on missing generation in WoodsMap neighbourhood adapter and emits unloadedStubs', () => {
    expect(() =>
      fromWoodsMapNeighbourhood({
        schema_version: 1,
        query: { centre: 'Trailhead', type: 'model' },
        elements: { nodes: [], edges: [] }
      })
    ).toThrow(/generation/);

    const idA = canopyNodeId('Trailhead', 'model');
    const slice = fromWoodsMapNeighbourhood({
      schema_version: 1,
      query: { centre: 'Trailhead', type: 'model' },
      provenance: { generation: 'gen_real' },
      elements: {
        nodes: [{ data: { id: idA, identifier: 'Trailhead', type: 'model' } }],
        edges: [{ data: { id: 'e_1', source: idA, target: 'n_external_unloaded', via: 'call' } }]
      }
    });
    expect(validateSlice(slice).valid).toBe(true);
    expect(slice.unloadedStubs).toHaveLength(1);
  });
});

describe('v1.1 Branching Flow Evaluator, Sequence & State Machine Layouts', () => {
  const nCtrl = canopyNodeId('ReadingsController', 'controller');
  const nSvc = canopyNodeId('Sensors::Ingest', 'service');
  const nFeed = canopyNodeId('WeatherFeedAPI', 'external');
  const nReading = canopyNodeId('Telemetry::Reading', 'model');
  const nJobA = canopyNodeId('NotifyRangerJob', 'job');
  const nJobB = canopyNodeId('IndexHabitatJob', 'job');
  const nRelay = canopyNodeId('RadioRelayAPI', 'external');
  const nVault = canopyNodeId('Archive::Vault', 'service');

  const flow: ArchFlow = {
    id: 'flow:reading-ingest',
    title: 'Sensor Reading → Fan-Out',
    kind: 'scenario',
    trigger: 'POST /stations/:id/readings',
    scenarios: [
      { id: 'anomaly', label: 'anomaly?=true (fork)', conditions: { 'anomaly?': true } },
      { id: 'normal', label: 'anomaly?=false (skip B)', conditions: { 'anomaly?': false } }
    ],
    spans: [
      { id: 'sp1', parentId: null, order: 1, from: nCtrl, to: nSvc, kind: 'call', label: 'ingest(batch)', evidence: 'static' },
      { id: 'sp2', parentId: 'sp1', order: 1, from: nSvc, to: nFeed, kind: 'external', label: 'GET /forecast', evidence: 'static' },
      { id: 'sp3', parentId: 'sp1', order: 2, boundary: 'transaction', from: nSvc, to: nReading, kind: 'call', label: 'save! COMMIT', evidence: 'static' },
      { id: 'sp4a', parentId: 'sp3', order: 1, fragment: 'par', triggerPhase: 'after_commit', from: nReading, to: nJobA, kind: 'enqueue', branch: 'alert', evidence: 'static' },
      { id: 'sp4b', parentId: 'sp3', order: 2, fragment: 'opt', condition: 'anomaly?', triggerPhase: 'after_commit', from: nReading, to: nJobB, kind: 'enqueue', branch: 'archive', evidence: 'inferred' },
      { id: 'sp5a', parentId: null, links: ['sp4a'], order: 1, from: nJobA, to: nRelay, kind: 'external', label: 'POST /alert', branch: 'alert', repeat: { kind: 'retry', max: 3 }, evidence: 'static' },
      { id: 'sp5b', parentId: null, links: ['sp4b'], order: 2, from: nJobB, to: nVault, kind: 'call', label: 'store_sample', branch: 'archive', evidence: 'inferred' }
    ]
  };

  const sm: ArchStateMachine = {
    id: 'sm:reading',
    ownerId: nReading,
    field: 'state',
    initial: 'raw',
    values: ['raw', 'verified', 'archived', 'discarded'],
    transitionsKnown: true,
    transitions: [
      { from: 'raw', to: 'verified', event: 'verify!', guards: ['valid_range?'] },
      { from: 'verified', to: 'archived', event: 'archive!', sideEffects: ['IndexHabitatJob'] },
      { from: ['raw', 'verified'], to: 'discarded', event: 'discard!' }
    ]
  };

  const graph: ArchGraphV1 = {
    schemaVersion: 'arch.graph.v1',
    generation: 'gen_flow',
    preset: 'rails-woods',
    nodes: [
      { id: nCtrl, identifier: 'ReadingsController', type: 'controller', label: 'ReadingsCtrl' },
      { id: nSvc, identifier: 'Sensors::Ingest', type: 'service', label: 'IngestSvc' },
      { id: nFeed, identifier: 'WeatherFeedAPI', type: 'external', label: 'Weather API' },
      { id: nReading, identifier: 'Telemetry::Reading', type: 'model', label: 'Reading' },
      { id: nJobA, identifier: 'NotifyRangerJob', type: 'job', label: 'AlertJob' },
      { id: nJobB, identifier: 'IndexHabitatJob', type: 'job', label: 'ArchiveJob' },
      { id: nRelay, identifier: 'RadioRelayAPI', type: 'external', label: 'RadioRelay' },
      { id: nVault, identifier: 'Archive::Vault', type: 'service', layer: 'external', label: 'Archive' }
    ],
    edges: [],
    flows: [flow],
    states: [sm]
  };

  it('keeps sync calls sequential, forks after_commit, and cascades conditional skips down async links', () => {
    expect(validateGraph(graph).valid).toBe(true);

    const anomaly = evaluateFlow(flow, 'anomaly');
    expect(anomaly.waves.length).toBe(5);
    expect(anomaly.waves[1]?.spans.map((s) => s.id)).toEqual(['sp2']); // sync WeatherFeed BEFORE Reading
    expect(anomaly.waves[2]?.hasTransactionBoundary).toBe(true);
    expect(anomaly.waves[3]?.isFork).toBe(true);
    expect(anomaly.waves[3]?.spans.map((s) => s.id)).toEqual(['sp4a', 'sp4b']);
    expect(anomaly.skippedSpanIds.size).toBe(0);

    const normal = evaluateFlow(flow, 'normal');
    expect(normal.skippedSpanIds.has('sp4b')).toBe(true);
    expect(normal.skippedSpanIds.has('sp5b')).toBe(true); // cascaded through links[]!
    expect(normal.skippedSpanIds.has('sp5a')).toBe(false);

    const lanes = layoutFlowLanes(anomaly, graph);
    expect(lanes.lanes.length).toBe(5);
    expect(lanes.forks).toHaveLength(1);

    const seq = layoutFlowSequence(anomaly, graph);
    expect(seq.actors.length).toBe(8);
    expect(seq.messages.length).toBe(7);

    const stateLay = layoutStateMachine(sm, graph);
    expect(stateLay.states.length).toBe(4);
    expect(stateLay.transitions.length).toBe(4); // raw->verified, verified->archived, raw->discarded, verified->discarded

    expect(toMermaidSequence(flow, graph).mermaid).toContain('sequenceDiagram');
    expect(toMermaidState(sm).mermaid).toContain('stateDiagram-v2');
  });
});

describe('v1.2 DiffDraft interactive authoring + undo/redo', () => {
  it('authors valid arch.diff.v1 proposals with undo/redo, deleteOp, and verifyDiff round-trip', () => {
    const base = fromWoodsExport({
      generation: 'gen_edit_1',
      units: [
        { identifier: 'Telemetry::Reading', type: 'model', domain_cluster: 'Telemetry' },
        { identifier: 'Archive::Vault', type: 'service', domain_cluster: 'Archive' }
      ],
      edges: [
        { from: 'Telemetry::Reading', from_type: 'model', to: 'Archive::Vault', to_type: 'service', via: 'callback' }
      ]
    });

    const readingId = canopyNodeId('Telemetry::Reading', 'model');
    let draft = createDiffDraft(base);
    draft = draftSetMeta(draft, { title: 'Introduce BatchFlusher' });
    expect(draftCanUndo(draft)).toBe(false);

    const added = draftAddNode(draft, {
      identifier: 'Telemetry::BatchFlusher',
      type: 'job',
      memberships: { domainCluster: 'Telemetry' },
      rationale: 'Async batch delivery worker'
    });
    draft = added.draft;
    expect(draftCanUndo(draft)).toBe(true);

    const applied1 = applyDiff(base, draftToDiff(draft));
    expect(applied1.hasConflicts).toBe(false);

    const edgeAdded = draftAddEdge(draft, applied1.graph, {
      source: readingId,
      target: added.nodeId,
      via: 'enqueue',
      async: true,
      rationale: 'Enqueue batch flush after commit'
    });
    draft = edgeAdded.draft;

    const updated = draftUpdateNode(draft, { nodeId: readingId, patch: { label: 'Reading (v2)' } });
    draft = updated.draft;

    const moved = draftMoveNode(draft, {
      nodeId: added.nodeId,
      groupingMode: 'domainCluster',
      newParentGroup: 'Alerts',
      expect: { parentGroup: 'Telemetry' }
    });
    draft = moved.draft;

    const noted = draftAddNote(draft, { targetId: readingId, text: 'Keep TX short' });
    draft = noted.draft;

    expect(draft.operations).toHaveLength(5);
    const diff = draftToDiff(draft);
    expect(validateDiff(diff).valid).toBe(true);
    expect(applyDiff(base, diff).hasConflicts).toBe(false);

    // Undo / Redo round-trip
    draft = draftUndo(draft);
    expect(draft.operations).toHaveLength(4);
    expect(draftCanRedo(draft)).toBe(true);
    draft = draftRedo(draft);
    expect(draft.operations).toHaveLength(5);

    // Delete single op + describe helper
    const firstDesc = describeDiffOperation(draft.operations[0]!);
    expect(firstDesc.badge).toBe('+ NODE');
    draft = draftDeleteOp(draft, noted.opId);
    expect(draft.operations).toHaveLength(4);

    // Reset pushes history so undo recovers it
    draft = draftReset(draft);
    expect(draft.operations).toHaveLength(0);
    draft = draftUndo(draft);
    expect(draft.operations).toHaveLength(4);
  });
});

describe('Ruby 4.0 + ActiveSupport WoodsMap::GraphElements parity & live integration', () => {
  // Golden hashes generated directly via Ruby 4.0.10 + ActiveSupport::JSON (`identity.to_json`)
  const ACTIVESUPPORT_NODE_GOLDENS: Array<[string, string, string]> = [
    ['FieldStation', 'model', 'n_9260748436d8a9cd868b8cb36d614ad1588a34552510f87036e77bc46a1c81d3'],
    ['Telemetry::Reading', 'model', 'n_0066e211c68998d49ea7769b3d372a4dc1dda993c2328cc2c00f8d6b974fd371'],
    ['Route<GET>/stations&active=1', 'route', 'n_e5b61c695068f5647733b8206bbc29b8a1c8178d0025f23351157df80ac0c30e'],
    ['Café::Módulo', 'service', 'n_7eb9224bc59c620eeaab95798323655346e0366356947983c7ee4a027f3dd57e'],
    ['Line\u2028Sep\u2029End', 'controller', 'n_2dbe9df2b9a53ccbaa83a1bc4ceea6a8425266188302aa5661873673fe942687']
  ];

  const ACTIVESUPPORT_EDGE_GOLDENS: Array<[[string, string], string, [string, string], string]> = [
    [
      ['FieldStation', 'model'],
      'association',
      ['Telemetry::Reading', 'model'],
      'e_e0981e694870b89b84fcfc50349d4122b590682e23fd71fc2963c5bdb8d6860c'
    ],
    [
      ['Route<GET>/stations&active=1', 'route'],
      'call',
      ['StationsController', 'controller'],
      'e_b8e7195c46638068fea34d0215ab01e52f7376387f7147a3dd85d609d32e7fca'
    ]
  ];

  it('matches Ruby ActiveSupport WoodsMap::GraphElements node & edge SHA-256 IDs byte-for-byte', () => {
    for (const [ident, type, expected] of ACTIVESUPPORT_NODE_GOLDENS) {
      expect(canopyNodeId(ident, type, WOODS_MAP_ID_OPTIONS)).toBe(expected);
    }
    for (const [from, via, to, expected] of ACTIVESUPPORT_EDGE_GOLDENS) {
      expect(canopyEdgeId(from, via, to, WOODS_MAP_ID_OPTIONS)).toBe(expected);
    }
  });

  it('ingests real WoodsMap::NeighbourhoodResponse (integer generation, Array boundaries, via_label, through)', () => {
    const stationId = canopyNodeId('FieldStation', 'model', WOODS_MAP_ID_OPTIONS);
    const readingId = canopyNodeId('Telemetry::Reading', 'model', WOODS_MAP_ID_OPTIONS);
    const edgeId = canopyEdgeId(['FieldStation', 'model'], 'association', ['Telemetry::Reading', 'model'], WOODS_MAP_ID_OPTIONS);

    const slice = fromWoodsMapNeighbourhood({
      schema_version: 1,
      query: { centre: 'FieldStation', type: 'model', depth: 1, direction: 'both', node_limit: 300, edge_limit: 1000 },
      provenance: { generation: 11, extracted_at: '2026-12-04T19:29:52Z' },
      elements: {
        nodes: [
          { data: { id: stationId, identifier: 'FieldStation', type: 'model', label: 'FieldStation', hub: true, cycle: false } },
          { data: { id: readingId, identifier: 'Telemetry::Reading', type: 'model', label: 'Reading', hub: false, cycle: true } }
        ],
        edges: [
          { data: { id: edgeId, source: stationId, target: readingId, via: 'association', via_label: 'has_many', through: 'sensors', cross_database: true } }
        ]
      },
      truncation: {
        truncated: true,
        total_nodes: 45,
        total_edges: 90,
        omitted_nodes: 43,
        omitted_edges: 89,
        boundaries: [
          { node_id: stationId, hidden_edges: 89, hidden_nodes: 43 }
        ]
      }
    });

    expect(validateSlice(slice).valid).toBe(true);
    expect(slice.generation).toBe('11');
    expect(slice.focusNodeId).toBe(stationId);
    const stationNode = slice.nodes.find((n) => n.id === stationId)!;
    expect(stationNode.boundary?.omittedNodes).toBe(43);
    expect(stationNode.boundary?.omittedEdges).toBe(89);
    expect(slice.edges[0]?.label).toBe('has_many (via sensors, cross-db)');
  });

  it('ingests real Woods::PublishedIndex dependency_graph.json + variants[] + graph_analysis.json', () => {
    const graph = fromWoodsPublishedGraph({
      dependencyGraph: {
        nodes: {
          'Woods::Builder': { type: 'ruby_class', file_path: 'lib/woods/builder.rb', namespace: 'Woods' },
          'Woods::Extractors::ModelExtractor': { type: 'ruby_class', file_path: 'lib/woods/extractors/model_extractor.rb', namespace: 'Woods::Extractors' },
          reports: { type: 'database_view', file_path: 'db/views/reports_v01.sql', namespace: null }
        },
        variants: [
          {
            identifier: 'reports',
            type: 'factory',
            file_path: 'spec/factories/reports.rb',
            namespace: null,
            edges: [{ target: 'Woods::Builder', via: 'reference', type: 'ruby_class' }]
          }
        ],
        edges: {
          'Woods::Builder': [{ target: 'Woods::Extractors::ModelExtractor', via: 'method_call' }]
        },
        pagerank: { 'Woods::Builder': 0.42 }
      },
      graphAnalysis: {
        hubs: [{ identifier: 'Woods::Builder', type: 'ruby_class', dependents: ['a', 'b'] }],
        cycles: [['Woods::Builder']],
        domain_clusters: [{ name: 'Extractors', members: ['Woods::Extractors::ModelExtractor'] }]
      },
      manifest: { generation: 3, extracted_at: '2026-12-04T19:29:52Z' },
      title: 'Woods Self-Map'
    });

    expect(validateGraph(graph).valid).toBe(true);
    expect(graph.generation).toBe('3');
    expect(graph.nodes).toHaveLength(4); // includes multi-type variant `reports` (factory)
    expect(graph.edges).toHaveLength(2);
    const builder = graph.nodes.find((n) => n.identifier === 'Woods::Builder')!;
    expect(builder.metrics?.hub).toBe(true);
    expect(builder.metrics?.pagerank).toBe(0.42);
    const extractor = graph.nodes.find((n) => n.identifier === 'Woods::Extractors::ModelExtractor')!;
    expect(extractor.memberships?.domainCluster).toBe('Extractors');
  });

  it('WoodsMapDataProvider wires /search/palette, /graph/neighbourhood, and detects snapshot drift', async () => {
    const stationId = canopyNodeId('FieldStation', 'model', WOODS_MAP_ID_OPTIONS);
    let serverGen = 7;
    const calls: string[] = [];

    const mockFetch = (async (url: string) => {
      calls.push(url);
      if (url.includes('/search/palette')) {
        return new Response(
          JSON.stringify({
            query: 'FieldStation',
            generation: serverGen,
            complete: true,
            groups: [
              { name: 'units', total: 1, items: [{ identifier: 'FieldStation', label: 'FieldStation', type: 'model', detail: 'model, app/models/field_station.rb' }] }
            ]
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } }
        );
      }
      if (url.includes('/graph/neighbourhood')) {
        return new Response(
          JSON.stringify({
            schema_version: 1,
            query: { centre: 'FieldStation', type: 'model', depth: 1, direction: 'both' },
            provenance: { generation: serverGen },
            elements: {
              nodes: [{ data: { id: stationId, identifier: 'FieldStation', type: 'model', label: 'FieldStation' } }],
              edges: []
            },
            truncation: { truncated: false, total_nodes: 1, total_edges: 0, omitted_nodes: 0, omitted_edges: 0, boundaries: [] }
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } }
        );
      }
      return new Response('Not found', { status: 404 });
    }) as unknown as typeof fetch;

    let expiredErr: WoodsMapSnapshotExpiredError | null = null;
    const provider = createWoodsMapDataProvider({
      baseUrl: '/woods_map',
      fetchImpl: mockFetch,
      onSnapshotExpired: (e) => { expiredErr = e; }
    });

    const hits = await provider.search({ generation: '7', query: 'FieldStation' });
    expect(hits).toHaveLength(1);
    expect(hits[0]?.id).toBe(stationId);

    const slice = await provider.loadNeighborhood({ generation: '7', nodeId: stationId });
    expect(slice.generation).toBe('7');
    expect(slice.focusNodeId).toBe(stationId);
    expect(woodsMapUnitUrl('/woods_map', 'model', 'Telemetry::Reading')).toBe('/woods_map/units/model/Telemetry::Reading');

    // Simulate a publish advancing generation 7 -> 8 between clicks
    serverGen = 8;
    await expect(provider.loadNeighborhood({ generation: '7', nodeId: stationId })).rejects.toThrow(WoodsMapSnapshotExpiredError);
    expect(expiredErr).toBeInstanceOf(WoodsMapSnapshotExpiredError);
    expect(calls.some((u) => u.includes('/graph/neighbourhood?'))).toBe(true);
  });
});

describe('Deterministic zero-overlap edge-label placement', () => {
  it('places 13 fan-in hub edges (Ollama-style) with 0 card overlaps, 0 label-label overlaps, and identical output across input orders', () => {
    const hub = { id: 'hub', x: 380, y: 480, width: 180, height: 76 };
    const peers = Array.from({ length: 13 }, (_, i) => ({
      id: `peer_${String(i).padStart(2, '0')}`,
      x: 20,
      y: 20 + i * 108,
      width: 180,
      height: 76
    }));
    const nodes = [hub, ...peers];
    const edges = peers.map((p, i) => ({
      id: `edge_${String(i).padStart(2, '0')}`,
      source: p.id,
      target: hub.id,
      points: [
        { x: p.x + p.width, y: p.y + 38 },
        { x: 250 + i * 8, y: p.y + 38 },
        { x: 250 + i * 8, y: hub.y + 38 },
        { x: hub.x, y: hub.y + 38 }
      ],
      labelWidth: i === 6 ? 76 : 64,
      labelHeight: 16
    }));

    const placedA = placeEdgeLabelsDeterministically(nodes, edges);
    // Reversed input order MUST yield bit-for-bit identical coordinates (100% deterministic!)
    const placedB = placeEdgeLabelsDeterministically([...nodes].reverse(), [...edges].reverse());

    expect(placedA.size).toBe(13);
    const visible = [...placedA.values()].filter((p) => p.visible);
    // Tight 50px corridor vs 64-76px pills: wire-aware placer suppresses any pill that would cross an unrelated wire!
    expect(visible.length).toBeGreaterThanOrEqual(8);

    for (const [id, a] of placedA) {
      expect(placedB.get(id)).toEqual(a);
    }

    // Assert ZERO card overlaps, ZERO label-label overlaps, and ZERO unrelated vertical-wire crossings
    for (let i = 0; i < visible.length; i++) {
      const a = visible[i]!;
      for (const n of nodes) {
        const hitCard =
          a.x - a.width / 2 < n.x + n.width &&
          a.x + a.width / 2 > n.x &&
          a.y - a.height / 2 < n.y + n.height &&
          a.y + a.height / 2 > n.y;
        expect(hitCard).toBe(false);
      }
      for (let j = i + 1; j < visible.length; j++) {
        const b = visible[j]!;
        const hitLabel =
          a.x - a.width / 2 < b.x + b.width / 2 &&
          a.x + a.width / 2 > b.x - b.width / 2 &&
          a.y - a.height / 2 < b.y + b.height / 2 &&
          a.y + a.height / 2 > b.y - b.height / 2;
        expect(hitLabel).toBe(false);
      }
      for (const e of edges) {
        if (e.id === a.id) continue;
        // Check vertical wire leg of unrelated edge
        const vx = e.points[1]!.x;
        const vyMin = Math.min(e.points[1]!.y, e.points[2]!.y);
        const vyMax = Math.max(e.points[1]!.y, e.points[2]!.y);
        const hitsWire =
          vx >= a.x - a.width / 2 &&
          vx <= a.x + a.width / 2 &&
          vyMax >= a.y - a.height / 2 &&
          vyMin <= a.y + a.height / 2;
        expect(hitsWire).toBe(false);
      }
    }
  });

  it('strictly avoids placing visible labels across unrelated vertical wires', () => {
    const nodes = [
      { id: 'a', x: 0, y: 0, width: 140, height: 60 },
      { id: 'b', x: 340, y: 0, width: 140, height: 60 },
      { id: 'c', x: 180, y: -120, width: 100, height: 50 },
      { id: 'd', x: 180, y: 140, width: 100, height: 50 }
    ];
    const edges = [
      {
        id: 'e_horiz',
        source: 'a',
        target: 'b',
        points: [{ x: 140, y: 30 }, { x: 340, y: 30 }],
        labelWidth: 64,
        labelHeight: 16
      },
      {
        id: 'e_vert',
        source: 'c',
        target: 'd',
        points: [{ x: 240, y: -70 }, { x: 240, y: 140 }],
        labelWidth: 50,
        labelHeight: 16
      }
    ];
    const placed = placeEdgeLabelsDeterministically(nodes, edges);
    const hPos = placed.get('e_horiz')!;
    expect(hPos.visible).toBe(true);
    // Must shift away from the vertical wire at x=240 instead of blanketing it!
    const crossesVerticalWire = hPos.x - hPos.width / 2 <= 240 && hPos.x + hPos.width / 2 >= 240;
    expect(crossesVerticalWire).toBe(false);
  });

  it('consolidates >= 4 identical leaf-to-hub edges into a confluent bus while keeping atypical & proposed edges separate', () => {
    const hub = { id: 'ollama', x: 380, y: 400, width: 180, height: 76 };
    const peers = Array.from({ length: 14 }, (_, i) => ({
      id: `peer_${String(i).padStart(2, '0')}`,
      x: 20,
      y: 20 + i * 90,
      width: 180,
      height: 70
    }));
    const edges = [
      ...peers.slice(0, 12).map((p, i) => ({
        id: `e_ref_${i}`,
        source: p.id,
        target: hub.id,
        via: 'reference',
        async: false,
        status: 'existing'
      })),
      {
        id: 'e_method',
        source: peers[12]!.id,
        target: hub.id,
        via: 'method_call',
        async: false,
        status: 'existing'
      },
      {
        id: 'e_prop',
        source: peers[13]!.id,
        target: hub.id,
        via: 'reference',
        async: false,
        status: 'proposed'
      }
    ];

    const { buses, consumedEdgeIds } = buildConfluentHubBuses([hub, ...peers], edges);
    expect(buses).toHaveLength(1);
    expect(buses[0]!.label).toBe('reference ×12');
    expect(buses[0]!.memberEdgeIds).toHaveLength(12);
    expect(consumedEdgeIds.has('e_method')).toBe(false);
    expect(consumedEdgeIds.has('e_prop')).toBe(false);
  });

  it('retains diff-incident units and proposed/removed edges when slicing a capped container', () => {
    const units = [
      { identifier: 'Telemetry::Reading', type: 'model', domain_cluster: 'Telemetry' },
      { identifier: 'Archive::Vault', type: 'service', domain_cluster: 'Archive' },
      ...Array.from({ length: 30 }, (_, i) => ({
        identifier: `Telemetry::HotUnit${i}`,
        type: 'service',
        domain_cluster: 'Telemetry'
      }))
    ];
    // Make HotUnit0..29 higher degree than Telemetry::Reading so a naive top-N cap would evict Telemetry::Reading
    const edges = [
      { from: 'Telemetry::Reading', from_type: 'model', to: 'Archive::Vault', to_type: 'service', via: 'callback' },
      ...Array.from({ length: 28 }, (_, i) => ({
        from: `Telemetry::HotUnit${i}`,
        from_type: 'service',
        to: `Telemetry::HotUnit${i + 1}`,
        to_type: 'service',
        via: 'call'
      }))
    ];
    const base = fromWoodsExport({ generation: 'g1', title: 'Test', units, edges });
    const readingId = canopyNodeId('Telemetry::Reading', 'model');
    const vaultId = canopyNodeId('Archive::Vault', 'service');
    const evId = canopyNodeId('Telemetry::ReadingLoggedEvent', 'queue');
    const oldEdgeId = canopyEdgeId(['Telemetry::Reading', 'model'], 'callback', ['Archive::Vault', 'service']);
    const applied = applyDiff(base, {
      schemaVersion: 'arch.diff.v1',
      baseGeneration: 'g1',
      title: 'Event diff',
      author: { type: 'human', name: 'test' },
      operations: [
        { opId: 'o1', op: 'add_node', node: { id: evId, identifier: 'Telemetry::ReadingLoggedEvent', type: 'queue', memberships: { domainCluster: 'Telemetry' } } },
        { opId: 'o2', op: 'rewire_edge', edgeId: oldEdgeId, expect: { source: readingId, target: vaultId }, newTarget: evId, newVia: 'enqueue', newAsync: true }
      ]
    });
    const idx = new GraphIndex(applied.graph);
    const slice = idx.sliceContainer({ groupingMode: 'domainCluster', containerName: 'Telemetry', maxNodes: 10 });
    expect(slice.nodes.some((n) => n.id === readingId)).toBe(true);
    expect(slice.nodes.some((n) => n.id === evId && n.status === 'proposed')).toBe(true);
    expect(slice.edges.some((e) => e.status === 'proposed' && e.source === readingId && e.target === evId)).toBe(true);
    expect(slice.edges.some((e) => e.status === 'removed' && e.source === readingId)).toBe(true);

    // Diff focus mode isolates changed units + 1-hop neighbors and omits unrelated container noise
    const focused = idx.sliceContainer({ groupingMode: 'domainCluster', containerName: 'Telemetry', diffFocus: true });
    expect(focused.nodes.some((n) => n.id === readingId)).toBe(true);
    expect(focused.nodes.some((n) => n.id === evId && n.status === 'proposed')).toBe(true);
    expect(focused.nodes.length).toBeLessThan(10);
    expect(focused.truncation.reason).toContain('Diff focus');
  });

  it('resolves woods-map Blast Radius, Flow Overlay, and Commit Timeline overlays accurately', () => {
    const graph = fromWoodsExport({
      generation: 'g_ov',
      title: 'Overlay Test',
      units: [
        { identifier: 'Flows011Controller', type: 'controller', domain_cluster: 'Entity052' },
        { identifier: 'FlowService051', type: 'service', domain_cluster: 'Entity052' },
        { identifier: 'Entity052', type: 'model', domain_cluster: 'Entity052' },
        { identifier: 'FlowJob001', type: 'job', domain_cluster: 'Entity052' },
        { identifier: 'UnrelatedUnit', type: 'service', domain_cluster: 'Entity052' }
      ],
      edges: [
        { from: 'Flows011Controller', from_type: 'controller', to: 'FlowService051', to_type: 'service', via: 'code_reference' },
        { from: 'FlowService051', from_type: 'service', to: 'Entity052', to_type: 'model', via: 'code_reference' },
        { from: 'FlowService051', from_type: 'service', to: 'FlowJob001', to_type: 'job', via: 'code_reference' }
      ]
    });
    const idx = new GraphIndex(graph);
    const slice = idx.sliceContainer({ groupingMode: 'domainCluster', containerName: 'Entity052' });

    const blast = fromWoodsMapBlastOverlay({
      label: 'Blast · Entity052',
      focus: [['Entity052', 'model']],
      affected: [
        { identifier: 'FlowService051', type: 'service', distance: 1 },
        { identifier: 'Flows011Controller', type: 'controller', distance: 2 }
      ],
      risk: [['FlowService051', 'service']]
    });
    const rBlast = resolveBlastOverlay(slice, blast);
    expect(rBlast.focusIds.size).toBe(1);
    expect(rBlast.directCount).toBe(1);
    expect(rBlast.transitiveCount).toBe(1);
    expect(rBlast.riskIds.size).toBe(1);
    expect(rBlast.activeEdgeIds.size).toBe(2);

    const flow = fromWoodsMapFlowOverlay({
      entry_point: 'Flows011Controller#flow_051',
      route: 'POST /flows/051',
      total: 4,
      steps: [
        { position: 1, identifier: 'Flows011Controller', type: 'controller', from: null, to: null },
        { position: 2, identifier: 'FlowService051', type: 'service', from: ['Flows011Controller', 'controller'], to: ['FlowService051', 'service'] },
        { position: 3, identifier: 'Entity052', type: 'model', from: ['FlowService051', 'service'], to: ['Entity052', 'model'] },
        { position: 4, identifier: 'MissingOutsideUnit', type: 'mailer', from: ['Entity052', 'model'], to: ['MissingOutsideUnit', 'mailer'] }
      ]
    });
    const rFlow = resolveFlowOverlay(slice, flow);
    expect(rFlow.drawnSteps).toHaveLength(3);
    expect(rFlow.unmatchedSteps).toHaveLength(1);
    expect(rFlow.drawnEdgeIds.size).toBe(2);

    const commits = fromWoodsMapTimelineOverlay([
      { sha: '11111111', date: '2026-11-28', message: 'Touch Entity052', units: [['Entity052', 'model']] },
      { sha: '22222222', date: '2026-12-01', message: 'Touch FlowService051', units: [['FlowService051', 'service'], ['FlowJob001', 'job']] }
    ]);
    const rTimeSingle = resolveTimelineWindow(slice, commits, 0, 0);
    expect(rTimeSingle.drawnCount).toBe(1);
    expect(rTimeSingle.spanLabel).toContain('1111111');
    const rTimeAll = resolveTimelineWindow(slice, commits, 0, 1);
    expect(rTimeAll.drawnCount).toBe(3);
    expect(rTimeAll.commitCount).toBe(2);
  });

  it('folds strict 1:1 plumbing onto owning cards while preserving shared tables, builds gravity hub plates, and computes real diff scorecards + container DSM', () => {
    const subModels = Array.from({ length: 14 }, (_, i) => ({
      identifier: `DomainModel${String(i).padStart(2, '0')}`,
      type: 'model',
      domain_cluster: i < 7 ? 'ClusterA' : 'ClusterB'
    }));
    const graph = fromWoodsExport({
      generation: 'g_ux',
      title: 'UX Analytics Test',
      units: [
        { identifier: 'ApplicationRecord', type: 'model', domain_cluster: 'Core' },
        { identifier: 'StationsFlowController', type: 'controller', domain_cluster: 'ClusterA' },
        { identifier: 'FlowCoordinator', type: 'service', domain_cluster: 'ClusterA' },
        { identifier: 'table:domain_model_00', type: 'database_table', domain_cluster: 'ClusterA' },
        { identifier: 'table:shared_audit', type: 'database_table', domain_cluster: 'ClusterA' },
        { identifier: 'POST /flows/run', type: 'route', domain_cluster: 'ClusterA' },
        ...subModels
      ],
      edges: [
        ...subModels.map((m) => ({
          from: m.identifier,
          from_type: 'model',
          to: 'ApplicationRecord',
          to_type: 'model',
          via: 'inheritance'
        })),
        // 1:1 owned table (SHOULD fold onto DomainModel00)
        { from: 'DomainModel00', from_type: 'model', to: 'table:domain_model_00', to_type: 'database_table', via: 'table' },
        // Shared table owned by 2 models (MUST NEVER fold!)
        { from: 'DomainModel00', from_type: 'model', to: 'table:shared_audit', to_type: 'database_table', via: 'table' },
        { from: 'DomainModel01', from_type: 'model', to: 'table:shared_audit', to_type: 'database_table', via: 'table' },
        // 1:1 route (SHOULD fold onto StationsFlowController)
        { from: 'POST /flows/run', from_type: 'route', to: 'StationsFlowController', to_type: 'controller', via: 'route_dispatch' },
        // Behavioral chain for real diff scorecard test
        { from: 'StationsFlowController', from_type: 'controller', to: 'FlowCoordinator', to_type: 'service', via: 'code_reference' },
        { from: 'FlowCoordinator', from_type: 'service', to: 'DomainModel00', to_type: 'model', via: 'code_reference' },
        // Real cross-container foreign_key (distinct from code_reference)
        { from: 'DomainModel08', from_type: 'model', to: 'table:domain_model_00', to_type: 'database_table', via: 'foreign_key' }
      ]
    });

    const idx = new GraphIndex(graph);

    // 1. Strict 1:1 plumbing fold
    const foldedSlice = idx.sliceContainer({ groupingMode: 'domainCluster', containerName: 'ClusterA', plumbingFold: true });
    expect(foldedSlice.nodes.some((n) => n.identifier === 'table:domain_model_00')).toBe(false);
    expect(foldedSlice.nodes.some((n) => n.identifier === 'POST /flows/run')).toBe(false);
    expect(foldedSlice.nodes.some((n) => n.identifier === 'table:shared_audit')).toBe(true); // shared table NEVER folded!
    const m0 = foldedSlice.nodes.find((n) => n.identifier === 'DomainModel00')!;
    expect(m0.facets?.table).toBe('domain_model_00');
    expect(m0.facets?.parent).toBe('ApplicationRecord');
    const ctrl = foldedSlice.nodes.find((n) => n.identifier === 'StationsFlowController')!;
    expect(ctrl.facets?.routes).toContain('POST /flows/run');
    expect(foldedSlice.plumbingFoldedCount).toBeGreaterThanOrEqual(2);

    // 2. Gravity-tiered Hub Plate for pure inheritance hub
    const appRecId = canopyNodeId('ApplicationRecord', 'model');
    const appRecSlice = idx.sliceNeighborhood({ nodeId: appRecId, groupingMode: 'domainCluster', plumbingFold: true });
    expect(appRecSlice.hubPlate).toBeDefined();
    expect(appRecSlice.hubPlate!.totalSubclasses).toBe(14);
    expect(appRecSlice.hubPlate!.tiers.length).toBeGreaterThan(0);

    // 3. Container-level DSM & real FK contention
    const matrix = idx.computeOverviewMatrix({ groupingMode: 'domainCluster' });
    expect(matrix.hasDatabaseTables).toBe(true);
    expect(matrix.totalContainers).toBeGreaterThanOrEqual(3);
    const clusterA = matrix.containers.find((c) => c.name === 'ClusterA')!;
    expect(clusterA.externalFkCount).toBe(1);
    expect(clusterA.cohesionPct).toBeGreaterThan(0);

    // 4. Dynamically computed Diff Scorecard (decoupling FlowCoordinator -> DomainModel00 via async queue drops sync blast)
    const coordId = canopyNodeId('FlowCoordinator', 'service');
    const m0Id = canopyNodeId('DomainModel00', 'model');
    const busId = canopyNodeId('DomainEventBus', 'queue');
    const syncEdgeId = canopyEdgeId(['FlowCoordinator', 'service'], 'code_reference', ['DomainModel00', 'model']);
    const diff = {
      schemaVersion: 'arch.diff.v1' as const,
      baseGeneration: 'g_ux',
      title: 'Decouple DomainModel00',
      author: { type: 'human' as const, name: 'dev' },
      operations: [
        { opId: 'd1', op: 'add_node' as const, node: { id: busId, identifier: 'DomainEventBus', type: 'queue', memberships: { domainCluster: 'ClusterA' } } },
        { opId: 'd2', op: 'add_edge' as const, edge: { id: canopyEdgeId(['FlowCoordinator', 'service'], 'enqueue', ['DomainEventBus', 'queue']), source: coordId, target: busId, via: 'enqueue', async: true } },
        { opId: 'd3', op: 'add_edge' as const, edge: { id: canopyEdgeId(['DomainEventBus', 'queue'], 'consume', ['DomainModel00', 'model']), source: busId, target: m0Id, via: 'consume', async: true } },
        { opId: 'd4', op: 'remove_edge' as const, edgeId: syncEdgeId }
      ]
    };
    const applied = applyDiff(graph, diff);
    const scorecard = computeDiffScorecard(graph, diff, applied.graph);
    expect(scorecard.syncDelta).toBe(-1);
    expect(scorecard.asyncDelta).toBe(2);
    expect(scorecard.nodesAdded).toBe(1);
    expect(scorecard.reverseBlastBefore).toBe(2); // FlowCoordinator + StationsFlowController
    expect(scorecard.reverseBlastAfter).toBe(0);  // Async queue broke synchronous reverse blast!
  });
});

describe('woods-map v0.2 readiness: URL parity, externals budget, snapshot expiry, validation & draft lifecycle', () => {
  it('woodsMapUnitUrl preserves RFC 3986 path delimiters (::, /, @) while percent-encoding spaces and UTF-8 bytes', () => {
    expect(woodsMapUnitUrl('/woods', 'controller', 'Admin::UsersController')).toBe(
      '/woods/units/controller/Admin::UsersController'
    );
    expect(woodsMapUnitUrl('/woods/', 'route', 'POST /orders/:id')).toBe(
      '/woods/units/route/POST%20/orders/:id'
    );
    expect(woodsMapUnitUrl('', 'package', '@scope/pkg')).toBe(
      '/units/package/@scope/pkg'
    );
    expect(woodsMapUnitUrl('/woods', 'service', 'Café::Módulo')).toBe(
      '/woods/units/service/Caf%C3%A9::M%C3%B3dulo'
    );
    expect(woodsMapUnitUrl('/woods', 'route', 'Order#create?x=1')).toBe(
      '/woods/units/route/Order%23create%3Fx=1'
    );
    expect(woodsMapUnitUrl('/woods', 'custom/model', 'Admin::Order')).toBe(
      '/woods/units/custom%2Fmodel/Admin::Order'
    );
  });

  it('sliceContainer hides external ghost cards by default, stamps externalCount badges, and preserves diff-touched externals', () => {
    const graph = fromWoodsExport({
      generation: 'g_ext',
      units: [
        { identifier: 'InvoiceService', type: 'service', domain_cluster: 'Billing' },
        { identifier: 'Invoice', type: 'model', domain_cluster: 'Billing' },
        { identifier: 'Customer', type: 'model', domain_cluster: 'Accounts' },
        { identifier: 'LedgerEntry', type: 'model', domain_cluster: 'Accounting' }
      ],
      edges: [
        { from: 'InvoiceService', from_type: 'service', to: 'Invoice', to_type: 'model', via: 'call' },
        { from: 'InvoiceService', from_type: 'service', to: 'Customer', to_type: 'model', via: 'reference' },
        { from: 'Invoice', from_type: 'model', to: 'LedgerEntry', to_type: 'model', via: 'association' }
      ]
    });

    const idx = new GraphIndex(graph);
    const cleanSlice = idx.sliceContainer({ groupingMode: 'domainCluster', containerName: 'Billing', showExternals: false });
    expect(cleanSlice.nodes.filter((n) => n.kind === 'external')).toHaveLength(0);
    expect(cleanSlice.hiddenExternalsCount).toBe(2);
    const invSvc = cleanSlice.nodes.find((n) => n.identifier === 'InvoiceService')!;
    expect(invSvc.facets?.externalCount).toBe(1);

    const extSlice = idx.sliceContainer({ groupingMode: 'domainCluster', containerName: 'Billing', showExternals: true });
    expect(extSlice.nodes.filter((n) => n.kind === 'external')).toHaveLength(2);
    expect(extSlice.hiddenExternalsCount).toBe(0);

    // Diff-touched external edge should still surface its external ghost even when showExternals=false
    const svcId = canopyNodeId('InvoiceService', 'service');
    const custId = canopyNodeId('Customer', 'model');
    const diff: ArchDiffV1 = {
      schemaVersion: 'arch.diff.v1',
      baseGeneration: 'g_ext',
      title: 'Decouple Customer',
      author: { type: 'human', name: 'dev' },
      operations: [
        {
          opId: 'rm1',
          op: 'remove_edge',
          edgeId: canopyEdgeId(['InvoiceService', 'service'], 'reference', ['Customer', 'model'])
        }
      ]
    };
    const applied = applyDiff(graph, diff);
    const diffIdx = new GraphIndex(applied.graph);
    const diffSlice = diffIdx.sliceContainer({ groupingMode: 'domainCluster', containerName: 'Billing', showExternals: false });
    const accountsProxy = diffSlice.nodes.find((n) => n.kind === 'external' && n.label === 'Accounts');
    expect(accountsProxy).toBeDefined();
    expect(
      diffSlice.edges.some((e) => e.source === svcId && e.target === accountsProxy!.id && e.status === 'removed')
    ).toBe(true);
    expect(diffSlice.nodes.some((n) => n.id === custId)).toBe(false);
  });

  it('WoodsMapDataProvider throws WoodsMapSnapshotExpiredError on HTTP 409/410 responses', async () => {
    const provider410 = createWoodsMapDataProvider({
      baseUrl: '/woods',
      fetchImpl: (async () => new Response('gone', { status: 410 })) as unknown as typeof fetch
    });
    const orderId = provider410.registerIdentity('Order', 'model');
    await expect(provider410.loadNeighborhood({ generation: '1', nodeId: orderId })).rejects.toBeInstanceOf(
      WoodsMapSnapshotExpiredError
    );

    const provider409 = createWoodsMapDataProvider({
      baseUrl: '/woods',
      fetchImpl: (async () => new Response('conflict', { status: 409 })) as unknown as typeof fetch
    });
    await expect(provider409.search({ generation: '1', query: 'User' })).rejects.toBeInstanceOf(
      WoodsMapSnapshotExpiredError
    );
  });

  it('DiffDraft supports remove_edge, rewire_edge, remove_node and verifyDiff reports satisfied vs missing ops', () => {
    const base = fromWoodsExport({
      generation: 'g_v1',
      units: [
        { identifier: 'OrderController', type: 'controller', domain_cluster: 'Orders' },
        { identifier: 'OrderMailer', type: 'service', domain_cluster: 'Orders' },
        { identifier: 'LegacyNotifier', type: 'service', domain_cluster: 'Orders' }
      ],
      edges: [
        { from: 'OrderController', from_type: 'controller', to: 'OrderMailer', to_type: 'service', via: 'call' },
        { from: 'OrderController', from_type: 'controller', to: 'LegacyNotifier', to_type: 'service', via: 'call' }
      ]
    });

    const mailerEdgeId = canopyEdgeId(['OrderController', 'controller'], 'call', ['OrderMailer', 'service']);
    const legacyId = canopyNodeId('LegacyNotifier', 'service');
    const legacyEdgeId = canopyEdgeId(['OrderController', 'controller'], 'call', ['LegacyNotifier', 'service']);

    let draft = createDiffDraft(base, null);
    draft = draftRewireEdge(draft, {
      edgeId: mailerEdgeId,
      expect: { source: canopyNodeId('OrderController', 'controller'), target: canopyNodeId('OrderMailer', 'service') },
      newVia: 'enqueue',
      newAsync: true,
      rationale: 'Async mail delivery'
    }).draft;
    draft = draftRemoveEdge(draft, { edgeId: legacyEdgeId, rationale: 'Drop legacy call' }).draft;
    draft = draftRemoveNode(draft, { nodeId: legacyId, cascade: 'edges', rationale: 'Retire legacy notifier' }).draft;

    const diff = draftToDiff(draft);
    expect(validateDiff(diff).valid).toBe(true);
    expect(diff.operations).toHaveLength(3);

    // Against unchanged base, none of the 3 operations are realized yet
    const beforeReport = verifyDiff(base, diff, base);
    expect(beforeReport.summary.realized).toBe(0);
    expect(beforeReport.summary.unrealized).toBe(3);

    // Against an updated graph matching the proposal, all 3 operations are realized
    const target = fromWoodsExport({
      generation: 'g_v2',
      units: [
        { identifier: 'OrderController', type: 'controller', domain_cluster: 'Orders' },
        { identifier: 'OrderMailer', type: 'service', domain_cluster: 'Orders' }
      ],
      edges: [
        { from: 'OrderController', from_type: 'controller', to: 'OrderMailer', to_type: 'service', via: 'enqueue', async: true }
      ]
    });
    const afterReport = verifyDiff(base, diff, target);
    expect(afterReport.summary.realized).toBe(3);
    expect(afterReport.summary.unrealized).toBe(0);
  });

  it('rejects prototype-pollution keys in node metadata & array own props, and handles deep nesting iteratively', () => {
    const poisoned = JSON.parse(
      '{"schemaVersion":"arch.graph.v1","generation":"g1","preset":"rails-woods","nodes":[{"id":"n_1","identifier":"A","type":"model","metrics":{"__proto__":{"polluted":true}}}],"edges":[]}'
    );
    const res = validateGraph(poisoned);
    expect(res.valid).toBe(false);
    expect(({} as Record<string, unknown>).polluted).toBeUndefined();

    // Array with forbidden own property (e.g. constructor) must also be caught
    const arrPoisonNodes: unknown[] = [{ id: 'n_1', identifier: 'A', type: 'model' }];
    Object.defineProperty(arrPoisonNodes, 'constructor', { value: { bad: true }, enumerable: true });
    const arrRes = validateGraph({
      schemaVersion: 'arch.graph.v1',
      generation: 'g1',
      preset: 'rails-woods',
      nodes: arrPoisonNodes,
      edges: []
    });
    expect(arrRes.valid).toBe(false);

    // Deeply nested details object (15,000 levels) must not overflow the call stack
    let deep: Record<string, unknown> = { leaf: true };
    for (let i = 0; i < 15000; i++) deep = { next: deep };
    const deepRes = validateGraph({
      schemaVersion: 'arch.graph.v1',
      generation: 'g1',
      preset: 'rails-woods',
      nodes: [{ id: 'n_1', identifier: 'A', type: 'model', details: { nested: deep } }],
      edges: []
    });
    expect(deepRes.valid).toBe(true);
  });

  it('evaluateFlow skips spans outside active scenario and layoutStateMachine handles unknown transitions', () => {
    const graph = fromWoodsExport({
      generation: 'g_flow',
      units: [
        { identifier: 'CheckoutController', type: 'controller', domain_cluster: 'Checkout' },
        { identifier: 'PaymentService', type: 'service', domain_cluster: 'Checkout' },
        { identifier: 'FraudJob', type: 'job', domain_cluster: 'Checkout' }
      ],
      edges: []
    });
    const cId = canopyNodeId('CheckoutController', 'controller');
    const pId = canopyNodeId('PaymentService', 'service');
    const fId = canopyNodeId('FraudJob', 'job');

    const flow: ArchFlow = {
      id: 'checkout',
      title: 'Checkout Flow',
      kind: 'scenario',
      scenarios: [
        { id: 'happy', label: 'Happy Path', conditions: { flagged: false } },
        { id: 'flagged', label: 'Flagged for Fraud', conditions: { flagged: true } }
      ],
      spans: [
        { id: 's1', parentId: null, order: 1, from: cId, to: pId, kind: 'call', label: 'charge', evidence: 'static' },
        {
          id: 's2',
          parentId: 's1',
          order: 2,
          from: pId,
          to: fId,
          kind: 'enqueue',
          label: 'audit',
          condition: 'risk > 0.8',
          scenarioIds: ['flagged'],
          evidence: 'static'
        }
      ]
    };

    const happyEval = evaluateFlow(flow, 'happy');
    expect(happyEval.skippedSpanIds.has('s2')).toBe(true);
    expect(happyEval.skippedSpanIds.has('s1')).toBe(false);

    const flaggedEval = evaluateFlow(flow, 'flagged');
    expect(flaggedEval.skippedSpanIds.size).toBe(0);

    const lanes = layoutFlowLanes(flaggedEval, graph);
    expect(lanes.lanes.length).toBeGreaterThanOrEqual(2);
    expect(lanes.edges).toHaveLength(2);

    const seq = layoutFlowSequence(happyEval, graph);
    expect(seq.messages.find((m) => m.label === 'audit')?.skipped).toBe(true);

    const sm: ArchStateMachine = {
      id: 'order_status',
      ownerId: pId,
      field: 'status',
      initial: 'pending',
      values: ['pending', 'paid', 'refunded'],
      transitionsKnown: false,
      transitions: []
    };
    const stLayout = layoutStateMachine(sm, graph);
    expect(stLayout.transitionsKnown).toBe(false);
    expect(stLayout.states).toHaveLength(3);
    expect(stLayout.states.find((s) => s.label === 'pending')?.isInitial).toBe(true);
  });

  it('rejects malformed graphs, diffs, and slices cleanly in validators', () => {
    expect(validateGraph({ schemaVersion: 'wrong' }).valid).toBe(false);
    expect(validateDiff({ schemaVersion: 'arch.diff.v1', operations: 'nope' }).valid).toBe(false);
    expect(validateSlice({ schemaVersion: 'arch.slice.v1', viewKind: 'bogus' }).valid).toBe(false);
  });

  it('fromWoodsMap* overlay adapters normalize blast, flow, and timeline payloads safely', () => {
    const blast = fromWoodsMapBlastOverlay({
      focus: [['Order', 'model']],
      affected: [
        { identifier: 'InvoiceService', type: 'service', distance: 1 },
        { identifier: 'BillingJob', type: 'job', distance: 2 }
      ],
      risk: [['InvoiceService', 'service']],
      changed: [['Order', 'model']]
    });
    expect(blast.focus).toEqual([['Order', 'model']]);
    expect(blast.affected).toHaveLength(2);
    expect(blast.riskIds).toEqual([['InvoiceService', 'service']]);

    const flowOv = fromWoodsMapFlowOverlay({
      entry_point: 'OrdersController#create',
      route: 'POST /orders',
      steps: [
        { position: 1, identifier: 'OrdersController', type: 'controller' },
        { position: 2, identifier: 'Order', type: 'model', from: ['OrdersController', 'controller'], to: ['Order', 'model'] }
      ]
    });
    expect(flowOv.route).toBe('POST /orders');
    expect(flowOv.steps).toHaveLength(2);
    expect(flowOv.steps[0]?.position).toBe(1);

    const commits = fromWoodsMapTimelineOverlay([
      { sha: 'abc1234', date: '2026-12-01', message: 'Init', units: [['Order', 'model']] }
    ]);
    expect(commits).toHaveLength(1);
    expect(commits[0]?.sha).toBe('abc1234');
  });

  it('toMarkdown includes diff rationale and verification summary when supplied', () => {
    const base = fromWoodsExport({
      generation: 'g_md1',
      units: [{ identifier: 'Order', type: 'model', domain_cluster: 'Orders' }],
      edges: []
    });
    const draft = draftAddNode(createDiffDraft(base, null), {
      identifier: 'OrderAuditJob',
      type: 'job',
      memberships: { domainCluster: 'Orders' },
      rationale: 'Async audit trail'
    }).draft;
    const diff = draftToDiff(draft);
    const applied = applyDiff(base, diff);
    const verify = verifyDiff(base, diff, base);
    const slice = new GraphIndex(applied.graph).sliceContainer({ groupingMode: 'domainCluster', containerName: 'Orders' });
    const md = toMarkdown(slice, { diff, verify });
    expect(md).toContain('OrderAuditJob');
    expect(md).toContain('Async audit trail');
    expect(md).toContain('unrealized');
  });
});
