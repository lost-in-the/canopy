import { stripIllegalXmlChars } from './svg-palette.ts';

export const GLYPHS: Record<string, string> = {
  person: 'M6 2a2.1 2.1 0 1 0 0 4.2a2.1 2.1 0 1 0 0-4.2 M2.4 10.2c.4-1.8 1.8-2.8 3.6-2.8s3.2 1 3.6 2.8',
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

export function truncateText(text: string, maxChars: number): string {
  return text.length > maxChars ? `${text.slice(0, maxChars - 1)}…` : text;
}

/**
 * Fits a monospace pill label inside `maxWidth` px with comfortable horizontal padding
 * so characters never touch or clip the rounded pill border.
 */
export function fitPillLabel(
  text: string,
  maxWidth: number,
  charWidth = 6.2,
  padX = 18
): { text: string; width: number; truncated: boolean } {
  const maxChars = Math.max(4, Math.floor((maxWidth - padX) / charWidth));
  const truncated = text.length > maxChars;
  const fitted = truncated ? truncateText(text, maxChars) : text;
  const width = Math.min(maxWidth, Math.ceil(fitted.length * charWidth + padX));
  return { text: fitted, width, truncated };
}

export function escapeXml(text: string): string {
  return stripIllegalXmlChars(text)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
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
