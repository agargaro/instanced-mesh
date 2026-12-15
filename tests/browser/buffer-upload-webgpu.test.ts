import { expect, it } from 'vitest';
import { Mesh, OrthographicCamera, PlaneGeometry, Scene } from 'three';
import { MeshBasicNodeMaterial, WebGPURenderer } from 'three/webgpu';
import { storage, uint, vec3 } from 'three/tsl';
import { prepareInstancedRenderer, uninstallInstancedRenderer } from '../../src/install/Installation.js';
import type { InstanceBuffer } from '../../src/core/InstanceBuffer.js';
import type { StorageInstanceData } from '../../src/renderers/adapters/buffer/StorageInstanceData.js';
import { createAllocatedBuffer } from '../helpers/createAllocatedBuffer.js';
import { bufferUploadProbe } from './buffer-upload-probe.js';

it.each([true, false])('uploads linear buffers and updates/resizes on actual WebGPU with partialUpdate %s', async (partialUpdate) => {
  expect(await bufferUploadProbe('webgpu', false, partialUpdate)).toEqual([[255, 0, 0, 255], [0, 255, 0, 255], [0, 0, 255, 255]]);
});

it.each([true, false])('uploads lifecycle colors after reuse, clear and growth on actual WebGPU with partialUpdate %s', async (partialUpdate) => {
  expect(await bufferUploadProbe('webgpu', true, partialUpdate)).toEqual([[255, 0, 0, 255], [0, 255, 0, 255], [0, 0, 255, 255]]);
});

const special = [Infinity, -Infinity, NaN, -0, 1e-40, -1e-40, 3.4028234663852886e38, 0.1, -123.5, 2 ** 24 + 2];

it('scatters listed instances bit-exactly and uploads ranges below and above the list limit on actual WebGPU', async () => {
  const renderer = new WebGPURenderer();
  const geometry = new PlaneGeometry(2, 2);
  const camera = new OrthographicCamera(-1, 1, 1, -1, 0.1, 10);
  camera.position.z = 2;
  try {
    if (renderer instanceof WebGPURenderer) await renderer.init();
    prepareInstancedRenderer(renderer);
    expect((renderer.backend as unknown as { isWebGPUBackend?: boolean }).isWebGPUBackend).toBe(true);
    const buffer = createAllocatedBuffer(16, 8192);
    const adapter = buffer.adapter as StorageInstanceData;
    const array = buffer.array;
    for (let i = 0; i < array.length; i++) array[i] = i;
    buffer.markAllDirty();
    buffer.prepare();
    const element = storage(adapter.attribute, 'float', array.length).toReadOnly();
    const material = new MeshBasicNodeMaterial({ colorNode: vec3(element.element(uint(0)), element.element(uint(1)), element.element(uint(2))) });
    const scene = new Scene();
    scene.add(new Mesh(geometry, material));
    const errors: string[] = [];
    (renderer.backend as unknown as { device: GPUDevice }).device.addEventListener('uncapturederror', (event) => errors.push(event.error.message));
    try {
      renderer.render(scene, camera);
      const device = (renderer.backend as unknown as { device: GPUDevice }).device;
      const gpuMatrix = (renderer.backend as unknown as { get(object: object): { buffer: GPUBuffer } }).get(adapter.attribute).buffer;
      const writeBuffer = device.queue.writeBuffer.bind(device.queue);
      let full = 0;
      let ranges = 0;
      let rangeElements = 0;
      let scattered = 0;
      device.queue.writeBuffer = (target: GPUBuffer, ...rest: unknown[]) => {
        if (target === gpuMatrix && rest[3] === undefined) full++;
        else if (target === gpuMatrix) {
          ranges++;
          rangeElements += rest[3] as number;
        } else if (rest[1] === buffer.changes.records) scattered++;
        (writeBuffer as (...args: unknown[]) => void)(target, ...rest);
      };
      const steps: number[][] = [[0, 4096, 8191], Array.from({ length: 1640 }, (_, i) => i * 2), [64]];
      const uploads: string[] = [];
      for (let step = 0; step < steps.length; step++) {
        const ids = steps[step];
        for (let i = 0; i < ids.length; i++) {
          const offset = ids[i] * 16;
          for (let j = 0; j < 16; j++) array[offset + j] = special[(offset + j + step) % special.length];
          buffer.markDirty(ids[i]);
        }
        full = ranges = rangeElements = scattered = 0;
        buffer.prepare();
        renderer.render(scene, camera);
        uploads.push(`${String(scattered)} scattered, ${String(ranges)} ranges of ${String(rangeElements)} elements, ${String(full)} full`);
        expect(new Uint32Array(await renderer.getArrayBufferAsync(adapter.attribute))).toEqual(new Uint32Array(array.buffer));
      }
      device.queue.writeBuffer = writeBuffer;
      expect(uploads).toEqual(['1 scattered, 0 ranges of 0 elements, 0 full', '0 scattered, 1 ranges of 52464 elements, 0 full', '0 scattered, 1 ranges of 16 elements, 0 full']);
      expect(errors).toEqual([]);
    } finally {
      material.dispose();
      adapter.dispose();
    }
  } finally {
    uninstallInstancedRenderer();
    geometry.dispose();
    await renderer.dispose();
  }
});

