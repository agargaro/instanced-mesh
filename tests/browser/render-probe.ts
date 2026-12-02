import {
  Mesh, MeshBasicMaterial, OrthographicCamera, PlaneGeometry, Scene,
  WebGLRenderer, WebGLRenderTarget
} from 'three';
import { WebGLBackend, WebGPUBackend, WebGPURenderer } from 'three/webgpu';
import { prepareInstancedRenderer, uninstallInstancedRenderer } from '../../src/index.js';

export type TestBackend = 'webgl' | 'fallback' | 'webgpu';

interface ProbeResult {
  backend: TestBackend;
  center: number[];
  corner: number[];
}

function shaderError(): never {
  throw new Error('Shader compilation failed');
}

export async function renderProbe(backend: TestBackend): Promise<ProbeResult> {
  const renderer = backend === 'webgl'
    ? new WebGLRenderer({ antialias: false })
    : new WebGPURenderer({ antialias: false, forceWebGL: backend === 'fallback' });
  const target = new WebGLRenderTarget(32, 32);
  const geometry = new PlaneGeometry(1, 1);
  const material = new MeshBasicMaterial({ color: 0xff0000 });
  const scene = new Scene();
  const camera = new OrthographicCamera(-1, 1, 1, -1, 0.1, 10);
  camera.position.z = 2;
  scene.add(new Mesh(geometry, material));
  renderer.debug.onShaderError = shaderError;
  renderer.setSize(32, 32);
  renderer.setClearColor(0x000000, 1);
  try {
    if (renderer instanceof WebGPURenderer) await renderer.init();
    prepareInstancedRenderer(renderer);
    if (renderer instanceof WebGPURenderer) {
      const actual = renderer.backend;
      if (backend === 'webgpu' && !(actual instanceof WebGPUBackend)) {
        throw new Error('Actual WebGPU is required; initialization fell back to WebGL');
      }
      if (backend === 'fallback' && !(actual instanceof WebGLBackend)) {
        throw new Error('Expected the WebGL backend of WebGPURenderer');
      }
    }
    renderer.setRenderTarget(target);
    await renderer.compileAsync(scene, camera);
    renderer.render(scene, camera);
    uninstallInstancedRenderer();
    if (renderer instanceof WebGPURenderer) await renderer.init();
    prepareInstancedRenderer(renderer);
    renderer.render(scene, camera);
    let pixels: ArrayLike<number>;
    if (renderer instanceof WebGLRenderer) {
      const buffer = new Uint8Array(32 * 32 * 4);
      renderer.readRenderTargetPixels(target, 0, 0, 32, 32, buffer);
      pixels = buffer;
      const error = renderer.getContext().getError();
      if (error !== renderer.getContext().NO_ERROR) throw new Error(`WebGL error: ${String(error)}`);
    } else {
      pixels = await renderer.readRenderTargetPixelsAsync(target, 0, 0, 32, 32);
    }
    console.info(`Renderer probe: ${backend}`);
    return {
      backend,
      center: Array.from(pixels).slice((16 * 32 + 16) * 4, (16 * 32 + 16) * 4 + 4),
      corner: Array.from(pixels).slice(0, 4)
    };
  } finally {
    uninstallInstancedRenderer();
    renderer.setRenderTarget(null);
    target.dispose();
    geometry.dispose();
    material.dispose();
    await renderer.dispose();
    if (renderer instanceof WebGLRenderer) renderer.forceContextLoss();
  }
}
