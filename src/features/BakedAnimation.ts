import type { AnimationActionLoopStyles } from 'three';
import { LoopOnce, LoopPingPong, LoopRepeat } from 'three';
import type { AnimationClipTable } from '../core/AnimationClips.js';
import { InstanceBuffer } from '../core/InstanceBuffer.js';
import { InstancedMesh2 } from '../core/InstancedMesh2.js';
import type { AnimationBake } from '../core/InstancedMesh2.js';
import type { SkeletalAnimationBake } from '../core/SkeletalAnimationBake.js';
import type { SkinBounds } from '../core/SkinBounds.js';
import {
  applyLoop, getRawFramePosition, getRowFirstFrame, getRowLoop, loopOnceCode, loopPingPongCode, loopRepeatCode, playbackRowSize,
  reduceFramePosition, writeFadeRow, writeStoppedRecords, writeStoppedRow
} from '../utils/animationRecords.js';
import './MorphAnimation.js';
import './Skinning.js';

declare module '../core/InstancedMesh2.js' {
  interface InstancedMesh2 {
    /**
     * Sets the clips the instances can play on the GPU, or removes them with `null`. Every instance starts without playback.
     * @param crossFade Whether instances can fade between poses or shapes: 12 values per instance instead of 4.
     * @param highPrecision Skeletal bakes only: bounds the frames by skinning every vertex instead of per-bone convex hulls.
     */
    setAnimationBake(bake: AnimationBake | null, crossFade?: boolean, highPrecision?: boolean): void;
    /**
     * Plays a baked clip; with `fadeDuration > 0` the pose shown now fades out over `fadeDuration` seconds.
     * @param time Clip time at the current `animationTime`, in seconds.
     * @param speed Playback rate; negative plays backwards, 0 holds `time`.
     * @param fadeDuration Seconds of crossfade; requires `crossFade`.
     */
    playAnimationAt(id: number, clip: number, time?: number, speed?: number, loop?: AnimationActionLoopStyles, fadeDuration?: number): void;
    /** Changes the playback rate of an instance keeping the pose it shows. */
    setAnimationSpeedAt(id: number, speed: number): void;
    /**
     * Stops baked playback: the instance shows its captured or bind pose.
     * @param fadeDuration Seconds of crossfade; requires `crossFade`.
     */
    stopAnimationAt(id: number, fadeDuration?: number): void;
    /** Index of the clip an instance plays, or -1. */
    getAnimationClipAt(id: number): number;
    /** Clip time in seconds of the clip an instance plays, as the shaders compute it; 0 without playback. */
    getAnimationTimeAt(id: number): number;
    /** Seconds of `animationTime` until the `LoopOnce` clip of an instance reaches its end; `Infinity` for clips that never end. */
    getAnimationTimeLeftAt(id: number): number;
    /** Whether an instance shows the end of a `LoopOnce` clip or plays nothing. */
    isAnimationFinishedAt(id: number): boolean;
    /**
     * Blends the clip an instance plays with `clip` held at `weight`, until the next play, stop or fade. Requires `crossFade`.
     * @param weight Weight of `clip`: 0 shows the playing clip only, 1 `clip` only.
     * @param time Clip time of `clip` at the current `animationTime`, in seconds.
     */
    blendAnimationAt(id: number, clip: number, weight?: number, time?: number, speed?: number, loop?: AnimationActionLoopStyles): void;
    /** Changes the weight of the clip blended by `blendAnimationAt`, or of the faded-out pose of a running fade. */
    setAnimationBlendWeightAt(id: number, weight: number): void;

    /** @internal Sets `animationTime`, rejected on LOD levels. */ setAnimationTime(value: number): void;
    /** @internal Includes the frames added to the bake in the culling bounds, then updates the BVH. */
    refreshBakeBounds(): void;
    /** @internal Sets `interpolateFrames`, rebuilding the shaders of this mesh on a change. */ setInterpolateFrames(value: boolean): void;
  }
}

const bakeMessage = 'Call setAnimationBake before playing baked animations.';
const crossFadeMessage = 'Fades and blends require setAnimationBake with crossFade enabled.';

