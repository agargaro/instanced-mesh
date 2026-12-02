/** Returns the largest axis scale of the affine rows stored at a component offset, as `Matrix4.getMaxScaleOnAxis`. */
export function getMaxScaleOnAxisFromArray(array: ArrayLike<number>, offset: number): number {
  const te0 = array[offset];
  const te1 = array[offset + 4];
  const te2 = array[offset + 8];
  const te4 = array[offset + 1];
  const te5 = array[offset + 5];
  const te6 = array[offset + 9];
  const te8 = array[offset + 2];
  const te9 = array[offset + 6];
  const te10 = array[offset + 10];
  const scaleXSq = te0 * te0 + te1 * te1 + te2 * te2;
  const scaleYSq = te4 * te4 + te5 * te5 + te6 * te6;
  const scaleZSq = te8 * te8 + te9 * te9 + te10 * te10;
  return Math.sqrt(Math.max(scaleXSq, scaleYSq, scaleZSq));
}

/** One coordinate of the point under the affine row at `row`, summed in the order of `Vector3.applyMatrix4`. */
export function transformRowPoint(array: ArrayLike<number>, row: number, x: number, y: number, z: number): number {
  return array[row] * x + array[row + 1] * y + array[row + 2] * z + array[row + 3];
}

/** Half extent along one axis of a box under the affine row at `row` (Arvo). */
export function transformRowExtent(array: ArrayLike<number>, row: number, x: number, y: number, z: number): number {
  return Math.abs(array[row]) * x + Math.abs(array[row + 1]) * y + Math.abs(array[row + 2]) * z;
}

/** Writes the point transformed by the affine rows stored at a component offset into `target[0..2]`, as `Vector3.applyMatrix4`. */
export function applyMatrixArrayToPoint(array: ArrayLike<number>, offset: number, x: number, y: number, z: number, target: Float64Array): void {
  target[0] = array[offset] * x + array[offset + 1] * y + array[offset + 2] * z + array[offset + 3];
  target[1] = array[offset + 4] * x + array[offset + 5] * y + array[offset + 6] * z + array[offset + 7];
  target[2] = array[offset + 8] * x + array[offset + 9] * y + array[offset + 10] * z + array[offset + 11];
}

/** Writes the three affine rows of a column-major matrix at `offset`, as instance matrices are stored. */
export function copyMatrixToAffineRows(array: Float32Array, offset: number, e: number[]): void {
  array[offset] = e[0];
  array[offset + 1] = e[4];
  array[offset + 2] = e[8];
  array[offset + 3] = e[12];
  array[offset + 4] = e[1];
  array[offset + 5] = e[5];
  array[offset + 6] = e[9];
  array[offset + 7] = e[13];
  array[offset + 8] = e[2];
  array[offset + 9] = e[6];
  array[offset + 10] = e[10];
  array[offset + 11] = e[14];
}

/** Writes identity affine rows between the element offsets `start` and `end`. */
export function writeIdentityRows(out: Float32Array, start: number, end: number): void {
  for (let offset = start; offset < end; offset += 12) {
    out[offset] = 1;
    out[offset + 1] = 0;
    out[offset + 2] = 0;
    out[offset + 3] = 0;
    out[offset + 4] = 0;
    out[offset + 5] = 1;
    out[offset + 6] = 0;
    out[offset + 7] = 0;
    out[offset + 8] = 0;
    out[offset + 9] = 0;
    out[offset + 10] = 1;
    out[offset + 11] = 0;
  }
}

/** Squared scale of the upper 3x3 of a column-major matrix that is a rotation times a uniform scale (within `1e-10`), `-1` otherwise. */
export function getUniformScaleSqFromArray(array: ArrayLike<number>): number {
  const te0 = array[0], te1 = array[1], te2 = array[2];
  const te4 = array[4], te5 = array[5], te6 = array[6];
  const te8 = array[8], te9 = array[9], te10 = array[10];
  const scaleSq = te0 * te0 + te1 * te1 + te2 * te2;
  const tolerance = scaleSq * 1e-10;
  if (Math.abs(te4 * te4 + te5 * te5 + te6 * te6 - scaleSq) > tolerance || Math.abs(te8 * te8 + te9 * te9 + te10 * te10 - scaleSq) > tolerance) return -1;
  if (Math.abs(te0 * te4 + te1 * te5 + te2 * te6) > tolerance || Math.abs(te0 * te8 + te1 * te9 + te2 * te10) > tolerance
    || Math.abs(te4 * te8 + te5 * te9 + te6 * te10) > tolerance) return -1;
  return scaleSq;
}

/**
 * Writes the point in the local space of a rotation, uniform scale and translation into `target[0..2]`, without inverting the matrix.
 * @param scaleSq From `getUniformScaleSqFromArray`.
 */
export function applyInverseSimilarityToPoint(array: ArrayLike<number>, scaleSq: number, x: number, y: number, z: number, target: Float64Array): void {
  const dx = x - array[12];
  const dy = y - array[13];
  const dz = z - array[14];

  target[0] = (array[0] * dx + array[1] * dy + array[2] * dz) / scaleSq;
  target[1] = (array[4] * dx + array[5] * dy + array[6] * dz) / scaleSq;
  target[2] = (array[8] * dx + array[9] * dy + array[10] * dz) / scaleSq;
}
