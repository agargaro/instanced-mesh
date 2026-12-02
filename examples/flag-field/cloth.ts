/**
 * A flag simulated once, at load: a Verlet cloth pinned along its hoist, pushed by the wind on each triangle and recorded at a
 * fixed rate into clips that a vertex animation texture plays back. Coordinates are local to the flag: the top of the hoist is the
 * origin, the flag extends along +x and hangs along -y, and the wind blows along +x.
 */

/** Simulation steps per second and recorded frames per second: five steps per frame. */
const STEPS_PER_SECOND = 125;
export const FRAMES_PER_SECOND = 25;
const STEPS_PER_FRAME = STEPS_PER_SECOND / FRAMES_PER_SECOND;
const DT = 1 / STEPS_PER_SECOND;
/** Constraint passes per step; more passes make the cloth less stretchy. */
const ITERATIONS = 8;
/** Velocity kept per step: lets the flutter die out when the wind drops. */
const DAMPING = 0.998;
const GRAVITY = -9.81;
/** Fabric density (kg/m²) and air pressure factor: the force on a triangle is `PRESSURE · area · (n · v)|n · v|` along its normal. */
const DENSITY = 0.15;
const PRESSURE = 0.6;
/**
 * Thickness of the cloth (m): nodes that are not neighbors on the grid keep this far apart, so folds do not pass through each other;
 * the size of the hash table that finds close nodes.
 */
const THICKNESS = 0.03;
const HASH_SIZE = 2048;
/** Seconds of calm simulated before recording, so the flag starts from a settled shape. */
const WARM_UP = 3;
/** Mean wind speed of the calm and of a gust, in m/s. */
export const CALM_WIND = 2.2;
export const GUST_WIND = 9;
/** Seconds over which the start of a loop blends into its continuation after the loop point. */
const LOOP_BLEND = 0.6;

/** What the wind does during a clip: its mean speed at the start and at the end, in m/s. */
interface WindPhase {
  name: string;
  /** Mean wind speed at the start and at the end of the clip; a loop keeps the start speed. */
  from: number;
  to: number;
  /** A loop clip closes on its first frame and is between `minDuration` and `maxDuration` seconds long; another clip is played once. */
  loop: boolean;
  minDuration: number;
  maxDuration: number;
}

/** Calm and gust loops, with the transitions between them simulated too: the flag lifts and falls back as it would. */
const PHASES: readonly WindPhase[] = [
  { name: 'calm', from: CALM_WIND, to: CALM_WIND, loop: true, minDuration: 2.6, maxDuration: 3.2 },
  { name: 'rise', from: CALM_WIND, to: GUST_WIND, loop: false, minDuration: 1, maxDuration: 1 },
  { name: 'gust', from: GUST_WIND, to: GUST_WIND, loop: true, minDuration: 2.2, maxDuration: 2.8 },
  { name: 'fall', from: GUST_WIND, to: CALM_WIND, loop: false, minDuration: 2.5, maxDuration: 2.5 }
];

export interface ClothClip {
  name: string;
  /** First recorded frame of the clip and its number of recorded frames; a loop replays its first frame after the last one. */
  firstFrame: number;
  frameCount: number;
  loop: boolean;
}

/** Recorded frames of a flag of `columns` × `rows` nodes: node positions and normals, three values per node per frame. */
export interface FlagFrames {
  columns: number;
  rows: number;
  width: number;
  height: number;
  frameCount: number;
  positions: Float32Array;
  normals: Float32Array;
  clips: ClothClip[];
  /** Milliseconds the simulation took. */
  time: number;
}

/** Positions and previous positions of every node: the whole state of a Verlet cloth. */
interface ClothState {
  positions: Float64Array;
  previous: Float64Array;
}

class Cloth {
  public readonly positions: Float64Array;
  public previous: Float64Array;
  private readonly _forces: Float64Array;
  private readonly _columns: number;
  private readonly _rows: number;
  private readonly _spacing: number;
  private readonly _mass: number;
  /** Pairs of node indices and their rest lengths: structure, shear and bending. */
  private readonly _pairs: Int32Array;
  private readonly _lengths: Float64Array;
  private readonly _triangles: Int32Array;
  /** Radius of the pole, whose axis is at x = -radius: the cloth stays outside it. */
  private readonly _poleRadius: number;
  /** Spatial hash of the nodes: first entry of each cell, nodes sorted by cell, and the cell of each node. */
  private readonly _cellStart = new Int32Array(HASH_SIZE + 1);
  private readonly _cellEntries: Int32Array;
  private readonly _cellOf: Int32Array;

