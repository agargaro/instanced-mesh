import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  AnimationClip, AnimationMixer, Bone, Box3, LoopOnce, BoxGeometry, DetachedBindMode, Group, Matrix4, MeshBasicMaterial, Object3D,
  OrthographicCamera, PerspectiveCamera, Quaternion, QuaternionKeyframeTrack, Raycaster, Skeleton, SkinnedMesh, Sphere, Vector3, VectorKeyframeTrack
} from 'three';
import type { BufferGeometry, Intersection, Material } from 'three';
import { WebGPUBackend, WebGPURenderer } from 'three/webgpu';
import { InstancedMesh2, prepareInstancedRenderer, SkeletalAnimationBake, uninstallInstancedRenderer } from '../../src/index.js';
import type { InstancedMesh2Params } from '../../src/index.js';
import type { InstanceBuffer } from '../../src/core/InstanceBuffer.js';
import { classicRenderer } from '../helpers/classicRenderer.js';
import { nodeBackend, nodeRendererCache } from '../helpers/nodeRendererCache.js';
import { prepareBufferContext } from '../helpers/prepareBufferContext.js';
import { expectListed, listedIds } from '../helpers/changeList.js';
import {
  createRig, createSkinnedGeometry, expectBoxClose, expectClose, expectContains, expectSkinSphereHits, expectSpheresContain, identityPose, poseAt, poseSkeleton,
  raycastHits, skinnedVertices, snapshotBones
} from '../helpers/skinning.js';
import type { Rig } from '../helpers/skinning.js';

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
    boneBuffer(mesh)?.adapter.dispose();
  }
  for (const resource of resources) resource.dispose();
  meshes.length = 0;
  resources.length = 0;
  vi.restoreAllMocks();
  uninstallInstancedRenderer();
});

