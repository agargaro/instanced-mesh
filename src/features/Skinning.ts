import type { AnimationClip, Box3, Object3D, Skeleton, Sphere } from 'three';
import { Matrix4 } from 'three';
import { InstanceBuffer } from '../core/InstanceBuffer.js';
import { InstancedMesh2 } from '../core/InstancedMesh2.js';
import type { SkeletalAnimationBake } from '../core/SkeletalAnimationBake.js';
import { capturePose, getSkeletonData, sampleClipsAtRate } from '../core/SkeletonData.js';
import { SkinBounds } from '../core/SkinBounds.js';
import {
  blendRows, fadeRowOffset, getFadeWeight, getFramePosition, getInnerFadeWeight, getRowFirstFrame, nestedRecordSize, oldestRowOffset, playbackRowSize,
  previousRowOffset, writeInterpolatedRows, writeStoppedRecord
} from '../utils/animationRecords.js';
import { writeMatrixFromRows, writeRowsFromMatrix } from '../utils/boneMatrices.js';
import { getGeometryBoundingBox, getGeometryBoundingSphere } from '../utils/getGeometryBounds.js';
import { writeIdentityRows } from '../utils/matrixArray.js';
import { hasSkinAttributes } from '../utils/skinAttributes.js';
import { expandByGeometry } from '../utils/skinBounds.js';
import { expandByHulls, getSkinHulls } from '../utils/skinHulls.js';
import './LOD.js';

declare module '../core/InstancedMesh2.js' {
  interface InstancedMesh2 {
    /**
     * Stores one pose of `skeleton` per instance, as `SkinnedMesh.bind` with one skeleton state per instance.
     * @param disableMatrixAutoUpdate Sets `matrixAutoUpdate` and `matrixWorldAutoUpdate` of every bone to `false`.
     * @param bindMatrix Copied into `bindMatrix`. Default identity.
     */
    initSkeleton(skeleton: Skeleton, disableMatrixAutoUpdate?: boolean, bindMatrix?: Matrix4): void;
    /**
     * Captures the current skeleton pose into an instance, as `Skeleton.update`, and stops its baked playback.
     * @param updateBonesMatrices Composes the bone matrices from position, quaternion and scale; with `false`, uses `matrixWorld`.
     * @param excludeBonesSet Names of bones whose current `matrix` is used instead of their position, quaternion and scale.
     */
    setBonesAt(id: number, updateBonesMatrices?: boolean, excludeBonesSet?: ReadonlySet<string> | null): void;
    /** Writes an instance pose from bone matrices in the `Skeleton.boneMatrices` layout and stops its baked playback. */
    setBoneMatricesAt(id: number, boneMatrices: ArrayLike<number>, offset?: number): void;
    /** Reads the pose an instance shows in the `Skeleton.boneMatrices` layout into `target`. */
    getBoneMatricesAt(id: number, target: Float32Array, offset?: number): Float32Array;
    /** Copies the captured pose and the baked playback of `sourceId` into `id`. */
    copyBonesAt(id: number, sourceId: number): void;
    /** Transform of a bone of the shown pose in instance space: multiplied by the instance matrix, it places an object on the bone. */
    getBoneMatrixAt(id: number, boneIndex: number, target: Matrix4): Matrix4;
    /** Sets `skinBoundingBox` to the current skeleton pose and every frame of the animation bake. */
    computeSkinBoundingBox(): void;
    /** Expands `skinBoundingBox` by the current skeleton pose. */
    expandSkinBoundingBox(): void;
    /**
     * Sets `skinBoundingBox` to the poses of `clips`, sampled with a temporary `AnimationMixer`, and every frame of the animation bake.
     * @param highPrecision Skins every vertex with every sample instead of bounding per-bone convex hulls.
     * @param root Root of the mixer. Default the lowest common ancestor of the bones.
     */
    computeSkinBoundingBoxFromClips(clips: readonly AnimationClip[], samplesPerSecond?: number, highPrecision?: boolean, root?: Object3D): void;
    /** Sets `skinBoundingBox` to `box` and keeps it: baked frames no longer expand it, until a compute call or `initSkeleton`. */
    setSkinBoundingBox(box: Box3): void;

