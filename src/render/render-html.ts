import { formatClaimCheck } from '../core/diff.ts';
import { escapeXml } from '../core/svg-primitives.ts';
import type { ArchAnnotation, ArchDiffV1, ArchFlow, ArchGraphV1, ClaimReceipt, DiffScorecard, EvidenceKind, FlowSpan } from '../core/types.ts';

export interface StaticHtmlPanel {
  id: string;
  navGroup: 'Architecture' | 'Containers' | 'Flows' | 'Sequence' | 'States' | 'Diff';
  label: string;
  subtitle?: string;
  svg: string;
  mermaid?: string;
  steps?: Array<{
    seq: number;
    from: string;
    to: string;
    label: string;
    kind: FlowSpan['kind'];
    evidence?: EvidenceKind;
    triggerPhase?: string;
    boundary?: string;
    attributes?: Record<string, string | number | boolean>;
    receipt?: ClaimReceipt;
  }>;
  edges?: Array<{
    from: string;
    to: string;
    label: string;
    meta?: string;
  }>;
  isDefault?: boolean;
}

export interface StaticMapDocInput {
  slug: string;
  title: string;
  description?: string;
  tags?: string[];
  preset: string;
  generation: string;
  unitCount: number;
  edgeCount: number;
  annotations?: ArchAnnotation[];
  nodeLabels?: Record<string, string>;
  diff?: ArchDiffV1 | null;
  scorecard?: DiffScorecard | null;
  panels: StaticHtmlPanel[];
  backToIndexHref?: string;
}

export interface StaticWorkspaceIndexEntry {
  slug: string;
  href: string;
  title: string;
  description?: string;
  section?: string;
  tags: string[];
  unitCount: number;
  edgeCount: number;
  flowCount: number;
  stateCount: number;
  pairedDiffCount: number;
}