/** Box strip from y = -1 to 1 blending root/mid on the lower half and mid/tip on the upper half. */
function skinnedGeometry(rig: Rig, width = 0.2, weightScale = 1): BoxGeometry {
  const geometry = createSkinnedGeometry(rig, width, weightScale);
  resources.push(geometry);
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

function boneBuffer(mesh: InstancedMesh2): InstanceBuffer | null {
  return (mesh as unknown as { _boneBuffer: InstanceBuffer | null })._boneBuffer;
}

/** Poses the rig with rotations, translations and nonuniform/negative scales. */
function pose(rig: Rig, angle: number, shift = 0): void {
  rig.root.rotation.set(0.1 * angle, 0, 0.5 * angle);
  rig.mid.position.set(shift, 1, 0);
  rig.mid.rotation.set(angle, -0.3 * angle, -angle);
  rig.mid.scale.set(1.3, 0.7, angle < 0 ? -1.1 : 1.1);
  rig.tip.rotation.set(0, angle, 0);
  rig.tip.scale.set(0.5, 1, 2);
}

/**
 * `Skeleton.boneMatrices` of the current bone TRS, computed with `Matrix4` without touching the bones: excluded bones use their
 * `matrix`, parents outside the skeleton their `matrixWorld`, a missing parent identity.
 */
function referencePose(rig: Rig, excluded: ReadonlySet<string> = new Set()): Float32Array {
  const bones = rig.skeleton.bones;
  const worlds = new Map<Object3D, Matrix4>();
  const world = (bone: Bone): Matrix4 => {
    const cached = worlds.get(bone);
    if (cached !== undefined) return cached;
    const parent = bone.parent;
    const parentWorld = parent === null ? new Matrix4() : bones.includes(parent as Bone) ? world(parent as Bone) : parent.matrixWorld;
    const local = excluded.has(bone.name) ? bone.matrix.clone() : new Matrix4().compose(bone.position, bone.quaternion, bone.scale);
    const result = new Matrix4().multiplyMatrices(parentWorld, local);
    worlds.set(bone, result);
    return result;
  };
  const result = new Float32Array(bones.length * 16);
  for (let i = 0; i < bones.length; i++) new Matrix4().multiplyMatrices(world(bones[i]), rig.skeleton.boneInverses[i]).toArray(result, i * 16);
  return result;
}

describe('skinning setup', () => {
  it('starts without a skeleton or bind mode, with identity bind matrices', () => {
    const rig = createRig();
    const mesh = create(skinnedGeometry(rig));
    expect(mesh.skeleton).toBeNull();
    expect('bindMode' in mesh).toBe(false);
    expect(mesh.bindMatrix.equals(new Matrix4())).toBe(true);
    expect(mesh.bindMatrixInverse.equals(new Matrix4())).toBe(true);
    expect(mesh.skinBoundingBox).toBeNull();
    expect(boneBuffer(mesh)).toBeNull();
  });

  it('rejects pose and skin-box methods before initSkeleton', () => {
    const rig = createRig();
    const mesh = create(skinnedGeometry(rig), { createEntityArray: true }, 1);
    const calls: Array<() => unknown> = [
      () => { mesh.setBonesAt(0); },
      () => { mesh.setBoneMatricesAt(0, identityPose(3)); },
      () => mesh.getBoneMatricesAt(0, new Float32Array(48)),
      () => { mesh.copyBonesAt(0, 0); },
      () => mesh.getBoneMatrixAt(0, 0, new Matrix4()),
      () => { mesh.computeSkinBoundingBox(); },
      () => { mesh.expandSkinBoundingBox(); },
      () => { mesh.computeSkinBoundingBoxFromClips([]); },
      () => { (mesh.instances as NonNullable<typeof mesh.instances>)[0].updateBones(); }
    ];
    for (const call of calls) expect(call).toThrow(/initSkeleton/);
  });

  it('rejects a skeleton without bones and skinning on LOD levels', () => {
    const rig = createRig();
    const geometry = skinnedGeometry(rig);
    const mesh = create(geometry, {}, 1);
    expect(() => {
      mesh.initSkeleton(new Skeleton([]));
    }).toThrow(RangeError);
    expect(mesh.skeleton).toBeNull();
    mesh.addLOD(skinnedGeometry(rig, 0.1), material(), 10);
    const level = (mesh.LODInfo as NonNullable<typeof mesh.LODInfo>).objects[1];
    expect(() => {
      level.initSkeleton(rig.skeleton);
    }).toThrow(Error);
    mesh.initSkeleton(rig.skeleton);
    expect(() => {
      level.computeSkinBoundingBox();
    }).toThrow(Error);
    expect(() => {
      level.expandSkinBoundingBox();
    }).toThrow(Error);
    expect(() => {
      level.computeSkinBoundingBoxFromClips([]);
    }).toThrow(Error);
  });

  it('copies the bind matrix and disables bone matrix updates unless asked not to', () => {
    const rig = createRig();
    const mesh = create(skinnedGeometry(rig));
    const bindMatrix = new Matrix4().makeRotationZ(0.3).setPosition(0.5, -0.25, 1);
    mesh.initSkeleton(rig.skeleton, true, bindMatrix);
    expect(mesh.skeleton).toBe(rig.skeleton);
    expect(mesh.bindMatrix).not.toBe(bindMatrix);
    expect(mesh.bindMatrix.equals(bindMatrix)).toBe(true);
    bindMatrix.identity();
    expect(mesh.bindMatrix.equals(bindMatrix)).toBe(false);
    for (const bone of rig.chain) {
      expect(bone.matrixAutoUpdate).toBe(false);
      expect(bone.matrixWorldAutoUpdate).toBe(false);
    }

    const other = createRig();
    const automatic = create(skinnedGeometry(other));
    automatic.initSkeleton(other.skeleton, false);
    expect(automatic.bindMatrix.equals(new Matrix4())).toBe(true);
    for (const bone of other.chain) {
      expect(bone.matrixAutoUpdate).toBe(true);
      expect(bone.matrixWorldAutoUpdate).toBe(true);
    }
  });

  it('keeps poses for the same skeleton and resets them, invalidating shaders, for a different one', () => {
    const rig = createRig();
    const geometry = skinnedGeometry(rig);
    const mesh = create(geometry, {}, 2);
    mesh.addLOD(skinnedGeometry(rig, 0.1), material(), 10);
    const objects = (mesh.LODInfo as NonNullable<typeof mesh.LODInfo>).objects;
    const invalidations = objects.map((object) => vi.spyOn(object._adapter, 'invalidateShader'));
    mesh.initSkeleton(rig.skeleton);
    for (const spy of invalidations) expect(spy).toHaveBeenCalledTimes(1);
    pose(rig, 0.6);
    mesh.setBonesAt(1);
    for (const spy of invalidations) expect(spy).toHaveBeenCalledTimes(1);
    const posed = poseAt(mesh, 1);
    mesh.initSkeleton(rig.skeleton);
    for (const spy of invalidations) expect(spy).toHaveBeenCalledTimes(1);
    expectClose(poseAt(mesh, 1), posed);

    const replacement = createRig([0, 1, 2], false, 4);
    mesh.initSkeleton(replacement.skeleton);
    expect(mesh.skeleton).toBe(replacement.skeleton);
    expect(mesh.bonesBuffer).toBeNull();
    for (const spy of invalidations) expect(spy).toHaveBeenCalledTimes(2);
    expectClose(poseAt(mesh, 0), identityPose(4));
    expectClose(poseAt(mesh, 1), identityPose(4));
  });

  it('sets bindMatrixInverse with bindMatrix in initSkeleton, as a detached SkinnedMesh, and keeps both when the mesh moves', () => {
    const rig = createRig();
    const parent = new Group();
    parent.position.set(1, 2, 3);
    parent.scale.set(2, -1, 0.5);
    const mesh = create(skinnedGeometry(rig));
    parent.add(mesh);
    mesh.rotation.set(0.3, 0.2, 0.1);
    const bindMatrix = new Matrix4().makeRotationZ(0.4).setPosition(0.25, 0.5, -1);
    mesh.initSkeleton(rig.skeleton, true, bindMatrix);
    expect(mesh.bindMatrix.equals(bindMatrix)).toBe(true);
    expect(mesh.bindMatrix).not.toBe(bindMatrix);

    const reference = new SkinnedMesh(mesh.geometry);
    reference.bindMode = DetachedBindMode;
    reference.bind(rig.skeleton, bindMatrix);
    parent.add(reference);
    reference.rotation.copy(mesh.rotation);
    parent.updateMatrixWorld(true);
    expectClose(mesh.bindMatrixInverse.elements, reference.bindMatrixInverse.elements);

    const inverse = mesh.bindMatrixInverse.clone();
    mesh.position.x = 4;
    parent.rotation.y = 0.7;
    parent.updateMatrixWorld(true);
    mesh.updateWorldMatrix(true, true);
    expect(mesh.bindMatrixInverse.equals(inverse)).toBe(true);
    expect(mesh.bindMatrix.equals(bindMatrix)).toBe(true);

    mesh.initSkeleton(rig.skeleton, true, new Matrix4().makeScale(2, 2, 2));
    expect(mesh.bindMatrix.equals(bindMatrix)).toBe(true);
    expect(mesh.bindMatrixInverse.equals(inverse)).toBe(true);
  });
});

describe('pose capture', () => {
  const cases = [
    { name: 'parent-first, plain armature', order: [0, 1, 2], transformed: false },
    { name: 'child before parent', order: [2, 0, 1], transformed: false },
    { name: 'transformed armature outside the skeleton', order: [1, 2, 0], transformed: true }
  ];

  it.each(cases)('captures Skeleton.boneMatrices per instance ($name)', ({ order, transformed }) => {
    const rig = createRig(order, transformed);
    const mesh = create(skinnedGeometry(rig), {}, 3);
    mesh.initSkeleton(rig.skeleton, false);
    pose(rig, 0.7, 0.4);
    rig.armature.updateMatrixWorld(true);
    rig.skeleton.update();
    mesh.setBonesAt(1);
    expectClose(poseAt(mesh, 1), rig.skeleton.boneMatrices as Float32Array);
    pose(rig, -0.9);
    expectClose(poseAt(mesh, 1), rig.skeleton.boneMatrices as Float32Array);
    mesh.setBonesAt(2);
    expectClose(poseAt(mesh, 2), referencePose(rig));
    expectClose(poseAt(mesh, 0), identityPose(3));
  });

  it('reads bones without modifying them when matrix updates are disabled', () => {
    const rig = createRig([2, 0, 1], true);
    const mesh = create(skinnedGeometry(rig), {}, 1);
    mesh.initSkeleton(rig.skeleton);
    pose(rig, 0.5, 0.2);
    rig.armature.updateMatrixWorld(true);
    const before = snapshotBones(rig);
    mesh.setBonesAt(0);
    expect(snapshotBones(rig)).toEqual(before);
    expectClose(poseAt(mesh, 0), referencePose(rig));
  });

  it('resolves several bones whose parent is the same object outside the skeleton', () => {
    const armature = new Object3D();
    armature.position.set(0.4, -0.3, 0.2);
    armature.rotation.set(0.3, 0, -0.2);
    const chain: Bone[] = [];
    for (let i = 0; i < 4; i++) {
      const bone = new Bone();
      bone.name = `bone${String(i)}`;
      bone.position.set(i % 2 === 0 ? (i - 1) * 0.5 : 0, 1, 0);
      (i % 2 === 0 ? armature : chain[i - 1]).add(bone);
      chain.push(bone);
    }
    armature.updateMatrixWorld(true);
    const skeleton = new Skeleton([chain[3], chain[0], chain[1], chain[2]]);
    const rig: Rig = { armature, root: chain[0], mid: chain[1], tip: chain[2], chain, skeleton };
    const geometry = new BoxGeometry(0.2, 2, 0.2);
    resources.push(geometry);
    const mesh = create(geometry, {}, 1);
    mesh.initSkeleton(skeleton);
    chain[0].rotation.z = 0.4;
    chain[2].rotation.x = -0.6;
    chain[3].position.x = 0.25;
    armature.position.y = 1;
    armature.updateMatrixWorld();
    mesh.setBonesAt(0);
    expectClose(poseAt(mesh, 0), referencePose(rig));
  });

  it('uses identity for a root bone without parent', () => {
    const root = new Bone();
    const child = new Bone();
    root.position.set(0, -1, 0);
    child.position.set(0, 1, 0);
    root.add(child);
    root.updateMatrixWorld(true);
    const skeleton = new Skeleton([root, child]);
    const rig: Rig = { armature: root, root, mid: child, tip: child, chain: [root, child, child], skeleton };
    const geometry = new BoxGeometry(0.2, 2, 0.2);
    resources.push(geometry);
    const mesh = create(geometry, {}, 1);
    mesh.initSkeleton(skeleton);
    root.rotation.z = 0.5;
    child.position.x = 0.3;
    mesh.setBonesAt(0);
    expectClose(poseAt(mesh, 0), referencePose(rig));
  });

  it('accepts zero scales in the pose', () => {
    const rig = createRig();
    const mesh = create(skinnedGeometry(rig), {}, 1);
    mesh.initSkeleton(rig.skeleton);
    pose(rig, 0.4);
    rig.tip.scale.set(0, 1, 1);
    rig.mid.scale.set(1, 0, 0);
    mesh.setBonesAt(0);
    expectClose(poseAt(mesh, 0), referencePose(rig));
  });

  it('uses matrixWorld as given without matrix updates', () => {
    const rig = createRig();
    const mesh = create(skinnedGeometry(rig), {}, 1);
    mesh.initSkeleton(rig.skeleton);
    pose(rig, 0.8);
    const worlds = rig.skeleton.bones.map((bone, i) => bone.matrixWorld.makeRotationX(0.2 * (i + 1)).setPosition(i, -i, 0.5).clone());
    mesh.setBonesAt(0, false);
    const expected = new Float32Array(48);
    for (let i = 0; i < 3; i++) new Matrix4().multiplyMatrices(worlds[i], rig.skeleton.boneInverses[i]).toArray(expected, i * 16);
    expectClose(poseAt(mesh, 0), expected);
  });

  it('uses the current local matrix of excluded bones', () => {
    const rig = createRig();
    const mesh = create(skinnedGeometry(rig), {}, 1);
    mesh.initSkeleton(rig.skeleton);
    pose(rig, 0.3);
    rig.mid.updateMatrix();
    pose(rig, -0.6, 0.5);
    const excluded = new Set(['mid', 'unknown']);
    mesh.setBonesAt(0, true, excluded);
    expectClose(poseAt(mesh, 0), referencePose(rig, excluded));
    mesh.setBonesAt(0, true, null);
    expectClose(poseAt(mesh, 0), referencePose(rig));
  });

  it('keeps captured poses and the inverse bind matrix when the mesh moves', () => {
    const rig = createRig();
    const mesh = create(skinnedGeometry(rig), {}, 1);
    const bindMatrix = new Matrix4().makeTranslation(0, 0.5, 0);
    mesh.initSkeleton(rig.skeleton, true, bindMatrix);
    pose(rig, 0.6);
    mesh.setBonesAt(0);
    const captured = poseAt(mesh, 0);
    mesh.position.set(5, -2, 1);
    mesh.updateMatrixWorld();
    expectClose(poseAt(mesh, 0), captured);
    expectClose(mesh.bindMatrixInverse.elements, bindMatrix.clone().invert().elements);
  });

  it('exchanges poses in the Skeleton.boneMatrices layout and copies them between instances', () => {
    const rig = createRig();
    const mesh = create(skinnedGeometry(rig), {}, 3);
    mesh.initSkeleton(rig.skeleton);
    pose(rig, 0.9, -0.3);
    const matrices = referencePose(rig);
    const padded = new Float32Array(matrices.length + 5);
    padded.set(matrices, 5);
    mesh.setBoneMatricesAt(1, padded, 5);
    expectClose(poseAt(mesh, 1), matrices);
    const target = new Float32Array(matrices.length + 3).fill(7);
    expect(mesh.getBoneMatricesAt(1, target, 3)).toBe(target);
    expect(Array.from(target.subarray(0, 3))).toEqual([7, 7, 7]);
    expectClose(target.subarray(3), matrices);

    const projective = matrices.slice();
    projective[3] = 0.5;
    projective[15] = 2;
    mesh.setBoneMatricesAt(2, projective);
    const stored = poseAt(mesh, 2);
    expect([stored[3], stored[7], stored[11], stored[15]]).toEqual([0, 0, 0, 1]);

    mesh.copyBonesAt(0, 1);
    expectClose(poseAt(mesh, 0), matrices);
    expectClose(poseAt(mesh, 1), matrices);
    expect(() => {
      mesh.setBoneMatricesAt(0, matrices, 1);
    }).toThrow(RangeError);
    expect(() => {
      mesh.setBoneMatricesAt(0, new Float32Array(47));
    }).toThrow(RangeError);
  });

  it('places objects on bones with getBoneMatrixAt', () => {
    const rig = createRig([1, 2, 0], true);
    const mesh = create(skinnedGeometry(rig), {}, 1);
    mesh.position.set(1, 2, 3);
    mesh.rotation.set(0.1, 0.4, -0.2);
    mesh.updateMatrixWorld();
    mesh.initSkeleton(rig.skeleton);
    mesh.setMatrixAt(0, new Matrix4().makeRotationY(0.5).setPosition(2, 0, -1));
    pose(rig, 0.7, 0.2);
    mesh.setBonesAt(0);
    const instance = mesh.getMatrixAt(0, new Matrix4());
    const reference = referencePose(rig);
    for (let i = 0; i < 3; i++) {
      const boneWorld = new Matrix4().fromArray(reference, i * 16).multiply(rig.skeleton.boneInverses[i].clone().invert());
      const expected = new Matrix4().multiplyMatrices(mesh.matrixWorld, instance).multiply(mesh.bindMatrixInverse).multiply(boneWorld);
      const target = new Matrix4();
      expect(mesh.getBoneMatrixAt(0, i, target)).toBe(target);
      const actual = new Matrix4().multiplyMatrices(mesh.matrixWorld, instance).multiply(target);
      expectClose(actual.elements, expected.elements, 1e-4);
    }
    expect(() => mesh.getBoneMatrixAt(0, -1, new Matrix4())).toThrow(RangeError);
    expect(() => mesh.getBoneMatrixAt(0, 3, new Matrix4())).toThrow(RangeError);
  });

  it('updates bones through entities, with and without the entity array', () => {
    const rig = createRig();
    const entities = create(skinnedGeometry(rig), { createEntityArray: true }, 2);
    entities.initSkeleton(rig.skeleton);
    pose(rig, 0.4);
    const instances = entities.instances as NonNullable<typeof entities.instances>;
    instances[1].updateBones();
    expectClose(poseAt(entities, 1), referencePose(rig));
    rig.mid.updateMatrix();
    pose(rig, -0.2);
    instances[0].updateBones(true, new Set(['mid']));
    expectClose(poseAt(entities, 0), referencePose(rig, new Set(['mid'])));

    const temporary = create(skinnedGeometry(rig), {}, 0);
    temporary.initSkeleton(rig.skeleton);
    pose(rig, 0.9);
    temporary.addInstances(2, (entity, id) => {
      if (id === 1) entity.updateBones();
    });
    expectClose(poseAt(temporary, 1), referencePose(rig));
    expectClose(poseAt(temporary, 0), identityPose(3));
  });

  it('keeps independent poses for meshes sharing a skeleton', () => {
    const rig = createRig();
    const first = create(skinnedGeometry(rig), {}, 1);
    const second = create(skinnedGeometry(rig, 0.4), {}, 1);
    const dispose = vi.spyOn(rig.skeleton, 'dispose');
    first.initSkeleton(rig.skeleton);
    second.initSkeleton(rig.skeleton);
    pose(rig, 0.3);
    first.setBonesAt(0);
    const firstPose = referencePose(rig);
    pose(rig, -0.8, 0.6);
    second.setBonesAt(0);
    expectClose(poseAt(first, 0), firstPose);
    expectClose(poseAt(second, 0), referencePose(rig));
    expect(dispose).not.toHaveBeenCalled();
  });
});

describe('pose lifecycle and storage', () => {
  it('starts new, reused and grown IDs in the bind pose and preserves captured poses across growth', () => {
    const rig = createRig();
    const mesh = create(skinnedGeometry(rig), { capacity: 1 }, 1);
    mesh.initSkeleton(rig.skeleton);
    expectClose(poseAt(mesh, 0), identityPose(3));
    pose(rig, 0.5, 0.1);
    mesh.setBonesAt(0);
    const posed = referencePose(rig);
    for (const capacity of [2, 3, 17, 65, 200]) {
      mesh.resizeCapacity(capacity);
      expectClose(poseAt(mesh, 0), posed);
      expectClose(poseAt(mesh, capacity - 1), identityPose(3));
    }
    mesh.addInstances(150);
    mesh.setBonesAt(150);
    expectClose(poseAt(mesh, 150), posed);
    expectClose(poseAt(mesh, 149), identityPose(3));
    mesh.removeInstances(150);
    mesh.addInstances(1);
    expectClose(poseAt(mesh, 150), identityPose(3));
    mesh.resizeCapacity(151);
    expectClose(poseAt(mesh, 0), posed);
  });

  it('marks only the written range and never moves BVH nodes', () => {
    const rig = createRig();
    const mesh = create(skinnedGeometry(rig), { capacity: 4000 }, 200);
    mesh.initSkeleton(rig.skeleton);
    mesh.computeBVH();
    const move = vi.spyOn(mesh.bvh as NonNullable<typeof mesh.bvh>, 'move');
    mesh.setBonesAt(0);
    const buffer = boneBuffer(mesh) as InstanceBuffer;
    buffer.partialUpdate = true;
    for (const [id, write] of [
      [150, () => { mesh.setBonesAt(150); }],
      [3, () => { mesh.setBoneMatricesAt(3, identityPose(3)); }],
      [199, () => { mesh.copyBonesAt(199, 150); }]
    ] as Array<[number, () => void]>) {
      const logged = listedIds(buffer);
      const version = buffer.version;
      write();
      expect(buffer.version).toBe(version + 1);
      expectListed(buffer, logged, id);
    }
    expect(move).not.toHaveBeenCalled();
  });
});

describe('pose storage limits on native WebGPU', () => {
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
    const rig = createRig();
    const mesh = create(skinnedGeometry(rig), { capacity: 7 }, 1);
    mesh.initSkeleton(rig.skeleton);
    rig.mid.rotation.z = 0.5;
    mesh.setBonesAt(0);
    const posed = poseAt(mesh, 0);
    expect(() => mesh.resizeCapacity(8)).toThrow(RangeError);
    expect(mesh.capacity).toBe(7);
    expect(mesh._matrixBuffer.array.length).toBe(7 * 12);
    expectClose(poseAt(mesh, 0), posed);
  });
});

