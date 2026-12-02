import { Color, CylinderGeometry, Float32BufferAttribute, MathUtils } from 'three';
import type { BufferGeometry, Vector3 } from 'three';
import { terrainHeight } from '../shared/nature.js';
import { createRandom } from '../shared/random.js';

/** The forest fills a square of this half size around the hilltop, on a jittered grid of `treeSpacing`. */
const forestSize = 230;
const treeSpacing = 4.6;
/** Side of the cells of the grid that finds the trees near the sight line. */
const gridCell = 8;
const gridSize = Math.ceil((forestSize * 2 + gridCell * 2) / gridCell);
export const wispHeight = 1.5;

/** Radius of the trail around the hilltop at the angle `theta`: a wavy loop through the wooded slopes. */
function trailRadius(theta: number): number {
  return 72 + 14 * Math.sin(3 * theta + 0.4) + 6 * Math.sin(5 * theta + 1.3);
}

/** Length of the trail per radian at `theta`, to walk it at a constant speed. */
export function trailStretch(theta: number): number {
  const slope = 42 * Math.cos(3 * theta + 0.4) + 30 * Math.cos(5 * theta + 1.3);
  const radius = trailRadius(theta);
  return Math.sqrt(radius * radius + slope * slope);
}

/** The point of the trail at the angle `theta`, at the height of the wisp. */
export function trailPoint(theta: number, target: Vector3): Vector3 {
  const radius = trailRadius(theta);
  const x = Math.cos(theta) * radius;
  const z = Math.sin(theta) * radius;
  return target.set(x, terrainHeight(x, z) + wispHeight, z);
}

/** Groves and a few glades: the probability of a tree at a point. */
function treeChance(x: number, z: number): number {
  const field = 0.6 * Math.sin(x * 0.0093 + 1) * Math.cos(z * 0.0108 - 2) + 0.4 * Math.sin(x * 0.024 - z * 0.019 + 3);
  return 0.15 + 0.85 * MathUtils.smoothstep(field, -0.55, 0.15);
}

/** Trees of each species, 6 numbers each: x, y, z, rotation around y, horizontal scale, vertical scale. */
export interface Planting {
  pines: number[];
  broadleaves: number[];
}

/** Dense forest on a jittered grid, with a clearing on the hilltop and the trail kept free. */
export function plantForest(): Planting {
  const random = createRandom(5);
  const planting: Planting = { pines: [], broadleaves: [] };
  const cells = Math.floor(forestSize / treeSpacing);
  for (let ix = -cells; ix < cells; ix++) {
    for (let iz = -cells; iz < cells; iz++) {
      const x = (ix + 0.5 + (random() - 0.5) * 0.9) * treeSpacing;
      const z = (iz + 0.5 + (random() - 0.5) * 0.9) * treeSpacing;
      const distance = Math.hypot(x, z);
      const free = Math.abs(distance - trailRadius(Math.atan2(z, x))) < 3.2 || distance < 16;
      if (free || random() >= treeChance(x, z)) continue;
      const y = terrainHeight(x, z);
      const grove = Math.sin(x * 0.017 + 0.5) * Math.cos(z * 0.015 - 1.2) + y * 0.025 + (random() - 0.5) * 0.9;
      const scale = 0.8 + random() * 0.55;
      (grove > -0.1 ? planting.pines : planting.broadleaves).push(x, y, z, random() * Math.PI * 2, scale, scale * (0.88 + random() * 0.3));
    }
  }
  return planting;
}

/** A cut trunk: dark bark around a pale cut face. */
export function createStumpGeometry(): BufferGeometry {
  const geometry = new CylinderGeometry(0.27, 0.34, 0.55, 7);
  geometry.deleteAttribute('uv');
  geometry.translate(0, 0.02, 0);
  const normal = geometry.getAttribute('normal');
  const colors = new Float32Array(normal.count * 3);
  const bark = new Color(0x4a3424);
  const cut = new Color(0xd8b98a);
  for (let i = 0; i < normal.count; i++) (normal.getY(i) > 0.7 ? cut : bark).toArray(colors, i * 3);
  geometry.setAttribute('color', new Float32BufferAttribute(colors, 3));
  return geometry;
}

