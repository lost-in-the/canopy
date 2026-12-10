import { resolveKindStyle } from '../core/presets.ts';
import {
  PRINT_LIGHT_PALETTE,
  resolveToken,
  stripIllegalXmlChars,
  type ResolvedPalette
} from '../core/svg-palette.ts';

export type { ResolvedPalette };

const SVG_NS = 'http://www.w3.org/2000/svg';
const MAX_PNG_DIM = 4096;

function readHostPalette(host: HTMLElement): ResolvedPalette {
  const cs = getComputedStyle(host);
  const v = (name: string, fb: string) => cs.getPropertyValue(name).trim() || fb;
  return {
    bg: v('--c-bg', '#222126'),
    panel: v('--c-panel', '#1B1A1F'),
    surface: v('--c-surface', '#28272D'),
    bright: v('--c-bright', '#FCFCFD'),
    text: v('--c-text', '#E5E8EB'),
    mut: v('--c-mut', '#9BA5B0'),
    dim: v('--c-dim', '#86919E'),
    rule: v('--c-rule', '#3B3942'),
    rule2: v('--c-rule2', '#4A4852'),
    select: v('--c-select', '#B580BC'),
    link: v('--c-link', '#7EB1D4'),
    fresh: v('--c-fresh', '#7DAA9E'),
    mod: v('--c-mod', '#F1B73A'),
    hot: v('--c-hot', '#EF8A3C'),
    risk: v('--c-risk', '#EE665F')
  };
}

function accentForElement(el: Element, presetId: string, p: ResolvedPalette): string {
  if (el.classList.contains('status-proposed')) return p.fresh;
  if (el.classList.contains('status-modified')) return p.mod;
  if (el.classList.contains('status-removed')) return p.risk;
  const kind = el.getAttribute('data-kind');
  if (kind) {
    const style = resolveKindStyle(presetId, kind);
    return resolveToken(style.accentToken, p);
  }
  return p.rule2;
}

/**
 * Produces a 100% standalone, valid XML SVG string with resolved presentation colors,
 * sanitized control characters, and preserved per-role arrowhead colors.
 */
