import {
  compareCodePoints,
  syntheticBundleId,
  syntheticGroupId,
  syntheticHubBucketId,
  syntheticTailId
} from './ids.ts';
import type {
  ArchEdge,
  ArchGraphV1,
  ArchNode,
  ArchSliceV1,
  GroupingMode,
  HubPlateData,
  HubPlateItem,
  OverviewMatrixContainer,
  OverviewMatrixData,
  PathResult,
  SliceEdge,
  SliceNode,
  SliceNodeFacets,
  SnapshotBindingCertificate,
  UnloadedStub
} from './types.ts';

const DEFAULT_HUB_THRESHOLD = 40;
const UNASSIGNED_GROUP = '(unassigned)';

export interface OverviewOptions {
  groupingMode?: GroupingMode;
  maxGroups?: number;
  maxEdges?: number;
  includeRemoved?: boolean;
}

export interface FullSliceOptions {
  groupingMode?: GroupingMode;
  maxNodes?: number;
  maxEdges?: number;
  includeRemoved?: boolean;
  diffFocus?: boolean;
}

export interface ContainerOptions {
  groupingMode?: GroupingMode;
  containerName: string;
  maxNodes?: number;
  maxEdges?: number;
  includeRemoved?: boolean;
  /** When true and the container has diff changes, focus on changed units + their 1-hop neighbors. */
  diffFocus?: boolean;
  /** When true, fold strict 1:1 structural plumbing (single-owner tables/routes/views, base-class parents, concerns) onto their owning behavioral cards as facets. */
  plumbingFold?: boolean;
  /** When false, hide non-diff external proxy cards and their cross-boundary wires (diff-touched externals always stay visible). Defaults to true in pure core API. */
  showExternals?: boolean;
}

export interface NeighborhoodOptions {
  nodeId: string;
  groupingMode?: GroupingMode;
  depth?: number;
  direction?: 'both' | 'in' | 'out';
  nodeBudget?: number;
  edgeBudget?: number;
  hubThreshold?: number;
  includeRemoved?: boolean;
  /** When true, fold strict 1:1 structural plumbing onto owning cards as docked facets. */
  plumbingFold?: boolean;
}

function encodeHubCursor(hubId: string, dir: 'in' | 'out', via: string, mode: GroupingMode, group: string, offset: number): string {
  return [
    'hub',
    encodeURIComponent(hubId),
    dir,
    encodeURIComponent(via),
    mode,
    encodeURIComponent(group),
    String(offset)
  ].join(':');
}

function decodeHubCursor(cursor: string): {
  hubId: string;
  dir: 'in' | 'out';
  via: string;
  mode: GroupingMode;
  group: string;
  offset: number;
} | null {
  const parts = cursor.split(':');
  if (parts.length !== 7 || parts[0] !== 'hub') return null;
  const dir = parts[2];
  if (dir !== 'in' && dir !== 'out') return null;
  return {
    hubId: decodeURIComponent(parts[1]!),
    dir,
    via: decodeURIComponent(parts[3]!),
    mode: (parts[4] as GroupingMode) || 'package',
    group: decodeURIComponent(parts[5]!),
    offset: Math.max(0, Number(parts[6]) || 0)
  };
}

export function encodeContainerCursor(mode: GroupingMode, containerName: string): string {
  return `container:${mode}:${encodeURIComponent(containerName)}`;
}

export function decodeContainerCursor(cursor: string): { mode: GroupingMode; containerName: string } | null {
  if (!cursor.startsWith('container:')) return null;
  const parts = cursor.split(':');
  if (parts.length !== 3) return null;
  return {
    mode: (parts[1] as GroupingMode) || 'domainCluster',
    containerName: decodeURIComponent(parts[2]!)
  };
}

/**
 * Pure, DOM-free in-memory graph index engineered for 10,000+ unit monoliths.
 * Uses deterministic code-point sorting (never locale-dependent) and safe URI-encoded cursors.
 */
export class GraphIndex {
  readonly graph: ArchGraphV1;
  private nodeById = new Map<string, ArchNode>();
  private outEdges = new Map<string, ArchEdge[]>();
  private inEdges = new Map<string, ArchEdge[]>();
  private facetsByOwner = new Map<string, SliceNodeFacets>();
  private foldedOwnerOf = new Map<string, string>();
  private pureInheritanceHubs = new Set<string>();

  constructor(graph: ArchGraphV1) {
    this.graph = graph;
    for (const n of graph.nodes) {
      this.nodeById.set(n.id, n);
    }
    for (const e of graph.edges) {
      let o = this.outEdges.get(e.source);
      if (!o) { o = []; this.outEdges.set(e.source, o); }
      o.push(e);

      let inc = this.inEdges.get(e.target);
      if (!inc) { inc = []; this.inEdges.set(e.target, inc); }
      inc.push(e);
    }
    this.buildPlumbingIndex();
  }

  /**
   * Precomputes strict 1:1 structural plumbing ownership (tables, routes, views,
   * base-class parents, and concerns). Shared tables/routes/views (2+ owners) are NEVER folded.
   */
  private buildPlumbingIndex(): void {
    const ensureFacet = (ownerId: string): SliceNodeFacets => {
      let f = this.facetsByOwner.get(ownerId);
      if (!f) {
        f = { foldedCount: 0 };
        this.facetsByOwner.set(ownerId, f);
      }
      return f;
    };

    // Detect pure inheritance base hubs (>= 12 incoming inheritance edges, 0 non-inheritance live edges)
    for (const n of this.graph.nodes) {
      if (n.status === 'removed') continue;
      const inc = (this.inEdges.get(n.id) ?? []).filter((e) => e.status !== 'removed');
      const out = (this.outEdges.get(n.id) ?? []).filter((e) => e.status !== 'removed');
      const inhIn = inc.filter((e) => e.via === 'inheritance').length;
      const nonInh = inc.length - inhIn + out.filter((e) => e.via !== 'inheritance').length;
      if (inhIn >= 12 && nonInh === 0) {
        this.pureInheritanceHubs.add(n.id);
      }
    }

    // Track owners per candidate plumbing node so only true 1:1 owned nodes fold
    const tableOwners = new Map<string, Set<string>>();
    const routeOwners = new Map<string, Set<string>>();
    const viewOwners = new Map<string, Set<string>>();

    for (const e of this.graph.edges) {
      if (e.status === 'removed') continue;
      const src = this.nodeById.get(e.source);
      const tgt = this.nodeById.get(e.target);
      if (!src || !tgt) continue;
      if (e.via === 'table' && (tgt.type === 'database_table' || tgt.type === 'table')) {
        let s = tableOwners.get(tgt.id);
        if (!s) { s = new Set(); tableOwners.set(tgt.id, s); }
        s.add(src.id);
      } else if (e.via === 'route_dispatch' && src.type === 'route') {
        let s = routeOwners.get(src.id);
        if (!s) { s = new Set(); routeOwners.set(src.id, s); }
        s.add(tgt.id);
      } else if (e.via === 'view_render' && src.type === 'view_template') {
        let s = viewOwners.get(src.id);
        if (!s) { s = new Set(); viewOwners.set(src.id, s); }
        s.add(tgt.id);
      } else if (e.via === 'inheritance' && this.pureInheritanceHubs.has(tgt.id)) {
        const f = ensureFacet(src.id);
        f.parent = tgt.label ?? tgt.identifier;
      } else if (e.via === 'include' && tgt.type === 'concern') {
        const f = ensureFacet(src.id);
        if (!f.concerns) f.concerns = [];
        const cLbl = tgt.label ?? tgt.identifier;
        if (!f.concerns.includes(cLbl)) f.concerns.push(cLbl);
      }
    }

    for (const [tblId, owners] of tableOwners) {
      if (owners.size !== 1) continue; // NEVER fold shared tables!
      const tbl = this.nodeById.get(tblId);
      if (!tbl || (tbl.status && tbl.status !== 'existing')) continue;
      const ownerId = [...owners][0]!;
      const f = ensureFacet(ownerId);
      f.table = (tbl.label ?? tbl.identifier).replace(/^table:/, '');
      f.foldedCount++;
      this.foldedOwnerOf.set(tblId, ownerId);
    }
    for (const [rtId, owners] of routeOwners) {
      if (owners.size !== 1) continue;
      const rt = this.nodeById.get(rtId);
      if (!rt || (rt.status && rt.status !== 'existing')) continue;
      const ownerId = [...owners][0]!;
      const f = ensureFacet(ownerId);
      if (!f.routes) f.routes = [];
      f.routes.push(rt.label ?? rt.identifier);
      f.foldedCount++;
      this.foldedOwnerOf.set(rtId, ownerId);
    }
    for (const [vwId, owners] of viewOwners) {
      if (owners.size !== 1) continue;
      const vw = this.nodeById.get(vwId);
      if (!vw || (vw.status && vw.status !== 'existing')) continue;
      const ownerId = [...owners][0]!;
      const f = ensureFacet(ownerId);
      if (!f.views) f.views = [];
      f.views.push(vw.label ?? vw.identifier);
      f.foldedCount++;
      this.foldedOwnerOf.set(vwId, ownerId);
    }
    for (const f of this.facetsByOwner.values()) {
      f.routes?.sort(compareCodePoints);
      f.views?.sort(compareCodePoints);
      f.concerns?.sort(compareCodePoints);
    }
  }

