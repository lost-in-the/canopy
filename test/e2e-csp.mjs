import http from 'node:http';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { randomBytes } from 'node:crypto';
import { chromium } from 'playwright-core';

const pkg = JSON.parse(readFileSync(resolve(process.cwd(), 'package.json'), 'utf8'));
const distDir = resolve(process.cwd(), 'dist');
const DIGEST = 'v11digest9876';
const ALLOWED_ASSETS = new Set([
  'canopy.esm.js',
  'canopy-core.esm.js',
  'canopy.css',
  'canopy-index.worker.js',
  'canopy-layout.worker.js'
]);
const MIME = {
  '.js': 'application/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.html': 'text/html; charset=utf-8'
};

function buildCsp(baseUrl, nonce, mode) {
  const assets = `${baseUrl}/assets/${DIGEST}/`;
  const parts = [
    `default-src 'none'`,
    `script-src ${assets} 'nonce-${nonce}'`,
    ...(mode === 'trusted-types' ? [`require-trusted-types-for 'script'`] : []),
    ...(mode === 'block-workers' ? [`worker-src 'none'`] : []),
    `style-src ${assets}`,
    `font-src ${assets}`,
    `img-src 'self' data:`,
    `connect-src 'self'`,
    `object-src 'none'`,
    `base-uri 'none'`,
    `form-action 'self'`,
    `frame-ancestors 'none'`
  ];
  return parts.join('; ');
}

const HARNESS_SCRIPT = `
import { canopyNodeId, canopyEdgeId, fromWoodsExport } from './canopy.esm.js';

window.__CSP_VIOLATIONS__ = [];
document.addEventListener('securitypolicyviolation', (ev) => {
  window.__CSP_VIOLATIONS__.push({
    directive: ev.violatedDirective,
    blockedURI: ev.blockedURI
  });
});

function buildSyntheticMonolith(targetUnits) {
  let seed = 20261204;
  const rand = () => {
    seed = (seed + 0x6d2b79f5) | 0;
    let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
  const clusters = ['Sensors', 'Telemetry', 'Weather', 'Trails', 'Habitats', 'Species', 'Rangers', 'Surveys', 'Alerts', 'Archive', 'Reports', 'Firmware', 'Dispatch', 'Maps'];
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

  for (let i = units.length; i < targetUnits; i++) {
    const cIdx = rand() < 0.6 ? Math.floor(rand() * 6) : Math.floor(rand() * clusters.length);
    const c = clusters[cIdx];
    const type = types[Math.floor(rand() * types.length)];
    const ident = c + '::Unit' + i;
    units.push({ identifier: ident, type, domain_cluster: c, package: 'packs/' + c.toLowerCase(), namespace: c + '::NS' + (i % 7) });
    if (rand() < 0.035) {
      edges.push({ from: ident, from_type: type, to: 'FieldStation', to_type: 'model', via: 'association' });
    }
    if (i > 9 && rand() < 0.45) {
      const peer = units[Math.floor(rand() * i)];
      edges.push({ from: ident, from_type: type, to: peer.identifier, to_type: peer.type, via: rand() < 0.25 ? 'enqueue' : 'call', async: rand() < 0.25 });
    }
  }

  const e2eCert = {
    repository: 'lost-in-the/field-station',
    revision: '5a3908877167a5b8d313479675b9ae09e1e4f40b',
    workingTreeState: 'clean',
    extractionId: 'woods@2.2.0:e2e-v11',
    generation: 'gen_e2e_v11',
    artifactId: 'e2e/field-station/gen_e2e_v11.graph.json'
  };
  const graph = fromWoodsExport({ generation: 'gen_e2e_v11', title: 'Synthetic Field-Station Monolith', snapshotBinding: e2eCert, units, edges });

  const nCtrl = canopyNodeId('ReadingsController', 'controller');
  const nSvc = canopyNodeId('Sensors::Ingest', 'service');
  const nFeed = canopyNodeId('WeatherFeedAPI', 'external');
  const nReading = canopyNodeId('Telemetry::Reading', 'model');
  const nJobA = canopyNodeId('NotifyRangerJob', 'job');
  const nJobB = canopyNodeId('IndexHabitatJob', 'job');
  const nRelay = canopyNodeId('RadioRelayAPI', 'external');
  const nVault = canopyNodeId('Archive::Vault', 'service');

  graph.flows = [{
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
  }];

  graph.states = [{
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
  }];

  return graph;
}

async function run() {
  const map = document.querySelector('canopy-map');
  const params = new URLSearchParams(location.search);
  const unitCount = Number(params.get('units') || '10000');
  const graph = buildSyntheticMonolith(unitCount);

  const eventId = canopyNodeId('Telemetry::ReadingLoggedEvent', 'queue');
  const readingId = canopyNodeId('Telemetry::Reading', 'model');
  const vaultId = canopyNodeId('Archive::Vault', 'service');
  const oldEdgeId = canopyEdgeId(['Telemetry::Reading', 'model'], 'callback', ['Archive::Vault', 'service']);

  const diff = {
    schemaVersion: 'arch.diff.v1',
    baseGeneration: 'gen_e2e_v11',
    title: 'Extract async ReadingLoggedEvent',
    author: { type: 'human', name: 'dev' },
    operations: [
      { opId: 'op1', op: 'add_node', node: { id: eventId, identifier: 'Telemetry::ReadingLoggedEvent', type: 'queue', label: 'ReadingLogged\\u0007Event', memberships: { domainCluster: 'Telemetry', package: 'packs/telemetry' } }, rationale: 'Async pub/sub boundary' },
      { opId: 'op2', op: 'rewire_edge', edgeId: oldEdgeId, expect: { source: readingId, target: vaultId }, newTarget: eventId, newVia: 'enqueue', newAsync: true },
      { opId: 'op3', op: 'add_note', targetId: readingId, text: 'Decouple Archive from Telemetry TX' }
    ]
  };

  await map.setGraph(graph, diff);
  const overviewSlice = map.activeSlice;
  const overviewLayout = map.lastLayout;

  // Test styled standalone SVG & data:-URI PNG under Trusted Types
  const svgCurrent = map.exportSvg('current');
  const svgNoControlChars = !/[\x00-\x08\x0B\x0C\x0E-\x1F]/.test(svgCurrent || '');
  const pngCurrent = await map.exportPng('current');

  // Test Telemetry drill-in
  await map.drillIntoContainer('Telemetry');
  const telemetrySlice = map.activeSlice;

  // Test hub containment on FieldStation
  const stationId = canopyNodeId('FieldStation', 'model');
  await map.focusNeighborhood(stationId);
  const stationSlice = map.activeSlice;

  // Test Reconnect Recovery (remove and reattach same element)
  const parent = map.parentElement;
  map.remove();
  parent.appendChild(map);
  await new Promise((r) => setTimeout(r, 150));
  const cardsAfterReconnect = map.shadowRoot.querySelectorAll('.node-g').length;

  // Test v1.1 Branching Flow, Sequence, and State views
  await map.setView('flow');
  // Click Wave 4 (index 3) so fork split is active for screenshot & verification
  const wave4Btn = map.shadowRoot.querySelectorAll('.step-dot')[3];
  wave4Btn?.click();
  const flowLanesCount = map.shadowRoot.querySelectorAll('.lane-bg').length;
  const flowForkCount = map.shadowRoot.querySelectorAll('.fork-badge').length;

  await map.setView('sequence');
  const seqLifelines = map.shadowRoot.querySelectorAll('.lifeline').length;

  await map.setView('state');
  const stateCards = map.shadowRoot.querySelectorAll('.node-g').length;

  // Leave on Branching Flow Wave 4 for visual inspection screenshot if requested
  if (params.get('shot') === 'flow') {
    await map.setView('flow');
    map.shadowRoot.querySelectorAll('.step-dot')[3]?.click();
  } else {
    await map.setView('architecture');
    await map.loadOverview();
  }

  window.__E2E_RESULT__ = {
    cspViolations: window.__CSP_VIOLATIONS__,
    overview: {
      nodes: overviewSlice.nodes.length,
      edges: overviewSlice.edges.length,
      totalUnits: overviewSlice.truncation.totalUnits,
      engine: overviewLayout.engine,
      layoutMs: overviewLayout.layoutMs
    },
    telemetry: {
      nodes: telemetrySlice.nodes.length,
      hasProposedQueue: telemetrySlice.nodes.some((n) => n.status === 'proposed'),
      hasProposedEdge: telemetrySlice.edges.some((e) => e.status === 'proposed'),
      hasRemovedEdge: telemetrySlice.edges.some((e) => e.status === 'removed')
    },
    stationHub: {
      nodes: stationSlice.nodes.length,
      reason: stationSlice.truncation.reason
    },
    cardsAfterReconnect,
    v11Views: { flowLanesCount, flowForkCount, seqLifelines, stateCards },
    exports: {
      svgValidXml: svgNoControlChars && Boolean(svgCurrent && svgCurrent.startsWith('<svg') && svgCurrent.endsWith('</svg>')),
      svgHasResolvedFill: Boolean(svgCurrent && svgCurrent.includes('fill="#') && !svgCurrent.includes('fill="var(')),
      svgNoHitPolygons: Boolean(svgCurrent && !svgCurrent.includes('edge-path-hit')),
      pngBytes: pngCurrent ? pngCurrent.byteLength : 0
    }
  };
  document.title = 'E2E_DONE';
}

run().catch((err) => {
  window.__E2E_ERROR__ = err instanceof Error ? err.stack || err.message : String(err);
  document.title = 'E2E_ERROR';
});
`;

