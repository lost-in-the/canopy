import type { HubPlateData, OverviewMatrixData } from '../core/index.ts';
import { h, svgEl, truncateText } from './dom.ts';

export type MatrixSortKey = 'leaks' | 'cohesion' | 'units' | 'fk';

export function buildLegendPopover(onClose: () => void): HTMLElement {
  const pop = h('div', { class: 'legend-popover hidden', role: 'dialog', 'aria-label': 'Symbol legend and shortcuts' });
  const head = h('div', { class: 'legend-title' });
  const closeBtn = h('button', { type: 'button', class: 'ov-btn', 'aria-label': 'Close legend' }, '×');
  closeBtn.addEventListener('click', onClose);
  head.append(h('span', {}, 'Legend & Shortcuts'), closeBtn);
  pop.appendChild(head);

  const rows: Array<[string, string, string?]> = [
    ['⛁ table', 'Owned database table (strict 1:1 owner)'],
    ['N rts · N vws', 'Folded single-owner routes & ERB/view templates'],
    ['↗N ext', 'Hidden external domain links (toggle Externals)'],
    ['3↓ 2↑', 'Incoming (↓) and outgoing (↑) behavioral edges'],
    ['+ dashed', 'Proposed unit or edge in active diff', 'k-add'],
    ['− dashed', 'Removed edge or unit in active diff', 'k-del'],
    ['Click card', 'Select or drill into container / neighborhood'],
    ['/', 'Search any unit across the full graph'],
    ['? / 0 / Esc', 'Toggle legend · Fit view · Clear selection']
  ];
  for (const [key, val, cls] of rows) {
    const r = h('div', { class: 'legend-row' });
    r.append(h('span', { class: `legend-key${cls ? ` ${cls}` : ''}` }, key), h('span', { class: 'legend-val' }, val));
    pop.appendChild(r);
  }
  return pop;
}

export interface HubPlateRenderContext {
  containerEl: HTMLElement;
  plate: HubPlateData;
  filter: string;
  onFilterChange: (nextFilter: string) => void;
  onSelectUnit: (nodeId: string) => void;
}

export function renderHubPlate(ctx: HubPlateRenderContext): void {
  const { containerEl, plate, filter, onFilterChange, onSelectUnit } = ctx;
  const q = filter.trim().toLowerCase();

  const head = h('div', { class: 'hp-head' });
  const titleWrap = h('div', { class: 'hp-title-wrap' });
  titleWrap.append(
    h('h3', { class: 'hp-title' }, `${plate.hubLabel} — ${plate.totalSubclasses} Inheriting Units`),
    h('span', { class: 'hp-sub' }, 'Gravity-tiered by behavioral coupling · click any unit to inspect')
  );

  const filterInput = h('input', {
    type: 'search',
    class: 'hp-filter',
    placeholder: `Filter ${plate.totalSubclasses} subclasses…`,
    value: filter,
    'aria-label': `Filter subclasses of ${plate.hubLabel}`
  });
  filterInput.addEventListener('input', () => {
    onFilterChange(filterInput.value);
    const restored = containerEl.querySelector<HTMLInputElement>('.hp-filter');
    if (restored) {
      restored.focus();
      restored.setSelectionRange(restored.value.length, restored.value.length);
    }
  });
  head.append(titleWrap, filterInput);

  const tiersWrap = h('div', { class: 'hp-tiers' });
  let totalShown = 0;
  for (const tier of plate.tiers) {
    const filtered = q
      ? tier.items.filter((it) => it.label.toLowerCase().includes(q) || it.identifier.toLowerCase().includes(q))
      : tier.items;
    if (filtered.length === 0) continue;
    totalShown += filtered.length;

    const sec = h('section', { class: 'hp-tier' });
    sec.appendChild(h('div', { class: 'hp-tier-label' }, `${tier.label} (${filtered.length})`));
    const grid = h('div', { class: 'hp-grid' });
    for (const item of filtered) {
      const cell = h('button', {
        type: 'button',
        class: 'hp-cell',
        'data-hp-id': item.id,
        title: `${item.identifier} (${item.degIn} in / ${item.degOut} out)`
      });
      cell.append(
        h('span', { class: 'hp-cell-name' }, item.label),
        h('span', { class: 'hp-cell-deg' }, `${item.degIn}↓ ${item.degOut}↑`)
      );
      cell.addEventListener('click', () => onSelectUnit(item.id));
      grid.appendChild(cell);
    }
    sec.appendChild(grid);
    tiersWrap.appendChild(sec);
  }

  if (totalShown === 0) {
    tiersWrap.appendChild(h('div', { class: 'hp-empty' }, `No subclasses matching "${filter}".`));
  }
  containerEl.replaceChildren(head, tiersWrap);
}

export interface AtlasMatrixRenderContext {
  containerEl: HTMLElement;
  data: OverviewMatrixData;
  filter: string;
  sort: MatrixSortKey;
  onFilterChange: (nextFilter: string) => void;
  onSortChange: (nextSort: MatrixSortKey) => void;
  onDrillContainer: (containerName: string) => void;
}

