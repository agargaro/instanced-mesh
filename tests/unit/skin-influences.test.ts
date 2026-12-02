import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  AnimationClip, AnimationMixer, Bone, Box3, BoxGeometry, BufferAttribute, BufferGeometry, Float32BufferAttribute, InterleavedBuffer, InterleavedBufferAttribute,
  LoopOnce, Matrix4, MeshBasicMaterial, Object3D, Quaternion, QuaternionKeyframeTrack, Skeleton, Vector3
} from 'three';
import type { Material } from 'three';
import { InstancedMesh2, reduceSkinInfluences, SkeletalAnimationBake, uninstallInstancedRenderer } from '../../src/index.js';
import type { ReduceSkinInfluencesOptions, ReducedSkinInfluences, SkinClipPoses } from '../../src/index.js';
import { countSkinInfluences, getSkinInfluences } from '../../src/utils/skinAttributes.js';
import { prepareBufferContext } from '../helpers/prepareBufferContext.js';

const meshes: InstancedMesh2[] = [];
const resources: Array<BufferGeometry | Material | SkeletalAnimationBake> = [];

beforeEach(prepareBufferContext);
afterEach(() => {
  for (const mesh of meshes) {
    mesh._adapter.dispose();
    mesh._indexBuffer.adapter.dispose();
    mesh._matrixBuffer.adapter.dispose();
  }
  for (const resource of resources) resource.dispose();
  meshes.length = 0;
  resources.length = 0;
  vi.restoreAllMocks();
  uninstallInstancedRenderer();
});

type BoneName = 'root' | 'arm' | 'hand' | 'finger' | 'twin' | 'other';

/** Skeleton order, unrelated to the hierarchy. */
const BONE_ORDER: readonly BoneName[] = ['hand', 'root', 'finger', 'other', 'arm', 'twin'];

interface Arm {
  armature: Object3D;
  bones: Record<BoneName, Bone>;
  skeleton: Skeleton;
}

/**
 * Branching rig: root (y = -1) → arm (0) → hand (1) → finger (1.5), a `twin` of the hand (child with identity local transform, so its
 * bone matrix equals the hand's in every pose), and `other`, a second root bone at x = 1.
 */
function createArm(): Arm {
  const armature = new Object3D();
  const bones = {} as Record<BoneName, Bone>;
  const add = (name: BoneName, parent: Object3D, x: number, y: number): void => {
    const bone = new Bone();
    bone.name = name;
    bone.position.set(x, y, 0);
    parent.add(bone);
    bones[name] = bone;
  };
  add('root', armature, 0, -1);
  add('arm', bones.root, 0, 1);
  add('hand', bones.arm, 0, 1);
  add('finger', bones.hand, 0, 0.5);
  add('twin', bones.hand, 0, 0);
  add('other', armature, 1, 0);
  armature.updateMatrixWorld(true);
  return { armature, bones, skeleton: new Skeleton(BONE_ORDER.map((name) => bones[name])) };
}

function boneIndex(name: BoneName): number {
  return BONE_ORDER.indexOf(name);
}

/** Large arm and hand rotations, a small finger rotation, `other` translated. */
function poseArm(arm: Arm, angle: number): void {
  const { root, hand, finger, other } = arm.bones;
  root.rotation.set(0, 0, 0.3 * angle);
  arm.bones.arm.rotation.set(0.2 * angle, 0, angle);
  hand.rotation.set(1.2 * angle, 0, 0.4 * angle);
  finger.rotation.set(0, 0, 0.05 * angle);
  other.position.set(1, angle, 0);
}

function restArm(arm: Arm): void {
  poseArm(arm, 0);
  arm.bones.other.position.set(1, 0, 0);
  arm.armature.updateMatrixWorld(true);
}

/** `Skeleton.boneMatrices` of each angle. */
function armPoses(arm: Arm, angles: readonly number[]): Float32Array[] {
  const poses = angles.map((angle) => {
    poseArm(arm, angle);
    arm.armature.updateMatrixWorld(true);
    arm.skeleton.update();
    return (arm.skeleton.boneMatrices as Float32Array).slice();
  });
  restArm(arm);
  return poses;
}

const ANGLES = [0, 0.6, 1.2, -0.7];

/** A bake of the arm poses at `ANGLES` (frames given as `Skeleton.boneMatrices`), and those poses. */
function bakeArm(arm: Arm): { bake: SkeletalAnimationBake; poses: Float32Array[] } {
  const poses = armPoses(arm, ANGLES);
  const frames = new Float32Array(poses.length * poses[0].length);
  poses.forEach((pose, i) => {
    frames.set(pose, i * pose.length);
  });
  const bake = new SkeletalAnimationBake(arm.skeleton);
  bake.addFrames(frames, poses.length, 1);
  resources.push(bake);
  return { bake, poses };
}

interface VertexSpec {
  position: readonly [number, number, number];
  bones: readonly BoneName[];
  weights: readonly number[];
}

interface GeometryOptions {
  indexType?: 'uint8' | 'uint16';
  /** Weights as normalized unsigned bytes instead of floats. */
  normalizedWeights?: boolean;
}

