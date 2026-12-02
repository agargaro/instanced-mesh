import { afterEach, expect, it, vi } from 'vitest';
import { BoxGeometry, Mesh, MeshBasicMaterial } from 'three';
import { NodeMaterial, WebGPUBackend, WebGPURenderer } from 'three/webgpu';
import { InstancedMesh2, prepareInstancedRenderer, uninstallInstancedRenderer } from '../../src/index.js';
import { NodeInstancedMesh2Adapter } from '../../src/renderers/adapters/mesh/NodeInstancedMesh2Adapter.js';
import { InstanceMatrixHistory } from '../../src/renderers/adapters/mesh/InstanceMatrixHistory.js';
import { InstanceBuffer } from '../../src/core/InstanceBuffer.js';
import type { StorageInstanceData } from '../../src/renderers/adapters/buffer/StorageInstanceData.js';
import { nodeBackend, nodeRendererCache } from '../helpers/nodeRendererCache.js';
import { trackPreviousGpu } from '../helpers/previousGpu.js';
import type { NodeRenderObject } from '../../src/install/ThreeInternals.js';
import { disposeRenderObjects } from '../../src/install/node/RenderObjectRegistry.js';
import { fakeRenderObject } from '../helpers/renderObjects.js';

function createRenderer(internals: object): WebGPURenderer {
  return Object.assign(Object.create(WebGPURenderer.prototype) as WebGPURenderer, internals, {
    backend: Object.assign(nodeBackend(WebGPUBackend.prototype) as WebGPUBackend, { isWebGPUBackend: true }), init: vi.fn(), dispose: vi.fn()
  });
}

function prepare() {
  const cache = nodeRendererCache();
  prepareInstancedRenderer(createRenderer(cache));
  return cache;
}

afterEach(uninstallInstancedRenderer);

it.each([
  [{ isWebGPURenderer: true, _initialized: true, _nodes: { getForRenderCacheKey: vi.fn() }, _precompilationState: null }, 'WebGPURenderer call depth'],
  [{ isWebGPURenderer: true, _initialized: true, _nodes: { getForRenderCacheKey: vi.fn() }, _callDepth: -1 }, 'WebGPURenderer compilation state']
])('rejects incompatible renderer internals without installing patches (%#)', (internals, message) => {
  const renderer = createRenderer(internals);
  const originalDispose = renderer.dispose;
  const setupPosition = Reflect.get(NodeMaterial.prototype, 'setupPosition');
  expect(() => {
    prepareInstancedRenderer(renderer);
  }).toThrow(`Unsupported three.js ${message} integration.`);
  expect(renderer.init).not.toHaveBeenCalled();
  expect(renderer.dispose).toBe(originalDispose);
  expect(Reflect.get(NodeMaterial.prototype, 'setupPosition')).toBe(setupPosition);
});

it('rejects an unrecognized backend after initialization without installing patches', () => {
  const renderer = createRenderer(nodeRendererCache());
  renderer.backend = Object.assign(nodeBackend(WebGPUBackend.prototype), { isWebGPUBackend: false }) as WebGPUBackend;
  const originalDispose = renderer.dispose;
  const setupPosition = Reflect.get(NodeMaterial.prototype, 'setupPosition');
  expect(() => {
    prepareInstancedRenderer(renderer);
  }).toThrow('Unsupported three.js WebGPURenderer backend integration.');
  expect(renderer.dispose).toBe(originalDispose);
  expect(Reflect.get(NodeMaterial.prototype, 'setupPosition')).toBe(setupPosition);
});

