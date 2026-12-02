import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { Bone, BoxGeometry, BufferGeometry, Float32BufferAttribute, Group, Matrix4, Mesh, MeshBasicMaterial, Raycaster, Skeleton, SkinnedMesh, Uint16BufferAttribute, Vector3 } from 'three';
import type { Intersection, Material } from 'three';
import { WebGPUBackend, WebGPURenderer } from 'three/webgpu';
import { InstancedMesh2, prepareInstancedRenderer, uninstallInstancedRenderer } from '../../src/index.js';
import type { InstancedMesh2Params } from '../../src/index.js';
import type { InstanceBuffer } from '../../src/core/InstanceBuffer.js';
import { classicRenderer } from '../helpers/classicRenderer.js';
import { nodeBackend, nodeRendererCache } from '../helpers/nodeRendererCache.js';
import { prepareBufferContext } from '../helpers/prepareBufferContext.js';
import { getMorphTargetCount, hasMorphAttributes } from '../../src/utils/morphAttributes.js';
import { expectSkinSphereHits, expectSpheresContain } from '../helpers/skinning.js';
import { expectListed, listedIds } from '../helpers/changeList.js';

const meshes: InstancedMesh2[] = [];
const resources: Array<BufferGeometry | Material> = [];

beforeEach(prepareBufferContext);
afterEach(() => {
  for (const mesh of meshes) {
    for (const object of mesh.LODInfo?.objects ?? [mesh]) {
      object._adapter.dispose();
      object._indexBuffer.adapter.dispose();
    }
    mesh._matrixBuffer.adapter.dispose();
    mesh._colorBuffer?.adapter.dispose();
    morphBuffer(mesh)?.adapter.dispose();
    (mesh as unknown as { _boneBuffer: InstanceBuffer | null })._boneBuffer?.adapter.dispose();
  }
  for (const resource of resources) resource.dispose();
  meshes.length = 0;
  resources.length = 0;
  vi.restoreAllMocks();
  uninstallInstancedRenderer();
});

/**
 * Strip along y (from -1 to 1) with `targets` morph targets: even targets bend the top along x, odd ones widen the strip, every
 * third one moves the top along z. Relative deltas or absolute positions.
 */
function morphGeometry(relative: boolean, targets = 2): BoxGeometry {
  const geometry = new BoxGeometry(0.4, 2, 0.4, 1, 4, 1);
  const position = geometry.getAttribute('position');
  const list: Float32BufferAttribute[] = [];
  for (let t = 0; t < targets; t++) {
    const data = new Float32Array(position.count * 3);
    for (let i = 0; i < position.count; i++) {
      const x = position.getX(i);
      const y = position.getY(i);
      const z = position.getZ(i);
      const dx = t % 2 === 0 ? 0.5 * (y + 1) * (1 + t * 0.1) : 1.5 * x;
      const dz = t % 3 === 2 ? 0.3 * (y + 1) : 0;
      data[i * 3] = relative ? dx : x + dx;
      data[i * 3 + 1] = relative ? 0 : y;
      data[i * 3 + 2] = relative ? dz : z + dz;
    }
    list.push(new Float32BufferAttribute(data, 3));
  }
  geometry.morphAttributes.position = list;
  geometry.morphTargetsRelative = relative;
  resources.push(geometry);
  return geometry;
}

/** Adds skinning to every vertex on bone 0. */
function skinAll(geometry: BufferGeometry): BufferGeometry {
  const count = geometry.getAttribute('position').count;
  const weights = new Float32Array(count * 4);
  for (let i = 0; i < count; i++) weights[i * 4] = 1;
  geometry.setAttribute('skinIndex', new Uint16BufferAttribute(new Uint16Array(count * 4), 4));
  geometry.setAttribute('skinWeight', new Float32BufferAttribute(weights, 4));
  return geometry;
}

function material(): MeshBasicMaterial {
  const result = new MeshBasicMaterial();
  resources.push(result);
  return result;
}

function create(geometry: BufferGeometry, options: InstancedMesh2Params = {}, count = 0): InstancedMesh2 {
  const mesh = new InstancedMesh2(geometry, material(), { capacity: 4, ...options });
  meshes.push(mesh);
  if (count > 0) mesh.addInstances(count);
  return mesh;
}