describe('pose storage limits', () => {
  beforeEach(() => {
    uninstallInstancedRenderer();
    prepareInstancedRenderer(Object.assign(classicRenderer(), { capabilities: { maxTextures: 16, maxTextureSize: 64 } }));
  });

  it('rejects pose storage and growth beyond the texture size, leaving state intact', () => {
    const wide = createRig([0, 1, 2], false, 30);
    const tooWide = create(skinnedGeometry(createRig()), { capacity: 1 }, 1);
    tooWide.initSkeleton(wide.skeleton);
    expect(tooWide.skeleton).toBe(wide.skeleton);
    expect(() => {
      tooWide.setBonesAt(0);
    }).toThrow(RangeError);
    expect(tooWide.bonesBuffer).toBeNull();
    expectClose(poseAt(tooWide, 0), identityPose(30));

    const rig = createRig([0, 1, 2], false, 4);
    const mesh = create(skinnedGeometry(rig), { capacity: 300 }, 1);
    mesh.initSkeleton(rig.skeleton);
    rig.mid.rotation.z = 0.5;
    mesh.setBonesAt(0);
    const posed = poseAt(mesh, 0);
    const matrixLength = mesh._matrixBuffer.array.length;
    expect(() => mesh.resizeCapacity(301)).toThrow(RangeError);
    expect(mesh.capacity).toBe(300);
    expect(mesh._matrixBuffer.array.length).toBe(matrixLength);
    expectClose(poseAt(mesh, 0), posed);
    expect(() => mesh.addInstances(400)).toThrow(RangeError);
    expect(mesh.capacity).toBe(300);
  });
});

