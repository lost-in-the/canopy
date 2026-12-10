import { existsSync, readdirSync, readFileSync, realpathSync, statSync, type Dirent, type Stats } from 'node:fs';
import { basename, dirname, join, relative, resolve } from 'node:path';
import {
  compileAuthoringDiff,
  compileAuthoringDoc,
  isAuthoringDiffDoc,
  isAuthoringDoc
} from '../core/author.ts';
import { compareCodePoints } from '../core/ids.ts';
import type { ArchDiffV1, ArchGraphV1 } from '../core/types.ts';
import { collectDiffWarnings, validateDiff, validateGraph, type ValidationIssue } from '../core/validate.ts';

export const DEFAULT_MAX_FILE_BYTES = 25 * 1024 * 1024;
const SKIP_DIRS = new Set(['node_modules', '.git', 'dist', '.next', 'coverage']);

export interface WorkspaceManifestEntry {
  file: string;
  slug?: string;
  title?: string;
  section?: string;
  description?: string;
  diffs?: string[];
}

export interface WorkspaceManifest {
  $schema?: 'canopy.workspace.v1';
  title?: string;
  description?: string;
  defaultTheme?: 'dark' | 'light';
  maps?: WorkspaceManifestEntry[];
}

export interface WorkspaceGraphEntry {
  slug: string;
  relPath: string;
  absPath: string;
  format: 'author' | 'canonical';
  title: string;
  description?: string;
  section?: string;
  tags: string[];
  preset: string;
  generation: string;
  unitCount: number;
  edgeCount: number;
  flowCount: number;
  stateCount: number;
  annotationCount: number;
  pairedDiffSlugs: string[];
  graph: ArchGraphV1;
  keyToNodeId: Record<string, string>;
  warnings: ValidationIssue[];
  fingerprint: string;
}

export interface WorkspaceDiffEntry {
  slug: string;
  relPath: string;
  absPath: string;
  format: 'author' | 'canonical';
  title: string;
  targetSlug: string | null;
  baseGeneration: string;
  opCount: number;
  diff: ArchDiffV1;
  warnings: ValidationIssue[];
  fingerprint: string;
}

export interface WorkspaceErrorEntry {
  relPath: string;
  absPath: string;
  kind: 'manifest' | 'graph' | 'diff' | 'unknown';
  issues: ValidationIssue[];
}

export interface WorkspaceScanResult {
  rootDir: string;
  title: string;
  description?: string;
  defaultTheme: 'dark' | 'light';
  maps: WorkspaceGraphEntry[];
  diffs: WorkspaceDiffEntry[];
  errors: WorkspaceErrorEntry[];
  fingerprint: string;
}

function isObject(v: unknown): v is Record<string, unknown> {
  return typeof v === 'object' && v !== null && !Array.isArray(v);
}

export function slugifyPath(relPath: string): string {
  return relPath
    .replace(/\.(canopy\.diff|canopy|graph|diff)\.json$/i, '')
    .replace(/\.json$/i, '')
    .replace(/[^a-zA-Z0-9/_-]+/g, '-')
    .replace(/[/\\]+/g, '--')
    .replace(/^-+|-+$/g, '')
    .toLowerCase() || 'diagram';
}

function fileFingerprint(absPath: string, st: Stats): string {
  return `${absPath}:${st.size}:${Math.trunc(st.mtimeMs)}:${st.ino}`;
}

function readJsonBounded(absPath: string, maxBytes: number): { ok: true; data: unknown; st: Stats } | { ok: false; error: string } {
  let st: Stats;
  try {
    st = statSync(absPath);
  } catch (err) {
    return { ok: false, error: err instanceof Error ? err.message : String(err) };
  }
  if (!st.isFile()) return { ok: false, error: 'not a regular file' };
  if (st.size > maxBytes) {
    return { ok: false, error: `file size (${st.size} bytes) exceeds limit (${maxBytes} bytes)` };
  }
  try {
    const raw = readFileSync(absPath, 'utf8');
    return { ok: true, data: JSON.parse(raw) as unknown, st };
  } catch (err) {
    return { ok: false, error: `invalid JSON: ${err instanceof Error ? err.message : String(err)}` };
  }
}

