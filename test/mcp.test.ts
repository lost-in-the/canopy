import { spawnSync } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { handleMcpMessage } from '../src/node/mcp.ts';

const REPO_ROOT = resolve(import.meta.dirname, '..');
const CLI_PATH = join(REPO_ROOT, 'scripts', 'canopy-cli.mjs');

const tempDirs: string[] = [];
function makeTempDir(prefix: string): string {
  const d = mkdtempSync(join(tmpdir(), prefix));
  tempDirs.push(d);
  return d;
}

afterEach(() => {
  while (tempDirs.length > 0) {
    const d = tempDirs.pop()!;
    rmSync(d, { recursive: true, force: true });
  }
});

const SAMPLE_GRAPH = {
  $schema: 'canopy.author.v1',
  title: 'Webhook Relay',
  preset: 'c4',
  groups: { edge: 'Ingress & Edge', core: 'Relay Core', data: 'Storage' },
  nodes: [
    { key: 'sender', kind: 'external', label: 'Partner Webhook', group: 'edge' },
    { key: 'ingest', kind: 'api', label: 'Webhook Ingest API', group: 'core', badges: ['HMAC'] },
    { key: 'queue', kind: 'queue', label: 'Delivery Queue', group: 'data', badges: ['NATS'] },
    { key: 'worker', kind: 'worker', label: 'Retry Worker', group: 'core', badges: ['Go'] }
  ],
  edges: [
    { from: 'sender', to: 'ingest', via: 'POST /hook' },
    { from: 'ingest', to: 'queue', via: 'enqueue', async: true },
    { from: 'queue', to: 'worker', via: 'consume', async: true }
  ],
  flows: [
    {
      id: 'deliver',
      title: 'Webhook Delivery',
      scenarios: [
        { id: 'ok', label: '200 OK', conditions: { retry_needed: false } },
        { id: 'retry', label: 'Backoff Retry', conditions: { retry_needed: true } }
      ],
      spans: [
        { id: 's1', parentId: null, order: 1, from: 'sender', to: 'ingest', kind: 'call', label: 'POST signed payload' },
        { id: 's2', parentId: 's1', order: 1, from: 'ingest', to: 'queue', kind: 'enqueue', label: 'Enqueue delivery' },
        { id: 's3', parentId: null, order: 2, from: 'queue', to: 'worker', kind: 'consume', links: ['s2'], label: 'Pop job' },
        { id: 's4', parentId: 's3', order: 1, from: 'worker', to: 'queue', kind: 'enqueue', branch: 'opt', condition: 'retry_needed', label: 'Re-enqueue backoff' }
      ]
    }
  ]
};

const SAMPLE_DIFF = {
  $schema: 'canopy.diff.author.v1',
  target: 'webhook-relay',
  title: 'Add Dead-Letter Store',
  operations: [
    // Uses group KEY ("data") rather than display name ("Storage") — verifies meta.groups resolution
    { op: 'add_node', key: 'dlq', kind: 'database', label: 'Dead Letter DB', group: 'data', badges: ['Postgres'] },
    { op: 'add_edge', from: 'worker', to: 'dlq', via: 'INSERT failed' }
  ]
};

