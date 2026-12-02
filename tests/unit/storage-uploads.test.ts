import { afterEach, describe, expect, it, vi } from 'vitest';
import { StorageBufferAttribute, WebGPUBackend } from 'three/webgpu';
import type { InstanceBuffer } from '../../src/core/InstanceBuffer.js';
import { WebGPUStorageUploads } from '../../src/renderers/webgpu/StorageUploads.js';
import type { RendererContext } from '../../src/renderers/RendererContext.js';

/** CPU stand-in of a GPU buffer: records its size and destruction, never GPU work. */
class FakeBuffer {
  public destroyed = false;
  public constructor(public readonly size: number, public readonly usage: number) {}
  public destroy(): void {
    this.destroyed = true;
  }
}

function fakeDevice() {
  const pass = { setPipeline: vi.fn(), setBindGroup: vi.fn(), dispatchWorkgroups: vi.fn(), end: vi.fn() };
  const device = {
    queue: { writeBuffer: vi.fn(), submit: vi.fn() },
    createBuffer: vi.fn((descriptor: { size: number; usage: number }) => new FakeBuffer(descriptor.size, descriptor.usage)),
    createBindGroup: vi.fn((descriptor: object) => ({ descriptor })),
    createShaderModule: vi.fn((descriptor: { code: string }) => descriptor),
    createComputePipeline: vi.fn(() => ({ getBindGroupLayout: vi.fn(() => ({})) })),
    createCommandEncoder: vi.fn(() => ({ beginComputePass: vi.fn(() => pass), finish: vi.fn(() => 'commands') }))
  };
  return { device, pass };
}

function list(count: number, itemSize = 16): InstanceBuffer {
  const changes = { count, itemSize, recordStride: itemSize + 1, records: new Float32Array(count * (itemSize + 1)), pack: vi.fn() };
  return { itemSize, array: new Float32Array(0), changes } as unknown as InstanceBuffer;
}

function fixture(device: object | null | undefined) {
  const targets = new Map<object, { buffer?: FakeBuffer }>();
  const backend = Object.assign(Object.create(WebGPUBackend.prototype) as WebGPUBackend, { device, get: (object: object) => targets.get(object) ?? {} });
  const context: RendererContext = { active: true } as RendererContext;
  const uploads = new WebGPUStorageUploads(backend, context);
  const attribute = new StorageBufferAttribute(new Float32Array(64), 1);
  const target = new FakeBuffer(256, 0);
  targets.set(attribute, { buffer: target });
  return { uploads, attribute, context, targets, target };
}

afterEach(() => {
  vi.restoreAllMocks();
});

