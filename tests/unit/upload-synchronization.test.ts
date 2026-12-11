import { afterEach, expect, it, vi } from 'vitest';
import { BufferGeometry, Mesh } from 'three';
import type { BufferAttribute } from 'three';
import { WebGLBackend, WebGPUBackend, WebGPURenderer } from 'three/webgpu';
import type { StorageBufferNode } from 'three/webgpu';
import { uint } from 'three/tsl';
import type { AttributeDrawIndices } from '../../src/renderers/adapters/buffer/AttributeDrawIndices.js';
import type { GLDrawIndices } from '../../src/renderers/webgl/GLDrawIndices.js';
import { drawIdAttributeName } from '../../src/renderers/webgl/GLDrawIndices.js';
import { classicRenderer, createGLStub } from '../helpers/classicRenderer.js';
import type { NodeRendererInternals } from '../../src/install/ThreeInternals.js';
import { InstanceBuffer } from '../../src/core/InstanceBuffer.js';
import { DrawIndexBuffer } from '../../src/core/DrawIndexBuffer.js';
import { prepareInstancedRenderer, uninstallInstancedRenderer } from '../../src/install/Installation.js';
import type { StorageDrawIndices } from '../../src/renderers/adapters/buffer/StorageDrawIndices.js';
import type { StorageInstanceData } from '../../src/renderers/adapters/buffer/StorageInstanceData.js';
import type { TextureInstanceData } from '../../src/renderers/adapters/buffer/TextureInstanceData.js';
import { nodeBackend, nodeRendererCache } from '../helpers/nodeRendererCache.js';
import { WebGLTextureUploads } from '../../src/renderers/webgl/TextureUploads.js';
import { FallbackTextureUploads } from '../../src/renderers/webgl-fallback/TextureUploads.js';
import { listedIds } from '../helpers/changeList.js';
import { WebGPUStorageUploads } from '../../src/renderers/webgpu/StorageUploads.js';

afterEach(() => {
  vi.restoreAllMocks();
  uninstallInstancedRenderer();
});

function prepare(mode: 'classic' | 'native' | 'fallback', backendMembers: object = {}, gl = createGLStub()): NodeRendererInternals {
  const backend = mode === 'native'
    ? Object.assign(nodeBackend(WebGPUBackend.prototype) as WebGPUBackend, { isWebGPUBackend: true }, backendMembers)
    : Object.assign(nodeBackend(WebGLBackend.prototype) as WebGLBackend, { isWebGLBackend: true }, backendMembers);
  const renderer = mode === 'classic'
    ? classicRenderer(gl)
    : Object.assign(Object.create(WebGPURenderer.prototype) as WebGPURenderer, nodeRendererCache(), { backend, init: vi.fn(), dispose: vi.fn() });
  prepareInstancedRenderer(renderer);
  return renderer as unknown as NodeRendererInternals;
}

it('does not patch backend attribute uploads on native WebGPU', () => {
  const createStorageAttribute = vi.fn();
  const updateAttribute = vi.fn();
  const backend = Object.assign(nodeBackend(WebGPUBackend.prototype) as WebGPUBackend, { isWebGPUBackend: true, createStorageAttribute, updateAttribute });
  prepareInstancedRenderer(Object.assign(Object.create(WebGPURenderer.prototype) as WebGPURenderer, nodeRendererCache(), { backend, init: vi.fn(), dispose: vi.fn() }));
  expect(backend.createStorageAttribute).toBe(createStorageAttribute);
  expect(backend.updateAttribute).toBe(updateAttribute);
});

it('queues draw-index prefixes and skips unchanged or empty draws on native', () => {
  prepare('native');
  const buffer = new DrawIndexBuffer(new Mesh(), 150);
  const adapter = buffer.adapter as StorageDrawIndices;
  try {
    const attribute = adapter.attributes[0];
    expect(attribute.array).toBe(buffer.array);
    buffer.prepare(3);
    expect(attribute.updateRanges).toEqual([]);
    expect(attribute.version).toBe(0);
    buffer.version++;
    buffer.prepare(3);
    expect(attribute.updateRanges).toEqual([{ start: 0, count: 3 }]);
    const gpuVersion = attribute.version;
    buffer.prepare(3);
    expect(attribute.version).toBe(gpuVersion);
    buffer.version++;
    buffer.prepare(0);
    expect(attribute.version).toBe(gpuVersion);
    buffer.prepare(2);
    expect(attribute.updateRanges).toEqual([{ start: 0, count: 2 }]);
    expect(attribute.version).toBe(gpuVersion + 1);
    buffer.version++;
    buffer.prepare(500);
    expect(attribute.updateRanges).toEqual([{ start: 0, count: 150 }]);
  } finally { adapter.dispose(); }
});

