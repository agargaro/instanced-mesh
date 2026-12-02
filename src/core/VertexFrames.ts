import type { BufferAttribute, BufferGeometry, DataTexture, InterleavedBufferAttribute } from 'three';
import { Box3, Sphere } from 'three';
import { getGeometryBoundingSphere } from '../utils/getGeometryBounds.js';
import { roundToHalf, writeHalfBits } from '../utils/halfFloat.js';
import { bakeRowValues, createBakeTexture, getBakeRowCount, getEmptyBakeTexture } from './BakeTexture.js';

type MorphTargetList = ArrayLike<BufferAttribute | InterleavedBufferAttribute>;

const noTargets: MorphTargetList = [];
const noFloatData = new Float32Array(0);
const noHalfData = new Uint16Array(0);

/** Texels per vertex of the vertex frames of `geometry`: position, then normal and color when it has those target lists. */
export function getVertexStride(geometry: BufferGeometry): number {
  const morphAttributes = geometry.morphAttributes;

  return 1 + (morphAttributes.normal !== undefined ? 1 : 0) + (morphAttributes.color !== undefined ? 1 : 0);
}

/** Texels of one frame of the vertex frames of `geometry`, 0 without position targets. */
export function getFrameTexels(geometry: BufferGeometry): number {
  if (geometry.morphAttributes.position === undefined) return 0;

  return geometry.getAttribute('position').count * getVertexStride(geometry);
}

export class VertexFrames {
  public readonly geometry: BufferGeometry;
  /** Texel of the normal sum in each vertex, -1 without normal targets. */
  public readonly normalSlot: number;
  /** Texel of the color sum in each vertex, -1 without color targets. */
  public readonly colorSlot: number;
  /** Box of the morphed vertices of every built frame; empty before the first frame. */
  public readonly box = new Box3();
  /** Sphere around the geometry's sphere center containing the morphed vertices of every built frame. */
  public readonly sphere = new Sphere();
  /** Incremented whenever frames are built, so bounds derived from them know when to refresh. */
  public version = 0;
  private readonly _positions: MorphTargetList;
  private readonly _normals: MorphTargetList | undefined;
  private readonly _colors: MorphTargetList | undefined;
  private readonly _positionCount: number;
  private readonly _normalCount: number;
  private readonly _colorCount: number;
  private readonly _vertexCount: number;
  private readonly _relative: boolean;
  private readonly _stride: number;
  private readonly _half: boolean;
  private _frameCount = 0;
  private _floatData = noFloatData;
  private _halfData = noHalfData;
  private _texture: DataTexture | null = null;
  private _textureFrameCount = 0;

  public constructor(geometry: BufferGeometry, half: boolean) {
    const { position, normal: normals, color: colors } = geometry.morphAttributes;
    const positions = position as MorphTargetList;
    const stride = getVertexStride(geometry);

    this.geometry = geometry;
    this.normalSlot = normals !== undefined ? 1 : -1;
    this.colorSlot = colors !== undefined ? stride - 1 : -1;
    this._positions = positions;
    this._normals = normals;
    this._colors = colors;
    this._positionCount = positions.length;
    this._normalCount = (normals ?? noTargets).length;
    this._colorCount = (colors ?? noTargets).length;
    this._vertexCount = geometry.getAttribute('position').count;
    this._relative = geometry.morphTargetsRelative;
    this._stride = stride;
    this._half = half;
    this.sphere.makeEmpty().center.copy(getGeometryBoundingSphere(geometry).center);
  }

  public get frameTexels(): number { return this._vertexCount * this._stride; }

  /** Whether the geometry still has the target lists, vertex count and relative flag the frames were built from. */
  public isCurrent(): boolean {
    const geometry = this.geometry;
    const morphAttributes = geometry.morphAttributes;
    const positions = morphAttributes.position;
    const normals = morphAttributes.normal;
    const colors = morphAttributes.color;

    return positions === this._positions && positions.length === this._positionCount && normals === this._normals
      && (normals ?? noTargets).length === this._normalCount && colors === this._colors && (colors ?? noTargets).length === this._colorCount
      && geometry.getAttribute('position').count === this._vertexCount && geometry.morphTargetsRelative === this._relative;
  }

