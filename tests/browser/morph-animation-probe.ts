import type { AnimationActionLoopStyles, BufferGeometry, Material } from 'three';
import {
  AmbientLight, AnimationClip, Bone, BoxGeometry, DirectionalLight, DoubleSide, Float32BufferAttribute, FloatType, Group, LoopOnce, LoopPingPong, LoopRepeat, Matrix4,
  Mesh, MeshBasicMaterial, MeshDepthMaterial, MeshLambertMaterial, MeshMatcapMaterial, MeshNormalMaterial, MeshPhongMaterial, MeshPhysicalMaterial,
  MeshStandardMaterial, MeshToonMaterial, NumberKeyframeTrack, Object3D, OrthographicCamera, PerspectiveCamera, PlaneGeometry, PointLight, Scene, ShaderChunk,
  Skeleton, SkinnedMesh, SpotLight, Uint16BufferAttribute, Vector3, WebGLRenderTarget
} from 'three';
import { MeshBasicNodeMaterial, WebGPURenderer } from 'three/webgpu';
import { mrt, output, positionLocal, vec3, velocity } from 'three/tsl';
import { InstancedMesh2, MorphAnimationBake, instancedUniform, prepareInstancedRenderer, uninstallInstancedRenderer } from '../../src/index.js';
import { SOURCE_NAME, lerp, mixerWeights } from '../helpers/morphAnimation.js';
import { Resources, camera2D, covered, mismatches, sceneOf, shaderError, withHarness } from './skinning-probe.js';
import type { ComparisonResult, SkinBackend } from './skinning-probe.js';

export type MorphAnimationBackend = SkinBackend;

/** Frames per second of every bake: frames at multiples of 0.25 s, so probe times and interpolation weights are dyadic. */
const FPS = 4;
const X = [-1.25, 0, 1.25];
const CAPTURED = [0.5, 0.75];

/** Whole-array track over 1 s, as glTF exports morph weights. Every key and every value at a multiple of 0.125 s is dyadic. */
const WAVE = new AnimationClip('wave', 1, [new NumberKeyframeTrack(`${SOURCE_NAME}.morphTargetInfluences`, [0, 0.5, 1], [0, 0, 1, 0.5, 0.5, 1])]);
/** Tracks per named target over 1 s. */
const SWELL = new AnimationClip('swell', 1, [
  new NumberKeyframeTrack(`${SOURCE_NAME}.morphTargetInfluences[lean]`, [0, 1], [1, 0]),
  new NumberKeyframeTrack(`${SOURCE_NAME}.morphTargetInfluences[widen]`, [0, 0.5, 1], [0, 1, 0.5])
]);
/** Leans the top 4 units: far outside the bounds computed from the targets. */
const REACH = new AnimationClip('reach', 1, [new NumberKeyframeTrack(`${SOURCE_NAME}.morphTargetInfluences`, [0, 1], [0, 0, 4, -0.5])]);
const CLIPS = [WAVE, SWELL];
const TARGET_NAMES = ['lean', 'widen', 'tilt'];

interface StripOptions {
  relative?: boolean;
  targets?: number;
  width?: number;
  normals?: boolean;
  colors?: boolean;
  segments?: number;
}

/** Bakes created by a probe, disposed with its resources; meshes also release their weight storage. */
class MorphResources extends Resources {
  private readonly _morphed: InstancedMesh2[] = [];
  private readonly _bakes: MorphAnimationBake[] = [];

  public override mesh(mesh: InstancedMesh2): InstancedMesh2 {
    this._morphed.push(mesh);
    return super.mesh(mesh);
  }

  public bake(bake: MorphAnimationBake): MorphAnimationBake {
    this._bakes.push(bake);
    return bake;
  }

  public override dispose(): void {
    for (const mesh of this._morphed) mesh._morphBuffer?.adapter.dispose();
    for (const bake of this._bakes) bake.dispose();
    super.dispose();
  }
}

/**
 * Strip along y (from -1 to 1) whose vertices and targets are dyadic, so morphed positions are exact in float32 and half float:
 * target 0 leans the top right by 0.25 · (y + 1), target 1 doubles the width, target 2 leans the top left. Normal targets
 * rotate the side normals about y; color targets raise one channel.
 */
function strip(resources: MorphResources, { relative = true, targets = 2, width = 0.25, normals = false, colors = false, segments = 8 }: StripOptions = {}): BoxGeometry {
  const geometry = resources.add(new BoxGeometry(width, 2, width, 1, segments, 1));
  const position = geometry.getAttribute('position');
  const normal = geometry.getAttribute('normal');
  const count = position.count;
  if (colors) {
    const base = new Float32Array(count * 4).fill(0.25);
    for (let i = 3; i < base.length; i += 4) base[i] = 1;
    geometry.setAttribute('color', new Float32BufferAttribute(base, 4));
  }
  const positionTargets: Float32BufferAttribute[] = [];
  const normalTargets: Float32BufferAttribute[] = [];
  const colorTargets: Float32BufferAttribute[] = [];
  for (let t = 0; t < targets; t++) {
    const positions = new Float32Array(count * 3);
    const normalData = new Float32Array(count * 3);
    const colorData = new Float32Array(count * 4);
    const angle = (t + 1) * 0.5;
    for (let i = 0; i < count; i++) {
      const x = position.getX(i);
      const y = position.getY(i);
      const dx = t === 1 ? x : (t === 0 ? 0.25 : -0.25) * (y + 1);
      positions[i * 3] = relative ? dx : x + dx;
      positions[i * 3 + 1] = relative ? 0 : y;
      positions[i * 3 + 2] = relative ? 0 : position.getZ(i);
      const nx = normal.getX(i);
      const nz = normal.getZ(i);
      const rx = nx * Math.cos(angle) + nz * Math.sin(angle);
      const rz = -nx * Math.sin(angle) + nz * Math.cos(angle);
      normalData[i * 3] = relative ? rx - nx : rx;
      normalData[i * 3 + 1] = relative ? 0 : normal.getY(i);
      normalData[i * 3 + 2] = relative ? rz - nz : rz;
      if (!relative) colorData.fill(0.25, i * 4, i * 4 + 3);
      colorData[i * 4 + (t % 3)] = relative ? 0.5 : 0.75;
      colorData[i * 4 + 3] = relative ? 0 : 1;
    }
    positionTargets.push(named(new Float32BufferAttribute(positions, 3), t));
    normalTargets.push(named(new Float32BufferAttribute(normalData, 3), t));
    colorTargets.push(named(new Float32BufferAttribute(colorData, 4), t));
  }
  geometry.morphAttributes.position = positionTargets;
  if (normals) geometry.morphAttributes.normal = normalTargets;
  if (colors) geometry.morphAttributes.color = colorTargets;
  geometry.morphTargetsRelative = relative;
  return geometry;
}

function named(attribute: Float32BufferAttribute, target: number): Float32BufferAttribute {
  attribute.name = TARGET_NAMES[target];
  return attribute;
}

