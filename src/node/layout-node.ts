import {
  buildElkGraphInput,
  deterministicGridFallback,
  estimateCardSize,
  parseElkLayoutOutput,
  tryBalancedStarLayout,
  type LayoutResult,
  type MeasuredNode
} from '../core/layout-engine.ts';
import type { ArchSliceV1, SliceNode } from '../core/types.ts';

let elkInstance: any = null;

async function getNodeElk(): Promise<any | null> {
  if (elkInstance) return elkInstance;
  try {
    const mod = await import('elkjs/lib/elk.bundled.js');
    const ELK = (mod as any).default ?? mod;
    elkInstance = new ELK();
    return elkInstance;
  } catch {
    return null;
  }
}

export function subtitleForSliceNode(n: SliceNode): string {
  if (n.synthetic && n.unitCount !== undefined) {
    return `${n.unitCount.toLocaleString()} unit${n.unitCount === 1 ? '' : 's'}`;
  }
  if (n.facets?.table) {
    return `⛁ ${n.facets.table}`;
  }
  return n.type;
}

export function badgeForSliceNode(n: SliceNode): string | null {
  if (n.badges && n.badges.length > 0) return n.badges[0]!;
  if (n.status === 'proposed') return '+ proposed';
  if (n.status === 'removed') return '− removed';
  if (n.status === 'modified') return '~ modified';
  return null;
}

export function measureSliceNodesHeadless(slice: ArchSliceV1): MeasuredNode[] {
  return slice.nodes.map((n) => {
    const sub = subtitleForSliceNode(n);
    const hasBadge = Boolean(badgeForSliceNode(n));
    const sz = estimateCardSize(n.label, sub, hasBadge);
    return { id: n.id, width: sz.width, height: sz.height };
  });
}

/**
 * Deterministic headless Node ELK layout sharing the exact `ELK_OPTIONS`,
 * 2-wing hub star layout, and grid fallback used by browser `<canopy-map>`.
 */
export async function layoutSliceInNode(slice: ArchSliceV1): Promise<LayoutResult> {
  const measured = measureSliceNodesHeadless(slice);
  const star = tryBalancedStarLayout(slice, measured, 'elk-node');
  if (star) return star;

  const elk = await getNodeElk();
  if (!elk) {
    return deterministicGridFallback(measured, slice.edges);
  }

  const t0 = performance.now();
  const input = buildElkGraphInput(slice, measured);
  try {
    const laidOut = await elk.layout(input);
    return parseElkLayoutOutput(laidOut, slice, 'elk-node', Number((performance.now() - t0).toFixed(2)));
  } catch {
    return deterministicGridFallback(measured, slice.edges);
  }
}
