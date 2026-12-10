#!/usr/bin/env node

import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = resolve(__dirname, '..');
const NODE_BUNDLE = resolve(REPO_ROOT, 'dist/canopy-node.esm.js');

if (!existsSync(NODE_BUNDLE)) {
  console.error('Canopy CLI requires a built dist/canopy-node.esm.js. Run `npm run build` first.');
  process.exit(1);
}

const canopy = await import(NODE_BUNDLE);

const BOOLEAN_FLAGS = new Set(['json', 'single-file', 'help']);

function parseArgs(argv) {
  const positionals = [];
  const flags = {};
  for (let i = 0; i < argv.length; i++) {
    const token = argv[i];
    if (token.startsWith('--')) {
      const eq = token.indexOf('=');
      if (eq !== -1) {
        flags[token.slice(2, eq)] = token.slice(eq + 1);
      } else {
        const key = token.slice(2);
        if (BOOLEAN_FLAGS.has(key)) {
          flags[key] = true;
          continue;
        }
        const next = argv[i + 1];
        if (next !== undefined && !next.startsWith('--')) {
          flags[key] = next;
          i++;
        } else {
          flags[key] = true;
        }
      }
    } else {
      positionals.push(token);
    }
  }
  return { positionals, flags };
}

function printHelp() {
  console.log(`Canopy CLI — standalone agent-friendly architecture maps & diagrams

Usage:
  canopy init [dir]
  canopy validate <path> [--json]
  canopy compile <in> [--base <graph.json>] [--out <file|dir>]
  canopy verify <base> <diff> <after> [--format text|json|markdown]
  canopy export <in> --format html|svg|mermaid|markdown|png [--single-file] [--theme dark|light|auto] [--view all|architecture|flow|sequence|state] [--scenario <id>] [--diff <file>] [--out <path>]
  canopy index ts --root <dir> --out <graph.json>
  canopy index woods --dir <woods-dir> --out <graph.json>
  canopy serve [dir] [--port 4173] [--host 127.0.0.1] [--base-path /]
  canopy mcp
`);
}

function cmdInit(positionals) {
  const targetDir = resolve(positionals[0] || 'docs/architecture');
  mkdirSync(targetDir, { recursive: true });
  const manifestPath = join(targetDir, 'canopy.json');
  const mapPath = join(targetDir, 'architecture.canopy.json');

  if (!existsSync(manifestPath)) {
    writeFileSync(
      manifestPath,
      `${JSON.stringify(
        {
          $schema: 'canopy.workspace.v1',
          title: 'Architecture Maps',
          description: 'Standalone Canopy architecture documentation workspace.',
          defaultTheme: 'dark'
        },
        null,
        2
      )}\n`,
      'utf8'
    );
  }

  if (!existsSync(mapPath)) {
    writeFileSync(
      mapPath,
      `${JSON.stringify(
        {
          $schema: 'canopy.author.v1',
          title: 'System Overview',
          description: 'Starter architecture map with flow and state machine.',
          preset: 'c4',
          view: 'auto',
          tags: ['overview'],
          groups: {
            edge: 'Edge & API',
            core: 'Core Services',
            data: 'Data Layer'
          },
          annotations: [
            {
              title: 'Starter Note',
              target: 'api',
              kind: 'note',
              body: 'Edit architecture.canopy.json and run `canopy validate` to verify.'
            }
          ],
          nodes: [
            { key: 'client', label: 'Web Client', kind: 'client', group: 'edge' },
            { key: 'api', label: 'API Service', kind: 'service', group: 'core' },
            { key: 'db', label: 'Primary DB', kind: 'database', group: 'data' },
            { key: 'queue', label: 'Job Queue', kind: 'queue', group: 'core' },
            { key: 'worker', label: 'Background Worker', kind: 'worker', group: 'core' }
          ],
          edges: [
            { from: 'client', to: 'api', via: 'HTTPS' },
            { from: 'api', to: 'db', via: 'SQL' },
            { from: 'api', to: 'queue', via: 'enqueue', async: true },
            { from: 'queue', to: 'worker', via: 'consume', async: true }
          ],
          flows: [
            {
              id: 'request-flow',
              title: 'Request & Async Worker Flow',
              trigger: 'POST /items',
              steps: [
                { from: 'client', to: 'api', label: 'POST /items' },
                { from: 'api', to: 'db', label: 'INSERT item', boundary: 'transaction' },
                { from: 'api', to: 'queue', kind: 'enqueue', label: 'Enqueue work' },
                { from: 'queue', to: 'worker', kind: 'consume', label: 'Process async job' }
              ]
            }
          ],
          states: [
            {
              owner: 'db',
              field: 'item.status',
              initial: 'pending',
              values: ['pending', 'processed', 'failed'],
              transitions: [
                { from: 'pending', to: 'processed', event: 'complete' },
                { from: 'pending', to: 'failed', event: 'error' }
              ]
            }
          ]
        },
        null,
        2
      )}\n`,
      'utf8'
    );
  }

  console.log(`Initialized Canopy workspace at ${targetDir}`);
  console.log(`  - ${manifestPath}`);
  console.log(`  - ${mapPath}`);
}