  /** Returns the owning behavioral unit ID if `nodeId` is a strict 1:1 folded plumbing unit. */
  resolveFoldedOwner(nodeId: string): string | null {
    return this.foldedOwnerOf.get(nodeId) ?? null;
  }

  inDegree(id: string): number {
    let count = 0;
    for (const e of this.inEdges.get(id) ?? []) if (e.status !== 'removed') count++;
    return count;
  }

  outDegree(id: string): number {
    let count = 0;
    for (const e of this.outEdges.get(id) ?? []) if (e.status !== 'removed') count++;
    return count;
  }

  private behavioralDegree(id: string): { degIn: number; degOut: number } {
    let degIn = 0;
    let degOut = 0;
    for (const e of this.inEdges.get(id) ?? []) {
      if (
        e.status === 'removed' ||
        e.via === 'inheritance' ||
        e.via === 'route_dispatch' ||
        e.via === 'view_render' ||
        e.via === 'table' ||
        e.via === 'drawn_in'
      ) continue;
      degIn++;
    }
    for (const e of this.outEdges.get(id) ?? []) {
      if (
        e.status === 'removed' ||
        e.via === 'inheritance' ||
        e.via === 'route_dispatch' ||
        e.via === 'view_render' ||
        e.via === 'table' ||
        e.via === 'drawn_in'
      ) continue;
      degOut++;
    }
    return { degIn, degOut };
  }

  private buildHubPlate(focus: ArchNode): HubPlateData | undefined {
    if (!this.pureInheritanceHubs.has(focus.id)) return undefined;
    const subIds = new Set<string>();
    for (const e of this.inEdges.get(focus.id) ?? []) {
      if (e.status !== 'removed' && e.via === 'inheritance' && e.source !== focus.id) {
        subIds.add(e.source);
      }
    }
    if (subIds.size < 12) return undefined;

    const items: HubPlateItem[] = [];
    for (const sid of subIds) {
      const n = this.nodeById.get(sid);
      if (!n || n.status === 'removed') continue;
      const { degIn, degOut } = this.behavioralDegree(sid);
      items.push({
        id: n.id,
        identifier: n.identifier,
        label: n.label ?? n.identifier.split('::').pop() ?? n.identifier,
        degIn,
        degOut
      });
    }
    items.sort((a, b) => (b.degIn + b.degOut) - (a.degIn + a.degOut) || compareCodePoints(a.label, b.label));

    const high = items.filter((it) => it.degIn + it.degOut >= 10);
    const med = items.filter((it) => it.degIn + it.degOut >= 5 && it.degIn + it.degOut < 10);
    const low = items.filter((it) => it.degIn + it.degOut < 5);

    const tiers = [
      { id: 'high', label: 'Domain Root Hubs (10+ behavioral edges)', items: high },
      { id: 'med', label: 'Active Units (5–9 behavioral edges)', items: med },
      { id: 'low', label: 'Standard Units (0–4 behavioral edges)', items: low }
    ].filter((t) => t.items.length > 0);

    return {
      hubId: focus.id,
      hubLabel: focus.label ?? focus.identifier,
      hubType: focus.type,
      totalSubclasses: items.length,
      tiers
    };
  }

  private isFoldedPlumbingNode(nodeId: string, diffTouched: Set<string>, focusId?: string): boolean {
    if (nodeId === focusId || diffTouched.has(nodeId)) return false;
    const n = this.nodeById.get(nodeId);
    if (!n || (n.status && n.status !== 'existing')) return false;
    if (this.foldedOwnerOf.has(nodeId)) return true;
    if (this.pureInheritanceHubs.has(nodeId)) return true;
    return false;
  }

  getNode(id: string): ArchNode | undefined {
    return this.nodeById.get(id);
  }

  /** Live degree (ignores removed edges). */
  degree(id: string): number {
    let count = 0;
    for (const e of this.inEdges.get(id) ?? []) if (e.status !== 'removed') count++;
    for (const e of this.outEdges.get(id) ?? []) if (e.status !== 'removed') count++;
    return count;
  }

  private groupOf(node: ArchNode, mode: GroupingMode): string {
    return node.memberships?.[mode] || UNASSIGNED_GROUP;
  }

  private cloneSnapshotBinding(raw: SnapshotBindingCertificate): SnapshotBindingCertificate {
    if (typeof raw !== 'object' || raw === null) {
      return raw;
    }
    if (Array.isArray(raw)) {
      return [...raw] as unknown as SnapshotBindingCertificate;
    }
    const copy: Record<string, unknown> = {};
    const keys = [
      'repository',
      'revision',
      'workingTreeState',
      'dirtyFingerprint',
      'extractionId',
      'generation',
      'artifactId'
    ] as const;
    const src = raw as unknown as Record<string, unknown>;
    for (const k of keys) {
      if (Object.hasOwn(src, k) && src[k] !== undefined) {
        const val = src[k];
        copy[k] = Array.isArray(val)
          ? [...val]
          : typeof val === 'object' && val !== null
            ? { ...(val as Record<string, unknown>) }
            : val;
      }
    }
    return copy as unknown as SnapshotBindingCertificate;
  }

