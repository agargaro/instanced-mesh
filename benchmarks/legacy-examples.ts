import assert from 'node:assert/strict';
import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { cpus, release } from 'node:os';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { createServer } from 'vite';
import type { Plugin, ViteDevServer } from 'vite';
import type { Backend, ExampleInfo, LegacyExampleOptions, LegacyExampleReport, LibraryName } from './legacy-examples-page.js';

/**
 * Legacy examples benchmark: every legacy example rebuilt as a deterministic scene, measured with the legacy library on
 * WebGLRenderer and with the new library on WebGLRenderer, native WebGPU and the WebGL2 fallback, plus three.js references.
 */

interface Configuration {
  name: string;
  library: LibraryName;
  backend: Backend;
}

const configurations: readonly Configuration[] = [
  { name: 'legacy-webgl', library: 'legacy', backend: 'webgl' },
  { name: 'new-webgl', library: 'new', backend: 'webgl' },
  { name: 'new-webgpu', library: 'new', backend: 'webgpu' },
  { name: 'new-fallback', library: 'new', backend: 'fallback' }
];

interface Round {
  round: number;
  order: string[];
  reports: (LegacyExampleReport & { configuration: string })[];
}

function parameter(name: string, fallback: number): number {
  const raw = process.env[name];
  const value = raw === undefined ? fallback : Number(raw);
  assert(Number.isSafeInteger(value) && value >= 0, `Invalid ${name}`);
  return value;
}

function posix(path: string): string {
  return path.replaceAll('\\', '/').toLowerCase();
}

/** Resolves the library re-export to the legacy `src/index.ts` and every `three` import outside the legacy repository to its copy. */
function legacyLibrary(legacyRoot: string): Plugin {
  const legacyIndex = resolve(legacyRoot, 'src/index.ts');
  const legacyPrefix = posix(legacyRoot) + '/';
  return {
    name: 'legacy-library',
    enforce: 'pre',
    async resolveId(source, importer, options) {
      if (importer === undefined) return null;
      const from = posix(importer);
      if (source === '../../src/index.js' && from.endsWith('/benchmarks/legacy-examples/library.ts')) return legacyIndex;
      if ((source === 'three' || source.startsWith('three/')) && !from.startsWith(legacyPrefix)) {
        return this.resolve(source, legacyIndex, { ...options, skipSelf: true });
      }
      return null;
    }
  };
}

async function startServer(root: string, legacyRoot: string, plugins: Plugin[]): Promise<{ server: ViteDevServer; url: string }> {
  const server = await createServer({
    configFile: false,
    root,
    logLevel: 'error',
    plugins,
    optimizeDeps: { noDiscovery: true, include: [] },
    server: {
      port: 0, strictPort: false, hmr: false, watch: null, fs: { allow: [root, legacyRoot] },
      headers: { 'Cross-Origin-Opener-Policy': 'same-origin', 'Cross-Origin-Embedder-Policy': 'credentialless' }
    }
  });
  await server.listen();
  const url = server.resolvedUrls?.local[0];
  assert(url !== undefined, 'Vite did not start');
  return { server, url };
}

function readVersion(path: string): string {
  const json: unknown = JSON.parse(readFileSync(path, 'utf8'));
  assert(typeof json === 'object' && json !== null && 'version' in json && typeof json.version === 'string');
  return json.version;
}

