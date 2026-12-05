import { compareCodePoints, sanitizeMermaidId } from './ids.ts';
import type { ArchDiffV1, ArchFlow, ArchGraphV1, ArchSliceV1, ArchStateMachine, VerifyDiffResult } from './types.ts';

/** Matches GitHub / WoodsMap::MermaidExport refusal threshold (65,536 UTF-8 bytes). */
export const GITHUB_MERMAID_BYTE_BUDGET = 65536;
const utf8Encoder = new TextEncoder();

export interface MermaidExportResult {
  ok: boolean;
  mermaid: string;
  byteCount: number;
  refusalReason?: string;
}

function stripControlChars(text: string, stripWhitespaceControls = false): string {
  let out = '';
  for (let i = 0; i < text.length; i++) {
    const code = text.charCodeAt(i);
    if (code === 0x7f) continue;
    if (code < 0x20) {
      if (!stripWhitespaceControls && (code === 0x09 || code === 0x0a || code === 0x0d)) {
        out += text[i];
      }
      continue;
    }
    out += text[i];
  }
  return out;
}

/**
 * Escapes all Mermaid-significant characters (`#`, `"`, `<`, `>`, `&`, backticks, CR/LF, control chars).
 */
export function escapeMermaidLabel(text: string): string {
  return stripControlChars(text)
    .replace(/[\r\n]+/g, ' ')
    .replace(/#/g, '#35;')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '#quot;')
    .replace(/`/g, '#96;');
}

/**
 * Sanitizes untrusted text (e.g., agent diffs, rationales, titles) for safe Markdown headings/cells.
 * Prevents HTML injection, fake table rows, image embeds, and backtick breakouts.
 */
export function mdSafeText(text: string): string {
  return stripControlChars(text)
    .replace(/[\r\n]+/g, ' ')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/\\/g, '\\\\')
    .replace(/([|`[\]!])/g, '\\$1')
    .trim();
}

