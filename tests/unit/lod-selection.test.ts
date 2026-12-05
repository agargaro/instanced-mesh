import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  Box3, BoxGeometry, BufferGeometry, Camera, Euler, Float32BufferAttribute, Frustum, Group, Matrix4, MeshBasicMaterial, OrthographicCamera, PerspectiveCamera, Quaternion,
  Sphere, Vector3, WebGPUCoordinateSystem
} from 'three';
import type { Material } from 'three';
import type { LODInfoData, LODList } from '../../src/core/LODInfo.js';
import { InstancedMesh2 } from '../../src/index.js';
import type { BVHParams, InstancedMesh2Params, LODRenderList } from '../../src/index.js';
import { uninstallInstancedRenderer } from '../../src/install/Installation.js';
import { prepareBufferContext } from '../helpers/prepareBufferContext.js';

const meshes: InstancedMesh2[] = [];
const resources: Array<BufferGeometry | Material> = [];

beforeEach(prepareBufferContext);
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

function track<T extends BufferGeometry | Material>(resource: T): T {
  resources.push(resource);
  return resource;
}

function box(size = 1): BoxGeometry {
  return track(new BoxGeometry(size, size, size));
}

/** Points on the axes: bounding sphere centered at the origin with an exact radius. */
function cross(radius: number): BufferGeometry {
  const geometry = new BufferGeometry();
  geometry.setAttribute('position', new Float32BufferAttribute([-radius, 0, 0, radius, 0, 0, 0, -radius, 0, 0, radius, 0], 3));
  return track(geometry);
}

function create(geometry: BufferGeometry, options: InstancedMesh2Params = {}): InstancedMesh2 {
  const mesh = new InstancedMesh2(geometry, track(new MeshBasicMaterial()), { capacity: 8, ...options });
  meshes.push(mesh);
  return mesh;
}

function perspective(position: Vector3, target = new Vector3(0, 0, -1), zoom = 1): PerspectiveCamera {
  const camera = new PerspectiveCamera(60, 1, 0.1, 100);
  camera.position.copy(position);
  camera.zoom = zoom;
  camera.lookAt(target);
  camera.updateProjectionMatrix();
  camera.updateMatrixWorld(true);
  return camera;
}

function orthographic(zoom = 1, position = new Vector3(0, 0, 5)): OrthographicCamera {
  const camera = new OrthographicCamera(-1, 1, 1, -1, 0.1, 100);
  camera.position.copy(position);
  camera.zoom = zoom;
  camera.updateProjectionMatrix();
  camera.updateMatrixWorld(true);
  return camera;
}

function random(seed: number): () => number {
  let state = seed >>> 0;
  return (): number => {
    state = (Math.imul(state, 1664525) + 1013904223) >>> 0;
    return state / 4294967296;
  };
}

function place(mesh: InstancedMesh2, id: number, x: number, y: number, z: number, scale = 1): void {
  mesh.setMatrixAt(id, new Matrix4().compose(new Vector3(x, y, z), new Quaternion(), new Vector3(scale, scale, scale)));
}

function list(mesh: InstancedMesh2, shadow: boolean): LODRenderList | null {
  const info = mesh.LODInfo;
  if (info === null) return null;
  return shadow ? info.shadowRender ?? info.render : info.render;
}

/** IDs drawn by each object of the LOD info, sorted. */
function drawn(mesh: InstancedMesh2): number[][] {
  return (mesh.LODInfo?.objects ?? [mesh]).map((object) => Array.from(object._indexBuffer.array.subarray(0, object.count)).sort((a, b) => a - b));
}

/** Level of each drawn ID in the given list, or -1 when absent; fails when an ID is drawn twice or by an object outside the list. */
function levelOf(mesh: InstancedMesh2, id: number, shadow = false): number {
  const levels = list(mesh, shadow)?.levels ?? [];
  let found = -1;
  for (const object of mesh.LODInfo?.objects ?? [mesh]) {
    const ids = Array.from(object._indexBuffer.array.subarray(0, object.count));
    if (!ids.includes(id)) continue;
    expect(found).toBe(-1);
    found = levels.findIndex((level) => level.object === object);
    expect(found).not.toBe(-1);
  }
  return found;
}

/** Bounds of the owner geometry, used for every level. */
function ownerBounds(mesh: InstancedMesh2): { sphere: Sphere; box: Box3 } {
  const geometry = mesh.geometry;
  if (geometry.boundingSphere === null) geometry.computeBoundingSphere();
  if (geometry.boundingBox === null) geometry.computeBoundingBox();
  return { sphere: (geometry.boundingSphere as Sphere).clone(), box: (geometry.boundingBox as Box3).clone() };
}

/** Independent reference: frustum test of the owner bounds, world-space metric from the LOD camera, three.js threshold walk. */
function reference(mesh: InstancedMesh2, camera: Camera, cameraLOD: Camera, shadow: boolean, useBoxes = false): Map<number, number> {
  const result = new Map<number, number>();
  const levels = list(mesh, shadow)?.levels ?? [];
  const world = mesh.matrixWorld;
  const frustum = new Frustum().setFromProjectionMatrix(
    new Matrix4().multiplyMatrices(camera.projectionMatrix, camera.matrixWorldInverse).multiply(world), camera.coordinateSystem, camera.reversedDepth
  );
  const { sphere: culling, box: cullingBox } = ownerBounds(mesh);
  mesh.geometry.computeBoundingSphere();
  const metricSphere = mesh.geometry.boundingSphere as Sphere;
  const cameraPosition = new Vector3().setFromMatrixPosition(cameraLOD.matrixWorld);
  const matrix = new Matrix4();
  for (let id = 0; id < mesh._instanceIdEnd; id++) {
    if (!mesh.getActiveAndVisibilityAt(id)) continue;
    mesh.getMatrixAt(id, matrix);
    const visible = useBoxes ? frustum.intersectsBox(cullingBox.clone().applyMatrix4(matrix)) : frustum.intersectsSphere(culling.clone().applyMatrix4(matrix));
    if (!visible) continue;
    let level = 0;
    if (levels.length > 0) {
      const center = metricSphere.center.clone().applyMatrix4(matrix).applyMatrix4(world);
      const distance = center.distanceTo(cameraPosition);
      if (mesh.useDistanceForLOD) {
        const value = distance / (cameraLOD as PerspectiveCamera).zoom;
        for (let i = 1; i < levels.length && value >= levels[i].metric; i++) level = i;
      } else {
        const radius = metricSphere.radius * matrix.getMaxScaleOnAxis() * world.getMaxScaleOnAxis();
        let size: number;
        if ((cameraLOD as OrthographicCamera).isOrthographicCamera) {
          const ortho = cameraLOD as OrthographicCamera;
          size = 2 * radius / ((ortho.top - ortho.bottom) / ortho.zoom);
        } else {
          const view = cameraLOD as PerspectiveCamera;
          size = radius * view.zoom / (distance * Math.tan(view.fov * Math.PI / 360));
        }
        for (let i = 1; i < levels.length && size <= levels[i].metric; i++) level = i;
      }
    }
    result.set(id, level);
  }
  return result;
}

function expectReference(mesh: InstancedMesh2, camera: Camera, cameraLOD: Camera, shadow: boolean, useBoxes = false): void {
  const expected = reference(mesh, camera, cameraLOD, shadow, useBoxes);
  const objects = mesh.LODInfo?.objects ?? [mesh];
  const levels = list(mesh, shadow)?.levels ?? [{ object: mesh }];
  const actual = drawn(mesh);
  for (let i = 0; i < objects.length; i++) {
    const level = levels.findIndex((entry) => entry.object === objects[i]);
    const ids = [...expected].filter(([, value]) => value === level).map(([id]) => id).sort((a, b) => a - b);
    expect(actual[i]).toEqual(level === -1 ? [] : ids);
  }
}

function populate(mesh: InstancedMesh2, count: number, seed: number, scales: 'uniform' | 'awkward'): void {
  const next = random(seed);
  mesh.addInstances(count, (instance) => {
    instance.position.set((next() - 0.5) * 40, (next() - 0.5) * 40, -next() * 60);
    instance.quaternion.setFromEuler(new Euler(next() * 6, next() * 6, next() * 6));
    if (scales === 'uniform') {
      instance.scale.setScalar(0.5 + next() * 2);
    } else {
      instance.scale.set((next() - 0.5) * 4, (next() - 0.5) * 4, next() < 0.1 ? 0 : (next() - 0.5) * 4);
    }
  });
}

