import type { BufferGeometry, Material } from 'three';
import {
  AmbientLight, AnimationClip, Bone, Color, DirectionalLight, Float32BufferAttribute, LoopOnce, LoopRepeat, Mesh, MeshBasicMaterial, MeshLambertMaterial,
  MeshStandardMaterial, NumberKeyframeTrack, OrthographicCamera, PlaneGeometry, Quaternion, QuaternionKeyframeTrack, Scene, Skeleton, SphereGeometry,
  Uint16BufferAttribute, Vector3, WebGLRenderer, WebGLRenderTarget
} from 'three';
import { WebGPURenderer } from 'three/webgpu';
import type { InstancedMesh2, MorphAnimationBake, SkeletalAnimationBake } from '../src/index.js';

export type ShadingBackend = 'webgl' | 'fallback' | 'webgpu';

/**
 * Shading paths: `transform` (matrix and color, unlit), `transform-lit` (matrix, color and normals, Lambert), `morph` (8 position and normal targets), `morph-colors` (and RGBA color
 * targets), `morph-baked` (vertex frames of a morph bake of the same targets), `morph-baked-fade` (and a held blend with a second
 * clip), `morph-baked-fade-level2` (the same at crossfade level 2), `morph-baked-fade-nested` (crossfade level 2, three clips blended by
 * nested fades), `morph-baked-held` (every instance held at the last frame of a clip played once), `morph-baked-half` (half-float vertex frames), `morph-baked-weights` (and weight storage, every instance playing),
 * `morph-baked-64` (a morph bake of 64 targets), `morph-baked-weights-64` (both), `skin-pose` (captured poses, 4 influences), `skin-baked` (baked frames), `skin-baked-held` (held at the last frame of a clip played once),
 * `skin-crossfade` (baked frames blended with a held clip), `skin-crossfade-level2` (the same at crossfade level 2), `skin-crossfade-nested` (crossfade level 2, three clips blended by nested
 * fades), `uniforms` (four per-instance material uniforms on layers of full-screen
 * quads, fragment-bound).
 */
export type ShadingCaseName = 'transform' | 'transform-lit' | 'morph' | 'morph-colors' | 'morph-baked' | 'morph-baked-fade' | 'morph-baked-fade-level2'
  | 'morph-baked-fade-nested' | 'morph-baked-held' | 'morph-baked-half' | 'morph-baked-weights' | 'morph-baked-64' | 'morph-baked-weights-64' | 'skin-pose'
  | 'skin-baked' | 'skin-baked-held' | 'skin-crossfade' | 'skin-crossfade-level2' | 'skin-crossfade-nested' | 'uniforms';

export interface ShadingOptions {
  backend: ShadingBackend;
  /** Instances of the vertex-bound cases; `uniforms` draws a fixed full-screen grid. */
  count: number;
  /** Frames per sample and samples per case; cases alternate sample by sample. */
  frames: number;
  samples: number;
  warmup: number;
  width: number;
  height: number;
  /** Root, relative to the served directory, of the measured `src/` (a baseline copy or `.`). */
  sourceRoot: string;
  /** Cases to measure; empty measures every case. */
  cases: ShadingCaseName[];
}

export interface Range {
  median: number;
  min: number;
  max: number;
}

export interface ShadingCase {
  name: ShadingCaseName;
  /** GPU time of the render pass from timestamp queries. */
  gpu: Range;
  /** Wall time from `renderer.render` to the end of the GPU work of the frame. */
  frame: Range;
  /** Vertices drawn per frame (geometry vertices times instances). */
  vertices: number;
  /** RGBA pixels of a fixed frame at `imageWidth` × `imageHeight`, base64, to compare sources. */
  image: string;
  /** Non-black pixels of the image. */
  coverage: number;
}

export interface ShadingReport {
  userAgent: string;
  backend: string;
  gpu: string;
  errors: string[];
  imageWidth: number;
  imageHeight: number;
  cases: ShadingCase[];
}

interface LibraryModule {
  InstancedMesh2: typeof InstancedMesh2;
  SkeletalAnimationBake: typeof SkeletalAnimationBake;
  MorphAnimationBake: typeof MorphAnimationBake;
  prepareInstancedRenderer(renderer: WebGPURenderer | WebGLRenderer): void | Promise<void>;
  uninstallInstancedRenderer(): void | Promise<void>;
}

