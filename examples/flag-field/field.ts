import { Color, DoubleSide, Frustum, LoopOnce, LoopRepeat, Matrix4, Mesh, MeshLambertMaterial } from 'three';
import type { Camera, Vector3 } from 'three';
import { InstancedMesh2 } from '../../src/index.js';
import { PALETTE } from '../shared/look.js';
import { Random } from '../shared/random.js';
import { FRAMES_PER_SECOND } from './cloth.js';
import type { ClothClip } from './cloth.js';
import { FLAG_TOP } from './flags.js';
import type { FlagAction, FlagAsset } from './flags.js';
import { terrainHeight } from './terrain.js';
import { Tornado } from './tornado.js';
import { Uproots } from './uproot.js';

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
/** How fast a flag turns on its pole to face the wind of the tornado, and back into the breeze once it has passed (1/s). */
const TURN_RATE = 4;
const RETURN_RATE = 0.5;
/** Heading difference (rad) below which a flag is back in the breeze. */
const SETTLED = 0.002;
/** Mean seconds between two flags torn out by the tornado, the share of its reach they come from, and the tries to find one there. */
const UPROOT_INTERVAL = 0.6;
const UPROOT_REACH = 0.6;
const UPROOT_TRIES = 6;
/** How far the cloth of a flag reaches from its pole and above its finial, per meter of its scale, with a margin. */
const FLAG_REACH = 1.8;
/**
 * Margin of the BVH leaves (m). Flags turn on their pole without moving their leaf: a turn of `a` radians moves the cloth at most
 * `a · FLAG_REACH · scale` meters, so a leaf moves only after a flag has turned past `BVH_MARGIN / (FLAG_REACH · scale)`.
 */
const BVH_MARGIN = 0.25;

const _matrix = new Matrix4();
const _viewProjection = new Matrix4();
const _frustum = new Frustum();

/** States of a flag, which are also the indices of the clips they play. */
const ACTIONS: readonly FlagAction[] = ['calm', 'rise', 'gust', 'fall'];
const CALM = 0;
const RISE = 1;
const GUST = 2;
const FALL = 3;

/** Whether a flag stands, flies or lies on the ground. */
const FLYING = 1;
const LYING = 2;

/** Flags drawn in the last frame, counted while they are drawn, so read them after rendering. */
export interface FieldStats {
  /** Flags the camera draws with each LOD level. */
  drawn: Int32Array;
  /** Flags the shadow cascades draw with each shadow level, every cascade counted. */
  shadowDrawn: Int32Array;
}

/**
 * A field of flags on a jittered grid, facing a light breeze. A small [Tornado] crosses it: a flag in its reach lifts (`rise`),
 * flies (`gust`) while the tornado reaches it, turning on its pole to face the swirling wind, then falls back (`fall`) into the calm
 * and slowly turns back into the breeze. Now and then the tornado tears out a flying flag, which [Uproots] carries around it and
 * throws away; it stays where it lands.
 *
 * Flags change clip in `onFrustumEnter`, once per frame, only when the camera or a shadow cascade draws them: the work follows the
 * view, not the size of the field. A flag that was not drawn for a while shows the state of the wind at once when it comes back.
 * Only the flags around the tornado, and those still turning back, write their matrices.
 *
 * With `baked` (the default) every flag plays its clips on the GPU from the vertex animation textures of the bake, and the CPU only
 * starts a clip when a flag changes state; nested crossfades (level 2) let a fade that starts during another one go on without a
 * jump. Without it, the bake is removed and the CPU computes the morph weights of every flag each frame (two frames of each clip
 * shown, up to three clips while fades overlap) and writes them with `setMorphAt`: the way three.js plays vertex animation stored as
 * morph targets, where every vertex loops over all the targets.
 */
export class FlagField {
  public readonly mesh: InstancedMesh2;
  public readonly count: number;
  public readonly size: number;
  public readonly stats: FieldStats = { drawn: new Int32Array(4), shadowDrawn: new Int32Array(2) };

