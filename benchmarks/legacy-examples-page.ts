import { Frustum, Matrix4, REVISION, Sphere, TextureLoader, WebGLRenderer } from 'three';
import type { Camera, Object3D, Scene, Texture } from 'three';
import type { InstancedMesh2 } from './legacy-examples/library.js';
import { WebGPURenderer } from 'three/webgpu';
import { loadLibrary } from './legacy-examples/common.js';
import type { ExampleDefinition, Renderer, SceneContext } from './legacy-examples/common.js';
import { referenceExamples } from './legacy-examples/references.js';
import { libraryExamples } from './legacy-examples/scenes.js';

export type LibraryName = 'legacy' | 'new';
export type Backend = 'webgl' | 'webgpu' | 'fallback';

export interface LegacyExampleOptions {
  library: LibraryName;
  backend: Backend;
  example: string;
  /** `cpu`: CPU samples (and WebGL timer queries, which cost nothing while unused); `gpu`: WebGPU timestamp queries only. */
  mode: 'cpu' | 'gpu';
  warmup: number;
  /** Frames per CPU sample and CPU samples; each sample is the median of its frames. */
  frames: number;
  samples: number;
  gpuFrames: number;
  /** Capture a downsampled image of the validation frame. */
  pixels: boolean;
  /** Diagnostic run: wraps `performFrustumCulling` with timers and counts reference-visible instances (not for timing tables). */
  diagnose: boolean;
  /** URL prefix of the legacy repository's `public/` folder. */
  assets: string;
  width: number;
  height: number;
}

export interface ExampleInfo {
  name: string;
  reference: boolean;
  port: 'full' | 'partial';
  note: string;
}

export interface LegacyExampleReport extends ExampleInfo {
  library: LibraryName;
  backend: Backend;
  mode: 'cpu' | 'gpu';
  userAgent: string;
  gpu: string;
  three: string;
  errors: string[];
  setupMs: number;
  /** CPU time of the scene update and `renderer.render` per frame: median of each sample. */
  cpu: number[];
  /** GPU time per frame (WebGL TIME_ELAPSED around `renderer.render`, or the sum of WebGPU render-pass timestamps). */
  gpuMs: number[];
  gpuRejected: number;
  gpuNote: string;
  /** Index of the first frame of `counts`. */
  countsFrame: number;
  /** Per-frame values of `BenchScene.counts` over the CPU phase (and the validation frame first). */
  counts: number[][];
  pixels: number[] | null;
  /** Diagnostic mode only: per-frame time inside `performFrustumCulling` (all meshes, all passes) over the CPU phase. */
  cullingMs: number[];
  /**
   * Diagnostic mode only: active and visible instances of the library meshes whose transformed geometry bounding sphere
   * intersects the camera frustum at the validation frame (three.js `Frustum`), or -1.
   */
  referenceVisible: number;
}

export const PIXEL_WIDTH = 128;
export const PIXEL_HEIGHT = 72;
const DELTA = 1 / 60;
const examples: readonly ExampleDefinition[] = [...libraryExamples, ...referenceExamples];

function median(values: readonly number[]): number {
  const sorted = values.slice().sort((a, b) => a - b);
  return sorted[Math.floor(sorted.length / 2)];
}

async function nextFrame(): Promise<void> {
  await new Promise<void>((resolve) => {
    requestAnimationFrame(() => {
      resolve();
    });
  });
}

function backendOf(renderer: Renderer): Backend {
  if ((renderer as { isWebGLRenderer?: boolean }).isWebGLRenderer === true) return 'webgl';
  return ((renderer as WebGPURenderer).backend as { isWebGPUBackend?: boolean }).isWebGPUBackend === true ? 'webgpu' : 'fallback';
}

function glOf(renderer: Renderer, backend: Backend): WebGL2RenderingContext {
  return backend === 'webgl' ? (renderer as WebGLRenderer).getContext() as WebGL2RenderingContext : ((renderer as WebGPURenderer).backend as unknown as { gl: WebGL2RenderingContext }).gl;
}

async function gpuName(renderer: Renderer, backend: Backend): Promise<string> {
  if (backend === 'webgpu') {
    const adapter = await navigator.gpu.requestAdapter({ powerPreference: 'high-performance' });
    const info = adapter?.info;
    return info === undefined ? 'unknown' : `${info.vendor} ${info.architecture} ${info.description}`.trim();
  }
  const gl = glOf(renderer, backend);
  const debug = gl.getExtension('WEBGL_debug_renderer_info');
  return String(gl.getParameter(debug === null ? gl.RENDERER : debug.UNMASKED_RENDERER_WEBGL));
}

