import type { AnimationClip, BufferGeometry, DataTexture, Event, Mesh, Object3D } from 'three';
import { PropertyBinding } from 'three';
import {
  AnimationClipTable, checkFiniteValues, checkFrames, countClipFrames, createSamplingMixer, getSampledFrameCount, releaseSamplingMixer
} from './AnimationClips.js';
import { BakeOwners } from './BakeOwners.js';
import { bakeTextureTexels, bakeTextureWidth, getEmptyBakeTexture, isPrecision } from './BakeTexture.js';
import { VertexFrames, getFrameTexels } from './VertexFrames.js';

/** Options of a `MorphAnimationBake`. */
export interface MorphAnimationBakeOptions {
  /**
   * `'half'` stores the vertex frames as RGBA16F: half the memory, with an error of at most 2⁻¹¹ relative.
   * @default 'full'
   */
  precision?: 'full' | 'half';
}

/** Weights and clip table of a `MorphAnimationBake`, to store a bake built offline and restore it with `fromData`. */
export interface MorphAnimationBakeData {
  /** Target names of the mesh in index order, `''` for an index without a name. */
  targetNames: string[];
  /** `targetCount` weights per frame, every clip in order. */
  frames: Float32Array;
  /** Clips in order, each with its frames in `frames` after the previous ones. */
  clips: MorphAnimationBakeClipData[];
}

/** One clip of `MorphAnimationBakeData`. */
export interface MorphAnimationBakeClipData {
  name: string;
  frameCount: number;
  duration: number;
}

const morphProperty = 'morphTargetInfluences';
const limitMessage = 'The vertex frames would exceed the 2048 × 2048 texture of a geometry the bake plays on.';

/** Morph clips of one mesh sampled on the CPU and played on the GPU by `InstancedMesh2` instances. */
export class MorphAnimationBake {
  /** Always `true`: tells a morph bake from a skeletal bake. */
  public readonly isMorphAnimationBake = true;
  /** Always `false`: with `isMorphAnimationBake`, narrows an `AnimationBake`. */
  public readonly isSkeletalAnimationBake = false;
  /** Mesh whose `morphTargetInfluences` the clips animate. */
  public readonly mesh: Mesh;
  /** Weights per frame: the influence count of the mesh at creation. */
  public readonly targetCount: number;
  /** `'half'`: vertex frames rounded to half floats in RGBA16F textures; `'full'`: float32 vertex frames. */
  public readonly precision: 'full' | 'half';
  /** @internal Clips and their frames. */
  public readonly _clips = new AnimationClipTable();
  /** @internal Meshes playing the bake, whose bounds follow the frames added to it. */
  public readonly _owners = new BakeOwners();

  private _weights = new Float32Array(0);
  private readonly _vertexFrames = new WeakMap<BufferGeometry, VertexFrames>();
  private readonly _built: VertexFrames[] = [];

  public constructor(mesh: Mesh, options: MorphAnimationBakeOptions = {}) {
    const targetCount = mesh.morphTargetInfluences?.length ?? 0;
    const precision = options.precision ?? 'full';

    if (targetCount === 0) throw new RangeError('"mesh" must have morph target influences.');
    if (!isPrecision(precision)) throw new RangeError('"precision" must be \'full\' or \'half\'.');

    this.mesh = mesh;
    this.targetCount = targetCount;
    this.precision = precision;
  }

  /** Number of clips. */
  public get clipCount(): number { return this._clips.count; }
  /** Number of frames of every clip. */
  public get frameCount(): number { return this._clips.frameCount; }
  /** @internal Weights of every frame, `targetCount` per frame. */
  public get weights(): Float32Array { return this._weights; }

  /**
   * Samples `clip` with a temporary `AnimationMixer` on `root`, restoring the animated state afterwards.
   * Add every clip before the bake is drawn: a later clip uploads every frame again.
   * @param root Root of the mixer. Default the mesh, whose name glTF and FBX tracks use.
   * @returns The clip index.
   */
  public addClip(clip: AnimationClip, framesPerSecond = 30, root: Object3D = this.mesh): number {
    const frameCount = getSampledFrameCount(clip, framesPerSecond);

    checkTracks(clip, root, this.mesh);
    this.prepareOwnerFrames();
    this.checkTexels(frameCount);
    sampleClip(this.mesh, root, clip, frameCount, this.targetCount, this.reserveFrames(frameCount), this.frameCount * this.targetCount);
    this.extendVertexFrames(this.frameCount + frameCount);
    return this.addClipEntry(frameCount, clip.duration, clip.name);
  }

