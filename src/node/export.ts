import { existsSync, mkdirSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { applyDiff, computeDiffScorecard } from '../core/diff.ts';
import { toMermaid, toMermaidSequence, toMermaidState } from '../core/exporters.ts';
import { evaluateFlow } from '../core/flow.ts';
import { compareCodePoints } from '../core/ids.ts';
import { GraphIndex } from '../core/slice.ts';
import type { SvgThemeName } from '../core/svg-palette.ts';
import type { ArchDiffV1, ArchGraphV1 } from '../core/types.ts';
import {
  buildFlowStepRows,
  renderSingleMapHtml,
  renderWorkspaceIndexHtml,
  STATIC_DOC_CSS,
  type StaticHtmlPanel,
  type StaticWorkspaceIndexEntry
} from '../render/render-html.ts';
import {
  renderArchitectureSliceSvg,
  renderFlowLanesSvg,
  renderSequenceSvg,
  renderStateMachineSvg
} from '../render/render-svg.ts';
import { layoutSliceInNode } from './layout-node.ts';
import { scanWorkspace, slugifyPath } from './workspace.ts';

export interface HeadlessExportOptions {
  theme?: 'dark' | 'light' | 'auto';
  svgTheme?: SvgThemeName;
  view?: 'all' | 'architecture' | 'flow' | 'sequence' | 'state';
  scenarioId?: string | null;
  diff?: ArchDiffV1 | null;
  singleFile?: boolean;
  backToIndexHref?: string;
}

function slugPart(raw: string): string {
  return raw
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '') || 'item';
}

/**
 * Renders all requested views of a graph into namespaced SVG panels (pure Node, zero Chromium).
 */
