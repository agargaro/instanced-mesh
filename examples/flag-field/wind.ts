import { AdditiveBlending, BufferGeometry, Color, Euler, Float32BufferAttribute, Matrix4, MeshBasicMaterial, Quaternion, Vector3 } from 'three';
import { InstancedMesh2 } from '../../src/index.js';
import { Random } from '../shared/random.js';
import { CALM_WIND, GUST_WIND } from './cloth.js';
import type { FlagField } from './field.js';
import type { Gust } from './gusts.js';
import { terrainHeight } from './terrain.js';

/** Half the side of the box around the camera target where the trails blow, and their lowest and highest height above the ground (m). */
const RANGE = 40;
const LOW = 0.8;
const HIGH = 6;
/** Seconds a trail lives, and its length per m/s of wind: about 1.3 m in the calm, 5 m in a gust. */
const LIFE = [1.6, 3.2];
const LENGTH_PER_SPEED = 0.6;
/** Shares of its life over which a trail draws its tail out behind its head, and over which it fades at the end. */
const DRAW = 0.35;
const FADE = 0.35;
/** Brightness of a trail (additive blending) in the calm and in a gust, and its tint. */
const CALM_GLOW = 0.08;
const GUST_GLOW = 0.6;
const TINT = new Color(0.9, 0.96, 1);
/** Distances from the camera (m) over which a trail fades in, so the nearest ones do not fill the view. */
const NEAR_FADE = [4, 18];
/** Share of the trails born inside a gust when one crosses the box, so the gusts show as streams of wind. */
const IN_GUST = 0.65;
/** How far the trails sway across the wind (rad), how high they bob (m), and how fast they twist around their length (rad/s). */
const SWAY = 0.12;
const BOB = 0.5;
const TWIST = 1.5;
/** Segments and sides of the trail tube. */
const SEGMENTS = 24;
const SIDES = 4;
/** Triangles of one trail. */
export const TRAIL_TRIANGLES = SEGMENTS * SIDES * 2;

const _matrix = new Matrix4();
const _position = new Vector3();
const _rotation = new Euler(0, 0, 0, 'YXZ');
const _quaternion = new Quaternion();
const _scale = new Vector3();
const _color = new Color();

/**
 * Wind trails carried by the wind of the field near the camera target: thin wavy lines whose tail draws out behind the head and
 * then fades, twisting, bobbing and breathing as they go; short and faint in the calm, long and bright in a gust, where most of them
 * are born, so the gusts that lift the flags can be seen coming. One instanced mesh without per-instance culling, its matrices and
 * colors written every frame.
 */
export class WindTrails {
  public readonly mesh: InstancedMesh2;
  public readonly count: number;

  private readonly _field: FlagField;
  private readonly _random = new Random(11);
  private readonly _x: Float32Array;
  private readonly _height: Float32Array;
  private readonly _z: Float32Array;
  private readonly _age: Float32Array;
  private readonly _life: Float32Array;
  private readonly _phase: Float32Array;
  private readonly _roll: Float32Array;
  private readonly _twist: Float32Array;
  private readonly _near: Gust[] = [];
  private _time = 0;

  public constructor(field: FlagField, count: number) {
    this._field = field;
    this.count = count;
    this._x = new Float32Array(count);
    this._height = new Float32Array(count);
    this._z = new Float32Array(count);
    this._age = new Float32Array(count);
    this._life = new Float32Array(count);
    this._phase = new Float32Array(count);
    this._roll = new Float32Array(count);
    this._twist = new Float32Array(count);
    const material = new MeshBasicMaterial({ vertexColors: true, transparent: true, depthWrite: false, blending: AdditiveBlending });
    this.mesh = new InstancedMesh2(createTrailGeometry(), material, { capacity: count });
    this.mesh.perObjectFrustumCulled = false;
    this.mesh.frustumCulled = false;
    this.mesh.addInstances(count, () => undefined);
  }

  /**
   * Moves the trails with the wind for `dt` seconds; those that die or leave the box around (`centerX`, `centerZ`) are born again
   * in it. Trails near `camera` fade out.
   */
  public update(dt: number, centerX: number, centerZ: number, camera: Vector3): void {
    this._time += dt;
    this.findNearGusts(centerX, centerZ);
    for (let i = 0; i < this.count; i++) {
      if (this._age[i] + dt >= this._life[i] || Math.abs(this._x[i] - centerX) > RANGE || Math.abs(this._z[i] - centerZ) > RANGE) {
        this.spawn(i, centerX, centerZ);
      } else {
        this._age[i] += dt;
      }
      this.place(i, dt, camera);
    }
  }

