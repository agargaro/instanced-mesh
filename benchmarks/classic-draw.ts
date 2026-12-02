import assert from 'node:assert/strict';
import { mkdirSync, writeFileSync } from 'node:fs';
import { cpus } from 'node:os';
import { dirname, resolve } from 'node:path';
import { createServer } from 'vite';
import type { ClassicDrawOptions, ClassicDrawReport } from './classic-draw-page.js';

function parameter(name: string, fallback: number): number {
  const raw = process.env[name];
  const value = raw === undefined ? fallback : Number(raw);
  assert(Number.isSafeInteger(value) && value > 0, `Invalid ${name}`);
  return value;
}

process.env['PLAYWRIGHT_BROWSERS_PATH'] ??= resolve('.cache/ms-playwright');
const { chromium } = await import('playwright');
const options: ClassicDrawOptions = {
  meshes: parameter('CLASSIC_BENCH_MESHES', 200),
  instances: parameter('CLASSIC_BENCH_INSTANCES', 64),
  samples: parameter('CLASSIC_BENCH_SAMPLES', 30),
  frames: parameter('CLASSIC_BENCH_FRAMES', 10),
  warmup: parameter('CLASSIC_BENCH_WARMUP', 30)
};
const args = process.env['CLASSIC_BENCH_BROWSER_ARGS']?.split(' ').filter((arg) => arg.length > 0) ?? [];
const sourceRoot = process.env['CLASSIC_BENCH_SOURCE_ROOT'];
// The page imports '../src/index.js'; a baseline copy of src/ (inside the project root) replaces it for before/after runs.
const alias = sourceRoot === undefined ? [] : [{ find: /^\.\.\/src\/index\.js$/, replacement: resolve(sourceRoot, 'src/index.ts') }];
const server = await createServer({ configFile: false, root: resolve('.'), logLevel: 'error', resolve: { alias }, server: { port: 0, strictPort: false } });
await server.listen();
const browser = await chromium.launch({ args });
try {
  const page = await browser.newPage();
  const errors: string[] = [];
  page.on('pageerror', (error) => errors.push(error.message));
  const address = server.resolvedUrls?.local[0];
  assert(address !== undefined, 'Vite did not start');
  await page.goto(new URL('benchmarks/classic-draw.html', address).href);
  await page.waitForFunction(() => 'runClassicDraw' in window);
  const report = await page.evaluate((input) => {
    const run = Reflect.get(window, 'runClassicDraw') as (options: ClassicDrawOptions) => ClassicDrawReport;
    return run(input);
  }, options);
  assert.deepEqual(errors, [], 'Browser errors must fail the benchmark');
  const result = { context: { cpu: cpus()[0]?.model ?? 'unknown', platform: process.platform, node: process.version, browser: browser.version(), args, options, source: sourceRoot ?? '.' }, ...report };
  const destination = resolve(process.env['CLASSIC_BENCH_OUTPUT'] ?? 'benchmarks/results/classic-draw.json');
  mkdirSync(dirname(destination), { recursive: true });
  writeFileSync(destination, `${JSON.stringify(result, null, 2)}\n`);
  console.info(`GPU: ${report.gpu}; draw indices in a geometry attribute: ${String(report.indexAttribute)}`);
  for (const item of report.cases) {
    console.info(`${item.name}: ${item.frameMs.median.toFixed(3)} ms/frame [${item.frameMs.min.toFixed(3)}, ${item.frameMs.max.toFixed(3)}], ${item.draws} draws, ${item.drawUs.toFixed(2)} us/draw`);
  }
  console.info(`CPU time around renderer.render only (submission, not GPU time); results: ${destination}`);
} finally {
  await browser.close();
  await server.close();
}
