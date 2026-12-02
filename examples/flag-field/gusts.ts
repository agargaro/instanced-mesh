import type { CameraFocus } from '../shared/cinematic-camera.js';
import { Random } from '../shared/random.js';

/** Half extents of a gust along and across the wind (m), its speed (m/s) and how long it blows (s). */
const LENGTH = [14, 24];
const WIDTH = [28, 60];
const SPEED = [7, 11];
const LIFE = [16, 30];
/** A gust started by a click: smaller and shorter. */
const CLICK_LENGTH = [9, 13];
const CLICK_WIDTH = [14, 22];
const CLICK_LIFE = [6, 8];
/** Shares of its life over which a gust grows at the start and fades at the end. */
const GROW = 0.15;
const FADE = 0.3;
/** Gusts that blow at once on their own, slots in all (the others are for clicks), and mean seconds between two new ones. */
const AUTOMATIC = 5;
const SLOTS = 8;
const INTERVAL = 6;
/** Share of new gusts that start upwind of the view, and how far from it (m). */
const NEAR_VIEW = 0.6;
const VIEW_RANGE = 90;
/** Largest drift of a gust off the wind direction (rad), and how fast its heading wanders (rad/s). */
const DRIFT = 0.25;
const WANDER = 0.35;

/** A patch of strong wind: an ellipse with half extents `length` and `width` along and across its heading. */
export interface Gust {
  active: boolean;
  clicked: boolean;
  x: number;
  z: number;
  length: number;
  width: number;
  speed: number;
  heading: number;
  /** Cosine and sine of the heading, updated with it: the coverage tests of every flag read them. */
  cos: number;
  sin: number;
  /** Phase of the wandering heading. */
  phase: number;
  age: number;
  life: number;
  /** 0 when it starts and ends, 1 in between: scales its extent and its wind. */
  strength: number;
}

/**
 * The gusts over a square field of side `size` centered at the origin: each one grows, drifts downwind (+x) at its own speed with a
 * wandering heading, and fades out. New ones start mostly upwind of the view, so the camera sees them come.
 */
export class Gusts {
  public readonly list: Gust[] = [];
  /** Center of the gust the camera follows. */
  public readonly focus: CameraFocus = { x: 0, z: 0 };

  private readonly _half: number;
  private readonly _random = new Random(5);
  private _time = 0;
  private _next = 0;
  private _followed = -1;

  public constructor(size: number) {
    this._half = size / 2;
    for (let i = 0; i < SLOTS; i++) {
      this.list.push({ active: false, clicked: false, x: 0, z: 0, length: 0, width: 0, speed: 0, heading: 0, cos: 1, sin: 0, phase: 0, age: 0, life: 0, strength: 0 });
    }
    // Gusts already blowing at the start: one just upwind of the first view, two elsewhere.
    const half = this._half;
    this.start(this.list[0], -35, -2, false).age = this.list[0].life * GROW;
    this.start(this.list[1], this._random.range(-half, half), this._random.range(-half, half), false).age = this.list[1].life * 0.4;
    this.start(this.list[2], this._random.range(-half, half), this._random.range(-half, half), false).age = this.list[2].life * 0.6;
  }

  /** Ages and moves the gusts by `dt` seconds and starts new ones, near the view centered at (`viewX`, `viewZ`) most of the time. */
  public update(dt: number, viewX: number, viewZ: number): void {
    this._time += dt;
    let automatic = 0;
    for (let g = 0; g < SLOTS; g++) {
      const gust = this.list[g];
      if (!gust.active) continue;
      if (this.move(gust, dt) && !gust.clicked) automatic++;
    }
    if (this._time >= this._next && automatic < AUTOMATIC) {
      this._next = this._time + INTERVAL * this._random.range(0.6, 1.4);
      const slot = this.freeSlot();
      if (slot !== null) this.startNew(slot, viewX, viewZ);
    }
    this.follow();
  }

  /** Starts a small gust at (`x`, `z`), in a free slot or in place of the weakest gust. */
  public add(x: number, z: number): void {
    let slot = this.freeSlot();
    if (slot === null) {
      slot = this.list[0];
      for (let g = 1; g < SLOTS; g++) if (this.list[g].strength < slot.strength) slot = this.list[g];
    }
    this.start(slot, x, z, true);
  }

