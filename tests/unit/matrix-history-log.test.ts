import { afterEach, expect, it, vi } from 'vitest';
import { BoxGeometry, Matrix4, MeshBasicMaterial } from 'three';
import { WebGLBackend, WebGPUBackend, WebGPURenderer } from 'three/webgpu';
import { InstancedMesh2 } from '../../src/core/InstancedMesh2.js';
import { prepareInstancedRenderer, uninstallInstancedRenderer } from '../../src/install/Installation.js';
import type { NodeInstancedMesh2Adapter } from '../../src/renderers/adapters/mesh/NodeInstancedMesh2Adapter.js';
import { InstanceMatrixHistory } from '../../src/renderers/adapters/mesh/InstanceMatrixHistory.js';
import { FallbackTextureUploads } from '../../src/renderers/webgl-fallback/TextureUploads.js';
import { WebGPUStorageUploads } from '../../src/renderers/webgpu/StorageUploads.js';
import '../../src/features/Accessor.js';
import '../../src/features/Instances.js';
import '../../src/features/Capacity.js';
import { nodeBackend, nodeRendererCache } from '../helpers/nodeRendererCache.js';
import { listedIds } from '../helpers/changeList.js';
import { trackPreviousGpu } from '../helpers/previousGpu.js';
import type { PreviousGpu } from '../helpers/previousGpu.js';

const matrix = new Matrix4();
const meshes: InstancedMesh2[] = [];
let gpu: PreviousGpu | null = null;

function prepare(backend: 'webgpu' | 'fallback'): void {
  const fake = backend === 'webgpu'
    ? Object.assign(nodeBackend(WebGPUBackend.prototype) as WebGPUBackend, { isWebGPUBackend: true })
    : Object.assign(nodeBackend(WebGLBackend.prototype) as WebGLBackend, { isWebGLBackend: true });
  const uploads = backend === 'fallback' ? FallbackTextureUploads.prototype : WebGPUStorageUploads.prototype;
  vi.spyOn(uploads, 'uploadRange').mockReturnValue(true);
  vi.spyOn(uploads, 'scatter').mockReturnValue(true);
  prepareInstancedRenderer(Object.assign(Object.create(WebGPURenderer.prototype) as WebGPURenderer, nodeRendererCache(), { backend: fake, init: vi.fn(), dispose: vi.fn() }));
}

function create(capacity: number, count: number): { mesh: InstancedMesh2; adapter: NodeInstancedMesh2Adapter } {
  const mesh = new InstancedMesh2(new BoxGeometry(), new MeshBasicMaterial(), { capacity });
  mesh.matricesBuffer.partialUpdate = true;
  meshes.push(mesh);
  mesh.addInstances(count);
  return { mesh, adapter: mesh._adapter as NodeInstancedMesh2Adapter };
}

function selectAll(mesh: InstancedMesh2): void {
  for (let id = 0; id < mesh._instanceIdEnd; id++) mesh._indexBuffer.array[id] = id;
  mesh.count = mesh._instanceIdEnd;
}

function move(mesh: InstancedMesh2, id: number, x: number): void {
  mesh.setMatrixAt(id, matrix.makeTranslation(x, 0, 0));
}

/** Follows the GPU resource of the previous matrices of `adapter`; draws bind it. */
function track(adapter: NodeInstancedMesh2Adapter): PreviousGpu {
  return gpu = trackPreviousGpu(adapter.getPreviousMatrix());
}

/** One draw as in `updateInstance`: the history, then the source upload, then the GPU binds the previous buffer. */
function draw(adapter: NodeInstancedMesh2Adapter, mesh: InstancedMesh2, frameId: number): void {
  adapter.prepareHistory(frameId);
  mesh._matrixBuffer.prepare();
  gpu?.bind();
}

afterEach(() => {
  vi.restoreAllMocks();
  for (const mesh of meshes) {
    mesh._adapter.dispose();
    mesh._matrixBuffer.adapter.dispose();
    mesh._indexBuffer.adapter.dispose();
    mesh.geometry.dispose();
    (mesh.material as MeshBasicMaterial).dispose();
  }
  meshes.length = 0;
  gpu = null;
  uninstallInstancedRenderer();
});