const bvhModes: Array<{ name: string; config: BVHParams | null }> = [
  { name: 'linear', config: null },
  { name: 'BVH', config: {} },
  { name: 'BVH accurate margin', config: { margin: 0.5, accurateCulling: true } }
];

describe('LOD membership', () => {
  it.each(bvhModes)('assigns every visible active ID to exactly one level by distance ($name)', ({ config }) => {
    const parent = new Group();
    parent.position.set(1, -2, 3);
    parent.rotation.set(0.3, -0.4, 0.2);
    parent.scale.set(1.5, 0.75, 2);
    const mesh = create(box(0.8).translate(0.3, -0.2, 0.1), { capacity: 400 });
    parent.add(mesh);
    populate(mesh, 400, 7, 'awkward');
    mesh.addLOD(box(1.2), track(new MeshBasicMaterial()), 15);
    mesh.addLOD(box(3), track(new MeshBasicMaterial()), 35);
    mesh.addLOD(box(0.5), track(new MeshBasicMaterial()), 60);
    mesh.addShadowLOD(box(5));
    for (let id = 0; id < 400; id += 7) mesh.setVisibilityAt(id, false);
    mesh.removeInstances(3, 10, 11, 200);
    mesh.addInstances(1, (instance) => instance.position.set(0, 0, -20));
    if (config !== null) mesh.computeBVH(config);
    parent.updateMatrixWorld(true);

    const next = random(11);
    for (let step = 0; step < 6; step++) {
      const camera = perspective(new Vector3((next() - 0.5) * 10, (next() - 0.5) * 10, 10 + next() * 10), new Vector3((next() - 0.5) * 20, 0, -30), 0.5 + next() * 2);
      mesh.performFrustumCulling(camera);
      expectReference(mesh, camera, camera, false, config !== null);
    }
  });

  it.each(bvhModes)('assigns levels by screen size with perspective and orthographic cameras ($name)', ({ config }) => {
    const mesh = create(box(1), { capacity: 300, useDistanceForLOD: false });
    populate(mesh, 300, 3, 'uniform');
    mesh.addLOD(box(1), track(new MeshBasicMaterial()), 0.2);
    mesh.addLOD(box(1), track(new MeshBasicMaterial()), 0.05);
    mesh.addLOD(box(1), track(new MeshBasicMaterial()), 0.01);
    if (config !== null) mesh.computeBVH(config);
    mesh.updateMatrixWorld(true);

    for (const zoom of [0.5, 1, 3]) {
      const camera = perspective(new Vector3(0, 0, 5), new Vector3(0, 0, -30), zoom);
      mesh.performFrustumCulling(camera);
      expectReference(mesh, camera, camera, false, config !== null);
      const ortho = new OrthographicCamera(-30, 30, 30, -30, 0.1, 100);
      ortho.position.set(0, 0, 5);
      ortho.zoom = zoom;
      ortho.updateProjectionMatrix();
      ortho.updateMatrixWorld(true);
      mesh.performFrustumCulling(ortho);
      expectReference(mesh, ortho, ortho, false, config !== null);
    }
  });

  it('selects through the owner when culling is requested on a level', () => {
    const mesh = create(box(0.2));
    mesh.addInstances(2);
    place(mesh, 0, 0, 0, -1);
    place(mesh, 1, 0, 0, -5);
    mesh.addLOD(box(0.2), track(new MeshBasicMaterial()), 3);
    mesh.updateMatrixWorld(true);
    const selections = vi.spyOn(mesh, 'performFrustumCulling');
    const camera = perspective(new Vector3());
    mesh.LODInfo?.objects[1].performFrustumCulling(camera);
    expect(selections).toHaveBeenCalledExactlyOnceWith(camera, camera);
    expect(drawn(mesh)).toEqual([[0], [1]]);
  });

  it('keeps the BVH and its owner bounds when levels are added or removed', () => {
    for (const getBBoxFromBSphere of [false, true]) {
      const mesh = create(box(1));
      mesh.addInstances(2);
      place(mesh, 0, 0, 0, -1);
      place(mesh, 1, 0, 0, -5);
      mesh.computeBVH({ getBBoxFromBSphere });
      const bvh = mesh.bvh as NonNullable<InstancedMesh2['bvh']>;
      const rebuild = vi.spyOn(bvh, 'create');
      mesh.addLOD(box(1), track(new MeshBasicMaterial()), 3);
      mesh.addShadowLOD(box(3));
      mesh.removeShadowLOD(0);
      mesh.addLOD(box(4), track(new MeshBasicMaterial()), 6);
      expect(rebuild).not.toHaveBeenCalled();
      expect((bvh as unknown as { _leaves: { box: Box3 } })._leaves.box).toEqual(new Box3(new Vector3(-0.5, -0.5, -0.5), new Vector3(0.5, 0.5, 0.5)));
      mesh.updateMatrixWorld(true);
      mesh.performFrustumCulling(perspective(new Vector3()));
      expect(drawn(mesh)).toEqual([[0], [1], []]);
    }
  });

  it('measures distances from LOD cameras without zoom as with zoom 1', () => {
    const mesh = create(box(0.1));
    mesh.addInstances(2);
    place(mesh, 0, 0, 0, -1);
    place(mesh, 1, 0, 0, -4);
    mesh.addLOD(box(0.1), track(new MeshBasicMaterial()), 3);
    mesh.updateMatrixWorld(true);
    const cameraLOD = new Camera();
    cameraLOD.position.set(0, 0, 1);
    cameraLOD.updateMatrixWorld(true);
    mesh.performFrustumCulling(perspective(new Vector3()), cameraLOD);
    expect([levelOf(mesh, 0), levelOf(mesh, 1)]).toEqual([0, 1]);
    cameraLOD.position.set(0, 0, 3);
    cameraLOD.updateMatrixWorld(true);
    mesh.performFrustumCulling(perspective(new Vector3()), cameraLOD);
    expect([levelOf(mesh, 0), levelOf(mesh, 1)]).toEqual([1, 1]);
  });

  it('measures distances in world space under a scaled parent', () => {
    const parent = new Group();
    parent.scale.setScalar(2);
    const mesh = create(box(0.1));
    parent.add(mesh);
    mesh.addInstances(2);
    place(mesh, 0, 0, 0, -1);
    place(mesh, 1, 0, 0, -2);
    mesh.addLOD(box(0.1), track(new MeshBasicMaterial()), 3);
    parent.updateMatrixWorld(true);
    const camera = perspective(new Vector3());
    mesh.performFrustumCulling(camera);
    expect(levelOf(mesh, 0)).toBe(0);
    expect(levelOf(mesh, 1)).toBe(1);
  });

  it.each([false, true])('culls every level with the owner bounds (BVH=%s)', (useBVH) => {
    const owner = box(0.1);
    const mesh = create(owner);
    mesh.addInstances(1);
    place(mesh, 0, 1.3, 0, -2);
    if (useBVH) mesh.computeBVH();
    const camera = perspective(new Vector3());
    mesh.updateMatrixWorld(true);
    mesh.addLOD(box(2), track(new MeshBasicMaterial()), 6);
    mesh.addShadowLOD(box(2));
    mesh.performFrustumCulling(camera);
    expect(drawn(mesh)).toEqual([[], [], []]);
    expectReference(mesh, camera, camera, false, useBVH);
    place(mesh, 0, 0, 0, -2);
    mesh.performFrustumCulling(camera);
    expect(levelOf(mesh, 0)).toBe(0);
    expectReference(mesh, camera, camera, false, useBVH);
  });

  it('keeps hidden, removed and reused IDs consistent and selects nothing for empty or hidden populations', () => {
    const mesh = create(box(0.2));
    mesh.addLOD(box(0.2), track(new MeshBasicMaterial()), 3);
    const camera = perspective(new Vector3());
    mesh.updateMatrixWorld(true);
    mesh.performFrustumCulling(camera);
    expect(drawn(mesh)).toEqual([[], []]);
    mesh.addInstances(3);
    place(mesh, 0, 0, 0, -1);
    place(mesh, 1, 0, 0, -5);
    place(mesh, 2, 0, 0, -6);
    mesh.performFrustumCulling(camera);
    expect(drawn(mesh)).toEqual([[0], [1, 2]]);
    mesh.setVisibilityAt(1, false);
    mesh.removeInstances(0);
    mesh.performFrustumCulling(camera);
    expect(drawn(mesh)).toEqual([[], [2]]);
    mesh.addInstances(1);
    place(mesh, 0, 0, 0, 5);
    mesh.performFrustumCulling(camera);
    expect(drawn(mesh)).toEqual([[], [2]]);
    place(mesh, 0, 0, 0, -1);
    mesh.performFrustumCulling(camera);
    expect(drawn(mesh)).toEqual([[0], [2]]);
    mesh.setVisibilityAt(0, false);
    mesh.setVisibilityAt(2, false);
    mesh.performFrustumCulling(camera);
    expect(drawn(mesh)).toEqual([[], []]);
    mesh.clearInstances();
    mesh.performFrustumCulling(camera);
    expect(drawn(mesh)).toEqual([[], []]);
  });

  it('bumps the index version of the level objects of the pass list only', () => {
    const mesh = create(box(0.2));
    mesh.addInstances(1);
    place(mesh, 0, 0, 0, -1);
    mesh.addLOD(box(0.2), track(new MeshBasicMaterial()), 3);
    mesh.addShadowLOD(box(1));
    mesh.updateMatrixWorld(true);
    const objects = mesh.LODInfo?.objects ?? [];
    const camera = perspective(new Vector3());
    let versions = objects.map((object) => object._indexBuffer.version);
    mesh.performFrustumCulling(camera);
    expect(objects.map((object, i) => object._indexBuffer.version > versions[i])).toEqual([true, true, false]);
    versions = objects.map((object) => object._indexBuffer.version);
    mesh.performFrustumCulling(orthographic(), camera);
    expect(objects.map((object, i) => object._indexBuffer.version > versions[i])).toEqual([false, false, true]);
    expect(drawn(mesh)).toEqual([[], [], [0]]);
  });

  it('passes the cameras and the level to onFrustumEnter and lets it reject IDs', () => {
    const mesh = create(box(0.2));
    mesh.addInstances(3);
    place(mesh, 0, 0, 0, -1);
    place(mesh, 1, 0, 0, -4);
    place(mesh, 2, 0, 0, -8);
    mesh.addLOD(box(0.2), track(new MeshBasicMaterial()), 3);
    mesh.addLOD(box(0.2), track(new MeshBasicMaterial()), 6);
    mesh.updateMatrixWorld(true);
    const camera = perspective(new Vector3());
    const calls: unknown[][] = [];
    mesh.onFrustumEnter = (id, view, viewLOD, level): boolean => {
      calls.push([id, view, viewLOD, level]);
      return id !== 1;
    };
    mesh.performFrustumCulling(camera);
    expect(calls).toEqual([[0, camera, camera, 0], [1, camera, camera, 1], [2, camera, camera, 2]]);
    expect(drawn(mesh)).toEqual([[0], [], [2]]);
  });
});