const root = resolve('.');
const legacyRoot = resolve(process.env['LEGACY_BENCH_ROOT'] ?? '../instanced-mesh');
assert(existsSync(join(legacyRoot, 'src/index.ts')), `Legacy repository not found at ${legacyRoot}`);
const outputDir = resolve(process.env['LEGACY_BENCH_OUTPUT'] ?? 'benchmarks/results/legacy-examples');
const firstRound = parameter('LEGACY_BENCH_FIRST_ROUND', 0);
const rounds = parameter('LEGACY_BENCH_ROUNDS', 3);
const summarizeOnly = process.env['LEGACY_BENCH_SUMMARIZE'] === '1';
const exampleFilter = (process.env['LEGACY_BENCH_EXAMPLES'] ?? '').split(',').map((name) => name.trim()).filter((name) => name.length > 0);
const configurationFilter = (process.env['LEGACY_BENCH_CONFIGS'] ?? '').split(',').filter((name) => name.length > 0);
const selected = configurationFilter.length === 0 ? configurations : configurations.filter((item) => configurationFilter.includes(item.name));
assert(selected.length > 0, 'LEGACY_BENCH_CONFIGS lists legacy-webgl, new-webgl, new-webgpu and/or new-fallback');
const args = (process.env['LEGACY_BENCH_BROWSER_ARGS'] ?? '--enable-unsafe-webgpu --use-angle=d3d11 --enable-gpu --ignore-gpu-blocklist --enable-webgpu-developer-features')
  .split(' ').filter((arg) => arg.length > 0);
const diagnose = process.env['LEGACY_BENCH_DIAGNOSE'] === '1';
const headless = process.env['LEGACY_BENCH_HEADED'] !== '1';
const width = parameter('LEGACY_BENCH_WIDTH', 1280);
const height = parameter('LEGACY_BENCH_HEIGHT', 720);
const settings = {
  warmup: parameter('LEGACY_BENCH_WARMUP', 90),
  frames: parameter('LEGACY_BENCH_FRAMES', 30),
  samples: parameter('LEGACY_BENCH_SAMPLES', 10),
  gpuFrames: parameter('LEGACY_BENCH_GPU_FRAMES', 60)
};
mkdirSync(outputDir, { recursive: true });

process.env['PLAYWRIGHT_BROWSERS_PATH'] ??= resolve('.cache/ms-playwright');
const { chromium } = await import('playwright');

const context = {
  cpu: cpus()[0]?.model ?? 'unknown',
  cores: cpus().length,
  platform: `${process.platform} ${release()}`,
  node: process.version,
  browser: '',
  threeLegacy: readVersion(join(legacyRoot, 'node_modules/three/package.json')),
  threeNew: readVersion(resolve('node_modules/three/package.json')),
  legacyLibrary: readVersion(join(legacyRoot, 'package.json')),
  newLibrary: readVersion(resolve('package.json')),
  args,
  headless,
  width,
  height,
  settings
};

async function measureRounds(): Promise<void> {
  const glsl = (await import(pathToFileURL(join(legacyRoot, 'node_modules/vite-plugin-glsl/src/index.js')).href) as { default: () => Plugin }).default;
  const newServer = await startServer(root, legacyRoot, []);
  const legacyServer = await startServer(root, legacyRoot, [legacyLibrary(legacyRoot), glsl()]);
  const assets = `/@fs/${legacyRoot.replaceAll('\\', '/')}/public/`;
  try {
    for (let round = firstRound; round < firstRound + rounds; round++) {
      const order = round % 2 === 0 ? selected.slice() : selected.slice().reverse();
      const result: Round = { round, order: order.map((item) => item.name), reports: [] };
      for (const configuration of order) {
        const browser = await chromium.launch({ channel: 'chromium', args, headless });
        context.browser = browser.version();
        try {
          const base = configuration.library === 'legacy' ? legacyServer.url : newServer.url;
          const pageUrl = new URL('benchmarks/legacy-examples.html', base).href;
          const list = await listExamples(browser, pageUrl);
          const names = exampleFilter.length === 0 ? list.map((item) => item.name) : list.filter((item) => exampleFilter.includes(item.name)).map((item) => item.name);
          const modes: ('cpu' | 'gpu')[] = configuration.backend === 'webgpu' && round === firstRound ? ['cpu', 'gpu'] : ['cpu'];
          for (const mode of modes) {
            for (const example of names) {
              const options: LegacyExampleOptions = {
                library: configuration.library, backend: configuration.backend, example, mode, ...settings,
                pixels: round === firstRound && mode === 'cpu', diagnose, assets, width, height
              };
              const report = await runPage(browser, pageUrl, options);
              result.reports.push({ ...report, configuration: configuration.name });
              const cpu = report.cpu.length > 0 ? `${median(report.cpu).toFixed(2)} ms CPU` : '';
              const gpu = report.gpuMs.length > 0 ? `${median(report.gpuMs).toFixed(2)} ms GPU` : '';
              const diagnosis = diagnose ? `culling ${median(report.cullingMs).toFixed(2)} ms, counts ${JSON.stringify(report.counts[0])}, reference-visible ${String(report.referenceVisible)}` : '';
              console.info(`round ${String(round)} ${configuration.name} ${mode} ${example}: ${cpu} ${gpu} ${diagnosis} ${report.errors.length > 0 ? `ERRORS: ${report.errors.join(' | ')}` : ''}`);
            }
          }
        } finally {
          await browser.close();
        }
      }
      writeFileSync(join(outputDir, `round-${String(round)}.json`), `${JSON.stringify({ context, ...result })}\n`);
    }
  } finally {
    await newServer.server.close();
    await legacyServer.server.close();
  }
}

