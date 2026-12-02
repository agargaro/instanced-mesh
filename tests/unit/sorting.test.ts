import { afterEach, describe, expect, it, vi } from 'vitest';
import { Bone, BoxGeometry, BufferGeometry, Euler, Group, Matrix4, MeshBasicMaterial, OrthographicCamera, PerspectiveCamera, Skeleton, Vector3, WebGPUCoordinateSystem } from 'three';
import type { BufferAttribute, Camera, Material } from 'three';
import { WebGLBackend, WebGPUBackend, WebGPURenderer } from 'three/webgpu';
import type { NodeFrame } from 'three/webgpu';
import { InstancedMesh2 } from '../../src/index.js';
import type { InstancedMesh2Params } from '../../src/index.js';
import type { StorageDrawIndices } from '../../src/renderers/adapters/buffer/StorageDrawIndices.js';
import { updateInstance } from '../../src/renderers/adapters/mesh/NodeInstancedMesh2Adapter.js';
import { prepareInstancedRenderer, uninstallInstancedRenderer } from '../../src/install/Installation.js';
import { classicRenderer, createGLStub } from '../helpers/classicRenderer.js';
import { nodeBackend, nodeRendererCache } from '../helpers/nodeRendererCache.js';

type Mode = 'classic' | 'native' | 'fallback';

/** Reversed-read uniforms of the native storage draw indices: `reverse` (0 or 1) and the last drawn slot. */
interface ReversibleStorage {
  readonly reverseNode: { value: number };
  readonly lastNode: { value: number };
  readonly attributes: StorageDrawIndices['attributes'];
}

const meshes: InstancedMesh2[] = [];
const resources: Array<BufferGeometry | Material> = [];

afterEach(() => {
  for (const mesh of meshes) {
    for (const object of mesh.LODInfo?.objects ?? [mesh]) {
      object._adapter.dispose();
      object._indexBuffer.adapter.dispose();
    }
    mesh._matrixBuffer.adapter.dispose();
  }
  for (const resource of resources) resource.dispose();
  meshes.length = 0;
  resources.length = 0;
  vi.restoreAllMocks();
  uninstallInstancedRenderer();
});

function prepare(mode: Mode = 'classic', backendMembers: object = {}, gl = createGLStub()): void {
  if (mode === 'classic') {
    prepareInstancedRenderer(classicRenderer(gl));
    return;
  }
  const backend = mode === 'native'
    ? Object.assign(nodeBackend(WebGPUBackend.prototype) as WebGPUBackend, { isWebGPUBackend: true }, backendMembers)
    : Object.assign(nodeBackend(WebGLBackend.prototype) as WebGLBackend, { isWebGLBackend: true }, backendMembers);
  prepareInstancedRenderer(Object.assign(Object.create(WebGPURenderer.prototype) as WebGPURenderer, nodeRendererCache(), { backend, init: vi.fn(), dispose: vi.fn() }));
}

function track<T extends BufferGeometry | Material>(resource: T): T {
  resources.push(resource);
  return resource;
}

function create(geometry: BufferGeometry = track(new BoxGeometry(0.2, 0.2, 0.2)), options: InstancedMesh2Params = {}): InstancedMesh2 {
  const mesh = new InstancedMesh2(geometry, track(new MeshBasicMaterial()), { capacity: 64, ...options });
  meshes.push(mesh);
  return mesh;
}

function perspective(position = new Vector3(0, 0, 5), target = new Vector3(0, 0, -1)): PerspectiveCamera {
  const camera = new PerspectiveCamera(90, 1, 0.1, 200);
  camera.position.copy(position);
  camera.lookAt(target);
  camera.updateProjectionMatrix();
  camera.updateMatrixWorld(true);
  return camera;
}

/** Deterministic pseudo-random numbers in [0, 1). */
function random(seed: number): () => number {
  let state = seed;
  return () => {
    state = (state * 1664525 + 1013904223) >>> 0;
    return state / 4294967296;
  };
}

function prefix(mesh: InstancedMesh2): number[] {
  return Array.from(mesh._indexBuffer.array.subarray(0, mesh.count));
}

