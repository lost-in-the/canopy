import {
  type ArchGraphV1,
  type ArchStateMachine,
  type EvaluatedFlow,
  layoutFlowLanes,
  layoutFlowSequence,
  layoutStateMachine,
  resolveKindStyle
} from '../core/index.ts';
import { drawCardSvg, h, roundedOrthoPath, svgEl, truncateText } from './dom.ts';

/**
 * Constant-cruise easing for flow wave pulse playback:
 * smooth 15% ramp-in, steady middle speed (no 2x midpoint spike), smooth 15% ramp-out.
 */
export function smoothCruise(t: number): number {
  const clamped = Math.max(0, Math.min(1, t));
  const ramp = 0.15;
  const denom = 1 - ramp;
  if (clamped < ramp) return (0.5 * clamped * clamped) / (ramp * denom);
  if (clamped > 1 - ramp) {
    const u = 1 - clamped;
    return 1 - (0.5 * u * u) / (ramp * denom);
  }
  return (clamped - ramp * 0.5) / denom;
}

export interface FlowViewTargets {
  lanesG: SVGGElement;
  edgesG: SVGGElement;
  edgeLabelsG: SVGGElement;
  nodesG: SVGGElement;
  notesG: SVGGElement;
  crumbEl: HTMLElement;
  statsEl: HTMLElement;
  stepDotsEl: HTMLElement;
  scenarioWrapEl: HTMLElement;
}

export interface BranchingFlowContext {
  graph: ArchGraphV1;
  evaluated: EvaluatedFlow;
  presetId: string;
  activeWaveIndex: number;
  activeScenarioId: string | null;
  targets: FlowViewTargets;
  wasDragged: () => boolean;
  onInspectUnit: (nodeId: string) => void;
  onSelectWave: (waveIndex: number, label: string, totalWaves: number) => void;
  onSelectScenario: (scenarioId: string | null) => void;
}

