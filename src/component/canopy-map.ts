import {
  applyDiff,
  buildConfluentHubBuses,
  createDiffDraft,
  decodeContainerCursor,
  describeDiffOperation,
  draftAddEdge,
  draftAddNode,
  draftAddNote,
  draftCanRedo,
  draftCanUndo,
  draftDeleteOp,
  draftMoveNode,
  draftRedo,
  draftRemoveEdge,
  draftRemoveNode,
  draftReset,
  draftRewireEdge,
  draftSetMeta,
  draftToDiff,
  draftUndo,
  draftUpdateNode,
  evaluateFlow,
  getPreset,
  GraphIndex,
  layoutFlowLanes,
  layoutFlowSequence,
  layoutStateMachine,
  placeEdgeLabelsDeterministically,
  resolveKindStyle,
  toMarkdown,
  toMermaid,
  toMermaidSequence,
  toMermaidState,
  type ArchDiffV1,
  type ArchGraphV1,
  type ArchSliceV1,
  type ConfluentBusGroup,
  type DataProvider,
  type DiffDraft,
  type DiffNote,
  type EvaluatedFlow,
  type GroupingMode,
  type OpApplyResult,
  type SliceNode,
  type VerifyDiffResult
} from '../core/index.ts';
import { CardMeasurer, ElkLayoutClient, type LayoutResult } from './layout-client.ts';
import { buildStandaloneSvg, renderSvgToPngDataUrl } from './svg-export.ts';
import { createSameOriginWorker } from './trusted-worker.ts';

const SVG_NS = 'http://www.w3.org/2000/svg';

type ActiveViewMode = 'architecture' | 'flow' | 'sequence' | 'state';

const GLYPHS: Record<string, string> = {
  domain: 'M2 2h3.5v3.5H2z M6.5 2H10v3.5H6.5z M2 6.5h3.5V10H2z M6.5 6.5H10V10H6.5z',
  controller: 'M2 6h7 M6 2.5L9.5 6L6 9.5',
  service: 'M6 1.8l1.2 2.8L10 6 7.2 7.4 6 10.2 4.8 7.4 2 6l2.8-1.4z',
  model: 'M2.5 3.5c0-1 1.6-1.7 3.5-1.7s3.5.7 3.5 1.7v5c0 1-1.6 1.7-3.5 1.7s-3.5-.7-3.5-1.7z M2.5 3.5c0 1 1.6 1.7 3.5 1.7s3.5-.7 3.5-1.7',
  job: 'M6.8 1.5L3 6.5h3L5.2 10.5L9 5.5H6z',
  queue: 'M2 3.5h8 M2 6h8 M2 8.5h8',
  external: 'M6 1.8a4.2 4.2 0 1 0 0 8.4a4.2 4.2 0 1 0 0-8.4 M2 6h8 M6 1.8c1.4 1.3 1.4 7.1 0 8.4',
  proposed: 'M6 2.2v7.6 M2.2 6h7.6',
  tail: 'M2.5 6h1.2 M5.4 6h1.2 M8.3 6h1.2'
};

function h<K extends keyof HTMLElementTagNameMap>(
  tag: K,
  attrs: Record<string, string> = {},
  text?: string
): HTMLElementTagNameMap[K] {
  const el = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs)) el.setAttribute(k, v);
  if (text !== undefined) el.textContent = text;
  return el;
}

function svgEl(tag: string, attrs: Record<string, string | number> = {}, text?: string): SVGElement {
  const el = document.createElementNS(SVG_NS, tag);
  for (const [k, v] of Object.entries(attrs)) el.setAttribute(k, String(v));
  if (text !== undefined) el.textContent = text;
  return el;
}

function truncateText(text: string, maxChars: number): string {
  return text.length > maxChars ? `${text.slice(0, maxChars - 1)}…` : text;
}

export class CanopyMapElement extends HTMLElement {
  static get observedAttributes() {
    return ['stylesheet-src', 'layout-worker-src', 'index-worker-src', 'data-theme', 'data-cvd'];
  }

  private root: ShadowRoot;
  private isBuilt = false;
  private stylesheetLink: HTMLLinkElement | null = null;
  private stylesheetReady: Promise<void> = Promise.resolve();

  private measurer: CardMeasurer | null = null;
  private layoutClient: ElkLayoutClient | null = null;
  private indexWorker: Worker | null = null;
  private indexWorkerFailed = false;
  private pendingWorkerReqs = new Map<number, { resolve: (v: any) => void; reject: (e: Error) => void }>();

  private localIndex: GraphIndex | null = null;
  private baseGraph: ArchGraphV1 | null = null;
  private appliedGraph: ArchGraphV1 | null = null;
  private provider: DataProvider | null = null;

  private activeDiff: ArchDiffV1 | null = null;
  private diffDraft: DiffDraft | null = null;
  private lastOpResults: OpApplyResult[] = [];
  private activeVerify: VerifyDiffResult | null = null;
  private diffNotes: DiffNote[] = [];
  private staleBaseWarning = false;
  private diffMode: 'as-is' | 'diff' | 'to-be' = 'diff';
  private activeNavTarget:
    | { kind: 'overview' }
    | { kind: 'container'; containerName: string }
    | { kind: 'neighborhood'; nodeId: string } = { kind: 'overview' };

  // Navigation & search concurrency tokens (prevents stale overwrites)
  private navSeq = 0;
  private navAbort: AbortController | null = null;
  private searchSeq = 0;
  private searchAbort: AbortController | null = null;
  private searchTimer: ReturnType<typeof setTimeout> | null = null;

  private viewMode: ActiveViewMode = 'architecture';
  private currentSlice: ArchSliceV1 | null = null;
  private currentLayout: LayoutResult | null = null;
  private sceneBounds = { width: 800, height: 500 };
  private groupingMode: GroupingMode = 'domainCluster';
  private presetId = 'rails-woods';

  // v1.1 Flow & State view state
  private activeFlowIndex = 0;
  private activeScenarioId: string | null = null;
  private activeWaveIndex = 0;
  private flowPlaying = false;
  private flowLoop = false;
  private flowRafId: number | null = null;
  private lastWaveTick = 0;
  private activeStateIndex = 0;

  private selectedNodeId: string | null = null;
  private hoveredNodeId: string | null = null;
  private hoveredEdgeId: string | null = null;
  private pinnedEdgeId: string | null = null;
  private hoveredBusId: string | null = null;
  private pinnedBusId: string | null = null;
  private hoverLeaveTimer: ReturnType<typeof setTimeout> | null = null;
  private activeBuses: ConfluentBusGroup[] = [];
  private activeBusConsumedCount = 0;
  private showOutline = false;
  private showEditor = false;
  private isExpanded = false;
  private editorTab: 'selected' | 'add-node' | 'add-edge' = 'selected';
  private showExport = false;
  private exportFormat: 'markdown' | 'mermaid' | 'diff' = 'markdown';

  // Camera state (multi-touch pinch-zoom + drag pan, pointer-anchored zoom, rAF transform)
  private cam = { x: 0, y: 0, scale: 1 };
  private activePointers = new Map<number, { x: number; y: number }>();
  private panPointerId: number | null = null;
  private panStart = { x: 0, y: 0, cx: 0, cy: 0 };
  private didDrag = false;
  private pinchPrev: { dist: number; midX: number; midY: number } | null = null;
  private rafPending = false;

  // Shadow DOM refs (100% pure DOM creation — ZERO innerHTML!)
  private shellEl!: HTMLElement;
  private hudTopEl!: HTMLElement;
  private expandBtnEl!: HTMLButtonElement;
  private viewSegEl!: HTMLElement;
  private groupSegEl!: HTMLElement;
  private diffSegEl!: HTMLElement;
  private searchWrapEl!: HTMLElement;
  private noticeEl!: HTMLElement;
  private viewportEl!: HTMLElement;
  private svgScene!: SVGSVGElement;
  private cameraG!: SVGGElement;
  private lanesG!: SVGGElement;
  private edgesG!: SVGGElement;
  private pulsesG!: SVGGElement;
  private nodesG!: SVGGElement;
  private edgeLabelsG!: SVGGElement;
  private notesG!: SVGGElement;
  private crumbEl!: HTMLElement;
  private statsEl!: HTMLElement;
  private playbackBarEl!: HTMLElement;
  private playBtnEl!: HTMLButtonElement;
  private loopBtnEl!: HTMLButtonElement;
  private stepDotsEl!: HTMLElement;
  private scenarioWrapEl!: HTMLElement;
  private sidePanelEl!: HTMLElement;
  private outlineBtnEl!: HTMLButtonElement;
  private proposeBtnEl!: HTMLButtonElement;
  private exportBtnEl!: HTMLButtonElement;
  private editorPanelEl!: HTMLElement;
  private edTitleInputEl!: HTMLInputElement;
  private edBadgeEl!: HTMLElement;
  private edUndoBtnEl!: HTMLButtonElement;
  private edRedoBtnEl!: HTMLButtonElement;
  private edTabSegEl!: HTMLElement;
  private edBodyEl!: HTMLElement;
  private edOpListEl!: HTMLUListElement;
  private edResetBtnEl!: HTMLButtonElement;
  private outlineHeadingEl!: HTMLElement;
  private relHeadingEl!: HTMLElement;
  private treeListEl!: HTMLUListElement;
  private relListEl!: HTMLElement;
  private exportDrawerEl!: HTMLElement;
  private exportPreEl!: HTMLPreElement;
  private searchInputEl!: HTMLInputElement;
  private searchResultsEl!: HTMLUListElement;
  private liveRegionEl!: HTMLElement;

  constructor() {
    super();
    this.root = this.attachShadow({ mode: 'open' });
  }

  connectedCallback(): void {
    if (!this.isBuilt) {
      this.buildShell();
      this.isBuilt = true;
    }
    if (!this.measurer) this.measurer = new CardMeasurer(this.root);
    if (!this.layoutClient) this.layoutClient = new ElkLayoutClient(this.getAttribute('layout-worker-src'));
    this.setupIndexWorker();

    // Reconnect restoration: re-hydrate index worker & re-render committed scene cleanly
    if (this.baseGraph) {
      void this.rehydrateOnReconnect();
    } else if (this.currentSlice) {
      void this.renderCommittedView();
    }
  }

  disconnectedCallback(): void {
    this.stopFlowLoop();
    this.cancelHoverLeave();
    this.navAbort?.abort();
    this.searchAbort?.abort();
    if (this.searchTimer) clearTimeout(this.searchTimer);
    this.settlePendingWorkers(new Error('Component disconnected'));
    this.indexWorker?.terminate();
    this.indexWorker = null;
    this.layoutClient?.destroy();
    this.layoutClient = null;
    this.measurer?.destroy();
    this.measurer = null;
  }

  attributeChangedCallback(name: string, oldValue: string | null, newValue: string | null): void {
    if (oldValue === newValue || !this.isBuilt) return;
    if (name === 'stylesheet-src') {
      this.applyStylesheet(newValue);
      this.measurer?.invalidate();
    } else if (name === 'layout-worker-src') {
      this.layoutClient?.setWorkerUrl(newValue);
    } else if (name === 'index-worker-src') {
      this.settlePendingWorkers(new Error('Index worker URL changed'));
      this.indexWorker?.terminate();
      this.indexWorker = null;
      this.indexWorkerFailed = false;
      this.setupIndexWorker();
      if (this.baseGraph) void this.rehydrateOnReconnect();
    }
  }

  private async rehydrateOnReconnect(): Promise<void> {
    if (!this.baseGraph) return;
    try {
      await this.callIndexWorker('load', { graphJson: JSON.stringify(this.baseGraph) });
      const diffToApply = this.diffMode === 'as-is' ? null : this.activeDiff;
      await this.callIndexWorker('apply-diff', { diff: diffToApply });
    } catch {
      // Fallback index remains valid
    }
    await this.renderCommittedView();
  }

  private applyStylesheet(href: string | null): void {
    if (this.stylesheetLink) {
      this.stylesheetLink.remove();
      this.stylesheetLink = null;
    }
    if (!href) {
      this.stylesheetReady = Promise.resolve();
      return;
    }
    const link = h('link', { rel: 'stylesheet', href });
    this.stylesheetReady = new Promise<void>((resolve) => {
      const done = () => {
        this.measurer?.invalidate();
        resolve();
      };
      link.addEventListener('load', done, { once: true });
      link.addEventListener('error', done, { once: true });
    });
    this.stylesheetLink = link;
    this.root.insertBefore(link, this.root.firstChild);
  }

  private settlePendingWorkers(err: Error): void {
    for (const [, p] of this.pendingWorkerReqs) p.reject(err);
    this.pendingWorkerReqs.clear();
  }

  private setupIndexWorker(): void {
    const src = this.getAttribute('index-worker-src');
    if (!src || this.indexWorker || typeof Worker === 'undefined') return;
    try {
      const w = createSameOriginWorker(src, { type: 'module' });
      w.addEventListener('message', (ev: MessageEvent) => {
        const { reqId, ok, result, error } = ev.data ?? {};
        const pending = this.pendingWorkerReqs.get(reqId);
        if (!pending) return;
        this.pendingWorkerReqs.delete(reqId);
        if (ok) pending.resolve(result);
        else pending.reject(new Error(error ?? 'Worker error'));
      });
      w.addEventListener('error', () => {
        this.indexWorkerFailed = true;
        this.settlePendingWorkers(new Error('Index worker failed'));
        w.terminate();
        if (this.indexWorker === w) this.indexWorker = null;
      });
      this.indexWorker = w;
    } catch {
      this.indexWorkerFailed = true;
      this.indexWorker = null;
    }
  }

  private callIndexWorker(action: string, payload: Record<string, unknown>): Promise<any> {
    if (!this.indexWorker || this.indexWorkerFailed) {
      return Promise.reject(new Error('index worker unavailable'));
    }
    return new Promise((resolve, reject) => {
      const reqId = Math.floor(Math.random() * 1e9);
      this.pendingWorkerReqs.set(reqId, { resolve, reject });
      this.indexWorker!.postMessage({ reqId, action, payload });
    });
  }

