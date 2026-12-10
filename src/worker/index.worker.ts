/// <reference lib="webworker" />
import {
  applyDiff,
  GraphIndex,
  validateDiff,
  validateGraph,
  type ArchDiffV1,
  type ArchGraphV1,
  type GroupingMode
} from '../core/index.ts';

let baseGraph: ArchGraphV1 | null = null;
let activeIndex: GraphIndex | null = null;
let diffNotes: Array<{ opId: string; targetId: string; text: string; opRef?: string }> = [];

function ensureIndex(): GraphIndex {
  if (!activeIndex) throw new Error('Canopy index worker: no graph loaded');
  return activeIndex;
}

self.onmessage = (ev: MessageEvent) => {
  const { reqId, action, payload } = ev.data ?? {};
  try {
    switch (action) {
      case 'load': {
        // Supports either a JSON string (avoiding main-thread structuredClone stall) or object
        const parsed = typeof payload.graphJson === 'string'
          ? JSON.parse(payload.graphJson)
          : payload.graph;
        const check = validateGraph(parsed);
        if (!check.valid) {
          throw new Error(`Invalid graph: ${check.issues[0]?.path} ${check.issues[0]?.message}`);
        }
        baseGraph = parsed as ArchGraphV1;
        diffNotes = [];
        activeIndex = new GraphIndex(baseGraph);
        self.postMessage({
          reqId,
          ok: true,
          result: { generation: baseGraph.generation, unitCount: baseGraph.nodes.length, edgeCount: baseGraph.edges.length }
        });
        break;
      }

      case 'apply-diff': {
        if (!baseGraph) throw new Error('No base graph loaded');
        const diff = payload.diff as ArchDiffV1 | null;
        if (!diff) {
          diffNotes = [];
          activeIndex = new GraphIndex(baseGraph);
          self.postMessage({ reqId, ok: true, result: { notes: [], staleBase: false, hasConflicts: false, results: [] } });
        } else {
          const check = validateDiff(diff);
          if (!check.valid) {
            throw new Error(`Invalid diff: ${check.issues[0]?.path} ${check.issues[0]?.message}`);
          }
          const applied = applyDiff(baseGraph, diff);
          diffNotes = applied.notes;
          activeIndex = new GraphIndex(applied.graph);
          self.postMessage({
            reqId,
            ok: true,
            result: {
              notes: applied.notes,
              staleBase: applied.staleBase,
              hasConflicts: applied.hasConflicts,
              results: applied.results
            }
          });
        }
        break;
      }

      case 'overview': {
        const idx = ensureIndex();
        const slice = idx.sliceOverview({
          groupingMode: payload.groupingMode as GroupingMode,
          maxGroups: payload.maxGroups,
          maxEdges: payload.maxEdges,
          includeRemoved: payload.includeRemoved
        });
        self.postMessage({ reqId, ok: true, result: { slice, notes: diffNotes } });
        break;
      }

      case 'full': {
        const idx = ensureIndex();
        const slice = idx.sliceFull({
          groupingMode: payload.groupingMode as GroupingMode,
          maxNodes: payload.maxNodes,
          maxEdges: payload.maxEdges,
          includeRemoved: payload.includeRemoved,
          diffFocus: payload.diffFocus
        });
        self.postMessage({ reqId, ok: true, result: { slice, notes: diffNotes } });
        break;
      }

      case 'container': {
        const idx = ensureIndex();
        const slice = idx.sliceContainer({
          groupingMode: payload.groupingMode as GroupingMode,
          containerName: payload.containerName,
          maxNodes: payload.maxNodes,
          maxEdges: payload.maxEdges,
          includeRemoved: payload.includeRemoved,
          diffFocus: payload.diffFocus,
          plumbingFold: payload.plumbingFold,
          showExternals: payload.showExternals
        });
        self.postMessage({ reqId, ok: true, result: { slice, notes: diffNotes } });
        break;
      }

      case 'neighborhood': {
        const idx = ensureIndex();
        const slice = idx.sliceNeighborhood({
          nodeId: payload.nodeId,
          groupingMode: payload.groupingMode as GroupingMode,
          depth: payload.depth,
          direction: payload.direction,
          nodeBudget: payload.nodeBudget,
          edgeBudget: payload.edgeBudget,
          hubThreshold: payload.hubThreshold,
          includeRemoved: payload.includeRemoved,
          plumbingFold: payload.plumbingFold
        });
        self.postMessage({ reqId, ok: true, result: { slice, notes: diffNotes } });
        break;
      }

      case 'overview-matrix': {
        const idx = ensureIndex();
        const matrix = idx.computeOverviewMatrix({
          groupingMode: payload.groupingMode as GroupingMode,
          maxMatrix: payload.maxMatrix,
          includeRemoved: payload.includeRemoved
        });
        self.postMessage({ reqId, ok: true, result: matrix });
        break;
      }

      case 'expand-hub': {
        const idx = ensureIndex();
        const slice = idx.expandHubBucket(payload.cursor, payload.pageSize ?? 15);
        self.postMessage({ reqId, ok: true, result: { slice, notes: diffNotes } });
        break;
      }

      case 'search': {
        const idx = ensureIndex();
        const matches = idx.searchUnits(payload.query ?? '', payload.limit ?? 15, payload.groupingMode);
        self.postMessage({ reqId, ok: true, result: matches });
        break;
      }

      case 'path': {
        const idx = ensureIndex();
        const res = idx.findPath({
          fromId: payload.fromId,
          toId: payload.toId,
          excludeHubs: payload.excludeHubs
        });
        self.postMessage({ reqId, ok: true, result: res });
        break;
      }

      default:
        throw new Error(`Unknown index worker action: ${String(action)}`);
    }
  } catch (err) {
    self.postMessage({ reqId, ok: false, error: err instanceof Error ? err.message : String(err) });
  }
};
