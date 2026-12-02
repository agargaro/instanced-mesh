import type { AnimationClip, Object3D, Skeleton } from 'three';
import { composeAffine, copyMatrix, multiplyAffine, writeBoneRows } from '../utils/boneMatrices.js';
import { createSamplingMixer, releaseSamplingMixer } from './AnimationClips.js';

const skeletons = new WeakMap<Skeleton, SkeletonData>();

/** @internal */
export class SkeletonData {
  public readonly boneCount: number;
  /** Bone indices with every parent before its children. */
  public readonly order: Int32Array;
  /** Slot of each bone's parent world matrix. */
  public readonly parentSlots: Int32Array;
  /** Parents outside the skeleton, in slots `boneCount + 1 + i`. */
  public readonly externals: Object3D[];
  public readonly worlds: Float64Array;
  /** Bone rows of the current skeleton pose, for skin bounds. */
  public readonly rows: Float32Array;

  public constructor(skeleton: Skeleton) {
    const bones = skeleton.bones;
    const count = bones.length;
    const indices = indexBones(bones);
    const externals: Object3D[] = [];
    const parentSlots = getParentSlots(bones, indices, externals);
    const worlds = new Float64Array((count + 1 + externals.length) * 16);
    const identity = count * 16;

    worlds[identity] = 1;
    worlds[identity + 5] = 1;
    worlds[identity + 10] = 1;
    worlds[identity + 15] = 1;
    this.boneCount = count;
    this.order = sortByDepth(getDepths(bones, indices));
    this.parentSlots = parentSlots;
    this.externals = externals;
    this.worlds = worlds;
    this.rows = new Float32Array(count * 12);
  }
}

/** @internal Hierarchy data of a skeleton, rebuilt when its bone count changed. */
export function getSkeletonData(skeleton: Skeleton): SkeletonData {
  let data = skeletons.get(skeleton);

  if (data === undefined || data.boneCount !== skeleton.bones.length) {
    data = new SkeletonData(skeleton);
    skeletons.set(skeleton, data);
  }

  return data;
}

/** @internal Writes `boneWorld · boneInverse` of every bone as rows at `offset`. */
export function capturePose(skeleton: Skeleton, data: SkeletonData, updateBonesMatrices: boolean, excluded: ReadonlySet<string> | null,
  out: Float32Array, offset: number): void {
  const bones = skeleton.bones;
  const inverses = skeleton.boneInverses;
  const worlds = data.worlds;

  if (updateBonesMatrices) {
    accumulateWorlds(bones, data, excluded);
  } else {
    copyWorlds(bones, worlds);
  }

  for (let i = 0, l = data.boneCount; i < l; i++) {
    writeBoneRows(out, offset + i * 12, worlds, i * 16, inverses[i].elements);
  }
}

/** @internal Lowest common ancestor of the bones: the root bone of a single hierarchy. */
export function getBonesRoot(bones: Object3D[]): Object3D {
  let root: Object3D | null = bones[0];

  for (let i = 1, l = bones.length; i < l && root !== null; i++) {
    root = getCommonAncestor(root, bones[i]);
  }

  if (root === null) throw new Error('The bones have no common ancestor: pass "root".');

  return root;
}

/** @internal Captures `frameCount` poses of `clip` into `out`, restoring the bones afterwards. */
export function sampleClipPoses(skeleton: Skeleton, root: Object3D, clip: AnimationClip, frameCount: number, step: number,
  out: Float32Array, offset: number): void {
  const bones = skeleton.bones;
  const saved = saveBones(bones);
  const mixer = createSamplingMixer(root, clip);
  const data = getSkeletonData(skeleton);
  const duration = clip.duration;
  const size = bones.length * 12;

  try {
    for (let k = 0; k < frameCount; k++) {
      mixer.setTime(Math.min(k * step, duration));
      capturePose(skeleton, data, true, null, out, offset + k * size);
    }
  } finally {
    releaseSamplingMixer(mixer, root);
    restoreBones(bones, saved);
  }
}

/**
 * @internal Poses of `clips` at the multiples of `1 / samplesPerSecond` and at each clip end, one clip after the other.
 * @param root Root of the mixer. Default the lowest common ancestor of the bones.
 */
export function sampleClipsAtRate(skeleton: Skeleton, clips: readonly AnimationClip[], samplesPerSecond: number,
  root: Object3D = getBonesRoot(skeleton.bones)): Float32Array {
  if (!(samplesPerSecond > 0 && Number.isFinite(samplesPerSecond))) throw new RangeError('"samplesPerSecond" must be finite and positive.');

  const step = 1 / samplesPerSecond;
  const size = skeleton.bones.length * 12;
  const poses = new Float32Array(countClipSamples(clips, step) * size);
  let offset = 0;

  for (let c = 0, l = clips.length; c < l; c++) {
    const clip = clips[c];
    const count = getSampleCount(clip.duration, step);

    sampleClipPoses(skeleton, root, clip, count, step, poses, offset);
    offset += count * size;
  }

  return poses;
}