export function buildStandaloneSvg(
  liveSvg: SVGSVGElement,
  host: HTMLElement,
  opts: { width: number; height: number; presetId?: string; theme?: 'current' | 'print-light' }
): string {
  const palette = opts.theme === 'print-light' ? PRINT_LIGHT_PALETTE : readHostPalette(host);
  const presetId = opts.presetId ?? 'rails-woods';
  const clone = liveSvg.cloneNode(true) as SVGSVGElement;

  clone.setAttribute('xmlns', SVG_NS);
  clone.setAttribute('width', String(opts.width));
  clone.setAttribute('height', String(opts.height));
  clone.setAttribute('viewBox', `0 0 ${opts.width} ${opts.height}`);

  // Strip invisible interactive hit-areas and suppressed/hidden labels so exported SVG has zero black polygons
  for (const hit of clone.querySelectorAll('.edge-path-hit')) hit.remove();
  for (const sup of clone.querySelectorAll('.edge-lbl-g.suppressed')) sup.remove();
  if (liveSvg.getAttribute('data-lod') === 'compact') {
    for (const lbl of clone.querySelectorAll('.edge-lbl-g:not(.highlighted):not(.bus-lbl):not(.status-proposed):not(.status-removed)')) {
      lbl.remove();
    }
  }
  for (const lbl of clone.querySelectorAll('.edge-lbl-g.low-signal:not(.highlighted):not(.status-proposed):not(.status-removed)')) {
    lbl.remove();
  }

  // Sanitize any control chars in text nodes so XML is always valid
  for (const t of clone.querySelectorAll('text')) {
    if (t.textContent) t.textContent = stripIllegalXmlChars(t.textContent);
  }

  const camera = clone.querySelector('[data-canopy-camera]');
  if (camera) camera.setAttribute('transform', 'translate(0, 0) scale(1)');

  const bg = document.createElementNS(SVG_NS, 'rect');
  bg.setAttribute('x', '0');
  bg.setAttribute('y', '0');
  bg.setAttribute('width', String(opts.width));
  bg.setAttribute('height', String(opts.height));
  bg.setAttribute('fill', palette.panel);
  clone.insertBefore(bg, clone.firstChild);

  for (const el of clone.querySelectorAll('.lane-bg')) {
    el.setAttribute('fill', palette.bg);
    el.setAttribute('fill-opacity', '0.45');
    el.setAttribute('stroke', palette.rule);
    el.setAttribute('stroke-dasharray', '2 3');
  }
  for (const el of clone.querySelectorAll('.lifeline')) {
    el.setAttribute('stroke', palette.rule2);
    el.setAttribute('stroke-width', '1.2');
    el.setAttribute('stroke-dasharray', '4 4');
  }
  for (const el of clone.querySelectorAll('.tx-box')) {
    el.setAttribute('fill', palette.mod);
    el.setAttribute('fill-opacity', '0.09');
    el.setAttribute('stroke', palette.mod);
    el.setAttribute('stroke-width', '1.2');
    el.setAttribute('stroke-dasharray', '5 3');
  }
  for (const el of clone.querySelectorAll('.tx-label')) {
    el.setAttribute('fill', palette.mod);
    el.setAttribute('font-family', 'ui-monospace, monospace');
    el.setAttribute('font-size', '9');
    el.setAttribute('font-weight', '700');
  }
  for (const el of clone.querySelectorAll('.t-lane-sub')) {
    el.setAttribute('fill', palette.dim);
    el.setAttribute('font-family', 'ui-monospace, monospace');
    el.setAttribute('font-size', '8.4');
  }
  for (const el of clone.querySelectorAll('.node-g.diff-bg')) {
    el.setAttribute('opacity', '0.62');
  }
  for (const el of clone.querySelectorAll('.edge-g.diff-bg')) {
    el.setAttribute('opacity', '0.34');
  }
  for (const el of clone.querySelectorAll('.edge-lbl-g.diff-bg')) {
    el.setAttribute('opacity', '0.38');
  }
  for (const el of clone.querySelectorAll('.node-g.flow-skipped, .edge-g.flow-skipped, .edge-lbl-g.flow-skipped')) {
    el.setAttribute('opacity', '0.45');
  }

  for (const el of clone.querySelectorAll('.card-rect')) {
    const isChromatic =
      el.classList.contains('status-proposed') ||
      el.classList.contains('status-modified') ||
      el.classList.contains('status-removed');
    const stroke = isChromatic ? accentForElement(el, presetId, palette) : palette.rule2;
    el.setAttribute('fill', el.classList.contains('kind-tail') ? palette.surface : palette.bg);
    el.setAttribute('stroke', stroke);
    el.setAttribute('stroke-width', el.classList.contains('status-proposed') || el.classList.contains('status-modified') ? '1.85' : '1.25');
    if (el.getAttribute('data-dashed') === 'true' || el.classList.contains('kind-external') || el.classList.contains('status-proposed') || el.classList.contains('status-removed')) {
      el.setAttribute('stroke-dasharray', '4 3');
    }
  }

  for (const el of clone.querySelectorAll('.card-divider')) {
    const stroke = el.classList.contains('status-proposed')
      ? palette.fresh
      : el.classList.contains('status-modified')
        ? palette.mod
        : el.classList.contains('status-removed')
          ? palette.risk
          : palette.rule;
    el.setAttribute('stroke', stroke);
    el.setAttribute('stroke-width', '1');
    if (el.classList.contains('status-proposed') || el.classList.contains('status-modified') || el.classList.contains('status-removed')) {
      el.setAttribute('stroke-opacity', '0.5');
    }
  }

  for (const el of clone.querySelectorAll('.chip-glyph')) {
    el.setAttribute('fill', 'none');
    el.setAttribute('stroke', accentForElement(el, presetId, palette));
    el.setAttribute('stroke-width', '1.45');
    el.setAttribute('stroke-linecap', 'round');
    el.setAttribute('stroke-linejoin', 'round');
  }

  for (const el of clone.querySelectorAll('.t-eyebrow')) {
    el.setAttribute('fill', palette.mut);
    el.setAttribute('font-family', 'system-ui, -apple-system, sans-serif');
    el.setAttribute('font-size', '9.2');
    el.setAttribute('font-weight', '600');
  }
  for (const el of clone.querySelectorAll('.t-title')) {
    el.setAttribute('fill', palette.bright);
    el.setAttribute('font-family', 'system-ui, -apple-system, sans-serif');
    el.setAttribute('font-size', '12');
    el.setAttribute('font-weight', '600');
  }
  for (const el of clone.querySelectorAll('.t-sub')) {
    el.setAttribute('fill', palette.mut);
    el.setAttribute('font-family', 'ui-monospace, monospace');
    el.setAttribute('font-size', '10');
  }
  for (const el of clone.querySelectorAll('.badge-rect')) {
    el.setAttribute('fill', palette.surface);
    el.setAttribute('stroke', el.classList.contains('hot') ? palette.hot : el.classList.contains('proposed') ? palette.fresh : palette.rule);
  }
  for (const el of clone.querySelectorAll('.badge-text')) {
    el.setAttribute('fill', el.classList.contains('hot') ? palette.hot : el.classList.contains('proposed') ? palette.fresh : palette.mut);
    el.setAttribute('font-family', 'ui-monospace, monospace');
    el.setAttribute('font-size', '9.5');
  }
  for (const el of clone.querySelectorAll('.edge-halo')) {
    el.setAttribute('fill', 'none');
    el.setAttribute('stroke', palette.panel);
    el.setAttribute('stroke-width', '4.5');
  }
  for (const el of clone.querySelectorAll('.bus-junction')) {
    el.setAttribute('fill', palette.dim);
  }
  for (const el of clone.querySelectorAll('.edge-path')) {
    el.setAttribute('fill', 'none');
    const color = el.classList.contains('status-proposed')
      ? palette.fresh
      : el.classList.contains('status-removed')
        ? palette.risk
        : el.classList.contains('flow-active') || el.classList.contains('flow-visited')
          ? palette.link
          : palette.dim;
    el.setAttribute('stroke', color);
    el.setAttribute('stroke-width', el.classList.contains('flow-active') ? '2.2' : el.classList.contains('bus-trunk') ? '1.85' : '1.4');
    if (el.classList.contains('async') || el.classList.contains('status-proposed') || el.classList.contains('status-removed')) {
      el.setAttribute('stroke-dasharray', '5 4');
    }
  }
  for (const el of clone.querySelectorAll('.edge-lbl-bg')) {
    const parent = el.parentElement;
    el.setAttribute('fill', parent?.classList.contains('bus-lbl') ? palette.bg : palette.panel);
    el.setAttribute(
      'stroke',
      parent?.classList.contains('status-proposed')
        ? palette.fresh
        : parent?.classList.contains('status-removed')
          ? palette.risk
          : parent?.classList.contains('bus-lbl')
            ? palette.rule2
            : palette.rule
    );
  }
  for (const el of clone.querySelectorAll('.edge-lbl-txt')) {
    const parent = el.parentElement;
    el.setAttribute(
      'fill',
      parent?.classList.contains('status-proposed')
        ? palette.fresh
        : parent?.classList.contains('status-removed')
          ? palette.risk
          : parent?.classList.contains('bus-lbl')
            ? palette.text
            : palette.mut
    );
    el.setAttribute('font-family', 'ui-monospace, monospace');
    el.setAttribute('font-size', '9.2');
    if (parent?.classList.contains('bus-lbl') || parent?.classList.contains('status-proposed')) {
      el.setAttribute('font-weight', '600');
    }
  }
  for (const el of clone.querySelectorAll('.fork-badge')) {
    el.setAttribute('fill', palette.panel);
    el.setAttribute('stroke', palette.hot);
  }
  for (const el of clone.querySelectorAll('.fork-text')) {
    el.setAttribute('fill', palette.hot);
    el.setAttribute('font-family', 'ui-monospace, monospace');
    el.setAttribute('font-size', '8.8');
  }

  // Preserve per-role marker arrowhead colors
  const markerColors: Record<string, string> = {
    'canopy-arrow': palette.dim,
    'canopy-arrow-hi': palette.select,
    'canopy-arrow-add': palette.fresh,
    'canopy-arrow-del': palette.risk,
    'canopy-arrow-info': palette.link
  };
  for (const [id, fill] of Object.entries(markerColors)) {
    const p = clone.querySelector(`#${id} path`);
    if (p) p.setAttribute('fill', fill);
  }

  return new XMLSerializer().serializeToString(clone);
}

