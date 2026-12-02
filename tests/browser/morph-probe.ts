import type { BufferGeometry, Camera, Material } from 'three';
import {
  AmbientLight, Bone, BoxGeometry, DataTexture, DirectionalLight, DoubleSide, Float32BufferAttribute, FloatType, Group, Matrix4, Mesh, MeshBasicMaterial, MeshLambertMaterial,
  MeshPhongMaterial, Object3D, OrthographicCamera, PerspectiveCamera, PlaneGeometry, PointLight, RGBAFormat, Scene, ShaderChunk, Skeleton, SkinnedMesh, SpotLight, Uint16BufferAttribute,
  Vector3, WebGLRenderer, WebGLRenderTarget
} from 'three';
import { MeshBasicNodeMaterial, WebGPURenderer } from 'three/webgpu';
import { mrt, output, positionLocal, vec3, velocity } from 'three/tsl';
import { InstancedMesh2, prepareInstancedRenderer, uninstallInstancedRenderer } from '../../src/index.js';

export type MorphBackend = 'webgl' | 'fallback' | 'webgpu';

const WIDTH = 64;
const HEIGHT = 64;

interface Harness {
  backend: string;
  renderer: WebGLRenderer | WebGPURenderer;
  /** Renders into the target and returns its RGBA pixels; WebGL errors fail. */
  render(scene: Scene, camera: Camera): Promise<Uint8Array>;
}

/** Classic WebGL passes the context and shaders; their logs make the failure readable. */
function shaderError(gl?: WebGL2RenderingContext, _program?: WebGLProgram, vertex?: WebGLShader, fragment?: WebGLShader): never {
  const logs = gl === undefined || vertex === undefined || fragment === undefined ? '' : `: ${String(gl.getShaderInfoLog(vertex))} ${String(gl.getShaderInfoLog(fragment))}`;
  throw new Error(`Morph shader compilation failed${logs}`);
}

/** Runs a scenario on a prepared renderer and always releases the installation and the renderer. */
async function withHarness<T>(kind: MorphBackend, shadows: boolean, run: (harness: Harness) => Promise<T>): Promise<T> {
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

type Disposable = BufferGeometry | Material | DataTexture | DirectionalLight | SpotLight | PointLight;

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
      (mesh as unknown as { _morphBuffer: { adapter: { dispose(): void } } | null })._morphBuffer?.adapter.dispose();
      (mesh as unknown as { _boneBuffer: { adapter: { dispose(): void } } | null })._boneBuffer?.adapter.dispose();
    }
    for (const item of this._items) item.dispose();
  }
}

/** Pixels whose channels differ by more than `tolerance`. */
function mismatches(actual: Uint8Array, expected: Uint8Array, tolerance = 0): number {
  let count = 0;
  for (let i = 0; i < actual.length; i += 4) {
    if (Math.abs(actual[i] - expected[i]) > tolerance || Math.abs(actual[i + 1] - expected[i + 1]) > tolerance
      || Math.abs(actual[i + 2] - expected[i + 2]) > tolerance || Math.abs(actual[i + 3] - expected[i + 3]) > tolerance) count++;
  }
  return count;
}

/** Non-black pixels: comparisons of empty images prove nothing. */
function covered(pixels: Uint8Array): number {
  let count = 0;
  for (let i = 0; i < pixels.length; i += 4) if (pixels[i] > 10 || pixels[i + 1] > 10 || pixels[i + 2] > 10) count++;
  return count;
}

/**
 * Strip along y (from -1 to 1) with `targets` morph targets, relative deltas or absolute positions. Target `t` leans the top
 * along x (alternating direction and growing amount) when even and widens the strip when odd, so every weight changes the
 * silhouette. `normals` adds normal targets rotating the side normals about y; `colors` adds an RGBA color attribute and color
 * targets.
 */
function morphGeometry(resources: Resources, relative: boolean, targets = 2, width = 0.3, normals = false, colors = false, segments = 8): BoxGeometry {
  const geometry = resources.add(new BoxGeometry(width, 2, width, 1, segments, 1));
  const position = geometry.getAttribute('position');
  const normal = geometry.getAttribute('normal');
  const count = position.count;
  if (colors) {
    const base = new Float32Array(count * 4).fill(0.2);
    for (let i = 3; i < base.length; i += 4) base[i] = 1;
    geometry.setAttribute('color', new Float32BufferAttribute(base, 4));
  }
  const positions: Float32BufferAttribute[] = [];
  const normalTargets: Float32BufferAttribute[] = [];
  const colorTargets: Float32BufferAttribute[] = [];
  for (let t = 0; t < targets; t++) {
    const data = new Float32Array(count * 3);
    const normalData = new Float32Array(count * 3);
    const colorData = new Float32Array(count * 4);
    const angle = (t + 1) * 0.6;
    for (let i = 0; i < count; i++) {
      const x = position.getX(i);
      const y = position.getY(i);
      const z = position.getZ(i);
      const lean = (t % 4 < 2 ? 1 : -1) * 0.25 * (1 + t * 0.2) * (y + 1);
      const dx = t % 2 === 0 ? lean : x * (1 + t * 0.2);
      data[i * 3] = relative ? dx : x + dx;
      data[i * 3 + 1] = relative ? 0 : y;
      data[i * 3 + 2] = relative ? 0 : z;
      const nx = normal.getX(i);
      const ny = normal.getY(i);
      const nz = normal.getZ(i);
      const rx = nx * Math.cos(angle) + nz * Math.sin(angle);
      const rz = -nx * Math.sin(angle) + nz * Math.cos(angle);
      normalData[i * 3] = relative ? rx - nx : rx;
      normalData[i * 3 + 1] = relative ? 0 : ny;
      normalData[i * 3 + 2] = relative ? rz - nz : rz;
      colorData[i * 4 + (t % 3)] = relative ? 0.8 : 1;
      if (!relative) colorData[i * 4 + 3] = 1;
    }
    positions.push(new Float32BufferAttribute(data, 3));
    normalTargets.push(new Float32BufferAttribute(normalData, 3));
    colorTargets.push(new Float32BufferAttribute(colorData, 4));
  }
  geometry.morphAttributes.position = positions;
  if (normals) geometry.morphAttributes.normal = normalTargets;
  if (colors) geometry.morphAttributes.color = colorTargets;
  geometry.morphTargetsRelative = relative;
  return geometry;
}