  /** How much the gusts cover (`x`, `z`): above 0 inside one, 1 well inside. */
  public cover(x: number, z: number): number {
    let cover = 0;
    for (let g = 0; g < SLOTS; g++) {
      const gust = this.list[g];
      if (!gust.active) continue;
      const dx = x - gust.x;
      const dz = z - gust.z;
      const u = (dx * gust.cos + dz * gust.sin) / gust.length;
      const v = (dz * gust.cos - dx * gust.sin) / gust.width;
      cover = Math.max(cover, Math.min((gust.strength - u * u - v * v) * 3, 1));
    }
    return cover;
  }

  /** Ages and moves `gust`; false once it has blown out or left the field. */
  private move(gust: Gust, dt: number): boolean {
    gust.age += dt;
    gust.heading = DRIFT * Math.sin(gust.phase + gust.age * WANDER);
    gust.cos = Math.cos(gust.heading);
    gust.sin = Math.sin(gust.heading);
    gust.x += gust.speed * gust.cos * dt;
    gust.z += gust.speed * gust.sin * dt;
    const t = gust.age / gust.life;
    const grow = Math.min(t / GROW, 1);
    const fade = Math.min((1 - t) / FADE, 1);
    gust.strength = Math.max(grow * grow * (3 - 2 * grow) * fade * fade * (3 - 2 * fade), 0);
    const margin = this._half + gust.width;
    gust.active = gust.age < gust.life && Math.abs(gust.x) <= margin && Math.abs(gust.z) <= margin;
    return gust.active;
  }

  private freeSlot(): Gust | null {
    for (let g = 0; g < SLOTS; g++) if (!this.list[g].active) return this.list[g];
    return null;
  }

  /** A new gust upwind of the view, or anywhere on the field. */
  private startNew(gust: Gust, viewX: number, viewZ: number): void {
    const random = this._random;
    const half = this._half;
    let x = random.range(-half, half);
    let z = random.range(-half, half);
    if (random.next() < NEAR_VIEW) {
      x = Math.min(Math.max(viewX - random.range(20, VIEW_RANGE), -half), half);
      z = Math.min(Math.max(viewZ + random.range(-VIEW_RANGE, VIEW_RANGE) * 0.5, -half), half);
    }
    this.start(gust, x, z, false);
  }

  private start(gust: Gust, x: number, z: number, clicked: boolean): Gust {
    const random = this._random;
    gust.active = true;
    gust.clicked = clicked;
    gust.x = x;
    gust.z = z;
    gust.length = clicked ? random.range(CLICK_LENGTH[0], CLICK_LENGTH[1]) : random.range(LENGTH[0], LENGTH[1]);
    gust.width = clicked ? random.range(CLICK_WIDTH[0], CLICK_WIDTH[1]) : random.range(WIDTH[0], WIDTH[1]);
    gust.speed = random.range(SPEED[0], SPEED[1]);
    gust.phase = random.range(0, Math.PI * 2);
    gust.heading = DRIFT * Math.sin(gust.phase);
    gust.cos = Math.cos(gust.heading);
    gust.sin = Math.sin(gust.heading);
    gust.age = 0;
    gust.life = clicked ? random.range(CLICK_LIFE[0], CLICK_LIFE[1]) : random.range(LIFE[0], LIFE[1]);
    gust.strength = 0;
    return gust;
  }

  /** Keeps following one gust while it blows, then the strongest one nearest to the focus. */
  private follow(): void {
    const list = this.list;
    let followed = this._followed;
    if (followed === -1 || !list[followed].active || list[followed].strength < 0.5) {
      followed = -1;
      let best = Infinity;
      for (let g = 0; g < SLOTS; g++) {
        const gust = list[g];
        if (!gust.active || gust.strength < 0.5) continue;
        const distance = Math.hypot(gust.x - this.focus.x, gust.z - this.focus.z);
        if (distance < best) {
          best = distance;
          followed = g;
        }
      }
      this._followed = followed;
    }
    if (followed === -1) return;
    const limit = this._half * 0.8;
    this.focus.x = Math.min(Math.max(list[followed].x, -limit), limit);
    this.focus.z = Math.min(Math.max(list[followed].z, -limit), limit);
  }
}