function capturePixels(canvas: HTMLCanvasElement): number[] {
  const target = document.createElement('canvas');
  target.width = PIXEL_WIDTH;
  target.height = PIXEL_HEIGHT;
  const context = target.getContext('2d', { willReadFrequently: true });
  if (context === null) throw new Error('No 2D context');
  context.drawImage(canvas, 0, 0, PIXEL_WIDTH, PIXEL_HEIGHT);
  return Array.from(context.getImageData(0, 0, PIXEL_WIDTH, PIXEL_HEIGHT).data);
}

type CullingFunction = (this: Object3D, camera: Camera, cameraLOD?: Camera) => void;

function wrapCulling(scene: Scene, culling: { ms: number }): void {
  scene.traverse((object) => {
    if ((object as { isInstancedMesh2?: boolean }).isInstancedMesh2 !== true) return;
    const original = Reflect.get(object, 'performFrustumCulling') as CullingFunction;
    const wrapped = function (this: Object3D, camera: Camera, cameraLOD?: Camera): void {
      const start = performance.now();
      original.call(this, camera, cameraLOD);
      culling.ms += performance.now() - start;
    };
    Reflect.set(object, 'performFrustumCulling', wrapped);
  });
}

function countVisible(scene: Scene, camera: Camera): number {
  const frustum = new Frustum().setFromProjectionMatrix(new Matrix4().multiplyMatrices(camera.projectionMatrix, camera.matrixWorldInverse));
  const matrix = new Matrix4();
  const sphere = new Sphere();
  let visible = 0;
  scene.traverse((object) => {
    if ((object as { isInstancedMesh2?: boolean }).isInstancedMesh2 !== true) return;
    const mesh = object as InstancedMesh2;
    if (mesh.parent !== null && (mesh.parent as { isInstancedMesh2?: boolean }).isInstancedMesh2 === true) return;
    const owner: unknown = Reflect.get(mesh, '_lodOwner') ?? Reflect.get(mesh, '_parentLOD');
    if (owner !== undefined && owner !== null) return;
    const geometry = mesh.geometry;
    geometry.computeBoundingSphere();
    const bounds = geometry.boundingSphere as unknown as Sphere;
    for (let id = 0, l = mesh.capacity; id < l; id++) {
      if (!mesh.getActiveAt(id) || !mesh.getVisibilityAt(id)) continue;
      mesh.getMatrixAt(id, matrix);
      sphere.copy(bounds).applyMatrix4(matrix.premultiply(mesh.matrixWorld));
      if (frustum.intersectsSphere(sphere)) visible++;
    }
  });
  return visible;
}

interface TimerQueryExtension {
  TIME_ELAPSED_EXT: number;
  GPU_DISJOINT_EXT: number;
}

function listLegacyExamples(): ExampleInfo[] {
  const result: ExampleInfo[] = [];
  for (let i = 0, l = examples.length; i < l; i++) {
    const { name, reference, port, note } = examples[i];
    result.push({ name, reference, port, note });
  }
  return result;
}

