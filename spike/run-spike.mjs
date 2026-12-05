import http from 'node:http';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { randomBytes } from 'node:crypto';
import { chromium } from 'playwright-core';

const distDir = resolve(process.cwd(), 'spike/dist');
const DIGEST = 'phase0digest1234';

const MIME = {
  '.js': 'application/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.html': 'text/html; charset=utf-8'
};

function buildCsp(baseUrl, nonce, explicitWorkerSrc) {
  const assets = `${baseUrl}/assets/${DIGEST}/`;
  const parts = [
    `default-src 'none'`,
    `script-src ${assets} 'nonce-${nonce}'`,
    ...(explicitWorkerSrc ? [`worker-src ${assets}`] : []),
    `style-src ${assets}`,
    `font-src ${assets}`,
    `img-src 'self' data:`,
    `connect-src 'self'`,
    `object-src 'none'`,
    `base-uri 'none'`,
    `form-action 'self'`,
    `frame-ancestors 'none'`
  ];
  return parts.join('; ');
}

function startServer(explicitWorkerSrc) {
  return new Promise((resolveServer) => {
    const server = http.createServer((req, res) => {
      const url = new URL(req.url || '/', 'http://127.0.0.1');
      const addr = server.address();
      const baseUrl = `http://127.0.0.1:${addr.port}`;
      const nonce = randomBytes(16).toString('base64');
      const csp = buildCsp(baseUrl, nonce, explicitWorkerSrc);

      res.setHeader('Content-Security-Policy', csp);

      if (url.pathname === '/favicon.ico') {
        res.statusCode = 204;
        res.end();
        return;
      }

      if (url.pathname === '/') {
        res.setHeader('Content-Type', MIME['.html']);
        res.end(`<!DOCTYPE html>
<html lang="en" data-asset-base="${baseUrl}/assets/${DIGEST}/">
<head>
  <meta charset="UTF-8">
  <title>Canopy Phase 0 Spike</title>
  <link rel="stylesheet" href="${baseUrl}/assets/${DIGEST}/canopy.css">
</head>
<body>
  <svg id="stage" viewBox="0 0 1000 640"></svg>
  <script type="module" nonce="${nonce}" src="${baseUrl}/assets/${DIGEST}/canopy-spike.esm.js"></script>
</body>
</html>`);
        return;
      }

      const prefix = `/assets/${DIGEST}/`;
      if (url.pathname.startsWith(prefix)) {
        const filename = url.pathname.slice(prefix.length);
        const ext = filename.slice(filename.lastIndexOf('.'));
        try {
          const data = readFileSync(resolve(distDir, filename));
          res.setHeader('Content-Type', MIME[ext] || 'application/octet-stream');
          res.end(data);
        } catch {
          res.statusCode = 404;
          res.end('Not found');
        }
        return;
      }

      res.statusCode = 404;
      res.end('Not found');
    });

    server.listen(0, '127.0.0.1', () => {
      const addr = server.address();
      resolveServer({ server, url: `http://127.0.0.1:${addr.port}` });
    });
  });
}

async function runMode(browser, label, explicitWorkerSrc, query = '') {
  const { server, url } = await startServer(explicitWorkerSrc);
  const page = await browser.newPage();
  const consoleErrors = [];
  page.on('pageerror', (err) => consoleErrors.push(`pageerror: ${err.message}`));
  page.on('console', (msg) => {
    if (msg.type() === 'error') consoleErrors.push(`console.error: ${msg.text()}`);
  });

  try {
    await page.goto(`${url}/${query}`, { waitUntil: 'domcontentloaded' });
    await page.waitForFunction(() => document.title === 'SPIKE_DONE' || document.title === 'SPIKE_ERROR', { timeout: 30000 });
    const title = await page.title();
    if (title === 'SPIKE_ERROR') {
      const err = await page.evaluate(() => window.__SPIKE_ERROR__);
      throw new Error(`Spike failed in ${label}: ${err}`);
    }
    const report = await page.evaluate(() => window.__SPIKE_REPORT__);
    return { label, consoleErrors, report };
  } finally {
    await page.close();
    server.close();
  }
}

const browser = await chromium.launch({
  executablePath: '/usr/bin/chromium',
  headless: true,
  args: ['--no-sandbox', '--disable-gpu']
});

try {
  const unmodified = await runMode(browser, 'Unmodified woods-map CSP (no worker-src)', false);
  const withWorkerSrc = await runMode(browser, 'Explicit worker-src assets CSP', true);
  const negControl = await runMode(browser, 'Negative Control (blob: worker must be blocked)', true, '?neg=1');

  console.log('\n================ PHASE 0 SPIKE RESULTS ================');
  console.log('\n1) Unmodified woods-map CSP:');
  console.log('   CSP violations:', unmodified.report.cspViolations.length);
  console.log('   Console errors:', unmodified.consoleErrors.length, unmodified.consoleErrors);

  console.log('\n2) Explicit worker-src CSP:');
  console.log('   CSP violations:', withWorkerSrc.report.cspViolations.length);
  console.log('   Console errors:', withWorkerSrc.consoleErrors.length, withWorkerSrc.consoleErrors);

  console.log('\n3) Negative Control (verifying CSP enforcement is active):');
  console.log('   blob: worker blocked & reported:', negControl.report.negativeControlBlocked);

  console.log('\n4) Full Performance, Stability & Export Metrics:');
  console.log(JSON.stringify({
    indexStats: withWorkerSrc.report.indexStats,
    l1SliceSummary: withWorkerSrc.report.l1SliceSummary,
    hubStats: withWorkerSrc.report.hubStats,
    mainThreadMeasure: withWorkerSrc.report.mainThreadMeasure,
    determinismMaxDeltaPx: withWorkerSrc.report.determinismMaxDeltaPx,
    pngExport: withWorkerSrc.report.pngExport,
    stability: withWorkerSrc.report.stability,
    benchmarks: withWorkerSrc.report.benchmarks,
    cancelAndRespawnMs: withWorkerSrc.report.cancelAndRespawnMs,
    afterCancelLayoutMs: withWorkerSrc.report.afterCancelLayoutMs
  }, null, 2));

  const failed =
    unmodified.report.cspViolations.length > 0 ||
    withWorkerSrc.report.cspViolations.length > 0 ||
    !negControl.report.negativeControlBlocked ||
    withWorkerSrc.report.determinismMaxDeltaPx !== 0 ||
    withWorkerSrc.report.pngExport.pngBytes < 500;

  if (failed) {
    console.error('\nPHASE 0 EXIT GATE FAILED!');
    process.exit(1);
  }
  console.log('\nPHASE 0 CORE GATES PASSED!');
} finally {
  await browser.close();
}
