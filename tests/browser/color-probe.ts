import type { BufferGeometry, Camera, Material, Object3D } from 'three';
import {
  AmbientLight, Color, DirectionalLight, Float32BufferAttribute, Matrix4, Mesh, MeshBasicMaterial, MeshLambertMaterial, OrthographicCamera, PerspectiveCamera, PlaneGeometry,
  Scene, WebGLRenderer, WebGLRenderTarget
} from 'three';
import { MeshBasicNodeMaterial, WebGPURenderer } from 'three/webgpu';
import { float } from 'three/tsl';
import { InstancedMesh2, prepareInstancedRenderer, uninstallInstancedRenderer } from '../../src/index.js';
import { watchRenderObjects } from '../helpers/renderObjects.js';

export type ColorBackend = 'webgl' | 'fallback' | 'webgpu';

/**
 * 'transparent': instance color and opacity times the material opacity, then one opacity rewritten. 'opaque': opaque material,
 * output alpha 1. 'alphaTest': instances below the material alpha test are discarded. 'vertexColors3'/'vertexColors4': RGB and
 * RGBA vertex colors (legacy issue 159). 'growth': opacity kept across texture rows and storage chunks, new and reused IDs
 * opaque white. 'lod': a LOD level with its own material. 'groups': a material array over two geometry groups. 'override':
 * transparent `scene.overrideMaterial`. 'shadows': transparent casters, whose shadows ignore opacity as three.js does.
 * 'sorted': overlapping sorted transparent instances. 'opacityNode' (node renderers): instance opacity times a material `opacityNode`.
 */
export type ColorScenario = 'transparent' | 'opaque' | 'alphaTest' | 'vertexColors3' | 'vertexColors4' | 'growth' | 'lod' | 'groups' | 'override' | 'shadows' | 'sorted'
  | 'opacityNode';

export interface ColorResult {
  backend: string;
  /** Pixels differing from the reference scene, per frame. */
  mismatches: number[];
  /** Non-black reference pixels, per frame. */
  coverage: number[];
  /** Programs compiled and mesh `dispose` events dispatched by opacity writes after the first frame. */
  recompiled: number;
}

const WIDTH = 64;
const HEIGHT = 64;

function shaderError(): never {
  throw new Error('Color shader compilation failed');
}

interface Harness {
  backend: string;
  renderer: WebGLRenderer | WebGPURenderer;
  render(scene: Scene, camera: Camera): Promise<Uint8Array>;
  programs(): number;
}

/** Runs a scenario on a prepared renderer and always releases the installation and the renderer. */
async function withHarness<T>(kind: ColorBackend, shadows: boolean, run: (harness: Harness) => Promise<T>): Promise<T> {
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
    return await run({
      backend,
      renderer,
      async render(scene, camera) {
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
      },
      programs() {
        return classic ? (renderer as WebGLRenderer).info.programs?.length ?? 0 : (renderer as WebGPURenderer).info.memory.programs;
      }
    });
  } finally {
    uninstallInstancedRenderer();
    renderer.setRenderTarget(null);
    target.dispose();
    await renderer.dispose();
    if (kind === 'webgl') (renderer as WebGLRenderer).forceContextLoss();
  }
}

type ColoredMaterial = MeshBasicMaterial | MeshLambertMaterial;
type Disposable = BufferGeometry | Material | DirectionalLight;

class Resources {
  private readonly _items: Disposable[] = [];
  private readonly _meshes: InstancedMesh2[] = [];

  public add<T extends Disposable>(item: T): T {
    this._items.push(item);
    return item;
  }

  public mesh(mesh: InstancedMesh2): InstancedMesh2 {
    this._meshes.push(mesh);
    return mesh;
  }

