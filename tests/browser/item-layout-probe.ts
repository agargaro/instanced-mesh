import { MeshBasicMaterial, OrthographicCamera, PlaneGeometry, Scene, WebGLRenderer, WebGLRenderTarget } from 'three';
import { WebGLBackend, WebGPURenderer } from 'three/webgpu';
import { InstancedMesh2, prepareInstancedRenderer, uninstallInstancedRenderer } from '../../src/index.js';
import type { TextureInstanceData } from '../../src/renderers/adapters/buffer/TextureInstanceData.js';

const columns = 8;
const rows = 5;
const cell = 10;

export interface ItemLayoutResult {
  backend: 'webgl' | 'fallback';
  /** Matrix and color texture sizes as `width x height`, before and after the capacity grows. */
  layouts: string[];
  /** IDs whose cell does not show their color, before and after the capacity grows. */
  wrong: number[][];
}

function shaderError(): never {
  throw new Error('Item layout shader compilation failed');
}

/** 0/1 channels that differ between neighboring IDs. */
function expectedColor(id: number): number[] {
  const code = (id % 7) + 1;
  return [(code & 1) * 255, ((code >> 1) & 1) * 255, ((code >> 2) & 1) * 255];
}

function layoutOf(mesh: InstancedMesh2): string {
  const sizes = [mesh._matrixBuffer, mesh._colorBuffer];
  let layout = '';
  for (const buffer of sizes) {
    if (buffer === null) throw new Error('Missing instance buffer.');
    const image = (buffer.adapter as TextureInstanceData).texture.image;
    layout += `${layout === '' ? '' : ', '}${String(image.width)}x${String(image.height)}`;
  }
  return layout;
}

function wrongCells(pixels: Uint8Array, count: number): number[] {
  const wrong: number[] = [];
  const width = columns * cell;
  for (let id = 0; id < count; id++) {
    const x = (id % columns) * cell + cell / 2;
    const y = (rows - 1 - Math.floor(id / columns)) * cell + cell / 2;
    const offset = (y * width + x) * 4;
    const expected = expectedColor(id);
    if (pixels[offset] !== expected[0] || pixels[offset + 1] !== expected[1] || pixels[offset + 2] !== expected[2]) wrong.push(id);
  }
  return wrong;
}

/**
 * Draws 40 instances in a grid, each with its own matrix and color, so IDs at the end and at the start of texture rows are read
 * (four matrices and four colors per row at capacity 40), then grows the capacity, which changes the items per row.
 */
export async function itemLayoutProbe(backend: 'webgl' | 'fallback'): Promise<ItemLayoutResult> {
  const renderer = backend === 'webgl' ? new WebGLRenderer({ antialias: false }) : new WebGPURenderer({ forceWebGL: true, antialias: false });
  renderer.debug.onShaderError = shaderError;
  const geometry = new PlaneGeometry(0.8, 0.8);
  const material = new MeshBasicMaterial();
  const target = new WebGLRenderTarget(columns * cell, rows * cell);
  const camera = new OrthographicCamera(-columns / 2, columns / 2, rows / 2, -rows / 2, 0.1, 10);
  camera.position.z = 2;
  const count = columns * rows;
  let mesh: InstancedMesh2 | null = null;
  try {
    if (renderer instanceof WebGPURenderer) {
      await renderer.init();
      if (!(renderer.backend instanceof WebGLBackend)) throw new Error('Actual WebGL fallback required');
    }
    prepareInstancedRenderer(renderer);
    mesh = new InstancedMesh2(geometry, material, { capacity: count });
    mesh.frustumCulled = false;
    mesh.addInstances(count, (instance, id) => {
      instance.position.set((id % columns) - columns / 2 + 0.5, rows / 2 - 0.5 - Math.floor(id / columns), 0);
    });
    for (let id = 0; id < count; id++) {
      const [r, g, b] = expectedColor(id);
      mesh.setColorAt(id, (r << 16) | (g << 8) | b);
    }
    const scene = new Scene().add(mesh);
    const read = async (): Promise<Uint8Array> => {
      renderer.setRenderTarget(target);
      renderer.render(scene, camera);
      if (renderer instanceof WebGPURenderer) return new Uint8Array(await renderer.readRenderTargetPixelsAsync(target, 0, 0, columns * cell, rows * cell));
      const pixels = new Uint8Array(columns * rows * cell * cell * 4);
      renderer.readRenderTargetPixels(target, 0, 0, columns * cell, rows * cell, pixels);
      return pixels;
    };
    const layouts = [layoutOf(mesh)];
    const wrong = [wrongCells(await read(), count)];
    mesh.resizeCapacity(200);
    layouts.push(layoutOf(mesh));
    wrong.push(wrongCells(await read(), count));
    return { backend, layouts, wrong };
  } finally {
    mesh?.dispose();
    uninstallInstancedRenderer();
    renderer.setRenderTarget(null);
    geometry.dispose();
    material.dispose();
    target.dispose();
    if (renderer instanceof WebGPURenderer) await renderer.dispose();
    else {
      renderer.dispose();
      renderer.forceContextLoss();
    }
  }
}