  private sliceProvenance(): Pick<ArchSliceV1, 'snapshotBinding'> {
    const raw = this.graph.meta?.snapshotBinding;
    return raw !== undefined ? { snapshotBinding: this.cloneSnapshotBinding(raw) } : {};
  }

  sliceOverview(opts: OverviewOptions = {}): ArchSliceV1 {
    const mode: GroupingMode = opts.groupingMode ?? 'domainCluster';
    const maxGroups = opts.maxGroups ?? 14;
    const maxEdges = opts.maxEdges ?? 18;
    const includeRemoved = opts.includeRemoved ?? true;

    const activeNodes = this.graph.nodes.filter((n) => includeRemoved || n.status !== 'removed');
    const groups = new Map<string, ArchNode[]>();
    for (const n of activeNodes) {
      const g = this.groupOf(n, mode);
      let list = groups.get(g);
      if (!list) { list = []; groups.set(g, list); }
      list.push(n);
    }

    const ranked = [...groups.entries()].sort((a, b) => {
      if (a[0] === UNASSIGNED_GROUP) return 1;
      if (b[0] === UNASSIGNED_GROUP) return -1;
      return b[1].length - a[1].length || compareCodePoints(a[0], b[0]);
    });

    const visibleGroups = ranked.slice(0, maxGroups);
    const foldedGroups = ranked.slice(maxGroups);

    const groupNodeIdOfUnit = new Map<string, string>();
    const nodes: SliceNode[] = [];

    for (const [name, list] of visibleGroups) {
      const gid = syntheticGroupId(mode, name);
      for (const u of list) groupNodeIdOfUnit.set(u.id, gid);
      const proposedCount = list.filter((u) => u.status === 'proposed').length;
      const allProposed = proposedCount === list.length && list.length > 0;
      const hasChanges = proposedCount > 0 || list.some((u) => u.status === 'modified' || u.status === 'removed');
      const hot = list.some((u) => u.metrics?.hub);

      nodes.push({
        id: gid,
        label: name,
        type: name === UNASSIGNED_GROUP ? 'unassigned' : 'domain',
        // Keep `kind` architectural & distinct from `status`
        kind: name === UNASSIGNED_GROUP ? 'tail' : 'domain',
        synthetic: true,
        unitCount: list.length,
        status: allProposed ? 'proposed' : hasChanges ? 'modified' : 'existing',
        badges: proposedCount > 0 && !allProposed ? [`+${proposedCount} proposed · drill ↵`] : undefined,
        hot,
        boundary: {
          omittedNodes: list.length,
          omittedEdges: 0,
          cursor: encodeContainerCursor(mode, name)
        }
      });
    }

    if (foldedGroups.length > 0) {
      const tailId = syntheticTailId(mode);
      let foldedUnitCount = 0;
      for (const [, list] of foldedGroups) {
        foldedUnitCount += list.length;
        for (const u of list) groupNodeIdOfUnit.set(u.id, tailId);
      }
      nodes.push({
        id: tailId,
        label: `+${foldedGroups.length} folded`,
        type: 'tail',
        kind: 'tail',
        synthetic: true,
        unitCount: foldedUnitCount,
        badges: ['use search (/) to inspect']
      });
    }

    const bundleMap = new Map<string, { source: string; target: string; weight: number; asyncCount: number; statuses: Set<string> }>();
    let crossEdgesTotal = 0;

    for (const e of this.graph.edges) {
      if (!includeRemoved && e.status === 'removed') continue;
      const sg = groupNodeIdOfUnit.get(e.source);
      const tg = groupNodeIdOfUnit.get(e.target);
      if (!sg || !tg || sg === tg) continue;
      if (sg.startsWith('syn:tail:') || tg.startsWith('syn:tail:')) continue;
      crossEdgesTotal++;

      const key = `${sg}\0${tg}`;
      let b = bundleMap.get(key);
      if (!b) {
        b = { source: sg, target: tg, weight: 0, asyncCount: 0, statuses: new Set() };
        bundleMap.set(key, b);
      }
      b.weight++;
      if (e.async) b.asyncCount++;
      b.statuses.add(e.status ?? 'existing');
    }

    const allBundles = [...bundleMap.values()].sort(
      (a, b) => b.weight - a.weight || compareCodePoints(a.source, b.source) || compareCodePoints(a.target, b.target)
    );
    const retainedBundles = allBundles.slice(0, maxEdges);
    const omittedBundleCount = Math.max(0, allBundles.length - retainedBundles.length);

    const edges: SliceEdge[] = retainedBundles.map((b) => {
      const onlyProposed = b.statuses.size === 1 && b.statuses.has('proposed');
      const onlyRemoved = b.statuses.size === 1 && b.statuses.has('removed');
      const isAsync = b.asyncCount > b.weight / 2;
      return {
        id: syntheticBundleId(b.source, b.target),
        source: b.source,
        target: b.target,
        label: isAsync ? `${b.weight} async` : `${b.weight} ${b.weight === 1 ? 'call' : 'calls'}`,
        weight: b.weight,
        async: isAsync,
        synthetic: true,
        status: onlyProposed ? 'proposed' : onlyRemoved ? 'removed' : 'existing'
      };
    });

    return {
      schemaVersion: 'arch.slice.v1',
      generation: this.graph.generation,
      ...this.sliceProvenance(),
      viewKind: 'overview',
      groupingMode: mode,
      nodes,
      edges,
      unloadedStubs: [],
      truncation: {
        truncated: foldedGroups.length > 0 || omittedBundleCount > 0,
        totalUnits: activeNodes.length,
        totalEdges: crossEdgesTotal,
        visibleNodes: nodes.length,
        visibleEdges: edges.length,
        omittedNodes: Math.max(0, activeNodes.length - nodes.length),
        omittedEdges: omittedBundleCount,
        reason: omittedBundleCount > 0
          ? `Click any card to drill in · open Matrix & Boundaries for full coupling (showing top ${maxEdges} of ${allBundles.length} cross-group edge bundles)`
          : 'Click any card to drill in · open Matrix & Boundaries for cross-domain coupling'
      }
    };
  }

