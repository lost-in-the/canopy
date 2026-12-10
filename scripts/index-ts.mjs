#!/usr/bin/env node

import { createHash, randomUUID } from 'node:crypto';
import { existsSync, mkdirSync, mkdtempSync, realpathSync, renameSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { isBuiltin } from 'node:module';
import { tmpdir } from 'node:os';
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';
import ts from 'typescript';

const usage = 'Usage: node scripts/index-ts.mjs --root <source directory> --out <graph.json>';
const extensions = ['.ts', '.tsx', '.mts', '.cts', '.js', '.jsx', '.mjs', '.cjs'];
const compare = (a, b) => a < b ? -1 : a > b ? 1 : 0;
const portablePath = (path) => path.split(sep).join('/');

async function loadCanopyCore() {
  const bundle = new URL('../dist/canopy-core.esm.js', import.meta.url);
  if (existsSync(bundle)) return import(bundle.href);

  const { build } = await import('esbuild');
  const { outputFiles } = await build({
    stdin: {
      contents: 'export * from "./ids.ts"; export { validateGraph } from "./validate.ts";',
      resolveDir: fileURLToPath(new URL('../src/core/', import.meta.url)),
    },
    bundle: true,
    format: 'esm',
    write: false,
  });
  return import(`data:text/javascript;base64,${Buffer.from(outputFiles[0].contents).toString('base64')}`);
}

function readProject(root) {
  for (let dir = root; ; dir = dirname(dir)) {
    for (const name of ['tsconfig.json', 'jsconfig.json']) {
      const file = join(dir, name);
      if (!ts.sys.fileExists(file)) continue;
      const diagnostics = [];
      const config = ts.getParsedCommandLineOfConfigFile(file, {}, {
        ...ts.sys,
        onUnRecoverableConfigFileDiagnostic: (diagnostic) => diagnostics.push(diagnostic),
      });
      // --root selects the source files regardless of the config's files/include/exclude.
      diagnostics.push(...(config?.errors ?? []).filter(({ code }) => code !== 18002 && code !== 18003));
      if (diagnostics.length) throw new Error(ts.formatDiagnostics(diagnostics, {
        getCanonicalFileName: (path) => path,
        getCurrentDirectory: ts.sys.getCurrentDirectory,
        getNewLine: () => '\n',
      }).trimEnd());
      return config;
    }
    if (dir === dirname(dir)) return;
  }
}

function layerFor(filePath, domain) {
  if (/^workers?$/i.test(domain) || /\.worker\.[^.]+$/i.test(filePath)) return 'worker';
  if (/^(components?|ui)$/i.test(domain)) return 'component';
  return 'core';
}

function* moduleSymbols(statements, prefix = '') {
  for (const statement of statements) {
    if (ts.isClassDeclaration(statement) || ts.isFunctionDeclaration(statement)) {
      const type = ts.isClassDeclaration(statement) ? 'class' : 'function';
      const label = statement.name?.text ?? 'default';
      yield { type, label: `${prefix}${label}` };
    } else if (ts.isVariableStatement(statement)) {
      for (const { name, initializer } of statement.declarationList.declarations) {
        if (!ts.isIdentifier(name)) continue;
        const type = expressionType(initializer);
        if (type) yield { type, label: `${prefix}${name.text}` };
      }
    } else if (ts.isExportAssignment(statement)) {
      const type = expressionType(statement.expression);
      if (type) yield { type, label: `${prefix}default` };
    } else if (ts.isExpressionStatement(statement) && ts.isBinaryExpression(statement.expression)) {
      const { left, operatorToken, right } = statement.expression;
      if (operatorToken.kind !== ts.SyntaxKind.EqualsToken || !ts.isPropertyAccessExpression(left)) continue;
      const owner = left.expression.getText();
      const label = owner === 'module' && left.name.text === 'exports' ? 'default'
        : owner === 'exports' || owner === 'module.exports' ? left.name.text : undefined;
      const type = label && expressionType(right);
      if (type) yield { type, label: `${prefix}${label}` };
    } else if (ts.isModuleDeclaration(statement) && ts.isIdentifier(statement.name)) {
      let label = `${prefix}${statement.name.text}.`;
      let body = statement.body;
      while (body && ts.isModuleDeclaration(body)) {
        label += `${body.name.text}.`;
        body = body.body;
      }
      if (body && ts.isModuleBlock(body)) yield* moduleSymbols(body.statements, label);
    }
  }
}

function expressionType(initializer) {
  let expression = initializer;
  while (expression && (ts.isParenthesizedExpression(expression) || ts.isAsExpression(expression) ||
    ts.isSatisfiesExpression(expression) || ts.isTypeAssertionExpression(expression))) {
    expression = expression.expression;
  }
  if (!expression) return;
  if (ts.isClassExpression(expression)) return 'class';
  if (ts.isArrowFunction(expression) || ts.isFunctionExpression(expression)) return 'function';
}

function moduleReferences(file, checker) {
  const references = [];
  const isJavaScript = /\.[cm]?jsx?$/.test(file.fileName);

  function add(literal, via, { staticSyntax = false, explicitType = false, async = false, require = false } = {}) {
    if (literal && ts.isStringLiteralLike(literal)) {
      references.push({ literal, via, staticSyntax, explicitType, async, require });
    }
  }

  function visit(node) {
    if (ts.isImportDeclaration(node)) {
      const clause = node.importClause;
      const bindings = clause?.namedBindings;
      const explicitType = bindings && ts.isNamedImports(bindings) && bindings.elements.some((item) => item.isTypeOnly);
      add(node.moduleSpecifier, clause?.isTypeOnly ? 'type_import' : 'import', { staticSyntax: true, explicitType });
    } else if (ts.isExportDeclaration(node)) {
      const clause = node.exportClause;
      const explicitType = clause && ts.isNamedExports(clause) && clause.elements.some((item) => item.isTypeOnly);
      add(node.moduleSpecifier, node.isTypeOnly ? 'type_import' : 're_export', { staticSyntax: true, explicitType });
    } else if (ts.isImportEqualsDeclaration(node) && ts.isExternalModuleReference(node.moduleReference)) {
      add(node.moduleReference.expression, node.isTypeOnly ? 'type_import' : 'import', { staticSyntax: true, require: true });
    } else if (ts.isImportTypeNode(node) && ts.isLiteralTypeNode(node.argument)) {
      add(node.argument.literal, 'type_import');
    } else if (ts.isJSDocImportTag(node)) {
      add(node.moduleSpecifier, 'type_import');
    } else if (ts.isCallExpression(node)) {
      const { expression, arguments: args } = node;
      if (expression.kind === ts.SyntaxKind.ImportKeyword) {
        add(args[0], 'import', { async: true });
      } else if (ts.isIdentifier(expression) && expression.text === 'require' && args.length === 1) {
        const declarations = checker.getSymbolAtLocation(expression)?.declarations ?? [];
        if (declarations.every((declaration) => declaration.getSourceFile().isDeclarationFile)) {
          add(args[0], 'import', { require: true });
        }
      }
    }
    if (isJavaScript) {
      // forEachChild skips JSDoc attached to ordinary AST nodes.
      for (const comment of node.jsDoc ?? []) visit(comment);
    }
    ts.forEachChild(node, visit);
  }
  visit(file);
  return references;
}

function survivingSpecifiers(program, file, references) {
  const candidates = new Set(references.filter((ref) => ref.staticSyntax && ref.via !== 'type_import').map((ref) => ref.literal));
  const surviving = new Set();
  if (candidates.size === 0 || file.isDeclarationFile) return surviving;

  // The emitter retains original literal nodes through import elision and module transforms.
  // A side-effect-only import and a verbatim empty import still load their modules.
  const result = program.emit(file, () => {}, undefined, false, {
    after: [() => (emitted) => {
      function visit(node) {
        if (ts.isStringLiteralLike(node)) {
          const original = ts.getOriginalNode(node);
          if (candidates.has(original)) surviving.add(original);
        }
        ts.forEachChild(node, visit);
      }
      visit(emitted);
      return emitted;
    }],
  });
  if (result.emitSkipped) throw new Error(`Could not classify imports in ${file.fileName}`);
  return surviving;
}

function runtimeCycles(modules, edges) {
  const forward = new Map(modules.map(({ id }) => [id, []]));
  const reverse = new Map(modules.map(({ id }) => [id, []]));
  for (const { source, target, via } of edges) {
    if ((via === 'import' || via === 're_export') && forward.has(target)) {
      forward.get(source).push(target);
      reverse.get(target).push(source);
    }
  }

  // Finish-order and reverse passes find strongly connected groups without a recursive call stack.
  const order = [];
  const visited = new Set();
  for (const start of forward.keys()) {
    const stack = [[start, false]];
    while (stack.length) {
      const [id, finished] = stack.pop();
      if (finished) {
        order.push(id);
      } else if (!visited.has(id)) {
        visited.add(id);
        stack.push([id, true]);
        for (const next of forward.get(id)) stack.push([next, false]);
      }
    }
  }
  const cycles = [];
  visited.clear();
  for (const start of order.reverse()) {
    const group = [];
    const stack = [start];
    while (stack.length) {
      const id = stack.pop();
      if (visited.has(id)) continue;
      visited.add(id);
      group.push(id);
      for (const next of reverse.get(id)) stack.push(next);
    }
    if (group.length > 1 || (group.length === 1 && forward.get(start).includes(start))) cycles.push(group);
  }
  return cycles;
}

function index(root, { canopyNodeId, canopyEdgeId, validateGraph }) {
  const paths = ts.sys.readDirectory(root, extensions, ['**/node_modules/**', '**/.git/**']).sort(compare);
  if (paths.length === 0) throw new Error(`No TypeScript or JavaScript files found in ${root}`);
  const config = readProject(root);
  const options = {
    target: ts.ScriptTarget.ES2022,
    ...(config?.options ?? { module: ts.ModuleKind.Preserve, moduleResolution: ts.ModuleResolutionKind.Bundler }),
    allowJs: true,
    noEmit: false,
    noEmitOnError: false,
    sourceMap: false,
    inlineSourceMap: false,
    emitDeclarationOnly: false,
    declaration: false,
    declarationMap: false,
    composite: false,
    incremental: false,
    outFile: undefined,
  };
  // Isolate virtual emit paths so a plain JS project's files do not block emit as overwrites.
  options.outDir ??= join(tmpdir(), `canopy-ts-emit-${randomUUID()}`);
  // System emit coalesces repeated specifiers and drops their individual origins.
  // AMD uses the same type erasure and preserves those origins in its dependency list.
  if (options.module === ts.ModuleKind.System) options.module = ts.ModuleKind.AMD;
  const host = ts.createCompilerHost(options, true);
  const program = ts.createProgram({ rootNames: paths, options, host, projectReferences: config?.projectReferences });
  const checker = program.getTypeChecker();
  const resolutionCache = ts.createModuleResolutionCache(root, host.getCanonicalFileName, options);
  const nodes = new Map();
  const edges = new Map();
  const modules = new Map();
  const packages = new Map();
  const skipped = new Set();

  function packageFor(dir) {
    if (packages.has(dir)) return packages.get(dir);
    const manifest = ts.sys.readFile(join(dir, 'package.json'));
    const name = manifest === undefined ? undefined : JSON.parse(manifest)?.name;
    const owner = typeof name === 'string' && name ? name : dir === dirname(dir) ? basename(root) : packageFor(dirname(dir));
    packages.set(dir, owner);
    return owner;
  }

  function addNode(identifier, type, attributes) {
    const id = canopyNodeId(identifier, type);
    if (!nodes.has(id)) nodes.set(id, { id, identifier, type, ...attributes });
    return nodes.get(id);
  }

  function addEdge(source, target, via, async = false) {
    const id = canopyEdgeId([source.identifier, source.type], via, [target.identifier, target.type]);
    const prior = edges.get(id);
    edges.set(id, { id, source: source.id, target: target.id, via, async: async && prior?.async !== false, evidence: 'static' });
  }

  for (const path of paths) {
    const filePath = portablePath(relative(root, path));
    const parts = filePath.split('/');
    const label = parts.pop();
    const domainCluster = parts[0] ?? '(root)';
    const memberships = { domainCluster, package: packageFor(dirname(path)), namespace: parts.join('/') || '(root)' };
    const attributes = { filePath, layer: layerFor(filePath, domainCluster), memberships };
    const module = addNode(filePath, 'module', { label, ...attributes });
    modules.set(host.getCanonicalFileName(path), module);

    const file = program.getSourceFile(path);
    if (!file) throw new Error(`TypeScript did not load ${filePath}`);
    for (const { type, label } of moduleSymbols(file.statements)) {
      const symbol = addNode(`${filePath}#${label}`, type, { label, ...attributes });
      addEdge(module, symbol, 'contains');
    }
  }

  for (const path of paths) {
    const file = program.getSourceFile(path);
    const source = modules.get(host.getCanonicalFileName(path));
    const references = moduleReferences(file, checker);
    const surviving = survivingSpecifiers(program, file, references);
    for (const ref of references) {
      const name = ref.literal.text;
      const mode = ref.require ? ts.ModuleKind.CommonJS : program.getModeForUsageLocation(file, ref.literal);
      const resolved = ts.resolveModuleName(name, path, options, host, resolutionCache, undefined, mode).resolvedModule;
      let target = resolved && modules.get(host.getCanonicalFileName(resolved.resolvedFileName));
      if (!target) {
        if (ts.isExternalModuleNameRelative(name) || isAbsolute(name) || name.startsWith('#')) {
          skipped.add(`${source.filePath} → ${name}`);
          continue;
        }
        const builtin = isBuiltin(name);
        const label = builtin && !name.startsWith('node:') ? `node:${name}` : name;
        const packageName = builtin ? 'node' : name.split('/').slice(0, name.startsWith('@') ? 2 : 1).join('/');
        target = addNode(label, 'external', {
          label,
          filePath: null,
          memberships: { domainCluster: '(external)', package: packageName, namespace: '(external)' },
        });
      }

      const erased = file.isDeclarationFile || ref.staticSyntax && !surviving.has(ref.literal);
      const via = erased ? 'type_import' : ref.via;
      addEdge(source, target, via, ref.async && !erased);
      if (ref.explicitType && via !== 'type_import') addEdge(source, target, 'type_import');
    }
  }

  const cycles = runtimeCycles([...modules.values()], edges.values()).map((group) => group.map((id) => {
    const node = nodes.get(id);
    node.metrics = { cycle: true };
    node.badges = ['cycle'];
    return node.filePath;
  }).sort(compare)).sort((a, b) => compare(a[0], b[0]));
  const data = {
    schemaVersion: 'arch.graph.v1',
    preset: 'c4',
    meta: { title: packageFor(root), source: 'typescript', totalUnits: nodes.size },
    nodes: [...nodes.values()].sort((a, b) => compare(a.identifier, b.identifier) || compare(a.type, b.type)),
    edges: [...edges.values()].sort((a, b) => compare(a.id, b.id)),
  };
  const generation = createHash('sha256').update(JSON.stringify(data)).digest('hex');
  const graph = { ...data, generation: `ts-${generation}` };
  const validation = validateGraph(graph);
  if (!validation.valid) throw new Error(`Invalid arch.graph.v1: ${JSON.stringify(validation.issues)}`);
  return { graph, cycles, skipped };
}

async function main() {
  const { values } = parseArgs({
    options: { root: { type: 'string' }, out: { type: 'string' }, help: { type: 'boolean', short: 'h' } },
  });
  if (values.help) return console.log(usage);
  if (!values.root || !values.out) throw new Error(usage);
  const root = realpathSync(values.root);
  if (!statSync(root).isDirectory()) throw new Error(`--root must be a directory: ${root}`);
  const { graph, cycles, skipped } = index(root, await loadCanopyCore());

  const output = resolve(values.out);
  mkdirSync(dirname(output), { recursive: true });
  const stagingDir = mkdtempSync(join(dirname(output), '.canopy-index-'));
  try {
    const staged = join(stagingDir, 'graph.json');
    writeFileSync(staged, `${JSON.stringify(graph, null, 2)}\n`);
    renameSync(staged, output);
  } finally {
    rmSync(stagingDir, { recursive: true, force: true });
  }

  console.log(`Wrote ${graph.nodes.length} nodes and ${graph.edges.length} edges to ${values.out} (validateGraph passed)`);
  console.log(`Runtime cycle groups: ${cycles.length}`);
  for (const group of cycles) console.log(`  ${group.join(', ')}`);
  if (skipped.size) console.warn(`Skipped ${skipped.size} unresolved or out-of-scope module reference(s):\n  ${[...skipped].join('\n  ')}`);
}

main().catch((error) => {
  console.error(error.message);
  process.exitCode = 1;
});