  /**
   * Adds frames of weights computed elsewhere, uniformly spaced over `duration` seconds, ends included.
   * Add every clip before the bake is drawn, as for `addClip`.
   * @param frames `targetCount` weights per frame.
   * @returns The clip index.
   */
  public addFrames(frames: ArrayLike<number>, frameCount: number, duration: number, name = ''): number {
    checkFrames(frameCount, duration);

    const length = frameCount * this.targetCount;

    this.prepareOwnerFrames();
    this.checkTexels(frameCount);
    if (frames.length < length) throw new RangeError('"frames" must contain targetCount weights per frame.');
    checkFiniteValues(frames, length);

    const out = this.reserveFrames(frameCount);
    const offset = this.frameCount * this.targetCount;

    for (let i = 0; i < length; i++) {
      out[offset + i] = frames[i];
    }

    this.extendVertexFrames(this.frameCount + frameCount);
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
   * Writes the weights of a clip, `targetCount` per frame, as `addFrames` takes them.
   * @param target Default a new array of `targetCount · frameCount` values.
   * @param offset Index of the first value written in `target`.
   */
  public getClipFrames(clip: number, target?: Float32Array, offset = 0): Float32Array {
    const length = this._clips.getFrameCount(clip) * this.targetCount;
    const out = target ?? new Float32Array(length);

    if (!Number.isInteger(offset) || offset < 0 || out.length - offset < length) {
      throw new RangeError('"target" must hold the frames of the clip after "offset".');
    }

    const first = this._clips.getFirstFrame(clip) * this.targetCount;

    out.set(this._weights.subarray(first, first + length), offset);
    return out;
  }

  /** Bytes of the vertex frames of `geometry`; 0 for a geometry without position targets. */
  public getVertexFramesByteLength(geometry: BufferGeometry): number {
    const rows = Math.ceil(this.frameCount * getFrameTexels(geometry) / bakeTextureWidth);

    return rows * bakeTextureWidth * (this.precision === 'half' ? 8 : 16);
  }

  /** Restores a bake from `toData` without a mixer. The weights are copied. */
  public static fromData(mesh: Mesh, data: MorphAnimationBakeData, options?: MorphAnimationBakeOptions): MorphAnimationBake {
    const bake = new MorphAnimationBake(mesh, options);
    const clips = data.clips;
    const frameCount = countClipFrames(clips);

    if (!hasNames(getTargetNames(mesh, bake.targetCount), data.targetNames)) throw new Error('"targetNames" must list the targets of the mesh in order.');
    if (data.frames.length !== frameCount * bake.targetCount) throw new RangeError('"frames" must hold targetCount weights per frame of every clip.');
    checkFiniteValues(data.frames, data.frames.length);
    bake.reserveFrames(frameCount).set(data.frames);

    for (let i = 0, l = clips.length; i < l; i++) {
      bake._clips.add(clips[i].frameCount, clips[i].duration, clips[i].name);
    }

    return bake;
  }

  /** Copies of the weights, the target names and the clip table, which `fromData` restores exactly. */
  public toData(): MorphAnimationBakeData {
    const frames = this._weights.slice(0, this.frameCount * this.targetCount);

    return { targetNames: getTargetNames(this.mesh, this.targetCount), frames, clips: this._clips.toData() };
  }

  /** Releases the vertex frames of every geometry; a later draw builds them again from the weights. */
  public dispose(): void {
    const built = this._built;

    for (let i = 0, l = built.length; i < l; i++) {
      built[i].dispose();
      this.untrack(built[i].geometry);
    }

    built.length = 0;
  }

  /** @internal Built or rebuilt as needed; the geometry must have position targets. */
  public getVertexFrames(geometry: BufferGeometry): VertexFrames {
    const frames = this._vertexFrames.get(geometry);

    if (frames !== undefined && frames.isCurrent()) return frames;

    return this.createVertexFrames(geometry, frames);
  }

  /** @internal Builds the vertex frames of `geometry` when it has position targets. */
  public prepareVertexFrames(geometry: BufferGeometry): void {
    if (geometry.morphAttributes.position !== undefined) {
      this.getVertexFrames(geometry);
    }
  }

  /** @internal Empty without position targets. */
  public getVertexTexture(geometry: BufferGeometry): DataTexture {
    if (geometry.morphAttributes.position === undefined) return getEmptyBakeTexture(this.precision === 'half');

    return this.getVertexFrames(geometry).getTexture();
  }

  private createVertexFrames(geometry: BufferGeometry, previous: VertexFrames | undefined): VertexFrames {
    if (this.frameCount * getFrameTexels(geometry) > bakeTextureTexels) throw new RangeError(limitMessage);

    const frames = new VertexFrames(geometry, this.precision === 'half');

    frames.build(this._weights, this.targetCount, this.frameCount);
    if (previous === undefined) {
      geometry.addEventListener('dispose', this._onGeometryDispose);
    } else {
      this.release(previous);
    }

    this._vertexFrames.set(geometry, frames);
    this._built.push(frames);
    return frames;
  }

  private extendVertexFrames(frameCount: number): void {
    const built = this._built;
    const count = built.length;
    const sums = new Array<Float32Array | null>(count);

    for (let i = 0; i < count; i++) {
      sums[i] = built[i].isCurrent() ? built[i].prepare(this._weights, this.targetCount, frameCount) : null;
    }

    for (let i = 0; i < count; i++) {
      const prepared = sums[i];

      if (prepared !== null) {
        built[i].commit(prepared, frameCount);
      }
    }
  }

  private addClipEntry(frameCount: number, duration: number, name: string): number {
    const index = this._clips.add(frameCount, duration, name);

    this._owners.refresh();
    return index;
  }

  private prepareOwnerFrames(): void {
    const owners = this._owners.collect();

    for (let i = 0, l = owners.length; i < l; i++) {
      this.prepareVertexFrames(owners[i].geometry);
    }
  }

  private checkTexels(frameCount: number): void {
    const built = this._built;
    const total = this.frameCount + frameCount;

    for (let i = 0, l = built.length; i < l; i++) {
      if (total * built[i].frameTexels > bakeTextureTexels) throw new RangeError(limitMessage);
    }
  }

  private reserveFrames(frameCount: number): Float32Array {
    const previous = this._weights;
    const length = (this.frameCount + frameCount) * this.targetCount;

    if (length <= previous.length) return previous;

    const weights = new Float32Array(Math.max(length, 2 * previous.length));

    weights.set(previous.subarray(0, this.frameCount * this.targetCount));
    this._weights = weights;
    return weights;
  }

  private release(frames: VertexFrames): void {
    const built = this._built;

    frames.dispose();
    built.splice(built.indexOf(frames), 1);
  }

  private untrack(geometry: BufferGeometry): void {
    this._vertexFrames.delete(geometry);
    geometry.removeEventListener('dispose', this._onGeometryDispose);
  }

  private readonly _onGeometryDispose = (event: Event<'dispose', BufferGeometry>): void => {
    const geometry = event.target;

    this.release(this._vertexFrames.get(geometry) as VertexFrames);
    this.untrack(geometry);
  };
}

function getTargetNames(mesh: Mesh, targetCount: number): string[] {
  const names = new Array<string>(targetCount).fill('');
  const dictionary = mesh.morphTargetDictionary ?? {};
  const keys = Object.keys(dictionary);

  for (let i = 0, l = keys.length; i < l; i++) {
    names[dictionary[keys[i]]] = keys[i];
  }

  return names;
}

function hasNames(names: string[], expected: string[]): boolean {
  if (names.length !== expected.length) return false;

  for (let i = 0, l = names.length; i < l; i++) {
    if (names[i] !== expected[i]) return false;
  }

  return true;
}

function checkTracks(clip: AnimationClip, root: Object3D, mesh: Mesh): void {
  const tracks = clip.tracks;

  for (let i = 0, l = tracks.length; i < l; i++) {
    const parsed = PropertyBinding.parseTrackName(tracks[i].name);
    const node = PropertyBinding.findNode(root, parsed.nodeName) as Object3D | null | undefined;

    if (node === mesh && parsed.propertyName === morphProperty) return;
  }

  throw new Error('No track of the clip animates the morph target influences of the mesh under "root".');
}

function sampleClip(mesh: Mesh, root: Object3D, clip: AnimationClip, frameCount: number, count: number, out: Float32Array, offset: number): void {
  const influences = mesh.morphTargetInfluences as number[];
  const saved = influences.slice();
  const mixer = createSamplingMixer(root, clip);
  const step = clip.duration / (frameCount - 1);

  try {
    for (let k = 0; k < frameCount; k++) {
      mixer.setTime(k * step);
      for (let i = 0; i < count; i++) {
        out[offset + k * count + i] = influences[i];
      }
    }
  } finally {
    releaseSamplingMixer(mixer, root);
    for (let i = 0, l = saved.length; i < l; i++) {
      influences[i] = saved[i];
    }
  }
}