function cmdValidate(positionals, flags) {
  const target = positionals[0] || '.';
  const abs = resolve(target);
  if (!existsSync(abs)) {
    console.error(`Path not found: ${abs}`);
    process.exit(1);
  }

  const scan = canopy.scanWorkspace(abs);
  const warnings = [];
  for (const m of scan.maps) {
    for (const w of m.warnings) warnings.push({ file: m.relPath, ...w });
  }
  for (const d of scan.diffs) {
    for (const w of d.warnings) warnings.push({ file: d.relPath, ...w });
  }

  const ok = scan.errors.length === 0;
  if (flags.json) {
    console.log(
      JSON.stringify(
        {
          ok,
          rootDir: scan.rootDir,
          maps: scan.maps.map((m) => ({
            slug: m.slug,
            file: m.relPath,
            format: m.format,
            generation: m.generation,
            preset: m.preset,
            units: m.unitCount,
            edges: m.edgeCount,
            flows: m.flowCount,
            states: m.stateCount,
            pairedDiffs: m.pairedDiffSlugs
          })),
          diffs: scan.diffs.map((d) => ({
            slug: d.slug,
            file: d.relPath,
            format: d.format,
            targetSlug: d.targetSlug,
            baseGeneration: d.baseGeneration,
            operations: d.opCount
          })),
          warnings,
          errors: scan.errors.map((e) => ({ file: e.relPath, kind: e.kind, issues: e.issues }))
        },
        null,
        2
      )
    );
  } else {
    console.log(
      `Canopy validate (${scan.rootDir}): ${scan.maps.length} map(s), ${scan.diffs.length} diff(s), ${warnings.length} warning(s), ${scan.errors.length} error(s)`
    );
    for (const w of warnings) {
      console.warn(`  ! ${w.file} ${w.path}: ${w.message}`);
    }
    for (const e of scan.errors) {
      for (const issue of e.issues) {
        console.error(`  x ${e.relPath} ${issue.path}: ${issue.message}`);
      }
    }
  }
  if (!ok) process.exit(1);
}

function cmdCompile(positionals, flags) {
  const input = positionals[0];
  if (!input) {
    console.error('Usage: canopy compile <in> [--base <graph.json>] [--out <file|dir>]');
    process.exit(1);
  }
  const absIn = resolve(input);
  if (!existsSync(absIn)) {
    console.error(`Path not found: ${absIn}`);
    process.exit(1);
  }
  const st = statSync(absIn);

  if (st.isDirectory()) {
    const scan = canopy.scanWorkspace(absIn);
    if (scan.errors.length > 0) {
      for (const e of scan.errors) {
        for (const issue of e.issues) console.error(`x ${e.relPath} ${issue.path}: ${issue.message}`);
      }
      process.exit(1);
    }
    const outDir = resolve(typeof flags.out === 'string' ? flags.out : join(absIn, 'compiled'));
    mkdirSync(outDir, { recursive: true });
    for (const m of scan.maps) {
      writeFileSync(join(outDir, `${m.slug}.graph.json`), `${JSON.stringify(m.graph, null, 2)}\n`, 'utf8');
    }
    for (const d of scan.diffs) {
      writeFileSync(join(outDir, `${d.slug}.diff.json`), `${JSON.stringify(d.diff, null, 2)}\n`, 'utf8');
    }
    console.log(`Compiled ${scan.maps.length} graph(s) and ${scan.diffs.length} diff(s) into ${outDir}`);
    return;
  }

  let isDiffFile = absIn.endsWith('.diff.json');
  if (!isDiffFile) {
    try {
      const peek = JSON.parse(readFileSync(absIn, 'utf8'));
      if (peek?.schemaVersion === 'arch.diff.v1' || canopy.isAuthoringDiffDoc(peek)) isDiffFile = true;
    } catch {}
  }
  if (isDiffFile) {
    let baseGraph = null;
    let keyMap;
    if (typeof flags.base === 'string') {
      const loadedBase = canopy.loadGraphFromFile(resolve(flags.base));
      if (!loadedBase.ok || !loadedBase.graph) {
        for (const issue of loadedBase.issues) console.error(`x base ${issue.path}: ${issue.message}`);
        process.exit(1);
      }
      baseGraph = loadedBase.graph;
      keyMap = loadedBase.keyToNodeId;
    }
    const loaded = canopy.loadDiffFromFile(absIn, baseGraph, keyMap);
    if (!loaded.ok || !loaded.diff) {
      for (const issue of loaded.issues) console.error(`x ${issue.path}: ${issue.message}`);
      process.exit(1);
    }
    const output = `${JSON.stringify(loaded.diff, null, 2)}\n`;
    if (typeof flags.out === 'string') {
      const outPath = resolve(flags.out);
      mkdirSync(dirname(outPath), { recursive: true });
      writeFileSync(outPath, output, 'utf8');
      console.log(`Compiled diff -> ${outPath}`);
    } else {
      process.stdout.write(output);
    }
    return;
  }

  const loaded = canopy.loadGraphFromFile(absIn);
  if (!loaded.ok || !loaded.graph) {
    for (const issue of loaded.issues) console.error(`x ${issue.path}: ${issue.message}`);
    process.exit(1);
  }
  const output = `${JSON.stringify(loaded.graph, null, 2)}\n`;
  if (typeof flags.out === 'string') {
    const outPath = resolve(flags.out);
    mkdirSync(dirname(outPath), { recursive: true });
    writeFileSync(outPath, output, 'utf8');
    console.log(`Compiled graph -> ${outPath}`);
  } else {
    process.stdout.write(output);
  }
}