function skinGeometry(vertices: readonly VertexSpec[], options: GeometryOptions = {}): BufferGeometry {
  const geometry = new BufferGeometry();
  const positions = new Float32Array(vertices.length * 3);
  const indices = options.indexType === 'uint8' ? new Uint8Array(vertices.length * 4) : new Uint16Array(vertices.length * 4);
  const weights = new Float32Array(vertices.length * 4);
  vertices.forEach((vertex, v) => {
    positions.set(vertex.position, v * 3);
    vertex.bones.forEach((name, slot) => {
      indices[v * 4 + slot] = boneIndex(name);
      weights[v * 4 + slot] = vertex.weights[slot];
    });
  });
  geometry.setAttribute('position', new Float32BufferAttribute(positions, 3));
  geometry.setAttribute('skinIndex', new BufferAttribute(indices, 4));
  if (options.normalizedWeights === true) {
    geometry.setAttribute('skinWeight', new BufferAttribute(Uint8Array.from(weights, (weight) => Math.round(weight * 255)), 4, true));
  } else geometry.setAttribute('skinWeight', new Float32BufferAttribute(weights, 4));
  resources.push(geometry);
  return geometry;
}

/** A vertex on the root alone, so that fixtures of one interesting vertex have a nonzero extent. */
const RIGID: VertexSpec = { position: [0, -1.5, 0.2], bones: ['root'], weights: [1] };
const RIGID_INFLUENCES: readonly Influence[] = [{ bone: BONE_ORDER.indexOf('root'), weight: 1 }];

/** Vertices of one to four influences, given in no particular weight order. */
const HAND_VERTICES: readonly VertexSpec[] = [
  { position: [0, -1, 0], bones: ['root'], weights: [1] },
  { position: [0.1, -0.5, 0.1], bones: ['root', 'arm'], weights: [0.6, 0.4] },
  { position: [0, 0.5, 0.1], bones: ['finger', 'arm', 'hand'], weights: [0.2, 0.5, 0.3] },
  { position: [0.1, 1.2, 0], bones: ['arm', 'hand', 'finger'], weights: [0.4, 0.35, 0.25] },
  { position: [0, 1.4, 0.1], bones: ['root', 'arm', 'hand', 'finger'], weights: [0.1, 0.2, 0.3, 0.4] },
  { position: [0.9, 0.1, 0], bones: ['other', 'root'], weights: [0.7, 0.3] },
  { position: [0.2, 1.1, -0.1], bones: ['hand', 'arm', 'root', 'twin'], weights: [0.375, 0.25, 0.25, 0.125] }
];

interface Influence {
  bone: number;
  weight: number;
}

/** Nonzero influences of every vertex, weights denormalized. */
function readInfluences(geometry: BufferGeometry): Influence[][] {
  const indices = geometry.getAttribute('skinIndex');
  const weights = geometry.getAttribute('skinWeight');
  const result: Influence[][] = [];
  for (let v = 0; v < indices.count; v++) {
    const vertex: Influence[] = [];
    for (let slot = 0; slot < 4; slot++) {
      const weight = weights.getComponent(v, slot);
      if (weight !== 0) vertex.push({ bone: indices.getComponent(v, slot), weight: weights.normalized ? weight / 255 : weight });
    }
    result.push(vertex);
  }
  return result;
}

function bindPositions(geometry: BufferGeometry, bindMatrix: Matrix4): Vector3[] {
  const position = geometry.getAttribute('position');
  const result: Vector3[] = [];
  for (let v = 0; v < position.count; v++) result.push(new Vector3().fromBufferAttribute(position, v).applyMatrix4(bindMatrix));
  return result;
}

/** `Σ wᵢ Mᵢ b` in float64. */
function skin(position: Vector3, influences: readonly Influence[], pose: Float32Array): Vector3 {
  const result = new Vector3();
  for (const influence of influences) {
    const moved = position.clone().applyMatrix4(new Matrix4().fromArray(pose, influence.bone * 16));
    result.addScaledVector(moved, influence.weight);
  }
  return result;
}

/** Largest distance, over every vertex and pose, between the skinned positions of two weight sets of the same vertices. */
function displacement(original: BufferGeometry, reduced: BufferGeometry, poses: readonly Float32Array[], bindMatrix = new Matrix4()): number {
  const positions = bindPositions(original, bindMatrix);
  const before = readInfluences(original);
  const after = readInfluences(reduced);
  let worst = 0;
  for (let v = 0; v < positions.length; v++) {
    for (const pose of poses) worst = Math.max(worst, skin(positions[v], before[v], pose).distanceTo(skin(positions[v], after[v], pose)));
  }
  return worst;
}

/** Largest extent of the bind-space bounding box. */
function extent(geometry: BufferGeometry, bindMatrix = new Matrix4()): number {
  const size = new Box3().setFromPoints(bindPositions(geometry, bindMatrix)).getSize(new Vector3());
  return Math.max(size.x, size.y, size.z);
}

/** Relative error of a reduction, as `reduceSkinInfluences` reports it by default. */
function relativeError(original: BufferGeometry, reduced: BufferGeometry, poses: readonly Float32Array[], bindMatrix = new Matrix4()): number {
  return displacement(original, reduced, poses, bindMatrix) / extent(original, bindMatrix);
}

