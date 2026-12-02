import { describe, expect, it } from 'vitest';
import { Box3, BoxGeometry, BufferAttribute, BufferGeometry, Float32BufferAttribute, Matrix4, PlaneGeometry, Quaternion, Uint16BufferAttribute, Vector3 } from 'three';
import { SkinBounds } from '../../src/core/SkinBounds.js';
import { expandByGeometry, extractSkinVertices } from '../../src/utils/skinBounds.js';
import { createSkinHulls, expandByHulls, getSkinHulls } from '../../src/utils/skinHulls.js';
import type { SkinAttribute } from '../../src/utils/skinAttributes.js';
import type { SkinHulls } from '../../src/utils/skinHulls.js';
import type { SkinVertices } from '../../src/utils/skinBounds.js';

/** Deterministic generator in [0, 1). */
function random(seed: number): () => number {
  let state = seed >>> 0;
  return () => {
    state = (Math.imul(state, 1664525) + 1013904223) >>> 0;
    return state / 4294967296;
  };
}

/** Poses of random affine bone matrices (rotation, nonuniform and negative scale, translation) as stored rows. */
function randomPoses(next: () => number, boneCount: number, poseCount: number): Float32Array {
  const rows = new Float32Array(boneCount * poseCount * 12);
  const matrix = new Matrix4();
  for (let i = 0; i < boneCount * poseCount; i++) {
    const axis = new Vector3(next() - 0.5, next() - 0.5, next() - 0.5).normalize();
    const scale = new Vector3(0.3 + next() * 1.5, 0.3 + next() * 1.5, (next() < 0.2 ? -1 : 1) * (0.3 + next() * 1.5));
    matrix.compose(new Vector3(next() * 4 - 2, next() * 4 - 2, next() * 4 - 2), new Quaternion().setFromAxisAngle(axis, next() * 6), scale);
    const e = matrix.elements;
    rows.set([e[0], e[4], e[8], e[12], e[1], e[5], e[9], e[13], e[2], e[6], e[10], e[14]], i * 12);
  }
  return rows;
}

/** Writes `influences` random bones per vertex with weights summing to `sum(vertex)`. */
function skin(geometry: BufferGeometry, next: () => number, boneCount: number, influences: number, sum: (vertex: number) => number = () => 1): BufferGeometry {
  const count = geometry.getAttribute('position').count;
  const indices = new Uint16Array(count * 4);
  const weights = new Float32Array(count * 4);
  for (let v = 0; v < count; v++) {
    let total = 0;
    for (let k = 0; k < influences; k++) {
      indices[v * 4 + k] = Math.floor(next() * boneCount);
      weights[v * 4 + k] = 0.05 + next();
      total += weights[v * 4 + k];
    }
    for (let k = 0; k < influences; k++) weights[v * 4 + k] *= sum(v) / total;
  }
  geometry.setAttribute('skinIndex', new Uint16BufferAttribute(indices, 4));
  geometry.setAttribute('skinWeight', new Float32BufferAttribute(weights, 4));
  return geometry;
}

function exactBox(geometry: BufferGeometry, rows: Float32Array, poseCount: number, boneCount: number, bind: number[]): Box3 {
  const box = new Box3();
  expandByGeometry(box, geometry, rows, 0, poseCount, boneCount * 12, bind);
  return box;
}

function hullBox(geometry: BufferGeometry, rows: Float32Array, poseCount: number, boneCount: number, bind: number[]): Box3 {
  const vertices = extract(geometry, bind);
  const box = new Box3();
  expandByHulls(box, hullsOf(vertices, boneCount), rows, 0, poseCount, boneCount * 12);
  return box;
}

function expectContainsBox(outer: Box3, inner: Box3, tolerance = 1e-9): void {
  const scale = Math.max(1, inner.min.length(), inner.max.length());
  expect(outer.clone().expandByScalar(tolerance * scale).containsBox(inner)).toBe(true);
}

function sphereRadius(box: Box3): number {
  return box.getSize(new Vector3()).length() / 2;
}

const identity = new Matrix4().elements;

function extract(geometry: BufferGeometry, bind: number[]): SkinVertices {
  const skinIndex: SkinAttribute = geometry.getAttribute('skinIndex');
  const skinWeight: SkinAttribute = geometry.getAttribute('skinWeight');
  return extractSkinVertices(geometry, skinIndex, skinWeight, bind);
}