    /** @internal Pose bounds through `bindMatrixInverse`, or the geometry bounds when the owner draws rigid. Reused. */
    getSkinCullingBox(): Box3;
    /** @internal Sphere of `getSkinCullingBox`. Reused. */ getSkinCullingSphere(): Sphere;
    /** @internal Computes the skin culling box and sphere of the owner from `skinBoundingBox` and `bindMatrixInverse`. */
    updateSkinCullingBounds(): void;
    /** @internal Expands the skin bounds by the frames added to the bake since the last expansion. */
    syncBakedSkinBounds(): void;
  }
}

const skeletonMessage = 'Call initSkeleton before using bone poses.';
const _inverse = new Matrix4();
const _identity = new Matrix4();
let _rows = new Float32Array(0);
let _fadeRows = new Float32Array(0);
let _oldestRows = new Float32Array(0);

InstancedMesh2.prototype.initSkeleton = function (this: InstancedMesh2, skeleton, disableMatrixAutoUpdate = true, bindMatrix = _identity) {
  this.assertNotLODLevel();

  const bones = skeleton.bones;

  if (bones.length === 0) throw new RangeError('The skeleton has no bones.');
  if (skeleton === this._skeleton) return;

  const dropsBake = this._skeletalBake !== null;

  this._boneBuffer?.adapter.dispose();
  if (dropsBake) {
    dropSkeletalBake(this);
  }

  this._skeleton = skeleton;
  this._posesAllocated = false;
  shareSkinBuffers(this, new InstanceBuffer(bones.length * 12, 0), dropsBake);
  if (disableMatrixAutoUpdate) {
    disableBoneUpdates(bones);
  }

  this.bindMatrix.copy(bindMatrix);
  this.bindMatrixInverse.copy(bindMatrix).invert();
  this._skinBounds ??= new SkinBounds();
  this.computeSkinBoundingBox();
};

InstancedMesh2.prototype.setBonesAt = function (this: InstancedMesh2, id, updateBonesMatrices = true, excludeBonesSet = null) {
  const owner = this._instanceOwner;
  const skeleton = getSkeleton(owner);
  const buffer = getPoseBuffer(owner);

  capturePose(skeleton, getSkeletonData(skeleton), updateBonesMatrices, excludeBonesSet, buffer.array, id * buffer.itemSize);
  endPoseWrite(owner, buffer, id);
};

InstancedMesh2.prototype.setBoneMatricesAt = function (this: InstancedMesh2, id, boneMatrices, offset = 0) {
  const owner = this._instanceOwner;
  const boneCount = getSkeleton(owner).bones.length;

  if (boneMatrices.length - offset < boneCount * 16) throw new RangeError('The bone matrices must contain 16 values per bone after the offset.');

  const buffer = getPoseBuffer(owner);
  const array = buffer.array;
  const start = id * buffer.itemSize;

  for (let i = 0; i < boneCount; i++) {
    writeRowsFromMatrix(array, start + i * 12, boneMatrices, offset + i * 16);
  }

  endPoseWrite(owner, buffer, id);
};

InstancedMesh2.prototype.getBoneMatricesAt = function (this: InstancedMesh2, id, target, offset = 0) {
  const boneCount = getSkeleton(this).bones.length;
  const rows = getPoseRows(this._instanceOwner, id, boneCount, 0, boneCount);

  for (let i = 0; i < boneCount; i++) {
    writeMatrixFromRows(target, offset + i * 16, rows, i * 12);
  }

  return target;
};

