import { DataTexture, FloatType, HalfFloatType, RGBAFormat } from 'three';

/** Texels per row of every frame texture (a power of two): the minimum `MAX_TEXTURE_SIZE` of WebGL2. */
export const bakeTextureWidth = 2048;
/** `log2(bakeTextureWidth)`: texel rows are `texel >> bakeTextureShift`, columns `texel & (bakeTextureWidth - 1)`. */
export const bakeTextureShift = 11;
export const bakeTextureTexels = bakeTextureWidth * bakeTextureWidth;
export const bakeRowValues = bakeTextureWidth * 4;
/** Float and half float, so a binding keeps its sample type. Never disposed. */
let emptyTexture: DataTexture | null = null;
let emptyHalfTexture: DataTexture | null = null;

export function isPrecision(value: unknown): boolean {
  return value === 'full' || value === 'half';
}

export function getBakeRowCount(texels: number): number {
  return Math.ceil(texels / bakeTextureWidth);
}

export function createBakeTexture(data: Float32Array | Uint16Array, rows: number, half: boolean): DataTexture {
  const texture = new DataTexture(data, bakeTextureWidth, rows, RGBAFormat, half ? HalfFloatType : FloatType);

  texture.needsUpdate = true;
  return texture;
}

export function getEmptyBakeTexture(half: boolean): DataTexture {
  if (half) return emptyHalfTexture ??= createEmptyTexture(new Uint16Array(4), HalfFloatType);

  return emptyTexture ??= createEmptyTexture(new Float32Array(4), FloatType);
}

function createEmptyTexture(data: Float32Array | Uint16Array, type: typeof FloatType | typeof HalfFloatType): DataTexture {
  const texture = new DataTexture(data, 1, 1, RGBAFormat, type);

  texture.needsUpdate = true;
  return texture;
}
