import { describe, expect, it } from 'vitest';
import { appendHullVertices } from '../../src/utils/convexHull.js';

function random(seed: number): () => number {
  let state = seed >>> 0;
  return () => {
    state = (Math.imul(state, 1664525) + 1013904223) >>> 0;
    return state / 4294967296;
  };
}

/** Unit directions spread over the sphere (Fibonacci lattice). */
function directions(count: number): number[][] {
  const result: number[][] = [];
  for (let i = 0; i < count; i++) {
    const y = 1 - 2 * (i + 0.5) / count;
    const r = Math.sqrt(1 - y * y);
    const phi = i * Math.PI * (3 - Math.sqrt(5));
    result.push([Math.cos(phi) * r, y, Math.sin(phi) * r]);
  }
  return result;
}

function support(points: ArrayLike<number>, direction: number[]): number {
  let best = -Infinity;
  for (let i = 0; i < points.length; i += 3) best = Math.max(best, points[i] * direction[0] + points[i + 1] * direction[1] + points[i + 2] * direction[2]);
  return best;
}

/** The hull of the kept points contains every input point: in every direction their support is not smaller. */
function expectContainsAll(input: number[], kept: number[], tolerance: number): void {
  for (const direction of directions(2000)) expect(support(kept, direction)).toBeGreaterThanOrEqual(support(input, direction) - tolerance);
  for (let i = 0; i < kept.length; i += 3) {
    let found = false;
    for (let j = 0; j < input.length && !found; j += 3) found = input[j] === kept[i] && input[j + 1] === kept[i + 1] && input[j + 2] === kept[i + 2];
    expect(found).toBe(true);
  }
}

function hull(input: number[], first = 0, end = input.length / 3): { kept: number[]; tolerance: number } {
  const kept: number[] = [];
  const tolerance = appendHullVertices(new Float64Array(input), first, end, kept);
  return { kept, tolerance };
}

describe('convex hull vertices', () => {
  it.each([4, 10, 200, 3000])('keep every extreme of %i random points and drop interior ones', (count) => {
    const next = random(count);
    const input: number[] = [];
    for (let i = 0; i < count; i++) input.push(next() * 4 - 2, next() * 2 - 1, next() * 6 - 3);
    const { kept, tolerance } = hull(input);
    expectContainsAll(input, kept, 1e-12);
    expect(tolerance).toBeGreaterThan(0);
    if (count >= 200) expect(kept.length).toBeLessThan(input.length / 2);
  });

  it('handles points on a sphere, where every point is a vertex', () => {
    const input = directions(500).flat().map((value) => value * 3 + 1);
    const { kept } = hull(input);
    expectContainsAll(input, kept, 1e-12);
    expect(kept.length).toBe(input.length);
  });

  it('handles grids with many coplanar faces and duplicated points', () => {
    const input: number[] = [];
    for (let x = 0; x <= 8; x++) for (let y = 0; y <= 8; y++) for (let z = 0; z <= 8; z++) input.push(x * 0.25, y * 0.25, z * 0.25);
    input.push(...input.slice(0, 300));
    const { kept } = hull(input);
    expectContainsAll(input, kept, 1e-12);
    expect(kept.length).toBeLessThan(input.length / 3);
  });

  it('keeps every point of fewer than four, collinear, coplanar and nearly flat sets', () => {
    const next = random(5);
    const line: number[] = [];
    const plane: number[] = [];
    const thin: number[] = [];
    for (let i = 0; i < 50; i++) {
      line.push(i * 0.1, i * 0.2, -i * 0.3);
      const u = next(), v = next();
      plane.push(u, v, 0.5 * u - 2 * v + 1);
      thin.push(u, v, (next() - 0.5) * 1e-9);
    }
    const same = Array.from({ length: 6 }, () => [1, 2, 3]).flat();
    for (const input of [[0, 0, 0, 1, 1, 1, 2, 0, 1], line, plane, thin, same]) {
      const { kept, tolerance } = hull(input);
      expect(kept).toEqual(input);
      expect(tolerance).toBe(0);
    }
  });

  it('builds the hull of a sub-range only, far from the origin', () => {
    const next = random(6);
    const input: number[] = [];
    for (let i = 0; i < 400; i++) input.push(1e4 + next(), -2e4 + next() * 3, 5e3 + next() * 0.5);
    const { kept } = hull(input, 100, 300);
    expectContainsAll(input.slice(300, 900), kept, 1e-6);
    expect(kept.length).toBeLessThan(600);
  });

  it('keeps thin but solid sets: a slab with a few thicker points', () => {
    const next = random(7);
    const input: number[] = [];
    for (let i = 0; i < 1000; i++) input.push(next() * 10, next() * 10, (next() - 0.5) * 1e-4);
    const { kept } = hull(input);
    expectContainsAll(input, kept, 1e-12);
  });
});
