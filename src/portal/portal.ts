import {
  compileAuthoringDiff,
  compileAuthoringDoc,
  isAuthoringDiffDoc,
  isAuthoringDoc,
  validateDiff,
  validateGraph,
  type ArchDiffV1,
  type ArchGraphV1
} from '../index.ts';

interface CatalogMapItem {
  slug: string;
  relPath: string;
  format: 'author' | 'canonical';
  title: string;
  description?: string;
  section?: string;
  tags: string[];
  preset: string;
  generation: string;
  unitCount: number;
  edgeCount: number;
  flowCount: number;
  stateCount: number;
  annotationCount: number;
  pairedDiffSlugs: string[];
}

interface CatalogDiffItem {
  slug: string;
  relPath: string;
  title: string;
  targetSlug: string | null;
  baseGeneration: string;
  opCount: number;
}

interface CatalogErrorItem {
  relPath: string;
  kind: string;
  issues: Array<{ path: string; message: string }>;
}

interface CatalogPayload {
  title: string;
  description?: string;
  defaultTheme: 'dark' | 'light';
  fingerprint: string;
  maps: CatalogMapItem[];
  diffs: CatalogDiffItem[];
  errors: CatalogErrorItem[];
}

interface CanopyMapHandle extends HTMLElement {
  setGraph(graph: ArchGraphV1, diff?: ArchDiffV1 | null): Promise<void>;
  setDiff(diff: ArchDiffV1 | null): Promise<void>;
  getGraph(): ArchGraphV1 | null;
  setView(view: 'architecture' | 'flow' | 'sequence' | 'state'): Promise<void>;
  setActiveFlow(indexOrId: number | string): void;
  setActiveScenario(scenarioId: string | null): void;
  setActiveState(indexOrId: number | string): void;
  selectNode(nodeId: string): Promise<void>;
  activeView: string;
  activeFlowId: string | null;
  activeScenario: string | null;
  activeStateId: string | null;
}

const baseMeta = document.querySelector('meta[name="canopy-base-path"]');
const rawBase = baseMeta?.getAttribute('content') ?? '';
const BASE = rawBase === '/' || rawBase === '__BASE__' ? '' : rawBase.replace(/\/+$/, '');

const mapEl = document.getElementById('canopy') as CanopyMapHandle;
const layoutEl = document.getElementById('portal-layout') as HTMLElement;
const wsTitleEl = document.getElementById('ws-title') as HTMLElement;
const wsCountEl = document.getElementById('ws-count') as HTMLElement;
const wsDescEl = document.getElementById('ws-desc') as HTMLElement;
const wsTagsEl = document.getElementById('ws-tags') as HTMLElement;
const mapListEl = document.getElementById('map-list') as HTMLElement;
const annSectionEl = document.getElementById('ann-section') as HTMLElement;
const mapDescEl = document.getElementById('map-desc') as HTMLElement;
const annListEl = document.getElementById('ann-list') as HTMLElement;
const errSectionEl = document.getElementById('err-section') as HTMLElement;
const errListEl = document.getElementById('err-list') as HTMLElement;
const emptyEl = document.getElementById('portal-empty') as HTMLElement;
const diffWrapEl = document.getElementById('diff-wrap') as HTMLElement;
const diffSelectEl = document.getElementById('diff-select') as HTMLSelectElement;
const btnSidebar = document.getElementById('btn-sidebar') as HTMLButtonElement;
const btnUpload = document.getElementById('btn-upload') as HTMLButtonElement;
const fileUpload = document.getElementById('file-upload') as HTMLInputElement;
const btnTheme = document.getElementById('btn-theme') as HTMLButtonElement;
const btnCvd = document.getElementById('btn-cvd') as HTMLButtonElement;
const livePill = document.getElementById('live-pill') as HTMLElement;
const liveText = document.getElementById('live-text') as HTMLElement;
const stageEl = document.getElementById('portal-stage') as HTMLElement;

let catalog: CatalogPayload | null = null;
let activeSlug: string | null = null;
let activeDiffSlug: string | null = null;
let activeTag: string | null = null;
let activeGraph: ArchGraphV1 | null = null;
let selectSeq = 0;
let isCustomUpload = false;
let cspViolations = 0;