export function renderBranchingFlowView(ctx: BranchingFlowContext): {
  width: number;
  height: number;
  clampedWaveIndex: number;
} {
  const { graph, evaluated, presetId, targets } = ctx;
  const layout = layoutFlowLanes(evaluated, graph);
  const clampedWaveIndex =
    ctx.activeWaveIndex >= evaluated.waves.length
      ? Math.max(0, evaluated.waves.length - 1)
      : ctx.activeWaveIndex;

  // Draw vertical layer swimlanes (explicitly label async lanes as detached / unordered)
  for (const lane of layout.lanes) {
    targets.lanesG.appendChild(
      svgEl('rect', {
        x: lane.x,
        y: lane.y,
        width: lane.width,
        height: lane.height,
        rx: 6,
        class: 'lane-bg'
      })
    );
    targets.lanesG.appendChild(
      svgEl(
        'text',
        { x: lane.x + lane.width / 2, y: lane.y + 18, 'text-anchor': 'middle', class: 't-eyebrow' },
        lane.title
      )
    );
    if (lane.title === 'ASYNC JOBS') {
      targets.lanesG.appendChild(
        svgEl(
          'text',
          { x: lane.x + lane.width / 2, y: lane.y + 31, 'text-anchor': 'middle', class: 't-lane-sub' },
          'DETACHED · ANY ORDER'
        )
      );
    }
  }

  // Compute per-node & per-edge wave status (100% readable while paused)
  const activeNodes = new Set<string>();
  const visitedNodes = new Set<string>();
  const skippedNodes = new Set<string>();

  for (const e of layout.edges) {
    const isSkipped = evaluated.skippedSpanIds.has(e.spanId);
    const isActive = !isSkipped && e.waveIndex === clampedWaveIndex;
    const isVisited = !isSkipped && e.waveIndex < clampedWaveIndex;

    if (isSkipped) {
      skippedNodes.add(e.to);
    } else if (isActive) {
      activeNodes.add(e.from);
      activeNodes.add(e.to);
      visitedNodes.add(e.from);
    } else if (isVisited) {
      visitedNodes.add(e.from);
      visitedNodes.add(e.to);
    }

    const g = svgEl('g', {
      class: `edge-g${isSkipped ? ' flow-skipped' : !isActive && !isVisited ? ' dimmed' : ''}`
    });
    const d = roundedOrthoPath(e.points, 8);
    const stateCls = isActive ? ' flow-active' : isVisited ? ' flow-visited' : '';
    const marker = isActive || isVisited ? 'url(#canopy-arrow-info)' : 'url(#canopy-arrow)';

    g.appendChild(
      svgEl('path', {
        id: `flow-path-${e.spanId}`,
        d,
        class: `edge-path${e.async ? ' async' : ''}${stateCls}`,
        'marker-end': marker
      })
    );

    if (e.label) {
      const lbl = truncateText(e.condition ? `${e.label} [${e.condition}]` : e.label, 24);
      const lw = Math.min(136, lbl.length * 5.4 + 12);
      const lg = svgEl('g', {
        class: `edge-lbl-g${isSkipped ? ' flow-skipped' : !isActive && !isVisited ? ' dimmed' : ''}`
      });
      lg.appendChild(
        svgEl('rect', {
          x: e.labelPos.x - lw / 2,
          y: e.labelPos.y - 8,
          width: lw,
          height: 15,
          rx: 4,
          class: 'edge-lbl-bg'
        })
      );
      lg.appendChild(
        svgEl(
          'text',
          { x: e.labelPos.x, y: e.labelPos.y + 3, 'text-anchor': 'middle', class: 'edge-lbl-txt' },
          lbl
        )
      );
      targets.edgeLabelsG.appendChild(lg);
    }
    targets.edgesG.appendChild(g);
  }

  for (const n of layout.nodes) {
    const isActive = activeNodes.has(n.id);
    const isVisited = visitedNodes.has(n.id) && !isActive;
    const isSkipped = skippedNodes.has(n.id) && !isActive && !isVisited;
    const extraClass = isActive ? 'flow-active' : isVisited ? 'flow-visited' : isSkipped ? 'flow-skipped' : 'dimmed';
    const statusBadge = isSkipped ? 'skipped' : isActive ? 'active' : isVisited ? '✓ reached' : 'pending';
    const style = resolveKindStyle(presetId, n.kind);
    const g = drawCardSvg({
      presetId,
      id: n.id,
      x: n.x,
      y: n.y,
      width: n.width,
      height: n.height,
      kind: n.kind,
      eyebrow: style.label,
      title: n.label,
      sub: n.sub,
      badge: statusBadge,
      extraClass
    });
    g.appendChild(svgEl('title', {}, `Click to inspect ${n.label}`));
    g.addEventListener('click', () => {
      if (ctx.wasDragged()) return;
      ctx.onInspectUnit(n.id);
    });
    targets.nodesG.appendChild(g);
  }

  // Explicit FORK badges so splits are unmistakable even while paused
  for (const fk of layout.forks) {
    if (fk.waveIndex > clampedWaveIndex) continue;
    const fg = svgEl('g', { transform: `translate(${fk.x - 28}, ${fk.y - 9})` });
    fg.appendChild(svgEl('rect', { x: 0, y: 0, width: 56, height: 17, rx: 4, class: 'fork-badge' }));
    fg.appendChild(
      svgEl(
        'text',
        { x: 28, y: 11.5, 'text-anchor': 'middle', class: 'fork-text' },
        fk.branchCount > 1 ? `FORK ×${fk.branchCount}` : '1 PATH'
      )
    );
    targets.notesG.appendChild(fg);
  }

  // Compact HUD provenance
  const kindLabel = evaluated.flow.kind === 'trace' ? 'Trace' : 'Scenario';
  const evKinds = [...new Set(evaluated.flow.spans.map((s) => s.evidence))].join(' · ');
  targets.crumbEl.replaceChildren(
    h('strong', {}, `${kindLabel}: ${evaluated.flow.title}`),
    h('span', { class: 'hud-sep' }, '·'),
    h('span', { class: 'hud-chunk' }, `${evaluated.scenarioLabel} (${evKinds})`)
  );
  const curWave = evaluated.waves[clampedWaveIndex];
  const hasAsyncWave = Boolean(
    curWave?.spans.some((s) => s.kind === 'enqueue' || s.kind === 'consume' || (s.links && s.links.length > 0))
  );
  const waveChunk = h('span', { class: 'hud-chunk' });
  waveChunk.append(h('span', {}, 'Wave'), h('strong', {}, `${clampedWaveIndex + 1}/${evaluated.waves.length}`));
  targets.statsEl.replaceChildren(
    waveChunk,
    ...(curWave
      ? [
          h('span', { class: 'hud-sep' }, '·'),
          h('span', { class: 'hud-chunk' }, `${curWave.label}${hasAsyncWave ? ' (async)' : ''}`)
        ]
      : [])
  );

  // Step wave buttons
  targets.stepDotsEl.replaceChildren();
  evaluated.waves.forEach((w, idx) => {
    const b = h(
      'button',
      {
        type: 'button',
        class: `step-dot${idx < clampedWaveIndex ? ' done' : ''}`,
        title: w.label
      },
      String(idx + 1)
    );
    if (idx === clampedWaveIndex) b.setAttribute('aria-current', 'step');
    b.addEventListener('click', () => ctx.onSelectWave(idx, w.label, evaluated.waves.length));
    targets.stepDotsEl.appendChild(b);
  });

  // Scenario selector chips
  targets.scenarioWrapEl.replaceChildren(h('span', { class: 'search-type' }, 'Scenario:'));
  const allChip = h(
    'button',
    { type: 'button', class: 'btn', 'aria-pressed': String(ctx.activeScenarioId === null) },
    'All possible'
  );
  allChip.addEventListener('click', () => ctx.onSelectScenario(null));
  targets.scenarioWrapEl.appendChild(allChip);
  for (const sc of evaluated.flow.scenarios ?? []) {
    const chip = h(
      'button',
      { type: 'button', class: 'btn', 'aria-pressed': String(ctx.activeScenarioId === sc.id) },
      sc.label
    );
    chip.addEventListener('click', () => ctx.onSelectScenario(sc.id));
    targets.scenarioWrapEl.appendChild(chip);
  }

  return { width: layout.width, height: layout.height, clampedWaveIndex };
}

