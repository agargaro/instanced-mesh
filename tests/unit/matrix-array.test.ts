import { describe, expect, it } from 'vitest';
import { Matrix4, Quaternion, Vector3 } from 'three';
import {
  applyInverseSimilarityToPoint, applyMatrixArrayToPoint, copyMatrixToAffineRows, getMaxScaleOnAxisFromArray, getUniformScaleSqFromArray,
  transformRowExtent, transformRowPoint, writeIdentityRows
} from '../../src/utils/matrixArray.js';
import { matrixItemSize, readRows, toRows, writeRows } from '../helpers/affineRows.js';

const transforms = [
  new Matrix4(),
  new Matrix4().compose(new Vector3(-4, 5, 0.5), new Quaternion().setFromAxisAngle(new Vector3(0, 1, 0), 0.7), new Vector3(-2, 3, 0.5)),
  new Matrix4().compose(new Vector3(0, 0, -9), new Quaternion().setFromAxisAngle(new Vector3(1, 0, 0), -1.1), new Vector3(0, 4, -1)),
  new Matrix4().compose(new Vector3(1, 2, 3), new Quaternion(0.2, -0.4, 0.1, 0.9).normalize(), new Vector3(0, 0, 0)),
  new Matrix4().makeShear(0.2, -0.3, 0.4, -0.5, 0.6, 0.7).setPosition(3, -2, 1)
];

/** Float32 affine rows at a nonzero component offset, as instance matrices are stored. */
function storeMatrices(offset: number): Float32Array {
  const array = new Float32Array(offset + transforms.length * matrixItemSize).fill(Number.NaN);
  for (let i = 0; i < transforms.length; i++) writeRows(transforms[i], array, offset + i * matrixItemSize);
  return array;
}

describe('getMaxScaleOnAxisFromArray', () => {
  it('equals Matrix4.getMaxScaleOnAxis for rotated, negative, nonuniform and zero scales at any offset', () => {
    const offset = 3;
    const array = storeMatrices(offset);
    for (let i = 0; i < transforms.length; i++) {
      const expected = readRows(array, offset + i * matrixItemSize).getMaxScaleOnAxis();
      expect(getMaxScaleOnAxisFromArray(array, offset + i * matrixItemSize)).toBe(expected);
    }
    expect(getMaxScaleOnAxisFromArray(toRows(new Matrix4().makeScale(-2, 0.5, 1.5)), 0)).toBe(2);
    expect(getMaxScaleOnAxisFromArray(toRows(new Matrix4().makeBasis(new Vector3(0, 3, 0), new Vector3(1, 0, 0), new Vector3(0, 0, 1))), 0)).toBe(3);
  });
});

describe('applyMatrixArrayToPoint', () => {
  it('equals Vector3.applyMatrix4 and writes only the first three elements', () => {
    const offset = 5;
    const array = storeMatrices(offset);
    const target = new Float64Array([7, 7, 7, 7, 7]);
    const points = [new Vector3(), new Vector3(0.5, -1.25, 2), new Vector3(-3, 4, -7.5)];
    for (let i = 0; i < transforms.length; i++) {
      const matrix = readRows(array, offset + i * matrixItemSize);
      for (const point of points) {
        const expected = point.clone().applyMatrix4(matrix);
        applyMatrixArrayToPoint(array, offset + i * matrixItemSize, point.x, point.y, point.z, target);
        expect(target[0]).toBeCloseTo(expected.x, 12);
        expect(target[1]).toBeCloseTo(expected.y, 12);
        expect(target[2]).toBeCloseTo(expected.z, 12);
        expect(Array.from(target.subarray(3))).toEqual([7, 7]);
      }
    }
  });
});

describe('transformRowPoint and transformRowExtent', () => {
  it('equal Vector3.applyMatrix4 per row and the rows of |A| e, also for negative, zero and sheared matrices', () => {
    const offset = 5;
    const array = storeMatrices(offset);
    const point = new Vector3(0.3, -2, 7);
    const extent = new Vector3(0.5, 2, 0);
    for (let i = 0; i < transforms.length; i++) {
      const rows = offset + i * matrixItemSize;
      const matrix = readRows(array, rows);
      const expected = point.clone().applyMatrix4(matrix).toArray();
      const e = matrix.elements;
      for (let row = 0; row < 3; row++) {
        expect(transformRowPoint(array, rows + row * 4, point.x, point.y, point.z)).toBe(expected[row]);
        const expectedExtent = Math.abs(e[row]) * extent.x + Math.abs(e[row + 4]) * extent.y + Math.abs(e[row + 8]) * extent.z;
        expect(transformRowExtent(array, rows + row * 4, extent.x, extent.y, extent.z)).toBe(expectedExtent);
      }
    }
  });
});

