import type { BufferGeometry, Camera, Material } from 'three';
import { mrt, output, velocity } from 'three/tsl';
import {
  AmbientLight, FloatType, DirectionalLight, DoubleSide, Mesh, MeshBasicMaterial, MeshLambertMaterial, Object3D, OrthographicCamera, PerspectiveCamera, PlaneGeometry, PointLight,
  Scene, SpotLight, Vector3, WebGLRenderer, WebGLRenderTarget
} from 'three';
import { WebGPURenderer } from 'three/webgpu';
import { InstancedMesh2, prepareInstancedRenderer, uninstallInstancedRenderer } from '../../src/index.js';
import { nextAnimationFrame } from './animation-frame.js';

export type LODBackend = 'webgl' | 'fallback' | 'webgpu';
export type ColorName = 'red' | 'green' | 'blue' | 'black' | 'other';

const WIDTH = 64;
const HEIGHT = 32;
const RED = 0xff0000;
const GREEN = 0x00ff00;
const BLUE = 0x0000ff;

interface Harness {
  backend: string;
  renderer: WebGLRenderer | WebGPURenderer;
  /** Renders into the target and returns its RGBA pixels; WebGL errors fail. */
  render(scene: Scene, camera: Camera): Promise<Uint8Array>;
}

function shaderError(): never {
  throw new Error('LOD shader compilation failed');
}

/** Runs a scenario on a prepared renderer and always releases the installation and the renderer. */
async function withHarness<T>(kind: LODBackend, shadows: boolean, run: (harness: Harness) => Promise<T>): Promise<T> {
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
    const harness: Harness = {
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
      }
    };
    return await run(harness);
  } finally {
    uninstallInstancedRenderer();
    renderer.setRenderTarget(null);
    target.dispose();
    await renderer.dispose();
    if (kind === 'webgl') (renderer as WebGLRenderer).forceContextLoss();
  }
}

/** Releases the renderer resources owned by a mesh and its LOD levels. */
function release(mesh: InstancedMesh2): void {
  for (const object of mesh.LODInfo?.objects ?? [mesh]) {
    object._adapter.dispose();
    object._indexBuffer.adapter.dispose();
  }
  mesh._matrixBuffer.adapter.dispose();
  mesh._colorBuffer?.adapter.dispose();
}

class Resources {
  private readonly _items: Array<BufferGeometry | Material | DirectionalLight | SpotLight | PointLight | WebGLRenderTarget> = [];
  private readonly _meshes: InstancedMesh2[] = [];

  public add<T extends BufferGeometry | Material | DirectionalLight | SpotLight | PointLight | WebGLRenderTarget>(item: T): T {
    this._items.push(item);
    return item;
  }

  public mesh(mesh: InstancedMesh2): InstancedMesh2 {
    this._meshes.push(mesh);
    return mesh;
  }