function morphBuffer(mesh: InstancedMesh2): InstanceBuffer | null {
  return (mesh as unknown as { _morphBuffer: InstanceBuffer | null })._morphBuffer;
}

/** A source mesh carrying the given influences. */
function source(weights: readonly number[]): Mesh {
  const result = new Mesh();
  result.morphTargetInfluences = weights.slice();
  return result;
}

function weightsAt(mesh: InstancedMesh2, id: number, length: number): number[] {
  return mesh.getMorphAt(id, source(new Array<number>(length).fill(-1))).morphTargetInfluences as number[];
}

function float32(values: readonly number[]): number[] {
  return values.map((value) => Math.fround(value));
}

describe('morph weights', () => {
  it('stores independent weights per instance and reads them into the target', () => {
    const mesh = create(morphGeometry(true, 3), {}, 3);
    mesh.setMorphAt(0, source([0.1, 0.2, 0.3]));
    mesh.setMorphAt(2, source([-0.5, 1.5, 0.75]));
    const target = source([9, 9, 9]);
    expect(mesh.getMorphAt(2, target)).toBe(target);
    expect(target.morphTargetInfluences).toEqual(float32([-0.5, 1.5, 0.75]));
    expect(weightsAt(mesh, 0, 3)).toEqual(float32([0.1, 0.2, 0.3]));
    expect(weightsAt(mesh, 1, 3)).toEqual([0, 0, 0]);
  });

  it('reads into a reused temporary mesh sized to the weight count without a target', () => {
    const mesh = create(morphGeometry(false, 3), {}, 2);
    mesh.setMorphAt(1, source([0.25, 0.5, 0.125]));
    const first = mesh.getMorphAt(1);
    expect(first.morphTargetInfluences).toEqual([0.25, 0.5, 0.125]);
    const second = mesh.getMorphAt(0);
    expect(second).toBe(first);
    expect(second.morphTargetInfluences).toEqual([0, 0, 0]);
  });

  it('creates the influences array of a target mesh without one', () => {
    const mesh = create(morphGeometry(true, 3), {}, 1);
    mesh.setMorphAt(0, source([0.5, 0.25, 0.125]));
    const target = new Mesh();
    expect(mesh.getMorphAt(0, target).morphTargetInfluences).toEqual([0.5, 0.25, 0.125]);
  });

  it('never misaligns neighbors when the influence count differs from the stored one', () => {
    const mesh = create(morphGeometry(true, 3), {}, 3);
    mesh.setMorphAt(0, source([0.5, 0.5, 0.5]));
    mesh.setMorphAt(1, source([0.5, 0.5, 0.5]));
    mesh.setMorphAt(2, source([0.5, 0.5, 0.5]));
    mesh.setMorphAt(1, source([0.25, 0.75]));
    expect(weightsAt(mesh, 1, 3)).toEqual([0.25, 0.75, 0]);
    mesh.setMorphAt(1, source([0.125, 0.25, 0.375, 0.5, 0.625]));
    expect(weightsAt(mesh, 1, 3)).toEqual([0.125, 0.25, 0.375]);
    expect(weightsAt(mesh, 0, 3)).toEqual([0.5, 0.5, 0.5]);
    expect(weightsAt(mesh, 2, 3)).toEqual([0.5, 0.5, 0.5]);
    expect(weightsAt(mesh, 1, 5)).toEqual([0.125, 0.25, 0.375, 0, 0]);
    expect(weightsAt(mesh, 1, 2)).toEqual([0.125, 0.25]);
  });

  it('rejects reading before setMorphAt and a first write without influences, creating no storage', () => {
    const mesh = create(morphGeometry(true), {}, 1);
    expect(() => mesh.getMorphAt(0)).toThrow(/setMorphAt/);
    expect(() => mesh.getMorphAt(0, source([0, 0]))).toThrow(/setMorphAt/);
    expect(() => {
      mesh.setMorphAt(0, new Mesh());
    }).toThrow(RangeError);
    expect(() => {
      mesh.setMorphAt(0, source([]));
    }).toThrow(RangeError);
    expect(morphBuffer(mesh)).toBeNull();
  });

  it('writes and reads through entities, with and without the entity array', () => {
    const persistent = create(morphGeometry(true), { createEntityArray: true }, 2);
    const instances = persistent.instances ?? [];
    instances[1].morph = source([0.25, 0.5]);
    expect(instances[1].morph.morphTargetInfluences).toEqual([0.25, 0.5]);
    expect(weightsAt(persistent, 0, 2)).toEqual([0, 0]);

    const temporary = create(morphGeometry(true), {}, 0);
    temporary.addInstances(2, (instance, id) => {
      instance.morph = source([id, 0.5]);
    });
    expect(weightsAt(temporary, 1, 2)).toEqual([1, 0.5]);
    temporary.updateInstances((instance) => {
      expect(instance.morph.morphTargetInfluences).toEqual([instance.id, 0.5]);
    });
  });

  it('uses padded rows of four weights', () => {
    const mesh = create(morphGeometry(true, 5), { capacity: 3 }, 1);
    mesh.setMorphAt(0, source([1, 2, 3, 4, 5]));
    const buffer = morphBuffer(mesh) as InstanceBuffer;
    expect(buffer.itemSize).toBe(8);
    expect(Array.from(buffer.array.subarray(0, 8))).toEqual([1, 2, 3, 4, 5, 0, 0, 0]);
  });
});

