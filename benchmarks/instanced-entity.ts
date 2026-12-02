import { createAllocatedBuffer } from '../tests/helpers/createAllocatedBuffer.js';
import { ownInstances } from '../tests/helpers/ownInstances.js';
import { matrixItemSize, readRows, writeRows } from '../tests/helpers/affineRows.js';
import { classicRenderer } from '../tests/helpers/classicRenderer.js';
import { prepareBufferContext } from '../tests/helpers/prepareBufferContext.js';
import assert from 'node:assert/strict';
import { cpus } from 'node:os';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { Bench } from 'tinybench';
import { Box3, BoxGeometry, Euler, Matrix4, MeshBasicMaterial, Quaternion, Raycaster, Sphere, Vector3 } from 'three';
import { InstancedEntity, InstancedMesh2 } from '../src/index.js';
import type { TemporaryEntity } from '../src/index.js';
import type { WebGLRenderer } from 'three';

/** The compared source may predate the synchronous installation. */
interface InstallApi {
  prepareInstancedRenderer(renderer: WebGLRenderer): void | Promise<void>;
  uninstallInstancedRenderer(): void | Promise<void>;
}

function compatible(library: InstallApi): InstallApi {
  return library;
}

if (process.env['ENTITY_BENCH_COMPARE_ROOT'] !== undefined) {
  await compareLifecycle();
  process.exit(0);
}

prepareBufferContext();

const count = Number(process.env['ENTITY_BENCH_COUNT'] ?? 10000);
assert(Number.isSafeInteger(count) && count > 0);
const owner = ownInstances(Object.assign(Object.create(InstancedMesh2.prototype) as InstancedMesh2, {
  _matrixBuffer: createAllocatedBuffer(matrixItemSize, count),
  bvh: null,
  autoUpdateBVH: false,
  boundingBox: null,
  boundingSphere: null
}));
const entities: InstancedEntity[] = [];
const reference = new Matrix4();
for (let id = 0; id < count; id++) {
  const entity = new InstancedEntity(owner, id, false);
  entity.position.set(id % 31, -(id % 17), id % 7);
  entity.quaternion.setFromEuler(new Euler(0.1, 0.3, -0.2));
  entity.scale.set(id % 2 === 0 ? -2 : 2, 3, 0.5);
  entities.push(entity);
}

function directCompose(): void {
  for (const entity of entities) entity.updateMatrix();
}

function referenceCompose(): void {
  for (const entity of entities) {
    writeRows(reference.compose(entity.position, entity.quaternion, entity.scale), owner._matrixBuffer.array, entity.id * matrixItemSize);
    owner._matrixBuffer.markDirty(entity.id);
  }
}

function positionOnly(): void {
  for (const entity of entities) entity.updateMatrixPosition();
}

function referencePosition(): void {
  for (const entity of entities) {
    const offset = entity.id * matrixItemSize;
    writeRows(readRows(owner._matrixBuffer.array, offset, reference).setPosition(entity.position), owner._matrixBuffer.array, offset);
    owner._matrixBuffer.markDirty(entity.id);
  }
}

referenceCompose();
const expected = owner._matrixBuffer.array.slice();
directCompose();
assert.deepEqual(owner._matrixBuffer.array, expected);
positionOnly();
assert.deepEqual(owner._matrixBuffer.array, expected);
referencePosition();
assert.deepEqual(owner._matrixBuffer.array, expected);