export interface SequenceViewContext {
  graph: ArchGraphV1;
  evaluated: EvaluatedFlow;
  presetId: string;
  lanesG: SVGGElement;
  edgesG: SVGGElement;
  nodesG: SVGGElement;
  crumbEl: HTMLElement;
  statsEl: HTMLElement;
  wasDragged: () => boolean;
  onInspectUnit: (nodeId: string) => void;
}

export function renderSequenceViewLayer(ctx: SequenceViewContext): { width: number; height: number } {
  const { graph, evaluated, presetId } = ctx;
  const seq = layoutFlowSequence(evaluated, graph);

  for (const a of seq.actors) {
    ctx.lanesG.appendChild(
      svgEl('line', { x1: a.x, y1: a.topY + 54, x2: a.x, y2: a.bottomY, class: 'lifeline' })
    );
    const card = drawCardSvg({
      presetId,
      id: a.id,
      x: a.x - a.width / 2,
      y: a.topY,
      width: a.width,
      height: 54,
      kind: a.kind,
      eyebrow: a.kind,
      title: a.label
    });
    card.appendChild(svgEl('title', {}, `Click to inspect ${a.label}`));
    card.addEventListener('click', () => {
      if (ctx.wasDragged()) return;
      ctx.onInspectUnit(a.id);
    });
    ctx.nodesG.appendChild(card);
  }

  for (const m of seq.messages) {
    const g = svgEl('g', { class: `edge-g${m.skipped ? ' flow-skipped' : ''}` });
    const d =
      m.fromX === m.toX
        ? `M ${m.fromX} ${m.y - 8} L ${m.fromX + 34} ${m.y - 8} L ${m.fromX + 34} ${m.y + 10} L ${m.fromX + 2} ${m.y + 10}`
        : `M ${m.fromX} ${m.y} L ${m.toX} ${m.y}`;
    g.appendChild(
      svgEl('path', {
        d,
        class: `edge-path${m.async ? ' async' : ''}${m.skipped ? '' : ' flow-visited'}`,
        'marker-end': m.skipped ? 'url(#canopy-arrow)' : 'url(#canopy-arrow-info)'
      })
    );

    const tags = [m.condition ? `[${m.condition}]` : '', m.repeat ?? ''].filter(Boolean).join(' ');
    const text = `${m.seq}. ${m.label}${tags ? ` ${tags}` : ''}`;
    const lx = m.fromX === m.toX ? m.fromX + 95 : Math.round((m.fromX + m.toX) / 2);
    const lw = Math.min(200, text.length * 5.7 + 14);
    const lg = svgEl('g', { class: 'edge-lbl-g' });
    lg.appendChild(
      svgEl('rect', { x: lx - lw / 2, y: m.y - 20, width: lw, height: 15, rx: 4, class: 'edge-lbl-bg' })
    );
    lg.appendChild(
      svgEl('text', { x: lx, y: m.y - 9, 'text-anchor': 'middle', class: 'edge-lbl-txt' }, truncateText(text, 34))
    );
    g.appendChild(lg);
    ctx.edgesG.appendChild(g);
  }

  ctx.crumbEl.replaceChildren(h('strong', {}, `Sequence: ${evaluated.flow.title}`));
  const cAct = h('span', { class: 'hud-chunk' });
  cAct.append(h('strong', {}, String(seq.actors.length)), h('span', {}, 'actors'));
  const cSpans = h('span', { class: 'hud-chunk' });
  cSpans.append(h('strong', {}, String(seq.messages.length)), h('span', {}, 'spans'));
  ctx.statsEl.replaceChildren(cAct, h('span', { class: 'hud-sep' }, '·'), cSpans);

  return { width: seq.width, height: seq.height };
}

