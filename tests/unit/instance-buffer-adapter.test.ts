import { nodeBackend, nodeRendererCache } from '../helpers/nodeRendererCache.js';
import { createAllocatedBuffer, createDrawIndexBuffer } from '../helpers/createAllocatedBuffer.js';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { BoxGeometry, Mesh, MeshBasicMaterial } from 'three';
import { WebGLBackend, WebGPUBackend, WebGPURenderer } from 'three/webgpu';
import { InstanceBuffer } from '../../src/core/InstanceBuffer.js';
import { DrawIndexBuffer } from '../../src/core/DrawIndexBuffer.js';
import { TextureInstanceData } from '../../src/renderers/adapters/buffer/TextureInstanceData.js';
import { StorageInstanceData } from '../../src/renderers/adapters/buffer/StorageInstanceData.js';
import { StorageDrawIndices } from '../../src/renderers/adapters/buffer/StorageDrawIndices.js';
import { AttributeDrawIndices } from '../../src/renderers/adapters/buffer/AttributeDrawIndices.js';
import { GLDrawIndices, drawIdAttributeName } from '../../src/renderers/webgl/GLDrawIndices.js';
import { classicRenderer } from '../helpers/classicRenderer.js';
import type { NodeRendererInternals } from '../../src/install/ThreeInternals.js';
import { getRendererContext } from '../../src/install/ActiveInstallation.js';
import { prepareInstancedRenderer, uninstallInstancedRenderer } from '../../src/install/Installation.js';
import { InstancedMesh2 } from '../../src/core/InstancedMesh2.js';
import { prepareBufferContext } from '../helpers/prepareBufferContext.js';
import '../../src/features/Accessor.js';
import { expectListed, listedIds } from '../helpers/changeList.js';
import { failNextArrayAllocation } from '../helpers/arrayFailures.js';
import { fakeRenderObject } from '../helpers/renderObjects.js';
import { recordRenderObject } from '../../src/install/node/RenderObjectRegistry.js';

beforeEach(prepareBufferContext);
afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  uninstallInstancedRenderer();
});

const noGpuTexture = { uploadRange: (): boolean => false, scatter: (): boolean => false, release: (): void => undefined, dispose: (): void => undefined };
const noGpuStorage = { uploadRange: (): boolean => false, scatter: (): boolean => false, release: (): void => undefined };
const noGpuAttribute = { upload: (): boolean => false };

type DataAdapter = typeof TextureInstanceData | typeof StorageInstanceData;

/** Matrices of a 128 x 288 texture: its changes are listed, since the texture exceeds the fixed cost of a scatter. */
const listing = 9216;

function createBuffer<A extends DataAdapter>(itemSize: number, capacity: number, Adapter: A): { buffer: InstanceBuffer; adapter: InstanceType<A> } {
  vi.spyOn(getRendererContext(), 'createDataAdapter').mockImplementationOnce((buffer) => {
    return Adapter === TextureInstanceData ? new TextureInstanceData(buffer, noGpuTexture) : new StorageInstanceData(buffer, noGpuStorage);
  });
  const buffer = new InstanceBuffer(itemSize, capacity);
  buffer.partialUpdate = true;
  return { buffer, adapter: buffer.adapter as InstanceType<A> };
}

function resource(adapter: TextureInstanceData | StorageInstanceData) {
  return adapter instanceof TextureInstanceData ? adapter.texture : adapter.attribute;
}

function resourceArray(adapter: TextureInstanceData | StorageInstanceData) {
  return adapter instanceof TextureInstanceData ? adapter.texture.image.data : adapter.attribute.array;
}