  private readonly _asset: FlagAsset;
  private readonly _clips: ClothClip[] = [];
  private readonly _random = new Random(3);
  private readonly _side: number;
  private readonly _x: Float32Array;
  private readonly _y: Float32Array;
  private readonly _z: Float32Array;
  private readonly _scale: Float32Array;
  /** Heading of each flag in the breeze, and its current one. */
  private readonly _breeze: Float32Array;
  private readonly _heading: Float32Array;
  /** Heading of each flag when its BVH leaf was last written. */
  private readonly _leafHeading: Float32Array;
  /** Flags turned away from the breeze, the frame the tornado last turned each flag, and whether a flag is in the list. */
  private readonly _turned: Int32Array;
  private _turnedCount = 0;
  private readonly _turnedFrame: Int32Array;
  private readonly _isTurned: Uint8Array;
  private readonly _speed: Float32Array;
  private readonly _state: Uint8Array;
  /**
   * Whether each flag stands, flies (torn out by the tornado, [Uproots] moves it) or lies on the ground for good, where `_x`, `_y`
   * and `_z` hold the top of its hoist.
   */
  private readonly _uprooted: Uint8Array;
  private _nextUproot = UPROOT_INTERVAL;
  /** When the current clip of a flag played once ends. */
  private readonly _until: Float64Array;
  /**
   * Without the bake, as the bake plays them: field time at which the current, the previous and the oldest clip were at their
   * time 0, the previous and the oldest clip, the fade from the previous clip to the current one, and the fade from the oldest clip
   * to the previous one, which was the fade of the previous clip when the current one started.
   */
  private readonly _start: Float64Array;
  private readonly _previous: Uint8Array;
  private readonly _previousStart: Float64Array;
  private readonly _oldest: Uint8Array;
  private readonly _oldestStart: Float64Array;
  private readonly _fadeStart: Float64Array;
  private readonly _fadeLength: Float32Array;
  private readonly _innerStart: Float64Array;
  private readonly _innerLength: Float32Array;
  /** Weights written by `setMorphAt` without the bake, and the targets the last flag set. */
  private readonly _weights: Mesh;
  private readonly _written = new Int32Array(6);
  private _writtenCount = 0;
  /** Frame and time of the last update of each flag. */
  private readonly _visited: Int32Array;
  private readonly _seen: Float64Array;
  private readonly _tornado: Tornado;
  private readonly _uproots: Uproots;
  /** Offset of a shadow along the ground per meter of height, and the planes of the view the shadows must reach, read once per frame. */
  private readonly _shadowX: number;
  private readonly _shadowZ: number;
  private readonly _viewPlanes = new Float64Array(24);
  private _viewFrame = -1;
  private _baked = true;
  private _frame = 0;
  private _time = 0;

  /** `count` flags; the tornado starts at (`tornadoX`, `tornadoZ`), and `sun` points to the light that casts their shadows. */
  public constructor(asset: FlagAsset, count: number, tornadoX: number, tornadoZ: number, sun: Vector3) {
    this._asset = asset;
    this.count = count;
    // A shadow falls away from the sun: per meter of height, this far along the ground.
    this._shadowX = -sun.x / sun.y;
    this._shadowZ = -sun.z / sun.y;
    for (let a = 0; a < ACTIONS.length; a++) this._clips.push(findClip(asset, ACTIONS[a]));
    const side = Math.ceil(Math.sqrt(count));
    this._side = side;
    this.size = side * SPACING;
    this._x = new Float32Array(count);
    this._y = new Float32Array(count);
    this._z = new Float32Array(count);
    this._scale = new Float32Array(count);
    this._breeze = new Float32Array(count);
    this._heading = new Float32Array(count);
    this._leafHeading = new Float32Array(count);
    this._turned = new Int32Array(count);
    this._turnedFrame = new Int32Array(count).fill(-1);
    this._isTurned = new Uint8Array(count);
    this._speed = new Float32Array(count);
    this._state = new Uint8Array(count);
    this._uprooted = new Uint8Array(count);
    this._until = new Float64Array(count);
    this._start = new Float64Array(count);
    this._previous = new Uint8Array(count);
    this._previousStart = new Float64Array(count);
    this._oldest = new Uint8Array(count);
    this._oldestStart = new Float64Array(count);
    this._fadeStart = new Float64Array(count);
    this._fadeLength = new Float32Array(count);
    this._innerStart = new Float64Array(count);
    this._innerLength = new Float32Array(count);
    this._visited = new Int32Array(count).fill(-1);
    this._seen = new Float64Array(count).fill(-Infinity);
    this._weights = new Mesh(asset.geometries[0]);
    this._weights.updateMorphTargets();
    this._tornado = new Tornado(this.size, tornadoX, tornadoZ);
    this.mesh = this.createMesh(side);
    this._uproots = new Uproots(this.mesh, this._tornado, (id, x, y, z) => {
      this.lay(id, x, y, z);
    });
  }