describe('Canopy MCP stdio server', () => {
  it('handles initialize, notifications, ping, tools/list, and canopy_guide', async () => {
    const init = await handleMcpMessage({
      jsonrpc: '2.0',
      id: 1,
      method: 'initialize',
      params: { protocolVersion: '2024-11-05', clientInfo: { name: 'test', version: '1.0' } }
    });
    expect(init?.error).toBeUndefined();
    expect((init?.result as { serverInfo: { name: string } }).serverInfo.name).toBe('canopy');

    const notif = await handleMcpMessage({ jsonrpc: '2.0', method: 'notifications/initialized' });
    expect(notif).toBeNull();

    const ping = await handleMcpMessage({ jsonrpc: '2.0', id: 2, method: 'ping' });
    expect(ping?.result).toEqual({});

    const list = await handleMcpMessage({ jsonrpc: '2.0', id: 3, method: 'tools/list' });
    const toolNames = ((list?.result as { tools: Array<{ name: string }> }).tools).map((t) => t.name);
    expect(toolNames).toEqual(['canopy_guide', 'canopy_validate', 'canopy_compile', 'canopy_export']);

    const guide = await handleMcpMessage({
      jsonrpc: '2.0',
      id: 4,
      method: 'tools/call',
      params: { name: 'canopy_guide', arguments: { topic: 'flow' } }
    });
    const text = (guide?.result as { content: Array<{ text: string }> }).content[0]!.text;
    expect(text).toContain('scenarios');
    expect(text).toContain('spans');

    const receiptGuide = await handleMcpMessage({
      jsonrpc: '2.0',
      id: 5,
      method: 'tools/call',
      params: { name: 'canopy_guide', arguments: { topic: 'receipts' } }
    });
    const receiptText = (receiptGuide?.result as { content: Array<{ text: string }> }).content[0]!.text;
    expect(receiptText).toContain('agent-interpretation');
    expect(receiptText).toContain('assertionDelta');
  });

  it('validates inline graphs & diffs, resolves group keys via meta.groups, warns on unknown span properties, and exports HTML/SVG/Mermaid', async () => {
    const dir = makeTempDir('canopy-mcp-');

    // Validate inline graph with an unrecognized span key to verify warning surfacing
    const withTypo = structuredClone(SAMPLE_GRAPH);
    (withTypo.flows[0]!.spans[0] as Record<string, unknown>).scenarioId = 'ok';
    const valWarn = await handleMcpMessage({
      jsonrpc: '2.0',
      id: 10,
      method: 'tools/call',
      params: { name: 'canopy_validate', arguments: { document: withTypo } }
    });
    const valWarnBody = JSON.parse((valWarn?.result as { content: Array<{ text: string }> }).content[0]!.text);
    expect(valWarnBody.ok).toBe(true);
    expect(valWarnBody.warnings.some((w: { message: string }) => w.message.includes('scenarioIds'))).toBe(true);

    // Compile diff against inline base graph (verifying group key "data" -> "Storage")
    const compDiff = await handleMcpMessage({
      jsonrpc: '2.0',
      id: 11,
      method: 'tools/call',
      params: { name: 'canopy_compile', arguments: { document: SAMPLE_DIFF, baseDocument: SAMPLE_GRAPH } }
    });
    const compBody = JSON.parse((compDiff?.result as { content: Array<{ text: string }> }).content[0]!.text);
    expect(compBody.ok).toBe(true);
    expect(compBody.compiled.operations[0].node.memberships.domainCluster).toBe('Storage');

    // Export single-file HTML + SVG + Mermaid via MCP
    const htmlOut = join(dir, 'relay.html');
    const expHtml = await handleMcpMessage({
      jsonrpc: '2.0',
      id: 12,
      method: 'tools/call',
      params: {
        name: 'canopy_export',
        arguments: {
          document: SAMPLE_GRAPH,
          diffDocument: SAMPLE_DIFF,
          format: 'html',
          outPath: htmlOut
        }
      }
    });
    const expHtmlBody = JSON.parse((expHtml?.result as { content: Array<{ text: string }> }).content[0]!.text);
    expect(expHtmlBody.ok).toBe(true);
    expect(existsSync(htmlOut)).toBe(true);
    const htmlStr = readFileSync(htmlOut, 'utf8');
    expect(htmlStr).not.toContain('<script');
    expect(htmlStr).toContain('Dead Letter DB');

    const expMmd = await handleMcpMessage({
      jsonrpc: '2.0',
      id: 13,
      method: 'tools/call',
      params: {
        name: 'canopy_export',
        arguments: { document: SAMPLE_GRAPH, format: 'mermaid', view: 'sequence', scenario: 'retry' }
      }
    });
    const mmdText = (expMmd?.result as { content: Array<{ text: string }> }).content[0]!.text;
    expect(mmdText).toContain('sequenceDiagram');
    expect(mmdText).toContain('Re-enqueue backoff');

    // Invalid scenario ID returns explicit error with available scenario IDs
    const badScenario = await handleMcpMessage({
      jsonrpc: '2.0',
      id: 14,
      method: 'tools/call',
      params: {
        name: 'canopy_export',
        arguments: { document: SAMPLE_GRAPH, format: 'mermaid', view: 'sequence', scenario: 'does-not-exist' }
      }
    });
    expect((badScenario?.result as { isError?: boolean }).isError).toBe(true);
    expect((badScenario?.result as { content: Array<{ text: string }> }).content[0]!.text).toContain('retry');

    // Claim-level receipt compilation + validation warnings (missing provenance / runtime.source)
    const receiptDiff = {
      ...SAMPLE_DIFF,
      operations: [
        {
          op: 'add_node',
          key: 'dlq',
          kind: 'database',
          label: 'Dead Letter DB',
          group: 'data',
          receipt: {
            snapshot: 'woods@5743f5d',
            extraction: { status: 'verified', detail: 'clean build' },
            focusBound: { status: 'bounded_none', maxHops: 3 },
            runtime: { status: 'verified' },
            assertionDelta: 'weakened'
          }
        }
      ]
    };
    const valReceipt = await handleMcpMessage({
      jsonrpc: '2.0',
      id: 15,
      method: 'tools/call',
      params: { name: 'canopy_validate', arguments: { document: receiptDiff, baseDocument: SAMPLE_GRAPH } }
    });
    const valReceiptBody = JSON.parse((valReceipt?.result as { content: Array<{ text: string }> }).content[0]!.text);
    expect(valReceiptBody.ok).toBe(true);
    expect(valReceiptBody.warnings.some((w: { message: string }) => w.message.includes('provenance'))).toBe(true);
    expect(valReceiptBody.warnings.some((w: { message: string }) => w.message.includes('observation source'))).toBe(true);

    // Export HTML with claim-level receipts preserved and explicit "No row within bounds" / "weakened"
    const receiptHtmlOut = join(dir, 'receipts.html');
    await handleMcpMessage({
      jsonrpc: '2.0',
      id: 16,
      method: 'tools/call',
      params: {
        name: 'canopy_export',
        arguments: { document: SAMPLE_GRAPH, diffDocument: receiptDiff, format: 'html', outPath: receiptHtmlOut }
      }
    });
    const receiptHtml = readFileSync(receiptHtmlOut, 'utf8');
    expect(receiptHtml).toContain('No row within bounds');
    expect(receiptHtml).toContain('assertion: weakened');
    expect(receiptHtml).toContain('woods@5743f5d');
  });

  it('runs end-to-end as a stdio subprocess via `canopy mcp`', () => {
    const dir = makeTempDir('canopy-mcp-sub-');
    const mapFile = join(dir, 'relay.canopy.json');
    writeFileSync(mapFile, JSON.stringify(SAMPLE_GRAPH, null, 2), 'utf8');

    const inputLines = [
      JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: '2024-11-05' } }),
      JSON.stringify({ jsonrpc: '2.0', method: 'notifications/initialized' }),
      JSON.stringify({ jsonrpc: '2.0', id: 2, method: 'tools/call', params: { name: 'canopy_validate', arguments: { path: dir } } }),
      'not valid json',
      JSON.stringify({ jsonrpc: '2.0', id: 3, method: 'tools/call', params: { name: 'nonexistent', arguments: {} } })
    ].join('\n');

    const res = spawnSync(process.execPath, [CLI_PATH, 'mcp'], {
      input: `${inputLines}\n`,
      encoding: 'utf8',
      timeout: 10000
    });
    expect(res.status).toBe(0);
    const lines = res.stdout.trim().split('\n').map((l) => JSON.parse(l));
    expect(lines).toHaveLength(4);
    expect(lines[0].id).toBe(1);
    expect(lines[0].result.serverInfo.name).toBe('canopy');
    const valPayload = JSON.parse(lines[1].result.content[0].text);
    expect(valPayload.ok).toBe(true);
    expect(valPayload.maps).toHaveLength(1);
    expect(lines[2].error.code).toBe(-32700);
    expect(lines[3].error.code).toBe(-32602);
  });
});