describe('morph attribute helpers', () => {
  it('detects position, normal and color targets and counts them as three.js', () => {
    const attribute = new Float32BufferAttribute(new Float32Array(3), 3);
    const cases: Array<[BufferGeometry['morphAttributes'], boolean, number]> = [
      [{}, false, 0], [{ position: [attribute, attribute] }, true, 2], [{ normal: [attribute] }, true, 1], [{ color: [attribute, attribute, attribute] }, true, 3]
    ];
    for (const [morphAttributes, has, count] of cases) {
      const geometry = new BufferGeometry();
      geometry.morphAttributes = morphAttributes;
      expect(hasMorphAttributes(geometry)).toBe(has);
      expect(getMorphTargetCount(geometry)).toBe(count);
    }
  });
});

describe('morph lifecycle and storage', () => {
  it('zeroes new, reused and grown IDs and preserves weights across growth and shrink', () => {
    const mesh = create(morphGeometry(true, 3), { capacity: 1 }, 1);
    mesh.setMorphAt(0, source([0.5, 0.25, 0.125]));
    for (const capacity of [2, 3, 17, 65, 200]) {
      mesh.resizeCapacity(capacity);
      expect(weightsAt(mesh, 0, 3)).toEqual([0.5, 0.25, 0.125]);
      expect(weightsAt(mesh, capacity - 1, 3)).toEqual([0, 0, 0]);
    }
    const buffer = morphBuffer(mesh) as InstanceBuffer;
    expect(Array.from(buffer.array.subarray(buffer.itemSize)).every((value) => value === 0)).toBe(true);
    mesh.addInstances(150);
    mesh.setMorphAt(150, source([1, 1, 1]));
    mesh.removeInstances(150);
    mesh.addInstances(1);
    expect(weightsAt(mesh, 150, 3)).toEqual([0, 0, 0]);
    mesh.resizeCapacity(151);
    expect(weightsAt(mesh, 0, 3)).toEqual([0.5, 0.25, 0.125]);
  });

  it('marks only the written range and never touches the BVH or the bounds', () => {
    const mesh = create(morphGeometry(true), { capacity: 40000 }, 200);
    mesh.setMorphAt(0, source([0, 0]));
    mesh.computeBVH();
    mesh.computeBoundingSphere();
    const sphere = mesh.boundingSphere;
    const move = vi.spyOn(mesh.bvh as NonNullable<typeof mesh.bvh>, 'move');
    const buffer = morphBuffer(mesh) as InstanceBuffer;
    buffer.partialUpdate = true;
    for (const id of [150, 3, 199]) {
      const logged = listedIds(buffer);
      const version = buffer.version;
      mesh.setMorphAt(id, source([0.5, 0.25]));
      expect(buffer.version).toBe(version + 1);
      expectListed(buffer, logged, id);
    }
    expect(move).not.toHaveBeenCalled();
    expect(mesh.boundingSphere).toBe(sphere);
  });

  it('shares the weights of the owner with LOD levels and invalidates their shaders once', () => {
    const owner = create(morphGeometry(true), { capacity: 4 }, 2);
    owner.addLOD(morphGeometry(false, 1), material(), 10);
    const level = (owner.LODInfo?.objects ?? [])[1];
    const invalidations = [vi.spyOn(owner._adapter, 'invalidateShader'), vi.spyOn(level._adapter, 'invalidateShader')];
    level.setMorphAt(1, source([0.25, 0.5]));
    expect(morphBuffer(level)).toBe(morphBuffer(owner));
    expect(weightsAt(owner, 1, 2)).toEqual([0.25, 0.5]);
    expect(weightsAt(level, 1, 2)).toEqual([0.25, 0.5]);
    owner.setMorphAt(0, source([1, 0]));
    for (const spy of invalidations) expect(spy).toHaveBeenCalledTimes(1);
    owner.addLOD(morphGeometry(true), material(), 20);
    expect(morphBuffer((owner.LODInfo?.objects ?? [])[2])).toBe(morphBuffer(owner));
    owner.resizeCapacity(40);
    expect(morphBuffer(level)).toBe(morphBuffer(owner));
    expect(weightsAt(level, 1, 2)).toEqual([0.25, 0.5]);
  });
});