  public constructor(columns: number, rows: number, width: number, height: number, poleRadius: number) {
    const count = columns * rows;
    this._columns = columns;
    this._rows = rows;
    this._spacing = width / (columns - 1);
    this._mass = DENSITY * width * height / count;
    this.positions = new Float64Array(count * 3);
    this.previous = new Float64Array(count * 3);
    this._forces = new Float64Array(count * 3);
    this._poleRadius = poleRadius;
    this._cellEntries = new Int32Array(count);
    this._cellOf = new Int32Array(count);
    const dy = height / (rows - 1);
    for (let j = 0; j < rows; j++) {
      for (let i = 0; i < columns; i++) {
        const k = (j * columns + i) * 3;
        this.positions[k] = i * this._spacing;
        this.positions[k + 1] = -j * dy;
      }
    }
    this.previous.set(this.positions);
    const pairs: number[] = [];
    const offsets = [[1, 0], [0, 1], [1, 1], [-1, 1], [2, 0], [0, 2]];
    for (let j = 0; j < rows; j++) {
      for (let i = 0; i < columns; i++) {
        for (let o = 0; o < offsets.length; o++) {
          const i2 = i + offsets[o][0];
          const j2 = j + offsets[o][1];
          if (i2 >= 0 && i2 < columns && j2 < rows) pairs.push(j * columns + i, j2 * columns + i2);
        }
      }
    }
    this._pairs = new Int32Array(pairs);
    this._lengths = new Float64Array(pairs.length / 2);
    for (let c = 0; c < this._lengths.length; c++) this._lengths[c] = this.distance(this._pairs[c * 2], this._pairs[c * 2 + 1]);
    this._triangles = new Int32Array(gridIndex(columns, rows));
  }

  public save(): ClothState {
    return { positions: this.positions.slice(), previous: this.previous.slice() };
  }

  public load(state: ClothState): void {
    this.positions.set(state.positions);
    this.previous.set(state.previous);
  }

  /** Advances one step in a wind of velocity (`wx`, `wy`, `wz`). */
  public step(wx: number, wy: number, wz: number): void {
    this.applyWind(wx, wy, wz);
    this.integrate();
    for (let it = 0; it < ITERATIONS; it++) {
      this.solvePairs();
      this.solveTethers();
    }
    this.collide();
  }

  private distance(a: number, b: number): number {
    const p = this.positions;
    return Math.hypot(p[b * 3] - p[a * 3], p[b * 3 + 1] - p[a * 3 + 1], p[b * 3 + 2] - p[a * 3 + 2]);
  }

  /** Pressure of the wind relative to each triangle, split among its three nodes. */
  private applyWind(wx: number, wy: number, wz: number): void {
    const p = this.positions;
    const q = this.previous;
    const f = this._forces;
    const t = this._triangles;
    f.fill(0);
    for (let k = 0; k < t.length; k += 3) {
      const a = t[k] * 3;
      const b = t[k + 1] * 3;
      const c = t[k + 2] * 3;
      const ux = p[b] - p[a], uy = p[b + 1] - p[a + 1], uz = p[b + 2] - p[a + 2];
      const vx = p[c] - p[a], vy = p[c + 1] - p[a + 1], vz = p[c + 2] - p[a + 2];
      const nx = uy * vz - uz * vy, ny = uz * vx - ux * vz, nz = ux * vy - uy * vx;
      const length = Math.sqrt(nx * nx + ny * ny + nz * nz);
      if (length === 0) continue;
      const rx = wx - (p[a] - q[a] + p[b] - q[b] + p[c] - q[c]) / (3 * DT);
      const ry = wy - (p[a + 1] - q[a + 1] + p[b + 1] - q[b + 1] + p[c + 1] - q[c + 1]) / (3 * DT);
      const rz = wz - (p[a + 2] - q[a + 2] + p[b + 2] - q[b + 2] + p[c + 2] - q[c + 2]) / (3 * DT);
      const ex = nx / length, ey = ny / length, ez = nz / length;
      const normal = ex * rx + ey * ry + ez * rz;
      // length / 2 is the area; a third of the force goes to each node.
      const force = PRESSURE * normal * Math.abs(normal) * length / 6;
      for (let n = 0; n < 3; n++) {
        const o = t[k + n] * 3;
        f[o] += ex * force;
        f[o + 1] += ey * force;
        f[o + 2] += ez * force;
      }
    }
  }

