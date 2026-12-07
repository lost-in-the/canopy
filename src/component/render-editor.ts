import {
  type ArchGraphV1,
  type ArchSliceV1,
  type DiffDraft,
  type DiffOperation,
  describeDiffOperation,
  draftAddEdge,
  draftAddNode,
  draftAddNote,
  draftCanRedo,
  draftCanUndo,
  draftDeleteOp,
  draftMoveNode,
  draftRemoveEdge,
  draftRemoveNode,
  draftRewireEdge,
  draftUpdateNode,
  type GroupingMode,
  getPreset,
  type OpApplyResult
} from '../core/index.ts';
import { h } from './dom.ts';

export type EditorTab = 'selected' | 'add-node' | 'add-edge';

export interface OperationTarget {
  nodeIds: string[];
  edgeId?: string;
}

export interface EditorPanelContext {
  root: ShadowRoot;
  diffDraft: DiffDraft;
  getDraft: () => DiffDraft | null;
  getAppliedGraph: () => ArchGraphV1 | null;
  lastOpResults: OpApplyResult[];
  editorTab: EditorTab;
  presetId: string;
  groupingMode: GroupingMode;
  activeContainerName: string | null;
  knownGroups: string[];
  baseGraph: ArchGraphV1 | null;
  appliedGraph: ArchGraphV1 | null;
  currentSlice: ArchSliceV1 | null;
  selectedNodeId: string | null;
  edTitleInputEl: HTMLInputElement;
  edBadgeEl: HTMLElement;
  edUndoBtnEl: HTMLButtonElement;
  edRedoBtnEl: HTMLButtonElement;
  edResetBtnEl: HTMLButtonElement;
  edBodyEl: HTMLElement;
  edOpListEl: HTMLElement;
  onSelectNode: (nodeId: string) => void;
  onCommitDraft: (draft: DiffDraft, announcement: string) => void;
  onNotice: (text: string | null, isError?: boolean) => void;
  resolveOperationTarget: (op: DiffOperation) => OperationTarget;
  onHoverOp: (target: OperationTarget | null) => void;
  onFocusOp: (target: OperationTarget) => void;
}

export function renderEditorPanelView(ctx: EditorPanelContext): void {
  if (ctx.root.activeElement !== ctx.edTitleInputEl) {
    ctx.edTitleInputEl.value = ctx.diffDraft.title;
  }
  const opCount = ctx.diffDraft.operations.length;
  const conflicts = ctx.lastOpResults.filter((r) => r.status !== 'applied').length;
  ctx.edBadgeEl.textContent =
    conflicts > 0 ? `${opCount} ops · ${conflicts} conflict` : `${opCount} ${opCount === 1 ? 'op' : 'ops'}`;
  ctx.edBadgeEl.classList.toggle('conflict', conflicts > 0);
  ctx.edUndoBtnEl.disabled = !draftCanUndo(ctx.diffDraft);
  ctx.edRedoBtnEl.disabled = !draftCanRedo(ctx.diffDraft);
  ctx.edResetBtnEl.disabled = opCount === 0;

  renderEditorBodyView(ctx);
  renderEditorLedgerView(ctx);
}

export function renderEditorBodyView(ctx: EditorPanelContext): void {
  ctx.edBodyEl.replaceChildren();

  if (ctx.editorTab === 'add-node') {
    renderAddNodeForm(ctx);
    return;
  }
  if (ctx.editorTab === 'add-edge') {
    renderAddEdgeForm(ctx);
    return;
  }
  renderSelectedNodeEditor(ctx);
}

