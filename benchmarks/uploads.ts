import assert from 'node:assert/strict';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { cpus } from 'node:os';
import { dirname, resolve } from 'node:path';
import { createServer } from 'vite';
import type { UploadBackend, UploadOptions, UploadReport } from './uploads-page.js';

function parameter(name: string, fallback: number): number {
  const raw = process.env[name];
  const value = raw === undefined ? fallback : Number(raw);
  assert(Number.isSafeInteger(value) && value > 0, `Invalid ${name}`);
  return value;
}

const backendNames: readonly UploadBackend[] = ['webgl', 'fallback', 'webgpu'];
function isBackend(value: string): value is UploadBackend {
  return (backendNames as readonly string[]).includes(value);
}

process.env['PLAYWRIGHT_BROWSERS_PATH'] ??= resolve('.cache/ms-playwright');
const { chromium } = await import('playwright');
const backends = (process.env['UPLOADS_BENCH_BACKENDS'] ?? 'webgpu').split(',');
assert(backends.length > 0 && backends.every(isBackend), 'UPLOADS_BENCH_BACKENDS lists webgl, fallback and/or webgpu');
const partialUpdateSetting = process.env['UPLOADS_BENCH_PARTIAL_UPDATE'] ?? '1';
assert(partialUpdateSetting === '0' || partialUpdateSetting === '1', 'UPLOADS_BENCH_PARTIAL_UPDATE must be 0 or 1');
const options: Omit<UploadOptions, 'backend'> = {
  instances: parameter('UPLOADS_BENCH_INSTANCES', 100000),
  partialUpdate: partialUpdateSetting === '1',
  samples: parameter('UPLOADS_BENCH_SAMPLES', 9),
  frames: parameter('UPLOADS_BENCH_FRAMES', 30),
  warmup: parameter('UPLOADS_BENCH_WARMUP', 20)
};
const args = (process.env['UPLOADS_BENCH_BROWSER_ARGS'] ?? '--enable-unsafe-webgpu --use-angle=d3d11 --enable-gpu --ignore-gpu-blocklist').split(' ').filter((arg) => arg.length > 0);
const sourceRoot = process.env['UPLOADS_BENCH_SOURCE_ROOT'];
// The page imports '../src/**.js'; a baseline copy of src/ (inside the project root) replaces it for before/after runs.
const alias = sourceRoot === undefined ? [] : [{ find: /^\.\.\/src\/(.*)\.js$/, replacement: `${resolve(sourceRoot, 'src').replaceAll('\\', '/')}/$1.ts` }];
const server = await createServer({ configFile: false, root: resolve('.'), logLevel: 'error', resolve: { alias }, server: { port: 0, strictPort: false } });
await server.listen();
const reports: UploadReport[] = [];
let browserVersion = '';
try {
  const address = server.resolvedUrls?.local[0];
  assert(address !== undefined, 'Vite did not start');
  for (const backend of backends) {
    // One browser per backend: the measured cost depends on what the backend did in the page's JavaScript heap.
    const browser = await chromium.launch({ channel: 'chromium', args });
    try {
      browserVersion = browser.version();
      const page = await browser.newPage();
      const errors: string[] = [];
      page.on('pageerror', (error) => errors.push(error.message));
      page.on('console', (message) => {
        if (message.type() === 'error') errors.push(message.text());
      });
      await page.goto(new URL('benchmarks/uploads.html', address).href);
      await page.waitForFunction(() => 'runUploads' in window);
      const report = await page.evaluate(async (input) => {
        const run = Reflect.get(window, 'runUploads') as (options: UploadOptions) => Promise<UploadReport>;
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
  const destination = resolve(process.env['UPLOADS_BENCH_OUTPUT'] ?? 'benchmarks/results/uploads.json');
  mkdirSync(dirname(destination), { recursive: true });
  writeFileSync(destination, `${JSON.stringify(result, null, 2)}\n`);
  for (const report of reports) {
    console.info(`${report.backend} (${report.gpu}):`);
    for (const item of report.cases) {
      console.info(`  ${item.name}: ${String(item.dirtyInstances)} dirty, ${String(item.calls)} calls, cpu ${item.cpuMs.median.toFixed(3)} ms [${item.cpuMs.min.toFixed(3)}, ${item.cpuMs.max.toFixed(3)}], frame ${item.frameMs.median.toFixed(3)} ms [${item.frameMs.min.toFixed(3)}, ${item.frameMs.max.toFixed(3)}]`);
    }
  }
  console.info(`${browserVersion}, ${String(options.instances)} matrices, partialUpdate ${String(options.partialUpdate)}; frame = back-to-back frames until the GPU finished them; results: ${destination}`);
} finally {
  await server.close();
}