it('keeps one draw-index buffer per renderer call depth on native', () => {
  const renderer = prepare('native');
  const owner = new Mesh();
  const buffer = new DrawIndexBuffer(owner, 4);
  const adapter = buffer.adapter as StorageDrawIndices;
  const node = Reflect.get(adapter.createNode(uint(0)), 'node') as StorageBufferNode<'uint'>;
  const attributes = adapter.attributes;
  try {
    const top = attributes[0];
    expect(node.value).toBe(top);
    buffer.version++;
    buffer.prepare(2);
    expect(attributes).toEqual([top]);
    expect(top.updateRanges).toEqual([{ start: 0, count: 2 }]);
    expect(top.version).toBe(1);

    renderer._callDepth = 0;
    buffer.prepare(2);
    expect(top.version).toBe(1);

    renderer._callDepth = 2;
    buffer.prepare(2);
    expect(attributes).toHaveLength(3);
    const [, middle, nested] = attributes;
    expect(new Set(attributes).size).toBe(3);
    for (const attribute of attributes) expect(attribute.array).toBe(buffer.array);
    expect(node.value).toBe(nested);
    expect(nested.version).toBe(0);

    buffer.version++;
    buffer.prepare(3);
    expect(nested.updateRanges).toEqual([{ start: 0, count: 3 }]);
    expect(nested.version).toBe(1);
    expect(top.version).toBe(1);

    renderer._callDepth = 1;
    buffer.prepare(0);
    expect(node.value).toBe(middle);
    expect(middle.version).toBe(0);
    buffer.prepare(3);
    expect(middle.version).toBe(1);

    renderer._callDepth = 0;
    buffer.prepare(3);
    expect(node.value).toBe(top);
    expect(top.version).toBe(2);
    expect(nested.version).toBe(1);

    const disposed = vi.fn();
    for (const attribute of attributes) attribute.addEventListener('dispose', disposed);
    buffer.increaseCapacity(8);
    expect(disposed).toHaveBeenCalledTimes(3);
    expect(attributes).toHaveLength(1);
    expect(attributes[0].array).toBe(buffer.array);
    expect(node.value).toBe(attributes[0]);
    renderer._callDepth = 1;
    buffer.prepare(3);
    expect(attributes).toHaveLength(2);
    expect(attributes[1].version).toBe(0);
    const resized = attributes.slice();
    const resizedDisposed = vi.fn();
    for (const attribute of resized) attribute.addEventListener('dispose', resizedDisposed);
    adapter.dispose();
    expect(resizedDisposed).toHaveBeenCalledTimes(2);
    expect(attributes).toEqual(resized);

    buffer.decreaseCapacity(0);
    const empty = attributes[0];
    const emptyDisposed = vi.fn();
    empty.addEventListener('dispose', emptyDisposed);
    renderer._callDepth = 1;
    buffer.prepare(0);
    expect(attributes).toEqual([empty, empty]);
    expect(node.value).toBe(empty);
    buffer.increaseCapacity(1);
    adapter.dispose();
    expect(emptyDisposed).not.toHaveBeenCalled();
  } finally { adapter.dispose(); }
});

it('submits fallback draw indices directly once their GPU buffer exists', () => {
  const created = new WeakSet();
  const submitted: unknown[] = [];
  const updateAttribute = vi.fn((attribute: BufferAttribute) => {
    submitted.push(attribute.updateRanges.slice());
    attribute.clearUpdateRanges();
  });
  prepare('fallback', { has: (object: object) => created.has(object), updateAttribute });
  const buffer = new DrawIndexBuffer(new Mesh(), 150);
  const adapter = buffer.adapter as AttributeDrawIndices;
  const attribute = adapter.attribute;
  try {
    buffer.version++;
    buffer.prepare(3);
    expect(updateAttribute).not.toHaveBeenCalled();
    expect(attribute.version).toBe(1);
    created.add(attribute);
    buffer.version++;
    buffer.prepare(2);
    expect(updateAttribute).toHaveBeenCalledExactlyOnceWith(attribute);
    expect(submitted).toEqual([[{ start: 0, count: 2 }]]);
    expect(attribute.version).toBe(1);
    buffer.prepare(2);
    expect(updateAttribute).toHaveBeenCalledOnce();
    uninstallInstancedRenderer();
    buffer.version++;
    expect(() => {
      buffer.prepare(2);
    }).toThrow('uninstalled');
  } finally { adapter.dispose(); }
});

