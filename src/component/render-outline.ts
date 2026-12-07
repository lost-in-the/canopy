import {
  type ArchDiffV1,
  type ArchGraphV1,
  type ArchSliceV1,
  type EvaluatedFlow,
  type SliceNode,
  toMarkdown,
  toMermaid,
  toMermaidSequence,
  toMermaidState,
  type VerifyDiffResult
} from '../core/index.ts';
import { h } from './dom.ts';

export type ViewMode = 'architecture' | 'flow' | 'sequence' | 'state';
export type ExportFormat = 'markdown' | 'mermaid' | 'diff';

export interface OutlineRenderContext {
  root: ShadowRoot;
  viewMode: ViewMode;
  showOutline: boolean;
  graph: ArchGraphV1 | null;
  evaluatedFlow: EvaluatedFlow | null;
  activeWaveIndex: number;
  activeStateIndex: number;
  currentSlice: ArchSliceV1 | null;
  selectedNodeId: string | null;
  outlineHeadingEl: HTMLElement;
  relHeadingEl: HTMLElement;
  treeListEl: HTMLElement;
  relListEl: HTMLElement;
  onSelectWave: (waveIndex: number, label: string) => void;
  onActivateNode: (node: SliceNode) => void;
  onHoverEdge: (edgeId: string | null) => void;
  onJumpToPeer: (peerId: string, peerLabel: string) => void;
}

export function renderOutlinePanel(ctx: OutlineRenderContext): void {
  const prevFocusId = (ctx.root.activeElement as HTMLElement | null)?.dataset?.treeId ?? null;
  ctx.treeListEl.replaceChildren();
  ctx.relListEl.replaceChildren();

  // Synced Outline for Flow / Sequence views
  if (ctx.viewMode === 'flow' || ctx.viewMode === 'sequence') {
    const evaluated = ctx.evaluatedFlow;
    const graph = ctx.graph;
    if (!evaluated || !graph) return;

    ctx.outlineHeadingEl.textContent = 'Flow Waves (Arrow keys)';
    ctx.relHeadingEl.textContent = 'Spans in Selected Wave';

    const nodeLabel = new Map(graph.nodes.map((n) => [n.id, n.label ?? n.identifier]));
    evaluated.waves.forEach((w, idx) => {
      const id = `wave:${idx}`;
      const li = h('li', { role: 'none' });
      const btn = h('button', {
        type: 'button',
        class: 'tree-item',
        role: 'treeitem',
        'aria-selected': String(idx === ctx.activeWaveIndex),
        'data-tree-id': id
      });
      btn.tabIndex = idx === ctx.activeWaveIndex ? 0 : -1;
      btn.append(h('span', {}, `${idx + 1}. ${w.label}`), h('span', {}, w.isFork ? `×${w.spans.length}` : '1'));
      btn.addEventListener('click', () => ctx.onSelectWave(idx, w.label));
      li.appendChild(btn);
      ctx.treeListEl.appendChild(li);
    });

    const cur = evaluated.waves[ctx.activeWaveIndex];
    if (cur) {
      for (const sp of cur.spans) {
        const skipped = evaluated.skippedSpanIds.has(sp.id);
        const row = h('div', { class: 'rel-btn' });
        row.append(
          h('span', {}, `${nodeLabel.get(sp.from) ?? sp.from} → ${nodeLabel.get(sp.to) ?? sp.to}`),
          h('span', {}, skipped ? 'skipped' : sp.evidence)
        );
        ctx.relListEl.appendChild(row);
      }
    }
    return;
  }

  // Synced Outline for State view
  if (ctx.viewMode === 'state') {
    const sm = ctx.graph?.states?.[ctx.activeStateIndex];
    if (!sm) return;

    ctx.outlineHeadingEl.textContent = 'States (Arrow keys)';
    ctx.relHeadingEl.textContent = 'Transitions';

    sm.values.forEach((val, idx) => {
      const li = h('li', { role: 'none' });
      const btn = h('button', {
        type: 'button',
        class: 'tree-item',
        role: 'treeitem',
        'aria-selected': String(idx === 0),
        'data-tree-id': `state:${val}`
      });
      btn.tabIndex = idx === 0 ? 0 : -1;
      btn.append(h('span', {}, val), h('span', {}, sm.initial === val ? 'initial' : 'state'));
      li.appendChild(btn);
      ctx.treeListEl.appendChild(li);
    });

    for (const tr of sm.transitions) {
      const fromStr = typeof tr.from === 'string' ? tr.from : Array.isArray(tr.from) ? tr.from.join('|') : 'any';
      const row = h('div', { class: 'rel-btn' });
      row.append(h('span', {}, `${fromStr} → ${tr.to}`), h('span', {}, tr.event));
      ctx.relListEl.appendChild(row);
    }
    return;
  }

  // Default Architecture view Outline
  if (!ctx.currentSlice) return;
  ctx.outlineHeadingEl.textContent = 'Nodes (Arrow keys)';
  ctx.relHeadingEl.textContent = 'Connections';

  const nodes = ctx.currentSlice.nodes;
  const selectedExists = Boolean(ctx.selectedNodeId && nodes.some((n) => n.id === ctx.selectedNodeId));
  const soleTabId = selectedExists ? ctx.selectedNodeId : (nodes[0]?.id ?? null);

  for (const n of nodes) {
    const li = h('li', { role: 'none' });
    const statusTag = n.status && n.status !== 'existing' ? ` [${n.status}]` : '';
    const btn = h('button', {
      type: 'button',
      class: 'tree-item',
      role: 'treeitem',
      'aria-selected': String(n.id === ctx.selectedNodeId),
      'data-tree-id': n.id
    });
    btn.tabIndex = n.id === soleTabId ? 0 : -1;
    btn.append(h('span', {}, `${n.label}${statusTag}`), h('span', {}, String(n.unitCount ?? n.type)));
    btn.addEventListener('click', () => ctx.onActivateNode(n));
    li.appendChild(btn);
    ctx.treeListEl.appendChild(li);
  }

  if (prevFocusId && ctx.showOutline) {
    const restored = ctx.treeListEl.querySelector<HTMLButtonElement>(`[data-tree-id="${CSS.escape(prevFocusId)}"]`);
    (restored ?? ctx.treeListEl.querySelector<HTMLButtonElement>('.tree-item'))?.focus();
  }

  const sel = ctx.selectedNodeId;
  if (!sel) {
    ctx.relListEl.textContent = 'Select a node to inspect connected edges.';
    return;
  }

  const nodeLabel = new Map(nodes.map((n) => [n.id, n.label]));
  const rels = ctx.currentSlice.edges.filter((e) => e.source === sel || e.target === sel);
  if (rels.length === 0) {
    ctx.relListEl.textContent = 'No edges in current slice.';
    return;
  }

  for (const e of rels) {
    const isOut = e.source === sel;
    const peerId = isOut ? e.target : e.source;
    const peerLabel = nodeLabel.get(peerId) ?? peerId;
    const btn = h('button', { type: 'button', class: 'rel-btn', 'data-rel-edge-id': e.id });
    btn.append(h('span', {}, `${isOut ? '→' : '←'} ${peerLabel}`), h('span', {}, e.label ?? e.via ?? ''));
    const highlightRel = () => ctx.onHoverEdge(e.id);
    const clearRel = () => ctx.onHoverEdge(null);
    btn.addEventListener('mouseenter', highlightRel);
    btn.addEventListener('mouseleave', clearRel);
    btn.addEventListener('focus', highlightRel);
    btn.addEventListener('blur', clearRel);
    btn.addEventListener('click', () => {
      ctx.onJumpToPeer(peerId, peerLabel);
      ctx.treeListEl.querySelector<HTMLButtonElement>(`[data-tree-id="${CSS.escape(peerId)}"]`)?.focus();
    });
    ctx.relListEl.appendChild(btn);
  }
}