function el<K extends keyof HTMLElementTagNameMap>(
  tag: K,
  attrs: Record<string, string> = {},
  text?: string
): HTMLElementTagNameMap[K] {
  const node = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs)) node.setAttribute(k, v);
  if (text !== undefined) node.textContent = text;
  return node;
}

document.addEventListener('securitypolicyviolation', (ev) => {
  cspViolations++;
  livePill.classList.add('has-error');
  liveText.textContent = `CSP violation (${cspViolations}): ${ev.violatedDirective}`;
});

function parseHash(): URLSearchParams {
  const raw = location.hash.startsWith('#') ? location.hash.slice(1) : location.hash;
  return new URLSearchParams(raw);
}

function updateHash(patch: Record<string, string | null>): void {
  const params = parseHash();
  for (const [k, v] of Object.entries(patch)) {
    if (v === null || v === '') params.delete(k);
    else params.set(k, v);
  }
  const next = params.toString();
  const target = next ? `#${next}` : '';
  if (location.hash !== target) {
    history.replaceState(null, '', target ? `${location.pathname}${location.search}${target}` : `${location.pathname}${location.search}`);
  }
}

function applyTheme(theme: 'dark' | 'light'): void {
  document.documentElement.setAttribute('data-theme', theme);
  mapEl.setAttribute('data-theme', theme);
  const isLight = theme === 'light';
  btnTheme.setAttribute('aria-pressed', String(isLight));
  btnTheme.textContent = isLight ? 'Dark' : 'Light';
}

function renderCatalogSidebar(): void {
  if (!catalog) return;
  wsTitleEl.textContent = catalog.title;
  wsCountEl.textContent = `${catalog.maps.length} ${catalog.maps.length === 1 ? 'map' : 'maps'}`;
  if (catalog.description) {
    wsDescEl.textContent = catalog.description;
    wsDescEl.classList.remove('hidden');
  } else {
    wsDescEl.classList.add('hidden');
  }

  // Tags
  const tagSet = new Set<string>();
  for (const m of catalog.maps) {
    for (const t of m.tags) tagSet.add(t);
  }
  const tags = [...tagSet].sort();
  wsTagsEl.replaceChildren();
  if (tags.length > 0) {
    wsTagsEl.classList.remove('hidden');
    const allBtn = el('button', { type: 'button', class: 'sb-tag', 'aria-pressed': String(activeTag === null) }, 'All');
    allBtn.addEventListener('click', () => { activeTag = null; renderCatalogSidebar(); });
    wsTagsEl.appendChild(allBtn);
    for (const tag of tags) {
      const btn = el('button', { type: 'button', class: 'sb-tag', 'aria-pressed': String(activeTag === tag) }, tag);
      btn.addEventListener('click', () => { activeTag = activeTag === tag ? null : tag; renderCatalogSidebar(); });
      wsTagsEl.appendChild(btn);
    }
  } else {
    wsTagsEl.classList.add('hidden');
  }

  // Map list
  mapListEl.replaceChildren();
  const visibleMaps = activeTag ? catalog.maps.filter((m) => m.tags.includes(activeTag!)) : catalog.maps;
  let lastSection: string | undefined;
  for (const m of visibleMaps) {
    if (m.section && m.section !== lastSection) {
      lastSection = m.section;
      mapListEl.appendChild(el('li', { class: 'sb-section-label' }, m.section));
    }
    const li = el('li');
    const card = el('button', {
      type: 'button',
      class: 'map-card',
      'data-map-slug': m.slug,
      ...(m.slug === activeSlug ? { 'aria-current': 'page' } : {})
    });
    card.appendChild(el('span', { class: 'map-card-title' }, m.title));
    const meta = el('span', { class: 'map-card-meta' });
    meta.appendChild(el('span', {}, `${m.unitCount} units`));
    meta.appendChild(el('span', {}, `${m.edgeCount} edges`));
    if (m.flowCount > 0) meta.appendChild(el('span', {}, `${m.flowCount} flow${m.flowCount > 1 ? 's' : ''}`));
    if (m.stateCount > 0) meta.appendChild(el('span', {}, `${m.stateCount} state${m.stateCount > 1 ? 's' : ''}`));
    if (m.pairedDiffSlugs.length > 0) meta.appendChild(el('span', {}, `${m.pairedDiffSlugs.length} diff`));
    card.appendChild(meta);
    card.addEventListener('click', () => {
      void selectMap(m.slug, null);
    });
    li.appendChild(card);
    mapListEl.appendChild(li);
  }

  // Validation errors
  errListEl.replaceChildren();
  if (catalog.errors.length > 0) {
    errSectionEl.classList.remove('hidden');
    for (const err of catalog.errors) {
      const li = el('li', { class: 'err-card' });
      li.appendChild(el('div', { class: 'err-file' }, err.relPath));
      for (const issue of err.issues.slice(0, 3)) {
        li.appendChild(el('div', { class: 'err-msg' }, `${issue.path}: ${issue.message}`));
      }
      errListEl.appendChild(li);
    }
  } else {
    errSectionEl.classList.add('hidden');
  }

  const hasMaps = catalog.maps.length > 0;
  emptyEl.classList.toggle('hidden', hasMaps);
  mapEl.classList.toggle('hidden', !hasMaps);
}

