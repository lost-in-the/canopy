import { existsSync, readFileSync } from 'node:fs';
import http, { type IncomingMessage, type Server, type ServerResponse } from 'node:http';
import { extname, resolve } from 'node:path';
import { scanWorkspace, type WorkspaceScanResult } from './workspace.ts';

export interface WorkspaceServerOptions {
  dataDir: string;
  distDir: string;
  host?: string;
  port?: number;
  basePath?: string;
  pollMs?: number;
  maxSseClients?: number;
}

export interface WorkspaceServerHandle {
  server: Server;
  host: string;
  port: number;
  basePath: string;
  url: string;
  close: () => Promise<void>;
}

const ALLOWED_ASSETS = new Set([
  'canopy.esm.js',
  'canopy-core.esm.js',
  'canopy.css',
  'canopy-index.worker.js',
  'canopy-layout.worker.js',
  'portal.js',
  'portal.css'
]);

const MIME: Record<string, string> = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8'
};

export const STRICT_CSP = [
  "default-src 'none'",
  "script-src 'self'",
  "require-trusted-types-for 'script'",
  "style-src 'self'",
  "font-src 'self'",
  "img-src 'self' data:",
  "connect-src 'self'",
  "object-src 'none'",
  "base-uri 'none'",
  "form-action 'self'",
  "frame-ancestors 'none'"
].join('; ');

export function normalizeBasePath(raw: string | undefined): string {
  if (!raw) return '';
  const trimmed = raw.trim().replace(/^\/+|\/+$/g, '');
  if (!trimmed) return '';
  const normalized = `/${trimmed}`;
  if (!/^(\/[A-Za-z0-9._~-]+)+$/.test(normalized)) {
    throw new Error(`Invalid CANOPY_BASE_PATH "${raw}" (only URL-safe path segments allowed)`);
  }
  return normalized;
}

function writeJson(res: ServerResponse, status: number, payload: unknown): void {
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Content-Security-Policy': STRICT_CSP,
    'Cache-Control': 'no-store',
    'X-Content-Type-Options': 'nosniff'
  });
  res.end(JSON.stringify(payload));
}

function writeText(res: ServerResponse, status: number, text: string, contentType = 'text/plain; charset=utf-8'): void {
  res.writeHead(status, {
    'Content-Type': contentType,
    'Content-Security-Policy': STRICT_CSP,
    'Cache-Control': 'no-store',
    'X-Content-Type-Options': 'nosniff'
  });
  res.end(text);
}

/**
 * Starts Canopy's zero-dependency, read-only, strict-CSP workspace HTTP server.
 * Used identically by `canopy serve <dir>` and the Alpine Docker container.
 */
