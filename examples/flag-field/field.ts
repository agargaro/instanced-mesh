import { Color, DoubleSide, LoopOnce, LoopRepeat, Mesh, MeshLambertMaterial } from 'three';
import type { Camera } from 'three';
import { InstancedMesh2 } from '../../src/index.js';
import type { CameraFocus } from '../shared/cinematic-camera.js';
import { PALETTE } from '../shared/look.js';
import { Random } from '../shared/random.js';
import { CALM_WIND, FRAMES_PER_SECOND, GUST_WIND } from './cloth.js';
import type { ClothClip } from './cloth.js';
import { FLAG_TOP } from './flags.js';
import type { FlagAction, FlagAsset } from './flags.js';
import { Gusts } from './gusts.js';
import type { Gust } from './gusts.js';
import { terrainHeight } from './terrain.js';

/** Meters between neighboring flags (before jitter), and the jitter of each flag around its spot. */
const SPACING = 4.5;
const JITTER = 1.2;
/**
 * Colors of the bands that cross the field in order, the last one blending back into the first; the width of a band (m), the
 * share of it in its solid color, and how far each flag strays from the color of its spot, in bands.
 */
const BANDS = [PALETTE.coral, PALETTE.amber, new Color(0xf4efe6), PALETTE.teal, PALETTE.sky, PALETTE.lilac];
const BAND_WIDTH = 26;
const BAND_CORE = 0.6;
const BAND_JITTER = 0.35;
/**
 * Distances from the camera at which the coarser levels take over, and the coarsest shadow level. Without hysteresis the BVH gives a
 * level to whole branches during culling instead of measuring every flag.
 */
const LEVEL_DISTANCES = [30, 80, 160];
const SHADOW_LEVEL_DISTANCE = 25;
/** Crossfades between the clips, in seconds. */
const FADE_IN = 0.3;
const FADE_CHAIN = 0.2;
const FADE_OUT = 0.3;
const FADE_SETTLE = 0.6;
/** Seconds without being drawn after which a flag skips the transitions it missed and shows the state of the wind at once. */
const CATCH_UP = 0.25;

/** States of a flag, which are also the indices of the clips they play. */
const ACTIONS: readonly FlagAction[] = ['calm', 'rise', 'gust', 'fall'];
const CALM = 0;
const RISE = 1;
const GUST = 2;
const FALL = 3;

/** Flags drawn in the last frame, counted while they are drawn, so read them after rendering. */
export interface FieldStats {
  /** Flags the camera draws with each LOD level. */
  drawn: Int32Array;
  /** Flags the shadow cascades draw with each shadow level, every cascade counted. */
  shadowDrawn: Int32Array;
}

/**
 * A field of flags on a jittered grid, all facing the wind. Gusts blow across it ([Gusts]): a flag inside one lifts (`rise`), flies
 * (`gust`) while the gust covers it, then falls back (`fall`) into the calm.
 *
 * Flags are updated in `onFrustumEnter`, once per frame, only when the camera or a shadow cascade draws them: the work follows the
 * view, not the size of the field. A flag that was not drawn for a while shows the state of the wind at once when it comes back.
 *
 * With `baked` (the default) every flag plays its clips on the GPU from the vertex animation textures of the bake, and the CPU only
 * starts a clip when a flag changes state. Without it, the bake is removed and the CPU computes the morph weights of every flag
 * each frame (two frames of its clip, four while it fades) and writes them with `setMorphAt`: the way three.js plays vertex
 * animation stored as morph targets, where every vertex loops over all the targets.
 */
export class FlagField {
  public readonly mesh: InstancedMesh2;
  public readonly count: number;
  public readonly size: number;
  public readonly stats: FieldStats = { drawn: new Int32Array(4), shadowDrawn: new Int32Array(2) };