describe('LOD thresholds', () => {
  it.each(bvhModes)('includes exact distance thresholds, divides by zoom and jumps several levels ($name)', ({ config }) => {
    const mesh = create(box(0.01));
    mesh.addInstances(3);
    mesh.addLOD(box(0.01), track(new MeshBasicMaterial()), 3);
    mesh.addLOD(box(0.01), track(new MeshBasicMaterial()), 6);
    mesh.addLOD(box(0.01), track(new MeshBasicMaterial()), 9);
    mesh.updateMatrixWorld(true);
    const zs = [2.9999, 3, 3.0001];
    zs.forEach((z, id) => {
      place(mesh, id, 0, 0, -z);
    });
    if (config !== null) mesh.computeBVH(config);
    const camera = perspective(new Vector3());
    mesh.performFrustumCulling(camera);
    expect([0, 1, 2].map((id) => levelOf(mesh, id))).toEqual([0, 1, 1]);

    zs.forEach((z, id) => {
      place(mesh, id, 0, 0, -2 * z);
    });
    const zoomed = perspective(new Vector3(), undefined, 2);
    mesh.performFrustumCulling(zoomed);
    expect([0, 1, 2].map((id) => levelOf(mesh, id))).toEqual([0, 1, 1]);

    place(mesh, 0, 0, 0, -1);
    mesh.performFrustumCulling(camera);
    expect(levelOf(mesh, 0)).toBe(0);
    place(mesh, 0, 0, 0, -10);
    mesh.performFrustumCulling(camera);
    expect(levelOf(mesh, 0)).toBe(3);
    place(mesh, 0, 0, 0, -1);
    mesh.performFrustumCulling(camera);
    expect(levelOf(mesh, 0)).toBe(0);
  });

  it.each(bvhModes)('includes exact orthographic screen-size thresholds with zoom ($name)', ({ config }) => {
    const mesh = create(cross(0.5), { useDistanceForLOD: false });
    mesh.addInstances(3);
    mesh.addLOD(cross(0.5), track(new MeshBasicMaterial()), 0.25);
    mesh.addLOD(cross(0.5), track(new MeshBasicMaterial()), 0.1);
    mesh.updateMatrixWorld(true);
    [0.5001, 0.5, 0.4999].forEach((scale, id) => {
      place(mesh, id, 0, 0, 0, scale);
    });
    if (config !== null) mesh.computeBVH(config);
    mesh.performFrustumCulling(orthographic());
    expect([0, 1, 2].map((id) => levelOf(mesh, id))).toEqual([0, 1, 1]);
    mesh.performFrustumCulling(orthographic(2));
    expect([0, 1, 2].map((id) => levelOf(mesh, id))).toEqual([0, 0, 0]);
    place(mesh, 0, 0, 0, 0, 0.1);
    mesh.performFrustumCulling(orthographic());
    expect(levelOf(mesh, 0)).toBe(2);
  });

  it('separates perspective screen-size neighbors of a threshold', () => {
    const mesh = create(cross(0.5), { useDistanceForLOD: false });
    mesh.addInstances(2);
    const camera = perspective(new Vector3());
    const threshold = 0.5 / (4 * Math.tan(Math.PI / 6));
    mesh.addLOD(cross(0.5), track(new MeshBasicMaterial()), threshold);
    place(mesh, 0, 0, 0, -4 * (1 - 1e-4));
    place(mesh, 1, 0, 0, -4 * (1 + 1e-4));
    mesh.updateMatrixWorld(true);
    mesh.performFrustumCulling(camera);
    expect([levelOf(mesh, 0), levelOf(mesh, 1)]).toEqual([0, 1]);
  });

  it('selects the coarsest level for zero-size instances and level 0 at zero distance without NaN', () => {
    const mesh = create(cross(0.5), { useDistanceForLOD: false });
    mesh.addInstances(2);
    place(mesh, 0, 0, 0, -3, 0);
    place(mesh, 1, 0, 0, 0);
    mesh.addLOD(cross(0.5), track(new MeshBasicMaterial()), 0.2);
    mesh.addLOD(cross(0.5), track(new MeshBasicMaterial()), 0.1);
    mesh.updateMatrixWorld(true);
    mesh.performFrustumCulling(perspective(new Vector3()));
    expect([levelOf(mesh, 0), levelOf(mesh, 1)]).toEqual([2, 0]);
  });

  it('applies metric updates at the next selection', () => {
    const mesh = create(box(0.01));
    mesh.addInstances(3);
    [2, 4, 6].forEach((z, id) => {
      place(mesh, id, 0, 0, -z);
    });
    mesh.addLOD(box(0.01), track(new MeshBasicMaterial()), 3);
    mesh.addLOD(box(0.01), track(new MeshBasicMaterial()), 5);
    mesh.updateMatrixWorld(true);
    const camera = perspective(new Vector3());
    mesh.performFrustumCulling(camera);
    expect(drawn(mesh)).toEqual([[0], [1], [2]]);
    mesh.updateAllLOD([7, 9]);
    mesh.performFrustumCulling(camera);
    expect(drawn(mesh)).toEqual([[0, 1, 2], [], []]);
    mesh.updateAllLOD([1, 3]);
    mesh.performFrustumCulling(camera);
    expect(drawn(mesh)).toEqual([[], [0], [1, 2]]);
  });
});

