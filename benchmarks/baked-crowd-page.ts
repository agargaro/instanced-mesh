import { PerspectiveCamera, WebGLRenderer } from 'three';
import { WebGPURenderer } from 'three/webgpu';
import type { MonsterCrowd } from './baked-crowd/crowd.js';

export type CrowdBackend = 'webgl' | 'fallback' | 'webgpu';

/** Fixed views of the baked crowd: `near` looks at the stage from close range, `overview` frames the whole arena from above. */
export type CrowdView = 'near' | 'overview';

export interface CrowdOptions {
  backend: CrowdBackend;
  count: number;
  /** Frames per sample and samples per case; cases alternate sample by sample. */
  frames: number;
  samples: number;
  warmup: number;
  width: number;
  height: number;
  /** Root, relative to the served directory, of the measured `src/`, `examples/shared/` and `benchmarks/baked-crowd/` (a baseline copy or `.`). */
  sourceRoot: string;
  /** Precision of the baked frames; sources without it ignore it. */
  precision: 'full' | 'half';
}

export interface Range {
  median: number;
  min: number;
  max: number;
}

export interface CrowdCase {
  view: CrowdView;
  shadows: boolean;
  /** CPU time of the crowd update and `renderer.render`. */
  cpu: Range;
  /** Wall time from the update to the end of the GPU work of the frame (`onSubmittedWorkDone`, or a one-pixel `readPixels`). */
  frame: Range;
  /** GPU time of the render passes from timestamp queries, or `null` where the backend has none. */
  gpu: Range | null;
  /** Mean draw calls per frame, shadow passes included. */
  calls: number;
}

export interface CrowdReport {
  userAgent: string;
  backend: string;
  gpu: string;
  errors: string[];
  cases: CrowdCase[];
}

interface CrowdModule {
  createMonsterCrowd(
    renderer: WebGLRenderer | WebGPURenderer, count: number, seed?: number, backend?: string, precision?: 'full' | 'half'
  ): Promise<MonsterCrowd>;
  prepareCrowdRenderer(crowd: MonsterCrowd, renderer: WebGLRenderer | WebGPURenderer, backend: string): void;
}

interface InstallModule {
  prepareInstancedRenderer(renderer: WebGLRenderer | WebGPURenderer): void | Promise<void>;
  uninstallInstancedRenderer(): void | Promise<void>;
}

const DELTA = 1 / 60;
const VIEWS: readonly CrowdView[] = ['near', 'overview'];

function median(values: number[]): number {
  const sorted = values.slice().sort((a, b) => a - b);
  return sorted[Math.floor(sorted.length / 2)];
}

function range(values: number[]): Range {
  return { median: median(values), min: Math.min(...values), max: Math.max(...values) };
}

async function nextFrame(): Promise<void> {
  await new Promise<void>((resolve) => {
    requestAnimationFrame(() => {
      resolve();
    });
  });
}

function backendOf(renderer: WebGLRenderer | WebGPURenderer): string {
  if ((renderer as { isWebGLRenderer?: boolean }).isWebGLRenderer === true) return 'webgl';
  return ((renderer as WebGPURenderer).backend as { isWebGPUBackend?: boolean }).isWebGPUBackend === true ? 'webgpu' : 'fallback';
}

function glOf(renderer: WebGLRenderer | WebGPURenderer, backend: string): WebGL2RenderingContext {
  return backend === 'webgl' ? (renderer as WebGLRenderer).getContext() as WebGL2RenderingContext : ((renderer as WebGPURenderer).backend as unknown as { gl: WebGL2RenderingContext }).gl;
}

async function gpuName(renderer: WebGLRenderer | WebGPURenderer, backend: string): Promise<string> {
  if (backend === 'webgpu') {
    const info = (await navigator.gpu.requestAdapter())?.info;
    return info === undefined ? 'unknown' : `${info.vendor} ${info.architecture} ${info.description}`.trim();
  }
  const gl = glOf(renderer, backend);
  const debug = gl.getExtension('WEBGL_debug_renderer_info');
  return String(gl.getParameter(debug === null ? gl.RENDERER : debug.UNMASKED_RENDERER_WEBGL));
}

/** Waits for the GPU work of the frame: the queue on WebGPU, a one-pixel read of the canvas on WebGL. */
async function waitForGpu(renderer: WebGLRenderer | WebGPURenderer, backend: string, pixel: Uint8Array): Promise<void> {
  if (backend === 'webgpu') {
    await ((renderer as WebGPURenderer).backend as unknown as { device: GPUDevice }).device.queue.onSubmittedWorkDone();
    return;
  }
  const gl = glOf(renderer, backend);
  gl.readPixels(0, 0, 1, 1, gl.RGBA, gl.UNSIGNED_BYTE, pixel);
}