/** World-space view depth of each ID with three.js math: geometry sphere center through the instance and mesh world matrices. */
function referenceDepth(mesh: InstancedMesh2, camera: Camera, id: number): number {
  const geometry = mesh.geometry;
  if (geometry.boundingSphere === null) geometry.computeBoundingSphere();
  const point = geometry.boundingSphere!.center.clone().applyMatrix4(mesh.getMatrixAt(id, new Matrix4())).applyMatrix4(mesh.matrixWorld);
  const position = new Vector3().setFromMatrixPosition(camera.matrixWorld);
  return point.sub(position).dot(camera.getWorldDirection(new Vector3()));
}

/** `ids` ordered by reference depth, ties keeping their order; descending order is the exact reverse of the ascending one. */
function referenceOrder(mesh: InstancedMesh2, camera: Camera, ids: number[], descending = false): number[] {
  const depths = new Map(ids.map((id) => [id, referenceDepth(mesh, camera, id)]));
  const order = ids.map((id, index) => ({ id, index })).sort((a, b) => depths.get(a.id)! - depths.get(b.id)! || a.index - b.index).map((item) => item.id);
  return descending ? order.reverse() : order;
}

/** Unsorted selection of a camera, the membership reference of sorted selections. */
function unsortedSelection(mesh: InstancedMesh2, camera: Camera, cameraLOD = camera): number[] {
  mesh.performFrustumCulling(camera, cameraLOD);
  return prefix(mesh);
}

/** Scattered instances with distinct depths, rotations and negative, nonuniform and zero scales. */
function scatter(mesh: InstancedMesh2, count: number, seed = 1): void {
  const next = random(seed);
  mesh.addInstances(count, (instance, id) => {
    instance.position.set(next() * 8 - 4, next() * 8 - 4, -1 - id * 0.37 - next() * 0.1);
    instance.quaternion.setFromEuler(new Euler(next() * 6, next() * 6, next() * 6));
    instance.scale.set(id % 5 === 0 ? -1 : 1 + next(), id % 7 === 3 ? 0 : 0.5 + next(), id % 3 === 0 ? -0.5 : 1);
  });
  // Instance IDs grow with depth: shuffle positions so that ID order never equals depth order.
  const matrix = new Matrix4();
  const other = new Matrix4();
  for (let i = 0; i + 1 < count; i += 2) {
    mesh.getMatrixAt(i, matrix);
    mesh.getMatrixAt(i + 1, other);
    mesh.setMatrixAt(i, other);
    mesh.setMatrixAt(i + 1, matrix);
  }
}