const bench = new Bench({ time: 300, warmupTime: 100, iterations: 32, warmupIterations: 8, retainSamples: false });
const lifecycle = new InstancedMesh2(new BoxGeometry(), new MeshBasicMaterial(), { capacity: count, maxCapacity: count });
function setTransform(entity: TemporaryEntity, id: number): void {
  entity.position.set(id % 31, -(id % 17), id % 7);
  entity.scale.set(-2, 3, 0.5);
}
function preserveTransform(): void {}
function recreate(): void {
  lifecycle.clearInstances();
  lifecycle.addInstances(count, setTransform);
}
function update(): void {
  lifecycle.updateInstances(preserveTransform);
}
function updatePosition(): void {
  lifecycle.updateInstancesPosition(preserveTransform);
}
recreate();
const lifecycleExpected = lifecycle._matrixBuffer.array.slice();
update();
updatePosition();
assert.deepEqual(lifecycle._matrixBuffer.array, lifecycleExpected);
assert.equal(lifecycle._activeInstanceCount, count);
bench.add('lifecycle clear + add callback (temporary entities)', recreate);
bench.add('lifecycle current TRS update (temporary entities)', update);
bench.add('lifecycle position update (temporary entities)', updatePosition);
const bvhMesh = new InstancedMesh2(new BoxGeometry(1, 2, 3), new MeshBasicMaterial(), { capacity: count, maxCapacity: count });
const near: Matrix4[] = [];
const far: Matrix4[] = [];
const rotation = new Euler(0.4, -0.2, 0.7);
for (let id = 0; id < count; id++) {
  const x = (id % 100) * 4, y = Math.floor(id / 100) % 100 * 4, z = Math.floor(id / 10000) * 4;
  near.push(new Matrix4().makeRotationFromEuler(rotation).setPosition(x, y, z));
  far.push(new Matrix4().makeRotationFromEuler(rotation).setPosition(z + 2000, x, y));
}
function placeNear(entity: TemporaryEntity, id: number): void {
  entity.position.setFromMatrixPosition(near[id]);
  entity.quaternion.setFromEuler(rotation);
}
function resetBVH(config: { margin?: number; getBBoxFromBSphere?: boolean }): void {
  bvhMesh.disposeBVH();
  bvhMesh.clearInstances();
  bvhMesh.addInstances(count, placeNear);
  bvhMesh.computeBVH(config);
}
const bvhReference = new Box3();
const bvhMatrix = new Matrix4();
function validateBVH(): void {
  const bvh = bvhMesh.bvh;
  assert(bvh !== null);
  const geometryBox = bvhMesh.geometry.boundingBox;
  assert(geometryBox !== null);
  for (let id = 0; id < count; id++) {
    const leaf: ArrayLike<number> | undefined = bvh.nodes[id]?.box;
    assert(leaf !== undefined, 'Missing BVH leaf');
    bvhReference.copy(geometryBox).applyMatrix4(bvhMesh.getMatrixAt(id, bvhMatrix));
    const min = bvhReference.min, max = bvhReference.max;
    const tolerance = 1e-4 * Math.max(1, Math.abs(min.x), Math.abs(min.y), Math.abs(min.z), Math.abs(max.x), Math.abs(max.y), Math.abs(max.z));
    assert(leaf[0] <= min.x + tolerance && leaf[1] >= max.x - tolerance && leaf[2] <= min.y + tolerance && leaf[3] >= max.y - tolerance
      && leaf[4] <= min.z + tolerance && leaf[5] >= max.z - tolerance, 'BVH leaf does not contain the transformed geometry');
  }
}
for (const sphere of [false, true]) {
  for (const margin of [0, 1]) {
    const config = { getBBoxFromBSphere: sphere, margin };
    bench.add(`BVH computeBVH (${sphere ? 'sphere' : 'box'}, margin ${margin})`, () => {
      bvhMesh.disposeBVH();
      bvhMesh.computeBVH(config);
    }, { beforeAll: () => { resetBVH(config); }, afterAll: validateBVH });
  }
}
for (const margin of [0, 1]) {
  const config = { margin };
  bench.add(`BVH setMatrixAt stationary (margin ${margin})`, () => {
    for (let id = 0; id < count; id++) bvhMesh.setMatrixAt(id, near[id]);
  }, { beforeAll: () => { resetBVH(config); }, afterAll: validateBVH });
  let toFar = true;
  bench.add(`BVH setMatrixAt relocation (margin ${margin})`, () => {
    const target = toFar ? far : near;
    toFar = !toFar;
    for (let id = 0; id < count; id++) bvhMesh.setMatrixAt(id, target[id]);
  }, { beforeAll: () => { resetBVH(config); }, afterAll: validateBVH });
  bench.add(`BVH position update (temporary entities, margin ${margin})`, () => {
    bvhMesh.updateInstancesPosition(preserveTransform);
  }, { beforeAll: () => { resetBVH(config); }, afterAll: validateBVH });
}
bench.add('BVH clear + add callback (insert)', () => {
  bvhMesh.clearInstances();
  bvhMesh.addInstances(count, placeNear);
}, { beforeAll: () => { resetBVH({}); }, afterAll: validateBVH });
bench.add('entity direct compose', directCompose);
bench.add('Matrix4 compose + copy reference', referenceCompose);
bench.add('entity position only', positionOnly);
bench.add('Matrix4 position + copy reference', referencePosition);
const filter = process.env['ENTITY_BENCH_FILTER'];
if (filter !== undefined) {
  for (const task of [...bench.tasks]) if (!task.name.includes(filter)) bench.remove(task.name);
  assert(bench.tasks.length > 0, `No entity benchmarks match ${filter}`);
}
await bench.run();
assert.deepEqual(owner._matrixBuffer.array, expected);
assert.deepEqual(lifecycle._matrixBuffer.array, lifecycleExpected);
console.info(JSON.stringify({ node: process.version, platform: process.platform, cpu: cpus()[0]?.model, count, backend: 'CPU only; no GPU certification' }));
for (const task of bench.tasks) {
  const result = task.result;
  if (result.state === 'errored') throw result.error;
  assert(result.state === 'completed');
  console.info(`${task.name}: ${result.latency.mean.toFixed(3)} ms / ${count} instances; RME ${result.latency.rme.toFixed(2)}%; samples ${result.latency.samplesCount}`);
}
owner._matrixBuffer.adapter.dispose();
lifecycle._matrixBuffer.adapter.dispose();
lifecycle._indexBuffer.adapter.dispose();
lifecycle.geometry.dispose();
lifecycle.material.dispose();
bvhMesh._matrixBuffer.adapter.dispose();
bvhMesh._indexBuffer.adapter.dispose();
bvhMesh.geometry.dispose();
bvhMesh.material.dispose();

