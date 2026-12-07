import {
  type ArchBlastOverlay,
  type ArchDiffV1,
  type ArchFlowOverlay,
  type ArchGraphV1,
  type ArchSliceV1,
  type ArchTimelineCommit,
  computeDiffScorecard,
  type DiffScorecard,
  type ResolvedFlowOverlay,
  resolveBlastOverlay,
  resolveFlowOverlay,
  resolveTimelineWindow
} from '../core/index.ts';
import { h } from './dom.ts';

export interface OverlayBarContext {
  overlayBarEl: HTMLElement;
  viewMode: 'architecture' | 'flow' | 'sequence' | 'state';
  diffMode: 'as-is' | 'diff' | 'to-be';
  currentSlice: ArchSliceV1 | null;
  showingNonGraphLayer: boolean;
  baseGraph: ArchGraphV1 | null;
  activeDiff: ArchDiffV1 | null;
  appliedGraph: ArchGraphV1 | null;
  blastOverlay: ArchBlastOverlay | null;
  flowOverlay: ArchFlowOverlay | null;
  flowOverlayPlaying: boolean;
  flowOverlayStepIdx: number;
  timelineCommits: ArchTimelineCommit[] | null;
  timelineFrom: number;
  timelineTo: number;
  blinkAsIs: boolean;
  primaryDiffContainer: string | null;
  onToggleFlowPlay: (resolved: ResolvedFlowOverlay) => void;
  onStepFlow: (nextStepIdx: number) => void;
  onScrubTimeline: (from: number, to: number) => void;
  onDrillContainer: (containerName: string) => void;
  onToggleBlinkAsIs: () => void;
  onClearOverlays: () => void;
}