  /** Verlet step of every free node; the hoist column stays on the pole. */
  private integrate(): void {
    const p = this.positions;
    const q = this.previous;
    const f = this._forces;
    const scale = DT * DT / this._mass;
    for (let n = 0, l = p.length / 3; n < l; n++) {
      if (n % this._columns === 0) continue;
      const k = n * 3;
      for (let a = 0; a < 3; a++) {
        const x = p[k + a];
        p[k + a] = x + (x - q[k + a]) * DAMPING + f[k + a] * scale + (a === 1 ? GRAVITY * DT * DT : 0);
        q[k + a] = x;
      }
    }
  }

  private solvePairs(): void {
    const p = this.positions;
    const pairs = this._pairs;
    const lengths = this._lengths;
    const columns = this._columns;
    for (let c = 0; c < lengths.length; c++) {
      const na = pairs[c * 2];
      const nb = pairs[c * 2 + 1];
      const fixedA = na % columns === 0;
      const fixedB = nb % columns === 0;
      if (fixedA && fixedB) continue;
      const a = na * 3;
      const b = nb * 3;
      const x = p[b] - p[a], y = p[b + 1] - p[a + 1], z = p[b + 2] - p[a + 2];
      const length = Math.sqrt(x * x + y * y + z * z);
      if (length === 0) continue;
      const correction = (length - lengths[c]) / length;
      const shareA = fixedA ? 0 : fixedB ? 1 : 0.5;
      const shareB = fixedB ? 0 : fixedA ? 1 : 0.5;
      p[a] += x * correction * shareA;
      p[a + 1] += y * correction * shareA;
      p[a + 2] += z * correction * shareA;
      p[b] -= x * correction * shareB;
      p[b + 1] -= y * correction * shareB;
      p[b + 2] -= z * correction * shareB;
    }
  }

  /**
   * Pushes apart nodes closer than the cloth thickness that are not neighbors on the grid (more than two steps apart), found through
   * a spatial hash of cells as wide as the thickness, and pushes the nodes out of the pole.
   */
  private collide(): void {
    const p = this.positions;
    const count = p.length / 3;
    const columns = this._columns;
    const start = this._cellStart;
    const entries = this._cellEntries;
    const cellOf = this._cellOf;
    start.fill(0);
    for (let n = 0; n < count; n++) {
      const cell = hashCell(Math.floor(p[n * 3] / THICKNESS), Math.floor(p[n * 3 + 1] / THICKNESS), Math.floor(p[n * 3 + 2] / THICKNESS));
      cellOf[n] = cell;
      start[cell]++;
    }
    for (let h = 1; h <= HASH_SIZE; h++) start[h] += start[h - 1];
    for (let n = 0; n < count; n++) entries[--start[cellOf[n]]] = n;

    for (let a = 0; a < count; a++) {
      const cx = Math.floor(p[a * 3] / THICKNESS);
      const cy = Math.floor(p[a * 3 + 1] / THICKNESS);
      const cz = Math.floor(p[a * 3 + 2] / THICKNESS);
      for (let dx = -1; dx <= 1; dx++) {
        for (let dy = -1; dy <= 1; dy++) {
          for (let dz = -1; dz <= 1; dz++) {
            const cell = hashCell(cx + dx, cy + dy, cz + dz);
            for (let k = start[cell], end = start[cell + 1]; k < end; k++) {
              const b = entries[k];
              if (b > a && !areGridNeighbors(a, b, columns)) this.separate(a, b);
            }
          }
        }
      }
    }
    this.keepOffPole();
  }

  /** Moves nodes `a` and `b` apart to the cloth thickness, if closer; the hoist column stays on the pole. */
  private separate(a: number, b: number): void {
    const p = this.positions;
    const x = p[b * 3] - p[a * 3], y = p[b * 3 + 1] - p[a * 3 + 1], z = p[b * 3 + 2] - p[a * 3 + 2];
    const squared = x * x + y * y + z * z;
    if (squared >= THICKNESS * THICKNESS || squared === 0) return;
    const length = Math.sqrt(squared);
    const correction = (THICKNESS - length) / length;
    const fixedA = a % this._columns === 0;
    const fixedB = b % this._columns === 0;
    const shareA = fixedA ? 0 : fixedB ? 1 : 0.5;
    const shareB = fixedB ? 0 : fixedA ? 1 : 0.5;
    p[a * 3] -= x * correction * shareA;
    p[a * 3 + 1] -= y * correction * shareA;
    p[a * 3 + 2] -= z * correction * shareA;
    p[b * 3] += x * correction * shareB;
    p[b * 3 + 1] += y * correction * shareB;
    p[b * 3 + 2] += z * correction * shareB;
  }