  /**
   * Builds the entire Shadow DOM shell with pure DOM APIs — ZERO `innerHTML`!
   * Guarantees 100% compatibility with `require-trusted-types-for 'script'`.
   */
  private buildShell(): void {
    this.root.replaceChildren();
    this.applyStylesheet(this.getAttribute('stylesheet-src'));

    const shell = h('div', { class: 'shell' });
    this.shellEl = shell;

    // Toolbar
    const toolbar = h('div', { class: 'toolbar' });
    const leftGroup = h('div', { class: 'group' });

    // View mode switcher (v1.1 Hybrid Views)
    this.viewSegEl = h('div', { class: 'seg hidden', role: 'group', 'aria-label': 'Diagram view' });
    const views: Array<[ActiveViewMode, string]> = [
      ['architecture', 'Architecture'],
      ['flow', 'Branching Flow'],
      ['sequence', 'Sequence'],
      ['state', 'State']
    ];
    for (const [id, label] of views) {
      const b = h('button', { type: 'button', 'data-view': id, 'aria-pressed': String(id === 'architecture') }, label);
      b.addEventListener('click', () => void this.setView(id));
      this.viewSegEl.appendChild(b);
    }

    // Grouping switcher
    this.groupSegEl = h('div', { class: 'seg', role: 'group', 'aria-label': 'Grouping mode' });
    const groups: Array<[GroupingMode, string]> = [
      ['domainCluster', 'Domains'],
      ['package', 'Packages'],
      ['namespace', 'Namespaces']
    ];
    for (const [id, label] of groups) {
      const b = h('button', { type: 'button', 'data-group': id, 'aria-pressed': String(id === 'domainCluster') }, label);
      b.addEventListener('click', () => {
        this.groupingMode = id;
        this.syncPressed(this.groupSegEl, 'data-group', id);
        void this.loadOverview();
      });
      this.groupSegEl.appendChild(b);
    }

    // Diff switcher
    this.diffSegEl = h('div', { class: 'seg hidden', role: 'group', 'aria-label': 'Proposal view mode' });
    for (const [id, label] of [['as-is', 'As-Is'], ['diff', 'Diff'], ['to-be', 'To-Be']] as const) {
      const b = h('button', { type: 'button', 'data-diff-mode': id, 'aria-pressed': String(id === 'diff') }, label);
      b.addEventListener('click', () => {
        this.diffMode = id;
        this.syncPressed(this.diffSegEl, 'data-diff-mode', id);
        void this.refreshWithDiff();
      });
      this.diffSegEl.appendChild(b);
    }

    leftGroup.append(this.viewSegEl, this.groupSegEl, this.diffSegEl);

    // Right toolbar controls
    const rightGroup = h('div', { class: 'group' });
    this.searchWrapEl = h('div', { class: 'search-wrap' });
    this.searchInputEl = h('input', {
      type: 'search',
      class: 'search-input',
      placeholder: 'Search units (/)...',
      'aria-label': 'Search architecture units'
    });
    this.searchResultsEl = h('ul', { class: 'search-results hidden', 'aria-label': 'Search results' });
    this.searchWrapEl.append(this.searchInputEl, this.searchResultsEl);

    this.proposeBtnEl = h('button', { type: 'button', class: 'btn', 'data-action': 'toggle-editor', 'aria-pressed': 'false' }, 'Propose');
    this.proposeBtnEl.addEventListener('click', () => this.setEditMode(!this.showEditor));

    this.outlineBtnEl = h('button', { type: 'button', class: 'btn', 'data-action': 'toggle-outline', 'aria-pressed': 'false' }, 'Outline');
    this.outlineBtnEl.addEventListener('click', () => {
      this.showOutline = !this.showOutline;
      if (this.showOutline && this.showEditor) {
        this.showEditor = false;
        this.proposeBtnEl.setAttribute('aria-pressed', 'false');
        this.editorPanelEl.classList.add('hidden');
      }
      this.outlineBtnEl.setAttribute('aria-pressed', String(this.showOutline));
      this.sidePanelEl.classList.toggle('hidden', !this.showOutline);
      this.renderOutline();
      requestAnimationFrame(() => this.fitToViewport());
    });

    this.exportBtnEl = h('button', { type: 'button', class: 'btn', 'data-action': 'toggle-export', 'aria-pressed': 'false' }, 'PR / Export');
    this.exportBtnEl.addEventListener('click', () => {
      this.showExport = !this.showExport;
      this.exportBtnEl.setAttribute('aria-pressed', String(this.showExport));
      this.exportDrawerEl.classList.toggle('hidden', !this.showExport);
      this.renderExportText();
    });

    rightGroup.append(this.searchWrapEl, this.proposeBtnEl, this.outlineBtnEl, this.exportBtnEl);
    toolbar.append(leftGroup, rightGroup);

    // Notice banner (truncation reason / stale base / export errors)
    this.noticeEl = h('div', { class: 'notice-bar hidden', role: 'status' });

    // Workspace (Viewport + Accessible Side Panel)
    const workspace = h('div', { class: 'workspace' });
    this.viewportEl = h('div', { class: 'viewport', tabindex: '0', 'aria-label': 'Architecture canvas (use arrow keys to pan)' });

    const hudTop = h('div', { class: 'hud-top' });
    this.hudTopEl = hudTop;
    this.crumbEl = h('div', { class: 'crumb' });
    this.statsEl = h('div', { class: 'stats-pill' });
    hudTop.append(this.crumbEl, this.statsEl);

    // SVG Scene (pure DOM construction)
    this.svgScene = svgEl('svg', { class: 'scene', 'aria-hidden': 'true' }) as SVGSVGElement;
    const defs = svgEl('defs');
    const pattern = svgEl('pattern', { id: 'canopy-grid', width: 20, height: 20, patternUnits: 'userSpaceOnUse' });
    pattern.appendChild(svgEl('circle', { class: 'grid-dot', cx: 10, cy: 10, r: 0.85 }));
    defs.appendChild(pattern);

    const markers: Array<[string, string]> = [
      ['canopy-arrow', 'var(--c-dim)'],
      ['canopy-arrow-hi', 'var(--c-select)'],
      ['canopy-arrow-add', 'var(--c-fresh)'],
      ['canopy-arrow-del', 'var(--c-risk)'],
      ['canopy-arrow-info', 'var(--c-link)']
    ];
    for (const [id, fill] of markers) {
      const m = svgEl('marker', {
        id, viewBox: '0 0 10 10', refX: 8, refY: 5, markerWidth: 6, markerHeight: 6, orient: 'auto-start-reverse'
      });
      m.appendChild(svgEl('path', { d: 'M 1 2 L 8 5 L 1 8 z', fill }));
      defs.appendChild(m);
    }

    this.svgScene.appendChild(defs);
    this.svgScene.appendChild(svgEl('rect', { x: 0, y: 0, width: '100%', height: '100%', fill: 'url(#canopy-grid)' }));

    this.cameraG = svgEl('g', { 'data-canopy-camera': 'true' }) as SVGGElement;
    this.lanesG = svgEl('g') as SVGGElement;
    this.edgesG = svgEl('g') as SVGGElement;
    this.pulsesG = svgEl('g') as SVGGElement;
    this.nodesG = svgEl('g') as SVGGElement;
    this.edgeLabelsG = svgEl('g') as SVGGElement;
    this.notesG = svgEl('g') as SVGGElement;
    this.cameraG.append(this.lanesG, this.edgesG, this.pulsesG, this.nodesG, this.edgeLabelsG, this.notesG);
    this.svgScene.appendChild(this.cameraG);

    const zoomHud = h('div', { class: 'zoom-hud' });
    const btnOut = h('button', { type: 'button', class: 'btn', 'aria-label': 'Zoom out' }, '−');
    const btnFit = h('button', { type: 'button', class: 'btn', 'aria-label': 'Fit to viewport' }, 'Fit');
    const btnIn = h('button', { type: 'button', class: 'btn', 'aria-label': 'Zoom in' }, '+');
    this.expandBtnEl = h('button', {
      type: 'button',
      class: 'btn',
      'data-action': 'toggle-expand',
      'aria-pressed': 'false',
      'aria-label': 'Expand chart to full viewport',
      title: 'Expand chart to full viewport (Esc to exit)'
    }, 'Expand');
    btnOut.addEventListener('click', () => this.zoomBy(0.87));
    btnFit.addEventListener('click', () => this.fitToViewport());
    btnIn.addEventListener('click', () => this.zoomBy(1.15));
    this.expandBtnEl.addEventListener('click', () => this.setExpanded(!this.isExpanded));
    zoomHud.append(btnOut, btnFit, btnIn, this.expandBtnEl);

    this.viewportEl.append(hudTop, this.svgScene, zoomHud);

    // Accessible Outline & Relations side panel (synced to active view)
    this.sidePanelEl = h('aside', { class: 'side-panel hidden', 'aria-label': 'Accessible outline and relationships' });
    const treeSection = h('div');
    this.outlineHeadingEl = h('h3', { class: 'panel-heading' }, 'Nodes (Arrow keys)');
    treeSection.appendChild(this.outlineHeadingEl);
    this.treeListEl = h('ul', { class: 'tree-list', role: 'tree', 'aria-label': 'Visible architecture items' });
    treeSection.appendChild(this.treeListEl);

    const relSection = h('div');
    this.relHeadingEl = h('h3', { class: 'panel-heading' }, 'Connections');
    relSection.appendChild(this.relHeadingEl);
    this.relListEl = h('div', { class: 'rel-list', role: 'region', 'aria-label': 'Selected item details' });
    relSection.appendChild(this.relListEl);

    this.sidePanelEl.append(treeSection, relSection);

    // v1.2 Interactive as-is -> to-be Proposal Editor Panel (100% pure DOM)
    this.editorPanelEl = h('aside', { class: 'editor-panel hidden', 'aria-label': 'Architecture proposal editor' });
    const edHeader = h('div', { class: 'ed-header' });
    const edHeaderTop = h('div', { class: 'ed-header-top' });
    edHeaderTop.appendChild(h('h3', { class: 'panel-heading' }, 'Proposal (to-be)'));
    const edControls = h('div', { class: 'group' });
    this.edBadgeEl = h('span', { class: 'ed-badge' }, '0 ops');
    this.edUndoBtnEl = h('button', { type: 'button', class: 'ed-btn-sm', 'data-ed-action': 'undo', title: 'Undo (Ctrl/Cmd+Z)' }, 'Undo');
    this.edRedoBtnEl = h('button', { type: 'button', class: 'ed-btn-sm', 'data-ed-action': 'redo', title: 'Redo (Ctrl/Cmd+Shift+Z)' }, 'Redo');
    this.edUndoBtnEl.addEventListener('click', () => void this.undoProposal());
    this.edRedoBtnEl.addEventListener('click', () => void this.redoProposal());
    edControls.append(this.edBadgeEl, this.edUndoBtnEl, this.edRedoBtnEl);
    edHeaderTop.appendChild(edControls);

    this.edTitleInputEl = h('input', {
      type: 'text',
      class: 'ed-input',
      placeholder: 'Proposal title...',
      'aria-label': 'Proposal title'
    });
    this.edTitleInputEl.addEventListener('change', () => {
      if (!this.diffDraft) return;
      this.diffDraft = draftSetMeta(this.diffDraft, { title: this.edTitleInputEl.value });
      if (this.activeDiff) {
        this.activeDiff = draftToDiff(this.diffDraft);
        this.renderExportText();
        this.emitDiffChange();
      }
    });

    this.edTabSegEl = h('div', { class: 'seg', role: 'group', 'aria-label': 'Editor mode' });
    for (const [id, label] of [['selected', 'Selected'], ['add-node', '+ Node'], ['add-edge', '+ Edge']] as const) {
      const b = h('button', { type: 'button', 'data-ed-tab': id, 'aria-pressed': String(id === 'selected') }, label);
      b.addEventListener('click', () => {
        this.editorTab = id;
        this.syncPressed(this.edTabSegEl, 'data-ed-tab', id);
        this.renderEditorBody();
      });
      this.edTabSegEl.appendChild(b);
    }
    edHeader.append(edHeaderTop, this.edTitleInputEl, this.edTabSegEl);

    this.edBodyEl = h('div', { class: 'ed-form' });

    const edLedger = h('div', { class: 'ed-ledger' });
    edLedger.appendChild(h('h3', { class: 'panel-heading' }, 'Operations (arch.diff.v1)'));
    this.edOpListEl = h('ul', { class: 'ed-op-list', 'aria-label': 'Proposed diff operations' });
    const edFooter = h('div', { class: 'ed-footer' });
    this.edResetBtnEl = h('button', { type: 'button', class: 'ed-btn-sm', 'data-ed-action': 'reset' }, 'Clear ops');
    this.edResetBtnEl.addEventListener('click', () => {
      if (!this.diffDraft || this.diffDraft.operations.length === 0) return;
      void this.commitDraft(draftReset(this.diffDraft), 'Cleared proposal operations');
    });
    const edExportBtn = h('button', { type: 'button', class: 'ed-btn-sm', 'data-ed-action': 'open-export' }, 'PR Export →');
    edExportBtn.addEventListener('click', () => {
      this.showExport = true;
      this.exportBtnEl.setAttribute('aria-pressed', 'true');
      this.exportDrawerEl.classList.remove('hidden');
      this.renderExportText();
    });
    edFooter.append(this.edResetBtnEl, edExportBtn);
    edLedger.append(this.edOpListEl, edFooter);

    this.editorPanelEl.append(edHeader, this.edBodyEl, edLedger);
    workspace.append(this.viewportEl, this.sidePanelEl, this.editorPanelEl);

    // v1.1 Flow Playback Bar
    this.playbackBarEl = h('div', { class: 'playback-bar hidden', role: 'region', 'aria-label': 'Flow playback controls' });
    const pbLeft = h('div', { class: 'group' });
    this.playBtnEl = h('button', { type: 'button', class: 'btn' }, 'Play');
    this.playBtnEl.addEventListener('click', () => this.toggleFlowPlay());
    this.loopBtnEl = h('button', {
      type: 'button',
      class: 'btn',
      'data-action': 'toggle-loop',
      'aria-pressed': 'false',
      title: 'Loop playback continuously'
    }, 'Loop');
    this.loopBtnEl.addEventListener('click', () => {
      this.flowLoop = !this.flowLoop;
      this.loopBtnEl.setAttribute('aria-pressed', String(this.flowLoop));
    });
    this.stepDotsEl = h('div', { class: 'step-dots' });
    pbLeft.append(this.playBtnEl, this.loopBtnEl, this.stepDotsEl);
    this.scenarioWrapEl = h('div', { class: 'group' });
    this.playbackBarEl.append(pbLeft, this.scenarioWrapEl);

    // Export Drawer
    this.exportDrawerEl = h('section', { class: 'export-drawer hidden', 'aria-label': 'Export architecture' });
    const expBar = h('div', { class: 'export-bar' });
    const expSeg = h('div', { class: 'seg', role: 'group', 'aria-label': 'Export format' });
    for (const [id, label] of [['markdown', 'PR Markdown'], ['mermaid', 'Mermaid'], ['diff', 'Agent Diff JSON']] as const) {
      const b = h('button', { type: 'button', 'data-exp': id, 'aria-pressed': String(id === 'markdown') }, label);
      b.addEventListener('click', () => {
        this.exportFormat = id;
        this.syncPressed(expSeg, 'data-exp', id);
        this.renderExportText();
      });
      expSeg.appendChild(b);
    }
    const expBtns = h('div', { class: 'group' });
    const btnSvg = h('button', { type: 'button', class: 'btn' }, 'Download SVG');
    const btnPng = h('button', { type: 'button', class: 'btn' }, 'Download PNG');
    btnSvg.addEventListener('click', () => {
      try {
        const svg = this.exportSvg('current');
        if (svg) this.triggerDownload('canopy-architecture.svg', `data:image/svg+xml;charset=utf-8,${encodeURIComponent(svg)}`);
      } catch (err) {
        this.showNotice(err instanceof Error ? err.message : 'SVG export failed', true);
      }
    });
    btnPng.addEventListener('click', async () => {
      try {
        const png = await this.exportPng('current');
        if (png) this.triggerDownload('canopy-architecture.png', png.dataUrl);
      } catch (err) {
        this.showNotice(err instanceof Error ? err.message : 'PNG export failed', true);
      }
    });
    expBtns.append(btnSvg, btnPng);
    expBar.append(expSeg, expBtns);
    this.exportPreEl = h('pre', { class: 'export-pre' });
    this.exportDrawerEl.append(expBar, this.exportPreEl);

    this.liveRegionEl = h('div', { class: 'sr-only', 'aria-live': 'polite' });

    shell.append(toolbar, this.noticeEl, workspace, this.playbackBarEl, this.exportDrawerEl, this.liveRegionEl);
    this.root.appendChild(shell);

    this.wireInteractions(shell);
  }

  private syncPressed(container: HTMLElement, attr: string, value: string): void {
    for (const b of container.querySelectorAll('button')) {
      b.setAttribute('aria-pressed', String(b.getAttribute(attr) === value));
    }
  }