function countClipSamples(clips: readonly AnimationClip[], step: number): number {
  let count = 0;

  for (let c = 0, l = clips.length; c < l; c++) {
    count += getSampleCount(clips[c].duration, step);
  }

  return count;
}

function getSampleCount(duration: number, step: number): number {
  let count = 0;

  while (count * step < duration) {
    count++;
  }

  return count + 1;
}

function getCommonAncestor(a: Object3D, b: Object3D): Object3D | null {
  for (let node: Object3D | null = a; node !== null; node = node.parent) {
    if (isAncestorOrSelf(node, b)) return node;
  }

  return null;
}

function isAncestorOrSelf(ancestor: Object3D, node: Object3D): boolean {
  for (let current: Object3D | null = node; current !== null; current = current.parent) {
    if (current === ancestor) return true;
  }

  return false;
}

function saveBones(bones: Object3D[]): Float64Array {
  const saved = new Float64Array(bones.length * 10);

  for (let i = 0, l = bones.length; i < l; i++) {
    const bone = bones[i];
    const o = i * 10;

    bone.position.toArray(saved, o);
    bone.quaternion.toArray(saved, o + 3);
    bone.scale.toArray(saved, o + 7);
  }

  return saved;
}

function restoreBones(bones: Object3D[], saved: Float64Array): void {
  for (let i = 0, l = bones.length; i < l; i++) {
    const bone = bones[i];
    const o = i * 10;

    bone.position.fromArray(saved, o);
    bone.quaternion.fromArray(saved, o + 3);
    bone.scale.fromArray(saved, o + 7);
  }
}

function indexBones(bones: Object3D[]): Map<Object3D, number> {
  const indices = new Map<Object3D, number>();

  for (let i = 0, l = bones.length; i < l; i++) {
    indices.set(bones[i], i);
  }

  return indices;
}

function getParentSlots(bones: Object3D[], indices: Map<Object3D, number>, externals: Object3D[]): Int32Array {
  const count = bones.length;
  const parentSlots = new Int32Array(count);

  for (let i = 0; i < count; i++) {
    parentSlots[i] = getParentSlot(bones[i].parent, indices, externals, count);
  }

  return parentSlots;
}

function getParentSlot(parent: Object3D | null, indices: Map<Object3D, number>, externals: Object3D[], count: number): number {
  if (parent === null) return count;

  const index = indices.get(parent);

  if (index !== undefined) return index;

  let external = externals.indexOf(parent);

  if (external === -1) {
    external = externals.push(parent) - 1;
  }

  return count + 1 + external;
}

function getDepths(bones: Object3D[], indices: Map<Object3D, number>): Int32Array {
  const depths = new Int32Array(bones.length);

  for (let i = 0, l = bones.length; i < l; i++) {
    let depth = 0;

    for (let ancestor = bones[i].parent; ancestor !== null && indices.has(ancestor); ancestor = ancestor.parent) {
      depth++;
    }

    depths[i] = depth;
  }

  return depths;
}

function sortByDepth(depths: Int32Array): Int32Array {
  const count = depths.length;
  const order = new Int32Array(count);
  let maxDepth = 0;
  let next = 0;

  for (let i = 0; i < count; i++) {
    maxDepth = Math.max(maxDepth, depths[i]);
  }

  for (let depth = 0; depth <= maxDepth; depth++) {
    for (let i = 0; i < count; i++) {
      if (depths[i] === depth) {
        order[next++] = i;
      }
    }
  }

  return order;
}

function accumulateWorlds(bones: Object3D[], data: SkeletonData, excluded: ReadonlySet<string> | null): void {
  const worlds = data.worlds;
  const count = data.boneCount;
  const externals = data.externals;
  const order = data.order;
  const parentSlots = data.parentSlots;

  for (let e = 0, l = externals.length; e < l; e++) {
    copyMatrix(worlds, (count + 1 + e) * 16, externals[e].matrixWorld.elements);
  }

  for (let k = 0; k < count; k++) {
    const i = order[k];
    const bone = bones[i];
    const parentOffset = parentSlots[i] * 16;

    if (excluded !== null && excluded.has(bone.name)) {
      multiplyAffine(worlds, i * 16, worlds, parentOffset, bone.matrix.elements);
    } else {
      composeBone(worlds, i * 16, worlds, parentOffset, bone);
    }
  }
}

function composeBone(out: Float64Array, offset: number, parents: Float64Array, parentOffset: number, bone: Object3D): void {
  const position = bone.position;
  const quaternion = bone.quaternion;
  const scale = bone.scale;

  composeAffine(out, offset, parents, parentOffset, position.x, position.y, position.z,
    quaternion.x, quaternion.y, quaternion.z, quaternion.w, scale.x, scale.y, scale.z);
}

function copyWorlds(bones: Object3D[], worlds: Float64Array): void {
  for (let i = 0, l = bones.length; i < l; i++) {
    copyMatrix(worlds, i * 16, bones[i].matrixWorld.elements);
  }
}