describe('writeIdentityRows', () => {
  it('writes identity rows from start to end only, for one row or several', () => {
    const array = new Float32Array(3 + 3 * matrixItemSize + 2).fill(9);
    const identity = Array.from(new Float32Array(toRows(new Matrix4())));
    writeIdentityRows(array, 3, 3 + matrixItemSize);
    expect(Array.from(array.subarray(3, 3 + matrixItemSize))).toEqual(identity);
    expect(Array.from(array.subarray(3 + matrixItemSize))).toEqual(new Array<number>(2 * matrixItemSize + 2).fill(9));
    writeIdentityRows(array, 3 + matrixItemSize, 3 + 3 * matrixItemSize);
    expect(Array.from(array.subarray(3, 3 + 3 * matrixItemSize))).toEqual([...identity, ...identity, ...identity]);
    expect(Array.from(array.subarray(0, 3))).toEqual([9, 9, 9]);
    expect(Array.from(array.subarray(3 + 3 * matrixItemSize))).toEqual([9, 9]);
    writeIdentityRows(array, 0, 0);
    expect(Array.from(array.subarray(0, 3))).toEqual([9, 9, 9]);
  });
});

describe('copyMatrixToAffineRows', () => {
  it('writes the three rows at the offset, leaves the surrounding elements and ignores the fourth row', () => {
    const offset = 7;
    const array = new Float32Array(offset + matrixItemSize + 2).fill(9);
    const matrix = transforms[1].clone();
    copyMatrixToAffineRows(array, offset, matrix.elements);
    expect(Array.from(array.subarray(offset, offset + matrixItemSize))).toEqual(Array.from(new Float32Array(toRows(matrix))));
    expect(Array.from(array.subarray(0, offset))).toEqual(new Array<number>(offset).fill(9));
    expect(Array.from(array.subarray(offset + matrixItemSize))).toEqual([9, 9]);
    const projective = matrix.clone();
    projective.elements[3] = 0.5;
    projective.elements[15] = 2;
    copyMatrixToAffineRows(array, offset, projective.elements);
    expect(Array.from(array.subarray(offset, offset + matrixItemSize))).toEqual(Array.from(new Float32Array(toRows(matrix))));
  });
});

describe('getUniformScaleSqFromArray', () => {
  it('returns the squared scale of rotations times a uniform scale and -1 for nonuniform scales and shear', () => {
    const rotation = new Quaternion().setFromAxisAngle(new Vector3(1, 2, -0.5).normalize(), 0.7);
    for (const scale of [1, 2.5, -0.4]) {
      const matrix = new Matrix4().compose(new Vector3(3, -4, 5), rotation, new Vector3(scale, scale, scale));
      expect(getUniformScaleSqFromArray(matrix.elements)).toBeCloseTo(scale * scale, 12);
    }
    expect(getUniformScaleSqFromArray(new Matrix4().makeScale(1, 2, 1).elements)).toBe(-1);
    expect(getUniformScaleSqFromArray(new Matrix4().makeScale(1, 1, 2).elements)).toBe(-1);
    const x = new Vector3(1, 0, 0), y = new Vector3(0, 1, 0), z = new Vector3(0, 0, 1);
    for (const basis of [[x, new Vector3(0.6, 0.8, 0), z], [x, y, new Vector3(0.6, 0, 0.8)], [x, y, new Vector3(0, 0.6, 0.8)]]) {
      expect(getUniformScaleSqFromArray(new Matrix4().makeBasis(basis[0], basis[1], basis[2]).elements)).toBe(-1);
    }
    expect(getUniformScaleSqFromArray(new Matrix4().makeScale(0, 0, 0).elements)).toBe(0);
  });
});

describe('applyInverseSimilarityToPoint', () => {
  it('matches the full inverse for rotations times a positive or negative uniform scale, also far from the origin', () => {
    const rotation = new Quaternion().setFromAxisAngle(new Vector3(1, 2, -0.5).normalize(), 0.7);
    const points = [new Vector3(0, 0, 0), new Vector3(3, -4, 5), new Vector3(1e4 + 0.25, -3e3, 5e3 - 7)];
    for (const scale of [1, 2.5, -0.4]) {
      for (const translation of [new Vector3(0, 0, 0), new Vector3(-6, 2, 9), new Vector3(1e4, -3e3, 5e3)]) {
        const world = new Matrix4().compose(translation, rotation, new Vector3(scale, scale, scale));
        const scaleSq = getUniformScaleSqFromArray(world.elements);
        const inverse = world.clone().invert();
        for (const point of points) {
          const target = new Float64Array(3).fill(Number.NaN);
          applyInverseSimilarityToPoint(world.elements, scaleSq, point.x, point.y, point.z, target);
          const expected = point.clone().applyMatrix4(inverse);
          const tolerance = 1e-9 * Math.max(1, point.length(), translation.length());
          expect(Math.abs(target[0] - expected.x)).toBeLessThanOrEqual(tolerance);
          expect(Math.abs(target[1] - expected.y)).toBeLessThanOrEqual(tolerance);
          expect(Math.abs(target[2] - expected.z)).toBeLessThanOrEqual(tolerance);
        }
      }
    }
  });
});