InstancedMesh2.prototype.setAnimationBake = function (this: InstancedMesh2, bake, crossFade = false, highPrecision = false) {
  checkBake(this, bake);
  buildMorphFrames(this, bake);

  const itemSize = crossFade ? 3 * playbackRowSize : playbackRowSize;
  const sameBake = bake === this.animationBake;

  if (!sameBake || (bake !== null && itemSize !== this._animationBuffer?.itemSize)) {
    replaceRecords(this, bake, itemSize, sameBake);
  }

  bake?._owners.add(getBakeOwnerRef(this));
  if (this._skinBounds !== null) {
    syncBakeBounds(this, sameBake, highPrecision);
  }

  this.updateCullingBounds();
};

InstancedMesh2.prototype.refreshBakeBounds = function (this: InstancedMesh2) {
  if (this._skinBounds !== null) {
    this.syncBakedSkinBounds();
  }

  this.updateCullingBounds();
};

InstancedMesh2.prototype.playAnimationAt = function (this: InstancedMesh2, id, clip, time = 0, speed = 1, loop = LoopRepeat, fadeDuration = 0) {
  const records = getRecords(this);
  const clips = getClips(this);
  const loopCode = getLoopCode(loop);

  clips.check(clip);
  if (!Number.isFinite(time) || !Number.isFinite(speed)) throw new RangeError('"time" and "speed" must be finite.');
  checkFade(records, fadeDuration);

  const offset = id * records.itemSize;
  const clock = Math.fround(this._animationTime);

  startFade(records, offset, clock, fadeDuration);
  writePlayingRow(records.array, offset, clips, clip, loopCode, speed, time - clock * speed);
  records.markDirty(id);
};

InstancedMesh2.prototype.setAnimationSpeedAt = function (this: InstancedMesh2, id, speed) {
  const records = getRecords(this);

  if (!Number.isFinite(speed)) throw new RangeError('"speed" must be finite.');

  const array = records.array;
  const offset = id * records.itemSize;
  const code = array[offset];

  if (code < 0) return;

  const clips = getClips(this);
  const clip = clips.getClipAtFrame(getRowFirstFrame(code));
  const clock = Math.fround(this._animationTime);
  const position = reduceFramePosition(getRawFramePosition(array, offset, clock), getRowLoop(code), array[offset + 1]);
  const rate = clips.getFramesPerSecond(clip) * speed;

  array[offset + 2] = rate;
  array[offset + 3] = position - clock * rate;
  records.markDirty(id);
};

InstancedMesh2.prototype.stopAnimationAt = function (this: InstancedMesh2, id, fadeDuration = 0) {
  const records = getRecords(this);

  checkFade(records, fadeDuration);

  const offset = id * records.itemSize;

  startFade(records, offset, Math.fround(this._animationTime), fadeDuration);
  writeStoppedRow(records.array, offset);
  records.markDirty(id);
};

InstancedMesh2.prototype.getAnimationClipAt = function (this: InstancedMesh2, id) {
  const records = getRecords(this);
  const code = records.array[id * records.itemSize];

  if (code < 0) return -1;

  return getClips(this).getClipAtFrame(getRowFirstFrame(code));
};

InstancedMesh2.prototype.getAnimationTimeAt = function (this: InstancedMesh2, id) {
  const clip = this.getAnimationClipAt(id);

  if (clip === -1) return 0;

  const records = this._animationBuffer as InstanceBuffer;
  const array = records.array;
  const offset = id * records.itemSize;
  const framesPerSecond = getClips(this).getFramesPerSecond(clip);
  const raw = getRawFramePosition(array, offset, Math.fround(this._animationTime));
  const position = applyLoop(raw, getRowLoop(array[offset]), array[offset + 1]);

  return framesPerSecond > 0 ? position / framesPerSecond : 0;
};

InstancedMesh2.prototype.getAnimationTimeLeftAt = function (this: InstancedMesh2, id) {
  const records = getRecords(this);
  const array = records.array;
  const offset = id * records.itemSize;
  const code = array[offset];

  if (code < 0) return 0;
  if (getRowLoop(code) !== loopOnceCode) return Infinity;

  const last = array[offset + 1];
  const rate = array[offset + 2];
  const position = applyLoop(getRawFramePosition(array, offset, Math.fround(this._animationTime)), loopOnceCode, last);

  if (rate > 0) return (last - position) / rate;
  if (rate < 0) return position / -rate;

  return position === last || isStill(this, code) ? 0 : Infinity;
};