describe('skin bounding box', () => {
  it('starts from the current pose like SkinnedMesh.computeBoundingBox, also with unnormalized weights', () => {
    for (const weightScale of [1, 0.5]) {
      const rig = createRig();
      const geometry = skinnedGeometry(rig, 0.2, weightScale);
      const mesh = create(geometry, {}, 1);
      pose(rig, 0.6, 0.3);
      mesh.initSkeleton(rig.skeleton);
      expectBoxClose(mesh.skinBoundingBox, new Box3().setFromPoints(skinnedVertices(geometry, referencePose(rig))));
    }
  });

  it('is expressed before bindMatrixInverse and includes bindMatrix', () => {
    const rig = createRig([0, 1, 2], true);
    const geometry = skinnedGeometry(rig);
    const mesh = create(geometry, {}, 1);
    mesh.position.set(3, 1, 2);
    mesh.updateMatrixWorld();
    const bindMatrix = new Matrix4().makeRotationX(0.4).setPosition(0, 0.5, 0);
    pose(rig, -0.5);
    mesh.initSkeleton(rig.skeleton, true, bindMatrix);
    expectBoxClose(mesh.skinBoundingBox, new Box3().setFromPoints(skinnedVertices(geometry, referencePose(rig), bindMatrix)));
  });

  it('expands with declared poses and resets to the current pose', () => {
    const rig = createRig();
    const geometry = skinnedGeometry(rig);
    const mesh = create(geometry, {}, 1);
    mesh.initSkeleton(rig.skeleton);
    const rest = skinnedVertices(geometry, referencePose(rig));
    pose(rig, 1.2, 2);
    mesh.expandSkinBoundingBox();
    const bent = skinnedVertices(geometry, referencePose(rig));
    expectBoxClose(mesh.skinBoundingBox, new Box3().setFromPoints([...rest, ...bent]));
    mesh.computeSkinBoundingBox();
    expectBoxClose(mesh.skinBoundingBox, new Box3().setFromPoints(bent));
  });

  it('needs a root for bones without common ancestor', () => {
    const rig = createRig();
    const geometry = skinnedGeometry(rig);
    const mesh = create(geometry, {}, 1);
    const skeleton = new Skeleton([rig.root, rig.mid, new Bone()]);
    mesh.initSkeleton(skeleton);
    const box = (mesh.skinBoundingBox as Box3).clone();
    expect(() => {
      mesh.computeSkinBoundingBoxFromClips([]);
    }).toThrow(/root/);
    expectBoxClose(mesh.skinBoundingBox, box);
    mesh.computeSkinBoundingBoxFromClips([], 30, false, rig.armature);
    expect(mesh.skinBoundingBox?.isEmpty()).toBe(true);
  });

  it('rejects sample rates that are not finite and positive', () => {
    const rig = createRig();
    const mesh = create(skinnedGeometry(rig), {}, 1);
    mesh.initSkeleton(rig.skeleton);
    for (const rate of [0, -1, Number.NaN, Infinity]) {
      expect(() => {
        mesh.computeSkinBoundingBoxFromClips([], rate);
      }).toThrow(RangeError);
    }
  });

  it('samples clips and restores the bones', () => {
    const rig = createRig();
    const geometry = skinnedGeometry(rig);
    const mesh = create(geometry, {}, 1);
    mesh.initSkeleton(rig.skeleton);
    pose(rig, 0.2);
    const before = snapshotBones(rig);
    const bend = new AnimationClip('bend', 1, [
      new QuaternionKeyframeTrack('mid.quaternion', [0, 1], [...new Quaternion().toArray(), ...new Quaternion().setFromAxisAngle(new Vector3(0, 0, 1), 2).toArray()])
    ]);
    const stretch = new AnimationClip('stretch', 0.6, [new VectorKeyframeTrack('tip.position', [0, 0.6], [0, 1, 0, 3, 4, 0])]);
    const twin = createRig();
    new Group().add(twin.armature, rig.armature);
    pose(twin, -1.4, 3);
    mesh.computeSkinBoundingBoxFromClips([bend, stretch], 4, false, rig.armature);
    expect(snapshotBones(rig)).toEqual(before);
    const explicitRoot = (mesh.skinBoundingBox as Box3).clone();
    mesh.computeSkinBoundingBoxFromClips([bend, stretch], 4);
    expect(snapshotBones(rig)).toEqual(before);
    expectBoxClose(mesh.skinBoundingBox, explicitRoot);

    const expected: Vector3[] = [];
    const saved = rig.chain.map((bone) => [bone.position.clone(), bone.quaternion.clone(), bone.scale.clone()] as const);
    for (const [clip, times] of [[bend, [0, 0.25, 0.5, 0.75, 1]], [stretch, [0, 0.25, 0.5, 0.6]]] as Array<[AnimationClip, number[]]>) {
      const mixer = new AnimationMixer(rig.armature);
      const action = mixer.clipAction(clip);
      action.setLoop(LoopOnce, 1);
      action.clampWhenFinished = true;
      action.play();
      for (const time of times) {
        mixer.setTime(time);
        expected.push(...skinnedVertices(geometry, referencePose(rig)));
      }
      mixer.stopAllAction();
      mixer.uncacheRoot(rig.armature);
      rig.chain.forEach((bone, i) => {
        bone.position.copy(saved[i][0]);
        bone.quaternion.copy(saved[i][1]);
        bone.scale.copy(saved[i][2]);
      });
    }
    expectBoxClose(mesh.skinBoundingBox, new Box3().setFromPoints(expected));
  });

  it('skins only the owner geometry and shares its box with every LOD level, main and shadow', () => {
    const rig = createRig();
    const geometry = skinnedGeometry(rig);
    const mesh = create(geometry, {}, 1);
    const wide = skinnedGeometry(rig, 1.5);
    const deep = skinnedGeometry(rig, 0.1);
    deep.scale(1, 1.5, 4);
    mesh.addLOD(wide, material(), 10);
    mesh.addShadowLOD(deep);
    pose(rig, 0.7);
    mesh.initSkeleton(rig.skeleton);
    const reads = [wide, deep].map((source) => vi.spyOn(source.getAttribute('skinWeight'), 'getComponent'));
    mesh.computeSkinBoundingBox();
    mesh.expandSkinBoundingBox();
    for (const read of reads) expect(read).not.toHaveBeenCalled();
    const expected = new Box3().setFromPoints(skinnedVertices(geometry, referencePose(rig)));
    expectBoxClose(mesh.skinBoundingBox, expected);
    for (const level of mesh.LODInfo?.objects ?? []) expectBoxClose(level.skinBoundingBox, expected);
  });

  it('is empty for a geometry without skin attributes, which culls with its geometry bounds', () => {
    const rig = createRig();
    const geometry = new BoxGeometry(0.3, 2, 0.3);
    resources.push(geometry);
    const mesh = create(geometry, {}, 1);
    pose(rig, 0.9, 1);
    mesh.initSkeleton(rig.skeleton, true, new Matrix4().makeTranslation(3, 0, 0));
    mesh.setMatrixAt(0, new Matrix4().makeTranslation(0, 4, 0));
    geometry.computeBoundingBox();
    geometry.computeBoundingSphere();
    mesh.computeSkinBoundingBox();
    expect(mesh.skinBoundingBox?.isEmpty()).toBe(true);
    expectBoxClose(mesh.getCullingBox(), geometry.boundingBox as Box3);
    expect(mesh.getCullingSphere().equals(geometry.boundingSphere as Sphere)).toBe(true);
    mesh.setSkinBoundingBox(new Box3(new Vector3(-5, -5, -5), new Vector3(5, 5, 5)));
    expectBoxClose(mesh.getCullingBox(), geometry.boundingBox as Box3);
    mesh.computeBoundingBox();
    expectBoxClose(mesh.boundingBox, (geometry.boundingBox as Box3).clone().translate(new Vector3(0, 4, 0)));
  });
});