interface Fixture {
  name: ShadingCaseName;
  scene: Scene;
  camera: OrthographicCamera;
  mesh: InstancedMesh2;
  vertices: number;
  animated: boolean;
}

const CASES: readonly ShadingCaseName[] = [
  'transform', 'transform-lit', 'morph', 'morph-colors', 'morph-baked', 'morph-baked-fade', 'morph-baked-fade-level2', 'morph-baked-fade-nested', 'morph-baked-held',
  'morph-baked-half', 'morph-baked-weights', 'morph-baked-64', 'morph-baked-weights-64', 'skin-pose', 'skin-baked', 'skin-baked-held', 'skin-crossfade', 'skin-crossfade-level2', 'skin-crossfade-nested',
  'uniforms'
];
const DELTA = 1 / 60;
/** Clip time of the held cases: beyond the end of every clip for any run. */
const HELD_TIME = 1000;
/** Clip time added to the spread phases: with 30 fps bakes and steps of 1/60 s, positions stay 0.3 frames away from exact frames. */
const PHASE_OFFSET = 0.01;
const TARGETS = 8;
const MANY_TARGETS = 64;
const BONES = 32;
const IMAGE_WIDTH = 160;
const IMAGE_HEIGHT = 90;
const UNIFORM_COLUMNS = 24;
const UNIFORM_ROWS = 14;
/** Layers of the `uniforms` grid, drawn back to front without depth writes: every layer shades every covered pixel. */
const UNIFORM_LAYERS = 32;
const TILT_AXIS = new Vector3(1, 1, 0).normalize();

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

/** Sphere strip of radius 0.4 along y (-0.4 to 0.4), dense enough to make every case vertex-bound. */
function createSphere(): SphereGeometry {
  return new SphereGeometry(0.4, 96, 64);
}

function targetCount(name: ShadingCaseName): number {
  return name.endsWith('-64') ? MANY_TARGETS : TARGETS;
}

/**
 * Relative targets: target `t` swells the sphere along its normals with a band pattern and tilts the normals; offsets shrink
 * beyond `TARGETS` targets, so every count deforms the sphere about as much.
 */
function addMorphTargets(geometry: BufferGeometry, colors: boolean, targets: number): void {
  const position = geometry.getAttribute('position');
  const normal = geometry.getAttribute('normal');
  const count = position.count;
  const scale = TARGETS / targets;
  const positions: Float32BufferAttribute[] = [];
  const normals: Float32BufferAttribute[] = [];
  const colorTargets: Float32BufferAttribute[] = [];

  if (colors) geometry.setAttribute('color', new Float32BufferAttribute(new Float32Array(count * 4).fill(0.5), 4));

  for (let t = 0; t < targets; t++) {
    const positionData = new Float32Array(count * 3);
    const normalData = new Float32Array(count * 3);
    const colorData = new Float32Array(count * 4);

    for (let i = 0; i < count; i++) {
      const band = 0.08 * scale * Math.sin((position.getY(i) * (t + 2) + t) * 6);

      positionData[i * 3] = normal.getX(i) * band;
      positionData[i * 3 + 1] = normal.getY(i) * band;
      positionData[i * 3 + 2] = normal.getZ(i) * band;
      normalData[i * 3] = 0.1 * scale * (t % 3 - 1);
      normalData[i * 3 + 2] = 0.1 * scale * ((t + 1) % 3 - 1);
      colorData[i * 4 + (t % 3)] = 0.3;
      colorData[i * 4 + 3] = -0.05;
    }

    positions.push(new Float32BufferAttribute(positionData, 3));
    normals.push(new Float32BufferAttribute(normalData, 3));
    colorTargets.push(new Float32BufferAttribute(colorData, 4));
  }

  geometry.morphAttributes.position = positions;
  geometry.morphAttributes.normal = normals;
  if (colors) geometry.morphAttributes.color = colorTargets;
  geometry.morphTargetsRelative = true;
}

