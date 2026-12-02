import type { AnimationClip, Object3D } from 'three';
import { AnimationMixer, LoopOnce } from 'three';

export interface BakedClip {
  name: string;
  frameCount: number;
  duration: number;
}

export class AnimationClipTable {
  private readonly _firstFrames: number[] = [];
  private readonly _frameCounts: number[] = [];
  private readonly _durations: number[] = [];
  private readonly _names: string[] = [];
  private _frameCount = 0;

  public get count(): number { return this._durations.length; }
  /** Frames of every clip. */
  public get frameCount(): number { return this._frameCount; }

  /**
   * Records a clip of `frameCount` frames after the previous ones.
   * @returns The clip index.
   */
  public add(frameCount: number, duration: number, name: string): number {
    this._firstFrames.push(this._frameCount);
    this._frameCounts.push(frameCount);
    this._durations.push(duration);
    this._names.push(name);
    this._frameCount += frameCount;
    return this._durations.length - 1;
  }

  /** Validates a clip index and returns it. */
  public check(clip: number): number {
    if (!Number.isInteger(clip) || clip < 0 || clip >= this._durations.length) throw new RangeError('"clip" must be the index of a clip of the bake.');

    return clip;
  }

  public getDuration(clip: number): number {
    return this._durations[this.check(clip)];
  }

  public getFrameCount(clip: number): number {
    return this._frameCounts[this.check(clip)];
  }

  public getName(clip: number): string {
    return this._names[this.check(clip)];
  }

  public getIndex(name: string): number {
    return this._names.indexOf(name);
  }

  /** First frame of a valid clip in the frames of the bake. */
  public getFirstFrame(clip: number): number {
    return this._firstFrames[clip];
  }

  /** Frames per second of a valid clip, 0 for a clip of zero duration. */
  public getFramesPerSecond(clip: number): number {
    const duration = this._durations[clip];

    return duration > 0 ? (this._frameCounts[clip] - 1) / duration : 0;
  }

  public getClipAtFrame(frame: number): number {
    const firstFrames = this._firstFrames;
    let low = 0;
    let high = firstFrames.length - 1;

    while (low < high) {
      const middle = (low + high + 1) >> 1;

      if (firstFrames[middle] <= frame) {
        low = middle;
      } else {
        high = middle - 1;
      }
    }

    return low;
  }

  public toData(): BakedClip[] {
    const clips = new Array<BakedClip>(this.count);

    for (let i = 0, l = clips.length; i < l; i++) {
      clips[i] = { name: this._names[i], frameCount: this._frameCounts[i], duration: this._durations[i] };
    }

    return clips;
  }
}

export function getSampledFrameCount(clip: AnimationClip, framesPerSecond: number): number {
  if (!(framesPerSecond > 0 && Number.isFinite(framesPerSecond))) throw new RangeError('"framesPerSecond" must be finite and positive.');

  const duration = clip.duration;

  if (!(duration >= 0 && Number.isFinite(duration))) throw new RangeError('The clip duration must be finite and non-negative.');

  return Math.max(2, Math.round(duration * framesPerSecond) + 1);
}

export function checkFrames(frameCount: number, duration: number): void {
  if (!Number.isInteger(frameCount) || frameCount < 2) throw new RangeError('"frameCount" must be an integer of at least 2.');
  if (!(duration >= 0 && Number.isFinite(duration))) throw new RangeError('"duration" must be finite and non-negative.');
}

/** Frames of every clip of offline data. */
export function countClipFrames(clips: readonly BakedClip[]): number {
  let count = 0;

  for (let i = 0, l = clips.length; i < l; i++) {
    const frameCount = clips[i].frameCount;
    const duration = clips[i].duration;

    if (!Number.isInteger(frameCount) || frameCount < 2) throw new RangeError('Each clip must have an integer frame count of at least 2.');
    if (!(duration >= 0 && Number.isFinite(duration))) throw new RangeError('Each clip duration must be finite and non-negative.');

    count += frameCount;
  }

  return count;
}

export function checkFiniteValues(values: ArrayLike<number>, length: number): void {
  for (let i = 0; i < length; i++) {
    if (!Number.isFinite(values[i])) throw new RangeError('"frames" must contain finite values.');
  }
}

/** A mixer on `root` playing `clip` once, clamped at its end, ready for `setTime`. */
export function createSamplingMixer(root: Object3D, clip: AnimationClip): AnimationMixer {
  const mixer = new AnimationMixer(root);
  const action = mixer.clipAction(clip);

  action.setLoop(LoopOnce, 1);
  action.clampWhenFinished = true;
  action.play();
  return mixer;
}

/** Stops a sampling mixer, restoring every property it animated. */
export function releaseSamplingMixer(mixer: AnimationMixer, root: Object3D): void {
  mixer.stopAllAction();
  mixer.uncacheRoot(root);
}