  /** The tornado, which the pointer steers. */
  public get tornado(): Tornado {
    return this._tornado;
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
    mesh.setAnimationBake(this._asset.bake, 2);
    for (let id = 0; id < this.count; id++) {
      const state = this._state[id];
      const speed = this._speed[id];
      const loop = this._clips[state].loop ? LoopRepeat : LoopOnce;
      mesh.playAnimationAt(id, this._asset.clips[ACTIONS[state]], (this._time - this._start[id]) * speed, speed, loop);
    }
  }

  /**
   * Advances the clock and the tornado by `delta` seconds, the tornado wandering around the view centered at (`viewX`, `viewZ`)
   * when nothing steers it, and turns the flags it reaches; their clips follow while they are drawn.
   */
  public update(delta: number, viewX: number, viewZ: number): void {
    this._frame++;
    this._time += delta;
    this.mesh.animationTime += delta;
    this.stats.drawn.fill(0);
    this.stats.shadowDrawn.fill(0);
    this._tornado.update(delta, viewX, viewZ);
    this.turnIntoTornado(delta);
    this.turnIntoBreeze(delta);
    this.uproot(delta);
    this._uproots.update(delta);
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
    mesh.setAnimationBake(asset.bake, 2);
    mesh.onFrustumEnter = (id, camera, cameraLOD, level) => this.visit(id, camera, cameraLOD, level ?? 0);

    const color = new Color();
    const half = this.size / 2;
    mesh.addInstances(this.count, (instance, id) => {
      const x = (id % side + 0.5) * SPACING - half + random.range(-JITTER, JITTER);
      const z = (Math.floor(id / side) + 0.5) * SPACING - half + random.range(-JITTER, JITTER);
      this._speed[id] = random.range(0.85, 1.15);
      const scale = random.range(0.85, 1.2);
      const heading = random.range(-0.12, 0.12);
      // The origin of the flag is the top of its hoist: the pole reaches the ground at any scale, and the flag turns around it.
      const y = terrainHeight(x, z) + FLAG_TOP * scale;
      this._x[id] = x;
      this._y[id] = y;
      this._z[id] = z;
      this._scale[id] = scale;
      this._breeze[id] = heading;
      this._heading[id] = heading;
      this._leafHeading[id] = heading;
      instance.position.set(x, y, z);
      instance.rotateY(heading);
      instance.scale.setScalar(scale);
      mesh.setColorAt(id, bandColor(x, z, random.range(-BAND_JITTER, BAND_JITTER), color));
      this.play(mesh, id, CALM, random.range(0, asset.durations.calm), 0);
    });
    // Leaves move by hand (`turn`, [Uproots]): culling tests them with their margin, which keeps a flag that turned a little since
    // its leaf was written inside it.
    mesh.computeBVH({ margin: BVH_MARGIN, accurateCulling: false });
    mesh.autoUpdateBVH = false;
    return mesh;
  }

  /** Whether the wind of the tornado reaches flag `id`. */
  private isInWind(id: number): boolean {
    return this._tornado.reaches(this._x[id], this._z[id]);
  }