function usedSlots(geometry: BufferGeometry): number {
  const weights = geometry.getAttribute('skinWeight');
  let used = 1;
  for (let v = 0; v < weights.count; v++) {
    for (let slot = 0; slot < 4; slot++) if (weights.getComponent(v, slot) !== 0) used = Math.max(used, slot + 1);
  }
  return used;
}

/** Geometry with the given influences replaced, for the error of a candidate computed by the test. */
function withInfluences(geometry: BufferGeometry, vertices: ReadonlyArray<readonly Influence[]>): BufferGeometry {
  const result = new BufferGeometry();
  const indices = new Uint16Array(vertices.length * 4);
  const weights = new Float32Array(vertices.length * 4);
  vertices.forEach((vertex, v) => {
    vertex.forEach((influence, slot) => {
      indices[v * 4 + slot] = influence.bone;
      weights[v * 4 + slot] = influence.weight;
    });
  });
  result.setAttribute('position', geometry.getAttribute('position'));
  result.setAttribute('skinIndex', new BufferAttribute(indices, 4));
  result.setAttribute('skinWeight', new Float32BufferAttribute(weights, 4));
  return result;
}

function reduce(geometry: BufferGeometry, poses: SkeletalAnimationBake | SkinClipPoses, options: ReduceSkinInfluencesOptions): ReducedSkinInfluences {
  const result = reduceSkinInfluences(geometry, poses, options);
  resources.push(result.geometry);
  return result;
}

function thrown(callback: () => unknown): unknown {
  try {
    callback();
  } catch (error) {
    return error;
  }
  throw new Error('Expected an error');
}

function expectRelativelyClose(actual: number, expected: number, tolerance = 1e-5): void {
  expect(Math.abs(actual - expected)).toBeLessThanOrEqual(tolerance * Math.max(1, Math.abs(expected)));
}

describe('influence count', () => {
  function weightsAttribute(rows: ReadonlyArray<readonly number[]>): Float32BufferAttribute {
    return new Float32BufferAttribute(rows.flat(), 4);
  }

  it('counts one plus the last slot with a nonzero weight in any vertex, at least one', () => {
    expect(countSkinInfluences(weightsAttribute([[1, 0, 0, 0], [0.5, 0.2, 0.2, 0.1]]))).toBe(4);
    expect(countSkinInfluences(weightsAttribute([[0.5, 0.3, 0.2, 0], [1, 0, 0, 0]]))).toBe(3);
    expect(countSkinInfluences(weightsAttribute([[1, 0, 0, 0], [0.5, 0.5, 0, 0]]))).toBe(2);
    expect(countSkinInfluences(weightsAttribute([[1, 0, 0, 0], [1, 0, 0, 0]]))).toBe(1);
    expect(countSkinInfluences(weightsAttribute([[0.5, 0, 0.5, 0]]))).toBe(3);
    expect(countSkinInfluences(weightsAttribute([[0, 0, 0, 0], [0, 0, 0, 0]]))).toBe(1);
    expect(countSkinInfluences(weightsAttribute([]))).toBe(1);
  });

  it('reads interleaved and normalized weights', () => {
    const data = new InterleavedBuffer(new Float32Array([9, 9, 1, 0, 0, 0, 9, 9, 0.5, 0.25, 0.25, 0]), 6);
    expect(countSkinInfluences(new InterleavedBufferAttribute(data, 4, 2))).toBe(3);
    expect(countSkinInfluences(new BufferAttribute(new Uint8Array([255, 0, 0, 0, 128, 127, 0, 0]), 4, true))).toBe(2);
  });

  it('caches the count of the drawn geometry per mesh and rescans on a new attribute or version', () => {
    const geometry = skinGeometry(HAND_VERTICES.slice(0, 2));
    const mesh = new InstancedMesh2(geometry, new MeshBasicMaterial(), { capacity: 1 });
    meshes.push(mesh);
    expect(getSkinInfluences(mesh)).toBe(2);

    const weights = geometry.getAttribute('skinWeight') as BufferAttribute;
    weights.setXYZW(0, 0.25, 0.25, 0.25, 0.25);
    expect(getSkinInfluences(mesh)).toBe(2);
    weights.needsUpdate = true;
    expect(getSkinInfluences(mesh)).toBe(4);

    const other = skinGeometry(HAND_VERTICES.slice(0, 1));
    mesh.geometry = other;
    expect(getSkinInfluences(mesh)).toBe(1);
    other.setAttribute('skinWeight', weightsAttribute([[0.5, 0.5, 0, 0]]));
    expect(getSkinInfluences(mesh)).toBe(2);
    other.deleteAttribute('skinWeight');
    expect(getSkinInfluences(mesh)).toBe(4);
  });

  it('rescans interleaved weights when their buffer version changes', () => {
    const data = new InterleavedBuffer(new Float32Array([0, 0, 0, 1, 0, 0, 0, 0]), 8);
    const geometry = skinGeometry(HAND_VERTICES.slice(0, 1));
    geometry.setAttribute('skinWeight', new InterleavedBufferAttribute(data, 4, 3));
    const mesh = new InstancedMesh2(geometry, new MeshBasicMaterial(), { capacity: 1 });
    meshes.push(mesh);
    expect(getSkinInfluences(mesh)).toBe(1);
    data.array[6] = 0.5;
    expect(getSkinInfluences(mesh)).toBe(1);
    data.needsUpdate = true;
    expect(getSkinInfluences(mesh)).toBe(4);
  });
});

