import assert from 'node:assert/strict';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { cpus } from 'node:os';
import { dirname, resolve } from 'node:path';
import { createServer } from 'vite';
import type { Range, ShadingBackend, ShadingCase, ShadingCaseName, ShadingOptions, ShadingReport } from './vertex-shading-page.js';

/** Per-channel difference above which an image pixel differs from the reference, and the share of such pixels allowed. */
const PIXEL_TOLERANCE = 2;
const DIFFERING_SHARE = 0.01;

function parameter(name: string, fallback: number): number {
  const raw = process.env[name];
  const value = raw === undefined ? fallback : Number(raw);
  assert(Number.isSafeInteger(value) && value > 0, `Invalid ${name}`);
  return value;
}

const backendNames: readonly ShadingBackend[] = ['webgl', 'fallback', 'webgpu'];
function isBackend(value: string): value is ShadingBackend {
  return (backendNames as readonly string[]).includes(value);
}

function format(value: Range): string {
  return `${value.median.toFixed(3)} [${value.min.toFixed(3)}, ${value.max.toFixed(3)}]`;
}

/** Pixels whose channels differ from the reference image by more than `PIXEL_TOLERANCE`. */
function differingPixels(image: string, reference: string): number {
  const actual = Buffer.from(image, 'base64');
  const expected = Buffer.from(reference, 'base64');
  let count = 0;

  assert.equal(actual.length, expected.length, 'Image sizes differ from the reference');
  for (let i = 0; i < actual.length; i += 4) {
    for (let k = 0; k < 4; k++) {
      if (Math.abs(actual[i + k] - expected[i + k]) > PIXEL_TOLERANCE) {
        count++;
        break;
      }
    }
  }

  return count;
}

/** Fails when a case image differs from the same case of a reference result (another source drawing the same frames). */
function checkReference(reports: ShadingReport[], path: string): void {
  const reference = JSON.parse(readFileSync(resolve(path), 'utf8')) as { reports: ShadingReport[] };

  for (const report of reports) {
    const expected = reference.reports.find((item) => item.backend === report.backend);
    assert(expected !== undefined, `The reference has no ${report.backend} report`);
    for (const item of report.cases) {
      const match: ShadingCase | undefined = expected.cases.find((value) => value.name === item.name);
      assert(match !== undefined, `The reference has no ${item.name} case`);
      const differing = differingPixels(item.image, match.image);
      const pixels = report.imageWidth * report.imageHeight;
      console.info(`${report.backend} ${item.name}: ${String(differing)} of ${String(pixels)} pixels differ from the reference`);
      assert(differing <= pixels * DIFFERING_SHARE, `${report.backend} ${item.name} draws a different image than the reference`);
    }
  }
}

process.env['PLAYWRIGHT_BROWSERS_PATH'] ??= resolve('.cache/ms-playwright');
const { chromium } = await import('playwright');
const backends = (process.env['VERTEX_BENCH_BACKENDS'] ?? backendNames.join(',')).split(',');
assert(backends.length > 0 && backends.every(isBackend), 'VERTEX_BENCH_BACKENDS lists webgl, fallback and/or webgpu');
const options = {
  count: parameter('VERTEX_BENCH_COUNT', 4000),
  frames: parameter('VERTEX_BENCH_FRAMES', 30),
  samples: parameter('VERTEX_BENCH_SAMPLES', 6),
  warmup: parameter('VERTEX_BENCH_WARMUP', 30),
  width: parameter('VERTEX_BENCH_WIDTH', 1280),
  height: parameter('VERTEX_BENCH_HEIGHT', 720),
  sourceRoot: process.env['VERTEX_BENCH_SOURCE_ROOT'] ?? '.',
  // Names are checked by the page, which owns the case list.
  cases: (process.env['VERTEX_BENCH_CASES'] ?? '').split(',').map((name) => name.trim()).filter((name) => name.length > 0) as ShadingCaseName[]
};
const args = (process.env['VERTEX_BENCH_BROWSER_ARGS'] ?? '--enable-unsafe-webgpu --use-angle=d3d11 --enable-gpu --ignore-gpu-blocklist').split(' ').filter((arg) => arg.length > 0);
// Scanning only the benchmark page keeps examples with uninstalled imports from failing the scan and reloading the page mid-run.
const server = await createServer({
  configFile: false, root: resolve('.'), logLevel: 'error', optimizeDeps: { entries: ['benchmarks/vertex-shading.html'] }, server: { port: 0, strictPort: false }
});
await server.listen();
const reports: ShadingReport[] = [];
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
      await page.goto(new URL('benchmarks/vertex-shading.html', address).href);
      await page.waitForFunction(() => 'runShading' in window);
      const report = await page.evaluate(async (input) => {
        const run = Reflect.get(window, 'runShading') as (options: ShadingOptions) => Promise<ShadingReport>;
        return run(input);
      }, { ...options, backend });
      assert.deepEqual([...errors, ...report.errors], [], 'Browser, GPU and validation errors must fail the benchmark');
      reports.push(report);
    } finally {
      await browser.close();
    }
  }
  const referencePath = process.env['VERTEX_BENCH_REFERENCE'];
  if (referencePath !== undefined) checkReference(reports, referencePath);
  const three: unknown = JSON.parse(readFileSync(resolve('node_modules/three/package.json'), 'utf8'));
  assert(typeof three === 'object' && three !== null && 'version' in three && typeof three.version === 'string');
  const result = {
    context: { cpu: cpus()[0]?.model ?? 'unknown', platform: process.platform, node: process.version, browser: browserVersion, three: three.version, args, options },
    reports
  };
  const destination = resolve(process.env['VERTEX_BENCH_OUTPUT'] ?? 'benchmarks/results/vertex-shading.json');
  mkdirSync(dirname(destination), { recursive: true });
  writeFileSync(destination, `${JSON.stringify(result, null, 2)}\n`);
  for (const report of reports) {
    for (const item of report.cases) {
      console.info(`${report.backend} (${report.gpu}), ${item.name}: GPU ${format(item.gpu)} ms, frame ${format(item.frame)} ms, ${(item.vertices / 1e6).toFixed(1)} M vertices`);
    }
  }
  console.info(`${String(options.count)} instances at ${String(options.width)}x${String(options.height)}; GPU = render pass timestamps; results: ${destination}`);
} finally {
  await server.close();
}