  private wireInteractions(shell: HTMLElement): void {
    // Multi-touch pinch-zoom + single-pointer pan (works on desktop mouse AND mobile touch/iOS Safari)
    this.svgScene.addEventListener('pointerdown', (ev) => {
      const isTouch = ev.pointerType === 'touch';
      const targetEl = ev.target as Element;
      const onInteractive = Boolean(
        targetEl.closest('.node-g') ||
        targetEl.closest('.edge-g') ||
        targetEl.closest('.edge-lbl-g[data-edge-id], .edge-lbl-g[data-bus-id]')
      );
      // On mouse/pen, let clicks on cards, wires, and interactive labels pass straight through
      if (!isTouch && onInteractive) return;

      this.activePointers.set(ev.pointerId, { x: ev.clientX, y: ev.clientY });
      if (this.activePointers.size === 1) {
        this.panPointerId = ev.pointerId;
        this.didDrag = false;
        this.pinchPrev = null;
        this.panStart = { x: ev.clientX, y: ev.clientY, cx: this.cam.x, cy: this.cam.y };
        if (!isTouch) {
          this.svgScene.classList.add('panning');
          try { this.svgScene.setPointerCapture(ev.pointerId); } catch {}
        }
      } else if (this.activePointers.size === 2) {
        // Two fingers down -> switch immediately into pinch-zoom + pan mode
        this.panPointerId = null;
        this.didDrag = true;
        this.svgScene.classList.add('panning');
        const pts = [...this.activePointers.values()];
        const rect = this.svgScene.getBoundingClientRect();
        this.pinchPrev = {
          dist: Math.hypot(pts[1]!.x - pts[0]!.x, pts[1]!.y - pts[0]!.y),
          midX: (pts[0]!.x + pts[1]!.x) / 2 - rect.left,
          midY: (pts[0]!.y + pts[1]!.y) / 2 - rect.top
        };
      }
    });

    this.svgScene.addEventListener('pointermove', (ev) => {
      if (!this.activePointers.has(ev.pointerId)) return;
      this.activePointers.set(ev.pointerId, { x: ev.clientX, y: ev.clientY });

      if (this.activePointers.size >= 2) {
        const pts = [...this.activePointers.values()];
        const rect = this.svgScene.getBoundingClientRect();
        const dist = Math.hypot(pts[1]!.x - pts[0]!.x, pts[1]!.y - pts[0]!.y);
        const midX = (pts[0]!.x + pts[1]!.x) / 2 - rect.left;
        const midY = (pts[0]!.y + pts[1]!.y) / 2 - rect.top;

        if (this.pinchPrev && this.pinchPrev.dist > 4 && dist > 4) {
          this.cam.x += midX - this.pinchPrev.midX;
          this.cam.y += midY - this.pinchPrev.midY;
          const factor = Math.max(0.75, Math.min(1.35, dist / this.pinchPrev.dist));
          this.zoomBy(factor, midX, midY);
        }
        this.pinchPrev = { dist, midX, midY };
        return;
      }

      if (this.panPointerId === ev.pointerId) {
        const dx = ev.clientX - this.panStart.x;
        const dy = ev.clientY - this.panStart.y;
        if (!this.didDrag && Math.hypot(dx, dy) > 5) {
          this.didDrag = true;
          this.svgScene.classList.add('panning');
          try { this.svgScene.setPointerCapture(ev.pointerId); } catch {}
        }
        if (this.didDrag || ev.pointerType !== 'touch') {
          this.cam.x = this.panStart.cx + dx;
          this.cam.y = this.panStart.cy + dy;
          this.scheduleCamera();
        }
      }
    });

    const endPointer = (ev: PointerEvent) => {
      if (!this.activePointers.has(ev.pointerId)) return;
      this.activePointers.delete(ev.pointerId);
      this.pinchPrev = null;

      if (this.activePointers.size === 1) {
        // Re-anchor smoothly to the remaining finger so lifting one finger never jumps
        const [remId, remPt] = [...this.activePointers.entries()][0]!;
        this.panPointerId = remId;
        this.panStart = { x: remPt.x, y: remPt.y, cx: this.cam.x, cy: this.cam.y };
      } else if (this.activePointers.size === 0) {
        this.panPointerId = null;
        this.svgScene.classList.remove('panning');
      }
    };
    this.svgScene.addEventListener('pointerup', endPointer);
    this.svgScene.addEventListener('pointercancel', endPointer);

    // Click on empty canvas unpins any pinned edge/bus cleanly
    this.svgScene.addEventListener('click', (ev) => {
      if (this.didDrag) { this.didDrag = false; return; }
      const targetEl = ev.target as Element;
      const onInteractive = Boolean(
        targetEl.closest('.node-g') ||
        targetEl.closest('.edge-g') ||
        targetEl.closest('.edge-lbl-g[data-edge-id], .edge-lbl-g[data-bus-id]')
      );
      if (!onInteractive && (this.pinnedEdgeId || this.pinnedBusId)) {
        this.pinnedEdgeId = null;
        this.pinnedBusId = null;
        this.applyHighlightClasses();
      }
    });

    // Prevent iOS Safari from hijacking 2-finger pinch on the diagram canvas for full-page zoom
    // (Scoped strictly to svgScene so page-level accessibility zoom still works everywhere else)
    const blockMultiTouchPageZoom = (ev: TouchEvent) => {
      if (ev.touches.length >= 2) ev.preventDefault();
    };
    this.svgScene.addEventListener('touchstart', blockMultiTouchPageZoom, { passive: false });
    this.svgScene.addEventListener('touchmove', blockMultiTouchPageZoom, { passive: false });
    this.svgScene.addEventListener('gesturestart', (ev) => ev.preventDefault(), { passive: false } as AddEventListenerOptions);
    this.svgScene.addEventListener('gesturechange', (ev) => ev.preventDefault(), { passive: false } as AddEventListenerOptions);

    // Smooth Figma-style trackpad 2D pan + continuous analog pinch zoom + gentle mouse-wheel zoom
    this.svgScene.addEventListener('wheel', (ev) => {
      ev.preventDefault();
      const rect = this.svgScene.getBoundingClientRect();
      const ax = ev.clientX - rect.left;
      const ay = ev.clientY - rect.top;

      if (ev.ctrlKey || ev.metaKey) {
        // Trackpad pinch-to-zoom (smooth continuous exponential scaling, never jumpy)
        const dy = Math.max(-60, Math.min(60, ev.deltaY));
        this.zoomBy(Math.exp(-dy * 0.008), ax, ay);
        return;
      }

      // Discrete notched mouse wheel (line mode or large pure-vertical integer step) -> gentle proportional zoom
      const isDiscreteWheel =
        ev.deltaMode !== 0 ||
        (ev.deltaX === 0 && Math.abs(ev.deltaY) >= 80 && Number.isInteger(ev.deltaY));
      if (isDiscreteWheel) {
        const lineScale = ev.deltaMode === 1 ? 16 : 1;
        const dy = Math.max(-120, Math.min(120, ev.deltaY * lineScale));
        this.zoomBy(Math.exp(-dy * 0.0018), ax, ay);
        return;
      }

      // Smooth two-finger trackpad scroll -> silky 2D viewport pan
      this.cam.x -= ev.deltaX;
      this.cam.y -= ev.deltaY;
      this.scheduleCamera();
    }, { passive: false });

    // Keyboard pan when viewport is focused
    this.viewportEl.addEventListener('keydown', (ev) => {
      if (ev.target !== this.viewportEl) return;
      const step = 48;
      if (ev.key === 'ArrowLeft') { ev.preventDefault(); this.cam.x += step; this.scheduleCamera(); }
      else if (ev.key === 'ArrowRight') { ev.preventDefault(); this.cam.x -= step; this.scheduleCamera(); }
      else if (ev.key === 'ArrowUp') { ev.preventDefault(); this.cam.y += step; this.scheduleCamera(); }
      else if (ev.key === 'ArrowDown') { ev.preventDefault(); this.cam.y -= step; this.scheduleCamera(); }
      else if (ev.key === '+' || ev.key === '=') { ev.preventDefault(); this.zoomBy(1.15); }
      else if (ev.key === '-') { ev.preventDefault(); this.zoomBy(0.85); }
      else if (ev.key === '0') { ev.preventDefault(); this.fitToViewport(); }
    });

    // Debounced, cancellable search
    this.searchInputEl.addEventListener('input', () => {
      if (this.searchTimer) clearTimeout(this.searchTimer);
      const q = this.searchInputEl.value;
      if (!q.trim()) {
        this.invalidateSearch();
        return;
      }
      this.searchTimer = setTimeout(() => void this.runSearch(q), 120);
    });

    // Component-scoped shortcuts
    shell.addEventListener('keydown', (ev) => {
      const targetTag = (ev.target as HTMLElement | null)?.tagName ?? '';
      const inEditable = targetTag === 'INPUT' || targetTag === 'TEXTAREA' || targetTag === 'SELECT';
      if (ev.key === '/' && !inEditable) {
        ev.preventDefault();
        this.searchInputEl.focus();
      } else if (this.showEditor && !inEditable && (ev.metaKey || ev.ctrlKey) && ev.key.toLowerCase() === 'z') {
        ev.preventDefault();
        if (ev.shiftKey) void this.redoProposal();
        else void this.undoProposal();
      } else if (this.showEditor && !inEditable && (ev.metaKey || ev.ctrlKey) && ev.key.toLowerCase() === 'y') {
        ev.preventDefault();
        void this.redoProposal();
      } else if (ev.key === 'Escape') {
        if (this.isExpanded) {
          this.setExpanded(false);
          return;
        }
        this.invalidateSearch();
        if (this.selectedNodeId || this.pinnedEdgeId || this.pinnedBusId || this.hoveredEdgeId || this.hoveredBusId) {
          this.cancelHoverLeave();
          this.selectedNodeId = null;
          this.hoveredNodeId = null;
          this.hoveredEdgeId = null;
          this.pinnedEdgeId = null;
          this.hoveredBusId = null;
          this.pinnedBusId = null;
          this.applyHighlightClasses();
          this.renderOutline();
          this.renderEditorBody();
        }
      }
    });

    // Single-tab-stop roving ARIA tree keyboard nav using `this.root.activeElement` (Shadow DOM fix!)
    this.treeListEl.addEventListener('keydown', (ev) => {
      const items = [...this.treeListEl.querySelectorAll<HTMLButtonElement>('.tree-item')];
      if (items.length === 0) return;
      const activeEl = this.root.activeElement as HTMLButtonElement | null;
      const idx = activeEl ? items.indexOf(activeEl) : -1;
      if (idx === -1) return;

      let targetIdx = -1;
      if (ev.key === 'ArrowDown') targetIdx = (idx + 1) % items.length;
      else if (ev.key === 'ArrowUp') targetIdx = (idx - 1 + items.length) % items.length;
      else if (ev.key === 'Home') targetIdx = 0;
      else if (ev.key === 'End') targetIdx = items.length - 1;

      if (targetIdx !== -1) {
        ev.preventDefault();
        const next = items[targetIdx]!;
        for (const b of items) {
          b.tabIndex = b === next ? 0 : -1;
        }
        next.focus();
      }
    });
  }

  private invalidateSearch(): void {
    this.searchSeq++;
    if (this.searchTimer) { clearTimeout(this.searchTimer); this.searchTimer = null; }
    this.searchAbort?.abort();
    this.searchAbort = null;
    this.searchResultsEl.classList.add('hidden');
    this.searchResultsEl.replaceChildren();
  }

  private beginNavigation(): { seq: number; signal: AbortSignal } {
    this.navAbort?.abort();
    this.navAbort = new AbortController();
    return { seq: ++this.navSeq, signal: this.navAbort.signal };
  }

  private triggerDownload(filename: string, dataUrl: string): void {
    const a = h('a', { href: dataUrl, download: filename });
    a.click();
  }

  private announce(msg: string): void {
    this.liveRegionEl.textContent = msg;
  }

  private showNotice(msg: string | null, isError = false): void {
    if (!msg) {
      this.noticeEl.classList.add('hidden');
      this.noticeEl.textContent = '';
      return;
    }
    this.noticeEl.classList.remove('hidden');
    this.noticeEl.classList.toggle('error', isError);
    this.noticeEl.textContent = msg;
  }

  // ---------- Public Data API ----------

  private syncToolbarForView(): void {
    const isArch = this.viewMode === 'architecture';
    this.groupSegEl.classList.toggle('hidden', !isArch);
    this.searchWrapEl.classList.toggle('hidden', !isArch);
    this.diffSegEl.classList.toggle('hidden', !isArch || !this.activeDiff);
    this.proposeBtnEl.classList.toggle('hidden', !isArch || !this.baseGraph);
    this.editorPanelEl.classList.toggle('hidden', !isArch || !this.showEditor);
    this.playbackBarEl.classList.toggle('hidden', this.viewMode !== 'flow');
  }

  async setGraph(graph: ArchGraphV1, diff: ArchDiffV1 | null = null, verify: VerifyDiffResult | null = null): Promise<void> {
    this.baseGraph = graph;
    this.appliedGraph = graph;
    this.presetId = graph.preset || this.getAttribute('preset') || 'rails-woods';
    this.activeDiff = diff;
    this.diffDraft = createDiffDraft(graph, diff);
    this.lastOpResults = [];
    this.activeVerify = verify;
    this.activeNavTarget = { kind: 'overview' };
    this.syncToolbarForView();

    const hasFlows = Boolean(graph.flows && graph.flows.length > 0);
    const hasStates = Boolean(graph.states && graph.states.length > 0);
    if (((this.viewMode === 'flow' || this.viewMode === 'sequence') && !hasFlows) || (this.viewMode === 'state' && !hasStates)) {
      this.viewMode = 'architecture';
      this.syncPressed(this.viewSegEl, 'data-view', 'architecture');
      this.stopFlowLoop();
      this.syncToolbarForView();
    }
    this.viewSegEl.classList.toggle('hidden', !hasFlows && !hasStates);
    this.viewSegEl.querySelector('[data-view="flow"]')?.classList.toggle('hidden', !hasFlows);
    this.viewSegEl.querySelector('[data-view="sequence"]')?.classList.toggle('hidden', !hasFlows);
    this.viewSegEl.querySelector('[data-view="state"]')?.classList.toggle('hidden', !hasStates);

    this.localIndex = new GraphIndex(graph);
    try {
      await this.callIndexWorker('load', { graphJson: JSON.stringify(graph) });
    } catch {
      // Fallback already populated in localIndex
    }

    await this.refreshWithDiff();
    this.renderEditorPanel();
  }

  async setDiff(diff: ArchDiffV1 | null, verify: VerifyDiffResult | null = null): Promise<void> {
    this.activeDiff = diff;
    this.diffDraft = this.baseGraph ? createDiffDraft(this.baseGraph, diff) : null;
    this.lastOpResults = [];
    this.activeVerify = verify;
    this.syncToolbarForView();
    await this.refreshWithDiff();
    this.renderEditorPanel();
  }

  getDiff(): ArchDiffV1 | null {
    return this.activeDiff ? structuredClone(this.activeDiff) : null;
  }

  setExpanded(expanded: boolean): void {
    this.isExpanded = expanded;
    this.shellEl.classList.toggle('expanded', expanded);
    this.expandBtnEl.setAttribute('aria-pressed', String(expanded));
    this.expandBtnEl.textContent = expanded ? 'Exit Full' : 'Expand';
    requestAnimationFrame(() => this.fitToViewport());
  }

  setEditMode(enabled: boolean): void {
    if (!this.baseGraph) return;
    this.showEditor = enabled;
    if (this.showEditor) {
      if (!this.diffDraft) this.diffDraft = createDiffDraft(this.baseGraph, this.activeDiff);
      if (this.showOutline) {
        this.showOutline = false;
        this.outlineBtnEl.setAttribute('aria-pressed', 'false');
        this.sidePanelEl.classList.add('hidden');
      }
      if (this.viewMode !== 'architecture') {
        void this.setView('architecture');
      }
    }
    this.proposeBtnEl.setAttribute('aria-pressed', String(this.showEditor));
    this.syncToolbarForView();
    if (this.showEditor) this.renderEditorPanel();
    requestAnimationFrame(() => this.fitToViewport());
  }

  async undoProposal(): Promise<void> {
    if (!this.diffDraft || !draftCanUndo(this.diffDraft)) return;
    await this.commitDraft(draftUndo(this.diffDraft), 'Undid proposal edit');
  }

  async redoProposal(): Promise<void> {
    if (!this.diffDraft || !draftCanRedo(this.diffDraft)) return;
    await this.commitDraft(draftRedo(this.diffDraft), 'Redid proposal edit');
  }

  private emitDiffChange(): void {
    const hasConflicts = this.lastOpResults.some((r) => r.status !== 'applied');
    this.dispatchEvent(new CustomEvent('canopy-diff-change', {
      detail: {
        diff: this.getDiff(),
        results: this.lastOpResults,
        hasConflicts,
        opCount: this.diffDraft?.operations.length ?? 0
      },
      bubbles: true,
      composed: true
    }));
  }

  private async commitDraft(nextDraft: DiffDraft, announcement: string): Promise<void> {
    this.diffDraft = nextDraft;
    this.activeDiff = nextDraft.operations.length > 0 ? draftToDiff(nextDraft) : null;
    this.activeVerify = null;
    if (this.activeDiff && this.diffMode === 'as-is') {
      this.diffMode = 'diff';
      this.syncPressed(this.diffSegEl, 'data-diff-mode', 'diff');
    }
    this.syncToolbarForView();
    await this.refreshWithDiff();
    this.renderEditorPanel();
    this.renderExportText();
    this.emitDiffChange();
    this.announce(announcement);
  }

  async setSlice(slice: ArchSliceV1): Promise<void> {
    const { seq } = this.beginNavigation();
    this.viewMode = 'architecture';
    this.syncPressed(this.viewSegEl, 'data-view', 'architecture');
    this.syncToolbarForView();
    this.stopFlowLoop();
    await this.commitArchitectureSlice(slice, seq);
  }

  setProvider(provider: DataProvider): void {
    this.provider = provider;
  }

  async setView(mode: ActiveViewMode): Promise<void> {
    this.beginNavigation();
    this.invalidateSearch();
    this.viewMode = mode;
    this.syncPressed(this.viewSegEl, 'data-view', mode);
    this.syncToolbarForView();
    this.stopFlowLoop();
    await this.renderCommittedView();
  }

  get lastLayout(): LayoutResult | null { return this.currentLayout; }
  get activeSlice(): ArchSliceV1 | null { return this.currentSlice; }
  get activeView(): ActiveViewMode { return this.viewMode; }

  exportSvg(theme: 'current' | 'print-light' = 'current'): string | null {
    return buildStandaloneSvg(this.svgScene, this, {
      width: this.sceneBounds.width,
      height: this.sceneBounds.height,
      presetId: this.presetId,
      theme
    });
  }

  async exportPng(theme: 'current' | 'print-light' = 'current'): Promise<{ dataUrl: string; byteLength: number; scale: number } | null> {
    const svg = this.exportSvg(theme);
    if (!svg) return null;
    return renderSvgToPngDataUrl(svg, this.sceneBounds.width, this.sceneBounds.height, 2);
  }

  // ---------- Slice Loading (Atomic Nav Guards) ----------

  private async refreshWithDiff(): Promise<void> {
    if (!this.baseGraph) return;
    const diffToApply = this.diffMode === 'as-is' ? null : this.activeDiff;
    if (!diffToApply) {
      this.diffNotes = [];
      this.staleBaseWarning = false;
      this.lastOpResults = [];
      this.appliedGraph = this.baseGraph;
      this.localIndex = new GraphIndex(this.baseGraph);
      try { await this.callIndexWorker('apply-diff', { diff: null }); } catch {}
    } else {
      const applied = applyDiff(this.baseGraph, diffToApply);
      this.diffNotes = applied.notes;
      this.staleBaseWarning = applied.staleBase;
      this.lastOpResults = applied.results;
      this.appliedGraph = applied.graph;
      this.localIndex = new GraphIndex(applied.graph);
      try { await this.callIndexWorker('apply-diff', { diff: diffToApply }); } catch {}
    }
    if (this.viewMode === 'architecture') {
      if (this.activeNavTarget.kind === 'container') {
        await this.drillIntoContainer(this.activeNavTarget.containerName);
      } else if (this.activeNavTarget.kind === 'neighborhood') {
        const focusId = this.activeNavTarget.nodeId;
        const exists = this.appliedGraph?.nodes.some((n) => n.id === focusId && (this.diffMode !== 'to-be' || n.status !== 'removed'));
        if (exists) await this.focusNeighborhood(focusId);
        else await this.loadOverview();
      } else {
        await this.loadOverview();
      }
    } else {
      await this.renderCommittedView();
    }
  }

