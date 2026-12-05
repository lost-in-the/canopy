import { build } from 'esbuild';
import { copyFileSync, mkdirSync, readFileSync } from 'node:fs';
import { gzipSync } from 'node:zlib';
import { resolve } from 'node:path';

const outDir = resolve(process.cwd(), 'spike/dist');
mkdirSync(outDir, { recursive: true });

await Promise.all([
  build({
    entryPoints: ['spike/spike-app.ts'],
    bundle: true,
    format: 'esm',
    minify: true,
    target: 'es2022',
    outfile: resolve(outDir, 'canopy-spike.esm.js')
  }),
  build({
    entryPoints: ['spike/index-worker.ts'],
    bundle: true,
    format: 'esm',
    minify: true,
    target: 'es2022',
    outfile: resolve(outDir, 'canopy-index.worker.js')
  })
]);

copyFileSync(resolve(process.cwd(), 'node_modules/elkjs/lib/elk-worker.min.js'), resolve(outDir, 'canopy-layout.worker.js'));
copyFileSync(resolve(process.cwd(), 'spike/spike.css'), resolve(outDir, 'canopy.css'));

console.log('\n=== Phase 0 Built Asset Sizes ===');
for (const file of ['canopy-spike.esm.js', 'canopy.css', 'canopy-index.worker.js', 'canopy-layout.worker.js']) {
  const buf = readFileSync(resolve(outDir, file));
  console.log(
    `  ${file.padEnd(26)} ${(buf.length / 1024).toFixed(1).padStart(7)} KB raw | ${(gzipSync(buf).length / 1024).toFixed(1).padStart(6)} KB gz`
  );
}
