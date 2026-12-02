import type { Camera, Material } from 'three';
import {
  AmbientLight, BufferGeometry, Color, DirectionalLight, Float32BufferAttribute, Mesh, MeshBasicMaterial, MeshLambertMaterial, OrthographicCamera, PlaneGeometry, Scene, Vector3,
  WebGLRenderer, WebGLRenderTarget
} from 'three';
import type { Object3D } from 'three';
import { WebGPURenderer } from 'three/webgpu';
import { InstancedMesh2, prepareInstancedRenderer, uninstallInstancedRenderer } from '../../src/index.js';

export type SortingBackend = 'webgl' | 'fallback' | 'webgpu';

/**
 * 'transparent': back-to-front blending. 'opaque': front-to-back order seen through `depthTest = false` (the last draw wins).
 * 'mixed': one geometry with an opaque and a transparent group in the same frame. 'override': transparent `scene.overrideMaterial`
 * over an opaque mesh material, transparent on classic WebGL and opaque on node renderers, as three.js draws it. 'lod': a transparent LOD level. 'toggle': `material.transparent` changed between frames.
 * 'shadows': transparent casters with shadows on, so the main pass sorts after the nested shadow passes.
 */
export type SortingScenario = 'transparent' | 'opaque' | 'mixed' | 'override' | 'lod' | 'toggle' | 'shadows';

export interface SortingResult {
  backend: string;
  /** Pixels differing from the reference scene, per rendered frame. */
  mismatches: number[];
}

const WIDTH = 64;
const HEIGHT = 32;
/** Depths in ID order: ascending order is [1, 0, 3, 2], descending [2, 3, 0, 1], both different from the ID order. */
const DEPTHS = [0, 0.5, -1, -0.5];
const COLORS = [0xff0000, 0x00ff00, 0x0000ff, 0xffff00].map((hex) => new Color(hex));

function shaderError(): never {
  throw new Error('Sorting shader compilation failed');
}