describe('WebGPUStorageUploads', () => {
  it('returns false without a device or before three.js created the GPU buffer', () => {
    for (const device of [null, undefined]) {
      const { uploads, attribute } = fixture(device);
      expect(uploads.uploadRange(attribute, 0, 16)).toBe(false);
      expect(uploads.scatter(attribute, list(1))).toBe(false);
    }
    const { device } = fakeDevice();
    const { uploads, attribute, targets } = fixture(device);
    targets.delete(attribute);
    expect(uploads.uploadRange(attribute, 0, 16)).toBe(false);
    expect(uploads.scatter(attribute, list(1))).toBe(false);
    expect(device.createBuffer).not.toHaveBeenCalled();
    expect(device.queue.writeBuffer).not.toHaveBeenCalled();
  });

  it('writes a range of the attribute array at its byte offset in one call, without GPU passes', () => {
    const { device } = fakeDevice();
    const { uploads, attribute, target } = fixture(device);
    expect(uploads.uploadRange(attribute, 16, 48)).toBe(true);
    expect(device.queue.writeBuffer).toHaveBeenCalledExactlyOnceWith(target, 64, attribute.array, 16, 32);
    expect(device.createBuffer).not.toHaveBeenCalled();
    expect(device.queue.submit).not.toHaveBeenCalled();
  });

  it('writes the packed records and parameters and dispatches one thread per element in its own submission', () => {
    const { device, pass } = fakeDevice();
    const { uploads, attribute, target } = fixture(device);
    const buffer = list(3, 4);
    expect(uploads.scatter(attribute, buffer)).toBe(true);
    expect(buffer.changes.pack).toHaveBeenCalledExactlyOnceWith(buffer.array);
    const records = device.createBuffer.mock.results[0].value as FakeBuffer;
    expect(records.size).toBe(4096);
    expect(records.usage).toBe(0x80 | 0x8);
    expect(device.queue.writeBuffer).toHaveBeenNthCalledWith(1, records, 0, buffer.changes.records, 0, 15);
    const params = device.queue.writeBuffer.mock.calls[1][2] as Uint32Array;
    expect(Array.from(params)).toEqual([3, 4, 5, 0]);
    const entries = (device.createBindGroup.mock.calls[0][0] as { entries: { binding: number; resource: { buffer: object } }[] }).entries;
    expect(entries.map((entry) => entry.resource.buffer)).toEqual([records, target, device.queue.writeBuffer.mock.calls[1][0]]);
    expect(pass.dispatchWorkgroups).toHaveBeenCalledExactlyOnceWith(1, 1);
    expect(device.queue.submit).toHaveBeenCalledExactlyOnceWith(['commands']);
    expect((device.createShaderModule.mock.calls[0][0]).code).toContain('bitcast<u32>(records[record])');
  });

  it('splits more than 65535 workgroups over a second dimension', () => {
    const { device, pass } = fakeDevice();
    const { uploads, attribute } = fixture(device);
    expect(uploads.scatter(attribute, list(300000))).toBe(true);
    const workgroups = Math.ceil(300000 * 16 / 64);
    expect(pass.dispatchWorkgroups).toHaveBeenCalledExactlyOnceWith(65535, Math.ceil(workgroups / 65535));
  });

  it('reuses its resources, rebinds a replaced GPU buffer and grows the record buffer by powers of two', () => {
    const { device } = fakeDevice();
    const { uploads, attribute, targets } = fixture(device);
    uploads.scatter(attribute, list(10));
    uploads.scatter(attribute, list(60));
    expect(device.createBuffer).toHaveBeenCalledTimes(2);
    expect(device.createBindGroup).toHaveBeenCalledOnce();
    const replaced = new FakeBuffer(256, 0);
    targets.set(attribute, { buffer: replaced });
    uploads.scatter(attribute, list(10));
    expect(device.createBuffer).toHaveBeenCalledTimes(2);
    expect(device.createBindGroup).toHaveBeenCalledTimes(2);
    const first = device.createBuffer.mock.results[0].value as FakeBuffer;
    uploads.scatter(attribute, list(61));
    const grown = device.createBuffer.mock.results[2].value as FakeBuffer;
    expect(first.destroyed).toBe(true);
    expect(grown.size).toBe(8192);
    expect(device.createBindGroup).toHaveBeenCalledTimes(3);
    expect(device.createComputePipeline).toHaveBeenCalledOnce();
  });

  it('releases the resources of one attribute and disposes every attribute', () => {
    const { device } = fakeDevice();
    const { uploads, attribute, targets } = fixture(device);
    const other = new StorageBufferAttribute(new Float32Array(64), 1);
    targets.set(other, { buffer: new FakeBuffer(256, 0) });
    uploads.scatter(attribute, list(1));
    uploads.scatter(other, list(1));
    const created = device.createBuffer.mock.results.map((result) => result.value as FakeBuffer);
    uploads.release(attribute);
    uploads.release(attribute);
    expect(created.map((buffer) => buffer.destroyed)).toEqual([true, true, false, false]);
    uploads.dispose();
    expect(created.every((buffer) => buffer.destroyed)).toBe(true);
    uploads.scatter(attribute, list(1));
    expect(device.createComputePipeline).toHaveBeenCalledTimes(2);
  });

  it('rejects uploads after uninstall', () => {
    const { device } = fakeDevice();
    const { uploads, attribute, context } = fixture(device);
    context.active = false;
    expect(() => uploads.scatter(attribute, list(1))).toThrow('uninstalled');
    expect(() => uploads.uploadRange(attribute, 0, 16)).toThrow('uninstalled');
  });
});
