import type { Bone, BufferGeometry, Object3D, Skeleton, TypedArray, AnimationClip, Matrix4 } from 'three';
import { BufferAttribute, BufferGeometry as Geometry, Float32BufferAttribute } from 'three';
import type { SkeletalAnimationBake } from '../core/SkeletalAnimationBake.js';
import type { SkinAttribute } from '../utils/skinAttributes.js';
import type { SkinVertices } from '../utils/skinBounds.js';

import { sampleClipsAtRate } from '../core/SkeletonData.js';
import { getReferencedVertices } from '../utils/skinAttributes.js';
import { extractSkinVertices } from '../utils/skinBounds.js';

/** Poses sampled from clips, as `computeSkinBoundingBoxFromClips` samples them. */
export interface SkinClipPoses {
  /** Skeleton the geometry is bound to. */
  skeleton: Skeleton;
  /**
   * Root the clips' tracks are bound from.
   * @default the lowest common ancestor of the bones
   */
  root?: Object3D;
  clips: readonly AnimationClip[];
  /**
   * Samples at `k / samplesPerSecond` and at each clip end.
   * @default 30
   */
  samplesPerSecond?: number;
}

/** Options of `reduceSkinInfluences`. */
export interface ReduceSkinInfluencesOptions {
  /** Largest vertex displacement allowed over every measured pose, as a fraction of the largest extent of the bind-space bounding box. */
  error: number;
  /**
   * `error` in bind-space units.
   * @default false
   */
  errorAbsolute?: boolean;
  /**
   * Upper bound of the influences per vertex, 1–4.
   * @default 4
   */
  maxInfluences?: number;
  /**
   * `bindMatrix` of the meshes that draw the geometry.
   * @default identity
   */
  bindMatrix?: Matrix4;
}

/** @internal */
export interface PoseRows {
  skeleton: Skeleton;
  rows: Float32Array;
  poseCount: number;
}

/** Result of `reduceSkinInfluences`. */
export interface ReducedSkinInfluences {
  /** New geometry with new `skinIndex` and `skinWeight`, sharing every other attribute. */
  geometry: BufferGeometry;
  /** Slots its weights use, 1–4. */
  influences: number;
  /** Largest displacement over every vertex and measured pose, in the unit of `error`. */
  error: number;
}

const identity = [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1];

class VertexInfluences {
  public readonly bones = new Int32Array(4);
  public readonly weights = new Float64Array(4);
  public readonly points: Float64Array;
  public readonly candidate = new Float64Array(4);
  public readonly best = new Float64Array(4);
  public size = 0;
  public sum = 0;

  public constructor(public readonly vertices: SkinVertices, public readonly poses: PoseRows, public readonly parents: Int32Array,
    public readonly referenced: Uint8Array | null) {
    this.points = new Float64Array(4 * poses.poseCount * 3);
  }
}

/**
 * Reduces the skin influences of a geometry bound to a skeleton to the smallest count within `error`.
 * @param poses Poses the error is measured over: every frame of a bake, or poses sampled from clips.
 */
export function reduceSkinInfluences(geometry: BufferGeometry, poses: SkeletalAnimationBake | SkinClipPoses,
  options: ReduceSkinInfluencesOptions): ReducedSkinInfluences {
  const maxInfluences = checkOptions(options);
  const skinIndex = geometry.getAttribute('skinIndex') as SkinAttribute | undefined;
  const skinWeight = geometry.getAttribute('skinWeight') as SkinAttribute | undefined;

  if (skinIndex === undefined || skinWeight === undefined) throw new Error('"geometry" must have skinIndex and skinWeight attributes.');

  const rows = getPoseRows(poses);
  const vertices = extractSkinVertices(geometry, skinIndex, skinWeight, options.bindMatrix?.elements ?? identity);
  const referenced = getReferencedVertices(geometry, vertices.count);
  const influences = new VertexInfluences(vertices, rows, getParents(rows.skeleton), referenced);
  const scale = getErrorScale(influences, options.errorAbsolute === true);
  const errors = measureErrors(influences, maxInfluences);
  const count = chooseCount(errors, options.error, scale);

  return writeReduction(geometry, skinIndex, influences, count, errors[count - 1] * scale);
}

