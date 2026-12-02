import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { BoxGeometry, Matrix4, MeshBasicMaterial } from 'three';
import { WebGPUBackend, WebGPURenderer } from 'three/webgpu';
import { InstancedMesh2 } from '../../src/core/InstancedMesh2.js';
import type { InstanceBuffer } from '../../src/core/InstanceBuffer.js';
import { prepareInstancedRenderer, uninstallInstancedRenderer } from '../../src/install/Installation.js';
import { NodeInstancedMesh2Adapter } from '../../src/renderers/adapters/mesh/NodeInstancedMesh2Adapter.js';
import { InstanceMatrixHistory } from '../../src/renderers/adapters/mesh/InstanceMatrixHistory.js';
import '../../src/features/Accessor.js';
import '../../src/features/Instances.js';
import { nodeBackend, nodeRendererCache } from '../helpers/nodeRendererCache.js';
import { trackPreviousGpu } from '../helpers/previousGpu.js';
import type { PreviousGpu } from '../helpers/previousGpu.js';

const meshes: InstancedMesh2[] = [];
let gpu: PreviousGpu | null = null;
const matrix = new Matrix4();
beforeEach(() => {
  const backend = Object.assign(nodeBackend(WebGPUBackend.prototype) as WebGPUBackend, { isWebGPUBackend: true, createStorageAttribute: vi.fn(), updateAttribute: vi.fn() });
  prepareInstancedRenderer(Object.assign(Object.create(WebGPURenderer.prototype) as WebGPURenderer, nodeRendererCache(), { backend, init: vi.fn(), dispose: vi.fn() }));
});
afterEach(() => {
  for (const mesh of meshes) {
    mesh._adapter.dispose();
    mesh._matrixBuffer.adapter.dispose();
    mesh._indexBuffer.adapter.dispose();
    mesh.geometry.dispose();
    (mesh.material as MeshBasicMaterial).dispose();
  }
  meshes.length = 0;
  gpu = null;
  vi.restoreAllMocks();
  uninstallInstancedRenderer();
});
function create() {
  const mesh = new InstancedMesh2(new BoxGeometry(), new MeshBasicMaterial(), { capacity: 4 });
  meshes.push(mesh);
  return mesh;
}
function select(mesh: InstancedMesh2, ...ids: number[]) {
  mesh._indexBuffer.array.set(ids);
  mesh.count = ids.length;
}
function move(mesh: InstancedMesh2, id: number, x: number) {
  mesh.setMatrixAt(id, matrix.makeTranslation(x, 0, 0));
}
/** Follows the GPU resource of `previous`; draws bind it. */
function track(previous: InstanceBuffer): PreviousGpu {
  return gpu = trackPreviousGpu(previous);
}
/** One draw as in `updateInstance`: the history, then the source upload, then the GPU binds the previous buffer. */
function draw(mesh: InstancedMesh2, frameId: number) {
  (mesh._adapter as NodeInstancedMesh2Adapter).prepareHistory(frameId);
  mesh._matrixBuffer.prepare();
  gpu?.bind();
}

it('initializes on first selected draw, includes post-creation edits and preserves surviving identities', () => {
  const mesh = create();
  mesh.addInstances(2);
  const adapter = mesh._adapter as NodeInstancedMesh2Adapter;
  const previous = adapter.getPreviousMatrix();
  const tracked = track(previous);
  expect(adapter.getPreviousMatrix()).toBe(previous);
  move(mesh, 0, 3);
  move(mesh, 1, 7);
  select(mesh, 0);
  draw(mesh, 1);
  expect(tracked.array[3]).toBe(3);
  move(mesh, 0, 5);
  move(mesh, 1, 9);
  select(mesh, 0, 1);
  draw(mesh, 1);
  expect(tracked.array[3]).toBe(3);
  expect(tracked.array[15]).toBe(9);
  draw(mesh, 2);
  expect(tracked.array[3]).toBe(5);
  const version = previous.version;
  draw(mesh, 2);
  draw(mesh, 3);
  expect(previous.version).toBe(version);
});