function mdInlineCode(text: string): string {
  const clean = stripControlChars(text, true).replace(/`/g, '');
  return `\`${clean}\``;
}

function isSlice(input: ArchGraphV1 | ArchSliceV1): input is ArchSliceV1 {
  return input.schemaVersion === 'arch.slice.v1';
}

function finalizeMermaid(mermaid: string, maxBytes: number): MermaidExportResult {
  const byteCount = utf8Encoder.encode(mermaid).byteLength;
  if (byteCount > maxBytes) {
    return {
      ok: false,
      mermaid: '',
      byteCount,
      refusalReason: `Mermaid output (${byteCount} bytes) exceeds the ${maxBytes}-byte GitHub budget. Narrow the slice before exporting.`
    };
  }
  return { ok: true, mermaid, byteCount };
}

/**
 * Deterministic, collision-safe Mermaid flowchart exporter.
 * Enforces the 65,536-byte GitHub Mermaid limit (refuse-with-reason rather than emitting broken output).
 */
export function toMermaid(
  input: ArchGraphV1 | ArchSliceV1,
  opts: { direction?: 'LR' | 'TD'; maxBytes?: number } = {}
): MermaidExportResult {
  const dir = opts.direction ?? 'LR';
  const maxBytes = opts.maxBytes ?? GITHUB_MERMAID_BYTE_BUDGET;

  const rawNodes = isSlice(input)
    ? input.nodes.map((n) => ({
        id: n.id,
        label: n.unitCount ? `${n.label} (${n.unitCount})` : n.label,
        status: n.status ?? 'existing'
      }))
    : input.nodes.map((n) => ({
        id: n.id,
        label: `${n.label ?? n.identifier} (${n.type})`,
        status: n.status ?? 'existing'
      }));

  const rawEdges = isSlice(input)
    ? input.edges.map((e) => ({
        id: e.id,
        source: e.source,
        target: e.target,
        label: e.label ?? e.via ?? '',
        async: e.async,
        status: e.status ?? 'existing'
      }))
    : input.edges.map((e) => ({
        id: e.id,
        source: e.source,
        target: e.target,
        label: e.label ?? e.via ?? '',
        async: Boolean(e.async),
        status: e.status ?? 'existing'
      }));

  const nodes = [...rawNodes].sort((a, b) => compareCodePoints(a.id, b.id));
  const edges = [...rawEdges].sort(
    (a, b) => compareCodePoints(a.source, b.source) || compareCodePoints(a.target, b.target) || compareCodePoints(a.id, b.id)
  );

  const idMap = new Map<string, string>();
  const usedIds = new Set<string>();
  for (const n of nodes) {
    let mid = sanitizeMermaidId(n.id);
    let suffix = 1;
    while (usedIds.has(mid)) mid = `${sanitizeMermaidId(n.id)}_${suffix++}`;
    usedIds.add(mid);
    idMap.set(n.id, mid);
  }

  const lines: string[] = [`flowchart ${dir}`];
  const proposedIds: string[] = [];
  const modifiedIds: string[] = [];
  const removedIds: string[] = [];

  for (const n of nodes) {
    const mid = idMap.get(n.id)!;
    lines.push(`  ${mid}["${escapeMermaidLabel(n.label)}"]`);
    if (n.status === 'proposed') proposedIds.push(mid);
    else if (n.status === 'modified') modifiedIds.push(mid);
    else if (n.status === 'removed') removedIds.push(mid);
  }

  for (const e of edges) {
    const src = idMap.get(e.source);
    const tgt = idMap.get(e.target);
    if (!src || !tgt) continue;
    const isDashed = e.async || e.status === 'removed' || e.status === 'proposed';
    const prefix = e.status === 'proposed' ? '+ ' : e.status === 'removed' ? '- ' : '';
    const fullLabel = escapeMermaidLabel(`${prefix}${e.label}`.trim());
    if (isDashed) {
      lines.push(fullLabel ? `  ${src} -. "${fullLabel}" .-> ${tgt}` : `  ${src} -.-> ${tgt}`);
    } else {
      lines.push(fullLabel ? `  ${src} -->|"${fullLabel}"| ${tgt}` : `  ${src} --> ${tgt}`);
    }
  }

  if (proposedIds.length > 0) {
    lines.push('  classDef proposed stroke:#7DAA9E,stroke-dasharray:4 2,stroke-width:2px');
    lines.push(`  class ${proposedIds.join(',')} proposed`);
  }
  if (modifiedIds.length > 0) {
    lines.push('  classDef modified stroke:#F1B73A,stroke-width:2px');
    lines.push(`  class ${modifiedIds.join(',')} modified`);
  }
  if (removedIds.length > 0) {
    lines.push('  classDef removed stroke:#EE665F,stroke-dasharray:3 3');
    lines.push(`  class ${removedIds.join(',')} removed`);
  }

  return finalizeMermaid(lines.join('\n'), maxBytes);
}

/**
 * Exports an OTel-shaped ArchFlow to native Mermaid `sequenceDiagram` with `par`/`opt`/`loop` blocks.
 */
export function toMermaidSequence(flow: ArchFlow, graph: ArchGraphV1, maxBytes = GITHUB_MERMAID_BYTE_BUDGET): MermaidExportResult {
  const nodeMap = new Map(graph.nodes.map((n) => [n.id, n]));
  const actorIds: string[] = [];
  const seen = new Set<string>();
  const addActor = (id: string) => {
    if (!seen.has(id)) { seen.add(id); actorIds.push(id); }
  };
  for (const sp of flow.spans) {
    addActor(sp.from);
    addActor(sp.to);
  }

  const midMap = new Map<string, string>();
  const lines: string[] = ['sequenceDiagram', '  autonumber'];
  for (const id of actorIds) {
    const mid = sanitizeMermaidId(id);
    midMap.set(id, mid);
    const label = nodeMap.get(id)?.label ?? nodeMap.get(id)?.identifier ?? id;
    lines.push(`  participant ${mid} as ${escapeMermaidLabel(label)}`);
  }

  const ordered = [...flow.spans].sort((a, b) => a.order - b.order || compareCodePoints(a.id, b.id));
  for (const sp of ordered) {
    const from = midMap.get(sp.from)!;
    const to = midMap.get(sp.to)!;
    const arrow = sp.kind === 'enqueue' || sp.kind === 'consume' ? '--)' : '->>';
    const label = escapeMermaidLabel(sp.label ?? sp.kind);
    if (sp.fragment === 'opt' && sp.condition) {
      lines.push(`  opt ${escapeMermaidLabel(sp.condition)}`);
      lines.push(`    ${from}${arrow}${to}: ${label}`);
      lines.push('  end');
    } else if (sp.repeat) {
      lines.push(`  loop ${escapeMermaidLabel(`${sp.repeat.kind}${sp.repeat.max ? ` max ${sp.repeat.max}x` : ''}`)}`);
      lines.push(`    ${from}${arrow}${to}: ${label}`);
      lines.push('  end');
    } else {
      lines.push(`  ${from}${arrow}${to}: ${label}`);
    }
  }

  return finalizeMermaid(lines.join('\n'), maxBytes);
}

/**
 * Exports an ArchStateMachine to Mermaid `stateDiagram-v2`.
 */
export function toMermaidState(sm: ArchStateMachine, maxBytes = GITHUB_MERMAID_BYTE_BUDGET): MermaidExportResult {
  const lines: string[] = ['stateDiagram-v2'];
  if (sm.initial) lines.push(`  [*] --> ${sanitizeMermaidId(sm.initial)}`);
  for (const v of sm.values) {
    lines.push(`  state "${escapeMermaidLabel(v)}" as ${sanitizeMermaidId(v)}`);
  }
  for (const tr of sm.transitions) {
    const sources = typeof tr.from === 'string'
      ? [tr.from]
      : Array.isArray(tr.from)
        ? tr.from
        : sm.values.filter((v) => v !== tr.to);
    const guard = tr.guards?.length ? ` [${tr.guards.join(', ')}]` : '';
    const lbl = escapeMermaidLabel(`${tr.event}${guard}`);
    for (const s of sources) {
      lines.push(`  ${sanitizeMermaidId(s)} --> ${sanitizeMermaidId(tr.to)}: ${lbl}`);
    }
  }
  return finalizeMermaid(lines.join('\n'), maxBytes);
}

/**
 * Generates an injection-safe, PR-ready Markdown bundle.
 */
export function toMarkdown(
  input: ArchGraphV1 | ArchSliceV1,
  opts: {
    title?: string;
    diff?: ArchDiffV1;
    verify?: VerifyDiffResult;
    direction?: 'LR' | 'TD';
  } = {}
): string {
  const heading = mdSafeText(opts.title ?? (isSlice(input) ? `Architecture Slice (${input.viewKind})` : input.meta?.title ?? 'Architecture Map'));
  const mmd = toMermaid(input, { direction: opts.direction });
  const parts: string[] = [`### ${heading}`, ''];

  if (isSlice(input)) {
    const t = input.truncation;
    const reasonText = t.reason ? ` — ${mdSafeText(t.reason)}` : '';
    parts.push(
      `> Generation: ${mdInlineCode(input.generation)} · Grouping: ${mdInlineCode(input.groupingMode)} · Showing **${t.visibleNodes}** cards / **${t.visibleEdges}** edges (from **${t.totalUnits}** total units)${reasonText}`,
      ''
    );
  } else {
    parts.push(`> Generation: ${mdInlineCode(input.generation)} · Nodes: **${input.nodes.length}** · Edges: **${input.edges.length}**`, '');
  }

  if (mmd.ok) {
    parts.push('```mermaid', mmd.mermaid, '```', '');
  } else {
    parts.push(`> **Mermaid export refused:** ${mdSafeText(mmd.refusalReason ?? 'Exceeded budget')}`, '');
  }

  if (opts.diff && opts.diff.operations.length > 0) {
    parts.push(`#### Proposal: ${mdSafeText(opts.diff.title)}`, '');
    parts.push('| Op ID | Operation | Rationale |');
    parts.push('| :--- | :--- | :--- |');
    for (const op of opts.diff.operations) {
      const rationale = mdSafeText(op.rationale ?? (op.op === 'add_note' ? op.text : '—'));
      parts.push(`| ${mdInlineCode(op.opId)} | ${mdInlineCode(op.op)} | ${rationale} |`);
    }
    parts.push('');
  }

  if (opts.verify) {
    const s = opts.verify.summary;
    parts.push(
      `#### Verification (${mdInlineCode(opts.verify.baseGeneration)} → ${mdInlineCode(opts.verify.newGeneration)}): ${opts.verify.allRealized ? 'ALL REALIZED' : 'INCOMPLETE'}`,
      '',
      `Realized: **${s.realized}** · Partial: **${s.partial}** · Unrealized: **${s.unrealized}** · Notes: **${s.info}**`,
      '',
      '| Op ID | Operation | Status | Detail |',
      '| :--- | :--- | :--- | :--- |'
    );
    for (const r of opts.verify.results) {
      parts.push(`| ${mdInlineCode(r.opId)} | ${mdInlineCode(r.op)} | **${mdSafeText(r.status)}** | ${mdSafeText(r.detail)} |`);
    }
    parts.push('');
  }

  return parts.join('\n');
}