  private readonly _asset: FlagAsset;
  private readonly _clips: ClothClip[] = [];
  private readonly _random = new Random(3);
  private readonly _x: Float32Array;
  private readonly _z: Float32Array;
  private readonly _speed: Float32Array;
  private readonly _state: Uint8Array;
  /** When the current clip of a flag played once ends. */
  private readonly _until: Float64Array;
  /** Field time at which the current and the previous clip were at their time 0, the previous clip, and the fade between them. */
  private readonly _start: Float64Array;
  private readonly _previous: Uint8Array;
  private readonly _previousStart: Float64Array;
  private readonly _fadeStart: Float64Array;
  private readonly _fadeLength: Float32Array;
  /** Weights written by `setMorphAt` without the bake, and the targets the last flag set. */
  private readonly _weights: Mesh;
  private readonly _written = new Int32Array(4);
  private _writtenCount = 0;
  /** Frame and time of the last update of each flag. */
  private readonly _visited: Int32Array;
  private readonly _seen: Float64Array;
  private readonly _gusts: Gusts;
  private _baked = true;
  private _frame = 0;
  private _time = 0;

  public constructor(asset: FlagAsset, count: number) {
    this._asset = asset;
    this.count = count;
    for (let a = 0; a < ACTIONS.length; a++) this._clips.push(findClip(asset, ACTIONS[a]));
    const side = Math.ceil(Math.sqrt(count));
    this.size = side * SPACING;
    this._x = new Float32Array(count);
    this._z = new Float32Array(count);
    this._speed = new Float32Array(count);
    this._state = new Uint8Array(count);
    this._until = new Float64Array(count);
    this._start = new Float64Array(count);
    this._previous = new Uint8Array(count);
    this._previousStart = new Float64Array(count);
    this._fadeStart = new Float64Array(count);
    this._fadeLength = new Float32Array(count);
    this._visited = new Int32Array(count).fill(-1);
    this._seen = new Float64Array(count).fill(-Infinity);
    this._weights = new Mesh(asset.geometries[0]);
    this._weights.updateMorphTargets();
    this._gusts = new Gusts(this.size);
    this.mesh = this.createMesh(side);
  }

  /** The gusts; inactive ones are free slots. */
  public get gusts(): readonly Gust[] {
    return this._gusts.list;
  }

  /** Center of the gust the camera follows. */
  public get focus(): CameraFocus {
    return this._gusts.focus;
  }

  /** Whether the clips play on the GPU from the vertex animation textures, or from weights written by the CPU every frame. */
  public get baked(): boolean {
    return this._baked;
  }

  public set baked(value: boolean) {
    if (value === this._baked) return;
    this._baked = value;
    const mesh = this.mesh;
    if (!value) {
      // The first weights create their storage, which node renderers use from the next draw: write them before any draw.
      mesh.setAnimationBake(null);
      for (let id = 0; id < this.count; id++) this.writeWeights(id);
      return;
    }
    mesh.setAnimationBake(this._asset.bake, true);
    for (let id = 0; id < this.count; id++) {
      const state = this._state[id];
      const speed = this._speed[id];
      const loop = this._clips[state].loop ? LoopRepeat : LoopOnce;
      mesh.playAnimationAt(id, this._asset.clips[ACTIONS[state]], (this._time - this._start[id]) * speed, speed, loop);
    }
  }

  /**
   * Advances the clock and the gusts by `delta` seconds, new gusts starting mostly upwind of the view centered at (`viewX`, `viewZ`);
   * the flags follow while they are drawn.
   */
  public update(delta: number, viewX: number, viewZ: number): void {
    this._frame++;
    this._time += delta;
    this.mesh.animationTime += delta;
    this.stats.drawn.fill(0);
    this.stats.shadowDrawn.fill(0);
    this._gusts.update(delta, viewX, viewZ);
  }

  /** Starts a small gust at (`x`, `z`). */
  public gustAt(x: number, z: number): void {
    this._gusts.add(x, z);
  }

  /** Wind speed at (`x`, `z`) along +x, in m/s: the calm, up to a gust well inside a gust. */
  public windAt(x: number, z: number): number {
    return CALM_WIND + (GUST_WIND - CALM_WIND) * Math.max(this._gusts.cover(x, z), 0);
  }