  /** Turns the flags the tornado reaches toward its wind, looking only at the cells of the grid around it. */
  private turnIntoTornado(delta: number): void {
    const tornado = this._tornado;
    const side = this._side;
    const half = this.size / 2;
    const cells = Math.ceil((tornado.reach + JITTER) / SPACING);
    const column = Math.floor((tornado.x + half) / SPACING);
    const row = Math.floor((tornado.z + half) / SPACING);
    const blend = 1 - Math.exp(-TURN_RATE * tornado.spin * delta);
    for (let r = Math.max(row - cells, 0), rl = Math.min(row + cells, side - 1); r <= rl; r++) {
      for (let c = Math.max(column - cells, 0), cl = Math.min(column + cells, side - 1); c <= cl; c++) {
        const id = r * side + c;
        if (id >= this.count || this._uprooted[id] !== 0 || !this.isInWind(id)) continue;
        this.turn(id, tornado.headingAt(this._x[id], this._z[id]), blend);
        this._turnedFrame[id] = this._frame;
        if (this._isTurned[id] === 0) {
          this._isTurned[id] = 1;
          this._turned[this._turnedCount++] = id;
        }
      }
    }
  }

  /** Turns the flags the tornado has left back into the breeze, and forgets those that are back. */
  private turnIntoBreeze(delta: number): void {
    const blend = 1 - Math.exp(-RETURN_RATE * delta);
    for (let i = this._turnedCount - 1; i >= 0; i--) {
      const id = this._turned[i];
      if (this._turnedFrame[id] === this._frame || this._uprooted[id] !== 0) continue;
      if (Math.abs(this.turn(id, this._breeze[id], blend)) > SETTLED) continue;
      this.turn(id, this._breeze[id], 1);
      this._isTurned[id] = 0;
      this._turned[i] = this._turned[--this._turnedCount];
    }
  }

  /**
   * Now and then tears out a flying flag near the axis of the tornado: tries a few random spots, finds the flag of each from the
   * grid, and gives up until the next time if none can go.
   */
  private uproot(delta: number): void {
    const tornado = this._tornado;
    this._nextUproot -= delta;
    if (this._nextUproot > 0 || !this._uproots.hasRoom) return;
    const random = this._random;
    this._nextUproot = UPROOT_INTERVAL * random.range(0.4, 1.6);
    const side = this._side;
    const half = this.size / 2;
    const reach = tornado.reach * UPROOT_REACH;
    for (let t = 0; t < UPROOT_TRIES; t++) {
      const angle = random.range(0, Math.PI * 2);
      const radius = Math.sqrt(random.next()) * reach;
      const column = Math.floor((tornado.x + radius * Math.cos(angle) + half) / SPACING);
      const row = Math.floor((tornado.z + radius * Math.sin(angle) + half) / SPACING);
      if (column < 0 || row < 0 || column >= side || row >= side) continue;
      const id = row * side + column;
      if (id >= this.count || this._uprooted[id] !== 0 || this._state[id] !== GUST || !this.isInWind(id)) continue;
      this._uprooted[id] = FLYING;
      this._uproots.start(id, this._x[id], this._y[id], this._z[id], this._scale[id], this._heading[id]);
      return;
    }
  }

  /** Flag `id` lies flat on the ground for good, the top of its hoist at (`x`, `y`, `z`), its cloth settling. */
  private lay(id: number, x: number, y: number, z: number): void {
    this._uprooted[id] = LYING;
    this._x[id] = x;
    this._y[id] = y;
    this._z[id] = z;
    this.play(this.mesh, id, FALL, 0, FADE_OUT);
  }

