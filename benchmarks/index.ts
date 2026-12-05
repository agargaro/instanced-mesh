import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { cpus } from 'node:os';
import { dirname, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { Bench } from 'tinybench';
import {
  AnimationClip as ThreeAnimationClip, AnimationMixer, Bone, BoxGeometry, LoopOnce, LoopRepeat, Camera, Color, Float32BufferAttribute, InstancedMesh, Matrix4, Mesh,
  MeshBasicMaterial, NumberKeyframeTrack, PerspectiveCamera, Quaternion, Raycaster, Skeleton, SphereGeometry, Vector3
} from 'three';
import type { AnimationActionLoopStyles, AnimationClip, BufferAttribute, BufferGeometry, Intersection, Object3D } from 'three';
import type { InstancedMesh2 } from '../src/index.js';
import { WebGLBackend, WebGPUBackend, WebGPURenderer } from 'three/webgpu';
import type { NodeFrame } from 'three/webgpu';
import type { NodeRenderObject } from '../src/install/ThreeInternals.js';
import { classicRenderer, createGLStub } from '../tests/helpers/classicRenderer.js';
import { parseReport } from './results.js';
import { createRigClip, createSkinnedGeometry, createSoldierRig } from './skinning-fixture.js';

function parameter(name: string, fallback: number, minimum: number): number {
  const raw = process.env[name];
  const value = raw === undefined ? fallback : Number(raw);
  assert(raw === undefined || raw.trim().length > 0, `${name} cannot be empty`);
  assert(Number.isSafeInteger(value) && value >= minimum, `Invalid ${name}`);
  return value;
}

function version(name: string): string {
  const value: unknown = JSON.parse(readFileSync(resolve('node_modules', name, 'package.json'), 'utf8'));
  assert(typeof value === 'object' && value !== null && 'version' in value && typeof value.version === 'string');
  return value.version;
}

const sourceRoot = process.env['BENCH_SOURCE_ROOT'] ?? '.';
const runtime = await import(pathToFileURL(resolve(sourceRoot, 'src/index.ts')).href) as typeof import('../src/index.js');
assert(typeof runtime.InstancedMesh2 === 'function');
const drawPreparation = process.env['BENCH_SUITE'] === 'draw-preparation';
const historyModule = process.env['BENCH_SUITE'] === 'history'
  ? await import(pathToFileURL(resolve(sourceRoot, 'src/renderers/adapters/mesh/InstanceMatrixHistory.ts')).href) as typeof import('../src/renderers/adapters/mesh/InstanceMatrixHistory.js')
  : null;
const nodeObjectUpdates = drawPreparation
  ? await import(pathToFileURL(resolve(sourceRoot, existsSync(resolve(sourceRoot, 'src/renderers/NodeObjectUpdates.ts')) ? 'src/renderers/NodeObjectUpdates.ts' : 'src/renderers/adapters/mesh/NodeInstancedMesh2Adapter.ts')).href) as Pick<typeof import('../src/renderers/adapters/mesh/NodeInstancedMesh2Adapter.js'), 'updateInstance'>
  : null;
function disposeRendererFixture(): void {}
interface DrawIndexAttribute { readonly version: number; readonly updateRanges: unknown; clearUpdateRanges(): void }
/** Draw-index adapters expose one attribute, or one per renderer call depth since per-depth storage buffers. */
interface DrawIndexResources { readonly attribute?: DrawIndexAttribute | null; readonly attributes?: readonly DrawIndexAttribute[] }
/** The attribute of the outermost render: the fixture renders at call depth 0. */
function drawIndexAttribute(mesh: InstancedMesh2): DrawIndexAttribute {
  const adapter = mesh._indexBuffer.adapter as unknown as DrawIndexResources;
  const attribute = adapter.attributes?.[0] ?? adapter.attribute;
  assert(attribute !== undefined && attribute !== null);
  return attribute;
}
function drawIndexVersion(mesh: InstancedMesh2): number {
  return drawIndexAttribute(mesh).version;
}
interface LegacyPreparation { prepareResources?(): void }
function prepareLegacyResources(mesh: InstancedMesh2): void {
  (mesh._adapter as LegacyPreparation).prepareResources?.();
}
const attributeRanges = process.env['BENCH_SUITE'] === 'attribute-ranges';
const skinning = process.env['BENCH_SUITE'] === 'skinning';
const morph = process.env['BENCH_SUITE'] === 'morph';
const uniforms = process.env['BENCH_SUITE'] === 'uniforms';
const bakedAnimation = process.env['BENCH_BAKED'] === '1';
/** Clips of the many-clip bake of the baked fixtures. */
const libraryClips = 40;
const selectionInstances = parameter('BENCH_SELECTION_INSTANCES', 100000, 1);
const history = process.env['BENCH_SUITE'] === 'history';
const dataUploads = process.env['BENCH_SUITE'] === 'data-uploads';
const nodeResources = attributeRanges || drawPreparation || history || dataUploads || process.env['BENCH_SUITE'] === 'node-resources';
const partialUpdateSetting = process.env['BENCH_PARTIAL_UPDATE'];
assert(partialUpdateSetting === undefined || partialUpdateSetting === '0' || partialUpdateSetting === '1', 'BENCH_PARTIAL_UPDATE must be 0 or 1');
const fallback = process.env['BENCH_BACKEND'] === 'fallback';
const dirty = process.env['BENCH_DIRTY'] === '1';
const activeInstances = parameter('BENCH_INSTANCES', 0, 0);
/** Crossfade level of the fading baked meshes (`BENCH_BAKED=1`); a baseline that takes a boolean reads 2 as `true`. */
const fadeLevel = parameter('BENCH_CROSSFADE', 1, 1);
const movingInstances = parameter('BENCH_MOVING', 16, 0);
const drawsPerMesh = parameter('BENCH_GROUPS', 1, 1);
const renderObjects = new WeakMap<object, NodeRenderObject>();
const objects = {
  get(object: object, ..._lookup: unknown[]): NodeRenderObject {
    const result = renderObjects.get(object);
    assert(result !== undefined);
    return result;
  }
};
/** Backend fields preparation validates, as in `nodeBackend` of the unit tests: storage limits (native) and a WebGL2 stub (fallback). */
const fallbackBackend = { isWebGLBackend: true, gl: createGLStub(), get: () => ({}), has: () => false };
const nativeBackend = { isWebGPUBackend: true, device: { limits: { maxStorageBufferBindingSize: 2 ** 31 } }, get: () => ({}) };
const rendererFixture = nodeResources
  ? Object.assign(Object.create(WebGPURenderer.prototype) as WebGPURenderer, {
      isWebGPURenderer: true,
      backend: Object.assign(Object.create(fallback ? WebGLBackend.prototype : WebGPUBackend.prototype) as object, fallback ? fallbackBackend : nativeBackend),
      async init() {}, dispose: disposeRendererFixture,
      _objects: objects, _nodes: { getForRenderCacheKey() { return 0; } }, _precompilationState: null, _callDepth: 0, _initialized: true
    })
  : Object.assign(classicRenderer(), { dispose: disposeRendererFixture });
await (runtime.prepareInstancedRenderer as (renderer: typeof rendererFixture) => void | Promise<void>)(rendererFixture);
const context = {
  node: process.version,
  platform: process.platform,
  arch: process.arch,
  cpu: cpus()[0]?.model ?? 'unknown',
  three: version('three'),
  tinybench: version('tinybench'),
  count: parameter('BENCH_COUNT', 1000, 1),
  time: parameter('BENCH_TIME', 500, 0),
  iterations: parameter('BENCH_ITERATIONS', 32, 2),
  warmupTime: parameter('BENCH_WARMUP_TIME', 100, 0),
  warmupIterations: parameter('BENCH_WARMUP_ITERATIONS', 8, 1)
};
const geometry = new BoxGeometry();
const material = new MeshBasicMaterial();
const instances: InstancedMesh2<BoxGeometry, MeshBasicMaterial>[] = [];
const camera = new Camera();
const drawFixtures: InstancedMesh2<BoxGeometry, MeshBasicMaterial>[] = [];
for (let i = 0; i < context.count; i++) {
  const mesh = new runtime.InstancedMesh2(geometry, material, { capacity: nodeResources ? Math.max(attributeRanges ? 150 : 128, activeInstances) : 0 });
  drawFixtures.push(mesh);
  if (nodeResources) {
    mesh.autoFrustumCulling = false;
    if (partialUpdateSetting !== undefined) {
      mesh._matrixBuffer.partialUpdate = partialUpdateSetting === '1';
    }
    mesh.addInstances(activeInstances);
    for (let id = 0; id < activeInstances; id++) mesh._indexBuffer.array[id] = id;
    mesh.count = activeInstances;
    renderObjects.set(mesh, { object: mesh, onObjectDispose: () => undefined, dispose() {
      throw new Error('Unexpected resource invalidation');
    } });
    prepareLegacyResources(mesh);
    objects.get(mesh);
  }
}
// Selection rewrites the identity prefix: every identity instance at the origin is inside the identity camera frustum.
if (drawPreparation) for (const mesh of drawFixtures) mesh.autoFrustumCulling = true;
function constructBatch(): void {
  for (let i = 0; i < context.count; i++) instances[i] = new runtime.InstancedMesh2(geometry, material);
}

function verifyBatch(): void {
  assert.equal(instances.length, context.count);
  for (const mesh of instances) {
    assert.equal(mesh.geometry, geometry);
    assert.equal(mesh.material, material);
    assert.equal(mesh._indexBuffer.array.length, 0);
    assert.equal(mesh._matrixBuffer.array.length, 0);
    assert.equal(mesh.count, 0);
  }
  instances.length = 0;
}

function prepareBatch(): void {
  for (const mesh of drawFixtures) {
    mesh._adapter.prepareSelection(camera, 0);
    prepareLegacyResources(mesh);
    mesh._adapter.prepareDraw();
  }
}

function verifyDrawBatch(): void {
  for (const mesh of drawFixtures) {
    assert.equal(mesh.count, 0);
  }
}

function prepareNodeBatch(): void {
  for (const mesh of drawFixtures) {
    if (dirty) {
      mesh._matrixBuffer.markDirty(91);
      mesh._indexBuffer.version++;
    }
    objects.get(mesh);
    mesh._adapter.prepareDraw();
  }
}

function verifyNodeBatch(): void {
  for (const mesh of drawFixtures) {
    assert.equal(objects.get(mesh), renderObjects.get(mesh));
    assert.equal(mesh.count, activeInstances);
    const itemSize = mesh._matrixBuffer.itemSize;
    for (let id = 0; id < activeInstances; id++) {
      assert.equal(mesh._indexBuffer.array[id], id);
      for (let component = 0; component < itemSize; component++) {
        assert.equal(mesh._matrixBuffer.array[id * itemSize + component], component % 5 === 0 ? 1 : 0);
      }
    }
    assert(mesh._matrixBuffer.array.subarray(activeInstances * itemSize).every((value) => value === 0));
  }
}

const frame = { object: null as InstancedMesh2 | null, camera, material, renderer: rendererFixture, frameId: 0, renderId: 0 };
const preparedVersions = drawFixtures.map(drawIndexVersion);

/**
 * One render: the view moves within the frustum, then each mesh draws `BENCH_GROUPS` times (one draw per geometry group),
 * each a render-object lookup followed by the per-draw node update.
 */
function prepareDrawBatch(): void {
  frame.frameId++;
  frame.renderId++;
  camera.matrixWorldInverse.elements[12] = (frame.frameId % 2) * 1e-3;
  for (const mesh of drawFixtures) {
    for (let draw = 0; draw < drawsPerMesh; draw++) {
      objects.get(mesh, material, null, camera);
      frame.object = mesh;
      nodeObjectUpdates!.updateInstance(frame as unknown as NodeFrame);
    }
  }
}

function verifyDrawPreparation(): void {
  for (let i = 0; i < drawFixtures.length; i++) {
    const mesh = drawFixtures[i];
    assert.equal(mesh.count, activeInstances);
    for (let id = 0; id < activeInstances; id++) assert.equal(mesh._indexBuffer.array[id], id);
    const indexVersion = drawIndexVersion(mesh);
    assert(indexVersion > preparedVersions[i], 'Draw indices were not prepared');
    preparedVersions[i] = indexVersion;
  }
}

interface HistoryAdapter {
  getPreviousMatrix(): ScatterLog & { readonly adapter: { readonly attribute?: { readonly updateRanges: readonly { start: number; count: number }[]; readonly version: number; clearUpdateRanges(): void } } };
  prepareHistory(frameId: number): void;
  /** Sources that capture after the draw; newer sources capture in `prepareHistory`, before the matrix upload. */
  captureHistory?(): void;
}
const historyMatrix = new Matrix4();
let historyFrame = 0;

/** One frame per mesh: moves spread IDs, then the history hooks of one pass (publication, capture, source preparation as in the draw). */
function historyBatch(): void {
  historyFrame++;
  for (const mesh of drawFixtures) {
    for (let i = 0; i < movingInstances; i++) {
      mesh.setMatrixAt((historyFrame * 7919 + i * 104729) % activeInstances, historyMatrix.makeTranslation(historyFrame, i, 0));
    }
    const adapter = mesh._adapter as unknown as HistoryAdapter;
    adapter.prepareHistory(historyFrame);
    mesh._matrixBuffer.prepare();
    adapter.captureHistory?.();
  }
}

interface DataUploadAdapter { readonly attribute?: { readonly updateRanges: readonly { start: number; count: number }[]; readonly version: number } }
/**
 * Change log of sources with scatter uploads; older sources queue `updateRanges` instead, and sources that choose uploads in the
 * buffer (`uploadedVersion`) write them directly, which a fixture without a device cannot observe.
 */
interface ScatterLog { readonly logCount?: number; readonly logOverflow?: boolean; readonly uploadedVersion?: number; readonly itemSize: number; readonly array: Float32Array }

/** Elements of `buffer` queued by its last preparation: queued ranges, scattered records, `null` for a full upload or `undefined` when unobservable. */
function queuedElements(buffer: ScatterLog, attribute: DataUploadAdapter['attribute']): number | null | undefined {
  if (buffer.uploadedVersion !== undefined) return undefined;
  const ranges = attribute?.updateRanges ?? [];
  let elements = 0;
  for (const range of ranges) elements += range.count;
  if (elements > 0) return elements;
  if (buffer.logCount !== undefined && buffer.logOverflow !== true) return buffer.logCount * buffer.itemSize;
  return null;
}
let uploadFrame = 0;
let uploadedElements = 0;
let uploadCalls = 0;

/** One frame per mesh: writes `BENCH_MOVING` spread matrices, then prepares the matrix upload (storage ranges or texture rows). */
function dataUploadBatch(): void {
  uploadFrame++;
  for (const mesh of drawFixtures) {
    for (let i = 0; i < movingInstances; i++) {
      mesh.setMatrixAt((uploadFrame * 7919 + i * 104729) % activeInstances, historyMatrix.makeTranslation(uploadFrame, i, 0));
    }
    mesh._matrixBuffer.prepare();
  }
}

/** Matrices written by the last frame are in the CPU array; storage logs or queues their elements (or the whole buffer) for upload. */
function verifyDataUploads(): void {
  uploadedElements = uploadCalls = 0;
  for (const mesh of drawFixtures) {
    const array = mesh._matrixBuffer.array;
    for (let i = 0; i < movingInstances; i++) {
      assert.equal(mesh.getMatrixAt((uploadFrame * 7919 + i * 104729) % activeInstances, historyMatrix).elements[12], uploadFrame);
    }
    const attribute = (mesh._matrixBuffer.adapter as unknown as DataUploadAdapter).attribute;
    if (attribute === undefined) continue;
    const queued = queuedElements(mesh._matrixBuffer, attribute);
    uploadedElements += queued ?? array.length;
    uploadCalls++;
  }
}

/** A frame without moves publishes the last capture: previous matrices must equal the current ones. */
function verifyHistory(): void {
  historyFrame++;
  for (const mesh of drawFixtures) {
    const adapter = mesh._adapter as unknown as HistoryAdapter;
    adapter.prepareHistory(historyFrame);
    const previous = adapter.getPreviousMatrix().array;
    const source = mesh._matrixBuffer.array;
    for (let i = 0, l = activeInstances * mesh._matrixBuffer.itemSize; i < l; i++) assert.equal(previous[i], source[i]);
    adapter.captureHistory?.();
  }
}

/** CPU bytes a history owns besides its previous buffer and the source array (snapshots, deltas, per-slot and per-range state); views of those arrays are not counted. */
function historyCpuBytes(): number {
  let bytes = 0;
  for (const mesh of drawFixtures) {
    const instance = historyModule!.InstanceMatrixHistory.get(mesh._matrixBuffer);
    assert(instance !== undefined);
    const shared = [mesh._matrixBuffer.array, instance.previous.array];
    for (const value of Object.values(instance)) if (ArrayBuffer.isView(value) && !shared.includes(value as Float32Array)) bytes += value.byteLength;
  }
  return bytes;
}

/** Previous-matrix elements queued for upload by one frame (storage only); `undefined` when the source does not expose them. */
function historyUploadedElements(): number | undefined {
  historyFrame++;
  let elements = 0;
  let observable = true;
  for (const mesh of drawFixtures) {
    for (let i = 0; i < movingInstances; i++) {
      mesh.setMatrixAt((historyFrame * 7919 + i * 104729) % activeInstances, historyMatrix.makeTranslation(historyFrame, i, 0));
    }
    const adapter = mesh._adapter as unknown as HistoryAdapter;
    const previous = adapter.getPreviousMatrix();
    const attribute = previous.adapter.attribute;
    attribute?.clearUpdateRanges();
    adapter.prepareHistory(historyFrame);
    const queued = queuedElements(previous, attribute);
    if (queued === undefined) observable = false;
    elements += queued ?? previous.array.length;
    mesh._matrixBuffer.prepare();
    adapter.captureHistory?.();
  }
  return observable ? elements : undefined;
}

function prepareAttributeBatch(): void {
  for (const mesh of drawFixtures) {
    const buffer = mesh._indexBuffer;
    drawIndexAttribute(mesh).clearUpdateRanges();
    if (dirty) {
      buffer.version++;
    }
    buffer.prepare(activeInstances);
  }
}

function verifyAttributeBatch(): void {
  for (const mesh of drawFixtures) {
    assert.deepEqual(drawIndexAttribute(mesh).updateRanges, dirty && activeInstances > 0 ? [{ start: 0, count: activeInstances }] : []);
  }
}

interface SkinnedMeshApi {
  initSkeleton(skeleton: Skeleton, disableMatrixAutoUpdate?: boolean): void;
  setBonesAt(id: number, updateBonesMatrices?: boolean, excludeBonesSet?: ReadonlySet<string> | null): void;
  setBoneMatricesAt(id: number, boneMatrices: ArrayLike<number>, offset?: number): void;
  getBoneMatricesAt(id: number, target: Float32Array): Float32Array;
  copyBonesAt(id: number, sourceId: number): void;
}

/**
 * Skinning fixtures: a 65-bone mixamo-like rig shared by `BENCH_INSTANCES` instances (default 1000), a one-second clip on every
 * bone, a pose library of 32 sampled poses, and two meshes of `BENCH_SELECTION_INSTANCES` instances (rigid, and skinned with
 * one bone in its bind pose, so both have the same bounds) for selection.
 */
function createSkinningFixture() {
  const count = activeInstances > 0 ? activeInstances : 1000;
  const rig = createSoldierRig();
  const boneCount = rig.skeleton.bones.length;
  const mesh = new runtime.InstancedMesh2(createSkinnedGeometry(boneCount), material, { capacity: count });
  mesh.addInstances(count);
  const api = mesh as unknown as SkinnedMeshApi;
  api.initSkeleton(rig.skeleton, false);
  const mixer = new AnimationMixer(rig.armature);
  const action = mixer.clipAction(createRigClip(rig)).play();
  const library = new Float32Array(32 * boneCount * 16);
  for (let k = 0; k < 32; k++) {
    action.time = k / 32;
    mixer.update(0);
    rig.armature.updateMatrixWorld(true);
    rig.skeleton.update();
    library.set(rig.skeleton.boneMatrices as Float32Array, k * boneCount * 16);
  }

  const place = (instance: { position: { set(x: number, y: number, z: number): unknown } }, id: number): void => {
    instance.position.set((id % 1000) * 3 - 1500, Math.floor(id / 1000) * 3 - 150, -200);
  };
  const rigid = new runtime.InstancedMesh2(new BoxGeometry(), material, { capacity: selectionInstances });
  const oneBone = new runtime.InstancedMesh2(new BoxGeometry(), material, { capacity: selectionInstances });
  rigid.addInstances(selectionInstances, place);
  oneBone.addInstances(selectionInstances, place);
  (oneBone as unknown as SkinnedMeshApi).initSkeleton(new Skeleton([new Bone()]));
  const bvh = new runtime.InstancedMesh2(createSkinnedGeometry(2, 4), material, { capacity: selectionInstances });
  bvh.addInstances(selectionInstances, place);
  (bvh as unknown as SkinnedMeshApi).initSkeleton(new Skeleton([new Bone(), new Bone()]));
  bvh.computeBVH();
  const view = new PerspectiveCamera(60, 1.6, 0.1, 1000);
  view.updateMatrixWorld();
  return { count, rig, boneCount, mesh, api, mixer, action, library, reference: new Float32Array(count * boneCount * 16), rigid, oneBone, bvh, view, step: 0 };
}

const skin = skinning ? createSkinningFixture() : null;

interface BakeApi {
  addClip(clip: AnimationClip, framesPerSecond: number, root: Object3D): number;
  readonly texture: unknown;
  dispose(): void;
}

interface BakedMeshApi {
  animationTime: number;
  readonly animationsBuffer: { prepare(): void } | null;
  setAnimationBake(bake: BakeApi | null, crossFade?: number): void;
  playAnimationAt(id: number, clip: number, time?: number, speed?: number, loop?: AnimationActionLoopStyles, fadeDuration?: number): void;
  getBoneMatricesAt(id: number, target: Float32Array): Float32Array;
  getBoneMatrixAt(id: number, boneIndex: number, target: Matrix4): Matrix4;
  getAnimationClipAt(id: number): number;
  setAnimationSpeedAt(id: number, speed: number): void;
  getAnimationTimeLeftAt?(id: number): number;
  readonly bindMatrixInverse: Matrix4;
}

/**
 * Baked animation fixtures (`BENCH_BAKED=1`): the skinning rig and clip baked at 30 fps, and two meshes of the skinning instance
 * count playing it, without and with crossfade.
 */
function createBakedFixture() {
  const fixture = skin!;
  const Bake = runtime.SkeletalAnimationBake as unknown as new (skeleton: Skeleton) => BakeApi;
  const clip = fixture.action.getClip();
  const bake = new Bake(fixture.rig.skeleton);
  bake.addClip(clip, 30, fixture.rig.armature);
  const library = new Bake(fixture.rig.skeleton);
  for (let i = 0; i < libraryClips; i++) library.addClip(clip, 4 + i % 7, fixture.rig.armature);
  const meshes = [0, fadeLevel, 1, 0].map((crossFade, index) => {
    const mesh = new runtime.InstancedMesh2(fixture.mesh.geometry, material, { capacity: fixture.count });
    mesh.addInstances(fixture.count);
    (mesh as unknown as SkinnedMeshApi).initSkeleton(fixture.rig.skeleton, false);
    const api = mesh as unknown as BakedMeshApi;
    api.setAnimationBake(index === 3 ? library : bake, crossFade);
    return api;
  });
  for (let id = 0, l = fixture.count; id < l; id++) meshes[3].playAnimationAt(id, id % libraryClips, (id * 0.37) % 1, 1, id % 2 === 0 ? LoopOnce : LoopRepeat);
  for (let id = 0, l = fixture.count; id < l; id++) meshes[1].playAnimationAt(id, 0, (id * 0.37) % 1, 1, LoopRepeat, 0.25);
  const raycaster = new Raycaster(new Vector3(0, 0, 50), new Vector3(0, 0, -1));
  return {
    Bake, bake, clip, plain: meshes[0], fading: meshes[1], target: new Float32Array(fixture.boneCount * 16), sink: 0, raycaster, hits: [] as Intersection[],
    toggled: meshes[2], crossFade: 1, library, clips: meshes[3], matrix: new Matrix4()
  };
}

const baked = skinning && bakedAnimation ? createBakedFixture() : null;

type SkinAttributesModule = typeof import('../src/utils/skinAttributes.js');
type ReduceSkinInfluences = (geometry: BufferGeometry, poses: unknown, options: { error: number }) => { geometry: BufferGeometry; influences: number; error: number };

/**
 * Skin influence fixtures (`BENCH_BAKED=1`): a coarse level that keeps every vertex of a denser skinning geometry, as simplifiers
 * do, and draws one triangle in 30, and a mesh drawing it for the per-draw influence count.
 */
async function createInfluenceFixture() {
  const reduce = runtime.reduceSkinInfluences as unknown as ReduceSkinInfluences;
  const attributes = await import(pathToFileURL(resolve(sourceRoot, 'src/utils/skinAttributes.ts')).href) as SkinAttributesModule;
  const level = createSkinnedGeometry(skin!.boneCount, 512);
  const index = level.index!;
  const kept: number[] = [];
  for (let t = 0, l = index.count / 3; t < l; t += 30) kept.push(index.getX(t * 3), index.getX(t * 3 + 1), index.getX(t * 3 + 2));
  level.setIndex(kept);
  const mesh = new runtime.InstancedMesh2(level, material, { capacity: 1 });
  (mesh as unknown as SkinnedMeshApi).initSkeleton(skin!.rig.skeleton, false);
  return { reduce, getSkinInfluences: attributes.getSkinInfluences, level, mesh, weights: level.getAttribute('skinWeight') as BufferAttribute, sink: 0 };
}

const influence = baked !== null ? await createInfluenceFixture() : null;

function reduceLevelBatch(): void {
  const fixture = influence!;
  const result = fixture.reduce(fixture.level, baked!.bake, { error: 0.001 });
  fixture.sink += result.influences;
  result.geometry.dispose();
}

/** Influence count after a weight update: both sources rescan (every vertex before, the index after). */
function countRescanBatch(): void {
  const fixture = influence!;
  fixture.weights.needsUpdate = true;
  fixture.sink += fixture.getSkinInfluences(fixture.mesh);
}

/** Influence count of 10,000 unchanged draws: the cached path every skinned draw takes. */
function countCachedBatch(): void {
  const fixture = influence!;
  for (let i = 0; i < 10000; i++) fixture.sink += fixture.getSkinInfluences(fixture.mesh);
}

/** Reduced weights keep each vertex's sum, heaviest first, with bones of the vertex; the count of the level is 2. */
function verifyInfluences(): void {
  const fixture = influence!;
  const result = fixture.reduce(fixture.level, baked!.bake, { error: 0.001 });
  const before = fixture.weights;
  const after = result.geometry.getAttribute('skinWeight');
  const beforeBones = fixture.level.getAttribute('skinIndex');
  const afterBones = result.geometry.getAttribute('skinIndex');
  for (let v = 0; v < before.count; v++) {
    let sum = 0;
    const bones = new Set<number>();
    for (let k = 0; k < 4; k++) if (before.getComponent(v, k) !== 0) bones.add(beforeBones.getComponent(v, k));
    for (let k = 0; k < 4; k++) {
      sum += before.getComponent(v, k) - after.getComponent(v, k);
      if (k > 0) assert(after.getComponent(v, k) <= after.getComponent(v, k - 1), 'Reduced weights must be written heaviest first');
      if (after.getComponent(v, k) !== 0) assert(bones.has(afterBones.getComponent(v, k)), 'Reduced bones must come from the vertex');
    }
    assert(Math.abs(sum) <= 1e-5, 'Reduced weights must keep the weight sum');
  }
  assert(result.influences >= 1 && result.influences <= 2, 'The level uses at most 2 influences');
  result.geometry.dispose();
  fixture.weights.needsUpdate = true;
  assert.equal(fixture.getSkinInfluences(fixture.mesh), 2, 'Influence count differs');
}

function playBatch(): void {
  const fixture = baked!;
  for (let id = 0, l = skin!.count; id < l; id++) fixture.plain.playAnimationAt(id, 0, (id * 0.37) % 1, 1, LoopRepeat);
}

function fadeBatch(): void {
  const fixture = baked!;
  for (let id = 0, l = skin!.count; id < l; id++) fixture.fading.playAnimationAt(id, 0, (id * 0.37) % 1, 1, LoopRepeat, 0.25);
}

/** A frame of a playing baked crowd: the clock advances and the records prepare (nothing changed, nothing uploads). */
function bakedFrameBatch(): void {
  const fixture = baked!;
  fixture.plain.animationTime += 1 / 60;
  fixture.plain.animationsBuffer!.prepare();
}

function bakedReadBatch(): void {
  const fixture = baked!;
  for (let id = 0, l = skin!.count; id < l; id++) fixture.sink += fixture.plain.getBoneMatricesAt(id, fixture.target)[12];
}

/** Poses of instances whose fade restarts at the current clock (weight 0): the faded-out rows are read too. */
function bakedFadeReadBatch(): void {
  const fixture = baked!;
  for (let id = 0, l = skin!.count; id < l; id++) fixture.sink += fixture.fading.getBoneMatricesAt(id, fixture.target)[12];
}

function bakeClipBatch(): void {
  const fixture = baked!;
  const bake = new fixture.Bake(skin!.rig.skeleton);
  bake.addClip(fixture.clip, 30, skin!.rig.armature);
  bake.dispose();
}

/** A bake of 15 one-second clips at 30 fps and its texture, as an application sets up its clip library before the first draw. */
function bakeLibraryBatch(): void {
  const fixture = baked!;
  const bake = new fixture.Bake(skin!.rig.skeleton);
  for (let i = 0; i < 15; i++) bake.addClip(fixture.clip, 30, skin!.rig.armature);
  fixture.sink += bake.texture === null ? 0 : 1;
  bake.dispose();
}

/** One bone of the shown pose per instance, as attachments read it (playing, half of them `LoopOnce`, many clips). */
function bakedBoneBatch(): void {
  const fixture = baked!;
  for (let id = 0, l = skin!.count; id < l; id++) fixture.sink += fixture.clips.getBoneMatrixAt(id, id % 7, fixture.matrix).elements[12];
}

/** Clip lookup of every instance in a bake of many clips. */
function bakedClipLookupBatch(): void {
  const fixture = baked!;
  for (let id = 0, l = skin!.count; id < l; id++) fixture.sink += fixture.clips.getAnimationClipAt(id);
}

/** Speed changes of every instance in a bake of many clips (clip lookup, shown frame kept). */
function bakedSpeedBatch(): void {
  const fixture = baked!;
  for (let id = 0, l = skin!.count; id < l; id++) fixture.clips.setAnimationSpeedAt(id, 1 + (id & 1) * 0.5);
}

/** Time left of every instance (half `LoopOnce`). Absent from sources without clip-end queries. */
function bakedTimeLeftBatch(): void {
  const fixture = baked!;
  const mesh = fixture.clips;
  for (let id = 0, l = skin!.count; id < l; id++) fixture.sink += Math.min(mesh.getAnimationTimeLeftAt!(id), 1);
}

/** Single bones equal the bones of the whole pose. */
function verifyBakedBones(): void {
  const fixture = baked!;
  const pose = new Float32Array(skin!.boneCount * 16);
  for (const id of [0, 1, 5]) {
    fixture.clips.getBoneMatricesAt(id, pose);
    for (const bone of [0, 7, skin!.boneCount - 1]) {
      const expected = new Matrix4().fromArray(pose, bone * 16).multiply(new Matrix4().copy(skin!.rig.skeleton.boneInverses[bone]).invert())
        .premultiply(fixture.clips.bindMatrixInverse);
      const actual = fixture.clips.getBoneMatrixAt(id, bone, new Matrix4()).elements;
      for (let i = 0; i < 16; i++) assert(Math.abs(actual[i] - expected.elements[i]) <= 1e-4 * Math.max(1, Math.abs(expected.elements[i])), `Bone ${String(bone)} element ${String(i)} differs`);
    }
  }
  for (let id = 0; id < 20; id++) assert.equal(fixture.clips.getAnimationClipAt(id), id % libraryClips, 'Clip lookup differs');
}

/** `setAnimationBake` on a new mesh of the skinning geometry: the skin bounds read the geometry and skin it in every baked frame. */
function bakeBoundsBatch(): void {
  const fixture = baked!;
  const mesh = new runtime.InstancedMesh2(skin!.mesh.geometry, material, { capacity: 1 });
  (mesh as unknown as SkinnedMeshApi).initSkeleton(skin!.rig.skeleton, false);
  (mesh as unknown as BakedMeshApi).setAnimationBake(fixture.bake);
  mesh.dispose();
}

/** Skin bounds of a bake of many short clips on a new mesh: every baked frame with the default method of the measured source. */
function bakeLibraryBoundsBatch(): void {
  const fixture = baked!;
  const mesh = new runtime.InstancedMesh2(skin!.mesh.geometry, material, { capacity: 1 });
  (mesh as unknown as SkinnedMeshApi).initSkeleton(skin!.rig.skeleton, false);
  (mesh as unknown as BakedMeshApi).setAnimationBake(fixture.library);
  mesh.dispose();
}

/** The same bake with the other crossfade setting: the records are recreated, the baked bounds stay. */
function crossFadeToggleBatch(): void {
  const fixture = baked!;
  fixture.crossFade = fixture.crossFade === 0 ? 1 : 0;
  fixture.toggled.setAnimationBake(fixture.bake, fixture.crossFade);
}

/** One ray through every instance of the playing crowd (all at the origin, so every instance is a candidate). */
function bakedRaycastBatch(): void {
  const fixture = baked!;
  fixture.hits.length = 0;
  fixture.raycaster.intersectObject(fixture.plain as unknown as Object3D, false, fixture.hits);
}

/** Hits name instances of the crowd at finite positive distances; the sphere raycast hits each instance once. */
function verifyBakedRaycast(): void {
  const fixture = baked!;
  playBatch();
  bakedRaycastBatch();
  const ids = new Set(fixture.hits.map((hit) => hit.instanceId));
  assert(ids.size > 0, 'The ray must hit the crowd');
  assert(fixture.hits.every((hit) => hit.instanceId !== undefined && hit.instanceId < skin!.count && Number.isFinite(hit.distance) && hit.distance > 0), 'Hits must name instances at finite positive distances');
  console.info(`baked raycast: ${String(fixture.hits.length)} hits on ${String(ids.size)} of ${String(skin!.count)} instances`);
}

/** Baked poses at frame times equal `Skeleton.boneMatrices` of the mixer at the same clip time. */
function verifyBaked(): void {
  const fixture = baked!;
  const rig = skin!.rig;
  for (const sample of [0, 7, 30]) {
    fixture.plain.animationTime = 0;
    fixture.plain.playAnimationAt(0, 0, sample / 30, 0, LoopOnce);
    skin!.action.time = sample / 30;
    skin!.mixer.update(0);
    rig.armature.updateMatrixWorld(true);
    rig.skeleton.update();
    const expected = rig.skeleton.boneMatrices as Float32Array;
    const actual = fixture.plain.getBoneMatricesAt(0, fixture.target);
    for (let i = 0; i < expected.length; i++) assert(Math.abs(actual[i] - expected[i]) <= 1e-4 * Math.max(1, Math.abs(expected[i])), `Baked pose element ${String(i)} differs`);
  }
}

function setBonesBatch(): void {
  const fixture = skin!;
  for (let id = 0; id < fixture.count; id++) fixture.api.setBonesAt(id);
}

function setExcludedBonesBatch(): void {
  const fixture = skin!;
  for (let id = 0; id < fixture.count; id++) fixture.api.setBonesAt(id, true, fixture.rig.excluded);
}

function setBonesFromWorldBatch(): void {
  const fixture = skin!;
  for (let id = 0; id < fixture.count; id++) fixture.api.setBonesAt(id, false);
}

function poseLibraryBatch(): void {
  const fixture = skin!;
  const size = fixture.boneCount * 16;
  for (let id = 0; id < fixture.count; id++) fixture.api.setBoneMatricesAt(id, fixture.library, (id & 31) * size);
}

function copyBonesBatch(): void {
  const fixture = skin!;
  for (let id = 1; id < fixture.count; id++) fixture.api.copyBonesAt(id, 0);
}

/** One mixer, time per instance: the pattern for crowds playing one clip at different phases. */
function mixerBatch(): void {
  const fixture = skin!;
  for (let id = 0; id < fixture.count; id++) {
    fixture.action.time = (id * 0.37) % 1;
    fixture.mixer.update(0);
    fixture.api.setBonesAt(id);
  }
}

/** three.js equivalent per instance: hierarchy update, `Skeleton.update` and a copy of `boneMatrices`. */
function threeReferenceBatch(): void {
  const fixture = skin!;
  const size = fixture.boneCount * 16;
  for (let id = 0; id < fixture.count; id++) {
    fixture.rig.armature.updateMatrixWorld(true);
    fixture.rig.skeleton.update();
    fixture.reference.set(fixture.rig.skeleton.boneMatrices as Float32Array, id * size);
  }
}

function rigidSelection(): void {
  skin!.rigid.performFrustumCulling(skin!.view);
}

function skinnedSelection(): void {
  skin!.oneBone.performFrustumCulling(skin!.view);
}

/** 1000 `updateMatrixWorld` calls of a skinned mesh without children, the per-frame scene traversal cost of one mesh. */
function skinnedUpdateMatrixWorldBatch(): void {
  const mesh = skin!.oneBone;
  for (let i = 0; i < 1000; i++) mesh.updateMatrixWorld(true);
}

function skinnedBVHSelection(): void {
  skin!.bvh.performFrustumCulling(skin!.view);
}

/** The skinned BVH mesh (two-bone strip, skin attributes) moved by ±0.5 along x before each selection, as a moving crowd container. */
function movingSkinnedBVHSelection(): void {
  const fixture = skin!;
  const mesh = fixture.bvh;
  mesh.position.x = (fixture.step++ & 1) === 0 ? 0.5 : -0.5;
  mesh.updateMatrixWorld(true);
  mesh.performFrustumCulling(fixture.view);
}

/** Captured poses equal `Skeleton.boneMatrices` after a hierarchy update; skinned and rigid selections agree. */
function verifySkinning(): void {
  const fixture = skin!;
  fixture.action.time = 0.5;
  fixture.mixer.update(0);
  fixture.api.setBonesAt(fixture.count - 1);
  fixture.rig.armature.updateMatrixWorld(true);
  fixture.rig.skeleton.update();
  const expected = fixture.rig.skeleton.boneMatrices as Float32Array;
  const actual = fixture.api.getBoneMatricesAt(fixture.count - 1, new Float32Array(expected.length));
  for (let i = 0; i < expected.length; i++) assert(Math.abs(actual[i] - expected[i]) <= 1e-5 * Math.max(1, Math.abs(expected[i])), `Pose element ${String(i)} differs`);
  rigidSelection();
  skinnedSelection();
  assert(fixture.rigid.count > 0 && fixture.rigid.count < selectionInstances, 'Selection must be partial');
  assert.equal(fixture.oneBone.count, fixture.rigid.count, 'Skinned selection differs from rigid selection with equal bounds');
  const tree = fixture.bvh.bvh;
  fixture.bvh.bvh = null;
  fixture.bvh.performFrustumCulling(fixture.view);
  const linear = new Set(fixture.bvh._indexBuffer.array.subarray(0, fixture.bvh.count));
  fixture.bvh.bvh = tree;
  skinnedBVHSelection();
  const selected = new Set(fixture.bvh._indexBuffer.array.subarray(0, fixture.bvh.count));
  assert(linear.size > 0, 'Skinned linear selection must not be empty');
  for (const id of linear) assert(selected.has(id), `Skinned BVH selection misses instance ${String(id)} of the linear selection`);
  assert(fixture.bvh.count < selectionInstances, 'Skinned BVH selection must be partial');
  movingSkinnedBVHSelection();
  assert(fixture.bvh.count > 0 && fixture.bvh.count < selectionInstances, 'Moving BVH selection must be partial');
  fixture.bvh.position.x = 0;
  fixture.bvh.updateMatrixWorld(true);
}

interface MorphMeshApi {
  setMorphAt(id: number, object: Mesh): void;
  getMorphAt(id: number, object?: Mesh): Mesh;
}

/**
 * Morph fixtures per target count (1, 8, 52): a geometry with that many relative targets, `BENCH_INSTANCES` instances (default
 * 10000) of InstancedMesh2 and of the three.js InstancedMesh reference, 64 source meshes with distinct influences and a target
 * mesh for reads.
 */
function createMorphFixtures() {
  const count = activeInstances > 0 ? activeInstances : 10000;
  return [1, 8, 52].map((targets) => {
    const morphGeometry = new BoxGeometry();
    const vertices = morphGeometry.getAttribute('position').count;
    morphGeometry.morphAttributes.position = Array.from({ length: targets }, () => new Float32BufferAttribute(new Float32Array(vertices * 3), 3));
    morphGeometry.morphTargetsRelative = true;
    const mesh = new runtime.InstancedMesh2(morphGeometry, material, { capacity: count });
    mesh.addInstances(count);
    const reference = new InstancedMesh(morphGeometry, material, count);
    const sources = Array.from({ length: 64 }, (_, k) => {
      const source = new Mesh(morphGeometry);
      const influences = source.morphTargetInfluences as number[];
      for (let i = 0; i < targets; i++) influences[i] = ((k * 31 + i * 7) % 97) / 97;
      return source;
    });
    const target = new Mesh(morphGeometry);
    const api = mesh as unknown as MorphMeshApi;
    const write = (): void => {
      for (let id = 0; id < count; id++) api.setMorphAt(id, sources[id & 63]);
    };
    const read = (): void => {
      for (let id = 0; id < count; id++) api.getMorphAt(id, target);
    };
    const writeReference = (): void => {
      for (let id = 0; id < count; id++) reference.setMorphAt(id, sources[id & 63]);
    };
    /** Every instance's weights equal the three.js InstancedMesh morph texture without its base column. */
    const verify = (): void => {
      write();
      writeReference();
      const data = (reference.morphTexture as NonNullable<InstancedMesh['morphTexture']>).image.data as Float32Array;
      for (let id = 0; id < count; id++) {
        const influences = api.getMorphAt(id, target).morphTargetInfluences as number[];
        for (let i = 0; i < targets; i++) assert.equal(influences[i], data[id * (targets + 1) + 1 + i], `Weight ${String(i)} of instance ${String(id)} differs`);
      }
    };
    return { count, targets, write, read, writeReference, verify, dispose: (): void => {
      mesh._matrixBuffer.adapter.dispose();
      mesh._indexBuffer.adapter.dispose();
      mesh._adapter.dispose();
      (mesh as unknown as { _morphBuffer: { adapter: { dispose(): void } } | null })._morphBuffer?.adapter.dispose();
      reference.dispose();
      morphGeometry.dispose();
    } };
  });
}

const morphs = morph ? createMorphFixtures() : null;

interface MorphBakeApi {
  readonly targetCount: number;
  addClip(clip: AnimationClip, framesPerSecond?: number): number;
  getClipFrames(clip: number): Float32Array;
  toData(): unknown;
  getVertexTexture(geometry: BufferGeometry): { image: { data: Float32Array } };
  dispose(): void;
}

interface MorphBakeConstructor {
  new (mesh: Mesh): MorphBakeApi;
  fromData(mesh: Mesh, data: unknown): MorphBakeApi;
}

interface MorphBakedMeshApi extends MorphMeshApi {
  animationTime: number;
  readonly animationsBuffer: { prepare(): void } | null;
  setAnimationBake(bake: MorphBakeApi | null, crossFade?: number): void;
  playAnimationAt(id: number, clip: number, time?: number, speed?: number, loop?: AnimationActionLoopStyles, fadeDuration?: number): void;
  getMorphAt(id: number, target: Mesh): Mesh;
}

const morphTargets = 8;

/**
 * Baked morph fixture (`BENCH_SUITE=morph`, `BENCH_BAKED=1`): a sphere of 1,617 vertices with 8 relative position and normal
 * targets, a one-second clip of every weight (keys at 0, 0.5 and 1 s) baked at 30 fps, `BENCH_INSTANCES` instances (default 10000)
 * playing it, and the same instances written from one mixer with `setMorphAt`. `null` without `BENCH_BAKED`.
 */
function createMorphBakeFixture() {
  if (!bakedAnimation) return null;
  const Bake = runtime.MorphAnimationBake as unknown as MorphBakeConstructor;
  const count = activeInstances > 0 ? activeInstances : 10000;
  const morphGeometry = new SphereGeometry(1, 48, 32);
  const position = morphGeometry.getAttribute('position');
  const normal = morphGeometry.getAttribute('normal');
  const vertices = position.count;
  const positions: Float32BufferAttribute[] = [];
  const normals: Float32BufferAttribute[] = [];
  for (let t = 0; t < morphTargets; t++) {
    const positionData = new Float32Array(vertices * 3);
    const normalData = new Float32Array(vertices * 3);
    for (let i = 0; i < vertices; i++) {
      const band = 0.1 * Math.sin((position.getY(i) * (t + 2) + t) * 5);
      for (let k = 0; k < 3; k++) positionData[i * 3 + k] = normal.getComponent(i, k) * band;
      normalData[i * 3] = 0.05 * (t % 3 - 1);
    }
    positions.push(new Float32BufferAttribute(positionData, 3));
    normals.push(new Float32BufferAttribute(normalData, 3));
  }
  morphGeometry.morphAttributes.position = positions;
  morphGeometry.morphAttributes.normal = normals;
  morphGeometry.morphTargetsRelative = true;
  const source = new Mesh(morphGeometry);
  source.name = 'morph';
  const keys: number[] = [];
  for (let key = 0; key < 3; key++) for (let t = 0; t < morphTargets; t++) keys.push(key === 1 ? ((t * 5) % 8) / 8 : ((t * 3) % 8) / 8);
  const clip = new ThreeAnimationClip('wave', 1, [new NumberKeyframeTrack('morph.morphTargetInfluences', [0, 0.5, 1], keys)]);
  const bake = new Bake(source);
  bake.addClip(clip, 30);
  const data = bake.toData();
  const playing = new runtime.InstancedMesh2(morphGeometry, material, { capacity: count });
  playing.addInstances(count);
  const api = playing as unknown as MorphBakedMeshApi;
  api.setAnimationBake(bake);
  const fadingMesh = new runtime.InstancedMesh2(morphGeometry, material, { capacity: count });
  fadingMesh.addInstances(count);
  const fading = fadingMesh as unknown as MorphBakedMeshApi;
  fading.setAnimationBake(bake, fadeLevel);
  for (let id = 0; id < count; id++) fading.playAnimationAt(id, 0, (id * 0.37) % 1, 1, LoopRepeat, 0.25);
  const captured = new runtime.InstancedMesh2(morphGeometry, material, { capacity: count });
  captured.addInstances(count);
  const mixer = new AnimationMixer(source);
  const action = mixer.clipAction(clip);
  action.play();
  return { Bake, count, vertices, morphGeometry, source, clip, bake, data, playing, api, fading, captured, mixer, action, target: new Mesh(morphGeometry), sink: 0 };
}

const morphBake = morph ? createMorphBakeFixture() : null;

/** The CPU way a baked crowd replaces: one mixer set to every instance's time, then `setMorphAt`. */
function morphMixerBatch(): void {
  const fixture = morphBake!;
  const api = fixture.captured as unknown as MorphMeshApi;
  for (let id = 0; id < fixture.count; id++) {
    fixture.action.time = (id * 0.37) % 1;
    fixture.mixer.update(0);
    api.setMorphAt(id, fixture.source);
  }
}

function morphPlayBatch(): void {
  const fixture = morphBake!;
  for (let id = 0; id < fixture.count; id++) fixture.api.playAnimationAt(id, 0, (id * 0.37) % 1, 1, LoopRepeat);
}

function morphFadeBatch(): void {
  const fixture = morphBake!;
  for (let id = 0; id < fixture.count; id++) fixture.fading.playAnimationAt(id, 0, (id * 0.37) % 1, 1, LoopRepeat, 0.25);
}

/** Weights of instances whose fade restarts at the current clock (weight 0): the faded-out rows are read too. */
function morphFadeReadBatch(): void {
  const fixture = morphBake!;
  for (let id = 0; id < fixture.count; id++) fixture.sink += (fixture.fading.getMorphAt(id, fixture.target).morphTargetInfluences as number[])[3];
}

/** A frame of a playing morph crowd: the clock advances and the records prepare (nothing changed, nothing uploads). */
function morphBakedFrameBatch(): void {
  const fixture = morphBake!;
  fixture.api.animationTime += 1 / 60;
  fixture.api.animationsBuffer!.prepare();
}

function morphBakedReadBatch(): void {
  const fixture = morphBake!;
  for (let id = 0; id < fixture.count; id++) fixture.sink += (fixture.api.getMorphAt(id, fixture.target).morphTargetInfluences as number[])[3];
}

function morphAddClipBatch(): void {
  const fixture = morphBake!;
  const bake = new fixture.Bake(fixture.source);
  bake.addClip(fixture.clip, 30);
  bake.dispose();
}

/** Vertex frames of the sphere for a bake restored from data: every frame morphed on the CPU, its bounds and its texture. */
function morphVertexFramesBatch(): void {
  const fixture = morphBake!;
  const bake = fixture.Bake.fromData(fixture.source, fixture.data);
  fixture.sink += bake.getVertexTexture(fixture.morphGeometry).image.data[3];
  bake.dispose();
}

/**
 * Shown weights at frame times equal the mixer influences; position sums of the vertex frames equal the targets weighted by the
 * baked weights.
 */
function verifyMorphBake(): void {
  const fixture = morphBake!;
  const influences = fixture.source.morphTargetInfluences as number[];
  for (const sample of [0, 7, 15, 30]) {
    fixture.api.animationTime = 0;
    fixture.api.playAnimationAt(0, 0, sample / 30, 0, LoopOnce);
    fixture.action.time = sample / 30;
    fixture.mixer.update(0);
    const shown = fixture.api.getMorphAt(0, fixture.target).morphTargetInfluences as number[];
    for (let t = 0; t < morphTargets; t++) assert(Math.abs(shown[t] - influences[t]) <= 1e-6, `Baked weight ${String(t)} of frame ${String(sample)} differs`);
  }
  const weights = fixture.bake.getClipFrames(0);
  const sums = fixture.bake.getVertexTexture(fixture.morphGeometry).image.data;
  const targets = fixture.morphGeometry.morphAttributes.position as Float32BufferAttribute[];
  for (const sample of [3, 20]) {
    for (const vertex of [0, 500, fixture.vertices - 1]) {
      let expected = 0;
      for (let t = 0; t < morphTargets; t++) expected += weights[sample * morphTargets + t] * targets[t].getX(vertex);
      assert(Math.abs(sums[(sample * fixture.vertices + vertex) * 8] - expected) <= 1e-5, `Vertex frame ${String(sample)} of vertex ${String(vertex)} differs`);
    }
  }
  morphPlayBatch();
}

function disposeMorphBake(): void {
  const fixture = morphBake;
  if (fixture === null) return;
  for (const mesh of [fixture.playing, fixture.captured]) {
    mesh._matrixBuffer.adapter.dispose();
    mesh._indexBuffer.adapter.dispose();
    mesh._adapter.dispose();
    const buffers = mesh as unknown as { _morphBuffer: { adapter: { dispose(): void } } | null; _animationBuffer: { adapter: { dispose(): void } } | null };
    buffers._morphBuffer?.adapter.dispose();
    buffers._animationBuffer?.adapter.dispose();
  }
  fixture.bake.dispose();
  fixture.morphGeometry.dispose();
}

interface UniformMeshApi {
  initUniformsPerInstance(schema: { fragment: Record<string, string> }): Record<string, object | undefined> | undefined;
  setUniformAt(id: number, location: object, value: number | Color | Matrix4): void;
  getUniformAt(id: number, location: object, target?: Color | Matrix4): number;
}

/** Sum of the float reads, checked after the run so the reads cannot be eliminated. */
let uniformSink = 0;

/**
 * Per-instance uniform fixture: `BENCH_INSTANCES` instances (default 10000) with a `float`, a `vec3` and a `mat4` uniform written
 * and read through locations, and 64 source values per type (matrices with rotation and nonuniform scale). `setColorAt` and
 * `setMatrixAt` are same-size references.
 */
function createUniformFixture() {
  const count = activeInstances > 0 ? activeInstances : 10000;
  const mesh = new runtime.InstancedMesh2(geometry, material, { capacity: count });
  mesh.addInstances(count);
  const api = mesh as unknown as UniformMeshApi;
  const locations = api.initUniformsPerInstance({ fragment: { f: 'float', c: 'vec3', m: 'mat4' } });
  const floats = Array.from({ length: 64 }, (_, k) => (k * 37 % 64) / 32 - 1);
  const colors = Array.from({ length: 64 }, (_, k) => new Color((k % 7) / 7, (k % 11) / 11, (k % 13) / 13));
  const matrices = Array.from({ length: 64 }, (_, k) => new Matrix4().compose(
    new Vector3(k, -k * 0.5, k * 0.25), new Quaternion(k % 3, 1, k % 5, 2).normalize(), new Vector3(1 + k % 4, -0.5, 2 + k % 3)
  ));
  const color = new Color();
  const matrix = new Matrix4();
  const location = (name: string): object => {
    const result = locations?.[name];
    assert(result !== undefined, `The measured source returns no location of ${name} from initUniformsPerInstance`);
    return result;
  };
  const f = location('f');
  const c = location('c');
  const m = location('m');
  return {
    count,
    writeFloat: (): void => {
      for (let id = 0; id < count; id++) api.setUniformAt(id, f, floats[id & 63]);
    },
    writeColor: (): void => {
      for (let id = 0; id < count; id++) api.setUniformAt(id, c, colors[id & 63]);
    },
    writeMatrix: (): void => {
      for (let id = 0; id < count; id++) api.setUniformAt(id, m, matrices[id & 63]);
    },
    /** The legacy `uniforms` example pattern: every instance writes several uniforms in turn. */
    writeMixed: (): void => {
      for (let id = 0; id < count; id++) {
        api.setUniformAt(id, f, floats[id & 63]);
        api.setUniformAt(id, c, colors[id & 63]);
        api.setUniformAt(id, m, matrices[id & 63]);
      }
    },
    readFloat: (): void => {
      let sum = 0;
      for (let id = 0; id < count; id++) sum += api.getUniformAt(id, f);
      uniformSink += sum;
    },
    readColor: (): void => {
      for (let id = 0; id < count; id++) api.getUniformAt(id, c, color);
    },
    readMatrix: (): void => {
      for (let id = 0; id < count; id++) api.getUniformAt(id, m, matrix);
    },
    referenceColor: (): void => {
      for (let id = 0; id < count; id++) mesh.setColorAt(id, colors[id & 63]);
    },
    referenceMatrix: (): void => {
      for (let id = 0; id < count; id++) mesh.setMatrixAt(id, matrices[id & 63]);
    },
    /** Every instance reads back the float32 rounding of its source values; `toArray` only ever receives typed arrays, as in the timed path. */
    verify(): void {
      this.writeMixed();
      for (let id = 0; id < count; id++) {
        assert.equal(api.getUniformAt(id, f), Math.fround(floats[id & 63]), `Float of instance ${String(id)} differs`);
        api.getUniformAt(id, c, color);
        const source = colors[id & 63];
        assert.deepEqual([color.r, color.g, color.b], [Math.fround(source.r), Math.fround(source.g), Math.fround(source.b)], `Color of instance ${String(id)} differs`);
        api.getUniformAt(id, m, matrix);
        assert.deepEqual(matrix.elements, Array.from(new Float32Array(matrices[id & 63].elements)), `Matrix of instance ${String(id)} differs`);
      }
    },
    dispose: (): void => {
      mesh._matrixBuffer.adapter.dispose();
      mesh._indexBuffer.adapter.dispose();
      mesh._adapter.dispose();
      (mesh as unknown as { _uniformBuffer: { adapter: { dispose(): void } } | null })._uniformBuffer?.adapter.dispose();
      mesh._colorBuffer?.adapter.dispose();
    }
  };
}

const uniformFixture = uniforms ? createUniformFixture() : null;

const bench = new Bench({
  time: context.time, iterations: context.iterations,
  warmupTime: context.warmupTime, warmupIterations: context.warmupIterations,
  retainSamples: false
});
if (uniforms) {
  const fixture = uniformFixture!;
  fixture.verify();
  const label = `${String(fixture.count)} instances`;
  bench.add(`setUniformAt float (${label})`, fixture.writeFloat);
  bench.add(`setUniformAt vec3 Color (${label})`, fixture.writeColor);
  bench.add(`setUniformAt mat4 (${label})`, fixture.writeMatrix);
  bench.add(`setUniformAt float, vec3 and mat4 per instance (${label})`, fixture.writeMixed);
  bench.add(`getUniformAt float (${label})`, fixture.readFloat);
  bench.add(`getUniformAt vec3 with a target (${label})`, fixture.readColor);
  bench.add(`getUniformAt mat4 with a target (${label})`, fixture.readMatrix);
  bench.add(`reference: setColorAt (${label})`, fixture.referenceColor);
  bench.add(`reference: setMatrixAt (${label})`, fixture.referenceMatrix);
} else if (morph) {
  for (const fixture of morphs!) {
    fixture.verify();
    const label = `${String(fixture.count)} instances, ${String(fixture.targets)} targets`;
    bench.add(`setMorphAt (${label})`, fixture.write);
    bench.add(`getMorphAt with a target (${label})`, fixture.read);
    bench.add(`three.js reference: InstancedMesh.setMorphAt (${label})`, fixture.writeReference);
  }
  if (morphBake !== null) {
    verifyMorphBake();
    const label = `${String(morphBake.count)} instances, ${String(morphTargets)} targets`;
    bench.add(`morph baked: mixer time + setMorphAt per instance (${label})`, morphMixerBatch);
    bench.add(`morph baked: playAnimationAt (${label})`, morphPlayBatch);
    bench.add(`morph baked: frame of a playing crowd, clock + records prepare (${label})`, morphBakedFrameBatch);
    bench.add(`morph baked: getMorphAt of playing instances (${label})`, morphBakedReadBatch);
    bench.add(`morph baked: playAnimationAt with crossfade (${label})`, morphFadeBatch);
    bench.add(`morph baked: getMorphAt of fading instances (${label})`, morphFadeReadBatch);
    bench.add(`morph baked: addClip, 1 s at 30 fps (${String(morphTargets)} targets)`, morphAddClipBatch);
    bench.add(`morph baked: vertex frames of a geometry (${String(morphBake.vertices)} vertices, normals, 31 frames)`, morphVertexFramesBatch);
  }
} else if (skinning) {
  const fixture = skin!;
  verifySkinning();
  const label = `${String(fixture.count)} instances, ${String(fixture.boneCount)} bones`;
  bench.add(`setBonesAt (${label})`, setBonesBatch);
  bench.add(`setBonesAt with ${String(fixture.rig.excluded.size)} excluded bones (${label})`, setExcludedBonesBatch);
  bench.add(`setBonesAt from matrixWorld (${label})`, setBonesFromWorldBatch);
  bench.add(`setBoneMatricesAt from a pose library (${label})`, poseLibraryBatch);
  bench.add(`copyBonesAt (${label})`, copyBonesBatch);
  bench.add(`mixer time + setBonesAt per instance (${label})`, mixerBatch);
  bench.add(`three.js reference: updateMatrixWorld + Skeleton.update + copy (${label})`, threeReferenceBatch);
  bench.add(`linear selection, rigid (${String(selectionInstances)} instances)`, rigidSelection);
  bench.add(`linear selection, skinned (${String(selectionInstances)} instances)`, skinnedSelection);
  bench.add('skinned mesh updateMatrixWorld (1000 calls)', skinnedUpdateMatrixWorldBatch);
  bench.add(`BVH selection, skinned (${String(selectionInstances)} instances)`, skinnedBVHSelection);
  bench.add(`BVH selection, skinned, mesh moved per selection (${String(selectionInstances)} instances)`, movingSkinnedBVHSelection);
  if (baked !== null) {
    verifyBaked();
    bench.add(`baked: playAnimationAt (${label})`, playBatch);
    bench.add(`baked: playAnimationAt with crossfade (${label})`, fadeBatch);
    bench.add(`baked: frame of a playing crowd, clock + records prepare (${label})`, bakedFrameBatch);
    bench.add(`baked: getBoneMatricesAt (${label})`, bakedReadBatch);
    bench.add(`baked: getBoneMatricesAt of fading instances (${label})`, bakedFadeReadBatch);
    bench.add(`baked: addClip, 1 s at 30 fps (${String(fixture.boneCount)} bones)`, bakeClipBatch);
    bench.add(`baked: 15 clips of 1 s at 30 fps and the texture (${String(fixture.boneCount)} bones)`, bakeLibraryBatch);
    verifyBakedBones();
    bench.add(`baked: getBoneMatrixAt, one bone (${label}, ${String(libraryClips)} clips)`, bakedBoneBatch);
    bench.add(`baked: getAnimationClipAt (${label}, ${String(libraryClips)} clips)`, bakedClipLookupBatch);
    bench.add(`baked: setAnimationSpeedAt (${label}, ${String(libraryClips)} clips)`, bakedSpeedBatch);
    if (baked.clips.getAnimationTimeLeftAt !== undefined) bench.add(`baked: getAnimationTimeLeftAt (${label}, ${String(libraryClips)} clips)`, bakedTimeLeftBatch);
    verifyBakedRaycast();
    bench.add(`baked: setAnimationBake bounds of a new mesh (${String(fixture.boneCount)} bones, 31 frames)`, bakeBoundsBatch);
    bench.add(`baked: setAnimationBake bounds of a new mesh (${String(fixture.boneCount)} bones, ${String(libraryClips)} clips)`, bakeLibraryBoundsBatch);
    bench.add(`baked: setAnimationBake crossFade toggle, same bake (${label})`, crossFadeToggleBatch);
    bench.add(`baked: raycast of a playing crowd, every instance a candidate (${label})`, bakedRaycastBatch);
    if (influence !== null) {
      verifyInfluences();
      const levelLabel = `${String(influence.weights.count)} vertices, ${String(influence.level.index!.count / 3)} triangles`;
      bench.add(`skin influences: reduceSkinInfluences of a coarse level keeping every vertex (${levelLabel}, 31 frames)`, reduceLevelBatch);
      bench.add(`skin influences: count after a weight update (${levelLabel})`, countRescanBatch);
      bench.add('skin influences: count of 10000 unchanged draws', countCachedBatch);
    }
  }
} else if (attributeRanges) {
  assert(activeInstances <= 150, 'Attribute range benchmark requires at most 150 instances');
  prepareAttributeBatch();
  verifyAttributeBatch();
  bench.add(`attribute preparation (${fallback ? 'fallback' : 'webgpu'}, ${dirty ? 'dirty' : 'unchanged'} batch)`, prepareAttributeBatch);
} else if (history) {
  assert(activeInstances > 0, 'History benchmark requires BENCH_INSTANCES > 0');
  for (const mesh of drawFixtures) (mesh._adapter as unknown as HistoryAdapter).getPreviousMatrix();
  historyBatch();
  historyBatch();
  verifyHistory();
  if (!fallback) {
    historyUploadedElements();
    console.info(`previous-matrix elements queued per frame: ${historyUploadedElements() ?? 'not observable without a device'} of ${drawFixtures.length * drawFixtures[0]._matrixBuffer.array.length}`);
  }
  console.info(`history CPU bytes besides previous buffers: ${historyCpuBytes()}`);
  bench.add(`history capture and publication (${fallback ? 'fallback' : 'webgpu'}, ${activeInstances} instances, ${movingInstances} moving)`, historyBatch);
} else if (dataUploads) {
  assert(activeInstances > 0 && movingInstances > 0, 'Data upload benchmark requires BENCH_INSTANCES > 0 and BENCH_MOVING > 0');
  dataUploadBatch();
  dataUploadBatch();
  verifyDataUploads();
  if (!fallback) console.info(`matrix elements queued per frame: ${(drawFixtures[0]._matrixBuffer as unknown as ScatterLog).uploadedVersion === undefined ? uploadedElements : 'not observable without a device'} of ${drawFixtures.length * drawFixtures[0]._matrixBuffer.array.length} in ${uploadCalls} buffers`);
  console.info(`partialUpdate: ${partialUpdateSetting ?? 'source default'}`);
  bench.add(`matrix writes and upload preparation (${fallback ? 'fallback' : 'webgpu'}, ${activeInstances} instances, ${movingInstances} moving)`, dataUploadBatch);
} else if (drawPreparation) {
  assert(activeInstances > 0, 'Draw preparation benchmark requires BENCH_INSTANCES > 0');
  prepareDrawBatch();
  verifyDrawPreparation();
  bench.add(`draw selection and preparation (${fallback ? 'fallback' : 'webgpu'}, ${activeInstances} instances${drawsPerMesh > 1 ? `, ${drawsPerMesh} draws per mesh` : ''})`, prepareDrawBatch);
} else if (nodeResources) {
  bench.add(`node cache and preparation (${fallback ? 'fallback' : 'webgpu'}, ${dirty ? 'dirty' : 'unchanged'} batch)`, prepareNodeBatch);
  prepareNodeBatch();
  verifyNodeBatch();
} else {
  bench.add('construct empty meshes (batch)', constructBatch, { afterEach: verifyBatch });
  bench.add('prepare empty draws (batch)', prepareBatch, { afterEach: verifyDrawBatch });
}
/** `BENCH_CASES`: semicolon-separated substrings of task names; only matching tasks run (validation still runs in full). */
const caseFilters = (process.env['BENCH_CASES'] ?? '').split(';').map((value) => value.trim()).filter((value) => value.length > 0);
if (caseFilters.length > 0) {
  for (const task of bench.tasks.slice()) if (!caseFilters.some((filter) => task.name.includes(filter))) bench.remove(task.name);
  assert(bench.tasks.length > 0, 'BENCH_CASES matches no task');
}
try {
  await bench.run();
  if (uniforms) {
    uniformFixture!.verify();
    assert(Number.isFinite(uniformSink));
  } else if (morph) {
    for (const fixture of morphs!) fixture.verify();
    if (morphBake !== null) {
      verifyMorphBake();
      assert(Number.isFinite(morphBake.sink));
    }
  } else if (skinning) {
    verifySkinning();
    if (baked !== null) {
      verifyBaked();
      assert(Number.isFinite(baked.sink));
    }
    if (influence !== null) {
      verifyInfluences();
      assert(Number.isFinite(influence.sink));
    }
  } else if (attributeRanges) verifyAttributeBatch();
  else if (history) verifyHistory();
  else if (dataUploads) verifyDataUploads();
  else if (drawPreparation) verifyDrawPreparation();
  else if (nodeResources) verifyNodeBatch();
  const measurements = bench.tasks.map((task) => {
    const result = task.result;
    if (result.state === 'errored') throw result.error;
    assert(result.state === 'completed', `Incomplete benchmark: ${task.name}`);
    return { name: task.name, meanMs: result.latency.mean, rme: result.latency.rme, samples: result.latency.samplesCount };
  });
  const fingerprint = createHash('sha256');
  for (const file of ['benchmarks/index.ts', 'benchmarks/results.ts', 'benchmarks/skinning-fixture.ts']) fingerprint.update(readFileSync(file));
  const report = parseReport({ schema: 1, fingerprint: fingerprint.digest('hex'), context, measurements });
  const destination = resolve(process.env['BENCH_OUTPUT'] ?? 'benchmarks/results/current.json');
  mkdirSync(dirname(destination), { recursive: true });
  writeFileSync(destination, `${JSON.stringify(report, null, 2)}\n`);
  for (const item of report.measurements) console.info(`${item.name}: ${item.meanMs.toFixed(3)} ms/batch, ${(1000 / item.meanMs).toFixed(1)} batches/sec, RME ${item.rme.toFixed(2)}%`);
  console.info(`CPU scaffold construction/preparation only; results: ${destination}`);
} finally {
  for (const mesh of drawFixtures) {
    mesh._adapter.dispose();
    mesh._matrixBuffer.adapter.dispose();
    mesh._indexBuffer.adapter.dispose();
  }
  if (morph) for (const fixture of morphs!) fixture.dispose();
  disposeMorphBake();
  uniformFixture?.dispose();
  runtime.uninstallInstancedRenderer();
  geometry.dispose();
  material.dispose();
}
