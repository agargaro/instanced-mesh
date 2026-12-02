import type { BufferGeometry, Camera, Material } from 'three';
import {
  BoxGeometry, Color, DirectionalLight, Euler, Float32BufferAttribute, Matrix4, Mesh, MeshBasicMaterial, MeshLambertMaterial, PerspectiveCamera, PlaneGeometry,
  Quaternion, Scene, SphereGeometry, Vector3, WebGLRenderer, WebGLRenderTarget
} from 'three';
import { WebGPURenderer } from 'three/webgpu';
import { InstancedMesh2, prepareInstancedRenderer, uninstallInstancedRenderer } from '../../src/index.js';
import { nextAnimationFrame } from './animation-frame.js';

export type DisposeBackend = 'webgl' | 'fallback' | 'webgpu';

/**
 * 'memory': a mesh with colors, morph weights, per-instance uniforms and a LOD level is created, drawn, disposed with its
 * geometries and materials, twice; the second cycle must leave renderer memory as the first left it (shared placeholders are
 * allocated by the first). 'reuse': a mesh with a LOD level is compared with ordinary meshes, disposed (its resources must leave
 * renderer memory), drawn again, then changed and drawn again; before that its level alone is disposed and drawn again.
 * 'reuseData': a mesh with colors, morph weights and a per-instance uniform shadowing the material color is drawn, disposed, drawn
 * again (same image), changed, and compared with a mesh never disposed holding the same data. 'shared': two meshes share a geometry; the first is disposed and
 * removed, the second still draws; the second is disposed (classic WebGL: the shared draw-index buffer is emptied), the geometry
 * is disposed, and the mesh is drawn again. 'shadows': a sorted transparent lit mesh casting a directional shadow is drawn, disposed and drawn in a new frame: the
 * image must not change. 'cycles': a mesh of 4,096 instances with a LOD level is created, drawn, removed and disposed with its
 * geometries and materials, nine times; after the first, the cycles must leave renderer memory, render objects and (native WebGPU)
 * storage GPU buffers as they found them. 'clearLOD': a level with the same geometry and material is added, drawn and cleared
 * thirteen times; after the first, the cycles must leave render objects and memory as they found them, and the shared assets draw a
 * new level correctly. 'listeners': shader input changes (a new color buffer, and on the fallback a replaced draw-index attribute)
 * rebuild the draws without dispatching the mesh's `dispose` event, which only `dispose()` dispatches.
 */
export type DisposeScenario = 'memory' | 'reuse' | 'reuseData' | 'shared' | 'shadows' | 'cycles' | 'clearLOD' | 'listeners';

export interface DisposeResult {
  backend: string;
  /** Pixels differing from the reference, per compared frame. */
  mismatches: number[];
  /** Non-black reference pixels, per compared frame. */
  coverage: number[];
  /** Renderer memory counters released by `dispose()` before the next draw ('reuse', 'shared', 'shadows'). */
  released: number;
  /** Renderer memory counters left by the second create-draw-dispose cycle ('memory'). */
  leaked: Record<string, number>;
  /** Renderer memory counters released by `dispose()` of a LOD level alone ('reuse'). */
  levelReleased: number;
  /** Pixels changed by the data changes after disposal ('reuseData'). */
  changed: number;
  /** Classic WebGL: bytes of the shared draw-index buffer while both meshes are disposed, then after the next draw ('shared'). */
  drawIndexBytes: number[];
  /** Render objects of node renderers left by the measured cycles ('cycles', 'clearLOD'); 0 on classic WebGL. */
  renderObjects: number;
  /** Storage GPU buffers created by the measured cycles and never destroyed (native WebGPU, 'cycles'); 0 elsewhere. */
  liveStorageBuffers: number;
  /** Calls of a listener of the mesh's `dispose` event after the input changes, then after `dispose()` ('listeners'). */
  listenerCalls: number[];
}

const WIDTH = 64;
const HEIGHT = 64;
const MEMORY_KEYS = ['textures', 'attributes', 'storageAttributes', 'geometries'] as const;

function shaderError(): never {
  throw new Error('Dispose shader compilation failed');
}

