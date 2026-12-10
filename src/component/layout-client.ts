import ELKApi from 'elkjs/lib/elk-api.js';
import {
  buildElkGraphInput,
  deterministicGridFallback,
  parseElkLayoutOutput,
  tryBalancedStarLayout,
  type LayoutResult,
  type MeasuredNode,
  type PositionedEdge,
  type PositionedNode
} from '../core/layout-engine.ts';
import type { ArchSliceV1 } from '../core/types.ts';
import { createSameOriginWorker } from './trusted-worker.ts';

export { deterministicGridFallback, type LayoutResult, type MeasuredNode, type PositionedEdge, type PositionedNode };

const ELK = (ELKApi as any).default ?? ELKApi;
const SVG_NS = 'http://www.w3.org/2000/svg';
const LAYOUT_CACHE_LIMIT = 32;

/**
 * Main-thread font measurement helper (post stylesheet load & `document.fonts.ready`).
 */
export class CardMeasurer {
  private svg: SVGSVGElement;
  private titleEl: SVGTextElement;
  private subEl: SVGTextElement;
  private cache = new Map<string, { width: number; height: number }>();

  constructor(hostRoot: ShadowRoot | HTMLElement) {
    this.svg = document.createElementNS(SVG_NS, 'svg');
    this.svg.setAttribute('class', 'measure-svg');
    this.svg.setAttribute('aria-hidden', 'true');
    this.titleEl = document.createElementNS(SVG_NS, 'text');
    this.titleEl.setAttribute('class', 't-title');
    this.subEl = document.createElementNS(SVG_NS, 'text');
    this.subEl.setAttribute('class', 't-sub');
    this.svg.append(this.titleEl, this.subEl);
    hostRoot.appendChild(this.svg);
  }

  invalidate(): void {
    this.cache.clear();
  }

  measure(label: string, sub: string, hasBadge: boolean): { width: number; height: number } {
    const key = `${label}\0${sub}\0${hasBadge ? '1' : '0'}`;
    const hit = this.cache.get(key);
    if (hit) return hit;

    this.titleEl.textContent = label;
    this.subEl.textContent = sub;
    const titleW = Math.ceil(this.titleEl.getComputedTextLength());
    const subW = sub ? Math.ceil(this.subEl.getComputedTextLength()) : 0;
    const size = {
      width: Math.max(156, Math.min(264, Math.max(titleW, subW) + 46)),
      height: hasBadge ? 88 : 68
    };
    this.cache.set(key, size);
    return size;
  }

  destroy(): void {
    this.svg.remove();
    this.cache.clear();
  }
}

export class ElkLayoutClient {
  private workerUrl: string | null;
  private elk: any = null;
  private workerDisabled = false;
  private destroyed = false;
  private cache = new Map<string, LayoutResult>();
  private latestSeq = 0;

  constructor(workerUrl: string | null) {
    this.workerUrl = workerUrl;
  }

  setWorkerUrl(url: string | null): void {
    if (url === this.workerUrl) return;
    this.workerUrl = url;
    this.workerDisabled = false;
    this.resetWorker();
  }

  private resetWorker(): void {
    try { this.elk?.terminateWorker?.(); } catch {}
    this.elk = null;
  }

  private putCache(key: string, val: LayoutResult): void {
    if (this.cache.has(key)) this.cache.delete(key);
    this.cache.set(key, val);
    while (this.cache.size > LAYOUT_CACHE_LIMIT) {
      const oldest = this.cache.keys().next().value;
      if (oldest !== undefined) this.cache.delete(oldest);
      else break;
    }
  }

  private getElk(): any | null {
    if (this.destroyed || this.workerDisabled || !this.workerUrl || typeof Worker === 'undefined') return null;
    if (!this.elk) {
      try {
        const url = this.workerUrl;
        this.elk = new ELK({
          workerFactory: () => createSameOriginWorker(url)
        });
      } catch {
        this.workerDisabled = true;
        return null;
      }
    }
    return this.elk;
  }

  async layoutSlice(
    slice: ArchSliceV1,
    measured: MeasuredNode[]
  ): Promise<LayoutResult | null> {
    if (this.destroyed) return null;
    const seq = ++this.latestSeq;

    const cacheKey = [
      slice.generation,
      slice.viewKind,
      slice.groupingMode,
      slice.scopeContainerId ?? '',
      slice.focusNodeId ?? '',
      measured.map((m) => `${m.id}:${m.width}x${m.height}`).join(','),
      slice.edges.map((e) => `${e.id}:${e.source}>${e.target}`).join(',')
    ].join('|');

    const hit = this.cache.get(cacheKey);
    if (hit) {
      this.putCache(cacheKey, hit);
      return hit;
    }

    const star = tryBalancedStarLayout(slice, measured, 'elk-worker');
    if (star) {
      this.putCache(cacheKey, star);
      return star;
    }

    const elk = this.getElk();
    if (!elk) {
      const fb = deterministicGridFallback(measured, slice.edges);
      this.putCache(cacheKey, fb);
      return fb;
    }

    const t0 = performance.now();
    const graph = buildElkGraphInput(slice, measured);

    let timer: ReturnType<typeof setTimeout> | null = null;
    try {
      const laidOut = await Promise.race([
        elk.layout(graph),
        new Promise((_, reject) => {
          timer = setTimeout(() => reject(new Error('ELK worker timeout')), 2500);
        })
      ]);
      if (timer !== null) clearTimeout(timer);

      if (this.destroyed || seq !== this.latestSeq) return null;

      const result = parseElkLayoutOutput(laidOut, slice, 'elk-worker', Number((performance.now() - t0).toFixed(2)));
      this.putCache(cacheKey, result);
      return result;
    } catch {
      if (timer !== null) clearTimeout(timer);
      if (this.destroyed || seq !== this.latestSeq) return null;
      if (this.elk === elk) {
        this.workerDisabled = true;
        this.resetWorker();
      }
      const fb = deterministicGridFallback(measured, slice.edges);
      this.putCache(cacheKey, fb);
      return fb;
    }
  }

  destroy(): void {
    this.destroyed = true;
    this.latestSeq++;
    this.resetWorker();
    this.cache.clear();
  }
}