/**
 * Strict-CSP PNG rasterizer via `data:image/svg+xml` with canvas dimension cap (<= 4096px).
 */
export async function renderSvgToPngDataUrl(
  svgMarkup: string,
  width: number,
  height: number,
  requestedScale = 2
): Promise<{ dataUrl: string; byteLength: number; scale: number }> {
  const maxDim = Math.max(width, height, 1);
  const scale = Math.min(requestedScale, MAX_PNG_DIM / maxDim);
  const outW = Math.max(1, Math.round(width * scale));
  const outH = Math.max(1, Math.round(height * scale));

  const dataUrl = `data:image/svg+xml;charset=utf-8,${encodeURIComponent(svgMarkup)}`;
  const img = new Image();
  await new Promise<void>((resolve, reject) => {
    img.onload = () => resolve();
    img.onerror = () => reject(new Error('PNG export failed: SVG data: URI could not be rasterized (check img-src CSP)'));
    img.src = dataUrl;
  });

  const canvas = document.createElement('canvas');
  canvas.width = outW;
  canvas.height = outH;
  const ctx = canvas.getContext('2d');
  if (!ctx) throw new Error('Canvas 2D context unavailable');
  ctx.scale(scale, scale);
  ctx.drawImage(img, 0, 0, width, height);

  const pngUrl = canvas.toDataURL('image/png');
  const b64 = pngUrl.split(',')[1] ?? '';
  return { dataUrl: pngUrl, byteLength: Math.floor((b64.length * 3) / 4), scale };
}