it.each(['webgpu', 'fallback'] as const)('uploads only the matrices the source uploaded in the last frame (%s)', (backend) => {
  prepare(backend);
  const { mesh, adapter } = create(12288, 12288);
  const previous = track(adapter);
  selectAll(mesh);
  draw(adapter, mesh, 1);
  draw(adapter, mesh, 2);
  const uploads = previous.uploads.length;

  move(mesh, 70, 5);
  const copies = vi.spyOn(Float32Array.prototype, 'set');
  draw(adapter, mesh, 3);
  expect(previous.uploads.length).toBe(uploads);

  move(mesh, 250, 9);
  draw(adapter, mesh, 4);
  expect(copies).not.toHaveBeenCalled();
  copies.mockRestore();
  expect(previous.uploads.slice(uploads)).toEqual(['range 70-71']);
  expect(previous.array[70 * 12 + 3]).toBe(5);
  expect(previous.array[250 * 12 + 3]).toBe(0);

  draw(adapter, mesh, 5);
  expect(previous.uploads.slice(uploads)).toEqual(['range 70-71', 'range 250-251']);
  expect(previous.array[250 * 12 + 3]).toBe(9);

  draw(adapter, mesh, 6);
  draw(adapter, mesh, 6);
  expect(previous.uploads.length).toBe(uploads + 2);
});

it('keeps the last frame in a replaced previous resource and mirrors the new source array from the next frame', () => {
  prepare('webgpu');
  const { mesh, adapter } = create(4, 1);
  move(mesh, 0, 1);
  const previous = track(adapter);
  selectAll(mesh);
  draw(adapter, mesh, 1);
  expect(previous.array[3]).toBe(1);
  move(mesh, 0, 2);
  draw(adapter, mesh, 2);
  expect(previous.array[3]).toBe(1);
  mesh.resizeCapacity(5000);
  move(mesh, 0, 3);
  expect(mesh._matrixBuffer.changes.listsAll()).toBe(true);
  draw(adapter, mesh, 3);
  expect(adapter.getPreviousMatrix().array.length).toBe(mesh._matrixBuffer.array.length);
  expect(previous.array.length).toBe(mesh._matrixBuffer.array.length);
  expect(previous.array[3]).toBe(2);
  draw(adapter, mesh, 4);
  expect(previous.array[3]).toBe(3);
  mesh.resizeCapacity(1);
  draw(adapter, mesh, 5);
  expect(previous.array.length).toBe(12);
  expect(previous.array[3]).toBe(3);
  move(mesh, 0, 4);
  draw(adapter, mesh, 6);
  expect(previous.array[3]).toBe(3);
  draw(adapter, mesh, 7);
  expect(previous.array[3]).toBe(4);
});

it('scans drawn slots only until every pending ID was drawn', () => {
  prepare('webgpu');
  const { mesh, adapter } = create(8, 3);
  adapter.getPreviousMatrix();
  const history = InstanceMatrixHistory.get(mesh._matrixBuffer);
  if (history === undefined) throw new Error('History not registered');
  let reads = 0;
  const indices = new Uint32Array(8);
  const counted = new Proxy(indices, {
    get(target, key) {
      if (typeof key === 'string' && /^\d+$/.test(key)) reads++;
      return Reflect.get(target, key) as unknown;
    }
  });
  indices.set([0, 1]);
  history.prepare(1, counted, 2);
  expect(reads).toBe(2);
  indices.set([0, 1, 2]);
  reads = 0;
  history.prepare(1, counted, 3);
  expect(reads).toBe(3);
  reads = 0;
  history.prepare(2, counted, 3);
  expect(reads).toBe(0);
  mesh.addInstances(1);
  indices.set([3, 0, 1, 2]);
  reads = 0;
  history.prepare(2, counted, 4);
  expect(reads).toBe(1);
  reads = 0;
  history.prepare(3, counted, 4);
  expect(reads).toBe(0);
});

it('keeps IDs waiting for their first draw across a resize', () => {
  prepare('webgpu');
  const { mesh, adapter } = create(4, 2);
  const previous = adapter.getPreviousMatrix();
  mesh.resizeCapacity(100);
  move(mesh, 1, 7);
  mesh._indexBuffer.array[0] = 1;
  mesh.count = 1;
  adapter.prepareHistory(1);
  expect(previous.array[12 + 3]).toBe(7);
  move(mesh, 0, 3);
  mesh._indexBuffer.array[0] = 0;
  adapter.prepareHistory(1);
  expect(previous.array[3]).toBe(3);
});

