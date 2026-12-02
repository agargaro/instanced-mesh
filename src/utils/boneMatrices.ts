/** Writes `parent · compose(position, quaternion, scale)` as an affine column-major matrix. */
export function composeAffine(out: Float64Array, offset: number, parent: Float64Array, parentOffset: number,
  px: number, py: number, pz: number, qx: number, qy: number, qz: number, qw: number, sx: number, sy: number, sz: number): void {
  const x2 = qx + qx, y2 = qy + qy, z2 = qz + qz;
  const xx = qx * x2, xy = qx * y2, xz = qx * z2;
  const yy = qy * y2, yz = qy * z2, zz = qz * z2;
  const wx = qw * x2, wy = qw * y2, wz = qw * z2;
  const l0 = (1 - (yy + zz)) * sx, l1 = (xy + wz) * sx, l2 = (xz - wy) * sx;
  const l4 = (xy - wz) * sy, l5 = (1 - (xx + zz)) * sy, l6 = (yz + wx) * sy;
  const l8 = (xz + wy) * sz, l9 = (yz - wx) * sz, l10 = (1 - (xx + yy)) * sz;
  writeAffineProduct(out, offset, parent, parentOffset, l0, l1, l2, l4, l5, l6, l8, l9, l10, px, py, pz);
}

/** Writes `parent · local` as an affine column-major matrix; `local` is read as affine (`Matrix4.elements`). */
export function multiplyAffine(out: Float64Array, offset: number, parent: Float64Array, parentOffset: number, local: number[]): void {
  writeAffineProduct(out, offset, parent, parentOffset, local[0], local[1], local[2], local[4], local[5], local[6], local[8], local[9], local[10], local[12], local[13], local[14]);
}

function writeAffineProduct(out: Float64Array, offset: number, a: Float64Array, ao: number,
  b0: number, b1: number, b2: number, b4: number, b5: number, b6: number, b8: number, b9: number, b10: number, b12: number, b13: number, b14: number): void {
  const a0 = a[ao], a1 = a[ao + 1], a2 = a[ao + 2];
  const a4 = a[ao + 4], a5 = a[ao + 5], a6 = a[ao + 6];
  const a8 = a[ao + 8], a9 = a[ao + 9], a10 = a[ao + 10];
  out[offset] = a0 * b0 + a4 * b1 + a8 * b2;
  out[offset + 1] = a1 * b0 + a5 * b1 + a9 * b2;
  out[offset + 2] = a2 * b0 + a6 * b1 + a10 * b2;
  out[offset + 3] = 0;
  out[offset + 4] = a0 * b4 + a4 * b5 + a8 * b6;
  out[offset + 5] = a1 * b4 + a5 * b5 + a9 * b6;
  out[offset + 6] = a2 * b4 + a6 * b5 + a10 * b6;
  out[offset + 7] = 0;
  out[offset + 8] = a0 * b8 + a4 * b9 + a8 * b10;
  out[offset + 9] = a1 * b8 + a5 * b9 + a9 * b10;
  out[offset + 10] = a2 * b8 + a6 * b9 + a10 * b10;
  out[offset + 11] = 0;
  out[offset + 12] = a0 * b12 + a4 * b13 + a8 * b14 + a[ao + 12];
  out[offset + 13] = a1 * b12 + a5 * b13 + a9 * b14 + a[ao + 13];
  out[offset + 14] = a2 * b12 + a6 * b13 + a10 * b14 + a[ao + 14];
  out[offset + 15] = 1;
}

export function copyMatrix(out: Float64Array, offset: number, source: number[]): void {
  out[offset] = source[0];
  out[offset + 1] = source[1];
  out[offset + 2] = source[2];
  out[offset + 3] = source[3];
  out[offset + 4] = source[4];
  out[offset + 5] = source[5];
  out[offset + 6] = source[6];
  out[offset + 7] = source[7];
  out[offset + 8] = source[8];
  out[offset + 9] = source[9];
  out[offset + 10] = source[10];
  out[offset + 11] = source[11];
  out[offset + 12] = source[12];
  out[offset + 13] = source[13];
  out[offset + 14] = source[14];
  out[offset + 15] = source[15];
}