export const STATIC_DOC_CSS = `:root {
  --d-bg: #17161b;
  --d-panel: #1f1e24;
  --d-surface: #28272e;
  --d-border: #3a3843;
  --d-text: #e8eaed;
  --d-bright: #fcfcfd;
  --d-muted: #98a1ad;
  --d-accent: #b580bc;
  --d-link: #7eb1d4;
  --d-ok: #7daa9e;
  --d-warn: #f1b73a;
  --d-err: #ee665f;
  --d-ff-ui: system-ui, -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif;
  --d-ff-mono: ui-monospace, SFMono-Regular, Menlo, Consolas, monospace;
}

@media (prefers-color-scheme: light) {
  :root[data-theme="auto"] {
    --d-bg: #f4f5f7;
    --d-panel: #ffffff;
    --d-surface: #eef0f3;
    --d-border: #d0d5dd;
    --d-text: #1f2328;
    --d-bright: #101114;
    --d-muted: #59636e;
    --d-accent: #7e4384;
    --d-link: #3b5f8a;
    --d-ok: #2f6e61;
    --d-warn: #8a5d00;
    --d-err: #c0392b;
  }
}

:root[data-theme="light"] {
  --d-bg: #f4f5f7;
  --d-panel: #ffffff;
  --d-surface: #eef0f3;
  --d-border: #d0d5dd;
  --d-text: #1f2328;
  --d-bright: #101114;
  --d-muted: #59636e;
  --d-accent: #7e4384;
  --d-link: #3b5f8a;
  --d-ok: #2f6e61;
  --d-warn: #8a5d00;
  --d-err: #c0392b;
}

*, *::before, *::after { box-sizing: border-box; }
body {
  margin: 0;
  background: var(--d-bg);
  color: var(--d-text);
  font-family: var(--d-ff-ui);
  font-size: 14px;
  line-height: 1.5;
}

.doc-shell {
  max-width: 1440px;
  margin: 0 auto;
  padding: 20px 24px 48px;
}

.doc-header {
  display: flex;
  flex-wrap: wrap;
  justify-content: space-between;
  align-items: flex-start;
  gap: 12px;
  padding-bottom: 14px;
  border-bottom: 1px solid var(--d-border);
  margin-bottom: 16px;
}
.doc-back {
  display: inline-block;
  margin-bottom: 6px;
  color: var(--d-link);
  text-decoration: none;
  font-size: 12.5px;
}
.doc-back:hover { text-decoration: underline; }
.doc-title { margin: 0; font-size: 22px; color: var(--d-bright); }
.doc-desc { margin: 6px 0 0; color: var(--d-muted); max-width: 760px; }
.doc-meta {
  display: flex;
  flex-wrap: wrap;
  gap: 6px;
  font-family: var(--d-ff-mono);
  font-size: 11px;
}
.pill {
  padding: 3px 9px;
  border-radius: 999px;
  background: var(--d-surface);
  border: 1px solid var(--d-border);
  color: var(--d-muted);
}

.doc-nav {
  display: flex;
  flex-wrap: wrap;
  gap: 6px;
  margin-bottom: 16px;
  padding: 10px 12px;
  background: var(--d-panel);
  border: 1px solid var(--d-border);
  border-radius: 10px;
}
.nav-group {
  display: inline-flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 5px;
  margin-right: 10px;
}
.nav-group-lbl {
  font-size: 10.5px;
  text-transform: uppercase;
  letter-spacing: 0.06em;
  color: var(--d-muted);
  margin-right: 2px;
}
.nav-link {
  display: inline-block;
  padding: 4px 10px;
  border-radius: 6px;
  background: var(--d-surface);
  border: 1px solid var(--d-border);
  color: var(--d-text);
  text-decoration: none;
  font-size: 12px;
}
.nav-link:hover { border-color: var(--d-accent); color: var(--d-bright); }

/* Zero-JS :target-based view routing (supports both nav tabs and SVG drill-in links!) */
.view-panel { display: none; }
.view-panel:target { display: block; }
.doc-views:not(:has(.view-panel:target)) .view-panel.is-default { display: block; }

.panel-card {
  background: var(--d-panel);
  border: 1px solid var(--d-border);
  border-radius: 10px;
  padding: 14px;
}
.panel-top {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  margin-bottom: 10px;
}
.panel-heading { margin: 0; font-size: 15px; color: var(--d-bright); }
.panel-sub { font-size: 12px; color: var(--d-muted); }

/* Pure-CSS Fit / 1:1 scrollable toggle for wide diagrams */
.fit-check { position: absolute; opacity: 0; pointer-events: none; }
.fit-lbl {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  font-size: 11.5px;
  color: var(--d-muted);
  padding: 3px 9px;
  border-radius: 6px;
  background: var(--d-surface);
  border: 1px solid var(--d-border);
  cursor: pointer;
  user-select: none;
  margin-bottom: 8px;
}
.fit-check:checked + .fit-lbl { border-color: var(--d-link); color: var(--d-bright); }

.svg-stage {
  overflow: auto;
  border: 1px solid var(--d-border);
  border-radius: 8px;
  background: var(--d-bg);
  max-height: 78vh;
}
.svg-stage .canopy-svg { display: block; }
.fit-check:checked ~ .svg-stage .canopy-svg {
  max-width: 100%;
  height: auto;
}
.canopy-card-link { cursor: pointer; }
.canopy-card-link:hover rect { stroke: var(--d-accent); }

.doc-details {
  margin-top: 14px;
  background: var(--d-panel);
  border: 1px solid var(--d-border);
  border-radius: 8px;
  padding: 10px 14px;
}
.doc-details summary {
  cursor: pointer;
  font-weight: 600;
  color: var(--d-bright);
  font-size: 13px;
}
.code-pre {
  margin: 10px 0 0;
  padding: 12px;
  background: var(--d-bg);
  border: 1px solid var(--d-border);
  border-radius: 6px;
  font-family: var(--d-ff-mono);
  font-size: 11.5px;
  overflow: auto;
  color: var(--d-text);
}

.doc-table {
  width: 100%;
  border-collapse: collapse;
  margin-top: 10px;
  font-size: 12px;
}
.doc-table th, .doc-table td {
  text-align: left;
  padding: 6px 8px;
  border-bottom: 1px solid var(--d-border);
  vertical-align: top;
}
.doc-table th { color: var(--d-muted); font-weight: 600; }
.doc-table code { font-family: var(--d-ff-mono); font-size: 11px; }

.ann-grid {
  display: grid;
  grid-template-columns: repeat(auto-fill, minmax(280px, 1fr));
  gap: 10px;
  margin-top: 10px;
}
.ann-box {
  background: var(--d-surface);
  border: 1px solid var(--d-border);
  border-left: 3px solid var(--d-link);
  border-radius: 6px;
  padding: 9px 11px;
}
.ann-box.kind-decision { border-left-color: var(--d-accent); }
.ann-box.kind-warning { border-left-color: var(--d-warn); }
.ann-box-title { font-weight: 600; color: var(--d-bright); margin-bottom: 4px; font-size: 12.5px; }
.ann-box-meta { font-family: var(--d-ff-mono); font-size: 10.5px; color: var(--d-muted); margin-top: 5px; }

.index-grid {
  display: grid;
  grid-template-columns: repeat(auto-fill, minmax(300px, 1fr));
  gap: 14px;
}
.index-card {
  display: block;
  text-decoration: none;
  background: var(--d-panel);
  border: 1px solid var(--d-border);
  border-radius: 10px;
  padding: 14px 16px;
  color: var(--d-text);
}
.index-card:hover { border-color: var(--d-accent); }
.index-card h3 { margin: 0 0 6px; color: var(--d-bright); font-size: 15px; }
.index-card p { margin: 0 0 10px; color: var(--d-muted); font-size: 12.5px; }

@media print {
  .doc-nav, .fit-lbl, .doc-back { display: none !important; }
  .view-panel { display: block !important; page-break-after: always; margin-bottom: 24px; }
  .svg-stage { max-height: none; overflow: visible; border: none; }
  .svg-stage .canopy-svg { max-width: 100%; height: auto; }
}
`;