export async function startWorkspaceServer(opts: WorkspaceServerOptions): Promise<WorkspaceServerHandle> {
  const dataDir = resolve(opts.dataDir);
  const distDir = resolve(opts.distDir);
  const portalDir = resolve(distDir, 'portal');
  const host = opts.host ?? '127.0.0.1';
  const port = opts.port ?? 4173;
  const basePath = normalizeBasePath(opts.basePath);
  const pollMs = Number.isFinite(opts.pollMs) ? Math.max(500, opts.pollMs!) : 1500;
  const maxSseClients = Number.isFinite(opts.maxSseClients) ? Math.max(1, opts.maxSseClients!) : 64;

  const rawPortalHtmlPath = resolve(portalDir, 'index.html');
  if (!existsSync(rawPortalHtmlPath)) {
    throw new Error(`Missing built portal HTML at ${rawPortalHtmlPath}. Run \`npm run build\` first.`);
  }
  const portalHtml = readFileSync(rawPortalHtmlPath, 'utf8').replaceAll('__BASE__', basePath);

  let cachedScan: WorkspaceScanResult = scanWorkspace(dataDir);
  let lastScanAt = Date.now();

  const refreshScan = (force = false): WorkspaceScanResult => {
    const now = Date.now();
    if (!force && now - lastScanAt < 250) return cachedScan;
    try {
      cachedScan = scanWorkspace(dataDir);
      lastScanAt = now;
    } catch {
      // Keep last known scan if directory is temporarily mid-swap
    }
    return cachedScan;
  };

  // Live SSE clients (stat-inode polling + 25s heartbeat)
  const sseClients = new Set<ServerResponse>();
  let pollTimer: ReturnType<typeof setInterval> | null = null;
  let heartbeatTimer: ReturnType<typeof setInterval> | null = null;

  const stopWatchersIfIdle = () => {
    if (sseClients.size > 0) return;
    if (pollTimer) { clearInterval(pollTimer); pollTimer = null; }
    if (heartbeatTimer) { clearInterval(heartbeatTimer); heartbeatTimer = null; }
  };

  const ensureWatchers = () => {
    if (!pollTimer) {
      pollTimer = setInterval(() => {
        const prevFp = cachedScan.fingerprint;
        const next = refreshScan(true);
        if (next.fingerprint !== prevFp) {
          const msg = `event: changed\ndata: ${JSON.stringify({ fingerprint: next.fingerprint, maps: next.maps.length })}\n\n`;
          for (const client of sseClients) {
            try { client.write(msg); } catch { sseClients.delete(client); }
          }
          stopWatchersIfIdle();
        }
      }, pollMs);
      pollTimer.unref?.();
    }
    if (!heartbeatTimer) {
      heartbeatTimer = setInterval(() => {
        for (const client of sseClients) {
          try { client.write(': keepalive\n\n'); } catch { sseClients.delete(client); }
        }
        stopWatchersIfIdle();
      }, 25000);
      heartbeatTimer.unref?.();
    }
  };

  const handleRequest = (req: IncomingMessage, res: ServerResponse) => {
    if (req.method !== 'GET' && req.method !== 'HEAD') {
      writeText(res, 405, 'Method Not Allowed');
      return;
    }

    let url: URL;
    try {
      url = new URL(req.url || '/', 'http://localhost');
    } catch {
      writeText(res, 400, 'Bad Request');
      return;
    }
    const pathname = url.pathname;

    // Favicon & health check available at both root and `${basePath}`
    if (pathname === '/favicon.ico' || (basePath && pathname === `${basePath}/favicon.ico`)) {
      res.writeHead(204);
      res.end();
      return;
    }

    if (pathname === '/healthz' || (basePath && pathname === `${basePath}/healthz`)) {
      const scan = refreshScan();
      writeJson(res, 200, { ok: true, maps: scan.maps.length, diffs: scan.diffs.length, errors: scan.errors.length });
      return;
    }

    // Redirect `/canopy` -> `/canopy/` so relative assets & same-origin workers resolve under basePath
    if (basePath && pathname === basePath) {
      res.writeHead(308, { Location: `${basePath}/${url.search}` });
      res.end();
      return;
    }

    // Strip basePath prefix
    let relPath = pathname;
    if (basePath) {
      if (!pathname.startsWith(`${basePath}/`)) {
        writeText(res, 404, 'Not found');
        return;
      }
      relPath = pathname.slice(basePath.length);
    }

    if (relPath === '/' || relPath === '/index.html') {
      writeText(res, 200, portalHtml, 'text/html; charset=utf-8');
      return;
    }

    if (relPath.startsWith('/assets/')) {
      const file = relPath.slice('/assets/'.length);
      if (!ALLOWED_ASSETS.has(file)) {
        writeText(res, 404, 'Not found');
        return;
      }
      const absPath = file === 'portal.js' || file === 'portal.css'
        ? resolve(portalDir, file)
        : resolve(distDir, file);
      if (!existsSync(absPath)) {
        writeText(res, 404, 'Asset not built');
        return;
      }
      const mime = MIME[extname(absPath)] ?? 'application/octet-stream';
      res.writeHead(200, {
        'Content-Type': mime,
        'Content-Security-Policy': STRICT_CSP,
        'Cache-Control': 'no-store',
        'X-Content-Type-Options': 'nosniff'
      });
      res.end(readFileSync(absPath));
      return;
    }

    if (relPath === '/api/catalog') {
      const scan = refreshScan(true);
      writeJson(res, 200, {
        title: scan.title,
        description: scan.description,
        defaultTheme: scan.defaultTheme,
        fingerprint: scan.fingerprint,
        maps: scan.maps.map((m) => ({
          slug: m.slug,
          relPath: m.relPath,
          format: m.format,
          title: m.title,
          description: m.description,
          section: m.section,
          tags: m.tags,
          preset: m.preset,
          generation: m.generation,
          unitCount: m.unitCount,
          edgeCount: m.edgeCount,
          flowCount: m.flowCount,
          stateCount: m.stateCount,
          annotationCount: m.annotationCount,
          pairedDiffSlugs: m.pairedDiffSlugs
        })),
        diffs: scan.diffs.map((d) => ({
          slug: d.slug,
          relPath: d.relPath,
          title: d.title,
          targetSlug: d.targetSlug,
          baseGeneration: d.baseGeneration,
          opCount: d.opCount
        })),
        errors: scan.errors.map((e) => ({
          relPath: e.relPath,
          kind: e.kind,
          issues: e.issues
        }))
      });
      return;
    }

    if (relPath.startsWith('/api/graph/')) {
      let slug: string;
      try {
        slug = decodeURIComponent(relPath.slice('/api/graph/'.length));
      } catch {
        writeText(res, 400, 'Malformed graph slug');
        return;
      }
      const scan = refreshScan();
      const entry = scan.maps.find((m) => m.slug === slug);
      if (!entry) {
        writeText(res, 404, `Map "${slug}" not found`);
        return;
      }
      writeJson(res, 200, entry.graph);
      return;
    }

    if (relPath.startsWith('/api/diff/')) {
      let slug: string;
      try {
        slug = decodeURIComponent(relPath.slice('/api/diff/'.length));
      } catch {
        writeText(res, 400, 'Malformed diff slug');
        return;
      }
      const scan = refreshScan();
      const entry = scan.diffs.find((d) => d.slug === slug);
      if (!entry) {
        writeText(res, 404, `Diff "${slug}" not found`);
        return;
      }
      writeJson(res, 200, entry.diff);
      return;
    }

    if (relPath === '/api/events') {
      if (req.method === 'HEAD') {
        res.writeHead(200, {
          'Content-Type': 'text/event-stream; charset=utf-8',
          'Cache-Control': 'no-cache, no-transform',
          'Content-Security-Policy': STRICT_CSP,
          'X-Content-Type-Options': 'nosniff'
        });
        res.end();
        return;
      }
      if (sseClients.size >= maxSseClients) {
        writeText(res, 503, 'Too many live clients');
        return;
      }
      res.writeHead(200, {
        'Content-Type': 'text/event-stream; charset=utf-8',
        'Cache-Control': 'no-cache, no-transform',
        Connection: 'keep-alive',
        'Content-Security-Policy': STRICT_CSP,
        'X-Content-Type-Options': 'nosniff'
      });
      res.write(`event: ready\ndata: ${JSON.stringify({ fingerprint: cachedScan.fingerprint })}\n\n`);
      sseClients.add(res);
      ensureWatchers();
      const cleanup = () => {
        sseClients.delete(res);
        stopWatchersIfIdle();
      };
      req.on('close', cleanup);
      res.on('close', cleanup);
      res.on('error', cleanup);
      return;
    }

    writeText(res, 404, 'Not found');
  };

  const server = http.createServer(handleRequest);
  await new Promise<void>((resolveListen, rejectListen) => {
    server.once('error', rejectListen);
    server.listen(port, host, () => {
      server.off('error', rejectListen);
      resolveListen();
    });
  });

  const addr = server.address();
  const actualPort = typeof addr === 'object' && addr ? addr.port : port;
  const displayHost = host === '0.0.0.0' ? '127.0.0.1' : host;
  const url = `http://${displayHost}:${actualPort}${basePath}/`;

  return {
    server,
    host,
    port: actualPort,
    basePath,
    url,
    close: async () => {
      if (pollTimer) clearInterval(pollTimer);
      if (heartbeatTimer) clearInterval(heartbeatTimer);
      for (const client of sseClients) {
        try { client.end(); } catch {}
      }
      sseClients.clear();
      await new Promise<void>((r) => server.close(() => r()));
    }
  };
}
