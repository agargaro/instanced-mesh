import { describe, expect, it } from 'vitest';
import { BufferGeometry, Float32BufferAttribute, Sphere, Vector3 } from 'three';
import { isGeometryCentered } from '../../src/utils/isGeometryCentered.js';

describe('isGeometryCentered', () => {
  it('accepts exact zero and rejects an offset on any axis without changing existing bounds', () => {
    const geometry = new BufferGeometry();
    const sphere = new Sphere(new Vector3(-0, 0, 0), 2);
    geometry.boundingSphere = sphere;
    expect(isGeometryCentered(geometry)).toBe(true);
    for (const axis of ['x', 'y', 'z'] as const) {
      sphere.center.set(0, 0, 0);
      sphere.center[axis] = Number.EPSILON;
      const original = sphere.clone();
      expect(isGeometryCentered(geometry)).toBe(false);
      expect(geometry.boundingSphere).toBe(sphere);
      expect(sphere).toEqual(original);
    }
  });

  it('computes missing bounds and observes later geometry changes', () => {
    const geometry = new BufferGeometry();
    geometry.setAttribute('position', new Float32BufferAttribute([-1, -2, -3, 1, 2, 3], 3));
    expect(isGeometryCentered(geometry)).toBe(true);
    geometry.translate(1, 0, 0);
    expect(isGeometryCentered(geometry)).toBe(false);
    geometry.boundingSphere = null;
    expect(isGeometryCentered(geometry)).toBe(false);
  });

  it('handles empty geometry through its bounding sphere', () => {
    const geometry = new BufferGeometry();
    expect(isGeometryCentered(geometry)).toBe(true);
    expect(geometry.boundingSphere!.isEmpty()).toBe(true);
  });
});