/**
 * Checks that `targetPath` resolves inside `realRoot` via `realpathSync`.
 * Dotfile filtering happens strictly on visible directory entry names so
 * Kubernetes ConfigMap (`..data/..2026_.../file.json`) and `git-sync` symlinks remain accessible.
 */
function isWithinRoot(realRoot: string, targetPath: string): boolean {
  try {
    const resolved = realpathSync(targetPath);
    if (resolved === realRoot) return true;
    const sep = realRoot.endsWith('/') || realRoot.endsWith('\\') ? '' : '/';
    const winSep = realRoot.endsWith('\\') || realRoot.endsWith('/') ? '' : '\\';
    return resolved.startsWith(`${realRoot}${sep}`) || resolved.startsWith(`${realRoot}${winSep}`);
  } catch {
    return false;
  }
}

function collectCandidateFiles(rootDir: string, realRoot: string): string[] {
  const found: string[] = [];
  const visitedDirs = new Set<string>([realRoot]);
  const walk = (dir: string) => {
    let entries: Dirent[];
    try {
      entries = readdirSync(dir, { withFileTypes: true });
    } catch {
      return;
    }
    const sorted = [...entries].sort((a, b) => compareCodePoints(String(a.name), String(b.name)));
    for (const entry of sorted) {
      const name = String(entry.name);
      if (name.startsWith('.')) continue;
      const full = join(dir, name);
      if (!isWithinRoot(realRoot, full)) continue;
      let st: Stats;
      try {
        st = statSync(full);
      } catch {
        continue;
      }
      if (st.isDirectory()) {
        if (SKIP_DIRS.has(name)) continue;
        let realSub: string;
        try {
          realSub = realpathSync(full);
        } catch {
          continue;
        }
        if (visitedDirs.has(realSub)) continue;
        visitedDirs.add(realSub);
        walk(full);
      } else if (st.isFile()) {
        if (
          name.endsWith('.canopy.json') ||
          name.endsWith('.graph.json') ||
          name.endsWith('.canopy.diff.json') ||
          name.endsWith('.diff.json')
        ) {
          found.push(full);
        }
      }
    }
  };
  walk(rootDir);
  return found;
}

export function loadGraphFromFile(
  absPath: string,
  maxBytes = DEFAULT_MAX_FILE_BYTES
): {
  ok: boolean;
  format: 'author' | 'canonical';
  graph: ArchGraphV1 | null;
  keyToNodeId: Record<string, string>;
  issues: ValidationIssue[];
  warnings: ValidationIssue[];
  fingerprint: string;
} {
  const read = readJsonBounded(absPath, maxBytes);
  if (!read.ok) {
    return {
      ok: false,
      format: 'canonical',
      graph: null,
      keyToNodeId: {},
      issues: [{ path: '$', message: read.error }],
      warnings: [],
      fingerprint: ''
    };
  }
  const fp = fileFingerprint(absPath, read.st);
  const data = read.data;
  if (isAuthoringDoc(data)) {
    const compiled = compileAuthoringDoc(data);
    return {
      ok: compiled.ok,
      format: 'author',
      graph: compiled.graph,
      keyToNodeId: compiled.keyToNodeId,
      issues: compiled.issues,
      warnings: compiled.warnings,
      fingerprint: fp
    };
  }
  const check = validateGraph(data);
  const graph = check.valid ? (data as ArchGraphV1) : null;
  return {
    ok: check.valid,
    format: 'canonical',
    graph,
    keyToNodeId: {},
    issues: check.issues,
    warnings: check.warnings ?? [],
    fingerprint: fp
  };
}