function checkOptions(options: ReduceSkinInfluencesOptions): number {
  const error = options.error as number | undefined;
  const maxInfluences = options.maxInfluences ?? 4;

  if (error === undefined || !(error >= 0 && Number.isFinite(error))) throw new RangeError('"error" must be finite and non-negative.');
  if (!Number.isInteger(maxInfluences) || maxInfluences < 1 || maxInfluences > 4) {
    throw new RangeError('"maxInfluences" must be an integer from 1 to 4.');
  }

  return maxInfluences;
}

function getPoseRows(poses: SkeletalAnimationBake | SkinClipPoses): PoseRows {
  const clips = (poses as Partial<SkinClipPoses>).clips;

  if (clips === undefined) return getBakeRows(poses as SkeletalAnimationBake);

  const { skeleton, root, samplesPerSecond = 30 } = poses as SkinClipPoses;

  if (clips.length === 0) throw new RangeError('"clips" must contain at least one clip.');

  const rows = sampleClipsAtRate(skeleton, clips, samplesPerSecond, root);

  return { skeleton, rows, poseCount: rows.length / (skeleton.bones.length * 12) };
}

function getBakeRows(bake: SkeletalAnimationBake): PoseRows {
  if (bake.clipCount === 0) throw new RangeError('The bake must contain at least one clip.');

  return { skeleton: bake.skeleton, rows: bake.frames, poseCount: bake.frameCount };
}

function getParents(skeleton: Skeleton): Int32Array {
  const bones = skeleton.bones;
  const parents = new Int32Array(bones.length);

  for (let i = 0, l = bones.length; i < l; i++) {
    parents[i] = findAncestor(bones, bones[i].parent);
  }

  return parents;
}

function findAncestor(bones: Bone[], start: Object3D | null): number {
  for (let node = start; node !== null; node = node.parent) {
    const index = bones.indexOf(node as Bone);

    if (index !== -1) return index;
  }

  return -1;
}

function getErrorScale(influences: VertexInfluences, absolute: boolean): number {
  if (absolute) return 1;

  const positions = influences.vertices.positions;
  const bounds = [Infinity, Infinity, Infinity, -Infinity, -Infinity, -Infinity];

  for (let v = 0, l = influences.vertices.count; v < l; v++) {
    if (!isReferenced(influences, v)) continue;

    for (let axis = 0; axis < 3; axis++) {
      const value = positions[v * 3 + axis];

      if (value < bounds[axis]) {
        bounds[axis] = value;
      }

      if (value > bounds[axis + 3]) {
        bounds[axis + 3] = value;
      }
    }
  }

  const extent = Math.max(bounds[3] - bounds[0], bounds[4] - bounds[1], bounds[5] - bounds[2]);

  return extent > 0 ? 1 / extent : 1;
}

function isReferenced(influences: VertexInfluences, v: number): boolean {
  const referenced = influences.referenced;

  return referenced === null || referenced[v] === 1;
}

function measureErrors(influences: VertexInfluences, maxInfluences: number): Float64Array {
  const errors = new Float64Array(maxInfluences);

  for (let v = 0, l = influences.vertices.count; v < l; v++) {
    if (!isReferenced(influences, v)) continue;

    loadVertex(influences, v);

    for (let count = 1; count <= maxInfluences; count++) {
      const displacement = reduceVertex(influences, count);

      if (displacement > errors[count - 1]) {
        errors[count - 1] = displacement;
      }
    }
  }

  return errors;
}

function chooseCount(errors: Float64Array, tolerance: number, scale: number): number {
  const last = errors.length;

  for (let count = 1; count < last; count++) {
    if (errors[count - 1] * scale <= tolerance) return count;
  }

  return last;
}

function loadVertex(influences: VertexInfluences, v: number): void {
  loadWeights(influences, v);
  movePoints(influences, v);
}

