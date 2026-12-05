import { Euler, Matrix4, Quaternion, Vector3 } from 'three';
import type { InstancedMesh2 } from '../../src/index.js';
import { Random } from '../shared/random.js';
import { FUNNEL_HEIGHT } from './funnel.js';
import { terrainHeight } from './terrain.js';
import type { Tornado } from './tornado.js';

/** Flags in flight at once. */
const SLOTS = 32;
/**
 * Seconds a flag is carried around the tornado, the height it climbs to (shares of the funnel), its distance from the
 * axis (m at the first size, at the ground and per share of the height), its speed around the axis (m/s at the first spin), and its
 * fastest turn (rad/s).
 */
const CARRY_TIME = [2.5, 5];
const CARRY_HEIGHT = [0.2, 0.65];
const CARRY_RADIUS = [2.5, 7];
const CARRY_SPEED = 6;
const MAX_TURN = 5;
/** How fast a carried flag reaches its height and distance (1/s), and how fast it tumbles (rad/s). */
const CARRY_RATE = 1.2;
const TUMBLE = 4;
/** Speed at which the tornado throws a flag out (m/s) and up, gravity (m/s²) and air drag (1/s). */
const THROW_OUT = 6;
const THROW_UP = 3;
const GRAVITY = 9.8;
const DRAG = 0.4;
/** Height above the ground of a lying flag, per meter of its scale. */
const LIE_LIFT = 0.12;

const CARRIED = 0;
const THROWN = 1;

const _matrix = new Matrix4();
const _position = new Vector3();
const _rotation = new Euler(0, 0, 0, 'YXZ');
const _quaternion = new Quaternion();
const _scale = new Vector3();

/** Called when flag `id` comes to rest flat on the ground with the top of its hoist at (`x`, `y`, `z`). */
export type OnLanded = (id: number, x: number, y: number, z: number) => void;

/**
 * Flags the tornado tears out: carried around it, climbing and tumbling, then thrown out to fall to the ground, where they stay.
 * Each frame it writes the matrices of the flags in flight only; a landed flag keeps its last matrix and frees its slot.
 */
export class Uproots {
  private readonly _mesh: InstancedMesh2;
  private readonly _tornado: Tornado;
  private readonly _onLanded: OnLanded;
  private readonly _random = new Random(31);
  private readonly _id = new Int32Array(SLOTS).fill(-1);
  private readonly _phase = new Uint8Array(SLOTS);
  private readonly _time = new Float32Array(SLOTS);
  private readonly _duration = new Float32Array(SLOTS);
  private readonly _angle = new Float32Array(SLOTS);
  private readonly _radius = new Float32Array(SLOTS);
  private readonly _height = new Float32Array(SLOTS);
  private readonly _targetHeight = new Float32Array(SLOTS);
  private readonly _x = new Float32Array(SLOTS);
  private readonly _y = new Float32Array(SLOTS);
  private readonly _z = new Float32Array(SLOTS);
  private readonly _vx = new Float32Array(SLOTS);
  private readonly _vy = new Float32Array(SLOTS);
  private readonly _vz = new Float32Array(SLOTS);
  private readonly _pitch = new Float32Array(SLOTS);
  private readonly _yaw = new Float32Array(SLOTS);
  private readonly _roll = new Float32Array(SLOTS);
  private readonly _pitchRate = new Float32Array(SLOTS);
  private readonly _yawRate = new Float32Array(SLOTS);
  private readonly _rollRate = new Float32Array(SLOTS);
  private readonly _scale = new Float32Array(SLOTS);

  public constructor(mesh: InstancedMesh2, tornado: Tornado, onLanded: OnLanded) {
    this._mesh = mesh;
    this._tornado = tornado;
    this._onLanded = onLanded;
  }

  /** Whether a flag can be torn out now. */
  public get hasRoom(): boolean {
    return this.freeSlot() !== -1;
  }

  /** Tears out flag `id`, standing at (`x`, `y`, `z`) with `scale` and `heading`. */
  public start(id: number, x: number, y: number, z: number, scale: number, heading: number): void {
    const slot = this.freeSlot();
    if (slot === -1) return;
    const random = this._random;
    const tornado = this._tornado;
    this._id[slot] = id;
    this._phase[slot] = CARRIED;
    this._time[slot] = 0;
    this._duration[slot] = random.range(CARRY_TIME[0], CARRY_TIME[1]);
    this._angle[slot] = Math.atan2(z - tornado.z, x - tornado.x);
    this._radius[slot] = Math.hypot(x - tornado.x, z - tornado.z);
    this._height[slot] = y - terrainHeight(tornado.x, tornado.z);
    this._targetHeight[slot] = random.range(CARRY_HEIGHT[0], CARRY_HEIGHT[1]);
    this._pitch[slot] = 0;
    this._yaw[slot] = heading;
    this._roll[slot] = 0;
    this._pitchRate[slot] = random.range(-TUMBLE, TUMBLE);
    this._yawRate[slot] = random.range(-TUMBLE, TUMBLE);
    this._rollRate[slot] = random.range(-TUMBLE, TUMBLE);
    this._scale[slot] = scale;
  }

