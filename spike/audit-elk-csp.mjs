import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { gzipSync } from 'node:zlib';

const root = process.cwd();
const targets = [
  'node_modules/elkjs/lib/elk-worker.min.js',
  'node_modules/elkjs/lib/elk-api.js',
];

const patterns = [
  { name: 'direct eval(', regex: /\beval\s*\(/g, severity: 'CRITICAL' },
  { name: 'indirect eval', regex: /\(0,\s*eval\)/g, severity: 'CRITICAL' },
  { name: 'new Function', regex: /\bnew\s+Function\b/g, severity: 'CRITICAL' },
  { name: 'Function constructor call', regex: /\bFunction\s*\(/g, severity: 'HIGH' },
  { name: 'string setTimeout/setInterval', regex: /\bset(?:Timeout|Interval)\s*\(\s*['"`]/g, severity: 'CRITICAL' },
  { name: 'Blob / createObjectURL', regex: /\b(?:new\s+Blob|createObjectURL)\b/g, severity: 'HIGH' },
  { name: 'importScripts', regex: /\bimportScripts\b/g, severity: 'INFO' },
  { name: 'innerHTML / outerHTML', regex: /\b(?:innerHTML|outerHTML)\b/g, severity: 'HIGH' },
];

let criticalCount = 0;

for (const rel of targets) {
  const full = resolve(root, rel);
  const src = readFileSync(full, 'utf8');
  const rawKB = (Buffer.byteLength(src) / 1024).toFixed(1);
  const gzKB = (gzipSync(src).length / 1024).toFixed(1);
  console.log(`\n=== CSP Static Audit: ${rel} (${rawKB} KB raw / ${gzKB} KB gzip) ===`);

  for (const p of patterns) {
    const matches = [...src.matchAll(p.regex)];
    if (matches.length > 0) {
      if (p.severity === 'CRITICAL') criticalCount += matches.length;
      const samples = matches.slice(0, 3).map((m) => {
        const start = Math.max(0, m.index - 35);
        const end = Math.min(src.length, m.index + 55);
        return src.slice(start, end).replace(/\s+/g, ' ');
      });
      console.log(`  [${p.severity}] ${p.name}: ${matches.length} match(es)`);
      for (const s of samples) console.log(`      -> ...${s}...`);
    } else {
      console.log(`  [OK]   ${p.name}: 0`);
    }
  }
}

console.log(`\nSummary: ${criticalCount} CRITICAL static CSP pattern match(es).`);
process.exit(criticalCount > 0 ? 1 : 0);