/** Adds skinning on a two-bone chain: the lower half follows bone 0, the upper half bone 1. */
function skinGeometry(geometry: BufferGeometry): BufferGeometry {
  const position = geometry.getAttribute('position');
  const indices = new Uint16Array(position.count * 4);
  const weights = new Float32Array(position.count * 4);
  for (let i = 0; i < position.count; i++) {
    indices[i * 4] = position.getY(i) > 0 ? 1 : 0;
    weights[i * 4] = 1;
  }
  geometry.setAttribute('skinIndex', new Uint16BufferAttribute(indices, 4));
  geometry.setAttribute('skinWeight', new Float32BufferAttribute(weights, 4));
  return geometry;
}

function source(weights: readonly number[]): Mesh {
  const result = new Mesh();
  result.morphTargetInfluences = weights.slice();
  return result;
}

/** Ordinary reference of one instance: `matrixWorld = mesh.matrixWorld · instanceMatrix` and the given influences. */
function reference(mesh: InstancedMesh2, id: number, weights: readonly number[], geometry: BufferGeometry = mesh.geometry, material: Material | Material[] = mesh.material): Mesh {
  mesh.updateWorldMatrix(true, false);
  const ordinary = new Mesh(geometry, material);
  ordinary.morphTargetInfluences = weights.slice();
  ordinary.matrixAutoUpdate = false;
  ordinary.matrix.multiplyMatrices(mesh.matrixWorld, mesh.getMatrixAt(id, new Matrix4()));
  ordinary.matrixWorld.copy(ordinary.matrix);
  ordinary.frustumCulled = false;
  ordinary.castShadow = mesh.castShadow;
  return ordinary;
}

function sceneOf(...objects: Object3D[]): Scene {
  const scene = new Scene();
  if (objects.length > 0) scene.add(...objects);
  return scene;
}

function camera2D(): OrthographicCamera {
  const camera = new OrthographicCamera(-2, 2, 2, -2, 0.1, 20);
  camera.position.z = 5;
  camera.updateProjectionMatrix();
  camera.updateMatrixWorld();
  return camera;
}

const WEIGHTS = [[0.5, 0], [0.25, 0.75], [1, 0.4]];
const ABSOLUTE_WEIGHTS = [[0.5, 0], [0.25, 0.75], [0.6, 0.4]];
const X = [-1.3, 0, 1.3];

function placeInstances(mesh: InstancedMesh2, count = 3): void {
  mesh.addInstances(count, (instance, id) => {
    instance.position.set(X[id % 3], 0, 0);
  });
}

function writeWeights(mesh: InstancedMesh2, weights: readonly (readonly number[])[]): void {
  for (let id = 0; id < weights.length; id++) mesh.setMorphAt(id, source(weights[id]));
}

export interface ComparisonResult {
  backend: string;
  /** Pixels differing from the reference scene, per frame. */
  mismatches: number[];
  /** Non-black reference pixels, per frame. */
  coverage: number[];
}

export interface MorphResult extends ComparisonResult {
  /** `ShaderChunk` morph chunks and the shared material defines unchanged after rendering. */
  untouched: boolean;
}

export type MorphVariant = 'relative' | 'absolute' | 'meshInfluences' | 'manyTargets' | 'fullRows' | 'retargeted' | 'growth' | 'callback' | 'flags' | 'mixed' | 'override' | 'lod' | 'skinned';

/**
 * Morphed instances compared with ordinary meshes with the same influences.
 * 'relative'/'absolute': transformed parent, three weight sets, then one instance rewritten. 'meshInfluences': without
 * per-instance weights the mesh influences apply to every instance; after the first write the others have zero weights. 'manyTargets': nine targets (three texels per instance). 'fullRows': eight targets (two full texels, no partial one). 'growth':
 * weights kept across texture rows and storage chunks, new weights on a new ID. 'callback': with the storage created before
 * rendering, weights written in onFrustumEnter reach the same draw. 'flags': relative and absolute geometries sharing a material. 'mixed': an ordinary morphed Mesh sharing
 * the material. 'override': scene override material. 'retargeted': the geometry's targets are replaced after the first frame by
 * three wider ones, the third drawn with weight zero, and the material is updated (node renderers rebuild render objects only
 * on material changes, as for a Mesh). 'manyTargets' also uses more than 4096 vertices (target texture of two rows). 'lod': a level geometry with one absolute target. 'skinned': morph then
 * skinning, compared with SkinnedMesh.
 */
