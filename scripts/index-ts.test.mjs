import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { expect, test } from 'vitest';

const script = fileURLToPath(new URL('./index-ts.mjs', import.meta.url));

function withProject(files, run) {
  const cwd = mkdtempSync(join(tmpdir(), 'canopy-index-ts-'));
  try {
    for (const [name, contents] of Object.entries(files)) {
      const path = join(cwd, name);
      mkdirSync(dirname(path), { recursive: true });
      writeFileSync(path, contents);
    }
    function index(out = 'maps/graph.json') {
      const result = spawnSync(process.execPath, [script, '--root', 'src', '--out', out], { cwd, encoding: 'utf8' });
      expect(result.status, result.stderr).toBe(0);
      expect(result.stdout).toContain('validateGraph passed');
      const json = readFileSync(join(cwd, out), 'utf8');
      return { ...result, json, graph: JSON.parse(json) };
    }
    run(index);
  } finally {
    rmSync(cwd, { recursive: true, force: true });
  }
}

function references({ nodes, edges }) {
  const names = new Map(nodes.map((node) => [node.id, node.identifier]));
  return edges.map(({ source, target, via, async }) => [names.get(source), via, names.get(target), async]);
}

test('indexes a mixed project, resolves aliases and JS extensions, and marks only runtime cycles', () => {
  withProject({
    'package.json': '{ "name": "fixture" }',
    'base.json': '{ "compilerOptions": { "module": "Preserve", "strict": true, "noLib": true, "types": [] } }',
    'tsconfig.json': '{ "extends": "./base.json", "compilerOptions": { "paths": { "#models/*": ["./src/models/*"] } } }',
    'src/models/package.json': '{ "name": "@fixture/models" }',
    'src/core/entry.ts': `
      import { Value, type Shape } from './value.js';
      import { Model } from '#models/model';
      import { Legacy } from './legacy-types';
      import type * as Only from './only-types';
      export { type Legacy } from './legacy-types';
      export { Legacy as Alias } from './legacy-types';
      export type * from './only-types';
      export * from './value.js';
      export class Main extends Value {}
      export function pick(x: Shape): Shape;
      export function pick(x: Shape): Shape { return x; }
      export const build = (x: Legacy | Only.Marker | Model) => x;
      export namespace Tools.Nested { export function inside() {} }
      export default (() => new Main());
      const query: import('./only-types').Marker = {};
      export const load = () => import('../component/lazy.mjs');
    `,
    'src/core/value.ts': `import './entry'; export class Value {}; export interface Shape { id: string }`,
    'src/core/legacy-types.d.ts': `export interface Legacy {}; export { Value } from './value';`,
    'src/core/only-types.ts': `import type { Main } from './entry'; export interface Marker { entry?: Main }`,
    'src/core/legacy.cts': `import lazy = require('../component/lazy.mjs'); export const run = () => lazy;`,
    'src/models/model.ts': 'export class Model {}',
    'src/component/lazy.mjs': 'export default function () { return true; }',
    'src/worker/background.cjs': `
      /** @import { Shape } from '../core/value' */
      /** @type {import('../core/only-types').Marker} */
      const marker = {};
      const fs = require('fs');
      require('node:fs');
      require('../component/lazy.mjs');
      function locally(require) { return require('./missing'); }
      module.exports.run = () => fs;
    `,
    'src/node_modules/vendor/index.js': 'export function ignore() {}',
  }, (index) => {
    const { graph, json, stdout, stderr } = index();
    expect(index('again.json').json).toEqual(json);
    expect(stdout).toContain('Runtime cycle groups: 1');
    expect(stderr).toBe('');
    expect(graph.schemaVersion).toBe('arch.graph.v1');
    expect(graph.nodes.map((node) => node.identifier)).toContain('core/entry.ts#Tools.Nested.inside');
    expect(graph.nodes.filter((node) => node.identifier === 'core/entry.ts#pick')).toHaveLength(1);
    expect(graph.nodes.filter((node) => node.type === 'external').map((node) => node.identifier)).toEqual(['node:fs']);
    expect(graph.nodes.filter((node) => node.metrics?.cycle).map((node) => node.identifier)).toEqual(['core/entry.ts', 'core/value.ts']);
    expect(graph.nodes.find((node) => node.identifier === 'models/model.ts#Model')).toMatchObject({
      type: 'class', layer: 'core', memberships: { package: '@fixture/models', namespace: 'models', domainCluster: 'models' },
    });
    expect(graph.nodes.find((node) => node.identifier === 'component/lazy.mjs#default')).toMatchObject({
      type: 'function', layer: 'component',
    });
    expect(graph.nodes.find((node) => node.identifier === 'worker/background.cjs#run')).toMatchObject({
      type: 'function', layer: 'worker',
    });
    expect(references(graph)).toEqual(expect.arrayContaining([
      ['core/entry.ts', 'import', 'core/value.ts', false],
      ['core/entry.ts', 'type_import', 'core/value.ts', false],
      ['core/entry.ts', 'type_import', 'models/model.ts', false],
      ['core/entry.ts', 'type_import', 'core/legacy-types.d.ts', false],
      ['core/entry.ts', 'type_import', 'core/only-types.ts', false],
      ['core/entry.ts', 're_export', 'core/value.ts', false],
      ['core/entry.ts', 'contains', 'core/entry.ts#build', false],
      ['core/entry.ts', 'contains', 'core/entry.ts#default', false],
      ['core/entry.ts', 'import', 'component/lazy.mjs', true],
      ['core/legacy.cts', 'import', 'component/lazy.mjs', false],
      ['core/legacy-types.d.ts', 'type_import', 'core/value.ts', false],
      ['worker/background.cjs', 'type_import', 'core/only-types.ts', false],
      ['worker/background.cjs', 'type_import', 'core/value.ts', false],
      ['worker/background.cjs', 'import', 'component/lazy.mjs', false],
    ]));
    expect(references(graph).filter(([source, via]) => source === 'core/entry.ts' && via === 'import')).toHaveLength(2);
    expect(references(graph).filter(([, , target]) => target === 'node:fs')).toHaveLength(1);
  });
});

