import { formatReceiptSummary } from '../core/diff.ts';
import {
  layoutFlowLanes,
  layoutFlowSequence,
  layoutStateMachine,
  type EvaluatedFlow
} from '../core/flow.ts';
import { compareCodePoints } from '../core/ids.ts';
import { buildConfluentHubBuses, placeEdgeLabelsDeterministically } from '../core/label-layout.ts';
import type { LayoutResult } from '../core/layout-engine.ts';
import { resolveKindStyle } from '../core/presets.ts';
import { resolvePalette, resolveToken, type ResolvedPalette, type SvgThemeName } from '../core/svg-palette.ts';
import { escapeXml, fitPillLabel, GLYPHS, roundedOrthoPath, truncateText } from '../core/svg-primitives.ts';
import type { ArchGraphV1, ArchSliceV1, ArchStateMachine, SliceNode } from '../core/types.ts';

export interface RenderSvgOptions {
  presetId?: string;
  theme?: SvgThemeName;
  /** Unique per-SVG prefix for `<defs>` IDs so multiple SVGs in one HTML doc never collide. */
  idPrefix?: string;
  /** Optional map of `sliceNode.id -> href` (e.g. `#container-checkout`) for clickable Overview drill-in cards. */
  nodeHrefs?: Record<string, string>;
}

const SVG_NS = 'http://www.w3.org/2000/svg';
const FF_UI = 'system-ui, -apple-system, BlinkMacSystemFont, sans-serif';
const FF_MONO = 'ui-monospace, SFMono-Regular, Menlo, Consolas, monospace';

function svgHeader(width: number, height: number, palette: ResolvedPalette, idPrefix: string): string {
  const p = escapeXml(idPrefix);
  return [
    `<svg xmlns="${SVG_NS}" width="${width}" height="${height}" viewBox="0 0 ${width} ${height}" class="canopy-svg" role="img">`,
    '<defs>',
    `  <pattern id="${p}grid" width="22" height="22" patternUnits="userSpaceOnUse">`,
    `    <circle cx="1" cy="1" r="0.9" fill="${palette.rule}" opacity="0.45"/>`,
    '  </pattern>',
    `  <marker id="${p}arrow" viewBox="0 0 10 10" refX="8.2" refY="5" markerWidth="6.2" markerHeight="6.2" orient="auto-start-reverse"><path d="M 1 1.5 L 8.5 5 L 1 8.5 z" fill="${palette.dim}"/></marker>`,
    `  <marker id="${p}arrow-hi" viewBox="0 0 10 10" refX="8.2" refY="5" markerWidth="6.2" markerHeight="6.2" orient="auto-start-reverse"><path d="M 1 1.5 L 8.5 5 L 1 8.5 z" fill="${palette.select}"/></marker>`,
    `  <marker id="${p}arrow-add" viewBox="0 0 10 10" refX="8.2" refY="5" markerWidth="6.2" markerHeight="6.2" orient="auto-start-reverse"><path d="M 1 1.5 L 8.5 5 L 1 8.5 z" fill="${palette.fresh}"/></marker>`,
    `  <marker id="${p}arrow-del" viewBox="0 0 10 10" refX="8.2" refY="5" markerWidth="6.2" markerHeight="6.2" orient="auto-start-reverse"><path d="M 1 1.5 L 8.5 5 L 1 8.5 z" fill="${palette.risk}"/></marker>`,
    `  <marker id="${p}arrow-info" viewBox="0 0 10 10" refX="8.2" refY="5" markerWidth="6.2" markerHeight="6.2" orient="auto-start-reverse"><path d="M 1 1.5 L 8.5 5 L 1 8.5 z" fill="${palette.link}"/></marker>`,
    '</defs>',
    `<rect x="0" y="0" width="${width}" height="${height}" fill="${palette.panel}"/>`,
    `<rect x="0" y="0" width="${width}" height="${height}" fill="url(#${p}grid)"/>`
  ].join('\n');
}

