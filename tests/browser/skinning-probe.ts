import type { BufferGeometry, Camera, Material } from 'three';
import {
  AmbientLight, BoxGeometry, DataTexture, DetachedBindMode, DirectionalLight, DoubleSide, Float32BufferAttribute, FloatType, Group, Matrix4, Mesh, MeshBasicMaterial,
  MeshLambertMaterial, Object3D, OrthographicCamera, PerspectiveCamera, PlaneGeometry, PointLight, RGBAFormat, Scene, ShaderChunk, ShaderMaterial, Skeleton,
  SkinnedMesh, SpotLight, Bone, Uint16BufferAttribute, WebGLRenderer, WebGLRenderTarget
} from 'three';
import { MeshBasicNodeMaterial, WebGPURenderer } from 'three/webgpu';
import { mrt, output, positionLocal, vec3, velocity } from 'three/tsl';
import { InstancedMesh2, prepareInstancedRenderer, uninstallInstancedRenderer } from '../../src/index.js';

export type SkinBackend = 'webgl' | 'fallback' | 'webgpu';

const WIDTH = 64;
const HEIGHT = 64;

export interface Harness {
  backend: string;
  renderer: WebGLRenderer | WebGPURenderer;
  /** Renders into the target and returns its RGBA pixels; WebGL errors fail. */
  render(scene: Scene, camera: Camera): Promise<Uint8Array>;
}

export function shaderError(): never {
  throw new Error('Skinning shader compilation failed');
}

/** Runs a scenario on a prepared renderer and always releases the installation and the renderer. */
export async function withHarness<T>(kind: SkinBackend, shadows: boolean, run: (harness: Harness) => Promise<T>): Promise<T> {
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

export class Resources {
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
      const optional = mesh as unknown as { _boneBuffer: { adapter: { dispose(): void } } | null; _animationBuffer?: { adapter: { dispose(): void } } | null };
      optional._boneBuffer?.adapter.dispose();
      optional._animationBuffer?.adapter.dispose();
    }
    for (const item of this._items) item.dispose();
  }
}

/** Pixels whose channels differ by more than `tolerance`. */
export function mismatches(actual: Uint8Array, expected: Uint8Array, tolerance = 0): number {
  let count = 0;
  for (let i = 0; i < actual.length; i += 4) {
    if (Math.abs(actual[i] - expected[i]) > tolerance || Math.abs(actual[i + 1] - expected[i + 1]) > tolerance
      || Math.abs(actual[i + 2] - expected[i + 2]) > tolerance || Math.abs(actual[i + 3] - expected[i + 3]) > tolerance) count++;
  }
  return count;
}

/** Non-black pixels: comparisons of empty images prove nothing. */
export function covered(pixels: Uint8Array): number {
  let count = 0;
  for (let i = 0; i < pixels.length; i += 4) if (pixels[i] > 10 || pixels[i + 1] > 10 || pixels[i + 2] > 10) count++;
  return count;
}

export interface Rig {
  armature: Object3D;
  chain: Bone[];
  skeleton: Skeleton;
}

/** Three-bone chain along y: root at y = -1, mid at 0, tip at 1. */
export function createRig(): Rig {
  const armature = new Object3D();
  const chain: Bone[] = [];
  let parent: Object3D = armature;
  for (let i = 0; i < 3; i++) {
    const bone = new Bone();
    bone.name = ['root', 'mid', 'tip'][i];
    bone.position.y = i === 0 ? -1 : 1;
    parent.add(bone);
    chain.push(bone);
    parent = bone;
  }
  armature.updateMatrixWorld(true);
  return { armature, chain, skeleton: new Skeleton(chain) };
}

/** Rotations in the view plane bend the silhouette; `shift` moves the upper half out of the bind-pose bounds; `stretch` scales mid along x. */
function pose(rig: Rig, angle: number, shift = 0, stretch = 1, axis: 'z' | 'x' = 'z'): void {
  const [root, mid, tip] = rig.chain;
  root.rotation.set(0, 0, 0);
  mid.rotation.set(0, 0, 0);
  tip.rotation.set(0, 0, 0);
  root.rotation[axis] = 0.3 * angle;
  mid.rotation[axis] = angle;
  tip.rotation[axis] = -0.5 * angle;
  mid.position.set(shift, 1, 0);
  mid.scale.set(stretch, 1, 1);
  rig.armature.updateMatrixWorld(true);
}

