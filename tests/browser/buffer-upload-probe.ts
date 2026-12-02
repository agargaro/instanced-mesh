import { createAllocatedBuffer } from '../helpers/createAllocatedBuffer.js';
import { Mesh, MeshBasicMaterial, OrthographicCamera, PlaneGeometry, Scene, WebGLRenderer, WebGLRenderTarget } from 'three';
import { MeshBasicNodeMaterial, WebGLBackend, WebGPUBackend, WebGPURenderer } from 'three/webgpu';
import { storage, uint, vec3 } from 'three/tsl';
import type { InstanceBuffer } from '../../src/core/InstanceBuffer.js';
import { prepareInstancedRenderer, uninstallInstancedRenderer } from '../../src/install/Installation.js';
import type { TextureInstanceData } from '../../src/renderers/adapters/buffer/TextureInstanceData.js';
import type { StorageInstanceData } from '../../src/renderers/adapters/buffer/StorageInstanceData.js';
import type { InstancedMesh2 } from '../../src/core/InstancedMesh2.js';

function shaderError(): never {
  throw new Error('Shader compilation failed');
}

export async function bufferUploadProbe(backend: 'webgl' | 'fallback' | 'webgpu', lifecycle: boolean, partialUpdate: boolean): Promise<number[][]> {
  const renderer = backend === 'webgl' ? new WebGLRenderer() : new WebGPURenderer({ forceWebGL: backend === 'fallback' });
  renderer.debug.onShaderError = shaderError;
  const target = new WebGLRenderTarget(4, 4);
  const geometry = new PlaneGeometry(2, 2);
  if (lifecycle) {
    const uv = geometry.getAttribute('uv');
    for (let i = 0; i < uv.count; i++) uv.setXY(i, 0.01, 0.01);
  }
  const camera = new OrthographicCamera(-1, 1, 1, -1, 0.1, 10);
  camera.position.z = 2;
  const results: number[][] = [];
  let instanceBuffer: InstanceBuffer | undefined;
  let owner: InstancedMesh2<PlaneGeometry, MeshBasicMaterial> | undefined;
  try {
    if (renderer instanceof WebGPURenderer) await renderer.init();
    prepareInstancedRenderer(renderer);
    if (renderer instanceof WebGPURenderer) {
      if (backend === 'webgpu' && !(renderer.backend instanceof WebGPUBackend)) throw new Error('Actual WebGPU required');
      if (backend === 'fallback' && !(renderer.backend instanceof WebGLBackend)) throw new Error('WebGL fallback required');
    }
    if (lifecycle) {
      const { InstancedMesh2 } = await import('../../src/index.js');
      owner = new InstancedMesh2(geometry, new MeshBasicMaterial(), { capacity: 17, maxCapacity: 65 });
      owner.addInstances(17);
      owner.setColorAt(0, 0xff0000);
      instanceBuffer = owner._colorBuffer!;
    } else instanceBuffer = createAllocatedBuffer(4, 17);
    instanceBuffer.partialUpdate = partialUpdate;
    const capacities = [17, 17, 65];
    for (let step = 0; step < capacities.length; step++) {
      if (owner !== undefined) {
        if (step === 1) {
          owner.removeInstances(0, 8, 16);
          owner.addInstances(3);
        }
        if (step === 2) {
          owner.clearInstances();
          owner.addInstances(65);
        }
        for (let id = 0; id < capacities[step]; id++) owner.setColorAt(id, [0xff0000, 0x00ff00, 0x0000ff][step]);
      } else {
        instanceBuffer.increaseCapacity(capacities[step]);
        for (let i = 0; i < instanceBuffer.array.length; i += 4) {
          instanceBuffer.array[i] = step === 0 ? 1 : 0;
          instanceBuffer.array[i + 1] = step === 1 ? 1 : 0;
          instanceBuffer.array[i + 2] = step === 2 ? 1 : 0;
          instanceBuffer.array[i + 3] = 1;
          instanceBuffer.markDirty(i / 4);
        }
      }
      instanceBuffer.prepare();
      const material = backend === 'webgpu'
        ? new MeshBasicNodeMaterial({ colorNode: vec3(
            storage((instanceBuffer.adapter as StorageInstanceData).attribute, 'float', instanceBuffer.array.length).element(uint(0)),
            storage((instanceBuffer.adapter as StorageInstanceData).attribute, 'float', instanceBuffer.array.length).element(uint(1)),
            storage((instanceBuffer.adapter as StorageInstanceData).attribute, 'float', instanceBuffer.array.length).element(uint(2))
          ) })
        : new MeshBasicMaterial({ map: (instanceBuffer.adapter as TextureInstanceData).texture });
      const scene = new Scene();
      scene.add(new Mesh(geometry, material));
      try {
        renderer.setRenderTarget(target);
        await renderer.compileAsync(scene, camera);
        renderer.render(scene, camera);
        if (renderer instanceof WebGLRenderer) {
          const pixels = new Uint8Array(4);
          renderer.readRenderTargetPixels(target, 2, 2, 1, 1, pixels);
          if (renderer.getContext().getError() !== renderer.getContext().NO_ERROR) throw new Error('WebGL upload error');
          results.push(Array.from(pixels));
        } else {
          results.push(Array.from(await renderer.readRenderTargetPixelsAsync(target, 2, 2, 1, 1)));
        }
      } finally { material.dispose(); }
    }
    console.info(`Buffer upload backend: ${backend}, partialUpdate=${String(partialUpdate)}`);
    return results;
  } finally {
    instanceBuffer?.adapter.dispose();
    owner?._matrixBuffer.adapter.dispose();
    owner?._indexBuffer.adapter.dispose();
    owner?.material.dispose();
    uninstallInstancedRenderer();
    renderer.setRenderTarget(null);
    geometry.dispose();
    target.dispose();
    await renderer.dispose();
    if (renderer instanceof WebGLRenderer) renderer.forceContextLoss();
  }
}