it('resets reused and cleared IDs, including reuse in the same frame and while hidden', () => {
  const mesh = create();
  mesh.addInstances(2);
  const adapter = mesh._adapter as NodeInstancedMesh2Adapter;
  const previous = adapter.getPreviousMatrix();
  const tracked = track(previous);
  select(mesh, 0, 1);
  draw(mesh, 1);
  mesh.removeInstances(0);
  mesh.addInstances(1, (entity) => {
    entity.position.x = 4;
  });
  move(mesh, 0, 6);
  move(mesh, 1, 8);
  select(mesh, 1);
  draw(mesh, 1);
  move(mesh, 0, 10);
  select(mesh, 0, 1);
  draw(mesh, 1);
  expect(tracked.array[3]).toBe(10);
  expect(tracked.array[15]).toBe(0);
  draw(mesh, 2);
  expect(tracked.array[3]).toBe(10);
  expect(tracked.array[15]).toBe(8);
  mesh.clearInstances();
  mesh.addInstances(1);
  move(mesh, 0, 20);
  select(mesh, 0);
  draw(mesh, 2);
  expect(tracked.array[3]).toBe(20);
});

it('shares history by source buffer and releases it only after the final adapter', () => {
  const first = create();
  const second = create();
  first.addInstances(1);
  second.addInstances(1);
  second._matrixBuffer.adapter.dispose();
  Object.defineProperty(second, '_matrixBuffer', { value: first._matrixBuffer });
  const a = first._adapter as NodeInstancedMesh2Adapter;
  const b = second._adapter as NodeInstancedMesh2Adapter;
  const previous = a.getPreviousMatrix();
  const tracked = track(previous);
  expect(b.getPreviousMatrix()).toBe(previous);
  const dispose = vi.spyOn(previous.adapter, 'dispose');
  const sourceDispose = vi.spyOn(first._matrixBuffer.adapter, 'dispose');
  select(first, 0);
  select(second, 0);
  draw(first, 1);
  move(first, 0, 5);
  draw(second, 2);
  expect(tracked.array[3]).toBe(0);
  draw(first, 2);
  expect(tracked.array[3]).toBe(0);
  a.dispose();
  a.dispose();
  expect(dispose).not.toHaveBeenCalled();
  expect(first._matrixBuffer.uploadObserver).toBe(InstanceMatrixHistory.get(first._matrixBuffer));
  b.prepareHistory(3);
  expect(tracked.array[3]).toBe(5);
  b.dispose();
  expect(dispose).toHaveBeenCalledOnce();
  expect(first._matrixBuffer.uploadObserver).toBeNull();
  expect(sourceDispose).not.toHaveBeenCalled();
  const next = a.getPreviousMatrix();
  expect(next).not.toBe(previous);
  expect(b.getPreviousMatrix()).toBe(next);
});

it('handles empty selection, growth, shrink and re-growth without stale matrices', () => {
  const mesh = create();
  const history = InstanceMatrixHistory.acquire(mesh._matrixBuffer, mesh);
  try {
    history.prepare(1, new Uint32Array(0), 0);
    mesh.addInstances(5);
    move(mesh, 4, 40);
    history.prepare(2, new Uint32Array([4]), 1);
    expect(history.previous.array[4 * 12 + 3]).toBe(40);
    mesh.clearInstances();
    mesh.resizeCapacity(0);
    history.prepare(3, new Uint32Array(0), 0);
    mesh.addInstances(1);
    move(mesh, 0, 90);
    history.prepare(3, new Uint32Array([0]), 1);
    expect(history.previous.array[3]).toBe(90);
  } finally { history.release(); }
});

it('handles lifecycle changes before history activation and copies the complete TRS matrix', () => {
  const mesh = create();
  mesh.addInstances(1);
  mesh.clearInstances();
  mesh.addInstances(1, (entity) => {
    entity.position.set(2, 3, 4);
    entity.scale.set(-2, 0, 5);
  });
  const adapter = mesh._adapter as NodeInstancedMesh2Adapter;
  const previous = adapter.getPreviousMatrix();
  mesh.setMatrixAt(0, matrix.makeScale(-3, 0, 8).setPosition(8, 7, 6));
  select(mesh, 0);
  adapter.prepareHistory(1);
  expect(Array.from(previous.array.slice(0, 12))).toEqual(Array.from(mesh._matrixBuffer.array.slice(0, 12)));
});

it('routes ID resets through the mesh adapter only while a history is registered', () => {
  const mesh = create();
  mesh.addInstances(1);
  const adapter = mesh._adapter as NodeInstancedMesh2Adapter;
  expect(InstanceMatrixHistory.get(mesh._matrixBuffer)).toBeUndefined();
  adapter.getPreviousMatrix();
  const history = InstanceMatrixHistory.get(mesh._matrixBuffer)!;
  const reset = vi.spyOn(history, 'reset');
  mesh.addInstances(1);
  expect(reset).toHaveBeenCalledExactlyOnceWith(1);
  adapter.dispose();
  expect(InstanceMatrixHistory.get(mesh._matrixBuffer)).toBeUndefined();
  mesh.addInstances(1);
  expect(reset).toHaveBeenCalledOnce();
});