function renderAddNodeForm(ctx: EditorPanelContext): void {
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
  const preset = getPreset(ctx.presetId);
  for (const [id, style] of Object.entries(preset.kinds)) {
    if (id === 'tail' || id === 'proposed' || id === 'environment') continue;
    kindSelect.appendChild(h('option', { value: id }, style.label));
  }
  kindSelect.value = Object.hasOwn(preset.kinds, 'service') ? 'service' : preset.defaultKind;
  fKind.appendChild(kindSelect);

  const fGroup = h('div', { class: 'ed-field' });
  const groupLabel =
    ctx.groupingMode === 'domainCluster' ? 'Domain' : ctx.groupingMode === 'package' ? 'Package' : 'Namespace';
  fGroup.appendChild(h('label', { class: 'ed-label', for: 'ed-node-group' }, groupLabel));
  const groupInput = h('input', {
    id: 'ed-node-group',
    type: 'text',
    class: 'ed-input',
    list: 'ed-group-datalist',
    placeholder: 'Domain / group...'
  });
  groupInput.value = ctx.activeContainerName ?? ctx.knownGroups[0] ?? 'Core';
  const dl = h('datalist', { id: 'ed-group-datalist' });
  for (const g of ctx.knownGroups) dl.appendChild(h('option', { value: g }));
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
    const currentDraft = ctx.getDraft();
    if (!currentDraft) return;
    const identifier = identInput.value.trim();
    if (!identifier) return;
    const groupVal = groupInput.value.trim();
    const memberships: Partial<Record<GroupingMode, string>> = groupVal ? { [ctx.groupingMode]: groupVal } : {};
    const { draft, nodeId } = draftAddNode(currentDraft, {
      identifier,
      type: kindSelect.value,
      memberships,
      rationale: ratInput.value
    });
    ctx.onSelectNode(nodeId);
    identInput.value = '';
    ratInput.value = '';
    ctx.onCommitDraft(draft, `Proposed node ${identifier}`);
  });

  form.append(fIdent, row, fRat, submitBtn);
  ctx.edBodyEl.appendChild(form);
}

