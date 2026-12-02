import type { Box3, BufferGeometry } from 'three';
import type { SkinAttribute as Attribute } from './skinAttributes.js';

/** @internal */
export interface SkinVertices {
  count: number;
  targetCount: number;
  relative: boolean;
  positions: Float64Array;
  targets: Float64Array;
  offsets: Int32Array;
  weights: Float64Array;
}

const noTargets: Attribute[] = [];

/** @internal Expands the pose-space `box` by every vertex skinned with `poseCount` poses, morph targets included. */
export function expandByGeometry(box: Box3, geometry: BufferGeometry, rows: Float32Array, offset: number, poseCount: number,
  poseSize: number, bind: number[]): void {
  const skinIndex = geometry.getAttribute('skinIndex') as Attribute | undefined;
  const skinWeight = geometry.getAttribute('skinWeight') as Attribute | undefined;

  if (skinIndex === undefined || skinWeight === undefined) return;

  const vertices = extractSkinVertices(geometry, skinIndex, skinWeight, bind);

  for (let k = 0; k < poseCount; k++) {
    expandByPose(box, vertices, rows, offset + k * poseSize);
  }
}

/** @internal Bind-space positions and targets, influence row offsets and weights of a skinned geometry. */
export function extractSkinVertices(geometry: BufferGeometry, skinIndex: Attribute, skinWeight: Attribute, bind: number[]): SkinVertices {
  const position = geometry.getAttribute('position');
  const targets = geometry.morphAttributes.position ?? noTargets;
  const count = position.count;
  const targetCount = targets.length;
  const relative = geometry.morphTargetsRelative;
  const vertices: SkinVertices = {
    count, targetCount, relative, positions: new Float64Array(count * 3), targets: new Float64Array(count * targetCount * 3),
    offsets: new Int32Array(count * 4), weights: new Float64Array(count * 4)
  };

  writeBindPositions(vertices.positions, 0, 3, position, 1, bind);
  for (let t = 0; t < targetCount; t++) {
    writeBindPositions(vertices.targets, t * 3, targetCount * 3, targets[t], relative ? 0 : 1, bind);
  }

  writeInfluences(vertices, skinIndex, skinWeight);

  return vertices;
}

function writeBindPositions(out: Float64Array, offset: number, stride: number, attribute: Attribute, w: number, bind: number[]): void {
  for (let v = 0, l = attribute.count; v < l; v++) {
    const x = attribute.getX(v), y = attribute.getY(v), z = attribute.getZ(v);
    const o = offset + v * stride;

    out[o] = bind[0] * x + bind[4] * y + bind[8] * z + bind[12] * w;
    out[o + 1] = bind[1] * x + bind[5] * y + bind[9] * z + bind[13] * w;
    out[o + 2] = bind[2] * x + bind[6] * y + bind[10] * z + bind[14] * w;
  }
}

function writeInfluences(vertices: SkinVertices, skinIndex: Attribute, skinWeight: Attribute): void {
  const offsets = vertices.offsets;
  const weights = vertices.weights;

  for (let v = 0, l = vertices.count; v < l; v++) {
    for (let k = 0; k < 4; k++) {
      const weight = skinWeight.getComponent(v, k);

      offsets[v * 4 + k] = weight === 0 ? -1 : skinIndex.getComponent(v, k) * 12;
      weights[v * 4 + k] = weight;
    }
  }
}

function expandByPose(box: Box3, vertices: SkinVertices, rows: Float32Array, rowsOffset: number): void {
  const positions = vertices.positions;
  const targets = vertices.targets;
  const offsets = vertices.offsets;
  const weights = vertices.weights;
  let minX = box.min.x, minY = box.min.y, minZ = box.min.z;
  let maxX = box.max.x, maxY = box.max.y, maxZ = box.max.z;

  for (let v = 0, l = vertices.count; v < l; v++) {
    let m0 = 0, m1 = 0, m2 = 0, m3 = 0, m4 = 0, m5 = 0, m6 = 0, m7 = 0, m8 = 0, m9 = 0, m10 = 0, m11 = 0;

    for (let k = v * 4, e = k + 4; k < e; k++) {
      const row = offsets[k];

      if (row === -1) continue;

      const weight = weights[k];
      const o = rowsOffset + row;

      m0 += weight * rows[o];
      m1 += weight * rows[o + 1];
      m2 += weight * rows[o + 2];
      m3 += weight * rows[o + 3];
      m4 += weight * rows[o + 4];
      m5 += weight * rows[o + 5];
      m6 += weight * rows[o + 6];
      m7 += weight * rows[o + 7];
      m8 += weight * rows[o + 8];
      m9 += weight * rows[o + 9];
      m10 += weight * rows[o + 10];
      m11 += weight * rows[o + 11];
    }

    const x = positions[v * 3], y = positions[v * 3 + 1], z = positions[v * 3 + 2];
    const sx = m0 * x + m1 * y + m2 * z + m3;
    const sy = m4 * x + m5 * y + m6 * z + m7;
    const sz = m8 * x + m9 * y + m10 * z + m11;
    let lowX = sx, lowY = sy, lowZ = sz, highX = sx, highY = sy, highZ = sz;

    const targetSize = vertices.targetCount * 3;
    const translation = vertices.relative ? 0 : 1;

    for (let t = v * targetSize, e = t + targetSize; t < e; t += 3) {
      const tx = targets[t], ty = targets[t + 1], tz = targets[t + 2];
      const ax = m0 * tx + m1 * ty + m2 * tz + m3 * translation;
      const ay = m4 * tx + m5 * ty + m6 * tz + m7 * translation;
      const az = m8 * tx + m9 * ty + m10 * tz + m11 * translation;

      if (translation === 0) {
        lowX += ax < 0 ? ax : 0;
        highX += ax > 0 ? ax : 0;
        lowY += ay < 0 ? ay : 0;
        highY += ay > 0 ? ay : 0;
        lowZ += az < 0 ? az : 0;
        highZ += az > 0 ? az : 0;
        continue;
      }

      if (ax < lowX) {
        lowX = ax;
      }

      if (ax > highX) {
        highX = ax;
      }

      if (ay < lowY) {
        lowY = ay;
      }

      if (ay > highY) {
        highY = ay;
      }

      if (az < lowZ) {
        lowZ = az;
      }

      if (az > highZ) {
        highZ = az;
      }
    }

    if (lowX < minX) {
      minX = lowX;
    }

    if (highX > maxX) {
      maxX = highX;
    }

    if (lowY < minY) {
      minY = lowY;
    }

    if (highY > maxY) {
      maxY = highY;
    }

    if (lowZ < minZ) {
      minZ = lowZ;
    }

    if (highZ > maxZ) {
      maxZ = highZ;
    }
  }

  box.min.set(minX, minY, minZ);
  box.max.set(maxX, maxY, maxZ);
}