  /** Pushes the free nodes out of the pole, a vertical cylinder whose axis is at x = -radius, z = 0. */
  private keepOffPole(): void {
    const p = this.positions;
    const radius = this._poleRadius;
    const clearance = radius + THICKNESS * 0.5;
    for (let n = 0, l = p.length / 3; n < l; n++) {
      if (n % this._columns === 0) continue;
      const x = p[n * 3] + radius;
      const z = p[n * 3 + 2];
      const squared = x * x + z * z;
      if (squared >= clearance * clearance || squared === 0) continue;
      const scale = clearance / Math.sqrt(squared);
      p[n * 3] = x * scale - radius;
      p[n * 3 + 2] = z * scale;
    }
  }

  /** Keeps every node within its rest distance from the hoist node of its row, so the cloth cannot stretch away from the pole. */
  private solveTethers(): void {
    const p = this.positions;
    const columns = this._columns;
    for (let j = 0; j < this._rows; j++) {
      const anchor = j * columns * 3;
      for (let i = 1; i < columns; i++) {
        const k = (j * columns + i) * 3;
        const x = p[k] - p[anchor], y = p[k + 1] - p[anchor + 1], z = p[k + 2] - p[anchor + 2];
        const length = Math.sqrt(x * x + y * y + z * z);
        const max = i * this._spacing;
        if (length <= max) continue;
        const ratio = max / length;
        p[k] = p[anchor] + x * ratio;
        p[k + 1] = p[anchor + 1] + y * ratio;
        p[k + 2] = p[anchor + 2] + z * ratio;
      }
    }
  }
}

/** Cell of the spatial hash for the integer cell coordinates (`x`, `y`, `z`). */
function hashCell(x: number, y: number, z: number): number {
  return (Math.imul(x, 92837111) ^ Math.imul(y, 689287499) ^ Math.imul(z, 283923481)) & (HASH_SIZE - 1);
}

/** Whether nodes `a` and `b` are at most two steps apart on the grid, so their distance is kept by the cloth itself. */
function areGridNeighbors(a: number, b: number, columns: number): boolean {
  return Math.abs((a % columns) - (b % columns)) <= 2 && Math.abs(Math.floor(a / columns) - Math.floor(b / columns)) <= 2;
}

/** Triangles of a grid of `columns` × `rows` nodes, counterclockwise seen from +z: their normals point to +z when flat. */
export function gridIndex(columns: number, rows: number): number[] {
  const index: number[] = [];
  for (let j = 0; j < rows - 1; j++) {
    for (let i = 0; i < columns - 1; i++) {
      const n = j * columns + i;
      index.push(n, n + columns, n + 1, n + 1, n + columns, n + columns + 1);
    }
  }
  return index;
}

/**
 * Wind velocity at `time` seconds into a clip of `duration` seconds. The speed ramps from `from` to `to` over the first 70% of the
 * clip and varies with gusts whose periods divide the clip duration, so a loop meets the same wind at both ends; the direction
 * sways a little around +x.
 */
function sampleWind(phase: WindPhase, time: number, duration: number, out: Float64Array): void {
  const u = Math.min(time / (duration * 0.7), 1);
  const mean = phase.from + (phase.to - phase.from) * u * u * (3 - 2 * u);
  const w = Math.PI * 2 / duration;
  const speed = mean * (1 + 0.22 * Math.sin(w * 2 * time) + 0.12 * Math.sin(w * 5 * time + 1.3) + 0.06 * Math.sin(w * 11 * time + 0.4));
  const yaw = 0.18 * Math.sin(w * 3 * time + 0.7);
  out[0] = speed * Math.cos(yaw);
  out[1] = 0.06 * speed * Math.sin(w * 7 * time);
  out[2] = speed * Math.sin(yaw);
}

/** Records `frames` frames of `phase` (the first one is the current state), each `STEPS_PER_FRAME` steps after the previous one. */
function record(cloth: Cloth, phase: WindPhase, duration: number, frames: number, states: ClothState[] | null): Float64Array[] {
  const wind = new Float64Array(3);
  const result: Float64Array[] = [];
  let step = 0;
  for (let f = 0; f < frames; f++) {
    if (f > 0) {
      for (let s = 0; s < STEPS_PER_FRAME; s++, step++) {
        sampleWind(phase, step * DT, duration, wind);
        cloth.step(wind[0], wind[1], wind[2]);
      }
    }
    result.push(cloth.positions.slice());
    if (states !== null) states.push(cloth.save());
  }
  return result;
}

/** Sum of squared differences of two frames and of the frames that follow them: positions and velocities both match. */
function mismatch(frames: Float64Array[], a: number, b: number): number {
  let sum = 0;
  for (let k = 0; k < 2; k++) {
    const x = frames[a + k];
    const y = frames[b + k];
    for (let i = 0; i < x.length; i++) sum += (x[i] - y[i]) * (x[i] - y[i]);
  }
  return sum;
}

