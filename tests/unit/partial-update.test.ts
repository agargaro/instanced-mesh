import { afterEach, describe, expect, it, vi } from 'vitest';
import { BoxGeometry, Matrix4, MeshBasicMaterial } from 'three';
import { WebGLBackend, WebGPUBackend, WebGPURenderer } from 'three/webgpu';
import { InstanceBuffer } from '../../src/core/InstanceBuffer.js';
import { InstancedMesh2 } from '../../src/index.js';
import { prepareInstancedRenderer, uninstallInstancedRenderer } from '../../src/install/Installation.js';
import { StorageInstanceData } from '../../src/renderers/adapters/buffer/StorageInstanceData.js';
import type { TextureInstanceData } from '../../src/renderers/adapters/buffer/TextureInstanceData.js';
import type { NodeInstancedMesh2Adapter } from '../../src/renderers/adapters/mesh/NodeInstancedMesh2Adapter.js';
import { WebGLTextureUploads } from '../../src/renderers/webgl/TextureUploads.js';
import { FallbackTextureUploads } from '../../src/renderers/webgl-fallback/TextureUploads.js';
import { WebGPUStorageUploads } from '../../src/renderers/webgpu/StorageUploads.js';
import { classicRenderer } from '../helpers/classicRenderer.js';
import { changedRange, expectListed, listedIds, packedValues } from '../helpers/changeList.js';
import { nodeBackend, nodeRendererCache } from '../helpers/nodeRendererCache.js';
import { trackPreviousGpu } from '../helpers/previousGpu.js';
import type { PreviousGpu } from '../helpers/previousGpu.js';

/** Matrices whose storage buffer exceeds the fixed cost of a scatter (16384 elements), so changes are listed. */
const listing = 5000;
const meshes: InstancedMesh2[] = [];
const buffers: InstanceBuffer[] = [];
const matrix = new Matrix4();

afterEach(() => {
  vi.restoreAllMocks();
  for (const mesh of meshes) {
    mesh._adapter.dispose();
    mesh._matrixBuffer.adapter.dispose();
    mesh._indexBuffer.adapter.dispose();
    mesh.geometry.dispose();
    (mesh.material as MeshBasicMaterial).dispose();
  }
  for (const buffer of buffers) buffer.adapter.dispose();
  meshes.length = buffers.length = 0;
  uninstallInstancedRenderer();
});

function prepare(mode: 'classic' | 'native' | 'fallback'): void {
  if (mode === 'classic') {
    prepareInstancedRenderer(classicRenderer());
    return;
  }
  const backend = mode === 'native'
    ? Object.assign(nodeBackend(WebGPUBackend.prototype) as WebGPUBackend, { isWebGPUBackend: true })
    : Object.assign(nodeBackend(WebGLBackend.prototype) as WebGLBackend, { isWebGLBackend: true });
  prepareInstancedRenderer(Object.assign(Object.create(WebGPURenderer.prototype) as WebGPURenderer, nodeRendererCache(), { backend, init: vi.fn(), dispose: vi.fn() }));
}

function createBuffer(itemSize: number, capacity: number): InstanceBuffer {
  const buffer = new InstanceBuffer(itemSize, capacity);
  buffers.push(buffer);
  return buffer;
}

function createMesh(capacity: number, count: number): InstancedMesh2 {
  const mesh = new InstancedMesh2(new BoxGeometry(), new MeshBasicMaterial(), { capacity });
  meshes.push(mesh);
  mesh.addInstances(count);
  return mesh;
}

function storageAttribute(buffer: InstanceBuffer) {
  return (buffer.adapter as StorageInstanceData).attribute;
}

function markAll(buffer: InstanceBuffer, ids: number[]): void {
  for (const id of ids) buffer.markDirty(id);
}

function range(count: number): number[] {
  return Array.from({ length: count }, (_, i) => i);
}

/** Records the adapter call of every storage upload: the instance range, or the listed IDs of a scatter. */
function adapterUploads() {
  const calls: (['range', number, number] | ['scatter', number[]])[] = [];
  vi.spyOn(StorageInstanceData.prototype, 'uploadRange').mockImplementation((start, end) => {
    calls.push(['range', start, end]);
  });
  vi.spyOn(StorageInstanceData.prototype, 'uploadScatter').mockImplementation(function (this: StorageInstanceData) {
    calls.push(['scatter', listedIds((this as unknown as { _buffer: InstanceBuffer })._buffer)]);
  });
  return calls;
}