  /**
   * Direct-node full architecture slice for small & conceptual maps (`<= 30` nodes by default),
   * rendering all real nodes and edges immediately without collapsing them into synthetic domain boxes.
   */
  sliceFull(opts: FullSliceOptions = {}): ArchSliceV1 {
    const mode: GroupingMode = opts.groupingMode ?? 'domainCluster';
    const maxNodes = opts.maxNodes ?? 60;
    const maxEdges = opts.maxEdges ?? 160;
    const includeRemoved = opts.includeRemoved ?? true;
    const diffFocus = opts.diffFocus ?? false;

    const allActive = this.graph.nodes.filter((n) => includeRemoved || n.status !== 'removed');
    const diffTouched = new Set<string>();
    for (const e of this.graph.edges) {
      if (!includeRemoved && e.status === 'removed') continue;
      if (e.status === 'proposed' || e.status === 'modified' || e.status === 'removed') {
        diffTouched.add(e.source);
        diffTouched.add(e.target);
      }
    }
    for (const n of allActive) {
      if (n.status === 'proposed' || n.status === 'modified' || n.status === 'removed') {
        diffTouched.add(n.id);
      }
    }

    let pool = allActive;
    if (diffFocus && diffTouched.size > 0) {
      const keep = new Set<string>(diffTouched);
      for (const e of this.graph.edges) {
        if (!includeRemoved && e.status === 'removed') continue;
        if (diffTouched.has(e.source)) keep.add(e.target);
        if (diffTouched.has(e.target)) keep.add(e.source);
      }
      pool = allActive.filter((n) => keep.has(n.id));
    }

    const sortedPool = [...pool].sort((a, b) => {
      const aDiff = diffTouched.has(a.id) ? 0 : 1;
      const bDiff = diffTouched.has(b.id) ? 0 : 1;
      if (aDiff !== bDiff) return aDiff - bDiff;
      return compareCodePoints(this.groupOf(a, mode), this.groupOf(b, mode)) || compareCodePoints(a.id, b.id);
    });

    const retainedNodes = sortedPool.slice(0, maxNodes);
    const visibleIds = new Set(retainedNodes.map((n) => n.id));

    const nodes: SliceNode[] = retainedNodes.map((n) => {
      const grp = n.memberships?.[mode];
      const badges = [...(n.badges ?? [])];
      const tableFacet = typeof n.details?.table === 'string' && n.details.table ? n.details.table : undefined;
      return {
        id: n.id,
        label: n.label ?? n.identifier,
        identifier: n.identifier,
        type: n.type,
        kind: n.type,
        lane: grp && grp !== UNASSIGNED_GROUP ? grp : n.layer,
        synthetic: false,
        status: n.status ?? 'existing',
        badges: badges.length > 0 ? badges : undefined,
        ...(tableFacet ? { facets: { table: tableFacet, foldedCount: 1 } } : {}),
        hot: Boolean(n.metrics?.hub)
      };
    });

    const candidateEdges = this.graph.edges
      .filter((e) => (includeRemoved || e.status !== 'removed') && visibleIds.has(e.source) && visibleIds.has(e.target))
      .sort((a, b) => {
        const aDiff = a.status === 'proposed' || a.status === 'removed' ? 0 : 1;
        const bDiff = b.status === 'proposed' || b.status === 'removed' ? 0 : 1;
        return aDiff - bDiff || compareCodePoints(a.id, b.id);
      });

    const retainedEdges = candidateEdges.slice(0, maxEdges);
    const edges: SliceEdge[] = retainedEdges.map((e) => ({
      id: e.id,
      source: e.source,
      target: e.target,
      label: e.label ?? e.via,
      via: e.via,
      kind: e.kind,
      weight: 1,
      async: Boolean(e.async),
      synthetic: false,
      evidence: e.evidence,
      status: e.status ?? 'existing'
    }));

    return {
      schemaVersion: 'arch.slice.v1',
      generation: this.graph.generation,
      ...this.sliceProvenance(),
      viewKind: 'full',
      groupingMode: mode,
      nodes,
      edges,
      unloadedStubs: [],
      truncation: {
        truncated: sortedPool.length > retainedNodes.length || candidateEdges.length > retainedEdges.length,
        totalUnits: allActive.length,
        totalEdges: candidateEdges.length,
        visibleNodes: nodes.length,
        visibleEdges: edges.length,
        omittedNodes: Math.max(0, allActive.length - nodes.length),
        omittedEdges: Math.max(0, candidateEdges.length - retainedEdges.length),
        reason: sortedPool.length > retainedNodes.length
          ? `Showing ${nodes.length} of ${allActive.length} units · switch to Grouped Overview to browse by container`
          : candidateEdges.length > retainedEdges.length
            ? `Showing ${edges.length} of ${candidateEdges.length} edges · switch to Grouped Overview to inspect by container`
            : undefined
      }
    };
  }

