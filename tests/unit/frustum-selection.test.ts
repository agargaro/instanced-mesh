import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { BoxGeometry, Frustum, Group, Matrix4, MeshBasicMaterial, OrthographicCamera, PerspectiveCamera, Quaternion, Sphere, Vector3, WebGLCoordinateSystem, WebGPUCoordinateSystem } from 'three';
import type { Camera } from 'three';
import { WebGPUBackend, WebGPURenderer } from 'three/webgpu';
import { InstancedMesh2, prepareInstancedRenderer, uninstallInstancedRenderer } from '../../src/index.js';
import type { StorageDrawIndices } from '../../src/renderers/adapters/buffer/StorageDrawIndices.js';
import { nodeBackend, nodeRendererCache } from '../helpers/nodeRendererCache.js';

beforeEach(() => {
  prepareInstancedRenderer(Object.assign(Object.create(WebGPURenderer.prototype) as WebGPURenderer, nodeRendererCache(), {
    backend: Object.assign(nodeBackend(WebGPUBackend.prototype) as WebGPUBackend, { isWebGPUBackend: true }), init: vi.fn(), dispose: vi.fn()
  }));
});
afterEach(uninstallInstancedRenderer);

it.each([WebGLCoordinateSystem, WebGPUCoordinateSystem])('selects against the camera convention and uploads the exact selected prefix (%s)', (coordinateSystem) => {
  const geometry = new BoxGeometry(0.1, 0.1, 0.1);
  const material = new MeshBasicMaterial();
  const mesh = new InstancedMesh2(geometry, material, { capacity: 150 });
  const camera = new PerspectiveCamera(60, 1, 1, 10);
  camera.coordinateSystem = coordinateSystem;
  camera.updateProjectionMatrix();
  camera.updateMatrixWorld();
  mesh.addInstances(4);
  const matrix = new Matrix4();
  mesh.setMatrixAt(0, matrix.makeTranslation(0, 0, -0.5));
  mesh.setMatrixAt(1, matrix.makeTranslation(0, 0, -2));
  mesh.setMatrixAt(2, matrix.makeTranslation(10, 0, -2));
  mesh.setMatrixAt(3, matrix.makeTranslation(0, 0, -3));
  mesh.setVisibilityAt(3, false);
  const buffer = mesh._indexBuffer;
  const adapter = buffer.adapter as StorageDrawIndices;
  try {
    buffer.prepare(0);
    mesh.performFrustumCulling(camera);
    expect(mesh.count).toBe(1);
    expect(buffer.array[0]).toBe(1);
    buffer.prepare(mesh.count);
    expect(adapter.attributes[0].updateRanges).toEqual([{ start: 0, count: 1 }]);
    const version = buffer.version;
    const gpuVersion = adapter.attributes[0].version;
    mesh.performFrustumCulling(camera);
    buffer.prepare(mesh.count);
    expect(buffer.version).toBeGreaterThan(version);
    expect(adapter.attributes[0].version).toBeGreaterThan(gpuVersion);
    expect(adapter.attributes[0].updateRanges).toEqual([{ start: 0, count: 1 }]);
    mesh.setVisibilityAt(0, false);
    mesh.setMatrixAt(0, matrix.makeTranslation(0, 0, -2));
    mesh.setVisibilityAt(0, true);
    mesh.performFrustumCulling(camera);
    expect(mesh.count).toBe(2);
    expect(buffer.version).toBeGreaterThan(version);
    const grownVersion = buffer.version;
    mesh.setVisibilityAt(0, false);
    mesh.performFrustumCulling(camera);
    expect(mesh.count).toBe(1);
    expect(buffer.array[0]).toBe(1);
    expect(buffer.version).toBeGreaterThan(grownVersion);
    const shrunkVersion = buffer.version;
    mesh.performFrustumCulling(camera);
    expect(buffer.version).toBeGreaterThan(shrunkVersion);
    mesh.removeInstances(1);
    mesh.performFrustumCulling(camera);
    expect(mesh.count).toBe(0);
    mesh.addInstances(1);
    mesh.setMatrixAt(1, matrix.makeTranslation(0, 0, -2));
    mesh.performFrustumCulling(camera);
    expect(mesh.count).toBe(1);
    mesh.clearInstances();
    mesh.performFrustumCulling(camera);
    expect(mesh.count).toBe(0);
  } finally {
    mesh._adapter.dispose();
    mesh._matrixBuffer.adapter.dispose();
    adapter.dispose();
    geometry.dispose();
    material.dispose();
  }
});

