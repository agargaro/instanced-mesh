import { BoxGeometry, DirectionalLight, PerspectiveCamera, Scene, WebGLRenderTarget } from 'three';
import { context, mediumpModelViewMatrix } from 'three/tsl';
import { MeshLambertNodeMaterial, WebGLBackend, WebGPUBackend, WebGPURenderer } from 'three/webgpu';
import { InstancedMesh2, prepareInstancedRenderer, uninstallInstancedRenderer } from '../../src/index.js';

export interface ViewMatrixResult {
  backend: 'webgpu' | 'fallback';
  /** Products with `cameraViewMatrix` in the vertex shader of a lit InstancedMesh2 with the default context. */
  defaultViewProducts: number;
  /** The same with a material `contextNode` that sets `mediumpModelViewMatrix`, which must be kept. */
  materialViewProducts: number;
}

function shaderError(): never {
  throw new Error('View matrix shader compilation failed');
}

function countViewProducts(shader: string): number {
  return shader.match(/cameraViewMatrix\s*\*/g)?.length ?? 0;
}

/** Vertex shaders of a lit InstancedMesh2, with the default context and with a material context of its own. */
export async function viewMatrixProbe(backend: 'webgpu' | 'fallback'): Promise<ViewMatrixResult> {
  const renderer = new WebGPURenderer({ forceWebGL: backend === 'fallback', antialias: false });
  renderer.debug.onShaderError = shaderError;
  const geometry = new BoxGeometry();
  const materials = [new MeshLambertNodeMaterial(), new MeshLambertNodeMaterial()];
  materials[1].contextNode = context({ modelViewMatrix: mediumpModelViewMatrix });
  const target = new WebGLRenderTarget(8, 8);
  const camera = new PerspectiveCamera();
  camera.position.z = 5;
  const meshes: InstancedMesh2[] = [];
  try {
    await renderer.init();
    prepareInstancedRenderer(renderer);
    if (backend === 'webgpu' && !(renderer.backend instanceof WebGPUBackend)) throw new Error('Actual WebGPU required');
    if (backend === 'fallback' && !(renderer.backend instanceof WebGLBackend)) throw new Error('Actual WebGL fallback required');
    renderer.setRenderTarget(target);
    const reads: number[] = [];
    for (const material of materials) {
      const mesh = new InstancedMesh2(geometry, material, { capacity: 2 });
      meshes.push(mesh);
      mesh.addInstances(2, () => undefined);
      const scene = new Scene().add(mesh, new DirectionalLight());
      reads.push(countViewProducts((await renderer.debug.getShaderAsync(scene, camera, mesh)).vertexShader ?? ''));
    }
    return { backend, defaultViewProducts: reads[0], materialViewProducts: reads[1] };
  } finally {
    for (const mesh of meshes) mesh.dispose();
    uninstallInstancedRenderer();
    renderer.setRenderTarget(null);
    geometry.dispose();
    for (const material of materials) material.dispose();
    target.dispose();
    await renderer.dispose();
  }
}
