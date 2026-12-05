import type { AnimationClip, Object3D, Skeleton } from 'three';
import type { DataTexture } from 'three';
import { PropertyBinding } from 'three';

import { writeMatrixFromRows, writeRowsFromMatrix } from '../utils/boneMatrices.js';
import { encodeHalf, roundToHalf } from '../utils/halfFloat.js';
import { AnimationClipTable, checkFiniteValues, checkFrames, countClipFrames, getSampledFrameCount } from './AnimationClips.js';
import { BakeOwners } from './BakeOwners.js';
import {
  bakeRowValues, bakeTextureTexels, bakeTextureWidth, createBakeTexture, getBakeRowCount, getEmptyBakeTexture, isPrecision
} from './BakeTexture.js';
import { getBonesRoot, sampleClipPoses } from './SkeletonData.js';

/** Options of a `SkeletalAnimationBake`. */
export interface SkeletalAnimationBakeOptions {
  /**
   * `'half'` stores the frames as RGBA16F: half the memory, with an error of at most 2⁻¹¹ relative.
   * @default 'full'
   */
  precision?: 'full' | 'half';
}

/** Frames and clip table of a `SkeletalAnimationBake`, to store a bake built offline and restore it with `fromData`. */
export interface SkeletalAnimationBakeData {
  /** Bone names of the skeleton, in order: their count is the bone count. */
  boneNames: string[];
  /** Three affine rows (12 values) per bone per frame, every clip in order. */
  frames: Float32Array;
  /** Clips in order, each with its frames in `frames` after the previous ones. */
  clips: SkeletalAnimationBakeClipData[];
}

/** One clip of `SkeletalAnimationBakeData`. */
export interface SkeletalAnimationBakeClipData {
  name: string;
  frameCount: number;
  duration: number;
}

/** Clips of one rig sampled on the CPU and played on the GPU by every `InstancedMesh2` whose skeleton has the same bones. */
export class SkeletalAnimationBake {
  /** Always `true`: tells a skeletal bake from a morph bake. */
  public readonly isSkeletalAnimationBake = true;
  /** Always `false`: with `isSkeletalAnimationBake`, narrows an `AnimationBake`. */
  public readonly isMorphAnimationBake = false;
  /** Skeleton whose bones the clips animate. */
  public readonly skeleton: Skeleton;
  /** Bones of every frame: the bone count of the skeleton at creation. */
  public readonly boneCount: number;
  /** `'half'`: frames rounded to half floats in an RGBA16F texture; `'full'`: float32 frames. */
  public readonly precision: 'full' | 'half';
  /** @internal Clips and their frames. */
  public readonly _clips = new AnimationClipTable();
  /** @internal Meshes playing the bake, whose bounds follow the frames added to it. */
  public readonly _owners = new BakeOwners();

  private _frames = new Float32Array(0);
  private _texture: DataTexture | null = null;
  private _textureFrameCount = 0;

  public constructor(skeleton: Skeleton, options: SkeletalAnimationBakeOptions = {}) {
    const boneCount = skeleton.bones.length;
    const precision = options.precision ?? 'full';

    if (boneCount === 0) throw new RangeError('"skeleton" must have bones.');
    if (!isPrecision(precision)) throw new RangeError('"precision" must be \'full\' or \'half\'.');

    this.skeleton = skeleton;
    this.boneCount = boneCount;
    this.precision = precision;
  }

  /** Float texture of the frames, created on read after frames were added. */
  public get texture(): DataTexture { return this.getTexture(); }
  /** Number of clips. */
  public get clipCount(): number { return this._clips.count; }
  /** Number of frames of every clip. */
  public get frameCount(): number { return this._clips.frameCount; }
  /** Bytes of the frame texture data. */
  public get byteLength(): number { return getRowCount(this.frameCount * this.boneCount) * bakeRowValues * (this.precision === 'half' ? 2 : 4); }
  /** @internal Bone rows of every frame (12 values per bone); the texture data. */
  public get frames(): Float32Array { return this._frames; }