describe('morph storage limits', () => {
  beforeEach(() => {
    uninstallInstancedRenderer();
    prepareInstancedRenderer(Object.assign(classicRenderer(), { capabilities: { maxTextures: 16, maxTextureSize: 64 } }));
  });

  it('rejects weights and growth beyond the texture size, leaving state intact', () => {
    const wide = create(morphGeometry(true, 64), { capacity: 300 }, 1);
    expect(() => {
      wide.setMorphAt(0, source(new Array<number>(64).fill(0.5)));
    }).toThrow(RangeError);
    expect(morphBuffer(wide)).toBeNull();

    const mesh = create(morphGeometry(true, 32), { capacity: 512 }, 1);
    const weights = new Array<number>(32).fill(0).map((_, i) => i / 32);
    mesh.setMorphAt(0, source(weights));
    const matrixLength = mesh._matrixBuffer.array.length;
    expect(() => mesh.resizeCapacity(513)).toThrow(RangeError);
    expect(mesh.capacity).toBe(512);
    expect(mesh._matrixBuffer.array.length).toBe(matrixLength);
    expect(weightsAt(mesh, 0, 32)).toEqual(weights);
  });
});

describe('morph storage limits on native WebGPU', () => {
  beforeEach(() => {
    uninstallInstancedRenderer();
    const backend = Object.assign(nodeBackend(WebGPUBackend.prototype) as WebGPUBackend, {
      isWebGPUBackend: true, device: { limits: { maxStorageBufferBindingSize: 1024 } }
    });
    prepareInstancedRenderer(Object.assign(Object.create(WebGPURenderer.prototype) as WebGPURenderer, nodeRendererCache(), {
      backend, init: vi.fn(), dispose: vi.fn()
    }));
  });

  it('rejects growth beyond the storage binding size, leaving state intact', () => {
    const mesh = create(morphGeometry(true, 32), { capacity: 8 }, 1);
    const weights = new Array<number>(32).fill(0).map((_, i) => i / 32);
    mesh.setMorphAt(0, source(weights));
    expect(() => mesh.resizeCapacity(9)).toThrow(RangeError);
    expect(mesh.capacity).toBe(8);
    expect(mesh._matrixBuffer.array.length).toBe(8 * 12);
    expect(weightsAt(mesh, 0, 32)).toEqual(weights);
  });
});

describe('morphed skin bounding box', () => {
  it.each([true, false])('contains every skinned morphed vertex for weights in [0, 1] (relative=%s)', (relative) => {
    const geometry = skinAll(morphGeometry(relative));
    const bone = new Bone();
    const skeleton = new Skeleton([bone]);
    bone.rotation.set(0.3, 0.7, 0.4);
    bone.position.x = 0.2;
    bone.updateMatrixWorld(true);
    const mesh = create(geometry, {}, 1);
    mesh.updateMatrixWorld();
    mesh.initSkeleton(skeleton);
    const box = mesh.skinBoundingBox;
    if (box === null) throw new Error('Missing skin box');
    const reference = new SkinnedMesh(geometry);
    reference.bind(skeleton, new Matrix4());
    reference.bindMatrixInverse.identity();
    const samples = relative ? [[1, 1], [1, 0], [0, 1], [0.5, 0.7]] : [[1, 0], [0, 1], [0.5, 0.5], [0.2, 0.3]];
    const outside: number[][] = [];
    const point = new Vector3();
    const expanded = box.clone().expandByScalar(1e-4);
    for (const weights of samples) {
      reference.morphTargetInfluences = weights;
      for (let i = 0, l = geometry.getAttribute('position').count; i < l; i++) {
        if (!expanded.containsPoint(reference.getVertexPosition(i, point))) outside.push([...weights, i]);
      }
    }
    expect(outside).toEqual([]);
  });
});