export function renderOverlayBarView(ctx: OverlayBarContext): void {
  const hasExplicitOverlay = Boolean(ctx.blastOverlay || ctx.flowOverlay || ctx.timelineCommits);
  const hasDiffSlice =
    !hasExplicitOverlay &&
    !ctx.showingNonGraphLayer &&
    ctx.viewMode === 'architecture' &&
    ctx.diffMode === 'diff' &&
    Boolean(ctx.baseGraph && ctx.activeDiff && ctx.appliedGraph && ctx.activeDiff.operations.length > 0) &&
    Boolean(
      ctx.currentSlice &&
        (ctx.currentSlice.nodes.some((n) => n.status && n.status !== 'existing') ||
          ctx.currentSlice.edges.some((e) => e.status && e.status !== 'existing'))
    );

  const show = ctx.viewMode === 'architecture' && Boolean(ctx.currentSlice) && (hasExplicitOverlay || hasDiffSlice);
  ctx.overlayBarEl.classList.toggle('hidden', !show);
  if (!show || !ctx.currentSlice) {
    ctx.overlayBarEl.replaceChildren();
    return;
  }

  const slice = ctx.currentSlice;
  const left = h('div', { class: 'ov-group' });
  const right = h('div', { class: 'ov-group' });

  if (ctx.blastOverlay) {
    const r = resolveBlastOverlay(slice, ctx.blastOverlay);
    left.append(
      h('span', { class: 'ov-pill kind-blast' }, r.label),
      h(
        'span',
        { class: 'ov-text' },
        `${r.directCount} direct · ${r.transitiveCount} transitive${r.riskIds.size > 0 ? ` · ${r.riskIds.size} risk` : ''}`
      ),
      h('span', { class: 'ov-swatch sw-focus' }, 'Focus'),
      h('span', { class: 'ov-swatch sw-d1' }, '1 hop'),
      h('span', { class: 'ov-swatch sw-d2' }, '2 hops'),
      h('span', { class: 'ov-swatch sw-d3' }, '3 hops')
    );
  } else if (ctx.flowOverlay) {
    const r = resolveFlowOverlay(slice, ctx.flowOverlay);
    const playBtn = h(
      'button',
      { type: 'button', class: 'ov-btn', 'data-ov-action': 'flow-play' },
      ctx.flowOverlayPlaying ? 'Stop' : 'Play'
    );
    playBtn.addEventListener('click', () => ctx.onToggleFlowPlay(r));
    const prevBtn = h(
      'button',
      { type: 'button', class: 'ov-btn', 'data-ov-action': 'flow-prev', 'aria-label': 'Previous flow step' },
      '‹'
    );
    const nextBtn = h(
      'button',
      { type: 'button', class: 'ov-btn', 'data-ov-action': 'flow-next', 'aria-label': 'Next flow step' },
      '›'
    );
    prevBtn.addEventListener('click', () => {
      if (r.drawnSteps.length === 0) return;
      ctx.onStepFlow(ctx.flowOverlayStepIdx <= 0 ? r.drawnSteps.length - 1 : ctx.flowOverlayStepIdx - 1);
    });
    nextBtn.addEventListener('click', () => {
      if (r.drawnSteps.length === 0) return;
      ctx.onStepFlow(ctx.flowOverlayStepIdx >= r.drawnSteps.length - 1 ? 0 : ctx.flowOverlayStepIdx + 1);
    });
    const activeStep = ctx.flowOverlayStepIdx >= 0 ? r.drawnSteps[ctx.flowOverlayStepIdx] : null;
    const statusTxt = activeStep
      ? `Step ${activeStep.position}/${r.total}: ${activeStep.identifier}`
      : `${r.drawnSteps.length}/${r.total} steps drawn${r.unmatchedSteps.length > 0 ? ` (${r.unmatchedSteps.length} outside slice)` : ''}`;
    left.append(
      h('span', { class: 'ov-pill kind-flow' }, `Flow: ${r.route ?? r.entryPoint}`),
      playBtn,
      prevBtn,
      nextBtn,
      h('span', { class: 'ov-text', 'data-ov-status': 'flow' }, statusTxt)
    );
  } else if (ctx.timelineCommits) {
    const commits = ctx.timelineCommits;
    const maxIdx = Math.max(0, commits.length - 1);
    const r = resolveTimelineWindow(slice, commits, ctx.timelineFrom, ctx.timelineTo);

    const fromInput = h('input', {
      type: 'range',
      class: 'ov-range',
      min: '0',
      max: String(maxIdx),
      value: String(r.fromIndex),
      'aria-label': 'Timeline window start commit',
      'data-ov-input': 'timeline-from'
    });
    const toInput = h('input', {
      type: 'range',
      class: 'ov-range',
      min: '0',
      max: String(maxIdx),
      value: String(r.toIndex),
      'aria-label': 'Timeline window end commit',
      'data-ov-input': 'timeline-to'
    });
    const statusSpan = h(
      'span',
      { class: 'ov-text', 'data-ov-status': 'timeline' },
      `${r.spanLabel} · ${r.drawnCount} ${r.drawnCount === 1 ? 'unit' : 'units'} drawn`
    );

    const onScrub = () => {
      const a = Number(fromInput.value);
      const b = Number(toInput.value);
      const nextFrom = Math.min(a, b);
      const nextTo = Math.max(a, b);
      const updated = resolveTimelineWindow(slice, commits, nextFrom, nextTo);
      statusSpan.textContent = `${updated.spanLabel} · ${updated.drawnCount} ${updated.drawnCount === 1 ? 'unit' : 'units'} drawn`;
      ctx.onScrubTimeline(nextFrom, nextTo);
    };
    fromInput.addEventListener('input', onScrub);
    toInput.addEventListener('input', onScrub);

    left.append(h('span', { class: 'ov-pill kind-timeline' }, 'Timeline'), fromInput, toInput, statusSpan);
  } else if (hasDiffSlice && ctx.baseGraph && ctx.activeDiff && ctx.appliedGraph) {
    const sc: DiffScorecard = computeDiffScorecard(ctx.baseGraph, ctx.activeDiff, ctx.appliedGraph);
    const fmtDelta = (n: number) => (n > 0 ? `+${n}` : String(n));
    left.append(
      h('span', { class: 'ov-pill kind-diff', title: ctx.activeDiff.title || 'Active architecture proposal' }, 'Diff impact'),
      h(
        'span',
        {
          class: `ov-metric ${sc.syncDelta < 0 ? 'm-good' : sc.syncDelta > 0 ? 'm-warn' : ''}`,
          title: 'Net change in synchronous edges across the architecture graph'
        },
        `Sync ${fmtDelta(sc.syncDelta)}`
      ),
      h(
        'span',
        {
          class: `ov-metric ${sc.asyncDelta > 0 ? 'm-good' : ''}`,
          title: 'Net change in asynchronous queue/job edges across the architecture graph'
        },
        `Async ${fmtDelta(sc.asyncDelta)}`
      )
    );
    if (sc.crossBoundaryDelta !== 0) {
      left.append(
        h(
          'span',
          {
            class: `ov-metric ${sc.crossBoundaryDelta < 0 ? 'm-good' : 'm-warn'}`,
            title: 'Net change in edges crossing container boundaries'
          },
          `Cross-domain ${fmtDelta(sc.crossBoundaryDelta)}`
        )
      );
    }
    if (sc.focusLabel && sc.reverseBlastBefore !== sc.reverseBlastAfter) {
      const improved = sc.reverseBlastAfter < sc.reverseBlastBefore;
      left.append(
        h(
          'span',
          {
            class: `ov-metric ${improved ? 'm-good' : 'm-warn'}`,
            title: `Behavioral units within 2 synchronous incoming hops of ${sc.focusLabel}: ${sc.reverseBlastBefore} before → ${sc.reverseBlastAfter} after`
          },
          `2-hop sync blast ${sc.reverseBlastBefore}→${sc.reverseBlastAfter}`
        )
      );
    }

    if (slice.viewKind === 'overview') {
      if (ctx.primaryDiffContainer) {
        const target = ctx.primaryDiffContainer;
        const jumpBtn = h(
          'button',
          {
            type: 'button',
            class: 'ov-btn ov-jump-btn',
            'data-action': 'jump-diff',
            title: `Drill into ${target} to inspect proposed and removed edges`
          },
          `Inspect diff: ${target} →`
        );
        jumpBtn.addEventListener('click', () => ctx.onDrillContainer(target));
        right.appendChild(jumpBtn);
      }
    } else {
      const blinkBtn = h(
        'button',
        {
          type: 'button',
          class: `ov-btn blink-btn${ctx.blinkAsIs ? ' active' : ''}`,
          'data-action': 'blink-asis',
          'aria-pressed': String(ctx.blinkAsIs),
          title: 'Toggle in-place As-Is preview with zero layout shift'
        },
        ctx.blinkAsIs ? 'Viewing: As-Is' : 'Blink As-Is'
      );
      blinkBtn.addEventListener('click', ctx.onToggleBlinkAsIs);
      right.appendChild(blinkBtn);
    }
    ctx.overlayBarEl.replaceChildren(left, right);
    return;
  }

  const clearBtn = h('button', { type: 'button', class: 'ov-btn', 'data-ov-action': 'clear' }, 'Clear');
  clearBtn.addEventListener('click', ctx.onClearOverlays);
  right.appendChild(clearBtn);

  ctx.overlayBarEl.replaceChildren(left, right);
}