function startServer(cspMode) {
  return new Promise((resolveServer) => {
    const server = http.createServer((req, res) => {
      const url = new URL(req.url || '/', 'http://127.0.0.1');
      const addr = server.address();
      const baseUrl = `http://127.0.0.1:${addr.port}`;
      const nonce = randomBytes(16).toString('base64');
      res.setHeader('Content-Security-Policy', buildCsp(baseUrl, nonce, cspMode));

      if (url.pathname === '/favicon.ico') { res.statusCode = 204; res.end(); return; }

      const assetPrefix = `/assets/${DIGEST}/`;
      if (url.pathname === '/') {
        res.setHeader('Content-Type', MIME['.html']);
        res.end(`<!DOCTYPE html>
<html lang="en">
<head><meta charset="UTF-8"><title>Canopy E2E</title></head>
<body>
  <canopy-map
    stylesheet-src="${baseUrl}${assetPrefix}canopy.css"
    index-worker-src="${baseUrl}${assetPrefix}canopy-index.worker.js"
    layout-worker-src="${baseUrl}${assetPrefix}canopy-layout.worker.js"
  ><p>No-JS fallback</p></canopy-map>
  <script type="module" nonce="${nonce}" src="${baseUrl}${assetPrefix}harness.js"></script>
</body>
</html>`);
        return;
      }

      if (url.pathname === `${assetPrefix}harness.js`) {
        res.setHeader('Content-Type', MIME['.js']);
        res.end(HARNESS_SCRIPT);
        return;
      }

      if (url.pathname.startsWith(assetPrefix)) {
        const filename = url.pathname.slice(assetPrefix.length);
        // Explicit allowlist — zero path traversal!
        if (!ALLOWED_ASSETS.has(filename)) {
          res.statusCode = 403;
          res.end('Forbidden');
          return;
        }
        const ext = filename.slice(filename.lastIndexOf('.'));
        const data = readFileSync(resolve(distDir, filename));
        res.setHeader('Content-Type', MIME[ext] || 'application/octet-stream');
        res.end(data);
        return;
      }

      res.statusCode = 404;
      res.end('Not found');
    });

    server.listen(0, '127.0.0.1', () => {
      const addr = server.address();
      resolveServer({ server, url: `http://127.0.0.1:${addr.port}` });
    });
  });
}

