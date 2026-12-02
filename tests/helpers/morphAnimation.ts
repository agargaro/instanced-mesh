import { AnimationClip, AnimationMixer, BoxGeometry, DataUtils, Float32BufferAttribute, LoopOnce, LoopRepeat, Mesh, NumberKeyframeTrack } from 'three';
import type { AnimationActionLoopStyles, BufferGeometry } from 'three';

/** Name of every source mesh: clip tracks address it as `strip.morphTargetInfluences`. */
export const SOURCE_NAME = 'strip';
export const TARGET_NAMES = ['lean', 'widen', 'twist', 'swell', 'tilt', 'bulge'];

export interface StripOptions {
  /** Relative deltas (default) or absolute positions. */
  relative?: boolean;
  /** Number of position targets. Default 2. */
  targets?: number;
  /** Adds normal targets. */
  normals?: boolean;
  /** Adds an RGBA color attribute and RGBA color targets. */
  colors?: boolean;
  /** Height segments: more segments, more vertices. Default 4. */
  segments?: number;
  width?: number;
}

/**
 * Strip along y (from -1 to 1) with named morph targets: even targets lean the top along x by growing amounts, odd ones widen the
 * strip, every third one moves the top along z. Normal targets rotate the normals about y; color targets raise one channel.
 */
export function stripGeometry({ relative = true, targets = 2, normals = false, colors = false, segments = 4, width = 0.4 }: StripOptions = {}): BoxGeometry {
  const geometry = new BoxGeometry(width, 2, width, 1, segments, 1);
  const position = geometry.getAttribute('position');
  const normal = geometry.getAttribute('normal');
  const count = position.count;
  if (colors) {
    const base = new Float32Array(count * 4).fill(0.25);
    for (let i = 3; i < base.length; i += 4) base[i] = 1;
    geometry.setAttribute('color', new Float32BufferAttribute(base, 4));
  }
  const positionTargets: Float32BufferAttribute[] = [];
  const normalTargets: Float32BufferAttribute[] = [];
  const colorTargets: Float32BufferAttribute[] = [];
  for (let t = 0; t < targets; t++) {
    const positions = new Float32Array(count * 3);
    const normalData = new Float32Array(count * 3);
    const colorData = new Float32Array(count * 4);
    const angle = (t + 1) * 0.5;
    for (let i = 0; i < count; i++) {
      const x = position.getX(i);
      const y = position.getY(i);
      const z = position.getZ(i);
      const dx = t % 2 === 0 ? 0.5 * (y + 1) * (1 + t * 0.25) : x * (1 + t * 0.25);
      const dz = t % 3 === 2 ? 0.25 * (y + 1) : 0;
      positions[i * 3] = relative ? dx : x + dx;
      positions[i * 3 + 1] = relative ? 0 : y;
      positions[i * 3 + 2] = relative ? dz : z + dz;
      const nx = normal.getX(i);
      const nz = normal.getZ(i);
      const rx = nx * Math.cos(angle) + nz * Math.sin(angle);
      const rz = -nx * Math.sin(angle) + nz * Math.cos(angle);
      normalData[i * 3] = relative ? rx - nx : rx;
      normalData[i * 3 + 1] = relative ? 0 : normal.getY(i);
      normalData[i * 3 + 2] = relative ? rz - nz : rz;
      colorData[i * 4 + (t % 3)] = relative ? 0.5 : 1;
      colorData[i * 4 + 3] = relative ? 0 : 1;
    }
    positionTargets.push(named(new Float32BufferAttribute(positions, 3), t));
    normalTargets.push(named(new Float32BufferAttribute(normalData, 3), t));
    colorTargets.push(named(new Float32BufferAttribute(colorData, 4), t));
  }
  geometry.morphAttributes.position = positionTargets;
  if (normals) geometry.morphAttributes.normal = normalTargets;
  if (colors) geometry.morphAttributes.color = colorTargets;
  geometry.morphTargetsRelative = relative;
  return geometry;
}

function named(attribute: Float32BufferAttribute, target: number): Float32BufferAttribute {
  attribute.name = TARGET_NAMES[target] ?? `target${String(target)}`;
  return attribute;
}

/** The mesh whose influences a bake samples: named so that clip tracks resolve to it. */
export function sourceMesh(geometry: BufferGeometry): Mesh {
  const mesh = new Mesh(geometry);
  mesh.name = SOURCE_NAME;
  return mesh;
}

/** Whole-array track over 1 s, as glTF exports morph weights: [0, 0] → [1, 0.5] → [0.25, 1]. */
export function swayClip(): AnimationClip {
  return new AnimationClip('sway', 1, [new NumberKeyframeTrack(`${SOURCE_NAME}.morphTargetInfluences`, [0, 0.5, 1], [0, 0, 1, 0.5, 0.25, 1])]);
}

/** Tracks per named target over 0.6 s. */
export function pulseClip(): AnimationClip {
  return new AnimationClip('pulse', 0.6, [
    new NumberKeyframeTrack(`${SOURCE_NAME}.morphTargetInfluences[lean]`, [0, 0.6], [1, 0]),
    new NumberKeyframeTrack(`${SOURCE_NAME}.morphTargetInfluences[widen]`, [0, 0.3, 0.6], [0, 1, 0.5])
  ]);
}