  private createMesh(side: number): InstancedMesh2 {
    const asset = this._asset;
    const random = this._random;
    const material = new MeshLambertMaterial({ vertexColors: true, side: DoubleSide });
    const mesh = new InstancedMesh2(asset.geometries[0], material, { capacity: this.count });
    mesh.castShadow = true;
    mesh.addLOD(asset.geometries[1], material, LEVEL_DISTANCES[0]);
    mesh.addLOD(asset.geometries[2], material, LEVEL_DISTANCES[1]);
    mesh.addLOD(asset.geometries[3], material, LEVEL_DISTANCES[2]);
    // Shadows show the outline of a flag, not its folds: the two coarsest levels draw them.
    mesh.addShadowLOD(asset.geometries[2]);
    mesh.addShadowLOD(asset.geometries[3], SHADOW_LEVEL_DISTANCE);
    mesh.setAnimationBake(asset.bake, true);
    mesh.onFrustumEnter = (id, camera, cameraLOD, level) => this.visit(id, camera, cameraLOD, level ?? 0);

    const color = new Color();
    const half = this.size / 2;
    mesh.addInstances(this.count, (instance, id) => {
      const x = (id % side + 0.5) * SPACING - half + random.range(-JITTER, JITTER);
      const z = (Math.floor(id / side) + 0.5) * SPACING - half + random.range(-JITTER, JITTER);
      this._x[id] = x;
      this._z[id] = z;
      this._speed[id] = random.range(0.85, 1.15);
      const scale = random.range(0.85, 1.2);
      // The origin of the flag is the top of its hoist: the pole reaches the ground at any scale.
      instance.position.set(x, terrainHeight(x, z) + FLAG_TOP * scale, z);
      instance.rotateY(random.range(-0.12, 0.12));
      instance.scale.setScalar(scale);
      mesh.setColorAt(id, bandColor(x, z, random.range(-BAND_JITTER, BAND_JITTER), color));
      this.play(mesh, id, CALM, random.range(0, asset.durations.calm), 0);
    });
    mesh.computeBVH();
    return mesh;
  }

  /** Whether flag `id` is in a gust. */
  private isInGust(id: number): boolean {
    return this._gusts.cover(this._x[id], this._z[id]) > 0;
  }

  /**
   * Counts flag `id` drawn with `level` by a pass (a shadow pass when `cameraLOD` is not its camera) and updates it the first time a
   * pass draws it in a frame; every pass draws it.
   */
  private visit(id: number, camera: Camera, cameraLOD: Camera | undefined, level: number): boolean {
    if (cameraLOD === undefined || cameraLOD === camera) this.stats.drawn[level]++;
    else this.stats.shadowDrawn[level]++;
    if (this._visited[id] === this._frame) return true;
    this._visited[id] = this._frame;
    this.updateFlag(id);
    if (!this._baked) this.writeWeights(id);
    return true;
  }

  /** Moves flag `id` along calm → rise → gust → fall → calm as the gusts reach and leave it. */
  private updateFlag(id: number): void {
    const mesh = this.mesh;
    const time = this._time;
    const current = this._state[id];
    const until = this._until[id];
    const missed = time - this._seen[id] > CATCH_UP;
    this._seen[id] = time;
    if (current === RISE && !missed) {
      if (time >= until) this.play(mesh, id, GUST, (time - until) * this._speed[id], FADE_CHAIN);
      return;
    }
    const inGust = this.isInGust(id);
    if (missed) this.settle(mesh, id, inGust);
    else if (current === CALM && inGust) this.play(mesh, id, RISE, 0, FADE_IN);
    else if (current === GUST && !inGust) this.play(mesh, id, FALL, 0, FADE_OUT);
    else if (current === FALL && inGust) this.play(mesh, id, GUST, this._random.range(0, this._asset.durations.gust), FADE_SETTLE);
    else if (current === FALL && time >= until) this.play(mesh, id, CALM, this._random.range(0, this._asset.durations.calm), FADE_SETTLE);
  }

