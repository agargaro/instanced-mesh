import { expect, it } from 'vitest';
import { Mesh, OrthographicCamera, PlaneGeometry, Scene } from 'three';
import { MeshBasicNodeMaterial, WebGPURenderer } from 'three/webgpu';
import { storage, uint, vec3 } from 'three/tsl';
import { prepareInstancedRenderer, uninstallInstancedRenderer } from '../../src/install/Installation.js';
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