/** Writes the three rows of the affine bone matrix `world · inverse` (`Skeleton.boneMatrices` entry without its fourth row). */
export function writeBoneRows(out: Float32Array, offset: number, world: Float64Array, wo: number, inverse: number[]): void {
  const a0 = world[wo], a1 = world[wo + 1], a2 = world[wo + 2];
  const a4 = world[wo + 4], a5 = world[wo + 5], a6 = world[wo + 6];
  const a8 = world[wo + 8], a9 = world[wo + 9], a10 = world[wo + 10];
  const a12 = world[wo + 12], a13 = world[wo + 13], a14 = world[wo + 14];
  const b0 = inverse[0], b1 = inverse[1], b2 = inverse[2];
  const b4 = inverse[4], b5 = inverse[5], b6 = inverse[6];
  const b8 = inverse[8], b9 = inverse[9], b10 = inverse[10];
  const b12 = inverse[12], b13 = inverse[13], b14 = inverse[14];
  out[offset] = a0 * b0 + a4 * b1 + a8 * b2;
  out[offset + 1] = a0 * b4 + a4 * b5 + a8 * b6;
  out[offset + 2] = a0 * b8 + a4 * b9 + a8 * b10;
  out[offset + 3] = a0 * b12 + a4 * b13 + a8 * b14 + a12;
  out[offset + 4] = a1 * b0 + a5 * b1 + a9 * b2;
  out[offset + 5] = a1 * b4 + a5 * b5 + a9 * b6;
  out[offset + 6] = a1 * b8 + a5 * b9 + a9 * b10;
  out[offset + 7] = a1 * b12 + a5 * b13 + a9 * b14 + a13;
  out[offset + 8] = a2 * b0 + a6 * b1 + a10 * b2;
  out[offset + 9] = a2 * b4 + a6 * b5 + a10 * b6;
  out[offset + 10] = a2 * b8 + a6 * b9 + a10 * b10;
  out[offset + 11] = a2 * b12 + a6 * b13 + a10 * b14 + a14;
}

/** Writes the rows of a column-major matrix (16 values) as bone rows; its fourth row is ignored. */
export function writeRowsFromMatrix(out: Float32Array, offset: number, source: ArrayLike<number>, so: number): void {
  out[offset] = source[so];
  out[offset + 1] = source[so + 4];
  out[offset + 2] = source[so + 8];
  out[offset + 3] = source[so + 12];
  out[offset + 4] = source[so + 1];
  out[offset + 5] = source[so + 5];
  out[offset + 6] = source[so + 9];
  out[offset + 7] = source[so + 13];
  out[offset + 8] = source[so + 2];
  out[offset + 9] = source[so + 6];
  out[offset + 10] = source[so + 10];
  out[offset + 11] = source[so + 14];
}

/** Writes bone rows as a column-major matrix (16 values) with `0 0 0 1` as fourth row. */
export function writeMatrixFromRows(out: Float32Array | number[], offset: number, rows: Float32Array, ro: number): void {
  out[offset] = rows[ro];
  out[offset + 1] = rows[ro + 4];
  out[offset + 2] = rows[ro + 8];
  out[offset + 3] = 0;
  out[offset + 4] = rows[ro + 1];
  out[offset + 5] = rows[ro + 5];
  out[offset + 6] = rows[ro + 9];
  out[offset + 7] = 0;
  out[offset + 8] = rows[ro + 2];
  out[offset + 9] = rows[ro + 6];
  out[offset + 10] = rows[ro + 10];
  out[offset + 11] = 0;
  out[offset + 12] = rows[ro + 3];
  out[offset + 13] = rows[ro + 7];
  out[offset + 14] = rows[ro + 11];
  out[offset + 15] = 1;
}
