import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { BoxGeometry, Camera, MeshBasicMaterial } from 'three';
import { WebGPUBackend, WebGPURenderer } from 'three/webgpu';
import { InstanceBuffer } from '../../src/core/InstanceBuffer.js';
import { InstancedMesh2, prepareInstancedRenderer, uninstallInstancedRenderer } from '../../src/index.js';
import type { StorageInstanceData } from '../../src/renderers/adapters/buffer/StorageInstanceData.js';
import { nodeBackend, nodeRendererCache } from '../helpers/nodeRendererCache.js';

const updateAttribute = vi.fn();
const backend = Object.assign(nodeBackend(WebGPUBackend.prototype) as WebGPUBackend, { isWebGPUBackend: true, createStorageAttribute: vi.fn(), updateAttribute });

beforeEach(() => {
  backend.createStorageAttribute.mockReset();
  backend.updateAttribute.mockReset();
  const renderer = Object.assign(Object.create(WebGPURenderer.prototype) as WebGPURenderer, nodeRendererCache(), { backend, init: vi.fn(), dispose: vi.fn() });
  prepareInstancedRenderer(renderer);
});
afterEach(uninstallInstancedRenderer);

it('selects stable occupied and visible IDs, reuses IDs and republishes every selection', () => {
  const geometry = new BoxGeometry();
  const material = new MeshBasicMaterial();
  const mesh = new InstancedMesh2(geometry, material, { capacity: 96 });
  try {
    expect(mesh.count).toBe(0);
    expect(mesh.frustumCulled).toBe(true);
    mesh.addInstances(96);
    for (let id = 0; id < 96; id++) mesh.setVisibilityAt(id, id === 7 || id === 35 || id === 91);
    mesh.performFrustumCulling(new Camera());
    expect(mesh.count).toBe(3);
    expect(Array.from(mesh._indexBuffer.array.slice(0, mesh.count))).toEqual([7, 35, 91]);
    const version = mesh._indexBuffer.version;
    mesh.performFrustumCulling(new Camera());
    expect(mesh._indexBuffer.version).toBeGreaterThan(version);
    mesh.removeInstances(35);
    mesh.performFrustumCulling(new Camera());
    expect(Array.from(mesh._indexBuffer.array.slice(0, mesh.count))).toEqual([7, 91]);
    mesh.addInstances(1);
    mesh.performFrustumCulling(new Camera());
    expect(Array.from(mesh._indexBuffer.array.slice(0, mesh.count))).toEqual([7, 35, 91]);
    mesh.clearInstances();
    mesh.performFrustumCulling(new Camera());
    expect(mesh.count).toBe(0);
    mesh.addInstances(1);
    mesh.performFrustumCulling(new Camera());
    expect(mesh.count).toBe(1);
    expect(mesh._indexBuffer.array[0]).toBe(0);
  } finally {
    mesh._adapter.dispose();
    mesh._indexBuffer.adapter.dispose();
    mesh._matrixBuffer.adapter.dispose();
    geometry.dispose();
    material.dispose();
  }
});

it('uploads storage in full before the GPU buffer exists and prepares each change once', () => {
  const buffer = new InstanceBuffer(16, 1000);
  const adapter = buffer.adapter as StorageInstanceData;
  buffer.partialUpdate = true;
  try {
    const version = adapter.attribute.version;
    buffer.markDirty(999);
    buffer.prepare();
    expect(adapter.attribute.updateRanges).toEqual([]);
    expect(adapter.attribute.version).toBe(version + 1);
    buffer.prepare();
    expect(adapter.attribute.version).toBe(version + 1);
    buffer.markDirty(1);
    buffer.markDirty(999);
    buffer.prepare();
    expect(adapter.attribute.updateRanges).toEqual([]);
    expect(adapter.attribute.version).toBe(version + 2);
  } finally { adapter.dispose(); }
});

it('requests full updates for version-only changes and replaces resources on resize', () => {
  const buffer = new InstanceBuffer(4, 150);
  const adapter = buffer.adapter as StorageInstanceData;
  buffer.partialUpdate = true;
  try {
    const first = adapter.attribute;
    const disposed = vi.fn();
    first.addEventListener('dispose', disposed);
    buffer.prepare();
    expect(first.version).toBe(0);
    buffer.markDirty(149);
    buffer.prepare();
    buffer.markAllDirty();
    buffer.prepare();
    expect(first.updateRanges).toEqual([]);
    buffer.increaseCapacity(300);
    expect(disposed).toHaveBeenCalledOnce();
    expect(adapter.attribute).not.toBe(first);
    expect(adapter.attribute.array).toBe(buffer.array);
    buffer.prepare();
    expect(adapter.attribute.version).toBe(0);
    buffer.markDirty(200);
    buffer.prepare();
    expect(adapter.attribute.version).toBe(1);
    expect(adapter.attribute.updateRanges).toEqual([]);
  } finally { adapter.dispose(); }
});