describe('InstanceBuffer change list', () => {
  it('defaults to partial updates and lists each marked instance with its values', () => {
    prepare('native');
    const buffer = createBuffer(16, listing);
    expect(buffer.partialUpdate).toBe(true);
    expect(buffer.changes.recordHeader).toBe(1);
    expect(buffer.changes.recordStride).toBe(17);
    expect(buffer.uploadedVersion).toBe(buffer.version);
    expect(buffer.changes.listsAll()).toBe(true);
    expect(changedRange(buffer)).toBeNull();
    buffer.array[149 * 16 + 5] = -0;
    buffer.array[149 * 16 + 6] = Infinity;
    buffer.markDirty(149);
    expectListed(buffer, [], 149);
    expect(Object.is(packedValues(buffer, 149)![5], -0)).toBe(true);
    buffer.array[3] = 2;
    buffer.markDirty(0);
    expectListed(buffer, [149], 0);
    expect(changedRange(buffer)).toEqual([0, 149]);
  });

  it('lists a rewritten instance once and packs its latest values', () => {
    prepare('native');
    const buffer = createBuffer(4, listing * 4);
    buffer.markDirty(7);
    buffer.markDirty(8);
    buffer.array[7 * 4] = 42;
    buffer.markDirty(7);
    expectListed(buffer, [7, 8], 7);
    expect(buffer.changes.count).toBe(2);
    expect(packedValues(buffer, 7)![0]).toBe(42);
  });

  it('lists only IDs at mark time and packs the values current at the scatter', () => {
    prepare('native');
    const buffer = createBuffer(16, listing);
    buffer.markDirty(9);
    expect(buffer.changes.records.length).toBe(0);
    buffer.array[9 * 16 + 4] = 7;
    buffer.markDirty(9);
    buffer.array[9 * 16 + 5] = 8;
    expect(listedIds(buffer)).toEqual([9]);
    expect(packedValues(buffer, 9)![4]).toBe(7);
    expect(packedValues(buffer, 9)![5]).toBe(8);
  });

  it('clears the list and the range on upload and lists the next changes from the uploaded version', () => {
    prepare('native');
    adapterUploads();
    const buffer = createBuffer(16, listing);
    const allocated = buffer.version;
    markAll(buffer, [1, 2]);
    expect(buffer.changes.listsAll()).toBe(true);
    expect(buffer.uploadedVersion).toBe(allocated);
    buffer.prepare();
    const uploaded = buffer.version;
    expect(buffer.uploadedVersion).toBe(uploaded);
    expect(listedIds(buffer)).toEqual([]);
    expect(changedRange(buffer)).toBeNull();
    expect(buffer.changes.listsAll()).toBe(true);
    buffer.markDirty(2);
    expectListed(buffer, [], 2);
    buffer.markDirty(1);
    expectListed(buffer, [2], 1);
    expect(buffer.changes.listsAll()).toBe(true);
  });

  it('uploads nothing for an unchanged version', () => {
    prepare('native');
    const calls = adapterUploads();
    const buffer = createBuffer(16, 150);
    buffer.prepare();
    buffer.markDirty(3);
    buffer.prepare();
    buffer.prepare();
    expect(calls).toEqual([['range', 3, 4]]);
  });

  it('stops listing once a scatter can no longer cost less than the whole buffer and keeps widening the range instead', () => {
    prepare('native');
    const calls = adapterUploads();
    const matrices = createBuffer(16, listing);
    const matrixLimit = Math.ceil((listing * 16 - 16384) / (16 * 4 + 24));
    markAll(matrices, range(matrixLimit - 1));
    expect(matrices.changes.listsAll()).toBe(true);
    matrices.markDirty(matrixLimit - 1);
    expect(matrices.changes.count).toBe(matrixLimit);
    expect(matrices.changes.listsAll()).toBe(false);
    const version = matrices.version;
    matrices.markDirty(4000);
    expect(matrices.version).toBe(version + 1);
    expect(matrices.changes.count).toBe(matrixLimit);
    expect(changedRange(matrices)).toEqual([0, 4000]);
    matrices.markDirty(5);
    expect(changedRange(matrices)).toEqual([0, 4000]);
    matrices.prepare();
    expect(calls).toEqual([['range', 0, 4001]]);
    matrices.markDirty(4001);
    expectListed(matrices, [], 4001);
    const colors = createBuffer(4, listing * 4);
    const colorLimit = Math.ceil((listing * 16 - 16384) / (4 * 4 + 24));
    markAll(colors, range(colorLimit - 1));
    expect(colors.changes.listsAll()).toBe(true);
    colors.markDirty(colorLimit - 1);
    expect(colors.changes.listsAll()).toBe(false);
  });

  it('never lists a storage buffer that costs less to upload than the fixed cost of a scatter', () => {
    prepare('native');
    const calls = adapterUploads();
    const buffer = createBuffer(16, 1024);
    expect(buffer.changes.scatterFixedCost).toBe(16384);
    expect(buffer.changes.listsAll()).toBe(false);
    markAll(buffer, [0, 1023]);
    expect(buffer.changes.count).toBe(0);
    buffer.prepare();
    expect(calls).toEqual([['range', 0, 1024]]);
    expect(buffer.changes.records.length).toBe(0);
  });

  it('sizes the list for the scatter limit on resize and allocates records only when packing', () => {
    prepare('native');
    const buffer = createBuffer(16, 10000);
    const ids = buffer.changes.ids;
    const limit = Math.ceil((10000 * 16 - 16384) / 88);
    expect(ids.length).toBe(limit);
    markAll(buffer, range(1500));
    expect(buffer.changes.ids).toBe(ids);
    expect(listedIds(buffer)).toEqual(range(1500));
    expect(buffer.changes.records.length).toBe(0);
    buffer.array[1499 * 16 + 3] = 5;
    buffer.changes.pack(buffer.array);
    const records = buffer.changes.records;
    expect(records.length).toBe(limit * 17);
    expect(buffer.changes.recordsUint.buffer).toBe(records.buffer);
    expect(buffer.changes.recordsUint[1499 * 17]).toBe(1499);
    expect(records[1499 * 17 + 1 + 3]).toBe(5);
    buffer.changes.pack(buffer.array);
    expect(buffer.changes.records).toBe(records);
  });

  it('chooses the range unless scattering the listed instances costs less', () => {
    prepare('native');
    const calls = adapterUploads();
    const buffer = createBuffer(16, 10000);
    for (const ids of [[1134, 100], [1135, 100], [1069, 0, 1, 2, 3, 4, 5, 6, 7], [1069, 0, 1, 2, 3, 4, 5, 6], [3, 2, 1, 0, 4]]) {
      markAll(buffer, ids);
      buffer.prepare();
    }
    expect(calls).toEqual([
      ['range', 100, 1135],
      ['scatter', [1135, 100]],
      ['range', 0, 1070],
      ['scatter', [1069, 0, 1, 2, 3, 4, 5, 6]],
      ['range', 0, 5]
    ]);
  });

  it('only increments the version without partial updates and uploads the whole buffer once per change', () => {
    prepare('native');
    const calls = adapterUploads();
    const buffer = createBuffer(16, 150);
    buffer.partialUpdate = false;
    const allocated = buffer.version;
    buffer.markDirty(149);
    buffer.markDirty(3);
    expect(buffer.version).toBe(allocated + 2);
    expect(buffer.changes.count).toBe(0);
    expect(buffer.changes.listsAll()).toBe(false);
    buffer.prepare();
    buffer.prepare();
    expect(calls).toEqual([['range', 0, 150]]);
    expect(changedRange(buffer)).toEqual([0, 149]);
    buffer.markDirty(70);
    buffer.prepare();
    expect(calls).toEqual([['range', 0, 150], ['range', 0, 150]]);
  });

  it('uploads the whole buffer once when partial updates resume with pending changes, and lists at once without', () => {
    prepare('native');
    const calls = adapterUploads();
    const buffer = createBuffer(16, listing);
    buffer.partialUpdate = false;
    buffer.markDirty(2);
    buffer.partialUpdate = true;
    buffer.markDirty(3);
    expect(buffer.changes.count).toBe(0);
    buffer.prepare();
    expect(calls).toEqual([['range', 0, listing]]);
    buffer.markDirty(4);
    expectListed(buffer, [], 4);
    buffer.prepare();
    buffer.partialUpdate = false;
    buffer.partialUpdate = true;
    buffer.markDirty(5);
    expectListed(buffer, [], 5);
    buffer.partialUpdate = true;
    expectListed(buffer, [], 5);
  });

  it('uploads the whole buffer after partial updates stop with listed changes', () => {
    prepare('native');
    const calls = adapterUploads();
    const buffer = createBuffer(16, 150);
    markAll(buffer, [1, 2]);
    buffer.partialUpdate = false;
    expect(buffer.changes.listsAll()).toBe(false);
    buffer.markDirty(3);
    buffer.prepare();
    expect(calls).toEqual([['range', 0, 150]]);
  });

  it('uploads the whole buffer after markAllDirty and lists again after the upload', () => {
    prepare('native');
    const calls = adapterUploads();
    const buffer = createBuffer(16, listing);
    buffer.markDirty(1);
    const version = buffer.version;
    buffer.markAllDirty();
    expect(buffer.version).toBe(version + 1);
    expect(buffer.changes.listsAll()).toBe(false);
    buffer.markDirty(2);
    expect(listedIds(buffer)).toEqual([1]);
    buffer.prepare();
    expect(calls).toEqual([['range', 0, listing]]);
    buffer.markDirty(2);
    expectListed(buffer, [], 2);
  });

  it('starts from the resize version with nothing pending, with and without partial updates', () => {
    prepare('native');
    const calls = adapterUploads();
    const buffer = createBuffer(4, 10);
    buffer.markDirty(1);
    buffer.increaseCapacity(listing * 4);
    expect(buffer.uploadedVersion).toBe(buffer.version);
    expect(buffer.changes.count).toBe(0);
    expect(changedRange(buffer)).toBeNull();
    expect(buffer.changes.listsAll()).toBe(true);
    buffer.partialUpdate = false;
    buffer.decreaseCapacity(65);
    expect(buffer.uploadedVersion).toBe(buffer.version);
    expect(buffer.changes.listsAll()).toBe(false);
    buffer.prepare();
    expect(calls).toEqual([]);
  });

  it('marks a range without listing it and lists again after the upload', () => {
    prepare('native');
    const calls = adapterUploads();
    const buffer = createBuffer(16, listing);
    buffer.markDirty(5);
    const version = buffer.version;
    buffer.markRangeDirty(10, 20);
    expect(buffer.version).toBe(version + 1);
    expect(buffer.changes.listsAll()).toBe(false);
    expect(changedRange(buffer)).toEqual([5, 19]);
    buffer.markDirty(30);
    buffer.markRangeDirty(0, 2);
    expect(changedRange(buffer)).toEqual([0, 30]);
    buffer.prepare();
    expect(calls).toEqual([['range', 0, 31]]);
    buffer.markDirty(500);
    expectListed(buffer, [], 500);
  });

  it('tells the upload observer after each completed upload while the changes are still there', () => {
    prepare('native');
    const calls = adapterUploads();
    const buffer = createBuffer(16, listing);
    const seen: (number[] | [number, number] | null)[] = [];
    buffer.uploadObserver = {
      onUpload: (): void => {
        seen.push(buffer.changes.listsAll() ? listedIds(buffer) : changedRange(buffer));
      }
    };
    buffer.prepare();
    buffer.markDirty(3);
    buffer.prepare();
    buffer.prepare();
    buffer.markAllDirty();
    buffer.prepare();
    buffer.increaseCapacity(listing * 2);
    buffer.prepare();
    expect(seen).toEqual([[3], [0, listing - 1]]);
    vi.mocked(StorageInstanceData.prototype.uploadRange).mockImplementationOnce(() => {
      buffer.markDirty(7);
    });
    buffer.markDirty(6);
    buffer.prepare();
    expect(seen).toHaveLength(2);
    buffer.prepare();
    expect(seen).toEqual([[3], [0, listing - 1], [6, 7]]);
    expect(calls).toEqual([['range', 3, 4], ['range', 0, listing], ['range', 6, 8]]);
  });

  it('marks an empty buffer without uploading', () => {
    prepare('native');
    const calls = adapterUploads();
    const buffer = createBuffer(16, 0);
    buffer.markAllDirty();
    buffer.prepare();
    expect(calls).toEqual([]);
    expect(buffer.uploadedVersion).toBe(buffer.version);
  });
});