interface Pose { angle: number; shift?: number; stretch?: number; axis?: 'z' | 'x' }

function applyPose(rig: Rig, value: Pose): void {
  pose(rig, value.angle, value.shift, value.stretch, value.axis);
}

/** Box strip from y = -1 to 1 blending root/mid on the lower half and mid/tip on the upper half. */
export function stripGeometry(resources: Resources, width = 0.3, skinned = true): BoxGeometry {
  const geometry = resources.add(new BoxGeometry(width, 2, width, 1, 8, 1));
  if (!skinned) return geometry;
  const position = geometry.getAttribute('position');
  const indices = new Uint16Array(position.count * 4);
  const weights = new Float32Array(position.count * 4);
  for (let i = 0; i < position.count; i++) {
    const s = position.getY(i) + 1;
    const lower = Math.min(Math.floor(s), 1);
    const f = s - lower;
    indices[i * 4] = lower;
    indices[i * 4 + 1] = lower + 1;
    weights[i * 4] = 1 - f;
    weights[i * 4 + 1] = f;
  }
  geometry.setAttribute('skinIndex', new Uint16BufferAttribute(indices, 4));
  geometry.setAttribute('skinWeight', new Float32BufferAttribute(weights, 4));
  return geometry;
}

/** A SkinnedMesh whose bind matrices and world matrix are fixed by the test instead of `updateMatrixWorld`. */
export class FixedSkinnedMesh extends SkinnedMesh {
  public override updateMatrixWorld(force?: boolean): void {
    Object3D.prototype.updateMatrixWorld.call(this, force);
  }
}

/**
 * Independent reference of one instance: a SkinnedMesh with its own rig in the same pose, the mesh's bind matrices and
 * `matrixWorld = mesh.matrixWorld · instanceMatrix`.
 */
function reference(mesh: InstancedMesh2, id: number, value: Pose, geometry: BufferGeometry = mesh.geometry, material: Material | Material[] = mesh.material): FixedSkinnedMesh {
  mesh.updateWorldMatrix(true, false);
  const rig = createRig();
  applyPose(rig, value);
  const skinned = new FixedSkinnedMesh(geometry, material);
  skinned.bind(rig.skeleton, mesh.bindMatrix);
  skinned.bindMatrixInverse.copy(mesh.bindMatrixInverse);
  skinned.matrixAutoUpdate = false;
  skinned.matrix.multiplyMatrices(mesh.matrixWorld, mesh.getMatrixAt(id, new Matrix4()));
  skinned.matrixWorld.copy(skinned.matrix);
  skinned.frustumCulled = false;
  skinned.castShadow = mesh.castShadow;
  return skinned;
}

/** Rigid reference of one instance. */
function rigid(mesh: InstancedMesh2, id: number, geometry: BufferGeometry, material: Material | Material[]): Mesh {
  mesh.updateWorldMatrix(true, false);
  const ordinary = new Mesh(geometry, material);
  ordinary.matrixAutoUpdate = false;
  ordinary.matrix.multiplyMatrices(mesh.matrixWorld, mesh.getMatrixAt(id, new Matrix4()));
  ordinary.matrixWorld.copy(ordinary.matrix);
  return ordinary;
}

export function sceneOf(...objects: Object3D[]): Scene {
  const scene = new Scene();
  if (objects.length > 0) scene.add(...objects);
  return scene;
}

export function camera2D(): OrthographicCamera {
  const camera = new OrthographicCamera(-2, 2, 2, -2, 0.1, 20);
  camera.position.z = 5;
  camera.updateProjectionMatrix();
  camera.updateMatrixWorld();
  return camera;
}

