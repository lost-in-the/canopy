import { formatClaimCheck } from './diff.ts';
import { evaluateFlow } from './flow.ts';
import { compareCodePoints, sanitizeMermaidId } from './ids.ts';
import {
  resolveBlastOverlay,
  resolveFlowOverlay,
  resolveTimelineWindow,
  verifySnapshotBinding
} from './overlays.ts';
import type {
  ArchBlastOverlay,
  ArchDiffV1,
  ArchFlow,
  ArchFlowOverlay,
  ArchGraphV1,
  ArchSliceV1,
  ArchStateMachine,
  ArchTimelineCommit,
  ArchTimelineOverlay,
  FlowSpan,
  SnapshotBindingCertificate,
  SnapshotBindingResult,
  VerifyDiffResult
} from './types.ts';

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
 * Escapes all Mermaid-significant characters (`#`, `"`, `<`, `>`, `&`, backticks, CR/LF, control chars)
 * for quoted flowchart/state labels.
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
 * Escapes text for Mermaid `sequenceDiagram` messages & participant aliases.
 * Mermaid's sequence lexer treats bare `;` as a statement separator and `#` as an entity/comment prefix;
 * never emit HTML `&amp;`/`&lt;`/`&gt;` entities here (their trailing `;` triggers parse errors).
 */