describe('sortObjects', () => {
  it('is disabled by default', () => {
    prepare();
    expect(create().sortObjects).toBe(false);
  });

  it.each([false, true])('orders by world-space view depth under a rotated, nonuniformly scaled parent and off-center geometry (BVH: %s)', (bvh) => {
    prepare();
    const mesh = create(track(new BoxGeometry(0.3, 0.2, 0.1).translate(0.4, -0.2, 0.8)));
    const parent = new Group();
    parent.rotation.set(0.4, -0.7, 0.2);
    parent.scale.set(1, 4, 0.25);
    parent.add(mesh);
    parent.updateMatrixWorld(true);
    scatter(mesh, 40);
    if (bvh) mesh.computeBVH();
    const camera = perspective(new Vector3(3, 2, 6), new Vector3(0, 0, -5));
    const ids = unsortedSelection(mesh, camera);
    expect(ids.length).toBeGreaterThan(10);

    mesh.sortObjects = true;
    mesh._adapter.prepareSelection(camera, 0, camera, false);
    expect(prefix(mesh)).toEqual(referenceOrder(mesh, camera, ids));
    expect(mesh._indexBuffer.reversed).toBe(false);

    camera.position.set(-2, 1, -30);
    camera.lookAt(0, 0, 0);
    camera.updateMatrixWorld(true);
    const behind = unsortedSelection(mesh, camera);
    mesh._adapter.prepareSelection(camera, 0, camera, true);
    expect(prefix(mesh)).toEqual(referenceOrder(mesh, camera, behind, true));
    expect(mesh._indexBuffer.reversed).toBe(true);
  });

  it('orders by the view axis of a rotated orthographic camera with the WebGPU convention', () => {
    prepare();
    const mesh = create();
    scatter(mesh, 24, 7);
    const camera = new OrthographicCamera(-20, 20, 20, -20, 0.1, 100);
    camera.coordinateSystem = WebGPUCoordinateSystem;
    camera.position.set(6, 3, 10);
    camera.lookAt(0, 0, -5);
    camera.updateProjectionMatrix();
    camera.updateMatrixWorld(true);
    const ids = unsortedSelection(mesh, camera);
    mesh.sortObjects = true;
    mesh._adapter.prepareSelection(camera, 0, camera, false);
    expect(prefix(mesh)).toEqual(referenceOrder(mesh, camera, ids));
  });

  it('keeps ties stable without missing or duplicate IDs, also when every depth is equal', () => {
    prepare();
    const mesh = create();
    mesh.sortObjects = true;
    const depths = [-3, -2, -3, -1, -2, -3];
    mesh.addInstances(depths.length, (instance, id) => {
      instance.position.set(id * 0.3 - 0.75, 0, depths[id]);
    });
    const camera = perspective();
    mesh._adapter.prepareSelection(camera, 0, camera, false);
    expect(prefix(mesh)).toEqual([3, 1, 4, 0, 2, 5]);
    const moved = perspective(new Vector3(0, 0, 5.5));
    mesh._adapter.prepareSelection(moved, 1, moved, true);
    expect(prefix(mesh)).toEqual([5, 2, 0, 4, 1, 3]);

    mesh.updateInstancesPosition((instance) => {
      instance.position.z = -2;
    });
    mesh._adapter.prepareSelection(camera, 3, camera, false);
    expect(prefix(mesh)).toEqual([0, 1, 2, 3, 4, 5]);
    mesh._adapter.prepareSelection(moved, 4, moved, true);
    expect(prefix(mesh)).toEqual([5, 4, 3, 2, 1, 0]);
  });

  it('orders depths of both signs and zero, behind and on the camera plane, without culling', () => {
    prepare();
    const mesh = create();
    mesh.sortObjects = true;
    mesh.perObjectFrustumCulled = false;
    const z = [4, 6, 5, -3];
    mesh.addInstances(z.length, (instance, id) => instance.position.set(id, 0, z[id]));
    const camera = perspective();
    expect(Math.abs(referenceDepth(mesh, camera, 2))).toBe(0);
    mesh._adapter.prepareSelection(camera, 0, camera, false);
    expect(prefix(mesh)).toEqual([1, 2, 0, 3]);
  });

  it('orders skinned instances by the skin culling sphere center', () => {
    prepare();
    const mesh = create(track(new BoxGeometry(0.2, 0.2, 0.2).translate(0, 0, 1.5)));
    mesh.initSkeleton(new Skeleton([new Bone()]));
    scatter(mesh, 12, 3);
    const center = mesh.getSkinCullingSphere().center;
    expect(center.length()).toBeGreaterThan(1);
    const camera = perspective(new Vector3(0, 0, 8), new Vector3(0, 0, -5));
    const ids = unsortedSelection(mesh, camera);
    mesh.sortObjects = true;
    mesh._adapter.prepareSelection(camera, 0, camera, false);
    const depth = (id: number): number => center.clone().applyMatrix4(mesh.getMatrixAt(id, new Matrix4())).sub(camera.position).dot(camera.getWorldDirection(new Vector3()));
    expect(prefix(mesh)).toEqual([...ids].sort((a, b) => depth(a) - depth(b)));
  });

  it('sorts empty, single, sparse and reused populations and grows its scratch past the previous size', () => {
    prepare();
    const mesh = create(undefined, { capacity: 1 });
    mesh.sortObjects = true;
    const camera = perspective();
    mesh._adapter.prepareSelection(camera, 0, camera, false);
    expect(mesh.count).toBe(0);
    mesh.addInstances(1, (instance) => instance.position.set(0, 0, -2));
    mesh._adapter.prepareSelection(camera, 1, camera, false);
    expect(prefix(mesh)).toEqual([0]);

    mesh.addInstances(299, (instance, id) => instance.position.set((id % 10) * 0.1, 0, -1 - ((id * 37) % 300) * 0.1));
    mesh.removeInstances(9, 4);
    mesh.setVisibilityAt(17, false);
    const ids = unsortedSelection(mesh, camera);
    expect(ids).not.toContain(4);
    expect(ids).not.toContain(17);
    mesh._adapter.prepareSelection(camera, 2, camera, false);
    expect(prefix(mesh)).toEqual(referenceOrder(mesh, camera, ids));

    mesh.addInstances(1, (instance) => instance.position.set(0, 0, -0.5));
    expect(mesh.getActiveAt(4)).toBe(true);
    mesh._adapter.prepareSelection(camera, 3, camera, false);
    expect(prefix(mesh)[0]).toBe(4);
    expect(new Set(prefix(mesh)).size).toBe(mesh.count);
  });

  it('reselects when toggled with an unchanged camera and sorts each selection once', () => {
    prepare();
    const mesh = create();
    mesh.addInstances(3, (instance, id) => instance.position.set(0, 0, -1 - (2 - id)));
    const camera = perspective();
    mesh._adapter.prepareSelection(camera, 0, camera, false);
    expect(prefix(mesh)).toEqual([0, 1, 2]);
    const version = mesh._indexBuffer.version;

    mesh.sortObjects = true;
    const select = vi.spyOn(mesh, 'performFrustumCulling');
    mesh._adapter.prepareSelection(camera, 0, camera, false);
    expect(prefix(mesh)).toEqual([2, 1, 0]);
    const sorted = mesh._indexBuffer.version;
    expect(sorted).toBeGreaterThan(version);
    mesh._adapter.prepareSelection(camera, 0, camera, false);
    mesh._adapter.prepareSelection(camera, 0, camera, true);
    expect(select).toHaveBeenCalledOnce();
    expect(mesh._indexBuffer.version).toBe(sorted);

    mesh.sortObjects = false;
    mesh._adapter.prepareSelection(camera, 0, camera, false);
    expect(select).toHaveBeenCalledTimes(2);
    expect(prefix(mesh)).toEqual([0, 1, 2]);
  });

  it('omits IDs rejected by onFrustumEnter', () => {
    prepare();
    const mesh = create();
    mesh.sortObjects = true;
    mesh.addInstances(4, (instance, id) => instance.position.set(0, 0, -1 - id));
    mesh.onFrustumEnter = (id) => id !== 2;
    const camera = perspective();
    mesh._adapter.prepareSelection(camera, 0, camera, true);
    expect(prefix(mesh)).toEqual([3, 1, 0]);
  });

  it('never sorts in shadow passes, with or without LOD levels', () => {
    prepare();
    const main = perspective();
    const shadow = perspective(new Vector3(0, 0, -20), new Vector3(0, 0, 0));
    for (const lod of [false, true]) {
      const mesh = create();
      mesh.sortObjects = true;
      mesh.addInstances(4, (instance, id) => instance.position.set(0, 0, -1 - (id % 2) * 3 - id * 0.1));
      if (lod) mesh.addShadowLOD(track(new BoxGeometry(0.1, 0.1, 0.1)));
      const shadowLevel = lod ? mesh.LODInfo!.shadowRender!.levels[0].object : mesh;
      mesh.performFrustumCulling(shadow, main);
      const expected = prefix(shadowLevel);
      expect(expected).toEqual([0, 1, 2, 3]);
      shadowLevel._adapter.prepareSelection(shadow, 1, main, false);
      expect(prefix(shadowLevel)).toEqual(expected);
    }
  });

  it('leaves the prefix untouched without automatic culling', () => {
    prepare();
    const mesh = create();
    mesh.sortObjects = true;
    mesh.addInstances(3, (instance, id) => instance.position.set(0, 0, -1 - id));
    const camera = perspective();
    mesh._adapter.prepareSelection(camera, 0, camera, false);
    expect(prefix(mesh)).toEqual([0, 1, 2]);
    const version = mesh._indexBuffer.version;
    mesh.autoFrustumCulling = false;
    const behind = perspective(new Vector3(0, 0, -10), new Vector3(0, 0, 0));
    mesh._adapter.prepareSelection(behind, 1, behind, true);
    expect(prefix(mesh)).toEqual([0, 1, 2]);
    expect(mesh._indexBuffer.version).toBe(version);
  });
});

