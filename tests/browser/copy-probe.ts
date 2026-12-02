import type { BufferGeometry, Camera, Material } from 'three';
import { BoxGeometry, Color, Euler, Matrix4, Mesh, MeshBasicMaterial, PerspectiveCamera, Quaternion, Scene, SphereGeometry, Vector3, WebGLRenderer, WebGLRenderTarget } from 'three';
import { WebGPURenderer } from 'three/webgpu';
import { InstancedMesh2, prepareInstancedRenderer, uninstallInstancedRenderer } from '../../src/index.js';

export type CopyBackend = 'webgl' | 'fallback' | 'webgpu';

export interface CopyResult {
  backend: string;
  /** Pixels differing from ordinary meshes holding the same instances: source and clone, the clone changed, the clone alone. */
  mismatches: number[];
  /** Non-black reference pixels, per frame. */
  coverage: number[];
}

const WIDTH = 64;
const HEIGHT = 64;
const LOD_DISTANCE = 20;
const COLORS = [0xff0000, 0x00ff00, 0x0000ff, 0xffff00].map((hex) => new Color(hex));

function shaderError(): never {
  throw new Error('Copy shader compilation failed');
}

async function withRenderer<T>(kind: CopyBackend, run: (backend: string, render: (scene: Scene, camera: Camera) => Promise<Uint8Array>) => Promise<T>): Promise<T> {
  const renderer = kind === 'webgl' ? new WebGLRenderer({ antialias: false }) : new WebGPURenderer({ antialias: false, forceWebGL: kind === 'fallback' });
  renderer.debug.onShaderError = shaderError;
  renderer.setSize(WIDTH, HEIGHT);
  renderer.setClearColor(0x000000, 1);
  const target = new WebGLRenderTarget(WIDTH, HEIGHT);
  try {
    if (renderer instanceof WebGPURenderer) await renderer.init();
    prepareInstancedRenderer(renderer);
    const classic = (renderer as unknown as { isWebGLRenderer?: boolean }).isWebGLRenderer === true;
    const backend = classic ? 'webgl' : (renderer as unknown as { backend: { isWebGPUBackend?: boolean } }).backend.isWebGPUBackend === true ? 'webgpu' : 'fallback';
    const gl = classic ? (renderer as WebGLRenderer).getContext() : backend === 'fallback' ? (renderer as unknown as { backend: { gl: WebGL2RenderingContext } }).backend.gl : null;
    return await run(backend, async (scene, camera) => {
      renderer.setRenderTarget(target);
      renderer.render(scene, camera);
      let pixels: Uint8Array;
      if (classic) {
        pixels = new Uint8Array(WIDTH * HEIGHT * 4);
        (renderer as WebGLRenderer).readRenderTargetPixels(target, 0, 0, WIDTH, HEIGHT, pixels);
      } else {
        pixels = new Uint8Array(await (renderer as WebGPURenderer).readRenderTargetPixelsAsync(target, 0, 0, WIDTH, HEIGHT));
      }
      if (gl !== null) {
        const error = gl.getError();
        if (error !== gl.NO_ERROR) throw new Error(`WebGL error: ${String(error)}`);
      }
      return pixels;
    });
  } finally {
    uninstallInstancedRenderer();
    renderer.setRenderTarget(null);
    target.dispose();
    await renderer.dispose();
    if (kind === 'webgl') (renderer as WebGLRenderer).forceContextLoss();
  }
}

function mismatches(actual: Uint8Array, expected: Uint8Array): number {
  let count = 0;
  for (let i = 0; i < actual.length; i += 4) {
    if (actual[i] !== expected[i] || actual[i + 1] !== expected[i + 1] || actual[i + 2] !== expected[i + 2] || actual[i + 3] !== expected[i + 3]) count++;
  }
  return count;
}

function covered(pixels: Uint8Array): number {
  let count = 0;
  for (let i = 0; i < pixels.length; i += 4) if (pixels[i] > 10 || pixels[i + 1] > 10 || pixels[i + 2] > 10) count++;
  return count;
}

class Resources {
  private readonly _items: Array<BufferGeometry | Material> = [];