interface Harness {
  backend: string;
  render(scene: Scene, camera: Camera): Promise<Uint8Array>;
  memory(): Record<string, number>;
  /** Bytes of the GL buffer of the draw-index attribute of `geometry` (classic WebGL), -1 without it. */
  drawIndexBytes(geometry: BufferGeometry): number;
  /** Render objects cached by a node renderer; 0 on classic WebGL. */
  renderObjects(): number;
  /** Tracks storage GPU buffers from now on (native WebGPU); the returned call stops and counts those never destroyed. */
  trackStorageBuffers(): () => number;
}

/** `GPUBufferUsage.STORAGE`. */
const STORAGE_USAGE = 0x80;

/** Wraps `device.createBuffer` to follow the storage buffers it creates until they are destroyed. */
function trackStorageBuffers(device: GPUDevice): () => number {
  const create = device.createBuffer;
  const live = new Set<GPUBuffer>();
  device.createBuffer = function (this: GPUDevice, descriptor: GPUBufferDescriptor): GPUBuffer {
    const buffer = create.call(this, descriptor);
    if ((descriptor.usage & STORAGE_USAGE) !== 0) {
      live.add(buffer);
      const destroy = buffer.destroy;
      buffer.destroy = function (this: GPUBuffer): undefined {
        live.delete(buffer);
        destroy.call(this);
      };
    }
    return buffer;
  };
  return () => {
    device.createBuffer = create;
    return live.size;
  };
}