function cmdVerify(positionals, flags) {
  const [basePath, diffPath, afterPath] = positionals;
  if (!basePath || !diffPath || !afterPath) {
    console.error('Usage: canopy verify <base> <diff> <after> [--format text|json|markdown]');
    process.exit(1);
  }
  const baseRes = canopy.loadGraphFromFile(resolve(basePath));
  if (!baseRes.ok || !baseRes.graph) {
    for (const issue of baseRes.issues) console.error(`x base ${issue.path}: ${issue.message}`);
    process.exit(1);
  }
  const diffRes = canopy.loadDiffFromFile(resolve(diffPath), baseRes.graph, baseRes.keyToNodeId);
  if (!diffRes.ok || !diffRes.diff) {
    for (const issue of diffRes.issues) console.error(`x diff ${issue.path}: ${issue.message}`);
    process.exit(1);
  }
  const afterRes = canopy.loadGraphFromFile(resolve(afterPath));
  if (!afterRes.ok || !afterRes.graph) {
    for (const issue of afterRes.issues) console.error(`x after ${issue.path}: ${issue.message}`);
    process.exit(1);
  }

  const result = canopy.verifyDiff(baseRes.graph, diffRes.diff, afterRes.graph);
  const fmt = typeof flags.format === 'string' ? flags.format : 'text';
  if (fmt === 'json') {
    console.log(JSON.stringify(result, null, 2));
  } else if (fmt === 'markdown') {
    console.log(canopy.toMarkdown(afterRes.graph, diffRes.diff, result));
  } else {
    console.log(
      `Verify "${diffRes.diff.title}": ${result.summary.realized}/${result.summary.total} realized, ${result.summary.partial} partial, ${result.summary.unrealized} unrealized`
    );
    for (const item of result.items) {
      console.log(`  [${item.status}] ${item.opId} (${item.op}): ${item.detail}`);
    }
  }
  if (result.summary.unrealized > 0) process.exit(1);
}