export async function morphProbe(kind: MorphBackend, variant: MorphVariant): Promise<MorphResult> {
  return withHarness(kind, false, async (harness) => {
    const resources = new Resources();
    try {
      const result: MorphResult = { backend: harness.backend, mismatches: [], coverage: [], untouched: true };
      const camera = variant === 'lod' ? new PerspectiveCamera(60, 1, 0.1, 50) : camera2D();
      if (variant === 'lod') {
        camera.position.set(0, 0, 4);
        camera.updateMatrixWorld();
      }
      const compare = async (scene: Scene, expected: Scene): Promise<void> => {
        const actual = await harness.render(scene, camera);
        const pixels = await harness.render(expected, camera);
        result.mismatches.push(mismatches(actual, pixels));
        result.coverage.push(covered(pixels));
      };
      const material = resources.add(new MeshBasicMaterial({ color: 0xffffff }));

      if (variant === 'flags') {
        const meshes = [true, false].map((relative, index) => {
          const mesh = resources.mesh(new InstancedMesh2(morphGeometry(resources, relative), material, { capacity: 2 }));
          mesh.addInstances(1, (instance) => instance.position.x = index === 0 ? -1 : 1);
          mesh.setMorphAt(0, source([0.6, 0.4]));
          return mesh;
        });
        await compare(sceneOf(...meshes), sceneOf(...meshes.map((mesh) => reference(mesh, 0, [0.6, 0.4]))));
        return result;
      }

      if (variant === 'lod') {
        const red = resources.add(new MeshBasicMaterial({ color: 0xff0000 }));
        const green = resources.add(new MeshBasicMaterial({ color: 0x00ff00 }));
        const geometry = morphGeometry(resources, true);
        const levelGeometry = morphGeometry(resources, false, 1, 0.5);
        const mesh = resources.mesh(new InstancedMesh2(geometry, red, { capacity: 3 }));
        mesh.addInstances(2, (instance, id) => instance.position.set(id === 0 ? -0.8 : 3, 0, id === 0 ? 0 : -8));
        mesh.addLOD(levelGeometry, green, 6);
        writeWeights(mesh, [[0.8, 0.5], [0.7, 0.9]]);
        const expected = (): Scene => sceneOf(reference(mesh, 0, [0.8, 0.5], geometry, red), reference(mesh, 1, [0.7], levelGeometry, green));
        await compare(sceneOf(mesh), expected());
        await compare(sceneOf(mesh), expected());
        return result;
      }

      if (variant === 'skinned') {
        const geometry = skinGeometry(morphGeometry(resources, true));
        const bones = [new Bone(), new Bone()];
        bones[0].position.y = -1;
        bones[1].position.y = 1;
        bones[0].add(bones[1]);
        bones[0].updateMatrixWorld(true);
        const skeleton = new Skeleton(bones);
        const mesh = resources.mesh(new InstancedMesh2(geometry, material, { capacity: 3 }));
        placeInstances(mesh);
        mesh.initSkeleton(skeleton);
        const angles = [0.4, -0.6, 0.9];
        const posed = (id: number): void => {
          bones[1].rotation.z = angles[id];
          bones[0].updateMatrixWorld(true);
        };
        for (let id = 0; id < 3; id++) {
          posed(id);
          mesh.expandSkinBoundingBox();
          mesh.setBonesAt(id);
        }
        writeWeights(mesh, WEIGHTS);
        mesh.updateMatrixWorld();
        const references: Object3D[] = [];
        for (let id = 0; id < 3; id++) {
          posed(id);
          const rig = [new Bone(), new Bone()];
          rig[0].position.y = -1;
          rig[1].position.y = 1;
          rig[0].add(rig[1]);
          rig[0].updateMatrixWorld(true);
          const skinned = new SkinnedMesh(geometry, material);
          skinned.bind(new Skeleton(rig), mesh.bindMatrix);
          rig[1].rotation.z = angles[id];
          rig[0].updateMatrixWorld(true);
          skinned.morphTargetInfluences = WEIGHTS[id].slice();
          skinned.position.x = X[id];
          skinned.frustumCulled = false;
          skinned.add(rig[0]);
          references.push(skinned);
        }
        await compare(sceneOf(mesh), sceneOf(...references));
        return result;
      }

      const relative = variant !== 'absolute';
      const targets = variant === 'manyTargets' ? 9 : variant === 'fullRows' ? 8 : 2;
      const geometry = morphGeometry(resources, relative, targets, 0.3, false, false, variant === 'manyTargets' ? 600 : 8);
      const weights = variant === 'manyTargets'
        ? [[0.2, 0, 0.3, 0.1, 0.4, 0, 0, 0.5, 0.6], [0, 0.5, 0, 0, 0, 0.3, 0.7, 0, 0], [0.1, 0.1, 0.1, 0.1, 0.1, 0.1, 0.1, 0.1, 0.9]]
        : variant === 'fullRows'
          ? [[0.2, 0, 0.3, 0.1, 0.4, 0, 0, 0.5], [0, 0.5, 0, 0, 0, 0.3, 0.7, 0], [0.1, 0.1, 0.1, 0.1, 0.1, 0.1, 0.1, 0.6]]
          : relative ? WEIGHTS : ABSOLUTE_WEIGHTS;
      const grown = variant === 'growth';
      const parent = new Group();
      if (variant === 'relative' || variant === 'absolute') {
        parent.position.set(0.1, -0.2, 0);
        parent.rotation.z = 0.15;
        parent.scale.set(0.9, 1.1, 1);
      }
      const mesh = resources.mesh(new InstancedMesh2(geometry, material, { capacity: grown ? 1 : 3 }));
      parent.add(mesh);
      placeInstances(mesh, grown ? 1 : 3);
      parent.updateMatrixWorld(true);
      const scene = sceneOf(parent);
      const references = (count: number, list = weights): Object3D[] => list.slice(0, count).map((value, id) => reference(mesh, id, value));

      if (variant === 'meshInfluences') {
        mesh.morphTargetInfluences = [0.6, 0.4];
        await compare(scene, sceneOf(...references(3, [[0.6, 0.4], [0.6, 0.4], [0.6, 0.4]])));
        mesh.setMorphAt(1, source([1, 0.5]));
        await compare(scene, sceneOf(...references(3, [[0, 0], [1, 0.5], [0, 0]])));
        return result;
      }

      if (grown) {
        mesh.setMorphAt(0, source(weights[0]));
        for (const capacity of [2, 3, 17, 65]) {
          mesh.resizeCapacity(capacity);
          await compare(scene, sceneOf(...references(1)));
        }
        mesh.addInstances(69, (instance, id) => instance.position.set(id === 69 ? X[2] : 20, 0, 0));
        mesh.setMorphAt(69, source(weights[2]));
        await compare(scene, sceneOf(reference(mesh, 0, weights[0]), reference(mesh, 69, weights[2])));
        return result;
      }

      if (variant === 'callback') {
        mesh.setMorphAt(0, source([0, 0]));
        mesh.onFrustumEnter = (id): boolean => {
          mesh.setMorphAt(id, source(weights[id]));
          return true;
        };
        await compare(scene, sceneOf(...references(3)));
        return result;
      }

      writeWeights(mesh, weights);

      if (variant === 'mixed') {
        const definesBefore = JSON.stringify(material.defines ?? null);
        const chunksBefore = (ShaderChunk as Record<string, string>)['morphinstance_vertex'] + ShaderChunk.morphtarget_pars_vertex;
        const ordinary = new Mesh(geometry, material);
        ordinary.morphTargetInfluences = [0.3, 1];
        ordinary.position.set(0, 1.2, 0);
        scene.add(ordinary);
        const expectedOrdinary = new Mesh(geometry, material);
        expectedOrdinary.morphTargetInfluences = [0.3, 1];
        expectedOrdinary.position.set(0, 1.2, 0);
        await compare(scene, sceneOf(...references(3), expectedOrdinary));
        await compare(scene, sceneOf(...references(3), expectedOrdinary));
        result.untouched = JSON.stringify(material.defines ?? null) === definesBefore && (ShaderChunk as Record<string, string>)['morphinstance_vertex'] + ShaderChunk.morphtarget_pars_vertex === chunksBefore;
        return result;
      }

      if (variant === 'override') {
        const override = resources.add(new MeshBasicMaterial({ color: 0xffff00 }));
        scene.overrideMaterial = override;
        const expected = sceneOf(...references(3));
        expected.overrideMaterial = override;
        await compare(scene, expected);
        return result;
      }

      await compare(scene, sceneOf(...references(3)));
      if (variant === 'retargeted') {
        geometry.morphAttributes.position = morphGeometry(resources, true, 3, 0.9).morphAttributes.position;
        material.needsUpdate = true;
        await compare(scene, sceneOf(...references(3, weights.map((value) => [...value, 0]))));
      }
      if (variant === 'relative' || variant === 'absolute') {
        const rewritten = [weights[0], weights[2], weights[1]];
        mesh.setMorphAt(1, source(rewritten[1]));
        mesh.setMorphAt(2, source(rewritten[2]));
        await compare(scene, sceneOf(...references(3, rewritten)));
      }
      return result;
    } finally {
      resources.dispose();
    }
  });
}