  sliceContainer(opts: ContainerOptions): ArchSliceV1 {
    const mode: GroupingMode = opts.groupingMode ?? 'domainCluster';
    const includeRemoved = opts.includeRemoved ?? true;
    const plumbingFold = opts.plumbingFold ?? false;
    const showExternals = opts.showExternals ?? true;

    // Retain container units incident to proposed/removed edges so diff proposals never appear orphaned
    const diffTouched = new Set<string>();
    for (const e of this.graph.edges) {
      if (!includeRemoved && e.status === 'removed') continue;
      if (e.status === 'proposed' || e.status === 'modified' || e.status === 'removed') {
        diffTouched.add(e.source);
        diffTouched.add(e.target);
      }
    }

    const statusPriority = (n: ArchNode) =>
      n.status === 'proposed'
        ? 0
        : n.status === 'modified'
          ? 1
          : n.status === 'removed'
            ? 2
            : diffTouched.has(n.id)
              ? 3
              : 4;

    const allMembers = this.graph.nodes
      .filter((n) => (includeRemoved || n.status !== 'removed') && this.groupOf(n, mode) === opts.containerName);

    // Keep dense monolith containers (e.g. 1,000+ unit domains) immediately readable by tightening the default slice budget
    const isDenseContainer = allMembers.length > 60;
    const maxNodes = opts.maxNodes ?? (isDenseContainer ? 14 : 24);
    const maxEdges = opts.maxEdges ?? (isDenseContainer ? 24 : 48);

    let plumbingFoldedCount = 0;
    const members = allMembers
      .filter((n) => {
        if (plumbingFold && this.isFoldedPlumbingNode(n.id, diffTouched)) {
          plumbingFoldedCount++;
          return false;
        }
        return true;
      })
      .sort(
        (a, b) =>
          statusPriority(a) - statusPriority(b) ||
          this.degree(b.id) - this.degree(a.id) ||
          compareCodePoints(a.identifier, b.identifier)
      );

    const diffCoreIds = new Set<string>();
    for (const m of members) {
      if (m.status === 'proposed' || m.status === 'modified' || m.status === 'removed' || diffTouched.has(m.id)) {
        diffCoreIds.add(m.id);
      }
    }

    const useDiffFocus = Boolean(opts.diffFocus && diffCoreIds.size > 0);
    let candidateMembers = members;
    if (useDiffFocus) {
      const memberIdSet = new Set(members.map((m) => m.id));
      const oneHopIds = new Set<string>();
      for (const e of this.graph.edges) {
        if (!includeRemoved && e.status === 'removed') continue;
        if (diffCoreIds.has(e.source) && memberIdSet.has(e.target)) oneHopIds.add(e.target);
        if (diffCoreIds.has(e.target) && memberIdSet.has(e.source)) oneHopIds.add(e.source);
      }
      candidateMembers = members.filter((m) => diffCoreIds.has(m.id) || oneHopIds.has(m.id));
    }

    const retained = candidateMembers.slice(0, maxNodes);
    const omittedMembers = members.length - retained.length;
    const retainedSet = new Set(retained.map((n) => n.id));

    const nodes: SliceNode[] = retained.map((n) => {
      const deg = this.behavioralDegree(n.id);
      return {
        id: n.id,
        identifier: n.identifier,
        label: n.label ?? n.identifier.split('::').pop() ?? n.identifier,
        type: n.type,
        kind: n.type,
        lane: n.layer,
        synthetic: false,
        degIn: deg.degIn,
        degOut: deg.degOut,
        facets: this.facetsByOwner.get(n.id),
        status: n.status ?? 'existing',
        badges: n.badges,
        hot: Boolean(n.metrics?.hub || this.degree(n.id) >= DEFAULT_HUB_THRESHOLD),
        details: n.details
      };
    });

    const edges: SliceEdge[] = [];
    const extProxies = new Map<string, { id: string; label: string; count: number; hasDiff: boolean; touchesCore: boolean }>();
    const extBundles = new Map<string, { source: string; target: string; weight: number; asyncCount: number }>();
    const extDiffEdges: SliceEdge[] = [];
    const extCountByUnit = new Map<string, Set<string>>();
    let omittedEdges = 0;

    // Sort internal & external edges so proposed/removed diff edges are NEVER evicted by edge budgets
    const edgeStatusPrio = (st?: string) => (st === 'proposed' ? 0 : st === 'removed' ? 1 : st === 'modified' ? 2 : 3);
    const orderedEdges = [...this.graph.edges].sort(
      (a, b) => edgeStatusPrio(a.status) - edgeStatusPrio(b.status) || compareCodePoints(a.id, b.id)
    );

    for (const e of orderedEdges) {
      if (!includeRemoved && e.status === 'removed') continue;
      const inSrc = retainedSet.has(e.source);
      const inTgt = retainedSet.has(e.target);
      if (!inSrc && !inTgt) continue;
      const isDiffEdge = e.status === 'proposed' || e.status === 'removed' || e.status === 'modified';

      if (inSrc && inTgt) {
        if (edges.length < maxEdges || isDiffEdge) {
          edges.push({
            id: e.id,
            source: e.source,
            target: e.target,
            label: e.label ?? e.via,
            via: e.via,
            weight: 1,
            async: Boolean(e.async),
            synthetic: false,
            status: e.status ?? 'existing',
            evidence: e.evidence
          });
        } else {
          omittedEdges++;
        }
      } else {
        const extUnit = this.nodeById.get(inSrc ? e.target : e.source);
        if (!extUnit) continue;
        const extGroup = this.groupOf(extUnit, mode);
        if (extGroup === opts.containerName) {
          omittedEdges++;
          continue;
        }
        const proxyId = syntheticGroupId(mode, extGroup);
        const localUnitId = inSrc ? e.source : e.target;
        let extSet = extCountByUnit.get(localUnitId);
        if (!extSet) { extSet = new Set(); extCountByUnit.set(localUnitId, extSet); }
        extSet.add(extGroup);
        let proxy = extProxies.get(proxyId);
        if (!proxy) {
          proxy = { id: proxyId, label: extGroup, count: 0, hasDiff: false, touchesCore: false };
          extProxies.set(proxyId, proxy);
        }
        proxy.count++;
        if (isDiffEdge) proxy.hasDiff = true;
        if (diffCoreIds.has(inSrc ? e.source : e.target)) proxy.touchesCore = true;

        const bSrc = inSrc ? e.source : proxyId;
        const bTgt = inSrc ? proxyId : e.target;
        if (isDiffEdge) {
          extDiffEdges.push({
            id: e.id,
            source: bSrc,
            target: bTgt,
            label: e.label ?? e.via,
            via: e.via,
            weight: 1,
            async: Boolean(e.async),
            synthetic: false,
            status: e.status ?? 'existing',
            evidence: e.evidence
          });
        } else {
          const bKey = `${bSrc}\0${bTgt}`;
          let b = extBundles.get(bKey);
          if (!b) { b = { source: bSrc, target: bTgt, weight: 0, asyncCount: 0 }; extBundles.set(bKey, b); }
          b.weight++;
          if (e.async) b.asyncCount++;
        }
      }
    }

    // Attach per-unit external domain counts onto facets so cards show subtle `↗N` indicators even when externals are hidden
    for (const sn of nodes) {
      const extSet = extCountByUnit.get(sn.id);
      if (extSet && extSet.size > 0) {
        sn.facets = sn.facets
          ? { ...sn.facets, externalCount: extSet.size }
          : { foldedCount: 0, externalCount: extSet.size };
      }
    }

    const eligibleProxies = [...extProxies.values()]
      .filter((p) => !useDiffFocus || p.hasDiff)
      .sort((a, b) => Number(b.hasDiff) - Number(a.hasDiff) || b.count - a.count || compareCodePoints(a.label, b.label));
    const visibleProxies = showExternals
      ? eligibleProxies.slice(0, useDiffFocus ? 3 : isDenseContainer ? 4 : 6)
      : eligibleProxies.filter((p) => p.hasDiff).slice(0, 3);
    const hiddenExternalsCount = showExternals
      ? 0
      : Math.max(0, eligibleProxies.length - visibleProxies.length);
    const topProxies = visibleProxies;
    const proxySet = new Set(topProxies.map((p) => p.id));
    for (const p of topProxies) {
      nodes.push({
        id: p.id,
        label: p.label,
        type: 'external',
        kind: 'external',
        synthetic: true,
        badges: [`${p.count} cross-links`],
        boundary: { omittedNodes: p.count, omittedEdges: p.count, cursor: encodeContainerCursor(mode, p.label) }
      });
    }

    for (const de of extDiffEdges) {
      const touchesValidProxy = (retainedSet.has(de.source) && proxySet.has(de.target)) || (proxySet.has(de.source) && retainedSet.has(de.target));
      if (touchesValidProxy) edges.push(de);
    }

    for (const b of [...extBundles.values()].sort((a, b) => b.weight - a.weight || compareCodePoints(a.source, b.source))) {
      if (edges.length >= maxEdges + 12) { omittedEdges++; continue; }
      const touchesValidProxy = (retainedSet.has(b.source) && proxySet.has(b.target)) || (proxySet.has(b.source) && retainedSet.has(b.target));
      if (!touchesValidProxy) { omittedEdges++; continue; }
      edges.push({
        id: syntheticBundleId(b.source, b.target),
        source: b.source,
        target: b.target,
        label: b.weight > 1 ? `${b.weight} links` : '1 link',
        weight: b.weight,
        async: b.asyncCount > b.weight / 2,
        synthetic: true
      });
    }

    return {
      schemaVersion: 'arch.slice.v1',
      generation: this.graph.generation,
      ...this.sliceProvenance(),
      viewKind: 'container',
      groupingMode: mode,
      scopeContainerId: syntheticGroupId(mode, opts.containerName),
      nodes,
      edges,
      unloadedStubs: [],
      plumbingFoldedCount,
      hiddenExternalsCount,
      truncation: {
        truncated: omittedMembers > 0 || omittedEdges > 0,
        totalUnits: allMembers.length,
        totalEdges: edges.length + omittedEdges,
        visibleNodes: nodes.length,
        visibleEdges: edges.length,
        omittedNodes: omittedMembers,
        omittedEdges,
        reason: useDiffFocus && (omittedMembers > 0 || plumbingFoldedCount > 0)
          ? `Diff focus: showing ${retained.length} of ${allMembers.length} units in ${opts.containerName} (changed + 1-hop${plumbingFoldedCount > 0 ? ` · ${plumbingFoldedCount} plumbing folded` : ''})`
          : omittedMembers > 0
            ? `Showing top ${retained.length} of ${allMembers.length} internal units in ${opts.containerName}${topProxies.length > 0 ? ` (+ ${topProxies.length} external)` : ''}${plumbingFoldedCount > 0 ? ` · ${plumbingFoldedCount} plumbing folded` : ''}`
            : plumbingFoldedCount > 0
              ? `Showing ${retained.length} behavioral units in ${opts.containerName} (${plumbingFoldedCount} plumbing folded)`
              : undefined
      }
    };
  }