  /** Moves the uprooted flags for `dt` seconds and writes their matrices. */
  public update(dt: number): void {
    for (let slot = 0; slot < SLOTS; slot++) {
      if (this._id[slot] === -1) continue;
      this._time[slot] += dt;
      if (this._phase[slot] === CARRIED) this.carry(slot, dt);
      else this.fall(slot, dt);
    }
  }

  private freeSlot(): number {
    for (let slot = 0; slot < SLOTS; slot++) if (this._id[slot] === -1) return slot;
    return -1;
  }

  /** Around the tornado, climbing and drawn toward its funnel; thrown out when its time is up. */
  private carry(slot: number, dt: number): void {
    const tornado = this._tornado;
    const size = tornado.size;
    const blend = 1 - Math.exp(-CARRY_RATE * dt);
    const share = this._targetHeight[slot];
    const height = this._height[slot] + (share * FUNNEL_HEIGHT * size - this._height[slot]) * blend;
    const radius = this._radius[slot] + ((CARRY_RADIUS[0] + CARRY_RADIUS[1] * share) * size - this._radius[slot]) * blend;
    const turn = Math.min(CARRY_SPEED * tornado.spin / radius, MAX_TURN);
    const angle = this._angle[slot] + turn * dt;
    this._height[slot] = height;
    this._radius[slot] = radius;
    this._angle[slot] = angle;
    const cos = Math.cos(angle);
    const sin = Math.sin(angle);
    this._x[slot] = tornado.x + radius * cos;
    this._y[slot] = terrainHeight(tornado.x, tornado.z) + height;
    this._z[slot] = tornado.z + radius * sin;
    this.tumble(slot, dt);
    this.write(slot, this._scale[slot]);
    if (this._time[slot] < this._duration[slot]) return;

    const speed = turn * radius;
    this._vx[slot] = -sin * speed + cos * THROW_OUT + tornado.vx;
    this._vy[slot] = THROW_UP;
    this._vz[slot] = cos * speed + sin * THROW_OUT + tornado.vz;
    this.enter(slot, THROWN);
  }

  /** Thrown: falls under gravity and drag, tumbling, until it hits the ground and lies there for good. */
  private fall(slot: number, dt: number): void {
    const drag = Math.exp(-DRAG * dt);
    this._vy[slot] -= GRAVITY * dt;
    this._vx[slot] *= drag;
    this._vy[slot] *= drag;
    this._vz[slot] *= drag;
    const x = this._x[slot] + this._vx[slot] * dt;
    const z = this._z[slot] + this._vz[slot] * dt;
    const y = this._y[slot] + this._vy[slot] * dt;
    this._x[slot] = x;
    this._z[slot] = z;
    const ground = terrainHeight(x, z) + LIE_LIFT * this._scale[slot];
    const landed = y <= ground && this._vy[slot] < 0;
    if (!landed) {
      this.tumble(slot, dt);
      this._y[slot] = y;
      this.write(slot, this._scale[slot]);
      return;
    }
    // Flat on the ground: the flag plane (local x and y) turns horizontal, its heading wherever it fell.
    this._y[slot] = ground;
    this._pitch[slot] = -Math.PI / 2;
    this._roll[slot] = 0;
    this.write(slot, this._scale[slot]);
    const id = this._id[slot];
    this._id[slot] = -1;
    this._onLanded(id, x, ground, z);
  }

  private enter(slot: number, phase: number): void {
    this._phase[slot] = phase;
    this._time[slot] = 0;
  }

  private tumble(slot: number, dt: number): void {
    this._pitch[slot] += this._pitchRate[slot] * dt;
    this._yaw[slot] += this._yawRate[slot] * dt;
    this._roll[slot] += this._rollRate[slot] * dt;
  }

  private write(slot: number, scale: number): void {
    _position.set(this._x[slot], this._y[slot], this._z[slot]);
    _quaternion.setFromEuler(_rotation.set(this._pitch[slot], this._yaw[slot], this._roll[slot]));
    _scale.set(scale, scale, scale);
    const mesh = this._mesh;
    const id = this._id[slot];
    mesh.setMatrixAt(id, _matrix.compose(_position, _quaternion, _scale));
    // A flag in flight moves every frame: its BVH leaf follows it when the mesh does not update leaves on its own.
    const bvh = mesh.bvh;
    if (bvh !== null && !mesh.autoUpdateBVH) bvh.move(id);
  }
}