  /** A flag back in view after a while: it flies if a gust covers it, otherwise it hangs in the calm, without the transitions it missed. */
  private settle(mesh: InstancedMesh2, id: number, inGust: boolean): void {
    const current = this._state[id];
    if (inGust && current !== GUST) this.play(mesh, id, GUST, this._random.range(0, this._asset.durations.gust), 0);
    else if (!inGust && current !== CALM) this.play(mesh, id, CALM, this._random.range(0, this._asset.durations.calm), 0);
  }

  /** Starts clip `next` of flag `id` at `time` seconds into it, fading from the current clip over `fade` seconds. */
  private play(mesh: InstancedMesh2, id: number, next: number, time: number, fade: number): void {
    const speed = this._speed[id];
    const loop = this._clips[next].loop;
    this._previous[id] = this._state[id];
    this._previousStart[id] = this._start[id];
    this._start[id] = this._time - time / speed;
    this._fadeStart[id] = this._time;
    this._fadeLength[id] = fade;
    this._state[id] = next;
    this._until[id] = loop ? Infinity : this._time + (this._asset.durations[ACTIONS[next]] - time) / speed;
    if (this._baked) mesh.playAnimationAt(id, this._asset.clips[ACTIONS[next]], time, speed, loop ? LoopRepeat : LoopOnce, fade);
  }

  /** Without the bake: the weights flag `id` shows (its clip, faded with the previous one), written with `setMorphAt`. */
  private writeWeights(id: number): void {
    const weights = this._weights;
    const influences = weights.morphTargetInfluences ?? [];
    const time = this._time;
    const speed = this._speed[id];
    const length = this._fadeLength[id];
    const fade = length > 0 ? Math.min((time - this._fadeStart[id]) / length, 1) : 1;
    this._writtenCount = 0;
    this.addClipWeights(influences, this._state[id], (time - this._start[id]) * speed, fade);
    if (fade < 1) this.addClipWeights(influences, this._previous[id], (time - this._previousStart[id]) * speed, 1 - fade);
    this.mesh.setMorphAt(id, weights);
    for (let w = 0; w < this._writtenCount; w++) influences[this._written[w]] = 0;
  }

  /** Adds the two frames of clip `clip` around `time` seconds, with `weight` in all, as the bake blends them. */
  private addClipWeights(influences: number[], clip: number, time: number, weight: number): void {
    const info = this._clips[clip];
    const frames = info.frameCount;
    let position = time * FRAMES_PER_SECOND;
    let first: number;
    let second: number;
    if (info.loop) {
      position -= frames * Math.floor(position / frames);
      first = Math.floor(position);
      second = first + 1 === frames ? 0 : first + 1;
    } else {
      position = Math.min(Math.max(position, 0), frames - 1);
      first = Math.min(Math.floor(position), frames - 2);
      second = first + 1;
    }
    const blend = position - first;
    this.addWeight(influences, info.firstFrame + first, weight * (1 - blend));
    this.addWeight(influences, info.firstFrame + second, weight * blend);
  }

  private addWeight(influences: number[], target: number, weight: number): void {
    influences[target] += weight;
    this._written[this._writtenCount++] = target;
  }
}

/**
 * Color of the bands at (`x`, `z`), shifted by `jitter` bands: wavy bands across the wind and the first view, so a gust that lifts the flags runs
 * through several colors.
 */
function bandColor(x: number, z: number, jitter: number, target: Color): Color {
  const count = BANDS.length;
  const position = (x * 0.8 - z * 0.6 + 14 * Math.sin(z * 0.025) + 9 * Math.sin(x * 0.031)) / BAND_WIDTH + jitter;
  const band = position - count * Math.floor(position / count);
  const index = Math.floor(band);
  const u = Math.max(band - index - BAND_CORE, 0) / (1 - BAND_CORE);
  return target.copy(BANDS[index]).lerp(BANDS[(index + 1) % count], u * u * (3 - 2 * u));
}

function findClip(asset: FlagAsset, action: FlagAction): ClothClip {
  const clips = asset.frames.clips;
  for (let c = 0; c < clips.length; c++) if (clips[c].name === action) return clips[c];
  throw new Error(`The flag has no "${action}" clip.`);
}