/** Bake of `clips` at `FPS`, sampled from a mesh of `geometry`. */
function createBake(resources: MorphResources, geometry: BufferGeometry, clips: readonly AnimationClip[], precision: 'full' | 'half' = 'full'): MorphAnimationBake {
  const sampled = new Mesh(geometry);
  sampled.name = SOURCE_NAME;
  const bake = resources.bake(new MorphAnimationBake(sampled, { precision }));
  for (const clip of clips) bake.addClip(clip, FPS);
  return bake;
}

function source(weights: readonly number[]): Mesh {
  const result = new Mesh();
  result.morphTargetInfluences = weights.slice();
  return result;
}

/** Baked weights of `clip` at clip time `time` (loop already applied): the two nearest frames at `FPS`, interpolated. */
function bakedWeights(clip: AnimationClip, time: number, geometry: BufferGeometry): number[] {
  const position = time * FPS;
  const last = Math.round(clip.duration * FPS);
  const first = Math.min(Math.floor(position), last - 1);
  const weight = position - first;
  const a = mixerWeights(clip, first / FPS, geometry);
  return weight === 0 ? a : lerp(a, mixerWeights(clip, (first + 1) / FPS, geometry), weight);
}

/** Weights of the frame nearest to clip time `time`, as nearest-frame playback reads it: `min(floor(position + 0.5), last)`. */
function nearestWeights(clip: AnimationClip, time: number, geometry: BufferGeometry): number[] {
  const frame = Math.min(Math.floor(time * FPS + 0.5), Math.round(clip.duration * FPS));
  return mixerWeights(clip, frame / FPS, geometry);
}

/** Ordinary reference of one instance: `matrixWorld = mesh.matrixWorld · instanceMatrix`, weights sized to the geometry's targets. */
function reference(mesh: InstancedMesh2, id: number, weights: readonly number[], geometry: BufferGeometry = mesh.geometry, material: Material | Material[] = mesh.material): Mesh {
  mesh.updateWorldMatrix(true, false);
  const ordinary = new Mesh(geometry, material);
  const count = (geometry.morphAttributes.position ?? []).length;
  ordinary.morphTargetInfluences = Array.from({ length: count }, (_, i) => weights[i] ?? 0);
  ordinary.matrixAutoUpdate = false;
  ordinary.matrix.multiplyMatrices(mesh.matrixWorld, mesh.getMatrixAt(id, new Matrix4()));
  ordinary.matrixWorld.copy(ordinary.matrix);
  ordinary.frustumCulled = false;
  ordinary.castShadow = mesh.castShadow;
  return ordinary;
}

/** The stock morph chunks the classic injection replaces or extends, concatenated. */
function morphChunks(): string {
  const chunks = ShaderChunk as Record<string, string>;
  return ['morphinstance_vertex', 'morphtarget_pars_vertex', 'morphtarget_vertex', 'morphnormal_vertex', 'morphcolor_vertex'].map((name) => chunks[name]).join('\n');
}

interface Play { clip: number; time: number; speed: number; loop: AnimationActionLoopStyles }

const PLAYS: Play[] = [
  { clip: 0, time: 0.25, speed: 1, loop: LoopRepeat },
  { clip: 1, time: 0.5, speed: -1, loop: LoopPingPong },
  { clip: 0, time: 0, speed: 2, loop: LoopOnce }
];

/** Clip time of a play at `elapsed` seconds after its start, after the loop style (every clip lasts 1 s). */
function clipTime(play: Play, elapsed: number): number {
  const time = play.time + elapsed * play.speed;
  if (play.loop === LoopOnce) return Math.min(Math.max(time, 0), 1);
  if (play.loop === LoopRepeat) return ((time % 1) + 1) % 1;
  const phase = ((time % 2) + 2) % 2;
  return 1 - Math.abs(phase - 1);
}

/**
 * Crossfade level 2 on instances `ids`, from clock 1: 0 fades WAVE → SWELL and, at 1.25, back to WAVE (two clips, three rows);
 * 1 fades from `captured` weights to SWELL and, at 1.25, back to them; 2 interrupts twice, at 1.125 and at 1.25, when both fades
 * run (the inner weight is 0.5, so SWELL, the previous clip, stays).
 */
function nestedPlays(mesh: InstancedMesh2, ids: readonly number[], captured: readonly number[]): void {
  if (ids.includes(1)) mesh.setMorphAt(1, source(captured));
  mesh.animationTime = 1;
  const at = (id: number, play: () => void): void => {
    if (ids.includes(id)) play();
  };
  at(0, () => {
    mesh.playAnimationAt(0, 0, 0, 1, LoopRepeat);
    mesh.playAnimationAt(0, 1, 0.25, 1, LoopOnce, 0.5);
  });
  at(1, () => {
    mesh.playAnimationAt(1, 1, 0.5, 1, LoopOnce, 0.5);
  });
  at(2, () => {
    mesh.playAnimationAt(2, 0, 0, 1, LoopRepeat);
    mesh.playAnimationAt(2, 1, 0, 1, LoopOnce, 0.5);
  });
  mesh.animationTime = 1.125;
  at(2, () => {
    mesh.playAnimationAt(2, 0, 0.25, 1, LoopOnce, 0.5);
  });
  mesh.animationTime = 1.25;
  at(0, () => {
    mesh.playAnimationAt(0, 0, 0.5, 1, LoopOnce, 0.5);
  });
  at(1, () => {
    mesh.stopAnimationAt(1, 0.5);
  });
  at(2, () => {
    mesh.playAnimationAt(2, 1, 0.75, 1, LoopOnce, 0.5);
  });
}

/** Weights of instance `id` of `nestedPlays` at `time`: `current · wo + (1 - wo) · (previous · wi + oldest · (1 - wi))`. */
function nestedWeights(id: number, time: number, geometry: BufferGeometry, captured: readonly number[], nearest = false): number[] {
  const ramp = (start: number): number => Math.min(Math.max((time - start) / 0.5, 0), 1);
  const weights = (clip: AnimationClip, at: number): number[] => (nearest ? nearestWeights : bakedWeights)(clip, Math.min(at, clip.duration), geometry);
  const kept = captured.slice();
  if (id === 0) return lerp(lerp(weights(WAVE, time - 1), weights(SWELL, 0.25 + time - 1), ramp(1)), weights(WAVE, 0.5 + time - 1.25), ramp(1.25));
  if (id === 1) return lerp(lerp(kept, weights(SWELL, 0.5 + time - 1), ramp(1)), kept, ramp(1.25));
  return lerp(lerp(weights(SWELL, time - 1), weights(WAVE, 0.25 + time - 1.125), ramp(1.125)), weights(SWELL, 0.75 + time - 1.25), ramp(1.25));
}

