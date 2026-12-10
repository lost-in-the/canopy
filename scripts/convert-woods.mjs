#!/usr/bin/env node

import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { parseArgs } from 'node:util';
import { fromWoodsPublishedGraph, GraphIndex, validateGraph } from '../dist/canopy-core.esm.js';

const { values } = parseArgs({
  options: {
    dir: { type: 'string' },
    out: { type: 'string' },
    title: { type: 'string' },
    'exclude-types': { type: 'string' }
  }
});

if (!values.dir || !values.out) {
  console.error('Usage: node scripts/convert-woods.mjs --dir <woods payload gen-N dir> --out <graph.json> [--title "..."] [--exclude-types ruby_method,ruby_file]');
  process.exit(1);
}

const payloadDir = resolve(values.dir);
const outPath = resolve(values.out);
const depPath = resolve(payloadDir, 'dependency_graph.json');
const analysisPath = resolve(payloadDir, 'graph_analysis.json');
const manifestPath = resolve(payloadDir, 'manifest.json');

if (!existsSync(depPath)) {
  console.error(`Missing dependency_graph.json in ${payloadDir}`);
  process.exit(1);
}

const dependencyGraph = JSON.parse(readFileSync(depPath, 'utf8'));
const graphAnalysis = existsSync(analysisPath) ? JSON.parse(readFileSync(analysisPath, 'utf8')) : null;
const manifest = existsSync(manifestPath) ? JSON.parse(readFileSync(manifestPath, 'utf8')) : null;
const excludeTypes = values['exclude-types']
  ? values['exclude-types'].split(',').map((s) => s.trim()).filter(Boolean)
  : [];

const t0 = performance.now();
const graph = fromWoodsPublishedGraph({
  dependencyGraph,
  graphAnalysis,
  manifest,
  title: values.title || 'Woods Published Index',
  excludeTypes
});
const check = validateGraph(graph);
if (!check.valid) {
  console.error('Converted graph failed validateGraph():', check.issues.slice(0, 5));
  process.exit(1);
}

const idx = new GraphIndex(graph);
const overview = idx.sliceOverview({ groupingMode: 'domainCluster' });
const elapsedMs = (performance.now() - t0).toFixed(1);

mkdirSync(dirname(outPath), { recursive: true });
writeFileSync(outPath, JSON.stringify(graph));

console.log(
  `Converted ${graph.nodes.length.toLocaleString()} nodes & ${graph.edges.length.toLocaleString()} edges ` +
  `(overview: ${overview.nodes.length} groups, ${overview.edges.length} bundles) in ${elapsedMs}ms -> ${outPath}`
);