async function cmdExport(positionals, flags) {
  const input = positionals[0];
  const format = typeof flags.format === 'string' ? flags.format : 'html';
  if (!input) {
    console.error('Usage: canopy export <in> --format html|svg|mermaid|markdown|png [--single-file] [--theme dark|light|auto] [--view all|architecture|flow|sequence|state] [--scenario <id>] [--diff <file>] [--out <path>]');
    process.exit(1);
  }

  const absIn = resolve(input);
  if (!existsSync(absIn)) {
    console.error(`Path not found: ${absIn}`);
    process.exit(1);
  }
  const st = statSync(absIn);
  const explicitTheme = flags.theme === 'light' || flags.theme === 'dark' || flags.theme === 'auto' ? flags.theme : undefined;
  const theme = explicitTheme ?? 'dark';
  const svgTheme = flags.theme === 'light' ? 'light' : flags.theme === 'cvd' ? 'cvd' : 'dark';
  const view = typeof flags.view === 'string' ? flags.view : 'all';
  const scenarioId = typeof flags.scenario === 'string' ? flags.scenario : null;

  // Workspace directory -> multi-page zero-JS static HTML site folder
  if (st.isDirectory()) {
    if (format !== 'html') {
      console.error(`Directory export currently supports --format html (got "${format}").`);
      process.exit(1);
    }
    const outDir = resolve(typeof flags.out === 'string' ? flags.out : join(absIn, 'canopy-site'));
    const res = await canopy.exportWorkspaceToHtmlDir(absIn, outDir, {
      ...(explicitTheme ? { theme: explicitTheme } : {}),
      ...(flags.theme ? { svgTheme } : {})
    });
    console.log(`Exported ${res.mapCount} map(s) to zero-JS static HTML site -> ${res.outDir}/index.html`);
    return;
  }

  const loaded = canopy.loadGraphFromFile(absIn);
  if (!loaded.ok || !loaded.graph) {
    for (const issue of loaded.issues) console.error(`x ${issue.path}: ${issue.message}`);
    process.exit(1);
  }

  const baseGraph = loaded.graph;
  let diff = null;
  if (typeof flags.diff === 'string') {
    const diffRes = canopy.loadDiffFromFile(resolve(flags.diff), baseGraph, loaded.keyToNodeId);
    if (!diffRes.ok || !diffRes.diff) {
      for (const issue of diffRes.issues) console.error(`x diff ${issue.path}: ${issue.message}`);
      process.exit(1);
    }
    diff = diffRes.diff;
  }

  if (format === 'html') {
    const html = await canopy.exportGraphToHtmlString(baseGraph, {
      slug: canopy.slugifyPath(absIn),
      theme,
      svgTheme,
      view,
      scenarioId,
      diff,
      singleFile: true
    });
    if (typeof flags.out === 'string') {
      const outPath = resolve(flags.out);
      mkdirSync(dirname(outPath), { recursive: true });
      writeFileSync(outPath, html, 'utf8');
      console.log(`Exported zero-JS single-file HTML -> ${outPath}`);
    } else {
      process.stdout.write(html);
    }
    return;
  }

  if (format === 'svg' || format === 'png') {
    const { panels } = await canopy.buildStaticPanelsForGraph(baseGraph, {
      theme,
      svgTheme,
      view: view === 'all' ? 'architecture' : view,
      scenarioId,
      diff
    });
    const chosen = panels[0];
    if (!chosen) {
      console.error(`No "${view}" view available in ${absIn}`);
      process.exit(1);
    }
    if (format === 'svg') {
      if (typeof flags.out === 'string') {
        const outPath = resolve(flags.out);
        mkdirSync(dirname(outPath), { recursive: true });
        writeFileSync(outPath, `${chosen.svg}\n`, 'utf8');
        console.log(`Exported standalone SVG -> ${outPath}`);
      } else {
        process.stdout.write(`${chosen.svg}\n`);
      }
      return;
    }
    if (typeof flags.out !== 'string') {
      console.error('PNG export requires --out <file.png>');
      process.exit(1);
    }
    const png = await canopy.rasterizeSvgToPngFile(chosen.svg, flags.out);
    console.log(`Exported PNG (${png.bytes.toLocaleString()} bytes) -> ${png.outPath}`);
    return;
  }

  const graph = diff ? canopy.applyDiff(baseGraph, diff).graph : baseGraph;
  let output = '';
  const mmdView = view === 'all' ? 'architecture' : view;
  if (format === 'markdown') {
    output = canopy.toMarkdown(graph, diff);
  } else if (format === 'mermaid') {
    if (mmdView === 'sequence' || mmdView === 'flow') {
      const flow = graph.flows?.[0];
      if (!flow) {
        console.error('Graph has no flows[] to export as sequence Mermaid.');
        process.exit(1);
      }
      const res = canopy.toMermaidSequence(flow, graph, undefined, scenarioId);
      if (!res.ok) {
        console.error(res.refusalReason || 'Mermaid sequence export failed');
        process.exit(1);
      }
      output = `${res.mermaid}\n`;
    } else if (mmdView === 'state') {
      const sm = graph.states?.[0];
      if (!sm) {
        console.error('Graph has no states[] to export as state Mermaid.');
        process.exit(1);
      }
      const res = canopy.toMermaidState(sm);
      if (!res.ok) {
        console.error(res.refusalReason || 'Mermaid state export failed');
        process.exit(1);
      }
      output = `${res.mermaid}\n`;
    } else {
      const idx = new canopy.GraphIndex(graph);
      const dv = graph.meta?.defaultView ?? 'auto';
      const useFlat = dv === 'flat' || (dv === 'auto' && graph.nodes.length <= 30);
      const slice = useFlat ? idx.sliceFull() : idx.sliceOverview();
      const res = canopy.toMermaid(slice);
      if (!res.ok) {
        console.error(res.refusalReason || 'Mermaid export failed');
        process.exit(1);
      }
      output = `${res.mermaid}\n`;
    }
  } else {
    console.error(`Unsupported format "${format}". Supported: html, svg, png, mermaid, markdown`);
    process.exit(1);
  }

  if (typeof flags.out === 'string') {
    const outPath = resolve(flags.out);
    mkdirSync(dirname(outPath), { recursive: true });
    writeFileSync(outPath, output, 'utf8');
    console.log(`Exported ${format} -> ${outPath}`);
  } else {
    process.stdout.write(output);
  }
}