  async loadOverview(): Promise<void> {
    this.activeNavTarget = { kind: 'overview' };
    const { seq, signal } = this.beginNavigation();
    const mode = this.groupingMode;
    const includeRemoved = this.diffMode !== 'to-be';

    let slice: ArchSliceV1 | null = null;
    if (this.provider) {
      slice = await this.provider.loadOverview({ generation: this.currentSlice?.generation, groupingMode: mode, signal });
    } else {
      try {
        const res = await this.callIndexWorker('overview', { groupingMode: mode, includeRemoved });
        slice = res.slice;
      } catch {
        slice = this.localIndex?.sliceOverview({ groupingMode: mode, includeRemoved }) ?? null;
      }
    }
    if (seq !== this.navSeq || !slice) return;
    await this.commitArchitectureSlice(slice, seq);
  }

  async drillIntoContainer(containerName: string): Promise<void> {
    this.activeNavTarget = { kind: 'container', containerName };
    const { seq, signal } = this.beginNavigation();
    const mode = this.groupingMode;
    const includeRemoved = this.diffMode !== 'to-be';

    let slice: ArchSliceV1 | null = null;
    if (this.provider && this.currentSlice) {
      slice = await this.provider.loadContainer({ generation: this.currentSlice.generation, groupingMode: mode, containerName, signal });
    } else {
      try {
        const res = await this.callIndexWorker('container', { groupingMode: mode, containerName, includeRemoved });
        slice = res.slice;
      } catch {
        slice = this.localIndex?.sliceContainer({ groupingMode: mode, containerName, includeRemoved }) ?? null;
      }
    }
    if (seq !== this.navSeq || !slice) return;
    const committed = await this.commitArchitectureSlice(slice, seq);
    if (committed) this.announce(`Drilled into ${containerName}`);
  }

  async focusNeighborhood(nodeId: string): Promise<void> {
    this.activeNavTarget = { kind: 'neighborhood', nodeId };
    const { seq, signal } = this.beginNavigation();
    const includeRemoved = this.diffMode !== 'to-be';
    let slice: ArchSliceV1 | null = null;
    if (this.provider && this.currentSlice) {
      slice = await this.provider.loadNeighborhood({ generation: this.currentSlice.generation, nodeId, signal });
    } else {
      try {
        const res = await this.callIndexWorker('neighborhood', { nodeId, groupingMode: this.groupingMode, includeRemoved });
        slice = res.slice;
      } catch {
        slice = this.localIndex?.sliceNeighborhood({ nodeId, groupingMode: this.groupingMode, includeRemoved }) ?? null;
      }
    }
    if (seq !== this.navSeq || !slice) return;
    const committed = await this.commitArchitectureSlice(slice, seq);
    if (committed) this.announce('Focused neighborhood');
  }

  async expandBoundaryCursor(nodeId: string, cursor: string): Promise<void> {
    const { seq, signal } = this.beginNavigation();
    let slice: ArchSliceV1 | null = null;
    if (this.provider && this.currentSlice) {
      slice = await this.provider.expandBoundary({ generation: this.currentSlice.generation, nodeId, cursor, pageSize: 15, signal });
    } else if (cursor.startsWith('hub:')) {
      try {
        const res = await this.callIndexWorker('expand-hub', { cursor, pageSize: 15 });
        slice = res.slice;
      } catch {
        slice = this.localIndex?.expandHubBucket(cursor, 15) ?? null;
      }
    }
    if (seq !== this.navSeq || !slice) return;
    const committed = await this.commitArchitectureSlice(slice, seq);
    if (committed) this.announce('Expanded boundary page');
  }

  private async runSearch(query: string): Promise<void> {
    const mySeq = ++this.searchSeq;
    this.searchAbort?.abort();
    this.searchAbort = new AbortController();
    const signal = this.searchAbort.signal;

    let matches: Array<{ id: string; identifier: string; type: string; group?: string | null }> = [];
    try {
      if (this.provider && this.currentSlice) {
        matches = await this.provider.search({ generation: this.currentSlice.generation, query, limit: 12, signal });
      } else {
        try {
          matches = await this.callIndexWorker('search', { query, limit: 12, groupingMode: this.groupingMode });
        } catch {
          matches = this.localIndex?.searchUnits(query, 12, this.groupingMode) ?? [];
        }
      }
    } catch {
      return;
    }

    if (mySeq !== this.searchSeq) return;
    this.searchResultsEl.replaceChildren();
    if (matches.length === 0) {
      this.searchResultsEl.classList.add('hidden');
      return;
    }

    for (const m of matches) {
      const li = h('li');
      const btn = h('button', { type: 'button' });
      btn.append(h('span', {}, m.identifier), h('span', { class: 'search-type' }, m.type));
      btn.addEventListener('click', () => {
        this.invalidateSearch();
        this.searchInputEl.value = '';
        void this.focusNeighborhood(m.id);
      });
      li.appendChild(btn);
      this.searchResultsEl.appendChild(li);
    }
    this.searchResultsEl.classList.remove('hidden');
  }

  // ---------- Atomic Render Dispatcher ----------

  private async renderCommittedView(): Promise<void> {
    if (this.viewMode === 'architecture') {
      if (this.currentSlice) await this.commitArchitectureSlice(this.currentSlice, this.navSeq);
      else await this.loadOverview();
    } else if (this.viewMode === 'flow') {
      this.renderBranchingFlow();
    } else if (this.viewMode === 'sequence') {
      this.renderSequenceView();
    } else if (this.viewMode === 'state') {
      this.renderStateView();
    }
  }

  private async commitArchitectureSlice(slice: ArchSliceV1, expectedSeq: number): Promise<boolean> {
    if (!this.measurer || !this.layoutClient) return false;
    await Promise.all([this.stylesheetReady, document.fonts.ready]);
    if (expectedSeq !== this.navSeq) return false;

    const measured = slice.nodes.map((n) => {
      const sub = this.subtitleFor(n);
      const hasBadge = Boolean(this.badgeFor(n));
      return { id: n.id, ...this.measurer!.measure(truncateText(n.label, 28), truncateText(sub, 30), hasBadge) };
    });

    const layout = await this.layoutClient.layoutSlice(slice, measured);
    if (!layout || expectedSeq !== this.navSeq || this.viewMode !== 'architecture') return false;

    // Atomic commit: slice + layout + reconciled selection + HUD
    this.currentSlice = slice;
    this.currentLayout = layout;
    this.sceneBounds = { width: layout.width, height: layout.height };
    this.syncPressed(this.groupSegEl, 'data-group', slice.groupingMode);

    // Reconcile selection so disappearing nodes never leave every card dimmed or break ARIA tab stop
    if (this.selectedNodeId && !slice.nodes.some((n) => n.id === this.selectedNodeId)) {
      this.selectedNodeId = null;
    }
    this.cancelHoverLeave();
    this.hoveredNodeId = null;
    this.hoveredEdgeId = null;
    this.pinnedEdgeId = null;
    this.hoveredBusId = null;
    this.pinnedBusId = null;

    this.renderArchitectureSvg(slice, layout);
    this.fitToViewport();
    this.syncSceneLod();
    this.renderArchitectureHud(slice, layout);
    this.renderOutline();
    this.renderEditorPanel();
    this.renderExportText();

    const notices: string[] = [];
    if (this.staleBaseWarning) notices.push('Warning: proposal baseGeneration differs from active snapshot.');
    if (slice.truncation.reason) notices.push(slice.truncation.reason);
    this.showNotice(notices.length > 0 ? notices.join(' · ') : null, this.staleBaseWarning);

    this.dispatchEvent(new CustomEvent('canopy:rendered', {
      detail: { view: 'architecture', slice, layout, generation: slice.generation }
    }));
    return true;
  }

  private subtitleFor(n: SliceNode): string {
    if (n.unitCount !== undefined) return `${n.unitCount} ${n.unitCount === 1 ? 'unit' : 'units'}`;
    if (n.identifier && n.identifier !== n.label) return truncateText(n.identifier, 28);
    return n.type;
  }

  private cancelHoverLeave(): void {
    if (this.hoverLeaveTimer) {
      clearTimeout(this.hoverLeaveTimer);
      this.hoverLeaveTimer = null;
    }
  }

  private scheduleHoverLeave(clearFn: () => void): void {
    this.cancelHoverLeave();
    this.hoverLeaveTimer = setTimeout(() => {
      this.hoverLeaveTimer = null;
      clearFn();
      this.applyHighlightClasses();
    }, 75);
  }

  private badgeFor(n: SliceNode): string | null {
    if (n.badges && n.badges.length > 0) return n.badges[0]!;
    if (n.status === 'proposed') return '+ proposed';
    if (n.status === 'removed') return '− removed';
    if (n.status === 'modified') return '~ modified';
    if (n.boundary && n.boundary.omittedNodes > 0) {
      return n.synthetic ? `drill ${n.boundary.omittedNodes} ↵` : `+${n.boundary.omittedNodes} hidden`;
    }
    return null;
  }

  private clearSvgLayers(): void {
    this.lanesG.replaceChildren();
    this.edgesG.replaceChildren();
    this.pulsesG.replaceChildren();
    this.nodesG.replaceChildren();
    this.edgeLabelsG.replaceChildren();
    this.notesG.replaceChildren();
  }

  private drawCardSvg(opts: {
    id: string;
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
    extraClass?: string;
  }): SVGGElement {
    const style = resolveKindStyle(this.presetId, opts.kind);
    const statusCls = opts.status && opts.status !== 'existing' ? ` status-${opts.status}` : '';
    const kindCls = `kind-${opts.kind}`;
    const g = svgEl('g', {
      class: `node-g${opts.extraClass ? ` ${opts.extraClass}` : ''}`,
      'data-node-id': opts.id,
      transform: `translate(${opts.x}, ${opts.y})`
    }) as SVGGElement;

    g.appendChild(svgEl('rect', {
      x: 0, y: 0, width: opts.width, height: opts.height, rx: 8, ry: 8,
      'data-kind': opts.kind,
      class: `card-rect ${kindCls}${statusCls}`
    }));

    g.appendChild(svgEl('rect', {
      x: 9, y: 9, width: 17, height: 17, 'data-kind': opts.kind, class: `chip-bg ${kindCls}${statusCls}`
    }));
    const glyphG = svgEl('g', { transform: 'translate(11.5, 11.5)' });
    glyphG.appendChild(svgEl('path', {
      d: GLYPHS[opts.status === 'proposed' ? 'proposed' : style.glyph] ?? GLYPHS.domain!,
      'data-kind': opts.kind,
      class: `chip-glyph ${kindCls}${statusCls}`
    }));
    g.appendChild(glyphG);

    const maxChars = Math.max(14, Math.floor((opts.width - 18) / 6.7));
    g.appendChild(svgEl('text', { x: 31, y: 20.5, class: 't-eyebrow' }, truncateText(opts.eyebrow, maxChars)));
    g.appendChild(svgEl('text', { x: 10, y: 40, class: 't-title' }, truncateText(opts.title, maxChars)));
    if (opts.sub) {
      g.appendChild(svgEl('text', { x: 10, y: 55, class: 't-sub' }, truncateText(opts.sub, maxChars + 4)));
    }
    if (opts.badge && opts.height >= 72) {
      const bText = truncateText(opts.badge, maxChars + 2);
      const bw = Math.min(opts.width - 20, bText.length * 5.8 + 14);
      const bMod = opts.status === 'proposed' ? ' proposed' : opts.hot ? ' hot' : '';
      g.appendChild(svgEl('rect', { x: 10, y: opts.height - 22, width: bw, height: 15, rx: 4, class: `badge-rect${bMod}` }));
      g.appendChild(svgEl('text', { x: 16, y: opts.height - 11.5, class: `badge-text${bMod}` }, bText));
    }
    return g;
  }

