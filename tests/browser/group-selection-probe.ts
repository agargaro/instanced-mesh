import { Mesh, MeshBasicMaterial, OrthographicCamera, PlaneGeometry, Scene, WebGLRenderTarget } from 'three';
import { WebGLBackend, WebGPUBackend, WebGPURenderer } from 'three/webgpu';
import { InstancedMesh2, prepareInstancedRenderer, uninstallInstancedRenderer } from '../../src/index.js';

export interface GroupSelectionFrame {
  /** Selections run by the frame (three group draws per render). */
  selections: number;
  /** `onFrustumEnter` calls made by the frame. */
  callbacks: number;
  /** Draw-index buffer revisions made by the frame. */
  indexRevisions: number;
  /** Selected IDs left in the CPU buffer after the render. */
  selection: number[];
  /** Pixels that differ from the equivalent scene of ordinary meshes. */
  mismatchedPixels: number;
}

export interface GroupSelectionResult {
  /** Backend actually used after initialization. */
  backend: 'webgpu' | 'fallback' | 'unknown';
  /**
   * 0: compilation and first render. 1: unchanged. 2: camera moved. 3: ID 1 hidden. 4: callback skipping ID 2.
   * 5: callback skipping ID 3 instead, camera unchanged. 6: unchanged with the callback. 7: callback removed. 8: unchanged.
   */
  frames: GroupSelectionFrame[];
}

const WIDTH = 64;
const HEIGHT = 32;
/** Bounding spheres (radius 0.21) inside x in [-1, 1]: IDs 0 to 2; inside [-0.4, 1.6] once the camera moves: IDs 1 to 3. */
const INSTANCE_X = [-0.7, 0, 0.6, 1.6];

function shaderError(): never {
  throw new Error('Group selection shader compilation failed');
}

/** Three cells in three groups; the outer cells share a material, so their draws share one render object. */
function groupedGeometry(): PlaneGeometry {
  const geometry = new PlaneGeometry(0.3, 0.3, 3, 1);
  geometry.addGroup(0, 6, 0);
  geometry.addGroup(6, 6, 1);
  geometry.addGroup(12, 6, 0);
  return geometry;
}

/**
 * Renders an InstancedMesh2 whose geometry has three groups and compares every frame with ordinary meshes. Records how many
 * selections and `onFrustumEnter` calls each frame makes: the draws of one render share one selection.
 */
export async function groupSelectionProbe(forceWebGL: boolean): Promise<GroupSelectionResult> {
  const renderer = new WebGPURenderer({ antialias: false, forceWebGL });
  renderer.debug.onShaderError = shaderError;
  const geometry = groupedGeometry();
  const materials = [new MeshBasicMaterial({ color: 0xff0000 }), new MeshBasicMaterial({ color: 0x00ff00 })];
  const target = new WebGLRenderTarget(WIDTH, HEIGHT);
  const camera = new OrthographicCamera(-1, 1, 0.5, -0.5, 0.1, 10);
  camera.position.z = 2;
  let mesh: InstancedMesh2 | undefined;
  try {
    if (renderer instanceof WebGPURenderer) await renderer.init();
    prepareInstancedRenderer(renderer);
    const backend = renderer.backend instanceof WebGPUBackend ? 'webgpu' : renderer.backend instanceof WebGLBackend ? 'fallback' : 'unknown';
    renderer.setSize(WIDTH, HEIGHT);
    renderer.setClearColor(0x000000, 1);
    renderer.setRenderTarget(target);

    const instancedMesh = new InstancedMesh2(geometry, materials, { capacity: INSTANCE_X.length });
    mesh = instancedMesh;
    // Global bounds are outside this test; per-instance culling remains enabled.
    instancedMesh.frustumCulled = false;
    instancedMesh.addInstances(INSTANCE_X.length, (instance, id) => {
      instance.position.x = INSTANCE_X[id];
    });
    let selections = 0;
    let callbacks = 0;
    const performFrustumCulling = instancedMesh.performFrustumCulling;
    instancedMesh.performFrustumCulling = function (...args) {
      selections++;
      performFrustumCulling.apply(this, args);
    };
    let skipped = 2;
    const onFrustumEnter = (id: number): boolean => {
      callbacks++;
      return id !== skipped;
    };
    const scene = new Scene().add(instancedMesh);
    const ordinaries = INSTANCE_X.map((x) => {
      const ordinary = new Mesh(geometry, materials);
      ordinary.position.x = x;
      return ordinary;
    });

    async function renderFrame(drawn: number[], compile = false): Promise<GroupSelectionFrame> {
      selections = 0;
      callbacks = 0;
      const indexVersion = instancedMesh._indexBuffer.version;
      if (compile) await renderer.compileAsync(scene, camera);
      renderer.render(scene, camera);
      const frame = { selections, callbacks, indexRevisions: instancedMesh._indexBuffer.version - indexVersion };
      const selection = Array.from(instancedMesh._indexBuffer.array.subarray(0, instancedMesh.count));
      const actual = new Uint8Array(await renderer.readRenderTargetPixelsAsync(target, 0, 0, WIDTH, HEIGHT));
      const reference = new Scene();
      for (const id of drawn) reference.add(ordinaries[id]);
      renderer.render(reference, camera);
      const expected = new Uint8Array(await renderer.readRenderTargetPixelsAsync(target, 0, 0, WIDTH, HEIGHT));
      if (backend === 'fallback') {
        const gl = (renderer.backend as unknown as { gl: WebGL2RenderingContext }).gl;
        const error = gl.getError();
        if (error !== gl.NO_ERROR) throw new Error(`WebGL error: ${String(error)}`);
      }
      let mismatchedPixels = 0;
      for (let i = 0; i < actual.length; i += 4) {
        if (actual[i] !== expected[i] || actual[i + 1] !== expected[i + 1] || actual[i + 2] !== expected[i + 2] || actual[i + 3] !== expected[i + 3]) mismatchedPixels++;
      }
      return { ...frame, selection, mismatchedPixels };
    }

    const frames = [await renderFrame([0, 1, 2], true), await renderFrame([0, 1, 2])];
    camera.position.x = 0.6;
    frames.push(await renderFrame([1, 2, 3]));
    instancedMesh.setVisibilityAt(1, false);
    frames.push(await renderFrame([2, 3]));
    instancedMesh.onFrustumEnter = onFrustumEnter;
    frames.push(await renderFrame([3]));
    skipped = 3;
    frames.push(await renderFrame([2]));
    frames.push(await renderFrame([2]));
    instancedMesh.onFrustumEnter = null;
    frames.push(await renderFrame([2, 3]));
    frames.push(await renderFrame([2, 3]));
    const result: GroupSelectionResult = { backend, frames };
    console.info(`Group selection probe: ${JSON.stringify(result)}`);
    return result;
  } finally {
    mesh?._adapter.dispose();
    mesh?._matrixBuffer.adapter.dispose();
    mesh?._indexBuffer.adapter.dispose();
    uninstallInstancedRenderer();
    renderer.setRenderTarget(null);
    geometry.dispose();
    for (const material of materials) material.dispose();
    target.dispose();
    await renderer.dispose();
  }
}