export interface MorphAnimationResult extends ComparisonResult {
  /** Uploads of the playback records after the first frame ('clock'). */
  recordUploads: number;
  /** `ShaderChunk` morph chunks and the shared material defines unchanged after rendering ('scene'). */
  untouched: boolean;
}

export type MorphAnimationVariant = 'frames' | 'interpolated' | 'absolute' | 'nearest' | 'half' | 'mixed' | 'stopped' | 'crossfade' | 'nested' | 'nested-absolute'
  | 'blend' | 'clock' | 'growth' | 'lod' | 'shared' | 'clips' | 'disposed' | 'retargeted' | 'callback' | 'bounds' | 'scene' | 'skinned';

/** Variants that build their own meshes; the others go through {@link playedCase}. */
const ownMeshCases: Partial<Record<MorphAnimationVariant, (test: MorphCase) => Promise<void>>> = {
  shared: sharedCase, lod: lodCase, scene: sceneCase, skinned: skinnedCase, bounds: boundsCase
};

/** Played variants with their own steps; the others go through {@link timedCase}. */
const playedCases: Partial<Record<MorphAnimationVariant, (test: PlayedCase) => Promise<void>>> = {
  growth: growthCase, mixed: mixedCase, stopped: mixedCase, callback: callbackCase, clips: changedBakeCase, disposed: changedBakeCase,
  retargeted: changedBakeCase, blend: blendCase, crossfade: crossFadeCase, nested: nestedCase, 'nested-absolute': nestedCase
};

/**
 * Baked morph instances compared with ordinary meshes whose influences come from an independent mixer.
 * 'frames': transformed parent, three plays (repeat, ping-pong backwards, once at double speed) at exact frames, at two clock
 * values. 'interpolated': clock values halfway between frames, across the repeat wrap. 'absolute': absolute targets, halfway.
 * 'nearest': `interpolateFrames = false` halfway between frames shows the nearest frame. 'half': a half-float bake (dyadic
 * values are exact halves) at frames and halfway. 'mixed': baked, captured and zero weights in one draw. 'stopped': without
 * weight storage, a stopped instance shows the base geometry. 'crossfade': a fade between clips, a fade to captured weights and a
 * plain play, halfway and after. 'nested', 'nested-absolute': crossfade level 2 (`nestedPlays`, captured weights as one row) with
 * relative and absolute targets, between frames, then with nearest frames. 'blend': held blends, then a weight change. 'clock': advancing `animationTime` only moves the
 * shapes and uploads no record. 'growth': records kept across texture rows and storage chunks, new play on a new ID. 'lod':
 * distance levels with their own geometry, one more target and another width. 'shared': three meshes, two sharing bake and
 * geometry, one with another geometry. 'clips': a clip added after the first draw. 'disposed': a disposed bake drawn again.
 * 'retargeted': the targets are replaced after the first frame (material updated). 'callback': plays written in onFrustumEnter
 * reach the same draw. 'bounds': an instance outside the view whose clip leans into it is drawn. 'scene': an ordinary morphed Mesh
 * and a captured-weight InstancedMesh2 share the material with the baked one. 'skinned': morph bake with captured bone poses,
 * compared with SkinnedMesh.
 */
export async function morphAnimationProbe(kind: MorphAnimationBackend, variant: MorphAnimationVariant): Promise<MorphAnimationResult> {
  return withHarness(kind, false, async (harness) => {
    const resources = new MorphResources();
    try {
      const result: MorphAnimationResult = { backend: harness.backend, mismatches: [], coverage: [], recordUploads: 0, untouched: true };
      const camera = variant === 'lod' ? lodCamera() : camera2D();
      const compare = async (scene: Scene, expected: Scene): Promise<void> => {
        const actual = await harness.render(scene, camera);
        const pixels = await harness.render(expected, camera);
        result.mismatches.push(mismatches(actual, pixels));
        result.coverage.push(covered(pixels));
      };
      const material = resources.add(new MeshBasicMaterial({ color: 0xffffff }));
      const geometry = strip(resources, { relative: variant !== 'absolute' && variant !== 'nested-absolute' });
      const bake = createBake(resources, geometry, CLIPS, variant === 'half' ? 'half' : 'full');
      const test: MorphCase = { variant, resources, result, material, geometry, bake, compare };

      await (ownMeshCases[variant] ?? playedCase)(test);
      return result;
    } finally {
      resources.dispose();
    }
  });
}

/** One run of {@link morphAnimationProbe}: `compare` renders a scene and its expected scene and records the result. */
interface MorphCase {
  readonly variant: MorphAnimationVariant;
  readonly resources: MorphResources;
  readonly result: MorphAnimationResult;
  readonly material: MeshBasicMaterial;
  readonly geometry: BoxGeometry;
  readonly bake: MorphAnimationBake;
  readonly compare: (scene: Scene, expected: Scene) => Promise<void>;
}

/** A variant played by one mesh under a transformed parent (untransformed for 'growth'); `references` places one weight set per ID. */
interface PlayedCase extends MorphCase {
  readonly mesh: InstancedMesh2;
  readonly scene: Scene;
  readonly references: (...weights: number[][]) => Scene;
}

function lodCamera(): PerspectiveCamera {
  const camera = new PerspectiveCamera(60, 1, 0.1, 50);
  camera.position.set(0, 0, 4);
  camera.updateMatrixWorld();
  return camera;
}

async function sharedCase({ resources, material, geometry, bake, compare }: MorphCase): Promise<void> {
  const wide = strip(resources, { width: 0.5 });
  const red = resources.add(new MeshBasicMaterial({ color: 0xff0000 }));
  const meshes = [geometry, geometry, wide].map((shape, index) => {
    const mesh = resources.mesh(new InstancedMesh2(shape, index === 2 ? red : material, { capacity: 1 }));
    mesh.addInstances(1, (instance) => instance.position.x = X[index]);
    mesh.setAnimationBake(bake);
    mesh.playAnimationAt(0, index % 2, 0.25 * (index + 1), 1, LoopOnce);
    return mesh;
  });
  await compare(sceneOf(...meshes), sceneOf(...meshes.map((mesh, index) => reference(mesh, 0, mixerWeights(CLIPS[index % 2], 0.25 * (index + 1), geometry)))));
}

async function lodCase({ resources, geometry, bake, compare }: MorphCase): Promise<void> {
  const red = resources.add(new MeshBasicMaterial({ color: 0xff0000 }));
  const green = resources.add(new MeshBasicMaterial({ color: 0x00ff00 }));
  const levelGeometry = strip(resources, { width: 0.5, targets: 3 });
  const mesh = resources.mesh(new InstancedMesh2(geometry, red, { capacity: 3 }));
  mesh.addInstances(2, (instance, id) => instance.position.set(id === 0 ? -0.75 : 3, 0, id === 0 ? 0 : -8));
  mesh.addLOD(levelGeometry, green, 6);
  mesh.setAnimationBake(bake);
  mesh.playAnimationAt(0, 0, 0.75, 1, LoopOnce);
  mesh.playAnimationAt(1, 1, 0.25, 1, LoopOnce);
  const expected = (): Scene => sceneOf(reference(mesh, 0, mixerWeights(WAVE, 0.75, geometry), geometry, red), reference(mesh, 1, mixerWeights(SWELL, 0.25, geometry), levelGeometry, green));
  await compare(sceneOf(mesh), expected());
  await compare(sceneOf(mesh), expected());
}