it('leaves render-object lookup untouched and isolates cache entries even at count one', () => {
  const get = vi.fn();
  const cache = Object.assign(nodeRendererCache(), { _objects: { get } });
  prepareInstancedRenderer(createRenderer(cache));
  const geometry = new BoxGeometry();
  const material = new MeshBasicMaterial();
  const first = new InstancedMesh2(geometry, material);
  const second = new InstancedMesh2(geometry, material);
  const disposed = vi.fn();
  const renderObject = (object: Mesh): NodeRenderObject => fakeRenderObject(object, disposed);
  try {
    expect(cache._objects.get).toBe(get);
    const firstObject = renderObject(first);
    expect(cache._nodes.getForRenderCacheKey(firstObject)).toBe('0:instance:' + String(first.id));
    expect(cache._nodes.getForRenderCacheKey(firstObject)).not.toBe(cache._nodes.getForRenderCacheKey(renderObject(second)));
    const plain = new Mesh(geometry, material);
    expect(cache._nodes.getForRenderCacheKey(renderObject(plain))).toBe(0);
    // The key request records the render objects built for an InstancedMesh2 only.
    disposeRenderObjects(plain);
    expect(disposed).not.toHaveBeenCalled();
    disposeRenderObjects(first);
    expect(disposed).toHaveBeenCalledOnce();
    const patchedKey = cache._nodes.getForRenderCacheKey;
    uninstallInstancedRenderer();
    expect(cache._nodes.getForRenderCacheKey).not.toBe(patchedKey);
    expect(cache._objects.get).toBe(get);
  } finally {
    first._adapter.dispose();
    second._adapter.dispose();
    first._matrixBuffer.adapter.dispose();
    first._indexBuffer.adapter.dispose();
    second._matrixBuffer.adapter.dispose();
    second._indexBuffer.adapter.dispose();
    geometry.dispose();
    material.dispose();
  }
});

it('keeps previous matrices stable across passes and uploads the last rendered snapshot next frame', () => {
  prepare();
  const source = new InstanceBuffer(12, 2);
  source.partialUpdate = true;
  source.array[3] = 1;
  const history = InstanceMatrixHistory.acquire(source, { _instanceIdEnd: 0 } as InstancedMesh2);
  const indices = new Uint32Array([0]);
  const gpu = trackPreviousGpu(history.previous);
  const draw = (frameId: number): void => {
    history.prepare(frameId, indices, 1);
    source.prepare();
    gpu.bind();
  };
  try {
    draw(10);
    source.array[3] = 2;
    source.markDirty(0);
    draw(10);
    expect(gpu.array[3]).toBe(1);
    source.array[3] = 3;
    source.markDirty(0);
    draw(10);
    expect(gpu.array[3]).toBe(1);
    draw(11);
    expect(gpu.array[3]).toBe(3);
    expect((history.previous.adapter as StorageInstanceData).attribute.updateRanges).toEqual([]);
    const version = history.previous.version;
    draw(12);
    expect(history.previous.version).toBe(version);
    source.increaseCapacity(100);
    source.array[99 * 12 + 3] = 99;
    draw(13);
    expect(gpu.array[99 * 12 + 3]).toBe(99);
    source.decreaseCapacity(1);
    source.array[3] = 4;
    source.markDirty(0);
    draw(14);
    expect(gpu.array[3]).toBe(3);
    draw(15);
    expect(gpu.array[3]).toBe(4);
    source.array = source.array.slice();
    source.array[3] = 5;
    source.markAllDirty();
    draw(16);
    expect(gpu.array[3]).toBe(4);
    draw(17);
    expect(gpu.array[3]).toBe(5);
  } finally {
    history.release();
    source.adapter.dispose();
  }
});

it('owns and releases history without disposing shared matrix or index resources', () => {
  prepare();
  const geometry = new BoxGeometry();
  const material = new MeshBasicMaterial();
  const mesh = new InstancedMesh2(geometry, material, { capacity: 2 });
  const adapter = mesh._adapter as NodeInstancedMesh2Adapter;
  const previous = adapter.getPreviousMatrix();
  const disposeHistory = vi.spyOn(previous.adapter, 'dispose');
  const disposeSource = vi.spyOn(mesh._matrixBuffer.adapter, 'dispose');
  adapter.dispose();
  expect(disposeHistory).toHaveBeenCalledOnce();
  expect(disposeSource).not.toHaveBeenCalled();
  expect(adapter.getPreviousMatrix()).not.toBe(previous);
  adapter.dispose();
  mesh._matrixBuffer.adapter.dispose();
  mesh._indexBuffer.adapter.dispose();
  geometry.dispose();
  material.dispose();
});