it('waits only for active IDs at activation and counts a reused pending ID once', () => {
  prepare('webgpu');
  const { mesh, adapter } = create(8, 3);
  mesh.removeInstances(1);
  adapter.getPreviousMatrix();
  const history = InstanceMatrixHistory.get(mesh._matrixBuffer);
  if (history === undefined) throw new Error('History not registered');
  mesh.removeInstances(0);
  mesh.addInstances(1);
  expect(mesh.getActiveAt(0)).toBe(true);
  let reads = 0;
  const indices = new Uint32Array([0, 2, 1]);
  const counted = new Proxy(indices, {
    get(target, key) {
      if (typeof key === 'string' && /^\d+$/.test(key)) reads++;
      return Reflect.get(target, key) as unknown;
    }
  });
  history.prepare(1, counted, 3);
  expect(reads).toBe(2);
  reads = 0;
  history.prepare(2, counted, 3);
  expect(reads).toBe(0);
});

it('uploads each matrix changed in the last frame once with its latest value, and a range once the list stops', () => {
  prepare('webgpu');
  const { mesh, adapter } = create(5000, 5000);
  const previous = track(adapter);
  selectAll(mesh);
  draw(adapter, mesh, 1);
  draw(adapter, mesh, 2);
  const uploads = previous.uploads.length;
  move(mesh, 70, 1);
  draw(adapter, mesh, 2);
  move(mesh, 4900, 2);
  draw(adapter, mesh, 2);
  move(mesh, 70, 3);
  draw(adapter, mesh, 2);
  expect(previous.array[70 * 12 + 3]).toBe(0);
  draw(adapter, mesh, 3);
  expect(previous.uploads.slice(uploads)).toEqual(['scatter 70,4900']);
  expect(previous.array[70 * 12 + 3]).toBe(3);
  expect(previous.array[4900 * 12 + 3]).toBe(2);
  for (let id = 0; id < 400; id++) move(mesh, id, 5);
  draw(adapter, mesh, 3);
  draw(adapter, mesh, 4);
  expect(previous.uploads.slice(uploads)).toEqual(['scatter 70,4900', 'range 0-400']);
  expect(previous.array[399 * 12 + 3]).toBe(5);
});

it('uploads pending IDs first drawn after the first pass of a frame as runs of consecutive IDs', () => {
  prepare('webgpu');
  const { mesh, adapter } = create(300, 10);
  const previous = track(adapter);
  selectAll(mesh);
  draw(adapter, mesh, 1);
  draw(adapter, mesh, 2);
  const uploads = previous.uploads.length;
  mesh.addInstances(5);
  move(mesh, 12, 7);
  mesh.removeInstances(14);
  mesh.addInstances(1);
  move(mesh, 14, 8);
  selectAll(mesh);
  mesh._indexBuffer.array.set([14, 0, 10, 11, 12, 13]);
  draw(adapter, mesh, 2);
  expect(previous.uploads.slice(uploads)).toEqual(['range 14-15', 'range 10-14']);
  expect(previous.array[12 * 12 + 3]).toBe(7);
  expect(previous.array[14 * 12 + 3]).toBe(8);
  draw(adapter, mesh, 2);
  expect(previous.uploads.length).toBe(uploads + 2);
});

it('drops captured matrices beyond a shrunk capacity when publishing', () => {
  prepare('webgpu');
  const { mesh, adapter } = create(5000, 5000);
  const previous = adapter.getPreviousMatrix();
  selectAll(mesh);
  draw(adapter, mesh, 1);
  move(mesh, 10, 5);
  move(mesh, 250, 6);
  expect(listedIds(mesh._matrixBuffer)).toEqual([10, 250]);
  draw(adapter, mesh, 1);
  mesh.clearInstances();
  mesh.resizeCapacity(64);
  mesh.count = 0;
  adapter.prepareHistory(2);
  expect(previous.array.length).toBe(64 * 12);
  expect(previous.array[10 * 12 + 3]).toBe(5);
  const marked = previous.version;
  adapter.prepareHistory(3);
  expect(previous.version).toBeGreaterThan(marked);
  expect(previous.array[10 * 12 + 3]).toBe(5);
});