async function sceneCase({ resources, result, material, geometry, bake, compare }: MorphCase): Promise<void> {
  const definesBefore = JSON.stringify(material.defines ?? null);
  const chunksBefore = morphChunks();
  const baked = resources.mesh(new InstancedMesh2(geometry, material, { capacity: 1 }));
  baked.addInstances(1, (instance) => instance.position.x = X[0]);
  baked.setAnimationBake(bake);
  baked.playAnimationAt(0, 0, 0.75, 1, LoopOnce);
  const captured = resources.mesh(new InstancedMesh2(geometry, material, { capacity: 1 }));
  captured.addInstances(1, (instance) => instance.position.x = X[1]);
  captured.setMorphAt(0, source(CAPTURED));
  const ordinary = (): Mesh => {
    const mesh = new Mesh(geometry, material);
    mesh.morphTargetInfluences = [1, 0.25];
    mesh.position.x = X[2];
    return mesh;
  };
  const expected = (): Scene => sceneOf(reference(baked, 0, mixerWeights(WAVE, 0.75, geometry)), reference(captured, 0, CAPTURED), ordinary());
  await compare(sceneOf(baked, captured, ordinary()), expected());
  await compare(sceneOf(ordinary(), captured, baked), expected());
  result.untouched = JSON.stringify(material.defines ?? null) === definesBefore && morphChunks() === chunksBefore;
}

function boneChain(): Bone[] {
  const bones = [new Bone(), new Bone()];
  bones[0].position.y = -1;
  bones[1].position.y = 1;
  bones[0].add(bones[1]);
  bones[0].updateMatrixWorld(true);
  return bones;
}

async function skinnedCase({ resources, material, compare }: MorphCase): Promise<void> {
  const skinned = strip(resources);
  const position = skinned.getAttribute('position');
  const indices = new Uint16Array(position.count * 4);
  const weights = new Float32Array(position.count * 4);
  for (let i = 0; i < position.count; i++) {
    indices[i * 4] = position.getY(i) > 0 ? 1 : 0;
    weights[i * 4] = 1;
  }
  skinned.setAttribute('skinIndex', new Uint16BufferAttribute(indices, 4));
  skinned.setAttribute('skinWeight', new Float32BufferAttribute(weights, 4));
  const bones = boneChain();
  const mesh = resources.mesh(new InstancedMesh2(skinned, material, { capacity: 3 }));
  mesh.addInstances(3, (instance, id) => instance.position.x = X[id]);
  mesh.initSkeleton(new Skeleton(bones));
  const angles = [0.4, -0.6, 0.9];
  for (let id = 0; id < 3; id++) {
    bones[1].rotation.z = angles[id];
    bones[0].updateMatrixWorld(true);
    mesh.expandSkinBoundingBox();
    mesh.setBonesAt(id);
  }
  const skinnedBake = createBake(resources, skinned, CLIPS);
  mesh.setAnimationBake(skinnedBake);
  for (let id = 0; id < 3; id++) mesh.playAnimationAt(id, id % 2, 0.25 * (id + 1), 1, LoopOnce);
  mesh.updateMatrixWorld();
  const references: Object3D[] = [];
  for (let id = 0; id < 3; id++) {
    const rig = boneChain();
    const skinnedReference = new SkinnedMesh(skinned, material);
    skinnedReference.bind(new Skeleton(rig), mesh.bindMatrix);
    rig[1].rotation.z = angles[id];
    rig[0].updateMatrixWorld(true);
    skinnedReference.morphTargetInfluences = mixerWeights(CLIPS[id % 2], 0.25 * (id + 1), skinned);
    skinnedReference.position.x = X[id];
    skinnedReference.frustumCulled = false;
    skinnedReference.add(rig[0]);
    references.push(skinnedReference);
  }
  await compare(sceneOf(mesh), sceneOf(...references));
}

async function boundsCase({ resources, material, geometry, compare }: MorphCase): Promise<void> {
  const reach = createBake(resources, geometry, [REACH]);
  const mesh = resources.mesh(new InstancedMesh2(geometry, material, { capacity: 2 }));
  mesh.addInstances(2, (instance, id) => instance.position.x = id === 0 ? -4.5 : 0);
  mesh.setAnimationBake(reach);
  mesh.playAnimationAt(0, 0, 1, 1, LoopOnce);
  await compare(sceneOf(mesh), sceneOf(reference(mesh, 0, mixerWeights(REACH, 1, geometry)), reference(mesh, 1, [0, 0])));
}

function crossFadeLevel(variant: MorphAnimationVariant): 0 | 1 | 2 {
  if (variant === 'nested' || variant === 'nested-absolute') return 2;
  return variant === 'crossfade' || variant === 'blend' ? 1 : 0;
}

async function playedCase(test: MorphCase): Promise<void> {
  const { variant, resources, material, geometry, bake } = test;
  const grown = variant === 'growth';
  const parent = new Group();
  if (!grown) {
    parent.position.set(0.1, -0.2, 0);
    parent.rotation.z = 0.15;
    parent.scale.set(0.9, 1.1, 1);
  }
  const mesh = resources.mesh(new InstancedMesh2(geometry, material, { capacity: grown ? 1 : 3 }));
  parent.add(mesh);
  mesh.addInstances(grown ? 1 : 3, (instance, id) => instance.position.set(X[id], 0, 0));
  mesh.setAnimationBake(bake, crossFadeLevel(variant));
  parent.updateMatrixWorld(true);
  const references = (...weights: number[][]): Scene => sceneOf(...weights.map((value, id) => reference(mesh, id, value)));
  const played: PlayedCase = { ...test, mesh, scene: sceneOf(parent), references };

  await (playedCases[variant] ?? timedCase)(played);
}

async function growthCase({ geometry, compare, mesh, scene, references }: PlayedCase): Promise<void> {
  mesh.playAnimationAt(0, 0, 0.5, 1, LoopOnce);
  for (const capacity of [2, 3, 17, 65]) {
    mesh.resizeCapacity(capacity);
    await compare(scene, references(mixerWeights(WAVE, 0.5, geometry)));
  }
  mesh.addInstances(69, (instance, id) => instance.position.set(id === 69 ? X[2] : 20, 0, 0));
  mesh.playAnimationAt(69, 1, 0.75, 1, LoopOnce);
  await compare(scene, sceneOf(reference(mesh, 0, mixerWeights(WAVE, 0.5, geometry)), reference(mesh, 69, mixerWeights(SWELL, 0.75, geometry))));
}

