import { Vector3 } from 'three';
import { ConvexHull } from 'three/examples/jsm/math/ConvexHull.js';

/** Thickness, relative to the extent, below which points are flat and kept without a hull. */
const flatThreshold = 1e-7;
/** Corners of the initial tetrahedron: point indices `a, b, c, d`. */
const _simplex = new Int32Array(4);

/**
 * @internal Appends the hull vertices of points `[first, end)` to `out`, or every point when fewer than 4 or flat.
 * @returns The tolerance within which a point may lie outside the hull.
 */
export function appendHullVertices(points: Float64Array, first: number, end: number, out: number[]): number {
  if (!findSimplex(points, first, end, _simplex)) {
    for (let i = first * 3, l = end * 3; i < l; i++) {
      out.push(points[i]);
    }

    return 0;
  }

  const hull = new ConvexHull().setFromPoints(toVectors(points, first, end));
  const faces = hull.faces;
  const visited = new Set<Vector3>();

  for (let f = 0, l = faces.length; f < l; f++) {
    let edge = faces[f].edge;

    do {
      appendOnce(edge.head().point, visited, out);
      edge = edge.next;
    } while (edge !== faces[f].edge);
  }

  return hull.tolerance;
}

function appendOnce(point: Vector3, visited: Set<Vector3>, out: number[]): void {
  if (visited.has(point)) return;

  visited.add(point);
  out.push(point.x, point.y, point.z);
}

function toVectors(points: Float64Array, first: number, end: number): Vector3[] {
  const result = new Array<Vector3>(end - first);

  for (let i = first; i < end; i++) {
    result[i - first] = new Vector3(points[i * 3], points[i * 3 + 1], points[i * 3 + 2]);
  }

  return result;
}

function findSimplex(points: Float64Array, first: number, end: number, out: Int32Array): boolean {
  if (end - first < 4) return false;

  const axis = getLongestAxis(points, first, end);
  const a = getExtreme(points, first, end, axis, -1);
  const b = getExtreme(points, first, end, axis, 1);
  const extent = points[b * 3 + axis] - points[a * 3 + axis];

  if (!(extent > 0)) return false;

  const c = getFarthestFromLine(points, first, end, a, b);
  const d = getFarthestFromPlane(points, first, end, a, b, c);

  out[0] = a;
  out[1] = b;
  out[2] = c;
  out[3] = d;
  return d !== -1 && getPlaneDistance(points, a, b, c, d) > flatThreshold * extent;
}

function getLongestAxis(points: Float64Array, first: number, end: number): number {
  let longest = 0;
  let axis = 0;

  for (let k = 0; k < 3; k++) {
    const extent = points[getExtreme(points, first, end, k, 1) * 3 + k] - points[getExtreme(points, first, end, k, -1) * 3 + k];

    if (extent > longest) {
      longest = extent;
      axis = k;
    }
  }

  return axis;
}

function getExtreme(points: Float64Array, first: number, end: number, axis: number, sign: number): number {
  let best = first;

  for (let i = first + 1; i < end; i++) {
    if (sign * points[i * 3 + axis] > sign * points[best * 3 + axis]) {
      best = i;
    }
  }

  return best;
}

function getFarthestFromLine(points: Float64Array, first: number, end: number, a: number, b: number): number {
  const ax = points[a * 3], ay = points[a * 3 + 1], az = points[a * 3 + 2];
  const dx = points[b * 3] - ax, dy = points[b * 3 + 1] - ay, dz = points[b * 3 + 2] - az;
  let best = a;
  let farthest = 0;

  for (let i = first; i < end; i++) {
    const px = points[i * 3] - ax, py = points[i * 3 + 1] - ay, pz = points[i * 3 + 2] - az;
    const cx = py * dz - pz * dy, cy = pz * dx - px * dz, cz = px * dy - py * dx;
    const distance = cx * cx + cy * cy + cz * cz;

    if (distance > farthest) {
      farthest = distance;
      best = i;
    }
  }

  return best;
}

function getFarthestFromPlane(points: Float64Array, first: number, end: number, a: number, b: number, c: number): number {
  let best = -1;
  let farthest = 0;

  for (let i = first; i < end; i++) {
    const distance = getPlaneDistance(points, a, b, c, i);

    if (distance > farthest) {
      farthest = distance;
      best = i;
    }
  }

  return best;
}

function getPlaneDistance(points: Float64Array, a: number, b: number, c: number, p: number): number {
  const ax = points[a * 3], ay = points[a * 3 + 1], az = points[a * 3 + 2];
  const ux = points[b * 3] - ax, uy = points[b * 3 + 1] - ay, uz = points[b * 3 + 2] - az;
  const vx = points[c * 3] - ax, vy = points[c * 3 + 1] - ay, vz = points[c * 3 + 2] - az;
  const nx = uy * vz - uz * vy, ny = uz * vx - ux * vz, nz = ux * vy - uy * vx;
  const length = Math.sqrt(nx * nx + ny * ny + nz * nz);

  if (length === 0) return 0;

  return Math.abs((points[p * 3] - ax) * nx + (points[p * 3 + 1] - ay) * ny + (points[p * 3 + 2] - az) * nz) / length;
}