InstancedMesh2.prototype.copyBonesAt = function (this: InstancedMesh2, id, sourceId) {
  getSkeleton(this);

  const owner = this._instanceOwner;

  if (owner._posesAllocated) {
    copyItem(owner._boneBuffer as InstanceBuffer, id, sourceId);
  }

  if (owner._skeletalBake !== null) {
    copyItem(owner._animationBuffer as InstanceBuffer, id, sourceId);
  }
};

InstancedMesh2.prototype.getBoneMatrixAt = function (this: InstancedMesh2, id, boneIndex, target) {
  const skeleton = getSkeleton(this);
  const boneCount = skeleton.bones.length;

  if (!Number.isInteger(boneIndex) || boneIndex < 0 || boneIndex >= boneCount) throw new RangeError('The bone index is outside the skeleton.');

  writeMatrixFromRows(target.elements, 0, getPoseRows(this._instanceOwner, id, boneCount, boneIndex, 1), 0);
  return target.multiply(_inverse.copy(skeleton.boneInverses[boneIndex]).invert()).premultiply(this.bindMatrixInverse);
};

InstancedMesh2.prototype.computeSkinBoundingBox = function (this: InstancedMesh2) {
  const bounds = getSkinBounds(this);

  resetSkinBounds(bounds);
  expandByCurrentPose(this, bounds);
  expandByBake(this, bounds, 0);
  this.updateCullingBounds();
};

InstancedMesh2.prototype.expandSkinBoundingBox = function (this: InstancedMesh2) {
  expandByCurrentPose(this, getSkinBounds(this));
  this.updateCullingBounds();
};

InstancedMesh2.prototype.computeSkinBoundingBoxFromClips = function (this: InstancedMesh2, clips, samplesPerSecond = 30, highPrecision = false, root) {
  const bounds = getSkinBounds(this);
  const skeleton = this._skeleton as Skeleton;
  const poses = sampleClipsAtRate(skeleton, clips, samplesPerSecond, root);

  resetSkinBounds(bounds);
  expandByPoses(this, bounds, poses, poses.length / (skeleton.bones.length * 12), highPrecision);
  expandByBake(this, bounds, 0);
  this.updateCullingBounds();
};

InstancedMesh2.prototype.setSkinBoundingBox = function (this: InstancedMesh2, box) {
  const bounds = getSkinBounds(this);

  if (!isFiniteBox(box) || box.isEmpty()) throw new RangeError('"box" must be a non-empty box of finite values.');

  bounds.box.copy(box);
  bounds.fixed = true;
  this.updateCullingBounds();
};

InstancedMesh2.prototype.getSkinCullingBox = function (this: InstancedMesh2) {
  const owner = this._instanceOwner;
  const geometry = owner.geometry;

  if (!hasSkinAttributes(geometry)) return getGeometryBoundingBox(geometry);

  return (owner._skinBounds as SkinBounds).culling;
};

InstancedMesh2.prototype.getSkinCullingSphere = function (this: InstancedMesh2) {
  const owner = this._instanceOwner;
  const geometry = owner.geometry;

  if (!hasSkinAttributes(geometry)) return getGeometryBoundingSphere(geometry);

  return (owner._skinBounds as SkinBounds).cullingSphere;
};

InstancedMesh2.prototype.updateSkinCullingBounds = function (this: InstancedMesh2) {
  const bounds = this._skinBounds as SkinBounds;

  bounds.culling.copy(bounds.box).applyMatrix4(this.bindMatrixInverse).getBoundingSphere(bounds.cullingSphere);
};

InstancedMesh2.prototype.syncBakedSkinBounds = function (this: InstancedMesh2) {
  const bake = this._skeletalBake;
  const bounds = this._skinBounds;

  if (bake === null || bounds === null || this._bakedBoundsFrames === bake.frameCount) return;

  expandByBake(this, bounds, this._bakedBoundsFrames);
};