async function mixedCase({ variant, geometry, compare, mesh, scene, references }: PlayedCase): Promise<void> {
  mesh.playAnimationAt(0, 1, 0.5, 1, LoopOnce);
  if (variant === 'mixed') mesh.setMorphAt(1, source(CAPTURED));
  await compare(scene, references(mixerWeights(SWELL, 0.5, geometry), variant === 'mixed' ? CAPTURED : [0, 0], [0, 0]));
}

async function callbackCase({ geometry, compare, mesh, scene, references }: PlayedCase): Promise<void> {
  mesh.onFrustumEnter = (id): boolean => {
    mesh.playAnimationAt(id, id % 2, 0.25 * (id + 1), 1, LoopOnce);
    return true;
  };
  await compare(scene, references(...[0, 1, 2].map((id) => mixerWeights(CLIPS[id % 2], 0.25 * (id + 1), geometry))));
}

async function changedBakeCase({ variant, resources, material, geometry, bake, compare, mesh, scene, references }: PlayedCase): Promise<void> {
  for (let id = 0; id < 3; id++) mesh.playAnimationAt(id, id % 2, 0.25 * (id + 1), 1, LoopOnce);
  const expected = (shape: BufferGeometry = geometry): Scene => references(...[0, 1, 2].map((id) => mixerWeights(CLIPS[id % 2], 0.25 * (id + 1), shape)));
  await compare(scene, expected());
  if (variant === 'clips') {
    const reach = bake.addClip(REACH, FPS);
    mesh.playAnimationAt(1, reach, 0.75, 1, LoopOnce);
    await compare(scene, references(mixerWeights(WAVE, 0.25, geometry), mixerWeights(REACH, 0.75, geometry), mixerWeights(WAVE, 0.75, geometry)));
  } else if (variant === 'disposed') {
    bake.dispose();
    await compare(scene, expected());
  } else {
    const wider = strip(resources, { width: 0.5, targets: 3 });
    geometry.morphAttributes.position = wider.morphAttributes.position;
    material.needsUpdate = true;
    await compare(scene, expected());
  }
}

async function blendCase({ geometry, compare, mesh, scene, references }: PlayedCase): Promise<void> {
  mesh.playAnimationAt(0, 0, 0.25, 1, LoopOnce);
  mesh.blendAnimationAt(0, 1, 0.5, 0.5, 1, LoopOnce);
  mesh.playAnimationAt(1, 1, 0.75, 1, LoopOnce);
  mesh.blendAnimationAt(1, 0, 0.25, 0.5, 1, LoopOnce);
  mesh.setMorphAt(2, source(CAPTURED));
  mesh.blendAnimationAt(2, 1, 0.5, 0.75, 1, LoopOnce);
  const blended = (weight: number): Scene => references(
    lerp(mixerWeights(WAVE, 0.25, geometry), mixerWeights(SWELL, 0.5, geometry), 0.5),
    lerp(mixerWeights(SWELL, 0.75, geometry), mixerWeights(WAVE, 0.5, geometry), weight),
    lerp(CAPTURED, mixerWeights(SWELL, 0.75, geometry), 0.5)
  );
  await compare(scene, blended(0.25));
  mesh.setAnimationBlendWeightAt(1, 0.75);
  await compare(scene, blended(0.75));
}

async function crossFadeCase({ geometry, compare, mesh, scene, references }: PlayedCase): Promise<void> {
  mesh.setMorphAt(1, source(CAPTURED));
  mesh.animationTime = 1;
  mesh.playAnimationAt(0, 0, 0, 1, LoopRepeat);
  mesh.playAnimationAt(0, 1, 0.25, 1, LoopOnce, 0.5);
  mesh.playAnimationAt(1, 0, 0.5, 1, LoopOnce);
  mesh.stopAnimationAt(1, 0.5);
  mesh.playAnimationAt(2, 1, 0.75, 1, LoopOnce);
  mesh.animationTime = 1.25;
  await compare(scene, references(
    lerp(mixerWeights(WAVE, 0.25, geometry), mixerWeights(SWELL, 0.5, geometry), 0.5),
    lerp(mixerWeights(WAVE, 0.75, geometry), CAPTURED, 0.5),
    mixerWeights(SWELL, 1, geometry)
  ));
  mesh.animationTime = 1.625;
  await compare(scene, references(bakedWeights(SWELL, 0.875, geometry), CAPTURED, mixerWeights(SWELL, 1, geometry)));
}

async function nestedCase({ geometry, compare, mesh, scene, references }: PlayedCase): Promise<void> {
  nestedPlays(mesh, [0, 1, 2], CAPTURED);
  mesh.animationTime = 1.375;
  await compare(scene, references(...[0, 1, 2].map((id) => nestedWeights(id, 1.375, geometry, CAPTURED))));
  mesh.interpolateFrames = false;
  mesh.animationTime = 1.4375;
  await compare(scene, references(...[0, 1, 2].map((id) => nestedWeights(id, 1.4375, geometry, CAPTURED, true))));
}

/** Clock values after the plays start: halfway between frames, or at frames (the second one a frame for 'half'). */
function sampleTimes(variant: MorphAnimationVariant): number[] {
  if (variant === 'interpolated' || variant === 'absolute' || variant === 'nearest') return [0.125, 0.875];
  return variant === 'half' ? [0, 0.125] : [0, 0.25];
}

/** Plays of {@link PLAYS} at two clock values; 'clock' then advances only the clock and counts record uploads. */
async function timedCase({ variant, result, geometry, compare, mesh, scene, references }: PlayedCase): Promise<void> {
  if (variant === 'nearest') mesh.interpolateFrames = false;
  mesh.animationTime = 2;
  for (let id = 0; id < 3; id++) mesh.playAnimationAt(id, PLAYS[id].clip, PLAYS[id].time, PLAYS[id].speed, PLAYS[id].loop);
  const weightsAt = variant === 'nearest' ? nearestWeights : bakedWeights;
  const expected = (elapsed: number): Scene => references(...PLAYS.map((play) => weightsAt(CLIPS[play.clip], clipTime(play, elapsed), geometry)));
  const times = sampleTimes(variant);
  for (const elapsed of times) {
    mesh.animationTime = 2 + elapsed;
    await compare(scene, expected(elapsed));
    if (variant === 'clock' && elapsed === times[0]) {
      const records = mesh._animationBuffer;
      const uploaded = records === null ? -1 : records.uploadedVersion;
      mesh.animationTime = 2.5;
      await compare(scene, expected(0.5));
      result.recordUploads = records === null || records.uploadedVersion !== uploaded ? 1 : 0;
      return;
    }
  }
}

/**
 * Lit normals of baked instances with normal targets. Tolerance 2/255 per channel, as for morph weights: normals reach the light
 * through different float32 chains. With `captured`, a third instance shows captured weights in the same draw, so the mesh stores
 * weights while the others play; `relative` selects relative or absolute targets.
 */
