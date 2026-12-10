import { execFileSync } from 'node:child_process';
import { copyFileSync, mkdirSync, readFileSync, rmSync } from 'node:fs';
import { resolve } from 'node:path';
import { gzipSync } from 'node:zlib';
import { build } from 'esbuild';

const pkg = JSON.parse(readFileSync(resolve(process.cwd(), 'package.json'), 'utf8'));
const distDir = resolve(process.cwd(), 'dist');
const portalDistDir = resolve(distDir, 'portal');
mkdirSync(distDir, { recursive: true });
mkdirSync(portalDistDir, { recursive: true });
rmSync(resolve(distDir, 'types'), { recursive: true, force: true });

await Promise.all([
  // 1. Pure, DOM-free, zero-dependency headless core
  build({
    entryPoints: ['src/core/index.ts'],
    bundle: true,
    format: 'esm',
    minify: true,
    target: 'es2022',
    outfile: resolve(distDir, 'canopy-core.esm.js')
  }),
  // 2. Full <canopy-map> Web Component + core
  build({
    entryPoints: ['src/index.ts'],
    bundle: true,
    format: 'esm',
    minify: true,
    target: 'es2022',
    outfile: resolve(distDir, 'canopy.esm.js')
  }),
  // 3. Lightweight standalone 10k-unit Indexer Web Worker
  build({
    entryPoints: ['src/worker/index.worker.ts'],
    bundle: true,
    format: 'esm',
    minify: true,
    target: 'es2022',
    outfile: resolve(distDir, 'canopy-index.worker.js')
  }),
  // 4. Node CLI / workspace / server bundle (never loaded in browser)
  build({
    entryPoints: ['src/node/index.ts'],
    bundle: true,
    format: 'esm',
    platform: 'node',
    packages: 'external',
    minify: false,
    target: 'node20',
    outfile: resolve(distDir, 'canopy-node.esm.js')
  }),
  // 5. Strict-CSP Workspace Portal UI (rewrites ../index.ts -> external ./canopy.esm.js without duplicating it)
  build({
    entryPoints: ['src/portal/portal.ts'],
    bundle: true,
    format: 'esm',
    minify: true,
    target: 'es2022',
    plugins: [
      {
        name: 'external-canopy-bundle',
        setup(b) {
          b.onResolve({ filter: /^\.\.\/index\.ts$/ }, () => ({ path: './canopy.esm.js', external: true }));
        }
      }
    ],
    outfile: resolve(portalDistDir, 'portal.js')
  })
]);

// 6. Direct vendored ELK layout worker (never re-mangled!) + external strict-CSP CSS + portal assets + .d.ts declarations
copyFileSync(resolve(process.cwd(), 'node_modules/elkjs/lib/elk-worker.min.js'), resolve(distDir, 'canopy-layout.worker.js'));
copyFileSync(resolve(process.cwd(), 'src/component/canopy.css'), resolve(distDir, 'canopy.css'));
copyFileSync(resolve(process.cwd(), 'src/portal/index.html'), resolve(portalDistDir, 'index.html'));
copyFileSync(resolve(process.cwd(), 'src/portal/portal.css'), resolve(portalDistDir, 'portal.css'));
execFileSync(resolve(process.cwd(), 'node_modules/.bin/tsc'), ['-p', 'tsconfig.build.json'], { stdio: 'inherit' });

console.log(`\n=== Canopy v${pkg.version} Production Bundle Sizes ===`);
for (const file of [
  'canopy-core.esm.js',
  'canopy.esm.js',
  'canopy.css',
  'canopy-index.worker.js',
  'canopy-layout.worker.js',
  'canopy-node.esm.js',
  'portal/portal.js',
  'portal/portal.css'
]) {
  const buf = readFileSync(resolve(distDir, file));
  console.log(
    `  ${file.padEnd(26)} ${(buf.length / 1024).toFixed(1).padStart(7)} KB raw | ${(gzipSync(buf).length / 1024).toFixed(1).padStart(6)} KB gz`
  );
}