export async function buildStaticPanelsForGraph(
  baseGraph: ArchGraphV1,
  opts: HeadlessExportOptions = {}
): Promise<{
  effectiveGraph: ArchGraphV1;
  panels: StaticHtmlPanel[];
  scorecard: ReturnType<typeof computeDiffScorecard> | null;
}> {
  const svgTheme: SvgThemeName = opts.svgTheme ?? (opts.theme === 'light' ? 'light' : 'dark');
  const viewFilter = opts.view ?? 'all';
  const diff = opts.diff ?? null;
  const effectiveGraph = diff ? applyDiff(baseGraph, diff).graph : baseGraph;
  const scorecard = diff ? computeDiffScorecard(baseGraph, diff, effectiveGraph) : null;
  const idx = new GraphIndex(effectiveGraph);

  const panels: StaticHtmlPanel[] = [];
  const usedPanelIds = new Set<string>();
  const allocPanelId = (base: string): string => {
    let id = base;
    let n = 2;
    while (usedPanelIds.has(id)) id = `${base}-${n++}`;
    usedPanelIds.add(id);
    return id;
  };
  let svgSeq = 0;
  const nextPrefix = () => `s${svgSeq++}-`;

  if (viewFilter === 'all' || viewFilter === 'architecture') {
    const defaultView = effectiveGraph.meta?.defaultView ?? 'auto';
    const showFlatDefault = defaultView === 'flat' || (defaultView === 'auto' && effectiveGraph.nodes.length <= 30);

    // Distinct non-unassigned groups for Container drill-in tabs
    const groupNames = new Set<string>();
    for (const n of effectiveGraph.nodes) {
      const g = n.memberships?.domainCluster;
      if (g) groupNames.add(g);
    }
    const sortedGroups = [...groupNames].sort(compareCodePoints);
    const renderedContainerGroups = viewFilter === 'all' && sortedGroups.length >= 2 ? sortedGroups.slice(0, 14) : [];
    const containerIdByGroup = new Map<string, string>();
    for (const grpName of renderedContainerGroups) {
      containerIdByGroup.set(grpName, allocPanelId(`container-${slugPart(grpName)}`));
    }

    if (showFlatDefault) {
      const fullSlice = idx.sliceFull({ includeRemoved: true });
      const fullLayout = await layoutSliceInNode(fullSlice);
      const fullSvg = renderArchitectureSliceSvg(fullSlice, fullLayout, {
        presetId: effectiveGraph.preset,
        theme: svgTheme,
        idPrefix: nextPrefix()
      });
      const mmd = toMermaid(fullSlice);
      const nodeLbl = new Map(fullSlice.nodes.map((n) => [n.id, n.label]));
      panels.push({
        id: allocPanelId('overview'),
        navGroup: 'Architecture',
        label: 'Full Architecture',
        subtitle: `${fullSlice.nodes.length} units · ${fullSlice.edges.length} edges`,
        svg: fullSvg,
        edges: fullSlice.edges.map((e) => ({
          from: nodeLbl.get(e.source) ?? e.source,
          to: nodeLbl.get(e.target) ?? e.target,
          label: e.label ?? e.via ?? '',
          meta: [e.async ? 'async' : '', e.status && e.status !== 'existing' ? e.status : ''].filter(Boolean).join(' · ') || undefined
        })),
        mermaid: mmd.ok ? mmd.mermaid : undefined,
        isDefault: true
      });
    }

    // Grouped Overview (with clickable SVG drill-in links ONLY for rendered container panels!)
    if (!showFlatDefault || sortedGroups.length >= 2) {
      const ovSlice = idx.sliceOverview({ includeRemoved: true });
      const ovLayout = await layoutSliceInNode(ovSlice);
      const nodeHrefs: Record<string, string> = {};
      for (const sn of ovSlice.nodes) {
        if (sn.synthetic && sn.boundary?.cursor) {
          const cid = containerIdByGroup.get(sn.label);
          if (cid) nodeHrefs[sn.id] = `#${cid}`;
        }
      }
      const ovSvg = renderArchitectureSliceSvg(ovSlice, ovLayout, {
        presetId: effectiveGraph.preset,
        theme: svgTheme,
        idPrefix: nextPrefix(),
        nodeHrefs
      });
      const mmd = toMermaid(ovSlice);
      panels.push({
        id: allocPanelId(showFlatDefault ? 'grouped-overview' : 'overview'),
        navGroup: 'Architecture',
        label: 'Grouped Overview',
        subtitle: `${ovSlice.nodes.length} domains · click any domain card to drill in`,
        svg: ovSvg,
        mermaid: mmd.ok ? mmd.mermaid : undefined,
        isDefault: !showFlatDefault
      });
    }

    // Container drill-in views (cap at 14 containers to keep single-file HTML fast & compact)
    if (renderedContainerGroups.length > 0) {
      const showExt = effectiveGraph.nodes.length <= 30;
      for (const grpName of renderedContainerGroups) {
        const cSlice = idx.sliceContainer({
          containerName: grpName,
          groupingMode: 'domainCluster',
          includeRemoved: true,
          showExternals: showExt,
          plumbingFold: effectiveGraph.preset === 'rails-woods'
        });
        const cLayout = await layoutSliceInNode(cSlice);
        const cSvg = renderArchitectureSliceSvg(cSlice, cLayout, {
          presetId: effectiveGraph.preset,
          theme: svgTheme,
          idPrefix: nextPrefix()
        });
        const mmd = toMermaid(cSlice);
        panels.push({
          id: containerIdByGroup.get(grpName)!,
          navGroup: 'Containers',
          label: grpName,
          subtitle: `${cSlice.nodes.length} nodes · ${cSlice.edges.length} edges`,
          svg: cSvg,
          mermaid: mmd.ok ? mmd.mermaid : undefined
        });
      }
    }
  }

  // Flows (Branching Swimlanes + per-scenario tabs)
  if (viewFilter === 'all' || viewFilter === 'flow') {
    for (let fIdx = 0; fIdx < (effectiveGraph.flows?.length ?? 0); fIdx++) {
      const flow = effectiveGraph.flows![fIdx]!;
      const scenariosToRender: Array<{ id: string | null; suffix: string; labelSuffix: string }> = opts.scenarioId
        ? [{ id: opts.scenarioId, suffix: `-${slugPart(opts.scenarioId)}`, labelSuffix: ` (${opts.scenarioId})` }]
        : [
            { id: null, suffix: '', labelSuffix: '' },
            ...(flow.scenarios ?? []).map((sc) => ({
              id: sc.id,
              suffix: `-${slugPart(sc.id)}`,
              labelSuffix: ` · ${sc.label}`
            }))
          ];

      for (const sc of scenariosToRender) {
        const ev = evaluateFlow(flow, sc.id);
        const activeSpans = ev.waves.flatMap((w) => w.spans).filter((sp) => ev.isPossibleUnion || !ev.skippedSpanIds.has(sp.id));
        const svg = renderFlowLanesSvg(ev, effectiveGraph, {
          presetId: effectiveGraph.preset,
          theme: svgTheme,
          idPrefix: nextPrefix()
        });
        const mmd = toMermaidSequence(flow, effectiveGraph, undefined, sc.id);
        panels.push({
          id: allocPanelId(`flow-${slugPart(flow.id || String(fIdx + 1))}${sc.suffix}`),
          navGroup: 'Flows',
          label: `${flow.title}${sc.labelSuffix}`,
          subtitle: flow.trigger ? `Trigger: ${flow.trigger} · ${ev.scenarioLabel}` : ev.scenarioLabel,
          svg,
          mermaid: mmd.ok ? mmd.mermaid : undefined,
          steps: buildFlowStepRows(flow, effectiveGraph, activeSpans),
          isDefault: viewFilter === 'flow' && panels.length === 0
        });
      }
    }
  }

  // Sequence diagrams (with per-scenario actor filtering!)
  if (viewFilter === 'all' || viewFilter === 'sequence') {
    for (let fIdx = 0; fIdx < (effectiveGraph.flows?.length ?? 0); fIdx++) {
      const flow = effectiveGraph.flows![fIdx]!;
      const scenariosToRender: Array<{ id: string | null; suffix: string; labelSuffix: string }> = opts.scenarioId
        ? [{ id: opts.scenarioId, suffix: `-${slugPart(opts.scenarioId)}`, labelSuffix: ` (${opts.scenarioId})` }]
        : [
            { id: null, suffix: '', labelSuffix: '' },
            ...(flow.scenarios ?? []).map((sc) => ({
              id: sc.id,
              suffix: `-${slugPart(sc.id)}`,
              labelSuffix: ` · ${sc.label}`
            }))
          ];

      for (const sc of scenariosToRender) {
        const ev = evaluateFlow(flow, sc.id);
        const activeSpans = ev.waves.flatMap((w) => w.spans).filter((sp) => ev.isPossibleUnion || !ev.skippedSpanIds.has(sp.id));
        const svg = renderSequenceSvg(ev, effectiveGraph, {
          presetId: effectiveGraph.preset,
          theme: svgTheme,
          idPrefix: nextPrefix()
        });
        const mmd = toMermaidSequence(flow, effectiveGraph, undefined, sc.id);
        panels.push({
          id: allocPanelId(`seq-${slugPart(flow.id || String(fIdx + 1))}${sc.suffix}`),
          navGroup: 'Sequence',
          label: `${flow.title}${sc.labelSuffix}`,
          subtitle: `${activeSpans.length} spans · ${ev.scenarioLabel}`,
          svg,
          mermaid: mmd.ok ? mmd.mermaid : undefined,
          steps: buildFlowStepRows(flow, effectiveGraph, activeSpans),
          isDefault: viewFilter === 'sequence' && panels.length === 0
        });
      }
    }
  }

  // State machines
  if (viewFilter === 'all' || viewFilter === 'state') {
    for (let sIdx = 0; sIdx < (effectiveGraph.states?.length ?? 0); sIdx++) {
      const sm = effectiveGraph.states![sIdx]!;
      const svg = renderStateMachineSvg(sm, effectiveGraph, {
        presetId: effectiveGraph.preset,
        theme: svgTheme,
        idPrefix: nextPrefix()
      });
      const mmd = toMermaidState(sm);
      panels.push({
        id: allocPanelId(`state-${slugPart(sm.id || sm.field || String(sIdx + 1))}`),
        navGroup: 'States',
        label: sm.field,
        subtitle: `${sm.values.length} states · ${sm.transitions.length} transitions`,
        svg,
        edges: sm.transitions.map((tr) => ({
          from: typeof tr.from === 'string' ? tr.from : Array.isArray(tr.from) ? tr.from.join(', ') : '*',
          to: tr.to,
          label: tr.event,
          meta: [
            tr.guards?.length ? `[${tr.guards.join(', ')}]` : '',
            tr.sideEffects?.length ? `→ ${tr.sideEffects.join(', ')}` : ''
          ].filter(Boolean).join(' ') || undefined
        })),
        mermaid: mmd.ok ? mmd.mermaid : undefined,
        isDefault: viewFilter === 'state' && panels.length === 0
      });
    }
  }

  return { effectiveGraph, panels, scorecard };
}