function drawCardString(opts: {
  x: number;
  y: number;
  width: number;
  height: number;
  kind: string;
  eyebrow: string;
  title: string;
  sub?: string;
  badge?: string | null;
  status?: string;
  hot?: boolean;
  presetId: string;
  palette: ResolvedPalette;
  href?: string;
}): string {
  const style = resolveKindStyle(opts.presetId, opts.kind);
  const accent = opts.status === 'proposed'
    ? opts.palette.fresh
    : opts.status === 'modified'
      ? opts.palette.mod
      : opts.status === 'removed'
        ? opts.palette.risk
        : resolveToken(style.accentToken, opts.palette);

  const isChromatic = opts.status === 'proposed' || opts.status === 'modified' || opts.status === 'removed';
  const rectStroke = isChromatic ? accent : opts.palette.rule2;
  const rectFill = opts.kind === 'tail' ? opts.palette.surface : opts.palette.bg;
  const rectWidth = opts.status === 'proposed' || opts.status === 'modified' ? '1.85' : '1.25';
  const dashed = style.dashed || opts.kind === 'external' || opts.status === 'proposed' || opts.status === 'removed';
  const dashAttr = dashed ? ' stroke-dasharray="4 3"' : '';
  const opacityAttr = opts.status === 'removed' ? ' opacity="0.72"' : '';

  const maxChars = Math.max(14, Math.floor((opts.width - 18) / 6.7));
  const maxEyebrowChars = Math.max(10, Math.floor((opts.width - 34) / 6.2));
  const glyphD = GLYPHS[style.glyph] ?? GLYPHS.domain!;
  const headerH = 23;
  const dividerStroke = isChromatic ? accent : opts.palette.rule;
  const dividerOpacity = isChromatic ? ' stroke-opacity="0.5"' : '';
  const titleY = opts.sub || (opts.badge && opts.height >= 72) ? 41 : Math.round(headerH + (opts.height - headerH) / 2 + 4.5);
  const parts: string[] = [];
  const cardTooltip = [opts.eyebrow, opts.title, opts.sub, opts.badge].filter(Boolean).join(' · ');

  parts.push(`<g class="node-g" transform="translate(${opts.x}, ${opts.y})"${opacityAttr}>`);
  if (cardTooltip) parts.push(`<title>${escapeXml(cardTooltip)}</title>`);
  parts.push(`<rect x="0" y="0" width="${opts.width}" height="${opts.height}" rx="8" ry="8" fill="${rectFill}" stroke="${rectStroke}" stroke-width="${rectWidth}"${dashAttr}/>`);
  parts.push(`<line x1="0.75" y1="${headerH}" x2="${opts.width - 0.75}" y2="${headerH}" stroke="${dividerStroke}" stroke-width="1"${dividerOpacity}/>`);
  parts.push(`<g transform="translate(9, 6.2) scale(0.95)"><path d="${glyphD}" fill="none" stroke="${accent}" stroke-width="1.45" stroke-linecap="round" stroke-linejoin="round"/></g>`);
  parts.push(`<text x="24" y="15" fill="${opts.palette.mut}" font-family="${FF_UI}" font-size="9.2" font-weight="600">${escapeXml(truncateText(opts.eyebrow.toUpperCase(), maxEyebrowChars))}</text>`);
  parts.push(`<text x="10" y="${titleY}" fill="${opts.palette.bright}" font-family="${FF_UI}" font-size="12" font-weight="600">${escapeXml(truncateText(opts.title, maxChars))}</text>`);
  if (opts.sub) {
    parts.push(`<text x="10" y="56" fill="${opts.palette.mut}" font-family="${FF_MONO}" font-size="10">${escapeXml(truncateText(opts.sub, maxChars + 4))}</text>`);
  }
  if (opts.badge && opts.height >= 72) {
    const bText = truncateText(opts.badge, maxChars + 2);
    const bw = Math.min(opts.width - 20, Math.round(bText.length * 5.8 + 14));
    const bStroke = opts.status === 'proposed' ? opts.palette.fresh : opts.hot ? opts.palette.hot : opts.palette.rule;
    const bFill = opts.status === 'proposed' ? opts.palette.fresh : opts.hot ? opts.palette.hot : opts.palette.mut;
    parts.push(`<rect x="10" y="${opts.height - 22}" width="${bw}" height="15" rx="4" fill="${opts.palette.surface}" stroke="${bStroke}" stroke-width="1"/>`);
    parts.push(`<text x="16" y="${opts.height - 11.5}" fill="${bFill}" font-family="${FF_MONO}" font-size="9.2">${escapeXml(bText)}</text>`);
  }
  parts.push('</g>');

  const inner = parts.join('\n');
  if (opts.href && /^(#|\/|\.\.?\/)/.test(opts.href)) {
    return `<a href="${escapeXml(opts.href)}" class="canopy-card-link">\n${inner}\n</a>`;
  }
  return inner;
}

function subtitleFor(n: SliceNode): string {
  if (n.synthetic && n.unitCount !== undefined) {
    return `${n.unitCount.toLocaleString()} unit${n.unitCount === 1 ? '' : 's'}`;
  }
  if (n.facets?.table) {
    return `⛁ ${n.facets.table}`;
  }
  if (n.identifier && n.identifier !== n.label) {
    return n.identifier;
  }
  return '';
}

function badgeFor(n: SliceNode): string | null {
  if (n.badges && n.badges.length > 0) return n.badges[0]!;
  if (n.status === 'proposed') return '+ proposed';
  if (n.status === 'removed') return '− removed';
  if (n.status === 'modified') return '~ modified';
  return null;
}

/**
 * Pure-Node standalone XML SVG renderer for Architecture / Overview / Container / Full / Diff slices.
 * Uses Canopy's exact confluent hub bus builder and deterministic 0-overlap label placer.
 */
export function renderArchitectureSliceSvg(
  slice: ArchSliceV1,
  layout: LayoutResult,
  opts: RenderSvgOptions = {}
): string {
  const palette = resolvePalette(opts.theme ?? 'dark');
  const presetId = opts.presetId ?? 'c4';
  const idPrefix = opts.idPrefix ?? 's0-';
  const p = escapeXml(idPrefix);

  const sliceNodeMap = new Map(slice.nodes.map((n) => [n.id, n]));
  const sliceEdgeMap = new Map(slice.edges.map((e) => [e.id, e]));
  const posNodes = [...layout.nodes].sort((a, b) => compareCodePoints(a.id, b.id));
  const posEdges = [...layout.edges].sort((a, b) => compareCodePoints(a.id, b.id));

  const edgePolylines = new Map(posEdges.map((pe) => [pe.id, pe.points]));
  const { buses, consumedEdgeIds } = buildConfluentHubBuses(
    posNodes,
    posEdges.map((pe) => {
      const se = sliceEdgeMap.get(pe.id);
      return {
        id: pe.id,
        source: pe.source,
        target: pe.target,
        label: se?.label ?? se?.via ?? '',
        via: se?.via,
        async: Boolean(se?.async),
        status: se?.status
      };
    }),
    4,
    edgePolylines
  );

  const nonBusEdges = posEdges.filter((pe) => !consumedEdgeIds.has(pe.id));
  const labelTextById = new Map<string, { text: string; full: string }>();
  const labelCandidates = nonBusEdges
    .map((pe) => {
      const se = sliceEdgeMap.get(pe.id);
      const rawText = se?.label ?? se?.via ?? '';
      if (!rawText) return null;
      let maxW = 176;
      if (pe.points.length === 2) {
        const dx = Math.abs(pe.points[1]!.x - pe.points[0]!.x);
        const dy = Math.abs(pe.points[1]!.y - pe.points[0]!.y);
        if (dx >= 52 && dy <= 4) {
          maxW = Math.min(176, Math.max(56, Math.floor(dx - 16)));
        }
      }
      const fitted = fitPillLabel(rawText, maxW);
      labelTextById.set(pe.id, { text: fitted.text, full: rawText });
      return {
        id: pe.id,
        source: pe.source,
        target: pe.target,
        points: pe.points,
        labelWidth: fitted.width,
        labelHeight: 16,
        priority: se?.status === 'proposed' || se?.status === 'removed' ? 1 : 10
      };
    })
    .filter((v): v is NonNullable<typeof v> => v !== null);

  const placedLabels = placeEdgeLabelsDeterministically(
    posNodes,
    labelCandidates,
    nonBusEdges.map((pe) => ({ id: pe.id, points: pe.points })),
    { allowWireOverlapFallback: true }
  );

  const edgeParts: string[] = [];
  const labelParts: string[] = [];

  // Confluent hub buses
  for (const bus of buses) {
    const trunkD = roundedOrthoPath(bus.trunk, 8);
    const spineD = `M ${bus.spine.x} ${bus.spine.y1} L ${bus.spine.x} ${bus.spine.y2}`;
    const dash = bus.async ? ' stroke-dasharray="5 4"' : '';
    edgeParts.push('<g class="edge-g">');
    for (const stub of bus.stubs) {
      const bd = roundedOrthoPath(stub.points, 6);
      edgeParts.push(`  <path d="${bd}" fill="none" stroke="${palette.panel}" stroke-width="4.5"/>`);
      edgeParts.push(`  <path d="${bd}" fill="none" stroke="${palette.dim}" stroke-width="1.35"${dash}/>`);
      edgeParts.push(`  <circle cx="${stub.junction.x}" cy="${stub.junction.y}" r="2.6" fill="${palette.dim}"/>`);
    }
    edgeParts.push(`  <path d="${spineD}" fill="none" stroke="${palette.panel}" stroke-width="4.5"/>`);
    edgeParts.push(`  <path d="${spineD}" fill="none" stroke="${palette.dim}" stroke-width="1.6"${dash}/>`);
    edgeParts.push(`  <path d="${trunkD}" fill="none" stroke="${palette.panel}" stroke-width="4.5"/>`);
    edgeParts.push(`  <path d="${trunkD}" fill="none" stroke="${palette.dim}" stroke-width="1.85"${dash} marker-end="url(#${p}arrow)"/>`);
    edgeParts.push('</g>');

    const fittedBus = fitPillLabel(bus.label, 200);
    labelParts.push('<g class="edge-lbl-g bus-lbl">');
    labelParts.push(`  <title>${escapeXml(bus.label)}</title>`);
    labelParts.push(`  <rect x="${bus.labelPos.x - fittedBus.width / 2}" y="${bus.labelPos.y - 8}" width="${fittedBus.width}" height="16" rx="4" fill="${palette.bg}" stroke="${palette.rule2}" stroke-width="1"/>`);
    labelParts.push(`  <text x="${bus.labelPos.x}" y="${bus.labelPos.y + 3}" text-anchor="middle" fill="${palette.text}" font-family="${FF_MONO}" font-size="9.2" font-weight="600">${escapeXml(fittedBus.text)}</text>`);
    labelParts.push('</g>');
  }

  // Individual non-bus edges
  for (const pe of nonBusEdges) {
    const se = sliceEdgeMap.get(pe.id);
    const d = roundedOrthoPath(pe.points, 8);
    const isProposed = se?.status === 'proposed';
    const isRemoved = se?.status === 'removed';
    const stroke = isProposed ? palette.fresh : isRemoved ? palette.risk : palette.dim;
    const sw = isProposed ? '1.9' : '1.4';
    const dash = se?.async || isProposed || isRemoved ? ' stroke-dasharray="5 4"' : '';
    const marker = isProposed ? `url(#${p}arrow-add)` : isRemoved ? `url(#${p}arrow-del)` : `url(#${p}arrow)`;
    const op = isRemoved ? ' opacity="0.78"' : '';

    edgeParts.push(`<g class="edge-g"${op}>`);
    edgeParts.push(`  <path d="${d}" fill="none" stroke="${palette.panel}" stroke-width="4.5"/>`);
    edgeParts.push(`  <path d="${d}" fill="none" stroke="${stroke}" stroke-width="${sw}"${dash} marker-end="${marker}"/>`);
    edgeParts.push('</g>');

    const placed = placedLabels.get(pe.id);
    const placedEntry = labelTextById.get(pe.id);
    if (placed?.visible && placedEntry) {
      const lblBorder = isProposed ? palette.fresh : isRemoved ? palette.risk : palette.rule;
      const lblColor = isProposed ? palette.fresh : isRemoved ? palette.risk : palette.mut;
      const fw = isProposed ? ' font-weight="600"' : '';
      labelParts.push('<g class="edge-lbl-g">');
      labelParts.push(`  <title>${escapeXml(placedEntry.full)}</title>`);
      labelParts.push(`  <rect x="${placed.x - placed.width / 2}" y="${placed.y - placed.height / 2}" width="${placed.width}" height="${placed.height}" rx="4" fill="${palette.panel}" stroke="${lblBorder}" stroke-width="1"/>`);
      labelParts.push(`  <text x="${placed.x}" y="${placed.y + 3}" text-anchor="middle" fill="${lblColor}" font-family="${FF_MONO}" font-size="9.2"${fw}>${escapeXml(placedEntry.text)}</text>`);
      labelParts.push('</g>');
    }
  }

  const nodeParts: string[] = [];
  for (const pn of posNodes) {
    const sn = sliceNodeMap.get(pn.id);
    if (!sn) continue;
    const style = resolveKindStyle(presetId, sn.kind);
    const eyebrow = sn.status === 'proposed' ? `+ ${style.label}` : sn.status === 'removed' ? `− ${style.label}` : style.label;
    nodeParts.push(
      drawCardString({
        x: pn.x,
        y: pn.y,
        width: pn.width,
        height: pn.height,
        kind: sn.kind,
        eyebrow,
        title: sn.label,
        sub: subtitleFor(sn),
        badge: badgeFor(sn),
        status: sn.status,
        hot: sn.hot,
        presetId,
        palette,
        href: opts.nodeHrefs?.[sn.id]
      })
    );
  }

  return [
    svgHeader(layout.width, layout.height, palette, idPrefix),
    ...edgeParts,
    ...nodeParts,
    ...labelParts,
    '</svg>'
  ].join('\n');
}

/**
 * Pure-Node standalone XML SVG renderer for Branching Flow (Swimlanes).
 * Renders the full non-skipped wave union with all fork badges and transaction TX brackets visible.
 */
export function renderFlowLanesSvg(
  evaluated: EvaluatedFlow,
  graph: ArchGraphV1,
  opts: RenderSvgOptions = {}
): string {
  const palette = resolvePalette(opts.theme ?? 'dark');
  const presetId = opts.presetId ?? graph.preset ?? 'c4';
  const idPrefix = opts.idPrefix ?? 'fl-';
  const p = escapeXml(idPrefix);
  const layout = layoutFlowLanes(evaluated, graph);

  const parts: string[] = [svgHeader(layout.width, layout.height, palette, idPrefix)];

  for (const lane of layout.lanes) {
    parts.push(`<rect x="${lane.x}" y="${lane.y}" width="${lane.width}" height="${lane.height}" rx="6" fill="${palette.bg}" fill-opacity="0.45" stroke="${palette.rule}" stroke-dasharray="2 3"/>`);
    parts.push(`<text x="${lane.x + lane.width / 2}" y="${lane.y + 18}" text-anchor="middle" fill="${palette.mut}" font-family="${FF_UI}" font-size="9.2" font-weight="600">${escapeXml(lane.title)}</text>`);
    if (lane.title === 'ASYNC JOBS') {
      parts.push(`<text x="${lane.x + lane.width / 2}" y="${lane.y + 31}" text-anchor="middle" fill="${palette.dim}" font-family="${FF_MONO}" font-size="8.4">DETACHED · ANY ORDER</text>`);
    }
  }

  for (const tx of layout.txBoxes) {
    parts.push('<g class="tx-box-g">');
    parts.push(`  <title>${escapeXml(tx.scopeNote)}</title>`);
    parts.push(`  <rect x="${tx.x}" y="${tx.y}" width="${tx.width}" height="${tx.height}" rx="8" fill="${palette.mod}" fill-opacity="0.09" stroke="${palette.mod}" stroke-width="1.2" stroke-dasharray="5 3"/>`);
    parts.push(`  <text x="${tx.x + 8}" y="${tx.y + 13}" fill="${palette.mod}" font-family="${FF_MONO}" font-size="9" font-weight="700">${escapeXml(tx.label)}</text>`);
    parts.push('</g>');
  }

  const labelParts: string[] = [];
  for (const e of layout.edges) {
    const isSkipped = evaluated.skippedSpanIds.has(e.spanId);
    const d = roundedOrthoPath(e.points, 8);
    const stroke = isSkipped ? palette.dim : palette.link;
    const marker = isSkipped ? `url(#${p}arrow)` : `url(#${p}arrow-info)`;
    const dash = e.async ? ' stroke-dasharray="5 4"' : '';
    const op = isSkipped ? ' opacity="0.42"' : '';
    parts.push(`<g class="edge-g"${op}>`);
    parts.push(`  <path d="${d}" fill="none" stroke="${palette.panel}" stroke-width="4.5"/>`);
    parts.push(`  <path d="${d}" fill="none" stroke="${stroke}" stroke-width="1.85"${dash} marker-end="${marker}"/>`);
    parts.push('</g>');

    if (e.label) {
      const fullLabel = e.condition ? `${e.label} [${e.condition}]` : e.label;
      const fullTitle = [
        fullLabel,
        e.triggerPhase ? `phase=${e.triggerPhase}` : '',
        `evidence=${e.evidence}`,
        e.boundary ? `[${e.boundary}]` : '',
        e.attributes ? Object.entries(e.attributes).map(([k, v]) => `${k}=${String(v)}`).join(' · ') : '',
        formatReceiptSummary(e.receipt, e.evidence)
      ].filter(Boolean).join(' · ');
      const fitted = fitPillLabel(fullLabel, 196);
      labelParts.push(`<g class="edge-lbl-g"${op}>`);
      labelParts.push(`  <title>${escapeXml(fullTitle)}</title>`);
      labelParts.push(`  <rect x="${e.labelPos.x - fitted.width / 2}" y="${e.labelPos.y - 8}" width="${fitted.width}" height="16" rx="4" fill="${palette.panel}" stroke="${palette.rule}" stroke-width="1"/>`);
      labelParts.push(`  <text x="${e.labelPos.x}" y="${e.labelPos.y + 3}" text-anchor="middle" fill="${palette.mut}" font-family="${FF_MONO}" font-size="9.2">${escapeXml(fitted.text)}</text>`);
      labelParts.push('</g>');
    }
  }

  for (const n of layout.nodes) {
    const style = resolveKindStyle(presetId, n.kind);
    parts.push(
      drawCardString({
        x: n.x,
        y: n.y,
        width: n.width,
        height: n.height,
        kind: n.kind,
        eyebrow: style.label,
        title: n.label,
        sub: n.sub,
        presetId,
        palette
      })
    );
  }

  for (const fk of layout.forks) {
    parts.push(`<g transform="translate(${fk.x - 28}, ${fk.y - 9})">`);
    parts.push(`  <rect x="0" y="0" width="56" height="17" rx="4" fill="${palette.panel}" stroke="${palette.hot}" stroke-width="1"/>`);
    parts.push(`  <text x="28" y="11.5" text-anchor="middle" fill="${palette.hot}" font-family="${FF_MONO}" font-size="8.8" font-weight="600">${fk.branchCount > 1 ? `FORK ×${fk.branchCount}` : '1 PATH'}</text>`);
    parts.push('</g>');
  }

  parts.push(...labelParts, '</svg>');
  return parts.join('\n');
}

/**
 * Pure-Node standalone XML SVG renderer for Sequence Diagrams (with lifelines + TX boxes).
 */
export function renderSequenceSvg(
  evaluated: EvaluatedFlow,
  graph: ArchGraphV1,
  opts: RenderSvgOptions = {}
): string {
  const palette = resolvePalette(opts.theme ?? 'dark');
  const presetId = opts.presetId ?? graph.preset ?? 'c4';
  const idPrefix = opts.idPrefix ?? 'sq-';
  const p = escapeXml(idPrefix);
  const seq = layoutFlowSequence(evaluated, graph);

  const parts: string[] = [svgHeader(seq.width, seq.height, palette, idPrefix)];

  for (const tx of seq.txBoxes) {
    parts.push('<g class="tx-box-g">');
    parts.push(`  <title>${escapeXml(tx.scopeNote)}</title>`);
    parts.push(`  <rect x="${tx.x}" y="${tx.y}" width="${tx.width}" height="${tx.height}" rx="6" fill="${palette.mod}" fill-opacity="0.09" stroke="${palette.mod}" stroke-width="1.2" stroke-dasharray="5 3"/>`);
    parts.push(`  <text x="${tx.x + 8}" y="${tx.y + 13}" fill="${palette.mod}" font-family="${FF_MONO}" font-size="9" font-weight="700">${escapeXml(tx.label)}</text>`);
    parts.push('</g>');
  }

  for (const a of seq.actors) {
    const actorStyle = resolveKindStyle(presetId, a.kind);
    parts.push(`<line x1="${a.x}" y1="${a.topY + 54}" x2="${a.x}" y2="${a.bottomY}" class="lifeline" stroke="${palette.rule2}" stroke-width="1.2" stroke-dasharray="4 4"/>`);
    parts.push(
      drawCardString({
        x: a.x - Math.floor(a.width / 2),
        y: a.topY,
        width: a.width,
        height: 54,
        kind: a.kind,
        eyebrow: actorStyle.label,
        title: a.label,
        presetId,
        palette
      })
    );
  }

  for (const m of seq.messages) {
    const op = m.skipped ? ' opacity="0.42"' : '';
    const d = m.fromX === m.toX
      ? `M ${m.fromX} ${m.y - 8} L ${m.fromX + 34} ${m.y - 8} L ${m.fromX + 34} ${m.y + 10} L ${m.fromX + 2} ${m.y + 10}`
      : `M ${m.fromX} ${m.y} L ${m.toX} ${m.y}`;
    const stroke = m.skipped ? palette.dim : palette.link;
    const marker = m.skipped ? `url(#${p}arrow)` : `url(#${p}arrow-info)`;
    const dash = m.async ? ' stroke-dasharray="5 4"' : '';

    parts.push(`<g class="edge-g"${op}>`);
    parts.push(`  <path d="${d}" fill="none" stroke="${stroke}" stroke-width="1.75"${dash} marker-end="${marker}"/>`);
    const tags = [m.condition ? `[${m.condition}]` : '', m.repeat ?? ''].filter(Boolean).join(' ');
    const fullText = `${m.seq}. ${m.label}${tags ? ` ${tags}` : ''}`;
    const fullTitle = [
      fullText,
      m.triggerPhase ? `phase=${m.triggerPhase}` : '',
      `evidence=${m.evidence}`,
      m.boundary ? `[${m.boundary}]` : '',
      m.attributes ? Object.entries(m.attributes).map(([k, v]) => `${k}=${String(v)}`).join(' · ') : '',
      formatReceiptSummary(m.receipt, m.evidence)
    ].filter(Boolean).join(' · ');
    const spanPx = m.fromX === m.toX ? 240 : Math.abs(m.toX - m.fromX);
    const maxPillW = Math.min(420, Math.max(204, spanPx - 12));
    const fitted = fitPillLabel(fullText, maxPillW);
    const lx = m.fromX === m.toX ? m.fromX + Math.round(fitted.width / 2) + 8 : Math.round((m.fromX + m.toX) / 2);
    parts.push(`  <title>${escapeXml(fullTitle)}</title>`);
    parts.push(`  <rect x="${lx - fitted.width / 2}" y="${m.y - 21}" width="${fitted.width}" height="16" rx="4" fill="${palette.panel}" stroke="${palette.rule}" stroke-width="1"/>`);
    parts.push(`  <text x="${lx}" y="${m.y - 10}" text-anchor="middle" fill="${palette.mut}" font-family="${FF_MONO}" font-size="9.2">${escapeXml(fitted.text)}</text>`);
    parts.push('</g>');
  }

  parts.push('</svg>');
  return parts.join('\n');
}

/**
 * Pure-Node standalone XML SVG renderer for State Machine diagrams.
 */
export function renderStateMachineSvg(
  sm: ArchStateMachine,
  graph: ArchGraphV1,
  opts: RenderSvgOptions = {}
): string {
  const palette = resolvePalette(opts.theme ?? 'dark');
  const presetId = opts.presetId ?? graph.preset ?? 'c4';
  const idPrefix = opts.idPrefix ?? 'st-';
  const p = escapeXml(idPrefix);
  const st = layoutStateMachine(sm, graph);

  const parts: string[] = [svgHeader(st.width, st.height, palette, idPrefix)];
  const labelParts: string[] = [];

  for (const tr of st.transitions) {
    const d = tr.points.map((pt, i) => `${i === 0 ? 'M' : 'L'} ${pt.x} ${pt.y}`).join(' ');
    parts.push(`<path d="${d}" fill="none" stroke="${palette.link}" stroke-width="1.75" marker-end="url(#${p}arrow-info)"/>`);
    const fullTr = `${tr.event} ${tr.guardText} ${tr.sideEffectText}`.trim();
    const fitted = fitPillLabel(fullTr, 200);
    labelParts.push('<g class="edge-lbl-g">');
    labelParts.push(`  <title>${escapeXml(`${tr.from} → ${tr.to}: ${fullTr}`)}</title>`);
    labelParts.push(`  <rect x="${tr.labelPos.x - fitted.width / 2}" y="${tr.labelPos.y - 8}" width="${fitted.width}" height="16" rx="4" fill="${palette.panel}" stroke="${palette.rule}" stroke-width="1"/>`);
    labelParts.push(`  <text x="${tr.labelPos.x}" y="${tr.labelPos.y + 3}" text-anchor="middle" fill="${palette.mut}" font-family="${FF_MONO}" font-size="9.2">${escapeXml(fitted.text)}</text>`);
    labelParts.push('</g>');
  }

  for (const s of st.states) {
    parts.push(
      drawCardString({
        x: s.x,
        y: s.y,
        width: s.width,
        height: s.height,
        kind: s.isInitial ? 'controller' : 'model',
        eyebrow: s.isInitial ? 'INITIAL STATE' : 'STATE',
        title: s.label,
        sub: `${st.ownerLabel}.${st.field}`,
        presetId,
        palette
      })
    );
  }

  parts.push(...labelParts, '</svg>');
  return parts.join('\n');
}