describe('skin box override', () => {
  function bent(): { mesh: InstancedMesh2; rig: Rig; geometry: BufferGeometry } {
    const rig = createRig();
    const geometry = skinnedGeometry(rig);
    const mesh = create(geometry, {}, 1);
    mesh.initSkeleton(rig.skeleton);
    return { mesh, rig, geometry };
  }

  it('copies the given box and keeps it through expansions by baked frames, bakes and crossfade changes', () => {
    const { mesh, rig, geometry } = bent();
    const box = new Box3(new Vector3(-5, -6, -7), new Vector3(5, 6, 7));
    mesh.setSkinBoundingBox(box);
    box.min.set(0, 0, 0);
    const given = new Box3(new Vector3(-5, -6, -7), new Vector3(5, 6, 7));
    expect(mesh.skinBoundingBox?.equals(given)).toBe(true);
    const reads = vi.spyOn(geometry.getAttribute('skinWeight'), 'getComponent');
    const bake = new SkeletalAnimationBake(rig.skeleton);
    bake.addClip(new AnimationClip('reach', 1, [new VectorKeyframeTrack('mid.position', [0, 1], [0, 1, 0, 30, 1, 0])]), 2, rig.armature);
    mesh.setAnimationBake(bake);
    mesh.setAnimationBake(bake, true);
    bake.addClip(new AnimationClip('far', 1, [new VectorKeyframeTrack('tip.position', [0, 1], [0, 1, 0, 0, 40, 0])]), 2, rig.armature);
    const other = new SkeletalAnimationBake(rig.skeleton);
    other.addClip(new AnimationClip('up', 1, [new VectorKeyframeTrack('mid.position', [0, 1], [0, 1, 0, 0, 50, 0])]), 2, rig.armature);
    mesh.setAnimationBake(other, false, true);
    expect(mesh.skinBoundingBox?.equals(given)).toBe(true);
    expect(reads).not.toHaveBeenCalled();
    bake.dispose();
    other.dispose();
  });

  it('is expanded by expandSkinBoundingBox and replaced by compute calls and another skeleton', () => {
    const { mesh, rig, geometry } = bent();
    const given = new Box3(new Vector3(-0.1, -0.1, -0.1), new Vector3(0.1, 0.1, 0.1));
    mesh.setSkinBoundingBox(given);
    pose(rig, 0.6);
    mesh.expandSkinBoundingBox();
    const posed = skinnedVertices(geometry, referencePose(rig));
    expectBoxClose(mesh.skinBoundingBox, given.clone().union(new Box3().setFromPoints(posed)));
    mesh.computeSkinBoundingBox();
    expectBoxClose(mesh.skinBoundingBox, new Box3().setFromPoints(posed));
    mesh.setSkinBoundingBox(given);
    mesh.computeSkinBoundingBoxFromClips([]);
    expect(mesh.skinBoundingBox?.isEmpty()).toBe(true);
    mesh.setSkinBoundingBox(given);
    const twin = createRig();
    pose(twin, 0.6);
    mesh.initSkeleton(twin.skeleton);
    expectBoxClose(mesh.skinBoundingBox, new Box3().setFromPoints(skinnedVertices(geometry, referencePose(twin))));
  });

  it.each([false, true])('keeps the BVH of an unchanged box between selections (sphere boxes=%s)', (getBBoxFromBSphere) => {
    const { mesh } = bent();
    mesh.updateMatrixWorld();
    mesh.computeBVH({ getBBoxFromBSphere });
    const bvh = mesh.bvh as NonNullable<InstancedMesh2['bvh']>;
    const rebuild = vi.spyOn(bvh, 'create');
    const camera = new OrthographicCamera(-2, 2, 2, -2, 0.1, 20);
    camera.position.set(0, 0, 5);
    camera.updateMatrixWorld();
    mesh.performFrustumCulling(camera);
    mesh.performFrustumCulling(camera);
    expect(rebuild).not.toHaveBeenCalled();
    mesh.setSkinBoundingBox(new Box3(new Vector3(-3, -3, -3), new Vector3(3, 3, 3)));
    mesh.performFrustumCulling(camera);
    expect(rebuild).toHaveBeenCalledOnce();
  });

  it('culls an off-center skin box with sphere boxes without rebuilding the BVH or warning again', () => {
    const { mesh } = bent();
    mesh.setSkinBoundingBox(new Box3(new Vector3(1, -1, -0.5), new Vector3(3, 1, 0.5)));
    mesh.updateMatrixWorld();
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    mesh.computeBVH({ getBBoxFromBSphere: true });
    const rebuild = vi.spyOn(mesh.bvh as NonNullable<InstancedMesh2['bvh']>, 'create');
    const camera = new OrthographicCamera(-0.5, 0.5, 1, -1, 0.1, 20);
    camera.position.set(2, 0, 5);
    camera.updateMatrixWorld();
    mesh.performFrustumCulling(camera);
    mesh.performFrustumCulling(camera);
    expect(mesh.count).toBe(1);
    mesh.raycast(new Raycaster(new Vector3(2, 0, 5), new Vector3(0, 0, -1)), []);
    expect(rebuild).not.toHaveBeenCalled();
    expect(warn).toHaveBeenCalledOnce();
  });

  it('rebuilds the BVH when baked frames are added, never while culling or moving', () => {
    const { mesh, rig } = bent();
    mesh.updateMatrixWorld();
    const bake = new SkeletalAnimationBake(rig.skeleton);
    bake.addClip(new AnimationClip('reach', 1, [new VectorKeyframeTrack('mid.position', [0, 1], [0, 1, 0, 3, 1, 0])]), 2, rig.armature);
    mesh.setAnimationBake(bake);
    mesh.computeBVH();
    const rebuild = vi.spyOn(mesh.bvh as NonNullable<InstancedMesh2['bvh']>, 'create');
    const before = (mesh.skinBoundingBox as Box3).clone();
    bake.addClip(new AnimationClip('far', 1, [new VectorKeyframeTrack('tip.position', [0, 1], [0, 1, 0, 0, 40, 0])]), 2, rig.armature);
    expect((mesh.skinBoundingBox as Box3).max.y).toBeGreaterThan(before.max.y + 10);
    expect(rebuild).toHaveBeenCalledOnce();
    const camera = new OrthographicCamera(-50, 50, 50, -50, 0.1, 100);
    camera.position.set(0, 0, 50);
    camera.updateMatrixWorld();
    mesh.performFrustumCulling(camera);
    mesh.updateMatrixWorld();
    expect(rebuild).toHaveBeenCalledOnce();

    mesh.position.x = 5;
    mesh.updateMatrixWorld();
    mesh.performFrustumCulling(camera);
    expect(rebuild).toHaveBeenCalledOnce();
    expectBoxClose(mesh.getCullingBox(), mesh.skinBoundingBox as Box3);
  });

  it('rebuilds the BVH when computeSkinBoundingBoxFromClips declares more poses', () => {
    const { mesh, rig } = bent();
    mesh.updateMatrixWorld();
    mesh.computeBVH();
    const rebuild = vi.spyOn(mesh.bvh as NonNullable<InstancedMesh2['bvh']>, 'create');
    mesh.computeSkinBoundingBoxFromClips([new AnimationClip('far', 1, [new VectorKeyframeTrack('tip.position', [0, 1], [0, 1, 0, 0, 40, 0])])], 2, false, rig.armature);
    expect((mesh.skinBoundingBox as Box3).max.y).toBeGreaterThan(10);
    expect(rebuild).toHaveBeenCalledOnce();
    expectBoxClose(mesh.getCullingBox(), mesh.skinBoundingBox as Box3);
  });

  it('stops following a bake removed by initSkeleton with another skeleton', () => {
    const { mesh, rig } = bent();
    const bake = new SkeletalAnimationBake(rig.skeleton);
    bake.addClip(new AnimationClip('reach', 1, [new VectorKeyframeTrack('mid.position', [0, 1], [0, 1, 0, 3, 1, 0])]), 2, rig.armature);
    mesh.setAnimationBake(bake);
    mesh.initSkeleton(createRig().skeleton);
    expect(mesh.animationBake).toBeNull();
    const box = (mesh.skinBoundingBox as Box3).clone();
    const version = mesh._selectionVersion;
    bake.addClip(new AnimationClip('far', 1, [new VectorKeyframeTrack('tip.position', [0, 1], [0, 1, 0, 0, 40, 0])]), 2, rig.armature);
    expect(mesh._selectionVersion).toBe(version);
    expect(mesh.skinBoundingBox?.equals(box)).toBe(true);
  });

  it('includes frames added later with the bounds method of each mesh playing the bake, with or without crossfade', () => {
    const { mesh: hull, rig } = bent();
    const { mesh: exact } = bent();
    const bake = new SkeletalAnimationBake(rig.skeleton);
    bake.addClip(new AnimationClip('reach', 1, [new VectorKeyframeTrack('mid.position', [0, 1], [0, 1, 0, 3, 1, 0])]), 2, rig.armature);
    hull.setAnimationBake(bake, true);
    exact.setAnimationBake(bake, false, true);
    bake.addClip(new AnimationClip('far', 1, [new VectorKeyframeTrack('tip.position', [0, 1], [0, 1, 0, 0, 40, 0])]), 2, rig.armature);
    const { mesh: hullReference } = bent();
    const { mesh: exactReference } = bent();
    hullReference.setAnimationBake(bake, true);
    exactReference.setAnimationBake(bake, false, true);
    expect(hull.animationCrossFade).toBe(true);
    expect((hull.skinBoundingBox as Box3).max.y).toBeGreaterThan(10);
    expect(hull.skinBoundingBox?.equals(hullReference.skinBoundingBox as Box3)).toBe(true);
    expect(exact.skinBoundingBox?.equals(exactReference.skinBoundingBox as Box3)).toBe(true);
    expect(hull.skinBoundingBox?.containsBox(exact.skinBoundingBox as Box3)).toBe(true);
    expectBoxClose(hull.getCullingBox(), hullReference.getCullingBox());
    expectBoxClose(exact.getCullingBox(), exactReference.getCullingBox());
  });

  it('keeps the sphere boxes of a centered skin box until the box changes', () => {
    const { mesh } = bent();
    const box = new Box3(new Vector3(-1, -2, -1), new Vector3(1, 2, 1));
    mesh.setSkinBoundingBox(box);
    mesh.updateMatrixWorld();
    mesh.computeBVH({ getBBoxFromBSphere: true });
    const bvh = mesh.bvh as NonNullable<InstancedMesh2['bvh']>;
    const rebuild = vi.spyOn(bvh, 'create');
    mesh.setSkinBoundingBox(box);
    expect(rebuild).not.toHaveBeenCalled();
    mesh.setSkinBoundingBox(new Box3(new Vector3(-2, -3, -2), new Vector3(2, 3, 2)));
    expect(rebuild).toHaveBeenCalledOnce();
    const radius = Math.sqrt(17);
    const node = bvh.nodes[0];
    if (node === undefined) throw new Error('Missing leaf of 0');
    const leaf = Array.from(node.box as Float32Array);
    for (let i = 0; i < 6; i++) expect(Math.abs(Math.abs(leaf[i]) - radius)).toBeLessThan(1e-5);
  });

  it('drives culling and raycasting', () => {
    const { mesh } = bent();
    mesh.updateMatrixWorld();
    mesh.setSkinBoundingBox(new Box3(new Vector3(2.5, -1, -0.1), new Vector3(3.5, 1, 0.1)));
    const camera = new OrthographicCamera(-0.5, 0.5, 1, -1, 0.1, 20);
    camera.position.set(3, 0, 5);
    camera.updateProjectionMatrix();
    camera.updateMatrixWorld();
    mesh.performFrustumCulling(camera);
    expect(mesh.count).toBe(1);
    expect(expectSkinSphereHits(mesh, new Raycaster(new Vector3(3, 0, 5), new Vector3(0, 0, -1)))).toBe(1);
  });

  it('culls every level with the owner box', () => {
    const { mesh, rig } = bent();
    const wide = skinnedGeometry(rig, 3);
    mesh.addLOD(wide, material(), 1);
    mesh.updateMatrixWorld();
    const camera = new PerspectiveCamera(2 * Math.atan(0.04) * 180 / Math.PI, 1, 0.1, 20);
    camera.position.set(1.4, 0, 5);
    camera.updateProjectionMatrix();
    camera.updateMatrixWorld();
    mesh.performFrustumCulling(camera);
    expect(mesh.LODInfo?.objects.map((object) => object.count)).toEqual([0, 0]);
    camera.position.set(0.05, 0, 5);
    camera.updateMatrixWorld();
    mesh.performFrustumCulling(camera);
    expect(mesh.LODInfo?.objects.map((object) => object.count)).toEqual([0, 1]);
  });

  it('rejects calls on levels, without skeleton and with empty or non-finite boxes, leaving the box intact', () => {
    const { mesh, rig } = bent();
    const before = (mesh.skinBoundingBox as Box3).clone();
    mesh.addLOD(skinnedGeometry(rig), material(), 10);
    const level = (mesh.LODInfo?.objects ?? [])[1];
    const valid = new Box3(new Vector3(-1, -1, -1), new Vector3(1, 1, 1));
    expect(() => {
      level.setSkinBoundingBox(valid);
    }).toThrow(Error);
    expect(() => {
      create(skinnedGeometry(rig)).setSkinBoundingBox(valid);
    }).toThrow('initSkeleton');
    for (const box of [new Box3(), new Box3(new Vector3(0, Number.NaN, 0), new Vector3(1, 1, 1)), new Box3(new Vector3(0, 0, 0), new Vector3(Infinity, 1, 1))]) {
      expect(() => {
        mesh.setSkinBoundingBox(box);
      }).toThrow(RangeError);
    }
    expect(mesh.skinBoundingBox?.equals(before)).toBe(true);
  });
});