describe('storage uploads', () => {
  function strategySpies(result = true) {
    return {
      uploadRange: vi.spyOn(WebGPUStorageUploads.prototype, 'uploadRange').mockReturnValue(result),
      scatter: vi.spyOn(WebGPUStorageUploads.prototype, 'scatter').mockReturnValue(result)
    };
  }

  it('writes ranges in elements and scatters through the strategy once per version', () => {
    prepare('native');
    const { uploadRange, scatter } = strategySpies();
    const buffer = createBuffer(16, 10000);
    const attribute = storageAttribute(buffer);
    const version = attribute.version;
    markAll(buffer, [12, 10, 11]);
    buffer.prepare();
    expect(uploadRange).toHaveBeenCalledExactlyOnceWith(attribute, 160, 208);
    markAll(buffer, [100, 9000]);
    buffer.prepare();
    expect(scatter).toHaveBeenCalledExactlyOnceWith(attribute, buffer);
    buffer.prepare();
    expect(scatter).toHaveBeenCalledOnce();
    expect(attribute.version).toBe(version);
    expect(attribute.updateRanges).toEqual([]);
  });

  it('lets three.js upload the whole attribute while its GPU buffer does not exist', () => {
    prepare('native');
    const { uploadRange, scatter } = strategySpies(false);
    const buffer = createBuffer(16, 10000);
    const attribute = storageAttribute(buffer);
    const version = attribute.version;
    buffer.markDirty(1);
    buffer.prepare();
    expect(uploadRange).toHaveBeenCalledOnce();
    expect(attribute.version).toBe(version + 1);
    markAll(buffer, [100, 9000]);
    buffer.prepare();
    expect(scatter).toHaveBeenCalledOnce();
    expect(attribute.version).toBe(version + 2);
    expect(attribute.updateRanges).toEqual([]);
  });

  it('uploads a replaced attribute in full on creation and releases the resources of the previous one', () => {
    prepare('native');
    const { uploadRange, scatter } = strategySpies();
    const release = vi.spyOn(WebGPUStorageUploads.prototype, 'release');
    const buffer = createBuffer(16, 10);
    const first = storageAttribute(buffer);
    buffer.markDirty(1);
    buffer.increaseCapacity(100);
    expect(release).toHaveBeenCalledExactlyOnceWith(first);
    buffer.prepare();
    expect(uploadRange).not.toHaveBeenCalled();
    expect(scatter).not.toHaveBeenCalled();
    const second = storageAttribute(buffer);
    buffer.adapter.dispose();
    expect(release).toHaveBeenLastCalledWith(second);
  });
});