function renderAddEdgeForm(ctx: EditorPanelContext): void {
  const visibleUnits = (ctx.currentSlice?.nodes ?? []).filter((n) => !n.synthetic && n.status !== 'removed');
  if (visibleUnits.length < 2) {
    ctx.edBodyEl.appendChild(
      h(
        'div',
        { class: 'ed-hint' },
        'Drill into a domain or neighborhood with at least 2 unit cards to propose a connection.'
      )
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
  if (ctx.selectedNodeId && visibleUnits.some((u) => u.id === ctx.selectedNodeId)) {
    srcSelect.value = ctx.selectedNodeId;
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
    const currentDraft = ctx.getDraft();
    const currentGraph = ctx.getAppliedGraph();
    if (!currentDraft || !currentGraph) return;
    if (srcSelect.value === tgtSelect.value) {
      ctx.onNotice('Choose two different nodes for a proposed edge.', true);
      return;
    }
    try {
      const { draft } = draftAddEdge(currentDraft, currentGraph, {
        source: srcSelect.value,
        target: tgtSelect.value,
        via: viaSelect.value,
        async: asyncCheck.checked,
        rationale: ratInput.value
      });
      ratInput.value = '';
      ctx.onCommitDraft(draft, `Proposed ${viaSelect.value} edge`);
    } catch (err) {
      ctx.onNotice(err instanceof Error ? err.message : 'Failed to add edge', true);
    }
  });

  form.append(fSrc, fTgt, row, fRat, submitBtn);
  ctx.edBodyEl.appendChild(form);
}

function renderSelectedNodeEditor(ctx: EditorPanelContext): void {
  const selId = ctx.selectedNodeId;
  const sn = selId ? ctx.currentSlice?.nodes.find((n) => n.id === selId) : null;
  if (!sn) {
    ctx.edBodyEl.appendChild(
      h(
        'div',
        { class: 'ed-hint' },
        'Click any unit card to rename, reassign ownership, add a note, remove it, or edit its edges — or switch to + Node / + Edge above.'
      )
    );
    return;
  }

  if (sn.synthetic) {
    const box = h(
      'div',
      { class: 'ed-hint' },
      `${sn.label} is a grouped container (${sn.unitCount ?? 0} units). Click it on the canvas to drill in, or use + Node to propose a new unit inside it.`
    );
    ctx.edBodyEl.appendChild(box);
    return;
  }

  const fullNode = ctx.appliedGraph?.nodes.find((n) => n.id === sn.id);
  const cardHeader = h('div', { class: 'ed-selected-card' });
  cardHeader.append(h('span', {}, sn.label), h('span', {}, sn.type));
  ctx.edBodyEl.appendChild(cardHeader);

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
    const currentDraft = ctx.getDraft();
    if (!currentDraft || !labelInput.value.trim() || labelInput.value.trim() === sn.label) return;
    const { draft } = draftUpdateNode(currentDraft, {
      nodeId: sn.id,
      patch: { label: labelInput.value.trim() },
      rationale: `Rename ${sn.label} to ${labelInput.value.trim()}`
    });
    ctx.onCommitDraft(draft, `Renamed ${sn.label}`);
  });
  renameForm.append(labelInput, renameBtn);
  ctx.edBodyEl.appendChild(renameForm);

  // Explicit ownership reassignment (move_node)
  const moveForm = h('form', { class: 'ed-row', 'data-ed-form': 'move-node' });
  const moveSelect = h('select', { class: 'ed-select', 'aria-label': `Reassign ${ctx.groupingMode}` });
  const curGroup = fullNode?.memberships?.[ctx.groupingMode] ?? '';
  for (const g of ctx.knownGroups) {
    const opt = h('option', { value: g }, g);
    if (g === curGroup) opt.selected = true;
    moveSelect.appendChild(opt);
  }
  const moveBtn = h('button', { type: 'submit', class: 'ed-btn-sm' }, 'Move');
  moveForm.addEventListener('submit', (ev) => {
    ev.preventDefault();
    const currentDraft = ctx.getDraft();
    if (!currentDraft || !moveSelect.value || moveSelect.value === curGroup) return;
    const { draft } = draftMoveNode(currentDraft, {
      nodeId: sn.id,
      groupingMode: ctx.groupingMode,
      newParentGroup: moveSelect.value,
      expect: { parentGroup: curGroup || null },
      rationale: `Reassign ${sn.label} ownership to ${moveSelect.value}`
    });
    ctx.onCommitDraft(draft, `Moved ${sn.label} to ${moveSelect.value}`);
  });
  moveForm.append(moveSelect, moveBtn);
  ctx.edBodyEl.appendChild(moveForm);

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
    const currentDraft = ctx.getDraft();
    if (!currentDraft || !noteInput.value.trim()) return;
    const { draft } = draftAddNote(currentDraft, {
      targetId: sn.id,
      text: noteInput.value.trim()
    });
    noteInput.value = '';
    ctx.onCommitDraft(draft, `Added note on ${sn.label}`);
  });
  noteForm.append(noteInput, noteBtn);
  ctx.edBodyEl.appendChild(noteForm);

  // Connected edges in current slice (quick Make Async / Remove Edge)
  const sliceNodes = new Map((ctx.currentSlice?.nodes ?? []).map((n) => [n.id, n.label]));
  const attachedEdges = (ctx.currentSlice?.edges ?? []).filter(
    (e) => !e.synthetic && e.status !== 'removed' && (e.source === sn.id || e.target === sn.id)
  );
  if (attachedEdges.length > 0) {
    ctx.edBodyEl.appendChild(h('hr', { class: 'ed-divider' }));
    ctx.edBodyEl.appendChild(h('span', { class: 'ed-label' }, `Connected Edges (${attachedEdges.length})`));
    const edgeList = h('div', { class: 'ed-edge-list' });
    for (const e of attachedEdges.slice(0, 6)) {
      const isOut = e.source === sn.id;
      const peer = sliceNodes.get(isOut ? e.target : e.source) ?? (isOut ? e.target : e.source);
      const row = h('div', { class: 'ed-edge-item' });
      row.appendChild(h('span', { class: 'ed-edge-lbl' }, `${isOut ? '→' : '←'} ${peer} (${e.via ?? 'call'})`));
      if (!e.async) {
        const asyncBtn = h(
          'button',
          { type: 'button', class: 'ed-btn-sm', 'data-ed-edge-async': e.id, title: 'Convert to async hop' },
          'Async'
        );
        asyncBtn.addEventListener('click', () => {
          const currentDraft = ctx.getDraft();
          if (!currentDraft) return;
          const { draft } = draftRewireEdge(currentDraft, {
            edgeId: e.id,
            expect: { source: e.source, target: e.target },
            newVia: 'enqueue',
            newAsync: true,
            rationale: `Make ${sn.label} → ${peer} asynchronous`
          });
          ctx.onCommitDraft(draft, `Made edge to ${peer} async`);
        });
        row.appendChild(asyncBtn);
      }
      const delBtn = h(
        'button',
        { type: 'button', class: 'ed-btn-sm', 'data-ed-edge-remove': e.id, title: 'Propose removing this edge' },
        '×'
      );
      delBtn.addEventListener('click', () => {
        const currentDraft = ctx.getDraft();
        if (!currentDraft) return;
        const { draft } = draftRemoveEdge(currentDraft, {
          edgeId: e.id,
          expect: { source: e.source, target: e.target },
          rationale: `Remove ${e.via ?? 'call'} edge to ${peer}`
        });
        ctx.onCommitDraft(draft, `Proposed removing edge to ${peer}`);
      });
      row.appendChild(delBtn);
      edgeList.appendChild(row);
    }
    ctx.edBodyEl.appendChild(edgeList);
  }

  // Remove Node action
  if (sn.status !== 'removed') {
    ctx.edBodyEl.appendChild(h('hr', { class: 'ed-divider' }));
    const rmBtn = h(
      'button',
      { type: 'button', class: 'ed-btn-danger', 'data-ed-action': 'remove-node' },
      `Propose Removing ${sn.label}`
    );
    rmBtn.addEventListener('click', () => {
      const currentDraft = ctx.getDraft();
      if (!currentDraft) return;
      const { draft } = draftRemoveNode(currentDraft, {
        nodeId: sn.id,
        cascade: 'edges',
        rationale: `Retire ${sn.label}`
      });
      ctx.onCommitDraft(draft, `Proposed removing ${sn.label}`);
    });
    ctx.edBodyEl.appendChild(rmBtn);
  }
}

