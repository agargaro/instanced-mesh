import type { BufferGeometry } from 'three';
import { getGeometryBoundingSphere } from './getGeometryBounds.js';

/** Tests whether the bounding sphere is centered exactly at the origin. */
export function isGeometryCentered(geometry: BufferGeometry): boolean {
  const center = getGeometryBoundingSphere(geometry).center;
  return center.x === 0 && center.y === 0 && center.z === 0;
}