/** Weights far outside [0, 1]: the top leans 4 units at the end, beyond every bound computed from the targets. */
export function reachClip(): AnimationClip {
  return new AnimationClip('reach', 1, [new NumberKeyframeTrack(`${SOURCE_NAME}.morphTargetInfluences`, [0, 1], [0, 0, 4, -0.5])]);
}

/** `morphTargetInfluences` of `clip` at `time` on a dedicated mesh driven alone by an AnimationMixer, played once and clamped. */
export function mixerWeights(clip: AnimationClip, time: number, geometry: BufferGeometry): number[] {
  const mesh = sourceMesh(geometry);
  const mixer = new AnimationMixer(mesh);
  const action = mixer.clipAction(clip);
  action.setLoop(LoopOnce, 1);
  action.clampWhenFinished = true;
  action.play();
  mixer.setTime(time);
  const result = (mesh.morphTargetInfluences as number[]).slice();
  mixer.stopAllAction();
  mixer.uncacheRoot(mesh);
  return result;
}

/** Frame count of the contract: `max(2, round(duration · fps) + 1)` frames over `[0, duration]`, ends included. */
export function frameCountOf(duration: number, fps: number): number {
  return Math.max(2, Math.round(duration * fps) + 1);
}

/** Clip time after the loop style, in float64. */
export function loopedTime(duration: number, time: number, loop: AnimationActionLoopStyles): number {
  if (duration === 0) return 0;
  if (loop === LoopOnce) return Math.min(Math.max(time, 0), duration);
  if (loop === LoopRepeat) return ((time % duration) + duration) % duration;
  const period = 2 * duration;
  const phase = ((time % period) + period) % period;
  return duration - Math.abs(phase - duration);
}

export function lerp(a: readonly number[], b: readonly number[], t: number): number[] {
  return a.map((value, i) => value * (1 - t) + b[i] * t);
}

/**
 * Independent float64 reference of baked playback: the loop style on the clip time, then linear interpolation of the mixer
 * weights at the two nearest uniformly spaced frame times.
 */
export function referenceWeights(clip: AnimationClip, fps: number, clipTime: number, loop: AnimationActionLoopStyles, geometry: BufferGeometry): number[] {
  const duration = clip.duration;
  const frames = frameCountOf(duration, fps);
  const time = loopedTime(duration, clipTime, loop);
  const position = duration === 0 ? 0 : time / duration * (frames - 1);
  const first = Math.min(Math.floor(position), frames - 2);
  const step = duration / (frames - 1);
  return lerp(mixerWeights(clip, first * step, geometry), mixerWeights(clip, (first + 1) * step, geometry), position - first);
}

/** Texels per vertex of the vertex frames of `geometry`: position, then normal and color when it has those targets. */
export function strideOf(geometry: BufferGeometry): number {
  return 1 + (geometry.morphAttributes.normal !== undefined ? 1 : 0) + (geometry.morphAttributes.color !== undefined ? 1 : 0);
}

/**
 * Float64 reference of one frame of vertex frames: per vertex, `Σ wᵢ pᵢ` with `σ = Σ wᵢ` in `w`, then `Σ wᵢ nᵢ` (w 0) and
 * `Σ wᵢ cᵢ` (RGB targets count alpha 1) when present, over the targets the geometry has and the weights cover.
 */
export function frameTexels(geometry: BufferGeometry, weights: readonly number[]): Float64Array {
  const positions = geometry.morphAttributes.position ?? [];
  const normals = geometry.morphAttributes.normal;
  const colors = geometry.morphAttributes.color;
  const stride = strideOf(geometry);
  const count = geometry.getAttribute('position').count;
  const used = Math.min(positions.length, weights.length);
  const out = new Float64Array(count * stride * 4);
  let sigma = 0;
  for (let i = 0; i < used; i++) sigma += weights[i];
  for (let v = 0; v < count; v++) {
    const o = v * stride * 4;
    for (let i = 0; i < used; i++) {
      out[o] += weights[i] * positions[i].getX(v);
      out[o + 1] += weights[i] * positions[i].getY(v);
      out[o + 2] += weights[i] * positions[i].getZ(v);
    }
    out[o + 3] = sigma;
    let slot = 1;
    if (normals !== undefined) {
      const n = o + slot * 4;
      for (let i = 0; i < Math.min(used, normals.length); i++) {
        out[n] += weights[i] * normals[i].getX(v);
        out[n + 1] += weights[i] * normals[i].getY(v);
        out[n + 2] += weights[i] * normals[i].getZ(v);
      }
      slot++;
    }
    if (colors !== undefined) {
      const c = o + slot * 4;
      for (let i = 0; i < Math.min(used, colors.length); i++) {
        out[c] += weights[i] * colors[i].getX(v);
        out[c + 1] += weights[i] * colors[i].getY(v);
        out[c + 2] += weights[i] * colors[i].getZ(v);
        out[c + 3] += weights[i] * (colors[i].itemSize === 4 ? colors[i].getW(v) : 1);
      }
    }
  }
  return out;
}

/** Independent nearest half float: the truncated half and the next one away from zero, the closer kept, ties to the even one. */
export function nearestHalf(value: number): number {
  const truncated = DataUtils.toHalfFloat(value);
  const below = DataUtils.fromHalfFloat(truncated);
  const above = DataUtils.fromHalfFloat(truncated + 1);
  const low = Math.abs(value - below);
  const high = Math.abs(above - value);
  if (low < high || (low === high && (truncated & 1) === 0)) return below;
  return above;
}