/** Matrices 12, colors 4, 1-float buffers, morph weights and uniform rows (multiples of 4), animation records 16, bones (multiples of 12). */
const scatterSizes = [1, 4, 8, 12, 16, 24, 52, 780];

/** Evenly spread IDs from the first to the last; in the second frame shifted by one and marked in reverse order. */
function spreadIds(capacity: number, count: number, frame: number): number[] {
  const ids = Array.from({ length: count }, (_, i) => Math.round(i * (capacity - 1) / (count - 1)));
  return frame === 0 ? ids : ids.map((id) => (id + 1) % capacity).reverse();
}

it('scatters buffers of every item size in use bit-exactly with one pipeline per size on actual WebGPU', async () => {
  const renderer = new WebGPURenderer();
  const geometry = new PlaneGeometry(2, 2);
  const camera = new OrthographicCamera(-1, 1, 1, -1, 0.1, 10);
  camera.position.z = 2;
  try {
    await renderer.init();
    prepareInstancedRenderer(renderer);
    const backend = renderer.backend as unknown as { isWebGPUBackend?: boolean; device: GPUDevice; get(object: object): { buffer: GPUBuffer } };
    expect(backend.isWebGPUBackend).toBe(true);
    const device = backend.device;
    const errors: string[] = [];
    device.addEventListener('uncapturederror', (event) => errors.push(event.error.message));
    const buffers = scatterSizes.map((itemSize) => createAllocatedBuffer(itemSize, Math.ceil(131072 / itemSize)));
    const scene = new Scene();
    const materials = buffers.map((buffer) => {
      const array = buffer.array;
      for (let i = 0; i < array.length; i++) array[i] = i;
      buffer.markAllDirty();
      buffer.prepare();
      const element = storage((buffer.adapter as StorageInstanceData).attribute, 'float', array.length).toReadOnly();
      const material = new MeshBasicNodeMaterial({ colorNode: vec3(element.element(uint(0)), 0, 0) });
      scene.add(new Mesh(geometry, material));
      return material;
    });
    try {
      renderer.render(scene, camera);
      const targets = new Set(buffers.map((buffer) => backend.get((buffer.adapter as StorageInstanceData).attribute).buffer));
      const writeBuffer = device.queue.writeBuffer.bind(device.queue);
      const createComputePipeline = device.createComputePipeline.bind(device);
      const pipelineSizes: unknown[] = [];
      let preparing: InstanceBuffer | null = null;
      let scattered = 0;
      let direct = 0;
      device.queue.writeBuffer = (target: GPUBuffer, ...rest: unknown[]) => {
        if (targets.has(target)) direct++;
        else if (rest[1] === preparing?.changes.records) scattered++;
        (writeBuffer as (...args: unknown[]) => void)(target, ...rest);
      };
      device.createComputePipeline = (descriptor: GPUComputePipelineDescriptor) => {
        pipelineSizes.push(descriptor.compute.constants?.['itemSize']);
        return createComputePipeline(descriptor);
      };
      const uploads: string[] = [];
      for (let frame = 0; frame < 2; frame++) {
        const order = frame === 0 ? buffers : buffers.slice().reverse();
        for (const buffer of order) {
          const itemSize = buffer.itemSize;
          const array = buffer.array;
          const ids = spreadIds(array.length / itemSize, Math.ceil(200 / itemSize) + 2, frame);
          for (const id of ids) {
            for (let j = 0; j < itemSize; j++) array[id * itemSize + j] = special[(id + j + frame) % special.length];
            buffer.markDirty(id);
          }
          scattered = direct = 0;
          preparing = buffer;
          buffer.prepare();
          preparing = null;
          uploads.push(`${String(itemSize)}: ${String(scattered)} scattered, ${String(direct)} direct`);
        }
        renderer.render(scene, camera);
        for (const buffer of buffers) {
          const attribute = (buffer.adapter as StorageInstanceData).attribute;
          expect(new Uint32Array(await renderer.getArrayBufferAsync(attribute)), `item size ${String(buffer.itemSize)}`).toEqual(new Uint32Array(buffer.array.buffer));
        }
      }
      device.queue.writeBuffer = writeBuffer;
      device.createComputePipeline = createComputePipeline;
      const expected = scatterSizes.map((itemSize) => `${String(itemSize)}: 1 scattered, 0 direct`);
      expect(uploads).toEqual([...expected, ...expected.slice().reverse()]);
      expect(pipelineSizes).toEqual(scatterSizes);
      expect(errors).toEqual([]);
    } finally {
      for (const material of materials) material.dispose();
      for (const buffer of buffers) buffer.adapter.dispose();
    }
  } finally {
    uninstallInstancedRenderer();
    geometry.dispose();
    await renderer.dispose();
  }
});