/**
 * Lit morph normals: normal targets rotate the side normals about y. Tolerance 2/255 per channel: normals reach the light through
 * different float32 matrix chains (instance matrix in the shader against the CPU normal matrix).
 */
export async function normalsProbe(kind: MorphBackend): Promise<ComparisonResult> {
  return withHarness(kind, false, async (harness) => {
    const resources = new Resources();
    try {
      const geometry = morphGeometry(resources, true, 2, 0.6, true);
      const material = resources.add(new MeshLambertMaterial({ color: 0xffffff }));
      const mesh = resources.mesh(new InstancedMesh2(geometry, material, { capacity: 2 }));
      mesh.addInstances(2, (instance, id) => {
        instance.position.x = id === 0 ? -0.8 : 0.8;
        instance.quaternion.setFromAxisAngle(new Vector3(0, 1, 0), id === 0 ? 0.5 : -0.4);
      });
      const weights = [[1, 0], [0.3, 0.8]];
      writeWeights(mesh, weights);
      const light = (): DirectionalLight => {
        const sourceLight = resources.add(new DirectionalLight(0xffffff, 2));
        sourceLight.position.set(0.3, 1, 1);
        return sourceLight;
      };
      const camera = camera2D();
      const actual = await harness.render(sceneOf(mesh, light()), camera);
      const expected = await harness.render(sceneOf(...weights.map((value, id) => reference(mesh, id, value)), light()), camera);
      return { backend: harness.backend, mismatches: [mismatches(actual, expected, 2)], coverage: [covered(expected)] };
    } finally {
      resources.dispose();
    }
  });
}

/** Vertex colors with RGBA color targets compared with a Mesh, relative (three.js 0.187.0 morphs vertex colors on every renderer). */
export async function colorsProbe(kind: MorphBackend): Promise<ComparisonResult> {
  return withHarness(kind, false, async (harness) => {
    const resources = new Resources();
    try {
      const geometry = morphGeometry(resources, true, 3, 0.5, false, true);
      const material = resources.add(new MeshBasicMaterial({ vertexColors: true }));
      const mesh = resources.mesh(new InstancedMesh2(geometry, material, { capacity: 3 }));
      placeInstances(mesh);
      const weights = [[1, 0, 0], [0, 1, 0.5], [0.3, 0, 1]];
      writeWeights(mesh, weights);
      const camera = camera2D();
      const actual = await harness.render(sceneOf(mesh), camera);
      const expected = await harness.render(sceneOf(...weights.map((value, id) => reference(mesh, id, value))), camera);
      return { backend: harness.backend, mismatches: [mismatches(actual, expected, 1)], coverage: [covered(expected)] };
    } finally {
      resources.dispose();
    }
  });
}