  /** Moves trail `i` with the wind and writes its matrix and color. */
  private place(i: number, dt: number, camera: Vector3): void {
    const age = this._age[i];
    const phase = this._phase[i];
    const speed = this._field.windAt(this._x[i], this._z[i]) * (0.9 + 0.2 * Math.sin(age * 3 + phase));
    const yaw = SWAY * Math.sin(this._time * 0.8 + phase + this._x[i] * 0.02);
    this._x[i] += speed * Math.cos(yaw) * dt;
    this._z[i] -= speed * Math.sin(yaw) * dt;

    const t = age / this._life[i];
    const draw = Math.min(t / DRAW, 1);
    const fade = Math.min((1 - t) / FADE, 1);
    const gust = (speed - CALM_WIND) / (GUST_WIND - CALM_WIND);
    _position.set(this._x[i], terrainHeight(this._x[i], this._z[i]) + this._height[i] + BOB * Math.sin(age * 1.3 + phase), this._z[i]);
    const near = Math.min(Math.max((_position.distanceTo(camera) - NEAR_FADE[0]) / (NEAR_FADE[1] - NEAR_FADE[0]), 0), 1);
    const breath = 0.8 + 0.4 * Math.sin(age * 2.2 + phase);
    _quaternion.setFromEuler(_rotation.set(this._roll[i] + this._twist[i] * age, yaw, 0));
    _scale.set(speed * LENGTH_PER_SPEED * Math.max(draw * (2 - draw), 0.02), breath, breath);
    this.mesh.setMatrixAt(i, _matrix.compose(_position, _quaternion, _scale));
    const glow = (CALM_GLOW + (GUST_GLOW - CALM_GLOW) * Math.max(gust, 0)) * fade * fade * near * near;
    this.mesh.setColorAt(i, _color.copy(TINT).multiplyScalar(glow));
  }

  /** Active gusts that reach the box around (`x`, `z`). */
  private findNearGusts(x: number, z: number): void {
    const gusts = this._field.gusts;
    const near = this._near;
    near.length = 0;
    for (let g = 0; g < gusts.length; g++) {
      const gust = gusts[g];
      const reach = RANGE + Math.max(gust.length, gust.width);
      if (gust.active && gust.strength > 0.2 && Math.abs(gust.x - x) < reach && Math.abs(gust.z - z) < reach) near.push(gust);
    }
  }

  /** A new trail in the box around (`x`, `z`): inside a gust that crosses it, most of the time, or anywhere in it. */
  private spawn(i: number, x: number, z: number): void {
    const random = this._random;
    this._x[i] = x + random.range(-RANGE, RANGE);
    this._z[i] = z + random.range(-RANGE, RANGE);
    if (this._near.length > 0 && random.next() < IN_GUST) {
      const gust = this._near[Math.floor(random.next() * this._near.length)];
      const angle = random.range(0, Math.PI * 2);
      const radius = Math.sqrt(random.next() * gust.strength);
      const u = Math.cos(angle) * radius * gust.length;
      const v = Math.sin(angle) * radius * gust.width;
      const gustX = gust.x + u * gust.cos - v * gust.sin;
      const gustZ = gust.z + u * gust.sin + v * gust.cos;
      if (Math.abs(gustX - x) < RANGE && Math.abs(gustZ - z) < RANGE) {
        this._x[i] = gustX;
        this._z[i] = gustZ;
      }
    }
    this._height[i] = LOW + (HIGH - LOW) * Math.pow(random.next(), 1.3);
    this._life[i] = random.range(LIFE[0], LIFE[1]);
    this._phase[i] = random.range(0, Math.PI * 2);
    this._roll[i] = random.range(0, Math.PI * 2);
    this._twist[i] = random.range(-TWIST, TWIST);
    this._age[i] = 0;
  }
}

/**
 * A thin tube 1 m long from its tail (x = -1) to its head (x = 0) that waves a little and tapers at both ends; its vertex colors
 * fade from the head to the tail, which additive blending turns into transparency.
 */
function createTrailGeometry(): BufferGeometry {
  const positions: number[] = [];
  const colors: number[] = [];
  const index: number[] = [];
  for (let s = 0; s <= SEGMENTS; s++) {
    const t = s / SEGMENTS;
    const y = 0.04 * Math.sin(Math.PI * 2.5 * t);
    const z = 0.12 * Math.sin(Math.PI * 1.5 * t + 0.6);
    const radius = 0.045 * Math.pow(Math.sin(Math.PI * t), 0.8);
    const glow = Math.pow(Math.sin(Math.PI * t), 1.2) * (0.25 + 0.75 * t);
    for (let k = 0; k < SIDES; k++) {
      const angle = k / SIDES * Math.PI * 2;
      positions.push(t - 1, y + radius * Math.cos(angle), z + radius * Math.sin(angle));
      colors.push(glow, glow, glow);
    }
  }
  for (let s = 0; s < SEGMENTS; s++) {
    for (let k = 0; k < SIDES; k++) {
      const a = s * SIDES + k;
      const b = s * SIDES + (k + 1) % SIDES;
      index.push(a, a + SIDES, b, b, a + SIDES, b + SIDES);
    }
  }
  const geometry = new BufferGeometry();
  geometry.setAttribute('position', new Float32BufferAttribute(positions, 3));
  geometry.setAttribute('color', new Float32BufferAttribute(colors, 3));
  geometry.setIndex(index);
  geometry.computeBoundingSphere();
  return geometry;
}