  private renderArchitectureSvg(slice: ArchSliceV1, layout: LayoutResult): void {
    this.clearSvgLayers();

    const sliceNodeMap = new Map(slice.nodes.map((n) => [n.id, n]));
    const sliceEdgeMap = new Map(slice.edges.map((e) => [e.id, e]));

    // 1. Semantic confluent hub bus routing (groups >= 4 identical leaf-to-hub edges into ONE collector spine + ONE arrow + ONE label)
    const edgePolylineMap = new Map(layout.edges.map((e) => [e.id, e.points]));
    const { buses, consumedEdgeIds } = buildConfluentHubBuses(layout.nodes, slice.edges, 4, edgePolylineMap);
    this.activeBuses = buses;
    this.activeBusConsumedCount = consumedEdgeIds.size;

    const visualEdgeCount = slice.edges.length - consumedEdgeIds.size + buses.length;
    this.svgScene.classList.toggle('dense-edges', visualEdgeCount > 10);

    // 2. Collect ALL rendered polylines (bus spines, trunks, stubs + non-bus edges) for wire-aware label placement
    const allPolylines: Array<{ id: string; points: Array<{ x: number; y: number }> }> = [];
    for (const bus of buses) {
      allPolylines.push({
        id: bus.busId,
        points: [
          { x: bus.spine.x, y: bus.spine.y1 },
          { x: bus.spine.x, y: bus.spine.y2 }
        ]
      });
      allPolylines.push({ id: bus.busId, points: bus.trunk });
      for (const stub of bus.stubs) {
        allPolylines.push({ id: stub.edgeId, points: stub.points });
      }
    }
    for (const pe of layout.edges) {
      if (consumedEdgeIds.has(pe.id) || pe.points.length < 2) continue;
      allPolylines.push({ id: pe.id, points: pe.points });
    }

    // 3. Render confluent hub buses (spine + trunk + pickable member stubs + consolidated bus label)
    const busLabelObstacles: Array<{ id: string; x: number; y: number; width: number; height: number }> = [];
    for (const bus of buses) {
      const busLbl = truncateText(bus.label, 22);
      const busLblW = Math.min(132, Math.ceil(busLbl.length * 5.8 + 14));
      const busLblH = 16;

      // Pick a clean vertical slot near the trunk that avoids both cards AND unrelated wires
      const hub = layout.nodes.find((n) => n.id === bus.hubId);
      const lx = bus.labelPos.x;
      let ly = bus.labelPos.y;
      if (hub) {
        const trunkY = bus.trunk[0]!.y;
        const candidateYs = [trunkY - 14, trunkY + 14, trunkY - 26, trunkY + 26];
        const hitsNonBusWire = (cy: number): boolean => {
          const x1 = lx - busLblW / 2 - 2;
          const x2 = lx + busLblW / 2 + 2;
          const y1 = cy - busLblH / 2 - 2;
          const y2 = cy + busLblH / 2 + 2;
          for (const pl of allPolylines) {
            if (pl.id === bus.busId || bus.memberEdgeIds.includes(pl.id)) continue;
            for (let i = 0; i < pl.points.length - 1; i++) {
              const a = pl.points[i]!;
              const b = pl.points[i + 1]!;
              const minX = Math.min(a.x, b.x);
              const maxX = Math.max(a.x, b.x);
              const minY = Math.min(a.y, b.y);
              const maxY = Math.max(a.y, b.y);
              if (maxX >= x1 && minX <= x2 && maxY >= y1 && minY <= y2) return true;
            }
          }
          return false;
        };
        for (const cy of candidateYs) {
          const hitsCard = layout.nodes.some(
            (n) =>
              lx + busLblW / 2 + 4 > n.x &&
              lx - busLblW / 2 - 4 < n.x + n.width &&
              cy + busLblH / 2 + 4 > n.y &&
              cy - busLblH / 2 - 4 < n.y + n.height
          );
          if (!hitsCard && !hitsNonBusWire(cy)) {
            ly = cy;
            break;
          }
        }
      }
      busLabelObstacles.push({
        id: bus.busId,
        x: lx - busLblW / 2,
        y: ly - busLblH / 2,
        width: busLblW,
        height: busLblH
      });

      const onBusEnter = () => {
        this.cancelHoverLeave();
        this.hoveredEdgeId = null;
        this.hoveredBusId = bus.busId;
        this.applyHighlightClasses();
      };
      const onBusLeave = () => {
        this.scheduleHoverLeave(() => {
          if (this.hoveredBusId === bus.busId) this.hoveredBusId = null;
        });
      };
      const onBusClick = (ev: MouseEvent) => {
        ev.stopPropagation();
        if (this.didDrag) { this.didDrag = false; return; }
        this.pinnedEdgeId = null;
        this.pinnedBusId = this.pinnedBusId === bus.busId ? null : bus.busId;
        this.applyHighlightClasses();
      };

      // Shared collector spine + terminal trunk with ONE arrowhead
      const spineD = `M ${bus.spine.x} ${bus.spine.y1} L ${bus.spine.x} ${bus.spine.y2}`;
      const trunkD = bus.trunk.map((pt, i) => `${i === 0 ? 'M' : 'L'} ${pt.x} ${pt.y}`).join(' ');
      const busG = svgEl('g', {
        class: 'edge-g bus-g',
        'data-bus-id': bus.busId,
        'data-hub-id': bus.hubId
      });
      busG.appendChild(svgEl('path', { d: spineD, class: 'edge-halo' }));
      busG.appendChild(svgEl('path', { d: trunkD, class: 'edge-halo' }));
      busG.appendChild(svgEl('path', { d: spineD, class: 'edge-path-hit' }));
      busG.appendChild(svgEl('path', { d: trunkD, class: 'edge-path-hit' }));
      busG.appendChild(svgEl('path', { d: spineD, class: `edge-path${bus.async ? ' async' : ''}` }));
      busG.appendChild(svgEl('path', {
        d: trunkD,
        class: `edge-path bus-trunk${bus.async ? ' async' : ''}`,
        'marker-end': 'url(#canopy-arrow)',
        'data-base-marker': 'url(#canopy-arrow)'
      }));
      busG.addEventListener('mouseenter', onBusEnter);
      busG.addEventListener('mouseleave', onBusLeave);
      busG.addEventListener('click', onBusClick);
      this.edgesG.appendChild(busG);

      // Individual pickable member stubs + subtle junction dots
      for (const stub of bus.stubs) {
        const se = sliceEdgeMap.get(stub.edgeId);
        if (!se) continue;
        const stubD = stub.points.map((pt, i) => `${i === 0 ? 'M' : 'L'} ${pt.x} ${pt.y}`).join(' ');
        const sg = svgEl('g', {
          class: 'edge-g bus-stub-g',
          'data-edge-id': se.id,
          'data-bus-id': bus.busId,
          'data-source': se.source,
          'data-target': se.target
        });
        sg.appendChild(svgEl('path', { d: stubD, class: 'edge-halo' }));
        sg.appendChild(svgEl('path', { d: stubD, class: 'edge-path-hit' }));
        sg.appendChild(svgEl('path', { d: stubD, class: `edge-path${se.async ? ' async' : ''}` }));
        sg.appendChild(svgEl('circle', { cx: stub.junction.x, cy: stub.junction.y, r: 2.6, class: 'bus-junction' }));

        sg.addEventListener('mouseenter', () => {
          this.cancelHoverLeave();
          this.hoveredBusId = null;
          this.hoveredEdgeId = se.id;
          this.applyHighlightClasses();
        });
        sg.addEventListener('mouseleave', () => {
          this.scheduleHoverLeave(() => {
            if (this.hoveredEdgeId === se.id) this.hoveredEdgeId = null;
          });
        });
        sg.addEventListener('click', (ev) => {
          ev.stopPropagation();
          if (this.didDrag) { this.didDrag = false; return; }
          this.pinnedBusId = null;
          this.pinnedEdgeId = this.pinnedEdgeId === se.id ? null : se.id;
          this.applyHighlightClasses();
        });
        this.edgesG.appendChild(sg);
      }

      // Single consolidated bus label pill (e.g. `reference ×12`)
      const blg = svgEl('g', {
        class: 'edge-lbl-g bus-lbl',
        'data-bus-id': bus.busId,
        'data-hub-id': bus.hubId
      });
      blg.appendChild(svgEl('rect', { x: lx - busLblW / 2, y: ly - 8, width: busLblW, height: 15, rx: 4, class: 'edge-lbl-bg' }));
      blg.appendChild(svgEl('text', { x: lx, y: ly + 3, 'text-anchor': 'middle', class: 'edge-lbl-txt' }, busLbl));
      blg.addEventListener('mouseenter', onBusEnter);
      blg.addEventListener('mouseleave', onBusLeave);
      blg.addEventListener('click', onBusClick);
      this.edgeLabelsG.appendChild(blg);
    }

    // 4. Deterministic wire-aware, zero-overlap label placement for remaining non-bus edges
    const labelableEdges: Array<{
      id: string;
      source: string;
      target: string;
      points: Array<{ x: number; y: number }>;
      labelWidth: number;
      labelHeight: number;
      priority: number;
    }> = [];
    const edgeLabelText = new Map<string, string>();
    for (const pe of layout.edges) {
      if (consumedEdgeIds.has(pe.id)) continue;
      const se = sliceEdgeMap.get(pe.id);
      if (!se || !se.label || pe.points.length < 2) continue;
      const lbl = truncateText(se.label, 20);
      edgeLabelText.set(se.id, lbl);
      labelableEdges.push({
        id: se.id,
        source: se.source,
        target: se.target,
        points: pe.points,
        labelWidth: Math.min(118, Math.ceil(lbl.length * 5.8 + 12)),
        labelHeight: 16,
        priority: se.status === 'proposed' || se.status === 'removed' ? 0 : 10
      });
    }
    const placedLabels = placeEdgeLabelsDeterministically(
      [...layout.nodes, ...busLabelObstacles],
      labelableEdges,
      allPolylines
    );

    // 5. Render non-bus edges with circuit-style crossing halos, non-scaling hit strokes, and hover/pin links
    for (const pe of layout.edges) {
      if (consumedEdgeIds.has(pe.id)) continue;
      const se = sliceEdgeMap.get(pe.id);
      if (!se || pe.points.length < 2) continue;

      const g = svgEl('g', {
        class: 'edge-g',
        'data-edge-id': se.id,
        'data-source': se.source,
        'data-target': se.target
      });
      const d = pe.points.map((pt, i) => `${i === 0 ? 'M' : 'L'} ${pt.x} ${pt.y}`).join(' ');
      const statusCls = se.status && se.status !== 'existing' ? ` status-${se.status}` : '';
      const marker = se.status === 'proposed'
        ? 'url(#canopy-arrow-add)'
        : se.status === 'removed'
          ? 'url(#canopy-arrow-del)'
          : 'url(#canopy-arrow)';

      g.appendChild(svgEl('path', { d, class: 'edge-halo' }));
      g.appendChild(svgEl('path', { d, class: 'edge-path-hit' }));
      g.appendChild(svgEl('path', {
        d,
        class: `edge-path${se.async ? ' async' : ''}${statusCls}`,
        'marker-end': marker,
        'data-base-marker': marker
      }));

      const onEdgeEnter = () => {
        this.cancelHoverLeave();
        this.hoveredBusId = null;
        this.hoveredEdgeId = se.id;
        this.applyHighlightClasses();
      };
      const onEdgeLeave = () => {
        this.scheduleHoverLeave(() => {
          if (this.hoveredEdgeId === se.id) this.hoveredEdgeId = null;
        });
      };
      const onEdgeClick = (ev: MouseEvent) => {
        ev.stopPropagation();
        if (this.didDrag) { this.didDrag = false; return; }
        this.pinnedBusId = null;
        this.pinnedEdgeId = this.pinnedEdgeId === se.id ? null : se.id;
        this.applyHighlightClasses();
      };
      g.addEventListener('mouseenter', onEdgeEnter);
      g.addEventListener('mouseleave', onEdgeLeave);
      g.addEventListener('click', onEdgeClick);

      const lbl = edgeLabelText.get(se.id);
      const pos = placedLabels.get(se.id);
      if (lbl && pos) {
        const lg = svgEl('g', {
          class: `edge-lbl-g${pos.visible ? '' : ' suppressed'}${statusCls}`,
          'data-edge-id': se.id,
          'data-source': se.source,
          'data-target': se.target
        });
        lg.appendChild(svgEl('rect', { x: pos.x - pos.width / 2, y: pos.y - 8, width: pos.width, height: 15, rx: 4, class: 'edge-lbl-bg' }));
        lg.appendChild(svgEl('text', { x: pos.x, y: pos.y + 3, 'text-anchor': 'middle', class: 'edge-lbl-txt' }, lbl));
        lg.addEventListener('mouseenter', onEdgeEnter);
        lg.addEventListener('mouseleave', onEdgeLeave);
        lg.addEventListener('click', onEdgeClick);
        this.edgeLabelsG.appendChild(lg);
      }
      this.edgesG.appendChild(g);
    }

    for (const pn of layout.nodes) {
      const sn = sliceNodeMap.get(pn.id);
      if (!sn) continue;
      const style = resolveKindStyle(this.presetId, sn.kind);
      const eyebrow = sn.status === 'proposed' ? `+ ${style.label}` : sn.status === 'removed' ? `− ${style.label}` : style.label;
      const g = this.drawCardSvg({
        id: sn.id,
        x: pn.x,
        y: pn.y,
        width: pn.width,
        height: pn.height,
        kind: sn.kind,
        eyebrow,
        title: sn.label,
        sub: this.subtitleFor(sn),
        badge: this.badgeFor(sn),
        status: sn.status,
        hot: sn.hot,
        extraClass: this.selectedNodeId === sn.id ? 'selected' : ''
      });

      g.addEventListener('mouseenter', () => {
        this.cancelHoverLeave();
        this.hoveredNodeId = sn.id;
        this.applyHighlightClasses();
      });
      g.addEventListener('mouseleave', () => {
        this.hoveredNodeId = null;
        this.applyHighlightClasses();
      });
      g.addEventListener('click', () => {
        if (this.didDrag) { this.didDrag = false; return; }
        this.pinnedEdgeId = null;
        this.pinnedBusId = null;
        this.handleNodeActivation(sn);
      });
      this.nodesG.appendChild(g);
    }

    this.applyHighlightClasses();
  }

  // ---------- v1.1 Branching Flow / Lanes View ----------

  private getEvaluatedFlow(): EvaluatedFlow | null {
    const graph = this.appliedGraph ?? this.baseGraph;
    const flow = graph?.flows?.[this.activeFlowIndex];
    if (!flow) return null;
    return evaluateFlow(flow, this.activeScenarioId);
  }

  private renderBranchingFlow(shouldFit = true): void {
    const graph = this.appliedGraph ?? this.baseGraph;
    const evaluated = this.getEvaluatedFlow();
    if (!graph || !evaluated) return;

    this.clearSvgLayers();
    this.svgScene.classList.remove('dense-edges');
    this.svgScene.removeAttribute('data-lod');
    const layout = layoutFlowLanes(evaluated, graph);
    this.sceneBounds = { width: layout.width, height: layout.height };

    if (this.activeWaveIndex >= evaluated.waves.length) {
      this.activeWaveIndex = Math.max(0, evaluated.waves.length - 1);
    }

    // Draw vertical layer swimlanes (explicitly label async lanes as detached / unordered)
    for (const lane of layout.lanes) {
      this.lanesG.appendChild(svgEl('rect', { x: lane.x, y: lane.y, width: lane.width, height: lane.height, rx: 6, class: 'lane-bg' }));
      this.lanesG.appendChild(svgEl('text', { x: lane.x + lane.width / 2, y: lane.y + 18, 'text-anchor': 'middle', class: 't-eyebrow' }, lane.title));
      if (lane.title === 'ASYNC JOBS') {
        this.lanesG.appendChild(svgEl('text', { x: lane.x + lane.width / 2, y: lane.y + 31, 'text-anchor': 'middle', class: 't-lane-sub' }, 'DETACHED · ANY ORDER'));
      }
    }

    // Compute per-node & per-edge wave status (100% readable while paused!)
    const activeNodes = new Set<string>();
    const visitedNodes = new Set<string>();
    const skippedNodes = new Set<string>();

    for (const e of layout.edges) {
      const isSkipped = evaluated.skippedSpanIds.has(e.spanId);
      const isActive = !isSkipped && e.waveIndex === this.activeWaveIndex;
      const isVisited = !isSkipped && e.waveIndex < this.activeWaveIndex;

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
        class: `edge-g${isSkipped ? ' flow-skipped' : (!isActive && !isVisited ? ' dimmed' : '')}`
      });
      const d = e.points.map((pt, i) => `${i === 0 ? 'M' : 'L'} ${pt.x} ${pt.y}`).join(' ');
      const stateCls = isActive ? ' flow-active' : isVisited ? ' flow-visited' : '';
      const marker = isActive || isVisited ? 'url(#canopy-arrow-info)' : 'url(#canopy-arrow)';

      g.appendChild(svgEl('path', {
        id: `flow-path-${e.spanId}`,
        d,
        class: `edge-path${e.async ? ' async' : ''}${stateCls}`,
        'marker-end': marker
      }));