  public dispose(): void {
    for (const mesh of this._meshes) release(mesh);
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

/** Color of the middle row at the projection of a world point; scenes are symmetric in y, so row order does not matter. */
function colorAt(pixels: Uint8Array, camera: Camera, point: Vector3): ColorName {
  const ndc = point.clone().project(camera);
  if (ndc.x <= -1 || ndc.x >= 1 || ndc.z <= -1 || ndc.z >= 1) return 'black';
  const column = Math.floor((ndc.x + 1) * WIDTH / 2);
  const offset = ((HEIGHT / 2) * WIDTH + column) * 4;
  const r = pixels[offset], g = pixels[offset + 1], b = pixels[offset + 2];
  if (r < 20 && g < 20 && b < 20) return 'black';
  if (r > 200 && g < 50 && b < 50) return 'red';
  if (g > 200 && r < 50 && b < 50) return 'green';
  if (b > 200 && r < 50 && g < 50) return 'blue';
  return 'other';
}

function camera2D(zoom = 1): OrthographicCamera {
  const camera = new OrthographicCamera(-1, 1, 0.5, -0.5, 0.1, 10);
  camera.position.z = 2;
  camera.zoom = zoom;
  camera.updateProjectionMatrix();
  camera.updateMatrixWorld();
  return camera;
}

function ordinary(geometry: BufferGeometry, material: Material | Material[], position: Vector3, scale = 1): Mesh {
  const mesh = new Mesh(geometry, material);
  mesh.position.copy(position);
  mesh.scale.setScalar(scale);
  return mesh;
}

function sceneOf(...objects: Object3D[]): Scene {
  const scene = new Scene();
  if (objects.length > 0) scene.add(...objects);
  return scene;
}

export interface DistanceResult {
  backend: string;
  /** Colors at the instance centers, per frame. */
  frames: ColorName[][];
}

/**
 * Distance LOD with three colored levels seen through a moving perspective camera: level switches, multi-level jumps,
 * hysteresis and a hidden instance (vacated pixels).
 */
export async function distanceProbe(kind: LODBackend): Promise<DistanceResult> {
  return withHarness(kind, false, async (harness) => {
    const resources = new Resources();
    try {
      const positions = [new Vector3(-1, 0, -2), new Vector3(0, 0, -4.5), new Vector3(2.5, 0, -8)];
      const scales = [1, 2, 3];
      const mesh = resources.mesh(new InstancedMesh2(resources.add(new PlaneGeometry(0.6, 0.6)), resources.add(new MeshBasicMaterial({ color: RED })), { capacity: 3 }));
      mesh.addInstances(3, (instance, id) => {
        instance.position.copy(positions[id]);
        instance.scale.setScalar(scales[id]);
      });
      mesh.addLOD(resources.add(new PlaneGeometry(0.6, 0.6)), resources.add(new MeshBasicMaterial({ color: GREEN })), 3);
      mesh.addLOD(resources.add(new PlaneGeometry(0.6, 0.6)), resources.add(new MeshBasicMaterial({ color: BLUE })), 6);
      const scene = sceneOf(mesh);
      const camera = new PerspectiveCamera(50, WIDTH / HEIGHT, 0.1, 50);
      const frames: ColorName[][] = [];
      const frame = async (z: number): Promise<void> => {
        camera.position.z = z;
        camera.updateMatrixWorld();
        const pixels = await harness.render(scene, camera);
        frames.push(positions.map((position) => colorAt(pixels, camera, position)));
      };
      await frame(0);
      await frame(2.5);
      await frame(0);
      mesh.updateLOD(1, 3, 0.3);
      await frame(0);
      await frame(-2);
      await frame(-2.6);
      await frame(-2);
      await frame(-12);
      await frame(0);
      mesh.setVisibilityAt(0, false);
      await frame(0);
      const level = mesh.LODInfo?.objects[1];
      if (level === undefined) throw new Error('Missing LOD level');
      level.setVisibilityAt(0, true);
      await frame(0);
      return { backend: harness.backend, frames };
    } finally {
      resources.dispose();
    }
  });
}

export interface ComparisonResult {
  backend: string;
  /** Pixels differing from the equivalent scene of ordinary meshes, per frame. */
  mismatches: number[];
  /** Instance IDs drawn by each LOD object after each frame. */
  drawn: number[][][];
}

const SCREEN_X = [-0.6, 0, 0.6];
const SCREEN_SCALES = [1.2, 0.6, 0.3];

/** Levels of the screen-size scenario: size = 0.25 / sqrt(2) * scale * 2 * zoom, thresholds 0.3 and 0.15. */
function screenLevels(zoom: number, scales: number[]): number[] {
  return scales.map((scale) => {
    const size = 0.25 / Math.SQRT2 * scale * 2 * zoom;
    return size <= 0.15 ? 2 : size <= 0.3 ? 1 : 0;
  });
}

function drawnBy(mesh: InstancedMesh2): number[][] {
  return (mesh.LODInfo?.objects ?? [mesh]).map((object) => Array.from(object._indexBuffer.array.subarray(0, object.count)).sort((a, b) => a - b));
}

export type ScreenVariant = 'zoom' | 'colors' | 'growth' | 'alternating' | 'empty' | 'override' | 'groups';

/**
 * Screen-size LOD seen through an orthographic camera, compared with ordinary meshes using the expected level of each instance.
 * 'zoom': zoom changes switch levels. 'colors': instance colors created after the levels. 'growth': capacity growth after the
 * levels. 'alternating': two cameras alternate with a render of another scene in between. 'empty': everything outside the view
 * and cleared, then visible again (legacy issues 149/118). 'override': scene override material. 'groups': material arrays.
 */
export async function screenProbe(kind: LODBackend, variant: ScreenVariant): Promise<ComparisonResult> {
  return withHarness(kind, false, async (harness) => {
    const resources = new Resources();
    try {
      const grouped = variant === 'groups';
      const plane = (): PlaneGeometry => {
        const geometry = resources.add(new PlaneGeometry(0.25, 0.25, grouped ? 2 : 1, 1));
        if (grouped) {
          geometry.addGroup(0, 6, 0);
          geometry.addGroup(6, 6, 1);
        }
        return geometry;
      };
      const levelColors = variant === 'colors' ? [0xffffff, 0xffffff, 0xffffff] : [RED, GREEN, BLUE];
      const materials = levelColors.map((color) => grouped
        ? [resources.add(new MeshBasicMaterial({ color })), resources.add(new MeshBasicMaterial({ color: 0xffffff - color }))]
        : resources.add(new MeshBasicMaterial({ color })));
      const geometries = [plane(), plane(), plane()];
      const mesh = resources.mesh(new InstancedMesh2(geometries[0], materials[0], { capacity: variant === 'growth' ? 1 : 3, useDistanceForLOD: false }));
      const count = variant === 'growth' ? 1 : 3;
      mesh.addInstances(count, (instance, id) => {
        instance.position.x = SCREEN_X[id];
        instance.scale.setScalar(SCREEN_SCALES[id]);
      });
      mesh.addLOD(geometries[1], materials[1], 0.3);
      mesh.addLOD(geometries[2], materials[2], 0.15);
      const instanceColors = [RED, GREEN, BLUE];
      if (variant === 'colors') {
        for (let id = 0; id < 3; id++) mesh.setColorAt(id, instanceColors[id]);
      }
      const scene = sceneOf(mesh);
      const override = resources.add(new MeshBasicMaterial({ color: 0xffff00 }));
      if (variant === 'override') scene.overrideMaterial = override;
      const other = sceneOf(ordinary(geometries[0], materials[0], new Vector3()));

      const result: ComparisonResult = { backend: harness.backend, mismatches: [], drawn: [] };
      const frame = async (zoom: number, visible: boolean[]): Promise<void> => {
        const camera = camera2D(zoom);
        const actual = await harness.render(scene, camera);
        result.drawn.push(drawnBy(mesh));
        const levels = screenLevels(zoom, SCREEN_SCALES);
        const referenceMaterials = levels.map((level, id) => variant === 'colors'
          ? resources.add(new MeshBasicMaterial({ color: instanceColors[id] }))
          : materials[level]);
        const reference = sceneOf(...visible.flatMap((shown, id) => shown
          ? [ordinary(geometries[levels[id]], referenceMaterials[id], new Vector3(SCREEN_X[id], 0, 0), SCREEN_SCALES[id])]
          : []));
        if (variant === 'override') reference.overrideMaterial = override;
        result.mismatches.push(mismatches(actual, await harness.render(reference, camera)));
      };

      const all = [true, true, true];
      if (variant === 'growth') {
        await frame(1, [true, false, false]);
        mesh.addInstances(2, (instance, id) => {
          instance.position.x = SCREEN_X[id];
          instance.scale.setScalar(SCREEN_SCALES[id]);
        });
        await frame(1, all);
        await frame(2, all);
      } else if (variant === 'alternating') {
        for (const zoom of [1, 2, 1, 0.5, 2]) {
          await frame(zoom, all);
          await harness.render(other, camera2D(3));
        }
      } else if (variant === 'empty') {
        await frame(1, all);
        mesh.position.y = 5;
        await frame(1, [false, false, false]);
        mesh.position.y = 0;
        await frame(1, all);
        mesh.clearInstances();
        await frame(1, [false, false, false]);
        mesh.addInstances(3, (instance, id) => {
          instance.position.x = SCREEN_X[id];
          instance.scale.setScalar(SCREEN_SCALES[id]);
        });
        await frame(0.5, all);
      } else {
        await frame(1, all);
        await frame(2, all);
        await frame(0.5, all);
      }
      return result;
    } finally {
      resources.dispose();
    }
  });
}

/**
 * Two overlapping transparent instances in different levels: the far level must be drawn first, as three.js sorts ordinary
 * transparent meshes back to front.
 */
export async function transparentProbe(kind: LODBackend): Promise<ComparisonResult> {
  return withHarness(kind, false, async (harness) => {
    const resources = new Resources();
    try {
      const geometries = [resources.add(new PlaneGeometry(0.5, 0.5)), resources.add(new PlaneGeometry(0.5, 0.5))];
      const materials = [RED, BLUE].map((color) => resources.add(new MeshBasicMaterial({ color, transparent: true, opacity: 0.5 })));
      const positions = [new Vector3(-0.1, 0, 0.5), new Vector3(0.1, 0, -0.5)];
      const scales = [1, 0.25];
      const mesh = resources.mesh(new InstancedMesh2(geometries[0], materials[0], { capacity: 2, useDistanceForLOD: false }));
      mesh.addInstances(2, (instance, id) => {
        instance.position.copy(positions[id]);
        instance.scale.setScalar(scales[id]);
      });
      mesh.addLOD(geometries[1], materials[1], 0.2);
      const camera = camera2D();
      const actual = await harness.render(sceneOf(mesh), camera);
      const reference = sceneOf(ordinary(geometries[0], materials[0], positions[0], scales[0]), ordinary(geometries[1], materials[1], positions[1], scales[1]));
      return { backend: harness.backend, mismatches: [mismatches(actual, await harness.render(reference, camera))], drawn: [drawnBy(mesh)] };
    } finally {
      resources.dispose();
    }
  });
}

export type ShadowLight = 'directional' | 'spot' | 'point' | 'two';

/**
 * Screen-size shadow LOD compared with ordinary meshes: visible meshes use the owner geometry, invisible casters the expected
 * shadow level geometry. With `mainLevels`, main levels cast shadows without a shadow list. Instances lie on different cube
 * faces of the point light. Level geometries lie inside the owner geometry, whose bounds cull every level.
 */
export async function shadowProbe(kind: LODBackend, light: ShadowLight, mainLevels = false): Promise<ComparisonResult> {
  return withHarness(kind, true, async (harness) => {
    const resources = new Resources();
    try {
      const ownerGeometry = resources.add(new PlaneGeometry(0.3, 0.3));
      const smallGeometry = resources.add(new PlaneGeometry(0.1, 0.1));
      const material = resources.add(new MeshLambertMaterial({ color: 0x000000, emissive: 0xffffff, shadowSide: DoubleSide }));
      const invisible = resources.add(new MeshBasicMaterial({ colorWrite: false, depthWrite: false, shadowSide: DoubleSide }));
      const groundGeometry = resources.add(new PlaneGeometry(4, 2));
      const groundMaterial = resources.add(new MeshLambertMaterial({ color: 0xffffff }));
      const positions = [new Vector3(-0.25, 0, -0.7), new Vector3(0, 0, -0.7), new Vector3(0.25, 0, -0.7)];
      const scales = [1, 0.5, 0.5];
      const mesh = resources.mesh(new InstancedMesh2(ownerGeometry, material, { capacity: 3, useDistanceForLOD: false }));
      mesh.castShadow = true;
      mesh.addInstances(3, (instance, id) => {
        instance.position.copy(positions[id]);
        instance.scale.setScalar(scales[id]);
      });
      const threshold = 0.3;
      if (mainLevels) {
        mesh.addLOD(smallGeometry, material, threshold);
      } else {
        mesh.addShadowLOD(smallGeometry);
        mesh.addShadowLOD(ownerGeometry, threshold);
      }
      const casterGeometries = scales.map((scale) => (0.3 / Math.SQRT2 * scale * 2 <= threshold) === mainLevels ? smallGeometry : ownerGeometry);

      const build = (casters: Object3D[]): Scene => {
        const scene = sceneOf(...casters);
        const ground = new Mesh(groundGeometry, groundMaterial);
        ground.position.z = -1;
        ground.receiveShadow = true;
        scene.add(ground, new AmbientLight(0xffffff, 0.2));
        const lights = light === 'two' ? ['directional', 'spot'] : [light];
        for (const type of lights) {
          let source: DirectionalLight | SpotLight | PointLight;
          if (type === 'directional') {
            source = resources.add(new DirectionalLight(0xffffff, 2));
            source.position.set(0.4, 0, 2);
            const shadowCamera = source.shadow.camera;
            shadowCamera.left = -1;
            shadowCamera.right = 1;
            shadowCamera.top = 0.5;
            shadowCamera.bottom = -0.5;
            shadowCamera.near = 0.1;
            shadowCamera.far = 10;
            shadowCamera.updateProjectionMatrix();
          } else if (type === 'spot') {
            source = resources.add(new SpotLight(0xffffff, 6, 10, Math.PI / 3, 0, 0));
            source.position.set(-0.3, 0, 1);
            source.shadow.camera.near = 0.1;
          } else {
            source = resources.add(new PointLight(0xffffff, 3, 10, 0));
            source.position.set(0, 0, -0.5);
            source.shadow.camera.near = 0.05;
          }
          source.castShadow = true;
          source.shadow.mapSize.set(128, 128);
          scene.add(source);
          if (type !== 'point') scene.add((source as DirectionalLight | SpotLight).target);
        }
        return scene;
      };

      const scene = build([mesh]);
      const camera = camera2D();
      const actual = await harness.render(scene, camera);
      const drawn = [drawnBy(mesh)];
      const casters = positions.flatMap((position, id) => {
        const visible = ordinary(mainLevels ? casterGeometries[id] : ownerGeometry, material, position, scales[id]);
        const caster = ordinary(casterGeometries[id], invisible, position, scales[id]);
        caster.castShadow = true;
        return mainLevels ? [Object.assign(visible, { castShadow: true })] : [visible, caster];
      });
      const expected = await harness.render(build(casters), camera);
      return { backend: harness.backend, mismatches: [mismatches(actual, expected)], drawn };
    } finally {
      resources.dispose();
    }
  });
}

export interface NestedShadowResult {
  backend: string;
  /** Selections of the owner run by each render: the main pass and its shadow pass. */
  selections: number[];
  /** Pixels of each render that differ from the equivalent scene of ordinary meshes. */
  mismatches: number[];
}

/**
 * A shadow map rendered between two draws of the main list: the owner level draws first with an unlit material, the second
 * main level receives shadows, so node renderers render the shadow map nested in its draw, and the ground draws last.
 * 'separate': the shadow list has its own level objects. 'shared': its first level reuses the second main level, whose prefix
 * the shadow selection rewrites. Each render, after a new animation frame and with an unchanged view, is compared with
 * ordinary meshes.
 */
export async function nestedShadowProbe(kind: LODBackend, lists: 'separate' | 'shared'): Promise<NestedShadowResult> {
  return withHarness(kind, true, async (harness) => {
    const resources = new Resources();
    try {
      const ownerGeometry = resources.add(new PlaneGeometry(0.3, 0.3));
      const smallGeometry = resources.add(new PlaneGeometry(0.1, 0.1));
      const casterGeometry = resources.add(new PlaneGeometry(0.2, 0.2));
      const farCasterGeometry = resources.add(new PlaneGeometry(0.15, 0.15));
      const unlit = resources.add(new MeshBasicMaterial({ color: 0xffffff, shadowSide: DoubleSide }));
      const lit = resources.add(new MeshLambertMaterial({ color: 0x000000, emissive: 0x00ff00, shadowSide: DoubleSide }));
      const invisible = resources.add(new MeshBasicMaterial({ colorWrite: false, depthWrite: false, shadowSide: DoubleSide }));
      const groundGeometry = resources.add(new PlaneGeometry(4, 2));
      const groundMaterial = resources.add(new MeshLambertMaterial({ color: 0xffffff }));
      const positions = [new Vector3(-0.25, 0, -0.7), new Vector3(0, 0, -0.7), new Vector3(0.25, 0, -0.7)];
      const scales = [1, 0.5, 0.5];
      const threshold = 0.3;
      const mesh = resources.mesh(new InstancedMesh2(ownerGeometry, unlit, { capacity: 3, useDistanceForLOD: false }));
      mesh.castShadow = true;
      mesh.receiveShadow = true;
      mesh.addInstances(3, (instance, id) => {
        instance.position.copy(positions[id]);
        instance.scale.setScalar(scales[id]);
      });
      mesh.addLOD(smallGeometry, lit, threshold);
      mesh.addShadowLOD(lists === 'shared' ? smallGeometry : casterGeometry);
      mesh.addShadowLOD(farCasterGeometry, threshold);
      const nearLevel = scales.map((scale) => 0.3 / Math.SQRT2 * scale * 2 > threshold);
      let selections = 0;
      const performFrustumCulling = mesh.performFrustumCulling;
      mesh.performFrustumCulling = function (...args) {
        selections++;
        performFrustumCulling.apply(this, args);
      };

      const build = (objects: Object3D[]): Scene => {
        const scene = sceneOf(...objects);
        const ground = new Mesh(groundGeometry, groundMaterial);
        ground.position.z = -1;
        ground.receiveShadow = true;
        ground.renderOrder = 1;
        const light = resources.add(new DirectionalLight(0xffffff, 2));
        light.position.set(0.4, 0, 2);
        light.castShadow = true;
        light.shadow.mapSize.set(128, 128);
        const shadowCamera = light.shadow.camera;
        shadowCamera.left = -1;
        shadowCamera.right = 1;
        shadowCamera.top = 0.5;
        shadowCamera.bottom = -0.5;
        shadowCamera.near = 0.1;
        shadowCamera.far = 10;
        shadowCamera.updateProjectionMatrix();
        scene.add(ground, new AmbientLight(0xffffff, 0.2), light, light.target);
        return scene;
      };

      const reference = build(positions.flatMap((position, id) => {
        const visible = nearLevel[id] ? ordinary(ownerGeometry, unlit, position, scales[id]) : ordinary(smallGeometry, lit, position, scales[id]);
        visible.receiveShadow = true;
        const shadowGeometry = nearLevel[id] ? (lists === 'shared' ? smallGeometry : casterGeometry) : farCasterGeometry;
        const caster = ordinary(shadowGeometry, invisible, position, scales[id]);
        caster.castShadow = true;
        return [visible, caster];
      }));
      const scene = build([mesh]);
      const camera = camera2D();
      const result: NestedShadowResult = { backend: harness.backend, selections: [], mismatches: [] };
      for (let frame = 0; frame < 3; frame++) {
        await nextAnimationFrame();
        selections = 0;
        const actual = await harness.render(scene, camera);
        result.selections.push(selections);
        await nextAnimationFrame();
        result.mismatches.push(mismatches(actual, await harness.render(reference, camera)));
      }
      return result;
    } finally {
      resources.dispose();
    }
  });
}

export interface RebuildResult {
  backend: string;
  /** InstancedMesh2 render objects created by each frame. */
  created: number[];
  /** Instance count of each level object after each frame. */
  counts: number[][];
}

/** Counts node render objects created while level counts move through 0, 1 and several instances, twice. */
export async function rebuildProbe(kind: Exclude<LODBackend, 'webgl'>): Promise<RebuildResult> {
  return withHarness(kind, false, async (harness) => {
    const resources = new Resources();
    try {
      const objects = (harness.renderer as unknown as { _objects: { createRenderObject: (...args: unknown[]) => unknown } })._objects;
      const original = objects.createRenderObject;
      let created = 0;
      objects.createRenderObject = function (...args: unknown[]): unknown {
        if ((args[3] as Partial<InstancedMesh2>).isInstancedMesh2 === true) created++;
        return original.apply(this, args);
      };
      const mesh = resources.mesh(new InstancedMesh2(resources.add(new PlaneGeometry(0.2, 0.2)), resources.add(new MeshBasicMaterial({ color: RED })),
        { capacity: 2, useDistanceForLOD: false }));
      const scales = [1, 0.4];
      mesh.addInstances(2, (instance, id) => {
        instance.position.x = id * 0.5 - 0.25;
        instance.scale.setScalar(scales[id]);
      });
      mesh.addLOD(resources.add(new PlaneGeometry(0.2, 0.2)), resources.add(new MeshBasicMaterial({ color: GREEN })), 0.2);
      const scene = sceneOf(mesh);
      const result: RebuildResult = { backend: harness.backend, created: [], counts: [] };
      for (const zoom of [2, 2, 1.2, 0.6, 1.2, 2, 2, 1.2, 0.6, 1.2, 2, 2]) {
        created = 0;
        await harness.render(scene, camera2D(zoom));
        result.created.push(created);
        result.counts.push((mesh.LODInfo?.objects ?? []).map((object) => object.count));
      }
      objects.createRenderObject = original;
      return result;
    } finally {
      resources.dispose();
    }
  });
}

export interface HistoryResult {
  backend: string;
  /** Horizontal velocity at the center of the moving instance (drawn by level 1) in frames 100, 101 and 102, then after its level is removed. */
  moving: number[];
  /** Horizontal velocity at the center of the still instance (level 0) in frame 101. */
  still: number;
  /** Instances drawn by each LOD object in frame 101. */
  drawn: number[][];
}

/** Previous-frame matrices of instances drawn by a level: velocity of a moving level instance, release on level removal. */
export async function historyProbe(kind: Exclude<LODBackend, 'webgl'>): Promise<HistoryResult> {
  const renderer = new WebGPURenderer({ forceWebGL: kind === 'fallback', antialias: false });
  renderer.debug.onShaderError = shaderError;
  const resources = new Resources();
  const target = resources.add(new WebGLRenderTarget(32, 32, { count: 2, type: FloatType }));
  target.textures[0].name = 'output';
  target.textures[1].name = 'velocity';
  const camera = new OrthographicCamera(-1, 1, 1, -1, 0.1, 10);
  camera.position.z = 2;
  try {
    if (renderer instanceof WebGPURenderer) await renderer.init();
    prepareInstancedRenderer(renderer);
    const backend = (renderer as unknown as { backend: { isWebGPUBackend?: boolean } }).backend.isWebGPUBackend === true ? 'webgpu' : 'fallback';
    renderer.setSize(32, 32);
    renderer.setRenderTarget(target);
    renderer.setMRT(mrt({ output, velocity }));
    const mesh = resources.mesh(new InstancedMesh2(resources.add(new PlaneGeometry(0.5, 0.5)), resources.add(new MeshBasicMaterial()), { capacity: 2, useDistanceForLOD: false }));
    mesh.frustumCulled = false;
    const scales = [1, 0.5];
    mesh.addInstances(2, (instance, id) => {
      instance.position.x = id === 0 ? -0.5 : 0.4;
      instance.scale.setScalar(scales[id]);
    });
    mesh.addLOD(resources.add(new PlaneGeometry(0.5, 0.5)), resources.add(new MeshBasicMaterial()), 0.2);
    const scene = sceneOf(mesh);
    await renderer.compileAsync(scene, camera);
    const frame = (Reflect.get(renderer, '_nodes') as { nodeFrame: { frameId: number } }).nodeFrame;
    const sample = async (x: number): Promise<number> => {
      const pixels = await renderer.readRenderTargetPixelsAsync(target, Math.floor((x + 1) * 16), 16, 1, 1, 1) as Float32Array;
      return pixels[0];
    };
    const moving: number[] = [];
    frame.frameId = 100;
    renderer.render(scene, camera);
    moving.push(await sample(0.4));
    mesh.updateInstances((instance, id) => {
      if (id === 1) instance.position.x = 0.5;
    });
    frame.frameId = 101;
    renderer.render(scene, camera);
    const drawn = drawnBy(mesh);
    moving.push(await sample(0.5));
    const still = await sample(-0.5);
    frame.frameId = 102;
    renderer.render(scene, camera);
    moving.push(await sample(0.5));
    mesh.removeLOD(1);
    frame.frameId = 103;
    renderer.render(scene, camera);
    moving.push(await sample(0.5));
    return { backend, moving, still, drawn };
  } finally {
    resources.dispose();
    uninstallInstancedRenderer();
    renderer.setMRT(null);
    renderer.setRenderTarget(null);
    await renderer.dispose();
  }
}
