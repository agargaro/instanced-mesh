import assert from 'node:assert/strict';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { cpus } from 'node:os';
import { dirname, resolve } from 'node:path';
import { createServer } from 'vite';
import type { SkeletonBackend, SkeletonOptions, SkeletonReport } from './skeleton-page.js';

function parameter(name: string, fallback: number): number {
  const raw = process.env[name];
  const value = raw === undefined ? fallback : Number(raw);
  assert(Number.isSafeInteger(value) && value > 0, `Invalid ${name}`);
  return value;
}

const backendNames: readonly SkeletonBackend[] = ['webgl', 'fallback', 'webgpu'];
function isBackend(value: string): value is SkeletonBackend {
  return (backendNames as readonly string[]).includes(value);
}

process.env['PLAYWRIGHT_BROWSERS_PATH'] ??= resolve('.cache/ms-playwright');
const { chromium } = await import('playwright');
const backends = (process.env['SKELETON_BENCH_BACKENDS'] ?? backendNames.join(',')).split(',');
assert(backends.length > 0 && backends.every(isBackend), 'SKELETON_BENCH_BACKENDS lists webgl, fallback and/or webgpu');
const options = {
  count: parameter('SKELETON_BENCH_COUNT', 5000),
  frames: parameter('SKELETON_BENCH_FRAMES', 20),
  samples: parameter('SKELETON_BENCH_SAMPLES', 10),
  warmup: parameter('SKELETON_BENCH_WARMUP', 60)
};
const args = (process.env['SKELETON_BENCH_BROWSER_ARGS'] ?? '--enable-unsafe-webgpu').split(' ').filter((arg) => arg.length > 0);
const server = await createServer({ configFile: false, root: resolve('.'), logLevel: 'error', server: { port: 0, strictPort: false } });
await server.listen();
const reports: SkeletonReport[] = [];
let browserVersion = '';
try {
  const address = server.resolvedUrls?.local[0];
  assert(address !== undefined, 'Vite did not start');
  for (const backend of backends) {
    const browser = await chromium.launch({ channel: 'chromium', args });
    try {
      browserVersion = browser.version();
      const page = await browser.newPage({ viewport: { width: 800, height: 600 } });
      const errors: string[] = [];
      page.on('pageerror', (error) => errors.push(error.message));
      page.on('console', (message) => {
        if (message.type() === 'error') errors.push(message.text());
      });
      await page.goto(new URL('benchmarks/skeleton.html', address).href);
      await page.waitForFunction(() => 'runSkeleton' in window);
      const report = await page.evaluate(async (input) => {
        const run = Reflect.get(window, 'runSkeleton') as (options: SkeletonOptions) => Promise<SkeletonReport>;
        return run(input);
      }, { ...options, backend });
      assert.deepEqual([...errors, ...report.errors], [], 'Browser, GPU and validation errors must fail the benchmark');
      reports.push(report);
    } finally {
      await browser.close();
    }
  }
  const three: unknown = JSON.parse(readFileSync(resolve('node_modules/three/package.json'), 'utf8'));
  assert(typeof three === 'object' && three !== null && 'version' in three && typeof three.version === 'string');
  const result = {
    context: { cpu: cpus()[0]?.model ?? 'unknown', platform: process.platform, node: process.version, browser: browserVersion, three: three.version, args, options },
    reports
  };
  const destination = resolve(process.env['SKELETON_BENCH_OUTPUT'] ?? 'benchmarks/results/skeleton.json');
  mkdirSync(dirname(destination), { recursive: true });
  writeFileSync(destination, `${JSON.stringify(result, null, 2)}\n`);
  for (const report of reports) {
    for (const item of report.cases) {
      console.info(`${report.backend} (${report.gpu}), ${item.mode}: ${item.ms.median.toFixed(2)} ms/frame [${item.ms.min.toFixed(2)}, ${item.ms.max.toFixed(2)}], `
        + `${item.updates.toFixed(0)} full + ${item.lodUpdates.toFixed(0)} reduced poses/frame, drawn per level ${item.drawn.map((value) => value.toFixed(0)).join('/')}`);
    }
  }
  console.info(`CPU time of the crowd update and renderer.render per frame (not GPU time), ${String(options.count)} soldiers; results: ${destination}`);
} finally {
  await server.close();
}