it('uploads classic draw indices immediately into one attribute per geometry, once per owner and selection', () => {
  const gl = createGLStub();
  const created: object[] = [];
  vi.spyOn(gl, 'createBuffer').mockImplementation(() => {
    const buffer = {};
    created.push(buffer);
    return buffer;
  });
  const allocations = vi.spyOn(gl, 'bufferData');
  const uploads = vi.spyOn(gl, 'bufferSubData');
  const deletions = vi.spyOn(gl, 'deleteBuffer');
  prepare('classic', {}, gl);
  const geometry = new BufferGeometry();
  const other = new BufferGeometry();
  const first = new DrawIndexBuffer(new Mesh(geometry), 150);
  const second = new DrawIndexBuffer(new Mesh(geometry), 100);
  const firstAdapter = first.adapter as GLDrawIndices;
  const secondAdapter = second.adapter as GLDrawIndices;
  const attribute = firstAdapter.attribute;
  expect(secondAdapter.attribute).toBe(attribute);
  expect(geometry.getAttribute(drawIdAttributeName)).toBe(attribute);
  expect(created).toHaveLength(1);
  expect(allocations.mock.calls.map((call) => call[1])).toEqual([0, 600]);
  expect(attribute.capacity).toBe(150);

  // A new or grown buffer object has no contents: the first draw uploads its prefix.
  first.prepare(3);
  first.prepare(3);
  expect(uploads).toHaveBeenCalledExactlyOnceWith(gl.ARRAY_BUFFER, 0, first.array, 0, 3);
  first.version++;
  first.prepare(0);
  expect(uploads).toHaveBeenCalledOnce();
  first.prepare(3);
  second.prepare(2);
  first.prepare(3);
  expect(uploads.mock.calls.map((call) => call[2])).toEqual([first.array, first.array, second.array, first.array]);

  second.increaseCapacity(300);
  expect(allocations.mock.calls.at(-1)?.[1]).toBe(1200);
  first.prepare(3);
  expect(uploads).toHaveBeenCalledTimes(5);

  // Hidden from enumeration, so geometry disposal leaves the buffer object and its contents alone.
  expect(Object.keys(geometry.attributes)).not.toContain(drawIdAttributeName);
  expect(Object.getOwnPropertyDescriptor(geometry.attributes, drawIdAttributeName)).toMatchObject({ value: attribute, enumerable: false });
  const version = attribute.version;
  geometry.dispose();
  expect(created).toHaveLength(1);
  expect(attribute.buffer).toBe(created[0]);
  expect(attribute.version).toBe(version);
  first.prepare(3);
  expect(uploads).toHaveBeenCalledTimes(5);
  other.dispose();

  firstAdapter.attach(geometry);
  firstAdapter.attach(other);
  expect(firstAdapter.attribute).not.toBe(attribute);
  expect(other.getAttribute(drawIdAttributeName)).toBe(firstAdapter.attribute);
  expect(geometry.getAttribute(drawIdAttributeName)).toBe(attribute);
  // Disposal empties the storage of the last active mesh and keeps the attribute; the next draw grows it again.
  secondAdapter.dispose();
  secondAdapter.dispose();
  expect(attribute.capacity).toBe(0);
  secondAdapter.resize();
  expect(attribute.capacity).toBe(0);
  secondAdapter.prepare(1, false);
  expect(attribute.capacity).toBe(300);
  secondAdapter.attach(other);
  expect(secondAdapter.attribute).toBe(firstAdapter.attribute);
  expect(geometry.getAttribute(drawIdAttributeName)).toBeUndefined();
  expect(Object.hasOwn(geometry.attributes, drawIdAttributeName)).toBe(false);
  expect(deletions).toHaveBeenCalledWith(created[0]);
  geometry.dispose();
  expect(created).toHaveLength(2);

  // The last mesh leaving a geometry whose attribute was replaced leaves the replacement in place.
  other.setAttribute(drawIdAttributeName, attribute as never);
  firstAdapter.dispose();
  firstAdapter.attach(geometry);
  secondAdapter.attach(geometry);
  expect(other.getAttribute(drawIdAttributeName)).toBe(attribute);
  expect(attribute.toJSON()).toEqual({ itemSize: 1, type: 'Uint32Array', array: [], normalized: false });
  expect(() => firstAdapter.createNode(uint(0))).toThrow('no node access');
  expect(() => firstAdapter.createIdVarying(uint(0), 'id')).toThrow('no node access');
});