  /** Turns flag `id` by `blend` of the way to `heading`, the short way round; returns the angle it had left to turn. */
  private turn(id: number, heading: number, blend: number): number {
    let difference = heading - this._heading[id];
    difference -= 2 * Math.PI * Math.round(difference / (2 * Math.PI));
    const angle = this._heading[id] + difference * blend;
    this._heading[id] = angle;
    const scale = this._scale[id];
    const cos = Math.cos(angle) * scale;
    const sin = Math.sin(angle) * scale;
    const e = _matrix.elements;
    e[0] = cos;
    e[1] = 0;
    e[2] = -sin;
    e[3] = 0;
    e[4] = 0;
    e[5] = scale;
    e[6] = 0;
    e[7] = 0;
    e[8] = sin;
    e[9] = 0;
    e[10] = cos;
    e[11] = 0;
    e[12] = this._x[id];
    e[13] = this._y[id];
    e[14] = this._z[id];
    e[15] = 1;
    const mesh = this.mesh;
    mesh.setMatrixAt(id, _matrix);
    const bvh = mesh.bvh;
    if (bvh !== null && !mesh.autoUpdateBVH && Math.abs(angle - this._leafHeading[id]) * FLAG_REACH * scale > BVH_MARGIN) {
      bvh.move(id);
      this._leafHeading[id] = angle;
    }
    return difference;
  }

  /**
   * Counts flag `id` drawn with `level` by a pass (a shadow pass when `cameraLOD` is not its camera) and updates it the first time a
   * pass draws it in a frame; every pass draws it.
   */
  private visit(id: number, camera: Camera, cameraLOD: Camera | undefined, level: number): boolean {
    if (cameraLOD === undefined || cameraLOD === camera) {
      this.stats.drawn[level]++;
    } else {
      if (!this.castsIntoView(id, cameraLOD)) return false;
      this.stats.shadowDrawn[level]++;
    }
    if (this._visited[id] === this._frame) return true;
    this._visited[id] = this._frame;
    if (this._uprooted[id] === 0) this.updateFlag(id);
    if (!this._baked) this.writeWeights(id);
    return true;
  }

  /**
   * Whether the shadow of flag `id` can fall inside the view of `view`: a shadow cascade covers a box around a slice of the view,
   * with many flags whose shadows never reach it, behind the camera above all. The flag and its shadow fit in a sphere from its
   * finial to the tip of the shadow, tested against the planes of the view. A flying flag always casts; a lying one, flat on the
   * ground, fits in a sphere around the top of its hoist.
   */
  private castsIntoView(id: number, view: Camera): boolean {
    const uprooted = this._uprooted[id];
    if (uprooted === FLYING) return true;
    const planes = this._viewPlanes;
    if (this._viewFrame !== this._frame) this.readViewPlanes(view);
    const scale = this._scale[id];
    const height = FLAG_TOP * scale;
    let cx = this._x[id];
    let cy = this._y[id];
    let cz = this._z[id];
    let radius = height + FLAG_REACH * scale;
    if (uprooted !== LYING) {
      const tipX = this._shadowX * height;
      const tipZ = this._shadowZ * height;
      cx += tipX * 0.5;
      cy -= height * 0.5;
      cz += tipZ * 0.5;
      radius = 0.5 * Math.sqrt(tipX * tipX + height * height + tipZ * tipZ) + FLAG_REACH * scale;
    }
    for (let p = 0; p < 24; p += 4) {
      if (planes[p] * cx + planes[p + 1] * cy + planes[p + 2] * cz + planes[p + 3] < -radius) return false;
    }
    return true;
  }

  private readViewPlanes(view: Camera): void {
    this._viewFrame = this._frame;
    _frustum.setFromProjectionMatrix(_viewProjection.multiplyMatrices(view.projectionMatrix, view.matrixWorldInverse), view.coordinateSystem);
    const planes = this._viewPlanes;
    for (let p = 0; p < 6; p++) {
      const plane = _frustum.planes[p];
      planes[p * 4] = plane.normal.x;
      planes[p * 4 + 1] = plane.normal.y;
      planes[p * 4 + 2] = plane.normal.z;
      planes[p * 4 + 3] = plane.constant;
    }
  }