  /** Builds the frames after the built ones up to `frameCount` from `weights` (`targetCount` per frame). */
  public build(weights: Float32Array, targetCount: number, frameCount: number): void {
    if (frameCount === this._frameCount) return;

    this.commit(this.prepare(weights, targetCount, frameCount), frameCount);
  }

  /** Computes the sums of the frames after the built ones up to `frameCount`, for `commit`; nothing built changes. */
  public prepare(weights: Float32Array, targetCount: number, frameCount: number): Float32Array {
    const first = this._frameCount;
    const frameValues = this.frameTexels * 4;
    const half = this._half;
    const sums = half ? new Float32Array((frameCount - first) * frameValues) : this.reserveFloats(frameCount);
    const offset = half ? 0 : first * frameValues;

    sums.fill(0, offset, offset + (frameCount - first) * frameValues);
    for (let k = first; k < frameCount; k++) {
      this.writeFrame(sums, offset + (k - first) * frameValues, weights, k * targetCount, targetCount);
    }

    if (half) {
      roundToHalf(sums, 0, sums.length);
    }

    return sums;
  }

  /** Adds the frames up to `frameCount` whose sums `prepare` computed, and expands the bounds by them. */
  public commit(sums: Float32Array, frameCount: number): void {
    const first = this._frameCount;
    const frameValues = this.frameTexels * 4;
    const half = this._half;

    this.expandBounds(sums, half ? 0 : first * frameValues, frameCount - first);
    if (half) {
      writeHalfBits(sums, sums.length, this.reserveHalves(frameCount), first * frameValues);
    }

    this._frameCount = frameCount;
    this.version++;
  }

  /** Created again after frames were built; empty without frames. */
  public getTexture(): DataTexture {
    const texture = this._texture;
    const frameCount = this._frameCount;

    if (texture !== null && this._textureFrameCount === frameCount) return texture;
    if (frameCount === 0) return getEmptyBakeTexture(this._half);

    return this.createTexture(frameCount);
  }

  /** Releases the texture and the sums once the bake no longer uses these frames. */
  public dispose(): void {
    this._texture?.dispose();
    this._texture = null;
    this._floatData = noFloatData;
    this._halfData = noHalfData;
  }

  private reserveFloats(frameCount: number): Float32Array {
    const data = growStore(this._floatData, this.getStoreLength(frameCount), this._frameCount * this.frameTexels * 4);

    this._floatData = data;
    return data;
  }

  private reserveHalves(frameCount: number): Uint16Array {
    const data = growStore(this._halfData, this.getStoreLength(frameCount), this._frameCount * this.frameTexels * 4);

    this._halfData = data;
    return data;
  }

  private getStoreLength(frameCount: number): number {
    return getBakeRowCount(frameCount * this.frameTexels) * bakeRowValues;
  }

  private writeFrame(data: Float32Array, offset: number, weights: Float32Array, weightOffset: number, targetCount: number): void {
    const used = Math.min(targetCount, this._positionCount);
    const step = this._stride * 4;
    let sum = 0;

    for (let i = 0; i < used; i++) {
      const weight = weights[weightOffset + i];

      sum += weight;
      if (weight !== 0) {
        this.addTarget(data, offset, i, weight);
      }
    }

    for (let v = 0, l = this._vertexCount; v < l; v++) {
      data[offset + v * step + 3] = sum;
    }
  }

  private addTarget(data: Float32Array, offset: number, target: number, weight: number): void {
    const stride = this._stride;
    const normals = this._normals as MorphTargetList;
    const colors = this._colors as MorphTargetList;

    addWeighted(data, offset, stride, 0, this._positions[target], weight, 0);
    if (target < this._normalCount) {
      addWeighted(data, offset, stride, this.normalSlot, normals[target], weight, 0);
    }

    if (target < this._colorCount) {
      addWeighted(data, offset, stride, this.colorSlot, colors[target], weight, 1);
    }
  }

  private expandBounds(data: Float32Array, offset: number, count: number): void {
    const bases = readPositions(this.geometry, this._vertexCount);
    const points = new Float64Array(bases.length);
    const bounds = readBounds(this.box, this.sphere);
    const frameValues = this.frameTexels * 4;

    for (let k = 0; k < count; k++) {
      writeFramePositions(points, bases, data, offset + k * frameValues, this._stride * 4, this._relative);
      expandBoxByPoints(bounds, points);
      expandRadiusByPoints(bounds, points);
    }

    writeBounds(bounds, this.box, this.sphere);
  }