export async function exportGraphToHtmlString(
  graph: ArchGraphV1,
  opts: HeadlessExportOptions & { slug?: string; stylesheetHref?: string } = {}
): Promise<string> {
  const { effectiveGraph, panels, scorecard } = await buildStaticPanelsForGraph(graph, opts);
  const nodeLabels: Record<string, string> = {};
  for (const n of effectiveGraph.nodes) nodeLabels[n.id] = n.label ?? n.identifier;
  return renderSingleMapHtml(
    {
      slug: opts.slug ?? slugPart(graph.meta?.title ?? 'diagram'),
      title: graph.meta?.title ?? 'Architecture Map',
      description: graph.meta?.description,
      tags: graph.meta?.tags,
      preset: effectiveGraph.preset,
      generation: effectiveGraph.generation,
      unitCount: effectiveGraph.nodes.length,
      edgeCount: effectiveGraph.edges.length,
      annotations: effectiveGraph.annotations,
      nodeLabels,
      diff: opts.diff ?? null,
      scorecard,
      panels,
      backToIndexHref: opts.backToIndexHref
    },
    { theme: opts.theme ?? 'dark', stylesheetHref: opts.stylesheetHref }
  );
}

/**
 * Exports an entire Canopy workspace directory into a zero-JS, `file://`-safe AND strict-CSP
 * static HTML folder (`index.html`, `maps/<slug>.html`, `assets/doc.css`).
 */
