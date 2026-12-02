import { Matrix4 } from 'three';

/** Values stored per instance matrix: three affine rows of four floats. */
export const matrixItemSize = 12;

/** Index in `Matrix4.elements` (column-major) of each stored row value: `m00 m01 m02 tx`, `m10 m11 m12 ty`, `m20 m21 m22 tz`. */
const elementIndices = [0, 4, 8, 12, 1, 5, 9, 13, 2, 6, 10, 14];

/** Writes the three affine rows of `matrix` at `offset`, as instance matrices are stored. Independent of the code under test. */
export function writeRows(matrix: Matrix4, array: { [index: number]: number }, offset: number): void {
  const elements = matrix.elements;
  for (let i = 0; i < matrixItemSize; i++) array[offset + i] = elements[elementIndices[i]];
}

/** Reads the three affine rows stored at `offset` into `target`, with `0 0 0 1` as fourth row. */
export function readRows(array: ArrayLike<number>, offset: number, target = new Matrix4()): Matrix4 {
  const elements = target.elements;
  for (let i = 0; i < matrixItemSize; i++) elements[elementIndices[i]] = array[offset + i];
  elements[3] = 0;
  elements[7] = 0;
  elements[11] = 0;
  elements[15] = 1;
  return target;
}

/** Stored rows of `matrix` as a plain array. */
export function toRows(matrix: Matrix4): number[] {
  const rows = new Array<number>(matrixItemSize);
  writeRows(matrix, rows, 0);
  return rows;
}