describe('sorted LOD levels', () => {
  it('sorts each level by its own flag after the unchanged level assignment', () => {
    prepare();
    const mesh = create(undefined, { capacity: 32 });
    mesh.sortObjects = true;
    mesh.addLOD(track(new BoxGeometry(0.1, 0.1, 0.1)), track(new MeshBasicMaterial()), 6);
    mesh.addLOD(track(new BoxGeometry(0.05, 0.05, 0.05)), track(new MeshBasicMaterial({ transparent: true })), 12);
    const levels = mesh.LODInfo!.render!.levels.map((level) => level.object);
    expect(levels.map((level) => level.sortObjects)).toEqual([true, true, true]);
    levels[2].sortObjects = false;
    expect(mesh.sortObjects).toBe(true);
    mesh.addInstances(24, (instance, id) => instance.position.set((id % 3) * 0.2 - 0.2, 0, -((id * 7) % 24) * 0.8 - 0.5));
    const camera = perspective(new Vector3(0, 0, 1));

    mesh.performFrustumCulling(camera);
    const membership = levels.map(prefix);
    expect(membership.every((ids) => ids.length > 2)).toBe(true);

    levels[0]._adapter.prepareSelection(camera, 0, camera, false);
    levels[1]._adapter.prepareSelection(camera, 0, camera, false);
    levels[2]._adapter.prepareSelection(camera, 0, camera, true);
    expect(prefix(levels[0])).toEqual(referenceOrder(mesh, camera, membership[0]));
    expect(prefix(levels[1])).toEqual(referenceOrder(mesh, camera, membership[1]));
    expect(prefix(levels[2])).toEqual(membership[2]);
  });
});

