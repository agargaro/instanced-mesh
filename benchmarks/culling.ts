import assert from 'node:assert/strict';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { cpus } from 'node:os';
import { dirname, resolve } from 'node:path';
import { createServer } from 'vite';
import type { CullingBackend, CullingOptions, CullingReport } from './culling-page.js';

function parameter(name: string, fallback: number): number {
  const raw = process.env[name];
  const value = raw === undefined ? fallback : Number(raw);
  assert(Number.isSafeInteger(value) && value > 0, `Invalid ${name}`);
  return value;
}

const backendNames: readonly CullingBackend[] = ['webgl', 'fallback', 'webgpu'];
function isBackend(value: string): value is CullingBackend {
  return (backendNames as readonly string[]).includes(value);
}

process.env['PLAYWRIGHT_BROWSERS_PATH'] ??= resolve('.cache/ms-playwright');
const { chromium } = await import('playwright');
const backends = (process.env['CULLING_BENCH_BACKENDS'] ?? backendNames.join(',')).split(',');
assert(backends.length > 0 && backends.every(isBackend), 'CULLING_BENCH_BACKENDS lists webgl, fallback and/or webgpu');
const options = {
  instances: parameter('CULLING_BENCH_INSTANCES', 1000000),
  samples: parameter('CULLING_BENCH_SAMPLES', 30),
  warmup: parameter('CULLING_BENCH_WARMUP', 30),
  // Case names contain commas, so the filters are separated by semicolons.
  cases: (process.env['CULLING_BENCH_CASES'] ?? '').split(';').map((text) => text.trim()).filter((text) => text.length > 0)
};
const args = (process.env['CULLING_BENCH_BROWSER_ARGS'] ?? '--enable-unsafe-webgpu').split(' ').filter((arg) => arg.length > 0);
const sourceRoot = process.env['CULLING_BENCH_SOURCE_ROOT'];
// The page imports '../src/index.js'; a baseline copy of src/ (inside the project root) replaces it for before/after runs.
const alias = sourceRoot === undefined ? [] : [{ find: /^\.\.\/src\/index\.js$/, replacement: resolve(sourceRoot, 'src/index.ts') }];
const server = await createServer({ configFile: false, root: resolve('.'), logLevel: 'error', resolve: { alias }, server: { port: 0, strictPort: false } });
await server.listen();
const reports: CullingReport[] = [];
let browserVersion = '';
try {
  const address = server.resolvedUrls?.local[0];
  assert(address !== undefined, 'Vite did not start');
  for (const backend of backends) {
    // One browser per backend: the measured cost depends on what the backend did in the page's JavaScript heap.
    const browser = await chromium.launch({ channel: 'chromium', args });
    try {
      browserVersion = browser.version();
      const page = await browser.newPage({ viewport: { width: 800, height: 600 } });
      const errors: string[] = [];
      page.on('pageerror', (error) => errors.push(error.message));
      page.on('console', (message) => {
        if (message.type() === 'error') errors.push(message.text());
      });
      await page.goto(new URL('benchmarks/culling.html', address).href);
      await page.waitForFunction(() => 'runCulling' in window);
      const report = await page.evaluate(async (input) => {
        const run = Reflect.get(window, 'runCulling') as (options: CullingOptions) => Promise<CullingReport>;
        return run(input);
      }, { ...options, backend });
      assert.deepEqual([...errors, ...report.errors], [], 'Browser and GPU errors must fail the benchmark');
      reports.push(report);
    } finally {
      await browser.close();
    }
  }
  const three: unknown = JSON.parse(readFileSync(resolve('node_modules/three/package.json'), 'utf8'));
  assert(typeof three === 'object' && three !== null && 'version' in three && typeof three.version === 'string');
  const result = {
    context: { cpu: cpus()[0]?.model ?? 'unknown', platform: process.platform, node: process.version, browser: browserVersion, three: three.version, args, options, source: sourceRoot ?? '.' },
    reports
  };
  const destination = resolve(process.env['CULLING_BENCH_OUTPUT'] ?? 'benchmarks/results/culling.json');
  mkdirSync(dirname(destination), { recursive: true });
  writeFileSync(destination, `${JSON.stringify(result, null, 2)}\n`);
  for (const report of reports) {
    for (const item of report.cases) {
      console.info(`${report.backend} (${report.gpu}), ${item.name}: ${item.ms.median.toFixed(2)} ms/selection [${item.ms.min.toFixed(2)}, ${item.ms.max.toFixed(2)}], ${item.nsPerInstance.toFixed(1)} ns/instance, ${item.selected} of ${options.instances} selected`);
    }
  }
  console.info(`CPU time of performFrustumCulling with rendering stopped (selection only); results: ${destination}`);
} finally {
  await server.close();
}