      if (e.label) {
        const lbl = truncateText(e.condition ? `${e.label} [${e.condition}]` : e.label, 24);
        const lw = Math.min(144, lbl.length * 5.6 + 12);
        const lg = svgEl('g', {
          class: `edge-lbl-g${isSkipped ? ' flow-skipped' : (!isActive && !isVisited ? ' dimmed' : '')}`
        });
        lg.appendChild(svgEl('rect', { x: e.labelPos.x - lw / 2, y: e.labelPos.y - 8, width: lw, height: 15, rx: 4, class: 'edge-lbl-bg' }));
        lg.appendChild(svgEl('text', { x: e.labelPos.x, y: e.labelPos.y + 3, 'text-anchor': 'middle', class: 'edge-lbl-txt' }, lbl));
        this.edgeLabelsG.appendChild(lg);
      }
      this.edgesG.appendChild(g);
    }

    for (const n of layout.nodes) {
      const isActive = activeNodes.has(n.id);
      const isVisited = visitedNodes.has(n.id) && !isActive;
      const isSkipped = skippedNodes.has(n.id) && !isActive && !isVisited;
      const extraClass = isActive ? 'flow-active' : isVisited ? 'flow-visited' : isSkipped ? 'flow-skipped' : 'dimmed';
      const statusBadge = isSkipped ? 'skipped' : isActive ? 'active' : isVisited ? '✓ reached' : 'pending';
      const style = resolveKindStyle(this.presetId, n.kind);
      const g = this.drawCardSvg({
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
        if (this.didDrag) { this.didDrag = false; return; }
        this.inspectUnitFromView(n.id, 'flow');
      });
      this.nodesG.appendChild(g);
    }

    // Explicit FORK badges so splits are unmistakable even while paused
    for (const fk of layout.forks) {
      if (fk.waveIndex > this.activeWaveIndex) continue;
      const fg = svgEl('g', { transform: `translate(${fk.x - 28}, ${fk.y - 9})` });
      fg.appendChild(svgEl('rect', { x: 0, y: 0, width: 56, height: 17, rx: 4, class: 'fork-badge' }));
      fg.appendChild(svgEl('text', { x: 28, y: 11.5, 'text-anchor': 'middle', class: 'fork-text' }, fk.branchCount > 1 ? `FORK ×${fk.branchCount}` : '1 PATH'));
      this.notesG.appendChild(fg);
    }

    if (shouldFit) this.fitToViewport();

    // Compact HUD provenance (clean uniform separator spacing)
    const kindLabel = evaluated.flow.kind === 'trace' ? 'Trace' : 'Scenario';
    const evKinds = [...new Set(evaluated.flow.spans.map((s) => s.evidence))].join(' · ');
    this.crumbEl.replaceChildren(
      h('strong', {}, `${kindLabel}: ${evaluated.flow.title}`),
      h('span', { class: 'hud-sep' }, '·'),
      h('span', { class: 'hud-chunk' }, `${evaluated.scenarioLabel} (${evKinds})`)
    );
    const curWave = evaluated.waves[this.activeWaveIndex];
    const hasAsyncWave = Boolean(curWave?.spans.some((s) => s.kind === 'enqueue' || s.kind === 'consume' || (s.links && s.links.length > 0)));
    const waveChunk = h('span', { class: 'hud-chunk' });
    waveChunk.append(h('span', {}, 'Wave'), h('strong', {}, `${this.activeWaveIndex + 1}/${evaluated.waves.length}`));
    this.statsEl.replaceChildren(
      waveChunk,
      ...(curWave ? [
        h('span', { class: 'hud-sep' }, '·'),
        h('span', { class: 'hud-chunk' }, `${curWave.label}${hasAsyncWave ? ' (async)' : ''}`)
      ] : [])
    );

    // Step wave buttons (preserve user's zoom/pan!)
    this.stepDotsEl.replaceChildren();
    evaluated.waves.forEach((w, idx) => {
      const b = h('button', {
        type: 'button',
        class: `step-dot${idx < this.activeWaveIndex ? ' done' : ''}`,
        title: w.label
      }, String(idx + 1));
      if (idx === this.activeWaveIndex) b.setAttribute('aria-current', 'step');
      b.addEventListener('click', () => {
        this.flowPlaying = false;
        this.playBtnEl.textContent = idx === evaluated.waves.length - 1 ? 'Replay' : 'Play';
        this.stopFlowLoop();
        this.activeWaveIndex = idx;
        this.renderBranchingFlow(false);
        this.announce(`Wave ${idx + 1} of ${evaluated.waves.length}: ${w.label}`);
      });
      this.stepDotsEl.appendChild(b);
    });

    // Scenario selector chips (preserve user's zoom/pan!)
    this.scenarioWrapEl.replaceChildren(h('span', { class: 'search-type' }, 'Scenario:'));
    const allChip = h('button', { type: 'button', class: 'btn', 'aria-pressed': String(this.activeScenarioId === null) }, 'All possible');
    allChip.addEventListener('click', () => { this.activeScenarioId = null; this.renderBranchingFlow(false); });
    this.scenarioWrapEl.appendChild(allChip);
    for (const sc of evaluated.flow.scenarios ?? []) {
      const chip = h('button', { type: 'button', class: 'btn', 'aria-pressed': String(this.activeScenarioId === sc.id) }, sc.label);
      chip.addEventListener('click', () => { this.activeScenarioId = sc.id; this.renderBranchingFlow(false); });
      this.scenarioWrapEl.appendChild(chip);
    }

    this.showNotice(null);
    this.renderOutline();
    this.renderExportText();
  }

  private toggleFlowPlay(): void {
    const evaluated = this.getEvaluatedFlow();
    if (!this.flowPlaying && evaluated && this.activeWaveIndex >= evaluated.waves.length - 1) {
      // Restart cleanly from Wave 1 on Replay without resetting user's zoom!
      this.activeWaveIndex = 0;
      this.renderBranchingFlow(false);
    }
    this.flowPlaying = !this.flowPlaying;
    this.playBtnEl.textContent = this.flowPlaying ? 'Pause' : 'Play';
    if (this.flowPlaying) {
      this.lastWaveTick = performance.now();
      this.startFlowLoop();
    } else {
      this.stopFlowLoop();
    }
  }

  private startFlowLoop(): void {
    if (this.flowRafId !== null) return;
    const REST_MS = 680;
    // Constant-cruise easing: smooth 15% ramp-in, steady middle speed (no 2x midpoint spike!), smooth 15% ramp-out
    const smoothCruise = (t: number): number => {
      const ramp = 0.15;
      const denom = 1 - ramp;
      if (t < ramp) return (0.5 * t * t) / (ramp * denom);
      if (t > 1 - ramp) {
        const u = 1 - t;
        return 1 - (0.5 * u * u) / (ramp * denom);
      }
      return (t - ramp * 0.5) / denom;
    };

    const measureWaveTravelMs = (evaluated: EvaluatedFlow): number => {
      const curWave = evaluated.waves[this.activeWaveIndex];
      if (!curWave) return 1200;
      let maxLen = 0;
      for (const sp of curWave.spans) {
        if (evaluated.skippedSpanIds.has(sp.id)) continue;
        const p = this.edgesG.querySelector<SVGPathElement>(`#flow-path-${CSS.escape(sp.id)}`);
        if (!p) continue;
        try {
          const len = p.getTotalLength();
          if (len > maxLen) maxLen = len;
        } catch {}
      }
      // Proportional to path length (bounded cleanly between 1.15s and 3.1s) so long bypass edges glide smoothly
      return Math.max(1150, Math.min(3100, Math.round(720 + maxLen * 1.65)));
    };

    const step = (now: number) => {
      if (!this.flowPlaying || this.viewMode !== 'flow') {
        this.flowRafId = null;
        return;
      }
      const evaluated = this.getEvaluatedFlow();
      if (!evaluated || evaluated.waves.length === 0) return;

      let travelMs = measureWaveTravelMs(evaluated);
      const waveMs = travelMs + REST_MS;
      const elapsed = now - this.lastWaveTick;
      if (elapsed >= waveMs) {
        if (this.activeWaveIndex >= evaluated.waves.length - 1) {
          if (this.flowLoop) {
            this.activeWaveIndex = 0;
            this.lastWaveTick = now;
            this.renderBranchingFlow(false);
            travelMs = measureWaveTravelMs(evaluated);
          } else {
            // Single calm playthrough: stop cleanly at the final wave unless Loop is enabled
            this.flowPlaying = false;
            this.playBtnEl.textContent = 'Replay';
            this.pulsesG.replaceChildren();
            this.flowRafId = null;
            return;
          }
        } else {
          this.activeWaveIndex++;
          this.lastWaveTick = now;
          // Preserve camera zoom/pan & do not flood aria-live
          this.renderBranchingFlow(false);
          travelMs = measureWaveTravelMs(evaluated);
        }
      }

      // Single visible halo+core pulse per edge per wave (0 -> 1 ONCE at steady perceptual speed, then rests)
      const waveElapsed = now - this.lastWaveTick;
      const rawProgress = Math.min(1, waveElapsed / travelMs);
      this.pulsesG.replaceChildren();

      if (rawProgress < 1) {
        const eased = smoothCruise(rawProgress);
        const fade = rawProgress < 0.1 ? rawProgress / 0.1 : rawProgress > 0.88 ? (1 - rawProgress) / 0.12 : 1;
        const curWave = evaluated.waves[this.activeWaveIndex];
        if (curWave) {
          for (let idx = 0; idx < curWave.spans.length; idx++) {
            const sp = curWave.spans[idx]!;
            if (evaluated.skippedSpanIds.has(sp.id)) continue;
            const p = this.edgesG.querySelector<SVGPathElement>(`#flow-path-${CSS.escape(sp.id)}`);
            if (!p) continue;
            try {
              const len = p.getTotalLength();
              const pt = p.getPointAtLength(eased * len);
              const branchCls = idx > 0 ? ' branch-b' : '';
              this.pulsesG.appendChild(svgEl('circle', {
                cx: pt.x.toFixed(1),
                cy: pt.y.toFixed(1),
                r: 8.5,
                opacity: fade.toFixed(2),
                class: `pulse-halo${branchCls}`
              }));
              this.pulsesG.appendChild(svgEl('circle', {
                cx: pt.x.toFixed(1),
                cy: pt.y.toFixed(1),
                r: 4.8,
                opacity: fade.toFixed(2),
                class: `pulse-dot${branchCls}`
              }));
            } catch {}
          }
        }
      }

      this.flowRafId = requestAnimationFrame(step);
    };
    this.flowRafId = requestAnimationFrame(step);
  }

  private stopFlowLoop(): void {
    if (this.flowRafId !== null) {
      cancelAnimationFrame(this.flowRafId);
      this.flowRafId = null;
    }
    this.pulsesG?.replaceChildren();
  }

  // ---------- v1.1 Sequence View ----------

  private renderSequenceView(): void {
    const graph = this.appliedGraph ?? this.baseGraph;
    const evaluated = this.getEvaluatedFlow();
    if (!graph || !evaluated) return;

    this.clearSvgLayers();
    this.svgScene.classList.remove('dense-edges');
    this.svgScene.removeAttribute('data-lod');
    const seq = layoutFlowSequence(evaluated, graph);
    this.sceneBounds = { width: seq.width, height: seq.height };

    for (const a of seq.actors) {
      this.lanesG.appendChild(svgEl('line', { x1: a.x, y1: a.topY + 54, x2: a.x, y2: a.bottomY, class: 'lifeline' }));
      const card = this.drawCardSvg({
        id: a.id, x: a.x - a.width / 2, y: a.topY, width: a.width, height: 54, kind: a.kind, eyebrow: a.kind, title: a.label
      });
      card.appendChild(svgEl('title', {}, `Click to inspect ${a.label}`));
      card.addEventListener('click', () => {
        if (this.didDrag) { this.didDrag = false; return; }
        this.inspectUnitFromView(a.id, 'sequence');
      });
      this.nodesG.appendChild(card);
    }

    for (const m of seq.messages) {
      const g = svgEl('g', { class: `edge-g${m.skipped ? ' flow-skipped' : ''}` });
      const d = m.fromX === m.toX
        ? `M ${m.fromX} ${m.y - 8} L ${m.fromX + 34} ${m.y - 8} L ${m.fromX + 34} ${m.y + 10} L ${m.fromX + 2} ${m.y + 10}`
        : `M ${m.fromX} ${m.y} L ${m.toX} ${m.y}`;
      g.appendChild(svgEl('path', {
        d,
        class: `edge-path${m.async ? ' async' : ''}${m.skipped ? '' : ' flow-visited'}`,
        'marker-end': m.skipped ? 'url(#canopy-arrow)' : 'url(#canopy-arrow-info)'
      }));

      const tags = [m.condition ? `[${m.condition}]` : '', m.repeat ?? ''].filter(Boolean).join(' ');
      const text = `${m.seq}. ${m.label}${tags ? ` ${tags}` : ''}`;
      const lx = m.fromX === m.toX ? m.fromX + 95 : Math.round((m.fromX + m.toX) / 2);
      const lw = Math.min(200, text.length * 5.7 + 14);
      const lg = svgEl('g', { class: 'edge-lbl-g' });
      lg.appendChild(svgEl('rect', { x: lx - lw / 2, y: m.y - 20, width: lw, height: 15, rx: 4, class: 'edge-lbl-bg' }));
      lg.appendChild(svgEl('text', { x: lx, y: m.y - 9, 'text-anchor': 'middle', class: 'edge-lbl-txt' }, truncateText(text, 34)));
      g.appendChild(lg);
      this.edgesG.appendChild(g);
    }

    this.fitToViewport();
    this.crumbEl.replaceChildren(h('strong', {}, `Sequence: ${evaluated.flow.title}`));
    const cAct = h('span', { class: 'hud-chunk' });
    cAct.append(h('strong', {}, String(seq.actors.length)), h('span', {}, 'actors'));
    const cSpans = h('span', { class: 'hud-chunk' });
    cSpans.append(h('strong', {}, String(seq.messages.length)), h('span', {}, 'spans'));
    this.statsEl.replaceChildren(cAct, h('span', { class: 'hud-sep' }, '·'), cSpans);
    this.showNotice(null);
    this.renderOutline();
    this.renderExportText();
  }

  // ---------- v1.1 State Machine View ----------

  private renderStateView(): void {
    const graph = this.appliedGraph ?? this.baseGraph;
    const sm = graph?.states?.[this.activeStateIndex];
    if (!graph || !sm) return;

    this.clearSvgLayers();
    this.svgScene.classList.remove('dense-edges');
    this.svgScene.removeAttribute('data-lod');
    const st = layoutStateMachine(sm, graph);
    this.sceneBounds = { width: st.width, height: st.height };

    for (const tr of st.transitions) {
      const g = svgEl('g', { class: 'edge-g' });
      const d = tr.points.map((pt, i) => `${i === 0 ? 'M' : 'L'} ${pt.x} ${pt.y}`).join(' ');
      g.appendChild(svgEl('path', { d, class: 'edge-path flow-visited', 'marker-end': 'url(#canopy-arrow-info)' }));
      const lbl = truncateText(`${tr.event} ${tr.guardText} ${tr.sideEffectText}`.trim(), 28);
      const lw = Math.min(165, lbl.length * 5.7 + 12);
      const lg = svgEl('g', { class: 'edge-lbl-g' });
      lg.appendChild(svgEl('rect', { x: tr.labelPos.x - lw / 2, y: tr.labelPos.y - 8, width: lw, height: 15, rx: 4, class: 'edge-lbl-bg' }));
      lg.appendChild(svgEl('text', { x: tr.labelPos.x, y: tr.labelPos.y + 3, 'text-anchor': 'middle', class: 'edge-lbl-txt' }, lbl));
      this.edgeLabelsG.appendChild(lg);
      this.edgesG.appendChild(g);
    }

    for (const s of st.states) {
      this.nodesG.appendChild(this.drawCardSvg({
        id: s.id,
        x: s.x,
        y: s.y,
        width: s.width,
        height: s.height,
        kind: s.isInitial ? 'controller' : 'model',
        eyebrow: s.isInitial ? 'INITIAL STATE' : 'STATE',
        title: s.label,
        sub: `${st.ownerLabel}.${st.field}`
      }));
    }

    this.fitToViewport();
    this.crumbEl.replaceChildren(h('strong', {}, `State: ${st.ownerLabel}.${st.field}`));
    this.statsEl.replaceChildren(h('strong', {}, String(st.states.length)), h('span', {}, ' states · '), h('strong', {}, String(st.transitions.length)), h('span', {}, ' transitions'));
    this.showNotice(st.transitionsKnown ? null : 'Enum values listed — transition edges are unknown from static analysis.');
    this.renderOutline();
    this.renderExportText();
  }

  // ---------- Interactions, HUD, Outline & Export ----------

  private handleNodeActivation(sn: SliceNode): void {
    if (sn.boundary?.cursor) {
      const container = decodeContainerCursor(sn.boundary.cursor);
      if (container) {
        void this.drillIntoContainer(container.containerName);
        return;
      }
      if (sn.boundary.cursor.startsWith('hub:') || sn.boundary.cursor.startsWith('woods-map:boundary:')) {
        void this.expandBoundaryCursor(sn.id, sn.boundary.cursor);
        return;
      }
    }
    if (this.selectedNodeId === sn.id && !sn.synthetic && !this.showEditor) {
      void this.focusNeighborhood(sn.id);
      return;
    }
    this.selectedNodeId = sn.id;
    this.applyHighlightClasses();
    this.renderOutline();
    this.renderEditorBody();
    this.announce(`Selected ${sn.label}`);
  }

  private inspectUnitFromView(nodeId: string, sourceView: ActiveViewMode): void {
    const graph = this.appliedGraph ?? this.baseGraph;
    const node = graph?.nodes.find((n) => n.id === nodeId);
    const ev = new CustomEvent('canopy:node-activate', {
      detail: {
        nodeId,
        identifier: node?.identifier ?? nodeId,
        type: node?.type ?? 'unit',
        view: sourceView
      },
      bubbles: true,
      composed: true,
      cancelable: true
    });
    if (!this.dispatchEvent(ev)) return; // Host app (e.g. woods-map) intercepted activation
    this.viewMode = 'architecture';
    this.syncPressed(this.viewSegEl, 'data-view', 'architecture');
    this.syncToolbarForView();
    this.stopFlowLoop();
    this.selectedNodeId = nodeId;
    void this.focusNeighborhood(nodeId);
  }

  private applyHighlightClasses(): void {
    const edgeFocusId = this.hoveredEdgeId ?? this.pinnedEdgeId;
    const focusedEdge = edgeFocusId && this.currentSlice
      ? this.currentSlice.edges.find((e) => e.id === edgeFocusId) ?? null
      : null;

    const busMap = new Map(this.activeBuses.map((b) => [b.busId, b]));
    const focusedEdgeBus = focusedEdge
      ? this.activeBuses.find((b) => b.memberEdgeIds.includes(focusedEdge.id)) ?? null
      : null;

    const busFocusId = focusedEdge ? null : (this.hoveredBusId ?? this.pinnedBusId);
    const focusedBus = busFocusId ? busMap.get(busFocusId) ?? null : null;

    const focus = (focusedEdge || focusedBus) ? null : (this.hoveredNodeId ?? this.selectedNodeId);
    const connected = new Set<string>();
    if (focusedEdge) {
      connected.add(focusedEdge.source);
      connected.add(focusedEdge.target);
    } else if (focusedBus) {
      connected.add(focusedBus.hubId);
      for (const nid of focusedBus.memberNodeIds) connected.add(nid);
    } else if (focus && this.currentSlice) {
      connected.add(focus);
      for (const e of this.currentSlice.edges) {
        if (e.source === focus || e.target === focus) {
          connected.add(e.source);
          connected.add(e.target);
        }
      }
    }

    const hasAnyFocus = Boolean(focusedEdge || focusedBus || focus);
    for (const g of this.nodesG.querySelectorAll<SVGGElement>('.node-g')) {
      const id = g.dataset.nodeId!;
      g.classList.toggle('selected', id === this.selectedNodeId);
      g.classList.toggle('dimmed', Boolean(hasAnyFocus && !connected.has(id)));
    }

    const highlightedEdges: SVGGElement[] = [];
    for (const g of this.edgesG.querySelectorAll<SVGGElement>('.edge-g')) {
      const eid = g.dataset.edgeId;
      const bid = g.dataset.busId;
      let isConn = true;
      if (hasAnyFocus) {
        if (bid && !eid) {
          // Shared bus trunk/spine
          const bus = busMap.get(bid);
          isConn = Boolean(
            (focusedBus && bid === focusedBus.busId) ||
            (focusedEdgeBus && bid === focusedEdgeBus.busId) ||
            (focus && bus && (bus.hubId === focus || bus.memberNodeIds.includes(focus)))
          );
        } else if (focusedEdge) {
          isConn = eid === focusedEdge.id;
        } else if (focusedBus) {
          isConn = bid === focusedBus.busId;
        } else if (focus) {
          isConn = g.dataset.source === focus || g.dataset.target === focus;
        }
      }

      const active = Boolean(hasAnyFocus && isConn);
      g.classList.toggle('dimmed', Boolean(hasAnyFocus && !isConn));
      g.classList.toggle('highlighted', active);
      for (const path of g.querySelectorAll<SVGPathElement>('.edge-path')) {
        path.classList.toggle('highlighted', active);
        const baseMarker = path.getAttribute('data-base-marker');
        if (baseMarker) {
          path.setAttribute('marker-end', active && baseMarker === 'url(#canopy-arrow)' ? 'url(#canopy-arrow-hi)' : baseMarker);
        }
      }
      if (active) highlightedEdges.push(g);
    }
    // Paint highlighted wires on top of dimmed wires so crossing halos never cut active edges
    for (const g of highlightedEdges) this.edgesG.appendChild(g);

    const highlightedLabels: SVGGElement[] = [];
    for (const lg of this.edgeLabelsG.querySelectorAll<SVGGElement>('.edge-lbl-g')) {
      const eid = lg.dataset.edgeId;
      const bid = lg.dataset.busId;
      let isDirect = false;
      let isConn = true;

      if (bid) {
        const bus = busMap.get(bid);
        isDirect = Boolean(focusedBus && bid === focusedBus.busId);
        isConn = focusedBus
          ? isDirect
          : focusedEdgeBus
            ? bid === focusedEdgeBus.busId
            : (!focus || Boolean(bus && (bus.hubId === focus || bus.memberNodeIds.includes(focus))));
      } else {
        isDirect = Boolean(focusedEdge && eid === focusedEdge.id);
        isConn = focusedEdge
          ? isDirect
          : focusedBus
            ? false
            : (!focus || lg.dataset.source === focus || lg.dataset.target === focus);
      }

      const active = Boolean(hasAnyFocus && isConn);
      lg.classList.toggle('dimmed', Boolean(hasAnyFocus && !isConn));
      lg.classList.toggle('highlighted', active);
      lg.classList.toggle('edge-direct', isDirect);
      if (active) highlightedLabels.push(lg);
    }
    for (const lg of highlightedLabels) this.edgeLabelsG.appendChild(lg);
  }

  private formatScopeLabel(slice: ArchSliceV1): string {
    if (slice.scopeContainerId) {
      const match = /^syn:grp:[^:]+:(.+)$/.exec(slice.scopeContainerId);
      return match ? match[1]! : slice.scopeContainerId;
    }
    if (slice.focusNodeId) {
      return this.appliedGraph?.nodes.find((n) => n.id === slice.focusNodeId)?.label ?? slice.viewKind;
    }
    return slice.viewKind;
  }

  private renderArchitectureHud(slice: ArchSliceV1, layout: LayoutResult): void {
    if (slice.viewKind === 'overview') {
      this.crumbEl.replaceChildren(h('strong', {}, `Overview (${slice.groupingMode})`));
    } else {
      const backBtn = h('button', { type: 'button' }, '← Overview');
      backBtn.addEventListener('click', () => void this.loadOverview());
      const scopeLabel = this.formatScopeLabel(slice);
      this.crumbEl.replaceChildren(backBtn, h('span', { class: 'hud-sep' }, '·'), h('strong', {}, scopeLabel));
      if (slice.nextCursor && slice.focusNodeId) {
        const nextBtn = h('button', { type: 'button' }, 'Next page →');
        const focusId = slice.focusNodeId;
        const cursor = slice.nextCursor;
        nextBtn.addEventListener('click', () => void this.expandBoundaryCursor(focusId, cursor));
        this.crumbEl.append(h('span', { class: 'hud-sep' }, '·'), nextBtn);
      }
    }

    const t = slice.truncation;
    const cUnits = h('span', { class: 'hud-chunk' });
    cUnits.append(h('strong', {}, t.totalUnits.toLocaleString()), h('span', {}, 'units'));
    const cCards = h('span', { class: 'hud-chunk' });
    cCards.append(h('strong', {}, String(t.visibleNodes)), h('span', {}, 'cards'));
    const cEdges = h('span', { class: 'hud-chunk' });
    cEdges.append(h('strong', {}, String(t.visibleEdges)), h('span', {}, 'edges'));
    const cEngine = h('span', { class: 'hud-chunk' }, `${layout.engine} (${layout.layoutMs}ms)`);
    this.statsEl.replaceChildren(
      cUnits,
      h('span', { class: 'hud-sep' }, '→'),
      cCards,
      h('span', { class: 'hud-sep' }, '·'),
      cEdges,
      h('span', { class: 'hud-sep' }, '·'),
      cEngine
    );
  }

  private renderOutline(): void {
    const prevFocusId = (this.root.activeElement as HTMLElement | null)?.dataset?.treeId ?? null;
    this.treeListEl.replaceChildren();
    this.relListEl.replaceChildren();

    // Synced Outline for v1.1 Flow / Sequence views
    if (this.viewMode === 'flow' || this.viewMode === 'sequence') {
      const evaluated = this.getEvaluatedFlow();
      const graph = this.appliedGraph ?? this.baseGraph;
      if (!evaluated || !graph) return;

      this.outlineHeadingEl.textContent = 'Flow Waves (Arrow keys)';
      this.relHeadingEl.textContent = 'Spans in Selected Wave';

      const nodeLabel = new Map(graph.nodes.map((n) => [n.id, n.label ?? n.identifier]));
      evaluated.waves.forEach((w, idx) => {
        const id = `wave:${idx}`;
        const li = h('li', { role: 'none' });
        const btn = h('button', {
          type: 'button',
          class: 'tree-item',
          role: 'treeitem',
          'aria-selected': String(idx === this.activeWaveIndex),
          'data-tree-id': id
        });
        btn.tabIndex = idx === this.activeWaveIndex ? 0 : -1;
        btn.append(h('span', {}, `${idx + 1}. ${w.label}`), h('span', {}, w.isFork ? `×${w.spans.length}` : '1'));
        btn.addEventListener('click', () => {
          this.activeWaveIndex = idx;
          if (this.viewMode === 'flow') this.renderBranchingFlow(false);
          else this.renderOutline();
          this.announce(`Selected wave ${idx + 1}: ${w.label}`);
        });
        li.appendChild(btn);
        this.treeListEl.appendChild(li);
      });

      const cur = evaluated.waves[this.activeWaveIndex];
      if (cur) {
        for (const sp of cur.spans) {
          const skipped = evaluated.skippedSpanIds.has(sp.id);
          const row = h('div', { class: 'rel-btn' });
          row.append(
            h('span', {}, `${nodeLabel.get(sp.from) ?? sp.from} → ${nodeLabel.get(sp.to) ?? sp.to}`),
            h('span', {}, skipped ? 'skipped' : sp.evidence)
          );
          this.relListEl.appendChild(row);
        }
      }
      return;
    }

    // Synced Outline for v1.1 State view
    if (this.viewMode === 'state') {
      const graph = this.appliedGraph ?? this.baseGraph;
      const sm = graph?.states?.[this.activeStateIndex];
      if (!sm) return;

      this.outlineHeadingEl.textContent = 'States (Arrow keys)';
      this.relHeadingEl.textContent = 'Transitions';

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
        this.treeListEl.appendChild(li);
      });

      for (const tr of sm.transitions) {
        const fromStr = typeof tr.from === 'string' ? tr.from : Array.isArray(tr.from) ? tr.from.join('|') : 'any';
        const row = h('div', { class: 'rel-btn' });
        row.append(h('span', {}, `${fromStr} → ${tr.to}`), h('span', {}, tr.event));
        this.relListEl.appendChild(row);
      }
      return;
    }

    // Default Architecture view Outline
    if (!this.currentSlice) return;
    this.outlineHeadingEl.textContent = 'Nodes (Arrow keys)';
    this.relHeadingEl.textContent = 'Connections';

    const nodes = this.currentSlice.nodes;
    const selectedExists = Boolean(this.selectedNodeId && nodes.some((n) => n.id === this.selectedNodeId));
    const soleTabId = selectedExists ? this.selectedNodeId : (nodes[0]?.id ?? null);

    for (const n of nodes) {
      const li = h('li', { role: 'none' });
      const statusTag = n.status && n.status !== 'existing' ? ` [${n.status}]` : '';
      const btn = h('button', {
        type: 'button',
        class: 'tree-item',
        role: 'treeitem',
        'aria-selected': String(n.id === this.selectedNodeId),
        'data-tree-id': n.id
      });
      btn.tabIndex = n.id === soleTabId ? 0 : -1;
      btn.append(
        h('span', {}, `${n.label}${statusTag}`),
        h('span', {}, String(n.unitCount ?? n.type))
      );
      btn.addEventListener('click', () => this.handleNodeActivation(n));
      li.appendChild(btn);
      this.treeListEl.appendChild(li);
    }

    if (prevFocusId && this.showOutline) {
      const restored = this.treeListEl.querySelector<HTMLButtonElement>(`[data-tree-id="${CSS.escape(prevFocusId)}"]`);
      (restored ?? this.treeListEl.querySelector<HTMLButtonElement>('.tree-item'))?.focus();
    }

    const sel = this.selectedNodeId;
    if (!sel) {
      this.relListEl.textContent = 'Select a node to inspect connected edges.';
      return;
    }

    const nodeLabel = new Map(nodes.map((n) => [n.id, n.label]));
    const rels = this.currentSlice.edges.filter((e) => e.source === sel || e.target === sel);
    if (rels.length === 0) {
      this.relListEl.textContent = 'No edges in current slice.';
      return;
    }
    for (const e of rels) {
      const isOut = e.source === sel;
      const peerId = isOut ? e.target : e.source;
      const peerLabel = nodeLabel.get(peerId) ?? peerId;
      const btn = h('button', { type: 'button', class: 'rel-btn', 'data-rel-edge-id': e.id });
      btn.append(
        h('span', {}, `${isOut ? '→' : '←'} ${peerLabel}`),
        h('span', {}, e.label ?? e.via ?? '')
      );
      const highlightRel = () => {
        this.cancelHoverLeave();
        this.hoveredBusId = null;
        this.hoveredEdgeId = e.id;
        this.applyHighlightClasses();
      };
      const clearRel = () => {
        if (this.hoveredEdgeId === e.id) {
          this.hoveredEdgeId = null;
          this.applyHighlightClasses();
        }
      };
      btn.addEventListener('mouseenter', highlightRel);
      btn.addEventListener('mouseleave', clearRel);
      btn.addEventListener('focus', highlightRel);
      btn.addEventListener('blur', clearRel);
      btn.addEventListener('click', () => {
        this.hoveredEdgeId = null;
        this.pinnedEdgeId = null;
        this.pinnedBusId = null;
        this.selectedNodeId = peerId;
        this.applyHighlightClasses();
        this.renderOutline();
        this.treeListEl.querySelector<HTMLButtonElement>(`[data-tree-id="${CSS.escape(peerId)}"]`)?.focus();
        this.announce(`Jumped to ${peerLabel}`);
      });
      this.relListEl.appendChild(btn);
    }
  }

  // ---------- v1.2 Interactive as-is -> to-be Proposal Editor ----------

  private knownGroups(): string[] {
    const groups = new Set<string>();
    const graph = this.appliedGraph ?? this.baseGraph;
    if (graph) {
      for (const n of graph.nodes) {
        const g = n.memberships?.[this.groupingMode];
        if (g) groups.add(g);
      }
    }
    if (this.activeNavTarget.kind === 'container') groups.add(this.activeNavTarget.containerName);
    return [...groups].sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));
  }

  private renderEditorPanel(): void {
    if (!this.showEditor || !this.diffDraft) return;
    if (this.root.activeElement !== this.edTitleInputEl) {
      this.edTitleInputEl.value = this.diffDraft.title;
    }
    const opCount = this.diffDraft.operations.length;
    const conflicts = this.lastOpResults.filter((r) => r.status !== 'applied').length;
    this.edBadgeEl.textContent = conflicts > 0 ? `${opCount} ops · ${conflicts} conflict` : `${opCount} ${opCount === 1 ? 'op' : 'ops'}`;
    this.edBadgeEl.classList.toggle('conflict', conflicts > 0);
    this.edUndoBtnEl.disabled = !draftCanUndo(this.diffDraft);
    this.edRedoBtnEl.disabled = !draftCanRedo(this.diffDraft);
    this.edResetBtnEl.disabled = opCount === 0;

    this.renderEditorBody();
    this.renderEditorLedger();
  }

  private renderEditorBody(): void {
    if (!this.showEditor || !this.diffDraft) return;
    this.edBodyEl.replaceChildren();

    if (this.editorTab === 'add-node') {
      this.renderAddNodeForm();
      return;
    }
    if (this.editorTab === 'add-edge') {
      this.renderAddEdgeForm();
      return;
    }
    this.renderSelectedNodeEditor();
  }

  private renderAddNodeForm(): void {
    const form = h('form', { class: 'ed-form', 'data-ed-form': 'add-node' });

    const fIdent = h('div', { class: 'ed-field' });
    fIdent.appendChild(h('label', { class: 'ed-label', for: 'ed-node-ident' }, 'Identifier'));
    const identInput = h('input', {
      id: 'ed-node-ident',
      type: 'text',
      class: 'ed-input',
      placeholder: 'e.g. Telemetry::BatchFlusher',
      required: 'true'
    });
    fIdent.appendChild(identInput);

    const row = h('div', { class: 'ed-row' });

    const fKind = h('div', { class: 'ed-field' });
    fKind.appendChild(h('label', { class: 'ed-label', for: 'ed-node-kind' }, 'Kind'));
    const kindSelect = h('select', { id: 'ed-node-kind', class: 'ed-select' });
    const preset = getPreset(this.presetId);
    for (const [id, style] of Object.entries(preset.kinds)) {
      if (id === 'tail' || id === 'proposed' || id === 'environment') continue;
      kindSelect.appendChild(h('option', { value: id }, style.label));
    }
    kindSelect.value = Object.hasOwn(preset.kinds, 'service') ? 'service' : preset.defaultKind;
    fKind.appendChild(kindSelect);

    const fGroup = h('div', { class: 'ed-field' });
    const groupLabel = this.groupingMode === 'domainCluster' ? 'Domain' : this.groupingMode === 'package' ? 'Package' : 'Namespace';
    fGroup.appendChild(h('label', { class: 'ed-label', for: 'ed-node-group' }, groupLabel));
    const groupInput = h('input', {
      id: 'ed-node-group',
      type: 'text',
      class: 'ed-input',
      list: 'ed-group-datalist',
      placeholder: 'Domain / group...'
    });
    groupInput.value = this.activeNavTarget.kind === 'container'
      ? this.activeNavTarget.containerName
      : (this.knownGroups()[0] ?? 'Core');
    const dl = h('datalist', { id: 'ed-group-datalist' });
    for (const g of this.knownGroups()) dl.appendChild(h('option', { value: g }));
    fGroup.append(groupInput, dl);

    row.append(fKind, fGroup);

    const fRat = h('div', { class: 'ed-field' });
    fRat.appendChild(h('label', { class: 'ed-label', for: 'ed-node-rat' }, 'Rationale (optional)'));
    const ratInput = h('input', {
      id: 'ed-node-rat',
      type: 'text',
      class: 'ed-input',
      placeholder: 'Why introduce this unit?'
    });
    fRat.appendChild(ratInput);

    const submitBtn = h('button', { type: 'submit', class: 'ed-btn-primary' }, '+ Add Proposed Node');

    form.addEventListener('submit', (ev) => {
      ev.preventDefault();
      if (!this.diffDraft) return;
      const identifier = identInput.value.trim();
      if (!identifier) return;
      const groupVal = groupInput.value.trim();
      const memberships: Partial<Record<GroupingMode, string>> = groupVal ? { [this.groupingMode]: groupVal } : {};
      const { draft, nodeId } = draftAddNode(this.diffDraft, {
        identifier,
        type: kindSelect.value,
        memberships,
        rationale: ratInput.value
      });
      this.selectedNodeId = nodeId;
      identInput.value = '';
      ratInput.value = '';
      void this.commitDraft(draft, `Proposed node ${identifier}`);
    });

    form.append(fIdent, row, fRat, submitBtn);
    this.edBodyEl.appendChild(form);
  }

  private renderAddEdgeForm(): void {
    const visibleUnits = (this.currentSlice?.nodes ?? []).filter((n) => !n.synthetic && n.status !== 'removed');
    if (visibleUnits.length < 2) {
      this.edBodyEl.appendChild(
        h('div', { class: 'ed-hint' }, 'Drill into a domain or neighborhood with at least 2 unit cards to propose a connection.')
      );
      return;
    }

    const form = h('form', { class: 'ed-form', 'data-ed-form': 'add-edge' });

    const fSrc = h('div', { class: 'ed-field' });
    fSrc.appendChild(h('label', { class: 'ed-label', for: 'ed-edge-src' }, 'From (source)'));
    const srcSelect = h('select', { id: 'ed-edge-src', class: 'ed-select' });
    for (const u of visibleUnits) {
      srcSelect.appendChild(h('option', { value: u.id }, `${u.label} (${u.type})`));
    }
    if (this.selectedNodeId && visibleUnits.some((u) => u.id === this.selectedNodeId)) {
      srcSelect.value = this.selectedNodeId;
    }
    fSrc.appendChild(srcSelect);

    const fTgt = h('div', { class: 'ed-field' });
    fTgt.appendChild(h('label', { class: 'ed-label', for: 'ed-edge-tgt' }, 'To (target)'));
    const tgtSelect = h('select', { id: 'ed-edge-tgt', class: 'ed-select' });
    for (const u of visibleUnits) {
      tgtSelect.appendChild(h('option', { value: u.id }, `${u.label} (${u.type})`));
    }
    const defaultTgt = visibleUnits.find((u) => u.id !== srcSelect.value);
    if (defaultTgt) tgtSelect.value = defaultTgt.id;
    fTgt.appendChild(tgtSelect);

    const row = h('div', { class: 'ed-row' });
    const fVia = h('div', { class: 'ed-field' });
    fVia.appendChild(h('label', { class: 'ed-label', for: 'ed-edge-via' }, 'Via'));
    const viaSelect = h('select', { id: 'ed-edge-via', class: 'ed-select' });
    for (const v of ['call', 'enqueue', 'consume', 'callback', 'association', 'import', 'external']) {
      viaSelect.appendChild(h('option', { value: v }, v));
    }
    fVia.appendChild(viaSelect);

    const asyncWrap = h('label', { class: 'ed-check' });
    const asyncCheck = h('input', { type: 'checkbox', id: 'ed-edge-async' });
    viaSelect.addEventListener('change', () => {
      if (viaSelect.value === 'enqueue' || viaSelect.value === 'consume') asyncCheck.checked = true;
    });
    asyncWrap.append(asyncCheck, h('span', {}, 'Async hop'));
    row.append(fVia, asyncWrap);

    const fRat = h('div', { class: 'ed-field' });
    fRat.appendChild(h('label', { class: 'ed-label', for: 'ed-edge-rat' }, 'Rationale (optional)'));
    const ratInput = h('input', {
      id: 'ed-edge-rat',
      type: 'text',
      class: 'ed-input',
      placeholder: 'Why add this dependency?'
    });
    fRat.appendChild(ratInput);

    const submitBtn = h('button', { type: 'submit', class: 'ed-btn-primary' }, '+ Add Proposed Edge');

    form.addEventListener('submit', (ev) => {
      ev.preventDefault();
      if (!this.diffDraft || !this.appliedGraph) return;
      if (srcSelect.value === tgtSelect.value) {
        this.showNotice('Choose two different nodes for a proposed edge.', true);
        return;
      }
      try {
        const { draft } = draftAddEdge(this.diffDraft, this.appliedGraph, {
          source: srcSelect.value,
          target: tgtSelect.value,
          via: viaSelect.value,
          async: asyncCheck.checked,
          rationale: ratInput.value
        });
        ratInput.value = '';
        void this.commitDraft(draft, `Proposed ${viaSelect.value} edge`);
      } catch (err) {
        this.showNotice(err instanceof Error ? err.message : 'Failed to add edge', true);
      }
    });

    form.append(fSrc, fTgt, row, fRat, submitBtn);
    this.edBodyEl.appendChild(form);
  }

  private renderSelectedNodeEditor(): void {
    const selId = this.selectedNodeId;
    const sn = selId ? this.currentSlice?.nodes.find((n) => n.id === selId) : null;
    if (!sn) {
      this.edBodyEl.appendChild(
        h('div', { class: 'ed-hint' }, 'Click any unit card to rename, reassign ownership, add a note, remove it, or edit its edges — or switch to + Node / + Edge above.')
      );
      return;
    }

    if (sn.synthetic) {
      const box = h('div', { class: 'ed-hint' }, `${sn.label} is a grouped container (${sn.unitCount ?? 0} units). Click it on the canvas to drill in, or use + Node to propose a new unit inside it.`);
      this.edBodyEl.appendChild(box);
      return;
    }

    const fullNode = this.appliedGraph?.nodes.find((n) => n.id === sn.id);
    const cardHeader = h('div', { class: 'ed-selected-card' });
    cardHeader.append(h('span', {}, sn.label), h('span', {}, sn.type));
    this.edBodyEl.appendChild(cardHeader);

    // Rename / Label update
    const renameForm = h('form', { class: 'ed-row', 'data-ed-form': 'rename-node' });
    const labelInput = h('input', {
      type: 'text',
      class: 'ed-input',
      value: sn.label,
      'aria-label': 'Display label'
    });
    const renameBtn = h('button', { type: 'submit', class: 'ed-btn-sm' }, 'Rename');
    renameForm.addEventListener('submit', (ev) => {
      ev.preventDefault();
      if (!this.diffDraft || !labelInput.value.trim() || labelInput.value.trim() === sn.label) return;
      const { draft } = draftUpdateNode(this.diffDraft, {
        nodeId: sn.id,
        patch: { label: labelInput.value.trim() },
        rationale: `Rename ${sn.label} to ${labelInput.value.trim()}`
      });
      void this.commitDraft(draft, `Renamed ${sn.label}`);
    });
    renameForm.append(labelInput, renameBtn);
    this.edBodyEl.appendChild(renameForm);

    // Explicit ownership reassignment (move_node)
    const moveForm = h('form', { class: 'ed-row', 'data-ed-form': 'move-node' });
    const moveSelect = h('select', { class: 'ed-select', 'aria-label': `Reassign ${this.groupingMode}` });
    const curGroup = fullNode?.memberships?.[this.groupingMode] ?? '';
    for (const g of this.knownGroups()) {
      const opt = h('option', { value: g }, g);
      if (g === curGroup) opt.selected = true;
      moveSelect.appendChild(opt);
    }
    const moveBtn = h('button', { type: 'submit', class: 'ed-btn-sm' }, 'Move');
    moveForm.addEventListener('submit', (ev) => {
      ev.preventDefault();
      if (!this.diffDraft || !moveSelect.value || moveSelect.value === curGroup) return;
      const { draft } = draftMoveNode(this.diffDraft, {
        nodeId: sn.id,
        groupingMode: this.groupingMode,
        newParentGroup: moveSelect.value,
        expect: { parentGroup: curGroup || null },
        rationale: `Reassign ${sn.label} ownership to ${moveSelect.value}`
      });
      void this.commitDraft(draft, `Moved ${sn.label} to ${moveSelect.value}`);
    });
    moveForm.append(moveSelect, moveBtn);
    this.edBodyEl.appendChild(moveForm);

    // Attach rationale note (add_note)
    const noteForm = h('form', { class: 'ed-row', 'data-ed-form': 'add-note' });
    const noteInput = h('input', {
      type: 'text',
      class: 'ed-input',
      placeholder: 'Attach rationale note...',
      'aria-label': 'Rationale note'
    });
    const noteBtn = h('button', { type: 'submit', class: 'ed-btn-sm' }, '+ Note');
    noteForm.addEventListener('submit', (ev) => {
      ev.preventDefault();
      if (!this.diffDraft || !noteInput.value.trim()) return;
      const { draft } = draftAddNote(this.diffDraft, {
        targetId: sn.id,
        text: noteInput.value.trim()
      });
      noteInput.value = '';
      void this.commitDraft(draft, `Added note on ${sn.label}`);
    });
    noteForm.append(noteInput, noteBtn);
    this.edBodyEl.appendChild(noteForm);

    // Connected edges in current slice (quick Make Async / Remove Edge)
    const sliceNodes = new Map((this.currentSlice?.nodes ?? []).map((n) => [n.id, n.label]));
    const attachedEdges = (this.currentSlice?.edges ?? []).filter(
      (e) => !e.synthetic && e.status !== 'removed' && (e.source === sn.id || e.target === sn.id)
    );
    if (attachedEdges.length > 0) {
      this.edBodyEl.appendChild(h('hr', { class: 'ed-divider' }));
      this.edBodyEl.appendChild(h('span', { class: 'ed-label' }, `Connected Edges (${attachedEdges.length})`));
      const edgeList = h('div', { class: 'ed-edge-list' });
      for (const e of attachedEdges.slice(0, 6)) {
        const isOut = e.source === sn.id;
        const peer = sliceNodes.get(isOut ? e.target : e.source) ?? (isOut ? e.target : e.source);
        const row = h('div', { class: 'ed-edge-item' });
        row.appendChild(h('span', { class: 'ed-edge-lbl' }, `${isOut ? '→' : '←'} ${peer} (${e.via ?? 'call'})`));
        if (!e.async) {
          const asyncBtn = h('button', { type: 'button', class: 'ed-btn-sm', 'data-ed-edge-async': e.id, title: 'Convert to async hop' }, 'Async');
          asyncBtn.addEventListener('click', () => {
            if (!this.diffDraft) return;
            const { draft } = draftRewireEdge(this.diffDraft, {
              edgeId: e.id,
              expect: { source: e.source, target: e.target },
              newVia: 'enqueue',
              newAsync: true,
              rationale: `Make ${sn.label} → ${peer} asynchronous`
            });
            void this.commitDraft(draft, `Made edge to ${peer} async`);
          });
          row.appendChild(asyncBtn);
        }
        const delBtn = h('button', { type: 'button', class: 'ed-btn-sm', 'data-ed-edge-remove': e.id, title: 'Propose removing this edge' }, '×');
        delBtn.addEventListener('click', () => {
          if (!this.diffDraft) return;
          const { draft } = draftRemoveEdge(this.diffDraft, {
            edgeId: e.id,
            expect: { source: e.source, target: e.target },
            rationale: `Remove ${e.via ?? 'call'} edge to ${peer}`
          });
          void this.commitDraft(draft, `Proposed removing edge to ${peer}`);
        });
        row.appendChild(delBtn);
        edgeList.appendChild(row);
      }
      this.edBodyEl.appendChild(edgeList);
    }

    // Remove Node action
    if (sn.status !== 'removed') {
      this.edBodyEl.appendChild(h('hr', { class: 'ed-divider' }));
      const rmBtn = h('button', { type: 'button', class: 'ed-btn-danger', 'data-ed-action': 'remove-node' }, `Propose Removing ${sn.label}`);
      rmBtn.addEventListener('click', () => {
        if (!this.diffDraft) return;
        const { draft } = draftRemoveNode(this.diffDraft, {
          nodeId: sn.id,
          cascade: 'edges',
          rationale: `Retire ${sn.label}`
        });
        void this.commitDraft(draft, `Proposed removing ${sn.label}`);
      });
      this.edBodyEl.appendChild(rmBtn);
    }
  }

  private renderEditorLedger(): void {
    this.edOpListEl.replaceChildren();
    if (!this.diffDraft || this.diffDraft.operations.length === 0) {
      this.edOpListEl.appendChild(h('li', { class: 'ed-hint' }, 'No operations yet. Add a node, propose an edge, or click a card to start drafting a to-be architecture diff.'));
      return;
    }

    const labelMap = new Map<string, string>();
    for (const n of this.appliedGraph?.nodes ?? []) labelMap.set(n.id, n.label ?? n.identifier);
    for (const n of this.baseGraph?.nodes ?? []) {
      if (!labelMap.has(n.id)) labelMap.set(n.id, n.label ?? n.identifier);
    }
    const edgeLabelMap = new Map<string, string>();
    for (const e of [...(this.baseGraph?.edges ?? []), ...(this.appliedGraph?.edges ?? [])]) {
      if (!edgeLabelMap.has(e.id)) {
        const s = labelMap.get(e.source) ?? e.source.slice(0, 10);
        const t = labelMap.get(e.target) ?? e.target.slice(0, 10);
        edgeLabelMap.set(e.id, `${s} → ${t} (${e.via})`);
      }
    }
    const resultMap = new Map(this.lastOpResults.map((r) => [r.opId, r]));

    for (const op of this.diffDraft.operations) {
      const desc = describeDiffOperation(
        op,
        (id) => labelMap.get(id) ?? id.slice(0, 12),
        (eid) => edgeLabelMap.get(eid)
      );
      const res = resultMap.get(op.opId);
      const hasConflict = Boolean(res && res.status !== 'applied');
      const li = h('li', { class: `ed-op${hasConflict ? ' has-conflict' : ''}`, 'data-op-id': op.opId });
      const main = h('div', { class: 'ed-op-main' });
      const top = h('div', { class: 'ed-op-top' });
      top.append(
        h('span', { class: `ed-op-badge kind-${desc.kind}` }, desc.badge),
        h('span', { class: 'ed-op-text', title: desc.summary }, desc.summary)
      );
      main.appendChild(top);
      if ('rationale' in op && op.rationale) {
        main.appendChild(h('span', { class: 'ed-op-rat', title: op.rationale }, op.rationale));
      }
      if (hasConflict && res?.message) {
        main.appendChild(h('span', { class: 'ed-op-err' }, `${res.status}: ${res.message}`));
      }
      const del = h('button', {
        type: 'button',
        class: 'ed-op-del',
        'aria-label': `Remove operation ${desc.summary}`,
        title: 'Remove this operation'
      }, '×');
      del.addEventListener('click', () => {
        if (!this.diffDraft) return;
        void this.commitDraft(draftDeleteOp(this.diffDraft, op.opId), `Removed ${desc.badge}`);
      });
      li.append(main, del);
      this.edOpListEl.appendChild(li);
    }
  }

  private renderExportText(): void {
    if (!this.showExport) return;
    const graph = this.appliedGraph ?? this.baseGraph;

    if (this.exportFormat === 'diff') {
      this.exportPreEl.textContent = this.activeDiff
        ? JSON.stringify(this.activeDiff, null, 2)
        : '// No active proposal diff loaded.';
      return;
    }

    if (this.viewMode === 'flow' || this.viewMode === 'sequence') {
      const flow = graph?.flows?.[this.activeFlowIndex];
      if (flow && graph) {
        const res = toMermaidSequence(flow, graph);
        this.exportPreEl.textContent = res.ok
          ? (this.exportFormat === 'markdown' ? `### ${flow.title}\n\n\`\`\`mermaid\n${res.mermaid}\n\`\`\`` : res.mermaid)
          : `REFUSED: ${res.refusalReason}`;
        return;
      }
    }

    if (this.viewMode === 'state') {
      const sm = graph?.states?.[this.activeStateIndex];
      if (sm) {
        const res = toMermaidState(sm);
        this.exportPreEl.textContent = res.ok
          ? (this.exportFormat === 'markdown' ? `### State: ${sm.field}\n\n\`\`\`mermaid\n${res.mermaid}\n\`\`\`` : res.mermaid)
          : `REFUSED: ${res.refusalReason}`;
        return;
      }
    }

    if (!this.currentSlice) return;
    if (this.exportFormat === 'markdown') {
      this.exportPreEl.textContent = toMarkdown(this.currentSlice, {
        diff: this.activeDiff ?? undefined,
        verify: this.activeVerify ?? undefined
      });
    } else {
      const res = toMermaid(this.currentSlice);
      this.exportPreEl.textContent = res.ok ? res.mermaid : `REFUSED: ${res.refusalReason}`;
    }
  }

  // ---------- Camera ----------

  private syncSceneLod(): void {
    if (this.viewMode !== 'architecture' || !this.currentSlice) {
      this.svgScene.removeAttribute('data-lod');
      return;
    }
    const visualEdgeCount = this.currentSlice.edges.length - this.activeBusConsumedCount + this.activeBuses.length;
    const lod = visualEdgeCount > 10 && this.cam.scale < 0.72 ? 'compact' : 'detail';
    if (this.svgScene.getAttribute('data-lod') !== lod) {
      this.svgScene.setAttribute('data-lod', lod);
    }
  }

  private scheduleCamera(): void {
    if (this.rafPending) return;
    this.rafPending = true;
    requestAnimationFrame(() => {
      this.rafPending = false;
      this.cameraG.setAttribute('transform', `translate(${this.cam.x.toFixed(1)}, ${this.cam.y.toFixed(1)}) scale(${this.cam.scale.toFixed(3)})`);
      this.syncSceneLod();
    });
  }

  private zoomBy(factor: number, anchorX?: number, anchorY?: number): void {
    const rect = this.svgScene.getBoundingClientRect();
    const cx = anchorX ?? (rect.width || 800) / 2;
    const cy = anchorY ?? (rect.height || 500) / 2;
    const prevScale = this.cam.scale;
    const nextScale = Math.max(0.1, Math.min(2.5, prevScale * factor));
    const ratio = nextScale / prevScale;
    this.cam.x = cx - (cx - this.cam.x) * ratio;
    this.cam.y = cy - (cy - this.cam.y) * ratio;
    this.cam.scale = nextScale;
    this.scheduleCamera();
  }

  fitToViewport(): void {
    const rect = this.svgScene.getBoundingClientRect();
    const vw = rect.width || 800;
    const vh = rect.height || 500;
    const hudH = this.hudTopEl?.offsetHeight || 32;
    const padX = vw < 500 ? 14 : 24;
    const padTop = Math.min(Math.max(48, hudH + 20), Math.floor(vh * 0.4));
    const padBottom = 42;
    const availH = Math.max(120, vh - padTop - padBottom);
    const scale = Math.min(1.15, (vw - padX * 2) / this.sceneBounds.width, availH / this.sceneBounds.height);
    this.cam.scale = Math.max(0.1, scale);
    this.cam.x = Math.round((vw - this.sceneBounds.width * this.cam.scale) / 2);
    this.cam.y = Math.round(padTop + (availH - this.sceneBounds.height * this.cam.scale) / 2);
    this.scheduleCamera();
  }
}

export function defineCanopyElement(tagName = 'canopy-map'): void {
  if (typeof customElements !== 'undefined' && !customElements.get(tagName)) {
    customElements.define(tagName, CanopyMapElement);
  }
}
