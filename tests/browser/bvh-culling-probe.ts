import { Matrix4, Mesh, MeshBasicMaterial, OrthographicCamera, PlaneGeometry, Scene, WebGLRenderer, WebGLRenderTarget } from 'three';
import { WebGLBackend, WebGPUBackend, WebGPURenderer } from 'three/webgpu';
import { InstancedMesh2, prepareInstancedRenderer, uninstallInstancedRenderer } from '../../src/index.js';
import type { TestBackend } from './render-probe.js';

interface BVHCullingStep {
  label: string;
  count: number;
  mismatchedPixels: number;
}

export interface BVHCullingResult {
  backend: TestBackend;
  steps: BVHCullingStep[];
}

function shaderError(): never {
  throw new Error('BVH culling shader compilation failed');
}

/**
 * Renders BVH-selected instances and compares each frame with an equivalent scene of ordinary meshes.
 * The instance at x = 1.15 is outside the frustum but its bounding sphere is not: only the box test of the BVH excludes it.
 */
export async function bvhCullingProbe(backend: TestBackend): Promise<BVHCullingResult> {
  const renderer = backend === 'webgl'
    ? new WebGLRenderer({ antialias: false })
    : new WebGPURenderer({ antialias: false, forceWebGL: backend === 'fallback' });
  renderer.debug.onShaderError = shaderError;
  const geometry = new PlaneGeometry(0.25, 0.25);
  const material = new MeshBasicMaterial();
  const target = new WebGLRenderTarget(64, 32);
  const camera = new OrthographicCamera(-1, 1, 0.5, -0.5, 0.1, 10);
  camera.position.z = 2;
  camera.updateMatrixWorld();
  const referenceMaterials: MeshBasicMaterial[] = [];
  const steps: BVHCullingStep[] = [];
  let mesh: InstancedMesh2 | undefined;
  async function read(): Promise<Uint8Array> {
    if (renderer instanceof WebGLRenderer) {
      const buffer = new Uint8Array(64 * 32 * 4);
      renderer.readRenderTargetPixels(target, 0, 0, 64, 32, buffer);
      const gl = renderer.getContext();
      if (gl.getError() !== gl.NO_ERROR) throw new Error('WebGL error');
      return buffer;
    }
    return await renderer.readRenderTargetPixelsAsync(target, 0, 0, 64, 32) as Uint8Array;
  }
  try {
    if (renderer instanceof WebGPURenderer) await renderer.init();
    prepareInstancedRenderer(renderer);
    if (renderer instanceof WebGPURenderer) {
      if (backend === 'webgpu' && !(renderer.backend instanceof WebGPUBackend)) throw new Error('Actual WebGPU required');
      if (backend === 'fallback' && !(renderer.backend instanceof WebGLBackend)) throw new Error('WebGL fallback required');
    }
    renderer.setSize(64, 32);
    renderer.setClearColor(0x000000, 1);
    renderer.setRenderTarget(target);
    const instanced = new InstancedMesh2(geometry, material, { capacity: 4 });
    mesh = instanced;
    instanced.frustumCulled = false;
    const colors = [0xff0000, 0x00ff00, 0x0000ff, 0xffffff];
    instanced.addInstances(4, (instance, id) => {
      instance.position.x = [-0.6, 0, 3, 1.15][id];
    });
    for (let id = 0; id < 4; id++) instanced.setColorAt(id, colors[id]);
    instanced.computeBVH({ margin: 0.05 });
    const scene = new Scene();
    scene.add(instanced);
    const matrix = new Matrix4();
    async function step(label: string, expected: Array<[number, number]>): Promise<void> {
      renderer.render(scene, camera);
      const actual = await read();
      const reference = new Scene();
      for (const [x, color] of expected) {
        const ordinaryMaterial = new MeshBasicMaterial({ color });
        referenceMaterials.push(ordinaryMaterial);
        const ordinary = new Mesh(geometry, ordinaryMaterial);
        ordinary.position.x = x;
        reference.add(ordinary);
      }
      renderer.render(reference, camera);
      const pixels = await read();
      let mismatchedPixels = 0;
      for (let i = 0; i < pixels.length; i += 4) {
        if (actual[i] !== pixels[i] || actual[i + 1] !== pixels[i + 1] || actual[i + 2] !== pixels[i + 2] || actual[i + 3] !== pixels[i + 3]) mismatchedPixels++;
      }
      steps.push({ label, count: instanced.count, mismatchedPixels });
    }
    await step('initial', [[-0.6, colors[0]], [0, colors[1]]]);
    instanced.setMatrixAt(2, matrix.makeTranslation(0.6, 0, 0));
    await step('enter', [[-0.6, colors[0]], [0, colors[1]], [0.6, colors[2]]]);
    instanced.setMatrixAt(1, matrix.makeTranslation(-3, 0, 0));
    await step('leave', [[-0.6, colors[0]], [0.6, colors[2]]]);
    instanced.disposeBVH();
    await step('linear', [[-0.6, colors[0]], [0.6, colors[2]]]);
    return { backend, steps };
  } finally {
    mesh?._adapter.dispose();
    mesh?._matrixBuffer.adapter.dispose();
    mesh?._indexBuffer.adapter.dispose();
    mesh?._colorBuffer?.adapter.dispose();
    uninstallInstancedRenderer();
    renderer.setRenderTarget(null);
    geometry.dispose();
    material.dispose();
    target.dispose();
    for (const referenceMaterial of referenceMaterials) referenceMaterial.dispose();
    await renderer.dispose();
    if (renderer instanceof WebGLRenderer) renderer.forceContextLoss();
  }
}

export const expectedBVHCullingSteps: BVHCullingStep[] = [
  { label: 'initial', count: 2, mismatchedPixels: 0 },
  { label: 'enter', count: 3, mismatchedPixels: 0 },
  { label: 'leave', count: 2, mismatchedPixels: 0 },
  { label: 'linear', count: 3, mismatchedPixels: 0 }
];