  /** Moves flag `id` along calm → rise → gust → fall → calm as the tornado reaches and leaves it. */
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
    const inGust = this.isInWind(id);
    if (missed) this.settle(mesh, id, inGust);
    else if (current === CALM && inGust) this.play(mesh, id, RISE, 0, FADE_IN);
    else if (current === GUST && !inGust) this.play(mesh, id, FALL, 0, FADE_OUT);
    else if (current === FALL && inGust) this.play(mesh, id, GUST, this._random.range(0, this._asset.durations.gust), FADE_SETTLE);
    else if (current === FALL && time >= until) this.play(mesh, id, CALM, this._random.range(0, this._asset.durations.calm), FADE_SETTLE);
  }

  /** A flag back in view after a while: it flies if the tornado reaches it, otherwise it hangs in the calm, without the transitions it missed. */
  private settle(mesh: InstancedMesh2, id: number, inGust: boolean): void {
    const current = this._state[id];
    if (inGust && current !== GUST) this.play(mesh, id, GUST, this._random.range(0, this._asset.durations.gust), 0);
    else if (!inGust && current !== CALM) this.play(mesh, id, CALM, this._random.range(0, this._asset.durations.calm), 0);
  }

  /**
   * Starts clip `next` of flag `id` at `time` seconds into it, fading from the current clip over `fade` seconds. A fade that starts
   * during another one nests it, as the bake does: the clip that shows more of the two fading out stays, as the oldest clip, and
   * its fade goes on.
   */
  private play(mesh: InstancedMesh2, id: number, next: number, time: number, fade: number): void {
    const speed = this._speed[id];
    const loop = this._clips[next].loop;
    if (fade > 0 && this.fadeWeight(id) < 1) {
      if (this.innerWeight(id) >= 0.5) {
        this._oldest[id] = this._previous[id];
        this._oldestStart[id] = this._previousStart[id];
      }
      this._innerStart[id] = this._fadeStart[id];
      this._innerLength[id] = this._fadeLength[id];
    } else {
      this._innerLength[id] = 0;
    }
    this._previous[id] = this._state[id];
    this._previousStart[id] = this._start[id];
    this._start[id] = this._time - time / speed;
    this._fadeStart[id] = this._time;
    this._fadeLength[id] = fade;
    this._state[id] = next;
    this._until[id] = loop ? Infinity : this._time + (this._asset.durations[ACTIONS[next]] - time) / speed;
    if (this._baked) mesh.playAnimationAt(id, this._asset.clips[ACTIONS[next]], time, speed, loop ? LoopRepeat : LoopOnce, fade);
  }

  /** Weight of the current clip of flag `id` in its fade from the previous one: 1 once the fade is over. */
  private fadeWeight(id: number): number {
    const length = this._fadeLength[id];
    return length > 0 ? Math.min((this._time - this._fadeStart[id]) / length, 1) : 1;
  }

  /** Weight of the previous clip of flag `id` in its fade from the oldest one: 1 once the fade is over. */
  private innerWeight(id: number): number {
    const length = this._innerLength[id];
    return length > 0 ? Math.min((this._time - this._innerStart[id]) / length, 1) : 1;
  }

  /**
   * Without the bake: the weights flag `id` shows (its clip, faded with the previous one, itself faded with the oldest one), written
   * with `setMorphAt`.
   */
  private writeWeights(id: number): void {
    const weights = this._weights;
    const influences = weights.morphTargetInfluences ?? [];
    const time = this._time;
    const speed = this._speed[id];
    const fade = this.fadeWeight(id);
    this._writtenCount = 0;
    this.addClipWeights(influences, this._state[id], (time - this._start[id]) * speed, fade);
    if (fade < 1) {
      const inner = this.innerWeight(id);
      this.addClipWeights(influences, this._previous[id], (time - this._previousStart[id]) * speed, (1 - fade) * inner);
      if (inner < 1) this.addClipWeights(influences, this._oldest[id], (time - this._oldestStart[id]) * speed, (1 - fade) * (1 - inner));
    }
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
 * Color of the bands at (`x`, `z`), shifted by `jitter` bands: wavy bands across the breeze and the first view, so the tornado runs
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