export function renderAtlasMatrix(ctx: AtlasMatrixRenderContext): void {
  const { containerEl, data, filter, sort, onFilterChange, onSortChange, onDrillContainer } = ctx;
  const totalEdges = data.totalInternalEdges + data.totalCrossEdges;
  const crossPct = totalEdges > 0 ? Math.round((100 * data.totalCrossEdges) / totalEdges) : 0;

  const summary = h('div', { class: 'atlas-summary' });
  const leftStats = h('div', { class: 'ov-group' });
  leftStats.append(
    h('strong', { class: 'atlas-title' }, `${data.totalContainers} ${data.groupingMode} boundaries`),
    h('span', { class: 'ov-metric m-good' }, `${data.totalInternalEdges.toLocaleString()} internal`),
    h('span', { class: `ov-metric ${crossPct >= 50 ? 'm-warn' : ''}` }, `${data.totalCrossEdges.toLocaleString()} cross-boundary (${crossPct}%)`)
  );
  summary.append(leftStats);

  const grid = h('div', { class: 'atlas-grid' });

  // Left panel: Pure-SVG Top-20 Container Coupling Matrix (DSM)
  const dsmPanel = h('div', { class: 'dsm-panel' });
  dsmPanel.appendChild(h('div', { class: 'hp-tier-label' }, `Top-${data.topMatrixNames.length} Container Coupling Matrix (row → col)`));

  const n = Math.max(1, data.topMatrixNames.length);
  const margin = 92;
  const board = 240;
  const cell = board / n;
  const sizeW = margin + board + 40;
  const sizeH = margin + board + 10;

  const dsmSvg = svgEl('svg', { class: 'dsm-svg', viewBox: `0 0 ${sizeW} ${sizeH}`, role: 'img', 'aria-label': 'Container coupling matrix' });
  const readout = h('div', { class: 'dsm-readout' }, 'Hover a cell to inspect · click to drill in');

  const hlRow = svgEl('rect', { x: margin, y: margin, width: board, height: cell, class: 'dsm-hl hidden' });
  const hlCol = svgEl('rect', { x: margin, y: margin, width: cell, height: board, class: 'dsm-hl hidden' });

  for (let i = 0; i < data.topMatrixNames.length; i++) {
    const name = data.topMatrixNames[i]!;
    const pos = margin + i * cell;
    dsmSvg.appendChild(svgEl('line', { x1: margin, y1: pos, x2: margin + board, y2: pos, class: 'dsm-grid-line' }));
    dsmSvg.appendChild(svgEl('line', { x1: pos, y1: margin, x2: pos, y2: margin + board, class: 'dsm-grid-line' }));

    const shortLbl = truncateText(name, 13);
    const rowTxt = svgEl('text', { x: margin - 5, y: pos + cell * 0.72, 'text-anchor': 'end', class: 'dsm-lbl' }, shortLbl);
    const colTxt = svgEl(
      'text',
      { x: 0, y: 0, transform: `translate(${(pos + cell * 0.72).toFixed(1)}, ${margin - 5}) rotate(-52)`, 'text-anchor': 'start', class: 'dsm-lbl' },
      shortLbl
    );
    const onLblEnter = () => {
      hlRow.setAttribute('y', String(pos));
      hlCol.setAttribute('x', String(pos));
      hlRow.classList.remove('hidden');
      hlCol.classList.remove('hidden');
      const cStat = data.containers.find((c) => c.name === name);
      readout.textContent = cStat
        ? `${name}: ${cStat.unitCount} units · ${cStat.cohesionPct}% cohesion · ${cStat.leakIn}← / ${cStat.leakOut}→`
        : name;
    };
    const onLblClick = () => onDrillContainer(name);
    rowTxt.addEventListener('mouseenter', onLblEnter);
    colTxt.addEventListener('mouseenter', onLblEnter);
    rowTxt.addEventListener('click', onLblClick);
    colTxt.addEventListener('click', onLblClick);
    dsmSvg.append(rowTxt, colTxt);
    dsmSvg.appendChild(svgEl('circle', { cx: pos + cell / 2, cy: pos + cell / 2, r: 2.2, class: 'dsm-diag' }));
  }

  dsmSvg.appendChild(svgEl('rect', { x: margin, y: margin, width: board, height: board, class: 'dsm-frame' }));
  dsmSvg.append(hlRow, hlCol);

  const maxW = Math.max(1, ...data.matrixCells.map((c) => c.weight));
  for (const mc of data.matrixCells) {
    const x = margin + mc.col * cell + 1.4;
    const y = margin + mc.row * cell + 1.4;
    const w = Math.max(2, cell - 2.8);
    const tier = mc.weight >= maxW * 0.5 ? 'heavy' : mc.weight >= maxW * 0.2 ? 'mid' : 'light';
    const cellEl = svgEl('rect', {
      x: x.toFixed(1),
      y: y.toFixed(1),
      width: w.toFixed(1),
      height: w.toFixed(1),
      rx: 1.5,
      class: `dsm-cell tier-${tier}${mc.asyncCount > mc.weight / 2 ? ' async' : ''}`
    });
    const srcName = data.topMatrixNames[mc.row]!;
    const tgtName = data.topMatrixNames[mc.col]!;
    cellEl.addEventListener('mouseenter', () => {
      hlRow.setAttribute('y', String(margin + mc.row * cell));
      hlCol.setAttribute('x', String(margin + mc.col * cell));
      hlRow.classList.remove('hidden');
      hlCol.classList.remove('hidden');
      readout.textContent = `${srcName} → ${tgtName}: ${mc.weight} ${mc.weight === 1 ? 'edge' : 'edges'} · click to drill`;
    });
    cellEl.addEventListener('click', () => onDrillContainer(tgtName));
    dsmSvg.appendChild(cellEl);
  }

  dsmSvg.addEventListener('mouseleave', () => {
    hlRow.classList.add('hidden');
    hlCol.classList.add('hidden');
  });

  dsmPanel.append(dsmSvg, readout);

  // Right panel: Searchable & Sortable All-Containers Boundary Health Directory
  const dirPanel = h('div', { class: 'dir-panel' });
  const dirTop = h('div', { class: 'dir-controls' });
  const dirFilterInput = h('input', {
    type: 'search',
    class: 'hp-filter',
    placeholder: `Filter all ${data.totalContainers} containers…`,
    value: filter,
    'aria-label': 'Filter containers'
  });
  dirFilterInput.addEventListener('input', () => {
    onFilterChange(dirFilterInput.value);
    const restored = containerEl.querySelector<HTMLInputElement>('.dir-panel .hp-filter');
    if (restored) {
      restored.focus();
      restored.setSelectionRange(restored.value.length, restored.value.length);
    }
  });

  const sortSeg = h('div', { class: 'seg', role: 'group', 'aria-label': 'Sort containers' });
  const sortOptions: Array<[MatrixSortKey, string]> = [
    ['leaks', 'Leaks'],
    ['cohesion', 'Cohesion'],
    ['units', 'Units'],
    ...(data.hasDatabaseTables ? ([['fk', 'FKs']] as Array<[MatrixSortKey, string]>) : [])
  ];
  for (const [sid, sLbl] of sortOptions) {
    const b = h('button', { type: 'button', 'aria-pressed': String(sort === sid) }, sLbl);
    b.addEventListener('click', () => onSortChange(sid));
    sortSeg.appendChild(b);
  }
  dirTop.append(dirFilterInput, sortSeg);

  const q = filter.trim().toLowerCase();
  const rows = data.containers
    .filter((c) => !q || c.name.toLowerCase().includes(q))
    .sort((a, b) => {
      if (sort === 'cohesion') return a.cohesionPct - b.cohesionPct || (b.leakIn + b.leakOut) - (a.leakIn + a.leakOut);
      if (sort === 'units') return b.unitCount - a.unitCount;
      if (sort === 'fk') return b.externalFkCount - a.externalFkCount || b.leakIn - a.leakIn;
      return (b.leakIn + b.leakOut) - (a.leakIn + a.leakOut) || b.unitCount - a.unitCount;
    });

  const list = h('div', { class: 'dir-list', role: 'list', 'aria-label': 'Container boundary health list' });
  const listHead = h('div', { class: 'dir-head', 'aria-hidden': 'true' });
  listHead.append(
    h('span', {}, 'Container'),
    h('span', { class: 'dir-head-r', title: 'Total units inside this container' }, 'Units'),
    h('span', { class: 'dir-head-r', title: 'Percentage of edges staying internal to this container' }, 'Cohesion'),
    h(
      'span',
      { class: 'dir-head-r', title: 'Incoming ← / outgoing → cross-boundary leaks and incoming external foreign keys' },
      data.hasDatabaseTables ? 'Leaks · FKs' : 'Leaks'
    )
  );
  list.appendChild(listHead);
  for (const c of rows.slice(0, 150)) {
    const rowBtn = h('button', {
      type: 'button',
      class: 'dir-row',
      role: 'listitem',
      'data-container-name': c.name
    });
    const cohCls = c.cohesionPct < 25 ? 'coh-low' : c.cohesionPct < 55 ? 'coh-mid' : 'coh-ok';
    const rightMeta = data.hasDatabaseTables && c.externalFkCount > 0
      ? `${c.leakIn}← ${c.leakOut}→ · ${c.externalFkCount} FK`
      : `${c.leakIn}← ${c.leakOut}→`;
    rowBtn.append(
      h('span', { class: 'dir-name' }, c.name),
      h('span', { class: 'dir-units' }, `${c.unitCount}u`),
      h('span', { class: `dir-coh ${cohCls}` }, `${c.cohesionPct}%`),
      h('span', { class: 'dir-leaks' }, rightMeta)
    );
    rowBtn.addEventListener('click', () => onDrillContainer(c.name));
    list.appendChild(rowBtn);
  }
  if (rows.length > 150) {
    list.appendChild(h('div', { class: 'hp-empty' }, `Showing 150 of ${rows.length} — filter above to jump to any container.`));
  }

  dirPanel.append(dirTop, list);
  grid.append(dsmPanel, dirPanel);
  containerEl.replaceChildren(summary, grid);
}