/** Captures `poses[id]` for every instance, declaring each pose in the skin box. */
function capture(mesh: InstancedMesh2, rig: Rig, poses: readonly Pose[]): void {
  for (let id = 0; id < poses.length; id++) {
    applyPose(rig, poses[id]);
    mesh.expandSkinBoundingBox();
    mesh.setBonesAt(id);
  }
}

const POSES: Pose[] = [{ angle: 0.5 }, { angle: -0.8 }, { angle: 1.1, shift: 0.6 }];
const X = [-1.3, 0, 1.3];

function placeInstances(mesh: InstancedMesh2, count = 3): void {
  mesh.addInstances(count, (instance, id) => {
    instance.position.set(X[id % 3], 0, 0);
  });
}

export interface ComparisonResult {
  backend: string;
  /** Pixels differing from the reference scene, per frame. */
  mismatches: number[];
  /** Non-black reference pixels, per frame. */
  coverage: number[];
}

export interface PoseResult extends ComparisonResult {
  /** Classic WebGL: `ShaderChunk.skinning_pars_vertex` and the shared material defines unchanged after rendering. */
  untouched: boolean;
  /** Warnings mentioning skinning attributes. */
  warnings: number;
}

export type PoseVariant = 'attached' | 'detached' | 'moved' | 'growth' | 'callback' | 'bindMatrices' | 'mixed' | 'override' | 'groups' | 'tangents' | 'withoutNormals' | 'lod' | 'rigidLevel'
  | 'shaderMaterial';

/**
 * Skinned instances compared with SkinnedMesh references in the same poses.
 * 'attached': transformed parent, three poses (one outside the bind bounds). 'detached': detached mode with a bind matrix.
 * 'moved': attached mesh moved after the capture. 'growth': poses kept across texture rows and storage chunks, new pose on a
 * new ID. 'callback': poses written in onFrustumEnter reach the same draw. 'bindMatrices': two meshes with different bind
 * matrices sharing a material. 'mixed': an ordinary SkinnedMesh sharing the material. 'override': scene override material.
 * 'groups': material array. 'tangents': geometry with tangents. 'withoutNormals': geometry without normals. 'lod': skinned distance levels. 'rigidLevel': a level geometry without skin attributes draws rigid
 * and warns once. 'shaderMaterial' (classic): a shader material without skinning chunks draws rigid.
 */