describe('unculled selection', () => {
  it('reselects with an unchanged camera when perObjectFrustumCulled is toggled either way', () => {
    prepare();
    const mesh = create();
    expect(mesh.perObjectFrustumCulled).toBe(true);
    mesh.addInstances(3, (instance, id) => instance.position.set(id === 1 ? 500 : 0, 0, -1 - id));
    const camera = perspective();
    mesh._adapter.prepareSelection(camera, 0, camera, false);
    expect(prefix(mesh)).toEqual([0, 2]);

    mesh.perObjectFrustumCulled = false;
    expect(mesh.perObjectFrustumCulled).toBe(false);
    mesh._adapter.prepareSelection(camera, 0, camera, false);
    expect(prefix(mesh)).toEqual([0, 1, 2]);

    mesh.perObjectFrustumCulled = true;
    mesh._adapter.prepareSelection(camera, 0, camera, false);
    expect(prefix(mesh)).toEqual([0, 2]);
  });

  it('reads and writes the owner flag from a LOD level and reselects every level', () => {
    prepare();
    const mesh = create();
    mesh.addInstances(3, (instance, id) => instance.position.set(id === 1 ? 500 : 0, 0, -1 - id * 10));
    mesh.addLOD(track(new BoxGeometry(0.1, 0.1, 0.1)), track(new MeshBasicMaterial()), 8);
    const level = mesh.LODInfo!.render!.levels[1].object;
    const camera = perspective();
    mesh._adapter.prepareSelection(camera, 0, camera, false);
    expect([prefix(mesh), prefix(level)]).toEqual([[0], [2]]);

    level.perObjectFrustumCulled = false;
    expect(mesh.perObjectFrustumCulled).toBe(false);
    expect(level._perObjectFrustumCulled).toBe(true);
    mesh._adapter.prepareSelection(camera, 0, camera, false);
    expect([prefix(mesh), prefix(level)]).toEqual([[0], [1, 2]]);

    mesh.perObjectFrustumCulled = true;
    expect(level.perObjectFrustumCulled).toBe(true);
    mesh._adapter.prepareSelection(camera, 0, camera, false);
    expect([prefix(mesh), prefix(level)]).toEqual([[0], [2]]);
  });

  it('selects every available ID in ascending order without the frustum test or onFrustumEnter', () => {
    prepare();
    const mesh = create();
    mesh.addInstances(5, (instance, id) => instance.position.set(id === 1 ? 500 : 0, 0, -1 - id));
    mesh.setVisibilityAt(3, false);
    const entered = vi.fn(() => true);
    mesh.onFrustumEnter = entered;
    mesh.perObjectFrustumCulled = false;
    const camera = perspective();
    mesh.performFrustumCulling(camera);
    expect(prefix(mesh)).toEqual([0, 1, 2, 4]);
    expect(entered).not.toHaveBeenCalled();
  });

  it('does not recompact when only the camera moves, unless sorting or LOD depends on it', () => {
    prepare();
    const mesh = create();
    mesh.perObjectFrustumCulled = false;
    mesh.addInstances(3, (instance, id) => instance.position.set(0, 0, -1 - id));
    const camera = perspective();
    mesh._adapter.prepareSelection(camera, 0, camera, false);
    const version = mesh._indexBuffer.version;
    const behind = perspective(new Vector3(0, 0, -10), new Vector3(0, 0, 0));
    mesh._adapter.prepareSelection(behind, 1, behind, false);
    expect(mesh._indexBuffer.version).toBe(version);
    expect(prefix(mesh)).toEqual([0, 1, 2]);

    mesh.sortObjects = true;
    mesh._adapter.prepareSelection(camera, 2, camera, false);
    expect(prefix(mesh)).toEqual([0, 1, 2]);
    mesh._adapter.prepareSelection(behind, 3, behind, false);
    expect(prefix(mesh)).toEqual([2, 1, 0]);

    const lod = create();
    lod.perObjectFrustumCulled = false;
    lod.addInstances(2, (instance, id) => instance.position.set(0, 0, -1 - id * 10));
    lod.addLOD(track(new BoxGeometry(0.1, 0.1, 0.1)), track(new MeshBasicMaterial()), 8);
    const entered = vi.fn(() => true);
    lod.onFrustumEnter = entered;
    const level = lod.LODInfo!.render!.levels[1].object;
    lod._adapter.prepareSelection(camera, 4, camera, false);
    expect([prefix(lod), prefix(level)]).toEqual([[0], [1]]);
    const far = perspective(new Vector3(0, 0, 30));
    lod._adapter.prepareSelection(far, 5, far, false);
    expect([prefix(lod), prefix(level)]).toEqual([[], [0, 1]]);
    expect(entered).not.toHaveBeenCalled();
  });
});