function hullsOf(vertices: SkinVertices, boneCount: number): SkinHulls {
  const hulls = createSkinHulls(vertices, boneCount);
  if (hulls === null) throw new Error('Expected hulls');
  return hulls;
}

describe('per-bone skin hulls', () => {
  it.each([1, 2, 4])('contain the exact box of every pose with %i influences and stay close to it', (influences) => {
    const next = random(influences);
    const geometry = skin(new BoxGeometry(1, 2, 0.5, 6, 12, 4), next, 6, influences);
    const rows = randomPoses(next, 6, 40);
    const bind = new Matrix4().compose(new Vector3(0.2, -0.1, 0.3), new Quaternion().setFromAxisAngle(new Vector3(0, 1, 0), 0.4), new Vector3(1, 1.2, 0.8)).elements;
    const exact = exactBox(geometry, rows, 40, 6, bind);
    const hull = hullBox(geometry, rows, 40, 6, bind);
    expectContainsBox(hull, exact);
    if (influences === 1) expect(sphereRadius(hull)).toBeCloseTo(sphereRadius(exact), 6);
  });

  it('expands an existing box and leaves it unchanged without poses', () => {
    const next = random(7);
    const geometry = skin(new BoxGeometry(1, 1, 1, 2, 2, 2), next, 3, 2);
    const rows = randomPoses(next, 3, 4);
    const vertices = extract(geometry, identity);
    const hulls = hullsOf(vertices, 3);
    const far = new Box3(new Vector3(100, 100, 100), new Vector3(101, 101, 101));
    const box = far.clone();
    expandByHulls(box, hulls, rows, 0, 0, 36);
    expect(box.equals(far)).toBe(true);
    expandByHulls(box, hulls, rows, 0, 4, 36);
    expectContainsBox(box, far);
    expectContainsBox(box, exactBox(geometry, rows, 4, 3, identity));
  });

  it('reads poses from an offset', () => {
    const next = random(8);
    const geometry = skin(new BoxGeometry(1, 1, 1, 2, 2, 2), next, 3, 2);
    const rows = randomPoses(next, 3, 6);
    const exact = new Box3();
    expandByGeometry(exact, geometry, rows, 2 * 36, 4, 36, identity);
    const vertices = extract(geometry, identity);
    const box = new Box3();
    expandByHulls(box, hullsOf(vertices, 3), rows, 2 * 36, 4, 36);
    expectContainsBox(box, exact);
    expect(box.containsBox(exactBox(geometry, rows, 6, 3, identity))).toBe(false);
  });

  it('scales by the weight sums, below and above 1, and contains the origin for vertices without weights', () => {
    const next = random(3);
    const geometry = skin(new BoxGeometry(1, 2, 0.5, 4, 8, 2), next, 5, 3, (v) => (v % 7 === 0 ? 0 : 0.3 + (v % 5) * 0.35));
    const rows = randomPoses(next, 5, 25);
    for (let i = 0; i < 25 * 5; i++) rows[i * 12 + 3] += 10;
    const exact = exactBox(geometry, rows, 25, 5, identity);
    const hull = hullBox(geometry, rows, 25, 5, identity);
    expectContainsBox(hull, exact);
    expect(exact.containsPoint(new Vector3())).toBe(true);
    expect(hull.containsPoint(new Vector3())).toBe(true);
  });

  it('bounds only the origin when every weight is zero', () => {
    const geometry = skin(new BoxGeometry(1, 1, 1), random(4), 2, 2, () => 0);
    const rows = randomPoses(random(5), 2, 3);
    const hull = hullBox(geometry, rows, 3, 2, identity);
    expect(hull.equals(new Box3(new Vector3(), new Vector3()))).toBe(true);
    expect(hull.equals(exactBox(geometry, rows, 3, 2, identity))).toBe(true);
  });

  it('keeps hulls per owner until the geometry, an attribute, a version, the morph targets, the bind matrix or the bone count change', () => {
    const geometry = skin(new BoxGeometry(1, 1, 1, 2, 2, 2), random(14), 3, 2);
    const bounds = new SkinBounds();
    const first = getSkinHulls(bounds, geometry, identity, 3);
    expect(getSkinHulls(bounds, geometry, identity, 3)).toBe(first);
    const changes: Array<() => void> = [
      () => { (geometry.getAttribute('position') as BufferAttribute).needsUpdate = true; },
      () => { geometry.morphAttributes.position = [new Float32BufferAttribute(new Float32Array(geometry.getAttribute('position').count * 3), 3)]; },
      () => { geometry.morphTargetsRelative = true; },
      () => { geometry.setAttribute('skinWeight', (geometry.getAttribute('skinWeight') as BufferAttribute).clone()); }
    ];
    let previous = first;
    for (const change of changes) {
      change();
      const next = getSkinHulls(bounds, geometry, identity, 3);
      expect(next).not.toBe(previous);
      expect(getSkinHulls(bounds, geometry, identity, 3)).toBe(next);
      previous = next;
    }
    expect(getSkinHulls(bounds, geometry, new Matrix4().makeTranslation(1, 0, 0).elements, 3)).not.toBe(previous);
    expect(getSkinHulls(bounds, geometry, identity, 4)).not.toBe(previous);
    expect(getSkinHulls(bounds, geometry.clone(), identity, 4)).not.toBe(previous);
  });

  it('expands nothing for a geometry without vertices', () => {
    const geometry = new BufferGeometry().setAttribute('position', new Float32BufferAttribute([], 3));
    geometry.setAttribute('skinIndex', new Uint16BufferAttribute([], 4));
    geometry.setAttribute('skinWeight', new Float32BufferAttribute([], 4));
    const box = new Box3();
    expandByHulls(box, hullsOf(extract(geometry, identity), 2), randomPoses(random(1), 2, 2), 0, 2, 24);
    expect(box.isEmpty()).toBe(true);
  });

  it('returns null for negative weights, which break convexity', () => {
    const geometry = skin(new BoxGeometry(1, 1, 1), random(6), 3, 2);
    (geometry.getAttribute('skinWeight') as BufferAttribute).setX(5, -0.2);
    const vertices = extract(geometry, identity);
    expect(createSkinHulls(vertices, 3)).toBeNull();
  });

  it('keeps every point of degenerate bones: one to three points, collinear and coplanar sets', () => {
    const next = random(9);
    const plane = new PlaneGeometry(2, 2, 6, 6);
    const line = new BufferGeometry().setAttribute('position', new Float32BufferAttribute(Array.from({ length: 30 }, (_, i) => [i * 0.1, i * 0.2, -i * 0.05]).flat(), 3));
    const few = new BufferGeometry().setAttribute('position', new Float32BufferAttribute([0, 0, 0, 1, 2, 3, -1, 0.5, 2], 3));
    for (const geometry of [plane, line, few]) {
      const count = geometry.getAttribute('position').count;
      const indices = new Uint16Array(count * 4);
      const weights = new Float32Array(count * 4);
      for (let v = 0; v < count; v++) {
        indices[v * 4] = v % 3;
        weights[v * 4] = 1;
      }
      geometry.setAttribute('skinIndex', new Uint16BufferAttribute(indices, 4));
      geometry.setAttribute('skinWeight', new Float32BufferAttribute(weights, 4));
      const rows = randomPoses(next, 3, 10);
      const exact = exactBox(geometry, rows, 10, 3, identity);
      const hull = hullBox(geometry, rows, 10, 3, identity);
      expectContainsBox(hull, exact);
      expect(sphereRadius(hull)).toBeCloseTo(sphereRadius(exact), 6);
    }
  });

  it('contains every morph range, relative and absolute', () => {
    for (const relative of [true, false]) {
      const next = random(relative ? 11 : 12);
      const geometry = skin(new BoxGeometry(1, 1, 1, 3, 3, 3), next, 4, 2);
      const position = geometry.getAttribute('position');
      const targets = [0, 1].map(() => {
        const values = new Float32Array(position.count * 3);
        for (let i = 0; i < values.length; i++) values[i] = (relative ? 0 : position.array[i]) + (next() - 0.5) * 1.5;
        return new Float32BufferAttribute(values, 3);
      });
      geometry.morphAttributes.position = targets;
      geometry.morphTargetsRelative = relative;
      const rows = randomPoses(next, 4, 20);
      expectContainsBox(hullBox(geometry, rows, 20, 4, identity), exactBox(geometry, rows, 20, 4, identity));
    }
  });

  it('builds hulls with fewer points than vertices for dense bones', () => {
    const geometry = skin(new BoxGeometry(1, 1, 1, 10, 10, 10), random(13), 2, 1);
    const vertices = extract(geometry, identity);
    const hulls = hullsOf(vertices, 2);
    expect(hulls.points.length / 3).toBeLessThan(vertices.count / 2);
    expect(hulls.starts[2]).toBe(hulls.points.length / 3);
  });
});