test('follows verbatim emit, counts self-loops, and keeps static imports synchronous', () => {
  withProject({
    'jsconfig.json': '{ "compilerOptions": { "module": "ESNext", "moduleResolution": "Bundler", "verbatimModuleSyntax": true, "noLib": true, "types": [] } }',
    'src/entry.ts': `
      import { type Shape } from './model';
      export { type Shape } from './model';
      import type { Other } from './other';
      import './entry';
      export const load = () => import('./model');
      export type Both = Shape & Other;
    `,
    'src/model.ts': 'export interface Shape {}',
    'src/other.ts': 'export interface Other {}',
  }, (index) => {
    const { graph, stdout } = index();
    expect(stdout).toContain('Runtime cycle groups: 1');
    expect(graph.nodes.filter((node) => node.metrics?.cycle).map((node) => node.identifier)).toEqual(['entry.ts']);
    expect(references(graph).filter(([, via]) => via !== 'contains')).toEqual(expect.arrayContaining([
      ['entry.ts', 'import', 'model.ts', false],
      ['entry.ts', 're_export', 'model.ts', false],
      ['entry.ts', 'type_import', 'model.ts', false],
      ['entry.ts', 'type_import', 'other.ts', false],
      ['entry.ts', 'import', 'entry.ts', false],
    ]));
  });
});

test('indexes plain JavaScript with no compiler configuration', () => {
  withProject({
    'src/index.js': `import { run } from './run.js'; export const main = () => run();`,
    'src/run.js': 'export function run() { return true; }',
  }, (index) => {
    const { graph } = index();
    expect(references(graph)).toContainEqual(['index.js', 'import', 'run.js', false]);
  });
});