async function withRenderer<T>(kind: DisposeBackend, run: (harness: Harness) => Promise<T>): Promise<T> {
  const renderer = kind === 'webgl' ? new WebGLRenderer({ antialias: false }) : new WebGPURenderer({ antialias: false, forceWebGL: kind === 'fallback' });
  renderer.debug.onShaderError = shaderError;
  renderer.setSize(WIDTH, HEIGHT);
  renderer.setClearColor(0x000000, 1);
  renderer.shadowMap.enabled = true;
  const target = new WebGLRenderTarget(WIDTH, HEIGHT);
  try {
    if (renderer instanceof WebGPURenderer) await renderer.init();
    prepareInstancedRenderer(renderer);
    const classic = (renderer as unknown as { isWebGLRenderer?: boolean }).isWebGLRenderer === true;
    const backend = classic ? 'webgl' : (renderer as unknown as { backend: { isWebGPUBackend?: boolean } }).backend.isWebGPUBackend === true ? 'webgpu' : 'fallback';
    const gl = classic ? (renderer as WebGLRenderer).getContext() : backend === 'fallback' ? (renderer as unknown as { backend: { gl: WebGL2RenderingContext } }).backend.gl : null;
    return await run({
      backend,
      render: async (scene, camera) => {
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
      drawIndexBytes: (geometry) => {
        const attribute = geometry.getAttribute('ezim2Id') as unknown as { buffer?: WebGLBuffer } | undefined;
        if (gl === null || attribute?.buffer === undefined) return -1;
        gl.bindBuffer(gl.ARRAY_BUFFER, attribute.buffer);
        const bytes = gl.getBufferParameter(gl.ARRAY_BUFFER, gl.BUFFER_SIZE) as number;
        gl.bindBuffer(gl.ARRAY_BUFFER, null);
        return bytes;
      },
      memory: () => {
        const memory = renderer.info.memory as unknown as Record<string, number | undefined>;
        const result: Record<string, number> = {};
        for (const key of MEMORY_KEYS) result[key] = memory[key] ?? 0;
        return result;
      },
      renderObjects: () => classic ? 0 : (renderer as unknown as { _objects: { _renderObjects: Set<object> } })._objects._renderObjects.size,
      trackStorageBuffers: () => backend === 'webgpu'
        ? trackStorageBuffers((renderer as unknown as { backend: { device: GPUDevice } }).backend.device)
        : () => 0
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

function total(memory: Record<string, number>): number {
  let sum = 0;
  for (const key of MEMORY_KEYS) sum += memory[key];
  return sum;
}

function difference(after: Record<string, number>, before: Record<string, number>): Record<string, number> {
  const result: Record<string, number> = {};
  for (const key of MEMORY_KEYS) result[key] = after[key] - before[key];
  return result;
}

/** Perspective camera: distance-based LOD needs one. */
function camera2D(): PerspectiveCamera {
  const camera = new PerspectiveCamera(45, 1, 0.1, 40);
  camera.position.z = 10;
  camera.updateProjectionMatrix();
  camera.updateMatrixWorld();
  return camera;
}

/** TRS matrices with rotation and nonuniform scales; ID 2 lies far from the camera, beyond the LOD threshold of 15. */
function matrixOf(id: number, shift = 0): Matrix4 {
  return new Matrix4().compose(
    new Vector3(id * 1.6 - 1.6 + shift, id === 1 ? 0.8 : -0.6, id === 2 ? -8 : 0),
    new Quaternion().setFromEuler(new Euler(0.3, -0.2, 0.4 + id * 0.5)),
    new Vector3(id === 1 ? -0.7 : 0.8, 0.6 + id * 0.1, 0.7)
  );
}

const COLORS = [0xff0000, 0x00ff00, 0x0000ff, 0xffff00].map((hex) => new Color(hex));
const LOD_DISTANCE = 15;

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

function reference(geometry: BufferGeometry, matrix: Matrix4, color: Color, resources: Resources): Mesh {
  const mesh = new Mesh(geometry, resources.add(new MeshBasicMaterial({ color })));
  mesh.matrixAutoUpdate = false;
  mesh.matrix.copy(matrix);
  return mesh;
}

function sceneOf(...objects: Array<Mesh | DirectionalLight>): Scene {
  const scene = new Scene();
  for (const object of objects) scene.add(object);
  return scene;
}

/** Box with one relative morph target that widens it. */
function morphGeometry(): BoxGeometry {
  const geometry = new BoxGeometry(0.8, 0.8, 0.8);
  const position = geometry.getAttribute('position');
  const widen = new Float32Array(position.count * 3);
  for (let i = 0; i < position.count; i++) widen[i * 3] = position.getX(i);
  geometry.morphAttributes.position = [new Float32BufferAttribute(widen, 3)];
  geometry.morphTargetsRelative = true;
  return geometry;
}

/** Owner box with a sphere LOD level, three instances with colors; ID 2 draws through the level. */
function lodMesh(resources: Resources): InstancedMesh2 {
  const mesh = new InstancedMesh2(resources.add(new BoxGeometry(0.8, 0.8, 0.8)), resources.add(new MeshBasicMaterial()), { capacity: 4 });
  mesh.addLOD(resources.add(new SphereGeometry(0.5, 12, 8)), resources.add(new MeshBasicMaterial()), LOD_DISTANCE);
  mesh.addInstances(3);
  for (let id = 0; id < 3; id++) {
    mesh.setMatrixAt(id, matrixOf(id));
    mesh.setColorAt(id, COLORS[id]);
  }
  return mesh;
}

async function memoryScenario(harness: Harness, result: DisposeResult): Promise<void> {
  const camera = camera2D();
  const cycle = async (): Promise<void> => {
    const resources = new Resources();
    const mesh = lodMesh(resources);
    const morphed = new InstancedMesh2(resources.add(morphGeometry()), resources.add(new MeshBasicMaterial()), { capacity: 4 });
    morphed.addInstances(2);
    morphed.setMatrixAt(1, matrixOf(1, 1));
    morphed.setColorAt(0, COLORS[3]);
    const morphSource = new Mesh();
    morphSource.morphTargetInfluences = [0.5];
    morphed.setMorphAt(1, morphSource);
    const { tint } = morphed.initUniformsPerInstance({ fragment: { tint: 'vec3' } });
    morphed.setUniformAt(0, tint, new Vector3(1, 0, 0));
    const pixels = await harness.render(sceneOf(mesh, morphed), camera);
    result.coverage.push(covered(pixels));
    mesh.dispose();
    morphed.dispose();
    resources.dispose();
    await harness.render(new Scene(), camera);
  };

  await harness.render(new Scene(), camera);
  await cycle();
  const before = harness.memory();
  await cycle();
  result.leaked = difference(harness.memory(), before);
}

async function reuseScenario(harness: Harness, result: DisposeResult): Promise<void> {
  const camera = camera2D();
  const resources = new Resources();
  const mesh = lodMesh(resources);
  const level = mesh.LODInfo?.objects[1];
  if (level === undefined) throw new Error('Missing level');
  const geometries = [mesh.geometry, mesh.geometry, level.geometry];
  const compare = async (): Promise<void> => {
    const actual = await harness.render(sceneOf(mesh), camera);
    const expected = await harness.render(sceneOf(...[0, 1, 2].map((id) => reference(geometries[id], mesh.getMatrixAt(id, new Matrix4()), mesh.getColorAt(id, new Color()), resources))), camera);
    result.mismatches.push(mismatches(actual, expected));
    result.coverage.push(covered(expected));
  };

  await compare();
  const beforeLevel = total(harness.memory());
  level.dispose();
  result.levelReleased = beforeLevel - total(harness.memory());
  await compare();
  const before = total(harness.memory());
  mesh.dispose();
  result.released = before - total(harness.memory());
  await compare();
  mesh.setMatrixAt(0, matrixOf(0, 0.9));
  mesh.setColorAt(1, COLORS[3]);
  mesh.setMatrixAt(2, matrixOf(2, -0.5));
  await compare();
  mesh.dispose();
  resources.dispose();
}

/** Mesh with colors, morph weights and a per-instance color uniform (`diffuse` on classic WebGL, `color` on node materials). */
function dataMesh(resources: Resources, classic: boolean): InstancedMesh2 {
  const mesh = new InstancedMesh2(resources.add(morphGeometry()), resources.add(new MeshBasicMaterial()), { capacity: 4 });
  const name = classic ? 'diffuse' : 'color';
  const morphSource = new Mesh();
  mesh.addInstances(3);
  const tint = mesh.initUniformsPerInstance({ fragment: { [name]: 'vec3' } })[name];
  for (let id = 0; id < 3; id++) {
    mesh.setMatrixAt(id, matrixOf(id === 2 ? 3 : id));
    mesh.setColorAt(id, COLORS[id]);
    morphSource.morphTargetInfluences = [id * 0.4];
    mesh.setMorphAt(id, morphSource);
    mesh.setUniformAt(id, tint, new Vector3(1, 1 - id * 0.3, 0.5 + id * 0.2));
  }
  return mesh;
}

function changeData(mesh: InstancedMesh2, classic: boolean): void {
  const morphSource = new Mesh();
  morphSource.morphTargetInfluences = [1];
  mesh.setMorphAt(0, morphSource);
  mesh.setUniformAt(1, mesh._uniformLayout!.entries.get(classic ? 'diffuse' : 'color')!, new Vector3(0.2, 1, 1));
  mesh.setColorAt(2, COLORS[3]);
}

async function reuseDataScenario(harness: Harness, result: DisposeResult): Promise<void> {
  const camera = camera2D();
  const resources = new Resources();
  const classic = harness.backend === 'webgl';
  const mesh = dataMesh(resources, classic);
  const untouched = dataMesh(resources, classic);

  const first = await harness.render(sceneOf(mesh), camera);
  const before = total(harness.memory());
  mesh.dispose();
  result.released = before - total(harness.memory());
  result.mismatches.push(mismatches(await harness.render(sceneOf(mesh), camera), first));
  result.coverage.push(covered(first));
  changeData(mesh, classic);
  changeData(untouched, classic);
  const changed = await harness.render(sceneOf(mesh), camera);
  result.changed = mismatches(changed, first);
  const expected = await harness.render(sceneOf(untouched), camera);
  result.mismatches.push(mismatches(changed, expected));
  result.coverage.push(covered(expected));
  mesh.dispose();
  untouched.dispose();
  resources.dispose();
}

async function sharedScenario(harness: Harness, result: DisposeResult): Promise<void> {
  const camera = camera2D();
  const resources = new Resources();
  const geometry = resources.add(new BoxGeometry(0.8, 0.8, 0.8));
  const first = new InstancedMesh2(geometry, resources.add(new MeshBasicMaterial()), { capacity: 2 });
  const second = new InstancedMesh2(geometry, resources.add(new MeshBasicMaterial()), { capacity: 2 });
  first.addInstances(1);
  first.setMatrixAt(0, matrixOf(0));
  second.addInstances(2);
  second.setMatrixAt(0, matrixOf(1));
  second.setMatrixAt(1, matrixOf(0, 2.4));
  second.setColorAt(1, COLORS[1]);
  const scene = sceneOf(first, second);
  const compare = async (): Promise<void> => {
    const actual = await harness.render(scene, camera);
    const expected = await harness.render(sceneOf(...[0, 1].map((id) => reference(geometry, second.getMatrixAt(id, new Matrix4()), second.getColorAt(id, new Color()), resources))), camera);
    result.mismatches.push(mismatches(actual, expected));
    result.coverage.push(covered(expected));
  };

  await harness.render(scene, camera);
  first.dispose();
  scene.remove(first);
  await compare();
  const before = total(harness.memory());
  second.dispose();
  result.released = before - total(harness.memory());
  if (harness.backend === 'webgl') result.drawIndexBytes.push(harness.drawIndexBytes(geometry));
  geometry.dispose();
  await compare();
  if (harness.backend === 'webgl') result.drawIndexBytes.push(harness.drawIndexBytes(geometry));
  second.dispose();
  resources.dispose();
}

async function shadowsScenario(harness: Harness, result: DisposeResult): Promise<void> {
  const camera = camera2D();
  const resources = new Resources();
  const light = new DirectionalLight(0xffffff, 2);
  light.position.set(1, 2, 6);
  light.castShadow = true;
  light.shadow.mapSize.set(256, 256);
  Object.assign(light.shadow.camera, { left: -4, right: 4, top: 4, bottom: -4, near: 0.1, far: 30 });
  light.shadow.camera.updateProjectionMatrix();
  const ground = new Mesh(resources.add(new PlaneGeometry(8, 8)), resources.add(new MeshLambertMaterial({ color: 0xffffff })));
  ground.position.z = -2;
  ground.receiveShadow = true;
  const mesh = new InstancedMesh2(resources.add(new BoxGeometry(0.8, 0.8, 0.8)), resources.add(new MeshLambertMaterial({ transparent: true, opacity: 0.7 })), { capacity: 4 });
  mesh.castShadow = true;
  mesh.sortObjects = true;
  mesh.addInstances(3);
  for (let id = 0; id < 3; id++) {
    mesh.setMatrixAt(id, new Matrix4().makeTranslation(id * 1.4 - 1.4, id === 1 ? 0.6 : -0.5, id * 0.5));
    mesh.setColorAt(id, COLORS[id]);
  }
  const scene = sceneOf(ground, light, mesh);

  await harness.render(scene, camera);
  await nextAnimationFrame();
  const expected = await harness.render(scene, camera);
  const before = total(harness.memory());
  mesh.dispose();
  result.released = before - total(harness.memory());
  await nextAnimationFrame();
  const actual = await harness.render(scene, camera);
  result.mismatches.push(mismatches(actual, expected));
  result.coverage.push(covered(expected));
  mesh.dispose();
  resources.dispose();
}

/** Same geometry, materials and cycle shape as the user report: 4,096 instances, one LOD level, removal and disposal. */
async function cyclesScenario(harness: Harness, result: DisposeResult): Promise<void> {
  const camera = camera2D();
  const cycle = async (): Promise<void> => {
    const resources = new Resources();
    const mesh = new InstancedMesh2(resources.add(new BoxGeometry(0.1, 0.1, 0.1)), resources.add(new MeshBasicMaterial()), { capacity: 4096 });
    mesh.addLOD(resources.add(new SphereGeometry(0.06, 6, 4)), resources.add(new MeshBasicMaterial({ color: 0x00ff00 })), 12);
    // Odd IDs lie beyond the level distance.
    mesh.addInstances(4096, (instance, id) => instance.position.set((id % 64) * 0.12 - 3.8, Math.floor(id / 64) * 0.12 - 3.8, id % 2 === 0 ? 0 : -10));
    mesh.computeBoundingSphere();
    const scene = sceneOf(mesh);
    result.coverage.push(covered(await harness.render(scene, camera)));
    scene.remove(mesh);
    mesh.dispose();
    resources.dispose();
    await harness.render(new Scene(), camera);
  };

  await harness.render(new Scene(), camera);
  await cycle();
  const before = harness.memory();
  const renderObjects = harness.renderObjects();
  const liveStorageBuffers = harness.trackStorageBuffers();
  for (let i = 0; i < 8; i++) await cycle();
  result.liveStorageBuffers = liveStorageBuffers();
  result.leaked = difference(harness.memory(), before);
  result.renderObjects = harness.renderObjects() - renderObjects;
}

async function clearLODScenario(harness: Harness, result: DisposeResult): Promise<void> {
  const camera = camera2D();
  const resources = new Resources();
  const levelGeometry = resources.add(new SphereGeometry(0.5, 12, 8));
  const levelMaterial = resources.add(new MeshBasicMaterial({ color: 0x00ff00 }));
  const mesh = new InstancedMesh2(resources.add(new BoxGeometry(0.8, 0.8, 0.8)), resources.add(new MeshBasicMaterial()), { capacity: 4 });
  mesh.addInstances(3);
  for (let id = 0; id < 3; id++) mesh.setMatrixAt(id, matrixOf(id));
  mesh.computeBoundingSphere();
  const scene = sceneOf(mesh);
  const cycle = async (): Promise<void> => {
    mesh.addLOD(levelGeometry, levelMaterial, LOD_DISTANCE);
    result.coverage.push(covered(await harness.render(scene, camera)));
    mesh.clearLOD();
    await harness.render(scene, camera);
  };

  await cycle();
  const before = harness.memory();
  const renderObjects = harness.renderObjects();
  for (let i = 0; i < 12; i++) await cycle();
  result.leaked = difference(harness.memory(), before);
  result.renderObjects = harness.renderObjects() - renderObjects;
  mesh.addLOD(levelGeometry, levelMaterial, LOD_DISTANCE);
  const actual = await harness.render(scene, camera);
  const white = new Color(0xffffff);
  const expected = await harness.render(sceneOf(
    reference(mesh.geometry, matrixOf(0), white, resources), reference(mesh.geometry, matrixOf(1), white, resources), reference(levelGeometry, matrixOf(2), levelMaterial.color, resources)
  ), camera);
  result.mismatches.push(mismatches(actual, expected));
  result.coverage.push(covered(expected));
  mesh.dispose();
  resources.dispose();
}

async function listenersScenario(harness: Harness, result: DisposeResult): Promise<void> {
  const camera = camera2D();
  const resources = new Resources();
  const geometry = resources.add(new BoxGeometry(0.8, 0.8, 0.8));
  const mesh = new InstancedMesh2(geometry, resources.add(new MeshBasicMaterial()), { capacity: 1 });
  let calls = 0;
  mesh.addEventListener('dispose', () => calls++);
  mesh.addInstances(1);
  mesh.setMatrixAt(0, matrixOf(0));
  const scene = sceneOf(mesh);
  await harness.render(scene, camera);
  // A new color buffer changes the shader inputs; growth replaces the fallback draw-index attribute.
  mesh.setColorAt(0, COLORS[0]);
  mesh.addInstances(1);
  mesh.setMatrixAt(1, matrixOf(1));
  mesh.setColorAt(1, COLORS[1]);
  const actual = await harness.render(scene, camera);
  const expected = await harness.render(sceneOf(reference(geometry, matrixOf(0), COLORS[0], resources), reference(geometry, matrixOf(1), COLORS[1], resources)), camera);
  result.mismatches.push(mismatches(actual, expected));
  result.coverage.push(covered(expected));
  result.listenerCalls.push(calls);
  mesh.dispose();
  result.listenerCalls.push(calls);
  resources.dispose();
}

export async function disposeProbe(kind: DisposeBackend, scenario: DisposeScenario): Promise<DisposeResult> {
  return withRenderer(kind, async (harness) => {
    const result: DisposeResult = {
      backend: harness.backend, mismatches: [], coverage: [], released: 0, levelReleased: 0, changed: 0, leaked: {}, drawIndexBytes: [], renderObjects: 0,
      liveStorageBuffers: 0, listenerCalls: []
    };
    if (scenario === 'memory') await memoryScenario(harness, result);
    else if (scenario === 'reuse') await reuseScenario(harness, result);
    else if (scenario === 'reuseData') await reuseDataScenario(harness, result);
    else if (scenario === 'shared') await sharedScenario(harness, result);
    else if (scenario === 'cycles') await cyclesScenario(harness, result);
    else if (scenario === 'clearLOD') await clearLODScenario(harness, result);
    else if (scenario === 'listeners') await listenersScenario(harness, result);
    else await shadowsScenario(harness, result);
    return result;
  });
}
