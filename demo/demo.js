import {
  canopyEdgeId,
  canopyNodeId,
  compileAuthoringDiff,
  compileAuthoringDoc,
  fromWoodsExport,
  fromWoodsMapBlastOverlay,
  fromWoodsMapFlowOverlay,
  fromWoodsMapTimelineOverlay,
  isAuthoringDiffDoc,
  isAuthoringDoc,
  validateDiff,
  validateGraph,
  WOODS_MAP_ID_OPTIONS
} from '/assets/canopy.esm.js';

const map = document.getElementById('canopy');
const cspPill = document.getElementById('csp-pill');
const cspText = document.getElementById('csp-text');
const quickJumps = document.getElementById('quick-jumps');
const overlayControls = document.getElementById('overlay-controls');
const btnTheme = document.getElementById('btn-theme');
const btnCvd = document.getElementById('btn-cvd');
const btnLoadJson = document.getElementById('btn-load-json');
const fileLoadJson = document.getElementById('file-load-json');
const demoStage = document.querySelector('.demo-stage');
const datasetBtns = [...document.querySelectorAll('[data-dataset]')];
const jumpBtns = [...document.querySelectorAll('[data-jump]')];
const overlayBtns = [...document.querySelectorAll('[data-overlay]')];

let cspViolations = 0;
document.addEventListener('securitypolicyviolation', (ev) => {
  cspViolations++;
  cspPill.classList.add('has-error');
  cspText.textContent = `CSP violation (${cspViolations}): ${ev.violatedDirective}`;
});

/**
 * Enriches the real Thicket Rails 8.0.2 + Woods extracted graph with a matching
 * Branching Flow (`POST /flows/001`), State Machine, and sample `arch.diff.v1` proposal.
 * Leaves the real extraction unbound absent a real extractor-issued certificate.
 */