export async function exportWorkspaceToHtmlDir(
  workspaceDir: string,
  outDir: string,
  opts: { theme?: 'dark' | 'light' | 'auto'; svgTheme?: SvgThemeName } = {}
): Promise<{ outDir: string; mapCount: number; files: string[] }> {
  const scan = scanWorkspace(workspaceDir);
  if (scan.errors.length > 0) {
    const first = scan.errors[0]!;
    throw new Error(`Workspace validation failed at ${first.relPath}: ${first.issues[0]?.message ?? 'error'}`);
  }

  const absOut = resolve(outDir);
  const mapsOut = join(absOut, 'maps');
  const assetsOut = join(absOut, 'assets');
  mkdirSync(mapsOut, { recursive: true });
  mkdirSync(assetsOut, { recursive: true });

  const cssPath = join(assetsOut, 'doc.css');
  writeFileSync(cssPath, STATIC_DOC_CSS, 'utf8');
  const writtenFiles: string[] = [cssPath];
  const indexEntries: StaticWorkspaceIndexEntry[] = [];

  const resolvedTheme = opts.theme ?? scan.defaultTheme;
  const resolvedSvgTheme: SvgThemeName = opts.svgTheme ?? (resolvedTheme === 'light' ? 'light' : 'dark');
  for (const m of scan.maps) {
    const primaryDiffSlug = m.pairedDiffSlugs[0] ?? null;
    const primaryDiff = primaryDiffSlug ? scan.diffs.find((d) => d.slug === primaryDiffSlug)?.diff ?? null : null;
    const html = await exportGraphToHtmlString(m.graph, {
      slug: m.slug,
      theme: resolvedTheme,
      svgTheme: resolvedSvgTheme,
      diff: primaryDiff,
      stylesheetHref: '../assets/doc.css',
      backToIndexHref: '../index.html'
    });
    const mapFile = join(mapsOut, `${m.slug}.html`);
    writeFileSync(mapFile, html, 'utf8');
    writtenFiles.push(mapFile);
    indexEntries.push({
      slug: m.slug,
      href: `./maps/${m.slug}.html`,
      title: m.title,
      description: m.description,
      section: m.section,
      tags: m.tags,
      unitCount: m.unitCount,
      edgeCount: m.edgeCount,
      flowCount: m.flowCount,
      stateCount: m.stateCount,
      pairedDiffCount: m.pairedDiffSlugs.length
    });
  }

  const indexHtml = renderWorkspaceIndexHtml({
    title: scan.title,
    description: scan.description,
    entries: indexEntries,
    theme: opts.theme ?? scan.defaultTheme,
    stylesheetHref: './assets/doc.css'
  });
  const indexPath = join(absOut, 'index.html');
  writeFileSync(indexPath, indexHtml, 'utf8');
  writtenFiles.push(indexPath);

  return { outDir: absOut, mapCount: scan.maps.length, files: writtenFiles };
}