function loadWeights(influences: VertexInfluences, v: number): void {
  const vertices = influences.vertices;
  const boneCount = influences.parents.length;
  let size = 0;
  let sum = 0;

  for (let k = v * 4, e = k + 4; k < e; k++) {
    const row = vertices.offsets[k];

    if (row === -1) continue;
    if (row >= boneCount * 12) throw new RangeError('Every skinIndex with a nonzero weight must be a bone of the skeleton.');

    size = addInfluence(influences, size, row / 12, vertices.weights[k]);
    sum += vertices.weights[k];
  }

  influences.size = size;
  influences.sum = sum;
}

function addInfluence(influences: VertexInfluences, size: number, bone: number, weight: number): number {
  const bones = influences.bones;

  for (let i = 0; i < size; i++) {
    if (bones[i] !== bone) continue;

    influences.weights[i] += weight;
    return size;
  }

  bones[size] = bone;
  influences.weights[size] = weight;
  return size + 1;
}

function movePoints(influences: VertexInfluences, v: number): void {
  const { poses, points, bones } = influences;
  const positions = influences.vertices.positions;
  const rows = poses.rows;
  const poseSize = influences.parents.length * 12;
  const x = positions[v * 3], y = positions[v * 3 + 1], z = positions[v * 3 + 2];

  for (let i = 0, l = influences.size; i < l; i++) {
    for (let f = 0, p = poses.poseCount; f < p; f++) {
      const o = f * poseSize + bones[i] * 12;
      const out = (i * p + f) * 3;

      points[out] = rows[o] * x + rows[o + 1] * y + rows[o + 2] * z + rows[o + 3];
      points[out + 1] = rows[o + 4] * x + rows[o + 5] * y + rows[o + 6] * z + rows[o + 7];
      points[out + 2] = rows[o + 8] * x + rows[o + 9] * y + rows[o + 10] * z + rows[o + 11];
    }
  }
}

function reduceVertex(influences: VertexInfluences, count: number): number {
  const { candidate, best } = influences;

  keepHeaviest(influences, count);

  const heaviest = measureCandidate(influences);

  best.set(candidate);
  mergeLightest(influences, count);

  const merged = measureCandidate(influences);

  if (merged >= heaviest) return heaviest;

  best.set(candidate);
  return merged;
}

function keepHeaviest(influences: VertexInfluences, count: number): void {
  const { weights, candidate } = influences;
  const size = influences.size;
  let kept = 0;

  for (let i = 0; i < size; i++) {
    let heavier = 0;

    for (let j = 0; j < size; j++) {
      if (weights[j] > weights[i] || (weights[j] === weights[i] && j < i)) {
        heavier++;
      }
    }

    candidate[i] = heavier < count ? weights[i] : 0;
    kept += candidate[i];
  }

  finishCandidate(influences, kept);
}

function mergeLightest(influences: VertexInfluences, count: number): void {
  const candidate = influences.candidate;
  const size = influences.size;
  let kept = influences.sum;

  candidate.set(influences.weights);

  for (let alive = size; alive > count; alive--) {
    const lightest = findLightest(candidate, size);
    const target = findKeptAncestor(influences, lightest);

    if (target === -1) {
      kept -= candidate[lightest];
    } else {
      candidate[target] += candidate[lightest];
    }

    candidate[lightest] = 0;
  }

  finishCandidate(influences, kept);
}

function findLightest(candidate: Float64Array, size: number): number {
  let lightest = -1;

  for (let i = 0; i < size; i++) {
    if (candidate[i] !== 0 && (lightest === -1 || candidate[i] <= candidate[lightest])) {
      lightest = i;
    }
  }

  return lightest;
}

function findKeptAncestor(influences: VertexInfluences, slot: number): number {
  const { bones, candidate, parents } = influences;
  const size = influences.size;

  for (let bone = parents[bones[slot]]; bone !== -1; bone = parents[bone]) {
    for (let i = 0; i < size; i++) {
      if (i !== slot && bones[i] === bone && candidate[i] !== 0) return i;
    }
  }

  return -1;
}

function finishCandidate(influences: VertexInfluences, kept: number): void {
  const candidate = influences.candidate;
  const factor = kept === influences.sum || kept === 0 ? 1 : influences.sum / kept;

  for (let i = 0, l = influences.size; i < l; i++) {
    candidate[i] = Math.fround(candidate[i] * factor);
  }
}