function renderDiffSelector(mapItem: CatalogMapItem): void {
  if (!catalog) return;
  const availableDiffs = catalog.diffs.filter(
    (d) => d.targetSlug === mapItem.slug || mapItem.pairedDiffSlugs.includes(d.slug)
  );
  diffSelectEl.replaceChildren();
  if (availableDiffs.length === 0) {
    diffWrapEl.classList.add('hidden');
    return;
  }
  diffWrapEl.classList.remove('hidden');
  diffSelectEl.appendChild(el('option', { value: '' }, 'None (as-is)'));
  for (const d of availableDiffs) {
    const opt = el('option', { value: d.slug }, `${d.title} (${d.opCount} ops)`);
    if (d.slug === activeDiffSlug) opt.selected = true;
    diffSelectEl.appendChild(opt);
  }
}

function renderAnnotations(graph: ArchGraphV1): void {
  const desc = graph.meta?.description;
  const anns = graph.annotations ?? [];
  annListEl.replaceChildren();
  if (!desc && anns.length === 0) {
    annSectionEl.classList.add('hidden');
    return;
  }
  annSectionEl.classList.remove('hidden');
  if (desc) {
    mapDescEl.textContent = desc;
    mapDescEl.classList.remove('hidden');
  } else {
    mapDescEl.classList.add('hidden');
  }

  const labelById = new Map(graph.nodes.map((n) => [n.id, n.label ?? n.identifier]));
  for (const ann of anns) {
    const li = el('li', { class: `ann-card${ann.kind ? ` kind-${ann.kind}` : ''}` });
    if (ann.title) li.appendChild(el('div', { class: 'ann-title' }, ann.title));
    li.appendChild(el('div', { class: 'ann-body' }, ann.body));
    if (ann.targetId) {
      const targetLabel = labelById.get(ann.targetId) ?? ann.targetId;
      const btn = el('button', { type: 'button', class: 'ann-jump', 'data-target-id': ann.targetId }, `→ Focus ${targetLabel}`);
      btn.addEventListener('click', () => {
        void mapEl.selectNode(ann.targetId!);
      });
      li.appendChild(btn);
    }
    annListEl.appendChild(li);
  }
}