async function runScenario(browser, label, cspMode, query = '', screenshotPath = null) {
  const { server, url } = await startServer(cspMode);
  const page = await browser.newPage({ viewport: { width: 1120, height: 720 } });
  const consoleErrors = [];
  page.on('pageerror', (err) => consoleErrors.push(err.message));
  page.on('console', (msg) => {
    if (msg.type() === 'error') consoleErrors.push(msg.text());
  });

  try {
    await page.goto(`${url}/${query}`, { waitUntil: 'domcontentloaded' });
    await page.waitForFunction(() => document.title === 'E2E_DONE' || document.title === 'E2E_ERROR', { timeout: 30000 });
    if ((await page.title()) === 'E2E_ERROR') {
      throw new Error(`${label} failed: ${await page.evaluate(() => window.__E2E_ERROR__)}`);
    }
    const result = await page.evaluate(() => window.__E2E_RESULT__);

    // Real Shadow DOM keyboard ArrowDown test inside ARIA role="tree"
    const ariaCheck = await page.evaluate(async () => {
      const map = document.querySelector('canopy-map');
      const sr = map.shadowRoot;
      const outlineBtn = sr.querySelector('[data-action="toggle-outline"]');
      outlineBtn.click();
      const items = [...sr.querySelectorAll('[role="treeitem"]')];
      const tabbableBefore = items.filter((el) => el.tabIndex === 0).length;
      const activeIdx = Math.max(0, items.findIndex((el) => el.tabIndex === 0));
      if (items[activeIdx]) {
        items[activeIdx].focus();
        items[activeIdx].dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowDown', bubbles: true }));
      }
      const focusedAfterArrow = sr.activeElement?.dataset?.treeId ?? null;
      const expectedNextId = items[(activeIdx + 1) % items.length]?.dataset?.treeId ?? null;
      const diffHiddenInFlow = sr.querySelector('[aria-label="Proposal view mode"]')?.classList.contains('hidden') ?? false;
      outlineBtn.click();
      return {
        treeItemCount: items.length,
        singleTabStopOk: tabbableBefore === 1,
        arrowDownMovedFocus: focusedAfterArrow !== null && focusedAfterArrow === expectedNextId,
        diffHiddenInFlow
      };
    });

    // v1.2 Interactive as-is -> to-be Editor verification inside Telemetry container
    const editorCheck = await page.evaluate(async () => {
      const map = document.querySelector('canopy-map');
      const sr = map.shadowRoot;
      let diffEvents = 0;
      map.addEventListener('canopy-diff-change', () => { diffEvents++; });

      await map.setView('architecture');
      await map.drillIntoContainer('Telemetry');
      const opsBefore = map.getDiff()?.operations.length ?? 0;

      // Open Propose editor panel
      sr.querySelector('[data-action="toggle-editor"]').click();
      const editorVisible = !sr.querySelector('.editor-panel').classList.contains('hidden');

      // Switch to + Node tab and propose Telemetry::BatchFlusher
      sr.querySelector('[data-ed-tab="add-node"]').click();
      sr.querySelector('#ed-node-ident').value = 'Telemetry::BatchFlusher';
      sr.querySelector('#ed-node-kind').value = 'job';
      sr.querySelector('#ed-node-rat').value = 'Async batch flush publisher';
      sr.querySelector('[data-ed-form="add-node"]').dispatchEvent(new Event('submit', { cancelable: true, bubbles: true }));
      await new Promise((r) => setTimeout(r, 250));

      const stayedInTelemetry = map.activeSlice?.viewKind === 'container';
      const hasFlusherCard = (map.activeSlice?.nodes ?? []).some((n) => n.label === 'BatchFlusher' && n.status === 'proposed');
      const opsAfterAdd = map.getDiff()?.operations.length ?? 0;

      // Undo & Redo
      await map.undoProposal();
      const opsAfterUndo = map.getDiff()?.operations.length ?? 0;
      await map.redoProposal();
      const opsAfterRedo = map.getDiff()?.operations.length ?? 0;

      // Test Expand toggle + Flow zoom preservation across step changes
      sr.querySelector('[data-action="toggle-expand"]').click();
      const expandWorks = sr.querySelector('.shell').classList.contains('expanded');
      sr.querySelector('[data-action="toggle-expand"]').click();

      await map.setView('flow');
      const camG = sr.querySelector('[data-canopy-camera]');
      const scene = sr.querySelector('svg.scene');
      scene.dispatchEvent(new WheelEvent('wheel', { deltaY: -40, ctrlKey: true, clientX: 400, clientY: 300, bubbles: true, cancelable: true }));
      await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)));
      const zoomBeforeStep = camG.getAttribute('transform');
      sr.querySelectorAll('.step-dot')[3]?.click();
      await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)));
      const zoomAfterStep = camG.getAttribute('transform');
      const zoomPreserved = zoomBeforeStep !== null && zoomBeforeStep === zoomAfterStep;

      // Return to Telemetry with editor open for preview shot
      await map.setView('architecture');
      await map.drillIntoContainer('Telemetry');

      return {
        editorVisible,
        stayedInTelemetry,
        hasFlusherCard,
        opsBefore,
        opsAfterAdd,
        opsAfterUndo,
        opsAfterRedo,
        diffEvents,
        expandWorks,
        zoomPreserved
      };
    });

    // v1.3 WoodsMap overlays (Blast, Flow Overlay, Timeline Scrubber) & Diff Focus check
    const overlayCheck = await page.evaluate(async () => {
      const map = document.querySelector('canopy-map');
      const sr = map.shadowRoot;
      map.setEditMode(false);
      await map.setView('architecture');
      await map.drillIntoContainer('Telemetry');
      const diffFocusCards = sr.querySelectorAll('.node-g').length;

      // Derived/proposed diff slice must NOT inherit base snapshotBinding certificate
      const diffSliceHasCert = Boolean(map.activeSlice?.snapshotBinding);
      const baseCert = map.getGraph()?.meta?.snapshotBinding;
      map.setBlastOverlay({
        label: 'Blast · Proposed Diff Rejected',
        snapshotBinding: baseCert,
        focus: [['Telemetry::Reading', 'model']],
        affected: [{ identifier: 'Telemetry::ReadingLoggedEvent', type: 'queue', distance: 1 }]
      });
      const diffOverlayUnboundReason = sr.querySelector('[data-ov-binding="unbound"]')?.getAttribute('data-ov-reason') ?? null;
      const diffOverlayFocusCount = sr.querySelectorAll('.node-g.ov-focus').length;
      map.clearOverlays();

      // Switch to extracted base graph (no active diff) to test certified overlay binding
      const savedDiff = map.getDiff();
      await map.setDiff(null);
      await map.drillIntoContainer('Telemetry');
      const cert = map.activeSlice?.snapshotBinding;
      const realUnits = (map.activeSlice?.nodes ?? []).filter((n) => !n.synthetic && n.identifier && n.type);
      const u1 = realUnits[0];
      const u2 = realUnits[1];

      map.setBlastOverlay({
        label: `Blast · ${u1.identifier}`,
        snapshotBinding: cert,
        focus: [[u1.identifier, u1.type]],
        affected: [{ identifier: u2.identifier, type: u2.type, distance: 1 }]
      });
      const blastBoundBadge = sr.querySelector('[data-ov-binding="bound"]') !== null;
      const blastRuntimeNotChecked = sr.querySelector('[data-ov-runtime="not_checked"]') !== null;
      const blastFocusCount = sr.querySelectorAll('.node-g.ov-focus').length;
      const blastD1Count = sr.querySelectorAll('.node-g.ov-blast-1').length;

      // Zero-matching-units Blast (wrong type) must NOT show Bound badge or blanket-dim canvas
      map.setBlastOverlay({
        label: 'Blast · Wrong Type',
        snapshotBinding: cert,
        focus: [[u1.identifier, 'nonexistent_type']],
        affected: []
      });
      const zeroMatchReason = sr.querySelector('[data-ov-binding="unbound"]')?.getAttribute('data-ov-reason') ?? null;
      const zeroMatchDimmedCount = sr.querySelectorAll('.node-g.ov-dimmed').length;
      const zeroMatchUnmatchedShown = sr.querySelector('[data-ov-status="blast-unmatched"]') !== null;

      // Unbound overlay (mismatched dirty source state) must fail closed with zero highlights & zero dimming
      map.setBlastOverlay({
        label: 'Blast · Stale Dirty',
        snapshotBinding: { ...cert, workingTreeState: 'dirty', dirtyFingerprint: 'sha256:stale-local' },
        focus: [[u1.identifier, u1.type]],
        affected: [{ identifier: u2.identifier, type: u2.type, distance: 1 }]
      });
      const unboundBadgeReason = sr.querySelector('[data-ov-binding="unbound"]')?.getAttribute('data-ov-reason') ?? null;
      const unboundFocusCount = sr.querySelectorAll('.node-g.ov-focus').length;
      const unboundDimmedCount = sr.querySelectorAll('.node-g.ov-dimmed').length;

      map.setFlowOverlay({
        entryPoint: 'ReadingsController#create',
        snapshotBinding: cert,
        total: 2,
        steps: [
          { position: 1, identifier: u1.identifier, type: u1.type, from: null, to: null },
          { position: 2, identifier: u2.identifier, type: u2.type, from: [u1.identifier, u1.type], to: [u2.identifier, u2.type] }
        ]
      });
      sr.querySelector('[data-ov-action="flow-next"]')?.click();
      const flowCurCount = sr.querySelectorAll('.node-g.ov-flow-cur').length;

      map.setTimelineOverlay({
        snapshotBinding: cert,
        commits: [
          { sha: 'abcdef12', date: '2026-12-01', message: 'Touch u1', units: [[u1.identifier, u1.type]] },
          { sha: 'bcdef123', date: '2026-12-04', message: 'Touch u2', units: [[u2.identifier, u2.type]] }
        ]
      }, { from: 0, to: 1 });
      const timelineHitCount = sr.querySelectorAll('.node-g.ov-timeline').length;

      // 4892031774: contradictory embedded + range certificate in setTimelineOverlay must fail closed
      map.setTimelineOverlay(
        {
          snapshotBinding: { ...cert, repository: 'other/repo' },
          commits: [{ sha: 'abcdef12', date: '2026-12-01', message: 'Touch u1', units: [[u1.identifier, u1.type]] }]
        },
        { from: 0, to: 0, snapshotBinding: cert }
      );
      const timelineConflictUnbound = map.getOverlayBinding()?.bound === false && sr.querySelectorAll('.node-g.ov-timeline').length === 0;

      // Bare commit array + valid range.snapshotBinding remains supported
      map.setTimelineOverlay(
        [
          { sha: 'abcdef12', date: '2026-12-01', message: 'Touch u1', units: [[u1.identifier, u1.type]] },
          { sha: 'ccdef456', date: '2026-12-05', message: 'Touch missing', units: [['Missing::Ghost', 'model']] }
        ],
        { from: 0, to: 1, snapshotBinding: cert }
      );
      const bareTimelineBound = map.getOverlayBinding()?.bound === true;

      // 4892031808, 4892031818, 4892031832: timeline scrub updates badge on input without replacing slider,
      // refreshes open Markdown export on change, and restores slider keyboard focus
      const exportToggleBtn = sr.querySelector('[data-action="toggle-export"]');
      exportToggleBtn?.click();
      const exportBeforeScrub = sr.querySelector('.export-pre')?.textContent ?? '';
      const fromSlider = sr.querySelector('input[data-ov-input="timeline-from"]');
      fromSlider?.focus();
      if (fromSlider) {
        fromSlider.value = '1';
        fromSlider.dispatchEvent(new Event('input', { bubbles: true }));
      }
      const sliderKeptOnInput = sr.querySelector('input[data-ov-input="timeline-from"]') === fromSlider;
      const badgeUpdatedOnInput = sr.querySelector('[data-ov-binding]')?.getAttribute('data-ov-binding') === 'unbound';
      fromSlider?.dispatchEvent(new Event('change', { bubbles: true }));
      const exportAfterScrub = sr.querySelector('.export-pre')?.textContent ?? '';
      const exportRefreshedOnCommit =
        exportBeforeScrub.includes('Overlay binding: **Bound**') &&
        exportAfterScrub.includes('Overlay binding: **Unbound** (`no_matching_units`)') &&
        !exportAfterScrub.includes('Overlay binding: **Bound**');
      const sliderFocusRestored = sr.activeElement?.getAttribute('data-ov-input') === 'timeline-from';
      exportToggleBtn?.click();

      map.clearOverlays();
      await map.setDiff(savedDiff);
      await map.drillIntoContainer('Telemetry');
      // In Diff mode, overlay bar shows live Diff Scorecard + Blink As-Is toggle (with real contrast!)
      sr.querySelector('[data-action="blink-asis"]')?.click();
      const activeBlinkBtn = sr.querySelector('[data-action="blink-asis"]');
      const blinkActive = sr.querySelector('svg.scene')?.classList.contains('blink-asis') ?? false;
      const blinkStyle = activeBlinkBtn ? getComputedStyle(activeBlinkBtn) : null;
      const blinkContrastOk = Boolean(
        blinkStyle?.color &&
        blinkStyle.backgroundColor &&
        blinkStyle.color !== blinkStyle.backgroundColor
      );
      activeBlinkBtn?.click();

      // CVD Safe visibly changes proposed/removed palette tokens
      const freshBefore = getComputedStyle(map).getPropertyValue('--c-fresh').trim();
      map.setAttribute('data-cvd', 'on');
      const freshCvd = getComputedStyle(map).getPropertyValue('--c-fresh').trim();
      map.removeAttribute('data-cvd');
      const cvdChanged = Boolean(freshBefore && freshCvd && freshBefore !== freshCvd);

      // ? Legend popover opens & closes cleanly
      sr.querySelector('[data-action="toggle-legend"]')?.click();
      const legendOpened = !(sr.querySelector('.legend-popover')?.classList.contains('hidden') ?? true);
      sr.querySelector('[data-action="toggle-legend"]')?.click();

      // Overview Matrix & Boundaries toggle (pure SVG DSM + column headers + all-containers list, 0 CSP violations)
      await map.loadOverview();
      await map.setOverviewMatrixMode(true);
      const dsmVisible = !(sr.querySelector('.atlas-layer')?.classList.contains('hidden') ?? true);
      const dsmRowCount = sr.querySelectorAll('.dir-row').length;
      const dsmHasHeaders = Boolean(sr.querySelector('.dir-head'));
      await map.setOverviewMatrixMode(false);

      return {
        diffFocusCards,
        diffSliceHasCert,
        diffOverlayUnboundReason,
        diffOverlayFocusCount,
        blastBoundBadge,
        blastRuntimeNotChecked,
        blastFocusCount,
        blastD1Count,
        zeroMatchReason,
        zeroMatchDimmedCount,
        zeroMatchUnmatchedShown,
        unboundBadgeReason,
        unboundFocusCount,
        unboundDimmedCount,
        flowCurCount,
        timelineHitCount,
        timelineConflictUnbound,
        bareTimelineBound,
        sliderKeptOnInput,
        badgeUpdatedOnInput,
        exportRefreshedOnCommit,
        sliderFocusRestored,
        blinkActive,
        blinkContrastOk,
        cvdChanged,
        legendOpened,
        dsmVisible,
        dsmRowCount,
        dsmHasHeaders
      };
    });

    // Save a dedicated v1.2 editor screenshot when requested, then restore Flow shot if requested
    if (screenshotPath && query.includes('shot=flow')) {
      await page.screenshot({ path: resolve(distDir, 'e2e-editor-preview.png') });
      await page.evaluate(async () => {
        const map = document.querySelector('canopy-map');
        map.setEditMode(false);
        await map.setView('flow');
        map.shadowRoot.querySelectorAll('.step-dot')[3]?.click();
      });
      await new Promise((r) => setTimeout(r, 120));
    }

    if (screenshotPath) {
      await page.screenshot({ path: screenshotPath });
    }
    return { label, consoleErrors, result, ariaCheck, editorCheck, overlayCheck };
  } finally {
    await page.close();
    server.close();
  }
}

