import { readdirSync, readFileSync, statSync } from 'node:fs';
import { extname, join, resolve } from 'node:path';

/**
 * Custom Canopy static strict-CSP & Trusted Types linter.
 * Fails immediately if any forbidden DOM/CSP sink enters `src/`.
 */
const FORBIDDEN = [
  { name: 'innerHTML / outerHTML (breaks Trusted Types & XSS)', regex: /\.(?:innerHTML|outerHTML)\s*=/g },
  { name: 'insertAdjacentHTML (breaks Trusted Types)', regex: /\.insertAdjacentHTML\s*\(/g },
  { name: 'DOMParser.parseFromString (breaks Trusted Types)', regex: /\.parseFromString\s*\(/g },
  { name: 'document.write', regex: /\bdocument\.write\s*\(/g },
  { name: 'eval()', regex: /\beval\s*\(/g },
  { name: 'new Function', regex: /\bnew\s+Function\b/g },
  { name: 'raw new Worker() outside trusted-worker.ts (must use TrustedScriptURL factory)', regex: /\bnew\s+Worker\s*\(/g, skipFile: 'src/component/trusted-worker.ts' },
  { name: 'inline style attribute via setAttribute', regex: /setAttribute\s*\(\s*['"]style['"]/g },
  { name: 'URL.createObjectURL (blocked by WoodsMap img-src/worker-src)', regex: /\bcreateObjectURL\s*\(/g },
  { name: 'localeCompare in src/core (non-deterministic across runtimes)', regex: /\.localeCompare\s*\(/g, onlyInCore: true }
];

const FORBIDDEN_HTML = [
  { name: 'inline <script> block in HTML (breaks strict script-src self)', regex: /<script(?![^>]*\bsrc=)/gi },
  { name: 'inline <style> block in HTML (breaks strict style-src self)', regex: /<style\b/gi },
  { name: 'inline style="" attribute in HTML (breaks strict style-src self)', regex: /\sstyle\s*=/gi },
  { name: 'inline on*= event handler in HTML (breaks strict script-src self)', regex: /\son[a-z]+\s*=/gi }
];

function walk(dir, exts) {
  const out = [];
  for (const name of readdirSync(dir)) {
    const full = join(dir, name);
    const st = statSync(full);
    if (st.isDirectory()) out.push(...walk(full, exts));
    else if (exts.includes(extname(name))) out.push(full);
  }
  return out;
}

const srcRoot = resolve(process.cwd(), 'src');
const demoRoot = resolve(process.cwd(), 'demo');
const files = walk(srcRoot, ['.ts', '.js', '.mjs']);
const htmlFiles = [
  ...walk(srcRoot, ['.html']),
  ...walk(demoRoot, ['.html'])
];
const violations = [];

for (const file of files) {
  const rel = file.slice(process.cwd().length + 1);
  const src = readFileSync(file, 'utf8');
  const lines = src.split('\n');

  for (const rule of FORBIDDEN) {
    if (rule.onlyInCore && !rel.startsWith('src/core/')) continue;
    if (rule.skipFile && rel === rule.skipFile) continue;
    for (let i = 0; i < lines.length; i++) {
      if (rule.regex.test(lines[i])) {
        violations.push(`${rel}:${i + 1} — ${rule.name}`);
      }
      rule.regex.lastIndex = 0;
    }
  }
}

for (const file of htmlFiles) {
  const rel = file.slice(process.cwd().length + 1);
  const src = readFileSync(file, 'utf8');
  const lines = src.split('\n');
  for (const rule of FORBIDDEN_HTML) {
    for (let i = 0; i < lines.length; i++) {
      if (rule.regex.test(lines[i])) {
        violations.push(`${rel}:${i + 1} — ${rule.name}`);
      }
      rule.regex.lastIndex = 0;
    }
  }
}

if (violations.length > 0) {
  console.error('Canopy CSP/Safety Lint FAILED:');
  for (const v of violations) console.error('  ✗', v);
  process.exit(1);
}
console.log(`Canopy CSP/Safety Lint PASSED (${files.length} source files + ${htmlFiles.length} HTML files checked, 0 violations).`);