function renderAnnotationsHtml(annotations: ArchAnnotation[], nodeLabels: Record<string, string>): string {
  if (annotations.length === 0) return '';
  const items = annotations.map((a) => {
    const kindCls = a.kind ? ` kind-${escapeXml(a.kind)}` : '';
    const targetName = a.targetId ? nodeLabels[a.targetId] ?? a.targetId : null;
    return [
      `<div class="ann-box${kindCls}">`,
      a.title ? `  <div class="ann-box-title">${escapeXml(a.title)}</div>` : '',
      `  <div>${escapeXml(a.body)}</div>`,
      targetName ? `  <div class="ann-box-meta">Target: ${escapeXml(targetName)}</div>` : '',
      '</div>'
    ].filter(Boolean).join('\n');
  });
  return [
    '<details class="doc-details" open>',
    `  <summary>Notes &amp; Decisions (${annotations.length})</summary>`,
    `  <div class="ann-grid">\n${items.join('\n')}\n  </div>`,
    '</details>'
  ].join('\n');
}

function renderScorecardHtml(diff: ArchDiffV1, scorecard: DiffScorecard): string {
  const fmtDelta = (v: number) => `${v >= 0 ? '+' : ''}${v}`;
  const opRows = diff.operations.map((op) => {
    const ext = formatClaimCheck(op.receipt?.extraction);
    const focus = formatClaimCheck(op.receipt?.focusBound);
    const rt = formatClaimCheck(op.receipt?.runtime);
    const noteParts = [
      op.receipt?.assertionDelta ? `assertion: ${op.receipt.assertionDelta}` : '',
      op.receipt?.provenance ? `[${op.receipt.provenance}]` : '',
      op.receipt?.snapshot ? `snapshot: ${op.receipt.snapshot}` : ''
    ].filter(Boolean);
    return `      <tr><td><code>${escapeXml(op.opId)}</code></td><td><code>${escapeXml(op.op)}</code></td><td>${escapeXml(ext)}</td><td>${escapeXml(focus)}</td><td>${escapeXml(rt)}</td><td>${noteParts.length > 0 ? escapeXml(noteParts.join(' · ')) : '—'}</td></tr>`;
  });
  return [
    '<details class="doc-details" open>',
    `  <summary>Proposal Diff Scorecard: ${escapeXml(diff.title)} (${diff.operations.length} ops)</summary>`,
    '  <p class="panel-sub">Structural graph delta (bounded 2-hop sync reach); separate from fresh extraction and independent runtime observation.</p>',
    '  <table class="doc-table">',
    '    <thead><tr><th>Metric</th><th>Value / Delta</th></tr></thead>',
    '    <tbody>',
    `      <tr><td>Sync edges delta</td><td>${fmtDelta(scorecard.syncDelta)}</td></tr>`,
    `      <tr><td>Async edges delta</td><td>${fmtDelta(scorecard.asyncDelta)}</td></tr>`,
    `      <tr><td>Cross-boundary edges delta</td><td>${fmtDelta(scorecard.crossBoundaryDelta)}</td></tr>`,
    `      <tr><td>Nodes added / removed</td><td>+${scorecard.nodesAdded} / -${scorecard.nodesRemoved}</td></tr>`,
    ...(scorecard.focusLabel
      ? [`      <tr><td>2-hop reverse sync blast (${escapeXml(scorecard.focusLabel)})</td><td>${scorecard.reverseBlastBefore} &rarr; ${scorecard.reverseBlastAfter}</td></tr>`]
      : []),
    '    </tbody>',
    '  </table>',
    '  <table class="doc-table">',
    '    <thead><tr><th>Op ID</th><th>Structural Op</th><th>Extraction</th><th>Focus Bound</th><th>Runtime Check</th><th>Receipts / Provenance</th></tr></thead>',
    `    <tbody>\n${opRows.join('\n')}\n    </tbody>`,
    '  </table>',
    '</details>'
  ].join('\n');
}