describe('draw direction', () => {
  const camera = perspective();

  /** Three instances drawn back-to-front by the sort of a transparent draw of `camera`. */
  function sortedTransparent(): InstancedMesh2 {
    const mesh = create();
    mesh.sortObjects = true;
    mesh.addInstances(3, (instance, id) => instance.position.set(0, 0, -1 - id));
    mesh._adapter.prepareSelection(camera, 0, camera, true);
    expect(prefix(mesh)).toEqual([2, 1, 0]);
    expect(mesh._indexBuffer.reversed).toBe(true);
    return mesh;
  }

  it('reads the shared storage prefix reversed on native WebGPU for draws of the other direction', () => {
    prepare('native');
    const mesh = sortedTransparent();
    const adapter = mesh._indexBuffer.adapter as unknown as ReversibleStorage;
    mesh._adapter.prepareDraw(true);
    expect([adapter.reverseNode.value, adapter.lastNode.value]).toEqual([0, 2]);
    const version = adapter.attributes[0].version;
    mesh._adapter.prepareDraw(false);
    expect([adapter.reverseNode.value, adapter.lastNode.value]).toEqual([1, 2]);
    expect(prefix(mesh)).toEqual([2, 1, 0]);
    expect(adapter.attributes[0].version).toBe(version);

    const unsorted = create();
    unsorted.addInstances(2, (instance, id) => instance.position.set(0, 0, -1 - id));
    unsorted._adapter.prepareSelection(camera, 0, camera, true);
    unsorted._adapter.prepareDraw(true);
    expect((unsorted._indexBuffer.adapter as unknown as ReversibleStorage).reverseNode.value).toBe(0);
  });

  it('flips the CPU prefix in place on the fallback and uploads once per version and orientation', () => {
    const submitted: number[][] = [];
    const updateAttribute = vi.fn((attribute: BufferAttribute) => {
      submitted.push(Array.from(attribute.array.subarray(0, 3)));
    });
    prepare('fallback', { has: () => true, updateAttribute, get: () => ({}) });
    const mesh = sortedTransparent();
    const version = mesh._indexBuffer.version;
    const select = vi.spyOn(mesh, 'performFrustumCulling');
    mesh._adapter.prepareDraw(true);
    mesh._adapter.prepareDraw(true);
    mesh._adapter.prepareDraw(false);
    expect(mesh._indexBuffer.reversed).toBe(false);
    mesh._adapter.prepareSelection(camera, 0, camera, false);
    mesh._adapter.prepareDraw(false);
    mesh._adapter.prepareDraw(true);
    expect(submitted).toEqual([[2, 1, 0], [0, 1, 2], [2, 1, 0]]);
    expect(mesh._indexBuffer.version).toBe(version);
    expect(select).not.toHaveBeenCalled();
  });

  it('uploads the classic prefix of each direction right before its draw, once per version and orientation', () => {
    const gl = createGLStub();
    const uploads: number[][] = [];
    vi.spyOn(gl, 'bufferSubData').mockImplementation(((_target: number, _offset: number, data: Uint32Array, start: number, length: number) => {
      uploads.push(Array.from(data.subarray(start, start + length)));
    }) as never);
    prepare('classic', {}, gl);
    const mesh = sortedTransparent();
    mesh._indexBuffer.prepare(mesh.count, true);
    mesh._indexBuffer.prepare(mesh.count, false);
    mesh._indexBuffer.prepare(mesh.count, false);
    mesh._indexBuffer.prepare(mesh.count, true);
    expect(uploads).toEqual([[2, 1, 0], [0, 1, 2], [2, 1, 0]]);
  });

  it('follows material.transparent without reselection or sort', () => {
    prepare();
    const mesh = sortedTransparent();
    const version = mesh._indexBuffer.version;
    mesh._adapter.prepareSelection(camera, 0, camera, false);
    expect(mesh._indexBuffer.version).toBe(version);
    mesh._indexBuffer.prepare(mesh.count, false);
    expect(prefix(mesh)).toEqual([0, 1, 2]);
    expect(mesh._indexBuffer.version).toBe(version);
  });

  it('keeps an unsorted prefix as selected whatever the direction', () => {
    prepare();
    const mesh = create();
    mesh.addInstances(3, (instance, id) => instance.position.set(0, 0, -1 - (2 - id)));
    mesh._adapter.prepareSelection(camera, 0, camera, true);
    mesh._adapter.prepareDraw(true);
    expect(prefix(mesh)).toEqual([0, 1, 2]);
    expect(mesh._indexBuffer.reversed).toBe(false);
  });
});