export interface ExportTextContext {
  exportFormat: ExportFormat;
  viewMode: ViewMode;
  graph: ArchGraphV1 | null;
  currentSlice: ArchSliceV1 | null;
  activeDiff: ArchDiffV1 | null;
  activeVerify: VerifyDiffResult | null;
  activeFlowIndex: number;
  activeStateIndex: number;
}

export function formatExportText(ctx: ExportTextContext): string | null {
  if (ctx.exportFormat === 'diff') {
    return ctx.activeDiff ? JSON.stringify(ctx.activeDiff, null, 2) : '// No active proposal diff loaded.';
  }

  if (ctx.viewMode === 'flow' || ctx.viewMode === 'sequence') {
    const flow = ctx.graph?.flows?.[ctx.activeFlowIndex];
    if (flow && ctx.graph) {
      const res = toMermaidSequence(flow, ctx.graph);
      return res.ok
        ? ctx.exportFormat === 'markdown'
          ? `### ${flow.title}\n\n\`\`\`mermaid\n${res.mermaid}\n\`\`\``
          : res.mermaid
        : `REFUSED: ${res.refusalReason}`;
    }
  }

  if (ctx.viewMode === 'state') {
    const sm = ctx.graph?.states?.[ctx.activeStateIndex];
    if (sm) {
      const res = toMermaidState(sm);
      return res.ok
        ? ctx.exportFormat === 'markdown'
          ? `### State: ${sm.field}\n\n\`\`\`mermaid\n${res.mermaid}\n\`\`\``
          : res.mermaid
        : `REFUSED: ${res.refusalReason}`;
    }
  }

  if (!ctx.currentSlice) return null;
  if (ctx.exportFormat === 'markdown') {
    return toMarkdown(ctx.currentSlice, {
      diff: ctx.activeDiff ?? undefined,
      verify: ctx.activeVerify ?? undefined
    });
  }
  const res = toMermaid(ctx.currentSlice);
  return res.ok ? res.mermaid : `REFUSED: ${res.refusalReason}`;
}