describe('skinned culling and bounds', () => {
  /** Orthographic camera looking down -z at a 1 x 2 window centered at (x, y). */
  function window(x: number, y = 0.5): OrthographicCamera {
    const camera = new OrthographicCamera(-0.5, 0.5, 1, -1, 0.1, 20);
    camera.position.set(x, y, 5);
    camera.updateProjectionMatrix();
    camera.updateMatrixWorld();
    return camera;
  }

  /** Mid bone shifted by 3 along x: the upper half leaves the bind-pose geometry sphere (radius about 1). */
  function shifted(bvh: boolean): { mesh: InstancedMesh2; rig: Rig } {
    const rig = createRig();
    const mesh = create(skinnedGeometry(rig), { capacity: 8 }, 3);
    mesh.initSkeleton(rig.skeleton);
    rig.mid.position.x = 3;
    mesh.expandSkinBoundingBox();
    mesh.setBonesAt(1);
    mesh.setMatrixAt(2, new Matrix4().makeTranslation(0, 0, -50));
    if (bvh) mesh.computeBVH();
    return { mesh, rig };
  }

  it.each([false, true])('selects instances whose declared pose is visible (BVH=%s)', (bvh) => {
    const { mesh } = shifted(bvh);
    mesh.performFrustumCulling(window(3));
    expect(Array.from(mesh._indexBuffer.array.subarray(0, mesh.count)).sort()).toEqual([0, 1]);
    mesh.performFrustumCulling(window(-3));
    expect(mesh.count).toBe(0);
    mesh.setVisibilityAt(1, false);
    mesh.performFrustumCulling(window(3));
    expect(mesh.count).toBe(1);
    mesh.clearInstances();
    mesh.performFrustumCulling(window(3));
    expect(mesh.count).toBe(0);
  });

  it('selects skinned LOD levels through the BVH', () => {
    const rig = createRig();
    const mesh = create(skinnedGeometry(rig), { capacity: 4, useDistanceForLOD: false }, 2);
    mesh.addLOD(skinnedGeometry(rig, 0.1), material(), 0.01);
    mesh.initSkeleton(rig.skeleton);
    mesh.updateMatrixWorld();
    rig.mid.position.x = 3;
    mesh.expandSkinBoundingBox();
    mesh.setBonesAt(0);
    mesh.computeBVH();
    const objects = (mesh.LODInfo as NonNullable<typeof mesh.LODInfo>).objects;
    const drawn = (): number => objects.reduce((sum, object) => sum + object.count, 0);
    mesh.performFrustumCulling(window(3));
    expect(drawn()).toBe(2);
    mesh.performFrustumCulling(window(-3));
    expect(drawn()).toBe(0);
  });

  it('follows a skin box expanded after the BVH was built', () => {
    const rig = createRig();
    const mesh = create(skinnedGeometry(rig), {}, 1);
    mesh.initSkeleton(rig.skeleton);
    mesh.computeBVH();
    mesh.performFrustumCulling(window(3));
    expect(mesh.count).toBe(0);
    rig.mid.position.x = 3;
    mesh.expandSkinBoundingBox();
    mesh.setBonesAt(0);
    mesh.performFrustumCulling(window(3));
    expect(mesh.count).toBe(1);
  });

  it.each([false, true])('culls poses with the mesh when it moves, without rebuilding the BVH (BVH=%s)', (bvh) => {
    const { mesh } = shifted(bvh);
    mesh.performFrustumCulling(window(3));
    expect(mesh.count).toBeGreaterThan(0);
    const rebuilds = mesh.bvh === null ? null : vi.spyOn(mesh.bvh, 'create');
    const box = mesh.getCullingBox().clone();

    mesh.position.x = 5;
    mesh.updateMatrixWorld();
    expectBoxClose(mesh.getCullingBox(), box);
    mesh.performFrustumCulling(window(8));
    expect(mesh.count).toBeGreaterThan(0);
    mesh.performFrustumCulling(window(3));
    expect(mesh.count).toBe(0);
    if (rebuilds !== null) expect(rebuilds).not.toHaveBeenCalled();
  });

  it('contains declared poses in the mesh bounds and Box3.setFromObject', () => {
    const rig = createRig();
    const geometry = skinnedGeometry(rig);
    const parent = new Group();
    parent.position.set(1, -1, 2);
    parent.rotation.set(0.3, 0.1, 0);
    const mesh = create(geometry, {}, 2);
    parent.add(mesh);
    mesh.setMatrixAt(1, new Matrix4().makeScale(-1, 2, 0.5).setPosition(4, 0, 0));
    parent.updateMatrixWorld(true);
    mesh.initSkeleton(rig.skeleton);
    pose(rig, 1.1, 1.5);
    mesh.expandSkinBoundingBox();
    mesh.setBonesAt(0);
    mesh.setBonesAt(1);
    const local: Vector3[] = [];
    for (let id = 0; id < 2; id++) {
      const instance = mesh.getMatrixAt(id, new Matrix4());
      for (const vertex of skinnedVertices(geometry, poseAt(mesh, id), mesh.bindMatrix, mesh.bindMatrixInverse)) local.push(vertex.applyMatrix4(instance));
    }
    mesh.computeBoundingBox();
    expectContains(mesh.boundingBox, local);
    mesh.computeBoundingSphere();
    const sphere = mesh.boundingSphere as NonNullable<typeof mesh.boundingSphere>;
    expect(local.filter((point) => point.distanceTo(sphere.center) > sphere.radius + 1e-4)).toEqual([]);
    expectContains(new Box3().setFromObject(mesh), local.map((point) => point.clone().applyMatrix4(mesh.matrixWorld)));
  });
});