function getSkeleton(mesh: InstancedMesh2): Skeleton {
  const skeleton = mesh.skeleton;

  if (skeleton === null) throw new Error(skeletonMessage);

  return skeleton;
}

function getSkinBounds(mesh: InstancedMesh2): SkinBounds {
  mesh.assertNotLODLevel();
  getSkeleton(mesh);
  return mesh._skinBounds as SkinBounds;
}

function disableBoneUpdates(bones: Object3D[]): void {
  for (let i = 0, l = bones.length; i < l; i++) {
    const bone = bones[i];

    bone.matrixAutoUpdate = false;
    bone.matrixWorldAutoUpdate = false;
  }
}

function getPoseBuffer(owner: InstancedMesh2): InstanceBuffer {
  const buffer = owner._boneBuffer as InstanceBuffer;

  if (owner._posesAllocated) return buffer;

  writeIdentityRows(buffer.increaseCapacity(owner._capacity), 0, buffer.array.length);
  owner._posesAllocated = true;
  return buffer;
}

function endPoseWrite(owner: InstancedMesh2, buffer: InstanceBuffer, id: number): void {
  buffer.markDirty(id);

  if (owner._skeletalBake === null) return;

  const records = owner._animationBuffer as InstanceBuffer;

  writeStoppedRecord(records.array, id * records.itemSize, records.itemSize);
  records.markDirty(id);
}

function dropSkeletalBake(owner: InstancedMesh2): void {
  owner._animationBuffer?.adapter.dispose();
  (owner._skeletalBake as SkeletalAnimationBake)._owners.delete(owner._bakeOwnerRef as WeakRef<InstancedMesh2>);
  owner._skeletalBake = null;
}

function shareSkinBuffers(owner: InstancedMesh2, buffer: InstanceBuffer, dropsRecords: boolean): void {
  const objects = owner._LODInfo?.objects ?? null;

  if (objects === null) {
    shareSkinBuffersWith(owner, buffer, dropsRecords);
    return;
  }

  for (let i = 0, l = objects.length; i < l; i++) {
    shareSkinBuffersWith(objects[i], buffer, dropsRecords);
  }
}

function shareSkinBuffersWith(object: InstancedMesh2, buffer: InstanceBuffer, dropsRecords: boolean): void {
  object._boneBuffer = buffer;
  if (dropsRecords) {
    object._animationBuffer = null;
  }

  object._adapter.invalidateShader();
}

function copyItem(buffer: InstanceBuffer, id: number, sourceId: number): void {
  const itemSize = buffer.itemSize;

  buffer.array.copyWithin(id * itemSize, sourceId * itemSize, (sourceId + 1) * itemSize);
  buffer.markDirty(id);
}

// eslint-disable-next-line max-lines-per-function -- hot path: runs on every pose read; the array growth moved to a function measured 5-10% slower
function getPoseRows(owner: InstancedMesh2, id: number, boneCount: number, bone: number, count: number): Float32Array {
  const size = boneCount * 12;
  const start = bone * 12;
  const poseOffset = id * size + start;
  const length = count * 12;

  if (_rows.length < size) {
    _rows = new Float32Array(size);
    _fadeRows = new Float32Array(size);
    _oldestRows = new Float32Array(size);
  }

  if (owner._skeletalBake === null) {
    writeCapturedRows(owner, poseOffset, length, _rows);
    return _rows;
  }

  const records = owner._animationBuffer as InstanceBuffer;
  const offset = id * records.itemSize;
  const clock = Math.fround(owner._animationTime);

  writeShownRows(owner, offset, poseOffset, start, length, clock, _rows);
  if (records.itemSize !== playbackRowSize) {
    blendFade(owner, offset, poseOffset, start, length, clock, _rows);
  }

  return _rows;
}