export async function morphAnimationNormalsProbe(kind: MorphAnimationBackend, captured = false, relative = true, nested = false): Promise<ComparisonResult> {
  return withHarness(kind, false, async (harness) => {
    const resources = new MorphResources();
    try {
      const geometry = strip(resources, { relative, width: 0.5, normals: true });
      const material = resources.add(new MeshLambertMaterial({ color: 0xffffff }));
      const positions = captured || nested ? X : [-0.75, 0.75];
      const angles = [0.5, -0.4, 0.3];
      const weights = relative ? CAPTURED : [0.25, 0.5];
      const mesh = resources.mesh(new InstancedMesh2(geometry, material, { capacity: positions.length }));
      mesh.addInstances(positions.length, (instance, id) => {
        instance.position.x = positions[id];
        instance.quaternion.setFromAxisAngle(new Vector3(0, 1, 0), angles[id]);
      });
      mesh.setAnimationBake(createBake(resources, geometry, CLIPS), nested ? 2 : 0);
      const light = (): DirectionalLight => {
        const sourceLight = resources.add(new DirectionalLight(0xffffff, 2));
        sourceLight.position.set(0.3, 1, 1);
        return sourceLight;
      };
      if (nested) {
        nestedPlays(mesh, [0, 1, 2], weights);
        mesh.animationTime = 1.375;
        const camera = camera2D();
        const actual = await harness.render(sceneOf(mesh, light()), camera);
        const expected = await harness.render(sceneOf(...[0, 1, 2].map((id) => reference(mesh, id, nestedWeights(id, 1.375, geometry, weights))), light()), camera);
        return { backend: harness.backend, mismatches: [mismatches(actual, expected, 2)], coverage: [covered(expected)] };
      }
      mesh.playAnimationAt(0, 0, 0.5, 1, LoopOnce);
      mesh.playAnimationAt(1, 1, 0.375, 1, LoopOnce);
      if (captured) mesh.setMorphAt(2, source(weights));
      const camera = camera2D();
      const references = [reference(mesh, 0, mixerWeights(WAVE, 0.5, geometry)), reference(mesh, 1, bakedWeights(SWELL, 0.375, geometry))];
      if (captured) references.push(reference(mesh, 2, weights));
      const actual = await harness.render(sceneOf(mesh, light()), camera);
      const expected = await harness.render(sceneOf(...references, light()), camera);
      return { backend: harness.backend, mismatches: [mismatches(actual, expected, 2)], coverage: [covered(expected)] };
    } finally {
      resources.dispose();
    }
  });
}

/**
 * Vertex colors with RGBA color targets (relative and absolute) compared with Mesh references; tolerance 1/255 as for morph weights.
 * With `phong`, a `MeshPhongMaterial` under an ambient light, whose classic vertex shader applies color targets before
 * `morphinstance_vertex`.
 */
export async function morphAnimationColorsProbe(kind: MorphAnimationBackend, relative: boolean, phong = false, nested = false): Promise<ComparisonResult> {
  return withHarness(kind, false, async (harness) => {
    const resources = new MorphResources();
    try {
      const geometry = strip(resources, { relative, width: 0.5, colors: true });
      const material = resources.add(phong ? new MeshPhongMaterial({ vertexColors: true }) : new MeshBasicMaterial({ vertexColors: true }));
      const lights = (): AmbientLight[] => phong ? [new AmbientLight(0xffffff, 3)] : [];
      const mesh = resources.mesh(new InstancedMesh2(geometry, material, { capacity: 3 }));
      mesh.addInstances(3, (instance, id) => instance.position.x = X[id]);
      mesh.setAnimationBake(createBake(resources, geometry, CLIPS), nested ? 2 : 0);
      if (nested) {
        const weights = relative ? CAPTURED : [0.25, 0.5];
        nestedPlays(mesh, [0, 1, 2], weights);
        mesh.animationTime = 1.375;
        const camera = camera2D();
        const actual = await harness.render(sceneOf(mesh, ...lights()), camera);
        const expected = await harness.render(sceneOf(...[0, 1, 2].map((id) => reference(mesh, id, nestedWeights(id, 1.375, geometry, weights))), ...lights()), camera);
        return { backend: harness.backend, mismatches: [mismatches(actual, expected, 1)], coverage: [covered(expected)] };
      }
      mesh.playAnimationAt(0, 0, 0.5, 1, LoopOnce);
      mesh.playAnimationAt(1, 1, 0.375, 1, LoopOnce);
      mesh.setMorphAt(2, source(relative ? CAPTURED : [0.25, 0.5]));
      const camera = camera2D();
      const actual = await harness.render(sceneOf(mesh, ...lights()), camera);
      const expected = await harness.render(sceneOf(
        reference(mesh, 0, mixerWeights(WAVE, 0.5, geometry)), reference(mesh, 1, bakedWeights(SWELL, 0.375, geometry)), reference(mesh, 2, relative ? CAPTURED : [0.25, 0.5]),
        ...lights()
      ), camera);
      return { backend: harness.backend, mismatches: [mismatches(actual, expected, 1)], coverage: [covered(expected)] };
    } finally {
      resources.dispose();
    }
  });
}

/** Mesh materials whose vertex shaders morph in three.js 0.187.0 (`MeshDistanceMaterial` is covered by the point shadow probes). */
export type MorphMaterialName = 'basic' | 'lambert' | 'phong' | 'standard' | 'physical' | 'toon' | 'matcap' | 'normal' | 'depth';

function createMorphMaterial(name: MorphMaterialName): Material {
  switch (name) {
    case 'basic': return new MeshBasicMaterial({ vertexColors: true });
    case 'lambert': return new MeshLambertMaterial({ vertexColors: true });
    case 'phong': return new MeshPhongMaterial({ vertexColors: true, shininess: 20 });
    case 'standard': return new MeshStandardMaterial({ vertexColors: true, roughness: 0.6 });
    case 'physical': return new MeshPhysicalMaterial({ vertexColors: true, roughness: 0.6, clearcoat: 0.5 });
    case 'toon': return new MeshToonMaterial({ vertexColors: true });
    case 'matcap': return new MeshMatcapMaterial({ vertexColors: true });
    case 'normal': return new MeshNormalMaterial();
    case 'depth': return new MeshDepthMaterial();
  }
}

/**
 * A mesh material with position, normal and color targets (vertex colors where the material has them) compared with Mesh
 * references under an ambient and a directional light, instances rotated; tolerance 2/255 as for lit normals. `captured`: three
 * instances with captured weights and no bake; `baked`: two playing instances and one with captured weights.
 */
