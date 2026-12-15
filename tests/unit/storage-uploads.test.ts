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

interface Created<T> { descriptor: T }
type FakePipeline = Created<{ layout: object; compute: { module: object; constants: Record<string, number> } }>;

function fakeDevice() {
  const pass = { setPipeline: vi.fn(), setBindGroup: vi.fn(), dispatchWorkgroups: vi.fn(), end: vi.fn() };
  const device = {
    queue: { writeBuffer: vi.fn(), submit: vi.fn() },
    createBuffer: vi.fn((descriptor: { size: number; usage: number }) => new FakeBuffer(descriptor.size, descriptor.usage)),
    createBindGroup: vi.fn((descriptor: { layout: object }) => ({ descriptor })),
    createBindGroupLayout: vi.fn((descriptor: { entries: object[] }) => ({ descriptor })),
    createPipelineLayout: vi.fn((descriptor: { bindGroupLayouts: object[] }) => ({ descriptor })),
    createShaderModule: vi.fn((descriptor: { code: string }) => descriptor),
    createComputePipeline: vi.fn((descriptor: { layout: object; compute: { module: object; constants: Record<string, number> } }) => ({ descriptor })),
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

  it('writes the packed records and the record count and dispatches one thread per element in its own submission', () => {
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
    expect(Array.from(params)).toEqual([3]);
    const entries = (device.createBindGroup.mock.calls[0][0] as unknown as { entries: { binding: number; resource: { buffer: object } }[] }).entries;
    expect(entries.map((entry) => entry.resource.buffer)).toEqual([records, target, device.queue.writeBuffer.mock.calls[1][0]]);
    const pipeline = device.createComputePipeline.mock.results[0].value as FakePipeline;
    expect(pipeline.descriptor.compute.constants).toEqual({ itemSize: 4 });
    expect(pass.setPipeline).toHaveBeenCalledExactlyOnceWith(pipeline);
    expect(pass.dispatchWorkgroups).toHaveBeenCalledExactlyOnceWith(1, 1);
    expect(device.queue.submit).toHaveBeenCalledExactlyOnceWith(['commands']);
    expect((device.createShaderModule.mock.calls[0][0]).code).toContain('data[bitcast<u32>(records[offset]) * itemSize + element] = records[offset + 1u + element];');
  });

  it('divides only by the item size, a pipeline constant', () => {
    const { device } = fakeDevice();
    const { uploads, attribute } = fixture(device);
    uploads.scatter(attribute, list(1));
    const code = device.createShaderModule.mock.calls[0][0].code;
    expect(code).toContain('override itemSize: u32;');
    expect(Array.from(code.matchAll(/[/%]\s*(\w+)/g), (match) => match[1])).toEqual(['itemSize']);
  });

  it('compiles one pipeline per item size, shared by every attribute of that size, all with one bind group layout', () => {
    const { device, pass } = fakeDevice();
    const { uploads, attribute, targets } = fixture(device);
    const attributes = [attribute];
    for (let i = 0; i < 3; i++) {
      const other = new StorageBufferAttribute(new Float32Array(64), 1);
      targets.set(other, { buffer: new FakeBuffer(256, 0) });
      attributes.push(other);
    }
    const sizes = [12, 4, 12, 1];
    for (let frame = 0; frame < 2; frame++) {
      for (let i = 0; i < sizes.length; i++) uploads.scatter(attributes[i], list(2 + frame, sizes[i]));
    }
    const pipelines = device.createComputePipeline.mock.results.map((result) => result.value as FakePipeline);
    expect(pipelines.map((pipeline) => pipeline.descriptor.compute.constants)).toEqual([{ itemSize: 12 }, { itemSize: 4 }, { itemSize: 1 }]);
    const [matrices, colors, flags] = pipelines;
    expect(pass.setPipeline.mock.calls.map((call) => call[0] as unknown)).toEqual([matrices, colors, matrices, flags, matrices, colors, matrices, flags]);
    expect(device.createShaderModule).toHaveBeenCalledOnce();
    expect(device.createBindGroupLayout).toHaveBeenCalledOnce();
    expect(device.createPipelineLayout).toHaveBeenCalledOnce();
    const groupLayout = device.createBindGroupLayout.mock.results[0].value as Created<{ entries: object[] }>;
    const pipelineLayout = device.createPipelineLayout.mock.results[0].value as Created<{ bindGroupLayouts: object[] }>;
    expect(groupLayout.descriptor.entries).toEqual([
      { binding: 0, visibility: 0x4, buffer: { type: 'read-only-storage' } },
      { binding: 1, visibility: 0x4, buffer: { type: 'storage' } },
      { binding: 2, visibility: 0x4, buffer: { type: 'uniform' } }
    ]);
    expect(pipelineLayout.descriptor.bindGroupLayouts).toEqual([groupLayout]);
    expect(pipelines.every((pipeline) => pipeline.descriptor.layout === pipelineLayout)).toBe(true);
    expect(device.createBindGroup.mock.calls.map((call) => call[0].layout)).toEqual([groupLayout, groupLayout, groupLayout, groupLayout]);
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
    expect(device.createShaderModule).toHaveBeenCalledTimes(2);
    expect(device.createBindGroupLayout).toHaveBeenCalledTimes(2);
    expect(device.createPipelineLayout).toHaveBeenCalledTimes(2);
  });

  it('rejects uploads after uninstall', () => {
    const { device } = fakeDevice();
    const { uploads, attribute, context } = fixture(device);
    context.active = false;
    expect(() => uploads.scatter(attribute, list(1))).toThrow('uninstalled');
    expect(() => uploads.uploadRange(attribute, 0, 16)).toThrow('uninstalled');
  });
});