/** Four influences per vertex on a chain of `BONES` bones along y. */
function addSkinAttributes(geometry: BufferGeometry): void {
  const position = geometry.getAttribute('position');
  const count = position.count;
  const indices = new Uint16Array(count * 4);
  const weights = new Float32Array(count * 4);

  for (let i = 0; i < count; i++) {
    const bone = Math.min(BONES - 4, Math.floor((position.getY(i) + 0.4) / 0.8 * (BONES - 4)));

    for (let k = 0; k < 4; k++) indices[i * 4 + k] = bone + k;
    weights[i * 4] = 0.4;
    weights[i * 4 + 1] = 0.3;
    weights[i * 4 + 2] = 0.2;
    weights[i * 4 + 3] = 0.1;
  }

  geometry.setAttribute('skinIndex', new Uint16BufferAttribute(indices, 4));
  geometry.setAttribute('skinWeight', new Float32BufferAttribute(weights, 4));
}

function createRig(): { root: Bone; skeleton: Skeleton } {
  const bones: Bone[] = [];

  for (let b = 0; b < BONES; b++) {
    const bone = new Bone();

    bone.name = `bone${String(b)}`;
    bone.position.y = b === 0 ? -0.4 : 0.8 / (BONES - 1);
    if (b > 0) bones[b - 1].add(bone);
    bones.push(bone);
  }

  bones[0].updateMatrixWorld(true);
  return { root: bones[0], skeleton: new Skeleton(bones) };
}

/** Each bone bends about z by up to `angle`, alternating direction along the chain. */
function poseRig(skeleton: Skeleton, angle: number): void {
  const bones = skeleton.bones;

  for (let b = 0; b < bones.length; b++) bones[b].rotation.z = (b % 2 === 0 ? 1 : -1) * angle;
  bones[0].updateMatrixWorld(true);
}

function createClip(): AnimationClip {
  const tracks: QuaternionKeyframeTrack[] = [];
  const axis = new Vector3(0, 0, 1);

  for (let b = 1; b < BONES; b++) {
    const end = new Quaternion().setFromAxisAngle(axis, (b % 2 === 0 ? 1 : -1) * 0.15);

    tracks.push(new QuaternionKeyframeTrack(`bone${String(b)}.quaternion`, [0, 0.5, 1], [...new Quaternion().toArray(), ...end.toArray(), ...new Quaternion().toArray()]));
  }

  return new AnimationClip('bend', 1, tracks);
}

function createScene(): Scene {
  const scene = new Scene();
  const light = new DirectionalLight(0xffffff, 2);

  light.position.set(0.3, 1, 1);
  scene.add(light, new AmbientLight(0xffffff, 0.3));
  return scene;
}

/** Orthographic camera framing a grid of `columns` × `rows` unit cells. */
function createCamera(columns: number, rows: number): OrthographicCamera {
  const camera = new OrthographicCamera(-columns / 2, columns / 2, rows / 2, -rows / 2, 0.1, 10);

  camera.position.z = 5;
  camera.updateMatrixWorld();
  return camera;
}

function placeGrid(mesh: InstancedMesh2, count: number, columns: number, rows: number): void {
  const cells = columns * rows;

  mesh.addInstances(count, (instance, id) => {
    const cell = id % cells;

    instance.position.set((cell % columns) - columns / 2 + 0.5, Math.floor(cell / columns) - rows / 2 + 0.5, -Math.floor(id / cells) * 0.01);
    instance.quaternion.setFromAxisAngle(TILT_AXIS, 0.15 * (id % 9));
  });
}

function createFixture(library: LibraryModule, name: ShadingCaseName, options: ShadingOptions): Fixture {
  const uniforms = name === 'uniforms';
  const count = uniforms ? UNIFORM_COLUMNS * UNIFORM_ROWS * UNIFORM_LAYERS : options.count;
  const columns = uniforms ? UNIFORM_COLUMNS : Math.ceil(Math.sqrt(count * options.width / options.height));
  const rows = uniforms ? UNIFORM_ROWS : Math.ceil(count / columns);
  const geometry: BufferGeometry = uniforms ? new PlaneGeometry(0.95, 0.95) : createSphere();
  const skinned = name.startsWith('skin');
  let material: Material = new MeshLambertMaterial();

  if (name === 'transform') material = new MeshBasicMaterial();
  if (name.startsWith('morph')) addMorphTargets(geometry, name === 'morph-colors', targetCount(name));
  if (name === 'morph-colors') material = new MeshLambertMaterial({ vertexColors: true });
  if (skinned) addSkinAttributes(geometry);
  if (uniforms) material = new MeshStandardMaterial({ depthWrite: false });

  const mesh = new library.InstancedMesh2(geometry, material, { capacity: count });

  if (uniforms) mesh.sortObjects = false;
  const scene = createScene();

  placeGrid(mesh, count, columns, rows);
  scene.add(mesh);
  configureFixture(library, name, mesh, count);
  const animated = name.startsWith('skin-baked') || name.startsWith('skin-crossfade') || name.startsWith('morph-baked');

  return { name, scene, camera: createCamera(columns, rows), mesh, vertices: geometry.getAttribute('position').count * count, animated };
}