InstancedMesh2.prototype.isAnimationFinishedAt = function (this: InstancedMesh2, id) {
  return this.getAnimationTimeLeftAt(id) === 0;
};

InstancedMesh2.prototype.blendAnimationAt = function (this: InstancedMesh2, id, clip, weight = 0.5, time = 0, speed = 1, loop = LoopRepeat) {
  const records = getBlendRecords(this, weight);
  const clips = getClips(this);
  const loopCode = getLoopCode(loop);

  clips.check(clip);
  if (!Number.isFinite(time) || !Number.isFinite(speed)) throw new RangeError('"time" and "speed" must be finite.');

  const offset = id * records.itemSize;
  const clock = Math.fround(this._animationTime);

  writePlayingRow(records.array, offset + playbackRowSize, clips, clip, loopCode, speed, time - clock * speed);
  writeFadeRow(records.array, offset + 2 * playbackRowSize, 0, 1 - weight);
  records.markDirty(id);
};

InstancedMesh2.prototype.setAnimationBlendWeightAt = function (this: InstancedMesh2, id, weight) {
  const records = getBlendRecords(this, weight);

  writeFadeRow(records.array, id * records.itemSize + 2 * playbackRowSize, 0, 1 - weight);
  records.markDirty(id);
};

InstancedMesh2.prototype.setAnimationTime = function (this: InstancedMesh2, value) {
  if (this._lodOwner !== null) throw new Error('Set animationTime on the owner of the LOD levels.');

  this._animationTime = value;
};

InstancedMesh2.prototype.setInterpolateFrames = function (this: InstancedMesh2, value) {
  if (value === this._interpolateFrames) return;

  this._interpolateFrames = value;
  this._adapter.invalidateShader();
};

function replaceRecords(mesh: InstancedMesh2, bake: AnimationBake | null, itemSize: number, sameBake: boolean): void {
  const previous = mesh._animationBuffer;
  const buffer = bake === null ? null : createRecords(mesh, itemSize, sameBake ? previous : null);

  previous?.adapter.dispose();
  assignBake(mesh, bake);
  shareAnimationBuffer(mesh, buffer);
}

function assignBake(mesh: InstancedMesh2, bake: AnimationBake | null): void {
  (mesh._skeletalBake ?? mesh._morphBake)?._owners.delete(getBakeOwnerRef(mesh));
  mesh._skeletalBake = bake !== null && bake.isSkeletalAnimationBake ? bake : null;
  mesh._morphBake = bake !== null && bake.isMorphAnimationBake ? bake : null;
}

function getBakeOwnerRef(mesh: InstancedMesh2): WeakRef<InstancedMesh2> {
  mesh._bakeOwnerRef ??= new WeakRef(mesh);
  return mesh._bakeOwnerRef;
}

function syncBakeBounds(mesh: InstancedMesh2, sameBake: boolean, highPrecision: boolean): void {
  const bounds = mesh._skinBounds as SkinBounds;
  const recompute = sameBake && bounds.bakeHighPrecision !== highPrecision && mesh._skeletalBake !== null && !bounds.fixed;

  bounds.bakeHighPrecision = highPrecision;
  if (!sameBake) {
    mesh._bakedBoundsFrames = 0;
  }

  if (recompute) {
    mesh.computeSkinBoundingBox();
  } else {
    mesh.syncBakedSkinBounds();
  }
}

function checkBake(mesh: InstancedMesh2, bake: AnimationBake | null): void {
  mesh.assertNotLODLevel();

  if (bake === null) return;

  if (bake.isSkeletalAnimationBake) {
    checkSkeletalBake(mesh, bake);
  } else {
    checkMorphBake(mesh);
  }
}

function checkSkeletalBake(mesh: InstancedMesh2, bake: SkeletalAnimationBake): void {
  const skeleton = mesh.skeleton;

  if (skeleton === null) throw new Error('Call initSkeleton before setAnimationBake.');
  if (bake.boneCount !== skeleton.bones.length) throw new Error('The bake must animate as many bones as the skeleton.');
}

function checkMorphBake(mesh: InstancedMesh2): void {
  if (mesh.geometry.morphAttributes.position === undefined) throw new Error('A morph bake requires position morph targets on the geometry.');
}

