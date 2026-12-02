import { describe, expect, it } from 'vitest';
import { Euler, Matrix4, Quaternion, Vector3 } from 'three';
import { decomposeTRS, decomposeTRSFromArray } from '../../src/utils/decomposeTRS.js';
import { matrixItemSize, writeRows } from '../helpers/affineRows.js';

describe('TRS decomposition', () => {
  for (const ArrayType of [Array, Float32Array, Float64Array]) {
    it(`reconstructs signed and collapsed TRS from ${ArrayType.name} at sparse IDs`, () => {
      const array = new ArrayType(96 * matrixItemSize).fill(NaN);
      const position = new Vector3();
      const quaternion = new Quaternion();
      const scale = new Vector3();
      const matrixPosition = new Vector3();
      const matrixQuaternion = new Quaternion();
      const matrixScale = new Vector3();
      const reconstructed = new Matrix4();
      const matrix = new Matrix4();
      const sourcePosition = new Vector3(12, -7, 0.25);
      const sourceRotation = new Quaternion();
      let k = 0;
      for (const angles of [[0, 0, 0], [0.3, -0.7, 1.2], [Math.PI / 2, 0, 0]]) {
        sourceRotation.setFromEuler(new Euler(angles[0], angles[1], angles[2]));
        for (const sx of [-2, 0, 2]) for (const sy of [-3, 0, 3]) for (const sz of [-0.5, 0, 0.5]) {
          matrix.compose(sourcePosition, sourceRotation, new Vector3(sx, sy, sz));
          decomposeTRS(matrix, matrixPosition, matrixQuaternion, matrixScale);
          // Each matrix at its own ID (95 first, 0 at k = 13), between slots of other matrices and NaN.
          const id = (k++ * 37 + 95) % 96;
          writeRows(matrix, array, id * matrixItemSize);
          decomposeTRSFromArray(array, id, position, quaternion, scale);
          if (ArrayType !== Float32Array) {
            expect(position).toEqual(matrixPosition);
            expect(quaternion).toEqual(matrixQuaternion);
            expect(scale).toEqual(matrixScale);
          }
          reconstructed.compose(position, quaternion, scale);
          for (let i = 0; i < 16; i++) expect(reconstructed.elements[i]).toBeCloseTo(matrix.elements[i], 5);
          expect(quaternion.length()).toBeCloseTo(1, 6);
          decomposeTRS(matrix, position, quaternion, scale);
          reconstructed.compose(position, quaternion, scale);
          for (let i = 0; i < 16; i++) expect(reconstructed.elements[i]).toBeCloseTo(matrix.elements[i], 12);
        }
      }
    });
  }

  it('reads the source array without writing it', () => {
    const array = new Float32Array(3 * matrixItemSize).fill(NaN);
    writeRows(new Matrix4().compose(new Vector3(1, 2, 3), new Quaternion(0.1, 0.2, 0.3, 0.9).normalize(), new Vector3(-2, 0, 4)), array, matrixItemSize);
    const original = array.slice();
    decomposeTRSFromArray(array, 1, new Vector3(), new Quaternion(), new Vector3());
    expect(array).toEqual(original);
  });

  it('uses IDs relative to a typed-array view and resets reused output targets', () => {
    const backing = new Float32Array(64);
    const array = backing.subarray(16, 48);
    writeRows(new Matrix4().makeTranslation(3, 4, 5), array, matrixItemSize);
    const position = new Vector3();
    const quaternion = new Quaternion();
    const scale = new Vector3();
    decomposeTRSFromArray(array, 1, position, quaternion, scale);
    expect(position.toArray()).toEqual([3, 4, 5]);
    decomposeTRSFromArray(array, 0, position, quaternion, scale);
    expect(position.toArray()).toEqual([0, 0, 0]);
    expect(scale.toArray()).toEqual([0, 0, 0]);
    expect(quaternion.toArray()).toEqual([0, 0, 0, 1]);
  });
});
