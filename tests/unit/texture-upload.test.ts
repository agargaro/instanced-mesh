import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { int } from 'three/tsl';
import { InstanceBuffer } from '../../src/core/InstanceBuffer.js';
import { TextureInstanceData } from '../../src/renderers/adapters/buffer/TextureInstanceData.js';
import { prepareBufferContext } from '../helpers/prepareBufferContext.js';
import { getRendererContext } from '../../src/install/ActiveInstallation.js';
import { uninstallInstancedRenderer } from '../../src/install/Installation.js';
import { listedIds } from '../helpers/changeList.js';

beforeEach(prepareBufferContext);
afterEach(() => {
  vi.restoreAllMocks();
  uninstallInstancedRenderer();
});

function fixture() {
  const uploadRange = vi.fn().mockReturnValue(true);
  const scatter = vi.fn().mockReturnValue(true);
  vi.spyOn(getRendererContext(), 'createDataAdapter').mockImplementationOnce((buffer) => new TextureInstanceData(buffer, { uploadRange, scatter, release: vi.fn(), dispose: vi.fn() }));
  const buffer = new InstanceBuffer(16, 16384);
  buffer.partialUpdate = true;
  const adapter = buffer.adapter as TextureInstanceData;
  const texture = adapter.texture;
  return { buffer, adapter, texture, uploadRange, scatter };
}

it('creates the texture on allocation with a full upload and no partial submission', () => {
  const { buffer, adapter, texture, uploadRange, scatter } = fixture();
  expect(texture.image.data).toBe(buffer.array);
  expect([texture.image.width, texture.image.height]).toEqual([256, 256]);
  expect(buffer.changes.recordStride).toBe(20);
  expect(texture.version).toBe(1);
  buffer.prepare();
  expect(uploadRange).not.toHaveBeenCalled();
  expect(scatter).not.toHaveBeenCalled();
  expect(texture.version).toBe(1);
  adapter.dispose();
});

it('submits the changes since the last preparation in texels and skips unchanged preparation', () => {
  const { buffer, adapter, texture, uploadRange, scatter } = fixture();
  buffer.markDirty(16);
  buffer.prepare();
  expect(uploadRange).toHaveBeenCalledExactlyOnceWith(texture, 64, 68);
  expect(texture.version).toBe(1);
  buffer.prepare();
  expect(uploadRange).toHaveBeenCalledOnce();
  buffer.markDirty(0);
  expect(listedIds(buffer)).toEqual([0]);
  buffer.prepare();
  expect(uploadRange).toHaveBeenLastCalledWith(texture, 0, 4);
  buffer.markDirty(0);
  buffer.markDirty(16000);
  buffer.prepare();
  expect(scatter).toHaveBeenCalledExactlyOnceWith(texture, buffer);
  adapter.dispose();
});

it('requests a full update if the backend resource is missing', () => {
  const { buffer, adapter, texture, uploadRange, scatter } = fixture();
  uploadRange.mockReturnValue(false);
  scatter.mockReturnValue(false);
  buffer.markDirty(0);
  const version = texture.version;
  buffer.prepare();
  expect(texture.version).toBe(version + 1);
  buffer.prepare();
  expect(texture.version).toBe(version + 1);
  buffer.markDirty(0);
  buffer.markDirty(16000);
  buffer.prepare();
  expect(texture.version).toBe(version + 2);
  adapter.dispose();
});

it('submits every texel after marking the whole buffer dirty', () => {
  const { buffer, adapter, texture, uploadRange } = fixture();
  buffer.markAllDirty();
  buffer.prepare();
  expect(uploadRange).toHaveBeenCalledExactlyOnceWith(texture, 0, 256 * 256);
  expect(texture.version).toBe(1);
  adapter.dispose();
});

it('keeps edits made during a submission pending with the submitted ones', () => {
  const { buffer, adapter, texture, uploadRange, scatter } = fixture();
  uploadRange.mockImplementationOnce(() => {
    buffer.markDirty(16000);
    return true;
  });
  buffer.markDirty(0);
  const submitted = buffer.version;
  buffer.prepare();
  expect(buffer.version).toBe(submitted + 1);
  expect(buffer.changes.listsAll()).toBe(true);
  expect(listedIds(buffer)).toEqual([0, 16000]);
  buffer.prepare();
  expect(scatter).toHaveBeenCalledExactlyOnceWith(texture, buffer);
  buffer.prepare();
  expect(uploadRange).toHaveBeenCalledOnce();
  expect(scatter).toHaveBeenCalledOnce();
  adapter.dispose();
});

it('retries the same changes when a submission throws', () => {
  const { buffer, adapter, texture, uploadRange } = fixture();
  uploadRange.mockImplementationOnce(() => {
    throw new Error('upload failed');
  });
  buffer.markDirty(0);
  expect(() => {
    buffer.prepare();
  }).toThrow('upload failed');
  expect(listedIds(buffer)).toEqual([0]);
  buffer.prepare();
  expect(uploadRange).toHaveBeenCalledTimes(2);
  expect(uploadRange).toHaveBeenLastCalledWith(texture, 0, 4);
  buffer.prepare();
  expect(uploadRange).toHaveBeenCalledTimes(2);
  adapter.dispose();
});

it('replaces the texture on resize and keeps the shader node pointed at it', () => {
  const { buffer, adapter, texture, uploadRange } = fixture();
  const disposed = vi.fn();
  texture.addEventListener('dispose', disposed);
  buffer.markDirty(3);
  buffer.increaseCapacity(32768);
  expect(disposed).toHaveBeenCalledOnce();
  expect(adapter.texture).not.toBe(texture);
  expect(adapter.texture.image.data).toBe(buffer.array);
  expect([adapter.texture.image.width, adapter.texture.image.height]).toEqual([256, 512]);
  expect(buffer.uploadedVersion).toBe(buffer.version);
  buffer.prepare();
  expect(uploadRange).not.toHaveBeenCalled();
  adapter.dispose();
});

it('lays out a power of two of items per row within the texture limit and keeps the shift uniform current', () => {
  const uploads = { uploadRange: vi.fn().mockReturnValue(true), scatter: vi.fn().mockReturnValue(true), release: vi.fn(), dispose: vi.fn() };
  vi.spyOn(getRendererContext(), 'createDataAdapter').mockImplementationOnce((buffer) => new TextureInstanceData(buffer, uploads, 8));
  const buffer = new InstanceBuffer(4, 40);
  const adapter = buffer.adapter as TextureInstanceData;
  const layout = (): number[] => [adapter.texture.image.width, adapter.texture.image.height, adapter.itemShift];
  const row = adapter.createItemReader(int(5)).row(0);
  const shifts = new Set<unknown>();
  row.traverse((child) => {
    const value = Reflect.get(child, 'value') as unknown;
    if (Reflect.get(child, 'isUniformNode') === true && typeof value === 'number') shifts.add(child);
  });
  expect(shifts.size).toBe(1);
  const shift = [...shifts][0] as { value: number };
  // Four items per row would need ten rows: rows of eight items fit the limit.
  expect(layout()).toEqual([8, 5, 3]);
  expect(shift.value).toBe(3);
  buffer.decreaseCapacity(3);
  expect(layout()).toEqual([2, 2, 1]);
  expect(shift.value).toBe(1);
  buffer.increaseCapacity(64);
  expect(layout()).toEqual([8, 8, 3]);
  const texture = adapter.texture;
  expect(() => buffer.increaseCapacity(65)).toThrow(RangeError);
  expect(adapter.texture).toBe(texture);
  expect(shift.value).toBe(3);
  adapter.dispose();
});
