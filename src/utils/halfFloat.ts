import { DataUtils } from 'three';

/** Largest finite half float. */
const maxHalf = 65504;
/** Float32 view and bits of one value, to read its sign, exponent and mantissa. */
const _float = new Float32Array(1);
const _bits = new Uint32Array(_float.buffer);
/** Value of every half float bit pattern, created by the first rounding. */
let _values: Float32Array | null = null;

/** @internal Rounds values `[start, end)` of `array` in place to the nearest half floats (ties to even, subnormals kept). */
export function roundToHalf(array: Float32Array, start: number, end: number): void {
  checkHalfRange(array, start, end);

  const values = getHalfValues();

  for (let i = start; i < end; i++) {
    array[i] = values[toHalfBits(array[i])];
  }
}

/** @internal Half float bits of the first `length` values of `array`, which are already halves. */
export function encodeHalf(array: Float32Array, length: number): Uint16Array {
  const out = new Uint16Array(length);

  writeHalfBits(array, length, out, 0);
  return out;
}

/** Writes the half float bits of the first `length` values of `array`, which are already halves, into `out` from `offset`. */
export function writeHalfBits(array: Float32Array, length: number, out: Uint16Array, offset: number): void {
  for (let i = 0; i < length; i++) {
    out[offset + i] = toHalfBits(array[i]);
  }
}

/** @internal Bits of the half float nearest to the float32 `value` within ±65504: ties to even, subnormals kept. */
export function toHalfBits(value: number): number {
  _float[0] = value;

  const bits = _bits[0];
  const sign = (bits >>> 16) & 0x8000;
  const exponent = ((bits >>> 23) & 0xff) - 112;
  const mantissa = bits & 0x7fffff;

  return sign | (exponent > 0 ? roundNormal(exponent, mantissa) : roundSubnormal(exponent, mantissa));
}

function roundNormal(exponent: number, mantissa: number): number {
  const kept = mantissa >>> 13;
  const rest = mantissa & 0x1fff;
  const up = rest > 0x1000 || (rest === 0x1000 && (kept & 1) === 1);

  return ((exponent << 10) | kept) + (up ? 1 : 0);
}

function roundSubnormal(exponent: number, mantissa: number): number {
  if (exponent < -10) return 0;

  const full = mantissa | 0x800000;
  const shift = 14 - exponent;
  const kept = full >>> shift;
  const rest = full & ((1 << shift) - 1);
  const middle = 1 << (shift - 1);
  const up = rest > middle || (rest === middle && (kept & 1) === 1);

  return kept + (up ? 1 : 0);
}

function checkHalfRange(array: Float32Array, start: number, end: number): void {
  for (let i = start; i < end; i++) {
    if (Math.abs(array[i]) > maxHalf) throw new RangeError('Half-float frames must lie within ±65504.');
  }
}

function getHalfValues(): Float32Array {
  if (_values !== null) return _values;

  const values = new Float32Array(65536);

  for (let i = 0; i < 65536; i++) {
    values[i] = DataUtils.fromHalfFloat(i);
  }

  _values = values;
  return values;
}