function configureFixture(library: LibraryModule, name: ShadingCaseName, mesh: InstancedMesh2, count: number): void {
  const color = new Color();

  if (name === 'transform' || name === 'transform-lit') for (let id = 0; id < count; id++) mesh.setColorAt(id, color.setHSL((id % 37) / 37, 0.7, 0.5));
  if (name === 'morph' || name === 'morph-colors') configureMorph(mesh, count);
  if (name.startsWith('morph-baked')) configureMorphBake(library, name, mesh, count);
  if (name.startsWith('skin')) configureSkin(library, name, mesh, count);
  if (name === 'uniforms') configureUniforms(mesh, count);
}

function configureMorph(mesh: InstancedMesh2, count: number): void {
  const weights: number[] = [];

  for (let id = 0; id < count; id++) {
    for (let t = 0; t < TARGETS; t++) weights[t] = 0.1 + 0.8 * (((id + 1) * (t + 3)) % 11) / 11;
    mesh.morphTargetInfluences = weights;
    mesh.setMorphAt(id, mesh);
  }
}

/** Every weight between 0.1 and 0.9 over 1 s, keys at 0, 0.5 and 1 s; `phase` shifts the pattern, so two clips differ. */
function createMorphClip(phase: number, targets: number): AnimationClip {
  const values: number[] = [];

  for (let key = 0; key < 3; key++) for (let t = 0; t < targets; t++) values.push(0.1 + 0.8 * (((key + phase + 1) * (t + 3)) % 11) / 11);

  return new AnimationClip(`wave${String(phase)}`, 1, [new NumberKeyframeTrack('sphere.morphTargetInfluences', [0, 0.5, 1], values)]);
}

/**
 * A morph bake of two clips of every target, played at spread phases; the fade case blends each instance with the second clip,
 * the weights case first writes weights for one instance, so the mesh stores weights while every instance plays.
 */
function configureMorphBake(library: LibraryModule, name: ShadingCaseName, mesh: InstancedMesh2, count: number): void {
  const Bake = library.MorphAnimationBake;
  const source = new Mesh(mesh.geometry);

  source.name = 'sphere';
  const bake = new Bake(source, { precision: name === 'morph-baked-half' ? 'half' : 'full' });
  const crossFade = name === 'morph-baked-fade' || name === 'morph-baked-fade-level2';
  const nested = name === 'morph-baked-fade-nested';
  const targets = targetCount(name);

  bake.addClip(createMorphClip(0, targets), 30);
  bake.addClip(createMorphClip(4, targets), 30);
  mesh.setAnimationBake(bake, crossFadeLevel(name, crossFade));

  if (nested) {
    playNested(mesh, count, [0, 1, 0]);
    return;
  }

  if (name.startsWith('morph-baked-weights')) {
    source.morphTargetInfluences = new Array<number>(targets).fill(0.5);
    mesh.setMorphAt(0, source);
  }

  for (let id = 0; id < count; id++) {
    playSpread(mesh, name, id);
    if (crossFade) mesh.blendAnimationAt(id, 1, 0.5, 0.3, 0.7, LoopRepeat);
  }
}

/**
 * Clip 0 repeated at a phase spread over the instances, offset so that no frame position of the run falls on an exact frame, or, in the
 * `-held` cases, played once and ended long ago, so every instance shows its last frame.
 */
function playSpread(mesh: InstancedMesh2, name: ShadingCaseName, id: number): void {
  if (name.endsWith('-held')) mesh.playAnimationAt(id, 0, HELD_TIME, 1, LoopOnce);
  else mesh.playAnimationAt(id, 0, (id % 20) * 0.05 + PHASE_OFFSET, 1, LoopRepeat);
}

/** Level 2 for the nested and `-level2` cases (a baseline that takes a boolean reads it as `true`), 1 for the other fading cases. */
function crossFadeLevel(name: ShadingCaseName, crossFade: boolean): 0 | 1 | 2 {
  if (name.endsWith('-nested') || name.endsWith('-level2')) return 2;
  return crossFade ? 1 : 0;
}