async function selectMap(
  slug: string,
  diffSlug: string | null,
  deepLinkOpts?: { view?: string | null; flow?: string | null; scenario?: string | null; state?: string | null }
): Promise<void> {
  if (!catalog) return;
  const item = catalog.maps.find((m) => m.slug === slug) ?? catalog.maps[0];
  if (!item) return;

  const mySeq = ++selectSeq;
  isCustomUpload = false;
  activeSlug = item.slug;
  activeDiffSlug = diffSlug;
  renderCatalogSidebar();
  renderDiffSelector(item);

  const gRes = await fetch(`${BASE}/api/graph/${encodeURIComponent(item.slug)}`);
  if (mySeq !== selectSeq) return;
  if (!gRes.ok) {
    livePill.classList.add('has-error');
    liveText.textContent = `Failed to load ${item.slug} (${gRes.status})`;
    return;
  }
  const graph = (await gRes.json()) as ArchGraphV1;
  if (mySeq !== selectSeq) return;
  activeGraph = graph;

  let diff: ArchDiffV1 | null = null;
  if (activeDiffSlug) {
    const dRes = await fetch(`${BASE}/api/diff/${encodeURIComponent(activeDiffSlug)}`);
    if (mySeq !== selectSeq) return;
    if (dRes.ok) {
      diff = (await dRes.json()) as ArchDiffV1;
    } else {
      activeDiffSlug = null;
    }
  }

  mapEl.setAttribute('preset', graph.preset || 'c4');
  await mapEl.setGraph(graph, diff);
  renderAnnotations(graph);

  const view = deepLinkOpts?.view;
  if (view === 'flow' || view === 'sequence' || view === 'state' || view === 'architecture') {
    await mapEl.setView(view);
  }
  if (deepLinkOpts?.flow) {
    mapEl.setActiveFlow(deepLinkOpts.flow);
  }
  if (deepLinkOpts?.scenario) {
    mapEl.setActiveScenario(deepLinkOpts.scenario);
  }
  if (deepLinkOpts?.state) {
    mapEl.setActiveState(deepLinkOpts.state);
  }

  updateHash({ doc: item.slug, diff: activeDiffSlug });
  if (cspViolations === 0) {
    livePill.classList.remove('has-error');
    liveText.textContent = `Live · ${item.title}`;
  }
}

async function loadCatalog(preserveSelection = false): Promise<void> {
  const res = await fetch(`${BASE}/api/catalog`);
  if (!res.ok) {
    livePill.classList.add('has-error');
    liveText.textContent = `Catalog error (${res.status})`;
    return;
  }
  const next = (await res.json()) as CatalogPayload;
  const changed = !catalog || catalog.fingerprint !== next.fingerprint;
  catalog = next;
  renderCatalogSidebar();

  const params = parseHash();
  if (!preserveSelection) {
    const themeParam = params.get('theme');
    applyTheme(themeParam === 'light' || themeParam === 'dark' ? themeParam : catalog.defaultTheme);
  }

  if (catalog.maps.length === 0) {
    if (cspViolations === 0) liveText.textContent = 'Live · waiting for maps';
    return;
  }

  if (!preserveSelection) {
    const reqSlug = params.get('doc') ?? catalog.maps[0]!.slug;
    const reqDiff = params.get('diff');
    await selectMap(reqSlug, reqDiff, {
      view: params.get('view'),
      flow: params.get('flow'),
      scenario: params.get('scenario'),
      state: params.get('state')
    });
  } else if (changed && !isCustomUpload) {
    const targetSlug = activeSlug && catalog.maps.some((m) => m.slug === activeSlug) ? activeSlug : catalog.maps[0]!.slug;
    const targetDiff = activeDiffSlug && catalog.diffs.some((d) => d.slug === activeDiffSlug) ? activeDiffSlug : null;
    await selectMap(targetSlug, targetDiff, {
      view: mapEl.activeView,
      flow: mapEl.activeFlowId,
      scenario: mapEl.activeScenario,
      state: mapEl.activeStateId
    });
  }
}