function measureCandidate(influences: VertexInfluences): number {
  const { weights, candidate, points } = influences;
  const poseCount = influences.poses.poseCount;
  let worst = 0;

  for (let f = 0; f < poseCount; f++) {
    let dx = 0, dy = 0, dz = 0;

    for (let i = 0, l = influences.size; i < l; i++) {
      const delta = weights[i] - candidate[i];
      const o = (i * poseCount + f) * 3;

      dx += delta * points[o];
      dy += delta * points[o + 1];
      dz += delta * points[o + 2];
    }

    worst = Math.max(worst, Math.sqrt(dx * dx + dy * dy + dz * dz));
  }

  return worst;
}

function writeReduction(geometry: BufferGeometry, skinIndex: SkinAttribute, influences: VertexInfluences, count: number, error: number): ReducedSkinInfluences {
  const vertexCount = influences.vertices.count;
  const IndexArray = skinIndex.array.constructor as new (length: number) => TypedArray;
  const indices = new IndexArray(vertexCount * 4);
  const weights = new Float32Array(vertexCount * 4);
  const used = writeVertices(influences, count, indices, weights);
  const result = shareGeometry(geometry);

  result.setAttribute('skinIndex', new BufferAttribute(indices, 4));
  result.setAttribute('skinWeight', new Float32BufferAttribute(weights, 4));
  return { geometry: result, influences: used, error };
}

function writeVertices(influences: VertexInfluences, count: number, indices: TypedArray, weights: Float32Array): number {
  let used = 1;

  for (let v = 0, l = influences.vertices.count; v < l; v++) {
    const isMeasured = isReferenced(influences, v);

    if (isMeasured) {
      reduceMeasured(influences, v, count);
    } else {
      reduceUnmeasured(influences, v, count);
    }

    const written = writeVertex(influences, indices, weights, v * 4);

    if (isMeasured && written > used) {
      used = written;
    }
  }

  return used;
}

function reduceMeasured(influences: VertexInfluences, v: number, count: number): void {
  loadVertex(influences, v);
  reduceVertex(influences, count);
}

function reduceUnmeasured(influences: VertexInfluences, v: number, count: number): void {
  loadWeights(influences, v);
  keepHeaviest(influences, count);
  influences.best.set(influences.candidate);
}

function writeVertex(influences: VertexInfluences, indices: TypedArray, weights: Float32Array, offset: number): number {
  const { best, bones } = influences;
  const size = influences.size;
  let written = 0;

  for (let i = 0; i < size; i++) {
    if (best[i] === 0) continue;

    let slot = offset + written;

    for (; slot > offset && weights[slot - 1] < best[i]; slot--) {
      weights[slot] = weights[slot - 1];
      indices[slot] = indices[slot - 1];
    }

    weights[slot] = best[i];
    indices[slot] = bones[i];
    written++;
  }

  return written;
}

function shareGeometry(geometry: BufferGeometry): BufferGeometry {
  const result = new Geometry();
  const names = Object.keys(geometry.attributes);
  const morphAttributes = geometry.morphAttributes as Record<string, SkinAttribute[]>;
  const sharedMorphAttributes = result.morphAttributes as Record<string, SkinAttribute[]>;
  const targets = Object.keys(morphAttributes);
  const groups = geometry.groups;

  result.name = geometry.name;
  result.setIndex(geometry.index);
  for (let i = 0, l = names.length; i < l; i++) {
    result.setAttribute(names[i], geometry.attributes[names[i]]);
  }

  for (let i = 0, l = targets.length; i < l; i++) {
    sharedMorphAttributes[targets[i]] = morphAttributes[targets[i]];
  }

  result.morphTargetsRelative = geometry.morphTargetsRelative;
  for (let i = 0, l = groups.length; i < l; i++) {
    result.addGroup(groups[i].start, groups[i].count, groups[i].materialIndex);
  }

  result.setDrawRange(geometry.drawRange.start, geometry.drawRange.count);
  return result;
}