export interface StateViewContext {
  graph: ArchGraphV1;
  stateMachine: ArchStateMachine;
  presetId: string;
  edgesG: SVGGElement;
  edgeLabelsG: SVGGElement;
  nodesG: SVGGElement;
  crumbEl: HTMLElement;
  statsEl: HTMLElement;
}

export function renderStateViewLayer(ctx: StateViewContext): {
  width: number;
  height: number;
  transitionsKnown: boolean;
} {
  const st = layoutStateMachine(ctx.stateMachine, ctx.graph);

  for (const tr of st.transitions) {
    const g = svgEl('g', { class: 'edge-g' });
    const d = tr.points.map((pt, i) => `${i === 0 ? 'M' : 'L'} ${pt.x} ${pt.y}`).join(' ');
    g.appendChild(
      svgEl('path', { d, class: 'edge-path flow-visited', 'marker-end': 'url(#canopy-arrow-info)' })
    );
    const lbl = truncateText(`${tr.event} ${tr.guardText} ${tr.sideEffectText}`.trim(), 28);
    const lw = Math.min(165, lbl.length * 5.7 + 12);
    const lg = svgEl('g', { class: 'edge-lbl-g' });
    lg.appendChild(
      svgEl('rect', {
        x: tr.labelPos.x - lw / 2,
        y: tr.labelPos.y - 8,
        width: lw,
        height: 15,
        rx: 4,
        class: 'edge-lbl-bg'
      })
    );
    lg.appendChild(
      svgEl(
        'text',
        { x: tr.labelPos.x, y: tr.labelPos.y + 3, 'text-anchor': 'middle', class: 'edge-lbl-txt' },
        lbl
      )
    );
    ctx.edgeLabelsG.appendChild(lg);
    ctx.edgesG.appendChild(g);
  }

  for (const s of st.states) {
    ctx.nodesG.appendChild(
      drawCardSvg({
        presetId: ctx.presetId,
        id: s.id,
        x: s.x,
        y: s.y,
        width: s.width,
        height: s.height,
        kind: s.isInitial ? 'controller' : 'model',
        eyebrow: s.isInitial ? 'INITIAL STATE' : 'STATE',
        title: s.label,
        sub: `${st.ownerLabel}.${st.field}`
      })
    );
  }

  ctx.crumbEl.replaceChildren(h('strong', {}, `State: ${st.ownerLabel}.${st.field}`));
  ctx.statsEl.replaceChildren(
    h('strong', {}, String(st.states.length)),
    h('span', {}, ' states · '),
    h('strong', {}, String(st.transitions.length)),
    h('span', {}, ' transitions')
  );

  return { width: st.width, height: st.height, transitionsKnown: st.transitionsKnown };
}