  /**
   * Samples `clip` with a temporary `AnimationMixer` on `root`, restoring the animated state afterwards.
   * @param root Root of the mixer. Default the lowest common ancestor of the bones.
   * @returns The clip index.
   */
  public addClip(clip: AnimationClip, framesPerSecond = 30, root: Object3D = getBonesRoot(this.skeleton.bones)): number {
    const frameCount = getSampledFrameCount(clip, framesPerSecond);
    const step = clip.duration / (frameCount - 1);
    const offset = this.frameCount * this.boneCount * 12;

    checkTracks(clip, root, this.skeleton.bones);
    this.checkTexels(frameCount);
    sampleClipPoses(this.skeleton, root, clip, frameCount, step, this.reserveFrames(frameCount), offset);
    this.roundFrames(frameCount);
    return this.addClipEntry(frameCount, clip.duration, clip.name);
  }

  /**
   * Adds frames sampled elsewhere, uniformly spaced over `duration` seconds, ends included.
   * @param frames `frameCount` poses in the `Skeleton.boneMatrices` layout (16 values per bone).
   * @returns The clip index.
   */
  public addFrames(frames: ArrayLike<number>, frameCount: number, duration: number, name = ''): number {
    checkFrames(frameCount, duration);

    const matrixCount = frameCount * this.boneCount;

    this.checkTexels(frameCount);
    if (frames.length < matrixCount * 16) throw new RangeError('"frames" must contain 16 values per bone per frame.');
    checkFinite(frames, matrixCount);

    const out = this.reserveFrames(frameCount);
    const offset = this.frameCount * this.boneCount * 12;

    for (let i = 0; i < matrixCount; i++) {
      writeRowsFromMatrix(out, offset + i * 12, frames, i * 16);
    }

    this.roundFrames(frameCount);
    return this.addClipEntry(frameCount, duration, name);
  }

  /** Duration in seconds of a clip. */
  public getClipDuration(clip: number): number {
    return this._clips.getDuration(clip);
  }

  /** Number of frames of a clip. */
  public getClipFrameCount(clip: number): number {
    return this._clips.getFrameCount(clip);
  }

  /** Name of a clip: `AnimationClip.name`, or the name given to `addFrames`. */
  public getClipName(clip: number): string {
    return this._clips.getName(clip);
  }

  /** Index of the first clip named `name`, or -1. */
  public getClipIndex(name: string): number {
    return this._clips.getIndex(name);
  }

  /**
   * Writes the frames of a clip in the `Skeleton.boneMatrices` layout, as `addFrames` takes them.
   * @param target Default a new array of `16 · boneCount · frameCount` values.
   * @param offset Index of the first value written in `target`.
   */
  public getClipFrames(clip: number, target?: Float32Array, offset = 0): Float32Array {
    const matrixCount = this._clips.getFrameCount(clip) * this.boneCount;
    const out = target ?? new Float32Array(matrixCount * 16);

    if (!Number.isInteger(offset) || offset < 0 || out.length - offset < matrixCount * 16) {
      throw new RangeError('"target" must hold the frames of the clip after "offset".');
    }

    const first = this._clips.getFirstFrame(clip) * this.boneCount * 12;
    const frames = this._frames;

    for (let i = 0; i < matrixCount; i++) {
      writeMatrixFromRows(out, offset + i * 16, frames, first + i * 12);
    }

    return out;
  }

  /** Restores a bake from `toData` without a mixer. The frames are copied. */
  public static fromData(skeleton: Skeleton, data: SkeletalAnimationBakeData, options?: SkeletalAnimationBakeOptions): SkeletalAnimationBake {
    const bake = new SkeletalAnimationBake(skeleton, options);
    const clips = data.clips;
    const frameCount = countClipFrames(clips);

    checkBoneNames(skeleton.bones, data.boneNames);
    if (data.frames.length !== frameCount * bake.boneCount * 12) throw new RangeError('"frames" must hold 12 values per bone per frame of every clip.');
    bake.checkTexels(frameCount);
    checkFiniteValues(data.frames, data.frames.length);
    bake.reserveFrames(frameCount).set(data.frames);
    bake.roundFrames(frameCount);

    for (let i = 0, l = clips.length; i < l; i++) {
      bake._clips.add(clips[i].frameCount, clips[i].duration, clips[i].name);
    }

    return bake;
  }

