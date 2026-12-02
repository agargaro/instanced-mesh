import type { Camera, Object3D } from 'three';
import { OrthographicCamera, Scene, WebGLRenderer, WebGLRenderTarget } from 'three';
import { prepareInstancedRenderer, uninstallInstancedRenderer } from '../../src/index.js';

export const WIDTH = 64;
export const HEIGHT = 32;

export interface ClassicHarness {
  renderer: WebGLRenderer;
  gl: WebGL2RenderingContext;
  target: WebGLRenderTarget;
  /** Orthographic camera covering x in [-1, 1] and y in [-0.5, 0.5]: one pixel is 1 / 32 units. */
  camera: OrthographicCamera;
  /** Renders into the target, fails on WebGL errors and returns its RGBA pixels. */
  render(scene: Scene, camera?: Camera): Uint8Array;
  /** Pixels that differ between two images. */
  mismatches(actual: Uint8Array, expected: Uint8Array): number;
  /** RGBA of the pixel containing world point (x, y) of the default camera. */
  pixel(pixels: Uint8Array, x: number, y?: number): number[];
}

function shaderError(): never {
  throw new Error('Classic shader compilation failed');
}

/** Runs a scenario on a prepared classic WebGLRenderer and always releases the installation and the context. */
export async function withClassicRenderer<T>(run: (harness: ClassicHarness) => Promise<T> | T, shadows = false): Promise<T> {
  const renderer = new WebGLRenderer({ antialias: false });
  renderer.debug.onShaderError = shaderError;
  renderer.shadowMap.enabled = shadows;
  renderer.setSize(WIDTH, HEIGHT);
  renderer.setClearColor(0x000000, 1);
  const target = new WebGLRenderTarget(WIDTH, HEIGHT);
  const camera = new OrthographicCamera(-1, 1, 0.5, -0.5, 0.1, 10);
  camera.position.z = 2;
  camera.updateMatrixWorld();
  const gl = renderer.getContext() as WebGL2RenderingContext;
  const harness: ClassicHarness = {
    renderer,
    gl,
    target,
    camera,
    render(scene, view = camera) {
      renderer.setRenderTarget(target);
      renderer.render(scene, view);
      const pixels = new Uint8Array(WIDTH * HEIGHT * 4);
      renderer.readRenderTargetPixels(target, 0, 0, WIDTH, HEIGHT, pixels);
      const error = gl.getError();
      if (error !== gl.NO_ERROR) throw new Error(`WebGL error: ${String(error)}`);
      return pixels;
    },
    mismatches(actual, expected) {
      let count = 0;
      for (let i = 0; i < actual.length; i += 4) {
        if (actual[i] !== expected[i] || actual[i + 1] !== expected[i + 1] || actual[i + 2] !== expected[i + 2] || actual[i + 3] !== expected[i + 3]) count++;
      }
      return count;
    },
    pixel(pixels, x, y = 0) {
      const column = Math.floor((x + 1) * WIDTH / 2);
      const row = Math.floor((y + 0.5) * HEIGHT);
      const offset = (row * WIDTH + column) * 4;
      return Array.from(pixels.subarray(offset, offset + 4));
    }
  };
  try {
    prepareInstancedRenderer(renderer);
    return await run(harness);
  } finally {
    uninstallInstancedRenderer();
    renderer.setRenderTarget(null);
    target.dispose();
    renderer.dispose();
    renderer.forceContextLoss();
  }
}

/** A scene holding the given objects. */
export function sceneOf(...objects: Object3D[]): Scene {
  const scene = new Scene();
  if (objects.length > 0) scene.add(...objects);
  return scene;
}
