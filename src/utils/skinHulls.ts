import type { Box3, BufferGeometry } from 'three';
import { Vector3 } from 'three';
import type { SkinBounds } from '../core/SkinBounds.js';
import type { SkinAttribute } from './skinAttributes.js';
import type { SkinVertices } from './skinBounds.js';
import { appendHullVertices } from './convexHull.js';
import { getAttributeVersion } from './skinAttributes.js';
import { extractSkinVertices } from './skinBounds.js';

/** @internal */
export interface SkinHulls {
  starts: Int32Array;
  points: Float64Array;
  minWeightSum: number;
  maxWeightSum: number;
  margin: number;
}

/** Points within the hull tolerance of a face may be left out of the hull: the bounds move outward by this many tolerances. */
const toleranceMargin = 16;
/** Box of the transformed hull points during `expandByHulls`: minimum x, y, z, then maximum. */
const _bounds = new Float64Array(6);
const _origin = new Vector3();
const _sources: object[] = [];
const _versions: number[] = [];

/** @internal Hulls of a skinned geometry kept by the owner's bounds, rebuilt when their inputs change; `null` for negative weights. */
export function getSkinHulls(bounds: SkinBounds, geometry: BufferGeometry, bind: number[], boneCount: number): SkinHulls | null {
  collectHullKey(geometry, bind, boneCount);

  if (bounds.hullSources.length > 0 && equalArrays(bounds.hullSources, _sources) && equalArrays(bounds.hullVersions, _versions)) {
    return bounds.hulls;
  }

  const skinIndex: SkinAttribute = geometry.getAttribute('skinIndex');
  const skinWeight: SkinAttribute = geometry.getAttribute('skinWeight');

  bounds.hulls = createSkinHulls(extractSkinVertices(geometry, skinIndex, skinWeight, bind), boneCount);
  copyArray(_sources, bounds.hullSources);
  copyArray(_versions, bounds.hullVersions);
  return bounds.hulls;
}

function collectHullKey(geometry: BufferGeometry, bind: number[], boneCount: number): void {
  const targets = geometry.morphAttributes.position ?? [];

  _sources.length = 0;
  _versions.length = 0;
  _sources.push(geometry);
  addAttribute(geometry.getAttribute('position'));
  addAttribute(geometry.getAttribute('skinIndex'));
  addAttribute(geometry.getAttribute('skinWeight'));

  for (let i = 0, l = targets.length; i < l; i++) {
    addAttribute(targets[i]);
  }

  _versions.push(geometry.morphTargetsRelative ? 1 : 0, boneCount);

  for (let i = 0; i < 16; i++) {
    _versions.push(bind[i]);
  }
}

function addAttribute(attribute: SkinAttribute): void {
  _sources.push(attribute);
  _versions.push(getAttributeVersion(attribute));
}

function equalArrays<T>(a: T[], b: T[]): boolean {
  if (a.length !== b.length) return false;

  for (let i = 0, l = a.length; i < l; i++) {
    if (a[i] !== b[i]) return false;
  }

  return true;
}

function copyArray<T>(source: T[], target: T[]): void {
  target.length = source.length;

  for (let i = 0, l = source.length; i < l; i++) {
    target[i] = source[i];
  }
}

/** @internal Per-bone convex hulls of the bind-space points of a skinned geometry; `null` with a negative weight. */
export function createSkinHulls(vertices: SkinVertices, boneCount: number): SkinHulls | null {
  if (hasNegativeWeight(vertices.weights)) return null;

  const pointsPerVertex = getPointsPerVertex(vertices);
  const candidates = writeCandidates(vertices, pointsPerVertex);
  const starts = countBonePoints(vertices.offsets, pointsPerVertex, boneCount);
  const grouped = groupBonePoints(vertices.offsets, candidates, pointsPerVertex, starts);
  const hulls = reduceToHulls(grouped, starts);

  writeWeightSums(hulls, vertices.weights);
  return hulls;
}

/** @internal Expands `box` by `poseCount` poses applied to the hulls, moved outward by the margin. */
export function expandByHulls(box: Box3, hulls: SkinHulls, rows: Float32Array, offset: number, poseCount: number, poseSize: number): void {
  if (poseCount === 0) return;

  const bounds = _bounds.fill(Infinity, 0, 3).fill(-Infinity, 3, 6);
  const boneCount = hulls.starts.length - 1;

  for (let p = 0; p < poseCount; p++) {
    for (let b = 0; b < boneCount; b++) {
      const row = offset + p * poseSize + b * 12;

      expandAxis(hulls, b, rows, row, bounds, 0);
      expandAxis(hulls, b, rows, row + 4, bounds, 1);
      expandAxis(hulls, b, rows, row + 8, bounds, 2);
    }
  }

  expandByScaled(box, hulls, bounds);
}

function expandAxis(hulls: SkinHulls, bone: number, rows: Float32Array, row: number, bounds: Float64Array, axis: number): void {
  const points = hulls.points;
  const r0 = rows[row], r1 = rows[row + 1], r2 = rows[row + 2], r3 = rows[row + 3];
  const pad = hulls.margin * (Math.abs(r0) + Math.abs(r1) + Math.abs(r2));
  let low = Infinity;
  let high = -Infinity;

  for (let i = hulls.starts[bone] * 3, l = hulls.starts[bone + 1] * 3; i < l; i += 3) {
    const value = r0 * points[i] + r1 * points[i + 1] + r2 * points[i + 2] + r3;

    low = value < low ? value : low;
    high = value > high ? value : high;
  }

  bounds[axis] = Math.min(bounds[axis], low - pad);
  bounds[axis + 3] = Math.max(bounds[axis + 3], high + pad);
}

