import { Quaternion, Vector3 } from 'three';
import type { BufferGeometry, Camera, Mesh, Material, OrthographicCamera, PerspectiveCamera, Scene, Texture, WebGLRenderer } from 'three';
import type { Node, WebGPURenderer } from 'three/webgpu';
import * as library from './library.js';
import type { InstancedMesh2 } from './library.js';

export type Renderer = WebGLRenderer | WebGPURenderer;

/** The library loaded by this page, with the few entry points whose names differ between the legacy and new versions. */
export interface Library {
  legacy: boolean;
  /** Prepares the renderer before meshes are created (new library); no-op for the legacy one. */
  prepare(renderer: Renderer): Promise<void>;
  uninstall(): Promise<void>;
  /** Legacy `createRadixSort`, `null` in the new library (sorting is built in). */
  createRadixSort: ((mesh: InstancedMesh2) => unknown) | null;
  /** `createInstancedMesh2From` (legacy, and new since its Conversion feature). */
  createFrom: ((mesh: Mesh) => InstancedMesh2) | null;
  /** TSL read of a per-instance uniform (new library), `null` in the legacy one. */
  instancedUniform: ((name: string, type: 'vec2') => Node<'vec2'>) | null;
}

function libraryExport(name: string): unknown {
  return Reflect.get(library, name);
}

export function loadLibrary(): Library {
  const radix = libraryExport('createRadixSort');
  const prepare = libraryExport('prepareInstancedRenderer');
  const uninstall = libraryExport('uninstallInstancedRenderer');
  const createFrom = libraryExport('createInstancedMesh2From');
  const instancedUniform = libraryExport('instancedUniform');
  const legacy = typeof radix === 'function';
  if (legacy === (typeof prepare === 'function')) throw new Error('Cannot identify the library under test');
  return {
    legacy,
    prepare: async (renderer) => {
      if (!legacy) await (prepare as (target: Renderer) => void | Promise<void>)(renderer);
    },
    uninstall: async () => {
      if (!legacy) await (uninstall as () => void | Promise<void>)();
    },
    createRadixSort: legacy ? radix as (mesh: InstancedMesh2) => unknown : null,
    createFrom: typeof createFrom === 'function' ? createFrom as (mesh: Mesh) => InstancedMesh2 : null,
    instancedUniform: typeof instancedUniform === 'function' ? instancedUniform as (name: string, type: 'vec2') => Node<'vec2'> : null
  };
}

export interface MeshOptions {
  capacity: number;
  entities?: boolean;
  euler?: boolean;
  distanceLOD?: boolean;
}

/** Creates an `InstancedMesh2` with options spelled for both versions (`createEntities` legacy, `createEntityArray` new). */
export function createMesh(geometry: BufferGeometry, material: Material | Material[], options: MeshOptions): InstancedMesh2 {
  const entities = options.entities ?? false;
  const params = {
    capacity: options.capacity,
    createEntityArray: entities,
    createEntities: entities,
    allowsEuler: options.euler ?? false,
    useDistanceForLOD: options.distanceLOD ?? true
  };
  return new library.InstancedMesh2(geometry, material, params);
}

/** Meshes drawing the main-pass LOD levels (`LODInfo` new, `LODinfo` legacy), or the mesh itself without LOD. */
export function levelObjects(mesh: InstancedMesh2): InstancedMesh2[] {
  const info = (mesh.LODInfo ?? Reflect.get(mesh, 'LODinfo')) as { render: { levels: readonly { object: InstancedMesh2 }[] } | null } | null | undefined;
  const levels = info?.render?.levels;
  if (levels === undefined || levels.length === 0) return [mesh];
  const objects: InstancedMesh2[] = [];
  for (let i = 0, l = levels.length; i < l; i++) objects.push(levels[i].object);
  return objects;
}

export interface SceneContext {
  lib: Library;
  renderer: Renderer;
  /** URL prefix of the legacy repository's `public/` assets. */
  assets: string;
  width: number;
  height: number;
  loadTexture(url: string): Promise<Texture>;
}

export interface BenchScene {
  scene: Scene;
  camera: PerspectiveCamera | OrthographicCamera | Camera;
  /** Per-frame update with a fixed step: `frame` from 0, `time = frame * delta`. */
  update(frame: number, time: number, delta: number): void;
  /** Per-frame values compared between configurations after `renderer.render` (drawn counts per level, raycast hits). */
  counts(): number[];
}

export interface ExampleDefinition {
  name: string;
  /** Plain three.js scene without the library. */
  reference: boolean;
  /** `full`: same workload as the legacy example; `partial`: the comparable part only (see `note`). */
  port: 'full' | 'partial';
  note: string;
  antialias: boolean;
  create(context: SceneContext): Promise<BenchScene>;
}

/** Seeded mulberry32, as `examples/shared/random.ts`. */
export class Random {
  private _state: number;

  public constructor(seed: number) {
    this._state = seed >>> 0;
  }

  public next(): number {
    let t = (this._state = (this._state + 0x6d2b79f5) >>> 0);
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  }

  public range(min: number, max: number): number {
    return min + (max - min) * this.next();
  }

  /** Uniform direction (seeded replacement of `Vector3.randomDirection`). */
  public direction(target: Vector3): Vector3 {
    const u = this.next() * 2 - 1;
    const theta = this.next() * Math.PI * 2;
    const s = Math.sqrt(1 - u * u);
    return target.set(s * Math.cos(theta), s * Math.sin(theta), u);
  }

  /** Uniform rotation (seeded replacement of `Quaternion.random`). */
  public quaternion(target: Quaternion): Quaternion {
    const theta1 = this.next() * Math.PI * 2;
    const theta2 = this.next() * Math.PI * 2;
    const x0 = this.next();
    const r1 = Math.sqrt(1 - x0);
    const r2 = Math.sqrt(x0);
    return target.set(r1 * Math.sin(theta1), r1 * Math.cos(theta1), r2 * Math.sin(theta2), r2 * Math.cos(theta2));
  }
}

export const tempVector = new Vector3();
export const tempQuaternion = new Quaternion();

/** OrbitControls `autoRotate` at its default speed (one turn in 30 s at 60 fps). */
export function autoRotateAngle(time: number): number {
  return time * Math.PI * 2 / 30;
}