describe('texture uploads', () => {
  function textureFixture(mode: 'classic' | 'fallback', itemSize: number, capacity: number) {
    const uploads = mode === 'classic' ? WebGLTextureUploads.prototype : FallbackTextureUploads.prototype;
    const uploadRange = vi.spyOn(uploads, 'uploadRange').mockReturnValue(true);
    const scatter = vi.spyOn(uploads, 'scatter').mockReturnValue(true);
    const release = vi.spyOn(uploads, 'release').mockReturnValue(undefined);
    const buffer = createBuffer(itemSize, capacity);
    const adapter = buffer.adapter as TextureInstanceData;
    return { uploadRange, scatter, release, buffer, adapter, texture: adapter.texture };
  }

  it.each(['classic', 'fallback'] as const)('uploads ranges in texels and scatters through the strategy on %s', (mode) => {
    prepare(mode);
    const { uploadRange, scatter, buffer, texture } = textureFixture(mode, 16, 10000);
    expect(buffer.changes.recordHeader).toBe(4);
    expect(buffer.changes.recordStride).toBe(20);
    expect(buffer.changes.scatterFixedCost).toBe(131072);
    buffer.markDirty(1);
    buffer.prepare();
    expect(uploadRange).toHaveBeenLastCalledWith(texture, 4, 8);
    buffer.prepare();
    expect(uploadRange).toHaveBeenCalledOnce();
    markAll(buffer, [2, 8198]);
    buffer.prepare();
    expect(uploadRange).toHaveBeenLastCalledWith(texture, 8, 8199 * 4);
    markAll(buffer, [2, 9000]);
    buffer.prepare();
    expect(scatter).toHaveBeenCalledExactlyOnceWith(texture, buffer);
    buffer.partialUpdate = false;
    buffer.markDirty(2);
    buffer.prepare();
    expect(uploadRange).toHaveBeenLastCalledWith(texture, 0, texture.image.width * texture.image.height);
    const textureVersion = texture.version;
    uploadRange.mockReturnValueOnce(false);
    buffer.markDirty(3);
    buffer.prepare();
    expect(texture.version).toBe(textureVersion + 1);
    buffer.partialUpdate = true;
    scatter.mockReturnValueOnce(false);
    markAll(buffer, [2, 9000]);
    buffer.prepare();
    expect(texture.version).toBe(textureVersion + 2);
  });

  it.each(['classic', 'fallback'] as const)('releases the upload resources of a texture before disposing it on %s', (mode) => {
    prepare(mode);
    const { release, buffer, adapter, texture } = textureFixture(mode, 4, 16);
    const disposed = vi.fn(() => {
      expect(release).toHaveBeenLastCalledWith(texture);
    });
    texture.addEventListener('dispose', disposed);
    buffer.increaseCapacity(100);
    expect(disposed).toHaveBeenCalledOnce();
    const grown = adapter.texture;
    adapter.dispose();
    expect(release).toHaveBeenLastCalledWith(grown);
    expect(release).toHaveBeenCalledTimes(2);
  });
});

