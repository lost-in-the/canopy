export interface RawUnit {
  id: string;
  identifier: string;
  type: 'model' | 'controller' | 'service' | 'job' | 'mailer' | 'component' | 'table' | 'external';
  domainCluster: string;
  packageName: string;
  namespace: string;
}

export interface RawEdge {
  id: string;
  source: string;
  target: string;
  via: string;
  async: boolean;
  evidence: 'static' | 'inferred';
}

export interface MonolithFixture {
  generation: string;
  units: RawUnit[];
  edges: RawEdge[];
}

// Deterministic PRNG (Mulberry32) so every benchmark run is 100% reproducible
function mulberry32(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a |= 0;
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function fnv1aHex(input: string): string {
  let h1 = 0x811c9dc5;
  let h2 = 0x9e3779b9;
  for (let i = 0; i < input.length; i++) {
    const c = input.charCodeAt(i);
    h1 = Math.imul(h1 ^ c, 0x01000193);
    h2 = Math.imul(h2 ^ (c + i), 0x85ebca6b);
  }
  return ((h1 >>> 0).toString(16).padStart(8, '0') + (h2 >>> 0).toString(16).padStart(8, '0'));
}

export function nodeId(type: string, identifier: string): string {
  return `n_${fnv1aHex(`${type}:${identifier}`)}`;
}

export function edgeId(from: string, via: string, to: string): string {
  return `e_${fnv1aHex(`${from}|${via}|${to}`)}`;
}

const DOMAIN_CLUSTERS = [
  'Sensors', 'Telemetry', 'Weather', 'Trails', 'Habitats', 'Species',
  'Rangers', 'Surveys', 'Alerts', 'Archive', 'Reports',
  'Firmware', 'Dispatch', 'Maps'
];

const TYPES: RawUnit['type'][] = [
  'model', 'controller', 'service', 'job', 'mailer', 'component', 'table', 'external'
];

const VIAS = ['association', 'call', 'enqueue', 'sql_fk', 'callback', 'inferred'];

export function generateMonolithFixture(targetUnits = 10000): MonolithFixture {
  const rand = mulberry32(20261204);
  const units: RawUnit[] = [];
  const edges: RawEdge[] = [];
  const seenEdges = new Set<string>();

  const pushEdge = (src: string, tgt: string, via: string, asyncFlag = false, evidence: 'static' | 'inferred' = 'static') => {
    if (src === tgt) return;
    const id = edgeId(src, via, tgt);
    if (seenEdges.has(id)) return;
    seenEdges.add(id);
    edges.push({ id, source: src, target: tgt, via, async: asyncFlag, evidence });
  };

  // Seed two high-degree hub models: FieldStation and SensorNode
  const stationId = nodeId('model', 'FieldStation');
  const sensorId = nodeId('model', 'SensorNode');
  const readingId = nodeId('model', 'Telemetry::Reading');

  units.push(
    { id: stationId, identifier: 'FieldStation', type: 'model', domainCluster: 'Rangers', packageName: 'packs/rangers', namespace: 'Root' },
    { id: sensorId, identifier: 'SensorNode', type: 'model', domainCluster: 'Sensors', packageName: 'packs/sensors', namespace: 'Root' },
    { id: readingId, identifier: 'Telemetry::Reading', type: 'model', domainCluster: 'Telemetry', packageName: 'packs/telemetry', namespace: 'Telemetry' }
  );

  // Build 100 synthetic namespaces across 14 domain clusters up to targetUnits
  const namespaces: string[] = [];
  for (let i = 0; i < 100; i++) {
    const cluster = DOMAIN_CLUSTERS[i % DOMAIN_CLUSTERS.length]!;
    namespaces.push(i < 14 ? cluster : `${cluster}::Sub${i}`);
  }

  for (let i = units.length; i < targetUnits; i++) {
    // Power-law-ish distribution across clusters (first 6 domains are heavier)
    const clusterIdx = rand() < 0.65
      ? Math.floor(rand() * 6)
      : Math.floor(rand() * DOMAIN_CLUSTERS.length);
    const domainCluster = DOMAIN_CLUSTERS[clusterIdx]!;
    const nsIdx = clusterIdx + Math.floor(rand() * 7) * 14;
    const namespace = namespaces[nsIdx % namespaces.length]!;
    const type = TYPES[Math.floor(rand() * (TYPES.length - 1))]!;
    const identifier = `${namespace}::Unit${i}`;
    units.push({
      id: nodeId(type, identifier),
      identifier,
      type,
      domainCluster,
      packageName: `packs/${domainCluster.toLowerCase()}`,
      namespace
    });
  }

  // Add realistic intra-domain + cross-domain edges (~38,000 edges total) + cycles + god-model fan-in
  const byCluster = new Map<string, RawUnit[]>();
  for (const u of units) {
    let arr = byCluster.get(u.domainCluster);
    if (!arr) { arr = []; byCluster.set(u.domainCluster, arr); }
    arr.push(u);
  }

  for (let i = 3; i < units.length; i++) {
    const u = units[i]!;
    const same = byCluster.get(u.domainCluster)!;
    // 2 intra-domain edges
    for (let k = 0; k < 2; k++) {
      const t = same[Math.floor(rand() * same.length)]!;
      const via = VIAS[Math.floor(rand() * VIAS.length)]!;
      pushEdge(u.id, t.id, via, via === 'enqueue', via === 'inferred' ? 'inferred' : 'static');
    }
    // 1 cross-domain edge ~55% of the time (creating real cross-package cycles)
    if (rand() < 0.55) {
      const t = units[Math.floor(rand() * units.length)]!;
      const via = VIAS[Math.floor(rand() * VIAS.length)]!;
      pushEdge(u.id, t.id, via, via === 'enqueue', via === 'inferred' ? 'inferred' : 'static');
    }
    // High-degree hub connectivity (~3% of units connect to FieldStation or SensorNode => ~350+ edges each!)
    if (rand() < 0.03) {
      pushEdge(u.id, stationId, 'association', false, 'static');
    }
    if (rand() < 0.022) {
      pushEdge(u.id, sensorId, 'association', false, 'static');
    }
  }

  // Explicit cross-package cycle: Sensors -> Telemetry -> Archive -> Sensors
  const telemetryUnits = byCluster.get('Telemetry')!;
  const sensorUnits = byCluster.get('Sensors')!;
  const archiveUnits = byCluster.get('Archive')!;
  pushEdge(sensorUnits[0]!.id, telemetryUnits[0]!.id, 'call', false, 'static');
  pushEdge(telemetryUnits[0]!.id, archiveUnits[0]!.id, 'enqueue', true, 'static');
  pushEdge(archiveUnits[0]!.id, sensorUnits[0]!.id, 'inferred', false, 'inferred');

  return { generation: 'gen_spike_8df0a74', units, edges };
}