type Browser = Awaited<ReturnType<typeof chromium.launch>>;

async function listExamples(browser: Browser, url: string): Promise<ExampleInfo[]> {
  const page = await browser.newPage();
  try {
    await page.goto(url);
    await page.waitForFunction(() => 'listLegacyExamples' in window);
    return await page.evaluate(() => (Reflect.get(window, 'listLegacyExamples') as () => ExampleInfo[])());
  } finally {
    await page.close();
  }
}

async function runPage(browser: Browser, url: string, options: LegacyExampleOptions): Promise<LegacyExampleReport> {
  const page = await browser.newPage({ viewport: { width: options.width, height: options.height } });
  page.setDefaultTimeout(900000);
  const errors: string[] = [];
  page.on('pageerror', (error) => errors.push(error.message));
  page.on('console', (message) => {
    if (message.type() === 'error') errors.push(message.text());
  });
  try {
    await page.goto(url);
    await page.waitForFunction(() => 'runLegacyExample' in window);
    const report = await page.evaluate(async (input) => {
      const run = Reflect.get(window, 'runLegacyExample') as (value: LegacyExampleOptions) => Promise<LegacyExampleReport>;
      return run(input);
    }, options);
    report.errors.push(...errors);
    if (/swiftshader|basic render|llvmpipe/i.test(report.gpu)) report.errors.push(`Software adapter: ${report.gpu}`);
    return report;
  } catch (error) {
    return {
      name: options.example, reference: false, port: 'full', note: '', library: options.library, backend: options.backend, mode: options.mode, userAgent: '', gpu: '',
      three: '', errors: [...errors, error instanceof Error ? error.message : String(error)], setupMs: 0, cpu: [], gpuMs: [], gpuRejected: 0, gpuNote: '', countsFrame: 0,
      counts: [], pixels: null, cullingMs: [], referenceVisible: -1
    };
  } finally {
    await page.close();
  }
}

function median(values: readonly number[]): number {
  const sorted = values.slice().sort((a, b) => a - b);
  const middle = Math.floor(sorted.length / 2);
  return sorted.length % 2 === 1 ? sorted[middle] : (sorted[middle - 1] + sorted[middle]) / 2;
}

const tTable = [12.706, 4.303, 3.182, 2.776, 2.571, 2.447, 2.365, 2.306, 2.262, 2.228, 2.201, 2.179, 2.16, 2.145, 2.131, 2.12, 2.11, 2.101, 2.093, 2.086];

/** Relative 95% margin of error of the mean of the samples (as tinybench `rme`, in [0, 1]). */
function relativeMargin(values: readonly number[]): number {
  const n = values.length;
  if (n < 2) return 0;
  let sum = 0;
  for (const value of values) sum += value;
  const mean = sum / n;
  let variance = 0;
  for (const value of values) variance += (value - mean) ** 2;
  variance /= n - 1;
  const t = tTable[Math.min(n - 2, tTable.length - 1)];
  return t * Math.sqrt(variance / n) / mean;
}