describe('reduceSkinInfluences', () => {
  it('reports the largest displacement over every vertex and baked frame, relative to the bind-space extent', () => {
    const arm = createArm();
    const { bake, poses } = bakeArm(arm);
    const geometry = skinGeometry(HAND_VERTICES);
    for (let max = 1; max <= 4; max++) {
      const result = reduce(geometry, bake, { error: 0, maxInfluences: max });
      expect(result.influences).toBe(usedSlots(result.geometry));
      expect(result.influences).toBeLessThanOrEqual(max);
      expectRelativelyClose(result.error, relativeError(geometry, result.geometry, poses));
    }
    expect(reduce(geometry, bake, { error: 0, maxInfluences: 1 }).error).toBeGreaterThan(0);
    expect(reduce(geometry, bake, { error: 0 }).influences).toBe(4);
  });

  it('chooses the smallest count whose error is within the tolerance, and never more than maxInfluences', () => {
    const arm = createArm();
    const { bake } = bakeArm(arm);
    const geometry = skinGeometry(HAND_VERTICES);
    const errors = [1, 2, 3].map((max) => reduce(geometry, bake, { error: 0, maxInfluences: max }).error);
    expect(errors[0]).toBeGreaterThan(errors[1]);
    expect(errors[1]).toBeGreaterThan(errors[2]);
    for (let count = 1; count <= 3; count++) {
      const result = reduce(geometry, bake, { error: errors[count - 1] });
      expect(result.influences).toBe(count);
      expect(result.error).toBe(errors[count - 1]);
    }
    expect(reduce(geometry, bake, { error: errors[0] * 2 }).influences).toBe(1);
    expect(reduce(geometry, bake, { error: errors[1] * 0.999 }).influences).toBe(3);
    const capped = reduce(geometry, bake, { error: errors[2], maxInfluences: 2 });
    expect(capped.influences).toBe(2);
    expect(capped.error).toBe(errors[1]);
  });

  it('writes weights rescaled to the original sum of each vertex, heaviest first, and zeros after them, keeping the index type', () => {
    const arm = createArm();
    const { bake } = bakeArm(arm);
    const geometry = skinGeometry(HAND_VERTICES, { indexType: 'uint8', normalizedWeights: true });
    const result = reduce(geometry, bake, { error: 0, maxInfluences: 2 });
    const indices = result.geometry.getAttribute('skinIndex') as BufferAttribute;
    const weights = result.geometry.getAttribute('skinWeight') as BufferAttribute;
    expect(indices.array).toBeInstanceOf(Uint8Array);
    expect(indices.itemSize).toBe(4);
    expect(weights.array).toBeInstanceOf(Float32Array);
    expect(weights.itemSize).toBe(4);
    expect(weights.normalized).toBe(false);
    expect(result.influences).toBe(2);
    const original = geometry.getAttribute('skinWeight');
    for (let v = 0; v < weights.count; v++) {
      const sum = [0, 1, 2, 3].reduce((total, slot) => total + original.getComponent(v, slot), 0);
      const row = [0, 1, 2, 3].map((slot) => weights.getComponent(v, slot));
      expect(row[0]).toBeGreaterThanOrEqual(row[1]);
      expect(row[1]).toBeGreaterThanOrEqual(0);
      expect(row[2]).toBe(0);
      expect(row[3]).toBe(0);
      expect(Math.abs(row[0] + row[1] - sum)).toBeLessThanOrEqual(1e-6);
      expect(indices.getComponent(v, 0)).toBeLessThan(BONE_ORDER.length);
    }
    expect(Array.from(indices.array.slice(0, 2))).toEqual([boneIndex('root'), 0]);
    expect(weights.getComponent(0, 0)).toBe(1);
    expect(weights.getComponent(0, 1)).toBe(0);
  });

  it('merges a light influence into its nearest kept ancestor when that moves the vertex less than renormalizing', () => {
    const arm = createArm();
    const { bake, poses } = bakeArm(arm);
    const geometry = skinGeometry([{ position: [0.1, 1.3, 0], bones: ['arm', 'hand', 'finger'], weights: [0.4, 0.35, 0.25] }, RIGID]);
    const merged = withInfluences(geometry, [[{ bone: boneIndex('hand'), weight: 0.6 }, { bone: boneIndex('arm'), weight: 0.4 }], RIGID_INFLUENCES]);
    const renormalized = withInfluences(geometry, [[{ bone: boneIndex('arm'), weight: 0.4 / 0.75 }, { bone: boneIndex('hand'), weight: 0.35 / 0.75 }], RIGID_INFLUENCES]);
    resources.push(merged, renormalized);
    expect(relativeError(geometry, merged, poses)).toBeLessThan(relativeError(geometry, renormalized, poses) / 2);

    const result = reduce(geometry, bake, { error: 0, maxInfluences: 2 });
    const [vertex] = readInfluences(result.geometry);
    expect(vertex.map((influence) => influence.bone)).toEqual([boneIndex('hand'), boneIndex('arm')]);
    expectRelativelyClose(vertex[0].weight, 0.6, 1e-6);
    expectRelativelyClose(vertex[1].weight, 0.4, 1e-6);
    expectRelativelyClose(result.error, relativeError(geometry, merged, poses));
  });

  it('drops an influence that has no ancestor among the bones and renormalizes the others', () => {
    const arm = createArm();
    const { bake } = bakeArm(arm);
    const geometry = skinGeometry([{ position: [0.9, 0, 0], bones: ['other', 'root'], weights: [0.4, 0.6] }, RIGID]);
    const [vertex] = readInfluences(reduce(geometry, bake, { error: 0, maxInfluences: 1 }).geometry);
    expect(vertex).toEqual([{ bone: boneIndex('root'), weight: 1 }]);
  });

  it('makes only exact reductions with a zero error: unused slots, repeated bones and bones equal in every frame', () => {
    const arm = createArm();
    const { bake } = bakeArm(arm);
    const geometry = skinGeometry([
      { position: [0.2, 1.1, -0.1], bones: ['hand', 'arm', 'root', 'twin'], weights: [0.375, 0.25, 0.25, 0.125] },
      { position: [0, 0.5, 0.1], bones: ['finger', 'arm', 'hand'], weights: [0.2, 0.5, 0.3] },
      { position: [0.1, 0.8, 0], bones: ['arm', 'hand', 'arm'], weights: [0.25, 0.375, 0.375] }
    ]);
    const result = reduce(geometry, bake, { error: 0 });
    expect(result.influences).toBe(3);
    expect(result.error).toBe(0);
    const [twin, kept, repeated] = readInfluences(result.geometry);
    expect(repeated).toEqual([{ bone: boneIndex('arm'), weight: 0.625 }, { bone: boneIndex('hand'), weight: 0.375 }]);
    expect(twin).toEqual([
      { bone: boneIndex('hand'), weight: 0.5 },
      { bone: boneIndex('arm'), weight: 0.25 },
      { bone: boneIndex('root'), weight: 0.25 }
    ]);
    expect(kept).toEqual([
      { bone: boneIndex('arm'), weight: Math.fround(0.5) },
      { bone: boneIndex('hand'), weight: Math.fround(0.3) },
      { bone: boneIndex('finger'), weight: Math.fround(0.2) }
    ]);
  });

  it('measures in the space of the bind matrix, relative or absolute', () => {
    const arm = createArm();
    const { bake, poses } = bakeArm(arm);
    const geometry = skinGeometry(HAND_VERTICES);
    const bindMatrix = new Matrix4().compose(new Vector3(0.3, -0.2, 0.5), new Quaternion().setFromAxisAngle(new Vector3(0, 1, 0), 0.7), new Vector3(2, 1.5, 0.5));
    const relative = reduce(geometry, bake, { error: 0, maxInfluences: 1, bindMatrix });
    expectRelativelyClose(relative.error, relativeError(geometry, relative.geometry, poses, bindMatrix));
    const absolute = reduce(geometry, bake, { error: 0, maxInfluences: 1, bindMatrix, errorAbsolute: true });
    expectRelativelyClose(absolute.error, displacement(geometry, absolute.geometry, poses, bindMatrix));
    expect(absolute.error).not.toBeCloseTo(relative.error, 3);
    expect(reduce(geometry, bake, { error: absolute.error * 1.0001, bindMatrix, errorAbsolute: true }).influences).toBe(1);
  });

  it('samples clips with a temporary mixer at each multiple of the sample period and at the clip end, restoring the bones', () => {
    const arm = createArm();
    const reference = createArm();
    const geometry = skinGeometry(HAND_VERTICES);
    const wave = new AnimationClip('wave', 1, [
      new QuaternionKeyframeTrack('arm.quaternion', [0, 1], [...new Quaternion().toArray(), ...new Quaternion().setFromAxisAngle(new Vector3(0, 0, 1), 1.5).toArray()]),
      new QuaternionKeyframeTrack('finger.quaternion', [0, 1], [...new Quaternion().toArray(), ...new Quaternion().setFromAxisAngle(new Vector3(1, 0, 0), 0.1).toArray()])
    ]);
    const nod = new AnimationClip('nod', 0.6, [
      new QuaternionKeyframeTrack('hand.quaternion', [0, 0.3, 0.6], [
        ...new Quaternion().toArray(), ...new Quaternion().setFromAxisAngle(new Vector3(1, 0, 0), 1.1).toArray(), ...new Quaternion().toArray()
      ])
    ]);
    poseArm(arm, 0.2);
    arm.armature.updateMatrixWorld(true);
    const before = snapshotArm(arm);

    const clipPoses = { skeleton: arm.skeleton, clips: [wave, nod] };
    const sampled = reduce(geometry, { ...clipPoses, root: arm.armature, samplesPerSecond: 4 }, { error: 0, maxInfluences: 1 });
    expect(snapshotArm(arm)).toEqual(before);
    const expected = mixerPoses(reference, 0.2, [[wave, [0, 0.25, 0.5, 0.75, 1]], [nod, [0, 0.25, 0.5, 0.6]]]);
    expectRelativelyClose(sampled.error, relativeError(geometry, sampled.geometry, expected));

    const defaultRate = reduce(geometry, clipPoses, { error: 0, maxInfluences: 1 });
    expect(snapshotArm(arm)).toEqual(before);
    const times = (duration: number): number[] => [...Array.from({ length: Math.ceil(duration * 30) }, (_, k) => k / 30), duration];
    expectRelativelyClose(defaultRate.error, relativeError(geometry, defaultRate.geometry, mixerPoses(reference, 0.2, [[wave, times(1)], [nod, times(0.6)]])));
  });

  it('never modifies the input and shares the index and the other attributes', () => {
    const arm = createArm();
    const { bake } = bakeArm(arm);
    const geometry = skinGeometry(HAND_VERTICES);
    geometry.setIndex([0, 1, 2, 3, 4, 5, 6, 0, 2]);
    const normal = new Float32BufferAttribute(new Float32Array(HAND_VERTICES.length * 3).fill(1), 3);
    geometry.setAttribute('normal', normal);
    geometry.morphAttributes.position = [new Float32BufferAttribute(new Float32Array(HAND_VERTICES.length * 3), 3)];
    const skinIndex = geometry.getAttribute('skinIndex') as BufferAttribute;
    const skinWeight = geometry.getAttribute('skinWeight') as BufferAttribute;
    const indexCopy = skinIndex.array.slice();
    const weightCopy = skinWeight.array.slice();
    const versions = [skinIndex.version, skinWeight.version];

    const result = reduce(geometry, bake, { error: 0, maxInfluences: 1 });
    expect(result.geometry).not.toBe(geometry);
    expect(geometry.getAttribute('skinIndex')).toBe(skinIndex);
    expect(geometry.getAttribute('skinWeight')).toBe(skinWeight);
    expect(skinIndex.array).toEqual(indexCopy);
    expect(skinWeight.array).toEqual(weightCopy);
    expect([skinIndex.version, skinWeight.version]).toEqual(versions);
    expect(result.geometry.getAttribute('skinIndex')).not.toBe(skinIndex);
    expect(result.geometry.getAttribute('skinWeight')).not.toBe(skinWeight);
    expect(result.geometry.index).toBe(geometry.index);
    expect(result.geometry.getAttribute('position')).toBe(geometry.getAttribute('position'));
    expect(result.geometry.getAttribute('normal')).toBe(normal);
    expect(result.geometry.morphAttributes.position).toBe(geometry.morphAttributes.position);
  });

  it('rejects geometries without skin attributes, bones outside the skeleton and invalid options or poses', () => {
    const arm = createArm();
    const { bake } = bakeArm(arm);
    const geometry = skinGeometry(HAND_VERTICES);
    const plain = new BoxGeometry();
    resources.push(plain);
    const missing = thrown(() => reduceSkinInfluences(plain, bake, { error: 0 }));
    expect(missing).toBeInstanceOf(Error);
    expect(missing).not.toBeInstanceOf(RangeError);

    const outside = skinGeometry([{ position: [0, 0, 0], bones: ['root', 'arm'], weights: [0.5, 0.5] }]);
    (outside.getAttribute('skinIndex') as BufferAttribute).setX(0, BONE_ORDER.length);
    expect(thrown(() => reduceSkinInfluences(outside, bake, { error: 0 }))).toBeInstanceOf(RangeError);

    for (const error of [undefined, Number.NaN, Infinity, -0.1]) {
      expect(thrown(() => reduceSkinInfluences(geometry, bake, { error } as ReduceSkinInfluencesOptions))).toBeInstanceOf(RangeError);
    }
    for (const maxInfluences of [0, 5, 1.5, Number.NaN]) {
      expect(thrown(() => reduceSkinInfluences(geometry, bake, { error: 0, maxInfluences }))).toBeInstanceOf(RangeError);
    }
    const empty = new SkeletalAnimationBake(arm.skeleton);
    resources.push(empty);
    expect(thrown(() => reduceSkinInfluences(geometry, empty, { error: 0 }))).toBeInstanceOf(RangeError);
    expect(thrown(() => reduceSkinInfluences(geometry, { skeleton: arm.skeleton, root: arm.armature, clips: [] }, { error: 0 }))).toBeInstanceOf(RangeError);
    const clip = new AnimationClip('still', 1, []);
    for (const samplesPerSecond of [0, -1, Number.NaN, Infinity]) {
      const poses = { skeleton: arm.skeleton, root: arm.armature, clips: [clip], samplesPerSecond };
      expect(thrown(() => reduceSkinInfluences(geometry, poses, { error: 0 }))).toBeInstanceOf(RangeError);
    }
  });
});

