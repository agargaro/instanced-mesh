import { describe, expect, it } from 'vitest';
import { Box3, BufferGeometry, Float32BufferAttribute, Sphere, Vector3 } from 'three';
import { getGeometryBoundingBox, getGeometryBoundingSphere } from '../../src/utils/getGeometryBounds.js';

function createGeometry(): BufferGeometry {
  const geometry = new BufferGeometry();
  geometry.setAttribute('position', new Float32BufferAttribute([-1, -2, -3, 3, 2, 1], 3));
  return geometry;
}

describe('getGeometryBounds', () => {
  it('computes and stores a missing bounding box', () => {
    const geometry = createGeometry();
    const box = getGeometryBoundingBox(geometry);
    expect(geometry.boundingBox).toBe(box);
    expect(box.equals(new Box3(new Vector3(-1, -2, -3), new Vector3(3, 2, 1)))).toBe(true);
  });

  it('returns an existing bounding box without recomputing it', () => {
    const geometry = createGeometry();
    const existing = new Box3(new Vector3(5, 5, 5), new Vector3(6, 6, 6));
    geometry.boundingBox = existing;
    expect(getGeometryBoundingBox(geometry)).toBe(existing);
    expect(existing.min.x).toBe(5);
  });

  it('computes and stores a missing bounding sphere', () => {
    const geometry = createGeometry();
    const sphere = getGeometryBoundingSphere(geometry);
    expect(geometry.boundingSphere).toBe(sphere);
    expect(sphere.center.toArray()).toEqual([1, 0, -1]);
    expect(sphere.radius).toBeCloseTo(Math.sqrt(12));
  });

  it('returns an existing bounding sphere without recomputing it', () => {
    const geometry = createGeometry();
    const existing = new Sphere(new Vector3(9, 9, 9), 1);
    geometry.boundingSphere = existing;
    expect(getGeometryBoundingSphere(geometry)).toBe(existing);
    expect(existing.radius).toBe(1);
  });

  it('returns empty bounds for geometry without positions', () => {
    const geometry = new BufferGeometry();
    expect(getGeometryBoundingBox(geometry).isEmpty()).toBe(true);
    expect(getGeometryBoundingSphere(geometry).isEmpty()).toBe(true);
  });
});
