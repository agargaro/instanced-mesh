import type { StorageBufferAttribute, WebGPUBackend } from 'three/webgpu';
import type { InstanceBuffer } from '../../core/InstanceBuffer.js';
import type { InstanceChanges } from '../../core/InstanceChanges.js';
import type { RendererContext } from '../RendererContext.js';
import { assertRendererContextActive } from '../RendererContext.js';
import type { StorageUploadBackend } from '../../install/ThreeInternals.js';
import type { StorageUploadStrategy } from '../adapters/buffer/StorageInstanceData.js';

export interface ScatterTarget {
  target: GPUBuffer;
  records: GPUBuffer;
  params: GPUBuffer;
  group: GPUBindGroup;
}

const workgroupSize = 64;
const maxWorkgroups = 65535;
const minRecordBytes = 4096;
/** `GPUBufferUsage` flags (WebGPU specification), not defined outside browsers. */
const copyDstUsage = 0x8;
const uniformUsage = 0x40;
const storageUsage = 0x80;

const shader = `
struct Params { count: u32, itemSize: u32, stride: u32, unused: u32 };
@group(0) @binding(0) var<storage, read> records: array<f32>;
@group(0) @binding(1) var<storage, read_write> data: array<f32>;
@group(0) @binding(2) var<uniform> params: Params;
@compute @workgroup_size(${String(workgroupSize)})
fn main(@builtin(global_invocation_id) id: vec3<u32>, @builtin(num_workgroups) groups: vec3<u32>) {
  let thread = id.y * groups.x * ${String(workgroupSize)}u + id.x;
  if (thread >= params.count * params.itemSize) { return; }
  let element = thread % params.itemSize;
  let record = (thread / params.itemSize) * params.stride;
  data[bitcast<u32>(records[record]) * params.itemSize + element] = records[record + 1u + element];
}`;

export class WebGPUStorageUploads implements StorageUploadStrategy {
  private readonly _backend: StorageUploadBackend;
  private readonly _targets = new Map<StorageBufferAttribute, ScatterTarget>();
  private readonly _params = new Uint32Array(4);
  private _pipeline: GPUComputePipeline | null = null;

  public constructor(backend: WebGPUBackend, private readonly _context: RendererContext) {
    this._backend = backend as unknown as StorageUploadBackend;
  }

  public uploadRange(attribute: StorageBufferAttribute, start: number, end: number): boolean {
    const device = this.getDevice();
    const target = device === null ? undefined : this._backend.get(attribute).buffer;

    if (device === null || target === undefined) return false;

    device.queue.writeBuffer(target, start * 4, attribute.array, start, end - start);

    return true;
  }

  public scatter(attribute: StorageBufferAttribute, buffer: InstanceBuffer): boolean {
    const device = this.getDevice();
    const target = device === null ? undefined : this._backend.get(attribute).buffer;

    if (device === null || target === undefined) return false;

    const changes = buffer.changes;

    changes.pack(buffer.array);

    const elements = changes.count * changes.recordStride;
    const resources = this.getTarget(device, attribute, target, elements * 4);

    device.queue.writeBuffer(resources.records, 0, changes.records, 0, elements);
    this.writeParams(device, resources.params, changes);
    this.dispatch(device, resources.group, changes.count * changes.itemSize);

    return true;
  }

  public release(attribute: StorageBufferAttribute): void {
    const resources = this._targets.get(attribute);

    if (resources === undefined) return;

    resources.records.destroy();
    resources.params.destroy();
    this._targets.delete(attribute);
  }

  /** Destroys the scatter buffers of every attribute. */
  public dispose(): void {
    const attributes = Array.from(this._targets.keys());

    for (let i = 0, l = attributes.length; i < l; i++) {
      this.release(attributes[i]);
    }

    this._pipeline = null;
  }

  private getDevice(): GPUDevice | null {
    assertRendererContextActive(this._context);

    return this._backend.device ?? null;
  }

  private getTarget(device: GPUDevice, attribute: StorageBufferAttribute, target: GPUBuffer, bytes: number): ScatterTarget {
    let resources = this._targets.get(attribute);

    if (resources !== undefined && resources.target === target && resources.records.size >= bytes) return resources;

    const records = this.getRecords(device, bytes, resources);
    const params = resources === undefined ? device.createBuffer({ size: 16, usage: uniformUsage | copyDstUsage }) : resources.params;

    resources = { target, records, params, group: this.createGroup(device, records, target, params) };
    this._targets.set(attribute, resources);

    return resources;
  }

  private getRecords(device: GPUDevice, bytes: number, previous: ScatterTarget | undefined): GPUBuffer {
    if (previous !== undefined) {
      if (previous.records.size >= bytes) return previous.records;
      previous.records.destroy();
    }

    return device.createBuffer({ size: Math.max(minRecordBytes, 2 ** Math.ceil(Math.log2(bytes))), usage: storageUsage | copyDstUsage });
  }

  private createGroup(device: GPUDevice, records: GPUBuffer, target: GPUBuffer, params: GPUBuffer): GPUBindGroup {
    const layout = this.getPipeline(device).getBindGroupLayout(0);

    const entries = [
      { binding: 0, resource: { buffer: records } },
      { binding: 1, resource: { buffer: target } },
      { binding: 2, resource: { buffer: params } }
    ];

    return device.createBindGroup({ layout, entries });
  }

  private getPipeline(device: GPUDevice): GPUComputePipeline {
    return this._pipeline ??= device.createComputePipeline({ layout: 'auto', compute: { module: device.createShaderModule({ code: shader }), entryPoint: 'main' } });
  }

  private writeParams(device: GPUDevice, params: GPUBuffer, changes: InstanceChanges): void {
    const values = this._params;

    values[0] = changes.count;
    values[1] = changes.itemSize;
    values[2] = changes.recordStride;
    device.queue.writeBuffer(params, 0, values);
  }

  private dispatch(device: GPUDevice, group: GPUBindGroup, threads: number): void {
    const encoder = device.createCommandEncoder();
    const pass = encoder.beginComputePass();
    const workgroups = Math.ceil(threads / workgroupSize);
    const x = Math.min(workgroups, maxWorkgroups);

    pass.setPipeline(this.getPipeline(device));
    pass.setBindGroup(0, group);
    pass.dispatchWorkgroups(x, Math.ceil(workgroups / x));
    pass.end();
    device.queue.submit([encoder.finish()]);
  }
}