describe('previous-frame matrices', () => {
  function history(mesh: InstancedMesh2): { adapter: NodeInstancedMesh2Adapter; previous: InstanceBuffer; gpu: PreviousGpu } {
    const adapter = mesh._adapter as NodeInstancedMesh2Adapter;
    const previous = adapter.getPreviousMatrix();
    for (let id = 0; id < mesh._instanceIdEnd; id++) mesh._indexBuffer.array[id] = id;
    mesh.count = mesh._instanceIdEnd;
    return { adapter, previous, gpu: trackPreviousGpu(previous) };
  }

  /** One draw as in `updateInstance`: the history, then the source upload, then the GPU binds the previous buffer. */
  function draw(adapter: NodeInstancedMesh2Adapter, mesh: InstancedMesh2, gpu: PreviousGpu, frameId: number): void {
    adapter.prepareHistory(frameId);
    mesh._matrixBuffer.prepare();
    gpu.bind();
  }

  it('mirrors and uploads the whole array once per change without partial updates', () => {
    prepare('native');
    const mesh = createMesh(300, 300);
    mesh.matricesBuffer.partialUpdate = false;
    const { adapter, previous, gpu } = history(mesh);
    draw(adapter, mesh, gpu, 1);
    expect(previous.partialUpdate).toBe(false);
    mesh.setMatrixAt(70, matrix.makeTranslation(5, 0, 0));
    mesh.setMatrixAt(250, matrix.makeTranslation(9, 0, 0));
    const copies = vi.spyOn(Float32Array.prototype, 'set');
    draw(adapter, mesh, gpu, 2);
    expect(copies.mock.calls.map((call) => (call[0] as Float32Array).length)).toEqual([300 * 12]);
    copies.mockRestore();
    expect(gpu.array[70 * 12 + 3]).toBe(0);
    const uploads = gpu.uploads.length;
    draw(adapter, mesh, gpu, 3);
    expect(gpu.uploads.slice(uploads)).toEqual(['range 0-300']);
    expect(gpu.array[70 * 12 + 3]).toBe(5);
    expect(gpu.array[250 * 12 + 3]).toBe(9);
    draw(adapter, mesh, gpu, 4);
    expect(gpu.uploads.length).toBe(uploads + 1);
  });

  it('uploads the matrices the source uploaded in the last frame as a list of the previous buffer', () => {
    prepare('native');
    const mesh = createMesh(listing, listing);
    const { adapter, previous, gpu } = history(mesh);
    draw(adapter, mesh, gpu, 1);
    draw(adapter, mesh, gpu, 2);
    expect(previous.partialUpdate).toBe(true);
    const uploads = gpu.uploads.length;
    mesh.setMatrixAt(4900, matrix.makeTranslation(1, 0, 0));
    mesh.setMatrixAt(10, matrix.makeTranslation(2, 0, 0));
    mesh.setMatrixAt(4900, matrix.makeTranslation(3, 0, 0));
    draw(adapter, mesh, gpu, 3);
    expect(mesh._matrixBuffer.changes.count).toBe(0);
    expect(gpu.array[4900 * 12 + 3]).toBe(0);
    draw(adapter, mesh, gpu, 4);
    expect(gpu.uploads.slice(uploads)).toEqual(['scatter 4900,10']);
    expect(gpu.array[4900 * 12 + 3]).toBe(3);
    expect(gpu.array[10 * 12 + 3]).toBe(2);
    draw(adapter, mesh, gpu, 5);
    expect(gpu.uploads.length).toBe(uploads + 1);
  });

  it('follows the source setting across uploads of the same frame', () => {
    prepare('native');
    const mesh = createMesh(listing, listing);
    const { adapter, previous, gpu } = history(mesh);
    draw(adapter, mesh, gpu, 1);
    mesh.setMatrixAt(70, matrix.makeTranslation(1, 0, 0));
    draw(adapter, mesh, gpu, 1);
    mesh.matricesBuffer.partialUpdate = false;
    mesh.setMatrixAt(250, matrix.makeTranslation(2, 0, 0));
    draw(adapter, mesh, gpu, 1);
    expect(previous.partialUpdate).toBe(false);
    mesh.matricesBuffer.partialUpdate = true;
    mesh.setMatrixAt(70, matrix.makeTranslation(3, 0, 0));
    draw(adapter, mesh, gpu, 1);
    expect(gpu.array[70 * 12 + 3]).toBe(0);
    const uploads = gpu.uploads.length;
    draw(adapter, mesh, gpu, 2);
    expect(previous.partialUpdate).toBe(true);
    expect(gpu.uploads.slice(uploads)).toEqual([`range 0-${String(listing)}`]);
    expect(gpu.array[70 * 12 + 3]).toBe(3);
    expect(gpu.array[250 * 12 + 3]).toBe(2);
    mesh.setMatrixAt(10, matrix.makeTranslation(4, 0, 0));
    mesh.setMatrixAt(4990, matrix.makeTranslation(5, 0, 0));
    draw(adapter, mesh, gpu, 3);
    draw(adapter, mesh, gpu, 4);
    expect(gpu.uploads.slice(uploads)).toEqual([`range 0-${String(listing)}`, 'scatter 10,4990']);
    expect(gpu.array[10 * 12 + 3]).toBe(4);
    expect(gpu.array[4990 * 12 + 3]).toBe(5);
  });

  it('follows source uploads made outside draws, such as compilation', () => {
    prepare('native');
    const mesh = createMesh(listing, listing);
    const { adapter, gpu } = history(mesh);
    draw(adapter, mesh, gpu, 1);
    mesh.setMatrixAt(5, matrix.makeTranslation(1, 0, 0));
    mesh._matrixBuffer.prepare();
    mesh.setMatrixAt(6, matrix.makeTranslation(2, 0, 0));
    const copies = vi.spyOn(Float32Array.prototype, 'set');
    draw(adapter, mesh, gpu, 2);
    expect(copies).not.toHaveBeenCalled();
    copies.mockRestore();
    expect(gpu.array[5 * 12 + 3]).toBe(1);
    expect(gpu.array[6 * 12 + 3]).toBe(0);
    draw(adapter, mesh, gpu, 3);
    expect(gpu.array[6 * 12 + 3]).toBe(2);
  });
});

