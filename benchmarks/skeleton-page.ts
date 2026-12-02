import { AnimationMixer, PerspectiveCamera, WebGLRenderer } from 'three';
import type { Bone, Skeleton } from 'three';
import { WebGPURenderer } from 'three/webgpu';
import { prepareInstancedRenderer, uninstallInstancedRenderer } from '../src/index.js';
import { createSoldierCrowd } from '../examples/skeleton/soldiers.js';
import type { SoldierCrowd } from '../examples/skeleton/soldiers.js';

export type SkeletonBackend = 'webgl' | 'fallback' | 'webgpu';

/**
 * Frame modes of the skeleton example. `static`: no pose updates. `throttled`: the example's update rate (60 to 5 updates per
 * second by camera distance, mixer and `setBonesAt`). `every`: mixer and `setBonesAt` for every drawn instance in every frame.
 * `library`: every drawn instance copies one of 32 sampled poses with `setBoneMatricesAt` in every frame (no mixer).
 */
export type SkeletonMode = 'static' | 'throttled' | 'every' | 'library';
export const skeletonModes: readonly SkeletonMode[] = ['static', 'throttled', 'every', 'library'];

export interface SkeletonOptions {
  backend: SkeletonBackend;
  count: number;
  /** Frames per sample and samples per mode; modes alternate sample by sample. */
  frames: number;
  samples: number;
  warmup: number;
}

export interface SkeletonCase {
  mode: SkeletonMode;
  /** CPU time per frame of the crowd update and `renderer.render`, per sample median over its frames. */
  ms: { median: number; min: number; max: number };
  /** Mean full and reduced pose writes per frame. */
  updates: number;
  lodUpdates: number;
  /** Mean instances drawn by each LOD level per frame. */
  drawn: number[];
}

export interface SkeletonReport {
  userAgent: string;
  backend: string;
  gpu: string;
  errors: string[];
  cases: SkeletonCase[];
}

const WIDTH = 800;
const HEIGHT = 600;
const DELTA = 1 / 60;