interface ColorGeometryOptions {
  relative: boolean;
  /** Item size of the color attribute and of the color targets. */
  size: 3 | 4;
  normals?: boolean;
  /** Whether the geometry has a `color` attribute. @default true */
  attribute?: boolean;
  width?: number;
}

/**
 * Strip of `morphGeometry` (two position targets) with color targets that vary along y: target `t` raises channel `t % 3` (by
 * up to 0.6 for relative deltas, to 0.9 for absolute colors); with RGBA targets the second target also lowers alpha towards the
 * top, so alpha tests see it.
 */
function colorGeometry(resources: Resources, options: ColorGeometryOptions): BoxGeometry {
  const { relative, size } = options;
  const geometry = morphGeometry(resources, relative, 2, options.width ?? 0.5, options.normals === true);
  const position = geometry.getAttribute('position');
  const count = position.count;
  if (options.attribute !== false) {
    const base = new Float32Array(count * size).fill(0.2);
    if (size === 4) for (let i = 3; i < base.length; i += 4) base[i] = 1;
    geometry.setAttribute('color', new Float32BufferAttribute(base, size));
  }
  const targets: Float32BufferAttribute[] = [];
  for (let t = 0; t < 2; t++) {
    const data = new Float32Array(count * size);
    for (let i = 0; i < count; i++) {
      const s = (position.getY(i) + 1) / 2;
      const o = i * size;
      if (!relative) data.fill(0.2, o, o + 3);
      data[o + (t % 3)] = relative ? 0.6 * s : 0.2 + 0.7 * s;
      if (size === 4) data[o + 3] = relative ? (t === 1 ? -0.8 * s : 0) : (t === 1 ? 1 - 0.8 * s : 1);
    }
    targets.push(new Float32BufferAttribute(data, size));
  }
  geometry.morphAttributes.color = targets;
  return geometry;
}

export type ColorTargetVariant = 'rgb' | 'rgb-absolute' | 'rgba-absolute' | 'no-attribute' | 'normals' | 'instance-color' | 'mesh-influences' | 'lod';

/**
 * Color targets with `vertexColors` compared with Mesh references (three.js 0.187.0 morphs vertex colors on every renderer):
 * 'rgb'/'rgb-absolute': RGB targets, relative and absolute. 'rgba-absolute': RGBA targets, absolute. 'no-attribute': absolute RGBA targets
 * on a geometry without a color attribute. 'normals': color and normal targets with a lit material. 'instance-color': instance
 * colors and opacities with an alpha test, against meshes with that color and opacity in their materials. 'mesh-influences': the
 * mesh-level influences before `setMorphAt`. 'lod': an owner without color targets and a level with them, then the opposite. With
 * `phong`, a lit `MeshPhongMaterial`, whose classic vertex shader applies color targets before `morphinstance_vertex`.
 */
export async function colorTargetsProbe(kind: MorphBackend, variant: ColorTargetVariant, phong = false): Promise<ComparisonResult> {
  return withHarness(kind, false, async (harness) => {
    const resources = new Resources();
    try {
      const result: ComparisonResult = { backend: harness.backend, mismatches: [], coverage: [] };
      const compare = async (actual: Scene, expected: Scene, camera: Camera = camera2D()): Promise<void> => {
        const pixels = await harness.render(actual, camera);
        const expectedPixels = await harness.render(expected, camera);
        result.mismatches.push(mismatches(pixels, expectedPixels, 2));
        result.coverage.push(covered(expectedPixels));
      };

      if (variant === 'lod') {
        const camera = new PerspectiveCamera(60, 1, 0.1, 50);
        camera.position.set(0, 0, 4);
        camera.updateMatrixWorld();
        const material = resources.add(new MeshBasicMaterial({ vertexColors: true }));
        for (const ownerColors of [false, true]) {
          const plain = morphGeometry(resources, true, 2, 0.5);
          const base = new Float32Array(plain.getAttribute('position').count * 4).fill(0.5);
          plain.setAttribute('color', new Float32BufferAttribute(base, 4));
          const colored = colorGeometry(resources, { relative: true, size: 4 });
          const [ownerGeometry, levelGeometry] = ownerColors ? [colored, plain] : [plain, colored];
          const mesh = resources.mesh(new InstancedMesh2(ownerGeometry, material, { capacity: 2 }));
          mesh.addInstances(2, (instance, id) => instance.position.set(id === 0 ? -0.8 : 3, 0, id === 0 ? 0 : -8));
          mesh.addLOD(levelGeometry, material, 6);
          writeWeights(mesh, [[0.8, 0.5], [0.7, 0.9]]);
          await compare(sceneOf(mesh), sceneOf(reference(mesh, 0, [0.8, 0.5], ownerGeometry), reference(mesh, 1, [0.7, 0.9], levelGeometry)), camera);
        }
        return result;
      }

      const absolute = variant === 'rgb-absolute' || variant === 'rgba-absolute' || variant === 'no-attribute';
      const geometry = colorGeometry(resources, {
        relative: !absolute, size: variant === 'rgb' || variant === 'rgb-absolute' ? 3 : 4, normals: variant === 'normals', attribute: variant !== 'no-attribute'
      });
      const lit = variant === 'normals' || phong;
      const material = resources.add(phong ? new MeshPhongMaterial({ vertexColors: true }) : lit ? new MeshLambertMaterial({ vertexColors: true }) : new MeshBasicMaterial({ vertexColors: true, alphaTest: variant === 'instance-color' ? 0.5 : 0 }));
      const mesh = resources.mesh(new InstancedMesh2(geometry, material, { capacity: 3 }));
      placeInstances(mesh);
      const weights = variant === 'mesh-influences' ? [[0.5, 0.3], [0.5, 0.3], [0.5, 0.3]] : absolute ? ABSOLUTE_WEIGHTS : WEIGHTS;
      if (variant === 'mesh-influences') mesh.morphTargetInfluences = weights[0].slice();
      else writeWeights(mesh, weights);
      const colors = [0xff8040, 0x40ff80, 0x8040ff];
      const opacities = [1, 0.4, 0.8];
      if (variant === 'instance-color') {
        for (let id = 0; id < 3; id++) {
          mesh.setColorAt(id, colors[id]);
          mesh.setOpacityAt(id, opacities[id]);
        }
      }
      const materialOf = (id: number): Material => {
        if (variant !== 'instance-color') return material;
        return resources.add(new MeshBasicMaterial({ vertexColors: true, alphaTest: 0.5, color: colors[id], opacity: opacities[id] }));
      };
      const light = (): DirectionalLight => {
        const sourceLight = resources.add(new DirectionalLight(0xffffff, 2));
        sourceLight.position.set(0.3, 1, 1);
        return sourceLight;
      };
      const extras = lit ? [light()] : [];
      const references = weights.map((value, id) => reference(mesh, id, value, geometry, materialOf(id)));
      await compare(sceneOf(mesh, ...extras), sceneOf(...references, ...(lit ? [light()] : [])));
      return result;
    } finally {
      resources.dispose();
    }
  });
}