  sliceNeighborhood(opts: NeighborhoodOptions): ArchSliceV1 {
    const mode: GroupingMode = opts.groupingMode ?? 'package';
    const direction = opts.direction ?? 'both';
    const nodeBudget = opts.nodeBudget ?? 40;
    const edgeBudget = opts.edgeBudget ?? 60;
    const hubThreshold = opts.hubThreshold ?? DEFAULT_HUB_THRESHOLD;
    const includeRemoved = opts.includeRemoved ?? false;
    const plumbingFold = opts.plumbingFold ?? false;

    const focus = this.nodeById.get(opts.nodeId);
    if (!focus) {
      return {
        schemaVersion: 'arch.slice.v1',
        generation: this.graph.generation,
        ...this.sliceProvenance(),
        viewKind: 'neighborhood',
        groupingMode: mode,
        focusNodeId: opts.nodeId,
        nodes: [],
        edges: [],
        unloadedStubs: [{ id: opts.nodeId, label: opts.nodeId, reason: 'unresolved' }],
        truncation: { truncated: false, totalUnits: 0, totalEdges: 0, visibleNodes: 0, visibleEdges: 0, omittedNodes: 0, omittedEdges: 0, reason: 'Focus node not found' }
      };
    }

    const emptyDiffSet = new Set<string>();
    let plumbingFoldedCount = 0;
    const keepEdge = (e: ArchEdge) => {
      if (!includeRemoved && e.status === 'removed') return false;
      if (plumbingFold) {
        const peerId = e.source === focus.id ? e.target : e.source;
        if (this.isFoldedPlumbingNode(peerId, emptyDiffSet, focus.id)) {
          plumbingFoldedCount++;
          return false;
        }
      }
      return true;
    };

    const inc = (direction === 'out' ? [] : (this.inEdges.get(focus.id) ?? [])).filter(keepEdge);
    const out = (direction === 'in' ? [] : (this.outEdges.get(focus.id) ?? [])).filter(keepEdge);

    // Deduplicate self-loops and compute unique peer node count (fixes H3!)
    const seenEdgeIds = new Set<string>();
    const uniqueEdges: ArchEdge[] = [];
    const peerIds = new Set<string>();
    for (const e of [...inc, ...out]) {
      if (seenEdgeIds.has(e.id)) continue;
      seenEdgeIds.add(e.id);
      uniqueEdges.push(e);
      if (e.source !== focus.id) peerIds.add(e.source);
      if (e.target !== focus.id) peerIds.add(e.target);
    }

    const totalDirectEdges = uniqueEdges.length;
    const focusDeg = this.behavioralDegree(focus.id);
    const focusSliceNode: SliceNode = {
      id: focus.id,
      identifier: focus.identifier,
      label: focus.label ?? focus.identifier,
      type: focus.type,
      kind: focus.type,
      synthetic: false,
      degIn: focusDeg.degIn,
      degOut: focusDeg.degOut,
      facets: this.facetsByOwner.get(focus.id),
      status: focus.status ?? 'existing',
      hot: totalDirectEdges >= hubThreshold,
      badges: totalDirectEdges >= hubThreshold ? [`hub · ${totalDirectEdges} edges`] : focus.badges,
      details: focus.details
    };

    const hubPlate = this.buildHubPlate(focus);

    // God-model hub containment path!
    if (totalDirectEdges >= hubThreshold) {
      const buckets = new Map<string, { dir: 'in' | 'out'; via: string; group: string; count: number; asyncCount: number; peerSet: Set<string> }>();

      const addToBucket = (dir: 'in' | 'out', e: ArchEdge) => {
        const peerId = dir === 'in' ? e.source : e.target;
        const peer = this.nodeById.get(peerId);
        const group = peer ? this.groupOf(peer, mode) : UNASSIGNED_GROUP;
        const key = `${dir}\0${e.via}\0${group}`;
        let b = buckets.get(key);
        if (!b) { b = { dir, via: e.via, group, count: 0, asyncCount: 0, peerSet: new Set() }; buckets.set(key, b); }
        b.count++;
        b.peerSet.add(peerId);
        if (e.async) b.asyncCount++;
      };

      for (const e of inc) addToBucket('in', e);
      for (const e of out) {
        if (e.source === e.target) continue; // already counted once in `inc`
        addToBucket('out', e);
      }

      const sorted = [...buckets.values()].sort(
        (a, b) => b.count - a.count || compareCodePoints(a.group, b.group) || compareCodePoints(a.via, b.via)
      );
      const kept = sorted.slice(0, Math.min(20, nodeBudget - 1));
      const omittedBuckets = sorted.length - kept.length;

      const nodes: SliceNode[] = [focusSliceNode];
      const edges: SliceEdge[] = [];

      for (const b of kept) {
        const bid = syntheticHubBucketId(focus.id, b.dir, b.via, b.group);
        nodes.push({
          id: bid,
          label: b.group,
          type: 'hub_bucket',
          kind: 'domain',
          synthetic: true,
          unitCount: b.peerSet.size,
          badges: [`${b.dir === 'in' ? '←' : '→'} ${b.via} · ${b.count}`],
          boundary: {
            omittedNodes: b.peerSet.size,
            omittedEdges: b.count,
            cursor: encodeHubCursor(focus.id, b.dir, b.via, mode, b.group, 0)
          }
        });
        edges.push({
          id: syntheticBundleId(b.dir === 'in' ? bid : focus.id, b.dir === 'in' ? focus.id : bid),
          source: b.dir === 'in' ? bid : focus.id,
          target: b.dir === 'in' ? focus.id : bid,
          label: `${b.count} ${b.via}`,
          via: b.via,
          weight: b.count,
          async: b.asyncCount > b.count / 2,
          synthetic: true
        });
      }

      return {
        schemaVersion: 'arch.slice.v1',
        generation: this.graph.generation,
        ...this.sliceProvenance(),
        viewKind: 'neighborhood',
        groupingMode: mode,
        focusNodeId: focus.id,
        nodes,
        edges,
        unloadedStubs: [],
        plumbingFoldedCount,
        hubPlate,
        truncation: {
          truncated: true,
          totalUnits: peerIds.size + 1,
          totalEdges: totalDirectEdges,
          visibleNodes: nodes.length,
          visibleEdges: edges.length,
          omittedNodes: peerIds.size,
          omittedEdges: omittedBuckets,
          reason: `Hub containment active: grouped ${totalDirectEdges} edges (${peerIds.size} units) on ${focus.identifier} into ${kept.length} buckets`
        }
      };
    }

    // Standard bounded 1-hop neighborhood (interleaving in/out so incoming doesn't starve outgoing)
    const interleaved: ArchEdge[] = [];
    const seenInter = new Set<string>();
    const maxLen = Math.max(inc.length, out.length);
    for (let i = 0; i < maxLen; i++) {
      for (const e of [inc[i], out[i]]) {
        if (!e || seenInter.has(e.id)) continue;
        seenInter.add(e.id);
        interleaved.push(e);
      }
    }

    const nodesMap = new Map<string, SliceNode>([[focus.id, focusSliceNode]]);
    const edges: SliceEdge[] = [];
    const unloadedStubs: UnloadedStub[] = [];
    let omittedEdges = 0;

    for (const e of interleaved) {
      const peerId = e.source === focus.id ? e.target : e.source;
      const peer = this.nodeById.get(peerId);
      if (!peer) continue;
      if (!nodesMap.has(peerId) && nodesMap.size >= nodeBudget) {
        omittedEdges++;
        continue;
      }
      if (edges.length >= edgeBudget) {
        omittedEdges++;
        continue;
      }
      if (!nodesMap.has(peerId)) {
        const pDeg = this.behavioralDegree(peer.id);
        nodesMap.set(peerId, {
          id: peer.id,
          identifier: peer.identifier,
          label: peer.label ?? peer.identifier.split('::').pop() ?? peer.identifier,
          type: peer.type,
          kind: peer.type,
          synthetic: false,
          degIn: pDeg.degIn,
          degOut: pDeg.degOut,
          facets: this.facetsByOwner.get(peer.id),
          status: peer.status ?? 'existing',
          hot: this.degree(peer.id) >= hubThreshold
        });
      }
      edges.push({
        id: e.id,
        source: e.source,
        target: e.target,
        label: e.label ?? e.via,
        via: e.via,
        weight: 1,
        async: Boolean(e.async),
        synthetic: false,
        status: e.status ?? 'existing',
        evidence: e.evidence
      });
    }

    const omittedPeerCount = Math.max(0, peerIds.size - (nodesMap.size - 1));
    return {
      schemaVersion: 'arch.slice.v1',
      generation: this.graph.generation,
      ...this.sliceProvenance(),
      viewKind: 'neighborhood',
      groupingMode: mode,
      focusNodeId: focus.id,
      nodes: [...nodesMap.values()],
      edges,
      unloadedStubs,
      plumbingFoldedCount,
      hubPlate,
      truncation: {
        truncated: omittedEdges > 0 || omittedPeerCount > 0,
        totalUnits: peerIds.size + 1,
        totalEdges: totalDirectEdges,
        visibleNodes: nodesMap.size,
        visibleEdges: edges.length,
        omittedNodes: omittedPeerCount,
        omittedEdges
      }
    };
  }