function median(values: number[]): number {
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

function backendOf(renderer: WebGLRenderer | WebGPURenderer): string {
  if ((renderer as { isWebGLRenderer?: boolean }).isWebGLRenderer === true) return 'webgl';
  return ((renderer as WebGPURenderer).backend as { isWebGPUBackend?: boolean }).isWebGPUBackend === true ? 'webgpu' : 'fallback';
}

async function gpuName(renderer: WebGLRenderer | WebGPURenderer, backend: string): Promise<string> {
  if (backend === 'webgpu') {
    const adapter = await navigator.gpu.requestAdapter();
    const info = adapter?.info;
    return info === undefined ? 'unknown' : `${info.vendor} ${info.architecture} ${info.description}`.trim();
  }
  const gl = backend === 'webgl' ? (renderer as WebGLRenderer).getContext() : ((renderer as WebGPURenderer).backend as unknown as { gl: WebGL2RenderingContext }).gl;
  const debug = gl.getExtension('WEBGL_debug_renderer_info');
  return String(gl.getParameter(debug === null ? gl.RENDERER : debug.UNMASKED_RENDERER_WEBGL));
}

/** Pose library: 32 poses of the clip captured into instance 0, read back in the `Skeleton.boneMatrices` layout. */
function createLibrary(crowd: SoldierCrowd): Float32Array {
  const soldiers = crowd.soldiers;
  const skeleton = soldiers.skeleton as Skeleton;
  const size = skeleton.bones.length * 16;
  const library = new Float32Array(32 * size);
  const mixer = new AnimationMixer(crowd.root);
  const action = mixer.clipAction(crowd.clip).play();
  for (let k = 0; k < 32; k++) {
    action.time = k / 32 * crowd.clip.duration;
    mixer.update(0);
    soldiers.setBonesAt(0);
    soldiers.getBoneMatricesAt(0, library.subarray(k * size, (k + 1) * size));
  }
  mixer.stopAllAction();
  mixer.uncacheRoot(crowd.root);
  return library;
}

/**
 * Independent check of a pose captured in `every` mode: the clip at the instance's time through three.js (`updateMatrixWorld`
 * with bone updates enabled, `Skeleton.update`) must equal the captured bone matrices.
 */
function validatePose(crowd: SoldierCrowd, id: number): string | null {
  const soldiers = crowd.soldiers;
  const skeleton = soldiers.skeleton as Skeleton;
  const bones: Bone[] = skeleton.bones;
  const captured = soldiers.getBoneMatricesAt(id, new Float32Array(bones.length * 16));
  const mixer = new AnimationMixer(crowd.root);
  mixer.clipAction(crowd.clip).play().time = crowd.poseTime(id);
  mixer.update(0);
  for (const bone of bones) bone.matrixWorldAutoUpdate = bone.matrixAutoUpdate = true;
  crowd.root.updateMatrixWorld(true);
  skeleton.update();
  for (const bone of bones) bone.matrixWorldAutoUpdate = bone.matrixAutoUpdate = false;
  mixer.stopAllAction();
  mixer.uncacheRoot(crowd.root);
  const expected = skeleton.boneMatrices as Float32Array;
  for (let i = 0; i < expected.length; i++) {
    if (Math.abs(captured[i] - expected[i]) > 1e-4 * Math.max(1, Math.abs(expected[i]))) return `Pose of instance ${String(id)} differs at ${String(i)}: ${String(captured[i])} vs ${String(expected[i])}`;
  }
  return null;
}

async function runSkeleton(options: SkeletonOptions): Promise<SkeletonReport> {
  const errors: string[] = [];
  const renderer = options.backend === 'webgl' ? new WebGLRenderer({ antialias: true }) : new WebGPURenderer({ antialias: true, forceWebGL: options.backend === 'fallback' });
  renderer.debug.onShaderError = () => {
    errors.push('Shader compilation failed');
  };
  try {
    if (renderer instanceof WebGPURenderer) await renderer.init();
    prepareInstancedRenderer(renderer);
    const backend = backendOf(renderer);
    if (backend !== options.backend) throw new Error(`Requested ${options.backend}, running ${backend}`);
    renderer.setPixelRatio(1);
    renderer.setSize(WIDTH, HEIGHT);
    document.body.appendChild(renderer.domElement);

    const crowd = await createSoldierCrowd(options.count);
    const soldiers = crowd.soldiers;
    const camera = new PerspectiveCamera(50, WIDTH / HEIGHT, 0.1, 100);
    const levels = soldiers.LODInfo?.render?.levels ?? [];
    const exampleCallback = soldiers.onFrustumEnter;
    const library = createLibrary(crowd);
    const size = (soldiers.skeleton as Skeleton).bones.length * 16;
    let frame = 0;
    const libraryCallback = (id: number): boolean => {
      soldiers.setBoneMatricesAt(id, library, ((id + frame) & 31) * size);
      crowd.stats.updates++;
      return true;
    };

    let elapsed = 0;
    const setMode = (mode: SkeletonMode): void => {
      crowd.settings.animate = mode !== 'static';
      crowd.settings.maxFps = mode === 'throttled' ? 60 : 1000;
      crowd.settings.minFps = mode === 'throttled' ? 5 : 1000;
      soldiers.onFrustumEnter = mode === 'library' ? libraryCallback : exampleCallback;
    };
    const step = async (mode: SkeletonMode, record: boolean, times: number[], totals: { updates: number; lodUpdates: number; drawn: number[] }): Promise<void> => {
      await nextFrame();
      elapsed += DELTA;
      frame++;
      const start = performance.now();
      crowd.orbit(camera, elapsed);
      crowd.update(DELTA, elapsed, camera);
      renderer.render(crowd.scene, camera);
      const time = performance.now() - start;
      if (!record) return;
      times.push(time);
      totals.updates += crowd.stats.updates;
      totals.lodUpdates += crowd.stats.lodUpdates;
      for (let i = 0; i < levels.length; i++) totals.drawn[i] += levels[i].object.count;
      if (mode === 'every' && levels[0].object.count > 0 && times.length === 1) {
        const error = validatePose(crowd, levels[0].object._indexBuffer.array[0]);
        if (error !== null) errors.push(error);
      }
    };

    const samples = new Map<SkeletonMode, number[]>();
    const totals = new Map<SkeletonMode, { updates: number; lodUpdates: number; drawn: number[] }>();
    for (const mode of skeletonModes) {
      samples.set(mode, []);
      totals.set(mode, { updates: 0, lodUpdates: 0, drawn: levels.map(() => 0) });
      setMode(mode);
      for (let i = 0; i < options.warmup; i++) await step(mode, false, [], totals.get(mode) as never);
    }
    for (let sample = 0; sample < options.samples; sample++) {
      for (let m = 0; m < skeletonModes.length; m++) {
        const mode = skeletonModes[(m + sample) % skeletonModes.length];
        setMode(mode);
        const times: number[] = [];
        for (let i = 0; i < options.frames; i++) await step(mode, true, times, totals.get(mode) as never);
        samples.get(mode)?.push(median(times));
      }
    }

    const frames = options.frames * options.samples;
    const cases = skeletonModes.map((mode): SkeletonCase => {
      const values = samples.get(mode) as number[];
      const total = totals.get(mode) as { updates: number; lodUpdates: number; drawn: number[] };
      return {
        mode,
        ms: { median: median(values), min: Math.min(...values), max: Math.max(...values) },
        updates: total.updates / frames,
        lodUpdates: total.lodUpdates / frames,
        drawn: total.drawn.map((value) => value / frames)
      };
    });
    return { userAgent: navigator.userAgent, backend, gpu: await gpuName(renderer, backend), errors, cases };
  } finally {
    uninstallInstancedRenderer();
    await renderer.dispose();
  }
}

Reflect.set(window, 'runSkeleton', runSkeleton);