async function compareLifecycle(): Promise<void> {
  const size = Number(process.env['ENTITY_BENCH_COUNT'] ?? 100000);
  const includeClear = process.env['ENTITY_BENCH_INCLUDE_CLEAR'] === '1';
  const genericVectors = process.env['ENTITY_BENCH_GENERIC_VECTORS'] === '1';
  assert(Number.isSafeInteger(size) && size > 0);
  const beforeRoot = process.env['ENTITY_BENCH_COMPARE_ROOT'];
  assert(beforeRoot !== undefined, 'ENTITY_BENCH_COMPARE_ROOT is required');
  const afterRoot = process.env['ENTITY_BENCH_SOURCE_ROOT'] ?? '.';
  const before = await import(pathToFileURL(resolve(beforeRoot, 'src/index.ts')).href) as typeof import('../src/index.js');
  const after = await import(pathToFileURL(resolve(afterRoot, 'src/index.ts')).href) as typeof import('../src/index.js');
  await compatible(before).prepareInstancedRenderer(classicRenderer());
  await compatible(after).prepareInstancedRenderer(classicRenderer());
  const previous = new before.InstancedMesh2(new BoxGeometry(), new MeshBasicMaterial(), { capacity: size, maxCapacity: size });
  const candidate = new after.InstancedMesh2(new BoxGeometry(), new MeshBasicMaterial(), { capacity: size, maxCapacity: size });
  if (genericVectors) {
    // three.js on native WebGPU stores `undefined` into a Vector3: its fields become generic and every later write allocates.
    const generic = new Vector3() as unknown as { x: unknown; y: unknown; z: unknown };
    generic.x = undefined;
    generic.y = undefined;
    generic.z = undefined;
  }
  const offCenterSphere = new Sphere(new Vector3(0.25, -0.5, 0.75), 1.5);
  function transform(entity: TemporaryEntity, id: number): void {
    entity.position.set(id % 31, -(id % 17), id % 7);
    entity.scale.set(-2, 3, 0.5);
  }
  function preserve(): void {}
  const identity = new Quaternion();
  const scale = new Vector3(-2, 3, 0.5);
  const matrices: Matrix4[] = [];
  for (let id = 0; id < size; id++) matrices.push(new Matrix4().compose(new Vector3(id % 31, -(id % 17), id % 7), identity, scale));
  const moved = matrices.map((matrix) => matrix.clone().setPosition(new Vector3().setFromMatrixPosition(matrix).addScalar(0.5)));
  // Seeded shuffle: random IDs touch a new cache line per access, unlike sequential loops.
  const shuffled = new Uint32Array(size);
  for (let i = 0; i < size; i++) shuffled[i] = i;
  let seed = 12345;
  for (let i = size - 1; i > 0; i--) {
    seed = (Math.imul(seed, 1103515245) + 12345) >>> 0;
    const j = seed % (i + 1);
    const swap = shuffled[i];
    shuffled[i] = shuffled[j];
    shuffled[j] = swap;
  }
  const movedCount = Math.max(1, Math.floor(size / 10));
  const rays: Raycaster[] = [];
  for (let k = 0; k < 8; k++) rays.push(new Raycaster(new Vector3(-10, -(k * 2 % 17) + 0.1, k % 7 + 0.1), new Vector3(1, 0, 0)));
  const moveSamples = new Map<InstancedMesh2, number>();
  let sink = 0;
  type Mode = 'add' | 'add callback' | 'update' | 'update position' | 'set matrix' | 'set visibility' | 'get matrix' | 'get matrix random'
    | 'set matrix random' | 'bounding box' | 'bounding sphere' | 'bounding sphere off-center' | 'bvh build' | 'bvh move' | 'raycast';
  const modeNames: readonly Mode[] = ['add', 'add callback', 'update', 'update position', 'set matrix', 'set visibility', 'get matrix', 'get matrix random',
    'set matrix random', 'bounding box', 'bounding sphere', 'bounding sphere off-center', 'bvh build', 'bvh move', 'raycast'];
  /** Modes that start from the instances `add callback` places. */
  function populated(mode: Mode): boolean {
    return mode !== 'add' && mode !== 'add callback';
  }
  /** Modes that need a BVH; the others run without one, so `setMatrixAt` does not move tree nodes. */
  function needsBVH(mode: Mode): boolean {
    return mode === 'bvh move' || mode === 'raycast';
  }
  const modes = (process.env['ENTITY_BENCH_COMPARE_MODES'] ?? modeNames.join(',')).split(',');
  assert(modes.every((mode) => (modeNames as readonly string[]).includes(mode)), `ENTITY_BENCH_COMPARE_MODES lists ${modeNames.join(', ')}`);
  const warmup = Number(process.env['ENTITY_BENCH_WARMUP'] ?? 256);
  const pairs = Number(process.env['ENTITY_BENCH_PAIRS'] ?? 32);
  assert(Number.isSafeInteger(warmup) && warmup >= 0 && Number.isSafeInteger(pairs) && pairs > 0, 'Invalid ENTITY_BENCH_WARMUP or ENTITY_BENCH_PAIRS');
  function hits(mesh: InstancedMesh2): string {
    const result: string[] = [];
    mesh.updateMatrixWorld(true);
    for (const ray of rays) for (const hit of ray.intersectObject(mesh)) result.push(`${String(hit.instanceId)}:${hit.distance.toFixed(5)}`);
    return result.sort().join(',');
  }
  function sample(mesh: InstancedMesh2, mode: Mode): number {
    mesh._matrixBuffer.version = 0;
    mesh._indexBuffer.version = 0;
    if (mode === 'set matrix') {
      const start = performance.now();
      for (let id = 0; id < size; id++) mesh.setMatrixAt(id, matrices[id]);
      return performance.now() - start;
    }
    if (mode === 'set matrix random') {
      const start = performance.now();
      for (let i = 0; i < size; i++) mesh.setMatrixAt(shuffled[i], matrices[shuffled[i]]);
      return performance.now() - start;
    }
    if (mode === 'get matrix' || mode === 'get matrix random') {
      const target = new Matrix4();
      const random = mode === 'get matrix random';
      let sum = 0;
      const start = performance.now();
      for (let i = 0; i < size; i++) sum += mesh.getMatrixAt(random ? shuffled[i] : i, target).elements[12];
      const time = performance.now() - start;
      sink += sum;
      return time;
    }
    if (mode === 'bounding box' || mode === 'bounding sphere' || mode === 'bounding sphere off-center') {
      const start = performance.now();
      if (mode === 'bounding box') mesh.computeBoundingBox();
      else mesh.computeBoundingSphere();
      return performance.now() - start;
    }
    if (mode === 'bvh build') {
      const start = performance.now();
      mesh.computeBVH();
      return performance.now() - start;
    }
    if (mode === 'bvh move') {
      const moves = moveSamples.get(mesh) ?? 0;
      const source = moves % 2 === 0 ? moved : matrices;
      moveSamples.set(mesh, moves + 1);
      const start = performance.now();
      for (let i = 0; i < movedCount; i++) mesh.setMatrixAt(shuffled[i], source[shuffled[i]]);
      return performance.now() - start;
    }
    if (mode === 'raycast') {
      let hitCount = 0;
      const start = performance.now();
      for (const ray of rays) hitCount += ray.intersectObject(mesh).length;
      const time = performance.now() - start;
      sink += hitCount;
      return time;
    }
    if (mode === 'set visibility') {
      const start = performance.now();
      for (let id = 0; id < size; id++) mesh.setVisibilityAt(id, true);
      return performance.now() - start;
    }
    if (mode === 'update' || mode === 'update position') {
      const start = performance.now();
      if (mode === 'update') mesh.updateInstances(preserve);
      else mesh.updateInstancesPosition(preserve);
      return performance.now() - start;
    }
    let start = performance.now();
    mesh.clearInstances();
    if (!includeClear) start = performance.now();
    mesh.addInstances(size, mode === 'add' ? undefined : transform);
    return performance.now() - start;
  }
  function validate(mode: Mode): void {
    const transformed = mode !== 'add';
    assert.equal(previous._activeInstanceCount, size);
    assert.equal(candidate._activeInstanceCount, size);
    const candidateMatrix = new Matrix4();
    const previousMatrix = new Matrix4();
    for (let id = 0; id < size; id++) {
      assert(candidate.getActiveAndVisibilityAt(id));
      assert(previous.getActiveAndVisibilityAt(id));
      const elements = candidate.getMatrixAt(id, candidateMatrix).elements;
      assert.deepEqual(elements, previous.getMatrixAt(id, previousMatrix).elements);
      if (mode === 'bvh move') continue;
      assert.equal(elements[0], transformed ? -2 : 1);
      assert.equal(elements[12], transformed ? id % 31 : 0);
    }
    if (mode === 'bounding box') assert.deepEqual(candidate.boundingBox, previous.boundingBox);
    if (mode === 'bounding sphere' || mode === 'bounding sphere off-center') assert.deepEqual(candidate.boundingSphere, previous.boundingSphere);
    if (mode === 'bvh build' || needsBVH(mode)) {
      const expectedHits = hits(previous);
      assert(expectedHits.length > 0, 'The rays hit no instance');
      assert.equal(hits(candidate), expectedHits);
    }
  }
  function prepareMode(mesh: InstancedMesh2, mode: Mode): void {
    if (mode === 'bounding sphere off-center') mesh.geometry.boundingSphere = offCenterSphere.clone();
    else mesh.geometry.computeBoundingSphere();
    if (needsBVH(mode)) {
      if (mesh.bvh === null) mesh.computeBVH();
    } else if (mesh.bvh !== null) {
      mesh.disposeBVH();
    }
  }
  console.info(JSON.stringify({ node: process.version, cpu: cpus()[0]?.model, count: size, beforeRoot, afterRoot, includeClear, genericVectors, modes,
    timing: `revision reset excluded; preallocated; no persistent entities; BVH only for bvh move and raycast; updates and setMatrixAt keep the populated transforms; ${String(warmup)} warmup pairs; 3 rounds of ${String(pairs)} alternating pairs` }));
  try {
    for (const mode of modes as Mode[]) {
      if (populated(mode)) {
        for (const mesh of [previous, candidate]) {
          if (mesh.bvh !== null) mesh.disposeBVH();
          sample(mesh, 'add callback');
        }
      }
      prepareMode(previous, mode);
      prepareMode(candidate, mode);
      sample(previous, mode);
      sample(candidate, mode);
      validate(mode);
      for (let i = 0; i < warmup; i++) {
        sample(previous, mode);
        sample(candidate, mode);
      }
      for (let round = 0; round < 3; round++) {
        let beforeMs = 0, afterMs = 0;
        for (let i = 0; i < pairs; i++) {
          if ((i + round) % 2 === 0) {
            beforeMs += sample(previous, mode);
            afterMs += sample(candidate, mode);
          } else {
            afterMs += sample(candidate, mode);
            beforeMs += sample(previous, mode);
          }
        }
        validate(mode);
        console.info(JSON.stringify({ mode, round: round + 1, beforeMs: beforeMs / pairs,
          afterMs: afterMs / pairs, timeChangePercent: (afterMs / beforeMs - 1) * 100 }));
      }
    }
    assert(Number.isFinite(sink), 'Timed reads must produce finite results');
  } finally {
    for (const mesh of [previous, candidate]) {
      mesh._matrixBuffer.adapter.dispose();
      mesh._indexBuffer.adapter.dispose();
      mesh.geometry.dispose();
      mesh.material.dispose();
    }
    await compatible(after).uninstallInstancedRenderer();
    await compatible(before).uninstallInstancedRenderer();
  }
}