describe('effective material', () => {
  it('passes the transparency of the classic draw material', () => {
    const renderer = classicRenderer();
    prepareInstancedRenderer(renderer);
    const mesh = create();
    const transparent = track(new MeshBasicMaterial({ transparent: true }));
    const prepareSelection = vi.spyOn(mesh._adapter, 'prepareSelection');
    const camera = perspective();
    mesh.onBeforeRender(renderer, null as never, camera, mesh.geometry, transparent, null as never);
    mesh.onAfterRender(renderer, null as never, camera, mesh.geometry, transparent, null as never);
    mesh.onBeforeShadow(renderer, null as never, camera, perspective(new Vector3(0, 5, 0)), mesh.geometry, transparent, null as never);
    mesh.onAfterShadow(renderer, null as never, camera, perspective(new Vector3(0, 5, 0)), mesh.geometry, transparent, null as never);
    expect(prepareSelection.mock.calls.map((call) => call[3])).toEqual([true, true]);
  });

  it('passes the transparency of the node render object material', () => {
    prepare('native');
    const mesh = create();
    const prepareSelection = vi.spyOn(mesh._adapter, 'prepareSelection');
    const camera = perspective();
    for (const transparent of [true, false]) {
      const frame = { object: mesh, camera, renderId: 3, material: track(new MeshBasicMaterial({ transparent })), renderer: { _precompilationState: {} } };
      updateInstance(frame as unknown as NodeFrame);
    }
    expect(prepareSelection.mock.calls).toEqual([[camera, 3, camera, true], [camera, 3, camera, false]]);
  });
});