function renderStepsTableHtml(steps: NonNullable<StaticHtmlPanel['steps']>): string {
  if (steps.length === 0) return '';
  const rows = steps.map((s) => {
    const attrs = s.attributes
      ? Object.entries(s.attributes).map(([k, v]) => `<code>${escapeXml(k)}=${escapeXml(String(v))}</code>`).join(' · ')
      : '';
    const bnd = s.boundary ? `<code>${escapeXml(s.boundary)}</code>` : '';
    const evPhase = [
      s.evidence ? `<code>${escapeXml(s.evidence)}</code>` : '',
      s.triggerPhase ? `<code>${escapeXml(s.triggerPhase)}</code>` : ''
    ].filter(Boolean).join(' · ');
    const rt = s.receipt?.runtime
      ? formatClaimCheck(s.receipt.runtime)
      : s.evidence === 'runtime'
        ? 'Observed (runtime span)'
        : 'Not checked';
    return `<tr><td>${s.seq}</td><td>${escapeXml(s.from)} &rarr; ${escapeXml(s.to)}</td><td>${escapeXml(s.label)}</td><td>${evPhase || '—'}</td><td>${bnd || '—'}</td><td>${escapeXml(rt)}</td><td>${attrs || '—'}</td></tr>`;
  });
  return [
    '<details class="doc-details">',
    `  <summary>Step Details, Evidence &amp; Receipts (${steps.length} steps)</summary>`,
    '  <table class="doc-table">',
    '    <thead><tr><th>#</th><th>Call</th><th>Full Label</th><th>Evidence / Phase</th><th>Boundary</th><th>Runtime Check</th><th>Attributes</th></tr></thead>',
    `    <tbody>\n${rows.join('\n')}\n    </tbody>`,
    '  </table>',
    '</details>'
  ].join('\n');
}

function renderEdgesTableHtml(edges: NonNullable<StaticHtmlPanel['edges']>, heading: string): string {
  if (edges.length === 0) return '';
  const rows = edges.map(
    (e) =>
      `<tr><td><code>${escapeXml(e.from)} → ${escapeXml(e.to)}</code></td><td>${escapeXml(e.label)}</td><td>${e.meta ? `<code>${escapeXml(e.meta)}</code>` : '—'}</td></tr>`
  );
  return [
    '<details class="doc-details">',
    `  <summary>${escapeXml(heading)} (${edges.length})</summary>`,
    '  <table class="doc-table">',
    '    <thead><tr><th>Connection</th><th>Full Label</th><th>Details</th></tr></thead>',
    `    <tbody>\n${rows.join('\n')}\n    </tbody>`,
    '  </table>',
    '</details>'
  ].join('\n');
}