function enrichThicketGraph(graph) {
  const byIdent = (ident, type) =>
    graph.nodes.find((n) => n.identifier === ident && (!type || n.type === type));

  const nCtrl = byIdent('Flows001Controller', 'controller')?.id;
  const nSvc = byIdent('FlowService001', 'service')?.id;
  const nWorkspace = byIdent('Workspace', 'model')?.id;
  const nOrg = byIdent('Organization', 'model')?.id;
  const nJob = byIdent('FlowJob001', 'job')?.id;
  const nMailer = byIdent('FixtureMailer001', 'mailer')?.id;
  const nTable1Node = byIdent('table:organizations', 'database_table');
  const nTable2Node = byIdent('table:workspaces', 'database_table');
  if (nTable1Node) nTable1Node.layer = 'external';
  if (nTable2Node) nTable2Node.layer = 'external';
  const nTable1 = nTable1Node?.id;
  const nTable2 = nTable2Node?.id;

  if (nCtrl && nSvc && nWorkspace && nOrg && nJob && nMailer) {
    graph.flows = [
      {
        id: 'flow:thicket-flow-001',
        title: 'POST /flows/001 → FlowService001 Fan-Out',
        kind: 'scenario',
        trigger: 'POST /flows/001',
        scenarios: [
          { id: 'notify', label: 'notify?=true (fork)', conditions: { 'notify?': true } },
          { id: 'silent', label: 'notify?=false (skip mailer)', conditions: { 'notify?': false } }
        ],
        spans: [
          { id: 'sp1', parentId: null, order: 1, from: nCtrl, to: nSvc, kind: 'call', label: 'FlowService001.call(id)', evidence: 'static' },
          { id: 'sp2', parentId: 'sp1', order: 1, from: nSvc, to: nWorkspace, kind: 'call', label: 'Workspace.find + score+1', evidence: 'static' },
          { id: 'sp3', parentId: 'sp1', order: 2, boundary: 'transaction', from: nSvc, to: nOrg, kind: 'call', label: 'organization.update COMMIT', evidence: 'static' },
          { id: 'sp4a', parentId: 'sp3', order: 1, fragment: 'par', triggerPhase: 'after_commit', from: nOrg, to: nJob, kind: 'enqueue', branch: 'job', evidence: 'static' },
          { id: 'sp4b', parentId: 'sp3', order: 2, fragment: 'opt', condition: 'notify?', triggerPhase: 'after_commit', from: nOrg, to: nMailer, kind: 'enqueue', branch: 'mailer', evidence: 'inferred' },
          ...(nTable1 ? [{ id: 'sp5a', parentId: null, links: ['sp4a'], order: 1, from: nJob, to: nTable1, kind: 'call', label: 'update_columns(score)', branch: 'job', repeat: { kind: 'retry', max: 3 }, evidence: 'static' }] : []),
          ...(nTable2 ? [{ id: 'sp5b', parentId: null, links: ['sp4b'], order: 2, from: nMailer, to: nTable2, kind: 'call', label: 'record_delivery', branch: 'mailer', evidence: 'inferred' }] : [])
        ]
      }
    ];

    graph.states = [
      {
        id: 'sm:organization',
        ownerId: nOrg,
        field: 'lifecycle',
        initial: 'pending',
        values: ['pending', 'active', 'archived', 'retired'],
        transitionsKnown: true,
        transitions: [
          { from: 'pending', to: 'active', event: 'activate!', guards: ['valid_label?'] },
          { from: 'active', to: 'archived', event: 'archive!', sideEffects: ['FlowJob001'] },
          { from: ['pending', 'active'], to: 'retired', event: 'retire!' }
        ]
      }
    ];
  }

  // Real proposal inside HelpDesk cluster: decouple FlowService050 -> HelpDesk via async HelpDeskEventBus
  const nSvc50 = byIdent('FlowService050', 'service')?.id;
  const nHelpDesk = byIdent('HelpDesk', 'model')?.id;
  const oldEdge = graph.edges.find((e) => e.source === nSvc50 && e.target === nHelpDesk);
  let diff = null;
  if (nSvc50 && nHelpDesk && oldEdge) {
    const busId = canopyNodeId('HelpDeskEventBus', 'queue', WOODS_MAP_ID_OPTIONS);
    diff = {
      schemaVersion: 'arch.diff.v1',
      baseGeneration: graph.generation,
      title: 'Extract HelpDeskEventBus',
      author: { type: 'human', name: 'architect' },
      operations: [
        {
          opId: 'op_1',
          op: 'add_node',
          rationale: 'Decouple FlowService050 from direct HelpDesk mutations',
          node: {
            id: busId,
            identifier: 'HelpDeskEventBus',
            label: 'HelpDeskEventBus',
            type: 'queue',
            layer: 'async',
            memberships: { domainCluster: 'HelpDesk', package: 'app/services', namespace: 'HelpDesk' }
          }
        },
        {
          opId: 'op_2',
          op: 'add_edge',
          rationale: 'Publish HelpDeskEventBus message from FlowService050',
          edge: {
            id: canopyEdgeId(['FlowService050', 'service'], 'enqueue', ['HelpDeskEventBus', 'queue'], WOODS_MAP_ID_OPTIONS),
            source: nSvc50,
            target: busId,
            via: 'enqueue',
            async: true
          }
        },
        {
          opId: 'op_3',
          op: 'add_edge',
          rationale: 'Apply HelpDesk score updates asynchronously',
          edge: {
            id: canopyEdgeId(['HelpDeskEventBus', 'queue'], 'consume', ['HelpDesk', 'model'], WOODS_MAP_ID_OPTIONS),
            source: busId,
            target: nHelpDesk,
            via: 'consume',
            async: true
          }
        },
        {
          opId: 'op_4',
          op: 'remove_edge',
          edgeId: oldEdge.id,
          rationale: 'Remove direct synchronous code_reference coupling'
        }
      ]
    };
  }

  return { graph, diff };
}

