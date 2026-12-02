import type { BufferGeometry, Camera } from 'three';
import { Box3, Frustum, Matrix4, MeshBasicMaterial, OctahedronGeometry, PerspectiveCamera, Quaternion, Scene, Sphere, Vector3, WebGLRenderer } from 'three';
import { WebGPURenderer } from 'three/webgpu';
import { InstancedMesh2, prepareInstancedRenderer, uninstallInstancedRenderer } from '../src/index.js';
import type { InstancedBVH } from '../src/index.js';

export type CullingBackend = 'webgl' | 'fallback' | 'webgpu';

export interface CullingOptions {
  backend: CullingBackend;
  instances: number;
  samples: number;
  warmup: number;
  /** Keeps the cases whose name contains one of these strings (validation included); empty keeps every case. */
  cases: string[];
}

export interface CullingCase {
  name: string;
  ms: { median: number; min: number; max: number };
  nsPerInstance: number;
  selected: number;
}

export interface CullingReport {
  userAgent: string;
  backend: string;
  gpu: string;
  errors: string[];
  cases: CullingCase[];
}

interface WebGPUDevice extends EventTarget {
  readonly adapterInfo?: { vendor: string; architecture: string; description: string };
}

interface NodeBackend {
  readonly isWebGPUBackend?: boolean;
  readonly device?: WebGPUDevice;
  readonly gl?: WebGL2RenderingContext;
}

const WIDTH = 640;
const HEIGHT = 400;
const SPAWN_RADIUS = 3000;
const VALIDATED_VIEWS = 4;

function median(values: number[]): number {
  const sorted = values.slice().sort((a, b) => a - b);
  return sorted[Math.floor(sorted.length / 2)];
}

