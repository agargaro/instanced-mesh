/** Radius of the wind of the tornado over the flags (m). */
const REACH = 45;
/** Share of the wind that blows into the tornado instead of around it. */
const INFLOW = 0.35;
/**
 * How fast the tornado closes on the point it heads for (1/s), and its top speed (m/s): quick while the pointer steers it, slow while
 * it wanders.
 */
const STEER_FOLLOW = 6;
const STEER_SPEED = 45;
const WANDER_FOLLOW = 2.5;
const WANDER_SPEED = 16;
/** Size of the loop the tornado wanders around the view when nothing steers it (m), and the periods of its two axes (s). */
const WANDER = 16;
const WANDER_PERIODS = [41, 29];

/**
 * A tornado over a square field of side `size` centered at the origin. The pointer steers it ({@link steer}); otherwise it wanders
 * around the view. Around it the wind circles counterclockwise, seen from above, and blows a little inward.
 */
export class Tornado {
  public x: number;
  public z: number;
  /** Velocity (m/s), which leans the funnel. */
  public vx = 0;
  public vz = 0;
  /**
   * Scale of the funnel and of the debris, relative to the sizes they are modeled at; speed of their spin and of the climb of the
   * dust, relative to the speeds they are modeled at.
   */
  public readonly size = 5;
  public readonly spin = 5;
  public readonly climb = 2;

  private readonly _half: number;
  private _targetX: number;
  private _targetZ: number;
  /** Seconds the last steer still holds: `Infinity` while a mouse hovers the field, 0 when the tornado wanders. */
  private _hold = 0;
  private _time = 0;

  public constructor(size: number, x: number, z: number) {
    this._half = size / 2;
    this.x = x;
    this.z = z;
    this._targetX = x;
    this._targetZ = z;
  }

  /** Radius of the wind over the flags (m). */
  public get reach(): number {
    return REACH;
  }

  /** Heads for (`x`, `z`) and keeps the point for `hold` seconds, `Infinity` until {@link release}. */
  public steer(x: number, z: number, hold: number): void {
    this._targetX = x;
    this._targetZ = z;
    this._hold = hold;
  }

  /** Lets the tornado wander again. */
  public release(): void {
    this._hold = 0;
  }

  /**
   * Moves the tornado for `dt` seconds, wandering around the view centered at (`viewX`, `viewZ`) when nothing steers it.
   */
  public update(dt: number, viewX: number, viewZ: number): void {
    this._time += dt;
    this._hold -= dt;
    const steered = this._hold > 0;
    if (!steered) {
      this._targetX = viewX + WANDER * Math.sin(this._time * 2 * Math.PI / WANDER_PERIODS[0]);
      this._targetZ = viewZ + WANDER * Math.sin(this._time * 2 * Math.PI / WANDER_PERIODS[1] + 1);
    }
    const follow = steered ? STEER_FOLLOW : WANDER_FOLLOW;
    const top = steered ? STEER_SPEED : WANDER_SPEED;
    let vx = (this._targetX - this.x) * follow;
    let vz = (this._targetZ - this.z) * follow;
    const speed = Math.hypot(vx, vz);
    if (speed > top) {
      vx *= top / speed;
      vz *= top / speed;
    }
    const half = this._half;
    this.x = Math.min(Math.max(this.x + vx * dt, -half), half);
    this.z = Math.min(Math.max(this.z + vz * dt, -half), half);
    this.vx = vx;
    this.vz = vz;
  }

  /** Whether the wind of the tornado reaches (`x`, `z`). */
  public reaches(x: number, z: number): boolean {
    const dx = x - this.x;
    const dz = z - this.z;
    const reach = this.reach;
    return dx * dx + dz * dz < reach * reach;
  }

  /** Heading (rotation about +y, rad) that turns the +x axis of an object at (`x`, `z`) downwind. */
  public headingAt(x: number, z: number): number {
    const dx = x - this.x;
    const dz = z - this.z;
    return Math.atan2(-(dx - INFLOW * dz), -dz - INFLOW * dx);
  }
}
