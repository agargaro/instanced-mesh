import { getMaxScaleOnAxisFromArray, transformRowExtent, transformRowPoint } from './matrixArray.js';

/** At least one float32 ulp, so a stored value stays outside the value computed in doubles. */
const roundingGrowth = 2 ** -23;
/** Absolute outward growth: one subnormal float32 step, which keeps values below the normal range (and zeros) conservative. */
const smallestStep = 2 ** -149;

/** Writes the box (`minX maxX minY maxY minZ maxZ`) of a centered box under the affine rows at `offset`, conservative once stored as float32. */
// eslint-disable-next-line max-params -- hot path: per BVH leaf in builds and moves; per-element utilities take numbers
export function writeTransformedBox(
  matrices: Float32Array, offset: number, centerX: number, centerY: number, centerZ: number, extentX: number, extentY: number,
  extentZ: number, box: Float32Array | Float64Array
): void {
  const x = transformRowPoint(matrices, offset, centerX, centerY, centerZ);
  const y = transformRowPoint(matrices, offset + 4, centerX, centerY, centerZ);
  const z = transformRowPoint(matrices, offset + 8, centerX, centerY, centerZ);
  const halfX = transformRowExtent(matrices, offset, extentX, extentY, extentZ);
  const halfY = transformRowExtent(matrices, offset + 4, extentX, extentY, extentZ);
  const halfZ = transformRowExtent(matrices, offset + 8, extentX, extentY, extentZ);

  box[0] = roundDown(x - halfX);
  box[1] = roundUp(x + halfX);
  box[2] = roundDown(y - halfY);
  box[3] = roundUp(y + halfY);
  box[4] = roundDown(z - halfZ);
  box[5] = roundUp(z + halfZ);
}

/** Writes the box of a sphere centered at the origin under the affine rows at `offset`, as `writeTransformedBox`. */
export function writeSphereBox(matrices: Float32Array, offset: number, radius: number, box: Float32Array | Float64Array): void {
  const scaledRadius = radius * getMaxScaleOnAxisFromArray(matrices, offset);
  const x = matrices[offset + 3];
  const y = matrices[offset + 7];
  const z = matrices[offset + 11];

  box[0] = roundDown(x - scaledRadius);
  box[1] = roundUp(x + scaledRadius);
  box[2] = roundDown(y - scaledRadius);
  box[3] = roundUp(y + scaledRadius);
  box[4] = roundDown(z - scaledRadius);
  box[5] = roundUp(z + scaledRadius);
}

function roundDown(value: number): number {
  return value - Math.abs(value) * roundingGrowth - smallestStep;
}

function roundUp(value: number): number {
  return value + Math.abs(value) * roundingGrowth + smallestStep;
}