async function cmdServe(positionals, flags) {
  const dir = resolve(positionals[0] || process.env.CANOPY_DATA_DIR || '.');
  if (!existsSync(dir)) {
    console.error(`Workspace path not found: ${dir}`);
    process.exit(1);
  }
  const host = typeof flags.host === 'string' ? flags.host : (process.env.HOST || '127.0.0.1');
  const rawPort = typeof flags.port === 'string' ? flags.port : (process.env.PORT || '4173');
  const port = Number(rawPort);
  if (!Number.isInteger(port) || port < 0 || port > 65535) {
    console.error(`Invalid --port value "${rawPort}" (expected integer 0..65535).`);
    process.exit(1);
  }
  const basePath = typeof flags['base-path'] === 'string' ? flags['base-path'] : (process.env.CANOPY_BASE_PATH || '');
  const rawPoll = typeof flags['poll-ms'] === 'string' ? flags['poll-ms'] : (process.env.CANOPY_POLL_MS || '1500');
  const pollMs = Number(rawPoll);
  if (!Number.isFinite(pollMs) || pollMs < 500) {
    console.error(`Invalid --poll-ms value "${rawPoll}" (expected number >= 500).`);
    process.exit(1);
  }

  const handle = await canopy.startWorkspaceServer({
    dataDir: dir,
    distDir: resolve(REPO_ROOT, 'dist'),
    host,
    port,
    basePath,
    pollMs
  });
  console.log(`Canopy workspace server listening on ${handle.url}`);
  console.log(`  Data dir:  ${dir}`);
  console.log(`  Health:    http://${host === '0.0.0.0' ? '127.0.0.1' : host}:${handle.port}${handle.basePath}/healthz`);
  console.log('  Strict CSP + Trusted Types enabled (read-only over disk files)');

  const shutdown = () => {
    void handle.close().then(() => process.exit(0));
  };
  process.on('SIGINT', shutdown);
  process.on('SIGTERM', shutdown);
}
function cmdIndex(positionals) {
  const sub = positionals[0];
  const rest = process.argv.slice(4);
  if (sub === 'ts') {
    execFileSync(process.execPath, [resolve(__dirname, 'index-ts.mjs'), ...rest], { stdio: 'inherit' });
    return;
  }
  if (sub === 'woods') {
    execFileSync(process.execPath, [resolve(__dirname, 'convert-woods.mjs'), ...rest], { stdio: 'inherit' });
    return;
  }
  console.error('Usage: canopy index <ts|woods> [options...]');
  process.exit(1);
}

const rawArgs = process.argv.slice(2);
const cmd = rawArgs[0];
if (!cmd || cmd === '--help' || cmd === '-h' || cmd === 'help') {
  printHelp();
  process.exit(0);
}

const { positionals, flags } = parseArgs(rawArgs.slice(1));
switch (cmd) {
  case 'init':
    cmdInit(positionals);
    break;
  case 'validate':
    cmdValidate(positionals, flags);
    break;
  case 'compile':
    cmdCompile(positionals, flags);
    break;
  case 'verify':
    cmdVerify(positionals, flags);
    break;
  case 'export':
    await cmdExport(positionals, flags);
    break;
  case 'index':
    cmdIndex(positionals);
    break;
  case 'serve':
    await cmdServe(positionals, flags);
    break;
  case 'mcp':
    await canopy.startMcpStdioServer();
    break;
  default:
    console.error(`Unknown canopy command: "${cmd}"`);
    printHelp();
    process.exit(1);
}