export function renderEditorLedgerView(ctx: EditorPanelContext): void {
  ctx.edOpListEl.replaceChildren();
  if (ctx.diffDraft.operations.length === 0) {
    ctx.edOpListEl.appendChild(
      h(
        'li',
        { class: 'ed-hint' },
        'No operations yet. Add a node, propose an edge, or click a card to start drafting a to-be architecture diff.'
      )
    );
    return;
  }

  const labelMap = new Map<string, string>();
  for (const n of ctx.appliedGraph?.nodes ?? []) labelMap.set(n.id, n.label ?? n.identifier);
  for (const n of ctx.baseGraph?.nodes ?? []) {
    if (!labelMap.has(n.id)) labelMap.set(n.id, n.label ?? n.identifier);
  }
  const edgeLabelMap = new Map<string, string>();
  for (const e of [...(ctx.baseGraph?.edges ?? []), ...(ctx.appliedGraph?.edges ?? [])]) {
    if (!edgeLabelMap.has(e.id)) {
      const s = labelMap.get(e.source) ?? e.source.slice(0, 10);
      const t = labelMap.get(e.target) ?? e.target.slice(0, 10);
      edgeLabelMap.set(e.id, `${s} → ${t} (${e.via})`);
    }
  }
  const resultMap = new Map(ctx.lastOpResults.map((r) => [r.opId, r]));

  for (const op of ctx.diffDraft.operations) {
    const desc = describeDiffOperation(
      op,
      (id) => labelMap.get(id) ?? id.slice(0, 12),
      (eid) => edgeLabelMap.get(eid)
    );
    const res = resultMap.get(op.opId);
    const hasConflict = Boolean(res && res.status !== 'applied');
    const li = h('li', { class: `ed-op${hasConflict ? ' has-conflict' : ''}`, 'data-op-id': op.opId });
    const opTarget = ctx.resolveOperationTarget(op);
    const main = h('button', {
      type: 'button',
      class: 'ed-op-main ed-op-btn',
      title: 'Click to focus this change on the canvas'
    });
    const top = h('div', { class: 'ed-op-top' });
    top.append(
      h('span', { class: `ed-op-badge kind-${desc.kind}` }, desc.badge),
      h('span', { class: 'ed-op-text' }, desc.summary)
    );
    main.appendChild(top);
    if ('rationale' in op && op.rationale) {
      main.appendChild(h('span', { class: 'ed-op-rat' }, op.rationale));
    }
    if (hasConflict && res?.message) {
      main.appendChild(h('span', { class: 'ed-op-err' }, `${res.status}: ${res.message}`));
    }
    main.addEventListener('mouseenter', () => ctx.onHoverOp(opTarget));
    main.addEventListener('mouseleave', () => ctx.onHoverOp(null));
    main.addEventListener('click', () => ctx.onFocusOp(opTarget));
    const del = h(
      'button',
      {
        type: 'button',
        class: 'ed-op-del',
        'aria-label': `Remove operation ${desc.summary}`,
        title: 'Remove this operation'
      },
      '×'
    );
    del.addEventListener('click', (ev) => {
      ev.stopPropagation();
      const currentDraft = ctx.getDraft();
      if (!currentDraft) return;
      ctx.onCommitDraft(draftDeleteOp(currentDraft, op.opId), `Removed ${desc.badge}`);
    });
    li.append(main, del);
    ctx.edOpListEl.appendChild(li);
  }
}