function buildSyntheticMonolith(targetUnits, title) {
  let seed = 20261204;
  const rand = () => {
    seed = (seed + 0x6d2b79f5) | 0;
    let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
  const clusters = [
    'Sensors',
    'Telemetry',
    'Weather',
    'Trails',
    'Habitats',
    'Species',
    'Rangers',
    'Surveys',
    'Alerts',
    'Archive',
    'Reports',
    'Firmware',
    'Dispatch',
    'Maps'
  ];
  const types = ['model', 'controller', 'service', 'job', 'mailer', 'component', 'table'];

  const units = [
    { identifier: 'FieldStation', type: 'model', domain_cluster: 'Rangers', package: 'packs/rangers', namespace: 'Rangers::Core', hub: true },
    { identifier: 'ReadingsController', type: 'controller', domain_cluster: 'Sensors', package: 'packs/sensors', namespace: 'Sensors' },
    { identifier: 'Sensors::Ingest', type: 'service', domain_cluster: 'Sensors', package: 'packs/sensors', namespace: 'Sensors' },
    { identifier: 'WeatherFeedAPI', type: 'external', domain_cluster: 'Weather', package: 'packs/weather', namespace: 'External', layer: 'external' },
    { identifier: 'Telemetry::Reading', type: 'model', domain_cluster: 'Telemetry', package: 'packs/telemetry', namespace: 'Telemetry' },
    { identifier: 'NotifyRangerJob', type: 'job', domain_cluster: 'Alerts', package: 'packs/alerts', namespace: 'Alerts' },
    { identifier: 'IndexHabitatJob', type: 'job', domain_cluster: 'Archive', package: 'packs/archive', namespace: 'Archive' },
    { identifier: 'RadioRelayAPI', type: 'external', domain_cluster: 'Dispatch', package: 'packs/dispatch', namespace: 'External', layer: 'external' },
    { identifier: 'Archive::Vault', type: 'service', domain_cluster: 'Archive', package: 'packs/archive', namespace: 'Archive', layer: 'external' }
  ];

  const edges = [
    { from: 'ReadingsController', from_type: 'controller', to: 'Sensors::Ingest', to_type: 'service', via: 'call' },
    { from: 'Sensors::Ingest', from_type: 'service', to: 'Telemetry::Reading', to_type: 'model', via: 'call' },
    { from: 'Telemetry::Reading', from_type: 'model', to: 'Archive::Vault', to_type: 'service', via: 'callback' }
  ];

  const hubRate = targetUnits >= 1000 ? 0.035 : 0.45;
  for (let i = units.length; i < targetUnits; i++) {
    const cIdx = rand() < 0.6 ? Math.floor(rand() * 6) : Math.floor(rand() * clusters.length);
    const c = clusters[cIdx];
    const type = types[Math.floor(rand() * types.length)];
    const ident = `${c}::Unit${i}`;
    units.push({
      identifier: ident,
      type,
      domain_cluster: c,
      package: `packs/${c.toLowerCase()}`,
      namespace: `${c}::NS${i % 7}`
    });
    if (rand() < hubRate) {
      edges.push({ from: ident, from_type: type, to: 'FieldStation', to_type: 'model', via: 'association' });
    }
    if (i > 9 && rand() < 0.45) {
      const peer = units[Math.floor(rand() * i)];
      edges.push({
        from: ident,
        from_type: type,
        to: peer.identifier,
        to_type: peer.type,
        via: rand() < 0.25 ? 'enqueue' : 'call',
        async: rand() < 0.25
      });
    }
  }

  const graph = fromWoodsExport({ generation: `gen_demo_${targetUnits}`, title, units, edges });

  const nCtrl = canopyNodeId('ReadingsController', 'controller');
  const nSvc = canopyNodeId('Sensors::Ingest', 'service');
  const nFeed = canopyNodeId('WeatherFeedAPI', 'external');
  const nReading = canopyNodeId('Telemetry::Reading', 'model');
  const nJobA = canopyNodeId('NotifyRangerJob', 'job');
  const nJobB = canopyNodeId('IndexHabitatJob', 'job');
  const nRelay = canopyNodeId('RadioRelayAPI', 'external');
  const nVault = canopyNodeId('Archive::Vault', 'service');

  graph.flows = [
    {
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
    }
  ];

  graph.states = [
    {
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
    }
  ];

  const eventId = canopyNodeId('Telemetry::ReadingLoggedEvent', 'queue');
  const oldEdgeId = canopyEdgeId(['Telemetry::Reading', 'model'], 'callback', ['Archive::Vault', 'service']);
  const diff = {
    schemaVersion: 'arch.diff.v1',
    baseGeneration: graph.generation,
    title: 'Extract async ReadingLoggedEvent',
    author: { type: 'human', name: 'architect' },
    operations: [
      {
        opId: 'op_1',
        op: 'add_node',
        rationale: 'Decouple Archive::Vault from synchronous Reading callbacks',
        node: {
          id: eventId,
          identifier: 'Telemetry::ReadingLoggedEvent',
          label: 'ReadingLoggedEvent',
          type: 'queue',
          layer: 'async',
          memberships: { domainCluster: 'Telemetry', package: 'packs/telemetry', namespace: 'Telemetry' }
        }
      },
      {
        opId: 'op_2',
        op: 'add_edge',
        rationale: 'Emit ReadingLoggedEvent after commit',
        edge: {
          id: canopyEdgeId(['Telemetry::Reading', 'model'], 'enqueue', ['Telemetry::ReadingLoggedEvent', 'queue']),
          source: nReading,
          target: eventId,
          via: 'enqueue',
          async: true
        }
      },
      {
        opId: 'op_3',
        op: 'add_edge',
        rationale: 'Consume ReadingLoggedEvent asynchronously in Archive',
        edge: {
          id: canopyEdgeId(['Telemetry::ReadingLoggedEvent', 'queue'], 'consume', ['Archive::Vault', 'service']),
          source: eventId,
          target: nVault,
          via: 'consume',
          async: true
        }
      },
      {
        opId: 'op_4',
        op: 'remove_edge',
        edgeId: oldEdgeId,
        rationale: 'Remove synchronous callback coupling'
      }
    ]
  };

  return { graph, diff };
}

let activeDataset = 'thicket';
let activeOverlay = null;
const cache = new Map();

function buildSyntheticOverlayFixture() {
  const syntheticCert = {
    repository: 'synthetic/canopy-overlay-demo',
    revision: '0000000000000000000000000000000000000000',
    workingTreeState: 'clean',
    extractionId: 'synthetic-fixture:demo-v1',
    generation: 'gen_synthetic_demo_1',
    artifactId: 'demo/synthetic-overlay-fixture.json'
  };
  const graph = fromWoodsExport({
    generation: syntheticCert.generation,
    title: 'SYNTHETIC Fixture — Overlay Binding Demo (Not Extracted)',
    snapshotBinding: syntheticCert,
    units: [
      { identifier: 'Billing::InvoicesController', type: 'controller', domain_cluster: 'Billing', package: 'packs/billing', namespace: 'Billing' },
      { identifier: 'Billing::Invoice', type: 'service', domain_cluster: 'Billing', package: 'packs/billing', namespace: 'Billing' },
      { identifier: 'Billing::Invoice', type: 'model', domain_cluster: 'Billing', package: 'packs/billing', namespace: 'Billing' },
      { identifier: 'Billing::DeliverJob', type: 'job', domain_cluster: 'Billing', package: 'packs/billing', namespace: 'Billing' },
      { identifier: 'Billing::Ledger', type: 'model', domain_cluster: 'Billing', package: 'packs/billing', namespace: 'Billing' }
    ],
    edges: [
      { from: 'Billing::InvoicesController', from_type: 'controller', to: 'Billing::Invoice', to_type: 'service', via: 'call' },
      { from: 'Billing::Invoice', from_type: 'service', to: 'Billing::Invoice', to_type: 'model', via: 'call' },
      { from: 'Billing::Invoice', from_type: 'model', to: 'Billing::DeliverJob', to_type: 'job', via: 'enqueue', async: true },
      { from: 'Billing::Invoice', from_type: 'model', to: 'Billing::Ledger', to_type: 'model', via: 'association' }
    ]
  });
  graph.meta = {
    ...(graph.meta ?? {}),
    source: 'synthetic-demo-fixture',
    description: 'Visibly labeled synthetic fixture used solely to demonstrate bound vs stale-unbound overlays.',
    defaultView: 'flat'
  };
  return { graph, diff: null };
}

function buildSyntheticDemoOverlays(snapshotBinding) {
  const blast = fromWoodsMapBlastOverlay({
    label: 'SYNTHETIC Blast · Billing::Invoice (model)',
    snapshotBinding,
    focus: [['Billing::Invoice', 'model']],
    affected: [
      { identifier: 'Billing::Invoice', type: 'service', distance: 1, via: 'call' },
      { identifier: 'Billing::DeliverJob', type: 'job', distance: 1, via: 'enqueue' },
      { identifier: 'Billing::Ledger', type: 'model', distance: 1, via: 'association' },
      { identifier: 'Billing::InvoicesController', type: 'controller', distance: 2, via: 'call' }
    ],
    risk: [['Billing::Invoice', 'service']]
  });

  const blastUnbound = fromWoodsMapBlastOverlay({
    label: 'SYNTHETIC Blast · Stale Dirty Worktree',
    snapshotBinding: {
      ...snapshotBinding,
      workingTreeState: 'dirty',
      dirtyFingerprint: 'sha256:synthetic-uncommitted-drift'
    },
    focus: [['Billing::Invoice', 'model']],
    affected: [
      { identifier: 'Billing::Invoice', type: 'service', distance: 1, via: 'call' }
    ]
  });

  const flow = fromWoodsMapFlowOverlay({
    entry_point: 'Billing::InvoicesController#create',
    route: 'POST /invoices (SYNTHETIC)',
    snapshotBinding,
    total: 4,
    steps: [
      { position: 1, identifier: 'Billing::InvoicesController', type: 'controller', from: null, to: null },
      { position: 2, identifier: 'Billing::Invoice', type: 'service', from: ['Billing::InvoicesController', 'controller'], to: ['Billing::Invoice', 'service'] },
      { position: 3, identifier: 'Billing::Invoice', type: 'model', from: ['Billing::Invoice', 'service'], to: ['Billing::Invoice', 'model'] },
      { position: 4, identifier: 'Billing::DeliverJob', type: 'job', from: ['Billing::Invoice', 'model'], to: ['Billing::DeliverJob', 'job'] }
    ]
  });

  const timeline = fromWoodsMapTimelineOverlay({
    label: 'SYNTHETIC Timeline · Billing',
    snapshotBinding,
    commits: [
      { sha: 'a1b2c3d4', date: '2026-11-26', author: 'demo', message: 'Add Billing::Invoice model', units: [['Billing::Invoice', 'model'], ['Billing::Ledger', 'model']] },
      { sha: 'b2c3d4e5', date: '2026-11-29', author: 'demo', message: 'Route InvoicesController through Invoice service', units: [['Billing::InvoicesController', 'controller'], ['Billing::Invoice', 'service']] },
      { sha: 'c3d4e5f6', date: '2026-12-01', author: 'demo', message: 'Enqueue Billing::DeliverJob', units: [['Billing::Invoice', 'model'], ['Billing::DeliverJob', 'job']] }
    ]
  });

  return { blast, blastUnbound, flow, timeline };
}

function syncQuickJumpLabels(name) {
  quickJumps.classList.toggle('hidden', name === 'self' || name === 'synthetic-bound');
  overlayControls.classList.toggle('hidden', name !== 'synthetic-bound');
  const btnDiff = quickJumps.querySelector('[data-jump="diff"]');
  const btnEntity = quickJumps.querySelector('[data-jump="entity-hub"]');
  const btnHub = quickJumps.querySelector('[data-jump="hub"]');
  if (name === 'thicket') {
    if (btnDiff) btnDiff.textContent = 'HelpDesk (diff)';
    if (btnEntity) {
      btnEntity.textContent = 'Organization';
      btnEntity.classList.remove('hidden');
    }
    if (btnHub) btnHub.textContent = 'AppRecord';
  } else {
    if (btnDiff) btnDiff.textContent = 'Telemetry (diff)';
    if (btnEntity) btnEntity.classList.add('hidden');
    if (btnHub) btnHub.textContent = 'Station Hub';
  }
}

function syncOverlayButtons() {
  for (const b of overlayBtns) {
    b.setAttribute('aria-pressed', String(b.dataset.overlay === activeOverlay));
  }
}

async function loadDataset(name) {
  activeDataset = name;
  activeOverlay = null;
  syncOverlayButtons();
  map.clearOverlays();
  for (const b of datasetBtns) {
    b.setAttribute('aria-pressed', String(b.dataset.dataset === name));
  }
  syncQuickJumpLabels(name);

  if (name === 'thicket') {
    if (!cache.has('thicket')) {
      const res = await fetch('/demo/fixtures/thicket-rails8.graph.json');
      if (!res.ok) throw new Error(`Failed to load Thicket Rails 8 fixture (${res.status})`);
      cache.set('thicket', enrichThicketGraph(await res.json()));
    }
    const { graph, diff } = cache.get('thicket');
    map.setAttribute('preset', 'rails-woods');
    await map.setGraph(graph, diff);
    return;
  }

  if (name === 'synthetic-bound') {
    if (!cache.has('synthetic-bound')) {
      cache.set('synthetic-bound', buildSyntheticOverlayFixture());
    }
    const { graph, diff } = cache.get('synthetic-bound');
    map.setAttribute('preset', 'rails-woods');
    await map.setGraph(graph, diff);
    return;
  }

  if (name === 'self') {
    if (!cache.has('self')) {
      const res = await fetch('/data/canopy-self.graph.json');
      if (!res.ok) throw new Error(`Failed to load self-index (${res.status})`);
      cache.set('self', { graph: await res.json(), diff: null });
    }
    const { graph } = cache.get('self');
    map.setAttribute('preset', 'c4');
    await map.setGraph(graph, null);
    return;
  }

  map.setAttribute('preset', 'rails-woods');
  if (!cache.has(name)) {
    const units = name === 'small' ? 120 : 10000;
    const title = name === 'small' ? 'Focused Sensor Service' : 'Synthetic Field-Station Monolith';
    cache.set(name, buildSyntheticMonolith(units, title));
  }
  const { graph, diff } = cache.get(name);
  await map.setGraph(graph, diff);
}

for (const btn of datasetBtns) {
  btn.addEventListener('click', () => {
    void loadDataset(btn.dataset.dataset);
  });
}

for (const btn of jumpBtns) {
  btn.addEventListener('click', async () => {
    if (activeDataset === 'self') return;
    activeOverlay = null;
    syncOverlayButtons();
    map.clearOverlays();
    await map.setView('architecture');
    if (btn.dataset.jump === 'overview') {
      await map.loadOverview();
    } else if (activeDataset === 'thicket') {
      if (btn.dataset.jump === 'diff') {
        await map.drillIntoContainer('HelpDesk');
      } else if (btn.dataset.jump === 'entity-hub') {
        await map.focusNeighborhood(canopyNodeId('Organization', 'model', WOODS_MAP_ID_OPTIONS));
      } else if (btn.dataset.jump === 'hub') {
        await map.focusNeighborhood(canopyNodeId('ApplicationRecord', 'model', WOODS_MAP_ID_OPTIONS));
      }
    } else if (btn.dataset.jump === 'diff') {
      await map.drillIntoContainer('Telemetry');
    } else if (btn.dataset.jump === 'hub') {
      await map.focusNeighborhood(canopyNodeId('FieldStation', 'model'));
    }
  });
}

for (const btn of overlayBtns) {
  btn.addEventListener('click', async () => {
    if (activeDataset !== 'synthetic-bound') return;
    const kind = btn.dataset.overlay;
    if (activeOverlay === kind) {
      activeOverlay = null;
      syncOverlayButtons();
      map.clearOverlays();
      return;
    }
    activeOverlay = kind;
    syncOverlayButtons();
    await map.setView('architecture');
    const syntheticCert = cache.get('synthetic-bound')?.graph?.meta?.snapshotBinding;
    const overlays = buildSyntheticDemoOverlays(syntheticCert);
    if (kind === 'blast') map.setBlastOverlay(overlays.blast);
    else if (kind === 'blast-unbound') map.setBlastOverlay(overlays.blastUnbound);
    else if (kind === 'flow') map.setFlowOverlay(overlays.flow);
    else if (kind === 'timeline') map.setTimelineOverlay(overlays.timeline, { from: 0, to: 2 });
  });
}

btnTheme.addEventListener('click', () => {
  const isLight = document.documentElement.getAttribute('data-theme') === 'light';
  const next = isLight ? 'dark' : 'light';
  document.documentElement.setAttribute('data-theme', next);
  map.setAttribute('data-theme', next);
  btnTheme.setAttribute('aria-pressed', String(next === 'light'));
});

btnCvd.addEventListener('click', () => {
  const next = btnCvd.getAttribute('aria-pressed') !== 'true';
  btnCvd.setAttribute('aria-pressed', String(next));
  if (next) map.setAttribute('data-cvd', 'on');
  else map.removeAttribute('data-cvd');
});

async function loadCustomGraphFile(file) {
  try {
    const parsed = JSON.parse(await file.text());

    // Auto-detect proposal diff (canonical arch.diff.v1 or shorthand canopy.diff.author.v1)
    if (parsed?.schemaVersion === 'arch.diff.v1' || isAuthoringDiffDoc(parsed)) {
      let diffObj = parsed;
      if (isAuthoringDiffDoc(parsed)) {
        const base = map.getGraph();
        if (!base) {
          cspPill.classList.add('has-error');
          cspText.textContent = 'Load a base graph before applying a shorthand proposal diff.';
          return;
        }
        const compiled = compileAuthoringDiff(parsed, base);
        if (!compiled.ok || !compiled.diff) {
          cspPill.classList.add('has-error');
          cspText.textContent = `Invalid diff shorthand: ${compiled.issues[0]?.message ?? 'compile error'}`;
          return;
        }
        diffObj = compiled.diff;
      } else {
        const check = validateDiff(parsed);
        if (!check.valid) {
          cspPill.classList.add('has-error');
          cspText.textContent = `Invalid arch.diff.v1: ${check.issues[0]?.message ?? 'schema error'}`;
          return;
        }
      }
      cspPill.classList.remove('has-error');
      cspText.textContent = `Applied diff ${file.name} (${diffObj.operations.length} ops) · CSP + TT: ${cspViolations} violations`;
      await map.setDiff(diffObj);
      return;
    }

    // Auto-detect graph (canonical arch.graph.v1 or shorthand canopy.author.v1)
    let graphObj = parsed;
    if (isAuthoringDoc(parsed)) {
      const compiled = compileAuthoringDoc(parsed);
      if (!compiled.ok || !compiled.graph) {
        cspPill.classList.add('has-error');
        cspText.textContent = `Invalid canopy.author.v1: ${compiled.issues[0]?.message ?? 'compile error'}`;
        return;
      }
      graphObj = compiled.graph;
    } else {
      const check = validateGraph(parsed);
      if (!check.valid) {
        cspPill.classList.add('has-error');
        cspText.textContent = `Invalid arch.graph.v1: ${check.issues[0]?.message ?? 'schema error'}`;
        return;
      }
    }

    cspPill.classList.remove('has-error');
    cspText.textContent = `Loaded ${file.name} (${graphObj.nodes.length.toLocaleString()} units) · CSP + TT: ${cspViolations} violations`;
    activeDataset = 'custom';
    activeOverlay = null;
    syncOverlayButtons();
    map.clearOverlays();
    for (const b of datasetBtns) b.setAttribute('aria-pressed', 'false');
    quickJumps.classList.add('hidden');
    overlayControls.classList.add('hidden');
    map.setAttribute('preset', graphObj.preset || 'c4');
    await map.setGraph(graphObj, null);
  } catch (err) {
    cspPill.classList.add('has-error');
    cspText.textContent = `JSON load failed: ${err instanceof Error ? err.message : String(err)}`;
  }
}

if (btnLoadJson && fileLoadJson) {
  btnLoadJson.addEventListener('click', () => fileLoadJson.click());
  fileLoadJson.addEventListener('change', () => {
    const f = fileLoadJson.files?.[0];
    if (f) void loadCustomGraphFile(f);
    fileLoadJson.value = '';
  });
}

if (demoStage) {
  demoStage.addEventListener('dragover', (ev) => {
    ev.preventDefault();
  });
  demoStage.addEventListener('drop', (ev) => {
    ev.preventDefault();
    const f = ev.dataTransfer?.files?.[0];
    if (f?.name.endsWith('.json')) void loadCustomGraphFile(f);
  });
}

void loadDataset('thicket');