describe('referenced vertices', () => {
  /** Vertices using exactly 1, 2, 3 and 4 slots. */
  const SLOT_VERTICES: readonly VertexSpec[] = [HAND_VERTICES[0], HAND_VERTICES[1], HAND_VERTICES[2], HAND_VERTICES[4]];

  /** Largest displacement over the listed vertices and poses, relative to the largest extent of their bind-space box. */
  function referencedRelativeError(original: BufferGeometry, reduced: BufferGeometry, poses: readonly Float32Array[], referenced: readonly number[]): number {
    const positions = bindPositions(original, new Matrix4());
    const before = readInfluences(original);
    const after = readInfluences(reduced);
    let worst = 0;
    for (const v of referenced) {
      for (const pose of poses) worst = Math.max(worst, skin(positions[v], before[v], pose).distanceTo(skin(positions[v], after[v], pose)));
    }
    const size = new Box3().setFromPoints(referenced.map((v) => positions[v])).getSize(new Vector3());
    return worst / Math.max(size.x, size.y, size.z);
  }

  function slotsOf(geometry: BufferGeometry, referenced: readonly number[]): number {
    const influences = readInfluences(geometry);
    return Math.max(1, ...referenced.map((v) => influences[v].length));
  }

  function createMesh(geometry: BufferGeometry): InstancedMesh2 {
    const mesh = new InstancedMesh2(geometry, new MeshBasicMaterial(), { capacity: 1 });
    meshes.push(mesh);
    return mesh;
  }

  describe('influence count', () => {
    it('counts the slots of the vertices the index references, repeated entries once', () => {
      const geometry = skinGeometry(SLOT_VERTICES);
      const mesh = createMesh(geometry);
      const cases: ReadonlyArray<readonly [number[], number]> = [[[0, 0, 0], 1], [[0, 1, 0, 1, 1, 0], 2], [[2, 0, 1, 1, 2, 0], 3], [[3, 0, 0], 4], [[1, 0, 1], 2]];
      for (const [index, expected] of cases) {
        geometry.setIndex(index);
        expect(getSkinInfluences(mesh)).toBe(expected);
      }
      geometry.setIndex([]);
      expect(getSkinInfluences(mesh)).toBe(1);
      geometry.setIndex(null);
      expect(getSkinInfluences(mesh)).toBe(4);
      geometry.setIndex([0, 0, 0]);
      expect(getSkinInfluences(mesh)).toBe(1);
    });

    it('reads the whole index, ignoring draw range and groups', () => {
      const geometry = skinGeometry(SLOT_VERTICES);
      geometry.setIndex([2, 2, 2, 0, 0, 0]);
      geometry.setDrawRange(3, 3);
      geometry.addGroup(3, 3, 0);
      expect(getSkinInfluences(createMesh(geometry))).toBe(3);
    });

    it('rescans when the index version changes, not when its array changes alone', () => {
      const geometry = skinGeometry(SLOT_VERTICES);
      const index = new BufferAttribute(new Uint16Array([0, 0, 1]), 1);
      geometry.setIndex(index);
      const mesh = createMesh(geometry);
      expect(getSkinInfluences(mesh)).toBe(2);
      index.setX(2, 3);
      expect(getSkinInfluences(mesh)).toBe(2);
      index.needsUpdate = true;
      expect(getSkinInfluences(mesh)).toBe(4);
      index.setX(2, 0);
      index.needsUpdate = true;
      expect(getSkinInfluences(mesh)).toBe(1);
    });

    it('gives LOD levels sharing the attributes their own count from their own index', () => {
      const owner = skinGeometry(SLOT_VERTICES);
      owner.setIndex([3, 0, 0]);
      const level = new BufferGeometry();
      resources.push(level);
      for (const name of ['position', 'skinIndex', 'skinWeight']) level.setAttribute(name, owner.getAttribute(name));
      level.setIndex([0, 0, 0]);
      const mesh = createMesh(owner);
      mesh.addLOD(level, new MeshBasicMaterial(), 10);
      const levelMesh = (mesh.LODInfo as NonNullable<typeof mesh.LODInfo>).objects[1];
      meshes.push(levelMesh);
      expect(getSkinInfluences(mesh)).toBe(4);
      expect(getSkinInfluences(levelMesh)).toBe(1);
    });
  });

  describe('reduceSkinInfluences', () => {
    /** Largest extent of the referenced vertices (y from -2 to -0.5); every vertex spans 3.4. */
    const REFERENCED_EXTENT = 1.5;

    /** Referenced: a rigid vertex and a two-bone vertex. Unreferenced: four bones, repeated bones and four bones with a twin. */
    function partlyReferenced(): { geometry: BufferGeometry; referenced: number[] } {
      const geometry = skinGeometry([
        HAND_VERTICES[4],
        { position: [0, -2, 0.2], bones: ['root'], weights: [1] },
        { position: [0.1, 0.8, 0], bones: ['arm', 'hand', 'arm'], weights: [0.25, 0.375, 0.375] },
        HAND_VERTICES[1],
        HAND_VERTICES[6]
      ]);
      geometry.setIndex([1, 3, 1, 3, 3, 1]);
      return { geometry, referenced: [1, 3] };
    }

    it('chooses the count and measures the error, in the extent of the referenced vertices, from those vertices only', () => {
      const arm = createArm();
      const { bake, poses } = bakeArm(arm);
      const { geometry, referenced } = partlyReferenced();

      const exact = reduce(geometry, bake, { error: 0 });
      expect(exact.influences).toBe(2);
      expect(exact.error).toBe(0);
      expect(referencedRelativeError(geometry, exact.geometry, poses, referenced)).toBeLessThanOrEqual(1e-6);

      const single = reduce(geometry, bake, { error: 0, maxInfluences: 1 });
      expect(single.influences).toBe(1);
      expect(single.error).toBeGreaterThan(0);
      expectRelativelyClose(single.error, referencedRelativeError(geometry, single.geometry, poses, referenced));
      expect(reduce(geometry, bake, { error: single.error }).influences).toBe(1);
      expect(reduce(geometry, bake, { error: single.error * 0.999 }).influences).toBe(2);

      const absolute = reduce(geometry, bake, { error: 0, maxInfluences: 1, errorAbsolute: true });
      expectRelativelyClose(absolute.error, single.error * REFERENCED_EXTENT);
    });

    it('writes the N heaviest influences of unreferenced vertices, repeated bones merged, rescaled to their sum and heaviest first', () => {
      const arm = createArm();
      const { bake } = bakeArm(arm);
      const { geometry, referenced } = partlyReferenced();
      const result = reduce(geometry, bake, { error: 0 });
      const [four, rigid, repeated, pair, twin] = readInfluences(result.geometry);
      expect(slotsOf(result.geometry, referenced)).toBe(result.influences);
      expect(rigid).toEqual([{ bone: boneIndex('root'), weight: 1 }]);
      expect(pair).toEqual([{ bone: boneIndex('root'), weight: Math.fround(0.6) }, { bone: boneIndex('arm'), weight: Math.fround(0.4) }]);
      expect(four).toEqual([
        { bone: boneIndex('finger'), weight: Math.fround(0.4 / 0.7) },
        { bone: boneIndex('hand'), weight: Math.fround(0.3 / 0.7) }
      ]);
      expect(repeated).toEqual([{ bone: boneIndex('arm'), weight: 0.625 }, { bone: boneIndex('hand'), weight: 0.375 }]);
      expect(twin).toEqual([{ bone: boneIndex('hand'), weight: 0.375 / 0.625 }, { bone: boneIndex('arm'), weight: 0.25 / 0.625 }].map((influence) => ({ ...influence, weight: Math.fround(influence.weight) })));
      const weights = result.geometry.getAttribute('skinWeight');
      for (let v = 0; v < weights.count; v++) {
        expect(weights.getComponent(v, 2)).toBe(0);
        expect(weights.getComponent(v, 3)).toBe(0);
      }
    });

    it('measures nothing with an empty index: one influence, zero error', () => {
      const arm = createArm();
      const { bake } = bakeArm(arm);
      const { geometry } = partlyReferenced();
      geometry.setIndex([]);
      const result = reduce(geometry, bake, { error: 0 });
      expect(result.influences).toBe(1);
      expect(result.error).toBe(0);
      const sums = readInfluences(geometry).map((vertex) => vertex.reduce((total, influence) => total + influence.weight, 0));
      readInfluences(result.geometry).forEach((vertex, v) => {
        expect(vertex).toHaveLength(1);
        expectRelativelyClose(vertex[0].weight, sums[v], 1e-6);
      });
    });

    it('still rejects a bone outside the skeleton in an unreferenced vertex', () => {
      const arm = createArm();
      const { bake } = bakeArm(arm);
      const { geometry } = partlyReferenced();
      (geometry.getAttribute('skinIndex') as BufferAttribute).setX(0, BONE_ORDER.length);
      expect(thrown(() => reduceSkinInfluences(geometry, bake, { error: 0 }))).toBeInstanceOf(RangeError);
    });
  });
});

