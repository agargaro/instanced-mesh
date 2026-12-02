import { expect, it, vi } from 'vitest';
import { FloatType, Matrix4, MeshBasicMaterial, OrthographicCamera, PlaneGeometry, Scene, WebGLRenderTarget } from 'three';
import { WebGPUBackend, WebGPURenderer } from 'three/webgpu';
import { mrt, output, velocity } from 'three/tsl';
import { InstancedMesh2 } from '../../src/core/InstancedMesh2.js';
import { prepareInstancedRenderer, uninstallInstancedRenderer } from '../../src/install/Installation.js';
import type { StorageInstanceData } from '../../src/renderers/adapters/buffer/StorageInstanceData.js';
import type { NodeInstancedMesh2Adapter } from '../../src/renderers/adapters/mesh/NodeInstancedMesh2Adapter.js';
import '../../src/features/Accessor.js';
import '../../src/features/Instances.js';
import '../../src/features/ComputeBounding.js';

/** Fixed selection isolates history from the unfinished camera-culling feature. */
function selectFirst(this: InstancedMesh2): void {
  this._indexBuffer.array[0] = 0;
  this.count = this.getActiveAt(0) ? 1 : 0;
}

it('renders shared history, same-frame reuse and first-draw initialization on actual WebGPU', async () => {
  const renderer = new WebGPURenderer({ antialias: false });
  renderer.debug.onShaderError = () => {
    throw new Error('History shader failed');
  };
  const geometry = new PlaneGeometry(0.6, 0.6);
  const material = new MeshBasicMaterial();
  const target = new WebGLRenderTarget(32, 32, { count: 2, type: FloatType });
  target.textures[0].name = 'output';
  target.textures[1].name = 'velocity';
  const camera = new OrthographicCamera(-1, 1, 1, -1, 0.1, 10);
  camera.position.z = 2;
  if (renderer instanceof WebGPURenderer) await renderer.init();
  prepareInstancedRenderer(renderer);
  expect(renderer.backend).toBeInstanceOf(WebGPUBackend);
  renderer.setSize(32, 32);
  renderer.setRenderTarget(target);
  renderer.setMRT(mrt({ output, velocity }));
  const first = new InstancedMesh2(geometry, material, { capacity: 1 });
  const second = new InstancedMesh2(geometry, material, { capacity: 1 });
  first.addInstances(1);
  second.addInstances(1);
  first.performFrustumCulling = selectFirst;
  second.performFrustumCulling = selectFirst;
  second._matrixBuffer.adapter.dispose();
  Object.defineProperty(second, '_matrixBuffer', { value: first._matrixBuffer });
  const a = first._adapter as NodeInstancedMesh2Adapter;
  const b = second._adapter as NodeInstancedMesh2Adapter;
  const scene = new Scene();
  scene.add(first, second);
  const matrix = new Matrix4();
  try {
    await renderer.compileAsync(scene, camera);
    const previous = a.getPreviousMatrix();
    expect(b.getPreviousMatrix()).toBe(previous);
    const frame = (Reflect.get(renderer, '_nodes') as { nodeFrame: { frameId: number } }).nodeFrame;
    async function draw(frameId: number) {
      frame.frameId = frameId;
      renderer.render(scene, camera);
      const pixels = await renderer.readRenderTargetPixelsAsync(target, 16, 16, 1, 1, 1) as Float32Array;
      return pixels[0];
    }
    second.visible = false;
    first.setMatrixAt(0, matrix.makeTranslation(0.1, 0, 0));
    expect(await draw(100)).toBeCloseTo(0, 4);
    first.setMatrixAt(0, matrix.makeTranslation(-0.1, 0, 0));
    first.visible = false;
    second.visible = true;
    expect(await draw(101)).toBeCloseTo(-0.2, 4);
    const native = renderer.backend as unknown as {
      device: { queue: { writeBuffer(...args: unknown[]): void } };
      get(attribute: unknown): { buffer: unknown };
    };
    const gpuHistory = native.get((previous.adapter as StorageInstanceData).attribute).buffer;
    const transfers = vi.spyOn(native.device.queue, 'writeBuffer');
    first.visible = true;
    second.visible = false;
    expect(await draw(101)).toBeCloseTo(-0.2, 4);
    expect(transfers.mock.calls.filter((call) => call[0] === gpuHistory)).toHaveLength(0);
    transfers.mockRestore();
    first.visible = false;
    second.visible = true;
    expect(await draw(102)).toBeCloseTo(0, 4);
    second.removeInstances(0);
    second.addInstances(1);
    second.setMatrixAt(0, matrix.makeTranslation(0.15, 0, 0));
    expect(await draw(102)).toBeCloseTo(0, 4);
    second.setMatrixAt(0, matrix.makeTranslation(0.2, 0, 0));
    expect(await draw(102)).toBeCloseTo(0.05, 4);
    a.dispose();
    expect(b.getPreviousMatrix()).toBe(previous);
    expect(await draw(103)).toBeCloseTo(0, 4);
    second.clearInstances();
    second.addInstances(1);
    second.setMatrixAt(0, matrix.makeTranslation(-0.15, 0, 0));
    expect(await draw(104)).toBeCloseTo(0, 4);
  } finally {
    vi.restoreAllMocks();
    a.dispose();
    b.dispose();
    first._matrixBuffer.adapter.dispose();
    first._indexBuffer.adapter.dispose();
    second._indexBuffer.adapter.dispose();
    uninstallInstancedRenderer();
    renderer.setMRT(null);
    renderer.setRenderTarget(null);
    geometry.dispose();
    material.dispose();
    target.dispose();
    await renderer.dispose();
  }
});