export type MorphShadowLight = 'directional' | 'spot' | 'point';

/** Morphed casters compared with Mesh casters; with `shadowLevel`, a morphed shadow LOD level (wider strip) casts instead. */
export async function shadowProbe(kind: MorphBackend, light: MorphShadowLight, shadowLevel = false): Promise<ComparisonResult> {
  return withHarness(kind, true, async (harness) => {
    const resources = new Resources();
    try {
      const geometry = morphGeometry(resources, true, 2, 0.2);
      const levelGeometry = morphGeometry(resources, true, 2, 0.5);
      const material = resources.add(new MeshLambertMaterial({ color: 0x000000, emissive: 0xffffff, shadowSide: DoubleSide }));
      const invisible = resources.add(new MeshBasicMaterial({ colorWrite: false, depthWrite: false, shadowSide: DoubleSide }));
      const groundGeometry = resources.add(new PlaneGeometry(8, 8));
      const groundMaterial = resources.add(new MeshLambertMaterial({ color: 0xffffff }));
      const mesh = resources.mesh(new InstancedMesh2(geometry, material, { capacity: 3, useDistanceForLOD: false }));
      mesh.castShadow = true;
      mesh.addInstances(3, (instance, id) => instance.position.set(X[id] * 0.6, 0, -0.5));
      if (shadowLevel) mesh.addShadowLOD(levelGeometry);
      writeWeights(mesh, WEIGHTS);

      const build = (casters: Object3D[]): Scene => {
        const scene = sceneOf(...casters);
        const ground = new Mesh(groundGeometry, groundMaterial);
        ground.position.z = -1.5;
        ground.receiveShadow = true;
        scene.add(ground, new AmbientLight(0xffffff, 0.2));
        let lightSource: DirectionalLight | SpotLight | PointLight;
        if (light === 'directional') {
          lightSource = resources.add(new DirectionalLight(0xffffff, 2));
          lightSource.position.set(0.6, 0.3, 3);
          const shadowCamera = lightSource.shadow.camera;
          shadowCamera.left = -3;
          shadowCamera.right = 3;
          shadowCamera.top = 3;
          shadowCamera.bottom = -3;
          shadowCamera.near = 0.1;
          shadowCamera.far = 10;
          shadowCamera.updateProjectionMatrix();
        } else if (light === 'spot') {
          lightSource = resources.add(new SpotLight(0xffffff, 8, 10, Math.PI / 3, 0, 0));
          lightSource.position.set(-0.4, 0.2, 2);
          lightSource.shadow.camera.near = 0.1;
        } else {
          lightSource = resources.add(new PointLight(0xffffff, 4, 10, 0));
          lightSource.position.set(0, 0, -0.9);
          lightSource.shadow.camera.near = 0.05;
        }
        lightSource.castShadow = true;
        lightSource.shadow.mapSize.set(128, 128);
        scene.add(lightSource);
        if (light !== 'point') scene.add((lightSource as DirectionalLight | SpotLight).target);
        return scene;
      };

      const camera = camera2D();
      const actual = await harness.render(build([mesh]), camera);
      const casters = WEIGHTS.flatMap((value, id) => {
        const visible = reference(mesh, id, value, geometry, material);
        if (!shadowLevel) return [visible];
        visible.castShadow = false;
        const caster = reference(mesh, id, value, levelGeometry, invisible);
        caster.castShadow = true;
        return [visible, caster];
      });
      const expected = await harness.render(build(casters), camera);
      return { backend: harness.backend, mismatches: [mismatches(actual, expected)], coverage: [covered(expected)] };
    } finally {
      resources.dispose();
    }
  });
}