/**
 * Generates a zero-JS, `file://`-safe HTML page for a single map with `:target`-based view tabs,
 * clickable SVG drill-in links, scrollable Fit/1:1 stages, annotations, step tables, and Mermaid source.
 */
export function renderSingleMapHtml(
  doc: StaticMapDocInput,
  opts: { theme?: 'dark' | 'light' | 'auto'; stylesheetHref?: string } = {}
): string {
  const theme = opts.theme ?? 'auto';
  const cssTag = opts.stylesheetHref
    ? `<link rel="stylesheet" href="${escapeXml(opts.stylesheetHref)}">`
    : `<style>\n${STATIC_DOC_CSS}\n</style>`;

  // Group nav links cleanly by category
  const groups = new Map<string, StaticHtmlPanel[]>();
  for (const p of doc.panels) {
    const list = groups.get(p.navGroup) ?? [];
    list.push(p);
    groups.set(p.navGroup, list);
  }

  const navHtml = [...groups.entries()]
    .map(([grp, list]) => {
      const links = list
        .map((p) => `<a class="nav-link" href="#${escapeXml(p.id)}">${escapeXml(p.label)}</a>`)
        .join('\n');
      return `<div class="nav-group"><span class="nav-group-lbl">${escapeXml(grp)}:</span>${links}</div>`;
    })
    .join('\n');

  const panelSections = doc.panels
    .map((p, idx) => {
      const defCls = p.isDefault || (idx === 0 && !doc.panels.some((x) => x.isDefault)) ? ' is-default' : '';
      const fitId = `fit-${escapeXml(p.id)}`;
      const mermaidDetails = p.mermaid
        ? `<details class="doc-details"><summary>Mermaid Source</summary><pre class="code-pre">${escapeXml(p.mermaid)}</pre></details>`
        : '';
      const stepsDetails = p.steps && p.steps.length > 0 ? renderStepsTableHtml(p.steps) : '';
      const edgesDetails = p.edges && p.edges.length > 0
        ? renderEdgesTableHtml(p.edges, p.navGroup === 'States' ? 'Full Transition Labels' : 'Full Edge Labels')
        : '';
      return [
        `<section class="view-panel${defCls}" id="${escapeXml(p.id)}">`,
        '  <div class="panel-card">',
        '    <div class="panel-top">',
        `      <h2 class="panel-heading">${escapeXml(p.label)}</h2>`,
        p.subtitle ? `      <span class="panel-sub">${escapeXml(p.subtitle)}</span>` : '',
        '    </div>',
        `    <input type="checkbox" class="fit-check" id="${fitId}" checked>`,
        `    <label class="fit-lbl" for="${fitId}">Fit width (uncheck for 1:1 scroll)</label>`,
        `    <div class="svg-stage">\n${p.svg}\n    </div>`,
        stepsDetails,
        edgesDetails,
        mermaidDetails,
        '  </div>',
        '</section>'
      ].filter(Boolean).join('\n');
    })
    .join('\n');

  const tagsPills = (doc.tags ?? []).map((t) => `<span class="pill">#${escapeXml(t)}</span>`).join('');
  const annHtml = renderAnnotationsHtml(doc.annotations ?? [], doc.nodeLabels ?? {});
  const scoreHtml = doc.diff && doc.scorecard ? renderScorecardHtml(doc.diff, doc.scorecard) : '';

  return [
    '<!doctype html>',
    `<html lang="en" data-theme="${escapeXml(theme)}">`,
    '<head>',
    '  <meta charset="utf-8">',
    '  <meta name="viewport" content="width=device-width, initial-scale=1">',
    `  <title>${escapeXml(doc.title)} — Canopy</title>`,
    `  ${cssTag}`,
    '</head>',
    '<body>',
    '  <div class="doc-shell">',
    '    <header class="doc-header">',
    '      <div>',
    doc.backToIndexHref ? `        <a class="doc-back" href="${escapeXml(doc.backToIndexHref)}">&larr; All Workspace Maps</a>` : '',
    `        <h1 class="doc-title">${escapeXml(doc.title)}</h1>`,
    doc.description ? `        <p class="doc-desc">${escapeXml(doc.description)}</p>` : '',
    '      </div>',
    '      <div class="doc-meta">',
    `        <span class="pill">${doc.unitCount} units</span>`,
    `        <span class="pill">${doc.edgeCount} edges</span>`,
    `        <span class="pill">${escapeXml(doc.preset)}</span>`,
    `        <span class="pill">${escapeXml(doc.generation)}</span>`,
    tagsPills,
    '      </div>',
    '    </header>',
    doc.panels.length > 1 ? `    <nav class="doc-nav" aria-label="Diagram views">\n${navHtml}\n    </nav>` : '',
    `    <main class="doc-views">\n${panelSections}\n    </main>`,
    scoreHtml,
    annHtml,
    '  </div>',
    '</body>',
    '</html>'
  ].filter(Boolean).join('\n');
}