it('advances the selection version when IDs change at the same draw count', () => {
  const geometry = new BoxGeometry(0.1, 0.1, 0.1);
  const material = new MeshBasicMaterial();
  const mesh = new InstancedMesh2(geometry, material, { capacity: 4 });
  const camera = new PerspectiveCamera(60, 1, 1, 10);
  camera.updateProjectionMatrix();
  camera.updateMatrixWorld();
  const matrix = new Matrix4().makeTranslation(0, 0, -2);
  mesh.addInstances(2);
  mesh.setMatrixAt(0, matrix);
  mesh.setMatrixAt(1, matrix);
  try {
    mesh.setVisibilityAt(1, false);
    mesh.performFrustumCulling(camera);
    expect(Array.from(mesh._indexBuffer.array.subarray(0, mesh.count))).toEqual([0]);
    const version = mesh._indexBuffer.version;
    mesh.setVisibilityAt(0, false);
    mesh.setVisibilityAt(1, true);
    mesh.performFrustumCulling(camera);
    expect(Array.from(mesh._indexBuffer.array.subarray(0, mesh.count))).toEqual([1]);
    expect(mesh._indexBuffer.version).toBeGreaterThan(version);
  } finally {
    mesh._adapter.dispose();
    mesh._matrixBuffer.adapter.dispose();
    mesh._indexBuffer.adapter.dispose();
    geometry.dispose();
    material.dispose();
  }
});

it('culls off-center geometry with transformed spheres and honors onFrustumEnter', () => {
  const geometry = new BoxGeometry(0.2, 0.2, 0.2).translate(0, 0, 4);
  const material = new MeshBasicMaterial();
  const mesh = new InstancedMesh2(geometry, material, { capacity: 4 });
  const camera = new PerspectiveCamera(60, 1, 1, 10);
  camera.updateProjectionMatrix();
  camera.updateMatrixWorld();
  mesh.addInstances(3);
  mesh.setMatrixAt(0, new Matrix4().makeTranslation(0, 0, -6));
  mesh.setMatrixAt(1, new Matrix4().makeTranslation(0, 0, -20));
  mesh.setMatrixAt(2, new Matrix4().makeTranslation(0, 0, -7));
  try {
    mesh.performFrustumCulling(camera);
    expect(Array.from(mesh._indexBuffer.array.subarray(0, mesh.count))).toEqual([0, 2]);
    const entered: number[] = [];
    mesh.onFrustumEnter = (id) => {
      entered.push(id);
      return id !== 0;
    };
    mesh.performFrustumCulling(camera);
    expect(entered).toEqual([0, 2]);
    expect(Array.from(mesh._indexBuffer.array.subarray(0, mesh.count))).toEqual([2]);
    entered.length = 0;
    mesh.perObjectFrustumCulled = false;
    mesh.performFrustumCulling(camera);
    expect(entered).toEqual([]);
    expect(Array.from(mesh._indexBuffer.array.subarray(0, mesh.count))).toEqual([0, 1, 2]);
  } finally {
    mesh._adapter.dispose();
    mesh._matrixBuffer.adapter.dispose();
    mesh._indexBuffer.adapter.dispose();
    geometry.dispose();
    material.dispose();
  }
});

/** Local-space sphere test of every active visible ID with three.js `Frustum` and `Sphere.applyMatrix4`. */
function referenceSelection(mesh: InstancedMesh2, camera: Camera, bounds: Sphere): number[] {
  const projScreen = new Matrix4().multiplyMatrices(camera.projectionMatrix, camera.matrixWorldInverse).multiply(mesh.matrixWorld);
  const frustum = new Frustum().setFromProjectionMatrix(projScreen, camera.coordinateSystem, camera.reversedDepth);
  const sphere = new Sphere();
  const matrix = new Matrix4();
  const selection: number[] = [];
  for (let id = 0; id < mesh._instanceIdEnd; id++) {
    if (!mesh.getActiveAt(id) || !mesh.getVisibilityAt(id)) continue;
    if (frustum.intersectsSphere(sphere.copy(bounds).applyMatrix4(mesh.getMatrixAt(id, matrix)))) selection.push(id);
  }
  return selection;
}