/** Seconds of the nested fades: longer than any run, so no fade ends while measuring. */
const NESTED_FADE = 1000;

/**
 * Every instance plays `clips[0]`, fades to `clips[1]` and, 0.25 s later, to `clips[2]` at other phases: with crossfade level 2 each
 * vertex blends three clips (current, previous and oldest) for the whole run.
 */
function playNested(mesh: InstancedMesh2, count: number, clips: readonly number[]): void {
  mesh.animationTime = 0;
  for (let id = 0; id < count; id++) {
    mesh.playAnimationAt(id, clips[0], (id % 20) * 0.05, 1, LoopRepeat);
    mesh.playAnimationAt(id, clips[1], (id % 13) * 0.07, 1, LoopRepeat, NESTED_FADE);
  }
  mesh.animationTime = 0.25;
  for (let id = 0; id < count; id++) mesh.playAnimationAt(id, clips[2], (id % 7) * 0.11, 1, LoopRepeat, NESTED_FADE);
}

function configureSkin(library: LibraryModule, name: ShadingCaseName, mesh: InstancedMesh2, count: number): void {
  const rig = createRig();

  mesh.initSkeleton(rig.skeleton);

  if (name === 'skin-pose') {
    for (let id = 0; id < count; id++) {
      poseRig(rig.skeleton, 0.02 * (id % 9));
      mesh.setBonesAt(id);
    }

    return;
  }

  const bake = new library.SkeletalAnimationBake(rig.skeleton);
  const crossFade = name === 'skin-crossfade' || name === 'skin-crossfade-level2';
  const nested = name === 'skin-crossfade-nested';

  bake.addClip(createClip(), 30, rig.root);
  mesh.setAnimationBake(bake, crossFadeLevel(name, crossFade));

  if (nested) {
    playNested(mesh, count, [0, 0, 0]);
    return;
  }

  for (let id = 0; id < count; id++) {
    playSpread(mesh, name, id);
    if (crossFade) mesh.blendAnimationAt(id, 0, 0.5, 0.3, 0.7, LoopRepeat);
  }
}

function configureUniforms(mesh: InstancedMesh2, count: number): void {
  const color = new Color();

  const { color: diffuse, emissive, metalness, roughness } = mesh.initUniformsPerInstance({ fragment: { color: 'vec3', emissive: 'vec3', metalness: 'float', roughness: 'float' } });

  for (let id = 0; id < count; id++) {
    mesh.setUniformAt(id, diffuse, color.setHSL((id % 29) / 29, 0.8, 0.5));
    mesh.setUniformAt(id, emissive, color.setHSL((id % 13) / 13, 0.5, 0.1));
    mesh.setUniformAt(id, metalness, (id % 7) / 7);
    mesh.setUniformAt(id, roughness, 0.2 + (id % 5) / 6);
  }
}

/** What a case needs from a renderer: drawing, GPU timing, waiting for the GPU and image capture. */
interface Driver {
  readonly backend: ShadingBackend;
  render(fixture: Fixture): void;
  /** Waits until the GPU finished the last render. */
  finish(): Promise<void>;
  /** GPU time of the last render in milliseconds, or `undefined` when the measurement is unavailable or disjoint. */
  gpuTime(): Promise<number | undefined>;
  capture(fixture: Fixture, target: WebGLRenderTarget): Promise<Uint8Array>;
  gpuName(): Promise<string>;
  dispose(): Promise<void>;
}

interface TimerQueryExtension {
  readonly TIME_ELAPSED_EXT: number;
  readonly GPU_DISJOINT_EXT: number;
}

function nodeBackendOf(renderer: WebGPURenderer): ShadingBackend {
  return (renderer.backend as { isWebGPUBackend?: boolean }).isWebGPUBackend === true ? 'webgpu' : 'fallback';
}

function rendererName(gl: WebGL2RenderingContext): string {
  const debug = gl.getExtension('WEBGL_debug_renderer_info');
  return String(gl.getParameter(debug === null ? gl.RENDERER : debug.UNMASKED_RENDERER_WEBGL));
}

