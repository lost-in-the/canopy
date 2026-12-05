import { sha256Hex } from './sha256.ts';

export const SYNTHETIC_PREFIX = 'syn:';

const MERMAID_RESERVED = new Set([
  'end', 'subgraph', 'graph', 'flowchart', 'class', 'classdef', 'style', 'linkstyle', 'click', 'call', 'href', 'default'
]);

export interface IdEncodingOptions {
  /**
   * Set true only if matching a Rails host where ActiveSupport's `to_json`
   * escapes `<`, `>`, `&`, U+2028, U+2029 as `\uXXXX` inside `Digest::SHA256`.
   * Standard `JSON.generate` / Ruby `json` uses false (default).
   */
  escapeHtmlEntities?: boolean;
}

function encodeCanonicalJson(value: unknown, opts?: IdEncodingOptions): string {
  const raw = JSON.stringify(value);
  if (!opts?.escapeHtmlEntities) return raw;
  return raw
    .replace(/</g, '\\u003c')
    .replace(/>/g, '\\u003e')
    .replace(/&/g, '\\u0026')
    .replace(/\u2028/g, '\\u2028')
    .replace(/\u2029/g, '\\u2029');
}

/**
 * Matches WoodsMap::GraphElements.node_id([identifier, type]):
 * `"n_#{Digest::SHA256.hexdigest([identifier, type].to_json)}"`
 */
export function canopyNodeId(identifier: string, type: string, opts?: IdEncodingOptions): string {
  return `n_${sha256Hex(encodeCanonicalJson([identifier, type], opts))}`;
}

/**
 * Matches WoodsMap::GraphElements.edge_id:
 * `"e_#{Digest::SHA256.hexdigest([[from, from_type], via, [to, to_type]].to_json)}"`
 */
export function canopyEdgeId(
  from: readonly [identifier: string, type: string],
  via: string,
  to: readonly [identifier: string, type: string],
  opts?: IdEncodingOptions
): string {
  return `e_${sha256Hex(encodeCanonicalJson([[from[0], from[1]], via, [to[0], to[1]]], opts))}`;
}

/**
 * Compact 16-char Mermaid-safe node ID matching WoodsMap::Neighbourhood#node_id:
 * `"n_#{Digest::SHA256.hexdigest([type, identifier].to_json)[0, 16]}"`
 */
export function mermaidNodeId(identifier: string, type: string, opts?: IdEncodingOptions): string {
  return `n_${sha256Hex(encodeCanonicalJson([type, identifier], opts)).slice(0, 16)}`;
}

export function isSyntheticId(id: string): boolean {
  return id.startsWith(SYNTHETIC_PREFIX);
}

export function syntheticGroupId(groupingMode: string, groupName: string): string {
  return `${SYNTHETIC_PREFIX}grp:${groupingMode}:${encodeURIComponent(groupName)}`;
}

export function syntheticTailId(groupingMode: string): string {
  return `${SYNTHETIC_PREFIX}tail:${groupingMode}`;
}

export function syntheticBundleId(sourceId: string, targetId: string): string {
  return `${SYNTHETIC_PREFIX}bundle:${sha256Hex(JSON.stringify([sourceId, targetId])).slice(0, 16)}`;
}

export function syntheticHubBucketId(
  hubId: string,
  direction: 'in' | 'out',
  via: string,
  group: string
): string {
  return `${SYNTHETIC_PREFIX}hub:${sha256Hex(JSON.stringify([hubId, direction, via, group])).slice(0, 16)}`;
}

/**
 * Deterministic code-point comparator (never locale-dependent like `localeCompare`).
 */
export function compareCodePoints(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

/**
 * Sanitize any node ID into a guaranteed-valid, non-reserved Mermaid identifier.
 */
export function sanitizeMermaidId(id: string): string {
  if (/^[A-Za-z][A-Za-z0-9_]*$/.test(id) && id.length <= 40 && !MERMAID_RESERVED.has(id.toLowerCase())) {
    return id;
  }
  return `m_${sha256Hex(id).slice(0, 16)}`;
}
