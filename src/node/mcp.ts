import { existsSync, mkdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import {
  compileAuthoringDiff,
  compileAuthoringDoc,
  isAuthoringDiffDoc,
  isAuthoringDoc
} from '../core/author.ts';
import { toMarkdown, toMermaid, toMermaidSequence, toMermaidState } from '../core/exporters.ts';
import { GraphIndex } from '../core/slice.ts';
import type { ArchDiffV1, ArchGraphV1 } from '../core/types.ts';
import { collectDiffWarnings, collectGraphWarnings, validateDiff, validateGraph } from '../core/validate.ts';
import {
  buildStaticPanelsForGraph,
  exportGraphToHtmlString,
  exportWorkspaceToHtmlDir,
  rasterizeSvgToPngFile
} from './export.ts';
import { scanWorkspace } from './workspace.ts';

const MCP_SERVER_NAME = 'canopy';
const MCP_SERVER_VERSION = '0.1.0-alpha.0';
const DEFAULT_PROTOCOL_VERSION = '2024-11-05';

export interface JsonRpcRequest {
  jsonrpc?: string;
  id?: string | number | null;
  method?: string;
  params?: Record<string, unknown>;
}

export interface JsonRpcResponse {
  jsonrpc: '2.0';
  id: string | number | null;
  result?: unknown;
  error?: { code: number; message: string; data?: unknown };
}

interface McpToolDefinition {
  name: string;
  description: string;
  inputSchema: Record<string, unknown>;
}

const GUIDE_GRAPH = `# Canopy Authoring Guide (canopy.author.v1)

Write a JSON object with "$schema": "canopy.author.v1" and "preset": "c4" (or "rails-woods").
- Small graphs (<= 30 nodes) open flat by default; set "view": "grouped" to force grouped overview.
- Workspace files: save graphs as \`<slug>.canopy.json\` and paired diffs as \`<diff-slug>.canopy.diff.json\` (the map slug is derived from its relative filename without \`.canopy.json\`).
- Supported c4 node kinds: person, client, gateway, api, service, worker, database, cache, queue, storage, external, component.
- Nodes use short "key" strings (kebab-case or CamelCase); edges/flows/states/annotations reference those keys.
- Use "groups": { "<key>": "<Display Name>" } and set "group": "<key>" on nodes (external nodes default to "External").

Minimal graph example:
{
  "$schema": "canopy.author.v1",
  "title": "Checkout & Fulfillment",
  "preset": "c4",
  "groups": { "edge": "Edge", "core": "Core Services", "data": "Data" },
  "nodes": [
    { "key": "user", "kind": "person", "label": "Shopper", "group": "edge" },
    { "key": "api", "kind": "api", "label": "Checkout API", "group": "core", "badges": ["REST"] },
    { "key": "db", "kind": "database", "label": "Orders DB", "group": "data", "badges": ["Postgres 16"] }
  ],
  "edges": [
    { "from": "user", "to": "api", "via": "HTTPS" },
    { "from": "api", "to": "db", "via": "TX SQL" }
  ],
  "flows": [
    {
      "id": "checkout",
      "title": "Checkout Flow",
      "steps": [
        { "from": "user", "to": "api", "label": "POST /orders" },
        { "from": "api", "to": "db", "boundary": "transaction", "label": "INSERT order" }
      ]
    }
  ],
  "states": [
    {
      "id": "order-status",
      "owner": "db",
      "field": "status",
      "initial": "pending",
      "values": ["pending", "paid", "failed"],
      "transitions": [
        { "from": "pending", "to": "paid", "event": "capture_ok" },
        { "from": "pending", "to": "failed", "event": "decline" }
      ]
    }
  ],
  "annotations": [
    { "id": "adr-1", "kind": "decision", "title": "Transactional outbox", "target": "api", "body": "Commit order and outbox row together." }
  ]
}`;

const GUIDE_FLOW = `# Canopy Flows & Branching Scenarios

For linear flows, use "steps": [{ "from", "to", "label", "kind": "call"|"enqueue"|"consume"|"external", "boundary"?: "transaction" }].
For branching flows with toggleable scenarios, use "scenarios" + "spans" (do NOT mix steps[] and spans[] in the same flow):
- Every span MUST have non-empty "from" and "to" node keys, unique "id", "parentId" (null for root), and unique sibling "order".
- "branch" is a string label ("alt" | "opt" | "par" | "loop") on a call span (NOT an object).
- Filter spans per scenario using EITHER "condition": "<key>" matched against boolean keys in scenario.conditions (no "!key" negation; use explicit keys like "direct_play": true) OR "scenarioIds": ["s1"].
- Put async follow-up steps as children ("parentId": "<consume-span-id>") of the "consume" span with "links": ["<enqueue-span-id>"].

Branching flow example:
{
  "id": "ingest",
  "title": "Media Ingest",
  "scenarios": [
    { "id": "transcode", "label": "Needs Transcode", "conditions": { "needs_transcode": true, "direct_play": false } },
    { "id": "direct", "label": "Direct Play", "conditions": { "needs_transcode": false, "direct_play": true } }
  ],
  "spans": [
    { "id": "s1", "parentId": null, "order": 1, "from": "api", "to": "db", "kind": "call", "boundary": "transaction", "label": "INSERT item" },
    { "id": "s2", "parentId": "s1", "order": 1, "from": "api", "to": "queue", "kind": "enqueue", "branch": "alt", "condition": "needs_transcode", "label": "Publish transcode job" },
    { "id": "s3", "parentId": "s1", "order": 2, "from": "api", "to": "db", "kind": "call", "branch": "alt", "condition": "direct_play", "label": "Mark ready (Direct Play)" },
    { "id": "s4", "parentId": null, "order": 2, "from": "queue", "to": "worker", "kind": "consume", "links": ["s2"], "condition": "needs_transcode", "label": "Pull transcode job" }
  ]
}`;

const GUIDE_DIFF = `# Canopy Proposal Diffs (canopy.diff.author.v1)

Write a JSON object with "$schema": "canopy.diff.author.v1", "target": "<base-map-slug>", "title", and "operations":
- Supported ops: add_node, update_node, remove_node, move_node, add_edge, remove_edge, rewire_edge, split_node, merge_nodes, add_note.
- Reference existing or earlier-added nodes by their "key" (or identifier/id).
- In add_node / move_node, "group" accepts either a group key from the base map's "groups" OR its display label.
- For remove_edge, specify { "from", "to", "via" } (or "edgeId").
- For rewire_edge, specify { "from", "to", "via" } (or "edgeId") plus "newFrom" and/or "newTo" (aliases: "newSource", "newTarget").

Example:
{
  "$schema": "canopy.diff.author.v1",
  "target": "checkout",
  "title": "Add Redis Cache",
  "operations": [
    { "op": "add_node", "key": "cache", "kind": "cache", "label": "Redis Cache", "group": "data", "badges": ["Redis 7"] },
    { "op": "add_edge", "from": "api", "to": "cache", "via": "GET/SET" },
    { "op": "remove_edge", "from": "api", "to": "db", "via": "READ catalog" }
  ]
}`;

const GUIDE_RECEIPTS = `# Claim-Level Receipts & Agent Interpretation (MCP Division of Labor)

- woods-map stays strictly index-only (typed graph, callers, unknowns, coverage).
- Agent-authored responsibility/custody threads, intent narratives, and assertion-delta overlays belong in Canopy's authoring/MCP flow anchored to deterministic Woods evidence IDs (never invent static/runtime edges).
- Attach an optional "receipt" object on any diff operation or flow span to keep structural realization ("ID/edge exists in after graph") distinct from fresh extraction, bounded focus reach, and runtime observation ("Not checked" when absent):

{
  "receipt": {
    "snapshot": "woods@5743f5d",
    "extraction": { "status": "verified", "detail": "clean build matches" },
    "focusBound": { "status": "bounded_none", "maxHops": 3, "detail": "no row within 3 hops" },
    "runtime": { "status": "not_checked" },
    "assertionDelta": "weakened",
    "provenance": "agent-interpretation"
  }
}

Valid check statuses: "verified" | "failed" | "bounded_none" | "stale" | "not_checked".
Rules enforced by canopy_validate warnings:
- If "assertionDelta" ("kept" | "weakened" | "not_demonstrated") is set, include "provenance" (e.g. "agent-interpretation").
- If "runtime.status" is "verified", include "runtime.source" (e.g. test suite or trace ID).`;

export const MCP_TOOLS: McpToolDefinition[] = [
  {
    name: 'canopy_guide',
    description:
      'Return the concise Canopy authoring schema guide and copy-pasteable JSON templates for canopy.author.v1 graphs, branching flows/scenarios, canopy.diff.author.v1 proposal diffs, and claim-level receipts/interpretation.',
    inputSchema: {
      type: 'object',
      properties: {
        topic: {
          type: 'string',
          enum: ['all', 'graph', 'flow', 'diff', 'receipts'],
          description: 'Which section of the authoring guide to return (default: "all").'
        }
      },
      additionalProperties: false
    }
  },
  {
    name: 'canopy_validate',
    description:
      'Validate a Canopy workspace directory, a single JSON file on disk, or an inline canopy.author.v1 / arch.graph.v1 / canopy.diff.author.v1 / arch.diff.v1 JSON document. Returns structured validation issues and authoring warnings.',
    inputSchema: {
      type: 'object',
      properties: {
        path: {
          type: 'string',
          description: 'Absolute or relative path to a workspace directory or single JSON file.'
        },
        basePath: {
          type: 'string',
          description: 'Optional base graph JSON file path when validating a single shorthand diff file.'
        },
        document: {
          type: 'object',
          description: 'Inline JSON object to validate (alternative to path).'
        },
        baseDocument: {
          type: 'object',
          description: 'Optional inline base graph JSON object when validating an inline shorthand diff.'
        }
      },
      additionalProperties: false
    }
  },
  {
    name: 'canopy_compile',
    description:
      'Compile a canopy.author.v1 graph or canopy.diff.author.v1 proposal diff (from path or inline document) into canonical arch.graph.v1 / arch.diff.v1 JSON, optionally writing the compiled JSON to outPath.',
    inputSchema: {
      type: 'object',
      properties: {
        path: {
          type: 'string',
          description: 'Path to a canopy.author.v1 or canopy.diff.author.v1 JSON file.'
        },
        basePath: {
          type: 'string',
          description: 'Optional path to the base graph file when compiling a shorthand diff.'
        },
        document: {
          type: 'object',
          description: 'Inline canopy.author.v1 or canopy.diff.author.v1 document (alternative to path).'
        },
        baseDocument: {
          type: 'object',
          description: 'Optional inline base graph when compiling an inline shorthand diff.'
        },
        outPath: {
          type: 'string',
          description: 'Optional destination file path to write the compiled canonical JSON.'
        }
      },
      additionalProperties: false
    }
  },
  {
    name: 'canopy_export',
    description:
      'Export a Canopy map or workspace directory (or inline document) to zero-JS single-file HTML, strict-CSP multi-page static HTML site, standalone SVG, PNG, Mermaid, or PR Markdown.',
    inputSchema: {
      type: 'object',
      properties: {
        inputPath: {
          type: 'string',
          description: 'Path to a map JSON file or workspace directory (alternative to document).'
        },
        document: {
          type: 'object',
          description: 'Inline canopy.author.v1 or arch.graph.v1 JSON document (alternative to inputPath).'
        },
        diffPath: {
          type: 'string',
          description: 'Optional path to a canopy.diff.author.v1 or arch.diff.v1 proposal diff to overlay.'
        },
        diffDocument: {
          type: 'object',
          description: 'Optional inline proposal diff object to overlay.'
        },
        format: {
          type: 'string',
          enum: ['html', 'site', 'svg', 'png', 'mermaid', 'markdown'],
          description: 'Output format: html (single-file zero-JS), site (directory), svg, png, mermaid, or markdown.'
        },
        outPath: {
          type: 'string',
          description: 'Destination file path (or directory path for format="site"). Required for png and site; optional for html/svg/mermaid/markdown.'
        },
        view: {
          type: 'string',
          enum: ['architecture', 'flow', 'sequence', 'state'],
          description: 'Diagram view for svg, png, or mermaid export (default: "architecture").'
        },
        flow: {
          type: 'string',
          description: 'Flow ID or 0-based index when view is "flow" or "sequence".'
        },
        scenario: {
          type: 'string',
          description: 'Scenario ID when view is "flow" or "sequence".'
        },
        state: {
          type: 'string',
          description: 'State machine ID or 0-based index when view is "state".'
        },
        theme: {
          type: 'string',
          enum: ['dark', 'light', 'auto'],
          description: 'Color theme for html/site/svg/png output (default: "dark").'
        }
      },
      required: ['format'],
      additionalProperties: false
    }
  }
];

function isObject(v: unknown): v is Record<string, unknown> {
  return typeof v === 'object' && v !== null && !Array.isArray(v);
}

function readJsonFile(filePath: string): { ok: true; data: unknown } | { ok: false; error: string } {
  const abs = resolve(filePath);
  if (!existsSync(abs)) return { ok: false, error: `File not found: ${abs}` };
  try {
    return { ok: true, data: JSON.parse(readFileSync(abs, 'utf8')) as unknown };
  } catch (err) {
    return { ok: false, error: `Invalid JSON in ${abs}: ${err instanceof Error ? err.message : String(err)}` };
  }
}

function compileOrValidateGraph(raw: unknown): {
  ok: boolean;
  graph: ArchGraphV1 | null;
  keyToNodeId?: Record<string, string>;
  issues: Array<{ path: string; message: string }>;
  warnings: Array<{ path: string; message: string }>;
} {
  if (isAuthoringDoc(raw)) {
    const res = compileAuthoringDoc(raw);
    return {
      ok: res.ok,
      graph: res.graph,
      keyToNodeId: res.keyToNodeId,
      issues: res.issues,
      warnings: res.warnings
    };
  }
  const check = validateGraph(raw);
  const graph = check.valid ? (raw as ArchGraphV1) : null;
  return {
    ok: check.valid,
    graph,
    issues: check.issues,
    warnings: graph ? collectGraphWarnings(graph) : (check.warnings ?? [])
  };
}

function compileOrValidateDiff(
  raw: unknown,
  baseGraph: ArchGraphV1 | null,
  keyToNodeId?: Record<string, string>
): {
  ok: boolean;
  diff: ArchDiffV1 | null;
  issues: Array<{ path: string; message: string }>;
  warnings: Array<{ path: string; message: string }>;
} {
  if (isAuthoringDiffDoc(raw)) {
    if (!baseGraph) {
      return {
        ok: false,
        diff: null,
        issues: [{ path: '$.target', message: 'authoring diff requires basePath or baseDocument to resolve node/edge keys' }],
        warnings: []
      };
    }
    const res = compileAuthoringDiff(raw, baseGraph, keyToNodeId);
    return { ok: res.ok, diff: res.diff, issues: res.issues, warnings: res.warnings };
  }
  const check = validateDiff(raw);
  const diff = check.valid ? (raw as ArchDiffV1) : null;
  return {
    ok: check.valid,
    diff,
    issues: check.issues,
    warnings: diff ? collectDiffWarnings(diff, baseGraph) : []
  };
}

function toolOk(payload: unknown): { content: Array<{ type: 'text'; text: string }> } {
  return {
    content: [
      {
        type: 'text',
        text: typeof payload === 'string' ? payload : JSON.stringify(payload, null, 2)
      }
    ]
  };
}

function toolErr(payload: unknown): { isError: true; content: Array<{ type: 'text'; text: string }> } {
  return {
    isError: true,
    content: [
      {
        type: 'text',
        text: typeof payload === 'string' ? payload : JSON.stringify(payload, null, 2)
      }
    ]
  };
}

async function runTool(name: string, args: Record<string, unknown>): Promise<Record<string, unknown>> {
  if (name === 'canopy_guide') {
    const topic = typeof args.topic === 'string' ? args.topic : 'all';
    if (topic === 'graph') return toolOk(GUIDE_GRAPH);
    if (topic === 'flow') return toolOk(GUIDE_FLOW);
    if (topic === 'diff') return toolOk(GUIDE_DIFF);
    if (topic === 'receipts') return toolOk(GUIDE_RECEIPTS);
    return toolOk(`${GUIDE_GRAPH}\n\n${GUIDE_FLOW}\n\n${GUIDE_DIFF}\n\n${GUIDE_RECEIPTS}`);
  }

  if (name === 'canopy_validate') {
    if (typeof args.path === 'string' && args.path.trim()) {
      const abs = resolve(args.path);
      if (!existsSync(abs)) return toolErr({ ok: false, error: `Path not found: ${abs}` });
      if (statSync(abs).isDirectory()) {
        const scan = scanWorkspace(abs);
        const payload = {
          ok: scan.errors.length === 0,
          rootDir: scan.rootDir,
          maps: scan.maps.map((m) => ({
            slug: m.slug,
            file: m.relPath,
            format: m.format,
            generation: m.graph.generation,
            preset: m.graph.preset,
            units: m.graph.nodes.length,
            edges: m.graph.edges.length,
            flows: m.graph.flows?.length ?? 0,
            states: m.graph.states?.length ?? 0,
            pairedDiffs: m.pairedDiffSlugs
          })),
          diffs: scan.diffs.map((d) => ({
            slug: d.slug,
            file: d.relPath,
            targetSlug: d.targetSlug,
            operations: d.diff.operations.length
          })),
          warnings: [
            ...scan.maps.flatMap((m) => m.warnings.map((w) => ({ file: m.relPath, ...w }))),
            ...scan.diffs.flatMap((d) => d.warnings.map((w) => ({ file: d.relPath, ...w })))
          ],
          errors: scan.errors,
          issues: scan.errors
        };
        return scan.errors.length === 0 ? toolOk(payload) : toolErr(payload);
      }

      const loaded = readJsonFile(abs);
      if (!loaded.ok) return toolErr({ ok: false, error: loaded.error });

      const raw = loaded.data;
      if (isAuthoringDiffDoc(raw) || (isObject(raw) && raw.schemaVersion === 'arch.diff.v1')) {
        let baseGraph: ArchGraphV1 | null = null;
        let keyMap: Record<string, string> | undefined;
        if (typeof args.basePath === 'string' && args.basePath.trim()) {
          const baseLoaded = readJsonFile(args.basePath);
          if (!baseLoaded.ok) return toolErr({ ok: false, error: baseLoaded.error });
          const compiledBase = compileOrValidateGraph(baseLoaded.data);
          if (!compiledBase.ok || !compiledBase.graph) {
            return toolErr({ ok: false, error: 'Base graph failed validation', issues: compiledBase.issues });
          }
          baseGraph = compiledBase.graph;
          keyMap = compiledBase.keyToNodeId;
        }
        const res = compileOrValidateDiff(raw, baseGraph, keyMap);
        const payload = {
          ok: res.ok,
          kind: 'diff',
          operations: res.diff?.operations.length ?? 0,
          issues: res.issues,
          warnings: res.warnings
        };
        return res.ok ? toolOk(payload) : toolErr(payload);
      }

      const res = compileOrValidateGraph(raw);
      const payload = {
        ok: res.ok,
        kind: 'graph',
        generation: res.graph?.generation,
        units: res.graph?.nodes.length ?? 0,
        edges: res.graph?.edges.length ?? 0,
        flows: res.graph?.flows?.length ?? 0,
        states: res.graph?.states?.length ?? 0,
        issues: res.issues,
        warnings: res.warnings
      };
      return res.ok ? toolOk(payload) : toolErr(payload);
    }

    if (isObject(args.document)) {
      const raw = args.document;
      if (isAuthoringDiffDoc(raw) || raw.schemaVersion === 'arch.diff.v1') {
        let baseGraph: ArchGraphV1 | null = null;
        let keyMap: Record<string, string> | undefined;
        if (isObject(args.baseDocument)) {
          const baseRes = compileOrValidateGraph(args.baseDocument);
          if (!baseRes.ok || !baseRes.graph) {
            return toolErr({ ok: false, error: 'baseDocument failed validation', issues: baseRes.issues });
          }
          baseGraph = baseRes.graph;
          keyMap = baseRes.keyToNodeId;
        } else if (typeof args.basePath === 'string' && args.basePath.trim()) {
          const baseLoaded = readJsonFile(args.basePath);
          if (!baseLoaded.ok) return toolErr({ ok: false, error: baseLoaded.error });
          const baseRes = compileOrValidateGraph(baseLoaded.data);
          if (!baseRes.ok || !baseRes.graph) {
            return toolErr({ ok: false, error: 'basePath graph failed validation', issues: baseRes.issues });
          }
          baseGraph = baseRes.graph;
          keyMap = baseRes.keyToNodeId;
        }
        const res = compileOrValidateDiff(raw, baseGraph, keyMap);
        const payload = {
          ok: res.ok,
          kind: 'diff',
          operations: res.diff?.operations.length ?? 0,
          issues: res.issues,
          warnings: res.warnings
        };
        return res.ok ? toolOk(payload) : toolErr(payload);
      }

      const res = compileOrValidateGraph(raw);
      const payload = {
        ok: res.ok,
        kind: 'graph',
        generation: res.graph?.generation,
        units: res.graph?.nodes.length ?? 0,
        edges: res.graph?.edges.length ?? 0,
        flows: res.graph?.flows?.length ?? 0,
        states: res.graph?.states?.length ?? 0,
        issues: res.issues,
        warnings: res.warnings
      };
      return res.ok ? toolOk(payload) : toolErr(payload);
    }

    return toolErr({ ok: false, error: 'Provide either "path" or "document" to canopy_validate.' });
  }

  if (name === 'canopy_compile') {
    let raw: unknown;
    if (isObject(args.document)) {
      raw = args.document;
    } else if (typeof args.path === 'string' && args.path.trim()) {
      const loaded = readJsonFile(args.path);
      if (!loaded.ok) return toolErr({ ok: false, error: loaded.error });
      raw = loaded.data;
    } else {
      return toolErr({ ok: false, error: 'Provide either "path" or "document" to canopy_compile.' });
    }

    const isDiff = isAuthoringDiffDoc(raw) || (isObject(raw) && raw.schemaVersion === 'arch.diff.v1');
    if (isDiff) {
      let baseGraph: ArchGraphV1 | null = null;
      let keyMap: Record<string, string> | undefined;
      if (isObject(args.baseDocument)) {
        const baseRes = compileOrValidateGraph(args.baseDocument);
        if (!baseRes.ok || !baseRes.graph) {
          return toolErr({ ok: false, error: 'baseDocument failed validation', issues: baseRes.issues });
        }
        baseGraph = baseRes.graph;
        keyMap = baseRes.keyToNodeId;
      } else if (typeof args.basePath === 'string' && args.basePath.trim()) {
        const baseLoaded = readJsonFile(args.basePath);
        if (!baseLoaded.ok) return toolErr({ ok: false, error: baseLoaded.error });
        const baseRes = compileOrValidateGraph(baseLoaded.data);
        if (!baseRes.ok || !baseRes.graph) {
          return toolErr({ ok: false, error: 'basePath failed validation', issues: baseRes.issues });
        }
        baseGraph = baseRes.graph;
        keyMap = baseRes.keyToNodeId;
      }
      const res = compileOrValidateDiff(raw, baseGraph, keyMap);
      if (!res.ok || !res.diff) return toolErr({ ok: false, issues: res.issues, warnings: res.warnings });
      let writtenPath: string | undefined;
      if (typeof args.outPath === 'string' && args.outPath.trim()) {
        writtenPath = resolve(args.outPath);
        mkdirSync(dirname(writtenPath), { recursive: true });
        writeFileSync(writtenPath, `${JSON.stringify(res.diff, null, 2)}\n`, 'utf8');
      }
      return toolOk({
        ok: true,
        kind: 'diff',
        ...(writtenPath ? { outPath: writtenPath } : {}),
        warnings: res.warnings,
        compiled: res.diff
      });
    }

    const res = compileOrValidateGraph(raw);
    if (!res.ok || !res.graph) return toolErr({ ok: false, issues: res.issues, warnings: res.warnings });
    let writtenPath: string | undefined;
    if (typeof args.outPath === 'string' && args.outPath.trim()) {
      writtenPath = resolve(args.outPath);
      mkdirSync(dirname(writtenPath), { recursive: true });
      writeFileSync(writtenPath, `${JSON.stringify(res.graph, null, 2)}\n`, 'utf8');
    }
    return toolOk({
      ok: true,
      kind: 'graph',
      ...(writtenPath ? { outPath: writtenPath } : {}),
      warnings: res.warnings,
      compiled: res.graph
    });
  }

  if (name === 'canopy_export') {
    const format = typeof args.format === 'string' ? args.format.toLowerCase() : '';
    const themeOpt = args.theme === 'light' || args.theme === 'dark' || args.theme === 'auto' ? args.theme : undefined;
    const svgTheme: 'dark' | 'light' = themeOpt === 'light' ? 'light' : 'dark';
    const outPath = typeof args.outPath === 'string' && args.outPath.trim() ? resolve(args.outPath) : null;

    if (format === 'site') {
      if (typeof args.inputPath !== 'string' || !args.inputPath.trim()) {
        return toolErr({ ok: false, error: 'format="site" requires "inputPath" pointing to a workspace directory.' });
      }
      const absIn = resolve(args.inputPath);
      if (!existsSync(absIn) || !statSync(absIn).isDirectory()) {
        return toolErr({ ok: false, error: `Workspace directory not found: ${absIn}` });
      }
      if (!outPath) {
        return toolErr({ ok: false, error: 'format="site" requires "outPath" destination directory.' });
      }
      const res = await exportWorkspaceToHtmlDir(absIn, outPath, {
        ...(themeOpt ? { theme: themeOpt, svgTheme } : {})
      });
      return toolOk({
        ok: true,
        format: 'site',
        outDir: res.outDir,
        mapCount: res.mapCount,
        files: res.files
      });
    }

    // Single-graph export (from inputPath file or inline document)
    let rawGraph: unknown;
    if (isObject(args.document)) {
      rawGraph = args.document;
    } else if (typeof args.inputPath === 'string' && args.inputPath.trim()) {
      const absIn = resolve(args.inputPath);
      if (!existsSync(absIn)) return toolErr({ ok: false, error: `Input not found: ${absIn}` });
      if (statSync(absIn).isDirectory()) {
        return toolErr({
          ok: false,
          error: `inputPath "${absIn}" is a directory; use format="site" or pass a specific map JSON file.`
        });
      }
      const loaded = readJsonFile(absIn);
      if (!loaded.ok) return toolErr({ ok: false, error: loaded.error });
      rawGraph = loaded.data;
    } else {
      return toolErr({ ok: false, error: 'Provide either "inputPath" or "document" to canopy_export.' });
    }

    const compiled = compileOrValidateGraph(rawGraph);
    if (!compiled.ok || !compiled.graph) {
      return toolErr({ ok: false, error: 'Input graph failed validation', issues: compiled.issues, warnings: compiled.warnings });
    }
    const graph = compiled.graph;

    let diff: ArchDiffV1 | null = null;
    if (isObject(args.diffDocument) || (typeof args.diffPath === 'string' && args.diffPath.trim())) {
      let rawDiff: unknown;
      if (isObject(args.diffDocument)) {
        rawDiff = args.diffDocument;
      } else {
        const loadedDiff = readJsonFile(args.diffPath as string);
        if (!loadedDiff.ok) return toolErr({ ok: false, error: loadedDiff.error });
        rawDiff = loadedDiff.data;
      }
      const dRes = compileOrValidateDiff(rawDiff, graph, compiled.keyToNodeId);
      if (!dRes.ok || !dRes.diff) {
        return toolErr({ ok: false, error: 'Diff failed validation', issues: dRes.issues, warnings: dRes.warnings });
      }
      diff = dRes.diff;
    }

    const view = args.view === 'flow' || args.view === 'sequence' || args.view === 'state' ? args.view : 'architecture';
    const flowId = typeof args.flow === 'string' ? args.flow : undefined;
    const scenarioId = typeof args.scenario === 'string' ? args.scenario : undefined;
    const stateId = typeof args.state === 'string' ? args.state : undefined;

    if (scenarioId && (view === 'flow' || view === 'sequence')) {
      const flows = graph.flows ?? [];
      const targetFlow =
        (flowId ? flows.find((f) => f.id === flowId) ?? (/^\d+$/.test(flowId) ? flows[Number(flowId)] : undefined) : flows[0]) ??
        null;
      const availableScenarios = (targetFlow?.scenarios ?? []).map((s) => s.id);
      if (!targetFlow || !availableScenarios.includes(scenarioId)) {
        return toolErr({
          ok: false,
          error: availableScenarios.length > 0
            ? `Unknown scenario "${scenarioId}" — available scenarios: ${availableScenarios.join(', ')}`
            : `Unknown scenario "${scenarioId}" — selected flow defines no scenarios`
        });
      }
    }

    if (format === 'html') {
      const html = await exportGraphToHtmlString(graph, {
        diff,
        theme: themeOpt ?? 'dark',
        svgTheme
      });
      if (outPath) {
        mkdirSync(dirname(outPath), { recursive: true });
        writeFileSync(outPath, html, 'utf8');
        return toolOk({
          ok: true,
          format: 'html',
          outPath,
          bytes: Buffer.byteLength(html, 'utf8'),
          warnings: compiled.warnings
        });
      }
      return toolOk({ ok: true, format: 'html', bytes: Buffer.byteLength(html, 'utf8'), html });
    }

    if (format === 'svg' || format === 'png') {
      const { panels } = await buildStaticPanelsForGraph(graph, {
        theme: themeOpt ?? 'dark',
        svgTheme,
        view,
        scenarioId,
        diff
      });
      const chosen =
        (flowId && (view === 'flow' || view === 'sequence')
          ? panels.find((p) => p.id.includes(flowId)) ?? panels[0]
          : stateId && view === 'state'
            ? panels.find((p) => p.id.includes(stateId)) ?? panels[0]
            : panels[0]) ?? null;
      if (!chosen) {
        return toolErr({ ok: false, error: `No "${view}" view available in input graph.` });
      }
      const svg = `${chosen.svg}\n`;
      if (format === 'png') {
        if (!outPath) return toolErr({ ok: false, error: 'format="png" requires "outPath".' });
        const pngRes = await rasterizeSvgToPngFile(svg, outPath);
        return toolOk({ ok: true, format: 'png', view, outPath, bytes: pngRes.bytes, warnings: compiled.warnings });
      }
      if (outPath) {
        mkdirSync(dirname(outPath), { recursive: true });
        writeFileSync(outPath, svg, 'utf8');
        return toolOk({
          ok: true,
          format: 'svg',
          view,
          outPath,
          bytes: Buffer.byteLength(svg, 'utf8'),
          warnings: compiled.warnings
        });
      }
      return toolOk({ ok: true, format: 'svg', view, svg });
    }

    if (format === 'markdown') {
      const md = `${toMarkdown(graph, { ...(diff ? { diff } : {}) })}\n`;
      if (outPath) {
        mkdirSync(dirname(outPath), { recursive: true });
        writeFileSync(outPath, md, 'utf8');
        return toolOk({ ok: true, format: 'markdown', outPath, bytes: Buffer.byteLength(md, 'utf8') });
      }
      return toolOk(md);
    }

    if (format === 'mermaid') {
      let mermaidText: string;
      if (view === 'sequence' || view === 'flow') {
        const flows = graph.flows ?? [];
        const flow =
          (flowId ? flows.find((f) => f.id === flowId) ?? (/^\d+$/.test(flowId) ? flows[Number(flowId)] : undefined) : flows[0]) ??
          null;
        if (!flow) return toolErr({ ok: false, error: 'Graph has no matching flow in flows[] for Mermaid export.' });
        const res = toMermaidSequence(flow, graph, undefined, scenarioId);
        if (!res.ok) return toolErr({ ok: false, error: res.refusalReason || 'Mermaid sequence export failed' });
        mermaidText = `${res.mermaid}\n`;
      } else if (view === 'state') {
        const states = graph.states ?? [];
        const sm =
          (stateId ? states.find((s) => s.id === stateId) ?? (/^\d+$/.test(stateId) ? states[Number(stateId)] : undefined) : states[0]) ??
          null;
        if (!sm) return toolErr({ ok: false, error: 'Graph has no matching state machine in states[] for Mermaid export.' });
        const res = toMermaidState(sm);
        if (!res.ok) return toolErr({ ok: false, error: res.refusalReason || 'Mermaid state export failed' });
        mermaidText = `${res.mermaid}\n`;
      } else {
        const idx = new GraphIndex(graph);
        const dv = graph.meta?.defaultView ?? 'auto';
        const useFlat = dv === 'flat' || (dv === 'auto' && graph.nodes.length <= 30);
        const slice = useFlat ? idx.sliceFull() : idx.sliceOverview();
        const res = toMermaid(slice);
        if (!res.ok) return toolErr({ ok: false, error: res.refusalReason || 'Mermaid export failed' });
        mermaidText = `${res.mermaid}\n`;
      }
      if (outPath) {
        mkdirSync(dirname(outPath), { recursive: true });
        writeFileSync(outPath, mermaidText, 'utf8');
        return toolOk({ ok: true, format: 'mermaid', view, outPath, bytes: Buffer.byteLength(mermaidText, 'utf8') });
      }
      return toolOk(mermaidText);
    }

    return toolErr({ ok: false, error: `Unsupported format "${format}". Expected: html, site, svg, png, mermaid, markdown.` });
  }

  return toolErr({ ok: false, error: `Unknown tool "${name}"` });
}

/**
 * Pure JSON-RPC 2.0 MCP message dispatcher.
 * Returns `null` for notifications (messages without an `id`).
 */
export async function handleMcpMessage(msg: unknown): Promise<JsonRpcResponse | null> {
  if (!isObject(msg)) {
    return { jsonrpc: '2.0', id: null, error: { code: -32600, message: 'Invalid Request' } };
  }

  const req = msg as JsonRpcRequest;
  const hasId = Object.hasOwn(req, 'id') && req.id !== undefined;
  const id = hasId ? (req.id ?? null) : null;
  const method = typeof req.method === 'string' ? req.method : '';

  if (!method) {
    if (!hasId) return null;
    return { jsonrpc: '2.0', id, error: { code: -32600, message: 'Invalid Request: missing method' } };
  }

  if (method === 'notifications/initialized' || method.startsWith('notifications/')) {
    return null;
  }

  if (method === 'initialize') {
    const requestedVersion =
      isObject(req.params) && typeof req.params.protocolVersion === 'string'
        ? req.params.protocolVersion
        : DEFAULT_PROTOCOL_VERSION;
    return {
      jsonrpc: '2.0',
      id,
      result: {
        protocolVersion: requestedVersion,
        capabilities: { tools: {} },
        serverInfo: { name: MCP_SERVER_NAME, version: MCP_SERVER_VERSION }
      }
    };
  }

  if (method === 'ping') {
    return { jsonrpc: '2.0', id, result: {} };
  }

  if (method === 'tools/list') {
    return {
      jsonrpc: '2.0',
      id,
      result: { tools: MCP_TOOLS }
    };
  }

  if (method === 'tools/call') {
    const params = isObject(req.params) ? req.params : null;
    const toolName = params && typeof params.name === 'string' ? params.name : '';
    const toolArgs = params && isObject(params.arguments) ? params.arguments : {};
    if (!toolName) {
      return { jsonrpc: '2.0', id, error: { code: -32602, message: 'Invalid params: tool name is required' } };
    }
    if (!MCP_TOOLS.some((t) => t.name === toolName)) {
      return { jsonrpc: '2.0', id, error: { code: -32602, message: `Unknown tool "${toolName}"` } };
    }
    try {
      const result = await runTool(toolName, toolArgs);
      return { jsonrpc: '2.0', id, result };
    } catch (err) {
      return {
        jsonrpc: '2.0',
        id,
        result: toolErr({ ok: false, error: err instanceof Error ? err.message : String(err) })
      };
    }
  }

  if (!hasId) return null;
  return { jsonrpc: '2.0', id, error: { code: -32601, message: `Method not found: ${method}` } };
}

/**
 * Starts the Canopy stdio MCP server (newline-delimited JSON-RPC 2.0 on stdin/stdout).
 * Never writes diagnostic logs to stdout.
 */
export function startMcpStdioServer(
  input: NodeJS.ReadableStream = process.stdin,
  output: NodeJS.WritableStream = process.stdout
): Promise<void> {
  return new Promise((resolveDone) => {
    let buffer = '';
    let chain = Promise.resolve();

    const processLine = (line: string) => {
      const trimmed = line.trim();
      if (!trimmed) return;
      chain = chain.then(async () => {
        let parsed: unknown;
        try {
          parsed = JSON.parse(trimmed);
        } catch {
          const errResp: JsonRpcResponse = {
            jsonrpc: '2.0',
            id: null,
            error: { code: -32700, message: 'Parse error' }
          };
          output.write(`${JSON.stringify(errResp)}\n`);
          return;
        }
        const resp = await handleMcpMessage(parsed);
        if (resp) {
          output.write(`${JSON.stringify(resp)}\n`);
        }
      });
    };

    input.setEncoding('utf8');
    input.on('data', (chunk: string) => {
      buffer += chunk;
      let idx = buffer.indexOf('\n');
      while (idx !== -1) {
        const line = buffer.slice(0, idx);
        buffer = buffer.slice(idx + 1);
        processLine(line);
        idx = buffer.indexOf('\n');
      }
    });

    input.on('end', () => {
      if (buffer.trim()) {
        processLine(buffer);
        buffer = '';
      }
      void chain.then(() => resolveDone());
    });
  });
}