async function handleUploadedFile(file: File): Promise<void> {
  try {
    const parsed = JSON.parse(await file.text()) as unknown;
    if ((parsed as Record<string, unknown>)?.schemaVersion === 'arch.diff.v1' || isAuthoringDiffDoc(parsed)) {
      let diffObj: ArchDiffV1;
      if (isAuthoringDiffDoc(parsed)) {
        const base = activeGraph ?? mapEl.getGraph();
        if (!base) {
          livePill.classList.add('has-error');
          liveText.textContent = 'Load a base graph before dropping a shorthand diff';
          return;
        }
        const compiled = compileAuthoringDiff(parsed, base);
        if (!compiled.ok || !compiled.diff) {
          livePill.classList.add('has-error');
          liveText.textContent = `Invalid diff: ${compiled.issues[0]?.message ?? 'error'}`;
          return;
        }
        diffObj = compiled.diff;
      } else {
        const check = validateDiff(parsed);
        if (!check.valid) {
          livePill.classList.add('has-error');
          liveText.textContent = `Invalid arch.diff.v1: ${check.issues[0]?.message ?? 'error'}`;
          return;
        }
        diffObj = parsed as ArchDiffV1;
      }
      await mapEl.setDiff(diffObj);
      livePill.classList.remove('has-error');
      liveText.textContent = `Applied ${file.name} (${diffObj.operations.length} ops)`;
      return;
    }

    let graphObj: ArchGraphV1;
    if (isAuthoringDoc(parsed)) {
      const compiled = compileAuthoringDoc(parsed);
      if (!compiled.ok || !compiled.graph) {
        livePill.classList.add('has-error');
        liveText.textContent = `Invalid shorthand: ${compiled.issues[0]?.message ?? 'error'}`;
        return;
      }
      graphObj = compiled.graph;
    } else {
      const check = validateGraph(parsed);
      if (!check.valid) {
        livePill.classList.add('has-error');
        liveText.textContent = `Invalid graph: ${check.issues[0]?.message ?? 'error'}`;
        return;
      }
      graphObj = parsed as ArchGraphV1;
    }

    isCustomUpload = true;
    activeGraph = graphObj;
    emptyEl.classList.add('hidden');
    mapEl.classList.remove('hidden');
    mapEl.setAttribute('preset', graphObj.preset || 'c4');
    await mapEl.setGraph(graphObj, null);
    renderAnnotations(graphObj);
    livePill.classList.remove('has-error');
    liveText.textContent = `Loaded ${file.name} (${graphObj.nodes.length} units)`;
  } catch (err) {
    livePill.classList.add('has-error');
    liveText.textContent = `Load failed: ${err instanceof Error ? err.message : String(err)}`;
  }
}

btnSidebar.addEventListener('click', () => {
  const collapsed = layoutEl.classList.toggle('sidebar-collapsed');
  btnSidebar.setAttribute('aria-pressed', String(!collapsed));
});

diffSelectEl.addEventListener('change', () => {
  if (!activeSlug) return;
  const val = diffSelectEl.value || null;
  void selectMap(activeSlug, val, { view: mapEl.activeView });
});

btnTheme.addEventListener('click', () => {
  const cur = document.documentElement.getAttribute('data-theme') === 'light' ? 'light' : 'dark';
  const next = cur === 'light' ? 'dark' : 'light';
  applyTheme(next);
  updateHash({ theme: next });
});

btnCvd.addEventListener('click', () => {
  const next = btnCvd.getAttribute('aria-pressed') !== 'true';
  btnCvd.setAttribute('aria-pressed', String(next));
  if (next) mapEl.setAttribute('data-cvd', 'on');
  else mapEl.removeAttribute('data-cvd');
});

btnUpload.addEventListener('click', () => fileUpload.click());
fileUpload.addEventListener('change', () => {
  const f = fileUpload.files?.[0];
  fileUpload.value = '';
  if (f) void handleUploadedFile(f);
});

stageEl.addEventListener('dragover', (ev) => ev.preventDefault());
stageEl.addEventListener('drop', (ev) => {
  ev.preventDefault();
  const f = ev.dataTransfer?.files?.[0];
  if (f?.name.endsWith('.json')) void handleUploadedFile(f);
});

function connectLiveEvents(): void {
  try {
    const es = new EventSource(`${BASE}/api/events`);
    es.addEventListener('changed', () => {
      void loadCatalog(true);
    });
    es.onerror = () => {
      if (cspViolations === 0) liveText.textContent = 'Reconnecting…';
    };
  } catch {
    // EventSource optional
  }
}

void loadCatalog(false).then(() => connectLiveEvents());