interface Cell {
  medians: number[];
  margins: number[];
  gpu: number[];
  gpuRejected: number;
  errors: string[];
  report: LegacyExampleReport | null;
}

function compareCounts(base: LegacyExampleReport, other: LegacyExampleReport): string {
  if (base.counts.length === 0 || other.counts.length === 0) return 'n/a';
  assert.equal(base.countsFrame, other.countsFrame);
  const frames = Math.min(base.counts.length, other.counts.length);
  let worst = 0;
  let worstRelative = 0;
  let mismatched = 0;
  let baseTotal = 0;
  let otherTotal = 0;
  for (let f = 0; f < frames; f++) {
    const a = base.counts[f];
    const b = other.counts[f];
    let differs = a.length !== b.length;
    for (let i = 0; i < Math.min(a.length, b.length); i++) {
      baseTotal += a[i];
      otherTotal += b[i];
      const difference = Math.abs(a[i] - b[i]);
      if (difference > 0) differs = true;
      worst = Math.max(worst, difference);
      worstRelative = Math.max(worstRelative, difference / Math.max(1, Math.abs(a[i])));
    }
    if (differs) mismatched++;
  }
  return mismatched === 0 ? `identical (${String(frames)} frames)` : `${String(mismatched)}/${String(frames)} frames differ, max |diff| ${String(worst)} (${(worstRelative * 100).toFixed(2)}%), sum ratio ${(otherTotal / Math.max(1, baseTotal)).toFixed(3)}`;
}

function comparePixels(base: LegacyExampleReport, other: LegacyExampleReport): string {
  if (base.pixels === null || other.pixels === null) return 'n/a';
  let sum = 0;
  let different = 0;
  const pixels = base.pixels.length / 4;
  for (let p = 0; p < pixels; p++) {
    let max = 0;
    for (let c = 0; c < 3; c++) {
      const difference = Math.abs(base.pixels[p * 4 + c] - other.pixels[p * 4 + c]);
      sum += difference;
      max = Math.max(max, difference);
    }
    if (max > 32) different++;
  }
  return `mean |diff| ${(sum / (pixels * 3)).toFixed(2)}/255, ${(different / pixels * 100).toFixed(1)}% pixels > 32`;
}

