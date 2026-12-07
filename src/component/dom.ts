import { resolveKindStyle } from '../core/index.ts';

export const SVG_NS = 'http://www.w3.org/2000/svg';

export const GLYPHS: Record<string, string> = {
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

export function h<K extends keyof HTMLElementTagNameMap>(
  tag: K,
  attrs: Record<string, string> = {},
  text?: string
): HTMLElementTagNameMap[K] {
  const el = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs)) el.setAttribute(k, v);
  if (text !== undefined) el.textContent = text;
  return el;
}

export function svgEl(tag: string, attrs: Record<string, string | number> = {}, text?: string): SVGElement {
  const el = document.createElementNS(SVG_NS, tag);
  for (const [k, v] of Object.entries(attrs)) el.setAttribute(k, String(v));
  if (text !== undefined) el.textContent = text;
  return el;
}

export function truncateText(text: string, maxChars: number): string {
  return text.length > maxChars ? `${text.slice(0, maxChars - 1)}…` : text;
}

/** Converts an orthogonal polyline into a smooth SVG path with clamped quadratic corner fillets. */
export function roundedOrthoPath(points: Array<{ x: number; y: number }>, radius = 8): string {
  if (points.length === 0) return '';
  const clean: Array<{ x: number; y: number }> = [points[0]!];
  for (let i = 1; i < points.length; i++) {
    const p = points[i]!;
    const prev = clean[clean.length - 1]!;
    if (Math.hypot(p.x - prev.x, p.y - prev.y) < 0.5) continue;
    if (clean.length >= 2) {
      const a = clean[clean.length - 2]!;
      const dx1 = prev.x - a.x;
      const dy1 = prev.y - a.y;
      const dx2 = p.x - prev.x;
      const dy2 = p.y - prev.y;
      if (Math.abs(dx1 * dy2 - dy1 * dx2) < 0.5 && dx1 * dx2 + dy1 * dy2 >= 0) {
        clean[clean.length - 1] = p;
        continue;
      }
    }
    clean.push(p);
  }
  if (clean.length === 1) return `M ${clean[0]!.x} ${clean[0]!.y}`;
  if (clean.length === 2) return `M ${clean[0]!.x} ${clean[0]!.y} L ${clean[1]!.x} ${clean[1]!.y}`;

  const parts: string[] = [`M ${clean[0]!.x} ${clean[0]!.y}`];
  for (let i = 1; i < clean.length - 1; i++) {
    const prev = clean[i - 1]!;
    const curr = clean[i]!;
    const next = clean[i + 1]!;
    const d1 = Math.hypot(curr.x - prev.x, curr.y - prev.y);
    const d2 = Math.hypot(next.x - curr.x, next.y - curr.y);
    const r = Math.min(radius, d1 / 2, d2 / 2);
    if (r < 1) {
      parts.push(`L ${curr.x} ${curr.y}`);
      continue;
    }
    const p1x = curr.x - ((curr.x - prev.x) / d1) * r;
    const p1y = curr.y - ((curr.y - prev.y) / d1) * r;
    const p2x = curr.x + ((next.x - curr.x) / d2) * r;
    const p2y = curr.y + ((next.y - curr.y) / d2) * r;
    parts.push(`L ${p1x.toFixed(1)} ${p1y.toFixed(1)} Q ${curr.x} ${curr.y} ${p2x.toFixed(1)} ${p2y.toFixed(1)}`);
  }
  const last = clean[clean.length - 1]!;
  parts.push(`L ${last.x} ${last.y}`);
  return parts.join(' ');
}

export interface DrawCardOptions {
  presetId: string;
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
}

export function drawCardSvg(opts: DrawCardOptions): SVGGElement {
  const style = resolveKindStyle(opts.presetId, opts.kind);
  const statusCls = opts.status && opts.status !== 'existing' ? ` status-${opts.status}` : '';
  const kindCls = `kind-${opts.kind}`;
  const g = svgEl('g', {
    class: `node-g${statusCls}${opts.extraClass ? ` ${opts.extraClass}` : ''}`,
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