/**
 * Simulates `phase` from the current state and returns its frames. A loop is closed at the frame, within its duration range,
 * that best matches its first frame; its first `LOOP_BLEND` seconds blend from the frames after the loop point into its own, so
 * the last frame flows into the first. The cloth is left at the state the next clip starts from: the first frame of a loop, the
 * last frame of a clip played once.
 */
function simulatePhase(cloth: Cloth, phase: WindPhase): Float64Array[] {
  const blendFrames = Math.round(LOOP_BLEND * FRAMES_PER_SECOND);
  if (!phase.loop) {
    const frames = Math.round(phase.minDuration * FRAMES_PER_SECOND) + 1;
    return record(cloth, phase, phase.minDuration, frames, null);
  }
  const first = Math.round(phase.minDuration * FRAMES_PER_SECOND);
  const last = Math.round(phase.maxDuration * FRAMES_PER_SECOND);
  const states: ClothState[] = [];
  const recorded = record(cloth, phase, phase.minDuration, last + blendFrames + 2, states);
  let end = first;
  for (let e = first + 1; e <= last; e++) if (mismatch(recorded, e, 0) < mismatch(recorded, end, 0)) end = e;
  const frames: Float64Array[] = [];
  for (let f = 0; f < end; f++) {
    if (f >= blendFrames) {
      frames.push(recorded[f]);
      continue;
    }
    const s = f / blendFrames;
    const weight = s * s * (3 - 2 * s);
    const blended = new Float64Array(recorded[f].length);
    for (let i = 0; i < blended.length; i++) blended[i] = recorded[f + end][i] + (recorded[f][i] - recorded[f + end][i]) * weight;
    frames.push(blended);
  }
  cloth.load(states[end]);
  return frames;
}

/**
 * Normals of a grid at every node from the differences of its neighbors along the rows and the columns (one-sided at the
 * borders), pointing to +z when the flag is flat.
 */
function gridNormals(positions: Float64Array, columns: number, rows: number, target: Float32Array, offset: number): void {
  for (let j = 0; j < rows; j++) {
    for (let i = 0; i < columns; i++) {
      const left = (j * columns + Math.max(i - 1, 0)) * 3;
      const right = (j * columns + Math.min(i + 1, columns - 1)) * 3;
      const up = (Math.max(j - 1, 0) * columns + i) * 3;
      const down = (Math.min(j + 1, rows - 1) * columns + i) * 3;
      const ux = positions[right] - positions[left], uy = positions[right + 1] - positions[left + 1], uz = positions[right + 2] - positions[left + 2];
      const vx = positions[down] - positions[up], vy = positions[down + 1] - positions[up + 1], vz = positions[down + 2] - positions[up + 2];
      const nx = vy * uz - vz * uy, ny = vz * ux - vx * uz, nz = vx * uy - vy * ux;
      const length = Math.sqrt(nx * nx + ny * ny + nz * nz) || 1;
      const k = offset + (j * columns + i) * 3;
      target[k] = nx / length;
      target[k + 1] = ny / length;
      target[k + 2] = nz / length;
    }
  }
}

/**
 * Simulates a flag of `columns` × `rows` nodes and `width` × `height` meters: a settled calm, then calm and gust loops and the
 * transitions between them, recorded at {@link FRAMES_PER_SECOND}.
 */
export function simulateFlag(columns: number, rows: number, width: number, height: number, poleRadius: number): FlagFrames {
  const start = performance.now();
  const cloth = new Cloth(columns, rows, width, height, poleRadius);
  record(cloth, PHASES[0], WARM_UP, Math.round(WARM_UP * FRAMES_PER_SECOND), null);
  const recorded: Float64Array[] = [];
  const clips: ClothClip[] = [];
  for (let c = 0; c < PHASES.length; c++) {
    const phase = PHASES[c];
    const frames = simulatePhase(cloth, phase);
    clips.push({ name: phase.name, firstFrame: recorded.length, frameCount: frames.length, loop: phase.loop });
    for (let f = 0; f < frames.length; f++) recorded.push(frames[f]);
  }
  const values = columns * rows * 3;
  const positions = new Float32Array(recorded.length * values);
  const normals = new Float32Array(recorded.length * values);
  for (let f = 0; f < recorded.length; f++) {
    positions.set(recorded[f], f * values);
    gridNormals(recorded[f], columns, rows, normals, f * values);
  }
  return { columns, rows, width, height, frameCount: recorded.length, positions, normals, clips, time: performance.now() - start };
}