/**
 * Optional `--browser` Playwright PNG rasterizer for standalone SVG strings.
 */
export async function rasterizeSvgToPngFile(svgMarkup: string, outPngPath: string): Promise<{ bytes: number; outPath: string }> {
  const pw = await import('playwright-core');
  const widthMatch = /\bwidth="([\d.]+)"/.exec(svgMarkup);
  const heightMatch = /\bheight="([\d.]+)"/.exec(svgMarkup);
  const width = Math.min(4096, Math.max(320, Math.ceil(Number(widthMatch?.[1] ?? '1200'))));
  const height = Math.min(4096, Math.max(240, Math.ceil(Number(heightMatch?.[1] ?? '800'))));

  const chromiumCandidates = [
    process.env.CHROMIUM_PATH,
    '/usr/bin/chromium',
    '/usr/bin/chromium-browser',
    '/usr/bin/google-chrome',
    '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome'
  ].filter((p): p is string => Boolean(p));
  const executablePath = chromiumCandidates.find((p) => existsSync(p));

  const safeTmp = (process.env.TMPDIR?.length ?? 0) > 40 && existsSync('/tmp') ? '/tmp' : process.env.TMPDIR;
  const browser = await pw.chromium.launch({
    ...(executablePath ? { executablePath } : {}),
    ...(safeTmp ? { env: { ...process.env, TMPDIR: safeTmp } } : {}),
    headless: true,
    args: ['--no-sandbox', '--disable-gpu']
  });
  try {
    const page = await browser.newPage({ viewport: { width, height }, deviceScaleFactor: 2 });
    await page.setContent(
      `<!doctype html><html><head><style>html,body{margin:0;padding:0;background:transparent;}svg{display:block;}</style></head><body>${svgMarkup}</body></html>`,
      { waitUntil: 'load' }
    );
    const absOut = resolve(outPngPath);
    mkdirSync(dirname(absOut), { recursive: true });
    const buf = await page.locator('svg').first().screenshot({ path: absOut, type: 'png' });
    return { bytes: buf.length, outPath: absOut };
  } finally {
    await browser.close();
  }
}

export { slugifyPath };