export function loadDiffFromFile(
  absPath: string,
  baseGraph: ArchGraphV1 | null,
  keyToNodeId?: Record<string, string>,
  maxBytes = DEFAULT_MAX_FILE_BYTES
): {
  ok: boolean;
  format: 'author' | 'canonical';
  diff: ArchDiffV1 | null;
  issues: ValidationIssue[];
  warnings: ValidationIssue[];
  fingerprint: string;
  targetHint?: string;
} {
  const read = readJsonBounded(absPath, maxBytes);
  if (!read.ok) {
    return {
      ok: false,
      format: 'canonical',
      diff: null,
      issues: [{ path: '$', message: read.error }],
      warnings: [],
      fingerprint: ''
    };
  }
  const fp = fileFingerprint(absPath, read.st);
  const data = read.data;
  if (isAuthoringDiffDoc(data)) {
    const targetHint = typeof data.target === 'string' && data.target.trim() ? data.target.trim() : undefined;
    if (!baseGraph) {
      return {
        ok: false,
        format: 'author',
        diff: null,
        issues: [{ path: '$.target', message: 'authoring diff requires a target graph to resolve node/edge keys' }],
        warnings: [],
        fingerprint: fp,
        targetHint
      };
    }
    const compiled = compileAuthoringDiff(data, baseGraph, keyToNodeId);
    return {
      ok: compiled.ok,
      format: 'author',
      diff: compiled.diff,
      issues: compiled.issues,
      warnings: compiled.warnings,
      fingerprint: fp,
      targetHint
    };
  }

  const check = validateDiff(data);
  const diff = check.valid ? (data as ArchDiffV1) : null;
  const warnings = diff ? collectDiffWarnings(diff, baseGraph) : [];
  return {
    ok: check.valid,
    format: 'canonical',
    diff,
    issues: check.issues,
    warnings,
    fingerprint: fp
  };
}

/**
 * Scans a workspace directory (or a single file path) for Canopy graphs, shorthand docs,
 * proposal diffs, and an optional `canopy.json` workspace manifest.
 */