it.each([
  ['centered', new Vector3()],
  ['off-center', new Vector3(0.7, -1.3, 2.1)]
])('matches an independent sphere-frustum reference with %s geometry, TRS instances and a transformed parent', (_name, offset) => {
  const geometry = new BoxGeometry(1, 2, 0.5).translate(offset.x, offset.y, offset.z);
  geometry.computeBoundingSphere();
  const bounds = geometry.boundingSphere ?? new Sphere();
  const material = new MeshBasicMaterial();
  const mesh = new InstancedMesh2(geometry, material, { capacity: 16 });
  const parent = new Group();
  parent.position.set(3, -2, 1);
  parent.rotation.set(0.4, -0.9, 0.2);
  parent.scale.set(1.5, -0.75, 2);
  parent.add(mesh);
  parent.updateMatrixWorld(true);
  let seed = 7;
  const random = (): number => {
    seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
    return seed / 4294967296;
  };
  const position = new Vector3();
  const quaternion = new Quaternion();
  const scale = new Vector3();
  const matrix = new Matrix4();
  const setRandomMatrix = (id: number): void => {
    position.set(random() - 0.5, random() - 0.5, random() - 0.5).multiplyScalar(80);
    quaternion.set(random() - 0.5, random() - 0.5, random() - 0.5, random() - 0.5).normalize();
    scale.set(random() * 6 - 3, random() * 6 - 3, random() * 6 - 3);
    if (id % 23 === 0) scale.x = 0;
    if (id % 97 === 0) scale.set(0, 0, 0);
    mesh.setMatrixAt(id, matrix.compose(position, quaternion, scale));
  };
  const count = 400;
  mesh.addInstances(count);
  for (let id = 0; id < count; id++) setRandomMatrix(id);
  for (let id = 5; id < count; id += 11) mesh.setVisibilityAt(id, false);
  mesh.removeInstances(3, 50, 51, 399);
  mesh.addInstances(2);
  setRandomMatrix(51);
  setRandomMatrix(399);
  const perspective = new PerspectiveCamera(55, 1.4, 0.5, 60);
  const orthographic = new OrthographicCamera(-20, 25, 15, -10, 1, 70);
  const targets = [new Vector3(0, 0, -1), new Vector3(1, 0.3, 0), new Vector3(-0.5, -1, 0.2), new Vector3(0.2, 0.4, 1)];
  let visible = 0;
  for (let id = 0; id < mesh._instanceIdEnd; id++) if (mesh.getActiveAt(id) && mesh.getVisibilityAt(id)) visible++;
  let selected = 0;
  let rejected = 0;
  try {
    expect(mesh.capacity).toBeGreaterThanOrEqual(count);
    expect([mesh.getActiveAt(3), mesh.getActiveAt(50), mesh.getActiveAt(51), mesh.getActiveAt(399)]).toEqual([false, false, true, true]);
    for (const camera of [perspective, orthographic]) {
      for (const coordinateSystem of [WebGLCoordinateSystem, WebGPUCoordinateSystem]) {
        camera.coordinateSystem = coordinateSystem;
        camera.updateProjectionMatrix();
        for (const target of targets) {
          camera.position.set(2, -1, 3);
          camera.lookAt(target.x + 2, target.y - 1, target.z + 3);
          camera.updateMatrixWorld();
          const expected = referenceSelection(mesh, camera, bounds);
          mesh.onFrustumEnter = null;
          mesh.performFrustumCulling(camera);
          expect(Array.from(mesh._indexBuffer.array.subarray(0, mesh.count))).toEqual(expected);
          selected += expected.length;
          rejected += visible - expected.length;

          const entered: number[] = [];
          mesh.onFrustumEnter = (id, current) => {
            entered.push(id);
            return current === camera && id % 3 !== 0;
          };
          mesh.performFrustumCulling(camera);
          expect(entered).toEqual(expected);
          expect(Array.from(mesh._indexBuffer.array.subarray(0, mesh.count))).toEqual(expected.filter((id) => id % 3 !== 0));
        }
      }
    }
    expect(selected).toBeGreaterThan(0);
    expect(rejected).toBeGreaterThan(0);
  } finally {
    mesh._adapter.dispose();
    mesh._matrixBuffer.adapter.dispose();
    mesh._indexBuffer.adapter.dispose();
    geometry.dispose();
    material.dispose();
  }
});