function summarize(): void {
  const files = readdirSync(outputDir).filter((file) => /^round-\d+\.json$/.test(file)).sort();
  assert(files.length > 0, `No round files in ${outputDir}`);
  const roundData: (Round & { context: typeof context })[] = files.map((file) => JSON.parse(readFileSync(join(outputDir, file), 'utf8')) as Round & { context: typeof context });
  const cells = new Map<string, Cell>();
  const names: string[] = [];
  const infos = new Map<string, LegacyExampleReport>();
  const gpus = new Map<string, string>();
  for (const data of roundData) {
    for (const report of data.reports) {
      const key = `${report.name}|${report.configuration}`;
      if (!names.includes(report.name)) names.push(report.name);
      if (report.note.length > 0) infos.set(report.name, report);
      if (report.gpu.length > 0) gpus.set(report.configuration, report.gpu);
      const cell = cells.get(key) ?? { medians: [], margins: [], gpu: [], gpuRejected: 0, errors: [], report: null };
      cells.set(key, cell);
      cell.errors.push(...report.errors);
      if (report.mode === 'cpu' && report.cpu.length > 0) {
        cell.medians[data.round] = median(report.cpu);
        cell.margins[data.round] = relativeMargin(report.cpu);
      }
      if (report.gpuMs.length > 0) cell.gpu.push(median(report.gpuMs));
      cell.gpuRejected += report.gpuRejected;
      if (report.pixels !== null || cell.report === null) cell.report = report;
    }
  }
  const lines: string[] = [];
  lines.push(`Context: ${JSON.stringify(roundData[0].context)}`);
  for (const [configuration, gpu] of gpus) lines.push(`Adapter ${configuration}: ${gpu}`);
  lines.push('');
  lines.push('| example | port | configuration | CPU ms/frame median [min-max over rounds] | ratio vs legacy-webgl per round | verdict | GPU ms median | counts vs legacy-webgl (round 0) | pixels vs legacy-webgl (round 0) |');
  lines.push('| --- | --- | --- | --- | --- | --- | --- | --- | --- |');
  const summary: Record<string, unknown>[] = [];
  for (const name of names) {
    const info = infos.get(name);
    const baseCell = cells.get(`${name}|legacy-webgl`);
    for (const configuration of configurations) {
      const cell = cells.get(`${name}|${configuration.name}`);
      if (cell === undefined) continue;
      const measured = cell.medians.map((value, round) => ({ value, round })).filter((item) => typeof item.value === 'number');
      const values = measured.map((item) => item.value);
      let cpu = 'n/a';
      if (values.length > 0) cpu = `${median(values).toFixed(2)} [${Math.min(...values).toFixed(2)}-${Math.max(...values).toFixed(2)}]`;
      const ratios: string[] = [];
      let confirmedRounds = 0;
      let pairs = 0;
      let medianRatio = Number.NaN;
      if (baseCell !== undefined && configuration.name !== 'legacy-webgl') {
        const pairRatios: number[] = [];
        for (const { value, round } of measured) {
          const base = baseCell.medians[round];
          if (typeof base !== 'number') continue;
          pairs++;
          const ratio = value / base;
          pairRatios.push(ratio);
          ratios.push(ratio.toFixed(2));
          const lower = value * Math.max(0, 1 - cell.margins[round]);
          const upper = base * (1 + baseCell.margins[round]);
          if (lower / upper > 1.1) confirmedRounds++;
        }
        if (pairRatios.length > 0) medianRatio = median(pairRatios);
      }
      let verdict = '';
      if (cell.errors.length > 0) verdict = 'ERRORS';
      else if (pairs >= 3 && confirmedRounds === pairs) verdict = 'CONFIRMED >1.10x';
      else if (medianRatio > 1.1 || confirmedRounds > 0) verdict = 'suspected';
      else if (pairs > 0) verdict = 'ok';
      const gpu = cell.gpu.length > 0 ? `${median(cell.gpu).toFixed(2)}${cell.gpuRejected > 0 ? ` (${String(cell.gpuRejected)} rejected)` : ''}` : 'n/a';
      const base = baseCell?.report ?? null;
      const countText = base !== null && cell.report !== null && configuration.name !== 'legacy-webgl' ? compareCounts(base, cell.report) : '';
      const pixelText = base !== null && cell.report !== null && configuration.name !== 'legacy-webgl' ? comparePixels(base, cell.report) : '';
      lines.push(`| ${name} | ${info?.reference === true ? 'reference' : info?.port ?? ''} | ${configuration.name} | ${cpu} | ${ratios.join(', ')} | ${verdict} | ${gpu} | ${countText} | ${pixelText} |`);
      summary.push({
        example: name, configuration: configuration.name, cpu: values, cpuMargins: cell.margins, medianRatio, confirmedRounds, pairs, verdict, gpu: cell.gpu,
        gpuRejected: cell.gpuRejected, errors: [...new Set(cell.errors)], counts: countText, pixels: pixelText
      });
    }
  }
  lines.push('');
  for (const name of names) {
    const info = infos.get(name);
    if (info !== undefined) lines.push(`- ${name}: ${info.note}`);
  }
  const errors = summary.filter((item) => (item['errors'] as string[]).length > 0);
  for (const item of errors) lines.push(`ERRORS ${String(item['example'])} ${String(item['configuration'])}: ${(item['errors'] as string[]).join(' | ')}`);
  const text = lines.join('\n');
  console.info(text);
  writeFileSync(join(outputDir, 'summary.json'), `${JSON.stringify(summary, null, 2)}\n`);
  writeFileSync(join(outputDir, 'summary.txt'), `${text}\n`);
  if (errors.length > 0) process.exitCode = 1;
}

if (!summarizeOnly) await measureRounds();
summarize();