export type NodeVariant = 'positionNode' | 'displacement';

/**
 * Node renderers: `positionNode` and `displacementMap` apply after morphing, as on a Mesh. The displacement geometry has normal
 * targets, so displacing before morphing (along the unmorphed normals) would differ.
 */
export async function nodeProbe(kind: MorphBackend, variant: NodeVariant): Promise<ComparisonResult> {
  return withHarness(kind, false, async (harness) => {
    const resources = new Resources();
    try {
      let material: Material;
      if (variant === 'positionNode') {
        const node = resources.add(new MeshBasicNodeMaterial({ color: 0xffffff }));
        node.positionNode = positionLocal.mul(vec3(1, 0.7, 1)).add(vec3(0.25, 0, 0));
        material = node;
      } else {
        const map = resources.add(new DataTexture(new Uint8Array([255, 255, 255, 255]), 1, 1, RGBAFormat));
        map.needsUpdate = true;
        material = resources.add(new MeshLambertMaterial({ color: 0x000000, emissive: 0xffffff, displacementMap: map, displacementScale: 0.2 }));
      }
      const mesh = resources.mesh(new InstancedMesh2(morphGeometry(resources, true, 2, 0.3, variant === 'displacement'), material, { capacity: 2 }));
      mesh.addInstances(2, (instance, id) => instance.position.x = id === 0 ? -0.8 : 0.8);
      const weights = [[1, 0.2], [0.4, 1]];
      writeWeights(mesh, weights);
      const camera = camera2D();
      const actual = await harness.render(sceneOf(mesh), camera);
      const expected = await harness.render(sceneOf(...weights.map((value, id) => reference(mesh, id, value))), camera);
      return { backend: harness.backend, mismatches: [mismatches(actual, expected)], coverage: [covered(expected)] };
    } finally {
      resources.dispose();
    }
  });
}

export interface VelocityResult {
  backend: string;
  /** Horizontal velocity of a morphed instance moved by 0.1, in the frame after the move, where only its morphed shape covers. */
  moving: number;
  /** Horizontal velocity of a still instance whose weights changed, where only its morphed shape covers. */
  still: number;
  /** Both samples are covered by the drawn instances. */
  covered: boolean;
}

/**
 * Node renderers with a velocity MRT: the previous position is morphed with the current weights, so a weight change has no
 * velocity and instance motion has exactly the motion of the instance.
 */
export async function velocityProbe(kind: Exclude<MorphBackend, 'webgl'>): Promise<VelocityResult> {
  const renderer = new WebGPURenderer({ forceWebGL: kind === 'fallback', antialias: false });
  renderer.debug.onShaderError = shaderError;
  const resources = new Resources();
  const target = new WebGLRenderTarget(32, 32, { count: 2, type: FloatType });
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
    const geometry = resources.add(new BoxGeometry(0.3, 2, 0.3));
    const shift = new Float32Array(geometry.getAttribute('position').count * 3);
    for (let i = 0; i < shift.length; i += 3) shift[i] = 0.1;
    geometry.morphAttributes.position = [new Float32BufferAttribute(shift, 3)];
    geometry.morphTargetsRelative = true;
    const mesh = resources.mesh(new InstancedMesh2(geometry, resources.add(new MeshBasicMaterial()), { capacity: 2 }));
    mesh.frustumCulled = false;
    mesh.addInstances(2, (instance, id) => instance.position.x = id === 0 ? -0.5 : 0.4);
    mesh.setMorphAt(0, source([0]));
    mesh.setMorphAt(1, source([1]));
    const scene = sceneOf(mesh);
    await renderer.compileAsync(scene, camera);
    const frame = (Reflect.get(renderer, '_nodes') as { nodeFrame: { frameId: number } }).nodeFrame;
    const sample = async (x: number, index = 1): Promise<number> => {
      const pixels = await renderer.readRenderTargetPixelsAsync(target, Math.floor((x + 1) * 16), 16, 1, 1, index) as Float32Array;
      return pixels[0];
    };
    frame.frameId = 100;
    renderer.render(scene, camera);
    mesh.setMorphAt(0, source([1]));
    mesh.updateInstances((instance, id) => {
      if (id === 1) instance.position.x = 0.5;
    });
    frame.frameId = 101;
    renderer.render(scene, camera);
    return { backend, moving: await sample(0.72), still: await sample(-0.28), covered: await sample(0.72, 0) > 0.5 && await sample(-0.28, 0) > 0.5 };
  } finally {
    resources.dispose();
    uninstallInstancedRenderer();
    renderer.setMRT(null);
    renderer.setRenderTarget(null);
    target.dispose();
    await renderer.dispose();
  }
}

export interface LimitResult {
  backend: string;
  /** Error name thrown by growth beyond `maxStorageBufferBindingSize`, or `null`. */
  error: string | null;
  /** Capacity after the failed growth. */
  capacity: number;
  /** The written weights survived the failed growth. */
  weightsKept: boolean;
}