async function createNodeDriver(library: LibraryModule, options: ShadingOptions, errors: string[]): Promise<Driver> {
  const renderer = new WebGPURenderer({ antialias: false, forceWebGL: options.backend === 'fallback', trackTimestamp: true });
  renderer.debug.onShaderError = () => {
    errors.push('Shader compilation failed');
  };
  await renderer.init();
  await library.prepareInstancedRenderer(renderer);
  const backend = nodeBackendOf(renderer);
  const pixel = new Uint8Array(4);
  renderer.setPixelRatio(1);
  renderer.setSize(options.width, options.height);
  renderer.setClearColor(0x000000, 1);
  document.body.appendChild(renderer.domElement);

  return {
    backend,
    render: (fixture) => {
      renderer.render(fixture.scene, fixture.camera);
    },
    finish: async () => {
      if (backend === 'webgpu') {
        await (renderer.backend as unknown as { device: GPUDevice }).device.queue.onSubmittedWorkDone();
        return;
      }
      const gl = (renderer.backend as unknown as { gl: WebGL2RenderingContext }).gl;
      gl.readPixels(0, 0, 1, 1, gl.RGBA, gl.UNSIGNED_BYTE, pixel);
    },
    gpuTime: async () => renderer.resolveTimestampsAsync('render'),
    capture: async (fixture, target) => {
      renderer.setRenderTarget(target);
      renderer.render(fixture.scene, fixture.camera);
      const pixels = new Uint8Array(await renderer.readRenderTargetPixelsAsync(target, 0, 0, IMAGE_WIDTH, IMAGE_HEIGHT));
      renderer.setRenderTarget(null);
      return pixels;
    },
    gpuName: async () => {
      if (backend === 'webgpu') {
        const info = (await navigator.gpu.requestAdapter())?.info;
        return info === undefined ? 'unknown' : `${info.vendor} ${info.architecture} ${info.description}`.trim();
      }
      return rendererName((renderer.backend as unknown as { gl: WebGL2RenderingContext }).gl);
    },
    dispose: async () => {
      await library.uninstallInstancedRenderer();
      await renderer.dispose();
    }
  };
}

/** Classic `WebGLRenderer`, timed with `EXT_disjoint_timer_query_webgl2` around `render` (the extension three.js uses on the fallback). */
async function createClassicDriver(library: LibraryModule, options: ShadingOptions, errors: string[]): Promise<Driver> {
  const renderer = new WebGLRenderer({ antialias: false });
  renderer.debug.onShaderError = () => {
    errors.push('Shader compilation failed');
  };
  await library.prepareInstancedRenderer(renderer);
  const gl = renderer.getContext() as WebGL2RenderingContext;
  const timer = gl.getExtension('EXT_disjoint_timer_query_webgl2') as TimerQueryExtension | null;
  if (timer === null) errors.push('EXT_disjoint_timer_query_webgl2 is unavailable');
  const pixel = new Uint8Array(4);
  let query: WebGLQuery | null = null;
  renderer.setPixelRatio(1);
  renderer.setSize(options.width, options.height);
  renderer.setClearColor(0x000000, 1);
  document.body.appendChild(renderer.domElement);

  return {
    backend: 'webgl',
    render: (fixture) => {
      if (timer !== null) {
        if (query !== null) gl.deleteQuery(query);
        query = gl.createQuery();
        gl.beginQuery(timer.TIME_ELAPSED_EXT, query);
      }
      renderer.render(fixture.scene, fixture.camera);
      if (timer !== null) gl.endQuery(timer.TIME_ELAPSED_EXT);
    },
    finish: async () => {
      gl.readPixels(0, 0, 1, 1, gl.RGBA, gl.UNSIGNED_BYTE, pixel);
      return Promise.resolve();
    },
    gpuTime: async () => {
      if (timer === null || query === null) return undefined;
      while (gl.getQueryParameter(query, gl.QUERY_RESULT_AVAILABLE) !== true) await nextFrame();
      const disjoint = gl.getParameter(timer.GPU_DISJOINT_EXT) === true;
      const nanoseconds = gl.getQueryParameter(query, gl.QUERY_RESULT) as number;
      return disjoint ? undefined : nanoseconds / 1e6;
    },
    capture: async (fixture, target) => {
      const pixels = new Uint8Array(IMAGE_WIDTH * IMAGE_HEIGHT * 4);
      renderer.setRenderTarget(target);
      renderer.render(fixture.scene, fixture.camera);
      renderer.readRenderTargetPixels(target, 0, 0, IMAGE_WIDTH, IMAGE_HEIGHT, pixels);
      renderer.setRenderTarget(null);
      return Promise.resolve(pixels);
    },
    gpuName: async () => Promise.resolve(rendererName(gl)),
    dispose: async () => {
      if (query !== null) gl.deleteQuery(query);
      await library.uninstallInstancedRenderer();
      renderer.dispose();
      renderer.forceContextLoss();
    }
  };
}