describe('public buffers', () => {
  it('exposes the data buffers of the owner, shared with its LOD levels', () => {
    prepare('native');
    const mesh = createMesh(4, 4);
    mesh.addLOD(new BoxGeometry(), new MeshBasicMaterial(), 10);
    const level = mesh.LODInfo!.render!.levels[1].object;
    expect(mesh.matricesBuffer).toBe(mesh._matrixBuffer);
    expect(level.matricesBuffer).toBe(mesh.matricesBuffer);
    expect(mesh.matricesBuffer.partialUpdate).toBe(true);
    expect(mesh.colorsBuffer).toBeNull();
    expect(mesh.bonesBuffer).toBeNull();
    expect(mesh.morphBuffer).toBeNull();
    expect(mesh.uniformsBuffer).toBeNull();
    expect(level.colorsBuffer).toBeNull();
    mesh.setColorAt(0, 0xff0000);
    mesh.initUniformsPerInstance({ fragment: { value: 'float' } });
    expect(mesh.colorsBuffer).toBe(mesh._colorBuffer);
    expect(level.colorsBuffer).toBe(mesh.colorsBuffer);
    expect(level.uniformsBuffer).toBe(mesh._uniformBuffer);
    level.colorsBuffer!.partialUpdate = false;
    expect(mesh.colorsBuffer!.partialUpdate).toBe(false);
    expect(mesh.matricesBuffer.partialUpdate).toBe(true);
    expect(mesh.uniformsBuffer!.partialUpdate).toBe(true);
    level.geometry.dispose();
    (level.material as MeshBasicMaterial).dispose();
  });
});