export function geometryTop(geometry: BufferGeometry): number {
  geometry.computeBoundingBox();
  return geometry.boundingBox === null ? 6 : geometry.boundingBox.max.y;
}

function cellOf(x: number, z: number): number {
  return Math.floor((z + forestSize + gridCell) / gridCell) * gridSize + Math.floor((x + forestSize + gridCell) / gridCell);
}

function cellIndex(value: number): number {
  return MathUtils.clamp(Math.floor((value + forestSize + gridCell) / gridCell), 0, gridSize - 1);
}

/** Trees as vertical cylinders in a grid, to find those between the camera and a point. */
export class TreeGrid {
  private readonly _x: Float32Array;
  private readonly _z: Float32Array;
  private readonly _base: Float32Array;
  private readonly _top: Float32Array;
  private readonly _radius: Float32Array;
  /** Trees of each cell, as a compact list: those of cell `c` are `_trees[_start[c]]` up to `_start[c + 1]`. */
  private readonly _start = new Int32Array(gridSize * gridSize + 1);
  private readonly _trees: Int32Array;

  public constructor(count: number) {
    this._x = new Float32Array(count);
    this._z = new Float32Array(count);
    this._base = new Float32Array(count);
    this._top = new Float32Array(count);
    this._radius = new Float32Array(count);
    this._trees = new Int32Array(count);
  }

  /** The cylinder of `tree`, from `base` to `top`. Call `build` after the last one. */
  public set(tree: number, x: number, z: number, base: number, top: number, radius: number): void {
    this._x[tree] = x;
    this._z[tree] = z;
    this._base[tree] = base;
    this._top[tree] = top;
    this._radius[tree] = radius;
  }

  public build(): void {
    const count = this._x.length;
    const start = this._start;
    for (let tree = 0; tree < count; tree++) start[cellOf(this._x[tree], this._z[tree]) + 1]++;
    for (let cell = 0; cell < gridSize * gridSize; cell++) start[cell + 1] += start[cell];
    const cursor = start.slice(0, gridSize * gridSize);
    for (let tree = 0; tree < count; tree++) this._trees[cursor[cellOf(this._x[tree], this._z[tree])]++] = tree;
  }

  /** Calls `visit` for each tree whose cylinder crosses the segment from `eye` to `target`. */
  public forEachBlocking(eye: Vector3, target: Vector3, visit: (tree: number) => void): void {
    const ex = eye.x - target.x;
    const ez = eye.z - target.z;
    const length2 = ex * ex + ez * ez;
    const reach = 3.6;
    const minColumn = cellIndex(Math.min(eye.x, target.x) - reach);
    const maxColumn = cellIndex(Math.max(eye.x, target.x) + reach);
    const minRow = cellIndex(Math.min(eye.z, target.z) - reach);
    const maxRow = cellIndex(Math.max(eye.z, target.z) + reach);
    for (let row = minRow; row <= maxRow; row++) {
      for (let column = minColumn; column <= maxColumn; column++) {
        const cell = row * gridSize + column;
        for (let j = this._start[cell], end = this._start[cell + 1]; j < end; j++) {
          const tree = this._trees[j];
          const wx = this._x[tree] - target.x;
          const wz = this._z[tree] - target.z;
          const t = length2 > 0 ? MathUtils.clamp((wx * ex + wz * ez) / length2, 0, 1) : 0;
          const dx = wx - t * ex;
          const dz = wz - t * ez;
          const radius = this._radius[tree];
          const lineY = target.y + t * (eye.y - target.y);
          if (dx * dx + dz * dz > radius * radius || lineY > this._top[tree] + 0.4 || lineY < this._base[tree]) continue;
          visit(tree);
        }
      }
    }
  }
}
