import { build } from 'esbuild';
import { copyFileSync, mkdirSync, readFileSync } from 'node:fs';
import { gzipSync } from 'node:zlib';
import { resolve } from 'node:path';

const distDir = resolve(process.cwd(), 'dist');
mkdirSync(distDir, { recursive: true });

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
  })
]);

// 4. Direct vendored ELK layout worker (never re-mangled!) + external strict-CSP CSS
copyFileSync(resolve(process.cwd(), 'node_modules/elkjs/lib/elk-worker.min.js'), resolve(distDir, 'canopy-layout.worker.js'));
copyFileSync(resolve(process.cwd(), 'src/component/canopy.css'), resolve(distDir, 'canopy.css'));

console.log('\n=== Canopy v1.0 Production Bundle Sizes ===');
for (const file of [
  'canopy-core.esm.js',
  'canopy.esm.js',
  'canopy.css',
  'canopy-index.worker.js',
  'canopy-layout.worker.js'
]) {
  const buf = readFileSync(resolve(distDir, file));
  console.log(
    `  ${file.padEnd(26)} ${(buf.length / 1024).toFixed(1).padStart(7)} KB raw | ${(gzipSync(buf).length / 1024).toFixed(1).padStart(6)} KB gz`
  );
}
