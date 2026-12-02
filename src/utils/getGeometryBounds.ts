import { Box3, Sphere } from 'three';
import type { BufferGeometry } from 'three';

/** Returns the geometry bounding box, computing it when missing. */
export function getGeometryBoundingBox(geometry: BufferGeometry): Box3 {
  let box = geometry.boundingBox;
  if (box === null) {
    box = geometry.boundingBox = new Box3();
    geometry.computeBoundingBox();
  }
  return box;
}

/** Returns the geometry bounding sphere, computing it when missing. */
export function getGeometryBoundingSphere(geometry: BufferGeometry): Sphere {
  let sphere = geometry.boundingSphere;
  if (sphere === null) {
    sphere = geometry.boundingSphere = new Sphere();
    geometry.computeBoundingSphere();
  }
  return sphere;
}
