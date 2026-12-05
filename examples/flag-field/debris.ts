import { BufferGeometry, Color, DoubleSide, Euler, Float32BufferAttribute, Matrix4, MeshLambertMaterial, Quaternion, Vector3 } from 'three';
import { InstancedMesh2 } from '../../src/index.js';
import { Random } from '../shared/random.js';
import { FUNNEL_HEIGHT } from './funnel.js';
import type { AxisOffset, TornadoFunnel } from './funnel.js';
import { terrainHeight } from './terrain.js';
import type { Tornado } from './tornado.js';

/** Highest share of the funnel a piece reaches, and the power that keeps most pieces low. */
const REACH = 0.85;
const LOW = 1.6;
/** Radius a piece starts from, relative to the funnel at the ground, and how fast it is drawn in as it climbs (1/m). */
const START_RADIUS = [1.5, 4];
const DRAW_IN = 0.6;
/** Speed of a piece around the funnel (m/s, times the spin of the tornado), its fastest turn (rad/s), its climb (m/s) and its tumble (rad/s). */
const SPIN = 10;
const MAX_TURN = 3.5;
const CLIMB = [1.5, 4];
const TUMBLE = 7;
/** Size of a piece (m), and the heights (m) over which it grows from the ground and shrinks at the top of its path. */
const SIZE = [0.08, 0.26];
const GROW = 0.4;
const SHRINK = 1.2;
/** Colors of the pieces: leaves, dry grass and clods of earth. */
const COLORS = [0x5d7a2f, 0x7f9a3c, 0xa58f4a, 0xc2a35f, 0x6b4f32, 0x4a3a28].map((hex) => new Color(hex));
/** Triangles of one piece. */
export const DEBRIS_TRIANGLES = 2;

const _matrix = new Matrix4();
const _position = new Vector3();
const _rotation = new Euler();
const _quaternion = new Quaternion();
const _scale = new Vector3();
const _axis: AxisOffset = { x: 0, z: 0 };

/**
 * Leaves, grass and clods caught by the tornado, scaled by its size and quickened by its spin: drawn in from around its base, they spiral up the funnel while tumbling and drop
 * out at the top of their path, most of them low. One `InstancedMesh2` of small lit leaf shapes without per-instance culling, its
 * matrices written every frame and its colors when a piece starts again.
 */
export class TornadoDebris {
  public readonly mesh: InstancedMesh2;
  public readonly count: number;

  private readonly _tornado: Tornado;
  private readonly _funnel: TornadoFunnel;
  private readonly _random = new Random(23);
  private readonly _angle: Float32Array;
  private readonly _height: Float32Array;
  private readonly _top: Float32Array;
  private readonly _start: Float32Array;
  private readonly _climb: Float32Array;
  private readonly _size: Float32Array;
  private readonly _tumbleX: Float32Array;
  private readonly _tumbleY: Float32Array;
  private readonly _phase: Float32Array;
  private readonly _age: Float32Array;

  public constructor(tornado: Tornado, funnel: TornadoFunnel, count: number) {
    this._tornado = tornado;
    this._funnel = funnel;
    this.count = count;
    this._angle = new Float32Array(count);
    this._height = new Float32Array(count);
    this._top = new Float32Array(count);
    this._start = new Float32Array(count);
    this._climb = new Float32Array(count);
    this._size = new Float32Array(count);
    this._tumbleX = new Float32Array(count);
    this._tumbleY = new Float32Array(count);
    this._phase = new Float32Array(count);
    this._age = new Float32Array(count);
    this.mesh = new InstancedMesh2(createLeafGeometry(), new MeshLambertMaterial({ side: DoubleSide }), { capacity: count });
    this.mesh.perObjectFrustumCulled = false;
    this.mesh.frustumCulled = false;
    this.mesh.addInstances(count, () => undefined);
    for (let i = 0; i < count; i++) {
      this.spawn(i);
      this._height[i] = this._random.range(0, this._top[i]);
    }
  }

  /** Moves the pieces for `dt` seconds; those at the top of their path start again from the ground. */
  public update(dt: number): void {
    for (let i = 0; i < this.count; i++) {
      this._height[i] += this._climb[i] * this._tornado.climb * dt;
      if (this._height[i] >= this._top[i]) this.spawn(i);
      this._age[i] += dt;
      this.place(i, dt);
    }
  }

  /** Moves piece `i` around the funnel and writes its matrix. */
  private place(i: number, dt: number): void {
    const tornado = this._tornado;
    const funnel = this._funnel;
    const height = this._height[i];
    const u = height / FUNNEL_HEIGHT;
    const drawnIn = 1 + (this._start[i] - 1) * Math.exp(-DRAW_IN * height);
    const radius = funnel.radiusAt(u) * drawnIn;
    // Heights and radii are those of the funnel as modeled, scaled by the size of the tornado.
    const scale = tornado.size;
    const angle = this._angle[i] + Math.min(SPIN * tornado.spin / (radius * scale), MAX_TURN) * dt;
    this._angle[i] = angle;
    funnel.axisAt(u, _axis);
    const x = tornado.x + (_axis.x + radius * Math.cos(angle)) * scale;
    const z = tornado.z + (_axis.z + radius * Math.sin(angle)) * scale;
    // The funnel stands on the ground under the tornado; a low piece farther out stays above the ground under it.
    const base = terrainHeight(tornado.x, tornado.z);
    _position.set(x, base + height * scale + Math.max(terrainHeight(x, z) - base, 0) * (1 - u), z);

    const age = this._age[i];
    const phase = this._phase[i];
    _quaternion.setFromEuler(_rotation.set(phase + this._tumbleX[i] * age, phase * 2 + this._tumbleY[i] * age, phase * 3));
    const size = this._size[i] * Math.sqrt(scale) * Math.min(height / GROW, (this._top[i] - height) / SHRINK, 1);
    _scale.set(size, size, size);
    this.mesh.setMatrixAt(i, _matrix.compose(_position, _quaternion, _scale));
  }

  /** Piece `i` starts again on the ground around the tornado. */
  private spawn(i: number): void {
    const random = this._random;
    this._angle[i] = random.range(0, Math.PI * 2);
    this._height[i] = 0;
    this._top[i] = 0.6 + (REACH * FUNNEL_HEIGHT - 0.6) * Math.pow(random.next(), LOW);
    this._start[i] = random.range(START_RADIUS[0], START_RADIUS[1]);
    this._climb[i] = random.range(CLIMB[0], CLIMB[1]);
    this._size[i] = random.range(SIZE[0], SIZE[1]);
    this._tumbleX[i] = random.range(-TUMBLE, TUMBLE);
    this._tumbleY[i] = random.range(-TUMBLE, TUMBLE);
    this._phase[i] = random.range(0, Math.PI * 2);
    this._age[i] = 0;
    this.mesh.setColorAt(i, COLORS[Math.floor(random.next() * COLORS.length)]);
  }
}

/** A leaf 1 m long: a rhombus of two triangles, slightly folded along its middle. */
function createLeafGeometry(): BufferGeometry {
  const geometry = new BufferGeometry();
  geometry.setAttribute('position', new Float32BufferAttribute([-0.5, 0, 0, 0, 0.08, 0.2, 0, 0.08, -0.2, 0.5, 0, 0], 3));
  geometry.setIndex([0, 1, 3, 0, 3, 2]);
  geometry.computeVertexNormals();
  return geometry;
}