  /** Copies of the stored frames and of the clip table, which `fromData` restores exactly. */
  public toData(): SkeletalAnimationBakeData {
    const frames = this._frames.slice(0, this.frameCount * this.boneCount * 12);

    return { boneNames: getBoneNames(this.skeleton.bones), frames, clips: this._clips.toData() };
  }

  /** Releases the frame texture; a later read of `texture` creates it again. */
  public dispose(): void {
    const texture = this._texture;

    if (texture === null) return;

    this._texture = null;
    texture.dispose();
  }

  private addClipEntry(frameCount: number, duration: number, name: string): number {
    const index = this._clips.add(frameCount, duration, name);

    this._owners.refresh();
    return index;
  }

  private checkTexels(frameCount: number): void {
    if ((this.frameCount + frameCount) * this.boneCount * 3 > bakeTextureTexels) {
      throw new RangeError('The baked frames would exceed the 2048 × 2048 frame texture.');
    }
  }

  private reserveFrames(frameCount: number): Float32Array {
    const previous = this._frames;
    const rows = getRowCount((this.frameCount + frameCount) * this.boneCount);

    if (rows * bakeRowValues <= previous.length) return previous;

    const capacity = Math.min(Math.max(rows, 2 * previous.length / bakeRowValues), bakeTextureWidth);
    const frames = new Float32Array(capacity * bakeRowValues);

    frames.set(previous.subarray(0, this.frameCount * this.boneCount * 12));
    this._frames = frames;
    return frames;
  }

  private roundFrames(frameCount: number): void {
    if (this.precision === 'full') return;

    const size = this.boneCount * 12;

    roundToHalf(this._frames, this.frameCount * size, (this.frameCount + frameCount) * size);
  }

  private getTexture(): DataTexture {
    const texture = this._texture;
    const frameCount = this.frameCount;

    if (texture !== null && this._textureFrameCount === frameCount) return texture;
    if (frameCount === 0) return getEmptyBakeTexture(this.precision === 'half');

    return this.createTexture(frameCount);
  }

  private createTexture(frameCount: number): DataTexture {
    const rows = getRowCount(frameCount * this.boneCount);
    const half = this.precision === 'half';
    const length = rows * bakeRowValues;
    const texture = createBakeTexture(half ? encodeHalf(this._frames, length) : this._frames.subarray(0, length), rows, half);

    this._texture?.dispose();
    this._texture = texture;
    this._textureFrameCount = frameCount;
    return texture;
  }
}

function getRowCount(matrixCount: number): number {
  return getBakeRowCount(matrixCount * 3);
}

function checkTracks(clip: AnimationClip, root: Object3D, bones: Object3D[]): void {
  const tracks = clip.tracks;

  for (let i = 0, l = tracks.length; i < l; i++) {
    const nodeName = PropertyBinding.parseTrackName(tracks[i].name).nodeName;
    const node = PropertyBinding.findNode(root, nodeName) as Object3D | null | undefined;

    if (node !== null && node !== undefined && bones.indexOf(node) !== -1) return;
  }

  throw new Error('No track of the clip animates a bone of the skeleton under "root".');
}

function checkBoneNames(bones: Object3D[], names: string[]): void {
  if (!hasBoneNames(bones, names)) throw new Error('"boneNames" must list the bones of the skeleton in order.');
}

function hasBoneNames(bones: Object3D[], names: string[]): boolean {
  if (names.length !== bones.length) return false;

  for (let i = 0, l = bones.length; i < l; i++) {
    if (bones[i].name !== names[i]) return false;
  }

  return true;
}

function getBoneNames(bones: Object3D[]): string[] {
  const names = new Array<string>(bones.length);

  for (let i = 0, l = bones.length; i < l; i++) {
    names[i] = bones[i].name;
  }

  return names;
}

function checkFinite(frames: ArrayLike<number>, matrixCount: number): void {
  for (let i = 0, l = matrixCount * 16; i < l; i++) {
    if ((i & 3) !== 3 && !Number.isFinite(frames[i])) throw new RangeError('"frames" must contain finite values.');
  }
}