function writeCapturedRows(owner: InstancedMesh2, poseOffset: number, length: number, out: Float32Array): void {
  if (!owner._posesAllocated) {
    writeIdentityRows(out, 0, length);
  } else {
    out.set((owner._boneBuffer as InstanceBuffer).array.subarray(poseOffset, poseOffset + length));
  }
}

function writeShownRows(owner: InstancedMesh2, offset: number, poseOffset: number, start: number, length: number, clock: number, out: Float32Array): void {
  const record = (owner._animationBuffer as InstanceBuffer).array;
  const code = record[offset];

  if (code < 0) {
    writeCapturedRows(owner, poseOffset, length, out);
    return;
  }

  const bake = owner._skeletalBake as SkeletalAnimationBake;
  const frameSize = bake.boneCount * 12;
  const position = getFramePosition(record, offset, clock);
  const frame = Math.min(Math.floor(position), record[offset + 1] - 1);

  writeInterpolatedRows(out, bake.frames, (getRowFirstFrame(code) + frame) * frameSize + start, frameSize, length, position - frame);
}

function blendFade(owner: InstancedMesh2, offset: number, poseOffset: number, start: number, length: number, clock: number, out: Float32Array): void {
  const records = owner._animationBuffer as InstanceBuffer;
  const record = records.array;
  const weight = getFadeWeight(record, offset + fadeRowOffset, clock);

  if (weight >= 1) return;

  writeShownRows(owner, offset + previousRowOffset, poseOffset, start, length, clock, _fadeRows);
  if (records.itemSize === nestedRecordSize) {
    blendOldest(owner, offset, poseOffset, start, length, clock);
  }

  blendRows(out, _fadeRows, length, weight);
}

function blendOldest(owner: InstancedMesh2, offset: number, poseOffset: number, start: number, length: number, clock: number): void {
  const weight = getInnerFadeWeight((owner._animationBuffer as InstanceBuffer).array, offset + fadeRowOffset, clock);

  if (weight >= 1) return;

  writeShownRows(owner, offset + oldestRowOffset, poseOffset, start, length, clock, _oldestRows);
  blendRows(_fadeRows, _oldestRows, length, weight);
}

function resetSkinBounds(bounds: SkinBounds): void {
  bounds.box.makeEmpty();
  bounds.fixed = false;
}

function expandByPoses(mesh: InstancedMesh2, bounds: SkinBounds, rows: Float32Array, count: number, highPrecision: boolean, offset = 0): void {
  const geometry = mesh.geometry;
  const bind = mesh.bindMatrix.elements;
  const boneCount = (mesh._skeleton as Skeleton).bones.length;
  const useHulls = !highPrecision && count > 1 && hasSkinAttributes(geometry);
  const hulls = useHulls ? getSkinHulls(bounds, geometry, bind, boneCount) : null;

  if (hulls === null) {
    expandByGeometry(bounds.box, geometry, rows, offset, count, boneCount * 12, bind);
  } else {
    expandByHulls(bounds.box, hulls, rows, offset, count, boneCount * 12);
  }
}

function expandByCurrentPose(mesh: InstancedMesh2, bounds: SkinBounds): void {
  const skeleton = mesh._skeleton as Skeleton;
  const data = getSkeletonData(skeleton);

  capturePose(skeleton, data, true, null, data.rows, 0);
  expandByPoses(mesh, bounds, data.rows, 1, true);
}

function expandByBake(mesh: InstancedMesh2, bounds: SkinBounds, first: number): void {
  const bake = mesh._skeletalBake;

  if (bake === null) return;

  const size = bake.boneCount * 12;

  if (!bounds.fixed) {
    expandByPoses(mesh, bounds, bake.frames, bake.frameCount - first, bounds.bakeHighPrecision, first * size);
  }

  mesh._bakedBoundsFrames = bake.frameCount;
}

function isFiniteBox(box: Box3): boolean {
  const min = box.min;
  const max = box.max;

  return Number.isFinite(min.x + min.y + min.z + max.x + max.y + max.z);
}