export function scanWorkspace(inputPath: string, opts: { maxFileBytes?: number } = {}): WorkspaceScanResult {
  const maxBytes = opts.maxFileBytes ?? DEFAULT_MAX_FILE_BYTES;
  const absInput = resolve(inputPath);
  const st = statSync(absInput);
  const rootDir = st.isFile() ? dirname(absInput) : absInput;
  const realRoot = realpathSync(rootDir);

  const errors: WorkspaceErrorEntry[] = [];
  let manifest: WorkspaceManifest | null = null;
  const manifestPath = join(rootDir, 'canopy.json');
  let manifestFp = '';

  if (!st.isFile() && existsSync(manifestPath) && isWithinRoot(realRoot, manifestPath)) {
    const read = readJsonBounded(manifestPath, maxBytes);
    if (!read.ok) {
      errors.push({ relPath: 'canopy.json', absPath: manifestPath, kind: 'manifest', issues: [{ path: '$', message: read.error }] });
    } else if (!isObject(read.data)) {
      errors.push({ relPath: 'canopy.json', absPath: manifestPath, kind: 'manifest', issues: [{ path: '$', message: 'canopy.json must be a JSON object' }] });
    } else if (Array.isArray(read.data.nodes) && read.data.$schema !== 'canopy.workspace.v1') {
      errors.push({
        relPath: 'canopy.json',
        absPath: manifestPath,
        kind: 'manifest',
        issues: [{
          path: '$',
          message: 'canopy.json is reserved for workspace manifests ($schema: "canopy.workspace.v1"); rename this diagram file to *.canopy.json (e.g. architecture.canopy.json)'
        }]
      });
    } else {
      manifest = read.data as WorkspaceManifest;
      manifestFp = fileFingerprint(manifestPath, read.st);
    }
  }

  const files = st.isFile() ? [absInput] : collectCandidateFiles(rootDir, realRoot);
  const graphFiles: string[] = [];
  const diffFiles: string[] = [];

  for (const f of files) {
    const name = basename(f);
    if (name.endsWith('.canopy.diff.json') || name.endsWith('.diff.json')) {
      diffFiles.push(f);
    } else {
      graphFiles.push(f);
    }
  }

  // Manifest lookup by normalized relative path
  const manifestByFile = new Map<string, { idx: number; entry: WorkspaceManifestEntry }>();
  if (Array.isArray(manifest?.maps)) {
    for (let i = 0; i < manifest.maps.length; i++) {
      const m = manifest.maps[i];
      if (m && typeof m.file === 'string') {
        manifestByFile.set(m.file.replace(/^\.\//, ''), { idx: i, entry: m });
      }
    }
  }

  const maps: WorkspaceGraphEntry[] = [];
  const usedSlugs = new Set<string>();
  const uniqueSlug = (base: string): string => {
    let s = base;
    let n = 2;
    while (usedSlugs.has(s)) {
      s = `${base}-${n++}`;
    }
    usedSlugs.add(s);
    return s;
  };

  for (const absPath of graphFiles) {
    const relPath = relative(rootDir, absPath).replace(/\\/g, '/');
    const loaded = loadGraphFromFile(absPath, maxBytes);
    if (!loaded.ok || !loaded.graph) {
      errors.push({ relPath, absPath, kind: 'graph', issues: loaded.issues });
      continue;
    }
    const meta = manifestByFile.get(relPath)?.entry;
    const rawSlug = meta?.slug?.trim() ? slugifyPath(meta.slug) : slugifyPath(relPath);
    const safeSlug = rawSlug.replace(/[/\\]+|\.\.+/g, '-').replace(/^-+|-+$/g, '') || 'diagram';
    const slug = uniqueSlug(safeSlug);
    const g = loaded.graph;
    maps.push({
      slug,
      relPath,
      absPath,
      format: loaded.format,
      title: meta?.title || g.meta?.title || basename(relPath).replace(/\.(canopy|graph)\.json$/i, ''),
      description: meta?.description ?? g.meta?.description,
      section: meta?.section,
      tags: g.meta?.tags ?? [],
      preset: g.preset,
      generation: g.generation,
      unitCount: g.nodes.length,
      edgeCount: g.edges.length,
      flowCount: g.flows?.length ?? 0,
      stateCount: g.states?.length ?? 0,
      annotationCount: g.annotations?.length ?? 0,
      pairedDiffSlugs: [],
      graph: g,
      keyToNodeId: loaded.keyToNodeId,
      warnings: loaded.warnings,
      fingerprint: loaded.fingerprint
    });
  }

  // Order maps by manifest order first, then code-point relPath
  maps.sort((a, b) => {
    const ma = manifestByFile.get(a.relPath)?.idx ?? Number.MAX_SAFE_INTEGER;
    const mb = manifestByFile.get(b.relPath)?.idx ?? Number.MAX_SAFE_INTEGER;
    return ma - mb || compareCodePoints(a.relPath, b.relPath);
  });

  // Resolve diff files and pair with their target graphs
  const diffs: WorkspaceDiffEntry[] = [];
  const diffSlugs = new Set<string>();
  const uniqueDiffSlug = (base: string): string => {
    let s = base;
    let n = 2;
    while (diffSlugs.has(s)) s = `${base}-${n++}`;
    diffSlugs.add(s);
    return s;
  };

  const findTargetMapForDiff = (
    diffRelPath: string,
    targetHint?: string,
    baseGeneration?: string
  ): WorkspaceGraphEntry | null => {
    // 1. Explicit manifest pairing
    for (const m of maps) {
      const mEntry = manifestByFile.get(m.relPath)?.entry;
      if (mEntry?.diffs?.some((d) => d.replace(/^\.\//, '') === diffRelPath)) return m;
    }
    // 2. Explicit `target` field in authoring diff
    if (targetHint) {
      const clean = targetHint.replace(/^\.\//, '');
      const dirRel = dirname(diffRelPath);
      const joined = dirRel === '.' ? clean : `${dirRel}/${clean}`;
      const hit = maps.find(
        (m) => m.relPath === clean || m.relPath === joined || m.slug === clean || basename(m.relPath) === clean
      );
      if (hit) return hit;
    }
    // 3. Matching baseGeneration
    if (baseGeneration) {
      const hit = maps.find((m) => m.generation === baseGeneration);
      if (hit) return hit;
    }
    // 4. Filename prefix match (e.g. `checkout-v2.diff.json` -> `checkout.canopy.json`)
    const diffStem = slugifyPath(diffRelPath);
    const prefixHit = maps.find((m) => diffStem === m.slug || diffStem.startsWith(`${m.slug}-`) || diffStem.startsWith(`${m.slug}_`));
    if (prefixHit) return prefixHit;
    // 5. Sole graph in workspace
    if (maps.length === 1) return maps[0]!;
    return null;
  };

  for (const absPath of diffFiles) {
    const relPath = relative(rootDir, absPath).replace(/\\/g, '/');
    const rawRead = readJsonBounded(absPath, maxBytes);
    if (!rawRead.ok) {
      errors.push({ relPath, absPath, kind: 'diff', issues: [{ path: '$', message: rawRead.error }] });
      continue;
    }
    const rawData = rawRead.data;
    const targetHint = isObject(rawData) && typeof rawData.target === 'string' ? rawData.target : undefined;
    const baseGenHint = isObject(rawData) && typeof rawData.baseGeneration === 'string' ? rawData.baseGeneration : undefined;
    const targetMap = findTargetMapForDiff(relPath, targetHint, baseGenHint);

    const loaded = loadDiffFromFile(absPath, targetMap?.graph ?? null, targetMap?.keyToNodeId, maxBytes);
    if (!loaded.ok || !loaded.diff) {
      let diffIssues = loaded.issues;
      if (!targetMap && targetHint) {
        const failedTarget = errors.find(
          (e) => e.kind === 'graph' && (e.relPath === targetHint.replace(/^\.\//, '') || basename(e.relPath) === targetHint.replace(/^\.\//, ''))
        );
        if (failedTarget) {
          diffIssues = [{ path: '$.target', message: `target graph "${targetHint}" failed validation (fix ${failedTarget.relPath} first)` }];
        }
      }
      errors.push({ relPath, absPath, kind: 'diff', issues: diffIssues });
      continue;
    }
    const slug = uniqueDiffSlug(slugifyPath(relPath));
    if (targetMap) {
      targetMap.pairedDiffSlugs.push(slug);
    }
    diffs.push({
      slug,
      relPath,
      absPath,
      format: loaded.format,
      title: loaded.diff.title,
      targetSlug: targetMap?.slug ?? null,
      baseGeneration: loaded.diff.baseGeneration,
      opCount: loaded.diff.operations.length,
      diff: loaded.diff,
      warnings: loaded.warnings,
      fingerprint: loaded.fingerprint
    });
  }

  const fpParts = [
    manifestFp,
    ...maps.map((m) => m.fingerprint),
    ...diffs.map((d) => d.fingerprint),
    ...errors.map((e) => `err:${e.relPath}:${e.issues.map((i) => `${i.path}:${i.message}`).join(',')}`)
  ].filter(Boolean);

  return {
    rootDir,
    title: manifest?.title || basename(rootDir) || 'Canopy Workspace',
    description: manifest?.description,
    defaultTheme: manifest?.defaultTheme ?? 'dark',
    maps,
    diffs,
    errors,
    fingerprint: fpParts.join('|')
  };
}