/** Native WebGPU: growth whose weight storage exceeds `maxStorageBufferBindingSize` fails before allocating, leaving state intact. */
export async function limitProbe(kind: MorphBackend): Promise<LimitResult> {
  return withHarness(kind, false, async (harness) => {
    const resources = new Resources();
    try {
      const count = 256;
      const geometry = morphGeometry(resources, true);
      const mesh = resources.mesh(new InstancedMesh2(geometry, resources.add(new MeshBasicMaterial()), { capacity: 1 }));
      mesh.addInstances(1);
      const weights = new Array<number>(count).fill(0).map((_, i) => (i % 7) / 8);
      mesh.setMorphAt(0, source(weights));
      await harness.render(sceneOf(mesh), camera2D());
      const limit = (harness.renderer as unknown as { backend: { device: GPUDevice } }).backend.device.limits.maxStorageBufferBindingSize;
      let error: string | null = null;
      try {
        mesh.resizeCapacity(Math.ceil(limit / (count * 4)) + 1);
      } catch (caught) {
        error = (caught as Error).name;
      }
      const after = mesh.getMorphAt(0, source(new Array<number>(count).fill(-1))).morphTargetInfluences ?? [];
      return { backend: harness.backend, error, capacity: mesh.capacity, weightsKept: after.every((value, i) => value === weights[i]) };
    } finally {
      resources.dispose();
    }
  });
}

export type LayoutVariant = 'normals-added' | 'vertices-changed' | 'empty-normals' | 'empty-colors' | 'no-normal-attribute';

export interface LayoutResult extends ComparisonResult {
  /** Textures the node renderer gained while drawing the InstancedMesh2 scene alone, per frame. */
  textures: number[];
}

/** Zero-valued morph targets of the given item size, one per position target of `geometry`. */
function zeroTargets(geometry: BufferGeometry, size: number): Float32BufferAttribute[] {
  const count = geometry.getAttribute('position').count;
  return (geometry.morphAttributes.position ?? []).map(() => new Float32BufferAttribute(new Float32Array(count * size), size));
}

/**
 * Node renderers: the morph target texture follows the layout of the geometry when its graph is rebuilt (material update), as
 * a fresh geometry with the final layout drawn by a Mesh. 'normals-added': normal targets added after the first frame, lit.
 * 'vertices-changed': the geometry copies one with more vertices and the same target count. A target list that is present but
 * empty reads as zero targets, as a Mesh with zero-valued targets: 'empty-normals' (lit), 'empty-colors' (absolute targets, RGB
 * vertex colors). 'no-normal-attribute': normal targets on a geometry without normals, unlit. The first two also rebuild once without changes, which creates no texture, and the change replaces the texture.
 */
export async function layoutProbe(kind: Exclude<MorphBackend, 'webgl'>, variant: LayoutVariant): Promise<LayoutResult> {
  return withHarness(kind, false, async (harness) => {
    const resources = new Resources();
    try {
      const result: LayoutResult = { backend: harness.backend, mismatches: [], coverage: [], textures: [] };
      const renderer = harness.renderer as WebGPURenderer;
      const camera = camera2D();
      const lit = variant === 'normals-added' || variant === 'empty-normals';
      const relative = variant !== 'empty-colors';
      const light = (): DirectionalLight => {
        const sourceLight = resources.add(new DirectionalLight(0xffffff, 2));
        sourceLight.position.set(0.3, 1, 1);
        return sourceLight;
      };
      const extras = (): Object3D[] => lit ? [light()] : [];
      const create = (normals = variant === 'no-normal-attribute', segments = 8, width = 0.6): BoxGeometry => {
        const geometry = morphGeometry(resources, relative, 2, width, normals, false, segments);
        if (variant === 'no-normal-attribute') geometry.deleteAttribute('normal');
        if (variant === 'empty-colors') {
          const colors = new Float32Array(geometry.getAttribute('position').count * 3).fill(0.8);
          geometry.setAttribute('color', new Float32BufferAttribute(colors, 3));
        }
        return geometry;
      };
      const geometry = create(undefined, 8, variant === 'vertices-changed' ? 0.3 : 0.6);
      if (variant === 'empty-normals') geometry.morphAttributes.normal = [];
      if (variant === 'empty-colors') geometry.morphAttributes.color = [];
      const material = resources.add(lit ? new MeshLambertMaterial({ color: 0xffffff }) : new MeshBasicMaterial({ vertexColors: variant === 'empty-colors' }));
      const mesh = resources.mesh(new InstancedMesh2(geometry, material, { capacity: 3 }));
      placeInstances(mesh);
      const weights = relative ? WEIGHTS : ABSOLUTE_WEIGHTS;
      writeWeights(mesh, weights);
      const scene = sceneOf(mesh, ...extras());
      const frame = async (expectedGeometry: BufferGeometry): Promise<void> => {
        const textures = renderer.info.memory.textures;
        const actual = await harness.render(scene, camera);
        result.textures.push(renderer.info.memory.textures - textures);
        const expected = await harness.render(sceneOf(...weights.map((value, id) => reference(mesh, id, value, expectedGeometry)), ...extras()), camera);
        result.mismatches.push(mismatches(actual, expected, lit ? 2 : 0));
        result.coverage.push(covered(expected));
      };

      if (variant === 'empty-normals' || variant === 'empty-colors' || variant === 'no-normal-attribute') {
        const expectedGeometry = create();
        if (variant === 'empty-normals') expectedGeometry.morphAttributes.normal = zeroTargets(expectedGeometry, 3);
        if (variant === 'empty-colors') expectedGeometry.morphAttributes.color = zeroTargets(expectedGeometry, 3);
        await frame(expectedGeometry);
        return result;
      }

      await frame(variant === 'vertices-changed' ? create(false, 8, 0.3) : create());
      material.needsUpdate = true;
      await frame(variant === 'vertices-changed' ? create(false, 8, 0.3) : create());
      if (variant === 'normals-added') geometry.morphAttributes.normal = create(true).morphAttributes.normal;
      else geometry.copy(create(false, 40));
      material.needsUpdate = true;
      await frame(variant === 'normals-added' ? create(true) : create(false, 40));
      return result;
    } finally {
      resources.dispose();
    }
  });
}