function buildMorphFrames(mesh: InstancedMesh2, bake: AnimationBake | null): void {
  if (bake === null || bake.isSkeletalAnimationBake) return;

  const objects = mesh._LODInfo?.objects ?? null;

  if (objects === null) {
    bake.prepareVertexFrames(mesh.geometry);
    return;
  }

  for (let i = 0, l = objects.length; i < l; i++) {
    bake.prepareVertexFrames(objects[i].geometry);
  }
}

function getClips(mesh: InstancedMesh2): AnimationClipTable {
  return (mesh.animationBake as AnimationBake)._clips;
}

function writePlayingRow(out: Float32Array, offset: number, clips: AnimationClipTable, clip: number, loopCode: number, speed: number, startTime: number): void {
  const framesPerSecond = clips.getFramesPerSecond(clip);

  out[offset] = clips.getFirstFrame(clip) * 4 + loopCode;
  out[offset + 1] = clips.getFrameCount(clip) - 1;
  out[offset + 2] = framesPerSecond * speed;
  out[offset + 3] = startTime * framesPerSecond;
}

function getRecords(mesh: InstancedMesh2): InstanceBuffer {
  mesh.assertNotLODLevel();

  const records = mesh._animationBuffer;

  if (records === null) throw new Error(bakeMessage);

  return records;
}

function getBlendRecords(mesh: InstancedMesh2, weight: number): InstanceBuffer {
  const records = getRecords(mesh);

  if (records.itemSize === playbackRowSize) throw new Error(crossFadeMessage);
  if (!(weight >= 0 && weight <= 1)) throw new RangeError('"weight" must be between 0 and 1.');

  return records;
}

function isStill(mesh: InstancedMesh2, code: number): boolean {
  const clips = getClips(mesh);

  return clips.getFramesPerSecond(clips.getClipAtFrame(getRowFirstFrame(code))) === 0;
}

function getLoopCode(loop: number): number {
  if (loop === LoopRepeat) return loopRepeatCode;
  if (loop === LoopOnce) return loopOnceCode;
  if (loop === LoopPingPong) return loopPingPongCode;

  throw new RangeError('"loop" must be LoopOnce, LoopRepeat or LoopPingPong.');
}

function checkFade(records: InstanceBuffer, fadeDuration: number): void {
  if (!(fadeDuration >= 0 && Number.isFinite(fadeDuration))) throw new RangeError('"fadeDuration" must be finite and non-negative.');
  if (fadeDuration > 0 && records.itemSize === playbackRowSize) throw new Error(crossFadeMessage);
}

function startFade(records: InstanceBuffer, offset: number, clock: number, fadeDuration: number): void {
  if (records.itemSize === playbackRowSize) return;

  const array = records.array;
  const fadeOffset = offset + 2 * playbackRowSize;

  if (fadeDuration === 0) {
    writeFadeRow(array, fadeOffset, 0, 1);
    return;
  }

  array.copyWithin(offset + playbackRowSize, offset, offset + playbackRowSize);
  writeFadeRow(array, fadeOffset, 1 / fadeDuration, -clock / fadeDuration);
}

function createRecords(owner: InstancedMesh2, itemSize: number, previous: InstanceBuffer | null): InstanceBuffer {
  const buffer = new InstanceBuffer(itemSize, owner._capacity);
  const array = buffer.array;

  writeStoppedRecords(array, 0, array.length, itemSize);
  if (previous !== null) {
    copyCurrentRows(previous, array, itemSize, owner._capacity);
  }

  return buffer;
}

function copyCurrentRows(previous: InstanceBuffer, out: Float32Array, itemSize: number, capacity: number): void {
  const source = previous.array;
  const sourceSize = previous.itemSize;

  for (let id = 0; id < capacity; id++) {
    out.set(source.subarray(id * sourceSize, id * sourceSize + playbackRowSize), id * itemSize);
  }
}

function shareAnimationBuffer(owner: InstancedMesh2, buffer: InstanceBuffer | null): void {
  const objects = owner._LODInfo?.objects ?? null;

  if (objects === null) {
    owner._animationBuffer = buffer;
    owner._adapter.invalidateShader();
    return;
  }

  for (let i = 0, l = objects.length; i < l; i++) {
    objects[i]._animationBuffer = buffer;
    objects[i]._adapter.invalidateShader();
  }
}