function expandByScaled(box: Box3, hulls: SkinHulls, bounds: Float64Array): void {
  const low = hulls.minWeightSum;
  const high = hulls.maxWeightSum;
  const min = box.min;
  const max = box.max;

  if (bounds[0] === Infinity) {
    if (low === 0) {
      expandByOrigin(box);
    }

    return;
  }

  min.set(scaleMin(min.x, bounds[0], low, high), scaleMin(min.y, bounds[1], low, high), scaleMin(min.z, bounds[2], low, high));
  max.set(scaleMax(max.x, bounds[3], low, high), scaleMax(max.y, bounds[4], low, high), scaleMax(max.z, bounds[5], low, high));
}

function expandByOrigin(box: Box3): void {
  box.min.min(_origin);
  box.max.max(_origin);
}

function scaleMin(current: number, value: number, low: number, high: number): number {
  return Math.min(current, value * low, value * high);
}

function scaleMax(current: number, value: number, low: number, high: number): number {
  return Math.max(current, value * low, value * high);
}

function hasNegativeWeight(weights: Float64Array): boolean {
  for (let i = 0, l = weights.length; i < l; i++) {
    if (weights[i] < 0) return true;
  }

  return false;
}

function getPointsPerVertex(vertices: SkinVertices): number {
  const targetCount = vertices.targetCount;

  if (targetCount === 0) return 1;

  return vertices.relative ? 8 : targetCount + 1;
}

function writeCandidates(vertices: SkinVertices, pointsPerVertex: number): Float64Array {
  const out = new Float64Array(vertices.count * pointsPerVertex * 3);

  for (let v = 0, l = vertices.count; v < l; v++) {
    const o = v * pointsPerVertex * 3;

    if (pointsPerVertex === 8) {
      writeRelativeCorners(vertices, v, out, o);
    } else {
      writeAbsoluteTargets(vertices, v, out, o);
    }
  }

  return out;
}

function writeRelativeCorners(vertices: SkinVertices, v: number, out: Float64Array, offset: number): void {
  const positions = vertices.positions;
  const targets = vertices.targets;
  const size = vertices.targetCount * 3;

  for (let axis = 0; axis < 3; axis++) {
    let low = positions[v * 3 + axis];
    let high = low;

    for (let t = v * size + axis, e = (v + 1) * size; t < e; t += 3) {
      low += Math.min(targets[t], 0);
      high += Math.max(targets[t], 0);
    }

    for (let corner = 0; corner < 8; corner++) {
      out[offset + corner * 3 + axis] = ((corner >> axis) & 1) === 0 ? low : high;
    }
  }
}

function writeAbsoluteTargets(vertices: SkinVertices, v: number, out: Float64Array, offset: number): void {
  const size = vertices.targetCount * 3;

  out[offset] = vertices.positions[v * 3];
  out[offset + 1] = vertices.positions[v * 3 + 1];
  out[offset + 2] = vertices.positions[v * 3 + 2];
  out.set(vertices.targets.subarray(v * size, (v + 1) * size), offset + 3);
}

function countBonePoints(offsets: Int32Array, pointsPerVertex: number, boneCount: number): Int32Array {
  const starts = new Int32Array(boneCount + 1);

  for (let k = 0, l = offsets.length; k < l; k++) {
    if (offsets[k] !== -1) {
      starts[offsets[k] / 12 + 1] += pointsPerVertex;
    }
  }

  for (let b = 0; b < boneCount; b++) {
    starts[b + 1] += starts[b];
  }

  return starts;
}

function groupBonePoints(offsets: Int32Array, candidates: Float64Array, pointsPerVertex: number, starts: Int32Array): Float64Array {
  const out = new Float64Array(starts[starts.length - 1] * 3);
  const next = starts.slice(0, starts.length - 1);
  const size = pointsPerVertex * 3;

  for (let k = 0, l = offsets.length; k < l; k++) {
    if (offsets[k] === -1) continue;

    const bone = offsets[k] / 12;
    const v = k >> 2;

    out.set(candidates.subarray(v * size, (v + 1) * size), next[bone] * 3);
    next[bone] += pointsPerVertex;
  }

  return out;
}

function reduceToHulls(points: Float64Array, starts: Int32Array): SkinHulls {
  const boneCount = starts.length - 1;
  const kept: number[] = [];
  const hullStarts = new Int32Array(boneCount + 1);
  let tolerance = 0;

  for (let b = 0; b < boneCount; b++) {
    hullStarts[b] = kept.length / 3;
    tolerance = Math.max(tolerance, appendHullVertices(points, starts[b], starts[b + 1], kept));
  }

  hullStarts[boneCount] = kept.length / 3;
  const margin = toleranceMargin * tolerance;

  return { starts: hullStarts, points: new Float64Array(kept), minWeightSum: Infinity, maxWeightSum: -Infinity, margin };
}

function writeWeightSums(hulls: SkinHulls, weights: Float64Array): void {
  let low = Infinity;
  let high = -Infinity;

  for (let i = 0, l = weights.length; i < l; i += 4) {
    const sum = weights[i] + weights[i + 1] + weights[i + 2] + weights[i + 3];

    low = Math.min(low, sum);
    high = Math.max(high, sum);
  }

  hulls.minWeightSum = low;
  hulls.maxWeightSum = high;
}
