#!/usr/bin/env node

import { existsSync, readFileSync } from 'node:fs';
import http from 'node:http';
import { extname, resolve } from 'node:path';

const PORT = Number(process.env.PORT || '4173');
const HOST = process.env.HOST || '0.0.0.0';
const ROOT = process.cwd();
const DIST_DIR = resolve(ROOT, 'dist');
const DEMO_DIR = resolve(ROOT, 'demo');

const ALLOWED_DIST = new Set([
  'canopy.esm.js',
  'canopy-core.esm.js',
  'canopy.css',
  'canopy-index.worker.js',
  'canopy-layout.worker.js'
]);

const ALLOWED_DEMO = new Set(['index.html', 'demo.css', 'demo.js']);
const ALLOWED_FIXTURES = new Set(['thicket-rails8.graph.json']);

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8'
};

/**
 * Mirrors WoodsMap::ContentSecurityPolicy + Trusted Types across any host (localhost or LAN).
 */
const STRICT_CSP = [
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

function sendFile(res, absPath) {
  if (!existsSync(absPath)) {
    res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
    res.end('Not found');
    return;
  }
  const mime = MIME[extname(absPath)] || 'application/octet-stream';
  res.writeHead(200, {
    'Content-Type': mime,
    'Content-Security-Policy': STRICT_CSP,
    'Cache-Control': 'no-store',
    'X-Content-Type-Options': 'nosniff'
  });
  res.end(readFileSync(absPath));
}

const server = http.createServer((req, res) => {
  const url = new URL(req.url || '/', 'http://localhost');
  const p = url.pathname;

  if (p === '/favicon.ico') {
    res.writeHead(204);
    res.end();
    return;
  }

  if (p === '/' || p === '/demo/' || p === '/demo/index.html') {
    sendFile(res, resolve(DEMO_DIR, 'index.html'));
    return;
  }

  if (p.startsWith('/demo/fixtures/')) {
    const file = p.slice('/demo/fixtures/'.length);
    if (ALLOWED_FIXTURES.has(file)) {
      sendFile(res, resolve(DEMO_DIR, 'fixtures', file));
      return;
    }
  }

  if (p.startsWith('/demo/')) {
    const file = p.slice('/demo/'.length);
    if (ALLOWED_DEMO.has(file)) {
      sendFile(res, resolve(DEMO_DIR, file));
      return;
    }
  }

  if (p.startsWith('/assets/')) {
    const file = p.slice('/assets/'.length);
    if (ALLOWED_DIST.has(file)) {
      sendFile(res, resolve(DIST_DIR, file));
      return;
    }
  }

  if (p === '/data/canopy-self.graph.json') {
    sendFile(res, resolve(DIST_DIR, 'canopy-self.graph.json'));
    return;
  }

  if (p === '/data/woods-real-full.graph.json') {
    sendFile(res, resolve(DIST_DIR, 'woods-real-full.graph.json'));
    return;
  }

  res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
  res.end('Not found');
});

server.listen(PORT, HOST, () => {
  console.log(`Canopy live demo listening on http://${HOST}:${PORT}`);
  console.log(`  Local:     http://127.0.0.1:${PORT}/`);
  console.log('  Strict CSP + Trusted Types enabled (zero inline scripts/styles)');
});