it('scatters listed storage records once per version and keeps the attribute after disposal on native', () => {
  prepare('native');
  const scatter = vi.spyOn(WebGPUStorageUploads.prototype, 'scatter').mockReturnValue(true);
  const buffer = new InstanceBuffer(4, 20000);
  buffer.partialUpdate = true;
  const adapter = buffer.adapter as StorageInstanceData;
  try {
    const version = adapter.attribute.version;
    buffer.markDirty(0);
    buffer.markDirty(19999);
    buffer.prepare();
    expect(scatter).toHaveBeenCalledExactlyOnceWith(adapter.attribute, buffer);
    expect(adapter.attribute.version).toBe(version);
    buffer.prepare();
    expect(scatter).toHaveBeenCalledOnce();
    buffer.markAllDirty();
    buffer.prepare();
    expect(scatter).toHaveBeenCalledOnce();
    expect(adapter.attribute.version).toBe(version + 1);
    const current = adapter.attribute;
    adapter.dispose();
    expect(adapter.attribute).toBe(current);
    buffer.markDirty(0);
    buffer.markDirty(19999);
    buffer.prepare();
    expect(scatter).toHaveBeenCalledTimes(2);
  } finally { adapter.dispose(); }
});

it.each(['classic', 'fallback'] as const)('submits partial textures through the installation strategy on %s', (mode) => {
  prepare(mode);
  const uploads = mode === 'classic' ? WebGLTextureUploads.prototype : FallbackTextureUploads.prototype;
  const upload = vi.spyOn(uploads, 'uploadRange').mockReturnValue(true);
  const buffer = new InstanceBuffer(4, 36864);
  buffer.partialUpdate = true;
  const adapter = buffer.adapter as TextureInstanceData;
  try {
    const texture = adapter.texture;
    buffer.prepare();
    expect(upload).not.toHaveBeenCalled();
    buffer.markDirty(1);
    expect(buffer.changes.listsAll()).toBe(true);
    buffer.prepare();
    expect(upload).toHaveBeenCalledExactlyOnceWith(texture, 1, 2);
    const version = texture.version;
    buffer.prepare();
    expect(upload).toHaveBeenCalledOnce();
    upload.mockReturnValueOnce(false);
    buffer.markDirty(0);
    buffer.prepare();
    expect(texture.version).toBe(version + 1);
    buffer.increaseCapacity(40000);
    expect(adapter.texture).not.toBe(texture);
    buffer.markDirty(39999);
    expect(buffer.changes.listsAll()).toBe(true);
    buffer.prepare();
    expect(upload).toHaveBeenCalledTimes(3);
    expect(upload).toHaveBeenLastCalledWith(adapter.texture, 39999, 40000);
  } finally { adapter.dispose(); }
});

it('uploads the whole texture when a scatter finds no classic GPU texture', () => {
  prepare('classic');
  const buffer = new InstanceBuffer(4, 40000);
  buffer.partialUpdate = true;
  const adapter = buffer.adapter as TextureInstanceData;
  try {
    const version = adapter.texture.version;
    buffer.markDirty(0);
    buffer.markDirty(39999);
    expect(buffer.changes.isScatterCheaper()).toBe(true);
    buffer.prepare();
    expect(adapter.texture.version).toBe(version + 1);
  } finally { adapter.dispose(); }
});

it.each(['classic', 'fallback'] as const)('rejects partial texture submissions after uninstall on %s', (mode) => {
  prepare(mode);
  const buffer = new InstanceBuffer(4, 36864);
  buffer.partialUpdate = true;
  const adapter = buffer.adapter as TextureInstanceData;
  buffer.prepare();
  uninstallInstancedRenderer();
  buffer.markDirty(0);
  expect(() => {
    buffer.prepare();
  }).toThrow('uninstalled');
  expect(listedIds(buffer)).toEqual([0]);
  expect(() => {
    buffer.prepare();
  }).toThrow('uninstalled');
  adapter.dispose();
});