describe('data adapter capacity and resources', () => {
  it('creates the adapter with initialized CPU state before allocating capacity', () => {
    const factory = vi.spyOn(getRendererContext(), 'createDataAdapter').mockImplementationOnce((owner) => {
      expect(owner.itemSize).toBe(16);
      expect(owner.array).toBeInstanceOf(Float32Array);
      expect(owner.array.length).toBe(0);
      expect(owner.version).toBe(0);
      return new TextureInstanceData(owner, noGpuTexture);
    });
    const buffer = new InstanceBuffer(16, 17);
    expect(factory).toHaveBeenCalledExactlyOnceWith(buffer);
    const adapter = buffer.adapter as TextureInstanceData;
    expect(adapter.texture.image.data).toBe(buffer.array);
    buffer.increaseCapacity(65);
    expect(adapter.texture.image.data).toBe(buffer.array);
    adapter.dispose();
  });

  it.each([TextureInstanceData, StorageInstanceData])('starts a new change list with the layout on resize for %s', (Adapter) => {
    const { buffer, adapter } = createBuffer(16, 0, Adapter);
    const isTexture = Adapter === TextureInstanceData;
    const fixedCost = isTexture ? 131072 : 16384;
    const instanceCost = isTexture ? 16 * 2 + 8 : 16 * 4 + 24;
    expect(adapter.scatterFixedCost).toBe(fixedCost);
    for (const capacity of [65, listing, 129, 1, 0]) {
      if (capacity > buffer.array.length / buffer.itemSize) buffer.increaseCapacity(capacity);
      else buffer.decreaseCapacity(capacity);
      const resized = buffer.version;
      const lists = Math.ceil((buffer.array.length - fixedCost) / instanceCost) > 1;
      expect(buffer.array.length).toBe(adapter.getArrayLength(capacity));
      expect(buffer.uploadedVersion).toBe(resized);
      expect(buffer.changes.count).toBe(0);
      expect(buffer.changes.recordHeader).toBe(adapter.recordHeader);
      expect(buffer.changes.recordStride).toBe(16 + adapter.recordHeader);
      expect(buffer.changes.scatterFixedCost).toBe(fixedCost);
      expect(buffer.changes.scatterInstanceCost).toBe(instanceCost);
      if (capacity > 0) {
        buffer.array[(capacity - 1) * 16] = capacity;
        buffer.markDirty(capacity - 1);
        expect(buffer.version).toBe(resized + 1);
        if (lists) expectListed(buffer, [], capacity - 1);
        else expect(buffer.changes.listsAll()).toBe(false);
      }
    }
  });

  it('lists single marks with their values and uploads everything after markAllDirty, without touching data', () => {
    const { buffer } = createBuffer(16, listing, TextureInstanceData);
    const array = buffer.array;
    const allocated = buffer.version;
    array[16 * 16 + 3] = 7;
    buffer.markDirty(0);
    buffer.markDirty(16);
    expectListed(buffer, [0], 16);
    array[3] = 9;
    buffer.markDirty(0);
    expectListed(buffer, [0, 16], 0);
    expect(buffer.version).toBe(allocated + 3);
    expect(buffer.changes.listsAll()).toBe(true);
    expect(buffer.uploadedVersion).toBe(allocated);
    buffer.markAllDirty();
    expect(buffer.changes.listsAll()).toBe(false);
    expect([buffer.changes.rangeStart, buffer.changes.rangeEnd]).toEqual([0, buffer.array.length / 16 - 1]);
    expect(buffer.version).toBe(allocated + 4);
    expect(buffer.array).toBe(array);
  });

  it.each([TextureInstanceData, StorageInstanceData])('backs the resource with the allocated array for %s', (Adapter) => {
    const { buffer, adapter } = createBuffer(16, 17, Adapter);
    expect(buffer.array.length).toBe(adapter.getArrayLength(17));
    expect(buffer.version).toBe(1);
    expect(resourceArray(adapter)).toBe(buffer.array);
    adapter.dispose();
  });

  it('does not calculate capacity or allocate a resource in the constructor', () => {
    const getArrayLength = vi.spyOn(TextureInstanceData.prototype, 'getArrayLength');
    const resize = vi.spyOn(TextureInstanceData.prototype, 'resize');
    const { buffer, adapter } = createBuffer(16, 0, TextureInstanceData);
    const empty = adapter.texture;
    expect(buffer.array.length).toBe(0);
    expect(buffer.version).toBe(0);
    expect(getArrayLength).not.toHaveBeenCalled();
    expect(resize).not.toHaveBeenCalled();
    expect(empty.image.width).toBe(1);
    buffer.increaseCapacity(17);
    // Two matrices per row in nine rows.
    expect(buffer.array).toHaveLength(18 * 16);
    expect(buffer.version).toBe(1);
    expect(resize).toHaveBeenCalledOnce();
    expect(adapter.texture).not.toBe(empty);
    adapter.dispose();
  });

  it('requires a ready context even for zero capacity', () => {
    uninstallInstancedRenderer();
    expect(() => createAllocatedBuffer(16, 0)).toThrow('prepareInstancedRenderer');
    expect(() => createDrawIndexBuffer(0)).toThrow('prepareInstancedRenderer');
    prepareBufferContext();
    expect(createAllocatedBuffer(16, 0).array.length).toBe(0);
    expect(createDrawIndexBuffer(0).array.length).toBe(0);
    uninstallInstancedRenderer();
    expect(() => createAllocatedBuffer(16, 0)).toThrow('prepareInstancedRenderer');
  });

  it.each([
    [0, 0, 0], [1, 1, 1], [7, 2, 4], [16, 2, 8], [17, 2, 9], [91, 4, 23], [9000, 32, 282]
  ])('lays out capacity %i with %i matrices per row in %i rows', (capacity, itemsPerRow, rows) => {
    const { buffer, adapter } = createBuffer(16, capacity, TextureInstanceData);
    expect(buffer.array).toHaveLength(itemsPerRow * 4 * rows * 4);
    expect(adapter.itemShift).toBe(Math.log2(itemsPerRow || 1));
    if (capacity > 0) expect([adapter.texture.image.width, adapter.texture.image.height]).toEqual([itemsPerRow * 4, rows]);
    const listed: number[] = [];
    for (let id = 0; id < capacity; id++) {
      buffer.markDirty(id);
      if (!buffer.changes.listsAll()) break;
      expectListed(buffer, listed, id);
      listed.push(id);
    }
    const scatterLimit = Math.max(0, Math.ceil((buffer.array.length - 131072) / 40));
    expect(listed.length).toBe(Math.min(capacity, Math.max(scatterLimit - 1, 0)));
    if (capacity > 0) expect(adapter.texture.image.data).toBe(buffer.array);
    else expect(adapter.texture.image.width).toBe(1);
    adapter.dispose();
  });

  it.each([TextureInstanceData, StorageInstanceData])('replaces the resource on resize and disposes the previous one for %s', (Adapter) => {
    const { buffer, adapter } = createBuffer(16, 4, Adapter);
    buffer.array[0] = 42;
    const previous = resource(adapter);
    const disposed = vi.fn();
    previous.addEventListener('dispose', disposed);
    buffer.increaseCapacity(100);
    expect(disposed).toHaveBeenCalledOnce();
    expect(resource(adapter)).not.toBe(previous);
    expect(resourceArray(adapter)).toBe(buffer.array);
    expect(buffer.array[0]).toBe(42);
    const grown = resource(adapter);
    const grownDisposed = vi.fn();
    grown.addEventListener('dispose', grownDisposed);
    buffer.decreaseCapacity(0);
    expect(grownDisposed).toHaveBeenCalledOnce();
    const empty = resource(adapter);
    const emptyDisposed = vi.fn();
    empty.addEventListener('dispose', emptyDisposed);
    adapter.dispose();
    buffer.increaseCapacity(1);
    expect(emptyDisposed).not.toHaveBeenCalled();
    expect(resourceArray(adapter)).toBe(buffer.array);
    empty.removeEventListener('dispose', emptyDisposed);
    adapter.dispose();
  });

  it('does not allocate or reset the change log within the same physical capacity', () => {
    const { buffer, adapter } = createBuffer(16, 9000, TextureInstanceData);
    const array = buffer.array;
    const texture = adapter.texture;
    buffer.markDirty(16);
    const version = buffer.version;
    buffer.increaseCapacity(9024);
    buffer.decreaseCapacity(9010);
    expect(buffer.array).toBe(array);
    expect(adapter.texture).toBe(texture);
    expect(buffer.version).toBe(version);
    expect(listedIds(buffer)).toEqual([16]);
    buffer.increaseCapacity(9604);
    expect(buffer.array).not.toBe(array);
    // 32 matrices per row in 301 rows.
    expect(buffer.array.length / buffer.itemSize).toBe(9632);
    adapter.dispose();
  });

  it('shares the padded source array with the texture for colors and matrices', () => {
    for (const itemSize of [4, 16]) {
      const { buffer, adapter } = createBuffer(itemSize, 7, TextureInstanceData);
      expect(buffer.array.length / itemSize).toBeGreaterThanOrEqual(7);
      expect(adapter.texture.image.data).toBe(buffer.array);
      buffer.array[0] = 123;
      expect(adapter.texture.image.data![0]).toBe(123);
      adapter.dispose();
    }
  });

  it('keeps linear capacity and an unpadded record header for storage', () => {
    const { buffer, adapter } = createBuffer(4, 20001, StorageInstanceData);
    expect(buffer.array.length).toBe(20001 * 4);
    expect(buffer.changes.recordStride).toBe(5);
    buffer.markDirty(20000);
    buffer.markDirty(63);
    expect(listedIds(buffer)).toEqual([20000, 63]);
    expect(Array.from(buffer.changes.ids.subarray(0, 1))).toEqual([20000]);
    adapter.dispose();
  });

  it.each([TextureInstanceData, StorageInstanceData])('skips unchanged updates and keeps the resource after disposal for %s', (Adapter) => {
    const { buffer, adapter } = createBuffer(4, 9, Adapter);
    const current = resource(adapter);
    const version = current.version;
    buffer.prepare();
    expect(current.version).toBe(version);
    buffer.markAllDirty();
    buffer.prepare();
    expect(current.version).toBe(version + 1);
    buffer.prepare();
    expect(current.version).toBe(version + 1);
    adapter.dispose();
    expect(resource(adapter)).toBe(current);
    buffer.markDirty(0);
    buffer.prepare();
    expect(current.version).toBe(version + 2);
    adapter.dispose();
  });

  it('leaves CPU state, layout and resource intact after allocation failure', () => {
    const { buffer, adapter } = createBuffer(16, listing, TextureInstanceData);
    const array = buffer.array;
    const texture = adapter.texture;
    buffer.markDirty(3);
    const ids = buffer.changes.ids;
    failNextArrayAllocation(new Error('allocation'));
    expect(() => buffer.increaseCapacity(9604)).toThrow('allocation');
    expect(buffer.array).toBe(array);
    expect(buffer.array.length / buffer.itemSize).toBe(listing);
    expect([adapter.texture.image.width, adapter.texture.image.height]).toEqual([128, 288]);
    expect(adapter.texture).toBe(texture);
    expect(buffer.changes.ids).toBe(ids);
    expect(listedIds(buffer)).toEqual([3]);
    expect(buffer.version).toBe(2);
    adapter.dispose();
  });

  it.each(['webgl', 'webgpu', 'fallback'] as const)('selects separate adapters using the %s bootstrap fixture', (backend) => {
    const renderer = backend === 'webgl'
      ? classicRenderer()
      : Object.assign(Object.create(WebGPURenderer.prototype) as WebGPURenderer, {
          ...nodeRendererCache(),
          backend: Object.assign(nodeBackend(backend === 'webgpu' ? WebGPUBackend.prototype : WebGLBackend.prototype), backend === 'webgpu' ? { isWebGPUBackend: true } : { isWebGLBackend: true }),
          init: vi.fn().mockResolvedValue(undefined), dispose: vi.fn().mockResolvedValue(undefined)
        });
    uninstallInstancedRenderer();
    prepareInstancedRenderer(renderer);
    const geometry = new BoxGeometry();
    const material = new MeshBasicMaterial();
    const mesh = new InstancedMesh2(geometry, material, { capacity: 100, maxCapacity: 17 });
    try {
      const Adapter = backend === 'webgpu' ? StorageInstanceData : TextureInstanceData;
      expect(mesh._matrixBuffer.adapter).toBeInstanceOf(Adapter);
      const emptyMesh = new InstancedMesh2(geometry, material);
      expect(emptyMesh.capacity).toBe(0);
      expect(emptyMesh._matrixBuffer.array.length).toBe(0);
      expect(emptyMesh._indexBuffer.array.length).toBe(0);
      expect(mesh._indexBuffer.array.length).toBe(17);
      expect(mesh._matrixBuffer.array).toHaveLength((backend === 'webgpu' ? 17 : 18) * 12);
      expect(mesh.capacity).toBe(17);
      expect(mesh._indexBuffer.adapter).toBeInstanceOf(backend === 'webgpu' ? StorageDrawIndices : backend === 'webgl' ? GLDrawIndices : AttributeDrawIndices);
      if (backend === 'webgl') {
        const adapter = mesh._indexBuffer.adapter as GLDrawIndices;
        expect(geometry.getAttribute(drawIdAttributeName)).toBe(adapter.attribute);
        expect(emptyMesh._indexBuffer.adapter).not.toBe(adapter);
      }
      mesh.setColorAt(0, 'red');
      const color = mesh._colorBuffer!;
      expect(color.adapter).toBeInstanceOf(Adapter);
      expect(color.adapter).not.toBe(mesh._matrixBuffer.adapter);
      color.adapter.dispose();
      emptyMesh._indexBuffer.adapter.dispose();
    } finally {
      mesh._matrixBuffer.adapter.dispose();
      mesh._indexBuffer.adapter.dispose();
      geometry.dispose();
      material.dispose();
    }
  });
});