export function escapeMermaidSequenceText(text: string): string {
  const ENTITIES: Record<string, string> = {
    '#': '#35;',
    ';': '#59;',
    '<': '#60;',
    '>': '#62;',
    '&': '#38;',
    '`': '#96;'
  };
  return stripControlChars(text)
    .replace(/[\r\n]+/g, ' ')
    .replace(/[#;<>&`]/g, (ch) => ENTITIES[ch] ?? ch)
    .trim();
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

function formatCertField(value: unknown): string {
  if (value === undefined || value === null) return 'missing';
  if (typeof value !== 'string') return 'invalid';
  return value.trim().length > 0 ? value : 'missing';
}

function formatCertState(value: unknown): string {
  if (value === undefined || value === null) return 'unspecified';
  if (value === 'clean' || value === 'dirty') return value;
  return typeof value === 'string' && value.trim().length > 0 ? `invalid:${value}` : 'invalid';
}

export type MarkdownOverlayInput =
  | { kind: 'blast'; overlay: ArchBlastOverlay }
  | { kind: 'flow'; overlay: ArchFlowOverlay }
  | {
      kind: 'timeline';
      overlay: ArchTimelineCommit[] | ArchTimelineOverlay;
      fromIndex?: number;
      toIndex?: number;
      snapshotBinding?: SnapshotBindingCertificate;
    };

function isSlice(input: ArchGraphV1 | ArchSliceV1): input is ArchSliceV1 {
  return input.schemaVersion === 'arch.slice.v1';
}

function collectOverlayCertificateAssertions(opts: {
  overlay?: MarkdownOverlayInput;
  overlayCertificate?: SnapshotBindingCertificate;
  overlayBinding?: SnapshotBindingResult;
}): Array<SnapshotBindingCertificate | null | undefined> {
  const certs: Array<SnapshotBindingCertificate | null | undefined> = [];
  if (opts.overlay !== undefined) {
    if (opts.overlay.kind === 'timeline') {
      if (!Array.isArray(opts.overlay.overlay)) {
        certs.push(opts.overlay.overlay?.snapshotBinding);
      }
      certs.push(opts.overlay.snapshotBinding);
    } else {
      certs.push(opts.overlay.overlay?.snapshotBinding);
    }
  }
  certs.push(opts.overlayCertificate);
  if (opts.overlayBinding !== undefined) {
    if (
      typeof opts.overlayBinding === 'object' &&
      opts.overlayBinding !== null &&
      !Array.isArray(opts.overlayBinding)
    ) {
      certs.push(opts.overlayBinding.overlayCertificate);
    } else {
      certs.push(opts.overlayBinding as unknown as SnapshotBindingCertificate | null);
    }
  }
  return certs;
}

function verifyOverlayCertificates(
  input: ArchGraphV1 | ArchSliceV1,
  certs: Array<SnapshotBindingCertificate | null | undefined>
): SnapshotBindingResult {
  const present = certs.filter((c) => c !== undefined);
  if (present.length === 0) {
    return verifySnapshotBinding(input, undefined);
  }
  let verified: SnapshotBindingResult | null = null;
  for (const cert of present) {
    const check = verifySnapshotBinding(input, cert);
    if (!check.bound) return check;
    verified = check;
  }
  return verified ?? verifySnapshotBinding(input, undefined);
}

function reconcileMarkdownOverlayBinding(
  input: ArchGraphV1 | ArchSliceV1,
  opts: {
    overlay?: MarkdownOverlayInput;
    overlayCertificate?: SnapshotBindingCertificate;
    overlayBinding?: SnapshotBindingResult;
  }
): { binding: SnapshotBindingResult; attachmentChecked: boolean } | null {
  if (opts.overlay === undefined && opts.overlayCertificate === undefined && opts.overlayBinding === undefined) {
    return null;
  }
  const certCheck = verifyOverlayCertificates(input, collectOverlayCertificateAssertions(opts));
  if (!certCheck.bound) {
    return { binding: certCheck, attachmentChecked: false };
  }
  const inputUnbound =
    opts.overlayBinding !== undefined &&
    typeof opts.overlayBinding === 'object' &&
    opts.overlayBinding !== null &&
    !Array.isArray(opts.overlayBinding) &&
    !opts.overlayBinding.bound
      ? opts.overlayBinding
      : null;

  if (opts.overlay !== undefined && isSlice(input)) {
    let resolvedBinding: SnapshotBindingResult;
    if (opts.overlay.kind === 'blast') {
      resolvedBinding = resolveBlastOverlay(input, opts.overlay.overlay).binding;
    } else if (opts.overlay.kind === 'flow') {
      resolvedBinding = resolveFlowOverlay(input, opts.overlay.overlay).binding;
    } else {
      const commits = Array.isArray(opts.overlay.overlay)
        ? opts.overlay.overlay
        : opts.overlay.overlay.commits;
      const defaultTo = Math.max(0, commits.length - 1);
      resolvedBinding = resolveTimelineWindow(
        input,
        opts.overlay.overlay,
        opts.overlay.fromIndex ?? 0,
        opts.overlay.toIndex ?? defaultTo,
        opts.overlay.snapshotBinding
      ).binding;
    }
    if (!resolvedBinding.bound) {
      return { binding: resolvedBinding, attachmentChecked: true };
    }
    if (inputUnbound) {
      return { binding: inputUnbound, attachmentChecked: true };
    }
    return { binding: resolvedBinding, attachmentChecked: true };
  }

  // Never trust caller-supplied bound:true; recompute against actual target input.
  // Certificate equality alone proves snapshot consistency only, never current-slice unit attachment.
  // Also never upgrade an already-unbound result (e.g. zero matching units) to Snapshot consistent.
  if (inputUnbound) {
    return { binding: inputUnbound, attachmentChecked: false };
  }
  return { binding: certCheck, attachmentChecked: false };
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
 * Exports an ArchFlow to Mermaid `sequenceDiagram` in hierarchical execution order
 * (`evaluateFlow` waves), emitting `rect` blocks for transaction boundaries and
 * `alt`/`opt`/`loop` blocks for branching fragments without bare `;` syntax errors.
 */
export function toMermaidSequence(
  flow: ArchFlow,
  graph: ArchGraphV1,
  maxBytes = GITHUB_MERMAID_BYTE_BUDGET,
  scenarioId: string | null = null
): MermaidExportResult {
  const nodeMap = new Map(graph.nodes.map((n) => [n.id, n]));
  const evaluated = evaluateFlow(flow, scenarioId);
  const pruneSkipped = !evaluated.isPossibleUnion;
  const ordered: FlowSpan[] = [];
  for (const w of evaluated.waves) {
    for (const sp of w.spans) {
      if (pruneSkipped && evaluated.skippedSpanIds.has(sp.id)) continue;
      ordered.push(sp);
    }
  }

  const actorIds: string[] = [];
  const seen = new Set<string>();
  const addActor = (id: string) => {
    if (!seen.has(id)) { seen.add(id); actorIds.push(id); }
  };
  for (const sp of ordered) {
    addActor(sp.from);
    addActor(sp.to);
  }

  const midMap = new Map<string, string>();
  const lines: string[] = ['sequenceDiagram', '  autonumber'];
  for (const id of actorIds) {
    const mid = sanitizeMermaidId(id);
    midMap.set(id, mid);
    const label = nodeMap.get(id)?.label ?? nodeMap.get(id)?.identifier ?? id;
    lines.push(`  participant ${mid} as ${escapeMermaidSequenceText(label)}`);
  }

  let inTx = false;
  const emitSpan = (sp: FlowSpan, indent: string) => {
    const from = midMap.get(sp.from)!;
    const to = midMap.get(sp.to)!;
    const arrow = sp.kind === 'enqueue' || sp.kind === 'consume' ? '--)' : '->>';
    const label = escapeMermaidSequenceText(sp.label ?? sp.triggerPhase ?? sp.kind);
    if (sp.fragment === 'opt' && (sp.condition || sp.branch)) {
      lines.push(`${indent}opt ${escapeMermaidSequenceText(sp.condition ?? sp.branch ?? 'optional')}`);
      lines.push(`${indent}  ${from}${arrow}${to}: ${label}`);
      lines.push(`${indent}end`);
    } else if (sp.fragment === 'alt' && (sp.condition || sp.branch)) {
      lines.push(`${indent}alt ${escapeMermaidSequenceText(sp.condition ?? sp.branch ?? 'branch')}`);
      lines.push(`${indent}  ${from}${arrow}${to}: ${label}`);
      lines.push(`${indent}end`);
    } else if (sp.repeat) {
      lines.push(`${indent}loop ${escapeMermaidSequenceText(`${sp.repeat.kind}${sp.repeat.max ? ` max ${sp.repeat.max}x` : ''}`)}`);
      lines.push(`${indent}  ${from}${arrow}${to}: ${label}`);
      lines.push(`${indent}end`);
    } else {
      lines.push(`${indent}${from}${arrow}${to}: ${label}`);
    }
  };

  for (const sp of ordered) {
    const isTx = sp.boundary === 'transaction';
    if (isTx && !inTx) {
      lines.push('  rect rgba(241, 183, 58, 0.12)');
      inTx = true;
    } else if (!isTx && inTx) {
      lines.push('  end');
      inTx = false;
    }
    emitSpan(sp, inTx ? '    ' : '  ');
  }
  if (inTx) {
    lines.push('  end');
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
    overlay?: MarkdownOverlayInput;
    overlayBinding?: SnapshotBindingResult;
    overlayCertificate?: SnapshotBindingCertificate;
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

  const cert = isSlice(input) ? input.snapshotBinding : input.meta?.snapshotBinding;
  if (cert !== undefined) {
    if (typeof cert !== 'object' || cert === null || Array.isArray(cert)) {
      parts.push(
        `> Snapshot binding: ${mdInlineCode('invalid')} · Static snapshot consistency only (not cryptographically attested; runtime not checked)`,
        ''
      );
    } else {
      const stateLabel = formatCertState(cert.workingTreeState);
      parts.push(
        `> Snapshot binding: ${mdInlineCode(formatCertField(cert.repository))} @ ${mdInlineCode(formatCertField(cert.revision))} (${mdInlineCode(stateLabel)}) · Extraction: ${mdInlineCode(formatCertField(cert.extractionId))} · Artifact: ${mdInlineCode(formatCertField(cert.artifactId))} · Static snapshot consistency only (not cryptographically attested; runtime not checked)`,
        ''
      );
    }
  }

  const overlayReconciled = reconcileMarkdownOverlayBinding(input, opts);
  if (overlayReconciled) {
    const { binding: effective, attachmentChecked } = overlayReconciled;
    if (effective.bound) {
      if (attachmentChecked) {
        parts.push(
          `> Overlay binding: **Bound** (static snapshot consistency and slice unit attachment; unauthenticated, runtime not checked) — ${mdSafeText(effective.detail)}`,
          ''
        );
      } else {
        parts.push(
          `> Overlay binding: **Snapshot consistent** (static snapshot consistency only; unit attachment not checked for exported target; unauthenticated, runtime not checked) — ${mdSafeText(effective.detail)}`,
          ''
        );
      }
    } else {
      const reasonTag = effective.reason ? ` (${mdInlineCode(effective.reason)})` : '';
      parts.push(`> Overlay binding: **Unbound**${reasonTag} — ${mdSafeText(effective.detail)}`, '');
    }
  }

  if (mmd.ok) {
    parts.push('```mermaid', mmd.mermaid, '```', '');
  } else {
    parts.push(`> **Mermaid export refused:** ${mdSafeText(mmd.refusalReason ?? 'Exceeded budget')}`, '');
  }

  if (opts.diff && opts.diff.operations.length > 0) {
    parts.push(`#### Proposal: ${mdSafeText(opts.diff.title)}`, '');
    parts.push('| Op ID | Operation | Rationale | Runtime Check |');
    parts.push('| :--- | :--- | :--- | :--- |');
    for (const op of opts.diff.operations) {
      const rationale = mdSafeText(op.rationale ?? (op.op === 'add_note' ? op.text : '—'));
      const rt = mdSafeText(formatClaimCheck(op.receipt?.runtime));
      parts.push(`| ${mdInlineCode(op.opId)} | ${mdInlineCode(op.op)} | ${rationale} | ${rt} |`);
    }
    parts.push('');
  }

  if (opts.verify) {
    const s = opts.verify.summary;
    parts.push(
      `#### Verification (${mdInlineCode(opts.verify.baseGeneration)} → ${mdInlineCode(opts.verify.newGeneration)}): ${opts.verify.allRealized ? 'ALL REALIZED' : 'INCOMPLETE'}`,
      '',
      '> Structural check only (ID/edge/property presence in after graph). Separate from fresh extraction, bounded focus reach, and runtime observation.',
      '',
      `Realized: **${s.realized}** · Partial: **${s.partial}** · Unrealized: **${s.unrealized}** · Notes: **${s.info}**`,
      '',
      '| Op ID | Operation | Structural | Runtime Check | Detail |',
      '| :--- | :--- | :--- | :--- | :--- |'
    );
    for (const r of opts.verify.results) {
      const rt = mdSafeText(formatClaimCheck(r.receipt?.runtime));
      parts.push(`| ${mdInlineCode(r.opId)} | ${mdInlineCode(r.op)} | **${mdSafeText(r.status)}** | ${rt} | ${mdSafeText(r.detail)} |`);
    }
    parts.push('');
  }

  return parts.join('\n');
}