export async function morphAnimationMaterialProbe(kind: MorphAnimationBackend, name: MorphMaterialName, path: 'captured' | 'baked'): Promise<ComparisonResult> {
  return withHarness(kind, false, async (harness) => {
    const resources = new MorphResources();
    try {
      const geometry = strip(resources, { width: 0.5, normals: true, colors: true });
      const material = resources.add(createMorphMaterial(name));
      const mesh = resources.mesh(new InstancedMesh2(geometry, material, { capacity: 3 }));
      const angles = [0.5, -0.4, 0.3];
      mesh.addInstances(3, (instance, id) => {
        instance.position.x = X[id];
        instance.quaternion.setFromAxisAngle(new Vector3(0, 1, 0), angles[id]);
      });
      const weights = [[0.5, 0.25], [0.25, 0.75], CAPTURED];
      if (path === 'baked') {
        mesh.setAnimationBake(createBake(resources, geometry, CLIPS));
        mesh.playAnimationAt(0, 0, 0.5, 1, LoopOnce);
        mesh.playAnimationAt(1, 1, 0.375, 1, LoopOnce);
        weights[0] = mixerWeights(WAVE, 0.5, geometry);
        weights[1] = bakedWeights(SWELL, 0.375, geometry);
        mesh.setMorphAt(2, source(CAPTURED));
      } else {
        for (let id = 0; id < 3; id++) mesh.setMorphAt(id, source(weights[id]));
      }
      const lights = (): Object3D[] => {
        const directional = resources.add(new DirectionalLight(0xffffff, 2));
        directional.position.set(0.3, 1, 1);
        return [new AmbientLight(0xffffff, 0.5), directional];
      };
      const camera = camera2D();
      const actual = await harness.render(sceneOf(mesh, ...lights()), camera);
      const expected = await harness.render(sceneOf(...weights.map((value, id) => reference(mesh, id, value)), ...lights()), camera);
      return { backend: harness.backend, mismatches: [mismatches(actual, expected, 2)], coverage: [covered(expected)] };
    } finally {
      resources.dispose();
    }
  });
}

export type MorphAnimationShadowLight = 'directional' | 'spot' | 'point';

/** Baked casters compared with Mesh casters; with `shadowLevel`, a baked shadow LOD level (wider strip) casts instead. */
export async function morphAnimationShadowProbe(kind: MorphAnimationBackend, light: MorphAnimationShadowLight, shadowLevel = false): Promise<ComparisonResult> {
  return withHarness(kind, true, async (harness) => {
    const resources = new MorphResources();
    try {
      const geometry = strip(resources, { width: 0.25 });
      const levelGeometry = strip(resources, { width: 0.5 });
      const material = resources.add(new MeshLambertMaterial({ color: 0x000000, emissive: 0xffffff, shadowSide: DoubleSide }));
      const invisible = resources.add(new MeshBasicMaterial({ colorWrite: false, depthWrite: false, shadowSide: DoubleSide }));
      const groundGeometry = resources.add(new PlaneGeometry(8, 8));
      const groundMaterial = resources.add(new MeshLambertMaterial({ color: 0xffffff }));
      const mesh = resources.mesh(new InstancedMesh2(geometry, material, { capacity: 3, useDistanceForLOD: false }));
      mesh.castShadow = true;
      mesh.addInstances(3, (instance, id) => instance.position.set(X[id] * 0.5, 0, -0.5));
      if (shadowLevel) mesh.addShadowLOD(levelGeometry);
      mesh.setAnimationBake(createBake(resources, geometry, CLIPS));
      const plays: Array<[number, number]> = [[0, 0.5], [1, 1], [0, 0.375]];
      plays.forEach(([clip, time], id) => {
        mesh.playAnimationAt(id, clip, time, 1, LoopOnce);
      });
      const weights = plays.map(([clip, time]) => bakedWeights(CLIPS[clip], time, geometry));

      const build = (casters: Object3D[]): Scene => {
        const scene = sceneOf(...casters);
        const ground = new Mesh(groundGeometry, groundMaterial);
        ground.position.z = -1.5;
        ground.receiveShadow = true;
        scene.add(ground, new AmbientLight(0xffffff, 0.2));
        let lightSource: DirectionalLight | SpotLight | PointLight;
        if (light === 'directional') {
          lightSource = resources.add(new DirectionalLight(0xffffff, 2));
          lightSource.position.set(0.6, 0.3, 3);
          const shadowCamera = lightSource.shadow.camera;
          shadowCamera.left = -3;
          shadowCamera.right = 3;
          shadowCamera.top = 3;
          shadowCamera.bottom = -3;
          shadowCamera.near = 0.1;
          shadowCamera.far = 10;
          shadowCamera.updateProjectionMatrix();
        } else if (light === 'spot') {
          lightSource = resources.add(new SpotLight(0xffffff, 8, 10, Math.PI / 3, 0, 0));
          lightSource.position.set(-0.4, 0.2, 2);
          lightSource.shadow.camera.near = 0.1;
        } else {
          lightSource = resources.add(new PointLight(0xffffff, 4, 10, 0));
          lightSource.position.set(0, 0, -0.9);
          lightSource.shadow.camera.near = 0.05;
        }
        lightSource.castShadow = true;
        lightSource.shadow.mapSize.set(128, 128);
        scene.add(lightSource);
        if (light !== 'point') scene.add((lightSource as DirectionalLight | SpotLight).target);
        return scene;
      };

      const camera = camera2D();
      const actual = await harness.render(build([mesh]), camera);
      const casters = weights.flatMap((value, id) => {
        const visible = reference(mesh, id, value, geometry, material);
        if (!shadowLevel) return [visible];
        visible.castShadow = false;
        const caster = reference(mesh, id, value, levelGeometry, invisible);
        caster.castShadow = true;
        return [visible, caster];
      });
      const expected = await harness.render(build(casters), camera);
      return { backend: harness.backend, mismatches: [mismatches(actual, expected)], coverage: [covered(expected)] };
    } finally {
      resources.dispose();
    }
  });
}

export interface MorphAnimationVelocityResult {
  backend: string;
  /** Horizontal velocity of an instance holding a baked shape and moved by 0.1, where only its moved shape covers. */
  moving: number;
  /** Horizontal velocity of a still instance whose clip advanced, where only its new shape covers. */
  still: number;
  /** Both samples are covered by the drawn instances. */
  covered: boolean;
}