export async function poseProbe(kind: SkinBackend, variant: PoseVariant): Promise<PoseResult> {
  return withHarness(kind, false, async (harness) => {
    const resources = new Resources();
    const warn = console.warn;
    let warnings = 0;
    console.warn = (...data: unknown[]): void => {
      if (/skin/i.test(data.map(String).join(' '))) warnings++;
      warn(...data);
    };
    try {
      const result: PoseResult = { backend: harness.backend, mismatches: [], coverage: [], untouched: true, warnings: 0 };
      const camera = variant === 'lod' || variant === 'rigidLevel' ? new PerspectiveCamera(60, 1, 0.1, 50) : camera2D();
      if (variant === 'lod' || variant === 'rigidLevel') {
        camera.position.set(0, 0, 4);
        camera.updateMatrixWorld();
      }
      const compare = async (scene: Scene, expected: Scene): Promise<void> => {
        const actual = await harness.render(scene, camera);
        const pixels = await harness.render(expected, camera);
        result.mismatches.push(mismatches(actual, pixels));
        result.coverage.push(covered(pixels));
      };

      const rig = createRig();
      const geometry = stripGeometry(resources);
      if (variant === 'tangents') geometry.computeTangents();
      if (variant === 'withoutNormals') geometry.deleteAttribute('normal');
      const material = resources.add(new MeshBasicMaterial({ color: 0xffffff }));

      if (variant === 'bindMatrices') {
        const meshes = [0, 1].map((index) => {
          const mesh = resources.mesh(new InstancedMesh2(geometry, material, { capacity: 2 }));
          mesh.addInstances(1, (instance) => instance.position.x = index === 0 ? -1 : 1);
          mesh.initSkeleton(rig.skeleton, true, new Matrix4().makeTranslation(0, index === 0 ? 0.3 : -0.3, 0).multiply(new Matrix4().makeRotationZ(index * 0.4)));
          mesh.bindMode = DetachedBindMode;
          mesh.updateMatrixWorld();
          capture(mesh, rig, [POSES[index]]);
          return mesh;
        });
        await compare(sceneOf(...meshes), sceneOf(...meshes.map((mesh, index) => reference(mesh, 0, POSES[index]))));
        return result;
      }

      if (variant === 'shaderMaterial') {
        const shader = resources.add(new ShaderMaterial({
          vertexShader: '#include <common>\nvoid main() {\n  vec3 transformed = vec3( position );\n  #include <project_vertex>\n}',
          fragmentShader: 'void main() {\n  gl_FragColor = vec4( 1.0 );\n}'
        }));
        const mesh = resources.mesh(new InstancedMesh2(geometry, shader, { capacity: 3 }));
        placeInstances(mesh);
        mesh.initSkeleton(rig.skeleton);
        capture(mesh, rig, POSES);
        await compare(sceneOf(mesh), sceneOf(...POSES.map((_, id) => rigid(mesh, id, geometry, shader))));
        return result;
      }

      if (variant === 'lod' || variant === 'rigidLevel') {
        const red = resources.add(new MeshBasicMaterial({ color: 0xff0000 }));
        const green = resources.add(new MeshBasicMaterial({ color: 0x00ff00 }));
        const levelGeometry = stripGeometry(resources, 0.5, variant === 'lod');
        const mesh = resources.mesh(new InstancedMesh2(geometry, red, { capacity: 3 }));
        mesh.addInstances(2, (instance, id) => instance.position.set(id === 0 ? -0.8 : 3, 0, id === 0 ? 0 : -8));
        mesh.addLOD(levelGeometry, green, 6);
        mesh.initSkeleton(rig.skeleton);
        capture(mesh, rig, [POSES[0], POSES[1]]);
        const expected = (): Scene => sceneOf(
          reference(mesh, 0, POSES[0], geometry, red),
          variant === 'lod' ? reference(mesh, 1, POSES[1], levelGeometry, green) : rigid(mesh, 1, levelGeometry, green)
        );
        await compare(sceneOf(mesh), expected());
        await compare(sceneOf(mesh), expected());
        result.warnings = warnings;
        return result;
      }

      const grown = variant === 'growth';
      const parent = new Group();
      if (variant === 'attached' || variant === 'moved' || variant === 'detached') {
        parent.position.set(0.1, -0.2, 0);
        parent.rotation.z = 0.15;
        parent.scale.set(0.9, 1.1, 1);
      }
      const materials = variant === 'groups'
        ? [0xff0000, 0x00ff00, 0x0000ff, 0xffff00, 0xff00ff, 0x00ffff].map((color) => resources.add(new MeshBasicMaterial({ color })))
        : material;
      const mesh = resources.mesh(new InstancedMesh2(geometry, materials, { capacity: grown ? 1 : 3 }));
      parent.add(mesh);
      placeInstances(mesh, grown ? 1 : 3);
      const bindMatrix = variant === 'detached' ? new Matrix4().makeRotationZ(0.3).setPosition(0.2, 0.1, 0) : undefined;
      mesh.initSkeleton(rig.skeleton, true, bindMatrix);
      if (variant === 'detached') mesh.bindMode = DetachedBindMode;
      parent.updateMatrixWorld(true);
      const scene = sceneOf(parent);
      const references = (count: number): Object3D[] => POSES.slice(0, count).map((value, id) => reference(mesh, id, value, geometry, materials));

      if (grown) {
        capture(mesh, rig, [POSES[0]]);
        for (const capacity of [2, 3, 17, 65]) {
          mesh.resizeCapacity(capacity);
          await compare(scene, sceneOf(...references(1)));
        }
        mesh.addInstances(69, (instance, id) => instance.position.set(id === 69 ? X[2] : 20, 0, 0));
        applyPose(rig, POSES[2]);
        mesh.expandSkinBoundingBox();
        mesh.setBonesAt(69);
        await compare(scene, sceneOf(reference(mesh, 0, POSES[0]), reference(mesh, 69, POSES[2])));
        return result;
      }

      if (variant === 'callback') {
        for (const value of POSES) {
          applyPose(rig, value);
          mesh.expandSkinBoundingBox();
        }
        mesh.onFrustumEnter = (id): boolean => {
          applyPose(rig, POSES[id]);
          mesh.setBonesAt(id);
          return true;
        };
        await compare(scene, sceneOf(...references(3)));
        return result;
      }

      capture(mesh, rig, POSES);

      if (variant === 'mixed') {
        const definesBefore = JSON.stringify(material.defines ?? null);
        const chunkBefore = ShaderChunk.skinning_pars_vertex;
        const otherRig = createRig();
        applyPose(otherRig, { angle: -0.4 });
        const ordinary = new SkinnedMesh(geometry, material);
        ordinary.add(otherRig.armature);
        ordinary.bind(otherRig.skeleton);
        ordinary.position.set(0, 1.2, 0);
        ordinary.frustumCulled = false;
        scene.add(ordinary);
        const expectedOrdinary = new SkinnedMesh(geometry, material);
        const expectedRig = createRig();
        applyPose(expectedRig, { angle: -0.4 });
        expectedOrdinary.add(expectedRig.armature);
        expectedOrdinary.bind(expectedRig.skeleton);
        expectedOrdinary.position.set(0, 1.2, 0);
        expectedOrdinary.frustumCulled = false;
        await compare(scene, sceneOf(...references(3), expectedOrdinary));
        await compare(scene, sceneOf(...references(3), expectedOrdinary));
        result.untouched = JSON.stringify(material.defines ?? null) === definesBefore && ShaderChunk.skinning_pars_vertex === chunkBefore;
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
      if (variant === 'moved') {
        mesh.position.set(0.4, -0.3, 0);
        mesh.rotation.z = -0.2;
        parent.updateMatrixWorld(true);
        await compare(scene, sceneOf(...references(3)));
      }
      return result;
    } finally {
      console.warn = warn;
      resources.dispose();
    }
  });
}

/**
 * Lit normals: the strip bends toward the camera (rotations about x), lit by a directional light. Tolerance 2/255 per channel:
 * normals reach the light through different float32 matrix chains (instance matrix in the shader against the CPU normal matrix).
 */
export async function normalsProbe(kind: SkinBackend): Promise<ComparisonResult> {
  return withHarness(kind, false, async (harness) => {
    const resources = new Resources();
    try {
      const rig = createRig();
      const geometry = stripGeometry(resources, 0.6);
      const material = resources.add(new MeshLambertMaterial({ color: 0xffffff }));
      const mesh = resources.mesh(new InstancedMesh2(geometry, material, { capacity: 2 }));
      mesh.addInstances(2, (instance, id) => instance.position.x = id === 0 ? -0.8 : 0.8);
      mesh.initSkeleton(rig.skeleton);
      const poses: Pose[] = [{ angle: 0.7, axis: 'x' }, { angle: -0.5, axis: 'x', stretch: 1.4 }];
      capture(mesh, rig, poses);
      const light = (): DirectionalLight => {
        const source = resources.add(new DirectionalLight(0xffffff, 2));
        source.position.set(0.3, 1, 1);
        return source;
      };
      const camera = camera2D();
      const actual = await harness.render(sceneOf(mesh, light()), camera);
      const expected = await harness.render(sceneOf(...poses.map((value, id) => reference(mesh, id, value)), light()), camera);
      return { backend: harness.backend, mismatches: [mismatches(actual, expected, 2)], coverage: [covered(expected)] };
    } finally {
      resources.dispose();
    }
  });
}

export type SkinShadowLight = 'directional' | 'spot' | 'point';

/**
 * Skinned casters compared with SkinnedMesh casters; with `shadowLevel`, a skinned shadow LOD level (wider strip) casts
 * instead of the owner geometry.
 */
export async function shadowProbe(kind: SkinBackend, light: SkinShadowLight, shadowLevel = false): Promise<ComparisonResult> {
  return withHarness(kind, true, async (harness) => {
    const resources = new Resources();
    try {
      const rig = createRig();
      const geometry = stripGeometry(resources, 0.2);
      const levelGeometry = stripGeometry(resources, 0.5);
      const material = resources.add(new MeshLambertMaterial({ color: 0x000000, emissive: 0xffffff, shadowSide: DoubleSide }));
      const invisible = resources.add(new MeshBasicMaterial({ colorWrite: false, depthWrite: false, shadowSide: DoubleSide }));
      const groundGeometry = resources.add(new PlaneGeometry(8, 8));
      const groundMaterial = resources.add(new MeshLambertMaterial({ color: 0xffffff }));
      const mesh = resources.mesh(new InstancedMesh2(geometry, material, { capacity: 3, useDistanceForLOD: false }));
      mesh.castShadow = true;
      mesh.addInstances(3, (instance, id) => instance.position.set(X[id] * 0.6, 0, -0.5));
      if (shadowLevel) mesh.addShadowLOD(levelGeometry);
      mesh.initSkeleton(rig.skeleton);
      capture(mesh, rig, POSES);

      const build = (casters: Object3D[]): Scene => {
        const scene = sceneOf(...casters);
        const ground = new Mesh(groundGeometry, groundMaterial);
        ground.position.z = -1.5;
        ground.receiveShadow = true;
        scene.add(ground, new AmbientLight(0xffffff, 0.2));
        let source: DirectionalLight | SpotLight | PointLight;
        if (light === 'directional') {
          source = resources.add(new DirectionalLight(0xffffff, 2));
          source.position.set(0.6, 0.3, 3);
          const shadowCamera = source.shadow.camera;
          shadowCamera.left = -3;
          shadowCamera.right = 3;
          shadowCamera.top = 3;
          shadowCamera.bottom = -3;
          shadowCamera.near = 0.1;
          shadowCamera.far = 10;
          shadowCamera.updateProjectionMatrix();
        } else if (light === 'spot') {
          source = resources.add(new SpotLight(0xffffff, 8, 10, Math.PI / 3, 0, 0));
          source.position.set(-0.4, 0.2, 2);
          source.shadow.camera.near = 0.1;
        } else {
          source = resources.add(new PointLight(0xffffff, 4, 10, 0));
          source.position.set(0, 0, -0.9);
          source.shadow.camera.near = 0.05;
        }
        source.castShadow = true;
        source.shadow.mapSize.set(128, 128);
        scene.add(source);
        if (light !== 'point') scene.add((source as DirectionalLight | SpotLight).target);
        return scene;
      };

      const camera = camera2D();
      const actual = await harness.render(build([mesh]), camera);
      const casters = POSES.flatMap((value, id) => {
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
 * Node renderers: `positionNode` and `displacementMap` apply after skinning, as on a SkinnedMesh. The displacement pose scales
 * mid along x, so displacing before skinning (along unskinned normals) would differ.
 */
export async function nodeProbe(kind: SkinBackend, variant: NodeVariant): Promise<ComparisonResult> {
  return withHarness(kind, false, async (harness) => {
    const resources = new Resources();
    try {
      const rig = createRig();
      const geometry = stripGeometry(resources, 0.3);
      let material: Material;
      if (variant === 'positionNode') {
        const node = resources.add(new MeshBasicNodeMaterial({ color: 0xffffff }));
        node.positionNode = positionLocal.add(vec3(0.25, 0, 0));
        material = node;
      } else {
        const map = resources.add(new DataTexture(new Uint8Array([255, 255, 255, 255]), 1, 1, RGBAFormat));
        map.needsUpdate = true;
        material = resources.add(new MeshLambertMaterial({ color: 0x000000, emissive: 0xffffff, displacementMap: map, displacementScale: 0.2 }));
      }
      const mesh = resources.mesh(new InstancedMesh2(geometry, material, { capacity: 2 }));
      mesh.addInstances(2, (instance, id) => instance.position.x = id === 0 ? -0.8 : 0.8);
      mesh.initSkeleton(rig.skeleton);
      const poses: Pose[] = [{ angle: 0.6, stretch: 2 }, { angle: -0.9, stretch: 0.5 }];
      capture(mesh, rig, poses);
      const camera = camera2D();
      const actual = await harness.render(sceneOf(mesh), camera);
      const expected = await harness.render(sceneOf(...poses.map((value, id) => reference(mesh, id, value))), camera);
      return { backend: harness.backend, mismatches: [mismatches(actual, expected)], coverage: [covered(expected)] };
    } finally {
      resources.dispose();
    }
  });
}

export interface VelocityResult {
  backend: string;
  /** Horizontal velocity at the center of a skinned instance moved by 0.1, in the frame after the move. */
  moving: number;
  /** Horizontal velocity at the center of a still skinned instance. */
  still: number;
}

/** Node renderers with a velocity MRT: skinned instances use previous instance matrices, so instance motion has velocity. */
export async function velocityProbe(kind: Exclude<SkinBackend, 'webgl'>): Promise<VelocityResult> {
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
    const rig = createRig();
    const mesh = resources.mesh(new InstancedMesh2(stripGeometry(resources), resources.add(new MeshBasicMaterial()), { capacity: 2 }));
    mesh.frustumCulled = false;
    mesh.addInstances(2, (instance, id) => instance.position.x = id === 0 ? -0.5 : 0.4);
    mesh.initSkeleton(rig.skeleton);
    capture(mesh, rig, [{ angle: 0 }, { angle: 0 }]);
    const scene = sceneOf(mesh);
    await renderer.compileAsync(scene, camera);
    const frame = (Reflect.get(renderer, '_nodes') as { nodeFrame: { frameId: number } }).nodeFrame;
    const sample = async (x: number): Promise<number> => {
      const pixels = await renderer.readRenderTargetPixelsAsync(target, Math.floor((x + 1) * 16), 16, 1, 1, 1) as Float32Array;
      return pixels[0];
    };
    frame.frameId = 100;
    renderer.render(scene, camera);
    mesh.updateInstances((instance, id) => {
      if (id === 1) instance.position.x = 0.5;
    });
    frame.frameId = 101;
    renderer.render(scene, camera);
    return { backend, moving: await sample(0.5), still: await sample(-0.5) };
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
  /** The captured pose survived the failed growth. */
  poseKept: boolean;
}

/** Native WebGPU: growth whose pose storage exceeds `maxStorageBufferBindingSize` fails before allocating, leaving state intact. */
export async function limitProbe(kind: SkinBackend): Promise<LimitResult> {
  return withHarness(kind, false, async (harness) => {
    const resources = new Resources();
    try {
      const bones: Bone[] = [];
      let parent: Object3D = new Object3D();
      for (let i = 0; i < 65; i++) {
        const bone = new Bone();
        bone.position.y = 0.01;
        parent.add(bone);
        bones.push(bone);
        parent = bone;
      }
      bones[0].parent?.updateMatrixWorld(true);
      const skeleton = new Skeleton(bones);
      const mesh = resources.mesh(new InstancedMesh2(stripGeometry(resources), resources.add(new MeshBasicMaterial()), { capacity: 1 }));
      mesh.addInstances(1);
      mesh.initSkeleton(skeleton);
      bones[3].rotation.z = 0.5;
      mesh.setBonesAt(0);
      const before = mesh.getBoneMatricesAt(0, new Float32Array(65 * 16));
      await harness.render(sceneOf(mesh), camera2D());
      const limit = (harness.renderer as unknown as { backend: { device: GPUDevice } }).backend.device.limits.maxStorageBufferBindingSize;
      let error: string | null = null;
      try {
        mesh.resizeCapacity(Math.ceil(limit / (65 * 48)) + 1);
      } catch (caught) {
        error = (caught as Error).name;
      }
      const after = mesh.getBoneMatricesAt(0, new Float32Array(65 * 16));
      return { backend: harness.backend, error, capacity: mesh.capacity, poseKept: after.every((value, i) => value === before[i]) };
    } finally {
      resources.dispose();
    }
  });
}