/** Pixels of the fixture at animation time 0.5, rendered into a small target; restores the animation time. */
async function captureImage(driver: Driver, fixture: Fixture, target: WebGLRenderTarget): Promise<{ image: string; coverage: number }> {
  const time = fixture.mesh.animationTime;

  if (fixture.animated) fixture.mesh.animationTime = 0.5;
  const pixels = await driver.capture(fixture, target);
  if (fixture.animated) fixture.mesh.animationTime = time;

  let coverage = 0;
  let binary = '';

  for (let i = 0; i < pixels.length; i += 4) if (pixels[i] > 10 || pixels[i + 1] > 10 || pixels[i + 2] > 10) coverage++;
  for (let i = 0; i < pixels.length; i++) binary += String.fromCharCode(pixels[i]);
  return { image: btoa(binary), coverage };
}

async function runShading(options: ShadingOptions): Promise<ShadingReport> {
  const root = options.sourceRoot === '.' ? '' : `/${options.sourceRoot}`;
  const library = await import(/* @vite-ignore */ `${root}/src/index.ts`) as LibraryModule;
  const errors: string[] = [];
  const target = new WebGLRenderTarget(IMAGE_WIDTH, IMAGE_HEIGHT);
  const driver = options.backend === 'webgl' ? await createClassicDriver(library, options, errors) : await createNodeDriver(library, options, errors);

  try {
    if (driver.backend !== options.backend) throw new Error(`Requested ${options.backend}, running ${driver.backend}`);

    for (const name of options.cases) if (!CASES.includes(name)) throw new Error(`Unknown case ${name}; cases are ${CASES.join(', ')}`);
    const fixtures = (options.cases.length > 0 ? options.cases : CASES).map((name) => createFixture(library, name, options));
    const samples = fixtures.map(() => ({ gpu: [] as number[], frame: [] as number[] }));
    const step = async (fixture: Fixture, gpu: number[] | null, frame: number[] | null): Promise<void> => {
      await nextFrame();
      if (fixture.animated) fixture.mesh.animationTime += DELTA;
      const start = performance.now();
      driver.render(fixture);
      await driver.finish();
      const frameTime = performance.now() - start;
      const gpuTime = await driver.gpuTime();
      if (gpu === null || frame === null) return;
      if (gpuTime !== undefined) gpu.push(gpuTime);
      frame.push(frameTime);
    };

    for (let c = 0; c < fixtures.length; c++) for (let i = 0; i < options.warmup; i++) await step(fixtures[c], null, null);

    for (let sample = 0; sample < options.samples; sample++) {
      for (let k = 0; k < fixtures.length; k++) {
        const c = (k + sample) % fixtures.length;
        const gpu: number[] = [];
        const frame: number[] = [];

        for (let i = 0; i < 2; i++) await step(fixtures[c], null, null);
        for (let i = 0; i < options.frames; i++) await step(fixtures[c], gpu, frame);
        if (gpu.length === 0) errors.push(`No GPU timestamps for ${fixtures[c].name}`);
        else samples[c].gpu.push(median(gpu));
        samples[c].frame.push(median(frame));
      }
    }

    const cases: ShadingCase[] = [];

    for (let c = 0; c < fixtures.length; c++) {
      const captured = await captureImage(driver, fixtures[c], target);

      if (captured.coverage === 0) errors.push(`Nothing drawn in ${fixtures[c].name}`);
      cases.push({ name: fixtures[c].name, gpu: range(samples[c].gpu.length > 0 ? samples[c].gpu : [0]), frame: range(samples[c].frame), vertices: fixtures[c].vertices, ...captured });
    }

    return { userAgent: navigator.userAgent, backend: driver.backend, gpu: await driver.gpuName(), errors, imageWidth: IMAGE_WIDTH, imageHeight: IMAGE_HEIGHT, cases };
  } finally {
    target.dispose();
    await driver.dispose();
  }
}

Reflect.set(window, 'runShading', runShading);