/** Renders a scenario on a prepared renderer and always releases the installation and the renderer. */
async function withRenderer<T>(kind: SortingBackend, shadows: boolean, run: (backend: string, render: (scene: Scene, camera: Camera) => Promise<Uint8Array>) => Promise<T>): Promise<T> {
  const renderer = kind === 'webgl' ? new WebGLRenderer({ antialias: false }) : new WebGPURenderer({ antialias: false, forceWebGL: kind === 'fallback' });
  renderer.debug.onShaderError = shaderError;
  renderer.shadowMap.enabled = shadows;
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

/** Quad with a constant vertex color and two triangle groups, one per material of a material array. */
function quad(color: Color): BufferGeometry {
  const geometry = new PlaneGeometry(0.5, 0.5);
  const count = geometry.getAttribute('position').count;
  const colors = new Float32Array(count * 3);
  for (let i = 0; i < count; i++) color.toArray(colors, i * 3);
  geometry.setAttribute('color', new Float32BufferAttribute(colors, 3));
  geometry.addGroup(0, 3, 0);
  geometry.addGroup(3, 3, 1);
  return geometry;
}

function position(id: number, depths: readonly number[]): Vector3 {
  return new Vector3(-0.3 + id * 0.2, 0, depths[id]);
}

function camera2D(): OrthographicCamera {
  const camera = new OrthographicCamera(-1, 1, 0.5, -0.5, 0.1, 10);
  camera.position.z = 2;
  camera.updateProjectionMatrix();
  camera.updateMatrixWorld();
  return camera;
}

function opaqueMaterial(): MeshBasicMaterial {
  return new MeshBasicMaterial({ vertexColors: true, depthTest: false, depthWrite: false });
}

function transparentMaterial(): MeshBasicMaterial {
  return new MeshBasicMaterial({ vertexColors: true, transparent: true, opacity: 0.5 });
}

/**
 * Sorted instances compared with ordinary meshes sharing the materials, which three.js sorts by depth: instance colors on a
 * white quad match vertex colors on quads of the instance color. `depths` are the instance depths in ID order.
 */
export async function sortingProbe(kind: SortingBackend, scenario: SortingScenario, depths: readonly number[] = DEPTHS): Promise<SortingResult> {
  return withRenderer(kind, scenario === 'shadows', async (backend, render) => {
    const white = quad(new Color(1, 1, 1));
    const geometries = COLORS.map(quad);
    const opaque = opaqueMaterial();
    const transparent = transparentMaterial();
    const ground = new PlaneGeometry(4, 2);
    const groundMaterial = new MeshLambertMaterial({ color: 0xffffff });
    const lodGeometry = quad(new Color(1, 1, 1));
    const meshMaterial: Material | Material[] = scenario === 'mixed' ? [opaque, transparent] : scenario === 'transparent' || scenario === 'shadows' ? transparent : opaque;
    const mesh = new InstancedMesh2(white, meshMaterial, { capacity: 4, useDistanceForLOD: false });
    const lights: DirectionalLight[] = [];
    try {
      mesh.sortObjects = true;
      mesh.castShadow = scenario === 'shadows';
      mesh.addInstances(4, (instance, id) => {
        instance.position.copy(position(id, depths));
      });
      for (let id = 0; id < 4; id++) mesh.setColorAt(id, COLORS[id]);
      if (scenario === 'lod') mesh.addLOD(lodGeometry, transparent, 10);

      const build = (objects: Object3D[]): Scene => {
        const scene = new Scene();
        scene.add(...objects);
        if (scenario === 'override' && (objects[0] === mesh || backend !== 'webgl')) scene.overrideMaterial = transparent;
        if (scenario === 'shadows') {
          const floor = new Mesh(ground, groundMaterial);
          floor.position.z = -2;
          floor.receiveShadow = true;
          const light = new DirectionalLight(0xffffff, 2);
          light.position.set(0.4, 0, 2);
          light.castShadow = true;
          light.shadow.mapSize.set(128, 128);
          const shadowCamera = light.shadow.camera;
          shadowCamera.left = -1;
          shadowCamera.right = 1;
          shadowCamera.top = 0.5;
          shadowCamera.bottom = -0.5;
          shadowCamera.updateProjectionMatrix();
          lights.push(light);
          scene.add(floor, light, light.target, new AmbientLight(0xffffff, 0.5));
        }
        return scene;
      };
      // Classic WebGL draws the override as is; node renderers give it the transparency of the object material (three.js
      // `Renderer.renderObject`), so their reference keeps the override over the opaque material.
      const referenceMaterial = scenario === 'lod' || (scenario === 'override' && backend === 'webgl') ? transparent : meshMaterial;
      const reference = build(COLORS.map((_, id) => {
        const ordinary = new Mesh(geometries[id], referenceMaterial);
        ordinary.position.copy(position(id, depths));
        ordinary.castShadow = scenario === 'shadows';
        return ordinary;
      }));
      const scene = build([mesh]);
      const camera = camera2D();

      const result: number[] = [];
      const frames = scenario === 'toggle' ? [false, true] : [false];
      for (const toggled of frames) {
        if (scenario === 'toggle') {
          opaque.transparent = toggled;
          opaque.opacity = toggled ? 0.5 : 1;
          opaque.needsUpdate = true;
        }
        const actual = await render(scene, camera);
        result.push(mismatches(actual, await render(reference, camera)));
      }
      return { backend, mismatches: result };
    } finally {
      for (const object of mesh.LODInfo?.objects ?? [mesh]) {
        object._adapter.dispose();
        object._indexBuffer.adapter.dispose();
      }
      mesh._matrixBuffer.adapter.dispose();
      mesh._colorBuffer?.adapter.dispose();
      for (const light of lights) light.dispose();
      for (const item of [white, lodGeometry, ground, ...geometries, opaque, transparent, groundMaterial]) item.dispose();
    }
  });
}