async function runLegacyExample(options: LegacyExampleOptions): Promise<LegacyExampleReport> {
  const lib = loadLibrary();
  if (lib.legacy !== (options.library === 'legacy')) throw new Error(`Requested the ${options.library} library, loaded the ${lib.legacy ? 'legacy' : 'new'} one`);
  let definition: ExampleDefinition | null = null;
  for (let i = 0, l = examples.length; i < l; i++) if (examples[i].name === options.example) definition = examples[i];
  if (definition === null) throw new Error(`Unknown example ${options.example}`);
  if (options.library === 'legacy' && options.backend !== 'webgl') throw new Error('The legacy library supports WebGLRenderer only');
  if (!crossOriginIsolated) throw new Error('The page is not cross-origin isolated: performance.now() is coarsened to 100 µs');

  const errors: string[] = [];
  const gpuTimestamps = options.mode === 'gpu';
  const renderer: Renderer = options.backend === 'webgl'
    ? new WebGLRenderer({ antialias: definition.antialias, powerPreference: 'high-performance' })
    : new WebGPURenderer({ antialias: definition.antialias, forceWebGL: options.backend === 'fallback', trackTimestamp: gpuTimestamps, powerPreference: 'high-performance' });
  renderer.debug.onShaderError = () => {
    errors.push('Shader compilation failed');
  };
  try {
    if (options.backend !== 'webgl') await (renderer as WebGPURenderer).init();
    if (!definition.reference) await lib.prepare(renderer);
    const backend = backendOf(renderer);
    if (backend !== options.backend) throw new Error(`Requested ${options.backend}, running ${backend}`);
    if (backend === 'webgpu') {
      const device = ((renderer as WebGPURenderer).backend as unknown as { device: GPUDevice }).device;
      device.addEventListener('uncapturederror', (event) => {
        errors.push(`WebGPU: ${event.error.message}`);
      });
    }
    if (gpuTimestamps && backend !== 'webgpu') throw new Error('The gpu mode is for WebGPU timestamps');
    renderer.setPixelRatio(1);
    renderer.setSize(options.width, options.height);
    document.body.appendChild(renderer.domElement);

    const loader = new TextureLoader();
    const context: SceneContext = {
      lib, renderer, assets: options.assets, width: options.width, height: options.height,
      loadTexture: async (url: string): Promise<Texture> => loader.loadAsync(url)
    };
    const setupStart = performance.now();
    const bench = await definition.create(context);
    const setupMs = performance.now() - setupStart;
    const { scene, camera } = bench;
    const culling = { ms: 0 };
    if (options.diagnose) wrapCulling(scene, culling);

    let frame = 0;
    const step = async (): Promise<number> => {
      await nextFrame();
      const start = performance.now();
      bench.update(frame, frame * DELTA, DELTA);
      renderer.render(scene, camera);
      const time = performance.now() - start;
      frame++;
      return time;
    };

    for (let i = 0; i < options.warmup; i++) await step();

    const counts: number[][] = [];
    const countsFrame = frame;
    await nextFrame();
    bench.update(frame, frame * DELTA, DELTA);
    renderer.render(scene, camera);
    frame++;
    const pixels = options.pixels ? capturePixels(renderer.domElement) : null;
    counts.push(bench.counts());
    const referenceVisible = options.diagnose ? countVisible(scene, camera) : -1;

    const gpuMs: number[] = [];
    let gpuRejected = 0;
    let gpuNote = '';
    if (backend === 'webgpu') {
      for (let i = 0; i < options.gpuFrames; i++) {
        await step();
        if (!gpuTimestamps) continue;
        const ms = await (renderer as WebGPURenderer).resolveTimestampsAsync('render');
        if (typeof ms === 'number' && ms > 0) gpuMs.push(ms);
        else gpuRejected++;
      }
      gpuNote = gpuTimestamps ? 'WebGPU render-pass timestamps (trackTimestamp, separate page)' : 'measured in the gpu-mode page';
    } else {
      const gl = glOf(renderer, backend);
      const extension = gl.getExtension('EXT_disjoint_timer_query_webgl2') as TimerQueryExtension | null;
      if (extension === null) {
        gpuNote = 'EXT_disjoint_timer_query_webgl2 unavailable';
        for (let i = 0; i < options.gpuFrames; i++) await step();
      } else {
        gpuNote = 'EXT_disjoint_timer_query_webgl2 TIME_ELAPSED around renderer.render';
        const pending: WebGLQuery[] = [];
        const poll = (): void => {
          while (pending.length > 0) {
            const query = pending[0];
            if (gl.getQueryParameter(query, gl.QUERY_RESULT_AVAILABLE) !== true) return;
            const disjoint = gl.getParameter(extension.GPU_DISJOINT_EXT) === true;
            const nanoseconds = gl.getQueryParameter(query, gl.QUERY_RESULT) as number;
            if (disjoint) gpuRejected++;
            else gpuMs.push(nanoseconds / 1e6);
            gl.deleteQuery(query);
            pending.shift();
          }
        };
        for (let i = 0; i < options.gpuFrames; i++) {
          await nextFrame();
          bench.update(frame, frame * DELTA, DELTA);
          const query = gl.createQuery();
          gl.beginQuery(extension.TIME_ELAPSED_EXT, query);
          renderer.render(scene, camera);
          gl.endQuery(extension.TIME_ELAPSED_EXT);
          pending.push(query);
          frame++;
          poll();
        }
        for (let i = 0; i < 120 && pending.length > 0; i++) {
          await nextFrame();
          poll();
        }
        gpuRejected += pending.length;
      }
    }

    const cpu: number[] = [];
    const cullingMs: number[] = [];
    if (!gpuTimestamps) {
      for (let sample = 0; sample < options.samples; sample++) {
        const times: number[] = [];
        for (let i = 0; i < options.frames; i++) {
          culling.ms = 0;
          times.push(await step());
          counts.push(bench.counts());
          if (options.diagnose) cullingMs.push(culling.ms);
        }
        cpu.push(median(times));
      }
    }

    return {
      name: definition.name, reference: definition.reference, port: definition.port, note: definition.note,
      library: options.library, backend, mode: options.mode, userAgent: navigator.userAgent, gpu: await gpuName(renderer, backend), three: REVISION,
      errors, setupMs, cpu, gpuMs, gpuRejected, gpuNote, countsFrame, counts, pixels, cullingMs, referenceVisible
    };
  } finally {
    await lib.uninstall();
    await renderer.dispose();
  }
}

Reflect.set(window, 'runLegacyExample', runLegacyExample);
Reflect.set(window, 'listLegacyExamples', listLegacyExamples);