describe('draw-index adapters', () => {
  it('replaces the instanced attribute on resize and disposes the owner render objects without its dispose event', () => {
    const owner = new Mesh();
    const disposed = vi.fn();
    const ownerEvent = vi.fn();
    owner.addEventListener('dispose' as never, ownerEvent);
    vi.spyOn(getRendererContext(), 'createDrawIndexAdapter').mockImplementationOnce((buffer, mesh) => new AttributeDrawIndices(buffer, mesh, noGpuAttribute));
    const buffer = new DrawIndexBuffer(owner, 0);
    const adapter = buffer.adapter as AttributeDrawIndices;
    expect(adapter).toBeInstanceOf(AttributeDrawIndices);
    const empty = adapter.attribute;
    recordRenderObject(fakeRenderObject(owner, disposed));
    expect(disposed).not.toHaveBeenCalled();
    buffer.increaseCapacity(4);
    expect(disposed).toHaveBeenCalledOnce();
    recordRenderObject(fakeRenderObject(owner, disposed));
    expect(adapter.attribute).not.toBe(empty);
    expect(adapter.attribute.array).toBe(buffer.array);
    const first = adapter.attribute;
    const firstDisposed = vi.fn();
    first.addEventListener('dispose', firstDisposed);
    buffer.increaseCapacity(4);
    buffer.decreaseCapacity(8);
    expect(disposed).toHaveBeenCalledOnce();
    buffer.decreaseCapacity(0);
    expect(firstDisposed).toHaveBeenCalledOnce();
    expect(adapter.attribute).toBe(empty);
    expect(disposed).toHaveBeenCalledTimes(2);
    expect(ownerEvent).not.toHaveBeenCalled();
    adapter.dispose();
  });

  it('grows and shrinks linearly while preserving the retained prefix', () => {
    const buffer = createDrawIndexBuffer(3);
    buffer.array.set([91, 7, 35]);
    expect(buffer.version).toBe(1);
    buffer.increaseCapacity(5);
    expect(Array.from(buffer.array)).toEqual([91, 7, 35, 0, 0]);
    expect(buffer.version).toBe(2);
    buffer.decreaseCapacity(2);
    expect(Array.from(buffer.array)).toEqual([91, 7]);
    expect(buffer.version).toBe(3);
    buffer.adapter.dispose();
  });

  it.each([AttributeDrawIndices, StorageDrawIndices])('queues the drawn prefix once per selection with %s', (Adapter) => {
    vi.spyOn(getRendererContext(), 'createDrawIndexAdapter').mockImplementationOnce((buffer, owner) => {
      return Adapter === AttributeDrawIndices
        ? new AttributeDrawIndices(buffer, owner, noGpuAttribute)
        : new StorageDrawIndices(buffer, { _callDepth: 0 } as NodeRendererInternals);
    });
    const buffer = createDrawIndexBuffer(150);
    const adapter = buffer.adapter as AttributeDrawIndices | StorageDrawIndices;
    const attribute = adapter instanceof StorageDrawIndices ? adapter.attributes[0] : adapter.attribute;
    const version = attribute.version;
    buffer.prepare(3);
    expect(attribute.version).toBe(version);
    buffer.version++;
    buffer.prepare(0);
    expect(attribute.version).toBe(version);
    buffer.prepare(3);
    expect(attribute.updateRanges).toEqual([{ start: 0, count: 3 }]);
    expect(attribute.version).toBe(version + 1);
    buffer.prepare(3);
    expect(attribute.version).toBe(version + 1);
    buffer.version++;
    buffer.prepare(500);
    expect(attribute.updateRanges).toEqual([{ start: 0, count: 150 }]);
    adapter.dispose();
  });
});