  /**
   * Expands one page of a URI-encoded hub bucket cursor (works safely with `::` namespaces!).
   * Returns `nextCursor` whenever more pages remain so page 2+ are always reachable.
   */
  expandHubBucket(cursor: string, pageSize = 15): ArchSliceV1 {
    const parsed = decodeHubCursor(cursor);
    if (!parsed) {
      return this.sliceNeighborhood({ nodeId: '', groupingMode: 'package' });
    }
    const { hubId, dir, via, mode, group, offset } = parsed;
    const focus = this.nodeById.get(hubId);
    if (!focus) {
      return this.sliceNeighborhood({ nodeId: hubId, groupingMode: mode });
    }

    const rawEdges = ((dir === 'in' ? this.inEdges.get(focus.id) : this.outEdges.get(focus.id)) ?? [])
      .filter((e) => e.status !== 'removed');
    const matched = rawEdges.filter((e) => {
      if (e.via !== via) return false;
      const peer = this.nodeById.get(dir === 'in' ? e.source : e.target);
      return peer ? this.groupOf(peer, mode) === group : false;
    });

    const page = matched.slice(offset, offset + pageSize);
    const hasMore = offset + page.length < matched.length;
    const nextCursor = hasMore ? encodeHubCursor(hubId, dir, via, mode, group, offset + page.length) : null;

    const nodes: SliceNode[] = [{
      id: focus.id,
      identifier: focus.identifier,
      label: focus.label ?? focus.identifier,
      type: focus.type,
      kind: focus.type,
      synthetic: false,
      status: focus.status ?? 'existing',
      hot: true
    }];
    const edges: SliceEdge[] = [];
    const seen = new Set([focus.id]);

    for (const e of page) {
      const peerId = dir === 'in' ? e.source : e.target;
      const peer = this.nodeById.get(peerId);
      if (!peer) continue;
      if (!seen.has(peer.id)) {
        seen.add(peer.id);
        nodes.push({
          id: peer.id,
          identifier: peer.identifier,
          label: peer.label ?? peer.identifier.split('::').pop() ?? peer.identifier,
          type: peer.type,
          kind: peer.type,
          synthetic: false,
          status: peer.status ?? 'existing'
        });
      }
      edges.push({
        id: e.id,
        source: e.source,
        target: e.target,
        label: e.via,
        via: e.via,
        weight: 1,
        async: Boolean(e.async),
        synthetic: false,
        status: e.status ?? 'existing'
      });
    }

    return {
      schemaVersion: 'arch.slice.v1',
      generation: this.graph.generation,
      ...this.sliceProvenance(),
      viewKind: 'neighborhood',
      groupingMode: mode,
      focusNodeId: focus.id,
      nextCursor,
      nodes,
      edges,
      unloadedStubs: [],
      truncation: {
        truncated: hasMore,
        totalUnits: matched.length + 1,
        totalEdges: matched.length,
        visibleNodes: nodes.length,
        visibleEdges: edges.length,
        omittedNodes: Math.max(0, matched.length - (offset + page.length)),
        omittedEdges: Math.max(0, matched.length - (offset + page.length)),
        reason: `Showing ${matched.length === 0 ? 0 : offset + 1}–${offset + page.length} of ${matched.length} ${via} edges from ${group}`
      }
    };
  }

  searchUnits(query: string, limit = 20, groupingMode: GroupingMode = 'domainCluster') {
    const q = query.trim().toLowerCase();
    if (!q) return [];
    const matches: Array<{ id: string; identifier: string; type: string; group: string | null; score: number }> = [];
    for (const n of this.graph.nodes) {
      if (n.status === 'removed') continue;
      const ident = n.identifier.toLowerCase();
      const idx = ident.indexOf(q);
      if (idx === -1) continue;
      const score = idx === 0 ? 0 : ident.endsWith(q) ? 1 : 2;
      matches.push({
        id: n.id,
        identifier: n.identifier,
        type: n.type,
        group: n.memberships?.[groupingMode] ?? null,
        score
      });
    }
    matches.sort((a, b) => a.score - b.score || a.identifier.length - b.identifier.length || compareCodePoints(a.identifier, b.identifier));
    return matches.slice(0, limit).map(({ id, identifier, type, group }) => ({ id, identifier, type, group }));
  }