describe('morphed raycasting', () => {
  interface Hit { id: number | undefined; distance: number; point: number[]; faceIndex: number | null | undefined }

  function sortHits(hits: Hit[]): Hit[] {
    return hits.sort((a, b) => a.distance - b.distance || (a.id ?? -1) - (b.id ?? -1) || (a.faceIndex ?? -1) - (b.faceIndex ?? -1));
  }

  /** Influences the instance is drawn with, sized to the geometry's target count. */
  function drawnWeights(mesh: InstancedMesh2, id: number): number[] {
    if (morphBuffer(mesh) === null) return (mesh.morphTargetInfluences ?? []).slice();
    return weightsAt(mesh, id, (mesh.geometry.morphAttributes.position ?? []).length);
  }

  /** `Mesh.raycast` (or `SkinnedMesh.raycast` posed by `posed`) per instance with its weights. */
  function reference(mesh: InstancedMesh2, raycaster: Raycaster, posed?: (id: number) => SkinnedMesh): Hit[] {
    const hits: Hit[] = [];
    for (let id = 0; id < mesh._instanceIdEnd; id++) {
      if (!mesh.getActiveAndVisibilityAt(id)) continue;
      const ordinary = posed === undefined ? new Mesh(mesh.geometry, mesh.material) : posed(id);
      ordinary.morphTargetInfluences = drawnWeights(mesh, id);
      ordinary.matrixWorld.multiplyMatrices(mesh.matrixWorld, mesh.getMatrixAt(id, new Matrix4()));
      for (const hit of raycaster.intersectObject(ordinary, false)) hits.push({ id, distance: hit.distance, point: hit.point.toArray(), faceIndex: hit.faceIndex });
    }
    return sortHits(hits);
  }

  function actual(mesh: InstancedMesh2, raycaster: Raycaster): Hit[] {
    const hits: Intersection[] = [];
    mesh.raycast(raycaster, hits);
    for (const hit of hits) expect(hit.object).toBe(mesh);
    return sortHits(hits.map((hit) => ({ id: hit.instanceId, distance: hit.distance, point: hit.point.toArray(), faceIndex: hit.faceIndex })));
  }

  function expectHits(actualHits: Hit[], expectedHits: Hit[]): void {
    expect(actualHits.map((hit) => [hit.id, hit.faceIndex])).toEqual(expectedHits.map((hit) => [hit.id, hit.faceIndex]));
    for (let i = 0; i < expectedHits.length; i++) {
      expect(actualHits[i].distance).toBeCloseTo(expectedHits[i].distance, 4);
      for (let k = 0; k < 3; k++) expect(actualHits[i].point[k]).toBeCloseTo(expectedHits[i].point[k], 4);
    }
  }

  /**
   * Casts a grid of rays along z over every instance slot and compares with the reference. Returns the hits whose ray passes
   * outside the unmorphed strip (|x| > 0.2 in instance space), which only the morphed geometry can produce.
   */
  function compareRays(mesh: InstancedMesh2, posed?: (id: number) => SkinnedMesh): number {
    let morphedOnly = 0;
    for (let id = 0; id < mesh._instanceIdEnd; id++) {
      for (const x of [-0.88, -0.61, -0.31, 0.04, 0.29, 0.58, 0.87]) {
        for (const y of [-0.6, 0.1, 0.55, 0.85]) {
          const origin = new Vector3(x, y, 5).applyMatrix4(mesh.getMatrixAt(id, new Matrix4())).applyMatrix4(mesh.matrixWorld);
          const target = new Vector3(x, y, 0).applyMatrix4(mesh.getMatrixAt(id, new Matrix4())).applyMatrix4(mesh.matrixWorld);
          const ray = new Raycaster(origin, target.sub(origin).normalize());
          const expectedHits = reference(mesh, ray, posed);
          if (Math.abs(x) > 0.2) morphedOnly += expectedHits.length;
          expectHits(actual(mesh, ray), expectedHits);
        }
      }
    }
    return morphedOnly;
  }

  function transformedMesh(geometry: BufferGeometry): InstancedMesh2 {
    const parent = new Group();
    parent.position.set(0.5, -0.5, 1);
    parent.rotation.set(0, 0.2, 0.1);
    parent.scale.set(1.5, 1.5, -1.5);
    const mesh = create(geometry, { capacity: 8 }, 4);
    parent.add(mesh);
    for (let id = 0; id < 4; id++) mesh.setMatrixAt(id, new Matrix4().makeTranslation(id * 3 - 4.5, 0, 0));
    parent.updateMatrixWorld(true);
    return mesh;
  }

  it.each([[true, false], [true, true], [false, false], [false, true]])('hits the morphed geometry like Mesh.raycast (relative=%s, BVH=%s)', (relative, bvh) => {
    const mesh = transformedMesh(morphGeometry(relative));
    const weights = relative ? [[1, 0], [0.6, 1], [0, 0.8], [1, 1]] : [[1, 0], [0.4, 0.6], [0, 1], [0.5, 0.5]];
    for (let id = 0; id < 4; id++) mesh.setMorphAt(id, source(weights[id]));
    mesh.setVisibilityAt(3, false);
    mesh.removeInstances(0);
    if (bvh) mesh.computeBVH();
    expect(compareRays(mesh)).toBeGreaterThan(4);
  });

  it('gives zero weight to geometry targets beyond the stored weights', () => {
    const mesh = transformedMesh(morphGeometry(true, 3));
    for (let id = 0; id < 4; id++) mesh.setMorphAt(id, source([0.8, 0.6]));
    expect(compareRays(mesh)).toBeGreaterThan(4);
  });

  it('uses the mesh-level influences before setMorphAt', () => {
    const mesh = transformedMesh(morphGeometry(true));
    mesh.morphTargetInfluences = [1, 0.5];
    expect(compareRays(mesh)).toBeGreaterThan(4);
  });

  it('hits instance spheres containing the geometry morphed before skinning', () => {
    const geometry = skinAll(morphGeometry(true));
    const bone = new Bone();
    const skeleton = new Skeleton([bone]);
    const mesh = transformedMesh(geometry);
    mesh.initSkeleton(skeleton, false);
    const angles = [0.3, -0.5, 0.8, 0.1];
    for (let id = 0; id < 4; id++) {
      bone.rotation.z = angles[id];
      bone.updateMatrixWorld(true);
      mesh.expandSkinBoundingBox();
      mesh.setBonesAt(id);
      mesh.setMorphAt(id, source([id % 2, 0.5]));
    }
    const posed = (id: number): SkinnedMesh => {
      bone.rotation.z = angles[id];
      bone.updateMatrixWorld(true);
      const skinned = new SkinnedMesh(geometry, mesh.material);
      skinned.skeleton = skeleton;
      skinned.bindMatrix.copy(mesh.bindMatrix);
      skinned.bindMatrixInverse.copy(mesh.bindMatrixInverse);
      return skinned;
    };
    let total = 0;
    for (let id = 0; id < mesh._instanceIdEnd; id++) {
      for (const x of [-0.88, -0.31, 0.29, 0.87]) {
        for (const y of [-0.6, 0.55]) {
          const origin = new Vector3(x, y, 5).applyMatrix4(mesh.getMatrixAt(id, new Matrix4())).applyMatrix4(mesh.matrixWorld);
          const target = new Vector3(x, y, 0).applyMatrix4(mesh.getMatrixAt(id, new Matrix4())).applyMatrix4(mesh.matrixWorld);
          const ray = new Raycaster(origin, target.sub(origin).normalize());
          const geometryHits = reference(mesh, ray, posed).map((hit) => ({ id: hit.id as number, distance: hit.distance }));
          total += expectSkinSphereHits(mesh, ray);
          expectSpheresContain(mesh, ray, geometryHits);
        }
      }
    }
    expect(total).toBeGreaterThan(8);
  });
});