const chromiumCandidates = [
  process.env.CHROMIUM_PATH,
  '/usr/bin/chromium',
  '/usr/bin/chromium-browser',
  '/usr/bin/google-chrome'
].filter(Boolean);
const executablePath = chromiumCandidates.find((p) => existsSync(p));

const browser = await chromium.launch({
  ...(executablePath ? { executablePath } : {}),
  headless: true,
  args: ['--no-sandbox', '--disable-gpu']
});

try {
  const strictTT = await runScenario(
    browser,
    'Strict CSP + Trusted Types (10k units + Shadow DOM + v1.1 Views)',
    'trusted-types',
    '?units=10000&shot=flow',
    resolve(distDir, 'e2e-flow-preview.png')
  );
  const blockedRes = await runScenario(
    browser,
    'Hostile CSP (worker-src none -> grid-fallback resilience)',
    'block-workers',
    '?units=1500'
  );

  console.log(`\n================ CANOPY v${pkg.version} E2E, CSP & TRUSTED TYPES ================`);
  console.log('\n1)', strictTT.label);
  console.log('   CSP + Trusted Types violations:', strictTT.result.cspViolations.length);
  console.log('   Console errors:', strictTT.consoleErrors.length, strictTT.consoleErrors);
  console.log('   ARIA Shadow DOM keyboard check:', JSON.stringify(strictTT.ariaCheck));
  console.log('   Interactive Editor check:', JSON.stringify(strictTT.editorCheck));
  console.log('   Overlays, Contrast, CVD & DSM check:', JSON.stringify(strictTT.overlayCheck));
  console.log('   Metrics:', JSON.stringify(strictTT.result, null, 2));

  console.log('\n2)', blockedRes.label);
  console.log('   Fallback engine:', blockedRes.result.overview.engine);
  console.log('   Rendered nodes:', blockedRes.result.overview.nodes);
  const onlyWorkerViolations = blockedRes.result.cspViolations.every((v) => v.directive.startsWith('worker-src'));
  console.log('   Only worker-src violations:', onlyWorkerViolations);

  console.log('\n3) Workspace Portal (CANOPY_BASE_PATH + flat small map + multi-flow/sequence scenario + lifelines SVG export)');
  const { startWorkspaceServer } = await import(resolve(distDir, 'canopy-node.esm.js'));
  const wsDir = mkdtempSync(join(tmpdir(), 'canopy-e2e-ws-'));
  writeFileSync(
    join(wsDir, 'checkout.canopy.json'),
    JSON.stringify({
      $schema: 'canopy.author.v1',
      title: 'Checkout Workspace E2E',
      description: 'Standalone checkout flow.',
      preset: 'c4',
      annotations: [{ title: 'Core API', target: 'api', kind: 'decision', body: 'Handles checkout.' }],
      nodes: [
        { key: 'web', label: 'Web UI', kind: 'client', group: 'Edge & API' },
        { key: 'api', label: 'Checkout API', kind: 'service', group: 'Checkout' },
        { key: 'db', label: 'Orders DB', kind: 'database', group: 'Checkout' },
        { key: 'ext', label: 'Stripe API', kind: 'external' }
      ],
      edges: [
        { from: 'web', to: 'api', via: 'HTTPS' },
        { from: 'api', to: 'db', via: 'SQL' },
        { from: 'api', to: 'ext', via: 'charge' }
      ],
      flows: [
        {
          id: 'flow-a',
          title: 'Flow A Checkout',
          scenarios: [
            { id: 'happy', label: 'Happy Path', conditions: { retry: false } },
            { id: 'retry', label: 'With External', conditions: { retry: true } }
          ],
          spans: [
            { id: 's1', parentId: null, order: 1, from: 'web', to: 'api', kind: 'call', label: 'POST /orders', evidence: 'declared' },
            { id: 's2', parentId: 's1', order: 1, boundary: 'transaction', from: 'api', to: 'db', kind: 'call', label: 'INSERT order', evidence: 'declared', attributes: { txState: 'open' } },
            { id: 's3', parentId: 's1', order: 2, fragment: 'opt', condition: 'retry', from: 'api', to: 'ext', kind: 'external', label: 'Charge card', evidence: 'declared' }
          ]
        },
        {
          id: 'flow-b',
          title: 'Flow B Refund',
          steps: [{ from: 'web', to: 'api', label: 'POST /refund' }]
        }
      ]
    }),
    'utf8'
  );
  writeFileSync(
    join(wsDir, 'checkout-cache.canopy.diff.json'),
    JSON.stringify({
      $schema: 'canopy.diff.author.v1',
      target: 'checkout.canopy.json',
      title: 'Add Redis Cache',
      operations: [
        { op: 'add_node', key: 'redis', label: 'Redis', kind: 'cache', group: 'Checkout' },
        { op: 'add_edge', from: 'api', to: 'redis', via: 'GET' }
      ]
    }),
    'utf8'
  );

  const wsHandle = await startWorkspaceServer({
    dataDir: wsDir,
    distDir,
    host: '127.0.0.1',
    port: 0,
    basePath: '/canopy',
    pollMs: 5000
  });
  let portalCheck = null;
  const portalCspViolations = [];
  const portalConsoleErrors = [];
  try {
    const pCtx = await browser.newContext({ viewport: { width: 1440, height: 900 } });
    const pPage = await pCtx.newPage();
    pPage.on('console', (msg) => { if (msg.type() === 'error') portalConsoleErrors.push(msg.text()); });
    pPage.on('pageerror', (err) => portalConsoleErrors.push(err.message));
    await pPage.exposeFunction('__recordPortalCsp', (v) => portalCspViolations.push(v));
    await pPage.addInitScript(() => {
      document.addEventListener('securitypolicyviolation', (ev) => {
        window.__recordPortalCsp({ directive: ev.violatedDirective, blocked: ev.blockedURI });
      });
    });
    await pPage.goto(`${wsHandle.url}#doc=checkout`, { waitUntil: 'domcontentloaded' });
    await pPage.waitForFunction(() => {
      const m = document.getElementById('canopy');
      return m?.shadowRoot?.querySelectorAll('.node-g').length === 4;
    }, { timeout: 15000 });

    portalCheck = await pPage.evaluate(async () => {
      const m = document.getElementById('canopy');
      const initialEngine = m.lastLayout?.engine;
      const initialViewKind = m.activeSlice?.viewKind;
      const initialCards = m.shadowRoot.querySelectorAll('.node-g').length;

      // Test annotation focus -> selectNode
      const annBtn = document.querySelector('.ann-jump');
      annBtn?.click();
      await new Promise((r) => setTimeout(r, 120));
      const hasSelected = m.shadowRoot.querySelectorAll('.node-g.selected').length === 1;

      // Switch to Sequence view -> check Flow switcher + Scenario filter bar + TX box + lifelines in exported SVG
      await m.setView('sequence');
      await new Promise((r) => setTimeout(r, 120));
      const flowButtons = m.shadowRoot.querySelectorAll('[data-flow-index]').length;
      const scenarioButtons = m.shadowRoot.querySelectorAll('[data-scenario-id]').length;
      const txBoxesAll = m.shadowRoot.querySelectorAll('.tx-box').length;
      const actorsAll = m.shadowRoot.querySelectorAll('.lifeline').length;

      // Filter to Happy Path scenario -> should prune Stripe actor from 4 -> 3
      m.setActiveScenario('happy');
      await new Promise((r) => setTimeout(r, 80));
      const actorsHappy = m.shadowRoot.querySelectorAll('.lifeline').length;

      // Export standalone Sequence SVG -> MUST include styled .lifeline stroke & .tx-box!
      const seqSvg = m.exportSvg('current');
      const seqSvgHasLifelineStroke = /class="lifeline"[^>]*stroke="|stroke="[^"]*"[^>]*class="lifeline"/.test(seqSvg);
      const seqSvgHasTxBox = /class="tx-box"[^>]*stroke="|stroke="[^"]*"[^>]*class="tx-box"/.test(seqSvg);

      // Switch to Flow B via setActiveFlow
      m.setActiveFlow(1);
      await new Promise((r) => setTimeout(r, 80));
      const switchedTitle = m.shadowRoot.querySelector('.crumb')?.textContent ?? '';

      return {
        initialEngine,
        initialViewKind,
        initialCards,
        hasSelected,
        flowButtons,
        scenarioButtons,
        txBoxesAll,
        actorsAll,
        actorsHappy,
        seqSvgHasLifelineStroke,
        seqSvgHasTxBox,
        switchedToFlowB: switchedTitle.includes('Flow B Refund')
      };
    });
    await pCtx.close();
  } finally {
    await wsHandle.close();
    rmSync(wsDir, { recursive: true, force: true });
  }
  console.log('   Portal CSP + TT violations:', portalCspViolations.length);
  console.log('   Portal console errors:', portalConsoleErrors.length, portalConsoleErrors);
  console.log('   Portal check:', JSON.stringify(portalCheck));

  console.log('\n4) Zero-JS Static HTML Docs (file:// drill-in + strict script-src/style-src CSP folder check)');
  const { exportGraphToHtmlString, exportWorkspaceToHtmlDir, compileAuthoringDoc } = await import(resolve(distDir, 'canopy-node.esm.js'));
  const staticTmp = mkdtempSync(join(tmpdir(), 'canopy-e2e-static-'));
  const staticWs = join(staticTmp, 'ws');
  const staticSite = join(staticTmp, 'site');
  const singleFilePath = join(staticTmp, 'checkout.html');
  mkdirSync(staticWs, { recursive: true });
  const staticSample = {
    $schema: 'canopy.author.v1',
    title: 'Static Doc E2E',
    preset: 'c4',
    groups: { edge: 'Edge API', core: 'Core Domain' },
    nodes: [
      { key: 'web', label: 'Web', kind: 'client', group: 'edge' },
      { key: 'api', label: 'API', kind: 'service', group: 'core' },
      { key: 'db', label: 'DB', kind: 'database', group: 'core' }
    ],
    edges: [
      { from: 'web', to: 'api', via: 'HTTPS' },
      { from: 'api', to: 'db', via: 'SQL' }
    ],
    flows: [{ id: 'f1', title: 'Main Flow', steps: [{ from: 'web', to: 'api', label: 'req' }, { from: 'api', to: 'db', label: 'sql', boundary: 'transaction' }] }]
  };
  writeFileSync(join(staticWs, 'checkout.canopy.json'), JSON.stringify(staticSample), 'utf8');
  const compiledStatic = compileAuthoringDoc(staticSample).graph;
  writeFileSync(singleFilePath, await exportGraphToHtmlString(compiledStatic, { theme: 'dark', svgTheme: 'dark' }), 'utf8');
  await exportWorkspaceToHtmlDir(staticWs, staticSite, { theme: 'dark', svgTheme: 'dark' });

  let staticFileCheck = null;
  const staticFileErrors = [];
  const staticCspViolations = [];
  const staticHttpErrors = [];
  const staticServer = http.createServer((req, res) => {
    const p = new URL(req.url || '/', 'http://localhost').pathname;
    if (p === '/favicon.ico') {
      res.writeHead(204);
      res.end();
      return;
    }
    const rel = p === '/' ? 'index.html' : p.slice(1);
    const full = resolve(staticSite, rel);
    if (!full.startsWith(staticSite) || !existsSync(full)) {
      res.writeHead(404);
      res.end('Not found');
      return;
    }
    const ext = full.endsWith('.css') ? 'text/css; charset=utf-8' : 'text/html; charset=utf-8';
    res.writeHead(200, {
      'Content-Type': ext,
      'Content-Security-Policy': "default-src 'none'; style-src 'self'; img-src 'self' data:"
    });
    res.end(readFileSync(full));
  });
  await new Promise((r) => staticServer.listen(0, '127.0.0.1', r));
  const staticPort = staticServer.address().port;

  try {
    // 4a. Direct file:// check (drill-in from Grouped Overview SVG card -> Container panel!)
    const fCtx = await browser.newContext({ viewport: { width: 1280, height: 800 } });
    const fPage = await fCtx.newPage();
    fPage.on('console', (msg) => { if (msg.type() === 'error') staticFileErrors.push(msg.text()); });
    fPage.on('pageerror', (err) => staticFileErrors.push(err.message));
    await fPage.goto(`file://${singleFilePath}`, { waitUntil: 'load' });
    const defaultVisible = await fPage.evaluate(() => getComputedStyle(document.getElementById('overview')).display !== 'none');
    await fPage.click('a.nav-link[href="#grouped-overview"]');
    const groupedVisible = await fPage.evaluate(() => getComputedStyle(document.getElementById('grouped-overview')).display !== 'none');
    await fPage.click('#grouped-overview a.canopy-card-link[href="#container-core-domain"]');
    const containerVisible = await fPage.evaluate(() => {
      const sec = document.getElementById('container-core-domain');
      const markerCount = sec?.querySelectorAll('marker').length ?? 0;
      return getComputedStyle(sec).display !== 'none' && markerCount >= 5;
    });
    await fCtx.close();

    // 4b. Folder mode under hostile script-src none / style-src self CSP
    const hCtx = await browser.newContext({ viewport: { width: 1280, height: 800 } });
    const hPage = await hCtx.newPage();
    hPage.on('console', (msg) => { if (msg.type() === 'error') staticHttpErrors.push(msg.text()); });
    hPage.on('pageerror', (err) => staticHttpErrors.push(err.message));
    await hPage.exposeFunction('__recordStaticCsp', (v) => staticCspViolations.push(v));
    await hPage.addInitScript(() => {
      document.addEventListener('securitypolicyviolation', (ev) => {
        window.__recordStaticCsp({ directive: ev.violatedDirective, blocked: ev.blockedURI });
      });
    });
    await hPage.goto(`http://127.0.0.1:${staticPort}/maps/checkout.html`, { waitUntil: 'load' });
    const strictFolderStyled = await hPage.evaluate(() => getComputedStyle(document.getElementById('overview')).display !== 'none');
    await hCtx.close();

    staticFileCheck = { defaultVisible, groupedVisible, containerVisible, strictFolderStyled };
  } finally {
    await new Promise((r) => staticServer.close(r));
    rmSync(staticTmp, { recursive: true, force: true });
  }
  console.log('   Static file:// errors:', staticFileErrors.length);
  console.log('   Static strict-CSP violations:', staticCspViolations.length, 'HTTP errors:', staticHttpErrors.length);
  console.log('   Static HTML check:', JSON.stringify(staticFileCheck));

  const ok =
    strictTT.result.cspViolations.length === 0 &&
    strictTT.consoleErrors.length === 0 &&
    strictTT.result.overview.engine === 'elk-worker' &&
    strictTT.result.overview.totalUnits >= 10000 &&
    strictTT.result.telemetry.hasProposedQueue &&
    strictTT.result.telemetry.hasProposedEdge &&
    strictTT.result.telemetry.hasRemovedEdge &&
    strictTT.result.stationHub.reason.includes('Hub containment active') &&
    strictTT.result.cardsAfterReconnect > 0 &&
    strictTT.result.v11Views.flowLanesCount === 5 &&
    strictTT.result.v11Views.flowForkCount === 1 &&
    strictTT.result.v11Views.seqLifelines === 8 &&
    strictTT.result.v11Views.stateCards === 4 &&
    strictTT.result.exports.svgValidXml &&
    strictTT.result.exports.svgHasResolvedFill &&
    strictTT.result.exports.svgNoHitPolygons &&
    strictTT.result.exports.pngBytes > 20000 &&
    strictTT.ariaCheck.treeItemCount === 5 &&
    strictTT.ariaCheck.diffHiddenInFlow &&
    strictTT.ariaCheck.singleTabStopOk &&
    strictTT.ariaCheck.arrowDownMovedFocus &&
    strictTT.editorCheck.editorVisible &&
    strictTT.editorCheck.stayedInTelemetry &&
    strictTT.editorCheck.hasFlusherCard &&
    strictTT.editorCheck.opsAfterAdd === strictTT.editorCheck.opsBefore + 1 &&
    strictTT.editorCheck.opsAfterUndo === strictTT.editorCheck.opsBefore &&
    strictTT.editorCheck.opsAfterRedo === strictTT.editorCheck.opsBefore + 1 &&
    strictTT.editorCheck.diffEvents >= 3 &&
    strictTT.editorCheck.expandWorks &&
    strictTT.editorCheck.zoomPreserved &&
    strictTT.overlayCheck.diffFocusCards > 0 &&
    !strictTT.overlayCheck.diffSliceHasCert &&
    strictTT.overlayCheck.diffOverlayUnboundReason === 'missing_target_certificate' &&
    strictTT.overlayCheck.diffOverlayFocusCount === 0 &&
    strictTT.overlayCheck.blastBoundBadge &&
    strictTT.overlayCheck.blastRuntimeNotChecked &&
    strictTT.overlayCheck.blastFocusCount === 1 &&
    strictTT.overlayCheck.blastD1Count === 1 &&
    strictTT.overlayCheck.zeroMatchReason === 'no_matching_units' &&
    strictTT.overlayCheck.zeroMatchDimmedCount === 0 &&
    strictTT.overlayCheck.zeroMatchUnmatchedShown &&
    strictTT.overlayCheck.unboundBadgeReason === 'source_state_mismatch' &&
    strictTT.overlayCheck.unboundFocusCount === 0 &&
    strictTT.overlayCheck.unboundDimmedCount === 0 &&
    strictTT.overlayCheck.flowCurCount === 1 &&
    strictTT.overlayCheck.timelineHitCount === 2 &&
    strictTT.overlayCheck.timelineConflictUnbound &&
    strictTT.overlayCheck.bareTimelineBound &&
    strictTT.overlayCheck.sliderKeptOnInput &&
    strictTT.overlayCheck.badgeUpdatedOnInput &&
    strictTT.overlayCheck.exportRefreshedOnCommit &&
    strictTT.overlayCheck.sliderFocusRestored &&
    strictTT.overlayCheck.blinkActive &&
    strictTT.overlayCheck.blinkContrastOk &&
    strictTT.overlayCheck.cvdChanged &&
    strictTT.overlayCheck.legendOpened &&
    strictTT.overlayCheck.dsmVisible &&
    strictTT.overlayCheck.dsmRowCount >= 10 &&
    strictTT.overlayCheck.dsmHasHeaders &&
    blockedRes.result.overview.engine === 'grid-fallback' &&
    onlyWorkerViolations &&
    portalCspViolations.length === 0 &&
    portalConsoleErrors.length === 0 &&
    portalCheck?.initialEngine === 'elk-worker' &&
    portalCheck?.initialViewKind === 'full' &&
    portalCheck?.initialCards === 4 &&
    portalCheck?.hasSelected &&
    portalCheck?.flowButtons === 2 &&
    portalCheck?.scenarioButtons === 3 &&
    portalCheck?.txBoxesAll === 1 &&
    portalCheck?.actorsAll === 4 &&
    portalCheck?.actorsHappy === 3 &&
    portalCheck?.seqSvgHasLifelineStroke &&
    portalCheck?.seqSvgHasTxBox &&
    portalCheck?.switchedToFlowB &&
    staticFileErrors.length === 0 &&
    staticCspViolations.length === 0 &&
    staticHttpErrors.length === 0 &&
    staticFileCheck?.defaultVisible &&
    staticFileCheck?.groupedVisible &&
    staticFileCheck?.containerVisible &&
    staticFileCheck?.strictFolderStyled;

  if (!ok) {
    console.error(`\nv${pkg.version} E2E & TRUSTED TYPES ACCEPTANCE FAILED!`);
    process.exit(1);
  }
  console.log(`\nALL v${pkg.version} E2E, STRICT-CSP & TRUSTED TYPES ACCEPTANCE GATES PASSED!`);
} finally {
  await browser.close();
}