  /**
   * Computes a Container-Level Coupling Matrix (Top-N Domains/Packages/Namespaces)
   * plus full Boundary Cohesion & real Foreign-Key contention analytics across the entire graph.
   * Scales cleanly to 10,000+ units in < 10ms without missing 99% of the graph.
   */
  computeOverviewMatrix(opts: {
    groupingMode?: GroupingMode;
    maxMatrix?: number;
    includeRemoved?: boolean;
  } = {}): OverviewMatrixData {
    const mode: GroupingMode = opts.groupingMode ?? 'domainCluster';
    const maxMatrix = opts.maxMatrix ?? 20;
    const includeRemoved = opts.includeRemoved ?? true;

    const containerOfNode = new Map<string, string>();
    const stats = new Map<
      string,
      {
        name: string;
        unitCount: number;
        internalEdges: number;
        leakIn: number;
        leakOut: number;
        tableCount: number;
        externalFkCount: number;
        hasChanges: boolean;
        hot: boolean;
      }
    >();

    let hasDatabaseTables = false;
    let totalUnits = 0;

    for (const n of this.graph.nodes) {
      if (!includeRemoved && n.status === 'removed') continue;
      totalUnits++;
      const cname = this.groupOf(n, mode);
      containerOfNode.set(n.id, cname);
      let s = stats.get(cname);
      if (!s) {
        s = {
          name: cname,
          unitCount: 0,
          internalEdges: 0,
          leakIn: 0,
          leakOut: 0,
          tableCount: 0,
          externalFkCount: 0,
          hasChanges: false,
          hot: false
        };
        stats.set(cname, s);
      }
      s.unitCount++;
      if (n.type === 'database_table' || n.type === 'table') {
        s.tableCount++;
        hasDatabaseTables = true;
      }
      if (n.status && n.status !== 'existing') s.hasChanges = true;
      if (n.metrics?.hub) s.hot = true;
    }

    let totalInternalEdges = 0;
    let totalCrossEdges = 0;
    const pairMap = new Map<string, { src: string; tgt: string; weight: number; asyncCount: number }>();

    for (const e of this.graph.edges) {
      if (!includeRemoved && e.status === 'removed') continue;
      // Exclude pure framework-boilerplate structural links (e.g. ApplicationRecord inheritance,
      // config/routes.rb drawn_in) so the coupling matrix highlights real domain-to-domain leaks.
      if (e.via === 'inheritance' || e.via === 'drawn_in') continue;
      const sc = containerOfNode.get(e.source);
      const tc = containerOfNode.get(e.target);
      if (!sc || !tc) continue;
      const ss = stats.get(sc)!;
      const ts = stats.get(tc)!;
      if (e.status && e.status !== 'existing') {
        ss.hasChanges = true;
        ts.hasChanges = true;
      }
      if (sc === tc) {
        ss.internalEdges++;
        totalInternalEdges++;
      } else {
        ss.leakOut++;
        ts.leakIn++;
        totalCrossEdges++;
        if (e.via === 'foreign_key') {
          ts.externalFkCount++;
        }
        const pk = `${sc}\0${tc}`;
        let pair = pairMap.get(pk);
        if (!pair) {
          pair = { src: sc, tgt: tc, weight: 0, asyncCount: 0 };
          pairMap.set(pk, pair);
        }
        pair.weight++;
        if (e.async) pair.asyncCount++;
      }
    }

    const containers: OverviewMatrixContainer[] = [...stats.values()]
      .map((s) => {
        const total = s.internalEdges + s.leakIn + s.leakOut;
        return {
          ...s,
          cohesionPct: total > 0 ? Math.round((100 * s.internalEdges) / total) : 100
        };
      })
      .sort(
        (a, b) =>
          (b.leakIn + b.leakOut) - (a.leakIn + a.leakOut) ||
          b.unitCount - a.unitCount ||
          compareCodePoints(a.name, b.name)
      );

    const topMatrixNames = containers
      .filter((c) => c.name !== UNASSIGNED_GROUP)
      .slice(0, maxMatrix)
      .map((c) => c.name);
    const idxMap = new Map(topMatrixNames.map((name, idx) => [name, idx]));

    const matrixCells: Array<{ row: number; col: number; weight: number; asyncCount: number }> = [];
    for (const pair of pairMap.values()) {
      const r = idxMap.get(pair.src);
      const c = idxMap.get(pair.tgt);
      if (r !== undefined && c !== undefined) {
        matrixCells.push({ row: r, col: c, weight: pair.weight, asyncCount: pair.asyncCount });
      }
    }
    matrixCells.sort((a, b) => a.row - b.row || a.col - b.col);

    return {
      groupingMode: mode,
      totalUnits,
      totalContainers: containers.length,
      totalInternalEdges,
      totalCrossEdges,
      hasDatabaseTables,
      containers,
      topMatrixNames,
      matrixCells
    };
  }

  /**
   * Bounded BFS shortest-path finder. Skips removed nodes/edges, checks existence before
   * returning `found`, and distinguishes `no_path` vs `hub_excluded` vs `budget_exhausted`.
   */
  findPath(opts: {
    fromId: string;
    toId: string;
    excludeHubs?: boolean;
    hubThreshold?: number;
    maxVisited?: number;
  }): PathResult {
    const { fromId, toId, excludeHubs = true, hubThreshold = DEFAULT_HUB_THRESHOLD, maxVisited = 4000 } = opts;
    const startNode = this.nodeById.get(fromId);
    const endNode = this.nodeById.get(toId);
    if (!startNode || !endNode || startNode.status === 'removed' || endNode.status === 'removed') {
      return { status: 'no_path', nodeIds: [], edgeIds: [], visitedCount: 0 };
    }
    if (fromId === toId) {
      return { status: 'found', nodeIds: [fromId], edgeIds: [], visitedCount: 1 };
    }

    const bfs = (skipHubs: boolean): PathResult => {
      const visited = new Set<string>([fromId]);
      const prev = new Map<string, { nodeId: string; edgeId: string }>();
      const queue: string[] = [fromId];
      let head = 0;

      while (head < queue.length) {
        if (visited.size >= maxVisited) {
          return { status: 'budget_exhausted', nodeIds: [], edgeIds: [], visitedCount: visited.size };
        }
        const cur = queue[head++]!;
        for (const e of this.outEdges.get(cur) ?? []) {
          if (e.status === 'removed') continue;
          const next = e.target;
          const nextNode = this.nodeById.get(next);
          if (!nextNode || nextNode.status === 'removed' || visited.has(next)) continue;
          if (skipHubs && next !== toId && this.degree(next) >= hubThreshold) continue;
          visited.add(next);
          prev.set(next, { nodeId: cur, edgeId: e.id });
          if (next === toId) {
            const nodeIds: string[] = [toId];
            const edgeIds: string[] = [];
            let walker = toId;
            while (walker !== fromId) {
              const p = prev.get(walker)!;
              edgeIds.push(p.edgeId);
              nodeIds.push(p.nodeId);
              walker = p.nodeId;
            }
            nodeIds.reverse();
            edgeIds.reverse();
            return { status: 'found', nodeIds, edgeIds, visitedCount: visited.size };
          }
          queue.push(next);
        }
      }
      return { status: 'no_path', nodeIds: [], edgeIds: [], visitedCount: visited.size };
    };

    const res = bfs(excludeHubs);
    if (res.status === 'no_path' && excludeHubs) {
      const withHubs = bfs(false);
      if (withHubs.status === 'found') {
        return { status: 'hub_excluded', nodeIds: [], edgeIds: [], visitedCount: res.visitedCount };
      }
    }
    return res;
  }
}
