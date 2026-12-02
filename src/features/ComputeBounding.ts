import { Box3, Sphere } from 'three';
import type { Vector3 } from 'three';
import { InstancedMesh2 } from '../core/InstancedMesh2.js';
import { isGeometryCentered } from '../utils/isGeometryCentered.js';
import { getMaxScaleOnAxisFromArray, transformRowExtent, transformRowPoint } from '../utils/matrixArray.js';
import './LOD.js';
import './MorphAnimation.js';
import './Skinning.js';

declare module '../core/InstancedMesh2.js' {
  interface InstancedMesh2 {
    computeBoundingBox(): void;
    computeBoundingSphere(): void;
  }
}

InstancedMesh2.prototype.computeBoundingBox = function (this: InstancedMesh2) {
  const owner = this._instanceOwner;
  const geometryBox = this.getCullingBox();
  const boundingBox = this.boundingBox ??= new Box3();

  if (geometryBox.isEmpty()) {
    boundingBox.makeEmpty();
    return;
  }

  writeInstancesBox(boundingBox, geometryBox, this._matrixBuffer.array, this._availabilityArray, owner._instanceIdEnd);
};

InstancedMesh2.prototype.computeBoundingSphere = function (this: InstancedMesh2) {
  const owner = this._instanceOwner;
  const geometrySphere = this.getCullingSphere();
  const boundingSphere = this.boundingSphere ??= new Sphere();

  if (geometrySphere.isEmpty()) {
    boundingSphere.makeEmpty();
    return;
  }

  const centered = this.usesAnimatedBounds() ? isOrigin(geometrySphere.center) : isGeometryCentered(this.geometry);

  writeInstancesSphere(boundingSphere, geometrySphere, centered, this._matrixBuffer.array, this._availabilityArray, owner._instanceIdEnd);
};

// eslint-disable-next-line max-lines-per-function -- hot path: one pass over availability and matrices, extrema kept in locals
function writeInstancesBox(target: Box3, geometryBox: Box3, matrices: Float32Array, availability: boolean[], end: number): void {
  const geometryMin = geometryBox.min;
  const geometryMax = geometryBox.max;
  const centerX = (geometryMin.x + geometryMax.x) * 0.5;
  const centerY = (geometryMin.y + geometryMax.y) * 0.5;
  const centerZ = (geometryMin.z + geometryMax.z) * 0.5;
  const extentX = (geometryMax.x - geometryMin.x) * 0.5;
  const extentY = (geometryMax.y - geometryMin.y) * 0.5;
  const extentZ = (geometryMax.z - geometryMin.z) * 0.5;
  let minX = Infinity, minY = Infinity, minZ = Infinity;
  let maxX = -Infinity, maxY = -Infinity, maxZ = -Infinity;

  for (let id = 0; id < end; id++) {
    if (!availability[id * 2 + 1]) continue;

    const offset = id * 12;
    const x = transformRowPoint(matrices, offset, centerX, centerY, centerZ);
    const y = transformRowPoint(matrices, offset + 4, centerX, centerY, centerZ);
    const z = transformRowPoint(matrices, offset + 8, centerX, centerY, centerZ);
    const halfX = transformRowExtent(matrices, offset, extentX, extentY, extentZ);
    const halfY = transformRowExtent(matrices, offset + 4, extentX, extentY, extentZ);
    const halfZ = transformRowExtent(matrices, offset + 8, extentX, extentY, extentZ);

    if (x - halfX < minX) {
      minX = x - halfX;
    }

    if (y - halfY < minY) {
      minY = y - halfY;
    }

    if (z - halfZ < minZ) {
      minZ = z - halfZ;
    }

    if (x + halfX > maxX) {
      maxX = x + halfX;
    }

    if (y + halfY > maxY) {
      maxY = y + halfY;
    }

    if (z + halfZ > maxZ) {
      maxZ = z + halfZ;
    }
  }

  target.min.set(minX, minY, minZ);
  target.max.set(maxX, maxY, maxZ);
}

// eslint-disable-next-line max-lines-per-function, complexity -- hot path: per-instance union kept in locals
function writeInstancesSphere(target: Sphere, geometrySphere: Sphere, centered: boolean, matrices: Float32Array, availability: boolean[], end: number): void {
  const sourceCenter = geometrySphere.center;
  const sourceX = sourceCenter.x;
  const sourceY = sourceCenter.y;
  const sourceZ = sourceCenter.z;
  const sourceRadius = geometrySphere.radius;
  let centerX = 0, centerY = 0, centerZ = 0, radius = -1;

  for (let id = 0; id < end; id++) {
    if (!availability[id * 2 + 1]) continue;

    const offset = id * 12;
    const x = centered ? matrices[offset + 3] : transformRowPoint(matrices, offset, sourceX, sourceY, sourceZ);
    const y = centered ? matrices[offset + 7] : transformRowPoint(matrices, offset + 4, sourceX, sourceY, sourceZ);
    const z = centered ? matrices[offset + 11] : transformRowPoint(matrices, offset + 8, sourceX, sourceY, sourceZ);
    const instanceRadius = sourceRadius * getMaxScaleOnAxisFromArray(matrices, offset);

    if (radius === Infinity) continue;

    if (radius < 0 || instanceRadius === Infinity) {
      centerX = x;
      centerY = y;
      centerZ = z;
      radius = instanceRadius;
      continue;
    }

    const dx = x - centerX;
    const dy = y - centerY;
    const dz = z - centerZ;
    const distanceSquared = dx * dx + dy * dy + dz * dz;
    const radiusDifference = radius - instanceRadius;
    const overflows = distanceSquared === Infinity;
    const overflowDistance = overflows ? Math.hypot(dx, dy, dz) : 0;
    const contained = overflows ? overflowDistance <= Math.abs(radiusDifference) : distanceSquared <= radiusDifference * radiusDifference;

    if (contained) {
      if (radiusDifference >= 0) continue;

      centerX = x;
      centerY = y;
      centerZ = z;
      radius = instanceRadius;
      continue;
    }

    const distance = overflows ? overflowDistance : Math.sqrt(distanceSquared);
    const expansion = (distance - radiusDifference) * 0.5;
    const factor = expansion / distance;

    centerX += dx * factor;
    centerY += dy * factor;
    centerZ += dz * factor;
    radius += expansion;
  }

  target.center.set(centerX, centerY, centerZ);
  target.radius = radius;
}

function isOrigin(point: Vector3): boolean {
  return point.x === 0 && point.y === 0 && point.z === 0;
}
