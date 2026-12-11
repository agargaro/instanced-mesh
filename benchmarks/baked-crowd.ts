import assert from 'node:assert/strict';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { cpus } from 'node:os';
import { dirname, resolve } from 'node:path';
import { createServer } from 'vite';
import type { CrowdBackend, CrowdBlend, CrowdOptions, CrowdReport, Range } from './baked-crowd-page.js';

function parameter(name: string, fallback: number): number {
  const raw = process.env[name];
  const value = raw === undefined ? fallback : Number(raw);
  assert(Number.isSafeInteger(value) && value > 0, `Invalid ${name}`);
  return value;
}

const backendNames: readonly CrowdBackend[] = ['webgl', 'fallback', 'webgpu'];
function isBackend(value: string): value is CrowdBackend {
  return (backendNames as readonly string[]).includes(value);
}

function crossFadeLevel(raw: string): 0 | 1 | 2 {
  assert(raw === '0' || raw === '1' || raw === '2', 'CROWD_BENCH_CROSSFADE is 0, 1 or 2');
  return raw === '0' ? 0 : raw === '1' ? 1 : 2;
}

function blendOf(raw: string): CrowdBlend {
  assert(raw === 'live' || raw === 'two' || raw === 'three', 'CROWD_BENCH_BLEND is live, two or three');
  return raw;
}

function format(value: Range): string {
  return `${value.median.toFixed(2)} [${value.min.toFixed(2)}, ${value.max.toFixed(2)}]`;
}

process.env['PLAYWRIGHT_BROWSERS_PATH'] ??= resolve('.cache/ms-playwright');
const { chromium } = await import('playwright');
const backends = (process.env['CROWD_BENCH_BACKENDS'] ?? backendNames.join(',')).split(',');
assert(backends.length > 0 && backends.every(isBackend), 'CROWD_BENCH_BACKENDS lists webgl, fallback and/or webgpu');
const options = {
  count: parameter('CROWD_BENCH_COUNT', 10000),
  frames: parameter('CROWD_BENCH_FRAMES', 30),
  samples: parameter('CROWD_BENCH_SAMPLES', 6),
  warmup: parameter('CROWD_BENCH_WARMUP', 60),
  width: parameter('CROWD_BENCH_WIDTH', 1280),
  height: parameter('CROWD_BENCH_HEIGHT', 720),
  sourceRoot: process.env['CROWD_BENCH_SOURCE_ROOT'] ?? '.',
  precision: process.env['CROWD_BENCH_PRECISION'] === 'half' ? 'half' as const : 'full' as const,
  crossFade: crossFadeLevel(process.env['CROWD_BENCH_CROSSFADE'] ?? '1'),
  blend: blendOf(process.env['CROWD_BENCH_BLEND'] ?? 'live')
};
assert(options.blend !== 'two' || options.crossFade > 0, 'CROWD_BENCH_BLEND=two needs CROWD_BENCH_CROSSFADE 1 or 2');
assert(options.blend !== 'three' || options.crossFade === 2, 'CROWD_BENCH_BLEND=three needs CROWD_BENCH_CROSSFADE=2');
const args = (process.env['CROWD_BENCH_BROWSER_ARGS'] ?? '--enable-unsafe-webgpu --use-angle=d3d11 --enable-gpu --ignore-gpu-blocklist').split(' ').filter((arg) => arg.length > 0);
// Scanning only the benchmark page keeps examples with uninstalled imports from failing the scan and reloading the page mid-run.
const server = await createServer({
  configFile: false, root: resolve('.'), logLevel: 'error', optimizeDeps: { entries: ['benchmarks/baked-crowd.html'] }, server: { port: 0, strictPort: false }
});
await server.listen();
const reports: CrowdReport[] = [];
let browserVersion = '';
try {
  const address = server.resolvedUrls?.local[0];
  assert(address !== undefined, 'Vite did not start');
  for (const backend of backends) {
    const browser = await chromium.launch({ channel: 'chromium', args });
    try {
      browserVersion = browser.version();
      const page = await browser.newPage({ viewport: { width: options.width, height: options.height } });
      const errors: string[] = [];
      page.on('pageerror', (error) => errors.push(error.message));
      page.on('console', (message) => {
        if (message.type() === 'error') errors.push(message.text());
      });
      await page.goto(new URL('benchmarks/baked-crowd.html', address).href);
      await page.waitForFunction(() => 'runCrowd' in window);
      const report = await page.evaluate(async (input) => {
        const run = Reflect.get(window, 'runCrowd') as (options: CrowdOptions) => Promise<CrowdReport>;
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
  const destination = resolve(process.env['CROWD_BENCH_OUTPUT'] ?? 'benchmarks/results/baked-crowd.json');
  mkdirSync(dirname(destination), { recursive: true });
  writeFileSync(destination, `${JSON.stringify(result, null, 2)}\n`);
  for (const report of reports) {
    for (const item of report.cases) {
      console.info(`${report.backend} (${report.gpu}), ${item.view}${item.shadows ? ' + shadows' : ''}: CPU ${format(item.cpu)} ms, frame ${format(item.frame)} ms, `
        + `GPU ${item.gpu === null ? 'n/a' : `${format(item.gpu)} ms`}, ${item.calls.toFixed(0)} calls`);
    }
  }
  console.info(`${String(options.count)} monsters at ${String(options.width)}x${String(options.height)}, crossfade ${String(options.crossFade)}, ${options.blend} playback; frame = update to GPU completion; results: ${destination}`);
} finally {
  await server.close();
}