  public dispose(): void {
    for (const mesh of this._meshes) {
      for (const object of mesh.LODInfo?.objects ?? [mesh]) {
        object._adapter.dispose();
        object._indexBuffer.adapter.dispose();
      }
      mesh._matrixBuffer.adapter.dispose();
      mesh._colorBuffer?.adapter.dispose();
    }
    for (const item of this._items) item.dispose();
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

function sceneOf(objects: Object3D[]): Scene {
  const scene = new Scene();
  scene.add(...objects);
  return scene;
}

function camera2D(): OrthographicCamera {
  const camera = new OrthographicCamera(-2, 2, 2, -2, 0.1, 20);
  camera.position.z = 5;
  camera.updateProjectionMatrix();
  camera.updateMatrixWorld();
  return camera;
}

function perspective(): PerspectiveCamera {
  const camera = new PerspectiveCamera(60, 1, 0.1, 50);
  camera.position.z = 4;
  camera.updateProjectionMatrix();
  camera.updateMatrixWorld();
  return camera;
}

/** Plane with a constant vertex color of `channels` components. */
function vertexColored(geometry: PlaneGeometry, channels: 3 | 4): PlaneGeometry {
  const count = geometry.getAttribute('position').count;
  const data = new Float32Array(count * channels);
  for (let i = 0; i < count; i++) {
    data[i * channels] = 1;
    data[i * channels + 1] = 0.5;
    data[i * channels + 2] = 1;
    if (channels === 4) data[i * 4 + 3] = 0.5;
  }
  geometry.setAttribute('color', new Float32BufferAttribute(data, channels));
  return geometry;
}

/** Instance state of the reference: color `null` keeps the material color. */
interface InstanceState {
  color: Color | null;
  opacity: number;
}

/**
 * Ordinary reference of one instance: `matrixWorld = mesh.matrixWorld · instanceMatrix`, materials cloned with the color
 * multiplied by the instance color and the opacity by the instance opacity.
 */
function reference(resources: Resources, mesh: InstancedMesh2, id: number, state: InstanceState, geometry: BufferGeometry = mesh.geometry,
  material: Material | Material[] = mesh.material): Mesh {
  const scale = (source: Material): Material => {
    const clone = resources.add(source.clone() as ColoredMaterial);
    if (state.color !== null) clone.color.multiply(state.color);
    clone.opacity *= state.opacity;
    return clone;
  };
  mesh.updateWorldMatrix(true, false);
  const ordinary = new Mesh(geometry, Array.isArray(material) ? material.map(scale) : scale(material));
  ordinary.matrixAutoUpdate = false;
  ordinary.matrix.multiplyMatrices(mesh.matrixWorld, mesh.getMatrixAt(id, new Matrix4()));
  ordinary.matrixWorld.copy(ordinary.matrix);
  ordinary.frustumCulled = false;
  ordinary.castShadow = mesh.castShadow;
  return ordinary;
}

const X = [-1.2, 0, 1.2];
const RED = new Color(0xff0000);
const GREEN = new Color(0x00ff00);

/** Instance color and opacity compared with ordinary meshes whose materials carry the same color and opacity. */
export async function colorProbe(kind: ColorBackend, scenario: ColorScenario): Promise<ColorResult> {
  return withHarness(kind, scenario === 'shadows', async (harness) => {
    const resources = new Resources();
    try {
      const result: ColorResult = { backend: harness.backend, mismatches: [], coverage: [], recompiled: 0 };
      const camera = scenario === 'lod' || scenario === 'sorted' ? perspective() : camera2D();
      const compare = async (scene: Scene, expected: Scene): Promise<void> => {
        const actual = await harness.render(scene, camera);
        const pixels = await harness.render(expected, camera);
        result.mismatches.push(mismatches(actual, pixels));
        result.coverage.push(covered(pixels));
      };
      const transparent = (color = 0xffffff, opacity = 0.8): MeshBasicMaterial => resources.add(new MeshBasicMaterial({ color, transparent: true, opacity }));

      if (scenario === 'growth') {
        const mesh = resources.mesh(new InstancedMesh2(resources.add(new PlaneGeometry(0.8, 0.8)), transparent(), { capacity: 1, maxCapacity: 600 }));
        mesh.addInstances(1, (instance) => instance.position.x = X[0]);
        mesh.setColorAt(0, RED);
        mesh.setOpacityAt(0, 0.5);
        for (const capacity of [2, 17, 65, 513]) {
          mesh.resizeCapacity(capacity);
          await compare(sceneOf([mesh]), sceneOf([reference(resources, mesh, 0, { color: RED, opacity: 0.5 })]));
        }
        mesh.addInstances(400, (instance, id) => instance.position.set(id === 1 ? X[1] : id === 400 ? X[2] : 20, 0, 0));
        mesh.setOpacityAt(1, 0.25);
        mesh.setOpacityAt(400, 0.25);
        mesh.removeInstances(1, 400);
        mesh.addInstances(2, (instance, id) => instance.position.x = id === 1 ? X[1] : X[2]);
        await compare(sceneOf([mesh]), sceneOf([
          reference(resources, mesh, 0, { color: RED, opacity: 0.5 }), reference(resources, mesh, 1, { color: null, opacity: 1 }), reference(resources, mesh, 400, { color: null, opacity: 1 })
        ]));
        return result;
      }

      if (scenario === 'lod') {
        const levelGeometry = resources.add(new PlaneGeometry(1.2, 0.6));
        const levelMaterial = transparent(0x00ff00, 0.9);
        const mesh = resources.mesh(new InstancedMesh2(resources.add(new PlaneGeometry(0.8, 0.8)), transparent(0xff0000), { capacity: 2 }));
        mesh.addInstances(2, (instance, id) => instance.position.set(id === 0 ? -0.8 : 3, 0, id === 0 ? 0 : -8));
        mesh.addLOD(levelGeometry, levelMaterial, 6);
        mesh.setOpacityAt(0, 0.5);
        mesh.setOpacityAt(1, 0.25);
        await compare(sceneOf([mesh]), sceneOf([
          reference(resources, mesh, 0, { color: null, opacity: 0.5 }), reference(resources, mesh, 1, { color: null, opacity: 0.25 }, levelGeometry, levelMaterial)
        ]));
        return result;
      }

      if (scenario === 'shadows') {
        const caster = transparent();
        const groundGeometry = resources.add(new PlaneGeometry(6, 6));
        const groundMaterial = resources.add(new MeshLambertMaterial({ color: 0xffffff }));
        const lit = (objects: Object3D[]): Scene => {
          const ground = new Mesh(groundGeometry, groundMaterial);
          ground.position.z = -1;
          ground.receiveShadow = true;
          const light = resources.add(new DirectionalLight(0xffffff, 2));
          light.position.set(1, 1, 4);
          light.castShadow = true;
          light.shadow.mapSize.set(128, 128);
          return sceneOf([...objects, ground, light, light.target, new AmbientLight(0xffffff, 0.5)]);
        };
        const mesh = resources.mesh(new InstancedMesh2(resources.add(new PlaneGeometry(0.8, 0.8)), caster, { capacity: 3 }));
        mesh.castShadow = true;
        mesh.addInstances(3, (instance, id) => instance.position.x = X[id]);
        const opacities = [0.25, 1, 0.5];
        for (let id = 0; id < 3; id++) mesh.setOpacityAt(id, opacities[id]);
        const scene = lit([mesh]);
        const expected = lit(opacities.map((opacity, id) => reference(resources, mesh, id, { color: null, opacity })));
        await compare(scene, expected);
        return result;
      }

      if (scenario === 'opacityNode') {
        const nodeMaterial = (opacity: number): MeshBasicNodeMaterial => {
          const created = resources.add(new MeshBasicNodeMaterial({ color: 0xffffff, transparent: true, opacity: 0.25 }));
          created.opacityNode = float(opacity);
          return created;
        };
        const mesh = resources.mesh(new InstancedMesh2(resources.add(new PlaneGeometry(0.8, 0.8)), nodeMaterial(0.5), { capacity: 2 }));
        mesh.addInstances(2, (instance, id) => instance.position.x = X[id]);
        mesh.setOpacityAt(0, 0.5);
        const references = [0.25, 0.5].map((opacity, id) => reference(resources, mesh, id, { color: null, opacity: 1 }, mesh.geometry, nodeMaterial(opacity)));
        await compare(sceneOf([mesh]), sceneOf(references));
        return result;
      }

      if (scenario === 'sorted') {
        const mesh = resources.mesh(new InstancedMesh2(resources.add(new PlaneGeometry(1.5, 1.5)), transparent(0xffffff, 1), { capacity: 3 }));
        mesh.sortObjects = true;
        const depths = [0, -1, 0.8];
        const offsets = [0, 0.3, -0.3];
        mesh.addInstances(3, (instance, id) => instance.position.set(offsets[id], offsets[id], depths[id]));
        const states: InstanceState[] = [{ color: RED, opacity: 0.5 }, { color: GREEN, opacity: 0.75 }, { color: new Color(0x0000ff), opacity: 0.25 }];
        for (let id = 0; id < 3; id++) {
          mesh.setColorAt(id, states[id].color ?? RED);
          mesh.setOpacityAt(id, states[id].opacity);
        }
        await compare(sceneOf([mesh]), sceneOf(states.map((state, id) => reference(resources, mesh, id, state))));
        return result;
      }

      let geometry = resources.add(new PlaneGeometry(0.8, 0.8, 2, 1));
      let material: Material | Material[] = transparent();
      if (scenario === 'opaque') material = resources.add(new MeshBasicMaterial({ color: 0xffffff }));
      if (scenario === 'alphaTest') material = resources.add(new MeshBasicMaterial({ color: 0xffffff, alphaTest: 0.5 }));
      if (scenario === 'vertexColors3' || scenario === 'vertexColors4') {
        geometry = vertexColored(geometry, scenario === 'vertexColors3' ? 3 : 4);
        (material as MeshBasicMaterial).vertexColors = true;
      }
      if (scenario === 'groups') {
        geometry.addGroup(0, 6, 0);
        geometry.addGroup(6, 6, 1);
        material = [transparent(0xff0000, 0.5), transparent(0x00ff00, 0.8)];
      }
      const mesh = resources.mesh(new InstancedMesh2(geometry, material, { capacity: 3 }));
      mesh.addInstances(3, (instance, id) => instance.position.x = X[id]);
      const states: InstanceState[] = scenario === 'alphaTest'
        ? [{ color: null, opacity: 0.25 }, { color: RED, opacity: 0.75 }, { color: null, opacity: 0.5 }]
        : [{ color: RED, opacity: 0.5 }, { color: null, opacity: 0.25 }, { color: GREEN, opacity: 1 }];
      for (let id = 0; id < 3; id++) {
        const color = states[id].color;
        if (color !== null) mesh.setColorAt(id, color);
        mesh.setOpacityAt(id, states[id].opacity);
      }
      const scene = sceneOf([mesh]);
      if (scenario === 'override') scene.overrideMaterial = transparent(0xffff00, 0.6);
      const expected = (): Scene => sceneOf(states.map((state, id) => reference(resources, mesh, id, state, geometry, scenario === 'override' ? scene.overrideMaterial ?? material : material)));
      await compare(scene, expected());

      if (scenario === 'transparent') {
        const disposed = watchRenderObjects(mesh);
        const programs = harness.programs();
        mesh.setOpacityAt(0, 0.75);
        states[0].opacity = 0.75;
        mesh.setColorAt(1, GREEN);
        states[1].color = GREEN;
        await compare(scene, expected());
        result.recompiled = disposed() + harness.programs() - programs;
      }
      return result;
    } finally {
      resources.dispose();
    }
  });
}