  private createTexture(frameCount: number): DataTexture {
    const rows = getBakeRowCount(frameCount * this.frameTexels);
    const length = rows * bakeRowValues;
    const half = this._half;
    const texture = createBakeTexture(half ? this._halfData.subarray(0, length) : this._floatData.subarray(0, length), rows, half);

    this._texture?.dispose();
    this._texture = texture;
    this._textureFrameCount = frameCount;
    return texture;
  }
}

function growStore<T extends Float32Array | Uint16Array>(store: T, length: number, kept: number): T {
  if (length <= store.length) return store;

  const grown = new (store.constructor as new (length: number) => T)(length);

  grown.set(store.subarray(0, kept));
  return grown;
}

function addWeighted(data: Float32Array, offset: number, stride: number, slot: number,
  attribute: BufferAttribute | InterleavedBufferAttribute, weight: number, missingW: number): void {
  const step = stride * 4;
  const hasW = attribute.itemSize === 4;

  for (let v = 0, l = attribute.count, o = offset + slot * 4; v < l; v++, o += step) {
    data[o] += attribute.getX(v) * weight;
    data[o + 1] += attribute.getY(v) * weight;
    data[o + 2] += attribute.getZ(v) * weight;
    if (slot !== 0) {
      data[o + 3] += (hasW ? attribute.getW(v) : missingW) * weight;
    }
  }
}

function readPositions(geometry: BufferGeometry, vertexCount: number): Float32Array {
  const position = geometry.getAttribute('position');
  const out = new Float32Array(vertexCount * 3);

  for (let v = 0; v < vertexCount; v++) {
    out[v * 3] = position.getX(v);
    out[v * 3 + 1] = position.getY(v);
    out[v * 3 + 2] = position.getZ(v);
  }

  return out;
}

function readBounds(box: Box3, sphere: Sphere): Float64Array {
  const center = sphere.center;
  const radius = sphere.isEmpty() ? 0 : sphere.radius;

  return Float64Array.of(box.min.x, box.min.y, box.min.z, box.max.x, box.max.y, box.max.z, center.x, center.y, center.z, radius * radius);
}

function writeBounds(bounds: Float64Array, box: Box3, sphere: Sphere): void {
  box.min.set(bounds[0], bounds[1], bounds[2]);
  box.max.set(bounds[3], bounds[4], bounds[5]);
  sphere.radius = Math.sqrt(bounds[9]);
}

function writeFramePositions(points: Float64Array, bases: Float32Array, data: Float32Array, offset: number, step: number, relative: boolean): void {
  for (let i = 0, l = bases.length, o = offset; i < l; i += 3, o += step) {
    const base = relative ? 1 : 1 - data[o + 3];

    points[i] = bases[i] * base + data[o];
    points[i + 1] = bases[i + 1] * base + data[o + 1];
    points[i + 2] = bases[i + 2] * base + data[o + 2];
  }
}

function expandBoxByPoints(bounds: Float64Array, points: Float64Array): void {
  for (let axis = 0; axis < 3; axis++) {
    let min = bounds[axis];
    let max = bounds[axis + 3];

    for (let i = axis, l = points.length; i < l; i += 3) {
      const value = points[i];

      if (value < min) {
        min = value;
      }

      if (value > max) {
        max = value;
      }
    }

    bounds[axis] = min;
    bounds[axis + 3] = max;
  }
}

function expandRadiusByPoints(bounds: Float64Array, points: Float64Array): void {
  const centerX = bounds[6];
  const centerY = bounds[7];
  const centerZ = bounds[8];
  let radiusSquared = bounds[9];

  for (let i = 0, l = points.length; i < l; i += 3) {
    const dx = points[i] - centerX;
    const dy = points[i + 1] - centerY;
    const dz = points[i + 2] - centerZ;

    radiusSquared = Math.max(radiusSquared, dx * dx + dy * dy + dz * dz);
  }

  bounds[9] = radiusSquared;
}