/** TRS and matrices of every bone. */
function snapshotArm(arm: Arm): number[][] {
  return BONE_ORDER.flatMap((name) => {
    const bone = arm.bones[name];
    return [bone.matrix.elements.slice(), bone.matrixWorld.elements.slice(), bone.position.toArray(), bone.quaternion.toArray(), bone.scale.toArray()];
  });
}

/**
 * `Skeleton.boneMatrices` of each clip played once and clamped by its own mixer at the given times, on a rig posed at `angle`:
 * bones a clip does not animate keep that pose.
 */
function mixerPoses(arm: Arm, angle: number, samples: ReadonlyArray<readonly [AnimationClip, readonly number[]]>): Float32Array[] {
  const poses: Float32Array[] = [];
  for (const [clip, times] of samples) {
    poseArm(arm, angle);
    const mixer = new AnimationMixer(arm.armature);
    const action = mixer.clipAction(clip);
    action.setLoop(LoopOnce, 1);
    action.clampWhenFinished = true;
    action.play();
    for (const time of times) {
      mixer.setTime(time);
      arm.armature.updateMatrixWorld(true);
      arm.skeleton.update();
      poses.push((arm.skeleton.boneMatrices as Float32Array).slice());
    }
    mixer.stopAllAction();
    mixer.uncacheRoot(arm.armature);
  }
  restArm(arm);
  return poses;
}