describe('skinned raycasting', () => {
  /** `SkinnedMesh.raycast` per instance, with the instance pose and the mesh bind matrices. */
  function geometryHits(mesh: InstancedMesh2, raycaster: Raycaster): Array<{ id: number; distance: number }> {
    const hits: Array<{ id: number; distance: number }> = [];
    for (let id = 0; id < mesh._instanceIdEnd; id++) {
      if (!mesh.getActiveAndVisibilityAt(id)) continue;
      const ordinary = new SkinnedMesh(mesh.geometry, mesh.material);
      ordinary.skeleton = poseSkeleton(poseAt(mesh, id));
      ordinary.bindMatrix.copy(mesh.bindMatrix);
      ordinary.bindMatrixInverse.copy(mesh.bindMatrixInverse);
      ordinary.matrixWorld.multiplyMatrices(mesh.matrixWorld, mesh.getMatrixAt(id, new Matrix4()));
      for (const hit of raycaster.intersectObject(ordinary, false)) hits.push({ id, distance: hit.distance });
    }
    return hits;
  }

  /** Four posed instances under a translated, rotated, mirrored parent; instance 3 hidden and instance 0 removed. */
  function posedMesh(rig: Rig, bvh: boolean): InstancedMesh2 {
    const parent = new Group();
    parent.position.set(0.5, -0.5, 1);
    parent.rotation.set(0, 0.2, 0.1);
    parent.scale.set(1.5, 1.2, -1.5);
    const mesh = create(skinnedGeometry(rig), { capacity: 8 }, 4);
    parent.add(mesh);
    parent.updateMatrixWorld(true);
    mesh.initSkeleton(rig.skeleton, true, new Matrix4().makeRotationZ(0.3).setPosition(0.2, 0.1, 0));
    for (let id = 0; id < 4; id++) {
      mesh.setMatrixAt(id, new Matrix4().compose(new Vector3(id * 2 - 3, 0, 0), new Quaternion(), new Vector3(1, id === 2 ? 2 : 1, 1)));
      pose(rig, 0.4 * (id - 1), id === 2 ? 1.5 : 0);
      mesh.expandSkinBoundingBox();
      mesh.setBonesAt(id);
    }
    mesh.setVisibilityAt(3, false);
    mesh.removeInstances(0);
    if (bvh) mesh.computeBVH();
    return mesh;
  }

  it.each([false, true])('hits the instance spheres of the skin bounds, containing the deformed geometry (BVH=%s)', (bvh) => {
    const rig = createRig([2, 0, 1], true);
    const mesh = posedMesh(rig, bvh);
    let total = 0;
    for (const x of [-3.2, -1.1, -0.6, 0.4, 1, 1.4, 3.1]) {
      for (const y of [-1.4, -0.3, 0.6, 1.8, 2.6]) {
        const origin = new Vector3(x, y, 6).applyMatrix4(mesh.matrixWorld);
        const target = new Vector3(x * 0.9, y, 0).applyMatrix4(mesh.matrixWorld);
        const ray = new Raycaster(origin, target.sub(origin).normalize());
        total += expectSkinSphereHits(mesh, ray);
        expectSpheresContain(mesh, ray, geometryHits(mesh, ray));
      }
    }
    expect(total).toBeGreaterThan(8);
  });

  it('applies near and far, returns the exit point from inside a sphere and skips singular instances', () => {
    const rig = createRig();
    const mesh = posedMesh(rig, false);
    const center = new Vector3(-1, 0, 0).applyMatrix4(mesh.matrixWorld);
    const outside = new Raycaster(center.clone().add(new Vector3(0, 0, 8)), new Vector3(0, 0, -1));
    const hits = raycastHits(mesh, outside);
    expect(hits.map((hit) => hit.id)).toEqual([1]);
    expect(expectSkinSphereHits(mesh, new Raycaster(outside.ray.origin, outside.ray.direction, hits[0].distance + 1e-3))).toBe(0);
    expect(expectSkinSphereHits(mesh, new Raycaster(outside.ray.origin, outside.ray.direction, 0, hits[0].distance - 1e-3))).toBe(0);
    const inside = new Raycaster(center, new Vector3(0, 0, -1));
    expect(expectSkinSphereHits(mesh, inside)).toBe(1);
    expect(raycastHits(mesh, inside)[0].distance).toBeGreaterThan(0);
    expect(raycastHits(mesh, new Raycaster(center.clone().add(new Vector3(0, 0, -8)), new Vector3(0, 0, -1)))).toEqual([]);
    mesh.setMatrixAt(1, new Matrix4().makeScale(0, 1, 1).setPosition(-1, 0, 0));
    expect(raycastHits(mesh, outside)).toEqual([]);
  });

  it('raycasts a geometry without skin attributes rigidly', () => {
    const rig = createRig();
    const geometry = new BoxGeometry(0.3, 2, 0.3);
    resources.push(geometry);
    const mesh = create(geometry, {}, 1);
    mesh.initSkeleton(rig.skeleton);
    pose(rig, 1.2, 2);
    mesh.setBonesAt(0);
    const hits: Intersection[] = [];
    mesh.raycast(new Raycaster(new Vector3(0, 0.5, 5), new Vector3(0, 0, -1)), hits);
    expect(hits.map((hit) => hit.distance)).toEqual([expect.closeTo(4.85, 5)]);
  });
});