/** Node renderers with a velocity MRT: a playing clip produces no velocity, instance motion exactly its motion. */
export async function morphAnimationVelocityProbe(kind: Exclude<MorphAnimationBackend, 'webgl'>): Promise<MorphAnimationVelocityResult> {
  const renderer = new WebGPURenderer({ forceWebGL: kind === 'fallback', antialias: false });
  renderer.debug.onShaderError = shaderError;
  const resources = new MorphResources();
  const target = new WebGLRenderTarget(32, 32, { count: 2, type: FloatType });
  target.textures[0].name = 'output';
  target.textures[1].name = 'velocity';
  const camera = new OrthographicCamera(-1, 1, 1, -1, 0.1, 10);
  camera.position.z = 2;
  try {
    if (renderer instanceof WebGPURenderer) await renderer.init();
    prepareInstancedRenderer(renderer);
    const backend = (renderer as unknown as { backend: { isWebGPUBackend?: boolean } }).backend.isWebGPUBackend === true ? 'webgpu' : 'fallback';
    renderer.setSize(32, 32);
    renderer.setRenderTarget(target);
    renderer.setMRT(mrt({ output, velocity }));
    const geometry = resources.add(new BoxGeometry(0.3, 2, 0.3));
    const shift = new Float32Array(geometry.getAttribute('position').count * 3);
    for (let i = 0; i < shift.length; i += 3) shift[i] = 0.1;
    geometry.morphAttributes.position = [new Float32BufferAttribute(shift, 3)];
    geometry.morphTargetsRelative = true;
    const slide = new AnimationClip('slide', 1, [new NumberKeyframeTrack(`${SOURCE_NAME}.morphTargetInfluences`, [0, 1], [0, 1])]);
    const mesh = resources.mesh(new InstancedMesh2(geometry, resources.add(new MeshBasicMaterial()), { capacity: 2 }));
    mesh.frustumCulled = false;
    mesh.addInstances(2, (instance, id) => instance.position.x = id === 0 ? -0.5 : 0.4);
    mesh.setAnimationBake(createBake(resources, geometry, [slide]));
    mesh.playAnimationAt(0, 0, 0, 1, LoopOnce);
    mesh.playAnimationAt(1, 0, 1, 0, LoopOnce);
    const scene = sceneOf(mesh);
    await renderer.compileAsync(scene, camera);
    const frame = (Reflect.get(renderer, '_nodes') as { nodeFrame: { frameId: number } }).nodeFrame;
    const sample = async (x: number, index = 1): Promise<number> => {
      const pixels = await renderer.readRenderTargetPixelsAsync(target, Math.floor((x + 1) * 16), 16, 1, 1, index) as Float32Array;
      return pixels[0];
    };
    frame.frameId = 100;
    renderer.render(scene, camera);
    mesh.animationTime = 1;
    mesh.updateInstances((instance, id) => {
      if (id === 1) instance.position.x = 0.5;
    });
    frame.frameId = 101;
    renderer.render(scene, camera);
    return { backend, moving: await sample(0.72), still: await sample(-0.28), covered: await sample(0.72, 0) > 0.5 && await sample(-0.28, 0) > 0.5 };
  } finally {
    resources.dispose();
    uninstallInstancedRenderer();
    renderer.setMRT(null);
    renderer.setRenderTarget(null);
    target.dispose();
    await renderer.dispose();
  }
}

export interface MorphAnimationFeaturesResult {
  backend: string;
  /** Device validation errors and console errors raised while rendering. */
  errors: string[];
  /** Non-black pixels of the output. */
  coverage: number;
}

/**
 * Node renderers: every per-instance input at once with a morph bake in one vertex stage (colors, vertex per-instance uniforms,
 * captured morph weights, captured bone poses, baked morph playback with crossfade, previous matrices for a velocity MRT). On
 * native WebGPU this is the largest set of storage bindings a draw can use with a morph bake.
 */
export async function morphAnimationFeaturesProbe(kind: Exclude<MorphAnimationBackend, 'webgl'>): Promise<MorphAnimationFeaturesResult> {
  const renderer = new WebGPURenderer({ forceWebGL: kind === 'fallback', antialias: false });
  renderer.debug.onShaderError = shaderError;
  const resources = new MorphResources();
  const target = new WebGLRenderTarget(32, 32, { count: 2, type: FloatType });
  target.textures[0].name = 'output';
  target.textures[1].name = 'velocity';
  const camera = new OrthographicCamera(-2, 2, 2, -2, 0.1, 10);
  camera.position.z = 5;
  const errors: string[] = [];
  const error = console.error;
  console.error = (...data: unknown[]): void => {
    errors.push(data.map(String).join(' '));
    error(...data);
  };
  try {
    if (renderer instanceof WebGPURenderer) await renderer.init();
    prepareInstancedRenderer(renderer);
    const backend = (renderer as unknown as { backend: { isWebGPUBackend?: boolean; device?: GPUDevice } }).backend;
    backend.device?.addEventListener('uncapturederror', (event) => errors.push(event.error.message));
    renderer.setSize(32, 32);
    renderer.setRenderTarget(target);
    renderer.setMRT(mrt({ output, velocity }));

    const geometry = strip(resources, { normals: true, colors: true });
    const count = geometry.getAttribute('position').count;
    geometry.setAttribute('skinIndex', new Uint16BufferAttribute(new Uint16Array(count * 4), 4));
    geometry.setAttribute('skinWeight', new Float32BufferAttribute(new Float32Array(count * 4).fill(0.25), 4));
    const material = resources.add(new MeshBasicNodeMaterial({ color: 0xffffff, vertexColors: true }));
    material.positionNode = positionLocal.add(vec3(instancedUniform('offset', 'float'), 0, 0));
    const mesh = resources.mesh(new InstancedMesh2(geometry, material, { capacity: 3 }));
    mesh.addInstances(3, (instance, id) => instance.position.x = X[id]);
    const { offset } = mesh.initUniformsPerInstance({ vertex: { offset: 'float' } });
    for (let id = 0; id < 3; id++) {
      mesh.setColorAt(id, [0xff0000, 0x00ff00, 0x0000ff][id]);
      mesh.setUniformAt(id, offset, 0.1 * id);
    }
    mesh.setMorphAt(0, source(CAPTURED));
    const bone = new Bone();
    mesh.initSkeleton(new Skeleton([bone]));
    bone.rotation.z = 0.3;
    bone.updateMatrixWorld(true);
    mesh.setBonesAt(1);
    mesh.setAnimationBake(createBake(resources, geometry, CLIPS), 1);
    mesh.playAnimationAt(1, 0, 0.5, 1, LoopRepeat);
    mesh.playAnimationAt(2, 0, 0, 1, LoopRepeat);
    mesh.playAnimationAt(2, 1, 0, 1, LoopRepeat, 0.5);
    mesh.animationTime = 0.25;
    const scene = sceneOf(mesh);
    await renderer.compileAsync(scene, camera);
    renderer.render(scene, camera);
    mesh.animationTime = 0.5;
    renderer.render(scene, camera);
    const pixels = await renderer.readRenderTargetPixelsAsync(target, 0, 0, 32, 32, 0) as Float32Array;
    let coverage = 0;
    for (let i = 0; i < pixels.length; i += 4) if (pixels[i] > 0.05 || pixels[i + 1] > 0.05 || pixels[i + 2] > 0.05) coverage++;
    return { backend: backend.device === undefined ? 'fallback' : 'webgpu', errors, coverage };
  } finally {
    console.error = error;
    resources.dispose();
    uninstallInstancedRenderer();
    renderer.setMRT(null);
    renderer.setRenderTarget(null);
    target.dispose();
    await renderer.dispose();
  }
}