function createRandom(seed: number): () => number {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = Math.imul(state ^ (state >>> 15), state | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function glName(gl: WebGLRenderingContext | WebGL2RenderingContext): string {
  const debug = gl.getExtension('WEBGL_debug_renderer_info');
  return String(gl.getParameter(debug === null ? gl.RENDERER : debug.UNMASKED_RENDERER_WEBGL));
}

/** Local-space sphere test of every active visible ID with three.js `Frustum` and `Sphere.applyMatrix4`. */
function referenceSelection(mesh: InstancedMesh2, camera: Camera, bounds: Sphere): number[] {
  const projScreen = new Matrix4().multiplyMatrices(camera.projectionMatrix, camera.matrixWorldInverse).multiply(mesh.matrixWorld);
  const frustum = new Frustum().setFromProjectionMatrix(projScreen, camera.coordinateSystem, camera.reversedDepth);
  const sphere = new Sphere();
  const matrix = new Matrix4();
  const selection: number[] = [];
  for (let id = 0; id < mesh._instanceIdEnd; id++) {
    if (!mesh.getActiveAndVisibilityAt(id)) continue;
    if (frustum.intersectsSphere(sphere.copy(bounds).applyMatrix4(mesh.getMatrixAt(id, matrix)))) selection.push(id);
  }
  return selection;
}

/** Local-space box test of every active visible ID with three.js `Frustum` and `Box3.applyMatrix4`, boxes expanded by `margin`. */
function referenceBoxSelection(mesh: InstancedMesh2, camera: Camera, bounds: Box3, margin: number, rounding = 0): number[] {
  const projScreen = new Matrix4().multiplyMatrices(camera.projectionMatrix, camera.matrixWorldInverse).multiply(mesh.matrixWorld);
  const frustum = new Frustum().setFromProjectionMatrix(projScreen, camera.coordinateSystem, camera.reversedDepth);
  const box = new Box3();
  const matrix = new Matrix4();
  const selection: number[] = [];
  for (let id = 0; id < mesh._instanceIdEnd; id++) {
    if (!mesh.getActiveAndVisibilityAt(id)) continue;
    box.copy(bounds).applyMatrix4(mesh.getMatrixAt(id, matrix)).expandByScalar(margin);
    const { min, max } = box;
    min.set(min.x - Math.abs(min.x) * rounding, min.y - Math.abs(min.y) * rounding, min.z - Math.abs(min.z) * rounding);
    max.set(max.x + Math.abs(max.x) * rounding, max.y + Math.abs(max.y) * rounding, max.z + Math.abs(max.z) * rounding);
    if (frustum.intersectsBox(box)) selection.push(id);
  }
  return selection;
}

/** Relative growth that bounds the float32 rounding of BVH leaf boxes, which round outward. */
const LEAF_ROUNDING = 2 ** -20;

/**
 * What a sample times. 'cull': `performFrustumCulling`. 'adapter': `prepareSelection` of every drawn object (the mesh, or each
 * LOD level), with the sort phase when sorting is on. 'radix': `sortInstances` of a fresh selection only (selection outside
 * timing). 'draws': `prepareDraw` of two draws of a fresh selection sorted for a transparent draw, the second one opaque when
 * `mixed`.
 */
type VariantKind = 'cull' | 'adapter' | 'radix' | 'draws';

/** Sorting of the drawn objects: none, all, or every LOD level except the coarsest. */
type SortMode = 'off' | 'on' | 'coarsest-off';

interface Variant {
  name: string;
  mesh: InstancedMesh2;
  bvh: InstancedBVH | null;
  accurateCulling: boolean;
  /** LOD hysteresis applied to every level before the samples of the variant; `null` without levels. */
  hysteresis: number | null;
  /** Whether a second LOD camera with the same view selects before each measured selection, outside timing. */
  secondCamera: boolean;
  kind: VariantKind;
  sort: SortMode;
  /** Per-object culling; `false` selects every available ID. */
  culled: boolean;
  /** For 'draws': whether the second draw consumes the other direction. */
  mixed: boolean;
}

/** Drawn objects of a mesh: its LOD levels, or the mesh itself. */
function drawnObjects(mesh: InstancedMesh2): InstancedMesh2[] {
  const levels = mesh.LODInfo?.render?.levels;
  return levels === undefined ? [mesh] : levels.map((level) => level.object);
}

function applyVariant(variant: Variant): void {
  variant.mesh.bvh = variant.bvh;
  if (variant.bvh !== null) variant.bvh.accurateCulling = variant.accurateCulling;
  if (variant.hysteresis !== null) variant.mesh.updateAllLOD(undefined, variant.hysteresis);
  variant.mesh._perObjectFrustumCulled = variant.culled;
  const objects = drawnObjects(variant.mesh);
  for (let i = 0; i < objects.length; i++) {
    objects[i].sortObjects = variant.sort === 'on' || (variant.sort === 'coarsest-off' && i < objects.length - 1);
  }
}

/** World-space view depth of an ID, with three.js math: owner geometry sphere center through the instance and world matrices. */
function referenceDepth(mesh: InstancedMesh2, camera: Camera, id: number, matrix: Matrix4, point: Vector3, cameraPosition: Vector3, forward: Vector3): number {
  const sphere = mesh.geometry.boundingSphere;
  if (sphere === null) throw new Error('Missing geometry bounding sphere');
  return point.copy(sphere.center).applyMatrix4(mesh.getMatrixAt(id, matrix)).applyMatrix4(mesh.matrixWorld).sub(cameraPosition).dot(forward);
}

/** Fails unless the drawn prefix of `object` is ordered by reference depth of its owner, up to float32 key precision. */
function validateOrder(owner: InstancedMesh2, object: InstancedMesh2, camera: Camera, descending: boolean, name: string): void {
  const matrix = new Matrix4();
  const point = new Vector3();
  const cameraPosition = new Vector3().setFromMatrixPosition(camera.matrixWorld);
  const forward = camera.getWorldDirection(new Vector3());
  const ids = object._indexBuffer.array;
  let previous = descending ? Infinity : -Infinity;
  for (let slot = 0; slot < object.count; slot++) {
    const depth = referenceDepth(owner, camera, ids[slot], matrix, point, cameraPosition, forward);
    const tolerance = 2.5e-7 * Math.max(Math.abs(depth), Math.abs(previous === Infinity || previous === -Infinity ? 0 : previous)) + 1e-9;
    if (descending ? depth > previous + tolerance : depth < previous - tolerance) throw new Error(`${name}: slot ${String(slot)} out of depth order`);
    previous = depth;
  }
}

/**
 * Independent LOD reference: sphere test of the union of the level geometry spheres, metric of the owner geometry sphere in world
 * space from the camera (distance, or the fraction of the view height for screen size), three.js threshold walk without hysteresis.
 * Returns the level of each selected ID, or of every available ID without `cull`.
 */
function referenceLevels(mesh: InstancedMesh2, camera: PerspectiveCamera, distanceMetric: boolean, cull: boolean): Map<number, number> {
  const info = mesh.LODInfo;
  if (info === null || info.render === null) throw new Error('Missing LOD levels');
  const levels = info.render.levels;
  const union = new Sphere();
  union.makeEmpty();
  for (const object of info.objects) {
    object.geometry.computeBoundingSphere();
    union.union(object.geometry.boundingSphere as Sphere);
  }
  const metricSphere = mesh.geometry.boundingSphere as Sphere;
  const projScreen = new Matrix4().multiplyMatrices(camera.projectionMatrix, camera.matrixWorldInverse).multiply(mesh.matrixWorld);
  const frustum = new Frustum().setFromProjectionMatrix(projScreen, camera.coordinateSystem, camera.reversedDepth);
  const cameraPosition = new Vector3().setFromMatrixPosition(camera.matrixWorld);
  const sphere = new Sphere();
  const matrix = new Matrix4();
  const result = new Map<number, number>();
  for (let id = 0; id < mesh._instanceIdEnd; id++) {
    if (!mesh.getActiveAndVisibilityAt(id)) continue;
    mesh.getMatrixAt(id, matrix);
    if (cull && !frustum.intersectsSphere(sphere.copy(union).applyMatrix4(matrix))) continue;
    const distance = metricSphere.center.clone().applyMatrix4(matrix).applyMatrix4(mesh.matrixWorld).distanceTo(cameraPosition);
    const value = distanceMetric
      ? distance / camera.zoom
      : metricSphere.radius * matrix.getMaxScaleOnAxis() * mesh.matrixWorld.getMaxScaleOnAxis() * camera.zoom / (distance * Math.tan(camera.fov * Math.PI / 360));
    let level = 0;
    for (let i = 1; i < levels.length && (distanceMetric ? value >= levels[i].metric : value <= levels[i].metric); i++) level = i;
    result.set(id, level);
  }
  return result;
}

/** Fails unless every reference ID is drawn by exactly one level, the reference level or (with hysteresis) the next one. */
function validateLevels(mesh: InstancedMesh2, expected: Map<number, number>, hysteresis: boolean, name: string): void {
  const info = mesh.LODInfo;
  if (info === null || info.render === null) throw new Error('Missing LOD levels');
  let drawn = 0;
  info.render.levels.forEach((level, index) => {
    const object = level.object;
    for (const id of object._indexBuffer.array.subarray(0, object.count)) {
      const reference = expected.get(id);
      if (reference === undefined || (index !== reference && !(hysteresis && index === reference + 1))) throw new Error(`${name}: ID ${String(id)} drawn by level ${String(index)}`);
      drawn++;
    }
  });
  if (drawn !== expected.size) throw new Error(`${name}: ${String(drawn)} IDs drawn, ${String(expected.size)} expected`);
}

/**
 * CPU time of one per-instance frustum selection (`performFrustumCulling`) on the requested backend, after rendering to the
 * canvas so the backend initializes as in an application. Every validated view is first checked against an independent
 * three.js reference (spheres for linear selection, boxes for BVH selection). BVH cases share the centered mesh, each with its own
 * tree assigned to `bvh` before its samples. Samples of all cases are interleaved, starting from a different case at each view so that
 * no case always follows the same one (cache state); rendering is stopped while sampling.
 */
export async function runCulling(options: CullingOptions): Promise<CullingReport> {
  const renderer = options.backend === 'webgl' ? new WebGLRenderer() : new WebGPURenderer({ forceWebGL: options.backend === 'fallback' });
  renderer.debug.onShaderError = () => {
    throw new Error('Shader compilation failed');
  };
  const errors: string[] = [];
  const scene = new Scene();
  const camera = new PerspectiveCamera(70, WIDTH / HEIGHT, 0.1, SPAWN_RADIUS / 2);
  const secondCamera = new PerspectiveCamera();
  const material = new MeshBasicMaterial();
  const geometries: BufferGeometry[] = [new OctahedronGeometry(1, 1), new OctahedronGeometry(1, 1).translate(0.5, -0.25, 0.75)];
  const names = ['centered geometry', 'off-center geometry'];
  const meshes: InstancedMesh2[] = [];
  const variants: Variant[] = [];
  const position = new Vector3();
  const quaternion = new Quaternion();
  const scale = new Vector3();
  let renderId = 0;

  function setView(step: number): void {
    const angle = step * (Math.PI * 2 / 37);
    camera.position.set(Math.sin(angle) * 10, Math.cos(angle * 3) * 4, Math.cos(angle) * 10);
    camera.lookAt(0, 0, 0);
    camera.updateMatrixWorld();
  }

  /** Selects with a second LOD camera that has the view of `camera`, so that the measured selection is not its first. */
  function selectFromSecondCamera(mesh: InstancedMesh2): void {
    secondCamera.copy(camera);
    secondCamera.updateMatrixWorld();
    mesh.performFrustumCulling(secondCamera);
  }

  try {
    if (renderer instanceof WebGPURenderer) await renderer.init();
    prepareInstancedRenderer(renderer);
    let backend: string = options.backend;
    let gpu: string;
    if ((renderer as { isWebGLRenderer?: boolean }).isWebGLRenderer === true) {
      gpu = glName((renderer as WebGLRenderer).getContext());
    } else {
      const nodeBackend = (renderer as WebGPURenderer).backend as unknown as NodeBackend;
      if (nodeBackend.isWebGPUBackend === true && nodeBackend.device !== undefined) {
        backend = 'webgpu';
        const info = nodeBackend.device.adapterInfo;
        gpu = info === undefined ? 'unknown' : `${info.vendor} ${info.architecture} ${info.description}`.trim();
        nodeBackend.device.addEventListener('uncapturederror', (event) => {
          errors.push(String((event as Event & { error?: { message?: string } }).error?.message));
        });
      } else {
        backend = 'fallback';
        gpu = nodeBackend.gl === undefined ? 'unknown' : glName(nodeBackend.gl);
      }
    }
    if (backend !== options.backend) throw new Error(`Requested ${options.backend}, running ${backend}`);
    renderer.setPixelRatio(1);
    renderer.setSize(WIDTH, HEIGHT);
    document.body.appendChild(renderer.domElement);

    for (let i = 0; i < geometries.length; i++) {
      const random = createRandom(12 + i);
      const mesh = new InstancedMesh2(geometries[i], material, { capacity: options.instances });
      mesh.addInstances(options.instances, (instance) => {
        position.set(random() - 0.5, random() - 0.5, random() - 0.5).normalize().multiplyScalar((random() * 0.95 + 0.05) * SPAWN_RADIUS);
        quaternion.set(random() - 0.5, random() - 0.5, random() - 0.5, random() - 0.5).normalize();
        scale.set(random() * 4 + 1, random() * 4 + 1, random() * 4 + 1);
        instance.position.copy(position);
        instance.quaternion.copy(quaternion);
        instance.scale.copy(scale);
      });
      mesh.computeBoundingSphere();
      meshes.push(mesh);
      scene.add(mesh);
    }

    // Same instances as the centered mesh, with a random 25% removed and 50% hidden: availability decides most iterations.
    const sparseRandom = createRandom(12);
    const sparseMesh = new InstancedMesh2(geometries[0], material, { capacity: options.instances });
    sparseMesh.addInstances(options.instances, (instance) => {
      position.set(sparseRandom() - 0.5, sparseRandom() - 0.5, sparseRandom() - 0.5).normalize().multiplyScalar((sparseRandom() * 0.95 + 0.05) * SPAWN_RADIUS);
      quaternion.set(sparseRandom() - 0.5, sparseRandom() - 0.5, sparseRandom() - 0.5, sparseRandom() - 0.5).normalize();
      scale.set(sparseRandom() * 4 + 1, sparseRandom() * 4 + 1, sparseRandom() * 4 + 1);
      instance.position.copy(position);
      instance.quaternion.copy(quaternion);
      instance.scale.copy(scale);
    });
    const availabilityRandom = createRandom(99);
    for (let id = 0; id < options.instances; id++) {
      const value = availabilityRandom();
      if (value < 0.25) sparseMesh.removeInstances(id);
      else if (value < 0.75) sparseMesh.setVisibilityAt(id, false);
    }
    sparseMesh.computeBoundingSphere();
    scene.add(sparseMesh);

    const lodMeshes: InstancedMesh2[] = [];
    for (const distanceMetric of [true, false, true, true]) {
      const random = createRandom(12);
      const mesh = new InstancedMesh2(geometries[0], material, { capacity: options.instances, useDistanceForLOD: distanceMetric });
      mesh.addInstances(options.instances, (instance) => {
        position.set(random() - 0.5, random() - 0.5, random() - 0.5).normalize().multiplyScalar((random() * 0.95 + 0.05) * SPAWN_RADIUS);
        quaternion.set(random() - 0.5, random() - 0.5, random() - 0.5, random() - 0.5).normalize();
        scale.set(random() * 4 + 1, random() * 4 + 1, random() * 4 + 1);
        instance.position.copy(position);
        instance.quaternion.copy(quaternion);
        instance.scale.copy(scale);
      });
      for (const [index, metric] of (distanceMetric ? [400, 1200] : [0.01, 0.003]).entries()) {
        const levelGeometry = new OctahedronGeometry(1, 1 - index);
        geometries.push(levelGeometry);
        mesh.addLOD(levelGeometry, material, metric);
      }
      mesh.computeBoundingSphere();
      lodMeshes.push(mesh);
      meshes.push(mesh);
      scene.add(mesh);
    }

    const plain = { kind: 'cull', sort: 'off', culled: true, mixed: false } as const;
    for (let i = 0; i < names.length; i++) variants.push({ name: names[i], mesh: meshes[i], bvh: null, accurateCulling: true, hysteresis: null, secondCamera: false, ...plain });
    const adapterCases: { suffix: string; sort: SortMode; culled: boolean }[] = [
      { suffix: 'adapter selection', sort: 'off', culled: true }, { suffix: 'adapter selection, sorted', sort: 'on', culled: true },
      { suffix: 'adapter selection, unculled', sort: 'off', culled: false }, { suffix: 'adapter selection, unculled, sorted', sort: 'on', culled: false }
    ];
    for (const { suffix, sort, culled } of adapterCases) {
      variants.push({ name: `centered geometry, ${suffix}`, mesh: meshes[0], bvh: null, accurateCulling: true, hysteresis: null, secondCamera: false, kind: 'adapter', sort, culled, mixed: false });
    }
    variants.push({ name: 'off-center geometry, adapter selection, sorted', mesh: meshes[1], bvh: null, accurateCulling: true, hysteresis: null, secondCamera: false, kind: 'adapter', sort: 'on', culled: true, mixed: false });
    variants.push({ name: 'off-center geometry, adapter selection', mesh: meshes[1], bvh: null, accurateCulling: true, hysteresis: null, secondCamera: false, kind: 'adapter', sort: 'off', culled: true, mixed: false });
    variants.push({ name: 'centered geometry, order only, radix sortInstances', mesh: meshes[0], bvh: null, accurateCulling: true, hysteresis: null, secondCamera: false, kind: 'radix', sort: 'on', culled: true, mixed: false });
    for (const mixed of [false, true]) {
      variants.push({ name: `centered geometry, two draws of a sorted selection, ${mixed ? 'mixed directions' : 'one direction'}`, mesh: meshes[0], bvh: null, accurateCulling: true, hysteresis: null, secondCamera: false, kind: 'draws', sort: 'on', culled: true, mixed });
    }
    const bvhMesh = meshes[0];
    const bvhCases = [
      { name: 'centered geometry, BVH', margin: 0, accurateCulling: true },
      { name: 'centered geometry, BVH margin 1 accurate', margin: 1, accurateCulling: true },
      { name: 'centered geometry, BVH margin 1 conservative', margin: 1, accurateCulling: false }
    ];
    for (const { name, margin, accurateCulling } of bvhCases) {
      bvhMesh.computeBVH({ margin, accurateCulling });
      variants.push({ name, mesh: bvhMesh, bvh: bvhMesh.bvh, accurateCulling, hysteresis: null, secondCamera: false, ...plain });
      if (margin === 0) {
        variants.push({ name: `${name}, adapter selection`, mesh: bvhMesh, bvh: bvhMesh.bvh, accurateCulling, hysteresis: null, secondCamera: false, kind: 'adapter', sort: 'off', culled: true, mixed: false });
        variants.push({ name: `${name}, adapter selection, sorted`, mesh: bvhMesh, bvh: bvhMesh.bvh, accurateCulling, hysteresis: null, secondCamera: false, kind: 'adapter', sort: 'on', culled: true, mixed: false });
      }
      bvhMesh.disposeBVH();
    }
    meshes.push(sparseMesh);
    variants.push({ name: 'centered geometry, sparse (25% removed, 50% hidden)', mesh: sparseMesh, bvh: null, accurateCulling: true, hysteresis: null, secondCamera: false, ...plain });
    sparseMesh.computeBVH();
    variants.push({ name: 'centered geometry, sparse (25% removed, 50% hidden), BVH', mesh: sparseMesh, bvh: sparseMesh.bvh, accurateCulling: true, hysteresis: null, secondCamera: false, ...plain });
    sparseMesh.disposeBVH();
    const [distanceMesh, screenMesh, hysteresisMesh, twoCameraMesh] = lodMeshes;
    variants.push({ name: 'centered geometry, LOD distance, 3 levels', mesh: distanceMesh, bvh: null, accurateCulling: true, hysteresis: 0, secondCamera: false, ...plain });
    variants.push({ name: 'centered geometry, LOD distance, 3 levels, adapter selection', mesh: distanceMesh, bvh: null, accurateCulling: true, hysteresis: 0, secondCamera: false, kind: 'adapter', sort: 'off', culled: true, mixed: false });
    variants.push({ name: 'centered geometry, LOD distance, 3 levels, adapter selection, sorted', mesh: distanceMesh, bvh: null, accurateCulling: true, hysteresis: 0, secondCamera: false, kind: 'adapter', sort: 'on', culled: true, mixed: false });
    variants.push({ name: 'centered geometry, LOD distance, 3 levels, adapter selection, sorted except the coarsest', mesh: distanceMesh, bvh: null, accurateCulling: true, hysteresis: 0, secondCamera: false, kind: 'adapter', sort: 'coarsest-off', culled: true, mixed: false });
    variants.push({ name: 'centered geometry, LOD distance, 3 levels, hysteresis 0.1', mesh: hysteresisMesh, bvh: null, accurateCulling: true, hysteresis: 0.1, secondCamera: false, ...plain });
    variants.push({ name: 'centered geometry, LOD distance, 3 levels, hysteresis 0.1, 2 LOD cameras', mesh: twoCameraMesh, bvh: null, accurateCulling: true, hysteresis: 0.1, secondCamera: true, ...plain });
    variants.push({ name: 'centered geometry, LOD screen size, 3 levels', mesh: screenMesh, bvh: null, accurateCulling: true, hysteresis: 0, secondCamera: false, ...plain });
    distanceMesh.computeBVH();
    variants.push({ name: 'centered geometry, LOD distance, 3 levels, BVH', mesh: distanceMesh, bvh: distanceMesh.bvh, accurateCulling: true, hysteresis: 0, secondCamera: false, ...plain });
    distanceMesh.disposeBVH();
    hysteresisMesh.updateAllLOD(undefined, 0.1);
    twoCameraMesh.updateAllLOD(undefined, 0.1);
    selectFromSecondCamera(twoCameraMesh);

    if (options.cases.length > 0) {
      const kept = variants.filter((variant) => options.cases.some((text) => variant.name.includes(text)));
      if (kept.length === 0) throw new Error(`No case name contains ${options.cases.join(' or ')}`);
      variants.length = 0;
      variants.push(...kept);
    }

    for (let step = 0; step < options.warmup; step++) {
      setView(step);
      applyVariant(variants[step % variants.length]);
      renderer.render(scene, camera);
    }

    /**
     * Untimed preparation of a sample: adapter variants never reuse a cached selection, and the variants that time only ordering
     * or draws get a fresh selection.
     */
    function prepareSample(variant: Variant): void {
      const mesh = variant.mesh;
      if (variant.kind === 'adapter' || variant.kind === 'draws') mesh._selectionVersion++;
      if (variant.kind === 'radix') {
        mesh.performFrustumCulling(camera);
        mesh._sortedIndexVersion = -1;
      } else if (variant.kind === 'draws') {
        mesh._adapter.prepareSelection(camera, ++renderId, camera, true);
      }
    }

    /** The timed operation of a variant. */
    function measure(variant: Variant): void {
      const mesh = variant.mesh;
      switch (variant.kind) {
        case 'cull':
          mesh.performFrustumCulling(camera);
          break;
        case 'adapter': {
          const objects = drawnObjects(mesh);
          renderId++;
          for (let i = 0; i < objects.length; i++) objects[i]._adapter.prepareSelection(camera, renderId, camera, false);
          break;
        }
        case 'radix':
          mesh.sortInstances(camera, false);
          break;
        case 'draws':
          mesh._adapter.prepareDraw(true);
          mesh._adapter.prepareDraw(!variant.mixed);
          break;
      }
    }

    /** Checks the order written by the sorting variants; selection membership is checked by the reference of the plain variants. */
    function validateSorted(variant: Variant): void {
      const mesh = variant.mesh;
      if (variant.kind === 'draws') {
        const buffer = mesh._indexBuffer;
        const storage = buffer.adapter as unknown as { reverseNode?: { value: number } };
        if (storage.reverseNode === undefined) {
          validateOrder(mesh, mesh, camera, buffer.reversed, variant.name);
          if (buffer.reversed === variant.mixed) throw new Error(`${variant.name}: the CPU prefix is not in the direction of the last draw`);
        } else {
          validateOrder(mesh, mesh, camera, true, variant.name);
          if (storage.reverseNode.value !== (variant.mixed ? 1 : 0)) throw new Error(`${variant.name}: wrong reversed read`);
        }
        return;
      }
      const objects = drawnObjects(mesh);
      for (let i = 0; i < objects.length; i++) {
        if (variant.kind !== 'adapter' || objects[i].sortObjects) validateOrder(mesh, objects[i], camera, false, variant.name);
      }
    }

    for (let view = 0; view < VALIDATED_VIEWS; view++) {
      setView(view);
      for (const variant of variants) {
        applyVariant(variant);
        const mesh = variant.mesh;
        const geometry = mesh.geometry;
        if (variant.kind !== 'cull') {
          prepareSample(variant);
          measure(variant);
          const before = drawnObjects(mesh).map((object) => Array.from(object._indexBuffer.array.subarray(0, object.count)).sort((a, b) => a - b));
          if (variant.sort !== 'off') validateSorted(variant);
          if (!variant.culled) {
            const available: number[] = [];
            for (let id = 0; id < mesh._instanceIdEnd; id++) if (mesh.getActiveAndVisibilityAt(id)) available.push(id);
            if (before[0].length !== available.length || !available.every((id, slot) => before[0][slot] === id)) throw new Error(`${variant.name}: unculled selection differs from the available IDs`);
            continue;
          }
          // Same membership as an unsorted selection of the same view, itself checked by the plain variants.
          mesh.performFrustumCulling(camera);
          const after = drawnObjects(mesh).map((object) => Array.from(object._indexBuffer.array.subarray(0, object.count)).sort((a, b) => a - b));
          if (JSON.stringify(before) !== JSON.stringify(after)) throw new Error(`${variant.name}: membership differs from the unsorted selection in view ${String(view)}`);
          continue;
        }
        if (variant.hysteresis !== null) {
          const reference = referenceLevels(mesh, camera, mesh.useDistanceForLOD, variant.bvh === null);
          if (variant.secondCamera) selectFromSecondCamera(mesh);
          mesh.performFrustumCulling(camera);
          // BVH membership is validated by the BVH cases (boxes); here only the levels of the IDs the BVH selected.
          const drawnIds = new Set<number>();
          for (const { object } of mesh.LODInfo?.render?.levels ?? []) for (const id of object._indexBuffer.array.subarray(0, object.count)) drawnIds.add(id);
          const reachable = variant.bvh === null ? reference : new Map([...reference].filter(([id]) => drawnIds.has(id)));
          if (reachable.size === 0 || reachable.size === options.instances) throw new Error(`${variant.name}: trivial selection in view ${String(view)}`);
          validateLevels(mesh, reachable, variant.hysteresis > 0, variant.name);
          continue;
        }
        let expected: number[];
        // BVH leaves are conservative float32 boxes: the selection holds every reference ID and only IDs within their rounding.
        let allowed: Set<number> | null = null;
        if (variant.bvh === null) {
          const bounds = geometry.boundingSphere;
          if (bounds === null) throw new Error('Missing geometry bounding sphere');
          expected = referenceSelection(mesh, camera, bounds);
        } else {
          const bounds = geometry.boundingBox;
          if (bounds === null) throw new Error('Missing geometry bounding box');
          const margin = variant.accurateCulling ? 0 : variant.bvh.margin;
          expected = referenceBoxSelection(mesh, camera, bounds, margin);
          allowed = new Set(referenceBoxSelection(mesh, camera, bounds, margin, LEAF_ROUNDING));
        }
        mesh.performFrustumCulling(camera);
        const actual = Array.from(mesh._indexBuffer.array.subarray(0, mesh.count));
        if (expected.length === 0 || expected.length === options.instances) throw new Error(`${variant.name}: trivial selection in view ${view}`);
        if (allowed === null) {
          if (actual.length !== expected.length || !expected.every((id, slot) => actual[slot] === id)) throw new Error(`${variant.name}: selection differs from the reference in view ${view}`);
        } else {
          const selected = new Set(actual);
          if (selected.size !== actual.length || !expected.every((id) => selected.has(id)) || !actual.every((id) => allowed.has(id))) {
            throw new Error(`${variant.name}: selection differs from the reference in view ${view}`);
          }
        }
      }
    }

    const samples: number[][] = variants.map(() => []);
    const selected: number[] = variants.map(() => 0);
    for (let sample = 0; sample < options.samples; sample++) {
      setView(VALIDATED_VIEWS + sample);
      for (let k = 0; k < variants.length; k++) {
        const i = (sample + k) % variants.length;
        const variant = variants[i];
        applyVariant(variant);
        const mesh = variant.mesh;
        if (variant.secondCamera) selectFromSecondCamera(mesh);
        prepareSample(variant);
        const start = performance.now();
        measure(variant);
        samples[i].push(performance.now() - start);
        const objects = variant.hysteresis === null || variant.kind === 'adapter' ? drawnObjects(mesh) : mesh.LODInfo?.objects ?? [];
        for (const object of objects) selected[i] += object.count;
      }
    }

    return {
      userAgent: navigator.userAgent,
      backend,
      gpu,
      errors,
      cases: variants.map((variant, i) => {
        const ms = median(samples[i]);
        return {
          name: variant.name,
          ms: { median: ms, min: Math.min(...samples[i]), max: Math.max(...samples[i]) },
          nsPerInstance: ms * 1e6 / options.instances,
          selected: Math.round(selected[i] / options.samples)
        };
      })
    };
  } finally {
    for (const mesh of meshes) {
      for (const object of mesh.LODInfo?.objects ?? [mesh]) {
        object._adapter.dispose();
        object._indexBuffer.adapter.dispose();
      }
      mesh._matrixBuffer.adapter.dispose();
    }
    uninstallInstancedRenderer();
    for (const geometry of geometries) geometry.dispose();
    material.dispose();
    await renderer.dispose();
  }
}

Object.assign(window, { runCulling });
