import { describe, expect, it } from 'vitest';
import { Box3, Matrix4, Quaternion, Vector3 } from 'three';
import { writeSphereBox, writeTransformedBox } from '../../src/utils/conservativeBoxes.js';
import { matrixItemSize, readRows, writeRows } from '../helpers/affineRows.js';

const transforms = [
  new Matrix4(),
  new Matrix4().compose(new Vector3(-4, 5, 0.5), new Quaternion().setFromAxisAngle(new Vector3(0, 1, 0), 0.7), new Vector3(-2, 3, 0.5)),
  new Matrix4().compose(new Vector3(1e4 + 0.1, -3e3, 5e3), new Quaternion(0.2, -0.4, 0.1, 0.9).normalize(), new Vector3(1.5, 1.5, 1.5)),
  new Matrix4().compose(new Vector3(0, 0, -9), new Quaternion().setFromAxisAngle(new Vector3(1, 0, 0), -1.1), new Vector3(0, 4, -1))
];

/** Float32 affine rows of every transform after `offset` elements, as instance matrices are stored. */
function storeMatrices(offset: number): Float32Array {
  const array = new Float32Array(offset + transforms.length * matrixItemSize).fill(Number.NaN);
  for (let i = 0; i < transforms.length; i++) writeRows(transforms[i], array, offset + i * matrixItemSize);
  return array;
}

/** Box of the eight transformed corners, in doubles, with the float32 matrix: the exact box of the transformed box. */
function cornerBox(matrix: Matrix4, center: Vector3, extent: Vector3): Box3 {
  const box = new Box3();
  for (let corner = 0; corner < 8; corner++) {
    const point = new Vector3(
      center.x + ((corner & 1) === 0 ? -extent.x : extent.x),
      center.y + ((corner & 2) === 0 ? -extent.y : extent.y),
      center.z + ((corner & 4) === 0 ? -extent.z : extent.z)
    );
    box.expandByPoint(point.applyMatrix4(matrix));
  }
  return box;
}

/** The stored box `minX maxX minY maxY minZ maxZ` contains `expected` and exceeds it by at most `slack` per side. */
function expectConservative(stored: Float32Array, expected: Box3, slack: number): void {
  const min = expected.min.toArray();
  const max = expected.max.toArray();
  for (let axis = 0; axis < 3; axis++) {
    expect(stored[axis * 2]).toBeLessThanOrEqual(min[axis]);
    expect(stored[axis * 2 + 1]).toBeGreaterThanOrEqual(max[axis]);
    expect(min[axis] - stored[axis * 2]).toBeLessThanOrEqual(slack * Math.max(1, Math.abs(min[axis])));
    expect(stored[axis * 2 + 1] - max[axis]).toBeLessThanOrEqual(slack * Math.max(1, Math.abs(max[axis])));
  }
}

describe('writeTransformedBox', () => {
  it('writes a float32 box containing the transformed corners, also with negative, zero and far transforms', () => {
    const offset = 5;
    const matrices = storeMatrices(offset);
    const center = new Vector3(0.3, -0.2, 0.1);
    const extent = new Vector3(0.4, 1.5, 2);
    for (let i = 0; i < transforms.length; i++) {
      const rows = offset + i * matrixItemSize;
      const stored = new Float32Array(6);
      writeTransformedBox(matrices, rows, center.x, center.y, center.z, extent.x, extent.y, extent.z, stored);
      expectConservative(stored, cornerBox(readRows(matrices, rows), center, extent), 2 ** -20);
    }
  });

  it('writes the doubles before float32 rounding into a Float64Array', () => {
    const matrices = storeMatrices(0);
    const box = new Float64Array(6);
    writeTransformedBox(matrices, matrixItemSize, 0, 0, 0, 1, 1, 1, box);
    const expected = cornerBox(readRows(matrices, matrixItemSize), new Vector3(), new Vector3(1, 1, 1));
    expect(box[0]).toBeLessThan(expected.min.x);
    expect(box[1]).toBeGreaterThan(expected.max.x);
  });
});

describe('writeSphereBox', () => {
  it('writes a float32 box containing the sphere scaled by the largest axis scale around the translation', () => {
    const matrices = storeMatrices(3);
    const radius = 1.75;
    for (let i = 0; i < transforms.length; i++) {
      const matrix = readRows(matrices, 3 + i * matrixItemSize);
      const stored = new Float32Array(6);
      writeSphereBox(matrices, 3 + i * matrixItemSize, radius, stored);
      const scaledRadius = radius * matrix.getMaxScaleOnAxis();
      const center = new Vector3().setFromMatrixPosition(matrix);
      const expected = new Box3(center.clone().subScalar(scaledRadius), center.clone().addScalar(scaledRadius));
      expectConservative(stored, expected, 2 ** -20);
    }
  });
});

/** Double values around float32 rounding hazards: zeros, subnormals, values below the float32 range, binade boundaries, doubles next to float32 values and midpoints. */
function roundingHazards(): number[] {
  const values = [0, -0, 1e-45, 1e-50, 2 ** -149, 2 ** -150, 3 * 2 ** -150, 2 ** -126, 2 ** -126 - 2 ** -149, 1.17e-38, 0.1, 1 / 3, 3e38];
  for (let exponent = -140; exponent <= 120; exponent += 3) {
    const value = 2 ** exponent;
    const above = Math.fround(value * (1 + 2 ** -23));
    values.push(value, value * (1 + 2 ** -52), value * (1 - 2 ** -53), (value + above) / 2, Math.fround(value * 1.7), Math.fround(value * 1.7) * (1 + 2 ** -52));
  }
  const count = values.length;
  for (let i = 0; i < count; i++) values.push(-values[i]);
  return values;
}

/** Stored bounds lie outside the double value by at most `2.5` float32 ulps (normal range) or a few subnormal steps. */
function outwardLimit(value: number): number {
  return Math.abs(value) * 1.25 * 2 ** -22 + 2 ** -147;
}

describe('float32 outward rounding', () => {
  it('stores zeros, subnormals, binade boundaries and midpoints inside float32 boxes no wider than 2.5 ulps', () => {
    const identity = new Float32Array(matrixItemSize);
    const translated = new Float32Array(matrixItemSize);
    const box = new Float32Array(6);
    const sphereBox = new Float32Array(6);
    writeRows(new Matrix4(), identity, 0);
    for (const value of roundingHazards()) {
      writeTransformedBox(identity, 0, value, value, value, 0, 0, 0, box);
      writeRows(new Matrix4().makeTranslation(value, value, value), translated, 0);
      const translation = translated[3];
      writeSphereBox(translated, 0, 0, sphereBox);
      const label = String(value);
      for (let axis = 0; axis < 3; axis++) {
        expect(box[axis * 2], label).toBeLessThanOrEqual(value);
        expect(box[axis * 2 + 1], label).toBeGreaterThanOrEqual(value);
        expect(value - box[axis * 2], label).toBeLessThanOrEqual(outwardLimit(value));
        expect(box[axis * 2 + 1] - value, label).toBeLessThanOrEqual(outwardLimit(value));
        expect(sphereBox[axis * 2], label).toBeLessThanOrEqual(translation);
        expect(sphereBox[axis * 2 + 1], label).toBeGreaterThanOrEqual(translation);
        expect(translation - sphereBox[axis * 2], label).toBeLessThanOrEqual(outwardLimit(translation));
      }
    }
  });
});