describe('LOD hysteresis', () => {
  it.each(bvhModes)('relaxes only the current level threshold by distance ($name)', ({ config }) => {
    const mesh = create(box(0.01));
    mesh.addInstances(1);
    mesh.addLOD(box(0.01), track(new MeshBasicMaterial()), 10, 0.2);
    mesh.addLOD(box(0.01), track(new MeshBasicMaterial()), 20, 0.5);
    mesh.updateMatrixWorld(true);
    if (config !== null) mesh.computeBVH(config);
    const camera = perspective(new Vector3());
    const levelAt = (z: number): number => {
      place(mesh, 0, 0, 0, -z);
      mesh.performFrustumCulling(camera);
      return levelOf(mesh, 0);
    };
    expect([11, 9, 7.9, 9, 25, 12, 9, 5].map(levelAt)).toEqual([1, 1, 0, 0, 2, 2, 0, 0]);
  });

  it('relaxes only the current level threshold by screen size', () => {
    const mesh = create(cross(0.5), { useDistanceForLOD: false });
    mesh.addInstances(1);
    mesh.addLOD(cross(0.5), track(new MeshBasicMaterial()), 0.5, 0.2);
    mesh.addLOD(cross(0.5), track(new MeshBasicMaterial()), 0.25);
    mesh.updateMatrixWorld(true);
    const camera = orthographic();
    const levelAt = (scale: number): number => {
      place(mesh, 0, 0, 0, 0, scale);
      mesh.performFrustumCulling(camera);
      return levelOf(mesh, 0);
    };
    expect([0.8, 1.1, 1.3, 1.1, 0.4, 1.1].map(levelAt)).toEqual([1, 1, 0, 0, 2, 0]);
  });

  it('resets the state on reuse and on structural changes, and keeps it on updates and culling', () => {
    const mesh = create(box(0.01));
    mesh.addInstances(1);
    mesh.addLOD(box(0.01), track(new MeshBasicMaterial()), 10, 0.2);
    mesh.updateMatrixWorld(true);
    const camera = perspective(new Vector3());
    const select = (z: number): number => {
      place(mesh, 0, 0, 0, -z);
      mesh.performFrustumCulling(camera);
      return levelOf(mesh, 0);
    };
    expect(select(11)).toBe(1);
    expect(select(9)).toBe(1);
    mesh.updateLOD(1, 10, 0.2);
    expect(select(9)).toBe(1);
    place(mesh, 0, 0, 0, 20);
    mesh.performFrustumCulling(camera);
    expect(mesh.count + (mesh.LODInfo?.objects[1].count ?? 0)).toBe(0);
    expect(select(9)).toBe(1);
    mesh.removeInstances(0);
    mesh.addInstances(1);
    expect(select(9)).toBe(0);
    expect(select(11)).toBe(1);
    mesh.addLOD(box(0.01), track(new MeshBasicMaterial()), 30);
    expect(select(9)).toBe(0);
    expect(select(11)).toBe(1);
    mesh.removeLOD(2);
    expect(select(9)).toBe(0);
  });

  it('resets the shadow hysteresis of reused IDs without main levels', () => {
    const mesh = create(box(0.01));
    mesh.addInstances(1);
    mesh.addShadowLOD(box(0.02));
    mesh.addShadowLOD(box(0.03), 10, 0.2);
    mesh.updateMatrixWorld(true);
    const camera = perspective(new Vector3());
    const shadowCamera = orthographic(0.01, new Vector3(0, 0, 50));
    const select = (z: number): number => {
      place(mesh, 0, 0, 0, -z);
      mesh.performFrustumCulling(shadowCamera, camera);
      return levelOf(mesh, 0, true);
    };
    expect([select(11), select(9)]).toEqual([1, 1]);
    mesh.removeInstances(0);
    mesh.addInstances(1);
    expect(select(9)).toBe(0);
  });

  it('starts hysteresis enabled after a selection without memory', () => {
    const mesh = create(box(0.01));
    mesh.addInstances(1);
    mesh.addLOD(box(0.01), track(new MeshBasicMaterial()), 10);
    mesh.updateMatrixWorld(true);
    const camera = perspective(new Vector3());
    const levelAt = (z: number): number => {
      place(mesh, 0, 0, 0, -z);
      mesh.performFrustumCulling(camera);
      return levelOf(mesh, 0);
    };
    expect(levelAt(11)).toBe(1);
    mesh.updateLOD(1, undefined, 0.2);
    expect([9, 11, 9].map(levelAt)).toEqual([0, 1, 1]);
    mesh.updateLOD(1, undefined, 0);
    mesh.updateLOD(1, undefined, 0.2);
    expect(levelAt(9)).toBe(0);
  });

  it('keeps one state per LOD camera and resets reused IDs in every state', () => {
    const mesh = create(box(0.01));
    mesh.addInstances(1);
    place(mesh, 0, 0, 0, -9);
    mesh.addLOD(box(0.01), track(new MeshBasicMaterial()), 10, 0.2);
    mesh.updateMatrixWorld(true);
    const first = perspective(new Vector3(0, 0, 2));
    const second = perspective(new Vector3());
    const levelFrom = (camera: PerspectiveCamera, z: number): number => {
      camera.position.z = z;
      camera.updateMatrixWorld(true);
      mesh.performFrustumCulling(camera);
      return levelOf(mesh, 0);
    };
    expect([levelFrom(first, 2), levelFrom(first, 0)]).toEqual([1, 1]);
    expect(levelFrom(second, 0)).toBe(0);
    expect(levelFrom(first, 0)).toBe(1);
    expect(levelFrom(second, 0)).toBe(0);
    expect([levelFrom(second, 2), levelFrom(second, 0), levelFrom(first, 0)]).toEqual([1, 1, 1]);
    mesh.removeInstances(0);
    mesh.addInstances(1);
    place(mesh, 0, 0, 0, -9);
    expect([levelFrom(first, 0), levelFrom(second, 0)]).toEqual([0, 0]);
  });

  it('shares the state of a LOD camera between shadow passes of different shadow cameras', () => {
    const mesh = create(box(0.01));
    mesh.addInstances(1);
    mesh.addShadowLOD(box(0.02));
    mesh.addShadowLOD(box(0.03), 10, 0.2);
    mesh.updateMatrixWorld(true);
    const camera = perspective(new Vector3());
    const other = perspective(new Vector3());
    const lights = [orthographic(0.01, new Vector3(0, 0, 50)), orthographic(0.01, new Vector3(0, 0, 40))];
    const select = (light: number, cameraLOD: Camera, z: number): number => {
      place(mesh, 0, 0, 0, -z);
      mesh.performFrustumCulling(lights[light], cameraLOD);
      return levelOf(mesh, 0, true);
    };
    expect([select(0, camera, 11), select(1, camera, 9), select(0, camera, 9)]).toEqual([1, 1, 1]);
    expect(select(1, other, 9)).toBe(0);
    expect(select(0, camera, 9)).toBe(1);

    const main = create(box(0.01));
    main.addInstances(1);
    main.addLOD(box(0.01), track(new MeshBasicMaterial()), 10, 0.2);
    main.updateMatrixWorld(true);
    place(main, 0, 0, 0, -11);
    main.performFrustumCulling(camera);
    place(main, 0, 0, 0, -9);
    main.performFrustumCulling(lights[0], camera);
    expect(levelOf(main, 0, true)).toBe(1);
    main.performFrustumCulling(lights[1], other);
    expect(levelOf(main, 0, true)).toBe(0);
  });

  it('allocates states and relaxed thresholds only for lists with hysteresis and sizes the scratch arrays to the levels', () => {
    const mesh = create(box(0.01));
    mesh.addInstances(1);
    place(mesh, 0, 0, 0, -11);
    mesh.addLOD(box(0.01), track(new MeshBasicMaterial()), 10);
    mesh.addLOD(box(0.01), track(new MeshBasicMaterial()), 20);
    mesh.addShadowLOD(box(0.02));
    mesh.addShadowLOD(box(0.03), 10);
    mesh.updateMatrixWorld(true);
    const info = mesh._LODInfo as LODInfoData;
    const render = info.render as LODList;
    const shadowRender = info.shadowRender as LODList;
    const camera = perspective(new Vector3());
    const other = perspective(new Vector3());
    const light = orthographic(0.01, new Vector3(0, 0, 50));
    const selectBoth = (cameraLOD: Camera): void => {
      mesh.performFrustumCulling(cameraLOD);
      mesh.performFrustumCulling(light, cameraLOD);
    };
    expect([render.thresholds.length, render.counts.length, render.relaxedThresholds.length]).toEqual([3, 3, 0]);
    expect([shadowRender.thresholds.length, shadowRender.counts.length, shadowRender.relaxedThresholds.length]).toEqual([2, 2, 0]);
    selectBoth(camera);
    expect([render.cameraStates.length, shadowRender.cameraStates.length]).toEqual([0, 0]);

    mesh.updateShadowLOD(1, undefined, 0.2);
    expect(shadowRender.relaxedThresholds.length).toBe(2);
    selectBoth(camera);
    expect([render.cameraStates.length, shadowRender.cameraStates.length]).toEqual([0, 1]);
    const state = shadowRender.cameraStates[0].levelById;
    expect(state.length).toBe(mesh.capacity);
    selectBoth(camera);
    selectBoth(other);
    expect(shadowRender.cameraStates.length).toBe(2);
    expect(shadowRender.cameraStates[0].levelById).toBe(state);
    mesh.updateShadowLOD(1, undefined, 0.3);
    expect(shadowRender.cameraStates.length).toBe(2);
    mesh.updateAllShadowLOD(undefined, 0);
    expect([shadowRender.cameraStates.length, shadowRender.relaxedThresholds.length]).toEqual([0, 0]);

    mesh.updateAllLOD(undefined, 0.1);
    selectBoth(camera);
    expect([render.cameraStates.length, render.relaxedThresholds.length, shadowRender.cameraStates.length]).toEqual([1, 3, 0]);
    mesh.removeLOD(2);
    expect([render.cameraStates.length, render.thresholds.length, render.counts.length, render.relaxedThresholds.length]).toEqual([0, 2, 2, 2]);
    selectBoth(camera);
    expect(render.cameraStates.length).toBe(1);
    mesh.addLOD(box(0.01), track(new MeshBasicMaterial()), 30);
    expect([render.cameraStates.length, render.thresholds.length, render.relaxedThresholds.length]).toEqual([0, 3, 3]);
  });

  it('resizes the state of every LOD camera with the owner capacity', () => {
    const mesh = create(box(0.01), { capacity: 2 });
    mesh.addInstances(1);
    place(mesh, 0, 0, 0, -9);
    mesh.addLOD(box(0.01), track(new MeshBasicMaterial()), 10, 0.2);
    mesh.updateMatrixWorld(true);
    const cameras = [perspective(new Vector3()), perspective(new Vector3())];
    const levels = (): number[] => cameras.map((camera) => {
      camera.position.z = 0;
      camera.updateMatrixWorld(true);
      mesh.performFrustumCulling(camera);
      return levelOf(mesh, 0);
    });
    for (const camera of cameras) {
      camera.position.z = 2;
      camera.updateMatrixWorld(true);
      mesh.performFrustumCulling(camera);
    }
    const render = (mesh._LODInfo as LODInfoData).render as LODList;
    mesh.resizeCapacity(600);
    expect(render.cameraStates.map((entry) => entry.levelById.length)).toEqual([600, 600]);
    expect(levels()).toEqual([1, 1]);
    mesh.resizeCapacity(1);
    expect(render.cameraStates.map((entry) => entry.levelById.length)).toEqual([1, 1]);
    expect(levels()).toEqual([1, 1]);
  });

  it('drops the state of collected LOD cameras at the next selection', () => {
    const references: Array<{ target: object | undefined }> = [];
    class TestWeakRef<T extends object> {
      public target: T | undefined;
      public constructor(target: T) {
        this.target = target;
        references.push(this);
      }

      public deref(): T | undefined {
        return this.target;
      }
    }
    vi.stubGlobal('WeakRef', TestWeakRef);
    try {
      const mesh = create(box(0.01));
      mesh.addInstances(1);
      place(mesh, 0, 0, 0, -11);
      mesh.addLOD(box(0.01), track(new MeshBasicMaterial()), 10, 0.2);
      mesh.updateMatrixWorld(true);
      const render = (mesh._LODInfo as LODInfoData).render as LODList;
      const first = perspective(new Vector3());
      const second = perspective(new Vector3());
      mesh.performFrustumCulling(first);
      mesh.performFrustumCulling(second);
      expect(references.map((entry) => entry.target)).toEqual([first, second]);
      references[0].target = undefined;
      mesh.removeInstances(0);
      mesh.addInstances(1);
      place(mesh, 0, 0, 0, -11);
      mesh.performFrustumCulling(second);
      expect(render.cameraStates.map((entry) => entry.camera.deref())).toEqual([second]);
      mesh.performFrustumCulling(first);
      expect(render.cameraStates.map((entry) => entry.camera.deref())).toEqual([second, first]);
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it('keeps independent states for the main and the shadow list', () => {
    const mesh = create(box(0.01));
    mesh.addInstances(1);
    mesh.addLOD(box(0.01), track(new MeshBasicMaterial()), 10, 0.2);
    mesh.addShadowLOD(box(0.02));
    mesh.addShadowLOD(box(0.03), 10, 0.2);
    mesh.updateMatrixWorld(true);
    const camera = perspective(new Vector3());
    const shadowCamera = orthographic(0.01, new Vector3(0, 0, 50));
    place(mesh, 0, 0, 0, -11);
    mesh.performFrustumCulling(camera);
    expect(levelOf(mesh, 0)).toBe(1);
    place(mesh, 0, 0, 0, -9);
    mesh.performFrustumCulling(shadowCamera, camera);
    expect(levelOf(mesh, 0, true)).toBe(0);
    mesh.performFrustumCulling(camera);
    expect(levelOf(mesh, 0)).toBe(1);
    mesh.performFrustumCulling(shadowCamera, camera);
    expect(levelOf(mesh, 0, true)).toBe(0);
    place(mesh, 0, 0, 0, -11);
    mesh.performFrustumCulling(shadowCamera, camera);
    expect(levelOf(mesh, 0, true)).toBe(1);
    place(mesh, 0, 0, 0, -9);
    mesh.performFrustumCulling(shadowCamera, camera);
    expect(levelOf(mesh, 0, true)).toBe(1);
  });
});

describe('shadow LOD selection', () => {
  it.each(bvhModes)('culls with the shadow camera and measures with the LOD camera ($name)', ({ config }) => {
    const mesh = create(box(1), { capacity: 200 });
    populate(mesh, 200, 5, 'uniform');
    mesh.addLOD(box(1), track(new MeshBasicMaterial()), 20);
    mesh.updateMatrixWorld(true);
    if (config !== null) mesh.computeBVH(config);
    const camera = perspective(new Vector3(0, 0, 10), new Vector3(0, 0, -30));
    const shadowCamera = new OrthographicCamera(-15, 15, 15, -15, 0.1, 200);
    shadowCamera.position.set(30, 30, 0);
    shadowCamera.lookAt(0, 0, -30);
    shadowCamera.updateMatrixWorld(true);
    mesh.performFrustumCulling(shadowCamera, camera);
    expectReference(mesh, shadowCamera, camera, true, config !== null);
    mesh.addShadowLOD(box(2));
    mesh.addShadowLOD(box(3), 15);
    mesh.addShadowLOD(mesh.geometry, 30);
    if (config !== null) mesh.computeBVH(config);
    mesh.performFrustumCulling(shadowCamera, camera);
    expectReference(mesh, shadowCamera, camera, true, config !== null);
    mesh.performFrustumCulling(camera);
    expectReference(mesh, camera, camera, false, config !== null);
  });

  it('selects every visible instance into the owner in main passes with only shadow levels', () => {
    const mesh = create(box(0.2));
    mesh.addInstances(2);
    place(mesh, 0, 0, 0, -1);
    place(mesh, 1, 0, 0, -50);
    mesh.addShadowLOD(box(1), 0);
    mesh.updateMatrixWorld(true);
    mesh.performFrustumCulling(perspective(new Vector3()));
    expect(drawn(mesh)).toEqual([[0, 1], []]);
  });

  it('rejects orthographic LOD cameras with the distance metric only', () => {
    const mesh = create(box(0.2));
    mesh.addInstances(1);
    mesh.updateMatrixWorld(true);
    expect(() => {
      mesh.performFrustumCulling(orthographic());
    }).not.toThrow();
    mesh.addLOD(box(0.2), track(new MeshBasicMaterial()), 3);
    expect(() => {
      mesh.performFrustumCulling(orthographic());
    }).toThrow(Error);
    expect(() => {
      mesh.performFrustumCulling(orthographic(), perspective(new Vector3(0, 0, 5)));
    }).not.toThrow();
    const screen = create(box(0.2), { useDistanceForLOD: false });
    screen.addInstances(1);
    screen.addLOD(box(0.2), track(new MeshBasicMaterial()), 0.1);
    screen.updateMatrixWorld(true);
    expect(() => {
      screen.performFrustumCulling(orthographic());
    }).not.toThrow();
  });

  it('measures shadow levels from a perspective main camera behind an orthographic shadow camera (legacy defect)', () => {
    const mesh = create(box(0.2));
    mesh.addInstances(2);
    place(mesh, 0, 0, 0, -1);
    place(mesh, 1, 0, 0, -5);
    mesh.addShadowLOD(box(0.2), 0);
    mesh.addShadowLOD(box(0.4), 3);
    mesh.updateMatrixWorld(true);
    const shadowCamera = orthographic(0.1, new Vector3(0, 0, 50));
    mesh.performFrustumCulling(shadowCamera, perspective(new Vector3()));
    expect([levelOf(mesh, 0, true), levelOf(mesh, 1, true)]).toEqual([0, 1]);
  });

  it('supports the WebGPU clip-space convention for culling', () => {
    const mesh = create(box(0.2));
    mesh.addInstances(2);
    place(mesh, 0, 0, 0, -1);
    place(mesh, 1, 0, 0, -5);
    mesh.addLOD(box(0.2), track(new MeshBasicMaterial()), 3);
    mesh.updateMatrixWorld(true);
    const camera = perspective(new Vector3());
    camera.coordinateSystem = WebGPUCoordinateSystem;
    camera.updateProjectionMatrix();
    mesh.performFrustumCulling(camera);
    expect(drawn(mesh)).toEqual([[0], [1]]);
  });
});

describe('LOD selection cache', () => {
  it('selects once per view through any level and again after LOD changes and LOD camera movement', () => {
    const mesh = create(box(0.2));
    mesh.addInstances(2);
    place(mesh, 0, 0, 0, -1);
    place(mesh, 1, 0, 0, -5);
    mesh.addLOD(box(0.2), track(new MeshBasicMaterial()), 3);
    mesh.addShadowLOD(box(0.4));
    mesh.updateMatrixWorld(true);
    const [, level, shadowOnly] = mesh.LODInfo?.objects ?? [];
    const selections = vi.spyOn(mesh, 'performFrustumCulling');
    const levelSelections = vi.spyOn(level, 'performFrustumCulling');
    const camera = perspective(new Vector3());
    const shadowCamera = orthographic(0.1, new Vector3(0, 0, 50));

    level._adapter.prepareSelection(camera, 1, camera);
    mesh._adapter.prepareSelection(camera, 1, camera);
    shadowOnly._adapter.prepareSelection(camera, 1, camera);
    expect(selections).toHaveBeenCalledTimes(1);
    expect(levelSelections).not.toHaveBeenCalled();
    expect(drawn(mesh)).toEqual([[0], [1], []]);

    mesh.updateLOD(1, 6);
    level._adapter.prepareSelection(camera, 2, camera);
    expect(selections).toHaveBeenCalledTimes(2);
    expect(drawn(mesh)).toEqual([[0, 1], [], []]);

    shadowOnly._adapter.prepareSelection(shadowCamera, 2, camera);
    mesh._adapter.prepareSelection(shadowCamera, 2, camera);
    expect(selections).toHaveBeenCalledTimes(3);
    expect(drawn(mesh)).toEqual([[], [], [0, 1]]);
    camera.position.z = 2;
    camera.updateMatrixWorld(true);
    shadowOnly._adapter.prepareSelection(shadowCamera, 3, camera);
    expect(selections).toHaveBeenCalledTimes(4);
  });

  /** Two instances on level 0 (ID 1 nearer, so a sorted prefix is [1, 0]) and one on level 1, with one shadow level. */
  function twoLists(): { mesh: InstancedMesh2; level: InstancedMesh2; shadowOnly: InstancedMesh2 } {
    const mesh = create(box(0.2));
    mesh.addInstances(3);
    place(mesh, 0, 0, 0, -2);
    place(mesh, 1, 0, 0, -1);
    place(mesh, 2, 0, 0, -5);
    mesh.addLOD(box(0.2), track(new MeshBasicMaterial()), 3);
    mesh.addShadowLOD(box(0.4));
    mesh.updateMatrixWorld(true);
    const [, level, shadowOnly] = mesh.LODInfo?.objects ?? [];
    return { mesh, level, shadowOnly };
  }

  it('keeps the selection of each list across a selection of the other one and restores its counts', () => {
    const { mesh, level, shadowOnly } = twoLists();
    const selections = vi.spyOn(mesh, 'performFrustumCulling');
    const camera = perspective(new Vector3());
    const shadowCamera = orthographic(0.1, new Vector3(0, 0, 50));

    mesh._adapter.prepareSelection(camera, 1, camera);
    shadowOnly._adapter.prepareSelection(shadowCamera, 1, camera);
    expect(drawn(mesh)).toEqual([[], [], [0, 1, 2]]);
    level._adapter.prepareSelection(camera, 1, camera);
    expect(selections).toHaveBeenCalledTimes(2);
    expect(drawn(mesh)).toEqual([[0, 1], [2], []]);
    shadowOnly._adapter.prepareSelection(shadowCamera, 2, camera);
    expect(selections).toHaveBeenCalledTimes(2);
    expect(drawn(mesh)).toEqual([[], [], [0, 1, 2]]);
  });

  it('keeps sorted main prefixes across a shadow selection', () => {
    const { mesh, level, shadowOnly } = twoLists();
    mesh.sortObjects = true;
    const selections = vi.spyOn(mesh, 'performFrustumCulling');
    const camera = perspective(new Vector3());
    const shadowCamera = orthographic(0.1, new Vector3(0, 0, 50));
    const prefix = (object: InstancedMesh2): number[] => Array.from(object._indexBuffer.array.subarray(0, object.count));

    level._adapter.prepareSelection(camera, 1, camera);
    mesh._adapter.prepareSelection(camera, 1, camera);
    expect(prefix(mesh)).toEqual([1, 0]);
    shadowOnly._adapter.prepareSelection(shadowCamera, 1, camera);
    mesh._adapter.prepareSelection(camera, 1, camera);
    level._adapter.prepareSelection(camera, 1, camera);
    expect(selections).toHaveBeenCalledTimes(2);
    expect([prefix(mesh), prefix(level)]).toEqual([[1, 0], [2]]);
  });

  it.each(['owner', 'level'] as const)('selects again after the other list rewrote a shared level object (%s)', (shared) => {
    const mesh = create(box(0.2));
    mesh.addInstances(2);
    place(mesh, 0, 0, 0, -1);
    place(mesh, 1, 0, 0, -5);
    const levelGeometry = box(0.2);
    mesh.addLOD(levelGeometry, track(new MeshBasicMaterial()), 3);
    mesh.addShadowLOD(shared === 'owner' ? mesh.geometry : levelGeometry);
    mesh.updateMatrixWorld(true);
    const level = mesh.LODInfo?.objects[1] as InstancedMesh2;
    const selections = vi.spyOn(mesh, 'performFrustumCulling');
    const camera = perspective(new Vector3());
    const shadowCamera = orthographic(0.1, new Vector3(0, 0, 50));
    const shadowObject = shared === 'owner' ? mesh : level;

    mesh._adapter.prepareSelection(camera, 1, camera);
    shadowObject._adapter.prepareSelection(shadowCamera, 1, camera);
    expect(drawn(mesh)).toEqual(shared === 'owner' ? [[0, 1], []] : [[], [0, 1]]);
    level._adapter.prepareSelection(camera, 1, camera);
    expect(selections).toHaveBeenCalledTimes(3);
    expect(drawn(mesh)).toEqual([[0], [1]]);
    shadowObject._adapter.prepareSelection(shadowCamera, 1, camera);
    expect(selections).toHaveBeenCalledTimes(4);
  });

  it('shares one selection between main and shadow passes without shadow levels', () => {
    const mesh = create(box(0.2));
    mesh.addInstances(2);
    place(mesh, 0, 0, 0, -1);
    place(mesh, 1, 0, 0, -5);
    mesh.addLOD(box(0.2), track(new MeshBasicMaterial()), 3);
    mesh.updateMatrixWorld(true);
    const selections = vi.spyOn(mesh, 'performFrustumCulling');
    const camera = perspective(new Vector3());
    const shadowCamera = orthographic(0.1, new Vector3(0, 0, 50));
    mesh._adapter.prepareSelection(camera, 1, camera);
    mesh._adapter.prepareSelection(shadowCamera, 1, camera);
    mesh._adapter.prepareSelection(camera, 1, camera);
    expect(selections).toHaveBeenCalledTimes(3);
    expect(drawn(mesh)).toEqual([[0], [1]]);
  });

  it('keeps the owner selection of main passes with only shadow levels', () => {
    const mesh = create(box(0.2));
    mesh.addInstances(2);
    place(mesh, 0, 0, 0, -1);
    place(mesh, 1, 0, 0, -50);
    mesh.addShadowLOD(box(1), 0);
    mesh.updateMatrixWorld(true);
    const shadowOnly = mesh.LODInfo?.objects[1] as InstancedMesh2;
    const selections = vi.spyOn(mesh, 'performFrustumCulling');
    const camera = perspective(new Vector3());
    mesh._adapter.prepareSelection(camera, 1, camera);
    shadowOnly._adapter.prepareSelection(orthographic(0.1, new Vector3(0, 0, 50)), 1, camera);
    expect(drawn(mesh)).toEqual([[], [0, 1]]);
    mesh._adapter.prepareSelection(camera, 1, camera);
    expect(selections).toHaveBeenCalledTimes(2);
    expect(drawn(mesh)).toEqual([[0, 1], []]);
  });

  it('selects the main list again after another selection of it, a new render with onFrustumEnter, or automatic culling toggled', () => {
    const { mesh, shadowOnly } = twoLists();
    const selections = vi.spyOn(mesh, 'performFrustumCulling');
    const camera = perspective(new Vector3());
    const shadowCamera = orthographic(0.1, new Vector3(0, 0, 50));
    mesh._adapter.prepareSelection(camera, 1, camera);
    mesh.performFrustumCulling(perspective(new Vector3(0, 0, 3)));
    mesh._adapter.prepareSelection(camera, 1, camera);
    expect(selections).toHaveBeenCalledTimes(3);
    expect(drawn(mesh)).toEqual([[0, 1], [2], []]);

    mesh.onFrustumEnter = () => true;
    mesh._adapter.prepareSelection(camera, 2, camera);
    shadowOnly._adapter.prepareSelection(shadowCamera, 2, camera);
    mesh._adapter.prepareSelection(camera, 2, camera);
    expect(selections).toHaveBeenCalledTimes(5);
    mesh._adapter.prepareSelection(camera, 3, camera);
    expect(selections).toHaveBeenCalledTimes(6);

    mesh.autoFrustumCulling = false;
    mesh._adapter.prepareSelection(camera, 3, camera);
    mesh.autoFrustumCulling = true;
    mesh._adapter.prepareSelection(camera, 3, camera);
    shadowOnly._adapter.prepareSelection(shadowCamera, 3, camera);
    expect(selections).toHaveBeenCalledTimes(8);
  });

  it('ignores the LOD camera of meshes without levels', () => {
    const mesh = create(box(0.2));
    mesh.addInstances(1);
    mesh.updateMatrixWorld(true);
    const selections = vi.spyOn(mesh, 'performFrustumCulling');
    const camera = perspective(new Vector3());
    const shadowCamera = orthographic();
    mesh._adapter.prepareSelection(shadowCamera, 1, camera);
    camera.position.z = 3;
    camera.updateMatrixWorld(true);
    mesh._adapter.prepareSelection(shadowCamera, 1, camera);
    expect(selections).toHaveBeenCalledTimes(1);
  });

  it('keeps every level prefix when automatic culling is disabled on the owner', () => {
    const mesh = create(box(0.2));
    mesh.addInstances(2);
    place(mesh, 0, 0, 0, -1);
    place(mesh, 1, 0, 0, -5);
    mesh.addLOD(box(0.2), track(new MeshBasicMaterial()), 3);
    mesh.updateMatrixWorld(true);
    const level = mesh.LODInfo?.objects[1] as InstancedMesh2;
    const camera = perspective(new Vector3());
    level._adapter.prepareSelection(camera, 1, camera);
    mesh.autoFrustumCulling = false;
    camera.position.z = -10;
    camera.updateMatrixWorld(true);
    level._adapter.prepareSelection(camera, 2, camera);
    expect(drawn(mesh)).toEqual([[0], [1]]);
  });
});

describe('LOD levels proven by the BVH', () => {
  type Setup = (mesh: InstancedMesh2) => void;

  function bvhOf(mesh: InstancedMesh2): NonNullable<InstancedMesh2['bvh']> {
    return mesh.bvh as NonNullable<InstancedMesh2['bvh']>;
  }

  /**
   * Two identical BVH meshes: the first proves levels in the BVH, the second chooses each level from its matrix (its BVH reports the
   * metric point outside its bounds, which falls back to the per-instance levels with the same candidates).
   */
  function twins(setup: Setup, config: BVHParams, parent: Group): [InstancedMesh2, InstancedMesh2] {
    const result: InstancedMesh2[] = [];
    for (let i = 0; i < 2; i++) {
      const mesh = create(box(0.8), { capacity: 600 });
      parent.add(mesh);
      setup(mesh);
      mesh.computeBVH(config);
      if (i === 1) vi.spyOn(bvhOf(mesh), 'boundsContain').mockReturnValue(false);
      result.push(mesh);
    }
    parent.updateMatrixWorld(true);
    return [result[0], result[1]];
  }

  const configs: Array<{ name: string; config: BVHParams }> = [
    { name: 'margin 0', config: {} },
    { name: 'accurate margin', config: { margin: 0.5, accurateCulling: true } },
    { name: 'conservative margin', config: { margin: 0.5, accurateCulling: false } },
    { name: 'boxes from spheres', config: { getBBoxFromBSphere: true } }
  ];

  it.each(configs)('assigns the levels of the per-instance path with shadow lists, a rotated and scaled parent and far coordinates ($name)', ({ config }) => {
    const parent = new Group();
    parent.position.set(1e4, -3e3, 5e3);
    parent.rotation.set(0.3, -0.4, 0.2);
    parent.scale.setScalar(1.5);
    const setup: Setup = (mesh) => {
      populate(mesh, 600, 21, 'awkward');
      mesh.addLOD(box(1.2), track(new MeshBasicMaterial()), 15);
      mesh.addLOD(box(3), track(new MeshBasicMaterial()), 35);
      mesh.addLOD(box(0.5), track(new MeshBasicMaterial()), 60);
      mesh.addShadowLOD(box(2));
      mesh.addShadowLOD(box(0.4), 25);
      for (let id = 0; id < 600; id += 9) mesh.setVisibilityAt(id, false);
    };
    const [proven, exact] = twins(setup, config, parent);
    const spy = vi.spyOn(bvhOf(proven), 'frustumCullingLOD');
    const shadowCamera = orthographic(0.05, new Vector3(1e4, -3e3 + 30, 5e3 + 10));

    for (let step = 0; step < 24; step++) {
      const z = 5e3 + 25 - step * 4;
      const camera = perspective(new Vector3(1e4 + Math.sin(step) * 6, -3e3 + 4, z), new Vector3(1e4, -3e3, z - 40), 0.75 + (step % 3) * 0.5);
      for (const mesh of [proven, exact]) mesh.performFrustumCulling(camera);
      expect(drawn(proven)).toEqual(drawn(exact));
      for (const mesh of [proven, exact]) mesh.performFrustumCulling(shadowCamera, camera);
      expect(drawn(proven)).toEqual(drawn(exact));
    }
    expect(spy).toHaveBeenCalledTimes(48);
    expect(drawn(proven).flat().length).toBeGreaterThan(0);
  });

  it('chooses levels per instance with hysteresis and with a nonuniformly scaled parent', () => {
    for (const [hysteresis, scale] of [[0.2, new Vector3(1, 1, 1)], [0, new Vector3(1.5, 0.75, 2)]] as const) {
      const parent = new Group();
      parent.scale.copy(scale);
      const mesh = create(box(0.2));
      parent.add(mesh);
      mesh.addInstances(2);
      place(mesh, 0, 0, 0, -1);
      place(mesh, 1, 0, 0, -5);
      mesh.addLOD(box(0.2), track(new MeshBasicMaterial()), 3, hysteresis);
      mesh.computeBVH();
      parent.updateMatrixWorld(true);
      const bvh = bvhOf(mesh);
      const spy = vi.spyOn(bvh, 'frustumCullingLOD');
      const camera = perspective(new Vector3());
      mesh.performFrustumCulling(camera);
      expect(spy.mock.results.every((result) => result.value === false)).toBe(true);
      expect(spy.mock.calls.length).toBe(hysteresis > 0 ? 0 : 1);
      expectReference(mesh, camera, camera, false, true);
    }
  });

  it('keeps leaf boxes around the metric point under float32 rounding', () => {
    const geometry = box(0.006);
    geometry.boundingSphere = new Sphere(new Vector3(0.003, 0, 0), 0.0031);
    const mesh = create(geometry);
    mesh.addInstances(1);
    place(mesh, 0, 100000, 0, 0);
    mesh.addLOD(box(0.006), track(new MeshBasicMaterial()), 3);
    mesh.computeBVH();
    mesh.updateMatrixWorld(true);
    expect(bvhOf(mesh).nodes[0]?.box[1]).toBeGreaterThanOrEqual(100000.003);
    const camera = perspective(new Vector3(100000.003 - 3 - 1e-6, 0, 0), new Vector3(100001, 0, 0));
    const spy = vi.spyOn(bvhOf(mesh), 'frustumCullingLOD');
    mesh.performFrustumCulling(camera);
    expect(spy).toHaveBeenCalledOnce();
    expect(levelOf(mesh, 0)).toBe(1);
  });

  it('chooses levels per instance when the metric center is outside the leaf boxes', () => {
    const geometry = box(1);
    geometry.boundingSphere = new Sphere(new Vector3(0, 0, 4), 0.5);
    const mesh = create(geometry, { capacity: 200 });
    populate(mesh, 200, 5, 'uniform');
    mesh.addLOD(box(1), track(new MeshBasicMaterial()), 20);
    mesh.addLOD(box(1), track(new MeshBasicMaterial()), 40);
    mesh.computeBVH();
    mesh.updateMatrixWorld(true);
    const spy = vi.spyOn(bvhOf(mesh), 'frustumCullingLOD');
    const camera = perspective(new Vector3(0, 0, 10), new Vector3(0, 0, -30));
    mesh.performFrustumCulling(camera);
    expect(spy).not.toHaveBeenCalled();
    const levelAt = (center: Vector3, id: number): number => {
      const distance = center.clone().applyMatrix4(mesh.getMatrixAt(id, new Matrix4())).distanceTo(camera.position);
      return distance >= 40 ? 2 : distance >= 20 ? 1 : 0;
    };
    let moved = 0;
    drawn(mesh).forEach((ids, level) => {
      for (const id of ids) {
        expect(levelAt(new Vector3(0, 0, 4), id)).toBe(level);
        if (levelAt(new Vector3(), id) !== level) moved++;
      }
    });
    expect(moved).toBeGreaterThan(0);
  });

  it('proves levels in the BVH without automatic updates, from leaves moved by hand', () => {
    const mesh = create(box(0.2));
    mesh.addInstances(2);
    place(mesh, 0, 0, 0, -1);
    place(mesh, 1, 0, 0, -5);
    mesh.addLOD(box(0.2), track(new MeshBasicMaterial()), 3);
    mesh.computeBVH();
    mesh.updateMatrixWorld(true);
    mesh.autoUpdateBVH = false;
    place(mesh, 0, 0, 0, -5);
    place(mesh, 1, 0, 0, -1);
    bvhOf(mesh).move(0);
    bvhOf(mesh).move(1);
    const spy = vi.spyOn(bvhOf(mesh), 'frustumCullingLOD');
    const camera = perspective(new Vector3());
    mesh.performFrustumCulling(camera);
    expect(spy).toHaveBeenCalledOnce();
    expect(levelOf(mesh, 0)).toBe(1);
    expect(levelOf(mesh, 1)).toBe(0);
    expectReference(mesh, camera, camera, false, true);
  });

  it('proves the level of a stale leaf without automatic updates: keeping leaves around their instances is up to the user', () => {
    const mesh = create(box(0.2));
    mesh.addInstances(1);
    place(mesh, 0, 0, 0, -1);
    mesh.addLOD(box(0.2), track(new MeshBasicMaterial()), 3);
    mesh.computeBVH();
    mesh.updateMatrixWorld(true);
    mesh.autoUpdateBVH = false;
    place(mesh, 0, 0, 0, -5);
    const spy = vi.spyOn(bvhOf(mesh), 'frustumCullingLOD');
    mesh.performFrustumCulling(perspective(new Vector3()));
    expect(spy).toHaveBeenCalledOnce();
    expect(levelOf(mesh, 0)).toBe(0);
  });

  it('passes proven and per-instance levels to onFrustumEnter and lets it reject IDs', () => {
    const mesh = create(box(0.2));
    const zs = [-1, -1.3, -4, -4.3, -8, -8.3, -3];
    mesh.addInstances(zs.length);
    zs.forEach((z, id) => {
      place(mesh, id, 0, 0, z);
    });
    mesh.addLOD(box(0.2), track(new MeshBasicMaterial()), 3);
    mesh.addLOD(box(0.2), track(new MeshBasicMaterial()), 6);
    mesh.computeBVH();
    mesh.updateMatrixWorld(true);
    const camera = new PerspectiveCamera(60, 1, 2, 100);
    camera.updateMatrixWorld(true);
    const calls: Array<[number, Camera, Camera | undefined, number | undefined]> = [];
    mesh.onFrustumEnter = (id, view, viewLOD, level): boolean => {
      calls.push([id, view, viewLOD, level]);
      return id !== 1 && id !== 2 && id !== 6;
    };
    mesh.performFrustumCulling(camera);
    expect(calls.sort((a, b) => a[0] - b[0])).toEqual([
      [2, camera, camera, 1], [3, camera, camera, 1], [4, camera, camera, 2], [5, camera, camera, 2], [6, camera, camera, 1]
    ]);
    expect(drawn(mesh)).toEqual([[], [3], [4, 5]]);
  });

  it('selects another mesh from onFrustumEnter during a proven selection', () => {
    const pair: InstancedMesh2[] = [];
    for (let m = 0; m < 2; m++) {
      const mesh = create(box(1), { capacity: 300 });
      populate(mesh, 300, 40 + m, 'uniform');
      mesh.addLOD(box(1), track(new MeshBasicMaterial()), 20);
      mesh.addLOD(box(1), track(new MeshBasicMaterial()), 45);
      mesh.computeBVH();
      mesh.updateMatrixWorld(true);
      pair.push(mesh);
    }
    const [outer, inner] = pair;
    const camera = perspective(new Vector3(0, 0, 10), new Vector3(0, 0, -30));
    const innerCamera = perspective(new Vector3(3, 0, 0), new Vector3(0, 0, -30));
    let entered = 0;
    outer.onFrustumEnter = (): boolean => {
      if (entered++ % 50 === 0) inner.performFrustumCulling(innerCamera);
      return true;
    };
    outer.performFrustumCulling(camera);
    expect(entered).toBeGreaterThan(50);
    expectReference(outer, camera, camera, false, true);
    expectReference(inner, innerCamera, innerCamera, false, true);
  });

  it('selects nothing from a cleared BVH', () => {
    const mesh = create(box(0.2));
    mesh.addInstances(2);
    place(mesh, 0, 0, 0, -1);
    place(mesh, 1, 0, 0, -5);
    mesh.addLOD(box(0.2), track(new MeshBasicMaterial()), 3);
    mesh.computeBVH();
    bvhOf(mesh).clear();
    mesh.updateMatrixWorld(true);
    const spy = vi.spyOn(bvhOf(mesh), 'frustumCullingLOD');
    mesh.performFrustumCulling(perspective(new Vector3()));
    expect(spy).toHaveBeenCalledOnce();
    expect(drawn(mesh)).toEqual([[], []]);
  });

  it('proves levels in trees grown by insertion', () => {
    const mesh = create(box(1), { capacity: 400 });
    mesh.addLOD(box(1), track(new MeshBasicMaterial()), 15);
    mesh.addLOD(box(1), track(new MeshBasicMaterial()), 35);
    mesh.computeBVH();
    const next = random(9);
    for (let i = 0; i < 400; i++) {
      mesh.addInstances(1, (instance) => instance.position.set((next() - 0.5) * 40, (next() - 0.5) * 40, -next() * 60));
    }
    mesh.updateMatrixWorld(true);
    const spy = vi.spyOn(bvhOf(mesh), 'frustumCullingLOD');
    for (const z of [10, 0, -20]) {
      const camera = perspective(new Vector3(0, 0, z), new Vector3(0, 0, z - 40));
      mesh.performFrustumCulling(camera);
      expectReference(mesh, camera, camera, false, true);
    }
    expect(spy).toHaveBeenCalledTimes(3);
  });
});
