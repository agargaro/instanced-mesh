import type { StorageBufferAttribute, WebGPUBackend } from 'three/webgpu';
import type { InstanceBuffer } from '../../core/InstanceBuffer.js';
import type { RendererContext } from '../RendererContext.js';
import { assertRendererContextActive } from '../RendererContext.js';
import type { StorageUploadBackend } from '../../install/ThreeInternals.js';
import type { StorageUploadStrategy } from '../adapters/buffer/StorageInstanceData.js';

export interface ScatterTarget {
  target: GPUBuffer;
  records: GPUBuffer;
  params: GPUBuffer;
  group: GPUBindGroup;
  /** Compiled for the item size of the attribute's buffer. */
  pipeline: GPUComputePipeline;
}

const workgroupSize = 64;
const maxWorkgroups = 65535;
const minRecordBytes = 4096;
/** `GPUBufferUsage` and `GPUShaderStage` flags (WebGPU specification), not defined outside browsers. */
const copyDstUsage = 0x8;
const uniformUsage = 0x40;
const storageUsage = 0x80;
const computeStage = 0x4;

const groupLayoutDescriptor: GPUBindGroupLayoutDescriptor = {
  entries: [
    { binding: 0, visibility: computeStage, buffer: { type: 'read-only-storage' } },
    { binding: 1, visibility: computeStage, buffer: { type: 'storage' } },
    { binding: 2, visibility: computeStage, buffer: { type: 'uniform' } }
  ]
};

/** `itemSize` is a pipeline constant, so compilers turn the division into a multiplication or a shift. Records hold the ID, then the values. */
const shader = `
override itemSize: u32;
@group(0) @binding(0) var<storage, read> records: array<f32>;
@group(0) @binding(1) var<storage, read_write> data: array<f32>;
@group(0) @binding(2) var<uniform> recordCount: u32;
@compute @workgroup_size(${String(workgroupSize)})
fn main(@builtin(global_invocation_id) id: vec3<u32>, @builtin(num_workgroups) groups: vec3<u32>) {
  let thread = id.y * groups.x * ${String(workgroupSize)}u + id.x;
  if (thread >= recordCount * itemSize) { return; }
  let record = thread / itemSize;
  let element = thread - record * itemSize;
  let offset = record * (itemSize + 1u);
  data[bitcast<u32>(records[offset]) * itemSize + element] = records[offset + 1u + element];
}`;

export class WebGPUStorageUploads implements StorageUploadStrategy {
  private readonly _backend: StorageUploadBackend;
  private readonly _targets = new Map<StorageBufferAttribute, ScatterTarget>();
  private readonly _pipelines = new Map<number, GPUComputePipeline>();
  private readonly _recordCount = new Uint32Array(1);
  private _module: GPUShaderModule | null = null;
  private _groupLayout: GPUBindGroupLayout | null = null;
  private _pipelineLayout: GPUPipelineLayout | null = null;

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
    const resources = this.getTarget(device, attribute, target, changes.itemSize, elements * 4);

    device.queue.writeBuffer(resources.records, 0, changes.records, 0, elements);
    this.writeRecordCount(device, resources.params, changes.count);
    this.dispatch(device, resources, changes.count * changes.itemSize);

    return true;
  }

  public release(attribute: StorageBufferAttribute): void {
    const resources = this._targets.get(attribute);

    if (resources === undefined) return;

    resources.records.destroy();
    resources.params.destroy();
    this._targets.delete(attribute);
  }

  /** Destroys the scatter buffers of every attribute and drops the pipelines. */
  public dispose(): void {
    const attributes = Array.from(this._targets.keys());

    for (let i = 0, l = attributes.length; i < l; i++) {
      this.release(attributes[i]);
    }

    this._pipelines.clear();
    this._module = null;
    this._groupLayout = null;
    this._pipelineLayout = null;
  }

  private getDevice(): GPUDevice | null {
    assertRendererContextActive(this._context);

    return this._backend.device ?? null;
  }

  private getTarget(device: GPUDevice, attribute: StorageBufferAttribute, target: GPUBuffer, itemSize: number, bytes: number): ScatterTarget {
    let resources = this._targets.get(attribute);

    if (resources !== undefined && resources.target === target && resources.records.size >= bytes) return resources;

    const records = this.getRecords(device, bytes, resources);
    const params = resources === undefined ? device.createBuffer({ size: 16, usage: uniformUsage | copyDstUsage }) : resources.params;
    const group = this.createGroup(device, records, target, params);

    resources = { target, records, params, group, pipeline: this.getPipeline(device, itemSize) };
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
    const layout = this.getGroupLayout(device);

    const entries = [
      { binding: 0, resource: { buffer: records } },
      { binding: 1, resource: { buffer: target } },
      { binding: 2, resource: { buffer: params } }
    ];

    return device.createBindGroup({ layout, entries });
  }

  private getGroupLayout(device: GPUDevice): GPUBindGroupLayout {
    let layout = this._groupLayout;

    if (layout === null) {
      layout = device.createBindGroupLayout(groupLayoutDescriptor);
      this._groupLayout = layout;
    }

    return layout;
  }

  private getPipeline(device: GPUDevice, itemSize: number): GPUComputePipeline {
    let pipeline = this._pipelines.get(itemSize);

    if (pipeline === undefined) {
      pipeline = this.createPipeline(device, itemSize);
      this._pipelines.set(itemSize, pipeline);
    }

    return pipeline;
  }

  private createPipeline(device: GPUDevice, itemSize: number): GPUComputePipeline {
    const layout = this._pipelineLayout ??= device.createPipelineLayout({ bindGroupLayouts: [this.getGroupLayout(device)] });
    const module = this._module ??= device.createShaderModule({ code: shader });

    return device.createComputePipeline({ layout, compute: { module, entryPoint: 'main', constants: { itemSize } } });
  }

  private writeRecordCount(device: GPUDevice, params: GPUBuffer, count: number): void {
    const values = this._recordCount;

    values[0] = count;
    device.queue.writeBuffer(params, 0, values);
  }

  private dispatch(device: GPUDevice, resources: ScatterTarget, threads: number): void {
    const encoder = device.createCommandEncoder();
    const pass = encoder.beginComputePass();
    const workgroups = Math.ceil(threads / workgroupSize);
    const x = Math.min(workgroups, maxWorkgroups);

    pass.setPipeline(resources.pipeline);
    pass.setBindGroup(0, resources.group);
    pass.dispatchWorkgroups(x, Math.ceil(workgroups / x));
    pass.end();
    device.queue.submit([encoder.finish()]);
  }
}