function placeCamera(camera: PerspectiveCamera, view: CrowdView, radius: number): void {
  if (view === 'near') camera.position.set(18, 9, 18);
  else camera.position.set(0, radius * 0.9, radius * 0.9);
  camera.lookAt(0, view === 'near' ? 1 : 0, 0);
  camera.updateMatrixWorld();
}

async function runCrowd(options: CrowdOptions): Promise<CrowdReport> {
  const root = options.sourceRoot === '.' ? '' : `/${options.sourceRoot}`;
  const install = await import(/* @vite-ignore */ `${root}/src/index.ts`) as InstallModule;
  const module = await import(/* @vite-ignore */ `${root}/benchmarks/baked-crowd/crowd.ts`) as CrowdModule;
  const errors: string[] = [];
  const renderer = options.backend === 'webgl'
    ? new WebGLRenderer({ antialias: true })
    : new WebGPURenderer({ antialias: true, forceWebGL: options.backend === 'fallback', trackTimestamp: true });
  renderer.debug.onShaderError = () => {
    errors.push('Shader compilation failed');
  };
  try {
    if (renderer instanceof WebGPURenderer) await renderer.init();
    await install.prepareInstancedRenderer(renderer);
    const backend = backendOf(renderer);
    if (backend !== options.backend) throw new Error(`Requested ${options.backend}, running ${backend}`);
    renderer.setPixelRatio(1);
    renderer.setSize(options.width, options.height);
    document.body.appendChild(renderer.domElement);

    const crowd = await module.createMonsterCrowd(renderer, options.count, 7, backend, options.precision);
    module.prepareCrowdRenderer(crowd, renderer, backend);
    const camera = new PerspectiveCamera(50, options.width / options.height, 0.1, crowd.radius * 6);
    const timestamps = backend !== 'webgl';
    const pixel = new Uint8Array(4);
    const info = renderer.info as unknown as { render: { calls?: number; drawCalls?: number } };

    const cases = VIEWS.flatMap((view) => [true, false].map((shadows) => ({ view, shadows, cpu: [] as number[], frame: [] as number[], gpu: [] as number[], calls: 0 })));
    const step = async (index: number, record: boolean, cpu: number[], frame: number[], gpu: number[]): Promise<void> => {
      const item = cases[index];
      await nextFrame();
      const start = performance.now();
      crowd.update(DELTA);
      renderer.render(crowd.scene, camera);
      const cpuTime = performance.now() - start;
      await waitForGpu(renderer, backend, pixel);
      const frameTime = performance.now() - start;
      const gpuTime = timestamps ? await (renderer as WebGPURenderer).resolveTimestampsAsync('render') : undefined;
      if (!record) return;
      cpu.push(cpuTime);
      frame.push(frameTime);
      if (gpuTime !== undefined) gpu.push(gpuTime);
      item.calls += info.render.calls ?? info.render.drawCalls ?? 0;
    };
    const select = (index: number): void => {
      placeCamera(camera, cases[index].view, crowd.radius);
      crowd.settings.shadows = cases[index].shadows;
    };

    for (let c = 0; c < cases.length; c++) {
      select(c);
      for (let i = 0; i < options.warmup; i++) await step(c, false, [], [], []);
    }
    for (let sample = 0; sample < options.samples; sample++) {
      for (let k = 0; k < cases.length; k++) {
        const c = (k + sample) % cases.length;
        const cpu: number[] = [];
        const frame: number[] = [];
        const gpu: number[] = [];
        select(c);
        for (let i = 0; i < 2; i++) await step(c, false, [], [], []);
        for (let i = 0; i < options.frames; i++) await step(c, true, cpu, frame, gpu);
        cases[c].cpu.push(median(cpu));
        cases[c].frame.push(median(frame));
        if (gpu.length > 0) cases[c].gpu.push(median(gpu));
      }
    }

    const frames = options.frames * options.samples;
    for (const item of cases) if (item.calls === 0) errors.push(`Nothing drawn in the ${item.view} view`);
    return {
      userAgent: navigator.userAgent,
      backend,
      gpu: await gpuName(renderer, backend),
      errors,
      cases: cases.map((item): CrowdCase => ({
        view: item.view,
        shadows: item.shadows,
        cpu: range(item.cpu),
        frame: range(item.frame),
        gpu: item.gpu.length > 0 ? range(item.gpu) : null,
        calls: item.calls / frames
      }))
    };
  } finally {
    await install.uninstallInstancedRenderer();
    await renderer.dispose();
  }
}

Reflect.set(window, 'runCrowd', runCrowd);