/**
 * Generates a zero-JS, `file://`-safe workspace catalog index page linking to each map's static HTML doc.
 */
export function renderWorkspaceIndexHtml(opts: {
  title: string;
  description?: string;
  entries: StaticWorkspaceIndexEntry[];
  theme?: 'dark' | 'light' | 'auto';
  stylesheetHref: string;
}): string {
  const theme = opts.theme ?? 'auto';
  const cards = opts.entries
    .map((e) => {
      const pills = [
        `<span class="pill">${e.unitCount} units</span>`,
        `<span class="pill">${e.edgeCount} edges</span>`,
        e.flowCount > 0 ? `<span class="pill">${e.flowCount} flow${e.flowCount > 1 ? 's' : ''}</span>` : '',
        e.stateCount > 0 ? `<span class="pill">${e.stateCount} state${e.stateCount > 1 ? 's' : ''}</span>` : '',
        e.pairedDiffCount > 0 ? `<span class="pill">${e.pairedDiffCount} diff</span>` : '',
        ...e.tags.map((t) => `<span class="pill">#${escapeXml(t)}</span>`)
      ].filter(Boolean).join(' ');
      return [
        `<a class="index-card" href="${escapeXml(e.href)}">`,
        `  <h3>${escapeXml(e.title)}</h3>`,
        e.description ? `  <p>${escapeXml(e.description)}</p>` : '',
        `  <div class="doc-meta">${pills}</div>`,
        '</a>'
      ].filter(Boolean).join('\n');
    })
    .join('\n');

  return [
    '<!doctype html>',
    `<html lang="en" data-theme="${escapeXml(theme)}">`,
    '<head>',
    '  <meta charset="utf-8">',
    '  <meta name="viewport" content="width=device-width, initial-scale=1">',
    `  <title>${escapeXml(opts.title)} — Canopy Architecture Docs</title>`,
    `  <link rel="stylesheet" href="${escapeXml(opts.stylesheetHref)}">`,
    '</head>',
    '<body>',
    '  <div class="doc-shell">',
    '    <header class="doc-header">',
    '      <div>',
    `        <h1 class="doc-title">${escapeXml(opts.title)}</h1>`,
    opts.description ? `        <p class="doc-desc">${escapeXml(opts.description)}</p>` : '',
    '      </div>',
    '      <div class="doc-meta">',
    `        <span class="pill">${opts.entries.length} map${opts.entries.length === 1 ? '' : 's'}</span>`,
    '        <span class="pill">Zero-JS Static Docs</span>',
    '      </div>',
    '    </header>',
    `    <main class="index-grid">\n${cards}\n    </main>`,
    '  </div>',
    '</body>',
    '</html>'
  ].filter(Boolean).join('\n');
}

export function buildFlowStepRows(_flow: ArchFlow, graph: ArchGraphV1, spans: FlowSpan[]): NonNullable<StaticHtmlPanel['steps']> {
  const labelMap = new Map(graph.nodes.map((n) => [n.id, n.label ?? n.identifier]));
  return spans.map((sp, idx) => ({
    seq: idx + 1,
    from: labelMap.get(sp.from) ?? sp.from,
    to: labelMap.get(sp.to) ?? sp.to,
    label: sp.label ?? sp.triggerPhase ?? sp.kind,
    kind: sp.kind,
    evidence: sp.evidence,
    triggerPhase: sp.triggerPhase,
    boundary: sp.boundary,
    attributes: sp.attributes,
    receipt: sp.receipt
  }));
}