  public add<T extends BufferGeometry | Material>(item: T): T {
    this._items.push(item);
    return item;
  }

  public dispose(): void {
    for (const item of this._items) item.dispose();
    this._items.length = 0;
  }
}

/** Rotated instances; ID 3 lies beyond the LOD distance and draws through the level. */
function matrixOf(id: number): Matrix4 {
  const positions = [[-2.4, 0.8, 0], [0, 0, 0], [0, -0.8, 0], [-1, 0, -12]];
  const [x, y, z] = positions[id];
  return new Matrix4().compose(new Vector3(x, y, z), new Quaternion().setFromEuler(new Euler(0.3, -0.2, 0.4 + id * 0.5)), new Vector3(0.8, 0.6 + id * 0.1, 0.7));
}

/** Ordinary meshes drawing what `mesh` draws: every visible active instance, with the geometry of its level and its color. */
function references(mesh: InstancedMesh2, levelGeometry: BufferGeometry, resources: Resources): Mesh[] {
  mesh.updateMatrixWorld();
  const camera = new Vector3(0, 0, 14);
  const result: Mesh[] = [];
  for (let id = 0; id < mesh._instanceIdEnd; id++) {
    if (!mesh.getActiveAt(id) || !mesh.getVisibilityAt(id)) continue;
    const matrix = mesh.getMatrixAt(id, new Matrix4()).premultiply(mesh.matrixWorld);
    const geometry = new Vector3().setFromMatrixPosition(matrix).distanceTo(camera) >= LOD_DISTANCE ? levelGeometry : mesh.geometry;
    const reference = new Mesh(geometry, resources.add(new MeshBasicMaterial({ color: mesh.getColorAt(id, new Color()) })));
    reference.matrixAutoUpdate = false;
    reference.matrix.copy(matrix);
    result.push(reference);
  }
  return result;
}

function sceneOf(...objects: Mesh[]): Scene {
  const scene = new Scene();
  for (const object of objects) scene.add(object);
  return scene;
}

/**
 * A source with sparse IDs, colors and a LOD level is cloned; the clone, moved beside it, draws its copy. Changing the clone leaves the
 * source as it was, and the clone keeps drawing after the source is disposed.
 */
export async function copyProbe(kind: CopyBackend): Promise<CopyResult> {
  return withRenderer(kind, async (backend, render) => {
    const result: CopyResult = { backend, mismatches: [], coverage: [] };
    const resources = new Resources();
    const camera = new PerspectiveCamera(45, 1, 0.1, 60);
    camera.position.z = 14;
    camera.updateMatrixWorld();
    const levelGeometry = resources.add(new SphereGeometry(0.5, 12, 8));
    const source = new InstancedMesh2(resources.add(new BoxGeometry(0.8, 0.8, 0.8)), resources.add(new MeshBasicMaterial()), { capacity: 4 });
    source.addLOD(levelGeometry, resources.add(new MeshBasicMaterial()), LOD_DISTANCE);
    source.addInstances(4);
    for (let id = 0; id < 4; id++) {
      source.setMatrixAt(id, matrixOf(id));
      source.setColorAt(id, COLORS[id]);
    }
    source.removeInstances(1);
    source.computeBoundingSphere();
    const clone = source.clone();
    clone.position.x = 3.6;
    const compare = async (meshes: InstancedMesh2[]): Promise<void> => {
      const actual = await render(sceneOf(...meshes), camera);
      const expected = await render(sceneOf(...meshes.flatMap((mesh) => references(mesh, levelGeometry, resources))), camera);
      result.mismatches.push(mismatches(actual, expected));
      result.coverage.push(covered(expected));
    };
    try {
      await compare([source, clone]);
      clone.setColorAt(0, COLORS[3]);
      clone.setMatrixAt(2, matrixOf(2).premultiply(new Matrix4().makeTranslation(0, 1.6, 0)));
      clone.setVisibilityAt(3, false);
      await compare([source, clone]);
      source.dispose();
      await compare([clone]);
    } finally {
      source.dispose();
      clone.dispose();
      resources.dispose();
    }
    return result;
  });
}
